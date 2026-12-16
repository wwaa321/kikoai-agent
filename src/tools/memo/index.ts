import type { ToolDefinition } from '../../toolbox/types';

export const memoTool: ToolDefinition = {
  id: 'memo',
  name: '备忘录',
  description: '快速记录重要事项和灵感，AI 可帮你创建和管理备忘，随时查阅不遗忘',
  category: 'reminder',
  version: '1.0.0',
  isPremium: true,

  sidebar: {
    id: 'memo',
    icon: 'StickyNote',
    label: '备忘录',
    order: 100,
    component: 'MemoView',
  },

  agentFunctionNames: ['memo_create', 'memo_delete', 'memo_list'],

  onEnable: async () => {
    console.log('[Memo] Tool enabled');
  },

  onDisable: async () => {
    console.log('[Memo] Tool disabled');
  },
};
