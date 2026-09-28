<script setup lang="ts">
/**
 * ComparisonGrid Widget — 多列对比网格
 *
 * Task Workspace 展示型 Widget，将多个候选项并排对比。
 * - 每个 item 渲染为一列，表头显示 name 与 image（emoji 或图片 URL）
 * - specs 的 key 作为左侧行标签，value 作为对应单元格
 * - highlight 为 true 的列加边框高亮，突出推荐项
 *
 * 布局采用 table 以保证多列对齐；窄屏横向滚动避免错位。
 */
import { computed } from 'vue';

defineOptions({ name: 'ComparisonGrid' });

/** 单个对比项 */
interface ComparisonItem {
  name: string;
  image?: string;
  highlight?: boolean;
  specs: Record<string, string>;
}

const props = defineProps<{
  /** 对比项数组 */
  items: ComparisonItem[];
}>();

/** 收集所有 specs key 的并集，保持首次出现顺序，作为对比行标签 */
const specKeys = computed<string[]>(() => {
  const seen = new Set<string>();
  const keys: string[] = [];
  for (const item of props.items) {
    if (!item.specs) continue;
    for (const key of Object.keys(item.specs)) {
      if (!seen.has(key)) {
        seen.add(key);
        keys.push(key);
      }
    }
  }
  return keys;
});

/** 判断 image 是否为图片 URL（http(s)://、自定义协议、/ 开头，或常见图片后缀） */
function isImageUrl(image?: string): boolean {
  if (!image) return false;
  // 支持 http(s)://、workspace-image://、vault-image:// 自定义协议，以及根路径和图片后缀
  return /^(https?:\/\/|workspace-image:\/\/|vault-image:\/\/|\/)/.test(image)
    || /\.(png|jpe?g|gif|webp|svg|bmp)$/i.test(image);
}

/** 获取某个 item 的某个 spec 值，缺失返回占位符 */
function getSpec(item: ComparisonItem, key: string): string {
  const v = item.specs?.[key];
  if (v === null || v === undefined || v === '') return '-';
  return String(v);
}

/** 图片加载失败时隐藏，避免破损图标 */
function onImgError(e: Event) {
  const img = e.target as HTMLImageElement;
  img.style.display = 'none';
}
</script>

<template>
  <div class="tw-comparison-grid">
    <div v-if="items.length === 0" class="cg-empty">暂无对比数据</div>
    <div v-else class="cg-scroll">
      <table class="cg-table">
        <thead>
          <tr>
            <th class="cg-corner">对比项</th>
            <th
              v-for="(item, idx) in items"
              :key="item.name + '-' + idx"
              class="cg-head"
              :class="{ 'is-highlight': item.highlight }"
            >
              <div class="cg-head-inner">
                <img
                  v-if="isImageUrl(item.image)"
                  :src="item.image"
                  class="cg-head-img"
                  alt=""
                  loading="lazy"
                  @error="onImgError"
                />
                <span v-else-if="item.image" class="cg-head-emoji">{{ item.image }}</span>
                <span class="cg-head-name">{{ item.name }}</span>
              </div>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="specKeys.length === 0">
            <td :colspan="items.length + 1" class="cg-empty">暂无规格数据</td>
          </tr>
          <tr v-for="key in specKeys" :key="key">
            <td class="cg-row-label">{{ key }}</td>
            <td
              v-for="(item, idx) in items"
              :key="item.name + '-' + idx"
              class="cg-cell"
              :class="{ 'is-highlight': item.highlight }"
            >{{ getSpec(item, key) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

<style scoped>
.tw-comparison-grid {
  width: 100%;
}

.cg-scroll {
  width: 100%;
  overflow-x: auto;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--panel);
}

.cg-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--fs-base);
  table-layout: auto;
}

.cg-table thead th {
  padding: 12px;
  background: var(--panel-2);
  border-bottom: 1px solid var(--border);
  vertical-align: top;
  text-align: left;
}

.cg-corner {
  color: var(--text-2);
  font-weight: 500;
  white-space: nowrap;
  width: 120px;
}

.cg-head-inner {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  min-width: 100px;
}

.cg-head-img {
  width: 40px;
  height: 40px;
  object-fit: cover;
  border-radius: var(--radius-md);
}

.cg-head-emoji {
  font-size: var(--fs-3xl);
  line-height: 1;
}

.cg-head-name {
  font-weight: 600;
  color: var(--text);
  text-align: center;
  word-break: break-word;
}

.cg-table tbody td {
  padding: 10px 12px;
  border-bottom: 1px solid var(--border);
  vertical-align: top;
}

.cg-table tbody tr:last-child td {
  border-bottom: none;
}

.cg-row-label {
  color: var(--text-2);
  font-weight: 500;
  white-space: nowrap;
}

.cg-cell {
  color: var(--text);
  word-break: break-word;
}

/* 高亮列：表头与单元格统一加左侧强调边框 */
.cg-head.is-highlight {
  position: relative;
  box-shadow: inset 0 2px 0 var(--accent);
}

.cg-cell.is-highlight {
  background: var(--accent-glow);
  color: var(--text);
}

.cg-empty {
  text-align: center;
  color: var(--text-2);
  padding: 32px 12px !important;
}

/* 窄屏：保持横向滚动，单元格允许换行 */
@media (max-width: 640px) {
  .cg-cell {
    white-space: normal;
  }
}
</style>
