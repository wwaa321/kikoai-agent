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

/* ── 「/」快捷聚焦搜索框（规范 5.2：kbd 提示配套行为） ── */
const searchInputRef = ref<HTMLInputElement | null>(null);

function onGlobalKeydown(e: KeyboardEvent) {
  // 已在任意输入控件内时让位给正常输入，不抢占按键
  const tag = document.activeElement?.tagName;
  if (e.key === '/' && tag !== 'INPUT' && tag !== 'TEXTAREA') {
    e.preventDefault();
    searchInputRef.value?.focus();
  }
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
  document.addEventListener('keydown', onGlobalKeydown);
  nextTick(() => setupObserver());
});

onUnmounted(() => {
  // 移除事件监听，防止内存泄漏
  window.removeEventListener('session-title-updated', onSessionTitleUpdated);
  document.removeEventListener('keydown', onGlobalKeydown);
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
    <!-- 页头（页头范式：brand-label + h2 竖排；20px 顶距 + 底部分隔线；左右 28px 由 App main-content 统一提供） -->
    <div class="history-header">
      <div class="history-brand">
        <span class="brand-label">CHAT HISTORY</span>
        <h2>对话历史</h2>
      </div>
      <div class="header-actions">
        <button class="chip btn-new" @click="emit('select-session', null)">+ 新对话</button>
        <button class="chip btn-danger" @click="clearHistory">清空所有</button>
      </div>
    </div>

    <!-- 筛选行：搜索框（kbd / 快捷聚焦）+ 日期范围，同一套描边输入语言 -->
    <div class="filter-row">
      <div class="search-box">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5" stroke-linecap="round"/></svg>
        <input
          ref="searchInputRef"
          v-model="searchQuery"
          @input="onSearchInput"
          placeholder="搜索对话标题或内容…"
          class="search-input"
        >
        <kbd>/</kbd>
      </div>
      <div class="date-filters">
        <input
          type="date"
          v-model="startDate"
          @change="loadHistory"
          class="date-input"
        >
        <span class="filter-sep">–</span>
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

      <!-- 空状态：规范结构（·︿· 脸标 + 主文案 + 引导文案） -->
      <div v-else-if="sessions.length === 0" class="empty-state">
        <span class="face">·︿·</span>
        <span class="title">暂无历史记录</span>
        <span class="hint">开始一段新对话后，记录会出现在这里</span>
      </div>

      <!-- 历史内容列：820px 居中（规范内容栏宽度） -->
      <div v-if="sessions.length > 0" class="history-col">
        <template v-for="(list, group) in groupedSessions" :key="group">
          <template v-if="list.length > 0">
            <!-- 日期分组分隔线：标签 + 右侧 1px 延伸线 -->
            <div class="day-divider">{{ group }}</div>
            <div
              v-for="session in list"
              :key="session.id"
              class="session-item card card-hover"
              @click="emit('select-session', session.id)"
            >
              <div class="session-info">
                <span class="session-title">{{ session.title || '未命名对话' }}</span>
                <span class="session-date">{{ formatDate(session.updated_at) }}</span>
              </div>
              <button class="delete-btn icon-btn danger" @click="deleteSession(session.id, $event)" title="删除对话">×</button>
            </div>
          </template>
        </template>
      </div>

      <!-- 无限滚动 sentinel：滚动到此处时触发 loadMore -->
      <div ref="sentinelRef" class="scroll-sentinel">
        <span v-if="isLoadingMore" class="loading-more">加载更多...</span>
        <span v-else-if="!hasMore && sessions.length > 0" class="no-more">没有更多了</span>
      </div>
    </div>

    <!-- 确认对话框：接入阶段1通用模态样式包（modal-sm + 按钮三件套） -->
    <div v-if="showConfirm" class="modal-overlay" @click.self="handleConfirm(false)">
      <div class="modal-card modal-sm">
        <h4 class="confirm-title">{{ confirmTitle }}</h4>
        <p class="confirm-text">{{ confirmMessage }}</p>
        <div class="modal-actions">
          <button class="btn-cancel" @click="handleConfirm(false)">取消</button>
          <button class="btn-danger" @click="handleConfirm(true)">确定</button>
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
/* ============================================================
   阶段3（T3-1）· 规范 03 布局 + history demo 规格：
   - 顶部 38px 为 TitleBar 让位（页头 20px 顶距对齐规范），
     左右 28px 由 App main-content 统一提供，视图内归零
   - 内容列 820px 居中 · 卡片 .card 底座 + hover 描边加深上浮
   - 日期分组分隔线：标签 + 右侧 1px 延伸线（规范 6.3）
   - 确认模态 / 空状态 / chip / icon-btn 全部接入公共类
   ============================================================ */
.history-view {
  display: flex;
  flex-direction: column;
  height: 100%;
  padding: 38px 0 0;
  color: var(--text);
  overflow: hidden;
}

/* ========== 页头（页头范式：20px 顶距 + 14px 底距；与 MemoView 同规格） ========== */
.history-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 20px 0 14px;
  flex-shrink: 0;
}

.history-brand {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

/* brand-label：10px 大写英文副标（页头范式定型值，与 MemoView 等一致） */
.brand-label {
  font-size: var(--fs-xs);
  letter-spacing: 1.5px;
  text-transform: uppercase;
  color: var(--text-3);
}

.history-header h2 {
  margin: 0;
  font-size: var(--fs-xl);
  font-weight: 500;
  color: var(--text);
}

.header-actions {
  display: flex;
  gap: 8px;
}

/* ========== 筛选行 ========== */
.filter-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 0 14px;
  flex-shrink: 0;
}

/* 搜索框（规范 5.2：32px 高 · 圆角 8px · 1px 描边 · :focus-within 描边转 --text-3） */
.search-box {
  flex: 1;
  max-width: 420px;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 32px;
  padding: 0 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel);
  transition: border-color 0.12s;
}

