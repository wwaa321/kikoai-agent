# Task Workspace 任务空间方案设计

> 版本: v2.0
> 日期: 2026-07-13
> 设计原则: 低侵入 · 松耦合 · 渐进增强 · 复用优先
> 上游约束: [toolbox-architecture.md](file:///d:/project/kikoai_plus/docs/toolbox-architecture.md)
> 关联方案: [aaa-runtime-design.md](file:///d:/project/kikoai_plus/docs/aaa-runtime-design.md)（持久化应用） / [live-card-design.md](file:///d:/project/kikoai_plus/docs/live-card-design.md)（对话内嵌卡片，保留作为参考）
> 关联分析: [aaa-runtime-improvement-analysis.md](file:///d:/project/kikoai_plus/docs/aaa-runtime-improvement-analysis.md)

---

## 一、概念定义

### 1.1 什么是 Task Workspace

**Task Workspace** 是一个**任务工作空间**。用户创建一个任务后，Agent 在任务空间内持续分析、规划、查询、生成和调整，每一次输出形成一个独立的 Frame（任务快照）。用户通过按钮（HITL）或自然语言继续推进任务，使整个任务逐步完善。

其核心价值不在于"实时"，而在于**围绕一个任务持续组织 Agent 的工作过程**，为复杂任务提供比传统聊天窗口更高效、更符合用户思维方式的交互体验。

**三层模型**：Task + State + Frame

```
Task（任务）
  │
  ├── State（任务状态，持续演进）
  │     ├── 已完成：天气查询、景点整理、特色美食
  │     ├── 当前阶段：酒店筛选
  │     └── 待完成：交通规划、行程安排、预算汇总
  │
  ├── Frame 1（历史快照，不可变）
  ├── Frame 2（历史快照，不可变）
  ├── Frame 3（历史快照，不可变）
  ├── Frame 4（基于当前 State 继续推进）
  │
  └── Task Completed
```

- **Task** 定义"做什么" — 用户的目标，整个工作空间的生命周期
- **State** 记录"做到哪了、下一步做什么" — Agent 理解任务整体状态的核心
- **Frame** 展示"这一步的结果" — 不可变的数据快照，用于历史回溯和版本留存

引入 State 后，Agent 不再只基于上一帧继续生成，而是基于整个任务状态进行规划与决策。这显著提升了 Agent 在长任务中的连续性和规划能力，也避免随着 Frame 数量增加导致上下文越来越庞大。

**核心特征**：

| 特征 | 说明 |
|---|---|
| 任务驱动 | 以"任务"为单元，而非"对话"为单元 |
| 状态感知 | Agent 基于 Task State 进行规划与决策，而非依赖所有历史 Frame |
| 帧序列 | Agent 每次输出 = 一帧完整界面，帧间可翻页 |
| 数据冻结 | 历史帧生成后数据不可变，新交互产生新帧 |
| 可重构 | 当前帧支持"重新生成"，基于当前 State 重新构建 |
| 弱对话 | 底部输入框是"指令输入"而非"聊天" |
| 重交互 | 帧内按钮（HITL 按钮组）是主要交互方式 |
| 非流式 | Agent 一次性生成完整帧，不做流式输出 |
| 持久化 | 任务、状态和帧序列持久化到 SQLite，可关闭后回看 |

### 1.2 一帧的形态

一帧（Frame）可以理解为一个"场景"或"PPT 的一页"：

```
┌─────────────────────────────────────────────────┐
│  🌤️ 青岛 · 7月3日旅行攻略 - 第 1 帧              │
├─────────────────────────────────────────────────┤
│  📋 任务状态                                     │
│  ✅ 天气查询  ✅ 景点整理  ✅ 特色美食            │
│  🔄 酒店筛选  ⬜ 交通规划  ⬜ 行程安排            │
├─────────────────────────────────────────────────┤
│  ┌─────────────┐  ┌─────────────────────────┐  │
│  │  天气卡片    │  │  热门打卡景点表格        │  │
│  │  28°C 晴     │  │  栈桥 / 八大关 / 崂山... │  │
│  │  湿度 65%   │  │  评分 / 人流量 / 地址    │  │
│  └─────────────┘  └─────────────────────────┘  │
│  ┌─────────────────────────────────────────┐   │
│  │  特色美食卡片组                          │   │
│  │  🍺 青岛啤酒 / 🦐 海鲜 / 🥟 鲅鱼水饺    │   │
│  └─────────────────────────────────────────┘   │
├─────────────────────────────────────────────────┤
│  💡 需要查询机票信息吗？  [是] [否]             │
├─────────────────────────────────────────────────┤
│  [上一帧] [1/3] [下一帧]  [🔄 重新生成当前帧]   │
│  输入新需求...                          [发送]  │
└─────────────────────────────────────────────────┘
```

### 1.3 与 AAA Runtime / Live Card 的对比

| 维度 | AAA Runtime | Live Card（已废弃） | **Task Workspace（本方案）** |
|---|---|---|---|
| 定位 | 持久化数据管理应用 | 对话内嵌临时卡片 | **任务工作空间** |
| 持久性 | 应用+数据长期存在 | 不持久化 | **任务+状态+帧序列持久化** |
| 触发方式 | 用户显式创建应用 | 对话中 Agent 自主决策 | **用户创建任务** |
| 数据来源 | 用户/Agent CRUD | Agent 单次快照 | **Agent 每帧生成，冻结** |
| 状态管理 | 无 | 无 | **Task State 持续演进** |
| 形态 | 多视图应用 | 单卡片 | **帧序列，可翻页** |
| 对话权重 | 无对话 | 强对话（在聊天流中） | **弱对话，重交互** |
| 流式输出 | 无 | 不适用 | **无（一次性生成整帧）** |
| 帧重构 | 不适用 | 不适用 | **支持重新生成当前帧** |
| 复用 Widget | 是（23 个） | 是 | **否（独立 Widget 库，见第十二章）** |
| 入口 | 侧边栏 AAA Runtime | 无侧边栏入口 | **侧边栏 Task Workspace** |

### 1.4 三者关系

```
┌─────────────────────────────────────────────────────┐
│              KikoAI Plus AI Native UI 能力矩阵       │
├─────────────────────────────────────────────────────┤
│                                                     │
│  持久化数据管理  ←→  AAA Runtime（应用 + CRUD）     │
│                                                     │
│  任务驱动任务空间 ←→  Task Workspace（任务 + 帧序列）     │
│                                                     │
│  对话内嵌富 UI   ←→  Live Card（已废弃，保留参考）  │
│                                                     │
│  纯文本对话      ←→  ChatWindow（Markdown 流式）    │
│                                                     │
└─────────────────────────────────────────────────────┘
```

**Task Workspace 与 AAA Runtime 的协同**：
- Task Workspace 的某一帧如果包含有价值的结构化数据，用户可"保存为 AAA 应用"
- 例如旅行攻略帧中的景点表格，可转化为 AAA Runtime 的"景点管理"应用

---

## 二、用户场景拆解

以用户提出的"青岛旅行攻略"为例，完整拆解 Task Workspace 的工作流程：

### 2.1 任务创建

```
用户进入 Task Workspace 模块 → 点击"创建任务"按钮
  → 输入任务名称："青岛旅行攻略"
  → 输入任务描述："我要写一份7月3日青岛旅行攻略，我需要你查询当日天气，
                  整理热门打卡景点信息，当地特色美食排名"
  → 点击"开始"
```

### 2.2 第一帧生成

Agent 接收任务描述，调用 `task_ws_render_frame` 工具生成第 1 帧：

```json
{
  "title": "青岛 · 7月3日旅行攻略",
  "subtitle": "天气 / 景点 / 美食 一览",
  "icon": "🌊",
  "widgets": [
    {
      "type": "Statistics",
      "title": "当日天气",
      "data": { "metrics": [
        { "label": "温度", "value": "28°C" },
        { "label": "天气", "value": "晴" },
        { "label": "湿度", "value": "65%" },
        { "label": "风力", "value": "东南风3级" }
      ]}
    },
    {
      "type": "Table",
      "title": "热门打卡景点",
      "data": {
        "columns": ["景点", "评分", "人流量", "地址"],
        "rows": [
          ["栈桥", "4.7", "中", "市南区太平路"],
          ["八大关", "4.8", "低", "市南区八大关风景区"],
          ["崂山", "4.9", "中", "崂山区崂山风景区"]
        ]
      }
    },
    {
      "type": "Gallery",
      "title": "特色美食推荐",
      "data": { "items": [
        { "title": "青岛啤酒", "image": "🍺", "desc": "原浆啤酒，当地特色" },
        { "title": "海鲜大餐", "image": "🦐", "desc": "螃蟹、海螺、鲅鱼" },
        { "title": "鲅鱼水饺", "image": "🥟", "desc": "青岛传统名吃" }
      ]}
    }
  ],
  "actions": [
    { "id": "query_flight", "label": "查询机票信息", "variant": "primary" },
    { "id": "query_hotel", "label": "查询酒店信息", "variant": "default" },
    { "id": "no_more", "label": "暂不需要", "variant": "default" }
  ],
  "agentNote": "已为您整理7月3日青岛的天气、景点和美食信息。是否需要进一步查询机票或酒店？"
}
```

### 2.3 用户交互

用户有两种交互方式：

**方式 A：点击按钮**

用户点击"查询机票信息"按钮 → IPC 发送到主进程 → 注入到 Agent 上下文：

```
[用户操作] 在第 1 帧中点击了「查询机票信息」按钮
```

Agent 收到后，调用 `task_ws_render_frame` 生成第 2 帧：

```json
{
  "title": "青岛机票信息",
  "subtitle": "7月3日出发 · 多平台比价",
  "icon": "✈️",
  "widgets": [
    {
      "type": "Table",
      "title": "7月3日机票信息",
      "data": {
        "columns": ["航班", "出发时间", "到达时间", "价格", "航司"],
        "rows": [
          ["CA4517", "08:00", "10:15", "¥680", "国航"],
          ["MU5231", "14:30", "16:45", "¥520", "东航"],
          ["CZ3852", "20:00", "22:20", "¥450", "南航"]
        ]
      }
    }
  ],
  "actions": [
    { "id": "query_hotel", "label": "继续查询酒店", "variant": "primary" },
    { "id": "back_to_overview", "label": "返回总览", "variant": "default" }
  ],
  "agentNote": "找到3个航班，南航CZ3852性价比最高。是否继续查询酒店？"
}
```

**方式 B：文本输入新需求**

用户在底部输入框输入："再查一下当地交通情况" → 直接发送给 Agent → Agent 生成第 3 帧：

```json
{
  "title": "青岛交通指南",
  "subtitle": "机场到市区 / 市内交通",
  "icon": "🚗",
  "widgets": [
    {
      "type": "Statistics",
      "title": "机场到市区",
      "data": { "metrics": [
        { "label": "距离", "value": "32km" },
        { "label": "出租车", "value": "¥80-100" },
        { "label": "机场大巴", "value": "¥20" },
        { "label": "地铁", "value": "8号线" }
      ]}
    },
    {
      "type": "Table",
      "title": "市内交通方式",
      "data": {
        "columns": ["方式", "费用", "覆盖", "备注"],
        "rows": [
          ["地铁", "¥3-8", "主要景点", "推荐"],
          ["公交", "¥1-2", "全城", "线路密集"],
          ["出租", "¥10起步", "任意", "便捷"]
        ]
      }
    }
  ],
  "actions": [
    { "id": "finish", "label": "任务完成", "variant": "primary" }
  ],
  "agentNote": "已整理青岛交通信息。任务是否完成？"
}
```

### 2.4 帧翻页回看

任务进行过程中，用户可点击底部的"上一帧/下一帧"按钮查看历史帧：

- 切换到第 1 帧 → 从 SQLite 加载帧 1 的完整布局与数据 → 渲染（数据与生成时一致，冻结）
- 切换到第 2 帧 → 从 SQLite 加载帧 2 → 渲染
- 切换回最新帧 → 继续交互

### 2.5 任务完成与归档

用户点击"任务完成"按钮 → 任务标记为 `completed` → 仍可在任务列表中查看所有帧。

---

## 三、核心概念

### 3.1 Task（任务）

任务是 Task Workspace 的顶层单元，包含：

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | string | 任务唯一 ID |
| `title` | string | 任务名称（用户输入） |
| `description` | string | 任务描述（用户输入，作为首帧的触发消息） |
| `status` | `'active' \| 'completed' \| 'archived'` | 任务状态 |
| `currentFrameId` | string \| null | 当前所在帧 ID（用于恢复浏览位置） |
| `frameCount` | number | 帧总数（冗余字段，避免 COUNT 查询） |
| `createdAt` | string | 创建时间 |
| `updatedAt` | string | 最后更新时间 |

### 3.2 State（任务状态）

State 是 Agent 理解任务整体状态的核心，持续演进。每次 Agent 生成新帧时同步更新 State。

| 字段 | 类型 | 说明 |
|---|---|---|
| `taskId` | string | 所属任务 ID（一对一关系） |
| `completedItems` | string[] | 已完成事项（如"天气查询"、"景点整理"） |
| `currentPhase` | string \| null | 当前阶段（如"酒店筛选"） |
| `pendingItems` | string[] | 待完成事项（如"交通规划"、"行程安排"） |
| `contextSummary` | string | 上下文摘要（Agent 生成的任务进展概述，供下一轮规划使用） |
| `updatedAt` | string | 最后更新时间 |

**设计原则**：
- State 是 Agent 的"记忆"，避免将所有历史 Frame 塞入上下文
- 每次生成新帧时，Agent 同时调用 `task_ws_update_state` 更新 State
- Agent 规划下一帧时，读取 State 而非遍历所有历史 Frame
- State 随任务推进持续演进，任务完成时记录最终状态

### 3.3 Frame（帧）

帧是 Agent 单次输出的完整界面快照。历史帧**不可变**，当前帧（最新帧）支持**重新生成**：

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | string | 帧唯一 ID |
| `taskId` | string | 所属任务 ID |
| `index` | number | 帧序号（从 1 开始） |
| `title` | string | 帧标题 |
| `subtitle` | string \| null | 帧副标题 |
| `icon` | string \| null | 帧图标（emoji） |
| `widgets` | WidgetPlacement[] | Widget 布局数组 |
| `actions` | CardAction[] | 可交互按钮列表 |
| `triggerMessage` | string | 触发该帧的用户输入（首帧为任务描述） |
| `triggerType` | `'task_init' \| 'button' \| 'text_input' \| 'rebuild'` | 触发类型 |
| `agentNote` | string \| null | Agent 的文字补充说明 |
| `isRebuilt` | boolean | 是否为重新生成的帧（默认 false） |
| `createdAt` | string | 生成时间 |

**帧重构规则**：
- 仅当前帧（最新帧）允许重新生成
- 重新生成时，基于当前 Task State 和原帧的 triggerMessage 重新构建
- 重新生成后，原帧数据被覆盖（同一条记录更新），帧序号不变
- 历史帧（非当前帧）不可重新生成，保证历史可追溯性

### 3.4 WidgetPlacement（Widget 布局）

帧内的 Widget 布局配置：

```typescript
interface WidgetPlacement {
  /** Widget 类型（Task Workspace 专用 Widget，见第十二章） */
  type: 'DataTable' | 'MetricCard' | 'MarkdownText' | 'ComparisonGrid' | 'InfoCard' | 'TimelineView';
  /** Widget 标题（可选，显示在 Widget 上方） */
  title?: string;
  /** Widget 数据（Agent 提供的快照，Widget 直接消费） */
  data: Record<string, any>;
  /** 网格布局：占据的列数（1-12，默认 12 即整行） */
  colSpan?: number;
}
```

### 3.5 CardAction（交互按钮）

```typescript
interface CardAction {
  /** 动作 ID */
  id: string;
  /** 按钮文本 */
  label: string;
  /** 按钮样式 */
  variant?: 'default' | 'primary' | 'danger';
  /** 图标（emoji） */
  icon?: string;
}
```

---

## 四、数据模型与持久化

### 4.1 数据库表结构

新增 3 张表：

```sql
-- Task Workspace 任务表
CREATE TABLE IF NOT EXISTS task_ws_tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',  -- active / completed / archived
  current_frame_id TEXT,                   -- 当前浏览的帧 ID
  frame_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Task Workspace 任务状态表（与任务一对一）
CREATE TABLE IF NOT EXISTS task_ws_states (
  task_id TEXT PRIMARY KEY,
  completed_items TEXT NOT NULL DEFAULT '[]',   -- JSON: string[]
  current_phase TEXT,                            -- 当前阶段
  pending_items TEXT NOT NULL DEFAULT '[]',     -- JSON: string[]
  context_summary TEXT NOT NULL DEFAULT '',      -- 上下文摘要
  updated_at TEXT NOT NULL,
  FOREIGN KEY (task_id) REFERENCES task_ws_tasks(id) ON DELETE CASCADE
);

-- Task Workspace 帧表
CREATE TABLE IF NOT EXISTS task_ws_frames (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  index INTEGER NOT NULL,                  -- 帧序号
  title TEXT NOT NULL,
  subtitle TEXT,
  icon TEXT,
  widgets TEXT NOT NULL,                   -- JSON: WidgetPlacement[]
  actions TEXT NOT NULL,                   -- JSON: CardAction[]
  trigger_message TEXT NOT NULL,
  trigger_type TEXT NOT NULL,              -- task_init / button / text_input / rebuild
  agent_note TEXT,
  is_rebuilt INTEGER NOT NULL DEFAULT 0,   -- 是否为重新生成的帧（0/1）
  created_at TEXT NOT NULL,
  FOREIGN KEY (task_id) REFERENCES task_ws_tasks(id) ON DELETE CASCADE
);

-- 索引：按任务查询帧列表
CREATE INDEX IF NOT EXISTS idx_task_ws_frames_task_id ON task_ws_frames(task_id, index);
```

### 4.2 持久化策略

| 数据 | 持久化 | 说明 |
|---|---|---|
| 任务元数据 | SQLite | 任务关闭后可重新打开 |
| 任务状态（State） | SQLite | Agent 的"记忆"，每次生成帧时同步更新 |
| 帧布局与数据 | SQLite（JSON 字段） | 历史帧不可变；当前帧重新生成时覆盖更新 |
| 帧间浏览位置 | SQLite（`current_frame_id`） | 关闭后恢复到上次浏览的帧 |
| Agent 工具启用状态 | 复用 `plugins` 表 | 走 Toolbox 机制 |

---

## 五、总体架构

### 5.1 架构关系图

```
┌──────────────────────────────────────────────────────────────────┐
│                        Vue Renderer                              │
│                                                                  │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │              ToolboxStore (现有, 复用)                    │   │
│  │  registry: Map<ToolId, ToolDefinition>                   │   │
│  │  ├─ memo, todolist, heartbeat ...                        │   │
│  │  ├─ aaa-runtime  (持久化应用)                             │   │
│  │  └─ task-workspace      ← 新增：任务空间工具                    │   │
│  └──────────────────────────────────────────────────────────┘   │
│                          │                                       │
│           ┌──────────────┼──────────────┐                       │
│           ▼              ▼              ▼                        │
│  ┌──────────────┐ ┌───────────┐ ┌──────────────────────┐        │
│  │  Sidebar      │ │ App.vue   │ │ TaskWorkspace.vue (新建)   │       │
│  │  (新增入口)   │ │ (路由扩展)│ │  任务列表 + 工作台    │       │
│  └──────────────┘ └───────────┘ └──────────┬───────────┘        │
│                                           │                      │
│              ┌────────────────────────────┼─────────┐           │
│              ▼                            ▼         ▼           │
│  ┌─────────────────────┐    ┌──────────────────┐  ┌──────────┐ │
│  │ TaskList.vue        │    │ FrameRenderer.vue│  │CommandBar│ │
│  │ 任务列表/创建       │    │ 帧渲染（Widget） │  │ 指令输入 │ │
│  └─────────────────────┘    └────────┬─────────┘  └──────────┘ │
│                                      │                          │
│                          ┌───────────▼────────────┐             │
│                          │  Widget Engine (复用)   │             │
│                          │  Table/Gallery/Chart... │             │
│                          └────────────────────────┘             │
│                                                                  │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │  window.electron.taskWorkspace.* (新增 IPC 命名空间)            │   │
│  │  - createTask / listTasks / deleteTask                  │   │
│  │  - getFrames / renderFrame / getFrame                  │   │
│  │  - sendCommand / clickAction                           │   │
│  └──────────────────────┬───────────────────────────────────┘    │
└──────────────────────────┬───────────────────────────────────────┘
                           │ IPC
                           ▼
┌──────────────────────────────────────────────────────────────────┐
│                      Electron Main                               │
│                                                                  │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │              Task Workspace Service (新建)                      │   │
│  │  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐   │   │
│  │  │ TaskManager  │  │ FrameManager │  │AgentRunner   │   │   │
│  │  │ (任务CRUD)   │  │ (帧CRUD)     │  │ (Agent Loop) │   │   │
│  │  └──────────────┘  └──────────────┘  └──────────────┘   │   │
│  │  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐   │   │
│  │  │StateManager  │  │ FrameValidator│ │ ActionRouter │   │   │
│  │  │(状态管理)    │  │ (校验布局)    │  │ (按钮路由)   │   │   │
│  │  └──────────────┘  └──────────────┘  └──────────────┘   │   │
│  └──────────────────────────────────────────────────────────┘   │
│                                                                  │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │  DynamicAgentToolRegistry (现有, 复用)                    │   │
│  │  注册 task_ws_render_frame + task_ws_update_state 工具   │   │
│  └──────────────────────────────────────────────────────────┘   │
│                                                                  │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │  Agent Loop (新建, 独立于 ChatWindow 的 LLM Loop)         │   │
│  │  - 接收任务描述 / 用户指令 / 按钮点击 / 重新生成         │   │
│  │  - 读取 Task State 进行规划与决策                        │   │
│  │  - 调用 LLM + Agent 工具                                 │   │
│  │  - 生成帧并持久化 + 同步更新 State                       │   │
│  │  - 通知渲染进程刷新                                       │   │
│  └──────────────────────────────────────────────────────────┘   │
└──────────────────────────────────────────────────────────────────┘
```

### 5.2 数据流：任务创建到第一帧生成

```
用户点击"创建任务" → 输入名称和描述 → 点击"开始"
   │
   ▼
TaskWorkspace.vue (渲染进程)
   │  IPC: window.electron.taskWorkspace.createTask({ title, description })
   ▼
TaskManager (主进程)
   │  1. 创建任务记录，写入 task_ws_tasks 表
   │  2. 返回 taskId
   ▼
TaskWorkspace.vue 收到 taskId
   │  IPC: window.electron.taskWorkspace.startTask(taskId)
   ▼
AgentRunner (主进程)
   │  1. 初始化 Task State（task_ws_states 表）
   │  2. 启动独立 Agent Loop（系统提示含 State 信息）
   │  3. user message: 任务描述
   │  4. LLM 调用 task_ws_render_frame 生成第 1 帧
   │  5. LLM 调用 task_ws_update_state 更新任务状态
   ▼
task_ws_render_frame.execute()
   │  1. FrameValidator 校验布局
   │  2. 生成 frameId，写入 task_ws_frames 表
   │  3. 更新任务的 current_frame_id 和 frame_count
   │  4. IPC 推送 'task-workspace:frame-rendered' 事件
   ▼
TaskWorkspace.vue 收到事件
   │  1. 调用 window.electron.taskWorkspace.getFrame(frameId) 加载完整帧
   │  2. FrameRenderer 渲染帧
   │  3. 底部 CommandBar 显示"等待用户交互"
   ▼
用户看到第 1 帧
```

### 5.3 数据流：用户点击按钮触发新帧

```
用户点击帧上的"查询机票信息"按钮
   │
   ▼
FrameRenderer.vue (渲染进程)
   │  emit('action', 'query_flight')
   ▼
TaskWorkspace.vue
   │  IPC: window.electron.taskWorkspace.clickAction(taskId, frameId, actionId)
   ▼
ActionRouter (主进程)
   │  1. 查找 actionId 对应的按钮 label
   │  2. 构造触发消息: "[用户操作] 在第 N 帧中点击了「查询机票信息」按钮"
   │  3. 调用 AgentRunner.run(taskId, triggerMessage, 'button')
   ▼
AgentRunner
   │  1. 读取 Task State（已完成/当前阶段/待完成）
   │  2. 启动 Agent Loop（系统提示含 State 信息）
   │  3. LLM 调用 task_ws_render_frame 生成第 N+1 帧
   │  4. LLM 调用 task_ws_update_state 更新任务状态
   ▼
... 同 5.2 的步骤 4-7
   ▼
用户看到第 2 帧，可点击"上一帧"回看第 1 帧
```

---

## 六、核心模块详细设计

### 6.1 Agent Runner — 独立 Agent Loop

**文件**: `electron/task-workspace/agent-runner.ts`

**关键设计**：Task Workspace 有自己独立的 Agent Loop，**不复用 ChatWindow 的 LLM Loop**。原因：

1. ChatWindow 的 Loop 是流式输出（onChunk 推送），Task Workspace 不需要流式
2. ChatWindow 的 Loop 保存消息到 history 表，Task Workspace 的"对话"是帧序列，不保存到 history
3. Task Workspace 的 Loop 完成后必须生成一帧，否则视为失败

```typescript
import type { LLMProvider } from '../llm/types';
import { dynamicToolRegistry } from '../toolbox-service';
import { StateManager } from './state-manager';

interface AgentRunOptions {
  taskId: string;
  triggerMessage: string;
  triggerType: 'task_init' | 'button' | 'text_input' | 'rebuild';
  currentFrameContext?: Frame; // 当前帧上下文（用于 Agent 理解上文）
  isRebuild?: boolean;         // 是否为重新生成当前帧
}

export class TaskWorkspaceAgentRunner {
  constructor(
    private db: sqlite3.Database,
    private provider: LLMProvider,
    private stateManager: StateManager,
  ) {}

  /**
   * 运行一次 Agent Loop，生成下一帧（或重新生成当前帧）
   * 非流式：一次性等待 LLM 完成，调用工具，再生成帧
   */
  async run(options: AgentRunOptions): Promise<Frame | null> {
    const { taskId, triggerMessage, triggerType, currentFrameContext, isRebuild } = options;

    // 1. 读取当前 Task State（Agent 规划的核心依据）
    const state = await this.stateManager.getState(taskId);

    // 2. 构造系统提示（包含 State 信息）
    const systemPrompt = this.buildSystemPrompt(taskId, state, currentFrameContext, isRebuild);

    // 3. 构造消息列表
    const messages = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: triggerMessage },
    ];

    // 4. Agent Loop（最多 5 轮工具调用）
    for (let round = 0; round < 5; round++) {
      const response = await this.provider.chat({
        messages,
        tools: dynamicToolRegistry.getAvailableToolDefinitions(),
      });

      // 5. 如果 LLM 返回内容而非工具调用，视为 Agent 想直接说话（少见）
      if (response.content && !response.tool_calls?.length) {
        return null;
      }

      // 6. 执行工具调用
      messages.push(response);
      for (const toolCall of response.tool_calls ?? []) {
        const result = await dynamicToolRegistry.executeTool(
          toolCall.function.name,
          JSON.parse(toolCall.function.arguments),
          { db: this.db, sessionId: `task-workspace-${taskId}`, isRebuild, triggerMessage, triggerType }
        );
        messages.push({
          role: 'tool',
          tool_call_id: toolCall.id,
          content: result ?? '',
        });

        // 7. 如果调用了 task_ws_render_frame，说明帧已生成
        if (toolCall.function.name === 'task_ws_render_frame') {
          return await this.getLatestFrame(taskId);
        }
      }
    }

    // 8. 超过最大轮次仍未生成帧
    return null;
  }

  /**
   * 重新生成当前帧（基于当前 State 和原帧的触发条件）
   */
  async rebuildCurrentFrame(taskId: string): Promise<Frame | null> {
    const task = await this.getTask(taskId);
    if (!task || !task.current_frame_id) {
      throw new Error('任务不存在或没有当前帧');
    }

    const currentFrame = await this.getFrame(task.current_frame_id);
    if (!currentFrame) {
      throw new Error('当前帧不存在');
    }

    // 基于当前 State 和原帧的 triggerMessage 重新生成
    return await this.run({
      taskId,
      triggerMessage: currentFrame.triggerMessage,
      triggerType: 'rebuild',
      currentFrameContext: currentFrame,
      isRebuild: true,
    });
  }

  private buildSystemPrompt(taskId: string, state: TaskState | null, currentFrame?: Frame, isRebuild?: boolean): string {
    let prompt = `你是 Task Workspace 任务工作空间助手。你的任务是根据用户的需求和当前任务状态，生成一帧完整的界面。

要求：
1. 每次响应必须调用 task_ws_render_frame 工具生成一帧
2. 帧内通过 widgets 数组组合 Widget
3. 帧内通过 actions 数组提供可交互按钮（如"继续查询X"/"返回总览"/"任务完成"）
4. 数据直接放在 widget.data 中，不要让用户再去查询
5. 帧标题要简洁，副标题可补充说明
6. 如果用户的请求不明确，通过 actions 提供选项让用户选择
7. 生成帧后，必须调用 task_ws_update_state 更新任务状态

可用 Widget 类型：
- DataTable: 数据表格，data: { columns: string[], rows: any[][] }
- MetricCard: 指标卡片，data: { metrics: [{ label, value, unit?, icon?, trend? }] }
- MarkdownText: 富文本，data: { content: "markdown 文本" }
- ComparisonGrid: 对比网格，data: { items: [{ name, image?, specs: { k: v } }] }
- InfoCard: 信息卡片，data: { title, icon?, content, attributes?: [{ label, value }] }
- TimelineView: 时间线，data: { events: [{ time, title, desc? }] }`;

    // 注入 Task State
    if (state) {
      prompt += `

当前任务状态：
- 已完成: ${state.completedItems.join('、') || '无'}
- 当前阶段: ${state.currentPhase || '未指定'}
- 待完成: ${state.pendingItems.join('、') || '无'}
- 上下文摘要: ${state.contextSummary || '无'}

请基于任务状态规划本次帧的内容。优先处理"当前阶段"相关的内容。`;
    }

    // 注入当前帧上下文
    if (currentFrame) {
      prompt += `

当前帧上下文（第 ${currentFrame.index} 帧）：
- 标题: ${currentFrame.title}
- Widget 数: ${currentFrame.widgets.length}
- 可选动作: ${currentFrame.actions.map(a => a.label).join(' / ')}`;
    }

    // 重新生成的特殊提示
    if (isRebuild) {
      prompt += `

⚠️ 本次为重新生成当前帧。请基于当前任务状态和原始触发条件，重新构建这一帧的内容。可以改进布局、补充数据或优化呈现方式。`;
    } else if (currentFrame) {
      prompt += `

用户将基于当前帧进行交互，请根据交互内容生成下一帧。`;
    }

    return prompt;
  }
}
```

### 6.2 State Manager — 任务状态管理

**文件**: `electron/task-workspace/state-manager.ts`

```typescript
export class StateManager {
  constructor(private db: sqlite3.Database) {}

  /**
   * 获取任务状态
   */
  async getState(taskId: string): Promise<TaskState | null> {
    const row = await this.db.get(
      `SELECT * FROM task_ws_states WHERE task_id = ?`,
      [taskId]
    );
    if (!row) return null;
    return {
      taskId: row.task_id,
      completedItems: JSON.parse(row.completed_items || '[]'),
      currentPhase: row.current_phase,
      pendingItems: JSON.parse(row.pending_items || '[]'),
      contextSummary: row.context_summary || '',
      updatedAt: row.updated_at,
    };
  }

  /**
   * 初始化任务状态（创建任务时调用）
   */
  async initState(taskId: string): Promise<void> {
    await this.db.run(
      `INSERT INTO task_ws_states (task_id, completed_items, current_phase, pending_items, context_summary, updated_at)
       VALUES (?, '[]', NULL, '[]', '', ?)`,
      [taskId, new Date().toISOString()]
    );
  }

  /**
   * 更新任务状态（Agent 每次生成帧后调用）
   */
  async updateState(taskId: string, state: {
    completedItems?: string[];
    currentPhase?: string | null;
    pendingItems?: string[];
    contextSummary?: string;
  }): Promise<void> {
    const existing = await this.getState(taskId);
    const merged = {
      completed_items: JSON.stringify(state.completedItems ?? existing?.completedItems ?? []),
      current_phase: state.currentPhase !== undefined ? state.currentPhase : (existing?.currentPhase ?? null),
      pending_items: JSON.stringify(state.pendingItems ?? existing?.pendingItems ?? []),
      context_summary: state.contextSummary ?? existing?.contextSummary ?? '',
      updated_at: new Date().toISOString(),
    };

    await this.db.run(
      `UPDATE task_ws_states SET completed_items = ?, current_phase = ?, pending_items = ?, context_summary = ?, updated_at = ?
       WHERE task_id = ?`,
      [merged.completed_items, merged.current_phase, merged.pending_items, merged.context_summary, merged.updated_at, taskId]
    );
  }
}
```

### 6.3 Frame Validator — 布局校验

**文件**: `electron/task-workspace/frame-validator.ts`

```typescript
const VALID_WIDGET_TYPES = new Set([
  'DataTable', 'MetricCard', 'MarkdownText',
  'ComparisonGrid', 'InfoCard', 'TimelineView',
]);

const MAX_WIDGETS_PER_FRAME = 12;
const MAX_DATA_SIZE_KB = 512; // 单帧数据上限（比 Live Card 大，因为是完整界面）

export class FrameValidator {
  validate(frame: unknown): { valid: boolean; errors: string[] } {
    const errors: string[] = [];
    const f = frame as any;

    if (typeof f.title !== 'string' || !f.title.trim()) {
      errors.push('title 必填且为非空字符串');
    }

    if (!Array.isArray(f.widgets) || f.widgets.length === 0) {
      errors.push('widgets 必填且为非空数组');
    } else {
      if (f.widgets.length > MAX_WIDGETS_PER_FRAME) {
        errors.push(`Widget 数量不能超过 ${MAX_WIDGETS_PER_FRAME}（当前 ${f.widgets.length}）`);
      }
      for (const [i, w] of f.widgets.entries()) {
        if (!VALID_WIDGET_TYPES.has(w.type)) {
          errors.push(`widgets[${i}].type "${w.type}" 不合法`);
        }
        if (!w.data || typeof w.data !== 'object') {
          errors.push(`widgets[${i}].data 必填且为对象`);
        }
      }
    }

    // 数据大小校验
    const size = JSON.stringify(f).length;
    if (size > MAX_DATA_SIZE_KB * 1024) {
      errors.push(`帧数据大小不能超过 ${MAX_DATA_SIZE_KB}KB（当前 ${Math.round(size / 1024)}KB）`);
    }

    // actions 校验（可选）
    if (f.actions && Array.isArray(f.actions)) {
      for (const [i, a] of f.actions.entries()) {
        if (typeof a.id !== 'string' || typeof a.label !== 'string') {
          errors.push(`actions[${i}] 缺少 id 或 label`);
        }
      }
    }

    return { valid: errors.length === 0, errors };
  }
}
```

### 6.4 Agent 工具设计

**文件**: `electron/task-workspace/agent-tools.ts`

注册 2 个工具：`task_ws_render_frame`（生成帧）和 `task_ws_update_state`（更新任务状态）。Agent 每次响应必须先调用 render_frame 生成帧，再调用 update_state 更新任务状态。

```typescript
{
  definition: {
    type: 'function',
    function: {
      name: 'task_ws_render_frame',
      description:
        '生成 Task Workspace 的下一帧界面。每次响应必须调用此工具。\n' +
        '一帧 = 一个完整的界面快照，包含标题、Widget 布局、可交互按钮。\n' +
        '用户可通过点击按钮或输入指令与你交互，生成下一帧。\n\n' +
        '设计原则：\n' +
        '- 一帧聚焦一个主题，不要堆砌过多信息\n' +
        '- 数据直接放在 widget.data 中，用户无需再查询\n' +
        '- 通过 actions 提供下一步操作的选项（HITL 按钮组）\n' +
        '- 如果用户意图不明确，用 actions 提供分支选择',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: '帧标题（简洁，如"青岛机票信息"）' },
          subtitle: { type: 'string', description: '帧副标题（可选，补充说明）' },
          icon: { type: 'string', description: '帧图标（单个 emoji，如 ✈️🌊📊）' },
          widgets: {
            type: 'array',
            description: 'Widget 布局数组，按从上到下顺序排列',
            items: {
              type: 'object',
              properties: {
                type: {
                  type: 'string',
                  enum: ['DataTable', 'MetricCard', 'MarkdownText', 'ComparisonGrid', 'InfoCard', 'TimelineView'],
                  description: 'Widget 类型',
                },
                title: { type: 'string', description: 'Widget 标题（显示在 Widget 上方，可选）' },
                data: {
                  type: 'object',
                  description:
                    'Widget 数据，结构因 type 而异：\n' +
                    'DataTable: { columns: string[], rows: any[][], cellRenderers? }\n' +
                    'MetricCard: { metrics: [{ label, value, unit?, icon?, trend?, trendValue? }] }\n' +
                    'MarkdownText: { content: "markdown 文本", mode?: "full"|"preview" }\n' +
                    'ComparisonGrid: { items: [{ name, image?, highlight?, specs: { k: v } }] }\n' +
                    'InfoCard: { title, icon?, content, attributes?: [{ label, value }], cover? }\n' +
                    'TimelineView: { events: [{ time, title, desc?, icon? }], direction?: "vertical"|"horizontal" }',
                },
                colSpan: { type: 'number', description: '占据的列数（1-12，默认12即整行）' },
              },
              required: ['type', 'data'],
            },
          },
          actions: {
            type: 'array',
            description: '可交互按钮列表。用户点击后会触发下一帧生成。如果任务完成，提供"任务完成"按钮',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', description: '动作 ID（如 "query_hotel"）' },
                label: { type: 'string', description: '按钮文本（如"查询酒店"）' },
                variant: { type: 'string', enum: ['default', 'primary', 'danger'], description: '按钮样式' },
                icon: { type: 'string', description: 'emoji 图标' },
              },
              required: ['id', 'label'],
            },
          },
          agentNote: {
            type: 'string',
            description: '给用户的补充说明（会显示在帧底部，引导用户下一步操作）',
          },
        },
        required: ['title', 'widgets'],
      },
    },
  },
  execute: async (args, ctx) => {
    const { taskId } = ctx;

    // 1. 校验
    const { valid, errors } = validator.validate(args);
    if (!valid) {
      return `帧布局校验失败: ${errors.join('; ')}`;
    }

    // 2. 获取当前任务信息
    const task = await taskManager.getTask(taskId);
    if (!task) {
      return `任务不存在: ${taskId}`;
    }

    // 3. 生成帧 ID 并写入数据库
    const frameId = randomUUID();
    const newIndex = task.frameCount + 1;
    const triggerMessage = ctx.triggerMessage || task.description;
    const triggerType = ctx.triggerType || 'task_init';

    await db.run(
      `INSERT INTO task_ws_frames (id, task_id, index, title, subtitle, icon, widgets, actions, trigger_message, trigger_type, agent_note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        frameId, taskId, newIndex,
        args.title, args.subtitle ?? null, args.icon ?? null,
        JSON.stringify(args.widgets),
        JSON.stringify(args.actions ?? []),
        triggerMessage, triggerType,
        args.agentNote ?? null,
        new Date().toISOString(),
      ]
    );

    // 4. 更新任务的 current_frame_id 和 frame_count
    await db.run(
      `UPDATE task_ws_tasks SET current_frame_id = ?, frame_count = ?, updated_at = ? WHERE id = ?`,
      [frameId, newIndex, new Date().toISOString(), taskId]
    );

    // 5. 通知渲染进程
    notifyFrameRendered(taskId, frameId);

    return `已生成第 ${newIndex} 帧「${args.title}」`;
  },
}
```

**第二个工具：task_ws_update_state**

```typescript
{
  definition: {
    type: 'function',
    function: {
      name: 'task_ws_update_state',
      description:
        '更新任务状态。生成帧后必须调用此工具，记录任务当前的完成进度和下一步计划。\n' +
        '这是 Agent 的"记忆"，后续帧的生成将基于此状态进行规划。',
      parameters: {
        type: 'object',
        properties: {
          completedItems: {
            type: 'array',
            items: { type: 'string' },
            description: '已完成的事项列表（如 ["天气查询", "景点整理"]）',
          },
          currentPhase: {
            type: 'string',
            description: '当前正在进行的工作阶段（如"酒店筛选"）。如果任务已完成，设为 null',
          },
          pendingItems: {
            type: 'array',
            items: { type: 'string' },
            description: '待完成的事项列表（如 ["交通规划", "行程安排"]）',
          },
          contextSummary: {
            type: 'string',
            description: '任务进展的简要概述（1-3 句话），供下一轮规划使用',
          },
        },
        required: ['completedItems', 'currentPhase', 'pendingItems'],
      },
    },
  },
  execute: async (args, ctx) => {
    const { taskId } = ctx;
    await stateManager.updateState(taskId, {
      completedItems: args.completedItems,
      currentPhase: args.currentPhase,
      pendingItems: args.pendingItems,
      contextSummary: args.contextSummary ?? '',
    });
    return `任务状态已更新：已完成 ${args.completedItems.length} 项，当前阶段「${args.currentPhase || '无'}」，待完成 ${args.pendingItems.length} 项`;
  },
}
```

### 6.5 Action Router — 按钮动作路由

**文件**: `electron/task-workspace/action-router.ts`

```typescript
export class ActionRouter {
  constructor(
    private db: sqlite3.Database,
    private runner: TaskWorkspaceAgentRunner,
    private taskManager: TaskManager,
  ) {}

