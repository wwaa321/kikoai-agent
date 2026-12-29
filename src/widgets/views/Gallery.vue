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
import { Pencil, Trash2 } from 'lucide-vue-next';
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

        <div class="card-body">
          <div class="card-title" :title="getTitle(row)">{{ getTitle(row) }}</div>
          <div v-if="getSubtitle(row)" class="card-subtitle" :title="getSubtitle(row)">{{ getSubtitle(row) }}</div>
        </div>

        <!-- 操作组常显：放在卡片底座条，与成品架卡脚同语言 -->
        <div class="card-foot" @click.stop>
          <button
            class="icon-btn foot-icon-btn"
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
            class="foot-chip"
            type="button"
            :title="cap.buttonLabel"
            @click="emit('custom-action', { capabilityId: cap.capabilityId, row })"
          >{{ cap.buttonLabel }}</button>
          <button
            v-for="act in aiActions"
            :key="act.id"
            class="foot-chip foot-chip-ai"
            type="button"
            :title="act.buttonLabel"
            @click="emit('ai-action', { actionId: act.id, row })"
          >{{ act.buttonLabel }}</button>
          <button
            class="icon-btn danger foot-icon-btn foot-danger"
            type="button"
            title="删除"
            aria-label="删除"
            @click="emit('delete', row)"
          >
            <Trash2 :size="14" />
          </button>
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

/* 卡片底座由全局 .card / .card-hover 提供；本地只补圆角档位与纵向布局 */
.gallery-card {
  position: relative;
  display: flex;
  flex-direction: column;
  border-radius: var(--r-lg);
  overflow: hidden;
  cursor: pointer;
  transition: border-color 0.12s;
}

/* 封面：仅有真实封面时才渲染（无封面由 v-if 直接省略，避免空块） */
.card-cover {
  width: 100%;
  height: 140px;
  flex: none;
  background: var(--chip-bg);
  overflow: hidden;
}

.cover-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.card-body {
  flex: 1;
  min-width: 0;
  padding: 10px 12px 8px;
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
  color: var(--text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 卡片底座条：与成品架卡脚同语言（panel-2 底 + 弱分隔线） */
.card-foot {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px;
  padding: 6px 8px;
  border-top: 1px solid var(--border-soft);
  background: var(--panel-2);
}

.foot-icon-btn {
  width: 26px;
  height: 26px;
}

.foot-danger {
  margin-left: auto;
}

.foot-chip {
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

.foot-chip:hover {
  border-color: var(--text-3);
  color: var(--text);
}

.foot-chip-ai:hover {
  border-color: rgba(var(--accent-rgb), 0.5);
  color: var(--accent);
}
</style>
