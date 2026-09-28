<script setup lang="ts">
/**
 * Diagram Widget — 思维导图 / 流程图
 *
 * Task Workspace 展示型 Widget，基于 vis-network 渲染节点-边图。
 * - mindmap：树形布局（左→右），适合知识结构梳理、概念拆解
 * - flowchart：层次布局（上→下），适合流程推进、决策分支
 *
 * 数据由 Agent 生成，通过 widget.data 传入（v-bind 展开为 props）。
 * 节点按 group 字段分色，便于区分分支/类别（root/branch/decision/end/default）。
 *
 * 样式规范沿用 GraphCanvas 的设计约束：
 * - 节点/边 label 深色文字 + 白描边，确保浅色背景可读
 * - 关闭物理引擎，使用 hierarchical 布局保证结构稳定
 */
import { ref, watch, onMounted, onBeforeUnmount } from 'vue';
import { Network, type Node, type Edge, type Options } from 'vis-network';
import { DataSet } from 'vis-data';

defineOptions({ name: 'Diagram' });

/** 节点数据（Agent 生成的简洁结构） */
interface DiagramNode {
  id: string;
  label: string;
  /** 分组（用于着色）：root/branch/decision/end/自定义 */
  group?: string;
}

/** 边数据（Agent 生成的简洁结构） */
interface DiagramEdge {
  from: string;
  to: string;
  label?: string;
}

const props = defineProps<{
  /** 布局模式：mindmap（树形）/ flowchart（层次） */
  layout: 'mindmap' | 'flowchart';
  /** 布局方向（可选，默认 mindmap=LR, flowchart=UD） */
  direction?: 'LR' | 'UD' | 'RL' | 'DU';
  /** 节点数组 */
  nodes: DiagramNode[];
  /** 边数组 */
  edges: DiagramEdge[];
}>();

/** 画布容器引用 */
const containerRef = ref<HTMLElement | null>(null);
/** Network 实例（非响应式，避免 Vue 代理干扰 vis-network 内部状态） */
let network: Network | null = null;
/** 节点 DataSet（使用 vis-network 原生 Node 类型） */
const nodesDataSet = new DataSet<Node>();
/** 边 DataSet（使用 vis-network 原生 Edge 类型） */
const edgesDataSet = new DataSet<Edge>();

/** 从 CSS 变量获取实际颜色值（vis-network 内部使用 Canvas 渲染，不支持 var() 字符串） */
function getCssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#78a8e8';
}

/** group → 节点配色映射（函数形式，动态读取 CSS 变量以支持主题切换） */
function getGroupColors(): Record<string, { bg: string; border: string }> {
  return {
    root: { bg: getCssVar('--info'), border: '#2563eb' },       // 蓝色（根节点/主题）
    branch: { bg: getCssVar('--success'), border: '#059669' },     // 绿色（分支）
    decision: { bg: getCssVar('--warning'), border: getCssVar('--warning') },   // 橙色（决策点）
    end: { bg: getCssVar('--error'), border: '#dc2626' },        // 红色（终止/结果）
    default: { bg: getCssVar('--purple'), border: '#4f46e5' },    // 靛蓝（默认）
  };
}

/** 根据 group 获取节点配色，未知 group 回退到 default */
function getColor(group?: string) {
  const groupColors = getGroupColors();
  return groupColors[group || 'default'] || groupColors.default;
}

/** 计算实际布局方向：显式 direction 优先，否则按 layout 取默认值 */
function resolveDirection(): 'LR' | 'UD' | 'RL' | 'DU' {
  if (props.direction) return props.direction;
  return props.layout === 'mindmap' ? 'LR' : 'UD';
}

/** 构建 vis-network 配置 */
function buildOptions(): Options {
  const dir = resolveDirection();
  return {
    nodes: {
      shape: 'box',
      margin: { top: 8, right: 10, bottom: 8, left: 10 },
      // 限制节点最大宽度，避免长文本撑开画布
      widthConstraint: { maximum: 160 },
      // 深色文字 + 白描边，确保浅色背景可读（沿用 GraphCanvas 设计约束）
      font: { size: 13, color: '#1f2937', face: 'system-ui' },
      borderWidth: 2,
      shadow: { enabled: true, size: 6, x: 0, y: 2 },
    },
    edges: {
      width: 2,
      // 边 label 深色文字 + 白描边，避免与连线混淆
      font: { size: 11, color: '#475569', strokeWidth: 2, strokeColor: '#ffffff', face: 'system-ui' },
      // flowchart 显示箭头（有方向），mindmap 无箭头（树形隐含方向）
      arrows: { to: { enabled: props.layout === 'flowchart', scaleFactor: 0.6 } },
      smooth: { enabled: true, type: 'cubicBezier', roundness: 0.5 },
    },
    layout: {
      hierarchical: {
        enabled: true,
        direction: dir,
        sortMethod: 'directed',
        levelSeparation: 140,
        nodeSpacing: 100,
        treeSpacing: 120,
      },
    },
    // 层次布局下关闭物理引擎，避免节点抖动
    physics: { enabled: false },
    interaction: {
      dragNodes: true,
      dragView: true,
      zoomView: true,
      hover: true,
    },
  };
}

/** 同步 props 数据到 DataSet（转换为 vis-network 原生格式） */
function syncData() {
  nodesDataSet.clear();
  edgesDataSet.clear();

  // 节点：附加配色
  const visNodes: Node[] = (props.nodes || []).map(n => {
    const color = getColor(n.group);
    return {
      id: n.id,
      label: n.label,
      color: { background: color.bg, border: color.border },
    };
  });
  nodesDataSet.update(visNodes);

  // 边：自动生成 id（vis-network 要求边有唯一 id）
  const visEdges: Edge[] = (props.edges || []).map((e, i) => ({
    id: `edge_${i}`,
    from: e.from,
    to: e.to,
    label: e.label,
  }));
  edgesDataSet.update(visEdges);
}

/** 初始化 Network 实例 */
function initNetwork() {
  if (!containerRef.value) return;
  try {
    syncData();
    network = new Network(
      containerRef.value,
      { nodes: nodesDataSet, edges: edgesDataSet },
      buildOptions(),
    );
  } catch (err) {
    // 捕获初始化异常，避免整帧渲染崩溃
    console.error('[Diagram Widget] Network 初始化失败:', err);
  }
}

/** 数据或布局变化时重新同步并刷新配置 */
watch(
  () => [props.nodes, props.edges, props.layout, props.direction],
  () => {
    if (!network) return;
    syncData();
    network.setOptions(buildOptions());
  },
  { deep: true },
);

onMounted(() => {
  initNetwork();
});

onBeforeUnmount(() => {
  // 销毁 Network 实例，防止内存泄漏
  if (network) {
    network.destroy();
    network = null;
  }
  nodesDataSet.clear();
  edgesDataSet.clear();
});
</script>

<template>
  <div class="tw-diagram">
    <!-- 空数据占位 -->
    <div v-if="!nodes || nodes.length === 0" class="dm-empty">暂无图表数据</div>
    <!-- 图表画布 -->
    <div v-else ref="containerRef" class="dm-canvas"></div>
  </div>
</template>

<style scoped>
.tw-diagram {
  width: 100%;
}

.dm-canvas {
  width: 100%;
  height: 420px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--panel);
  overflow: hidden;
}

.dm-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 200px;
  color: var(--text-2);
  font-size: var(--fs-base);
  border: 1px dashed var(--border);
  border-radius: var(--radius-md);
}
</style>
