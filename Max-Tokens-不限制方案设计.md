# Max Tokens 不限制方案设计

> 版本：v1.2（2026-09-20 修复：Agent 路径"不限"未生效 + length 截断误判导致任务中途终止，见 3.8）
> 日期：2026-09-08 初版 / 2026-09-20 修订
> 关联问题：人格配置的 Max Tokens 在 Agent 长任务中造成输出截断，任务未完成即终止

## 一、背景与问题

### 1.1 核对结论

人格配置的 `max_tokens`（UI 滑块 256~16384，默认 2000）经 `getGlobalSettings()` 读出后，被原样传给全部 LLM 调用。存在三个问题：

1. **语义错误**：UI 语义是"回复长度"，实际却同时约束 Agent Loop 每一轮的工具调用参数 JSON + 代码输出。Agent 单轮需要输出大段内容时，2000 tokens 空间不足，导致任务被截断。
2. **截断静默**：`finish_reason === 'length'` 完全未处理。截断的半成品被当作最终答案直接输出给用户，零警告。
3. **思维链**：经核对，当前主力适配的 DeepSeek / DashScope(Qwen) / 智谱 GLM 推理模型，思维链（`reasoning_content`）**不计入** max_tokens（有独立的思考预算参数），因此思维链不是本次截断的主因。但 OpenAI o 系列（计入且参数名不兼容）与 Ollama/vLLM 本地部署的思考模型会计入，属于边缘风险。

### 1.2 方案方向（已确认）

采用"修正版 B 方案"：默认不限制输出长度，保留手动设置作为逃生口；Agent 路径单独兜底；补齐截断检测提示。

## 二、现状调用点全景

### A 类：人格配置驱动（本次改造对象）

| 调用方 | 位置 | 现状 |
|---|---|---|
| 普通聊天-流式 | `electron/llm.ts:309` | 直接传 `settings.max_tokens` |
| 普通聊天-非流式 | `electron/llm.ts:424` | 直接传 |
| Agent Loop（主） | `electron/llm.ts:550` | 直接传，每轮迭代复用 |
| Agent Loop Once | `electron/llm.ts:918` | 直接传 |
| Task Workspace | `electron/task-workspace/agent-runner.ts:593` | 已兜底 `Math.max(值, 8192)`（唯一正确先例） |
| Heartbeat 主动消息 | `electron/extension-tools/heartbeat-service.ts:613,629` | `rule.modelConfig?.maxTokens ?? profile?.max_tokens ?? 2000` |
| Scheduler 定时任务 | `electron/extension-tools/scheduler-service.ts:172,186` | `profile?.max_tokens ?? 2000` |
| Communication 通信 | `electron/extension-tools/communication-service.ts:343,357` | `profile?.max_tokens ?? 2000` |

### B 类：任务定制硬编码（不动）

`memory-service.ts`（150 / 800 / 8192）、`knowledge-base.ts`（200）、`vision-agent-tools.ts`（100 / 1500）、`heartbeat-service.ts:404`（1500）。这些是摘要/提取/判断类小任务，按任务语义定制上限，合理，保留。

### C 类：独立配置体系（不动）

AAA Runtime（`ai-action-runner.ts:109` 的 `action.maxTokens ?? 800`）——插件动作自带配置约定，与人格配置无关，保留。

## 三、关键设计决策

### 3.1 "不限制"用哨兵值 0 表示（不用 NULL）

- DB 列 `max_tokens INTEGER DEFAULT 2000`，存 0 表示不限制。
- **理由**：若存 NULL，各处 `profile.max_tokens ?? 2000` 兜底链会把 NULL 误兜成 2000，语义混乱；而 `0 ?? 2000` 返回 0（`??` 只兜 null/undefined），现有兜底链对 0 天然免疫，改造面最小。
- **注意**：0 是非法 API 参数（OpenAI 要求 >0），所有传参点必须条件展开，禁止把 0 直接传给 API。

### 3.2 传参统一走工具函数

新增 `applyMaxTokens(body, maxTokens)`：值 >0 时写入 `body.max_tokens`，否则不写字段（API 走自身默认）。所有 A 类调用点统一使用，禁止散落的条件判断。

```ts
// electron/llm.ts 顶部导出，供各服务复用
export function applyMaxTokens<T extends Record<string, any>>(body: T, maxTokens?: number | null): T {
  const v = Number(maxTokens);
  if (Number.isFinite(v) && v > 0) body.max_tokens = v;
  return body;
}
```

### 3.3 路径策略：聊天型与 Agent 型分开

