<script setup lang="ts">
import { ref, onMounted, computed } from 'vue';
import { NotificationService } from '../../services/NotificationService';
import { useModalA11y } from '../../composables/useModalA11y';

interface TodoItem {
  id: string;
  content: string;
  is_completed: number;
  priority: number;
  due_date: string | null;
  category: string | null;
  created_at: string;
  updated_at: string;
}

const todos = ref<TodoItem[]>([]);
const showForm = ref(false);
/** U-1: 模态框 a11y 增强（焦点陷阱/Esc/焦点转移） */
const showFormModalRef = ref<HTMLElement | null>(null);
const { modalAttrs: showFormModalAttrs } = useModalA11y(showForm, showFormModalRef, closeForm);
const editingId = ref<string | null>(null);
const formContent = ref('');
const formPriority = ref(0);
const formDueDate = ref('');
const isLoading = ref(false);
const searchQuery = ref('');
const activeFilter = ref('all');

/** 删除确认弹窗状态 */
const confirmVisible = ref(false);
/** U-1: 确认弹窗 a11y 增强 */
const confirmModalRef = ref<HTMLElement | null>(null);
const { modalAttrs: confirmModalAttrs } = useModalA11y(confirmVisible, confirmModalRef, onConfirmCancel);
const confirmTitle = ref('');
const confirmMessage = ref('');
const confirmDanger = ref(false);
let confirmResolve: ((value: boolean) => void) | null = null;

/** 显示确认弹窗，返回 Promise 等待用户操作 */
function showConfirm(title: string, message: string, danger = false): Promise<boolean> {
  confirmTitle.value = title;
  confirmMessage.value = message;
  confirmDanger.value = danger;
  confirmVisible.value = true;
  return new Promise(resolve => { confirmResolve = resolve; });
}

/** 确认弹窗 - 点击确定 */
function onConfirmOk() {
  confirmVisible.value = false;
  confirmResolve?.(true);
  confirmResolve = null;
}

/** 确认弹窗 - 点击取消 */
function onConfirmCancel() {
  confirmVisible.value = false;
  confirmResolve?.(false);
  confirmResolve = null;
}

const priorityLabels: Record<number, { text: string; cls: string }> = {
  0: { text: '普通', cls: 'tag-normal' },
  1: { text: '低优先', cls: 'tag-low' },
  2: { text: '中优先', cls: 'tag-mid' },
  3: { text: '高优先', cls: 'tag-high' },
};

const totalCount = computed(() => todos.value.length);
const completedCount = computed(() => todos.value.filter(t => t.is_completed).length);
const inProgressCount = computed(() => totalCount.value - completedCount.value);

const filteredTodos = computed(() => {
  let list = todos.value;

  if (searchQuery.value.trim()) {
    const q = searchQuery.value.toLowerCase();
    list = list.filter(t => t.content.toLowerCase().includes(q));
  }

  switch (activeFilter.value) {
    case 'today':
      list = list.filter(t => {
        if (!t.due_date) return false;
        const due = new Date(t.due_date);
        const now = new Date();
        return due.toDateString() === now.toDateString();
      });
      break;
    case 'upcoming':
      list = list.filter(t => {
        if (!t.due_date) return false;
        return new Date(t.due_date) > new Date();
      });
      break;
    case 'completed':
      list = list.filter(t => t.is_completed);
      break;
    case 'high':
      list = list.filter(t => t.priority >= 3 && !t.is_completed);
      break;
  }

  return list;
});

function formatTime(dateStr: string): string {
  try {
    const d = new Date(dateStr);
    const now = new Date();
    const diffMs = now.getTime() - d.getTime();
    const diffMin = Math.floor(diffMs / 60000);
    const diffHour = Math.floor(diffMs / 3600000);
    const diffDay = Math.floor(diffMs / 86400000);

    if (diffMin < 1) return '刚刚';
    if (diffMin < 60) return `${diffMin}分钟前`;
    if (diffHour < 24) return `${diffHour}小时前`;
    if (diffDay < 7) return `${diffDay}天前`;
    return d.toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' });
  } catch {
    return dateStr;
  }
}

