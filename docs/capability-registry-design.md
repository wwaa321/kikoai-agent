# 能力注册中心（Capability Registry）设计方案

> 版本: v2.0
> 日期: 2026-06-11
> 设计原则: 能力中心即工具 · 渐进式发现执行 · 低侵入融合

---

## 一、设计背景与目标

### 1.1 现状分析

当前 KikoAI Plus 的扩展工具体系（Toolbox）已具备以下能力：

| 模块 | 位置 | 职责 |
|------|------|------|
| `ToolDefinition` | `src/toolbox/types.ts` | 工具元数据定义（名称、分类、Agent 函数、侧边栏入口等） |
| `ToolboxStore` | `src/toolbox/ToolboxStore.ts` | 工具注册、启用/禁用状态管理、Agent 函数同步 |
| `DynamicAgentToolRegistry` | `electron/toolbox-service.ts` | 主进程侧动态工具注册表，按启用状态过滤可用工具 |
| `agent-definitions.ts` | `electron/extension-tools/` | 扩展工具的 Agent 执行器（主进程侧） |
| `src/tools/*/index.ts` | `src/tools/` | 渲染进程侧工具定义（含 agentHandlers） |

**核心痛点**：所有扩展工具都是**代码内置**的。新增一个能力（如天气查询、翻译）需要编写代码、注册工具、重新构建应用。

### 1.2 设计目标

构建**能力注册中心（Capability Center）**，作为 Toolbox 下的一个扩展工具，实现：

| # | 目标 | 说明 |
|---|------|------|
| 1 | 配置驱动注册 | 能力通过 Manifest 配置注册，无需编写代码 |
| 2 | 渐进式发现与执行 | Agent 通过 `capability_discover` + `capability_execute` 两个函数按需发现和执行能力，避免上下文爆炸 |
| 3 | 多种执行方式 | 支持 HTTP API、JavaScript Script 两种 Executor |
| 4 | 能力包导入导出 | 支持将能力打包为 `.kiko-capability` 文件导入导出 |
| 5 | 生命周期管理 | 创建、编辑、启用、禁用、删除、导入、导出 |
| 6 | 融入现有架构 | 作为 Toolbox 的一个标准扩展工具注册，复用现有机制 |

---

## 二、核心概念

### 2.1 能力中心 = Toolbox 的扩展工具

能力注册中心（Capability Center）是 Toolbox 下的一个扩展工具，与 memo、pomodoro、todolist 等内置工具同级：

```
┌─────────────────────────────────────────────────┐
│                  Toolbox                         │
│                                                  │
│  ┌──────────┐ ┌──────────┐ ┌──────────┐        │
│  │  memo    │ │ pomodoro │ │ todolist │  ...    │
│  └──────────┘ └──────────┘ └──────────┘        │
│                                                  │
│  ┌──────────────────────────────────────────┐   │
│  │  capability-center（能力中心）             │   │
│  │                                           │   │
│  │  ┌─────────┐ ┌──────────┐ ┌───────────┐ │   │
│  │  │ weather │ │translate │ │text-process│ │   │
│  │  │ (HTTP)  │ │ (HTTP)   │ │ (Script)  │ │   │
│  │  └─────────┘ └──────────┘ └───────────┘ │   │
│  └──────────────────────────────────────────┘   │
└─────────────────────────────────────────────────┘
```

**关键区别**：
- 内置工具（memo、pomodoro 等）= 代码级工具，每个工具注册自己的 Agent 函数
- 能力中心 = 一个扩展工具，注册 `capability_discover` 和 `capability_execute` 两个 Agent 函数
- 能力中心内部管理的能力 = 配置级能力，不直接暴露为 Agent 函数

### 2.2 渐进式发现与执行

Agent 不会看到所有能力的函数定义，而是通过能力中心的两个入口函数按需交互：

```
Agent 调用流程：

1. 用户："北京天气怎么样"
       │
       ▼
2. Agent 调用 capability_discover({ query: "天气查询" })
       │
       ▼
3. 返回匹配的能力信息：
   {
     "found": true,
     "capability": {
       "id": "weather",
       "name": "天气查询",
       "description": "获取指定城市天气信息",
       "inputSchema": { ... }
     }
   }
       │
       ▼
4. Agent 调用 capability_execute({ id: "weather", args: { city: "北京" } })
       │
       ▼
5. 返回执行结果：
   {
     "success": true,
     "data": { "temperature": 28, "condition": "晴" }
   }
       │
       ▼
6. Agent 继续推理，回复用户
```

**优势**：
- Agent 上下文中只有 2 个函数定义，而非 N 个能力 × M 个参数
- 能力数量增长不影响 Agent 的 token 消耗
- Agent 可以根据用户意图智能匹配能力，而非枚举所有能力

### 2.3 Manifest

每个能力拥有独立的 Manifest 配置，描述能力的元数据、输入/输出 Schema、执行方式、权限要求。

### 2.4 Executor

执行器负责实际执行能力调用。V1 支持两种：

| 类型 | 说明 | 执行位置 |
|------|------|---------|
| HTTP Executor | 调用外部 HTTP API | 主进程（Electron `net` 模块） |
| Script Executor | 执行 JavaScript 脚本 | 主进程（隔离 VM 沙箱） |

---

## 三、架构设计

### 3.1 整体架构图

```
┌──────────────────────────────────────────────────────────────────┐
│                        Vue Renderer                              │
│                                                                  │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │              ToolboxStore (Pinia)                        │   │
│  │  ┌─────────────┐  ┌──────────────┐                      │   │
│  │  │ ToolRegistry│  │ EnabledState │                      │   │
│  │  │ (所有工具)   │  │ (启用/禁用)   │                      │   │
│  │  └──────┬──────┘  └──────┬───────┘                      │   │
│  │         │                │                               │   │
│  │         └────────────────┘                               │   │
│  │                          ▼                               │   │
│  │              ┌─────────────────────┐                     │   │
│  │              │  agentFunctionDefs  │                     │   │
│  │              │  sidebarEntries     │                     │   │
│  │              └─────────────────────┘                     │   │
│  └──────────────────────────────────────────────────────────┘   │
│                          │                                       │
│           ┌──────────────┼──────────────┐                      │
│           ▼              ▼              ▼                        │
│  ┌──────────────┐ ┌───────────┐ ┌──────────────┐               │
│  │  Sidebar      │ │ Capability│ │  ChatWindow  │               │
│  │  (动态菜单)   │ │  Center   │ │  (Agent工具)  │               │
│  └──────────────┘ │  (UI页面)  │ └──────────────┘               │
│                    └───────────┘                                 │
└──────────────────────────────────────────────────┬───────────────┘
                                                   │ IPC
                                                   ▼
┌──────────────────────────────────────────────────────────────────┐
│                      Electron Main                               │
│                                                                  │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │              DynamicAgentToolRegistry                     │   │
│  │  ┌────────────────┐  ┌─────────────────────────────┐     │   │
│  │  │ 核心工具(常驻)   │  │ 扩展工具(按启用状态动态注册) │     │   │
│  │  │ - current_time │  │ - memo_create               │     │   │
│  │  │ - read_note    │  │ - todo_add / todo_list      │     │   │
│  │  │ - ...          │  │ - capability_discover ★     │     │   │
│  │  └────────────────┘  │ - capability_execute  ★     │     │   │
│  │                      └─────────────────────────────┘     │   │
│  └──────────────────────────────────────────────────────────┘   │
│                                                                  │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │              CapabilityRegistry (主进程侧)                │   │
│  │  ┌─────────────────┐  ┌────────────────────────────┐     │   │
│  │  │ CapabilityStore │  │ ExecutorFactory             │     │   │
│  │  │ (DB读写/查询)    │  │ - HttpExecutor              │     │   │
│  │  └─────────────────┘  │ - ScriptExecutor (VM沙箱)    │     │   │
│  │                       └────────────────────────────┘     │   │
│  └──────────────────────────────────────────────────────────┘   │
│                                                                  │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │  CapabilityIPC (能力管理通道)                             │   │
│  │  - capability:list / create / update / delete / toggle   │   │
│  │  - capability:import / export / test                     │   │
│  │  - capability:save-script / read-script                  │   │
│  └──────────────────────────────────────────────────────────┘   │
└──────────────────────────────────────────────────────────────────┘
```

