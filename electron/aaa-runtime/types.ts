/**
 * AAA Runtime 后端类型定义
 *
 * 主进程侧使用的全部类型：Schema/Layout/Capability/AAAApp/Storage。
 * 与 src/aaa-runtime/types.ts 结构保持一致（Electron 主进程/渲染进程分离，
 * 独立声明以避免跨编译上下文导入）。
 */

// ───────────────────────────── Schema ─────────────────────────────

/** 支持的字段类型 — 对应上游方案的 schema.json fields[].type */
export type FieldType =
  | 'string'        // 短文本 → TextInput
  | 'text'          // 长文本 → Textarea
  | 'number'        // 数值 → NumberInput
  | 'boolean'       // 布尔 → Switch
  | 'enum'          // 单选 → Select
  | 'multi-enum'    // 多选 → MultiSelect
  | 'date'          // 日期 → DatePicker
  | 'datetime'      // 日期时间 → DateTimePicker
  | 'image'         // 图片 → ImageUploader
  | 'file'          // 文件 → FileUploader
  | 'tag'           // 标签 → TagInput
  | 'relation'      // 关联 → RelationSelect（关联其他 AAA 应用）
  | 'json';         // JSON → JsonEditor（高级字段）

/** 字段校验规则 */
export interface FieldValidation {
  /** number: 最小值; string/text: 最小长度 */
  min?: number;
  /** number: 最大值; string/text: 最大长度 */
  max?: number;
  /** string/text: 正则校验 */
  pattern?: string;
}

/** 字段定义 — 对应 schema.json fields[] 的单个字段 */
export interface FieldDef {
  /** 字段标识，用作数据库列名（需匹配 ^[a-zA-Z_][a-zA-Z0-9_]*$） */
  id: string;
  type: FieldType;
  /** 显示名称 */
  label: string;
  /** 字段说明（供 Agent 理解字段用途） */
  description?: string;
  /** 是否必填 */
  required?: boolean;
  /** 默认值 */
  default?: any;
  /** enum/multi-enum 的选项列表 */
  options?: (string | { value: string; label: string })[];
  /** relation 类型: 是否多选 */
  multiple?: boolean;
  /** relation 类型: 关联的 AAA 应用 ID */
  relationAppId?: string;
  /** 校验规则 */
  validation?: FieldValidation;
  /** 是否在列表视图默认显示 */
  showInList?: boolean;
  /** 是否在列表视图默认可搜索 */
  searchable?: boolean;
}

/** Schema 定义 — 对应 schema.json */
export interface SchemaDef {
  /** 实体名称，如 "Book" */
  name: string;
  /** 实体图标（lucide name），可选 */
  icon?: string;
  fields: FieldDef[];
}

// ───────────────────────────── Layout ─────────────────────────────

/** 视图类型 */
export type ViewType = 'list' | 'gallery' | 'kanban' | 'statistics' | 'chart' | 'timeline';

/** 视图级 Widget 类型（非字段绑定，用于布局组合） */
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

/** 视图 Widget 配置项 */
export interface ViewWidgetConfig {
  type: ViewWidgetType;
  /** Widget 特定配置 */
  options?: Record<string, any>;
}

