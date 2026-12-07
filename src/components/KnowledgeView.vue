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

// 进度条百分比（0-100），用于作业条底边扫格线宽度
const progressPercent = computed(() => {
  if (!indexProgress.value || indexProgress.value.total === 0) return 0;
  return Math.round((indexProgress.value.current / indexProgress.value.total) * 100);
});

// 编目覆盖率：已编目 / 卡片总数。没有卡片时返回 0，模板里显示「—」而不是 0%
const coverPercent = computed(() => {
  if (!stats.value.noteCount) return 0;
  return Math.round((stats.value.indexedCount / stats.value.noteCount) * 100);
});

/**
 * 页头「编目覆盖」量规的 20 格状态。
 * 亮格数按真实占比取整（不编造刻度），一格 = 5%。
 */
const coverCells = computed(() => {
  const lit = Math.round((coverPercent.value / 100) * 20);
  return Array.from({ length: 20 }, (_, i) => i < lit);
});

// 未编目数量：用于筛选 chip 的计数（总数 - 已编目）
const unindexedCount = computed(() => Math.max(0, stats.value.noteCount - stats.value.indexedCount));

/**
 * 卡号：当前页内的位次（offset + 行序 + 1）。
 * 数据库里没有人类可读编号，所以这里只表示「它是本页第几张卡」，不虚构 ID。
 */
function cardNo(index: number): string {
  return String((currentPage.value - 1) * pageSize + index + 1).padStart(3, '0');
}

