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
        <div class="lock-icon">🔒</div>
        <h2>高级功能锁定</h2>
        <p>知识库功能仅限高级用户使用。</p>
        <button class="unlock-btn" @click="showActivationModal = true">立即解锁</button>
      </div>
    </div>
    <ActivationModal v-model="showActivationModal" />

    <!-- 主内容 -->
    <div class="kb-container">
      <!-- 顶部统计 -->
      <div class="kb-header">
        <h2>📚 知识库管理</h2>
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
            <span class="progress-icon" v-if="indexProgress.phase === 'indexing'">⚡</span>
            <span class="progress-icon" v-else>✓</span>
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
        <div class="search-box">
          <input 
            v-model="searchQuery" 
            placeholder="搜索知识库..." 
            @keyup.enter="searchNotes"
          >
          <button class="btn-search" @click="searchNotes">🔍</button>
        </div>
        
        <div class="filter-tabs">
          <button 
            :class="{ active: filterMode === 'all' }" 
            @click="filterMode = 'all'; currentPage = 1; loadNotes()"
          >全部</button>
          <button 
            :class="{ active: filterMode === 'indexed' }" 
            @click="filterMode = 'indexed'; currentPage = 1; loadNotes()"
          >已索引</button>
          <button 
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

      <!-- 操作栏 -->
      <div class="kb-actions" v-if="hasSelectedNotes">
        <span class="selection-info">已选择 {{ selectedNotes.size }} 篇笔记</span>
        <button class="btn-action primary" @click="indexSelectedNotes" :disabled="isBusy">
          {{ isIndexing ? '索引中...' : '索引选中' }}
        </button>
        <button class="btn-action" @click="clearSelection" :disabled="isBusy">取消选择</button>
      </div>

      <!-- 笔记列表 -->
      <div class="notes-list">
        <div v-if="isLoading" class="loading-state">
          <p>加载中...</p>
        </div>
        
        <div v-else-if="notes.length === 0" class="empty-state">
          <p>暂无笔记，请先在设置中配置知识库目录并扫描笔记</p>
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
              <span v-if="note.is_indexed === 1" class="status-badge indexed">已索引</span>
              <span v-else-if="note.is_indexed === 2" class="status-badge indexing">
                <span class="indexing-dot"></span>索引中
              </span>
              <span v-else class="status-badge unindexed">未索引</span>
            </div>
            <div class="words-cell">{{ (note.word_count ?? 0).toLocaleString() }}</div>
            <div class="date-cell">{{ formatDate(note.indexed_at) }}</div>
            <div class="actions-cell">
              <button
                v-if="note.is_indexed === 1"
                class="btn-small detail"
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
    </div>

    <!-- 笔记详情弹窗 -->
    <div v-if="showNoteDetail && selectedNote" class="modal-overlay" @click.self="showNoteDetail = false">
      <div class="modal-content">
        <div class="modal-header">
          <h3>{{ selectedNote.title }}</h3>
          <button class="modal-close" @click="showNoteDetail = false">×</button>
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
  background: var(--glass-bg);
  position: relative;
  padding-top: 48px;
}

.premium-lock-overlay {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  background: rgba(0, 0, 0, 0.75);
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
  border: 1px solid var(--line);
  box-shadow: 0 30px 80px rgba(0, 0, 0, 0.55);
  max-width: 420px;
}

.lock-icon {
  font-size: 52px;
  margin-bottom: 24px;
}

.lock-content h2 {
  font-size: var(--fs-xl);
  font-weight: 500;
  margin-bottom: 12px;
  color: var(--text);
}

.lock-content p {
  color: var(--muted);
  font-size: var(--fs-md);
  line-height: 1.6;
  margin-bottom: 8px;
}

.unlock-btn {
  margin-top: 24px;
  padding: 12px 28px;
  background: rgba(255, 255, 255, 0.08);
  color: var(--text);
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: var(--radius-lg);
  font-size: var(--fs-md);
  cursor: pointer;
  font-weight: 500;
  transition: all 0.25s ease;
}

.unlock-btn:hover {
  background: rgba(255, 255, 255, 0.12);
  border-color: rgba(255, 255, 255, 0.15);
}

.kb-container {
  flex: 1;
  display: flex;
  flex-direction: column;
  padding: 24px 28px;
  overflow: hidden;
}

.kb-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 24px;
  padding-bottom: 20px;
  border-bottom: 1px solid var(--line);
}

.kb-header h2 {
  margin: 0;
  font-size: var(--fs-md);
  font-weight: 500;
  color: var(--text);
}

