<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed, nextTick } from 'vue';

/** 每页加载条数 */
const PAGE_SIZE = 30;

const sessions = ref<any[]>([]);
const searchQuery = ref('');
const startDate = ref('');
const endDate = ref('');
const isLoading = ref(false);
/** 是否正在加载更多（用于区分首次加载和滚动加载） */
const isLoadingMore = ref(false);
/** 是否还有更多数据可加载 */
const hasMore = ref(false);
/** 当前已加载的页数（用于计算 offset） */
const currentPage = ref(0);
/** 请求序号：防止竞态，只接受最新请求的结果 */
let reqSeq = 0;

const emit = defineEmits<{
  (e: 'select-session', sessionId: string | null): void
}>();

// Toast 通知状态
const showToast = ref(false);
const toastMessage = ref('');
const toastType = ref<'success' | 'error' | 'info'>('success');
let toastTimeout: ReturnType<typeof setTimeout> | null = null;

function showNotification(message: string, type: 'success' | 'error' | 'info' = 'success') {
  if (toastTimeout) {
    clearTimeout(toastTimeout);
    toastTimeout = null;
  }
  toastMessage.value = message;
  toastType.value = type;
  showToast.value = true;
  toastTimeout = setTimeout(() => {
    showToast.value = false;
    toastTimeout = null;
  }, 3000);
}

// 确认对话框状态
const showConfirm = ref(false);
const confirmMessage = ref('');
const confirmTitle = ref('');
let confirmResolve: ((value: boolean) => void) | null = null;

function showConfirmDialog(message: string, title: string = '确认'): Promise<boolean> {
  confirmMessage.value = message;
  confirmTitle.value = title;
  showConfirm.value = true;
  return new Promise((resolve) => {
    confirmResolve = resolve;
  });
}

function handleConfirm(result: boolean) {
  showConfirm.value = false;
  if (confirmResolve) {
    confirmResolve(result);
    confirmResolve = null;
  }
}

/**
 * 加载会话列表（首页）
 *
 * 重置分页状态，从 offset=0 开始加载。
 * 使用 reqSeq 防止竞态：快速搜索时旧请求结果被丢弃。
 */
async function loadHistory() {
  isLoading.value = true;
  currentPage.value = 0;
  const seq = ++reqSeq;

  try {
    const [rows, total] = await Promise.all([
      window.electron.history.getSessions(PAGE_SIZE, 0, searchQuery.value, startDate.value, endDate.value),
      window.electron.history.countSessions(searchQuery.value, startDate.value, endDate.value),
    ]);
    // 竞态保护：只接受最新请求的结果
    if (seq !== reqSeq) return;
    sessions.value = rows || [];
    hasMore.value = sessions.value.length < total;
  } catch (err) {
    console.error(err);
    if (seq === reqSeq) {
      showNotification('加载历史记录失败', 'error');
    }
  } finally {
    if (seq === reqSeq) {
      isLoading.value = false;
    }
  }
}

/**
 * 加载更多（滚动到底部时触发）
 *
 * 追加下一页数据到 sessions 列表。
 */
async function loadMore() {
  if (isLoadingMore.value || !hasMore.value) return;

  isLoadingMore.value = true;
  const nextOffset = (currentPage.value + 1) * PAGE_SIZE;
  const seq = ++reqSeq;

  try {
    const rows = await window.electron.history.getSessions(
      PAGE_SIZE, nextOffset, searchQuery.value, startDate.value, endDate.value
    );
    if (seq !== reqSeq) return;

    if (rows && rows.length > 0) {
      sessions.value.push(...rows);
      currentPage.value++;
      // 如果本次返回不足一页，说明没有更多了
      hasMore.value = rows.length >= PAGE_SIZE;
    } else {
      hasMore.value = false;
    }
  } catch (err) {
    console.error(err);
    if (seq === reqSeq) {
      showNotification('加载更多失败', 'error');
    }
  } finally {
    if (seq === reqSeq) {
      isLoadingMore.value = false;
    }
  }
}

/** 搜索防抖 */
let searchDebounce: ReturnType<typeof setTimeout> | null = null;
function onSearchInput() {
  if (searchDebounce) clearTimeout(searchDebounce);
  searchDebounce = setTimeout(() => {
    loadHistory();
  }, 350);
}

