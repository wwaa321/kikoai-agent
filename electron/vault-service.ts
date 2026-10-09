/**
 * Vault Service - 笔记仓库核心服务
 *
 * 替代原 obsidian-cli.ts，直接通过 Node.js fs 模块操作本地 Markdown 文件，
 * 摆脱对 Obsidian CLI 及运行时环境的强依赖。
 */

import * as fs from 'fs';
import * as path from 'path';
import matter from 'gray-matter';
import { ipcMain, dialog, BrowserWindow } from 'electron';
// 复用 vault-image-service 的图片处理能力（压缩/复制/保存剪贴板/路径解析）
import {
  insertImage as vaultInsertImage,
  saveClipboardImage as vaultSaveClipboardImage,
  setAttachmentsFolder as vaultSetAttachmentsFolder,
  getAttachmentsFolder as vaultGetAttachmentsFolder,
} from './vault-image-service';

// ========== 类型定义 ==========

/** 笔记元数据（不含正文） */
export interface NoteMeta {
  title: string;
  path: string;         // 相对于 vault 根目录的路径，使用 / 分隔符
  tags: string[];
  aliases: string[];
  wordCount: number;
  modifiedAt: string;   // ISO 时间戳
  createdAt: string;
}

/** 笔记完整内容 */
export interface NoteContent extends NoteMeta {
  content: string;      // Markdown 正文（不含 YAML frontmatter）
  rawContent: string;   // 原始完整内容（含 YAML frontmatter）
  frontmatter: Record<string, any>;
}

/** Vault 服务配置 */
export interface VaultConfig {
  vaultPath: string;    // 笔记仓库根目录的绝对路径
  kikoFolder: string;   // KikoAI 默认子目录，默认 'KikoAI'
}

/** 搜索结果项 */
export interface SearchResult {
  path: string;
  title: string;
  preview: string;
  score: number;
}

// ========== Vault Service 实现 ==========

class VaultService {
  private config: VaultConfig | null = null;

