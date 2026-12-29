<script setup lang="ts">
/**
 * Chart Widget — 图表视图
 *
 * 视图级 Widget，基于 src/shared/charts/BaseChart.vue 渲染 6 种图表。
 *
 * 数据来源（两种模式，chartConfig 优先）：
 * 1. chartConfig 模式（推荐）：声明式字段映射
 *    - bar/line/area：xField + yFields（多字段多系列）或 xField + seriesField + yFields[0]（按值拆分系列）
 *    - pie：xField + yFields[0] 或 seriesField（分组计数/求和）
 *    - scatter：xField + yFields[0]（二元数据），可选 seriesField 多系列
 *    - radar：indicators（维度字段）+ yFields（系列），可选 seriesField 分组
 * 2. 旧字段模式（兼容）：chartType + groupField + statistics
 *    - 复用原聚合逻辑，转换为 ChartData 后走 BaseChart 渲染
 *    - 旧应用无需改配置即可获得 ECharts 渲染效果
 */
import { computed } from 'vue';
import BaseChart from '../../shared/charts/BaseChart.vue';
import type { ChartData } from '../../shared/charts/types';
import type { FieldDef, StatisticsConfig, ChartViewConfig } from '../../aaa-runtime/types';

defineOptions({ name: 'Chart' });

const props = withDefaults(defineProps<{
  /** 数据行 */
  rows: Record<string, any>[];
  /** 字段定义列表 */
  fields: FieldDef[];
  /** 统计配置（旧字段模式使用） */
  statistics?: StatisticsConfig[];
  /** 旧字段：图表类型（兼容，优先级低于 chartConfig） */
  chartType?: 'bar' | 'pie';
  /** 旧字段：分组字段 ID（兼容，优先级低于 chartConfig） */
  groupField?: string;
  /** 新字段：图表配置（推荐，优先级高于旧字段） */
  chartConfig?: ChartViewConfig;
}>(), {
  statistics: () => [],
  chartType: 'bar',
  groupField: '',
});

/** 获取字段 label，找不到回退为 fieldId */
function getFieldLabel(fieldId: string): string {
  return props.fields.find(f => f.id === fieldId)?.label ?? fieldId;
}

// ─────────────── 旧字段模式：聚合计算（保留原逻辑，向后兼容） ───────────────

