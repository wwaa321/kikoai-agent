/**
 * page-extractor.ts — 网页正文提取（web_fetch 的唯一实现）
 *
 * 原先 browser-handlers.ts（渲染进程 IPC）与 browser-agent-tools.ts（Agent 工具）
 * 各自维护了一份几乎相同的实现，且都忽略了 format 参数。此模块统一两者：
 * - format = 'text'     → 纯文本，保留段落边界（默认，信噪比最高）
 * - format = 'markdown' → Turndown 转换后的 Markdown，保留链接/结构
 *
 * 超时保护：
 * - loadURL 15s / executeJavaScript 10s / 整体兜底 30s，确保窗口一定被销毁
 * - 清理使用 destroy() 而非 close()，避免 beforeunload 钩子阻塞
 */

import { BrowserWindow } from 'electron';
import TurndownService from 'turndown';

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
/** did-finish-load 后给 SPA 的额外渲染时间 */
const RENDER_WAIT_MIN_MS = 500;
/** 渲染等待兜底上限 */
const RENDER_WAIT_MAX_MS = 8000;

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

/**
 * 校验并归一化待抓取 URL
 *
 * 安全边界：Agent 工具的参数由模型生成，而模型可能被网页内容注入诱导，
 * 传入 file://（读本地文件）、javascript:、自定义协议等。一旦交给
 * BrowserWindow 加载，就变成越权读取本机文件。此处只放行 http/https。
 * @returns 归一化后的 URL；非法协议或无法解析时返回 null
 */
function normalizeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.href;
  } catch {
    // URL 解析失败（缺少协议、含非法字符等）一律拒绝
    return null;
  }
}

/**
 * 用隐藏窗口加载网页并提取内容
 * @returns 形如「标题: xxx\nURL: xxx\n\n正文」的字符串；失败时返回错误文案（不抛异常）
 */
export async function fetchPageContent(
  url: string,
  format: FetchFormat = 'text',
  maxLength: number = DEFAULT_CONTENT_LENGTH
): Promise<string> {
  // 协议白名单 + 长度钳制统一收口在此，Agent 工具与渲染进程 IPC 两条入口共用
  const targetUrl = normalizeHttpUrl(url);
  if (!targetUrl) {
    return `无效的网页地址（仅支持 http/https）: ${String(url ?? '(空)')}`;
  }

  const requestedLength = Number(maxLength);
  const contentLimit = Number.isFinite(requestedLength)
    ? Math.min(MAX_CONTENT_LENGTH, Math.max(MIN_CONTENT_LENGTH, Math.floor(requestedLength)))
    : DEFAULT_CONTENT_LENGTH;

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
    await Promise.race([
      fetchWin.webContents.loadURL(targetUrl),
      new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(new Error(`页面加载超时（${LOAD_URL_TIMEOUT_MS / 1000}s）`)),
          LOAD_URL_TIMEOUT_MS
        )
      ),
    ]);

    // 渲染等待：did-finish-load 后加短延迟，SPA 最坏等 RENDER_WAIT_MAX_MS
    await new Promise<void>((resolve) => {
      let resolved = false;
      const finish = (): void => {
        if (!resolved) {
          resolved = true;
          resolve();
        }
      };
      fetchWin.webContents.once('did-finish-load', () => setTimeout(finish, RENDER_WAIT_MIN_MS));
      setTimeout(finish, RENDER_WAIT_MAX_MS);
    });

    const extracted = await Promise.race([
      fetchWin.webContents.executeJavaScript(buildExtractScript(format)),
      new Promise<null>((resolve) =>
        setTimeout(() => {
          console.warn(`[web_fetch] executeJavaScript 超时（${EXEC_JS_TIMEOUT_MS}ms）: ${targetUrl}`);
          resolve(null);
        }, EXEC_JS_TIMEOUT_MS)
      ),
    ]);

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
    content = content.replace(/\n{3,}/g, '\n\n').trim();

    if (content.length > contentLimit) {
      content = content.substring(0, contentLimit) + `\n\n[...内容已截断，共 ${content.length} 字符]`;
    }

    const title = extracted.title || targetUrl;
    return `标题: ${title}\nURL: ${targetUrl}\n\n${content}`;
  } catch (err: any) {
    return `获取网页失败: ${err.message}`;
  } finally {
    clearTimeout(overallTimer);
    safeDestroy();
  }
}
