/**
 * page-extractor.ts — 网页正文提取（web_fetch 的唯一实现）
 *
 * 原先 browser-handlers.ts（渲染进程 IPC）与 browser-agent-tools.ts（Agent 工具）
 * 各自维护了一份几乎相同的实现，且都忽略了 format 参数。此模块统一两者：
 * - format = 'text'     → 纯文本，保留段落边界（默认，信噪比最高）
 * - format = 'markdown' → Turndown 转换后的 Markdown，保留链接/结构
 *
 * 分级抓取（性能优化）：
 * - 第一级 net.fetch：直接 HTTP 拉一次，按 content-type 分流。
 *   JSON / 纯文本 / XML 这类"本身就是要的正文"直接返回，完全不建窗口；
 * - 第二级隐藏窗口渲染：只有 HTML（含 SPA，正文靠 JS 渲染）才升级到隐藏 BrowserWindow，
 *   并在该窗口上拦截图片/字体/媒体请求，减少带宽与渲染耗时。
 * 两条路径共用同一套截断与输出格式，保证切换时对调用方无感。
 *
 * 超时保护：
 * - 静态抓取 10s；loadURL 15s / executeJavaScript 10s / 整体兜底 30s，确保窗口一定被销毁
 * - 清理使用 destroy() 而非 close()，避免 beforeunload 钩子阻塞
 */

import { net } from 'electron';
import TurndownService from 'turndown';
import { acquireFetchSlot, createFetchWindow } from './fetch-window';

/** 返回格式：text 为默认（阅读类场景更完整），markdown 用于需要链接/结构的场景 */
export type FetchFormat = 'text' | 'markdown';

/** 超时配置（毫秒） */
const LOAD_URL_TIMEOUT_MS = 15000;
const EXEC_JS_TIMEOUT_MS = 10000;
const OVERALL_TIMEOUT_MS = 30000;

/**
 * 返回正文的长度范围（字符）
 *
 * 上限是硬约束而非建议：正文会整体进入模型上下文，模型自行传一个很大的
 * max_length 就能把上下文窗口一次吃满，因此必须在下游统一钳制。
 */
const MIN_CONTENT_LENGTH = 1000;
const MAX_CONTENT_LENGTH = 20000;
const DEFAULT_CONTENT_LENGTH = 5000;
/** dom-ready 后给 SPA 的额外渲染时间 */
const RENDER_WAIT_MIN_MS = 500;

/** 第一级 net.fetch 的超时（纯 HTTP 拉取，不需要等渲染） */
const STATIC_FETCH_TIMEOUT_MS = 10000;
/**
 * 非 HTML 响应的体积上限（字节）
 *
 * 直接把响应体读成字符串，若服务端返回一个超大文件（如误标为 text/plain 的压缩包），
 * 会一次性吃掉数百 MB 内存。超过上限按"非网页正文"处理，不读取 body。
 */
const STATIC_FETCH_MAX_BYTES = 8 * 1024 * 1024;

/** 静态抓取请求头：伪装成普通浏览器，减少被服务端按 UA 拦截的概率 */
const STATIC_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.9,*/*;q=0.8',
};

/** 正文节点内需要剔除的噪音选择器 */
const NOISE_SELECTORS = [
  'script', 'style', 'noscript', 'nav', 'header', 'footer', 'aside',
  '.ad', '.advertisement', '.sidebar', '.comment', '.comments',
];

/**
 * 生成页面内提取脚本
 *
 * text 模式：用 innerText 读取正文。innerText 会按 CSS 盒模型在
 * <p>、<h*>、<li>、<br> 等块级/换行元素处插入换行，天然保留段落边界，
 * 比 textContent 的"全文压成一坨"可读性高得多。
 * markdown 模式：回传清洗后的正文 HTML；内联 base64 图片替换为
 * 「[图片]」占位符，避免 data: URI 把长度配额吃光导致正文被截断。
 */
