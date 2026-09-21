/**
 * Task Manager — 任务 CRUD
 *
 * 管理任务的生命周期：创建、查询、更新状态、归档、删除
 */

import type sqlite3 from 'sqlite3';
import type { Task, TaskStatus } from './types';
import { type DBTaskRow, rowToTask } from './types';
import { StateManager } from './state-manager';

/** 生成 UUID */
function genId(): string {
  return `tw_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export class TaskManager {
  constructor(
    private db: sqlite3.Database,
    private stateManager: StateManager,
  ) {}

  /** 创建任务 */
  async createTask(title: string, description: string): Promise<Task> {
    const id = genId();
    const now = new Date().toISOString();

    await this.run(
      `INSERT INTO task_ws_tasks (id, title, description, status, current_frame_id, frame_count, created_at, updated_at)
       VALUES (?, ?, ?, 'active', NULL, 0, ?, ?)`,
      [id, title, description, now, now],
    );

    // 初始化任务状态
    await this.stateManager.initState(id);

    return {
      id,
      title,
      description,
      status: 'active',
      currentFrameId: null,
      frameCount: 0,
      createdAt: now,
      updatedAt: now,
    };
  }

  /** 获取单个任务 */
  async getTask(taskId: string): Promise<Task | null> {
    const row = await this.get<DBTaskRow>(
      `SELECT * FROM task_ws_tasks WHERE id = ?`,
      [taskId],
    );
    return row ? rowToTask(row) : null;
  }

  /** 列出所有任务（按更新时间倒序） */
  async listTasks(status?: TaskStatus): Promise<Task[]> {
    const sql = status
      ? `SELECT * FROM task_ws_tasks WHERE status = ? ORDER BY updated_at DESC`
      : `SELECT * FROM task_ws_tasks ORDER BY updated_at DESC`;
    const params = status ? [status] : [];
    const rows = await this.all<DBTaskRow>(sql, params);
    return rows.map(rowToTask);
  }

  /** 更新任务状态 */
  async updateStatus(taskId: string, status: TaskStatus): Promise<void> {
    await this.run(
      `UPDATE task_ws_tasks SET status = ?, updated_at = ? WHERE id = ?`,
      [status, new Date().toISOString(), taskId],
    );
  }

  /** 更新当前帧 ID */
  async updateCurrentFrame(taskId: string, frameId: string, frameCount: number): Promise<void> {
    await this.run(
      `UPDATE task_ws_tasks SET current_frame_id = ?, frame_count = ?, updated_at = ? WHERE id = ?`,
      [frameId, frameCount, new Date().toISOString(), taskId],
    );
  }

  /** 删除任务（级联删除状态和帧） */
  async deleteTask(taskId: string): Promise<void> {
    await this.run(`DELETE FROM task_ws_frames WHERE task_id = ?`, [taskId]);
    await this.run(`DELETE FROM task_ws_states WHERE task_id = ?`, [taskId]);
    await this.run(`DELETE FROM task_ws_tasks WHERE id = ?`, [taskId]);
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
