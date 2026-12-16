/**
 * search-parsers.ts — 搜索结果解析与相关性判定（纯函数，不依赖 Electron）
 *
 * 从 search-engine.ts 抽出，目的有两个：
 * 1. 可单测：搜索引擎的 HTML 结构随时会变，解析失效必须被测试立刻发现，
 *    而不是静默返回空结果让降级链空转；
 * 2. 可复用：浏览器自动化后端与 HTML 抓取后端共用同一套链接解包逻辑。
 */

/** 搜索结果条目 */
export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

/** 搜索结果数量：默认值与上限 */
const DEFAULT_RESULT_COUNT = 5;
const MAX_RESULT_COUNT = 10;

/**
 * 结果相关度下限
 *
 * 反爬时搜索引擎会返回 200 + 一批与查询毫无关系的垃圾结果，
 * 这种"有结果但全是垃圾"的情况必须视为后端失败，否则降级链形同虚设。
 */
export const MIN_RELEVANCE = 0.3;

/**
 * 钳制结果数量
 *
 * 模型可能传负数、超大值或字符串：负数会让后端 URL 参数异常并最终
 * 返回空结果，超大值则会一次塞满上下文。统一在此收口。
 */
export function normalizeResultCount(
  raw: unknown,
  fallback: number = DEFAULT_RESULT_COUNT,
  max: number = MAX_RESULT_COUNT
): number {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(1, Math.floor(value)));
}

/** 百度结果跳转链特征 */
const BAIDU_REDIRECT_RE = /^https?:\/\/(?:[^/]+\.)?baidu\.com\/link\?/i;

/** 判断是否为百度跳转链 */
export function isBaiduRedirect(url: string): boolean {
  return BAIDU_REDIRECT_RE.test(url);
}

/** 去除 HTML 标签，保留纯文本（含数字实体解码） */
export function stripHtmlTags(html: string): string {
  return html
    .replace(/<[^>]+>/g, '')
    // 数字实体：&#x27; / &#39; 这类在搜索摘要里很常见，必须还原，否则会污染标题
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => {
      try {
        return String.fromCodePoint(parseInt(hex, 16));
      } catch {
        return _m;
      }
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      try {
        return String.fromCodePoint(Number(dec));
      } catch {
        return _m;
      }
    })
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * XML/RSS 文本处理：去 CDATA 包裹 + 解实体
 */
function decodeXmlText(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => {
      try {
        return String.fromCodePoint(parseInt(hex, 16));
      } catch {
        return _m;
      }
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      try {
        return String.fromCodePoint(Number(dec));
      } catch {
        return _m;
      }
    })
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();
}

/**
 * 解析 Bing RSS 结果（https://cn.bing.com/search?q=...&format=rss）
 *
 * 这是首选后端：返回的是结构化 XML（约 3-4KB），title/link/description 一目了然，
 * 不必依赖易变的页面类名。实测普通 HTML 端会间歇性返回与查询无关的垃圾结果，
 * RSS 端则稳定得多。
 */
export function parseBingRss(xml: string, count: number): SearchResult[] {
  const results: SearchResult[] = [];
  const itemRegex = /<item>([\s\S]*?)<\/item>/gi;
  let match: RegExpExecArray | null;

  while ((match = itemRegex.exec(xml)) !== null && results.length < count) {
    const block = match[1];
    const title = stripHtmlTags(decodeXmlText((block.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || ''));
    const url = decodeXmlText((block.match(/<link>([\s\S]*?)<\/link>/) || [])[1] || '');
    const snippet = stripHtmlTags(decodeXmlText((block.match(/<description>([\s\S]*?)<\/description>/) || [])[1] || ''));

    // 只保留可访问的 http(s) 链接（非法协议结果直接丢弃）
    if (title && /^https?:\/\//i.test(url)) {
      results.push({ title, url, snippet });
    }
  }

  return results;
}

/**
 * 解析 Bing 搜索结果 HTML
 * 核心选择器：li.b_algo > h2 a（标题链接）+ .b_caption p（摘要）
 */
export function parseBingHtml(html: string, count: number): SearchResult[] {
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

    const title = stripHtmlTags(titleMatch[2]).trim();
    // 解包 Bing 重定向链接（uddg= 或新版 u=a1<base64url> 两种形态）
    const url = resolveBingRedirect(titleMatch[1]);

    // 提取摘要
    const snippetMatch = block.match(
      /<div\s+class="b_caption"[^>]*>[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/
    );
    const snippet = snippetMatch ? stripHtmlTags(snippetMatch[1]).trim() : '';

    // 只保留可访问的 http(s) 链接（非法协议结果直接丢弃）
    if (title && url && /^https?:\/\//i.test(url)) {
      results.push({ title, url, snippet });
    }
  }

  return results;
}

/**
 * 解析百度搜索结果 HTML
 * 核心选择器：div.result.c-container > h3 a（标题链接）
 */
export function parseBaiduHtml(html: string, count: number): SearchResult[] {
  const results: SearchResult[] = [];

  // 百度搜索结果结构：<div class="result c-container ..." mu="目标地址">...<h3 class="t"><a href="...">标题</a></h3>...</div>
  // 注意要捕获开标签的属性段：mu 挂在 <div> 开标签上，只取标签内容会永远读不到
  const resultRegex =
    /<div\s+class="result\s+c-container[^"]*"([^>]*)>([\s\S]*?)<\/div>\s*(?=<div\s+class="result\s+c-container|$)/gi;
  let match: RegExpExecArray | null;

  while ((match = resultRegex.exec(html)) !== null && results.length < count) {
    const attrs = match[1];
    const block = match[2];

    // 提取标题和链接
    const titleMatch = block.match(
      /<h3[^>]*>\s*<a\s+[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/
    );
    if (!titleMatch) continue;

    // 优先使用结果节点上的 mu 属性（百度常直接给出目标地址），否则先用跳转链占位
    const muMatch = attrs.match(/mu="([^"]+)"/);
    const url = muMatch ? muMatch[1].replace(/&amp;/g, '&') : titleMatch[1];
    const title = stripHtmlTags(titleMatch[2]).trim();

    // 提取摘要（百度摘要类名带轮换后缀，按 content-right_ 前缀匹配，避免写死 hash）
    const snippetMatch =
      block.match(
        /<span\s+class="content-right_[^"]*"[^>]*>([\s\S]*?)<\/span>/
      ) ||
      block.match(/<span\s+class="c-abstract[^"]*"[^>]*>([\s\S]*?)<\/span>/);
    const snippet = snippetMatch ? stripHtmlTags(snippetMatch[1]).trim() : '';

    // 只保留可访问的 http(s) 链接（非法协议结果直接丢弃）
    if (title && url && /^https?:\/\//i.test(url)) {
      results.push({ title, url, snippet });
    }
  }

  return results;
}

