import { ipcMain } from 'electron';
import sqlite3 from 'sqlite3';
import { randomUUID } from 'crypto';

/**
 * History 模块 — 对话历史持久化
 *
 * 表结构（由 db-init 创建）：
 * - conversations(id, title, created_at, updated_at)
 * - messages(id, conversation_id, role, content, metadata, created_at)
 *
 * IPC 通道：
 * - history-get-sessions: 分页查询会话列表（支持 keyword/startDate/endDate 过滤）
 * - history-count-sessions: 统计符合条件的会话总数（用于前端无限滚动判断是否还有更多）
 * - history-get-messages: 获取单个会话的所有消息
 * - history-create-session: 创建新会话
 * - history-save-message: 保存消息（事务更新会话时间戳）
 * - history-update-session-title: 更新会话标题
 * - history-delete-session: 删除会话（事务删除关联消息）
 * - history-clear-all: 清空全部历史
 */

/**
 * 构建会话列表查询的 WHERE 子句与参数（getSessions 与 countSessions 共享）
 *
 * 时区处理：HTML <input type="date"> 返回本地日期字符串（如 "2026-07-03"），
 *endDate 应覆盖当天全天，故拼接本地时间 23:59:59.999 后转为 ISO 字符串，
 * 避免原实现直接拼 'T23:59:59.999Z'（Z=UTC）导致的时区偏移。
 */
function buildSessionWhere(opts: { keyword?: string; startDate?: string; endDate?: string }): { whereSql: string; params: any[] } {
  const conditions: string[] = [];
  const params: any[] = [];

  if (opts.keyword) {
    conditions.push(`title LIKE ?`);
    params.push(`%${opts.keyword}%`);
  }

  if (opts.startDate) {
    // startDate 视为本地 00:00:00，转 ISO
    const start = new Date(opts.startDate + 'T00:00:00').toISOString();
    conditions.push(`updated_at >= ?`);
    params.push(start);
  }

  if (opts.endDate) {
    // endDate 视为本地 23:59:59.999，转 ISO（修复原实现时区偏移问题）
    const end = new Date(opts.endDate + 'T23:59:59.999').toISOString();
    conditions.push(`updated_at <= ?`);
    params.push(end);
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  return { whereSql, params };
}

export function initHistory(db: sqlite3.Database) {
  // 分页查询会话列表
  ipcMain.handle('history-get-sessions', async (_event, { limit = 50, offset = 0, keyword = '', startDate = '', endDate = '' }) => {
    return new Promise((resolve, reject) => {
      const { whereSql, params } = buildSessionWhere({ keyword, startDate, endDate });
      const sql = `SELECT * FROM conversations ${whereSql} ORDER BY updated_at DESC LIMIT ? OFFSET ?`;
      db.all(sql, [...params, limit, offset], (err, rows) => {
        if (err) reject(err);
        else resolve(rows);
      });
    });
  });

  // 统计符合条件的会话总数（用于前端无限滚动判断是否还有更多）
  ipcMain.handle('history-count-sessions', async (_event, { keyword = '', startDate = '', endDate = '' } = {}) => {
    return new Promise((resolve, reject) => {
      const { whereSql, params } = buildSessionWhere({ keyword, startDate, endDate });
      const sql = `SELECT COUNT(*) AS cnt FROM conversations ${whereSql}`;
      db.get(sql, params, (err, row: any) => {
        if (err) reject(err);
        else resolve(row?.cnt ?? 0);
      });
    });
  });

  // 获取单个会话的所有消息
  ipcMain.handle('history-get-messages', async (_event, { sessionId }) => {
    return new Promise((resolve, reject) => {
      db.all(
        `SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC`,
        [sessionId],
        (err, rows) => {
          if (err) reject(err);
          else resolve(rows);
        }
      );
    });
  });

  // 创建新会话
  ipcMain.handle('history-create-session', async (_event, { title }) => {
    return new Promise((resolve, reject) => {
      const id = randomUUID();
      const now = new Date().toISOString();
      const finalTitle = title || 'New Chat';

      db.run(
        `INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)`,
        [id, finalTitle, now, now],
        function (err) {
          if (err) reject(err);
          else resolve({ id, title: finalTitle, created_at: now, updated_at: now });
        }
      );
    });
  });

  // 保存消息（事务：插入消息 + 更新会话时间戳）
  ipcMain.handle('history-save-message', async (_event, { sessionId, role, content, metadata }) => {
    return new Promise((resolve, reject) => {
      const id = randomUUID();
      const now = new Date().toISOString();
      const metaStr = metadata ? JSON.stringify(metadata) : null;

      // 事务：插入消息 + 更新会话时间戳
      // 修复：原实现 ROLLBACK 后未 return，后续语句仍执行导致事务状态混乱
      db.serialize(() => {
        db.run('BEGIN TRANSACTION');

        db.run(
          `INSERT INTO messages (id, conversation_id, role, content, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
          [id, sessionId, role, content, metaStr, now],
          (err) => {
            if (err) {
              db.run('ROLLBACK');
              reject(err);
              return; // 阻断后续语句
            }
          }
        );

        db.run(
          `UPDATE conversations SET updated_at = ? WHERE id = ?`,
          [now, sessionId],
          (err) => {
            if (err) {
              db.run('ROLLBACK');
              reject(err);
              return; // 阻断后续语句
            }
          }
        );

        db.run('COMMIT', (err) => {
          if (err) reject(err);
          else resolve({ id, created_at: now });
        });
      });
    });
  });

  // 更新会话标题
  ipcMain.handle('history-update-session-title', async (_event, { sessionId, title }) => {
    return new Promise((resolve, reject) => {
      db.run(
        `UPDATE conversations SET title = ? WHERE id = ?`,
        [title, sessionId],
        function (err) {
          if (err) reject(err);
          else resolve({ success: true });
        }
      );
    });
  });

  // 删除会话（事务：删除关联消息 + 删除会话）
  ipcMain.handle('history-delete-session', async (_event, { sessionId }) => {
    return new Promise((resolve, reject) => {
      db.serialize(() => {
        db.run('BEGIN TRANSACTION');

        db.run(`DELETE FROM messages WHERE conversation_id = ?`, [sessionId], (err) => {
          if (err) {
            db.run('ROLLBACK');
            reject(err);
            return;
          }
        });

        db.run(`DELETE FROM conversations WHERE id = ?`, [sessionId], (err) => {
          if (err) {
            db.run('ROLLBACK');
            reject(err);
            return;
          }
        });

        db.run('COMMIT', (err) => {
          if (err) reject(err);
          else resolve({ success: true });
        });
      });
    });
  });

  // 清空全部历史
  ipcMain.handle('history-clear-all', async () => {
    return new Promise((resolve, reject) => {
      db.serialize(() => {
        db.run('BEGIN TRANSACTION');

        db.run(`DELETE FROM messages`, (err) => {
          if (err) {
            db.run('ROLLBACK');
            reject(err);
            return;
          }
        });

        db.run(`DELETE FROM conversations`, (err) => {
          if (err) {
            db.run('ROLLBACK');
            reject(err);
            return;
          }
        });

        db.run('COMMIT', (err) => {
          if (err) reject(err);
          else resolve({ success: true });
        });
      });
    });
  });

  // 注：原 history-search 已移除（无分页且前端未调用，getSessions 已支持 keyword 过滤）
}
