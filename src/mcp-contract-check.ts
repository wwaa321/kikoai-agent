/**
 * MCP 渲染侧类型契约校验（M-15）
 *
 * 原因：渲染进程的全局类型声明在 vite-env.d.ts，主进程类型在 electron/mcp/mcp-types.ts，
 * 二者仍是双份定义。此前缺少校验，已经发生过实际漂移（M-05 的命名规则）。
 *
 * 本文件不产生运行时产物，只用「严格类型相等」断言把两侧锁死：
 * 任一字段增删、可选性变化、类型改动，`vue-tsc` 都会在这里报错。
 * 修改 MCP IPC 数据结构时，两侧必须同步，否则编译即失败。
 */
import type {
  McpTransport as RendererTransport,
  McpConnectionStatus as RendererConnectionStatus,
  McpServerSaveInput as RendererServerSaveInput,
  McpServerSafeSummary as RendererServerSafeSummary,
  McpServerListItem as RendererServerListItem,
  McpDiscoveredTool as RendererDiscoveredTool,
  McpTestResult as RendererTestResult,
  McpStatusChangedPayload as RendererStatusChangedPayload,
} from './mcp-types';
import type {
  McpTransport as ElectronTransport,
  McpConnectionStatus as ElectronConnectionStatus,
  McpServerSaveInput as ElectronServerSaveInput,
  McpServerSafeSummary as ElectronServerSafeSummary,
  McpServerListItem as ElectronServerListItem,
  McpDiscoveredTool as ElectronDiscoveredTool,
  McpTestResult as ElectronTestResult,
  McpStatusChangedPayload as ElectronStatusChangedPayload,
} from '../electron/mcp/mcp-types';

/** 断言条件类型为 true，否则编译报错 */
type Expect<T extends true> = T;

/** 严格的类型相等判定（比双向 assignable 更严，能发现可选性/字段差异） */
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;

/** 左侧为 src/mcp-types.ts 渲染侧类型，右侧为主进程导出类型（逐项必须完全一致） */
export type McpContractCheck = [
  Expect<Equal<RendererTransport, ElectronTransport>>,
  Expect<Equal<RendererConnectionStatus, ElectronConnectionStatus>>,
  Expect<Equal<RendererServerSaveInput, ElectronServerSaveInput>>,
  Expect<Equal<RendererServerSafeSummary, ElectronServerSafeSummary>>,
  Expect<Equal<RendererServerListItem, ElectronServerListItem>>,
  Expect<Equal<RendererDiscoveredTool, ElectronDiscoveredTool>>,
  Expect<Equal<RendererTestResult, ElectronTestResult>>,
  Expect<Equal<RendererStatusChangedPayload, ElectronStatusChangedPayload>>,
];
