/**
 * Task Workspace Agent Runner — 独立 Agent Loop
 *
 * 非流式调用 LLM，支持 tool_calls。
 * 不复用 ChatWindow 的 LLM Loop，不复用 DynamicAgentToolRegistry 执行路径。
 *
 * Agent Loop 流程：
 * 1. 读取 Task State
 * 2. 构造系统提示（含 State 信息）
 * 3. 调用 LLM + 工具定义
 * 4. 处理 tool_calls，执行工具
 * 5. 当 task_ws_render_frame 被调用时，帧已写入数据库
 * 6. 通知渲染进程刷新
 */

import type sqlite3 from 'sqlite3';
import { BrowserWindow } from 'electron';
import OpenAI from 'openai';
import type { Frame, TaskState, TriggerType, WidgetPlacement } from './types';
import type { FrameManager } from './frame-manager';
import { MAX_FRAMES_PER_TASK } from './frame-manager';
import type { StateManager } from './state-manager';
import type { TaskManager } from './task-manager';
import type { AgentRunOptions } from './types';
import { getToolDefinitions, executeTool, type ToolExecutionContext } from './agent-tools';
import { getMemoryService } from '../memory-service';
import { dynamicToolRegistry } from '../toolbox-service';
import { executeToolWithTimeout, applyMaxTokens, resolveAgentMaxTokens } from '../llm';

/**
 * Agent Loop 最大轮次
 *
 * Phase B 引入外部工具（web_search/web_fetch/memory_search 等）后，
 * Agent 需要更多轮次进行信息收集。5 轮不足以完成"搜索→抓取→生成帧"流程。
 * 15 轮可覆盖典型场景：3-5 轮信息收集 + 1-2 轮帧生成 + 余量容错。
 */
const MAX_AGENT_ROUNDS = 15;

/** LLM 超时（毫秒） */
const LLM_TIMEOUT = 60_000;

/**
 * Agent 进度事件（推送给渲染进程实时工作流面板）
 *
 * type 说明：
 * - round_start:    Agent 开始新一轮迭代
 * - tool_call:      Agent 正在调用工具
 * - tool_progress:  工具执行心跳（每 3s，前端就地刷新对应 tool_call 条目的耗时）
 * - llm_progress:   LLM 推理心跳（每 3s，此前推理期是反馈真空期，复杂任务无法区分"思考中"与"卡死"）
 * - tool_result:    工具执行完成
 * - frame_generated: 帧已生成
 * - finished:       Agent 工作结束（成功或失败）
 */
export interface AgentProgressEvent {
  taskId: string;
  type: 'round_start' | 'tool_call' | 'tool_progress' | 'llm_progress' | 'tool_result' | 'frame_generated' | 'finished';
  round?: number;
  maxRounds?: number;
  toolName?: string;
  toolArgs?: string;
  result?: string;
  success?: boolean;
  message?: string;
  frameTitle?: string;
  /** 已执行时长（毫秒，仅 tool_progress / llm_progress 时存在） */
  elapsed?: number;
  /** 事件产生时间戳（主进程时钟，前端拉取历史后渲染排序/计算总耗时用） */
  timestamp?: number;
}

/** 每任务进度事件缓冲上限（环形缓冲，防止长任务内存膨胀） */
const PROGRESS_BUFFER_LIMIT = 50;

/**
 * 不适用于任务空间的外部工具黑名单（Phase B）
 *
 * 这些工具依赖 ChatWindow 的 IPC 机制或语义上与任务空间无关：
 * - express_emotion: 依赖 ChatWindow 侧边栏情绪面板
 * - search_conversations / get_conversation_messages: 对话历史检索依赖会话上下文
 * - ask_user: HITL 动态交互依赖 ChatWindow 面板（Phase C 再考虑帧内 HITL）
 */
const EXCLUDED_TOOLS = new Set([
  'express_emotion',
  'search_conversations',
  'get_conversation_messages',
  'ask_user',
]);

/**
 * P1: 提取单个 Widget 的精简数据摘要（用于注入"当前帧上下文"）
 *
 * 设计目标：
 * - 让下一帧 Agent 能"看到"上一帧的关键实体名/数据点，避免完全断片
 * - 严格控制 token 量，避免上下文随帧数据膨胀（设计文档 §14.2 权衡 #3）
 * - 按 Widget 类型分发提取规则，保留语义结构
 *
 * 截断策略（每种类型独立）：
 * - DataTable: 列名 + 前 2 行数据
 * - MetricCard: 前 4 个指标
 * - MarkdownText: 前 150 字符
 * - ComparisonGrid: 前 3 个对比项的 name + specs 键
 * - InfoCard: title + content 前 100 字符
 * - TimelineView: 前 3 个事件的 time + title
 * - Diagram: 节点数 + 前 5 个节点 label
 * - PaperList: 前 2 篇论文的标题
 * - EvidenceBoard: 证据数 + 立场统计
 * - ClaimVerifyCard: 结论前 80 字符 + verdict + confidence
 * - Mermaid: 图表类型声明（首行）+ 源码行数
 */
