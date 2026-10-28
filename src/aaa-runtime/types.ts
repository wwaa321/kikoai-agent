/**
 * AAA Runtime 前端类型定义
 *
 * 渲染进程侧使用的类型。与 electron/aaa-runtime/types.ts 结构保持一致，
 * 但独立声明（Electron 主进程/渲染进程 TypeScript 编译上下文分离）。
 * 通过 IPC 传递的 JSON 数据会自动匹配结构化类型。
 */

// ───────────────────────────── Schema ─────────────────────────────

export type FieldType =
  | 'string'
  | 'text'
  | 'number'
  | 'boolean'
  | 'enum'
  | 'multi-enum'
  | 'date'
  | 'datetime'
  | 'image'
  | 'file'
  | 'tag'
  | 'relation'
  | 'json';

export interface FieldValidation {
  min?: number;
  max?: number;
  pattern?: string;
}

export interface FieldDef {
  id: string;
  type: FieldType;
  label: string;
  description?: string;
  required?: boolean;
  default?: any;
  options?: (string | { value: string; label: string })[];
  multiple?: boolean;
  relationAppId?: string;
  validation?: FieldValidation;
  showInList?: boolean;
  searchable?: boolean;
}

export interface SchemaDef {
  name: string;
  icon?: string;
  fields: FieldDef[];
}

// ───────────────────────────── Layout ─────────────────────────────

export type ViewType = 'list' | 'gallery' | 'kanban' | 'statistics' | 'chart' | 'timeline';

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

export interface ViewWidgetConfig {
  type: ViewWidgetType;
  options?: Record<string, any>;
}

export interface StatisticsConfig {
  fieldId: string;
  aggregator: 'count' | 'sum' | 'avg' | 'min' | 'max';
  label?: string;
  /** 分组字段 ID（可选）：按该字段值分组后分别聚合，如 groupBy='gender' 输出"男: 60 / 女: 40" */
  groupBy?: string;
}

/**
 * 图表视图配置（声明式字段映射，推荐）
 *
 * 与 src/shared/charts/types.ts 的 ChartData 对齐，
 * Chart.vue 负责将 rows + chartConfig 转换为 ChartData 传给 BaseChart。
 *
 * 与旧字段 chartType/groupField/statistics 的关系：
 * - chartConfig 优先级高于旧字段
 * - 旧字段保留用于向后兼容，新应用推荐使用 chartConfig
 * - 旧字段模式：分组聚合（groupField + statistics → 每组一个聚合值）
 * - chartConfig 模式：字段映射（xField + yFields → 每行一个数据点）
 */
export interface ChartViewConfig {
  /** 图表类型 */
  type: 'bar' | 'line' | 'area' | 'pie' | 'scatter' | 'radar';
  /** X 轴字段 ID（bar/line/area/scatter 必填；pie 时为扇区名来源） */
  xField?: string;
  /** Y 轴字段 ID 数组（多系列对比，bar/line/area 必填；pie 取首个） */
  yFields?: string[];
  /**
   * 系列分组字段 ID（可选）
   * 按该字段值拆分多系列：每个唯一值一个系列
   * 例如 seriesField='gender' → 男/女两个系列
   * 与 yFields 互斥：yFields 是多字段多系列，seriesField 是单字段按值拆分
   */
  seriesField?: string;
  /** 雷达图维度字段 ID 数组（radar 必填，每个字段一个维度） */
  indicators?: string[];
  /** X 轴名称（可选，默认取 xField 的 field label） */
  xLabel?: string;
  /** Y 轴名称（可选，默认取 yFields 的 field label） */
  yLabel?: string;
  /** 横向柱状图（仅 bar 有效） */
  horizontal?: boolean;
  /** 堆叠模式（仅 bar/line/area 有效） */
  stacked?: boolean;
  /** 是否显示图例（默认 true） */
  legend?: boolean;
}

/** 工具栏按钮配置（声明式） */
export interface ToolbarActionConfig {
  /** 唯一键，用于事件路由（如 'create' / 'refresh'） */
  id: string;
  /** 按钮文本 */
  label: string;
  /** 按钮类型（影响样式） */
  variant?: 'default' | 'primary' | 'danger';
  /** 图标（emoji 或字符） */
  icon?: string;
}

/** 工具栏配置 */
export interface ToolbarConfig {
  /** 声明式按钮列表，RuntimeView 通过 @action 事件按 id 路由 */
  actions: ToolbarActionConfig[];
}

