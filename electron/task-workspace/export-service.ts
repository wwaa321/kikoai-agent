/**
 * Task Workspace 导出服务（Phase 2）
 *
 * 职责：
 * 1. 校验任务与帧是否存在
 * 2. 创建隐藏 BrowserWindow 加载导出页（复用前端组件渲染）
 * 3. 等待渲染就绪后调用 printToPDF 生成 PDF
 * 4. 弹出保存对话框并把 Buffer 写入用户指定路径
 * 5. 无论成功失败都销毁隐藏窗口
 *
 * 关键约束：
 * - 隐藏窗口**必须使用默认 session**（不指定 partition）：
 *   workspace-image:// / vault-image:// 自定义图片协议注册在默认 session，
 *   换 partition 会导致 Widget 内图片全部失效
 * - 导出页通过 ?mode=task-export&taskId=xxx 进入（见 src/main.ts 入口分支）
 * - 渲染就绪判定在 Phase 2 采用 __TASK_EXPORT_READY__ 轮询（Phase 3 升级为完整握手）
 *
 * 详见：docs/task-workspace-export-design.md 第 5、7 章
 */

import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import type { Frame, Task } from './types';

/** 导出结果契约（与 preload / 前端类型保持一致） */
export type ExportResult =
  | { success: true; path: string }
  | { success: false; canceled?: true; error?: string };

/** 导出所需的数据依赖（由调用方注入，避免与 manager 单例耦合） */
export interface ExportDeps {
  /** 获取任务（不存在时返回 null） */
  getTask: (taskId: string) => Promise<Task | null>;
  /** 获取任务下的所有帧 */
  getFrames: (taskId: string) => Promise<Frame[]>;
}

/**
 * 渲染就绪等待超时（毫秒）
 *
 * 必须大于导出页内各阶段等待上限之和（图片 10s + Mermaid 20s + Canvas 15s），
 * 否则主进程会先超时并提前打印，导致等待机制形同虚设。
 */
const READY_TIMEOUT_MS = 60000;
/** 加载导出页超时（毫秒），防止 loadURL 长时间挂起 */
const LOAD_TIMEOUT_MS = 30000;
/** 隐藏窗口尺寸：宽度决定 ECharts 布局宽度，高度给足避免内部滚动影响分页 */
const EXPORT_WINDOW_WIDTH = 1200;
const EXPORT_WINDOW_HEIGHT = 2000;

/** sanitize 文件名中的非法字符（Windows 保留字符） */
function sanitizeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, '-').trim() || '任务导出';
}

/**
 * 创建「渲染就绪」等待器
 *
 * 导出页在图片 / Mermaid / Canvas 全部渲染完成后，通过 preload 的
 * `notifyExportReady()` 发送 `task-export:ready` 信号；本等待器据此决定
 * printToPDF 时机，避免打出空白图表。
 *
 * 必须在页面加载**之前**注册监听：页面脚本可能先于 loadURL resolve 完成渲染并发送信号，
 * 若晚注册会漏收，只能等到超时。
 *
 * @returns promise 在收到就绪信号或超时后 resolve；dispose 用于提前清理监听与定时器
 */
function createReadyWaiter(win: BrowserWindow): { promise: Promise<void>; dispose: () => void } {
  const targetWebContentsId = win.webContents.id;
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let resolvePromise: () => void = () => {};

  const promise = new Promise<void>((resolve) => {
    resolvePromise = resolve;
  });

  /** 结束等待：清理监听与定时器后 resolve（保证只生效一次） */
  const finish = (reason: 'ready' | 'timeout' | 'disposed'): void => {
    if (settled) return;
    settled = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    ipcMain.off('task-export:ready', onReady);
    if (reason === 'timeout') {
      console.warn('[TaskWorkspace][export] 渲染就绪等待超时，继续尝试打印');
    }
    resolvePromise();
  };

  /** 只接受来自本导出窗口的就绪信号 */
  const onReady = (event: Electron.IpcMainEvent): void => {
    if (settled || event.sender.id !== targetWebContentsId) return;
    finish('ready');
  };

  ipcMain.on('task-export:ready', onReady);
  timer = setTimeout(() => finish('timeout'), READY_TIMEOUT_MS);

  return {
    promise,
    dispose: () => finish('disposed'),
  };
}

/**
 * 加载导出页
 *
 * dev 走 Vite dev server，prod 走打包后的 dist/index.html，
 * 与 electron/main.ts 的窗口加载策略保持一致。
 */
