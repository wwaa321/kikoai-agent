<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed } from 'vue';
import { useUserStore } from '../store/user';
import ActivationModal from './ActivationModal.vue';

const userStore = useUserStore();
const showActivationModal = ref(false);

// 类型定义
interface KBNote {
  id: string;
  path: string;
  folder_id: string | null;
  title: string;
  content: string;
  summary: string | null;
  keywords: string | null;
  word_count: number;
  is_indexed: number;
  index_error: string | null;
  indexed_at: string | null;
  created_at: string;
  updated_at: string;
}

interface KBStats {
  folderCount: number;
  noteCount: number;
  indexedCount: number;
  totalWords: number;
}

// 索引进度数据结构（与后端 kb-index-progress 载荷一致）
interface IndexProgress {
  current: number;
  total: number;
  successCount: number;
  failCount: number;
  phase: 'indexing' | 'completed';
  currentNoteId?: string;
  currentNoteTitle?: string;
}

// 状态
const notes = ref<KBNote[]>([]);
const selectedNotes = ref<Set<string>>(new Set());
const isLoading = ref(false);
const isIndexing = ref(false);
const searchQuery = ref('');
const filterMode = ref<'all' | 'indexed' | 'unindexed'>('all');
const stats = ref<KBStats>({ folderCount: 0, noteCount: 0, indexedCount: 0, totalWords: 0 });
const currentPage = ref(1);
const pageSize = 20;
const totalNotes = ref(0);

// 笔记详情弹窗
const showNoteDetail = ref(false);
const selectedNote = ref<KBNote | null>(null);
const isRegenerating = ref(false);

// 同步状态
const isCheckingUpdates = ref(false);
const isSyncing = ref(false);
const updateInfo = ref<{
  newNotes: number;
  deletedNotes: number;
  updatedNotes: number;
} | null>(null);

// 索引进度浮层状态
// showIndexProgress 控制浮层显隐；indexProgress 存储最新进度数据；
// indexProgressMode 标识触发来源（'batch' 批量索引 / 'single' 单篇索引 / 'sync' 同步更新），用于差异化 UI
const showIndexProgress = ref(false);
const indexProgress = ref<IndexProgress | null>(null);
const indexProgressMode = ref<'batch' | 'single' | 'sync'>('batch');
// 单篇索引时记录正在处理的笔记 ID，用于按钮 loading 态
const singleIndexingId = ref<string | null>(null);
// 进度浮层完成态自动消失计时器
let progressHideTimeout: ReturnType<typeof setTimeout> | null = null;

// 索引/同步进行中时禁用其他相关操作，避免并发冲突
const isBusy = computed(() => isIndexing.value || isSyncing.value);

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

// 计算属性
const totalPages = computed(() => Math.ceil(totalNotes.value / pageSize));

const hasSelectedNotes = computed(() => selectedNotes.value.size > 0);

// 进度条百分比（0-100），用于浮层进度条宽度
const progressPercent = computed(() => {
  if (!indexProgress.value || indexProgress.value.total === 0) return 0;
  return Math.round((indexProgress.value.current / indexProgress.value.total) * 100);
});

// 方法
async function loadStats() {
  try {
    const res = await window.electron.kb.stats();
    if (res.success) {
      stats.value = res.stats;
    }
  } catch (err) {
    console.error('Failed to load stats:', err);
  }
}

async function loadNotes() {
  isLoading.value = true;
  try {
    const isIndexed = filterMode.value === 'all' ? undefined : (filterMode.value === 'indexed' ? 1 : 0);
    const res = await window.electron.kb.getNotes({
      isIndexed,
      limit: pageSize,
      offset: (currentPage.value - 1) * pageSize,
    });

    if (res.success && res.notes) {
      notes.value = res.notes;
      totalNotes.value = res.total ?? 0;
    }
  } catch (err) {
    console.error('Failed to load notes:', err);
  } finally {
    isLoading.value = false;
  }
}

async function searchNotes() {
  if (!searchQuery.value.trim()) {
    loadNotes();
    return;
  }

  isLoading.value = true;
  try {
    const res = await window.electron.kb.search(searchQuery.value.trim(), 50);
    if (res.success && res.notes) {
      notes.value = res.notes;
      totalNotes.value = res.notes.length;
    }
  } catch (err) {
    console.error('Search failed:', err);
  } finally {
    isLoading.value = false;
  }
}

function toggleNoteSelection(noteId: string) {
  if (selectedNotes.value.has(noteId)) {
    selectedNotes.value.delete(noteId);
  } else {
    selectedNotes.value.add(noteId);
  }
}

function selectAllNotes() {
  notes.value.forEach(note => selectedNotes.value.add(note.id));
}

function clearSelection() {
  selectedNotes.value.clear();
}

// 清理进度浮层完成态计时器
function clearProgressHideTimeout() {
  if (progressHideTimeout) {
    clearTimeout(progressHideTimeout);
    progressHideTimeout = null;
  }
}

// 手动关闭进度浮层（用户点击关闭按钮）
function closeIndexProgress() {
  clearProgressHideTimeout();
  showIndexProgress.value = false;
  indexProgress.value = null;
  singleIndexingId.value = null;
}