.kb-stats-bar {
  display: flex;
  gap: 12px;
}

.stat-badge {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 10px 18px;
  background: rgba(255, 255, 255, 0.03);
  border-radius: var(--radius-lg);
  border: 1px solid rgba(255, 255, 255, 0.05);
}

.stat-badge.highlight {
  background: rgba(255, 255, 255, 0.06);
  border-color: rgba(255, 255, 255, 0.08);
}

.stat-num {
  font-size: var(--fs-xl);
  font-weight: 600;
  color: var(--text);
}

.stat-text {
  font-size: var(--fs-sm);
  color: var(--muted);
  letter-spacing: 0.3px;
}

.kb-toolbar {
  display: flex;
  gap: 14px;
  margin-bottom: 18px;
}

.search-box {
  flex: 1;
  display: flex;
  gap: 10px;
}

.search-box input {
  flex: 1;
  padding: 12px 18px;
  border-radius: var(--radius-lg);
  border: 1px solid rgba(255, 255, 255, 0.04);
  background: rgba(255, 255, 255, 0.035);
  color: var(--text);
  font-size: var(--fs-md);
  transition: all 0.25s ease;
}

.search-box input:focus {
  outline: none;
  border-color: rgba(255, 255, 255, 0.1);
  background: rgba(255, 255, 255, 0.045);
}

.search-box input::placeholder {
  color: var(--muted);
}

.btn-search {
  padding: 12px 18px;
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: var(--radius-lg);
  cursor: pointer;
  font-size: var(--fs-lg);
  transition: all 0.25s ease;
}

.btn-search:hover {
  background: rgba(255, 255, 255, 0.1);
}

.filter-tabs {
  display: flex;
  gap: 6px;
}

.filter-tabs button {
  padding: 10px 18px;
  background: transparent;
  border: 1px solid rgba(255, 255, 255, 0.06);
  color: var(--muted);
  border-radius: var(--radius-lg);
  cursor: pointer;
  font-size: var(--fs-base);
  font-weight: 500;
  transition: all 0.25s ease;
}

.filter-tabs button:hover {
  border-color: rgba(255, 255, 255, 0.1);
  color: var(--text);
}

.filter-tabs button.active {
  background: rgba(255, 255, 255, 0.06);
  border-color: rgba(255, 255, 255, 0.1);
  color: var(--text);
}

.sync-actions {
  display: flex;
  gap: 10px;
}

.btn-sync {
  padding: 10px 16px;
  background: transparent;
  border: 1px solid rgba(255, 255, 255, 0.06);
  color: var(--text);
  border-radius: var(--radius-lg);
  cursor: pointer;
  font-size: var(--fs-base);
  font-weight: 500;
  transition: all 0.25s ease;
}

.btn-sync:hover:not(:disabled) {
  border-color: rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.04);
}

.btn-sync.primary {
  background: rgba(255, 255, 255, 0.06);
  border-color: rgba(255, 255, 255, 0.1);
}

.btn-sync:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.update-info {
  display: flex;
  gap: 12px;
  padding: 14px 18px;
  background: rgba(232, 196, 104, 0.08);
  border: 1px solid rgba(232, 196, 104, 0.15);
  border-radius: var(--radius-lg);
  margin-bottom: 18px;
}

.update-badge {
  padding: 5px 12px;
  border-radius: var(--radius-md);
  font-size: var(--fs-sm);
  font-weight: 500;
}

.update-badge.new {
  background: rgba(125, 211, 168, 0.15);
  color: var(--success);
}

.update-badge.updated {
  background: rgba(232, 196, 104, 0.15);
  color: var(--warning);
}

.update-badge.deleted {
  background: rgba(232, 120, 120, 0.15);
  color: var(--error);
}

.kb-actions {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 14px 18px;
  background: rgba(255, 255, 255, 0.03);
  border-radius: var(--radius-lg);
  margin-bottom: 18px;
  border: 1px solid rgba(255, 255, 255, 0.05);
}

.selection-info {
  font-size: var(--fs-base);
  color: var(--muted);
}

.btn-action {
  padding: 8px 16px;
  background: transparent;
  border: 1px solid rgba(255, 255, 255, 0.08);
  color: var(--text);
  border-radius: var(--radius-lg);
  cursor: pointer;
  font-size: var(--fs-base);
  font-weight: 500;
  transition: all 0.25s ease;
}

.btn-action:hover {
  border-color: rgba(255, 255, 255, 0.15);
  background: rgba(255, 255, 255, 0.04);
}