function formatDueDate(dateStr: string): string {
  try {
    const d = new Date(dateStr);
    const now = new Date();
    if (d.toDateString() === now.toDateString()) return '今天';
    const tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);
    if (d.toDateString() === tomorrow.toDateString()) return '明天';
    const diffMs = d.getTime() - now.getTime();
    const diffDay = Math.ceil(diffMs / 86400000);
    if (diffDay < 0) return `已过期${Math.abs(diffDay)}天`;
    if (diffDay <= 7) return `${diffDay}天后`;
    return d.toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' });
  } catch {
    return dateStr;
  }
}

async function loadTodos() {
  isLoading.value = true;
  try {
    const rows = await window.electron.todo.list();
    todos.value = rows || [];
  } catch (e) {
    console.error('[TodolistView] Failed to load todos:', e);
    NotificationService.error('加载待办清单失败', 'todolist');
  } finally {
    isLoading.value = false;
  }
}

async function addTodo() {
  if (!formContent.value.trim()) return;
  try {
    if (editingId.value) {
      await window.electron.todo.update(editingId.value, {
        content: formContent.value.trim(),
        priority: formPriority.value,
        due_date: formDueDate.value || null,
      });
      NotificationService.success('待办已更新', 'todolist');
    } else {
      await window.electron.todo.add(
        formContent.value.trim(),
        formPriority.value,
        formDueDate.value || undefined
      );
      NotificationService.success('待办已添加', 'todolist');
    }
    formContent.value = '';
    formPriority.value = 0;
    formDueDate.value = '';
    editingId.value = null;
    showForm.value = false;
    await loadTodos();
  } catch (e) {
    console.error('[TodolistView] Failed to save todo:', e);
    NotificationService.error(editingId.value ? '更新待办失败' : '添加待办失败', 'todolist');
  }
}

async function completeTodo(id: string) {
  try {
    await window.electron.todo.complete(id);
    await loadTodos();
    NotificationService.success('待办已完成', 'todolist');
  } catch (e) {
    console.error('[TodolistView] Failed to complete todo:', e);
    NotificationService.error('完成待办失败', 'todolist');
  }
}

async function deleteTodo(id: string) {
  /* 弹出确认窗口，用户确认后才执行删除 */
  const ok = await showConfirm('删除待办', '确定删除此待办事项？此操作不可恢复。', true);
  if (!ok) return;
  try {
    await window.electron.todo.delete(id);
    await loadTodos();
    NotificationService.success('待办已删除', 'todolist');
  } catch (e) {
    console.error('[TodolistView] Failed to delete todo:', e);
    NotificationService.error('删除待办失败', 'todolist');
  }
}

function openForm() {
  editingId.value = null;
  formContent.value = '';
  formPriority.value = 0;
  formDueDate.value = '';
  showForm.value = true;
}

function editTodo(todo: TodoItem) {
  editingId.value = todo.id;
  formContent.value = todo.content;
  formPriority.value = todo.priority;
  formDueDate.value = todo.due_date || '';
  showForm.value = true;
}

function closeForm() {
  showForm.value = false;
  editingId.value = null;
  formContent.value = '';
  formPriority.value = 0;
  formDueDate.value = '';
}

onMounted(() => {
  loadTodos();
});
</script>