// 处理索引进度回调
// 根据 phase 和 currentNoteId 实时更新浮层数据、行状态徽章
function handleIndexProgress(data: IndexProgress) {
  indexProgress.value = data;

  // 索引进行中：将当前处理的笔记行状态更新为「索引中」（is_indexed = 2）
  // 这样行徽章会立即从「未索引」变为「索引中」，给用户即时反馈
  if (data.phase === 'indexing' && data.currentNoteId) {
    const noteInList = notes.value.find(n => n.id === data.currentNoteId);
    if (noteInList && noteInList.is_indexed !== 1) {
      noteInList.is_indexed = 2;
    }
  }

  // 索引完成：切换浮层为完成态，3 秒后自动消失
  if (data.phase === 'completed') {
    clearProgressHideTimeout();
    progressHideTimeout = setTimeout(() => {
      showIndexProgress.value = false;
      indexProgress.value = null;
      singleIndexingId.value = null;
      progressHideTimeout = null;
    }, 3000);
  }
}

async function indexSelectedNotes() {
  if (selectedNotes.value.size === 0) return;
  if (isBusy.value) return;

  isIndexing.value = true;
  indexProgressMode.value = 'batch';
  showIndexProgress.value = true;
  indexProgress.value = null;
  clearProgressHideTimeout();

  try {
    const noteIds = Array.from(selectedNotes.value);

    const res = await window.electron.kb.indexNotes(noteIds);

    if (res.success) {
      showNotification(`索引完成！成功: ${res.indexedCount ?? 0}, 失败: ${res.failCount ?? 0}`, 'success');
      selectedNotes.value.clear();
      await loadNotes();
      await loadStats();
    } else {
      showNotification('索引失败: ' + res.error, 'error');
      closeIndexProgress();
    }
  } catch (err: any) {
    showNotification('索引失败: ' + err.message, 'error');
    closeIndexProgress();
  } finally {
    isIndexing.value = false;
  }
}

async function indexSingleNote(note: KBNote) {
  if (isBusy.value) return;

  // 单篇索引：使用按钮 loading + 行徽章反馈，不显示进度浮层（只有1篇，浮层累赘）
  isIndexing.value = true;
  indexProgressMode.value = 'single';
  singleIndexingId.value = note.id;
  // 立即将行状态置为「索引中」，让用户看到即时反馈
  note.is_indexed = 2;
  clearProgressHideTimeout();

  try {
    const res = await window.electron.kb.indexNotes([note.id]);
    if (res.success) {
      showNotification('索引完成', 'success');
      await loadNotes();
      await loadStats();
    } else {
      showNotification('索引失败: ' + res.error, 'error');
      // 失败时恢复状态
      note.is_indexed = 0;
    }
  } catch (err: any) {
    showNotification('索引失败: ' + err.message, 'error');
    note.is_indexed = 0;
  } finally {
    isIndexing.value = false;
    singleIndexingId.value = null;
  }
}

async function removeFromIndex(note: KBNote) {
  if (isBusy.value) return;
  const confirmed = await showConfirmDialog(
    `确定要从索引中移除「${note.title}」吗？注意：这只是标记为未索引，笔记记录仍保留在数据库中。`,
    '移除索引'
  );
  if (!confirmed) return;

  try {
    const res = await window.electron.kb.removeFromIndex(note.id);
    if (res.success) {
      // 更新本地状态
      note.is_indexed = 0;
      note.word_count = 0;
      note.summary = null;
      note.keywords = null;
      note.indexed_at = null;
      await loadStats();
      showNotification('已从索引中移除', 'success');
    } else {
      showNotification('移除失败: ' + res.error, 'error');
    }
  } catch (err: any) {
    showNotification('移除失败: ' + err.message, 'error');
  }
}

function formatDate(dateStr: string | null): string {
  if (!dateStr) return '-';
  return new Date(dateStr).toLocaleDateString('zh-CN');
}

function viewNoteDetail(note: KBNote) {
  selectedNote.value = note;
  showNoteDetail.value = true;
}

async function regenerateSummary() {
  if (!selectedNote.value) return;

  isRegenerating.value = true;
  try {
    const res = await window.electron.kb.regenerateSummary(selectedNote.value.path);
    if (res.success) {
      selectedNote.value.summary = res.summary ?? null;
      selectedNote.value.keywords = res.keywords ?? null;
      const noteInList = notes.value.find(n => n.id === selectedNote.value?.id);
      if (noteInList) {
        noteInList.summary = res.summary ?? null;
        noteInList.keywords = res.keywords ?? null;
      }
      showNotification('重新生成成功', 'success');
    } else {
      showNotification('重新生成失败: ' + res.error, 'error');
    }
  } catch (err: any) {
    showNotification('重新生成失败: ' + err.message, 'error');
  } finally {
    isRegenerating.value = false;
  }
}

async function checkUpdates() {
  if (isBusy.value) return;
  isCheckingUpdates.value = true;
  updateInfo.value = null;
  try {
    const res = await window.electron.kb.checkUpdates();
    if (res.success) {
      updateInfo.value = {
        newNotes: res.newNotes ?? 0,
        deletedNotes: res.deletedNotes ?? 0,
        updatedNotes: res.updatedNotes ?? 0,
      };
      if ((res.newNotes ?? 0) === 0 && (res.deletedNotes ?? 0) === 0 && (res.updatedNotes ?? 0) === 0) {
        showNotification('知识库已是最新状态', 'info');
      }
      await loadStats();
      await loadNotes();
    } else {
      showNotification('检查更新失败: ' + res.error, 'error');
    }
  } catch (err: any) {
    showNotification('检查更新失败: ' + err.message, 'error');
  } finally {
    isCheckingUpdates.value = false;
  }
}

