/**
 * 能力中心 - 渲染进程工具定义
 *
 * 将能力中心注册为 Toolbox 的一个扩展工具，
 * 与 memo、todolist 等工具同级。
 *
 * 关键设计：
 * - sidebar: 有自己的侧边栏入口（能力管理页面）
 * - agentFunctionNames: 只登记 capability_* 函数名，实际执行在主进程的 CapabilityRegistry
 * - 注册的能力不会直接出现在侧边栏或 Agent 函数列表中
 */

import type { ToolDefinition } from '../../toolbox/types';

export const capabilityCenterTool: ToolDefinition = {
  id: 'capability-center',
  name: '能力中心',
  description: '接入外部 API 和工具，让 AI 调用天气查询、翻译服务等第三方能力，扩展 AI 的行动范围',
  category: 'other',
  version: '1.0.0',
  isPremium: false,

  sidebar: {
    id: 'capability-center',
    icon: 'Zap',
    label: '能力中心',
    order: 130,
    component: 'CapabilityCenterView',
  },

  agentFunctionNames: ['capability_discover', 'capability_execute', 'capability_list', 'capability_preflight', 'capability_create', 'capability_update'],

  onEnable: async () => {
    console.log('[CapabilityCenter] Tool enabled');
  },

  onDisable: async () => {
    console.log('[CapabilityCenter] Tool disabled');
  },
};
