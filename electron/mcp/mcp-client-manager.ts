/**
 * MCP 模块 - 连接生命周期管理器（常驻主进程，非独立进程）
 *
 * 职责（设计方案 §6.1 / D10 / D11 / §4.2）：
 * - 每个服务器 = 一个连接会话（Client + Transport），仅 stdio 型背后挂子进程
 * - 连接/断开/重连/状态机（connecting → connected / error；断开 → disconnected）
 * - stdio 子进程管理：Windows .cmd 命令解析、stderr 诊断收集、进程树回收（防孤儿 R6）
 * - 工具注册同步：连接成功 → tools/list（分页）→ 按 mcp_tool_overrides 过滤 →
 *   adaptTools 转换 → dynamicToolRegistry 注册（autoEnabled，AAA Runtime 同款先例）
 * - 状态变化广播：STATUS_CHANGED 推送全部窗口，前端免轮询刷新徽标
 *
 * 依赖方向：mcp-handlers（IPC 编排）→ 本模块 → mcp-db + mcp-tool-adapter + registry。
 */

import { app, BrowserWindow } from 'electron';
import { exec } from 'child_process';
import type sqlite3 from 'sqlite3';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { dynamicToolRegistry } from '../toolbox-service';
import {
  McpServerConfig,
  McpServerListItem,
  McpDiscoveredTool,
  McpTestResult,
  McpStatusChangedPayload,
  McpConnectionStatus,
  MCP_IPC_CHANNELS,
} from './mcp-types';
import {
  listMcpServers,
  getMcpServerById,
  saveMcpServer,
  deleteMcpServer,
  updateMcpServerRuntime,
  getMcpToolOverrides,
  pruneMcpToolOverrides,
  McpRuntimeUpdate,
} from './mcp-db';
import {
  adaptTools,
  buildDiscoveredTools,
  McpRawTool,
  McpCallResult,
  McpCallToolFn,
} from './mcp-tool-adapter';

// ========== 常量 ==========

/** 连接（initialize 握手）超时：45s，覆盖 npx 冷启动 30s+（§6.3 / R3） */
const CONNECT_TIMEOUT_MS = 45_000;

/** tools/list 单页请求超时 */
const LIST_TOOLS_TIMEOUT_MS = 30_000;

/** callTool 内部超时：55s，略小于外部 executeToolWithTimeout 的 60s 兜底，
 *  让 SDK 先超时并清理在途请求，外部兜底只处理挂死场景 */
const CALL_TOOL_TIMEOUT_MS = 55_000;

/** stdio stderr 诊断缓冲上限（防超长输出占用内存） */
const STDERR_BUFFER_LIMIT = 4096;

/** MCP 客户端身份（initialize 握手时上报给服务器） */
function getClientInfo() {
  let version = '2.6.0';
  try {
    // app.getVersion 在 whenReady 后可用（initMcpModule 的调用时序保证）
    version = app.getVersion() || version;
  } catch {
    /* 非 Electron 环境（如单测）走默认版本号 */
  }
  return { name: 'KikoAI Agent', version };
}

// ========== 受管服务器状态 ==========

interface ManagedServer {
  config: McpServerConfig;          // 最新明文配置
  client: Client | null;            // MCP 会话（一个服务器一个 Client，D10）
  transport: Transport | null;
  status: McpConnectionStatus;
  lastError: string | null;
  rawTools: McpRawTool[];           // 最近一次 tools/list 原始结果
  discovered: McpDiscoveredTool[];  // 融合开关状态后的工具清单（UI/注销用）
  connecting: Promise<McpTestResult> | null; // 并发防抖：连接中复用同一 Promise
  manualClose: boolean;             // 主动断开标记（区分 onclose 的意外断开）
  stderrBuffer: string;             // stdio 子进程 stderr 诊断（启动失败时附给用户）
}

/** serverId → 受管状态 */
const servers = new Map<string, ManagedServer>();

/** 模块级 db 引用（initMcpModule 注入） */
let db: sqlite3.Database | null = null;

