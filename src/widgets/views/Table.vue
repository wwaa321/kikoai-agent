<script setup lang="ts">
/**
 * Table Widget — 列表表格
 *
 * 视图级 Widget，用于列表视图。
 * 根据 listFields（或 schema.fields 默认）渲染列，支持行点击与行操作。
 *
 * 列渲染规则：
 * - boolean → ✓/✗
 * - array → 逗号分隔或标签
 * - 其他 → 字符串
 *
 * 性能优化：
 * - 当 virtualScroll=true 时启用虚拟滚动，只渲染可视区域 + 上下缓冲行
 * - 适用于大数据量场景（100+ 条），通过固定行高 + 填充行实现
 * - thead 使用 position: sticky 固定在顶部
 */
import { computed, ref, onMounted, onBeforeUnmount, watch } from 'vue';
import { Pencil, Trash2 } from 'lucide-vue-next';
import type { FieldDef, CustomCapabilityBinding, AIActionDef } from '../../aaa-runtime/types';

const props = withDefaults(defineProps<{
  /** 数据行 */
  rows: Record<string, any>[];
  /** 字段定义列表 */
  fields: FieldDef[];
  /** 默认显示的字段 ID 列表（未指定时取 fields 前 5 列） */
  listFields?: string[];
  /** 是否显示行操作列 */
  showActions?: boolean;
  /** 自定义能力按钮列表（在行操作区渲染） */
  customActions?: CustomCapabilityBinding[];
  /** AI Action 按钮列表（在行操作区渲染，调用 LLM 生成文本） */
  aiActions?: AIActionDef[];
  /** 是否加载中 */
  loading?: boolean;
  /** 是否启用虚拟滚动（大数据量优化） */
  virtualScroll?: boolean;
  /** 行高（虚拟滚动模式，默认 44px） */
  rowHeight?: number;
  /** 滚动容器最大高度（虚拟滚动模式，默认 '500px'） */
  maxHeight?: string;
}>(), {
  listFields: () => [],
  showActions: false,
  customActions: () => [],
  aiActions: () => [],
  loading: false,
  virtualScroll: false,
  rowHeight: 44,
  maxHeight: '500px',
});

const emit = defineEmits<{
  (e: 'row-click', row: Record<string, any>): void;
  (e: 'edit', row: Record<string, any>): void;
  (e: 'delete', row: Record<string, any>): void;
  (e: 'custom-action', payload: { capabilityId: string; row: Record<string, any> }): void;
  (e: 'ai-action', payload: { actionId: string; row: Record<string, any> }): void;
}>();

/** 实际显示的列（按 listFields 顺序，未在 schema 中的字段忽略） */
const visibleFields = computed<FieldDef[]>(() => {
  if (props.listFields && props.listFields.length > 0) {
    return props.listFields
      .map(id => props.fields.find(f => f.id === id))
      .filter((f): f is FieldDef => !!f);
  }
  // 默认取前 5 个字段
  return props.fields.slice(0, 5);
});

/** 格式化单元格显示值 */
function formatCell(value: any, field: FieldDef): string {
  if (value === null || value === undefined) return '-';
  if (field.type === 'boolean') return value ? '✓' : '✗';
  if (Array.isArray(value)) {
    return value.join(', ');
  }
  if (typeof value === 'object') {
    return JSON.stringify(value);
  }
  return String(value);
}

// ─────────────────────────── 虚拟滚动 ───────────────────────────

/** 滚动容器引用 */
const scrollContainer = ref<HTMLElement | null>(null);
/** 当前滚动位置 */
const scrollTop = ref(0);
/** 视口高度 */
const viewportHeight = ref(500);
/** 实际行高 */
const actualRowHeight = computed(() => props.rowHeight ?? 44);
/** 上下缓冲行数 */
const BUFFER_SIZE = 5;

/** 总内容高度 */
const totalHeight = computed(() => props.rows.length * actualRowHeight.value);

