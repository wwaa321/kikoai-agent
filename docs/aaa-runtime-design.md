# AAA Runtime 落地设计方案

> 版本: v1.0
> 日期: 2026-06-29
> 上游设计: [AI-Anything-App Runtime（AAA Runtime）设计方案.md](file:///d:/project/kikoai_plus/AI-Anything-App%20Runtime（AAA%20Runtime）设计方案.md)
> 架构约束: [toolbox-architecture.md](file:///d:/project/kikoai_plus/docs/toolbox-architecture.md)
> 设计原则: 低侵入 · 松耦合 · 渐进增强 · 复用优先

---

## 一、设计目标与定位

### 1.1 本方案要回答的问题

上游 [AAA Runtime 设计方案](file:///d:/project/kikoai_plus/AI-Anything-App%20Runtime（AAA%20Runtime）设计方案.md) 描绘了一个 AI 原生应用运行时的宏大蓝图，但它是一份**愿景文档**，没有回答以下工程问题：

1. AAA Runtime 在现有 [Toolbox 扩展工具箱](file:///d:/project/kikoai_plus/docs/toolbox-architecture.md) 中的结构定位是什么？（已明确：AAA Runtime 是 Toolbox 的一个**下级模块**，与 memo/todolist/heartbeat 同级；基于 AAA Runtime 构建的应用**不**出现在窗口侧边栏，侧边栏只有 AAA Runtime 管理界面的一个入口图标）
2. 现有 11 个工具（memo/todolist/heartbeat 等）要不要迁移到 AAA Runtime？
3. "Agent 生成配置，Runtime 运行" 在 KikoAI Plus 的 Electron + Vue3 架构里具体怎么落地？特别是 AAA Runtime 管理界面内部如何切换不同应用？
4. 上游方案里"永远不生成 Vue 文件"——AAA Runtime 创建的应用如何在管理界面内部渲染？是否需要改造 App.vue？
5. Storage Engine 要抽象，但现有所有工具都直接写 SQL（`window.electron.db.query`），抽象层放在哪一层？

本方案的目标是**给出一份可落地的工程答案**，而不是重复愿景。

### 1.2 核心定位决策

| 决策点 | 选择 | 理由 |
|---|---|---|
| AAA Runtime 与 Toolbox 的关系 | **AAA Runtime 是 Toolbox 的一个下级模块**，与 memo/todolist/heartbeat 同级 | 复用 Toolbox 的注册/启停/Agent 工具机制。AAA Runtime 自身有一个侧边栏入口；基于它构建的应用**不**单独出现在侧边栏，在 AAA Runtime 管理界面内部切换 |
| 现有工具是否迁移 | **不迁移，保持并行** | 现有 11 个工具的 bespoke View 已稳定运行，迁移成本高、收益低。AAA Runtime 只服务于"未来 Agent 动态创建的新应用" |
| 应用配置存储位置 | **SQLite 表 + 文件系统双写** | 表存元数据（注册、启用状态），文件系统存 schema/layout/capability 配置（便于 Agent 读写、版本管理、导出分享） |
| 应用数据存储 | **SQLite 动态建表** | 复用现有 `db.query` 通道，每个 AAA 应用一张专属表 `aaa_data_<app_id>`，字段由 schema 映射 |
| 是否生成 Vue 文件 | **不生成**，AAA Runtime 管理界面内部用 Widget 组合渲染应用 | AAA Runtime 自身作为一个 Toolbox 工具**静态注册**到 App.vue，无需改造 App.vue；应用切换在 AAA Runtime 管理界面内部完成，不涉及 App.vue 路由层 |
| Widget Engine 归属 | **独立目录 `src/widgets/`**，全项目共享 | 不仅是 AAA Runtime 用，未来现有工具也可渐进迁移到 Widget 体系 |

### 1.3 与上游方案的差异说明

本方案对上游设计做了三处调整，均为工程落地必须：

1. **存储抽象层级下移**：上游方案把 Storage Engine 描述为可替换 JSON/SQLite/DuckDB 的抽象层。本方案明确 v1 只实现 SQLite 适配器，但接口预留扩展点。理由：现有项目所有数据已在 SQLite，引入 JSON 存储是倒退。
2. **应用配置不强制文件系统**：上游方案要求每个应用一个目录（manifest/schema/layout/capability/data 五个 JSON 文件）。本方案允许配置以 JSON 字符串存于 SQLite，同时提供"导出为目录"能力。理由：Agent 在主进程生成配置后写文件需要 IPC，写 DB 更直接；但保留文件系统导出便于分享。
3. **不引入独立的 Query Engine**：上游方案单独列出 Query Engine（条件/排序/分页/聚合/全文搜索）。本方案将其合并进 Storage Engine，作为查询接口的一部分。理由：SQLite 本身已提供全部查询能力，再抽象一层纯属冗余。

---

## 二、现状评估（基于代码分析）

### 2.1 可直接复用的架构资产

| 资产 | 位置 | 在 AAA Runtime 中的角色 |
|---|---|---|
| `ToolDefinition` 契约 | [src/toolbox/types.ts:23-35](file:///d:/project/kikoai_plus/src/toolbox/types.ts#L23-L35) | AAA Runtime 自身作为一个 ToolDefinition 注册，复用全部启停/侧边栏/Premium 控制 |
| `DynamicAgentToolRegistry` | [electron/toolbox-service.ts:4-75](file:///d:/project/kikoai_plus/electron/toolbox-service.ts#L4-L75) | AAA 应用自动生成的 CRUD Agent 函数通过此注册表暴露给 LLM |
| `AgentTool` + `x-hitl` | [electron/agent-tools.ts:17-39](file:///d:/project/kikoai_plus/electron/agent-tools.ts#L17-L39) | 声明式人工确认机制，兑现上游"AI 与人工共同操作"目标 |
| `window.electron.db.query` 通用 SQL 通道 | [electron/preload.ts:27-29](file:///d:/project/kikoai_plus/electron/preload.ts#L27-L29) | Storage Engine 的底层通道，无需为 AAA 应用新增 IPC |
| `plugins` 表 + 启停机制 | [electron/db.ts](file:///d:/project/kikoai_plus/electron/db.ts) + [ToolboxStore.ts:91-119](file:///d:/project/kikoai_plus/src/toolbox/ToolboxStore.ts#L91-L119) | AAA Runtime 自身作为一个工具注册到 plugins 表，复用现有启停 UI（单个 AAA 应用不单独注册到 plugins） |
| Sidebar 动态注入 | [src/components/Sidebar.vue:48-55](file:///d:/project/kikoai_plus/src/components/Sidebar.vue#L48-L55) | AAA Runtime 自身的侧边栏入口注入到 `extensionMenuItems`（基于 AAA Runtime 构建的应用**不**注入侧边栏） |
| `CapabilityManifest` 模式 | [electron/capability-types.ts:54-98](file:///d:/project/kikoai_plus/electron/capability-types.ts#L54-L98) | AAA 应用的 manifest 结构可参照此设计，复用 inputSchema/outputSchema 字段 |
| CSS 变量主题系统 | 全项目 | Widget 系统直接使用 `var(--accent)` 等，天然支持 dark/light 主题 |
| Lucide 图标库 + icon-resolver | [src/toolbox/icon-resolver.ts](file:///d:/project/kikoai_plus/src/toolbox/icon-resolver.ts) | AAA 应用 manifest.icon 复用此映射 |

### 2.2 必须新建的模块

| 模块 | 目录 | 职责 |
|---|---|---|
| Schema Engine | `src/aaa-runtime/schema/` | JSON Schema 加载、字段类型映射、校验、默认值、类型转换 |
| Widget Engine | `src/widgets/` + `src/aaa-runtime/widget-registry.ts` | 预置 Widget 组件库 + 按 schema.type 自动选择 Widget |
| Storage Engine | `electron/aaa-runtime/storage/` | StorageAdapter 接口 + SQLiteAdapter 实现，封装 CRUD |
| Application Registry | `electron/aaa-runtime/app-registry.ts` | 应用注册中心，扫描/注册/查询 AAA 应用 |
| AAA Runtime 工具 | `src/tools/aaa-runtime/` | 作为 Toolbox 工具的入口，含应用管理界面 |
| 应用运行时视图 | `src/aaa-runtime/RuntimeView.vue` | 通用运行时视图，根据当前应用配置渲染 Widget 组合 |

### 2.3 必须改造的现有代码

| 文件 | 改动范围 | 改动说明 |
|---|---|---|
| [electron/db.ts](file:///d:/project/kikoai_plus/electron/db.ts) | 小 | schema 中追加 AAA Runtime 相关表 |
| [electron/preload.ts](file:///d:/project/kikoai_plus/electron/preload.ts) | 小 | 新增 `window.electron.aaa` 命名空间 |
| [electron/main.ts](file:///d:/project/kikoai_plus/electron/main.ts) | 小 | 启动时初始化 AAA Runtime 服务 |

> **注**：[App.vue](file:///d:/project/kikoai_plus/src/App.vue) **无需改造**。AAA Runtime 作为一个 Toolbox 工具，与 memo/heartbeat 一样静态注册到 `extensionComponentMap` 即可。Agent 创建的应用不注入侧边栏，在 AAA Runtime 管理界面内部通过组件状态切换渲染，不涉及 App.vue 的路由层。

### 2.4 关键阻碍与对策

**阻碍 1：前后端双定义债务**

前端 `agentFunctions`（[ToolDefinition](file:///d:/project/kikoai_plus/src/toolbox/types.ts#L23-L35)）与后端 `extensionAgentTools`（[agent-definitions.ts](file:///d:/project/kikoai_plus/electron/extension-tools/agent-definitions.ts)）存在重复定义，AAA Runtime 若沿用此模式，每创建一个应用就要在两处同步配置。

**对策**：AAA Runtime 的 Agent 工具**只在后端动态生成**。前端不定义 `agentFunctions`，而是通过 IPC 从主进程拉取当前可用的 AAA 应用工具列表。这避免了双定义，且符合"Agent 在主进程执行"的现有架构。

**阻碍 2：`db.query` 暴露完整 SQL 能力**

[preload.ts:27-29](file:///d:/project/kikoai_plus/electron/preload.ts#L27-L29) 的 `window.electron.db.query` 允许渲染进程执行任意 SQL，AAA Runtime 若直接用此通道，Agent 可能写坏非本应用表。

**对策**：Storage Engine 在主进程侧实现，所有 CRUD 调用经过应用 ID + schema 白名单校验。渲染进程不直接执行 AAA 应用的 SQL，而是通过 `window.electron.aaa.crud(appId, action, payload)` 调用，由主进程校验后执行。

> **注**：原本识别的"App.vue 硬编码 v-if 链"阻碍已不成立。因为基于 AAA Runtime 构建的应用不注入侧边栏，AAA Runtime 自身作为 Toolbox 工具静态注册到 `extensionComponentMap` 即可，无需改造 App.vue。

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
│  │  ├─ memo, todolist, heartbeat ... (现有 11 个工具)       │   │
│  │  └─ aaa-runtime  ← AAA Runtime 自身作为一个工具注册       │   │
│  └──────────────────────────────────────────────────────────┘   │
│                          │                                       │
│           ┌──────────────┼──────────────┐                       │
│           ▼              ▼              ▼                        │
│  ┌──────────────┐ ┌───────────┐ ┌──────────────────────┐        │
│  │  Sidebar      │ │ App.vue   │ │ AAA RuntimeShell     │       │
│  │  (仅一个入口) │ │ (静态注册) │ │ (内部切换应用/视图)    │       │
│  └──────────────┘ └─────┬─────┘ └──────────┬───────────┘        │
│                         │                  │                    │
│                         │                  ▼                    │
│                         │     ┌────────────────────────────┐    │
│                         │     │   Widget Engine (新建)      │    │
│                         │     │   TextInput/Select/Table... │    │
│                         │     └────────────┬───────────────┘    │
│                         │                  │                    │
│                         │     ┌────────────────────────────┐    │
│                         │     │   Schema Engine (新建)      │    │
│                         │     │   字段类型/校验/默认值       │    │
│                         │     └────────────────────────────┘    │
│                         │                  │                    │
│  ┌──────────────────────┴──────────────────┴───────────────┐    │
│  │  window.electron.aaa.* (新增 IPC 命名空间)               │    │
│  └──────────────────────┬───────────────────────────────────┘    │
└──────────────────────────┬───────────────────────────────────────┘
                           │ IPC
                           ▼
┌──────────────────────────────────────────────────────────────────┐
│                      Electron Main                               │
│                                                                  │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │              AAA Runtime Service (新建)                  │   │
│  │  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐   │   │
│  │  │ AppRegistry  │  │ StorageEngine│  │ AgentToolGen  │   │   │
│  │  │ (应用注册中心)│  │ (存储引擎)    │  │ (Agent工具生成)│   │   │
│  │  └──────┬───────┘  └──────┬───────┘  └──────┬───────┘   │   │
│  │         │                 │                 │            │   │
│  │         └─────────────────┴─────────────────┘            │   │
│  │                           │                              │   │
│  │  ┌────────────────────────▼─────────────────────────┐    │   │
│  │  │  DynamicAgentToolRegistry (现有, 复用)            │    │   │
│  │  │  注册 AAA 应用自动生成的 CRUD 函数                │    │   │
│  │  └──────────────────────────────────────────────────┘    │   │
│  └──────────────────────────────────────────────────────────┘   │
│                                                                  │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │              SQLite (现有 db.ts)                          │   │
│  │  ├─ aaa_apps (应用注册表)                                │   │
│  │  ├─ aaa_data_<app_id> (动态建表, 每应用一张)             │   │
│  │  └─ plugins (复用, AAA 应用启用状态)                     │   │
│  └──────────────────────────────────────────────────────────┘   │
└──────────────────────────────────────────────────────────────────┘
```

### 3.2 数据流：Agent 创建一个图书管理应用

```
用户: "创建一个图书管理应用"
   │
   ▼
Agent (主进程 LLM Loop)
   │  调用 aaa_app_create 工具
   │  参数: { name:"Book Manager", schema:{...}, layout:{...}, capability:{...} }
   ▼
AAA Runtime Service
   │  1. 校验 schema 合法性 (Schema Engine)
   │  2. 生成 app_id = "book"
   │  3. 写入 aaa_apps 表 (AppRegistry)
   │  4. 动态建表 aaa_data_book (StorageEngine)
   │  5. 生成 Agent 函数: book_create / book_update / book_delete / book_query / book_get / book_count
   │  6. 注册到 DynamicAgentToolRegistry
   │  7. 推送 IPC 事件 aaa:app-registered 到渲染进程
   ▼
渲染进程
   │  1. AAA Runtime 管理界面收到 aaa:app-registered 事件, 刷新应用列表
   │  2. 用户进入「AI 应用」→ 点击 "Book Manager" → 内部状态切换
   │  3. RuntimeShell 渲染 RuntimeView → 加载 book 应用配置 → 渲染 Widget 组合
   ▼
用户立即可用, 全程未生成任何 Vue 文件, 未触碰侧边栏与 App.vue
```

---

## 四、核心模块详细设计

### 4.1 Schema Engine — 数据结构引擎

**文件**: `src/aaa-runtime/schema/`

#### 4.1.1 字段类型系统

```typescript
// src/aaa-runtime/schema/types.ts

/** 支持的字段类型 — 对应上游方案的 schema.json fields[].type */
export type FieldType =
  | 'string'        // → TextInput
  | 'text'          // → Textarea (长文本)
  | 'number'        // → NumberInput
  | 'boolean'       // → Switch
  | 'enum'          // → Select
  | 'multi-enum'    // → MultiSelect
  | 'date'          // → DatePicker
  | 'datetime'      // → DateTimePicker
  | 'image'         // → ImageUploader
  | 'file'          // → FileUploader
  | 'tag'           // → TagInput
  | 'relation'      // → RelationSelect (关联其他 AAA 应用)
  | 'json'          // → JsonEditor (高级字段)

/** 字段定义 */
export interface FieldDef {
  id: string;                    // 字段标识, 用于数据库列名
  type: FieldType;
  label: string;                 // 显示名称
  description?: string;          // 字段说明
  required?: boolean;
  default?: any;                 // 默认值
  options?: (string | { value: string; label: string })[];  // enum/multi-enum 选项
  multiple?: boolean;            // 是否多选 (用于 relation)
  relationAppId?: string;        // relation 类型: 关联的 AAA 应用 ID
  validation?: {                 // 校验规则
    min?: number;                // number: 最小值; string: 最小长度
    max?: number;                // number: 最大值; string: 最大长度
    pattern?: string;            // string: 正则校验
  };
  /** 是否在列表视图默认显示 */
  showInList?: boolean;
  /** 是否在列表视图默认可搜索 */
  searchable?: boolean;
}

/** Schema 定义 — 对应上游方案的 schema.json */
export interface SchemaDef {
  name: string;                  // 实体名称, 如 "Book"
  icon?: string;                 // 实体图标 (lucide name)
  fields: FieldDef[];
}
```

#### 4.1.2 Schema Engine 职责

```typescript
// src/aaa-runtime/schema/engine.ts

export class SchemaEngine {
  /** 加载并校验 SchemaDef 结构合法性 */
  validate(schema: unknown): schema is SchemaDef;

  /** 生成 SQLite 建表 DDL */
  toCreateTableDDL(appId: string, schema: SchemaDef): string;

  /** 为给定数据填充默认值 */
  applyDefaults(data: Record<string, any>, schema: SchemaDef): Record<string, any>;

  /** 校验单条数据是否符合 schema (写入前校验) */
  validateData(data: Record<string, any>, schema: SchemaDef): { valid: boolean; errors: string[] };

  /** 类型转换: 把 SQLite 返回的行转换为 schema 类型 (处理 INTEGER→boolean 等) */
  coerceRow(row: Record<string, any>, schema: SchemaDef): Record<string, any>;

  /** 类型转换: 把前端输入转换为 SQLite 可存储的格式 (boolean→0/1, array→JSON) */
  toStorage(data: Record<string, any>, schema: SchemaDef): Record<string, any>;
}
```

#### 4.1.3 类型到 SQLite 列的映射

| FieldType | SQLite 列类型 | 存储格式 | 备注 |
|---|---|---|---|
| string | TEXT | 原始字符串 | |
| text | TEXT | 原始字符串 | UI 上用 Textarea |
| number | REAL | 浮点数 | 兼容整数 |
| boolean | INTEGER | 0 / 1 | |
| enum | TEXT | 选项 value | |
| multi-enum | TEXT | JSON 数组字符串 | `["a","b"]` |
| date | TEXT | ISO 日期 `YYYY-MM-DD` | |
| datetime | TEXT | ISO 时间戳 | |
| image | TEXT | 文件路径或 base64 | 优先存路径 |
| file | TEXT | 文件路径 | |
| tag | TEXT | JSON 数组字符串 | |
| relation | TEXT | 关联记录 ID 或 JSON 数组 | multiple 控制 |
| json | TEXT | JSON 字符串 | |

所有 AAA 应用表统一附加系统列：`id TEXT PRIMARY KEY`, `created_at TEXT`, `updated_at TEXT`, `created_by TEXT`（区分人工创建还是 Agent 创建）。

### 4.2 Widget Engine — 组件引擎

**文件**: `src/widgets/`（通用 Widget 目录）+ `src/aaa-runtime/widget-registry.ts`（注册表）

#### 4.2.1 设计原则

1. **每个 Widget 是独立 Vue SFC**，遵循现有 CSS 变量主题系统
2. **Widget 只关心数据双向绑定**，不关心业务逻辑
3. **Widget 暴露统一 props 契约**：`modelValue`（值）、`field`（FieldDef）、`disabled`
4. **支持运行时注册**，未来可由 Agent 动态添加新 Widget

#### 4.2.2 Widget 接口契约

```typescript
// src/widgets/types.ts

/** Widget 组件统一 props 契约 */
export interface WidgetProps {
  modelValue: any;
  field: FieldDef;
  disabled?: boolean;
  placeholder?: string;
}

/** Widget 注册项 */
export interface WidgetRegistration {
  type: FieldType;              // 适配的字段类型
  component: Component;         // Vue 组件
  displayName: string;          // 在布局编辑器中的显示名
  defaultLayout?: 'full' | 'half' | 'third';  // 默认布局宽度
}

/** 视图级 Widget (非字段绑定, 用于布局) */
export type ViewWidgetType =
  | 'SearchBar'
  | 'Table'
  | 'Pagination'
  | 'Form'
  | 'Toolbar'
  | 'Gallery'
  | 'Kanban'
  | 'Timeline'
  | 'Chart'
  | 'Statistics';
```

#### 4.2.3 预置 Widget 清单（v1 范围）

**字段级 Widget**（`src/widgets/fields/`）：

| Widget | 对应 FieldType | 文件 |
|---|---|---|
| TextInput | string | `TextInput.vue` |
| Textarea | text | `Textarea.vue` |
| NumberInput | number | `NumberInput.vue` |
| Switch | boolean | `Switch.vue` |
| Select | enum | `Select.vue` |
| MultiSelect | multi-enum | `MultiSelect.vue` |
| DatePicker | date | `DatePicker.vue` |
| DateTimePicker | datetime | `DateTimePicker.vue` |
| ImageUploader | image | `ImageUploader.vue` |
| FileUploader | file | `FileUploader.vue` |
| TagInput | tag | `TagInput.vue` |
| RelationSelect | relation | `RelationSelect.vue` |
| JsonEditor | json | `JsonEditor.vue` |

**视图级 Widget**（`src/widgets/views/`）：

| Widget | 用途 | 数据来源 |
|---|---|---|
| SearchBar | 列表搜索栏 | 触发查询 |
| Table | 列表表格 | 当前应用数据 |
| Pagination | 分页 | 总数 |
| Form | 编辑表单 | 当前选中记录 |
| Toolbar | 操作栏（新增/导入/导出/AI操作） | 触发动作 |
| Gallery | 图片网格视图 | image 类型字段 |
| Kanban | 看板视图 | enum 字段作为列 |
| Statistics | 统计卡片 | 聚合查询 |

#### 4.2.4 WidgetRegistry

```typescript
// src/aaa-runtime/widget-registry.ts

import type { Component } from 'vue';
import type { FieldType, WidgetRegistration, ViewWidgetType } from '../widgets/types';

class WidgetRegistryImpl {
  private fieldWidgets = new Map<FieldType, WidgetRegistration>();
  private viewWidgets = new Map<ViewWidgetType, Component>();

  registerFieldWidget(reg: WidgetRegistration) {
    this.fieldWidgets.set(reg.type, reg);
  }

  registerViewWidget(type: ViewWidgetType, component: Component) {
    this.viewWidgets.set(type, component);
  }

  getFieldWidget(type: FieldType): Component | null {
    return this.fieldWidgets.get(type)?.component ?? null;
  }

  getViewWidget(type: ViewWidgetType): Component | null {
    return this.viewWidgets.get(type) ?? null;
  }
}

export const widgetRegistry = new WidgetRegistryImpl();
```

### 4.3 Storage Engine — 存储引擎

**文件**: `electron/aaa-runtime/storage/`

#### 4.3.1 StorageAdapter 接口

```typescript
// electron/aaa-runtime/storage/types.ts

export interface StorageAdapter {
  /** 初始化存储 (建表) */
  initStorage(appId: string, schema: SchemaDef): Promise<void>;

  /** 创建记录 */
  create(appId: string, schema: SchemaDef, data: Record<string, any>): Promise<{ id: string; data: Record<string, any> }>;

  /** 更新记录 */
  update(appId: string, schema: SchemaDef, id: string, data: Record<string, any>): Promise<{ data: Record<string, any> }>;

  /** 删除记录 */
  delete(appId: string, id: string): Promise<void>;

  /** 查询单条 */
  findById(appId: string, schema: SchemaDef, id: string): Promise<Record<string, any> | null>;

  /** 条件查询 */
  query(appId: string, schema: SchemaDef, options: QueryOptions): Promise<{ rows: Record<string, any>[]; total: number }>;

  /** 计数 */
  count(appId: string, options?: QueryOptions): Promise<number>;
}

export interface QueryOptions {
  where?: Record<string, any>;       // 等值条件
  like?: Record<string, string>;     // 模糊匹配
  orderBy?: { field: string; direction: 'ASC' | 'DESC' };
  page?: number;                     // 从 1 开始
  pageSize?: number;
  fullText?: string;                 // 全文搜索关键词
}
```

#### 4.3.2 SQLiteAdapter 实现

```typescript
// electron/aaa-runtime/storage/sqlite-adapter.ts

import { SchemaEngine } from '../../src/aaa-runtime/schema/engine';
import type { StorageAdapter, QueryOptions } from './types';

export class SQLiteAdapter implements StorageAdapter {
  constructor(
    private db: any,                  // sqlite3.Database
    private schemaEngine: SchemaEngine
  ) {}

  async initStorage(appId: string, schema: SchemaDef): Promise<void> {
    // 1. 校验 appId 仅包含 [a-z0-9_], 防止 SQL 注入
    if (!/^[a-z0-9_]+$/.test(appId)) {
      throw new Error(`Invalid appId: ${appId}`);
    }
    const tableName = `aaa_data_${appId}`;
    // 2. 生成建表 DDL (由 SchemaEngine 完成, 内部做字段名白名单校验)
    const ddl = this.schemaEngine.toCreateTableDDL(appId, schema);
    await this.dbRun(ddl);
  }

  async create(appId, schema, data) {
    const { id, storage } = this.prepareRecord(schema, data);
    const columns = ['id', 'created_at', 'updated_at', 'created_by', ...Object.keys(storage)];
    const placeholders = columns.map(() => '?').join(',');
    await this.dbRun(
      `INSERT INTO aaa_data_${appId} (${columns.join(',')}) VALUES (${placeholders})`,
      [id, new Date().toISOString(), new Date().toISOString(), 'agent', ...Object.values(storage)]
    );
    return { id, data: this.schemaEngine.coerceRow(storage, schema) };
  }

  // update / delete / query / count 实现类似, 均经过 appId + 字段名白名单校验
  // ...
}
```

**安全要点**：
- `appId` 严格正则校验 `^[a-z0-9_]+$`
- 所有字段名在 SchemaEngine.toCreateTableDDL 中校验为合法标识符
- 查询条件的字段名也经过白名单校验（必须存在于 schema.fields）
- 参数化查询，杜绝 SQL 注入

### 4.4 Application Registry — 应用注册中心

**文件**: `electron/aaa-runtime/app-registry.ts`

#### 4.4.1 AppRegistry 设计

```typescript
// electron/aaa-runtime/app-registry.ts

import { sqlite3 } from 'sqlite3';
import { SchemaEngine } from '../../src/aaa-runtime/schema/engine';
import { SQLiteAdapter } from './storage/sqlite-adapter';
import { AgentToolGenerator } from './agent-tool-generator';

export interface AAAApp {
  id: string;                      // 应用 ID, 如 "book"
  name: string;                    // 显示名, 如 "Book Manager"
  icon: string;                    // lucide 图标名
  version: string;
  schema: SchemaDef;               // 数据结构
  layout: LayoutDef;               // UI 布局
  capability: CapabilityDef;       // 能力声明
  createdAt: string;
  updatedAt: string;
}

export class AppRegistry {
  private apps = new Map<string, AAAApp>();
  private storage: SQLiteAdapter;
  private toolGen: AgentToolGenerator;

  constructor(private db: any, private schemaEngine: SchemaEngine) {
    this.storage = new SQLiteAdapter(db, schemaEngine);
    this.toolGen = new AgentToolGenerator();
  }

  /** 启动时加载所有已注册应用 */
  async loadAll(): Promise<void> {
    const rows = await this.dbAll('SELECT * FROM aaa_apps');
    for (const row of rows) {
      const app: AAAApp = {
        id: row.id,
        name: row.name,
        icon: row.icon,
        version: row.version,
        schema: JSON.parse(row.schema),
        layout: JSON.parse(row.layout),
        capability: JSON.parse(row.capability),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };
      this.apps.set(app.id, app);
    }
  }

  /** 注册新应用 (由 Agent 调用) */
  async register(app: Omit<AAAApp, 'createdAt' | 'updatedAt'>): Promise<AAAApp> {
    // 1. 校验 schema
    if (!this.schemaEngine.validate(app.schema)) {
      throw new Error('Invalid schema');
    }
    // 2. 写入 aaa_apps 表
    const now = new Date().toISOString();
    await this.dbRun(
      `INSERT INTO aaa_apps (id, name, icon, version, schema, layout, capability, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [app.id, app.name, app.icon, app.version,
       JSON.stringify(app.schema), JSON.stringify(app.layout), JSON.stringify(app.capability),
       now, now]
    );
    // 3. 初始化存储 (建表)
    await this.storage.initStorage(app.id, app.schema);
    // 4. 缓存
    const fullApp = { ...app, createdAt: now, updatedAt: now };
    this.apps.set(app.id, fullApp);
    return fullApp;
  }

  /** 注销应用 */
  async unregister(appId: string): Promise<void> {
    // 删除数据表
    await this.dbRun(`DROP TABLE IF EXISTS aaa_data_${appId}`);
    // 删除注册记录
    await this.dbRun('DELETE FROM aaa_apps WHERE id = ?', [appId]);
    this.apps.delete(appId);
  }

  /** 列出所有应用 */
  list(): AAAApp[] {
    return Array.from(this.apps.values());
  }

  /** 获取单个应用 */
  get(appId: string): AAAApp | undefined {
    return this.apps.get(appId);
  }
}
```

#### 4.4.2 应用导出/导入（兑现上游方案的"复制目录即可"承诺）

```typescript
// electron/aaa-runtime/app-io.ts

/** 导出应用为目录 (manifest.json + schema.json + layout.json + capability.json + data.json) */
export async function exportApp(appId: string, targetDir: string): Promise<void>;

/** 从目录导入应用 (扫描 manifest.json, 调用 AppRegistry.register) */
export async function importApp(sourceDir: string): Promise<AAAApp>;
```

这使得"复制一个目录即可新增应用"在上游方案中描述的能力得以保留，但作为可选操作而非唯一注册途径。

### 4.5 Agent Tool Generator — Agent 工具自动生成

**文件**: `electron/aaa-runtime/agent-tool-generator.ts`

为每个 AAA 应用自动生成标准 CRUD Agent 工具，注册到 `DynamicAgentToolRegistry`。

```typescript
// electron/aaa-runtime/agent-tool-generator.ts

import type { AgentTool } from '../agent-tools';

export class AgentToolGenerator {
  /** 为一个 AAA 应用生成 CRUD 工具集 */
  generate(app: AAAApp, storage: StorageAdapter): AgentTool[] {
    const prefix = app.id;  // 如 "book"
    return [
      this.genCreate(app, storage, prefix),
      this.genUpdate(app, storage, prefix),
      this.genDelete(app, storage, prefix),
      this.genQuery(app, storage, prefix),
      this.genGet(app, storage, prefix),
    ];
  }

  private genCreate(app, storage, prefix): AgentTool {
    return {
      definition: {
        type: 'function',
        function: {
          name: `${prefix}_create`,
          description: `在「${app.name}」中创建一条记录。字段: ${this.describeFields(app.schema)}`,
          parameters: this.schemaToParameters(app.schema),
          // 关键: 写操作默认要求人工确认, 兑现"AI 与人工共同操作"
          'x-hitl': {
            type: 'confirm',
            message: `允许 Agent 在「${app.name}」中创建此记录吗？`,
            timeout: 300000,  // 5 分钟超时
          },
        },
      },
      execute: async (args, db) => {
        try {
          const result = await storage.create(app.id, app.schema, args);
          return `已创建记录, ID: ${result.id}`;
        } catch (e: any) {
          return `创建失败: ${e.message}`;
        }
      },
    };
  }

  // update/delete/query/get 类似
  // update 和 delete 同样加 x-hitl, query/get 不加

  /** 把 SchemaDef 转换为 OpenAI function parameters 格式 */
  private schemaToParameters(schema: SchemaDef): Record<string, any> {
    const properties: Record<string, any> = {};
    const required: string[] = [];
    for (const f of schema.fields) {
      properties[f.id] = {
        type: this.fieldTypeToJsonSchemaType(f.type),
        description: f.label + (f.description ? ` - ${f.description}` : ''),
        enum: f.options?.map(o => typeof o === 'string' ? o : o.value),
      };
      if (f.required) required.push(f.id);
    }
    return { type: 'object', properties, required };
  }
}
```

#### 4.5.1 应用级 Agent 工具命名约定

| 工具名 | 作用 | HITL |
|---|---|---|
| `<appId>_create` | 创建记录 | 否（提升 Agent 自动化体验） |
| `<appId>_update` | 更新记录 | 否（提升 Agent 自动化体验） |
| `<appId>_delete` | 删除记录 | 是（5分钟超时） |
| `<appId>_query` | 条件查询（行数自适应输出，见下） | 否 |
| `<appId>_get` | 获取单条（完整记录，含长文本全文） | 否 |
| `<appId>_count` | 条件计数（只返回总数，token 成本趋近于零） | 否 |

`_query` 输出 token 优化（防止 tool result 常驻对话历史造成上下文浪费）：
- 分页保护：pageSize 钳制上限 50（默认 20）
- 行数自适应：≤3 条返回完整记录（详情模式）；>3 条仅返回摘要字段 + 长值截断（摘要模式，紧凑 JSON）
- 摘要字段回退链：`showInList` 标记 → 前 5 个轻量类型字段（string/number/boolean/enum/date/datetime）→ 全字段兜底
- 长值截断：text/json >100 字符（其他字符串 >300），截断标记显式指向 `_get` 防止 Agent 误读半截内容
- Agent 可传 `fields` 参数显式指定投影列（schema 字段 + 系统列白名单校验）

应用级工具：`aaa_app_create` / `aaa_app_list` / `aaa_app_get` / `aaa_app_update` / `aaa_app_delete` / `aaa_capability_bind` / `aaa_capability_unbind` / `aaa_ai_action_define` / `aaa_ai_action_remove`（管理应用本身，写操作加 HITL）。

### 4.6 Layout 与 View 系统

#### 4.6.1 Layout 定义

```typescript
// src/aaa-runtime/layout/types.ts

export interface LayoutDef {
  views: ViewDef[];
}

export interface ViewDef {
  id: string;                      // 视图 ID, 如 "list" / "detail" / "gallery"
  name: string;                    // 显示名, 如 "列表" / "详情"
  type: 'list' | 'detail' | 'gallery' | 'kanban' | 'statistics';
  widgets: ViewWidgetConfig[];     // 视图包含的 Widget
  /** 列表视图: 默认显示哪些字段 */
  listFields?: string[];
  /** 看板视图: 用哪个 enum 字段作为列分组 */
  kanbanColumnField?: string;
  /** 统计视图: 配置 */
  statistics?: StatisticsConfig[];
}

export interface ViewWidgetConfig {
  type: ViewWidgetType;            // 'SearchBar' | 'Table' | 'Form' | ...
  options?: Record<string, any>;   // Widget 特定配置
}
```

#### 4.6.2 同一应用的多个 View

一个 Book 应用可以拥有：列表视图（Table + SearchBar + Pagination）、详情视图（Form + Toolbar）、封面视图（Gallery）、统计视图（Statistics）。Agent 可通过 `aaa_app_update` 工具新增 View。

### 4.7 Capability 能力系统

#### 4.7.1 Capability 定义

```typescript
// src/aaa-runtime/capability/types.ts

export type CapabilityType =
  | 'crud'            // 基础增删改查 (默认)
  | 'search'          // 全文搜索
  | 'statistics'      // 统计聚合
  | 'import_csv'      // CSV 导入
  | 'export_csv'      // CSV 导出
  | 'ai_summary'      // AI 总结单条记录
  | 'ai_batch_tag'    // AI 批量打标签
  | 'ai_auto_fill'    // AI 自动填写缺失字段
  | 'ai_recommend'    // AI 推荐
  | 'ai_qa'           // 基于应用数据的问答
  | 'custom';         // 自定义能力 (调用已注册的 capability-center 能力)

export interface CapabilityDef {
  capabilities: CapabilityType[];
  /** 自定义能力配置 (当包含 'custom' 时) */
  customCapabilities?: { capabilityId: string; bindingField?: string }[];
}
```

#### 4.7.2 与现有 capability-center 的关系

AAA Runtime 的 `custom` 能力类型可绑定到 [capability-center](file:///d:/project/kikoai_plus/src/tools/capability-center/) 已注册的外部 HTTP 能力。例如一个"客户管理"应用可绑定一个"发邮件"capability，在 Toolbar 中显示按钮。

---

## 五、数据库设计

### 5.1 新增表结构

在 [electron/db.ts](file:///d:/project/kikoai_plus/electron/db.ts) 的 schema 中追加：

```sql
-- AAA 应用注册表
CREATE TABLE IF NOT EXISTS aaa_apps (
  id TEXT PRIMARY KEY,             -- 应用 ID, 如 'book'
  name TEXT NOT NULL,              -- 显示名
  icon TEXT NOT NULL DEFAULT 'AppWindow',  -- lucide 图标名
  version TEXT NOT NULL DEFAULT '1.0',
  schema TEXT NOT NULL,            -- SchemaDef JSON
  layout TEXT NOT NULL,            -- LayoutDef JSON
  capability TEXT NOT NULL,        -- CapabilityDef JSON
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- AAA 应用数据表 (动态建表, 每应用一张)
-- 命名规则: aaa_data_<app_id>
-- 由 SQLiteAdapter.initStorage() 创建, 字段由 SchemaEngine.toCreateTableDDL() 生成
-- 统一系统列: id, created_at, updated_at, created_by
```

### 5.2 复用现有表

- `plugins` 表：AAA Runtime 自身作为工具 `aaa-runtime` 注册到 plugins 表，控制整体启用状态。单个 AAA 应用是否在侧边栏显示，由 `aaa_apps` 表的 `enabled` 字段（可后续追加）控制。
- 通知表 `notifications`：AAA Runtime 的 AI 操作通知复用此表。

---

## 六、IPC 通道扩展

### 6.1 新增 `window.electron.aaa` 命名空间

在 [electron/preload.ts](file:///d:/project/kikoai_plus/electron/preload.ts) 新增：

```typescript
// preload.ts 新增
aaa: {
  // ── 应用管理 ──
  listApps: (): Promise<AAAApp[]> =>
    ipcRenderer.invoke('aaa:list-apps'),
  getApp: (appId: string): Promise<AAAApp | null> =>
    ipcRenderer.invoke('aaa:get-app', appId),
  createApp: (config: AppCreateConfig): Promise<AAAApp> =>
    ipcRenderer.invoke('aaa:create-app', config),
  updateApp: (appId: string, config: Partial<AAACreateConfig>): Promise<AAAApp> =>
    ipcRenderer.invoke('aaa:update-app', appId, config),
  deleteApp: (appId: string): Promise<void> =>
    ipcRenderer.invoke('aaa:delete-app', appId),

  // ── 数据 CRUD (经主进程校验) ──
  crud: {
    create: (appId: string, data: Record<string, any>): Promise<{ id: string }> =>
      ipcRenderer.invoke('aaa:crud-create', { appId, data }),
    update: (appId: string, id: string, data: Record<string, any>): Promise<void> =>
      ipcRenderer.invoke('aaa:crud-update', { appId, id, data }),
    delete: (appId: string, id: string): Promise<void> =>
      ipcRenderer.invoke('aaa:crud-delete', { appId, id }),
    get: (appId: string, id: string): Promise<Record<string, any> | null> =>
      ipcRenderer.invoke('aaa:crud-get', { appId, id }),
    query: (appId: string, options: QueryOptions): Promise<{ rows: any[]; total: number }> =>
      ipcRenderer.invoke('aaa:crud-query', { appId, options }),
  },

  // ── 导入导出 ──
  exportApp: (appId: string, targetDir: string): Promise<void> =>
    ipcRenderer.invoke('aaa:export-app', { appId, targetDir }),
  importApp: (sourceDir: string): Promise<AAAApp> =>
    ipcRenderer.invoke('aaa:import-app', { sourceDir }),

  // ── 事件监听 ──
  onAppRegistered: (cb: (app: AAAApp) => void) => {
    const handler = (_e: any, app: AAAApp) => cb(app);
    ipcRenderer.on('aaa:app-registered', handler);
    return () => ipcRenderer.off('aaa:app-registered', handler);
  },
  onAppUnregistered: (cb: (appId: string) => void) => {
    const handler = (_e: any, appId: string) => cb(appId);
    ipcRenderer.on('aaa:app-unregistered', handler);
    return () => ipcRenderer.off('aaa:app-unregistered', handler);
  },
},
```

### 6.2 IPC Handler 注册

在 [electron/main.ts](file:///d:/project/kikoai_plus/electron/main.ts) 的 `app.whenReady` 中追加：

```typescript
import { initAAARuntime } from './aaa-runtime';

app.whenReady().then(() => {
  // ... 现有初始化
  initAAARuntime(db);  // 新增: 初始化 AAA Runtime 服务
  createWindow();
});
```

`initAAARuntime` 内部完成：实例化 AppRegistry / Storage / AgentToolGenerator，注册所有 IPC handler，加载已存在的应用并生成 Agent 工具到 `DynamicAgentToolRegistry`。

---

## 七、App.vue 关系说明（无需改造）

### 7.1 为什么不需要改造 App.vue

基于本方案的结构定位——AAA Runtime 是 Toolbox 的**下级模块**（与 memo/todolist/heartbeat 同级），基于 AAA Runtime 构建的应用**不**注入窗口侧边栏——因此 [App.vue](file:///d:/project/kikoai_plus/src/App.vue) **无需任何改造**。

- AAA Runtime 自身作为一个 Toolbox 工具，与 memo/heartbeat 一样**静态注册**到 [App.vue](file:///d:/project/kikoai_plus/src/App.vue) 的 `extensionComponentMap`，走现有的 v-if 渲染路径，侧边栏只出现一个「AI 应用」入口
- Agent 动态创建的应用（Book Manager 等）**不**单独注册到侧边栏，**不**触碰 App.vue
- 应用切换在 AAA Runtime 管理界面**内部**通过组件状态完成，与 App.vue 的路由层无关

### 7.2 管理界面内部的应用切换

RuntimeShell 内部维护一个 `currentAppId` 状态，实现"应用列表 ↔ 应用运行时"的切换，不依赖 App.vue 的路由：

```typescript
// src/tools/aaa-runtime/RuntimeShell.vue 内部状态
const currentAppId = ref<string | null>(null);

// 用户在应用列表点击某应用 → currentAppId 赋值 → 渲染对应 RuntimeView
// 用户点击"返回" → currentAppId = null → 回到应用列表
```

这种"管理界面内部路由"模式与现有 [capability-center](file:///d:/project/kikoai_plus/src/tools/capability-center/) 的视图切换方式一致，是 Toolbox 工具的常见模式，不引入新的架构风险。

---

## 八、AAA Runtime 作为 Toolbox 工具的注册

### 8.1 ToolDefinition

```typescript
// src/tools/aaa-runtime/index.ts

import type { ToolDefinition } from '../../toolbox/types';

export const aaaRuntimeTool: ToolDefinition = {
  id: 'aaa-runtime',
  name: 'AI 应用工厂',
  description: '基于配置动态生成 CRUD 应用的 AI 原生运行时',
  category: 'other',
  version: '1.0.0',
  isPremium: true,  // 作为高级功能

  sidebar: {
    id: 'aaa-runtime',
    icon: 'Boxes',
    label: 'AI 应用',
    order: 50,
    component: 'RuntimeShell',
  },

  // AAA Runtime 自身的 Agent 工具 (应用管理)
  agentFunctions: [
    {
      type: 'function',
      function: {
        name: 'aaa_app_create',
        description: '创建一个新的 AAA 应用 (动态 CRUD 应用)',
        parameters: {
          type: 'object',
          properties: {
            app_id: { type: 'string', description: '应用 ID, 小写字母+下划线' },
            name: { type: 'string', description: '应用显示名' },
            schema: { type: 'object', description: '数据结构定义' },
            layout: { type: 'object', description: 'UI 布局定义' },
            capability: { type: 'object', description: '能力声明' },
          },
          required: ['app_id', 'name', 'schema'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'aaa_app_list',
        description: '列出所有已创建的 AAA 应用',
        parameters: { type: 'object', properties: {} },
      },
    },
    {
      type: 'function',
      function: {
        name: 'aaa_app_delete',
        description: '删除一个 AAA 应用及其全部数据',
        parameters: {
          type: 'object',
          properties: { app_id: { type: 'string' } },
          required: ['app_id'],
        },
      },
    },
  ],

  // 应用级工具的 handler (调用 window.electron.aaa.*)
  agentHandlers: {
    aaa_app_create: async (args) => {
      const app = await window.electron.aaa.createApp(args);
      return `已创建应用「${app.name}」, ID: ${app.id}。可在「AI 应用」管理界面中查看。`;
    },
    aaa_app_list: async () => {
      const apps = await window.electron.aaa.listApps();
      if (apps.length === 0) return '当前没有任何 AAA 应用';
      return apps.map(a => `- [${a.id}] ${a.name} (${a.version})`).join('\n');
    },
    aaa_app_delete: async (args) => {
      await window.electron.aaa.deleteApp(args.app_id);
      return `已删除应用: ${args.app_id}`;
    },
  },

  onEnable: async () => {
    // AAA Runtime 自身静态注册到 App.vue 的 extensionComponentMap (与 memo 等工具一样)
    // 基于 AAA Runtime 构建的应用不注入侧边栏, 在管理界面内部切换
    // 这里只需初始化管理界面状态 (加载已存在的应用列表供 AppGallery 展示)
    const apps = await window.electron.aaa.listApps();
    // apps 将由 RuntimeShell 的 AppGallery 渲染, 无需注册到 ToolboxStore
  },

  onDisable: async () => {
    // 仅停止 AAA Runtime 服务, 保留已创建应用的数据
  },
};
```

### 8.2 在 register.ts 中注册

```typescript
// src/toolbox/register.ts 追加
import { aaaRuntimeTool } from '../tools/aaa-runtime';

export function registerAllTools() {
  const store = useToolboxStore();
  store.registerTools([
    // ... 现有工具
    aaaRuntimeTool,
  ]);
}
```

### 8.3 后端 Agent 工具注册

AAA 应用自动生成的 CRUD 工具（`book_create` 等）在后端 `AppRegistry.register` 时通过 `AgentToolGenerator` 生成，注册到 `DynamicAgentToolRegistry.registerExtensionTool`。应用级工具（`aaa_app_create` 等）在 `electron/aaa-runtime/index.ts` 中静态定义并注册。

---

## 九、运行时视图渲染

### 9.1 RuntimeShell 组件

```vue
<!-- src/tools/aaa-runtime/RuntimeShell.vue -->
<template>
  <div class="aaa-runtime-shell">
    <!-- 当前选中的 AAA 应用 (内部状态切换, 不涉及侧边栏) -->
    <RuntimeView v-if="currentApp" :app="currentApp" />
    <!-- 应用列表 (默认视图, 用户从侧边栏进入 'AI 应用' 时看到) -->
    <AppGallery v-else @select="selectApp" />
  </div>
</template>
```

### 9.2 RuntimeView 组件

```vue
<!-- src/aaa-runtime/RuntimeView.vue -->
<template>
  <div class="aaa-runtime-view">
    <!-- 视图切换 Tabs (列表/详情/画廊/统计) -->
    <ViewTabs :views="app.layout.views" v-model="currentViewId" />

    <!-- 动态渲染当前视图的 Widget 组合 -->
    <div class="view-content">
      <component
        v-for="widgetConfig in currentView.widgets"
        :key="widgetConfig.type"
        :is="resolveViewWidget(widgetConfig.type)"
        :app="app"
        :options="widgetConfig.options"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { widgetRegistry } from './widget-registry';

const props = defineProps<{ app: AAAApp }>();
const currentViewId = ref(props.app.layout.views[0]?.id);

const currentView = computed(() =>
  props.app.layout.views.find(v => v.id === currentViewId.value)
);

function resolveViewWidget(type: ViewWidgetType) {
  return widgetRegistry.getViewWidget(type);
}
</script>
```

### 9.3 字段 Widget 自动选择

在 `Form` Widget 内部，根据 schema 字段类型自动选择对应 Widget：

```vue
<!-- src/widgets/views/Form.vue -->
<template>
  <div class="aaa-form">
    <div v-for="field in schema.fields" :key="field.id" class="form-field">
      <label>{{ field.label }}</label>
      <component
        :is="widgetRegistry.getFieldWidget(field.type)"
        :modelValue="formData[field.id]"
        @update:modelValue="updateField(field.id, $event)"
        :field="field"
        :disabled="readonly"
      />
    </div>
  </div>
</template>
```

---

## 十、Agent 工作流程（端到端）

### 10.1 创建应用流程

```
用户在聊天窗口: "帮我创建一个图书管理应用, 包含书名/作者/状态/封面"

Agent (主进程 LLM):
  1. 分析需求, 生成 schema/layout/capability 配置
  2. 调用 aaa_app_create 工具 (带 x-hitl 确认)
     ↓
  HITL 弹窗: "允许 Agent 创建应用「Book Manager」吗?"
     ↓ 用户确认
  AAA Runtime Service:
     - 校验 schema
     - 写入 aaa_apps 表
     - 建表 aaa_data_book
     - 生成 book_create/update/delete/query/get 工具
     - 注册到 DynamicAgentToolRegistry
     - 推送 aaa:app-registered 事件
     ↓
  渲染进程:
     - AAA Runtime 管理界面收到 aaa:app-registered 事件
     - 应用列表新增 "Book Manager" 卡片
     - 用户进入「AI 应用」即可看到并点击使用

Agent 回复: "已创建图书管理应用, 你可以在「AI 应用」中找到它。要我现在添加几本示例图书吗?"
```

### 10.2 操作数据流程

```
用户: "添加一本《三体》, 刘慈欣写的, 状态阅读中"

Agent:
  - 调用 book_create 工具
    参数: { title: "三体", author: "刘慈欣", status: "阅读中" }
  - HITL 弹窗: "允许 Agent 在「Book Manager」中创建此记录吗?"
  - 用户确认 → 写入 aaa_data_book 表
  - Agent 回复: "已添加, 当前书架共 1 本"
```

### 10.3 查询数据流程（无 HITL）

```
用户: "我现在阅读中的书有哪些?"

Agent:
  - 调用 book_query 工具
    参数: { where: { status: "阅读中" } }
  - 无需 HITL, 直接查询
  - 返回结果列表
  - Agent 回复: "你正在阅读:《三体》《..."
```

---

## 十一、与现有 capability-center 的协同

[capability-center](file:///d:/project/kikoai_plus/src/tools/capability-center/) 是现有的"外部 HTTP 能力"注册中心，与 AAA Runtime 是互补关系：

| 维度 | capability-center | AAA Runtime |
|---|---|---|
| 关注点 | 调用外部 API（HTTP 执行器） | 管理本地数据（CRUD 应用） |
| 数据存储 | 无（仅转发请求） | SQLite 持久化 |
| 配置格式 | CapabilityManifest | Schema + Layout + Capability |
| 执行器 | HttpExecutor | StorageAdapter |

**协同点**：AAA Runtime 的 `custom` capability 类型可绑定 capability-center 中已注册的能力。例如一个"客户管理"应用绑定一个"发邮件"capability，在 Toolbar 中显示"给此客户发邮件"按钮，点击后调用 capability-center 的 HTTP 执行器。

---

## 十二、安全设计

### 12.1 SQL 注入防护

- `appId` 严格正则校验 `^[a-z0-9_]+$`
- 字段名在 SchemaEngine 中校验为合法 SQLite 标识符（`^[a-zA-Z_][a-zA-Z0-9_]*$`）
- 所有数据值使用参数化查询（`?` 占位符）
- 动态建表的 DDL 由 SchemaEngine 统一生成，不接受外部拼接

### 12.2 跨应用隔离

- Storage Engine 的所有方法以 `appId` 为参数，内部只操作 `aaa_data_<appId>` 表
- Agent 生成的工具命名空间 `<appId>_xxx` 与其他应用隔离
- 应用注销时 `DROP TABLE aaa_data_<appId>` + 删除 Agent 工具注册

### 12.3 Agent 操作安全

- 所有写操作（create/update/delete）默认开启 `x-hitl` 人工确认
- 应用级操作（aaa_app_create/aaa_app_delete）强制 HITL
- 查询操作（query/get）无需 HITL，保证 Agent 自由探索
- HITL 超时 5 分钟自动拒绝（复用现有心跳模块的 HITL 机制）

### 12.4 资源限制

- 单个 AAA 应用字段数上限 50（防止 Agent 生成超复杂 schema）
- 单表数据量软上限 10 万行（超过后提示用户归档）
- 应用总数上限 100（防止 Agent 失控创建过多应用）

---

## 十三、实施路线图

### Phase 0: 无前置改造

**说明**：基于本方案的结构定位（AAA Runtime 是 Toolbox 下级模块，基于它构建的应用不注入侧边栏），**无需改造 [App.vue](file:///d:/project/kikoai_plus/src/App.vue)**。AAA Runtime 与 memo/heartbeat 一样静态注册到 `extensionComponentMap`，应用切换在管理界面内部完成。可直接进入 Phase 1。

### Phase 1: 核心引擎（v1 MVP）

**目标**：跑通"Agent 创建应用 → 用户使用"的最小闭环

1. 新建 `src/aaa-runtime/schema/` — SchemaEngine + 类型定义
2. 新建 `src/widgets/fields/` — 实现 5 个核心字段 Widget（TextInput/NumberInput/Select/Switch/DatePicker）
3. 新建 `src/widgets/views/` — 实现 3 个视图 Widget（SearchBar/Table/Form）
4. 新建 `electron/aaa-runtime/storage/` — SQLiteAdapter
5. 新建 `electron/aaa-runtime/app-registry.ts` — AppRegistry
6. 新建 `electron/aaa-runtime/agent-tool-generator.ts` — AgentToolGenerator
7. 新建 `electron/aaa-runtime/index.ts` — initAAARuntime + IPC handlers
8. 在 [db.ts](file:///d:/project/kikoai_plus/electron/db.ts) 追加 `aaa_apps` 表
9. 在 [preload.ts](file:///d:/project/kikoai_plus/electron/preload.ts) 追加 `window.electron.aaa` 命名空间
10. 新建 `src/tools/aaa-runtime/index.ts` — ToolDefinition
11. 新建 `src/aaa-runtime/RuntimeView.vue` + `RuntimeShell.vue`
12. 在 [register.ts](file:///d:/project/kikoai_plus/src/toolbox/register.ts) 注册 `aaaRuntimeTool`

**验收**：Agent 通过 `aaa_app_create` 创建一个 Book 应用，用户进入「AI 应用」管理界面可看到应用卡片，点击进入后可看到列表/表单，可手动增删改查，Agent 也可通过 `book_create` 等工具操作（带 HITL 确认）

### Phase 2: Widget 扩充

**目标**：补齐上游方案承诺的 Widget 清单

1. 实现剩余字段 Widget：Textarea/MultiSelect/DateTimePicker/ImageUploader/FileUploader/TagInput/RelationSelect/JsonEditor
2. 实现视图 Widget：Pagination/Toolbar/Gallery/Kanban/Statistics/Chart/Timeline/Calendar
3. 完善 Widget 的暗黑模式适配（复用 CSS 变量）

**验收**：Agent 创建的应用可使用全部 Widget 类型，Kanban/Gallery 等视图正常工作

### Phase 3: 高级能力

**目标**：兑现上游方案的 AI 能力承诺

1. 实现 `ai_summary` 能力 — AI 总结单条记录
2. 实现 `ai_batch_tag` 能力 — AI 批量为记录打标签
3. 实现 `ai_auto_fill` 能力 — AI 自动填写缺失字段
4. 实现 `ai_qa` 能力 — 基于应用数据的问答
5. 实现 `import_csv` / `export_csv` 能力
6. 实现应用导出/导入（目录形式）

**验收**：用户在 Toolbar 点击"AI 总结"按钮可获取当前记录的 AI 总结；CSV 导入导出正常

### Phase 4: 体验优化

1. 应用管理界面（在 ToolboxManager 中新增"AI 应用"分区，展示已创建应用列表，支持删除/导出）
2. 布局编辑器（用户可视化调整 View 的 Widget 组合）
3. 应用模板库（预置几个常见应用模板：图书/客户/Todo/资产）
4. 多视图支持完善（同一应用切换列表/详情/画廊/看板视图）
5. 性能优化（大数据量分页、虚拟滚动）

---

## 十四、设计决策记录

| 决策 | 选择 | 理由 |
|---|---|---|
| AAA Runtime 是独立系统还是 Toolbox 模块？ | **Toolbox 下级模块**，与 memo 同级 | 复用 Toolbox 注册/启停/Agent 工具机制。AAA Runtime 自身有侧边栏入口；基于它构建的应用不进侧边栏，在管理界面内部切换 |
| 现有 11 个工具是否迁移到 AAA Runtime？ | **不迁移** | 已稳定运行，迁移成本高收益低；AAA Runtime 只服务新应用 |
| 应用配置存文件还是 DB？ | **DB 为主 + 文件导出** | Agent 写 DB 更直接，文件导出用于分享 |
| 应用数据存 JSON 还是 SQLite？ | **SQLite 动态建表** | 复用现有基础设施，支持复杂查询，性能优于 JSON |
| 是否生成 Vue 文件？ | **不生成** | 兑现上游承诺，通过 Widget 组合实现 UI |
| Storage 抽象层是否引入 JSON/DuckDB？ | **v1 只 SQLite，接口预留** | 避免过度设计，现有项目全在 SQLite |
| Agent 工具双定义怎么处理？ | **AAA 应用工具只在后端生成** | 避免双定义，符合"Agent 在主进程执行"架构 |
| 写操作是否强制 HITL？ | **是** | 兑现"AI 与人工共同操作"承诺，防止 Agent 误操作 |
| 应用级操作（创建/删除应用）是否 HITL？ | **强制** | 影响范围大，必须人工确认 |
| Query Engine 是否独立？ | **合并进 Storage Engine** | SQLite 已提供全部查询能力，再抽象冗余 |
| Widget 库归属 AAA Runtime 还是全项目？ | **全项目 `src/widgets/`** | 未来现有工具可渐进迁移，提升一致性 |

---

## 十五、风险与权衡

### 15.1 已识别风险

| 风险 | 等级 | 缓解措施 |
|---|---|---|
| Agent 生成的 schema 不合理导致建表失败 | 中 | SchemaEngine 严格校验，建表失败时返回明确错误给 Agent 重试 |
| Agent 失控创建过多应用 | 中 | 应用总数上限 100 + aaa_app_create 强制 HITL |
| 动态建表后 schema 变更（加字段）复杂 | 中 | v1 不支持 schema 变更，v2 通过 `ALTER TABLE ADD COLUMN` 实现 |
| Widget 数量多导致首屏体积膨胀 | 低 | 字段 Widget 用 `defineAsyncComponent` 按需加载 |
| AAA 应用数据表与现有表命名冲突 | 低 | 统一前缀 `aaa_data_`，与现有表无交集 |
| Relation 类型字段关联查询性能 | 低 | v1 用简单 JOIN，数据量大时优化为延迟加载 |

### 15.2 有意权衡

1. **v1 不支持 schema 变更**：上游方案未明确要求，且变更是复杂特性（需处理数据迁移）。v1 可通过删除重建应用解决。
2. **v1 不支持 JSON/DuckDB 存储**：上游方案承诺可替换存储，但当前项目无此需求。接口已预留，未来按需实现。
3. **v1 不实现独立 Query Engine**：上游方案单列此模块，但 SQLite 原生能力已足够，合并进 Storage Engine 减少层级。
4. **现有工具不迁移**：迁移收益主要是一致性，但风险高于收益。AAA Runtime 与现有工具并行，互不影响。

---

## 十六、与上游方案的对照检查表

| 上游方案要求 | 本方案落地方式 | 状态 |
|---|---|---|
| AI 自动生成应用 | Agent 调用 `aaa_app_create` 工具生成配置 | ✅ |
| 极轻量级 | 复用现有 Toolbox 基础设施，新增代码集中在引擎层 | ✅ |
| 无代码生成 | 通过 Widget 组合渲染 UI，不生成 Vue 文件 | ✅ |
| 本地数据存储 | SQLite，每应用一张表 | ✅ |
| AI 与人工共同操作 | 写操作强制 `x-hitl` 人工确认 | ✅ |
| Runtime 长期可扩展 | Widget/Schema/Capability 均支持运行时注册 | ✅ |
| Widget 可持续扩充 | WidgetRegistry 开放注册，目录式组织 | ✅ |
| Storage 可自由替换 | StorageAdapter 接口预留，v1 实现 SQLite | ⚠️ 接口预留，v1 仅 SQLite |
| Schema Engine | 完整实现，含校验/默认值/类型转换 | ✅ |
| Widget Engine | 完整实现，含字段级 + 视图级 Widget | ✅ |
| Storage Engine | 完整实现，含 CRUD + 查询 + 分页 | ✅ |
| Action Engine | 通过 AgentToolGenerator 自动生成 CRUD 工具 | ✅ |
| Query Engine | 合并进 Storage Engine | ⚠️ 不独立，功能完整 |
| AI Engine | 实现 summary/batch_tag/auto_fill/qa | ✅ (Phase 3) |
| View 系统 | 一个应用多视图（列表/详情/画廊/看板/统计） | ✅ |
| 应用注册中心 | AppRegistry + aaa_apps 表 | ✅ |
| 复制目录新增应用 | 支持文件导入导出 | ✅ (Phase 3) |
| 不推荐 CSV | SQLite 为主，CSV 仅作为导入导出格式 | ✅ |

---

## 十七、总结

本方案的核心价值不在于"重新发明"一个 Runtime，而在于**在现有 Toolbox 架构上以最小侵入的方式落地 AAA Runtime 的愿景**：

- **AAA Runtime 是 Toolbox 的下级模块**（与 memo/todolist/heartbeat 同级），复用全部现有基础设施（注册/启停/Agent 工具/HITL/Premium 控制）。侧边栏只出现一个「AI 应用」入口，基于 AAA Runtime 构建的应用在管理界面内部切换
- **无需改造 App.vue**，AAA Runtime 与现有工具一样静态注册到 `extensionComponentMap`；现有代码仅 [db.ts](file:///d:/project/kikoai_plus/electron/db.ts)/[preload.ts](file:///d:/project/kikoai_plus/electron/preload.ts)/[main.ts](file:///d:/project/kikoai_plus/electron/main.ts) 各追加几行
- **所有引擎（Schema/Widget/Storage/AgentToolGen）都是新建**，不污染现有工具
- **现有 11 个工具不受影响**，与 AAA Runtime 并行运行
- **安全优先**：写操作强制 HITL，SQL 参数化，appId 严格校验，应用间数据隔离

最终达成的效果：

> **用户负责表达意图 → Agent 生成声明式配置（schema/layout/capability）→ AAA Runtime 解释配置并运行应用 → 数据统一由 Storage Engine 管理 → AI 通过自动生成的 CRUD 工具参与所有应用的操作（带人工确认）**

这与上游方案的愿景完全一致，且每一步都有现有架构资产作为支撑，工程风险可控。
