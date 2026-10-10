/**
 * Agent 交接服务（Handoff Service）
 *
 * 职责：承接 Agent（心跳等自主执行路径）推送给用户的交接事项，
 * 形成「产生 → 收件箱 → 注入对话 → 回写销账」的完整闭环：
 *
 * 1. 产生端：Agent 调用 handoff_to_user 工具 → 落库 agent_handoffs（pending）
 * 2. 接收端：ChatWindow 收件箱展示 → 用户点击「接续处理」→ 内容注入对话上下文
 * 3. 回写端：对话产出后标记 resolved（附处理摘要）；心跳下次执行读取交接状态，防止重复推送
 *
 * 设计原则：
 * - 遵循工具箱扩展自治模式：自建表、自注册 IPC，低侵入主流程
 * - 与 send_notification 语义分离：通知是「广播即忘」，交接是「等用户接续」
 * - 执行上下文（心跳规则等）通过 setExecutionContext 进程内传递，串行执行无并发问题
 */

import { ipcMain, BrowserWindow, Notification, app } from 'electron';
import type sqlite3 from 'sqlite3';
import { randomUUID } from 'crypto';
import path from 'path';
import type { AgentTool } from '../agent-tools';

// ========== 类型定义 ==========

/** 交接事项类型：notify=单向通知（不期待回复） ask=需要用户决策/回答 */
export type HandoffType = 'notify' | 'ask';

/** 交接事项状态机：pending → injected/dismissed → resolved */
export type HandoffStatus = 'pending' | 'injected' | 'resolved' | 'dismissed';

/** 交接来源 */
export type HandoffSource = 'heartbeat' | 'conversation' | 'task_ws';

/** 交接事项记录 */
export interface HandoffItem {
  id: string;
  source: HandoffSource;
  ruleId: string | null;
  ruleName: string | null;
  type: HandoffType;
  title: string;
  content: string;
  suggestedActions: string[];
  status: HandoffStatus;
  conversationId: string | null;
  resolutionSummary: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Agent 执行上下文（心跳等自主路径执行期间设置，供工具落库时标注来源） */
interface ExecContext {
  source: HandoffSource;
  ruleId?: string;
  ruleName?: string;
}

// ========== DB 辅助函数（同 heartbeat-service 模式） ==========

function dbRun(db: sqlite3.Database, sql: string, params: any[] = []): Promise<void> {
  return new Promise((resolve, reject) => {
    db.run(sql, params, (err: any) => (err ? reject(err) : resolve()));
  });
}

function dbAll<T>(db: sqlite3.Database, sql: string, params: any[] = []): Promise<T[]> {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err: any, rows: any[]) => (err ? reject(err) : resolve(rows || [])));
  });
}

function dbGet<T>(db: sqlite3.Database, sql: string, params: any[] = []): Promise<T | null> {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err: any, row: any) => (err ? reject(err) : resolve(row || null)));
  });
}

/** 数据库引用（IPC handlers 注册时注入） */
const dbRef: { db: sqlite3.Database | null } = { db: null };

/** 当前 Agent 执行上下文（心跳执行期间由 heartbeat-service 设置） */
let currentContext: ExecContext | null = null;

/**
 * 设置当前执行上下文（心跳执行开始时调用）
 * 例：setExecutionContext({ source: 'heartbeat', ruleId, ruleName })
 */
export function setExecutionContext(ctx: ExecContext | null): void {
  currentContext = ctx;
}

// ========== 工具实现 ==========

/** 向渲染进程广播新交接事项（收件箱徽标实时更新） */
function broadcastNewHandoff(item: HandoffItem): void {
  try {
    const win = BrowserWindow.getAllWindows()[0];
    if (win && !win.isDestroyed()) {
      win.webContents.send('handoff:new', item);
    }
  } catch (e) {
    console.error('[Handoff] Broadcast failed:', e);
  }
}

