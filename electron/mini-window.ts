/**
 * mini 待机窗口（P1）
 *
 * 一个常驻桌面的无边框小窗，两种形态二选一（见 docs/mini-window-prototype.html）：
 * - pill：460 × 52 胶囊条，展开 96（贴工作区底部居中）
 * - card：300 × 152 悬浮铭牌，展开 196（记住用户拖动后的位置）
 *
 * 实现要点（与原型 Window Spec 一一对应）：
 * - transparent 必须为 true：胶囊圆角与外阴影都靠它，不透明窗会露出窗口底色块；
 * - hasShadow: false：阴影交给渲染层 CSS 绘制，符合设计系统「1px 描边 + 极轻阴影」；
 * - skipTaskbar + alwaysOnTop + showInactive：常驻但不抢焦点、不占任务栏；
 * - 展开输入态用窗口增高（setBounds）而不是越界浮层，
 *   52 / 152px 高的窗口装不下绝对定位浮层，会被窗口边界裁掉。
 *
 * 依赖方向：本模块只依赖 electron / db，不依赖业务模块，避免循环依赖。
 */

import { app, BrowserWindow, ipcMain, screen, shell } from 'electron';
import path from 'path';
import { getDB } from './db';

/** mini 窗口形态：与原型 FORM A / FORM B 对应 */
export type MiniFormFactor = 'pill' | 'card';

/** 形态规格表：集中一处，渲染层读它、主进程用它算边界 */
export const FORM_FACTORS: Record<MiniFormFactor, {
  width: number;
  foldedHeight: number;
  expandedHeight: number;
  /** 展开时底边是否保持不动（胶囊贴底时向上长，卡片向下长） */
  anchorBottom: boolean;
}> = {
  pill: { width: 460, foldedHeight: 52, expandedHeight: 96, anchorBottom: true },
  card: { width: 300, foldedHeight: 152, expandedHeight: 196, anchorBottom: false },
};

const SETTING_FORM = 'mini_form_factor';
const SETTING_ENABLED = 'mini_enabled';
const BOUNDS_KEY: Record<MiniFormFactor, string> = {
  pill: 'mini_pill_bounds',
  card: 'mini_card_bounds',
};

let miniWin: BrowserWindow | null = null;
let currentForm: MiniFormFactor = 'pill';
let expanded = false;
/** 位置写入防抖句柄（拖动时 moved 事件高频触发） */
let saveTimer: ReturnType<typeof setTimeout> | null = null;

// ========== app_settings 读写（回调式 sqlite3 包成 Promise） ==========

function readSetting(key: string): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      const db = getDB();
      db.get(`SELECT value FROM app_settings WHERE key = ?`, [key], (err: any, row: any) => {
        if (err) {
          console.warn(`[MiniWindow] 读取配置 ${key} 失败:`, err?.message || err);
          resolve(null);
          return;
        }
        resolve(row?.value ?? null);
      });
    } catch (err: any) {
      // 数据库尚未初始化时按未配置处理，走默认值
      console.warn(`[MiniWindow] 读取配置 ${key} 异常:`, err?.message || err);
      resolve(null);
    }
  });
}

function writeSetting(key: string, value: string): void {
  try {
    const db = getDB();
    db.run(
      `INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)`,
      [key, value],
      (err: any) => {
        if (err) console.warn(`[MiniWindow] 写入配置 ${key} 失败:`, err?.message || err);
      }
    );
  } catch (err: any) {
    console.warn(`[MiniWindow] 写入配置 ${key} 异常:`, err?.message || err);
  }
}

// ========== 形态 / 开关 ==========

/** 读取持久化的形态，非法值回落 pill */
export async function loadMiniFormFactor(): Promise<MiniFormFactor> {
  const raw = await readSetting(SETTING_FORM);
  const form: MiniFormFactor = raw === 'card' ? 'card' : 'pill';
  currentForm = form;
  return form;
}

export function getMiniFormFactor(): MiniFormFactor {
  return currentForm;
}

/** mini 是否启用（关闭按钮收起到 mini 而不是直接退出，以此为准） */
export async function isMiniEnabled(): Promise<boolean> {
  const raw = await readSetting(SETTING_ENABLED);
  // 未配置时默认启用：mini 是待机态的主入口
  return raw === null ? true : raw === '1';
}

export async function setMiniEnabled(enabled: boolean): Promise<void> {
  writeSetting(SETTING_ENABLED, enabled ? '1' : '0');
}

