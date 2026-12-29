<script setup lang="ts">
/**
 * RelationSelect Widget — 关联选择
 *
 * 适配 FieldType: relation
 * 用于关联其他 AAA 应用的记录。通过 field.relationAppId 指定目标应用，
 * 调用 IPC 加载该应用的记录列表作为选项。
 *
 * 支持 field.multiple：
 * - multiple=false（默认）：单选 `<select>`，值为 string | null
 * - multiple=true：复选框列表，值为 string[]
 *
 * 选项显示文本优先使用目标应用 schema 的第一个 string 字段，否则用 id。
 * 加载上限 100 条，超出时显示提示；提供搜索框本地过滤已加载选项。
 */
import { ref, computed, watch, onMounted } from 'vue';
import { ChevronDown } from 'lucide-vue-next';
import type { WidgetProps, WidgetEmits } from '../types';
import type { AAAApp } from '../../aaa-runtime/types';

const props = withDefaults(defineProps<WidgetProps>(), {
  disabled: false,
  placeholder: '',
});
const emit = defineEmits<WidgetEmits>();

/** 目标应用元数据 */
const targetApp = ref<AAAApp | null>(null);
/** 目标应用的记录列表（原始，未过滤） */
const options = ref<{ id: string; label: string }[]>([]);
const loading = ref(false);
const error = ref('');

/** 搜索关键字（本地过滤已加载选项） */
const searchKeyword = ref('');

/** 是否多选模式 */
const isMultiple = computed(() => props.field.multiple === true);

/** 目标应用 ID */
const targetAppId = computed(() => props.field.relationAppId);

/** 用于显示的字段 ID（取第一个 string 类型字段） */
const displayFieldId = computed(() => {
  if (!targetApp.value) return '';
  const strField = targetApp.value.schema.fields.find(f => f.type === 'string');
  return strField?.id ?? 'id';
});

/** 加载上限（防止大应用一次性拉取过多） */
const LOAD_LIMIT = 100;

/** 是否可能还有更多记录（达到上限时提示） */
const maybeMore = ref(false);

/** 加载目标应用元数据 + 记录列表 */
async function loadOptions() {
  if (!targetAppId.value) {
    error.value = '字段未配置 relationAppId';
    return;
  }

  loading.value = true;
  error.value = '';
  try {
    // 1. 获取应用元数据
    const app = await window.electron.aaa.getApp(targetAppId.value);
    if (!app) {
      error.value = `关联应用「${targetAppId.value}」不存在`;
      return;
    }
    targetApp.value = app;

    // 2. 查询记录（取前 LOAD_LIMIT 条）
    const result = await window.electron.aaa.crud.query(targetAppId.value, {
      page: 1,
      pageSize: LOAD_LIMIT,
    });
    options.value = (result.rows || []).map((row: Record<string, any>) => ({
      id: row.id,
      label: String(row[displayFieldId.value] ?? row.id),
    }));
    // 若返回条数达到上限，提示可能还有更多
    maybeMore.value = (result.rows?.length ?? 0) >= LOAD_LIMIT;
  } catch (err: any) {
    error.value = `加载关联数据失败: ${err.message ?? err}`;
  } finally {
    loading.value = false;
  }
}

/** 过滤后的选项（按搜索关键字） */
const filteredOptions = computed(() => {
  const kw = searchKeyword.value.trim().toLowerCase();
  if (!kw) return options.value;
  return options.value.filter(o => o.label.toLowerCase().includes(kw));
});

/** 当前选中的 ID 集合（多选模式） */
const selectedIds = computed<string[]>(() => {
  const v = props.modelValue;
  if (isMultiple.value) {
    return Array.isArray(v) ? v : (v ? [String(v)] : []);
  }
  return v ? [String(v)] : [];
});

/** 单选 change */
function onChange(e: Event) {
  const target = e.target as HTMLSelectElement;
  emit('update:modelValue', target.value || null);
}

/** 多选 toggle 某个选项 */
function toggleSelect(id: string) {
  if (!isMultiple.value) return;
  const set = new Set(selectedIds.value);
  if (set.has(id)) {
    set.delete(id);
  } else {
    set.add(id);
  }
  emit('update:modelValue', Array.from(set));
}

/** 判断选项是否选中 */
function isSelected(id: string): boolean {
  return selectedIds.value.includes(id);
}

onMounted(loadOptions);

// 切换关联应用时重新加载
watch(targetAppId, () => loadOptions());
</script>

