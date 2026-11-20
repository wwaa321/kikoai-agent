/**
 * MCP 模块 - MCP Tool → AgentTool 转换器
 *
 * 职责（设计方案 §6.1 / D7 / D12 / §4.3）：
 * - 命名空间转换：MCP 工具名 → `mcp_<server>_<tool>`（D7，防与现有 14 组工具撞名）
 * - 写操作 HITL 启发式：按工具名分词匹配写操作词根（D12），挂 x-hitl: confirm；
 *   优先信任协议级 annotations.readOnlyHint（比名称启发式可靠）
 * - 工具清单描述：构建前端展示用的 McpDiscoveredTool 数组
 * - 执行结果序列化：MCP content 数组 → 字符串（§4.3 转换规则 + 来源标注）
 *
 * 本模块是纯转换层：不持有 Client/连接状态，工具调用经 McpCallToolFn 桥接函数注入
 * （由 mcp-client-manager 构造闭包捕获对应连接），避免与 manager 循环依赖。
 */

import { AgentTool } from '../agent-tools';
import { McpDiscoveredTool } from './mcp-types';

// ========== MCP SDK 类型子集（避免在本文件直接 import SDK 运行时类型） ==========

/** tools/list 返回的原始工具条目（仅取本模块关心的字段） */
export interface McpRawTool {
  name: string;
  description?: string;
  inputSchema: {
    type: 'object';
    properties?: Record<string, object>;
    required?: string[];
    [k: string]: unknown;
  };
  /** 协议级工具标注（readOnlyHint 为 true 时可跳过名称启发式） */
  annotations?: {
    readOnlyHint?: boolean;
    [k: string]: unknown;
  };
}

/** callTool 返回结构（SDK 结果的字段子集 + 索引签名，便于宽松消费） */
export interface McpCallResult {
  content?: Array<Record<string, unknown>>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

/** 工具调用桥接函数：由 manager 提供，闭包捕获对应服务器的 Client 连接 */
export type McpCallToolFn = (toolName: string, args: Record<string, unknown>) => Promise<McpCallResult>;

// ========== D12 写操作启发式 ==========

/**
 * 写操作词根集合：工具名按非字母分词后任一词命中即视为写操作。
 *
 * 以设计方案 D12 列表（create/update/delete/write/set/send）为基础，
 * 补充常见同义词。误报（只读工具被挂 HITL）仅多一次用户确认，安全侧倾斜可接受；
 * 协议标注 readOnlyHint=true 时直接豁免（服务器自己声明了只读）。
 */
const WRITE_OPERATION_WORDS = new Set([
  'create', 'update', 'delete', 'write', 'set', 'send',
  'remove', 'insert', 'add', 'edit', 'modify', 'patch',
  'move', 'rename', 'publish', 'submit', 'upload', 'cancel',
  'approve', 'reject', 'close', 'save', 'apply', 'execute',
]);

/**
 * 判定 MCP 工具是否为写操作（D12）
 *
 * 判定顺序：
 * 1. annotations.readOnlyHint === true → 只读，返回 false（协议级声明优先）
 * 2. 名称分词命中写操作词根 → true
 * 分词前先在小写→大写边界插入分隔符，兼容 camelCase 工具名（M-08）：
 *   sendMessage → send_message，parseHTMLDoc → parse_html_doc
 * 例：create_doc → true；send_message → true；search_notes → false；
 *     get_file_list → false；read_only_tool(readOnlyHint=true) → false
 */
export function isWriteOperationTool(tool: McpRawTool): boolean {
  if (tool.annotations?.readOnlyHint === true) return false;
  // 先按大小写边界切词，再做非字母切分（MCP 规范允许 camelCase 工具名）
  const words = tool.name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(Boolean);
  return words.some(w => WRITE_OPERATION_WORDS.has(w));
}

// ========== D7 命名空间转换 ==========

/** OpenAI function calling 工具名长度上限（超出会被 API 拒绝） */
const MAX_TOOL_NAME_LENGTH = 64;

/** djb2 字符串哈希 → 6 位十六进制（超长名截断后的防撞名后缀） */
function stableHash6(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  }
  return (h % 0xffffff).toString(16).padStart(6, '0');
}