### 3.2 数据流

```
用户在能力中心页面创建能力
       │
       ▼
  保存到 capabilities 表（SQLite）
       │
       ▼
  CapabilityRegistry 加载能力到内存
       │
       │  ← 注意：不会注册为独立 AgentTool
       │  ← 能力中心工具本身已注册 discover + execute
       │
       ▼
  Agent 调用 capability_discover → 返回匹配的能力信息
       │
       ▼
  Agent 调用 capability_execute → Executor 执行 → 返回结果
```

---

## 四、Agent 函数设计

### 4.1 capability_discover — 能力发现

Agent 通过此函数查找匹配用户意图的能力。

```typescript
{
  type: 'function',
  function: {
    name: 'capability_discover',
    description: `发现并查找可用的外部能力。当用户的请求可能需要调用外部服务（如天气查询、翻译、股票查询等）时，先调用此函数查找匹配的能力，获取能力的输入参数定义，再调用 capability_execute 执行。`,
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: '描述用户意图的关键词或短语，如"天气查询"、"翻译"、"股票"'
        },
        category: {
          type: 'string',
          enum: ['information', 'content', 'system', 'external'],
          description: '可选：按分类过滤能力'
        }
      },
      required: ['query']
    }
  }
}
```

**返回值示例**：

```json
{
  "found": true,
  "capabilities": [
    {
      "id": "weather",
      "name": "天气查询",
      "description": "获取指定城市的天气信息",
      "inputSchema": {
        "type": "object",
        "properties": {
          "city": { "type": "string", "description": "城市名称" }
        },
        "required": ["city"]
      },
      "outputSchema": {
        "type": "object",
        "properties": {
          "temperature": { "type": "number" },
          "condition": { "type": "string" }
        }
      }
    }
  ]
}
```

### 4.2 capability_execute — 能力执行

Agent 通过此函数执行已发现的能力。

```typescript
{
  type: 'function',
  function: {
    name: 'capability_execute',
    description: `执行已发现的外部能力。必须先通过 capability_discover 获取能力 ID 和参数定义，然后调用此函数执行。`,
    parameters: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: '能力 ID，由 capability_discover 返回'
        },
        args: {
          type: 'object',
          description: '能力输入参数，需符合该能力的 inputSchema 定义'
        }
      },
      required: ['id', 'args']
    }
  }
}
```

**返回值示例**：

```json
{
  "success": true,
  "data": {
    "temperature": 28,
    "condition": "晴",
    "humidity": 45
  }
}
```

**执行失败示例**：

```json
{
  "success": false,
  "error": "HTTP request failed: timeout after 10000ms"
}
```

### 4.3 Agent 调用示例对话

```
用户：北京天气怎么样

Agent 思考：用户想查天气，我先用 capability_discover 查找天气相关能力

→ capability_discover({ query: "天气查询" })

← { found: true, capabilities: [{ id: "weather", name: "天气查询", inputSchema: { ... } }] }

Agent 思考：找到了天气查询能力，需要 city 参数，用户说的是北京

→ capability_execute({ id: "weather", args: { city: "北京" } })

← { success: true, data: { temperature: 28, condition: "晴", humidity: 45 } }

Agent 回复：北京今天天气晴朗，气温28°C，湿度45%。
```

---

## 五、数据模型

### 5.1 Manifest 规范

```json
{
  "id": "weather",
  "version": "1.0.0",
  "name": "天气查询",
  "description": "获取指定城市的天气信息",
  "category": "information",
  "tags": ["weather", "forecast"],
  "enabled": true,
  "isPremium": false,
  "permissions": ["network"],

  "executor": {
    "type": "http",
    "config": {
      "url": "https://api.weather.com/v1/current",
      "method": "GET",
      "headers": {},
      "queryParams": {
        "city": "{{city}}",
        "lang": "zh"
      },
      "body": null,
      "auth": {
        "type": "bearer",
        "token": "{{API_KEY}}"
      },
      "timeout": 10000,
      "retries": 2
    }
  },

  "agentUsage": "当用户需要查询天气时调用本能力。输入城市名称后返回天气信息。",

  "inputSchema": {
    "type": "object",
    "properties": {
      "city": {
        "type": "string",
        "description": "城市名称"
      }
    },
    "required": ["city"]
  },

  "outputSchema": {
    "type": "object",
    "properties": {
      "temperature": {
        "type": "number",
        "description": "温度（摄氏度）"
      },
      "condition": {
        "type": "string",
        "description": "天气状况"
      },
      "humidity": {
        "type": "number",
        "description": "湿度百分比"
      }
    }
  },

  "examples": [
    {
      "user": "北京天气怎么样",
      "args": { "city": "北京" }
    },
    {
      "user": "上海今天下雨吗",
      "args": { "city": "上海" }
    }
  ]
}
```

> **注意**：与 v1 方案不同，Manifest 中不再包含 `sidebar` 字段。能力中心本身是侧边栏入口，注册的能力不会产生独立的侧边栏菜单项。

### 5.2 Script 类型 Manifest 示例

```json
{
  "id": "text-process",
  "version": "1.0.0",
  "name": "文本处理",
  "description": "对文本执行自定义处理脚本",
  "category": "content",
  "tags": ["text", "process"],
  "enabled": true,
  "isPremium": false,
  "permissions": [],

  "executor": {
    "type": "script",
    "config": {
      "entry": "index.js"
    }
  },

  "agentUsage": "当用户需要对文本进行格式转换、提取摘要等处理时调用本能力。",

  "inputSchema": {
    "type": "object",
    "properties": {
      "text": {
        "type": "string",
        "description": "待处理的文本内容"
      },
      "action": {
        "type": "string",
        "enum": ["uppercase", "lowercase", "count", "reverse"],
        "description": "处理动作"
      }
    },
    "required": ["text", "action"]
  },

  "outputSchema": {
    "type": "object",
    "properties": {
      "result": {
        "type": "string",
        "description": "处理结果"
      }
    }
  },

  "examples": [
    {
      "user": "把这段文字转成大写",
      "args": { "text": "hello world", "action": "uppercase" }
    }
  ]
}
```

### 5.3 数据库设计

新增 `capabilities` 表：

```sql
CREATE TABLE IF NOT EXISTS capabilities (
  id TEXT PRIMARY KEY,               -- 能力唯一标识，如 'weather'
  name TEXT NOT NULL,                 -- 显示名称
  description TEXT,                   -- 描述
  category TEXT DEFAULT 'other',      -- 分类: information | content | system | external | other
  tags TEXT DEFAULT '[]',             -- 标签列表 (JSON 数组)
  enabled INTEGER DEFAULT 1,          -- 是否启用
  is_premium INTEGER DEFAULT 0,       -- 是否高级功能
  executor_type TEXT NOT NULL,        -- 'http' | 'script'
  executor_config TEXT NOT NULL,      -- JSON: 执行器配置
  agent_usage TEXT,                   -- Agent 可见描述
  input_schema TEXT DEFAULT '{}',     -- JSON Schema
  output_schema TEXT DEFAULT '{}',    -- JSON Schema
  examples TEXT DEFAULT '[]',         -- JSON: 示例列表
  permissions TEXT DEFAULT '[]',      -- JSON: 权限列表
  version TEXT DEFAULT '1.0.0',       -- 版本号
  source TEXT DEFAULT 'user',         -- 'user' | 'import' | 'builtin'
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
```

