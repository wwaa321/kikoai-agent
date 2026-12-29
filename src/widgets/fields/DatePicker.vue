<script setup lang="ts">
/**
 * DatePicker Widget — 日期选择
 *
 * 适配 FieldType: date
 * 使用原生 date input，值为 YYYY-MM-DD 格式字符串
 *
 * 注意：datetime 类型由 DateTimePicker Widget 处理（Phase 2），
 * 此处仅处理 date 类型。
 */
import { computed } from 'vue';
import type { WidgetProps, WidgetEmits } from '../types';

const props = withDefaults(defineProps<WidgetProps>(), {
  disabled: false,
  placeholder: '',
});
const emit = defineEmits<WidgetEmits>();

const placeholder = computed(() => props.placeholder ?? `请选择${props.field.label}`);

function onInput(e: Event) {
  const target = e.target as HTMLInputElement;
  emit('update:modelValue', target.value || null);
}
</script>

<template>
  <input
    class="widget-date-picker"
    type="date"
    :value="modelValue ?? ''"
    :placeholder="placeholder"
    :disabled="disabled"
    @input="onInput"
  />
</template>

<style scoped>
.widget-date-picker {
  width: 100%;
  height: 34px;
  padding: 0 10px 0 12px;
  background: var(--chip-bg);
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  color: var(--text);
  font-family: inherit;
  font-size: var(--fs-base);
  font-variant-numeric: tabular-nums;
  color-scheme: light;
  outline: none;
  transition: border-color 0.12s, box-shadow 0.12s;
}

/* 日期控件原生图标随主题切换明暗 */
:root[data-theme='dark'] .widget-date-picker {
  color-scheme: dark;
}

.widget-date-picker:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px rgba(var(--accent-rgb), 0.12);
}

.widget-date-picker:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.widget-date-picker::placeholder {
  color: var(--text-3);
}
</style>