<template>
  <div class="todolist-view">
    <!-- 顶部栏 -->
    <header class="topbar">
      <div class="brand">
        <span class="brand-label">QUIET PRODUCTIVITY</span>
        <h2>待办清单</h2>
      </div>
      <div class="topbar-actions">
        <div class="search-box">
          <span class="search-icon">⌘</span>
          <input
            v-model="searchQuery"
            type="text"
            placeholder="搜索任务..."
            class="search-input"
          />
        </div>
        <button class="btn-create" @click="openForm">+ 新建</button>
      </div>
    </header>

    <!-- 统计栏 -->
    <section class="stats">
      <div class="stat-card">
        <div>
          <small>全部任务</small>
          <h2>{{ totalCount }}</h2>
        </div>
        <span class="stat-icon">◫</span>
      </div>
      <div class="stat-card">
        <div>
          <small>已完成</small>
          <h2>{{ completedCount }}</h2>
        </div>
        <span class="stat-icon">✓</span>
      </div>
      <div class="stat-card">
        <div>
          <small>进行中</small>
          <h2>{{ inProgressCount }}</h2>
        </div>
        <span class="stat-icon">⌛</span>
      </div>
    </section>

    <!-- 筛选栏 -->
    <div class="filter-bar">
      <div class="filters">
        <button
          class="filter-chip"
          :class="{ active: activeFilter === 'all' }"
          @click="activeFilter = 'all'"
        >全部</button>
        <button
          class="filter-chip"
          :class="{ active: activeFilter === 'today' }"
          @click="activeFilter = 'today'"
        >今天</button>
        <button
          class="filter-chip"
          :class="{ active: activeFilter === 'upcoming' }"
          @click="activeFilter = 'upcoming'"
        >即将到来</button>
        <button
          class="filter-chip"
          :class="{ active: activeFilter === 'completed' }"
          @click="activeFilter = 'completed'"
        >已完成</button>
        <button
          class="filter-chip"
          :class="{ active: activeFilter === 'high' }"
          @click="activeFilter = 'high'"
        >高优先</button>
      </div>
    </div>

    <!-- 内容区 -->
    <main class="content">
      <!-- 加载状态 -->
      <div v-if="isLoading" class="state-block">
        <div class="loading-spinner"></div>
        <p>加载中...</p>
      </div>

      <!-- 空状态 -->
      <div v-else-if="filteredTodos.length === 0" class="state-block">
        <div class="empty-icon">✅</div>
        <p class="empty-title">暂无待办事项</p>
        <p class="empty-hint">点击右下角按钮添加第一条待办</p>
      </div>

      <!-- 待办列表 -->
      <div v-else class="todo-list">
        <div
          v-for="todo in filteredTodos"
          :key="todo.id"
          class="todo-item"
          :class="{ completed: todo.is_completed }"
        >
          <button
            class="checkbox"
            :class="{ checked: todo.is_completed }"
            @click="completeTodo(todo.id)"
          >
            <span v-if="todo.is_completed" class="check-mark">✓</span>
          </button>

          <div class="todo-main">
            <h3 class="todo-title">{{ todo.content }}</h3>
            <div class="todo-footer">
              <span
                v-if="todo.priority > 0"
                class="tag"
                :class="priorityLabels[todo.priority]?.cls"
              >
                {{ priorityLabels[todo.priority]?.text }}
              </span>
              <span v-if="todo.category" class="tag tag-category">{{ todo.category }}</span>
              <span v-if="todo.due_date" class="time">
                📅 {{ formatDueDate(todo.due_date) }}
              </span>
              <span v-else class="time">{{ formatTime(todo.created_at) }}</span>
            </div>
          </div>

          <div class="todo-actions">
            <button class="action-btn" @click="editTodo(todo)" title="编辑">✎</button>
            <button class="action-btn" @click="deleteTodo(todo.id)" title="删除">✕</button>
          </div>
        </div>
      </div>
    </main>

    <!-- FAB 浮动按钮 -->
    <button class="fab" @click="openForm" title="新建待办">+</button>

    <!-- 创建模态框 -->
    <Teleport to="body">
      <div v-if="showForm" class="modal-overlay" @click.self="closeForm">
        <div class="modal-card" ref="showFormModalRef" v-bind="showFormModalAttrs">
          <div class="modal-header">
            <h3>{{ editingId ? '编辑待办' : '新建待办' }}</h3>
            <button class="modal-close" @click="closeForm">✕</button>
          </div>

          <div class="form-field">
            <label>内容</label>
            <input
              v-model="formContent"
              type="text"
              placeholder="待办内容..."
              class="form-input"
              @keyup.enter="addTodo"
            />
          </div>

          <div class="form-row">
            <div class="form-field form-field-half">
              <label>优先级</label>
              <select v-model="formPriority" class="form-select">
                <option :value="0">普通</option>
                <option :value="1">低</option>
                <option :value="2">中</option>
                <option :value="3">高</option>
              </select>
            </div>
            <div class="form-field form-field-half">
              <label>截止日期</label>
              <input v-model="formDueDate" type="date" class="form-input" />
            </div>
          </div>

          <div class="modal-actions">
            <button class="btn-cancel" @click="closeForm">取消</button>
            <button class="btn-save" @click="addTodo" :disabled="!formContent.trim()">{{ editingId ? '保存' : '添加' }}</button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- 删除确认弹窗 -->
    <Teleport to="body">
      <div v-if="confirmVisible" class="modal-overlay" @click.self="onConfirmCancel">
        <div class="modal-card confirm-card" ref="confirmModalRef" v-bind="confirmModalAttrs">
          <div class="modal-header">
            <h3>{{ confirmTitle }}</h3>
            <button class="modal-close" @click="onConfirmCancel">✕</button>
          </div>
          <div class="modal-body">{{ confirmMessage }}</div>
          <div class="modal-actions">
            <button class="btn-cancel" @click="onConfirmCancel">取消</button>
            <button class="btn-danger" @click="onConfirmOk" v-if="confirmDanger">确认删除</button>
            <button class="btn-save" @click="onConfirmOk" v-else>确认</button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