function buildExtractScript(format: FetchFormat): string {
  const wantHtml = format === 'markdown';
  const noise = JSON.stringify(NOISE_SELECTORS);

  return `
    (function () {
      const NOISE = ${noise};
      const BLOCK_BREAK = /\\n{3,}/g;

      /** 归一化文本：压缩行内空白，保留段落换行 */
      const normalizeText = (raw) =>
        (raw || '')
          .replace(/\\r\\n?/g, '\\n')      // 统一换行符
          .replace(/[ \\t]+/g, ' ')        // 压缩行内空白
          .replace(/ *\\n */g, '\\n')       // 去掉行首尾空格
          .replace(BLOCK_BREAK, '\\n\\n')   // 最多保留一个空行
          .trim();

      /** 读取正文纯文本：优先 innerText（保留块级换行），失败回退 textContent */
      const textOf = (el) => {
        let raw = '';
        try {
          raw = el.innerText || '';
        } catch (e) {
          raw = '';
        }
        if (!raw) raw = el.textContent || '';
        // innerText 不可用时（如元素未参与布局），退化为按块级标签手动插换行
        return normalizeText(raw);
      };

      /** 剔除噪音节点（一次性隐形窗口，直接改实时 DOM 即可） */
      const removeNoise = (root) => {
        NOISE.forEach((sel) => {
          try {
            root.querySelectorAll(sel).forEach((el) => el.remove());
          } catch (e) { /* 选择器异常忽略 */ }
        });
      };

      /** 生成用于 Markdown 的清洗后 HTML，并把 base64 图片降级为占位符 */
      const buildCleanHtml = (root) => {
        const clone = root.cloneNode(true);
        removeNoise(clone);
        clone.querySelectorAll('img').forEach((img) => {
          const src = img.getAttribute('src') || '';
          const srcset = img.getAttribute('srcset') || '';
          if (/^data:/i.test(src) || /data:/i.test(srcset)) {
            // 内联 base64 图片对 Agent 无价值，替换为简短占位符。
            // 用全角括号而非半角 []，避免 Turndown 把它转义成 \[...\] 污染正文
            const alt = (img.getAttribute('alt') || '').trim();
            img.replaceWith(
              document.createTextNode(alt ? '【图片：' + alt + '】' : '【图片】')
            );
          } else if (srcset) {
            img.removeAttribute('srcset'); // 多分辨率集合也没必要保留
          }
        });
        // 其余可能内联大体积数据的属性一并清洗
        clone.querySelectorAll('[href^="data:"], [poster^="data:"]').forEach((el) => {
          el.removeAttribute('href');
          el.removeAttribute('poster');
        });
        return clone.innerHTML;
      };

      const title = document.title || '';
      // 策略1：语义标签（article/main/role=main）
      const semantic = document.querySelector('article')
        || document.querySelector('main')
        || document.querySelector('[role="main"]');
      if (semantic) {
        removeNoise(semantic);
        const text = textOf(semantic);
        if (text.length > 200) {
          return {
            title,
            text,
            html: ${wantHtml} ? buildCleanHtml(semantic) : '',
            method: 'semantic',
          };
        }
      }
      // 策略2：body 正文（已剔除噪音）
      if (document.body) {
        removeNoise(document.body);
        return {
          title,
          text: textOf(document.body),
          html: ${wantHtml} ? buildCleanHtml(document.body) : '',
          method: 'body',
        };
      }
      return { title, text: '', html: '', method: 'none' };
    })()
  `;
}

/** Markdown 转换器（复用实例） */
const turndown = new TurndownService({
  headingStyle: 'atx',
  codeBlockStyle: 'fenced',
  bulletListMarker: '-',
});
turndown.remove(['script', 'style', 'noscript']);

/** 形如 `scheme://` 的绝对地址（只要有协议就不做任何猜测） */
const HAS_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:\/\//i;

/**
 * 校验并归一化待抓取 URL（web_fetch 与 web_open 共用，只此一份实现）
 *
 * 安全边界：Agent 工具的参数由模型生成，而模型可能被网页内容注入诱导，
 * 传入 file://（读本地文件）、javascript:、自定义协议等。一旦交给
 * BrowserWindow 加载，就变成越权读取本机文件。此处只放行 http/https。
 *
 * 顺便处理"缺协议"：WHATWG URL 不像地址栏那样会猜协议，`www.example.com`
 * 会直接抛错，导致模型白挨一次"无效地址"再补写重试。因此对不含 `scheme://`
 * 的输入先按 https 补全；补全后仍要过 http/https 白名单，安全边界不变
 * （`file://`、`javascript:`、`data:` 带协议或不带协议都会被挡下）。
 * @returns 归一化后的 URL；非法协议或无法解析时返回 null
 */
