<script setup lang="ts">
/**
 * MultiSelect Widget — 多选下拉
 *
 * 适配 FieldType: multi-enum
 * 选项来自 field.options，支持 string[] 与 { value, label }[] 两种格式
 * 值为 string[]，通过 checkbox 列表选择，支持全选/清空
 */
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue';
import { ChevronDown } from 'lucide-vue-next';
import type { WidgetProps, WidgetEmits } from '../types';

const props = withDefaults(defineProps<WidgetProps>(), {
  disabled: false,
  placeholder: '',
});
const emit = defineEmits<WidgetEmits>();

/** 标准化选项列表 */
const normalizedOptions = computed(() => {
  if (!props.field.options) return [];
  return props.field.options.map(o =>
    typeof o === 'string' ? { value: o, label: o } : o
  );
});

/** 当前已选值（统一为数组） */
const selected = computed<string[]>(() => {
  if (!props.modelValue) return [];
  if (Array.isArray(props.modelValue)) return props.modelValue as string[];
  return [String(props.modelValue)];
});

/** 下拉展开状态 */
const open = ref(false);
const rootRef = ref<HTMLElement | null>(null);

/** 切换某一项的选中状态 */
function toggle(value: string) {
  const set = new Set(selected.value);
  if (set.has(value)) set.delete(value);
  else set.add(value);
  emit('update:modelValue', Array.from(set));
}

/** 全选 */
function selectAll() {
  const all = normalizedOptions.value.map(o => o.value);
  emit('update:modelValue', all);
}

/** 清空 */
function clearAll() {
  emit('update:modelValue', []);
}

/** 点击外部关闭下拉 */
function onDocumentClick(e: MouseEvent) {
  if (rootRef.value && !rootRef.value.contains(e.target as Node)) {
    open.value = false;
  }
}

onMounted(() => document.addEventListener('click', onDocumentClick));
onBeforeUnmount(() => document.removeEventListener('click', onDocumentClick));

/** 显示文本 */
const displayText = computed(() => {
  const count = selected.value.length;
  if (count === 0) return props.placeholder ?? `请选择${props.field.label}`;
  if (count <= 2) {
    return selected.value
      .map(v => normalizedOptions.value.find(o => o.value === v)?.label ?? v)
      .join('、');
  }
  return `已选 ${count} 项`;
});

watch(() => props.modelValue, () => {/* 触发 displayText 重算 */});
</script>

<template>
  <div class="widget-multi-select" ref="rootRef">
    <button
      class="ms-trigger"
      type="button"
      :disabled="disabled"
      @click="open = !open"
    >
      <span class="ms-text" :class="{ placeholder: selected.length === 0 }">
        {{ displayText }}
      </span>
      <ChevronDown class="ms-arrow" :class="{ open }" :size="14" :stroke-width="1.8" aria-hidden="true" />
    </button>

    <div v-if="open" class="ms-dropdown">
      <div class="ms-actions">
        <button type="button" class="ms-action-btn" @click="selectAll">全选</button>
        <button type="button" class="ms-action-btn" @click="clearAll">清空</button>
      </div>
      <label
        v-for="opt in normalizedOptions"
        :key="opt.value"
        class="ms-option"
      >
        <input
          type="checkbox"
          :checked="selected.includes(opt.value)"
          @change="toggle(opt.value)"
        />
        <span>{{ opt.label }}</span>
      </label>
      <div v-if="normalizedOptions.length === 0" class="ms-empty">
        无可选项
      </div>
    </div>
  </div>
</template>

<style scoped>
.widget-multi-select {
  position: relative;
  width: 100%;
}

.ms-trigger {
  width: 100%;
  height: 34px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 10px 0 12px;
  background: var(--chip-bg);
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  color: var(--text);
  font-family: inherit;
  font-size: var(--fs-base);
  cursor: pointer;
  outline: none;
  transition: border-color 0.12s, box-shadow 0.12s;
}

.ms-trigger:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px rgba(var(--accent-rgb), 0.12);
}

.ms-trigger:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.ms-text {
  flex: 1;
  text-align: left;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ms-text.placeholder {
  color: var(--text-3);
}

.ms-arrow {
  margin-left: 8px;
  flex: none;
  color: var(--text-3);
  transition: transform 0.12s;
}

.ms-arrow.open {
  transform: rotate(180deg);
}

.ms-dropdown {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  right: 0;
  max-height: 240px;
  overflow-y: auto;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  box-shadow: var(--shadow-2);
  z-index: var(--z-dropdown);
  padding: 4px 0;
}

.ms-actions {
  display: flex;
  gap: 8px;
  padding: 4px 12px 8px;
  border-bottom: 1px solid var(--border-soft);
  margin-bottom: 4px;
}

.ms-action-btn {
  height: 24px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  color: var(--text-2);
  font-family: inherit;
  font-size: var(--fs-sm);
  padding: 0 8px;
  cursor: pointer;
  transition: border-color 0.12s, color 0.12s;
}

.ms-action-btn:hover {
  border-color: var(--text-3);
  color: var(--text);
}

.ms-option {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  cursor: pointer;
  font-size: var(--fs-base);
  color: var(--text);
}

.ms-option:hover {
  background: var(--hover);
}

.ms-option input[type="checkbox"] {
  accent-color: var(--accent);
}

.ms-empty {
  padding: 16px;
  text-align: center;
  color: var(--text-3);
  font-size: var(--fs-base);
}
</style>
