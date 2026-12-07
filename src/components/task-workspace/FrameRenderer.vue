<script setup lang="ts">
/**
 * FrameRenderer — 一张图纸（单帧渲染）
 *
 * 职责：
 * 1. 渲染单帧的完整内容：图纸头 + 图块网格 + 图注 + 图签
 * 2. 从 taskWorkspaceWidgetRegistry 动态获取 Widget 组件并按 colSpan 布局
 * 3. 暴露「动作按钮点击」「标记完成」「重新生成」事件给父级
 *
 * 设计隐喻（一页交付内容 / 图纸）：
 * - 图纸头：图标框 + 页名 + `P 03` 页码签 + 重构签 + 出稿时间（mono）
 * - 图身：12 栅格，图块间距 10px；图块内部样式一律不动，由各 Widget 自己负责
 * - 图注：Agent 说明，前缀 mono `NOTE`，上方一条虚线
 * - 图签：本页可点的动作（`.act`，primary 用浅底强调）+ 分隔 + 标记完成 / 重新生成
 *
 * 边界：
 * - 每页是连续任务的一次阶段性交付，不是「原始需求的第 N 版」——所以页码签写 P 03
 * - 只读导出模式下隐藏动作区与图签（静态快照无交互意义）
 * - 未知 WidgetType 显示占位提示，避免整页渲染崩溃
 */
import { computed } from 'vue';
import type { Frame, CardAction } from '../../task-workspace/types';
import { taskWorkspaceWidgetRegistry } from '../../task-workspace/widget-registry';

defineOptions({ name: 'FrameRenderer' });

const props = withDefaults(defineProps<{
  /** 当前要渲染的帧 */
  frame: Frame;
  /** 是否为当前帧（最新帧），仅当前帧显示「标记完成 / 重新生成」 */
  isCurrent: boolean;
  /** 是否正在生成中（loading 态） */
  loading?: boolean;
  /** 任务是否已完成（完成后禁用所有交互按钮） */
  taskCompleted?: boolean;
  /**
   * 只读导出模式：隐藏动作签与图签
   *
   * 导出为 PDF 等静态快照时，交互按钮无意义。
   * 默认 false，不影响 Task Workbench 现有行为。
   */
  readonly?: boolean;
}>(), {
  loading: false,
  taskCompleted: false,
  readonly: false,
});

const emit = defineEmits<{
  /** 按钮点击事件 */
  (e: 'action-click', actionId: string): void;
  /** 重新生成当前帧 */
  (e: 'rebuild'): void;
  /** 标记任务完成 */
  (e: 'complete'): void;
}>();

/** 动作是否禁用（生成中或任务已完成） */
const actionsDisabled = computed(() => props.loading || props.taskCompleted);

/** 是否显示图签（只读模式下整块隐藏） */
const showSign = computed(() => !props.readonly);

/** 是否显示动作按钮（只读模式或本帧没有动作时不显示） */
const showActions = computed(() => !props.readonly && (props.frame.actions?.length ?? 0) > 0);

/** 两位补零（页码签统一宽度） */
function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** 出图时间：`MM/DD HH:MM`，时间戳非法时返回空串 */
function formatStamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** 处理按钮点击 */
function handleAction(action: CardAction) {
  if (actionsDisabled.value) return;
  emit('action-click', action.id);
}

/** 处理重新生成 */
function handleRebuild() {
  if (actionsDisabled.value) return;
  emit('rebuild');
}

/** 处理标记任务完成 */
function handleComplete() {
  if (actionsDisabled.value) return;
  emit('complete');
}

/** 获取 Widget 组件，未知类型返回 null */
function getWidgetComponent(type: string) {
  return taskWorkspaceWidgetRegistry.get(type);
}

/** 计算 colSpan 对应的栅格跨度（1-12，缺省整行） */
function colSpanStyle(colSpan?: number) {
  const span = Math.max(1, Math.min(12, colSpan ?? 12));
  return { gridColumn: `span ${span}` };
}
</script>

<template>
  <article class="sheet">
    <!-- 图纸头 -->
    <header class="sheet-head">
      <span class="sheet-icon">{{ frame.icon || '▤' }}</span>
      <div class="sheet-head-main">
        <div class="sheet-title-row">
          <h3 class="sheet-title">{{ frame.title || '未命名图纸' }}</h3>
          <span class="rev-tag">P {{ pad2(frame.index) }}</span>
          <span v-if="frame.isRebuilt" class="rev-tag rebuilt" title="此帧基于当前 State 重新生成">重构</span>
          <span class="sheet-time">{{ formatStamp(frame.createdAt) }}</span>
        </div>
        <p v-if="frame.subtitle" class="sheet-sub">{{ frame.subtitle }}</p>
      </div>
    </header>

    <!-- 图身：12 栅格 -->
    <div class="grid">
      <div
        v-for="(widget, idx) in frame.widgets"
        :key="idx + '-' + widget.type"
        class="cell"
        :style="colSpanStyle(widget.colSpan)"
      >
        <!-- 图块标题（可选） -->
        <div v-if="widget.title" class="cell-title">{{ widget.title }}</div>
        <!-- 动态渲染 Widget -->
        <component
          v-if="getWidgetComponent(widget.type)"
          :is="getWidgetComponent(widget.type)"
          v-bind="widget.data"
        />
        <!-- 未知 Widget 类型占位 -->
        <div v-else class="cell-unknown">
          未知 Widget 类型：<code>{{ widget.type }}</code>
        </div>
      </div>
    </div>

    <!-- 图注：Agent 说明 -->
    <div v-if="frame.agentNote" class="agent-note">
      <span class="an-key">NOTE</span>
      <p>{{ frame.agentNote }}</p>
    </div>

    <!-- 图签：动作 + 标记完成 / 重新生成 -->
    <footer v-if="showSign" class="sign">
      <span class="sign-key">SIGN</span>

      <template v-if="showActions">
        <button
          v-for="action in frame.actions"
          :key="action.id"
          class="act"
          :class="{
            primary: action.variant === 'primary',
            danger: action.variant === 'danger',
          }"
          :disabled="actionsDisabled"
          @click="handleAction(action)"
        >
          <span v-if="action.icon" class="act-icon">{{ action.icon }}</span>
          <span>{{ action.label }}</span>
        </button>
        <span class="sign-sep"></span>
      </template>

      <!-- 标记完成 / 重新生成：仅当前帧可用 -->
      <template v-if="isCurrent">
        <button
          class="sign-tool"
          :disabled="actionsDisabled"
          title="标记此工单完成"
          @click="handleComplete"
        >
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 12.5 9.5 18 20 6.5" /></svg>
          标记完成
        </button>
        <button
          class="sign-tool"
          :disabled="actionsDisabled"
          title="基于当前工序重绘这一页"
          @click="handleRebuild"
        >
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7v6h6" /><path d="M3.5 13a9 9 0 1 0 2.6-8" /></svg>
          重新生成
        </button>
      </template>
    </footer>
  </article>