async function loadExportPage(win: BrowserWindow, taskId: string): Promise<void> {
  const query = { mode: 'task-export', taskId };

  if (app.isPackaged) {
    // process.env.DIST 由 electron/main.ts 启动时设置；兜底按编译产物目录推导
    const distDir = process.env.DIST || path.join(__dirname, '../../dist');
    await win.loadFile(path.join(distDir, 'index.html'), { query });
  } else {
    const devUrl = (process.env.VITE_DEV_SERVER_URL || 'http://localhost:5173').replace(/\/$/, '');
    const search = new URLSearchParams(query).toString();
    await win.loadURL(`${devUrl}/?${search}`);
  }
}

/**
 * 导出任务为 PDF
 *
 * @param ownerWindow 触发导出的主窗口（用于保存对话框归属；可为 null）
 * @param taskId 任务 ID
 * @param deps 数据依赖（taskManager / frameManager 方法）
 */
export async function exportTaskToPdf(
  ownerWindow: BrowserWindow | null,
  taskId: string,
  deps: ExportDeps,
): Promise<ExportResult> {
  let exportWin: BrowserWindow | null = null;
  let readyWaiter: { promise: Promise<void>; dispose: () => void } | null = null;

  try {
    // ── 1. 前置校验：任务存在且有帧，避免白开窗口 ──
    const task = await deps.getTask(taskId);
    if (!task) {
      return { success: false, error: `任务「${taskId}」不存在或已被删除` };
    }

    const frames = await deps.getFrames(taskId);
    if (!frames || frames.length === 0) {
      return { success: false, error: '该任务暂无帧内容，无法导出' };
    }

    // ── 2. 创建隐藏窗口（默认 session，保证自定义图片协议生效） ──
    exportWin = new BrowserWindow({
      show: false,
      width: EXPORT_WINDOW_WIDTH,
      height: EXPORT_WINDOW_HEIGHT,
      backgroundColor: '#ffffff',
      // 隐藏窗口默认即绘制首帧；显式声明避免部分平台不栅格化导致 canvas 空白
      paintWhenInitiallyHidden: true,
      webPreferences: {
        // 编译产物位于 dist-electron/task-workspace/，preload 在 dist-electron/preload.js
        preload: path.join(__dirname, '../preload.js'),
        nodeIntegration: false,
        contextIsolation: true,
        // 隐藏窗口默认会被节流，关闭以保证图表/画布正常绘制
        backgroundThrottling: false,
      },
    });

    // 就绪监听必须在加载前注册：页面脚本可能先于 loadURL resolve 发信号，晚注册会漏收
    readyWaiter = createReadyWaiter(exportWin);

    // 加载超时兜底：防止 dev server 未启动时永久挂起
    const loadPromise = loadExportPage(exportWin, taskId);
    const loadTimeout = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('导出页加载超时（30s）')), LOAD_TIMEOUT_MS),
    );
    await Promise.race([loadPromise, loadTimeout]);

    // ── 3. 等待渲染就绪（图片 / Mermaid / Canvas 全部完成） ──
    await readyWaiter.promise;

    // ── 4. 生成 PDF ──
    // preferCSSPageSize：以导出页 @page 规则为准（A4 + 12mm 页边距）
    const pdfBuffer = await exportWin.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
      preferCSSPageSize: true,
    });

    // ── 5. 保存对话框 + 落盘 ──
    const defaultName = `${sanitizeFileName(task.title)} - 任务导出.pdf`;
    const saveOptions = {
      title: `导出任务「${task.title}」`,
      defaultPath: defaultName,
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    };
    const saveResult = ownerWindow
      ? await dialog.showSaveDialog(ownerWindow, saveOptions)
      : await dialog.showSaveDialog(saveOptions);

    if (saveResult.canceled || !saveResult.filePath) {
      return { success: false, canceled: true };
    }

    // printToPDF 返回 Buffer，直接写二进制
    await fs.promises.writeFile(saveResult.filePath, pdfBuffer);

    return { success: true, path: saveResult.filePath };
  } catch (err) {
    // 统一异常兜底：任何一步失败都返回错误信息，不向渲染进程抛出
    const message = err instanceof Error ? err.message : String(err);
    console.error('[TaskWorkspace][export] 导出失败:', err);
    return { success: false, error: `导出失败：${message}` };
  } finally {
    // ── 6. 清理就绪监听与定时器，再销毁隐藏窗口，防止进程/监听泄漏 ──
    readyWaiter?.dispose();
    if (exportWin && !exportWin.isDestroyed()) {
      exportWin.destroy();
    }
  }
}
