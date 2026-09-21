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

  agentFunctions: [
    {
      type: 'function',
      function: {
        name: 'todo_add',
        description: '添加一条待办事项',
        parameters: {
          type: 'object',
          properties: {
            content: { type: 'string', description: '待办内容' },
            priority: { type: 'number', description: '优先级 (0-3)，默认0' },
            due_date: { type: 'string', description: '截止日期（ISO 格式，可选）' },
          },
          required: ['content'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'todo_complete',
        description: '将待办事项标记为完成',
        parameters: {
          type: 'object',
          properties: {
            todo_id: { type: 'string', description: '待办 ID' },
          },
          required: ['todo_id'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'todo_list',
        description: '列出待办事项',
        parameters: {
          type: 'object',
          properties: {
            category: { type: 'string', description: '按分类筛选（可选）' },
          },
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'todo_delete',
        description: '删除一条待办事项',
        parameters: {
          type: 'object',
          properties: {
            todo_id: { type: 'string', description: '待办 ID' },
          },
          required: ['todo_id'],
        },
      },
    },
  ],

  agentHandlers: {
    todo_add: async (args: any) => {
      const { content, priority, due_date } = args;
      await window.electron.todo.add(content, priority, due_date);
      return `已添加待办: ${content}`;
    },
    todo_complete: async (args: any) => {
      const { todo_id } = args;
      await window.electron.todo.complete(todo_id);
      return `已完成待办: ${todo_id}`;
    },
    todo_list: async (args: any) => {
      const rows = await window.electron.todo.list(args?.category);
      if (!rows || rows.length === 0) return '当前没有待办事项';
      return rows.map((r: any, i: number) => {
        const status = r.is_completed ? '✅' : '⬜';
        const pri = r.priority > 0 ? ` [P${r.priority}]` : '';
        return `${i + 1}. ${status} [${r.id.substring(0, 8)}]${pri} ${r.content}`;
      }).join('\n');
    },
    todo_delete: async (args: any) => {
      const { todo_id } = args;
      await window.electron.todo.delete(todo_id);
      return `已删除待办: ${todo_id}`;
    },
  },

  onEnable: async () => {
    console.log('[Todolist] Tool enabled');
  },

  onDisable: async () => {
    console.log('[Todolist] Tool disabled');
  },
};
