<script setup lang="ts">
/**
 * FrameRenderer — 帧渲染器
 *
 * 职责：
 * 1. 渲染单帧的完整界面：标题区 + Widget 网格 + 动作按钮区
 * 2. 从 taskWorkspaceWidgetRegistry 动态获取 Widget 组件并按 colSpan 布局
 * 3. 暴露「重新生成当前帧」按钮和「按钮点击」事件给父级
 *
 * 设计要点：
 * - Widget 通过 <component :is> 动态渲染，data 透传
 * - colSpan 缺省 12（整行），1-12 对应 12 栅格
 * - 未知 WidgetType 显示占位提示，避免整帧渲染崩溃
 * - isRebuilt 帧在标题区显示「重构」标记
 */
import { computed } from 'vue';
import type { Frame, CardAction } from '../../task-workspace/types';
import { taskWorkspaceWidgetRegistry } from '../../task-workspace/widget-registry';

defineOptions({ name: 'FrameRenderer' });

const props = withDefaults(defineProps<{
  /** 当前要渲染的帧 */
  frame: Frame;
  /** 是否为当前帧（最新帧），仅当前帧显示「重新生成」按钮 */
  isCurrent: boolean;
  /** 是否正在生成中（loading 态） */
  loading?: boolean;
  /** 任务是否已完成（完成后禁用所有交互按钮） */
  taskCompleted?: boolean;
  /**
   * 只读导出模式：隐藏 actions 按钮区与底部操作栏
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

/** 帧标题区是否显示（无 title 且无 subtitle 且无 icon 时隐藏） */
const hasHeader = computed(() => {
  return !!(props.frame.title || props.frame.subtitle || props.frame.icon);
});

/** 处理按钮点击 */
function handleAction(action: CardAction) {
  if (props.loading || props.taskCompleted) return;
  emit('action-click', action.id);
}

/** 处理重新生成 */
function handleRebuild() {
  if (props.loading || props.taskCompleted) return;
  emit('rebuild');
}

/** 处理标记任务完成 */
function handleComplete() {
  if (props.loading || props.taskCompleted) return;
  emit('complete');
}

/** 获取 Widget 组件，未知类型返回 null */
function getWidgetComponent(type: string) {
  return taskWorkspaceWidgetRegistry.get(type);
}

/** 计算 colSpan 对应的栅格百分比宽度 */
function colSpanStyle(colSpan?: number) {
  const span = Math.max(1, Math.min(12, colSpan ?? 12));
  // 12 栅格，gap 由父级 grid 控制
  return { gridColumn: `span ${span}` };
}
</script>

<template>
  <div class="tw-frame" :class="{ 'is-rebuilt': frame.isRebuilt }">
    <!-- 标题区 -->
    <header v-if="hasHeader" class="fr-header">
      <div class="fr-title-line">
        <span v-if="frame.icon" class="fr-icon">{{ frame.icon }}</span>
        <h3 class="fr-title">{{ frame.title }}</h3>
        <span v-if="frame.isRebuilt" class="fr-rebuilt-tag" title="此帧基于当前 State 重新生成">重构</span>
      </div>
      <p v-if="frame.subtitle" class="fr-subtitle">{{ frame.subtitle }}</p>
    </header>

    <!-- Widget 网格区：12 栅格布局 -->
    <div class="fr-widgets">
      <div
        v-for="(widget, idx) in frame.widgets"
        :key="idx + '-' + widget.type"
        class="fr-widget-cell"
        :style="colSpanStyle(widget.colSpan)"
      >
        <!-- Widget 标题（可选） -->
        <div v-if="widget.title" class="fr-widget-title">{{ widget.title }}</div>
        <!-- 动态渲染 Widget -->
        <component
          v-if="getWidgetComponent(widget.type)"
          :is="getWidgetComponent(widget.type)"
          v-bind="widget.data"
        />
        <!-- 未知 Widget 类型占位 -->
        <div v-else class="fr-widget-unknown">
          未知 Widget 类型：<code>{{ widget.type }}</code>
        </div>
      </div>
    </div>

    <!-- Agent 文字补充说明 -->
    <div v-if="frame.agentNote" class="fr-agent-note">
      <span class="fr-note-label">Agent 说明：</span>
      <span class="fr-note-text">{{ frame.agentNote }}</span>
    </div>

    <!-- 动作按钮区（只读导出模式下隐藏：静态快照无交互意义） -->
    <footer v-if="!readonly && frame.actions && frame.actions.length > 0" class="fr-actions">
      <button
        v-for="action in frame.actions"
        :key="action.id"
        class="fr-action-btn"
        :class="`variant-${action.variant || 'default'}`"
        :disabled="loading || taskCompleted"
        @click="handleAction(action)"
      >
        <span v-if="action.icon" class="fr-action-icon">{{ action.icon }}</span>
        <span>{{ action.label }}</span>
      </button>
    </footer>

    <!-- 帧底部操作栏：仅当前帧显示控制按钮（只读导出模式下隐藏） -->
    <div v-if="!readonly && isCurrent" class="fr-footer">
      <button
        class="fr-complete-btn"
        :disabled="loading || taskCompleted"
        @click="handleComplete"
        title="标记此任务为已完成"
      >
        <span>✓</span> 标记任务完成
      </button>
      <button
        class="fr-rebuild-btn"
        :disabled="loading || taskCompleted"
        @click="handleRebuild"
        title="基于当前 State 重新生成此帧"
      >
        <span>↻</span> 重新生成当前帧
      </button>
    </div>
  </div>
</template>

<style scoped>
.tw-frame {
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 16px;
  transition: border-color 0.2s;
}

.tw-frame.is-rebuilt {
  border-color: var(--accent);
  border-style: dashed;
}

/* 标题区 */
.fr-header {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.fr-title-line {
  display: flex;
  align-items: center;
  gap: 8px;
}

.fr-icon {
  font-size: var(--fs-2xl);
  line-height: 1;
}

.fr-title {
  font-size: var(--fs-xl);
  font-weight: 600;
  color: var(--text);
  margin: 0;
  line-height: 1.3;
}

.fr-rebuilt-tag {
  font-size: var(--fs-sm);
  padding: 2px 8px;
  border-radius: var(--radius-lg);
  background: rgba(245, 158, 11, 0.15);
  color: var(--warn);
  border: 1px solid rgba(245, 158, 11, 0.3);
}

.fr-subtitle {
  font-size: var(--fs-base);
  color: var(--text-2);
  margin: 0;
  line-height: 1.5;
}

/* Widget 网格：12 栅格 */
.fr-widgets {
  display: grid;
  grid-template-columns: repeat(12, 1fr);
  gap: 16px;
}

.fr-widget-cell {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0; /* 防止 grid 溢出 */
}

.fr-widget-title {
  font-size: var(--fs-base);
  font-weight: 600;
  color: var(--text-2);
  text-transform: uppercase;
  letter-spacing: 0.5px;
}

.fr-widget-unknown {
  padding: 16px;
  background: rgba(239, 68, 68, 0.08);
  border: 1px dashed rgba(239, 68, 68, 0.4);
  border-radius: var(--radius-md);
  color: var(--danger);
  font-size: var(--fs-base);
}

.fr-widget-unknown code {
  font-family: monospace;
  background: rgba(239, 68, 68, 0.1);
  padding: 2px 6px;
  border-radius: var(--radius-sm);
}

/* Agent 说明 */
.fr-agent-note {
  padding: 12px 14px;
  background: var(--bg-secondary, rgba(0, 0, 0, 0.04));
  border-left: 3px solid var(--accent);
  border-radius: var(--radius-sm);
  font-size: var(--fs-base);
  line-height: 1.6;
  color: var(--text);
}

.fr-note-label {
  font-weight: 600;
  color: var(--text-2);
}

/* 动作按钮区 */
.fr-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--border);
}

.fr-action-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 8px 14px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background: var(--bg-secondary, rgba(255, 255, 255, 0.04));
  color: var(--text);
  font-size: var(--fs-base);
  cursor: pointer;
  transition: all 0.15s;
}