/** 取 db 引用，未初始化时抛错（handlers/manager 均在 init 后才可用） */
function requireDb(): sqlite3.Database {
  if (!db) throw new Error('MCP 模块未初始化（initMcpModule 未调用）');
  return db;
}

/** 确保 ManagedServer 存在并刷新其配置（保存/编辑后调用） */
function ensureManaged(config: McpServerConfig): ManagedServer {
  let managed = servers.get(config.id);
  if (!managed) {
    managed = {
      config,
      client: null,
      transport: null,
      status: 'disconnected',
      lastError: null,
      rawTools: [],
      discovered: [],
      connecting: null,
      manualClose: false,
      stderrBuffer: '',
    };
    servers.set(config.id, managed);
  } else {
    managed.config = config;
  }
  return managed;
}

// ========== 状态写回与广播 ==========

/** 更新内存状态 + 落库 + 广播全部窗口（三处一致的单一入口） */
async function applyStatus(
  managed: ManagedServer,
  update: McpRuntimeUpdate & { status: McpConnectionStatus }
): Promise<void> {
  managed.status = update.status;
  if (update.lastError !== undefined) managed.lastError = update.lastError;
  try {
    await updateMcpServerRuntime(requireDb(), managed.config.id, update);
  } catch (err) {
    // 状态写库失败不阻断连接流程（内存状态与广播仍生效）
    console.error('[MCP] 状态写库失败:', err);
  }
  broadcastStatus(managed);
}

/** 状态变化广播（主进程 → 全部渲染进程，前端刷新卡片徽标） */
function broadcastStatus(managed: ManagedServer): void {
  const payload: McpStatusChangedPayload = {
    id: managed.config.id,
    name: managed.config.name,
    status: managed.status,
    toolCount: managed.discovered.length,
    lastError: managed.lastError,
  };
  for (const win of BrowserWindow.getAllWindows()) {
    try {
      win.webContents.send(MCP_IPC_CHANNELS.STATUS_CHANGED, payload);
    } catch (err) {
      // 窗口可能正在销毁，逐窗口容错
      console.warn('[MCP] 状态广播失败:', err);
    }
  }
}

// ========== stdio Windows 细节（§6.3 / R2 / R6） ==========

/**
 * 需经 cmd.exe 包装执行的命令（Windows 下为 .cmd 脚本，spawn 无 shell 无法拉起，
 * 且 Node 20.12+ 对无 shell 的 .cmd spawn 直接抛 EINVAL）
 */
const CMD_SCRIPT_COMMANDS = new Set(['npx', 'npm', 'yarn', 'pnpm']);

/**
 * 解析 stdio 命令（Windows 特殊处理）
 *
 * - npx/npm/yarn/pnpm → `cmd.exe /c <command> ...`（cmd.exe 永远可用，env 继承不受影响）
 * - 绝对路径 / 含分隔符 / node 等真 exe → 原样 spawn（如 Kiko Workbench 的 node 直启）
 * - 命令带 .cmd/.bat 后缀也归入包装分支
 */
function resolveStdioCommand(command: string, args: string[]): { command: string; args: string[] } {
  if (process.platform !== 'win32') return { command, args };
  const base = command.toLowerCase().replace(/\.(cmd|bat)$/i, '');
  const isCmdScript =
    CMD_SCRIPT_COMMANDS.has(base) || /\.(cmd|bat)$/i.test(command);
  if (isCmdScript) {
    return { command: 'cmd.exe', args: ['/c', command, ...args] };
  }
  return { command, args };
}

/** 杀整棵进程树（stdio 回收，防孤儿 R6）。进程已退出时静默容错。 */
function killProcessTree(pid: number | null): void {
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      // /T 连同子孙进程一起终止（cmd /c npx 场景：cmd → node 的孙进程也会被回收）
      exec(`taskkill /PID ${pid} /T /F`);
    } else {
      process.kill(pid, 'SIGTERM');
    }
  } catch {
    /* 目标进程已退出：无需处理 */
  }
}

