<script setup lang="ts">
/**
 * InfoCard Widget — 信息卡片
 *
 * Task Workspace 展示型 Widget，以卡片形式聚合展示单一主题信息。
 * 布局自上而下：
 * 1. 标题行（icon + title）
 * 2. 封面图（cover 存在时显示）
 * 3. 内容区（content 经 MarkdownText 渲染，复用 markdown-it）
 * 4. 属性列表（attributes 键值对表格）
 *
 * 设计要点：
 * - 内容区复用同目录 MarkdownText 组件，避免重复 markdown-it 配置与样式
 * - cover / icon 缺失时自动跳过对应区块
 * - 图片加载失败时隐藏，保证布局不崩
 */
import MarkdownText from './MarkdownText.vue';

defineOptions({ name: 'InfoCard' });

/** 属性键值对 */
interface Attribute {
  label: string;
  value: string;
}

withDefaults(defineProps<{
  /** 卡片标题 */
  title: string;
  /** 标题图标（emoji 或文本符号） */
  icon?: string;
  /** 内容区 Markdown 文本 */
  content: string;
  /** 属性键值对列表 */
  attributes?: Attribute[];
  /** 封面图 URL */
  cover?: string;
}>(), {
  icon: '',
  attributes: () => [],
  cover: '',
});

/** 图片加载失败时隐藏，避免破损图标 */
function onImgError(e: Event) {
  const img = e.target as HTMLImageElement;
  img.style.display = 'none';
}
</script>

<template>
  <div class="tw-info-card">
    <!-- 标题行 -->
    <div class="ic-header">
      <span v-if="icon" class="ic-icon">{{ icon }}</span>
      <span class="ic-title">{{ title }}</span>
    </div>

    <!-- 封面图 -->
    <img
      v-if="cover"
      :src="cover"
      class="ic-cover"
      alt=""
      loading="lazy"
      @error="onImgError"
    />

    <!-- 内容区：复用 MarkdownText 渲染 Markdown -->
    <MarkdownText v-if="content" class="ic-content" :content="content" mode="full" />

    <!-- 属性列表：键值对表格 -->
    <table v-if="attributes && attributes.length > 0" class="ic-attrs">
      <tbody>
        <tr v-for="(attr, idx) in attributes" :key="attr.label + '-' + idx">
          <td class="ic-attr-label">{{ attr.label }}</td>
          <td class="ic-attr-value">{{ attr.value }}</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<style scoped>
.tw-info-card {
  background: var(--card-bg);
  border: 1px solid var(--card-border);
  border-radius: var(--radius-lg);
  padding: 16px;
  overflow: hidden;
}

.ic-header {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
}

.ic-icon {
  font-size: var(--fs-xl);
  line-height: 1;
}

.ic-title {
  font-size: var(--fs-lg);
  font-weight: 600;
  color: var(--text);
  line-height: 1.3;
  word-break: break-word;
}

.ic-cover {
  width: 100%;
  max-height: 200px;
  object-fit: cover;
  border-radius: var(--radius-md);
  margin-bottom: 12px;
  display: block;
}

/* 内容区：继承 MarkdownText 自身样式，仅控制外边距 */
.ic-content {
  margin-bottom: 12px;
}

/* 属性列表 */
.ic-attrs {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--fs-base);
  border-top: 1px solid var(--line);
}

.ic-attrs tr {
  border-bottom: 1px solid var(--line);
}

.ic-attrs tr:last-child {
  border-bottom: none;
}

.ic-attr-label {
  padding: 8px 12px 8px 0;
  color: var(--muted);
  width: 40%;
  white-space: nowrap;
  vertical-align: top;
}

.ic-attr-value {
  padding: 8px 0;
  color: var(--text);
  word-break: break-word;
  vertical-align: top;
}

/* 窄屏：属性标签列放宽，允许换行 */
@media (max-width: 640px) {
  .ic-attr-label {
    width: 35%;
    white-space: normal;
  }
}
</style>
