# 笔记仓库 AI 修改可视化与回滚 — 推进计划

> 状态：规划中（第一、二层已落地，本文档为第三层实施计划）
> 关联文档：[笔记仓库功能使用指南](./笔记仓库功能使用指南.md)
> 模块版本基线：note-vault v1.1.0（工具层 + 安全层已完成）

---

## 1. 背景与目标

笔记仓库精细化编辑改建分三层推进：

| 层级 | 内容 | 状态 |
|------|------|------|
| 第一层：工具能力 | `read_note` 行号输出/分段读取、`edit_note` 精准局部修改、`update_note` 降级兜底 | ✅ 已完成 |
| 第二层：安全机制 | HITL 轻量变更摘要、`read_timestamp` 并发检测、`vault_snapshots` 写前快照（每笔记保留 20 份） | ✅ 已完成 |
| 第三层：笔记仓库前端 | AI 修改标记、diff 高亮查看、一键回滚 | 📋 本计划 |

**核心诉求**：对话窗口与笔记仓库窗口是分离的，HITL 弹窗只做轻量摘要（各 80 字）。用户放行 AI 修改后，需要一个能**事后深度审查**的地方——在笔记仓库界面看清 AI 到底改了什么、改错了能一键救回来。这类似 Obsidian File Recovery 的体验，但针对 AI 写入场景做了增强（来源标记、工具标记）。

**设计原则**（延续已确认的架构决策）：
- 事前拦截（HITL）→ 事中保护（唯一匹配/并发检测）→ 事后追溯（本层），三道防线时间轴互补
- 快照数据已由第二层就位，本层是纯增量功能，不改动已落地的工具层逻辑

---

## 2. 已落地基础盘点

| 能力 | 位置 | 说明 |
|------|------|------|
| 快照写入 | `electron/vault-snapshot-service.ts` | `saveSnapshotBeforeWrite(db, path, tool)`，edit/update/append/delete 写前调用；delete 快照失败拒绝执行 |
| 快照表 | `electron/db.ts` 中央 schema | `vault_snapshots(id, path, content, word_count, source, tool, created_at)`，索引 `idx_vault_snapshots_path(path, id)` |
| 编辑纯函数 | `electron/vault-edit-utils.ts` | bigram 相似度、行号计算等，纯函数可复用/可测试 |
| 界面载体 | `src/tools/note-vault/NoteVaultView.vue` | 约 1000 行单组件：列表/详情/编辑三态、`vault:onChanged` 文件监听 |
| IPC 模式 | `electron/vault-service.ts` `registerVaultIPC` | 28 个 `vault:*` handler；preload `window.electron.vault.*` 同步暴露 |
| 全局 db | `electron/main.ts` `initDB()` | 快照查询/回滚 IPC 需要访问 db（vault-service 现有 IPC 均为纯 fs 操作，无 db 依赖） |

**遗留约束**：`vault_snapshots` 表通过 Agent Loop 的 db 连接写入（`execute(args, db)`），IPC 侧查询需复用 main.ts 的全局 db 实例——两处是同一数据库文件，无一致性问题。

---

## 3. 功能设计总览

### 3.1 AI 修改标记

笔记列表中，被 Agent 写操作触碰过的笔记显示纯 CSS 标记（6px 圆点，与对话窗口上下文长度指示器一致的视觉语言，无 emoji）。

- 数据来源：启动/刷新时批量查询「存在快照的 path 集合」，前端 Set 缓存 + `vault:onChanged` 事件驱动增量更新
- 标记语义：**该笔记有 AI 修改历史**（不区分"未读修改"，保持简单）

### 3.2 修改历史与 diff 查看

笔记详情页新增「修改历史」入口（仅有快照的笔记显示）：

- 历史列表：每条快照显示 触发工具（edit_note / update_note / append_to_note / delete_note）、时间、字数变化
- diff 视图：选定某条快照后，展示 **快照内容 → 当前文件内容** 的行级差异
  - 行级 diff（LCS 算法），删除行红、新增行绿，复用 `--error` / `--success` 语义色变量
  - diff 在**主进程计算**（纯函数），前端只渲染结果行数组，不引入前端 diff 库
- ⚠️ 语义说明：diff 显示的是「该快照版本 → 当前内容」的**全部差异**。若快照后用户手动编辑过，diff 会混合 AI 改动与手动改动——历史列表中的时间戳用于辅助判断。每条快照都是一次写操作的**前状态**，逐条对照即可还原每次改动的边界。

### 3.3 一键回滚

diff 视图提供「回滚到此版本」：

- 回滚 = 将快照内容写回文件；**写回前先对当前内容做一次快照**（`tool: 'restore_snapshot'`），形成回滚链，回滚本身也可再回滚
- 快照对应的笔记已被删除时（`delete_note` 的快照），回滚语义为**恢复重建**该文件
- 回滚执行前弹确认窗——**必须使用 Vue Teleport + 自定义模态**（项目硬约束，禁止原生 `confirm()/alert()`，防 Electron 焦点问题）
- 回滚成功后刷新详情视图并触发 `vault:onChanged` 通知其他视图

