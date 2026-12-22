/**
 * 系统托盘（P1）
 *
 * 托盘是「退出前最后一道门」：mini 与主窗口都收起时，用户仍然能从托盘
 * 唤回窗口或真正退出进程，避免出现"窗口全没了但进程还在"的无主状态。
 */

import { app, Menu, Tray, nativeImage } from 'electron';
import path from 'path';
import fs from 'fs';

let tray: Tray | null = null;

export interface TrayActions {
  /** 回到完整窗口 */
  onShowMain: () => void;
  /** 切到 mini 常驻 */
  onShowMini: () => void;
  /** 真正退出进程 */
  onQuit: () => void;
}

/**
 * 解析托盘图标路径
 *
 * 不假设单一目录：打包后在 resources 下，开发期编译产物在 dist-electron，
 * 需要回到项目根的 build 目录。逐个探测存在的文件，避免像首次接入时那样
 * 直接把 process.resourcesPath 传进去导致图标为空（托盘变成不可见的空图标）。
 */
function resolveIconPath(): string | null {
  const candidates: string[] = [];

  if (app.isPackaged) {
    candidates.push(path.join(process.resourcesPath, 'icon.ico'));
    candidates.push(path.join(process.resourcesPath, 'icon.png'));
  }
  // 开发期：__dirname 为 dist-electron，上一级即项目根
  candidates.push(path.join(__dirname, '../build/icon.ico'));
  candidates.push(path.join(__dirname, '../build/icon.png'));

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch (err: any) {
      // 单个候选路径不可访问不应中断后续探测
      console.warn('[Tray] 探测图标路径失败:', candidate, err?.message || err);
    }
  }
  return null;
}

/**
 * 创建托盘
 *
 * 重复调用返回现有实例；图标缺失时仍创建空图标托盘（右键菜单可用），
 * 不让一个图标路径问题把整个后台模式堵死。
 */
export function createTray(actions: TrayActions): Tray | null {
  if (tray && !tray.isDestroyed()) return tray;

  try {
    const iconPath = resolveIconPath();
    const image = iconPath ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty();
    if (image.isEmpty()) {
      // 图标缺失只是观感问题，托盘菜单仍然要能用，故不抛错
      console.warn('[Tray] 托盘图标为空，使用空图标占位。候选路径未命中:', iconPath || '(全部候选均不存在)');
    }
    tray = new Tray(image.isEmpty() ? nativeImage.createEmpty() : image);

    tray.setToolTip('KikoAI · Agent 值守中');
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: '显示主窗口', click: () => actions.onShowMain() },
        { label: '显示 mini 窗口', click: () => actions.onShowMini() },
        { type: 'separator' },
        { label: '退出 KikoAI', click: () => actions.onQuit() },
      ])
    );

    // Windows 习惯：双击托盘图标回到主窗口
    tray.on('double-click', () => actions.onShowMain());
    return tray;
  } catch (err: any) {
    console.error('[Tray] 创建托盘失败:', err?.message || err);
    return null;
  }
}

export function destroyTray(): void {
  try {
    if (tray && !tray.isDestroyed()) tray.destroy();
  } catch (err: any) {
    console.warn('[Tray] 销毁托盘失败:', err?.message || err);
  } finally {
    tray = null;
  }
}
