/**
 * Vault Edit Utils - 笔记精准编辑的纯函数工具集
 *
 * 供 edit_note 工具使用：字符串匹配定位、行号计算、相似度容错提示。
 * 全部为无副作用的纯函数（不依赖 fs/db），便于独立测试与复用。
 */

/** 相似度提示阈值：低于该值认为没有足够相似的片段，不给出定位建议 */
export const SIMILARITY_HINT_THRESHOLD = 0.6;

/** 匹配失败时返回的相似片段最大长度（字符），防止提示信息本身过长 */
export const SIMILAR_SNIPPET_MAX_CHARS = 2000;

/**
 * 计算两段文本的相似度（字符 bigram Dice 系数，0~1）
 *
 * 用于精确匹配失败时定位"AI 想修改但复述原文有细微偏差"的位置：
 * - 将文本切分为相邻字符对（bigram），统计两者重合程度
 * - 相比编辑距离（Levenshtein）O(n*m) 的两两比对开销更低，
 *   且对空格/标点/全半角等局部差异不敏感
 */
export function bigramSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;

  // 统计 a 中每个字符对的出现次数（Map 支持重复 bigram 的正确计数）
  const bigrams = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i++) {
    const bg = a.slice(i, i + 2);
    bigrams.set(bg, (bigrams.get(bg) || 0) + 1);
  }

  // 统计 b 的字符对能命中 a 的数量（命中后扣减计数，避免重复匹配）
  let hits = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const bg = b.slice(i, i + 2);
    const count = bigrams.get(bg) || 0;
    if (count > 0) {
      bigrams.set(bg, count - 1);
      hits++;
    }
  }

  return (2 * hits) / (a.length - 1 + b.length - 1);
}

/** 相似片段搜索结果 */
export interface SimilarFragment {
  /** 与 old_text 行数一致的窗口原文 */
  snippet: string;
  /** 窗口起始行号（1-based） */
  startLine: number;
  /** 窗口结束行号（1-based，含） */
  endLine: number;
  /** 与 old_text 的相似度（0~1） */
  similarity: number;
}

/**
 * 在 content 中按"行窗口滑动"搜索与 oldText 最相似的片段
 *
 * 窗口行数与 oldText 行数一致，逐一计算相似度后返回最高分窗口。
 * 用于 edit_note 精确匹配失败时的智能提示：把最可能的原文位置返回给 AI，
 * AI 可直接复制该片段作为 old_text 重试，减少来回 read_note 的轮次。
 */
export function findMostSimilarFragment(content: string, oldText: string): SimilarFragment | null {
  const contentLines = content.split('\n');
  const oldLines = oldText.split('\n');
  const windowSize = oldLines.length;
  // 空文本、窗口比全文还长、窗口为 0 行（oldText 为空串）时不搜索
  if (windowSize === 0 || contentLines.length === 0 || windowSize > contentLines.length) return null;

  let best: SimilarFragment | null = null;
  for (let i = 0; i + windowSize <= contentLines.length; i++) {
    const windowText = contentLines.slice(i, i + windowSize).join('\n');
    const similarity = bigramSimilarity(windowText, oldText);
    if (!best || similarity > best.similarity) {
      best = { snippet: windowText, startLine: i + 1, endLine: i + windowSize, similarity };
    }
  }
  return best;
}

/**
 * 计算子串所有出现位置的起始行号（1-based，最多报告 maxCount 处）
 *
 * 用于 old_text 匹配到多处时向 AI 报告各处位置，要求扩大上下文使匹配唯一。
 */
export function findMatchLineNumbers(content: string, needle: string, maxCount: number = 5): number[] {
  const lineNumbers: number[] = [];
  let idx = content.indexOf(needle);
  while (idx !== -1 && lineNumbers.length < maxCount) {
    // 行号 = 该位置之前的换行符数量 + 1
    lineNumbers.push(content.slice(0, idx).split('\n').length);
    idx = content.indexOf(needle, idx + 1);
  }
  return lineNumbers;
}

/**
 * 计算匹配片段的行号范围（1-based，含起止行）
 *
 * @param content     笔记全文
 * @param matchIndex  匹配起始位置（content.indexOf 的结果）
 * @param matchedText 匹配到的文本（old_text）
 */
export function getMatchLineRange(
  content: string,
  matchIndex: number,
  matchedText: string
): { startLine: number; endLine: number } {
  const startLine = content.slice(0, matchIndex).split('\n').length;
  const endLine = startLine + matchedText.split('\n').length - 1;
  return { startLine, endLine };
}