| 路径 | 策略 | 理由 |
|---|---|---|
| 普通聊天（流式/非流式） | 0 → 不传；>0 → 传原值 | 聊天场景可接受 API 默认值；用户对长度有要求时手动设置 |
| Agent Loop（主 / Once） | `Math.max(有效值, 8192)`，其中有效值 = 用户值 >0 ? 用户值 : 8192 | **关键**：不传时各家 API 默认值不可控（1024~4096，见 3.5），Agent 工具参数 JSON 会被截断。8192 是 Task Workspace 已实践验证的安全值（deepseek-v4 上限 8192，qwen / glm / ollama 上限均更高） |
| Heartbeat / Scheduler / Communication | 实施时按调用上下文归类：生成消息类 → 聊天型策略；执行任务类 → Agent 型策略 | 三服务各有两种用途，不能一刀切 |
| Task Workspace | 维持现状 `Math.max(值, 8192)` | 已正确 |

**Agent 路径强制 ≥8192 的语义说明**：人格 max_tokens 的 UI 语义是"回复长度"，工具调用参数不是"回复"。用户显式设 2000 是想控制回复长度，而非让 Agent 的工具参数被截断导致任务失败。此设计将两种语义解耦。

### 3.8 v1.2 修复：实际使用反馈的两个缺陷（2026-09-20）

用户实际使用中（人格已勾选"不限制"）仍频繁触发截断提示，且集中在 Agent 执行工具的轮次。排查确认两个叠加缺陷：

1. **"不限"在 Agent 路径未真正生效**：v1.1 实现将"不限"（0）在 Agent 路径强制转为 8192 传给 API。长任务（大工具参数 JSON、推理模型思考输出）单轮超过 8192 即触发 `finish_reason: 'length'`，违背"不限制"的用户意图。
2. **length 截断误判导致 Agent 中途终止**：Agent Loop 以 `finishReason !== 'tool_calls'` 判定"最终回复"，但截断发生时 finish_reason 为 `'length'` 且 tool_calls 可能仍存在（部分调用完整可用）——Agent 被误判为已给出最终答案而终止，截断半成品直接输出。

**修复内容**：

- `resolveAgentMaxTokens()` 语义修正：用户"不限制"（0）→ 返回 undefined 不传该字段（真正由模型/服务商决定上限）；显式设置 >0 → 仍取 `Math.max(值, 8192)`（保留 D2 对显式值的保护）。即"不限就是真不限；设置了值才保护任务交付"。
- **误判修复**（5 处 Agent Loop：llm.ts 主 Loop / Once、heartbeat、scheduler、communication、task-workspace）：分流条件改为只看 `tool_calls` 是否存在，不看 finish_reason。截断发生时截断的工具调用走 JSON 解析失败自愈（错误回传 LLM，下一轮精简重试），Agent 不再中途终止。
- 截断提示文案动态化（`buildTruncationNotice()`）：用户已开"不限"时提示"已达模型自身输出上限，可回复'继续'"（不再误导用户去调整设置）；设了具体值时才引导调整。
- Task Workspace 传参同步改造（0 → 不传）。

### 3.4 UI 改造（Settings.vue）

1. Max Tokens 表单组新增复选框 **"不限制回复长度"**（默认勾选）：
   - 勾选时：禁用并置灰滑块，`profileForm.max_tokens = 0`
   - 取消勾选时：滑块生效（256~16384，默认 4096）
2. 列表 meta 展示 `M: {{ p.max_tokens }}` 改为：值为 0 时显示 `M: 不限`
3. hint 文案更新：`"不限制时由模型与服务商决定输出上限；部分服务商默认上限较小，若回复过短可取消勾选并手动设置。"`

### 3.5 风险：不传时各家 API 默认值差异（本设计最重要的发现）

"不传 max_tokens"不等于"用到模型最大值"，而是用 API 各自的默认值，且**各家不一致**：

| 服务商 | 不传时的行为（需实测核对，见 6.3） |
|---|---|
| OpenAI | 模型输出上限（符合直觉） |
| DeepSeek | 默认值（历史上为 4096，非 8192 上限） |
| DashScope (Qwen) | 默认值（历史上为 2048） |
| 智谱 GLM | 默认值（历史上为 1024，偏小） |
| Ollama | 本地部署行为不定 |

**应对**：普通聊天接受该行为（比现状 2000 不差或更好），hint 引导用户手动设置；Agent 路径因强制 8192 兜底完全不受影响。不维护"厂商→上限映射表"（新模型迭代过快，映射表腐化成本高于收益）。

### 3.6 存量数据迁移

- 在 `electron/db.ts` 现有 migration 链路中新增一条：`UPDATE personality_profiles SET max_tokens = 0`（幂等，配合版本标记执行一次）。
- **理由**：存量值（2000/4000/3000）全部来自历史默认与内置种子，不是用户深思熟虑的选择；且 2000 正是本次要修复的截断元凶。
- `db.ts` 内置人格种子数据（第 888~948 行）同步改为 0。
- `app_settings` 表中遗留的 `max_tokens` 键（llm.ts:999 的兜底读取路径）同样迁移为 0。