### 3.4 交互流程

```
笔记列表（AI 修改标记 ●）
    └─ 点击笔记 → 详情页
         └─ 「修改历史」（有快照时显示）
              ├─ 快照列表（工具 / 时间 / 字数变化）
              └─ 选定快照 → diff 视图（红删绿增）
                   └─ 「回滚到此版本」→ Teleport 确认弹窗
                        └─ 确认 → 当前版本先快照 → 写回 → 刷新
```

---

## 4. 分阶段 TODO

### 阶段 1：主进程 — 行级 diff 纯函数

- [ ] 1.1 `electron/vault-edit-utils.ts` 新增 `computeLineDiff(oldText, newText): DiffLine[]`（LCS 行级 diff，返回 `{ type: 'same' | 'added' | 'removed', oldLineNo?, newLineNo?, text }[]`）；不引入第三方库，纯函数实现
- [ ] 1.2 相邻行块的微优化：连续 removed/added 行块成对输出（标准 diff 展示习惯：先删后增）
- [ ] 1.3 单元验证：临时 Node 脚本覆盖 空 diff / 纯增 / 纯删 / 替换 / 首尾变更 / 长文（1000+ 行）用例，验证后删除脚本（沿用本模块"tsc + 临时脚本断言"的验证惯例）

### 阶段 2：主进程 — 快照查询与回滚 IPC

- [ ] 2.1 `electron/vault-snapshot-service.ts` 扩展（或新建 `vault-snapshot-ipc.ts`，若想保持 snapshot-service 纯写入职责）：
  - `getSnapshotPaths(): Promise<string[]>` — 查询存在快照的全部 path（供列表标记）
  - `getSnapshots(path): Promise<SnapshotMeta[]>` — 某笔记的快照元数据列表（不含 content，按 id 倒序）
  - `getSnapshotDiff(snapshotId): Promise<DiffResult>` — 取快照 content 与当前文件内容，调用 `computeLineDiff` 返回 diff 行数组 + 摘要（增/删行数）
  - `restoreSnapshot(snapshotId): Promise<void>` — 回滚：对当前文件先做快照（`tool: 'restore_snapshot'`，文件不存在则跳过前置快照直接重建），再写回快照内容；复用 `vaultService.saveNote` 走既有的路径安全校验
- [ ] 2.2 异常处理：快照 id 不存在 / 仓库未配置 / 路径越界（`resolvePath` 校验）均返回结构化错误信息
- [ ] 2.3 IPC 注册：`vault:get-snapshot-paths` / `vault:get-snapshots` / `vault:get-snapshot-diff` / `vault:restore-snapshot`。注册位置需访问 db——在 `main.ts`（db 初始化处）直接注册，或为 `registerVaultIPC` 增加 db 参数，二选一（倾向后者，保持 vault IPC 收敛在 vault-service.ts，**实施时确认**）
- [ ] 2.4 渲染进程侧安全：四个新 IPC 均为只读 + 单点回滚操作，回滚已有 Teleport 确认前置，无需额外 HITL

### 阶段 3：preload + 类型声明

- [ ] 3.1 `electron/preload.ts` `vault` 命名空间新增四个方法透传
- [ ] 3.2 `src/vite-env.d.ts` 补充 `window.electron.vault` 的类型声明（沿用现有模式）

### 阶段 4：前端 — AI 修改标记

- [ ] 4.1 `NoteVaultView.vue` 增加 `snapshotPaths: Set<string>` 响应式缓存；加载笔记列表时调用 `vault:get-snapshot-paths`；`vault:onChanged` 事件中若事件路径命中写操作则刷新集合（或简单起见：onChanged 全量重查，SQLite 索引查询开销可接受——**实施时按实测决定**）
- [ ] 4.2 笔记列表项渲染标记：6px 纯 CSS 圆点（accent 色或 `--warning`），hover 显示 title 提示「此笔记有 AI 修改历史」；无 emoji
- [ ] 4.3 搜索结果列表同步显示标记（若搜索结果与列表共用渲染块则天然支持，**实施时确认**）

### 阶段 5：前端 — 修改历史与 diff 视图

- [ ] 5.1 新建 `src/tools/note-vault/components/SnapshotHistory.vue`（历史列表 + diff 视图）。**独立子组件，不继续膨胀 NoteVaultView.vue**（已约 1000 行）；props 传入 `notePath`，事件上报回滚结果
- [ ] 5.2 历史列表行：工具名（edit_note / update_note / append_to_note / delete_note / restore_snapshot → 中文标签映射）、时间（本地化格式）、字数变化（快照字数 vs 当前字数）
- [ ] 5.3 diff 视图：按行渲染 diff 结果数组——删除行左红条 + `--error` 淡背景、新增行左绿条 + `--success` 淡背景、上下文行灰色行号；头部显示「快照时间 → 当前」+ 增删行数统计
- [ ] 5.4 NoteVaultView 详情页集成：有快照的笔记显示「修改历史」按钮，切换到 SnapshotHistory 视图（详情/编辑/历史三态）

