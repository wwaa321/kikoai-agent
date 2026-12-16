export type ToolId = string;

export type ToolCategory = 'productivity' | 'reminder' | 'note' | 'social' | 'other';

export interface SidebarEntry {
  id: ToolId;
  icon: string;
  label: string;
  order: number;
  badge?: string | number;
  component?: string;
}

export interface ToolDefinition {
  id: ToolId;
  name: string;
  description: string;
  category: ToolCategory;
  version: string;
  isPremium: boolean;
  sidebar: SidebarEntry | null;
  /**
   * Agent 函数名列表（可选）
   *
   * 只登记"本工具暴露哪些 Agent 函数名"，用于启用/禁用时同步主进程的
   * DynamicAgentToolRegistry。函数签名（description / parameters）的唯一权威
   * 在主进程（electron/extension-tools/*），前端不再重复维护一份，
   * 否则同一份 schema 会漂移成两套不一致的版本。
   */
  agentFunctionNames?: string[];
  onEnable?: () => void | Promise<void>;
  onDisable?: () => void | Promise<void>;
}

export interface ToolState {
  id: ToolId;
  enabled: boolean;
  available: boolean;
}
