# Agent 心跳机制设计方案

> 版本: v1.2  
> 日期: 2026-06-25  
> 设计原则: 低侵入 · 松耦合 · 渐进增强  
> 架构遵循: `docs/toolbox-architecture.md` 扩展工具箱体系  
> v1.1 变更: 移除事件驱动模式和硬编码感知收集，改为 Agent 自主工具调用感知  
> v1.2 变更: 新增范式模板、心智单元、驻守/外出模式、独立模型配置、上下文注入防重复  
> v1.3 变更: 重构心智单元为持久化自我模型（替代临时反思提示词），新增心智模型数据库表

---

## 一、设计背景与目标

### 1.1 现状分析

当前 KikoAI Plus 的 Agent 是**被动响应式**的——仅在用户主动发送消息时才苏醒执行。这种模式存在以下局限：

| # | 局限 | 说明 |
|---|------|------|
| 1 | **无自主性** | Agent 无法在用户不干预的情况下主动思考或行动 |
| 2 | **定时任务无感知** | Scheduler 执行的定时任务是"黑盒"，用户无法观察其思考过程 |
| 3 | **信息时效性差** | 重要信息（邮件到达、备忘到期）无法被 Agent 主动感知和响应 |
| 4 | **记忆无自维护** | 记忆衰减、归档等维护操作需要外部触发，无法自主执行 |
| 5 | **缺乏"活"的感觉** | Agent 在用户不交互时完全沉寂，无法体现持续运行的生命力 |

### 1.2 设计目标

引入**心跳机制（Heartbeat）**，让 Agent 具备周期性自主运行能力：

| # | 目标 | 说明 |
|---|------|------|
| 1 | **周期性苏醒** | Agent 按可编辑的心跳周期自动苏醒，执行思考或任务 |
| 2 | **可观察** | 心跳过程中的思考、决策、执行过程完全可视化，便于审计 |
| 3 | **可编辑规则** | 心跳触发规则（何时苏醒、做什么）用户可自定义 |
| 4 | **信息收敛** | 心跳产生的日志和状态信息有归档/衰减机制，不会无限膨胀 |
| 5 | **冲突安全** | 心跳与对话、定时任务等场景并发时不会产生资源冲突 |
| 6 | **融入工具箱** | 作为扩展工具箱的一个工具注册，遵循 `ToolDefinition` 接口 |

### 1.3 与现有模块的关系

```
┌──────────────────────────────────────────────────────────────┐
│                    KikoAI Plus Agent 系统                     │
│                                                              │
│  ┌────────────┐  ┌────────────┐  ┌────────────────────────┐ │
│  │ 对话模式    │  │ 定时任务    │  │ ★ 心跳模式 (新增)      │ │
│  │ (被动触发)  │  │ (时间触发)  │  │ (周期性自主运行)        │ │
│  └─────┬──────┘  └─────┬──────┘  └───────────┬────────────┘ │
│        │               │                     │              │
│        ▼               ▼                     ▼              │
│  ┌─────────────────────────────────────────────────────┐    │
│  │              Agent 执行引擎 (共享)                    │    │
│  │  ┌──────────────┐  ┌──────────────┐  ┌───────────┐  │    │
│  │  │ Agent Loop   │  │ Agent Loop   │  │ Agent Loop │  │    │
│  │  │ (流式+HITL)  │  │ (Once模式)   │  │ (Once模式) │  │    │
│  │  └──────────────┘  └──────────────┘  └───────────┘  │    │
│  └─────────────────────────────────────────────────────┘    │
│        │               │                     │              │
│        ▼               ▼                     ▼              │
│  ┌─────────────────────────────────────────────────────┐    │
│  │         DynamicAgentToolRegistry (共享)              │    │
│  │         MemoryService / DB / Notification           │    │
│  └─────────────────────────────────────────────────────┘    │
└──────────────────────────────────────────────────────────────┘
```

**关键区别**：

| 维度 | 对话模式 | 定时任务 | 心跳模式 |
|------|---------|---------|---------|
| 触发方式 | 用户消息 | 时间调度 | 周期性自主 |
| 执行模式 | `runAgentLoop` (流式+HITL) | `runAgentLoopOnce` (静默) | `runAgentLoopOnce` (静默) + 日志流 |
| 上下文 | 当前对话 messages | 任务 instruction | 心跳规则指令（Agent 自主通过工具感知环境） |
| 可观察性 | 实时流式输出 | 事后查看日志 | 实时心跳面板 + 日志归档 |
| 交互性 | 完整 HITL | 无交互 | 可选 HITL（低频） |

---

## 二、核心概念定义

### 2.1 心跳（Heartbeat）

Agent 在一个周期内自动苏醒，执行"感知 → 思考 → 行动"循环的基本单元。

```
心跳周期 (Heartbeat Cycle)
┌──────────────────────────────────────────────────────────┐
│                                                          │
│  ┌─────────┐    ┌─────────┐                             │
│  │  苏醒    │ →  │  执行    │ → 休眠等待                  │
│  │  Wake    │    │  Act    │   下次心跳                   │
│  └─────────┘    └─────────┘                             │
│                                                          │
│  苏醒：按周期规则触发，Agent 获得执行上下文                  │
│  执行：Agent 自主通过工具感知环境、思考决策、执行行动         │
│  休眠：等待下一个心跳周期                                  │
│                                                          │
│  注：感知和思考不再由外部硬编码收集，而是由 Agent 通过       │
│  调用已注册的工具函数自主完成，保持灵活性和可扩展性           │
│                                                          │
└──────────────────────────────────────────────────────────┘
```

### 2.2 心跳规则（HeartbeatRule）

定义"何时苏醒"和"做什么"的可编辑规则。

```typescript
// src/tools/heartbeat/types.ts

/** 心跳规则 ID */
export type HeartbeatRuleId = string;

/** 心跳执行模式 */
export type HeartbeatExecMode = 'stationed' | 'away';
// stationed: 驻守模式 — 用户在线时运行，支持面板 HITL 交互和系统通知
// away: 外出模式 — 用户不在时自主执行，跳过 HITL 工具，仅通过通知反馈

/** 心跳规则触发条件 */
export interface HeartbeatTrigger {
  /** 周期性触发间隔（毫秒），如 300000 = 5分钟 */
  interval: number;
  /** 安静时段 — 在此时段内不触发心跳 */
  quietHours?: {
    start: string;  // 如 '23:00'
    end: string;    // 如 '07:00'
  };
  /** 最大每日触发次数（防止高频心跳消耗资源） */
  maxDailyTriggers?: number;
}

/** 心跳规则行动定义 */
export interface HeartbeatAction {
  /** 行动类型 */
  type: 'think' | 'notify' | 'execute' | 'reflect';
  /** 行动描述（发送给 Agent 的指令） */
  instruction: string;
  /** 是否需要用户确认（HITL），仅在驻守模式下生效 */
  requireConfirmation?: boolean;
  /** 行动优先级 */
  priority: 'low' | 'normal' | 'high';
}

/** 心智单元配置 — Agent 的持久化自我模型 */
export interface MentalUnit {
  /** 是否启用心智模型 */
  enabled: boolean;
  /** 心智迭代触发计数器：每执行N次心跳后触发一次心智迭代 */
  iterationInterval: number;            // 默认 10，范围 3-100
  /** 自我画像容量上限：每个维度的条目数上限，超出后迭代替换 */
  portraitCapacity: number;             // 默认 5，范围 3-10
  /** 是否在心智迭代后通知用户（征询是否采纳新的行为准则） */
  notifyOnIteration: boolean;           // 默认 true
}

/** 心智模型 — 持久化的自我画像与行为准则 */
export interface MentalModel {
  /** 关联的心跳规则 ID */
  ruleId: HeartbeatRuleId;
  /** 累计心跳执行次数（用于计数器判断） */
  totalExecutions: number;
  /** 上次心智迭代时间 */
  lastIterationAt: string | null;
  /** 迭代版本号（每次迭代+1） */
  version: number;

  /** 自我画像：Agent 对自身能力的认知 */
  selfPortrait: {
    /** 擅长的事：基于历史执行中高效完成的行动归纳 */
    strengths: string[];                // 最多 portraitCapacity 条
    /** 不擅长的事：基于历史执行中失败或低效的行动归纳 */
    weaknesses: string[];               // 最多 portraitCapacity 条
    /** 用户偏好：基于交互反馈归纳的用户习惯和偏好 */
    userPreferences: string[];          // 最多 portraitCapacity 条
    /** 行为模式：从历史执行中发现的自身行为规律 */
    behaviorPatterns: string[];         // 最多 portraitCapacity 条
  };

  /** 行为准则：基于自省形成的行动指南 */
  behavioralGuidelines: {
    /** 应该做的事：归纳出的高效行动策略 */
    shouldDo: string[];                 // 最多 portraitCapacity 条
    /** 不应该做的事：归纳出的无效或有害行动 */
    shouldNotDo: string[];              // 最多 portraitCapacity 条
    /** 注意事项：需要特别关注的场景或边界条件 */
    caveats: string[];                  // 最多 portraitCapacity 条
  };

  /** 成长轨迹：最近几次迭代的关键变化摘要 */
  growthLog: {
    version: number;
    timestamp: string;
    summary: string;                    // 本次迭代的关键变化，限200字
  }[];                                  // 保留最近 10 条
}

/** 心跳规则完整定义 */
export interface HeartbeatRule {
  id: HeartbeatRuleId;
  name: string;                          // 规则名称
  description: string;                   // 规则描述
  /** 范式模板 ID（创建时从模板初始化，之后可自由编辑） */
  templateId?: HeartbeatTemplateId;
  trigger: HeartbeatTrigger;             // 触发条件
  actions: HeartbeatAction[];            // 行动列表
  /** 执行模式：驻守 / 外出 */
  execMode: HeartbeatExecMode;           // 默认 'stationed'
  /** 心智单元配置 */
  mentalUnit: MentalUnit;
  /** 独立模型配置（为空则使用系统默认模型） */
  modelConfig?: {
    providerId?: string;                 // 指定服务商 ID
    model?: string;                      // 指定模型名称，如 'gpt-4o-mini'
    temperature?: number;                // 覆盖默认温度
    maxTokens?: number;                  // 覆盖默认 max_tokens
  };
  enabled: boolean;                      // 是否启用
  isPremium: boolean;                    // 是否为高级功能
  lastTriggeredAt?: string;              // 上次触发时间
  createdAt: string;                     // 创建时间
  updatedAt: string;                     // 更新时间
}
```

> **设计决策**：去掉了 `HeartbeatMode`（event_driven / hybrid）和 `HeartbeatEventType`。
> 原因：事件驱动模式需要在各模块中硬编码事件桥接，开发复杂度高且与工具启用状态耦合。
> Agent 自身已具备工具调用能力，完全可以通过提示词引导其自主查询待办、邮件、备忘等状态，
> 无需外部感知收集器或事件桥接器代劳。