function summarizeWidgetData(widget: WidgetPlacement): string {
  const data = widget.data || {};
  const title = widget.title ? `「${widget.title}」` : '';

  try {
    switch (widget.type) {
      case 'DataTable': {
        const columns = Array.isArray(data.columns) ? data.columns.slice(0, 8) : [];
        const rows = Array.isArray(data.rows) ? data.rows.slice(0, 2) : [];
        const rowsStr = rows.map(r => `[${(Array.isArray(r) ? r : []).slice(0, 8).join(', ')}]`).join(' / ');
        return `DataTable${title} 列=[${columns.join(', ')}] 前${rows.length}行: ${rowsStr || '(无数据)'}`;
      }
      case 'MetricCard': {
        const metrics = Array.isArray(data.metrics) ? data.metrics.slice(0, 4) : [];
        const metricsStr = metrics.map((m: any) => `${m.label}=${m.value}${m.unit || ''}`).join(', ');
        return `MetricCard${title} 指标: ${metricsStr || '(无)'}`;
      }
      case 'MarkdownText': {
        const content = typeof data.content === 'string' ? data.content.slice(0, 150) : '';
        return `MarkdownText${title} 内容前150字: ${content || '(空)'}`;
      }
      case 'ComparisonGrid': {
        const items = Array.isArray(data.items) ? data.items.slice(0, 3) : [];
        const itemsStr = items.map((it: any) => `${it.name || '?'}(${it.specs ? Object.keys(it.specs).join('/') : ''})`).join(', ');
        return `ComparisonGrid${title} 对比项: ${itemsStr || '(无)'}`;
      }
      case 'InfoCard': {
        const t = typeof data.title === 'string' ? data.title : '';
        const c = typeof data.content === 'string' ? data.content.slice(0, 100) : '';
        return `InfoCard${title} 标题=${t} 内容前100字: ${c}`;
      }
      case 'TimelineView': {
        const events = Array.isArray(data.events) ? data.events.slice(0, 3) : [];
        const eventsStr = events.map((e: any) => `${e.time || '?'}·${e.title || '?'}`).join(' / ');
        return `TimelineView${title} 事件: ${eventsStr || '(无)'}`;
      }
      case 'Diagram': {
        const nodes = Array.isArray(data.nodes) ? data.nodes : [];
        const labels = nodes.slice(0, 5).map((n: any) => n.label || '?').join(', ');
        return `Diagram${title} 节点数=${nodes.length} 前5标签: ${labels || '(无)'}`;
      }
      case 'DataChart': {
        const chartType = typeof data.type === 'string' ? data.type : '?';
        const seriesArr = Array.isArray(data.series) ? data.series : [];
        const seriesNames = seriesArr.slice(0, 3).map((s: any) => s.name || '?').join(', ');
        const firstDataLen = Array.isArray(seriesArr[0]?.data) ? seriesArr[0].data.length : 0;
        return `DataChart${title} 类型=${chartType} 系列数=${seriesArr.length} 系列=[${seriesNames || '(无)'}] 首系列数据点=${firstDataLen}`;
      }
      case 'PaperList': {
        const papers = Array.isArray(data.papers) ? data.papers.slice(0, 2) : [];
        const titles = papers.map((p: any) => p.title || '?').join(' / ');
        return `PaperList${title} 论文数=${Array.isArray(data.papers) ? data.papers.length : 0} 前2篇: ${titles || '(无)'}`;
      }
      case 'EvidenceBoard': {
        const items = Array.isArray(data.items) ? data.items : [];
        // 立场统计：让下一帧 Agent 能感知证据平衡性
        const stanceCounts = items.reduce((acc: any, it: any) => {
          if (it.stance) acc[it.stance] = (acc[it.stance] || 0) + 1;
          return acc;
        }, {});
        const stanceStr = `支持${stanceCounts.supports || 0}/反对${stanceCounts.contradicts || 0}/中立${stanceCounts.neutral || 0}`;
        return `EvidenceBoard${title} 证据数=${items.length} 立场: ${stanceStr}`;
      }
      case 'ClaimVerifyCard': {
        const claim = typeof data.claim === 'string' ? data.claim.slice(0, 80) : '';
        return `ClaimVerifyCard${title} 结论前80字: ${claim || '(无)'} verdict=${data.verdict || '?'} confidence=${data.confidence || '?'}`;
      }
      case 'Mermaid': {
        const chart = typeof data.chart === 'string' ? data.chart : '';
        const lines = chart ? chart.split('\n').length : 0;
        // 首行为图表类型声明（如 graph TD / sequenceDiagram），让下一帧感知图的种类
        const firstLine = (chart.split('\n')[0] || '').trim();
        return `Mermaid${title} 声明=${firstLine} 行数=${lines}`;
      }
      default:
        return `Unknown[${widget.type}]${title}`;
    }
  } catch (err) {
    // 提取失败时返回最小信息，避免影响主流程
    return `${widget.type}${title} (摘要提取失败)`;
  }
}

/**
 * 安全解析 LLM 返回的 tool_call arguments JSON
 *
 * LLM（特别是国产模型）有时会返回包含以下格式问题的 JSON：
 * 1. 字符串值中包含未转义的控制字符（如 \n）
 * 2. 字符串值中包含未转义的双引号（如 "被誉为"万国建筑博览馆""）
 * 3. JSON 被 markdown 代码块包裹
 * 4. JSON 尾部有多余字符
 *
 * 本函数依次尝试多种修复策略。
 *
 * 全部修复尝试失败时抛出含诊断信息的 Error（参考 memory-service.ts
 * parseCognitiveUpdateResult 的错误返回方式），由调用方捕获后构造
 * 明确回执给 LLM，使其有机会在下一轮自我修复。
 * 避免静默返回空对象 {} 导致下游校验失败却不知根因。
 *
 * @param raw LLM 返回的 arguments 原始字符串
 * @param finishReason 本轮 LLM 响应的 finish_reason，用于诊断是否被 max_tokens 截断
 */
