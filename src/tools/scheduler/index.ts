import type { ToolDefinition } from '../../toolbox/types';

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

  agentFunctionNames: ['scheduler_create_task', 'scheduler_list_tasks', 'scheduler_delete_task'],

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
