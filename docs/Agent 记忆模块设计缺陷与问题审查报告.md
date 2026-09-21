
## Agent 记忆模块设计缺陷与问题审查报告

---

### 🔴 严重问题（Critical）

#### 1. `updateMemory()` 未同步更新 FTS5 索引

**文件**: [memory-service.ts](file:///d:/project/kikoai_plus/electron/memory-service.ts#L1397)

当用户编辑记忆内容或修改优先级后，`updateMemory()` 只更新了主表，但 **FTS5 索引完全没有更新**。这意味着编辑后的新内容无法被搜索到，旧内容仍然残留在索引中。

```typescript
async updateMemory(id: string, memoryType: 'core' | 'active', fields: Record<string, any>) {
    // ... SET 主表字段 ...
    await dbRun(this.db, `UPDATE ${tableName} SET ${setClauses.join(', ')} WHERE id = ?`, params);
    // ❌ 缺少: DELETE + INSERT 到对应的 FTS 表
}
```

---

#### 2. P5 级别记忆仍会被自动归档 — 违反设计文档

**文件**: [memory-service.ts](file:///d:/project/kikoai_plus/electron/memory-service.ts#L1066)

设计文档 [memory-module-design.md#L845](file:///d:/project/kikoai_plus/docs/memory-module-design.md#L845) 明确写 "**P5 级别记忆永不自动归档**"，但 `runDecayCycle()` 中：

```typescript
if (newStatus === 'DECAYING' && newHeat < 0.15) {
  await this.archiveMemory(mem.id); // ❌ 没有 if (mem.priority !== 5) 判断
}
```

虽然 P5 衰减因子 0.999 很慢，但理论上长时间不访问仍会跌到 0.15 以下被归档，违反设计约束。

---

#### 3. UI 端"归档"按钮实际上不触发真正的归档流程

**文件**: [MemoryView.vue](file:///d:/project/kikoai_plus/src/components/MemoryView.vue#L375)

```typescript
async function archiveActiveMemory(id: string) {
  await window.electron.memory.update({
    id,
    memoryType: 'active',
    fields: { status: 'ARCHIVED' },  // ❌ 只改了状态，没有搬移到 memory_archive 表
  });
}
```

真正的归档逻辑在 `archiveMemory()`（插入 `memory_archive` 表 + 删除活跃记录），只有 `runDecayCycle()` 会调用它。用户点归档按钮只是把 status 设为 `ARCHIVED`，记录还留在 `memory_active` 表里，归档表里没有任何数据。**这导致前端看起来"归档了"，但实际上没有完成归档流程。**

---

#### 4. `buildMemoryPrompt()` 从不传入 `taskDescription`，活跃记忆上下文永远为空

**文件**: [llm.ts](file:///d:/project/kikoai_plus/electron/llm.ts#L104) 调用方：

```typescript
const memoryPrompt = await memService.buildMemoryPrompt();  // ❌ 没传参数
```

[memory-service.ts](file:///d:/project/kikoai_plus/electron/memory-service.ts#L1378) 实现中"相关记忆"段落的检索条件完全依赖 `taskDescription`：

```typescript
if (taskDescription) {  // ← 永远为 undefined
  const activeMemories = await dbAll(...);
}
```

这意味着 **设计文档要求的"与当前任务相关的活跃记忆"永远不会注入 Prompt**，Agent 在对话中无法获取活跃记忆层的上下文，只能拿到核心记忆 + 反思记忆的静态内容。

---

### 🟡 中等问题（Moderate）

#### 5. 两份重复的 Agent 工具定义文件

- `src/tools/memory/index.ts` — Toolbox 体系，handler 走 IPC → MemoryService
- `electron/extension-tools/memory-agent-tools.ts` — 直接注入，handler 直接调 `getMemoryService()`

两份文件定义了一模一样的三个工具（`memory_search` / `memory_write` / `memory_reflect`），但描述文字、参数默认值略有差异。不确定运行时会用哪个，存在注册冲突风险。

更致命的是：`memory-agent-tools.ts` 的 `memory_write` 会正确获取 `sourceConversationId` 用于建立对话共现关系，而 `index.ts` 的版本 **直接透传 args，没有补充 `sourceConversationId`**，导致通过工具箱注册的路径下关系构建路径二（对话共现）完全失效。

---

#### 6. 检索未使用关系图谱扩展结果

设计文档 [memory-module-design.md#L1130](file:///d:/project/kikoai_plus/docs/memory-module-design.md#L1130) Section 9.4 明确设计了"检索结果通过关系图谱扩展"的策略，但 [memory-service.ts](file:///d:/project/kikoai_plus/electron/memory-service.ts#L808) 的 `search()` 方法**完全没有调用 `searchRelations()`**。

这意味着目前已实现的标签聚类 (RELATED_TO) 和对话共现 (BELONGS_TO) 关系虽然被写入了 `memory_relations` 表，**但检索时从未被利用**，白建了。

---

#### 7. 设置面板配置不持久化

[MemoryView.vue](file:///d:/project/kikoai_plus/src/components/MemoryView.vue#L148) 的设置状态是纯本地 ref，没有 load/save 逻辑，刷新即丢失。

```typescript
const settingsForm = ref({
  autoSyncProfile: true,
  decayFrequency: 'hourly',
  ...
});  // ❌ 没有从数据库加载，也没有保存到数据库
```

而且这些开关实际上也没有控制后端行为——`startDecayScheduler()` 和 `startReflectScheduler()` 在 MemoryService 构造时就启动了，不受前端开关控制。

---

#### 8. 归档恢复后未同步 FTS5 索引

[memory-service.ts](file:///d:/project/kikoai_plus/electron/memory-service.ts#L526) `restoreFromArchive()` 把记忆写入 `memory_active` 后：

```typescript
await dbRun(this.db,
  `INSERT INTO memory_active (...) VALUES (...)`,
  [newId, archive.category, archive.content, ...]
);
// ❌ 缺少: INSERT INTO memory_active_fts ...
```

恢复的记忆在 FTS 索引中缺失，搜索不到。

---

### 🟢 轻微问题（Minor）

#### 9. 设计文档说 MemoryView 在 `src/tools/memory/` 下，实际在 `src/components/`

设计文档 [memory-module-design.md#L1082](file:///d:/project/kikoai_plus/docs/memory-module-design.md#L1082) 列出文件 `src/tools/memory/MemoryView.vue`，但实际文件在 `src/components/MemoryView.vue`。

设计文档还规划了 `MemoryStats.vue`、`MemoryCoreList.vue` 等子组件，实际 **全部写在一个 1200+ 行的单文件**里。虽然没有功能问题，但随着功能增加维护成本会越来越高。

---

#### 10. `handle-id` 重复硬编码为 4

[memory-service.ts](file:///d:/project/kikoai_plus/electron/memory-service.ts#L133) `rebuildFTSWithRetry` 写死检查 4 张 FTS 表：

```typescript
if (ftsExists.length >= 4) { ... }
```

如果以后加了新的记忆层（比如设计文档提到的 Layer4 独立存储），这里须同步修改，容易遗漏。

---

#### 11. `memory_search` 的 `ORDER BY` 在 FTS 和 LIKE 路径不一致

- Core FTS: `ORDER BY mc.updated_at DESC`
- Active FTS: `ORDER BY ma.priority DESC, ma.heat DESC`
- Core LIKE & Active LIKE: 各自的 ORDER BY 同上

这意味着如果一条活跃记忆通过 FTS 命中但通过 LIKE 命中（或反过来），排序不同。但因为两个路径 add 到同一个数组不排序，实际影响有限。

---

#### 12. 设计文档中提到的"操作日志表 `memory_logs`"只在写入/删除时记录了操作

实现了 `logOperation()` 但是日志只记录不读取，UI 中没有日志查看功能。而且 **搜索操作 (read) 没有记日志**，设计文档表 `memory_logs` 列出了 `operation: 'read'` 但从未被调用。

---

### 📊 总结

| 优先级 | 数量 | 核心问题 |
|--------|------|----------|
| 🔴 严重 | 4 | FTS 索引不同步、P5 记忆可能被归档、归档按钮无效、Prompt 缺少活跃记忆 |
| 🟡 中等 | 4 | 重复工具定义、关系图谱未用于检索、设置不持久化、恢复不建索引 |
| 🟢 轻微 | 4 | 文件位置与设计不一致、硬编码表数、ORDER BY 不一致、日志缺读操作 |

**整体评价**：架构设计方向正确，五层模型和关系图谱策略在文档层面考虑周全。但**代码实现和设计文档之间存在明显的"做了但没做对"的差距**——FTS 索引在写入时同步了，但在更新和恢复时没补；关系图谱在写入时构建了，但在检索时没用上；归档 UI 做了按钮，但调的是不对的 API。这些问题属于实现层面的**半成品 bug**，而非架构级的设计缺陷。

需要我修复这些问题吗？