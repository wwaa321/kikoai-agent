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
  padding: 8px 12px;
  background: var(--input-bg);
  border: 1px solid var(--input-border);
  border-radius: var(--radius-md);
  color: var(--text);
  font-size: var(--fs-md);
  transition: border-color 0.15s, background 0.15s;
  color-scheme: dark;
}

.widget-datetime-picker:focus {
  outline: none;
  border-color: var(--accent);
  background: var(--hover-bg);
}

.widget-datetime-picker:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.widget-datetime-picker::placeholder {
  color: var(--muted);
}
</style>
