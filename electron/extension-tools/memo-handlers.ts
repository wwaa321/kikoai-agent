import { ipcMain, BrowserWindow, Notification, app } from 'electron';
import type sqlite3 from 'sqlite3';
import { randomUUID } from 'crypto';
import path from 'path';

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

        const win = BrowserWindow.getAllWindows()[0];
        if (!win || win.isDestroyed()) return;

        for (const memo of rows) {
          if (Notification.isSupported()) {
            const iconPath = app.isPackaged
              ? path.join(process.resourcesPath, 'icon.ico')
              : path.join(__dirname, '../../build/icon.ico');
            const notification = new Notification({
              title: '备忘录提醒',
              body: `${memo.title}: ${memo.content || ''}`,
              icon: iconPath,
            });
            notification.show();
            notification.on('click', () => {
              const w = BrowserWindow.getAllWindows()[0];
              if (w && !w.isDestroyed()) {
                w.show();
                w.focus();
              }
            });
          } else {
            win.webContents.send('memo:remind', {
              id: memo.id,
              title: memo.title,
              content: memo.content,
              remind_at: memo.remind_at,
            });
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
