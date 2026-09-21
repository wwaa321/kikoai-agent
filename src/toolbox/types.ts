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

export interface AgentFunctionDef {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, any>;
  };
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
   * Agent 函数定义（可选）
   * 纯界面型工具可省略——Agent 能力由主进程统一提供的场景（如笔记仓库的
   * read_note/edit_note 等注册于 electron/agent-tools.ts 的 coreTools），
   * 此处仅保留侧边栏界面入口，避免出现两套不一致的工具定义
   */
  agentFunctions?: AgentFunctionDef[];
  agentHandlers?: Record<string, (...args: any[]) => any>;
  onEnable?: () => void | Promise<void>;
  onDisable?: () => void | Promise<void>;
}

export interface ToolState {
  id: ToolId;
  enabled: boolean;
  available: boolean;
}
