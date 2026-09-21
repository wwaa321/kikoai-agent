/**
 * 数据图表公共类型定义
 *
 * 跨模块共享的图表数据契约，与 ECharts option 解耦。
 * - Task Workspace：Agent 直接生成此契约
 * - AAA Runtime：rows + fields 转换为此契约（Phase 2）
 *
 * 设计目标：
 * 1. 简单到 LLM Agent 能稳定生成（避免嵌套对象、复杂枚举）
 * 2. 覆盖学术研究 90% 图表场景（柱/折/面积/饼/散点/雷达）
 * 3. 不暴露 ECharts option 复杂结构，由 chart-options-builder 负责转换
 */

/** 图表类型（覆盖学术研究常用 6 种） */
export type ChartType = 'bar' | 'line' | 'area' | 'pie' | 'scatter' | 'radar';

/** 单个数据系列 */
export interface ChartSeries {
  /** 系列名称（显示在图例） */
  name: string;
  /**
   * 数据数组
   * - bar/line/area/pie/radar：number[]，与 xLabels 一一对应
   * - scatter：[x, y][] 元组数组
   */
  data: Array<number | [number, number]>;
  /** 自定义颜色（可选，未指定时使用主题调色板） */
  color?: string;
}

/** 雷达图维度指示器 */
export interface ChartIndicator {
  /** 维度名称 */
  name: string;
  /** 该维度最大值（可选，未指定时取数据最大值） */
  max?: number;
}

/**
 * 图表数据契约（与 ECharts option 解耦）
 *
 * 使用方：
 * - Task Workspace DataChart widget 直接透传 Agent 生成的此契约
 * - AAA Runtime ChartView 将 rows+fields 转换为此契约
 */
export interface ChartData {
  /** 图表类型 */
  type: ChartType;
  /** X 轴标签（pie/radar 可省略） */
  xLabels?: string[];
  /** 数据系列数组（pie 时通常为单系列） */
  series: ChartSeries[];
  /** X 轴名称（可选） */
  xLabel?: string;
  /** Y 轴名称（可选） */
  yLabel?: string;
  /** 横向柱状图（仅 bar 有效，默认 false） */
  horizontal?: boolean;
  /** 堆叠模式（仅 bar/line/area 有效，默认 false） */
  stacked?: boolean;
  /** 是否显示图例（默认 true） */
  legend?: boolean;
  /** 雷达图维度指示器（仅 radar 必填） */
  indicators?: ChartIndicator[];
}

/** 图表主题色配置（从 CSS 变量读取，适配暗色模式） */
export interface ChartTheme {
  /** 文字主色（标题/图例） */
  textColor: string;
  /** 文字次色（轴标签/刻度） */
  mutedColor: string;
  /** 网格/分隔线颜色 */
  lineColor: string;
  /** 背景色（透明则不设置） */
  backgroundColor: string;
  /** 系列调色板 */
  palette: string[];
}