// ========== Transport / Client 构造 ==========

/** 按配置构造 transport（http/sse 校验 URL，stdio 做 Windows 命令解析） */
function buildTransport(config: McpServerConfig): Transport {
  if (config.transport === 'stdio') {
    if (!config.command) throw new Error('stdio 型服务器缺少可执行命令（command）');
    const resolved = resolveStdioCommand(config.command, config.args ?? []);
    // stderr: 'pipe' 捕获子进程错误输出（启动失败诊断）；env 由 SDK 内部与默认白名单环境合并
    return new StdioClientTransport({
      command: resolved.command,
      args: resolved.args,
      env: config.env ?? undefined,
      stderr: 'pipe',
    });
  }

  if (!config.url) throw new Error(`${config.transport.toUpperCase()} 型服务器缺少端点地址（url）`);
  let url: URL;
  try {
    url = new URL(config.url);
  } catch {
    throw new Error(`端点地址无效: ${config.url}`);
  }

  // 自定义认证头经 requestInit 注入（D1：HTTP 走 headers）
  const requestInit: RequestInit = {};
  if (config.headers && Object.keys(config.headers).length > 0) {
    requestInit.headers = config.headers;
  }

  if (config.transport === 'sse') {
    return new SSEClientTransport(url, { requestInit });
  }
  return new StreamableHTTPClientTransport(url, { requestInit });
}

/** 分页拉取全部工具（tools/list 的 nextCursor 循环） */
async function listAllTools(client: Client): Promise<McpRawTool[]> {
  const tools: McpRawTool[] = [];
  let cursor: string | undefined;
  do {
    const res = await client.listTools(cursor ? { cursor } : undefined, {
      timeout: LIST_TOOLS_TIMEOUT_MS,
    });
    tools.push(...(res.tools as McpRawTool[]));
    cursor = res.nextCursor;
  } while (cursor);
  return tools;
}

/** 构造工具调用桥接函数（闭包捕获该服务器的会话，供 adapter 的 execute 使用） */
function buildCallFn(managed: ManagedServer): McpCallToolFn {
  return async (toolName, args) => {
    const client = managed.client;
    if (!client) {
      throw new Error(`服务器「${managed.config.name}」当前未连接，无法调用工具`);
    }
    // resultSchema 省略走默认 CallToolResultSchema；timeout 略小于外部 60s 兜底
    const result = await client.callTool(
      { name: toolName, arguments: args },
      undefined,
      { timeout: CALL_TOOL_TIMEOUT_MS }
    );
    return result as McpCallResult;
  };
}

// ========== 工具注册同步（§6.3） ==========

/** 刷新 discovered 清单（融合最新 overrides）。连接成功或开关变更后调用（无论服务器是否启用） */
async function refreshDiscovered(managed: ManagedServer): Promise<void> {
  const overrides = await getMcpToolOverrides(requireDb(), managed.config.id);
  managed.discovered = buildDiscoveredTools(
    managed.config.id,
    managed.config.name,
    managed.rawTools,
    overrides
  );
}

/**
 * 按当前开关状态注册工具到 Agent 注册表（autoEnabled，D3 服务器+工具双级开关）
 *
 * 前置条件：discovered 已刷新（doConnect / refreshToolRegistration 先调 refreshDiscovered）。
 * 服务器未启用时仅刷新清单不注册（连接测试 D6 仍可展示工具数）。
 */
async function registerServerTools(managed: ManagedServer): Promise<void> {
  if (!managed.config.enabled) return; // 服务器级开关关闭时不注册
  const overrides = await getMcpToolOverrides(requireDb(), managed.config.id);
  const enabledRawTools = managed.rawTools.filter(t => overrides[t.name] !== false);
  const agentTools = adaptTools(managed.config.name, enabledRawTools, buildCallFn(managed));
  for (const tool of agentTools) {
    dynamicToolRegistry.registerExtensionTool(tool);
    dynamicToolRegistry.addAutoEnabledFunction(tool.definition.function.name);
  }
}

