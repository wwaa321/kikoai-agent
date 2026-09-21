import type { ToolDefinition } from '../../toolbox/types';

export const pomodoroTool: ToolDefinition = {
  id: 'pomodoro',
  name: '番茄时钟',
  description: '专注计时助手，帮你按番茄工作法交替专注与休息，提高工作效率',
  category: 'productivity',
  version: '1.0.0',
  isPremium: true,

  sidebar: {
    id: 'pomodoro',
    icon: 'Timer',
    label: '番茄时钟',
    order: 200,
    component: 'PomodoroView',
  },

  agentFunctions: [
    {
      type: 'function',
      function: {
        name: 'pomodoro_start',
        description: '启动一个番茄时钟',
        parameters: {
          type: 'object',
          properties: {
            duration: { type: 'number', description: '时长（分钟），默认 25' },
            type: { type: 'string', enum: ['work', 'break'], description: '类型：work 或 break' },
          },
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'pomodoro_stop',
        description: '停止当前番茄时钟',
        parameters: {
          type: 'object',
          properties: {},
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'pomodoro_status',
        description: '获取当前番茄时钟状态',
        parameters: {
          type: 'object',
          properties: {},
        },
      },
    },
  ],

  agentHandlers: {
    pomodoro_start: async (args: any) => {
      const { duration, type } = args;
      await window.electron.pomodoro.start(duration, type);
      return `番茄时钟已启动: ${duration || 25}分钟 ${type === 'break' ? '休息' : '工作'}模式`;
    },
    pomodoro_stop: async () => {
      await window.electron.pomodoro.stop();
      return '番茄时钟已停止';
    },
    pomodoro_status: async () => {
      const status = await window.electron.pomodoro.getStatus();
      if (!status || !status.isRunning) return '当前没有运行中的番茄时钟';
      const remaining = Math.ceil((status.endTime - Date.now()) / 60000);
      return `番茄时钟运行中: ${status.type === 'break' ? '休息' : '工作'}模式，剩余 ${remaining} 分钟`;
    },
  },

  onEnable: async () => {
    console.log('[Pomodoro] Tool enabled');
  },

  onDisable: async () => {
    console.log('[Pomodoro] Tool disabled');
  },
};
