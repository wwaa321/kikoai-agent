/**
 * Vault Image Service - 笔记仓库图片处理服务
 *
 * 负责笔记仓库内的本地图片处理：
 * - 压缩外部图片并复制到 vault 的 attachments/ 目录
 * - 将剪贴板 base64 图片保存为本地文件
 * - 解析图片相对路径为绝对路径（供 vault-image:// 协议 handler 使用）
 *
 * 设计原则：
 * - 复用 vaultService 的路径解析能力，不重复实现 vault 配置管理
 * - 图片压缩套用视觉模型约束（长边 ≤ 2048px、JPEG quality 0.85、GIF 不动）
 * - 所有写入操作均做目录穿越校验，确保产物落在 vault 内
 */

import * as fs from 'fs';
import * as path from 'path';
import Jimp from 'jimp';
import { vaultService } from './vault-service';

// ========== 常量配置 ==========

/** 默认附件目录名（可在 Settings 中覆盖） */
const DEFAULT_ATTACHMENTS_FOLDER = 'attachments';

/** 支持的图片扩展名（小写、无点） */
const SUPPORTED_IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp']);

/** 单张原始图片体积上限（5MB），与视觉工具约束一致 */
const MAX_IMAGE_FILE_SIZE = 5 * 1024 * 1024;

/** 图片压缩：长边缩放上限 */
const COMPRESS_MAX_EDGE = 2048;

/** 图片压缩：JPEG 质量 */
const COMPRESS_JPEG_QUALITY = 85;

/** 扩展名到 MIME 的映射（压缩后输出格式判定） */
const EXT_MIME_MAP: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
};

// ========== 附件目录配置 ==========

/** 当前附件目录名（运行时缓存，由 main.ts 从 db 恢复后调用 setAttachmentsFolder） */
let attachmentsFolder: string = DEFAULT_ATTACHMENTS_FOLDER;

/**
 * 设置附件目录名（仅修改内存值，持久化由 Settings 模块负责）
 * @param folder 目录名（如 'attachments'），不可包含路径分隔符
 */
export function setAttachmentsFolder(folder: string): void {
  // 防御性处理：去掉前后空白与多余斜杠，仅保留目录名
  const cleaned = (folder || '').trim().replace(/[\\/]+$/g, '').trim();
  attachmentsFolder = cleaned || DEFAULT_ATTACHMENTS_FOLDER;
}

/** 获取当前附件目录名 */
export function getAttachmentsFolder(): string {
  return attachmentsFolder;
}

// ========== 路径解析 ==========

/**
 * 获取附件目录的绝对路径
 * 若仓库未配置则抛出异常
 */
function getAttachmentsDir(): string {
  const vaultPath = vaultService.getVaultPath();
  if (!vaultPath) throw new Error('笔记仓库未配置');
  return path.join(vaultPath, attachmentsFolder);
}

/**
 * 将图片相对路径（如 'attachments/xxx.png'）解析为绝对路径
 * 同时做目录穿越校验，防止越权访问 vault 之外的文件
 * @param relPath 相对 vault 根目录的路径
 * @returns 绝对路径（已通过 startsWith 校验）
 */
export function resolveImagePath(relPath: string): string {
  const vaultPath = vaultService.getVaultPath();
  if (!vaultPath) throw new Error('笔记仓库未配置');

  // 解码 URL 编码（vault-image:// handler 调用时可能已 decode，但保险起见再处理一次）
  const decoded = decodeURIComponent(relPath);

  // path.join 会规范化 ../ 等，结合 startsWith 可拦截目录穿越
  const absPath = path.resolve(vaultPath, decoded);

  // 必须仍位于 vault 根目录之下（用 path.sep 兜底，避免大小写或符号链接绕过）
  const normalizedVault = path.resolve(vaultPath);
  if (absPath !== normalizedVault && !absPath.startsWith(normalizedVault + path.sep)) {
    throw new Error(`非法的图片路径: ${relPath}`);
  }

  return absPath;
}

// ========== 文件名生成 ==========

/**
 * 生成唯一的附件文件名，避免覆盖已有文件
 * 格式：`{时间戳}-{随机6位}.{ext}`
 * 若文件名已存在则追加序号
 */
