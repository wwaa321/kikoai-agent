<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed } from 'vue';
import { useModalA11y } from '../../composables/useModalA11y';
import { NotificationService } from '../../services/NotificationService';

interface MemoItem {
  id: string;
  title: string;
  content: string;
  remind_at: string | null;
  remind_notified: number;
  is_done: number;
  created_at: string;
  updated_at: string;
}

const memos = ref<MemoItem[]>([]);
const showForm = ref(false);
/** U-1: 模态框 a11y 增强（焦点陷阱/Esc/焦点转移） */
const showFormModalRef = ref<HTMLElement | null>(null);
const { modalAttrs: showFormModalAttrs } = useModalA11y(showForm, showFormModalRef, closeForm);
const editingId = ref<string | null>(null);
const formTitle = ref('');
const formContent = ref('');
const formRemindAt = ref('');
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

const filteredMemos = computed(() => {
  let list = memos.value;

  if (searchQuery.value.trim()) {
    const q = searchQuery.value.toLowerCase();
    list = list.filter(m =>
      m.title.toLowerCase().includes(q) ||
      m.content.toLowerCase().includes(q)
    );
  }

  // 仅保留“有提醒”筛选，“已完成”标签因无标记入口已移除
  if (activeFilter.value === 'remind') {
    list = list.filter(m => m.remind_at);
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

async function loadMemos() {
  isLoading.value = true;
  try {
    const rows = await window.electron.memo.list();
    memos.value = rows || [];
  } catch (e) {
    console.error('[MemoView] Failed to load memos:', e);
    NotificationService.error('加载备忘录失败', 'memo');
  } finally {
    isLoading.value = false;
  }
}

async function createMemo() {
  if (!formTitle.value.trim()) return;
  try {
    if (editingId.value) {
      await window.electron.memo.update(editingId.value, {
        title: formTitle.value.trim(),
        content: formContent.value.trim(),
        remind_at: formRemindAt.value || null,
      });
      NotificationService.success('备忘录已更新', 'memo');
    } else {
      await window.electron.memo.create(
        formTitle.value.trim(),
        formContent.value.trim(),
        formRemindAt.value || undefined
      );
      NotificationService.success('备忘录已创建', 'memo');
    }
    formTitle.value = '';
    formContent.value = '';
    formRemindAt.value = '';
    editingId.value = null;
    showForm.value = false;
    await loadMemos();
  } catch (e) {
    console.error('[MemoView] Failed to save memo:', e);
    NotificationService.error(editingId.value ? '更新备忘录失败' : '创建备忘录失败', 'memo');
  }
}

async function deleteMemo(id: string) {
  /* 弹出确认窗口，用户确认后才执行删除 */
  const ok = await showConfirm('删除备忘录', '确定删除此备忘录？此操作不可恢复。', true);
  if (!ok) return;
  try {
    await window.electron.memo.delete(id);
    await loadMemos();
    NotificationService.success('备忘录已删除', 'memo');
  } catch (e) {
    console.error('[MemoView] Failed to delete memo:', e);
    NotificationService.error('删除备忘录失败', 'memo');
  }
}

function openForm() {
  editingId.value = null;
  formTitle.value = '';
  formContent.value = '';
  formRemindAt.value = '';
  showForm.value = true;
}

function editMemo(memo: MemoItem) {
  editingId.value = memo.id;
  formTitle.value = memo.title;
  formContent.value = memo.content;
  formRemindAt.value = memo.remind_at || '';
  showForm.value = true;
}

function closeForm() {
  showForm.value = false;
  editingId.value = null;
  formTitle.value = '';
  formContent.value = '';
  formRemindAt.value = '';
}

onMounted(() => {
  loadMemos();
  window.electron.memo.onRemind((data: { id: string; title: string; content: string; remind_at: string }) => {
    NotificationService.info(`备忘录提醒: ${data.title}`, 'memo');
  });
});

onUnmounted(() => {
  window.electron.memo.removeRemindListener();
});
</script>

<template>
  <div class="memo-view">
    <!-- 顶部栏 -->
    <header class="memo-topbar">
      <div class="memo-brand">
        <span class="brand-label">COGNITIVE MEMO</span>
        <h2>备忘录</h2>
      </div>
      <div class="topbar-actions">
        <div class="search-box">
          <span class="search-icon">⌘</span>
          <input
            v-model="searchQuery"
            type="text"
            placeholder="搜索备忘录..."
            class="search-input"
          />
        </div>
        <button class="btn-create" @click="openForm">+ 新建</button>
      </div>
    </header>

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
          :class="{ active: activeFilter === 'remind' }"
          @click="activeFilter = 'remind'"
        >有提醒</button>
      </div>
      <span class="memo-count">{{ filteredMemos.length }} 条备忘</span>
    </div>

    <!-- 内容区 -->
    <main class="memo-content">
      <!-- 加载状态 -->
      <div v-if="isLoading" class="state-block">
        <div class="loading-spinner"></div>
        <p>加载中...</p>
      </div>

      <!-- 空状态 -->
      <div v-else-if="filteredMemos.length === 0" class="state-block">
        <div class="empty-icon">📝</div>
        <p class="empty-title">暂无备忘录</p>
        <p class="empty-hint">点击右下角按钮创建第一条备忘录</p>
      </div>

      <!-- 卡片网格 -->
      <div v-else class="memo-grid">
        <div
          v-for="memo in filteredMemos"
          :key="memo.id"
          class="memo-card"
        >
          <div class="card-top">
            <span class="card-tag" :class="{ 'tag-remind': memo.remind_at }">
              {{ memo.remind_at ? '🔔 提醒' : '📌 备忘' }}
            </span>
            <div class="card-actions">
              <button class="action-btn" @click="editMemo(memo)" title="编辑">✎</button>
              <button class="action-btn" @click="deleteMemo(memo.id)" title="删除">✕</button>
            </div>
          </div>

          <h3 class="card-title">{{ memo.title }}</h3>
          <p class="card-body">{{ memo.content }}</p>

          <div class="card-footer">
            <span class="card-time">{{ formatTime(memo.created_at) }}</span>
            <span v-if="memo.remind_at" class="card-remind">
              🔔 {{ formatTime(memo.remind_at) }}
            </span>
          </div>
        </div>
      </div>
    </main>

    <!-- FAB 浮动按钮 -->
    <button class="fab" @click="openForm" title="新建备忘录">+</button>

    <!-- 创建模态框 -->
    <Teleport to="body">
      <div v-if="showForm" class="modal-overlay" @click.self="closeForm">
        <div class="modal-card" ref="showFormModalRef" v-bind="showFormModalAttrs">
          <div class="modal-header">
            <h3>{{ editingId ? '编辑备忘录' : '创建备忘录' }}</h3>
            <button class="modal-close" @click="closeForm">✕</button>
          </div>

          <div class="form-field">
            <label>标题</label>
            <input
              v-model="formTitle"
              type="text"
              placeholder="备忘录标题..."
              class="form-input"
              @keyup.enter="createMemo"
            />
          </div>

          <div class="form-field">
            <label>内容</label>
            <textarea
              v-model="formContent"
              placeholder="写下你的想法..."
              class="form-textarea"
              rows="5"
            ></textarea>
          </div>

          <div class="form-field">
            <label>提醒时间（可选）</label>
            <input
              v-model="formRemindAt"
              type="datetime-local"
              class="form-input"
            />
          </div>

          <div class="modal-actions">
            <button class="btn-cancel" @click="closeForm">取消</button>
            <button class="btn-save" @click="createMemo" :disabled="!formTitle.trim()">{{ editingId ? '保存' : '创建' }}</button>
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
.memo-view {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding-top: 48px;
}

/* ========== 顶部栏 ========== */
.memo-topbar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 18px 24px;
  border-bottom: 1px solid var(--line);
}

.memo-brand {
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

.memo-brand h2 {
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

/* ========== 筛选栏 ========== */
.filter-bar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 24px;
  border-bottom: 1px solid var(--line);
}

.filters {
  display: flex;
  gap: 8px;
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
}

.filter-chip.active {
  background: var(--hover-bg);
  border-color: var(--line);
  color: var(--text);
}

.filter-chip:hover:not(.active) {
  color: var(--muted);
}

.memo-count {
  font-size: var(--fs-sm);
  color: var(--muted);
}

/* ========== 内容区 ========== */
.memo-content {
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

/* ========== 卡片网格 ========== */
.memo-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  gap: 16px;
}

/* ========== 卡片 ========== */
.memo-card {
  background: var(--card-bg);
  border: 1px solid var(--card-border);
  border-radius: var(--radius-xl);
  padding: 18px;
  min-height: 180px;
  display: flex;
  flex-direction: column;
  transition: all 0.25s ease;
  position: relative;
}

.memo-card:hover {
  transform: translateY(-2px);
  background: var(--hover-bg);
  border-color: var(--line);
}

.card-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 14px;
}

.card-tag {
  height: 24px;
  padding: 0 10px;
  border-radius: var(--radius-full);
  background: var(--chip-bg);
  font-size: var(--fs-sm);
  display: flex;
  align-items: center;
  color: var(--muted);
  letter-spacing: 0.3px;
}

.card-tag.tag-remind {
  background: rgba(214, 208, 196, 0.08);
  color: var(--accent);
}

:root[data-theme="light"] .card-tag.tag-remind {
  background: rgba(140, 123, 103, 0.1);
}

.card-actions {
  display: flex;
  gap: 4px;
}

.action-btn {
  width: 28px;
  height: 28px;
  border-radius: var(--radius-md);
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

.card-title {
  font-size: var(--fs-lg);
  font-weight: 500;
  line-height: 1.4;
  color: var(--text);
  margin-bottom: 10px;
  word-break: break-word;
}

.card-body {
  font-size: var(--fs-base);
  color: var(--muted);
  line-height: 1.7;
  flex: 1;
  word-break: break-word;
  display: -webkit-box;
  -webkit-line-clamp: 4;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.card-footer {
  margin-top: 16px;
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.card-time {
  font-size: var(--fs-sm);
  color: var(--muted);
}

.card-remind {
  font-size: var(--fs-sm);
  color: var(--accent);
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
  width: 480px;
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

.form-textarea {
  width: 100%;
  padding: 12px 14px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--input-border);
  background: var(--input-bg);
  color: var(--text);
  font-size: var(--fs-md);
  font-family: inherit;
  outline: none;
  resize: vertical;
  min-height: 120px;
  line-height: 1.7;
  transition: border-color 0.2s ease;
}

.form-textarea:focus {
  border-color: var(--accent);
}

.form-textarea::placeholder {
  color: var(--muted);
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
