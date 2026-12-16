/**
 * 记忆模块 ToolDefinition
 *
 * 注册到工具箱，提供侧边栏入口和 Agent 函数定义。
 * 非高级用户功能，默认可用。
 */

import type { ToolDefinition } from '../../toolbox/types';

export const memoryTool: ToolDefinition = {
  id: 'memory',
  name: '长期记忆',
  description: '让 AI 记住你的偏好和重要信息，跨对话保持记忆，无需每次重复说明背景',
  category: 'other',
  version: '1.0.0',
  isPremium: false,

  sidebar: {
    id: 'memory',
    icon: 'Brain',
    label: '记忆',
    order: 50,
    component: 'MemoryView',
  },

  agentFunctionNames: ['memory_search', 'memory_write', 'memory_reflect', 'cognitive_model_update'],

  onEnable: async () => {
    console.log('[Memory] Tool enabled');
    // 启用时同步人格配置到核心记忆层
    try {
      await window.electron.memory.syncProfile();
    } catch (e) {
      console.error('[Memory] Failed to sync profile on enable:', e);
    }
  },

  onDisable: async () => {
    console.log('[Memory] Tool disabled');
  },
};
