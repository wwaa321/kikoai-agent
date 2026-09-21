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

  agentFunctions: [
    {
      type: 'function',
      function: {
        name: 'memo_create',
        description: '创建一条备忘录',
        parameters: {
          type: 'object',
          properties: {
            title: { type: 'string', description: '备忘录标题' },
            content: { type: 'string', description: '备忘录内容' },
            remind_at: { type: 'string', description: '提醒时间（ISO 格式，可选）' },
          },
          required: ['title', 'content'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'memo_delete',
        description: '删除一条备忘录',
        parameters: {
          type: 'object',
          properties: {
            memo_id: { type: 'string', description: '备忘录 ID' },
          },
          required: ['memo_id'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'memo_list',
        description: '列出所有备忘录',
        parameters: {
          type: 'object',
          properties: {},
        },
      },
    },
  ],

  agentHandlers: {
    memo_create: async (args: any) => {
      const { title, content, remind_at } = args;
      await window.electron.memo.create(title, content, remind_at);
      return `已创建备忘录: ${title}`;
    },
    memo_delete: async (args: any) => {
      const { memo_id } = args;
      await window.electron.memo.delete(memo_id);
      return `已删除备忘录: ${memo_id}`;
    },
    memo_list: async () => {
      const rows = await window.electron.memo.list();
      if (!rows || rows.length === 0) return '当前没有备忘录';
      return rows.map((r: any, i: number) => `${i + 1}. [${r.id.substring(0, 8)}] ${r.title}: ${r.content}`).join('\n');
    },
  },

  onEnable: async () => {
    console.log('[Memo] Tool enabled');
  },

  onDisable: async () => {
    console.log('[Memo] Tool disabled');
  },
};
