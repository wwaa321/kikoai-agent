<script setup lang="ts">
/**
 * DataChart Widget — 数据图表
 *
 * Task Workspace 展示型 Widget，基于 ECharts 渲染 6 种常用图表：
 * bar（柱状图）/ line（折线图）/ area（面积图）/ pie（饼图）/ scatter（散点图）/ radar（雷达图）
 *
 * 本组件是 src/shared/charts/BaseChart.vue 的薄包装器：
 * - 透传 Agent 生成的 ChartData 契约给 BaseChart
 * - 遵守 Task Workspace widget 数据契约（v-bind 展开为 props）
 * - 不含任何渲染逻辑，便于未来 AAA Runtime 复用 BaseChart 时保持一致行为
 *
 * 与 AAA Runtime 的 Chart.vue 物理隔离：
 * - AAA Chart.vue 接收 rows+fields+statistics，内部聚合后用 SVG 渲染
 * - Task Workspace DataChart 接收 Agent 预聚合的 ChartData，用 ECharts 渲染
 * - 两者数据契约不同，不可共用组件，但共享底层 BaseChart（Phase 2 升级 AAA 时接入）
 */
import BaseChart from '../../../shared/charts/BaseChart.vue';
import type { ChartType, ChartSeries, ChartIndicator } from '../../../shared/charts/types';

defineOptions({ name: 'DataChart' });

withDefaults(defineProps<{
  /** 图表类型 */
  type: ChartType;
  /** X 轴标签（pie/radar 可省略） */
  xLabels?: string[];
  /** 数据系列 */
  series: ChartSeries[];
  /** X 轴名称 */
  xLabel?: string;
  /** Y 轴名称 */
  yLabel?: string;
  /** 横向柱状图（仅 bar） */
  horizontal?: boolean;
  /** 堆叠模式（仅 bar/line/area） */
  stacked?: boolean;
  /** 是否显示图例（默认 true） */
  legend?: boolean;
  /** 雷达图维度指示器（仅 radar） */
  indicators?: ChartIndicator[];
}>(), {
  xLabels: () => [],
  xLabel: '',
  yLabel: '',
  horizontal: false,
  stacked: false,
  legend: true,
  indicators: () => [],
});
</script>

<template>
  <BaseChart :data="$props" :height="320" />
</template>
