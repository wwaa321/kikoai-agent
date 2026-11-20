/**
 * MCP 模块 - IPC handlers（渲染进程 ⇄ 主进程的配置管理通道）
 *
 * 职责（设计方案 §6.1）：
 * - 7 个 invoke/handle 通道的注册与参数校验（通道名常量见 mcp-types）
 * - mcp:save-server：字段校验（transport 完备性 / URL 格式 / 同名冲突）
 *   + 规范化名称 + 落库 + 保存即测试（D6，connectServer 立即验证连接）
 * - 其余通道为 manager 函数的薄封装（业务逻辑全部在 manager，本层只做编排）
 *
 * 返回格式遵循项目惯例（参照 cache-manager）：{ success: true, ...data } / { success: false, error }
 */

import { ipcMain } from 'electron';
import type sqlite3 from 'sqlite3';
import {
  McpServerSaveInput,
  MCP_IPC_CHANNELS,
  normalizeServerName,
  toSafeServerSummary,
} from './mcp-types';
import { saveMcpServer, getMcpServerByName, setMcpToolOverride, getConversationMountedServers, setConversationMountedServers } from './mcp-db';
import {
  connectServer,
  closeTestConnection,
  removeServer,
  setServerEnabled,
  getServerStatuses,
  listServerTools,
  refreshToolRegistration,
  reconnectServer,
} from './mcp-client-manager';

/**
 * 校验并归一化字符串映射（headers / env，M-12）
 *
 * 规则：
 * - undefined / null → 不提供（更新时保持库中原值）
 * - 必须是普通对象；数组 / 原始值 → 报错
 * - 值为 string 原样保留；number / boolean 转 string；对象 / 数组 / null 拒绝
 */
function normalizeStringMap(
  value: unknown,
  field: string
): { map: Record<string, string> } | { error: string } {
  if (value === undefined || value === null) return { map: {} };
  if (typeof value !== 'object' || Array.isArray(value)) {
    return { error: `${field} 必须是键值对象` };
  }
  const map: Record<string, string> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (typeof raw === 'string') {
      map[key] = raw;
    } else if (typeof raw === 'number' || typeof raw === 'boolean') {
      map[key] = String(raw);
    } else {
      return { error: `${field}.${key} 的值必须是字符串` };
    }
  }
  return { map };
}

/**
 * 校验保存入参，返回规范化后的输入；不合法时返回错误信息字符串
 *
 * 校验规则（§6.3）：
 * - name 经 normalizeServerName 规范化（[a-z0-9_]，工具命名空间前置约束 D7）
 * - transport ∈ http/sse/stdio
 * - stdio 型必填 command；http/sse 型必填 url 且为合法 http(s) 地址
 * - url/command 做首尾空白清理
 * - headers / env / args 做结构校验（M-12：IPC 边界不信任渲染进程入参）
 */
function validateAndNormalizeInput(input: McpServerSaveInput): { input: McpServerSaveInput } | { error: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { error: '参数无效：服务器配置必须是对象' };
  }
  if (input.id !== undefined && typeof input.id !== 'string') {
    return { error: '参数无效：id 必须是字符串' };
  }

  const name = normalizeServerName(String(input.name ?? ''));
  const transport = input.transport;

  if (!['http', 'sse', 'stdio'].includes(transport)) {
    return { error: `不支持的传输类型「${transport}」（仅支持 http / sse / stdio）` };
  }

  const url = typeof input.url === 'string' ? input.url.trim() : '';
  const command = typeof input.command === 'string' ? input.command.trim() : '';

  if (transport === 'stdio') {
    if (!command) return { error: 'stdio 型服务器必须填写可执行命令（如 node / npx）' };
  } else {
    if (!url) return { error: `${transport.toUpperCase()} 型服务器必须填写端点地址（url）` };
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return { error: `端点协议无效（${parsed.protocol}），仅支持 http/https: ${url}` };
      }
    } catch {
      return { error: `端点地址格式无效: ${url}` };
    }
  }

  // headers / env：键值必须是标量（M-12）
  const headers = normalizeStringMap(input.headers, 'headers');
  if ('error' in headers) return { error: headers.error };
  const env = normalizeStringMap(input.env, 'env');
  if ('error' in env) return { error: env.error };

  // args：必须是标量数组（M-12）
  let args: string[] | undefined;
  if (input.args !== undefined) {
    if (!Array.isArray(input.args)) return { error: 'args 必须是字符串数组' };
    args = [];
    for (const item of input.args) {
      if (typeof item === 'string') {
        args.push(item);
      } else if (typeof item === 'number' || typeof item === 'boolean') {
        args.push(String(item));
      } else {
        return { error: 'args 的元素必须是字符串' };
      }
    }
  }

  return {
    input: {
      ...input,
      name,
      url: url || undefined,
      command: command || undefined,
      headers: headers.map,
      env: env.map,
      args,
    },
  };
}

/**
 * 注册全部 MCP IPC handlers（main.ts app.whenReady 中调用）
 *
 * @param database 主数据库实例（校验查询用；连接生命周期由 manager 模块级持有）
 */
