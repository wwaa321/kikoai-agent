/**
 * Agent 增强工具 - 前端工具定义
 *
 * 为 Agent 模式提供引用标注、任务规划、学术论文检索等增强能力。
 * 工具的实际执行在主进程（agent-enhancement-tools.ts），agentHandlers 仅作占位。
 *
 * 特点：
 *   - sidebar: null — 无侧边栏入口，无前端界面
 *   - 工具仅在工具箱管理界面显示，启用后向 Agent 注册函数工具
 *   - 不注入 prompt 引导，由 Agent 自主决定调用时机
 */

import type { ToolDefinition } from '../../toolbox/types';

export const agentEnhancementTool: ToolDefinition = {
  id: 'agent-enhancement',
  name: 'Agent 增强',
  description: '提供论文检索、引用标注、任务规划等 Agent 增强能力',
  category: 'productivity',
  version: '1.0.0',
  isPremium: false,

  // 无侧边栏入口，无前端界面
  // 工具仅在工具箱管理界面显示，启用后向 Agent 注册函数工具
  sidebar: null,

  // Agent 函数工具定义（与主进程的 AgentTool.definition 对齐）
  agentFunctions: [
    {
      type: 'function',
      function: {
        name: 'cite_source',
        description:
          '为当前回答标注信息来源。在学术研究场景中，最终回答前应调用此工具标注引用，确保答案可溯源。',
        parameters: {
          type: 'object',
          properties: {
            sources: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  claim: { type: 'string', description: '对应的观点' },
                  source: { type: 'string', description: '来源（URL/文档名/知识库条目）' },
                },
              },
              description: '引用列表',
            },
          },
          required: ['sources'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'make_plan',
        description:
          '为复杂任务制定结构化执行计划。在开始执行多步骤任务前调用，产出分步计划。计划会作为上下文保留，指导后续工具调用。适用于任务编排、工作流自动化等场景。',
        parameters: {
          type: 'object',
          properties: {
            task: { type: 'string', description: '任务描述' },
            steps: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  action: { type: 'string', description: '步骤动作描述' },
                  tool: { type: 'string', description: '预计使用的工具（可选）' },
                  depends_on: {
                    type: 'array',
                    items: { type: 'number' },
                    description: '依赖的前置步骤序号（从1开始）',
                  },
                },
              },
              description: '执行步骤列表',
            },
          },
          required: ['task', 'steps'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'paper_search',
        description:
          '检索学术论文。通过 arXiv、CrossRef 等学术 API 获取结构化论文信息（标题、作者、摘要、DOI）。适用于学术研究、文献综述等需要权威来源的场景。',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: '搜索关键词' },
            source: {
              type: 'string',
              enum: ['arxiv', 'crossref', 'all'],
              description: '检索源：arxiv（预印本）、crossref（DOI + 期刊）、all（全部检索）',
            },
            limit: { type: 'number', description: '返回数量（默认5，最大10）' },
          },
          required: ['query', 'source'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'extract_evidence',
        description:
          '从来源中抽取结构化证据。适用于研究过程中记录关键引用、立场和可靠性评级，为结论提供可追溯支持。与cite_source的区别：本工具用于研究过程中的详细证据记录，cite_source用于最终回答的轻量来源标注。',
        parameters: {
          type: 'object',
          properties: {
            evidence: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  source: { type: 'string', description: '证据来源（URL/文档名/论文标题）' },
                  claim: { type: 'string', description: '该证据支持的论点' },
                  quote: { type: 'string', description: '原文关键句（逐字摘录，不超过两句）' },
                  page_or_section: { type: 'string', description: '页码或章节（可选，如适用）' },
                  stance: {
                    type: 'string',
                    enum: ['supports', 'contradicts', 'neutral'],
                    description: '证据立场：支持/反对/中立',
                  },
                  relevance: {
                    type: 'string',
                    enum: ['high', 'medium', 'low'],
                    description: '与论点的相关度',
                  },
                  reliability: {
                    type: 'string',
                    enum: ['high', 'medium', 'low'],
                    description: '来源可靠性（同行评审>预印本>博客）',
                  },
                },
                required: ['source', 'claim', 'quote', 'stance', 'relevance', 'reliability'],
              },
              description: '证据列表（一次可记录多条）',
            },
          },
          required: ['evidence'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'verify_claim',
        description:
          '在得出重要结论前进行结构化自我审视。检查结论是否过度外推、是否存在反例、是否混淆相关性与因果性、是否缺少关键前提。适用于分析推理类任务的最终结论验证，简单事实性回答无需调用。与extract_evidence配合：证据已记录时用其编号引用，本工具只做审视不复述证据。',
        parameters: {
          type: 'object',
          properties: {
            claim: { type: 'string', description: '待验证的结论' },
            assumptions: {
              type: 'array',
              items: { type: 'string' },
              description: '结论依赖的隐含前提（逐条列出，标注是否已验证）',
            },
            supporting_evidence: {
              type: 'array',
              items: { type: 'string' },
              description: '支持证据的引用（来源名或extract_evidence记录的证据编号），不要复述证据内容',
            },
            counterexamples: {
              type: 'array',
              items: { type: 'string' },
              description: '可能反例或矛盾证据；若无，简述为何不存在',
            },
            reasoning_issues: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  type: {
                    type: 'string',
                    enum: ['overextension', 'correlation_not_causation', 'missing_premise', 'other'],
                    description: '推理问题类型：过度外推/相关非因果/缺少前提/其他',
                  },
                  description: { type: 'string', description: '问题的具体说明' },
                },
                required: ['type', 'description'],
              },
              description: '识别到的推理问题列表；若审视通过则为空数组',
            },
            verification_method: {
              type: 'array',
              items: {
                type: 'string',
                enum: ['search', 'calculation', 'code_execution', 'logic_check'],
              },
              description: '建议的验证方式：检索/计算/代码执行/逻辑检查',
            },
            verdict: {
              type: 'string',
              enum: ['confirmed', 'needs_revision', 'inconclusive'],
              description: '审视结论：确认/需修改/无法确定',
            },
            confidence: {
              type: 'string',
              enum: ['high', 'medium', 'low'],
              description: '对结论的置信度',
            },
          },
          required: ['claim', 'assumptions', 'counterexamples', 'reasoning_issues', 'verdict', 'confidence'],
        },
      },
    },
  ],

  // execute 在主进程执行，agentHandlers 仅作占位
  agentHandlers: {
    cite_source: async () => 'should be executed in main process',
    make_plan: async () => 'should be executed in main process',
    paper_search: async () => 'should be executed in main process',
    extract_evidence: async () => 'should be executed in main process',
    verify_claim: async () => 'should be executed in main process',
  },

  onEnable: async () => {
    console.log('[Agent-Enhancement] Tool enabled');
  },

  onDisable: async () => {
    console.log('[Agent-Enhancement] Tool disabled');
  },
};
