/**
 * Attachment Service - 对话附件解析服务
 *
 * 负责将用户上传的文档（md/pdf/docx/txt/csv/json/代码文件等）
 * 解析为纯文本，作为对话上下文注入到 LLM 消息中。
 *
 * 设计原则：
 * - 附件正文仅在内存中临时处理，不持久化到数据库
 * - 解析后的文本通过 contextInjection 模式拼接到用户消息中
 * - 会话挂载只持久化描述信息（文件名/类型/大小/字数/源路径），恢复时按源路径重新解析
 * - 附件元数据（文件名、类型、大小）随消息存入 metadata JSON 字段
 */

import { ipcMain, dialog } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import type sqlite3 from 'sqlite3';

// ========== 常量配置 ==========

/** 单个附件文件大小上限（5MB） */
const MAX_FILE_SIZE = 5 * 1024 * 1024;

/** 单次对话附件数量上限 */
const MAX_ATTACHMENT_COUNT = 5;

/** 解析后文本字符数上限（10 万字），超出自动截断 */
const MAX_CONTENT_CHARS = 100_000;

/** 支持的文件扩展名白名单 */
const SUPPORTED_EXTENSIONS = new Set([
  // 文本类
  'md', 'txt', 'csv', 'json', 'xml', 'yaml', 'yml', 'log',
  // 文档类
  'pdf', 'docx',
  // 代码类
  'js', 'ts', 'jsx', 'tsx', 'py', 'java', 'c', 'cpp', 'h', 'hpp',
  'cs', 'go', 'rs', 'rb', 'php', 'swift', 'kt', 'scala',
  'css', 'scss', 'less', 'html', 'htm', 'vue', 'svelte',
  'sql', 'sh', 'bash', 'ps1', 'bat', 'cmd',
  'r', 'lua', 'dart', 'zig', 'toml', 'ini', 'conf', 'env',
]);

/** 支持的图片扩展名白名单 */
const SUPPORTED_IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'gif', 'webp'];

/** 单张图片体积上限（5MB） */
const MAX_IMAGE_FILE_SIZE = 5 * 1024 * 1024;

/** 图片扩展名到 MIME 类型的映射 */
const IMAGE_MIME_MAP: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
};

/** 文件扩展名到类型的映射，用于前端图标展示 */
const EXTENSION_TYPE_MAP: Record<string, string> = {
  'md': 'markdown', 'txt': 'text', 'csv': 'csv', 'json': 'json',
  'pdf': 'pdf', 'docx': 'docx',
  'js': 'code', 'ts': 'code', 'py': 'code', 'java': 'code',
  'css': 'code', 'html': 'code', 'sql': 'code',
  'xml': 'xml', 'yaml': 'yaml', 'yml': 'yaml',
};

// ========== 类型定义 ==========

/** 附件解析结果 */
interface ParsedAttachment {
  fileName: string;
  fileType: string;       // 文件类型标识，如 'pdf', 'markdown', 'code' 等
  fileSize: number;       // 原始文件大小（字节）
  content: string;        // 解析后的纯文本内容
  charCount: number;      // 文本字符数
  truncated: boolean;     // 是否因超长被截断
}

// ========== 解析器 ==========

/**
 * 根据文件扩展名解析文件内容为纯文本
 * 大文件或二进制格式使用对应的专用解析器
 * @param filePath 文件绝对路径
 * @param maxFileSize 文件大小上限（字节），默认 5MB（附件场景），工作空间场景可传入更大值
 */
export async function parseFile(filePath: string, maxFileSize?: number): Promise<ParsedAttachment> {
  const fileName = path.basename(filePath);
  const ext = path.extname(filePath).toLowerCase().slice(1);
  const stat = fs.statSync(filePath);

  // 校验文件大小（未传 maxFileSize 时使用默认值 5MB）
  const sizeLimit = maxFileSize ?? MAX_FILE_SIZE;
  if (stat.size > sizeLimit) {
    throw new Error(`文件过大（${(stat.size / 1024 / 1024).toFixed(1)}MB），上限 ${(sizeLimit / 1024 / 1024).toFixed(0)}MB`);
  }

  // 校验文件格式
  if (!SUPPORTED_EXTENSIONS.has(ext)) {
    throw new Error(`不支持的文件格式: .${ext}`);
  }

  const fileType = EXTENSION_TYPE_MAP[ext] || 'text';
  let content: string;

  switch (ext) {
    case 'pdf':
      content = await parsePDF(filePath);
      break;
    case 'docx':
      content = await parseDOCX(filePath);
      break;
    default:
      // 所有文本类文件直接读取
      content = fs.readFileSync(filePath, 'utf-8');
      break;
  }

  // 截断超长内容
  let truncated = false;
  if (content.length > MAX_CONTENT_CHARS) {
    content = content.substring(0, MAX_CONTENT_CHARS) + '\n\n[内容过长已截断]';
    truncated = true;
  }

  return {
    fileName,
    fileType,
    fileSize: stat.size,
    content,
    charCount: content.length,
    truncated,
  };
}

