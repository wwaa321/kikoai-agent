/**
 * 能力中心 - Agent 工具定义
 *
 * 注册到 DynamicAgentToolRegistry 的两个 Agent 工具：
 * - capability_discover: 渐进式发现，根据用户意图查找匹配的能力
 * - capability_execute: 执行已发现的能力
 *
 * 这两个工具是 Agent 唯一可见的能力中心接口，
 * 注册的能力数量增长不会增加 Agent 上下文。
 */

import type { AgentTool } from '../agent-tools';
import { capabilityRegistry, computeAuthStatus, computeReadiness } from '../capability-registry';
import { collectTemplateVariables, isAuthPlaceholder } from '../capability-executor-http';
import type { CapabilityCategory, CapabilityManifest } from '../capability-types';
import { cacheCapabilityExecutionKnowledge } from './capability-agent-knowledge';

/** capability_discover - 发现并查找可用的外部能力 */
const capabilityDiscoverTool: AgentTool = {
  definition: {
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
  execute: async (args, db) => {
    try {
      const result = await capabilityRegistry.discover(
        db,
        args.query,
        args.category as CapabilityCategory | undefined
      );

      if (!result.found) {
        return result.message || '未找到匹配的能力';
      }

      // ★ 缓存执行规范知识，供下次 Agent 迭代时注入 system prompt
      // 现已包含 authStatus 与 readiness 字段
      cacheCapabilityExecutionKnowledge(result.capabilities!);

      // 格式化多个匹配结果
      const caps = result.capabilities!;
      const parts: string[] = [`找到 ${caps.length} 个匹配的能力：`];

      for (let i = 0; i < caps.length; i++) {
        const cap = caps[i];
        parts.push(`\n【${i + 1}】${cap.name} (${cap.id})`);
        parts.push(`  描述: ${cap.description}`);
        parts.push(`  分类: ${cap.category}`);
        parts.push(`  使用说明: ${cap.agentUsage}`);

        // ★ 新增：配置状态展示（让 Agent 在执行前即可了解此能力是否可立即执行）
        const auth = cap.authStatus;
        if (auth.required) {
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
        if (!rdy.readyToExecute) {
          parts.push(`  可执行状态: ✗ 配置未完成 (${rdy.issues.join('; ')})`);
          parts.push(`  → 建议先调用 capability_preflight 检查具体问题，或告知用户补全配置后再执行`);
        } else if (rdy.issues.length > 0) {
          parts.push(`  可执行状态: ⚠ 可执行但有提示 (${rdy.issues.join('; ')})`);
        } else {
          parts.push(`  可执行状态: ✓ 可直接执行`);
        }

        // ★ 优化：将 JSON Schema 转为更清晰的参数说明
        parts.push(`  输入参数:`);
        if (cap.inputSchema && cap.inputSchema.properties) {
          const required = cap.inputSchema.required || [];
          for (const [key, schema] of Object.entries(cap.inputSchema.properties)) {
            const s = schema as any;
            const requiredMark = required.includes(key) ? '（必填）' : '（可选）';
            const typeDesc = s.type || '未知类型';
            const desc = s.description ? ` — ${s.description}` : '';
            parts.push(`    - ${key}: ${typeDesc}${requiredMark}${desc}`);
          }

          // ★ 新增：生成具体的调用示例
          if (required.length > 0) {
            const exampleArgs = required.map(k => {
              const propSchema = cap.inputSchema.properties[k] as any;
              // 根据类型生成示例值
              if (propSchema.type === 'string') return `${k}: "示例值"`;
              if (propSchema.type === 'number') return `${k}: 0`;
              if (propSchema.type === 'boolean') return `${k}: true`;
              return `${k}: "值"`;
            }).join(', ');
            parts.push(`  调用格式: capability_execute({ id: "${cap.id}", args: { ${exampleArgs} } })`);
          }
        } else {
          parts.push(`    无参数`);
        }

        // 保留原始示例作为参考
        if (cap.examples && cap.examples.length > 0) {
          const example = cap.examples[0];
          parts.push(`  用户示例: "${example.user}" → args: ${JSON.stringify(example.args)}`);
        }
      }

      if (caps.length === 1) {
        parts.push(`\n请使用 capability_execute 执行此能力，传入正确的 id 和 args。`);
        parts.push(`注意：args 对象的 key 必须与上面列出的参数名（英文 ID）完全一致。`);
        parts.push(`★ 首次执行建议先调用 capability_preflight 进行预检。`);
      } else {
        parts.push('\n请根据用户意图选择最合适的能力，使用 capability_execute 执行。');
        parts.push('注意：args 对象的 key 必须与所选能力的参数名完全一致。');
        parts.push('★ 首次执行建议先调用 capability_preflight 进行预检。');
      }

      return parts.join('\n');
    } catch (err: any) {
      return `能力发现失败: ${err.message}`;
    }
  },
};

/** capability_execute - 执行已发现的外部能力 */
const capabilityExecuteTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'capability_execute',
      description:
        '执行已发现的外部能力。必须先通过 capability_discover 获取能力 ID 和参数定义，然后调用此函数执行。★ 建议首次执行某能力前先调用 capability_preflight 进行预检，避免因认证未配置或参数缺失导致必然失败的执行。',
      parameters: {
        type: 'object',
        properties: {
          id: {
            type: 'string',
            description: '能力 ID，由 capability_discover 返回',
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
  execute: async (args, db) => {
    try {
      if (!args.id) {
        return '缺少能力 ID，请先通过 capability_discover 或 capability_list 获取能力 ID';
      }

      const result = await capabilityRegistry.execute(db, args.id, args.args || {});

      if (!result.success) {
        // ★ D1: 错误返回升级为结构化 JSON
        // 同时保留人可读前缀，让不同 LLM 都能灵活处理
        const error = result.error || '';
        let errorType = 'unknown';
        let actionTarget: 'user' | 'agent' | 'system' = 'agent';
        let retryable = false;
        let retryAfter: 'immediate' | 'user_config' | 'delay' | 'never' = 'never';

        // 分类错误类型并确定行动方/可重试性
        if (error.includes('认证信息未配置') || error.includes('API_KEY') ||
            error.includes('TOKEN') || error.includes('PASSWORD') || error.includes('SECRET')) {
          errorType = 'auth_missing';
          actionTarget = 'user';
          retryable = false;
          retryAfter = 'user_config';
        } else if (error.includes('缺少必需的业务参数') || error.includes('缺少必需参数') || error.includes('参数类型错误')) {
          errorType = 'invalid_args';
          actionTarget = 'agent';
          retryable = true;
          retryAfter = 'immediate';
        } else if (error.includes('HTTP 401') || error.includes('HTTP 403')) {
          errorType = 'auth_failed';
          actionTarget = 'user';
          retryable = false;
          retryAfter = 'user_config';
        } else if (error.includes('HTTP 400')) {
          errorType = 'bad_request';
          actionTarget = 'agent';
          retryable = true;
          retryAfter = 'immediate';
        } else if (error.includes('HTTP 404')) {
          errorType = 'not_found';
          actionTarget = 'user';
          retryable = false;
          retryAfter = 'never';
        } else if (error.includes('HTTP 5')) {
          errorType = 'server_error';
          actionTarget = 'system';
          retryable = true;
          retryAfter = 'delay';
        } else if (error.includes('超时') || error.includes('timeout')) {
          errorType = 'timeout';
          actionTarget = 'system';
          retryable = true;
          retryAfter = 'delay';
        } else if (error.includes('能力不存在') || error.includes('能力已禁用')) {
          errorType = 'capability_error';
          actionTarget = 'agent';
          retryable = false;
          retryAfter = 'never';
        } else if (error.includes('网络错误')) {
          errorType = 'network_error';
          actionTarget = 'system';
          retryable = true;
          retryAfter = 'delay';
        }

        const actionHint = buildActionSuggestion(errorType);
        const structured = {
          success: false,
          error_type: errorType,
          error_message: error,
          action_target: actionTarget,           // user: 需用户操作 / agent: Agent 可自处理 / system: 系统问题
          retryable,                              // 是否可重试
          retry_after: retryAfter,                // immediate: 立即可重试 / user_config: 用户配置后 / delay: 延迟 / never: 不可重试
          suggestion: actionHint,
        };

        // 返回格式：人可读前缀 + 结构化 JSON 块
        // 不同 LLM 解析能力差异大，双格式让 Agent 灵活选择
        return `能力执行失败 [${errorType}]: ${error}\n建议: ${actionHint}\n` +
               `--- 结构化错误信息 ---\n${JSON.stringify(structured, null, 2)}`;
      }

      // 返回执行结果（成功时保留字符串格式，符合现有 Agent prompt 习惯）
      return `能力执行成功，结果: ${JSON.stringify(result.data, null, 2)}`;
    } catch (err: any) {
      return `能力执行异常: ${err.message}`;
    }
  },
};

/**
 * 根据错误类型生成行动建议（人可读）
 * 用于 capability_execute 失败时返回给 Agent 的 suggestion 字段
 */
function buildActionSuggestion(errorType: string): string {
  const map: Record<string, string> = {
    auth_missing: '需用户在能力中心 UI 填写 API Key / Token，不要修改能力配置或调整 args',
    invalid_args: '检查参数名（英文 ID）与类型是否与 capability_discover 返回的参数定义一致',
    auth_failed: '认证失败，可能是 API Key 无效或过期，需用户检查认证信息',
    bad_request: '请求参数可能有误，检查参数格式和值是否符合 API 要求',
    not_found: 'API URL 不正确，需用户确认接口地址',
    server_error: '服务端错误，建议稍后重试，不要修改能力配置',
    timeout: '请求超时，建议稍后重试，不要修改能力配置',
    network_error: '网络连接问题，建议稍后重试',
    capability_error: '能力状态异常，请重新调用 capability_discover 或 capability_list 查找可用能力',
    unknown: '未知错误，请查看 error_message 详细信息',
  };
  return map[errorType] || map.unknown;
}

/** capability_create - 创建并注册新的外部能力 */
const capabilityCreateTool: AgentTool = {
  definition: {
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
                  type: { type: 'string', enum: ['http'], description: '执行器类型，当前仅支持 http' },
                  url: { type: 'string', description: 'API URL，支持 {{变量}} 插值' },
                  method: {
                    type: 'string',
                    enum: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'],
                    description: 'HTTP 方法',
                  },
                  headers: {
                    type: 'object',
                    description: '请求头，如 {"Content-Type": "application/json"}',
                  },
                  queryParams: {
                    type: 'object',
                    description: 'URL 查询参数，值支持 {{变量}} 插值',
                  },
                  body: {
                    type: 'string',
                    description: '请求体模板，支持 {{变量}} 插值',
                  },
                  auth: {
                    type: 'object',
                    description: '认证配置',
                    properties: {
                      type: {
                        type: 'string',
                        enum: ['bearer', 'basic', 'api_key'],
                        description: '认证方式',
                      },
                      token: { type: 'string', description: 'Bearer Token 或 API Key 值' },
                      headerName: { type: 'string', description: 'api_key 模式下的 Header 名称' },
                      username: { type: 'string', description: 'basic 认证用户名' },
                      password: { type: 'string', description: 'basic 认证密码' },
                    },
                  },
                  timeout: { type: 'number', description: '超时毫秒数，默认 10000' },
                  retries: { type: 'number', description: '重试次数，默认 0' },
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
  execute: async (args, db) => {
    try {
      let manifest = args.manifest;

      // LLM 有时将 manifest 参数序列化为字符串而非对象，需要兼容处理
      if (typeof manifest === 'string') {
        try {
          manifest = JSON.parse(manifest);
        } catch {
          return 'manifest 参数格式错误：无法解析为 JSON 对象，请确保传入的是有效的 JSON';
        }
      }

      if (!manifest || !manifest.id || !manifest.name) {
        return '缺少必要字段：id、name 为必填项，请提供完整的能力信息';
      }

      // 补全默认值，确保 Manifest 完整
      const fullManifest: CapabilityManifest = {
        id: manifest.id,
        version: manifest.version || '1.0.0',
        name: manifest.name,
        description: manifest.description || '',
        category: manifest.category || 'external',
        tags: manifest.tags || [],
        enabled: true,
        isPremium: false,
        permissions: manifest.permissions || [],
        executor: manifest.executor,
        agentUsage: manifest.agentUsage || '',
        inputSchema: manifest.inputSchema || { type: 'object', properties: {} },
        outputSchema: manifest.outputSchema,
        examples: manifest.examples,
        source: 'user',
      };

      // ★ 注册时校验：确保 required 声明与执行器模板变量一致（语义契约见下）
      //   执行器中 required 的语义：undefined → 全部模板变量视为必填（保守默认）；
      //   显式数组（含空数组）→ 严格按声明执行。若 Agent 漏写 required，
      //   会导致「可选参数」被 fallback 成必填（历史 bug 场景），因此注册时自动补全并引导修正
      let requiredAutoFilled = false;
      let undeclaredVars: string[] = [];
      if (fullManifest.executor && fullManifest.executor.type === 'http') {
        // 收集 executor 配置中的全部业务模板变量（排除认证占位符——
        // 认证占位符由 auth 配置注入上下文，不属于业务参数，不应进入 required）
        const templateVars = collectTemplateVariables(fullManifest.executor).filter(
          v => !isAuthPlaceholder(v)
        );

        if (templateVars.length > 0) {
          // 检查模板变量是否都在 inputSchema.properties 中声明
          // 未声明的变量不会出现在 capability_discover 的参数列表中，
          // 调用方无从得知需要传参，执行时大概率报「缺少必填参数」
          const declaredProps = fullManifest.inputSchema?.properties
            ? Object.keys(fullManifest.inputSchema.properties)
            : [];
          undeclaredVars = templateVars.filter(v => !declaredProps.includes(v));

          // required 缺失 → 自动补全为全部业务模板变量（保守默认：全必填），
          // 并在注册反馈中引导 Agent 显式声明可选参数
          if (!fullManifest.inputSchema?.required) {
            fullManifest.inputSchema = {
              ...fullManifest.inputSchema,
              required: templateVars,
            };
            requiredAutoFilled = true;
          }
        }
      }

      const result = await capabilityRegistry.createCapability(db, fullManifest);

      if (!result.success) {
        return `能力注册失败: ${result.error}`;
      }

      // 构建成功反馈
      const parts = [`能力「${fullManifest.name}」(${fullManifest.id}) 注册成功！`];

      // ★ 注册校验反馈：引导 Agent 显式声明 required，避免执行时可选参数被误判为必填
      if (requiredAutoFilled) {
        parts.push(
          `\n⚠️ inputSchema.required 未声明，已自动补全为: [${fullManifest.inputSchema!.required!.join(', ')}]（全部模板变量视为必填）。`,
          '如有可选参数，请调用 capability_update 将其从 required 数组中移除；若全部参数可选，请将 required 设为空数组 []。'
        );
      }
      if (undeclaredVars.length > 0) {
        parts.push(
          `\n⚠️ 执行器模板引用了未在 inputSchema.properties 中声明的变量: ${undeclaredVars.join(', ')}。`,
          '这些变量不会出现在 capability_discover 的参数列表中，调用方无法得知需要传参，执行时将报「缺少必填参数」。请在 properties 中补充定义。'
        );
      }

      // 检查是否有需要用户补充的认证占位符
      const executorJson = JSON.stringify(fullManifest.executor);
      const placeholderMatches = executorJson.match(/\{\{(\w+)\}\}/g);
      if (placeholderMatches) {
        parts.push(
          `\n⚠️ 检测到执行器配置中存在占位符: ${placeholderMatches.join(', ')}`,
          '请在能力中心页面补充真实的 API Key / Token 等认证信息。'
        );
      }

      parts.push('你可以在能力中心页面查看和管理此能力。');

      return parts.join('\n');
    } catch (err: any) {
      return `能力注册异常: ${err.message}`;
    }
  },
};

/** capability_update - 修改已注册的外部能力 */
const capabilityUpdateTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'capability_update',
      description:
        '修改已注册的外部能力。当用户希望调整已有能力的配置（如修改 URL、参数、认证方式等）时调用此函数。只需提供要修改的字段，未提供的字段保持不变。注意：能力 ID 不可修改。',
      parameters: {
        type: 'object',
        properties: {
          id: {
            type: 'string',
            description: '要修改的能力 ID（必填，不可更改）',
          },
          updates: {
            type: 'object',
            description: '要修改的字段（只需提供需要变更的部分，未提供的字段保持不变）',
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
                description: '执行器配置（完整替换，需提供完整的执行器配置）',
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
              },
              agentUsage: { type: 'string', description: 'Agent 使用说明' },
              inputSchema: { type: 'object', description: '输入参数 JSON Schema' },
              outputSchema: { type: 'object', description: '输出结果 JSON Schema' },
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
          },
        },
        required: ['id', 'updates'],
      },
    },
  },
  execute: async (args, db) => {
    try {
      if (!args.id) {
        return '缺少能力 ID，请提供要修改的能力 ID';
      }
      if (!args.updates || typeof args.updates !== 'object') {
        return '缺少更新内容，请提供 updates 对象';
      }

      // 兼容 LLM 将 updates 序列化为字符串的情况
      let updates = args.updates;
      if (typeof updates === 'string') {
        try {
          updates = JSON.parse(updates);
        } catch {
          return 'updates 参数格式错误：无法解析为 JSON 对象';
        }
      }

      // 不允许通过 updates 修改 ID
      delete updates.id;

      // ★ 更新时校验：与 capability_create 同款 required 语义保障
      //   背景：updateCapability 为浅合并，传入的新 inputSchema 会完整替换原字段，
      //   漏写 required 会把原有必填声明误清空（覆盖为 undefined → 执行器保守全必填）
      //   处理优先级：
      //   1. 新 inputSchema 显式声明了 required（含空数组）→ 尊重，不动
      //   2. 新 inputSchema 漏写 required 且原能力声明过 → 继承原声明（过滤新 properties 中已移除的 key）
      //   3. 双方都未声明 → 自动补全为全部业务模板变量（与 create 一致）
      //   4. 只更新 executor 且原能力未声明 required → 同样自动补全，防止新占位符触发保守全必填
      const existing = await capabilityRegistry.getCapability(db, args.id);
      if (!existing) {
        return `能力修改失败: 能力不存在: ${args.id}`;
      }

      let requiredAutoFilled = false;  // required 缺失 → 自动补全为全部模板变量
      let requiredInherited = false;   // 新 inputSchema 漏写 required → 继承原能力声明
      let appliedRequired: string[] | null = null; // 记录最终写入的 required，用于反馈
      let undeclaredVars: string[] = [];

      if (updates.executor || updates.inputSchema) {
        // 计算合并后的 executor / inputSchema（模拟 updateCapability 的浅合并结果）
        const mergedExecutor = updates.executor || existing.executor;
        const mergedInputSchema = updates.inputSchema || existing.inputSchema;

        if (mergedExecutor.type === 'http') {
          // 收集合并后执行器的业务模板变量（排除认证占位符——不属于业务参数）
          const templateVars = collectTemplateVariables(mergedExecutor).filter(
            v => !isAuthPlaceholder(v)
          );

          // 检查模板变量是否都在合并后 properties 中声明
          // 未声明的变量不会出现在 capability_discover 参数列表中，执行时将报「缺少必填参数」
          const declaredProps = mergedInputSchema?.properties
            ? Object.keys(mergedInputSchema.properties)
            : [];
          undeclaredVars = templateVars.filter(v => !declaredProps.includes(v));

          if (templateVars.length > 0) {
            if (updates.inputSchema && updates.inputSchema.required === undefined) {
              // 新 inputSchema 漏写 required：原能力声明过（含空数组=全可选）→ 继承并过滤已移除属性；
              // 原能力也未声明 → 自动补全
              const existingRequired = existing.inputSchema?.required;
              if (existingRequired !== undefined) {
                appliedRequired = existingRequired.filter(k => declaredProps.includes(k));
                requiredInherited = true;
              } else {
                appliedRequired = templateVars;
                requiredAutoFilled = true;
              }
              updates.inputSchema = { ...updates.inputSchema, required: appliedRequired };
            } else if (!updates.inputSchema && existing.inputSchema?.required === undefined) {
              // 只更新 executor 且原能力未声明 required → 自动补全，防止新占位符触发保守全必填 fallback
              appliedRequired = templateVars;
              requiredAutoFilled = true;
              updates.inputSchema = { ...existing.inputSchema, required: appliedRequired };
            }
          }
        }
      }

      const result = await capabilityRegistry.updateCapability(db, args.id, updates);

      if (!result.success) {
        return `能力修改失败: ${result.error}`;
      }

      // 构建修改反馈
      const updatedFields = Object.keys(updates);
      const parts = [`能力「${args.id}」修改成功！已更新字段: ${updatedFields.join(', ')}`];

      // ★ 更新校验反馈：引导 Agent 显式声明 required，防止必填声明被静默覆盖
      if (requiredInherited) {
        parts.push(
          `\n⚠️ 新 inputSchema 未声明 required，已继承原能力的必填声明: [${appliedRequired!.join(', ')}]（已过滤新 properties 中移除的参数）。`,
          '如需调整必填/可选，请再次调用 capability_update 并在 inputSchema.required 中显式传入完整数组（全部可选请传 []）。'
        );
      }
      if (requiredAutoFilled) {
        parts.push(
          `\n⚠️ inputSchema.required 未声明，已自动补全为: [${appliedRequired!.join(', ')}]（全部模板变量视为必填）。`,
          '如有可选参数，请调用 capability_update 将其从 required 数组中移除；若全部参数可选，请将 required 设为空数组 []。'
        );
      }
      if (undeclaredVars.length > 0) {
        parts.push(
          `\n⚠️ 执行器模板引用了未在 inputSchema.properties 中声明的变量: ${undeclaredVars.join(', ')}。`,
          '这些变量不会出现在 capability_discover 的参数列表中，调用方无法得知需要传参，执行时将报「缺少必填参数」。请在 properties 中补充定义。'
        );
      }

      return parts.join('\n');
    } catch (err: any) {
      return `能力修改异常: ${err.message}`;
    }
  },
};

/** capability_list - 列出所有已启用的能力概览 */
const capabilityListTool: AgentTool = {
  definition: {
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
  execute: async (args, db) => {
    try {
      const list = await capabilityRegistry.listCapabilitiesBrief(
        db,
        args.category as CapabilityCategory | undefined
      );

      if (list.length === 0) {
        return '当前没有任何已启用的能力。请提醒用户在能力中心注册或启用能力。';
      }

      const parts: string[] = [`共 ${list.length} 个已启用能力：`];
      for (const cap of list) {
        // 配置状态标识：✓ 可直接执行 / ⚠ 有提示 / ✗ 不可执行
        const statusIcon = !cap.readiness.readyToExecute
          ? '✗'
          : cap.readiness.issues.length > 0
          ? '⚠'
          : '✓';

        parts.push(`\n${statusIcon} ${cap.name} (${cap.id}) — ${cap.category}`);
        parts.push(`   描述: ${cap.description}`);
        parts.push(`   场景: ${cap.agentUsage}`);
        if (cap.tags.length > 0) {
          parts.push(`   标签: ${cap.tags.join(', ')}`);
        }

        // 认证状态
        if (cap.authStatus.required) {
          if (cap.authStatus.configured) {
            parts.push(`   认证: ✓ 已配置 (${cap.authStatus.type})`);
          } else {
            parts.push(`   认证: ✗ 未配置 (${cap.authStatus.type}，缺少 ${cap.authStatus.missingFields?.join(', ')})`);
          }
        } else {
          parts.push(`   认证: 无需认证`);
        }

        // 可执行状态详情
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
};

/** capability_preflight - 执行能力前的预检接口 */
const capabilityPreflightTool: AgentTool = {
  definition: {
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
  execute: async (args, db) => {
    try {
      if (!args.id) {
        return JSON.stringify({
          canExecute: false,
          error: '缺少能力 ID 参数',
          recommendation: '请传入 id 参数',
        });
      }

      const cap = await capabilityRegistry.getCapability(db, args.id);
      if (!cap) {
        return JSON.stringify({
          canExecute: false,
          error: `能力不存在: ${args.id}`,
          recommendation: '请重新调用 capability_discover 查找可用能力',
        });
      }
      if (!cap.enabled) {
        return JSON.stringify({
          canExecute: false,
          error: `能力已禁用: ${args.id}`,
          recommendation: '请提醒用户在能力中心启用此能力',
        });
      }

      // 结构化检查结果
      const checks = {
        auth: {
          passed: true,
          issues: [] as string[],
          actionRequired: 'none' as 'none' | 'user_config',
        },
        params: {
          passed: true,
          missingRequired: [] as string[],
          typeMismatches: [] as string[],
        },
        connectivity: {
          passed: null as boolean | null,
          latency: null as number | null,
          error: null as string | null,
        },
      };

      // 1. 认证检查
      const authStatus = computeAuthStatus(cap);
      if (authStatus.required && !authStatus.configured) {
        checks.auth.passed = false;
        checks.auth.issues.push(`认证未配置: 缺少 ${authStatus.missingFields?.join(', ')}`);
        checks.auth.actionRequired = 'user_config';
      }

      // 2. 整体配置完整度（readiness）
      const readiness = computeReadiness(cap);

      // 3. 参数检查（仅当传入 args 时进行）
      if (args.args && cap.inputSchema?.properties) {
        const required = cap.inputSchema.required || [];
        const missing = required.filter(
          k => !(k in args.args) ||
               args.args[k] === undefined ||
               args.args[k] === null ||
               args.args[k] === ''
        );
        if (missing.length > 0) {
          checks.params.passed = false;
          checks.params.missingRequired = missing;
        }

        // 类型检查（基本类型）
        for (const [key, propSchema] of Object.entries(cap.inputSchema.properties)) {
          if (!(key in args.args)) continue;
          const ps = propSchema as any;
          const value = args.args[key];
          if (value === undefined || value === null) continue;

          if (ps.type === 'string' && typeof value !== 'string') {
            checks.params.typeMismatches.push(`${key} 应为 string，实际 ${typeof value}`);
            checks.params.passed = false;
          } else if (ps.type === 'number' && typeof value !== 'number') {
            checks.params.typeMismatches.push(`${key} 应为 number，实际 ${typeof value}`);
            checks.params.passed = false;
          } else if (ps.type === 'boolean' && typeof value !== 'boolean') {
            checks.params.typeMismatches.push(`${key} 应为 boolean，实际 ${typeof value}`);
            checks.params.passed = false;
          }
        }
      } else if (args.args === undefined && cap.inputSchema?.required && cap.inputSchema.required.length > 0) {
        // 未传 args 但能力有必填参数
        checks.params.passed = false;
        checks.params.missingRequired = cap.inputSchema.required;
      }

      // 4. 连通性检查（仅当认证 + 参数都通过且显式要求时执行）
      const shouldCheckConnectivity =
        args.checkConnectivity === true &&
        checks.auth.passed &&
        checks.params.passed &&
        cap.executor.type === 'http';

      if (shouldCheckConnectivity) {
        try {
          const start = Date.now();
          // 使用传入的 args（或空对象）发起真实请求
          const result = await capabilityRegistry.execute(db, args.id, args.args || {});
          checks.connectivity.latency = Date.now() - start;

          if (result.success) {
            checks.connectivity.passed = true;
          } else {
            // 连通性失败不直接阻塞，仅作为参考信息
            checks.connectivity.passed = false;
            checks.connectivity.error = (result.error || '').substring(0, 200);
          }
        } catch (err: any) {
          checks.connectivity.passed = false;
          checks.connectivity.error = err.message;
        }
      }

      // 5. 综合判定
      const canExecute = checks.auth.passed && checks.params.passed && readiness.readyToExecute;

      let recommendation: string;
      if (!checks.auth.passed) {
        recommendation = `需用户在能力中心 UI 填写认证信息（${checks.auth.issues.join('; ')}），不要尝试修改能力配置或在 args 中传入认证字段`;
      } else if (!checks.params.passed) {
        const parts: string[] = [];
        if (checks.params.missingRequired.length > 0) {
          parts.push(`缺少必填参数: ${checks.params.missingRequired.join(', ')}`);
        }
        if (checks.params.typeMismatches.length > 0) {
          parts.push(`参数类型错误: ${checks.params.typeMismatches.join('; ')}`);
        }
        recommendation = `${parts.join('；')}。请向用户收集后再次预检或执行。`;
      } else if (checks.connectivity.passed === false) {
        recommendation = `连通性测试失败: ${checks.connectivity.error}。建议用户检查 API 状态或网络连接，不要修改能力配置`;
      } else if (canExecute) {
        recommendation = '可直接调用 capability_execute 执行';
      } else {
        recommendation = '存在配置问题，请按 checks 中的 issues 修复后重试';
      }

      return JSON.stringify({
        canExecute,
        capability: {
          id: cap.id,
          name: cap.name,
          category: cap.category,
        },
        readiness: {
          readyToExecute: readiness.readyToExecute,
          level: readiness.level,
          issues: readiness.issues,
        },
        checks,
        recommendation,
      }, null, 2);
    } catch (err: any) {
      return JSON.stringify({
        canExecute: false,
        error: `预检异常: ${err.message}`,
        recommendation: '请查看错误信息，必要时重新调用 capability_discover',
      });
    }
  },
};

/** 导出能力中心的所有 Agent 工具 */
export const capabilityAgentTools: AgentTool[] = [
  capabilityDiscoverTool,
  capabilityListTool,
  capabilityExecuteTool,
  capabilityPreflightTool,
  capabilityCreateTool,
  capabilityUpdateTool,
];
