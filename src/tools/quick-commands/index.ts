import type { ToolDefinition } from '../../toolbox/types';

/**
 * 快捷指令工具定义
 *
 * 将快捷指令注册为 Toolbox 工具，
 * 在侧边栏提供管理入口，不注册 Agent 函数（指令本身通过 prompt 控制 Agent）
 */
export const quickCommandTool: ToolDefinition = {
  id: 'quick-commands',
  name: '快捷指令',
  description: '为常用对话创建快捷入口，一键发送预设指令，省去重复输入的麻烦',
  category: 'productivity',
  version: '1.0.0',
  isPremium: true,

  sidebar: {
    id: 'quick-commands',
    icon: 'Command',
    label: '快捷指令',
    order: 50,
    component: 'QuickCommandManager',
  },

  // 快捷指令不注册 Agent 函数，指令通过 prompt 模板间接控制 Agent 行为
  agentFunctions: [],
  agentHandlers: {},

  onEnable: async () => {
    console.log('[QuickCommands] Tool enabled');
  },

  onDisable: async () => {
    console.log('[QuickCommands] Tool disabled');
  },
};
