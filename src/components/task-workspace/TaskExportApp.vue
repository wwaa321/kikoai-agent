<script setup lang="ts">
/**
 * TaskExportApp — 任务导出页
 *
 * 职责：
 * 1. 通过现有 IPC 拉取 Task / TaskState / Frame[]，渲染完整任务快照
 * 2. 复用 FrameRenderer + 全部 Widget 组件渲染所有帧（只读模式，隐藏交互按钮）
 * 3. 强制亮色主题并提供打印样式，供主进程 printToPDF 使用
 * 4. 渲染就绪握手：图片 / Mermaid / Canvas 全部完成后通知主进程再打印
 *
 * 设计要点：
 * - 与主应用共享同一份 preload 与构建产物，通过 ?mode=task-export&taskId=xxx 进入
 * - 不在主进程重写任何 Widget 渲染逻辑，保证单一事实来源
 * - 必须显式注册 Widget（导出页不经过 TaskWorkspace 的初始化路径）
 *
 * 详见：docs/task-workspace-export-design.md
 */
import { ref, computed, onMounted, nextTick } from 'vue';
import type { Frame, Task, TaskState } from '../../task-workspace/types';
import FrameRenderer from './FrameRenderer.vue';
import { registerTaskWorkspaceWidgets } from './widgets';

/**
 * 注册 12 个 Widget 组件（幂等）
 *
 * 这一步必不可少：FrameRenderer 通过 taskWorkspaceWidgetRegistry 动态解析组件，
 * 而注册是副作用函数，正常路径由 TaskWorkspace.vue 的 onMounted 触发。
 * 导出页不经过 TaskWorkspace，若不在此显式注册，registry 为空，
 * 所有 Widget 都会退回「未知 Widget 类型」占位（已实测踩过此坑）。
 */
registerTaskWorkspaceWidgets();

const props = withDefaults(defineProps<{
  /** 待导出的任务 ID（由入口从 URL 查询参数解析后传入） */
  taskId?: string;
}>(), {
  taskId: '',
});

/** 是否加载中 */
const loading = ref(true);
/** 错误信息（非空时整页显示错误态） */
const errorMsg = ref('');
/** 任务元数据 */
const task = ref<Task | null>(null);
/** 任务状态 */
const state = ref<TaskState | null>(null);
/** 帧列表（按 index 升序） */
const frames = ref<Frame[]>([]);
/** 导出时间（页面加载时定格，保证页脚与实际导出时刻一致） */
const exportedAt = ref('');

/** 任务状态中文标签 */
const STATUS_LABELS: Record<string, string> = {
  active: '进行中',
  completed: '已完成',
  archived: '已归档',
};

/** 状态标签（模板使用） */
const statusLabel = computed(() => {
  const status = task.value?.status;
  return status ? (STATUS_LABELS[status] || status) : '';
});

