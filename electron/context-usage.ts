/**
 * 上下文用量估算与窗口解析（纯函数，无第三方依赖）
 *
 * 设计说明：
 * - 前端胶囊只统计「界面可见文本」，会漏掉 system prompt、记忆注入、工具 JSON schema、
 *   Agent 工具结果等，因此真实用量统一由主进程在每次请求前计算并回传。
 * - 这里采用轻量字符加权估算（CJK 约 1 字 ≈ 1 token，ASCII 约 4 字符 ≈ 1 token），
 *   不引入 tokenizer 依赖；服务商返回真实 usage 时由调用方覆盖估算值。
 */

/** 主进程回传给渲染进程的上下文用量事件 */
export interface ContextUsageEvent {
  /** 会话 ID：前端据此过滤，避免其它会话/后台请求污染当前指示器 */
  conversationId?: string;
  /** 本次请求使用的模型名 */
  model: string;
  /** 估算或实测的 prompt token 数 */
  tokens: number;
  /** 模型上下文窗口（tokens） */
  contextWindow: number;
  /** estimate = 本地字符估算；usage = 服务商返回的真实 prompt_tokens */
  source: 'estimate' | 'usage';
  /** Agent 循环轮次（从 1 起）；普通对话可省略 */
  iteration?: number;
}

/** 未识别模型时的默认上下文窗口（本地/小众模型保守取 128K；主流厂商由下方规则命中） */
export const DEFAULT_CONTEXT_WINDOW = 128000;

/**
 * 上下文窗口识别规则（按顺序匹配，先命中者生效）。
 * 规则依据 2026-10 各厂商官方规格，模型名显式带窗口标识时优先采用数字标识。
 */
const CONTEXT_WINDOW_RULES: Array<[RegExp, number]> = [
  // ---- 显式窗口标识（如 qwen3-256k、gpt-5.4-1m）----
  [/(^|[^0-9])2m([^0-9]|$)|2000000/, 2000000],
  [/(^|[^0-9])1m([^0-9]|$)|1000000/, 1000000],
  [/272k|272000/, 272000],
  [/256k|256000/, 256000],
  [/200k|200000/, 200000],
  [/128k|128000/, 128000],
  [/(^|[^0-9])64k([^0-9]|$)|64000/, 64000],
  [/32k|32000/, 32000],
  [/(^|[^0-9])16k([^0-9]|$)|16000/, 16000],
  [/(^|[^0-9])8k([^0-9]|$)|8000/, 8000],
  // ---- 模型家族（2026-10 官方规格）----
  [/gemini/, 1000000], // Gemini 2.5 / 3.x 输入窗口 1M
  [/claude.*4\.6/, 1000000], // Opus / Sonnet 4.6 已 GA 1M
  [/claude/, 200000], // 其余 Claude（4.0–4.5）200K
  [/kimi[-_ ]?k3|(^|[-_ ])k3([._-]|$)/, 1000000],
  [/kimi/, 256000], // Kimi K2/K2.6/K2.7 为 256K（K1 128K 时会略偏保守）
  [/gpt[-_ ]?5/, 272000], // GPT-5.4/5.5 标准窗口 272K（1M 为实验性可选，不默认采用）
  [/deepseek[-_ ]?v[45]/, 1000000], // DeepSeek V4 起官方标配 1M
  [/deepseek/, 128000], // DeepSeek V3 / R1 系 128K（官方 R1 为 64K，第三方多为 128K）
  [/qwen[-_ ]?3|qwen3/, 256000], // Qwen3 系列 256K
  [/qwen/, 128000], // Qwen2.5 等旧版 128K
  [/glm[-_ ]?5/, 1000000], // GLM-5.x 1M
  [/glm[-_ ]?4\.[67]/, 200000], // GLM-4.6 / 4.7 200K
  [/glm/, 128000], // GLM-4.5 及更早 128K
];

/**
 * 判断字符是否属于「接近 1 token/字」的 CJK、全角或 emoji 区间。
 * 这些字符在主流 BPE 词表中很少被合并，直接按字符数计 token 更接近真实值。
 */
function isCjkLike(cp: number): boolean {
  return (
    (cp >= 0x2e80 && cp <= 0xa4cf) || // CJK 部首/符号/汉字/注音等
    (cp >= 0xac00 && cp <= 0xd7af) || // 韩文音节
    (cp >= 0xf900 && cp <= 0xfaff) || // CJK 兼容汉字
    (cp >= 0xfe30 && cp <= 0xfe4f) || // CJK 兼容标点
    (cp >= 0xff00 && cp <= 0xffef) || // 全角字符
    (cp >= 0x1f300 && cp <= 0x1faff) // emoji
  );
}

/**
 * 估算单段文本的 token 数。
 * 按码点遍历，避免把 emoji 等辅助平面字符按两个 UTF-16 单元重复计数。
 */
export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  let cjkCount = 0;
  let otherCount = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    if (isCjkLike(cp)) cjkCount++;
    else otherCount++;
  }
  return cjkCount + Math.ceil(otherCount / 4);
}

/**
 * 估算一次请求的消息体（含工具定义）的 token 数。
 * - 每条消息计入固定的角色/分隔开销
 * - 兼容 string 与多模态数组两种 content 形态
 * - 工具调用的参数 JSON 同样会进入上下文，需要计入
 */
export function estimateMessagesTokens(messages: any[], tools?: any[]): number {
  let total = 0;
  for (const message of messages || []) {
    total += 4; // 消息级固定开销（role、分隔符等）
    const content = message?.content;
    if (typeof content === 'string') {
      total += estimateTextTokens(content);
    } else if (Array.isArray(content)) {
      for (const part of content) {
        if (typeof part === 'string') {
          total += estimateTextTokens(part);
        } else if (part?.type === 'text' && typeof part.text === 'string') {
          total += estimateTextTokens(part.text);
        } else if (part?.type === 'image_url') {
          total += 1024; // 图片按固定上限粗估，避免严重低估视觉请求
        }
      }
    }
    if (Array.isArray(message?.tool_calls)) {
      total += estimateTextTokens(JSON.stringify(message.tool_calls));
    }
  }
  if (Array.isArray(tools) && tools.length > 0) {
    // 工具 schema 每次请求都会下发，是固定的大额开销
    total += estimateTextTokens(JSON.stringify(tools));
  }
  return total;
}

/**
 * 解析模型的上下文窗口。
 * 优先匹配模型名中的显式窗口标识（如 256k / 1m），其次按厂商模型族规则，
 * 两者都不命中时回退默认值，避免对未知本地模型过度乐观。
 */
export function resolveContextWindow(model?: string): number {
  const name = (model || '').toLowerCase();
  for (const [pattern, window] of CONTEXT_WINDOW_RULES) {
    if (pattern.test(name)) return window;
  }
  return DEFAULT_CONTEXT_WINDOW;
}