/* ========== 布局 ========== */
.todolist-view {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding-top: 48px;
}

/* ========== 顶部栏 ========== */
.topbar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 18px 24px;
  border-bottom: 1px solid var(--line);
}

.brand {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.brand-label {
  font-size: var(--fs-xs);
  letter-spacing: 1.5px;
  text-transform: uppercase;
  color: var(--muted);
}

.brand h2 {
  font-size: var(--fs-xl);
  font-weight: 500;
  color: var(--text);
}

.topbar-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

/* ========== 搜索框 ========== */
.search-box {
  display: flex;
  align-items: center;
  height: 38px;
  padding: 0 14px;
  border-radius: var(--radius-lg);
  background: var(--input-bg);
  border: 1px solid var(--input-border);
  gap: 8px;
  width: 200px;
}

.search-icon {
  color: var(--muted);
  font-size: var(--fs-base);
  flex-shrink: 0;
}

.search-input {
  flex: 1;
  background: transparent;
  border: none;
  outline: none;
  color: var(--text);
  font-size: var(--fs-base);
  font-family: inherit;
  min-width: 0;
}

.search-input::placeholder {
  color: var(--muted);
}

/* ========== 新建按钮 ========== */
.btn-create {
  height: 38px;
  padding: 0 16px;
  border-radius: var(--radius-lg);
  border: none;
  background: var(--accent);
  color: var(--bg);
  font-size: var(--fs-base);
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  transition: all 0.25s ease;
  white-space: nowrap;
}

.btn-create:hover {
  opacity: 0.88;
  transform: translateY(-1px);
}

/* ========== 统计栏 ========== */
.stats {
  flex-shrink: 0;
  display: flex;
  gap: 14px;
  padding: 16px 24px;
  border-bottom: 1px solid var(--line);
}

.stat-card {
  flex: 1;
  background: var(--card-bg);
  border: 1px solid var(--card-border);
  border-radius: var(--radius-xl);
  padding: 16px 20px;
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.stat-card small {
  color: var(--muted);
  font-size: var(--fs-sm);
}

.stat-card h2 {
  margin-top: 4px;
  font-size: var(--fs-2xl);
  font-weight: 500;
  color: var(--text);
}

.stat-icon {
  font-size: var(--fs-xl);
  color: var(--muted);
  opacity: 0.5;
}

/* ========== 筛选栏 ========== */
.filter-bar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  padding: 14px 24px;
  border-bottom: 1px solid var(--line);
  gap: 8px;
  overflow-x: auto;
}

.filter-chip {
  height: 32px;
  padding: 0 14px;
  border-radius: var(--radius-full);
  border: 1px solid transparent;
  background: var(--chip-bg);
  color: var(--muted);
  font-size: var(--fs-sm);
  font-family: inherit;
  cursor: pointer;
  transition: all 0.2s ease;
  white-space: nowrap;
}

.filter-chip.active {
  background: var(--hover-bg);
  border-color: var(--line);
  color: var(--text);
}

.filter-chip:hover:not(.active) {
  color: var(--muted);
}

/* ========== 内容区 ========== */
.content {
  flex: 1;
  overflow-y: auto;
  padding: 20px 24px 100px;
}

/* ========== 状态提示 ========== */
.state-block {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 60px 0;
  color: var(--muted);
  gap: 12px;
}

.empty-icon {
  font-size: var(--fs-3xl);
  opacity: 0.6;
}

.empty-title {
  font-size: var(--fs-md);
  color: var(--muted);
}

.empty-hint {
  font-size: var(--fs-base);
}

.loading-spinner {
  width: 24px;
  height: 24px;
  border: 2px solid var(--line);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

/* ========== 待办列表 ========== */
.todo-list {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

/* ========== 待办项 ========== */
.todo-item {
  min-height: 80px;
  border-radius: var(--radius-2xl);
  background: var(--card-bg);
  border: 1px solid var(--card-border);
  padding: 20px;
  display: flex;
  align-items: flex-start;
  gap: 16px;
  transition: all 0.25s ease;
}

.todo-item:hover {
  transform: translateY(-2px);
  background: var(--hover-bg);
}

/* ========== 复选框 ========== */
.checkbox {
  width: 24px;
  height: 24px;
  border-radius: var(--radius-md);
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: transparent;
  cursor: pointer;
  transition: all 0.2s ease;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  margin-top: 2px;
  padding: 0;
}

:root[data-theme="light"] .checkbox {
  border-color: rgba(0, 0, 0, 0.16);
}

.checkbox.checked {
  background: var(--accent);
  border-color: transparent;
}

.check-mark {
  color: var(--bg);
  font-size: var(--fs-base);
  font-weight: 600;
}

/* ========== 待办主体 ========== */
.todo-main {
  flex: 1;
  min-width: 0;
}

.todo-title {
  font-size: var(--fs-md);
  font-weight: 500;
  line-height: 1.5;
  color: var(--text);
  margin-bottom: 10px;
  word-break: break-word;
}

.todo-item.completed .todo-title {
  opacity: 0.5;
  text-decoration: line-through;
}

.todo-footer {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

/* ========== 标签 ========== */
.tag {
  height: 26px;
  padding: 0 10px;
  border-radius: var(--radius-full);
  background: rgba(255, 255, 255, 0.04);
  display: inline-flex;
  align-items: center;
  font-size: var(--fs-sm);
  color: var(--muted);
}

:root[data-theme="light"] .tag {
  background: rgba(0, 0, 0, 0.05);
}

.tag-normal {
  display: none;
}

.tag-low {
  color: #34c759;
  background: rgba(52, 199, 89, 0.1);
}

:root[data-theme="light"] .tag-low {
  background: rgba(52, 199, 89, 0.08);
}

.tag-mid {
  color: #ff9500;
  background: rgba(255, 149, 0, 0.1);
}

:root[data-theme="light"] .tag-mid {
  background: rgba(255, 149, 0, 0.08);
}

.tag-high {
  color: var(--error);
  background: rgba(255, 59, 48, 0.1);
}

:root[data-theme="light"] .tag-high {
  background: rgba(255, 59, 48, 0.08);
}

.tag-category {
  color: var(--accent);
  background: rgba(214, 208, 196, 0.08);
}

:root[data-theme="light"] .tag-category {
  background: rgba(140, 123, 103, 0.08);
}

.time {
  color: var(--muted);
  font-size: var(--fs-sm);
}

/* ========== 操作按钮 ========== */
.todo-actions {
  display: flex;
  gap: 6px;
  flex-shrink: 0;
}

.action-btn {
  width: 32px;
  height: 32px;
  border-radius: var(--radius-lg);
  border: none;
  background: transparent;
  color: var(--muted);
  font-size: var(--fs-base);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all 0.2s ease;
}

.action-btn:hover {
  background: var(--hover-bg);
  color: var(--error);
}

/* ========== FAB ========== */
.fab {
  position: fixed;
  right: 28px;
  bottom: 28px;
  width: 52px;
  height: 52px;
  border-radius: var(--radius-xl);
  border: none;
  background: var(--accent);
  color: var(--bg);
  font-size: var(--fs-2xl);
  cursor: pointer;
  box-shadow: 0 8px 30px rgba(0, 0, 0, 0.25);
  transition: all 0.25s ease;
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: var(--z-dropdown);
}

:root[data-theme="light"] .fab {
  box-shadow: 0 8px 30px rgba(0, 0, 0, 0.1);
}

.fab:hover {
  transform: translateY(-3px) scale(1.04);
}

/* ========== 模态框 ========== */
.modal-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.45);
  backdrop-filter: blur(10px);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: var(--z-sticky);
  animation: fadeIn 0.2s ease;
}

@keyframes fadeIn {
  from { opacity: 0; }
  to { opacity: 1; }
}

.modal-card {
  width: 440px;
  max-width: 92vw;
  background: var(--modal-bg);
  border: 1px solid var(--line);
  border-radius: var(--radius-2xl);
  padding: 24px;
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.35);
  animation: slideUp 0.25s ease;
}

:root[data-theme="light"] .modal-card {
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.1);
}

