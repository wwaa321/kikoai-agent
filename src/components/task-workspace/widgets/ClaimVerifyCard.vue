<script setup lang="ts">
/**
 * ClaimVerifyCard Widget — 结论审视卡片
 *
 * Task Workspace 展示型 Widget，展示 verify_claim 工具的审视结果。
 * 数据契约与工具参数 schema 对齐（camelCase 版）：
 * claim/verdict/confidence/assumptions/supportingEvidence/
 * counterexamples/reasoningIssues/verificationMethod。
 *
 * 布局：
 * 1. 头部（verdict 状态徽标 + confidence 置信度徽标）
 * 2. 结论陈述（引用块）
 * 3. 审视分区（仅渲染存在的分区）：
 *    - 依赖前提（assumptions 列表）
 *    - 支持证据（supportingEvidence 列表）
 *    - 可能反例（counterexamples 列表）
 *    - 推理问题（reasoningIssues：type 徽标 + description）
 *    - 建议验证方式（verificationMethod 行内徽标）
 *
 * 设计要点：
 * - verdict 三态语义色：confirmed 绿 / needs_revision 黄 / inconclusive 灰
 * - reasoningIssues.type 映射为中文短标签徽标
 * - verdict 为 needs_revision/inconclusive 时头部显示对应行动提示文案
 */
defineOptions({ name: 'ClaimVerifyCard' });

/** 审视结论 */
type Verdict = 'confirmed' | 'needs_revision' | 'inconclusive';

/** 推理问题条目 */
interface ReasoningIssue {
  type: string;
  description: string;
}

const props = withDefaults(defineProps<{
  /** 待验证结论 */
  claim: string;
  /** 审视结论：确认/需修改/无法确定 */
  verdict: Verdict;
  /** 置信度 */
  confidence?: 'high' | 'medium' | 'low';
  /** 依赖的隐含前提 */
  assumptions?: string[];
  /** 支持证据引用 */
  supportingEvidence?: string[];
  /** 可能反例 */
  counterexamples?: string[];
  /** 推理问题列表 */
  reasoningIssues?: ReasoningIssue[];
  /** 建议验证方式 */
  verificationMethod?: string[];
}>(), {
  confidence: undefined,
  assumptions: () => [],
  supportingEvidence: () => [],
  counterexamples: () => [],
  reasoningIssues: () => [],
  verificationMethod: () => [],
});

/** verdict 中文标签 */
const VERDICT_LABELS: Record<Verdict, string> = {
  confirmed: '审视通过',
  needs_revision: '结论需修改',
  inconclusive: '证据不足',
};

/** verdict 行动提示（头部副文案） */
const VERDICT_HINTS: Record<Verdict, string> = {
  confirmed: '审视通过，可采信该结论',
  needs_revision: '建议按验证方式补证后修正结论',
  inconclusive: '建议进一步验证，暂缓采信',
};

/** 置信度中文标签 */
const CONFIDENCE_LABELS: Record<string, string> = {
  high: '高置信',
  medium: '中置信',
  low: '低置信',
};

/** 推理问题类型中文标签 */
const ISSUE_TYPE_LABELS: Record<string, string> = {
  overextension: '过度外推',
  correlation_not_causation: '相关非因果',
  missing_premise: '缺少前提',
  other: '其他问题',
};

/** 验证方式中文标签 */
const METHOD_LABELS: Record<string, string> = {
  search: '检索',
  calculation: '计算',
  code_execution: '代码执行',
  logic_check: '逻辑检查',
};
</script>