/**
 * 解析 PDF 文件，提取纯文本
 * 使用 pdf-parse 库，仅提取文字层内容
 */
async function parsePDF(filePath: string): Promise<string> {
  const pdfParse = require('pdf-parse');
  const dataBuffer = fs.readFileSync(filePath);
  const data = await pdfParse(dataBuffer);

  if (!data.text || data.text.trim().length === 0) {
    throw new Error('该 PDF 无可提取文本（可能是扫描件或图片 PDF）');
  }

  return data.text;
}

/**
 * 解析 DOCX 文件，提取纯文本
 * 使用 mammoth 库，仅提取文字内容，忽略图片
 */
async function parseDOCX(filePath: string): Promise<string> {
  const mammoth = require('mammoth');
  const result = await mammoth.extractRawText({ path: filePath });

  if (!result.value || result.value.trim().length === 0) {
    throw new Error('该 DOCX 文件无可提取文本');
  }

  return result.value;
}

// ========== 会话级附件挂载 ==========

/**
 * 会话挂载的附件描述（仅元数据）
 *
 * 刻意不存储解析后的正文：正文体积大（单文件上限 10 万字），落库会造成数据库膨胀；
 * 且源文件变化后快照与源文件会不一致。恢复挂载时按 sourcePath 重新解析。
 */
export interface MountedAttachmentMeta {
  id: string;
  fileName: string;
  fileType: string;
  fileSize: number;
  charCount: number;
  sourcePath: string;
  isImage?: boolean;
}

// ========== 数据库小工具（与项目内其他 service 的 Promise 封装保持一致） ==========

function dbGet<T>(db: sqlite3.Database, sql: string, params: any[] = []): Promise<T | null> {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err: any, row: T) => (err ? reject(err) : resolve(row || null)));
  });
}

function dbRun(db: sqlite3.Database, sql: string, params: any[] = []): Promise<void> {
  return new Promise((resolve, reject) => {
    db.run(sql, params, (err: any) => (err ? reject(err) : resolve()));
  });
}

/**
 * 读取指定对话的附件挂载列表
 *
 * @returns 描述对象数组；未设置/JSON 损坏时返回空数组（默认不挂载附件）
 */
export async function getConversationMountedAttachments(
  db: sqlite3.Database,
  conversationId: string
): Promise<MountedAttachmentMeta[]> {
  const row = await dbGet<{ attachments_mounted: string | null }>(
    db,
    'SELECT attachments_mounted FROM conversations WHERE id = ?',
    [conversationId]
  );
  if (!row || !row.attachments_mounted) return [];

  try {
    const parsed = JSON.parse(row.attachments_mounted);
    if (!Array.isArray(parsed)) return [];
    // 防御：仅接受 fileName/sourcePath 均为字符串的条目（历史脏数据/手改库兜底）
    return parsed
      .filter(
        (x: any) =>
          x &&
          typeof x === 'object' &&
          typeof x.fileName === 'string' &&
          typeof x.sourcePath === 'string'
      )
      .map((x: any) => ({
        id: typeof x.id === 'string' ? x.id : '',
        fileName: x.fileName,
        fileType: typeof x.fileType === 'string' ? x.fileType : '',
        fileSize: Number(x.fileSize) || 0,
        charCount: Number(x.charCount) || 0,
        sourcePath: x.sourcePath,
        isImage: Boolean(x.isImage),
      }));
  } catch {
    console.warn('[Attachment] 会话挂载列表 JSON 解析失败，按未挂载处理:', conversationId);
    return [];
  }
}

/**
 * 写入指定对话的附件挂载列表（全量替换语义）
 *
 * - 空数组写 NULL（NULL 与 [] 等效）
 * - 入参做防御性清洗，只保留白名单字段，避免前端多余字段污染库
 */
export async function setConversationMountedAttachments(
  db: sqlite3.Database,
  conversationId: string,
  attachments: MountedAttachmentMeta[]
): Promise<void> {
  const cleaned = Array.isArray(attachments)
    ? attachments
        .filter((a) => a && typeof a.fileName === 'string' && typeof a.sourcePath === 'string')
        .map((a) => ({
          id: String(a.id || ''),
          fileName: a.fileName,
          fileType: String(a.fileType || ''),
          fileSize: Number(a.fileSize) || 0,
          charCount: Number(a.charCount) || 0,
          sourcePath: a.sourcePath,
          isImage: Boolean(a.isImage),
        }))
    : [];
  const value = cleaned.length > 0 ? JSON.stringify(cleaned) : null;
  await dbRun(db, 'UPDATE conversations SET attachments_mounted = ? WHERE id = ?', [
    value,
    conversationId,
  ]);
}

