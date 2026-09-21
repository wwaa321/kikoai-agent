# KikoAI Plus 定时任务工具设计文档

> 版本: v1.0  
> 日期: 2026-05-29  
> 状态: 待评审  

---

## 一、需求概述

### 1.1 功能定义

定时任务工具是一个允许用户在设定时间自动向 Agent 发送指令、让其执行任务的扩展工具。用户可以创建定时任务，指定任务标题、指令内容、执行模型和执行频次，系统将在到达指定时间时自动启动一个独立的 Agent 会话来执行任务，并将执行结果记录到任务日志中供用户查看。

### 1.2 核心需求

| # | 需求 | 说明 |
|---|------|------|
| 1 | 任务列表页 | 展示所有已创建的定时任务，支持新建、编辑、删除、启用/禁用 |
| 2 | 任务日志页 | 查询和跟踪所有自动化任务的执行记录，支持按状态和关键词筛选 |
| 3 | 新建/编辑任务 | 模态窗口，包含任务标题、任务指令、选择模型、执行频次等字段 |
| 4 | 日志详情查看 | 模态窗口展示 Agent 执行任务后返回的完整内容 |
| 5 | 人格一致性 | 定时任务执行的 Agent 人格与设置中激活的人格保持一致 |
| 6 | 执行完成通知 | 任务执行完成后发送系统通知 |
| 7 | 独立 Agent 会话 | 定时任务的 Agent 行为独立，不干扰用户当前对话 |

### 1.3 非目标

- 不支持条件触发（如"当收到邮件时"），仅支持时间触发
- 不支持任务间的依赖编排
- 不支持用户对话中的 Agent 与定时任务 Agent 共享上下文

---

## 二、架构评估：核心模块 vs 扩展工具箱

### 2.1 评估维度

| 评估维度 | 核心模块 | 扩展工具箱 |
|----------|---------|-----------|
| **与现有架构一致性** | ❌ 需要新建独立体系 | ✅ 完全符合现有 ToolboxStore / ToolDefinition 架构 |
| **侧边栏集成** | ❌ 需要单独处理 | ✅ 通过 `sidebar` 字段自动注册 |
| **启用/禁用控制** | ❌ 需要自建 | ✅ 通过 `ToolboxStore.toggleTool` 复用 |
| **许可证控制** | ❌ 需要自建 | ✅ 通过 `isPremium` 字段自动控制 |
| **Agent 函数注册** | ❌ 需要单独处理 | ✅ 通过 `agentFunctions` / `agentHandlers` 自动注册 |
| **开发成本** | 高 | 低 |
| **维护成本** | 高（独立体系需单独维护） | 低（复用现有基础设施） |

### 2.2 关键差异点分析

定时任务与备忘录/待办事项相比，最大的差异在于：

1. **主进程调度器** — 需要在主进程运行一个定时调度器（类似备忘录的 `startReminderChecker`），这是所有扩展工具都有的模式，并非核心模块独有的特征
2. **Agent 会话创建** — 需要调用 `runAgentLoopOnce` 创建独立 Agent 会话，这是对现有 `LLMService` 的复用，不需要新建核心模块
3. **模型选择** — 需要读取 `llm_providers` 表获取模型列表，这是对现有数据层的复用
4. **日志存储** — 需要新增数据库表，这与备忘录/待办事项新增表的模式完全一致

### 2.3 结论

**推荐按扩展工具箱架构设计。**

理由：
1. 定时任务的所有功能需求都可以在现有扩展工具箱框架内实现
2. 主进程调度器是扩展工具的标准模式（备忘录已有先例）
3. Agent 会话创建是对现有 `LLMService.runAgentLoopOnce` 的复用
4. 按扩展工具箱设计可以自动获得侧边栏注册、启用/禁用、许可证控制等能力
5. 保持架构一致性，降低维护成本

---

## 三、系统设计

### 3.1 整体架构图