  /**
   * 处理用户点击帧按钮的动作
   */
  async route(taskId: string, frameId: string, actionId: string): Promise<void> {
    // 1. 查询帧信息
    const frame = await this.getFrame(frameId);
    if (!frame) {
      throw new Error(`帧不存在: ${frameId}`);
    }

    // 2. 查找按钮 label
    const actions = JSON.parse(frame.actions);
    const action = actions.find((a: any) => a.id === actionId);
    if (!action) {
      throw new Error(`动作不存在: ${actionId}`);
    }

    // 3. 特殊动作处理：任务完成
    if (actionId === 'finish' || actionId === 'task_complete') {
      await this.taskManager.completeTask(taskId);
      notifyTaskCompleted(taskId);
      return;
    }

    // 4. 构造触发消息
    const triggerMessage = `[用户操作] 在第 ${frame.index} 帧中点击了「${action.label}」按钮\n` +
      `当前帧标题: ${frame.title}\n` +
      `请根据此操作生成下一帧。`;

    // 5. 启动 Agent Loop 生成下一帧
    await this.runner.run({
      taskId,
      triggerMessage,
      triggerType: 'button',
      currentFrameContext: frame,
    });
  }

  /**
   * 处理用户文本输入的新需求
   */
  async handleTextInput(taskId: string, text: string): Promise<void> {
    const task = await this.taskManager.getTask(taskId);
    if (!task) throw new Error(`任务不存在: ${taskId}`);

    // 获取当前帧作为上下文
    const currentFrame = task.current_frame_id
      ? await this.getFrame(task.current_frame_id)
      : undefined;

    await this.runner.run({
      taskId,
      triggerMessage: text,
      triggerType: 'text_input',
      currentFrameContext: currentFrame,
    });
  }

