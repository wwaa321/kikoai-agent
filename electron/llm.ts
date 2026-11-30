import { ipcMain, shell } from 'electron';
import OpenAI from 'openai';
import sqlite3 from 'sqlite3';
import { AgentStep } from './agent-tools';
import { StreamAccumulator, ReasoningDeltaThrottle } from './stream-accumulator';
import { dynamicToolRegistry } from './toolbox-service';
import { getMemoryService } from './memory-service';
import type { BrowserWindowManager } from './browser/browser-window-manager';
import { isCapabilityRegistrationIntent, CAPABILITY_REGISTRATION_KNOWLEDGE, consumeCapabilityExecutionKnowledge } from './extension-tools/capability-agent-knowledge';
// T1.6a：会话级 MCP 挂载过滤（conversations.mcp_mounted，设计方案 §8 T1.6）
import { getConversationMountedServers } from './mcp/mcp-db';
// M-02：MCP 工具精确归属索引（替代前缀推断，避免 server=a 误匹配 a_b 的工具）
import { getToolOwnerServer } from './mcp/mcp-tool-index';
import { HITLType, HITL_DEFAULT_TIMEOUT } from './hitl-types';
import type { HITLRequest, HITLResponse, HITLDeclaration, HITLDetailBlock, HITLDetailDeclaration } from './hitl-types';
import { estimateMessagesTokens, resolveContextWindow, type ContextUsageEvent } from './context-usage';

/** 浏览器管理器获取函数，由 main.ts 在初始化后注入，避免循环依赖 */
let _getBrowserManager: (() => BrowserWindowManager | null) | null = null;

/** 注入浏览器管理器获取函数（由 main.ts 调用） */
export function injectBrowserManager(getter: () => BrowserWindowManager | null) {
  _getBrowserManager = getter;
}

interface LLMProvider {
  id: string;
  name: string;
  type: string;
  base_url: string;
  api_key: string;
  models: string;
  is_active: number;
  config: string;
}

// Agent 循环最大迭代次数，防止无限循环
// 50 轮以支持复杂多步任务（工具调用多、上下文长）；到顶时向用户提示可输入「继续」续跑
const MAX_AGENT_ITERATIONS = 50;

// Agent 路径单轮输出的兜底下限：人格的 max_tokens 语义是"回复长度"，
// 不应约束 Agent 工具调用参数/代码输出。8192 为 Task Workspace 已实践验证的安全值
const AGENT_MAX_TOKENS_FLOOR = 8192;

/**
 * 统一的 max_tokens 传参工具函数
 * max_tokens = 0 表示"不限制"（不传该字段，由模型/服务商决定输出上限）
 * 仅当值为正整数时才写入请求体，避免把非法值 0 传给 API
 */
export function applyMaxTokens<T extends Record<string, any>>(body: T, maxTokens?: number | null): T {
  const v = Number(maxTokens);
  // 0 / null / undefined / NaN / 负数 均视为"不限制"，不写入字段
  if (Number.isFinite(v) && v > 0) {
    // 泛型 T 上动态写入属性，用断言绕过严格索引检查
    (body as Record<string, any>).max_tokens = v;
  }
  return body;
}

/**
 * 计算 Agent 路径的单轮 max_tokens 请求值
 * - 用户"不限制"（0/null/undefined）→ 返回 undefined，不传该字段，真正由模型/服务商决定上限
 *   （修复：此前强制 8192 在长任务下被截断，且违背"不限制"的用户意图）
 * - 用户显式设置 >0 → 取与 8192 的较大值（保留 D2 决策：显式值保护工具参数空间，防止任务失败）
 *   注意：截断时依赖下方"tool_calls 解析失败自愈"机制恢复，不再导致 Agent 中途终止
 */
export function resolveAgentMaxTokens(maxTokens?: number | null): number | undefined {
  const v = Number(maxTokens);
  if (!Number.isFinite(v) || v <= 0) return undefined; // 不限制 → 不传
  return Math.max(v, AGENT_MAX_TOKENS_FLOOR);
}

/**
 * 构造截断提示文案（区分用户是否已开启"不限制"）
 * 已开启时不引导用户去调整设置（调整无效），只引导让 AI 继续
 */
export function buildTruncationNotice(maxTokens?: number | null): string {
  const v = Number(maxTokens);
  const unlimited = !Number.isFinite(v) || v <= 0;
  return unlimited
    ? '\n\n⚠️ 本轮输出已达模型自身输出上限被截断。可回复"继续"让 AI 补完剩余内容。'
    : '\n\n⚠️ 回复已达输出上限被截断。可在 设置 → 人格配置 中调大 Max Tokens，或回复"继续"让 AI 补完。';
}

/**
 * L2 兜底：检测上下文超限错误并向前端发送友好提示，否则发送技术错误消息
 * Agent Loop 流式/降级两条失败路径共用，避免错误处理逻辑重复
 */
function sendContextLimitOrError(sender: Electron.WebContents, errMsg: string): void {
  if (errMsg.includes('context length') || errMsg.includes('maximum context') || errMsg.includes('too long')) {
    sender.send('llm-chunk', '\n\n⚠️ 对话内容过长，已超出模型上下文窗口。建议开启新对话窗口继续，以保证响应质量。');
  } else {
    sender.send('llm-chunk', `\n[Agent 错误: ${errMsg}]`);
  }
}

/**
 * 向前端推送上下文用量（tokens / 窗口）。
 * 实时估算来自请求体（含 system prompt、注入内容、工具 schema、工具结果），
 * 服务商返回真实 usage 时用 promptTokens 覆盖估算值。
 */
function sendContextUsage(
  sender: Electron.WebContents,
  model: string,
  opts: {
    messages?: any[];
    tools?: any[];
    conversationId?: string;
    source: 'estimate' | 'usage';
    iteration?: number;
    promptTokens?: number;
  }
): void {
  try {
    const tokens = opts.promptTokens ?? estimateMessagesTokens(opts.messages || [], opts.tools);
    const payload: ContextUsageEvent = {
      conversationId: opts.conversationId,
      model,
      tokens,
      contextWindow: resolveContextWindow(model),
      source: opts.source,
      iteration: opts.iteration,
    };
    sender.send('context-usage', payload);
  } catch (err) {
    // 统计失败不能影响主流程
    console.error('[LLM] Failed to send context usage:', err);
  }
}

/** 服务商不支持 stream_options.include_usage 时的错误特征 */
const USAGE_UNSUPPORTED_RE = /stream_options|include_usage|unrecognized|unknown (parameter|argument|field)|invalid (parameter|argument|field)|unsupported parameter/i;

/**
 * 创建流式请求，并尽量要求服务商在末尾返回 usage。
 * 部分 OpenAI 兼容服务商不认 stream_options，识别到参数类错误后降级重试一次（此时请求尚未产生内容）。
 */
async function createChatStreamWithUsage(
  client: OpenAI,
  params: Record<string, any>,
  signal: AbortSignal
): Promise<any> {
  try {
    return await client.chat.completions.create(
      { ...params, stream_options: { include_usage: true } } as any,
      { signal }
    );
  } catch (err: any) {
    const message = err?.message || '';
    if (USAGE_UNSUPPORTED_RE.test(message)) {
      console.warn('[LLM] stream usage unsupported, retry without stream_options:', message);
      return await client.chat.completions.create(params as any, { signal });
    }
    throw err;
  }
}

// 当前正在进行的聊天请求的 AbortController，用于支持中断生成
let currentAbortController: AbortController | null = null;

// ========== HITL (Human-in-the-Loop) 暂停等待机制 ==========

/** 待处理的 HITL 请求：id → { resolve, timer } */
const pendingHITLResolvers = new Map<string, {
  resolve: (response: HITLResponse) => void;
  timer: ReturnType<typeof setTimeout>;
}>();

/**
 * 暂停 Agent Loop，等待前端 HITL 响应
 * - 通过 Promise 挂起当前 async 函数，不阻塞事件循环
 * - 超时后自动拒绝，防止永久挂起
 * - 用户中断时也自动拒绝
 */
