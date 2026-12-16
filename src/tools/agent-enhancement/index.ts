/**
 * Agent 增强工具 - 前端工具定义
 *
 * 为 Agent 模式提供引用标注、任务规划、学术论文检索等增强能力。
 * 工具的实际执行在主进程（agent-enhancement-tools.ts），前端只登记函数名。
 *
 * 特点：
 *   - sidebar: null — 无侧边栏入口，无前端界面
 *   - 工具仅在工具箱管理界面显示，启用后向 Agent 注册函数工具
 *   - 不注入 prompt 引导，由 Agent 自主决定调用时机
 */

import type { ToolDefinition } from '../../toolbox/types';

export const agentEnhancementTool: ToolDefinition = {
  id: 'agent-enhancement',
  name: 'Agent 增强',
  description: '提供论文检索、引用标注、任务规划等 Agent 增强能力',
  category: 'productivity',
  version: '1.0.0',
  isPremium: false,

  // 无侧边栏入口，无前端界面
  // 工具仅在工具箱管理界面显示，启用后向 Agent 注册函数工具
  sidebar: null,

  // Agent 函数名（签名与实现都在主进程的 AgentTool.definition 中）
  agentFunctionNames: ['cite_source', 'make_plan', 'paper_search', 'extract_evidence', 'verify_claim'],

  onEnable: async () => {
    console.log('[Agent-Enhancement] Tool enabled');
  },

  onDisable: async () => {
    console.log('[Agent-Enhancement] Tool disabled');
  },
};