  /** 清理文件名中的非法字符（Windows 不允许 \ / : * ? " < > |） */
  private sanitizeFileName(name: string): string {
    return name
      .replace(/[\\/:*?"<>|]/g, '-')   // Windows 非法字符替换为连字符
      .replace(/\s+/g, ' ')            // 多空格合并
      .trim();
  }

  /** 带重试的文件写入（防止文件被其他进程临时锁定导致 EPERM） */
  private writeFileWithRetry(fullPath: string, content: string, retries: number = 3): void {
    for (let attempt = 1; attempt <= retries; attempt++) {
      try {
        fs.writeFileSync(fullPath, content, 'utf-8');
        return;
      } catch (err: any) {
        if (err.code === 'EPERM' || err.code === 'EBUSY') {
          if (attempt < retries) {
            // 等待 200ms 后重试
            const waitUntil = Date.now() + 200;
            while (Date.now() < waitUntil) { /* busy wait */ }
            continue;
          }
        }
        throw err;
      }
    }
  }

  /** 设置仓库路径（由设置页面调用） */
  setVaultPath(vaultPath: string, kikoFolder: string = 'KikoAI'): void {
    this.config = { vaultPath, kikoFolder };
    /* 确保仓库根目录存在（引导向导的"默认建议路径"此时尚未创建；
       与 workspace-service.setPath 的既有模式保持一致。
       创建失败（如盘符不存在/权限不足）由调用方 handler 的 try/catch 兜底） */
    if (!fs.existsSync(vaultPath)) {
      fs.mkdirSync(vaultPath, { recursive: true });
    }
  }

  /** 获取当前仓库路径 */
  getVaultPath(): string | null {
    return this.config?.vaultPath || null;
  }

  /** 获取 KikoAI 子目录名 */
  getKikoFolder(): string {
    return this.config?.kikoFolder || 'KikoAI';
  }

  /** 检查仓库是否已配置且目录存在 */
  isReady(): boolean {
    return !!this.config?.vaultPath && fs.existsSync(this.config.vaultPath);
  }

  /** 将相对路径解析为绝对路径 */
  resolvePath(notePath: string): string {
    if (!this.config) throw new Error('笔记仓库未配置');
    return path.join(this.config.vaultPath, notePath);
  }

  /** 将绝对路径转换为相对路径 */
  relativePath(fullPath: string): string {
    if (!this.config) throw new Error('笔记仓库未配置');
    return path.relative(this.config.vaultPath, fullPath).replace(/\\/g, '/');
  }

  // ---- 读取操作 ----

  /** 读取笔记完整内容 */
  readNote(notePath: string): NoteContent {
    const fullPath = this.resolvePath(notePath);
    if (!fs.existsSync(fullPath)) {
      throw new Error(`笔记不存在: ${notePath}`);
    }

    const rawContent = fs.readFileSync(fullPath, 'utf-8');
    const stat = fs.statSync(fullPath);
    const parsed = matter(rawContent);

    // 从 frontmatter 提取标签和别名
    const tags: string[] = Array.isArray(parsed.data.tags)
      ? parsed.data.tags
      : (typeof parsed.data.tags === 'string' ? parsed.data.tags.split(',').map((t: string) => t.trim()) : []);
    const aliases: string[] = Array.isArray(parsed.data.aliases)
      ? parsed.data.aliases
      : (typeof parsed.data.aliases === 'string' ? parsed.data.aliases.split(',').map((a: string) => a.trim()) : []);

    // 标题优先级：frontmatter.title > 文件名
    const title = parsed.data.title || path.basename(notePath, '.md');

    // 字数统计（纯文本，去除空白）
    const plainText = parsed.content.replace(/\s+/g, '');
    const wordCount = plainText.length;

    return {
      title,
      path: notePath.replace(/\\/g, '/'),
      tags,
      aliases,
      wordCount,
      modifiedAt: stat.mtime.toISOString(),
      createdAt: stat.birthtime.toISOString(),
      content: parsed.content,
      rawContent,
      frontmatter: parsed.data,
    };
  }

  /** 列出指定目录下的所有 .md 文件 */
  listNotes(folderPath?: string, shallow: boolean = false): NoteMeta[] {
    if (!this.isReady()) return [];

    const targetDir = folderPath
      ? this.resolvePath(folderPath)
      : this.config!.vaultPath;

    if (!fs.existsSync(targetDir)) return [];

    const notes: NoteMeta[] = [];

    const addNoteEntry = (fullPath: string, relPath: string) => {
      try {
        const stat = fs.statSync(fullPath);
        // 快速读取 frontmatter 获取元数据
        const rawContent = fs.readFileSync(fullPath, 'utf-8');
        const parsed = matter(rawContent);
        const tags: string[] = Array.isArray(parsed.data.tags)
          ? parsed.data.tags
          : (typeof parsed.data.tags === 'string' ? parsed.data.tags.split(',').map((t: string) => t.trim()) : []);
        const title = parsed.data.title || path.basename(fullPath, '.md');
        const plainText = parsed.content.replace(/\s+/g, '');
        const wordCount = plainText.length;

        notes.push({
          title,
          path: relPath.replace(/\\/g, '/'),
          tags,
          aliases: [],
          wordCount,
          modifiedAt: stat.mtime.toISOString(),
          createdAt: stat.birthtime.toISOString(),
        });
      } catch (err) {
        // 跳过无法解析的文件
        console.warn(`[VaultService] 跳过无法解析的文件: ${relPath}`, err);
      }
    };

    if (folderPath || shallow) {
      // 指定文件夹或浅层模式时，只列出该目录直属的 .md 文件（不递归子目录）
      const entries = fs.readdirSync(targetDir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
        const relPath = folderPath ? `${folderPath}/${entry.name}` : entry.name;
        addNoteEntry(path.join(targetDir, entry.name), relPath);
      }
    } else {
      // 未指定文件夹时，递归列出所有笔记
      const walkDir = (dir: string, relativeTo: string) => {
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.name.startsWith('.')) continue;
          const fullPath = path.join(dir, entry.name);
          const relPath = relativeTo ? `${relativeTo}/${entry.name}` : entry.name;

          if (entry.isDirectory()) {
            walkDir(fullPath, relPath);
          } else if (entry.isFile() && entry.name.endsWith('.md')) {
            addNoteEntry(fullPath, relPath);
          }
        }
      };
      walkDir(targetDir, '');
    }

    return notes.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
  }