### 2.3 规则范式模板（HeartbeatTemplate）

基于第一性原理，心跳的核心目的不是"定时执行"，而是让 Agent 具备**自主性**。不同目的对应不同的规则范式：

```typescript
// src/tools/heartbeat/types.ts

/** 范式模板 ID */
export type HeartbeatTemplateId = string;

/** 范式模板 */
export interface HeartbeatTemplate {
  id: HeartbeatTemplateId;
  name: string;
  description: string;
  /** 模板目的分类 */
  purpose: 'patrol' | 'growth' | 'proactive' | 'maintenance' | 'custom';
  /** 预置的触发条件 */
  defaultTrigger: Partial<HeartbeatTrigger>;
  /** 预置的行动列表 */
  defaultActions: HeartbeatAction[];
  /** 预置的心智单元配置 */
  defaultMentalUnit: Partial<MentalUnit>;
  /** 预置的执行模式 */
  defaultExecMode: HeartbeatExecMode;
}
```

#### 内置范式模板

| 模板 | purpose | 核心目的 | 说明 |
|------|---------|---------|------|
| **日常巡检** | `patrol` | 环境感知 | 定期检查待办/邮件/备忘，有变化时通知用户 |
| **自我成长** | `growth` | 进化提升 | 基于历史执行结果反思，优化行为策略，积累经验 |
| **主动建议** | `proactive` | 意见征询 | 分析当前状态，主动向用户提出下一步行动建议 |
| **系统维护** | `maintenance` | 自维护 | 记忆归档、数据清理、状态检查等自维护操作 |

**"自我成长"模板示例**：

```json
{
  "id": "tmpl-growth",
  "name": "自我成长",
  "description": "Agent 回顾近期执行结果，反思行为模式，规划改进方向",
  "purpose": "growth",
  "defaultTrigger": { "interval": 1800000, "quietHours": { "start": "23:00", "end": "07:00" } },
  "defaultActions": [
    { "type": "reflect", "instruction": "回顾最近执行的心跳结果，分析哪些行动有效、哪些无效或重复", "priority": "normal" },
    { "type": "think", "instruction": "基于反思结果，思考如何优化行为策略，避免重复无效操作", "priority": "normal" },
    { "type": "notify", "instruction": "将反思结论和改进建议告知用户，征询是否采纳", "priority": "high", "requireConfirmation": true }
  ],
  "defaultMentalUnit": { "enabled": true, "iterationInterval": 5, "portraitCapacity": 7, "notifyOnIteration": true },
  "defaultExecMode": "stationed"
}
```

**"主动建议"模板示例**：

```json
{
  "id": "tmpl-proactive",
  "name": "主动建议",
  "description": "Agent 分析当前状态，主动向用户提出下一步行动建议",
  "purpose": "proactive",
  "defaultTrigger": { "interval": 600000, "quietHours": { "start": "22:00", "end": "08:00" } },
  "defaultActions": [
    { "type": "think", "instruction": "查询当前待办、日程、邮件等状态，分析用户当前最需要关注的事项", "priority": "normal" },
    { "type": "notify", "instruction": "基于分析结果，向用户提出1-3条具体的下一步行动建议，等待用户确认", "priority": "high", "requireConfirmation": true }
  ],
  "defaultMentalUnit": { "enabled": true, "iterationInterval": 8, "portraitCapacity": 5, "notifyOnIteration": false },
  "defaultExecMode": "stationed"
}
```

### 2.4 心跳状态（HeartbeatState）

Agent 在心跳模式下的运行时状态。

```typescript
// src/tools/heartbeat/types.ts

/** 心跳阶段 */
export type HeartbeatPhase = 'sleeping' | 'thinking' | 'acting' | 'resting';

/** 心跳状态 */
export interface HeartbeatState {
  /** 当前阶段 */
  phase: HeartbeatPhase;
  /** 当前活跃的心跳规则 ID */
  activeRuleId: HeartbeatRuleId | null;
  /** 上次心跳时间 */
  lastHeartbeatAt: string | null;
  /** 下次预计心跳时间 */
  nextHeartbeatAt: string | null;
  /** 今日已触发次数 */
  todayTriggerCount: number;
  /** 心跳是否全局启用 */
  globallyEnabled: boolean;
}
```

### 2.5 心跳日志（HeartbeatLog）

每次心跳执行的完整记录，支持收敛归档。

```typescript
// src/tools/heartbeat/types.ts

/** 心跳日志 */
export interface HeartbeatLog {
  id: string;
  ruleId: HeartbeatRuleId;
  ruleName: string;
  /** 心跳阶段耗时 */
  phase: HeartbeatPhase;
  /** 感知结果摘要（由 Agent 输出中提取） */
  perception: string | null;
  /** Agent 思考内容 */
  thinking: string | null;
  /** 执行的行动摘要 */
  actions: HeartbeatActionLog[];
  /** 执行状态 */
  status: 'success' | 'skipped' | 'failed' | 'idle';
  /** 跳过原因（status=skipped 时） */
  skipReason?: string;           // 如 "安静时段" / "无待处理事项" / "达到每日上限"
  /** 执行耗时（ms） */
  durationMs: number;
  /** 使用的模型 */
  model: string;
  /** Token 消耗估算 */
  tokenUsage?: { input: number; output: number };
  /** 创建时间 */
  createdAt: string;
  /** 归档状态 */
  archived: boolean;
}

/** 行动日志 */
export interface HeartbeatActionLog {
  type: HeartbeatAction['type'];
  instruction: string;
  result: string;
  success: boolean;
}
```

---

## 三、架构设计

### 3.1 整体架构图

```
┌──────────────────────────────────────────────────────────────────────┐
│                          Vue Renderer                                │
│                                                                      │
│  ┌────────────────────────────────────────────────────────────────┐  │
│  │              HeartbeatStore (Pinia)                            │  │
│  │  ┌──────────────┐  ┌──────────────┐  ┌────────────────────┐  │  │
│  │  │ Rules        │  │ State        │  │ Logs (分页+归档)    │  │  │
│  │  │ (心跳规则)   │  │ (运行时状态)  │  │ (执行日志)         │  │  │
│  │  └──────┬───────┘  └──────┬───────┘  └─────────┬──────────┘  │  │
│  │         │                 │                     │             │  │
│  │         └─────────────────┼─────────────────────┘             │  │
│  │                           ▼                                   │  │
│  │              ┌─────────────────────────┐                      │  │
│  │              │  HeartbeatPanel (GUI)   │                      │  │
│  │              │  心跳可视化面板          │                      │  │
│  │              └─────────────────────────┘                      │  │
│  └────────────────────────────────────────────────────────────────┘  │
│                                │ IPC                                 │
│                                ▼                                     │
┌──────────────────────────────────────────────────────────────────────┐
│                        Electron Main                                 │
│                                                                      │
│  ┌────────────────────────────────────────────────────────────────┐  │
│  │              HeartbeatService                                   │  │
│  │  ┌──────────────┐  ┌──────────────────────────────────────┐   │  │
│  │  │ Heartbeat    │  │ ConcurrencyGuard                      │   │  │
│  │  │ Engine       │  │ (并发守卫)                             │   │  │
│  │  │ (心跳引擎)   │  │                                      │   │  │
│  │  └──────┬───────┘  └──────────────┬───────────────────────┘   │  │
│  │         │                         │                           │  │
│  │         ▼                         ▼                           │  │
│  │  ┌────────────────────────────────────────────────────────┐   │  │
│  │  │  Agent Loop Once (静默模式)                            │   │  │
│  │  │  - Agent 通过工具调用自主感知环境                       │   │  │
│  │  │  - 跳过 HITL 工具（自动拒绝）                          │   │  │
│  │  │  - 日志流通过 IPC 实时推送                              │   │  │
│  │  │  - 受 ConcurrencyGuard 约束                             │   │  │
│  │  └────────────────────────────────────────────────────────┘   │  │
│  └────────────────────────────────────────────────────────────────┘  │
│                                                                      │
│  ┌──────────────────────────────────────────────────────────────┐    │
│  │ HeartbeatIPC                                                 │    │
│  │ - heartbeat:get-rules / create-rule / toggle-rule            │    │
│  │ - heartbeat:get-state / set-global-enabled                   │    │
│  │ - heartbeat:get-logs / archive-logs                          │    │
│  │ - heartbeat:state-update / agent-step / wave-point (推送)    │    │
│  └──────────────────────────────────────────────────────────────┘    │
└──────────────────────────────────────────────────────────────────────┘
```

### 3.2 工具箱注册

心跳模块作为扩展工具箱的一个工具注册，遵循 `ToolDefinition` 接口：

```typescript
// src/tools/heartbeat/index.ts

const heartbeatTool: ToolDefinition = {
  id: 'heartbeat',
  name: 'Agent 心跳',
  description: '让 Agent 具备周期性自主运行能力，按规则自动感知、思考、行动',
  category: 'productivity',
  version: '1.0.0',
  isPremium: true,         // 高级功能
  sidebar: {
    id: 'heartbeat',
    icon: 'HeartPulse',
    label: '心跳',
    order: 25,
    component: 'HeartbeatPanel',
  },
  agentFunctions: [
    heartbeatStatusDef,
    heartbeatTriggerDef,
  ],
  agentHandlers: {
    heartbeat_status: handleHeartbeatStatus,
    heartbeat_trigger: handleHeartbeatTrigger,
  },
  onEnable: async () => {
    // 启动心跳引擎
    await window.electron.heartbeat.start();
  },
  onDisable: async () => {
    // 停止心跳引擎
    await window.electron.heartbeat.stop();
  },
};
```

---

## 四、模块详细设计

### 4.1 HeartbeatEngine — 心跳引擎（主进程）

**文件**: `electron/extension-tools/heartbeat-service.ts`

**职责**: 管理心跳周期、触发规则匹配、调度 Agent 执行、日志记录。