.search-box:focus-within {
  border-color: var(--text-3);
}

.search-box svg {
  color: var(--text-3);
  flex: none;
}

.search-input {
  border: 0;
  outline: 0;
  background: transparent;
  width: 100%;
  font-family: inherit;
  font-size: var(--fs-base);
  color: var(--text);
}

.search-input::placeholder {
  color: var(--text-3);
}

.search-box kbd {
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-3);
  background: var(--kbd-bg);
  border: 1px solid var(--border-soft);
  border-bottom-width: 2px;
  border-radius: 4px;
  padding: 1px 5px;
  flex: none;
}

/* 日期筛选：与搜索框同一套描边输入语言 */
.date-filters {
  display: flex;
  align-items: center;
  gap: 8px;
}

.filter-sep {
  color: var(--text-3);
  font-size: var(--fs-sm);
  flex: none;
}

.date-input {
  background: var(--chip-bg);
  border: 1px solid var(--border);
  color: var(--text);
  height: 32px;
  padding: 0 10px;
  border-radius: 8px;
  font-family: inherit;
  font-size: var(--fs-sm);
  /* 跟随主题令牌控制原生日期选择器的日历配色（亮色主题显示亮色日历） */
  color-scheme: var(--color-scheme, dark);
  transition: border-color 0.12s;
}

.date-input:focus {
  outline: none;
  border-color: var(--text-3);
}

/* ========== 历史列表 ========== */
.history-list {
  flex: 1;
  overflow-y: auto;
  padding: 4px 0 24px;
}

/* 内容列：820px 居中（规范「内容栏宽 · 历史」） */
.history-col {
  max-width: 820px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.loading {
  text-align: center;
  color: var(--text-2);
  padding: 40px;
  font-size: var(--fs-base);
}

/* 日期分组分隔线（规范 6.3：标签 + 右侧 1px 延伸线） */
.day-divider {
  display: flex;
  align-items: center;
  gap: 12px;
  color: var(--text-3);
  font-size: 11px;
  letter-spacing: 0.04em;
  margin: 16px 0 8px;
}

.day-divider::after {
  content: "";
  flex: 1;
  height: 1px;
  background: var(--border-soft);
}

.history-col > .day-divider:first-child {
  margin-top: 4px;
}

/* 会话卡片：全局 .card 底座（--panel/--border/--r-md/--shadow-1），
   .card-hover 提供描边加深，此处只写布局与上浮 */
.session-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 13px;
  padding: 11px 14px;
  cursor: pointer;
  transition: border-color 0.12s, transform 0.12s;
}

.session-item:hover {
  transform: translateY(-1px);
}

.session-item:hover .session-title {
  color: var(--accent-hover);
}

.session-info {
  display: flex;
  flex-direction: column;
  gap: 3px;
  flex: 1;
  min-width: 0;
}

.session-title {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transition: color 0.12s;
}

.session-date {
  font-size: 11px;
  color: var(--text-3);
  font-family: var(--mono);
}

/* 删除按钮：全局 icon-btn danger 语言（28×28 透明底 + hover --danger），
   hover 卡片时浮现 */
.delete-btn {
  opacity: 0;
  font-size: var(--fs-lg);
  line-height: 1;
}

.session-item:hover .delete-btn {
  opacity: 1;
}

/* 空状态：全局 .empty-state 结构，历史页加高留白 */
.history-view .empty-state {
  padding: 72px 0 48px;
}

/* ========== 无限滚动 sentinel ========== */
.scroll-sentinel {
  display: flex;
  justify-content: center;
  align-items: center;
  padding: 20px 0;
  min-height: 40px;
}

.loading-more {
  font-size: var(--fs-sm);
  color: var(--text-2);
}

.no-more {
  font-size: var(--fs-sm);
  color: var(--text-3);
  opacity: 0.6;
}

/* ========== 确认模态（容器与按钮走全局，仅标题正文本地） ========== */
.confirm-title {
  margin: 0 0 12px;
  font-size: var(--fs-md);
  font-weight: 600;
  color: var(--text);
}

.confirm-text {
  margin: 0 0 20px;
  font-size: var(--fs-base);
  color: var(--text-2);
  line-height: 1.6;
}

/* ========== Toast（保留本地实现，令牌化） ========== */
.toast {
  position: fixed;
  bottom: 30px;
  left: 50%;
  transform: translateX(-50%);
  background: var(--panel);
  border: 1px solid var(--border);
  padding: 14px 24px;
  border-radius: var(--r-md);
  font-size: var(--fs-md);
  color: var(--text);
  z-index: var(--z-toast);
  box-shadow: var(--shadow-2);
  animation: slideUp 0.3s ease;
}

.toast.success {
  border-left: 3px solid var(--ok);
}

.toast.error {
  border-left: 3px solid var(--danger);
}

.toast.info {
  border-left: 3px solid var(--info);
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