```
┌──────────────────────────────────────────────────────────────────┐
│                        Vue Renderer                              │
│                                                                  │
│  ┌────────────────────────────────────────────────────────────┐  │
│  │              SchedulerView.vue (双标签页)                  │  │
│  │  ┌──────────────────────┐  ┌───────────────────────────┐   │  │
│  │  │   任务列表 Tab       │  │   任务日志 Tab            │   │  │
│  │  │  - 新建/编辑/删除     │  │  - 状态筛选              │   │  │
│  │  │  - 启用/禁用开关      │  │  - 关键词搜索            │   │  │
│  │  │  - 任务卡片列表       │  │  - 日志条目列表          │   │  │
│  │  │                      │  │  - 查看执行详情          │   │  │
│  │  └──────────────────────┘  └───────────────────────────┘   │  │
│  └────────────────────────────────────────────────────────────┘  │
│                          │                                       │
│                          │ IPC                                   │
│                          ▼                                       │
┌──────────────────────────────────────────────────────────────────┐
│                      Electron Main                               │
│                                                                  │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │              SchedulerService (调度器)                    │   │
│  │  ┌────────────────┐  ┌──────────────────────────────┐    │   │
│  │  │ 定时检查器       │  │ 任务执行器                    │    │   │
│  │  │ (30s 轮询)      │  │ 1. 读取激活人格              │    │   │
│  │  │                │  │ 2. 读取指定模型 Provider       │    │   │
│  │  │                │  │ 3. 创建 OpenAI Client         │    │   │
│  │  │                │  │ 4. 调用 runAgentLoopOnce      │    │   │
│  │  │                │  │ 5. 写入执行日志               │    │   │
│  │  │                │  │ 6. 发送系统通知               │    │   │
│  │  └────────────────┘  └──────────────────────────────┘    │   │
│  └──────────────────────────────────────────────────────────┘   │
│                                                                  │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │              SchedulerIPC (IPC Handlers)                  │   │
│  │  - scheduler:create-task                                  │   │
│  │  - scheduler:update-task                                  │   │
│  │  - scheduler:delete-task                                  │   │
│  │  - scheduler:list-tasks                                   │   │
│  │  - scheduler:toggle-task                                  │   │
│  │  - scheduler:list-logs                                    │   │
│  │  - scheduler:get-log                                      │   │
│  │  - scheduler:get-models (获取可用模型列表)                 │   │
│  └──────────────────────────────────────────────────────────┘   │
└──────────────────────────────────────────────────────────────────┘
```

### 3.2 数据模型

#### scheduled_tasks — 定时任务表

| 字段 | 类型 | 说明 |
|------|------|------|
| id | TEXT PK | UUID |
| title | TEXT NOT NULL | 任务标题 |
| instruction | TEXT NOT NULL | 任务指令（发送给 Agent 的完整指令） |
| model | TEXT | 指定执行的模型名称（为空则使用 Provider 默认模型） |
| provider_id | TEXT | 指定使用的模型服务商 ID（为空则使用当前激活的 Provider） |
| frequency | TEXT NOT NULL | 执行频次：`once` / `hourly` / `daily` / `weekly` / `monthly` / `cron` |
| cron_expr | TEXT | Cron 表达式（当 frequency 为 `cron` 时使用） |
| next_run_at | TEXT | 下次执行时间（ISO 格式） |
| last_run_at | TEXT | 上次执行时间（ISO 格式） |
| is_enabled | INTEGER DEFAULT 1 | 是否启用 |
| created_at | TEXT | 创建时间 |
| updated_at | TEXT | 更新时间 |

#### scheduled_task_logs — 任务执行日志表

| 字段 | 类型 | 说明 |
|------|------|------|
| id | TEXT PK | UUID |
| task_id | TEXT NOT NULL | 关联的任务 ID |
| task_title | TEXT NOT NULL | 任务标题（冗余存储，防止任务删除后丢失） |
| status | TEXT NOT NULL | 执行状态：`pending` / `running` / `success` / `failed` / `timeout` |
| model | TEXT | 实际使用的模型 |
| result | TEXT | Agent 返回的完整内容 |
| error | TEXT | 错误信息（失败时） |
| started_at | TEXT | 开始执行时间 |
| completed_at | TEXT | 执行完成时间 |
| duration_ms | INTEGER | 执行耗时（毫秒） |
| created_at | TEXT | 日志创建时间 |

### 3.3 执行频次设计

| 频次 | frequency 值 | next_run_at 计算逻辑 |
|------|-------------|---------------------|
| 仅一次 | `once` | 执行后自动将 `is_enabled` 设为 0 |
| 每小时 | `hourly` | 当前时间 +1 小时 |
| 每天 | `daily` | 次日同一时刻 |
| 每周 | `weekly` | 下周同一时刻 |
| 每月 | `monthly` | 下月同一日期同一时刻 |
| 自定义 Cron | `cron` | 根据 cron 表达式计算下次执行时间 |

> **关于 Cron 表达式**：v1 版本先实现前 5 种固定频次，`cron` 作为预留字段。如果 v1 验证后用户确实需要更灵活的调度，再引入轻量级 cron 解析库（如 `cron-parser`）。

### 3.4 调度器核心流程

```
应用启动
    │
    ▼
SchedulerService.init(db)
    │
    ├── 注册 IPC Handlers
    │
    └── startScheduler()
         │
         ▼
    每 30 秒执行一次检查
         │
         ▼
    查询所有 is_enabled = 1 AND next_run_at <= now 的任务
         │
         ├── 无到期任务 → 等待下次检查
         │
         └── 有到期任务 → 逐个执行
              │
              ▼
         对每个到期任务：
              │
              ├── 1. 创建日志记录 (status = running)
              │
              ├── 2. 读取激活人格 (personality_profiles WHERE is_active = 1)
              │
              ├── 3. 读取指定 Provider / 默认 Provider
              │
              ├── 4. 创建 OpenAI Client
              │
              ├── 5. 构建 messages:
              │       system: 激活人格的 system_prompt
              │       user: 任务 instruction
              │
              ├── 6. 调用 runAgentLoopOnce(client, model, messages, settings)
              │
              ├── 7. 更新日志 (status = success/failed, result, duration_ms)
              │
              ├── 8. 更新任务的 last_run_at
              │
              ├── 9. 计算 next_run_at 并更新
              │       (frequency = once → is_enabled = 0)
              │
              └── 10. 发送系统通知 (Notification)
                      成功: "定时任务「{title}」执行完成"
                      失败: "定时任务「{title}」执行失败"
```

