/**
 * browser-handlers.ts — 浏览器 IPC 处理器
 *
 * 注册渲染进程与主进程之间的浏览器相关 IPC 通道。
 * 包括：网页抓取、互联网搜索、浏览器窗口控制等。
 *
 * 注意：浏览器窗口的 IPC 已在 BrowserWindowManager 中注册，
 * 此处仅注册 web_fetch 和 web_search 的渲染进程调用通道。
 *
 * 正文提取与 Agent 工具共用 browser/page-extractor.ts 的实现，
 * format（text/markdown）在此真正生效，并带有完整超时与销毁保护。
 */

import { ipcMain } from 'electron';
import { searchWithFallback } from '../browser/search-engine';
import { fetchPageContent, FetchFormat } from '../browser/page-extractor';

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
        // format 仅接受 text/markdown，未指定时默认 text（阅读/摘要场景信噪比更高）
        const format: FetchFormat = args.format === 'markdown' ? 'markdown' : 'text';
        // 长度钳制与 URL 协议校验由 fetchPageContent 统一处理
        const maxLength = args.max_length || 5000;

        const result = await fetchPageContent(args.url, format, maxLength);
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
        // 数量钳制由 searchWithFallback 统一处理，此处不重复实现，避免两处规则漂移
        const { results, backend } = await searchWithFallback(args.query, args.count);
        return { success: true, data: results, backend };
      } catch (err: any) {
        return { success: false, error: `搜索失败: ${err.message}` };
      }
    }
  );
}