/** 注销该服务器全部已注册工具（断开/禁用/删除/开关刷新前调用） */
function unregisterServerTools(managed: ManagedServer): void {
  for (const tool of managed.discovered) {
    dynamicToolRegistry.unregisterExtensionTool(tool.namespacedName);
  }
}

// ========== 连接生命周期 ==========

/**
 * 连接单个服务器（含 tools/list、工具注册、状态写回与广播）
 *
 * 并发防抖：同一服务器连接进行中时复用在途 Promise，避免重复 spawn 子进程。
 * 已有连接会被拆除后重建（编辑配置保存即测试场景，D6）。
 */
export async function connectServer(serverId: string): Promise<McpTestResult> {
  const database = requireDb();
  const config = await getMcpServerById(database, serverId);
  if (!config) return { success: false, error: 'MCP 服务器配置不存在（可能已被删除）' };

  const managed = ensureManaged(config);
  if (managed.connecting) return managed.connecting; // 复用在途连接

  managed.connecting = doConnect(managed).finally(() => {
    managed.connecting = null;
  });
  return managed.connecting;
}

/** 连接主流程（由 connectServer 包装并发防抖后调用） */
async function doConnect(managed: ManagedServer): Promise<McpTestResult> {
  const database = requireDb();

  // 拆除既有连接（编辑后重连场景）；不写 disconnected 状态（马上进入 connecting）
  await teardown(managed);

  await applyStatus(managed, { status: 'connecting', lastError: null });

  const client = new Client(getClientInfo(), { capabilities: {} });
  let transport: Transport;
  try {
    transport = buildTransport(managed.config);
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    await applyStatus(managed, { status: 'error', lastError: error });
    return { success: false, error };
  }

  // stdio：连接前挂 stderr 监听（SDK 保证流在 start 前可 attach，不丢早期错误输出）
  managed.stderrBuffer = '';
  if (transport instanceof StdioClientTransport) {
    const stderrStream = transport.stderr;
    if (stderrStream) {
      stderrStream.on('data', (chunk: Buffer) => {
        if (managed.stderrBuffer.length < STDERR_BUFFER_LIMIT) {
          managed.stderrBuffer += chunk.toString('utf8');
        }
      });
    }
  }

  // 意外断开监听：onclose 在主动 close() 时也会触发，用 manualClose 标记区分
  client.onclose = () => {
    if (managed.manualClose) return;
    // 意外断开：注销工具、清空工具清单、状态落 disconnected
    unregisterServerTools(managed);
    managed.rawTools = [];
    managed.discovered = [];
    managed.client = null;
    managed.transport = null;
    void applyStatus(managed, { status: 'disconnected' });
  };
  client.onerror = (err: Error) => {
    // 运行期传输错误：记录但不立即断开（SDK 可能自行恢复；P1 接自动重连 T1.2）
    console.warn(`[MCP] 服务器「${managed.config.name}」传输错误:`, err.message);
  };

  try {
    await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS });
  } catch (err) {
    const error = friendlyConnectError(err, managed);
    await safeClose(managed);
    await applyStatus(managed, { status: 'error', lastError: error });
    return { success: false, error };
  }

  // 握手成功，接管会话
  managed.client = client;
  managed.transport = transport;

  try {
    managed.rawTools = await listAllTools(client);
  } catch (err) {
    const error = `连接成功但获取工具清单失败: ${err instanceof Error ? err.message : String(err)}`;
    await safeClose(managed);
    await applyStatus(managed, { status: 'error', lastError: error });
    return { success: false, error };
  }

  // 修剪失效的工具开关行（§4.2 增量同步），刷新清单后按开关注册
  try {
    await pruneMcpToolOverrides(database, managed.config.id, managed.rawTools.map(t => t.name));
  } catch (err) {
    console.warn('[MCP] 工具开关修剪失败（不阻断连接）:', err);
  }
  await refreshDiscovered(managed);
  await registerServerTools(managed);

  await applyStatus(managed, {
    status: 'connected',
    lastError: null,
    toolCount: managed.discovered.length,
  });

  return {
    success: true,
    toolCount: managed.discovered.length,
    tools: managed.discovered,
  };
}

