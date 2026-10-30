/**
 * 通用 Agent 会话执行模块（远程会话方案 P0，见 docs/remote-session-design.md 第 9 节）
 *
 * 从 communication-service.ts 的 callAgent 中提取的 Agent Loop 主体，
 * 供邮件通道与远程 WS 通道（P1 起的 remote-session-service）共享。
 *
 * 设计要点：
 * - history 为空时行为与原 callAgent 完全一致（单轮）
 * - excludeTools 泛化场景化工具排除（邮件场景排除 communication_send_email 防回复环；
 *   WS 通道不排除，Agent 在远程会话中可代用户发邮件）
 * - onDelta 流式回调为接口预留，P2 阶段接入 WS 流式分片时启用
 */
import type sqlite3 from 'sqlite3';
import OpenAI from 'openai';
import { dynamicToolRegistry } from './toolbox-service';
import { resolveAgentMaxTokens } from './llm';

// ========== 数据库工具函数（模块自持，避免跨模块耦合） ==========
function dbGet<T>(db: sqlite3.Database, sql: string, params: any[] = []): Promise<T | null> {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err: any, row: any) => (err ? reject(err) : resolve(row || null)));
  });
}

// ========== 常量 ==========

/** 历史注入的最大轮数（1 轮 = user/assistant 各 1 条），超出直接截断，防 token 膨胀 */
export const MAX_HISTORY_TURNS = 10;

/** 历史注入的最大消息条数（user/assistant 交替） */
export const MAX_HISTORY_MESSAGES = MAX_HISTORY_TURNS * 2;

// ========== 类型定义 ==========

/** 多轮历史消息（按时间升序） */
export interface AgentSessionHistoryMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface RunAgentSessionOptions {
  /** 本轮用户输入（由调用方构建完整 prompt，如邮件场景的发件人/主题/正文头） */
  prompt: string;
  /** 按时间升序的多轮历史；为空数组或缺省时行为与单轮一致 */
  history?: AgentSessionHistoryMessage[];
  /** 场景化工具排除名单（按工具函数名精确匹配） */
  excludeTools?: string[];
  /**
   * 流式回调（可选）。Agent 生成过程中逐段推送，seq 为分片序号。
   * 当前版本（P0）尚未启用流式，传入不会生效；P2 接入 WS 通道时实现。
   */
  onDelta?: (delta: string, seq: number) => void;
}

// ========== 主函数 ==========

/**
 * 通用 Agent 会话执行：读人格/Provider → 构建上下文 → 工具过滤 → Agent Loop 迭代执行。
 * 不含任何通道语义（邮件/WS 均可调用），通道差异由调用方通过 prompt/history/excludeTools 表达。
 */
