import type { ToolDefinition } from '../../toolbox/types';
import { agentHandlers } from './agent-handlers';

export const schedulerTool: ToolDefinition = {
  id: 'scheduler',
  name: '定时任务',
  description: '设置定时自动执行的任务，如每天晨报、每周总结，让 AI 按时为你工作',
  category: 'productivity',
  version: '1.0.0',
  isPremium: true,

  sidebar: {
    id: 'scheduler',
    icon: 'CalendarClock',
    label: '定时任务',
    order: 110,
    component: 'SchedulerView',
  },

  agentFunctions: [
    {
      type: 'function',
      function: {
        name: 'scheduler_create_task',
        description: '创建一个定时任务，在指定时间自动执行',
        parameters: {
          type: 'object',
          properties: {
            title: { type: 'string', description: '任务标题' },
            instruction: { type: 'string', description: '任务指令' },
            frequency: { type: 'string', enum: ['once', 'hourly', 'daily', 'weekly', 'monthly'], description: '执行频次' },
            next_run_at: { type: 'string', description: '首次执行时间（ISO 格式）' },
          },
          required: ['title', 'instruction', 'frequency', 'next_run_at'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'scheduler_list_tasks',
        description: '列出所有定时任务',
        parameters: {
          type: 'object',
          properties: {},
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'scheduler_delete_task',
        description: '删除一个定时任务',
        parameters: {
          type: 'object',
          properties: {
            task_id: { type: 'string', description: '任务 ID' },
          },
          required: ['task_id'],
        },
      },
    },
  ],

  agentHandlers,

  onEnable: async () => {
    console.log('[Scheduler] Tool enabled');
    // 启用工具时启动调度器轮询循环
    try {
      await window.electron.scheduler.toggleGlobal(true);
    } catch (e) {
      console.error('[Scheduler] Failed to start scheduler on enable:', e);
    }
  },

  onDisable: async () => {
    console.log('[Scheduler] Tool disabled');
    // 禁用工具时停止调度器轮询循环
    // 注意：仅停止轮询，不修改 scheduled_tasks 表中任务的状态
    // 重新启用后，所有 is_enabled=1 的任务会按原 next_run_at 继续调度
    try {
      await window.electron.scheduler.toggleGlobal(false);
    } catch (e) {
      console.error('[Scheduler] Failed to stop scheduler on disable:', e);
    }
  },
};
