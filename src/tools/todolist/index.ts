import type { ToolDefinition } from '../../toolbox/types';

export const todolistTool: ToolDefinition = {
  id: 'todolist',
  name: '待办清单',
  description: '管理你的待办事项，支持优先级和分类，AI 可帮你添加、完成和整理待办',
  category: 'productivity',
  version: '1.0.0',
  isPremium: true,

  sidebar: {
    id: 'todolist',
    icon: 'ListTodo',
    label: '待办清单',
    order: 300,
    component: 'TodolistView',
  },

  agentFunctionNames: ['todo_add', 'todo_complete', 'todo_list', 'todo_delete'],

  onEnable: async () => {
    console.log('[Todolist] Tool enabled');
  },

  onDisable: async () => {
    console.log('[Todolist] Tool disabled');
  },
};