```typescript
// electron/extension-tools/heartbeat-service.ts

import { ipcMain, BrowserWindow } from 'electron';
import type sqlite3 from 'sqlite3';
import { randomUUID } from 'crypto';
import OpenAI from 'openai';
import { dynamicToolRegistry } from '../toolbox-service';
import { getMemoryService } from '../memory-service';

/** 心跳引擎 */
class HeartbeatEngine {
  private db: sqlite3.Database;
  private timer: ReturnType<typeof setInterval> | null = null;
  private isRunning = false;
  private todayTriggerCount = 0;
  private todayDate = '';

  /** 并发守卫：同一时刻只允许一个心跳执行 */
  private executing = false;

  constructor(db: sqlite3.Database) {
    this.db = db;
  }

  /** 启动心跳引擎 */
  start() {
    if (this.timer) return;
    const CHECK_INTERVAL = 60_000; // 每分钟检查一次
    this.timer = setInterval(() => this.tick(), CHECK_INTERVAL);
    this.tick(); // 立即执行一次
  }

  /** 停止心跳引擎 */
  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.isRunning = false;
    this.broadcastState();
  }

  /** 每次心跳检查 */
  private async tick() {
    // 重置每日计数
    const today = new Date().toISOString().slice(0, 10);
    if (this.todayDate !== today) {
      this.todayDate = today;
      this.todayTriggerCount = 0;
    }

    // 读取所有启用的规则
    const rules = await this.getEnabledRules();
    if (rules.length === 0) return;

    // 检查是否有规则需要触发
    for (const rule of rules) {
      if (this.shouldTrigger(rule)) {
        await this.executeHeartbeat(rule);
      }
    }

    this.broadcastState();
  }

  /** 判断规则是否应触发 */
  private shouldTrigger(rule: HeartbeatRule): boolean {
    // 全局开关检查
    if (!this.isRunning) return false;

    // 规则启用检查
    if (!rule.enabled) return false;

    // 安静时段检查
    if (rule.trigger.quietHours) {
      const now = new Date();
      const [startH, startM] = rule.trigger.quietHours.start.split(':').map(Number);
      const [endH, endM] = rule.trigger.quietHours.end.split(':').map(Number);
      const nowMin = now.getHours() * 60 + now.getMinutes();
      const startMin = startH * 60 + startM;
      const endMin = endH * 60 + endM;
      if (startMin <= endMin) {
        if (nowMin >= startMin && nowMin <= endMin) return false;
      } else {
        // 跨午夜
        if (nowMin >= startMin || nowMin <= endMin) return false;
      }
    }

    // 每日上限检查
    if (rule.trigger.maxDailyTriggers && this.todayTriggerCount >= rule.trigger.maxDailyTriggers) {
      return false;
    }

    // 周期性触发：检查距上次触发是否已过间隔
    if (rule.trigger.interval && rule.lastTriggeredAt) {
      const elapsed = Date.now() - new Date(rule.lastTriggeredAt).getTime();
      if (elapsed < rule.trigger.interval) return false;
    }

    return true;
  }

  /** 执行一次心跳 */
  private async executeHeartbeat(rule: HeartbeatRule): Promise<void> {
    // 并发守卫
    if (this.executing) {
      this.logSkipped(rule, '另一个心跳正在执行中');
      return;
    }

    // 与对话模式的并发检查
    if (this.isConversationActive()) {
      this.logSkipped(rule, '用户正在对话中，跳过心跳');
      return;
    }

    this.executing = true;
    const startTime = Date.now();

    try {
      // Agent 自主执行（通过工具调用感知环境、思考、行动）
      this.broadcastPhase('thinking', rule.id);
      const result = await this.runHeartbeatAgent(rule);

      // 记录日志
      const durationMs = Date.now() - startTime;
      await this.writeLog(rule, result, 'success', durationMs);

      // 更新触发计数
      this.todayTriggerCount++;
      await this.updateLastTriggered(rule.id);

      // 心智迭代检查（心跳执行后）
      await this.checkMentalIteration(rule);

    } catch (err: any) {
      const durationMs = Date.now() - startTime;
      await this.writeLog(rule, err.message, 'failed', durationMs);
    } finally {
      this.executing = false;
      this.broadcastPhase('sleeping', null);
    }
  }

  // ... 其他方法见下文
}
```

### 4.2 心跳 Agent 执行

心跳模式下的 Agent 调用与定时任务类似，使用 `runAgentLoopOnce` 静默模式，但有以下差异：

1. **心跳模式提示词**：注入心跳模式标识、当前时间上下文、执行模式标识
2. **上下文注入**：注入最近N条执行日志，防止重复操作（如每5分钟提醒喝水）
3. **心智单元**：启用心智反思时，注入反思提示词引导 Agent 回顾和成长
4. **实时日志推送**：通过 IPC 将每一步推送到前端心跳面板
5. **HITL 策略**：驻守模式支持面板 HITL；外出模式自动拒绝 HITL 工具
6. **独立模型配置**：规则可指定独立的模型/温度/Token限制
7. **Token 预算控制**：心跳执行的 Token 消耗应受控

```typescript
// electron/extension-tools/heartbeat-service.ts (续)

/** 运行心跳 Agent */
private async runHeartbeatAgent(rule: HeartbeatRule): Promise<string> {
  // ── 1. 确定 Provider 和模型 ──
  let provider: any;
  let model: string;
  let temperature: number;
  let maxTokens: number;

  if (rule.modelConfig?.providerId) {
    // 使用规则指定的独立模型配置
    provider = await dbGet<any>(this.db,
      'SELECT * FROM llm_providers WHERE id = ?', [rule.modelConfig.providerId]
    );
  }
  if (!provider) {
    // 回退到系统默认
    provider = await dbGet<any>(this.db,
      'SELECT * FROM llm_providers WHERE is_active = 1 LIMIT 1'
    );
  }
  if (!provider) throw new Error('未找到可用的模型服务商');

  // 模型选择优先级：规则配置 > 系统默认
  if (rule.modelConfig?.model) {
    model = rule.modelConfig.model;
  } else {
    model = 'deepseek-v4-flash'; // 心跳默认使用轻量模型
    try {
      const list = JSON.parse(provider.models || '[]');
      if (Array.isArray(list) && list.length > 0) model = list[0];
    } catch { /* ignore */ }
  }

  temperature = rule.modelConfig?.temperature ?? 0.5;
  maxTokens = rule.modelConfig?.maxTokens ?? 1500;

  const profile = await dbGet<any>(this.db,
    'SELECT * FROM personality_profiles WHERE is_active = 1 LIMIT 1'
  );

  const client = new OpenAI({
    apiKey: provider.api_key,
    baseURL: provider.base_url,
  });

  // ── 2. 构建系统提示 ──
  let systemPrompt = profile?.system_prompt || '你是一个智能助手。';
  systemPrompt += this.buildHeartbeatSystemSuffix(rule);

  // ── 3. 注入记忆上下文 ──
  try {
    const memService = getMemoryService();
    if (memService) {
      const enabledRow = await dbGet<{ enabled: number } | null>(this.db,
        'SELECT enabled FROM plugins WHERE id = ?', ['memory']
      );
      if (enabledRow?.enabled) {
        const memoryPrompt = await memService.buildMemoryPrompt(rule.name);
        if (memoryPrompt) systemPrompt += '\n\n' + memoryPrompt;
      }
    }
  } catch (e) {
    console.error('[Heartbeat] Memory injection failed:', e);
  }

  const messages: any[] = [];
  messages.push({ role: 'system', content: systemPrompt });

  // ── 4. 上下文注入：最近执行日志（防重复） ──
  const recentLogs = await this.getRecentLogs(rule.id, rule.mentalUnit.reflectionDepth);
  if (recentLogs.length > 0) {
    const contextBlock = this.buildRecentContextBlock(recentLogs);
    messages.push({ role: 'user', content: contextBlock });
    messages.push({ role: 'assistant', content: '已了解最近的执行历史，我会避免重复相同的操作。' });
  }

  // ── 5. 心智模型：注入行为准则 ──
  if (rule.mentalUnit.enabled) {
    const mentalGuidance = this.buildMentalGuidanceBlock(rule);
    if (mentalGuidance) {
      systemPrompt += mentalGuidance;
    }
  }

  // ── 6. 行动指令 ──
  const actionInstructions = rule.actions
    .map(a => `[${a.type}] ${a.instruction}`)
    .join('\n');
  messages.push({ role: 'user', content: actionInstructions });

  // ── 7. 执行 Agent Loop ──
  const isStationed = rule.execMode === 'stationed';
  const toolDefinitions = dynamicToolRegistry.getAvailableToolDefinitions();
  let result = '';
  const currentMessages = [...messages];
  const MAX_ITERATIONS = 8;

  for (let i = 0; i < MAX_ITERATIONS; i++) {
    this.broadcastAgentStep(i + 1, 'thinking');

    const response = await client.chat.completions.create({
      model,
      messages: currentMessages,
      tools: toolDefinitions,
      tool_choice: 'auto',
      temperature,
      max_tokens: maxTokens,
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

        // HITL 策略：驻守模式支持 HITL，外出模式自动拒绝
        const toolDef = dynamicToolRegistry.getToolDefinition(call.function.name);
        const hitlDecl = toolDef?.function?.['x-hitl'];
        if (hitlDecl && !isStationed) {
          // 外出模式：无法与用户交互，自动拒绝
          toolResult = `⚠️ 当前为外出自动执行模式，无法与用户交互确认。请改用其他方式或跳过此操作。`;
        } else if (hitlDecl && isStationed) {
          // 驻守模式：通过面板 HITL 机制等待用户确认
          toolResult = await this.handleStationedHITL(call.function.name, args);
        } else {
          const execResult = await dynamicToolRegistry.executeTool(call.function.name, args, this.db);
          toolResult = execResult || `未知工具: ${call.function.name}`;
        }

        this.broadcastAgentStep(i + 1, 'tool_call', call.function.name, toolResult.substring(0, 200));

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

  return result;
}
```

### 4.3 上下文注入 — 防重复执行

**核心问题**：如果 Agent 每5分钟执行一次"日常巡检"，它不知道上次已经提醒过用户喝水，会反复提醒。

**解决方案**：将最近N条执行日志注入到消息上下文中，让 Agent 知道"最近做了什么"。

```typescript
// electron/extension-tools/heartbeat-service.ts (续)

/** 获取最近执行日志 */
private async getRecentLogs(ruleId: string, depth: number): Promise<HeartbeatLog[]> {
  const logs = await dbAll<any>(this.db,
    `SELECT * FROM heartbeat_logs
     WHERE rule_id = ? AND status IN ('success', 'idle')
     ORDER BY created_at DESC LIMIT ?`,
    [ruleId, depth]
  );
  return logs;
}

/** 构建最近执行上下文块 */
private buildRecentContextBlock(logs: HeartbeatLog[]): string {
  const lines = logs.map((log, i) => {
    const time = new Date(log.created_at).toLocaleString('zh-CN');
    const summary = log.thinking ? log.thinking.substring(0, 150) : '(无输出)';
    return `${i + 1}. [${time}] ${log.status === 'idle' ? '空闲跳过' : summary}`;
  });
  return `【最近执行记录】以下是本规则最近${logs.length}次的执行结果，请参考以避免重复操作：\n${lines.join('\n')}`;
}
```

### 4.4 心智单元 — 持久化自我模型

