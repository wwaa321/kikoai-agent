<script setup lang="ts">
/**
 * GraphCanvas.vue — 关系图谱图形化可视化组件
 * 封装 vis-network，渲染节点-边网络，支持交互探索
 * 设计文档 7.2 节关系图谱可视化区域
 */
import { ref, watch, onMounted, onBeforeUnmount, nextTick } from 'vue';
import { Network, type Node, type Edge, type Options } from 'vis-network';
import { DataSet } from 'vis-data';

interface GraphNode extends Node {
  memoryType?: string; // active/core/reflection/archive
  preview?: string;
}
interface GraphEdge extends Edge {
  relationType?: string;
  strength?: number;
}

const props = withDefaults(defineProps<{
  nodes: GraphNode[];
  edges: GraphEdge[];
  loading?: boolean;
}>(), {
  loading: false,
});

const emit = defineEmits<{
  (e: 'nodeClick', nodeId: string): void;
  (e: 'nodeDoubleClick', nodeId: string): void;
  (e: 'edgeClick', edgeId: string): void;
}>();

const containerRef = ref<HTMLElement | null>(null);
let network: Network | null = null;
const nodesDataSet = new DataSet<GraphNode>();
const edgesDataSet = new DataSet<GraphEdge>();

/** 从 CSS 变量获取实际颜色值（vis-network 内部使用 Canvas 渲染，不支持 var() 字符串） */
function getCssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#D9734F';
}

/** 记忆类型 → 节点颜色映射（函数形式，动态读取 CSS 变量以支持主题切换）
 *  功能语义分色（硬约束，不收编进强调色体系）：active 绿 / core 蓝 / reflection 紫 / archive 灰
 *  border 为固定的加深色，保证两主题下节点描边均清晰 */
function getTypeColors(): Record<string, { bg: string; border: string }> {
  return {
    active: { bg: getCssVar('--ok'), border: '#059669' },          // 绿色
    core: { bg: getCssVar('--info'), border: '#2563eb' },          // 蓝色
    reflection: { bg: getCssVar('--purple'), border: '#7c3aed' },  // 紫色
    archive: { bg: getCssVar('--text-3'), border: getCssVar('--text-3') }, // 灰色
  };
}

/** 关系类型 → 边颜色映射（与 MemoryView relationTypeLabels 严格对齐：
 *  关联蓝 / 同源绿 / 依赖红 / 先后灰 / 拥有琥珀 / 从属紫，六类全区分） */
function getEdgeColors(): Record<string, string> {
  return {
    RELATED_TO: getCssVar('--info'),
    BELONGS_TO: getCssVar('--ok'),
    DEPENDS_ON: getCssVar('--danger'),
    BEFORE: getCssVar('--text-3'),
    OWNER_OF: getCssVar('--warn'),
    PART_OF: getCssVar('--purple'),
  };
}

/** 初始化 vis-network 实例 */
function initNetwork() {
  if (!containerRef.value) return;

  const options: Options = {
    nodes: {
      shape: 'dot',
      size: 16,
      // 节点 label 显示在节点下方（直接落在画布背景上），必须用深色 + 白描边才能在浅色背景上清晰可读
      font: { size: 13, color: '#1f2937', strokeWidth: 3, strokeColor: '#ffffff', face: 'system-ui' },
      borderWidth: 2,
      shadow: { enabled: true, size: 6, x: 0, y: 2 },
    },
    edges: {
      width: 2,
      // 边 label 叠在连线之上，需要深色文字 + 白描边避免与连线混淆
      font: { size: 11, color: '#475569', strokeWidth: 2, strokeColor: '#ffffff', face: 'system-ui' },
      arrows: { to: { enabled: true, scaleFactor: 0.6 } },
      smooth: { enabled: true, type: 'continuous', roundness: 0.5 },
      shadow: { enabled: false },
    },
    physics: {
      enabled: true,
      solver: 'forceAtlas2Based',
      forceAtlas2Based: {
        gravitationalConstant: -50,
        centralGravity: 0.01,
        springLength: 120,
        springConstant: 0.05,
        damping: 0.4,
        avoidOverlap: 0.5,
      },
      stabilization: {
        enabled: true,
        iterations: 150,
        updateInterval: 25,
        onlyDynamicEdges: false,
        fit: true,
      },
    },
    interaction: {
      hover: true,
      tooltipDelay: 200,
      zoomView: true,
      dragView: true,
      dragNodes: true,
      navigationButtons: false,
      keyboard: false,
    },
  };

  network = new Network(containerRef.value, { nodes: nodesDataSet, edges: edgesDataSet }, options);

  // 事件绑定
  network.on('click', (params: any) => {
    if (params.nodes.length > 0) {
      emit('nodeClick', params.nodes[0]);
    } else if (params.edges.length > 0) {
      emit('edgeClick', params.edges[0]);
    } else {
      // 点击空白区域 → 重置高亮，避免高亮状态卡住无法退出
      resetHighlight();
    }
  });

  network.on('doubleClick', (params: any) => {
    if (params.nodes.length > 0) {
      emit('nodeDoubleClick', params.nodes[0]);
    }
  });
}

