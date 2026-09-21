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
}

/** HITL 默认超时时间：5 分钟 */
export const HITL_DEFAULT_TIMEOUT = 5 * 60 * 1000;
