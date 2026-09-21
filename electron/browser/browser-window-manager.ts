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

import { BrowserWindow, BrowserView, ipcMain, shell, Rectangle } from 'electron';
import path from 'path';

export class BrowserWindowManager {
  /** 独立浏览器窗口（Agent 专用） */
  private browserWin: BrowserWindow | null = null;
  /** 主窗口引用 */
  private mainWin: BrowserWindow;
  /** 内嵌浏览器视图（用户在主窗口内浏览时使用） */
  private embeddedView: BrowserView | null = null;
  /** 内嵌视图是否可见 */
  private embeddedVisible: boolean = false;

  constructor(mainWindow: BrowserWindow) {
    this.mainWin = mainWindow;
    this.registerIPC();
  }

  // ==================== 独立窗口模式 ====================

  /** 创建或聚焦独立浏览器窗口 */
  createBrowserWindow(url?: string): BrowserWindow {
    // 如果已有浏览器窗口，聚焦并导航
    if (this.browserWin && !this.browserWin.isDestroyed()) {
      this.browserWin.focus();
      if (url) this.browserWin.webContents.loadURL(url);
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
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webviewTag: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
      },
    });

    // 安全策略：所有新窗口请求都在当前浏览器窗口中打开
    this.browserWin.webContents.setWindowOpenHandler((details) => {
      this.browserWin?.webContents.loadURL(details.url);
      return { action: 'deny' };
    });

    // 导航事件通知主窗口
    this.browserWin.webContents.on('did-navigate', (_event, url) => {
      this.mainWin?.webContents.send('browser:navigation-event', {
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
      this.mainWin?.webContents.send('browser:closed');
    });

    if (url) {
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
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webviewTag: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
      },
    });

    // 安全策略：新窗口请求在当前内嵌视图中导航
    this.embeddedView.webContents.setWindowOpenHandler((details) => {
      this.embeddedView?.webContents.loadURL(details.url);
      return { action: 'deny' };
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
      this.mainWin?.webContents.send('browser:embedded-navigation', {
        type: 'navigate',
        url: this.embeddedView?.webContents.getURL() ?? '',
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
        // 仅处理 HTTPS URL 的加载失败
        if (!validatedURL.startsWith('https://')) return;

        // 排除用户主动停止加载的情况（errorCode -3 为 ABORTED）
        const tlsErrors = [
          -107, // ERR_SSL_PROTOCOL_ERROR
          -109, // ERR_SSL_VERSION_OR_CIPHER_MISMATCH
          -200, // ERR_CERT_DATE_INVALID（约值）
          -102, // ERR_CONNECTION_REFUSED
          -101, // ERR_CONNECTION_RESET
          -118, // ERR_CONNECTION_TIMED_OUT
        ];

        if (tlsErrors.includes(errorCode)) {
          const httpUrl = validatedURL.replace(/^https:\/\//, 'http://');
          // 通知渲染层正在回退到 HTTP
          this.mainWin?.webContents.send('browser:embedded-fallback-http', {
            fromUrl: validatedURL,
            toUrl: httpUrl,
          });
          // 延迟一小段时间确保通知先到达，然后导航到 HTTP 版本
          setTimeout(() => {
            this.embeddedView?.webContents.loadURL(httpUrl);
          }, 300);
        }
      }
    );

    // 导航事件通知渲染进程（更新 OmniBar URL 和导航按钮状态）
    this.embeddedView.webContents.on('did-navigate', (_event, url) => {
      // did-navigate 时导航历史可能尚未完全更新，延迟一帧再读取 canGoBack/canGoForward
      setImmediate(() => {
        this.mainWin?.webContents.send('browser:embedded-navigation', {
          type: 'navigate',
          url,
          canGoBack: this.embeddedView?.webContents.canGoBack() ?? false,
          canGoForward: this.embeddedView?.webContents.canGoForward() ?? false,
        });
      });
    });

    // SPA 页内导航（如 hash 变化、pushState）也需要更新导航状态
    this.embeddedView.webContents.on('did-navigate-in-page', (_event, url) => {
      setImmediate(() => {
        this.mainWin?.webContents.send('browser:embedded-navigation', {
          type: 'navigate',
          url,
          canGoBack: this.embeddedView?.webContents.canGoBack() ?? false,
          canGoForward: this.embeddedView?.webContents.canGoForward() ?? false,
        });
      });
    });

    // 页面标题更新
    this.embeddedView.webContents.on('page-title-updated', (_event, title) => {
      this.mainWin?.webContents.send('browser:embedded-navigation', {
        type: 'title-updated',
        title,
        url: this.embeddedView?.webContents.getURL() ?? '',
      });
    });

    // 加载状态事件（用于前端进度条动画）
    this.embeddedView.webContents.on('did-start-loading', () => {
      this.mainWin?.webContents.send('browser:embedded-loading-state', { loading: true });
    });
    this.embeddedView.webContents.on('did-stop-loading', () => {
      this.mainWin?.webContents.send('browser:embedded-loading-state', { loading: false });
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
    this.embeddedVisible = true;
  }

  /** 隐藏内嵌浏览器视图（不销毁，保留浏览状态） */
  hideEmbeddedView() {
    if (this.embeddedView && this.embeddedVisible) {
      // 将 bounds 移出可见区域，而非移除 BrowserView
      // 这样可以保留页面状态，切换回来时无需重新加载
      const currentBounds = this.embeddedView.getBounds();
      this.embeddedView.setBounds({ ...currentBounds, y: -10000 });
      this.embeddedVisible = false;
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

    /** 文字被选中：转发到主窗口 */
    ipcMain.on('browser:text-selected', (_event, data: { text: string; sourceUrl: string; sourceTitle: string }) => {
      this.mainWin?.webContents.send('browser:embedded-text-selected', data);
    });

    /** 选中文字被清除 */
    ipcMain.on('browser:text-selection-cleared', () => {
      this.mainWin?.webContents.send('browser:embedded-text-selection-cleared');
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