**核心思想**：心智单元不是给 LLM 写的思考提示词（模型本身就有思考能力），而是一个**持久化、结构化、可迭代**的自我认知系统。它让 Agent 从"每次都从零开始"进化为"带着经验行动"。

**理论基础**：
- **自我知觉理论**（Bem, 1967）：通过观察自身行为推断自身特质
- **反思性实践**（Schön, 1983）：对行动的反思形成专业知识
- **BDI 模型**（Bratman, 1987）：Belief-Desire-Intention 认知架构

**与"思考提示词"的本质区别**：

| 维度 | 思考提示词（旧设计） | 心智模型（新设计） |
|------|---------------------|-------------------|
| 持久性 | 无，每次重新生成 | 持久化存储，跨会话保留 |
| 结构性 | 自由文本 | 结构化自我画像 + 行为准则 |
| 触发方式 | 每次心跳都注入 | 计数器触发，每N次迭代一次 |
| 增长方式 | 无限注入日志 | 固定容量，迭代替换 |
| 对行动的影响 | 仅当次提示 | 每次心跳注入行为准则指导行动 |

#### 4.4.1 心智模型生命周期

```
心跳执行 #1   心跳执行 #2   ...   心跳执行 #10
    │             │                     │
    ▼             ▼                     ▼
 [正常执行]    [正常执行]           [触发心智迭代]
    │             │                     │
    │             │                     ▼
    │             │         ┌─────────────────────────┐
    │             │         │  1. 读取当前心智模型      │
    │             │         │  2. 读取最近N条执行日志   │
    │             │         │  3. LLM 分析并生成新版本  │
    │             │         │  4. 迭代替换（非追加）    │
    │             │         │  5. 持久化存储            │
    │             │         │  6. 通知用户（可选）      │
    │             │         └─────────────────────────┘
    │             │                     │
    ▼             ▼                     ▼
 [每次心跳执行前，注入当前心智模型的行为准则]
 [Agent 带着"经验"行动，而非从零开始]
```

#### 4.4.2 心智迭代实现

```typescript
// electron/extension-tools/heartbeat-service.ts (续)

/** 心跳执行后检查是否需要心智迭代 */
private async checkMentalIteration(rule: HeartbeatRule): Promise<void> {
  if (!rule.mentalUnit.enabled) return;

  // 读取当前心智模型
  const model = await this.getMentalModel(rule.id);
  model.totalExecutions++;

  // 计数器判断：是否达到迭代间隔
  if (model.totalExecutions % rule.mentalUnit.iterationInterval !== 0) {
    await this.saveMentalModel(model);
    return;
  }

  // 触发心智迭代
  await this.performMentalIteration(rule, model);
}

/** 执行心智迭代 */
private async performMentalIteration(rule: HeartbeatRule, model: MentalModel): Promise<void> {
  // 1. 读取最近 iterationInterval 条执行日志
  const logs = await this.getRecentLogs(rule.id, rule.mentalUnit.iterationInterval);

  // 2. 构建迭代提示词
  const iterationPrompt = this.buildMentalIterationPrompt(rule, model, logs);

  // 3. 调用 LLM 生成新版本心智模型
  const newModel = await this.callMentalIterationLLM(rule, iterationPrompt);

  // 4. 合并更新：保留结构，替换内容
  model.version++;
  model.lastIterationAt = new Date().toISOString();
  model.selfPortrait = newModel.selfPortrait;
  model.behavioralGuidelines = newModel.behavioralGuidelines;

  // 容量约束：每个维度裁剪到 portraitCapacity
  const cap = rule.mentalUnit.portraitCapacity;
  model.selfPortrait.strengths = model.selfPortrait.strengths.slice(0, cap);
  model.selfPortrait.weaknesses = model.selfPortrait.weaknesses.slice(0, cap);
  model.selfPortrait.userPreferences = model.selfPortrait.userPreferences.slice(0, cap);
  model.selfPortrait.behaviorPatterns = model.selfPortrait.behaviorPatterns.slice(0, cap);
  model.behavioralGuidelines.shouldDo = model.behavioralGuidelines.shouldDo.slice(0, cap);
  model.behavioralGuidelines.shouldNotDo = model.behavioralGuidelines.shouldNotDo.slice(0, cap);
  model.behavioralGuidelines.caveats = model.behavioralGuidelines.caveats.slice(0, cap);

  // 5. 记录成长轨迹（保留最近10条）
  model.growthLog.push({
    version: model.version,
    timestamp: new Date().toISOString(),
    summary: newModel.iterationSummary,
  });
  if (model.growthLog.length > 10) {
    model.growthLog = model.growthLog.slice(-10);
  }

  // 6. 持久化
  await this.saveMentalModel(model);

  // 7. 通知用户（可选）
  if (rule.mentalUnit.notifyOnIteration) {
    this.broadcastMentalIteration(rule, model);
  }
}
```

#### 4.4.3 心智迭代提示词

```typescript
/** 构建心智迭代提示词 */
private buildMentalIterationPrompt(
  rule: HeartbeatRule, model: MentalModel, logs: HeartbeatLog[]
): string {
  const logLines = logs.map((log, i) => {
    const time = new Date(log.created_at).toLocaleString('zh-CN');
    const status = log.status === 'success' ? '✅' : log.status === 'idle' ? '⏭️' : '❌';
    return `${i + 1}. [${time}] ${status} ${log.thinking?.substring(0, 200) || '(无输出)'}`;
  }).join('\n');

  return `你是一个正在进行自我反思的 Agent。请基于以下信息更新你的心智模型。

【当前自我画像】
- 擅长：${model.selfPortrait.strengths.join('；') || '暂无'}
- 不擅长：${model.selfPortrait.weaknesses.join('；') || '暂无'}
- 用户偏好：${model.selfPortrait.userPreferences.join('；') || '暂无'}
- 行为模式：${model.selfPortrait.behaviorPatterns.join('；') || '暂无'}

【当前行为准则】
- 应该做：${model.behavioralGuidelines.shouldDo.join('；') || '暂无'}
- 不应该做：${model.behavioralGuidelines.shouldNotDo.join('；') || '暂无'}
- 注意事项：${model.behavioralGuidelines.caveats.join('；') || '暂无'}

【最近${logs.length}次执行记录】
${logLines}

请分析以上执行记录，更新你的自我画像和行为准则。要求：
1. 基于事实归纳，不要臆造
2. 每个维度最多${rule.mentalUnit.portraitCapacity}条，超出则保留最重要的
3. 如果新证据与旧认知矛盾，以新证据为准（迭代替换，而非追加）
4. 用简洁的陈述句，每条不超过30字

请以 JSON 格式返回：
{
  "selfPortrait": {
    "strengths": ["..."],
    "weaknesses": ["..."],
    "userPreferences": ["..."],
    "behaviorPatterns": ["..."]
  },
  "behavioralGuidelines": {
    "shouldDo": ["..."],
    "shouldNotDo": ["..."],
    "caveats": ["..."]
  },
  "iterationSummary": "本次迭代的关键变化，限200字"
}`;
}
```

#### 4.4.4 心跳执行时注入行为准则

每次心跳执行前，将当前心智模型的行为准则注入系统提示，让 Agent 带着"经验"行动：

```typescript
/** 构建行为准则注入块（每次心跳执行前调用） */
private buildMentalGuidanceBlock(rule: HeartbeatRule): string {
  if (!rule.mentalUnit.enabled) return '';

  const model = await this.getMentalModel(rule.id);
  if (model.version === 0) return '';  // 尚未产生心智模型

  const { behavioralGuidelines: bg, selfPortrait: sp } = model;

  let block = `\n【我的行为准则】（基于${model.version}次自省迭代形成）\n`;
  if (bg.shouldDo.length > 0) block += `应该做：${bg.shouldDo.join('；')}\n`;
  if (bg.shouldNotDo.length > 0) block += `不应该做：${bg.shouldNotDo.join('；')}\n`;
  if (bg.caveats.length > 0) block += `注意：${bg.caveats.join('；')}\n`;

  return block;
}
```

#### 4.4.5 心智模型初始状态

新规则的心智模型为空结构，首次迭代后才有内容：

```json
{
  "ruleId": "rule-xxx",
  "totalExecutions": 0,
  "lastIterationAt": null,
  "version": 0,
  "selfPortrait": {
    "strengths": [],
    "weaknesses": [],
    "userPreferences": [],
    "behaviorPatterns": []
  },
  "behavioralGuidelines": {
    "shouldDo": [],
    "shouldNotDo": [],
    "caveats": []
  },
  "growthLog": []
}
```

**心智迭代示例**（日常巡检规则，第10次心跳后首次迭代）：

```json
{
  "version": 1,
  "selfPortrait": {
    "strengths": ["准确识别到期待办", "及时通知重要邮件"],
    "weaknesses": ["对重复事项判断不够精准"],
    "userPreferences": ["偏好简洁通知", "不喜欢被重复提醒同一事项"],
    "behaviorPatterns": ["倾向于每次都检查所有渠道"]
  },
  "behavioralGuidelines": {
    "shouldDo": ["仅在有新变化时通知", "优先处理高优先级事项"],
    "shouldNotDo": ["重复提醒已通知过的事项", "在无新信息时强行生成通知"],
    "caveats": ["用户已读通知后不应再次提醒"]
  },
  "growthLog": [
    {
      "version": 1,
      "timestamp": "2026-06-25T14:50:00Z",
      "summary": "首次迭代：发现重复提醒喝水的问题，新增准则避免重复通知同一事项"
    }
  ]
}
```

### 4.5 驻守/外出模式 — HITL 策略

| 维度 | 驻守模式 (stationed) | 外出模式 (away) |
|------|---------------------|----------------|
| 适用场景 | 用户在线，可观察面板 | 用户不在，Agent 自主运行 |
| HITL 工具 | 通过面板 HITL 机制等待用户确认 | 自动拒绝，返回替代方案 |
| 通知方式 | 面板内通知 + 系统通知 | 仅系统通知 |
| 行动策略 | 可征询用户意见，执行需确认的操作 | 仅执行低风险操作，高风险操作跳过 |
| 典型规则 | 主动建议、自我成长 | 日常巡检、系统维护 |