export function normalizeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const input = raw.trim();
  if (!input) return null;

  // 带反斜杠或空白的是路径形态（如 \\server\share），不是网址，补协议只会变成误请求
  if (/[\\\s]/.test(input)) return null;

  const candidate = HAS_SCHEME_PATTERN.test(input) ? input : `https://${input}`;

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    // 补协议后的兜底：主机名必须是带点号的域名（或 localhost）。
    // 否则"苹果发布会"这类普通短语会被补成 https://xn--... 发一次无意义的 DNS 请求，
    // 报错信息还会从"无效地址"退化成"获取网页失败"，反而更难判断。
    if (!parsed.hostname.includes('.') && parsed.hostname !== 'localhost') return null;
    return parsed.href;
  } catch {
    // URL 解析失败（含非法字符、结构不完整等）一律拒绝
    return null;
  }
}

/** 第一级抓取的结果：要么直接可返回，要么明确告知"该升级到窗口渲染" */
type StaticFetchResult =
  | { kind: 'ok'; title: string; content: string }
  | { kind: 'html' }
  | { kind: 'binary'; detail: string }
  | { kind: 'error'; detail: string };

/**
 * 按 content-type 判定响应类别
 *
 * 保守策略：缺失或无法识别的类型一律按 HTML 处理（升级窗口渲染），
 * 因为窗口渲染的正文提取质量最高，宁可慢一点也不返回残缺内容。
 */
function classifyContentType(contentType: string): 'html' | 'json' | 'xml' | 'text' | 'binary' {
  const ct = contentType.toLowerCase();
  if (!ct) return 'html';
  if (ct.includes('text/html') || ct.includes('application/xhtml')) return 'html';
  if (ct.includes('json')) return 'json';
  if (ct.includes('xml') || ct.includes('rss') || ct.includes('atom')) return 'xml';
  if (ct.startsWith('text/')) return 'text';
  return 'binary';
}

/**
 * 兜底嗅探：content-type 缺失/标错时，用正文首字符判断是不是结构化数据
 *
 * 有些接口/静态站点不返回 content-type 或统一标成 text/html，正文其实是 JSON。
 * 这类内容无 HTML 标签，走窗口渲染纯属浪费，用首字符就能识别。
 */
function looksLikeJson(text: string): boolean {
  const head = text.trimStart()[0];
  return head === '{' || head === '[';
}

/** 非 HTML 内容的展示标题（没有 <title>，用内容类型描述代替） */
function staticTitle(kind: string, contentType: string): string {
  const label = kind === 'json' ? 'JSON 数据' : kind === 'xml' ? 'XML 数据' : '纯文本';
  return contentType ? `${label} (${contentType})` : label;
}

/**
 * 第一级抓取：用 Electron net.fetch 直接拉取（走 Chromium 网络栈，TLS 指纹正常）
 *
 * 只有确认是"非 HTML 正文"时才读 body 并返回；HTML 一律交给上层升级窗口渲染，
 * 避免在 Node 侧维护第二套 HTML 解析逻辑（那正是本项目刚统一掉的重复实现）。
 */
async function fetchStaticContent(targetUrl: string): Promise<StaticFetchResult> {
  let response: Response;
  try {
    response = await net.fetch(targetUrl, {
      headers: STATIC_HEADERS,
      redirect: 'follow',
      signal: AbortSignal.timeout(STATIC_FETCH_TIMEOUT_MS),
    });
  } catch (err: any) {
    // 网络层失败不直接报错：窗口渲染可能成功（如某些站点只放行带回跳的浏览器请求）
    return { kind: 'error', detail: err?.message || String(err) };
  }

  if (!response.ok) {
    return { kind: 'error', detail: `HTTP ${response.status}` };
  }

  const contentType = (response.headers.get('content-type') || '').trim();
  const category = classifyContentType(contentType);

  // 二进制内容（图片/PDF/压缩包）不是网页正文，交回上层给出明确提示
  if (category === 'binary') {
    return { kind: 'binary', detail: contentType || '未知类型' };
  }

  // 体积护栏：按声明长度预判，避免把超大文件整个读进内存
  const declaredSize = Number(response.headers.get('content-length'));
  if (Number.isFinite(declaredSize) && declaredSize > STATIC_FETCH_MAX_BYTES) {
    return {
      kind: 'binary',
      detail: `内容过大（${(declaredSize / 1024 / 1024).toFixed(1)}MB，上限 ${STATIC_FETCH_MAX_BYTES / 1024 / 1024}MB）`,
    };
  }

  let body: string;
  try {
    body = await response.text();
  } catch (err: any) {
    return { kind: 'error', detail: err?.message || String(err) };
  }

  // HTML 交由窗口渲染；但先看一眼前几个字符，识别被标错类型的 JSON 正文
  if (category === 'html') {
    return looksLikeJson(body) ? { kind: 'ok', title: staticTitle('json', contentType), content: body } : { kind: 'html' };
  }

  return { kind: 'ok', title: staticTitle(category, contentType), content: body };
}