<template>
  <div class="widget-relation-select">
    <!-- 搜索框（选项超过 10 个时显示） -->
    <input
      v-if="options.length > 10"
      v-model="searchKeyword"
      type="text"
      class="relation-search"
      placeholder="搜索..."
      :disabled="disabled || loading"
    />

    <!-- 单选模式 -->
    <div v-if="!isMultiple" class="relation-select-wrap">
      <select
        class="relation-select"
        :value="modelValue ?? ''"
        :disabled="disabled || loading"
        @change="onChange"
      >
        <option value="">{{ placeholder ?? `请选择${field.label}` }}</option>
        <option
          v-for="opt in filteredOptions"
          :key="opt.id"
          :value="opt.id"
        >{{ opt.label }}</option>
      </select>
      <ChevronDown class="relation-arrow" :size="14" :stroke-width="1.8" aria-hidden="true" />
    </div>

    <!-- 多选模式：复选框列表 -->
    <div v-else class="relation-multi">
      <div class="multi-list">
        <label
          v-for="opt in filteredOptions"
          :key="opt.id"
          class="multi-item"
          :class="{ checked: isSelected(opt.id) }"
        >
          <input
            type="checkbox"
            :checked="isSelected(opt.id)"
            :disabled="disabled"
            @change="toggleSelect(opt.id)"
          />
          <span class="multi-label">{{ opt.label }}</span>
        </label>
        <p v-if="filteredOptions.length === 0" class="multi-empty">无匹配记录</p>
      </div>
      <!-- 已选数量 -->
      <p v-if="selectedIds.length > 0" class="multi-count">已选 {{ selectedIds.length }} 项</p>
    </div>

    <p v-if="loading" class="relation-hint">加载中...</p>
    <p v-else-if="error" class="relation-error">{{ error }}</p>
    <template v-else>
      <p v-if="options.length === 0 && targetApp" class="relation-hint">
        关联应用暂无记录
      </p>
      <p v-if="maybeMore" class="relation-hint">
        仅显示前 {{ LOAD_LIMIT }} 条，请使用搜索过滤
      </p>
    </template>
  </div>
</template>

<style scoped>
.widget-relation-select {
  width: 100%;
}

.relation-search {
  width: 100%;
  height: 32px;
  padding: 0 10px;
  margin-bottom: 8px;
  background: var(--chip-bg);
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  color: var(--text);
  font-family: inherit;
  font-size: var(--fs-base);
  outline: none;
  transition: border-color 0.12s, box-shadow 0.12s;
}

.relation-search:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px rgba(var(--accent-rgb), 0.12);
}

.relation-select-wrap {
  position: relative;
  width: 100%;
}

.relation-select {
  width: 100%;
  height: 34px;
  padding: 0 32px 0 12px;
  background: var(--chip-bg);
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  color: var(--text);
  font-family: inherit;
  font-size: var(--fs-base);
  cursor: pointer;
  appearance: none;
  outline: none;
  transition: border-color 0.12s, box-shadow 0.12s;
}

.relation-select:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px rgba(var(--accent-rgb), 0.12);
}

.relation-select:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.relation-select option {
  background: var(--panel);
  color: var(--text);
}

.relation-arrow {
  position: absolute;
  right: 10px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--text-3);
  pointer-events: none;
}

/* 多选列表 */
.relation-multi {
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--chip-bg);
}

.multi-list {
  max-height: 180px;
  overflow-y: auto;
  padding: 4px;
}

.multi-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: var(--r-sm);
  cursor: pointer;
  transition: background 0.12s;
}

.multi-item:hover {
  background: var(--hover);
}

/* 已选行：强调浅底，与全站选中态语言一致 */
.multi-item.checked {
  background: var(--accent-soft);
}

.multi-item input[type='checkbox'] {
  margin: 0;
  cursor: pointer;
  accent-color: var(--accent);
}

.multi-label {
  flex: 1;
  font-size: var(--fs-base);
  color: var(--text);
  word-break: break-all;
}

.multi-empty {
  padding: 12px;
  text-align: center;
  font-size: var(--fs-base);
  color: var(--text-3);
}

.multi-count {
  padding: 6px 10px;
  border-top: 1px solid var(--border-soft);
  font-size: var(--fs-sm);
  color: var(--text-3);
  margin: 0;
}

.relation-hint {
  margin-top: 4px;
  font-size: var(--fs-sm);
  color: var(--text-3);
}

.relation-error {
  margin-top: 4px;
  font-size: var(--fs-sm);
  color: var(--danger);
}
</style>