/** 发送系统通知（用户不在收件箱前也能感知，复用心跳通知模式） */
function sendSystemNotification(item: HandoffItem): void {
  try {
    if (Notification.isSupported()) {
      const iconPath = app.isPackaged
        ? path.join(process.resourcesPath, 'icon.ico')
        : path.join(__dirname, '../../build/icon.ico');
      const typeLabel = item.type === 'ask' ? '【需确认】' : '【通知】';
      const notification = new Notification({
        title: `${typeLabel}${item.title}`,
        body: item.content.substring(0, 200),
        icon: iconPath,
      });
      notification.show();
      // 点击通知聚焦应用窗口（用户随后可在收件箱接续处理）
      notification.on('click', () => {
        const w = BrowserWindow.getAllWindows()[0];
        if (w && !w.isDestroyed()) {
          w.show();
          w.focus();
        }
      });
    }
  } catch (e) {
    console.error('[Handoff] Notification failed:', e);
  }
}

/** 落库一条交接事项（工具执行与 IPC 共用） */
async function insertHandoff(
  db: sqlite3.Database,
  data: {
    source: HandoffSource;
    ruleId: string | null;
    ruleName: string | null;
    type: HandoffType;
    title: string;
    content: string;
    suggestedActions: string[];
  }
): Promise<HandoffItem> {
  const now = new Date().toISOString();
  const item: HandoffItem = {
    id: randomUUID(),
    source: data.source,
    ruleId: data.ruleId,
    ruleName: data.ruleName,
    type: data.type,
    title: data.title,
    content: data.content,
    suggestedActions: data.suggestedActions,
    status: 'pending',
    conversationId: null,
    resolutionSummary: null,
    createdAt: now,
    updatedAt: now,
  };

  await dbRun(db,
    `INSERT INTO agent_handoffs (id, source, rule_id, rule_name, type, title, content, suggested_actions, status, conversation_id, resolution_summary, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)`,
    [item.id, item.source, item.ruleId, item.ruleName, item.type, item.title,
     item.content, JSON.stringify(item.suggestedActions), item.status, item.createdAt, item.updatedAt]
  );

  return item;
}

/** 行记录转 HandoffItem（suggested_actions JSON 解析） */
function rowToItem(row: any): HandoffItem {
  let actions: string[] = [];
  try {
    const parsed = JSON.parse(row.suggested_actions || '[]');
    if (Array.isArray(parsed)) actions = parsed;
  } catch { /* 损坏的 JSON 降级为空数组 */ }
  return {
    id: row.id,
    source: row.source,
    ruleId: row.rule_id,
    ruleName: row.rule_name,
    type: row.type,
    title: row.title,
    content: row.content,
    suggestedActions: actions,
    status: row.status,
    conversationId: row.conversation_id,
    resolutionSummary: row.resolution_summary,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * handoff_to_user 工具：Agent 向用户发起交接
 *
 * 与 send_notification 的区别：本工具产生的事项进入用户收件箱，
 * 用户可在对话窗口一键接续处理，形成任务闭环；通知工具仅广播即忘。
 */
export const handoffAgentTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'handoff_to_user',
      description:
        '向用户发起交接：当你发现需要用户知晓、确认或决策的事项时调用（尤其是自主任务执行中）。' +
        '事项会进入用户收件箱，用户可在对话窗口中接续处理。' +
        '单向告知不需要回复时用 type=notify；需要用户决策、回答或授权时用 type=ask。' +
        '调用后请勿在当前任务中重复推送相同事项。',
      parameters: {
        type: 'object',
        properties: {
          type: {
            type: 'string',
            enum: ['notify', 'ask'],
            description: '交接类型：notify（单向告知）或 ask（需要用户决策/回答）',
          },
          title: {
            type: 'string',
            description: '事项标题，简短概括（如「发现 3 封重要邮件待处理」）',
          },
          content: {
            type: 'string',
            description: '事项详细说明：背景、发现的内容、为什么需要用户关注，以及你已执行的操作',
          },
          suggested_actions: {
            type: 'array',
            items: { type: 'string' },
            description: '可选：建议用户采取的操作列表（如 ["回复邮件", "标记已读"]）',
          },
        },
        required: ['type', 'title', 'content'],
      },
    },
  },
  execute: async (args: any, db: sqlite3.Database) => {
    try {
      // 参数校验（系统边界校验，LLM 输出不可信）
      const type: HandoffType = args.type === 'ask' ? 'ask' : 'notify';
      const title = typeof args.title === 'string' ? args.title.trim() : '';
      const content = typeof args.content === 'string' ? args.content.trim() : '';
      if (!title || !content) {
        return '交接失败：title 和 content 不能为空';
      }
      const suggestedActions = Array.isArray(args.suggested_actions)
        ? args.suggested_actions.filter((a: any) => typeof a === 'string').slice(0, 5)
        : [];

      // 从执行上下文读取来源（心跳执行期间已设置）；无上下文时视为对话中直接调用
      const ctx = currentContext;
      const item = await insertHandoff(db, {
        source: ctx?.source || 'conversation',
        ruleId: ctx?.ruleId ?? null,
        ruleName: ctx?.ruleName ?? null,
        type,
        title,
        content,
        suggestedActions,
      });

      // 实时推送收件箱 + 系统通知（通知 ask 类型必须让用户感知）
      broadcastNewHandoff(item);
      if (type === 'ask') {
        sendSystemNotification(item);
      }

      return `交接事项已送达用户收件箱（id: ${item.id.substring(0, 8)}，状态: pending）。用户将在对话窗口中看到此事项并接续处理，后续执行中请勿重复推送相同内容。`;
    } catch (err: any) {
      return `交接失败: ${err.message}`;
    }
  },
};