function safeParseArguments(raw: string, finishReason?: string): any {
  // 保存最后一次错误信息，用于最终诊断
  let lastErrorMsg = '';

  // 第一次尝试：直接解析
  try {
    return JSON.parse(raw);
  } catch (firstErr) {
    lastErrorMsg = firstErr instanceof Error ? firstErr.message : String(firstErr);
    console.warn(`[TaskWorkspace] JSON.parse failed (attempt 1): ${lastErrorMsg}`);
  }

  // 第二次尝试：修复未转义控制字符
  try {
    const fixed = fixUnescapedControlChars(raw);
    return JSON.parse(fixed);
  } catch (secondErr) {
    lastErrorMsg = secondErr instanceof Error ? secondErr.message : String(secondErr);
    console.warn(`[TaskWorkspace] JSON.parse failed (attempt 2 after control char fix): ${lastErrorMsg}`);
  }

  // 第三次尝试：修复未转义双引号 + 控制字符
  try {
    const fixed = fixUnescapedQuotes(fixUnescapedControlChars(raw));
    return JSON.parse(fixed);
  } catch (thirdErr) {
    lastErrorMsg = thirdErr instanceof Error ? thirdErr.message : String(thirdErr);
    console.warn(`[TaskWorkspace] JSON.parse failed (attempt 3 after quote fix): ${lastErrorMsg}`);
  }

  // 第四次尝试：截取第一个完整 JSON 对象
  try {
    const trimmed = extractFirstJsonObject(raw);
    if (trimmed && trimmed !== raw) {
      return JSON.parse(trimmed);
    }
  } catch (fourthErr) {
    lastErrorMsg = fourthErr instanceof Error ? fourthErr.message : String(fourthErr);
    console.warn(`[TaskWorkspace] JSON.parse failed (attempt 4 after extract): ${lastErrorMsg}`);
  }

  // 第五次尝试：全套修复（markdown 清理 + 控制字符 + 双引号 + 截取）
  try {
    let cleaned = raw
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```\s*$/, '');
    cleaned = fixUnescapedQuotes(fixUnescapedControlChars(cleaned));
    const trimmed = extractFirstJsonObject(cleaned);
    if (trimmed) {
      return JSON.parse(trimmed);
    }
  } catch (fifthErr) {
    lastErrorMsg = fifthErr instanceof Error ? fifthErr.message : String(fifthErr);
    console.warn(`[TaskWorkspace] JSON.parse failed (attempt 5 after full cleanup): ${lastErrorMsg}`);
  }

  console.error(`[TaskWorkspace] All JSON parse attempts failed. Raw length: ${raw.length}`);
  console.error(`[TaskWorkspace] Raw arguments (first 2000 chars): "${raw.substring(0, 2000)}"`);

  // 打印最后一次错误位置附近的上下文
  const posMatch = lastErrorMsg.match(/position (\d+)/);
  if (posMatch) {
    const pos = parseInt(posMatch[1], 10);
    const ctxStart = Math.max(0, pos - 60);
    const ctxEnd = Math.min(raw.length, pos + 60);
    console.error(`[TaskWorkspace] Error context (pos ${pos}): ...${raw.substring(ctxStart, ctxEnd)}...`);
    console.error(`[TaskWorkspace] Char at pos ${pos}: '${raw[pos]}' (code: ${raw.charCodeAt(pos)})`);
  }

  // 全部修复尝试失败：抛出含诊断信息的 Error
  // 参考 memory-service.ts parseCognitiveUpdateResult 的错误返回方式，
  // 让 Agent Loop 捕获后构造明确回执给 LLM，使其有机会在下一轮自我修复。
  // 避免静默返回空对象 {} 导致下游帧校验失败却不知根因（如"帧标题不能为空"）。
  const finishReasonHint = finishReason === 'length'
    ? `finish_reason 为 length，JSON 参数可能因 max_tokens 不足被截断，请精简数据量（如减少 DataTable 行数、缩短 MarkdownText 内容）后重试。`
    : `finish_reason 为 ${finishReason || 'unknown'}，请检查 JSON 参数格式是否合法。`;

  throw new Error(
    `JSON 参数解析失败（5 次修复尝试均失败）。${finishReasonHint} ` +
    `解析错误: ${lastErrorMsg}。` +
    `原始内容片段（前 500 字）: ${raw.substring(0, 500)}`,
  );
}

/**
 * 修复 JSON 字符串值中的未转义控制字符
 *
 * 遍历字符串，在双引号内部时将 \n \r \t 替换为转义形式 \\n \\r \\t
 * 正确处理反斜杠转义和嵌套引号
 */
function fixUnescapedControlChars(raw: string): string {
  let result = '';
  let inString = false;
  let escaped = false;

  for (let i = 0; i < raw.length; i++) {
    const char = raw[i];

    if (escaped) {
      // 前一个字符是反斜杠，当前字符是转义序列的一部分
      result += char;
      escaped = false;
      continue;
    }

    if (char === '\\') {
      result += char;
      escaped = true;
      continue;
    }

    if (char === '"') {
      inString = !inString;
      result += char;
      continue;
    }

    if (inString) {
      // 在字符串值内部，替换未转义的控制字符
      if (char === '\n') {
        result += '\\n';
        continue;
      }
      if (char === '\r') {
        result += '\\r';
        continue;
      }
      if (char === '\t') {
        result += '\\t';
        continue;
      }
    }

    result += char;
  }

  return result;
}

/**
 * 修复 JSON 字符串值中的未转义双引号
 *
 * LLM 经常在字符串值内部使用未转义的 ASCII 双引号，
 * 例如 "被誉为"万国建筑博览馆"" 应为 "被誉为\"万国建筑博览馆\""
 *
 * 启发式规则：
 * 在字符串值内部遇到 " 时，检查下一个非空白字符：
 * - 如果是 , } ] : → 认为是字符串结束引号
 * - 否则 → 认为是未转义的内部引号，转义为 \"
 */
function fixUnescapedQuotes(raw: string): string {
  let result = '';
  let inString = false;
  let escaped = false;

  for (let i = 0; i < raw.length; i++) {
    const char = raw[i];

    if (escaped) {
      result += char;
      escaped = false;
      continue;
    }

    if (char === '\\') {
      result += char;
      escaped = true;
      continue;
    }

    if (char === '"') {
      if (!inString) {
        // 字符串开始
        inString = true;
        result += char;
      } else {
        // 在字符串内部，判断这是结束引号还是未转义的内部引号
        // 查找下一个非空白字符
        let j = i + 1;
        while (j < raw.length && (raw[j] === ' ' || raw[j] === '\t' || raw[j] === '\n' || raw[j] === '\r')) {
          j++;
        }
        const nextChar = raw[j];

        // 如果下一个非空白字符是 JSON 结构字符，则认为是结束引号
        if (nextChar === ',' || nextChar === '}' || nextChar === ']' || nextChar === ':') {
          inString = false;
          result += char;
        } else {
          // 未转义的内部引号，转义为 \"
          result += '\\"';
        }
      }
      continue;
    }

    result += char;
  }

  return result;
}

/**
 * 从可能包含多余字符的字符串中提取第一个完整的 JSON 对象
 *
 * 通过匹配花括号深度来定位 JSON 对象的结束位置
 */
function extractFirstJsonObject(raw: string): string | null {
  const start = raw.indexOf('{');
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < raw.length; i++) {
    const char = raw[i];

    if (escaped) {
      escaped = false;
      continue;
    }
    if (char === '\\') {
      escaped = true;
      continue;
    }
    if (char === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;

    if (char === '{') depth++;
    else if (char === '}') {
      depth--;
      if (depth === 0) {
        return raw.substring(start, i + 1);
      }
    }
  }

  return null; // 未找到完整 JSON 对象
}

/** 数据库中的 provider 行 */
interface DBProvider {
  id: string;
  name: string;
  api_key: string;
  base_url: string;
  models: string;       // JSON: string[]
  is_active: number;
}

/** 数据库中的全局设置 */
interface DBSettings {
  system_prompt?: string;
  temperature?: number;
  max_tokens?: number;
}

export class TaskWorkspaceAgentRunner {
  constructor(
    private db: sqlite3.Database,
    private taskManager: TaskManager,
    private frameManager: FrameManager,
    private stateManager: StateManager,
  ) {}

  /**
   * 每任务进度事件环形缓冲（taskId → 事件列表，上限 PROGRESS_BUFFER_LIMIT）
   *
   * 解决订阅时机竞态：前端 TaskWorkbench 在创建任务后才挂载订阅，
   * 挂载前产生的进度事件通过此缓冲供 getAgentProgress 拉取补齐。
   * 任务删除时通过 clearProgressBuffer 清理。
   */
  private readonly progressBuffers = new Map<string, AgentProgressEvent[]>();

  /**
   * 构建外部工具适配层（Phase B）
   *
   * 从 dynamicToolRegistry 获取当前可用的工具（核心工具始终可用，
   * 扩展工具仅在用户于工具箱中启用时可用），经过滤后返回定义和执行器。
   *
   * 过滤规则：
   * 1. 排除 EXCLUDED_TOOLS 中的工具（依赖 ChatWindow IPC 或语义不相关）
   * 2. 排除任务空间自身工具（task_ws_render_frame / task_ws_update_state，由本地 executeTool 处理）
   * 3. 排除带 x-hitl 声明的工具（任务空间无 HITL 面板，无法安全执行）
   *
   * 工具执行委托给 dynamicToolRegistry.executeTool(name, args, db)，
   * 自动路由到正确的 execute 方法，无需重复实现执行逻辑。
   */
  private buildExternalTools(): {
    definitions: any[];
    execute: (name: string, args: any, db: sqlite3.Database) => Promise<string | null>;
  } {
    const availableTools = dynamicToolRegistry.getAvailableTools();

    const filtered = availableTools.filter(tool => {
      const name = tool.definition.function.name;
      // 排除黑名单工具
      if (EXCLUDED_TOOLS.has(name)) return false;
      // 排除任务空间自身工具
      if (name === 'task_ws_render_frame' || name === 'task_ws_update_state') return false;
      // 排除带 x-hitl 声明的工具（任务空间无 HITL 面板，无法安全执行）
      if ((tool.definition.function as any)['x-hitl']) return false;
      return true;
    });

    const definitions = filtered.map(t => t.definition);
    const nameSet = new Set(filtered.map(t => t.definition.function.name));

    console.log(`[TaskWorkspace] External tools injected: ${[...nameSet].join(', ') || '(none)'}`);

    return {
      definitions,
      execute: async (name, args, db) => {
        if (!nameSet.has(name)) return null;
        // 通过 dynamicToolRegistry 执行，自动路由到正确的 execute 方法
        return dynamicToolRegistry.executeTool(name, args, db);
      },
    };
  }

  /**
   * 运行一次 Agent Loop，生成下一帧（或重新生成当前帧）
   */
  async run(options: AgentRunOptions): Promise<Frame | null> {
    const { taskId, triggerMessage, triggerType, currentFrameContext, isRebuild } = options;

    // 帧数上限前置校验（设计文档 10.1 节：单任务帧数 ≤ 100）
    // rebuild 场景为覆盖当前帧记录，不增加帧数，无需校验；
    // 仅对"生成下一帧"场景拦截，避免达上限后浪费 LLM 调用
    if (!isRebuild) {
      const currentCount = await this.frameManager.countFrames(taskId);
      if (currentCount >= MAX_FRAMES_PER_TASK) {
        const errMsg = `帧数已达上限（${MAX_FRAMES_PER_TASK}），无法继续创建新帧。请标记任务完成或归档后新建任务。`;
        this.notifyAgentProgress(taskId, { type: 'finished', success: false, message: errMsg });
        this.notifyFrameError(taskId, errMsg);
        return null;
      }
    }

    // 1. 读取 Task State
    const state = await this.stateManager.getState(taskId);

    // 2. 获取 provider 配置
    const provider = await this.getProvider();
    if (!provider) {
      throw new Error('未找到活跃的 LLM Provider，请先在设置中配置');
    }

    const settings = await this.getGlobalSettings();

    // 3. 创建 OpenAI client
    const client = new OpenAI({
      apiKey: provider.api_key,
      baseURL: provider.base_url,
      timeout: LLM_TIMEOUT,
    });

    // 4. 确定模型
    // 优先使用用户在对话窗口中选择的模型（preferredModel），
    // 其次回退到 provider.models 列表中的第一个
    let model: string | undefined;
    try {
      const modelList: string[] = JSON.parse(provider.models || '[]');
      if (options.preferredModel && modelList.includes(options.preferredModel)) {
        // 用户选择的模型在可用列表中，直接使用
        model = options.preferredModel;
      } else if (Array.isArray(modelList) && typeof modelList[0] === 'string') {
        // 回退到列表第一个
        model = modelList[0];
      }
    } catch {
      model = undefined;
    }

    // 5. 构造系统提示（注入人格配置 + 记忆上下文 + 当前时间）
    const memoryPrompt = await this.buildMemoryContext(triggerMessage);
    const systemPrompt = this.buildSystemPrompt(
      state,
      currentFrameContext ?? null,
      isRebuild,
      settings.system_prompt,
      memoryPrompt,
    );

    // 6. 构造消息列表
    const messages: any[] = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: triggerMessage },
    ];

    // 7. 工具定义：任务空间自身 2 个工具 + 外部可用工具（Phase B）
    const externalTools = this.buildExternalTools();
    const tools = [
      ...getToolDefinitions(),           // task_ws_render_frame + task_ws_update_state
      ...externalTools.definitions,      // 动态获取的已启用外部工具（current_time/web_search/memory_search 等）
    ];

    // 8. 构造工具执行上下文（含 db 供外部工具执行使用）
    const toolCtx: ToolExecutionContext = {
      taskId,
      frameManager: this.frameManager,
      stateManager: this.stateManager,
      isRebuild: isRebuild ?? false,
      db: this.db,
    };

    // 9. Agent Loop
    for (let round = 0; round < MAX_AGENT_ROUNDS; round++) {
      console.log(`[TaskWorkspace] Agent round ${round + 1}`);
      this.notifyAgentProgress(taskId, { type: 'round_start', round: round + 1, maxRounds: MAX_AGENT_ROUNDS });

      // Agent 路径：用户"不限制"（0）时不传 max_tokens，真正由模型决定上限；
      // 显式设置值时兜底 ≥8192，避免 function calling 的 arguments JSON 被截断
      // ★ 反馈链修复：LLM 推理心跳。工具执行有 tool_progress 心跳，
      // 但推理期此前是反馈真空期——复杂任务一轮推理可达 30s+，
      // 前端无任何事件，用户无法区分"思考中"与"卡死"。
      const llmStartTime = Date.now();
      const llmHeartbeat = setInterval(() => {
        this.notifyAgentProgress(taskId, {
          type: 'llm_progress',
          round: round + 1,
          elapsed: Date.now() - llmStartTime,
        });
      }, 3000);

      let response;
      try {
        response = await client.chat.completions.create(applyMaxTokens({
          model: model || 'gpt-4o-mini',
          messages,
          tools: tools as any,
          temperature: settings.temperature ?? 0.7,
        }, resolveAgentMaxTokens(settings.max_tokens)));
      } finally {
        // 无论成功/失败/超时都必须停止心跳，防止定时器泄漏持续发事件
        clearInterval(llmHeartbeat);
      }

      const choice = response.choices[0];
      const assistantMessage = choice.message;

      // 日志：finish_reason 帮助诊断是否被截断
      console.log(`[TaskWorkspace] finish_reason: ${choice.finish_reason}`);

      // 加入消息历史
      messages.push(assistantMessage);

      // 如果没有 tool_calls，说明 Agent 想直接说话（不正常）
      if (!assistantMessage.tool_calls || assistantMessage.tool_calls.length === 0) {
        console.warn('[TaskWorkspace] Agent returned content without tool_calls');
        this.notifyAgentProgress(taskId, { type: 'finished', success: false, message: 'Agent 未调用工具，无法生成帧' });
        break;
      }

      // 执行工具调用
      let frameGenerated = false;
      for (const toolCall of assistantMessage.tool_calls) {
        const toolName = toolCall.function.name;
        const rawArgs = toolCall.function.arguments;
        // 使用安全解析：自动修复 LLM 返回的 JSON 格式问题
        // 解析失败时 safeParseArguments 会抛出含诊断信息的 Error（含 finishReason 判断
        // 是否被 max_tokens 截断），此处捕获后构造明确回执给 LLM，使其有机会在下一轮
        // 自我修复，避免静默返回空对象 {} 导致下游帧校验失败（如"帧标题不能为空"）
        let args: any;
        let parseError: string | null = null;
        try {
          args = safeParseArguments(rawArgs, choice.finish_reason);
        } catch (parseErr: any) {
          parseError = parseErr.message;
          args = {};
        }

        // 解析失败：跳过工具执行，构造错误回执让 LLM 在下一轮修正参数
        if (parseError) {
          const errMsg = `工具参数 JSON 解析失败: ${parseError}。请确保返回合法的 JSON 参数对象，包含 title（非空字符串）、widgets（数组）等必填字段，且字符串值中不包含未转义的双引号或控制字符。`;
          console.error(`[TaskWorkspace] Arguments parse failed for tool ${toolName}: ${parseError}`);

          // 通知前端：工具调用与结果（失败）
          this.notifyAgentProgress(taskId, {
            type: 'tool_call',
            round: round + 1,
            toolName,
            toolArgs: '(参数解析失败)',
          });
          this.notifyAgentProgress(taskId, {
            type: 'tool_result',
            round: round + 1,
            toolName,
            result: errMsg.substring(0, 500),
            success: false,
          });

          // 将解析错误作为 tool result 返回给 LLM，使其能在下一轮自我修复
          messages.push({
            role: 'tool',
            tool_call_id: toolCall.id,
            content: errMsg,
          });
          continue;  // 跳过后续工具执行，直接处理下一个 toolCall
        }

        console.log(`[TaskWorkspace] Tool call: ${toolName}`, JSON.stringify(args).substring(0, 200));

        // 通知前端：Agent 正在调用工具
        this.notifyAgentProgress(taskId, {
          type: 'tool_call',
          round: round + 1,
          toolName,
          toolArgs: JSON.stringify(args).substring(0, 300),
        });

        // 如果是 render_frame 且不是 rebuild，需要设置 triggerMessage 和 triggerType
        if (toolName === 'task_ws_render_frame' && !isRebuild) {
          args._triggerMessage = triggerMessage;
          args._triggerType = triggerType;
        }

        // 执行工具，捕获失败状态
        // 路由：任务空间自身工具走本地 executeTool，外部工具走 dynamicToolRegistry（Phase B）
        let toolSucceeded = true;
        let result: string;

        // ★ P1 进度反馈：工具执行期间定期发送心跳，防止前端长时间无响应
        const toolStartTime = Date.now();
        const heartbeatTimer = setInterval(() => {
          const elapsed = Date.now() - toolStartTime;
          this.notifyAgentProgress(taskId, {
            type: 'tool_progress',
            round: round + 1,
            toolName,
            elapsed,
          });
        }, 3000);

        try {
          if (toolName === 'task_ws_render_frame' || toolName === 'task_ws_update_state') {
            // 任务空间自身工具
            result = await executeTool(toolName, args, toolCtx).catch((err: Error) => {
              toolSucceeded = false;
              const errMsg = `工具执行失败: ${err.message}。请检查参数并重试，确保 title 不为空且 JSON 参数格式正确。`;
              console.error(`[TaskWorkspace] Tool execution failed: ${err.message}`);
              return errMsg;
            });
          } else {
            // 外部工具，委托给 dynamicToolRegistry 执行
            // ★ P0 修复：工具执行超时兜底（60s），防止 web_fetch/web_search 等工具挂起
            // 导致任务空间 Agent 永久阻塞。任务空间无 abortSignal，仅超时保护。
            const extResult = await executeToolWithTimeout(
              externalTools.execute(toolName, args, this.db),
              toolName
            ).catch((err: Error) => {
              toolSucceeded = false;
              console.error(`[TaskWorkspace] External tool execution failed: ${err.message}`);
              return `外部工具执行失败: ${err.message}`;
            });
            result = extResult ?? `工具未找到: ${toolName}`;
          }
        } finally {
          // ★ 清理心跳定时器，防止泄漏
          clearInterval(heartbeatTimer);
        }
        console.log(`[TaskWorkspace] Tool result: ${result}`);

        // 通知前端：工具执行完成
        this.notifyAgentProgress(taskId, {
          type: 'tool_result',
          round: round + 1,
          toolName,
          result: result.substring(0, 500),
          success: toolSucceeded,
        });

        messages.push({
          role: 'tool',
          tool_call_id: toolCall.id,
          content: result,
        });

        // 只有工具执行成功时才标记帧已生成
        if (toolName === 'task_ws_render_frame' && toolSucceeded) {
          frameGenerated = true;
        }
      }

      // 如果帧已生成，更新任务的 current_frame_id
      if (frameGenerated) {
        const latestFrame = await this.frameManager.getLatestFrame(taskId);
        if (latestFrame) {
          const frameCount = await this.frameManager.countFrames(taskId);
          await this.taskManager.updateCurrentFrame(taskId, latestFrame.id, frameCount);

          // P0: State 更新兜底检查（设计文档 §14.1 风险表承诺的缓解措施）
          // Agent Loop 结束时检查 State 是否被 Agent 主动更新过；若未更新则记录警告并兜底
          await this.ensureStateUpdated(taskId, state, latestFrame);

          // 按帧累积摘要：将该帧的 contextSummary 记录到 frameSummaries，
          // 供后续帧构建"历史帧一览"，避免帧数过多后 Agent 遗忘早期内容
          await this.recordFrameSummary(taskId, latestFrame);

          // 通知前端：帧已生成
          this.notifyAgentProgress(taskId, {
            type: 'frame_generated',
            round: round + 1,
            frameTitle: latestFrame.title,
          });
          this.notifyAgentProgress(taskId, { type: 'finished', success: true, message: `帧「${latestFrame.title}」已生成` });

          // 通知渲染进程
          this.notifyFrameRendered(taskId, latestFrame);

          return latestFrame;
        }
      }
    }

    // 超过最大轮次仍未生成帧
    console.warn('[TaskWorkspace] Agent reached max rounds without generating frame');
    this.notifyAgentProgress(taskId, {
      type: 'finished',
      success: false,
      message: `Agent 在 ${MAX_AGENT_ROUNDS} 轮迭代后仍未成功生成帧，可能是 LLM 返回的参数格式有误或信息收集耗时过长。请尝试重新生成或检查 LLM 模型兼容性。`,
    });
    this.notifyFrameError(taskId, `Agent 在 ${MAX_AGENT_ROUNDS} 轮迭代后仍未成功生成帧，可能是 LLM 返回的参数格式有误或信息收集耗时过长。请尝试重新生成或检查 LLM 模型兼容性。`);
    return null;
  }

  /**
   * P0: State 更新兜底检查
   *
   * 检查 Agent 是否在本次 Loop 中主动调用了 task_ws_update_state。
   * 判定方式：对比 State.updatedAt 与 Loop 开始前的 state.updatedAt。
   *
   * 兜底策略（仅当 Agent 未更新时触发）：
   * - completedItems 追加 latestFrame.title（标记此帧已完成）
   * - contextSummary 写入帧标题作为最小摘要，避免下一帧 Agent 完全无上下文
   * - currentPhase 保持不变（无法智能推断阶段）
   *
   * 注意：兜底仅作为"避免完全断片"的最低保障，Agent 主动更新永远是首选
   */
  private async ensureStateUpdated(
    taskId: string,
    stateBeforeRun: TaskState | null,
    latestFrame: Frame,
  ): Promise<void> {
    const stateAfter = await this.stateManager.getState(taskId);
    if (!stateAfter) {
      // State 不存在（异常情况），初始化并写入兜底
      await this.stateManager.initState(taskId);
      await this.stateManager.updateState(taskId, {
        completedItems: [latestFrame.title],
        currentPhase: null,
        pendingItems: [],
        contextSummary: `已生成帧「${latestFrame.title}」`,
      });
      console.warn(`[TaskWorkspace] State missing after frame generation, initialized with fallback for task ${taskId}`);
      return;
    }

    // 对比 updatedAt：若一致说明 Agent 未调用 update_state
    if (stateBeforeRun && stateAfter.updatedAt === stateBeforeRun.updatedAt) {
      console.warn(`[TaskWorkspace] Agent did not call task_ws_update_state, applying fallback for task ${taskId}`);
      // 合并兜底：保留 Agent 之前的 State，仅追加本帧完成项
      // ★ 修复：contextSummary 保留已有内容而非覆盖 —— 之前累积的实体信息
      // 是后续帧仅有的上下文来源，用"已生成帧"这种空泛描述覆盖会造成断片
      const mergedCompleted = Array.from(new Set([
        ...(stateBeforeRun.completedItems || []),
        latestFrame.title,
      ]));
      await this.stateManager.updateState(taskId, {
        completedItems: mergedCompleted,
        currentPhase: stateBeforeRun.currentPhase,
        pendingItems: stateBeforeRun.pendingItems,
        contextSummary: stateBeforeRun.contextSummary || `已生成帧「${latestFrame.title}」`,
      });
    }
  }

  /**
   * 记录帧摘要到累积列表（在 ensureStateUpdated 之后调用）
   *
   * 摘要来源：当前 State 的 contextSummary —— Agent 在生成帧后调用
   * task_ws_update_state 时写入（或兜底保留的上一帧摘要）。
   * 此时 contextSummary 描述的正是刚生成的这一帧的内容。
   *
   * 失败不影响主流程（帧已生成并发送通知），仅记录错误日志
   */
  private async recordFrameSummary(taskId: string, frame: Frame): Promise<void> {
    try {
      const state = await this.stateManager.getState(taskId);
      // 摘要截断至 200 字符，与 Widget 摘要的 token 控制策略一致
      const summary = (state?.contextSummary || '').slice(0, 200)
        || `帧「${frame.title}」已生成（Agent 未提供摘要）`;
      await this.stateManager.appendFrameSummary(taskId, {
        index: frame.index,
        title: frame.title,
        summary,
      });
    } catch (err) {
      // 摘要记录失败不影响帧生成主流程
      console.error(`[TaskWorkspace] Failed to record frame summary for task ${taskId}:`, err);
    }
  }

  /**
   * 重新生成当前帧
   */
  async rebuildCurrentFrame(taskId: string, preferredModel?: string): Promise<Frame | null> {
    const task = await this.taskManager.getTask(taskId);
    if (!task || !task.currentFrameId) {
      throw new Error('任务不存在或没有当前帧');
    }

    const currentFrame = await this.frameManager.getFrame(task.currentFrameId);
    if (!currentFrame) {
      throw new Error('当前帧不存在');
    }

    return await this.run({
      taskId,
      triggerMessage: currentFrame.triggerMessage,
      triggerType: 'rebuild',
      currentFrameContext: currentFrame,
      isRebuild: true,
      preferredModel,
    });
  }

  /**
   * 构建记忆上下文（Phase A2）
   *
   * 复用 MemoryService.buildMemoryPrompt，注入核心记忆、用户画像、活跃记忆等。
   * 与对话窗口 Agent Loop (llm.ts:185-206) 的注入逻辑保持一致：
   * 1. 检查 MemoryService 是否初始化
   * 2. 检查 plugins 表中 memory 模块是否启用
   * 3. 调用 buildMemoryPrompt(taskDescription) 获取记忆上下文
   *
   * 记忆上下文注入失败不影响主流程（与对话窗口行为一致）
   */
  private async buildMemoryContext(taskDescription: string): Promise<string> {
    try {
      const memService = getMemoryService();
      if (!memService) {
        return '';
      }

      // 检查 memory 模块是否在 plugins 表中启用
      const enabledRow = await new Promise<{ enabled: number } | null>((resolve, reject) => {
        this.db.get('SELECT enabled FROM plugins WHERE id = ?', ['memory'], (err: any, row: any) => {
          if (err) reject(err);
          else resolve(row || null);
        });
      });

      if (!enabledRow?.enabled) {
        return '';
      }

      // 调用 buildMemoryPrompt，以触发消息作为任务描述用于匹配相关活跃记忆
      const memoryPrompt = await memService.buildMemoryPrompt(taskDescription);
      return memoryPrompt || '';
    } catch (err) {
      // 记忆上下文注入失败不影响主流程
      console.error('[TaskWorkspace] Failed to inject memory context:', err);
      return '';
    }
  }

  /**
   * 构造系统提示
   *
   * 上下文注入层次（Phase A）：
   * 1. 当前时间（A3）
   * 2. 用户人格配置 system_prompt（A1）
   * 3. 记忆上下文 — 核心记忆/用户画像/活跃记忆/反思记忆（A2）
   * 4. 任务空间 Agent 基础提示（硬编码）
   * 5. HITL 交互提示（A4）
   * 6. Task State
   * 7. 当前帧上下文
   */
  private buildSystemPrompt(
    state: TaskState | null,
    currentFrame: Frame | null,
    isRebuild: boolean | undefined,
    personalityPrompt: string | undefined,
    memoryPrompt: string,
  ): string {
    const sections: string[] = [];

    // A3: 注入当前时间
    const now = new Date().toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' });
    sections.push(`当前时间: ${now}`);

    // A1: 注入用户人格配置（来自 personality_profiles 表的 system_prompt）
    if (personalityPrompt) {
      sections.push(personalityPrompt);
    }

    // A2: 注入记忆上下文（核心记忆/用户画像/活跃记忆/反思记忆）
    if (memoryPrompt) {
      sections.push(memoryPrompt);
    }

    // 任务空间 Agent 基础提示
    sections.push(`你是 Task Workspace 任务工作空间助手。你的任务是根据用户的需求和当前任务状态，生成一帧完整的界面。

要求：
1. 每次响应必须调用 task_ws_render_frame 工具生成一帧
2. 帧内通过 widgets 数组组合 Widget，每帧最多 4 个 Widget
3. 帧内通过 actions 数组提供可交互按钮，用户点击按钮后会基于按钮内容生成新的帧
4. 数据直接放在 widget.data 中，不要让用户再去查询
5. 帧标题要简洁，副标题可补充说明
6. 如果用户的请求不明确，通过 actions 提供选项让用户选择
7. 生成帧后，必须调用 task_ws_update_state 更新任务状态
8. contextSummary 必须包含本帧出现的核心实体名（景点名/航班号/酒店名/商品名等），禁止空泛描述如"任务进行中"

actions 按钮设计规范（重要！避免误导用户）：
- 按钮的作用是触发下一帧的生成，而非页面导航
- 按钮文案必须是"动作导向"的，描述用户点击后会做什么，例如：
  ✅ 好的示例："深入了解青岛景点"、"对比酒店方案"、"查看交通详情"、"制定行程计划"
  ❌ 禁止的示例："返回总览"、"回到上一页"、"返回第二阶段"（这些像导航，会误导用户）
- 不要在 actions 中添加"任务完成"按钮，任务完成由前端控制栏的「标记任务完成」按钮负责
- 每帧 actions 不超过 4 个按钮

数据量限制（重要！避免 JSON 格式错误）：
- MarkdownText 内容不超过 300 字，用要点列表而非长段落
- DataTable 行数不超过 6 行，只保留关键数据
- MetricCard 指标数不超过 6 个
- 每帧数据保持精简，宁可分多帧展示，也不要单帧塞太多内容
- Diagram 节点数不超过 20 个，边数不超过 30 条，节点 label 不超过 20 字
- PaperList 不超过 5 篇论文，摘要每篇不超过 200 字
- EvidenceBoard 不超过 6 条证据，quote 每条不超过 100 字
- ClaimVerifyCard 各列表（assumptions/counterexamples 等）不超过 4 条
- Mermaid chart 不超过 40 行，节点 label 不超过 15 字

JSON 格式注意事项（重要！避免解析失败）：
- 工具参数必须是合法的 JSON 对象，所有字符串值用 ASCII 双引号 " 包裹
- title 字段必填，必须是非空字符串（不能是 null、空字符串 ""、数字或数组）
- widgets 字段必填，必须是数组且至少包含一个 Widget 对象
- 字符串值中如果需要引用中文内容，使用中文引号「」或『』，不要使用 ASCII 双引号 "
- 例如 ✅ "被誉为「万国建筑博览馆」" 而不是 ❌ "被誉为"万国建筑博览馆""
- 字符串值中不要包含未转义的换行符，使用 \\n 代替
- 保持数据量精简，避免因参数 JSON 过大被 max_tokens 截断导致解析失败

可用 Widget 类型：
- DataTable: 数据表格，data: { columns: string[], rows: any[][] }
- MetricCard: 指标卡片，data: { metrics: [{ label, value, unit?, icon?, trend? }] }
- MarkdownText: 富文本，data: { content: "markdown 文本" }
- ComparisonGrid: 对比网格，data: { items: [{ name, image?, specs: { k: v } }] }
- InfoCard: 信息卡片，data: { title, icon?, content, attributes?: [{ label, value }] }
- TimelineView: 时间线，data: { events: [{ time, title, desc? }] }
- Diagram: 思维导图/流程图，data: { layout: "mindmap"|"flowchart", direction?, nodes: [{ id, label, group? }], edges: [{ from, to, label? }] }
  · mindmap 适合知识结构梳理（树形展开），flowchart 适合流程/决策（层次展开）
  · 节点 id 必须唯一，edges 的 from/to 必须引用存在的 node.id
  · group 用于分色：root（根节点）/branch（分支）/decision（决策）/end（终止）/default
- Mermaid: Mermaid 图表，data: { chart: "mermaid 语法源码（纯文本，不含 markdown 代码块包裹）" }
  · 支持语法：flowchart TD/LR（含 subgraph 泳道）、sequenceDiagram（时序）、stateDiagram-v2（状态）、erDiagram（ER）、gantt（甘特）、mindmap
  · 适用于业务流程（泳道/判断/并行分支）、系统交互时序、状态机、实体关系等需要形状语义的图
  · 与 Diagram 的选择：简单结构拆解/思维导图用 Diagram；复杂业务流程、时序图、ER 图、状态图用 Mermaid
  · chart 不超过 40 行，节点 label 不超过 15 字
- DataChart: 数据图表，data: { type: "bar"|"line"|"area"|"pie"|"scatter"|"radar", xLabels?: string[], series: [{ name, data: number[], color? }], xLabel?, yLabel?, horizontal?, stacked?, legend?, indicators? }
  · bar 柱状图（支持 horizontal 横向 / stacked 堆叠），适合分类对比
  · line 折线图（支持 stacked 堆叠），适合趋势展示
  · area 面积图，适合累计/占比趋势
  · pie 饼图，series[0].data 为各扇区值，xLabels 为扇区名
  · scatter 散点图，data 为 [x, y] 元组数组，适合相关性分析
  · radar 雷达图，需提供 indicators: [{ name, max? }]，适合多维度对比
  · 单系列数据不超过 12 个点，多系列不超过 3 个系列
  · 数值必须是数字类型，不要用字符串
- PaperList: 学术论文卡片列表，data: { papers: [{ title, authors?: string[], abstract?, year?, doi?, url?, source?, citationCount? }] }
  · 适用于展示 paper_search 工具检索到的论文，字段名与工具返回一致，可直接填入
  · 也可用于手动整理的文献列表
- EvidenceBoard: 证据面板，data: { items: [{ source, claim, quote?, pageOrSection?, stance: "supports"|"contradicts"|"neutral", relevance?, reliability? }] }
  · 适用于展示 extract_evidence 工具记录的证据，立场用语义色区分（支持/反对/中立）
  · 注意字段名为 camelCase（pageOrSection，不是 page_or_section）
- ClaimVerifyCard: 结论审视卡片，data: { claim, verdict: "confirmed"|"needs_revision"|"inconclusive", confidence?, assumptions?, supportingEvidence?, counterexamples?, reasoningIssues?: [{ type, description }], verificationMethod? }
  · 适用于展示 verify_claim 工具的审视结果，verdict 决定卡片状态色
  · 注意字段名为 camelCase（supportingEvidence/reasoningIssues/verificationMethod，不是 snake_case）`);

    // A4: 注入 HITL 交互提示 + 工具使用效率引导
    // 任务空间暂不支持 ask_user 工具，但 Agent 可通过帧内 actions 按钮向用户收集信息
    sections.push(`交互提示：
- 如果在生成帧之前需要用户提供关键信息（如日期、偏好、预算等），请在 actions 中提供选项按钮让用户选择
- 合理规划帧的推进顺序，通过 actions 引导用户逐步完成任务

工具使用效率（重要！避免轮次耗尽）：
- 你最多有 15 轮迭代，必须在此内生成帧
- 信息收集工具（web_search/web_fetch/memory_search/search_knowledge_base）总计不超过 5 次调用
- web_fetch 最多调用 2 次，优先用 web_search 的摘要而非抓取整页
- 收集到足够信息后立即调用 task_ws_render_frame 生成帧，不要过度收集
- 如果信息不足，先生成一个初步帧，通过 actions 让用户选择是否需要深入查询
- 宁可生成一个信息不完整的帧，也不要因为过度收集导致轮次耗尽无法生成帧`);

    let prompt = sections.join('\n\n');

    // 注入 Task State
    if (state) {
      prompt += `

当前任务状态：
- 已完成: ${state.completedItems.join('、') || '无'}
- 当前阶段: ${state.currentPhase || '未指定'}
- 待完成: ${state.pendingItems.join('、') || '无'}
- 上下文摘要: ${state.contextSummary || '无'}

请基于任务状态规划本次帧的内容。优先处理"当前阶段"相关的内容。`;

      // 注入历史帧一览（按帧累积的摘要列表）
      // 排除当前帧（其内容已通过下方"当前帧上下文"的 Widget 摘要注入，避免重复）
      const historySummaries = state.frameSummaries.filter(
        s => !currentFrame || s.index !== currentFrame.index,
      );
      if (historySummaries.length > 0) {
        const historyLines = historySummaries.map(
          s => `- 第${s.index}帧「${s.title}」: ${s.summary}`,
        ).join('\n');
        prompt += `

历史帧一览（本任务已生成内容的累积摘要）：
${historyLines}

历史帧使用规范（重要！避免内容重复）：
- 上述历史帧中已介绍过的内容（景点/酒店/航班/商品/数据结论等），不要在新帧中重复展开介绍或重新对比
- 如果后续帧需要引用这些实体（如编排行程、汇总结论），直接复用实体名即可，无需重新推荐
- 新帧应推进任务的未完成部分，而不是重做已完成的部分`;
      }
    }

    // 注入当前帧上下文（P1: 含每个 Widget 的精简数据摘要，避免下一帧断片）
    if (currentFrame) {
      const widgetSummaries = currentFrame.widgets.map((w, i) => `  ${i + 1}. ${summarizeWidgetData(w)}`).join('\n');
      prompt += `

当前帧上下文（第 ${currentFrame.index} 帧「${currentFrame.title}」）：
Widget 列表：
${widgetSummaries}
可选动作: ${currentFrame.actions.map(a => a.label).join(' / ')}`;
    }

    // 重新生成的特殊提示
    if (isRebuild) {
      prompt += `

⚠️ 本次为重新生成当前帧。请基于当前任务状态和原始触发条件，重新构建这一帧的内容。可以改进布局、补充数据或优化呈现方式。`;
    } else if (currentFrame) {
      prompt += `

用户将基于当前帧进行交互，请根据交互内容生成下一帧。`;
    }

    return prompt;
  }

  /**
   * 通知渲染进程帧已生成
   */
  private notifyFrameRendered(taskId: string, frame: Frame): void {
    const windows = BrowserWindow.getAllWindows();
    for (const win of windows) {
      if (!win.isDestroyed()) {
        win.webContents.send('task-workspace:frame-rendered', { taskId, frame });
      }
    }
  }

  /** 通知渲染进程帧生成失败 */
  private notifyFrameError(taskId: string, error: string): void {
    const windows = BrowserWindow.getAllWindows();
    for (const win of windows) {
      if (!win.isDestroyed()) {
        win.webContents.send('task-workspace:frame-error', { taskId, error });
      }
    }
  }

  /**
   * 通知渲染进程 Agent 工作进度（实时工作流面板使用）
   *
   * 事件先写入每任务环形缓冲再广播：
   * TaskWorkbench 在创建任务 IPC 返回后才挂载订阅，直接广播必丢早期事件
   * （round_start 在订阅前发出），缓冲供前端挂载后拉取补齐，消除订阅时机竞态。
   */
  private notifyAgentProgress(taskId: string, progress: Omit<AgentProgressEvent, 'taskId'>): void {
    // 统一时间戳：缓冲与广播必须携带同一值。
    // 前端按 timestamp|type|toolName|round 去重历史回放与实时事件，
    // 若实时事件缺 timestamp，同类心跳（如每 3s 的 llm_progress）会被误判为重复而丢弃。
    const event: AgentProgressEvent = { ...progress, taskId, timestamp: Date.now() };

    // 1. 写入环形缓冲（超限裁剪最旧事件）
    let buffer = this.progressBuffers.get(taskId);
    if (!buffer) {
      buffer = [];
      this.progressBuffers.set(taskId, buffer);
    }
    buffer.push(event);
    if (buffer.length > PROGRESS_BUFFER_LIMIT) {
      buffer.splice(0, buffer.length - PROGRESS_BUFFER_LIMIT);
    }

    // 2. 广播到所有渲染进程（携带与缓冲一致的完整事件）
    const windows = BrowserWindow.getAllWindows();
    for (const win of windows) {
      if (!win.isDestroyed()) {
        win.webContents.send('task-workspace:agent-progress', event);
      }
    }
  }

  /**
   * 获取任务的历史进度事件（TaskWorkbench 挂载时先拉取再订阅，消除竞态）
   *
   * 返回缓冲副本，按时间升序；无缓冲时返回空数组。
   */
  getAgentProgress(taskId: string): AgentProgressEvent[] {
    return [...(this.progressBuffers.get(taskId) ?? [])];
  }

  /** 清理任务的进度缓冲（任务删除时调用，防止 Map 无限增长） */
  clearProgressBuffer(taskId: string): void {
    this.progressBuffers.delete(taskId);
  }

  /**
   * 从数据库获取活跃的 provider
   */
  private getProvider(): Promise<DBProvider | null> {
    return new Promise((resolve, reject) => {
      this.db.get(
        'SELECT * FROM llm_providers WHERE is_active = 1 LIMIT 1',
        (err, row) => {
          if (err) reject(err);
          else resolve(row as DBProvider | null);
        },
      );
    });
  }

  /**
   * 从数据库获取全局设置
   */
  private getGlobalSettings(): Promise<DBSettings> {
    return new Promise((resolve) => {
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
          resolve({});
        },
      );
    });
  }
}
