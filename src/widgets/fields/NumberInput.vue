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
.widget-number-input {
  width: 100%;
  padding: 8px 12px;
  background: var(--input-bg);
  border: 1px solid var(--input-border);
  border-radius: var(--radius-md);
  color: var(--text);
  font-size: var(--fs-md);
  transition: border-color 0.15s, background 0.15s;
}

.widget-number-input:focus {
  outline: none;
  border-color: var(--accent);
  background: var(--hover-bg);
}

.widget-number-input:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.widget-number-input::placeholder {
  color: var(--muted);
}
</style>
