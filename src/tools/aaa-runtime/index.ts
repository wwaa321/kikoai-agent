/**
 * AAA Runtime ToolDefinition — Toolbox 工具注册
 *
 * AAA Runtime 作为 Toolbox 的下级模块（与 memo/heartbeat 同级），
 * 侧边栏只出现一个「AI 应用」入口，基于 AAA Runtime 构建的应用不进侧边栏。
 *
 * Agent 工具说明：
 * - 应用级工具（aaa_app_create/list/delete 等）在后端 index.ts 中定义并注册到 DynamicAgentToolRegistry
 * - 此处 agentFunctions 用于 ToolboxManager 界面展示与 syncAgentTools 同步
 * - agentHandlers 为空对象：AAA Runtime 的工具全部走后端 DynamicAgentToolRegistry 执行路径，
 *   前端 handlers 为死代码，已移除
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
  agentFunctions: [
    {
      type: 'function',
      function: {
        name: 'aaa_app_create',
        description: '创建一个新的 AAA 应用（AI 原生动态 CRUD 应用）',
        parameters: {
          type: 'object',
          properties: {
            app_id: { type: 'string', description: '应用 ID, 小写字母+下划线' },
            name: { type: 'string', description: '应用显示名' },
            schema: { type: 'object', description: '数据结构定义' },
            layout: { type: 'object', description: 'UI 布局定义' },
            capability: { type: 'object', description: '能力声明' },
          },
          required: ['app_id', 'name', 'schema'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'aaa_app_list',
        description: '列出所有已创建的 AAA 应用',
        parameters: { type: 'object', properties: {} },
      },
    },
    {
      type: 'function',
      function: {
        name: 'aaa_app_delete',
        description: '删除一个 AAA 应用及其全部数据',
        parameters: {
          type: 'object',
          properties: { app_id: { type: 'string' } },
          required: ['app_id'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'aaa_app_update',
        description: '更新一个已存在的 AAA 应用的配置（name/icon/version/schema/layout/capability）',
        parameters: {
          type: 'object',
          properties: {
            app_id: { type: 'string', description: '要更新的应用 ID' },
            name: { type: 'string', description: '应用显示名（可选）' },
            icon: { type: 'string', description: '应用图标（可选）' },
            version: { type: 'string', description: '应用版本号（可选）' },
            schema: { type: 'object', description: '数据结构定义（可选）' },
            layout: { type: 'object', description: 'UI 布局定义（可选）' },
            capability: { type: 'object', description: '能力声明（可选）' },
          },
          required: ['app_id'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'aaa_app_get',
        description: '获取单个 AAA 应用的完整配置（包含 schema/layout/capability）',
        parameters: {
          type: 'object',
          properties: { app_id: { type: 'string', description: '应用 ID' } },
          required: ['app_id'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'aaa_capability_bind',
        description: '为 AAA 应用绑定一个 capability-center 外部能力，绑定后在 Toolbar 显示按钮',
        parameters: {
          type: 'object',
          properties: {
            app_id: { type: 'string', description: '应用 ID' },
            capability_id: { type: 'string', description: '能力 ID' },
            button_label: { type: 'string', description: '按钮显示文本' },
            input_mapping: { type: 'object', description: '输入参数映射' },
            output_mapping: { type: 'object', description: '输出映射（可选）' },
          },
          required: ['app_id', 'capability_id', 'button_label', 'input_mapping'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'aaa_capability_unbind',
        description: '解除 AAA 应用绑定的外部能力',
        parameters: {
          type: 'object',
          properties: {
            app_id: { type: 'string', description: '应用 ID' },
            capability_id: { type: 'string', description: '要解绑的能力 ID' },
          },
          required: ['app_id', 'capability_id'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'aaa_ai_action_define',
        description:
          '为 AAA 应用定义一个 AI Action（基于 LLM 的应用级能力模板）。' +
          '定义后按钮显示在行操作区，点击对单条记录执行 LLM 调用。' +
          'prompt 模板中使用 {{字段ID}} 占位符引用记录字段。',
        parameters: {
          type: 'object',
          properties: {
            app_id: { type: 'string', description: '应用 ID' },
            action_id: { type: 'string', description: 'Action 唯一 ID' },
            button_label: { type: 'string', description: '按钮显示文本' },
            system_prompt: { type: 'string', description: 'System prompt 模板，支持 {{字段ID}}' },
            user_prompt: { type: 'string', description: 'User prompt 模板，支持 {{字段ID}}' },
            output_mapping: { type: 'object', description: '输出映射（可选）' },
            temperature: { type: 'number', description: 'LLM 温度（0-2），默认 0.7' },
            max_tokens: { type: 'number', description: '最大输出 token，默认 800' },
          },
          required: ['app_id', 'action_id', 'button_label', 'system_prompt', 'user_prompt'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'aaa_ai_action_remove',
        description: '移除 AAA 应用的一个 AI Action 定义',
        parameters: {
          type: 'object',
          properties: {
            app_id: { type: 'string', description: '应用 ID' },
            action_id: { type: 'string', description: '要移除的 AI Action ID' },
          },
          required: ['app_id', 'action_id'],
        },
      },
    },
  ],

  // 应用级工具全部走后端 DynamicAgentToolRegistry 执行路径，前端 handlers 为空
  agentHandlers: {},

  onEnable: async () => {
    // 通知后端恢复所有 AAA 应用的 Agent 工具自动启用
    await window.electron.aaa.setToolsEnabled(true);
  },

  onDisable: async () => {
    // 通知后端暂停所有 AAA 应用的 Agent 工具自动启用（工具定义保留但不再自动启用）
    await window.electron.aaa.setToolsEnabled(false);
  },
};