// 详情卡头部的卡号：找不到对应行（异常情况）时显示占位，不显示错误位次
const detailNo = computed(() => {
  if (!selectedNote.value) return '—';
  const idx = notes.value.findIndex(n => n.id === selectedNote.value!.id);
  return idx >= 0 ? cardNo(idx) : '—';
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

  // 索引进行中：将当前处理的笔记行状态更新为「编目中」（is_indexed = 2）
  // 这样行徽章会立即从「未编目」变为「编目中」，给用户即时反馈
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

  // 单篇索引：使用按钮 loading + 行徽章反馈，不显示作业条（只有 1 篇，整条进度是累赘）
  isIndexing.value = true;
  indexProgressMode.value = 'single';
  singleIndexingId.value = note.id;
  // 立即将行状态置为「编目中」，让用户看到即时反馈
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

// 列表列里用的短日期（MM/DD）：等宽数字下与字数、状态同一行对齐，比完整年份更省宽
function formatShortDate(dateStr: string | null): string {
  if (!dateStr) return '—';
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return '—';
  return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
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
  // 订阅索引进度事件：后端在每篇笔记索引前后推送，前端实时更新作业条和行状态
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
    <!-- 高级功能锁定：遮罩 + 一张解锁话术卡（保持原有付费门槛） -->
    <div v-if="!userStore.isPremium" class="premium-lock-overlay">
      <div class="lock-card">
        <span class="lock-mark">Premium Only</span>
        <h3>知识库属于高级功能</h3>
        <p>编目后的卡片会进入本地检索索引，供 Agent 在对话中引用你的笔记。解锁后即可建立索引。</p>
        <button class="btn-primary" @click="showActivationModal = true">立即解锁</button>
      </div>
    </div>
    <ActivationModal v-model="showActivationModal" />

    <div class="kb-container">
      <!-- 页头：字标 + 标题 + 台账 + 编目覆盖量规 -->
      <header class="kb-head">
        <div class="kb-title">
          <span class="brand-label">KNOWLEDGE INDEX</span>
          <h2>知识库</h2>
        </div>

        <div class="ledger">
          <div class="ledger-item dir-item">
            <span class="ledger-num">{{ stats.folderCount }}</span>
            <span class="ledger-label">目录</span>
          </div>
          <div class="ledger-item">
            <span class="ledger-num">{{ stats.noteCount }}</span>
            <span class="ledger-label">卡片</span>
          </div>
          <div class="ledger-item">
            <span class="ledger-num ok">{{ stats.indexedCount }}</span>
            <span class="ledger-label">已编目</span>
          </div>
          <div class="ledger-item">
            <span class="ledger-num">{{ stats.totalWords.toLocaleString() }}</span>
            <span class="ledger-label">字数</span>
          </div>

          <!-- 编目覆盖：20 格 = 100%，亮格数按真实占比取整 -->
          <div class="cover">
            <div class="cover-top">
              <span>编目覆盖</span>
              <span class="cover-pct">{{ stats.noteCount ? coverPercent + '%' : '—' }}</span>
            </div>
            <div class="cover-track">
              <i v-for="(on, i) in coverCells" :key="i" :class="{ on }"></i>
            </div>
          </div>
        </div>
      </header>

      <!-- 作业条：批量编目 / 同步更新时显示；单篇索引只走行内状态，不出整条进度 -->
      <div
        v-if="showIndexProgress && indexProgressMode !== 'single' && indexProgress"
        class="job-strip"
        :class="{ done: indexProgress.phase === 'completed' }"
      >
        <span class="job-dot"></span>
        <span class="job-title">
          <template v-if="indexProgress.phase === 'indexing'">
            {{ indexProgressMode === 'sync' ? '同步更新中' : '编目中' }}
          </template>
          <template v-else>
            {{ indexProgressMode === 'sync' ? '同步完成' : '编目完成' }}
          </template>
        </span>
        <span class="job-count">{{ indexProgress.current }} / {{ indexProgress.total }}</span>
        <span class="job-meta">
          成功 <b>{{ indexProgress.successCount }}</b>
          <template v-if="indexProgress.failCount > 0"> · 失败 <em>{{ indexProgress.failCount }}</em></template>
        </span>
        <span
          v-if="indexProgress.phase === 'indexing' && indexProgress.currentNoteTitle"
          class="job-current"
        >正在编目：{{ indexProgress.currentNoteTitle }}</span>
        <button
          v-if="indexProgress.phase === 'completed'"
          class="job-close"
          @click="closeIndexProgress"
          aria-label="关闭"
        >×</button>
        <!-- 底边扫格线：2px 推进条，替代原来的横向大进度条 -->
        <span class="job-scan" :style="{ width: progressPercent + '%' }"></span>
      </div>

      <!-- 检查更新结果：三条增量 + 一句后果说明 -->
      <div
        v-if="updateInfo && (updateInfo.newNotes > 0 || updateInfo.deletedNotes > 0 || updateInfo.updatedNotes > 0)"
        class="delta-strip"
      >
        <span class="delta-title">检查结果</span>
        <span v-if="updateInfo.newNotes > 0" class="delta-item add"><b>+{{ updateInfo.newNotes }}</b> 张新卡</span>
        <span v-if="updateInfo.updatedNotes > 0" class="delta-item"><b>{{ updateInfo.updatedNotes }}</b> 张已变更</span>
        <span v-if="updateInfo.deletedNotes > 0" class="delta-item del"><b>{{ updateInfo.deletedNotes }}</b> 张已移除</span>
        <span class="delta-hint">同步后，新增与变更的卡片会重新编目</span>
      </div>

      <!-- 工具行：搜索 + 状态筛选（带计数）+ 检查更新 / 同步更新 -->
      <div class="kb-tools">
        <div class="search-box">
          <input
            v-model="searchQuery"
            placeholder="搜索卡片标题、路径或正文…"
            @keyup.enter="searchNotes"
          >
          <button class="btn-search" @click="searchNotes" aria-label="搜索">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
          </button>
        </div>

        <div class="chips">
          <button
            class="chip"
            :class="{ active: filterMode === 'all' }"
            @click="filterMode = 'all'; currentPage = 1; loadNotes()"
          >全部<span class="n">{{ stats.noteCount }}</span></button>
          <button
            class="chip"
            :class="{ active: filterMode === 'indexed' }"
            @click="filterMode = 'indexed'; currentPage = 1; loadNotes()"
          >已编目<span class="n">{{ stats.indexedCount }}</span></button>
          <button
            class="chip"
            :class="{ active: filterMode === 'unindexed' }"
            @click="filterMode = 'unindexed'; currentPage = 1; loadNotes()"
          >未编目<span class="n">{{ unindexedCount }}</span></button>
        </div>

        <div class="spacer"></div>

        <button
          class="btn"
          @click="checkUpdates"
          :disabled="isCheckingUpdates || isSyncing || isIndexing"
        >{{ isCheckingUpdates ? '检查中…' : '检查更新' }}</button>
        <button
          v-if="updateInfo && (updateInfo.newNotes > 0 || updateInfo.updatedNotes > 0)"
          class="btn primary"
          @click="syncUpdates"
          :disabled="isBusy"
        >{{ isSyncing ? '同步中…' : '同步更新' }}</button>
      </div>

      <!-- 卡盒 -->
      <section class="box">
        <div class="box-head">
          <span class="box-mark">CARD BOX</span>
          <span class="box-note">
            <template v-if="searchQuery.trim()">搜索 · 命中 {{ totalNotes }} 张</template>
            <template v-else-if="filterMode === 'indexed'">筛选 · 已编目</template>
            <template v-else-if="filterMode === 'unindexed'">筛选 · 未编目</template>
            <template v-else>本页 {{ notes.length }} 张</template>
          </span>
          <div class="spacer"></div>
          <span class="box-count">共 {{ totalNotes }} 张</span>
        </div>

        <div class="box-body">
          <div v-if="isLoading" class="state-block">
            <div class="loading-spinner"></div>
            <p>加载中…</p>
          </div>

          <div v-else-if="notes.length === 0" class="empty">
            <div class="empty-face">·︿·</div>
            <!-- 三种空态分开写：搜不到 / 该筛选下没有 / 真的还没有卡片 -->
            <template v-if="searchQuery.trim()">
              <p class="empty-title">没有匹配的卡片</p>
              <p class="empty-hint">换个关键词再试，或清空搜索查看全部 {{ stats.noteCount }} 张卡片。</p>
            </template>
            <template v-else-if="filterMode === 'indexed'">
              <p class="empty-title">还没有已编目的卡片</p>
              <p class="empty-hint">切到「未编目」挑几张，点「编目」把它们写进索引。</p>
            </template>
            <template v-else-if="filterMode === 'unindexed'">
              <p class="empty-title">所有卡片都已编目</p>
              <p class="empty-hint">索引是最新的。新增笔记后点右上「检查更新」即可发现变化。</p>
            </template>
            <template v-else>
              <p class="empty-title">卡盒里还没有卡片</p>
              <p class="empty-hint">先到「设置 → 知识库」圈定笔记目录，扫描后这里会列出每一个可编目的笔记文件。</p>
            </template>
          </div>

          <template v-else>
            <div class="col-head">
              <div class="c-check">
                <label class="box-check">
                  <input
                    type="checkbox"
                    :checked="selectedNotes.size === notes.length"
                    :disabled="isBusy"
                    @change="selectAllNotes"
                  >
                </label>
              </div>
              <div class="c-tab"></div>
              <div class="c-no">NO.</div>
              <div class="c-main">CARD</div>
              <div class="c-status">STATE</div>
              <div class="c-words">WORDS</div>
              <div class="c-date">INDEXED</div>
              <div class="c-act"></div>
            </div>

            <div
              v-for="(note, index) in notes"
              :key="note.id"
              class="row"
              :class="{ selected: selectedNotes.has(note.id) }"
            >
              <div class="c-check">
                <label class="box-check">
                  <input
                    type="checkbox"
                    :checked="selectedNotes.has(note.id)"
                    :disabled="isBusy"
                    @change="toggleNoteSelection(note.id)"
                  >
                </label>
              </div>

              <!-- 卡沿索引标签：已编目=绿 / 编目中=琥珀 / 未编目=虚线空槽 -->
              <div class="c-tab">
                <span
                  class="tab"
                  :class="{ ok: note.is_indexed === 1, running: note.is_indexed === 2, off: note.is_indexed === 0 }"
                ></span>
              </div>

              <div class="c-no"><span>{{ cardNo(index) }}</span></div>

              <div class="c-main">
                <span class="card-title" :title="note.title">{{ note.title }}</span>
                <span class="card-path" :title="note.path">{{ note.path }}</span>
              </div>

              <div class="c-status">
                <span v-if="note.is_indexed === 1" class="stamp ok"><i></i>已编目</span>
                <span v-else-if="note.is_indexed === 2" class="stamp running"><i></i>编目中</span>
                <span v-else class="stamp off">未编目</span>
              </div>

              <div class="c-words">
                <span>{{ note.is_indexed === 1 ? (note.word_count ?? 0).toLocaleString() : '—' }}</span>
              </div>

              <div class="c-date">
                <span>{{ note.is_indexed === 1 ? formatShortDate(note.indexed_at) : '—' }}</span>
              </div>

              <div class="c-act">
                <button v-if="note.is_indexed === 1" :disabled="isBusy" @click="viewNoteDetail(note)">详情</button>
                <button
                  v-if="note.is_indexed === 0"
                  class="go"
                  :disabled="isBusy || singleIndexingId === note.id"
                  @click="indexSingleNote(note)"
                >{{ singleIndexingId === note.id ? '编目中' : '编目' }}</button>
                <button v-if="note.is_indexed === 1" :disabled="isBusy" @click="removeFromIndex(note)">移除</button>
                <span v-if="note.is_indexed === 2" class="working"><i></i>写入中</span>
              </div>
            </div>
          </template>
        </div>

        <!-- 撕线页脚：载入量与页码都印在页脚上 -->
        <footer class="perf-divider perf">
          <span class="perf-mark">END OF INDEX</span>
          <span class="perf-count">已载入 <b>{{ notes.length }}</b> / 共 <b>{{ totalNotes }}</b> 张</span>
          <div class="spacer"></div>
          <div class="pager">
            <button :disabled="currentPage === 1" @click="changePage(currentPage - 1)" aria-label="上一页">‹</button>
            <span class="page-now"><b>{{ currentPage }}</b> / {{ totalPages || 1 }}</span>
            <button :disabled="currentPage === totalPages || totalPages === 0" @click="changePage(currentPage + 1)" aria-label="下一页">›</button>
          </div>
        </footer>
      </section>
    </div>

    <!-- 批量操作浮条：选中后从底部浮现（深色胶囊，固定深底不随主题翻转） -->
    <Transition name="bulk">
      <div v-if="hasSelectedNotes" class="bulk">
        <span class="n">{{ selectedNotes.size }}</span>
        <span class="bulk-label">张已选</span>
        <span class="sep"></span>
        <button class="solid" @click="indexSelectedNotes" :disabled="isBusy">
          {{ isIndexing ? '编目中…' : '编目选中' }}
        </button>
        <button @click="clearSelection" :disabled="isBusy">取消选择</button>
      </div>
    </Transition>

    <!-- 详情：单张索引卡的展开 -->
    <Teleport to="body">
      <div v-if="showNoteDetail && selectedNote" class="detail-mask" @click.self="showNoteDetail = false">
        <div class="detail-card">
          <header class="detail-head">
            <div class="detail-no">NO. {{ detailNo }}</div>
            <div class="detail-titles">
              <h3>{{ selectedNote.title }}</h3>
              <span class="card-path" :title="selectedNote.path">{{ selectedNote.path }}</span>
            </div>
            <button class="detail-close" @click="showNoteDetail = false" aria-label="关闭">✕</button>
          </header>

          <div class="detail-body">
            <dl class="detail-meta">
              <div><dt>WORDS</dt><dd>{{ (selectedNote.word_count ?? 0).toLocaleString() }}</dd></div>
              <div><dt>INDEXED</dt><dd>{{ formatDate(selectedNote.indexed_at) }}</dd></div>
              <div><dt>KEYWORDS</dt><dd>{{ selectedNote.keywords ? selectedNote.keywords.split(',').length : 0 }}</dd></div>
              <div>
                <dt>STATE</dt>
                <dd><span class="stamp ok"><i></i>已编目</span></dd>
              </div>
            </dl>

            <section class="sec">
              <div class="sec-head">
                <span class="sec-label">SUMMARY / 摘要</span>
                <button class="sec-action" @click="regenerateSummary" :disabled="isRegenerating">
                  {{ isRegenerating ? '生成中…' : '重新生成' }}
                </button>
              </div>
              <p v-if="selectedNote.summary" class="summary-text">{{ selectedNote.summary }}</p>
              <p v-else class="summary-empty">暂无摘要，可以点「重新生成」让 Agent 补一份。</p>
            </section>

            <section class="sec">
              <div class="sec-head">
                <span class="sec-label">KEYWORDS / 关键词</span>
              </div>
              <div v-if="selectedNote.keywords" class="tags">
                <span
                  v-for="(keyword, i) in selectedNote.keywords.split(',')"
                  :key="keyword + '-' + i"
                  class="tag"
                >{{ keyword.trim() }}</span>
              </div>
              <p v-else class="summary-empty">暂无关键词</p>
            </section>

            <section class="sec">
              <div class="sec-head">
                <span class="sec-label">PREVIEW / 正文预览</span>
              </div>
              <div class="preview">
                {{ selectedNote.content?.substring(0, 500) || '无内容' }}{{ selectedNote.content && selectedNote.content.length > 500 ? '…' : '' }}
              </div>
            </section>
          </div>

          <footer class="detail-foot">
            <span class="perf-mark">CARD · INDEXED</span>
            <div class="spacer"></div>
            <button class="btn" @click="showNoteDetail = false">关闭</button>
          </footer>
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
/* ============================================================
   隐喻：索引卡盒 / 编目台（Index Cabinet）
   - 整页 = 一只卡盒；每篇笔记 = 一张索引卡（卡沿标签 + 状态章 + 卡号）
   - 卡盒内部：盒头字标 + 吸顶列标 + 行间虚线（索引卡横格）+ 撕线页脚（页码印在页脚）
   - 全局令牌与基元（perf-divider / chip / state-block）优先复用，只在本模块内补卡片语言
   ============================================================ */
.knowledge-view {
  position: relative;
  display: flex;
  height: 100%;
  color: var(--text);
  background: var(--bg);
  overflow: hidden;
  /* 顶部让位给 TitleBar（38px，与 HistoryView / MemoryView 惯例一致）；
     底部留 20px：卡盒是一张有描边的卡，贴着窗口底边会读成「被裁掉」 */
  padding: 38px 0 20px;
}

/* ============ 付费锁定 ============ */
.premium-lock-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(28, 27, 24, .5);
  z-index: var(--z-modal);
}

:root[data-theme='dark'] .premium-lock-overlay {
  background: rgba(0, 0, 0, .62);
}

.lock-card {
  width: 360px;
  padding: 32px 28px;
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  background: var(--panel);
  box-shadow: var(--shadow-modal);
  text-align: center;
}

/* 封条：虚线标签，暗示「未拆封」而不是普通徽章 */
.lock-mark {
  display: inline-block;
  margin-bottom: 14px;
  padding: 3px 8px;
  border: 1px dashed var(--border);
  border-radius: 4px;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: .14em;
  text-transform: uppercase;
  color: var(--text-3);
}

.lock-card h3 {
  font-size: 15px;
  font-weight: 600;
  margin-bottom: 8px;
}

.lock-card p {
  margin-bottom: 18px;
  font-size: var(--fs-base);
  line-height: 1.7;
  color: var(--text-2);
}

.lock-card .btn-primary {
  height: 32px;
  padding: 0 16px;
  margin: 0;
}

/* ============ 页面骨架 ============ */
.kb-container {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

/* ============ 页头 ============ */
.kb-head {
  flex: none;
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 24px;
  /* 20px 顶距对齐对话历史（.history-header 的 20px 0 14px），
     叠加外层 38px 的 TitleBar 让位，页头字标不会贴住窗口上沿 */
  padding: 20px 0 14px;
}

.brand-label {
  display: block;
  margin-bottom: 5px;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: .16em;
  text-transform: uppercase;
  color: var(--text-3);
}

.kb-title h2 {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  letter-spacing: -.01em;
}

/* 台账：mono 数字 + 10.5px 标签，分栏用左描边（隐藏某栏时不会留下悬空分隔线） */
.ledger {
  display: flex;
  align-items: flex-end;
  gap: 20px;
}

.ledger-item {
  text-align: right;
  padding-left: 20px;
  border-left: 1px solid var(--border-soft);
}

.ledger-item:first-child {
  padding-left: 0;
  border-left: 0;
}

.ledger-num {
  display: block;
  font-family: var(--mono);
  font-variant-numeric: tabular-nums;
  font-size: 17px;
  font-weight: 600;
  line-height: 1.1;
  letter-spacing: -.02em;
}

.ledger-num.ok {
  color: var(--ok);
}

.ledger-label {
  display: block;
  margin-top: 3px;
  font-size: 10.5px;
  color: var(--text-3);
}

/* 编目覆盖：20 格小量规（一格 = 5%） */
.cover {
  display: flex;
  flex-direction: column;
  gap: 5px;
  width: 168px;
  padding-left: 20px;
  border-left: 1px solid var(--border-soft);
  margin-bottom: 1px;
}

.cover-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  font-size: 10.5px;
  color: var(--text-3);
}

.cover-pct {
  font-family: var(--mono);
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  color: var(--text-2);
}

.cover-track {
  display: flex;
  gap: 2px;
  height: 6px;
}

.cover-track i {
  flex: 1;
  border-radius: 1px;
  background: var(--border-soft);
}

.cover-track i.on {
  background: var(--text-3);
}

/* ============ 作业条 ============ */
.job-strip {
  position: relative;
  flex: none;
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 12px;
  padding: 9px 12px;
  border: 1px solid var(--warn-border);
  border-radius: var(--r-md);
  background: var(--warn-bg);
  font-size: 11.5px;
  color: var(--text-2);
  overflow: hidden;
}

.job-strip.done {
  border-color: var(--success-border);
  background: var(--ok-soft);
}

.job-dot {
  width: 6px;
  height: 6px;
  flex: none;
  border-radius: 50%;
  background: var(--warn);
  animation: jobPulse 1.2s ease-in-out infinite;
}

.job-strip.done .job-dot {
  background: var(--ok);
  animation: none;
}

@keyframes jobPulse {
  0%, 100% { opacity: .35; transform: scale(.85); }
  50% { opacity: 1; transform: scale(1.15); }
}

.job-title {
  color: var(--text);
  font-weight: 500;
}

.job-count {
  font-family: var(--mono);
  font-variant-numeric: tabular-nums;
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
}

.job-meta {
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-3);
}

.job-meta b {
  color: var(--ok);
  font-weight: 600;
}

.job-meta em {
  color: var(--danger);
  font-style: normal;
}

.job-current {
  margin-left: auto;
  max-width: 300px;
  font-size: 10.5px;
  color: var(--text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 完成态没有「当前卡片」占位，关闭按钮自己靠右 */
.job-close {
  flex: none;
  margin-left: auto;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--text-3);
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
}

.job-close:hover {
  background: var(--hover);
  color: var(--text);
}

/* 底边 2px 扫格线：真实进度，不额外占版面 */
.job-scan {
  position: absolute;
  left: 0;
  bottom: 0;
  height: 2px;
  background: var(--warn);
  transition: width .3s ease;
}

.job-strip.done .job-scan {
  background: var(--ok);
}

/* ============ 检查更新结果条 ============ */
.delta-strip {
  flex: none;
  display: flex;
  align-items: center;
  gap: 14px;
  margin-bottom: 12px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-left: 2px solid var(--warn);
  border-radius: 0 var(--r-md) var(--r-md) 0;
  background: var(--panel-2);
  font-size: var(--fs-base);
  color: var(--text-2);
}

.delta-title {
  font-size: 10.5px;
  letter-spacing: .04em;
  color: var(--text-3);
}

.delta-item {
  font-family: var(--mono);
  font-variant-numeric: tabular-nums;
  font-size: 11.5px;
  color: var(--text-2);
}

.delta-item b {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}

.delta-item.add b { color: var(--ok); }
.delta-item.del b { color: var(--danger); }

.delta-hint {
  margin-left: auto;
  font-size: 10.5px;
  color: var(--text-3);
}

/* ============ 工具行 ============ */
.kb-tools {
  flex: none;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 0 12px;
}

.search-box {
  flex: 1;
  max-width: 360px;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 32px;
  padding: 0 6px 0 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel);
  transition: border-color .12s;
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
  font-size: 12.5px;
  color: var(--text);
}

.search-box input::placeholder {
  color: var(--text-3);
}

.btn-search {
  width: 24px;
  height: 24px;
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
  transition: background .12s, color .12s;
}

.btn-search:hover {
  background: var(--hover);
  color: var(--text);
}

.chips {
  display: flex;
  gap: 4px;
}

/* 筛选 chip 复用全局 .chip / .chip.active，这里只补高度与 mono 计数 */
.chips .chip {
  height: 28px;
  gap: 5px;
  padding: 0 9px;
  font-size: 11.5px;
}

.chips .chip .n {
  font-family: var(--mono);
  font-variant-numeric: tabular-nums;
  font-size: 10.5px;
  color: var(--text-3);
}

.chips .chip.active .n {
  color: var(--accent);
}

.spacer {
  flex: 1;
}

/* 次级按钮：描边，不抢本屏唯一的实心强调 */
.btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 11px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--panel);
  color: var(--text-2);
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: border-color .12s, background .12s, color .12s;
}

