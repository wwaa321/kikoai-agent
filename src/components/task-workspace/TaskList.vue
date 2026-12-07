<script setup lang="ts">
/**
 * TaskList — 工单夹（任务列表）
 *
 * 职责：
 * 1. 展示工单卡片列表（编号 / 状态章 / 已交付页数 / 标题 / 描述 / 更新时间）
 * 2. 高亮当前选中的工单
 * 3. 暴露「新建工单」「删除」「完成」「归档」事件给父级
 *
 * 设计隐喻（工单夹）：一条任务 = 一张工单
 * - 卡头一行 mono：`WO-2F7C` 工单号 → 状态章（在办 / 已结 / 归档）→ 右侧「07 页」
 *   页数 = 这张工单已经交付了多少页内容（不是"第几版"，任务不是版本迭代）
 * - 工单号取 id 前 4 位拼成（库里没有人类可读编号，不新增字段）
 * - 选中态只用浅底 + 描边转强调，本屏唯一的实心强调留给右栏的「发送」
 * - 卡脚右侧的完成 / 归档 / 删除只在 hover 时浮现，避免常态视觉噪声
 * - 页脚是 mono 台账：共 N 张工单 · 在办 M
 *
 * 交互保留：
 * - 搜索关键词（标题 / 描述，不区分大小写）
 * - 状态筛选（全部 / 在办 / 已结 / 归档）
 * - 删除二次点击确认（不用原生 confirm），3 秒后自动撤销
 * - 归档工单不可选中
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

/** 筛选标签（文案与状态章保持一致：在办 / 已结 / 归档） */
const statusFilterOptions: { value: 'all' | TaskStatus; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'active', label: '在办' },
  { value: 'completed', label: '已结' },
  { value: 'archived', label: '归档' },
];

/** 状态章文案（三字以内，印在 mono 小章里） */
const statusStamps: Record<TaskStatus, string> = {
  active: '在办',
  completed: '已结',
  archived: '归档',
};

/** 状态章样式类 */
const statusStampClass: Record<TaskStatus, string> = {
  active: 'st-active',
  completed: 'st-done',
  archived: 'st-archived',
};

/** 各筛选下的条数（印在筛选标签后的 mono 数字） */
const statusCounts = computed<Record<'all' | TaskStatus, number>>(() => {
  const counts = { all: props.tasks.length, active: 0, completed: 0, archived: 0 };
  for (const task of props.tasks) counts[task.status] += 1;
  return counts;
});

/** 在办工单数（页脚台账用） */
const activeCount = computed(() => statusCounts.value.active);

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

/** 两位补零（页数 / 条数 / 工单号统一宽度） */
function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * 工单号：`WO-` + id 前 4 位
 * 库里只有 uuid，没有人类可读编号；这里只做展示派生，不写回数据库。
 */