async function syncUpdates() {
  if (isBusy.value) return;
  isSyncing.value = true;
  indexProgressMode.value = 'sync';
  showIndexProgress.value = true;
  indexProgress.value = null;
  clearProgressHideTimeout();

  try {
    const res = await window.electron.kb.syncUpdates();
    if (res.success) {
      showNotification(`同步完成！已更新 ${res.indexedCount ?? 0} 篇笔记${(res.failedCount ?? 0) > 0 ? `，失败 ${res.failedCount} 篇` : ''}`, 'success');
      updateInfo.value = null;
      await loadStats();
      await loadNotes();
    } else {
      showNotification('同步失败: ' + res.error, 'error');
      closeIndexProgress();
    }
  } catch (err: any) {
    showNotification('同步失败: ' + err.message, 'error');
    closeIndexProgress();
  } finally {
    isSyncing.value = false;
  }
}

function changePage(page: number) {
  currentPage.value = page;
  loadNotes();
}

onMounted(async () => {
  // 订阅索引进度事件：后端在每篇笔记索引前后推送，前端实时更新浮层和行状态
  window.electron.kb.onIndexProgress(handleIndexProgress);
  await loadStats();
  await loadNotes();
});

onUnmounted(() => {
  // 清理计时器，避免组件卸载后仍触发状态更新
  clearProgressHideTimeout();
  if (toastTimeout) {
    clearTimeout(toastTimeout);
    toastTimeout = null;
  }
});
</script>

