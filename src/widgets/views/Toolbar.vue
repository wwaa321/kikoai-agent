<script setup lang="ts">
/**
 * Toolbar Widget — 工具栏容器
 *
 * 视图级 Widget，用于视图顶部容纳多个操作按钮。
 * 通过默认插槽接收按钮等子元素，提供统一的视觉容器。
 *
 * 也支持通过 actions prop 声明式配置按钮列表。
 * flat 模式下移除容器样式，适合嵌入到外层栏中。
 */
import type { Component } from 'vue';

export interface ToolbarAction {
  /** 唯一键 */
  id: string;
  /** 按钮文本 */
  label: string;
  /** 按钮类型（影响样式） */
  variant?: 'default' | 'primary' | 'danger';
  /** 图标（emoji 或字符） */
  icon?: string;
  /** 是否禁用 */
  disabled?: boolean;
}

const props = withDefaults(defineProps<{
  /** 声明式按钮列表（与 slot 二选一） */
  actions?: ToolbarAction[];
  /** 左侧标题 */
  title?: string;
  /** 标题图标 */
  titleIcon?: string;
  /** 扁平模式：移除容器 border/background/padding，仅渲染按钮组 */
  flat?: boolean;
}>(), {
  actions: () => [],
  title: '',
  titleIcon: '',
  flat: false,
});

const emit = defineEmits<{
  (e: 'action', id: string): void;
}>();

function onClick(action: ToolbarAction) {
  if (action.disabled) return;
  emit('action', action.id);
}
</script>

<template>
  <div class="widget-toolbar" :class="{ flat: flat }">
    <div v-if="!flat && (title || titleIcon)" class="toolbar-title">
      <span v-if="titleIcon" class="title-icon">{{ titleIcon }}</span>
      <span v-if="title" class="title-text">{{ title }}</span>
    </div>

    <div class="toolbar-actions">
      <!-- 声明式按钮 -->
      <template v-if="actions && actions.length > 0">
        <button
          v-for="action in actions"
          :key="action.id"
          type="button"
          class="toolbar-btn"
          :class="`btn-${action.variant ?? 'default'}`"
          :disabled="action.disabled"
          @click="onClick(action)"
        >
          <span v-if="action.icon" class="btn-icon">{{ action.icon }}</span>
          <span>{{ action.label }}</span>
        </button>
      </template>

      <!-- 插槽式内容 -->
      <slot v-else />
    </div>
  </div>
</template>

<style scoped>
.widget-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 16px;
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  flex-wrap: wrap;
}

/* 扁平模式：融入外层栏，无独立容器样式 */
.widget-toolbar.flat {
  padding: 0;
  background: none;
  border: none;
  border-radius: 0;
  justify-content: flex-end;
}

.toolbar-title {
  display: flex;
  align-items: center;
  gap: 6px;
}

.title-icon {
  font-size: var(--fs-lg);
}

.title-text {
  font-size: var(--fs-md);
  font-weight: 600;
  color: var(--text);
}

.toolbar-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.toolbar-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 6px 12px;
  background: var(--input-bg);
  border: 1px solid var(--input-border);
  border-radius: var(--radius-md);
  color: var(--text);
  font-size: var(--fs-base);
  cursor: pointer;
  transition: all 0.15s;
}

.toolbar-btn:hover:not(:disabled) {
  background: var(--hover-bg);
}

.toolbar-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.btn-primary {
  background: var(--accent);
  color: var(--bg);
  border-color: var(--accent);
}

/* 覆盖 .toolbar-btn:hover 的 background，避免亮色主题下 hover-bg（接近白色）
   与 color: var(--bg)（米白）混淆造成文字"消失"——参考 docs/design-system.md */
.btn-primary:hover:not(:disabled) {
  background: var(--accent);
  opacity: 0.9;
}

.btn-danger {
  border-color: var(--error);
  color: var(--error);
}

.btn-danger:hover:not(:disabled) {
  background: var(--error);
  color: #fff;
}

.btn-icon {
  font-size: var(--fs-md);
}
</style>
