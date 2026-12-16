/**
 * Task Workspace ToolDefinition — Toolbox 工具注册
 *
 * Task Workspace 作为 Toolbox 的下级模块（与 aaa-runtime/vision 同级），
 * 侧边栏只出现一个「任务工作空间」入口。
 *
 * Agent 工具说明：
 * - 工具（task_ws_render_frame / task_ws_update_state）在后端 agent-tools.ts 中定义并
 *   由 TaskWorkspaceAgentRunner 自主执行（独立 Agent Loop，不走 DynamicAgentToolRegistry）
 * - 此处 agentFunctionNames 仅登记函数名与元数据，执行路径完全独立
 *
 * 设计要点：
 * - isPremium: false（非高级功能，所有用户可用）
 * - 与 AAA Runtime 完全解耦，拥有独立的 Widget Registry 和 Agent Loop
 */

import type { ToolDefinition } from '../../toolbox/types';

export const taskWorkspaceTool: ToolDefinition = {
  id: 'task-workspace',
  name: '任务工作空间',
  description:
    '让 AI 为你深度研究复杂任务，逐步展开分析并生成可视化报告，如旅行规划、方案对比、调研分析等',
  category: 'other',
  version: '1.0.0',
  isPremium: false,

  sidebar: {
    id: 'task-workspace',
    icon: 'CheckSquare',
    label: '任务空间',
    order: 60,
    component: 'TaskWorkspace',
  },

  // Task Workspace 的工具执行在后端 TaskWorkspaceAgentRunner 中独立管理
  // 此处仅声明工具元数据，供 ToolboxManager 界面展示
  agentFunctionNames: ['task_ws_render_frame', 'task_ws_update_state'],

  // 工具执行在后端 TaskWorkspaceAgentRunner 中独立管理，前端 handlers 为空

  onEnable: async () => {
    console.log('[TaskWorkspace] Tool enabled');
  },

  onDisable: async () => {
    console.log('[TaskWorkspace] Tool disabled');
  },
};
