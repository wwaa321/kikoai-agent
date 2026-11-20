/**
 * MCP 模块 - 数据库 CRUD 与敏感字段加密序列化
 *
 * 职责（设计方案 §5）：
 * - mcp_servers / mcp_tool_overrides 两表的 Promise 化读写
 * - headers/env 的"敏感值单值加密"序列化：key 名明文保留（便于识别与调试），
 *   敏感值用 AES-256-CBC 加密（D8，复用 communication-service 的 encryptPassword，
 *   与 vision_config 同款机制）
 * - 运行状态（status / last_error / tool_count）写回
 *
 * 本模块是 mcp-handlers（IPC 层）与 mcp-client-manager（连接层）的公共数据依赖，
 * 不包含任何连接/进程管理逻辑（那是 mcp-client-manager 的职责）。
 */

import type sqlite3 from 'sqlite3';
import { randomUUID } from 'crypto';
import { encryptPassword, decryptPassword } from '../extension-tools/communication-service';
import { McpServerConfig, McpServerSaveInput, McpTransport, McpConnectionStatus, normalizeServerName } from './mcp-types';

// ========== Promise 化的 sqlite3 基础包装（各模块独立定义的项目惯例） ==========

function dbRun(db: sqlite3.Database, sql: string, params: any[] = []): Promise<void> {
  return new Promise((resolve, reject) => {
    db.run(sql, params, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

function dbGet<T>(db: sqlite3.Database, sql: string, params: any[] = []): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
      if (err) reject(err);
      else resolve(row as T | undefined);
    });
  });
}

function dbAll<T>(db: sqlite3.Database, sql: string, params: any[] = []): Promise<T[]> {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) reject(err);
      else resolve(rows as T[]);
    });
  });
}

// ========== 敏感 key 启发式识别（设计方案 §5.3） ==========

/**
 * 判断配置项 key 名是否为敏感凭据类字段
 *
 * 启发式规则：key 名（大小写不敏感）包含以下任一子串即视为敏感：
 * authorization / token / secret / key / password / passwd / credential
 * 例：Authorization、X-Auth-Token、KIKO_TOKEN、app_secret、api_key 均命中；
 *     url、APP_ID、WS_URL 等普通配置不命中（保持明文，便于调试）。
 * 误报（如含 "key" 的普通变量名）仅导致多余加密，解密透明无功能影响，安全侧倾斜可接受。
 */
function isSensitiveKey(key: string): boolean {
  const lower = key.toLowerCase();
  return (
    lower.includes('authorization') ||
    lower.includes('token') ||
    lower.includes('secret') ||
    lower.includes('key') ||
    lower.includes('password') ||
    lower.includes('passwd') ||
    lower.includes('credential')
  );
}

/**
 * 将 headers/env 对象序列化为落库 JSON：
 * key 名原样保留，敏感值逐项 AES-256-CBC 加密，非敏感值明文。
 * 空对象 / undefined 统一存 NULL（区别于"配置了但为空"）。
 */
function encodeMapForStorage(map: Record<string, string> | null | undefined): string | null {
  if (!map || Object.keys(map).length === 0) return null;
  const encoded: Record<string, string> = {};
  for (const [k, v] of Object.entries(map)) {
    encoded[k] = isSensitiveKey(k) ? encryptPassword(v) : v;
  }
  return JSON.stringify(encoded);
}

/**
 * 从库中读出 headers/env JSON 并解密敏感值。
 * 解析失败（历史脏数据/手工改库）时返回 null，由上层以"未配置"兜底，不阻断流程。
 * decryptPassword 对非加密格式原样返回，天然兼容明文存量数据。
 */
function decodeMapFromStorage(json: string | null): Record<string, string> | null {
  if (!json) return null;
  try {
    const parsed = JSON.parse(json);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    const decoded: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      decoded[k] = isSensitiveKey(k) ? decryptPassword(String(v)) : String(v);
    }
    return decoded;
  } catch {
    return null;
  }
}

/** 解析 args JSON 数组；非法内容返回 null（以"未配置参数"兜底） */
function safeParseArgsArray(json: string | null): string[] | null {
  if (!json) return null;
  try {
    const parsed = JSON.parse(json);
    if (!Array.isArray(parsed)) return null;
    return parsed.map(String);
  } catch {
    return null;
  }
}

