<script setup lang="ts">
/**
 * EvidenceBoard Widget — 证据面板
 *
 * Task Workspace 展示型 Widget，以证据卡列表形式展示结构化证据。
 * 数据契约与 extract_evidence 工具的参数 schema 对齐（camelCase 版）：
 * source/claim/quote/pageOrSection/stance/relevance/reliability。
 *
 * 布局：
 * 1. 统计头（支持 X · 反对 Y · 中立 Z，快速感知证据平衡性）
 * 2. 证据卡列表，每条：
 *    - 左侧立场色条（4px，语义色：支持绿 / 反对红 / 中立灰）
 *    - claim 论点（主文本）
 *    - quote 原文引用（引用块样式）
 *    - 元信息行（立场 / 相关度 / 可靠性徽标 + 来源 + 页码）
 *
 * 设计要点：
 * - stance 三色为功能性语义色（数据可视化），非装饰色
 * - relevance / reliability 仅在存在时显示对应档位徽标
 * - quote 防御性截断 120 字，防止帧数据膨胀
 */
import { computed } from 'vue';

defineOptions({ name: 'EvidenceBoard' });

/** 证据立场 */
type Stance = 'supports' | 'contradicts' | 'neutral';

/** 单条证据 */
interface EvidenceItem {
  source: string;
  claim: string;
  quote?: string;
  pageOrSection?: string;
  stance: Stance;
  relevance?: 'high' | 'medium' | 'low';
  reliability?: 'high' | 'medium' | 'low';
}

const props = withDefaults(defineProps<{
  /** 证据列表 */
  items: EvidenceItem[];
}>(), {
  items: () => [],
});

/** quote 截断长度（略宽于系统提示的 100 字约束，留余量） */
const QUOTE_MAX = 120;

/** 防御性截断引用原文 */
function truncateQuote(text: string): string {
  if (!text) return '';
  return text.length > QUOTE_MAX ? text.slice(0, QUOTE_MAX) + '...' : text;
}

/** 立场中文标签 */
const STANCE_LABELS: Record<Stance, string> = {
  supports: '支持',
  contradicts: '反对',
  neutral: '中立',
};

/** 立场统计（支持/反对/中立计数） */
const stanceStats = computed(() => {
  const counts = { supports: 0, contradicts: 0, neutral: 0 };
  for (const item of props.items) {
    if (item.stance in counts) {
      counts[item.stance as keyof typeof counts]++;
    }
  }
  return counts;
});

/** 档位中文标签（相关度/可靠性共用） */
const LEVEL_LABELS: Record<string, string> = {
  high: '高',
  medium: '中',
  low: '低',
};
</script>

<template>
  <div class="tw-evidence-board">
    <!-- 统计头：立场分布 -->
    <div class="eb-stats">
      <span class="eb-stat eb-stat-supports">支持 {{ stanceStats.supports }}</span>
      <span class="eb-stat eb-stat-contradicts">反对 {{ stanceStats.contradicts }}</span>
      <span class="eb-stat eb-stat-neutral">中立 {{ stanceStats.neutral }}</span>
    </div>

    <!-- 证据卡列表 -->
    <div
      v-for="(item, idx) in props.items"
      :key="idx"
      class="eb-item"
      :class="`eb-item-${item.stance}`"
    >
      <!-- 论点 -->
      <div class="eb-claim">{{ item.claim }}</div>

      <!-- 原文引用 -->
      <blockquote v-if="item.quote" class="eb-quote">
        {{ truncateQuote(item.quote) }}
      </blockquote>

      <!-- 元信息行 -->
      <div class="eb-meta">
        <span class="eb-badge" :class="`eb-badge-${item.stance}`">
          {{ STANCE_LABELS[item.stance] || item.stance }}
        </span>
        <span v-if="item.relevance" class="eb-badge eb-badge-plain">
          相关度 {{ LEVEL_LABELS[item.relevance] || item.relevance }}
        </span>
        <span v-if="item.reliability" class="eb-badge eb-badge-plain">
          可靠性 {{ LEVEL_LABELS[item.reliability] || item.reliability }}
        </span>
      </div>

      <!-- 来源行 -->
      <div class="eb-source">
        来源：{{ item.source }}
        <span v-if="item.pageOrSection" class="eb-page">（{{ item.pageOrSection }}）</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.tw-evidence-board {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

/* 统计头 */
.eb-stats {
  display: flex;
  gap: 8px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--border);
}

.eb-stat {
  font-size: var(--fs-sm);
  padding: 2px 10px;
  border-radius: var(--radius-full);
  border: 1px solid transparent;
}

.eb-stat-supports {
  color: var(--success);
  background: var(--success-bg);
  border-color: var(--success-border);
}

.eb-stat-contradicts {
  color: var(--error);
  background: var(--error-bg);
  border-color: var(--error-border);
}

.eb-stat-neutral {
  color: var(--text-2);
  background: var(--chip-bg);
  border-color: var(--chip-border);
}

/* 证据卡 */
.eb-item {
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  padding: 12px 16px 12px 20px;
  position: relative;
  overflow: hidden;
}

/* 左侧立场色条 */
.eb-item::before {
  content: '';
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 4px;
}

.eb-item-supports::before {
  background: var(--success);
}

.eb-item-contradicts::before {
  background: var(--error);
}

.eb-item-neutral::before {
  background: var(--text-2);
}

.eb-claim {
  font-size: var(--fs-base);
  font-weight: 600;
  color: var(--text);
  line-height: 1.5;
  word-break: break-word;
}

.eb-quote {
  margin: 8px 0 0;
  padding: 6px 12px;
  font-size: var(--fs-base);
  color: var(--secondary);
  line-height: 1.6;
  border-left: 2px solid var(--border);
  word-break: break-word;
}

.eb-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 10px;
}

.eb-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  font-size: var(--fs-xs);
  border-radius: var(--radius-full);
  border: 1px solid transparent;
  white-space: nowrap;
}

.eb-badge-supports {
  color: var(--success);
  background: var(--success-bg);
  border-color: var(--success-border);
}

.eb-badge-contradicts {
  color: var(--error);
  background: var(--error-bg);
  border-color: var(--error-border);
}

.eb-badge-neutral {
  color: var(--text-2);
  background: var(--chip-bg);
  border-color: var(--chip-border);
}

.eb-badge-plain {
  color: var(--text-2);
  background: var(--chip-bg);
  border-color: var(--chip-border);
}

.eb-source {
  margin-top: 8px;
  font-size: var(--fs-sm);
  color: var(--text-2);
  word-break: break-word;
}

.eb-page {
  color: var(--text-2);
}
</style>