### 3.5 Agent 会话独立性保障

定时任务的 Agent 会话与用户对话完全隔离，通过以下方式保障：

| 隔离维度 | 实现方式 |
|----------|---------|
| 消息上下文 | `runAgentLoopOnce` 使用独立的 `messages` 数组，不共享用户对话历史 |
| 流式输出 | `runAgentLoopOnce` 不通过 IPC 发送 `llm-chunk`，结果直接返回 |
| Agent 状态 | 不发送 `agent-status` IPC 事件，不影响前端 Agent 状态显示 |
| 系统状态 | 不发送 `system-state-update`，不影响侧边栏表情状态 |
| 工具调用 | 复用 `dynamicToolRegistry`，但工具执行结果仅存在于独立会话中 |

---

## 四、UI 设计

### 4.1 页面结构

```
┌─────────────────────────────────────────────────┐
│  SCHEDULED TASKS                    🔍  + 新建   │  ← 顶部栏
├─────────────────────────────────────────────────┤
│  [ 任务列表 ]  [ 任务日志 ]                      │  ← 标签切换
├─────────────────────────────────────────────────┤
│                                                 │
│  ┌─────────────────────────────────────────┐    │
│  │ 📋 每日新闻摘要                    [●] ✎ ✕ │    │  ← 任务卡片
│  │ 每天早上8点自动获取并总结新闻             │    │
│  │ 📅 每天 · DeepSeek · 下次: 08:00        │    │
│  └─────────────────────────────────────────┘    │
│                                                 │
│  ┌─────────────────────────────────────────┐    │
│  │ 📋 代码审查报告                    [●] ✎ ✕ │    │
│  │ 每周五下午5点生成代码审查总结             │    │
│  │ 📅 每周 · GPT-4 · 下次: 周五 17:00      │    │
│  └─────────────────────────────────────────┘    │
│                                                 │
└─────────────────────────────────────────────────┘
```

### 4.2 新建/编辑任务模态框

```
┌─────────────────────────────────────────────────┐
│  新建定时任务                                ✕   │
├─────────────────────────────────────────────────┤
│                                                 │
│  任务标题                                       │
│  ┌─────────────────────────────────────────┐    │
│  │ 每日新闻摘要                             │    │
│  └─────────────────────────────────────────┘    │
│                                                 │
│  任务指令                                       │
│  ┌─────────────────────────────────────────┐    │
│  │ 请帮我搜索今天的科技新闻，并生成一份     │    │
│  │ 简洁的新闻摘要，包含标题、来源和关键信息 │    │
│  └─────────────────────────────────────────┘    │
│                                                 │
│  执行模型          执行频次                     │
│  ┌──────────────┐  ┌──────────────┐             │
│  │ deepseek-chat▼│  │ 每天        ▼│             │
│  └──────────────┘  └──────────────┘             │
│                                                 │
│  首次执行时间                                    │
│  ┌─────────────────────────────────────────┐    │
│  │ 2026-05-30 08:00                        │    │
│  └─────────────────────────────────────────┘    │
│                                                 │
│                          [ 取消 ]  [ 创建 ]     │
└─────────────────────────────────────────────────┘
```

### 4.3 任务日志页

```
┌─────────────────────────────────────────────────┐
│  状态: [全部 ▼]  关键词: [______________] 🔍    │  ← 筛选栏
├─────────────────────────────────────────────────┤
│                                                 │
│  ┌─────────────────────────────────────────┐    │
│  │ ✅ 每日新闻摘要              [ 查看 ]    │    │  ← 日志条目
│  │ deepseek-chat · 耗时 12.3s · 08:00:15   │    │
│  └─────────────────────────────────────────┘    │
│                                                 │
│  ┌─────────────────────────────────────────┐    │
│  │ ❌ 代码审查报告              [ 查看 ]    │    │
│  │ gpt-4 · API超时 · 17:00:02              │    │
│  └─────────────────────────────────────────┘    │
│                                                 │
└─────────────────────────────────────────────────┘
```

### 4.4 日志详情模态框

```
┌─────────────────────────────────────────────────┐
│  执行详情                                    ✕   │
├─────────────────────────────────────────────────┤
│                                                 │
│  任务: 每日新闻摘要                              │
│  状态: ✅ 成功    模型: deepseek-chat            │
│  开始: 08:00:02    完成: 08:00:15               │
│  耗时: 12.3s                                     │
│                                                 │
│  ─────────────────────────────────────────────  │
│                                                 │
│  Agent 返回内容:                                │
│                                                 │
│  今日科技新闻摘要：                              │
│                                                 │
│  1. OpenAI 发布 GPT-5 ...                       │
│  2. 苹果推出新一代 M5 芯片 ...                   │
│  3. ...                                         │
│                                                 │
└─────────────────────────────────────────────────┘
```