<template>
  <div class="knowledge-view">
    <div v-if="!userStore.isPremium" class="premium-lock-overlay">
      <div class="lock-content">
        <div class="lock-icon">
          <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
        </div>
        <h2>高级功能锁定</h2>
        <p>知识库功能仅限高级用户使用。</p>
        <button class="btn-primary" @click="showActivationModal = true">立即解锁</button>
      </div>
    </div>
    <ActivationModal v-model="showActivationModal" />

    <!-- 主内容 -->
    <div class="kb-container">
      <!-- 顶部统计 -->
      <div class="kb-header">
        <!-- 页头范式：brand-label + h2 竖排（标题与侧栏「知识」入口文案对齐） -->
        <div class="kb-brand">
          <span class="brand-label">KNOWLEDGE BASE</span>
          <h2>知识库</h2>
        </div>
        <div class="kb-stats-bar">
          <div class="stat-badge">
            <span class="stat-num">{{ stats.folderCount }}</span>
            <span class="stat-text">目录</span>
          </div>
          <div class="stat-badge">
            <span class="stat-num">{{ stats.noteCount }}</span>
            <span class="stat-text">笔记</span>
          </div>
          <div class="stat-badge highlight">
            <span class="stat-num">{{ stats.indexedCount }}</span>
            <span class="stat-text">已索引</span>
          </div>
          <div class="stat-badge">
            <span class="stat-num">{{ stats.totalWords.toLocaleString() }}</span>
            <span class="stat-text">字数</span>
          </div>
        </div>
      </div>

      <!-- 索引进度浮层（顶部非阻塞） -->
      <!-- 批量索引或同步更新时显示；单篇索引不显示（只走按钮 loading） -->
      <div
        v-if="showIndexProgress && indexProgressMode !== 'single' && indexProgress"
        class="index-progress-panel"
        :class="{ completed: indexProgress.phase === 'completed' }"
      >
        <div class="progress-header">
          <div class="progress-title">
            <span class="progress-icon running" v-if="indexProgress.phase === 'indexing'"></span>
            <span class="progress-icon done" v-else>✓</span>
            <span v-if="indexProgress.phase === 'indexing'">
              {{ indexProgressMode === 'sync' ? '正在同步更新知识库' : '正在索引知识库' }}
            </span>
            <span v-else>
              {{ indexProgressMode === 'sync' ? '同步完成' : '索引完成' }}
            </span>
          </div>
          <button
            v-if="indexProgress.phase === 'completed'"
            class="progress-close"
            @click="closeIndexProgress"
            aria-label="关闭"
          >×</button>
        </div>

        <!-- 进度条：进行中显示动态宽度，完成态满宽 -->
        <div class="progress-bar-track">
          <div
            class="progress-bar-fill"
            :class="{ done: indexProgress.phase === 'completed' }"
            :style="{ width: progressPercent + '%' }"
          ></div>
        </div>

        <!-- 数字统计：当前/总数、成功、失败 -->
        <div class="progress-stats">
          <span class="progress-stat-item">
            {{ indexProgress.current }} / {{ indexProgress.total }}
          </span>
          <span class="progress-stat-item success">成功 {{ indexProgress.successCount }}</span>
          <span v-if="indexProgress.failCount > 0" class="progress-stat-item fail">
            失败 {{ indexProgress.failCount }}
          </span>
        </div>

        <!-- 当前正在索引的笔记标题：进行中且后端推送了标题时显示 -->
        <div
          v-if="indexProgress.phase === 'indexing' && indexProgress.currentNoteTitle"
          class="progress-current"
        >
          正在索引：{{ indexProgress.currentNoteTitle }}
        </div>
      </div>

      <!-- 搜索和筛选 -->
      <div class="kb-toolbar">
        <!-- 搜索框（规范 5.2 一体式 32px：容器描边 + 透明 input + 右侧图标按钮） -->
        <div class="search-box">
          <input
            v-model="searchQuery"
            placeholder="搜索知识库..."
            @keyup.enter="searchNotes"
          >
          <button class="btn-search" @click="searchNotes" aria-label="搜索">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
          </button>
        </div>

        <div class="filter-tabs">
          <button
            class="chip"
            :class="{ active: filterMode === 'all' }"
            @click="filterMode = 'all'; currentPage = 1; loadNotes()"
          >全部</button>
          <button
            class="chip"
            :class="{ active: filterMode === 'indexed' }"
            @click="filterMode = 'indexed'; currentPage = 1; loadNotes()"
          >已索引</button>
          <button
            class="chip"
            :class="{ active: filterMode === 'unindexed' }"
            @click="filterMode = 'unindexed'; currentPage = 1; loadNotes()"
          >未索引</button>
        </div>

        <!-- 同步按钮 -->
        <div class="sync-actions">
          <button
            class="btn-sync"
            @click="checkUpdates"
            :disabled="isCheckingUpdates || isSyncing || isIndexing"
          >
            {{ isCheckingUpdates ? '检查中...' : '检查更新' }}
          </button>
          <button
            v-if="updateInfo && (updateInfo.newNotes > 0 || updateInfo.updatedNotes > 0)"
            class="btn-sync primary"
            @click="syncUpdates"
            :disabled="isBusy"
          >
            {{ isSyncing ? '同步中...' : '同步更新' }}
          </button>
        </div>
      </div>

      <!-- 更新提示 -->
      <div v-if="updateInfo && (updateInfo.newNotes > 0 || updateInfo.deletedNotes > 0 || updateInfo.updatedNotes > 0)" class="update-info">
        <span v-if="updateInfo.newNotes > 0" class="update-badge new">
          +{{ updateInfo.newNotes }} 新笔记
        </span>
        <span v-if="updateInfo.updatedNotes > 0" class="update-badge updated">
          {{ updateInfo.updatedNotes }} 篇已更新
        </span>
        <span v-if="updateInfo.deletedNotes > 0" class="update-badge deleted">
          {{ updateInfo.deletedNotes }} 篇已删除
        </span>
      </div>

      <!-- 笔记列表 -->
      <div class="notes-list">
        <!-- notes-body 为真正的滚动区域：表头吸顶、行内容在内滚动，分页固定在列表外 -->
        <div class="notes-body">
          <div v-if="isLoading" class="state-block">
            <div class="loading-spinner"></div>
            <p>加载中...</p>
          </div>

          <div v-else-if="notes.length === 0" class="empty-state">
            <div class="face">·︿·</div>
            <p class="title">暂无笔记</p>
            <p class="hint">请先在设置中配置知识库目录并扫描笔记</p>
          </div>

          <div v-else>
            <div class="list-header">
              <label class="checkbox-cell">
                <input type="checkbox" @change="selectAllNotes" :checked="selectedNotes.size === notes.length" :disabled="isBusy">
              </label>
              <span class="title-cell">标题</span>
              <span class="status-cell">状态</span>
              <span class="words-cell">字数</span>
              <span class="date-cell">索引时间</span>
              <span class="actions-cell">操作</span>
            </div>

            <div
              v-for="note in notes"
              :key="note.id"
              class="note-row"
              :class="{ selected: selectedNotes.has(note.id) }"
            >
              <label class="checkbox-cell">
                <input
                  type="checkbox"
                  :checked="selectedNotes.has(note.id)"
                  @change="toggleNoteSelection(note.id)"
                  :disabled="isBusy"
                >
              </label>
              <div class="title-cell">
                <span class="note-title">{{ note.title }}</span>
                <span class="note-path">{{ note.path }}</span>
              </div>
              <div class="status-cell">
                <span v-if="note.is_indexed === 1" class="status-pill ok"><i></i>已索引</span>
                <span v-else-if="note.is_indexed === 2" class="status-pill running">
                  <i class="pulse-dot"></i>索引中
                </span>
                <span v-else class="status-pill neutral"><i></i>未索引</span>
              </div>
              <div class="words-cell">{{ (note.word_count ?? 0).toLocaleString() }}</div>
              <div class="date-cell">{{ formatDate(note.indexed_at) }}</div>
              <div class="actions-cell">
                <button
                  v-if="note.is_indexed === 1"
                  class="btn-small"
                  @click="viewNoteDetail(note)"
                  :disabled="isBusy"
                >详情</button>
                <button
                  v-if="note.is_indexed === 0"
                  class="btn-small primary"
                  @click="indexSingleNote(note)"
                  :disabled="isBusy || singleIndexingId === note.id"
                >
                  <span v-if="singleIndexingId === note.id" class="btn-loading">
                    <span class="spinner-mini"></span>索引中
                  </span>
                  <span v-else>索引</span>
                </button>
                <button
                  v-if="note.is_indexed === 1"
                  class="btn-small"
                  @click="removeFromIndex(note)"
                  :disabled="isBusy"
                >移除</button>
              </div>
            </div>
          </div>
        </div>

        <!-- 分页 -->
        <div v-if="totalPages > 1" class="pagination">
          <button
            :disabled="currentPage === 1"
            @click="changePage(currentPage - 1)"
          >上一页</button>
          <span class="page-info">{{ currentPage }} / {{ totalPages }}</span>
          <button
            :disabled="currentPage === totalPages"
            @click="changePage(currentPage + 1)"
          >下一页</button>
        </div>
      </div>

      <!-- 批量操作浮条：选中笔记后从列表底部浮现（knowledge demo） -->
      <Transition name="bulk">
        <div v-if="hasSelectedNotes" class="bulk-bar">
          <span class="n">{{ selectedNotes.size }}</span>
          <span class="bulk-label">篇已选</span>
          <span class="sep"></span>
          <button class="bulk-primary" @click="indexSelectedNotes" :disabled="isBusy">
            {{ isIndexing ? '索引中...' : '索引选中' }}
          </button>
          <button @click="clearSelection" :disabled="isBusy">取消选择</button>
        </div>
      </Transition>
    </div>

    <!-- 笔记详情弹窗 -->
    <Teleport to="body">
    <div v-if="showNoteDetail && selectedNote" class="modal-overlay" @click.self="showNoteDetail = false">
      <div class="modal-card modal-lg modal-content">
        <div class="modal-header">
          <h3>{{ selectedNote.title }}</h3>
          <button class="modal-close" @click="showNoteDetail = false">✕</button>
        </div>
        
        <div class="modal-body">
          <div class="detail-section">
            <label>路径</label>
            <p class="detail-value">{{ selectedNote.path }}</p>
          </div>
          
          <div class="detail-row">
            <div class="detail-section half">
              <label>字数</label>
              <p class="detail-value">{{ (selectedNote.word_count ?? 0).toLocaleString() }}</p>
            </div>
            <div class="detail-section half">
              <label>索引时间</label>
              <p class="detail-value">{{ formatDate(selectedNote.indexed_at) }}</p>
            </div>
          </div>
          
          <div class="detail-section">
            <div class="section-header">
              <label>摘要</label>
              <button 
                class="btn-regenerate" 
                @click="regenerateSummary" 
                :disabled="isRegenerating"
              >
                {{ isRegenerating ? '生成中...' : '重新生成' }}
              </button>
            </div>
            <p class="detail-value summary" v-if="selectedNote.summary">{{ selectedNote.summary }}</p>
            <p class="detail-value empty" v-else>暂无摘要</p>
          </div>
          
          <div class="detail-section">
            <label>关键词</label>
            <div class="keywords-list" v-if="selectedNote.keywords">
              <span
                v-for="(keyword, index) in selectedNote.keywords.split(',')"
                :key="keyword + '-' + index"
                class="keyword-tag"
              >{{ keyword.trim() }}</span>
            </div>
            <p class="detail-value empty" v-else>暂无关键词</p>
          </div>
          
          <div class="detail-section">
            <label>内容预览</label>
            <div class="content-preview">
              {{ selectedNote.content?.substring(0, 500) || '无内容' }}{{ selectedNote.content && selectedNote.content.length > 500 ? '...' : '' }}
            </div>
          </div>
        </div>
      </div>
    </div>
    </Teleport>

    <!-- 确认对话框 -->
    <Teleport to="body">
    <div v-if="showConfirm" class="modal-overlay" @click.self="handleConfirm(false)">
      <div class="modal-card modal-sm">
        <div class="modal-header">
          <h3>{{ confirmTitle }}</h3>
          <button class="modal-close" @click="handleConfirm(false)">✕</button>
        </div>
        <p class="confirm-message">{{ confirmMessage }}</p>
        <div class="modal-actions">
          <button class="btn-cancel" @click="handleConfirm(false)">取消</button>
          <button class="btn-save" @click="handleConfirm(true)">确定</button>
        </div>
      </div>
    </div>
    </Teleport>

    <!-- Toast Notification -->
    <div v-if="showToast" class="toast" :class="toastType">
      {{ toastMessage }}
    </div>
  </div>