function waitForHITLResponse(
  hitlId: string,
  abortSignal: AbortSignal,
  timeout: number = HITL_DEFAULT_TIMEOUT
): Promise<HITLResponse> {
  return new Promise<HITLResponse>((resolve) => {
    // 超时处理
    const timer = setTimeout(() => {
      pendingHITLResolvers.delete(hitlId);
      console.warn(`[HITL] Request ${hitlId} timed out after ${timeout}ms`);
      resolve({ id: hitlId, approved: false, value: '超时未响应' });
    }, timeout);

    // 清理可能残留的同 id 请求
    const existing = pendingHITLResolvers.get(hitlId);
    if (existing) {
      clearTimeout(existing.timer);
      pendingHITLResolvers.delete(hitlId);
    }

    pendingHITLResolvers.set(hitlId, { resolve, timer });

    // 如果已经中断，立即拒绝
    if (abortSignal.aborted) {
      clearTimeout(timer);
      pendingHITLResolvers.delete(hitlId);
      resolve({ id: hitlId, approved: false, value: '用户中断' });
    }
  });
}

/**
 * 清理所有待处理的 HITL 请求（用于对话切换或窗口关闭时）
 * @param reason 拒绝原因
 */
function rejectAllPendingHITL(reason: string = '会话已切换') {
  for (const [id, pending] of pendingHITLResolvers) {
    clearTimeout(pending.timer);
    pending.resolve({ id, approved: false, value: reason });
  }
  pendingHITLResolvers.clear();
}

// ========== Agent Tool 执行超时保护（P0 修复） ==========

/**
 * Agent 工具执行超时默认值（毫秒）
 *
 * 取 60s 的依据：
 * - 普通工具（笔记/备忘录/待办等 DB 操作）通常 <1s
 * - web_fetch 内部已有 30s 整体超时，这里 60s 足够兜底
 * - web_search 三引擎降级最坏 ~30s（10s×3），60s 足够覆盖
 * - LLM 单次请求通常 10-30s，工具不应超过这个量级的 2 倍
 */
const TOOL_EXECUTION_TIMEOUT_MS = 60000;

/**
 * 包装 Agent Tool 执行，提供超时兜底与中断响应
 *
 * 解决的问题：
 * - 工具内部未设超时（如旧版 web_fetch）会导致 Agent Loop 永久挂起
 * - 用户点击"停止"后，正在执行的工具不会立即响应中断
 *
 * 行为：
 * - 工具正常完成 → 返回工具结果
 * - 超过 timeoutMs → 返回友好的超时错误信息（不抛异常，让 LLM 能继续）
 * - abortSignal 触发 → 立即返回中断信息
 * - 无论何种结束方式，都清理定时器与监听器，防止资源泄漏
 *
 * @param toolPromise 工具执行 Promise
 * @param toolName 工具名（用于错误信息展示）
 * @param abortSignal 用户中断信号（可选，runAgentLoopOnce 等场景无此信号）
 * @param timeoutMs 超时毫秒，默认 60s
 */
export async function executeToolWithTimeout(
  toolPromise: Promise<string | null>,
  toolName: string,
  abortSignal?: AbortSignal,
  timeoutMs: number = TOOL_EXECUTION_TIMEOUT_MS
): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abortHandler: (() => void) | undefined;

  const timeoutPromise = new Promise<string | null>((resolve) => {
    timer = setTimeout(
      () => {
        console.warn(
          `[Agent] Tool "${toolName}" execution timeout after ${timeoutMs / 1000}s`
        );
        resolve(`工具「${toolName}」执行超时（${timeoutMs / 1000}s），已跳过本次调用。请稍后重试或换用其他方式。`);
      },
      timeoutMs
    );

    if (abortSignal) {
      // 已中断则立即返回
      if (abortSignal.aborted) {
        clearTimeout(timer);
        timer = undefined;
        resolve('用户已中断当前操作');
        return;
      }
      // 监听后续中断
      abortHandler = () => {
        if (timer) {
          clearTimeout(timer);
          timer = undefined;
        }
        resolve('用户已中断当前操作');
      };
      abortSignal.addEventListener('abort', abortHandler, { once: true });
    }
  });

  try {
    return await Promise.race([toolPromise, timeoutPromise]);
  } finally {
    // 清理定时器与监听器，防止资源泄漏
    if (timer) clearTimeout(timer);
    if (abortSignal && abortHandler) {
      abortSignal.removeEventListener('abort', abortHandler);
    }
  }
}

/**
 * 解析声明式 HITL 模板中的占位符
 * - {paramName} 替换为 args 中对应的值
 * - {paramName:limit} 替换为折叠空白并截断到 limit 字符的摘要值
 */
function resolveHITLTemplate(template: string, args: Record<string, any>): string {
  // 支持两种占位符（向后兼容）：
  // - {param}       原样替换
  // - {param:limit} 截断替换：折叠空白为单空格并截断到 limit 字符（附省略号），
  //                 用于确认弹窗中展示长文本摘要（如 edit_note 的原文/新文本预览）
  return template.replace(/\{(\w+)(?::(\d+))?\}/g, (_, key: string, limitStr: string) => {
    const val = args[key];
    if (val === undefined) return `{${key}}`;
    let text = String(val);
    if (limitStr !== undefined) {
      const limit = parseInt(limitStr, 10);
      if (Number.isFinite(limit) && limit > 0) {
        text = text.replace(/\s+/g, ' ').trim();
        if (text.length > limit) text = text.slice(0, limit) + '…';
      }
    }
    return text;
  });
}

// ===== HITL 结构化详情块（方案②）=====
// 与模板占位符 {param:N} 的"折叠空白 + 字符截断"策略不同：
// 详情块按行截断，保留换行与缩进——markdown 的标题/列表/代码块结构均依赖行结构。
/** 详情块最大行数：超出部分截断并附提示（防止整篇长文撑爆确认面板） */
const HITL_DETAIL_MAX_LINES = 30;
/** 详情块单行最大字符数：防单行巨长（如超长 URL/代码行）撑破面板布局 */
const HITL_DETAIL_MAX_LINE_CHARS = 200;

/**
 * 解析 x-hitl 声明中的结构化详情块：
 * 从工具 args 取参数值作为内容，按行截断保留结构，空值以「（空）」占位
 * （如 edit_note 删除语义下 new_text 为空串，需让用户明确看到"替换后为空"）。
 */
function resolveHITLDetails(
  decls: HITLDetailDeclaration[] | undefined,
  args: Record<string, any>
): HITLDetailBlock[] | undefined {
  // 未声明或空数组：不产生 details 字段，前端行为与旧版完全一致（向后兼容）
  if (!decls || decls.length === 0) return undefined;
  return decls.map(decl => {
    const val = args[decl.param];
    let text = val === undefined || val === null ? '' : String(val);
    if (text === '') {
      text = '（空）';
    } else {
      // 行数截断：保留前 N 行 + 截断提示行（不折叠空白，markdown 结构完整）
      const lines = text.split('\n');
      if (lines.length > HITL_DETAIL_MAX_LINES) {
        text = lines.slice(0, HITL_DETAIL_MAX_LINES).join('\n')
          + `\n…（内容共 ${lines.length} 行，已截断）`;
      }
      // 单行超长截断：防单行巨长破坏面板布局；逐行处理，行结构保持
      text = text.split('\n')
        .map(line => line.length > HITL_DETAIL_MAX_LINE_CHARS
          ? line.slice(0, HITL_DETAIL_MAX_LINE_CHARS) + '…'
          : line)
        .join('\n');
    }
    return {
      label: resolveHITLTemplate(decl.label, args),
      content: text,
      tone: decl.tone,
    };
  });
}

export class LLMService {
  private db: sqlite3.Database;

  constructor(db: sqlite3.Database) {
    this.db = db;
    this.setupHandlers();
  }