  /** 列出所有子目录 */
  listFolders(): string[] {
    if (!this.isReady()) return [];

    const result: string[] = [];

    const walk = (dir: string, relativeTo: string) => {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        if (entry.isDirectory()) {
          const relPath = relativeTo ? `${relativeTo}/${entry.name}` : entry.name;
          result.push(relPath);
          walk(path.join(dir, entry.name), relPath);
        }
      }
    };

    walk(this.config!.vaultPath, '');
    return result.sort();
  }

  /** 根据标题查找笔记路径（用于 wikilink 等标题引用场景） */
  findNoteByTitle(title: string): string | null {
    if (!this.isReady()) return null;
    const allNotes = this.listNotes();
    // 优先精确匹配标题
    const exact = allNotes.find(n => n.title === title);
    if (exact) return exact.path;
    // 其次匹配文件名（不含扩展名）
    const byName = allNotes.find(n => path.basename(n.path, '.md') === title);
    if (byName) return byName.path;
    // 最后模糊匹配标题包含
    const fuzzy = allNotes.find(n => n.title.includes(title) || title.includes(n.title));
    if (fuzzy) return fuzzy.path;
    return null;
  }

  /** 获取笔记的纯文本内容（用于搜索索引） */
  getNotePlainText(notePath: string): string {
    const fullPath = this.resolvePath(notePath);
    if (!fs.existsSync(fullPath)) return '';
    const rawContent = fs.readFileSync(fullPath, 'utf-8');
    const parsed = matter(rawContent);
    return parsed.content;
  }

  // ---- 写入操作 ----

  /** 创建新笔记 */
  createNote(title: string, content: string, folder?: string): string {
    if (!this.isReady()) throw new Error('笔记仓库未配置');

    // 确定保存目录
    const targetFolder = folder || this.config!.kikoFolder;
    // 清理文件名中的非法字符
    const safeTitle = this.sanitizeFileName(title);
    const noteFileName = safeTitle.endsWith('.md') ? safeTitle : `${safeTitle}.md`;
    const notePath = `${targetFolder}/${noteFileName}`;
    const fullPath = this.resolvePath(notePath);

    // 确保目录存在
    const dir = path.dirname(fullPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    // 如果文件已存在，追加数字后缀
    let finalPath = notePath;
    let finalFullPath = fullPath;
    let counter = 1;
    while (fs.existsSync(finalFullPath)) {
      const altFileName = `${safeTitle} ${counter}.md`;
      finalPath = `${targetFolder}/${altFileName}`;
      finalFullPath = this.resolvePath(finalPath);
      counter++;
    }

    // 写入文件（带重试，防止文件被临时锁定）
    this.writeFileWithRetry(finalFullPath, content);
    return finalPath.replace(/\\/g, '/');
  }

  /** 追加内容到笔记末尾 */
  appendToNote(notePath: string, content: string): void {
    const fullPath = this.resolvePath(notePath);
    if (!fs.existsSync(fullPath)) {
      throw new Error(`笔记不存在: ${notePath}`);
    }

    const existing = fs.readFileSync(fullPath, 'utf-8');
    // 确保追加内容前有换行
    const separator = existing.endsWith('\n') ? '' : '\n';
    this.writeFileWithRetry(fullPath, existing + separator + content);
  }

  /** 保存笔记（全量覆盖，含 frontmatter 处理） */
  saveNote(notePath: string, content: string, frontmatter?: Record<string, any>): void {
    const fullPath = this.resolvePath(notePath);
    const dir = path.dirname(fullPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    let finalContent = content;

    // 如果提供了 frontmatter，使用 gray-matter 序列化
    if (frontmatter && Object.keys(frontmatter).length > 0) {
      finalContent = matter.stringify(content, frontmatter);
    }

    this.writeFileWithRetry(fullPath, finalContent);
  }

  /** 删除笔记 */
  deleteNote(notePath: string): void {
    const fullPath = this.resolvePath(notePath);
    if (!fs.existsSync(fullPath)) {
      throw new Error(`笔记不存在: ${notePath}`);
    }
    fs.unlinkSync(fullPath);
  }

  /** 移动/重命名笔记 */
  moveNote(oldPath: string, newPath: string): void {
    const fullOldPath = this.resolvePath(oldPath);
    const fullNewPath = this.resolvePath(newPath);

    if (!fs.existsSync(fullOldPath)) {
      throw new Error(`源笔记不存在: ${oldPath}`);
    }

    // 确保目标目录存在
    const dir = path.dirname(fullNewPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    fs.renameSync(fullOldPath, fullNewPath);
  }

  /** 创建文件夹 */
  createFolder(folderPath: string): string {
    if (!this.isReady()) throw new Error('笔记仓库未配置');
    // 拆分路径后对每段分别 sanitize，保留路径分隔符
    // 修复：原实现对整个路径 sanitize 会把 / 替换成 -，导致子目录被扁平化到根目录
    const parts = folderPath.split('/').map(p => this.sanitizeFileName(p)).filter(Boolean);
    if (parts.length === 0) throw new Error('文件夹名称不能为空');
    const safeName = parts.join('/');
    const fullPath = this.resolvePath(safeName);
    // 安全检查：确保路径在仓库内，防止 ../ 目录穿越
    const vaultPath = path.resolve(this.config!.vaultPath);
    const resolvedPath = path.resolve(fullPath);
    if (!resolvedPath.startsWith(vaultPath)) {
      throw new Error('不允许在仓库外创建文件夹');
    }
    if (fs.existsSync(fullPath)) {
      throw new Error(`文件夹已存在: ${safeName}`);
    }
    fs.mkdirSync(fullPath, { recursive: true });
    return safeName;
  }

  /** 删除文件夹（递归删除） */
  deleteFolder(folderPath: string): void {
    if (!this.isReady()) throw new Error('笔记仓库未配置');
    const fullPath = this.resolvePath(folderPath);
    if (!fs.existsSync(fullPath)) {
      throw new Error(`文件夹不存在: ${folderPath}`);
    }
    // 安全检查：确保路径在仓库内
    const vaultPath = path.resolve(this.config!.vaultPath);
    const resolvedPath = path.resolve(fullPath);
    if (!resolvedPath.startsWith(vaultPath)) {
      throw new Error('不允许删除仓库外的文件夹');
    }
    fs.rmSync(fullPath, { recursive: true, force: true });
  }

  /** 重命名文件夹 */
  renameFolder(oldPath: string, newName: string): string {
    if (!this.isReady()) throw new Error('笔记仓库未配置');
    const safeNewName = this.sanitizeFileName(newName);
    if (!safeNewName) throw new Error('文件夹名称不能为空');

    const fullOldPath = this.resolvePath(oldPath);
    if (!fs.existsSync(fullOldPath)) {
      throw new Error(`文件夹不存在: ${oldPath}`);
    }

    // 计算新路径：保持父目录不变，只替换最后一段
    const parentDir = path.dirname(oldPath);
    const newPath = parentDir === '.' ? safeNewName : `${parentDir}/${safeNewName}`;
    const fullNewPath = this.resolvePath(newPath);

    if (fs.existsSync(fullNewPath)) {
      throw new Error(`目标文件夹已存在: ${newPath}`);
    }

    fs.renameSync(fullOldPath, fullNewPath);
    return newPath;
  }

  // ---- 安全机制 ----

  /** 检查文件是否在读取后被外部修改（mtime 校验） */
  checkConcurrentEdit(notePath: string, readTimestamp: string): boolean {
    const fullPath = this.resolvePath(notePath);
    if (!fs.existsSync(fullPath)) return true;

    const stat = fs.statSync(fullPath);
    const currentMtime = stat.mtime.toISOString();
    // 如果当前 mtime 晚于读取时间戳，说明文件已被外部修改
    return currentMtime > readTimestamp;
  }

  // ---- YAML Frontmatter 操作 ----

  /** 更新笔记的 frontmatter 字段（安全修改） */
  updateFrontmatter(notePath: string, updates: Record<string, any>): void {
    const fullPath = this.resolvePath(notePath);
    if (!fs.existsSync(fullPath)) {
      throw new Error(`笔记不存在: ${notePath}`);
    }

    const rawContent = fs.readFileSync(fullPath, 'utf-8');
    const parsed = matter(rawContent);

    // 合并更新
    const mergedData = { ...parsed.data, ...updates };
    const newContent = matter.stringify(parsed.content, mergedData);

    fs.writeFileSync(fullPath, newContent, 'utf-8');
  }

  /** 获取笔记的 frontmatter */
  getFrontmatter(notePath: string): Record<string, any> {
    const fullPath = this.resolvePath(notePath);
    if (!fs.existsSync(fullPath)) {
      throw new Error(`笔记不存在: ${notePath}`);
    }

    const rawContent = fs.readFileSync(fullPath, 'utf-8');
    const parsed = matter(rawContent);
    return parsed.data;
  }

  /** 获取文件的修改时间戳（用于并发检测） */
  getModifiedTimestamp(notePath: string): string | null {
    const fullPath = this.resolvePath(notePath);
    if (!fs.existsSync(fullPath)) return null;
    return fs.statSync(fullPath).mtime.toISOString();
  }
}

// 导出单例
export const vaultService = new VaultService();

// ========== IPC Handler 注册 ==========

export function registerVaultHandlers() {
  // 选择目录
  ipcMain.handle('vault:select-directory', async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory'],
      title: '选择笔记仓库目录',
    });
    if (result.canceled) return { success: false };
    return { success: true, path: result.filePaths[0] };
  });

  // 设置仓库路径
  ipcMain.handle('vault:set-vault-path', async (_event, vaultPath: string, kikoFolder?: string) => {
    try {
      vaultService.setVaultPath(vaultPath, kikoFolder || 'KikoAI');
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 获取仓库状态
  ipcMain.handle('vault:get-status', async () => {
    const vaultPath = vaultService.getVaultPath();
    if (!vaultPath) {
      return { success: true, configured: false };
    }

    const exists = fs.existsSync(vaultPath);
    if (!exists) {
      return { success: true, configured: true, valid: false, vaultPath };
    }

    // 快速统计笔记数量
    let noteCount = 0;
    try {
      const notes = vaultService.listNotes();
      noteCount = notes.length;
    } catch {
      // 忽略统计错误
    }

    return {
      success: true,
      configured: true,
      valid: true,
      vaultPath,
      noteCount,
      kikoFolder: vaultService.getKikoFolder(),
    };
  });

  // 获取仓库路径
  ipcMain.handle('vault:get-vault-path', async () => {
    return vaultService.getVaultPath();
  });

  // 检查仓库是否就绪
  ipcMain.handle('vault:is-ready', async () => {
    return vaultService.isReady();
  });

  // 读取笔记
  ipcMain.handle('vault:read-note', async (_event, notePath: string) => {
    try {
      if (!vaultService.isReady()) {
        return { success: false, error: '笔记仓库未配置' };
      }
      const note = vaultService.readNote(notePath);
      return { success: true, data: note };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 列出目录
  ipcMain.handle('vault:list-folders', async () => {
    try {
      if (!vaultService.isReady()) {
        return { success: false, error: '笔记仓库未配置' };
      }
      const folders = vaultService.listFolders();
      return { success: true, folders };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 根据标题查找笔记路径
  ipcMain.handle('vault:find-by-title', async (_event, title: string) => {
    try {
      if (!vaultService.isReady()) {
        return { success: false, error: '笔记仓库未配置' };
      }
      const notePath = vaultService.findNoteByTitle(title);
      return { success: true, path: notePath };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 列出笔记
  ipcMain.handle('vault:list-notes', async (_event, folder?: string, shallow?: boolean) => {
    try {
      if (!vaultService.isReady()) {
        return { success: false, error: '笔记仓库未配置' };
      }
      const notes = vaultService.listNotes(folder, shallow);
      return { success: true, notes };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 创建笔记
  ipcMain.handle('vault:create-note', async (_event, title: string, content: string, folder?: string) => {
    try {
      if (!vaultService.isReady()) {
        return { success: false, error: '笔记仓库未配置' };
      }
      const notePath = vaultService.createNote(title, content, folder);
      return { success: true, path: notePath };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 保存笔记
  ipcMain.handle('vault:save-note', async (_event, notePath: string, content: string) => {
    try {
      if (!vaultService.isReady()) {
        return { success: false, error: '笔记仓库未配置' };
      }
      vaultService.saveNote(notePath, content);
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 追加内容
  ipcMain.handle('vault:append-to-note', async (_event, notePath: string, content: string) => {
    try {
      if (!vaultService.isReady()) {
        return { success: false, error: '笔记仓库未配置' };
      }
      vaultService.appendToNote(notePath, content);
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 删除笔记
  ipcMain.handle('vault:delete-note', async (_event, notePath: string) => {
    try {
      if (!vaultService.isReady()) {
        return { success: false, error: '笔记仓库未配置' };
      }
      vaultService.deleteNote(notePath);
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 移动笔记
  ipcMain.handle('vault:move-note', async (_event, oldPath: string, newPath: string) => {
    try {
      if (!vaultService.isReady()) {
        return { success: false, error: '笔记仓库未配置' };
      }
      vaultService.moveNote(oldPath, newPath);
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 创建文件夹
  ipcMain.handle('vault:create-folder', async (_event, folderPath: string) => {
    try {
      if (!vaultService.isReady()) {
        return { success: false, error: '笔记仓库未配置' };
      }
      const result = vaultService.createFolder(folderPath);
      return { success: true, path: result };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 删除文件夹
  ipcMain.handle('vault:delete-folder', async (_event, folderPath: string) => {
    try {
      if (!vaultService.isReady()) {
        return { success: false, error: '笔记仓库未配置' };
      }
      vaultService.deleteFolder(folderPath);
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 重命名文件夹
  ipcMain.handle('vault:rename-folder', async (_event, oldPath: string, newName: string) => {
    try {
      if (!vaultService.isReady()) {
        return { success: false, error: '笔记仓库未配置' };
      }
      const newPath = vaultService.renameFolder(oldPath, newName);
      return { success: true, newPath };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 搜索笔记：优先走 FlexSearch 全文检索，未命中时 fallback 到标题匹配
  ipcMain.handle('vault:search', async (_event, query: string, limit?: number) => {
    try {
      if (!vaultService.isReady()) {
        return { success: false, error: '笔记仓库未配置' };
      }

      const maxResults = limit || 300;

      // 优先使用 FlexSearch 全文检索（索引已含正文 200 字预览）
      // 与 vault:search-status / vault:rebuild-index 一致采用动态导入
      const { vaultSearchEngine: searchEngine } = await import('./vault-search');
      let results = await searchEngine.search(query, maxResults);

      // FlexSearch 未命中（索引未初始化或无匹配）时，fallback 到标题匹配
      // 标题 fallback 无正文预览，preview 字段留空
      if (results.length === 0) {
        const allNotes = vaultService.listNotes();
        const lowerQuery = query.toLowerCase();
        results = allNotes
          .filter(n => n.title.toLowerCase().includes(lowerQuery))
          .slice(0, maxResults)
          .map(n => ({
            path: n.path,
            title: n.title,
            preview: '',
            score: n.title.toLowerCase() === lowerQuery ? 1.0 : 0.8,
          }));
      }

      return { success: true, results };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 搜索并打开（用于 wikilink 点击）
  ipcMain.handle('vault:search-and-open', async (_event, title: string) => {
    try {
      if (!vaultService.isReady()) {
        return { success: false, error: '笔记仓库未配置' };
      }

      // 精确匹配标题
      const allNotes = vaultService.listNotes();
      const exactMatch = allNotes.find(n => n.title === title || n.path === `${title}.md`);

      if (exactMatch) {
        const note = vaultService.readNote(exactMatch.path);
        return { success: true, data: note };
      }

      // 模糊匹配
      const lowerTitle = title.toLowerCase();
      const fuzzyMatch = allNotes.find(n =>
        n.title.toLowerCase().includes(lowerTitle) ||
        n.path.toLowerCase().includes(lowerTitle)
      );

      if (fuzzyMatch) {
        const note = vaultService.readNote(fuzzyMatch.path);
        return { success: true, data: note };
      }

      return { success: false, error: `未找到笔记: ${title}` };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 更新 frontmatter
  ipcMain.handle('vault:update-frontmatter', async (_event, notePath: string, updates: Record<string, any>) => {
    try {
      if (!vaultService.isReady()) {
        return { success: false, error: '笔记仓库未配置' };
      }
      vaultService.updateFrontmatter(notePath, updates);
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 获取 frontmatter
  ipcMain.handle('vault:get-frontmatter', async (_event, notePath: string) => {
    try {
      if (!vaultService.isReady()) {
        return { success: false, error: '笔记仓库未配置' };
      }
      const frontmatter = vaultService.getFrontmatter(notePath);
      return { success: true, data: frontmatter };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 获取文件修改时间戳（用于并发检测）
  ipcMain.handle('vault:get-modified-timestamp', async (_event, notePath: string) => {
    try {
      if (!vaultService.isReady()) {
        return { success: false, error: '笔记仓库未配置' };
      }
      const timestamp = vaultService.getModifiedTimestamp(notePath);
      return { success: true, timestamp };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 检查并发编辑
  ipcMain.handle('vault:check-concurrent-edit', async (_event, notePath: string, readTimestamp: string) => {
    try {
      if (!vaultService.isReady()) {
        return { success: false, error: '笔记仓库未配置' };
      }
      const isModified = vaultService.checkConcurrentEdit(notePath, readTimestamp);
      return { success: true, isModified };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 获取搜索索引状态
  ipcMain.handle('vault:search-status', async () => {
    const { vaultSearchEngine: searchEngine } = await import('./vault-search');
    return searchEngine.getStatus();
  });

  // 重建搜索索引
  ipcMain.handle('vault:rebuild-index', async () => {
    try {
      const { vaultSearchEngine: searchEngine } = await import('./vault-search');
      await searchEngine.buildIndex();
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // ---- 图片附件相关 IPC ----

  /**
   * 选择外部图片并插入到 vault：
   * 1. 弹出系统图片选择对话框（单选）
   * 2. 调用 vault-image-service.insertImage 压缩并复制到 attachments 目录
   * 3. 返回相对路径供渲染进程写入 markdown
   */
  ipcMain.handle('vault:select-and-insert-image', async () => {
    try {
      if (!vaultService.isReady()) {
        return { success: false, error: '笔记仓库未配置' };
      }

      // 弹出图片选择对话框（与 attachment:select-images 风格一致，但仅允许单选）
      const result = await dialog.showOpenDialog({
        properties: ['openFile'],
        title: '选择要插入的图片',
        filters: [
          { name: '图片', extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp'] },
        ],
      });

      if (result.canceled || result.filePaths.length === 0) {
        return { success: false, canceled: true };
      }

      // 调用 vault-image-service 完成压缩 + 复制
      const relPath = await vaultInsertImage(result.filePaths[0]);
      return { success: true, path: relPath };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  /**
   * 保存剪贴板粘贴的 base64 图片到 attachments 目录
   * @param base64 不含 data: 前缀的纯 base64 字符串
   * @param format 图片格式（如 'png'），默认 'png'
   */
  ipcMain.handle('vault:save-clipboard-image', async (_event, base64: string, format?: string) => {
    try {
      if (!vaultService.isReady()) {
        return { success: false, error: '笔记仓库未配置' };
      }
      const relPath = await vaultSaveClipboardImage(base64, format || 'png');
      return { success: true, path: relPath };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  /**
   * 设置附件目录名（仅同步内存值，持久化由 Settings 模块负责写入 app_settings）
   * @param folder 目录名，如 'attachments'
   */
  ipcMain.handle('vault:set-attachments-folder', async (_event, folder: string) => {
    try {
      vaultSetAttachmentsFolder(folder);
      return { success: true, folder: vaultGetAttachmentsFolder() };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });
}