> **设计决策**：能力数据存储在数据库而非文件系统。原因：
> 1. 与现有 `plugins` 表管理模式一致
> 2. 避免 Electron 打包后 `resources/` 目录只读问题
> 3. 便于查询、过滤、分页
> 4. 导入导出时从数据库序列化为 Manifest JSON

---

## 六、模块详细设计

### 6.1 能力中心工具定义 — 渲染进程侧

**文件**: `src/tools/capability-center/index.ts`

能力中心作为 Toolbox 的一个标准扩展工具注册，遵循现有 `ToolDefinition` 规范：

```typescript
// src/tools/capability-center/index.ts

import type { ToolDefinition } from '../../toolbox/types';

/**
 * 能力中心工具定义
 *
 * 作为 Toolbox 的一个扩展工具，注册到 ToolboxStore。
 * 提供：
 * - sidebar: 侧边栏入口（能力中心页面）
 * - agentFunctions: capability_discover + capability_execute
 * - agentHandlers: 渲染进程侧的 Agent 函数执行器（委托给主进程）
 */
export const capabilityCenterTool: ToolDefinition = {
  id: 'capability-center',
  name: '能力中心',
  description: '管理和执行外部能力扩展，支持 HTTP API 和 JavaScript 脚本两种执行方式',
  category: 'productivity',
  version: '1.0.0',
  isPremium: true,

  sidebar: {
    id: 'capability-center',
    icon: 'Puzzle',       // lucide icon
    label: '能力中心',
    order: 100,
    component: 'CapabilityCenter',
  },

  agentFunctions: [
    {
      type: 'function',
      function: {
        name: 'capability_discover',
        description:
          '发现并查找可用的外部能力。当用户的请求可能需要调用外部服务（如天气查询、翻译、股票查询等）时，' +
          '先调用此函数查找匹配的能力，获取能力的输入参数定义，再调用 capability_execute 执行。',
        parameters: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description: '描述用户意图的关键词或短语，如"天气查询"、"翻译"、"股票"',
            },
            category: {
              type: 'string',
              enum: ['information', 'content', 'system', 'external'],
              description: '可选：按分类过滤能力',
            },
          },
          required: ['query'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'capability_execute',
        description:
          '执行已发现的外部能力。必须先通过 capability_discover 获取能力 ID 和参数定义，然后调用此函数执行。',
        parameters: {
          type: 'object',
          properties: {
            id: {
              type: 'string',
              description: '能力 ID，由 capability_discover 返回',
            },
            args: {
              type: 'object',
              description: '能力输入参数，需符合该能力的 inputSchema 定义',
            },
          },
          required: ['id', 'args'],
        },
      },
    },
  ],

  agentHandlers: {
    /**
     * 能力发现：根据关键词搜索匹配的能力
     * 委托给主进程 CapabilityRegistry 执行
     */
    capability_discover: async (args: { query: string; category?: string }) => {
      return window.electron.capability.discover(args.query, args.category);
    },

    /**
     * 能力执行：根据能力 ID 和参数执行能力
     * 委托给主进程 CapabilityRegistry 执行
     */
    capability_execute: async (args: { id: string; args: Record<string, any> }) => {
      return window.electron.capability.execute(args.id, args.args);
    },
  },
};
```

### 6.2 能力中心工具定义 — 主进程侧

**文件**: `electron/extension-tools/capability-center-definitions.ts`

主进程侧需要注册 `capability_discover` 和 `capability_execute` 的执行器，与现有 `agent-definitions.ts` 中的扩展工具格式一致：

```typescript
// electron/extension-tools/capability-center-definitions.ts

import { AgentTool } from '../agent-tools';
import { capabilityRegistry } from '../capability-registry';

/**
 * 能力中心的主进程侧 Agent 工具定义
 *
 * 注册到 DynamicAgentToolRegistry 作为扩展工具。
 * 当能力中心被启用时，这两个函数自动可用；
 * 当能力中心被禁用时，这两个函数自动移除。
 */
export const capabilityCenterAgentTools: AgentTool[] = [
  {
    definition: {
      type: 'function',
      function: {
        name: 'capability_discover',
        description:
          '发现并查找可用的外部能力。当用户的请求可能需要调用外部服务（如天气查询、翻译、股票查询等）时，' +
          '先调用此函数查找匹配的能力，获取能力的输入参数定义，再调用 capability_execute 执行。',
        parameters: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description: '描述用户意图的关键词或短语，如"天气查询"、"翻译"、"股票"',
            },
            category: {
              type: 'string',
              enum: ['information', 'content', 'system', 'external'],
              description: '可选：按分类过滤能力',
            },
          },
          required: ['query'],
        },
      },
    },
    execute: async (args: { query: string; category?: string }, db: any) => {
      return capabilityRegistry.discover(args.query, args.category);
    },
  },
  {
    definition: {
      type: 'function',
      function: {
        name: 'capability_execute',
        description:
          '执行已发现的外部能力。必须先通过 capability_discover 获取能力 ID 和参数定义，然后调用此函数执行。',
        parameters: {
          type: 'object',
          properties: {
            id: {
              type: 'string',
              description: '能力 ID，由 capability_discover 返回',
            },
            args: {
              type: 'object',
              description: '能力输入参数，需符合该能力的 inputSchema 定义',
            },
          },
          required: ['id', 'args'],
        },
      },
    },
    execute: async (args: { id: string; args: Record<string, any> }, db: any) => {
      return capabilityRegistry.executeCapability(args.id, args.args);
    },
  },
];
```

### 6.3 CapabilityRegistry — 主进程能力注册中心

**文件**: `electron/capability-registry.ts`

**职责**：管理能力的内存缓存、发现查询、执行调度。不再负责向 DynamicAgentToolRegistry 注册独立工具。

