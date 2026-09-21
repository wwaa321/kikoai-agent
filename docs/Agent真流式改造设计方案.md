# Agent 真流式改造设计方案（思维链 + 最终回复）

> 版本：v1.0 ｜ 日期：2026-09-21 ｜ 状态：待实施
> 回滚基线：git commit `4f215ee`（改造前全量快照）

## 1. 背景与问题

产品定位纯桌面 Agent，日常对话全走 Agent 模式（`runAgentLoop`）。当前两个"非真流式"环节源于同一技术事实：**Agent Loop 的 LLM 调用未开启 `stream: true`**。

### 1.1 现状代码证据

| 环节 | 现状行为 | 代码位置 |
|---|---|---|
| LLM API 调用 | 非流式，主进程整块等待 | `electron/llm.ts:616` |
| 思维链 | 思考期间前端零增量；整块返回后一个 `agent-status` 事件全量推送 | `electron/llm.ts:662-671` |
| 最终回复 | 全文到手后按 8 字符/块、10ms/块模拟打字机（注释原文"模拟流式输出"） | `electron/llm.ts:685-692` |
| 前端步骤接收 | 一个事件 = push 一个步骤，无增量追加 | `src/components/ChatWindow.vue:1043` |

### 1.2 用户痛点

停顿感**只出现在思考阶段**：工具执行是真事件流，最终回复有打字机保底，唯思考期间（推理模型可达数十秒）前端零内容反馈。

## 2. 改造目标与非目标

### 2.1 目标

1. **思维链真流式**：reasoning delta 到达即推送，前端逐段追加显示（核心痛点）
2. **最终回复真流式**：content delta 实时转发，移除打字机模拟代码
3. **行为兼容**：工具调用、HITL、截断自愈、用户中断、历史保存保持原语义

### 2.2 非目标（明确不改）

| 项 | 理由 |
|---|---|
| `runAgentLoopOnce`（llm.ts:968） | 插件内部无 IPC 场景，保持非流式 |
| 普通模式（llm.ts:363-386） | 已是真流式；reasoning_content 不转发属独立问题，不扩 scope |
| 中间轮 content 展示语义 | 维持现状（工具轮 content 不进正文区），避免影响 DB 历史/笔记/context 组装 |
| heartbeat-service 广播 | 独立链路，与主对话无关 |

## 3. 技术方案

### 3.1 后端：流式累积器（新增）

建议独立文件 `electron/stream-accumulator.ts`（纯函数，便于单元测试）：

```ts
/** OpenAI 兼容流式响应累积器：content / reasoning / tool_calls 三路分片拼接 */
export class StreamAccumulator {
  content: string = '';               // 最终回复文本（逐段 append）
  reasoning: string = '';             // 思考链文本（逐段 append）
  finishReason: string | null = null; // 最后一个非空 finish_reason
  private toolCallMap = new Map<number, { id: string; name: string; arguments: string }>();

  /** 处理单个 delta，返回本片新增 reasoning 文本（用于增量推送） */
  ingest(delta: any): string | null;

  /** 流结束：按 index 排序重建与非流式结构一致的 tool_calls 数组 */
  buildToolCalls(): Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }> | undefined;
}
```

关键规则：

1. **reasoning 字段双兼容**：优先 `delta.reasoning_content`（DeepSeek-R1/通义 QwQ/智谱 GLM-Zero），为空再读 `delta.reasoning`（OpenRouter/部分兼容端）。**以首个非空字段锁定来源**，不混拼，防两字段同现导致内容重复。
2. **tool_calls 分片拼接**（最高风险点）：按 `delta.tool_calls[i].index` 分桶；`id`/`name` 首片记录（重复到达幂等覆盖）；`arguments` 逐段字符串 append，**流结束前不做 JSON 解析**；结束后 `JSON.parse` 校验，失败走既有"参数解析失败自愈"（llm.ts:730-742），不新增机制。
3. **finish_reason**：捕获最后非空值，沿用现状截断检测（llm.ts:696）。

### 3.2 后端：`runAgentLoop` 改造点

| 位置 | 改造 |
|---|---|
| llm.ts:616 | 加 `stream: true`，`for await` 消费流 |
| 流循环内 | reasoning 增量 → 节流后推 `agent-status`（3.3）；content 增量 → 乐观转发 `llm-chunk`（3.4） |
| llm.ts:656 | `assistantMessage` 改为流结束后**重建**（3.5） |
| llm.ts:662-671 | 原全量 reasoning 推送删除（增量已覆盖；非推理模型本就不推） |
| llm.ts:685-692 | 打字机播放删除，回复由流循环实时转发 |
| llm.ts:711 | `messages.push(assistantMessage)` 不变，push 重建对象 |