/** 将外部数据转换为 vis-network 节点格式 */
function syncNodes(nodes: GraphNode[]) {
  nodesDataSet.clear();
  const typeColors = getTypeColors();
  const formatted: GraphNode[] = nodes.map(n => {
    const colors = typeColors[n.memoryType || 'active'] || typeColors.active;
    return {
      ...n,
      label: n.preview ? n.preview.slice(0, 20) : n.label || String(n.id).slice(0, 8),
      title: `${n.memoryType || 'unknown'}: ${n.preview || ''}`,
      color: {
        background: colors.bg,
        border: colors.border,
        highlight: { background: colors.bg, border: colors.border },
        hover: { background: colors.bg, border: colors.border },
      },
    };
  });
  nodesDataSet.update(formatted);
}

/** 将外部数据转换为 vis-network 边格式 */
function syncEdges(edges: GraphEdge[]) {
  edgesDataSet.clear();
  const edgeColors = getEdgeColors();
  const formatted: GraphEdge[] = edges.map(e => {
    const color = edgeColors[e.relationType || 'RELATED_TO'] || edgeColors.RELATED_TO;
    // 无向关系（RELATED_TO）不显示箭头
    const isDirected = e.relationType !== 'RELATED_TO';
    return {
      ...e,
      width: Math.max(1, (e.strength || 0.5) * 4),
      color: { color, highlight: color, hover: color, opacity: 0.8 },
      arrows: isDirected ? { to: { enabled: true, scaleFactor: 0.6 } } : { to: { enabled: false } },
      title: `${e.relationType} (强度: ${(e.strength || 0).toFixed(2)})`,
    };
  });
  edgesDataSet.update(formatted);
}

/** 高亮节点及其邻居，其余变暗 */
function highlightNode(nodeId: string) {
  if (!network) return;
  const connectedNodes = network.getConnectedNodes(nodeId) as string[];
  const allNodes = nodesDataSet.get();
  const allEdges = edgesDataSet.get();

  const dimmedNodes = allNodes.map(n => {
    if (n.id === nodeId || connectedNodes.includes(n.id as string)) {
      return { ...n, opacity: 1 };
    }
    return { ...n, opacity: 0.2 };
  });
  nodesDataSet.update(dimmedNodes);

  const dimmedEdges = allEdges.map(e => {
    if (e.from === nodeId || e.to === nodeId) {
      return { ...e, opacity: 1 };
    }
    return { ...e, opacity: 0.1 };
  });
  edgesDataSet.update(dimmedEdges);
}

/** 重置高亮（恢复所有节点和边的不透明度） */
function resetHighlight() {
  if (!network) return;
  const allNodes = nodesDataSet.get();
  const allEdges = edgesDataSet.get();
  nodesDataSet.update(allNodes.map(n => ({ ...n, opacity: 1 })));
  edgesDataSet.update(allEdges.map(e => ({ ...e, opacity: 0.8 })));
}

/** 适配视图到所有节点 */
function fitView() {
  if (network) network.fit({ animation: { duration: 500, easingFunction: 'easeInOutQuad' } });
}

// 监听数据变化
watch(() => props.nodes, (newNodes) => {
  syncNodes(newNodes);
}, { deep: true });

watch(() => props.edges, (newEdges) => {
  syncEdges(newEdges);
}, { deep: true });

onMounted(async () => {
  await nextTick();
  initNetwork();
  syncNodes(props.nodes);
  syncEdges(props.edges);
});

onBeforeUnmount(() => {
  if (network) {
    network.destroy();
    network = null;
  }
});

// 暴露方法给父组件
defineExpose({
  highlightNode,
  resetHighlight,
  fitView,
});
</script>

<template>
  <div class="graph-canvas-wrapper">
    <div v-if="loading" class="graph-loading-overlay">
      <div class="spinner"></div>
      <span>渲染图谱中...</span>
    </div>
    <div ref="containerRef" class="graph-canvas-container"></div>
    <div v-if="nodes.length > 300" class="graph-perf-warning">
      节点数较多 ({{ nodes.length }})，建议筛选后渲染以保证流畅度
    </div>
  </div>
</template>

<style scoped>
.graph-canvas-wrapper {
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 500px;
}

.graph-canvas-container {
  width: 100%;
  height: 100%;
  min-height: 500px;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--panel);
}

.graph-loading-overlay {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  color: var(--text-3);
  z-index: 10;
}

.spinner {
  width: 32px;
  height: 32px;
  border: 3px solid var(--border);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

/* 性能提示：琥珀警示语言（warn-bg / warn 令牌，主题自适应） */
.graph-perf-warning {
  position: absolute;
  top: 12px;
  left: 50%;
  transform: translateX(-50%);
  padding: 6px 12px;
  background: var(--warn-bg);
  color: var(--warn);
  border-radius: var(--r-sm);
  font-size: var(--fs-sm);
  white-space: nowrap;
  z-index: 10;
}
</style>