// ========== 心跳侧上下文注入（防重复推送的核心） ==========

/** 已处理状态集合（心跳侧视为「用户已接手」，不再推送） */
const CLOSED_STATUSES = "'injected', 'resolved', 'dismissed'";

/**
 * 构建心跳侧交接状态注入文本
 *
 * 内容分两部分：
 * - pending：等待用户处理的事项 → 提醒 Agent 事项已在收件箱，未变化勿重复推送
 * - 最近已处理：用户已接续/已忽略 → 明确告知 Agent 这些事项已闭环，禁止再推
 *
 * 只读本规则产生的条目（ruleId 过滤），避免跨规则干扰。
 */
export async function buildHeartbeatHandoffContext(
  db: sqlite3.Database,
  ruleId: string
): Promise<string> {
  try {
    // 未决事项（上限 5 条，注入文本可控）
    const pending = await dbAll<any>(db,
      `SELECT * FROM agent_handoffs WHERE rule_id = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 5`,
      [ruleId]
    );
    // 最近 7 天已处理事项（上限 5 条）
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
    const closed = await dbAll<any>(db,
      `SELECT * FROM agent_handoffs WHERE rule_id = ? AND status IN (${CLOSED_STATUSES}) AND updated_at > ? ORDER BY updated_at DESC LIMIT 5`,
      [ruleId, sevenDaysAgo]
    );

    if (pending.length === 0 && closed.length === 0) return '';

    let block = '\n\n【用户交接状态】';
    const typeLabel = (t: string) => (t === 'ask' ? '需确认' : '通知');

    if (pending.length > 0) {
      block += '\n以下事项已推送至用户收件箱等待处理，若内容无变化请勿重复推送：';
      pending.forEach((row, i) => {
        block += `\n${i + 1}. [${typeLabel(row.type)}] ${row.title}`;
      });
    }
    if (closed.length > 0) {
      block += '\n以下事项用户已接续处理或已忽略，禁止再次推送：';
      closed.forEach((row, i) => {
        const summary = row.resolution_summary ? ` → 处理结果: ${String(row.resolution_summary).substring(0, 120)}` : '';
        block += `\n${i + 1}. [${typeLabel(row.type)}] ${row.title}${summary}`;
      });
    }
    return block;
  } catch (err) {
    // 交接上下文注入失败不应阻断心跳执行，静默降级
    console.error('[Handoff] Failed to build heartbeat context:', err);
    return '';
  }
}

// ========== IPC 注册 ==========