/**
 * 统一裁剪与拼装
 *
 * 两条抓取路径共用：无论来自 net.fetch 还是窗口渲染，输出格式、空行压缩、
 * 截断提示都保持一致，调用方（模型）无需感知内部走了哪条路。
 */
function finalizeContent(
  title: string,
  targetUrl: string,
  content: string,
  contentLimit: number
): string {
  let body = content.replace(/\n{3,}/g, '\n\n').trim();
  if (body.length > contentLimit) {
    body = body.substring(0, contentLimit) + `\n\n[...内容已截断，共 ${body.length} 字符]`;
  }
  return `标题: ${title || targetUrl}\nURL: ${targetUrl}\n\n${body}`;
}

/**
 * 第二级抓取：用隐藏窗口加载网页并提取内容（HTML / SPA 专用）
 * @param targetUrl 已校验的 URL
 * @returns 形如「标题: xxx\nURL: xxx\n\n正文」的字符串；失败时返回错误文案（不抛异常）
 */
async function fetchWithRenderWindow(
  targetUrl: string,
  format: FetchFormat,
  contentLimit: number
): Promise<string> {
  // 并发闸门：与 web_search 的浏览器自动化共用额度，避免并行抓取拉起一堆渲染进程
  let releaseSlot: (() => void) | null = null;
  try {
    releaseSlot = await acquireFetchSlot();
  } catch (err: any) {
    return `获取网页失败: ${err?.message || String(err)}`;
  }

  const fetchWin = createFetchWindow();

  // 幂等销毁，防止 finally 与超时定时器重复触发
  let destroyed = false;
  const safeDestroy = (): void => {
    if (!destroyed && !fetchWin.isDestroyed()) {
      destroyed = true;
      fetchWin.destroy();
    }
  };

  // 整体超时兜底：无论何种原因挂起，30s 后强制销毁窗口
  const overallTimer = setTimeout(() => {
    console.warn(`[web_fetch] 整体超时（${OVERALL_TIMEOUT_MS}ms），强制销毁窗口: ${targetUrl}`);
    safeDestroy();
  }, OVERALL_TIMEOUT_MS);

  try {
    // 只等 DOM 就绪（dom-ready），不等全站资源加载完（did-finish-load）：
    // 正文在 DOM 就绪时已可取到，而门户站的埋点/广告长连接会把 did-finish-load
    // 拖到 15s 以上（实测 163.com 直接超时）。事件必须先注册再发起加载，否则会错过。
    // 用对象持有错误而不直接放局部变量：赋值发生在回调里，TS 会把它收窄成 never
    const loadState: { error: Error | null } = { error: null };
    const domReady = new Promise<'dom'>((resolve) => {
      fetchWin.webContents.once('dom-ready', () => resolve('dom'));
    });
    const loadSettled = fetchWin.webContents.loadURL(targetUrl).then(
      () => 'loaded' as const,
      (err: Error) => {
        loadState.error = err;
        return 'failed' as const;
      }
    );

    const outcome = await Promise.race([
      domReady,
      loadSettled,
      new Promise<'timeout'>((resolve) =>
        setTimeout(() => resolve('timeout'), LOAD_URL_TIMEOUT_MS)
      ),
    ]);

    // 加载失败或超时：DOM 始终没就绪，此时提取只会拿到空壳，直接报错
    if (outcome === 'timeout' || outcome === 'failed') {
      const reason = loadState.error?.message || `页面加载超时（${LOAD_URL_TIMEOUT_MS / 1000}s）`;
      return `获取网页失败: ${reason}`;
    }

    // DOM 就绪后再留一小段时间给 SPA 完成首屏渲染
    await new Promise<void>((resolve) => setTimeout(resolve, RENDER_WAIT_MIN_MS));

    // 提取脚本的超时兜底；成功后必须清掉定时器，否则 10s 后会误报"超时"日志
    let execTimer: NodeJS.Timeout | null = null;
    const extracted = await Promise.race([
      fetchWin.webContents.executeJavaScript(buildExtractScript(format)),
      new Promise<null>((resolve) => {
        execTimer = setTimeout(() => {
          console.warn(`[web_fetch] executeJavaScript 超时（${EXEC_JS_TIMEOUT_MS}ms）: ${targetUrl}`);
          resolve(null);
        }, EXEC_JS_TIMEOUT_MS);
      }),
    ]).finally(() => {
      if (execTimer) clearTimeout(execTimer);
    });

    if (!extracted || !extracted.text) {
      return `无法提取网页内容: ${targetUrl}`;
    }

    // 按 format 生成内容：markdown 走 Turndown，text 直接用压缩后的纯文本
    let content = extracted.text as string;
    if (format === 'markdown' && extracted.html) {
      try {
        content = turndown.turndown(extracted.html);
      } catch (err) {
        // 转换失败（如畸形 HTML）时退回纯文本，保证工具可用
        console.warn('[web_fetch] Markdown 转换失败，回退纯文本:', err);
        content = extracted.text;
      }
    }

    return finalizeContent(extracted.title, targetUrl, content, contentLimit);
  } catch (err: any) {
    return `获取网页失败: ${err.message}`;
  } finally {
    clearTimeout(overallTimer);
    safeDestroy();
    // 释放窗口渲染名额（幂等，异常路径同样会执行）
    releaseSlot?.();
  }
}