.btn:hover:not(:disabled) {
  border-color: var(--text-3);
  background: var(--hover);
  color: var(--text);
}

.btn:disabled {
  opacity: .4;
  cursor: not-allowed;
}

/* 唯一实心强调：同步更新（只在真的有更新时出现） */
.btn.primary {
  border-color: var(--accent);
  background: var(--accent);
  color: #fff;
}

.btn.primary:hover:not(:disabled) {
  border-color: var(--accent-hover);
  background: var(--accent-hover);
  color: #fff;
}

/* ============ 卡盒 ============ */
.box {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  background: var(--panel);
  box-shadow: var(--shadow-1);
  /* 必须裁剪：撕线缺口的半圆依赖这一层 */
  overflow: hidden;
}

.box-head {
  flex: none;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 14px;
  border-bottom: 1px solid var(--border);
  background: var(--panel-2);
}

.box-mark {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: .14em;
  text-transform: uppercase;
  color: var(--text-3);
}

.box-note {
  font-size: 10.5px;
  color: var(--text-3);
}

.box-count {
  font-family: var(--mono);
  font-variant-numeric: tabular-nums;
  font-size: 10px;
  letter-spacing: .04em;
  color: var(--text-3);
}

/* 滚动体：独立滚动 + 预留滚动条槽，避免滚动条出现时列宽跳动 */
.box-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  scrollbar-gutter: stable;
}