/** 可见区域起始索引 */
const startIndex = computed(() => {
  if (!props.virtualScroll) return 0;
  return Math.max(0, Math.floor(scrollTop.value / actualRowHeight.value) - BUFFER_SIZE);
});

/** 可见区域结束索引 */
const endIndex = computed(() => {
  if (!props.virtualScroll) return props.rows.length;
  return Math.min(
    props.rows.length,
    Math.ceil((scrollTop.value + viewportHeight.value) / actualRowHeight.value) + BUFFER_SIZE,
  );
});

/** 实际渲染的行 */
const visibleRows = computed(() => {
  if (!props.virtualScroll) return props.rows;
  return props.rows.slice(startIndex.value, endIndex.value);
});

/** 顶部填充高度（撑起滚动空间） */
const paddingTop = computed(() => {
  if (!props.virtualScroll) return 0;
  return startIndex.value * actualRowHeight.value;
});

/** 底部填充高度 */
const paddingBottom = computed(() => {
  if (!props.virtualScroll) return 0;
  return (props.rows.length - endIndex.value) * actualRowHeight.value;
});

/** 合并 colspan */
const colSpan = computed(() => visibleFields.value.length + (props.showActions ? 1 : 0));

/** 滚动事件处理 */
function onScroll(e: Event) {
  const target = e.target as HTMLElement;
  scrollTop.value = target.scrollTop;
}

/** ResizeObserver 实例 */
let resizeObserver: ResizeObserver | null = null;

/** 更新视口高度 */
function updateViewportHeight() {
  if (scrollContainer.value) {
    viewportHeight.value = scrollContainer.value.clientHeight;
  }
}

onMounted(() => {
  if (props.virtualScroll && scrollContainer.value) {
    updateViewportHeight();
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(updateViewportHeight);
      resizeObserver.observe(scrollContainer.value);
    }
  }
});

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
});

// 切换虚拟滚动模式时重新测量
watch(() => props.virtualScroll, (val) => {
  if (val && scrollContainer.value) {
    updateViewportHeight();
  }
});

// 数据变化时重置滚动位置
watch(() => props.rows, () => {
  if (props.virtualScroll) {
    scrollTop.value = 0;
    if (scrollContainer.value) {
      scrollContainer.value.scrollTop = 0;
    }
  }
});
</script>

<template>
  <div
    class="widget-table"
    :class="{ 'virtual-mode': virtualScroll }"
    ref="scrollContainer"
    :style="virtualScroll ? { maxHeight: maxHeight ?? '500px', overflowY: 'auto' } : undefined"
    @scroll="virtualScroll ? onScroll($event) : undefined"
  >
    <table class="data-table">
      <thead>
        <tr>
          <th v-for="field in visibleFields" :key="field.id">
            {{ field.label }}
          </th>
          <th v-if="showActions" class="actions-col">操作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-if="loading">
          <td :colspan="colSpan" class="empty-cell">
            <div class="state-block table-state">
              <div class="loading-spinner"></div>
            </div>
          </td>
        </tr>
        <tr v-else-if="rows.length === 0">
          <td :colspan="colSpan" class="empty-cell">
            <div class="empty-state table-state">
              <div class="face">·︿·</div>
              <div class="title">暂无数据</div>
            </div>
          </td>
        </tr>
        <template v-else>
          <!-- 虚拟滚动：顶部填充行 -->
          <tr v-if="virtualScroll && paddingTop > 0" :style="{ height: paddingTop + 'px' }" aria-hidden="true">
            <td :colspan="colSpan" class="spacer-cell"></td>
          </tr>

          <!-- 可见数据行 -->
          <tr
            v-for="row in visibleRows"
            :key="row.id"
            class="data-row"
            :style="virtualScroll ? { height: actualRowHeight + 'px' } : undefined"
            @click="emit('row-click', row)"
          >
            <td v-for="field in visibleFields" :key="field.id" :title="formatCell(row[field.id], field)">
              {{ formatCell(row[field.id], field) }}
            </td>
            <td v-if="showActions" class="actions-col" @click.stop>
              <div class="row-actions">
                <button
                  class="icon-btn row-icon-btn"
                  type="button"
                  title="编辑"
                  aria-label="编辑"
                  @click="emit('edit', row)"
                >
                  <Pencil :size="14" />
                </button>
                <button
                  v-for="cap in customActions"
                  :key="cap.capabilityId"
                  class="row-chip"
                  type="button"
                  :title="cap.buttonLabel"
                  @click="emit('custom-action', { capabilityId: cap.capabilityId, row })"
                >{{ cap.buttonLabel }}</button>
                <button
                  v-for="act in aiActions"
                  :key="act.id"
                  class="row-chip row-chip-ai"
                  type="button"
                  :title="act.buttonLabel"
                  @click="emit('ai-action', { actionId: act.id, row })"
                >{{ act.buttonLabel }}</button>
                <button
                  class="icon-btn danger row-icon-btn"
                  type="button"
                  title="删除"
                  aria-label="删除"
                  @click="emit('delete', row)"
                >
                  <Trash2 :size="14" />
                </button>
              </div>
            </td>
          </tr>

          <!-- 虚拟滚动：底部填充行 -->
          <tr v-if="virtualScroll && paddingBottom > 0" :style="{ height: paddingBottom + 'px' }" aria-hidden="true">
            <td :colspan="colSpan" class="spacer-cell"></td>
          </tr>
        </template>
      </tbody>
    </table>
  </div>
