<script setup lang="ts">
/**
 * TextInput Widget — 短文本输入
 *
 * 适配 FieldType: string
 * 支持 validation.pattern / min / max（字符长度）
 */
import { computed } from 'vue';
import type { WidgetProps, WidgetEmits } from '../types';

const props = withDefaults(defineProps<WidgetProps>(), {
  disabled: false,
  placeholder: '',
});
const emit = defineEmits<WidgetEmits>();

/** 输入占位文本 */
const placeholder = computed(() => props.placeholder ?? `请输入${props.field.label}`);

/** 最大长度（优先使用 validation.max） */
const maxLength = computed(() => props.field.validation?.max);

function onInput(e: Event) {
  const target = e.target as HTMLInputElement;
  emit('update:modelValue', target.value);
}
</script>

<template>
  <input
    class="widget-text-input"
    type="text"
    :value="modelValue ?? ''"
    :placeholder="placeholder"
    :disabled="disabled"
    :maxlength="maxLength"
    @input="onInput"
  />
</template>

<style scoped>
.widget-text-input {
  width: 100%;
  padding: 8px 12px;
  background: var(--input-bg);
  border: 1px solid var(--input-border);
  border-radius: var(--radius-md);
  color: var(--text);
  font-size: var(--fs-md);
  transition: border-color 0.15s, background 0.15s;
}

.widget-text-input:focus {
  outline: none;
  border-color: var(--accent);
  background: var(--hover-bg);
}

.widget-text-input:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.widget-text-input::placeholder {
  color: var(--muted);
}
</style>