/**
 * 切换形态
 *
 * 同一个 BrowserWindow 只改尺寸与位置（transparent 是创建期参数，运行时改不了，
 * 故两形态共用一套窗口参数，不做窗口重建）。
 */
export async function setMiniFormFactor(form: MiniFormFactor): Promise<void> {
  try {
    currentForm = form === 'card' ? 'card' : 'pill';
    writeSetting(SETTING_FORM, currentForm);

    if (miniWin && !miniWin.isDestroyed()) {
      const bounds = await computeBounds(currentForm, expanded);
      miniWin.setBounds(bounds);
      // 通知渲染层切换布局模板
      miniWin.webContents.send('mini:form-changed', { form: currentForm });
    }
  } catch (err: any) {
    console.error('[MiniWindow] 切换形态失败:', err?.message || err);
  }
}

// ========== 位置计算 ==========

/** 默认位置：胶囊贴工作区底部居中（留 12px），卡片靠右下 */
function defaultBounds(form: MiniFormFactor, isExpanded: boolean) {
  const spec = FORM_FACTORS[form];
  const display = screen.getPrimaryDisplay();
  const area = display.workArea;
  const height = isExpanded ? spec.expandedHeight : spec.foldedHeight;

  if (form === 'pill') {
    return {
      x: area.x + Math.floor((area.width - spec.width) / 2),
      y: area.y + area.height - height - 12,
      width: spec.width,
      height,
    };
  }
  return {
    x: area.x + area.width - spec.width - 24,
    y: area.y + area.height - height - 56,
    width: spec.width,
    height,
  };
}

/**
 * 计算目标边界
 *
 * 优先用记忆位置（按形态分键，避免两种尺寸互相污染），
 * 记忆位置已不在任何显示器可视区时回落默认位置（拔掉外接屏的常见场景）。
 */
async function computeBounds(form: MiniFormFactor, isExpanded: boolean) {
  const spec = FORM_FACTORS[form];
  const height = isExpanded ? spec.expandedHeight : spec.foldedHeight;
  const fallback = defaultBounds(form, isExpanded);

  const raw = await readSetting(BOUNDS_KEY[form]);
  if (!raw) return fallback;

  try {
    const saved = JSON.parse(raw) as { x: number; y: number };
    if (typeof saved.x !== 'number' || typeof saved.y !== 'number') return fallback;

    // 记忆的是折叠态左上角；展开时按锚点规则换算
    const x = saved.x;
    let y = saved.y;
    if (isExpanded) {
      if (spec.anchorBottom) {
        y = saved.y + spec.foldedHeight - spec.expandedHeight;
      }
    }

    // 可视性校验：至少要有 40px 落在某个显示器工作区内
    const visible = screen.getAllDisplays().some((d) => {
      const a = d.workArea;
      return x + spec.width > a.x + 40 && x < a.x + a.width - 40 &&
             y + height > a.y && y < a.y + a.height;
    });
    if (!visible) return fallback;

    return { x, y, width: spec.width, height };
  } catch (err: any) {
    console.warn('[MiniWindow] 解析记忆位置失败，回落默认位置:', err?.message || err);
    return fallback;
  }
}

/** 拖动结束后防抖保存折叠态位置（展开态位置由折叠态推导，不单独存） */
function scheduleSaveBounds(win: BrowserWindow): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      if (win.isDestroyed() || expanded) return;
      const b = win.getBounds();
      writeSetting(BOUNDS_KEY[currentForm], JSON.stringify({ x: b.x, y: b.y }));
    } catch (err: any) {
      console.warn('[MiniWindow] 保存位置失败:', err?.message || err);
    }
  }, 400);
}

// ========== 创建 / 显示 / 隐藏 ==========

/**
 * 创建（或复用）mini 窗口
 *
 * @param owner 主窗口，仅用于开发期定位调试；mini 是独立顶层窗口，不设 parent
 */
