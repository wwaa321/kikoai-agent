/**
 * Task Workspace ToolDefinition — Toolbox 工具注册
 *
 * Task Workspace 作为 Toolbox 的下级模块（与 aaa-runtime/vision 同级），
 * 侧边栏只出现一个「任务工作空间」入口。
 *
 * Agent 工具说明：
 * - 工具（task_ws_render_frame / task_ws_update_state）在后端 agent-tools.ts 中定义并
 *   由 TaskWorkspaceAgentRunner 自主执行（独立 Agent Loop，不走 DynamicAgentToolRegistry）
 * - 此处 agentFunctions 仅用于 ToolboxManager 界面展示与元数据登记
 * - agentHandlers 为空对象：Task Workspace 的工具执行路径完全独立，
 *   前端 handlers 为死代码，已移除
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
  agentFunctions: [
    {
      type: 'function',
      function: {
        name: 'task_ws_render_frame',
        description:
          '渲染一帧任务工作空间界面。基于当前 State 规划本帧内容，' +
          '生成标题、Widget 布局数组、可交互按钮列表。' +
          '每次响应必须调用此工具以生成可见的帧。',
        parameters: {
          type: 'object',
          properties: {
            title: { type: 'string', description: '帧标题' },
            subtitle: { type: 'string', description: '帧副标题（可选）' },
            icon: { type: 'string', description: '帧图标 emoji（可选）' },
            widgets: {
              type: 'array',
              description: 'Widget 布局数组（最多 12 个）',
              items: {
                type: 'object',
                properties: {
                  type: {
                    type: 'string',
                    enum: [
                      'DataTable',
                      'MetricCard',
                      'MarkdownText',
                      'ComparisonGrid',
                      'InfoCard',
                      'TimelineView',
                    ],
                    description: 'Widget 类型',
                  },
                  title: { type: 'string', description: 'Widget 标题（可选）' },
                  data: { type: 'object', description: 'Widget 数据' },
                  colSpan: {
                    type: 'number',
                    description: '占据的列数（1-12，默认 12）',
                  },
                },
                required: ['type', 'data'],
              },
            },
            actions: {
              type: 'array',
              description: '可交互按钮列表',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string', description: '动作 ID' },
                  label: { type: 'string', description: '按钮文本' },
                  variant: {
                    type: 'string',
                    enum: ['default', 'primary', 'danger'],
                    description: '按钮样式（默认 default）',
                  },
                  icon: { type: 'string', description: '按钮图标 emoji（可选）' },
                },
                required: ['id', 'label'],
              },
            },
            agentNote: {
              type: 'string',
              description: 'Agent 的文字补充说明（可选）',
            },
          },
          required: ['title', 'widgets'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'task_ws_update_state',
        description:
          '更新任务状态（Agent 的"记忆"）。生成帧后应调用此工具更新任务进展，' +
          '包括已完成事项、当前阶段、待完成事项和上下文摘要。',
        parameters: {
          type: 'object',
          properties: {
            completedItems: {
              type: 'array',
              items: { type: 'string' },
              description: '已完成事项列表（增量覆盖）',
            },
            currentPhase: {
              type: 'string',
              description: '当前阶段（任务完成时传 null）',
            },
            pendingItems: {
              type: 'array',
              items: { type: 'string' },
              description: '待完成事项列表（增量覆盖）',
            },
            contextSummary: {
              type: 'string',
              description: '任务进展摘要，供下一轮规划使用',
            },
          },
        },
      },
    },
  ],

  // 工具执行在后端 TaskWorkspaceAgentRunner 中独立管理，前端 handlers 为空
  agentHandlers: {},

  onEnable: async () => {
    console.log('[TaskWorkspace] Tool enabled');
  },

  onDisable: async () => {
    console.log('[TaskWorkspace] Tool disabled');
  },
};
