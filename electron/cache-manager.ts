/**
 * 缓存管理模块
 * - cache:get-stats：统计 userData 目录下 Chromium 运行时缓存的磁盘占用（按分类）
 * - cache:cleanup：一键清理「安全缓存」，返回实际释放的字节数
 *
 * 安全边界（与前端「缓存管理」标签页的约定一致）：
 * - 清理范围：Cache（HTTP 缓存）、Code Cache（V8 代码缓存）、GPUCache / DawnCache（图形）、
 *   Shared Dictionary / VideoDecodeStats / shared_proto_db（杂项）
 * - 不触碰：kikoai.db、Local State、Preferences（应用数据与 Chromium 配置）
 * - 不触碰：IndexedDB / Local Storage / Session Storage / Service Worker / databases
 *   （站点数据，可能保存浏览器工具访问过的网站状态）
 */

import { app, ipcMain, session } from 'electron';
import * as fs from 'fs';
import path from 'path';

/** 缓存分类定义：id 与前端约定，dirs 为 userData 下的物理目录名 */
const CACHE_CATEGORIES: Array<{ id: string; dirs: string[] }> = [
  // 网页资源缓存：浏览器工具/net.fetch 下载的图片、脚本等 HTTP 资源
  { id: 'web', dirs: ['Cache'] },
  // 界面代码缓存：渲染进程 JS 的 V8 预编译字节码
  { id: 'code', dirs: ['Code Cache'] },
  // 图形渲染缓存：GPU 着色器与 WebGPU/Dawn 缓存
  { id: 'gpu', dirs: ['GPUCache', 'DawnCache'] },
  // 其他运行缓存：压缩字典、解码统计等杂项
  { id: 'misc', dirs: ['Shared Dictionary', 'VideoDecodeStats', 'shared_proto_db'] },
];

/**
 * 递归计算目录磁盘占用（字节）
 * - 目录不存在时返回 0（首次运行未生成等场景）
 * - 单个条目 stat/readdir 失败时跳过（Windows 句柄占用、权限等），不影响整体统计
 */
async function getDirSize(dirPath: string): Promise<number> {
  let total = 0;
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
  } catch {
    return 0; // 目录不存在或不可读
  }
  for (const entry of entries) {
    const entryPath = path.join(dirPath, entry.name);
    try {
      if (entry.isDirectory()) {
        total += await getDirSize(entryPath);
      } else if (entry.isFile()) {
        const stat = await fs.promises.stat(entryPath);
        total += stat.size;
      }
    } catch {
      // 单个条目失败（占用/权限）时跳过，继续统计其余条目
    }
  }
  return total;
}

/** 统计各分类缓存占用 */
async function getCacheStats(): Promise<Array<{ id: string; sizeBytes: number }>> {
  const userDataPath = app.getPath('userData');
  const result: Array<{ id: string; sizeBytes: number }> = [];
  for (const cat of CACHE_CATEGORIES) {
    let size = 0;
    for (const dir of cat.dirs) {
      size += await getDirSize(path.join(userDataPath, dir));
    }
    result.push({ id: cat.id, sizeBytes: size });
  }
  return result;
}

/**
 * 删除目录下所有内容（保留目录本身，避免 Chromium 句持有目录时删除失败）
 * - 逐条目删除，单条失败（Windows 文件锁）时跳过，Chromium 会按需重建
 */
async function cleanDirContents(dirPath: string): Promise<void> {
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
  } catch {
    return; // 目录不存在视为已清理
  }
  for (const entry of entries) {
    const entryPath = path.join(dirPath, entry.name);
    try {
      await fs.promises.rm(entryPath, { recursive: true, force: true });
    } catch {
      // 跳过被占用条目（如 Cache 索引文件），不影响其余清理
    }
  }
}

/**
 * 执行一键清理
 * 策略：官方 session API 优先（Cache / Code Cache），无 API 的目录用磁盘删除兜底
 * @returns 实际释放的字节数（清理前后统计差值）
 */
async function cleanupCache(): Promise<number> {
  const before = (await getCacheStats()).reduce((sum, c) => sum + c.sizeBytes, 0);
  const ses = session.defaultSession;

  // 1. HTTP 磁盘缓存：官方 API（内部处理 Chromium 索引一致性）
  try {
    await ses.clearCache();
  } catch {
    // API 失败时由下方磁盘删除兜底
  }

  // 2. V8 代码缓存：官方 API 优先，失败则磁盘删除 Code Cache 目录内容
  let codeCacheCleared = false;
  try {
    await ses.clearCodeCaches({});
    codeCacheCleared = true;
  } catch {
    codeCacheCleared = false;
  }

  // 3. 磁盘兜底：清 API 未覆盖/失败的所有缓存目录内容
  const userDataPath = app.getPath('userData');
  for (const cat of CACHE_CATEGORIES) {
    // Code Cache 已由官方 API 成功清理时跳过磁盘删除，减少无谓 IO
    if (cat.id === 'code' && codeCacheCleared) continue;
    for (const dir of cat.dirs) {
      await cleanDirContents(path.join(userDataPath, dir));
    }
  }

  const after = (await getCacheStats()).reduce((sum, c) => sum + c.sizeBytes, 0);
  // 极端情况下（后台立即回写）after 可能大于 before，释放量按 0 处理
  return Math.max(0, before - after);
}

/** 注册缓存管理 IPC handlers（main.ts app.whenReady 中调用） */
export function registerCacheHandlers(): void {
  // 统计缓存占用：返回分类字节数与总量（文案由前端维护）
  ipcMain.handle('cache:get-stats', async () => {
    try {
      const categories = await getCacheStats();
      const totalBytes = categories.reduce((sum, c) => sum + c.sizeBytes, 0);
      return { success: true, categories, totalBytes };
    } catch (err) {
      console.error('[CacheManager] 统计缓存失败:', err);
      return { success: false, error: String(err) };
    }
  });

  // 一键清理：返回实际释放字节数
  ipcMain.handle('cache:cleanup', async () => {
    try {
      const freedBytes = await cleanupCache();
      return { success: true, freedBytes };
    } catch (err) {
      console.error('[CacheManager] 清理缓存失败:', err);
      return { success: false, error: String(err) };
    }
  });
}
