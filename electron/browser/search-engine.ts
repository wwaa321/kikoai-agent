/**
 * search-engine.ts — 多引擎降级搜索引擎
 *
 * 实现 D2 决策方案 B：Bing HTML → 百度 HTML → 浏览器自动化
 *
 * 关键设计：
 * - 使用 Electron net.fetch（Chromium 网络栈）绕过 TLS 指纹检测
 * - 三个后端按优先级降级，确保在各种网络环境下可用
 * - Agent 场景请求频率低，不易触发反爬
 */

import { BrowserWindow, net } from 'electron';

/** 搜索结果条目 */
export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

/** 搜索后端接口 */
interface SearchBackend {
  name: string;
  search: (query: string, count: number) => Promise<SearchResult[]>;
}

/** 通用请求头，模拟真实浏览器 */
const BROWSER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
  Accept:
    'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
};

// ========== S1: Bing HTML 直接抓取 ==========

const bingHtmlBackend: SearchBackend = {
  name: 'bing-html',
  search: async (query, count) => {
    const url = `https://cn.bing.com/search?q=${encodeURIComponent(query)}&count=${count}`;

    // 使用 Electron net.fetch，走 Chromium 网络栈，TLS 指纹与真实浏览器一致
    const response = await net.fetch(url, {
      headers: BROWSER_HEADERS,
      signal: AbortSignal.timeout(10000),
    });

    if (!response.ok) {
      throw new Error(`Bing HTTP ${response.status}`);
    }

    const html = await response.text();
    return parseBingHtml(html, count);
  },
};

// ========== S2: 百度 HTML 直接抓取 ==========

const baiduHtmlBackend: SearchBackend = {
  name: 'baidu-html',
  search: async (query, count) => {
    const url = `https://www.baidu.com/s?wd=${encodeURIComponent(query)}&rn=${count}`;

    const response = await net.fetch(url, {
      headers: {
        ...BROWSER_HEADERS,
        'Accept-Language': 'zh-CN,zh;q=0.9',
      },
      signal: AbortSignal.timeout(10000),
    });

    if (!response.ok) {
      throw new Error(`Baidu HTTP ${response.status}`);
    }

    const html = await response.text();
    return parseBaiduHtml(html, count);
  },
};

// ========== S3: 浏览器自动化搜索 ==========

const browserAutoBackend: SearchBackend = {
  name: 'browser-automation',
  search: async (query, count) => {
    return searchWithBrowser(query, 'bing', count);
  },
};

/** 搜索后端优先级链 */
const backends: SearchBackend[] = [
  bingHtmlBackend,
  baiduHtmlBackend,
  browserAutoBackend,
];

/**
 * 统一搜索入口：多引擎自动降级
 *
 * 按优先级尝试：Bing HTML → 百度 HTML → 浏览器自动化
 * 任一后端成功即返回，全部失败则抛出最后一个错误
 */
export async function searchWithFallback(
  query: string,
  count: number = 5
): Promise<{ results: SearchResult[]; backend: string }> {
  let lastError: Error | null = null;

  for (const backend of backends) {
    try {
      const results = await backend.search(query, count);
      if (results && results.length > 0) {
        console.log(
          `[Search] Success with ${backend.name}, got ${results.length} results`
        );
        return { results, backend: backend.name };
      }
    } catch (e: any) {
      console.warn(`[Search] Backend ${backend.name} failed:`, e.message);
      lastError = e;
    }
  }

  throw lastError || new Error('所有搜索后端均失败');
}

// ========== HTML 解析函数 ==========

/**
 * 解析 Bing 搜索结果 HTML
 * 核心选择器：li.b_algo > h2 a（标题链接）+ .b_caption p（摘要）
 */
