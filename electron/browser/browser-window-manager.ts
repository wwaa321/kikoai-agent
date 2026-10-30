/**
 * BrowserWindowManager — 内置浏览器窗口管理器
 *
 * 管理两种浏览器模式：
 * 1. 独立 BrowserWindow — Agent 调用 web_open 时使用，全屏浏览
 * 2. 内嵌 BrowserView — 用户点击侧边栏时使用，嵌入主窗口指定区域
 *
 * 安全策略：
 * - 禁用 Node.js（nodeIntegration: false）
 * - 启用上下文隔离（contextIsolation: true）
 * - 启用沙箱（sandbox: true）
 * - 禁用 webview 标签
 * - 所有新窗口请求在当前窗口内导航
 */

import { BrowserWindow, BrowserView, ipcMain, shell, Rectangle, session, Session } from 'electron';
import path from 'path';

/**
 * 允许交给系统处理的非 Web 协议
 * 这类链接（邮件、电话、短信）在浏览器视图中无法渲染，交给 shell 打开更合理
 * 其余非 http(s) 协议（javascript: / file: / data: 等）一律拦截，避免安全风险
 */
const EXTERNAL_SCHEMES = new Set(['mailto:', 'tel:', 'sms:', 'callto:']);

/** 可通过 HTTPS→HTTP 回退恢复的 TLS/连接类错误码 */
const TLS_ERROR_CODES = [
  -107, // ERR_SSL_PROTOCOL_ERROR
  -109, // ERR_SSL_VERSION_OR_CIPHER_MISMATCH
  -200, // ERR_CERT_COMMON_NAME_INVALID
  -102, // ERR_CONNECTION_REFUSED
  -101, // ERR_CONNECTION_RESET
  -118, // ERR_CONNECTION_TIMED_OUT
];

export class BrowserWindowManager {
  /** 独立浏览器窗口（Agent 专用） */
  private browserWin: BrowserWindow | null = null;
  /** 主窗口引用 */
  private mainWin: BrowserWindow;
  /** 内嵌浏览器视图（用户在主窗口内浏览时使用） */
  private embeddedView: BrowserView | null = null;
  /** 内嵌视图是否可见 */
  private embeddedVisible: boolean = false;
  /**
   * 浏览器专用会话（与主应用隔离的持久分区）
   * 用途：仅在浏览器内容上应用权限/下载策略，不影响主窗口渲染进程
   */
  private browserSession: Session;

  constructor(mainWindow: BrowserWindow) {
    this.mainWin = mainWindow;

    // 浏览器内容使用独立持久分区：Cookie/缓存与应用主窗口隔离
    this.browserSession = session.fromPartition('persist:kiko-browser');

    // 权限策略：浏览器面板没有权限弹窗 UI，除全屏外一律拒绝（避免 Electron 默认全放行）
    this.browserSession.setPermissionRequestHandler((_wc, permission, callback) => {
      callback(permission === 'fullscreen');
    });
    this.browserSession.setPermissionCheckHandler((_wc, permission) => permission === 'fullscreen');

    // 下载：转成事件通知渲染层，让用户至少知道"正在下载什么"
    this.browserSession.on('will-download', (_event, item) => {
      this.notifyMain('browser:download-started', {
        filename: item.getFilename(),
        url: item.getURL(),
        totalBytes: item.getTotalBytes(),
      });
      item.on('done', (_e, state) => {
        this.notifyMain('browser:download-done', {
          filename: item.getFilename(),
          state, // completed / cancelled / interrupted
        });
      });
    });

    this.registerIPC();
  }

  // ==================== 独立窗口模式 ====================

