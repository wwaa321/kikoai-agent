/**
 * browser-agent-tools.ts — 浏览器 Agent 工具定义
 *
 * 提供 web_fetch、web_search、web_open 三个 Agent 工具，
 * 遵循 AgentTool 接口规范，注册到 dynamicToolRegistry。
 *
 * D1 决策：使用 Electron offscreen 渲染（BrowserWindow）提取网页内容
 * D2 决策：使用多引擎降级搜索（Bing → 百度 → 浏览器自动化）
 *
 * 正文提取实现已抽取到 browser/page-extractor.ts，与渲染进程 IPC 共用一份，
 * 避免两处实现漂移（format 参数、超时与销毁策略都只维护一处）。
 */

import { AgentTool } from '../agent-tools';
import { searchWithFallback } from '../browser/search-engine';
import { fetchPageContent } from '../browser/page-extractor';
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
          '获取指定 URL 的网页内容。默认返回纯文本（保留段落结构，适合阅读与摘要）；需要保留超链接/文档结构时用 markdown。',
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
              description: '返回格式：text（纯文本，保留段落边界，默认）或 markdown（保留链接与结构）',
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
        const format = (args.format === 'markdown' ? 'markdown' : 'text') as 'text' | 'markdown';
        const maxLength = args.max_length || 5000;

        // D1 决策：使用 Electron offscreen 渲染提取内容（共享实现，format 真正生效）
        return await fetchPageContent(args.url, format, maxLength);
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
