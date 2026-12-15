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
import { exec, execFile, execFileSync } from 'child_process';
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
  listMcpServerRuntime,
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
  buildResourceVirtualTools,
  serializeResourceListText,
  serializeReadResourceContents,
  RESOURCE_LIST_TOOL_NAME,
  RESOURCE_READ_TOOL_NAME,
  McpRawTool,
  McpCallResult,
  McpCallToolFn,
} from './mcp-tool-adapter';
// M-02：工具归属索引（解决 mcp_<server>_<tool> 命名空间歧义）
import { indexToolOwner, unindexToolOwner, getToolOwnerServer } from './mcp-tool-index';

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
  /** 资源虚拟工具（MCP Resources → list_resources / read_resource），无资源能力时为空 */
  virtualTools: McpRawTool[];
  discovered: McpDiscoveredTool[];  // 融合开关状态后的工具清单（UI/注销用）
  /** 已实际注册到 dynamicToolRegistry 的注册名集合（注销依据，避免依赖 discovered 快照） */
  registeredNames: Set<string>;
  connecting: Promise<McpTestResult> | null; // 并发防抖：连接中复用同一 Promise
  /**
   * 生命周期代次（M-03）：连接/断开/删除等操作发起时自增。
   * 所有异步回调（onclose / 连接结果 / 状态写回）凭代次判断是否已被后续操作取代，
   * 失效的尝试不得再改动共享状态，避免旧连接回调清掉新会话。
   */
  generation: number;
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
      virtualTools: [],
      discovered: [],
      registeredNames: new Set(),
      connecting: null,
      generation: 0,
    };
    servers.set(config.id, managed);
  } else {
    managed.config = config;
  }
  return managed;
}

// ========== 状态写回与广播 ==========

/**
 * 更新内存状态 + 落库 + 广播全部窗口（三处一致的单一入口）
 *
 * @param gen 发起操作时的代次；传入后代次失效则整体跳过（M-03，避免旧尝试覆盖新状态）
 */
async function applyStatus(
  managed: ManagedServer,
  update: McpRuntimeUpdate & { status: McpConnectionStatus },
  gen: number = managed.generation
): Promise<void> {
  if (managed.generation !== gen) return;
  managed.status = update.status;
  if (update.lastError !== undefined) managed.lastError = update.lastError;
  try {
    await updateMcpServerRuntime(requireDb(), managed.config.id, update);
  } catch (err) {
    // 状态写库失败不阻断连接流程（内存状态与广播仍生效）
    console.error('[MCP] 状态写库失败:', err);
  }
  // 写库是异步的，期间可能已被新操作接管：失效则不再广播旧状态
  if (managed.generation !== gen) return;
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

// ========== 非 Windows：登录 Shell 的 PATH 修复（P1-02） ==========

/**
 * 兜底路径：即使 Shell 探测失败，也覆盖 node/npx 的常见安装位置
 * - Apple Silicon Homebrew：/opt/homebrew/bin
 * - Intel Homebrew / 官方安装包：/usr/local/bin
 */
const POSIX_FALLBACK_PATHS = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'];

/** PATH 修复只执行一次（成功/失败都缓存），避免每次连接都拉一个 Shell */
let posixPathFixPromise: Promise<void> | null = null;

/** 合并多段 PATH：按 ':' 拆分、去重、保序（Shell 优先 → 进程原值 → 兜底） */
function mergePathSegments(...segments: string[]): string {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const segment of segments) {
    for (const item of segment.split(':')) {
      const trimmed = item.trim();
      if (!trimmed || seen.has(trimmed)) continue;
      seen.add(trimmed);
      merged.push(trimmed);
    }
  }
  return merged.join(':');
}

/**
 * macOS/Linux：把登录 Shell 的 PATH 合并进 process.env（仅一次）
 *
 * 背景：从 Finder/Dock 启动的 Electron 继承 LaunchServices 的精简 PATH
 * （/usr/bin:/bin:/usr/sbin:/sbin），nvm / Homebrew / volta 安装的 node、npx 全部不可见，
 * 用户配置的 stdio 型 MCP 服务器会直接 ENOENT 失败。
 *
 * 实现：用 `-ilc` 让 Shell 先加载登录/交互配置（nvm、brew shellenv 通常写在这里）再输出 PATH；
 * 用标记串定位输出，避免登录脚本的杂项输出污染结果。
 * 失败或超时则保留原 PATH 并叠加兜底路径。Windows 直接返回，行为完全不变。
 */
