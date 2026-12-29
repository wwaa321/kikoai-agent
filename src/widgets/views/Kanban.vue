<script setup lang="ts">
/**
 * Kanban Widget — 看板视图
 *
 * 视图级 Widget，按指定字段（通常为 enum 类型）将记录分组为多列。
 * 每列显示该分组下的记录卡片，支持横向滚动。
 *
 * 列定义来自 field.options 或 schema 中 enum 字段的选项；
 * 未匹配任何列的记录归入"未分组"列
 */
import { computed } from 'vue';
import { Pencil } from 'lucide-vue-next';
import type { FieldDef, CustomCapabilityBinding, AIActionDef } from '../../aaa-runtime/types';

const props = withDefaults(defineProps<{
  /** 数据行 */
  rows: Record<string, any>[];
  /** 字段定义列表 */
  fields: FieldDef[];
  /** 分组字段 ID（必须为 enum 类型） */
  groupField: string;
  /** 卡片标题字段 ID（默认取首个 string 字段） */
  titleField?: string;
  /** 自定义能力按钮列表（在卡片操作区渲染） */
  customActions?: CustomCapabilityBinding[];
  /** AI Action 按钮列表（在卡片操作区渲染，调用 LLM 生成文本） */
  aiActions?: AIActionDef[];
  /** 是否加载中 */
  loading?: boolean;
}>(), {
  titleField: '',
  customActions: () => [],
  aiActions: () => [],
  loading: false,
});

const emit = defineEmits<{
  (e: 'row-click', row: Record<string, any>): void;
  (e: 'edit', row: Record<string, any>): void;
  (e: 'custom-action', payload: { capabilityId: string; row: Record<string, any> }): void;
  (e: 'ai-action', payload: { actionId: string; row: Record<string, any> }): void;
}>();

/** 分组字段定义 */
const groupFieldDef = computed<FieldDef | undefined>(() =>
  props.fields.find(f => f.id === props.groupField),
);

/** 列定义（来自 enum 字段选项） */
const columns = computed<{ value: string; label: string }[]>(() => {
  if (!groupFieldDef.value?.options) return [];
  return groupFieldDef.value.options.map(o =>
    typeof o === 'string' ? { value: o, label: o } : o,
  );
});

/** 标题字段 ID */
const titleFieldId = computed(() => {
  if (props.titleField) return props.titleField;
  return props.fields.find(f => f.type === 'string')?.id ?? 'id';
});

/** 按列分组后的数据 */
const groupedRows = computed(() => {
  const groups = new Map<string, Record<string, any>[]>();
  for (const col of columns.value) {
    groups.set(col.value, []);
  }
  const ungrouped: Record<string, any>[] = [];

  for (const row of props.rows) {
    const val = row[props.groupField];
    if (val && groups.has(val)) {
      groups.get(val)!.push(row);
    } else {
      ungrouped.push(row);
    }
  }

  const result = columns.value.map(col => ({
    ...col,
    rows: groups.get(col.value) ?? [],
  }));

  if (ungrouped.length > 0) {
    result.push({ value: '__ungrouped__', label: '未分组', rows: ungrouped });
  }

  return result;
});

function getTitle(row: Record<string, any>): string {
  return String(row[titleFieldId.value] ?? '(无标题)');
}
</script>

<template>
  <div class="widget-kanban">
    <div v-if="loading" class="state-block">
      <div class="loading-spinner"></div>
      <span>加载中...</span>
    </div>
    <div v-else-if="!groupFieldDef" class="empty-state">
      <div class="face">·︿·</div>
      <div class="title">分组字段「{{ groupField }}」不存在</div>
    </div>
    <div v-else-if="columns.length === 0" class="empty-state">
      <div class="face">·︿·</div>
      <div class="title">分组字段未配置选项</div>
    </div>
    <div v-else-if="rows.length === 0" class="empty-state">
      <div class="face">·︿·</div>
      <div class="title">暂无数据</div>
    </div>

    <div v-else class="kanban-board">
      <div
        v-for="col in groupedRows"
        :key="col.value"
        class="kanban-column"
      >
        <div class="column-header">
          <span class="column-title">{{ col.label }}</span>
          <span class="count-tag">{{ col.rows.length }}</span>
        </div>

        <div class="column-body">
          <div
            v-for="row in col.rows"
            :key="row.id"
            class="kanban-card card card-hover"
            @click="emit('row-click', row)"
          >
            <div class="card-title" :title="getTitle(row)">{{ getTitle(row) }}</div>
            <!-- 操作组常显：卡片底部一行，不再 hover 才浮现 -->
            <div class="card-actions" @click.stop>
              <button
                v-for="cap in customActions"
                :key="cap.capabilityId"
                class="card-action-btn"
                type="button"
                :title="cap.buttonLabel"
                @click="emit('custom-action', { capabilityId: cap.capabilityId, row })"
              >{{ cap.buttonLabel }}</button>
              <button
                v-for="act in aiActions"
                :key="act.id"
                class="card-action-btn card-action-ai"
                type="button"
                :title="act.buttonLabel"
                @click="emit('ai-action', { actionId: act.id, row })"
              >{{ act.buttonLabel }}</button>
              <button
                class="icon-btn card-edit-btn"
                type="button"
                title="编辑"
                aria-label="编辑"
                @click="emit('edit', row)"
              >
                <Pencil :size="13" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.widget-kanban {
  width: 100%;
  height: 100%;
}

.kanban-board {
  display: flex;
  gap: 12px;
  overflow-x: auto;
  padding-bottom: 8px;
  min-height: 300px;
}

.kanban-column {
  flex: 0 0 240px;
  display: flex;
  flex-direction: column;
  background: var(--chip-bg);
  border: 1px solid var(--border-soft);
  border-radius: var(--r-lg);
  max-height: 100%;
  overflow: hidden;
}

.column-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 9px 12px;
  border-bottom: 1px solid var(--border-soft);
}

.column-title {
  font-size: var(--fs-base);
  font-weight: 500;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 分组计数：mono 数字与全局编号语言一致 */
.count-tag {
  flex: none;
  font-family: var(--mono);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--text-3);
}

.column-body {
  flex: 1;
  overflow-y: auto;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

/* 卡片底座由全局 .card / .card-hover 提供，本地仅留内距与常显操作行 */
.kanban-card {
  position: relative;
  padding: 10px 10px 6px;
  cursor: pointer;
}

.card-title {
  font-size: var(--fs-base);
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.card-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 8px;
  padding-top: 6px;
  border-top: 1px solid var(--border-soft);
}

.card-action-btn {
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

.card-action-btn:hover {
  border-color: var(--text-3);
  color: var(--text);
}

.card-action-ai:hover {
  border-color: rgba(var(--accent-rgb), 0.5);
  color: var(--accent);
}

.card-edit-btn {
  width: 26px;
  height: 26px;
}
</style>