</template>

<style scoped>
.knowledge-view {
  display: flex;
  height: 100%;
  color: var(--text);
  background: var(--bg);
  position: relative;
  padding-top: 38px;
}

.premium-lock-overlay {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  background: rgba(0, 0, 0, 0.6);
  backdrop-filter: blur(12px);
  z-index: var(--z-modal);
  display: flex;
  justify-content: center;
  align-items: center;
}

.lock-content {
  text-align: center;
  background: var(--panel);
  padding: 48px 40px;
  border-radius: var(--radius-2xl);
  border: 1px solid var(--border);
  box-shadow: var(--shadow-modal);
  max-width: 420px;
}

.lock-icon {
  display: inline-flex;
  margin-bottom: 20px;
  color: var(--text-3);
}

.lock-content h2 {
  font-size: var(--fs-xl);
  font-weight: 500;
  margin-bottom: 12px;
  color: var(--text);
}

.lock-content p {
  color: var(--text-2);
  font-size: var(--fs-md);
  line-height: 1.6;
  margin-bottom: 8px;
}

/* 立即解锁按钮挂全局 .btn-primary */
.lock-content .btn-primary {
  margin-top: 20px;
  height: 34px;
  padding: 0 20px;
}

.kb-container {
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.kb-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 20px 0 14px;
  border-bottom: 1px solid var(--border);
}

