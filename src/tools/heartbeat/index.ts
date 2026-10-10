/**
 * 心跳工具 — 工具箱注册
 *
 * 遵循 ToolDefinition 接口，作为扩展工具箱注册。
 * 提供心跳规则的 Agent 可调用函数。
 */

import type { ToolDefinition } from '../../toolbox/types';
import { agentHandlers } from './agent-handlers';

export const heartbeatTool: ToolDefinition = {
  id: 'heartbeat',
  name: '心跳机制',
  description: '让 AI 定时自主巡检和思考，主动发现问题、整理知识、给出建议，无需你手动提问',
  category: 'productivity',
  version: '1.0.0',
  isPremium: true,

  sidebar: {
    id: 'heartbeat',
    icon: 'Heart',
    label: '心跳',
    order: 105,
    component: 'HeartbeatView',
  },

  agentFunctions: [
    {
      type: 'function',
      function: {
        name: 'handoff_to_user',
        description:
          '向用户发起交接：发现需要用户知晓、确认或决策的事项时调用。事项进入用户收件箱，可在对话窗口接续处理。' +
          '单向告知用 notify；需要用户决策/回答用 ask。调用后勿重复推送相同事项。',
        parameters: {
          type: 'object',
          properties: {
            type: { type: 'string', enum: ['notify', 'ask'], description: '交接类型：notify（告知）或 ask（需决策）' },
            title: { type: 'string', description: '事项标题（如「发现 3 封重要邮件待处理」）' },
            content: { type: 'string', description: '事项详细说明：背景、发现的内容、已执行的操作' },
            suggested_actions: { type: 'array', items: { type: 'string' }, description: '可选：建议用户采取的操作' },
          },
          required: ['type', 'title', 'content'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'heartbeat_trigger',
        description: '手动触发一次心跳规则执行',
        parameters: {
          type: 'object',
          properties: {
            rule_id: { type: 'string', description: '心跳规则 ID' },
          },
          required: ['rule_id'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'heartbeat_list_rules',
        description: '列出所有心跳规则',
        parameters: {
          type: 'object',
          properties: {},
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'heartbeat_toggle_rule',
        description: '启用或禁用心跳规则',
        parameters: {
          type: 'object',
          properties: {
            rule_id: { type: 'string', description: '心跳规则 ID' },
            enabled: { type: 'boolean', description: '是否启用' },
          },
          required: ['rule_id', 'enabled'],
        },
      },
    },
  ],

  agentHandlers,

  onEnable: async () => {
    console.log('[Heartbeat] Tool enabled');
    // 启用心跳时，检查全局设置是否需要启动调度器
    try {
      await window.electron.heartbeat.toggleGlobal(true);
    } catch (e) {
      console.error('[Heartbeat] Failed to enable globally:', e);
    }
  },

  onDisable: async () => {
    console.log('[Heartbeat] Tool disabled');
    // 禁用心跳时，停止调度器
    try {
      await window.electron.heartbeat.toggleGlobal(false);
    } catch (e) {
      console.error('[Heartbeat] Failed to disable globally:', e);
    }
  },
};