  /**
   * 处理用户"重新生成当前帧"的请求
   */
  async rebuildFrame(taskId: string): Promise<void> {
    await this.runner.rebuildCurrentFrame(taskId);
  }
}
```

---

## 七、UI 设计

### 7.1 任务列表页

**文件**: `src/components/task-workspace/TaskList.vue`

```
┌─────────────────────────────────────────────────┐
│  任务空间                          [+ 创建任务] │
├─────────────────────────────────────────────────┤
│  进行中 (2)                                      │
│  ┌─────────────────┐  ┌─────────────────┐      │
│  │ 🌊 青岛旅行攻略  │  │ 📊 销售数据报告  │      │
│  │ 3 帧 · 2分钟前  │  │ 5 帧 · 1小时前  │      │
│  │ [继续] [归档]   │  │ [继续] [归档]   │      │
│  └─────────────────┘  └─────────────────┘      │
│                                                  │
│  已完成 (1)                                      │
│  ┌─────────────────┐                            │
│  │ 📝 周报模板     │                            │
│  │ 8 帧 · 昨天    │                            │
│  │ [查看] [删除]   │                            │
│  └─────────────────┘                            │
└─────────────────────────────────────────────────┘
```

### 7.2 任务工作台

**文件**: `src/components/task-workspace/TaskWorkspace.vue`

```
┌─────────────────────────────────────────────────┐
│  ← 返回   🌊 青岛旅行攻略   [归档]              │
├─────────────────────────────────────────────────┤
│  📋 任务状态                                     │
│  ✅ 天气查询  ✅ 景点整理  ✅ 特色美食            │
│  🔄 酒店筛选  ⬜ 交通规划  ⬜ 行程安排            │
├─────────────────────────────────────────────────┤
│                                                  │
│  ┌─────────────────────────────────────────┐   │
│  │  ✈️ 青岛机票信息 - 第 2 帧                │   │
│  │  7月3日出发 · 多平台比价                 │   │
│  ├─────────────────────────────────────────┤   │
│  │                                          │   │
│  │  ┌─────────────────────────────────┐    │   │
│  │  │  7月3日机票信息                  │    │   │
│  │  │  ┌────┬─────┬─────┬────┬────┐  │    │   │
│  │  │  │航班│出发 │到达 │价格│航司│  │    │   │
│  │  │  ├────┼─────┼─────┼────┼────┤  │    │   │
│  │  │  │CA  │08:00│10:15│¥680│国航│  │    │   │
│  │  │  │MU  │14:30│16:45│¥520│东航│  │    │   │
│  │  │  │CZ  │20:00│22:20│¥450│南航│  │    │   │
│  │  │  └────┴─────┴─────┴────┴────┘  │    │   │
│  │  └─────────────────────────────────┘    │   │
│  │                                          │   │
│  ├─────────────────────────────────────────┤   │
│  │  💡 找到3个航班，南航CZ3852性价比最高。  │   │
│  │     是否继续查询酒店？                   │   │
│  ├─────────────────────────────────────────┤   │
│  │  [继续查询酒店]  [返回总览]             │   │
│  └─────────────────────────────────────────┘   │
│                                                  │
├─────────────────────────────────────────────────┤
│  [◀ 上一帧]  [2/3]  [下一帧 ▶]  [🔄 重新生成]  │
│  ┌─────────────────────────────────────────┐   │
│  │  输入新需求...                    [发送] │   │
│  └─────────────────────────────────────────┘   │
└─────────────────────────────────────────────────┘
```

**关键交互**：
- 顶部：返回按钮 + 任务标题 + 归档按钮
- 中部：当前帧渲染区（FrameRenderer）
- 底部：帧翻页器 + 指令输入框
- 帧生成中：显示加载动画（非流式，整帧生成后一次性渲染）

### 7.3 FrameRenderer.vue — 帧渲染组件

```vue
<script setup lang="ts">
import { computed } from 'vue';
import type { Frame, WidgetPlacement, CardAction } from '../../task-workspace/types';
import { taskWorkspaceWidgetRegistry } from '../../task-workspace/widget-registry';

