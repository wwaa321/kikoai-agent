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
import { Search, X } from 'lucide-vue-next';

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
      <Search class="search-icon" :size="12" :stroke-width="1.9" />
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
        title="清除"
        aria-label="清除搜索"
        @click="onClear"
      >
        <X :size="12" :stroke-width="2" />
      </button>
    </div>
  </div>
</template>

<style scoped>
/* 紧凑搜索框：与 AppGallery 页头搜索框同规格（28px 高 / --r-sm / --panel 底） */
.widget-search-bar {
  display: flex;
  align-items: center;
  width: 240px;
  max-width: 100%;
}

.search-input-wrap {
  position: relative;
  flex: 1;
  min-width: 0;
}

.search-icon {
  position: absolute;
  left: 9px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--text-3);
  pointer-events: none;
}

.search-input {
  width: 100%;
  height: 28px;
  padding: 0 28px 0 27px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--panel);
  color: var(--text);
  font-family: inherit;
  font-size: var(--fs-sm);
  outline: none;
  transition: border-color 0.12s, box-shadow 0.12s;
}

.search-input::placeholder {
  color: var(--text-3);
}

.search-input:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px rgba(var(--accent-rgb), 0.12);
}

.clear-btn {
  position: absolute;
  right: 4px;
  top: 50%;
  transform: translateY(-50%);
  width: 20px;
  height: 20px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: none;
  border-radius: var(--r-sm);
  background: none;
  color: var(--text-3);
  cursor: pointer;
  transition: background 0.12s, color 0.12s;
}

.clear-btn:hover {
  background: var(--hover);
  color: var(--text);
}
</style>
