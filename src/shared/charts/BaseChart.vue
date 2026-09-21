<script setup lang="ts">
/**
 * BaseChart — 底层数据图表渲染组件
 *
 * 跨模块共享的 ECharts 渲染封装，不绑定任何模块的数据契约。
 * Task Workspace 的 DataChart 和 AAA Runtime 的 ChartView 都基于此组件。
 *
 * 职责：
 * 1. 按需注册 ECharts 模块（控制打包体积）
 * 2. 读取 CSS 变量构建主题色（适配暗色模式）
 * 3. 通过 ResizeObserver 响应容器尺寸变化
 * 4. 生命周期内正确销毁 ECharts 实例，避免内存泄漏
 *
 * 设计参考：
 * - 销毁模式参考 task-workspace/widgets/Diagram.vue 的 network.dispose()
 * - 主题色读取项目的 CSS 变量系统（--text/--muted/--line/--accent 等）
 */
import { ref, onMounted, onBeforeUnmount, watch } from 'vue';
import * as echarts from 'echarts/core';
import { BarChart, LineChart, PieChart, ScatterChart, RadarChart } from 'echarts/charts';
import {
  GridComponent,
  TooltipComponent,
  LegendComponent,
  TitleComponent,
  DataZoomComponent,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import type { ChartData, ChartTheme } from './types';
import { buildEChartsOption } from './chart-options-builder';

// 按需注册：只引入用到的图表/组件，未使用的不会打包
echarts.use([
  BarChart, LineChart, PieChart, ScatterChart, RadarChart,
  GridComponent, TooltipComponent, LegendComponent, TitleComponent, DataZoomComponent,
  CanvasRenderer,
]);

defineOptions({ name: 'BaseChart' });

const props = withDefaults(defineProps<{
  /** 图表数据契约 */
  data: ChartData;
  /** 图表高度（px），默认 320 */
  height?: number;
}>(), {
  height: 320,
});

/** 图表容器引用 */
const containerRef = ref<HTMLElement | null>(null);
/** ECharts 实例（非响应式，避免 Vue 代理干扰 echarts 内部状态） */
let chart: echarts.ECharts | null = null;
/** 容器尺寸监听器 */
let resizeObserver: ResizeObserver | null = null;

/**
 * 从 CSS 变量读取主题色
 *
 * 项目使用 CSS 变量系统（--text/--muted/--line/--accent）实现暗色模式适配，
 * ECharts 不会自动读取 CSS 变量，需手动转换。
 *
 * 读取时机：每次 render() 时重新读取，确保主题切换后图表颜色同步更新
 */
function readTheme(): ChartTheme {
  const style = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) => {
    const val = style.getPropertyValue(name).trim();
    return val || fallback;
  };
  return {
    textColor: v('--text', '#1f2937'),
    mutedColor: v('--muted', '#8b9097'),
    lineColor: v('--line', '#e5e7eb'),
    // 背景透明，使用容器背景（与卡片融为一体）
    backgroundColor: 'transparent',
    palette: [
      v('--accent', '#5b8def'),
      '#f6a836', '#36c5ad', '#e85d75',
      '#9b6dd7', '#62b87c', '#d96e3f', v('--muted', '#8b9097'),
    ],
  };
}

/**
 * 渲染图表
 *
 * 每次调用都重新读取主题色并构建 option，
 * 确保主题切换/数据变化都能正确反映。
 *
 * setOption 第二个参数 true 表示不与上次 option 合并（完整替换），
 * 避免系列残留导致的渲染异常
 */
function render() {
  if (!chart || !containerRef.value) return;
  const theme = readTheme();
  const option = buildEChartsOption(props.data, theme);
  chart.setOption(option, true);
}

onMounted(() => {
  if (!containerRef.value) return;
  chart = echarts.init(containerRef.value);
  render();
  // ResizeObserver 比 window resize 更精准，能响应容器自身的尺寸变化
  // （如侧边栏展开/收起导致的容器宽度变化）
  resizeObserver = new ResizeObserver(() => {
    chart?.resize();
  });
  resizeObserver.observe(containerRef.value);
});

// 数据变化时重新渲染（deep: 图表数据是嵌套结构）
watch(() => props.data, render, { deep: true });

onBeforeUnmount(() => {
  // 清理顺序：先断开监听，再销毁实例，避免销毁后触发 resize 报错
  resizeObserver?.disconnect();
  resizeObserver = null;
  chart?.dispose();
  chart = null;
});
</script>

<template>
  <div ref="containerRef" class="base-chart" :style="{ height: `${height}px` }"></div>
</template>

<style scoped>
.base-chart {
  width: 100%;
  /* 防止容器塌陷导致 echarts 初始化失败 */
  min-height: 0;
}
</style>
