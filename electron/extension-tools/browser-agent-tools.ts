/**
 * browser-agent-tools.ts — 浏览器 Agent 工具定义
 *
 * 提供 web_fetch、web_search、web_open 三个 Agent 工具，
 * 遵循 AgentTool 接口规范，注册到 dynamicToolRegistry。
 *
 * D1 决策：使用 Electron offscreen 渲染（BrowserWindow）提取网页内容
 * D2 决策：使用多引擎降级搜索（Bing → 百度 → 浏览器自动化）
 */

import { AgentTool } from '../agent-tools';
import { BrowserWindow, net } from 'electron';
import { searchWithFallback } from '../browser/search-engine';
import type { BrowserWindowManager } from '../browser/browser-window-manager';

/**
 * 创建浏览器 Agent 工具集
 * 需要传入 BrowserWindowManager 实例，用于 web_open 等需要窗口管理的操作
 */
export function createBrowserAgentTools(
  browserManager: BrowserWindowManager
): AgentTool[] {
  // ========== web_fetch — 网页内容抓取 ==========

  const webFetchTool: AgentTool = {
    definition: {
      type: 'function',
      function: {
        name: 'web_fetch',
        description:
          '获取指定 URL 的网页内容。返回网页的正文文本，自动提取主要内容区域。支持提取纯文本或 Markdown 格式。',
        parameters: {
          type: 'object',
          properties: {
            url: {
              type: 'string',
              description: '要获取的网页 URL',
            },
            format: {
              type: 'string',
              enum: ['text', 'markdown'],
              description: '返回格式：text（纯文本）或 markdown，默认 markdown',
            },
            max_length: {
              type: 'number',
              description: '返回内容的最大字符数，默认 5000',
            },
          },
          required: ['url'],
        },
      },
    },
    execute: async (args) => {
      try {
        const format = args.format || 'markdown';
        const maxLength = args.max_length || 5000;

        // D1 决策：使用 Electron offscreen 渲染提取内容
        const result = await extractWithBrowserWindow(args.url, format, maxLength);
        return result;
      } catch (err: any) {
        return `获取网页失败: ${err.message}`;
      }
    },
  };

  // ========== web_search — 互联网搜索 ==========

  const webSearchTool: AgentTool = {
    definition: {
      type: 'function',
      function: {
        name: 'web_search',
        description:
          '搜索互联网，返回搜索结果列表。每个结果包含标题、链接和摘要。当需要查找网络上的信息时使用此工具。',
        parameters: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description: '搜索关键词',
            },
            count: {
              type: 'number',
              description: '返回结果数量，默认 5，最大 10',
            },
          },
          required: ['query'],
        },
      },
    },
    execute: async (args) => {
      try {
        const count = Math.min(args.count || 5, 10);
        // D2 决策：多引擎降级搜索
        const { results, backend } = await searchWithFallback(args.query, count);

        if (results.length === 0) {
          return `未找到与「${args.query}」相关的搜索结果`;
        }

        const formatted = results
          .map(
            (r, i) =>
              `${i + 1}. ${r.title}\n   链接: ${r.url}\n   摘要: ${r.snippet || '无'}`
          )
          .join('\n\n');

        return `搜索「${args.query}」的结果 (via ${backend}):\n\n${formatted}`;
      } catch (err: any) {
        return `搜索失败: ${err.message}`;
      }
    },
  };

  // ========== web_open — 打开浏览器 ==========

  const webOpenTool: AgentTool = {
    definition: {
      type: 'function',
      function: {
        name: 'web_open',
        description:
          '在浏览器中打开指定 URL。当用户需要查看完整网页内容，或需要交互式浏览时使用。默认在内置浏览器中打开。',
        parameters: {
          type: 'object',
          properties: {
            url: {
              type: 'string',
              description: '要打开的网页 URL',
            },
            target: {
              type: 'string',
              enum: ['internal', 'external'],
              description:
                'internal=内置浏览器打开，external=系统默认浏览器打开。默认 internal',
            },
          },
          required: ['url'],
        },
      },
    },
    execute: async (args) => {
      try {
        const target = args.target || 'internal';

        if (target === 'external') {
          // 返回特殊标记，由 Agent Loop 拦截并通过 shell.openExternal 打开
          return `__BROWSER_OPEN_EXTERNAL__:${args.url}`;
        }

        // 内置浏览器打开：返回特殊标记，由 Agent Loop 拦截并调用 BrowserWindowManager
        return `__BROWSER_OPEN__:${args.url}`;
      } catch (err: any) {
        return `打开浏览器失败: ${err.message}`;
      }
    },
  };

  return [webFetchTool, webSearchTool, webOpenTool];
}