/* 列标吸顶；底色必须不透明，否则行内容会透出来 */
.col-head {
  position: sticky;
  top: 0;
  z-index: 2;
  display: flex;
  align-items: center;
  height: 30px;
  padding: 0 14px;
  background: var(--panel);
  border-bottom: 1px solid var(--border-soft);
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: .12em;
  text-transform: uppercase;
  color: var(--text-3);
}

/* ============ 行：一张索引卡 ============ */
.row {
  display: flex;
  align-items: center;
  height: 54px;
  padding: 0 14px;
  border-bottom: 1px dashed var(--border);
  transition: background .12s;
}

.row:hover {
  background: var(--hover);
}

.row.selected {
  background: var(--accent-soft);
}

/* 单元格列宽（窄屏会隐藏其中的字数与日期列） */
.c-check {
  width: 34px;
  flex: none;
  display: flex;
  align-items: center;
}

.c-tab {
  width: 12px;
  flex: none;
  display: flex;
  align-items: center;
}

.c-no {
  width: 38px;
  flex: none;
}

.c-main {
  flex: 1;
  min-width: 0;
  padding-right: 12px;
}

.c-status {
  width: 78px;
  flex: none;
}

.c-words {
  width: 66px;
  flex: none;
  text-align: right;
}

.c-date {
  width: 74px;
  flex: none;
  text-align: center;
}

