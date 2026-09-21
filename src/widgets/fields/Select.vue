<script setup lang="ts">
/**
 * Select Widget — 单选下拉
 *
 * 适配 FieldType: enum
 * 选项来自 field.options，支持 string[] 与 { value, label }[] 两种格式
 */
import { computed } from 'vue';
import type { WidgetProps, WidgetEmits } from '../types';

const props = withDefaults(defineProps<WidgetProps>(), {
  disabled: false,
  placeholder: '',
});
const emit = defineEmits<WidgetEmits>();

/** 标准化选项列表为 { value, label } 格式 */
const normalizedOptions = computed(() => {
  if (!props.field.options) return [];
  return props.field.options.map(o =>
    typeof o === 'string' ? { value: o, label: o } : o
  );
});

function onChange(e: Event) {
  const target = e.target as HTMLSelectElement;
  emit('update:modelValue', target.value || null);
}
</script>

<template>
  <select
    class="widget-select"
    :value="modelValue ?? ''"
    :disabled="disabled"
    @change="onChange"
  >
    <option value="">{{ placeholder ?? `请选择${field.label}` }}</option>
    <option
      v-for="opt in normalizedOptions"
      :key="opt.value"
      :value="opt.value"
    >
      {{ opt.label }}
    </option>
  </select>
</template>

<style scoped>
.widget-select {
  width: 100%;
  padding: 8px 12px;
  background: var(--input-bg);
  border: 1px solid var(--input-border);
  border-radius: var(--radius-md);
  color: var(--text);
  font-size: var(--fs-md);
  cursor: pointer;
  transition: border-color 0.15s, background 0.15s;
  appearance: none;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'%3E%3Cpath fill='%238b9097' d='M6 8L2 4h8z'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 12px center;
  padding-right: 32px;
}

.widget-select:focus {
  outline: none;
  border-color: var(--accent);
  background-color: var(--hover-bg);
}

.widget-select:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.widget-select option {
  background: var(--panel);
  color: var(--text);
}
</style>