/* 页头范式：brand-label + h2 竖排，标题规格与 MemoView 等一致（18px · 500） */
.kb-brand {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.brand-label {
  font-size: var(--fs-xs);
  letter-spacing: 1.5px;
  text-transform: uppercase;
  color: var(--text-3);
}

.kb-header h2 {
  margin: 0;
  font-size: var(--fs-xl);
  font-weight: 500;
  color: var(--text);
}

.kb-stats-bar {
  display: flex;
  gap: 28px;
}

/* 统计数字：19px mono 大数字 + 11px 辅助标签（knowledge demo） */
.stat-badge {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
}

.stat-badge.highlight .stat-num {
  color: var(--ok);
}

.stat-num {
  font-size: 19px;
  font-weight: 600;
  font-family: var(--mono);
  letter-spacing: -0.02em;
  line-height: 1.1;
  color: var(--text);
}

.stat-text {
  font-size: 11px;
  color: var(--text-3);
  margin-top: 3px;
}

.kb-toolbar {
  display: flex;
  align-items: center;   /* 搜索框与筛选 chips / 同步按钮垂直居中（默认 stretch 会顶对齐） */
  gap: 14px;
  padding: 14px 0;
}

/* 搜索框（规范 5.2：32px 高 · 圆角 8px · 1px 描边 · :focus-within 描边转 --text-3）
   与 HistoryView 同语言；差别仅在右侧保留点击搜索按钮（本视图为 Enter/点击双触发） */
.search-box {
  flex: 1;
  max-width: 420px;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 32px;
  padding: 0 6px 0 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel);
  transition: border-color 0.12s;
}

.search-box:focus-within {
  border-color: var(--text-3);
}

.search-box input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: 0;
  background: transparent;
  font-family: inherit;
  font-size: var(--fs-base);
  color: var(--text);
}

.search-box input::placeholder {
  color: var(--text-3);
}

/* 搜索按钮：容器内右侧图标按钮（icon-btn 语言：透明底 hover 浮现） */
.btn-search {
  width: 24px;
  height: 24px;
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  background: transparent;
  border-radius: 6px;
  color: var(--text-3);
  cursor: pointer;
  transition: background 0.12s, color 0.12s;
}

.btn-search:hover {
  background: var(--hover);
  color: var(--text);
}

.filter-tabs {
  display: flex;
  gap: 6px;
}

/* 筛选 chip 挂全局 .chip / .chip.active */

.sync-actions {
  display: flex;
  gap: 10px;
}

.btn-sync {
  padding: 10px 16px;
  background: var(--chip-bg);
  border: 1px solid var(--border);
  color: var(--text);
  border-radius: var(--radius-lg);
  cursor: pointer;
  font-size: var(--fs-base);
  font-weight: 500;
  font-family: inherit;
  transition: border-color 0.12s, background 0.12s;
}

.btn-sync:hover:not(:disabled) {
  border-color: var(--text-3);
  background: var(--hover);
}

/* 有可同步内容时的主动作：强调实底 */
.btn-sync.primary {
  background: var(--accent);
  border-color: var(--accent);
  color: #fff;
}

.btn-sync.primary:hover:not(:disabled) {
  background: var(--accent-hover);
}

.btn-sync:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.update-info {
  display: flex;
  gap: 12px;
  padding: 12px 16px;
  background: var(--warn-bg);
  border: 1px solid var(--warn-border);
  border-radius: var(--radius-lg);
  margin-bottom: 16px;
}

.update-badge {
  padding: 4px 10px;
  border-radius: var(--radius-md);
  font-size: var(--fs-sm);
  font-weight: 500;
}

.update-badge.new {
  background: var(--ok-soft);
  color: var(--ok);
}

.update-badge.updated {
  background: var(--warn-bg);
  color: var(--warn);
}

.update-badge.deleted {
  background: var(--danger-soft);
  color: var(--danger);
}

/* ========== 批量操作浮条：深色悬浮胶囊（knowledge demo） ========== */
/* 悬浮层语义：固定深底白字（同 snackbar 惯例），不随主题翻转——
   若挂 --sidebar 令牌，亮色主题会翻成浅底导致白字不可读 */
.bulk-bar {
  position: absolute;
  left: 50%;
  bottom: 24px;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 10px;
  background: #1F1E1B;
  color: #fff;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: var(--radius-lg);
  padding: 8px 10px 8px 16px;
  font-size: 12.5px;
  box-shadow: var(--shadow-2);
  z-index: 10;
}

.bulk-bar .n {
  font-family: var(--mono);
  color: #F0B79F;
  font-weight: 600;
}

.bulk-bar .sep {
  width: 1px;
  height: 16px;
  background: rgba(255, 255, 255, 0.15);
}

.bulk-bar button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  padding: 0 10px;
  border: 1px solid rgba(255, 255, 255, 0.2);
  border-radius: 6px;
  background: transparent;
  color: #fff;
  font-size: 12px;
  font-family: inherit;
  cursor: pointer;
  transition: background 0.12s;
}