.c-act {
  width: 128px;
  flex: none;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
}

/* 卡沿标签：贴在卡左沿的一小片色条（未编目是虚线空槽 = 待填格） */
.tab {
  width: 3px;
  height: 20px;
  border-radius: 2px;
}

.tab.ok { background: var(--ok); }
.tab.running { background: var(--warn); }

.tab.off {
  border: 1px dashed var(--border);
}

.c-no span {
  font-family: var(--mono);
  font-variant-numeric: tabular-nums;
  font-size: 10.5px;
  color: var(--text-3);
}

.card-title {
  display: block;
  font-size: 12.5px;
  font-weight: 500;
  line-height: 1.35;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.card-path {
  display: block;
  margin-top: 3px;
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 状态章：与全局胶囊不同，这里用方角描边章 —— 索引卡上盖的章，
   未编目用虚线（待填），让「没编目」在扫视时自动跳到眼前 */
.stamp {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 20px;
  padding: 0 7px;
  border-radius: 4px;
  font-size: 10.5px;
  line-height: 1;
  white-space: nowrap;
}

.stamp i {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: currentColor;
}

.stamp.ok {
  border: 1px solid var(--success-border);
  background: var(--ok-soft);
  color: var(--ok);
}

.stamp.running {
  border: 1px solid var(--warn-border);
  background: var(--warn-bg);
  color: var(--warn);
}

.stamp.running i {
  animation: jobPulse 1.2s ease-in-out infinite;
}

.stamp.off {
  border: 1px dashed var(--border);
  color: var(--text-3);
}

.stamp.off i {
  display: none;
}

.c-words span {
  font-family: var(--mono);
  font-variant-numeric: tabular-nums;
  font-size: 11.5px;
  color: var(--text-2);
}

.c-date span {
  font-family: var(--mono);
  font-variant-numeric: tabular-nums;
  font-size: 10.5px;
  color: var(--text-3);
}

/* 行内操作默认半隐，hover / 选中才实写，避免整屏都是按钮 */
.c-act button {
  height: 24px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--text-3);
  font-family: inherit;
  font-size: var(--fs-sm);
  cursor: pointer;
  opacity: 0;
  transition: opacity .12s, border-color .12s, background .12s, color .12s;
}

.row:hover .c-act button,
.row.selected .c-act button {
  opacity: 1;
}

.c-act button:hover:not(:disabled) {
  border-color: var(--border);
  background: var(--panel-2);
  color: var(--text);
}

.c-act button:disabled {
  opacity: .35;
  cursor: not-allowed;
}

/* 未编目行的主动作「编目」：常显，描边强调（不做实心，实心留给同步） */
.c-act button.go {
  opacity: 1;
  border-color: rgba(var(--accent-rgb), .45);
  color: var(--accent);
}

.c-act button.go:hover:not(:disabled) {
  border-color: var(--accent);
  background: var(--accent-soft);
}

/* 批量编目 / 同步进行中，行内「编目」也要明确失效（覆盖 .go 的常显规则） */
.c-act button.go:disabled {
  opacity: .35;
  border-color: var(--border);
  color: var(--text-3);
}

.working {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-3);
}

