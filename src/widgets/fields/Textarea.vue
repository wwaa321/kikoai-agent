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
  background: var(--chip-bg);
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  color: var(--text);
  font-size: var(--fs-base);
  font-family: inherit;
  resize: vertical;
  min-height: 80px;
  outline: none;
  transition: border-color 0.12s, box-shadow 0.12s;
}

.widget-textarea:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px rgba(var(--accent-rgb), 0.12);
}

.widget-textarea:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.widget-textarea::placeholder {
  color: var(--text-3);
}
</style>
