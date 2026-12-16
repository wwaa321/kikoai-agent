/**
 * browser/index.ts — 浏览器工具前端定义
 *
 * 遵循 ToolDefinition 接口，注册到 ToolboxStore。
 * 定义侧边栏入口与 Agent 函数名；函数签名与实现在主进程 browser-agent-tools.ts。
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

  agentFunctionNames: ['web_fetch', 'web_search', 'web_open'],

  onEnable: async () => {
    console.log('[Browser] Tool enabled');
  },

  onDisable: async () => {
    // 禁用时关闭独立窗口，并彻底销毁内嵌视图，释放渲染进程
    try {
      await window.electron.browser.close();
    } catch {
      /* ignore */
    }
    try {
      await window.electron.browser.embeddedClose();
    } catch {
      /* ignore */
    }
    console.log('[Browser] Tool disabled');
  },
};