```typescript
// electron/capability-registry.ts

import sqlite3 from 'sqlite3';
import { HttpExecutor } from './capability-executors/http-executor';
import { ScriptExecutor } from './capability-executors/script-executor';
import type { CapabilityManifest, CapabilityRow } from './capability-types';

/**
 * 能力注册中心（主进程侧）
 *
 * 核心职责：
 * 1. 从数据库加载能力 Manifest 到内存
 * 2. 提供 discover() 方法，根据关键词/分类匹配能力
 * 3. 提供 executeCapability() 方法，调度 Executor 执行能力
 * 4. 提供能力的 CRUD 操作
 *
 * 注意：本模块不直接注册 AgentTool。
 * 能力中心作为 Toolbox 的扩展工具，其 Agent 函数
 * (capability_discover / capability_execute) 由
 * capability-center-definitions.ts 注册。
 */
class CapabilityRegistryService {
  private db: sqlite3.Database | null = null;
  private capabilities: Map<string, CapabilityManifest> = new Map();
  private httpExecutor: HttpExecutor;
  private scriptExecutor: ScriptExecutor;

  constructor() {
    this.httpExecutor = new HttpExecutor();
    this.scriptExecutor = new ScriptExecutor();
  }

  /** 初始化：从数据库加载所有已启用能力到内存 */
  async init(db: sqlite3.Database) {
    this.db = db;
    await this.loadAllCapabilities();
  }

  /** 从数据库加载所有已启用能力 */
  async loadAllCapabilities() {
    if (!this.db) return;

    this.capabilities.clear();

    const rows = await dbAll<CapabilityRow>(this.db,
      'SELECT * FROM capabilities WHERE enabled = 1'
    );

    for (const row of rows) {
      try {
        const manifest = this.rowToManifest(row);
        this.capabilities.set(manifest.id, manifest);
      } catch (e) {
        console.error(`[CapabilityRegistry] Failed to load capability ${row.id}:`, e);
      }
    }

    console.log(`[CapabilityRegistry] Loaded ${this.capabilities.size} capabilities`);
  }

  /**
   * 能力发现：根据关键词和分类匹配能力
   *
   * 匹配策略：
   * 1. 精确匹配 ID
   * 2. 模糊匹配名称、描述、标签
   * 3. 分类过滤
   */
  async discover(query: string, category?: string): Promise<string> {
    const queryLower = query.toLowerCase();
    const results: any[] = [];

    for (const manifest of this.capabilities.values()) {
      // 分类过滤
      if (category && manifest.category !== category) continue;

      // 计算匹配分数
      let score = 0;

      // ID 精确匹配（最高优先级）
      if (manifest.id.toLowerCase() === queryLower) {
        score = 100;
      }
      // ID 包含
      else if (manifest.id.toLowerCase().includes(queryLower)) {
        score = 80;
      }
      // 名称匹配
      else if (manifest.name.toLowerCase().includes(queryLower)) {
        score = 60;
      }
      // 描述匹配
      else if (manifest.description.toLowerCase().includes(queryLower)) {
        score = 40;
      }
      // 标签匹配
      else if (manifest.tags.some(tag => tag.toLowerCase().includes(queryLower))) {
        score = 30;
      }
      // agentUsage 匹配
      else if (manifest.agentUsage.toLowerCase().includes(queryLower)) {
        score = 20;
      }

      if (score > 0) {
        results.push({
          id: manifest.id,
          name: manifest.name,
          description: manifest.description,
          inputSchema: manifest.inputSchema,
          outputSchema: manifest.outputSchema,
          _score: score,
        });
      }
    }

    // 按匹配分数降序排列
    results.sort((a, b) => b._score - a._score);

    // 移除内部字段
    const cleaned = results.map(({ _score, ...rest }) => rest);

    if (cleaned.length === 0) {
      return JSON.stringify({
        found: false,
        message: `未找到与"${query}"匹配的能力`,
      });
    }

    return JSON.stringify({
      found: true,
      capabilities: cleaned,
    });
  }

  /** 执行能力调用 */
  async executeCapability(capabilityId: string, args: any): Promise<string> {
    const manifest = this.capabilities.get(capabilityId);
    if (!manifest) {
      return JSON.stringify({
        success: false,
        error: `能力未找到: ${capabilityId}，请先调用 capability_discover 查找可用能力`,
      });
    }

    try {
      // 权限检查
      if (manifest.permissions.includes('network') && !this.httpExecutor.isNetworkAllowed()) {
        return JSON.stringify({
          success: false,
          error: '该能力需要网络访问权限，当前未授权',
        });
      }

      let result: any;

      switch (manifest.executor.type) {
        case 'http':
          result = await this.httpExecutor.execute(
            manifest.executor.config as HttpExecutorConfig, args
          );
          break;
        case 'script':
          result = await this.scriptExecutor.execute(
            capabilityId,
            manifest.executor.config as ScriptExecutorConfig, args
          );
          break;
        default:
          return JSON.stringify({
            success: false,
            error: `不支持的执行器类型: ${manifest.executor.type}`,
          });
      }

      return JSON.stringify({
        success: true,
        data: result,
      });
    } catch (err: any) {
      console.error(`[CapabilityRegistry] Execute ${capabilityId} failed:`, err);
      return JSON.stringify({
        success: false,
        error: `能力执行失败: ${err.message}`,
      });
    }
  }

  // ---- CRUD 方法 ----

  /** 获取所有能力列表（含禁用的） */
  async listAll(): Promise<CapabilityManifest[]> {
    if (!this.db) return [];
    const rows = await dbAll<CapabilityRow>(this.db, 'SELECT * FROM capabilities ORDER BY created_at DESC');
    return rows.map(row => this.rowToManifest(row));
  }

  /** 获取单个能力 */
  async get(id: string): Promise<CapabilityManifest | null> {
    if (!this.db) return null;
    const row = await dbGet<CapabilityRow>(this.db, 'SELECT * FROM capabilities WHERE id = ?', [id]);
    return row ? this.rowToManifest(row) : null;
  }

  /** 创建能力 */
  async create(manifest: CapabilityManifest): Promise<{ success: boolean; error?: string }> {
    if (!this.db) return { success: false, error: 'Database not initialized' };

    const now = new Date().toISOString();
    try {
      await dbRun(this.db,
        `INSERT INTO capabilities (id, name, description, category, tags, enabled, is_premium,
         executor_type, executor_config, agent_usage, input_schema, output_schema,
         examples, permissions, version, source, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          manifest.id, manifest.name, manifest.description || '',
          manifest.category, JSON.stringify(manifest.tags),
          manifest.enabled ? 1 : 0, manifest.isPremium ? 1 : 0,
          manifest.executor.type, JSON.stringify(manifest.executor.config),
          manifest.agentUsage || '',
          JSON.stringify(manifest.inputSchema), JSON.stringify(manifest.outputSchema),
          JSON.stringify(manifest.examples), JSON.stringify(manifest.permissions),
          manifest.version, manifest.source || 'user', now, now,
        ]
      );

      // 如果启用，加入内存缓存
      if (manifest.enabled) {
        this.capabilities.set(manifest.id, manifest);
      }

      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  /** 更新能力 */
  async update(id: string, updates: Partial<CapabilityManifest>): Promise<{ success: boolean; error?: string }> {
    if (!this.db) return { success: false, error: 'Database not initialized' };

    // 动态构建 UPDATE 语句
    const setClauses: string[] = [];
    const params: any[] = [];

    const fieldMap: Record<string, { col: string; transform?: (v: any) => any }> = {
      name: { col: 'name' },
      description: { col: 'description' },
      category: { col: 'category' },
      tags: { col: 'tags', transform: (v) => JSON.stringify(v) },
      enabled: { col: 'enabled', transform: (v) => v ? 1 : 0 },
      isPremium: { col: 'is_premium', transform: (v) => v ? 1 : 0 },
      agentUsage: { col: 'agent_usage' },
      inputSchema: { col: 'input_schema', transform: (v) => JSON.stringify(v) },
      outputSchema: { col: 'output_schema', transform: (v) => JSON.stringify(v) },
      examples: { col: 'examples', transform: (v) => JSON.stringify(v) },
      permissions: { col: 'permissions', transform: (v) => JSON.stringify(v) },
      version: { col: 'version' },
    };

    for (const [key, mapping] of Object.entries(fieldMap)) {
      if (key in updates) {
        setClauses.push(`${mapping.col} = ?`);
        params.push(mapping.transform ? mapping.transform((updates as any)[key]) : (updates as any)[key]);
      }
    }

    // executor 单独处理
    if (updates.executor) {
      setClauses.push('executor_type = ?');
      params.push(updates.executor.type);
      if (updates.executor.config) {
        setClauses.push('executor_config = ?');
        params.push(JSON.stringify(updates.executor.config));
      }
    }

    if (setClauses.length === 0) return { success: true };

    setClauses.push('updated_at = ?');
    params.push(new Date().toISOString());
    params.push(id);

    try {
      await dbRun(this.db, `UPDATE capabilities SET ${setClauses.join(', ')} WHERE id = ?`, params);
      await this.loadAllCapabilities(); // 重新加载内存缓存
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  /** 删除能力 */
  async delete(id: string): Promise<{ success: boolean; error?: string }> {
    if (!this.db) return { success: false, error: 'Database not initialized' };

    try {
      await dbRun(this.db, 'DELETE FROM capabilities WHERE id = ?', [id]);
      await scriptExecutor.deleteScript(id);
      this.capabilities.delete(id);
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  /** 切换启用状态 */
  async toggle(id: string, enabled: boolean): Promise<{ success: boolean; error?: string }> {
    if (!this.db) return { success: false, error: 'Database not initialized' };

    try {
      const now = new Date().toISOString();
      await dbRun(this.db, 'UPDATE capabilities SET enabled = ?, updated_at = ? WHERE id = ?', [enabled ? 1 : 0, now, id]);
      await this.loadAllCapabilities();
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  /** 数据库行 → Manifest */
  private rowToManifest(row: CapabilityRow): CapabilityManifest {
    return {
      id: row.id,
      name: row.name,
      description: row.description || '',
      category: row.category as any,
      tags: JSON.parse(row.tags || '[]'),
      enabled: !!row.enabled,
      isPremium: !!row.is_premium,
      permissions: JSON.parse(row.permissions || '[]'),
      executor: {
        type: row.executor_type as any,
        config: JSON.parse(row.executor_config),
      },
      agentUsage: row.agent_usage || '',
      inputSchema: JSON.parse(row.input_schema || '{}'),
      outputSchema: JSON.parse(row.output_schema || '{}'),
      examples: JSON.parse(row.examples || '[]'),
      version: row.version,
      source: (row.source as any) || 'user',
    };
  }
}

export const capabilityRegistry = new CapabilityRegistryService();
```

### 6.4 HttpExecutor — HTTP 执行器

**文件**: `electron/capability-executors/http-executor.ts`

```typescript
// electron/capability-executors/http-executor.ts

import { net } from 'electron';
import type { HttpExecutorConfig } from '../capability-types';

/**
 * HTTP 能力执行器
 *
 * 核心逻辑：
 * 1. 将用户参数注入到 URL 模板、Query 参数、Body 模板、Header 模板
 * 2. 根据认证配置注入认证信息
 * 3. 发起 HTTP 请求，处理响应
 * 4. 支持重试和超时
 */
export class HttpExecutor {
  private networkAllowed = true;

  /** 执行 HTTP 请求 */
  async execute(config: HttpExecutorConfig, args: Record<string, any>): Promise<any> {
    const url = this.buildUrl(config, args);
    const headers = this.buildHeaders(config, args);
    const body = this.buildBody(config, args);

    const maxRetries = config.retries ?? 2;
    const timeout = config.timeout ?? 10000;
    let lastError: Error | null = null;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        return await this.doRequest(url, config.method || 'GET', headers, body, timeout);
      } catch (err: any) {
        lastError = err;
        if (attempt < maxRetries) {
          await new Promise(resolve => setTimeout(resolve, 1000 * Math.pow(2, attempt)));
        }
      }
    }

    throw lastError || new Error('HTTP request failed');
  }

  /** 将模板变量 {{key}} 替换为实际值 */
  private resolveTemplate(template: string, args: Record<string, any>): string {
    return template.replace(/\{\{(\w+)\}\}/g, (_, key) => String(args[key] ?? ''));
  }

  /** 构建 URL（含 Query 参数） */
  private buildUrl(config: HttpExecutorConfig, args: Record<string, any>): string {
    let url = this.resolveTemplate(config.url, args);
    if (config.queryParams) {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(config.queryParams)) {
        params.append(key, this.resolveTemplate(String(value), args));
      }
      url += (url.includes('?') ? '&' : '?') + params.toString();
    }
    return url;
  }

  /** 构建请求头 */
  private buildHeaders(config: HttpExecutorConfig, args: Record<string, any>): Record<string, string> {
    const headers: Record<string, string> = {};

    if (config.headers) {
      for (const [key, value] of Object.entries(config.headers)) {
        headers[key] = this.resolveTemplate(String(value), args);
      }
    }

    // 认证信息注入
    if (config.auth) {
      switch (config.auth.type) {
        case 'bearer':
          headers['Authorization'] = `Bearer ${this.resolveTemplate(config.auth.token, args)}`;
          break;
        case 'api_key':
          const headerName = config.auth.headerName || 'X-API-Key';
          headers[headerName] = this.resolveTemplate(config.auth.apiKey, args);
          break;
      }
    }

    // POST/PUT 默认 Content-Type
    if ((config.method === 'POST' || config.method === 'PUT') && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }

    return headers;
  }

  /** 构建请求体 */
  private buildBody(config: HttpExecutorConfig, args: Record<string, any>): string | null {
    if (!config.body) return null;
    if (typeof config.body === 'string') {
      return this.resolveTemplate(config.body, args);
    }
    return JSON.stringify(this.deepResolve(config.body, args));
  }

  /** 递归替换对象中的模板变量 */
  private deepResolve(obj: any, args: Record<string, any>): any {
    if (typeof obj === 'string') return this.resolveTemplate(obj, args);
    if (Array.isArray(obj)) return obj.map(item => this.deepResolve(item, args));
    if (typeof obj === 'object' && obj !== null) {
      const result: Record<string, any> = {};
      for (const [key, value] of Object.entries(obj)) {
        result[key] = this.deepResolve(value, args);
      }
      return result;
    }
    return obj;
  }

  /** 执行 HTTP 请求（使用 Electron net 模块） */
  private async doRequest(
    url: string, method: string, headers: Record<string, string>,
    body: string | null, timeout: number
  ): Promise<any> {
    return new Promise((resolve, reject) => {
      const request = net.request({ url, method: method.toUpperCase() });

      for (const [key, value] of Object.entries(headers)) {
        request.setHeader(key, value);
      }

      const timer = setTimeout(() => {
        request.abort();
        reject(new Error(`Request timeout after ${timeout}ms`));
      }, timeout);

      let responseData = '';

      request.on('response', (response) => {
        if (response.statusCode >= 400) {
          clearTimeout(timer);
          reject(new Error(`HTTP ${response.statusCode}`));
          return;
        }
        response.on('data', (chunk) => { responseData += chunk.toString(); });
        response.on('end', () => {
          clearTimeout(timer);
          try { resolve(JSON.parse(responseData)); }
          catch { resolve(responseData); }
        });
      });

      request.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });

      if (body) request.write(body);
      request.end();
    });
  }

  isNetworkAllowed(): boolean { return this.networkAllowed; }
  setNetworkAllowed(allowed: boolean) { this.networkAllowed = allowed; }
}
```

### 6.5 ScriptExecutor — 脚本执行器

**文件**: `electron/capability-executors/script-executor.ts`

```typescript
// electron/capability-executors/script-executor.ts

