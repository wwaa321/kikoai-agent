<script setup lang="ts">
/**
 * TagInput Widget — 标签输入
 *
 * 适配 FieldType: tag
 * 通过回车键添加标签，点击标签上的 × 删除
 * 值为 string[]；支持 field.options 预设候选标签（显示为快捷按钮）
 */
import { ref, computed } from 'vue';
import type { WidgetProps, WidgetEmits } from '../types';

const props = withDefaults(defineProps<WidgetProps>(), {
  disabled: false,
  placeholder: '',
});
const emit = defineEmits<WidgetEmits>();

const inputValue = ref('');

/** 当前标签数组 */
const tags = computed<string[]>(() => {
  if (!props.modelValue) return [];
  if (Array.isArray(props.modelValue)) return props.modelValue as string[];
  return [String(props.modelValue)];
});

/** 候选标签（来自 field.options） */
const suggestions = computed<string[]>(() => {
  if (!props.field.options) return [];
  return props.field.options.map(o =>
    typeof o === 'string' ? o : o.label
  );
});

/** 添加标签 */
function addTag(value: string) {
  const v = value.trim();
  if (!v) return;
  if (tags.value.includes(v)) return;
  emit('update:modelValue', [...tags.value, v]);
  inputValue.value = '';
}

/** 删除标签 */
function removeTag(index: number) {
  const next = [...tags.value];
  next.splice(index, 1);
  emit('update:modelValue', next);
}

/** 回车或逗号触发添加 */
function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Enter' || e.key === ',') {
    e.preventDefault();
    addTag(inputValue.value);
  } else if (e.key === 'Backspace' && !inputValue.value && tags.value.length > 0) {
    // 输入为空时按退格删除最后一个标签
    removeTag(tags.value.length - 1);
  }
}

/** 添加候选标签 */
function addSuggestion(s: string) {
  if (!tags.value.includes(s)) {
    emit('update:modelValue', [...tags.value, s]);
  }
}
</script>

<template>
  <div class="widget-tag-input">
    <!-- 已选标签区 -->
    <div class="tags-area">
      <span
        v-for="(tag, idx) in tags"
        :key="`${tag}-${idx}`"
        class="tag-chip"
      >
        {{ tag }}
        <button
          type="button"
          class="tag-remove"
          :disabled="disabled"
          @click="removeTag(idx)"
        >×</button>
      </span>

      <input
        class="tag-input"
        type="text"
        v-model="inputValue"
        :placeholder="tags.length === 0 ? (placeholder ?? `输入${field.label}后回车`) : ''"
        :disabled="disabled"
        @keydown="onKeydown"
        @blur="addTag(inputValue)"
      />
    </div>

    <!-- 候选标签 -->
    <div v-if="suggestions.length > 0" class="tag-suggestions">
      <span
        v-for="s in suggestions"
        :key="s"
        class="suggestion-chip"
        :class="{ active: tags.includes(s) }"
        @click="addSuggestion(s)"
      >{{ s }}</span>
    </div>
  </div>
</template>

<style scoped>
.widget-tag-input {
  width: 100%;
}

.tags-area {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  padding: 6px 8px;
  min-height: 36px;
  background: var(--input-bg);
  border: 1px solid var(--input-border);
  border-radius: var(--radius-md);
  transition: border-color 0.15s;
}

.tags-area:focus-within {
  border-color: var(--accent);
}

.tag-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  background: var(--accent);
  color: var(--bg);
  border-radius: var(--radius-sm);
  font-size: var(--fs-sm);
  user-select: none;
}

.tag-remove {
  background: none;
  border: none;
  color: inherit;
  cursor: pointer;
  font-size: var(--fs-md);
  line-height: 1;
  padding: 0;
  opacity: 0.8;
}

.tag-remove:hover:not(:disabled) {
  opacity: 1;
}

.tag-remove:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.tag-input {
  flex: 1;
  min-width: 80px;
  background: none;
  border: none;
  outline: none;
  color: var(--text);
  font-size: var(--fs-md);
  padding: 2px 0;
}

.tag-input::placeholder {
  color: var(--muted);
}

.tag-suggestions {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 6px;
}

.suggestion-chip {
  padding: 2px 8px;
  background: var(--hover-bg);
  border: 1px solid var(--input-border);
  border-radius: var(--radius-sm);
  color: var(--muted);
  font-size: var(--fs-sm);
  cursor: pointer;
  transition: all 0.15s;
}

.suggestion-chip:hover {
  border-color: var(--accent);
  color: var(--accent);
}

.suggestion-chip.active {
  opacity: 0.5;
  cursor: default;
}
</style>