---

## 五、模块详细设计

### 5.1 扩展工具注册定义

```typescript
// src/tools/scheduler/index.ts

import type { ToolDefinition } from '../../toolbox/types';
import { agentHandlers } from './agent-handlers';

export const schedulerTool: ToolDefinition = {
  id: 'scheduler',
  name: '定时任务',
  description: '在设定时间自动执行 Agent 任务，支持多种执行频次',
  category: 'productivity',
  version: '1.0.0',
  isPremium: true,

  sidebar: {
    id: 'scheduler',
    icon: 'Timer',
    label: '定时任务',
    order: 110,
    component: 'SchedulerView',
  },

  agentFunctions: [
    {
      type: 'function',
      function: {
        name: 'scheduler_create_task',
        description: '创建一个定时任务',
        parameters: {
          type: 'object',
          properties: {
            title: { type: 'string', description: '任务标题' },
            instruction: { type: 'string', description: '任务指令' },
            frequency: { type: 'string', enum: ['once', 'hourly', 'daily', 'weekly', 'monthly'], description: '执行频次' },
            next_run_at: { type: 'string', description: '首次执行时间（ISO 格式）' },
          },
          required: ['title', 'instruction', 'frequency', 'next_run_at'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'scheduler_list_tasks',
        description: '列出所有定时任务',
        parameters: {
          type: 'object',
          properties: {},
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'scheduler_delete_task',
        description: '删除一个定时任务',
        parameters: {
          type: 'object',
          properties: {
            task_id: { type: 'string', description: '任务 ID' },
          },
          required: ['task_id'],
        },
      },
    },
  ],

  agentHandlers,

  onEnable: async () => {
    console.log('[Scheduler] Tool enabled');
  },

  onDisable: async () => {
    console.log('[Scheduler] Tool disabled');
  },
};
```

### 5.2 主进程调度器

**文件**: `electron/extension-tools/scheduler-service.ts`

核心职责：
1. 注册所有定时任务相关的 IPC Handler
2. 运行定时检查器（30 秒轮询）
3. 到期任务执行：读取人格 → 读取 Provider → 创建 Client → 调用 `runAgentLoopOnce` → 写日志 → 发通知

