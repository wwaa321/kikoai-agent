<script setup lang="ts">
/**
 * DateTimePicker Widget — 日期时间选择
 *
 * 适配 FieldType: datetime
 * 使用原生 datetime-local input，值为 YYYY-MM-DDTHH:mm 格式字符串
 * 与 DatePicker（仅日期）的区别：包含时间部分
 */
import { computed } from 'vue';
import type { WidgetProps, WidgetEmits } from '../types';

const props = withDefaults(defineProps<WidgetProps>(), {
  disabled: false,
  placeholder: '',
});
const emit = defineEmits<WidgetEmits>();

const placeholder = computed(() => props.placeholder ?? `请选择${props.field.label}`);

/**
 * 将 ISO 字符串转换为 datetime-local input 所需的本地时间格式
 * input[type=datetime-local] 不接受带时区的 ISO 字符串
 */
function toLocalValue(iso: string | null | undefined): string {
  if (!iso) return '';
  // 已是 YYYY-MM-DDTHH:mm 格式则直接返回
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(iso)) return iso;
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 将本地时间格式转回 ISO 字符串存储 */
function toISOValue(local: string): string | null {
  if (!local) return null;
  return new Date(local).toISOString();
}

function onInput(e: Event) {
  const target = e.target as HTMLInputElement;
  emit('update:modelValue', toISOValue(target.value));
}
</script>

<template>
  <input
    class="widget-datetime-picker"
    type="datetime-local"
    :value="toLocalValue(modelValue)"
    :placeholder="placeholder"
    :disabled="disabled"
    @input="onInput"
  />
</template>

<style scoped>
.widget-datetime-picker {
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

/* 日期时间控件原生图标随主题切换明暗 */
:root[data-theme='dark'] .widget-datetime-picker {
  color-scheme: dark;
}

.widget-datetime-picker:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px rgba(var(--accent-rgb), 0.12);
}

.widget-datetime-picker:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.widget-datetime-picker::placeholder {
  color: var(--text-3);
}
</style>
