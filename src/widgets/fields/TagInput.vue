<script setup lang="ts">
/**
 * TagInput Widget — 标签输入
 *
 * 适配 FieldType: tag
 * 通过回车键添加标签，点击标签上的 × 删除
 * 值为 string[]；支持 field.options 预设候选标签（显示为快捷按钮）
 */
import { ref, computed } from 'vue';
import { X } from 'lucide-vue-next';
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
          aria-label="移除标签"
          @click="removeTag(idx)"
        >
          <X :size="11" :stroke-width="2" />
        </button>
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
  background: var(--chip-bg);
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  transition: border-color 0.12s, box-shadow 0.12s;
}

.tags-area:focus-within {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px rgba(var(--accent-rgb), 0.12);
}

/* 已选标签：强调浅底 + 描边，遵守"实心强调只留主行动" */
.tag-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 6px 2px 8px;
  background: var(--accent-soft);
  color: var(--accent);
  border: 1px solid rgba(var(--accent-rgb), 0.32);
  border-radius: var(--r-sm);
  font-size: var(--fs-sm);
  user-select: none;
}

.tag-remove {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  background: none;
  border: none;
  border-radius: var(--r-sm);
  color: inherit;
  cursor: pointer;
  padding: 0;
  opacity: 0.75;
  transition: background 0.12s, opacity 0.12s;
}

.tag-remove:hover:not(:disabled) {
  opacity: 1;
  background: rgba(var(--accent-rgb), 0.12);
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
  font-family: inherit;
  font-size: var(--fs-base);
  padding: 2px 0;
}

.tag-input::placeholder {
  color: var(--text-3);
}

.tag-suggestions {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 6px;
}

.suggestion-chip {
  padding: 2px 8px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  color: var(--text-3);
  font-size: var(--fs-sm);
  cursor: pointer;
  transition: border-color 0.12s, color 0.12s;
}

.suggestion-chip:hover {
  border-color: rgba(var(--accent-rgb), 0.5);
  color: var(--accent);
}

.suggestion-chip.active {
  opacity: 0.5;
  cursor: default;
}
</style>
