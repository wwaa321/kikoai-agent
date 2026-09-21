<script setup lang="ts">
/**
 * Pagination Widget — 分页器
 *
 * 视图级 Widget，用于列表视图底部。
 * 提供页码导航、总条数显示、每页条数切换。
 *
 * v-model 绑定当前页码（从 1 开始）；page-change 事件触发数据加载
 */
import { computed } from 'vue';

const props = withDefaults(defineProps<{
  /** 当前页码（v-model，从 1 开始） */
  modelValue: number;
  /** 总条数 */
  total: number;
  /** 每页条数 */
  pageSize?: number;
  /** 是否显示每页条数选择器 */
  showSizeSelector?: boolean;
  /** 可选的每页条数 */
  sizeOptions?: number[];
}>(), {
  pageSize: 20,
  showSizeSelector: false,
  sizeOptions: () => [10, 20, 50, 100],
});

const emit = defineEmits<{
  (e: 'update:modelValue', page: number): void;
  (e: 'page-change', page: number): void;
  (e: 'update:pageSize', size: number): void;
}>();

const pageSize = computed(() => props.pageSize ?? 20);
const sizeOptions = computed(() => props.sizeOptions ?? [10, 20, 50, 100]);

/** 总页数 */
const totalPages = computed(() => Math.max(1, Math.ceil(props.total / pageSize.value)));

/** 当前页前后显示的页码 */
const visiblePages = computed(() => {
  const current = props.modelValue;
  const total = totalPages.value;
  const pages: (number | string)[] = [];

  // 始终显示第一页
  pages.push(1);

  if (current - 2 > 2) pages.push('...');

  for (let i = Math.max(2, current - 1); i <= Math.min(total - 1, current + 1); i++) {
    pages.push(i);
  }

  if (current + 2 < total - 1) pages.push('...');

  if (total > 1) pages.push(total);

  return pages;
});

function goTo(page: number | string) {
  if (typeof page === 'string') return;
  if (page < 1 || page > totalPages.value || page === props.modelValue) return;
  emit('update:modelValue', page);
  emit('page-change', page);
}

function prev() {
  if (props.modelValue > 1) goTo(props.modelValue - 1);
}

function next() {
  if (props.modelValue < totalPages.value) goTo(props.modelValue + 1);
}

function onSizeChange(e: Event) {
  const target = e.target as HTMLSelectElement;
  emit('update:pageSize', Number(target.value));
}
</script>

<template>
  <div v-if="total > 0" class="widget-pagination">
    <span class="page-info">共 {{ total }} 条</span>

    <div class="page-nav">
      <button
        class="page-btn"
        type="button"
        :disabled="modelValue <= 1"
        @click="prev"
      >‹</button>

      <button
        v-for="(p, idx) in visiblePages"
        :key="`${p}-${idx}`"
        class="page-num"
        :class="{ active: p === modelValue, ellipsis: p === '...' }"
        type="button"
        :disabled="p === '...'"
        @click="goTo(p)"
      >{{ p }}</button>

      <button
        class="page-btn"
        type="button"
        :disabled="modelValue >= totalPages"
        @click="next"
      >›</button>
    </div>

    <select
      v-if="showSizeSelector"
      class="size-selector"
      :value="pageSize"
      @change="onSizeChange"
    >
      <option v-for="s in sizeOptions" :key="s" :value="s">{{ s }} / 页</option>
    </select>
  </div>
</template>

<style scoped>
.widget-pagination {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 16px;
  padding: 12px 0;
  font-size: var(--fs-base);
  color: var(--muted);
  flex-wrap: wrap;
}

.page-info {
  white-space: nowrap;
}

.page-nav {
  display: flex;
  align-items: center;
  gap: 4px;
}

.page-btn,
.page-num {
  min-width: 28px;
  height: 28px;
  padding: 0 6px;
  background: var(--input-bg);
  border: 1px solid var(--input-border);
  border-radius: var(--radius-sm);
  color: var(--text);
  font-size: var(--fs-sm);
  cursor: pointer;
  transition: all 0.15s;
}

.page-btn:hover:not(:disabled),
.page-num:hover:not(.ellipsis):not(.active) {
  background: var(--hover-bg);
  border-color: var(--accent);
}

.page-btn:disabled,
.page-num.ellipsis {
  opacity: 0.4;
  cursor: default;
}

.page-num.active {
  background: var(--accent);
  color: var(--bg);
  border-color: var(--accent);
  font-weight: 600;
}

.size-selector {
  padding: 4px 8px;
  background: var(--input-bg);
  border: 1px solid var(--input-border);
  border-radius: var(--radius-sm);
  color: var(--text);
  font-size: var(--fs-sm);
  cursor: pointer;
}
</style>
