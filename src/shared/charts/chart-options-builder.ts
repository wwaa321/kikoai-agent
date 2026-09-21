/**
 * ChartData → ECharts Option 转换器
 *
 * 纯函数模块，负责将模块无关的 ChartData 契约转换为 ECharts option。
 * Task Workspace 与 AAA Runtime 共用此转换器，确保图表渲染行为一致。
 *
 * 设计要点：
 * - 不依赖 Vue，可在任意环境调用
 * - 主题色由调用方传入（ChartTheme），适配暗色模式
 * - 按 data.type 分发到对应构建函数，每种类型独立维护
 * - 空数据/异常数据返回安全占位 option，避免渲染崩溃
 */

import type { EChartsOption } from 'echarts';
import type { ChartData, ChartTheme, ChartSeries } from './types';

/** 默认调色板（与 AAA Chart.vue 的 COLORS 风格保持一致） */
const DEFAULT_PALETTE = [
  '#5b8def', '#f6a836', '#36c5ad', '#e85d75',
  '#9b6dd7', '#62b87c', '#d96e3f', '#6b7280',
];

/**
 * 构建 ECharts option
 *
 * 按 data.type 分发：
 * - bar/line/area：笛卡尔坐标系，支持 horizontal/stacked
 * - pie：饼图，单系列
 * - scatter：散点图，二元数据
 * - radar：雷达图，需 indicators
 *
 * 异常处理：数据缺失时返回"暂无数据"占位，不抛异常
 */
export function buildEChartsOption(data: ChartData, theme: ChartTheme): EChartsOption {
  // 防御性检查：数据为空时返回占位
  if (!data || !data.series || data.series.length === 0) {
    return buildEmptyOption(theme);
  }

  const palette = theme.palette && theme.palette.length > 0 ? theme.palette : DEFAULT_PALETTE;
  const showLegend = data.legend !== false;

  switch (data.type) {
    case 'pie':
      return buildPieOption(data, theme, palette, showLegend);
    case 'radar':
      return buildRadarOption(data, theme, palette, showLegend);
    case 'scatter':
      return buildScatterOption(data, theme, palette, showLegend);
    case 'bar':
    case 'line':
    case 'area':
      return buildCartesianOption(data, theme, palette, showLegend);
    default:
      return buildEmptyOption(theme);
  }
}

// ========== 笛卡尔坐标系图表（bar/line/area） ==========

/**
 * 构建笛卡尔坐标系图表 option
 *
 * - bar：柱状图，支持 horizontal（横向）/ stacked（堆叠）
 * - line：折线图，支持 stacked
 * - area：面积图（line + areaStyle）
 */
function buildCartesianOption(
  data: ChartData,
  theme: ChartTheme,
  palette: string[],
  showLegend: boolean,
): EChartsOption {
  const isHorizontal = data.horizontal === true;
  const isStacked = data.stacked === true;
  const xLabels = data.xLabels || [];

  // 系列配置：type/areaStyle/stack 按图表类型决定
  const series = data.series.map((s: ChartSeries, idx: number) => {
    const color = s.color || palette[idx % palette.length];
    const base: any = {
      name: s.name,
      type: data.type === 'area' ? 'line' : data.type,
      data: s.data as number[],
      itemStyle: { color },
      // 高亮态：轻微放大
      emphasis: { focus: 'series' as const },
    };
    // 面积图：line + areaStyle
    if (data.type === 'area') {
      base.areaStyle = { color, opacity: 0.25 };
      base.smooth = true;
    }
    // 折线图：平滑曲线
    if (data.type === 'line') {
      base.smooth = true;
    }
    // 堆叠
    if (isStacked) {
      base.stack = 'total';
    }
    return base;
  });

  return {
    backgroundColor: theme.backgroundColor,
    color: palette,
    textStyle: { color: theme.textColor, fontFamily: 'inherit' },
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
    },
    legend: showLegend ? { top: 0, textStyle: { color: theme.mutedColor } } : undefined,
    grid: {
      left: isHorizontal ? 80 : 40,
      right: 24,
      top: showLegend ? 36 : 16,
      bottom: 24,
      containLabel: true,
    },
    xAxis: {
      type: isHorizontal ? 'value' : 'category',
      data: isHorizontal ? undefined : xLabels,
      name: isHorizontal ? data.yLabel : data.xLabel,
      nameTextStyle: { color: theme.mutedColor },
      axisLabel: { color: theme.mutedColor },
      axisLine: { lineStyle: { color: theme.lineColor } },
      splitLine: { show: false },
    },
    yAxis: {
      type: isHorizontal ? 'category' : 'value',
      data: isHorizontal ? xLabels : undefined,
      name: isHorizontal ? data.xLabel : data.yLabel,
      nameTextStyle: { color: theme.mutedColor },
      axisLabel: { color: theme.mutedColor },
      axisLine: { lineStyle: { color: theme.lineColor } },
      splitLine: { lineStyle: { color: theme.lineColor, type: 'dashed' } },
    },
    series,
  };
}

// ========== 饼图 ==========

/**
 * 构建饼图 option
 *
 * 数据契约：series[0].data 为各扇区值，xLabels 为扇区名
 * - 单系列：直接使用 series[0]
 * - 多系列：取首个系列（饼图不支持多系列，避免误导）
 */