export interface ViewDef {
  id: string;
  name: string;
  type: ViewType;
  widgets: ViewWidgetConfig[];
  listFields?: string[];
  kanbanColumnField?: string;
  statistics?: StatisticsConfig[];
  /** 画廊视图: 封面字段 ID（默认取首个 image 字段） */
  coverField?: string;
  /** 画廊视图: 标题字段 ID（默认取首个 string 字段） */
  titleField?: string;
  /** 画廊视图: 副标题字段 ID */
  subtitleField?: string;
  /** 图表视图: 图表类型（'bar' 柱状图 | 'pie' 饼图），默认 'bar'（旧字段，推荐用 chartConfig） */
  chartType?: 'bar' | 'pie';
  /** 图表视图: 分组字段 ID（按该字段值分组统计，通常为 enum 字段）（旧字段，推荐用 chartConfig） */
  groupField?: string;
  /**
   * 图表视图: 图表配置（推荐，优先级高于 chartType/groupField/statistics）
   *
   * 声明式字段映射，支持 bar/line/area/pie/scatter/radar 六种图表。
   * 未配置时回退到旧字段 chartType + groupField + statistics 模式。
   */
  chartConfig?: ChartViewConfig;
  /** 时间线视图: 时间字段 ID（date 或 datetime 类型） */
  timeField?: string;
  /** 时间线视图: 描述字段 ID（可选，显示在标题下方） */
  descField?: string;
  /** 视图级数据过滤条件（可选）：{ fieldName: value } 等值过滤，如 { "status": "已完成" } */
  filter?: Record<string, any>;
  /** 视图级工具栏配置（按钮由 Layout 驱动，未配置时使用默认按钮） */
  toolbar?: ToolbarConfig;
}

export interface LayoutDef {
  views: ViewDef[];
}

// ─────────────────────────── Capability ───────────────────────────

export type CapabilityType =
  | 'crud'
  | 'search'
  | 'statistics'
  | 'import_csv'
  | 'export_csv'
  | 'ai_action'       // AI Action（基于应用定义的 prompt 模板调用 LLM）
  | 'custom';         // 自定义能力（调用 capability-center 已注册能力）

/**
 * AI Action 定义 — 应用级的 LLM 能力模板
 *
 * 由 Agent 在应用创建后通过 aaa_ai_action_define 工具构造，
 * 运行时用户在行操作区点击按钮触发，后端按模板填充 prompt 调 LLM。
 */
export interface AIActionDef {
  /** 唯一 ID（^[a-zA-Z_][a-zA-Z0-9_]*$） */
  id: string;
  /** 按钮显示文本，如"写推荐语""生成摘要" */
  buttonLabel: string;
  /** System prompt 模板，支持 {{fieldName}} 占位符 */
  systemPrompt: string;
  /** User prompt 模板，支持 {{fieldName}} 占位符 */
  userPrompt: string;
  /**
   * 输出映射（可选）：key 为 LLM 响应的解析字段，value 为要回填的 app 字段 ID。
   * 当前实现：LLM 返回纯文本，若配置 outputMapping 且只有一个 key，
   * 则将整段文本回填到对应字段；未配置时仅展示结果不回填。
   */
  outputMapping?: Record<string, string>;
  /** LLM 温度参数（0-2），默认 0.7 */
  temperature?: number;
  /** LLM 最大输出 token 数，默认 800 */
  maxTokens?: number;
}

export interface CustomCapabilityBinding {
  /** 绑定的 capability-center 能力 ID */
  capabilityId: string;
  /** Toolbar 按钮显示文本，如"发邮件""生成封面图" */
  buttonLabel: string;
  /**
   * 输入参数映射：key 为能力 inputSchema 的参数名，value 为取值来源。
   * - { field: "email" } 表示从当前记录的 email 字段取值
   * - { literal: "zh-CN" } 表示直接使用字面量
   */
  inputMapping: Record<string, { field: string } | { literal: string }>;
  /**
   * 输出映射（可选）：key 为能力返回 data 中的字段名，
   * value 为要回填到的 app 字段 ID。
   * 未配置时不回填，仅展示执行结果。
   */
  outputMapping?: Record<string, string>;
  /** @deprecated 已被 inputMapping 取代，保留仅为向后兼容旧数据 */
  bindingField?: string;
}

export interface CapabilityDef {
  capabilities: CapabilityType[];
  customCapabilities?: CustomCapabilityBinding[];
  /** AI Action 配置（当包含 'ai_action' 时） */
  aiActions?: AIActionDef[];
}

// ───────────────────────────── AAAApp ─────────────────────────────

export interface AAAApp {
  id: string;
  name: string;
  icon: string;
  version: string;
  schema: SchemaDef;
  layout: LayoutDef;
  capability: CapabilityDef;
  /** 该应用的 Agent CRUD 工具是否对 Agent 暴露（false = 已停用，前端不受影响） */
  agentToolsEnabled?: boolean;
  createdAt: string;
  updatedAt: string;
}

// ─────────────────────────── 查询类型 ─────────────────────────────

export interface QueryOptions {
  where?: Record<string, any>;
  like?: Record<string, string>;
  orderBy?: { field: string; direction: 'ASC' | 'DESC' };
  page?: number;
  pageSize?: number;
  fullText?: string;
}

export interface QueryResult {
  rows: Record<string, any>[];
  total: number;
}
