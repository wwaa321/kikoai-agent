/**
 * Human-in-the-Loop (HITL) 类型定义
 *
 * 用于 Agent Loop 执行过程中暂停等待用户确认、输入或选择。
 * 主进程通过 agent-status IPC 通道发送 HITLRequest，
 * 渲染进程通过 hitl-respond IPC 通道返回 HITLResponse。
 */

/** HITL 交互类型 */
export enum HITLType {
  /** 确认/拒绝（如删除笔记前确认） */
  CONFIRM = 'confirm',
  /** 收集文本输入（如笔记标题、文件名） */
  INPUT = 'input',
  /** 选项选择（如选择处理方式） */
  SELECT = 'select',
}

/** HITL 请求（主进程 → 渲染进程） */
export interface HITLRequest {
  /** 唯一标识，用于匹配响应 */
  id: string;
  /** 交互类型 */
  type: HITLType;
  /** 提示标题 */
  title: string;
  /** 提示内容/描述 */
  message: string;
  /** SELECT 类型的选项列表 */
  options?: string[];
  /** INPUT 类型的占位文本 */
  placeholder?: string;
  /** INPUT 类型的默认值 */
  defaultInput?: string;
  /** 超时时间(ms)，超时视为拒绝，默认 300000 (5分钟) */
  timeout?: number;
  /** 结构化详情块（可选）：携带保留行结构的内容块，前端按 markdown 分块渲染 */
  details?: HITLDetailBlock[];
}

/**
 * HITL 结构化详情块（方案②：解决确认弹窗中 markdown 无法渲染的问题）
 *
 * 背景：模板占位符 {param:N} 会折叠空白并按字符截断，笔记内容到达前端时
 * 换行/缩进已被抹平，前端即使做 markdown 渲染也拿不到完整行结构。
 * details 将原文/新文作为独立内容块携带，按行截断保留结构，前端分块渲染。
 */
export interface HITLDetailBlock {
  /** 块标题（如「原文（替换前）」） */
  label: string;
  /** 块内容：保留原始换行与缩进（markdown 结构依赖行结构），主进程已按行截断 */
  content: string;
  /** 语义色调：removed 红调（原内容）/ added 绿调（新内容）/ neutral 中性（默认） */
  tone?: 'removed' | 'added' | 'neutral';
}

/** 工具定义 x-hitl 中的详情块声明（构建时由主进程解析为 HITLDetailBlock） */
export interface HITLDetailDeclaration {
  /** 块标题（支持 {param} 占位符） */
  label: string;
  /** 工具参数名：构建时从工具 args 中取该参数值作为块内容 */
  param: string;
  /** 语义色调（同 HITLDetailBlock.tone） */
  tone?: 'removed' | 'added' | 'neutral';
}

/** HITL 响应（渲染进程 → 主进程） */
export interface HITLResponse {
  /** 对应 HITLRequest.id */
  id: string;
  /** 是否确认/批准 */
  approved: boolean;
  /** INPUT 类型的输入值 / SELECT 类型的选中项 */
  value?: string;
}

/** 工具定义中的 x-hitl 声明（声明式 HITL） */
export interface HITLDeclaration {
  /** HITL 类型，'dynamic' 表示从工具参数中动态获取实际类型 */
  type: HITLType | 'dynamic';
  /** 提示消息模板，支持 {paramName} 占位符 */
  message: string;
  /** SELECT 类型的选项列表（支持模板占位符） */
  options?: string[];
  /** INPUT 类型的占位文本 */
  placeholder?: string;
  /** 自定义超时(ms) */
  timeout?: number;
  /** 结构化详情块声明（可选）：构建时由主进程从工具 args 解析为 HITLRequest.details */
  details?: HITLDetailDeclaration[];
}

/** HITL 默认超时时间：5 分钟 */
export const HITL_DEFAULT_TIMEOUT = 5 * 60 * 1000;