.btn-action.primary {
  background: rgba(255, 255, 255, 0.06);
  border-color: rgba(255, 255, 255, 0.1);
}

.btn-action:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.notes-list {
  flex: 1;
  overflow-y: auto;
  border: 1px solid var(--line);
  border-radius: var(--radius-xl);
  background: rgba(255, 255, 255, 0.015);
}

.loading-state,
.empty-state {
  display: flex;
  justify-content: center;
  align-items: center;
  height: 200px;
  color: var(--muted);
  font-size: var(--fs-md);
}

.list-header {
  display: flex;
  align-items: center;
  padding: 14px 18px;
  background: rgba(255, 255, 255, 0.02);
  border-bottom: 1px solid var(--line);
  font-size: var(--fs-sm);
  color: var(--muted);
  font-weight: 500;
  text-transform: uppercase;
  letter-spacing: 1px;
}

.note-row {
  display: flex;
  align-items: center;
  padding: 14px 18px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.03);
  transition: all 0.25s ease;
}

.note-row:hover {
  background: rgba(255, 255, 255, 0.03);
}

.note-row.selected {
  background: rgba(255, 255, 255, 0.05);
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
  color: var(--muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  margin-top: 4px;
}

.status-cell {
  width: 90px;
  text-align: center;
}

.status-badge {
  display: inline-block;
  padding: 4px 10px;
  border-radius: var(--radius-md);
  font-size: var(--fs-sm);
  font-weight: 500;
}

.status-badge.indexed {
  background: rgba(125, 211, 168, 0.15);
  color: var(--success);
}

.status-badge.indexing {
  background: rgba(232, 196, 104, 0.15);
  color: var(--warning);
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

/* 索引中徽章的呼吸点动画，强化「正在处理」的视觉反馈 */
.indexing-dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--warning);
  animation: indexingPulse 1.2s ease-in-out infinite;
}

@keyframes indexingPulse {
  0%, 100% { opacity: 0.4; transform: scale(0.85); }
  50% { opacity: 1; transform: scale(1.15); }
}

.status-badge.unindexed {
  background: rgba(255, 255, 255, 0.06);
  color: var(--muted);
}

.words-cell {
  width: 90px;
  text-align: right;
  font-size: var(--fs-base);
  color: var(--muted);
}

.date-cell {
  width: 110px;
  text-align: center;
  font-size: var(--fs-sm);
  color: var(--muted);
}

.actions-cell {
  width: 100px;
  text-align: center;
}

.btn-small {
  padding: 6px 12px;
  background: transparent;
  border: 1px solid rgba(255, 255, 255, 0.08);
  color: var(--muted);
  border-radius: var(--radius-md);
  cursor: pointer;
  font-size: var(--fs-sm);
  font-weight: 500;
  transition: all 0.25s ease;
}

.btn-small:hover {
  border-color: rgba(255, 255, 255, 0.15);
  color: var(--text);
  background: rgba(255, 255, 255, 0.04);
}

.btn-small.primary {
  background: rgba(255, 255, 255, 0.06);
  border-color: rgba(255, 255, 255, 0.1);
  color: var(--text);
}

.pagination {
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 16px;
  padding: 18px;
  border-top: 1px solid var(--line);
}

.pagination button {
  padding: 8px 18px;
  background: transparent;
  border: 1px solid rgba(255, 255, 255, 0.06);
  color: var(--text);
  border-radius: var(--radius-lg);
  cursor: pointer;
  font-size: var(--fs-base);
  font-weight: 500;
  transition: all 0.25s ease;
}

.pagination button:hover:not(:disabled) {
  border-color: rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.04);
}

.pagination button:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.page-info {
  font-size: var(--fs-base);
  color: var(--muted);
}

.modal-overlay {
  position: fixed;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  background: rgba(0, 0, 0, 0.7);
  backdrop-filter: blur(12px);
  display: flex;
  justify-content: center;
  align-items: center;
  z-index: var(--z-overlay);
}

.modal-content {
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: var(--radius-xl);
  width: 90%;
  max-width: 620px;
  max-height: 85vh;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  box-shadow: 0 30px 80px rgba(0, 0, 0, 0.55);
}

.modal-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 20px 24px;
  border-bottom: 1px solid var(--line);
}

.modal-header h3 {
  margin: 0;
  font-size: var(--fs-md);
  font-weight: 500;
  color: var(--text);
}