.bulk-bar button:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.1);
}

.bulk-bar button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* 主操作：强调色实底 */
.bulk-bar .bulk-primary {
  background: var(--accent);
  border-color: var(--accent);
}

.bulk-bar .bulk-primary:hover:not(:disabled) {
  background: var(--accent-hover);
}

/* 浮条进出场：上浮/下沉 */
.bulk-enter-active,
.bulk-leave-active {
  transition: opacity 0.18s ease, transform 0.18s ease;
}

.bulk-enter-from,
.bulk-leave-to {
  opacity: 0;
  transform: translateX(-50%) translateY(16px);
}

/* 列表容器：纵向 flex，滚动交给内部的 .notes-body，
   分页作为固定尾部（不随滚动移动） */
.notes-list {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--radius-xl);
  background: var(--panel);
}

.notes-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}

/* 加载/空状态挂全局 .state-block / .empty-state */

/* 表头吸附在列表滚动容器顶部，避免随笔记行一起滚走
   （background 必须为不透明色，否则滚动时下方行内容会透出来） */
.list-header {
  display: flex;
  align-items: center;
  padding: 12px 18px;
  background: var(--panel-2);
  border-bottom: 1px solid var(--border);
  font-size: var(--fs-sm);
  color: var(--text-3);
  font-weight: 500;
  letter-spacing: 0.5px;
  position: sticky;
  top: 0;
  z-index: 2;
}

/* 表头列头统一表头语言：words-cell/date-cell 的数据行字体特化
   （mono 数字/大一号字号）不应渗入表头，仅保留列宽与对齐 */
.list-header .words-cell,
.list-header .date-cell {
  font-size: var(--fs-sm);
  color: inherit;
  font-family: inherit;
}

.note-row {
  display: flex;
  align-items: center;
  padding: 12px 18px;
  border-bottom: 1px solid var(--border-soft);
  transition: background 0.12s;
}

.note-row:hover {
  background: var(--hover);
}

.note-row.selected {
  background: var(--accent-soft);
}

.checkbox-cell {
  width: 44px;
}

.title-cell {
  flex: 1;
  min-width: 0;
}

.note-title {
  display: block;
  font-size: var(--fs-md);
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--text);
}

.note-path {
  display: block;
  font-size: var(--fs-sm);
  color: var(--text-3);
  font-family: var(--mono);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  margin-top: 4px;
}

.status-cell {
  width: 90px;
  text-align: center;
}

/* 状态徽章挂全局 .status-pill（ok/running/neutral）；
   running 的呼吸点在全局 i 基础上追加脉冲动画 */
.status-pill .pulse-dot {
  animation: indexingPulse 1.2s ease-in-out infinite;
}

@keyframes indexingPulse {
  0%, 100% { opacity: 0.4; transform: scale(0.85); }
  50% { opacity: 1; transform: scale(1.15); }
}

.words-cell {
  width: 90px;
  text-align: right;
  font-size: var(--fs-base);
  color: var(--text-2);
  font-family: var(--mono);
}

.date-cell {
  width: 110px;
  text-align: center;
  font-size: var(--fs-sm);
  color: var(--text-3);
  font-family: var(--mono);
}

/* 操作列：双按钮（详情+移除）需要约 100px + 间隙，加宽并居中分布 */
.actions-cell {
  width: 132px;
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 6px;
}

.btn-small {
  padding: 5px 10px;
  background: var(--chip-bg);
  border: 1px solid var(--border);
  color: var(--text-2);
  border-radius: var(--radius-md);
  cursor: pointer;
  font-size: var(--fs-sm);
  font-weight: 500;
  font-family: inherit;
  transition: border-color 0.12s, background 0.12s, color 0.12s;
}

.btn-small:hover {
  border-color: var(--text-3);
  color: var(--text);
  background: var(--hover);
}

/* 未索引行的「索引」引导动作：强调浅底 */
.btn-small.primary {
  background: var(--accent-soft);
  border-color: var(--accent);
  color: var(--accent);
}

/* 分页作为列表固定尾部：不参与 .notes-body 滚动，始终可见 */
.pagination {
  flex: none;
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 16px;
  padding: 16px;
  border-top: 1px solid var(--border);
  background: var(--panel);
}

.pagination button {
  padding: 8px 18px;
  background: transparent;
  border: 1px solid var(--border);
  color: var(--text);
  border-radius: var(--radius-lg);
  cursor: pointer;
  font-size: var(--fs-base);
  font-weight: 500;
  font-family: inherit;
  transition: border-color 0.12s, background 0.12s;
}

.pagination button:hover:not(:disabled) {
  border-color: var(--text-3);
  background: var(--hover);
}

.pagination button:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.page-info {
  font-size: var(--fs-base);
  color: var(--text-3);
  font-family: var(--mono);
}

/* ========== 模态框 ========== */
/* 遮罩/面板/头部/关闭钮挂全局 .modal-overlay / .modal-card / .modal-header；
   详情卡为内部滚动结构，本地覆盖 overflow 并保留 flex 纵向布局 */