  private setupHandlers() {
    // 中断当前正在进行的聊天生成
    ipcMain.handle('llm-chat-abort', async () => {
      if (currentAbortController) {
        currentAbortController.abort();
        currentAbortController = null;
        console.log('[LLM] Chat generation aborted by user');
        // 同时拒绝所有待处理的 HITL 请求
        rejectAllPendingHITL('用户中断生成');
        return { success: true };
      }
      return { success: false, error: 'No active generation to abort' };
    });

    // HITL 响应：前端用户确认/拒绝 HITL 请求后回调
    ipcMain.handle('hitl-respond', async (_event, response: HITLResponse) => {
      const pending = pendingHITLResolvers.get(response.id);
      if (pending) {
        clearTimeout(pending.timer);
        pendingHITLResolvers.delete(response.id);
        pending.resolve(response);
        console.log(`[HITL] Response received: id=${response.id}, approved=${response.approved}`);
        return { success: true };
      }
      console.warn(`[HITL] No pending request found for id=${response.id}`);
      return { success: false, error: 'No pending HITL request found' };
    });

    // 解析模型上下文窗口（渲染进程用于附件 token 预算，避免固定字符阈值误伤英文长文）
    ipcMain.handle('llm-resolve-context-window', async (_event, model?: string) => {
      try {
        return { success: true, contextWindow: resolveContextWindow(model) };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    // 流式聊天（支持普通模式和 Agent 模式）
    ipcMain.handle('llm-chat-stream', async (event, { providerId, messages, model, agentMode, conversationId, autoConfirm }) => {
      // 为本次请求创建 AbortController，支持用户中断
      currentAbortController = new AbortController();
      const abortSignal = currentAbortController.signal;

      try {
        const provider = await this.getProvider(providerId);
        if (!provider) {
          throw new Error('Provider not found or not active');
        }

        const settings = await this.getGlobalSettings();
        const client = new OpenAI({
          apiKey: provider.api_key,
          baseURL: provider.base_url,
        });

        let finalModel = model;
        if (!finalModel) {
          try {
            const list = JSON.parse(provider.models || '[]');
            if (Array.isArray(list) && typeof list[0] === 'string') {
              finalModel = list[0];
            }
          } catch {
            finalModel = undefined;
          }
        }

        // 准备消息，注入 system prompt
        let finalMessages: any[] = [...messages];
        if (settings.system_prompt) {
          if (finalMessages.length === 0 || finalMessages[0].role !== 'system') {
            finalMessages.unshift({ role: 'system', content: settings.system_prompt });
          }
        }

        // 注入记忆上下文（融合模式：人格配置已同步到核心记忆层）
        // 仅在记忆模块启用时注入，禁用时完全回退到人格配置模式
        try {
          const memService = getMemoryService();
          if (memService) {
            const enabledRow = await new Promise<{ enabled: number } | null>((resolve, reject) => {
              this.db.get('SELECT enabled FROM plugins WHERE id = ?', ['memory'], (err: any, row: any) => {
                if (err) reject(err);
                else resolve(row || null);
              });
            });
            if (enabledRow?.enabled) {
              // 提取最近一条用户消息作为任务描述，用于匹配相关活跃记忆
              const lastUserMsg = [...messages].reverse().find((m: any) => m.role === 'user');
              const taskDescription = lastUserMsg?.content
                ? (typeof lastUserMsg.content === 'string' ? lastUserMsg.content : '')
                : undefined;
              const memoryPrompt = await memService.buildMemoryPrompt(taskDescription);
              if (memoryPrompt) {
                if (finalMessages.length > 0 && finalMessages[0].role === 'system') {
                  // 追加到已有的 system prompt
                  finalMessages[0].content += '\n\n' + memoryPrompt;
                } else {
                  finalMessages.unshift({ role: 'system', content: memoryPrompt });
                }
              }
            }
          }
        } catch (memErr) {
          // 记忆上下文注入失败不影响主流程
          console.error('[LLM] Failed to inject memory context:', memErr);
        }

        if (agentMode) {
          // Agent 模式：使用自研 Agent Loop（conversationId 用于 T1.6a 会话级 MCP 挂载过滤）
          await this.runAgentLoop(client, finalModel || 'gpt-4o-mini', finalMessages, settings, event.sender, abortSignal, conversationId, autoConfirm);
          return { success: true };
        } else {
          // 普通模式：直接流式输出
          // 通知前端：系统状态切换为 thinking
          event.sender.send('system-state-update', { state: 'thinking', timestamp: Date.now() });

          // 普通聊天：max_tokens=0 表示不限制（不传该字段，由模型/服务商决定输出上限）
          const requestModel = finalModel || 'gpt-4o-mini';
          // 请求前先回传估算用量（含 system prompt / 记忆注入 / 引用内容）
          sendContextUsage(event.sender, requestModel, {
            messages: finalMessages,
            conversationId,
            source: 'estimate',
          });
          const stream = await createChatStreamWithUsage(client, applyMaxTokens({
            model: requestModel,
            messages: finalMessages,
            stream: true,
            temperature: settings.temperature,
          }, settings.max_tokens), abortSignal);

          // 通知前端：系统状态切换为 speaking
          event.sender.send('system-state-update', { state: 'speaking', timestamp: Date.now() });

          // 记录流式响应中最后一个非空 finish_reason，用于检测输出是否触及模型上限
          let streamFinishReason: string | null = null;
          // 记录服务商返回的真实 prompt_tokens（末尾 usage 块），用于覆盖估算值
          let usagePromptTokens: number | undefined;
          for await (const chunk of stream) {
            // 检查是否已被用户中断
            if (abortSignal.aborted) break;
            if ((chunk as any).usage?.prompt_tokens) {
              usagePromptTokens = (chunk as any).usage.prompt_tokens;
            }
            const choice = chunk.choices?.[0];
            const content = choice?.delta?.content || '';
            if (choice?.finish_reason) {
              streamFinishReason = choice.finish_reason;
            }
            if (content) {
              event.sender.send('llm-chunk', content);
            }
          }

          // 拿到真实 usage 时用它刷新指示器，比字符估算更准确
          if (usagePromptTokens) {
            sendContextUsage(event.sender, requestModel, {
              conversationId,
              source: 'usage',
              promptTokens: usagePromptTokens,
            });
          }

          // 截断检测：finish_reason 为 length 说明触及输出上限（含模型自身上限），按用户配置给出对应指引
          if (streamFinishReason === 'length') {
            event.sender.send('llm-chunk', buildTruncationNotice(settings.max_tokens));
          }

          // 通知前端：系统状态恢复为 idle
          event.sender.send('system-state-update', { state: 'idle', timestamp: Date.now() });
          event.sender.send('llm-done');
          return { success: true };
        }
      } catch (error: any) {
        // 用户主动中断不视为错误，正常结束流
        if (error.name === 'AbortError' || abortSignal.aborted) {
          console.log('[LLM] Chat generation aborted');
          event.sender.send('system-state-update', { state: 'idle', timestamp: Date.now() });
          event.sender.send('llm-done');
          return { success: true, aborted: true };
        }
        console.error('LLM Chat Error:', error);
        event.sender.send('system-state-update', { state: 'idle', timestamp: Date.now() });
        // L2 兜底：检测上下文超限错误，给出友好提示而非技术报错
        const errMsg = error.message || '';
        if (errMsg.includes('context length') || errMsg.includes('maximum context') || errMsg.includes('too long')) {
          event.sender.send('llm-chunk', '\n\n⚠️ 对话内容过长，已超出模型上下文窗口。建议开启新对话窗口继续，以保证响应质量。');
        } else {
          event.sender.send('llm-chunk', `\n[Error: ${errMsg}]`);
        }
        event.sender.send('llm-done');
        return { success: false, error: error.message };
      } finally {
        // 清理 AbortController 引用
        currentAbortController = null;
      }
    });

    // 一次性聊天（非流式，用于插件内部调用）
    ipcMain.handle('llm-chat-once', async (_event, { providerId, messages, model, agentMode, conversationId }) => {
      try {
        const provider = await this.getProvider(providerId);
        if (!provider) {
          throw new Error('Provider not found or not active');
        }
        const settings = await this.getGlobalSettings();
        const client = new OpenAI({
          apiKey: provider.api_key,
          baseURL: provider.base_url,
        });
        let finalModel = model;
        if (!finalModel) {
          try {
            const list = JSON.parse(provider.models || '[]');
            if (Array.isArray(list) && typeof list[0] === 'string') {
              finalModel = list[0];
            }
          } catch {
            finalModel = undefined;
          }
        }
        let finalMessages: any[] = [...messages];
        if (settings.system_prompt) {
          if (finalMessages.length === 0 || finalMessages[0].role !== 'system') {
            finalMessages.unshift({ role: 'system', content: settings.system_prompt });
          }
        }

        // 注入记忆上下文（融合模式：人格配置已同步到核心记忆层）
        // 仅在记忆模块启用时注入，禁用时完全回退到人格配置模式
        try {
          const memService = getMemoryService();
          if (memService) {
            const enabledRow = await new Promise<{ enabled: number } | null>((resolve, reject) => {
              this.db.get('SELECT enabled FROM plugins WHERE id = ?', ['memory'], (err: any, row: any) => {
                if (err) reject(err);
                else resolve(row || null);
              });
            });
            if (enabledRow?.enabled) {
              // 提取最近一条用户消息作为任务描述，用于匹配相关活跃记忆
              const lastUserMsg = [...messages].reverse().find((m: any) => m.role === 'user');
              const taskDescription = lastUserMsg?.content
                ? (typeof lastUserMsg.content === 'string' ? lastUserMsg.content : '')
                : undefined;
              const memoryPrompt = await memService.buildMemoryPrompt(taskDescription);
              if (memoryPrompt) {
                if (finalMessages.length > 0 && finalMessages[0].role === 'system') {
                  finalMessages[0].content += '\n\n' + memoryPrompt;
                } else {
                  finalMessages.unshift({ role: 'system', content: memoryPrompt });
                }
              }
            }
          }
        } catch (memErr) {
          console.error('[LLM] Failed to inject memory context:', memErr);
        }

        if (agentMode) {
          // Agent 模式一次性调用（不发送 IPC 事件，直接返回最终结果；
          // conversationId 用于 T1.6a 会话级 MCP 挂载过滤，插件调用未传时不过滤）
          const result = await this.runAgentLoopOnce(client, finalModel || 'gpt-4o-mini', finalMessages, settings, conversationId);
          return { success: true, content: result };
        } else {
          // 普通聊天一次性调用：max_tokens=0 表示不限制（不传该字段）
          const completion = await client.chat.completions.create(applyMaxTokens({
            model: finalModel || 'gpt-4o-mini',
            messages: finalMessages,
            temperature: settings.temperature,
          }, settings.max_tokens));
          const content = completion.choices[0]?.message?.content || '';
          return { success: true, content };
        }
      } catch (error: any) {
        console.error('LLM Chat Once Error:', error);
        return { success: false, error: error.message };
      }
    });
  }

  /**
   * T1.6a：获取注入 LLM 的工具定义（含会话级 MCP 挂载过滤）
   *
   * 过滤规则（设计方案 §8 T1.6）：
   * - 非 MCP 工具（无 mcp_ 前缀）不受影响，始终注入
   * - MCP 工具仅当其所属服务器在当前对话的挂载列表（conversations.mcp_mounted）中才注入；
   *   新对话默认不挂载 → MCP 工具全部过滤，上下文最省
   * - 未传 conversationId（插件等旧调用方）→ 不过滤，保持原有全量行为
   * - 归属判定走 mcp-tool-index 的精确索引（M-02）：mcp_<server>_<tool> 不是单射映射
   *   （server=a + tool=b_c 与 server=a_b + tool=c 同名），不能仅靠前缀推断；
   *   索引未命中（理论上不该发生）时才退回前缀兜底
   * - 挂载了但服务器已禁用/删除 → 注册表中本无其工具，过滤后自然不存在，无需特判
   * - 挂载列表读库失败 → 降级为全量注入（可用性优先，不让 MCP 过滤故障阻断对话）
   */
  private async getAgentToolDefinitions(conversationId?: string): Promise<any[]> {
    const all = dynamicToolRegistry.getAvailableToolDefinitions();
    if (!conversationId) return all;

    let mounted: string[] = [];
    try {
      mounted = await getConversationMountedServers(this.db, conversationId);
    } catch (err) {
      console.error('[LLM] 读取对话 MCP 挂载列表失败，降级为全量注入:', err);
      return all;
    }
    // 归属判定：优先用注册时登记的精确索引（M-02），索引缺失时才退回前缀兜底
    const belongsToMounted = (toolName: string): boolean => {
      const owner = getToolOwnerServer(toolName);
      if (owner) return mounted.includes(owner);
      return mounted.some((server) => toolName.startsWith(`mcp_${server}_`));
    };
    // 注入诊断日志：挂载的 MCP 工具是否真正进入本轮上下文（排查"勾选了但 Agent 看不到工具"类问题）
    const mcpNames = all
      .map((def) => def.function?.name || '')
      .filter((n) => n.startsWith('mcp_'));
    console.log(
      `[LLM] 会话 ${conversationId.slice(0, 8)} 挂载 [${mounted.join(', ')}]，` +
        `注册表 MCP 工具 ${mcpNames.length} 个 → 注入 ${mounted.length === 0 ? 0 : mcpNames.filter(belongsToMounted).length} 个`
    );
    if (mounted.length === 0) {
      // 未挂载任何服务器：过滤掉全部 MCP 工具（非 MCP 工具保留）
      return all.filter((def) => !(def.function?.name || '').startsWith('mcp_'));
    }
    return all.filter((def) => {
      const name: string = def.function?.name || '';
      if (!name.startsWith('mcp_')) return true;
      return belongsToMounted(name);
    });
  }

  /**
   * 自研 Agent Loop —— 核心实现
   * 替代 OpenAI beta.runTools，兼容所有 OpenAI 兼容 API
   *
   * 流程：
   * 1. 发送消息 + 工具定义给 LLM
   * 2. 如果 LLM 返回 tool_calls → 执行工具，将结果加入消息历史，继续循环
   * 3. 如果 LLM 返回普通文本 → 流式输出给前端，结束循环
   * 4. 每一步都通过 agent-status 通知前端展示进度
   */
  private async runAgentLoop(
    client: OpenAI,
    model: string,
    messages: any[],
    settings: { temperature?: number; max_tokens?: number },
    sender: Electron.WebContents,
    abortSignal: AbortSignal,
    conversationId?: string,
    /** 会话级「自动确认」开关：仅跳过 confirm 型 HITL，默认关闭 */
    autoConfirm?: boolean
  ): Promise<void> {
    // 构建工具定义列表（OpenAI 标准 tools 格式）；
    // T1.6a：传入 conversationId 时按会话级挂载列表过滤 MCP 工具
    const toolDefinitions = await this.getAgentToolDefinitions(conversationId);

    // Agent system prompt 补充
    let agentSystemSuffix = `\n\n你是一个智能助手，可以使用工具来帮助用户完成任务。当需要获取信息或执行操作时，请主动使用合适的工具。请用中文回答。

【Human-in-the-Loop 规则】
系统支持在执行过程中向用户发起确认、收集信息或请求选择。以下场景应主动使用此能力：

1. 敏感操作确认：删除、覆盖写入、移动笔记等不可逆操作前，系统会自动弹出确认面板（confirm 类型）。
2. 信息收集：当缺少关键信息（如城市、文件名、偏好设置）无法完成任务时，应调用 ask_user 工具触发 input 类型交互向用户收集，不要自己推断或猜测。
3. 方案选择：当存在多种可行方案需要用户决策时，应调用 ask_user 工具触发 select 类型交互列出选项让用户选择，而非自行替用户决定。

规则：
- 当工具执行被用户拒绝时，不要重复尝试相同的操作，应调整策略或向用户说明原因。
- 当用户在确认面板中提供了额外输入时，请将用户的输入纳入后续决策。
- 不要对简单、低风险的操作过度请求确认，避免打扰用户。`;

    // 按需注入能力注册规范知识
    if (isCapabilityRegistrationIntent(messages)) {
      agentSystemSuffix += CAPABILITY_REGISTRATION_KNOWLEDGE;
    }

    // ★ 按需注入能力执行规范知识
    // 当 capability_discover 已发现能力时，将参数填写规范注入 system prompt
    // 使 Agent 在执行 capability_execute 前具备正确的参数构建指引
    const capabilityExecutionKnowledge = consumeCapabilityExecutionKnowledge();
    if (capabilityExecutionKnowledge) {
      agentSystemSuffix += capabilityExecutionKnowledge;
    }

    // ★ 按需注入视觉识别工具使用指引
    // 当 vision_analyze 工具可用时，补充图片识别能力的使用规范
    const hasVisionTool = toolDefinitions.some(
      (t: any) => t.function?.name === 'vision_analyze'
    );
    if (hasVisionTool) {
      agentSystemSuffix += `

## 视觉识别能力
你已启用「视觉识别」工具（vision_analyze）。当用户消息中包含 [Image: image_id, filename] 占位符时：
1. 识别用户问题是否与图片内容相关
2. 调用 vision_analyze 工具，传入 image_id 和具体的分析问题（question）
3. 根据工具返回的识别结果组织回答
4. 若用户问题与图片无关，可忽略图片占位符直接回答
5. 可对同一张图片多次调用工具，提出不同问题进行多角度分析`;
    }

    // 当 read_workspace_file 工具可用时，补充工作空间文件读取能力的使用指引
    const hasReadWsTool = toolDefinitions.some(
      (t: any) => t.function?.name === 'read_workspace_file'
    );
    if (hasReadWsTool) {
      agentSystemSuffix += `

## 工作空间文件读取
你已启用 read_workspace_file 工具。需要查看工作空间文件内容时：
1. 先用 list_workspace_files(recursive=true) 查看文件列表
2. 用 read_workspace_file(path=...) 读取文件内容
3. 图片文件会返回 image_id，可继续调用 vision_analyze(image_id=..., question=...) 识别图片内容`;
    }

    // 在 messages 开头注入 Agent system prompt
    if (messages.length > 0 && messages[0].role === 'system') {
      messages[0] = {
        ...messages[0],
        content: messages[0].content + agentSystemSuffix,
      };
    } else {
      messages.unshift({ role: 'system', content: agentSystemSuffix.trim() });
    }

    for (let i = 0; i < MAX_AGENT_ITERATIONS; i++) {
      // 每次迭代前检查是否已被用户中断
      if (abortSignal.aborted) {
        console.log('[Agent] Aborted by user at step', i + 1);
        sender.send('system-state-update', { state: 'idle', timestamp: Date.now() });
        sender.send('llm-done');
        return;
      }

      // 通知前端：Agent 正在思考
      const thinkingStep: AgentStep = { type: 'thinking', step: i + 1 };
      sender.send('agent-status', thinkingStep);
      // 通知前端：系统状态切换为 thinking
      sender.send('system-state-update', { state: 'thinking', timestamp: Date.now() });
      console.log(`[Agent] Step ${i + 1}: Thinking...`);

      // ★ 真流式改造（docs/Agent真流式改造设计方案.md）：
      // stream:true 消费 delta，reasoning 增量节流推送（前端逐段追加）。
      // content 不在流中转发（工具轮误判防护，见流循环注释），统一在流结束后处理。
      // 兼容性兜底：服务商不支持 stream+tools 时（流启动即失败、零数据）降级重试非流式。
      const acc = new StreamAccumulator();
      const reasoningThrottle = new ReasoningDeltaThrottle((text) => {
        sender.send('agent-status', { type: 'reasoning_delta', step: i + 1, reasoning: text } as AgentStep);
      });

      // 本轮 LLM 响应结果（流式路径由累积器重建；降级路径取非流式 message）
      let assistantMessage: any;
      let finishReason: string | null | undefined;
      // ★ 状态文本修正：首个 content 片到达时发送 content 步骤，将右下角进度
      // 从"推理思考中"切换为"回复生成中"（content 本身仍保守缓冲，流式呈现见下一排期方案）
      let contentStepSent = false;

      try {
        // Agent 路径：用户"不限制"时不传 max_tokens（真正由模型决定上限）；
        // 显式设置值时取与 8192 的较大值，防止工具参数 JSON 被截断导致任务失败。
        // 截断发生时由"tool_calls 解析失败自愈"机制恢复，Agent 不会中途终止
        // ★ 每轮请求前回传用量估算：messages 含上一轮工具结果，tools 含全部 schema，
        //   这是胶囊过去完全看不到的上下文峰值来源
        sendContextUsage(sender, model, {
          messages,
          tools: toolDefinitions,
          conversationId,
          source: 'estimate',
          iteration: i + 1,
        });
        const stream = await createChatStreamWithUsage(client, applyMaxTokens({
          model,
          messages,
          tools: toolDefinitions,
          tool_choice: 'auto',
          temperature: settings.temperature,
          stream: true, // ★ 真流式：delta 实时下发，主进程不再整块等待
        }, resolveAgentMaxTokens(settings.max_tokens)), abortSignal);

        // 流式消费：reasoning 增量节流推送；content 仅累积不转发。
        // 流中无法预知是否工具轮——tool_calls 可能在 content 之后到达，
        // 乐观转发会把工具轮前置的实质回复正文误清空（V1 实测内容丢失）。
        // 修订为保守方案：content 统一在流结束后处理（纯回复轮打字机播放/工具轮静默丢弃），
        // 首字延迟与非流式一致（content 播放起点本就是"全文到手"），思维链流式收益完整保留。
        // 末尾 usage 块（choices 为空）单独捕获，用于覆盖本轮估算值
        let usagePromptTokens: number | undefined;
        for await (const chunk of stream) {
          // 用户中断：跳出循环后走下方统一中断处理
          if (abortSignal.aborted) break;
          if ((chunk as any).usage?.prompt_tokens) {
            usagePromptTokens = (chunk as any).usage.prompt_tokens;
          }
          const choice = chunk.choices?.[0];
          if (!choice) continue;
          if (choice.finish_reason) acc.finishReason = choice.finish_reason;
          const { reasoningDelta, contentDelta } = acc.ingest(choice.delta);
          // 思维链增量 → 节流推送，前端实时追加（真流式核心链路）
          if (reasoningDelta) reasoningThrottle.push(reasoningDelta);
          // ★ 状态文本修正：content 生成开始即推送 content 步骤（仅一次），
          // 让右下角进度从"推理思考中"切换为"回复生成中"——content 仍仅累积不转发
          if (contentDelta && !contentStepSent) {
            contentStepSent = true;
            sender.send('agent-status', { type: 'content', step: i + 1 } as AgentStep);
          }
        }
        if (usagePromptTokens) {
          sendContextUsage(sender, model, {
            conversationId,
            source: 'usage',
            iteration: i + 1,
            promptTokens: usagePromptTokens,
          });
        }

        // 用户在流消费期间中断：flush 已缓冲增量后正常收尾（与改造前中断语义一致）
        if (abortSignal.aborted) {
          reasoningThrottle.finish();
          console.log('[Agent] Aborted by user during stream consumption');
          sender.send('system-state-update', { state: 'idle', timestamp: Date.now() });
          sender.send('llm-done');
          return;
        }

        // 流正常结束：flush 节流缓冲的最后一片 reasoning
        reasoningThrottle.finish();
        if (acc.reasoning) {
          console.log(`[Agent] Step ${i + 1}: Reasoning content streamed (${acc.reasoning.length} chars)`);
        }

        // 重建与非流式结构完全一致的 assistant message（messages 历史回填依赖）
        assistantMessage = acc.buildAssistantMessage();
        finishReason = acc.finishReason;
        // 工具轮 content 静默丢弃（与改造前语义一致），无乐观转发即无需前端重置
      } catch (err: any) {
        // 用户主动中断，正常结束
        if (err.name === 'AbortError' || abortSignal.aborted) {
          console.log('[Agent] Aborted by user during LLM call');
          sender.send('system-state-update', { state: 'idle', timestamp: Date.now() });
          sender.send('llm-done');
          return;
        }
        // ★ 兼容性兜底：流启动即失败且零数据 → 降级重试一次非流式（行为退回改造前）。
        // 流中途失败（已收到部分数据）不重试：半截数据无法拼出可靠响应，走原错误路径
        if (acc.isEmpty()) {
          console.warn('[Agent] Stream call failed, fallback to non-stream:', err.message);
          try {
            const response: OpenAI.Chat.Completions.ChatCompletion = await client.chat.completions.create(
              applyMaxTokens({
                model,
                messages,
                tools: toolDefinitions,
                tool_choice: 'auto',
                temperature: settings.temperature,
              }, resolveAgentMaxTokens(settings.max_tokens)),
              { signal: abortSignal }
            );
            const fallbackChoice = response.choices[0];
            if (!fallbackChoice) {
              throw new Error('LLM 未返回有效响应');
            }
            // 降级（非流式）路径同样能拿到真实 usage，用于刷新指示器
            if (response.usage?.prompt_tokens) {
              sendContextUsage(sender, model, {
                conversationId,
                source: 'usage',
                iteration: i + 1,
                promptTokens: response.usage.prompt_tokens,
              });
            }
            finishReason = fallbackChoice.finish_reason;
            assistantMessage = fallbackChoice.message;
            // 降级路径：思维链无法流式，保持改造前全量推送协议
            const fallbackReasoning = (assistantMessage as any).reasoning_content;
            if (fallbackReasoning && typeof fallbackReasoning === 'string' && fallbackReasoning.trim()) {
              sender.send('agent-status', {
                type: 'reasoning',
                step: i + 1,
                reasoning: fallbackReasoning,
              } as AgentStep);
              console.log(`[Agent] Step ${i + 1}: Reasoning content via fallback (${fallbackReasoning.length} chars)`);
            }
            // 降级路径：最终回复轮在打字机播放前发送 content 步骤，进度同样切换为"回复生成中"
            if (assistantMessage.content && (!assistantMessage.tool_calls || assistantMessage.tool_calls.length === 0)) {
              sender.send('agent-status', { type: 'content', step: i + 1 } as AgentStep);
            }
          } catch (fallbackErr: any) {
            // 降级也失败（含中断）→ 统一错误路径收尾
            if (fallbackErr.name === 'AbortError' || abortSignal.aborted) {
              console.log('[Agent] Aborted by user during fallback call');
              sender.send('system-state-update', { state: 'idle', timestamp: Date.now() });
              sender.send('llm-done');
              return;
            }
            console.error('[Agent] LLM API call failed (stream + fallback):', fallbackErr);
            const errorStep: AgentStep = { type: 'error', step: i + 1, content: fallbackErr.message };
            sender.send('agent-status', errorStep);
            sender.send('system-state-update', { state: 'idle', timestamp: Date.now() });
            sendContextLimitOrError(sender, fallbackErr.message);
            sender.send('llm-done');
            return;
          }
        } else {
          // 流中途失败：走原错误路径
          console.error('[Agent] LLM stream failed mid-flight:', err);
          const errorStep: AgentStep = { type: 'error', step: i + 1, content: err.message };
          sender.send('agent-status', errorStep);
          sender.send('system-state-update', { state: 'idle', timestamp: Date.now() });
          sendContextLimitOrError(sender, err.message);
          sender.send('llm-done');
          return;
        }
      }

      // 注：finishReason / assistantMessage 已在上方流式 try/catch 中赋值
      //（流式路径由 StreamAccumulator 重建；降级路径取非流式 message；reasoning 已增量/全量推送）

      // 情况1：LLM 返回普通文本（无工具调用），Agent 结束 → 流式输出最终回答
      // 注意：不能以 finishReason === 'tool_calls' 作为分流条件——
      // 输出被 max_tokens 截断时 finish_reason 为 'length'，但 tool_calls 可能仍存在（部分调用完整可用），
      // 此时必须走下方工具执行路径 + JSON 解析失败自愈，而非误判为最终回复导致 Agent 中途终止
      if (!assistantMessage.tool_calls || assistantMessage.tool_calls.length === 0) {
        const finalContent = assistantMessage.content || '';
        console.log(`[Agent] Step ${i + 1}: Final response (length: ${finalContent.length})`);

        // 通知前端：系统状态切换为 speaking
        sender.send('system-state-update', { state: 'speaking', timestamp: Date.now() });

        // 流式发送最终内容（模拟流式输出，分块发送）
        // 流式/降级路径统一：content 均未在流中转发（工具轮误判防护），此处播放为唯一出口
        if (finalContent) {
          const chunkSize = 8;
          for (let offset = 0; offset < finalContent.length; offset += chunkSize) {
            const chunk = finalContent.substring(offset, offset + chunkSize);
            sender.send('llm-chunk', chunk);
            // 微小延迟模拟流式效果
            await new Promise(resolve => setTimeout(resolve, 10));
          }
        }

        // 截断检测：finish_reason 为 length 说明触及输出上限（含模型自身上限），按用户配置给出对应指引
        if (finishReason === 'length') {
          sender.send('llm-chunk', buildTruncationNotice(settings.max_tokens));
        }

        // 通知前端：系统状态恢复为 idle
        sender.send('system-state-update', { state: 'idle', timestamp: Date.now() });
        sender.send('llm-done');
        return;
      }

      // 情况2：LLM 请求调用工具
      const toolCalls = assistantMessage.tool_calls;
      console.log(`[Agent] Step ${i + 1}: ${toolCalls.length} tool call(s) requested`);

      // 将 assistant 的 tool_calls 消息加入历史
      messages.push(assistantMessage);

      // 逐个执行工具
      for (const call of toolCalls) {
        const toolName = call.function.name;
        const toolArgsStr = call.function.arguments;

        // 通知前端：正在执行工具
        const toolCallStep: AgentStep = {
          type: 'tool_call',
          step: i + 1,
          tool: toolName,
          args: toolArgsStr,
        };
        sender.send('agent-status', toolCallStep);
        console.log(`[Agent]   Tool call: ${toolName}(${toolArgsStr.substring(0, 100)})`);

        // 解析工具参数
        let args: Record<string, any>;
        try {
          args = JSON.parse(toolArgsStr);
        } catch (err: any) {
          // finish_reason 为 length 时参数 JSON 可能因触及输出上限被截断，
          // 在错误回执中注明，引导 LLM 在下一轮精简参数自我修复
          const lengthHint = finishReason === 'length'
            ? '（参数疑似因输出长度上限被截断，请精简单次输出后重试）'
            : '';
          const result = `工具参数解析失败: ${err.message}${lengthHint}`;
          console.error(`[Agent]   Tool args parse failed:`, err);
          messages.push({ role: 'tool', tool_call_id: call.id, content: result });
          continue;
        }

        // ★ 声明式 HITL 检测（方式 B）：检查工具定义中的 x-hitl 声明
        const toolDef = dynamicToolRegistry.getToolDefinition(toolName);
        const hitlDecl: HITLDeclaration | undefined = toolDef?.function?.['x-hitl'] as HITLDeclaration | undefined;

        if (hitlDecl) {
          // 构建并发送 HITL 请求
          const hitlId = `hitl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
          const hitlMessage = resolveHITLTemplate(hitlDecl.message, args);

          // ★ 处理动态 HITL 类型：从参数中获取实际类型和选项
          let actualHitlType: HITLType;
          let actualOptions: string[] | undefined;

          if (hitlDecl.type === 'dynamic') {
            // 动态 HITL：从工具参数中读取 hitl_type 和 options
            const hitlTypeArg = args.hitl_type as string;
            actualHitlType = hitlTypeArg === 'select' ? HITLType.SELECT : HITLType.INPUT;
            actualOptions = args.options as string[] | undefined;
            console.log(`[HITL] Dynamic HITL resolved: type=${actualHitlType}, options=${actualOptions?.join(',') || 'none'}`);
          } else {
            // 静态 HITL：使用声明中的固定类型
            actualHitlType = hitlDecl.type as HITLType;
            actualOptions = hitlDecl.options?.map(opt => resolveHITLTemplate(opt, args));
          }

          const hitlRequest: HITLRequest = {
            id: hitlId,
            type: actualHitlType,
            title: hitlDecl.type === 'dynamic' ? '信息收集' : `工具确认: ${toolName}`,
            message: hitlMessage,
            options: actualOptions,
            placeholder: hitlDecl.placeholder ? resolveHITLTemplate(hitlDecl.placeholder, args) : undefined,
            timeout: hitlDecl.timeout,
            // ★ 结构化详情块（方案②）：按行保留 markdown 结构，前端分块渲染对比预览
            details: resolveHITLDetails(hitlDecl.details, args),
          };

          // ★ 自动确认（会话级开关）：confirm 型请求可按需跳过等待
          // - 仅影响 CONFIRM；INPUT / SELECT 必须由用户填写，不能自动放行
          // - delete_note 例外：删除不可撤销，始终人工确认
          const autoConfirmHitl =
            actualHitlType === HITLType.CONFIRM &&
            autoConfirm === true &&
            toolName !== 'delete_note';

          if (autoConfirmHitl) {
            // 自动通过：只发送一条可审计状态，不进入 waitForHITLResponse
            sender.send('agent-status', {
              type: 'hitl_auto_approved',
              step: i + 1,
              tool: toolName,
              hitl: hitlRequest,
            } as any);
            console.log(`[HITL] Auto-approved by session switch: ${toolName}`);
          } else {
            // 通知前端：展示 HITL 交互请求
            sender.send('agent-status', {
              type: 'hitl_request',
              step: i + 1,
              tool: toolName,
              hitl: hitlRequest,
            } as any);
            console.log(`[HITL] Declaration HITL triggered for tool ${toolName}, waiting for user response...`);

            // 暂停 Agent Loop，等待用户响应
            const userResponse = await waitForHITLResponse(hitlId, abortSignal, hitlDecl.timeout);

            // 通知前端：HITL 交互完成
            sender.send('agent-status', {
              type: 'hitl_response',
              step: i + 1,
              tool: toolName,
              approved: userResponse.approved,
              value: userResponse.value,
            } as any);

            if (!userResponse.approved) {
              // 用户拒绝 → 将拒绝信息作为工具结果返回给 LLM，不执行工具
              const rejectResult = `用户拒绝了此操作: ${hitlMessage}`;
              console.log(`[HITL] User rejected: ${toolName}`);
              sender.send('agent-status', {
                type: 'tool_result',
                step: i + 1,
                tool: toolName,
                result: rejectResult.substring(0, 300),
              });
              messages.push({ role: 'tool', tool_call_id: call.id, content: rejectResult });
              continue;
            }

            // 用户确认 → 将用户输入/选择附加到工具参数中，继续执行
            if (userResponse.value && actualHitlType === HITLType.INPUT) {
              args._hitl_input = userResponse.value;
            } else if (userResponse.value && actualHitlType === HITLType.SELECT) {
              args._hitl_selection = userResponse.value;
            }
            console.log(`[HITL] User approved: ${toolName}${userResponse.value ? ', value: ' + userResponse.value : ''}`);
          }
        }

        // 查找并执行工具
        let result: string;

        // ★ P1 进度反馈：工具执行期间定期发送心跳，防止用户感觉"卡住"
        // 每 3s 发送 tool_progress 事件，前端展示"调用工具: xxx...（已 Xs）"
        // 同时重置前端安全超时，避免长时间工具调用触发误超时
        const toolStartTime = Date.now();
        const heartbeatTimer = setInterval(() => {
          const elapsed = Date.now() - toolStartTime;
          sender.send('agent-status', {
            type: 'tool_progress',
            step: i + 1,
            tool: toolName,
            elapsed,
          } as AgentStep);
        }, 3000);

        try {
          // ★ P0 修复：包装工具执行超时 + 响应 abortSignal
          // 防止 web_fetch/web_search 等工具挂起导致 Agent Loop 永久阻塞
          // 用户点击"停止"后也能立即中断正在执行的工具
          const toolResult = await executeToolWithTimeout(
            dynamicToolRegistry.executeTool(toolName, args, this.db),
            toolName,
            abortSignal
          );

          if (toolResult === null) {
            result = `未知工具或工具未启用: ${toolName}`;
            console.warn(`[Agent]   Unknown or disabled tool: ${toolName}`);
          } else {
            result = toolResult;
          }
        } catch (err: any) {
          result = `工具执行失败: ${err.message}`;
          console.error(`[Agent]   Tool execution failed:`, err);
        } finally {
          // ★ 清理心跳定时器，防止泄漏
          clearInterval(heartbeatTimer);
        }

        // ★ 方式 A HITL 检测：工具返回 __HITL__: 标记
        if (result.startsWith('__HITL__:')) {
          try {
            const hitlJson = result.replace('__HITL__:', '');
            const hitlRequest: HITLRequest = JSON.parse(hitlJson);

            // 通知前端：展示 HITL 交互请求
            sender.send('agent-status', {
              type: 'hitl_request',
              step: i + 1,
              tool: toolName,
              hitl: hitlRequest,
            } as any);
            console.log(`[HITL] Tool-returned HITL for ${toolName}, waiting for user response...`);

            // 暂停 Agent Loop，等待用户响应
            const userResponse = await waitForHITLResponse(hitlRequest.id, abortSignal, hitlRequest.timeout);

            // 通知前端：HITL 交互完成
            sender.send('agent-status', {
              type: 'hitl_response',
              step: i + 1,
              tool: toolName,
              approved: userResponse.approved,
              value: userResponse.value,
            } as any);

            if (!userResponse.approved) {
              // 用户拒绝 → 将拒绝信息作为工具结果返回给 LLM
              result = `用户拒绝了此操作: ${hitlRequest.message}`;
              console.log(`[HITL] User rejected tool-returned HITL: ${toolName}`);
            } else {
              // 用户确认 → 将用户输入/选择附加到结果中
              result = `用户确认了此操作${userResponse.value ? '，输入: ' + userResponse.value : ''}`;
              console.log(`[HITL] User approved tool-returned HITL: ${toolName}`);
            }
          } catch (parseErr) {
            // HITL 标记解析失败，保留原始结果
            console.error(`[HITL] Failed to parse HITL request from tool result:`, parseErr);
          }
        }

        // 通知前端：工具执行结果
        const toolResultStep: AgentStep = {
          type: 'tool_result',
          step: i + 1,
          tool: toolName,
          result: result.substring(0, 300),
        };
        sender.send('agent-status', toolResultStep);
        console.log(`[Agent]   Tool result: ${result.substring(0, 100)}...`);

        // 拦截情绪表达标记，通过 IPC 通知渲染进程
        if (result.startsWith('__EMOTION__:')) {
          const emotion = result.replace('__EMOTION__:', '');
          sender.send('emotion-update', { emotion, timestamp: Date.now() });
          console.log(`[Agent]   Emotion expressed: ${emotion}`);
          // 返回给 LLM 的结果替换为正常文本
          result = `已表达情绪: ${emotion}`;
        }

        // 拦截自定义表情标记（express_emotion 的 custom_text 模式）：
        // 标记格式为 __EMOTION_CUSTOM__:{text, animation, duration} 的 JSON
        if (result.startsWith('__EMOTION_CUSTOM__:')) {
          const raw = result.replace('__EMOTION_CUSTOM__:', '');
          try {
            const payload = JSON.parse(raw) as { text: string; animation: string; duration: number };
            // 校验必填字段，防止畸形 JSON 导致渲染端异常
            if (typeof payload.text === 'string' && payload.text.length > 0) {
              sender.send('emotion-update', {
                customText: payload.text,
                animation: payload.animation,
                duration: payload.duration,
                timestamp: Date.now(),
              });
              console.log(`[Agent]   Custom expression: ${payload.text} (${payload.animation}, ${payload.duration}ms)`);
              result = `已表达自定义表情: ${payload.text}`;
            } else {
              result = `自定义表情数据无效（text 为空），表达式未显示`;
              console.warn(`[Agent]   Invalid custom expression payload:`, raw);
            }
          } catch (parseErr) {
            // JSON 解析失败：告知 LLM 未成功，便于其重试
            console.error(`[Agent]   Failed to parse custom expression marker:`, parseErr);
            result = `自定义表情标记解析失败，表达式未显示`;
          }
        }

        // 拦截浏览器打开标记：在内置浏览器中打开 URL
        if (result.startsWith('__BROWSER_OPEN__:')) {
          const url = result.replace('__BROWSER_OPEN__:', '');
          const manager = _getBrowserManager?.();
          if (manager) {
            manager.createBrowserWindow(url);
            console.log(`[Agent]   Opened in internal browser: ${url}`);
            result = `已在内置浏览器中打开: ${url}`;
          } else {
            result = `浏览器模块未初始化，无法打开: ${url}`;
          }
        }

        // 拦截浏览器打开标记：在外部浏览器中打开 URL
        if (result.startsWith('__BROWSER_OPEN_EXTERNAL__:')) {
          const url = result.replace('__BROWSER_OPEN_EXTERNAL__:', '');
          await shell.openExternal(url);
          console.log(`[Agent]   Opened in external browser: ${url}`);
          result = `已在外部浏览器中打开: ${url}`;
        }

        // 将工具结果加入消息历史
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: result,
        });
      }

      // 继续循环，让 LLM 基于工具结果继续思考
    }

    // 达到最大迭代次数
    console.warn('[Agent] Reached max iterations');
    sender.send('system-state-update', { state: 'idle', timestamp: Date.now() });
    sender.send('llm-chunk', '\n[Agent 已达到最大迭代次数，任务可能未完成，输入“继续”以继续任务。]');
    sender.send('llm-done');
  }

  /**
   * Agent Loop 一次性调用版本（不发送 IPC 事件，直接返回最终文本结果）
   * 用于插件内部调用等不需要流式输出的场景
   */
  private async runAgentLoopOnce(
    client: OpenAI,
    model: string,
    messages: any[],
    settings: { temperature?: number; max_tokens?: number },
    conversationId?: string
  ): Promise<string> {
    // T1.6a：传入 conversationId 时按会话级挂载列表过滤 MCP 工具（插件调用未传时全量）
    const toolDefinitions = await this.getAgentToolDefinitions(conversationId);

    const agentSystemSuffix = `\n\n你是一个智能助手，可以使用工具来帮助用户完成任务。当需要获取信息或执行操作时，请主动使用合适的工具。请用中文回答。

【自动执行模式】
当前为无人值守的自动执行模式，无法与用户交互确认。请遵循以下规则：
- 对于不可逆操作（如删除、覆盖写入），请谨慎评估风险后再执行，避免造成不可挽回的损失。
- 当信息不足时，基于现有信息做出合理推断，不要暂停等待用户输入。
- 优先选择低风险方案，如有多种方案可选，选择最保守的一个。`;

    if (messages.length > 0 && messages[0].role === 'system') {
      messages[0] = {
        ...messages[0],
        content: messages[0].content + agentSystemSuffix,
      };
    } else {
      messages.unshift({ role: 'system', content: agentSystemSuffix.trim() });
    }

    for (let i = 0; i < MAX_AGENT_ITERATIONS; i++) {
      console.log(`[Agent-Once] Step ${i + 1}: Calling LLM...`);

      // Agent 路径：与 runAgentLoop 一致——不限制时不传，显式值时兜底 ≥8192
      const response = await client.chat.completions.create(applyMaxTokens({
        model,
        messages,
        tools: toolDefinitions,
        tool_choice: 'auto',
        temperature: settings.temperature,
      }, resolveAgentMaxTokens(settings.max_tokens)));

      const choice = response.choices[0];
      if (!choice) {
        return '[Agent 错误: LLM 未返回有效响应]';
      }

      const assistantMessage = choice.message;

      // LLM 返回普通文本（无工具调用），直接返回
      // 不以 finishReason === 'tool_calls' 分流：length 截断时 tool_calls 可能仍可用，走工具路径自愈
      if (!assistantMessage.tool_calls || assistantMessage.tool_calls.length === 0) {
        return assistantMessage.content || '';
      }

      // LLM 请求调用工具
      const toolCalls = assistantMessage.tool_calls;
      messages.push(assistantMessage);

      for (const call of toolCalls) {
        const toolName = call.function.name;
        let result: string;

        try {
          const args = JSON.parse(call.function.arguments);

          // ★ 无人值守模式安全检查：带 x-hitl 声明的敏感工具自动拒绝
          const toolDef = dynamicToolRegistry.getToolDefinition(toolName);
          const hitlDecl = toolDef?.function?.['x-hitl'];
          if (hitlDecl) {
            result = `⚠️ 操作被拒绝：工具「${toolName}」需要用户确认，但当前为自动执行模式，无法与用户交互。请改用其他方式或跳过此操作。`;
          } else {
            // ★ P0 修复：工具执行超时兜底（无人值守模式无 abortSignal，仅超时保护）
            // 防止 web_fetch/web_search 等工具挂起导致插件调用永久阻塞
            const toolResult = await executeToolWithTimeout(
              dynamicToolRegistry.executeTool(toolName, args, this.db),
              toolName
            );
            result = toolResult === null ? `未知工具或工具未启用: ${toolName}` : toolResult;
          }
        } catch (err: any) {
          result = `工具执行失败: ${err.message}`;
        }

        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: result,
        });
      }
    }

    return '[Agent 已达到最大迭代次数，任务可能未完成。]';
  }

  private getGlobalSettings(): Promise<{ system_prompt?: string; temperature?: number; max_tokens?: number }> {
    return new Promise((resolve) => {
      // 优先从激活的人格方案读取
      this.db.get(
        'SELECT * FROM personality_profiles WHERE is_active = 1 LIMIT 1',
        (err, row: any) => {
          if (!err && row) {
            resolve({
              system_prompt: row.system_prompt,
              temperature: row.temperature,
              max_tokens: row.max_tokens,
            });
            return;
          }
          // 兜底：从 app_settings 读取（向后兼容）
          this.db.all(
            "SELECT key, value FROM app_settings WHERE key IN ('system_prompt', 'temperature', 'max_tokens')",
            (err2, rows: any[]) => {
              if (err2 || !rows) {
                resolve({});
                return;
              }
              const settings: any = {};
              rows.forEach((row) => {
                if (row.key === 'temperature') settings.temperature = parseFloat(row.value);
                else if (row.key === 'max_tokens') settings.max_tokens = parseInt(row.value, 10);
                else settings[row.key] = row.value;
              });
              resolve(settings);
            }
          );
        }
      );
    });
  }

  private getProvider(id: string): Promise<LLMProvider | null> {
    return new Promise((resolve, reject) => {
      let query = 'SELECT * FROM llm_providers WHERE id = ?';
      let params = [id];

      if (id === 'default' || !id) {
        query = 'SELECT * FROM llm_providers WHERE is_active = 1 LIMIT 1';
        params = [];
      }

      this.db.get(query, params, (err, row) => {
        if (err) reject(err);
        else resolve(row as LLMProvider);
      });
    });
  }
}

export function initLLM(db: sqlite3.Database) {
  return new LLMService(db);
}