.working i {
  width: 10px;
  height: 10px;
  border: 1.5px solid var(--border);
  border-top-color: var(--warn);
  border-radius: 50%;
  animation: spin .7s linear infinite;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

/* 勾选框：印刷式，勾上只加笔迹不做实心块 */
.box-check {
  position: relative;
  display: inline-flex;
  width: 14px;
  height: 14px;
}

.box-check input {
  appearance: none;
  width: 14px;
  height: 14px;
  margin: 0;
  border: 1px solid var(--text-3);
  border-radius: 3px;
  background: transparent;
  cursor: pointer;
  transition: border-color .12s, background .12s;
}

.box-check input:hover {
  border-color: var(--text-2);
}

.box-check input:checked {
  border-color: var(--accent);
  background: var(--accent-soft);
}

.box-check input:checked::after {
  content: '';
  position: absolute;
  left: 4.5px;
  top: 1.5px;
  width: 4px;
  height: 8px;
  border: solid var(--accent);
  border-width: 0 1.5px 1.5px 0;
  transform: rotate(40deg);
}

.box-check input:disabled {
  opacity: .4;
  cursor: not-allowed;
}

/* ============ 撕线页脚（几何来自全局 .perf-divider，这里只排内容） ============ */
.perf {
  padding: 7px 14px;
  gap: 10px;
}

.perf-mark {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: .14em;
  text-transform: uppercase;
  color: var(--text-3);
}

.perf-count {
  font-family: var(--mono);
  font-variant-numeric: tabular-nums;
  font-size: 10.5px;
  color: var(--text-3);
}

.perf-count b {
  color: var(--text-2);
  font-weight: 600;
}

.pager {
  display: flex;
  align-items: center;
  gap: 4px;
}

.pager button {
  width: 22px;
  height: 20px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: transparent;
  color: var(--text-2);
  font-family: var(--mono);
  font-size: 10px;
  cursor: pointer;
  transition: border-color .12s, background .12s, color .12s;
}

.pager button:hover:not(:disabled) {
  border-color: var(--text-3);
  color: var(--text);
}

.pager button:disabled {
  opacity: .35;
  cursor: not-allowed;
}

.page-now {
  padding: 0 4px;
  font-family: var(--mono);
  font-variant-numeric: tabular-nums;
  font-size: 10.5px;
  color: var(--text-3);
}

.page-now b {
  color: var(--text);
  font-weight: 600;
}

/* ============ 空态：卡盒空着，内容在盒内垂直居中 ============ */
.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  height: 100%;
  min-height: 260px;
  padding: 40px 24px;
  text-align: center;
}