<template>
  <div class="tw-claim-verify" :class="`cv-verdict-${props.verdict}`">
    <!-- 头部：verdict 状态 + 置信度 -->
    <div class="cv-header">
      <span class="cv-verdict-badge" :class="`cv-badge-${props.verdict}`">
        {{ VERDICT_LABELS[props.verdict] || props.verdict }}
      </span>
      <span v-if="props.confidence" class="cv-confidence">
        {{ CONFIDENCE_LABELS[props.confidence] || props.confidence }}
      </span>
      <span class="cv-hint">{{ VERDICT_HINTS[props.verdict] || '' }}</span>
    </div>

    <!-- 结论陈述 -->
    <blockquote class="cv-claim">{{ props.claim }}</blockquote>

    <!-- 依赖前提 -->
    <div v-if="props.assumptions.length > 0" class="cv-section">
      <div class="cv-section-title">依赖前提</div>
      <ul class="cv-list">
        <li v-for="(a, i) in props.assumptions" :key="i">{{ a }}</li>
      </ul>
    </div>

    <!-- 支持证据 -->
    <div v-if="props.supportingEvidence.length > 0" class="cv-section">
      <div class="cv-section-title">支持证据</div>
      <ul class="cv-list">
        <li v-for="(e, i) in props.supportingEvidence" :key="i">{{ e }}</li>
      </ul>
    </div>

    <!-- 可能反例 -->
    <div v-if="props.counterexamples.length > 0" class="cv-section">
      <div class="cv-section-title cv-section-warn">可能反例</div>
      <ul class="cv-list">
        <li v-for="(c, i) in props.counterexamples" :key="i">{{ c }}</li>
      </ul>
    </div>

    <!-- 推理问题 -->
    <div v-if="props.reasoningIssues.length > 0" class="cv-section">
      <div class="cv-section-title cv-section-warn">推理问题</div>
      <div v-for="(issue, i) in props.reasoningIssues" :key="i" class="cv-issue">
        <span class="cv-issue-type">
          {{ ISSUE_TYPE_LABELS[issue.type] || issue.type }}
        </span>
        <span class="cv-issue-desc">{{ issue.description }}</span>
      </div>
    </div>

    <!-- 建议验证方式 -->
    <div v-if="props.verificationMethod.length > 0" class="cv-section">
      <div class="cv-section-title">建议验证方式</div>
      <div class="cv-methods">
        <span
          v-for="(m, i) in props.verificationMethod"
          :key="i"
          class="cv-method-chip"
        >{{ METHOD_LABELS[m] || m }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.tw-claim-verify {
  background: var(--card-bg);
  border: 1px solid var(--card-border);
  border-radius: var(--radius-lg);
  padding: 16px;
  overflow: hidden;
}

/* 头部 */
.cv-header {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.cv-verdict-badge {
  display: inline-flex;
  align-items: center;
  padding: 3px 12px;
  font-size: var(--fs-sm);
  font-weight: 600;
  border-radius: var(--radius-full);
  border: 1px solid transparent;
}

/* verdict 三态语义色 */
.cv-badge-confirmed {
  color: var(--success);
  background: var(--success-bg);
  border-color: var(--success-border);
}

.cv-badge-needs_revision {
  color: var(--warning);
  background: rgba(232, 196, 104, 0.12);
  border-color: rgba(232, 196, 104, 0.3);
}

.cv-badge-inconclusive {
  color: var(--muted);
  background: var(--chip-bg);
  border-color: var(--chip-border);
}

.cv-confidence {
  font-size: var(--fs-sm);
  color: var(--secondary);
  padding: 2px 8px;
  background: var(--chip-bg);
  border: 1px solid var(--chip-border);
  border-radius: var(--radius-full);
}

.cv-hint {
  font-size: var(--fs-sm);
  color: var(--muted);
  margin-left: auto;
}

/* 结论引用块 */
.cv-claim {
  margin: 12px 0 0;
  padding: 10px 14px;
  font-size: var(--fs-md);
  font-weight: 500;
  color: var(--text);
  line-height: 1.5;
  background: var(--chip-bg);
  border-left: 3px solid var(--accent);
  border-radius: 0 var(--radius-md) var(--radius-md) 0;
  word-break: break-word;
}

/* 审视分区 */
.cv-section {
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid var(--line);
}

.cv-section-title {
  font-size: var(--fs-sm);
  font-weight: 600;
  color: var(--secondary);
  margin-bottom: 8px;
  letter-spacing: 0.5px;
}

.cv-section-warn {
  color: var(--warning);
}

.cv-list {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.cv-list li {
  font-size: var(--fs-base);
  color: var(--text);
  line-height: 1.5;
  word-break: break-word;
}

/* 推理问题条目 */
.cv-issue {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 6px 0;
}

.cv-issue-type {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  font-size: var(--fs-xs);
  color: var(--warning);
  background: rgba(232, 196, 104, 0.12);
  border: 1px solid rgba(232, 196, 104, 0.3);
  border-radius: var(--radius-full);
  white-space: nowrap;
}

.cv-issue-desc {
  font-size: var(--fs-base);
  color: var(--text);
  line-height: 1.5;
  word-break: break-word;
}

/* 验证方式徽标行 */
.cv-methods {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.cv-method-chip {
  display: inline-flex;
  align-items: center;
  padding: 2px 10px;
  font-size: var(--fs-xs);
  color: var(--muted);
  background: var(--chip-bg);
  border: 1px solid var(--chip-border);
  border-radius: var(--radius-full);
  white-space: nowrap;
}
</style>