async function clearHistory() {
  const confirmed = await showConfirmDialog('确定要清空所有历史记录吗？此操作无法撤销。', '清空历史');
  if (confirmed) {
    try {
      await window.electron.history.clearAll();
      loadHistory();
      showNotification('历史记录已清空', 'success');
    } catch (err) {
      showNotification('清空失败', 'error');
    }
  }
}

async function deleteSession(id: string, e: Event) {
  e.stopPropagation();
  const confirmed = await showConfirmDialog('确定要删除这条对话吗？', '删除对话');
  if (confirmed) {
    try {
      await window.electron.history.deleteSession(id);
      loadHistory();
      showNotification('对话已删除', 'success');
    } catch (err) {
      showNotification('删除失败', 'error');
    }
  }
}

function formatDate(dateStr: string) {
  const date = new Date(dateStr);
  return date.toLocaleString();
}

// 按日期分组
const groupedSessions = computed(() => {
  const groups: Record<string, any[]> = {
    '今天': [],
    '昨天': [],
    '更早': []
  };

  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const yesterday = today - 86400000;

  sessions.value.forEach(s => {
    const sDate = new Date(s.updated_at).getTime();
    if (sDate >= today) {
      groups['今天'].push(s);
    } else if (sDate >= yesterday) {
      groups['昨天'].push(s);
    } else {
      groups['更早'].push(s);
    }
  });

  return groups;
});

// ── 无限滚动：IntersectionObserver 监听底部 sentinel ──
const sentinelRef = ref<HTMLElement | null>(null);
let observer: IntersectionObserver | null = null;

function setupObserver() {
  if (!sentinelRef.value) return;
  observer = new IntersectionObserver(
    (entries) => {
      if (entries[0].isIntersecting && hasMore.value && !isLoadingMore.value && !isLoading.value) {
        loadMore();
      }
    },
    { root: sentinelRef.value.closest('.history-list'), rootMargin: '100px' }
  );
  observer.observe(sentinelRef.value);
}

// session-title-updated 事件处理函数（需保持引用以便卸载时移除）
const onSessionTitleUpdated = () => {
  loadHistory();
};

onMounted(() => {
  loadHistory();
  window.addEventListener('session-title-updated', onSessionTitleUpdated);
  nextTick(() => setupObserver());
});

onUnmounted(() => {
  // 移除事件监听，防止内存泄漏
  window.removeEventListener('session-title-updated', onSessionTitleUpdated);
  // 清理 IntersectionObserver
  if (observer) {
    observer.disconnect();
    observer = null;
  }
  // 清理防抖定时器
  if (searchDebounce) {
    clearTimeout(searchDebounce);
    searchDebounce = null;
  }
  // 清理 toast 定时器
  if (toastTimeout) {
    clearTimeout(toastTimeout);
    toastTimeout = null;
  }
});
</script>

<template>
  <div class="history-view">
    <div class="history-header">
      <h2>对话历史</h2>
      <div class="header-actions">
        <button class="new-chat-btn" @click="emit('select-session', null)">+ 新对话</button>
        <button class="clear-btn" @click="clearHistory">清空所有</button>
      </div>
    </div>

    <div class="search-box">
      <input
        v-model="searchQuery"
        @input="onSearchInput"
        placeholder="搜索对话历史..."
        class="search-input"
      >
      <div class="date-filters">
        <input
          type="date"
          v-model="startDate"
          @change="loadHistory"
          class="date-input"
        >
        <span class="separator">-</span>
        <input
          type="date"
          v-model="endDate"
          @change="loadHistory"
          class="date-input"
        >
      </div>
    </div>

    <div class="history-list">
      <div v-if="isLoading" class="loading">加载中...</div>

      <template v-for="(list, group) in groupedSessions" :key="group">
        <div v-if="list.length > 0" class="date-group">
          <h3>{{ group }}</h3>
          <div
            v-for="session in list"
            :key="session.id"
            class="session-item"
            @click="emit('select-session', session.id)"
          >
            <div class="session-info">
              <span class="session-title">{{ session.title || '未命名对话' }}</span>
              <span class="session-date">{{ formatDate(session.updated_at) }}</span>
            </div>
            <button class="delete-btn" @click="deleteSession(session.id, $event)">×</button>
          </div>
        </div>
      </template>

      <div v-if="sessions.length === 0 && !isLoading" class="empty-state">
        暂无历史记录
      </div>

      <!-- 无限滚动 sentinel：滚动到此处时触发 loadMore -->
      <div ref="sentinelRef" class="scroll-sentinel">
        <span v-if="isLoadingMore" class="loading-more">加载更多...</span>
        <span v-else-if="!hasMore && sessions.length > 0" class="no-more">没有更多了</span>
      </div>
    </div>

    <!-- 确认对话框 -->
    <div v-if="showConfirm" class="confirm-overlay" @click.self="handleConfirm(false)">
      <div class="confirm-dialog">
        <h4>{{ confirmTitle }}</h4>
        <p>{{ confirmMessage }}</p>
        <div class="confirm-actions">
          <button class="confirm-btn cancel" @click="handleConfirm(false)">取消</button>
          <button class="confirm-btn confirm" @click="handleConfirm(true)">确定</button>
        </div>
      </div>
    </div>

    <!-- Toast 通知 -->
    <div v-if="showToast" class="toast" :class="toastType">
      {{ toastMessage }}
    </div>
  </div>
