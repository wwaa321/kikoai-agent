/**
 * FTS5 工具函数 - 中文分词与搜索查询构建
 *
 * 供 knowledge-base.ts 和 agent-tools.ts 共同引用，
 * 避免分词逻辑和停用词表在多处重复定义。
 */

import { cut } from 'jieba-wasm';

/** 中文停用词集合，分词和搜索时过滤以提高信噪比 */
const STOP_WORDS = new Set([
  '的', '了', '在', '是', '我', '有', '和', '就', '不', '人',
  '都', '一', '一个', '上', '也', '很', '到', '说', '要', '去',
  '你', '会', '着', '没有', '看', '好', '自己', '这'
]);

/**
 * 对文本进行中文分词，返回用空格连接的分词结果
 * 用于 FTS5 索引写入和搜索查询的预处理
 * 使用 jieba-wasm（WASM 实现，无 native binding 依赖，打包无烦恼）
 * 例如："笔记智能摘要 (Note Summarizer)" → "笔记 智能 摘要 ( Note Summarizer )"
 */
export function tokenizeChinese(text: string): string {
  if (!text || text.trim().length === 0) return '';
  // cut 默认精确模式，HMM=true，能正确保留英文单词完整性
  const words = cut(text, true);
  return words.filter(w => w.trim().length > 0).join(' ');
}

/**
 * 将搜索查询分词后构建 FTS5 MATCH 表达式
 * 使用 OR 连接各分词，扩大搜索召回率
 * 例如："笔记智能摘要插件有哪些功能" → "笔记 OR 智能 OR 摘要 OR 插件 OR 哪些 OR 功能"
 */
export function buildFTSQuery(query: string): string {
  if (!query || query.trim().length === 0) return '';
  const words = cut(query, true);
  const tokens = words
    .filter(w => w.trim().length > 0 && !STOP_WORDS.has(w))
    .map(w => w.replace(/"/g, ''));
  if (tokens.length === 0) return '';
  if (tokens.length === 1) return `"${tokens[0]}"`;
  return tokens.map(t => `"${t}"`).join(' OR ');
}
