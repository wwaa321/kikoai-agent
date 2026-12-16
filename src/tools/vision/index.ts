/**
 * 视觉识别工具 - 前端工具定义
 *
 * 为 Agent 模式提供图片内容识别能力。
 * 工具的实际执行在主进程（vision-agent-tools.ts），前端只登记函数名。
 * 启用后侧边栏出现「视觉识别」入口，点击进入配置页填写视觉模型信息。
 */

import type { ToolDefinition } from '../../toolbox/types';

export const visionTool: ToolDefinition = {
  id: 'vision',
  name: '视觉识别',
  description: '让 AI 看懂图片内容，上传截图、照片或文档，AI 即可识别并分析其中的信息',
  category: 'other',
  version: '1.0.0',
  isPremium: false,

  sidebar: {
    id: 'vision',
    icon: 'Camera',
    label: '视觉识别',
    order: 130,
    component: 'VisionConfigView',
  },

  agentFunctionNames: ['vision_analyze'],

  onEnable: async () => {
    console.log('[Vision] Tool enabled');
  },

  onDisable: async () => {
    console.log('[Vision] Tool disabled');
  },
};