.empty-face {
  font-family: var(--mono);
  font-size: 15px;
  letter-spacing: .1em;
  color: var(--text-3);
}

.empty-title {
  font-size: 13px;
  color: var(--text-2);
}

.empty-hint {
  max-width: 340px;
  font-size: 11.5px;
  line-height: 1.7;
  color: var(--text-3);
}

/* ============ 批量浮条（深色胶囊，固定深底不随主题翻转） ============ */
.bulk {
  position: absolute;
  left: 50%;
  bottom: 24px;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px 8px 14px;
  border: 1px solid rgba(255, 255, 255, .12);
  border-radius: var(--r-lg);
  background: #1F1E1B;
  color: #fff;
  box-shadow: var(--shadow-2);
  z-index: 10;
}

.bulk .n {
  font-family: var(--mono);
  font-variant-numeric: tabular-nums;
  font-size: 13px;
  font-weight: 600;
  color: #F0B79F;
}

.bulk-label {
  font-size: 11.5px;
  color: rgba(255, 255, 255, .72);
}

.bulk .sep {
  width: 1px;
  height: 16px;
  background: rgba(255, 255, 255, .15);
}

.bulk button {
  height: 26px;
  padding: 0 10px;
  border: 1px solid rgba(255, 255, 255, .2);
  border-radius: var(--r-sm);
  background: transparent;
  color: #fff;
  font-family: inherit;
  font-size: 11.5px;
  cursor: pointer;
  transition: background .12s;
}

.bulk button:hover:not(:disabled) {
  background: rgba(255, 255, 255, .1);
}

.bulk button:disabled {
  opacity: .5;
  cursor: not-allowed;
}

.bulk button.solid {
  border-color: var(--accent);
  background: var(--accent);
}

.bulk button.solid:hover:not(:disabled) {
  background: var(--accent-hover);
}

.bulk-enter-active,
.bulk-leave-active {
  transition: opacity .18s ease, transform .18s ease;
}

.bulk-enter-from,
.bulk-leave-to {
  opacity: 0;
  transform: translateX(-50%) translateY(16px);
}

/* ============ 详情：单张索引卡 ============ */
.detail-mask {
  position: fixed;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 40px 24px;
  background: rgba(28, 27, 24, .38);
  z-index: var(--z-modal);
}

:root[data-theme='dark'] .detail-mask {
  background: rgba(0, 0, 0, .58);
}

.detail-card {
  display: flex;
  flex-direction: column;
  width: 640px;
  max-width: 100%;
  max-height: 100%;
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  background: var(--panel);
  box-shadow: var(--shadow-modal);
  overflow: hidden;
}

