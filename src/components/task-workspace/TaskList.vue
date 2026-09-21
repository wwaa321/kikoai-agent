<script setup lang="ts">
/**
 * TaskList — 任务列表
 *
 * 职责：
 * 1. 展示任务卡片列表（标题/描述/状态/帧数/时间）
 * 2. 高亮当前选中的任务
 * 3. 暴露「新建任务」「删除」「完成」「归档」事件给父级
 *
 * 设计要点：
 * - 卡片按 updatedAt 倒序排列（最新更新在最前）
 * - 状态徽章：active 绿 / completed 灰 / archived 暗
 * - 删除操作使用「双击确认」替代原生 confirm()，符合项目规范
 */
import { computed, ref, onBeforeUnmount } from 'vue';
import type { TaskListItem, TaskStatus } from '../../task-workspace/types';

defineOptions({ name: 'TaskList' });

const props = withDefaults(defineProps<{
  /** 任务列表 */
  tasks: TaskListItem[];
  /** 当前选中任务 ID */
  activeTaskId?: string | null;
  /** 是否加载中 */
  loading?: boolean;
}>(), {
  activeTaskId: null,
  loading: false,
});

const emit = defineEmits<{
  /** 选中任务 */
  (e: 'select', taskId: string): void;
  /** 新建任务 */
  (e: 'create'): void;
  /** 删除任务 */
  (e: 'delete', taskId: string): void;
  /** 完成任务 */
  (e: 'complete', taskId: string): void;
  /** 归档任务 */
  (e: 'archive', taskId: string): void;
}>();

/** 待确认删除的任务 ID（用于双击确认机制） */
const pendingDeleteId = ref<string | null>(null);
// 删除确认状态自动取消的定时器句柄，组件卸载时需清理
let deleteConfirmTimer: ReturnType<typeof setTimeout> | null = null;

/** 搜索关键词 */
const searchKeyword = ref('');
/** 状态筛选（'all' 表示全部） */
const statusFilter = ref<'all' | TaskStatus>('all');

/** 状态优先级：active(0) > completed(1) > archived(2)，用于排序分组 */
const statusOrder: Record<TaskStatus, number> = {
  active: 0,
  completed: 1,
  archived: 2,
};

/** 状态筛选选项 */
const statusFilterOptions: { value: 'all' | TaskStatus; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'active', label: '进行中' },
  { value: 'completed', label: '已完成' },
  { value: 'archived', label: '已归档' },
];

/** 状态徽章文案映射 */
const statusLabels: Record<TaskStatus, string> = {
  active: '进行中',
  completed: '已完成',
  archived: '已归档',
};

/**
 * 排序后的任务
 * 规则：先按状态优先级（active > completed > archived）分组，
 * 同状态内再按 updatedAt 倒序（最新更新在前）。
 * 这样归档/已完成任务不会因为 updatedAt 较新而排在进行中任务上方。
 */
const sortedTasks = computed(() => {
  return [...props.tasks].sort((a, b) => {
    const orderDiff = statusOrder[a.status] - statusOrder[b.status];
    if (orderDiff !== 0) return orderDiff;
    return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
  });
});

/**
 * 过滤后的任务（搜索 + 状态筛选）
 * 1. 状态筛选：仅展示选中状态的任务（'all' 表示不过滤）
 * 2. 关键词搜索：匹配标题或描述（不区分大小写）
 */
const filteredTasks = computed(() => {
  let list = sortedTasks.value;
  // 状态筛选
  if (statusFilter.value !== 'all') {
    list = list.filter(t => t.status === statusFilter.value);
  }
  // 关键词搜索
  const kw = searchKeyword.value.trim().toLowerCase();
  if (kw) {
    list = list.filter(t => {
      return (
        t.title.toLowerCase().includes(kw) ||
        (t.description || '').toLowerCase().includes(kw)
      );
    });
  }
  return list;
});

/** 是否存在任务（用于区分"无任务"与"无匹配结果"两种空态） */
const hasTasks = computed(() => props.tasks.length > 0);

/** 清除搜索关键词 */
function clearSearch() {
  searchKeyword.value = '';
}

/** 处理任务选中 */
function handleSelect(task: TaskListItem) {
  // 归档任务不可选中（仅展示）
  if (task.status === 'archived') return;
  emit('select', task.id);
}

/** 处理删除：第一次点击标记，第二次点击真正删除 */
function handleDelete(task: TaskListItem) {
  if (pendingDeleteId.value === task.id) {
    emit('delete', task.id);
    pendingDeleteId.value = null;
    // 确认删除后清理定时器
    if (deleteConfirmTimer) {
      clearTimeout(deleteConfirmTimer);
      deleteConfirmTimer = null;
    }
  } else {
    pendingDeleteId.value = task.id;
    // 清理上一个定时器，防止多个任务快速切换删除时定时器叠加
    if (deleteConfirmTimer) {
      clearTimeout(deleteConfirmTimer);
      deleteConfirmTimer = null;
    }
    // 3 秒后自动取消确认状态
    deleteConfirmTimer = setTimeout(() => {
      if (pendingDeleteId.value === task.id) {
        pendingDeleteId.value = null;
      }
      deleteConfirmTimer = null;
    }, 3000);
  }
}

