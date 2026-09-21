/**
 * Agent 增强工具 - 主进程执行器
 *
 * 为 Agent 模式提供引用标注、任务规划、学术论文检索等增强能力。
 * LLM 通过 description 自行判断是否调用。
 *
 * 工具清单：
 *   1. cite_source      — 格式化引用列表（最终回答的轻量来源标注）
 *   2. make_plan        — 格式化任务计划
 *   3. paper_search     — 通过学术 API 检索论文（arXiv / CrossRef）
 *   4. extract_evidence — 抽取结构化证据（研究过程中的详细证据记录）
 *   5. verify_claim     — 结论前自我审视清单（过度外推/反例/因果混淆检查）
 *
 * 设计原则：
 *   - 无侧边栏入口、无前端界面（sidebar: null）
 *   - 不注入 prompt 引导，由 Agent 自主决定调用时机
 *   - cite_source / make_plan 为纯格式化工具，不依赖外部服务
 *   - paper_search 通过公开学术 API 获取客观论文数据，不依赖浏览器窗口
 */

import type { AgentTool } from '../agent-tools';

// ========== 通用辅助函数 ==========

/** 带超时的 fetch 请求 */
async function fetchWithTimeout(url: string, options: RequestInit = {}, timeoutMs = 10000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    return response;
  } finally {
    clearTimeout(timer);
  }
}

// ========== 工具 1：cite_source（引用标注）==========

const citeSourceTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'cite_source',
      description:
        '为当前回答标注信息来源。在学术研究场景中，最终回答前应调用此工具标注引用，确保答案可溯源。',
      parameters: {
        type: 'object',
        properties: {
          sources: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                claim: { type: 'string', description: '对应的观点' },
                source: { type: 'string', description: '来源（URL/文档名/知识库条目）' },
              },
            },
            description: '引用列表',
          },
        },
        required: ['sources'],
      },
    },
  },
  execute: async (args) => {
    try {
      const { sources } = args;

      if (!Array.isArray(sources) || sources.length === 0) {
        return '[引用标注失败] 引用列表为空';
      }

      // 格式化为标准引用列表，供 LLM 在最终回答中引用
      const formatted = sources
        .map((s: any, i: number) => {
          const claim = s.claim || '（未提供观点）';
          const source = s.source || '（未提供来源）';
          return `[${i + 1}] 观点: ${claim}\n    来源: ${source}`;
        })
        .join('\n');

      return `[引用来源已记录]\n${formatted}\n\n请在最终回答中标注上述引用编号。`;
    } catch (err: any) {
      console.error('[Agent-Enhancement] cite_source error:', err);
      return `[引用标注失败] ${err.message}`;
    }
  },
};

// ========== 工具 2：make_plan（显式任务计划）==========

const makePlanTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'make_plan',
      description:
        '为复杂任务制定结构化执行计划。在开始执行多步骤任务前调用，产出分步计划。计划会作为上下文保留，指导后续工具调用。适用于任务编排、工作流自动化等场景。',
      parameters: {
        type: 'object',
        properties: {
          task: { type: 'string', description: '任务描述' },
          steps: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                action: { type: 'string', description: '步骤动作描述' },
                tool: { type: 'string', description: '预计使用的工具（可选）' },
                depends_on: {
                  type: 'array',
                  items: { type: 'number' },
                  description: '依赖的前置步骤序号（从1开始）',
                },
              },
            },
            description: '执行步骤列表',
          },
        },
        required: ['task', 'steps'],
      },
    },
  },
  execute: async (args) => {
    try {
      const { task, steps } = args;

      if (!Array.isArray(steps) || steps.length === 0) {
        return '[计划制定失败] 步骤列表为空';
      }

      // 格式化计划为文本，返回给 LLM 作为执行参考
      const formattedSteps = steps
        .map((s: any, i: number) => {
          const action = s.action || '（未描述）';
          const tool = s.tool ? ` (工具: ${s.tool})` : '';
          const deps = Array.isArray(s.depends_on) && s.depends_on.length > 0
            ? ` (依赖: 步骤${s.depends_on.join(', ')})`
            : '';
          return `${i + 1}. ${action}${tool}${deps}`;
        })
        .join('\n');

      return `[任务计划已记录]\n任务: ${task}\n\n执行步骤:\n${formattedSteps}\n\n请按步骤执行，完成每步后对照计划检查进度。`;
    } catch (err: any) {
      console.error('[Agent-Enhancement] make_plan error:', err);
      return `[计划制定失败] ${err.message}`;
    }
  },
};

