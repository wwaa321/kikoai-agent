export const agentHandlers: Record<string, (...args: any[]) => any> = {
  scheduler_create_task: async (args: any) => {
    const { title, instruction, frequency, next_run_at } = args;
    try {
      /* 标准化时间为 ISO 格式（UTC），确保调度器查询时字符串比较一致 */
      const normalizedNextRunAt = new Date(next_run_at).toISOString();
      const result = await window.electron.scheduler.createTask({
        title,
        instruction,
        frequency,
        next_run_at: normalizedNextRunAt,
      });
      return `已创建定时任务: ${title}，将在 ${normalizedNextRunAt} 执行`;
    } catch (err: any) {
      return `创建定时任务失败: ${err.message}`;
    }
  },

  scheduler_list_tasks: async () => {
    try {
      const rows = await window.electron.scheduler.listTasks();
      if (!rows || rows.length === 0) return '当前没有定时任务';
      return rows.map((r: any, i: number) => {
        const status = r.is_enabled ? '🟢 启用' : '⚪ 禁用';
        return `${i + 1}. ${status} [${r.frequency}] ${r.title}: ${r.instruction.substring(0, 50)}... → 下次: ${r.next_run_at}`;
      }).join('\n');
    } catch (err: any) {
      return `获取定时任务列表失败: ${err.message}`;
    }
  },

  scheduler_delete_task: async (args: any) => {
    const { task_id } = args;
    try {
      await window.electron.scheduler.deleteTask(task_id);
      return `已删除定时任务: ${task_id}`;
    } catch (err: any) {
      return `删除定时任务失败: ${err.message}`;
    }
  },
};