function buildPieOption(
  data: ChartData,
  theme: ChartTheme,
  palette: string[],
  showLegend: boolean,
): EChartsOption {
  const firstSeries = data.series[0];
  const labels = data.xLabels || [];
  const pieData = (firstSeries.data as number[]).map((value: number, idx: number) => ({
    name: labels[idx] || `项${idx + 1}`,
    value,
    itemStyle: { color: firstSeries.color || palette[idx % palette.length] },
  }));

  return {
    backgroundColor: theme.backgroundColor,
    textStyle: { color: theme.textColor, fontFamily: 'inherit' },
    tooltip: {
      trigger: 'item',
      formatter: '{b}: {c} ({d}%)',
    },
    legend: showLegend ? {
      orient: 'vertical',
      right: 10,
      top: 'center',
      textStyle: { color: theme.mutedColor },
    } : undefined,
    series: [{
      name: firstSeries.name,
      type: 'pie',
      radius: ['40%', '70%'],
      center: ['40%', '50%'],
      avoidLabelOverlap: true,
      itemStyle: {
        borderRadius: 6,
        borderColor: theme.backgroundColor,
        borderWidth: 2,
      },
      label: {
        show: true,
        color: theme.mutedColor,
        formatter: '{b}\n{d}%',
      },
      emphasis: {
        label: { show: true, fontSize: 14, fontWeight: 'bold' },
      },
      data: pieData,
    }],
  };
}

// ========== 散点图 ==========

/**
 * 构建散点图 option
 *
 * 数据契约：每个系列 data 为 [x, y][] 元组数组
 * 支持多系列（不同类别用不同颜色）
 */
function buildScatterOption(
  data: ChartData,
  theme: ChartTheme,
  palette: string[],
  showLegend: boolean,
): EChartsOption {
  const series = data.series.map((s: ChartSeries, idx: number) => ({
    name: s.name,
    type: 'scatter' as const,
    data: s.data as [number, number][],
    symbolSize: 10,
    itemStyle: { color: s.color || palette[idx % palette.length], opacity: 0.75 },
    emphasis: { focus: 'series' as const, itemStyle: { opacity: 1 } },
  }));

  return {
    backgroundColor: theme.backgroundColor,
    textStyle: { color: theme.textColor, fontFamily: 'inherit' },
    tooltip: {
      trigger: 'item',
      formatter: (params: any) => `${params.seriesName}<br/>x: ${params.value[0]}<br/>y: ${params.value[1]}`,
    },
    legend: showLegend ? { top: 0, textStyle: { color: theme.mutedColor } } : undefined,
    grid: {
      left: 48,
      right: 24,
      top: showLegend ? 36 : 16,
      bottom: 32,
      containLabel: true,
    },
    xAxis: {
      type: 'value',
      name: data.xLabel,
      nameTextStyle: { color: theme.mutedColor },
      nameLocation: 'middle',
      nameGap: 24,
      axisLabel: { color: theme.mutedColor },
      axisLine: { lineStyle: { color: theme.lineColor } },
      splitLine: { lineStyle: { color: theme.lineColor, type: 'dashed' } },
    },
    yAxis: {
      type: 'value',
      name: data.yLabel,
      nameTextStyle: { color: theme.mutedColor },
      nameLocation: 'middle',
      nameGap: 32,
      axisLabel: { color: theme.mutedColor },
      axisLine: { lineStyle: { color: theme.lineColor } },
      splitLine: { lineStyle: { color: theme.lineColor, type: 'dashed' } },
    },
    series,
  };
}

// ========== 雷达图 ==========

/**
 * 构建雷达图 option
 *
 * 数据契约：
 * - indicators: [{ name, max? }] 维度指示器
 * - series[i].data: number[] 与 indicators 一一对应
 */
function buildRadarOption(
  data: ChartData,
  theme: ChartTheme,
  palette: string[],
  showLegend: boolean,
): EChartsOption {
  // 指示器缺失时返回占位
  if (!data.indicators || data.indicators.length === 0) {
    return buildEmptyOption(theme, '雷达图缺少 indicators 配置');
  }

  const series = data.series.map((s: ChartSeries, idx: number) => ({
    name: s.name,
    type: 'radar' as const,
    data: [{
      value: s.data as number[],
      name: s.name,
      itemStyle: { color: s.color || palette[idx % palette.length] },
      areaStyle: { color: s.color || palette[idx % palette.length], opacity: 0.2 },
      lineStyle: { color: s.color || palette[idx % palette.length], width: 2 },
    }],
    emphasis: { focus: 'series' as const },
  }));

  return {
    backgroundColor: theme.backgroundColor,
    textStyle: { color: theme.textColor, fontFamily: 'inherit' },
    tooltip: { trigger: 'item' },
    legend: showLegend ? { top: 0, textStyle: { color: theme.mutedColor } } : undefined,
    radar: {
      indicator: data.indicators.map(ind => ({
        name: ind.name,
        max: ind.max,
      })),
      shape: 'polygon',
      axisName: { color: theme.mutedColor, fontSize: 12 },
      splitLine: { lineStyle: { color: theme.lineColor } },
      splitArea: { areaStyle: { color: ['transparent', 'rgba(0,0,0,0.02)'] } },
      axisLine: { lineStyle: { color: theme.lineColor } },
    },
    series,
  };
}

// ========== 空数据占位 ==========

/**
 * 构建空数据占位 option
 *
 * 图表数据缺失/异常时显示友好提示，避免渲染空白或崩溃
 */
function buildEmptyOption(theme: ChartTheme, message?: string): EChartsOption {
  return {
    backgroundColor: theme.backgroundColor,
    textStyle: { color: theme.mutedColor, fontFamily: 'inherit' },
    title: {
      text: message || '暂无数据',
      left: 'center',
      top: 'center',
      textStyle: { color: theme.mutedColor, fontSize: 14, fontWeight: 'normal' },
    },
  };
}