// ========== 工具 3：paper_search（学术论文检索）==========

/** 论文检索结果统一格式 */
interface PaperResult {
  title: string;
  authors: string[];
  abstract: string;
  citationCount?: number;
  year?: string;
  doi?: string;
  url: string;
  source: string;
}

/** 从 XML 文本中提取第一个匹配项的内容 */
function extractXmlTag(xml: string, tag: string): string {
  const regex = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i');
  const match = xml.match(regex);
  return match ? match[1].trim() : '';
}

/** 从 arXiv Atom XML 中解析论文列表 */
function parseArxivXml(xml: string): PaperResult[] {
  const results: PaperResult[] = [];
  // 按 <entry> 分割，提取每篇论文
  const entryRegex = /<entry>[\s\S]*?<\/entry>/gi;
  const entries = xml.match(entryRegex) || [];

  for (const entry of entries) {
    const title = extractXmlTag(entry, 'title').replace(/\n/g, ' ').trim();
    const summary = extractXmlTag(entry, 'summary').replace(/\n/g, ' ').trim();
    const published = extractXmlTag(entry, 'published').substring(0, 10);
    const id = extractXmlTag(entry, 'id');

    // 提取所有作者名
    const authorRegex = /<author>\s*<name>([^<]+)<\/name>\s*<\/author>/gi;
    const authors: string[] = [];
    let authorMatch;
    while ((authorMatch = authorRegex.exec(entry)) !== null) {
      authors.push(authorMatch[1].trim());
    }

    // 提取链接（优先 alternate link）
    const linkMatch = entry.match(/<link[^>]*rel="alternate"[^>]*href="([^"]+)"/i);
    const url = linkMatch ? linkMatch[1] : id;

    // 从 id 中提取 arXiv ID（如 http://arxiv.org/abs/1706.03762v1 → 1706.03762）
    const arxivIdMatch = id.match(/abs\/([^v\d]+v?\d*)/);
    const doi = arxivIdMatch ? `arXiv:${arxivIdMatch[1]}` : undefined;

    results.push({
      title,
      authors,
      abstract: summary,
      year: published,
      doi,
      url,
      source: 'arXiv',
    });
  }

  return results;
}

// ========== arXiv 限流/慢链路辅助 ==========

/** 上次 arXiv 请求发起时间戳（模块级状态，主进程内所有 Agent 共享） */
let lastArxivRequestAt = 0;

/** arXiv 官方要求的两次请求最小间隔（毫秒） */
const ARXIV_MIN_INTERVAL_MS = 3000;

/**
 * 429 限流重试次数上限（1 次）
 *
 * 约束说明：arXiv 跨境链路响应普遍 16s+（实测），单次超时已放宽到 25s，
 * 而工具执行总超时为 60s——25s(首试) + 3s(退避) + 25s(重试) ≈ 53s 已贴线，
 * 因此重试收敛为 1 次。重试主要针对共享出口 IP 导致的偶发 429。
 */
const ARXIV_MAX_RETRIES = 1;

/**
 * arXiv 单次请求超时（毫秒）
 *
 * 跨境访问 export.arxiv.org 实测响应普遍 16s+（连接快、服务端响应慢），
 * 通用 10s 超时会导致大量请求被误杀——这是 arXiv 源"时好时坏"的主因。
 */
const ARXIV_TIMEOUT_MS = 25000;

/** 等待指定毫秒 */
function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * arXiv 客户端节流：确保与上次请求间隔 ≥ 3 秒
 *
 * Agent 在一次研究中常连续调用 paper_search（多关键词 / 多轮迭代），
 * 数秒内的密集请求会触发 arXiv 的 429 限流，此函数保证请求间隔合规。
 * 注意：共享出口 IP 上其他用户的流量仍可能导致偶发 429（非本客户端可控），
 * 由 429 重试机制兜底。
 */
async function throttleArxiv(): Promise<void> {
  const elapsed = Date.now() - lastArxivRequestAt;
  const waitMs = ARXIV_MIN_INTERVAL_MS - elapsed;
  if (waitMs > 0) {
    await sleep(waitMs);
  }
}

