/**
 * 能力注册中心 - 类型定义
 *
 * 定义能力注册中心的核心数据模型，包括：
 * - CapabilityManifest: 能力清单（描述能力的元数据、执行方式、输入输出Schema等）
 * - HttpExecutorConfig: HTTP 执行器配置
 * - ExecutorConfig: 执行器配置联合类型（可扩展）
 * - CapabilityRecord: 数据库存储记录
 * - DiscoverResult: 能力发现返回结果
 * - ExecuteResult: 能力执行返回结果
 */

/** HTTP 执行器配置 */
export interface HttpExecutorConfig {
  /** 执行器类型标识 */
  type: 'http';
  /** 请求 URL，支持 {{变量名}} 模板插值 */
  url: string;
  /** HTTP 方法 */
  method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
  /** 请求头 */
  headers?: Record<string, string>;
  /** URL 查询参数，支持 {{变量名}} 模板插值 */
  queryParams?: Record<string, string>;
  /** 请求体（JSON 字符串），支持 {{变量名}} 模板插值 */
  body?: string | null;
  /** 认证配置 */
  auth?: {
    type: 'bearer' | 'basic' | 'api_key';
    /** bearer: token 值；basic: base64(user:pass)；api_key: key 值 */
    token?: string;
    /** api_key 模式下的 header 名称，默认 X-API-Key */
    headerName?: string;
    /** basic 认证用户名 */
    username?: string;
    /** basic 认证密码 */
    password?: string;
  } | null;
  /** 请求超时时间（毫秒），默认 10000 */
  timeout?: number;
  /** 重试次数，默认 0 */
  retries?: number;
}

/** 执行器配置联合类型，当前仅支持 HTTP，后续可扩展 */
export type ExecutorConfig = HttpExecutorConfig;

/** 能力分类枚举 */
export type CapabilityCategory = 'information' | 'content' | 'system' | 'external';

/** 能力来源 */
export type CapabilitySource = 'user' | 'import' | 'builtin';

/** 能力清单 - 描述一个外部能力的完整元数据 */
export interface CapabilityManifest {
  /** 能力唯一标识，如 "weather"、"translate" */
  id: string;
  /** 版本号，语义化版本 */
  version: string;
  /** 能力名称（中文） */
  name: string;
  /** 能力描述（中文） */
  description: string;
  /** 能力分类 */
  category: CapabilityCategory;
  /** 标签列表，用于搜索匹配 */
  tags: string[];
  /**
   * 关键词/同义词列表（可选）
   *
   * 用于增强 discover 命中率，建议填写：
   * - 同义词（如 "天气" → ["weather", "气温", "温度"]）
   * - 近义词（如 "翻译" → ["translate", "转换", "互译"]）
   * - 用户常用查询词（如 "查天气" → ["今天天气", "明天会下雨吗"]）
   *
   * 匹配权重高于 tags，与 name 同级。
   */
  keywords?: string[];
  /** 是否启用 */
  enabled: boolean;
  /** 是否为高级功能（需要 Premium） */
  isPremium: boolean;
  /** 权限需求列表，如 ["network", "filesystem"] */
  permissions: string[];
  /** 执行器配置 */
  executor: ExecutorConfig;
  /** Agent 使用说明：描述 Agent 在什么场景下应使用此能力 */
  agentUsage: string;
  /** 输入参数 JSON Schema */
  inputSchema: {
    type: 'object';
    properties: Record<string, any>;
    required?: string[];
  };
  /** 输出结果 JSON Schema */
  outputSchema?: {
    type: 'object';
    properties: Record<string, any>;
  };
  /** 使用示例 */
  examples?: Array<{
    /** 用户可能说的话 */
    user: string;
    /** 对应的输入参数 */
    args: Record<string, any>;
  }>;
  /** 能力来源：用户创建 / 导入 / 内置 */
  source?: CapabilitySource;
}

/** 数据库存储记录 - capabilities 表的行结构 */
export interface CapabilityRecord {
  id: string;
  version: string;
  name: string;
  description: string;
  category: string;
  tags: string;           // JSON 数组字符串
  keywords: string;       // JSON 数组字符串（同义词/近义词，可为 '[]'）
  enabled: number;        // 0 或 1
  is_premium: number;     // 0 或 1
  permissions: string;    // JSON 数组字符串
  executor: string;       // JSON 对象字符串
  agent_usage: string;
  input_schema: string;   // JSON 对象字符串
  output_schema: string;  // JSON 对象字符串，可为空
  examples: string;       // JSON 数组字符串，可为空
  source: string;          // 'user' | 'import' | 'builtin'
  created_at: string;
  updated_at: string;
}

/** 能力认证配置状态 */
export interface CapabilityAuthStatus {
  /** 是否需要认证（auth 配置存在且 type 非 null） */
  required: boolean;
  /** 认证类型 */
  type?: 'bearer' | 'basic' | 'api_key';
  /** 是否已配置真实值（非占位符） */
  configured: boolean;
  /** 未配置的字段列表（如 ['token', 'password']） */
  missingFields?: string[];
}

/** 能力配置完整度的严重级别 */
export type CapabilityReadinessLevel = 'ok' | 'warning' | 'error';

/** 能力配置完整度报告 */
export interface CapabilityReadiness {
  /** 是否可直接执行（level !== 'error'） */
  readyToExecute: boolean;
  /** 配置问题清单（人可读） */
  issues: string[];
  /** 严重级别：ok=可执行 / warning=有提示但不阻塞 / error=不可执行 */
  level: CapabilityReadinessLevel;
}

/** discover 返回的单个能力信息（扩展后含配置状态） */
export interface DiscoveredCapability {
  id: string;
  name: string;
  description: string;
  category: CapabilityCategory;
  agentUsage: string;
  inputSchema: CapabilityManifest['inputSchema'];
  examples?: CapabilityManifest['examples'];
  /** ★ 新增：认证配置状态 */
  authStatus: CapabilityAuthStatus;
  /** ★ 新增：整体配置完整度 */
  readiness: CapabilityReadiness;
}

/** 能力发现返回结果 */
export interface DiscoverResult {
  /** 是否找到匹配的能力 */
  found: boolean;
  /** 匹配的能力列表（按匹配度降序，最多返回 5 个） */
  capabilities?: DiscoveredCapability[];
  /** 未找到时的提示信息 */
  message?: string;
}

/** 能力执行返回结果 */
export interface ExecuteResult {
  /** 执行是否成功 */
  success: boolean;
  /** 执行结果数据（success=true 时有值） */
  data?: any;
  /** 错误信息（success=false 时有值） */
  error?: string;
}
