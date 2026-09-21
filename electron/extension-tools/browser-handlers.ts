/**
 * browser-handlers.ts — 浏览器 IPC 处理器
 *
 * 注册渲染进程与主进程之间的浏览器相关 IPC 通道。
 * 包括：网页抓取、互联网搜索、浏览器窗口控制等。
 *
 * 注意：浏览器窗口的 IPC 已在 BrowserWindowManager 中注册，
 * 此处仅注册 web_fetch 和 web_search 的渲染进程调用通道。
 */

import { ipcMain, BrowserWindow, net, shell } from 'electron';
import { searchWithFallback } from '../browser/search-engine';

/**
 * 注册浏览器相关的 IPC 处理器
 * @param getBrowserManager 获取 BrowserWindowManager 实例的函数
 */
export function registerBrowserHandlers(
  getBrowserManager: () => import('../browser/browser-window-manager').BrowserWindowManager
) {
  // ========== 网页内容抓取 ==========
  ipcMain.handle(
    'browser:fetch-url',
    async (_event, args: { url: string; format?: string; max_length?: number }) => {
      try {
        const format = args.format || 'markdown';
        const maxLength = args.max_length || 5000;

        // 使用隐藏 BrowserWindow 提取内容（D1 决策）
        const result = await extractWithBrowserWindow(args.url, format as 'text' | 'markdown', maxLength);
        return { success: true, data: result };
      } catch (err: any) {
        return { success: false, error: `获取网页失败: ${err.message}` };
      }
    }
  );

  // ========== 互联网搜索 ==========
  ipcMain.handle(
    'browser:search',
    async (_event, args: { query: string; count?: number }) => {
      try {
        const count = Math.min(args.count || 5, 10);
        const { results, backend } = await searchWithFallback(args.query, count);
        return { success: true, data: results, backend };
      } catch (err: any) {
        return { success: false, error: `搜索失败: ${err.message}` };
      }
    }
  );
}

/**
 * 使用隐藏 BrowserWindow 提取网页内容
 * 与 browser-agent-tools.ts 中的实现相同，供渲染进程 IPC 调用
 */
async function extractWithBrowserWindow(
  url: string,
  format: 'text' | 'markdown' = 'markdown',
  maxLength: number = 5000
): Promise<string> {
  const fetchWin = new BrowserWindow({
    width: 1280,
    height: 800,
    show: false,
    webPreferences: {
      offscreen: true,
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  try {
    await fetchWin.webContents.loadURL(url);
    await new Promise((resolve) => setTimeout(resolve, 3000));

    const extracted = await fetchWin.webContents.executeJavaScript(`
      (function() {
        const title = document.title || '';
        const semanticEl = document.querySelector('article') 
          || document.querySelector('main') 
          || document.querySelector('[role="main"]');
        if (semanticEl) {
          const clone = semanticEl.cloneNode(true);
          ['script', 'style', 'nav', 'header', 'footer', 'aside', '.ad', '.advertisement', '.sidebar'].forEach(tag => {
            clone.querySelectorAll(tag).forEach(el => el.remove());
          });
          const text = (clone.textContent || '').replace(/\\s+/g, ' ').trim();
          if (text.length > 200) {
            return { title, content: text, method: 'semantic' };
          }
        }
        const body = document.body;
        if (body) {
          const clone = body.cloneNode(true);
          ['script', 'style', 'nav', 'header', 'footer', 'aside', '.ad', '.advertisement', '.sidebar', '.comment', '.comments'].forEach(tag => {
            clone.querySelectorAll(tag).forEach(el => el.remove());
          });
          const text = (clone.textContent || '').replace(/\\s+/g, ' ').trim();
          return { title, content: text, method: 'body' };
        }
        return { title, content: '', method: 'none' };
      })()
    `);

    if (!extracted || !extracted.content) {
      return `无法提取网页内容: ${url}`;
    }

    let content = extracted.content;
    if (content.length > maxLength) {
      content =
        content.substring(0, maxLength) +
        `\n\n[...内容已截断，共 ${content.length} 字符]`;
    }

    const title = extracted.title || url;
    return `标题: ${title}\nURL: ${url}\n\n${content}`;
  } catch (err: any) {
    return `获取网页失败: ${err.message}`;
  } finally {
    fetchWin.close();
  }
}
