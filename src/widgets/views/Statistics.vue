<script setup lang="ts">
/**
 * Statistics Widget — 统计卡片
 *
 * 视图级 Widget，以卡片网格形式展示多个聚合指标。
 * 每张卡片显示一个统计项的聚合值与标签。
 *
 * 支持分组聚合（StatisticsConfig.groupBy）：
 * - 无 groupBy：全局聚合，输出单值卡片（如"总人数: 100"）
 * - 有 groupBy：按字段值分组后分别聚合，输出分组卡片（如"男: 60 / 女: 40"）
 */
import { computed } from 'vue';
import type { FieldDef, StatisticsConfig } from '../../aaa-runtime/types';

const props = defineProps<{
  /** 数据行 */
  rows: Record<string, any>[];
  /** 字段定义列表 */
  fields: FieldDef[];
  /** 统计配置 */
  statistics: StatisticsConfig[];
}>();

/** 聚合器图标映射 */
const AGGREGATOR_ICON: Record<string, string> = {
  count: '#',
  sum: 'Σ',
  avg: 'μ',
  min: '↓',
  max: '↑',
};

/** 聚合计算 */
function aggregate(rows: Record<string, any>[], config: StatisticsConfig): number {
  const values = rows
    .map(r => Number(r[config.fieldId]))
    .filter(v => !isNaN(v));

  switch (config.aggregator) {
    // count: 统计该字段非空值数量（SQL COUNT(field) 语义），而非 COUNT(*)
    case 'count':
      return rows.filter(r => r[config.fieldId] !== null && r[config.fieldId] !== undefined && r[config.fieldId] !== '').length;
    case 'sum':
      return values.reduce((a, b) => a + b, 0);
    case 'avg':
      return values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
    case 'min':
      return values.length ? Math.min(...values) : 0;
    case 'max':
      return values.length ? Math.max(...values) : 0;
    default:
      return 0;
  }
}

/** 格式化数值显示 */
function formatValue(value: number): string {
  if (Number.isInteger(value)) return value.toString();
  return value.toFixed(2);
}

/**
 * 统计卡片数据（支持分组）
 *
 * 每个统计项（StatisticsConfig）可独立配置 groupBy：
 * - 无 groupBy → 输出 1 张全局聚合卡片
 * - 有 groupBy → 按该字段值分组，每组输出 1 张卡片
 *
 * 扁平化为 { config, groupLabel?, value, label, icon } 数组；
 * label 已包含「分组值 · 聚合名」，模板不再额外渲染分组/字段两行
 */
const cards = computed(() => {
  const result: {
    config: StatisticsConfig;
    groupLabel?: string;
    value: number;
    label: string;
    icon: string;
  }[] = [];

  for (const config of props.statistics) {
    const field = props.fields.find(f => f.id === config.fieldId);
    const baseLabel = config.label ?? `${config.aggregator}(${field?.label ?? config.fieldId})`;
    const icon = AGGREGATOR_ICON[config.aggregator] ?? '?';

    if (config.groupBy) {
      // 分组聚合：按 groupBy 字段值分桶，每桶独立聚合
      const groupField = props.fields.find(f => f.id === config.groupBy);
      const groups = new Map<string, Record<string, any>[]>();
      for (const row of props.rows) {
        const key = String(row[config.groupBy!] ?? '未分组');
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key)!.push(row);
      }
      for (const [groupValue, groupRows] of groups.entries()) {
        result.push({
          config,
          groupLabel: groupField ? `${groupField.label}: ${groupValue}` : groupValue,
          value: aggregate(groupRows, config),
          label: `${groupValue} · ${baseLabel}`,
          icon,
        });
      }
    } else {
      // 全局聚合
      result.push({
        config,
        value: aggregate(props.rows, config),
        label: baseLabel,
        icon,
      });
    }
  }

  return result;
});
</script>

<template>
  <div class="widget-statistics">
    <div v-if="statistics.length === 0" class="empty-state">
      <div class="face">·︿·</div>
      <div class="title">未配置统计项</div>
      <div class="hint">在视图配置中添加统计项后，这里会展示聚合指标</div>
    </div>
    <div v-else class="stats-grid">
      <div
        v-for="(card, idx) in cards"
        :key="card.label + '-' + idx"
        class="stat-card card"
      >
        <!-- 聚合器符号放在全局点阵图标牌内：不再每卡一块实心强调色 -->
        <span class="icon-plate stat-icon" aria-hidden="true">
          <span class="stat-glyph">{{ card.icon }}</span>
        </span>
        <div class="stat-body">
          <div class="stat-value">{{ formatValue(card.value) }}</div>
          <!-- 标签本身已含分组值与字段名，不再重复渲染 group/field 两行 -->
          <div class="stat-label" :title="card.label">{{ card.label }}</div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.widget-statistics {
  width: 100%;
}

.stats-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
  gap: 16px;
}

/* 卡片底座由全局 .card 提供，本地仅留内距与横向排布 */
.stat-card {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 14px 16px;
}

/* 聚合器铭牌：沿用全局点阵材质，尺寸收紧到 36px 以适配指标卡高度 */
.stat-icon {
  width: 36px;
  height: 36px;
}

.stat-glyph {
  font-family: var(--mono);
  font-size: var(--fs-lg);
  font-weight: 500;
  color: var(--text-2);
}

.stat-body {
  flex: 1;
  min-width: 0;
}

/* 指标数字：等宽字体 + 表格数字，多卡横向对齐 */
.stat-value {
  font-family: var(--mono);
  font-size: var(--fs-2xl);
  font-weight: 500;
  letter-spacing: -0.01em;
  color: var(--text);
  line-height: 1.2;
  font-variant-numeric: tabular-nums;
}

.stat-label {
  margin-top: 2px;
  font-size: var(--fs-sm);
  color: var(--text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
