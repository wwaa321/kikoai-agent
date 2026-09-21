/**
 * Frame Manager — 帧 CRUD
 *
 * 管理帧的创建、查询、更新（重新生成）
 */

import type sqlite3 from 'sqlite3';
import type { Frame, WidgetPlacement, CardAction, TriggerType } from './types';
import { type DBFrameRow, rowToFrame } from './types';
import { validateFrame } from './frame-validator';

/** 单任务帧数上限（设计文档 10.1 节） */
export const MAX_FRAMES_PER_TASK = 100;

/** 生成 UUID */
function genId(): string {
  return `frm_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export class FrameManager {
  constructor(private db: sqlite3.Database) {}

  /** 创建新帧 */
  async createFrame(params: {
    taskId: string;
    title: string;
    subtitle?: string | null;
    icon?: string | null;
    widgets: WidgetPlacement[];
    actions: CardAction[];
    triggerMessage: string;
    triggerType: TriggerType;
    agentNote?: string | null;
  }): Promise<Frame> {
    // 校验帧布局
    const validation = validateFrame(params);
    if (!validation.valid) {
      throw new Error(`帧校验失败: ${validation.error}`);
    }

    // 校验帧数上限（设计文档 10.1 节：单任务帧数 ≤ 100）
    // 在创建前统计当前帧数，达到上限时拒绝创建，避免 Agent 无限生成
    const currentCount = await this.countFrames(params.taskId);
    if (currentCount >= MAX_FRAMES_PER_TASK) {
      throw new Error(
        `帧数已达上限（${MAX_FRAMES_PER_TASK}），无法继续创建新帧。请标记任务完成或归档后新建任务。`,
      );
    }

    const id = genId();
    const now = new Date().toISOString();

    // 获取下一个帧序号
    const index = await this.getNextIndex(params.taskId);

    await this.run(
      `INSERT INTO task_ws_frames (id, task_id, "index", title, subtitle, icon, widgets, actions, trigger_message, trigger_type, agent_note, is_rebuilt, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      [
        id,
        params.taskId,
        index,
        params.title,
        params.subtitle ?? null,
        params.icon ?? null,
        JSON.stringify(params.widgets),
        JSON.stringify(params.actions),
        params.triggerMessage,
        params.triggerType,
        params.agentNote ?? null,
        now,
      ],
    );

    return {
      id,
      taskId: params.taskId,
      index,
      title: params.title,
      subtitle: params.subtitle ?? null,
      icon: params.icon ?? null,
      widgets: params.widgets,
      actions: params.actions,
      triggerMessage: params.triggerMessage,
      triggerType: params.triggerType,
      agentNote: params.agentNote ?? null,
      isRebuilt: false,
      createdAt: now,
    };
  }

  /** 重新生成当前帧（覆盖同一条记录） */
  async rebuildFrame(frameId: string, params: {
    title: string;
    subtitle?: string | null;
    icon?: string | null;
    widgets: WidgetPlacement[];
    actions: CardAction[];
    agentNote?: string | null;
  }): Promise<void> {
    const validation = validateFrame(params);
    if (!validation.valid) {
      throw new Error(`帧校验失败: ${validation.error}`);
    }

    await this.run(
      `UPDATE task_ws_frames SET title = ?, subtitle = ?, icon = ?, widgets = ?, actions = ?, agent_note = ?, is_rebuilt = 1, created_at = ?
       WHERE id = ?`,
      [
        params.title,
        params.subtitle ?? null,
        params.icon ?? null,
        JSON.stringify(params.widgets),
        JSON.stringify(params.actions),
        params.agentNote ?? null,
        new Date().toISOString(),
        frameId,
      ],
    );
  }

  /** 获取单个帧 */
  async getFrame(frameId: string): Promise<Frame | null> {
    const row = await this.get<DBFrameRow>(
      `SELECT * FROM task_ws_frames WHERE id = ?`,
      [frameId],
    );
    return row ? rowToFrame(row) : null;
  }

  /** 获取任务的当前帧（最新帧） */
  async getLatestFrame(taskId: string): Promise<Frame | null> {
    const row = await this.get<DBFrameRow>(
      `SELECT * FROM task_ws_frames WHERE task_id = ? ORDER BY "index" DESC LIMIT 1`,
      [taskId],
    );
    return row ? rowToFrame(row) : null;
  }

  /** 列出任务的所有帧（按序号正序） */
  async listFrames(taskId: string): Promise<Frame[]> {
    const rows = await this.all<DBFrameRow>(
      `SELECT * FROM task_ws_frames WHERE task_id = ? ORDER BY "index" ASC`,
      [taskId],
    );
    return rows.map(rowToFrame);
  }

  /** 获取帧列表总数 */
  async countFrames(taskId: string): Promise<number> {
    const row = await this.get<{ count: number }>(
      `SELECT COUNT(*) as count FROM task_ws_frames WHERE task_id = ?`,
      [taskId],
    );
    return row?.count ?? 0;
  }

  /** 获取下一个帧序号 */
  private async getNextIndex(taskId: string): Promise<number> {
    const row = await this.get<{ max_index: number | null }>(
      `SELECT MAX("index") as max_index FROM task_ws_frames WHERE task_id = ?`,
      [taskId],
    );
    return (row?.max_index ?? 0) + 1;
  }

  // ── 数据库辅助方法 ──

  private all<T>(sql: string, params: any[] = []): Promise<T[]> {
    return new Promise((resolve, reject) => {
      this.db.all(sql, params, (err, rows) => {
        if (err) reject(err);
        else resolve(rows as T[]);
      });
    });
  }

  private get<T>(sql: string, params: any[] = []): Promise<T | null> {
    return new Promise((resolve, reject) => {
      this.db.get(sql, params, (err, row) => {
        if (err) reject(err);
        else resolve(row as T | null);
      });
    });
  }

  private run(sql: string, params: any[] = []): Promise<void> {
    return new Promise((resolve, reject) => {
      this.db.run(sql, params, (err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  }
}
