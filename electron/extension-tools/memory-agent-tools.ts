/**
 * 记忆模块 Agent 工具定义
 *
 * 注册三个 Agent 可调用的函数工具：
 *   - memory_search: 检索 Agent 的长期记忆
 *   - memory_write: 将重要信息写入长期记忆
 *   - memory_reflect: 对指定领域的记忆进行反思总结
 *
 * 遵循 AgentTool 接口规范，通过 dynamicToolRegistry 注册为扩展工具
 */

import { AgentTool } from '../agent-tools';
import type sqlite3 from 'sqlite3';
import { getMemoryService } from '../memory-service';

// ========== memory_search — 记忆检索 ==========

const memorySearchTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'memory_search',
      description: '检索 Agent 的长期记忆。可按关键词、分类搜索，返回与查询最相关的记忆内容。在回答关于用户偏好、历史决策、项目背景等问题时优先使用。',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: '搜索关键词或描述要查找的内容',
          },
          category: {
            type: 'string',
            description: '限定记忆分类：fact(事实) | preference(偏好) | project(项目) | task(任务) | experience(经验)',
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
  execute: async (args, _db) => {
    try {
      const service = getMemoryService();
      if (!service) {
        return '记忆系统未启用';
      }

      const result = await service.search(args.query, {
        category: args.category,
        includeArchive: args.include_archive,
        limit: args.limit || 5,
      });

      if (!result || result.length === 0) {
        return `未找到与「${args.query}」相关的记忆`;
      }

      // 格式化检索结果
      const formatted = result.map((mem: any, i: number) => {
        const typeLabelMap: Record<string, string> = {
          core: '核心',
          active: '活跃',
          reflection: '反思',
          archive: '归档',
        };
        const typeLabel = typeLabelMap[mem.memory_type as string] || mem.memory_type;

        const priorityLabel = mem.priority ? ` [P${mem.priority}]` : '';
        const categoryLabel = mem.category || mem.type || '';

        return `【${i + 1}】${typeLabel}${priorityLabel} (${categoryLabel})\n${mem.content || mem.value || mem.title}`;
      });

      return `找到 ${result.length} 条相关记忆:\n${formatted.join('\n\n')}`;
    } catch (err: any) {
      return `检索记忆失败: ${err.message}`;
    }
  },
};

// ========== memory_write — 记忆写入 ==========

const memoryWriteTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'memory_write',
      description: '将信息写入 Agent 的长期记忆库，按价值分级登记。长期准则、用户特征、项目事实、可复用经验要写，短期上下文与临时事项同样应该写——用 priority 区分生命周期，交给衰减机制自然淘汰，不要因为「不够长期」就放弃登记，也不要为了显得重要一律抬高等级。不要写入与已有记忆完全重复的内容。',
      parameters: {
        type: 'object',
        properties: {
          category: {
            type: 'string',
            description: '记忆分类：fact(事实) | preference(偏好) | project(项目) | task(任务) | experience(经验)',
            enum: ['fact', 'preference', 'project', 'task', 'experience'],
          },
          content: {
            type: 'string',
            description: '记忆内容（简洁、结构化的描述）',
          },
          priority: {
            type: 'number',
            // 等级语义必须写清判定标准：此前只写「1临时 2低 3普通 4高 5核心」，
            // 与「仅写长期价值信息」的描述冲突，导致模型从不使用 P1/P2
            description: '重要度 1-5，必须显式判断：5=核心（跨会话永久生效的准则/身份级信息，如用户明确要求「以后都这样做」的工作守则）；4=高（可复用经验与关键事实，如踩坑结论、重要项目状态，预期一个月内仍会用到）；3=普通（一般事实与背景，如技术栈、常规偏好）；2=低（数天内有效的上下文，如阶段计划、临时约定）；1=临时（一次性信息，如本次会话的参数、稍后要确认的问题）。短期信息请如实给 P1/P2，不要一律抬到 P3 以上。',
            enum: [1, 2, 3, 4, 5],
          },
          tags: {
            type: 'array',
            items: { type: 'string' },
            description: '标签列表，便于分类检索和自动关联',
          },
        },
        // priority 改为必填：避免模型省略参数后被静默兜底成 P3，导致等级分布失真
        required: ['category', 'content', 'priority'],
      },
    },
  },
  execute: async (args, _db) => {
    try {
      const service = getMemoryService();
      if (!service) {
        return '记忆系统未启用';
      }

      // 自动获取当前活跃对话ID，用于建立对话共现关系
      let conversationId: string | undefined;
      try {
        const session = await new Promise<{ id: string } | null>((resolve, reject) => {
          _db.get('SELECT id FROM sessions ORDER BY updated_at DESC LIMIT 1', [], (err: any, row: any) => {
            if (err) reject(err);
            else resolve(row || null);
          });
        });
        conversationId = session?.id;
      } catch {
        // 获取对话ID失败不影响写入
      }

      const result = await service.writeActiveMemory({
        category: args.category,
        content: args.content,
        priority: args.priority,
        tags: args.tags,
        sourceConversationId: conversationId,
      });

      // 回显服务层归一化后的真实等级（重复写入会取较高档，可能与传入值不同）
      return `已写入记忆 [${args.category}/P${result.priority}]: ${args.content.substring(0, 50)}${args.content.length > 50 ? '...' : ''}`;
    } catch (err: any) {
      return `写入记忆失败: ${err.message}`;
    }
  },
};

// ========== memory_reflect — 记忆反思 ==========

const memoryReflectTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'memory_reflect',
      description: '对指定领域的记忆进行反思总结，提炼规律和经验。适用于：用户行为模式总结、项目经验提炼、偏好规律归纳。反思结果会存入反思记忆层，长期影响Agent认知。',
      parameters: {
        type: 'object',
        properties: {
          domain: {
            type: 'string',
            description: '反思领域：user_profile(用户画像) | project_summary(项目总结) | behavior_pattern(行为规律) | experience_rule(经验规则)',
            enum: ['user_profile', 'project_summary', 'behavior_pattern', 'experience_rule'],
          },
          focus: {
            type: 'string',
            description: '反思焦点描述（如"总结用户在代码风格上的偏好"）',
          },
        },
        required: ['domain', 'focus'],
      },
    },
  },
  execute: async (args, _db) => {
    try {
      const service = getMemoryService();
      if (!service) {
        return '记忆系统未启用';
      }

      const id = await service.runReflection(args.domain, args.focus);

      return `已完成反思 [${args.domain}]: ${args.focus}`;
    } catch (err: any) {
      return `反思失败: ${err.message}`;
    }
  },
};

// ========== memory_explore_relations — 关系图谱探索 ==========

const memoryExploreRelationsTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'memory_explore_relations',
      description: '从指定记忆出发，探索关系图谱中的关联记忆。返回关联记忆列表，含关系类型、强度和路径。适用场景：发现记忆间的依赖关系（如 A DEPENDS_ON B → 先完成 B）、回溯反思记忆的来源、探索同一对话产生的记忆。与 memory_search 的区别：search 按关键词检索，explore_relations 按关系网络探索。',
      parameters: {
        type: 'object',
        properties: {
          memory_id: {
            type: 'string',
            description: '起始记忆 ID（从 memory_search 结果中获取）',
          },
          depth: {
            type: 'number',
            description: '探索深度（1=直接关联，2=二度关联，3=三度关联）。深度越大覆盖越广但结果越多，默认 1，最大 3',
            default: 1,
            minimum: 1,
            maximum: 3,
          },
          relation_type: {
            type: 'string',
            description: '只返回指定类型的关系（可选）。不填则返回所有类型',
            enum: ['RELATED_TO', 'BELONGS_TO', 'DEPENDS_ON', 'BEFORE', 'OWNER_OF', 'PART_OF'],
          },
        },
        required: ['memory_id'],
      },
    },
  },
  execute: async (args, _db) => {
    try {
      const service = getMemoryService();
      if (!service) {
        return '记忆系统未启用';
      }

      const depth = args.depth ? Math.min(Math.max(1, args.depth), 3) : 1;
      const relations = await service.searchRelations(args.memory_id, depth);

      if (!relations || relations.length === 0) {
        return `记忆 ${args.memory_id} 没有关联记忆`;
      }

      // 按关系类型过滤
      let filtered = relations;
      if (args.relation_type) {
        filtered = relations.filter((r: any) => r.relation_type === args.relation_type);
      }

      if (filtered.length === 0) {
        return `记忆 ${args.memory_id} 没有类型为 ${args.relation_type} 的关联`;
      }

      // 批量获取关联记忆的内容预览
      const relatedIds = filtered.map((r: any) => r.related_id).filter((id: string) => id);
      const previewMap = new Map<string, any>();
      if (relatedIds.length > 0) {
        const memories = await service.getMemoriesByIds(relatedIds);
        for (const m of memories) {
          const trackId = m.memory_type === 'archive' ? m.original_id : m.id;
          previewMap.set(trackId, m);
        }
      }

      // 关系类型标签
      const typeLabels: Record<string, string> = {
        RELATED_TO: '关联',
        BELONGS_TO: '属于',
        DEPENDS_ON: '依赖',
        BEFORE: '先于',
        OWNER_OF: '拥有',
        PART_OF: '部分',
      };

      // 格式化输出
      const formatted = filtered.map((rel: any, i: number) => {
        const mem = previewMap.get(rel.related_id);
        const typeLabel = typeLabels[rel.relation_type] || rel.relation_type;
        const content = mem?.content || mem?.value || mem?.title || '(内容不可用)';
        const memType = mem?.memory_type || '未知';
        const pathStr = (rel.path || []).join(' → ');
        const depthLabel = rel.depth ? ` [${rel.depth}度]` : '';

        return `【${i + 1}】${typeLabel}${depthLabel} 强度=${rel.strength.toFixed(2)}\n  记忆: (${memType}) ${content.slice(0, 100)}\n  路径: ${pathStr}`;
      });

      return `找到 ${filtered.length} 条关联记忆:\n${formatted.join('\n\n')}`;
    } catch (err: any) {
      return `探索关系图谱失败: ${err.message}`;
    }
  },
};

// ========== cognitive_model_update — 认知模型更新 ==========

const cognitiveModelUpdateTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'cognitive_model_update',
      description: '主动触发认知模型更新。认知模型描述 Agent 的思考方式（决策偏好/推理模式/风险意识/置信度/策略库），由反思记忆提炼而来。建议在完成重要任务、发现新的思考规律、或当前思考方式效果不佳时调用。更新后新的思考方式会注入后续对话的 system prompt。',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
  execute: async () => {
    try {
      const service = getMemoryService();
      if (!service) {
        return '记忆系统未启用';
      }

      const result = await service.updateCognitiveModel();

      if (!result.success) {
        return `认知模型更新失败: ${result.error}`;
      }

      return `认知模型已更新。${result.summary ? `当前要点: ${result.summary}` : ''}`;
    } catch (err: any) {
      return `认知模型更新失败: ${err.message}`;
    }
  },
};

// ========== 导出 ==========

export const memoryAgentTools: AgentTool[] = [
  memorySearchTool,
  memoryWriteTool,
  memoryReflectTool,
  memoryExploreRelationsTool,
  cognitiveModelUpdateTool,
];