.modal-content {
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.modal-body {
  padding: 0;
  overflow-y: auto;
}

.detail-section {
  margin-bottom: 24px;
}

.detail-section.half {
  flex: 1;
}

.detail-row {
  display: flex;
  gap: 24px;
}

.detail-section label {
  display: block;
  font-size: var(--fs-sm);
  color: var(--text-3);
  margin-bottom: 8px;
  letter-spacing: 0.5px;
  font-weight: 500;
}

.detail-value {
  font-size: var(--fs-md);
  color: var(--text);
  margin: 0;
  line-height: 1.6;
}

.detail-value.summary {
  line-height: 1.7;
  padding: 14px 16px;
  background: var(--panel-2);
  border-radius: var(--radius-lg);
  border: 1px solid var(--border);
}

.detail-value.empty {
  color: var(--text-3);
  font-style: italic;
}

.section-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 8px;
}

.section-header label {
  margin-bottom: 0;
}

.btn-regenerate {
  padding: 5px 12px;
  background: var(--chip-bg);
  border: 1px solid var(--border);
  color: var(--text-2);
  border-radius: var(--radius-lg);
  cursor: pointer;
  font-size: var(--fs-sm);
  font-weight: 500;
  font-family: inherit;
  transition: border-color 0.12s, background 0.12s;
}

.btn-regenerate:hover:not(:disabled) {
  background: var(--hover);
  border-color: var(--text-3);
}

.btn-regenerate:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.keywords-list {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.keyword-tag {
  padding: 5px 12px;
  background: var(--chip-bg);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  font-size: var(--fs-sm);
  color: var(--text);
  font-weight: 500;
}

.content-preview {
  font-size: var(--fs-base);
  line-height: 1.7;
  color: var(--text-2);
  padding: 16px;
  background: var(--panel-2);
  border-radius: var(--radius-lg);
  border: 1px solid var(--border);
  max-height: 180px;
  overflow-y: auto;
  white-space: pre-wrap;
  word-break: break-word;
}

/* 单篇索引按钮 loading 态：迷你 spinner + 文字 */
.btn-loading {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.spinner-mini {
  display: inline-block;
  width: 11px;
  height: 11px;
  border: 1.5px solid var(--border);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: spin 0.7s linear infinite;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

/* ========== 索引进度浮层：顶部非阻塞面板 ========== */
.index-progress-panel {
  background: var(--panel-2);
  border: 1px solid var(--warn-border);
  border-radius: var(--radius-lg);
  padding: 16px 20px;
  margin-bottom: 16px;
  animation: progressFadeIn 0.25s ease;
}

/* 完成态：边框变绿，表示索引已结束 */
.index-progress-panel.completed {
  border-color: var(--ok);
  background: var(--ok-soft);
}

.progress-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 12px;
}

.progress-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--fs-md);
  font-weight: 500;
  color: var(--text);
}

/* 进行中：琥珀呼吸圆点；完成：绿色对勾 */
.progress-icon.running {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--warn);
  animation: indexingPulse 1.2s ease-in-out infinite;
}

.progress-icon.done {
  color: var(--ok);
  font-size: var(--fs-md);
  line-height: 1;
}

.progress-close {
  background: none;
  border: none;
  color: var(--text-3);
  font-size: var(--fs-xl);
  cursor: pointer;
  padding: 0 4px;
  line-height: 1;
  border-radius: var(--radius-md);
  transition: color 0.12s, background 0.12s;
}

.progress-close:hover {
  color: var(--text);
  background: var(--hover);
}

/* 进度条轨道 */
.progress-bar-track {
  width: 100%;
  height: 6px;
  background: var(--track-off);
  border-radius: var(--radius-xs);
  overflow: hidden;
  margin-bottom: 10px;
}

/* 进度条填充：进行中琥珀，完成绿 */
.progress-bar-fill {
  height: 100%;
  background: var(--warn);
  border-radius: var(--radius-xs);
  transition: width 0.35s ease;
}

.progress-bar-fill.done {
  background: var(--ok);
}

.progress-stats {
  display: flex;
  gap: 16px;
  font-size: var(--fs-sm);
  color: var(--text-3);
  margin-bottom: 6px;
}

.progress-stat-item.success {
  color: var(--ok);
}

.progress-stat-item.fail {
  color: var(--danger);
}

/* 当前正在索引的笔记标题：截断过长标题 */
.progress-current {
  font-size: var(--fs-sm);
  color: var(--text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  padding-top: 4px;
  border-top: 1px solid var(--border-soft);
  margin-top: 4px;
}

@keyframes progressFadeIn {
  from {
    opacity: 0;
    transform: translateY(-8px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

/* 确认对话框挂全局 .modal-overlay / .modal-card.modal-sm / .modal-actions */
.confirm-message {
  font-size: var(--fs-md);
  color: var(--text-2);
  line-height: 1.6;
  margin: 0 0 20px;
}

/* ========== Toast ========== */
.toast {
  position: fixed;
  bottom: 30px;
  left: 50%;
  transform: translateX(-50%);
  background: var(--panel);
  border: 1px solid var(--border);
  padding: 13px 22px;
  border-radius: var(--radius-lg);
  font-size: var(--fs-md);
  color: var(--text);
  z-index: var(--z-toast);
  box-shadow: var(--shadow-2);
  animation: toastUp 0.3s ease;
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

@keyframes toastUp {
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