export function registerMcpHandlers(database: sqlite3.Database): void {
  // 保存服务器配置（新建/编辑），保存成功立即测试连接（D6）
  ipcMain.handle(MCP_IPC_CHANNELS.SAVE_SERVER, async (_event, input: McpServerSaveInput) => {
    try {
      if (!input || typeof input !== 'object') {
        return { success: false, error: '参数无效：缺少服务器配置对象' };
      }

      // 1. 字段校验与规范化
      const validated = validateAndNormalizeInput(input);
      if ('error' in validated) return { success: false, error: validated.error };
      const normalized = validated.input;

      // 2. 同名冲突检测（更新自身除外）：新建撞名直接报错，前端导入预览负责"覆盖/跳过"引导
      const existing = await getMcpServerByName(database, normalized.name);
      if (existing && existing.id !== normalized.id) {
        return {
          success: false,
          error: `同名服务器「${normalized.name}」已存在，请修改名称或编辑既有配置`,
        };
      }

      // 3. 落库（敏感值加密由 mcp-db 层完成）
      const server = await saveMcpServer(database, normalized);

      // 4. 保存即测试（D6）：无论 enabled 与否立即连接验证，JSON 错误/token 失效在保存刻暴露
      const testResult = await connectServer(server.id);

      // M-04：未启用的服务器只借助连接完成验证，测试成功即关闭，避免禁用服务器常驻连接/子进程
      if (!server.enabled && testResult.success) {
        await closeTestConnection(server.id);
      }

      // M-01：只回传安全摘要，绝不把 headers/env 明文送回渲染进程
      return { success: true, server: toSafeServerSummary(server), testResult };
    } catch (err) {
      console.error('[MCP] 保存服务器失败:', err);
      return { success: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  // 删除服务器（断开连接 + 注销工具 + 级联删除配置与开关行）
  ipcMain.handle(MCP_IPC_CHANNELS.DELETE_SERVER, async (_event, serverId: string) => {
    try {
      if (!serverId) return { success: false, error: '参数无效：缺少服务器 id' };
      await removeServer(serverId);
      return { success: true };
    } catch (err) {
      console.error('[MCP] 删除服务器失败:', err);
      return { success: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  // 服务器级启停（D3）：启用立即连接注册，禁用立即断开注销
  ipcMain.handle(
    MCP_IPC_CHANNELS.TOGGLE_SERVER,
    async (_event, serverId: string, enabled: boolean) => {
      try {
        if (!serverId) return { success: false, error: '参数无效：缺少服务器 id' };
        const testResult = await setServerEnabled(serverId, !!enabled);
        return { success: true, testResult };
      } catch (err) {
        console.error('[MCP] 切换服务器开关失败:', err);
        return { success: false, error: err instanceof Error ? err.message : String(err) };
      }
    }
  );

  // 服务器卡片列表（配置摘要 + 内存实时状态融合）
  ipcMain.handle(MCP_IPC_CHANNELS.LIST_SERVERS, async () => {
    try {
      const servers = await getServerStatuses();
      return { success: true, servers };
    } catch (err) {
      console.error('[MCP] 拉取服务器列表失败:', err);
      return { success: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  // 指定服务器的工具清单（未连接返回空数组，前端提示连接后可见）
  ipcMain.handle(MCP_IPC_CHANNELS.LIST_TOOLS, async (_event, serverId: string) => {
    try {
      if (!serverId) return { success: false, error: '参数无效：缺少服务器 id' };
      const tools = listServerTools(serverId);
      return { success: true, tools };
    } catch (err) {
      console.error('[MCP] 拉取工具清单失败:', err);
      return { success: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  // 工具级开关（D3 细控）：写库后即时同步注册表（禁用即对 Agent 不可见）
  ipcMain.handle(
    MCP_IPC_CHANNELS.TOGGLE_TOOL,
    async (_event, serverId: string, toolName: string, enabled: boolean) => {
      try {
        if (!serverId || !toolName) {
          return { success: false, error: '参数无效：缺少服务器 id 或工具名' };
        }
        await setMcpToolOverride(database, serverId, toolName, !!enabled);
        await refreshToolRegistration(serverId);
        return { success: true };
      } catch (err) {
        console.error('[MCP] 切换工具开关失败:', err);
        return { success: false, error: err instanceof Error ? err.message : String(err) };
      }
    }
  );

  // 手动测试连接（断开后重连语义：拆除既有会话再新建）
  ipcMain.handle(MCP_IPC_CHANNELS.TEST_CONNECTION, async (_event, serverId: string) => {
    try {
      if (!serverId) return { success: false, error: '参数无效：缺少服务器 id' };
      const testResult = await reconnectServer(serverId);
      return { success: true, testResult };
    } catch (err) {
      console.error('[MCP] 测试连接失败:', err);
      return { success: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  // T1.6a：读取对话的会话级挂载列表（ChatWindow 切换对话时恢复勾选态）
  ipcMain.handle(MCP_IPC_CHANNELS.GET_MOUNTED, async (_event, conversationId: string) => {
    try {
      if (!conversationId || typeof conversationId !== 'string') {
        return { success: false, error: '参数无效：缺少对话 id' };
      }
      const servers = await getConversationMountedServers(database, conversationId);
      return { success: true, servers };
    } catch (err) {
      console.error('[MCP] 读取对话挂载列表失败:', err);
      return { success: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  // T1.6a：写入对话的会话级挂载列表（用户在 ChatWindow 选择器中勾选/取消）
  ipcMain.handle(
    MCP_IPC_CHANNELS.SET_MOUNTED,
    async (_event, conversationId: string, serverNames: string[]) => {
      try {
        if (!conversationId || typeof conversationId !== 'string') {
          return { success: false, error: '参数无效：缺少对话 id' };
        }
        if (!Array.isArray(serverNames)) {
          return { success: false, error: '参数无效：挂载列表必须是数组' };
        }
        await setConversationMountedServers(database, conversationId, serverNames);
        return { success: true };
      } catch (err) {
        console.error('[MCP] 写入对话挂载列表失败:', err);
        return { success: false, error: err instanceof Error ? err.message : String(err) };
      }
    }
  );
}
