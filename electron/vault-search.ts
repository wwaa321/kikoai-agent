/**
 * Vault Search - 基于 FlexSearch 的内存级全文检索引擎
 *
 * 启动应用时扫描 Vault 并构建内存索引，实现毫秒级"敲击即搜索"。
 * 结合 VaultWatcher 实现动态同步：当外部修改了文件，自动更新索引。
 */

import FlexSearch from 'flexsearch';
import * as fs from 'fs';
import * as path from 'path';
import matter from 'gray-matter';
import { vaultService } from './vault-service';

/** 搜索结果项 */
export interface VaultSearchResult {
  path: string;
  title: string;
  preview: string;
  /** 纯文本字数（用于结果卡片展示） */
  wordCount: number;
  /** 文件修改时间 ISO 字符串 */
  modifiedAt: string;
  score: number;
}

/**
 * 生成以首个命中位置为中心的预览片段
 * - 索引时保存的 preview 固定取正文开头，命中词在文档中后部时模型看不到相关内容，
 *   容易再次整篇读取；这里改为围绕命中位置截取（返回长度不变，只是取哪一段不同）
 * - 未命中时退回开头截取，避免空预览
 */
function buildSearchPreview(text: string, keyword: string, maxLen: number = 200): string {
  // 折叠空白：避免原文换行/多个空格导致关键词定位偏移
  const flat = text.replace(/\s+/g, ' ').trim();
  const flatKeyword = keyword.replace(/\s+/g, ' ').trim();
  const hitIndex = flatKeyword ? flat.toLowerCase().indexOf(flatKeyword.toLowerCase()) : -1;
  if (hitIndex < 0) {
    return flat.slice(0, maxLen);
  }

  // 命中词尽量居中，并保留两侧各约一半的上下文
  const half = Math.max(0, Math.floor((maxLen - flatKeyword.length) / 2));
  const start = Math.max(0, hitIndex - half);
  const end = Math.min(flat.length, start + maxLen);
  const headEllipsis = start > 0 ? '…' : '';
  const tailEllipsis = end < flat.length ? '…' : '';
  return `${headEllipsis}${flat.slice(start, end)}${tailEllipsis}`;
}

/** FlexSearch 索引创建选项 */
const INDEX_OPTIONS: any = {
  tokenize: 'forward',    // 支持中文前缀匹配
  resolution: 9,          // 搜索精度
  context: {
    depth: 2,             // 上下文深度，提升短语搜索质量
  },
};

class VaultSearchEngine {
  /** FlexSearch 索引 */
  private index: any;
  /** 文档元数据缓存 */
  private docMap: Map<string, { title: string; path: string; preview: string; wordCount: number; modifiedAt: string }> = new Map();
  /** 路径 → FlexSearch 文档 ID 的映射 */
  private pathToId: Map<string, number> = new Map();
  /** 自增文档 ID */
  private nextId: number = 1;
  private isInitialized = false;

  constructor() {
    this.index = new FlexSearch.Index(INDEX_OPTIONS);
  }

  /** 从 vault 目录构建索引（启动时调用） */
  async buildIndex(): Promise<void> {
    if (!vaultService.isReady()) {
      console.warn('[VaultSearch] 仓库未配置，跳过索引构建');
      return;
    }

    console.log('[VaultSearch] 开始构建索引...');
    const startTime = Date.now();

    // 清空旧索引
    this.index = new FlexSearch.Index(INDEX_OPTIONS);
    this.docMap.clear();
    this.pathToId.clear();
    this.nextId = 1;

    const vaultPath = vaultService.getVaultPath()!;
    const notes = this.walkMdFiles(vaultPath, '');

    // 冷启动优化：按修改时间排序，优先索引最近修改的文件
    notes.sort((a, b) => {
      try {
        const statA = fs.statSync(path.join(vaultPath, a));
        const statB = fs.statSync(path.join(vaultPath, b));
        return statB.mtimeMs - statA.mtimeMs;
      } catch {
        return 0;
      }
    });

    let indexedCount = 0;
    for (const notePath of notes) {
      try {
        this.indexNote(notePath);
        indexedCount++;
      } catch (err) {
        console.warn(`[VaultSearch] 索引失败: ${notePath}`, err);
      }
    }

    this.isInitialized = true;
    const elapsed = Date.now() - startTime;
    console.log(`[VaultSearch] 索引构建完成: ${indexedCount} 篇笔记, 耗时 ${elapsed}ms`);
  }

