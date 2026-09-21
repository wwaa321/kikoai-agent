/**
 * Vault Snapshot Service - 笔记写入前快照服务
 *
 * 在 Agent 工具修改笔记（edit_note / update_note / append_to_note / delete_note）之前，
 * 将旧版本内容保存到 SQLite vault_snapshots 表，为笔记仓库前端的
 * AI 修改 diff 查看与回滚功能提供数据基础（类似 Obsidian File Recovery 的兜底机制）。
 *
 * 设计要点：
 * - 快照表由 db.ts 中央 schema 启动时创建（幂等），本服务只负责写入
 * - 快照失败不阻塞常规写入（edit/update/append 在工具结果中附警告），
 *   但 delete 等不可撤销操作由调用方在快照失败时拒绝执行
 * - 每篇笔记保留最近 N 份快照，超出自动清理，防止无限制增长
 */

import sqlite3 from 'sqlite3';
import * as fs from 'fs';
import { vaultService } from './vault-service';

/** 每篇笔记保留的快照份数上限 */
const SNAPSHOT_RETENTION_PER_NOTE = 20;

/** 包装 db.run 为 Promise（避免回调地狱） */
function dbRun(db: sqlite3.Database, sql: string, params: any[] = []): Promise<void> {
  return new Promise((resolve, reject) => {
    db.run(sql, params, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

/**
 * 在笔记被修改/删除前保存当前内容快照
 *
 * @param db       Agent Loop 传入的数据库连接（vault_snapshots 表由 db.ts 启动时创建）
 * @param notePath 笔记相对路径（相对 vault 根目录）
 * @param tool     触发快照的工具名（如 'edit_note'），用于追溯
 * @throws 数据库写入失败时抛错，由调用方决定继续写入（附警告）或拒绝操作
 */
export async function saveSnapshotBeforeWrite(db: sqlite3.Database, notePath: string, tool: string): Promise<void> {
  const fullPath = vaultService.resolvePath(notePath);
  // 文件不存在（新建笔记场景）时无需快照，直接返回
  if (!fs.existsSync(fullPath)) return;

  // 直接读取原始文件内容（含 frontmatter），不经 gray-matter 解析，保证快照与磁盘逐字节一致
  const content = fs.readFileSync(fullPath, 'utf-8');
  const wordCount = content.replace(/\s+/g, '').length;
  const normalizedPath = notePath.replace(/\\/g, '/');

  await dbRun(
    db,
    `INSERT INTO vault_snapshots (path, content, word_count, source, tool, created_at)
     VALUES (?, ?, ?, 'ai', ?, ?)`,
    [normalizedPath, content, wordCount, tool, new Date().toISOString()]
  );

  // 保留策略清理：仅保留该笔记最近 N 份快照（id 自增，最新 id 最大）
  await dbRun(
    db,
    `DELETE FROM vault_snapshots
     WHERE path = ? AND id NOT IN (
       SELECT id FROM vault_snapshots WHERE path = ? ORDER BY id DESC LIMIT ?
     )`,
    [normalizedPath, normalizedPath, SNAPSHOT_RETENTION_PER_NOTE]
  );
}
