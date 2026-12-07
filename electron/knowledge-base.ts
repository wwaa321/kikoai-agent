import { ipcMain, BrowserWindow } from 'electron';
import sqlite3 from 'sqlite3';
import OpenAI from 'openai';
import crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { vaultService } from './vault-service';
import { tokenizeChinese, buildFTSQuery } from './fts-utils';

// 类型定义
interface KBFolder {
  id: string;
  path: string;
  name: string;
  parent_path: string | null;
  is_selected: number;
  note_count: number;
  indexed_count: number;
  created_at: string;
  updated_at: string;
}

interface KBNote {
  id: string;
  path: string;
  folder_id: string | null;
  title: string;
  content: string;
  content_hash: string | null;
  summary: string | null;
  keywords: string | null;
  category: string | null;
  tags: string | null;
  word_count: number;
  is_favorite: number;
  is_indexed: number;
  index_error: string | null;
  obsidian_modified: string | null;
  indexed_at: string | null;
  created_at: string;
  updated_at: string;
}

interface ObsidianFile {
  filename: string;
  path?: string;
}

interface LLMProvider {
  id: string;
  name: string;
  type: string;
  base_url: string;
  api_key: string;
  models: string;
  is_active: number;
}

// 辅助函数
function generateId(): string {
  return crypto.randomUUID();
}

function getNow(): string {
  return new Date().toISOString();
}

function contentHash(content: string): string {
  return crypto.createHash('md5').update(content).digest('hex');
}

// 获取活跃的LLM Provider
async function getActiveLLMProvider(db: sqlite3.Database): Promise<LLMProvider | null> {
  return new Promise((resolve, reject) => {
    db.get('SELECT * FROM llm_providers WHERE is_active = 1 LIMIT 1', (err, row) => {
      if (err) reject(err);
      else resolve(row as LLMProvider | null);
    });
  });
}

// 使用LLM生成摘要和关键词
async function generateSummaryAndKeywords(
  db: sqlite3.Database,
  title: string,
  content: string
): Promise<{ summary: string; keywords: string }> {
  const provider = await getActiveLLMProvider(db);
  
  if (!provider) {
    console.warn('[KB] No active LLM provider configured, skipping summary generation');
    return { summary: '', keywords: '' };
  }

  console.log('[KB] Using LLM provider:', provider.name);

  const client = new OpenAI({
    apiKey: provider.api_key,
    baseURL: provider.base_url,
    timeout: 30000, // LLM 调用超时 30 秒，防止长时间阻塞
  });

  let model: string | undefined;
  try {
    const models = JSON.parse(provider.models || '[]');
    if (Array.isArray(models) && models.length > 0) {
      model = models[0];
    }
  } catch {
    // ignore
  }

  console.log('[KB] Using model:', model || 'gpt-4o-mini (default)');

  const truncatedContent = content.length > 3000 ? content.substring(0, 3000) + '...' : content;

  const prompt = `请为以下笔记生成摘要和关键词。

笔记标题: ${title}

笔记内容:
${truncatedContent}

请严格按照以下JSON格式返回结果，不要包含任何其他内容:
{"summary": "用1-2句话概括笔记的主要内容", "keywords": "关键词1,关键词2,关键词3"}`;

  try {
    console.log('[KB] Calling LLM API...');
    const response = await client.chat.completions.create({
      model: model || 'gpt-4o-mini',
      messages: [{ role: 'user', content: prompt }],
      max_tokens: 200,
      temperature: 0.3,
    });

    const result = response.choices[0]?.message?.content || '';
    console.log('[KB] LLM response:', result.substring(0, 200));
    
    try {
      const parsed = JSON.parse(result);
      return {
        summary: parsed.summary || '',
        keywords: parsed.keywords || '',
      };
    } catch {
      console.warn('[KB] Failed to parse LLM response as JSON');
      return { summary: '', keywords: '' };
    }
  } catch (err: any) {
    console.error('[KB] Failed to generate summary:', err.message);
    // 不打印完整错误对象，避免泄露 API Key 等敏感信息
    return { summary: '', keywords: '' };
  }
}

// 从 VaultService 获取文件夹列表（替代原 Obsidian CLI）
function fetchFoldersFromVault(): string[] {
  try {
    if (!vaultService.isReady()) {
      throw new Error('笔记仓库未配置');
    }
    return vaultService.listFolders();
  } catch (err: any) {
    throw new Error(`获取文件夹列表失败: ${err.message}`);
  }
}

// 从 VaultService 获取指定目录下的笔记列表（替代原 Obsidian CLI）
function fetchNotesFromVault(folderPath: string): ObsidianFile[] {
  try {
    if (!vaultService.isReady()) {
      throw new Error('笔记仓库未配置');
    }
    const notes = vaultService.listNotes(folderPath);
    return notes.map(n => ({
      filename: n.path,
      path: n.path,
    }));
  } catch (err: any) {
    throw new Error(`获取笔记列表失败: ${err.message}`);
  }
}

// 读取单个笔记内容（使用 VaultService，替代原 Obsidian CLI）
/** 单个笔记文件的最大允许大小（5MB），超过此限制的文件跳过索引以避免内存溢出 */
const MAX_NOTE_SIZE_BYTES = 5 * 1024 * 1024;

