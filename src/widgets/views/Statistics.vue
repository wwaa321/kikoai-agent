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
 * 扁平化为 { config, groupLabel?, value, label, icon, fieldLabel } 数组
 */
const cards = computed(() => {
  const result: {
    config: StatisticsConfig;
    groupLabel?: string;
    value: number;
    label: string;
    icon: string;
    fieldLabel: string;
  }[] = [];

  for (const config of props.statistics) {
    const field = props.fields.find(f => f.id === config.fieldId);
    const baseLabel = config.label ?? `${config.aggregator}(${field?.label ?? config.fieldId})`;
    const icon = AGGREGATOR_ICON[config.aggregator] ?? '?';
    const fieldLabel = field?.label ?? config.fieldId;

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
          fieldLabel,
        });
      }
    } else {
      // 全局聚合
      result.push({
        config,
        value: aggregate(props.rows, config),
        label: baseLabel,
        icon,
        fieldLabel,
      });
    }
  }

  return result;
});
</script>

<template>
  <div class="widget-statistics">
    <div v-if="statistics.length === 0" class="stats-empty">
      未配置统计项
    </div>
    <div v-else class="stats-grid">
      <div
        v-for="(card, idx) in cards"
        :key="card.label + '-' + idx"
        class="stat-card"
        :class="{ 'stat-card-grouped': card.groupLabel }"
      >
        <div class="stat-icon">{{ card.icon }}</div>
        <div class="stat-body">
          <div class="stat-value">{{ formatValue(card.value) }}</div>
          <div class="stat-label" :title="card.label">{{ card.label }}</div>
          <div v-if="card.groupLabel" class="stat-group">{{ card.groupLabel }}</div>
          <div class="stat-field">{{ card.fieldLabel }}</div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.widget-statistics {
  width: 100%;
}

.stats-empty {
  padding: 48px;
  text-align: center;
  color: var(--muted);
  font-size: var(--fs-md);
}

.stats-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
  gap: 12px;
}

.stat-card {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 16px;
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  transition: border-color 0.15s, transform 0.15s;
}

.stat-card:hover {
  border-color: var(--accent);
  transform: translateY(-1px);
}

/* 分组卡片左侧加彩色边条区分 */
.stat-card-grouped {
  border-left: 3px solid var(--accent);
}

.stat-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  background: var(--accent);
  color: var(--bg);
  border-radius: var(--radius-md);
  font-size: var(--fs-xl);
  font-weight: 700;
  flex-shrink: 0;
}

.stat-body {
  flex: 1;
  min-width: 0;
}

.stat-value {
  font-size: var(--fs-2xl);
  font-weight: 700;
  color: var(--text);
  line-height: 1.2;
  font-variant-numeric: tabular-nums;
}

.stat-label {
  margin-top: 2px;
  font-size: var(--fs-sm);
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.stat-group {
  font-size: var(--fs-sm);
  color: var(--accent);
  margin-top: 2px;
  font-weight: 500;
}

.stat-field {
  font-size: var(--fs-xs);
  color: var(--muted);
  opacity: 0.7;
  text-transform: uppercase;
  letter-spacing: 0.5px;
}
</style>
