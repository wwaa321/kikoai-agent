<script setup lang="ts">
/**
 * SearchBar Widget — 搜索栏
 *
 * 视图级 Widget，用于列表视图顶部。
 * 提供关键词输入与搜索触发能力。
 *
 * v-model 绑定搜索关键词；search 事件触发实际查询。
 */
import { ref, watch } from 'vue';

const props = withDefaults(defineProps<{
  /** 搜索关键词（v-model） */
  modelValue?: string;
  /** 占位文本 */
  placeholder?: string;
}>(), {
  modelValue: '',
  placeholder: '搜索...',
});

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void;
  (e: 'search', keyword: string): void;
}>();

const keyword = ref(props.modelValue ?? '');

// 外部值变更时同步内部
watch(() => props.modelValue, (val) => {
  keyword.value = val ?? '';
});

function onInput(e: Event) {
  const target = e.target as HTMLInputElement;
  keyword.value = target.value;
  emit('update:modelValue', target.value);
}

function onSearch() {
  emit('search', keyword.value);
}

function onClear() {
  keyword.value = '';
  emit('update:modelValue', '');
  emit('search', '');
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Enter') {
    onSearch();
  }
}
</script>

<template>
  <div class="widget-search-bar">
    <div class="search-input-wrap">
      <span class="search-icon">🔍</span>
      <input
        class="search-input"
        type="text"
        v-model="keyword"
        :placeholder="placeholder ?? '搜索...'"
        @keydown="onKeydown"
      />
      <button
        v-if="keyword"
        class="clear-btn"
        type="button"
        @click="onClear"
        title="清除"
      >✕</button>
    </div>
    <button class="search-btn" type="button" @click="onSearch">搜索</button>
  </div>
</template>

<style scoped>
.widget-search-bar {
  display: flex;
  gap: 8px;
  align-items: center;
}

.search-input-wrap {
  position: relative;
  flex: 1;
}

.search-icon {
  position: absolute;
  left: 10px;
  top: 50%;
  transform: translateY(-50%);
  font-size: var(--fs-sm);
  opacity: 0.6;
  pointer-events: none;
}

.search-input {
  width: 100%;
  padding: 8px 32px 8px 30px;
  background: var(--input-bg);
  border: 1px solid var(--input-border);
  border-radius: var(--radius-md);
  color: var(--text);
  font-size: var(--fs-md);
  transition: border-color 0.15s;
}

.search-input:focus {
  outline: none;
  border-color: var(--accent);
}

.search-input::placeholder {
  color: var(--muted);
}

.clear-btn {
  position: absolute;
  right: 8px;
  top: 50%;
  transform: translateY(-50%);
  background: none;
  border: none;
  color: var(--muted);
  cursor: pointer;
  padding: 2px 6px;
  border-radius: var(--radius-sm);
  font-size: var(--fs-sm);
}

.clear-btn:hover {
  color: var(--text);
  background: var(--hover-bg);
}

.search-btn {
  padding: 8px 16px;
  background: var(--accent);
  color: var(--bg);
  border: none;
  border-radius: var(--radius-md);
  font-size: var(--fs-md);
  cursor: pointer;
  transition: opacity 0.15s;
  white-space: nowrap;
}

.search-btn:hover {
  opacity: 0.9;
}
</style>