import { VM } from 'vm2';
import path from 'path';
import fs from 'fs-extra';
import { app } from 'electron';
import type { ScriptExecutorConfig } from '../capability-types';

/**
 * Script 能力执行器
 *
 * 安全策略：
 * 1. 使用 vm2 沙箱隔离执行环境
 * 2. 限制脚本可访问的 Node.js API（不暴露 fs、process、require）
 * 3. 设置执行超时（默认 30s）
 *
 * 脚本规范：
 * 必须导出 execute 函数：async function execute(input: any): Promise<any>
 */
export class ScriptExecutor {
  private scriptsDir: string;
  private scriptCache: Map<string, string> = new Map();

  constructor() {
    const isDev = !app.isPackaged;
    this.scriptsDir = isDev
      ? path.join(__dirname, '../capability-scripts')
      : path.join(app.getPath('userData'), 'capability-scripts');
    fs.ensureDirSync(this.scriptsDir);
  }

  /** 执行脚本 */
  async execute(capabilityId: string, config: ScriptExecutorConfig, args: Record<string, any>): Promise<any> {
    const scriptPath = path.join(this.scriptsDir, capabilityId, config.entry || 'index.js');

    if (!fs.existsSync(scriptPath)) {
      throw new Error(`Script file not found: ${scriptPath}`);
    }

    let scriptContent = this.scriptCache.get(capabilityId);
    if (!scriptContent) {
      scriptContent = fs.readFileSync(scriptPath, 'utf-8');
      this.scriptCache.set(capabilityId, scriptContent);
    }

    const vm = new VM({
      timeout: 30000,
      sandbox: {
        console: {
          log: (...msgs: any[]) => console.log(`[Script:${capabilityId}]`, ...msgs),
          error: (...msgs: any[]) => console.error(`[Script:${capabilityId}]`, ...msgs),
          warn: (...msgs: any[]) => console.warn(`[Script:${capabilityId}]`, ...msgs),
        },
        JSON, Math, Date, parseInt, parseFloat,
        String, Number, Boolean, Array, Object, RegExp, Error,
      },
    });

    try {
      const scriptModule = vm.run(`
        (function() {
          const module = { exports: {} };
          const exports = module.exports;
          ${scriptContent}
          return module.exports;
        })()
      `);

      if (typeof scriptModule.execute !== 'function') {
        throw new Error('Script must export an "execute" function');
      }

      return await scriptModule.execute(args);
    } catch (err: any) {
      this.scriptCache.delete(capabilityId);
      throw new Error(`Script execution failed: ${err.message}`);
    }
  }