```typescript
// electron/extension-tools/scheduler-service.ts

import { ipcMain, BrowserWindow, Notification, app } from 'electron';
import type sqlite3 from 'sqlite3';
import { randomUUID } from 'crypto';
import OpenAI from 'openai';
import path from 'path';
import { dynamicToolRegistry } from '../toolbox-service';

let schedulerInterval: ReturnType<typeof setInterval> | null = null;

/** 计算下次执行时间 */
function computeNextRunAt(frequency: string, from?: Date): Date {
  const base = from || new Date();
  switch (frequency) {
    case 'once':
      return base; // 不会再次执行
    case 'hourly':
      return new Date(base.getTime() + 3600_000);
    case 'daily':
      return new Date(base.getTime() + 86400_000);
    case 'weekly':
      return new Date(base.getTime() + 7 * 86400_000);
    case 'monthly': {
      const d = new Date(base);
      d.setMonth(d.getMonth() + 1);
      return d;
    }
    default:
      return new Date(base.getTime() + 86400_000);
  }
}

/** 执行单个到期任务 */
async function executeTask(db: sqlite3.Database, task: any): Promise<void> {
  const logId = randomUUID();
  const now = new Date().toISOString();
  const startTime = Date.now();

  // 1. 创建日志记录 (status = running)
  await dbRun(db,
    `INSERT INTO scheduled_task_logs (id, task_id, task_title, status, model, started_at, created_at)
     VALUES (?, ?, ?, 'running', ?, ?, ?)`,
    [logId, task.id, task.title, task.model || 'default', now, now]
  );

  try {
    // 2. 读取激活人格
    const profile = await dbGet(db,
      'SELECT * FROM personality_profiles WHERE is_active = 1 LIMIT 1'
    );

    // 3. 读取指定 Provider 或默认 Provider
    const provider = task.provider_id
      ? await dbGet(db, 'SELECT * FROM llm_providers WHERE id = ?', [task.provider_id])
      : await dbGet(db, 'SELECT * FROM llm_providers WHERE is_active = 1 LIMIT 1');

    if (!provider) {
      throw new Error('未找到可用的模型服务商');
    }

    // 4. 创建 OpenAI Client
    const client = new OpenAI({
      apiKey: provider.api_key,
      baseURL: provider.base_url,
    });

    // 5. 构建 messages
    const messages: any[] = [];
    if (profile?.system_prompt) {
      messages.push({ role: 'system', content: profile.system_prompt });
    }
    messages.push({ role: 'user', content: task.instruction });

    // 6. 确定模型
    let model = task.model;
    if (!model) {
      try {
        const list = JSON.parse(provider.models || '[]');
        if (Array.isArray(list) && list.length > 0) {
          model = list[0];
        }
      } catch { /* ignore */ }
    }
    if (!model) model = 'gpt-4o-mini';

    // 7. 获取工具定义
    const toolDefinitions = dynamicToolRegistry.getAvailableToolDefinitions();

    // 8. 执行 Agent Loop（独立会话，不发送 IPC 事件）
    const settings = {
      temperature: profile?.temperature ?? 0.7,
      max_tokens: profile?.max_tokens ?? 2000,
    };

    let result = '';
    const currentMessages = [...messages];

    for (let i = 0; i < 8; i++) {
      const response = await client.chat.completions.create({
        model,
        messages: currentMessages,
        tools: toolDefinitions,
        tool_choice: 'auto',
        temperature: settings.temperature,
        max_tokens: settings.max_tokens,
      });

      const choice = response.choices[0];
      if (!choice) throw new Error('LLM 未返回有效响应');

      const assistantMessage = choice.message;

      if (choice.finish_reason !== 'tool_calls' || !assistantMessage.tool_calls?.length) {
        result = assistantMessage.content || '';
        break;
      }

      currentMessages.push(assistantMessage);

      for (const call of assistantMessage.tool_calls) {
        let toolResult: string;
        try {
          const args = JSON.parse(call.function.arguments);
          const execResult = await dynamicToolRegistry.executeTool(call.function.name, args, db);
          toolResult = execResult || `未知工具: ${call.function.name}`;
        } catch (err: any) {
          toolResult = `工具执行失败: ${err.message}`;
        }
        currentMessages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: toolResult,
        });
      }
    }

    // 9. 更新日志 (status = success)
    const durationMs = Date.now() - startTime;
    await dbRun(db,
      `UPDATE scheduled_task_logs SET status = 'success', result = ?, completed_at = ?, duration_ms = ? WHERE id = ?`,
      [result, new Date().toISOString(), durationMs, logId]
    );

    // 10. 更新任务的 last_run_at 和 next_run_at
    if (task.frequency === 'once') {
      await dbRun(db,
        `UPDATE scheduled_tasks SET last_run_at = ?, is_enabled = 0, updated_at = ? WHERE id = ?`,
        [new Date().toISOString(), new Date().toISOString(), task.id]
      );
    } else {
      const nextRun = computeNextRunAt(task.frequency);
      await dbRun(db,
        `UPDATE scheduled_tasks SET last_run_at = ?, next_run_at = ?, updated_at = ? WHERE id = ?`,
        [new Date().toISOString(), nextRun.toISOString(), new Date().toISOString(), task.id]
      );
    }

    // 11. 发送系统通知
    sendNotification(`定时任务「${task.title}」执行完成`, 'success');

  } catch (err: any) {
    // 更新日志 (status = failed)
    const durationMs = Date.now() - startTime;
    await dbRun(db,
      `UPDATE scheduled_task_logs SET status = 'failed', error = ?, completed_at = ?, duration_ms = ? WHERE id = ?`,
      [err.message, new Date().toISOString(), durationMs, logId]
    );

    // 更新任务的 next_run_at（即使失败也继续调度）
    if (task.frequency !== 'once') {
      const nextRun = computeNextRunAt(task.frequency);
      await dbRun(db,
        `UPDATE scheduled_tasks SET next_run_at = ?, updated_at = ? WHERE id = ?`,
        [nextRun.toISOString(), new Date().toISOString(), task.id]
      );
    } else {
      await dbRun(db,
        `UPDATE scheduled_tasks SET is_enabled = 0, updated_at = ? WHERE id = ?`,
        [new Date().toISOString(), task.id]
      );
    }

    sendNotification(`定时任务「${task.title}」执行失败: ${err.message}`, 'failed');
  }
}

/** 发送系统通知 */
function sendNotification(message: string, type: 'success' | 'failed') {
  if (Notification.isSupported()) {
    const iconPath = app.isPackaged
      ? path.join(process.resourcesPath, 'icon.ico')
      : path.join(__dirname, '../../build/icon.ico');
    const notification = new Notification({
      title: type === 'success' ? '定时任务完成' : '定时任务失败',
      body: message,
      icon: iconPath,
    });
    notification.show();
  }

  // 同时通过 IPC 通知渲染进程
  const win = BrowserWindow.getAllWindows()[0];
  if (win && !win.isDestroyed()) {
    win.webContents.send('scheduler:task-executed', { message, type });
  }
}

/** 启动定时检查器 */
function startScheduler(db: sqlite3.Database) {
  if (schedulerInterval) clearInterval(schedulerInterval);

  const CHECK_INTERVAL = 30_000;

  const check = async () => {
    try {
      const now = new Date().toISOString();
      const tasks = await dbAll(db,
        `SELECT * FROM scheduled_tasks WHERE is_enabled = 1 AND next_run_at <= ?`,
        [now]
      );

      for (const task of tasks) {
        await executeTask(db, task);
      }
    } catch (err) {
      console.error('[Scheduler] Check failed:', err);
    }
  };

  check();
  schedulerInterval = setInterval(check, CHECK_INTERVAL);
}

/** 注册所有 IPC Handlers */
export function registerSchedulerHandlers(db: sqlite3.Database) {
  // 初始化数据库表
  db.exec(`
    CREATE TABLE IF NOT EXISTS scheduled_tasks (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      instruction TEXT NOT NULL,
      model TEXT,
      provider_id TEXT,
      frequency TEXT NOT NULL DEFAULT 'once',
      cron_expr TEXT,
      next_run_at TEXT NOT NULL,
      last_run_at TEXT,
      is_enabled INTEGER DEFAULT 1,
      created_at TEXT,
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS scheduled_task_logs (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      task_title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      model TEXT,
      result TEXT,
      error TEXT,
      started_at TEXT,
      completed_at TEXT,
      duration_ms INTEGER,
      created_at TEXT
    );
  `);

  // 创建任务
  ipcMain.handle('scheduler:create-task', async (_event, args) => {
    const id = randomUUID();
    const now = new Date().toISOString();
    await dbRun(db,
      `INSERT INTO scheduled_tasks (id, title, instruction, model, provider_id, frequency, cron_expr, next_run_at, is_enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      [id, args.title, args.instruction, args.model || null, args.provider_id || null,
       args.frequency, args.cron_expr || null, args.next_run_at, now, now]
    );
    return { id };
  });

  // 更新任务
  ipcMain.handle('scheduler:update-task', async (_event, args) => {
    const allowedFields = ['title', 'instruction', 'model', 'provider_id', 'frequency', 'cron_expr', 'next_run_at', 'is_enabled'];
    const updates: string[] = [];
    const values: any[] = [];

    for (const [key, value] of Object.entries(args)) {
      if (key === 'id') continue;
      if (allowedFields.includes(key)) {
        updates.push(`${key} = ?`);
        values.push(value);
      }
    }

    if (updates.length === 0) return;
    updates.push('updated_at = ?');
    values.push(new Date().toISOString());
    values.push(args.id);

    await dbRun(db, `UPDATE scheduled_tasks SET ${updates.join(', ')} WHERE id = ?`, values);
  });

  // 删除任务
  ipcMain.handle('scheduler:delete-task', async (_event, args: { id: string }) => {
    await dbRun(db, `DELETE FROM scheduled_tasks WHERE id = ?`, [args.id]);
    await dbRun(db, `DELETE FROM scheduled_task_logs WHERE task_id = ?`, [args.id]);
  });

  // 列出所有任务
  ipcMain.handle('scheduler:list-tasks', async () => {
    return dbAll(db, `SELECT * FROM scheduled_tasks ORDER BY created_at DESC`);
  });

  // 切换任务启用状态
  ipcMain.handle('scheduler:toggle-task', async (_event, args: { id: string; enabled: boolean }) => {
    await dbRun(db,
      `UPDATE scheduled_tasks SET is_enabled = ?, updated_at = ? WHERE id = ?`,
      [args.enabled ? 1 : 0, new Date().toISOString(), args.id]
    );
  });

  // 列出任务日志
  ipcMain.handle('scheduler:list-logs', async (_event, args?: { status?: string; keyword?: string; task_id?: string }) => {
    let sql = `SELECT * FROM scheduled_task_logs WHERE 1=1`;
    const params: any[] = [];

    if (args?.status) {
      sql += ` AND status = ?`;
      params.push(args.status);
    }
    if (args?.keyword) {
      sql += ` AND task_title LIKE ?`;
      params.push(`%${args.keyword}%`);
    }
    if (args?.task_id) {
      sql += ` AND task_id = ?`;
      params.push(args.task_id);
    }

    sql += ` ORDER BY created_at DESC LIMIT 200`;
    return dbAll(db, sql, params);
  });

  // 获取单条日志详情
  ipcMain.handle('scheduler:get-log', async (_event, args: { id: string }) => {
    return dbGet(db, `SELECT * FROM scheduled_task_logs WHERE id = ?`, [args.id]);
  });

  // 获取可用模型列表（从当前激活的 Provider）
  ipcMain.handle('scheduler:get-models', async () => {
    const provider = await dbGet(db, `SELECT * FROM llm_providers WHERE is_active = 1 LIMIT 1`);
    if (!provider) return { provider_id: null, models: [] };

    let models: string[] = [];
    try {
      models = JSON.parse(provider.models || '[]');
    } catch { /* ignore */ }

    return {
      provider_id: provider.id,
      provider_name: provider.name,
      models,
    };
  });

  // 启动调度器
  startScheduler(db);
}