**兼容性兜底**：若服务商对 `stream: true` + `tools` 组合直接报错，catch 后**降级重试一次非流式**（复用现状路径）并记日志。最坏情况退回现状行为，不会比改造前更差。

### 3.3 事件协议：reasoning 增量推送

`AgentStep`（`electron/agent-tools.ts:54`）新增类型 `reasoning_delta`，复用 `reasoning` 字段承载**本片增量文本**。

推送规则：

1. **节流合并**：主进程 50ms 窗口或累积 ≥64 字符发一次（保序合并），流结束强制 flush，避免碎片打爆 IPC。
2. **首片即建步骤**：前端收到某 step 首个 `reasoning_delta` 创建 reasoning 步骤，后续片追加。
3. **协议不落库**：`reasoning_delta` 只是传输协议，前端追加到单个 reasoning 步骤对象上；`agentSteps` 中每 step 始终只有一个 reasoning 步骤，DB 无 schema 变化。
4. **保留 `reasoning` 全量类型**：向后兼容其他调用方。

### 3.4 最终回复：保守缓冲（V1 实测修订，原乐观转发方案已废弃）

原方案（乐观转发 + `llm-content-reset`）在实测中暴露实质缺陷：**模型先输出大段实质回复、之后才发起 tool_calls** 的场景下，已打印的回复前半段被 reset 误清空，下一轮仅输出后半段 → **实质内容丢失**（2026-09-21 三轮对话实测第三轮复现）。流中无法预知 content 之后是否还有 tool_calls，该风险不可根除。

修订方案：

1. content delta 流中**仅累积不转发**
2. 流结束后判定：纯回复轮 → 打字机播放（8 字符/10ms，与改造前一致）；工具轮 → 静默丢弃（改造前语义）
3. `llm-content-reset` 事件链路整体移除
4. 首字延迟零损失：非流式下 content 播放起点本就是"全文到手"，两种方案一致；思维链流式收益（核心痛点）完整保留

### 3.5 `assistantMessage` 重建（正确性关键）

流结束后重建与非流式**完全一致**的对象（llm.ts:711 push 历史、下一轮模型请求依赖）：

```ts
const assistantMessage: any = {
  role: 'assistant',
  content: acc.content,
  // 与非流式现状一致：SDK 原样对象含 reasoning_content，服务商端自行忽略
  reasoning_content: acc.reasoning || undefined,
  tool_calls: acc.buildToolCalls(), // 无则为 undefined
};
```

保留 `reasoning_content` 字段是为与现状 SDK 原样 push 行为逐字节一致，不引入新差异。

### 3.6 前端改造（ChatWindow.vue）

| 位置 | 改造 |
|---|---|
| `onAgentStatus`（:995） | 新增 `reasoning_delta` 分支：查找 `currentAgentSteps` 中**同 step 且 type==='reasoning'** 的最后步骤 append；无则新建。照旧 `lastMsg.agentSteps = [...currentAgentSteps.value]` + `scrollToBottom()` |
| 安全超时 | `reasoning_delta` 同样调用 `resetSafetyTimer()`，长思考不再依赖 120s 兜底 |
| `AgentStepDisplay`（:180） | type 联合加 `'reasoning_delta'`；`getStepIcon`/`getStepDescription` 渲染同 reasoning（预览截断复用，基于已累积文本） |
| `vite-env.d.ts:4` | `AgentStepStatus` 同步加 `'reasoning_delta'` |
| `<details>` 渲染（:1893） | 不变：展开时 `step.reasoning` 持续追加，响应式自动更新 |

## 4. 风险与缓解

| # | 风险 | 等级 | 缓解 |
|---|---|---|---|
| 1 | tool_calls arguments 拼接错误 | 高 | 累积器纯函数+单元测试；结束后 JSON.parse 校验，失败走既有自愈回执 |
| 2 | reasoning 字段服务商差异 | 中 | 双字段读取+首见锁定；ollama `‹think›` 内嵌 content 场景 V1 不拆（已知限制） |
| 3 | 服务商不支持 stream+tools | 中 | catch 后降级重试非流式一次，行为退回现状 |
| 4 | content 乐观转发的工具轮闪现 | 低 | `llm-content-reset` 清空；推理模型工具轮 content 为空，实际概率低 |
| 5 | IPC 高频推送 | 低 | 50ms/64 字符节流合并 |
| 6 | 流中断时的半截数据 | 低 | 与现状 abort 语义一致：break 走现有中断处理，已推步骤保留 |
| 7 | 影响全部 Agent 用户 | 高 | 分阶段 commit + Phase 3 全场景回归 + git 单 commit 粒度回滚 |