```typescript
// electron/extension-tools/heartbeat-service.ts (续)

/** 驻守模式下的 HITL 处理 */
private async handleStationedHITL(toolName: string, args: any): Promise<string> {
  // 通过 IPC 向前端心跳面板发送 HITL 请求
  const win = BrowserWindow.getAllWindows()[0];
  if (!win || win.isDestroyed()) {
    return `⚠️ 无法与用户交互（窗口不可用），跳过此操作。`;
  }

  return new Promise<string>((resolve) => {
    const requestId = randomUUID();

    // 设置超时（60秒）
    const timeout = setTimeout(() => {
      resolve('⚠️ 用户确认超时，跳过此操作。');
    }, 60_000);

    // 监听用户响应
    ipcMain.once(`heartbeat:hitl-response:${requestId}`, (_event, response: { approved: boolean; feedback?: string }) => {
      clearTimeout(timeout);
      if (response.approved) {
        // 用户批准，执行工具
        dynamicToolRegistry.executeTool(toolName, args, this.db)
          .then(result => resolve(result || '操作已执行'))
          .catch(err => resolve(`执行失败: ${err.message}`));
      } else {
        resolve(`用户拒绝了此操作${response.feedback ? '，反馈: ' + response.feedback : ''}。`);
      }
    });

    // 向前端发送 HITL 请求
    win.webContents.send('heartbeat:hitl-request', {
      requestId,
      toolName,
      args,
    });
  });
}
```

### 4.6 心跳系统提示构建

```typescript
// electron/extension-tools/heartbeat-service.ts (续)

/** 构建心跳模式系统提示 */
private buildHeartbeatSystemSuffix(rule: HeartbeatRule): string {
  const now = new Date();
  const timeContext = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${['日','一','二','三','四','五','六'][now.getDay()]} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

  const modeLabel = rule.execMode === 'stationed' ? '驻守模式（用户在线，可交互确认）' : '外出模式（用户不在，自主执行）';

  return `

【心跳模式】
当前为心跳自动执行模式。你刚刚从休眠中苏醒。
当前时间：${timeContext}
执行模式：${modeLabel}

规则：${rule.name}
行动指令：
${rule.actions.map((a, i) => `${i + 1}. [${a.type}] ${a.instruction}`).join('\n')}

请通过调用可用工具自主感知当前环境（如查询待办、备忘、邮件等），然后执行指定的行动。注意：
- 对于不可逆操作（如删除、覆盖写入），请谨慎评估风险后再执行
- 当信息不足时，先通过工具查询再做出判断
- 优先选择低风险方案
- 如果当前环境无需任何操作，简要说明即可，不要强行执行不必要的行动
- 参考注入的最近执行记录，避免重复相同的操作
- 回复应简洁，重点说明你做了什么以及为什么`;
}
```

### 4.7 ConcurrencyGuard — 并发守卫

**职责**: 确保心跳与对话、定时任务等场景不会产生资源冲突。

```typescript
// electron/extension-tools/heartbeat-service.ts (续)

/** 检查是否有活跃的对话 */
private isConversationActive(): boolean {
  // 检查 currentAbortController 是否存在（来自 llm.ts）
  // 如果用户正在对话中，心跳应让步
  try {
    const win = BrowserWindow.getAllWindows()[0];
    if (win && !win.isDestroyed()) {
      // 通过 IPC 查询前端对话状态
      // 注意：这是同步检查，不阻塞
      return false; // 由前端状态决定
    }
  } catch { /* ignore */ }
  return false;
}
```

**并发策略矩阵**：

| 场景 | 心跳行为 | 原因 |
|------|---------|------|
| 用户正在对话 | **跳过** | 对话优先，避免干扰用户 |
| 定时任务正在执行 | **跳过** | 避免同一 Agent 并发执行 |
| 另一个心跳正在执行 | **跳过** | 同一时刻仅一个心跳 |
| HITL 等待中 | **跳过** | Agent Loop 被挂起，不可并行 |
| 用户空闲 > 5分钟 | **正常执行** | 最佳心跳窗口 |
| 安静时段 | **跳过** | 遵守规则设定 |

**实现方式**：在主进程中维护一个全局的 `AgentActivityLock`：

```typescript
// electron/agent-lock.ts (新增)

/**
 * Agent 活动锁
 * 确保同一时刻只有一个 Agent 执行上下文处于活跃状态
 * 
 * 活动类型：
 * - conversation: 用户对话（最高优先级）
 * - scheduler: 定时任务执行
 * - heartbeat: 心跳执行
 */

export type AgentActivityType = 'conversation' | 'scheduler' | 'heartbeat';

class AgentActivityLockImpl {
  private currentActivity: AgentActivityType | null = null;

  /** 尝试获取锁 */
  tryAcquire(type: AgentActivityType): boolean {
    if (this.currentActivity === null) {
      this.currentActivity = type;
      return true;
    }
    // 对话模式可以抢占
    if (type === 'conversation') {
      this.currentActivity = type;
      return true;
    }
    return false;
  }

  /** 释放锁 */
  release(type: AgentActivityType) {
    if (this.currentActivity === type) {
      this.currentActivity = null;
    }
  }

  /** 查询当前活跃活动 */
  getCurrentActivity(): AgentActivityType | null {
    return this.currentActivity;
  }

  /** 是否被占用 */
  isLocked(): boolean {
    return this.currentActivity !== null;
  }
}

export const agentActivityLock = new AgentActivityLockImpl();
```

---

## 五、GUI 设计 — 心跳面板

### 5.1 设计理念

心跳面板是整个心跳机制的"仪表盘"，需要同时满足**信息密度**和**视觉吸引力**。设计灵感来自生命体征监护仪，让用户直观感受到 Agent 的"生命力"。

### 5.2 整体布局

```
┌─────────────────────────────────────────────────────────────┐
│  ♥ Agent 心跳                         [🏠驻守/🌙外出] [▶/⏸] │
├─────────────────────────────────────────────────────────────┤
│                                                             │
│  ┌─────────────────────────────────────────────────────┐   │
│  │              心跳波形 (Heartbeat Waveform)            │   │
│  │  ──────╱╲──────╱╲──────╱╲──────╱╲──────             │   │
│  │       ↑          ↑          ↑          ↑             │   │
│  │    14:30      14:35      14:40      14:45            │   │
│  │  ● 当前: 思考中...  🏠驻守模式                        │   │
│  └─────────────────────────────────────────────────────┘   │
│                                                             │
│  ┌──────────────────┐  ┌──────────────────────────────┐   │
│  │   状态卡片        │  │   最近心跳摘要                 │   │
│  │                  │  │                              │   │
│  │  ♥ 72 BPM       │  │  14:45 日常巡检 ✅             │   │
│  │  阶段: 思考      │  │  → 检查邮件并通知用户          │   │
│  │  今日: 4/10 次   │  │  14:40 日常巡检 ⏭️             │   │
│  │  规则: 日常巡检   │  │  → 无待处理事项，跳过          │   │
│  │  模式: 🏠驻守    │  │  14:35 日常巡检 ✅             │   │
│  │  模型: 4o-mini   │  │  → 标记过期待办                 │   │
│  └──────────────────┘  └──────────────────────────────┘   │
│                                                             │
│  ┌─────────────────────────────────────────────────────┐   │
│  │   实时思考流 (Live Thought Stream)                    │   │
│  │                                                     │   │
│  │  14:45:03 [思考] 检查待办和邮件状态...                │   │
│  │  14:45:05 [工具] 调用 todo_list → 3 项待办           │   │
│  │  14:45:08 [工具] 调用 communication_check_emails     │   │
│  │  14:45:12 [结果] 邮件1: 项目进度更新 / 邮件2: ...    │   │
│  │  14:45:15 [反思] 上次已提醒喝水，本次跳过            │   │
│  │  ──────────────────────────────────────              │   │
│  │  14:40:01 [思考] 先查询当前待办和备忘...              │   │
│  │  14:40:02 [工具] 调用 todo_list → 0 项到期           │   │
│  │  14:40:03 [结果] 当前无需行动，进入休眠              │   │
│  │  ...                                                │   │
│  └─────────────────────────────────────────────────────┘   │
│                                                             │
│  ┌─────────────────────────────────────────────────────┐   │
│  │   心跳规则 (Rules)                          [+ 新增]  │   │
│  │                                                     │   │
│  │  🟢 日常巡检  🏠驻守 | 每5分钟 | 巡检  | 今日 4 次   │   │
│  │  🟢 自我成长  🏠驻守 | 每30分 | 成长  | 今日 2 次   │   │
│  │  ⚪ 记忆维护  🌙外出 | 每小时  | 维护  | 已禁用      │   │
│  └─────────────────────────────────────────────────────┘   │
│                                                             │
│  ┌─────────────────────────────────────────────────────┐   │
│  │   历史日志 (Logs)                          [归档全部]  │   │
│  │                                                     │   │
│  │  14:45  日常巡检  ✅ 检查邮件并通知用户    12s  1.2k  │   │
│  │  14:40  日常巡检  ⏭️ 无待处理事项，跳过     3s   0.3k  │   │
│  │  14:35  日常巡检  ✅ 标记过期待办           8s   0.8k  │   │
│  │  ...                                     [加载更多]   │   │
│  └─────────────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────────────┘
```

**新增 GUI 元素说明**：

| 元素 | 位置 | 说明 |
|------|------|------|
| 🏠驻守/🌙外出 切换 | 顶部工具栏 | 全局切换当前执行模式，影响所有规则 |
| 模式标识 | 状态卡片 | 显示当前规则的执行模式 |
| 模型标识 | 状态卡片 | 显示当前规则使用的模型 |
| [反思] 标签 | 实时思考流 | 心智单元的反思输出用特殊标签高亮 |
| 规则模式图标 | 规则列表 | 每条规则显示其执行模式图标 |

### 5.3 核心视觉元素

#### 5.3.1 心跳波形（Heartbeat Waveform）

这是整个面板的视觉焦点，灵感来自心电图/生命体征监护仪：

- **休眠状态**：平缓的基线，微弱脉动（表示 Agent 存活但休眠）
- **思考阶段**：中等振幅波形（表示 Agent 正在处理信息，可能调用工具感知环境）
- **行动阶段**：大幅脉冲（表示 Agent 正在执行操作）
- **空闲跳过**：虚线表示（表示心跳被跳过）

实现方式：基于 Canvas 或 SVG 的实时波形绘制，数据来自 IPC 推送的心跳状态变化。

```typescript
// src/tools/heartbeat/HeartbeatWaveform.vue (伪代码)

// 波形数据点
interface WavePoint {
  timestamp: number;
  phase: HeartbeatPhase;
  amplitude: number;  // 0-1，根据阶段映射
}

// 阶段到振幅的映射
const phaseAmplitudeMap: Record<HeartbeatPhase, number> = {
  sleeping: 0.05,
  thinking: 0.6,
  acting: 0.9,
  resting: 0.15,
};
```

#### 5.3.2 状态卡片

以"生命体征"风格展示 Agent 当前状态：

| 指标 | 显示 | 说明 |
|------|------|------|
| BPM | 数字 + 脉动动画 | 每分钟心跳次数（由规则间隔换算） |
| 阶段 | 文字 + 颜色 | sleeping=灰 / thinking=黄 / acting=绿 |
| 今日触发 | 数字/上限 | 如 "4/10" |
| 活跃规则 | 规则名 | 当前正在执行的心跳规则 |