  /** 递归扫描目录下所有 .md 文件 */
  private walkMdFiles(dir: string, relativeTo: string): string[] {
    const results: string[] = [];

    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;

        const fullPath = path.join(dir, entry.name);
        const relPath = relativeTo ? `${relativeTo}/${entry.name}` : entry.name;

        if (entry.isDirectory()) {
          // 跳过特殊目录
          if (entry.name === '.obsidian' || entry.name === '.trash' || entry.name === 'node_modules') continue;
          results.push(...this.walkMdFiles(fullPath, relPath));
        } else if (entry.isFile() && entry.name.endsWith('.md')) {
          results.push(relPath.replace(/\\/g, '/'));
        }
      }
    } catch (err) {
      console.warn(`[VaultSearch] 扫描目录失败: ${dir}`, err);
    }

    return results;
  }

  /** 索引单篇笔记 */
  private indexNote(notePath: string): void {
    const content = vaultService.getNotePlainText(notePath);
    const fullPath = vaultService.resolvePath(notePath);
    let title = path.basename(notePath, '.md');
    // 元数据：读取失败时保持 0/空字符串，不影响索引本身
    let wordCount = 0;
    let modifiedAt = '';

    // 尝试从 frontmatter 获取标题，同时顺手取字数与修改时间（供搜索结果卡片展示）
    try {
      const rawContent = fs.readFileSync(fullPath, 'utf-8');
      const stat = fs.statSync(fullPath);
      const parsed = matter(rawContent);
      if (parsed.data.title) {
        title = parsed.data.title;
      }
      wordCount = parsed.content.replace(/\s+/g, '').length;
      modifiedAt = stat.mtime.toISOString();
    } catch {
      // 使用文件名作为标题
    }

    // 生成内容预览（前 200 字符）
    const preview = content.replace(/\n/g, ' ').substring(0, 200);

    // 如果已存在旧索引，先移除
    const oldId = this.pathToId.get(notePath);
    if (oldId !== undefined) {
      this.index.remove(oldId);
    }

    // 添加到索引
    const docId = this.nextId++;
    this.index.add(docId, `${title} ${content}`);
    this.docMap.set(String(docId), { title, path: notePath, preview, wordCount, modifiedAt });
    this.pathToId.set(notePath, docId);
  }

  /** 增量更新：单文件变更时调用 */
  async updateNote(notePath: string): Promise<void> {
    try {
      this.indexNote(notePath);
    } catch (err) {
      console.warn(`[VaultSearch] 更新索引失败: ${notePath}`, err);
    }
  }

  /** 增量删除：文件被删除时调用 */
  async removeNote(notePath: string): Promise<void> {
    const docId = this.pathToId.get(notePath);
    if (docId !== undefined) {
      this.index.remove(docId);
      this.docMap.delete(String(docId));
      this.pathToId.delete(notePath);
    }
  }

  /** 搜索笔记 */
  async search(query: string, limit: number = 10): Promise<VaultSearchResult[]> {
    if (!this.isInitialized) {
      return [];
    }

    try {
      // FlexSearch 搜索返回文档 ID 数组
      const results = this.index.search(query, { limit });

      return (results as number[])
        .map(id => {
          const doc = this.docMap.get(String(id));
          if (!doc) return null;
          // 预览围绕命中位置重新截取；读取失败时退回索引阶段保存的开头预览
          let preview = doc.preview;
          try {
            preview = buildSearchPreview(vaultService.getNotePlainText(doc.path), query);
          } catch {
            // 保持原预览，不影响搜索本身
          }
          return {
            path: doc.path,
            title: doc.title,
            preview,
            wordCount: doc.wordCount,
            modifiedAt: doc.modifiedAt,
            score: 1.0, // FlexSearch 不直接返回分数，统一设为 1.0
          };
        })
        .filter((r): r is VaultSearchResult => r !== null);
    } catch (err) {
      console.error('[VaultSearch] 搜索失败:', err);
      return [];
    }
  }

  /** 获取索引状态 */
  getStatus(): { isInitialized: boolean; docCount: number } {
    return {
      isInitialized: this.isInitialized,
      docCount: this.docMap.size,
    };
  }
}

// 导出单例
export const vaultSearchEngine = new VaultSearchEngine();
