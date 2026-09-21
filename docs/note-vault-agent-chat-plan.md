# 笔记仓库 Agent 对话面板（Vibe Editing）— 推进计划

> 状态：规划完成，待实施
> 关联文档：[笔记仓库 AI 修改可视化计划](./note-vault-ai-diff-plan.md)（第三层）、[笔记仓库功能使用指南](./笔记仓库功能使用指南.md)
> 定位：笔记页内嵌 Agent 对话面板，实现 Cursor 式"边看边改"的笔记编辑体验

---

## 1. 背景与目标

**核心诉求**：在笔记仓库的笔记页右侧增加 Agent 对话面板，形成 vibe editing 闭环——用户看着笔记内容对话，AI 通过 `edit_note` 精准修改，笔记实时刷新，修改历史可追溯可回滚。

与既有能力的关系：

```
第一层：edit_note 精准编辑工具          ✅ 已落地
第二层：HITL + read_timestamp + 快照    ✅ 已落地
第三层：AI 修改标记 + diff + 回滚       📋 独立计划（note-vault-ai-diff-plan.md）
第四层：笔记页内嵌 Agent 对话面板        📋 本计划
```

**现状缺口**：目前只有"对话为中心"的桥接（ChatWindow 笔记侧栏 + `#CurrentNote` 注入 + 追加回复到笔记），缺少"笔记为中心，对话当工具"的形态——用户在笔记页看不到对话，AI 改动只能切页回聊天窗确认。

## 2. 已确认的设计决策

| 决策点 | 结论 |
|--------|------|
| UI 形态 | 右侧面板（对话/大纲标签页），可折叠为边缘窄条；状态外置 Pinia store |
| 并发策略 | **互斥单流**：同一时刻全局仅一条对话流；另一通道发起时行内提示拒绝 |
| 切页行为 | 笔记 Agent 生成中切页**不会卡住**：事件监听下沉到 store，后台继续，返回恢复；折叠条脉冲指示生成中（优于弹窗提示"会话可能失效"的技术方案，见 §4.6） |
| 会话模型 | **每笔记一个会话**（`note_path ↔ session` 绑定），打开笔记自动恢复，"新会话"按钮另起 |
| History 呈现 | 笔记会话在主 History 视图**显示并打标**（纯 CSS 标记，无 emoji） |
| ChatWindow 旧桥 | 笔记侧栏 / `#CurrentNote` / 追加到笔记**保留不动**（最小侵入，本期零改动） |

## 3. 架构现状盘点（决定设计的关键事实）