@keyframes slideUp {
  from {
    opacity: 0;
    transform: translateY(16px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.modal-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 20px;
}

.modal-header h3 {
  font-size: var(--fs-lg);
  font-weight: 500;
  color: var(--text);
}

.modal-close {
  width: 34px;
  height: 34px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--line);
  background: var(--chip-bg);
  color: var(--muted);
  font-size: var(--fs-md);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all 0.2s ease;
}

.modal-close:hover {
  background: var(--hover-bg);
  color: var(--text);
}

/* ========== 表单 ========== */
.form-field {
  margin-bottom: 16px;
}

.form-field label {
  display: block;
  margin-bottom: 8px;
  font-size: var(--fs-sm);
  color: var(--muted);
  letter-spacing: 0.3px;
}

.form-row {
  display: flex;
  gap: 12px;
}

.form-field-half {
  flex: 1;
}

.form-input {
  width: 100%;
  padding: 12px 14px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--input-border);
  background: var(--input-bg);
  color: var(--text);
  font-size: var(--fs-md);
  font-family: inherit;
  outline: none;
  transition: border-color 0.2s ease;
}

.form-input:focus {
  border-color: var(--accent);
}

.form-input::placeholder {
  color: var(--muted);
}

.form-select {
  width: 100%;
  padding: 12px 14px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--input-border);
  background: var(--input-bg);
  color: var(--text);
  font-size: var(--fs-md);
  font-family: inherit;
  outline: none;
  transition: border-color 0.2s ease;
  cursor: pointer;
  appearance: none;
  -webkit-appearance: none;
}