function parseBingHtml(
  html: string,
  count: number
): SearchResult[] {
  const results: SearchResult[] = [];

  // 使用正则提取搜索结果（避免引入 jsdom 依赖）
  // Bing 搜索结果结构：<li class="b_algo">...<h2><a href="...">标题</a></h2>...<p>摘要</p>...</li>
  const algoRegex =
    /<li\s+class="b_algo"[^>]*>([\s\S]*?)<\/li>\s*(?=<li\s+class="b_algo"|<\/ol>)/gi;
  let match: RegExpExecArray | null;

  while ((match = algoRegex.exec(html)) !== null && results.length < count) {
    const block = match[1];

    // 提取标题和链接
    const titleMatch = block.match(
      /<h2[^>]*>\s*<a\s+[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/
    );
    if (!titleMatch) continue;

    let url = titleMatch[1];
    const title = stripHtmlTags(titleMatch[2]).trim();

    // 处理 Bing 重定向链接 bing.com/ck/a?...&u=a1<base64url>
    const redirectMatch = url.match(/uddg=([^&]+)/);
    if (redirectMatch) {
      url = decodeURIComponent(redirectMatch[1]);
    }

    // 提取摘要
    const snippetMatch = block.match(
      /<div\s+class="b_caption"[^>]*>[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/
    );
    const snippet = snippetMatch
      ? stripHtmlTags(snippetMatch[1]).trim()
      : '';

    if (title && url) {
      results.push({ title, url, snippet });
    }
  }

  return results;
}

/**
 * 解析百度搜索结果 HTML
 * 核心选择器：div.result.c-container > h3 a（标题链接）
 */
function parseBaiduHtml(
  html: string,
  count: number
): SearchResult[] {
  const results: SearchResult[] = [];

  // 百度搜索结果结构：<div class="result c-container ...">...<h3 class="t"><a href="...">标题</a></h3>...</div>
  const resultRegex =
    /<div\s+class="result\s+c-container[^"]*"[^>]*>([\s\S]*?)<\/div>\s*(?=<div\s+class="result\s+c-container|$)/gi;
  let match: RegExpExecArray | null;

  while ((match = resultRegex.exec(html)) !== null && results.length < count) {
    const block = match[1];

    // 提取标题和链接
    const titleMatch = block.match(
      /<h3[^>]*>\s*<a\s+[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/
    );
    if (!titleMatch) continue;

    const url = titleMatch[1]; // 百度链接是重定向 URL
    const title = stripHtmlTags(titleMatch[2]).trim();

    // 提取摘要（多种选择器兜底）
    const snippetMatch =
      block.match(
        /<span\s+class="content-right_[^"]*"[^>]*>([\s\S]*?)<\/span>/
      ) ||
      block.match(/<span\s+class="c-abstract[^"]*"[^>]*>([\s\S]*?)<\/span>/);
    const snippet = snippetMatch
      ? stripHtmlTags(snippetMatch[1]).trim()
      : '';

    if (title && url) {
      results.push({ title, url, snippet });
    }
  }

  return results;
}

/**
 * 使用 Electron BrowserWindow 自动化搜索
 * 启动隐藏窗口 → 加载搜索页 → executeJavaScript 提取结果
 * 优势：真实浏览器环境，绕过所有反爬检测
 *
 * ★ 超时保护（P0 修复）：
 * - loadURL 超时：15s（防止搜索页慢响应/反爬挑战挂起）
 * - executeJavaScript 超时：10s（防止页面 JS 阻塞）
 * - 整体超时兜底：25s（确保窗口一定被销毁，防止资源泄漏）
 * - finally 使用 destroy() 而非 close()：避免 beforeunload 钩子阻塞清理
 */
