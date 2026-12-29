<script setup lang="ts">
/**
 * Timeline Widget — 时间线视图
 *
 * 视图级 Widget，按日期/日期时间字段倒序展示记录。
 * 适用于日志、活动记录、待办事项等时间敏感数据。
 *
 * 每条记录显示为时间轴上的节点，含时间标签与标题
 */
import { computed } from 'vue';
import { Pencil } from 'lucide-vue-next';
import type { FieldDef } from '../../aaa-runtime/types';

const props = withDefaults(defineProps<{
  /** 数据行 */
  rows: Record<string, any>[];
  /** 字段定义列表 */
  fields: FieldDef[];
  /** 时间字段 ID（date 或 datetime 类型） */
  timeField: string;
  /** 标题字段 ID（默认取首个 string 字段） */
  titleField?: string;
  /** 描述字段 ID */
  descField?: string;
  /** 是否加载中 */
  loading?: boolean;
}>(), {
  titleField: '',
  descField: '',
  loading: false,
});

const emit = defineEmits<{
  (e: 'row-click', row: Record<string, any>): void;
  (e: 'edit', row: Record<string, any>): void;
}>();

/** 时间字段定义 */
const timeFieldDef = computed<FieldDef | undefined>(() =>
  props.fields.find(f => f.id === props.timeField),
);

/** 标题字段 ID */
const titleFieldId = computed(() => {
  if (props.titleField) return props.titleField;
  return props.fields.find(f => f.type === 'string')?.id ?? 'id';
});

/** 按时间倒序排序后的数据 */
const sortedRows = computed(() => {
  return [...props.rows].sort((a, b) => {
    const va = a[props.timeField];
    const vb = b[props.timeField];
    if (!va && !vb) return 0;
    if (!va) return 1;
    if (!vb) return -1;
    return String(vb).localeCompare(String(va));
  });
});

/** 格式化时间显示 */
function formatTime(value: any): string {
  if (!value) return '未知时间';
  const str = String(value);
  // ISO 字符串截取前 16 位
  if (str.length >= 16) return str.slice(0, 16).replace('T', ' ');
  return str;
}

function getTitle(row: Record<string, any>): string {
  return String(row[titleFieldId.value] ?? '(无标题)');
}

function getDesc(row: Record<string, any>): string {
  if (!props.descField) return '';
  return String(row[props.descField] ?? '');
}
</script>

<template>
  <div class="widget-timeline">
    <div v-if="loading" class="state-block">
      <div class="loading-spinner"></div>
      <span>加载中...</span>
    </div>
    <div v-else-if="!timeFieldDef" class="empty-state">
      <div class="face">·︿·</div>
      <div class="title">时间字段「{{ timeField }}」不存在</div>
    </div>
    <div v-else-if="rows.length === 0" class="empty-state">
      <div class="face">·︿·</div>
      <div class="title">暂无数据</div>
    </div>

    <div v-else class="timeline-list">
      <div
        v-for="(row, idx) in sortedRows"
        :key="row.id ?? idx"
        class="timeline-item"
        @click="emit('row-click', row)"
      >
        <div class="timeline-marker">
          <div class="marker-dot"></div>
          <div v-if="idx < sortedRows.length - 1" class="marker-line"></div>
        </div>

        <div class="timeline-content">
          <div class="content-head">
            <span class="content-time">{{ formatTime(row[timeField]) }}</span>
            <button
              class="icon-btn content-edit"
              type="button"
              title="编辑"
              aria-label="编辑"
              @click.stop="emit('edit', row)"
            >
              <Pencil :size="13" />
            </button>
          </div>
          <div class="content-title">{{ getTitle(row) }}</div>
          <div v-if="getDesc(row)" class="content-desc">{{ getDesc(row) }}</div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.widget-timeline {
  width: 100%;
  padding: 16px 0;
}

.timeline-list {
  position: relative;
  padding-left: 8px;
}

.timeline-item {
  display: flex;
  gap: 16px;
  padding-bottom: 16px;
  cursor: pointer;
}

.timeline-item:hover .content-title {
  color: var(--accent);
}

.timeline-marker {
  position: relative;
  flex-shrink: 0;
  width: 12px;
  padding-top: 4px;
}

.marker-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: var(--accent);
  border: 2px solid var(--panel);
  box-shadow: 0 0 0 1px var(--accent);
  position: relative;
  z-index: 1;
}

/* 竖线：用主题弱描边令牌（--line 在暗色下仅 6% 白，2px 竖线几乎不可见） */
.marker-line {
  position: absolute;
  top: 16px;
  left: 50%;
  transform: translateX(-50%);
  width: 2px;
  height: calc(100% + 16px);
  background: var(--border-soft);
}

.timeline-content {
  position: relative;
  flex: 1;
  min-width: 0;
  padding-bottom: 8px;
}

/* 时间行：时间在左、编辑钮常显在右 */
.content-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 2px;
}

/* 时间标签：mono + 表格数字，与日志簿时刻轨同一套数字语言 */
.content-time {
  font-family: var(--mono);
  font-size: var(--fs-sm);
  font-variant-numeric: tabular-nums;
  color: var(--text-3);
}

.content-edit {
  width: 24px;
  height: 24px;
  flex: none;
}

.content-title {
  font-size: var(--fs-md);
  font-weight: 500;
  color: var(--text);
  transition: color 0.12s;
}

.content-desc {
  margin-top: 4px;
  font-size: var(--fs-sm);
  color: var(--text-2);
  line-height: 1.5;
}
</style>