/**
 * 将连接异常转为用户可读的错误信息（stdio 场景附 stderr 诊断）
 *
 * - ENOENT/EINVAL：命令不可执行 → 引导检查运行时环境（R2）
 * - stdio 启动失败：附子进程 stderr 输出（如脚本路径错误、依赖缺失）
 */
function friendlyConnectError(err: unknown, managed: ManagedServer): string {
  const e = err as { code?: string; message?: string };
  let message: string;

  if (e?.code === 'ENOENT') {
    message =
      `未检测到可执行命令「${managed.config.command}」：` +
      'stdio 型 MCP 服务器依赖本机运行时环境，请确认命令已安装且在 PATH 中' +
      '（如 Node.js / npx，安装后重启应用生效）';
  } else if (typeof e?.message === 'string' && e.message.includes('EINVAL')) {
    // Windows 下 .cmd 直启被 Node 拒绝（正常已被 cmd.exe 包装，此处兜底）
    message = `命令「${managed.config.command}」无法直接启动（Windows .cmd 脚本限制），请改用完整路径或 node 直启`;
  } else {
    message = e?.message || String(err);
  }

  // stdio 子进程有错误输出时附上（截尾保留最新的部分）
  if (managed.stderrBuffer.trim()) {
    const tail = managed.stderrBuffer.slice(-1024).trim();
    message += `\n服务器输出: ${tail}`;
  }
  return message;
}

/** 关闭会话并回收子进程（容错：任何一步失败不抛出） */
async function safeClose(managed: ManagedServer): Promise<void> {
  managed.manualClose = true;
  try {
    // stdio：先杀进程树（Windows 下 close 的 kill 只杀直连子进程，cmd /c 包装的孙进程需 /T）
    if (managed.transport instanceof StdioClientTransport) {
      killProcessTree(managed.transport.pid);
    }
    if (managed.client) {
      await managed.client.close();
    } else if (managed.transport) {
      await managed.transport.close();
    }
  } catch (err) {
    console.warn('[MCP] 关闭连接时出错（忽略）:', err);
  } finally {
    managed.client = null;
    managed.transport = null;
    managed.manualClose = false;
  }
}

/** 拆除连接（注销工具 + 关闭会话；不写状态，由调用方决定后续状态） */
async function teardown(managed: ManagedServer): Promise<void> {
  if (!managed.client && !managed.transport) return;
  unregisterServerTools(managed);
  await safeClose(managed);
  managed.rawTools = [];
  managed.discovered = [];
}

/** 主动断开服务器：注销工具、关闭连接、状态落 disconnected */
export async function disconnectServer(serverId: string): Promise<void> {
  const managed = servers.get(serverId);
  if (!managed) return;
  await teardown(managed);
  await applyStatus(managed, { status: 'disconnected', lastError: null });
}

/** 重连：拆除后重建 */
export async function reconnectServer(serverId: string): Promise<McpTestResult> {
  await disconnectServer(serverId);
  return connectServer(serverId);
}

// ========== 模块级入口（main.ts 调用） ==========

/**
 * 初始化 MCP 模块并异步连接所有已启用服务器（D11：不阻塞应用启动）
 *
 * main.ts 在 app.whenReady 后调用一次；重复调用静默忽略。
 */
export async function initMcpModule(database: sqlite3.Database): Promise<void> {
  if (db) return; // 防重复初始化
  db = database;

  try {
    const enabled = (await listMcpServers(db)).filter(s => s.enabled);
    if (enabled.length === 0) return;
    console.log(`[MCP] 启动连接 ${enabled.length} 个已启用服务器（异步，不阻塞启动）`);
    for (const server of enabled) {
      // 逐个异步连接，失败仅记日志（状态已落库，UI 可见）
      connectServer(server.id).catch(err => {
        console.error(`[MCP] 启动连接「${server.name}」失败:`, err);
      });
    }
  } catch (err) {
    console.error('[MCP] 模块初始化失败:', err);
  }
}