const props = defineProps<{
  frame: Frame;
}>();

const emit = defineEmits<{
  (e: 'action', actionId: string): void;
}>();

/** 解析 Widget 组件（从 Task Workspace 专用 Registry 查找） */
function resolveWidget(type: string) {
  return taskWorkspaceWidgetRegistry.get(type);
}
</script>

<template>
  <div class="task-workspace-frame">
    <!-- 帧头部 -->
    <div class="frame-header">
      <span v-if="frame.icon" class="frame-icon">{{ frame.icon }}</span>
      <div class="frame-titles">
        <h3 class="frame-title">{{ frame.title }}</h3>
        <p v-if="frame.subtitle" class="frame-subtitle">{{ frame.subtitle }}</p>
      </div>
      <span class="frame-index">第 {{ frame.index }} 帧</span>
    </div>

    <!-- Widget 渲染区 -->
    <div class="frame-body">
      <div
        v-for="(widget, idx) in frame.widgets"
        :key="idx"
        class="frame-widget"
        :style="{ gridColumn: `span ${widget.colSpan || 12}` }"
      >
        <div v-if="widget.title" class="widget-title">{{ widget.title }}</div>
        <component
          v-if="resolveWidget(widget.type)"
          :is="resolveWidget(widget.type)"
          v-bind="widget.data"
        />
        <div v-else class="widget-fallback">
          Widget "{{ widget.type }}" 未注册
        </div>
      </div>
    </div>

    <!-- Agent 补充说明 -->
    <div v-if="frame.agentNote" class="frame-note">
      💡 {{ frame.agentNote }}
    </div>

    <!-- 交互按钮区 -->
    <div v-if="frame.actions && frame.actions.length > 0" class="frame-actions">
      <button
        v-for="action in frame.actions"
        :key="action.id"
        :class="`btn-${action.variant || 'default'}`"
        @click="emit('action', action.id)"
      >
        <span v-if="action.icon" class="btn-icon">{{ action.icon }}</span>
        {{ action.label }}
      </button>
    </div>
  </div>
