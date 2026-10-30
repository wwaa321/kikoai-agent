<script setup lang="ts">
/**
 * Gallery Widget — 画廊视图
 *
 * 视图级 Widget，以卡片网格形式展示记录。
 * 适用于 image 类型字段为主的应用（如相册、商品展示）。
 *
 * 卡片显示：封面图（首个 image 字段）+ 标题（首个 string 字段）+ 副标题
 */
import { computed } from 'vue';
import type { FieldDef, CustomCapabilityBinding, AIActionDef } from '../../aaa-runtime/types';

const props = withDefaults(defineProps<{
  /** 数据行 */
  rows: Record<string, any>[];
  /** 字段定义列表 */
  fields: FieldDef[];
  /** 卡片标题字段 ID（默认取首个 string 字段） */
  titleField?: string;
  /** 卡片封面字段 ID（默认取首个 image 字段） */
  coverField?: string;
  /** 副标题字段 ID */
  subtitleField?: string;
  /** 自定义能力按钮列表（在卡片操作区渲染） */
  customActions?: CustomCapabilityBinding[];
  /** AI Action 按钮列表（在卡片操作区渲染，调用 LLM 生成文本） */
  aiActions?: AIActionDef[];
  /** 是否加载中 */
  loading?: boolean;
}>(), {
  titleField: '',
  coverField: '',
  subtitleField: '',
  customActions: () => [],
  aiActions: () => [],
  loading: false,
});

const emit = defineEmits<{
  (e: 'row-click', row: Record<string, any>): void;
  (e: 'edit', row: Record<string, any>): void;
  (e: 'delete', row: Record<string, any>): void;
  (e: 'custom-action', payload: { capabilityId: string; row: Record<string, any> }): void;
  (e: 'ai-action', payload: { actionId: string; row: Record<string, any> }): void;
}>();

/** 标题字段 */
const titleFieldId = computed(() => {
  if (props.titleField) return props.titleField;
  return props.fields.find(f => f.type === 'string')?.id ?? 'id';
});

/** 封面字段：优先用配置，否则取首个 image 字段，再退化为 string 字段（可能存 URL） */
const coverFieldId = computed(() => {
  if (props.coverField) return props.coverField;
  const imageField = props.fields.find(f => f.type === 'image');
  if (imageField) return imageField.id;
  // 兜底：若配置了 coverField 指向 string 字段（用户存图片 URL），也支持
  return '';
});

/** 副标题字段 */
const subtitleFieldId = computed(() => props.subtitleField ?? '');

/**
 * 获取封面 URL
 *
 * 支持的存储格式：
 * - image 字段（ImageUploader）：base64 Data URL（data:image/...）
 * - string 字段：网络图片 URL（http/https）或本地路径
 * - file 字段（FileUploader）：JSON 字符串 {name, type, size, data}
 */
function getCover(row: Record<string, any>): string {
  if (!coverFieldId.value) return '';
  const val = row[coverFieldId.value];
  if (!val) return '';
  if (typeof val !== 'string') return '';
  // FileUploader 存的是 JSON 字符串
  if (val.startsWith('{')) {
    try {
      const parsed = JSON.parse(val);
      return parsed.data ?? '';
    } catch {
      return val;
    }
  }
  return val;
}

/** 获取标题文本 */
function getTitle(row: Record<string, any>): string {
  return String(row[titleFieldId.value] ?? '(无标题)');
}

/** 获取副标题 */
function getSubtitle(row: Record<string, any>): string {
  if (!subtitleFieldId.value) return '';
  return String(row[subtitleFieldId.value] ?? '');
}
</script>

<template>
  <div class="widget-gallery">
    <div v-if="loading" class="state-block">
      <div class="loading-spinner"></div>
      <span>加载中...</span>
    </div>
    <div v-else-if="rows.length === 0" class="empty-state">
      <div class="face">·︿·</div>
      <div class="title">暂无数据</div>
    </div>

    <div v-else class="gallery-grid">
      <div
        v-for="row in rows"
        :key="row.id"
        class="gallery-card card card-hover"
        @click="emit('row-click', row)"
      >
        <div v-if="getCover(row)" class="card-cover">
          <img :src="getCover(row)" :alt="getTitle(row)" class="cover-img" />
        </div>

        <!-- 操作区固定在卡片右上角覆盖显示，无封面时不占额外高度 -->
        <div class="card-actions" @click.stop>
          <button class="card-btn" type="button" @click="emit('edit', row)">编辑</button>
          <button
            v-for="cap in customActions"
            :key="cap.capabilityId"
            class="card-btn card-btn-custom"
            type="button"
            @click="emit('custom-action', { capabilityId: cap.capabilityId, row })"
          >{{ cap.buttonLabel }}</button>
          <button
            v-for="act in aiActions"
            :key="act.id"
            class="card-btn card-btn-ai"
            type="button"
            @click="emit('ai-action', { actionId: act.id, row })"
          >{{ act.buttonLabel }}</button>
          <button class="card-btn card-btn-danger" type="button" @click="emit('delete', row)">删除</button>
        </div>

        <div class="card-body">
          <div class="card-title" :title="getTitle(row)">{{ getTitle(row) }}</div>
          <div v-if="getSubtitle(row)" class="card-subtitle">{{ getSubtitle(row) }}</div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.widget-gallery {
  width: 100%;
}

.gallery-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: 16px;
}

/* 卡片底座由全局 .card / .card-hover 提供；本地仅留定位、圆角裁剪与布局 */
.gallery-card {
  position: relative;
  overflow: hidden;
  cursor: pointer;
  transition: border-color 0.15s;
}

/* 封面：仅有真实封面时才渲染（无封面由 v-if 直接省略，避免 140px 空块） */
.card-cover {
  width: 100%;
  height: 140px;
  background: var(--input-bg);
  overflow: hidden;
}

.cover-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

/* 操作区：绝对定位于卡片右上角，不占用文档流高度（卡片需 position:relative） */
.card-actions {
  position: absolute;
  top: 6px;
  right: 6px;
  display: flex;
  gap: 4px;
  opacity: 0;
  transition: opacity 0.15s;
}

.gallery-card:hover .card-actions {
  opacity: 1;
}

.card-btn {
  padding: 2px 8px;
  background: rgba(0, 0, 0, 0.6);
  border: none;
  border-radius: var(--radius-sm);
  color: #fff;
  font-size: var(--fs-sm);
  cursor: pointer;
  backdrop-filter: blur(4px);
}

.card-btn:hover {
  background: rgba(0, 0, 0, 0.8);
}

.card-btn-danger:hover {
  background: var(--error);
}

.card-btn-ai:hover {
  background: var(--accent);
  color: var(--bg);
}

.card-body {
  padding: 8px 10px;
}

.card-title {
  font-size: var(--fs-base);
  font-weight: 500;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.card-subtitle {
  margin-top: 2px;
  font-size: var(--fs-sm);
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