.form-select:focus {
  border-color: var(--accent);
}

/* ========== 模态框按钮 ========== */
.modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 4px;
}

.btn-cancel {
  height: 38px;
  padding: 0 18px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--line);
  background: var(--chip-bg);
  color: var(--muted);
  font-size: var(--fs-base);
  font-family: inherit;
  cursor: pointer;
  transition: all 0.2s ease;
}

.btn-cancel:hover {
  background: var(--hover-bg);
  color: var(--text);
}

.btn-save {
  height: 38px;
  padding: 0 20px;
  border-radius: var(--radius-lg);
  border: none;
  background: var(--accent);
  color: var(--bg);
  font-size: var(--fs-base);
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  transition: all 0.2s ease;
}

.btn-save:hover {
  opacity: 0.88;
}

.btn-save:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

/* ========== 删除确认弹窗 ========== */
.confirm-card {
  width: 400px;
}

.modal-body {
  font-size: var(--fs-md);
  color: var(--muted);
  line-height: 1.7;
  margin-bottom: 20px;
}

.btn-danger {
  height: 38px;
  padding: 0 20px;
  border-radius: var(--radius-lg);
  border: none;
  background: var(--error);
  color: #fff;
  font-size: var(--fs-base);
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  transition: all 0.2s ease;
}

.btn-danger:hover {
  opacity: 0.85;
}
</style>