</template>

<style scoped>
.sheet {
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--panel);
  overflow: hidden;
}

/* ===== 图纸头 ===== */
.sheet-head {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 12px 14px 10px;
  border-bottom: 1px dashed var(--border-soft);
}

.sheet-icon {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  flex: none;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--panel-2);
  font-size: 14px;
  line-height: 1;
}

.sheet-head-main {
  min-width: 0;
  flex: 1;
}

.sheet-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.sheet-title {
  font-size: 14px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text);
  margin: 0;
}

.sheet-sub {
  margin-top: 3px;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--text-2);
}

/* 页码签 */
.rev-tag {
  display: inline-flex;
  align-items: center;
  height: 16px;
  padding: 0 5px;
  border: 1px solid var(--border);
  border-radius: 3px;
  background: var(--panel-2);
  font-family: var(--mono);
  font-size: 9.5px;
  letter-spacing: 0.06em;
  color: var(--text-3);
}

/* 重构签：用警告色区分，说明这一页是按当前工序重绘的 */
.rev-tag.rebuilt {
  color: var(--warn);
  border-color: color-mix(in srgb, var(--warn) 40%, transparent);
  background: var(--warn-bg);
}

.sheet-time {
  margin-left: auto;
  flex: none;
  font-family: var(--mono);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  color: var(--text-3);
}

/* ===== 图身 ===== */
.grid {
  display: grid;
  grid-template-columns: repeat(12, minmax(0, 1fr));
  gap: 10px;
  padding: 12px 14px;
}

.cell {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

/* 图块标题：mono 小标，弱于图名 */
.cell-title {
  font-family: var(--mono);
  font-size: 9.5px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--text-3);
}

.cell-unknown {
  padding: 12px;
  border: 1px dashed var(--error-border);
  border-radius: var(--r-sm);
  background: var(--danger-soft);
  color: var(--danger);
  font-size: 11px;
}

.cell-unknown code {
  font-family: var(--mono);
  font-size: 10px;
}

/* ===== 图注 ===== */
.agent-note {
  display: flex;
  gap: 7px;
  margin: 0 14px;
  padding: 9px 0 10px;
  border-top: 1px dashed var(--border-soft);
}

.an-key {
  flex: none;
  font-family: var(--mono);
  font-size: 9.5px;
  letter-spacing: 0.1em;
  color: var(--text-3);
  padding-top: 1px;
}

.agent-note p {
  font-size: 11px;
  line-height: 1.7;
  color: var(--text-2);
  margin: 0;
}

/* ===== 图签 ===== */
.sign {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  padding: 9px 14px 11px;
  border-top: 1px solid var(--border-soft);
}

.sign-key {
  font-family: var(--mono);
  font-size: 9.5px;
  letter-spacing: 0.1em;
  color: var(--text-3);
  margin-right: 2px;
}

/* 动作按钮 */
.act {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--panel);
  color: var(--text-2);
  font-family: inherit;
  font-size: 11px;
  cursor: pointer;
  transition: border-color 0.12s, color 0.12s, background 0.12s;
}

.act:hover:not(:disabled) {
  border-color: var(--text-3);
  color: var(--text);
}

.act:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* primary 用浅底强调，不做实心（实心强调只留给发送 / 创建） */
.act.primary {
  border-color: rgba(var(--accent-rgb), 0.45);
  color: var(--accent);
  background: var(--accent-soft);
}

.act.danger {
  color: var(--danger);
  border-color: var(--error-border);
}

.act-icon {
  line-height: 1;
}

/* 把动作与工具按钮分开 */
.sign-sep {
  flex: 1;
  min-width: 0;
}

/* 工具按钮：虚线描边，弱于动作按钮 */
.sign-tool {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 6px;
  border: 1px dashed var(--border);
  border-radius: 4px;
  background: transparent;
  color: var(--text-3);
  font-family: var(--mono);
  font-size: 10px;
  cursor: pointer;
  transition: border-color 0.12s, color 0.12s;
}

.sign-tool:hover:not(:disabled) {
  border-color: var(--text-3);
  color: var(--text-2);
}

.sign-tool:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* 窄屏：图块退化为单列堆叠 */
@media (max-width: 720px) {
  .grid {
    grid-template-columns: 1fr;
  }

  .cell {
    grid-column: span 1 !important;
  }
}
</style>