/** 调用 arXiv API 检索论文（HTTPS 直连 + 客户端节流 + 429 自动重试 + 长超时） */
async function searchArxiv(query: string, limit: number): Promise<PaperResult[]> {
  // HTTPS 直连：HTTP 端点会 301 重定向到 HTTPS，多绕一跳徒增延迟
  const url = `https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(query)}&max_results=${limit}`;

  // 最多 2 次尝试（首次 + 1 次重试）。
  // 失败模式有两种，均需覆盖：
  // 1. 偶发 429：共享出口 IP 上其他用户的流量也会被 arXiv 计入限流（2026 年起
  //    arXiv 因 LLM 训练流量启用了更严格的系统级限流），客户端节流无法完全避免；
  // 2. 慢链路超时：跨境响应普遍 16s+，已用 25s 长超时覆盖，超时重试价值低（再试还是慢），
  //    由超时错误的提示引导 Agent 切换 crossref 源。
  for (let attempt = 0; attempt <= ARXIV_MAX_RETRIES; attempt++) {
    try {
      // 节流：确保与上次请求间隔 ≥ 3 秒（官方要求）
      await throttleArxiv();
      // 发起前先占位更新时间戳，防止并发调用（对话窗口 + 任务空间）同时通过节流
      lastArxivRequestAt = Date.now();

      const response = await fetchWithTimeout(url, {}, ARXIV_TIMEOUT_MS);

      if (response.ok) {
        const xml = await response.text();
        return parseArxivXml(xml);
      }

      // 429 限流：等待后重试（优先遵循 Retry-After 响应头，未提供则退避 3s）
      if (response.status === 429 && attempt < ARXIV_MAX_RETRIES) {
        const retryAfterSec = parseInt(response.headers.get('retry-after') || '', 10);
        const backoffMs = Number.isFinite(retryAfterSec) && retryAfterSec > 0 && retryAfterSec <= 10
          ? retryAfterSec * 1000
          : ARXIV_MIN_INTERVAL_MS;
        console.warn(`[Agent-Enhancement] arXiv API 429 限流（第 ${attempt + 1} 次尝试），${backoffMs}ms 后重试`);
        await sleep(backoffMs);
        continue;
      }

      // 重试耗尽仍限流：抛出带指引的错误，引导 Agent 切换到更快的 crossref 源
      if (response.status === 429) {
        throw new Error('arXiv API 限流（429，已重试仍失败）。建议改用 crossref 检索源（响应更快更稳定），或稍后再试 arXiv');
      }

      // 其他错误（4xx/5xx）不重试，直接抛出
      throw new Error(`arXiv API 返回 ${response.status}`);
    } catch (err: any) {
      // 超时/网络错误：慢链路下重试大概率仍慢，不重试，直接引导切换源
      if (err.name === 'AbortError') {
        throw new Error(`arXiv API 请求超时（${ARXIV_TIMEOUT_MS / 1000}s，跨境链路响应慢）。建议改用 crossref 检索源（响应更快更稳定）`);
      }
      // 网络层错误（DNS/连接重置等）同样直接抛出
      if (err instanceof TypeError) {
        throw new Error(`arXiv API 网络错误：${err.message}。建议改用 crossref 检索源`);
      }
      throw err;
    }
  }

  // 理论上不可达：循环内最后一次尝试必然 return 或 throw
  throw new Error('arXiv API 请求失败');
}

/** 调用 CrossRef API 检索论文 */
async function searchCrossref(query: string, limit: number): Promise<PaperResult[]> {
  const url = `https://api.crossref.org/works?query=${encodeURIComponent(query)}&rows=${limit}&mailto=research@kikoai.app`;

  const response = await fetchWithTimeout(url);
  if (!response.ok) {
    throw new Error(`CrossRef API 返回 ${response.status}`);
  }

  const data = await response.json();
  const papers: PaperResult[] = (data.message?.items || []).map((p: any) => {
    const title = (p.title && p.title[0]) || '无标题';
    const authors = (p.author || []).map((a: any) =>
      `${a.given || ''} ${a.family || ''}`.trim()
    ).filter(Boolean);
    const abstract = p.abstract ? p.abstract.replace(/<[^>]+>/g, '').trim() : '无摘要';
    const year = p.published?.['date-parts']?.[0]?.[0]
      ? String(p.published['date-parts'][0][0])
      : undefined;
    const doi = p.DOI;
    const containerTitle = p['container-title']?.[0];

    return {
      title,
      authors,
      abstract,
      year,
      doi,
      url: doi ? `https://doi.org/${doi}` : '',
      source: containerTitle ? `CrossRef (${containerTitle})` : 'CrossRef',
    };
  });

  return papers;
}

