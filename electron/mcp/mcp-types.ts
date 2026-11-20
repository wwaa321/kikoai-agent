/**
 * MCP 客户端模块 - 类型定义与 IPC 通道常量
 *
 * 本文件是 MCP 模块的数据契约中心：
 * - 服务器配置 / 运行状态 / 工具清单的 TypeScript 类型（对应设计方案 §5 数据库表结构）
 * - IPC 通道名常量（对应设计方案 §6.1 handler 清单，避免通道名字符串散落各处）
 * - 服务器名称规范化工具（[a-z0-9_] 小写规范，用于工具命名空间 D7）
 *
 * 注意：前端（src/）需要一份等价类型声明，见 src/vite-env.d.ts（T0.8），
 * 遵循 task-workspace 的"类型双份定义"工程惯例。
 */

/** 传输类型：StreamableHTTP / SSE（旧服务器兼容）/ stdio（本地子进程） */
export type McpTransport = 'http' | 'sse' | 'stdio';

/** 连接状态机：connecting → connected / error；断开后为 disconnected */
export type McpConnectionStatus = 'connected' | 'disconnected' | 'error' | 'connecting';

/**
 * MCP 服务器配置（明文形态，headers/env 为解密后的对象）
 *
 * 对应 mcp_servers 表（§5.1）。落库时 headers/env 中的敏感值 AES-256-CBC 加密（D8）；
 * 解密后的明文只存在于主进程内存，跨 IPC 一律使用 McpServerSafeSummary（M-01）。
 */
export interface McpServerConfig {
  id: string;                                // UUID
  name: string;                              // 服务器名（限 [a-z0-9_]，用于工具命名空间）
  transport: McpTransport;                   // 传输类型
  url: string | null;                        // http/sse 型端点
  headers: Record<string, string> | null;    // HTTP 认证头（落库时敏感值加密）
  command: string | null;                    // stdio 型可执行命令（如 node/npx）
  args: string[] | null;                     // stdio 型命令参数
  env: Record<string, string> | null;        // stdio 型环境变量（落库时敏感值加密）
  enabled: boolean;                          // 服务器级开关（D3）
  createdAt: string;                         // 创建时间
  updatedAt: string;                         // 更新时间
}

/**
 * 保存后回传给渲染进程的安全摘要（M-01）
 *
 * 只含非敏感字段：headers/env 仅以布尔表示"是否已配置"，
 * 防止解密后的凭据明文经 IPC 泄漏到渲染进程（与 mcp:list-servers 口径一致）。
 */
export interface McpServerSafeSummary {
  id: string;
  name: string;
  transport: McpTransport;
  enabled: boolean;
  hasHeaders: boolean;
  hasEnv: boolean;
}

/** 由完整配置裁剪出安全摘要（不回传 headers/env 明文） */
export function toSafeServerSummary(config: McpServerConfig): McpServerSafeSummary {
  return {
    id: config.id,
    name: config.name,
    transport: config.transport,
    enabled: config.enabled,
    hasHeaders: !!config.headers && Object.keys(config.headers).length > 0,
    hasEnv: !!config.env && Object.keys(config.env).length > 0,
  };
}

/**
 * 保存服务器的入参（mcp:save-server）
 *
 * id 省略时新建（生成 UUID）；携带 id 时更新既有配置。
 * 前端 JSON 导入（D5）解析确认后也走同一通道逐个保存。
 */
export interface McpServerSaveInput {
  id?: string;
  name: string;                              // 保存前会做 normalizeServerName 规范化
  transport: McpTransport;
  url?: string;                              // http/sse 型必填
  headers?: Record<string, string>;
  command?: string;                          // stdio 型必填
  args?: string[];
  env?: Record<string, string>;
  enabled?: boolean;                         // 默认 0（不启用），保存即测试（D6）不依赖启用状态
}

/**
 * 前端服务器卡片列表条目（mcp:list-servers 返回）
 *
 * 配置摘要 + 运行状态合并视图，对应 §7 用户旅程的卡片展示需求。
 */
export interface McpServerListItem {
  id: string;
  name: string;
  transport: McpTransport;
  url: string | null;
  command: string | null;
  args: string[] | null;
  hasHeaders: boolean;                       // 是否配置了认证头（预览用，编辑表单回显完整值）
  hasEnv: boolean;                           // 是否配置了环境变量
  enabled: boolean;
  status: McpConnectionStatus;
  toolCount: number;                         // 已发现工具数（缓存展示用）
  lastError: string | null;                  // 最近一次连接/调用错误摘要
}

