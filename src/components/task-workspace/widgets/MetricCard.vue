<script setup lang="ts">
/**
 * MetricCard Widget — 指标卡片网格
 *
 * Task Workspace 展示型 Widget，以网格布局展示一组指标。
 * 每个指标渲染为一张卡片，包含 label / value / unit / icon / trend。
 *
 * trend 用箭头表示：
 * - up   ↑（绿色，取自 --success）
 * - down ↓（红色，取自 --error）
 * - flat →（灰色，取自 --muted）
 *
 * 布局：columns 控制列数，未指定时按指标数量自适应（最多 4 列），
 * 窄屏自动收缩为单列。
 */
import { computed } from 'vue';

defineOptions({ name: 'MetricCard' });

/** 趋势方向 */
type Trend = 'up' | 'down' | 'flat';

/** 单个指标定义 */
interface Metric {
  label: string;
  value: string | number;
  unit?: string;
  icon?: string;
  trend?: Trend;
  trendValue?: string;
}

const props = withDefaults(defineProps<{
  /** 指标数组 */
  metrics: Metric[];
  /** 网格列数，未指定时按数量自适应（最多 4 列） */
  columns?: number;
}>(), {
  columns: 0,
});

/** 实际使用的列数：优先使用传入值，否则按数量自适应 */
const colCount = computed(() => {
  if (props.columns && props.columns > 0) return props.columns;
  const n = props.metrics.length;
  if (n <= 0) return 1;
  return Math.min(n, 4);
});

/** 网格模板列样式 */
const gridStyle = computed(() => ({
  gridTemplateColumns: `repeat(${colCount.value}, minmax(0, 1fr))`,
}));

/** trend 方向到箭头符号的映射（使用 Unicode 符号，非 emoji） */
const trendArrow: Record<Trend, string> = {
  up: '↑',
  down: '↓',
  flat: '→',
};

/** 格式化 value 显示，处理空值 */
function formatValue(value: string | number): string {
  if (value === null || value === undefined) return '-';
  return String(value);
}
</script>

<template>
  <div class="tw-metric-card">
    <div v-if="metrics.length === 0" class="mc-empty">暂无指标数据</div>
    <div v-else class="mc-grid" :style="gridStyle">
      <div v-for="(m, idx) in metrics" :key="m.label + '-' + idx" class="mc-item">
        <div class="mc-header">
          <span v-if="m.icon" class="mc-icon">{{ m.icon }}</span>
          <span class="mc-label">{{ m.label }}</span>
        </div>
        <div class="mc-value-row">
          <span class="mc-value">{{ formatValue(m.value) }}</span>
          <span v-if="m.unit" class="mc-unit">{{ m.unit }}</span>
        </div>
        <div v-if="m.trend" class="mc-trend" :class="`trend-${m.trend}`">
          <span class="trend-arrow">{{ trendArrow[m.trend] }}</span>
          <span v-if="m.trendValue" class="trend-value">{{ m.trendValue }}</span>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.tw-metric-card {
  width: 100%;
}

.mc-grid {
  display: grid;
  gap: 12px;
}

.mc-item {
  background: var(--card-bg);
  border: 1px solid var(--card-border);
  border-radius: var(--radius-md);
  padding: 14px 16px;
  transition: background 0.15s, border-color 0.15s;
}

.mc-item:hover {
  background: var(--hover-bg);
  border-color: var(--input-border);
}

.mc-header {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 8px;
}

.mc-icon {
  font-size: var(--fs-md);
  line-height: 1;
}

.mc-label {
  font-size: var(--fs-sm);
  color: var(--muted);
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mc-value-row {
  display: flex;
  align-items: baseline;
  gap: 4px;
}

.mc-value {
  font-size: var(--fs-2xl);
  font-weight: 600;
  color: var(--text);
  line-height: 1.2;
  word-break: break-word;
}

.mc-unit {
  font-size: var(--fs-sm);
  color: var(--muted);
}

.mc-trend {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-top: 8px;
  font-size: var(--fs-sm);
}

.trend-arrow {
  font-weight: 600;
}

.trend-up {
  color: var(--success);
}

.trend-down {
  color: var(--error);
}

.trend-flat {
  color: var(--muted);
}

.trend-value {
  color: var(--secondary);
}

.mc-empty {
  text-align: center;
  color: var(--muted);
  font-size: var(--fs-base);
  padding: 32px;
}

/* 窄屏：强制单列，避免卡片挤压 */
@media (max-width: 640px) {
  .mc-grid {
    grid-template-columns: 1fr !important;
  }
}
</style>
