/**
 * 视觉识别工具 - 前端工具定义
 *
 * 为 Agent 模式提供图片内容识别能力。
 * 工具的实际执行在主进程（vision-agent-tools.ts），agentHandlers 仅作占位。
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

  agentFunctions: [
    {
      type: 'function',
      function: {
        name: 'vision_analyze',
        description:
          '分析图片内容并返回文本描述。当用户消息中包含 [Image: image_id, filename] 占位符时，可调用此工具识别图片内容。image_id 必须来自当前对话中用户上传的图片占位符。',
        parameters: {
          type: 'object',
          properties: {
            image_id: {
              type: 'string',
              description: '图片标识符，来自消息中的 [Image: image_id, filename] 占位符',
            },
            question: {
              type: 'string',
              description:
                '针对图片的具体问题或分析意图，例如"这张图里有什么"、"识别图中的文字"、"描述图片中的场景"等',
            },
          },
          required: ['image_id', 'question'],
        },
      },
    },
  ],

  // execute 在主进程执行，agentHandlers 仅作占位
  agentHandlers: {
    vision_analyze: async () => 'should be executed in main process',
  },

  onEnable: async () => {
    console.log('[Vision] Tool enabled');
  },

  onDisable: async () => {
    console.log('[Vision] Tool disabled');
  },
};