function ensurePosixShellPath(): Promise<void> {
  if (process.platform === 'win32') return Promise.resolve();
  if (posixPathFixPromise) return posixPathFixPromise;

  posixPathFixPromise = new Promise<void>((resolve) => {
    const shell = process.env.SHELL || '/bin/zsh';
    const marker = '__KIKO_SHELL_PATH__';
    execFile(
      shell,
      ['-ilc', `printf '${marker}%s' "$PATH"`],
      { timeout: 3000, encoding: 'utf8' },
      (err, stdout) => {
        const base = process.env.PATH || '';
        const raw = typeof stdout === 'string' ? stdout : String(stdout || '');
        // 只取标记之后、首个换行之前的内容（PATH 本身不含换行）
        const markerIndex = raw.lastIndexOf(marker);
        const fromShell =
          markerIndex >= 0 ? raw.slice(markerIndex + marker.length).split('\n')[0].trim() : '';

        // 合并后写回 process.env：SDK 的 getDefaultEnvironment() 会从 process.env.PATH 取值传给子进程
        process.env.PATH = mergePathSegments(fromShell, base, POSIX_FALLBACK_PATHS.join(':'));

        if (err) {
          console.warn('[MCP] 读取登录 Shell 的 PATH 失败，使用兜底路径:', err?.message || err);
        } else {
          console.log(`[MCP] 已合并登录 Shell 的 PATH（${process.env.PATH.split(':').length} 项）`);
        }
        resolve();
      }
    );
  });
  return posixPathFixPromise;
}

/** 同步休眠：仅供「退出 / 断开连接」这类不允许 await 的同步回收路径使用 */
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * 收集某进程的全部子孙 pid（POSIX）
 * 用一次 `ps` 快照构建父子关系后 BFS，避免逐层 fork pgrep；失败时返回空数组。
 */
function collectDescendantPids(rootPid: number): number[] {
  try {
    const snapshot = execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8', timeout: 1500 });
    const childrenOf = new Map<number, number[]>();
    for (const line of snapshot.split('\n')) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 2) continue;
      const pid = Number(parts[0]);
      const ppid = Number(parts[1]);
      if (!Number.isFinite(pid) || !Number.isFinite(ppid)) continue;
      const siblings = childrenOf.get(ppid);
      if (siblings) siblings.push(pid);
      else childrenOf.set(ppid, [pid]);
    }
    const descendants: number[] = [];
    const queue: number[] = [rootPid];
    while (queue.length > 0) {
      const current = queue.shift() as number;
      for (const child of childrenOf.get(current) || []) {
        descendants.push(child);
        queue.push(child);
      }
    }
    return descendants;
  } catch (err: any) {
    console.warn('[MCP] 收集子进程失败（忽略）:', err?.message || err);
    return [];
  }
}

/**
 * 杀整棵进程树（stdio 回收，防孤儿 R6）。进程已退出时静默容错。
 *
 * - Windows：taskkill /T /F（cmd /c npx 场景下 cmd → node 的孙进程一并回收），行为与旧版一致
 * - POSIX：SDK 采用非 detached spawn，拿不到独立进程组（kill(-pid) 会误伤主进程），
 *   因此按 ps 快照收集子孙，先 SIGTERM（自底向上），短暂轮询后对残余补 SIGKILL
 */