export async function runAgentSession(
  db: sqlite3.Database,
  options: RunAgentSessionOptions
): Promise<{ content: string; truncated: boolean }> {
  const { prompt, history = [], excludeTools = [], onDelta } = options;

  // 读取激活人格
  const profile = await dbGet<any>(db,
    'SELECT * FROM personality_profiles WHERE is_active = 1 LIMIT 1'
  );

  // 读取激活 Provider
  const provider = await dbGet<any>(db,
    'SELECT * FROM llm_providers WHERE is_active = 1 LIMIT 1'
  );

  if (!provider) {
    throw new Error('未找到可用的模型服务商');
  }

  // 创建 OpenAI Client
  const client = new OpenAI({
    apiKey: provider.api_key,
    baseURL: provider.base_url,
  });

  // 构建 messages：system → 多轮历史（时间升序）→ 本轮用户输入
  // 超出轮数上限的历史从头部截断（保留最近的），不做摘要压缩（P2 阶段可评估）
  const truncatedHistory = history.length > MAX_HISTORY_MESSAGES
    ? history.slice(history.length - MAX_HISTORY_MESSAGES)
    : history;

  const messages: any[] = [];
  if (profile?.system_prompt) {
    messages.push({ role: 'system', content: profile.system_prompt });
  }
  for (const msg of truncatedHistory) {
    messages.push({ role: msg.role, content: msg.content });
  }
  messages.push({ role: 'user', content: prompt });

  // 确定模型
  let model: string | undefined;
  try {
    const list = JSON.parse(provider.models || '[]');
    if (Array.isArray(list) && list.length > 0) {
      model = list[0];
    }
  } catch { /* ignore */ }
  if (!model) model = 'gpt-4o-mini';

  // 获取工具定义（按场景排除名单过滤）
  const allToolDefinitions = dynamicToolRegistry.getAvailableToolDefinitions();
  const toolDefinitions = allToolDefinitions.filter(
    (t: any) => !excludeTools.includes(t?.function?.name)
  );

  // 执行 Agent Loop（独立会话）
  const settings = {
    temperature: profile?.temperature ?? 0.7,
    max_tokens: profile?.max_tokens ?? 2000,
  };

  let result = '';
  const currentMessages = [...messages];
  // 邮件/远程通道同样可能跑多步工具编排（查数据→处理→回写），8 轮偏紧；
  // 到顶后不再静默返回空串，而是追加一次收尾总结（见下方 exhausted 分支）
  const MAX_ITERATIONS = 40;
  let exhausted = true;

  // P2 流式：onDelta 分片序号，整个会话内单调递增（客户端用于丢片检测，见协议 7.2 节）
  let deltaSeq = 0;

  /**
   * 执行单轮 LLM 调用：
   * - 非流式（无 onDelta）：与 P0 行为完全一致（邮件通道不受影响）
   * - 流式（有 onDelta）：stream:true 逐分片回调 content；tool_calls 分片按 index 拼接
   *   （OpenAI 流式协议中 id/name 首片到达、arguments 逐片追加）
   * 注意：中间轮（触发工具调用）若携带叙述性 content，同样推送分片——
   * 客户端渐进展示过程文本，最终以 chat.done 全文为准（协议自愈设计）
   */
  const createIteration = async (): Promise<any> => {
    const params: any = {
      model,
      messages: currentMessages,
      tools: toolDefinitions,
      tool_choice: 'auto',
      temperature: settings.temperature,
      // Agent 路径：max_tokens 兜底 ≥8192（人格 max_tokens=0 表示不限），防止工具参数 JSON 被截断
      max_tokens: resolveAgentMaxTokens(settings.max_tokens),
    };

    if (!onDelta) {
      // 非流式路径（P0 行为）
      const response = await client.chat.completions.create(params);
      return response.choices[0]?.message || null;
    }

    // 流式路径：逐分片消费
    const stream = await client.chat.completions.create({ ...params, stream: true });
    let content = '';
    let finishReason: string | null = null;
    const toolCallsMap = new Map<number, any>();

    for await (const chunk of stream as any) {
      const choice = chunk.choices?.[0];
      if (!choice) continue;

      // 文本分片：累积并回调
      const deltaText = choice.delta?.content;
      if (deltaText) {
        content += deltaText;
        try {
          onDelta(deltaText, deltaSeq++);
        } catch { /* 回调异常不中断生成 */ }
      }

      // 工具调用分片：按 index 拼接（arguments 逐片追加，id/name 首片到达）
      for (const tc of choice.delta?.tool_calls || []) {
        const idx = tc.index ?? 0;
        const entry = toolCallsMap.get(idx) || {
          id: '', type: 'function', function: { name: '', arguments: '' },
        };
        if (tc.id) entry.id = tc.id;
        if (tc.function?.name) entry.function.name += tc.function.name;
        if (tc.function?.arguments) entry.function.arguments += tc.function.arguments;
        toolCallsMap.set(idx, entry);
      }

      if (choice.finish_reason) finishReason = choice.finish_reason;
    }

    const toolCalls = Array.from(toolCallsMap.values()).filter(tc => tc.function?.name || tc.function?.arguments);
    return {
      role: 'assistant',
      content: content || null,
      tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
    };
  };

  for (let i = 0; i < MAX_ITERATIONS; i++) {
    const assistantMessage = await createIteration();
    if (!assistantMessage) throw new Error('LLM 未返回有效响应');

    // LLM 返回普通文本，结束循环
    // 不以 finish_reason === 'tool_calls' 分流：length 截断时 tool_calls 可能仍可用，走工具路径自愈
    if (!assistantMessage.tool_calls?.length) {
      result = assistantMessage.content || '';
      exhausted = false;
      break;
    }

    // LLM 请求调用工具
    currentMessages.push(assistantMessage);

    for (const call of assistantMessage.tool_calls) {
      let toolResult: string;
      try {
        const args = JSON.parse(call.function.arguments);

        // ★ 无人值守模式安全检查：带 x-hitl 声明的敏感工具自动拒绝
        const toolDef = dynamicToolRegistry.getToolDefinition(call.function.name);
        const hitlDecl = toolDef?.function?.['x-hitl'];
        if (hitlDecl) {
          toolResult = `⚠️ 操作被拒绝：工具「${call.function.name}」需要用户确认，但当前为自动执行模式，无法与用户交互。请改用其他方式或跳过此操作。`;
        } else {
          const execResult = await dynamicToolRegistry.executeTool(call.function.name, args, db);
          toolResult = execResult || `未知工具: ${call.function.name}`;
        }
      } catch (err: any) {
        toolResult = `工具执行失败: ${err.message}`;
      }
      currentMessages.push({
        role: 'tool',
        tool_call_id: call.id,
        content: toolResult,
      });
    }
  }

  // 达到轮次上限仍未产出最终文本：补一轮「禁止调用工具」的收尾请求，
  // 让模型总结已完成/未完成的部分；否则调用方只能拿到空 content，表现为"悄悄没响应"
  if (exhausted) {
    try {
      const wrapUp = await client.chat.completions.create({
        model,
        messages: [
          ...currentMessages,
          {
            role: 'user',
            content: `已达到本次会话最大工具调用轮次（${MAX_ITERATIONS}）。不要再调用任何工具，请立即用简短文字总结：已完成哪些操作、还有哪些未完成、下一步建议。`,
          },
        ],
        temperature: settings.temperature,
        max_tokens: resolveAgentMaxTokens(settings.max_tokens),
      });
      const summary = wrapUp.choices[0]?.message?.content || '';
      result = result || summary;
      // 流式通道：收尾文本一次性补推，客户端最终仍以 chat.done 全文为准
      if (onDelta && summary) {
        try {
          onDelta(summary, deltaSeq++);
        } catch { /* 回调异常不中断返回 */ }
      }
    } catch (wrapErr: any) {
      console.error('[AgentSession] 收尾总结调用失败:', wrapErr?.message || wrapErr);
    }
  }

  return { content: result, truncated: exhausted };
}