function workOrderNo(id: string): string {
  return `WO-${id.replace(/-/g, '').slice(0, 4).toUpperCase()}`;
}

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
  <div class="rail">
    <!-- 工单夹抬头 -->
    <header class="rail-head">
      <span class="brand-label">Work Orders</span>
      <div class="rail-title-row">
        <h2>任务工作空间</h2>
        <button class="btn-new" :disabled="loading" @click="emit('create')">
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14" /><path d="M5 12h14" /></svg>
          新建
        </button>
      </div>
      <p class="rail-sub">一条工单推进一件事，每次交付一页内容。</p>
    </header>

    <!-- 搜索与筛选 -->
    <div class="rail-tools">
      <div class="search-box">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="11" cy="11" r="7" /><path d="m16.5 16.5 4 4" /></svg>
        <input
          v-model="searchKeyword"
          class="search-input"
          type="text"
          placeholder="搜索工单标题或描述"
          autocomplete="off"
        />
        <button v-if="searchKeyword" class="search-clear" title="清除" @click="clearSearch">
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12" /><path d="M18 6 6 18" /></svg>
        </button>
      </div>
      <div class="rail-filters">
        <button
          v-for="opt in statusFilterOptions"
          :key="opt.value"
          class="filter-btn"
          :class="{ active: statusFilter === opt.value }"
          @click="statusFilter = opt.value"
        >
          {{ opt.label }} <b>{{ pad2(statusCounts[opt.value]) }}</b>
        </button>
      </div>
    </div>

    <!-- 空态：一张工单都没有 -->
    <div v-if="!hasTasks" class="rail-empty">
      <span class="empty-face">[ &nbsp;]</span>
      <span class="empty-title">还没有工单</span>
      <span class="empty-hint">点右上角「新建」开第一张</span>
    </div>

    <!-- 空态：筛选/搜索后无匹配 -->
    <div v-else-if="filteredTasks.length === 0" class="rail-empty">
      <span class="empty-face">[ ? ]</span>
      <span class="empty-title">没有匹配的工单</span>
      <span class="empty-hint">换个关键词，或把状态切回「全部」</span>
    </div>

    <!-- 工单卡列表 -->
    <div v-else class="rail-list">
      <article
        v-for="task in filteredTasks"
        :key="task.id"
        class="wo"
        :class="{
          'is-active': task.id === activeTaskId,
          'is-archived': task.status === 'archived',
        }"
        @click="handleSelect(task)"
      >
        <div class="wo-top">
          <span class="wo-no">{{ workOrderNo(task.id) }}</span>
          <span class="wo-state" :class="statusStampClass[task.status]">{{ statusStamps[task.status] }}</span>
          <span class="wo-rev">{{ pad2(task.frameCount) }} 页</span>
        </div>

        <h3 class="wo-title">{{ task.title }}</h3>
        <p class="wo-desc">{{ task.description || '（无描述）' }}</p>

        <div class="wo-foot">
          <span class="wo-time">{{ formatRelativeTime(task.updatedAt) }}</span>
          <span class="wo-actions">
            <!-- 完成：仅在进行中工单上出现 -->
            <button
              v-if="task.status === 'active'"
              class="icon-btn ok"
              title="标记完成"
              @click="handleComplete(task, $event)"
            >
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 12.5 9.5 18 20 6.5" /></svg>
            </button>
            <!-- 归档：已归档工单不再出现 -->
            <button
              v-if="task.status !== 'archived'"
              class="icon-btn"
              title="归档"
              @click="handleArchive(task, $event)"
            >
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7h18v13H3z" /><path d="M2 4h20v3H2z" /><path d="M10 12h4" /></svg>
            </button>
            <!-- 删除：二次点击确认 -->
            <button
              class="icon-btn danger"
              :class="{ confirming: pendingDeleteId === task.id }"
              :title="pendingDeleteId === task.id ? '再次点击确认删除' : '删除'"
              @click.stop="handleDelete(task)"
            >
              <span v-if="pendingDeleteId === task.id" class="confirm-text">确认?</span>
              <svg v-else width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18" /><path d="M9 6V4h6v2" /><path d="M6 6l1 14h10l1-14" /></svg>
            </button>
          </span>
        </div>
      </article>
    </div>

    <!-- 台账页脚 -->
    <footer class="rail-foot">
      共 <b>{{ pad2(tasks.length) }}</b> 张工单 · 在办 <b>{{ pad2(activeCount) }}</b>
    </footer>
  </div>
</template>

<style scoped>
/* 工单夹：竖排 —— 抬头 / 工具 / 列表（可滚） / 台账
   背景保持透明（页面底色），分栏靠外层一条竖线，避免再叠一层面板 */
.rail {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  overflow: hidden;
}

/* ===== 抬头 ===== */
.rail-head {
  flex: none;
  padding: 16px 14px 12px;
  border-bottom: 1px solid var(--border);
}

.brand-label {
  display: block;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--text-3);
  margin-bottom: 6px;
}

.rail-title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.rail-title-row h2 {
  font-size: 15px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text);
  margin: 0;
}

/* 「新建」用描边强调：本屏唯一的实心强调留给右栏「发送」 */
.btn-new {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 9px;
  border: 1px solid rgba(var(--accent-rgb), 0.5);
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--accent);
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  flex: none;
  transition: background 0.12s, border-color 0.12s;
}

.btn-new:hover:not(:disabled) {
  background: var(--accent-soft);
  border-color: var(--accent);
}

.btn-new:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.rail-sub {
  margin-top: 6px;
  font-size: 10.5px;
  line-height: 1.6;
  color: var(--text-3);
}

/* ===== 工具区（搜索 + 筛选） ===== */
.rail-tools {
  flex: none;
  padding: 10px 14px 0;
}

.search-box {
  position: relative;
  display: flex;
  align-items: center;
}

.search-box > svg {
  position: absolute;
  left: 8px;
  color: var(--text-3);
  pointer-events: none;
}

.search-input {
  width: 100%;
  height: 30px;
  padding: 0 26px 0 26px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--panel);
  color: var(--text);
  font-family: inherit;
  font-size: 11.5px;
  outline: none;
  transition: border-color 0.12s;
}

.search-input::placeholder {
  color: var(--text-3);
}

.search-input:focus {
  border-color: var(--text-3);
}

.search-clear {
  position: absolute;
  right: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  border: 0;
  border-radius: 3px;
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
  transition: background 0.12s, color 0.12s;
}

.search-clear:hover {
  background: var(--hover);
  color: var(--text);
}

/* 状态筛选：mono 计数标签，不做胶囊堆 */
.rail-filters {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-top: 8px;
  flex-wrap: wrap;
}