</template>

<style scoped>
/* 常规模式不建立滚动容器，让表头相对外层视图滚动容器吸顶 */
.widget-table {
  width: 100%;
}

/* 虚拟滚动模式：表格自身成为纵向滚动容器 */
.widget-table.virtual-mode {
  overflow: auto;
}

.data-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--fs-base);
  table-layout: fixed;
}

/* 表头：吸顶（常规模式相对视图滚动容器 .view-content，虚拟模式相对表格容器）；背景需不透明 */
.data-table thead th {
  position: sticky;
  top: 0;
  z-index: 1;
  text-align: left;
  padding: 10px 12px;
  color: var(--text-3);
  font-size: var(--fs-sm);
  font-weight: 500;
  border-bottom: 1px solid var(--border);
  white-space: nowrap;
  background: var(--panel);
}

/* 操作列：靠右排布，按内容自适应宽度 */
.data-table thead th.actions-col {
  width: auto;
  white-space: nowrap;
  text-align: right;
}

.data-table tbody td {
  padding: 10px 12px;
  border-bottom: 1px solid var(--border-soft);
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 操作列例外：不被截断，按钮完整显示 */
.data-table tbody td.actions-col {
  overflow: visible;
  white-space: nowrap;
  text-align: right;
}

/* 虚拟滚动模式：固定行高，防止内容溢出 */
.virtual-mode .data-table tbody td {
  padding: 8px 12px;
  box-sizing: border-box;
}

.data-row {
  cursor: pointer;
  transition: background 0.12s;
}

.data-row:hover {
  background: var(--hover);
}

/* 空/加载行：内层复用全局 .empty-state / .state-block，单元格自身不再叠加留白 */
.empty-cell {
  padding: 0 !important;
}

/* 表内状态块：收紧全局 28/60px 的上下留白，避免空表撑得过高 */
.table-state {
  padding: 24px 12px;
}

/* 填充行单元格 */
.spacer-cell {
  padding: 0 !important;
  border: none !important;
  line-height: 0;
}

/* 行操作组：图标操作常显，动态能力标签用紧凑描边 chip */
.row-actions {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 2px;
}

.row-icon-btn {
  width: 26px;
  height: 26px;
}

.row-chip {
  height: 24px;
  padding: 0 8px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  color: var(--text-2);
  font-family: inherit;
  font-size: 11.5px;
  cursor: pointer;
  white-space: nowrap;
  transition: border-color 0.12s, color 0.12s;
}

.row-chip:hover {
  border-color: var(--text-3);
  color: var(--text);
}

.row-chip-ai:hover {
  border-color: rgba(var(--accent-rgb), 0.5);
  color: var(--accent);
}
</style>
