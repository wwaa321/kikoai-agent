/**
 * 视觉识别工具 - Agent 工具与 IPC 处理器
 *
 * 为 Agent 模式提供图片内容识别能力，通过专用视觉模型（OpenAI 兼容）
 * 分析图片并返回文本描述。独立于主对话模型，配置存储在 vision_config 表。
 *
 * 工作流程：
 *   1. ChatWindow 上传图片 → 主进程缓存 base64 → 返回 image_id
 *   2. ChatWindow 在消息 content 中嵌入 [Image: image_id, filename] 占位符
 *   3. Agent 调用 vision_analyze({ image_id, question })
 *   4. 工具从缓存取图 → 调用视觉模型 → 返回识别结果
 *   5. 流式结束后 ChatWindow 通知主进程清理缓存
 */

import { ipcMain } from 'electron';
import type sqlite3 from 'sqlite3';
import OpenAI from 'openai';
import type { AgentTool } from '../agent-tools';
import { encryptPassword, decryptPassword } from './communication-service';

// ========== 数据库工具函数 ==========

/** 查询单行 */
function dbGet<T = any>(db: sqlite3.Database, sql: string, params: any[] = []): Promise<T | null> {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err: any, row: any) => {
      if (err) return reject(err);
      resolve(row || null);
    });
  });
}

/** 执行写操作 */
function dbRun(db: sqlite3.Database, sql: string, params: any[] = []): Promise<void> {
  return new Promise((resolve, reject) => {
    db.run(sql, params, (err: any) => {
      if (err) return reject(err);
      resolve();
    });
  });
}

// ========== 图片缓存 ==========
// 主进程内存缓存：image_id → { base64, mime, fileName }
// 生命周期：消息发送前缓存 → 工具执行时读取 → 流式结束后清理

interface CachedImage {
  base64: string;
  mime: string;
  fileName: string;
}

const imageCache = new Map<string, CachedImage>();