  /** 保存脚本文件 */
  async saveScript(capabilityId: string, filename: string, content: string): Promise<void> {
    const dir = path.join(this.scriptsDir, capabilityId);
    await fs.ensureDir(dir);
    await fs.writeFile(path.join(dir, filename), content, 'utf-8');
    this.scriptCache.delete(capabilityId);
  }

  /** 删除脚本文件 */
  async deleteScript(capabilityId: string): Promise<void> {
    const dir = path.join(this.scriptsDir, capabilityId);
    await fs.remove(dir);
    this.scriptCache.delete(capabilityId);
  }

  /** 读取脚本内容 */
  async readScript(capabilityId: string, filename: string): Promise<string> {
    return fs.readFile(path.join(this.scriptsDir, capabilityId, filename), 'utf-8');
  }

  /** 列出能力的所有脚本文件 */
  async listScripts(capabilityId: string): Promise<string[]> {
    const dir = path.join(this.scriptsDir, capabilityId);
    if (!fs.existsSync(dir)) return [];
    const files = await fs.readdir(dir);
    return files.filter(f => f.endsWith('.js'));
  }
}
```

### 6.6 类型定义

**文件**: `electron/capability-types.ts`

```typescript
// electron/capability-types.ts

/** 能力分类 */
export type CapabilityCategory = 'information' | 'content' | 'system' | 'external' | 'other';

/** 执行器类型 */
export type ExecutorType = 'http' | 'script';

/** 认证类型 */
export type AuthType = 'none' | 'api_key' | 'bearer';

/** 认证配置 */
export interface AuthConfig {
  type: AuthType;
  token?: string;
  apiKey?: string;
  headerName?: string;
}

/** HTTP 执行器配置 */
export interface HttpExecutorConfig {
  url: string;
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  headers?: Record<string, string>;
  queryParams?: Record<string, string>;
  body?: Record<string, any> | string | null;
  auth?: AuthConfig;
  timeout?: number;
  retries?: number;
}

/** Script 执行器配置 */
export interface ScriptExecutorConfig {
  entry: string;
}

/** 执行器配置 */
export interface ExecutorConfig {
  type: ExecutorType;
  config: HttpExecutorConfig | ScriptExecutorConfig;
}

/** 能力示例 */
export interface CapabilityExample {
  user: string;
  args: Record<string, any>;
}

/** 能力 Manifest 完整定义 */
export interface CapabilityManifest {
  id: string;
  version: string;
  name: string;
  description: string;
  category: CapabilityCategory;
  tags: string[];
  enabled: boolean;
  isPremium: boolean;
  permissions: string[];
  executor: ExecutorConfig;
  agentUsage: string;
  inputSchema: Record<string, any>;
  outputSchema: Record<string, any>;
  examples: CapabilityExample[];
  source: 'user' | 'import' | 'builtin';
}

/** 数据库行类型 */
export interface CapabilityRow {
  id: string;
  name: string;
  description: string | null;
  category: string;
  tags: string;
  enabled: number;
  is_premium: number;
  executor_type: string;
  executor_config: string;
  agent_usage: string | null;
  input_schema: string;
  output_schema: string;
  examples: string;
  permissions: string;
  version: string;
  source: string;
  created_at: string;
  updated_at: string;
}
```

### 6.7 Capability IPC Handlers

**文件**: `electron/capability-handlers.ts`

```typescript
// electron/capability-handlers.ts

import { ipcMain, dialog } from 'electron';
import sqlite3 from 'sqlite3';
import { capabilityRegistry } from './capability-registry';
import { scriptExecutor } from './capability-executors/script-executor';
import type { CapabilityManifest, CapabilityRow } from './capability-types';

/**
 * 注册能力管理相关的 IPC Handlers
 */