/**
 * 解析 Bing 重定向链接
 * 兼容两种形态：
 * 1. 旧版 bing.com/ck/a?...&uddg=<URL 编码的真实地址>
 * 2. 新版 bing.com/ck/a?...&u=a1<base64url>（a1 前缀表示 URL 类型）
 * 解析失败时原样返回，保证不丢结果
 */
export function resolveBingRedirect(rawUrl: string): string {
  // href 中可能带有 &amp; 实体，先还原再拆分参数
  const url = rawUrl.replace(/&amp;/g, '&');

  // 形态1：uddg 参数
  const uddg = url.match(/[?&]uddg=([^&]+)/);
  if (uddg) {
    try {
      return decodeURIComponent(uddg[1]);
    } catch {
      /* 继续尝试形态2 */
    }
  }

  // 形态2：u=a1<base64url>
  const uParam = url.match(/[?&]u=([^&]+)/);
  if (uParam) {
    try {
      let value = decodeURIComponent(uParam[1]);
      if (value.startsWith('a1')) value = value.slice(2);
      // base64url → base64，并补齐 padding
      value = value.replace(/-/g, '+').replace(/_/g, '/');
      const pad = value.length % 4;
      if (pad) value += '='.repeat(4 - pad);
      const decoded = Buffer.from(value, 'base64').toString('utf8');
      const candidate = decoded.includes('%') ? decodeURIComponent(decoded) : decoded;
      if (/^https?:\/\//i.test(candidate)) return candidate;
    } catch {
      /* 解码失败则保留原链接 */
    }
  }

  return rawUrl;
}

/**
 * 把查询拆成用于相关性判断的词语单元
 *
 * 中文没有空格，按二元组切分（"国产手机发布" → 国产/产手/手机/机发/发布），
 * 英文与数字按单词切分。这样既不依赖分词库，又能识别"只命中一小部分"的垃圾结果。
 */
function tokenizeQuery(query: string): string[] {
  const tokens = new Set<string>();
  const normalized = query.toLowerCase();

  // 英文/数字单词（长度 ≥2，避免单字母噪音）
  for (const word of normalized.match(/[a-z0-9][a-z0-9._+-]*/g) || []) {
    if (word.length >= 2) tokens.add(word);
  }

  // 连续中文字符 → 二元组；单字查询直接保留单字
  for (const run of normalized.match(/[\u4e00-\u9fff]+/g) || []) {
    if (run.length === 1) {
      tokens.add(run);
      continue;
    }
    for (let i = 0; i + 1 < run.length; i++) {
      tokens.add(run.slice(i, i + 2));
    }
  }

  return [...tokens];
}

/**
 * 计算结果集与查询的相关度（0-1）
 *
 * 算法：对每条结果统计"命中了多少比例的查询词单元"，再取平均。
 * 实测参考值：查询"国产手机发布"时，正常结果约 0.4-0.6，
 * 反爬返回的垃圾结果集约 0.2，因此可以稳定区分。
 * @returns 无法判断时（空查询/空结果）返回 1，避免误伤
 */
export function computeRelevance(query: string, results: SearchResult[]): number {
  if (!results.length) return 1;
  const tokens = tokenizeQuery(query);
  if (!tokens.length) return 1;

  const total = results.reduce((sum, r) => {
    const haystack = `${r.title} ${r.snippet}`.toLowerCase();
    const hit = tokens.filter((t) => haystack.includes(t)).length;
    return sum + hit / tokens.length;
  }, 0);

  return total / results.length;
}
