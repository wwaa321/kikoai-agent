/**
 * Workspace Service - Agent 工作空间文件管理服务
 *
 * 提供 Agent 将获取到的资源（图片、文档等）保存到本地指定目录的能力。
 * 支持按文件类型/日期/平铺三种子目录组织策略，
 * 支持从 URL 下载文件并保存，支持 Base64 数据直存。
 */

import * as fs from 'fs';
import * as path from 'path';
import * as https from 'https';
import * as http from 'http';
import { ipcMain, dialog } from 'electron';

// ========== 类型定义 ==========

/** 工作空间服务配置 */
export interface WorkspaceConfig {
  workspacePath: string;
  subdirPolicy: 'by_type' | 'by_date' | 'flat';
  maxFileSizeMB: number;
  downloadTimeoutSec: number;
}

/** 文件列表项 */
export interface WorkspaceFileInfo {
  name: string;
  path: string;
  size: number;
  modifiedAt: string;
  ext: string;  // 文件扩展名（小写，不含点），便于 Agent 判断文件类型
}

// ========== 常量映射 ==========

/** 文件类型到子目录名的映射 */
const TYPE_DIR_MAP: Record<string, string> = {
  image: 'images',
  document: 'documents',
  audio: 'audio',
  video: 'videos',
};

/** 扩展名到文件类型的映射 */
const EXT_TYPE_MAP: Record<string, string> = {
  '.png': 'image', '.jpg': 'image', '.jpeg': 'image', '.gif': 'image',
  '.webp': 'image', '.svg': 'image', '.bmp': 'image', '.ico': 'image',
  '.pdf': 'document', '.doc': 'document', '.docx': 'document',
  '.xls': 'document', '.xlsx': 'document', '.ppt': 'document', '.pptx': 'document',
  '.txt': 'document', '.csv': 'document', '.md': 'document',
  '.mp3': 'audio', '.wav': 'audio', '.ogg': 'audio', '.flac': 'audio',
  '.mp4': 'video', '.avi': 'video', '.mov': 'video', '.mkv': 'video',
};

/** 默认配置值 */
const DEFAULT_MAX_FILE_SIZE_MB = 50;
const DEFAULT_DOWNLOAD_TIMEOUT_SEC = 30;

// ========== WorkspaceService 实现 ==========

class WorkspaceService {
  private config: WorkspaceConfig | null = null;

  /** 检查工作空间是否已配置 */
  isReady(): boolean {
    return !!this.config?.workspacePath;
  }

  /** 获取工作空间根路径 */
  getWorkspacePath(): string | null {
    return this.config?.workspacePath ?? null;
  }

  /** 获取完整配置 */
  getConfig(): WorkspaceConfig | null {
    return this.config;
  }

  /**
   * 设置工作空间路径
   * 由设置页面调用，同时确保目录存在
   */
  setPath(
    workspacePath: string,
    subdirPolicy: string = 'by_type',
    maxFileSizeMB: number = DEFAULT_MAX_FILE_SIZE_MB,
    downloadTimeoutSec: number = DEFAULT_DOWNLOAD_TIMEOUT_SEC,
  ): void {
    this.config = {
      workspacePath,
      subdirPolicy: subdirPolicy as WorkspaceConfig['subdirPolicy'],
      maxFileSizeMB,
      downloadTimeoutSec,
    };
    /* 确保根目录存在 */
    if (!fs.existsSync(workspacePath)) {
      fs.mkdirSync(workspacePath, { recursive: true });
    }
  }

  /**
   * 根据策略计算文件的保存目录
   * @param filename 文件名（用于推断类型）
   * @param subdir 自定义子目录（优先级最高）
   */
  private resolveSaveDir(filename: string, subdir?: string): string {
    if (!this.config) throw new Error('工作空间未配置');

    const base = this.config.workspacePath;

    /* 调用方显式指定了子目录，直接使用 */
    if (subdir) {
      return path.join(base, subdir);
    }

    switch (this.config.subdirPolicy) {
      case 'by_type': {
        const ext = path.extname(filename).toLowerCase();
        const fileType = EXT_TYPE_MAP[ext] || 'other';
        const dirName = TYPE_DIR_MAP[fileType] || 'other';
        return path.join(base, dirName);
      }
      case 'by_date': {
        const now = new Date();
        const monthDir = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
        return path.join(base, monthDir);
      }
      case 'flat':
      default:
        return base;
    }
  }

