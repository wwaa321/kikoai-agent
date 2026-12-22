import { ipcMain, BrowserWindow, Notification, app } from 'electron';
// P2：提醒类事件改为广播，mini 常驻窗口也要能收到
import { broadcastToAllWindows } from '../agent-status-bus';
import type sqlite3 from 'sqlite3';
import { randomUUID } from 'crypto';
import path from 'path';
import { focusOrCreateMainWindow } from '../window-activation';

let reminderInterval: ReturnType<typeof setInterval> | null = null;

export function registerMemoHandlers(db: sqlite3.Database) {
  ipcMain.handle('memo-create', async (_event, args: { title: string; content: string; remindAt?: string }) => {
    const id = randomUUID();
    const now = new Date().toISOString();
    return new Promise<void>((resolve, reject) => {
      db.run(
        `INSERT INTO memos (id, title, content, remind_at, remind_notified, is_done, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 0, ?, ?)`,
        [id, args.title, args.content, args.remindAt || null, now, now],
        (err) => {
          if (err) reject(err);
          else resolve();
        }
      );
    });
  });

  ipcMain.handle('memo-delete', async (_event, args: { id: string }) => {
    return new Promise<void>((resolve, reject) => {
      db.run(`DELETE FROM memos WHERE id = ?`, [args.id], (err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  });

  ipcMain.handle('memo-list', async () => {
    return new Promise<any[]>((resolve, reject) => {
      db.all(`SELECT * FROM memos ORDER BY created_at DESC`, [], (err, rows) => {
        if (err) reject(err);
        else resolve(rows || []);
      });
    });
  });

  ipcMain.handle('memo-update', async (_event, args: { id: string; [key: string]: any }) => {
    const allowedFields = ['title', 'content', 'remind_at', 'remind_notified', 'is_done'];
    const updates: string[] = [];
    const values: any[] = [];

    for (const [key, value] of Object.entries(args)) {
      if (key === 'id') continue;
      if (allowedFields.includes(key)) {
        updates.push(`${key} = ?`);
        values.push(value);
      }
    }

    if (updates.length === 0) return;

    updates.push('updated_at = ?');
    values.push(new Date().toISOString());
    values.push(args.id);

    return new Promise<void>((resolve, reject) => {
      db.run(
        `UPDATE memos SET ${updates.join(', ')} WHERE id = ?`,
        values,
        (err) => {
          if (err) reject(err);
          else resolve();
        }
      );
    });
  });

  startReminderChecker(db);
}

function startReminderChecker(db: sqlite3.Database) {
  if (reminderInterval) {
    clearInterval(reminderInterval);
  }

  const CHECK_INTERVAL = 30_000;

  const check = () => {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const localNow = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
    db.all(
      `SELECT id, title, content, remind_at FROM memos WHERE remind_at IS NOT NULL AND remind_at <= ? AND remind_notified = 0 AND is_done = 0`,
      [localNow],
      (err, rows: any[]) => {
        if (err) {
          console.error('[MemoReminder] Check failed:', err);
          return;
        }
        if (!rows || rows.length === 0) return;

        for (const memo of rows) {
          // 是否已成功触达用户：只有真正投递出去才标记已提醒，
          // 否则（如 macOS 关窗且系统通知被系统设置关闭）留到下一轮重试，避免静默丢提醒
          let delivered = false;

          if (Notification.isSupported()) {
            try {
              const iconPath = app.isPackaged
                ? path.join(process.resourcesPath, 'icon.ico')
                : path.join(__dirname, '../../build/icon.ico');
              const notification = new Notification({
                title: '备忘录提醒',
                body: `${memo.title}: ${memo.content || ''}`,
                icon: iconPath,
              });
              // 点击通知唤起主窗口：macOS 关窗不退出时窗口可能不存在，由唤醒器重建（P1-05）
              notification.on('click', () => focusOrCreateMainWindow());
              notification.show();
              delivered = true;
            } catch (notifyErr: any) {
              // 通知被系统拒绝或参数异常时不阻断应用内兜底通道
              console.error('[MemoReminder] Notification failed:', notifyErr?.message || notifyErr);
            }
          }

          // 系统通知不可用或展示失败：退回应用内提醒（仅在窗口存在时可行）
          if (!delivered) {
            // 广播给所有窗口：mini 常驻时也要能弹出应用内提醒
            broadcastToAllWindows('memo:remind', {
              id: memo.id,
              title: memo.title,
              content: memo.content,
              remind_at: memo.remind_at,
            });
            delivered = true;
          }

          // 两条通道都不可用：本轮不标记 is_notified，下一轮（30s 后）重试
          if (!delivered) {
            console.warn(`[MemoReminder] 备忘录「${memo.title}」暂无可用提醒通道，稍后重试`);
            continue;
          }

          db.run(
            `UPDATE memos SET remind_notified = 1, updated_at = ? WHERE id = ?`,
            [new Date().toISOString(), memo.id],
            (updateErr) => {
              if (updateErr) {
                console.error('[MemoReminder] Failed to mark notified:', updateErr);
              }
            }
          );
        }
      }
    );
  };

  check();
  reminderInterval = setInterval(check, CHECK_INTERVAL);
}

export function stopReminderChecker() {
  if (reminderInterval) {
    clearInterval(reminderInterval);
    reminderInterval = null;
  }
}