// ========== 网页内容提取（D1: Electron offscreen 渲染） ==========

/**
 * 使用隐藏 BrowserWindow 加载网页并提取内容
 *
 * 策略：
 * 1. 创建隐藏 BrowserWindow，加载目标 URL
 * 2. 等待页面渲染完成（事件驱动 + 兜底超时，替代原先固定 3s）
 * 3. 通过 executeJavaScript 提取正文内容
 *    - 先尝试 <article>/<main> 语义标签
 *    - 再尝试 body 文本（移除噪音标签后）
 * 4. 强制销毁窗口，返回提取结果
 *
 * ★ 超时保护（P0 修复）：
 * - loadURL 超时：15s（防止慢响应/反爬挑战页永久挂起）
 * - executeJavaScript 超时：10s（防止页面 alert/死循环阻塞）
 * - 整体超时兜底：30s（确保窗口一定被销毁，防止资源泄漏）
 * - finally 使用 destroy() 而非 close()：避免 beforeunload 等钩子阻塞清理
 */
async function extractWithBrowserWindow(
  url: string,
  format: 'text' | 'markdown' = 'markdown',
  maxLength: number = 5000
): Promise<string> {
  // ★ 超时配置（毫秒）
  const LOAD_URL_TIMEOUT_MS = 15000;
  const EXEC_JS_TIMEOUT_MS = 10000;
  const OVERALL_TIMEOUT_MS = 30000;
  const RENDER_WAIT_MAX_MS = 8000;  // 渲染等待兜底上限
  const RENDER_WAIT_MIN_MS = 500;   // did-finish-load 后给 SPA 的额外渲染时间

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

  // ★ 安全销毁：幂等，防止 finally 与超时定时器重复触发
  let destroyed = false;
  const safeDestroy = (): void => {
    if (!destroyed && !fetchWin.isDestroyed()) {
      destroyed = true;
      fetchWin.destroy();
    }
  };

  // ★ 整体超时兜底：无论何种原因挂起，30s 后强制销毁窗口
  const overallTimer = setTimeout(() => {
    console.warn(
      `[web_fetch] Overall timeout (${OVERALL_TIMEOUT_MS}ms) reached for ${url}, force destroying window`
    );
    safeDestroy();
  }, OVERALL_TIMEOUT_MS);

  try {
    // ★ loadURL 带超时：防止慢响应/永久重定向/反爬挑战页挂起
    await Promise.race([
      fetchWin.webContents.loadURL(url),
      new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(new Error(`页面加载超时（${LOAD_URL_TIMEOUT_MS / 1000}s）`)),
          LOAD_URL_TIMEOUT_MS
        )
      ),
    ]);

    // ★ 渲染等待：事件驱动（did-finish-load）+ 兜底超时，替代原先固定 3s
    // 静态页 did-finish-load 立即触发，只需 500ms 额外渲染；SPA 最坏等 8s
    await new Promise<void>((resolve) => {
      let resolved = false;
      const finish = (): void => {
        if (!resolved) {
          resolved = true;
          resolve();
        }
      };
      fetchWin.webContents.once('did-finish-load', () => {
        setTimeout(finish, RENDER_WAIT_MIN_MS);
      });
      setTimeout(finish, RENDER_WAIT_MAX_MS);
    });

    // ★ executeJavaScript 带超时：防止页面 alert/confirm/死循环阻塞
    const extracted = await Promise.race([
      fetchWin.webContents.executeJavaScript(`
        (function() {
          const title = document.title || '';

          // 策略1：尝试语义标签提取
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

          // 策略2：body 文本提取（移除噪音标签）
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
      `),
      new Promise<null>((resolve) =>
        setTimeout(() => {
          console.warn(
            `[web_fetch] executeJavaScript timeout (${EXEC_JS_TIMEOUT_MS}ms) for ${url}`
          );
          resolve(null);
        }, EXEC_JS_TIMEOUT_MS)
      ),
    ]);

    if (!extracted || !extracted.content) {
      return `无法提取网页内容: ${url}`;
    }

    let content = extracted.content;

    // 截断过长内容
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
    // ★ 清理整体超时定时器
    clearTimeout(overallTimer);
    // ★ 强制销毁窗口：destroy 而非 close，避免 beforeunload 等钩子阻塞清理
    safeDestroy();
  }
}
