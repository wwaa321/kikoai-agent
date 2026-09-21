export const agentHandlers: Record<string, (...args: any[]) => any> = {
  communication_get_status: async () => {
    try {
      const status = await window.electron.communication.getMonitorStatus();
      const logs = await window.electron.communication.listLogs({ limit: 5 });
      const runningLabel = status.isRunning ? '🟢 运行中' : '⚪ 未运行';
      const enabledLabel = status.isEnabled ? '已启用' : '未启用';
      return [
        `通信模块状态: ${runningLabel}`,
        `监控: ${enabledLabel}，频率: ${status.monitorInterval}秒`,
        `上次检查: ${status.lastCheckAt || '无'}`,
        `成功: ${status.successCount}，失败: ${status.failCount}`,
        `最近通信: ${logs.length}条`,
      ].join('\n');
    } catch (err: any) {
      return `获取通信状态失败: ${err.message}`;
    }
  },

  communication_send_email: async (args: any) => {
    const { to, subject, body } = args;
    try {
      const result = await window.electron.communication.sendEmail({ to, subject, body });
      if (result.success) {
        return `邮件已发送给 ${to}，主题: ${subject}`;
      }
      return `发送邮件失败: ${result.error}`;
    } catch (err: any) {
      return `发送邮件失败: ${err.message}`;
    }
  },

  communication_check_emails: async (args: any) => {
    try {
      const result = await window.electron.communication.checkEmails({
        include_read: args?.include_read || false,
      });
      if (!result.success) {
        return `检查邮件失败: ${result.error}`;
      }
      if (result.count === 0) {
        return '没有新邮件';
      }
      const emailList = result.emails.map((e: any, i: number) =>
        `${i + 1}. ${e.from} - ${e.subject} (${e.date || '未知时间'})`
      ).join('\n');
      return `发现 ${result.count} 封邮件:\n${emailList}`;
    } catch (err: any) {
      return `检查邮件失败: ${err.message}`;
    }
  },
};
