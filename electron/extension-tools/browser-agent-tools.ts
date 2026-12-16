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

import { shell } from 'electron';
import { AgentTool } from '../agent-tools';
import { searchWithFallback } from '../browser/search-engine';
import { fetchPageContent } from '../browser/page-extractor';
import type { BrowserWindowManager } from '../browser/browser-window-manager';

/**
 * 校验并归一化 URL，仅放行 http/https
 *
 * 安全边界：web_open 的参数由模型生成，可能被网页内容注入诱导传出
 * file://、custom-protocol 等地址。内置窗口加载有管理器兜底，但
 * shell.openExternal 会把任意协议交给操作系统拉起外部程序，必须前置拦截。
 * @returns 归一化后的 URL；非法协议或无法解析时返回 null
 */
function normalizeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.href;
  } catch {
    return null;
  }
}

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
              description:
                '返回内容的最大字符数，默认 5000；允许范围 1000-20000（超出部分会被截断）',
            },
          },
          required: ['url'],
        },
      },
    },
    execute: async (args) => {
      try {
        const format = (args.format === 'markdown' ? 'markdown' : 'text') as 'text' | 'markdown';
        // 长度钳制与 URL 协议校验统一在 fetchPageContent 内完成，此处不重复实现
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
          '在互联网上搜索信息，返回若干条结果（标题、链接、摘要）。用于发现信息来源：摘要可能过时或被截断，需要具体细节时请随后用 web_fetch 读取链接正文。' +
          'query 必须原样使用用户给出的搜索词，不要自行缩写、删减或改写关键词（例如用户说"国产手机发布"，就必须传"国产手机发布"，不能只传"国产"）；' +
          '只有用户给的是整句话（如"帮我查一下最近国产手机发布的情况"）时才从中提取关键词，并可加 site:、filetype: 等操作符收窄范围。' +
          '搜索结果不含发布时间，涉及"最新/近期"的结论请用 web_fetch 核实日期。',
        parameters: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description:
                '搜索关键词：原样使用用户给出的搜索词，不要缩写或删减（可用 site: / filetype: 等操作符）',
            },
            count: {
              type: 'number',
              description: '返回结果数量，默认 5；允许范围 1-10（超出会被钳制）',
            },
          },
          required: ['query'],
        },
      },
    },
    execute: async (args) => {
      try {
        // 空查询会让各后端返回搜索首页并走完整个降级链（最坏 20s+），提前拦截
        const query = typeof args.query === 'string' ? args.query.trim() : '';
        if (!query) {
          return '搜索关键词不能为空，请提供简短的关键词后重试';
        }

        // D2 决策：多引擎降级搜索（数量钳制已在 searchWithFallback 内统一处理）
        const { results, backend } = await searchWithFallback(query, args.count);
        // 日志带完整 query：排查"结果与关键词不符"时，先确认请求参数是否就是模型给的原词
        console.log(`[web_search] query="${query}", backend=${backend}, results=${results.length}`);

        if (results.length === 0) {
          return `未找到与「${query}」相关的结果。可换用更简短/更通用的关键词，或直接对已知网址调用 web_fetch。`;
        }

        const formatted = results
          .map(
            (r, i) =>
              `${i + 1}. ${r.title}\n   链接: ${r.url}\n   摘要: ${r.snippet || '无'}`
          )
          .join('\n\n');

        // 不向模型暴露后端名：对决策无价值，属于纯 token 噪音
        return `搜索「${query}」的结果:\n\n${formatted}`;
      } catch (err: any) {
        // 错误信息附带可执行的下一步，模型才能自行纠偏
        return `搜索失败: ${err.message}\n可尝试更简短的关键词，或直接对已知网址调用 web_fetch。`;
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
        // 协议白名单：外部打开会把 URL 直接交给操作系统，必须先拦非法协议
        const url = normalizeHttpUrl(args.url);
        if (!url) {
          return `无效的网页地址（仅支持 http/https）: ${String(args.url ?? '(空)')}`;
        }

        const target = args.target === 'external' ? 'external' : 'internal';

        if (target === 'external') {
          await shell.openExternal(url);
          return `已在外部浏览器中打开: ${url}`;
        }

        // 副作用直接在本工具内完成：不再返回魔术字符串交由 Agent Loop 拦截，
        // 否则 runAgentLoopOnce / agent-session 等未实现拦截的调用路径会把标记原样漏给模型
        browserManager.createBrowserWindow(url);
        return `已在内置浏览器中打开: ${url}`;
      } catch (err: any) {
        return `打开浏览器失败: ${err.message}`;
      }
    },
  };

  return [webFetchTool, webSearchTool, webOpenTool];
}
