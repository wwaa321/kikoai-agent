/**
 * OpenAI 兼容流式响应累积器
 *
 * 用途：Agent Loop 真流式改造（设计方案见 docs/Agent真流式改造设计方案.md）
 * 负责将流式 delta 的三路分片（content / reasoning / tool_calls）拼接为
 * 与非流式响应结构完全一致的对象，供消息历史回填与工具调用解析使用。
 *
 * 设计约束：
 * - 纯函数式累积，不持有 IPC 引用，便于单元测试
 * - reasoning 字段双兼容：reasoning_content（DeepSeek-R1/QwQ/GLM-Zero）
 *   与 reasoning（OpenRouter 等），以首个非空字段锁定来源，不混拼
 * - tool_calls 的 arguments 在流结束前不做任何 JSON 解析（分片可能不完整）
 */

/** 流式 tool_call 的中间累积结构（按 delta.tool_calls[index] 分桶） */
interface ToolCallBucket {
  id: string;
  name: string;
  arguments: string;
}

/** ingest 单个 chunk 后返回的本片新增文本（null 表示该路无新增） */
export interface IngestResult {
  reasoningDelta: string | null;
  contentDelta: string | null;
}

export class StreamAccumulator {
  /** 最终回复文本（逐段 append） */
  content: string = '';
  /** 思考链文本（逐段 append） */
  reasoning: string = '';
  /** 最后一个非空 finish_reason（截断检测用） */
  finishReason: string | null = null;

  /** tool_calls 分桶：index → 累积结构 */
  private toolCallMap = new Map<number, ToolCallBucket>();
  /** reasoning 字段来源锁定：首个非空字段决定，防止服务商双字段同现导致内容重复 */
  private reasoningField: 'reasoning_content' | 'reasoning' | null = null;

  /**
   * 处理单个流式 chunk 的 delta，累积三路分片并返回本片增量
   * @param delta OpenAI 流式 chunk 中的 choices[0].delta
   */
  ingest(delta: any): IngestResult {
    if (!delta) return { reasoningDelta: null, contentDelta: null };

    // ---- content 路：普通回复文本，直接累积 ----
    const contentDelta = typeof delta.content === 'string' ? delta.content : null;
    if (contentDelta) this.content += contentDelta;

    // ---- reasoning 路：思考链文本，双字段兼容 + 首见锁定 ----
    let reasoningDelta: string | null = null;
    if (this.reasoningField === null) {
      // 首见锁定：两个候选字段谁先非空用谁
      if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
        this.reasoningField = 'reasoning_content';
      } else if (typeof delta.reasoning === 'string' && delta.reasoning) {
        this.reasoningField = 'reasoning';
      }
    }
    if (this.reasoningField) {
      const raw = delta[this.reasoningField];
      if (typeof raw === 'string' && raw) {
        this.reasoning += raw;
        reasoningDelta = raw;
      }
    }

    // ---- tool_calls 路：按 index 分桶拼接 ----
    // id / function.name 首片到达记录（后片重复则幂等覆盖）；
    // function.arguments 逐段字符串 append，流结束前不解析
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        if (!tc) continue;
        const idx: number = typeof tc.index === 'number' ? tc.index : 0;
        let bucket = this.toolCallMap.get(idx);
        if (!bucket) {
          bucket = { id: '', name: '', arguments: '' };
          this.toolCallMap.set(idx, bucket);
        }
        if (typeof tc.id === 'string' && tc.id) bucket.id = tc.id;
        if (typeof tc.function?.name === 'string' && tc.function.name) bucket.name = tc.function.name;
        if (typeof tc.function?.arguments === 'string' && tc.function.arguments) {
          bucket.arguments += tc.function.arguments;
        }
      }
    }

    return { reasoningDelta, contentDelta };
  }

  /** 是否未收到任何有效数据（用于降级重试判定：流启动即失败时无半截数据） */
  isEmpty(): boolean {
    return !this.content && !this.reasoning && this.toolCallMap.size === 0;
  }

  /**
   * 流结束：按 index 排序重建与非流式结构完全一致的 tool_calls 数组
   * 注意：不做 JSON.parse 校验，解析失败由既有"工具参数解析失败自愈"机制兜底
   * @returns 无工具调用时返回 undefined（与 OpenAI 非流式 message.tool_calls 缺省行为一致）
   */
  buildToolCalls(): Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }> | undefined {
    if (this.toolCallMap.size === 0) return undefined;
    const sorted = [...this.toolCallMap.entries()].sort((a, b) => a[0] - b[0]);
    return sorted.map(([idx, bucket]) => ({
      // 兜底：个别服务商流式模式下可能不回传 id，生成占位 id 保证结构完整
      id: bucket.id || `call_stream_${idx}_${Date.now()}`,
      type: 'function' as const,
      function: { name: bucket.name, arguments: bucket.arguments },
    }));
  }

  /**
   * 流结束：重建与非流式响应完全一致的 assistant message 对象
   * reasoning_content 字段保留，与非流式现状（SDK 原样对象含该字段）行为逐字节一致
   */
  buildAssistantMessage(): any {
    return {
      role: 'assistant',
      content: this.content,
      reasoning_content: this.reasoning || undefined,
      tool_calls: this.buildToolCalls(),
    };
  }
}

/**
 * reasoning 增量推送节流器
 *
 * 作用：流式 delta 通常非常碎（几十毫秒一片），直接逐片走 IPC 会打爆事件通道。
 * 按"50ms 时间窗 或 累积 ≥64 字符"合并批量推送（保序拼接），流结束时强制 flush。
 * 首片因 lastFlushAt 初始为 0 必然立即发出，保证前端尽快创建 reasoning 步骤。
 *
 * 决策依据：设计方案 3.3 节，用户已确认 50ms / 64 字符参数（2026-09-21）
 */
export class ReasoningDeltaThrottle {
  private buffer: string = '';
  private lastFlushAt: number = 0;

  constructor(
    private readonly flush: (text: string) => void,
    private readonly intervalMs: number = 50,
    private readonly minChars: number = 64
  ) {}

  /** 接收一片增量，满足节流条件则合并推送 */
  push(text: string): void {
    if (!text) return;
    this.buffer += text;
    const now = Date.now();
    // 时间窗到期 或 缓冲超过字符阈值 → 立即 flush
    if (now - this.lastFlushAt >= this.intervalMs || this.buffer.length >= this.minChars) {
      this.doFlush(now);
    }
  }

  /** 流结束时调用：强制清空缓冲，保证最后一片不丢 */
  finish(): void {
    if (this.buffer) this.doFlush(Date.now());
  }

  private doFlush(now: number): void {
    if (!this.buffer) return;
    this.flush(this.buffer);
    this.buffer = '';
    this.lastFlushAt = now;
  }
}