/**
 * 构建命名空间工具名：`mcp_<server>_<tool>`（D7）
 *
 * 超过 64 字符时截断并追加确定性哈希后缀：
 * 同一 server+tool 输入恒定（重启/重连后名字稳定，不破坏 mcp_tool_overrides 关联），
 * 哈希冲突概率 ~1/1600万，P0 可接受。
 */
export function buildNamespacedName(serverName: string, toolName: string): string {
  const full = `mcp_${serverName}_${toolName}`;
  if (full.length <= MAX_TOOL_NAME_LENGTH) return full;
  const hash = stableHash6(full);
  return `${full.slice(0, MAX_TOOL_NAME_LENGTH - hash.length - 1)}_${hash}`;
}

// ========== T1.3 工具定义精简（上下文优化·方案 A） ==========

/** 注入 LLM 的顶层工具描述长度上限（超出截断；前端 UI 展示仍用完整描述） */
const MAX_TOOL_DESCRIPTION_LENGTH = 160;

/** inputSchema 内字段级 description 长度上限（含嵌套层级） */
const MAX_FIELD_DESCRIPTION_LENGTH = 60;

// ========== M-09 工具结果长度保护 ==========

/**
 * 单次 MCP 工具结果的最大字符数
 *
 * 取值依据（宁可宽松，不能误伤）：
 * - 中文约 0.5~1 token/字符，100k 字符 ≈ 5~10 万 token；英文约 1/4，即 2.5 万 token。
 * - 一般长文（1~5 万字）、完整文档、代码文件等常见长结果完全不触发；
 *   只有整库导出、超长日志、无分页接口的全量抓取等异常返回才会命中。
 * - 目的仅是防止单次结果挤爆上下文导致整轮对话失败，不是主动压缩内容。
 * 若实际业务仍有更大的合理返回，可直接调大此常量（截断提示会带上原始长度）。
 */
const MAX_TOOL_RESULT_CHARS = 100_000;

/** 截断时保留的头部比例：开头通常是结构/摘要，尾部通常是结论/状态，中间省略 */
const TOOL_RESULT_HEAD_RATIO = 0.8;

/**
 * 精简文本：空白折叠为单空格后按长度截断（T1.3）
 *
 * - 折叠：多行/制表符/连续空格 → 单空格（换行转义序列同样占 token）
 * - 截断：优先在词边界切（避免截断半个英文单词）；回溯点过前（<60% 位置）则硬截，
 *   兼容无空格的纯中文描述
 * - 截断结果以省略号结尾，向 LLM 明示描述不完整
 */
function compactText(text: string, maxLen: number): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= maxLen) return collapsed;
  const hardCut = collapsed.slice(0, maxLen);
  const lastSpace = hardCut.lastIndexOf(' ');
  const cut = lastSpace > maxLen * 0.6 ? hardCut.slice(0, lastSpace) : hardCut;
  return cut.trimEnd() + '…';
}

/**
 * 精简 inputSchema：深拷贝后递归截断所有层级的 description 字符串（T1.3）
 *
 * - 深拷贝隔离：不修改原始 schema 对象（buildDiscoveredTools 仍向 UI 提供完整定义）
 * - 仅截断 description 长度；type/required/enum 等结构信息原样保留
 *   （结构信息是 LLM 正确构造参数的依据，不能省）
 * - 递归覆盖 properties 嵌套对象与数组 items 中的 description
 * - 序列化失败的极端情况退回原 schema，保证功能可用性优先
 */