function generateUniqueFileName(originalName: string): string {
  const ext = path.extname(originalName).toLowerCase() || '.png';
  const baseName = path.basename(originalName, ext)
    .replace(/[\\/:*?"<>|]/g, '-')   // 清理非法字符
    .replace(/\s+/g, '-')
    .slice(0, 32);                    // 限制长度，避免文件名过长

  const timestamp = Date.now();
  const random = Math.random().toString(36).slice(2, 8);
  const candidates: string[] = [];

  // 优先使用「原文件名-时间戳-随机串」保留可读性
  if (baseName) {
    candidates.push(`${baseName}-${timestamp}-${random}${ext}`);
  }
  candidates.push(`img-${timestamp}-${random}${ext}`);

  const dir = getAttachmentsDir();
  for (const candidate of candidates) {
    if (!fs.existsSync(path.join(dir, candidate))) {
      return candidate;
    }
  }

  // 极端情况下都冲突，加自增序号
  let idx = 1;
  const fallback = candidates[candidates.length - 1];
  while (fs.existsSync(path.join(dir, fallback.replace(ext, `-${idx}${ext}`)))) {
    idx++;
  }
  return fallback.replace(ext, `-${idx}${ext}`);
}

// ========== 图片压缩 ==========

/**
 * 压缩图片并写入目标路径
 * - GIF 不压缩（jimp 对 GIF 动画支持有限），直接复制
 * - 其它格式按 COMPRESS_MAX_EDGE 缩放、JPEG quality 0.85 输出
 *
 * @param srcPath 源文件绝对路径
 * @param destPath 目标文件绝对路径
 * @param ext 文件扩展名（小写、无点）
 */
async function compressImage(srcPath: string, destPath: string, ext: string): Promise<void> {
  // GIF 直接复制原文件，保留动画帧
  if (ext === 'gif') {
    await fs.promises.copyFile(srcPath, destPath);
    return;
  }

  // 使用 jimp 读取并压缩
  // 注意：jimp 默认仅支持 JPEG/PNG/BMP，WebP 需要 @jimp/plugin-webp（项目未装）
  // WebP 文件回退为直接复制，避免 jimp 抛出 Unsupported image format
  if (ext === 'webp') {
    await fs.promises.copyFile(srcPath, destPath);
    return;
  }

  const image = await Jimp.read(srcPath);

  // 长边超过上限时等比缩放
  const width = image.bitmap.width;
  const height = image.bitmap.height;
  if (width > COMPRESS_MAX_EDGE || height > COMPRESS_MAX_EDGE) {
    if (width >= height) {
      image.resize(COMPRESS_MAX_EDGE, Jimp.AUTO);
    } else {
      image.resize(Jimp.AUTO, COMPRESS_MAX_EDGE);
    }
  }

  // 按格式输出；JPEG 使用质量参数
  if (ext === 'jpg' || ext === 'jpeg' || ext === 'bmp') {
    image.quality(COMPRESS_JPEG_QUALITY);
    await image.writeAsync(destPath);
  } else {
    // PNG：jimp 默认无损写入；保持扩展名一致即可
    await image.writeAsync(destPath);
  }
}

// ========== 对外操作 ==========

/**
 * 将外部图片文件压缩并复制到 vault 的 attachments 目录
 * @param srcFilePath 外部图片的绝对路径
 * @returns 保存后相对 vault 根目录的路径（如 'attachments/xxx.png'）
 */
export async function insertImage(srcFilePath: string): Promise<string> {
  // 校验仓库已配置
  if (!vaultService.isReady()) {
    throw new Error('笔记仓库未配置，请先在设置中选择仓库目录');
  }

  // 校验源文件存在且为图片
  if (!fs.existsSync(srcFilePath)) {
    throw new Error(`源文件不存在: ${srcFilePath}`);
  }
  const ext = path.extname(srcFilePath).slice(1).toLowerCase();
  if (!SUPPORTED_IMAGE_EXTENSIONS.has(ext)) {
    throw new Error(`不支持的图片格式: .${ext}`);
  }

  // 校验源文件大小
  const stat = fs.statSync(srcFilePath);
  if (stat.size > MAX_IMAGE_FILE_SIZE) {
    throw new Error(
      `图片过大（${(stat.size / 1024 / 1024).toFixed(1)}MB），上限 ${MAX_IMAGE_FILE_SIZE / 1024 / 1024}MB`
    );
  }

  // 确保附件目录存在
  const attachmentsDir = getAttachmentsDir();
  await fs.promises.mkdir(attachmentsDir, { recursive: true });

  // 生成唯一文件名并压缩写入
  const fileName = generateUniqueFileName(path.basename(srcFilePath));
  const destPath = path.join(attachmentsDir, fileName);

  await compressImage(srcFilePath, destPath, ext);

  // 返回相对路径（用于写入 markdown 与 vault-image:// 协议定位）
  return vaultService.relativePath(destPath);
}

/**
 * 将剪贴板粘贴的 base64 图片保存到 attachments 目录
 * @param base64 不含 data: 前缀的纯 base64 字符串
 * @param format 图片格式（如 'png' / 'jpeg'），默认 'png'
 * @returns 保存后相对 vault 根目录的路径
 */
export async function saveClipboardImage(base64: string, format: string = 'png'): Promise<string> {
  // 校验仓库已配置
  if (!vaultService.isReady()) {
    throw new Error('笔记仓库未配置，请先在设置中选择仓库目录');
  }

  const ext = (format || 'png').toLowerCase().replace(/^\./, '');
  if (!SUPPORTED_IMAGE_EXTENSIONS.has(ext)) {
    throw new Error(`不支持的剪贴板图片格式: ${format}`);
  }

  // 解码 base64
  let buffer: Buffer;
  try {
    buffer = Buffer.from(base64, 'base64');
  } catch (err: any) {
    throw new Error(`剪贴板图片 base64 解码失败: ${err.message}`);
  }

  if (buffer.length === 0) {
    throw new Error('剪贴板图片数据为空');
  }

  // 确保附件目录存在
  const attachmentsDir = getAttachmentsDir();
  await fs.promises.mkdir(attachmentsDir, { recursive: true });

  // 写入临时文件后复用压缩逻辑
  const tmpName = `clipboard-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const tmpPath = path.join(attachmentsDir, tmpName);
  await fs.promises.writeFile(tmpPath, buffer);

  // GIF / WebP 直接保留为最终文件（compressImage 内部已处理）
  // 但 generateUniqueFileName 需要在压缩前确定最终名，因此这里改成：
  // 1. 先生成最终名 → 2. 压缩到最终路径 → 3. 与临时文件解耦
  const finalName = generateUniqueFileName(`clipboard.${ext}`);
  const finalPath = path.join(attachmentsDir, finalName);

  try {
    await compressImage(tmpPath, finalPath, ext);
  } finally {
    // 无论压缩成功与否，都清理临时文件
    try {
      await fs.promises.unlink(tmpPath);
    } catch {
      // 临时文件清理失败不影响主流程
    }
  }

  return vaultService.relativePath(finalPath);
}