/** 格式化论文列表为文本 */
function formatPaperResults(papers: PaperResult[], query: string, sources: string[]): string {
  if (papers.length === 0) {
    return `[论文检索结果]\n检索词: ${query}\n检索源: ${sources.join(', ')}\n\n未找到相关论文。`;
  }

  const formatted = papers
    .map((p, i) => {
      const authors = p.authors.length > 0
        ? p.authors.slice(0, 5).join(', ') + (p.authors.length > 5 ? ' 等' : '')
        : '未知';
      const abstract = p.abstract.length > 300
        ? p.abstract.substring(0, 300) + '...'
        : p.abstract;
      const citation = p.citationCount !== undefined ? `\n   引用数: ${p.citationCount}` : '';
      const year = p.year ? `\n   发表: ${p.year}` : '';
      const doi = p.doi ? `\n   DOI: ${p.doi}` : '';
      const url = p.url ? `\n   链接: ${p.url}` : '';

      return `${i + 1}. ${p.title}\n   作者: ${authors}\n   摘要: ${abstract}${citation}${year}${doi}${url}\n   来源: ${p.source}`;
    })
    .join('\n\n');

  return `[论文检索结果]\n检索词: ${query}\n检索源: ${sources.join(', ')}\n共 ${papers.length} 篇\n\n${formatted}`;
}

const paperSearchTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'paper_search',
      description:
        '检索学术论文。通过 arXiv、CrossRef 等学术 API 获取结构化论文信息（标题、作者、摘要、DOI）。适用于学术研究、文献综述等需要权威来源的场景。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '搜索关键词' },
          source: {
            type: 'string',
            enum: ['arxiv', 'crossref', 'all'],
            description: '检索源：arxiv（预印本）、crossref（DOI + 期刊）、all（全部检索）',
          },
          limit: { type: 'number', description: '返回数量（默认5，最大10）' },
        },
        required: ['query', 'source'],
      },
    },
  },
  execute: async (args) => {
    try {
      const { query, source } = args;
      const limit = Math.min(Math.max(args.limit || 5, 1), 10);

      // 根据 source 决定调用哪些 API
      const apiCalls: { name: string; fn: () => Promise<PaperResult[]> }[] = [];

      if (source === 'arxiv' || source === 'all') {
        apiCalls.push({
          name: 'arXiv',
          fn: () => searchArxiv(query, limit),
        });
      }
      if (source === 'crossref' || source === 'all') {
        apiCalls.push({
          name: 'CrossRef',
          fn: () => searchCrossref(query, limit),
        });
      }

      // 并行调用所有 API，单个失败不影响其他
      const results = await Promise.allSettled(apiCalls.map(a => a.fn()));

      // 收集成功的论文结果，记录失败的源
      const allPapers: PaperResult[] = [];
      const successSources: string[] = [];
      const failedSources: string[] = [];

      results.forEach((result, i) => {
        if (result.status === 'fulfilled') {
          allPapers.push(...result.value);
          successSources.push(apiCalls[i].name);
        } else {
          failedSources.push(apiCalls[i].name);
          console.error(`[Agent-Enhancement] ${apiCalls[i].name} search failed:`, result.reason);
        }
      });

      // 所有源都失败
      if (allPapers.length === 0) {
        const errorMsg = failedSources.length > 0
          ? `所有检索源均失败: ${failedSources.join(', ')}`
          : '未找到相关论文';
        return `[论文检索失败] ${errorMsg}`;
      }

      // 构建返回文本（附带失败源提示）
      const sourceList = successSources.concat(
        failedSources.map(s => `${s}(失败)`)
      );
      let output = formatPaperResults(allPapers, query, sourceList);

      if (failedSources.length > 0) {
        output += `\n\n注意: ${failedSources.join(', ')} 检索失败，结果可能不完整。`;
      }

      return output;
    } catch (err: any) {
      console.error('[Agent-Enhancement] paper_search error:', err);
      return `[论文检索失败] ${err.message}`;
    }
  },
};