export async function createMiniWindow(): Promise<BrowserWindow | null> {
  // 已存在则直接返回，避免重复创建与重复注册事件
  if (miniWin && !miniWin.isDestroyed()) return miniWin;

  try {
    await loadMiniFormFactor();
    const bounds = await computeBounds(currentForm, false);

    miniWin = new BrowserWindow({
      ...bounds,
      show: false,
      frame: false,
      transparent: true,
      hasShadow: false,
      resizable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      backgroundColor: '#00000000',
      title: 'KikoAI · mini',
      // 无边框窗口不显示图标，此处不传 icon，避免相对路径解析歧义
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        nodeIntegration: false,
        contextIsolation: true,
        // 常驻窗口被遮挡时仍需刷新状态与动画
        backgroundThrottling: false,
      },
    });

    // 置顶层级：Windows 忽略 level，macOS 用 floating 避免压住系统面板
    try {
      miniWin.setAlwaysOnTop(true, 'floating');
    } catch {
      // 部分平台不支持 level 参数，退化为普通置顶即可
    }

    miniWin.on('moved', () => {
      if (miniWin) scheduleSaveBounds(miniWin);
    });

    miniWin.on('closed', () => {
      miniWin = null;
      expanded = false;
    });

    // 外部链接一律交给系统浏览器，mini 内不开子窗口
    miniWin.webContents.setWindowOpenHandler((details) => {
      shell.openExternal(details.url);
      return { action: 'deny' };
    });

    const query = { mode: 'mini', form: currentForm };
    if (app.isPackaged) {
      const distDir = process.env.DIST || path.join(__dirname, '../dist');
      await miniWin.loadFile(path.join(distDir, 'index.html'), { query });
    } else {
      const devUrl = (process.env.VITE_DEV_SERVER_URL || 'http://localhost:5173').replace(/\/$/, '');
      await miniWin.loadURL(`${devUrl}/?${new URLSearchParams(query).toString()}`);
    }

    return miniWin;
  } catch (err: any) {
    console.error('[MiniWindow] 创建失败:', err?.message || err);
    miniWin = null;
    return null;
  }
}

/** 显示 mini（不抢焦点，避免打断用户正在做的事） */
export async function showMiniWindow(): Promise<void> {
  const win = await createMiniWindow();
  if (!win || win.isDestroyed()) return;
  try {
    win.showInactive();
  } catch (err: any) {
    console.warn('[MiniWindow] 显示失败:', err?.message || err);
  }
}

export function hideMiniWindow(): void {
  try {
    if (miniWin && !miniWin.isDestroyed()) miniWin.hide();
  } catch (err: any) {
    console.warn('[MiniWindow] 隐藏失败:', err?.message || err);
  }
}

export function getMiniWindow(): BrowserWindow | null {
  return miniWin && !miniWin.isDestroyed() ? miniWin : null;
}

export function isMiniWindowVisible(): boolean {
  const win = getMiniWindow();
  return !!win && win.isVisible();
}

export function destroyMiniWindow(): void {
  try {
    if (miniWin && !miniWin.isDestroyed()) miniWin.destroy();
  } catch (err: any) {
    console.warn('[MiniWindow] 销毁失败:', err?.message || err);
  } finally {
    miniWin = null;
    expanded = false;
  }
}

/**
 * 展开 / 收起输入行
 *
 * 通过窗口增高实现（详见文件头说明）；胶囊形态保持底边不动向上长，
 * 否则贴底展开会直接顶出屏幕。
 */
export async function setMiniExpanded(next: boolean): Promise<void> {
  try {
    const win = getMiniWindow();
    if (!win) return;
    if (expanded === next) return;
    expanded = next;

    const spec = FORM_FACTORS[currentForm];
    const height = next ? spec.expandedHeight : spec.foldedHeight;
    const b = win.getBounds();
    const y = spec.anchorBottom ? b.y + b.height - height : b.y;

    // 展开时先放宽最小尺寸限制，避免 setBounds 被 clamp
    win.setBounds({ x: b.x, y, width: spec.width, height });
    win.webContents.send('mini:expanded-changed', { expanded: next });
  } catch (err: any) {
    console.error('[MiniWindow] 切换展开态失败:', err?.message || err);
  }
}

export function isMiniExpanded(): boolean {
  return expanded;
}

// ========== IPC ==========

/** 注册 mini 窗口相关 IPC（main.ts 单点调用一次） */
export function registerMiniWindowHandlers(): void {
  ipcMain.handle('mini:get-form', async () => {
    const form = await loadMiniFormFactor();
    return { success: true, form, spec: FORM_FACTORS[form] };
  });

  ipcMain.handle('mini:set-form', async (_e, form: MiniFormFactor) => {
    await setMiniFormFactor(form);
    return { success: true, form: currentForm };
  });

  ipcMain.handle('mini:set-expanded', async (_e, next: boolean) => {
    await setMiniExpanded(!!next);
    return { success: true, expanded };
  });

  ipcMain.handle('mini:is-enabled', async () => {
    return { success: true, enabled: await isMiniEnabled() };
  });
  // 注意：mini:set-enabled 由 window-mode 注册（关闭时需要同步窗口模式），此处不再注册
}