</template>
```

---

## 八、IPC 通道扩展

### 8.1 新增 `window.electron.taskWorkspace` 命名空间

**文件**: `electron/preload.ts`

```typescript
taskWorkspace: {
  // ── 任务管理 ──
  createTask: (title: string, description: string): Promise<{ taskId: string }> =>
    ipcRenderer.invoke('task-workspace:create-task', { title, description }),

  listTasks: (status?: 'active' | 'completed' | 'archived'): Promise<Task[]> =>
    ipcRenderer.invoke('task-workspace:list-tasks', { status }),

  deleteTask: (taskId: string): Promise<void> =>
    ipcRenderer.invoke('task-workspace:delete-task', { taskId }),

  completeTask: (taskId: string): Promise<void> =>
    ipcRenderer.invoke('task-workspace:complete-task', { taskId }),

  archiveTask: (taskId: string): Promise<void> =>
    ipcRenderer.invoke('task-workspace:archive-task', { taskId }),

  // ── 帧管理 ──
  startTask: (taskId: string): Promise<void> =>
    ipcRenderer.invoke('task-workspace:start-task', { taskId }),

  getFrames: (taskId: string): Promise<Frame[]> =>
    ipcRenderer.invoke('task-workspace:get-frames', { taskId }),

  getFrame: (frameId: string): Promise<Frame | null> =>
    ipcRenderer.invoke('task-workspace:get-frame', { frameId }),

  setCurrentFrame: (taskId: string, frameId: string): Promise<void> =>
    ipcRenderer.invoke('task-workspace:set-current-frame', { taskId, frameId }),

  // ── 交互 ──
  clickAction: (taskId: string, frameId: string, actionId: string): Promise<void> =>
    ipcRenderer.invoke('task-workspace:click-action', { taskId, frameId, actionId }),

  sendCommand: (taskId: string, text: string): Promise<void> =>
    ipcRenderer.invoke('task-workspace:send-command', { taskId, text }),

  rebuildFrame: (taskId: string): Promise<void> =>
    ipcRenderer.invoke('task-workspace:rebuild-frame', { taskId }),

  // ── 任务状态 ──
  getState: (taskId: string): Promise<TaskState | null> =>
    ipcRenderer.invoke('task-workspace:get-state', { taskId }),

  // ── 事件监听（主进程 → 渲染进程） ──
  onFrameRendered: (cb: (taskId: string, frameId: string) => void) => {
    const handler = (_e: any, taskId: string, frameId: string) => cb(taskId, frameId);
    ipcRenderer.on('task-workspace:frame-rendered', handler);
    return () => ipcRenderer.off('task-workspace:frame-rendered', handler);
  },
  onTaskCompleted: (cb: (taskId: string) => void) => {
    const handler = (_e: any, taskId: string) => cb(taskId);
    ipcRenderer.on('task-workspace:task-completed', handler);
    return () => ipcRenderer.off('task-workspace:task-completed', handler);
  },
  onError: (cb: (taskId: string, error: string) => void) => {
    const handler = (_e: any, taskId: string, error: string) => cb(taskId, error);
    ipcRenderer.on('task-workspace:error', handler);
    return () => ipcRenderer.off('task-workspace:error', handler);
  },

  // ── 工具启用控制 ──
  setToolsEnabled: (enabled: boolean): Promise<void> =>
    ipcRenderer.invoke('task-workspace:set-tools-enabled', { enabled }),
},
```

---

## 九、ToolDefinition 注册

### 9.1 工具定义

**文件**: `src/tools/task-workspace/index.ts`

```typescript
import type { ToolDefinition } from '../../toolbox/types';

