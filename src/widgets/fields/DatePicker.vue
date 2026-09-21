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
  padding: 8px 12px;
  background: var(--input-bg);
  border: 1px solid var(--input-border);
  border-radius: var(--radius-md);
  color: var(--text);
  font-size: var(--fs-md);
  transition: border-color 0.15s, background 0.15s;
  color-scheme: dark;
}

.widget-date-picker:focus {
  outline: none;
  border-color: var(--accent);
  background: var(--hover-bg);
}

.widget-date-picker:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.widget-date-picker::placeholder {
  color: var(--muted);
}
</style>