/** 注册交接服务：建表 + IPC handlers */
export function registerHandoffHandlers(db: sqlite3.Database): void {
  dbRef.db = db;

  // 初始化数据库表（扩展自治：本服务管理自己的表）
  db.exec(`
    -- Agent 交接事项表
    CREATE TABLE IF NOT EXISTS agent_handoffs (
      id TEXT PRIMARY KEY,
      source TEXT NOT NULL DEFAULT 'conversation',
      rule_id TEXT,
      rule_name TEXT,
      type TEXT NOT NULL DEFAULT 'notify',
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      suggested_actions TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'pending',
      conversation_id TEXT,
      resolution_summary TEXT,
      created_at TEXT,
      updated_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_agent_handoffs_status ON agent_handoffs(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_agent_handoffs_rule ON agent_handoffs(rule_id, status);
  `);

  /** 列出交接事项（默认 pending 优先，支持状态过滤） */
  ipcMain.handle('handoff:list', async (_event, args: { status?: HandoffStatus; limit?: number } = {}) => {
    const limit = Math.min(args.limit || 20, 50);
    const rows = args.status
      ? await dbAll<any>(db, 'SELECT * FROM agent_handoffs WHERE status = ? ORDER BY created_at DESC LIMIT ?', [args.status, limit])
      : await dbAll<any>(db, `SELECT * FROM agent_handoffs WHERE status = 'pending' ORDER BY created_at DESC LIMIT ?`, [limit]);
    return { success: true, items: rows.map(rowToItem) };
  });

  /** 获取待处理数量（收件箱徽标） */
  ipcMain.handle('handoff:pending-count', async () => {
    const row = await dbGet<{ count: number }>(db,
      "SELECT COUNT(*) as count FROM agent_handoffs WHERE status = 'pending'"
    );
    return { success: true, count: row?.count || 0 };
  });

  /**
   * 获取交接条目详情 + 关联心跳日志背景
   * 注入对话时调用：拼接完整上下文（条目内容 + 同规则最近一次成功心跳日志）
   */
  ipcMain.handle('handoff:get-context', async (_event, args: { id: string }) => {
    const row = await dbGet<any>(db, 'SELECT * FROM agent_handoffs WHERE id = ?', [args.id]);
    if (!row) return { success: false, error: '交接事项不存在' };
    const item = rowToItem(row);

    // 关联背景：同规则最近一条成功心跳日志（补充证据链，Phase 2 再扩展完整轨迹）
    let heartbeatThinking: string | null = null;
    if (item.ruleId) {
      const logRow = await dbGet<any>(db,
        "SELECT thinking FROM heartbeat_logs WHERE rule_id = ? AND status = 'success' AND archived = 0 ORDER BY created_at DESC LIMIT 1",
        [item.ruleId]
      );
      heartbeatThinking = logRow?.thinking || null;
    }
    return { success: true, item, heartbeatThinking };
  });

  /** 标记为已注入对话（用户点击「接续处理」时调用，记录会话归属） */
  ipcMain.handle('handoff:mark-injected', async (_event, args: { id: string; conversationId: string }) => {
    const now = new Date().toISOString();
    const changes = await new Promise<number>((resolve, reject) => {
      db.run(
        "UPDATE agent_handoffs SET status = 'injected', conversation_id = ?, updated_at = ? WHERE id = ? AND status = 'pending'",
        [args.conversationId, now, args.id],
        function (err: any) { err ? reject(err) : resolve(this.changes); }
      );
    });
    return { success: changes > 0, error: changes > 0 ? undefined : '事项不存在或状态已变更' };
  });

  /** 标记为已忽略 */
  ipcMain.handle('handoff:mark-dismissed', async (_event, args: { id: string }) => {
    const now = new Date().toISOString();
    const changes = await new Promise<number>((resolve, reject) => {
      db.run(
        "UPDATE agent_handoffs SET status = 'dismissed', updated_at = ? WHERE id = ? AND status = 'pending'",
        [now, args.id],
        function (err: any) { err ? reject(err) : resolve(this.changes); }
      );
    });
    return { success: changes > 0, error: changes > 0 ? undefined : '事项不存在或状态已变更' };
  });

  /**
   * 销账回写：对话处理完成后标记 resolved，附处理摘要
   * 摘要将注入心跳上下文，让心跳 Agent 知晓用户的最终决策
   */
  ipcMain.handle('handoff:resolve', async (_event, args: { id: string; summary?: string }) => {
    const now = new Date().toISOString();
    const summary = typeof args.summary === 'string' ? args.summary.substring(0, 500) : null;
    const changes = await new Promise<number>((resolve, reject) => {
      db.run(
        "UPDATE agent_handoffs SET status = 'resolved', resolution_summary = ?, updated_at = ? WHERE id = ? AND status IN ('pending', 'injected')",
        [summary, now, args.id],
        function (err: any) { err ? reject(err) : resolve(this.changes); }
      );
    });
    return { success: changes > 0, error: changes > 0 ? undefined : '事项不存在或状态已变更' };
  });
}
