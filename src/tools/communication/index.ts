import type { ToolDefinition } from '../../toolbox/types';
import { agentHandlers } from './agent-handlers';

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

  agentFunctions: [
    {
      type: 'function',
      function: {
        name: 'communication_get_status',
        description: '获取通信模块的监控状态和最近通信概况',
        parameters: {
          type: 'object',
          properties: {},
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'communication_send_email',
        description: '通过已配置的 Email 服务发送邮件',
        parameters: {
          type: 'object',
          properties: {
            to: { type: 'string', description: '收件人邮箱地址' },
            subject: { type: 'string', description: '邮件主题' },
            body: { type: 'string', description: '邮件正文' },
          },
          required: ['to', 'subject', 'body'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'communication_check_emails',
        description: '手动检查邮箱中的新邮件',
        parameters: {
          type: 'object',
          properties: {
            include_read: { type: 'boolean', description: '是否包含已读邮件，默认 false' },
          },
        },
      },
    },
  ],

  agentHandlers,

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
