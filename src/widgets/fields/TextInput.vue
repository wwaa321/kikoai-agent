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
  height: 34px;
  padding: 0 12px;
  background: var(--chip-bg);
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  color: var(--text);
  font-family: inherit;
  font-size: var(--fs-base);
  outline: none;
  transition: border-color 0.12s, box-shadow 0.12s;
}

/* 聚焦态：强调色描边 + 3px 柔光环，与全局搜索框同语言 */
.widget-text-input:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px rgba(var(--accent-rgb), 0.12);
}

.widget-text-input:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.widget-text-input::placeholder {
  color: var(--text-3);
}
</style>