.fr-action-btn:hover:not(:disabled) {
  border-color: var(--accent);
  background: rgba(59, 130, 246, 0.08);
}

.fr-action-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.fr-action-btn.variant-primary {
  background: var(--accent);
  color: #fff;
  border-color: var(--accent);
}

.fr-action-btn.variant-primary:hover:not(:disabled) {
  filter: brightness(1.1);
}

.fr-action-btn.variant-danger {
  border-color: rgba(239, 68, 68, 0.4);
  color: var(--danger);
}

.fr-action-btn.variant-danger:hover:not(:disabled) {
  background: rgba(239, 68, 68, 0.08);
}

.fr-action-icon {
  font-size: var(--fs-md);
  line-height: 1;
}

/* 底部操作栏 */
.fr-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px dashed var(--border);
}

/* 标记任务完成按钮 */
.fr-complete-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border-radius: var(--radius-md);
  border: 1px solid rgba(34, 197, 94, 0.3);
  background: transparent;
  color: var(--ok);
  font-size: var(--fs-sm);
  cursor: pointer;
  transition: all 0.15s;
}

.fr-complete-btn:hover:not(:disabled) {
  background: rgba(34, 197, 94, 0.08);
  border-color: var(--ok);
}

.fr-complete-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.fr-rebuild-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background: transparent;
  color: var(--text-2);
  font-size: var(--fs-sm);
  cursor: pointer;
  transition: all 0.15s;
}

.fr-rebuild-btn:hover:not(:disabled) {
  color: var(--accent);
  border-color: var(--accent);
}

.fr-rebuild-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* 窄屏：Widget 网格退化为单列堆叠 */
@media (max-width: 720px) {
  .fr-widgets {
    grid-template-columns: 1fr;
  }

  .fr-widget-cell {
    grid-column: span 1 !important;
  }
}
</style>
