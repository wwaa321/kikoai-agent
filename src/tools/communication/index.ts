import type { ToolDefinition } from '../../toolbox/types';

export const communicationTool: ToolDefinition = {
  id: 'communication',
  name: '邮件通信',
  description: '让 AI 代你收发邮件，自动监控收件箱并智能回复，随时掌握邮件动态',
  category: 'other',
  version: '1.0.0',
  isPremium: true,

  sidebar: {
    id: 'communication',
    icon: 'Radio',
    label: '通信',
    order: 120,
    component: 'CommunicationView',
  },

  agentFunctionNames: ['communication_get_status', 'communication_send_email', 'communication_check_emails'],

  onEnable: async () => {
    console.log('[Communication] Tool enabled');
  },

  onDisable: async () => {
    // 禁用时停止监控
    try {
      await window.electron.communication.stopMonitor();
    } catch { /* ignore */ }
    console.log('[Communication] Tool disabled, monitor stopped');
  },
};
