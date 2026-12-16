/**
 * AAA Runtime ToolDefinition — Toolbox 工具注册
 *
 * AAA Runtime 作为 Toolbox 的下级模块（与 memo/heartbeat 同级），
 * 侧边栏只出现一个「AI 应用」入口，基于 AAA Runtime 构建的应用不进侧边栏。
 *
 * Agent 工具说明：
 * - 应用级工具（aaa_app_create/list/delete 等）在后端 index.ts 中定义并注册到 DynamicAgentToolRegistry
 * - 此处 agentFunctionNames 仅登记函数名，供 syncAgentTools 同步启用状态
 * - 执行全部走后端 DynamicAgentToolRegistry，前端不持有任何实现
 */

import type { ToolDefinition } from '../../toolbox/types';

export const aaaRuntimeTool: ToolDefinition = {
  id: 'aaa-runtime',
  name: 'AI 应用工厂',
  description: '让 AI 为你一键创建专属应用，如客户管理、订单追踪、库存盘点等，自动生成数据表和界面',
  category: 'other',
  version: '1.0.0',
  isPremium: true,

  sidebar: {
    id: 'aaa-runtime',
    icon: 'Blocks',
    label: 'AI 应用',
    order: 50,
    component: 'RuntimeShell',
  },

  // 应用级 Agent 工具（实际执行在后端 DynamicAgentToolRegistry）
  agentFunctionNames: ['aaa_app_create', 'aaa_app_list', 'aaa_app_delete', 'aaa_app_update', 'aaa_app_get', 'aaa_capability_bind', 'aaa_capability_unbind', 'aaa_ai_action_define', 'aaa_ai_action_remove'],

  // 应用级工具全部走后端 DynamicAgentToolRegistry 执行路径，前端 handlers 为空

  onEnable: async () => {
    // 通知后端恢复所有 AAA 应用的 Agent 工具自动启用
    await window.electron.aaa.setToolsEnabled(true);
  },

  onDisable: async () => {
    // 通知后端暂停所有 AAA 应用的 Agent 工具自动启用（工具定义保留但不再自动启用）
    await window.electron.aaa.setToolsEnabled(false);
  },
};