/**
 * 应用退出回收（will-quit 调用）：同步杀 stdio 进程树防孤儿（R6）
 *
 * 不等待异步 close 完成（退出流程不可阻塞）；killProcessTree 是同步派发，
 * taskkill /T /F 在进程退出前已下达，足以保证子进程不残留。
 */
export function shutdownAll(): void {
  for (const managed of servers.values()) {
    managed.manualClose = true;
    unregisterServerTools(managed);
    if (managed.transport instanceof StdioClientTransport) {
      killProcessTree(managed.transport.pid);
    }
    // 异步 close 不等待；失败仅记日志
    managed.client?.close().catch(err => {
      console.warn('[MCP] 退出清理出错（忽略）:', err);
    });
  }
  servers.clear();
}

// ========== 查询与编排（handlers 调用） ==========

/** 服务器卡片列表：库中配置 + 内存实时状态融合（未连接过的显示 disconnected） */
export async function getServerStatuses(): Promise<McpServerListItem[]> {
  const configs = await listMcpServers(requireDb());
  return configs.map(config => {
    const managed = servers.get(config.id);
    return {
      id: config.id,
      name: config.name,
      transport: config.transport,
      url: config.url,
      command: config.command,
      args: config.args,
      hasHeaders: !!config.headers && Object.keys(config.headers).length > 0,
      hasEnv: !!config.env && Object.keys(config.env).length > 0,
      enabled: config.enabled,
      status: managed ? managed.status : 'disconnected',
      toolCount: managed ? managed.discovered.length : 0,
      lastError: managed ? managed.lastError : null,
    };
  });
}

/** 指定服务器的工具清单（未连接时为空数组，UI 提示连接后可见） */
export function listServerTools(serverId: string): McpDiscoveredTool[] {
  const managed = servers.get(serverId);
  return managed ? managed.discovered : [];
}

/**
 * 服务器级开关切换（toggle-server）：写库 + 连接/断开
 *
 * 启用 → 立即连接并注册工具；禁用 → 断开并注销（Agent 即时不可见）。
 */
export async function setServerEnabled(serverId: string, enabled: boolean): Promise<McpTestResult> {
  const database = requireDb();
  const config = await getMcpServerById(database, serverId);
  if (!config) return { success: false, error: 'MCP 服务器配置不存在（可能已被删除）' };

  // 全量保存仅改 enabled（saveMcpServer 的 UPDATE 分支不动运行时字段）；
  // 显式转换 nullable → optional，与 McpServerSaveInput 契约对齐
  const updated = await saveMcpServer(database, {
    id: config.id,
    name: config.name,
    transport: config.transport,
    url: config.url ?? undefined,
    headers: config.headers ?? undefined,
    command: config.command ?? undefined,
    args: config.args ?? undefined,
    env: config.env ?? undefined,
    enabled,
  });
  const managed = servers.get(serverId);
  if (managed) managed.config = updated;

  if (enabled) {
    return connectServer(serverId);
  }
  await disconnectServer(serverId);
  return { success: true };
}

/** 工具级开关变更后的注册刷新（toggle-tool）：按最新 overrides 重注册 */
export async function refreshToolRegistration(serverId: string): Promise<void> {
  const managed = servers.get(serverId);
  if (!managed || !managed.client) return; // 未连接无需注册
  unregisterServerTools(managed);
  await refreshDiscovered(managed);
  await registerServerTools(managed);
  await applyStatus(managed, { status: 'connected', toolCount: managed.discovered.length });
}

/**
 * 删除服务器：断开连接、注销工具、杀子进程、删除配置与开关行（级联）
 */
export async function removeServer(serverId: string): Promise<void> {
  const database = requireDb();
  const managed = servers.get(serverId);
  if (managed) {
    unregisterServerTools(managed);
    await safeClose(managed);
    servers.delete(serverId);
  }
  await deleteMcpServer(database, serverId);
}
