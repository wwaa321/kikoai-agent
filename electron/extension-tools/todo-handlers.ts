import { ipcMain } from 'electron';
import type sqlite3 from 'sqlite3';
import { randomUUID } from 'crypto';

export function registerTodoHandlers(db: sqlite3.Database) {
  ipcMain.handle('todo-add', async (_event, args: { content: string; priority?: number; dueDate?: string }) => {
    const id = randomUUID();
    const now = new Date().toISOString();
    return new Promise<void>((resolve, reject) => {
      db.run(
        `INSERT INTO todos (id, content, is_completed, priority, due_date, category, created_at, updated_at) VALUES (?, ?, 0, ?, ?, NULL, ?, ?)`,
        [id, args.content, args.priority || 0, args.dueDate || null, now, now],
        (err) => {
          if (err) reject(err);
          else resolve();
        }
      );
    });
  });

  ipcMain.handle('todo-complete', async (_event, args: { id: string }) => {
    const now = new Date().toISOString();
    return new Promise<void>((resolve, reject) => {
      db.run(
        `UPDATE todos SET is_completed = 1, updated_at = ? WHERE id = ?`,
        [now, args.id],
        (err) => {
          if (err) reject(err);
          else resolve();
        }
      );
    });
  });

  ipcMain.handle('todo-list', async (_event, args?: { category?: string }) => {
    const query = args?.category
      ? `SELECT * FROM todos WHERE category = ? ORDER BY priority DESC, created_at DESC`
      : `SELECT * FROM todos ORDER BY is_completed ASC, priority DESC, created_at DESC`;
    const params = args?.category ? [args.category] : [];
    return new Promise<any[]>((resolve, reject) => {
      db.all(query, params, (err, rows) => {
        if (err) reject(err);
        else resolve(rows || []);
      });
    });
  });

  ipcMain.handle('todo-delete', async (_event, args: { id: string }) => {
    return new Promise<void>((resolve, reject) => {
      db.run(`DELETE FROM todos WHERE id = ?`, [args.id], (err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  });

  ipcMain.handle('todo-update', async (_event, args: { id: string; [key: string]: any }) => {
    const allowedFields = ['content', 'priority', 'due_date', 'category', 'is_completed'];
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
        `UPDATE todos SET ${updates.join(', ')} WHERE id = ?`,
        values,
        (err) => {
          if (err) reject(err);
          else resolve();
        }
      );
    });
  });
}