| # | 事实 | 位置 | 对策 |
|---|------|------|------|
| 1 | 流式事件广播给整个渲染进程，无通道标识；`currentAbortController` 模块级单例 | [llm.ts:68](../electron/llm.ts#L68)、[llm.ts:373](../electron/llm.ts#L373) | Phase 0 通道化（互斥版，abort 保持单例） |
| 2 | ChatWindow 的 chunk 过滤靠 `generatingSessionId` 猜测，note-chat 流的 chunk 会污染当前打开的主会话（generatingSessionId 为 null 时过滤失效） | [ChatWindow.vue:982-996](../src/components/ChatWindow.vue#L982-L996) | preload 层按通道过滤 + 解包，ChatWindow 零改动 |
| 3 | ChatWindow.vue 4045 行单体，不可嵌入复用 | src/components/ChatWindow.vue | 新建轻量 NoteChatPanel.vue |
| 4 | NoteVaultView `v-if` 销毁重建（App.vue:149-154），面板状态不随组件存活 | [App.vue:111-115](../src/App.vue#L111-L115) | 状态外置 `src/store/noteChat.ts`，监听器随 store 生命周期 |
| 5 | conversations 表无 origin/note_path 字段 | [db.ts:45-50](../electron/db.ts#L45-L50) | 加列迁移，走 `PRAGMA table_info + ALTER TABLE` 现成惯例（db.ts:555+） |
| 6 | `vault:onChanged` 已实现，AI 修改后笔记页自动刷新 | NoteVaultView.vue:921 | 直接复用，vibe 闭环"看得见"半边免费获得 |
| 7 | HITL resolver 按 hitlId 全局 Map 隔离，`hitl-respond` 按 id 路由 | [llm.ts:74-125](../electron/llm.ts#L74-L125) | 无需改造，面板内联渲染 HITL 即可 |
| 8 | Pinia store 惯例位置 `src/store/`（user.ts / expression.ts） | — | noteChat store 放此处 |
| 9 | `system-state-update` 由 Sidebar（情绪显示）消费 | Sidebar.vue:191 | Phase 0 一并回带通道并在 preload 过滤 |
| 10 | 大纲 TOC 仅浏览模式且标题 ≥2 时显示（`showToc`） | NoteVaultView.vue:402 | 标签页条件沿用；编辑模式对话 tab 独占右侧 |

## 4. 功能设计总览

### 4.1 面板形态

```
┌──────────────────────────────────────┬─────────────┐
│  笔记内容区（浏览渲染 / 编辑器）      │ [对话][大纲] │ ← 标签页
│                                      │─────────────│
│  # 标题                              │  对话面板    │
│  正文……                             │  消息列表    │
│  （AI 修改后经 vault:onChanged        │  Agent 步骤  │
│    自动刷新，改动实时可见）           │  HITL 内联   │
│                                      │  输入框      │
│                                      │  [新会话]    │
└──────────────────────────────────────┴─────────────┘
                                          ↑ 可折叠为右边缘窄条（竖排"对话"字样），
                                            折叠状态记入 localStorage（参考 sidebar-expanded 惯例）
```

- 对话 tab：浏览/编辑两态常驻；大纲 tab：仅浏览模式显示（沿用 `showToc` 条件）
- 面板初始宽度 ~360px，拖拽调宽列为可选项
- 生成中：折叠窄条显示脉冲圆点（复用上下文长度指示器的脉冲 CSS 语言，无 emoji）

### 4.2 会话生命周期

- 首次在面板发消息 → `createSession(title, origin='note-chat', note_path)`，标题自动带笔记名
- 重开笔记 → `getSessionByNotePath(notePath)` 取最新一条（`ORDER BY updated_at DESC`），恢复消息
- 「新会话」→ 当前会话解除面板绑定（保留在 History），面板绑定新会话；同笔记多条会话共存，恢复取最新
- History 视图：`origin='note-chat'` 的会话显示纯 CSS 标记（如左侧竖条 + 笔记名副标题），点击正常打开

### 4.3 上下文注入（每次发送）

- 轻量头始终注入：路径、标题、修改时间、字数
- 笔记 ≤ 8000 字：全文注入（沿用 `[Context from Note: ...] [End Context]` 格式）
- 超过 8000 字：仅头部 + system prompt 指示用 `read_note` 按需读取
- 专用 system prompt（默认值内置，存 `app_settings` key `note_chat_system_prompt` 便于后续配置化）：优先 `edit_note` 精准修改、尊重 frontmatter、不做未要求的大改、修改后简报改动位置

### 4.4 HITL 内联渲染

`edit_note` / `update_note` / `delete_note` 的 HITL 确认在面板内联渲染（确认条：工具名 + 摘要 + 同意/拒绝按钮），事件经通道过滤仅命中 `note-chat`。行内提示，不弹模态。

### 4.5 Vibe 编辑闭环

```
打开笔记 → 面板输入"把第二段改简洁点"
  → Agent read_note / edit_note（HITL 内联确认）
  → 笔记内容区经 vault:onChanged 实时刷新
  → 面板 Agent 步骤显示"已修改 原第 7-7 行"
  → （三期）步骤点击可跳转修改历史 diff
```

### 4.6 切页与互斥行为

- **生成中切页**：NoteVaultView 销毁但 store 监听器存活（监听器随 store 注册，不随组件注销），chunk/done/HITL 事件持续写入 store；返回时面板完整恢复。无需"会话卡住"警告——技术上将卡住问题消解掉了
- **互斥**：`llm-chat-stream` 收到新请求时若已有流在跑且通道不同 → 直接返回错误文本（"另一窗口对话正在生成中，请等待完成或先中断"）+ done 事件，不启动
- 主窗口发起时笔记面板在跑 → ChatWindow 收到行内错误提示（同样机制，通道反方向）

## 5. 分阶段 TODO

### 阶段 0：主进程流式通道化（互斥单流版，前置必做）

- [ ] 0.1 `llm-chat-stream` 请求体增加 `channel: 'main' | 'note-chat'`（缺省 `'main'`）；llm.ts 维护 `currentChannel` 变量随流生命周期更新
- [ ] 0.2 互斥守卫：请求到达时 `currentAbortController` 存在且 `currentChannel !== channel` → 通过 `llm-chunk`（错误文本）+ `llm-done` 返回，不启动流
- [ ] 0.3 事件载荷回带通道：`llm-chunk` → `{channel, content}`；`llm-done` → `{channel}`；`agent-status`（含 HITL）→ status 对象内加 `channel`；`system-state-update` → `{state, timestamp, channel}`
- [ ] 0.4 `chatAbort` 保持单例不变（互斥下同时仅一条流）
- [ ] 0.5 preload 通道路由：现有 `onChunk` / `onDone` / `onAgentStatus` / `emotion.onSystemStateUpdate` 内部过滤 `channel === 'main'`（无 channel 兼容旧载荷）并解包，**回调签名不变 → ChatWindow / Sidebar 零改动**；新增 `window.electron.noteChat.*` 命名空间（onChunk / onDone / onAgentStatus）过滤 `'note-chat'`
- [ ] 0.6 `hitl-respond` 无需通道（按 hitlId 路由，已验证）；`llm-chat-once`（智能标题/调度用）独立 handler，不涉及
- [ ] 0.7 验证：临时 Node 断言脚本覆盖通道回带/互斥拒绝/缺省兼容；tsc 全绿后删除脚本

### 阶段 1：会话模型扩展

- [ ] 1.1 `db.ts` 中央 schema：conversations 加列 `origin TEXT DEFAULT 'main'`、`note_path TEXT`（`PRAGMA table_info` 检查 + `ALTER TABLE`，沿用 db.ts:555+ 惯例；新装库直接含列）
- [ ] 1.2 history service（主进程）扩展：`createSession(title, origin?, notePath?)`；`getSessionByNotePath(notePath)`；会话列表查询返回 origin/note_path
- [ ] 1.3 preload + vite-env.d.ts 类型同步
- [ ] 1.4 HistoryView 打标：`origin === 'note-chat'` 显示纯 CSS 标记（左侧竖条）+ 副标题显示笔记路径；点击行为不变

### 阶段 2：Pinia store（src/store/noteChat.ts）

- [ ] 2.1 state：`noteSessions: Record<notePath, { sessionId, messages[], generating, agentSteps[], hitlRequest, hitlInput }>`、`activeNotePath`
- [ ] 2.2 **监听器随 store 生命周期注册**（store 首次被使用时初始化，永不注销）：`window.electron.noteChat.onChunk/onAgentStatus/onDone` 更新对应 notePath 的会话状态——切页后组件销毁，事件仍持续入 store
- [ ] 2.3 actions：`sendNoteMessage(notePath, content)`（组装轻量头/全文注入 + 专用 system prompt → `llm.chatStream`，channel `'note-chat'`）；`startNewSession(notePath)`；`loadNoteSession(notePath)`
- [ ] 2.4 消息持久化：用户消息发送时存、assistant 消息 onDone 时存（沿用 ChatWindow 的 history.saveMessage 模式）
- [ ] 2.5 互斥错误处理：收到错误文本 done → 会话标记 `blocked`，面板行内提示

### 阶段 3：NoteChatPanel.vue（src/tools/note-vault/components/）

- [ ] 3.1 精简消息列表（纯文本 + Agent 步骤折叠条 + HITL 内联面板；**首期不做**附件/图片/快捷指令建议）
- [ ] 3.2 HITL 内联确认条：工具名 + 截断摘要 + 同意/拒绝（input/select 类型带输入框/选项），样式复用 ChatWindow HITL 交互模式
- [ ] 3.3 Agent 步骤精简展示：tool_call / tool_result 折叠条（工具名 + 结果截断），`edit_note` 结果高亮"已修改 原第 X-Y 行"
- [ ] 3.4 输入框（Enter 发送 / Shift+Enter 换行）+ 停止生成按钮（调 `chatAbort`）
- [ ] 3.5 头部：当前笔记标题 + 上下文注入状态（全文/仅头部）+「新会话」按钮
- [ ] 3.6 组件体量目标 ≤ 800 行，与 NoteVaultView 通过 props(notePath) + store 通信

### 阶段 4：NoteVaultView 集成

- [ ] 4.1 右侧容器改造：tabs 容器包裹（对话 tab 常驻 / 大纲 tab 沿用 `showToc` 条件），现有 `toc-sidebar` 内容迁入大纲 tab
- [ ] 4.2 折叠窄条：折叠按钮 + 竖排"对话"指示 + 生成中脉冲点；折叠状态 `localStorage` 持久化
- [ ] 4.3 面板在详情态显示（未选笔记时右侧容器整体隐藏，与现状 TOC 行为一致）
- [ ] 4.4 NoteVaultView 增量目标 ≤ 150 行（容器壳 + tab 切换），逻辑全部在 store 与 NoteChatPanel

### 阶段 5：笔记编辑上下文与提示词

- [ ] 5.1 专用 system prompt 默认值（内置常量 + `app_settings` 读写，本期不做设置 UI）
- [ ] 5.2 注入策略实现（轻量头 / ≤8000 字全文 / 超长仅头部）
- [ ] 5.3 发送前校验：笔记不存在/仓库未就绪 → 面板禁用并提示

### 阶段 6：验证与收尾

- [ ] 6.1 `npx tsc -p electron/tsconfig.json --noEmit` + `npx vue-tsc --noEmit` 全绿
- [ ] 6.2 集成断言脚本（临时，验证后删除）：通道过滤正确性（模拟 main/note-chat 双事件）/ 互斥拒绝 / 会话按 note_path 绑定与恢复 / origin 打标查询 / 切页 store 存续
- [ ] 6.3 手测清单（UI 部分集中在开发完成后统一手测）：
  - 完整 vibe 流：打开笔记 → 面板对话 → edit_note HITL 内联确认 → 笔记实时刷新 → 切页再回 → 消息与状态完整恢复
  - 互斥双向：笔记生成中去主窗口发消息被拒；反向同样
  - 每笔记会话：A/B 两笔记各自对话互不串扰；"新会话"后旧会话仍在 History 可见
  - History 打标显示与点击打开
  - 主窗口 ChatWindow 全功能回归（通道过滤后无污染）
- [ ] 6.4 更新《笔记仓库功能使用指南》（新增面板使用说明）与《工具箱使用指南》

## 6. 硬约束（项目既有约定）

| 约定 | 适用点 |
|------|--------|
| 确认/警告弹窗必须 Vue Teleport + 自定义模态，禁止原生 `confirm()/alert()` | 本设计全行内提示，天然满足 |
| UI 元素无 emoji，纯 CSS 指示器 | History 打标、折叠条脉冲点、HITL 确认条 |
| 语义色用 `--success` / `--error` / `--warning` CSS 变量 | HITL 确认/拒绝、生成中状态 |
| 复用现有机制优先 | chatStream 管线 / vault:onChanged / history.saveMessage / db 迁移惯例 |
| ChatWindow 本期零改动 | preload 解包保证签名兼容（阶段 0.5 核心降险点） |

## 7. 依赖与风险

| 风险 | 影响 | 缓解 |
|------|------|------|
| preload 过滤遗漏某事件入口 → 通道污染 | ChatWindow 显示笔记对话内容 | 阶段 0 全量盘点 `sender.send` 出口（llm-chunk/llm-done/agent-status/system-state-update 四类）+ 回归手测 |
| 编辑态未保存内容 vs Agent 写入冲突 | 用户编辑器中的未保存改动可能被外部变更提示打断 | 现有 `vault:onChanged` + `lastSelfSavePath` 逻辑已有外部变更处理；**实施时确认编辑态行为**，必要时发送前提示"编辑器有未保存内容" |
| 长笔记上下文 token 成本 | 每次发送重复注入全文 | 阈值策略（≤8000 字全文，超长仅头部）+ 上下文长度指示 |
| conversations 迁移对老库兼容 | 加列失败导致启动异常 | PRAGMA 检查惯例已在 memory_relations 等多处验证 |
| NoteVaultView 体量（现 2115 行）继续膨胀 | 维护性 | 面板独立组件 + store；NoteVaultView 增量 ≤150 行硬目标 |
| HITL 超时机制在切页场景的体验 | 用户切页期间 HITL 等待计时继续 | store 存续使面板恢复时 HITL 仍可响应；超时沿用现有机制，文档说明 |
| 互斥提示的可见性 | 用户不理解为何发送失败 | 错误文本明确指向另一窗口；后续可加全局"生成中"状态指示（列二期） |

## 8. 验收清单

- [ ] 笔记页右侧面板：对话/大纲标签页正确切换，浏览/编辑两态均可用，可折叠/展开
- [ ] 每笔记会话绑定：重开笔记恢复历史，新会话按钮可用，History 显示打标
- [ ] 完整 vibe 流：对话 → HITL 内联确认 → edit_note 执行 → 笔记实时刷新 → 步骤显示改动行号
- [ ] 切页存续：生成中切页返回，消息流与状态完整，无卡死无丢失
- [ ] 互斥单流：双向拒绝且提示清晰，chatAbort 可中断当前流
- [ ] ChatWindow / Sidebar 零回归（通道过滤后行为与现状完全一致）
- [ ] tsc / vue-tsc 全绿，集成断言脚本全过

## 9. 与第三层计划的衔接

- 本计划 Phase 3.3 的 `edit_note` 步骤展示"已修改 原第 X-Y 行"，数据来自第一层 edit_note 返回值
- 三层 SnapshotHistory 的 diff/回滚能力落地后，本面板的 edit_note 步骤可增加"查看改动"跳转（二期增强，双方接口已对齐）
- 两个计划共享 vault:onChanged 刷新机制与快照数据，无实施顺序强依赖；建议三、四层并行推进，四层先行（对话面板是用户可感知的主体验，三层是安全兜底）