</template>

<style scoped>
.history-view {
  display: flex;
  flex-direction: column;
  height: 100%;
  padding: 0;
  padding-top: 48px;
  color: var(--text);
  background: var(--glass-bg);
  overflow: hidden;
}

.history-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 24px 32px;
  border-bottom: 1px solid var(--line);
  background: var(--card-bg);
  flex-shrink: 0;
}

.history-header h2 {
  margin: 0;
  font-size: var(--fs-md);
  font-weight: 500;
  color: var(--text);
  letter-spacing: 0.3px;
}

.header-actions {
  display: flex;
  gap: 10px;
}

.new-chat-btn {
  background: var(--chip-bg);
  color: var(--text);
  border: 1px solid var(--chip-border);
  padding: 8px 16px;
  border-radius: var(--radius-lg);
  cursor: pointer;
  font-size: var(--fs-sm);
  font-weight: 500;
  transition: all 0.25s ease;
  letter-spacing: 0.3px;
}

.new-chat-btn:hover {
  background: var(--hover-bg);
  border-color: var(--input-border);
}

.clear-btn {
  background: transparent;
  color: var(--muted);
  border: 1px solid var(--line);
  padding: 8px 16px;
  border-radius: var(--radius-lg);
  cursor: pointer;
  font-size: var(--fs-sm);
  transition: all 0.25s ease;
}

.clear-btn:hover {
  color: var(--error);
  border-color: rgba(232, 120, 120, 0.3);
  background: rgba(232, 120, 120, 0.08);
}

.search-box {
  padding: 20px 32px;
  border-bottom: 1px solid var(--line);
  flex-shrink: 0;
}

.search-input {
  width: 100%;
  padding: 14px 18px;
  background: var(--input-bg);
  border: 1px solid var(--input-border);
  border-radius: var(--radius-lg);
  color: var(--text);
  margin-bottom: 14px;
  box-sizing: border-box;
  font-size: var(--fs-md);
  transition: all 0.25s ease;
}

.search-input:focus {
  outline: none;
  border-color: var(--accent);
  background: var(--input-bg);
}

.search-input::placeholder {
  color: var(--muted);
}

.date-filters {
  display: flex;
  align-items: center;
  gap: 12px;
}

.date-input {
  flex: 1;
  background: var(--input-bg);
  border: 1px solid var(--input-border);
  color: var(--text);
  padding: 10px 14px;
  border-radius: var(--radius-lg);
  font-family: inherit;
  font-size: var(--fs-base);
  /* 修复：原硬编码 color-scheme: dark，亮色主题下日期选择器仍显示深色日历 */
  color-scheme: var(--color-scheme, dark);
  transition: all 0.25s ease;
}

.date-input:focus {
  outline: none;
  border-color: var(--accent);
}

.separator {
  color: var(--muted);
  font-size: var(--fs-sm);
}

.history-list {
  flex: 1;
  overflow-y: auto;
  padding: 24px 32px;
}

.loading {
  text-align: center;
  color: var(--muted);
  padding: 40px;
  font-size: var(--fs-base);
}

.date-group {
  margin-bottom: 28px;
}

.date-group h3 {
  font-size: var(--fs-sm);
  color: var(--muted);
  margin: 0 0 14px;
  text-transform: uppercase;
  letter-spacing: 1.5px;
  font-weight: 500;
}