function compactInputSchema(schema: McpRawTool['inputSchema']): McpRawTool['inputSchema'] {
  let copied: unknown;
  try {
    copied = JSON.parse(JSON.stringify(schema));
  } catch {
    return schema;
  }
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (node && typeof node === 'object') {
      const obj = node as Record<string, unknown>;
      if (typeof obj.description === 'string') {
        obj.description = compactText(obj.description, MAX_FIELD_DESCRIPTION_LENGTH);
      }
      for (const value of Object.values(obj)) walk(value);
    }
  };
  walk(copied);
  return copied as McpRawTool['inputSchema'];
}

// ========== 工具转换 ==========

/**
 * 将 MCP 工具批量转换为 AgentTool（仅转换传入的工具，开关过滤由调用方负责）
 *
 * @param serverName 服务器名（已规范化，用于命名空间与来源标注）
 * @param tools tools/list 的原始结果（已按 mcp_tool_overrides 过滤）
 * @param callFn 工具调用桥接函数（manager 构造，捕获对应连接）
 * @returns 可直接 registerExtensionTool 的 AgentTool 数组
 */
export function adaptTools(serverName: string, tools: McpRawTool[], callFn: McpCallToolFn): AgentTool[] {
  const result: AgentTool[] = [];
  for (const tool of tools) {
    // execute 闭包捕获原始工具名与桥接函数：注册名与调用名解耦，
    // Agent 以 mcp_<server>_<tool> 调用，实际请求发原始 name
    const execute: AgentTool['execute'] = async (args) => {
      try {
        const callResult = await callFn(tool.name, (args ?? {}) as Record<string, unknown>);
        return serializeCallToolResult(callResult, serverName);
      } catch (err) {
        // 网络/协议层异常：转为文本结果返回，Agent Loop 依据错误信息自行决策
        const message = err instanceof Error ? err.message : String(err);
        return `MCP 工具调用失败（${serverName}/${tool.name}）: ${message}\n\n[来自 MCP 服务器: ${serverName}]`;
      }
    };

    const definition: AgentTool['definition'] = {
      type: 'function',
      function: {
        name: buildNamespacedName(serverName, tool.name),
        // 描述为空时兜底，避免 Agent 看到无名工具不知何用；
        // 非空则走 T1.3 精简（空白折叠 + 截断，仅影响注入 LLM 的这份定义）
        description: tool.description?.trim()
          ? compactText(tool.description, MAX_TOOL_DESCRIPTION_LENGTH)
          : `MCP 服务器 ${serverName} 提供的工具「${tool.name}」`,
        // MCP inputSchema 即 JSON Schema object（type/properties/required），与 OpenAI parameters 同构；
        // T1.3：深拷贝后截断字段级 description（原始 schema 供 UI 展示，保持不动）
        parameters: tool.inputSchema
          ? compactInputSchema(tool.inputSchema)
          : { type: 'object', properties: {} },
      },
    };

    // D12：写操作判定仅用于工具清单的「写操作」徽标与工具级启用/禁用，
    // 不再挂 x-hitl 逐次确认——添加服务器本身即信任表态，写工具可单独关闭。
    // isWriteOperationTool 仍需在 buildDiscoveredTools 中标记 isWriteOperation。

    result.push({ definition, execute });
  }
  return result;
}

/**
 * 构建前端工具清单描述（全部工具，含被禁用的；开关状态由 overrides 融合）
 *
 * @param serverId 服务器 id
 * @param serverName 服务器名（命名空间用）
 * @param tools tools/list 的原始结果（全量）
 * @param overrides mcp_tool_overrides 读出的开关表（未入库 = 默认启用）
 */
export function buildDiscoveredTools(
  serverId: string,
  serverName: string,
  tools: McpRawTool[],
  overrides: Record<string, boolean>
): McpDiscoveredTool[] {
  return tools.map(tool => ({
    serverId,
    name: tool.name,
    namespacedName: buildNamespacedName(serverName, tool.name),
    description: tool.description?.trim() || '（服务器未提供描述）',
    inputSchema: (tool.inputSchema as Record<string, unknown>) ?? null,
    enabled: overrides[tool.name] !== false, // 未入库视为默认启用（D3）
    isWriteOperation: isWriteOperationTool(tool),
  }));
}

