/**
 * AI Action Runner — 执行应用定义的 AI Action 模板
 *
 * 职责：
 * 1. 读取活跃 LLM Provider（llm_providers 表）
 * 2. 按 AIActionDef 模板填充 prompt（替换 {{fieldName}} 占位符）
 * 3. 调用 LLM 生成文本
 *
 * 设计说明：
 * - 独立模块，避免在 index.ts 直接引入 OpenAI SDK
 * - 复用原 ai-service.ts 的 LLM 直调模式（读 llm_providers 表 + new OpenAI）
 * - 不走 llm-chat-once IPC，避免注入人格/记忆上下文（数据场景需纯粹）
 */

import type sqlite3 from 'sqlite3';
import OpenAI from 'openai';
import type { AIActionDef } from './types';

/** LLM Provider 行结构（与 llm_providers 表对应） */
interface LLMProviderRow {
  id: string;
  base_url: string;
  api_key: string;
  models: string;
}

/** 从数据库读取活跃的 LLM Provider */
function getActiveProvider(db: sqlite3.Database): Promise<LLMProviderRow | null> {
  return new Promise((resolve, reject) => {
    db.get(
      'SELECT id, base_url, api_key, models FROM llm_providers WHERE is_active = 1 LIMIT 1',
      (err, row: LLMProviderRow | undefined) => {
        if (err) reject(err);
        else resolve(row ?? null);
      },
    );
  });
}

/** 解析 provider 的可用模型列表，取第一个 */
function pickModel(provider: LLMProviderRow): string {
  try {
    const list = JSON.parse(provider.models || '[]');
    if (Array.isArray(list) && typeof list[0] === 'string') {
      return list[0];
    }
  } catch {
    /* 使用默认模型 */
  }
  return 'gpt-4o-mini';
}

/**
 * 将 prompt 模板中的 {{fieldName}} 占位符替换为记录字段的实际值
 *
 * - 未找到字段时替换为空字符串
 * - 对象/数组类型转换为 JSON 字符串
 */
function fillTemplate(template: string, record: Record<string, any>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_match, fieldName: string) => {
    const value = record[fieldName];
    if (value === undefined || value === null) return '';
    if (typeof value === 'object') {
      try {
        return JSON.stringify(value);
      } catch {
        return String(value);
      }
    }
    return String(value);
  });
}

/**
 * 执行 AI Action
 *
 * @param db      数据库实例（用于读取 LLM Provider）
 * @param action  AI Action 定义（含 prompt 模板与参数）
 * @param record  当前记录数据（用于填充模板）
 * @returns LLM 生成的文本；若未配置 Provider 返回提示信息
 */
export async function runAIAction(
  db: sqlite3.Database,
  action: AIActionDef,
  record: Record<string, any>,
): Promise<string> {
  const provider = await getActiveProvider(db);
  if (!provider || !provider.api_key) {
    return '[未配置 LLM Provider] 请在设置中配置至少一个活跃的 LLM 服务商后重试。';
  }

  // 填充 prompt 模板
  const systemPrompt = fillTemplate(action.systemPrompt, record);
  const userPrompt = fillTemplate(action.userPrompt, record);

  const client = new OpenAI({
    apiKey: provider.api_key,
    baseURL: provider.base_url,
  });

  try {
    const completion = await client.chat.completions.create({
      model: pickModel(provider),
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      temperature: action.temperature ?? 0.7,
      max_tokens: action.maxTokens ?? 800,
    });
    return completion.choices[0]?.message?.content?.trim() ?? '';
  } catch (err: any) {
    console.error('[AAA-AIAction] 调用 LLM 失败:', err);
    throw new Error(`AI Action 执行失败: ${err.message ?? err}`);
  }
}