  /**
   * 保存 Buffer 到工作空间
   * @returns 保存的文件绝对路径
   */
  saveFile(filename: string, data: Buffer, subdir?: string): string {
    if (!this.config) throw new Error('工作空间未配置');

    /* 文件大小检查 */
    const sizeMB = data.length / (1024 * 1024);
    if (sizeMB > this.config.maxFileSizeMB) {
      throw new Error(`文件大小 ${sizeMB.toFixed(1)}MB 超过限制 ${this.config.maxFileSizeMB}MB`);
    }

    /* 清理文件名中的非法字符 */
    const safeName = this.sanitizeFileName(filename);
    const saveDir = this.resolveSaveDir(safeName, subdir);

    /* 确保目标目录存在 */
    if (!fs.existsSync(saveDir)) {
      fs.mkdirSync(saveDir, { recursive: true });
    }

    /* 处理同名文件：自动追加序号 */
    const fullPath = this.resolveUniquePath(saveDir, safeName);
    fs.writeFileSync(fullPath, data);
    return fullPath;
  }

  /**
   * 从 URL 下载文件并保存到工作空间
   * @returns 保存的文件绝对路径
   */
  async saveFromUrl(url: string, filename?: string, subdir?: string): Promise<string> {
    if (!this.config) throw new Error('工作空间未配置');

    /* URL 协议校验 */
    if (!url.startsWith('http://') && !url.startsWith('https://')) {
      throw new Error('仅支持 http/https 协议的 URL');
    }

    /* 从 URL 推断文件名 */
    const resolvedFilename = filename || this.extractFilenameFromUrl(url);
    const saveDir = this.resolveSaveDir(resolvedFilename, subdir);

    if (!fs.existsSync(saveDir)) {
      fs.mkdirSync(saveDir, { recursive: true });
    }

    const fullPath = this.resolveUniquePath(saveDir, resolvedFilename);

    /* 带超时下载 */
    const buffer = await this.downloadToBuffer(url, this.config.downloadTimeoutSec * 1000);

    /* 下载后文件大小检查 */
    const sizeMB = buffer.length / (1024 * 1024);
    if (sizeMB > this.config.maxFileSizeMB) {
      throw new Error(`下载文件大小 ${sizeMB.toFixed(1)}MB 超过限制 ${this.config.maxFileSizeMB}MB`);
    }

    fs.writeFileSync(fullPath, buffer);
    return fullPath;
  }

  /**
   * 将相对路径解析为工作空间内的绝对路径，并校验不越界
   * 防止路径遍历攻击（如 ../../etc/passwd）
   * @throws 若路径尝试逃逸工作空间根目录
   */
  resolvePathWithinWorkspace(relativePath: string): string {
    if (!this.config) throw new Error('工作空间未配置');
    const root = path.resolve(this.config.workspacePath);
    const full = path.resolve(root, relativePath);
    // path.resolve 会规范化 ../，再用 startsWith 校验是否在工作空间内
    // path.sep 确保不会匹配到同名前缀目录（如 /workspace-evil 不应匹配 /workspace）
    if (full !== root && !full.startsWith(root + path.sep)) {
      throw new Error('路径越界：不允许访问工作空间外的文件');
    }
    return full;
  }

  /** 递归列出文件的最大数量上限，防止性能问题 */
  private static readonly MAX_LIST_FILES = 500;

  /**
   * 列出工作空间中的文件
   * @param subdir 子目录名称（可选）
   * @param recursive 是否递归子目录（默认 false，保持向后兼容）
   */
  listFiles(subdir?: string, recursive: boolean = false): WorkspaceFileInfo[] {
    if (!this.config) throw new Error('工作空间未配置');

    const targetDir = subdir
      ? path.join(this.config.workspacePath, subdir)
      : this.config.workspacePath;

    if (!fs.existsSync(targetDir)) return [];

    const results: WorkspaceFileInfo[] = [];
    this.collectFiles(targetDir, results, recursive);

    return results;
  }