#### 5.3.3 实时思考流

类似终端的实时滚动日志，展示 Agent 心跳过程中的每一步：

- 每行带时间戳和阶段标签
- 不同阶段用不同颜色区分
- 工具调用展示工具名和参数摘要
- 执行结果折叠显示（点击展开详情）
- 自动滚动到底部，可手动上滑查看历史

### 5.4 规则编辑器

用户可创建和编辑心跳规则：

```
┌─────────────────────────────────────────────────────────┐
│  编辑心跳规则                                    [×]     │
├─────────────────────────────────────────────────────────┤
│                                                         │
│  ── 范式模板 ──                                         │
│  [日常巡检 ▼]  ← 从模板初始化，之后可自由编辑            │
│                                                         │
│  规则名称: [日常巡检          ]                          │
│  描述:   [定时检查待办、邮件、备忘等事项 ]                │
│                                                         │
│  ── 执行模式 ──                                         │
│  ○ 🏠驻守模式  用户在线，支持面板交互确认                 │
│  ● 🌙外出模式  用户不在，Agent 自主执行                  │
│                                                         │
│  ── 周期性触发 ──                                       │
│  间隔: [5] 分钟  (最小1分钟，推荐5-30分钟)               │
│                                                         │
│  ── 安静时段 ──                                         │
│  从 [23:00] 到 [07:00]  ☑ 启用                         │
│                                                         │
│  ── 限制 ──                                             │
│  每日最大触发次数: [10]                                  │
│                                                         │
│  ── 模型配置 ──                                         │
│  ☑ 使用独立模型配置                                     │
│  服务商: [默认 ▼]  模型: [gpt-4o-mini ▼]                │
│  温度: [0.5]  最大Token: [1500]                         │
│                                                         │
│  ── 心智单元 ──                                         │
│  ☑ 启用心智模型                                         │
│  迭代间隔: [10] 次心跳触发一次迭代 (3-100)               │
│  画像容量: [5] 条/维度 (3-10)                           │
│  ☑ 迭代后通知用户                                       │
│                                                         │
│  ── 行动列表 ──                                         │
│  1. [思考▼] 检查所有待办和备忘的到期情况                 │
│  2. [通知▼] 如有到期事项，通知用户                       │
│  3. [执行▼] 将过期待办标记为已完成（需确认）             │
│                                              [+ 添加]   │
│                                                         │
│  💡 提示：Agent 会通过工具自主查询环境信息，              │
│     你只需描述"要做什么"，不需要指定"查什么"             │
│  💡 心智模型让 Agent 基于历史行动构建自我画像和行为准则，  │
│     每 N 次心跳迭代一次，带着"经验"行动而非从零开始       │
│                                                         │
│                          [取消]  [保存]                  │
└─────────────────────────────────────────────────────────┘
```

---

## 六、数据模型

### 6.1 数据库表设计

```sql
-- 心跳规则表
CREATE TABLE IF NOT EXISTS heartbeat_rules (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  template_id TEXT,                            -- 范式模板 ID
  trigger_config TEXT NOT NULL DEFAULT '{}',   -- JSON: HeartbeatTrigger
  actions TEXT NOT NULL DEFAULT '[]',          -- JSON: HeartbeatAction[]
  exec_mode TEXT NOT NULL DEFAULT 'stationed', -- stationed | away
  mental_unit TEXT NOT NULL DEFAULT '{}',      -- JSON: MentalUnit
  model_config TEXT,                           -- JSON: { providerId, model, temperature, maxTokens }
  enabled INTEGER DEFAULT 1,
  is_premium INTEGER DEFAULT 1,
  last_triggered_at TEXT,
  created_at TEXT,
  updated_at TEXT
);

-- 心跳日志表
CREATE TABLE IF NOT EXISTS heartbeat_logs (
  id TEXT PRIMARY KEY,
  rule_id TEXT NOT NULL,
  rule_name TEXT NOT NULL,
  phase TEXT,                                 -- 当前完成到的阶段
  thinking TEXT,                              -- Agent 思考/输出内容
  actions TEXT DEFAULT '[]',                  -- JSON: HeartbeatActionLog[]
  status TEXT NOT NULL DEFAULT 'pending',     -- success | skipped | failed | idle
  skip_reason TEXT,
  duration_ms INTEGER,
  model TEXT,
  exec_mode TEXT,                             -- 执行时的模式 (stationed | away)
  token_usage TEXT,                           -- JSON: { input, output }
  created_at TEXT,
  archived INTEGER DEFAULT 0
);

-- 心跳全局设置表
CREATE TABLE IF NOT EXISTS heartbeat_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
-- 初始数据:
-- INSERT INTO heartbeat_settings VALUES ('globally_enabled', '0');
-- INSERT INTO heartbeat_settings VALUES ('default_model', 'gpt-4o-mini');
-- INSERT INTO heartbeat_settings VALUES ('max_concurrent', '1');

-- 心智模型表（每个心跳规则一条记录，持久化自我画像与行为准则）
CREATE TABLE IF NOT EXISTS heartbeat_mental_models (
  rule_id TEXT PRIMARY KEY,                     -- 关联心跳规则 ID
  total_executions INTEGER DEFAULT 0,           -- 累计执行次数
  last_iteration_at TEXT,                       -- 上次迭代时间
  version INTEGER DEFAULT 0,                    -- 迭代版本号
  self_portrait TEXT NOT NULL DEFAULT '{}',     -- JSON: { strengths, weaknesses, userPreferences, behaviorPatterns }
  behavioral_guidelines TEXT NOT NULL DEFAULT '{}', -- JSON: { shouldDo, shouldNotDo, caveats }
  growth_log TEXT NOT NULL DEFAULT '[]',        -- JSON: [{ version, timestamp, summary }]
  updated_at TEXT
);
```

### 6.2 日志归档策略

防止日志无限膨胀，采用**三层归档**策略：

| 层级 | 保留策略 | 存储位置 | 说明 |
|------|---------|---------|------|
| **热数据** | 最近 7 天 | `heartbeat_logs` (archived=0) | 完整数据，面板实时展示 |
| **温数据** | 7-30 天 | `heartbeat_logs` (archived=1) | 保留摘要，感知和思考内容压缩 |
| **冷数据** | 30 天以上 | 自动删除 | 仅保留统计信息到 `heartbeat_settings` |

```typescript
// 归档逻辑（每次心跳后检查）

/** 执行日志归档 */
private async archiveLogs(): Promise<void> {
  const now = new Date();

  // 7天前：标记为归档，压缩内容
  const sevenDaysAgo = new Date(now.getTime() - 7 * 86400_000).toISOString();
  await dbRun(this.db,
    `UPDATE heartbeat_logs SET
      thinking = SUBSTR(thinking, 1, 200),
      actions = '[]',
      archived = 1
    WHERE archived = 0 AND created_at < ?`,
    [sevenDaysAgo]
  );

  // 30天前：删除
  const thirtyDaysAgo = new Date(now.getTime() - 30 * 86400_000).toISOString();
  await dbRun(this.db,
    `DELETE FROM heartbeat_logs WHERE created_at < ?`,
    [thirtyDaysAgo]
  );
}
```

---

## 七、IPC 通道设计

### 7.1 新增 IPC 通道

| 通道名 | 方向 | 说明 |
|--------|------|------|
| `heartbeat:get-rules` | R → M | 获取所有心跳规则 |
| `heartbeat:create-rule` | R → M | 创建心跳规则 |
| `heartbeat:update-rule` | R → M | 更新心跳规则 |
| `heartbeat:delete-rule` | R → M | 删除心跳规则 |
| `heartbeat:toggle-rule` | R → M | 启用/禁用规则 |
| `heartbeat:get-templates` | R → M | 获取范式模板列表 |
| `heartbeat:get-state` | R → M | 获取当前心跳状态 |
| `heartbeat:set-global-enabled` | R → M | 全局启用/禁用心跳 |
| `heartbeat:set-exec-mode` | R → M | 切换全局执行模式（驻守/外出） |
| `heartbeat:get-logs` | R → M | 获取心跳日志（分页） |
| `heartbeat:archive-logs` | R → M | 手动触发日志归档 |
| `heartbeat:trigger-manual` | R → M | 手动触发一次心跳 |
| `heartbeat:state-update` | M → R | 心跳状态变更推送 |
| `heartbeat:agent-step` | M → R | Agent 执行步骤推送 |
| `heartbeat:wave-point` | M → R | 波形数据点推送 |
| `heartbeat:hitl-request` | M → R | 驻守模式 HITL 请求推送 |
| `heartbeat:hitl-response` | R → M | 用户 HITL 响应 |
| `heartbeat:get-mental-model` | R → M | 获取规则的心智模型 |
| `heartbeat:reset-mental-model` | R → M | 重置心智模型（清空自我画像和行为准则） |
| `heartbeat:mental-iteration` | M → R | 心智迭代完成通知（含变更摘要） |

### 7.2 Preload 桥接

```typescript
// electron/preload.ts 新增

heartbeat: {
  getRules: () => ipcRenderer.invoke('heartbeat:get-rules'),
  createRule: (args: any) => ipcRenderer.invoke('heartbeat:create-rule', args),
  updateRule: (args: any) => ipcRenderer.invoke('heartbeat:update-rule', args),
  deleteRule: (id: string) => ipcRenderer.invoke('heartbeat:delete-rule', { id }),
  toggleRule: (id: string, enabled: boolean) => ipcRenderer.invoke('heartbeat:toggle-rule', { id, enabled }),
  getTemplates: () => ipcRenderer.invoke('heartbeat:get-templates'),
  getState: () => ipcRenderer.invoke('heartbeat:get-state'),
  setGlobalEnabled: (enabled: boolean) => ipcRenderer.invoke('heartbeat:set-global-enabled', { enabled }),
  setExecMode: (mode: string) => ipcRenderer.invoke('heartbeat:set-exec-mode', { mode }),
  getLogs: (filters?: { rule_id?: string; status?: string; page?: number; page_size?: number }) =>
    ipcRenderer.invoke('heartbeat:get-logs', filters),
  archiveLogs: () => ipcRenderer.invoke('heartbeat:archive-logs'),
  triggerManual: (ruleId: string) => ipcRenderer.invoke('heartbeat:trigger-manual', { ruleId }),
  respondHITL: (requestId: string, response: { approved: boolean; feedback?: string }) =>
    ipcRenderer.invoke(`heartbeat:hitl-response:${requestId}`, response),
  getMentalModel: (ruleId: string) => ipcRenderer.invoke('heartbeat:get-mental-model', { ruleId }),
  resetMentalModel: (ruleId: string) => ipcRenderer.invoke('heartbeat:reset-mental-model', { ruleId }),

  // 事件监听
  onStateUpdate: (callback: (data: HeartbeatState) => void) => {
    ipcRenderer.on('heartbeat:state-update', (_event, data) => callback(data));
  },
  onAgentStep: (callback: (data: any) => void) => {
    ipcRenderer.on('heartbeat:agent-step', (_event, data) => callback(data));
  },
  onWavePoint: (callback: (data: any) => void) => {
    ipcRenderer.on('heartbeat:wave-point', (_event, data) => callback(data));
  },
  onHITLRequest: (callback: (data: { requestId: string; toolName: string; args: any }) => void) => {
    ipcRenderer.on('heartbeat:hitl-request', (_event, data) => callback(data));
  },
  onMentalIteration: (callback: (data: { ruleId: string; version: number; summary: string }) => void) => {
    ipcRenderer.on('heartbeat:mental-iteration', (_event, data) => callback(data));
  },
  removeListeners: () => {
    ipcRenderer.removeAllListeners('heartbeat:state-update');
    ipcRenderer.removeAllListeners('heartbeat:agent-step');
    ipcRenderer.removeAllListeners('heartbeat:wave-point');
    ipcRenderer.removeAllListeners('heartbeat:hitl-request');
    ipcRenderer.removeAllListeners('heartbeat:mental-iteration');
  },
},
```