async function searchWithBrowser(
  query: string,
  engine: 'bing' | 'baidu' = 'bing',
  count: number = 5
): Promise<SearchResult[]> {
  // ★ 超时配置（毫秒）
  const LOAD_URL_TIMEOUT_MS = 15000;
  const EXEC_JS_TIMEOUT_MS = 10000;
  const OVERALL_TIMEOUT_MS = 25000;
  const RENDER_WAIT_MAX_MS = 5000;  // 渲染等待兜底上限（搜索页比内容页轻）
  const RENDER_WAIT_MIN_MS = 500;   // did-finish-load 后额外渲染时间

  const searchUrl =
    engine === 'bing'
      ? `https://cn.bing.com/search?q=${encodeURIComponent(query)}&count=${count}`
      : `https://www.baidu.com/s?wd=${encodeURIComponent(query)}&rn=${count}`;

  // 创建隐藏的浏览器窗口
  const searchWin = new BrowserWindow({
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
    if (!destroyed && !searchWin.isDestroyed()) {
      destroyed = true;
      searchWin.destroy();
    }
  };

  // ★ 整体超时兜底：无论何种原因挂起，25s 后强制销毁窗口
  const overallTimer = setTimeout(() => {
    console.warn(
      `[Search] Overall timeout (${OVERALL_TIMEOUT_MS}ms) reached for query="${query}", force destroying window`
    );
    safeDestroy();
  }, OVERALL_TIMEOUT_MS);

  try {
    // ★ loadURL 带超时：防止搜索页慢响应/反爬挑战页挂起
    await Promise.race([
      searchWin.webContents.loadURL(searchUrl),
      new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(new Error(`搜索页加载超时（${LOAD_URL_TIMEOUT_MS / 1000}s）`)),
          LOAD_URL_TIMEOUT_MS
        )
      ),
    ]);

    // ★ 渲染等待：事件驱动（did-finish-load）+ 兜底超时，替代原先固定 2s
    await new Promise<void>((resolve) => {
      let resolved = false;
      const finish = (): void => {
        if (!resolved) {
          resolved = true;
          resolve();
        }
      };
      searchWin.webContents.once('did-finish-load', () => {
        setTimeout(finish, RENDER_WAIT_MIN_MS);
      });
      setTimeout(finish, RENDER_WAIT_MAX_MS);
    });

    // ★ executeJavaScript 带超时：防止页面 JS 阻塞
    const results = await Promise.race([
      searchWin.webContents.executeJavaScript(`
        (function() {
          const results = [];
          // Bing 选择器
          document.querySelectorAll('li.b_algo').forEach((el, i) => {
            if (i >= ${count}) return;
            const titleEl = el.querySelector('h2 a');
            const snippetEl = el.querySelector('.b_caption p');
            if (titleEl) {
              results.push({
                title: titleEl.textContent.trim(),
                url: titleEl.href,
                snippet: snippetEl ? snippetEl.textContent.trim() : '',
              });
            }
          });
          // 百度选择器（降级）
          if (results.length === 0) {
            document.querySelectorAll('.result.c-container, .c-container').forEach((el, i) => {
              if (i >= ${count}) return;
              const titleEl = el.querySelector('h3 a');
              const snippetEl = el.querySelector('.content-right_8Zs40') || el.querySelector('.c-abstract');
              if (titleEl) {
                results.push({
                  title: titleEl.textContent.trim(),
                  url: titleEl.href,
                  snippet: snippetEl ? snippetEl.textContent.trim() : '',
                });
              }
            });
          }
          return results;
        })()
      `),
      new Promise<null>((resolve) =>
        setTimeout(() => {
          console.warn(
            `[Search] executeJavaScript timeout (${EXEC_JS_TIMEOUT_MS}ms) for query="${query}"`
          );
          resolve(null);
        }, EXEC_JS_TIMEOUT_MS)
      ),
    ]);

    return (results || []) as SearchResult[];
  } finally {
    // ★ 清理整体超时定时器
    clearTimeout(overallTimer);
    // ★ 强制销毁窗口：destroy 而非 close，避免 beforeunload 钩子阻塞清理
    safeDestroy();
  }
}

/** 去除 HTML 标签，保留纯文本 */
function stripHtmlTags(html: string): string {
  return html
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