### 3.7 截断检测与提示

即使不限制，模型自身物理上限仍可能触发 `finish_reason === 'length'`（如任务真需要 10K 而 deepseek-v4 单轮上限 8K）。补齐三处：

1. **普通流式**（`llm.ts:315-322`）：流式循环中记录最后一个非空 `chunk.choices[0].finish_reason`，结束后若为 `'length'`，通过 `llm-chunk` 追加提示。
2. **Agent Loop 最终回复分支**（`llm.ts:603`）：`finishReason === 'length'` 时，在内容输出完毕后追加提示。
3. **Agent tool_calls 截断**：现有 `JSON.parse` 失败自愈机制已覆盖，仅在错误回执文案中补充"若因输出长度被截断，请精简参数"引导（对齐 `agent-runner.ts:254` 的既有措辞）。

统一提示常量：`"⚠️ 回复已达模型输出上限被截断。可在设置 → 人格配置中调整 Max Tokens，或稍后让 AI 继续。"`

## 四、明确不做的事

1. **不做自动续写（continuation）**：截断时自动回填半成品并请求"继续"。复杂度高（拼接、上下文回填、重复内容检测），等本方案上线后观察真实截断频率再评估。
2. **不做厂商上限映射表**：见 3.5。
3. **不做思考模型参数适配**（`thinking_budget` / `enable_thinking` / `reasoning_effort` 透传）：主力厂商思维链不计入 max_tokens，非本次主因。
4. **不动 B / C 类调用点**：见第二节。
5. **不处理普通流式模式下 `reasoning_content` 丢失问题**：与本次目标无关，另立问题追踪。

## 五、实施清单

| # | 文件 | 改动 |
|---|---|---|
| 1 | `electron/llm.ts` | 新增 `applyMaxTokens()`；4 处调用点改造（流式 309、非流式 424、Agent 550、Once 918）；流式 finish_reason 捕获；length 提示常量与两处追加；tool_calls 解析错误文案增强 |
| 2 | `electron/db.ts` | migration：存量 `personality_profiles.max_tokens` 置 0、`app_settings` 遗留键置 0；种子数据置 0 |
| 3 | `electron/profile.ts` | 核对 saveProfile / 导入链路对 0 的透传（`?? 2000` 兜底对 0 免疫，预计无需改动，仅验证） |
| 4 | `electron/extension-tools/heartbeat-service.ts` | 613 行读取链保持（0 免疫）；629 行传参走 `applyMaxTokens` |
| 5 | `electron/extension-tools/scheduler-service.ts` | 172/186 行同上，按上下文归类聊天型/任务型 |
| 6 | `electron/extension-tools/communication-service.ts` | 343/357 行同上 |
| 7 | `src/components/Settings.vue` | "不限制"复选框 + 滑块联动；表单默认 0；meta 列表"不限"展示；hint 更新 |
| 8 | `electron/task-workspace/agent-runner.ts` | 不动（现状已正确） |

## 六、测试计划

### 6.1 单元验证

- `applyMaxTokens()`：0 / null / undefined / 负数 / 正常值 / NaN 的边界行为
- 迁移幂等性：重复执行不产生副作用

### 6.2 功能验证（人工）

- 普通聊天：默认不限，回复自然结束；手动设 256，验证短回复生效
- Agent 长任务（写代码）：默认配置下不再出现参数截断；对话日志确认 Agent 路径实际传值为 8192
- 截断提示：用小 max_tokens（如 256）+ 长文任务，确认提示文案出现
- 人格切换：不同人格的 0 / 自定义值各自生效

### 6.3 服务商实测（不传行为核对）

对 5 家预设 Provider 各跑一次不传 `max_tokens` 的调用，记录实际默认输出上限，回填 3.5 节表格，必要时更新 UI hint 文案：
DeepSeek / DashScope / Zhipu / OpenAI / Ollama

## 七、待用户确认的决策点

| # | 决策 | 推荐 | 备选 |
|---|---|---|---|
| D1 | 存量人格配置全量迁移为 0（不限制） | 是：存量值是历史默认非用户选择 | 否：保留存量值，仅新配置默认 0 |
| D2 | Agent 路径强制 `Math.max(有效值, 8192)`，忽略用户小于 8192 的设置 | 是：语义解耦，保障任务交付 | 否：Agent 路径完全尊重用户值（含 0 → 不传，接受 API 默认风险） |
| D3 | 滑块上限维持 16384 | 是：主流模型单轮上限 8K~16K，够用 | 提到 32768（注意 DeepSeek 传超 8192 会报 400） |
| D4 | 截断提示文案中带"让 AI 继续"引导（但本期不实现自动续写） | 是：给用户可操作指引 | 仅提示被截断，不给续写引导 |