// ========== 工具 4：extract_evidence（结构化证据抽取）==========

const extractEvidenceTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'extract_evidence',
      description:
        '从来源中抽取结构化证据。适用于研究过程中记录关键引用、立场和可靠性评级，为结论提供可追溯支持。与cite_source的区别：本工具用于研究过程中的详细证据记录，cite_source用于最终回答的轻量来源标注。',
      parameters: {
        type: 'object',
        properties: {
          evidence: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                source: { type: 'string', description: '证据来源（URL/文档名/论文标题）' },
                claim: { type: 'string', description: '该证据支持的论点' },
                quote: { type: 'string', description: '原文关键句（逐字摘录，不超过两句）' },
                page_or_section: { type: 'string', description: '页码或章节（可选，如适用）' },
                stance: {
                  type: 'string',
                  enum: ['supports', 'contradicts', 'neutral'],
                  description: '证据立场：支持/反对/中立',
                },
                relevance: {
                  type: 'string',
                  enum: ['high', 'medium', 'low'],
                  description: '与论点的相关度',
                },
                reliability: {
                  type: 'string',
                  enum: ['high', 'medium', 'low'],
                  description: '来源可靠性（同行评审>预印本>博客）',
                },
              },
              required: ['source', 'claim', 'quote', 'stance', 'relevance', 'reliability'],
            },
            description: '证据列表（一次可记录多条）',
          },
        },
        required: ['evidence'],
      },
    },
  },
  execute: async (args) => {
    try {
      const { evidence } = args;

      // 参数校验：必须为非空数组
      if (!Array.isArray(evidence) || evidence.length === 0) {
        return '[证据抽取失败] 证据列表为空';
      }

      // 格式化证据列表，供 LLM 在推理和结论中引用
      const formatted = evidence
        .map((e: any, i: number) => {
          const source = e.source || '（未提供来源）';
          const claim = e.claim || '（未提供论点）';
          const quote = e.quote || '（未提供引用）';
          const page = e.page_or_section ? `，页码/章节：${e.page_or_section}` : '';
          return `证据${i + 1}\n来源：${source}${page}\n论点：${claim}\n引用："${quote}"\n立场：${e.stance}，相关度：${e.relevance}，可靠性：${e.reliability}`;
        })
        .join('\n\n');

      // 统计立场分布，帮助 LLM 快速评估证据平衡性
      const stanceCounts = evidence.reduce((acc: any, e: any) => {
        if (e.stance) acc[e.stance] = (acc[e.stance] || 0) + 1;
        return acc;
      }, {});
      const stats = `支持：${stanceCounts.supports || 0}条，反对：${stanceCounts.contradicts || 0}条，中立：${stanceCounts.neutral || 0}条`;

      return `[证据已记录]\n共${evidence.length}条证据（${stats}）\n\n${formatted}\n\n请在推理和结论中引用上述证据。`;
    } catch (err: any) {
      console.error('[Agent-Enhancement] extract_evidence error:', err);
      return `[证据抽取失败] ${err.message}`;
    }
  },
};

// ========== 工具 5：verify_claim（结论前自我审视清单）==========

const verifyClaimTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'verify_claim',
      description:
        '在得出重要结论前进行结构化自我审视。检查结论是否过度外推、是否存在反例、是否混淆相关性与因果性、是否缺少关键前提。适用于分析推理类任务的最终结论验证，简单事实性回答无需调用。与extract_evidence配合：证据已记录时用其编号引用，本工具只做审视不复述证据。',
      parameters: {
        type: 'object',
        properties: {
          claim: { type: 'string', description: '待验证的结论' },
          assumptions: {
            type: 'array',
            items: { type: 'string' },
            description: '结论依赖的隐含前提（逐条列出，标注是否已验证）',
          },
          supporting_evidence: {
            type: 'array',
            items: { type: 'string' },
            description: '支持证据的引用（来源名或extract_evidence记录的证据编号），不要复述证据内容',
          },
          counterexamples: {
            type: 'array',
            items: { type: 'string' },
            description: '可能反例或矛盾证据；若无，简述为何不存在',
          },
          reasoning_issues: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                type: {
                  type: 'string',
                  enum: ['overextension', 'correlation_not_causation', 'missing_premise', 'other'],
                  description: '推理问题类型：过度外推/相关非因果/缺少前提/其他',
                },
                description: { type: 'string', description: '问题的具体说明' },
              },
              required: ['type', 'description'],
            },
            description: '识别到的推理问题列表；若审视通过则为空数组',
          },
          verification_method: {
            type: 'array',
            items: {
              type: 'string',
              enum: ['search', 'calculation', 'code_execution', 'logic_check'],
            },
            description: '建议的验证方式：检索/计算/代码执行/逻辑检查',
          },
          verdict: {
            type: 'string',
            enum: ['confirmed', 'needs_revision', 'inconclusive'],
            description: '审视结论：确认/需修改/无法确定',
          },
          confidence: {
            type: 'string',
            enum: ['high', 'medium', 'low'],
            description: '对结论的置信度',
          },
        },
        required: ['claim', 'assumptions', 'counterexamples', 'reasoning_issues', 'verdict', 'confidence'],
      },
    },
  },
  execute: async (args) => {
    try {
      const {
        claim,
        assumptions,
        supporting_evidence,
        counterexamples,
        reasoning_issues,
        verification_method,
        verdict,
        confidence,
      } = args;

      // 参数校验：claim 和 verdict 必填
      if (!claim || typeof claim !== 'string') {
        return '[结论审视失败] 未提供待验证结论';
      }
      if (!verdict || !['confirmed', 'needs_revision', 'inconclusive'].includes(verdict)) {
        return '[结论审视失败] verdict 必须为 confirmed / needs_revision / inconclusive';
      }

      // 格式化各审视维度
      const fmtList = (items: any[], label: string): string => {
        if (!Array.isArray(items) || items.length === 0) {
          return `${label}：无`;
        }
        return `${label}：\n` + items.map((x, i) => `  ${i + 1}. ${typeof x === 'string' ? x : JSON.stringify(x)}`).join('\n');
      };

      // 推理问题单独格式化（type + description）
      const fmtIssues = (issues: any[]): string => {
        if (!Array.isArray(issues) || issues.length === 0) return '推理问题：未发现';
        return '推理问题：\n' + issues
          .map((it: any, i: number) => `  ${i + 1}. [${it.type || 'other'}] ${it.description || '（未说明）'}`)
          .join('\n');
      };

      const methodStr = Array.isArray(verification_method) && verification_method.length > 0
        ? `建议验证方式：${verification_method.join(', ')}`
        : '';

      const sections = [
        `结论：${claim}`,
        fmtList(assumptions, '依赖前提'),
        fmtList(supporting_evidence, '支持证据'),
        fmtList(counterexamples, '可能反例'),
        fmtIssues(reasoning_issues),
        `置信度：${confidence || 'unknown'}`,
        methodStr,
      ].filter(Boolean).join('\n\n');

      // 按 verdict 分支给出行动指引
      if (verdict === 'confirmed') {
        return `[结论审视通过]\n\n${sections}\n\n审视通过，可以下结论。请在结论中说明置信度（${confidence || 'unknown'}）及关键前提。`;
      }

      if (verdict === 'needs_revision') {
        const methods = Array.isArray(verification_method) && verification_method.length > 0
          ? `建议按以下方式补充验证：${verification_method.join(', ')}（可自行调用 web_search / paper_search 等工具补证）`
          : '建议先补充检索或计算验证，再修改结论';
        return `[结论需修改]\n\n${sections}\n\n${methods}\n\n请完成验证后修正结论，再向用户呈现。`;
      }

      // inconclusive：无法确定
      const inconclusiveHint = Array.isArray(verification_method) && verification_method.length > 0
        ? `建议按以下方式进一步验证：${verification_method.join(', ')}`
        : '当前证据不足以确认或否证该结论';
      return `[结论无法确定]\n\n${sections}\n\n${inconclusiveHint}\n\n如仍无法确认，请如实告知用户证据不足，不要强行下结论。`;
    } catch (err: any) {
      console.error('[Agent-Enhancement] verify_claim error:', err);
      return `[结论审视失败] ${err.message}`;
    }
  },
};

// ========== 导出 ==========

export const agentEnhancementTools: AgentTool[] = [
  citeSourceTool,
  makePlanTool,
  paperSearchTool,
  extractEvidenceTool,
  verifyClaimTool,
];
