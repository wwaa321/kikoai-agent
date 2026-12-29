<script setup lang="ts">
/**
 * JsonEditor Widget — JSON 编辑器
 *
 * 适配 FieldType: json
 * 使用 textarea 编辑 JSON 文本，失焦时校验并提交结构化值
 * 内部维护字符串文本，外部 modelValue 为已解析的对象/数组
 *
 * 校验失败时保留文本不提交，并显示错误提示
 */
import { ref, watch } from 'vue';
import type { WidgetProps, WidgetEmits } from '../types';

const props = withDefaults(defineProps<WidgetProps>(), {
  disabled: false,
  placeholder: '',
});
const emit = defineEmits<WidgetEmits>();

/** 编辑器内的文本 */
const text = ref('');
/** 校验错误 */
const error = ref('');

/** 将 modelValue 序列化为文本 */
function serialize(value: any): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/** 初始化与外部值同步 */
watch(
  () => props.modelValue,
  (val) => {
    const next = serialize(val);
    // 避免覆盖用户正在编辑且未提交的内容
    if (next !== text.value && !error.value) {
      text.value = next;
    }
  },
  { immediate: true },
);

/** 失焦时校验并提交 */
function onBlur() {
  const trimmed = text.value.trim();
  if (!trimmed) {
    error.value = '';
    emit('update:modelValue', null);
    return;
  }

  try {
    const parsed = JSON.parse(trimmed);
    error.value = '';
    emit('update:modelValue', parsed);
  } catch (err: any) {
    error.value = `JSON 格式错误: ${err.message}`;
  }
}

/** 输入时仅更新文本，不立即提交 */
function onInput(e: Event) {
  text.value = (e.target as HTMLTextAreaElement).value;
}

/** 格式化文本 */
function format() {
  if (!text.value.trim()) return;
  try {
    const parsed = JSON.parse(text.value);
    text.value = JSON.stringify(parsed, null, 2);
    error.value = '';
  } catch (err: any) {
    error.value = `JSON 格式错误: ${err.message}`;
  }
}
</script>

<template>
  <div class="widget-json-editor">
    <div class="json-toolbar">
      <button type="button" class="json-btn" @click="format">格式化</button>
    </div>
    <textarea
      class="json-textarea"
      v-model="text"
      :placeholder="placeholder ?? '请输入 JSON'"
      :disabled="disabled"
      spellcheck="false"
      @input="onInput"
      @blur="onBlur"
    />
    <p v-if="error" class="json-error">{{ error }}</p>
  </div>
</template>

<style scoped>
.widget-json-editor {
  width: 100%;
}

.json-toolbar {
  display: flex;
  justify-content: flex-end;
  margin-bottom: 4px;
}

.json-btn {
  height: 24px;
  padding: 0 8px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  color: var(--text-2);
  font-family: inherit;
  font-size: var(--fs-sm);
  cursor: pointer;
  transition: border-color 0.12s, color 0.12s;
}

.json-btn:hover {
  border-color: var(--text-3);
  color: var(--text);
}

.json-textarea {
  width: 100%;
  min-height: 120px;
  padding: 10px 12px;
  background: var(--chip-bg);
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  color: var(--text);
  font-family: var(--mono);
  font-size: var(--fs-base);
  line-height: 1.5;
  resize: vertical;
  outline: none;
  transition: border-color 0.12s, box-shadow 0.12s;
}

.json-textarea:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px rgba(var(--accent-rgb), 0.12);
}

.json-textarea:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.json-error {
  margin-top: 4px;
  color: var(--danger);
  font-size: var(--fs-sm);
  font-family: var(--mono);
}
</style>