function readNoteContent(notePath: string): string {
  try {
    if (!vaultService.isReady()) {
      throw new Error('笔记仓库未配置');
    }

    // 检查文件大小，超过限制的跳过索引
    const vaultPath = vaultService.getVaultPath();
    if (vaultPath) {
      const fullPath = path.join(vaultPath, notePath);
      const stat = fs.statSync(fullPath);
      if (stat.size > MAX_NOTE_SIZE_BYTES) {
        throw new Error(`文件过大 (${(stat.size / 1024 / 1024).toFixed(1)}MB)，超过 ${MAX_NOTE_SIZE_BYTES / 1024 / 1024}MB 限制，已跳过`);
      }
    }

    const note = vaultService.readNote(notePath);
    return note.content;
  } catch (err: any) {
    throw new Error(`读取笔记失败: ${err.message}`);
  }
}

// 数据库操作封装
function dbRun(db: sqlite3.Database, sql: string, params: any[] = []): Promise<void> {
  return new Promise((resolve, reject) => {
    db.run(sql, params, (err) => {
      if (err) reject(err);
      else resolve();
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

function dbGet<T>(db: sqlite3.Database, sql: string, params: any[] = []): Promise<T | null> {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
      if (err) reject(err);
      else resolve(row as T | null);
    });
  });
}

// 初始化知识库模块
export function initKnowledgeBase(db: sqlite3.Database) {

  /**
   * 读取已选目录并归一化为「锚点目录」。
   * 新语义：勾选父级 = 纳入整棵子树，因此只保留最顶层的锚点；
   * 父子同选属于历史数据，就地降级为未选中，避免同一篇笔记被重复扫描 / 重复归属。
   */
  async function loadAnchorFolders(): Promise<KBFolder[]> {
    const selected = await dbAll<KBFolder>(db, 'SELECT * FROM kb_folders WHERE is_selected = 1');
    const anchors = selected.filter(f =>
      !selected.some(other => other.path !== f.path && f.path.startsWith(other.path + '/'))
    );
    const nested = selected.filter(f => !anchors.includes(f));
    if (nested.length > 0) {
      const placeholders = nested.map(() => '?').join(',');
      await dbRun(
        db,
        `UPDATE kb_folders SET is_selected = 0 WHERE id IN (${placeholders})`,
        nested.map(f => f.id)
      );
    }
    return anchors;
  }

  /**
   * 收集锚点目录及其全部后代目录中的直属笔记。
   * vaultService.listNotes(folder) 只返回该目录直属的 .md（不递归），
   * 故先按路径前缀找出整棵子树的目录，再逐个目录取笔记。
   */
  function collectNotesInSubtree(folderPath: string, allFolders: string[]): ObsidianFile[] {
    const subtreeDirs = allFolders.filter(p => p === folderPath || p.startsWith(folderPath + '/'));
    // 目录已不存在时仍保留原路径，交给后续「已删除笔记清理」处理，不静默丢数据
    if (subtreeDirs.length === 0) subtreeDirs.push(folderPath);

    const notes: ObsidianFile[] = [];
    for (const dir of subtreeDirs) {
      notes.push(...fetchNotesFromVault(dir));
    }
    return notes;
  }

  // 获取文件夹列表（从 VaultService 同步）
  ipcMain.handle('kb-fetch-folders', async () => {
    try {
      const folders = fetchFoldersFromVault();
      return { success: true, folders };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 获取已保存的文件夹配置
  ipcMain.handle('kb-get-saved-folders', async () => {
    try {
      const folders = await dbAll<KBFolder>(db, 'SELECT * FROM kb_folders ORDER BY path');
      return { success: true, folders };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 保存文件夹配置（选择/取消选择）
  ipcMain.handle('kb-save-folders', async (_event, folders: { path: string; name: string; is_selected: number }[]) => {
    try {
      const now = getNow();
      
      for (const folder of folders) {
        const existing = await dbGet<KBFolder>(db, 'SELECT id FROM kb_folders WHERE path = ?', [folder.path]);
        
        if (existing) {
          await dbRun(db, 'UPDATE kb_folders SET is_selected = ?, updated_at = ? WHERE path = ?', [folder.is_selected, now, folder.path]);
        } else {
          const id = generateId();
          const parentPath = folder.path.includes('/') ? folder.path.substring(0, folder.path.lastIndexOf('/')) : null;
          await dbRun(
            db,
            'INSERT INTO kb_folders (id, path, name, parent_path, is_selected, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
            [id, folder.path, folder.name, parentPath, folder.is_selected, now, now]
          );
        }
      }
      
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 扫描已选目录中的笔记
  ipcMain.handle('kb-scan-notes', async () => {
    try {
      // 已选目录归一化为锚点（父级勾选 = 整棵子树）
      const selectedFolders = await loadAnchorFolders();
      
      if (selectedFolders.length === 0) {
        return { success: false, error: '请先选择知识库目录' };
      }

      // 仓库内全部目录，用于把锚点展开成整棵子树
      const allFolders = fetchFoldersFromVault();

      const now = getNow();
      let totalNotes = 0;
      const newNotes: string[] = [];
      // 记录当前扫描到的所有笔记路径，用于后续清理已删除的笔记
      const currentNotePaths = new Set<string>();

      // 使用事务保护，确保扫描操作的原子性
      await dbRun(db, 'BEGIN TRANSACTION');

      try {
        for (const folder of selectedFolders) {
          // 锚点目录 → 整棵子树，笔记归属统一挂到锚点 folder_id 上
          const notes = collectNotesInSubtree(folder.path, allFolders);
          // 使用 per-folder 计数器，避免跨文件夹累加导致 note_count 不准
          let folderNoteCount = 0;
          
          for (const note of notes) {
            const notePath = note.filename || note.path || '';
            if (!notePath.endsWith('.md')) continue;
            
            currentNotePaths.add(notePath);
            
            const existing = await dbGet<KBNote>(db, 'SELECT id FROM kb_notes WHERE path = ?', [notePath]);
            
            if (!existing) {
              const id = generateId();
              const title = notePath.split('/').pop()?.replace('.md', '') || 'Untitled';
              
              await dbRun(
                db,
                `INSERT INTO kb_notes (id, path, folder_id, title, word_count, is_indexed, created_at, updated_at) 
                 VALUES (?, ?, ?, ?, 0, 0, ?, ?)`,
                [id, notePath, folder.id, title, now, now]
              );
              
              newNotes.push(notePath);
            } else if (existing.folder_id !== folder.id) {
              // 笔记已存在但属于其他目录，更新为当前目录（处理目录变更的情况）
              await dbRun(db, 'UPDATE kb_notes SET folder_id = ?, updated_at = ? WHERE id = ?', [folder.id, now, existing.id]);
            }
            
            folderNoteCount++;
            totalNotes++;
          }

          // 使用 per-folder 计数器更新当前目录的笔记数量
          await dbRun(db, 'UPDATE kb_folders SET note_count = ?, updated_at = ? WHERE id = ?', [folderNoteCount, now, folder.id]);
        }

        // 清理已不存在的笔记：将 Obsidian 中已删除的笔记标记为 is_indexed = -1
        const allExistingNotes = await dbAll<KBNote>(db, 'SELECT * FROM kb_notes WHERE is_indexed != -1 AND folder_id IN (SELECT id FROM kb_folders WHERE is_selected = 1)');
        let deletedCount = 0;
        for (const existingNote of allExistingNotes) {
          if (!currentNotePaths.has(existingNote.path)) {
            // 从 FTS 索引中删除
            await dbRun(db, 'DELETE FROM kb_notes_fts WHERE rowid = (SELECT rowid FROM kb_notes WHERE id = ?)', [existingNote.id]);
            // 标记为已删除
            await dbRun(db, 'UPDATE kb_notes SET is_indexed = -1, updated_at = ? WHERE id = ?', [now, existingNote.id]);
            deletedCount++;
          }
        }

        // 重新统计所有已选目录的 note_count 和 indexed_count，确保数据准确
        for (const folder of selectedFolders) {
          const noteCountResult = await dbGet<{ count: number }>(db, 'SELECT COUNT(*) as count FROM kb_notes WHERE folder_id = ? AND is_indexed != -1', [folder.id]);
          const indexedCountResult = await dbGet<{ count: number }>(db, 'SELECT COUNT(*) as count FROM kb_notes WHERE folder_id = ? AND is_indexed = 1', [folder.id]);
          await dbRun(db, 'UPDATE kb_folders SET note_count = ?, indexed_count = ?, updated_at = ? WHERE id = ?', [
            noteCountResult?.count || 0,
            indexedCountResult?.count || 0,
            now,
            folder.id,
          ]);
        }

        await dbRun(db, 'COMMIT');
        return { success: true, totalNotes, newNotes: newNotes.length, deletedNotes: deletedCount };
      } catch (txErr: any) {
        await dbRun(db, 'ROLLBACK');
        throw txErr;
      }
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 获取笔记列表
  ipcMain.handle('kb-get-notes', async (_event, { folderId, isIndexed, limit, offset }: { folderId?: string; isIndexed?: number; limit?: number; offset?: number }) => {
    try {
      // 排除已删除的笔记 (is_indexed = -1)，使用 COALESCE 处理 NULL 值
      // 仅显示已选目录中的笔记，与 kb-stats 统计口径保持一致
      let sql = 'SELECT * FROM kb_notes WHERE COALESCE(is_indexed, 0) != -1 AND folder_id IN (SELECT id FROM kb_folders WHERE is_selected = 1)';
      const params: any[] = [];

      if (folderId) {
        sql += ' AND folder_id = ?';
        params.push(folderId);
      }

      if (isIndexed !== undefined) {
        sql += ' AND is_indexed = ?';
        params.push(isIndexed);
      }

      sql += ' ORDER BY updated_at DESC';

      if (limit) {
        sql += ' LIMIT ?';
        params.push(limit);
        if (offset) {
          sql += ' OFFSET ?';
          params.push(offset);
        }
      }

      const notes = await dbAll<KBNote>(db, sql, params);
      
      // 获取总数（同样排除已删除笔记，仅统计已选目录）
      let countSql = 'SELECT COUNT(*) as count FROM kb_notes WHERE COALESCE(is_indexed, 0) != -1 AND folder_id IN (SELECT id FROM kb_folders WHERE is_selected = 1)';
      const countParams: any[] = [];
      
      if (folderId) {
        countSql += ' AND folder_id = ?';
        countParams.push(folderId);
      }
      if (isIndexed !== undefined) {
        countSql += ' AND is_indexed = ?';
        countParams.push(isIndexed);
      }
      
      const countResult = await dbGet<{ count: number }>(db, countSql, countParams);
      
      return { success: true, notes, total: countResult?.count || 0 };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 索引单个笔记
  ipcMain.handle('kb-index-note', async (_event, notePath: string) => {
    try {
      const note = await dbGet<KBNote>(db, 'SELECT * FROM kb_notes WHERE path = ?', [notePath]);
      
      if (!note) {
        return { success: false, error: '笔记不存在' };
      }

      // 更新状态为索引中
      await dbRun(db, 'UPDATE kb_notes SET is_indexed = 2 WHERE id = ?', [note.id]);

      // 读取笔记内容
      const content = readNoteContent(notePath);
      const wordCount = content.length;

      // 生成摘要和关键词
      const { summary, keywords } = await generateSummaryAndKeywords(db, note.title, content);

      // 更新笔记内容、字数、摘要和关键词
      const now = getNow();
      const hash = contentHash(content);
      await dbRun(
        db,
        `UPDATE kb_notes SET content = ?, content_hash = ?, word_count = ?, summary = ?, keywords = ?, is_indexed = 1, indexed_at = ?, updated_at = ? WHERE id = ?`,
        [content, hash, wordCount, summary, keywords, now, now, note.id]
      );

      // 更新 FTS 索引（写入前对文本进行中文分词，用空格连接分词结果）
      // 使用 INSERT OR REPLACE 防止重复索引时 rowid 冲突
      await dbRun(
        db,
        `INSERT OR REPLACE INTO kb_notes_fts (rowid, title, content, summary, keywords) 
         VALUES ((SELECT rowid FROM kb_notes WHERE id = ?), ?, ?, ?, ?)`,
        [note.id, tokenizeChinese(note.title), tokenizeChinese(content), tokenizeChinese(summary), tokenizeChinese(keywords)]
      );

      // 更新目录的已索引数量
      if (note.folder_id) {
        await dbRun(
          db,
          `UPDATE kb_folders SET indexed_count = (SELECT COUNT(*) FROM kb_notes WHERE folder_id = ? AND is_indexed = 1) WHERE id = ?`,
          [note.folder_id, note.folder_id]
        );
      }

      return { success: true, wordCount };
    } catch (err: any) {
      // 更新错误状态
      await dbRun(db, 'UPDATE kb_notes SET is_indexed = 0, index_error = ? WHERE path = ?', [err.message, notePath]);
      return { success: false, error: err.message };
    }
  });

  // 批量索引笔记
  ipcMain.handle('kb-index-notes', async (_event, noteIds: string[]) => {
    console.log('[KB] Index notes called with IDs:', noteIds);
    try {
      const results: { id: string; success: boolean; error?: string }[] = [];
      const totalCount = noteIds.length;

      // 推送索引开始事件：让前端立即显示进度浮层（current=0 表示尚未处理任何笔记）
      // phase='indexing' 标识索引进行中，便于前端区分开始与完成态
      const startProgress = {
        current: 0,
        total: totalCount,
        successCount: 0,
        failCount: 0,
        phase: 'indexing' as const,
        currentNoteId: undefined as string | undefined,
        currentNoteTitle: undefined as string | undefined,
      };
      BrowserWindow.getAllWindows().forEach(win => {
        win.webContents.send('kb-index-progress', startProgress);
      });

      for (let i = 0; i < noteIds.length; i++) {
        const noteId = noteIds[i];
        let currentNoteTitle: string | undefined;
        try {
          console.log('[KB] Processing note ID:', noteId);
          // 通过 ID 查找笔记
          const note = await dbGet<KBNote>(db, 'SELECT * FROM kb_notes WHERE id = ?', [noteId]);

          if (!note) {
            console.error('[KB] Note not found:', noteId);
            results.push({ id: noteId, success: false, error: '笔记不存在' });
          } else {
            currentNoteTitle = note.title;
            console.log('[KB] Found note:', note.title, 'path:', note.path);
            await dbRun(db, 'UPDATE kb_notes SET is_indexed = 2 WHERE id = ?', [note.id]);

            const content = readNoteContent(note.path);
            const wordCount = content.length;
            console.log('[KB] Note content read, word count:', wordCount);

            // 生成摘要和关键词
            const { summary, keywords } = await generateSummaryAndKeywords(db, note.title, content);
            console.log('[KB] Summary generated:', summary.substring(0, 100));

            const now = getNow();
            const hash = contentHash(content);

            await dbRun(
              db,
              `UPDATE kb_notes SET content = ?, content_hash = ?, word_count = ?, summary = ?, keywords = ?, is_indexed = 1, indexed_at = ?, updated_at = ? WHERE id = ?`,
              [content, hash, wordCount, summary, keywords, now, now, note.id]
            );

            // 使用 INSERT OR REPLACE 防止重复索引时 rowid 冲突
            await dbRun(
              db,
              `INSERT OR REPLACE INTO kb_notes_fts (rowid, title, content, summary, keywords)
               VALUES ((SELECT rowid FROM kb_notes WHERE id = ?), ?, ?, ?, ?)`,
              [note.id, tokenizeChinese(note.title), tokenizeChinese(content), tokenizeChinese(summary), tokenizeChinese(keywords)]
            );

            if (note.folder_id) {
              await dbRun(
                db,
                `UPDATE kb_folders SET indexed_count = (SELECT COUNT(*) FROM kb_notes WHERE folder_id = ? AND is_indexed = 1) WHERE id = ?`,
                [note.folder_id, note.folder_id]
              );
            }

            console.log('[KB] Note indexed successfully:', note.title);
            results.push({ id: noteId, success: true });
          }
        } catch (err: any) {
          console.error('[KB] Failed to index note:', noteId, err);
          // 通过 ID 更新错误状态
          await dbRun(db, 'UPDATE kb_notes SET is_indexed = 0, index_error = ? WHERE id = ?', [err.message, noteId]);
          results.push({ id: noteId, success: false, error: err.message });
        }

        // 向渲染进程推送索引进度
        // 载荷扩展：phase 区分进行中/完成态；currentNoteId/currentNoteTitle 让前端显示「正在索引：xxx」
        const progress = {
          current: i + 1,
          total: totalCount,
          successCount: results.filter(r => r.success).length,
          failCount: results.filter(r => !r.success).length,
          phase: 'indexing' as const,
          currentNoteId: noteId,
          currentNoteTitle,
        };
        BrowserWindow.getAllWindows().forEach(win => {
          win.webContents.send('kb-index-progress', progress);
        });
      }

      // 推送索引完成事件：让前端浮层切换为完成态
      const successCount = results.filter(r => r.success).length;
      console.log('[KB] Index complete. Success:', successCount, 'Failed:', results.length - successCount);
      const completedProgress = {
        current: totalCount,
        total: totalCount,
        successCount,
        failCount: results.length - successCount,
        phase: 'completed' as const,
        currentNoteId: undefined as string | undefined,
        currentNoteTitle: undefined as string | undefined,
      };
      BrowserWindow.getAllWindows().forEach(win => {
        win.webContents.send('kb-index-progress', completedProgress);
      });
      return { success: true, results, successCount, failCount: results.length - successCount, indexedCount: successCount };
    } catch (err: any) {
      console.error('[KB] Index notes failed:', err);
      return { success: false, error: err.message };
    }
  });

  // 从索引中移除笔记
  ipcMain.handle('kb-remove-from-index', async (_event, noteId: string) => {
    try {
      const note = await dbGet<KBNote>(db, 'SELECT * FROM kb_notes WHERE id = ?', [noteId]);
      
      if (!note) {
        return { success: false, error: '笔记不存在' };
      }

      // 从 FTS 中删除
      await dbRun(db, 'DELETE FROM kb_notes_fts WHERE rowid = (SELECT rowid FROM kb_notes WHERE id = ?)', [note.id]);

      // 更新状态，清除索引相关字段
      const now = getNow();
      await dbRun(
        db,
        `UPDATE kb_notes SET content = NULL, content_hash = NULL, word_count = 0, summary = NULL, keywords = NULL, is_indexed = 0, indexed_at = NULL, updated_at = ? WHERE id = ?`,
        [now, note.id]
      );

      // 更新目录统计
      if (note.folder_id) {
        await dbRun(
          db,
          `UPDATE kb_folders SET indexed_count = (SELECT COUNT(*) FROM kb_notes WHERE folder_id = ? AND is_indexed = 1) WHERE id = ?`,
          [note.folder_id, note.folder_id]
        );
      }

      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // FTS 全文搜索（支持中文分词 + LIKE 补充搜索未索引笔记）
  ipcMain.handle('kb-search', async (_event, { query, limit }: { query: string; limit?: number }) => {
    try {
      const searchLimit = limit || 10;
      const likeParam = `%${query}%`;
      const selectedFolderFilter = 'folder_id IN (SELECT id FROM kb_folders WHERE is_selected = 1)';
      
      // 构建分词后的 FTS5 MATCH 查询表达式
      const ftsQuery = buildFTSQuery(query);
      
      let ftsNotes: any[] = [];

      // 1. FTS5 分词搜索已索引笔记（只有已索引笔记才有 FTS 记录）
      if (ftsQuery) {
        const sql = `
          SELECT n.id, n.path, n.title, n.summary, n.keywords, n.is_indexed, n.indexed_at, n.word_count
          FROM kb_notes n
          JOIN kb_notes_fts fts ON n.rowid = fts.rowid
          WHERE kb_notes_fts MATCH ? AND n.is_indexed = 1
            AND n.${selectedFolderFilter}
          ORDER BY bm25(kb_notes_fts)
          LIMIT ?
        `;
        ftsNotes = await dbAll(db, sql, [ftsQuery, searchLimit]);
      }

      // 2. LIKE 搜索未索引笔记（未索引笔记没有 FTS 记录，只能通过 title 模糊匹配）
      const unindexedLikeSql = `
        SELECT id, path, title, summary, keywords, is_indexed, indexed_at, word_count
        FROM kb_notes
        WHERE COALESCE(is_indexed, 0) = 0
          AND ${selectedFolderFilter}
          AND title LIKE ?
        ORDER BY updated_at DESC
        LIMIT ?
      `;
      const unindexedNotes = await dbAll(db, unindexedLikeSql, [likeParam, searchLimit]);

      // 3. 合并结果：FTS 结果优先，未索引笔记补充，去重
      const seenIds = new Set<string>();
      const notes: any[] = [];
      for (const note of [...ftsNotes, ...unindexedNotes]) {
        if (!seenIds.has(note.id)) {
          seenIds.add(note.id);
          notes.push(note);
        }
      }

      // 4. 如果 FTS 和未索引搜索都没结果，用 LIKE 搜索所有非删除笔记作为兜底
      if (notes.length === 0) {
        const likeSql = `
          SELECT id, path, title, summary, keywords, is_indexed, indexed_at, word_count
          FROM kb_notes
          WHERE COALESCE(is_indexed, 0) != -1
            AND ${selectedFolderFilter}
            AND (title LIKE ? OR content LIKE ? OR summary LIKE ? OR keywords LIKE ?)
          ORDER BY is_indexed DESC, updated_at DESC
          LIMIT ?
        `;
        const likeNotes = await dbAll(db, likeSql, [likeParam, likeParam, likeParam, likeParam, searchLimit]);
        return { success: true, notes: likeNotes };
      }
      
      return { success: true, notes };
    } catch (err: any) {
      // FTS5 MATCH 语法错误时，降级到 LIKE 模糊搜索
      try {
        const searchLimit = limit || 10;
        const likeParam = `%${query}%`;
        const likeSql = `
          SELECT id, path, title, summary, keywords, is_indexed, indexed_at, word_count
          FROM kb_notes
          WHERE COALESCE(is_indexed, 0) != -1
            AND folder_id IN (SELECT id FROM kb_folders WHERE is_selected = 1)
            AND (title LIKE ? OR content LIKE ? OR summary LIKE ? OR keywords LIKE ?)
          ORDER BY is_indexed DESC, updated_at DESC
          LIMIT ?
        `;
        const notes = await dbAll(db, likeSql, [likeParam, likeParam, likeParam, likeParam, searchLimit]);
        return { success: true, notes };
      } catch (fallbackErr: any) {
        return { success: false, error: fallbackErr.message };
      }
    }
  });

  // 获取知识库统计信息
  ipcMain.handle('kb-stats', async () => {
    try {
      const folderCount = await dbGet<{ count: number }>(db, 'SELECT COUNT(*) as count FROM kb_folders WHERE is_selected = 1');

      // 只统计已选目录中的笔记，排除已删除的笔记 (is_indexed = -1)
      // 使用 COALESCE 处理 is_indexed 为 NULL 的旧数据，将其视为未索引 (0)
      const selectedFolderFilter = 'folder_id IN (SELECT id FROM kb_folders WHERE is_selected = 1)';
      const noteCount = await dbGet<{ count: number }>(db, `SELECT COUNT(*) as count FROM kb_notes WHERE COALESCE(is_indexed, 0) != -1 AND ${selectedFolderFilter}`);
      const indexedCount = await dbGet<{ count: number }>(db, `SELECT COUNT(*) as count FROM kb_notes WHERE is_indexed = 1 AND ${selectedFolderFilter}`);
      const totalWords = await dbGet<{ total: number }>(db, `SELECT SUM(word_count) as total FROM kb_notes WHERE is_indexed = 1 AND ${selectedFolderFilter}`);

      return {
        success: true,
        stats: {
          folderCount: folderCount?.count || 0,
          noteCount: noteCount?.count || 0,
          indexedCount: indexedCount?.count || 0,
          totalWords: totalWords?.total || 0,
        },
      };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 获取笔记详情（包含内容）
  ipcMain.handle('kb-get-note-content', async (_event, notePath: string) => {
    try {
      const note = await dbGet<KBNote>(db, 'SELECT * FROM kb_notes WHERE path = ?', [notePath]);
      
      if (!note) {
        return { success: false, error: '笔记不存在' };
      }

      // 如果没有内容，尝试从 Obsidian 读取
      if (!note.content && note.is_indexed === 0) {
        const content = readNoteContent(notePath);
        return { success: true, content, note };
      }

      return { success: true, content: note.content, note };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 重新生成摘要和关键词
  ipcMain.handle('kb-regenerate-summary', async (_event, notePath: string) => {
    try {
      const note = await dbGet<KBNote>(db, 'SELECT * FROM kb_notes WHERE path = ?', [notePath]);
      
      if (!note) {
        return { success: false, error: '笔记不存在' };
      }

      if (!note.content) {
        return { success: false, error: '笔记内容为空，请先索引' };
      }

      // 重新生成摘要和关键词
      const { summary, keywords } = await generateSummaryAndKeywords(db, note.title, note.content);

      // 更新数据库
      const now = getNow();
      await dbRun(
        db,
        `UPDATE kb_notes SET summary = ?, keywords = ?, updated_at = ? WHERE id = ?`,
        [summary, keywords, now, note.id]
      );

      // 更新 FTS 索引（对摘要和关键词进行分词后更新）
      await dbRun(
        db,
        `UPDATE kb_notes_fts SET summary = ?, keywords = ? WHERE rowid = (SELECT rowid FROM kb_notes WHERE id = ?)`,
        [tokenizeChinese(summary), tokenizeChinese(keywords), note.id]
      );

      return { success: true, summary, keywords };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 检查知识库更新
  ipcMain.handle('kb-check-updates', async () => {
    try {
      // 已选目录归一化为锚点（父级勾选 = 整棵子树）
      const selectedFolders = await loadAnchorFolders();
      
      if (selectedFolders.length === 0) {
        return { success: false, error: '请先选择知识库目录' };
      }

      // 仓库内全部目录，用于把锚点展开成整棵子树
      const allFolders = fetchFoldersFromVault();

      const now = getNow();
      const newNotes: string[] = [];
      const deletedNotes: string[] = [];
      const updatedNotes: string[] = [];
      const currentPaths = new Set<string>();

      // 扫描所有已选目录（含其全部子目录）
      for (const folder of selectedFolders) {
        const notes = collectNotesInSubtree(folder.path, allFolders);
        
        for (const note of notes) {
          const notePath = note.filename || note.path || '';
          if (!notePath.endsWith('.md')) continue;
          
          currentPaths.add(notePath);
          
          const existing = await dbGet<KBNote>(db, 'SELECT * FROM kb_notes WHERE path = ?', [notePath]);
          
          if (!existing) {
            // 新笔记
            const id = generateId();
            const title = notePath.split('/').pop()?.replace('.md', '') || 'Untitled';
            
            await dbRun(
              db,
              `INSERT INTO kb_notes (id, path, folder_id, title, word_count, is_indexed, created_at, updated_at) 
               VALUES (?, ?, ?, ?, 0, 0, ?, ?)`,
              [id, notePath, folder.id, title, now, now]
            );
            
            newNotes.push(notePath);
          }
        }
      }

      // 检查已删除的笔记（仅限当前选中目录范围内的笔记）
      const allNotes = await dbAll<KBNote>(db, 'SELECT * FROM kb_notes WHERE folder_id IN (SELECT id FROM kb_folders WHERE is_selected = 1)');
      for (const note of allNotes) {
        if (!currentPaths.has(note.path)) {
          deletedNotes.push(note.path);
          // 标记为已删除（设置 is_indexed = -1）而不是删除记录
          await dbRun(db, 'UPDATE kb_notes SET is_indexed = -1, updated_at = ? WHERE id = ?', [now, note.id]);
        }
      }

      // 检查已索引笔记是否有内容更新
      const indexedNotes = await dbAll<KBNote>(db, 'SELECT * FROM kb_notes WHERE is_indexed = 1');
      for (const note of indexedNotes) {
        try {
          const content = readNoteContent(note.path);
          const hash = contentHash(content);
          
          if (note.content_hash && note.content_hash !== hash) {
            updatedNotes.push(note.path);
          }
        } catch {
          // 读取失败，可能文件已被删除
        }
      }

      return {
        success: true,
        newNotes: newNotes.length,
        deletedNotes: deletedNotes.length,
        updatedNotes: updatedNotes.length,
        newNotePaths: newNotes,
        deletedNotePaths: deletedNotes,
        updatedNotePaths: updatedNotes,
      };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 增量更新已变更的笔记
  ipcMain.handle('kb-sync-updates', async () => {
    try {
      interface CheckResult {
        success: boolean;
        error?: string;
        toIndex?: string[];
      }
      
      // 检查阶段使用事务保护，确保扫描和标记删除的原子性
      const checkResult: CheckResult = await (async (): Promise<CheckResult> => {
        // 已选目录归一化为锚点（父级勾选 = 整棵子树）
        const selectedFolders = await loadAnchorFolders();
        
        if (selectedFolders.length === 0) {
          return { success: false, error: '请先选择知识库目录' };
        }

        // 仓库内全部目录，用于把锚点展开成整棵子树
        const allFolders = fetchFoldersFromVault();

        const now = getNow();
        const toIndex: string[] = [];
        const currentPaths = new Set<string>();

        await dbRun(db, 'BEGIN TRANSACTION');

        try {
          for (const folder of selectedFolders) {
            const notes = collectNotesInSubtree(folder.path, allFolders);
            
            for (const note of notes) {
              const notePath = note.filename || note.path || '';
              if (!notePath.endsWith('.md')) continue;
              
              currentPaths.add(notePath);
              
              const existing = await dbGet<KBNote>(db, 'SELECT * FROM kb_notes WHERE path = ?', [notePath]);
              
              if (!existing) {
                const id = generateId();
                const title = notePath.split('/').pop()?.replace('.md', '') || 'Untitled';
                
                await dbRun(
                  db,
                  `INSERT INTO kb_notes (id, path, folder_id, title, word_count, is_indexed, created_at, updated_at) 
                   VALUES (?, ?, ?, ?, 0, 0, ?, ?)`,
                  [id, notePath, folder.id, title, now, now]
                );
                
                toIndex.push(notePath);
              } else if (existing.is_indexed === 1) {
                // 检查是否需要更新
                try {
                  const content = readNoteContent(notePath);
                  const hash = contentHash(content);
                  
                  if (existing.content_hash !== hash) {
                    toIndex.push(notePath);
                  }
                } catch {
                  // 读取失败
                }
              }
            }
          }

          // 处理已删除的笔记（仅限当前选中目录范围内的笔记）
          const allNotes = await dbAll<KBNote>(db, 'SELECT * FROM kb_notes WHERE is_indexed != -1 AND folder_id IN (SELECT id FROM kb_folders WHERE is_selected = 1)');
          for (const note of allNotes) {
            if (!currentPaths.has(note.path)) {
              await dbRun(db, 'UPDATE kb_notes SET is_indexed = -1, updated_at = ? WHERE id = ?', [now, note.id]);
              // 从FTS中删除
              await dbRun(db, 'DELETE FROM kb_notes_fts WHERE rowid = (SELECT rowid FROM kb_notes WHERE id = ?)', [note.id]);
            }
          }

          await dbRun(db, 'COMMIT');
          return { success: true, toIndex };
        } catch (txErr: any) {
          await dbRun(db, 'ROLLBACK');
          throw txErr;
        }
      })();

      if (!checkResult.success || !checkResult.toIndex) {
        return checkResult;
      }

      // 索引需要更新的笔记
      const results: { path: string; success: boolean; error?: string }[] = [];
      const totalCount = checkResult.toIndex.length;

      // 推送同步开始事件：复用 kb-index-progress 频道，前端浮层统一处理
      const startProgress = {
        current: 0,
        total: totalCount,
        successCount: 0,
        failCount: 0,
        phase: 'indexing' as const,
        currentNoteId: undefined as string | undefined,
        currentNoteTitle: undefined as string | undefined,
      };
      BrowserWindow.getAllWindows().forEach(win => {
        win.webContents.send('kb-index-progress', startProgress);
      });

      for (let i = 0; i < checkResult.toIndex.length; i++) {
        const notePath = checkResult.toIndex[i];
        let currentNoteTitle: string | undefined;
        try {
          const note = await dbGet<KBNote>(db, 'SELECT * FROM kb_notes WHERE path = ?', [notePath]);

          if (!note) {
            results.push({ path: notePath, success: false, error: '笔记不存在' });
          } else {
            currentNoteTitle = note.title;
            await dbRun(db, 'UPDATE kb_notes SET is_indexed = 2 WHERE id = ?', [note.id]);

            const content = readNoteContent(notePath);
            const wordCount = content.length;
            const { summary, keywords } = await generateSummaryAndKeywords(db, note.title, content);
            const now = getNow();
            const hash = contentHash(content);

            await dbRun(
              db,
              `UPDATE kb_notes SET content = ?, content_hash = ?, word_count = ?, summary = ?, keywords = ?, is_indexed = 1, indexed_at = ?, updated_at = ? WHERE id = ?`,
              [content, hash, wordCount, summary, keywords, now, now, note.id]
            );

            // 更新或插入FTS（写入前对文本进行中文分词）
            await dbRun(
              db,
              `INSERT OR REPLACE INTO kb_notes_fts (rowid, title, content, summary, keywords)
               VALUES ((SELECT rowid FROM kb_notes WHERE id = ?), ?, ?, ?, ?)`,
              [note.id, tokenizeChinese(note.title), tokenizeChinese(content), tokenizeChinese(summary), tokenizeChinese(keywords)]
            );

            results.push({ path: notePath, success: true });
          }
        } catch (err: any) {
          await dbRun(db, 'UPDATE kb_notes SET is_indexed = 0, index_error = ? WHERE path = ?', [err.message, notePath]);
          results.push({ path: notePath, success: false, error: err.message });
        }

        // 推送同步进度（与 kb-index-notes 共用同一频道和载荷结构）
        const progress = {
          current: i + 1,
          total: totalCount,
          successCount: results.filter(r => r.success).length,
          failCount: results.filter(r => !r.success).length,
          phase: 'indexing' as const,
          currentNoteId: undefined as string | undefined,
          currentNoteTitle,
        };
        BrowserWindow.getAllWindows().forEach(win => {
          win.webContents.send('kb-index-progress', progress);
        });
      }

      // 推送同步完成事件
      const successCount = results.filter(r => r.success).length;
      const completedProgress = {
        current: totalCount,
        total: totalCount,
        successCount,
        failCount: results.length - successCount,
        phase: 'completed' as const,
        currentNoteId: undefined as string | undefined,
        currentNoteTitle: undefined as string | undefined,
      };
      BrowserWindow.getAllWindows().forEach(win => {
        win.webContents.send('kb-index-progress', completedProgress);
      });
      
      return {
        success: true,
        indexedCount: successCount,
        failedCount: results.length - successCount,
        results,
      };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });
}