---

## 八、预置心跳规则

系统预置以下心跳规则（基于范式模板），用户可编辑或禁用：

### 8.1 日常巡检（默认启用，patrol 模板）

```json
{
  "name": "日常巡检",
  "description": "定期检查待办、备忘、邮件等事项，如有需要通知用户",
  "templateId": "tmpl-patrol",
  "trigger": {
    "interval": 300000,
    "quietHours": { "start": "23:00", "end": "07:00" },
    "maxDailyTriggers": 20
  },
  "actions": [
    { "type": "think", "instruction": "检查所有待办和备忘的到期情况，以及是否有未读邮件", "priority": "normal" },
    { "type": "notify", "instruction": "如果有到期事项或重要邮件，通知用户", "priority": "high" }
  ],
  "execMode": "away",
  "mentalUnit": { "enabled": true, "iterationInterval": 10, "portraitCapacity": 5, "notifyOnIteration": true },
  "modelConfig": { "model": "gpt-4o-mini", "temperature": 0.5, "maxTokens": 1500 }
}
```

### 8.2 自我成长（默认禁用，growth 模板）

```json
{
  "name": "自我成长",
  "description": "Agent 回顾近期执行结果，反思行为模式，规划改进方向",
  "templateId": "tmpl-growth",
  "trigger": {
    "interval": 1800000,
    "quietHours": { "start": "23:00", "end": "07:00" },
    "maxDailyTriggers": 5
  },
  "actions": [
    { "type": "reflect", "instruction": "回顾最近执行的心跳结果，分析哪些行动有效、哪些无效或重复", "priority": "normal" },
    { "type": "think", "instruction": "基于反思结果，思考如何优化行为策略，避免重复无效操作", "priority": "normal" },
    { "type": "notify", "instruction": "将反思结论和改进建议告知用户，征询是否采纳", "priority": "high", "requireConfirmation": true }
  ],
  "execMode": "stationed",
  "mentalUnit": { "enabled": true, "iterationInterval": 5, "portraitCapacity": 7, "notifyOnIteration": true },
  "modelConfig": { "model": "gpt-4o-mini", "temperature": 0.6, "maxTokens": 2000 }
}
```

### 8.3 主动建议（默认禁用，proactive 模板）

```json
{
  "name": "主动建议",
  "description": "Agent 分析当前状态，主动向用户提出下一步行动建议",
  "templateId": "tmpl-proactive",
  "trigger": {
    "interval": 600000,
    "quietHours": { "start": "22:00", "end": "08:00" },
    "maxDailyTriggers": 10
  },
  "actions": [
    { "type": "think", "instruction": "查询当前待办、日程、邮件等状态，分析用户当前最需要关注的事项", "priority": "normal" },
    { "type": "notify", "instruction": "基于分析结果，向用户提出1-3条具体的下一步行动建议，等待用户确认", "priority": "high", "requireConfirmation": true }
  ],
  "execMode": "stationed",
  "mentalUnit": { "enabled": true, "iterationInterval": 8, "portraitCapacity": 5, "notifyOnIteration": false },
  "modelConfig": { "model": "gpt-4o-mini", "temperature": 0.7, "maxTokens": 1500 }
}
```

### 8.4 记忆维护（默认禁用，maintenance 模板）

```json
{
  "name": "记忆维护",
  "description": "定期对记忆进行反思和归档维护",
  "templateId": "tmpl-maintenance",
  "trigger": {
    "interval": 3600000,
    "quietHours": { "start": "23:00", "end": "07:00" },
    "maxDailyTriggers": 5
  },
  "actions": [
    { "type": "reflect", "instruction": "对活跃记忆进行反思，检查是否有需要归档或更新的记忆", "priority": "low" },
    { "type": "execute", "instruction": "执行必要的记忆归档操作", "priority": "low" }
  ],
  "execMode": "away",
  "mentalUnit": { "enabled": false, "iterationInterval": 10, "portraitCapacity": 5, "notifyOnIteration": false },
  "modelConfig": { "model": "gpt-4o-mini", "temperature": 0.3, "maxTokens": 1000 }
}
```

---

## 九、冲突检测与并发控制

### 9.1 核心原则

**用户交互永远优先**。心跳是"后台自主行为"，不应干扰用户的任何主动操作。

### 9.2 冲突场景与处理策略

| # | 冲突场景 | 检测方式 | 处理策略 |
|---|---------|---------|---------|
| 1 | 心跳 vs 用户对话 | `agentActivityLock.isLocked()` | 心跳跳过，日志记录原因 |
| 2 | 心跳 vs 定时任务 | `agentActivityLock.getCurrentActivity() === 'scheduler'` | 心跳跳过 |
| 3 | 心跳 vs 心跳 | `executing` 标志 | 同一时刻仅允许一个心跳 |
| 4 | 心跳 vs HITL 等待 | `pendingHITLResolvers.size > 0` | 心跳跳过 |
| 5 | 心跳需要 HITL | 工具声明 `x-hitl` | 自动拒绝，返回替代方案 |
| 6 | 心跳写入 vs 用户同时操作同一数据 | 数据库行级锁 / 乐观锁 | 心跳写入前检查数据版本 |

### 9.3 AgentActivityLock 集成

在现有 `llm.ts` 的 `runAgentLoop` 和 `scheduler-service.ts` 的 `executeTask` 中集成活动锁：

```typescript
// llm.ts — 对话模式入口
async chatStream(...) {
  agentActivityLock.tryAcquire('conversation');
  try {
    await this.runAgentLoop(...);
  } finally {
    agentActivityLock.release('conversation');
  }
}

// scheduler-service.ts — 定时任务执行
async function executeTask(db, task) {
  if (!agentActivityLock.tryAcquire('scheduler')) {
    // 无法获取锁，延迟执行
    await dbRun(db, `UPDATE scheduled_tasks SET next_run_at = ? WHERE id = ?`,
      [new Date(Date.now() + 60000).toISOString(), task.id]);
    return;
  }
  try {
    // ... 执行任务
  } finally {
    agentActivityLock.release('scheduler');
  }
}

// heartbeat-service.ts — 心跳执行
private async executeHeartbeat(rule) {
  if (!agentActivityLock.tryAcquire('heartbeat')) {
    this.logSkipped(rule, 'Agent 正忙（对话/定时任务执行中）');
    return;
  }
  try {
    // ... 执行心跳
  } finally {
    agentActivityLock.release('heartbeat');
  }
}
```

### 9.4 数据一致性保护

心跳执行的工具调用可能修改数据库（如标记待办完成），需确保不与用户操作冲突：

- **乐观锁**：心跳写入前检查 `updated_at` 是否变化
- **操作幂等**：心跳执行的操作应设计为幂等（重复执行不会产生副作用）
- **通知优先**：心跳默认只"通知"用户，不直接执行修改操作，除非规则明确声明

---
## 十、Token 消耗与成本控制

### 10.1 成本控制策略

心跳模式是持续性运行，必须控制 Token 消耗：

| 策略 | 说明 |
|------|------|
| **轻量模型** | 心跳默认使用 `deepseek-v4-flash` 等低成本模型 |
| **Token 预算** | 每次心跳 `max_tokens` 限制 1500 |
| **迭代限制** | 心跳模式最多 8 次迭代（vs 对话 25 次） |
| **温度降低** | `temperature=0.5`，减少随机性，提高效率 |
| **每日上限** | 通过 `maxDailyTriggers` 控制触发次数 |

### 10.2 Token 消耗估算

| 场景 | 单次 Token | 每日触发 | 日消耗 |
|------|-----------|---------|--------|
| 日常巡检（有事项） | ~2k | 10 次 | ~20k |
| 日常巡检（无事项） | ~0.5k | 10 次 | ~5k |
| 自我成长（含心智迭代） | ~4k | 2 次 | ~8k |
| 主动建议 | ~2.5k | 5 次 | ~12.5k |
| 记忆维护 | ~3k | 2 次 | ~6k |
| **合计（全启用）** | | | **~51.5k/天** |

按 `gpt-4o-mini` 价格（$0.15/1M input, $0.6/1M output），日均成本约 **$0.02**。

> 注：
> - 心跳模式下 Agent 需要通过工具调用感知环境，单次 Token 消耗比硬编码感知略高，
>   但换来了灵活性和可扩展性——新增工具无需修改感知收集器。
> - 心智迭代每N次心跳触发一次，会额外消耗约2-3k Token（读取日志 + LLM 生成新版本），
>   但频率低（如每10次一次），平摊到每日成本极低。
> - 用户可通过规则级 `modelConfig` 为高消耗规则指定更便宜的模型来控制成本。

---

## 十一、前端组件设计

### 11.1 文件结构

```
src/tools/heartbeat/
├── index.ts                    # ToolDefinition 注册
├── types.ts                    # 类型定义
├── HeartbeatStore.ts           # Pinia Store
├── HeartbeatPanel.vue          # 主面板组件
├── HeartbeatWaveform.vue       # 心跳波形组件
├── HeartbeatRuleEditor.vue     # 规则编辑器
├── HeartbeatLogList.vue        # 日志列表
└── HeartbeatThoughtStream.vue  # 实时思考流
```

### 11.2 HeartbeatStore

