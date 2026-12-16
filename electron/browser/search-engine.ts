/**
 * search-engine.ts — 多引擎降级搜索引擎
 *
 * 实现 D2 决策方案 B：Bing RSS → Bing HTML → 百度 HTML → 浏览器自动化
 *
 * 关键设计：
 * - 使用 Electron net.fetch（Chromium 网络栈）绕过 TLS 指纹检测
 * - 三个后端按优先级降级，确保在各种网络环境下可用
 * - 结果集相关度过低（反爬返回垃圾结果）时继续降级，而不是当成成功
 * - 短 TTL 缓存，避免 Agent 循环里重复查询同一关键词
 *
 * HTML 解析与相关性判定已抽到 search-parsers.ts（纯函数，可单测）。
 */

import { net } from 'electron';
import { acquireFetchSlot, createFetchWindow } from './fetch-window';
import {
  computeRelevance,
  isBaiduRedirect,
  MIN_RELEVANCE,
  normalizeResultCount,
  parseBaiduHtml,
  parseBingHtml,
  parseBingRss,
  resolveBingRedirect,
  type SearchResult,
} from './search-parsers';

export type { SearchResult } from './search-parsers';

/** 缓存有效期：Agent 一轮任务里重复 query 很常见，5 分钟足够吃掉绝大部分重复请求 */
const CACHE_TTL_MS = 5 * 60 * 1000;
/** 缓存条目上限（LRU 淘汰），防止长期运行无限增长 */
const CACHE_MAX_ENTRIES = 50;

/** 搜索结果缓存：key = 数量 + 归一化查询词 */
const searchCache = new Map<string, { at: number; value: SearchResponse }>();

interface SearchResponse {
  results: SearchResult[];
  backend: string;
}

/** 生成缓存 key（大小写与首尾空白归一化） */
function cacheKey(query: string, count: number): string {
  return `${count}|${query.trim().toLowerCase()}`;
}

/** 读缓存：过期即删除；命中时刷新 LRU 顺序 */
function readCache(key: string): SearchResponse | null {
  const hit = searchCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL_MS) {
    searchCache.delete(key);
    return null;
  }
  // 重新插入以刷新 Map 的插入顺序（充当 LRU）
  searchCache.delete(key);
  searchCache.set(key, hit);
  return hit.value;
}

