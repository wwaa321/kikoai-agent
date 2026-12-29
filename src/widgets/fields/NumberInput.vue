<script setup lang="ts">
/**
 * NumberInput Widget — 数值输入
 *
 * 适配 FieldType: number
 * 支持 validation.min / max（数值范围）
 */
import { computed } from 'vue';
import type { WidgetProps, WidgetEmits } from '../types';

const props = withDefaults(defineProps<WidgetProps>(), {
  disabled: false,
  placeholder: '',
});
const emit = defineEmits<WidgetEmits>();

const placeholder = computed(() => props.placeholder ?? `请输入${props.field.label}`);
const min = computed(() => props.field.validation?.min);
const max = computed(() => props.field.validation?.max);

function onInput(e: Event) {
  const target = e.target as HTMLInputElement;
  // 空字符串转为 null，避免 Number('') === 0 的陷阱
  const value = target.value === '' ? null : Number(target.value);
  // NaN 检查
  emit('update:modelValue', value !== null && isNaN(value) ? null : value);
}
</script>

<template>
  <input
    class="widget-number-input"
    type="number"
    :value="modelValue ?? ''"
    :placeholder="placeholder"
    :disabled="disabled"
    :min="min"
    :max="max"
    step="any"
    @input="onInput"
  />
</template>

<style scoped>
/* 数值输入：等宽数字字体，避免多位数字输入时宽度抖动 */
.widget-number-input {
  width: 100%;
  height: 34px;
  padding: 0 12px;
  background: var(--chip-bg);
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  color: var(--text);
  font-family: var(--mono);
  font-size: var(--fs-base);
  font-variant-numeric: tabular-nums;
  outline: none;
  transition: border-color 0.12s, box-shadow 0.12s;
}

.widget-number-input:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px rgba(var(--accent-rgb), 0.12);
}

.widget-number-input:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.widget-number-input::placeholder {
  color: var(--text-3);
  font-family: var(--sans);
}
</style>
