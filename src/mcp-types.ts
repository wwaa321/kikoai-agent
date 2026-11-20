/**
 * MCP 客户端渲染侧类型（单一来源）
 *
 * 此前定义在 vite-env.d.ts 的模块作用域内，无法被其他前端文件引用，
 * 也无法与主进程类型做契约校验。现独立为模块，由：
 * - vite-env.d.ts：import type 后用于 window.electron.mcp 的签名
 * - src/mcp-contract-check.ts：与 electron/mcp/mcp-types.ts 做严格相等校验（M-15）
 *
 * 修改任一侧字段时，契约校验会立即让 vue-tsc 失败。
 */

/** MCP 传输类型 */
export type McpTransport = 'http' | 'sse' | 'stdio';

/** MCP 连接状态机 */
export type McpConnectionStatus = 'connected' | 'disconnected' | 'error' | 'connecting';

/** MCP 服务器配置（编辑表单 / 保存入参） */
export interface McpServerSaveInput {
  id?: string;
  name: string;
  transport: McpTransport;
  url?: string;
  headers?: Record<string, string>;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  enabled?: boolean;
}

/** 保存后回传的安全摘要（M-01：不含 headers/env 明文，仅布尔表示是否配置） */
export interface McpServerSafeSummary {
  id: string;
  name: string;
  transport: McpTransport;
  enabled: boolean;
  hasHeaders: boolean;
  hasEnv: boolean;
}

/** 服务器卡片列表条目（配置摘要 + 实时状态） */
export interface McpServerListItem {
  id: string;
  name: string;
  transport: McpTransport;
  url: string | null;
  command: string | null;
  args: string[] | null;
  hasHeaders: boolean;
  hasEnv: boolean;
  enabled: boolean;
  status: McpConnectionStatus;
  toolCount: number;
  lastError: string | null;
}

/** 已发现的 MCP 工具条目（工具清单展示） */
export interface McpDiscoveredTool {
  serverId: string;
  name: string;
  namespacedName: string;
  description: string;
  inputSchema: Record<string, unknown> | null;
  enabled: boolean;
  isWriteOperation: boolean;
}

/** 连接测试结果 */
export interface McpTestResult {
  success: boolean;
  toolCount?: number;
  tools?: McpDiscoveredTool[];
  error?: string;
}

/** 状态变化广播负载（mcp:status-changed） */
export interface McpStatusChangedPayload {
  id: string;
  name: string;
  status: McpConnectionStatus;
  toolCount: number;
  lastError: string | null;
}