/** 格式化时间为本地可读字符串 */
function formatTime(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
    + `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 短延时工具 */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 轮询等待条件成立
 *
 * @param label 日志标签，便于定位是哪一类组件卡住
 * @param predicate 条件判定函数
 * @param timeoutMs 超时上限（超时不阻塞导出，仅告警）
 * @param intervalMs 轮询间隔
 * @returns 是否在超时前满足条件
 */
async function pollUntil(
  label: string,
  predicate: () => boolean,
  timeoutMs: number,
  intervalMs = 120,
): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return true;
    await delay(intervalMs);
  }
  console.warn(`[TaskExport] 等待超时：${label}`);
  return false;
}

/**
 * 等待所有图片加载结束（成功或失败都算结束，避免个别坏图卡死）
 *
 * 自定义协议图片（workspace-image:// / vault-image://）需要主进程异步读盘，
 * 在默认 session 下可用，但耗时不确定，必须等 onload。
 */
async function waitForImages(timeoutMs = 10000): Promise<void> {
  const imgs = Array.from(document.querySelectorAll<HTMLImageElement>('.ex-root img'));
  if (imgs.length === 0) return;
  await Promise.race([
    Promise.all(imgs.map((img) => new Promise<void>((resolve) => {
      if (img.complete) {
        resolve();
        return;
      }
      img.addEventListener('load', () => resolve(), { once: true });
      img.addEventListener('error', () => resolve(), { once: true });
    }))),
    delay(timeoutMs),
  ]);
}

/**
 * 等待所有 Mermaid 图表渲染结束
 *
 * Mermaid 组件首次渲染需要动态 import（约 2MB），耗时明显；
 * 渲染完成的标志：无 .mm-loading，且每个图表已产出 svg / 错误降级 / 空占位。
 */
async function waitForMermaid(timeoutMs = 20000): Promise<void> {
  const roots = Array.from(document.querySelectorAll('.tw-mermaid'));
  if (roots.length === 0) return;
  await pollUntil(
    `Mermaid 渲染（${roots.length} 个）`,
    () => {
      if (document.querySelector('.mm-loading')) return false;
      return roots.every((root) =>
        root.querySelector('.mm-container svg')
        || root.querySelector('.mm-error')
        || root.querySelector('.mm-empty'),
      );
    },
    timeoutMs,
  );
}

/**
 * 等待 ECharts / vis-network 的 Canvas 就绪
 *
 * ECharts 在 mounted 时同步 init，vis-network 通过动画帧绘制；
 * 判定标准：每个图表容器内已出现 canvas 元素，再等一小段稳定期让内容真正栅格化。
 */
async function waitForCanvas(timeoutMs = 15000): Promise<void> {
  const containers = Array.from(document.querySelectorAll('.base-chart, .dm-canvas'));
  if (containers.length === 0) return;
  await pollUntil(
    `Canvas 绘制（${containers.length} 个）`,
    () => containers.every((el) => el.querySelector('canvas') !== null),
    timeoutMs,
  );
  // canvas 元素存在后仍需一帧以上完成实际绘制
  await delay(300);
}

/**
 * 标记渲染就绪并通知主进程
 *
 * 顺序：图片 → Mermaid → Canvas → 双帧等待 → 发送 task-export:ready。
 * 主进程收到信号后才会调用 printToPDF，避免打出空白图表。
 * 详见 docs/task-workspace-export-design.md 第 7.2 节。
 */
async function markReady(): Promise<void> {
  await waitForImages();
  await waitForMermaid();
  await waitForCanvas();
  // 再等两帧，确保画布内容已完成合成
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

  // Phase 1 的页面内标志保留，便于 DevTools 手动检查
  (window as any).__TASK_EXPORT_READY__ = true;
  // 通知主进程可以打印（Phase 3 正式握手信号）
  window.electron?.taskWorkspace?.notifyExportReady?.();
}

/** 拉取任务数据并渲染 */
async function loadExportData(): Promise<void> {
  if (!props.taskId) {
    errorMsg.value = '缺少 taskId 参数，无法导出。';
    loading.value = false;
    return;
  }

  try {
    const [taskData, stateData, frameList] = await Promise.all([
      window.electron.taskWorkspace.getTask(props.taskId),
      window.electron.taskWorkspace.getState(props.taskId),
      window.electron.taskWorkspace.getFrames(props.taskId),
    ]);

    // 任务不存在时直接进入错误态，避免渲染空页面
    if (!taskData) {
      errorMsg.value = `任务「${props.taskId}」不存在或已被删除。`;
      return;
    }

    task.value = taskData as Task;
    state.value = (stateData as TaskState) || null;
    frames.value = (frameList as Frame[]) || [];

    // 同步浏览器标题，便于 PDF 元数据与另存为默认文件名
    document.title = `${task.value.title} — 任务导出`;
  } catch (err) {
    // IPC 异常兜底：显示错误而非白屏
    errorMsg.value = `加载任务数据失败：${err instanceof Error ? err.message : String(err)}`;
  } finally {
    loading.value = false;
    await nextTick();
    if (!errorMsg.value && frames.value.length > 0) {
      await markReady();
    }
  }
}

onMounted(() => {
  // 强制亮色主题：Widget 与图表均从 <html data-theme> 读取主题色，保证打印可读
  document.documentElement.setAttribute('data-theme', 'light');
  // 导出页专属全局样式作用域标记（见下方非 scoped style 块）
  document.documentElement.classList.add('task-export-mode');
  exportedAt.value = formatTime(new Date());
  loadExportData();
});
</script>

<template>
  <div class="ex-root">
    <!-- 加载态 -->
    <div v-if="loading" class="ex-status">正在加载任务数据…</div>

    <!-- 错误态 -->
    <div v-else-if="errorMsg" class="ex-status ex-status-error">{{ errorMsg }}</div>

    <!-- 无帧：无导出内容 -->
    <div v-else-if="frames.length === 0" class="ex-status">该任务暂无帧内容，无法导出。</div>

    <!-- 正常导出内容 -->
    <template v-else>
      <header class="ex-header">
        <h1 class="ex-title">{{ task?.title }}</h1>
        <p v-if="task?.description" class="ex-desc">{{ task.description }}</p>
        <div class="ex-meta">
          <span>状态：{{ statusLabel }}</span>
          <span>帧数：{{ frames.length }}</span>
          <span>导出时间：{{ exportedAt }}</span>
        </div>
      </header>

      <section v-if="state" class="ex-state">
        <h2 class="ex-section-title">任务状态</h2>

        <div v-if="state.completedItems.length > 0" class="ex-state-row">
          <span class="ex-state-label">已完成</span>
          <span v-for="item in state.completedItems" :key="item" class="ex-tag">{{ item }}</span>
        </div>

        <div v-if="state.currentPhase" class="ex-state-row">
          <span class="ex-state-label">当前阶段</span>
          <span class="ex-tag ex-tag-current">{{ state.currentPhase }}</span>
        </div>

        <div v-if="state.pendingItems.length > 0" class="ex-state-row">
          <span class="ex-state-label">待完成</span>
          <span v-for="item in state.pendingItems" :key="item" class="ex-tag">{{ item }}</span>
        </div>

        <p v-if="state.contextSummary" class="ex-summary">{{ state.contextSummary }}</p>
      </section>

      <main class="ex-frames">
        <article
          v-for="(frame, idx) in frames"
          :id="`frame-${idx + 1}`"
          :key="frame.id"
          class="ex-frame"
        >
          <!-- 页码：仅导出文档内标记，打印时保留便于翻阅 -->
          <div class="ex-frame-index">第 {{ idx + 1 }} / {{ frames.length }} 页</div>
          <!-- 只读渲染：隐藏 actions 按钮区与底部操作栏 -->
          <FrameRenderer :frame="frame" :is-current="false" :readonly="true" />
        </article>
      </main>

      <footer class="ex-footer">由 KikoAI Task Workspace 导出 · {{ exportedAt }}</footer>
    </template>
  </div>
</template>

<!-- 全局样式：仅作用于导出页（html.task-export-mode），不影响主应用 -->
<style>
html.task-export-mode,
html.task-export-mode body {
  margin: 0;
  padding: 0;
  background: #ffffff;
}

@media print {
  /* A4 纸面与页边距 */
  @page {
    size: A4;
    margin: 12mm;
  }
}
</style>

<style scoped>
.ex-root {
  max-width: 1120px;
  margin: 0 auto;
  padding: 32px 40px 48px;
  background: #ffffff;
  color: var(--text);
  font-family: var(--sans);
  font-size: var(--fs-base);
  line-height: 1.6;
}

/* 状态页（加载/错误/空） */
.ex-status {
  padding: 80px 0;
  text-align: center;
  color: var(--text-2);
  font-size: var(--fs-lg);
}

.ex-status-error {
  color: var(--danger);
}

/* 头部 */
.ex-header {
  padding-bottom: 20px;
  border-bottom: 1px solid var(--border);
}

.ex-title {
  margin: 0;
  font-size: 26px;
  line-height: 1.3;
  color: var(--text);
}

.ex-desc {
  margin: 10px 0 0;
  color: var(--text-2);
  white-space: pre-wrap;
  word-break: break-word;
}

.ex-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  margin-top: 14px;
  color: var(--text-3);
  font-size: var(--fs-sm);
}

/* State 面板 */
.ex-state {
  margin-top: 24px;
  padding: 16px 18px;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--panel);
}

.ex-section-title {
  margin: 0 0 12px;
  font-size: var(--fs-lg);
  color: var(--text);
}

.ex-state-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
}

.ex-state-label {
  min-width: 64px;
  color: var(--text-2);
  font-size: var(--fs-sm);
}

.ex-tag {
  display: inline-flex;
  align-items: center;
  padding: 2px 10px;
  border-radius: var(--radius-full);
  border: 1px solid var(--border);
  background: var(--chip-bg);
  color: var(--text);
  font-size: var(--fs-sm);
}

.ex-tag-current {
  border-color: var(--accent);
  color: var(--accent);
  background: var(--accent-soft);
}

.ex-summary {
  margin: 8px 0 0;
  color: var(--text-2);
  word-break: break-word;
}

/* 帧列表 */
.ex-frames {
  display: flex;
  flex-direction: column;
  gap: 28px;
  margin-top: 28px;
}

.ex-frame {
  /* 帧整体允许跨页（单帧内容可能很长），但内部 Widget 单元格禁止断裂 */
  break-inside: auto;
}

.ex-frame-index {
  margin-bottom: 8px;
  color: var(--text-3);
  font-size: var(--fs-sm);
  letter-spacing: 0.5px;
}

.ex-footer {
  margin-top: 40px;
  padding-top: 16px;
  border-top: 1px solid var(--border);
  color: var(--text-3);
  font-size: var(--fs-sm);
  text-align: center;
}

/* 打印优化：单帧内的 Widget 尽量不跨页；背景色强制打印 */
@media print {
  .ex-root {
    max-width: none;
    padding: 0;
  }

  /* 图块类名随图纸改版从 .fr-widget-cell 改为 .cell，打印断页规则同步更新 */
  .ex-frame :deep(.cell) {
    break-inside: avoid;
  }

  .ex-header,
  .ex-state {
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }

  /* 帧序号在打印时保留但弱化，避免抢视觉 */
  .ex-frame-index {
    color: #9a978f;
  }
}
</style>