/** 缓存图片并返回 image_id（导出供 read_workspace_file 工具复用） */
export function cacheImage(base64: string, mime: string, fileName: string): string {
  const imageId = `img_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  imageCache.set(imageId, { base64, mime, fileName });
  return imageId;
}

/** 取出缓存的图片（工具执行时调用） */
function getCachedImage(imageId: string): CachedImage | null {
  return imageCache.get(imageId) || null;
}

/** 清理过期缓存（消息发送完成后调用） */
function clearImageCache(imageIds: string[]): void {
  imageIds.forEach((id) => imageCache.delete(id));
}

// ========== 配置读写 ==========

interface VisionConfig {
  service_url: string;
  api_key: string; // 明文（运行时使用）
  model_id: string;
  detail: string;
  max_image_size: number;
}

/** 读取并解密配置（工具执行时使用） */
async function getDecryptedVisionConfig(db: sqlite3.Database): Promise<VisionConfig | null> {
  const row = await dbGet<any>(db, 'SELECT * FROM vision_config WHERE id = ?', ['default']);
  if (!row) return null;
  return {
    service_url: row.service_url || '',
    api_key: row.api_key ? decryptPassword(row.api_key) : '',
    model_id: row.model_id || '',
    detail: row.detail || 'auto',
    max_image_size: row.max_image_size || 5242880,
  };
}

/** 读取配置（api_key 脱敏，配置页展示用） */
async function getMaskedVisionConfig(db: sqlite3.Database): Promise<any> {
  const row = await dbGet<any>(db, 'SELECT * FROM vision_config WHERE id = ?', ['default']);
  if (!row) return null;
  return {
    ...row,
    api_key: row.api_key ? '••••••••' : '',
  };
}

/** 保存配置（api_key 加密存储；未提供新值时保留原值） */
async function saveVisionConfig(
  db: sqlite3.Database,
  config: {
    service_url: string;
    api_key?: string; // 可选：未提供或为脱敏占位符则保留原值
    model_id: string;
    detail: string;
    max_image_size: number;
  }
): Promise<void> {
  const existing = await dbGet<any>(db, 'SELECT api_key FROM vision_config WHERE id = ?', ['default']);
  // api_key 处理：空值或脱敏占位符 → 保留原值；否则加密
  const apiKeyToSave =
    config.api_key && config.api_key !== '••••••••'
      ? encryptPassword(config.api_key)
      : existing?.api_key || '';

  const now = new Date().toISOString();
  await dbRun(
    db,
    `INSERT INTO vision_config (id, service_url, api_key, model_id, detail, max_image_size, updated_at)
     VALUES ('default', ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       service_url = excluded.service_url,
       api_key = excluded.api_key,
       model_id = excluded.model_id,
       detail = excluded.detail,
       max_image_size = excluded.max_image_size,
       updated_at = excluded.updated_at`,
    [config.service_url, apiKeyToSave, config.model_id, config.detail, config.max_image_size, now]
  );
}

// ========== Agent 工具：vision_analyze ==========

const visionAnalyzeTool: AgentTool = {
  definition: {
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
            description: '针对图片的具体问题或分析意图，例如"这张图里有什么"、"识别图中的文字"、"描述图片中的场景"等',
          },
        },
        required: ['image_id', 'question'],
      },
    },
  },
  execute: async (args, db) => {
    try {
      const { image_id, question } = args;

      // 1. 取出缓存的图片
      const image = getCachedImage(image_id);
      if (!image) {
        return `[视觉识别失败] 未找到图片 ${image_id}，可能已过期或 image_id 错误。请告知用户重新上传图片。`;
      }

      // 2. 读取视觉模型配置
      const config = await getDecryptedVisionConfig(db as sqlite3.Database);
      if (!config || !config.service_url || !config.api_key || !config.model_id) {
        return `[视觉识别失败] 视觉识别工具未配置完整。请在"设置 → 视觉识别"中填写 service_url、api_key、model_id 后重试。`;
      }

      // 3. 调用专用视觉模型（OpenAI 兼容格式，独立于主对话模型）
      const client = new OpenAI({
        apiKey: config.api_key,
        baseURL: config.service_url,
      });

      // OpenAI SDK 4.x 类型定义未将 image_url 纳入 content part 联合类型，
      // 但 Vision API 实际支持，使用 as any 绕过类型检查
      const response = await client.chat.completions.create({
        model: config.model_id,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: question },
              {
                type: 'image_url',
                image_url: {
                  url: `data:${image.mime};base64,${image.base64}`,
                  detail: config.detail,
                },
              } as any,
            ],
          },
        ],
        max_tokens: 1500,
      });

      const result = response.choices[0]?.message?.content || '[视觉识别返回空内容]';
      return `[图片 ${image.fileName} 的识别结果]\n${result}`;
    } catch (err: any) {
      console.error('[Vision] analyze error:', err);
      return `[视觉识别失败] ${err.message}`;
    }
  },
};

export const visionAgentTools: AgentTool[] = [visionAnalyzeTool];

// ========== IPC 处理器 ==========

/**
 * 注册视觉识别工具相关 IPC 处理器
 * 包括：图片缓存管理、配置读写、测试连接
 */
export function registerVisionHandlers(db: sqlite3.Database): void {
  // 渲染进程上传图片到主进程缓存，返回 imageId
  ipcMain.handle('vision:cache-image', (_event, payload: { base64: string; mime: string; fileName: string }) => {
    try {
      const imageId = cacheImage(payload.base64, payload.mime, payload.fileName);
      return { success: true, imageId };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 渲染进程清理图片缓存（消息发送完成后调用）
  ipcMain.handle('vision:clear-cache', (_event, imageIds: string[]) => {
    clearImageCache(imageIds);
    return { success: true };
  });

  // 读取配置（脱敏，配置页展示用）
  ipcMain.handle('vision:get-config', async () => {
    try {
      const config = await getMaskedVisionConfig(db);
      return { success: true, config };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 保存配置
  ipcMain.handle('vision:save-config', async (_event, config: any) => {
    try {
      await saveVisionConfig(db, config);
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 测试连接：用配置的视觉模型识别一张 1x1 测试图片
  ipcMain.handle('vision:test-connection', async (_event, config: any) => {
    try {
      // 解析 api_key：若为脱敏占位符则读取已存储的密钥
      let apiKey = config.api_key;
      if (!apiKey || apiKey === '••••••••') {
        const stored = await getDecryptedVisionConfig(db);
        apiKey = stored?.api_key || '';
      }

      if (!config.service_url || !apiKey || !config.model_id) {
        return { success: false, error: '请填写完整的 service_url、api_key、model_id' };
      }

      const client = new OpenAI({ apiKey, baseURL: config.service_url });
      // 32x32 红色 PNG 测试图（通义千问视觉模型要求图片宽高均 ≥ 10px，1x1 会被拒绝）
      const testImage =
        'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAAaSURBVFhH7cEBAQAAAIIg/69uSEABAAAA7wYQIAABwWAsnwAAAABJRU5ErkJggg==';
      const response = await client.chat.completions.create({
        model: config.model_id,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: '请简短描述这张图片' },
              { type: 'image_url', image_url: { url: `data:image/png;base64,${testImage}` } },
            ],
          },
        ],
        max_tokens: 100,
      });
      const reply = response.choices[0]?.message?.content || '(空响应)';
      return { success: true, reply };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });
}