.session-item {
  background: var(--card-bg);
  border: 1px solid var(--line);
  padding: 16px 20px;
  border-radius: var(--radius-xl);
  margin-bottom: 10px;
  cursor: pointer;
  display: flex;
  justify-content: space-between;
  align-items: center;
  transition: all 0.25s ease;
}

.session-item:hover {
  background: var(--hover-bg);
  border-color: var(--input-border);
  transform: translateY(-1px);
}

.session-info {
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex: 1;
  min-width: 0;
}

.session-title {
  font-size: var(--fs-md);
  font-weight: 500;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.session-date {
  font-size: var(--fs-sm);
  color: var(--muted);
  letter-spacing: 0.3px;
}

.delete-btn {
  background: transparent;
  border: none;
  color: var(--muted);
  font-size: var(--fs-xl);
  cursor: pointer;
  padding: 4px 8px;
  border-radius: var(--radius-md);
  transition: all 0.2s ease;
  opacity: 0;
}

.session-item:hover .delete-btn {
  opacity: 1;
}

.delete-btn:hover {
  color: var(--error);
  background: rgba(232, 120, 120, 0.1);
}

.empty-state {
  text-align: center;
  color: var(--muted);
  padding: 60px 20px;
  font-size: var(--fs-md);
}

/* 无限滚动 sentinel */
.scroll-sentinel {
  display: flex;
  justify-content: center;
  align-items: center;
  padding: 20px 0;
  min-height: 40px;
}

.loading-more {
  font-size: var(--fs-sm);
  color: var(--muted);
}

.no-more {
  font-size: var(--fs-sm);
  color: var(--muted);
  opacity: 0.6;
}

.confirm-overlay {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: var(--z-overlay);
  animation: fadeIn 0.2s ease;
}

.confirm-dialog {
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: var(--radius-xl);
  padding: 24px;
  min-width: 320px;
  max-width: 400px;
  box-shadow: 0 20px 60px rgba(0, 0, 0, 0.4);
  animation: scaleIn 0.2s ease;
}

.confirm-dialog h4 {
  margin: 0 0 12px;
  font-size: var(--fs-md);
  font-weight: 500;
  color: var(--text);
}

.confirm-dialog p {
  margin: 0 0 24px;
  font-size: var(--fs-base);
  color: var(--muted);
  line-height: 1.6;
}

.confirm-actions {
  display: flex;
  gap: 12px;
  justify-content: flex-end;
}

.confirm-btn {
  padding: 10px 20px;
  border-radius: var(--radius-lg);
  font-size: var(--fs-base);
  font-weight: 500;
  cursor: pointer;
  transition: all 0.2s ease;
  border: none;
}

.confirm-btn.cancel {
  background: var(--chip-bg);
  color: var(--muted);
  border: 1px solid var(--chip-border);
}

.confirm-btn.cancel:hover {
  background: var(--hover-bg);
  color: var(--text);
}

.confirm-btn.confirm {
  background: var(--accent);
  color: #fff;
}

.confirm-btn.confirm:hover {
  filter: brightness(1.1);
}

.toast {
  position: fixed;
  bottom: 30px;
  left: 50%;
  transform: translateX(-50%);
  background: var(--panel);
  border: 1px solid var(--line);
  padding: 14px 24px;
  border-radius: var(--radius-lg);
  font-size: var(--fs-md);
  color: var(--text);
  z-index: var(--z-toast);
  box-shadow: 0 10px 40px rgba(0, 0, 0, 0.4);
  animation: slideUp 0.3s ease;
}

.toast.success {
  border-left: 3px solid var(--success);
}

.toast.error {
  border-left: 3px solid var(--error);
}

.toast.info {
  border-left: 3px solid var(--info);
}

@keyframes fadeIn {
  from { opacity: 0; }
  to { opacity: 1; }
}

@keyframes scaleIn {
  from {
    opacity: 0;
    transform: scale(0.95);
  }
  to {
    opacity: 1;
    transform: scale(1);
  }
}

@keyframes slideUp {
  from {
    opacity: 0;
    transform: translateX(-50%) translateY(20px);
  }
  to {
    opacity: 1;
    transform: translateX(-50%) translateY(0);
  }
}
</style>
