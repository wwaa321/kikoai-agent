/**
 * State Manager — 任务状态管理
 *
 * 管理 Task State 的 CRUD：初始化、读取、更新
 * State 是 Agent 的"记忆"，避免将所有历史 Frame 塞入上下文
 */

import type sqlite3 from 'sqlite3';
import type { FrameSummary, TaskState } from './types';
import { type DBStateRow, rowToState } from './types';

/**
 * 详细帧摘要的最大保留条数（不含压缩合并头）
 *
 * 超过此数量后，最早的详细条目会被合并为单条压缩摘要，
 * 控制注入上下文的 token 量（设计文档 §14.2 权衡 #3）
 */
const MAX_DETAILED_FRAME_SUMMARIES = 10;

/** 压缩合并头的摘要最大长度（字符），防止 100 帧任务中合并文本无限膨胀 */
const MERGED_SUMMARY_MAX_LENGTH = 600;

export class StateManager {
  constructor(private db: sqlite3.Database) {}

  /** 获取任务状态 */
  async getState(taskId: string): Promise<TaskState | null> {
    const row = await this.get<DBStateRow>(
      `SELECT * FROM task_ws_states WHERE task_id = ?`,
      [taskId],
    );
    return row ? rowToState(row) : null;
  }

  /** 初始化任务状态（创建任务时调用） */
  async initState(taskId: string): Promise<void> {
    const now = new Date().toISOString();
    await this.run(
      `INSERT OR IGNORE INTO task_ws_states (task_id, completed_items, current_phase, pending_items, context_summary, updated_at)
       VALUES (?, '[]', NULL, '[]', '', ?)`,
      [taskId, now],
    );
  }

  /** 更新任务状态（Agent 每次生成帧后调用） */
  async updateState(taskId: string, state: {
    completedItems?: string[];
    currentPhase?: string | null;
    pendingItems?: string[];
    contextSummary?: string;
  }): Promise<void> {
    const existing = await this.getState(taskId);
    if (!existing) {
      // 状态不存在时自动初始化
      await this.initState(taskId);
    }

    const merged = {
      completed_items: JSON.stringify(state.completedItems ?? existing?.completedItems ?? []),
      current_phase: state.currentPhase !== undefined ? state.currentPhase : (existing?.currentPhase ?? null),
      pending_items: JSON.stringify(state.pendingItems ?? existing?.pendingItems ?? []),
      context_summary: state.contextSummary ?? existing?.contextSummary ?? '',
      updated_at: new Date().toISOString(),
    };

    await this.run(
      `UPDATE task_ws_states SET completed_items = ?, current_phase = ?, pending_items = ?, context_summary = ?, updated_at = ?
       WHERE task_id = ?`,
      [merged.completed_items, merged.current_phase, merged.pending_items, merged.context_summary, merged.updated_at, taskId],
    );
  }

  /**
   * 追加一帧的摘要到累积列表（Agent 每次生成帧后调用）
   *
   * 职责：
   * 1. 按帧序号去重 —— rebuild 场景下同帧序号已存在时替换而非追加
   * 2. 超阈值压缩 —— 详细条目超过 MAX_DETAILED_FRAME_SUMMARIES 时，
   *    将最早的条目（含可能已存在的合并头）合并为单条，截断至 MERGED_SUMMARY_MAX_LENGTH
   *
   * 注意：本方法只写 frame_summaries 列，不触碰 context_summary 等其他字段，
   * 与 updateState（Agent 主动调用）互不干扰
   */
  async appendFrameSummary(taskId: string, entry: FrameSummary): Promise<void> {
    const existing = await this.getState(taskId);
    if (!existing) {
      // 状态不存在时先初始化，再写入（与 updateState 的容错行为一致）
      await this.initState(taskId);
    }

    let summaries = [...(existing?.frameSummaries ?? [])];

    // rebuild 场景：同帧序号已存在 → 替换
    const existingIdx = summaries.findIndex(s => s.index === entry.index);
    if (existingIdx >= 0) {
      summaries[existingIdx] = entry;
    } else {
      summaries.push(entry);
    }

    // 超阈值压缩：保留最近 MAX_DETAILED_FRAME_SUMMARIES 条详细条目，
    // 更早的（含旧合并头）合并为一条压缩头
    if (summaries.length > MAX_DETAILED_FRAME_SUMMARIES) {
      const toMerge = summaries.slice(0, summaries.length - MAX_DETAILED_FRAME_SUMMARIES);
      const mergedSummary = toMerge
        .map(s => s.summary)
        .join('；')
        .slice(0, MERGED_SUMMARY_MAX_LENGTH);
      const merged: FrameSummary = {
        index: toMerge[0].index,
        title: `第${toMerge[0].index}-${toMerge[toMerge.length - 1].index}帧合并摘要`,
        summary: mergedSummary,
      };
      summaries = [merged, ...summaries.slice(summaries.length - MAX_DETAILED_FRAME_SUMMARIES)];
    }

    await this.run(
      `UPDATE task_ws_states SET frame_summaries = ?, updated_at = ? WHERE task_id = ?`,
      [JSON.stringify(summaries), new Date().toISOString(), taskId],
    );
  }

  // ── 数据库辅助方法 ──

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