// 组件卸载时清理定时器，防止操作已销毁的 ref
onBeforeUnmount(() => {
  if (deleteConfirmTimer) {
    clearTimeout(deleteConfirmTimer);
    deleteConfirmTimer = null;
  }
});

/** 处理完成 */
function handleComplete(task: TaskListItem, e: Event) {
  e.stopPropagation();
  if (task.status === 'active') {
    emit('complete', task.id);
  }
}

/** 处理归档 */
function handleArchive(task: TaskListItem, e: Event) {
  e.stopPropagation();
  if (task.status !== 'archived') {
    emit('archive', task.id);
  }
}

/** 格式化相对时间 */
function formatRelativeTime(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const diff = now.getTime() - d.getTime();
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} 天前`;
  return d.toLocaleDateString('zh-CN');
}
</script>

<template>
  <div class="tw-task-list">
    <!-- 列表头部 -->
    <header class="tl-header">
      <h2 class="tl-title">任务工作空间</h2>
      <button class="tl-create-btn" @click="emit('create')" :disabled="loading">
        + 新建任务
      </button>
    </header>

    <!-- 搜索与筛选工具栏（仅有任务时显示） -->
    <div v-if="hasTasks" class="tl-toolbar">
      <!-- 搜索框 -->
      <div class="tl-search">
        <span class="tl-search-icon">🔍</span>
        <input
          v-model="searchKeyword"
          type="text"
          class="tl-search-input"
          placeholder="搜索任务标题或描述..."
        />
        <button v-if="searchKeyword" class="tl-search-clear" @click="clearSearch" title="清除">✕</button>
      </div>
      <!-- 状态筛选标签 -->
      <div class="tl-filters">
        <button
          v-for="opt in statusFilterOptions"
          :key="opt.value"
          class="tl-filter-btn"
          :class="{ active: statusFilter === opt.value }"
          @click="statusFilter = opt.value"
        >{{ opt.label }}</button>
      </div>
    </div>

    <!-- 空态：无任务 -->
    <div v-if="!hasTasks" class="tl-empty">
      <div class="tl-empty-icon">📋</div>
      <p class="tl-empty-text">还没有任务</p>
      <p class="tl-empty-hint">点击右上角「新建任务」开始</p>
    </div>

    <!-- 空态：无匹配结果 -->
    <div v-else-if="filteredTasks.length === 0" class="tl-empty">
      <div class="tl-empty-icon">🔍</div>
      <p class="tl-empty-text">未找到匹配的任务</p>
      <p class="tl-empty-hint">尝试调整搜索关键词或筛选条件</p>
    </div>

    <!-- 任务卡片列表 -->
    <div v-else class="tl-cards">
      <article
        v-for="task in filteredTasks"
        :key="task.id"
        class="tl-card"
        :class="{
          'is-active': task.id === activeTaskId,
          'is-archived': task.status === 'archived',
        }"
        @click="handleSelect(task)"
      >
        <!-- 卡片头部 -->
        <div class="tl-card-header">
          <span class="tl-status-badge" :class="`status-${task.status}`">
            {{ statusLabels[task.status] }}
          </span>
          <span class="tl-frame-count">{{ task.frameCount }} 帧</span>
        </div>

        <!-- 卡片标题 -->
        <h3 class="tl-card-title">{{ task.title }}</h3>
        <p class="tl-card-desc">{{ task.description || '（无描述）' }}</p>

        <!-- 卡片底部 -->
        <div class="tl-card-footer">
          <span class="tl-time">{{ formatRelativeTime(task.updatedAt) }}</span>
          <div class="tl-actions">
            <button
              v-if="task.status === 'active'"
              class="tl-action-btn"
              title="标记完成"
              @click="handleComplete(task, $event)"
            >完成</button>
            <button
              v-if="task.status !== 'archived'"
              class="tl-action-btn"
              title="归档"
              @click="handleArchive(task, $event)"
            >归档</button>
            <button
              class="tl-action-btn danger"
              :class="{ 'confirming': pendingDeleteId === task.id }"
              :title="pendingDeleteId === task.id ? '再次点击确认删除' : '删除'"
              @click.stop="handleDelete(task)"
            >
              {{ pendingDeleteId === task.id ? '确认删除?' : '删除' }}
            </button>
          </div>
        </div>
      </article>
    </div>
  </div>
</template>

<style scoped>
.tw-task-list {
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: hidden;
}

/* 头部 */
.tl-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 20px;
  border-bottom: 1px solid var(--line);
  flex-shrink: 0;
}

.tl-title {
  font-size: var(--fs-lg);
  font-weight: 600;
  color: var(--text);
  margin: 0;
}

.tl-create-btn {
  padding: 6px 12px;
  border-radius: var(--radius-md);
  border: none;
  background: var(--accent);
  color: #fff;
  font-size: var(--fs-base);
  cursor: pointer;
  transition: filter 0.15s;
}

.tl-create-btn:hover:not(:disabled) {
  filter: brightness(1.1);
}

.tl-create-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* 搜索与筛选工具栏 */
.tl-toolbar {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--line);
  flex-shrink: 0;
}

.tl-search {
  position: relative;
  display: flex;
  align-items: center;
}

.tl-search-icon {
  position: absolute;
  left: 8px;
  font-size: var(--fs-sm);
  opacity: 0.5;
  pointer-events: none;
}

.tl-search-input {
  width: 100%;
  padding: 6px 28px 6px 26px;
  border-radius: var(--radius-md);
  border: 1px solid var(--card-border);
  background: var(--card-bg);
  color: var(--text);
  font-size: var(--fs-sm);
  outline: none;
  transition: border-color 0.15s;
}

.tl-search-input:focus {
  border-color: var(--accent);
}

.tl-search-input::placeholder {
  color: var(--muted);
  opacity: 0.7;
}

.tl-search-clear {
  position: absolute;
  right: 6px;
  border: none;
  background: transparent;
  color: var(--muted);
  font-size: var(--fs-sm);
  cursor: pointer;
  padding: 2px 4px;
  border-radius: var(--radius-sm);
  line-height: 1;
}

.tl-search-clear:hover {
  color: var(--text);
  background: rgba(0, 0, 0, 0.05);
}

.tl-filters {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
}

.tl-filter-btn {
  padding: 3px 10px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--card-border);
  background: transparent;
  color: var(--muted);
  font-size: var(--fs-sm);
  cursor: pointer;
  transition: all 0.15s;
}

.tl-filter-btn:hover {
  color: var(--text);
  border-color: var(--text);
}

.tl-filter-btn.active {
  background: var(--accent);
  color: #fff;
  border-color: var(--accent);
}

/* 空态 */
.tl-empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 40px 20px;
  color: var(--muted);
}

.tl-empty-icon {
  font-size: 48px;
  margin-bottom: 12px;
  opacity: 0.5;
}

.tl-empty-text {
  font-size: var(--fs-md);
  margin: 0 0 4px;
  color: var(--text);
}

.tl-empty-hint {
  font-size: var(--fs-base);
  margin: 0;
}

/* 卡片列表 */
.tl-cards {
  flex: 1;
  overflow-y: auto;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.tl-card {
  padding: 12px 14px;
  background: var(--card-bg);
  border: 1px solid var(--card-border);
  border-radius: var(--radius-lg);
  cursor: pointer;
  transition: all 0.15s;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.tl-card:hover {
  border-color: var(--accent);
}

.tl-card.is-active {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px rgba(59, 130, 246, 0.15);
}

.tl-card.is-archived {
  opacity: 0.6;
  cursor: not-allowed;
}

/* 卡片头部 */
.tl-card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: var(--fs-sm);
}

.tl-status-badge {
  padding: 2px 8px;
  border-radius: var(--radius-lg);
  font-weight: 500;
}

.tl-status-badge.status-active {
  background: rgba(34, 197, 94, 0.15);
  color: var(--success);
}

.tl-status-badge.status-completed {
  background: rgba(107, 114, 128, 0.15);
  color: var(--muted);
}

.tl-status-badge.status-archived {
  background: rgba(107, 114, 128, 0.1);
  color: var(--muted);
}

.tl-frame-count {
  color: var(--muted);
}

/* 卡片标题与描述 */
.tl-card-title {
  font-size: var(--fs-md);
  font-weight: 600;
  color: var(--text);
  margin: 0;
  line-height: 1.4;
  word-break: break-word;
}

.tl-card-desc {
  font-size: var(--fs-sm);
  color: var(--muted);
  margin: 0;
  line-height: 1.5;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

/* 卡片底部 */
.tl-card-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 4px;
}

.tl-time {
  font-size: var(--fs-sm);
  color: var(--muted);
}

.tl-actions {
  display: flex;
  gap: 4px;
}

.tl-action-btn {
  padding: 3px 8px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--card-border);
  background: transparent;
  color: var(--muted);
  font-size: var(--fs-sm);
  cursor: pointer;
  transition: all 0.15s;
}

.tl-action-btn:hover {
  color: var(--text);
  border-color: var(--text);
}

.tl-action-btn.danger {
  color: var(--error);
  border-color: rgba(239, 68, 68, 0.3);
}

.tl-action-btn.danger:hover {
  background: rgba(239, 68, 68, 0.08);
}

.tl-action-btn.danger.confirming {
  background: var(--error);
  color: #fff;
  border-color: var(--error);
}
</style>
