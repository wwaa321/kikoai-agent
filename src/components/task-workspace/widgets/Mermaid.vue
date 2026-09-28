<script setup lang="ts">
/**
 * Mermaid Widget — Mermaid 图表渲染
 *
 * Task Workspace 展示型 Widget，渲染 Agent 生成的 mermaid 源码。
 * 与 Diagram（vis-network 节点-边图）互补：
 * - Diagram：简单结构拆解/思维导图（可拖拽交互）
 * - Mermaid：业务流程（泳道/判断/并行）、时序图、状态图、ER 图等需要形状语义的图
 *
 * 实现要点：
 * - mermaid ~2MB，采用动态 import 懒加载：仅首次渲染该 widget 时才加载，不进主 bundle
 * - securityLevel: 'strict'（默认）：SVG 消毒防注入，符合纯展示 widget 哲学
 * - 主题跟随：mermaid SVG 不消费 CSS 变量，通过 MutationObserver 监听 html 根元素
 *   data-theme 属性变化，主题切换时用新主题重新渲染
 * - 错误降级：Agent 生成的源码可能有语法错误，渲染失败时显示错误提示 + 原始源码，
 *   方便用户复制修正（不阻塞整帧渲染）
 */
import { ref, watch, onMounted, onBeforeUnmount } from 'vue';

defineOptions({ name: 'Mermaid' });

const props = withDefaults(defineProps<{
  /** mermaid 源码（不含 markdown 代码块包裹） */
  chart: string;
}>(), {
  chart: '',
});

/** 渲染容器引用 */
const containerRef = ref<HTMLElement | null>(null);
/** 渲染错误信息（非空时降级显示源码） */
const renderError = ref('');
/** 是否正在渲染（首次懒加载 mermaid 有延迟，显示占位） */
const rendering = ref(true);

/** 渲染序号，用于生成唯一图表 id（mermaid 要求） */
let renderSeq = 0;

/** 当前是否浅色主题（阶段0：改为读取 html[data-theme] 属性，原 light-theme class 机制已废弃） */
function isLightTheme(): boolean {
  return document.documentElement.getAttribute('data-theme') !== 'dark';
}

/** 懒加载 mermaid 并渲染（语法错误时降级显示源码） */
async function renderChart(): Promise<void> {
  if (!props.chart) {
    rendering.value = false;
    return;
  }
  renderError.value = '';
  rendering.value = true;
  try {
    // 动态 import：mermaid 仅在首次渲染 Mermaid widget 时加载，不进主 bundle
    const mermaid = (await import('mermaid')).default;
    mermaid.initialize({
      startOnLoad: false,
      // strict 模式对 SVG 消毒，防注入；纯展示 widget，禁用交互
      securityLevel: 'strict',
      theme: isLightTheme() ? 'default' : 'dark',
    });
    renderSeq++;
    const chartId = `tw-mermaid-${renderSeq}`;
    const { svg } = await mermaid.render(chartId, props.chart);
    if (containerRef.value) {
      containerRef.value.innerHTML = svg;
    }
    // mermaid 渲染失败时可能在 body 留下临时错误元素（社区已知问题），防御性清理
    const orphan = document.getElementById(`d${chartId}`);
    if (orphan) orphan.remove();
  } catch (err: any) {
    // 语法错误：降级显示原始源码，方便用户复制修正
    console.error('[Mermaid Widget] 渲染失败:', err);
    renderError.value = err?.message || String(err);
  } finally {
    rendering.value = false;
  }
}

/** 主题切换观察器（mermaid SVG 不消费 CSS 变量，需换主题重渲染） */
let themeObserver: MutationObserver | null = null;

onMounted(() => {
  renderChart();
  // 监听 <html> data-theme 属性变化（主题切换），变化时用新主题重渲染
  themeObserver = new MutationObserver(() => {
    renderChart();
  });
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
  });
});

/** 源码变化时重新渲染（帧数据更新场景） */
watch(() => props.chart, () => {
  renderChart();
});

onBeforeUnmount(() => {
  themeObserver?.disconnect();
  themeObserver = null;
});
</script>

<template>
  <div class="tw-mermaid">
    <!-- 空数据占位 -->
    <div v-if="!props.chart" class="mm-empty">暂无图表数据</div>

    <!-- 渲染失败：降级显示错误提示 + 原始源码 -->
    <div v-else-if="renderError" class="mm-error">
      <div class="mm-error-tip">图表渲染失败（mermaid 语法错误）：{{ renderError }}</div>
      <pre class="mm-source">{{ props.chart }}</pre>
    </div>

    <!-- 正常渲染容器 -->
    <template v-else>
      <div v-if="rendering" class="mm-loading">图表渲染中…</div>
      <div v-show="!rendering" ref="containerRef" class="mm-container"></div>
    </template>
  </div>
</template>

<style scoped>
.tw-mermaid {
  width: 100%;
}

/* 渲染容器：横向可滚动（宽图不压缩变形） */
.mm-container {
  width: 100%;
  overflow-x: auto;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--panel);
  padding: 12px;
}

/* mermaid 注入的 SVG（非 scoped 渲染内容，必须用 :deep() 穿透） */
.mm-container :deep(svg) {
  max-width: 100%;
  height: auto;
  display: block;
  margin: 0 auto;
}

.mm-loading,
.mm-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 160px;
  color: var(--text-2);
  font-size: var(--fs-base);
  border: 1px dashed var(--border);
  border-radius: var(--radius-md);
}

/* 错误降级样式 */
.mm-error {
  border: 1px solid var(--error-border);
  border-radius: var(--radius-md);
  background: var(--error-bg);
  padding: 12px;
}

.mm-error-tip {
  font-size: var(--fs-sm);
  color: var(--error);
  line-height: 1.5;
  word-break: break-word;
}

/* 原始源码展示（浅色代码块，深色文字保证可读） */
.mm-source {
  margin: 8px 0 0;
  padding: 10px;
  font-size: var(--fs-sm);
  color: var(--text);
  background: var(--chip-bg);
  border-radius: var(--radius-md);
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 260px;
  overflow-y: auto;
}
</style>