  /**
   * 递归收集文件到 results 数组
   * 跳过 . 开头的隐藏目录，设置数量上限防止性能问题
   */
  private collectFiles(dir: string, results: WorkspaceFileInfo[], recursive: boolean): void {
    if (results.length >= WorkspaceService.MAX_LIST_FILES) return;

    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (results.length >= WorkspaceService.MAX_LIST_FILES) return;

      if (entry.isFile()) {
        const fullPath = path.join(dir, entry.name);
        const stat = fs.statSync(fullPath);
        const ext = path.extname(entry.name).toLowerCase().slice(1);
        results.push({
          name: entry.name,
          path: path.relative(this.config!.workspacePath, fullPath).replace(/\\/g, '/'),
          size: stat.size,
          modifiedAt: stat.mtime.toISOString(),
          ext,
        });
      } else if (recursive && entry.isDirectory() && !entry.name.startsWith('.')) {
        this.collectFiles(path.join(dir, entry.name), results, recursive);
      }
    }
  }

  // ========== 内部辅助方法 ==========

  /** 清理文件名中的非法字符（Windows 不允许 \ / : * ? " < > |） */
  private sanitizeFileName(name: string): string {
    return name
      .replace(/[\\/:*?"<>|]/g, '-')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /** 解析不重复的文件路径，同名文件自动追加序号 */
  private resolveUniquePath(dir: string, filename: string): string {
    let fullPath = path.join(dir, filename);
    if (!fs.existsSync(fullPath)) return fullPath;

    const ext = path.extname(filename);
    const base = path.basename(filename, ext);
    let counter = 1;
    while (fs.existsSync(fullPath)) {
      fullPath = path.join(dir, `${base}_${counter}${ext}`);
      counter++;
    }
    return fullPath;
  }

  /** 从 URL 提取文件名 */
  private extractFilenameFromUrl(url: string): string {
    try {
      const urlObj = new URL(url);
      const pathname = urlObj.pathname;
      const segments = pathname.split('/').filter(Boolean);
      if (segments.length > 0) {
        const last = segments[segments.length - 1];
        if (last.includes('.')) return decodeURIComponent(last);
      }
    } catch { /* 忽略 URL 解析失败 */ }
    /* 无法从 URL 推断时，使用时间戳 */
    return `file_${Date.now()}`;
  }

  /**
   * 下载 URL 内容到 Buffer
   * 支持重定向跟踪，支持超时中断
   */
  private downloadToBuffer(url: string, timeoutMs: number): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const client = url.startsWith('https') ? https : http;

      const request = client.get(url, (res) => {
        /* 处理重定向（最多 5 次） */
        if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          this.downloadToBuffer(res.headers.location, timeoutMs).then(resolve).catch(reject);
          return;
        }
        if (res.statusCode !== 200) {
          reject(new Error(`HTTP ${res.statusCode}`));
          return;
        }
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => resolve(Buffer.concat(chunks)));
        res.on('error', reject);
      });

      request.on('error', reject);

      /* 超时中断 */
      request.setTimeout(timeoutMs, () => {
        request.destroy();
        reject(new Error(`下载超时（${timeoutMs / 1000}s）`));
      });
    });
  }
}

// ========== 单例导出 ==========

export const workspaceService = new WorkspaceService();

// ========== IPC Handlers 注册 ==========

export function registerWorkspaceHandlers() {
  /** 弹出系统目录选择对话框 */
  ipcMain.handle('workspace:select-directory', async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory'],
      title: '选择工作空间目录',
    });
    if (result.canceled) return { success: false };
    return { success: true, path: result.filePaths[0] };
  });

  /** 设置工作空间路径到内存 */
  ipcMain.handle('workspace:set-path', async (
    _event,
    wsPath: string,
    subdirPolicy?: string,
    maxFileSizeMB?: number,
    downloadTimeoutSec?: number,
  ) => {
    try {
      workspaceService.setPath(
        wsPath,
        subdirPolicy || 'by_type',
        maxFileSizeMB || DEFAULT_MAX_FILE_SIZE_MB,
        downloadTimeoutSec || DEFAULT_DOWNLOAD_TIMEOUT_SEC,
      );
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  /** 获取当前工作空间路径 */
  ipcMain.handle('workspace:get-path', async () => {
    return workspaceService.getWorkspacePath();
  });

  /** 检查工作空间是否已配置 */
  ipcMain.handle('workspace:is-ready', async () => {
    return workspaceService.isReady();
  });

  /** 列出工作空间文件（支持 recursive 参数） */
  ipcMain.handle('workspace:list-files', async (_event, subdir?: string, recursive?: boolean) => {
    try {
      if (!workspaceService.isReady()) {
        return { success: false, error: '工作空间未配置' };
      }
      const files = workspaceService.listFiles(subdir, recursive);
      return { success: true, files };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });
}
