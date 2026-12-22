/**
 * 窗口三态管理（P1）
 *
 * 完整窗口 / mini 常驻 / 托盘驻留三种形态，是同一个进程的三种展现：
 * - full：主窗口可见，mini 隐藏（正常对话）
 * - mini：主窗口隐藏，mini 常驻桌面（待机态，可一键接话）
 * - tray：两者皆隐藏，仅托盘图标在（彻底收起但仍后台跑心跳/定时任务）
 *
 * 关闭按钮与 Alt+F4 统一走 enterBackgroundMode()：默认收起到 mini，
 * 未启用 mini 时退到托盘，而不是退出进程——否则心跳与定时任务会被一起杀掉。
 *
 * 依赖方向：本模块依赖 mini-window，不依赖 main.ts，主窗口通过控制器注入。
 */

import { BrowserWindow, ipcMain } from 'electron';
import { showMiniWindow, hideMiniWindow, isMiniEnabled, setMiniEnabled, getMiniWindow } from './mini-window';
import { broadcastToAllWindows } from './agent-status-bus';

export type WindowMode = 'full' | 'mini' | 'tray';

let mode: WindowMode = 'full';
/** 真正退出标记：托盘退出前置位，用于放行窗口 close 拦截 */
let quitting = false;

interface MainWindowController {
  get: () => BrowserWindow | null;
  ensure: () => void;
}

let mainController: MainWindowController = {
  get: () => null,
  ensure: () => {},
};

export function setMainWindowController(controller: MainWindowController): void {
  mainController = controller;
}

export function isQuitting(): boolean {
  return quitting;
}

export function markQuitting(): void {
  quitting = true;
}

export function getWindowMode(): WindowMode {
  return mode;
}

/**
 * 应用目标模式
 *
 * 顺序有讲究：进入 mini 时先显示 mini 再隐藏主窗口，
 * 避免出现两个窗口都不可见的空档（Windows 上会让焦点落回桌面）。
 */
export async function applyWindowMode(next: WindowMode): Promise<void> {
  try {
    if (next === 'full') {
      hideMiniWindow();
      mainController.ensure();
      mode = 'full';
    } else if (next === 'mini') {
      await showMiniWindow();
      const main = mainController.get();
      if (main && !main.isDestroyed()) main.hide();
      mode = 'mini';
    } else {
      hideMiniWindow();
      const main = mainController.get();
      if (main && !main.isDestroyed()) main.hide();
      mode = 'tray';
    }
    // 通知各窗口当前模式（mini 据此决定是否显示"回到主窗口"按钮）
    broadcastToAllWindows('ui:mode-changed', { mode });
  } catch (err: any) {
    console.error('[WindowMode] 切换模式失败:', err?.message || err);
  }
}

/** 关闭主窗口时的落点：启用 mini 则收起为 mini，否则退到托盘 */
export async function enterBackgroundMode(): Promise<void> {
  try {
    const enabled = await isMiniEnabled();
    await applyWindowMode(enabled ? 'mini' : 'tray');
  } catch (err: any) {
    console.error('[WindowMode] 进入后台模式失败:', err?.message || err);
    // 兜底：至少把主窗口藏起来，不因为异常把主窗口留在半死状态
    const main = mainController.get();
    if (main && !main.isDestroyed()) main.hide();
    mode = 'tray';
  }
}

/**
 * 把 mini 里输入的内容交接给主窗口
 *
 * 主窗口可能尚未创建（托盘模式下）或正在加载，故：
 * 1. 先切到 full 模式（必要时重建主窗口）；
 * 2. 若 webContents 仍在加载，等 did-finish-load 再投递，否则直接发。
 *
 * 渲染层收到 chat:inject-input 后负责填入输入框并触发发送。
 */
export async function sendTextToChat(text: string): Promise<void> {
  try {
    const trimmed = String(text || '').trim();
    if (!trimmed) return;

    await applyWindowMode('full');
    const main = mainController.get();
    if (!main || main.isDestroyed()) {
      console.warn('[WindowMode] 主窗口不可用，mini 输入被丢弃');
      return;
    }

    const deliver = () => {
      try {
        if (main.isDestroyed() || main.webContents.isDestroyed()) return;
        main.webContents.send('chat:inject-input', { text: trimmed });
      } catch (err: any) {
        console.error('[WindowMode] 投递 mini 输入失败:', err?.message || err);
      }
    };

    if (main.webContents.isLoading()) {
      main.webContents.once('did-finish-load', deliver);
    } else {
      deliver();
    }
  } catch (err: any) {
    console.error('[WindowMode] mini 输入交接失败:', err?.message || err);
  }
}

/** 当前主题：主窗口切换时同步过来，供 mini 首次挂载读取 */
let currentTheme: 'light' | 'dark' = 'light';

/** 注册三态相关 IPC（main.ts 单点调用一次） */
export function registerWindowModeHandlers(): void {
  ipcMain.handle('ui:get-mode', () => ({
    success: true,
    mode,
    miniVisible: !!getMiniWindow()?.isVisible(),
  }));

  // 主题同步：渲染层切换主题后调用，主进程转发给所有窗口（mini 是独立 webContents）
  ipcMain.handle('theme:sync', (_e, theme: string) => {
    currentTheme = theme === 'dark' ? 'dark' : 'light';
    broadcastToAllWindows('theme:changed', { theme: currentTheme });
    return { success: true, theme: currentTheme };
  });

  ipcMain.handle('theme:get', () => ({ success: true, theme: currentTheme }));

  // mini 启用开关：关闭时立即收起 mini；若当前正处于 mini 模式则回落到托盘，
  // 否则会出现「mini 消失但主窗口仍是隐藏的」这种没有任何界面的状态
  ipcMain.handle('mini:set-enabled', async (_e, enabled: boolean) => {
    const next = !!enabled;
    await setMiniEnabled(next);
    if (!next) {
      hideMiniWindow();
      if (mode === 'mini') {
        await applyWindowMode('tray');
      }
    }
    return { success: true, enabled: next };
  });

  ipcMain.handle('ui:set-mode', async (_e, next: WindowMode) => {
    if (next !== 'full' && next !== 'mini' && next !== 'tray') {
      return { success: false, error: 'invalid mode' };
    }
    await applyWindowMode(next);
    return { success: true, mode };
  });

  // mini 快捷输入：把文本交给主窗口的对话输入框
  ipcMain.handle('mini:send-to-chat', async (_e, payload: { text?: string } | string) => {
    const text = typeof payload === 'string' ? payload : payload?.text;
    await sendTextToChat(text || '');
    return { success: true };
  });
}