function killProcessTree(pid: number | null): void {
  if (!pid) return;

  if (process.platform === 'win32') {
    try {
      // /T 连同子孙进程一起终止（cmd /c npx 场景：cmd → node 的孙进程也会被回收）
      exec(`taskkill /PID ${pid} /T /F`);
    } catch {
      /* 目标进程已退出：无需处理 */
    }
    return;
  }

  try {
    // 先叶子后父节点：父进程先退出会让子进程被 reparent，快照就不准了
    const targets = [...collectDescendantPids(pid).reverse(), pid];
    const isAlive = (target: number): boolean => {
      try {
        process.kill(target, 0);
        return true;
      } catch {
        return false;
      }
    };

    for (const target of targets) {
      try {
        process.kill(target, 'SIGTERM');
      } catch {
        /* 该进程已退出 */
      }
    }

    // 退出流程是同步的，不能 await：轮询等待进程退出（最多 120ms），全部退出则提前结束
    for (let waited = 0; waited < 120 && targets.some(isAlive); waited += 20) {
      sleepSync(20);
    }

    // 仍存活的补 SIGKILL（如 MCP 服务器忽略 SIGTERM）
    for (const target of targets) {
      if (!isAlive(target)) continue;
      try {
        process.kill(target, 'SIGKILL');
      } catch {
        /* 已在探活与补刀之间退出 */
      }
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
/**
 * 合并「服务器真实工具 + 资源虚拟工具」
 *
 * 虚拟工具统一排在真实工具之后；buildVirtualResourceTools 已过滤同名真实工具，
 * 因此不存在"虚拟工具覆盖真实工具"的路由风险。
 */
function allRawTools(managed: ManagedServer): McpRawTool[] {
  return managed.virtualTools.length > 0
    ? [...managed.rawTools, ...managed.virtualTools]
    : managed.rawTools;
}

/**
 * 计算资源虚拟工具（MCP Resources 支持）
 *
 * 仅当服务器在 initialize 中声明 resources 能力时提供；
 * 真实工具已占用 list_resources / read_resource 名称时跳过虚拟工具，避免同名冲突。
 */
function buildVirtualResourceTools(client: Client, rawTools: McpRawTool[]): McpRawTool[] {
  const capabilities = client.getServerCapabilities();
  if (!capabilities?.resources) return [];
  const realNames = new Set(rawTools.map(t => t.name));
  return buildResourceVirtualTools().filter(t => !realNames.has(t.name));
}

/**
 * 资源虚拟工具调用：list_resources → resources/list + resources/templates/list
 *
 * 模板列表是可选能力：部分服务器未实现该方法会报错，此时忽略模板、仍返回资源列表。
 */
async function callListResources(client: Client): Promise<McpCallResult> {
  // SDK 1.32 的 resources 方法不支持 RequestOptions，走协议默认超时（60s）
  const listResult = await client.listResources();
  let templates: Array<{ uriTemplate?: string; name?: string; description?: string; mimeType?: string }> = [];
  try {
    const templateResult = await client.listResourceTemplates();
    templates = templateResult.resourceTemplates ?? [];
  } catch (err) {
    console.warn('[MCP] 获取资源模板失败（不影响资源列表）:', err instanceof Error ? err.message : err);
  }
  return {
    content: [
      { type: 'text', text: serializeResourceListText(listResult.resources ?? [], templates) },
    ],
  };
}

/** 资源虚拟工具调用：read_resource → resources/read（uri 必填） */
async function callReadResource(
  client: Client,
  args: Record<string, unknown> | undefined
): Promise<McpCallResult> {
  const uri = typeof args?.uri === 'string' ? args.uri.trim() : '';
  if (!uri) throw new Error('read_resource 需要非空字符串参数 uri');
  const result = await client.readResource({ uri });
  return {
    content: [{ type: 'text', text: serializeReadResourceContents(result.contents ?? []) }],
  };
}

function buildCallFn(managed: ManagedServer): McpCallToolFn {
  return async (toolName, args) => {
    const client = managed.client;
    if (!client) {
      throw new Error(`服务器「${managed.config.name}」当前未连接，无法调用工具`);
    }
    // 资源虚拟工具走 resources/* 协议，而不是 tools/call
    if (toolName === RESOURCE_LIST_TOOL_NAME) return callListResources(client);
    if (toolName === RESOURCE_READ_TOOL_NAME) return callReadResource(client, args);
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

/**
 * 刷新 discovered 清单（融合最新 overrides）。连接成功或开关变更后调用（无论服务器是否启用）
 *
 * @returns 是否成功写入；代次失效（期间被断开/重连取代）返回 false 且不写共享状态
 */
async function refreshDiscovered(managed: ManagedServer, gen: number = managed.generation): Promise<boolean> {
  const overrides = await getMcpToolOverrides(requireDb(), managed.config.id);
  if (managed.generation !== gen) return false;
  managed.discovered = buildDiscoveredTools(
    managed.config.id,
    managed.config.name,
    allRawTools(managed),
    overrides
  );
  return true;
}

/**
 * 按当前开关状态注册工具到 Agent 注册表（autoEnabled，D3 服务器+工具双级开关）
 *
 * 前置条件：discovered 已刷新（doConnect / refreshToolRegistration 先调 refreshDiscovered）。
 * 服务器未启用时仅刷新清单不注册（连接测试 D6 仍可展示工具数）。
 *
 * @param gen 发起操作时的代次；等待开关读库期间代次失效则放弃注册（M-03）
 */
async function registerServerTools(managed: ManagedServer, gen: number = managed.generation): Promise<void> {
  if (managed.generation !== gen) return;
  if (!managed.config.enabled) return; // 服务器级开关关闭时不注册
  const overrides = await getMcpToolOverrides(requireDb(), managed.config.id);
  if (managed.generation !== gen) return; // 读库期间被断开/重连取代：不得注册
  // 虚拟资源工具与真实工具一同受工具级开关控制
  const enabledRawTools = allRawTools(managed).filter(t => overrides[t.name] !== false);
  const agentTools = adaptTools(managed.config.name, enabledRawTools, buildCallFn(managed));
  for (const tool of agentTools) {
    const name = tool.definition.function.name;
    // M-02 命名空间歧义防护：注册名已被其他服务器占用时不覆盖
    // （server=a + tool=b_c 与 server=a_b + tool=c 会撞名）
    const owner = getToolOwnerServer(name);
    if (owner && owner !== managed.config.name) {
      console.warn(
        `[MCP] 工具名冲突：${name} 已归属服务器「${owner}」，` +
          `服务器「${managed.config.name}」的同名工具跳过注册（请修改服务器名或工具名）`
      );
      continue;
    }
    dynamicToolRegistry.registerExtensionTool(tool);
    dynamicToolRegistry.addAutoEnabledFunction(name);
    // 登记精确归属（llm.ts 会话级挂载过滤依赖此索引，不再用前缀推断）
    indexToolOwner(name, managed.config.name);
    managed.registeredNames.add(name);
  }
}

/** 注销该服务器全部已注册工具（断开/禁用/删除/开关刷新前调用） */
function unregisterServerTools(managed: ManagedServer): void {
  // 按注册时记录的名称精确注销，并同步清理归属索引
  for (const name of managed.registeredNames) {
    dynamicToolRegistry.unregisterExtensionTool(name);
    unindexToolOwner(name);
  }
  managed.registeredNames.clear();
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

  // 每次发起连接推进代次：旧会话的 onclose 与在途尝试随即失效（M-03）
  const gen = ++managed.generation;
  const attempt = doConnect(managed, gen).finally(() => {
    // 仅当没有更新的操作接管时才清空防抖入口
    if (managed.generation === gen) managed.connecting = null;
  });
  managed.connecting = attempt;
  return attempt;
}

/** 代次失效时的统一返回（UI 按普通失败展示即可，无需区分内部原因） */
function cancelledResult(): McpTestResult {
  return { success: false, error: '连接操作已被后续操作取代' };
}

/**
 * 连接主流程（由 connectServer 包装并发防抖后调用）
 *
 * M-03 代次保护：会话资源（client/transport）在提交前只存在于局部变量，
 * 每个异步节点后校验代次；一旦失效立即关闭本地资源并放弃提交，
 * 绝不改动共享的 ManagedServer 字段（那是新操作的领地）。
 */
async function doConnect(managed: ManagedServer, gen: number): Promise<McpTestResult> {
  const database = requireDb();
  const isCurrent = () => managed.generation === gen;

  // 拆除既有连接；旧 client 的 onclose 因代次不匹配会被忽略（见下方 onclose）
  await teardown(managed);
  if (!isCurrent()) return cancelledResult();

  await applyStatus(managed, { status: 'connecting', lastError: null }, gen);
  if (!isCurrent()) return cancelledResult();

  // 非 Windows：首次连接前合并登录 Shell 的 PATH（nvm / Homebrew 安装的 npx 才可见，P1-02）
  // Windows 下 ensurePosixShellPath 直接 resolve，无任何额外开销
  await ensurePosixShellPath();
  if (!isCurrent()) return cancelledResult();

  const client = new Client(getClientInfo(), { capabilities: {} });
  let transport: Transport;
  try {
    transport = buildTransport(managed.config);
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    await applyStatus(managed, { status: 'error', lastError: error }, gen);
    return { success: false, error };
  }

  // stdio：连接前挂 stderr 监听（SDK 保证流在 start 前可 attach，不丢早期错误输出）。
  // 缓冲为本次尝试私有，避免被已失效的旧尝试输出污染
  let stderrBuffer = '';
  if (transport instanceof StdioClientTransport) {
    const stderrStream = transport.stderr;
    if (stderrStream) {
      stderrStream.on('data', (chunk: Buffer) => {
        if (stderrBuffer.length < STDERR_BUFFER_LIMIT) {
          stderrBuffer += chunk.toString('utf8');
        }
      });
    }
  }

  // 主动关闭标记：本次尝试自行 close 时，onclose 不应按"意外断开"处理
  let closedIntentionally = false;
  client.onclose = () => {
    if (closedIntentionally) return;
    // 代次失效 = 该会话已被更新的连接/断开操作取代，旧回调无权改动共享状态
    if (managed.generation !== gen) return;
    // 意外断开：注销工具、清空工具清单、状态落 disconnected
    unregisterServerTools(managed);
    managed.rawTools = [];
    managed.virtualTools = [];
    managed.discovered = [];
    managed.client = null;
    managed.transport = null;
    void applyStatus(managed, { status: 'disconnected' }, gen);
  };
  client.onerror = (err: Error) => {
    // 运行期传输错误：记录但不立即断开（SDK 可能自行恢复；P1 接自动重连 T1.2）
    console.warn(`[MCP] 服务器「${managed.config.name}」传输错误:`, err.message);
  };

  try {
    await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS });
  } catch (err) {
    const error = friendlyConnectError(err, managed, stderrBuffer);
    closedIntentionally = true;
    await closeSession(client, transport);
    await applyStatus(managed, { status: 'error', lastError: error }, gen);
    return { success: false, error };
  }

  // 握手成功但期间已被断开/重连：丢弃本次会话，防止"幽灵连接"（M-03）
  if (!isCurrent()) {
    closedIntentionally = true;
    await closeSession(client, transport);
    return cancelledResult();
  }

  // 提交会话（此后才允许操作共享字段）
  managed.client = client;
  managed.transport = transport;

  let rawTools: McpRawTool[];
  try {
    rawTools = await listAllTools(client);
  } catch (err) {
    const error = `连接成功但获取工具清单失败: ${err instanceof Error ? err.message : String(err)}`;
    // 仅当事次仍有效时才清理共享字段（失效时新操作已接管）
    if (managed.generation === gen) {
      closedIntentionally = true;
      await closeSession(client, transport);
      managed.client = null;
      managed.transport = null;
      await applyStatus(managed, { status: 'error', lastError: error }, gen);
    }
    return { success: false, error };
  }

  // 拉清单期间被取代：关闭本地资源（若共享字段仍指向本次会话则一并清空）
  if (!isCurrent()) {
    closedIntentionally = true;
    await closeSession(client, transport);
    if (managed.client === client) {
      managed.client = null;
      managed.transport = null;
    }
    return cancelledResult();
  }

  managed.rawTools = rawTools;
  // 服务器声明 resources 能力时，追加两个只读虚拟工具（MCP Resources 支持）
  managed.virtualTools = buildVirtualResourceTools(client, rawTools);

  // 修剪失效的工具开关行（§4.2 增量同步），刷新清单后按开关注册
  try {
    await pruneMcpToolOverrides(database, managed.config.id, allRawTools(managed).map(t => t.name));
  } catch (err) {
    console.warn('[MCP] 工具开关修剪失败（不阻断连接）:', err);
  }

  // 刷新清单（内部带代次校验，失效返回 false）
  if (!(await refreshDiscovered(managed, gen))) return cancelledResult();

  await registerServerTools(managed, gen);
  if (!isCurrent()) return cancelledResult(); // 注册前已被取代（registerServerTools 内部已自检）

  await applyStatus(managed, {
    status: 'connected',
    lastError: null,
    toolCount: managed.discovered.length,
  }, gen);
  if (!isCurrent()) return cancelledResult(); // 状态写库期间被取代：不再返回旧结果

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
function friendlyConnectError(err: unknown, managed: ManagedServer, stderrBuffer: string): string {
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
  if (stderrBuffer.trim()) {
    const tail = stderrBuffer.slice(-1024).trim();
    message += `\n服务器输出: ${tail}`;
  }
  return message;
}

/**
 * 关闭一组会话资源（不触碰 ManagedServer 字段）
 *
 * 抽出的原因（M-03）：代次失效的连接尝试只持有局部 client/transport，
 * 需要在不动共享状态的前提下自行回收，因此关闭动作必须与状态清理解耦。
 */
async function closeSession(client: Client | null, transport: Transport | null): Promise<void> {
  try {
    // stdio：先杀进程树（Windows 下 close 的 kill 只杀直连子进程，cmd /c 包装的孙进程需 /T）
    if (transport instanceof StdioClientTransport) {
      killProcessTree(transport.pid);
    }
    if (client) {
      await client.close();
    } else if (transport) {
      await transport.close();
    }
  } catch (err) {
    console.warn('[MCP] 关闭连接时出错（忽略）:', err);
  }
}

/** 关闭当前会话并回收子进程（容错：任何一步失败不抛出） */
async function safeClose(managed: ManagedServer): Promise<void> {
  const client = managed.client;
  const transport = managed.transport;
  await closeSession(client, transport);
  managed.client = null;
  managed.transport = null;
}

/** 拆除连接（注销工具 + 关闭会话；不写状态，由调用方决定后续状态） */
async function teardown(managed: ManagedServer): Promise<void> {
  if (!managed.client && !managed.transport) return;
  unregisterServerTools(managed);
  await safeClose(managed);
  managed.rawTools = [];
  managed.virtualTools = [];
  managed.discovered = [];
}

/** 主动断开服务器：注销工具、关闭连接、状态落 disconnected */
export async function disconnectServer(serverId: string): Promise<void> {
  const managed = servers.get(serverId);
  if (!managed) return;
  // 推进代次：在途连接与旧 onclose 全部失效（M-03）
  const gen = ++managed.generation;
  // 断开即取消防抖复用入口；在途尝试检测到代次失效后会自行关闭本地资源
  managed.connecting = null;
  await teardown(managed);
  await applyStatus(managed, { status: 'disconnected', lastError: null }, gen);
}

/** 重连：拆除后重建 */
export async function reconnectServer(serverId: string): Promise<McpTestResult> {
  await disconnectServer(serverId);
  const result = await connectServer(serverId);
  // M-04：未启用服务器的"测试连接"仅借连接验证，成功后立即回收，避免禁用状态常驻连接
  if (result.success) {
    const managed = servers.get(serverId);
    if (managed && !managed.config.enabled) {
      await closeTestConnection(serverId);
    }
  }
  return result;
}

/**
 * 关闭"保存即测试/测试连接"建立的连接（M-04）
 *
 * 未启用的服务器不应保持连接：测试结束立即回收连接与子进程，
 * 状态回落 disconnected，但保留 lastError（失败信息仍供卡片展示）。
 */
export async function closeTestConnection(serverId: string): Promise<void> {
  const managed = servers.get(serverId);
  if (!managed) return;
  // 推进代次：使在途连接与旧 onclose 失效（与 disconnectServer 同语义）
  const gen = ++managed.generation;
  managed.connecting = null;
  await teardown(managed);
  // 不传 lastError：undefined 表示保持原值（测试失败摘要不被清空）
  await applyStatus(managed, { status: 'disconnected' }, gen);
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
    managed.generation++; // 使在途连接与旧回调失效，避免退出过程中再改状态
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
  const database = requireDb();
  // M-13：读取持久化运行态作为内存缺失时的回退（重启后仍能展示上次错误与工具数）
  const runtime = await listMcpServerRuntime(database);
  const configs = await listMcpServers(database);
  return configs.map(config => {
    const managed = servers.get(config.id);
    const persisted = runtime.get(config.id);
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
      // status 以内存态为准（重启后进程态不可信）；lastError/toolCount 允许回退到库
      status: managed ? managed.status : 'disconnected',
      toolCount: managed ? managed.discovered.length : (persisted?.toolCount ?? 0),
      lastError: managed ? managed.lastError : (persisted?.lastError ?? null),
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
  // 未连接或正在连接时无需刷新：在途连接提交后自会按最新开关注册（避免与之交错）
  if (!managed || !managed.client || managed.connecting) return;
  // 固定本次操作代次，避免刷新过程中被重连/断开取代后继续写入
  const gen = managed.generation;
  unregisterServerTools(managed);
  if (!(await refreshDiscovered(managed, gen))) return;
  await registerServerTools(managed, gen);
  await applyStatus(managed, { status: 'connected', toolCount: managed.discovered.length }, gen);
}

/**
 * 删除服务器：断开连接、注销工具、杀子进程、删除配置与开关行（级联）
 */
export async function removeServer(serverId: string): Promise<void> {
  const database = requireDb();
  const managed = servers.get(serverId);
  if (managed) {
    managed.generation++; // 使在途连接与旧 onclose 失效（M-03）
    managed.connecting = null;
    unregisterServerTools(managed);
    await safeClose(managed);
    servers.delete(serverId);
  }
  await deleteMcpServer(database, serverId);
}