  /** 创建或聚焦独立浏览器窗口 */
  createBrowserWindow(url?: string): BrowserWindow {
    // 如果已有浏览器窗口，聚焦并导航
    if (this.browserWin && !this.browserWin.isDestroyed()) {
      this.browserWin.focus();
      // 非 Web 协议不导航：外部协议交给系统，危险协议直接拦截
      if (url && !this.handleNonWebUrl(url)) this.browserWin.webContents.loadURL(url);
      return this.browserWin;
    }

    this.browserWin = new BrowserWindow({
      width: 1024,
      height: 720,
      minWidth: 600,
      minHeight: 400,
      title: 'KikoAI Browser',
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, '..', 'browser-preload.js'),
        session: this.browserSession,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webviewTag: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
      },
    });

    // 安全策略：所有新窗口请求都在当前浏览器窗口中打开
    // 非 http(s) 链接（mailto/tel 等）交给系统处理，其余协议直接拦截
    this.browserWin.webContents.setWindowOpenHandler((details) => {
      if (this.handleNonWebUrl(details.url)) return { action: 'deny' };
      this.browserWin?.webContents.loadURL(details.url);
      return { action: 'deny' };
    });

    // 同窗口导航也拦截非 Web 协议（如点击 mailto 链接）
    this.browserWin.webContents.on('will-navigate', (event, url) => {
      if (this.handleNonWebUrl(url)) event.preventDefault();
    });

    // 导航事件通知主窗口
    this.browserWin.webContents.on('did-navigate', (_event, url) => {
      this.notifyMain('browser:navigation-event', {
        type: 'navigate',
        url,
        source: 'standalone',
        canGoBack: this.browserWin?.webContents.canGoBack() ?? false,
        canGoForward: this.browserWin?.webContents.canGoForward() ?? false,
      });
    });

    // 窗口关闭时清理引用
    this.browserWin.on('closed', () => {
      this.browserWin = null;
      this.notifyMain('browser:closed');
    });

    if (url && !this.handleNonWebUrl(url)) {
      this.browserWin.loadURL(url);
    } else {
      this.browserWin.loadURL('about:blank');
    }

    return this.browserWin;
  }

  // ==================== 内嵌视图模式 ====================

  /** 创建内嵌 BrowserView（如果尚未创建） */
  private ensureEmbeddedView(): BrowserView {
    if (this.embeddedView) {
      return this.embeddedView;
    }

    this.embeddedView = new BrowserView({
      webPreferences: {
        preload: path.join(__dirname, '..', 'browser-preload.js'),
        session: this.browserSession,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webviewTag: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
      },
    });

    // 安全策略：新窗口请求在当前内嵌视图中导航
    // 非 http(s) 链接交给系统处理，其余协议直接拦截
    this.embeddedView.webContents.setWindowOpenHandler((details) => {
      if (this.handleNonWebUrl(details.url)) return { action: 'deny' };
      this.embeddedView?.webContents.loadURL(details.url);
      return { action: 'deny' };
    });

    // 同窗口导航拦截非 Web 协议，避免白屏或加载错误页
    this.embeddedView.webContents.on('will-navigate', (event, url) => {
      if (this.handleNonWebUrl(url)) event.preventDefault();
    });

    // 捕获 BrowserView 渲染进程的控制台输出
    this.embeddedView.webContents.on('console-message', (_event, level, message) => {
      // 只输出警告和错误级别，避免刷屏
      if (level >= 2) {
        console.log('[EmbeddedView console]', message);
      }
    });

    // 注入 CSS 确保所有页面在窄视口下自适应，并保留水平滚动条作为兜底
    this.embeddedView.webContents.on('did-finish-load', () => {
      // 页面加载完成后更新导航按钮状态
      this.notifyMain('browser:embedded-navigation', {
        type: 'navigate',
        url: this.embeddedView?.webContents.getURL() ?? '',
        inPage: false, // 文档级导航
        canGoBack: this.embeddedView?.webContents.canGoBack() ?? false,
        canGoForward: this.embeddedView?.webContents.canGoForward() ?? false,
      });

      this.embeddedView?.webContents.insertCSS(`
        *, *::before, *::after { box-sizing: border-box !important; }
        html {
          overflow-x: auto !important;
          overflow-y: auto !important;
        }
        body {
          overflow-x: auto !important;
          overflow-y: auto !important;
          word-wrap: break-word !important;
          word-break: break-word !important;
        }
        img, video, iframe, table, pre, code {
          max-width: 100% !important;
          height: auto !important;
        }
        /* 滚动条美化：与 KikoAI 应用整体风格一致（透明轨道 + 半透明滑块 + hover 加深）
           仅作用于 html/body 主滚动条，不破坏网页内部滚动区域的原有设计
           通过 prefers-color-scheme 适配系统暗/亮模式 */
        html::-webkit-scrollbar,
        body::-webkit-scrollbar {
          width: 8px !important;
          height: 8px !important;
        }
        html::-webkit-scrollbar-track,
        body::-webkit-scrollbar-track {
          background: transparent !important;
        }
        html::-webkit-scrollbar-thumb,
        body::-webkit-scrollbar-thumb {
          background: rgba(255, 255, 255, 0.15) !important;
          border-radius: 4px !important;
        }
        html::-webkit-scrollbar-thumb:hover,
        body::-webkit-scrollbar-thumb:hover {
          background: rgba(255, 255, 255, 0.25) !important;
        }
        /* 亮色系统主题下使用深色滑块，与 KikoAI light-theme 滚动条一致 */
        @media (prefers-color-scheme: light) {
          html::-webkit-scrollbar-thumb,
          body::-webkit-scrollbar-thumb {
            background: rgba(0, 0, 0, 0.15) !important;
          }
          html::-webkit-scrollbar-thumb:hover,
          body::-webkit-scrollbar-thumb:hover {
            background: rgba(0, 0, 0, 0.25) !important;
          }
        }
        /* Firefox 滚动条：thin 风格 + 透明轨道 */
        html, body {
          scrollbar-width: thin !important;
          scrollbar-color: rgba(128, 128, 128, 0.4) transparent !important;
        }
      `).catch(() => { /* 忽略注入失败（如 about:blank 等特殊页面） */ });
    });

    // HTTPS→HTTP 回退：当 HTTPS 连接失败时（如网站只支持 HTTP），自动尝试 HTTP
    this.embeddedView.webContents.on(
      'did-fail-load',
      (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
        // 仅处理主框架加载失败
        if (!isMainFrame) return;

        // 排除用户主动停止加载（-3 ABORTED）和忽略的错误码
        if (errorCode === -3 || errorCode === 0) return;

        // TLS/连接类错误且为 HTTPS 时，尝试降级到 HTTP
        if (TLS_ERROR_CODES.includes(errorCode) && validatedURL.startsWith('https://')) {
          const httpUrl = validatedURL.replace(/^https:\/\//, 'http://');
          // 通知渲染层正在回退到 HTTP
          this.notifyMain('browser:embedded-fallback-http', {
            fromUrl: validatedURL,
            toUrl: httpUrl,
          });
          // 延迟一小段时间确保通知先到达，然后导航到 HTTP 版本
          setTimeout(() => {
            this.embeddedView?.webContents.loadURL(httpUrl);
          }, 300);
          return;
        }

        // 其余失败（DNS 解析失败、超时、证书错误等）没有内置错误页，
        // 这里主动通知渲染层展示失败提示，避免用户只看到一片空白
        this.notifyMain('browser:embedded-load-failed', {
          url: validatedURL,
          errorCode,
          errorDescription,
        });
      }
    );

    // 导航事件通知渲染进程（更新 OmniBar URL 和导航按钮状态）
    this.embeddedView.webContents.on('did-navigate', (_event, url) => {
      // did-navigate 时导航历史可能尚未完全更新，延迟一帧再读取 canGoBack/canGoForward
      setImmediate(() => {
        this.notifyMain('browser:embedded-navigation', {
          type: 'navigate',
          url,
          inPage: false, // 文档级导航
          canGoBack: this.embeddedView?.webContents.canGoBack() ?? false,
          canGoForward: this.embeddedView?.webContents.canGoForward() ?? false,
        });
      });
    });

    // SPA 页内导航（如 hash 变化、pushState）也需要更新导航状态
    this.embeddedView.webContents.on('did-navigate-in-page', (_event, url) => {
      setImmediate(() => {
        this.notifyMain('browser:embedded-navigation', {
          type: 'navigate',
          url,
          inPage: true, // 页内导航，不算新页面
          canGoBack: this.embeddedView?.webContents.canGoBack() ?? false,
          canGoForward: this.embeddedView?.webContents.canGoForward() ?? false,
        });
      });
    });

    // 页面标题更新
    this.embeddedView.webContents.on('page-title-updated', (_event, title) => {
      this.notifyMain('browser:embedded-navigation', {
        type: 'title-updated',
        title,
        url: this.embeddedView?.webContents.getURL() ?? '',
      });
    });

    // 加载状态事件（用于前端进度条动画）
    this.embeddedView.webContents.on('did-start-loading', () => {
      this.notifyMain('browser:embedded-loading-state', { loading: true });
    });
    this.embeddedView.webContents.on('did-stop-loading', () => {
      this.notifyMain('browser:embedded-loading-state', { loading: false });
    });

    return this.embeddedView;
  }

  /** 将 bounds 钳制到主窗口内容区内，防止 BrowserView 超出右边界 */
  private clampBounds(bounds: Rectangle): Rectangle {
    const [contentWidth, contentHeight] = this.mainWin.getContentSize();
    // 前端 calcBounds 已使用 Math.floor 防溢出，这里只留 1px 兜底即可
    const margin = 1;

    const clamped = {
      x: Math.max(0, bounds.x),
      y: Math.max(0, bounds.y),
      width: Math.max(0, Math.min(bounds.width, contentWidth - bounds.x - margin)),
      height: Math.max(0, Math.min(bounds.height, contentHeight - bounds.y - margin)),
    };

    return clamped;
  }

  /** 显示内嵌浏览器视图，并设置 bounds */
  showEmbeddedView(bounds: Rectangle) {
    const view = this.ensureEmbeddedView();

    // 首次添加到主窗口
    if (!this.mainWin.getBrowserView()) {
      this.mainWin.setBrowserView(view);
    }

    view.setBounds(this.clampBounds(bounds));
    // 恢复声音（隐藏期间静音，见 hideEmbeddedView）
    view.webContents.setAudioMuted(false);
    this.embeddedVisible = true;
  }

  /** 隐藏内嵌浏览器视图（不销毁，保留浏览状态） */
  hideEmbeddedView() {
    if (this.embeddedView && this.embeddedVisible) {
      // 将 bounds 移出可见区域，而非移除 BrowserView
      // 这样可以保留页面状态，切换回来时无需重新加载
      const currentBounds = this.embeddedView.getBounds();
      this.embeddedView.setBounds({ ...currentBounds, y: -10000 });
      // 页面仍在后台运行（JS/网络/媒体），静音避免用户切走后还有声音
      this.embeddedView.webContents.setAudioMuted(true);
      this.embeddedVisible = false;
    }
  }

  /**
   * 彻底销毁内嵌视图（禁用浏览器工具时调用）
   * 释放渲染进程与事件监听，避免工具关闭后视图仍挂在主窗口上
   */
  closeEmbeddedView() {
    const view = this.embeddedView;
    if (!view) return;

    this.embeddedView = null;
    this.embeddedVisible = false;

    // 先从主窗口移除，避免销毁后留下空白残影
    try {
      if (this.mainWin && !this.mainWin.isDestroyed() && this.mainWin.getBrowserView() === view) {
        this.mainWin.setBrowserView(null);
      }
    } catch (err) {
      console.warn('[BrowserWindowManager] 移除内嵌视图失败:', err);
    }

    // 关闭并销毁 webContents（不等待 beforeunload，避免页面阻止关闭）
    try {
      view.webContents.close({ waitForBeforeUnload: false });
    } catch (err) {
      console.warn('[BrowserWindowManager] 销毁内嵌视图失败:', err);
    }
  }

  /** 更新内嵌视图的 bounds（主窗口 resize 时调用） */
  updateEmbeddedBounds(bounds: Rectangle) {
    if (this.embeddedView && this.embeddedVisible) {
      this.embeddedView.setBounds(this.clampBounds(bounds));
    }
  }

  /** 内嵌视图导航到指定 URL */
  embeddedNavigate(url: string) {
    // 非 Web 协议不导航：外部协议交给系统，危险协议直接拦截
    if (this.handleNonWebUrl(url)) return;
    const view = this.ensureEmbeddedView();
    view.webContents.loadURL(url);
  }

  /** 内嵌视图后退 */
  embeddedGoBack() {
    this.embeddedView?.webContents.goBack();
  }

  /** 内嵌视图前进 */
  embeddedGoForward() {
    this.embeddedView?.webContents.goForward();
  }

  /** 内嵌视图刷新 */
  embeddedReload() {
    this.embeddedView?.webContents.reload();
  }

  /** 内嵌视图停止加载 */
  embeddedStop() {
    this.embeddedView?.webContents.stop();
  }

  /** 获取内嵌视图当前 URL */
  getEmbeddedURL(): string {
    return this.embeddedView?.webContents.getURL() ?? '';
  }

  /** 内嵌视图是否已加载过页面 */
  hasEmbeddedContent(): boolean {
    if (!this.embeddedView) return false;
    const url = this.embeddedView.webContents.getURL();
    // 排除 about:blank 等初始状态
    return !!url && url !== '' && url !== 'about:blank';
  }

  /** 内嵌视图是否可见 */
  isEmbeddedVisible(): boolean {
    return this.embeddedVisible;
  }

  // ==================== 通用方法 ====================

  /**
   * 绑定新的主窗口（macOS activate 重建窗口时调用）
   * IPC handler 在构造函数中注册一次，重建窗口时只能换引用，不能重建实例，
   * 否则会重复注册 ipcMain.handle 并抛出 "second handler" 错误
   */
  attachWindow(mainWindow: BrowserWindow) {
    // 旧窗口上的内嵌视图已随窗口销毁，清空引用避免继续操作失效对象
    this.embeddedView = null;
    this.embeddedVisible = false;
    // 独立浏览器窗口在"所有窗口关闭"时已不存在，同样清空引用
    this.browserWin = null;
    this.mainWin = mainWindow;
  }

  /**
   * 向主窗口发送事件（窗口已销毁时静默跳过）
   * 避免窗口重建/关闭的间隙里 send 抛 "Object has been destroyed"
   */
  private notifyMain(channel: string, payload?: any) {
    if (!this.mainWin || this.mainWin.isDestroyed()) return;
    if (payload === undefined) {
      this.mainWin.webContents.send(channel);
    } else {
      this.mainWin.webContents.send(channel, payload);
    }
  }

  /**
   * 处理非 Web 协议 URL
   * @returns true 表示已处理（外部协议已交给系统 / 危险协议已拦截），调用方不应再导航
   */
  private handleNonWebUrl(url: string): boolean {
    // 空白 URL 不处理
    if (!url) return false;

    let protocol = '';
    try {
      protocol = new URL(url).protocol.toLowerCase();
    } catch {
      // URL 无法解析时不拦截，交给 Chromium 自行处理（如 about:blank）
      return false;
    }

    // http/https/about/blob/data 由 Chromium 内部处理，放行
    if (!protocol || protocol === 'http:' || protocol === 'https:' || protocol === 'about:' || protocol === 'blob:') {
      return false;
    }

    // 邮件/电话等外部协议交给操作系统
    if (EXTERNAL_SCHEMES.has(protocol)) {
      shell.openExternal(url).catch((err) => {
        console.warn('[BrowserWindowManager] 打开外部协议失败:', url, err);
      });
      return true;
    }

    // 其余协议（javascript: / file: / 自定义 App 协议等）直接拦截
    console.warn('[BrowserWindowManager] 已拦截不支持的协议导航:', url);
    return true;
  }

  /** 独立窗口导航 */
  navigateTo(url: string) {
    if (this.browserWin && !this.browserWin.isDestroyed()) {
      this.browserWin.webContents.loadURL(url);
    }
  }

  goBack() { this.browserWin?.webContents.goBack(); }
  goForward() { this.browserWin?.webContents.goForward(); }
  reload() { this.browserWin?.webContents.reload(); }

  getCurrentURL(): string {
    return this.browserWin?.webContents.getURL() ?? '';
  }

  close() {
    if (this.browserWin && !this.browserWin.isDestroyed()) {
      this.browserWin.close();
    }
  }

  isOpen(): boolean {
    return this.browserWin !== null && !this.browserWin.isDestroyed();
  }

  getBrowserWindow(): BrowserWindow | null {
    return this.browserWin;
  }

  /** 销毁管理器，清理所有资源 */
  destroy() {
    this.close();
    if (this.embeddedView) {
      this.mainWin.setBrowserView(null);
      // BrowserView 没有 close 方法，置空即可
      this.embeddedView = null;
    }
  }

  // ==================== IPC 注册 ====================

  private registerIPC() {
    // --- 独立窗口 IPC ---

    ipcMain.handle('browser:open', async (_event, args: { url?: string }) => {
      this.createBrowserWindow(args.url);
      return { success: true };
    });

    ipcMain.handle('browser:close', async () => {
      this.close();
      return { success: true };
    });

    ipcMain.handle('browser:navigate', async (_event, args: { url: string }) => {
      this.navigateTo(args.url);
      return { success: true };
    });

    ipcMain.handle('browser:go-back', async () => {
      this.goBack();
      return { success: true };
    });

    ipcMain.handle('browser:go-forward', async () => {
      this.goForward();
      return { success: true };
    });

    ipcMain.handle('browser:reload', async () => {
      this.reload();
      return { success: true };
    });

    ipcMain.handle('browser:get-current-url', async () => {
      return this.getCurrentURL();
    });

    ipcMain.handle('browser:is-open', async () => {
      return this.isOpen();
    });

    ipcMain.handle('browser:open-external', async (_event, args: { url: string }) => {
      await shell.openExternal(args.url);
      return { success: true };
    });

    // --- 内嵌视图 IPC ---

    /** 显示内嵌浏览器视图 */
    ipcMain.handle('browser:embedded-show', async (_event, args: { bounds: Rectangle }) => {
      this.showEmbeddedView(args.bounds);
      return { success: true };
    });

    /** 隐藏内嵌浏览器视图 */
    ipcMain.handle('browser:embedded-hide', async () => {
      this.hideEmbeddedView();
      return { success: true };
    });

    /** 彻底关闭内嵌视图（禁用浏览器工具时调用，释放渲染进程） */
    ipcMain.handle('browser:embedded-close', async () => {
      this.closeEmbeddedView();
      return { success: true };
    });

    /** 更新内嵌视图 bounds */
    ipcMain.handle('browser:embedded-update-bounds', async (_event, args: { bounds: Rectangle }) => {
      this.updateEmbeddedBounds(args.bounds);
      return { success: true };
    });

    /** 内嵌视图导航 */
    ipcMain.handle('browser:embedded-navigate', async (_event, args: { url: string }) => {
      this.embeddedNavigate(args.url);
      return { success: true };
    });

    /** 内嵌视图后退 */
    ipcMain.handle('browser:embedded-go-back', async () => {
      this.embeddedGoBack();
      return { success: true };
    });

    /** 内嵌视图前进 */
    ipcMain.handle('browser:embedded-go-forward', async () => {
      this.embeddedGoForward();
      return { success: true };
    });

    /** 内嵌视图刷新 */
    ipcMain.handle('browser:embedded-reload', async () => {
      this.embeddedReload();
      return { success: true };
    });

    /** 内嵌视图停止加载 */
    ipcMain.handle('browser:embedded-stop', async () => {
      this.embeddedStop();
      return { success: true };
    });

    /** 获取内嵌视图当前 URL */
    ipcMain.handle('browser:embedded-get-url', async () => {
      return this.getEmbeddedURL();
    });

    /** 内嵌视图是否有内容 */
    ipcMain.handle('browser:embedded-has-content', async () => {
      return this.hasEmbeddedContent();
    });

    // --- 划词选择事件（BrowserView preload → 主窗口渲染进程） ---

    /**
     * 判断事件是否来自内嵌视图
     * 独立浏览器窗口与内嵌视图共用同一 preload，若不区分来源，
     * 在独立窗口里划词会误触发主窗口侧边栏的划词气泡
     */
    const isFromEmbedded = (sender: Electron.WebContents) =>
      !!this.embeddedView && sender === this.embeddedView.webContents;

    /** 文字被选中：仅内嵌视图的划词转发到主窗口 */
    ipcMain.on('browser:text-selected', (event, data: { text: string; sourceUrl: string; sourceTitle: string }) => {
      if (!isFromEmbedded(event.sender)) return;
      this.notifyMain('browser:embedded-text-selected', data);
    });

    /** 选中文字被清除：同样只处理内嵌视图 */
    ipcMain.on('browser:text-selection-cleared', (event) => {
      if (!isFromEmbedded(event.sender)) return;
      this.notifyMain('browser:embedded-text-selection-cleared');
    });

    /** 提取内嵌 BrowserView 当前页面的文本内容（用于 AI 问答/摘要） */
    ipcMain.handle('browser:embedded-extract-content', async () => {
      if (!this.embeddedView || !this.embeddedVisible) {
        return { success: false, error: '没有打开的网页' };
      }

      try {
        const extracted = await this.embeddedView.webContents.executeJavaScript(`
          (function() {
            var title = document.title || '';
            var url = window.location.href;

            // 策略1：语义标签提取
            var semanticEl = document.querySelector('article')
              || document.querySelector('main')
              || document.querySelector('[role="main"]');

            if (semanticEl) {
              var clone = semanticEl.cloneNode(true);
              ['script', 'style', 'nav', 'header', 'footer', 'aside', '.ad', '.advertisement', '.sidebar'].forEach(function(tag) {
                clone.querySelectorAll(tag).forEach(function(el) { el.remove(); });
              });
              var text = (clone.textContent || '').replace(/\\s+/g, ' ').trim();
              if (text.length > 200) {
                return { title: title, url: url, content: text, method: 'semantic' };
              }
            }

            // 策略2：body 文本提取
            var body = document.body;
            if (body) {
              var clone = body.cloneNode(true);
              ['script', 'style', 'nav', 'header', 'footer', 'aside', '.ad', '.advertisement', '.sidebar', '.comment', '.comments'].forEach(function(tag) {
                clone.querySelectorAll(tag).forEach(function(el) { el.remove(); });
              });
              var text = (clone.textContent || '').replace(/\\s+/g, ' ').trim();
              return { title: title, url: url, content: text, method: 'body' };
            }

            return { title: title, url: url, content: '', method: 'none' };
          })()
        `);

        if (!extracted || !extracted.content) {
          return { success: false, error: '无法提取页面内容' };
        }

        // 截断过长内容（AI 上下文有限）
        const MAX_LENGTH = 8000;
        let content = extracted.content;
        if (content.length > MAX_LENGTH) {
          content = content.substring(0, MAX_LENGTH) + '\n\n[...内容已截断]';
        }

        return {
          success: true,
          data: {
            title: extracted.title,
            url: extracted.url,
            content: content,
            method: extracted.method,
          },
        };
      } catch (err: any) {
        return { success: false, error: `提取内容失败: ${err.message}` };
      }
    });

    // ========== 提取内嵌 BrowserView 当前页面的 Markdown 内容（用于保存为笔记） ==========
    ipcMain.handle('browser:embedded-extract-markdown', async () => {
      if (!this.embeddedView || !this.embeddedVisible) {
        return { success: false, error: '没有打开的网页' };
      }

      try {
        // 先提取 HTML 内容，再在主进程中用 Turndown 转为 Markdown
        const extracted = await this.embeddedView.webContents.executeJavaScript(`
          (function() {
            var title = document.title || '';
            var url = window.location.href;

            // 策略1：语义标签提取
            var semanticEl = document.querySelector('article')
              || document.querySelector('main')
              || document.querySelector('[role="main"]');

            if (semanticEl) {
              var clone = semanticEl.cloneNode(true);
              ['script', 'style', 'nav', 'header', 'footer', 'aside', '.ad', '.advertisement', '.sidebar'].forEach(function(tag) {
                clone.querySelectorAll(tag).forEach(function(el) { el.remove(); });
              });
              var html = clone.innerHTML;
              var text = (clone.textContent || '').replace(/\\s+/g, ' ').trim();
              if (text.length > 200) {
                return { title: title, url: url, html: html, text: text, method: 'semantic' };
              }
            }

            // 策略2：body 提取
            var body = document.body;
            if (body) {
              var clone = body.cloneNode(true);
              ['script', 'style', 'nav', 'header', 'footer', 'aside', '.ad', '.advertisement', '.sidebar', '.comment', '.comments'].forEach(function(tag) {
                clone.querySelectorAll(tag).forEach(function(el) { el.remove(); });
              });
              var html = clone.innerHTML;
              var text = (clone.textContent || '').replace(/\\s+/g, ' ').trim();
              return { title: title, url: url, html: html, text: text, method: 'body' };
            }

            return { title: title, url: url, html: '', text: '', method: 'none' };
          })()
        `);

        if (!extracted || (!extracted.html && !extracted.text)) {
          return { success: false, error: '无法提取页面内容' };
        }

        // 使用 Turndown 将 HTML 转为 Markdown
        let markdownContent = '';
        if (extracted.html) {
          try {
            const TurndownService = require('turndown');
            const turndown = new TurndownService({
              headingStyle: 'atx',
              bulletListMarker: '-',
              codeBlockStyle: 'fenced',
            });
            markdownContent = turndown.turndown(extracted.html);
          } catch {
            // Turndown 转换失败，回退到纯文本
            markdownContent = extracted.text || '';
          }
        } else {
          markdownContent = extracted.text || '';
        }

        // 截断过长内容
        const MAX_LENGTH = 50000;
        if (markdownContent.length > MAX_LENGTH) {
          markdownContent = markdownContent.substring(0, MAX_LENGTH) + '\n\n[...内容已截断]';
        }

        return {
          success: true,
          data: {
            title: extracted.title,
            url: extracted.url,
            markdown: markdownContent,
            method: extracted.method,
          },
        };
      } catch (err: any) {
        return { success: false, error: `提取内容失败: ${err.message}` };
      }
    });
  }
}
