<script setup lang="ts">
/**
 * Textarea Widget — 长文本输入
 *
 * 适配 FieldType: text
 * 支持 validation.min / max（字符长度）
 */
import { computed } from 'vue';
import type { WidgetProps, WidgetEmits } from '../types';

const props = withDefaults(defineProps<WidgetProps>(), {
  disabled: false,
  placeholder: '',
});
const emit = defineEmits<WidgetEmits>();

const placeholder = computed(() => props.placeholder ?? `请输入${props.field.label}`);
const maxLength = computed(() => props.field.validation?.max);

function onInput(e: Event) {
  const target = e.target as HTMLTextAreaElement;
  emit('update:modelValue', target.value);
}
</script>

<template>
  <textarea
    class="widget-textarea"
    :value="modelValue ?? ''"
    :placeholder="placeholder"
    :disabled="disabled"
    :maxlength="maxLength"
    rows="4"
    @input="onInput"
  ></textarea>
</template>

<style scoped>
.widget-textarea {
  width: 100%;
  padding: 8px 12px;
  background: var(--input-bg);
  border: 1px solid var(--input-border);
  border-radius: var(--radius-md);
  color: var(--text);
  font-size: var(--fs-md);
  font-family: inherit;
  resize: vertical;
  min-height: 80px;
  transition: border-color 0.15s, background 0.15s;
}

.widget-textarea:focus {
  outline: none;
  border-color: var(--accent);
  background: var(--hover-bg);
}

.widget-textarea:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.widget-textarea::placeholder {
  color: var(--muted);
}
</style>
