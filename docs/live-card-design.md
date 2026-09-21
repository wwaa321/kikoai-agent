# 实时 UI 对话界面（Live Card）方案设计与评估

> 版本: v1.0
> 日期: 2026-07-13
> 设计原则: 低侵入 · 松耦合 · 渐进增强 · 复用优先
> 上游约束: [toolbox-architecture.md](file:///d:/project/kikoai_plus/docs/toolbox-architecture.md)
> 参考实现: [aaa-runtime-design.md](file:///d:/project/kikoai_plus/docs/aaa-runtime-design.md)
> 关联分析: [aaa-runtime-improvement-analysis.md](file:///d:/project/kikoai_plus/docs/aaa-runtime-improvement-analysis.md)

---

## 一、概念定义

### 1.1 什么是 Live Card

**Live Card** 是一种**临时性、对话内嵌的实时 UI 渲染机制**。Agent 在对话过程中根据语义上下文，调用工具生成一份布局描述（JSON），前端即时渲染为可交互的卡片界面，**与 Markdown 文本流并列展示**。

典型场景：

| 用户意图 | 传统 Markdown 响应 | Live Card 响应 |
|---|---|---|
| "今天天气怎么样" | 一段文字描述温度/湿度/风力 | 天气卡片：图标 + 温度大字 + 4 项指标网格 |
| "帮我对比这三款手机" | Markdown 表格 | 对比卡片：3 列商品图 + 参数对比 + 价格高亮 |
| "本月销售数据" | 文字汇总 | 统计卡片：4 个 KPI + 柱状图 + 趋势线 |
| "推荐一首歌" | 文字描述 | 音乐卡片：封面 + 播放按钮 + 歌词预览 |
| "这个算法的执行流程" | 代码块 + 文字 | 流程图卡片：节点 + 连线 + 步骤说明 |

### 1.2 与 AAA Runtime 的对比

| 维度 | AAA Runtime | Live Card |
|---|---|---|
| **持久性** | 持久化（SQLite，应用长期存在） | 临时性（随对话生灭，不落盘） |
| **数据来源** | 用户/Agent 共同 CRUD | Agent 单次生成，可选交互更新 |
| **触发方式** | 用户显式"创建应用" | 对话中 Agent 自主决策 |
| **UI 构成** | 多视图（list/kanban/gallery/statistics） | 单卡片/单面板（轻量） |
| **Widget 复用** | 是（13 字段 + 10 视图 Widget） | **是（关键复用点）** |
| **Agent 工具数** | 每应用 5 个 CRUD | 全局 1 个 `live_card_render` |
| **HITL** | 写操作强制确认 | 无需 HITL（无副作用） |
| **数据规模** | 1 万 ~ 10 万行 | 单卡片 ≤ 100 条数据 |
| **生命周期** | 用户主动删除 | 对话关闭即销毁 |
| **交互能力** | 完整 CRUD | 按钮回调 + 字段切换 |

### 1.3 核心定位决策

| 决策点 | 选择 | 理由 |
|---|---|---|
| Live Card 是独立系统还是 Toolbox 模块？ | **Toolbox 下级模块**，与 aaa-runtime 同级 | 复用 Toolbox 注册/启停/Agent 工具机制；不污染 aaa-runtime |
| 是否复用 aaa-runtime 的 Widget？ | **是，直接复用 `src/widgets/`** | Widget 系统设计为全项目共享，符合上游"Widget 库归属全项目"决策 |
| Live Card 是否持久化？ | **不持久化**，仅存在于对话内存 | 兑现"临时性"定位；如需持久化可由 Agent 调用 `aaa_app_create` 转为 AAA 应用 |
| 渲染位置 | **ChatWindow 消息流内嵌**，不弹独立窗口 | 保持对话连贯性；与 Markdown 文本并列展示 |
| 是否改造 ChatWindow？ | **小改造**，消息结构新增 `liveCard` 字段 | 复用现有消息渲染管线，最小侵入 |
| Agent 调用方式 | **作为 Agent 工具注册到 DynamicAgentToolRegistry** | 符合 Toolbox 架构的动态工具机制 |

---

## 二、可行性评估

### 2.1 ✅ 架构可行性 — 高

Live Card 的实现完全符合 [toolbox-architecture.md](file:///d:/project/kikoai_plus/docs/toolbox-architecture.md) 的设计原则：

1. **低侵入**：仅需扩展 ChatWindow 消息结构与新增一个 Toolbox 工具，不改动现有 LLM/历史/知识库等模块
2. **松耦合**：Live Card 引擎独立于 aaa-runtime，通过 Widget Registry 共享组件库
3. **渐进增强**：用户不启用时，ChatWindow 行为完全不变；启用后 Agent 才能看到 `live_card_render` 工具
4. **复用优先**：直接复用 `src/widgets/` 的 23 个 Widget、`widgetRegistry`、CSS 变量主题系统

### 2.2 ✅ 技术可行性 — 高

| 依赖项 | 现状 | 复用方式 |
|---|---|---|
| Widget 组件库 | ✅ 已就绪（13 字段 + 10 视图 Widget） | 直接导入 `widgetRegistry` |
| Agent 工具动态注册 | ✅ `DynamicAgentToolRegistry` 已实现 | 注册 `live_card_render` 工具 |
| IPC 通道扩展 | ✅ preload.ts 已有扩展模式 | 新增 `window.electron.liveCard` 命名空间 |
| ChatWindow 消息结构 | ✅ 已支持 `agentSteps`/`attachments` 富字段 | 新增 `liveCard` 字段 |
| 模态窗口/Teleport | ✅ AAA Runtime 已验证模式 | 复用弹窗组件模式 |
| CSS 变量主题 | ✅ 全项目统一 | Live Card 天然支持 dark/light |

### 2.3 ⚠️ 主要挑战

#### 挑战 1：Agent 输出布局的稳定性

Agent 生成的 JSON 布局描述可能不合法（字段缺失、类型错误、Widget 名称错误）。

**对策**：
- 定义严格的 `LiveCardSchema`，Agent 工具的 `parameters` 即为 JSON Schema 约束
- 主进程收到 `live_card_render` 调用时，先用 `LiveCardValidator` 校验
- 校验失败返回明确错误给 Agent，Agent 可重试
- 提供 5+ 预置模板（weather/comparison/statistics/music/flowchart），Agent 工具描述中明示"优先使用模板"

#### 挑战 2：消息流中的渲染性能

复杂 Live Card（如含图表、表格）在消息流中渲染，可能影响滚动性能。

**对策**：
- 限制单卡片 Widget 数量 ≤ 10
- 图表类 Widget 使用 SVG 而非 Canvas（已实现）
- 消息流虚拟滚动（v1 不实现，v2 视情况引入）
- Live Card 内部不加载全量数据，仅渲染 Agent 提供的快照

#### 挑战 3：交互回调机制

Live Card 上的按钮点击如何回到 Agent？

**对策**：
- 按钮点击通过 IPC 发送到主进程，主进程将用户动作注入到当前 Agent Loop 的下一轮
- Agent 收到"用户点击了 X 按钮"后，可决定是否调用 `live_card_update` 更新卡片
- v1 仅支持按钮点击回调，不支持复杂表单交互

#### 挑战 4：与 Markdown 渲染的优先级

同一条消息既有 `liveCard` 又有 `content`（Markdown）时，如何展示？

**对策**：
- `liveCard` 优先渲染在消息顶部，Markdown 内容渲染在下方
- 视觉上 Live Card 是"主体"，Markdown 是"补充说明"
- Agent 工具描述明确："调用 `live_card_render` 后仍可输出文字补充说明"

### 2.4 ❌ 不适合 Live Card 的场景

| 场景 | 原因 | 替代方案 |
|---|---|---|
| 长文本写作/翻译 | 文本本身就是结果 | Markdown 流式输出 |
| 简单问答 | 无需富 UI | Markdown |
| 代码生成 | 代码块已足够 | Markdown code block |
| 持久化数据管理 | 需要长期存储 | AAA Runtime |
| 多步骤工作流 | 需要状态机 | Agent 多轮工具调用 |

---

## 三、总体架构

### 3.1 架构关系图

```
┌──────────────────────────────────────────────────────────────────┐
│                        Vue Renderer                              │
│                                                                  │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │              ToolboxStore (现有, 复用)                    │   │
│  │  registry: Map<ToolId, ToolDefinition>                   │   │
│  │  ├─ memo, todolist, heartbeat ...                        │   │
│  │  ├─ aaa-runtime  (持久化应用)                             │   │
│  │  └─ live-card     ← 新增：临时 UI 卡片工具                │   │
│  └──────────────────────────────────────────────────────────┘   │
│                          │                                       │
│           ┌──────────────┼──────────────┐                       │
│           ▼              ▼              ▼                        │
│  ┌──────────────┐ ┌───────────┐ ┌──────────────────────┐        │
│  │  Sidebar      │ │ App.vue   │ │ ChatWindow (小改造)  │       │
│  │  (无新增入口) │ │ (无改造)  │ │  消息结构新增 liveCard│       │
│  └──────────────┘ └───────────┘ └──────────┬───────────┘        │
│                                              │                    │
│                              ┌───────────────▼──────────────┐    │
│                              │  LiveCardRenderer.vue (新建)  │    │
│                              │  - 解析 LiveCardSchema        │    │
│                              │  - 调用 widgetRegistry 渲染   │    │
│                              │  - 处理按钮回调               │    │
│                              └───────────────┬──────────────┘    │
│                                              │                    │
│                              ┌───────────────▼──────────────┐    │
│                              │  Widget Engine (复用)         │    │
│                              │  TextInput/Select/Table/Chart│    │
│                              └──────────────────────────────┘    │
│                                                                  │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │  window.electron.liveCard.* (新增 IPC 命名空间)           │   │
│  │  - render(schema) → 推送 liveCard 到当前对话             │   │
│  │  - update(cardId, patch) → 局部更新卡片                 │   │
│  │  - onAction(cb) → 监听用户按钮点击                      │   │
│  └──────────────────────┬───────────────────────────────────┘    │
└──────────────────────────┬───────────────────────────────────────┘
                           │ IPC
                           ▼
┌──────────────────────────────────────────────────────────────────┐
│                      Electron Main                               │
│                                                                  │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │              Live Card Service (新建)                     │   │
│  │  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐   │   │
│  │  │ LiveCard     │  │ LiveCard     │  │ ActionRouter │   │   │
│  │  │ Validator    │  │ Registry     │  │ (回调路由)    │   │   │
│  │  │ (校验 schema)│  │ (内存缓存)   │  │              │   │   │
│  │  └──────────────┘  └──────────────┘  └──────────────┘   │   │
│  └──────────────────────────────────────────────────────────┘   │
│                                                                  │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │  DynamicAgentToolRegistry (现有, 复用)                    │   │
│  │  注册 live_card_render / live_card_update 工具            │   │
│  └──────────────────────────────────────────────────────────┘   │
└──────────────────────────────────────────────────────────────────┘
```

### 3.2 数据流：Agent 渲染一张天气卡片

```
用户: "今天北京天气怎么样"
   │
   ▼
Agent (主进程 LLM Loop)
   │  1. 调用 weather_search 工具获取数据（已有或新增）
   │  2. 调用 live_card_render 工具
   │     参数: {
   │       cardType: "weather",
   │       title: "北京 · 今日天气",
   │       data: { temp: 26, condition: "晴", humidity: 45, wind: "北风3级" },
   │       layout: { widgets: [...] }
   │     }
   ▼
Live Card Service (主进程)
   │  1. LiveCardValidator 校验 schema
   │  2. 生成 cardId = uuid
   │  3. 缓存到内存 Map（不落盘）
   │  4. IPC 推送 'live-card:render' 事件到渲染进程
   ▼
ChatWindow (渲染进程)
   │  1. 收到 'live-card:render' 事件
   │  2. 将 LiveCard 数据附加到当前 assistant 消息的 liveCard 字段
   │  3. 消息渲染时检测到 liveCard，渲染 LiveCardRenderer 组件
   │  4. LiveCardRenderer 解析 layout，调用 widgetRegistry 渲染 Widget
   ▼
用户看到: [天气卡片] + [Markdown 文字补充说明]
```

### 3.3 数据流：用户点击卡片按钮

```
用户点击 Live Card 上的"查看未来 7 天"按钮
   │
   ▼
LiveCardRenderer (渲染进程)
   │  触发 onAction 回调
   │  IPC 发送 'live-card:action' { cardId, actionId: "forecast_7d" }
   ▼
ActionRouter (主进程)
   │  1. 查找 cardId 对应的会话
   │  2. 将用户动作注入到 Agent Loop 上下文
   │     消息: "[用户操作] 在天气卡片中点击了「查看未来 7 天」"
   │  3. Agent 收到后决定调用 live_card_update 更新卡片
   ▼
Agent 调用 live_card_update(cardId, patch)
   │  patch: { data: { forecast: [...7天数据] }, layout: {...} }
   ▼
Live Card Service → IPC 'live-card:update' → ChatWindow 局部刷新卡片
```

---

## 四、核心模块详细设计

### 4.1 LiveCardSchema — 卡片布局描述

**文件**: `src/live-card/types.ts`

```typescript
/** Live Card 卡片类型（预置模板） */
export type LiveCardType =
  | 'weather'        // 天气卡片
  | 'statistics'     // 统计指标卡片
  | 'comparison'     // 对比卡片
  | 'media'          // 媒体卡片（音乐/视频/图片）
  | 'flowchart'      // 流程图卡片
  | 'table'          // 表格卡片
  | 'chart'          // 图表卡片
  | 'info'           // 通用信息卡片
  | 'custom';        // 自定义布局

/** 单个 Widget 配置 */
export interface WidgetConfig {
  /** Widget 类型，复用 AAA Runtime 的 ViewWidgetType */
  type: 'Table' | 'Gallery' | 'Statistics' | 'Chart' | 'Timeline' | 'Form' | 'Toolbar' | 'SearchBar' | 'Text' | 'Image' | 'Kanban';
  /** Widget 数据（Agent 提供，非查询） */
  data?: Record<string, any>;
  /** Widget 特定选项 */
  options?: Record<string, any>;
  /** 布局宽度 */
  width?: 'full' | 'half' | 'third';
}

/** 按钮配置（可交互） */
export interface CardAction {
  /** 动作 ID，点击后通过 IPC 回传给 Agent */
  id: string;
  /** 按钮文本 */
  label: string;
  /** 按钮样式 */
  variant?: 'default' | 'primary' | 'danger';
  /** 图标（emoji 或 lucide name） */
  icon?: string;
}

/** Live Card 完整 Schema */
export interface LiveCardSchema {
  /** 卡片类型（用于选择预置模板，custom 时完全由 layout 决定） */
  cardType: LiveCardType;
  /** 卡片标题 */
  title: string;
  /** 卡片副标题（可选） */
  subtitle?: string;
  /** 卡片图标（emoji） */
  icon?: string;
  /** 卡片数据（Agent 提供的快照，Widget 直接消费） */
  data?: Record<string, any>;
  /** Widget 布局（custom 类型必填；其他类型可选，未提供时用模板） */
  widgets?: WidgetConfig[];
  /** 可交互按钮列表 */
  actions?: CardAction[];
  /** 卡片是否可折叠 */
  collapsible?: boolean;
  /** 默认折叠状态 */
  collapsed?: boolean;
}
```

### 4.2 LiveCardValidator — 校验器

**文件**: `electron/live-card/validator.ts`

```typescript
import type { LiveCardSchema, LiveCardType, WidgetConfig } from './types';

const VALID_CARD_TYPES: Set<LiveCardType> = new Set([
  'weather', 'statistics', 'comparison', 'media', 'flowchart',
  'table', 'chart', 'info', 'custom',
]);

const VALID_WIDGET_TYPES = new Set([
  'Table', 'Gallery', 'Statistics', 'Chart', 'Timeline',
  'Form', 'Toolbar', 'SearchBar', 'Text', 'Image', 'Kanban',
]);

const MAX_WIDGETS_PER_CARD = 10;
const MAX_DATA_SIZE_KB = 256; // 单卡片数据上限

export class LiveCardValidator {
  /** 校验 LiveCardSchema 结构合法性 */
  validate(schema: unknown): { valid: boolean; errors: string[] } {
    const errors: string[] = [];

    if (!schema || typeof schema !== 'object') {
      return { valid: false, errors: ['LiveCard schema 必须为对象'] };
    }

    const s = schema as LiveCardSchema;

    // 必填字段
    if (typeof s.cardType !== 'string' || !VALID_CARD_TYPES.has(s.cardType)) {
      errors.push(`cardType 必须为有效值: ${Array.from(VALID_CARD_TYPES).join('/')}`);
    }
    if (typeof s.title !== 'string' || !s.title.trim()) {
      errors.push('title 必填且为非空字符串');
    }

    // Widget 数量限制
    if (s.widgets && s.widgets.length > MAX_WIDGETS_PER_CARD) {
      errors.push(`Widget 数量不能超过 ${MAX_WIDGETS_PER_CARD}（当前 ${s.widgets.length}）`);
    }

    // Widget 类型校验
    if (s.widgets) {
      for (const [i, w] of s.widgets.entries()) {
        if (!VALID_WIDGET_TYPES.has(w.type)) {
          errors.push(`widgets[${i}].type "${w.type}" 不合法`);
        }
      }
    }

    // 数据大小校验（防止 Agent 生成超大 payload）
    if (s.data) {
      const size = JSON.stringify(s.data).length;
      if (size > MAX_DATA_SIZE_KB * 1024) {
        errors.push(`data 大小不能超过 ${MAX_DATA_SIZE_KB}KB（当前 ${Math.round(size / 1024)}KB）`);
      }
    }

    return { valid: errors.length === 0, errors };
  }
}
```

### 4.3 LiveCardRegistry — 内存缓存

**文件**: `electron/live-card/registry.ts`

```typescript
import type { LiveCardSchema } from './types';

interface LiveCardEntry {
  /** 卡片 ID */
  id: string;
  /** 所属会话 ID */
  sessionId: string;
  /** 关联的消息 ID */
  messageId: string;
  /** 卡片 schema */
  schema: LiveCardSchema;
  /** 创建时间 */
  createdAt: string;
  /** 最后更新时间 */
  updatedAt: string;
}

export class LiveCardRegistry {
  /** 内存缓存：cardId → entry（不持久化） */
  private cards = new Map<string, LiveCardEntry>();
  /** 会话索引：sessionId → cardId[] */
  private sessionIndex = new Map<string, string[]>();

  /** 注册新卡片 */
  register(entry: LiveCardEntry): void {
    this.cards.set(entry.id, entry);
    const list = this.sessionIndex.get(entry.sessionId) ?? [];
    list.push(entry.id);
    this.sessionIndex.set(entry.sessionId, list);
  }

  /** 局部更新卡片（合并 schema） */
  update(cardId: string, patch: Partial<LiveCardSchema>): LiveCardEntry | null {
    const entry = this.cards.get(cardId);
    if (!entry) return null;
    entry.schema = {
      ...entry.schema,
      ...patch,
      data: { ...entry.schema.data, ...(patch.data ?? {}) },
      widgets: patch.widgets ?? entry.schema.widgets,
    };
    entry.updatedAt = new Date().toISOString();
    return entry;
  }

  /** 获取单个卡片 */
  get(cardId: string): LiveCardEntry | null {
    return this.cards.get(cardId) ?? null;
  }

  /** 获取会话下所有卡片 */
  getBySession(sessionId: string): LiveCardEntry[] {
    const ids = this.sessionIndex.get(sessionId) ?? [];
    return ids.map(id => this.cards.get(id)).filter(Boolean) as LiveCardEntry[];
  }

  /** 清理会话的所有卡片（会话关闭时调用） */
  clearSession(sessionId: string): void {
    const ids = this.sessionIndex.get(sessionId) ?? [];
    for (const id of ids) this.cards.delete(id);
    this.sessionIndex.delete(sessionId);
  }
}
```

### 4.4 Agent 工具设计

**文件**: `electron/live-card/agent-tools.ts`

注册 2 个 Agent 工具到 `DynamicAgentToolRegistry`：

#### 工具 1：`live_card_render` — 渲染新卡片

```typescript
{
  definition: {
    type: 'function',
    function: {
      name: 'live_card_render',
      description:
        '在当前对话中渲染一张实时 UI 卡片（Live Card），用于以富 UI 形式展示信息。' +
        '适用场景：天气、统计指标、商品对比、媒体预览、流程图、图表等。' +
        '不适用场景：长文本写作、简单问答、代码生成（这些用 Markdown 即可）。' +
        '调用后卡片会展示在用户消息流中，用户可点击卡片上的按钮与你交互。' +
        '优先使用 cardType 模板（weather/statistics/comparison/media/flowchart/table/chart/info），' +
        '仅当模板无法满足时使用 custom 类型并提供完整 widgets 布局。',
      parameters: {
        type: 'object',
        properties: {
          cardType: {
            type: 'string',
            enum: ['weather', 'statistics', 'comparison', 'media', 'flowchart', 'table', 'chart', 'info', 'custom'],
            description: '卡片类型。优先使用预置模板，仅模板无法满足时用 custom',
          },
          title: { type: 'string', description: '卡片标题（必填）' },
          subtitle: { type: 'string', description: '卡片副标题（可选）' },
          icon: { type: 'string', description: '卡片图标（单个 emoji，如 🌤️📊📈🎵）' },
          data: {
            type: 'object',
            description:
              '卡片数据（Agent 提供的快照，Widget 直接消费，不查询数据库）。' +
              '不同 cardType 期望的 data 结构不同：' +
              'weather: { temp, condition, humidity, wind, forecast?[] }；' +
              'statistics: { metrics: [{ label, value, unit?, trend? }] }；' +
              'comparison: { items: [{ name, image?, specs: { key: value } }] }；' +
              'media: { type: "music"|"video"|"image", cover?, title, artist?, url? }；' +
              'table: { columns: string[], rows: any[][] }；' +
              'chart: { chartType: "bar"|"pie"|"line", series: [{ name, data: number[] }], labels: string[] }',
          },
          widgets: {
            type: 'array',
            description: '自定义 Widget 布局（仅 cardType=custom 时必填，其他类型可选）。每项 { type, data?, options?, width? }',
            items: { type: 'object' },
          },
          actions: {
            type: 'array',
            description: '可交互按钮列表。用户点击后你会收到通知，可调用 live_card_update 更新卡片',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', description: '动作 ID（如 "forecast_7d"）' },
                label: { type: 'string', description: '按钮文本' },
                variant: { type: 'string', enum: ['default', 'primary', 'danger'] },
                icon: { type: 'string', description: 'emoji 图标' },
              },
            },
          },
        },
        required: ['cardType', 'title'],
      },
    },
  },
  execute: async (args, ctx) => {
    // 1. 校验
    const { valid, errors } = validator.validate(args);
    if (!valid) {
      return `Live Card schema 校验失败: ${errors.join('; ')}`;
    }

    // 2. 生成 cardId 并缓存
    const cardId = randomUUID();
    const entry: LiveCardEntry = {
      id: cardId,
      sessionId: ctx.sessionId,
      messageId: ctx.messageId,
      schema: args as LiveCardSchema,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    registry.register(entry);

    // 3. IPC 推送到渲染进程
    notifyCardRendered(entry);

    return `已渲染 Live Card「${args.title}」，cardId: ${cardId}。` +
      `用户可在消息流中查看，如需更新卡片内容请使用 live_card_update 工具。`;
  },
}
```

#### 工具 2：`live_card_update` — 局部更新卡片

```typescript
{
  definition: {
    type: 'function',
    function: {
      name: 'live_card_update',
      description:
        '局部更新已渲染的 Live Card 内容。用于用户点击按钮后刷新数据、切换视图等场景。' +
        '仅传入需要变更的字段，未传入的字段保持不变。',
      parameters: {
        type: 'object',
        properties: {
          cardId: { type: 'string', description: '要更新的卡片 ID（由 live_card_render 返回）' },
          title: { type: 'string', description: '新标题（可选）' },
          data: { type: 'object', description: '新数据（会与原 data 浅合并）' },
          widgets: { type: 'array', description: '新 Widget 布局（完全替换）' },
          actions: { type: 'array', description: '新按钮列表（完全替换）' },
        },
        required: ['cardId'],
      },
    },
  },
  execute: async (args) => {
    const { cardId, ...patch } = args;
    const updated = registry.update(cardId, patch);
    if (!updated) {
      return `更新失败: 未找到 cardId ${cardId}（可能对话已关闭）`;
    }
    notifyCardUpdated(updated);
    return `已更新 Live Card「${updated.schema.title}」`;
  },
}
```

### 4.5 LiveCardRenderer.vue — 渲染组件

**文件**: `src/components/LiveCardRenderer.vue`

```vue
<script setup lang="ts">
import { computed } from 'vue';
import type { LiveCardSchema, WidgetConfig, CardAction } from '../live-card/types';
import { widgetRegistry } from '../aaa-runtime/widget-registry';

const props = defineProps<{
  schema: LiveCardSchema;
  cardId: string;
}>();

const emit = defineEmits<{
  (e: 'action', actionId: string): void;
}>();

/** 解析 cardType 模板，生成最终 widgets 配置 */
const resolvedWidgets = computed<WidgetConfig[]>(() => {
  // 如果显式提供了 widgets，直接使用
  if (props.schema.widgets && props.schema.widgets.length > 0) {
    return props.schema.widgets;
  }
  // 否则根据 cardType 使用预置模板
  return getTemplateWidgets(props.schema.cardType, props.schema.data);
});

/** 按钮列表 */
const actions = computed<CardAction[]>(() => props.schema.actions ?? []);

/** 解析 Widget 组件 */
function resolveWidget(type: string) {
  return widgetRegistry.getViewWidget(type as any);
}

/** 按钮点击 */
function onAction(action: CardAction) {
  emit('action', action.id);
}
</script>

<template>
  <div class="live-card">
    <!-- 卡片头部 -->
    <div class="card-header">
      <span v-if="schema.icon" class="card-icon">{{ schema.icon }}</span>
      <div class="card-titles">
        <h4 class="card-title">{{ schema.title }}</h4>
        <p v-if="schema.subtitle" class="card-subtitle">{{ schema.subtitle }}</p>
      </div>
    </div>

    <!-- Widget 渲染区 -->
    <div class="card-body">
      <div
        v-for="(widget, idx) in resolvedWidgets"
        :key="idx"
        class="card-widget"
        :class="`width-${widget.width || 'full'}`"
      >
        <component
          v-if="resolveWidget(widget.type)"
          :is="resolveWidget(widget.type)"
          :rows="widget.data?.rows || []"
          :fields="widget.data?.fields || []"
          :data="widget.data"
          v-bind="widget.options"
        />
        <div v-else class="widget-fallback">
          Widget "{{ widget.type }}" 未注册
        </div>
      </div>
    </div>

    <!-- 按钮区 -->
    <div v-if="actions.length > 0" class="card-actions">
      <button
        v-for="action in actions"
        :key="action.id"
        :class="`btn-${action.variant || 'default'}`"
        @click="onAction(action)"
      >
        <span v-if="action.icon" class="btn-icon">{{ action.icon }}</span>
        {{ action.label }}
      </button>
    </div>
  </div>
</template>
```

### 4.6 ChatWindow 集成（小改造）

**改动文件**: `src/components/ChatWindow.vue`

#### 改动 1：扩展 Message 类型

```typescript
interface Message {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  agentSteps?: AgentStepDisplay[];
  attachments?: AttachmentMeta[];
  // 新增：Live Card 列表（一条消息可含多张卡片）
  liveCards?: LiveCardSchema[];
}
```

#### 改动 2：监听 IPC 事件

```typescript
onMounted(() => {
  // ... 现有监听
  window.electron.liveCard.onRendered((card) => {
    // 附加到当前 streaming 的 assistant 消息
    const lastMsg = messages.value[messages.value.length - 1];
    if (lastMsg && lastMsg.role === 'assistant') {
      lastMsg.liveCards = [...(lastMsg.liveCards ?? []), card];
    }
  });

  window.electron.liveCard.onUpdated((cardId, patch) => {
    // 遍历所有消息，找到对应 cardId 并更新
    for (const msg of messages.value) {
      if (msg.liveCards) {
        for (const card of msg.liveCards) {
          if ((card as any)._cardId === cardId) {
            Object.assign(card, patch);
          }
        }
      }
    }
  });
});
```

#### 改动 3：模板渲染（在 `card-content` 内）

```vue
<div class="card-content">
  <!-- Live Card 渲染区（优先于 Markdown） -->
  <div v-if="msg.liveCards && msg.liveCards.length > 0" class="live-cards-container">
    <LiveCardRenderer
      v-for="(card, idx) in msg.liveCards"
      :key="idx"
      :schema="card"
      :card-id="(card as any)._cardId"
      @action="onCardAction"
    />
  </div>

  <!-- Markdown 内容（补充说明） -->
  <div
    class="markdown-body"
    v-html="(msg.role === 'assistant' || msg.role === 'system') ? md.render(msg.content) : msg.content"
  ></div>
</div>
```

#### 改动 4：按钮回调处理

```typescript
async function onCardAction(cardId: string, actionId: string) {
  // 通过 IPC 通知主进程，由 ActionRouter 注入到 Agent Loop
  await window.electron.liveCard.notifyAction(cardId, actionId);
}
```

### 4.7 ToolDefinition 注册

**文件**: `src/tools/live-card/index.ts`

```typescript
import type { ToolDefinition } from '../../toolbox/types';

export const liveCardTool: ToolDefinition = {
  id: 'live-card',
  name: '实时 UI 卡片',
  description: '在对话中渲染富 UI 卡片（天气/统计/对比/图表等）',
  category: 'other',
  version: '1.0.0',
  isPremium: false, // 普通功能，不设门槛

  sidebar: null, // 无侧边栏入口（仅作为 Agent 工具存在）

  agentFunctions: [
    // live_card_render / live_card_update 的定义（与主进程对齐）
  ],

  agentHandlers: {}, // 全部走后端 DynamicAgentToolRegistry

  onEnable: async () => {
    await window.electron.liveCard.setToolsEnabled(true);
  },

  onDisable: async () => {
    await window.electron.liveCard.setToolsEnabled(false);
  },
};
```

在 `src/toolbox/register.ts` 中注册：

```typescript
import { liveCardTool } from '../tools/live-card';

export function registerAllTools() {
  const store = useToolboxStore();
  store.registerTools([
    // ... 现有工具
    aaaRuntimeTool,
    liveCardTool, // 新增
  ]);
}
```

---

## 五、预置模板设计

为降低 Agent 生成布局的难度，提供 8 个预置模板。Agent 设置 `cardType` 后无需提供 `widgets`，由前端 `getTemplateWidgets` 自动推导。

### 5.1 模板清单

| cardType | 适用场景 | 期望 data 结构 | 渲染 Widget |
|---|---|---|---|
| `weather` | 天气查询 | `{ temp, condition, humidity, wind, forecast? }` | Text + Statistics + Chart(可选) |
| `statistics` | 数据指标展示 | `{ metrics: [{ label, value, unit?, trend? }] }` | Statistics |
| `comparison` | 多项对比 | `{ items: [{ name, image?, specs: { k: v } }] }` | Gallery + Table |
| `media` | 音乐/视频/图片 | `{ type, cover?, title, artist?, url? }` | Image + Text + Toolbar |
| `flowchart` | 流程图 | `{ nodes: [{ id, label }], edges: [{ from, to }] }` | 自定义 Flowchart Widget（新增） |
| `table` | 表格数据 | `{ columns: string[], rows: any[][] }` | Table |
| `chart` | 图表可视化 | `{ chartType, series: [{ name, data }], labels }` | Chart |
| `info` | 通用信息 | `{ sections: [{ title, content }] }` | Text + Form(只读) |

### 5.2 模板示例：天气卡片

```typescript
function getWeatherWidgets(data: any): WidgetConfig[] {
  return [
    {
      type: 'Text',
      data: {
        content: `# ${data.temp}°C ${data.condition}\n湿度 ${data humidity}% · ${data.wind}`,
      },
      width: 'full',
    },
    {
      type: 'Statistics',
      data: {
        metrics: [
          { label: '温度', value: `${data.temp}°C` },
          { label: '湿度', value: `${data.humidity}%` },
          { label: '风力', value: data.wind },
        ],
      },
      width: 'full',
    },
    ...(data.forecast ? [{
      type: 'Chart',
      data: {
        chartType: 'line',
        labels: data.forecast.map((f: any) => f.date),
        series: [{ name: '最高温', data: data.forecast.map((f: any) => f.high) }],
      },
      width: 'full',
    }] : []),
  ];
}
```

---

## 六、IPC 通道扩展

### 6.1 新增 `window.electron.liveCard` 命名空间

**文件**: `electron/preload.ts`

```typescript
liveCard: {
  // ── 工具启用控制 ──
  setToolsEnabled: (enabled: boolean): Promise<void> =>
    ipcRenderer.invoke('live-card:set-tools-enabled', { enabled }),

  // ── 事件监听（主进程 → 渲染进程） ──
  onRendered: (cb: (card: LiveCardSchema & { _cardId: string }) => void) => {
    const handler = (_e: any, card: any) => cb(card);
    ipcRenderer.on('live-card:rendered', handler);
    return () => ipcRenderer.off('live-card:rendered', handler);
  },
  onUpdated: (cb: (cardId: string, patch: any) => void) => {
    const handler = (_e: any, cardId: string, patch: any) => cb(cardId, patch);
    ipcRenderer.on('live-card:updated', handler);
    return () => ipcRenderer.off('live-card:updated', handler);
  },

  // ── 用户动作回传（渲染进程 → 主进程） ──
  notifyAction: (cardId: string, actionId: string): Promise<void> =>
    ipcRenderer.invoke('live-card:action', { cardId, actionId }),
},
```

### 6.2 IPC Handler 注册

**文件**: `electron/live-card/index.ts`

```typescript
export async function initLiveCardService(db: sqlite3.Database): Promise<void> {
  const validator = new LiveCardValidator();
  const registry = new LiveCardRegistry();

  // 1. 注册 Agent 工具
  registerLiveCardAgentTools(registry, validator);

  // 2. 注册 IPC handlers
  ipcMain.handle('live-card:set-tools-enabled', (_e, { enabled }) => {
    if (enabled) {
      dynamicToolRegistry.addAutoEnabledFunction('live_card_render');
      dynamicToolRegistry.addAutoEnabledFunction('live_card_update');
    } else {
      dynamicToolRegistry.removeAutoEnabledFunction('live_card_render');
      dynamicToolRegistry.removeAutoEnabledFunction('live_card_update');
    }
  });

  ipcMain.handle('live-card:action', (_e, { cardId, actionId }) => {
    // 将用户动作注入到 Agent Loop（具体注入机制见 6.3）
    actionRouter.route(cardId, actionId);
  });

  // 3. 监听会话关闭事件，清理卡片缓存
  sessionEvents.on('closed', (sessionId) => {
    registry.clearSession(sessionId);
  });

  console.log('[Live Card] Initialized');
}
```

### 6.3 用户动作注入 Agent Loop

用户点击 Live Card 按钮后，如何让 Agent 感知？

**方案 A（推荐）：注入为新的 user 消息**

```typescript
class ActionRouter {
  async route(cardId: string, actionId: string): Promise<void> {
    const entry = registry.get(cardId);
    if (!entry) return;

    // 构造注入消息
    const injection = `[用户操作] 在 Live Card「${entry.schema.title}」中点击了按钮「${actionId}」。\n` +
      `当前卡片数据: ${JSON.stringify(entry.schema.data)}\n` +
      `请根据用户意图决定是否调用 live_card_update 更新卡片。`;

    // 通过现有 llm-chat IPC 通道注入（复用现有 ChatWindow 发送消息的路径）
    BrowserWindow.getAllWindows().forEach(win => {
      win.webContents.send('live-card:inject-message', {
        sessionId: entry.sessionId,
        content: injection,
      });
    });
  }
}
```

ChatWindow 监听 `live-card:inject-message` 事件，将内容作为新的 user 消息发送给 LLM。这样 Agent 就能像处理普通用户消息一样处理 Live Card 按钮点击。

---

## 七、安全与限制

### 7.1 资源限制

| 限制项 | 阈值 | 防护点 |
|---|---|---|
| 单卡片 Widget 数量 | ≤ 10 | 防止 Agent 生成超复杂布局 |
| 单卡片 data 大小 | ≤ 256KB | 防止 IPC 传输超大 payload |
| 单会话 Live Card 数量 | ≤ 50 | 防止对话被卡片刷屏 |
| Live Card 总内存占用 | ≤ 50MB | 防止内存泄漏 |

### 7.2 Agent 工具启用控制

- Live Card 工具默认**不启用**，用户需在 ToolboxManager 中手动开启
- 工具未启用时，Agent 看不到 `live_card_render`，行为完全等价于当前
- 符合 Toolbox 架构的"渐进增强"原则

### 7.3 XSS 防护

- Agent 提供的 `data` 仅作为 Widget props 传入，**不直接渲染为 HTML**
- Text Widget 内部使用 `v-html` 渲染 Markdown 时，复用 ChatWindow 的 `markdown-it` 实例（已开启 `html: true` 但有 linkify/typographer 安全配置）
- 用户输入的按钮 `label` 使用 `{{ }}` 文本插值，不解析 HTML

### 7.4 跨会话隔离

- `LiveCardRegistry` 以 `sessionId` 为索引，卡片不跨会话可见
- 会话关闭时自动清理该会话所有卡片缓存
- IPC 事件推送时校验目标窗口的当前会话

---

## 八、与 AAA Runtime 的协同

### 8.1 Widget 共享

Live Card 直接复用 `src/widgets/` 下的 23 个 Widget，**不新建任何 Widget 组件**。这是本方案最大的复用收益。

### 8.2 临时 → 持久化的转化路径

用户在与 Live Card 交互过程中，可能发现这个"临时卡片"很有用，希望持久化。此时 Agent 可：

1. 调用 `aaa_app_create` 创建一个 AAA 应用
2. 将 Live Card 的 `data` 转化为 AAA 应用的初始记录
3. 将 Live Card 的 `widgets` 配置转化为 AAA 应用的 `layout`

**示例**：用户看到一张销售统计 Live Card，说"这个不错，做成应用"。Agent 调用 `aaa_app_create`，schema 包含 date/revenue/orders 等字段，layout 配置 statistics 视图，初始数据来自 Live Card 的 data。

### 8.3 与 capability-center 的协同

Live Card 的按钮可以绑定 capability-center 的外部能力。例如天气卡片的"查看未来 7 天"按钮，实际调用一个天气 API capability，返回结果后通过 `live_card_update` 刷新卡片。

---

## 九、改造影响评估

### 9.1 需修改的现有文件

| 文件 | 改动范围 | 改动说明 |
|---|---|---|
| [ChatWindow.vue](file:///d:/project/kikoai_plus/src/components/ChatWindow.vue) | 中 | Message 类型新增 `liveCards` 字段；模板新增 LiveCardRenderer 渲染分支；onMounted 新增 IPC 监听 |
| [preload.ts](file:///d:/project/kikoai_plus/electron/preload.ts) | 小 | 新增 `window.electron.liveCard` 命名空间 |
| [main.ts](file:///d:/project/kikoai_plus/electron/main.ts) | 小 | 启动时调用 `initLiveCardService(db)` |
| [register.ts](file:///d:/project/kikoai_plus/src/toolbox/register.ts) | 小 | 注册 `liveCardTool` |

### 9.2 新增文件

| 文件 | 说明 |
|---|---|
| `src/live-card/types.ts` | LiveCardSchema 等类型定义 |
| `src/live-card/templates.ts` | 8 个预置模板的 Widget 推导逻辑 |
| `src/components/LiveCardRenderer.vue` | 卡片渲染组件 |
| `src/tools/live-card/index.ts` | ToolDefinition |
| `electron/live-card/types.ts` | 后端类型定义（与前端共享） |
| `electron/live-card/validator.ts` | LiveCardValidator |
| `electron/live-card/registry.ts` | LiveCardRegistry（内存缓存） |
| `electron/live-card/agent-tools.ts` | Agent 工具定义与执行器 |
| `electron/live-card/action-router.ts` | 用户动作路由器 |
| `electron/live-card/index.ts` | initLiveCardService 主入口 |

### 9.3 不受影响的模块

- `electron/aaa-runtime/*` — 完全独立，仅共享 Widget
- `electron/llm.ts` — 仅通过 DynamicAgentToolRegistry 增加工具，不改 Loop 逻辑
- `electron/history.ts` — Live Card 不持久化到历史（v1）
- `src/aaa-runtime/*` — 完全独立
- `src/widgets/*` — 仅被引用，不被修改

---

## 十、实施路线图

### Phase 1: MVP（v1.0）

**目标**：跑通"Agent 渲染卡片 → 用户查看"的最小闭环

1. 新建 `src/live-card/types.ts` — LiveCardSchema 定义
2. 新建 `electron/live-card/validator.ts` — 校验器
3. 新建 `electron/live-card/registry.ts` — 内存缓存
4. 新建 `electron/live-card/agent-tools.ts` — 2 个 Agent 工具
5. 新建 `electron/live-card/index.ts` — initLiveCardService
6. 新建 `src/components/LiveCardRenderer.vue` — 渲染组件
7. 新建 `src/live-card/templates.ts` — 3 个核心模板（statistics/table/chart）
8. 改造 [ChatWindow.vue](file:///d:/project/kikoai_plus/src/components/ChatWindow.vue) — 消息结构 + IPC 监听
9. 改造 [preload.ts](file:///d:/project/kikoai_plus/electron/preload.ts) — 新增 IPC 命名空间
10. 改造 [main.ts](file:///d:/project/kikoai_plus/electron/main.ts) — 初始化调用
11. 注册 `liveCardTool` 到 [register.ts](file:///d:/project/kikoai_plus/src/toolbox/register.ts)

**验收**：用户说"用图表展示本月销售数据"，Agent 调用 `live_card_render` 生成柱状图卡片，在消息流中正常渲染。

### Phase 2: 交互回调（v1.1）

**目标**：支持按钮点击回传到 Agent

1. 新建 `electron/live-card/action-router.ts`
2. 实现 `live-card:action` IPC handler
3. 实现 `live-card:inject-message` 事件推送
4. ChatWindow 监听注入消息，作为 user 消息发送

**验收**：天气卡片点击"查看未来 7 天"，Agent 收到通知后调用 `live_card_update` 刷新卡片。

### Phase 3: 模板扩充（v1.2）

1. 补全 8 个预置模板（weather/comparison/media/flowchart/info）
2. 新增 Flowchart Widget（流程图，纯 SVG）
3. 模板预览功能（ToolboxManager 中展示模板样例）

### Phase 4: 临时→持久化（v1.3）

1. LiveCardRenderer 新增"保存为应用"按钮
2. Agent 工具 `live_card_to_aaa_app` — 将 Live Card 转为 AAA 应用
3. 自动推导 schema/layout/初始数据

---

## 十一、风险与权衡

### 11.1 已识别风险

| 风险 | 等级 | 缓解措施 |
|---|---|---|
| Agent 生成无效 schema | 中 | LiveCardValidator 严格校验，失败时返回明确错误给 Agent 重试 |
| Agent 滥用 live_card_render | 中 | 工具描述明示"不适用场景"；单会话卡片数上限 50 |
| 复杂卡片影响滚动性能 | 低 | Widget 数量上限 10；图表用 SVG；v2 引入虚拟滚动 |
| 按钮回调延迟 | 中 | v1 仅支持异步注入，v2 可考虑流式更新 |
| Live Card 数据不持久化 | 低 | 设计如此；提供"保存为应用"转化路径 |
| 与 Markdown 渲染冲突 | 低 | 明确优先级：Live Card 在上，Markdown 在下 |

### 11.2 有意权衡

1. **不持久化 Live Card**：上游定位是"临时 UI"，持久化需求由 AAA Runtime 满足。避免引入数据库改动。
2. **不实现流式渲染**：v1 的 `live_card_render` 是一次性渲染，不支持 Agent 边生成边渲染。理由：Widget 组合渲染不适合流式，且一次性渲染更稳定。流式需求由 Markdown 满足。
3. **不实现 Live Card 内表单编辑**：v1 仅支持按钮点击回调，不支持用户在卡片内编辑数据。理由：表单交互复杂度高，且与 AAA Runtime 的 Form Widget 职责重叠。
4. **不实现跨会话 Live Card**：卡片随会话生灭，不跨会话保留。理由：保持"临时性"定位，避免状态管理复杂度。

---

## 十二、与上游方案的对照

| 设计原则 | 落地方式 | 状态 |
|---|---|---|
| 低侵入 | 仅小改造 ChatWindow + preload + main，新增模块独立 | ✅ |
| 松耦合 | Live Card Service 独立于 AAA Runtime，仅共享 Widget | ✅ |
| 渐进增强 | 工具默认禁用，启用后 Agent 才可见 | ✅ |
| 复用优先 | 直接复用 23 个 Widget、widgetRegistry、CSS 主题、Toolbox 机制 | ✅ |
| 配置驱动 | Agent 生成 LiveCardSchema，前端解释渲染 | ✅ |
| 声明式设计 | Schema 描述卡片结构，不包含逻辑 | ✅ |
| 组件驱动 UI | 复用 Widget 组合，不生成 Vue 文件 | ✅ |
| AI 原生 | Agent 自主决策何时渲染卡片 | ✅ |

---

## 十三、总结

### 13.1 方案可行性结论

**Live Card 方案完全可行，且实施成本较低**。核心原因：

1. **Widget 系统已就绪**：23 个 Widget 直接复用，无需新建 UI 组件
2. **Toolbox 架构天然支持**：DynamicAgentToolRegistry + ToolDefinition 契约完美匹配
3. **ChatWindow 改造极小**：消息结构扩展一个字段，模板新增一个渲染分支
4. **无数据库改动**：临时性定位避免了持久化的复杂度
5. **与 AAA Runtime 互补**：临时 vs 持久，覆盖不同场景

### 13.2 核心价值

Live Card 的价值不在于"替代 Markdown"，而在于**在对话中提供富 UI 表达能力**：

- **用户侧**：天气/统计/对比等场景获得更直观的视觉体验，可交互按钮让对话从"单向输出"变为"双向互动"
- **Agent 侧**：获得了在对话中"渲染 UI"的能力，不再受限于纯文本输出
- **架构侧**：验证了 Widget 系统的跨场景复用价值，为未来更多"AI + UI"场景奠定基础

### 13.3 与 AAA Runtime 的关系

Live Card 与 AAA Runtime 是**互补关系**，不是替代关系：

| 维度 | Live Card | AAA Runtime |
|---|---|---|
| 定位 | 对话内的临时 UI | 持久化的数据管理应用 |
| 数据 | Agent 快照，不持久化 | SQLite 持久化，支持 CRUD |
| 触发 | 对话中 Agent 自主决策 | 用户显式创建 |
| 复杂度 | 轻量（单卡片） | 重量（多视图/多记录） |
| 转化路径 | → 可通过"保存为应用"转化为 AAA Runtime | ← 接收 Live Card 转化 |

> **二者共享 Widget 系统，共同构成 KikoAI Plus 的"AI Native UI"能力矩阵。**

---

**附：本方案基于 2026-07-13 代码快照设计，实施前需重新核对 ChatWindow.vue 与 Toolbox 架构的最新状态。**