/** 聚合计算（与原实现一致） */
function aggregate(rows: Record<string, any>[], config: StatisticsConfig): number {
  const values = rows
    .map(r => Number(r[config.fieldId]))
    .filter(v => !isNaN(v));

  switch (config.aggregator) {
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

/**
 * 旧字段模式 → ChartData 转换
 *
 * 将 chartType + groupField + statistics 转换为 ChartData，
 * 复用原聚合逻辑，仅渲染层从 SVG 改为 ECharts。
 */
function buildLegacyChartData(): ChartData | null {
  const chartType = props.chartType ?? 'bar';
  const statistics = props.statistics || [];
  if (statistics.length === 0) return null;

  if (props.groupField) {
    // 分组聚合：按 groupField 值分桶
    const groups = new Map<string, Record<string, any>[]>();
    for (const row of props.rows) {
      const key = String(row[props.groupField!] ?? '未分组');
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(row);
    }
    const xLabels = Array.from(groups.keys());

    if (chartType === 'pie') {
      // 饼图：每组一个扇区，取首个统计项的聚合值
      const data = xLabels.map(label => aggregate(groups.get(label)!, statistics[0]));
      return {
        type: 'pie',
        xLabels,
        series: [{ name: statistics[0].label ?? getFieldLabel(statistics[0].fieldId), data }],
      };
    } else {
      // 柱状图：每个统计项一个系列
      const series = statistics.map(config => ({
        name: config.label ?? getFieldLabel(config.fieldId),
        data: xLabels.map(label => aggregate(groups.get(label)!, config)),
      }));
      return { type: 'bar', xLabels, series };
    }
  } else {
    // 全局聚合：每个统计项一个柱/扇区
    const xLabels = statistics.map(s => s.label ?? getFieldLabel(s.fieldId));
    const data = statistics.map(s => aggregate(props.rows, s));
    if (chartType === 'pie') {
      return { type: 'pie', xLabels, series: [{ name: '统计', data }] };
    }
    return { type: 'bar', xLabels, series: [{ name: '统计', data }] };
  }
}

// ─────────────── chartConfig 模式：字段映射转换 ───────────────

/**
 * chartConfig 模式 → ChartData 转换
 *
 * 按 cfg.type 分发，将 rows + 字段映射转换为 ChartData。
 * 每种图表类型的数据语义不同，独立处理。
 */
function buildConfigChartData(): ChartData | null {
  const cfg = props.chartConfig!;
  switch (cfg.type) {
    case 'bar':
    case 'line':
    case 'area':
      return buildCartesianChartData(cfg);
    case 'pie':
      return buildPieChartData(cfg);
    case 'scatter':
      return buildScatterChartData(cfg);
    case 'radar':
      return buildRadarChartData(cfg);
    default:
      return null;
  }
}

/** 笛卡尔坐标系图表（bar/line/area）转换 */
function buildCartesianChartData(cfg: ChartViewConfig): ChartData | null {
  if (!cfg.xField) return null;

  // 模式 1：seriesField 拆分多系列（yFields[0] 为数值字段）
  if (cfg.seriesField) {
    const yField = cfg.yFields?.[0];
    if (!yField) return null;

    // 收集 X 轴标签（保持首次出现顺序）
    const xLabels: string[] = [];
    const xSet = new Set<string>();
    for (const row of props.rows) {
      const x = String(row[cfg.xField] ?? '');
      if (!xSet.has(x)) {
        xSet.add(x);
        xLabels.push(x);
      }
    }

    // 按 seriesField 值分组
    const groups = new Map<string, Map<string, number>>();
    for (const row of props.rows) {
      const seriesValue = String(row[cfg.seriesField] ?? '未分组');
      const xValue = String(row[cfg.xField] ?? '');
      const yValue = Number(row[yField]);
      if (!isNaN(yValue)) {
        if (!groups.has(seriesValue)) groups.set(seriesValue, new Map());
        groups.get(seriesValue)!.set(xValue, (groups.get(seriesValue)!.get(xValue) || 0) + yValue);
      }
    }

    const series = Array.from(groups.entries()).map(([name, xMap]) => ({
      name,
      data: xLabels.map(x => xMap.get(x) || 0),
    }));

    return {
      type: cfg.type,
      xLabels,
      series,
      xLabel: cfg.xLabel ?? getFieldLabel(cfg.xField),
      yLabel: cfg.yLabel ?? getFieldLabel(yField),
      horizontal: cfg.horizontal,
      stacked: cfg.stacked,
      legend: cfg.legend,
    };
  }

  // 模式 2：yFields 多字段多系列（每行一个数据点）
  if (cfg.yFields && cfg.yFields.length > 0) {
    const xLabels = props.rows.map(row => String(row[cfg.xField!] ?? ''));
    const series = cfg.yFields.map(yField => ({
      name: getFieldLabel(yField),
      data: props.rows.map(row => {
        const v = Number(row[yField]);
        return isNaN(v) ? 0 : v;
      }),
    }));

    return {
      type: cfg.type,
      xLabels,
      series,
      xLabel: cfg.xLabel ?? getFieldLabel(cfg.xField),
      yLabel: cfg.yLabel,
      horizontal: cfg.horizontal,
      stacked: cfg.stacked,
      legend: cfg.legend,
    };
  }

  return null;
}

/** 饼图转换 */
function buildPieChartData(cfg: ChartViewConfig): ChartData | null {
  // 模式 1：seriesField 分组（计数或求和）
  if (cfg.seriesField) {
    const yField = cfg.yFields?.[0];
    const groups = new Map<string, number>();
    for (const row of props.rows) {
      const key = String(row[cfg.seriesField] ?? '未分组');
      const val = yField ? Number(row[yField]) : 1;
      groups.set(key, (groups.get(key) || 0) + (isNaN(val) ? 1 : val));
    }
    const xLabels = Array.from(groups.keys());
    return {
      type: 'pie',
      xLabels,
      series: [{ name: getFieldLabel(cfg.seriesField), data: Array.from(groups.values()) }],
      legend: cfg.legend,
    };
  }

  // 模式 2：xField + yFields[0]（每行一个扇区）
  if (cfg.xField && cfg.yFields?.[0]) {
    const yField = cfg.yFields[0];
    return {
      type: 'pie',
      xLabels: props.rows.map(row => String(row[cfg.xField!] ?? '')),
      series: [{
        name: getFieldLabel(yField),
        data: props.rows.map(row => {
          const v = Number(row[yField]);
          return isNaN(v) ? 0 : v;
        }),
      }],
      legend: cfg.legend,
    };
  }

  return null;
}

/** 散点图转换 */
function buildScatterChartData(cfg: ChartViewConfig): ChartData | null {
  if (!cfg.xField || !cfg.yFields?.[0]) return null;
  const yField = cfg.yFields[0];

  // 模式 1：seriesField 多系列散点
  if (cfg.seriesField) {
    const groups = new Map<string, [number, number][]>();
    for (const row of props.rows) {
      const seriesValue = String(row[cfg.seriesField] ?? '未分组');
      const x = Number(row[cfg.xField]);
      const y = Number(row[yField]);
      if (!isNaN(x) && !isNaN(y)) {
        if (!groups.has(seriesValue)) groups.set(seriesValue, []);
        groups.get(seriesValue)!.push([x, y]);
      }
    }
    return {
      type: 'scatter',
      series: Array.from(groups.entries()).map(([name, data]) => ({ name, data })),
      xLabel: cfg.xLabel ?? getFieldLabel(cfg.xField),
      yLabel: cfg.yLabel ?? getFieldLabel(yField),
      legend: cfg.legend,
    };
  }

  // 模式 2：单系列散点
  const data: [number, number][] = [];
  for (const row of props.rows) {
    const x = Number(row[cfg.xField]);
    const y = Number(row[yField]);
    if (!isNaN(x) && !isNaN(y)) data.push([x, y]);
  }
  return {
    type: 'scatter',
    series: [{ name: getFieldLabel(yField), data }],
    xLabel: cfg.xLabel ?? getFieldLabel(cfg.xField),
    yLabel: cfg.yLabel ?? getFieldLabel(yField),
    legend: cfg.legend,
  };
}

/** 雷达图转换 */
function buildRadarChartData(cfg: ChartViewConfig): ChartData | null {
  if (!cfg.indicators || cfg.indicators.length === 0) return null;
  // 提取到局部变量，避免在闭包内 TS 无法 narrowing（cfg.indicators possibly undefined）
  const indicators = cfg.indicators;

  // 模式 1：seriesField 分组，每组取平均值
  if (cfg.seriesField) {
    const groups = new Map<string, number[][]>();
    for (const row of props.rows) {
      const seriesValue = String(row[cfg.seriesField] ?? '未分组');
      const values = indicators.map(f => {
        const v = Number(row[f]);
        return isNaN(v) ? 0 : v;
      });
      if (!groups.has(seriesValue)) groups.set(seriesValue, []);
      groups.get(seriesValue)!.push(values);
    }
    // 每组取各维度的平均值
    const series = Array.from(groups.entries()).map(([name, dataArr]) => ({
      name,
      data: indicators.map((_, dimIdx) => {
        const sum = dataArr.reduce((acc, vals) => acc + (vals[dimIdx] || 0), 0);
        return dataArr.length ? sum / dataArr.length : 0;
      }),
    }));
    return {
      type: 'radar',
      series,
      indicators: indicators.map(f => ({ name: getFieldLabel(f) })),
      legend: cfg.legend,
    };
  }

  // 模式 2：每行一个系列（限制最多 5 行避免视觉混乱）
  const limitedRows = props.rows.slice(0, 5);
  const series = limitedRows.map((row, idx) => ({
    name: cfg.yFields?.[0]
      ? `${getFieldLabel(cfg.yFields[0])} ${idx + 1}`
      : `记录 ${idx + 1}`,
    data: indicators.map(f => {
      const v = Number(row[f]);
      return isNaN(v) ? 0 : v;
    }),
  }));
  return {
    type: 'radar',
    series,
    indicators: indicators.map(f => ({ name: getFieldLabel(f) })),
    legend: cfg.legend,
  };
}

// ─────────────── 最终 ChartData：优先 chartConfig，回退旧字段 ───────────────

/** 最终 ChartData：优先 chartConfig 模式，回退旧字段模式 */
const chartData = computed<ChartData | null>(() => {
  if (props.rows.length === 0) return null;
  if (props.chartConfig) {
    return buildConfigChartData();
  }
  return buildLegacyChartData();
});
</script>

<template>
  <div class="widget-chart">
    <div v-if="rows.length === 0" class="empty-state">
      <div class="face">·︿·</div>
      <div class="title">暂无数据</div>
      <div class="hint">添加记录后，这里会生成图表</div>
    </div>
    <div v-else-if="chartData" class="chart-card card">
      <BaseChart :data="chartData" :height="320" />
    </div>
    <div v-else class="empty-state">
      <div class="face">·︿·</div>
      <div class="title">图表配置不完整</div>
      <div class="hint">检查图表字段映射后再试，或让 KIKO 调整视图配置</div>
    </div>
  </div>
</template>

<style scoped>
.widget-chart {
  width: 100%;
}

/* 图表容器：复用全局 .card 底座，圆角取 --r-lg 与成品架卡片同档 */
.chart-card {
  padding: 16px;
  border-radius: var(--r-lg);
}
</style>