// ========== 行映射 ==========

/** mcp_servers 表的原始行结构（headers/args/env 为 JSON 字符串） */
interface McpServerRow {
  id: string;
  name: string;
  transport: string;
  url: string | null;
  headers: string | null;
  command: string | null;
  args: string | null;
  env: string | null;
  enabled: number;
  status: string;
  last_error: string | null;
  tool_count: number;
  created_at: string;
  updated_at: string;
}

/** 数据库行 → 明文配置对象（解密 headers/env、展开布尔/数组字段） */
function rowToConfig(row: McpServerRow): McpServerConfig {
  return {
    id: row.id,
    name: row.name,
    transport: row.transport as McpTransport,
    url: row.url,
    headers: decodeMapFromStorage(row.headers),
    command: row.command,
    args: safeParseArgsArray(row.args),
    env: decodeMapFromStorage(row.env),
    enabled: row.enabled === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// ========== mcp_servers CRUD ==========

/** 拉取全部服务器配置（按创建时间正序，列表展示稳定） */
export async function listMcpServers(db: sqlite3.Database): Promise<McpServerConfig[]> {
  const rows = await dbAll<McpServerRow>(db, 'SELECT * FROM mcp_servers ORDER BY created_at ASC');
  return rows.map(rowToConfig);
}

/** 持久化的运行态快照（M-13：进程重启后内存态为空时的展示回退） */
export interface McpServerRuntimeSnapshot {
  lastError: string | null;
  toolCount: number;
}

/**
 * 批量读取服务器持久化运行态（id → 快照）
 *
 * 只读 last_error / tool_count：status 在重启后不可信（进程已断开），
 * 由 manager 以内存态为准，此接口仅补齐"上次错误/上次工具数"的展示。
 */
export async function listMcpServerRuntime(
  db: sqlite3.Database
): Promise<Map<string, McpServerRuntimeSnapshot>> {
  const rows = await dbAll<Pick<McpServerRow, 'id' | 'last_error' | 'tool_count'>>(
    db,
    'SELECT id, last_error, tool_count FROM mcp_servers'
  );
  const map = new Map<string, McpServerRuntimeSnapshot>();
  for (const row of rows) {
    map.set(row.id, { lastError: row.last_error, toolCount: row.tool_count ?? 0 });
  }
  return map;
}

/** 按 id 读取单个服务器配置；不存在返回 null */
export async function getMcpServerById(db: sqlite3.Database, id: string): Promise<McpServerConfig | null> {
  const row = await dbGet<McpServerRow>(db, 'SELECT * FROM mcp_servers WHERE id = ?', [id]);
  return row ? rowToConfig(row) : null;
}

/** 按名称读取服务器配置；用于 JSON 导入时的同名冲突检测（§6.3） */
export async function getMcpServerByName(db: sqlite3.Database, name: string): Promise<McpServerConfig | null> {
  const row = await dbGet<McpServerRow>(db, 'SELECT * FROM mcp_servers WHERE name = ?', [name]);
  return row ? rowToConfig(row) : null;
}

/**
 * 保存服务器配置（upsert 语义）
 *
 * - 无 id：新建（生成 UUID），初始状态 disconnected / tool_count 0，
 *   后续状态由保存即测试（D6）流程经 updateMcpServerRuntime 写回
 * - 有 id：更新配置字段；status / last_error / tool_count 等运行时字段保持原值
 *
 * headers / env / enabled 的三态语义（编辑表单"敏感值不回显"配套，设计偏移 §9-#4）：
 * - undefined：更新时保持库中原值（编辑表单留空 = 不改动，防误清空 token / 误禁用服务器）
 * - 空对象 {} / null：清空该字段（encodeMapForStorage 归一为 NULL）
 * - 有内容：覆盖旧值（敏感值逐项重新加密）
 * 新建时 undefined 与 {} 均落 NULL，enabled undefined 按不启用处理。
 * url / command / args 不做"保持原值"处理：前端跨类型切换时需用空值清掉旧字段。
 *
 * 注意：调用方须保证 name 已通过 normalizeServerName 规范化（IPC 层职责）。
 * 唯一约束冲突（同名）由 SQLite 抛错，调用方捕获后转为用户提示。
 */
export async function saveMcpServer(db: sqlite3.Database, input: McpServerSaveInput): Promise<McpServerConfig> {
  const now = new Date().toISOString();
  const headersJson = encodeMapForStorage(input.headers);
  const envJson = encodeMapForStorage(input.env);
  const argsJson = input.args && input.args.length > 0 ? JSON.stringify(input.args) : null;
  const enabled = input.enabled ? 1 : 0;

  if (input.id) {
    // 动态 SET：headers/env/enabled 未提供（undefined）时跳过该列，保持库中原值
    const sets = ['name = ?', 'transport = ?', 'url = ?', 'command = ?', 'args = ?', 'updated_at = ?'];
    const params: any[] = [input.name, input.transport, input.url ?? null, input.command ?? null, argsJson, now];
    if (input.enabled !== undefined) {
      // M-06：与 headers/env 对齐的三态语义，未显式传值时不静默禁用服务器
      sets.push('enabled = ?');
      params.push(input.enabled ? 1 : 0);
    }
    if (input.headers !== undefined) {
      sets.push('headers = ?');
      params.push(headersJson);
    }
    if (input.env !== undefined) {
      sets.push('env = ?');
      params.push(envJson);
    }
    params.push(input.id);
    await dbRun(db, `UPDATE mcp_servers SET ${sets.join(', ')} WHERE id = ?`, params);
    const updated = await getMcpServerById(db, input.id);
    if (!updated) throw new Error(`更新失败：MCP 服务器不存在（id=${input.id}）`);
    return updated;
  }

  const id = randomUUID();
  await dbRun(
    db,
    `INSERT INTO mcp_servers
       (id, name, transport, url, headers, command, args, env, enabled, status, tool_count, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'disconnected', 0, ?, ?)`,
    [id, input.name, input.transport, input.url ?? null, headersJson, input.command ?? null, argsJson, envJson, enabled, now, now]
  );
  const created = await getMcpServerById(db, id);
  if (!created) throw new Error('创建失败：MCP 服务器插入后无法读回');
  return created;
}

/**
 * 删除服务器（含其工具开关行）
 *
 * 注意：SQLite 的 FOREIGN KEY ... ON DELETE CASCADE 需 PRAGMA foreign_keys=ON 才生效，
 * 本项目未全局开启，因此先手动清理 mcp_tool_overrides 再删主行。
 * M-07：两条 DELETE 放入同一事务，避免中途失败留下孤儿开关行。
 */
export async function deleteMcpServer(db: sqlite3.Database, id: string): Promise<void> {
  await dbRun(db, 'BEGIN TRANSACTION');
  try {
    await dbRun(db, 'DELETE FROM mcp_tool_overrides WHERE server_id = ?', [id]);
    await dbRun(db, 'DELETE FROM mcp_servers WHERE id = ?', [id]);
    await dbRun(db, 'COMMIT');
  } catch (err) {
    // 回滚失败只记录，不掩盖原始的删除错误
    await dbRun(db, 'ROLLBACK').catch((rollbackErr) => {
      console.error('[MCP] 删除服务器回滚失败:', rollbackErr);
    });
    throw err;
  }
}

// ========== 运行状态写回 ==========

/** 运行时字段更新入参：仅更新显式提供的字段 */
export interface McpRuntimeUpdate {
  status?: McpConnectionStatus;
  lastError?: string | null;
  toolCount?: number;
}

/**
 * 写回服务器运行状态（连接成功/失败、工具数变化时调用）
 *
 * 动态拼接 SET 子句，未提供的字段保持库中原值，
 * 避免连接中写 toolCount 之类的字段被意外清零。
 */
export async function updateMcpServerRuntime(
  db: sqlite3.Database,
  id: string,
  update: McpRuntimeUpdate
): Promise<void> {
  const sets: string[] = [];
  const params: any[] = [];

  if (update.status !== undefined) {
    sets.push('status = ?');
    params.push(update.status);
  }
  if (update.lastError !== undefined) {
    sets.push('last_error = ?');
    params.push(update.lastError);
  }
  if (update.toolCount !== undefined) {
    sets.push('tool_count = ?');
    params.push(update.toolCount);
  }
  if (sets.length === 0) return; // 无字段可更新，静默跳过

  sets.push('updated_at = ?');
  params.push(new Date().toISOString());
  params.push(id);
  await dbRun(db, `UPDATE mcp_servers SET ${sets.join(', ')} WHERE id = ?`, params);
}

// ========== mcp_tool_overrides CRUD ==========

/**
 * 读取指定服务器的全部工具级开关
 *
 * @returns Record<工具名, 是否启用>。未入库的工具视为默认启用（D3），
 *          调用方用 `overrides[tool] !== false` 判断启用状态。
 */
export async function getMcpToolOverrides(db: sqlite3.Database, serverId: string): Promise<Record<string, boolean>> {
  const rows = await dbAll<{ tool_name: string; enabled: number }>(
    db,
    'SELECT tool_name, enabled FROM mcp_tool_overrides WHERE server_id = ?',
    [serverId]
  );
  const result: Record<string, boolean> = {};
  for (const row of rows) {
    result[row.tool_name] = row.enabled === 1;
  }
  return result;
}

/** 设置单个工具的开关（INSERT OR REPLACE，工具清单刷新时也会安全复写） */
export async function setMcpToolOverride(
  db: sqlite3.Database,
  serverId: string,
  toolName: string,
  enabled: boolean
): Promise<void> {
  await dbRun(
    db,
    'INSERT OR REPLACE INTO mcp_tool_overrides (server_id, tool_name, enabled) VALUES (?, ?, ?)',
    [serverId, toolName, enabled ? 1 : 0]
  );
}

/**
 * 修剪工具开关表：删除当前工具清单中已不存在的行
 *
 * 使用场景：服务器 tools/list 变化后（§4.2 增量同步），
 * 防止禁用后消失的工具在表中残留垃圾行。
 */
export async function pruneMcpToolOverrides(
  db: sqlite3.Database,
  serverId: string,
  validToolNames: string[]
): Promise<void> {
  if (validToolNames.length === 0) {
    // 工具清单为空：该服务器所有 override 行均失效
    await dbRun(db, 'DELETE FROM mcp_tool_overrides WHERE server_id = ?', [serverId]);
    return;
  }
  const placeholders = validToolNames.map(() => '?').join(', ');
  await dbRun(
    db,
    `DELETE FROM mcp_tool_overrides WHERE server_id = ? AND tool_name NOT IN (${placeholders})`,
    [serverId, ...validToolNames]
  );
}

// ========== T1.6a 会话级挂载（conversations.mcp_mounted，设计方案 §8 T1.6） ==========

/**
 * 读取指定对话的 MCP 挂载列表（会话级注入白名单）
 *
 * @returns 规范化服务器名数组；未设置/JSON 损坏时返回空数组（默认不挂载任何 MCP 工具）
 */
export async function getConversationMountedServers(
  db: sqlite3.Database,
  conversationId: string
): Promise<string[]> {
  const row = await dbGet<{ mcp_mounted: string | null }>(
    db,
    'SELECT mcp_mounted FROM conversations WHERE id = ?',
    [conversationId]
  );
  if (!row || !row.mcp_mounted) return [];
  try {
    const parsed = JSON.parse(row.mcp_mounted);
    // 防御：仅接受字符串数组（历史脏数据/手改库兜底）
    if (Array.isArray(parsed) && parsed.every((x) => typeof x === 'string')) {
      return parsed as string[];
    }
    return [];
  } catch {
    console.warn('[MCP] 对话挂载列表 JSON 解析失败，按未挂载处理:', conversationId);
    return [];
  }
}

/**
 * 写入指定对话的 MCP 挂载列表（全量替换语义）
 *
 * - 空数组写 NULL（保持库内语义干净：NULL = 从未设置，[] 与之等效）
 * - 入参做防御性清洗，规则**直接复用** normalizeServerName（M-05）：
 *   正常流程 UI 传来的已是规范化名，此处仅兜底异常调用方；
 *   服务器被删除/改名后的残留项由 llm.ts 过滤时自然失效，此处不强制校验存在性
 */
export async function setConversationMountedServers(
  db: sqlite3.Database,
  conversationId: string,
  serverNames: string[]
): Promise<void> {
  const cleaned = Array.isArray(serverNames)
    ? [...new Set(
        serverNames.map((n) => normalizeServerName(String(n)))
      )].filter(Boolean)
    : [];
  const value = cleaned.length > 0 ? JSON.stringify(cleaned) : null;
  await dbRun(
    db,
    'UPDATE conversations SET mcp_mounted = ? WHERE id = ?',
    [value, conversationId]
  );
}