export function stopScheduler() {
  if (schedulerInterval) {
    clearInterval(schedulerInterval);
    schedulerInterval = null;
  }
}

// ========== DB Helpers ==========

function dbRun(db: sqlite3.Database, sql: string, params: any[] = []): Promise<void> {
  return new Promise((resolve, reject) => {
    db.run(sql, params, (err: any) => err ? reject(err) : resolve());
  });
}

function dbAll<T>(db: sqlite3.Database, sql: string, params: any[] = []): Promise<T[]> {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err: any, rows: any[]) => err ? reject(err) : resolve(rows || []));
  });
}

function dbGet<T>(db: sqlite3.Database, sql: string, params: any[] = []): Promise<T | null> {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err: any, row: any) => err ? reject(err) : resolve(row || null));
  });
}
```

### 5.3 Preload 桥接扩展

```typescript
// preload.ts 新增

scheduler: {
  createTask: (args: {
    title: string;
    instruction: string;
    model?: string;
    provider_id?: string;
    frequency: string;
    cron_expr?: string;
    next_run_at: string;
  }) => ipcRenderer.invoke('scheduler:create-task', args),

  updateTask: (id: string, fields: Record<string, any>) =>
    ipcRenderer.invoke('scheduler:update-task', { id, ...fields }),

  deleteTask: (id: string) =>
    ipcRenderer.invoke('scheduler:delete-task', { id }),

  listTasks: () =>
    ipcRenderer.invoke('scheduler:list-tasks'),

  toggleTask: (id: string, enabled: boolean) =>
    ipcRenderer.invoke('scheduler:toggle-task', { id, enabled }),

  listLogs: (filters?: { status?: string; keyword?: string; task_id?: string }) =>
    ipcRenderer.invoke('scheduler:list-logs', filters),

  getLog: (id: string) =>
    ipcRenderer.invoke('scheduler:get-log', { id }),

  getModels: () =>
    ipcRenderer.invoke('scheduler:get-models'),

  onTaskExecuted: (callback: (data: { message: string; type: string }) => void) => {
    const handler = (_event: any, data: any) => callback(data);
    ipcRenderer.on('scheduler:task-executed', handler);
  },

  removeTaskExecutedListener: () => {
    ipcRenderer.removeAllListeners('scheduler:task-executed');
  },
},
```

### 5.4 前端组件

**文件**: `src/tools/scheduler/SchedulerView.vue`

核心结构：
- 双标签页布局（任务列表 / 任务日志）
- 任务列表页：任务卡片 + 新建/编辑模态框
- 任务日志页：筛选栏 + 日志列表 + 详情模态框
- 风格与现有 `MemoView.vue` / `TodolistView.vue` 保持一致

### 5.5 主进程 Agent 工具定义

**文件**: `electron/extension-tools/agent-definitions.ts` 新增

```typescript
// ========== 定时任务 Agent 工具 ==========

const schedulerCreateTaskTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'scheduler_create_task',
      description: '创建一个定时任务，在指定时间自动执行',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: '任务标题' },
          instruction: { type: 'string', description: '任务指令' },
          frequency: { type: 'string', enum: ['once', 'hourly', 'daily', 'weekly', 'monthly'], description: '执行频次' },
          next_run_at: { type: 'string', description: '首次执行时间（ISO 格式）' },
        },
        required: ['title', 'instruction', 'frequency', 'next_run_at'],
      },
    },
  },
  execute: async (args, db) => {
    try {
      const id = randomUUID();
      const now = new Date().toISOString();
      await dbRun(db,
        `INSERT INTO scheduled_tasks (id, title, instruction, frequency, next_run_at, is_enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
        [id, args.title, args.instruction, args.frequency, args.next_run_at, now, now]
      );
      return `已创建定时任务: ${args.title}，将在 ${args.next_run_at} 执行`;
    } catch (err: any) {
      return `创建定时任务失败: ${err.message}`;
    }
  },
};

const schedulerListTasksTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'scheduler_list_tasks',
      description: '列出所有定时任务',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
  execute: async (_args, db) => {
    try {
      const rows = await dbAll<any>(db, `SELECT * FROM scheduled_tasks ORDER BY created_at DESC`);
      if (!rows || rows.length === 0) return '当前没有定时任务';
      return rows.map((r: any, i: number) => {
        const status = r.is_enabled ? '🟢 启用' : '⚪ 禁用';
        return `${i + 1}. ${status} [${r.frequency}] ${r.title}: ${r.instruction.substring(0, 50)}... → 下次: ${r.next_run_at}`;
      }).join('\n');
    } catch (err: any) {
      return `获取定时任务列表失败: ${err.message}`;
    }
  },
};

const schedulerDeleteTaskTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'scheduler_delete_task',
      description: '删除一个定时任务',
      parameters: {
        type: 'object',
        properties: {
          task_id: { type: 'string', description: '任务 ID' },
        },
        required: ['task_id'],
      },
    },
  },
  execute: async (args, db) => {
    try {
      await dbRun(db, `DELETE FROM scheduled_tasks WHERE id = ?`, [args.task_id]);
      await dbRun(db, `DELETE FROM scheduled_task_logs WHERE task_id = ?`, [args.task_id]);
      return `已删除定时任务: ${args.task_id}`;
    } catch (err: any) {
      return `删除定时任务失败: ${err.message}`;
    }
  },
};
```

---

## 六、文件清单

### 6.1 新增文件

| 文件 | 说明 |
|------|------|
| `src/tools/scheduler/index.ts` | 扩展工具注册定义 |
| `src/tools/scheduler/SchedulerView.vue` | 前端页面组件（双标签页） |
| `src/tools/scheduler/agent-handlers.ts` | 渲染进程侧 Agent 函数处理器 |
| `electron/extension-tools/scheduler-service.ts` | 主进程调度器 + IPC Handlers |

### 6.2 需修改的现有文件

| 文件 | 改动范围 | 改动说明 |
|------|---------|---------|
| `electron/main.ts` | 小 | 新增 `registerSchedulerHandlers(db)` 调用 |
| `electron/preload.ts` | 中 | 新增 `scheduler` IPC 通道 |
| `electron/extension-tools/agent-definitions.ts` | 小 | 新增 3 个定时任务 Agent 工具 |
| `src/toolbox/register.ts` | 小 | 新增 `schedulerTool` 注册 |
| `src/vite-env.d.ts` | 小 | 新增 `scheduler` 类型声明 |
| `electron/db.ts` | 小 | schema 中追加 `scheduled_tasks` 和 `scheduled_task_logs` 表 |

### 6.3 不受影响的模块

- `electron/llm.ts` — 无需改动（复用 `runAgentLoopOnce` 的逻辑在 `scheduler-service.ts` 中独立实现）
- `electron/profile.ts` — 无需改动（调度器直接读取 `personality_profiles` 表）
- `src/components/Sidebar.vue` — 无需改动（通过 ToolboxStore 动态注册）
- `src/components/ChatWindow.vue` — 无需改动（定时任务 Agent 完全独立）
- `src/components/Settings.vue` — 无需改动（工具箱 Tab 自动展示）

---

## 七、风险与应对

| 风险 | 影响 | 应对措施 |
|------|------|---------|
| Agent 执行时间过长 | 阻塞调度器检查 | `executeTask` 为 async，不阻塞 `setInterval`；单次执行超时由 LLM API 自身的超时机制控制 |
| API Key 无效或网络异常 | 任务执行失败 | 捕获异常，记录到日志 `error` 字段，发送失败通知，不影响后续调度 |
| 应用关闭时任务未执行 | 遗漏执行 | 应用启动时检查是否有 `next_run_at` 已过期但 `last_run_at` 为空的任务，补执行或标记为 missed |
| 并发执行同一任务 | 数据不一致 | 30s 检查间隔 + 执行后立即更新 `next_run_at`，实际场景下不会并发 |
| 用户删除任务但日志仍存在 | 孤儿日志 | 删除任务时级联删除日志（已在设计中）；也可选择保留日志仅删除任务 |

---

## 八、实施路线图

### Phase 1: 主进程基础设施

1. 创建 `scheduler-service.ts` — 调度器 + IPC Handlers + 表初始化
2. 修改 `main.ts` — 注册调度器
3. 修改 `db.ts` — 追加表结构
4. 修改 `preload.ts` — 新增 IPC 通道
5. 修改 `vite-env.d.ts` — 类型声明

### Phase 2: 前端页面

1. 创建 `SchedulerView.vue` — 双标签页布局
2. 实现任务列表页 — 卡片列表 + 新建/编辑模态框
3. 实现任务日志页 — 筛选 + 日志列表 + 详情模态框
4. 创建 `index.ts` — 工具注册定义
5. 修改 `register.ts` — 注册定时任务工具

### Phase 3: Agent 工具集成

1. 修改 `agent-definitions.ts` — 新增定时任务 Agent 工具
2. 创建 `agent-handlers.ts` — 渲染进程侧处理器
3. 端到端测试

### Phase 4: 优化与边界处理

1. 应用启动时检查遗漏任务
2. 执行超时保护
3. 日志清理策略（保留最近 N 天）
4. 许可证过期联动测试

---

## 九、设计决策记录

| 决策 | 选择 | 理由 |
|------|------|------|
| 架构归属？ | 扩展工具箱 | 所有功能需求均可在现有框架内实现，保持架构一致性 |
| 调度器实现方式？ | 主进程 setInterval 30s 轮询 | 与备忘录提醒检查器一致，简单可靠，无额外依赖 |
| Agent 执行方式？ | 独立实现 Agent Loop | 不复用 `LLMService.runAgentLoopOnce`（它是类私有方法），但逻辑一致 |
| 频次设计？ | 5 种固定频次 + cron 预留 | 满足绝大多数场景，cron 留作扩展点 |
| 日志与任务的关系？ | 删除任务时级联删除日志 | 简化数据管理，避免孤儿数据 |
| 模型选择方式？ | 从激活 Provider 的模型列表中选择 | 与用户在聊天窗口的体验一致 |
| 人格来源？ | 读取激活人格 | 与需求一致，用户在设置中切换人格后定时任务自动跟随 |