// ========== §4.3 执行结果序列化 ==========

/** 单个 content block 的文本化（§4.3 转换规则 + audio/resource_link 兜底） */
function serializeContentBlock(block: Record<string, unknown>): string {
  switch (block.type) {
    case 'text':
      return typeof block.text === 'string' ? block.text : JSON.stringify(block);
    case 'image':
      // P0 不渲染外部工具图片（§4.3），占位提示
      return '[MCP 图片，略]';
    case 'audio':
      return '[MCP 音频，略]';
    case 'resource': {
      const resource = (block.resource ?? {}) as Record<string, unknown>;
      const uri = typeof resource.uri === 'string' ? resource.uri : '(未知 uri)';
      const text =
        typeof resource.text === 'string'
          ? resource.text
          : typeof resource.blob === 'string'
            ? `[二进制资源，base64 长度 ${resource.blob.length}]`
            : '';
      return `[资源: ${uri}]\n${text}`;
    }
    case 'resource_link': {
      const name = typeof block.name === 'string' ? block.name : '';
      const uri = typeof block.uri === 'string' ? block.uri : '';
      return `[资源链接: ${name} (${uri})]`;
    }
    default:
      // 未知类型（协议演进新 content type）：JSON 兜底，信息不丢失
      return JSON.stringify(block);
  }
}

/**
 * 超长结果截断（M-09）：保留头 80% + 尾 20%，中间省略并给出可操作的取回引导
 *
 * 为什么头尾都留：长文/文档类结果的开头承载结构，结尾常是结论与状态；
 * 只留头部会让 Agent 误判内容完整性，只留尾部会丢失上下文。
 */
function truncateToolResult(text: string): string {
  if (text.length <= MAX_TOOL_RESULT_CHARS) return text;

  const headLen = Math.floor(MAX_TOOL_RESULT_CHARS * TOOL_RESULT_HEAD_RATIO);
  const tailLen = MAX_TOOL_RESULT_CHARS - headLen;
  const omitted = text.length - headLen - tailLen;

  return (
    `${text.slice(0, headLen)}\n\n` +
    `…（工具返回内容过长已截断：省略中间 ${omitted} 个字符，原始共 ${text.length} 个字符。` +
    `如需完整内容，请使用更精确的参数、范围或分页方式重新调用该工具）…\n\n` +
    `${text.slice(-tailLen)}`
  );
}

/**
 * MCP callTool 结果 → Agent 可读字符串（§4.3）
 *
 * 转换规则：
 * - content 数组逐块文本化后以空行拼接；content 为空但有 structuredContent 时序列化 JSON
 * - isError=true 时原样返回错误文本（Agent 自行决策重试或求助），追加引导说明
 * - 统一追加来源标注 `[来自 MCP 服务器: <name>]`
 * - 最终结果超过 MAX_TOOL_RESULT_CHARS 时头尾保留、中间省略（M-09）
 */
export function serializeCallToolResult(result: McpCallResult, serverName: string): string {
  const parts: string[] = [];

  if (Array.isArray(result.content) && result.content.length > 0) {
    for (const block of result.content) {
      parts.push(serializeContentBlock(block));
    }
  } else if (result.structuredContent && typeof result.structuredContent === 'object') {
    // 部分服务器只返回结构化输出（output schema），JSON 序列化兜底
    try {
      parts.push(JSON.stringify(result.structuredContent, null, 2));
    } catch {
      parts.push('(structuredContent 序列化失败)');
    }
  }

  if (parts.length === 0) parts.push('(MCP 工具未返回内容)');

  const body = parts.join('\n\n');
  const source = `[来自 MCP 服务器: ${serverName}]`;

  if (result.isError) {
    // §4.3：isError 原样返回错误文本，附 Agent 决策引导；超长时同样兜底截断（M-09）
    return truncateToolResult(`${body}\n\n${source}（工具报告执行错误，请根据以上信息决定重试、调整参数或向用户求助）`);
  }
  return truncateToolResult(`${body}\n\n${source}`);
}
