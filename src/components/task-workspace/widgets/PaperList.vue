<script setup lang="ts">
/**
 * PaperList Widget — 学术论文卡片列表
 *
 * Task Workspace 展示型 Widget，以卡片列表形式展示学术论文。
 * 数据契约与 paper_search 工具返回结构一致（字段名 camelCase），
 * Agent 可将工具检索结果直接填入，也可手动整理文献列表。
 *
 * 布局（每篇论文）：
 * 1. 标题（有 url 时渲染为外链，Electron 中由外壳拦截打开系统浏览器）
 * 2. 作者行（前 3 位 + "等"，超长截断）
 * 3. 元信息行（年份 / 来源 / 引用数，胶囊徽标）
 * 4. 摘要（纯文本，防御性截断 200 字——即使 Agent 忽略提示也能兜底）
 * 5. DOI 行（存在时显示）
 *
 * 设计要点：
 * - 所有字段除 title 外均可选，缺失时自动跳过对应区块
 * - 摘要在组件内二次截断，防止 Agent 超量填写导致帧数据膨胀
 */
defineOptions({ name: 'PaperList' });

/** 单篇论文条目（与 paper_search 工具返回的 PaperResult 对齐） */
interface Paper {
  title: string;
  authors?: string[];
  abstract?: string;
  year?: string;
  doi?: string;
  url?: string;
  source?: string;
  citationCount?: number;
}

const props = withDefaults(defineProps<{
  /** 论文列表 */
  papers: Paper[];
}>(), {
  papers: () => [],
});

/** 摘要截断长度（与系统提示的数据量约束对齐） */
const ABSTRACT_MAX = 200;

/** 防御性截断摘要：超出 200 字追加省略号 */
function truncateAbstract(text: string): string {
  if (!text) return '';
  return text.length > ABSTRACT_MAX ? text.slice(0, ABSTRACT_MAX) + '...' : text;
}

/** 作者显示：前 3 位 + "等" */
function formatAuthors(authors?: string[]): string {
  if (!authors || authors.length === 0) return '';
  const visible = authors.slice(0, 3).join(', ');
  return authors.length > 3 ? `${visible} 等` : visible;
}
</script>

<template>
  <div class="tw-paper-list">
    <div v-for="(paper, idx) in props.papers" :key="idx" class="pl-paper">
      <!-- 标题：有 url 时渲染为外链 -->
      <a
        v-if="paper.url"
        class="pl-title pl-title-link"
        :href="paper.url"
        target="_blank"
        rel="noopener noreferrer"
      >{{ paper.title }}</a>
      <div v-else class="pl-title">{{ paper.title }}</div>

      <!-- 作者行 -->
      <div v-if="formatAuthors(paper.authors)" class="pl-authors">
        {{ formatAuthors(paper.authors) }}
      </div>

      <!-- 元信息行：年份 / 来源 / 引用数 -->
      <div
        v-if="paper.year || paper.source || paper.citationCount !== undefined"
        class="pl-meta"
      >
        <span v-if="paper.year" class="pl-chip">{{ paper.year }}</span>
        <span v-if="paper.source" class="pl-chip">{{ paper.source }}</span>
        <span v-if="paper.citationCount !== undefined" class="pl-chip">
          被引 {{ paper.citationCount }}
        </span>
      </div>

      <!-- 摘要（防御性截断） -->
      <p v-if="paper.abstract" class="pl-abstract">{{ truncateAbstract(paper.abstract) }}</p>

      <!-- DOI 行 -->
      <div v-if="paper.doi" class="pl-doi">DOI: {{ paper.doi }}</div>
    </div>
  </div>
</template>

<style scoped>
.tw-paper-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.pl-paper {
  background: var(--card-bg);
  border: 1px solid var(--card-border);
  border-radius: var(--radius-lg);
  padding: 14px 16px;
}

.pl-title {
  font-size: var(--fs-md);
  font-weight: 600;
  color: var(--text);
  line-height: 1.4;
  word-break: break-word;
}

.pl-title-link {
  color: var(--text);
  text-decoration: none;
  border-bottom: 1px dashed var(--muted);
}

.pl-title-link:hover {
  color: var(--accent-hover);
  border-bottom-color: var(--accent-hover);
}

.pl-authors {
  margin-top: 6px;
  font-size: var(--fs-base);
  color: var(--secondary);
  line-height: 1.4;
  word-break: break-word;
}

.pl-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
}

.pl-chip {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  font-size: var(--fs-xs);
  color: var(--muted);
  background: var(--chip-bg);
  border: 1px solid var(--chip-border);
  border-radius: var(--radius-full);
  white-space: nowrap;
}

.pl-abstract {
  margin-top: 10px;
  font-size: var(--fs-base);
  color: var(--secondary);
  line-height: 1.6;
  word-break: break-word;
}

.pl-doi {
  margin-top: 8px;
  font-size: var(--fs-sm);
  color: var(--muted);
  word-break: break-all;
}
</style>