.modal-close {
  background: none;
  border: none;
  color: var(--muted);
  font-size: var(--fs-2xl);
  cursor: pointer;
  padding: 4px;
  line-height: 1;
  border-radius: var(--radius-md);
  transition: all 0.2s ease;
}

.modal-close:hover {
  color: var(--text);
  background: rgba(255, 255, 255, 0.05);
}

.modal-body {
  padding: 24px;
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
  color: var(--muted);
  margin-bottom: 8px;
  text-transform: uppercase;
  letter-spacing: 1px;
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
  background: rgba(255, 255, 255, 0.03);
  border-radius: var(--radius-lg);
  border: 1px solid rgba(255, 255, 255, 0.05);
}

.detail-value.empty {
  color: var(--muted);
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
  padding: 6px 14px;
  background: transparent;
  border: 1px solid rgba(255, 255, 255, 0.1);
  color: var(--text);
  border-radius: var(--radius-lg);
  cursor: pointer;
  font-size: var(--fs-sm);
  font-weight: 500;
  transition: all 0.25s ease;
}

.btn-regenerate:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.06);
  border-color: rgba(255, 255, 255, 0.15);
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
  padding: 6px 14px;
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: var(--radius-lg);
  font-size: var(--fs-sm);
  color: var(--text);
  font-weight: 500;
}

.content-preview {
  font-size: var(--fs-base);
  line-height: 1.7;
  color: var(--muted);
  padding: 16px;
  background: rgba(255, 255, 255, 0.02);
  border-radius: var(--radius-lg);
  border: 1px solid rgba(255, 255, 255, 0.05);
  max-height: 180px;
  overflow-y: auto;
  white-space: pre-wrap;
  word-break: break-word;
}

.btn-small.detail {
  background: transparent;
  border-color: rgba(255, 255, 255, 0.1);
  color: var(--text);
}

.btn-small.detail:hover {
  background: rgba(255, 255, 255, 0.06);
  border-color: rgba(255, 255, 255, 0.15);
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
  border: 1.5px solid rgba(255, 255, 255, 0.25);
  border-top-color: var(--text);
  border-radius: 50%;
  animation: spin 0.7s linear infinite;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

/* 索引进度浮层：顶部非阻塞面板 */
.index-progress-panel {
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid rgba(232, 196, 104, 0.25);
  border-radius: var(--radius-lg);
  padding: 16px 20px;
  margin-bottom: 18px;
  animation: progressFadeIn 0.25s ease;
}

/* 完成态：边框变绿色，表示索引已结束 */
.index-progress-panel.completed {
  border-color: rgba(125, 211, 168, 0.35);
  background: rgba(125, 211, 168, 0.05);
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

.progress-icon {
  font-size: var(--fs-md);
  line-height: 1;
}

.progress-close {
  background: none;
  border: none;
  color: var(--muted);
  font-size: var(--fs-xl);
  cursor: pointer;
  padding: 0 4px;
  line-height: 1;
  border-radius: var(--radius-md);
  transition: all 0.2s ease;
}

.progress-close:hover {
  color: var(--text);
  background: rgba(255, 255, 255, 0.06);
}

/* 进度条轨道 */
.progress-bar-track {
  width: 100%;
  height: 6px;
  background: rgba(255, 255, 255, 0.05);
  border-radius: var(--radius-xs);
  overflow: hidden;
  margin-bottom: 10px;
}

/* 进度条填充：进行中为琥珀色渐变，完成态为绿色 */
.progress-bar-fill {
  height: 100%;
  background: linear-gradient(90deg, rgba(232, 196, 104, 0.7), rgba(232, 196, 104, 0.95));
  border-radius: var(--radius-xs);
  transition: width 0.35s ease;
}

.progress-bar-fill.done {
  background: linear-gradient(90deg, rgba(125, 211, 168, 0.7), rgba(125, 211, 168, 0.95));
}

.progress-stats {
  display: flex;
  gap: 16px;
  font-size: var(--fs-sm);
  color: var(--muted);
  margin-bottom: 6px;
}

.progress-stat-item.success {
  color: var(--success);
}

.progress-stat-item.fail {
  color: var(--error);
}

/* 当前正在索引的笔记标题：截断过长标题 */
.progress-current {
  font-size: var(--fs-sm);
  color: var(--muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  padding-top: 4px;
  border-top: 1px solid rgba(255, 255, 255, 0.04);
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
  background: rgba(255, 255, 255, 0.05);
  color: var(--muted);
  border: 1px solid rgba(255, 255, 255, 0.08);
}

.confirm-btn.cancel:hover {
  background: rgba(255, 255, 255, 0.08);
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