// ========== IPC Handler 注册 ==========

export function registerAttachmentHandlers(database: sqlite3.Database) {
  /**
   * 弹出系统文件选择对话框
   * 限制可选文件类型为支持的格式
   */
  ipcMain.handle('attachment:select-files', async () => {
    try {
      const result = await dialog.showOpenDialog({
        properties: ['openFile', 'multiSelections'],
        title: '选择附件文件',
        filters: [
          {
            name: '支持的文档格式',
            extensions: Array.from(SUPPORTED_EXTENSIONS),
          },
          { name: '所有文件', extensions: ['*'] },
        ],
      });

      if (result.canceled || result.filePaths.length === 0) {
        return { success: false, canceled: true };
      }

      // 限制选择数量
      const files = result.filePaths.slice(0, MAX_ATTACHMENT_COUNT).map((fp) => ({
        path: fp,
        name: path.basename(fp),
      }));

      return { success: true, files };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  /**
   * 解析指定路径的文件，返回纯文本内容
   * 在渲染进程中逐个调用，支持进度反馈
   */
  ipcMain.handle('attachment:parse-file', async (_event, filePath: string) => {
    try {
      const parsed = await parseFile(filePath);
      return { success: true, ...parsed };
    } catch (err: any) {
      return { success: false, error: err.message, fileName: path.basename(filePath) };
    }
  });

  /**
   * 弹出图片选择对话框（仅图片格式）
   * 供视觉识别工具使用，限制可选文件为 jpg/jpeg/png/gif/webp
   */
  ipcMain.handle('attachment:select-images', async () => {
    try {
      const result = await dialog.showOpenDialog({
        properties: ['openFile', 'multiSelections'],
        title: '选择图片',
        filters: [
          { name: '图片', extensions: SUPPORTED_IMAGE_EXTENSIONS },
        ],
      });

      if (result.canceled || result.filePaths.length === 0) {
        return { success: false, canceled: true };
      }

      // 限制选择数量为 5 张
      const files = result.filePaths.slice(0, 5).map((fp) => {
        const stat = fs.statSync(fp);
        return {
          path: fp,
          name: path.basename(fp),
          size: stat.size,
        };
      });

      return { success: true, files };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  /**
   * 读取图片文件为 base64 编码
   * 供视觉识别工具使用，返回 base64 字符串与 MIME 类型
   */
  ipcMain.handle('attachment:read-image', async (_event, filePath: string) => {
    try {
      const ext = path.extname(filePath).slice(1).toLowerCase();
      const mime = IMAGE_MIME_MAP[ext];
      if (!mime) {
        throw new Error(`不支持的图片格式: .${ext}`);
      }

      const stat = fs.statSync(filePath);
      if (stat.size > MAX_IMAGE_FILE_SIZE) {
        throw new Error(
          `图片过大（${(stat.size / 1024 / 1024).toFixed(1)}MB），上限 ${MAX_IMAGE_FILE_SIZE / 1024 / 1024}MB`
        );
      }

      const buffer = await fs.promises.readFile(filePath);
      return {
        success: true,
        base64: buffer.toString('base64'),
        mime,
        size: stat.size,
      };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  /**
   * 读取对话的会话级附件挂载列表（切换对话/重启后恢复挂载）
   */
  ipcMain.handle('attachment:get-mounted', async (_event, conversationId: string) => {
    try {
      if (!conversationId || typeof conversationId !== 'string') {
        return { success: false, error: '参数无效：缺少对话 id' };
      }
      const attachments = await getConversationMountedAttachments(database, conversationId);
      return { success: true, attachments };
    } catch (err: any) {
      console.error('[Attachment] 读取对话挂载列表失败:', err);
      return { success: false, error: err.message };
    }
  });

  /**
   * 写入对话的会话级附件挂载列表（挂载/卸载附件时全量覆盖）
   */
  ipcMain.handle(
    'attachment:set-mounted',
    async (_event, conversationId: string, attachments: MountedAttachmentMeta[]) => {
      try {
        if (!conversationId || typeof conversationId !== 'string') {
          return { success: false, error: '参数无效：缺少对话 id' };
        }
        if (!Array.isArray(attachments)) {
          return { success: false, error: '参数无效：挂载列表必须是数组' };
        }
        await setConversationMountedAttachments(database, conversationId, attachments);
        return { success: true };
      } catch (err: any) {
        console.error('[Attachment] 写入对话挂载列表失败:', err);
        return { success: false, error: err.message };
      }
    }
  );
}