/** 统计配置 */
export interface StatisticsConfig {
  /** 统计字段 ID（aggregator 为 count 时可用任意字段，如 id） */
  fieldId: string;
  /** 聚合方式 */
  aggregator: 'count' | 'sum' | 'avg' | 'min' | 'max';
  /** 显示标签 */
  label?: string;
  /**
   * 分组字段 ID（可选）：按该字段值分组后分别聚合
   *
   * 例如 groupBy='gender' 时，输出"男: 60 / 女: 40"的分组卡片，
   * 而不是"总人数: 100"的全局单值。
   * 通常为 enum 字段，也可为 string 字段（按唯一值分组）。
   */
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

/** 视图定义 */
export interface ViewDef {
  /** 视图 ID，如 "list" / "gallery" */
  id: string;
  /** 显示名称，如 "列表" / "详情" */
  name: string;
  type: ViewType;
  /** 视图包含的 Widget 列表 */
  widgets: ViewWidgetConfig[];
  /** 列表视图: 默认显示哪些字段（field id 列表） */
  listFields?: string[];
  /** 看板视图: 用哪个 enum 字段作为列分组 */
  kanbanColumnField?: string;
  /** 统计视图: 配置 */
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
  /**
   * 视图级数据过滤条件（可选）
   *
   * 格式与 QueryOptions.where 一致：{ fieldName: value } 等值过滤。
   * RuntimeView 在查询该视图数据时注入到 QueryOptions.where。
   * 适用于统计/图表/看板等视图预过滤数据，如仅统计特定状态/类别的记录。
   *
   * 示例：{ "status": "已完成" } 表示只看 status 为"已完成"的记录
   */
  filter?: Record<string, any>;
  /** 视图级工具栏配置（按钮由 Layout 驱动，未配置时使用默认按钮） */
  toolbar?: ToolbarConfig;
}

/** Layout 定义 — 对应 layout.json */
export interface LayoutDef {
  views: ViewDef[];
}

// ─────────────────────────── Capability ───────────────────────────

/** 能力类型 */
export type CapabilityType =
  | 'crud'            // 基础增删改查（默认）
  | 'search'          // 全文搜索
  | 'statistics'      // 统计聚合
  | 'import_csv'      // CSV 导入
  | 'export_csv'      // CSV 导出
  | 'ai_action'       // AI Action（基于应用定义的 prompt 模板调用 LLM）
  | 'custom';         // 自定义能力（调用 capability-center 已注册能力）

/**
 * AI Action 定义 — 应用级的 LLM 能力模板
 *
 * 由 Agent 在应用创建后通过 aaa_ai_action_define 工具构造，
 * 运行时用户在行操作区点击按钮触发，后端按模板填充 prompt 调 LLM。
 *
 * 与 custom capability 的区别：
 * - custom capability：调用外部 HTTP 能力（capability-center 注册的能力）
 * - ai action：调用 LLM 生成文本，可回填到记录字段或仅展示
 */
export interface AIActionDef {
  /** 唯一 ID，如 'write_recommendation'（^[a-zA-Z_][a-zA-Z0-9_]*$） */
  id: string;
  /** 按钮显示文本，如"写推荐语""生成摘要" */
  buttonLabel: string;
  /**
   * System prompt 模板，支持 {{fieldName}} 占位符（运行时从记录字段取值替换）。
   * 例如："你是图书推荐助手，根据书名和简介生成 100 字推荐语。"
   */
  systemPrompt: string;
  /**
   * User prompt 模板，支持 {{fieldName}} 占位符。
   * 例如："书名：{{title}}\n简介：{{description}}\n请生成推荐语。"
   */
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

/** 自定义能力绑定配置 */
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

/** Capability 定义 — 对应 capability.json */
export interface CapabilityDef {
  capabilities: CapabilityType[];
  /** 自定义能力配置（当包含 'custom' 时） */
  customCapabilities?: CustomCapabilityBinding[];
  /** AI Action 配置（当包含 'ai_action' 时） */
  aiActions?: AIActionDef[];
}

// ───────────────────────────── AAAApp ─────────────────────────────

/** AAA 应用完整定义（注册中心缓存 + aaa_apps 表持久化） */
export interface AAAApp {
  /** 应用 ID，如 "book"（匹配 ^[a-z0-9_]+$） */
  id: string;
  /** 显示名，如 "Book Manager" */
  name: string;
  /** lucide 图标名 */
  icon: string;
  /** 版本号 */
  version: string;
  /** 数据结构 */
  schema: SchemaDef;
  /** UI 布局 */
  layout: LayoutDef;
  /** 能力声明 */
  capability: CapabilityDef;
  /**
   * 该应用的 Agent CRUD 工具是否对 Agent 暴露（应用级开关，与模块级开关 AND 叠加）
   *
   * - undefined / true：暴露（默认，旧数据视为启用）
   * - false：不暴露——6 个 CRUD 工具不对 Agent 可见（省 token），前端运行时不受影响
   */
  agentToolsEnabled?: boolean;
  createdAt: string;
  updatedAt: string;
}

/** 创建应用的输入参数（省略时间戳，由注册中心填充） */
export type AAAAppInput = Omit<AAAApp, 'createdAt' | 'updatedAt'>;

// ──────────────────────────── Storage ─────────────────────────────

/** 查询选项 */
export interface QueryOptions {
  /** 等值条件 { field: value } */
  where?: Record<string, any>;
  /** 模糊匹配 { field: keyword } */
  like?: Record<string, string>;
  /** 排序 */
  orderBy?: { field: string; direction: 'ASC' | 'DESC' };
  /** 页码，从 1 开始 */
  page?: number;
  /** 每页条数 */
  pageSize?: number;
  /** 全文搜索关键词 */
  fullText?: string;
}

/** 查询结果 */
export interface QueryResult {
  rows: Record<string, any>[];
  total: number;
}

/** 存储适配器接口（未来可扩展 JSON/DuckDB 适配器） */
export interface StorageAdapter {
  /** 初始化存储（建表） */
  initStorage(appId: string, schema: SchemaDef): Promise<void>;
  /** 创建记录 */
  create(appId: string, schema: SchemaDef, data: Record<string, any>, createdBy?: string): Promise<{ id: string; data: Record<string, any> }>;
  /** 更新记录 */
  update(appId: string, schema: SchemaDef, id: string, data: Record<string, any>): Promise<Record<string, any>>;
  /** 删除记录 */
  delete(appId: string, id: string): Promise<void>;
  /** 查询单条 */
  findById(appId: string, schema: SchemaDef, id: string): Promise<Record<string, any> | null>;
  /** 条件查询 */
  query(appId: string, schema: SchemaDef, options: QueryOptions): Promise<QueryResult>;
  /** 计数（带条件时需传入 schema 用于字段白名单校验） */
  count(appId: string, schema: SchemaDef, options?: QueryOptions): Promise<number>;
}