export function registerCapabilityHandlers(db: sqlite3.Database) {

  /** 获取所有能力列表 */
  ipcMain.handle('capability:list', async () => {
    const list = await capabilityRegistry.listAll();
    return list;
  });

  /** 获取单个能力详情 */
  ipcMain.handle('capability:get', async (_event, id: string) => {
    return capabilityRegistry.get(id);
  });

  /** 创建新能力 */
  ipcMain.handle('capability:create', async (_event, manifest: CapabilityManifest) => {
    return capabilityRegistry.create(manifest);
  });

  /** 更新能力 */
  ipcMain.handle('capability:update', async (_event, id: string, updates: Partial<CapabilityManifest>) => {
    return capabilityRegistry.update(id, updates);
  });

  /** 删除能力 */
  ipcMain.handle('capability:delete', async (_event, id: string) => {
    return capabilityRegistry.delete(id);
  });

  /** 切换启用状态 */
  ipcMain.handle('capability:toggle', async (_event, id: string, enabled: boolean) => {
    return capabilityRegistry.toggle(id, enabled);
  });

  /** 能力发现（Agent 调用） */
  ipcMain.handle('capability:discover', async (_event, query: string, category?: string) => {
    return capabilityRegistry.discover(query, category);
  });

  /** 能力执行（Agent 调用） */
  ipcMain.handle('capability:execute', async (_event, id: string, args: Record<string, any>) => {
    return capabilityRegistry.executeCapability(id, args);
  });

  /** 测试能力 */
  ipcMain.handle('capability:test', async (_event, id: string, args: Record<string, any>) => {
    try {
      const result = await capabilityRegistry.executeCapability(id, args);
      return { success: true, result };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  /** 保存脚本文件 */
  ipcMain.handle('capability:save-script', async (_event, capabilityId: string, filename: string, content: string) => {
    await scriptExecutor.saveScript(capabilityId, filename, content);
    return { success: true };
  });

  /** 读取脚本文件 */
  ipcMain.handle('capability:read-script', async (_event, capabilityId: string, filename: string) => {
    const content = await scriptExecutor.readScript(capabilityId, filename);
    return { success: true, content };
  });

  /** 列出脚本文件 */
  ipcMain.handle('capability:list-scripts', async (_event, capabilityId: string) => {
    const files = await scriptExecutor.listScripts(capabilityId);
    return { success: true, files };
  });

  /** 导入能力包 */
  ipcMain.handle('capability:import', async (_event, packageData: string) => {
    try {
      const pkg = JSON.parse(packageData);
      if (!pkg.manifest) {
        return { success: false, error: 'Invalid capability package: missing manifest' };
      }

      const manifest = pkg.manifest as CapabilityManifest;
      manifest.source = 'import';

      // 检查 ID 冲突
      const existing = await capabilityRegistry.get(manifest.id);
      if (existing) {
        manifest.id = `${manifest.id}_${Date.now()}`;
      }

      const result = await capabilityRegistry.create(manifest);
      if (!result.success) return result;

      // 如果包含脚本，保存脚本文件
      if (pkg.scripts && manifest.executor.type === 'script') {
        for (const [filename, content] of Object.entries(pkg.scripts)) {
          await scriptExecutor.saveScript(manifest.id, filename, content as string);
        }
      }

      return { success: true, id: manifest.id };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  /** 导出能力包 */
  ipcMain.handle('capability:export', async (_event, id: string) => {
    const manifest = await capabilityRegistry.get(id);
    if (!manifest) {
      return { success: false, error: 'Capability not found' };
    }

    const pkg: any = { version: '1.0.0', manifest };

    // 如果是 Script 类型，打包脚本文件
    if (manifest.executor.type === 'script') {
      const files = await scriptExecutor.listScripts(id);
      const scripts: Record<string, string> = {};
      for (const file of files) {
        scripts[file] = await scriptExecutor.readScript(id, file);
      }
      pkg.scripts = scripts;
    }

    return { success: true, data: JSON.stringify(pkg, null, 2) };
  });
}
```

### 6.8 Preload 扩展

在 `electron/preload.ts` 中新增 `capability` 命名空间：

```typescript
// electron/preload.ts 新增

capability: {
  list: () => ipcRenderer.invoke('capability:list'),
  get: (id: string) => ipcRenderer.invoke('capability:get', id),
  create: (manifest: any) => ipcRenderer.invoke('capability:create', manifest),
  update: (id: string, updates: any) => ipcRenderer.invoke('capability:update', id, updates),
  delete: (id: string) => ipcRenderer.invoke('capability:delete', id),
  toggle: (id: string, enabled: boolean) => ipcRenderer.invoke('capability:toggle', id, enabled),
  discover: (query: string, category?: string) => ipcRenderer.invoke('capability:discover', query, category),
  execute: (id: string, args: Record<string, any>) => ipcRenderer.invoke('capability:execute', id, args),
  test: (id: string, args: Record<string, any>) => ipcRenderer.invoke('capability:test', id, args),
  saveScript: (capabilityId: string, filename: string, content: string) =>
    ipcRenderer.invoke('capability:save-script', capabilityId, filename, content),
  readScript: (capabilityId: string, filename: string) =>
    ipcRenderer.invoke('capability:read-script', capabilityId, filename),
  listScripts: (capabilityId: string) => ipcRenderer.invoke('capability:list-scripts', capabilityId),
  import: (packageData: string) => ipcRenderer.invoke('capability:import', packageData),
  export: (id: string) => ipcRenderer.invoke('capability:export', id),
},
```

---

## 七、与现有架构的融合

### 7.1 注册流程

能力中心作为 Toolbox 的标准扩展工具注册，与 memo、pomodoro 等完全一致：

```typescript
// src/toolbox/register.ts 新增

import { capabilityCenterTool } from '../tools/capability-center';

// 注册能力中心工具（与现有工具同级）
registerTool(capabilityCenterTool);
```

```typescript
// electron/main.ts 新增

import { registerCapabilityHandlers } from './capability-handlers';
import { capabilityRegistry } from './capability-registry';
import { capabilityCenterAgentTools } from './extension-tools/capability-center-definitions';

// 初始化能力注册中心
await capabilityRegistry.init(db);

// 注册能力 IPC Handlers
registerCapabilityHandlers(db);

// 注册能力中心的 Agent 工具（与其他扩展工具同级）
for (const tool of capabilityCenterAgentTools) {
  dynamicToolRegistry.registerExtensionTool(tool);
}
```

### 7.2 融合点对照

| 融合点 | 说明 | 是否需要修改 |
|--------|------|-------------|
| ToolboxStore | 能力中心作为标准 ToolDefinition 注册，无需特殊处理 | 否 |
| Sidebar | 能力中心的 sidebar 配置自动出现在侧边栏 | 否 |
| DynamicAgentToolRegistry | 注册 `capability_discover` + `capability_execute` 两个函数 | 否（现有机制） |
| Agent Loop | 通过 DynamicAgentToolRegistry 统一调度，无需改动 | 否 |
| llm.ts | 无需改动 | 否 |
| 现有内置工具 | 不受影响 | 否 |

### 7.3 启用/禁用行为

- **能力中心启用** → 侧边栏出现"能力中心"图标 + Agent 获得 `capability_discover` / `capability_execute` 两个函数
- **能力中心禁用** → 侧边栏移除图标 + Agent 失去上述两个函数 + 所有已注册能力不可被 Agent 发现和执行
- **单个能力禁用** → 该能力不会被 `capability_discover` 返回，但能力中心本身仍可用

---

## 八、能力管理页面

### 8.1 页面结构

能力中心作为侧边栏的一个扩展页面，点击"能力中心"图标进入：

```
┌──────────────────────────────────────────────┐
│  能力中心 (Capability Center)                 │
│                                               │
│  ┌─────────────────────────────────────────┐ │
│  │  [+ 新建能力]  [导入]  [搜索...]         │ │
│  └─────────────────────────────────────────┘ │
│                                               │
│  ┌─────────────────────────────────────────┐ │
│  │  ☁️ 天气查询                    [已启用] │ │
│  │     HTTP · information · v1.0.0         │ │
│  ├─────────────────────────────────────────┤ │
│  │  🌐 翻译                      [已禁用] │ │
│  │     HTTP · content · v1.0.0             │ │
│  ├─────────────────────────────────────────┤ │
│  │  📝 文本处理                    [已启用] │ │
│  │     Script · content · v1.0.0           │ │
│  └─────────────────────────────────────────┘ │
│                                               │
│  点击能力 → 右侧展开详情/编辑面板             │
└──────────────────────────────────────────────┘
```

### 8.2 新建能力向导

**Step 1: 基础信息**
- 名称（必填）、唯一 ID（自动生成，可修改）、描述、分类、标签

**Step 2: 执行方式**
- 类型选择：HTTP API / JavaScript Script
- 根据类型展示对应配置表单

**Step 3: 输入/输出定义**
- 输入 Schema（JSON Schema 编辑器）
- 输出 Schema（JSON Schema 编辑器）
- Agent Usage 描述

**Step 4: 测试与保存**
- 输入测试参数 → 执行测试 → 保存

### 8.3 HTTP 配置表单

| 字段 | 类型 | 说明 |
|------|------|------|
| 请求地址 | Input | 支持 `{{变量}}` 模板 |
| 请求方法 | Select | GET / POST / PUT / DELETE |
| Headers | Key-Value 编辑器 | 支持 `{{变量}}` 模板 |
| Query 参数 | Key-Value 编辑器 | 支持 `{{变量}}` 模板 |
| Body 模板 | JSON 编辑器 | 支持 `{{变量}}` 模板 |
| 认证方式 | Select | None / API Key / Bearer Token |
| 超时时间 | Number | 默认 10000ms |
| 重试次数 | Number | 默认 2 |

### 8.4 Script 配置表单

| 字段 | 类型 | 说明 |
|------|------|------|
| 脚本编辑器 | Code Editor | Monaco Editor，JS 语法高亮 |
| 入口文件 | Input | 默认 index.js |

脚本模板：

```javascript
/**
 * 能力脚本模板
 * 必须导出 execute 函数
 * @param {Object} input - 用户输入参数
 * @returns {Object|string} - 处理结果
 */
async function execute(input) {
  const { text, action } = input;

  switch (action) {
    case 'uppercase':
      return { result: text.toUpperCase() };
    case 'lowercase':
      return { result: text.toLowerCase() };
    case 'count':
      return { result: text.length };
    default:
      return { result: text };
  }
}

module.exports = { execute };
```

---

## 九、导入导出设计

### 9.1 能力包格式

`.kiko-capability` 文件（JSON 格式）：

```json
{
  "version": "1.0.0",
  "manifest": {
    "id": "weather",
    "version": "1.0.0",
    "name": "天气查询",
    "description": "获取指定城市的天气信息",
    "category": "information",
    "tags": ["weather", "forecast"],
    "enabled": true,
    "isPremium": false,
    "permissions": ["network"],
    "executor": {
      "type": "http",
      "config": {
        "url": "https://api.weather.com/v1/current",
        "method": "GET",
        "queryParams": { "city": "{{city}}", "lang": "zh" },
        "auth": { "type": "bearer", "token": "{{API_KEY}}" },
        "timeout": 10000,
        "retries": 2
      }
    },
    "agentUsage": "当用户需要查询天气时调用本能力。",
    "inputSchema": {
      "type": "object",
      "properties": { "city": { "type": "string", "description": "城市名称" } },
      "required": ["city"]
    },
    "outputSchema": {
      "type": "object",
      "properties": {
        "temperature": { "type": "number" },
        "condition": { "type": "string" }
      }
    },
    "examples": [
      { "user": "北京天气怎么样", "args": { "city": "北京" } }
    ]
  },
  "scripts": {}
}
```

### 9.2 安全考虑

| 风险 | 措施 |
|------|------|
| 恶意脚本 | Script 在 VM 沙箱中执行，不暴露 fs/process/require |
| API Key 泄露 | 导出时不包含实际 API Key，使用 `{{API_KEY}}` 占位符 |
| ID 冲突 | 导入时检测 ID 冲突，自动追加时间戳后缀 |
| 网络滥用 | HTTP 请求受权限系统控制 |

---

## 十、权限系统

### 10.1 权限声明

| 权限 | 说明 | 默认 |
|------|------|------|
| `network` | 网络访问（HTTP 请求） | 需用户确认 |
| `filesystem` | 文件系统访问 | 需用户确认 |
| `clipboard` | 剪贴板访问 | 需用户确认 |
| `process` | 进程调用 | 需用户确认 |

### 10.2 V1 简化方案

启用能力时即视为授权其声明的所有权限。后续版本可增加细粒度权限确认弹窗。

---

## 十一、文件结构

### 11.1 新增文件

| 文件路径 | 说明 |
|---------|------|
| `electron/capability-types.ts` | 能力类型定义 |
| `electron/capability-registry.ts` | 能力注册中心（主进程） |
| `electron/capability-handlers.ts` | 能力 IPC Handlers |
| `electron/capability-executors/http-executor.ts` | HTTP 执行器 |
| `electron/capability-executors/script-executor.ts` | Script 执行器 |
| `electron/extension-tools/capability-center-definitions.ts` | 能力中心 Agent 工具定义（主进程） |
| `src/tools/capability-center/index.ts` | 能力中心工具定义（渲染进程） |
| `src/capability/CapabilityStore.ts` | 能力状态管理（渲染进程） |
| `src/capability/types.ts` | 渲染进程能力类型 |
| `src/capability/CapabilityCenter.vue` | 能力管理主页面 |
| `src/capability/CapabilityEditor.vue` | 能力编辑器（新建/编辑向导） |
| `src/capability/CapabilityTest.vue` | 能力测试面板 |
| `src/capability/HttpConfigForm.vue` | HTTP 配置表单 |
| `src/capability/ScriptConfigForm.vue` | Script 配置表单 |
| `src/capability/SchemaEditor.vue` | JSON Schema 编辑器 |

### 11.2 修改文件

| 文件路径 | 变更内容 |
|---------|---------|
| `electron/db.ts` | 新增 `capabilities` 表 |
| `electron/main.ts` | 引入 `registerCapabilityHandlers`，初始化 `capabilityRegistry`，注册 Agent 工具 |
| `electron/preload.ts` | 新增 `capability` 命名空间 |
| `src/toolbox/register.ts` | 注册能力中心工具 |
| `src/toolbox/icon-resolver.ts` | 新增 `Puzzle` 图标映射 |
| `src/App.vue` | 新增 `CapabilityCenter` 组件映射 |

### 11.3 不受影响的模块

| 模块 | 原因 |
|------|------|
| `electron/agent-tools.ts` | 核心工具不变 |
| `electron/llm.ts` | Agent Loop 通过 DynamicAgentToolRegistry 统一调度，无需改动 |
| `src/components/Sidebar.vue` | 动态菜单机制已支持，无需改动 |
| `src/components/ChatWindow.vue` | Agent 模式 UI 不变 |
| `electron/extension-tools/agent-definitions.ts` | 内置扩展工具不变 |
| `src/tools/*/` | 现有内置工具不变 |
| `src/toolbox/ToolboxStore.ts` | 能力中心作为标准 ToolDefinition 注册，无需特殊处理 |

---

## 十二、实施路线图

### Phase 1: 核心框架

1. 新增 `electron/capability-types.ts`
2. 新增 `electron/capability-registry.ts`
3. 新增 `electron/capability-executors/http-executor.ts`
4. 修改 `electron/db.ts` — 新增 `capabilities` 表
5. 修改 `electron/main.ts` — 初始化能力注册中心
6. 修改 `electron/preload.ts` — 新增 IPC 通道

### Phase 2: 工具注册

1. 新增 `electron/extension-tools/capability-center-definitions.ts`
2. 新增 `src/tools/capability-center/index.ts`
3. 修改 `src/toolbox/register.ts` — 注册能力中心工具
4. 修改 `src/toolbox/icon-resolver.ts` — 图标映射
5. 修改 `src/App.vue` — 组件映射

### Phase 3: UI 层

1. 新增 `src/capability/` 目录 — Store + 类型 + 页面组件
2. 能力列表、新建向导、编辑器

### Phase 4: Script 执行器

1. 新增 `electron/capability-executors/script-executor.ts`
2. 添加 `vm2` 依赖
3. 脚本编辑器 UI

### Phase 5: 导入导出与测试

1. 导入导出逻辑
2. 能力测试面板
3. 权限系统完善

---

## 十三、关键设计决策记录

| # | 决策 | 选择 | 理由 |
|---|------|------|------|
| D1 | 能力中心的定位 | Toolbox 的一个扩展工具 | 与 memo、pomodoro 同级，复用现有注册机制，零侵入 |
| D2 | Agent 调用模式 | 渐进式 discover + execute | 避免能力数量增长导致 Agent 上下文爆炸；2 个函数 vs N 个函数 |
| D3 | 能力不注册为独立 AgentTool | 通过能力中心间接提供 | 能力中心本身是工具，能力是能力中心内部管理的数据 |
| D4 | 能力数据存储 | 数据库而非文件系统 | 避免 Electron 打包后只读问题；与现有 plugins 表管理模式一致 |
| D5 | Script 执行环境 | vm2 沙箱 | 安全隔离，限制脚本可访问的 API |
| D6 | HTTP 请求方式 | Electron `net` 模块 | 与主进程环境一致，支持系统代理 |
| D7 | 导出时 API Key 处理 | 使用 `{{API_KEY}}` 占位符 | 防止密钥泄露；导入后用户需自行配置 |
| D8 | 权限模型 V1 | 启用即授权 | 简化实现；后续版本可增加细粒度确认 |
| D9 | 能力不影响侧边栏 | 只有能力中心本身是侧边栏入口 | 能力是为 Agent 提供的，不是独立的 UI 工具 |
