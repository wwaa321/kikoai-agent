/**
 * browser/index.ts — 浏览器工具前端定义
 *
 * 遵循 ToolDefinition 接口，注册到 ToolboxStore。
 * 定义侧边栏入口、Agent 函数列表和前端调用处理器。
 */

import type { ToolDefinition } from '../../toolbox/types';

export const browserTool: ToolDefinition = {
  id: 'browser',
  name: '浏览器',
  description: '让 AI 上网搜索信息、读取网页内容，帮你快速获取互联网上的答案',
  category: 'other',
  version: '1.0.0',
  isPremium: true,

  sidebar: {
    id: 'browser',
    icon: 'Globe',
    label: '浏览器',
    order: 90,
    component: 'BrowserView',
  },

  agentFunctions: [
    {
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
    {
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
    {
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
  ],

  agentHandlers: {
    web_fetch: async (args: any) => {
      const result = await window.electron.browser.fetchUrl(
        args.url,
        args.format,
        args.max_length
      );
      if (!result.success) return result.error;
      return result.data;
    },
    web_search: async (args: any) => {
      const result = await window.electron.browser.search(
        args.query,
        args.count
      );
      if (!result.success) return result.error;
      const { data, backend } = result;
      if (!data || data.length === 0)
        return `未找到与「${args.query}」相关的搜索结果`;
      const formatted = data
        .map(
          (r: any, i: number) =>
            `${i + 1}. ${r.title}\n   链接: ${r.url}\n   摘要: ${r.snippet || '无'}`
        )
        .join('\n\n');
      return `搜索「${args.query}」的结果 (via ${backend}):\n\n${formatted}`;
    },
    web_open: async (args: any) => {
      const target = args.target || 'internal';
      if (target === 'external') {
        await window.electron.browser.openExternal(args.url);
        return `已在外部浏览器中打开: ${args.url}`;
      }
      await window.electron.browser.open(args.url);
      return `已在内置浏览器中打开: ${args.url}`;
    },
  },

  onEnable: async () => {
    console.log('[Browser] Tool enabled');
  },

  onDisable: async () => {
    // 禁用时关闭浏览器窗口
    try {
      await window.electron.browser.close();
    } catch {
      /* ignore */
    }
    console.log('[Browser] Tool disabled');
  },
};