.filter-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 6px;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: var(--text-3);
  font-family: inherit;
  font-size: 10.5px;
  cursor: pointer;
  transition: background 0.12s, color 0.12s, border-color 0.12s;
}

.filter-btn b {
  font-family: var(--mono);
  font-size: 10px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}

.filter-btn:hover {
  color: var(--text);
  background: var(--hover);
}

.filter-btn.active {
  color: var(--accent);
  background: var(--accent-soft);
  border-color: rgba(var(--accent-rgb), 0.3);
}

/* ===== 列表 ===== */
.rail-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  scrollbar-gutter: stable;
  padding: 10px 10px 14px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

/* ===== 工单卡 ===== */
.wo {
  position: relative;
  padding: 9px 10px 8px;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--panel);
  cursor: pointer;
  transition: border-color 0.12s, background 0.12s;
}

.wo:hover {
  border-color: var(--text-3);
}

/* 选中：浅底 + 描边转强调，不做实心块 */
.wo.is-active {
  border-color: rgba(var(--accent-rgb), 0.45);
  background: var(--accent-soft);
}

.wo.is-archived {
  cursor: default;
}

.wo-top {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 5px;
}

.wo-no {
  font-family: var(--mono);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.06em;
  color: var(--text-3);
}

.wo.is-active .wo-no {
  color: var(--accent);
}

/* 状态章 */
.wo-state {
  display: inline-flex;
  align-items: center;
  height: 15px;
  padding: 0 4px;
  border: 1px solid var(--border);
  border-radius: 3px;
  font-family: var(--mono);
  font-size: 9.5px;
  letter-spacing: 0.04em;
  color: var(--text-3);
  background: var(--panel-2);
}

.wo-state.st-active {
  color: var(--ok);
  border-color: color-mix(in srgb, var(--ok) 35%, transparent);
  background: var(--ok-soft);
}

.wo-state.st-done {
  color: var(--text-2);
  border-color: var(--border);
}

.wo-state.st-archived {
  color: var(--text-3);
  border-style: dashed;
  background: transparent;
}

.wo-rev {
  margin-left: auto;
  font-family: var(--mono);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  color: var(--text-3);
}

.wo-title {
  font-size: 12.5px;
  font-weight: 500;
  line-height: 1.45;
  color: var(--text);
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wo.is-archived .wo-title {
  color: var(--text-2);
}

.wo-desc {
  margin-top: 3px;
  font-size: 10.5px;
  line-height: 1.55;
  color: var(--text-3);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.wo-foot {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 7px;
  min-height: 18px;
}

.wo-time {
  font-family: var(--mono);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  color: var(--text-3);
}

/* 操作区：hover / 键盘聚焦时才浮现 */
.wo-actions {
  display: flex;
  align-items: center;
  gap: 1px;
  margin-left: auto;
  opacity: 0;
  transition: opacity 0.12s;
}

.wo:hover .wo-actions,
.wo:focus-within .wo-actions {
  opacity: 1;
}

.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
  font-family: inherit;
  transition: background 0.12s, color 0.12s;
}

.icon-btn:hover {
  background: var(--hover);
  color: var(--text);
}

.icon-btn.danger:hover {
  background: var(--danger-soft);
  color: var(--danger);
}

.icon-btn.ok:hover {
  background: var(--ok-soft);
  color: var(--ok);
}

/* 删除二次确认：图标位换成 mono 文案，宽度自适应 */
.icon-btn.confirming {
  width: auto;
  padding: 0 5px;
  background: var(--danger-soft);
  color: var(--danger);
}

.confirm-text {
  font-family: var(--mono);
  font-size: 9.5px;
  letter-spacing: 0.02em;
  white-space: nowrap;
}

/* ===== 空态 ===== */
.rail-empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 54px 12px;
  text-align: center;
}

.empty-face {
  font-family: var(--mono);
  font-size: 13px;
  letter-spacing: 0.1em;
  color: var(--text-3);
}

.empty-title {
  font-size: 12px;
  color: var(--text-2);
}

.empty-hint {
  font-size: 10.5px;
  color: var(--text-3);
  line-height: 1.6;
}

/* ===== 台账页脚 ===== */
.rail-foot {
  flex: none;
  padding: 8px 14px;
  border-top: 1px solid var(--border);
  font-family: var(--mono);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.04em;
  color: var(--text-3);
}

.rail-foot b {
  color: var(--text-2);
  font-weight: 500;
}

/* 窄栏：筛选行挤成一行，别折出第二排 */
@media (max-width: 980px) {
  .rail-tools {
    padding: 10px 10px 0;
  }

  .rail-filters {
    gap: 0;
  }

  .filter-btn {
    padding: 0 3px;
    font-size: 10px;
  }
}
</style>