/**
 * MCP 已发现工具条目（mcp:list-tools 返回）
 *
 * 对应 tools/list 结果 + mcp_tool_overrides 开关状态（D3 工具级细控）。
 */
export interface McpDiscoveredTool {
  serverId: string;
  name: string;                              // MCP 原始工具名（不含 mcp_ 前缀）
  namespacedName: string;                    // 注册名：mcp_<server>_<tool>（D7）
  description: string;                       // 工具描述（Agent 选择依据）
  inputSchema: Record<string, unknown> | null; // JSON Schema 参数定义
  enabled: boolean;                          // 工具级开关当前状态
  isWriteOperation: boolean;                 // D12 写操作启发式判定结果（UI 显示 HITL 徽标）
}

/**
 * 连接测试结果（mcp:test-connection，save-server 内部也复用此结构）
 *
 * D6：保存配置时立即测试连接，测试成功带回工具清单供前端展示。
 */
export interface McpTestResult {
  success: boolean;
  toolCount?: number;                        // 成功时：发现工具数
  tools?: McpDiscoveredTool[];               // 成功时：工具清单
  error?: string;                            // 失败时：用户可读错误摘要（含引导信息）
}

/**
 * 服务器状态变化广播负载（主进程 → 渲染进程，MCP_IPC_CHANNELS.STATUS_CHANGED）
 *
 * 启动异步连接完成（D11）、保存即测试（D6）、启停切换等场景广播，
 * 前端据此刷新卡片状态徽标，无需轮询。
 */
export interface McpStatusChangedPayload {
  id: string;
  name: string;
  status: McpConnectionStatus;
  toolCount: number;
  lastError: string | null;
}

/**
 * IPC 通道名常量（§6.1）
 *
 * 命名遵循项目既有 `域:动作` 惯例（参照 cache:get-stats / cache:cleanup）。
 * STATUS_CHANGED 为唯一的主进程主动推送通道（webContents.send），其余均为 invoke/handle。
 */
export const MCP_IPC_CHANNELS = {
  SAVE_SERVER: 'mcp:save-server',            // 保存配置（含 D6 保存即测试）
  DELETE_SERVER: 'mcp:delete-server',        // 删除服务器（级联清工具开关）
  TOGGLE_SERVER: 'mcp:toggle-server',        // 服务器级启停（同步注册/注销工具）
  LIST_SERVERS: 'mcp:list-servers',          // 拉取服务器卡片列表
  LIST_TOOLS: 'mcp:list-tools',              // 拉取指定服务器的工具清单
  TOGGLE_TOOL: 'mcp:toggle-tool',            // 工具级开关切换（同步注册/注销单个工具）
  TEST_CONNECTION: 'mcp:test-connection',    // 手动测试连接（T1.5 前的临时手动入口）
  STATUS_CHANGED: 'mcp:status-changed',      // 状态广播（主进程 → 渲染进程）
  GET_MOUNTED: 'mcp:get-mounted',            // T1.6a：读对话的会话级挂载列表
  SET_MOUNTED: 'mcp:set-mounted',            // T1.6a：写对话的会话级挂载列表
} as const;

/**
 * 规范化服务器名称为 [a-z0-9_] 小写形式（§6.3 JSON 导入规则）
 *
 * 用途：服务器名同时是工具命名空间的一部分（mcp_<server>_<tool>，D7），
 * 必须落在函数名安全字符集内，防止与 OpenAI function calling 格式冲突。
 *
 * 规则：小写 → 非法字符替换为 _ → 去首尾 _ → 合并连续 _ → 空结果兜底 'server'。
 * 例："Kiko Workbench" → "kiko_workbench"；"腾讯文档" → "server"（全非法字符兜底）。
 *
 * @param raw 原始名称（JSON 顶层 key 或用户手输）
 * @returns 规范化后的安全名称
 */
export function normalizeServerName(raw: string): string {
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '_')   // 非法字符（含空格、连字符、中文）替换为下划线
    .replace(/^_+|_+$/g, '')       // 去除首尾下划线
    .replace(/_{2,}/g, '_');       // 合并连续下划线
  // 全部字符非法（如纯中文）时兜底为通用名，由调用方处理重名冲突
  return normalized || 'server';
}