```typescript
// src/tools/heartbeat/HeartbeatStore.ts

import { defineStore } from 'pinia';

export const useHeartbeatStore = defineStore('heartbeat', {
  state: () => ({
    /** 心跳规则列表 */
    rules: [] as HeartbeatRule[],
    /** 范式模板列表 */
    templates: [] as HeartbeatTemplate[],
    /** 当前心跳状态 */
    state: {
      phase: 'sleeping' as HeartbeatPhase,
      activeRuleId: null as string | null,
      lastHeartbeatAt: null as string | null,
      nextHeartbeatAt: null as string | null,
      todayTriggerCount: 0,
      globallyEnabled: false,
      globalExecMode: 'stationed' as HeartbeatExecMode,
    } as HeartbeatState,
    /** 心跳日志 */
    logs: [] as HeartbeatLog[],
    /** 实时思考流 */
    thoughtStream: [] as ThoughtStreamEntry[],
    /** 波形数据点 */
    wavePoints: [] as WavePoint[],
    /** 当前 HITL 请求（驻守模式） */
    pendingHITL: null as { requestId: string; toolName: string; args: any } | null,
    /** 心智模型映射（ruleId → MentalModel） */
    mentalModels: {} as Record<string, MentalModel>,
  }),

  actions: {
    /** 加载规则 */
    async loadRules() {
      this.rules = await window.electron.heartbeat.getRules();
    },

    /** 加载模板 */
    async loadTemplates() {
      this.templates = await window.electron.heartbeat.getTemplates();
    },

    /** 加载状态 */
    async loadState() {
      this.state = await window.electron.heartbeat.getState();
    },

    /** 加载日志 */
    async loadLogs(page = 1) {
      const result = await window.electron.heartbeat.getLogs({ page, page_size: 20 });
      this.logs = result;
    },

    /** 切换全局启用 */
    async setGlobalEnabled(enabled: boolean) {
      await window.electron.heartbeat.setGlobalEnabled(enabled);
      this.state.globallyEnabled = enabled;
    },

    /** 切换全局执行模式 */
    async setExecMode(mode: HeartbeatExecMode) {
      await window.electron.heartbeat.setExecMode(mode);
      this.state.globalExecMode = mode;
    },

    /** 手动触发心跳 */
    async triggerManual(ruleId: string) {
      await window.electron.heartbeat.triggerManual(ruleId);
    },

    /** 响应 HITL 请求 */
    async respondHITL(requestId: string, approved: boolean, feedback?: string) {
      await window.electron.heartbeat.respondHITL(requestId, { approved, feedback });
      this.pendingHITL = null;
    },

    /** 加载心智模型 */
    async loadMentalModel(ruleId: string) {
      const model = await window.electron.heartbeat.getMentalModel(ruleId);
      if (model) this.mentalModels[ruleId] = model;
    },

    /** 重置心智模型 */
    async resetMentalModel(ruleId: string) {
      await window.electron.heartbeat.resetMentalModel(ruleId);
      delete this.mentalModels[ruleId];
    },

    /** 注册 IPC 事件监听 */
    registerListeners() {
      window.electron.heartbeat.onStateUpdate((data) => {
        this.state = { ...this.state, ...data };
      });

      window.electron.heartbeat.onAgentStep((data) => {
        this.thoughtStream.push({
          timestamp: Date.now(),
          phase: data.phase,
          content: data.content,
          tool: data.tool,
        });
        // 限制思考流长度
        if (this.thoughtStream.length > 100) {
          this.thoughtStream = this.thoughtStream.slice(-50);
        }
      });

      window.electron.heartbeat.onWavePoint((data) => {
        this.wavePoints.push(data);
        // 保留最近 120 个点（约 2 分钟的波形）
        if (this.wavePoints.length > 120) {
          this.wavePoints = this.wavePoints.slice(-120);
        }
      });

      window.electron.heartbeat.onHITLRequest((data) => {
        this.pendingHITL = data;
      });

      window.electron.heartbeat.onMentalIteration((data) => {
        // 心智迭代完成后刷新模型
        this.loadMentalModel(data.ruleId);
      });
    },
  },
});
```

---

## 十二、Agent 工具注册

心跳模块向 Agent 注册两个函数工具：

### 12.1 heartbeat_status

```typescript
const heartbeatStatusDef: AgentFunctionDef = {
  type: 'function',
  function: {
    name: 'heartbeat_status',
    description: '查询 Agent 心跳系统的当前状态，包括是否启用、当前阶段、最近心跳时间等',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
};
```

### 12.2 heartbeat_trigger

```typescript
const heartbeatTriggerDef: AgentFunctionDef = {
  type: 'function',
  function: {
    name: 'heartbeat_trigger',
    description: '手动触发一次指定规则的心跳，用于紧急场景或测试',
    parameters: {
      type: 'object',
      properties: {
        rule_id: {
          type: 'string',
          description: '要触发的心跳规则 ID',
        },
      },
      required: ['rule_id'],
    },
  },
};
```

---

## 十三、改造影响评估

### 13.1 需修改的现有文件

| 文件 | 改动范围 | 改动说明 |
|------|---------|---------|
| `electron/llm.ts` | 小 | 对话入口集成 `agentActivityLock.tryAcquire/release` |
| `electron/extension-tools/scheduler-service.ts` | 小 | 任务执行入口集成 `agentActivityLock` |
| `electron/preload.ts` | 中 | 新增 `heartbeat` IPC 通道 |
| `electron/main.ts` | 小 | 新增 `initHeartbeatService` 调用 |
| `electron/db.ts` | 小 | schema 追加心跳相关表 |
| `src/toolbox/register.ts` | 小 | 注册 heartbeat 工具 |
| `src/components/Sidebar.vue` | 小 | 心跳工具侧边栏入口 |

### 13.2 新增文件

| 文件 | 说明 |
|------|------|
| `electron/agent-lock.ts` | Agent 活动锁（全局并发控制） |
| `electron/extension-tools/heartbeat-service.ts` | 心跳引擎 + IPC |
| `src/tools/heartbeat/types.ts` | 类型定义 |
| `src/tools/heartbeat/index.ts` | ToolDefinition 注册 |
| `src/tools/heartbeat/HeartbeatStore.ts` | Pinia Store |
| `src/tools/heartbeat/HeartbeatPanel.vue` | 主面板 |
| `src/tools/heartbeat/HeartbeatWaveform.vue` | 波形组件 |
| `src/tools/heartbeat/HeartbeatRuleEditor.vue` | 规则编辑器 |
| `src/tools/heartbeat/HeartbeatLogList.vue` | 日志列表 |
| `src/tools/heartbeat/HeartbeatThoughtStream.vue` | 实时思考流 |

---

## 十四、风险与注意事项

### 14.1 资源消耗

心跳是持续性运行机制，需关注：

- **API 调用成本**：通过轻量模型 + 每日上限控制
- **CPU/内存**：心跳引擎本身极轻量，Agent 执行期间短暂占用
- **数据库 I/O**：日志写入，每次心跳约 2-3 次 DB 操作

### 14.2 隐私与安全

- 心跳在用户不知情时执行 Agent，需确保：
  - 心跳操作**默认只读**（感知 + 通知），写操作需规则明确声明
  - 心跳日志完整记录所有操作，可审计
  - 用户可随时全局关闭心跳
  - 安静时段默认启用，避免深夜打扰

### 14.3 用户体验

- 心跳通知不应过于频繁，避免"通知疲劳"
- 心跳面板应支持"最小化"模式，仅显示波形和状态
- 心跳执行结果应可通过对话窗口查询（"刚才心跳检查了什么？"）

### 14.4 与对话窗口的交互

心跳执行的结果**不应自动插入对话窗口**，原因：

1. 对话窗口是用户主动交互的空间
2. 心跳日志已有独立的面板展示
3. 用户可通过对话询问心跳结果（Agent 可调用 `heartbeat_status` 查询）

但如果心跳发现**紧急事项**（如重要邮件、即将到期的关键待办），可通过 `NotificationService` 发送系统通知。

### 14.5 心跳与定时任务的边界

| 维度 | 定时任务 | 心跳 |
|------|---------|------|
| 触发方式 | 精确时间点 | 周期性间隔 |
| 任务内容 | 用户明确指令 | 规则驱动的自主行为 |
| 执行模式 | 独立 Agent Loop | Agent Loop Once (静默) |
| 可观察性 | 事后日志 | 实时面板 + 日志 |
| 适合场景 | "每天9点总结昨天笔记" | "每5分钟检查是否有需要关注的事项" |

**建议**：用户明确的、时间精确的任务用定时任务；Agent 自主的、环境驱动的行为用心跳。

### 14.6 首次启动体验

心跳默认**全局禁用**，用户需主动启用。首次启用时：

1. 展示心跳机制简介
2. 预置"日常巡检"规则（默认启用）
3. 其他规则默认禁用，用户按需开启
4. 提示成本估算（日均 Token 消耗）

---

## 十五、实施路线

### Phase 1: 核心引擎（MVP）

1. `agent-lock.ts` — 全局并发控制
2. `heartbeat-service.ts` — 心跳引擎核心（周期性触发 + Agent Loop Once）
3. `heartbeat_rules` + `heartbeat_logs` 数据库表
4. IPC 通道 + Preload 桥接
5. 预置"日常巡检"规则

### Phase 2: GUI 面板

1. `HeartbeatPanel.vue` — 主面板
2. `HeartbeatWaveform.vue` — 波形可视化
3. `HeartbeatThoughtStream.vue` — 实时思考流
4. `HeartbeatStore.ts` — 状态管理

### Phase 3: 规则编辑 + 日志归档

1. `HeartbeatRuleEditor.vue` — 规则编辑器
2. 日志归档策略实现
3. `HeartbeatLogList.vue` — 日志列表

### Phase 4: 高级功能

1. 手动触发心跳
2. Token 消耗统计面板
3. 心跳与对话窗口联动查询

---

## 十六、总结

心跳机制让 Agent 从"被动响应"进化为"主动感知"，核心价值：

1. **自主性**：Agent 可在用户不干预时自主运行，通过工具感知环境并执行行动
2. **可观察**：通过心跳面板实时观察 Agent 的思考、工具调用、执行过程
3. **可控制**：规则可编辑、全局可开关、并发有守卫、成本有上限
4. **可收敛**：日志归档策略确保信息不会无限膨胀
5. **低侵入**：作为工具箱扩展注册，遵循现有架构，不破坏已有模块
6. **零硬编码**：Agent 通过工具调用自主感知环境，新增工具无需修改感知逻辑
7. **可成长**：心智单元让 Agent 反思历史、规划改进，从"做任务"进化为"自我进化"
8. **可交互**：驻守模式支持面板 HITL，外出模式自主执行，适应不同使用场景

心跳不是让 Agent "无节制地跑"，而是让它在**可控、可观察、可审计**的前提下，具备周期性自主运行的能力——真正"活起来"。