### 阶段 6：前端 — 一键回滚

- [ ] 6.1 SnapshotHistory 内回滚按钮 → **Vue Teleport + 自定义模态确认**（复用项目现有 Teleport 模态模式），弹窗文案说明：当前内容会先自动快照，可再次回滚
- [ ] 6.2 回滚成功后：关闭历史视图 → 重新 `readNote` 刷新详情 → 标记集合刷新（`vault:onChanged` 会触发列表刷新，确认联动无重复请求）
- [ ] 6.3 回滚失败（文件被占用等）的错误提示行内展示，不用原生 alert

### 阶段 7：验证与收尾

- [ ] 7.1 `npx tsc -p electron/tsconfig.json --noEmit` + `npx vue-tsc --noEmit` 全绿
- [ ] 7.2 集成断言脚本（临时，验证后删除）：真实 vault + 内存 SQLite 覆盖——diff 计算正确性 / 快照查询排序 / 回滚后文件内容一致 / 回滚产生 `restore_snapshot` 新快照 / 已删除笔记恢复重建
- [ ] 7.3 手动测试清单（UI 部分，按惯例集中在开发完成后统一手测）：
  - Agent `edit_note` 修改 → 列表出现标记 → 历史显示该快照 → diff 红绿正确 → 回滚 → 再次编辑 → 二次回滚（回滚链）
  - Agent `delete_note` → 历史可查 → 回滚重建文件
  - 手动编辑（Obsidian 同步场景）与 AI 快照混合时的 diff 展示语义
- [ ] 7.4 更新《笔记仓库功能使用指南》FAQ 与功能说明（移除「规划中」字样，链接到实际界面入口）

---

## 5. 技术要点与项目约定（硬约束）

| 约定 | 来源 | 适用点 |
|------|------|--------|
| 确认/警告弹窗必须用 Vue Teleport + 自定义模态，禁止原生 `confirm()/alert()` | 项目硬约束 | 回滚确认（6.1）、错误提示（6.3） |
| UI 元素无 emoji，用纯 CSS 指示器 | 用户偏好 | AI 修改标记（4.2）、历史列表工具标签 |
| 语义色使用 `--success` / `--error` / `--warning` CSS 变量 | Task Workspace widget 约定 | diff 红删绿增（5.3） |
| 复用现有机制优先，不重复造轮子 | 工作理念 | diff 用纯函数自实现（避免引入 diff 库）；回滚写文件复用 `vaultService.saveNote` 路径安全校验 |
| 工具箱 `note-vault` 仅保留侧边栏入口，Agent 能力统一在主进程 coreTools | 本次收敛决策 | 本计划不涉及 index.ts 的 agentFunctions |

## 6. 依赖与风险

| 风险 | 影响 | 缓解 |
|------|------|------|
| 快照后用户手动编辑，diff 混合 AI 与手动改动 | 用户误读"AI 改了这些" | 历史列表时间戳辅助判断；指南 3.2 节明确语义（每次写操作前快照，逐条对照还原边界） |
| NoteVaultView.vue 体量继续增长 | 维护性 | SnapshotHistory 独立子组件；阶段 5 强制不碰列表/编辑逻辑 |
| `vault:onChanged` 与回滚刷新的联动重复请求 | 前端卡顿/请求风暴 | 阶段 6.2 显式验证；必要时加防抖 |
| 删除笔记的快照 path 与现存文件 path 判断 | 标记误报（文件已删但列表不显示，无实际影响） | 查询时以「当前文件存在」为准（`getSnapshotPaths` 过滤已删除路径），实施时确认 |
| 大笔记 diff 性能（万行级） | IPC 传输与渲染压力 | LCS O(n·m) 对千行级无压力；万行级如实测卡顿，diff 结果分页或截断上下文行（保留变更块 ±3 行） |

## 7. 验收清单

- [ ] 笔记列表正确显示 AI 修改标记，且仅在有快照的笔记上显示
- [ ] 修改历史按时间倒序展示，工具/时间/字数变化准确
- [ ] diff 视图红删绿增，行号与统计准确，明暗主题下均可读（CSS 变量验证）
- [ ] 回滚后文件内容与快照一致，且回滚本身产生新快照（可再回滚）
- [ ] 已删除笔记可通过快照回滚恢复重建
- [ ] 所有确认/提示均为自定义模态或行内提示，全程无原生弹窗
- [ ] tsc / vue-tsc 全绿，集成断言脚本全过