/**
 * 网页正文提取入口（web_fetch 的唯一实现）
 *
 * 分级策略：
 * 1. net.fetch 直取 —— 非 HTML 正文（JSON/纯文本/XML）直接返回，零窗口开销；
 * 2. 隐藏窗口渲染 —— HTML/SPA，或静态抓取失败（网络异常、非 2xx）时升级，保证可用性。
 * 协议白名单与长度钳制统一在此收口，Agent 工具与渲染进程 IPC 两条入口共用。
 */
export async function fetchPageContent(
  url: string,
  format: FetchFormat = 'text',
  maxLength: number = DEFAULT_CONTENT_LENGTH
): Promise<string> {
  const targetUrl = normalizeHttpUrl(url);
  if (!targetUrl) {
    return `无效的网页地址（仅支持 http/https）: ${String(url ?? '(空)')}`;
  }

  const requestedLength = Number(maxLength);
  const contentLimit = Number.isFinite(requestedLength)
    ? Math.min(MAX_CONTENT_LENGTH, Math.max(MIN_CONTENT_LENGTH, Math.floor(requestedLength)))
    : DEFAULT_CONTENT_LENGTH;

  const staticResult = await fetchStaticContent(targetUrl);

  if (staticResult.kind === 'ok') {
    console.log(`[web_fetch] 静态抓取命中（无需渲染）: ${targetUrl}`);
    return finalizeContent(staticResult.title, targetUrl, staticResult.content, contentLimit);
  }

  if (staticResult.kind === 'binary') {
    // 明确不是网页：直接告知，避免白等一次窗口渲染
    return `该地址返回的不是网页正文（${staticResult.detail}）: ${targetUrl}`;
  }

  // kind = 'html' | 'error' → 升级窗口渲染；error 时把静态失败的原始原因写进日志便于排查
  if (staticResult.kind === 'error') {
    console.warn(`[web_fetch] 静态抓取失败（${staticResult.detail}），升级窗口渲染: ${targetUrl}`);
  } else {
    console.log(`[web_fetch] HTML 内容，升级窗口渲染: ${targetUrl}`);
  }

  return fetchWithRenderWindow(targetUrl, format, contentLimit);
}
