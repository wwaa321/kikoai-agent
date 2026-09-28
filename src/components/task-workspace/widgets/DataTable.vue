<script setup lang="ts">
/**
 * DataTable Widget — 简洁数据表格
 *
 * Task Workspace 专用展示型 Widget。
 * 列头来自 columns，行数据来自 rows（二维数组，按索引与列对应）。
 *
 * 单元格渲染：
 * - 通过 cellRenderers 指定列索引的渲染方式
 * - text / emoji：直接显示文本（emoji 语义保留，便于扩展）
 * - image：渲染为 <img>
 * - link：渲染为 <a>，新窗口打开
 * - currency：加 ¥ 前缀
 *
 * 样式：圆角边框、表头浅色背景、行悬停高亮、窄屏横向滚动。
 */
import { computed } from 'vue';

defineOptions({ name: 'DataTable' });

type CellRenderer = 'text' | 'emoji' | 'image' | 'link' | 'currency';

const props = withDefaults(defineProps<{
  /** 列头名称数组 */
  columns: string[];
  /** 行数据二维数组，内层按列索引对应 columns */
  rows: any[][];
  /** 按列索引指定单元格渲染方式 */
  cellRenderers?: Record<number, CellRenderer>;
}>(), {
  cellRenderers: () => ({}),
});

/** 获取指定列的渲染器类型，未指定时默认 text */
function getRenderer(colIndex: number): CellRenderer {
  return props.cellRenderers?.[colIndex] ?? 'text';
}

/** 将任意单元格值转为字符串，null/undefined 显示占位符 */
function toText(value: any): string {
  if (value === null || value === undefined) return '-';
  if (Array.isArray(value)) return value.join(', ');
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/** 安全的行 key：优先取行首列值的字符串，回退到索引 */
function rowKey(row: any[], rowIndex: number): string {
  const first = row[0];
  if (first !== null && first !== undefined && String(first).length > 0) {
    return `${rowIndex}-${String(first)}`;
  }
  return `row-${rowIndex}`;
}

/** 列总数（用于空数据占位 colspan） */
const colCount = computed(() => props.columns.length || 1);

/** 是否存在数据 */
const hasData = computed(() => props.rows.length > 0);

/** 图片加载失败时隐藏，避免破损图标影响视觉 */
function onImgError(e: Event) {
  const img = e.target as HTMLImageElement;
  img.style.display = 'none';
}
</script>

<template>
  <div class="tw-data-table">
    <table class="dt-table">
      <thead>
        <tr>
          <th v-for="(col, idx) in columns" :key="col + '-' + idx">{{ col }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-if="!hasData">
          <td :colspan="colCount" class="dt-empty">暂无数据</td>
        </tr>
        <tr v-for="(row, rIdx) in rows" :key="rowKey(row, rIdx)" class="dt-row">
          <td v-for="(_, cIdx) in columns" :key="cIdx" class="dt-cell">
            <!-- 文本 / emoji：直接显示 -->
            <template v-if="getRenderer(cIdx) === 'text' || getRenderer(cIdx) === 'emoji'">
              {{ toText(row[cIdx]) }}
            </template>
            <!-- 图片 -->
            <img
              v-else-if="getRenderer(cIdx) === 'image'"
              :src="toText(row[cIdx])"
              class="dt-img"
              alt=""
              loading="lazy"
              @error="onImgError"
            />
            <!-- 链接 -->
            <a
              v-else-if="getRenderer(cIdx) === 'link'"
              :href="toText(row[cIdx])"
              class="dt-link"
              target="_blank"
              rel="noopener noreferrer"
            >{{ toText(row[cIdx]) }}</a>
            <!-- 货币 -->
            <template v-else-if="getRenderer(cIdx) === 'currency'">
              ¥{{ toText(row[cIdx]) }}
            </template>
            <!-- 兜底 -->
            <template v-else>{{ toText(row[cIdx]) }}</template>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<style scoped>
.tw-data-table {
  width: 100%;
  overflow-x: auto;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--panel);
}

.dt-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--fs-base);
  table-layout: auto;
}

.dt-table thead th {
  text-align: left;
  padding: 10px 12px;
  color: var(--text-2);
  font-weight: 500;
  background: var(--panel-2);
  border-bottom: 1px solid var(--border);
  white-space: nowrap;
}

.dt-table tbody td.dt-cell {
  padding: 10px 12px;
  border-bottom: 1px solid var(--border);
  color: var(--text);
  vertical-align: middle;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 320px;
}

.dt-table tbody tr.dt-row:last-child td {
  border-bottom: none;
}

.dt-row {
  transition: background 0.12s;
}

.dt-row:hover {
  background: var(--hover);
}

.dt-empty {
  text-align: center;
  color: var(--text-2);
  padding: 32px 12px !important;
}

.dt-img {
  max-width: 64px;
  max-height: 64px;
  border-radius: var(--radius-sm);
  object-fit: cover;
  vertical-align: middle;
}

.dt-link {
  color: var(--accent);
  text-decoration: none;
}

.dt-link:hover {
  opacity: 0.8;
}

/* 窄屏：允许单元格换行，避免横向溢出过多 */
@media (max-width: 640px) {
  .dt-table tbody td.dt-cell {
    white-space: normal;
    max-width: none;
  }
}
</style>
