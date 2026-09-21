# Task Workspace Agent 能力评估与改进建议

> 评估日期: 2026-07-15
> 评估对象: Task Workspace Agent Runner + Agent Tools
> 对比基准: 对话窗口（ChatWindow）默认 Agent
> 核心文件:
> - [agent-runner.ts](file:///d:/project/kikoai_plus/electron/task-workspace/agent-runner.ts)
> - [agent-tools.ts](file:///d:/project/kikoai_plus/electron/task-workspace/agent-tools.ts)
> - [llm.ts](file:///d:/project/kikoai_plus/electron/llm.ts)（对比基准）
> - [agent-tools.ts](file:///d:/project/kikoai_plus/electron/agent-tools.ts)（对比基准）
> - [agent-definitions.ts](file:///d:/project/kikoai_plus/electron/extension-tools/agent-definitions.ts)（对比基准）

---

## 一、核心结论

Task Workspace Agent 当前是一个**完全孤立的 Agent**：仅拥有 2 个工具（`task_ws_render_frame` + `task_ws_update_state`），系统提示中不包含任何用户上下文信息。对比对话窗口 Agent 的 40+ 工具和 5 层上下文注入，任务空间 Agent 在信息获取、外部交互、用户个性化方面存在**严重能力缺口**。

以设计文档的验收场景"青岛旅行攻略"为例：当前 Agent **无法搜索互联网查询机票/酒店**、**无法获知当前日期**、**无法访问用户记忆中的偏好**、**无法将攻略保存到笔记**——这些恰恰是完成旅行规划任务所必需的能力。

---

## 二、对比分析

### 2.1 工具集对比

| 能力分类 | 对话窗口 Agent | 任务空间 Agent | 缺口影响 |
|---|---|---|---|
| **帧渲染** | — | ✅ `task_ws_render_frame` | 任务空间特有，正常 |
| **状态更新** | — | ✅ `task_ws_update_state` | 任务空间特有，正常 |
| **时间感知** | ✅ `current_time` | ❌ 缺失 | Agent 不知道当前日期，无法规划"下周""明天"等时间相关任务 |
| **互联网搜索** | ✅ `web_search` + `web_fetch` + `web_open` | ❌ 缺失 | **致命缺口**：无法查询机票/酒店/天气/景点等实时信息，帧内数据只能靠 LLM 自身知识（可能过时或错误） |
| **知识库检索** | ✅ `search_knowledge_base` + `get_knowledge_note` | ❌ 缺失 | 无法检索用户已索引的笔记资料 |
| **笔记仓库** | ✅ `read_note` / `search_vault` / `create_note` 等 10 个 | ❌ 缺失 | 无法读取/保存任务相关笔记，任务成果无法沉淀 |
| **HITL 交互** | ✅ `ask_user`（动态 input/select） | ❌ 缺失 | 只能通过帧按钮交互，无法在生成过程中向用户提问收集关键信息 |
| **备忘录/待办** | ✅ `memo_create` / `todo_add` 等 7 个 | ❌ 缺失 | 无法在任务过程中创建待办或备忘 |
| **系统通知** | ✅ `send_notification` | ❌ 缺失 | 任务完成/长时间运行时无法通知用户 |
| **文件操作** | ✅ `save_file` / `save_from_url` / `read_workspace_file` | ❌ 缺失 | 无法保存任务产出文件（如生成的图片、文档） |
| **情绪表达** | ✅ `express_emotion` | ❌ 缺失 | 无侧边栏情绪反馈（影响较小） |
| **对话历史** | ✅ `search_conversations` / `get_conversation_messages` | ❌ 缺失 | 无法回溯用户之前讨论过的相关内容 |
| **定时任务** | ✅ `scheduler_create_task` 等 | ❌ 缺失 | 无法为任务设置后续提醒 |
| **通信模块** | ✅ `communication_send_email` 等 | ❌ 缺失 | 无法发送邮件（如将攻略发送给用户） |
| **能力中心** | ✅ `capability_discover` + `capability_execute` | ❌ 缺失 | 无法调用 AAA 注册的扩展能力 |
| **视觉识别** | ✅ `vision_analyze` | ❌ 缺失 | 无法识别图片内容（影响较小） |
| **记忆读写** | ✅ `memory_search` / `memory_write` 等 | ❌ 缺失 | 无法检索/写入记忆 |

**工具数量对比**: 对话窗口 40+ 个 vs 任务空间 2 个

### 2.2 系统提示上下文对比

| 上下文层 | 对话窗口 Agent | 任务空间 Agent | 缺口影响 |
|---|---|---|---|
| **用户人格配置** | ✅ `personality_profiles.system_prompt` 注入 messages[0] | ❌ 仅用硬编码提示 | Agent 不了解用户设定的 AI 人格、语气偏好 |
| **Agent 身份** | ✅ 核心记忆 identity 类别 | ❌ 硬编码 "你是 Task Workspace 助手" | 无法体现用户自定义的 Agent 身份 |
| **用户画像** | ✅ 核心记忆 user_profile 类别 | ❌ 缺失 | 不知道用户姓名、职业、偏好等，生成内容缺乏个性化 |
| **长期事实** | ✅ 核心记忆 long_term_fact 类别 | ❌ 缺失 | 无法利用用户积累的事实知识 |
| **经验总结** | ✅ 反思记忆（按置信度排序 Top 5） | ❌ 缺失 | 无法借鉴过往经验规则 |
| **相关活跃记忆** | ✅ FTS5 全文检索匹配当前任务 | ❌ 缺失 | 无法自动关联与当前任务相关的记忆 |
| **当前时间** | ✅ `current_time` 工具（Agent 可主动调用） | ❌ 无工具 + 提示中无注入 | Agent 完全没有时间感知 |
| **HITL 规则** | ✅ agentSystemSuffix 中详述 | ❌ 缺失 | Agent 不了解可向用户提问的能力 |
| **工具使用指引** | ✅ 按需注入（视觉/文件等） | ❌ 仅描述帧渲染工具 | Agent 不知道还能做什么 |
| **行为指导** | ✅ 记忆服务注入 | ❌ 缺失 | — |
| **任务 State** | — | ✅ completedItems / currentPhase / pendingItems | 任务空间特有，正常 |
| **当前帧上下文** | — | ✅ 帧序号 / 标题 / 动作列表 | 任务空间特有，正常 |

### 2.3 架构对比

```mermaid
flowchart LR
    subgraph Chat["对话窗口 Agent"]
        direction TB
        C1["人格配置 system_prompt"] --> C3["Agent Loop"]
        C2["记忆上下文<br/>5层注入"] --> C3
        C4["Agent 后缀<br/>HITL/工具指引"] --> C3
        C5["DynamicToolRegistry<br/>40+ 工具"] --> C3
    end

    subgraph Task["任务空间 Agent"]
        direction TB
        T1["硬编码系统提示"] --> T3["Agent Loop"]
        T2["Task State"] --> T3
        T4["getToolDefinitions<br/>2 工具"] --> T3
    end

    style C1 fill:#c8e6c9,color:#1a5e20
    style C2 fill:#c8e6c9,color:#1a5e20
    style C4 fill:#c8e6c9,color:#1a5e20
    style C5 fill:#c8e6c9,color:#1a5e20
    style T1 fill:#fff3e0,color:#e65100
    style T4 fill:#fff3e0,color:#e65100
```

---

## 三、具体问题分析

### 3.1 互联网搜索能力缺失（致命）

**现象**: 任务空间的 Agent 在生成帧时，所有数据完全依赖 LLM 自身的参数知识。对于"青岛旅行攻略"这类需要实时信息的任务，Agent 无法查询当前的机票价格、酒店空房、天气状况。

**根因**: [agent-tools.ts:35-37](file:///d:/project/kikoai_plus/electron/task-workspace/agent-tools.ts#L35-L37) 的 `getToolDefinitions()` 只返回 `RENDER_FRAME_DEF` 和 `UPDATE_STATE_DEF`，不包含任何外部信息获取工具。对话窗口的 `web_search` 等工具注册在 [browser-agent-tools.ts](file:///d:/project/kikoai_plus/electron/extension-tools/browser-agent-tools.ts) 中，通过 [main.ts:300-302](file:///d:/project/kikoai_plus/electron/main.ts#L300-L302) 注册到 `dynamicToolRegistry`，但任务空间 Agent 不使用 `dynamicToolRegistry`。

**影响**: 帧内呈现的数据（如景点门票价格、航班信息）可能是 LLM 凭记忆编造的，存在事实性错误风险。

### 3.2 时间感知缺失

**现象**: Agent 不知道当前日期时间。用户说"下周去青岛"，Agent 无法判断"下周"具体是哪几天。

**根因**: 
1. [agent-runner.ts:470-498](file:///d:/project/kikoai_plus/electron/task-workspace/agent-runner.ts#L470-L498) 的 `buildSystemPrompt` 不注入当前时间
2. 工具列表中无 `current_time` 工具

**对比**: 对话窗口 Agent 可通过 `current_time` 工具主动获取时间（[agent-tools.ts:124-140](file:///d:/project/kikoai_plus/electron/agent-tools.ts#L124-L140)）。

### 3.3 用户上下文完全缺失

**现象**: 任务空间 Agent 不了解用户是谁、有什么偏好、之前做过什么。

**根因**: [agent-runner.ts:336](file:///d:/project/kikoai_plus/electron/task-workspace/agent-runner.ts#L336) 的 `buildSystemPrompt` 是一个纯硬编码字符串，不读取：
- `personality_profiles` 表（用户人格配置）
- `memory_core` 表（核心记忆：身份/原则/用户画像/长期事实）
- `memory_reflection` 表（反思记忆）
- `memory_active` 表（活跃记忆）

**对比**: 对话窗口在 [llm.ts:172-211](file:///d:/project/kikoai_plus/electron/llm.ts#L172-L211) 中注入了 `settings.system_prompt` + `memoryService.buildMemoryPrompt(taskDescription)`，后者包含 5 层记忆上下文（[memory-service.ts:1921-2017](file:///d:/project/kikoai_plus/electron/memory-service.ts#L1921-L2017)）。

### 3.4 任务成果无法沉淀

**现象**: Agent 生成的帧数据仅存在 SQLite 中，无法保存到笔记仓库或工作空间文件。

**根因**: 缺少 `create_note`、`save_file` 等工具。用户如果想将攻略导出为笔记，需要手动复制粘贴。

### 3.5 Agent Loop 无法向用户提问

**现象**: 当 Agent 在生成帧的过程中需要关键信息（如"您计划几号出发？"），只能通过帧的 actions 按钮让用户选择，无法在生成过程中发起 HITL 交互。

**根因**: 缺少 `ask_user` 工具，且 Agent Loop ([agent-runner.ts:356-435](file:///d:/project/kikoai_plus/electron/task-workspace/agent-runner.ts#L356-L435)) 不支持 HITL 机制。

---

## 四、改进建议

### 4.1 方案选择

改进核心矛盾在于：**任务空间 Agent 设计为独立 Agent Loop（不复用 ChatWindow 的 LLM Loop）**，这是架构设计的有意决策（project_memory 约束：不复用 ChatWindow LLM Loop）。因此不能简单地将任务空间 Agent 接入 `dynamicToolRegistry`，而应在保持独立性的前提下**选择性地注入必要工具和上下文**。

建议分两个阶段实施：

### 4.2 Phase A: 上下文注入（低成本，高收益）

**目标**: 让任务空间 Agent 具备与对话窗口 Agent 相同的上下文感知能力。

#### A1. 注入用户人格配置

在 `agent-runner.ts` 的 `run()` 方法中，`getGlobalSettings()` 已读取 `personality_profiles` 表的 `system_prompt`，但目前仅用于取 `temperature` 和 `max_tokens`，**未使用 `system_prompt` 字段**。

```typescript
// agent-runner.ts run() 方法中，构造系统提示时注入人格配置
const settings = await this.getGlobalSettings();
const systemPrompt = this.buildSystemPrompt(
  state,
  currentFrameContext ?? null,
  isRebuild,
  settings.system_prompt,  // 新增参数
);
```

`buildSystemPrompt` 方法在硬编码提示之前 prepend 用户人格配置。

#### A2. 注入记忆上下文

复用 `MemoryService.buildMemoryPrompt(taskDescription)`，将任务描述作为 `taskDescription` 传入：

```typescript
// agent-runner.ts run() 方法中
const memService = getMemoryService();
let memoryPrompt = '';
if (memService) {
  // 检查记忆模块是否启用
  const enabled = await this.isMemoryEnabled();
  if (enabled) {
    memoryPrompt = await memService.buildMemoryPrompt(triggerMessage) || '';
  }
}
const systemPrompt = this.buildSystemPrompt(state, currentFrameContext, isRebuild, settings.system_prompt, memoryPrompt);
```

#### A3. 注入当前时间

在 `buildSystemPrompt` 中直接注入当前时间（无需工具调用）：

```typescript
const now = new Date().toLocaleString('zh-CN', { hour12: false });
prompt = `当前时间: ${now}\n\n` + prompt;
```

#### A4. 注入 HITL 规则提示

在系统提示中补充 HITL 能力说明（即使暂不实现 `ask_user` 工具，也让 Agent 知道可通过帧按钮向用户收集信息）。

**改动范围**: 仅 [agent-runner.ts](file:///d:/project/kikoai_plus/electron/task-workspace/agent-runner.ts) 的 `run()` + `buildSystemPrompt()` 方法。

### 4.3 Phase B: 工具扩展（中等成本，关键收益）

**目标**: 为任务空间 Agent 选择性地注入外部能力工具，同时保持独立 Agent Loop 架构。

**核心原则**: 所有改动限定在 `electron/task-workspace/` 模块内，不修改对话模块等外部代码。通过**只读导入** `dynamicToolRegistry` 单例来获取已启用的工具，自动尊重工具箱的启用/禁用状态。

#### B1. 工具箱启用/禁用机制分析

项目中工具分两类，可用性控制机制不同：

| 工具类型 | 来源 | 可用性控制 |
|---|---|---|
| **核心工具** | `agentTools`（[agent-tools.ts](file:///d:/project/kikoai_plus/electron/agent-tools.ts)） | 始终可用，注册为 `coreTools`，无启用/禁用开关 |
| **扩展工具** | `extensionAgentTools`、`memoryAgentTools`、`browserAgentTools` 等 | 通过工具箱 UI 控制，注册为 `extensionTools`，仅在 `enabledFunctionNames` 或 `autoEnabledFunctionNames` 中时可用 |

[toolbox-service.ts:70-81](file:///d:/project/kikoai_plus/electron/toolbox-service.ts#L70-L81) 的 `getAvailableTools()` 方法已实现过滤逻辑：

```typescript
getAvailableTools(): AgentTool[] {
  const tools: AgentTool[] = [];
  // 核心工具：全部返回
  for (const tool of this.coreTools.values()) {
    tools.push(tool);
  }
  // 扩展工具：仅返回已启用的
  for (const [name, tool] of this.extensionTools) {
    if (this.isExtensionEnabled(name)) {  // enabledFunctionNames || autoEnabledFunctionNames
      tools.push(tool);
    }
  }
  return tools;
}
```

**方案**: 任务空间 Agent 在 `run()` 方法中调用 `dynamicToolRegistry.getAvailableTools()` 获取当前可用的工具列表。这样：
- 核心工具（如 `current_time`、`search_knowledge_base`）自动可用
- 扩展工具（如 `web_search`、`memory_search`）仅在用户于工具箱中启用时才注入
- 无需重复实现启用/禁用过滤逻辑

#### B2. 建议注入的工具清单（按优先级）

以下工具通过 `dynamicToolRegistry.getAvailableTools()` 获取后，经适配层过滤（排除不适用工具 + 排除 HITL 工具）后注入任务空间 Agent：

| 优先级 | 工具名 | 来源 | 类型 | 理由 |
|---|---|---|---|---|
| **P0** | `current_time` | agent-tools.ts | 核心 | 时间感知是基础能力，且无副作用 |
| **P0** | `web_search` | browser-agent-tools.ts | 扩展 | 实时信息查询，任务规划必备 |
| **P0** | `web_fetch` | browser-agent-tools.ts | 扩展 | 配合 web_search 抓取网页内容 |
| **P0** | `memory_search` | memory-agent-tools.ts | 扩展 | 检索用户长期记忆（偏好/事实/经验），个性化任务规划 |
| **P0** | `memory_write` | memory-agent-tools.ts | 扩展 | 将任务中获得的重要信息写入记忆（如用户偏好、项目背景） |
| **P1** | `search_knowledge_base` | agent-tools.ts | 核心 | 检索用户知识库，复用已有资料 |
| **P1** | `create_note` | agent-tools.ts | 核心 | 将任务成果保存为笔记 |
| **P1** | `search_vault` | agent-tools.ts | 核心 | 搜索笔记仓库中相关内容 |
| **P1** | `memory_explore_relations` | memory-agent-tools.ts | 扩展 | 探索记忆关系图谱，发现记忆间依赖关系 |
| **P2** | `save_file` | agent-tools.ts | 核心 | 保存任务产出的文件 |
| **P2** | `list_workspace_files` | agent-tools.ts | 核心 | 列出工作空间文件 |
| **P2** | `read_workspace_file` | agent-tools.ts | 核心 | 读取工作空间文件 |
| **P2** | `send_notification` | agent-tools.ts | 核心 | 长时间任务完成时通知用户 |
| **P2** | `todo_add` | agent-definitions.ts | 扩展 | 为任务创建待办项 |
| **P2** | `memory_reflect` | memory-agent-tools.ts | 扩展 | 对任务领域进行反思总结，提炼经验规则 |
| **P3** | `memo_create` | agent-definitions.ts | 扩展 | 创建备忘录 |
| **P3** | `scheduler_create_task` | agent-definitions.ts | 扩展 | 设置后续提醒 |

> **注意**: 标记为"扩展"的工具仅在用户于工具箱中启用对应模块后才可用；标记为"核心"的工具始终可用。实际注入的工具列表由 `dynamicToolRegistry.getAvailableTools()` 动态决定，无需硬编码。

#### B3. 适配层设计（在任务空间模块内实现）

**B3.1 扩展 `ToolExecutionContext`**

当前 [agent-tools.ts:16-22](file:///d:/project/kikoai_plus/electron/task-workspace/agent-tools.ts#L16-L22) 的 `ToolExecutionContext` 缺少 `db` 字段，而通用 `AgentTool.execute(args, db)` 需要数据库引用。需在任务空间模块内扩展：

```typescript
// agent-tools.ts（任务空间自己的，非对话模块的）

import type sqlite3 from 'sqlite3';
import { dynamicToolRegistry } from '../toolbox-service';  // 只读导入单例，不修改外部代码

export interface ToolExecutionContext {
  taskId: string;
  frameManager: FrameManager;
  stateManager: StateManager;
  isRebuild: boolean;
  db: sqlite3.Database;  // 新增：供 dynamicToolRegistry.executeTool 使用
}
```

**B3.2 工具过滤与执行桥接**

在 `agent-runner.ts` 中新增工具构建方法：

```typescript
/** 不适用于任务空间的工具（依赖 ChatWindow IPC 或语义不相关） */
const EXCLUDED_TOOLS = new Set([
  'express_emotion',           // 依赖 ChatWindow 侧边栏情绪面板
  'search_conversations',      // 对话历史检索依赖会话上下文
  'get_conversation_messages', // 同上
  'ask_user',                  // HITL 依赖 ChatWindow 面板（Phase C 再考虑帧内 HITL）
]);

/**
 * 从 dynamicToolRegistry 获取可用工具，过滤后返回定义和执行器
 *
 * 过滤规则：
 * 1. 排除 EXCLUDED_TOOLS 中的工具
 * 2. 排除带 x-hitl 声明的工具（任务空间无 HITL 面板，无法安全执行）
 * 3. 排除任务空间自身的工具（task_ws_render_frame / task_ws_update_state，由本地 executeTool 处理）
 */
private buildExternalTools(): { definitions: any[]; execute: (name: string, args: any, ctx: ToolExecutionContext) => Promise<string | null> } {
  const availableTools = dynamicToolRegistry.getAvailableTools();

  const filtered = availableTools.filter(tool => {
    const name = tool.definition.function.name;
    // 排除黑名单工具
    if (EXCLUDED_TOOLS.has(name)) return false;
    // 排除任务空间自身工具
    if (name === 'task_ws_render_frame' || name === 'task_ws_update_state') return false;
    // 排除带 x-hitl 声明的工具（任务空间无 HITL 面板）
    if (tool.definition.function['x-hitl']) return false;
    return true;
  });

  const definitions = filtered.map(t => t.definition);
  const nameSet = new Set(filtered.map(t => t.definition.function.name));

  return {
    definitions,
    execute: async (name, args, ctx) => {
      if (!nameSet.has(name)) return null;
      // 通过 dynamicToolRegistry 执行，自动路由到正确的 execute 方法
      return dynamicToolRegistry.executeTool(name, args, ctx.db);
    },
  };
}
```

**B3.3 在 `run()` 方法中整合**

```typescript
// agent-runner.ts run() 方法中

// 构建工具列表：任务空间自身 2 个工具 + 外部可用工具
const externalTools = this.buildExternalTools();
const tools = [
  ...getToolDefinitions(),           // task_ws_render_frame + task_ws_update_state
  ...externalTools.definitions,      // 动态获取的已启用外部工具
];

// Agent Loop 中工具执行处
let result: string;
if (toolName === 'task_ws_render_frame' || toolName === 'task_ws_update_state') {
  // 任务空间自身工具，走本地 executeTool
  result = await executeTool(toolName, args, toolCtx);
} else {
  // 外部工具，走 dynamicToolRegistry
  const extResult = await externalTools.execute(toolName, args, toolCtx);
  result = extResult ?? `工具未找到: ${toolName}`;
}
```

#### B4. HITL 过滤策略

部分通用工具带 `x-hitl` 声明（如 `update_note`、`delete_note`、`move_note`、`rename_folder`、`save_from_url`），在对话窗口中会弹出 HITL 确认面板。任务空间 Agent Loop 没有 HITL 机制，**直接过滤掉所有带 `x-hitl` 声明的工具**，只注入只读或低风险工具。

| 被过滤的工具 | 原因 |
|---|---|
| `ask_user` | HITL 动态交互，依赖 ChatWindow IPC |
| `update_note`（覆盖写入） | x-hitl 声明确认 |
| `delete_note` | x-hitl 声明确认 |
| `move_note` / `rename_folder` | x-hitl 声明确认 |
| `save_from_url` | x-hitl 声明确认 |
| `express_emotion` | 依赖 ChatWindow 侧边栏 |

高风险写操作工具留到 Phase C 实现帧内 HITL 后再接入。

### 4.4 Phase C: 深度集成（长期，可选）

| 改进项 | 描述 |
|---|---|
| 帧内 HITL | 当 Agent 需要用户输入或确认高风险操作时，生成一个特殊的"提问帧/确认帧"，用户在帧内交互后继续生成 |
| 跨模块联动 | 任务完成后自动创建待办、备忘录、定时提醒 |
| 对话历史桥接 | 允许任务空间 Agent 搜索对话历史，将相关对话内容作为任务上下文 |
| 能力中心接入 | 通过 `capability_discover` + `capability_execute` 调用 AAA 注册的扩展能力 |

---

## 五、实施优先级

```mermaid
flowchart LR
    subgraph PhaseA["Phase A: 上下文注入"]
        A1["A1 注入人格配置"] --> A2["A2 注入记忆上下文"]
        A2 --> A3["A3 注入当前时间"]
        A3 --> A4["A4 注入 HITL 提示"]
    end

    subgraph PhaseB["Phase B: 工具扩展"]
        B1["B1 ToolExecutionContext<br/>加 db 字段"] --> B2["B2 适配层<br/>dynamicToolRegistry + 过滤"]
        B2 --> B3["B3 整合到 run()<br/>工具定义合并 + 执行路由"]
    end

    subgraph PhaseC["Phase C: 深度集成"]
        C1["帧内 HITL"]
        C2["跨模块联动"]
    end

    PhaseA --> PhaseB --> PhaseC

    style A1 fill:#bbdefb,color:#0d47a1
    style A2 fill:#bbdefb,color:#0d47a1
    style A3 fill:#bbdefb,color:#0d47a1
    style A4 fill:#bbdefb,color:#0d47a1
    style B2 fill:#c8e6c9,color:#1a5e20
    style B3 fill:#c8e6c9,color:#1a5e20
    style C1 fill:#f3e5f5,color:#7b1fa2
    style C2 fill:#f3e5f5,color:#7b1fa2
```

| 阶段 | 改动范围 | 预期效果 |
|---|---|---|
| **Phase A** | 仅 `agent-runner.ts`（任务空间模块内） | Agent 具备用户画像/记忆/时间感知，生成内容个性化 |
| **Phase B** | `agent-tools.ts` + `agent-runner.ts`（任务空间模块内） | Agent 可搜索互联网/知识库/笔记/记忆，可保存任务成果 |
| **Phase C** | 多文件 | 帧内交互/跨模块联动/能力中心 |

---

## 六、注意事项

1. **保持架构独立性 + 不修改外部代码**: Phase A/B 的所有改动限定在 `electron/task-workspace/` 模块内。通过**只读导入** `dynamicToolRegistry` 单例（`import { dynamicToolRegistry } from '../toolbox-service'`）来获取已启用工具和执行入口，不修改 `toolbox-service.ts`、`agent-tools.ts`（对话模块的）、`llm.ts` 等任何外部文件。

2. **工具箱启用/禁用尊重**: 使用 `dynamicToolRegistry.getAvailableTools()` 获取工具时，扩展工具的启用/禁用状态由 `dynamicToolRegistry` 内部的 `enabledFunctionNames` / `autoEnabledFunctionNames` 自动过滤。用户在工具箱中关闭某工具后，任务空间 Agent 也不会看到该工具——与对话窗口 Agent 行为一致。

3. **Token 预算**: 注入记忆上下文 + 扩展工具定义会增加 system prompt 和 tools 的 token 消耗。建议：
   - 记忆上下文限制在 2000 token 以内（`buildMemoryPrompt` 已有 LIMIT）
   - 外部工具数量经过滤后预计 10-15 个，工具定义 token 在可控范围内

4. **HITL 安全**: 带 `x-hitl` 声明的工具（删除、覆盖写入、URL 下载等）在任务空间中无法触发 HITL 确认面板。Phase B 通过过滤直接排除这些工具，只注入**只读或低风险**工具。高风险工具留到 Phase C 实现帧内 HITL 后再接入。

5. **memory_write 的 conversationId 问题**: [memory-agent-tools.ts:135-143](file:///d:/project/kikoai_plus/electron/extension-tools/memory-agent-tools.ts#L135-L143) 中 `memory_write` 会查询 `sessions` 表获取最近对话 ID。任务空间不产生对话记录，该查询会返回 null，但 `memory_write` 的 `conversationId` 是可选的（`sourceConversationId: conversationId` 传 undefined 时不影响写入），因此无需特殊处理。

6. **web_search 依赖**: `web_search` 等浏览器工具在 [main.ts](file:///d:/project/kikoai_plus/electron/main.ts) 中已通过 `createBrowserAgentTools(browserManager)` 注册到 `dynamicToolRegistry`。任务空间 Agent 通过 `dynamicToolRegistry.executeTool(name, args, db)` 调用时，执行逻辑已绑定 `browserManager`，无需额外传入。

---

## 七、结论

Task Workspace Agent 的孤立设计在 Phase 1 MVP 阶段是可接受的（验证帧生成闭环），但要支撑真实任务场景（如旅行攻略、项目调研），**必须至少完成 Phase A（上下文注入）和 Phase B 的 P0 工具注入**。否则 Agent 生成的帧内容将缺乏实时性和个性化，严重影响任务空间的实用价值。

建议优先实施 Phase A（改动小、收益大），再逐步推进 Phase B 的工具扩展。两个阶段的改动均限定在 `electron/task-workspace/` 模块内，不触碰外部代码，符合"改动尽量维持在任务空间模块内"的约束。

---

*本报告由 KIKO 基于源码分析生成，如需讨论具体实施方案可随时提出。*