export const taskWorkspaceTool: ToolDefinition = {
  id: 'task-workspace',
  name: '任务空间',
  description: '任务驱动的任务空间，Agent 生成帧序列界面，弱对话重交互',
  category: 'other',
  version: '1.0.0',
  isPremium: false,

  sidebar: {
    id: 'task-workspace',
    icon: 'LayoutDashboard',  // lucide 图标
    label: '任务空间',
    order: 90,  // 排在 aaa-runtime 之前
    component: 'TaskWorkspace',
  },

  agentFunctions: [
    // task_ws_render_frame 的定义（与主进程对齐）
  ],

  agentHandlers: {},  // 全部走后端 DynamicAgentToolRegistry

  onEnable: async () => {
    await window.electron.taskWorkspace.setToolsEnabled(true);
  },

  onDisable: async () => {
    await window.electron.taskWorkspace.setToolsEnabled(false);
  },
};
```

### 9.2 注册到 Toolbox

**文件**: `src/toolbox/register.ts`

```typescript
import { taskWorkspaceTool } from '../tools/task-workspace';

export function registerAllTools() {
  const store = useToolboxStore();
  store.registerTools([
    // ... 现有工具
    aaaRuntimeTool,
    taskWorkspaceTool,  // 新增
  ]);
}
```

### 9.3 主进程工具注册

**文件**: `electron/extension-tools/task-workspace.ts`

```typescript
import { dynamicToolRegistry } from '../toolbox-service';
import { initTaskWorkspaceService } from '../task-workspace';