/** 写缓存：仅缓存"相关度达标"的结果，弱结果不缓存以便下次重新尝试 */
function writeCache(key: string, value: SearchResponse): void {
  if (searchCache.size >= CACHE_MAX_ENTRIES) {
    const oldest = searchCache.keys().next();
    if (!oldest.done) searchCache.delete(oldest.value);
  }
  searchCache.set(key, { at: Date.now(), value });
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

// ========== S0: Bing RSS（首选，结构化输出）==========

const bingRssBackend: SearchBackend = {
  name: 'bing-rss',
  search: async (query, count) => {
    const url = `https://cn.bing.com/search?q=${encodeURIComponent(query)}&count=${count}&format=rss`;

    const response = await net.fetch(url, {
      headers: BROWSER_HEADERS,
      signal: AbortSignal.timeout(10000),
    });

    if (!response.ok) {
      throw new Error(`Bing RSS HTTP ${response.status}`);
    }

    return parseBingRss(await response.text(), count);
  },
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
    const results = parseBaiduHtml(html, count);
    // 百度结果链接多为 baidu.com/link?url= 跳转链，逐个解包成真实地址，
    // 否则 Agent 拿到的链接不可用（点击后二次跳转/失效）
    await Promise.all(
      results.map(async (r) => {
        if (isBaiduRedirect(r.url)) {
          r.url = await resolveBaiduRedirect(r.url);
        }
      })
    );
    return results;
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
  bingRssBackend,
  bingHtmlBackend,
  baiduHtmlBackend,
  browserAutoBackend,
];

/**
 * 统一搜索入口：多引擎自动降级
 *
 * 流程：缓存 → Bing HTML → 百度 HTML → 浏览器自动化
 * 每个后端的结果先算相关度：
 * - 达标 → 直接返回并写缓存
 * - 不达标 → 记为"弱候选"并继续降级（反爬常返回 200 + 垃圾结果，不能当成功）
 * 若所有后端都不达标，返回相关度最高的一组，至少不让调用方空手而归。
 */
export async function searchWithFallback(
  query: string,
  count: number = 5
): Promise<SearchResponse> {
  // 数量钳制统一收口在此（Agent 工具与渲染进程 IPC 两条入口共用）
  const safeCount = normalizeResultCount(count);

  const key = cacheKey(query, safeCount);
  const cached = readCache(key);
  if (cached) {
    console.log(`[Search] Cache hit for "${query}" (${cached.results.length} results)`);
    return cached;
  }

  // 逐后端收集失败原因，失败时一并回传给调用方，便于模型/用户判断下一步
  const failures: string[] = [];
  /** 有结果但相关度不足的后端，按相关度排序后兜底返回 */
  const weakCandidates: Array<SearchResponse & { score: number }> = [];

  for (const backend of backends) {
    // 已有弱候选时跳过"浏览器自动化"：它同样是 Bing，只会用同一批垃圾结果换 25s 等待
    if (weakCandidates.length > 0 && backend.name === 'browser-automation') {
      continue;
    }

    try {
      const results = await backend.search(query, safeCount);
      if (!results || results.length === 0) {
        failures.push(`${backend.name}: 无结果`);
        continue;
      }

      const score = computeRelevance(query, results);
      if (score >= MIN_RELEVANCE) {
        const value: SearchResponse = { results, backend: backend.name };
        console.log(
          `[Search] Success with ${backend.name}, ${results.length} results, relevance=${score.toFixed(2)}`
        );
        writeCache(key, value);
        return value;
      }

      console.warn(
        `[Search] Backend ${backend.name} returned ${results.length} results but relevance=${score.toFixed(2)} < ${MIN_RELEVANCE}, trying next backend`
      );
      weakCandidates.push({ results, backend: backend.name, score });
      failures.push(
        `${backend.name}: 结果相关度过低（${score.toFixed(2)}，可能是反爬返回的无关结果）`
      );
    } catch (e: any) {
      console.warn(`[Search] Backend ${backend.name} failed:`, e.message);
      failures.push(`${backend.name}: ${e.message}`);
    }
  }

  // 全部后端都没有达标结果：返回相关度最高的一组（不写缓存，下次仍会重新尝试）
  if (weakCandidates.length > 0) {
    weakCandidates.sort((a, b) => b.score - a.score);
    const best = weakCandidates[0];
    console.warn(
      `[Search] All backends below relevance threshold, returning best effort from ${best.backend} (${best.score.toFixed(2)})`
    );
    return { results: best.results, backend: best.backend };
  }

  throw new Error(`所有搜索后端均失败（${failures.join('；')}）`);
}

// HTML 解析（parseBingHtml / parseBaiduHtml / resolveBingRedirect / stripHtmlTags）
// 已统一迁移到 search-parsers.ts，本文件只保留网络请求与降级编排。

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
 *
 * ★ 窗口由 fetch-window 统一创建：专用内存分区 + 拦截图片/字体/媒体请求，
 *   并通过并发闸门与 web_fetch 的窗口抓取共享名额（本函数只解析结果页 DOM，不依赖图片）。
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

  // 并发闸门：与 web_fetch 的窗口抓取共用额度，避免同时拉起多个渲染进程
  const releaseSlot = await acquireFetchSlot();

  // 创建隐藏的浏览器窗口（专用分区 + 已拦截图片/字体/媒体请求）
  const searchWin = createFetchWindow();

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
    // ★ did-finish-load 必须在 loadURL 之前注册：loadURL 本身就是"did-finish-load 时 resolve"，
    // 若在 await 之后才 once()，事件已错过，只能等满 RENDER_WAIT_MAX_MS（实测白等 5s）
    const loadFinished = new Promise<void>((resolve) => {
      searchWin.webContents.once('did-finish-load', () => resolve());
    });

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
    await Promise.race([
      loadFinished,
      new Promise<void>((resolve) => setTimeout(resolve, RENDER_WAIT_MAX_MS)),
    ]);
    await new Promise<void>((resolve) => setTimeout(resolve, RENDER_WAIT_MIN_MS));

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
              // 百度摘要类名带轮换 hash（如 content-right_8Zs40），按前缀匹配，避免写死失效
              const snippetEl = el.querySelector('[class^="content-right_"]') || el.querySelector('.c-abstract');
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

    // 浏览器自动化拿到的 href 仍是 Bing 跳转链，统一在 Node 侧解包
    return ((results || []) as SearchResult[]).map((r) => ({
      ...r,
      url: resolveBingRedirect(r.url),
    }));
  } finally {
    // ★ 清理整体超时定时器
    clearTimeout(overallTimer);
    // ★ 强制销毁窗口：destroy 而非 close，避免 beforeunload 钩子阻塞清理
    safeDestroy();
    // ★ 释放窗口名额（幂等，超时与异常路径同样会执行）
    releaseSlot();
  }
}

/**
 * 解析百度跳转链为真实地址
 * 先按重定向跟随（多数情况直接得到目标 URL）；
 * 若跳转页返回 200 + JS 跳转，再从页面脚本中提取目标地址
 */
async function resolveBaiduRedirect(url: string): Promise<string> {
  try {
    const resp = await net.fetch(url, {
      headers: BROWSER_HEADERS,
      redirect: 'follow',
      signal: AbortSignal.timeout(5000),
    });

    if (resp.url && !isBaiduRedirect(resp.url)) return resp.url;

    // 兜底：从跳转页脚本里捞目标地址
    const body = await resp.text();
    const m =
      body.match(/window\.location\.(?:replace|href)\s*=\s*["']([^"']+)["']/) ||
      body.match(/URL\s*=\s*['"]([^'"]+)['"]/);
    if (m && /^https?:\/\//i.test(m[1])) return m[1];
  } catch {
    /* 解包失败时保留原链接 */
  }
  return url;
}