## 5. 分阶段实施与验证

每 Phase 独立 commit，任一阶段失败可单独 revert。

| Phase | 内容 | 验证标准 |
|---|---|---|
| 0（已完成） | git 基线 `4f215ee` | `git log` 可查 |
| 1 | 后端：StreamAccumulator + stream:true + reasoning_delta 节流推送 + llm-content-reset + 非流式降级兜底 | 手动对话：推理模型思维链逐段流出；非推理模型回复流式、工具调用正常 |
| 2 | 前端：reasoning_delta 追加分支 + 类型声明 + llm-content-reset 处理 | `<details>` 展开时实时追加；工具轮闪现文字被正确清空 |
| 3 | 回归测试（下表） | 全部通过后关闭本文档 |

**Phase 3 回归清单**：

- [ ] 推理模型（DeepSeek-R1/GLM-Zero 链路）：思维链流式、多轮工具间多次 reasoning、最终回复流式
- [ ] 非推理模型：无 reasoning 步骤、工具调用正常、工具轮 content 重置生效
- [ ] 单轮多 tool_calls：arguments 拼接正确（无自愈回执出现）
- [ ] HITL：请求等待/用户确认/用户拒绝三分支
- [ ] 截断自愈：max_tokens=length 时回执正常
- [ ] 用户中断：思考中/工具执行中/回复输出中三时机
- [ ] 刷新会话：agentSteps 历史完整（reasoning 全文、无 delta 碎片残留）
- [ ] 120s 安全超时不误触发（reasoning_delta 持续重置）

## 6. 回滚方案

1. **整体回滚**：`git revert` Phase 1/2 commit，或 `git reset --hard 4f215ee`（destructive，需用户确认）
2. **运行时降级**：Phase 1 内置非流式降级重试，不支持流式+tools 的服务商自动退回现状
3. **数据无迁移**：DB schema 无变化（reasoning_delta 不落库），无数据回滚需求

## 7. 决策点（已确认 2026-09-21）

1. **3.4 乐观转发**：✅ 初版采用乐观转发+工具轮重置；**当日实测发现实质内容丢失，已修订为保守缓冲**（见 3.4 修订记录）
2. **节流参数**：✅ 50ms / 64 字符
3. **ollama `‹think›` 内嵌拆分**：✅ V1 不支持，标记为已知限制

## 8. 实施记录与下一排期（v1.1，2026-09-21）

### 8.1 已实施

| 提交 | 内容 |
|---|---|
| 4f215ee | 改造前基线（可回滚锚点） |
| a8b93ef | 后端 stream:true + StreamAccumulator + reasoning 增量推送 |
| 4999089 | 前端 reasoning 增量追加渲染 |
| e327a1a | 乐观转发→保守缓冲（修复工具轮前回复前半段丢失） |
| （本次） | 状态文本修正：首个 content 片发送 `content` 步骤，右下角进度由"推理思考中"切换"回复生成中"（流式与降级路径均覆盖） |

### 8.2 遗留体感问题（保守缓冲的代价，下一排期解决）

思维链流式把 T0.7 锚点提前暴露后，content 生成期（T0.7→T1'）成为无正文反馈的空窗，时长随回复规模增长。状态文本修正消除了"不知在干嘛"的困惑，但正文仍需全文到达才开始播放。

### 8.3 下一排期候选方案（消除空窗的流式呈现）

- **方案 B**：乐观转发，工具轮前导文本保留在正文（ChatGPT 语义）。实现最小，但正文/DB 语义变更（2.2 节原"非目标"）。
- **方案 B'（推荐）**：乐观转发 + 工具轮前导文本**搬移**至步骤面板（move 代替 clear）——即"双区域"的轻量实现：正文区=最终回复直播区（生成即显示），过程面板=工具轮前导文本归档区。无内容丢失、正文语义不变、最终轮零跳动；仅"先回复后工具"的混合轮有一次搬移跳动。推理模型工具轮 content 通常为空，实际使用中几乎无跳动。成本约 40 行（后端恢复 llm-chunk 转发 + 工具轮检测时发 content 步骤携带全文，前端收到后搬入面板并清正文）。
- **方案 E（严格双区域）**：content 增量流式进过程面板（content_delta 事件，对称 reasoning_delta），流结束判定最终轮时"落位"至正文。面板全程直播、正文纯净，但**每轮**落位均有视觉跳动，实现成本最高（约 120 行，含落位移交与历史渲染兼容）。

三者中 B' 以最小成本达成双区域语义（正文=最终回复、面板=过程记录），且无 B 的语义污染、无 E 的每轮跳动。