export async function registerTaskWorkspaceTools(db: sqlite3.Database) {
  // 初始化 Task Workspace 服务（含 Agent 工具注册、IPC handler）
  await initTaskWorkspaceService(db);
}
```

在 `electron/main.ts` 中调用：

```typescript
app.whenReady().then(async () => {
  const db = initDB();
  // ... 现有初始化
  await initAAARuntime(db);
  await registerTaskWorkspaceTools(db);  // 新增
  createWindow();
});
```

---

## 十、安全与限制

### 10.1 资源限制

| 限制项 | 阈值 | 防护点 |
|---|---|---|
| 单帧 Widget 数量 | ≤ 12 | 防止 Agent 生成超复杂布局 |
| 单帧数据大小 | ≤ 512KB | 防止数据库膨胀 |
| 单任务帧数 | ≤ 100 | 防止任务无限循环 |
| Agent Loop 最大轮次 | 5 | 防止 Agent 死循环 |
| 并发任务数 | ≤ 3 | 防止资源耗尽 |

### 10.2 Agent 工具启用控制

- Task Workspace 工具默认**不启用**，用户需在 ToolboxManager 中手动开启
- 工具未启用时，侧边栏无"任务空间"入口
- 符合 Toolbox 架构的"渐进增强"原则

### 10.3 XSS 防护

- Agent 提供的 `widget.data` 仅作为 Widget props 传入，不直接渲染为 HTML
- Text Widget 内部使用 `v-html` 渲染 Markdown 时，复用 `markdown-it` 安全配置
- 按钮 `label` 使用 `{{ }}` 文本插值，不解析 HTML

### 10.4 数据隔离

- 每个任务独立，帧数据不跨任务可见
- 任务删除时级联删除所有帧（`ON DELETE CASCADE`）
- Agent Loop 上下文不跨任务共享

---

## 十一、改造影响评估

### 11.1 需修改的现有文件

| 文件 | 改动范围 | 改动说明 |
|---|---|---|
| [preload.ts](file:///d:/project/kikoai_plus/electron/preload.ts) | 小 | 新增 `window.electron.taskWorkspace` 命名空间 |
| [main.ts](file:///d:/project/kikoai_plus/electron/main.ts) | 小 | 启动时调用 `registerTaskWorkspaceTools(db)` |
| [register.ts](file:///d:/project/kikoai_plus/src/toolbox/register.ts) | 小 | 注册 `taskWorkspaceTool` |
| [db.ts](file:///d:/project/kikoai_plus/electron/db.ts) | 小 | schema 中追加 2 张表 |
| [Sidebar.vue](file:///d:/project/kikoai_plus/src/components/Sidebar.vue) | 无改动 | 动态菜单自动加载（Toolbox 机制） |
| [App.vue](file:///d:/project/kikoai_plus/src/App.vue) | 无改动 | 动态组件加载（Toolbox 机制） |
| **ChatWindow.vue** | **无改动** | **完全独立，零侵入** |

### 11.2 新增文件

| 文件 | 说明 |
|---|---|
| `src/task-workspace/types.ts` | Task / Frame / WidgetPlacement 等类型定义 |
| `src/task-workspace/widget-registry.ts` | Task Workspace 专用 Widget Registry（独立于 AAA Runtime） |
| `src/components/task-workspace/TaskWorkspace.vue` | 主容器（任务列表/工作台切换） |
| `src/components/task-workspace/TaskList.vue` | 任务列表页 |
| `src/components/task-workspace/TaskWorkspace.vue` | 任务工作台 |
| `src/components/task-workspace/TaskCreator.vue` | 任务创建弹窗 |
| `src/components/task-workspace/FrameRenderer.vue` | 帧渲染组件 |
| `src/components/task-workspace/widgets/DataTable.vue` | 数据表格 Widget（`{ columns, rows }`） |
| `src/components/task-workspace/widgets/MetricCard.vue` | 指标卡片 Widget（`{ metrics }`） |
| `src/components/task-workspace/widgets/MarkdownText.vue` | 富文本 Widget（`{ content }`） |
| `src/components/task-workspace/widgets/ComparisonGrid.vue` | 对比网格 Widget（`{ items }`） |
| `src/components/task-workspace/widgets/InfoCard.vue` | 信息卡片 Widget（`{ title, content }`） |
| `src/components/task-workspace/widgets/TimelineView.vue` | 时间线 Widget（`{ events }`） |
| `src/tools/task-workspace/index.ts` | ToolDefinition |
| `electron/task-workspace/types.ts` | 后端类型定义 |
| `electron/task-workspace/index.ts` | initTaskWorkspaceService 主入口 |
| `electron/task-workspace/task-manager.ts` | TaskManager（任务 CRUD） |
| `electron/task-workspace/frame-manager.ts` | FrameManager（帧 CRUD） |
| `electron/task-workspace/state-manager.ts` | StateManager（任务状态 CRUD） |
| `electron/task-workspace/frame-validator.ts` | FrameValidator |
| `electron/task-workspace/agent-runner.ts` | TaskWorkspaceAgentRunner（独立 Agent Loop） |
| `electron/task-workspace/action-router.ts` | ActionRouter（按钮/文本路由） |
| `electron/task-workspace/agent-tools.ts` | Agent 工具定义与执行器 |

### 11.3 不受影响的模块

- **ChatWindow.vue** — 完全独立，零侵入（解决了之前 Live Card 方案的核心痛点）
- `electron/aaa-runtime/*` — 完全独立
- `electron/llm.ts` — 不复用 ChatWindow 的 LLM Loop
- `electron/history.ts` — Task Workspace 不写入 history 表
- `src/aaa-runtime/*` — 完全独立
- `src/widgets/*` — 完全不被引用，零影响（Task Workspace 使用独立的 Widget 库）

---

## 十二、Widget 适配性分析与策略

### 12.1 问题背景：数据契约差异

经过对现有 10 个 View Widget 源码的逐行审查，发现一个核心矛盾：

| 维度 | AAA Runtime Widget | Task Workspace 帧数据 |
|---|---|---|
| 数据来源 | 数据库查询的 `rows: Record<string, any>[]` | Agent 生成的快照 JSON |
| 字段定义 | `fields: FieldDef[]`（含 type/label/options 等元信息） | 无 FieldDef，数据结构由 Agent 按 Widget 类型约定 |
| 取值方式 | `row[field.id]` 按字段 ID 取值 | 直接使用 Agent 提供的字段（如 `item.title`、`metric.value`） |
| 聚合计算 | 前端 JS 按 `StatisticsConfig` 聚合（[Statistics.vue:34-54](file:///d:/project/kikoai_plus/src/widgets/views/Statistics.vue#L34-L54)） | Agent 已算好，前端直接渲染 |

**结论**：两者数据契约不兼容，不能简单地"直接复用"。

### 12.2 现有 Widget 逐个评估

| Widget | 适配性 | 原因 |
|---|---|---|
| **Table** | ❌ 不适配 | props 要求 `rows + fields: FieldDef[]`，按 `row[field.id]` 取值（[Table.vue:21-42](file:///d:/project/kikoai_plus/src/widgets/views/Table.vue#L21-L42)）；Task Workspace 帧数据是 `{ columns: string[], rows: any[][] }`，无 FieldDef |
| **Statistics** | ❌ 不适配 | props 要求 `rows + fields + statistics: StatisticsConfig[]`，前端聚合计算（[Statistics.vue:15-22](file:///d:/project/kikoai_plus/src/widgets/views/Statistics.vue#L15-L22)）；Task Workspace 帧数据是已算好的 `{ metrics: [{ label, value }] }` |
| **Chart** | ❌ 不适配 | 同 Statistics，props 要求 `rows + fields + statistics`，前端聚合（[Chart.vue:13-24](file:///d:/project/kikoai_plus/src/widgets/views/Chart.vue#L13-L24)）；Task Workspace 帧数据是 `{ chartType, series, labels }` |
| **Gallery** | ❌ 不适配 | props 要求 `rows + fields + titleField + coverField`，按 `row[titleFieldId]` 取值（[Gallery.vue:13-30](file:///d:/project/kikoai_plus/src/widgets/views/Gallery.vue#L13-L30)）；Task Workspace 帧数据是 `{ items: [{ title, image, desc }] }` |
| **Kanban** | ❌ 不适配 | props 要求 `rows + fields + groupField`，依赖 `field.options` 获取列定义（[Kanban.vue:14-29](file:///d:/project/kikoai_plus/src/widgets/views/Kanban.vue#L14-L29)）；Task Workspace 场景下 Agent 可直接提供分组好的数据 |
| **Timeline** | ❌ 不适配 | props 要求 `rows + fields + timeField`，按 `row[timeField]` 取值排序（[Timeline.vue:13-26](file:///d:/project/kikoai_plus/src/widgets/views/Timeline.vue#L13-L26)）；Task Workspace 帧数据是 `{ events: [{ time, title, desc }] }` |
| **Form** | ⚠️ 不需要 | props 要求 `schema: SchemaDef`（[Form.vue:14-25](file:///d:/project/kikoai_plus/src/widgets/views/Form.vue#L14-L25)），Task Workspace 帧是只读展示不是编辑表单 |
| **Toolbar** | ✅ 可复用 | 声明式 `actions: ToolbarAction[]`，无数据绑定（[Toolbar.vue:26-35](file:///d:/project/kikoai_plus/src/widgets/views/Toolbar.vue#L26-L35)），但 Task Workspace 的 HITL 按钮组已在 FrameRenderer 内部实现，不需要单独引入 |
| **SearchBar** | ⚠️ 不需要 | 纯 UI 控件无数据绑定，但 Task Workspace 帧是冻结快照，无搜索场景 |
| **Pagination** | ⚠️ 不需要 | Task Workspace 有自己的帧翻页器，不需要数据分页 |

**汇总**：10 个现有 View Widget 中，**0 个能直接用于 Task Workspace 的数据渲染**。Toolbar 虽然可复用但 Task Workspace 不需要它（按钮逻辑已在 FrameRenderer 内置），其余要么数据契约不匹配，要么场景不需要。

### 12.3 二次封装影响评估

针对 4 个不适配的 Widget（Table/Statistics/Chart/Gallery），评估三种封装方案：

#### 方案 A：原 Widget 内部加兼容层

在 [Table.vue](file:///d:/project/kikoai_plus/src/widgets/views/Table.vue) 内部判断：如果传入的是 `{ columns, rows }` 格式，转换为内部 `rows + fields` 格式。

| 维度 | 评估 |
|---|---|
| AAA Runtime 影响 | ❌ **有负向影响**。Table.vue 是 AAA Runtime 核心 Widget，增加分支判断违反单一职责，引入 bug 风险 |
| 代码清晰度 | ❌ 一个组件服务两套数据契约，维护成本高 |
| 信息完整性 | ❌ FieldDef 的 type（boolean/enum/date）用于格式化（[Table.vue:64-74](file:///d:/project/kikoai_plus/src/widgets/views/Table.vue#L64-L74)），Task Workspace 的 columns 只有字符串，格式化能力丢失 |

#### 方案 B：创建 Wrapper 组件

新建 `TableAdapter.vue`，内部把 `{ columns, rows }` 转换为 `{ rows: Record[], fields: FieldDef[] }`，渲染原 Table.vue。

| 维度 | 评估 |
|---|---|
| AAA Runtime 影响 | ✅ 零影响，不动原 Widget |
| 信息完整性 | ❌ 转换时只能伪造 FieldDef（type 统一设为 string），丢失类型格式化能力 |
| 场景适配 | ❌ Table.vue 内置了 edit/delete/customActions 等行操作按钮（[Table.vue:221-238](file:///d:/project/kikoai_plus/src/widgets/views/Table.vue#L221-L238)），Task Workspace 不需要这些，Wrapper 无法屏蔽 |
| 维护成本 | ⚠️ 每个不适配 Widget 都要写一个 Adapter，且 Adapter 与原 Widget 强耦合 |

#### 方案 C：直接新建专用 Widget ✅ 推荐

新建 `DataTable.vue`，props 直接是 `{ columns: string[], rows: any[][] }`，完全独立。

| 维度 | 评估 |
|---|---|
| AAA Runtime 影响 | ✅ 零影响 |
| 场景适配 | ✅ 可针对 Task Workspace 场景优化（支持单元格 emoji/图片/链接、无行操作按钮） |
| 代码清晰度 | ✅ 每个 Widget 只服务一种数据契约 |
| 维护成本 | ✅ 独立演进，不互相牵制 |

**结论：不建议二次封装，直接新建 Task Workspace 专用 Widget。**

理由：
1. 方案 A 污染 AAA Runtime 核心 Widget，有负向影响，违反"不破坏架构"原则
2. 方案 B 虽然不污染原 Widget，但信息丢失严重，且无法屏蔽原 Widget 的 CRUD 专属能力（行操作按钮/编辑/删除）
3. 方案 C 零影响、场景适配最优、职责清晰
4. 两个场景的 Widget 演进方向本质不同：AAA Runtime Widget 会越来越强化 CRUD 能力（列宽调整/ inline edit/虚拟滚动），Task Workspace Widget 会越来越强化展示能力（富文本/多媒体/动画），复用反而互相拖累

### 12.4 Widget Registry 分离策略

#### 错用风险分析

如果 AAA Runtime 和 Task Workspace 共用一个 `widgetRegistry`，存在两类错用风险：

| 风险场景 | 触发条件 | 后果 |
|---|---|---|
| Task Workspace 误用 AAA Runtime Widget | Agent 生成帧时使用了 `type: "Table"`，FrameRenderer 从共用 Registry 查到 AAA Runtime 的 Table.vue，传入 `{ columns, rows }` 数据 | 渲染崩溃或空白（Table.vue 按 `row[field.id]` 取值，field 为空） |
| AAA Runtime 误用 Task Workspace Widget | 未来 Task Workspace 注册了 `DataTable`，AAA Runtime 的 layout.json 如果误配 `type: "DataTable"` | 同样崩溃（DataTable 期望 `{ columns, rows }`，AAA Runtime 传入 `rows + fields`） |

即使通过命名约定（如 `LA-Table`）区分，仍依赖人工纪律，不够健壮。

#### 分离方案

**Task Workspace 拥有独立的 Widget Registry，与 AAA Runtime 物理隔离。**

```typescript
// src/task-workspace/widget-registry.ts
class TaskWorkspaceWidgetRegistryImpl {
  private widgets = new Map<string, Component>();

  register(type: string, component: Component): void {
    this.widgets.set(type, component);
  }

  get(type: string): Component | null {
    return this.widgets.get(type) ?? null;
  }

  listTypes(): string[] {
    return Array.from(this.widgets.keys());
  }
}

export const taskWorkspaceWidgetRegistry = new TaskWorkspaceWidgetRegistryImpl();
```

**分离后的共享层级**：

| 层级 | 共享方式 | 说明 |
|---|---|---|
| CSS 主题变量 | ✅ 共享 `var(--accent)` 等 | 保证视觉一致性，所有组件使用同一套 CSS 变量 |
| Widget Registry | ❌ 各自独立 | AAA Runtime 用 `widgetRegistry`，Task Workspace 用 `taskWorkspaceWidgetRegistry` |
| Vue 组件 | ❌ 各自独立 | Task Workspace 新建专用 Widget，不导入 `src/widgets/views/*` |
| 字段 Widget | ❌ 不共享 | Task Workspace 无编辑场景，不需要 13 个字段 Widget |

**零错用保证**：两个 Registry 完全隔离，FrameRenderer 只从 `taskWorkspaceWidgetRegistry` 查找组件，物理上不可能查到 AAA Runtime 的 Widget，反之亦然。

### 12.5 Task Workspace 专用 Widget 设计

基于 Task Workspace 的场景需求（天气/统计/对比/表格/图表/时间线/富文本/信息卡片），设计 6 个专用 Widget：

#### 12.5.1 DataTable — 数据表格

```typescript
// props 契约
interface DataTableProps {
  /** 列定义（只需列名，无需 FieldDef） */
  columns: string[];
  /** 行数据（二维数组，与 columns 按索引对应） */
  rows: any[][];
  /** 单元格渲染提示（可选，按列索引指定渲染方式） */
  cellRenderers?: Record<number, 'text' | 'emoji' | 'image' | 'link' | 'currency'>;
}
```

**与 AAA Runtime Table 的区别**：
- 无 FieldDef 依赖，columns 只是字符串数组
- 无行操作按钮（edit/delete/customActions），纯展示
- 支持 `cellRenderers` 提示，Agent 可指定某列渲染为 emoji/图片/链接/货币

#### 12.5.2 MetricCard — 指标卡片

```typescript
interface MetricCardProps {
  /** 指标列表 */
  metrics: Array<{
    label: string;
    value: string | number;
    unit?: string;
    icon?: string;       // emoji
    trend?: 'up' | 'down' | 'flat';
    trendValue?: string; // 如 "+12%"
  }>;
  /** 布局列数（默认 auto-fill） */
  columns?: number;
}
```

**与 AAA Runtime Statistics 的区别**：
- 数据是 Agent 已算好的 `metrics`，不需要前端聚合
- 支持 trend 趋势指示（涨/跌/平）
- 支持 icon 自定义

#### 12.5.3 MarkdownText — 富文本

```typescript
interface MarkdownTextProps {
  /** Markdown 文本 */
  content: string;
  /** 渲染模式：full 渲染为 HTML，preview 仅显示摘要 */
  mode?: 'full' | 'preview';
}
```

**场景**：景点介绍、美食推荐、攻略正文等需要富文本排版的场景。复用项目的 `markdown-it` 实例，安全配置与 ChatWindow 一致。

#### 12.5.4 ComparisonGrid — 对比网格

```typescript
interface ComparisonGridProps {
  /** 对比项列表 */
  items: Array<{
    name: string;
    image?: string;      // 图片 URL 或 emoji
    highlight?: boolean;  // 是否高亮（推荐项）
    specs: Record<string, string>; // 键值对规格
  }>;
}
```

**场景**：商品对比、方案对比、机型对比等。每个 item 一列，specs 的 key 作为行标签，value 作为单元格值。

#### 12.5.5 InfoCard — 信息卡片

```typescript
interface InfoCardProps {
  /** 卡片标题 */
  title: string;
  /** 卡片图标（emoji） */
  icon?: string;
  /** 主内容（Markdown） */
  content: string;
  /** 附加属性列表（键值对，显示在内容下方） */
  attributes?: Array<{ label: string; value: string }>;
  /** 封面图 */
  cover?: string;
}
```

**场景**：天气卡片、音乐卡片、电影卡片、单主题信息展示。一个 InfoCard 就是一个完整的信息单元。

#### 12.5.6 TimelineView — 时间线

```typescript
interface TimelineViewProps {
  /** 事件列表（Agent 已按时间排序） */
  events: Array<{
    time: string;
    title: string;
    desc?: string;
    icon?: string;
  }>;
  /** 方向：vertical（默认）或 horizontal */
  direction?: 'vertical' | 'horizontal';
}
```

**与 AAA Runtime Timeline 的区别**：
- 数据是 Agent 提供的 `events` 数组，不需要 `fields + timeField`
- Agent 已排序，前端不再排序
- 支持 horizontal 方向（旅行行程等横向时间线场景）

#### 12.5.7 Widget 总览

| Widget 类型 | 适用场景 | 数据来源 |
|---|---|---|
| `DataTable` | 表格数据（机票/景点/价格） | Agent 生成 `{ columns, rows }` |
| `MetricCard` | 统计指标（天气/KPI/评分） | Agent 生成 `{ metrics }` |
| `MarkdownText` | 富文本（攻略/介绍/说明） | Agent 生成 `{ content }` |
| `ComparisonGrid` | 多项对比（商品/方案） | Agent 生成 `{ items }` |
| `InfoCard` | 单主题卡片（天气/音乐/电影） | Agent 生成 `{ title, content, attributes }` |
| `TimelineView` | 时间线（行程/流程/事件） | Agent 生成 `{ events }` |

### 12.6 临时 → 持久化的转化路径

Task Workspace 任务完成后，用户可能希望将某一帧的数据持久化为 AAA 应用。例如：

- 旅行攻略任务的第 1 帧包含景点表格 → 转化为 AAA Runtime 的"景点管理"应用
- 销售报告任务的第 3 帧包含统计图表 → 转化为 AAA Runtime 的"销售数据"应用

**实现方式**：
1. TaskWorkspace 新增"保存为应用"按钮
2. 弹窗选择要保存的帧
3. 调用 `aaa_app_create` 工具，自动推导 schema（从帧的 Table widget 推导字段）和 layout（从帧的 widgets 推导视图）
4. 初始数据从帧的 widget.data 导入

---

## 十三、实施路线图

### Phase 1: MVP（v1.0）

**目标**：跑通"创建任务 → Agent 基于 State 规划并生成第一帧 → 用户交互 → 生成下一帧 → 翻页回看 → 重新生成当前帧"的完整闭环

1. 新建 `src/task-workspace/types.ts` — 类型定义（含 TaskState）
2. 新建 `src/task-workspace/widget-registry.ts` — Task Workspace 专用 Widget Registry
3. 新建 `electron/task-workspace/types.ts` — 后端类型
4. 新建 `electron/task-workspace/frame-validator.ts` — 布局校验
5. 新建 `electron/task-workspace/task-manager.ts` — 任务 CRUD
6. 新建 `electron/task-workspace/frame-manager.ts` — 帧 CRUD
7. 新建 `electron/task-workspace/state-manager.ts` — State Manager（状态 CRUD）
8. 新建 `electron/task-workspace/agent-runner.ts` — 独立 Agent Loop（含 Rebuild 逻辑）
9. 新建 `electron/task-workspace/agent-tools.ts` — `task_ws_render_frame` + `task_ws_update_state` 工具
10. 新建 `electron/task-workspace/action-router.ts` — 动作路由（含 rebuildFrame）
11. 新建 `electron/task-workspace/index.ts` — initTaskWorkspaceService
12. 改造 [preload.ts](file:///d:/project/kikoai_plus/electron/preload.ts) — 新增 IPC 命名空间
13. 改造 [main.ts](file:///d:/project/kikoai_plus/electron/main.ts) — 初始化调用
14. 改造 [db.ts](file:///d:/project/kikoai_plus/electron/db.ts) — 新增 3 张表
15. 新建 `src/components/task-workspace/widgets/DataTable.vue` — 数据表格 Widget
16. 新建 `src/components/task-workspace/widgets/MetricCard.vue` — 指标卡片 Widget
17. 新建 `src/components/task-workspace/widgets/MarkdownText.vue` — 富文本 Widget
18. 新建 `src/components/task-workspace/widgets/InfoCard.vue` — 信息卡片 Widget
19. 新建 `src/components/task-workspace/widgets/ComparisonGrid.vue` — 对比网格 Widget
20. 新建 `src/components/task-workspace/widgets/TimelineView.vue` — 时间线 Widget
21. 新建 `src/components/task-workspace/TaskWorkspace.vue` — 主容器
22. 新建 `src/components/task-workspace/TaskList.vue` — 任务列表
23. 新建 `src/components/task-workspace/TaskCreator.vue` — 任务创建
24. 新建 `src/components/task-workspace/TaskWorkspace.vue` — 工作台（含任务状态面板）
25. 新建 `src/components/task-workspace/FrameRenderer.vue` — 帧渲染
26. 注册 `taskWorkspaceTool` 到 [register.ts](file:///d:/project/kikoai_plus/src/toolbox/register.ts)

**验收**：
1. 用户创建"青岛旅行攻略"任务 → Agent 基于 State 生成第 1 帧（天气+景点+美食），State 更新为"已完成天气/景点/美食"
2. 用户点击"查询机票" → Agent 生成第 2 帧（机票表格），State 更新"当前阶段：酒店筛选"
3. 用户翻页回看第 1 帧 → 数据完整无变化
4. 用户点击"重新生成当前帧" → Agent 基于当前 State 重新构建第 2 帧，帧序号不变
5. 关闭后重新打开任务 → State 和帧序列完整恢复

### Phase 2: 任务管理增强（v1.1）

1. 任务归档与恢复
2. 任务搜索与筛选
3. 任务标签分类
4. 帧导出为图片/PDF

### Phase 3: 持久化转化（v1.2）

1. "保存为 AAA 应用"功能
2. 自动推导 schema/layout
3. 帧数据导入 AAA 应用

### Phase 4: 高级能力（v1.3）

1. 多模型支持（不同任务用不同 LLM）
2. 任务模板（预置常见任务类型）
3. 帧间数据引用（新帧可引用旧帧数据）
4. 协作能力（任务分享）

---

## 十四、风险与权衡

### 14.1 已识别风险

| 风险 | 等级 | 缓解措施 |
|---|---|---|
| Agent 生成无效帧布局 | 中 | FrameValidator 严格校验，失败时返回错误给 Agent 重试 |
| Agent 不调用 render_frame 工具 | 中 | 系统提示强制要求"每次响应必须调用此工具"；Agent Loop 5 轮未生成则报错 |
| Agent 不调用 update_state 工具 | 中 | 系统提示要求"生成帧后必须更新状态"；Agent Loop 结束时检查 State 是否更新 |
| State 与实际帧不一致 | 中 | State 由 Agent 自主维护，可能遗漏；通过 contextSummary 摘要校验 |
| 重新生成帧时数据丢失 | 低 | Rebuild 覆盖当前帧但保留 is_rebuilt 标记，可审计 |
| 任务帧数过多 | 低 | 单任务帧数上限 100；超限时提示用户归档 |
| Agent Loop 卡死 | 中 | 5 轮上限 + 60 秒超时 |
| 数据库膨胀 | 低 | 单帧 512KB 上限；归档任务可清理 |
| Widget 渲染性能 | 低 | 单帧 Widget ≤ 12；图表用 SVG |

### 14.2 有意权衡

1. **非流式输出**：用户明确要求"不需要流式输出"。Agent 一次性生成完整帧，用户等待时间较长（5-15 秒），但帧结构更完整稳定。等待时显示加载动画。
2. **历史帧不可变 + 当前帧可重构**：历史帧生成后数据冻结，保证回看一致性。当前帧（最新帧）支持重新生成，基于当前 State 重新构建。理由：既保证历史可追溯，又满足用户"这页不够好，重新生成"的实际需求。
3. **State 作为 Agent 记忆**：引入 State 层而非将所有历史 Frame 塞入上下文。理由：避免上下文随帧数线性膨胀；State 摘要让 Agent 聚焦当前任务进展。
4. **独立 Agent Loop**：不复用 ChatWindow 的 LLM Loop。理由：Task Workspace 的 Agent 上下文、工具集、完成条件都与聊天不同，独立 Loop 更清晰。
5. **不实现帧间数据引用**：v1 每帧独立，新帧不自动引用旧帧数据。理由：简化 v1 实现；Agent 可通过 State 的 contextSummary 理解上下文。v1.3 再考虑显式引用。
6. **底部输入框是"指令"非"聊天"**：每次输入都触发新帧生成，不支持连续对话。理由：符合"弱对话重交互"定位。

---

## 十五、与上游方案的对照

| 设计原则 | 落地方式 | 状态 |
|---|---|---|
| 低侵入 | ChatWindow 零改动；仅扩展 preload + main + db | ✅ |
| 松耦合 | Task Workspace Service 独立于 AAA Runtime 与 ChatWindow | ✅ |
| 渐进增强 | 工具默认禁用，启用后侧边栏才出现入口 | ✅ |
| 复用优先 | 复用 Toolbox 机制、CSS 主题、markdown-it；Widget 因数据契约不兼容改为独立库（见第十二章） | ✅ |
| 配置驱动 | Agent 生成帧布局 JSON，前端解释渲染 | ✅ |
| 声明式设计 | Frame schema 描述界面结构，不包含逻辑 | ✅ |
| 组件驱动 UI | 复用 Widget 组合，不生成 Vue 文件 | ✅ |
| AI 原生 | Agent 自主决策每帧的内容与交互选项 | ✅ |

---

## 十六、总结

### 16.1 方案核心

Task Workspace 是一个**任务工作空间**，围绕一个任务持续组织 Agent 的工作过程，与 AAA Runtime（持久化应用）形成互补：

| 维度 | AAA Runtime | Task Workspace |
|---|---|---|
| 用户意图 | "我要管理我的图书" | "帮我整理一份旅行攻略" |
| 产出形态 | 可长期使用的应用 | 任务工作空间（Task + State + Frame） |
| 数据生命周期 | 长期持久化 | 任务完成即冻结 |
| 交互模式 | CRUD（创建/查询/修改/删除） | 帧序列（生成/翻页/交互/重构） |
| Agent 角色 | 数据助手 | 任务规划者与执行者 |
| 状态管理 | 无 | Task State 持续演进 |

### 16.2 关键设计决策

1. **三层模型**：Task（目标）+ State（进度）+ Frame（快照），State 作为 Agent 的"记忆"避免上下文膨胀
2. **独立模块**：Task Workspace 是 Toolbox 下的独立工具，与 ChatWindow 完全解耦
3. **独立 Agent Loop**：不复用 ChatWindow 的 LLM Loop，Agent 基于 State 进行规划与决策
4. **历史帧不可变 + 当前帧可重构**：历史帧冻结保证可追溯，当前帧支持"重新生成"满足实际需求
5. **持久化**：任务、状态和帧写入 SQLite，可关闭后回看
6. **Widget 独立库**：Task Workspace 拥有独立的 Widget Registry 和 6 个专用 Widget，与 AAA Runtime 物理隔离，避免数据契约不匹配导致的错用风险（详见第十二章）
7. **双交互模式**：按钮点击（HITL 按钮组）+ 文本指令输入

### 16.3 与 Live Card 方案的关系

[Live Card 方案](file:///d:/project/kikoai_plus/docs/live-card-design.md) 保留作为参考文档，但**不实施**。Task Workspace 在以下维度全面优于 Live Card：

| 维度 | Live Card | Task Workspace |
|---|---|---|
| ChatWindow 侵入 | 中（~70 行改动） | 零（完全独立） |
| 用户体验 | 对话内嵌卡片 | 独立工作台，专注交互 |
| 数据持久化 | 不持久化 | 任务+帧持久化 |
| 历史回看 | 不支持 | 帧序列翻页 |
| 交互能力 | 按钮回调 | 按钮+文本指令 |
| 任务管理 | 无 | 完整任务生命周期 |

> **Task Workspace 是 Live Card 概念的进化版，更适合"任务空间"的定位。**

---

**附：本方案基于 2026-07-13 代码快照设计，实施前需重新核对 Toolbox 架构与 Widget Registry 的最新状态。**
