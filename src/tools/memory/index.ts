/**
 * 记忆模块 ToolDefinition
 *
 * 注册到工具箱，提供侧边栏入口和 Agent 函数定义。
 * 非高级用户功能，默认可用。
 */

import type { ToolDefinition } from '../../toolbox/types';

export const memoryTool: ToolDefinition = {
  id: 'memory',
  name: '长期记忆',
  description: '让 AI 记住你的偏好和重要信息，跨对话保持记忆，无需每次重复说明背景',
  category: 'other',
  version: '1.0.0',
  isPremium: false,

  sidebar: {
    id: 'memory',
    icon: 'Brain',
    label: '记忆',
    order: 50,
    component: 'MemoryView',
  },

  agentFunctions: [
    {
      type: 'function',
      function: {
        name: 'memory_search',
        description: '检索 Agent 的长期记忆。可按关键词、分类搜索，返回与查询最相关的记忆内容。',
        parameters: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description: '搜索关键词或描述要查找的内容',
            },
            category: {
              type: 'string',
              description: '限定记忆分类：fact | preference | project | task | experience',
              enum: ['fact', 'preference', 'project', 'task', 'experience'],
            },
            include_archive: {
              type: 'boolean',
              description: '是否包含归档记忆（默认false）',
              default: false,
            },
            limit: {
              type: 'number',
              description: '返回结果数量上限（默认5）',
              default: 5,
            },
          },
          required: ['query'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'memory_write',
        description: '将信息写入 Agent 的长期记忆库，按价值分级登记。长期准则、用户特征、项目事实、可复用经验要写，短期上下文与临时事项同样应该写——用 priority 区分生命周期，交给衰减机制自然淘汰，不要因为「不够长期」就放弃登记，也不要为了显得重要一律抬高等级。',
        parameters: {
          type: 'object',
          properties: {
            category: {
              type: 'string',
              description: '记忆分类：fact | preference | project | task | experience',
              enum: ['fact', 'preference', 'project', 'task', 'experience'],
            },
            content: {
              type: 'string',
              description: '记忆内容（简洁、结构化的描述）',
            },
            priority: {
              type: 'number',
              // 与主进程定义保持一致的等级判定标准，避免模型只写 P3 以上
              description: '重要度 1-5，必须显式判断：5=核心（跨会话永久生效的准则/身份级信息）；4=高（可复用经验与关键事实，一个月内仍会用到）；3=普通（一般事实与背景）；2=低（数天内有效的上下文）；1=临时（一次性信息）。短期信息请如实给 P1/P2，不要一律抬到 P3 以上。',
              enum: [1, 2, 3, 4, 5],
            },
            tags: {
              type: 'array',
              items: { type: 'string' },
              description: '标签列表，便于分类检索和自动关联',
            },
          },
          // priority 必填，避免省略后被静默兜底成 P3
          required: ['category', 'content', 'priority'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'memory_reflect',
        description: '对指定领域的记忆进行反思总结，提炼规律和经验。',
        parameters: {
          type: 'object',
          properties: {
            domain: {
              type: 'string',
              description: '反思领域：user_profile | project_summary | behavior_pattern | experience_rule',
              enum: ['user_profile', 'project_summary', 'behavior_pattern', 'experience_rule'],
            },
            focus: {
              type: 'string',
              description: '反思焦点描述',
            },
          },
          required: ['domain', 'focus'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'cognitive_model_update',
        description: '主动触发认知模型更新。认知模型描述 Agent 的思考方式（决策偏好/推理模式/风险意识/置信度/策略库），由反思记忆提炼而来。建议在完成重要任务、发现新的思考规律、或当前思考方式效果不佳时调用。更新后新的思考方式会注入后续对话。',
        parameters: {
          type: 'object',
          properties: {},
        },
      },
    },
  ],

  agentHandlers: {
    memory_search: async (args: any) => {
      const result = await window.electron.memory.search(args);
      if (!result.success) return `检索记忆失败: ${result.error}`;
      if (!result.data || result.data.length === 0) return `未找到与「${args.query}」相关的记忆`;

      const formatted = result.data.map((mem: any, i: number) => {
        const typeLabelMap: Record<string, string> = { core: '核心', active: '活跃', reflection: '反思', archive: '归档' };
        const typeLabel = typeLabelMap[mem.memory_type as string] || mem.memory_type;
        const priorityLabel = mem.priority ? ` [P${mem.priority}]` : '';
        return `【${i + 1}】${typeLabel}${priorityLabel} (${mem.category || mem.type || ''})\n${mem.content || mem.value || mem.title}`;
      });

      return `找到 ${result.data.length} 条相关记忆:\n${formatted.join('\n\n')}`;
    },

    memory_write: async (args: any) => {
      const result = await window.electron.memory.write(args);
      if (!result.success) return `写入记忆失败: ${result.error}`;
      // 回显服务层归一化后的真实等级（重复写入会取较高档）
      const priority = result.data?.priority ?? args.priority ?? 3;
      return `已写入记忆 [${args.category}/P${priority}]: ${args.content.substring(0, 50)}${args.content.length > 50 ? '...' : ''}`;
    },

    memory_reflect: async (args: any) => {
      const result = await window.electron.memory.reflect(args);
      if (!result.success) return `反思失败: ${result.error}`;
      return `已完成反思 [${args.domain}]: ${args.focus}`;
    },

    // cognitive_model_update 实际执行在主进程（extension-tools/memory-agent-tools.ts）
    // agentHandlers 仅作占位，不会被调用
    cognitive_model_update: async () => 'should be executed in main process',
  },

  onEnable: async () => {
    console.log('[Memory] Tool enabled');
    // 启用时同步人格配置到核心记忆层
    try {
      await window.electron.memory.syncProfile();
    } catch (e) {
      console.error('[Memory] Failed to sync profile on enable:', e);
    }
  },

  onDisable: async () => {
    console.log('[Memory] Tool disabled');
  },
};
