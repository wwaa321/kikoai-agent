/**
 * 能力中心 - 渲染进程工具定义
 *
 * 将能力中心注册为 Toolbox 的一个扩展工具，
 * 与 memo、pomodoro 等工具同级。
 *
 * 关键设计：
 * - sidebar: 有自己的侧边栏入口（能力管理页面）
 * - agentFunctions: 只暴露 capability_discover 和 capability_execute 两个函数
 * - agentHandlers: 通过 IPC 调用主进程的 CapabilityRegistry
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

  agentFunctions: [
    {
      type: 'function',
      function: {
        name: 'capability_discover',
        description:
          '发现并查找可用的外部能力。当用户的请求可能需要调用外部服务（如天气查询、翻译、股票查询等）时，先调用此函数查找匹配的能力，获取能力的输入参数定义，再调用 capability_execute 执行。',
        parameters: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description: '描述用户意图的关键词或短语，如"天气查询"、"翻译"、"股票"',
            },
            category: {
              type: 'string',
              enum: ['information', 'content', 'system', 'external'],
              description: '可选：按分类过滤能力',
            },
          },
          required: ['query'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'capability_execute',
        description:
          '执行已发现的外部能力。必须先通过 capability_discover 或 capability_list 获取能力 ID 和参数定义，然后调用此函数执行。★ 建议首次执行某能力前先调用 capability_preflight 进行预检，避免因认证未配置或参数缺失导致必然失败的执行。失败时会返回结构化 JSON 错误信息，包含 error_type / action_target / retryable / retry_after / suggestion 字段。',
        parameters: {
          type: 'object',
          properties: {
            id: {
              type: 'string',
              description: '能力 ID，由 capability_discover 或 capability_list 返回',
            },
            args: {
              type: 'object',
              description: '能力输入参数，需符合该能力的 inputSchema 定义',
            },
          },
          required: ['id', 'args'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'capability_list',
        description:
          '列出所有已启用的能力概览（不含完整 inputSchema）。当不确定用户意图属于哪个能力、或想浏览可用能力时调用，比 capability_discover 更适合"先看全貌再决策"的场景。返回中包含每个能力的认证状态与可执行状态，便于挑选可直接执行的能力。',
        parameters: {
          type: 'object',
          properties: {
            category: {
              type: 'string',
              enum: ['information', 'content', 'system', 'external'],
              description: '可选：按分类过滤能力',
            },
          },
          required: [],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'capability_preflight',
        description:
          '执行能力前的预检接口。在调用 capability_execute 前使用，避免因认证未配置、参数缺失等问题导致必然失败的执行。建议首次执行某能力前都先调用此接口。返回结构化 JSON，包含 canExecute / checks / recommendation。',
        parameters: {
          type: 'object',
          properties: {
            id: {
              type: 'string',
              description: '能力 ID（必填）',
            },
            args: {
              type: 'object',
              description: '可选：预填参数，用于检查参数完整性。不传则只检查认证与配置状态，不检查参数。',
            },
            checkConnectivity: {
              type: 'boolean',
              description: '可选：是否进行连通性测试（发起一次真实请求）。默认 false，仅校验配置。设置为 true 会消耗一次 API 调用配额，仅建议在认证已配置且参数完整时使用。',
            },
          },
          required: ['id'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'capability_create',
        description:
          '创建并注册一个新的外部能力。当用户希望注册新能力时调用此函数。需要提供完整的 Manifest 配置，包括能力ID、名称、执行器配置、输入参数定义等。如果用户提供的信息不完整，请先追问再调用。',
        parameters: {
          type: 'object',
          properties: {
            manifest: {
              type: 'object',
              description: '完整的 CapabilityManifest 对象',
              properties: {
                id: {
                  type: 'string',
                  description: '能力唯一标识，小写英文+下划线，如 weather、text_translate',
                },
                name: {
                  type: 'string',
                  description: '能力显示名称，如 "天气查询"',
                },
                description: {
                  type: 'string',
                  description: '能力功能描述',
                },
                category: {
                  type: 'string',
                  enum: ['information', 'content', 'system', 'external'],
                  description: '能力分类',
                },
                tags: {
                  type: 'array',
                  items: { type: 'string' },
                  description: '标签数组，用于搜索匹配',
                },
                executor: {
                  type: 'object',
                  description: '执行器配置',
                  properties: {
                    type: { type: 'string', enum: ['http'], description: '执行器类型' },
                    url: { type: 'string', description: 'API URL，支持 {{变量}} 插值' },
                    method: {
                      type: 'string',
                      enum: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'],
                      description: 'HTTP 方法',
                    },
                    headers: { type: 'object', description: '请求头' },
                    queryParams: { type: 'object', description: '查询参数，支持 {{变量}} 插值' },
                    body: { type: 'string', description: '请求体模板，支持 {{变量}} 插值' },
                    auth: {
                      type: 'object',
                      description: '认证配置',
                      properties: {
                        type: { type: 'string', enum: ['bearer', 'basic', 'api_key'] },
                        token: { type: 'string' },
                        headerName: { type: 'string' },
                        username: { type: 'string' },
                        password: { type: 'string' },
                      },
                    },
                    timeout: { type: 'number', description: '超时毫秒数' },
                    retries: { type: 'number', description: '重试次数' },
                  },
                  required: ['type', 'url', 'method'],
                },
                agentUsage: {
                  type: 'string',
                  description: 'Agent 使用说明：描述什么场景下应使用此能力',
                },
                inputSchema: {
                  type: 'object',
                  description: '输入参数 JSON Schema',
                },
                outputSchema: {
                  type: 'object',
                  description: '输出结果 JSON Schema（可选）',
                },
                examples: {
                  type: 'array',
                  description: '使用示例',
                  items: {
                    type: 'object',
                    properties: {
                      user: { type: 'string', description: '用户可能说的话' },
                      args: { type: 'object', description: '对应的输入参数' },
                    },
                  },
                },
              },
              required: ['id', 'name', 'description', 'category', 'executor', 'agentUsage', 'inputSchema'],
            },
          },
          required: ['manifest'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'capability_update',
        description:
          '修改已注册的外部能力。只需提供要修改的字段，未提供的字段保持不变。能力 ID 不可修改。',
        parameters: {
          type: 'object',
          properties: {
            id: {
              type: 'string',
              description: '要修改的能力 ID',
            },
            updates: {
              type: 'object',
              description: '要修改的字段（只需提供需要变更的部分）',
              properties: {
                name: { type: 'string', description: '能力显示名称' },
                description: { type: 'string', description: '能力功能描述' },
                category: {
                  type: 'string',
                  enum: ['information', 'content', 'system', 'external'],
                  description: '能力分类',
                },
                tags: {
                  type: 'array',
                  items: { type: 'string' },
                  description: '标签数组',
                },
                executor: {
                  type: 'object',
                  description: '执行器配置（完整替换）',
                },
                agentUsage: { type: 'string', description: 'Agent 使用说明' },
                inputSchema: { type: 'object', description: '输入参数 JSON Schema' },
                outputSchema: { type: 'object', description: '输出结果 JSON Schema' },
                examples: {
                  type: 'array',
                  description: '使用示例',
                },
              },
            },
          },
          required: ['id', 'updates'],
        },
      },
    },
  ],

  agentHandlers: {
    /**
     * 能力发现：根据关键词搜索匹配的能力
     * 委托给主进程 CapabilityRegistry 执行
     * ★ 返回结果包含 authStatus 与 readiness 字段，让 Agent 在执行前即可了解配置状态
     */
    capability_discover: async (args: { query: string; category?: string }) => {
      try {
        const result = await window.electron.capability.discover(args.query, args.category);
        if (!result.found) return result.message || '未找到匹配的能力';
        if (!result.capabilities || result.capabilities.length === 0) return `未找到与「${args.query}」相关的能力`;

        // 格式化多个匹配结果
        const caps = result.capabilities;
        const parts: string[] = [`找到 ${caps.length} 个匹配的能力：`];

        for (let i = 0; i < caps.length; i++) {
          const cap = caps[i];
          parts.push(`\n【${i + 1}】${cap.name} (${cap.id})`);
          parts.push(`  描述: ${cap.description}`);
          parts.push(`  使用说明: ${cap.agentUsage}`);

          // ★ 新增：配置状态展示
          const auth = cap.authStatus;
          if (auth?.required) {
            if (auth.configured) {
              parts.push(`  认证: ✓ 已配置 (${auth.type})`);
            } else {
              parts.push(`  认证: ✗ 未配置 (${auth.type}，缺少 ${auth.missingFields?.join(', ')})`);
              parts.push(`  ⚠ 此能力暂不可执行，需用户在能力中心 UI 填写真实 API Key / Token`);
            }
          } else {
            parts.push(`  认证: 无需认证`);
          }

          const rdy = cap.readiness;
          if (rdy) {
            if (!rdy.readyToExecute) {
              parts.push(`  可执行状态: ✗ 配置未完成 (${rdy.issues.join('; ')})`);
            } else if (rdy.issues.length > 0) {
              parts.push(`  可执行状态: ⚠ 可执行但有提示 (${rdy.issues.join('; ')})`);
            } else {
              parts.push(`  可执行状态: ✓ 可直接执行`);
            }
          }

          parts.push(`  输入参数: ${JSON.stringify(cap.inputSchema)}`);
        }

        if (caps.length === 1) {
          parts.push(`\n请使用 capability_execute 执行此能力，传入 id="${caps[0].id}" 和对应的 args。`);
          parts.push(`★ 首次执行建议先调用 capability_preflight 进行预检。`);
        } else {
          parts.push('\n请根据用户意图选择最合适的能力，使用 capability_execute 执行，传入对应的 id 和 args。');
          parts.push('★ 首次执行建议先调用 capability_preflight 进行预检。');
        }

        return parts.join('\n');
      } catch (err: any) {
        return `能力发现失败: ${err.message}`;
      }
    },

    /**
     * 能力执行：根据能力 ID 和参数执行能力
     * 委托给主进程 CapabilityRegistry 执行
     */
    capability_execute: async (args: { id: string; args: Record<string, any> }) => {
      try {
        const result = await window.electron.capability.execute(args.id, args.args || {});
        return result;
      } catch (err: any) {
        return `能力执行失败: ${err.message}`;
      }
    },

    /**
     * 能力列表：浏览全部已启用的能力概览
     * 委托给主进程 CapabilityRegistry.listCapabilitiesBrief 执行
     * 返回含认证状态与可执行状态的轻量概览
     */
    capability_list: async (args: { category?: string }) => {
      try {
        // 渲染进程通过 capability.listBrief IPC 调用主进程
        const list = await window.electron.capability.listBrief(args.category);
        if (!list || list.length === 0) {
          return '当前没有任何已启用的能力。请提醒用户在能力中心注册或启用能力。';
        }

        const parts: string[] = [`共 ${list.length} 个已启用能力：`];
        for (const cap of list) {
          const statusIcon = !cap.readiness.readyToExecute
            ? '✗'
            : cap.readiness.issues.length > 0
            ? '⚠'
            : '✓';

          parts.push(`\n${statusIcon} ${cap.name} (${cap.id}) — ${cap.category}`);
          parts.push(`   描述: ${cap.description}`);
          parts.push(`   场景: ${cap.agentUsage}`);
          if (cap.tags && cap.tags.length > 0) {
            parts.push(`   标签: ${cap.tags.join(', ')}`);
          }
          if (cap.authStatus?.required) {
            if (cap.authStatus.configured) {
              parts.push(`   认证: ✓ 已配置 (${cap.authStatus.type})`);
            } else {
              parts.push(`   认证: ✗ 未配置 (${cap.authStatus.type}，缺少 ${cap.authStatus.missingFields?.join(', ')})`);
            }
          } else {
            parts.push(`   认证: 无需认证`);
          }
          if (!cap.readiness.readyToExecute) {
            parts.push(`   ⚠ 不可执行: ${cap.readiness.issues.join('; ')}`);
          } else if (cap.readiness.issues.length > 0) {
            parts.push(`   ⚠ 提示: ${cap.readiness.issues.join('; ')}`);
          }
        }
        parts.push('\n如需查看某能力的完整参数定义，请调用 capability_discover 用其 id 或 name 作为 query。');
        parts.push('★ 首次执行某能力前建议先调用 capability_preflight 进行预检。');
        return parts.join('\n');
      } catch (err: any) {
        return `能力列表查询失败: ${err.message}`;
      }
    },

    /**
     * 能力预检：执行前的预检接口
     * 委托给主进程 CapabilityRegistry 执行（直接复用 execute 逻辑做参数校验，认证与参数检查在主进程实现）
     *
     * 注意：当前实现是渲染进程的简化版预检，主进程的 capability_preflight（capability-agent-tools.ts）
     * 提供完整的结构化预检结果，Agent 实际调用走的是主进程版本。
     */
    capability_preflight: async (args: { id: string; args?: Record<string, any>; checkConnectivity?: boolean }) => {
      try {
        // 渲染进程无直接 preflight IPC，复用 capability:get 获取能力信息做基础检查
        const capResult = await window.electron.capability.get(args.id);
        if (!capResult.success) {
          return JSON.stringify({
            canExecute: false,
            error: capResult.error || '能力不存在',
            recommendation: '请重新调用 capability_discover 查找可用能力',
          });
        }
        // 渲染进程仅返回提示，实际预检由主进程 capability_preflight 工具完成
        return JSON.stringify({
          canExecute: true,
          note: '渲染进程预检仅做能力存在性校验，Agent 走主进程 capability_preflight 工具获得完整预检结果',
          capability: { id: args.id, name: capResult.data?.name },
        });
      } catch (err: any) {
        return `能力预检失败: ${err.message}`;
      }
    },

    /**
     * 能力创建：注册新的外部能力
     * 委托给主进程 CapabilityRegistry 执行
     */
    capability_create: async (args: { manifest: any }) => {
      try {
        const result = await window.electron.capability.create(args.manifest);
        return result;
      } catch (err: any) {
        return `能力注册失败: ${err.message}`;
      }
    },

    /**
     * 能力修改：更新已有能力的部分字段
     * 委托给主进程 CapabilityRegistry 执行
     */
    capability_update: async (args: { id: string; updates: any }) => {
      try {
        const result = await window.electron.capability.update(args.id, args.updates);
        if (result.success) {
          return `能力「${args.id}」修改成功！已更新字段: ${Object.keys(args.updates).join(', ')}`;
        }
        return `能力修改失败: ${result.error}`;
      } catch (err: any) {
        return `能力修改失败: ${err.message}`;
      }
    },
  },

  onEnable: async () => {
    console.log('[CapabilityCenter] Tool enabled');
  },

  onDisable: async () => {
    console.log('[CapabilityCenter] Tool disabled');
  },
};