.detail-head {
  flex: none;
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 14px 16px 12px;
  border-bottom: 1px solid var(--border);
}

.detail-no {
  flex: none;
  margin-top: 2px;
  font-family: var(--mono);
  font-variant-numeric: tabular-nums;
  font-size: 10.5px;
  color: var(--text-3);
}

.detail-titles {
  flex: 1;
  min-width: 0;
}

.detail-titles h3 {
  margin: 0 0 4px;
  font-size: var(--fs-md);
  font-weight: 600;
  line-height: 1.4;
  color: var(--text);
}

.detail-titles .card-path {
  margin-top: 0;
}

.detail-close {
  flex: none;
  width: 24px;
  height: 24px;
  border: 0;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--text-3);
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
  transition: background .12s, color .12s;
}

.detail-close:hover {
  background: var(--hover);
  color: var(--text);
}

.detail-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  scrollbar-gutter: stable;
  padding: 14px 16px;
}

.detail-meta {
  display: flex;
  align-items: center;
  gap: 18px;
  margin: 0 0 14px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--border-soft);
}

.detail-meta > div {
  display: flex;
  align-items: baseline;
  gap: 6px;
}

.detail-meta dt {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: .12em;
  color: var(--text-3);
}

.detail-meta dd {
  margin: 0;
  font-family: var(--mono);
  font-variant-numeric: tabular-nums;
  font-size: 11.5px;
  color: var(--text-2);
}

.sec {
  margin-bottom: 16px;
}

.sec-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 7px;
}

.sec-label {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: .12em;
  color: var(--text-3);
}

.sec-action {
  height: 22px;
  padding: 0 8px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--text-3);
  font-family: inherit;
  font-size: 10.5px;
  cursor: pointer;
  transition: border-color .12s, background .12s, color .12s;
}

.sec-action:hover:not(:disabled) {
  border-color: var(--text-3);
  background: var(--hover);
  color: var(--text);
}

.sec-action:disabled {
  opacity: .4;
  cursor: not-allowed;
}

/* 摘要 = 卡上的批注：左侧强调竖线替代整块浅底卡 */
.summary-text {
  margin: 0;
  padding: 11px 13px;
  border: 1px solid var(--border-soft);
  border-left: 2px solid rgba(var(--accent-rgb), .5);
  border-radius: 0 var(--r-sm) var(--r-sm) 0;
  background: var(--panel-2);
  font-size: var(--fs-base);
  line-height: 1.75;
  color: var(--text-2);
}

.summary-empty {
  margin: 0;
  padding: 11px 13px;
  border: 1px dashed var(--border);
  border-radius: var(--r-sm);
  font-size: 11.5px;
  color: var(--text-3);
}

.tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.tag {
  padding: 3px 8px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--chip-bg);
  font-size: 10.5px;
  color: var(--text-2);
}

/* 正文只有 500 字，不做内层滚动：滚动交给卡身，避免双滚动条与半截文字 */
.preview {
  padding: 11px 13px;
  border: 1px solid var(--border-soft);
  border-radius: var(--r-sm);
  background: var(--panel-2);
  font-size: 11.5px;
  line-height: 1.8;
  color: var(--text-2);
  white-space: pre-wrap;
  word-break: break-word;
}

.detail-foot {
  flex: none;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 16px;
  border-top: 1px dashed var(--border);
  background: var(--panel);
}

/* ============ 确认对话框（几何走全局 .modal-*，这里只补正文） ============ */
.confirm-message {
  margin: 0 0 20px;
  font-size: var(--fs-md);
  line-height: 1.6;
  color: var(--text-2);
}

/* ============ Toast ============ */
.toast {
  position: fixed;
  bottom: 30px;
  left: 50%;
  transform: translateX(-50%);
  padding: 13px 22px;
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  background: var(--panel);
  color: var(--text);
  font-size: var(--fs-md);
  box-shadow: var(--shadow-2);
  z-index: var(--z-toast);
  animation: toastUp .3s ease;
}

.toast.success { border-left: 3px solid var(--ok); }
.toast.error { border-left: 3px solid var(--danger); }
.toast.info { border-left: 3px solid var(--info); }

@keyframes toastUp {
  from { opacity: 0; transform: translateX(-50%) translateY(20px); }
  to { opacity: 1; transform: translateX(-50%) translateY(0); }
}

/* ============ 窄屏 ============ */
/* 1100px 以下先舍字数与编目日：它们只影响「值不值得点详情」，不影响编目判断 */
@media (max-width: 1100px) {
  .c-words,
  .c-date {
    display: none;
  }
  .ledger {
    gap: 14px;
  }
  .ledger-item {
    padding-left: 14px;
  }
}

/* 900px 以下再舍卡号与「目录」栏，保证标题与状态章还能各占一段 */
@media (max-width: 900px) {
  .ledger-item.dir-item {
    display: none;
  }
  .cover {
    width: 140px;
    padding-left: 14px;
  }
  .c-no {
    display: none;
  }
  .c-status {
    width: 66px;
  }
  .c-act {
    width: 92px;
  }
  .chips .chip .n {
    display: none;
  }
  .search-box {
    max-width: none;
  }
  .delta-hint,
  .job-current {
    display: none;
  }
}
</style>
