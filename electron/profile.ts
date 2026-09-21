import { ipcMain } from 'electron';
import sqlite3 from 'sqlite3';

// 人格方案数据接口
interface PersonalityProfile {
  id: string;
  name: string;
  description: string;
  avatar: string;
  system_prompt: string;
  temperature: number;
  max_tokens: number;
  is_builtin: number;
  is_active: number;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export class ProfileService {
  private db: sqlite3.Database;

  constructor(db: sqlite3.Database) {
    this.db = db;
    this.setupHandlers();
  }

  private setupHandlers() {
    // 获取所有人格方案列表
    ipcMain.handle('profile-list', async () => {
      return new Promise((resolve, reject) => {
        this.db.all(
          'SELECT * FROM personality_profiles ORDER BY sort_order ASC, created_at ASC',
          (err, rows) => {
            if (err) reject(err);
            else resolve(rows);
          }
        );
      });
    });

    // 获取单个方案详情
    ipcMain.handle('profile-get', async (_event, id: string) => {
      return new Promise((resolve, reject) => {
        this.db.get(
          'SELECT * FROM personality_profiles WHERE id = ?',
          [id],
          (err, row) => {
            if (err) reject(err);
            else resolve(row || null);
          }
        );
      });
    });

    // 创建或更新方案
    ipcMain.handle('profile-save', async (_event, profile: Partial<PersonalityProfile> & { id?: string }) => {
      const now = new Date().toISOString();

      if (profile.id) {
        // 更新已有方案
        return new Promise((resolve, reject) => {
          this.db.run(
            `UPDATE personality_profiles SET name = ?, description = ?, avatar = ?, system_prompt = ?, temperature = ?, max_tokens = ?, updated_at = ? WHERE id = ?`,
            [
              profile.name,
              profile.description || '',
              profile.avatar || '',
              profile.system_prompt,
              profile.temperature ?? 0.7,
              profile.max_tokens ?? 0, // 0 = 不限制（未传时兜底为不限，与新版语义一致）
              now,
              profile.id,
            ],
            function (err) {
              if (err) reject(err);
              else resolve({ id: profile.id, changes: this.changes });
            }
          );
        });
      } else {
        // 创建新方案
        const id = `custom-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;
        // 获取当前最大 sort_order
        const maxOrder = await new Promise<number>((resolve) => {
          this.db.get(
            'SELECT MAX(sort_order) as max_order FROM personality_profiles',
            (err, row: any) => {
              resolve(row?.max_order ?? -1);
            }
          );
        });

        return new Promise((resolve, reject) => {
          this.db.run(
            `INSERT INTO personality_profiles (id, name, description, avatar, system_prompt, temperature, max_tokens, is_builtin, is_active, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?)`,
            [
              id,
              profile.name,
              profile.description || '',
              profile.avatar || '',
              profile.system_prompt,
              profile.temperature ?? 0.7,
              profile.max_tokens ?? 0, // 0 = 不限制（未传时兜底为不限，与新版语义一致）
              maxOrder + 1,
              now,
              now,
            ],
            function (err) {
              if (err) reject(err);
              else resolve({ id });
            }
          );
        });
      }
    });

    // 删除方案（内置方案不可删除）
    ipcMain.handle('profile-delete', async (_event, id: string) => {
      // 检查是否为内置方案
      const profile = await new Promise<PersonalityProfile | null>((resolve, reject) => {
        this.db.get(
          'SELECT * FROM personality_profiles WHERE id = ?',
          [id],
          (err, row) => {
            if (err) reject(err);
            else resolve(row as PersonalityProfile | null);
          }
        );
      });

      if (!profile) {
        return { success: false, error: '方案不存在' };
      }
      if (profile.is_builtin) {
        return { success: false, error: '内置方案不可删除' };
      }
      if (profile.is_active) {
        // 如果删除的是当前激活方案，先激活通用助手
        await new Promise<void>((resolve, reject) => {
          this.db.run(
            "UPDATE personality_profiles SET is_active = 1 WHERE id = 'builtin-general'",
            (err) => {
              if (err) reject(err);
              else resolve();
            }
          );
        });
      }

      return new Promise((resolve, reject) => {
        this.db.run(
          'DELETE FROM personality_profiles WHERE id = ? AND is_builtin = 0',
          [id],
          function (err) {
            if (err) reject(err);
            else resolve({ success: true, changes: this.changes });
          }
        );
      });
    });

    // 激活指定方案（全局仅一个 is_active = 1）
    ipcMain.handle('profile-activate', async (_event, id: string) => {
      // 先将所有方案设为未激活
      await new Promise<void>((resolve, reject) => {
        this.db.run(
          'UPDATE personality_profiles SET is_active = 0',
          (err) => {
            if (err) reject(err);
            else resolve();
          }
        );
      });

      // 激活目标方案
      return new Promise((resolve, reject) => {
        this.db.run(
          'UPDATE personality_profiles SET is_active = 1 WHERE id = ?',
          [id],
          function (err) {
            if (err) reject(err);
            else resolve({ success: true, changes: this.changes });
          }
        );
      });
    });

    // 获取当前激活方案
    ipcMain.handle('profile-active', async () => {
      return new Promise((resolve, reject) => {
        this.db.get(
          'SELECT * FROM personality_profiles WHERE is_active = 1 LIMIT 1',
          (err, row) => {
            if (err) reject(err);
            else resolve(row || null);
          }
        );
      });
    });

    // 复制方案（基于现有方案创建用户自建副本）
    ipcMain.handle('profile-duplicate', async (_event, id: string) => {
      const source = await new Promise<PersonalityProfile | null>((resolve, reject) => {
        this.db.get(
          'SELECT * FROM personality_profiles WHERE id = ?',
          [id],
          (err, row) => {
            if (err) reject(err);
            else resolve(row as PersonalityProfile | null);
          }
        );
      });

      if (!source) {
        return { success: false, error: '源方案不存在' };
      }

      const now = new Date().toISOString();
      const newId = `custom-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;

      // 获取当前最大 sort_order
      const maxOrder = await new Promise<number>((resolve) => {
        this.db.get(
          'SELECT MAX(sort_order) as max_order FROM personality_profiles',
          (err, row: any) => {
            resolve(row?.max_order ?? -1);
          }
        );
      });

      return new Promise((resolve, reject) => {
        this.db.run(
          `INSERT INTO personality_profiles (id, name, description, avatar, system_prompt, temperature, max_tokens, is_builtin, is_active, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?)`,
          [
            newId,
            `${source.name} (副本)`,
            source.description,
            source.avatar,
            source.system_prompt,
            source.temperature,
            source.max_tokens,
            maxOrder + 1,
            now,
            now,
          ],
          function (err) {
            if (err) reject(err);
            else resolve({ success: true, id: newId });
          }
        );
      });
    });
  }
}

export function initProfile(db: sqlite3.Database) {
  return new ProfileService(db);
}
