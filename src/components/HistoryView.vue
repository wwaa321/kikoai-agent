<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed, nextTick } from 'vue';
import type { ComponentPublicInstance } from 'vue';

/** 每页加载条数 */
const PAGE_SIZE = 30;

/** 时间区间预设（全部 / 今天 / 近 7 天 / 近 30 天），custom 表示手动改了日期 */
type PresetKey = 'all' | 'today' | '7' | '30' | 'custom';

const sessions = ref<any[]>([]);
/** 符合当前筛选条件的总条数（来自 countSessions，用于「已载入 N / 共 M 条」） */
const totalSessions = ref(0);
const searchQuery = ref('');
const startDate = ref('');
const endDate = ref('');
/** 当前选中的时间区间预设 */
const activePreset = ref<PresetKey>('all');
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

/* ── 时间工具：全部按本地时区展示，避免 ISO(UTC) 直接切片造成跨时区偏一天 ── */
function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** Date → <input type="date"> 需要的本地日期字符串 */
function toDateValue(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** 记录时刻：HH:MM（无效时间兜底为 --:--，不让脏数据毁掉整行） */
function formatTime(dateStr: string): string {
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return '--:--';
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/**
 * 会话跨度：updated_at - created_at
 * 两者都在 conversations 表里，属于可计算的真实字段（不引入新接口）
 */
function spanLabel(session: any): string {
  const created = new Date(session.created_at).getTime();
  const updated = new Date(session.updated_at).getTime();
  if (Number.isNaN(created) || Number.isNaN(updated) || updated <= created) return '单条往返';
  const diff = updated - created;
  if (diff < 60000) return '单条往返';
  const mins = Math.round(diff / 60000);
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `${h}h ${pad2(m)}m` : `${h}h`;
}

/** 记录编号：取 UUID 前 4 位大写，作为日志行号（同工牌 KIKO-0N 的编号语义） */
function shortId(id: string): string {
  return (id || '').replace(/-/g, '').slice(0, 4).toUpperCase() || '----';
}

/**
 * 加载会话列表（首页）
 *
 * 重置分页状态，从 offset=0 开始加载；总数与列表并行取回，
 * 用 reqSeq 防止竞态：快速搜索时旧请求结果被丢弃。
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
    totalSessions.value = Number(total) || 0;
    hasMore.value = sessions.value.length < totalSessions.value;
    // 列表重建后 sentinel 是全新节点，需重新挂观测器
    nextTick(() => setupObserver());
  } catch (err) {
    console.error(err);
    if (seq === reqSeq) {
      sessions.value = [];
      totalSessions.value = 0;
      hasMore.value = false;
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

/* ── 时间区间预设：换算成现有的 startDate / endDate 两个参数，后端零改动 ── */
function applyPreset(key: PresetKey) {
  activePreset.value = key;
  const today = new Date();

  if (key === 'all') {
    startDate.value = '';
    endDate.value = '';
  } else if (key === 'custom') {
    return; // 自定义由日期输入直接控制
  } else if (key === 'today') {
    const key0 = toDateValue(today);
    startDate.value = key0;
    endDate.value = key0;
  } else {
    const days = key === '7' ? 7 : 30;
    const from = new Date(today);
    from.setDate(from.getDate() - (days - 1));
    startDate.value = toDateValue(from);
    endDate.value = toDateValue(today);
  }

  loadHistory();
}

/** 手动改日期：区间不再是预设，取消分段选中态 */
function onDateChange() {
  if (!startDate.value && !endDate.value) {
    activePreset.value = 'all';
  } else {
    activePreset.value = 'custom';
  }
  loadHistory();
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
      await loadHistory();
      showNotification('历史记录已清空', 'success');
    } catch (err) {
      console.error(err);
      showNotification('清空失败', 'error');
    }
  }
}

async function deleteSession(id: string) {
  const confirmed = await showConfirmDialog('确定要删除这条对话吗？', '删除对话');
  if (confirmed) {
    try {
      await window.electron.history.deleteSession(id);
      await loadHistory();
      showNotification('对话已删除', 'success');
    } catch (err) {
      console.error(err);
      showNotification('删除失败', 'error');
    }
  }
}

/* ── 行内重命名：复用已存在的 updateSessionTitle IPC ── */
const renamingId = ref<string | null>(null);
const renameDraft = ref('');
const renameInputRef = ref<HTMLInputElement | null>(null);
/** 保存中标记：防止 Enter 与 blur 双触发重复提交 */
let renameSaving = false;

/**
 * 函数式 ref：重命名输入框长在 v-for 内，模板 ref 会被收集成数组，
 * 用回调只记录当前真实挂载的那个元素。
 */
function setRenameInput(el: Element | ComponentPublicInstance | null) {
  renameInputRef.value = (el as HTMLInputElement) || null;
}

function startRename(session: any) {
  renamingId.value = session.id;
  renameDraft.value = session.title || '';

  nextTick(() => {
    renameInputRef.value?.focus();
    renameInputRef.value?.select();
  });
}

function cancelRename() {
  renamingId.value = null;
  renameDraft.value = '';
}

async function commitRename(session: any) {
  // 已结束（Enter 提交后 blur 再触发）或正在保存时直接返回
  if (renamingId.value !== session.id || renameSaving) return;

  const title = renameDraft.value.trim();
  if (!title || title === session.title) {
    cancelRename();
    return;
  }

  renameSaving = true;
  try {
    await window.electron.history.updateSessionTitle(session.id, title);
    session.title = title;
    cancelRename();
    showNotification('已重命名', 'success');
  } catch (err) {
    console.error(err);
    // 失败保留输入框，让用户能重试或改回
    showNotification('重命名失败', 'error');
  } finally {
    renameSaving = false;
  }
}

function openSession(id: string) {
  emit('select-session', id);
}

/**
 * 按本地日期分组：一天一册（今日 / 昨日不做特判，统一给日期与星期）
 *
 * 列表已按 updated_at DESC 排序，这里顺序遍历即可保持倒序；
 * 时间非法的脏数据跳过，避免整页渲染失败。
 */
interface DayGroup {
  key: string;
  month: string;
  label: string;
  weekday: string;
  isToday: boolean;
  items: any[];
}

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

const groupedSessions = computed<DayGroup[]>(() => {
  const groups: DayGroup[] = [];
  const index = new Map<string, DayGroup>();
  const todayKey = toDateValue(new Date());

  for (const s of sessions.value) {
    const d = new Date(s.updated_at);
    if (Number.isNaN(d.getTime())) continue;

    const key = toDateValue(d);
    let group = index.get(key);
    if (!group) {
      group = {
        key,
        month: MONTHS[d.getMonth()],
        label: `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())}`,
        weekday: WEEKDAYS[d.getDay()],
        isToday: key === todayKey,
        items: [],
      };
      index.set(key, group);
      groups.push(group);
    }
    group.items.push(s);
  }

  return groups;
});

// ── 无限滚动：IntersectionObserver 监听底部 sentinel ──
/** 滚动容器：日志簿面板内部滚动（外层 .log-list 不滚） */
const logbookRef = ref<HTMLElement | null>(null);
const sentinelRef = ref<HTMLElement | null>(null);
let observer: IntersectionObserver | null = null;

/**
 * 重建观测器：sentinel 随 v-if 重新渲染，每次列表刷新后都要重新 observe，
 * 否则会盯着已经被移除的旧节点。
 */
function setupObserver() {
  if (observer) {
    observer.disconnect();
    observer = null;
  }
  if (!sentinelRef.value || !logbookRef.value) return;

  observer = new IntersectionObserver(
    (entries) => {
      if (entries[0].isIntersecting && hasMore.value && !isLoadingMore.value && !isLoading.value) {
        loadMore();
      }
    },
    { root: logbookRef.value, rootMargin: '120px' }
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
    <!-- 页头固定，滚动只发生在下方日志区（日期册页头粘顶） -->
    <div class="history-frame">
      <header class="page-header">
        <div class="brand">
          <span class="brand-label">Session Log</span>
          <h2>对话历史</h2>
          <p class="page-sub">按发生时刻记入日志簿，一天一册；点开任意一条即可接着上次说。</p>
        </div>
        <div class="header-actions">
          <div class="search-box">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m16.5 16.5 4 4"/></svg>
            <input
              ref="searchInputRef"
              v-model="searchQuery"
              class="search-input"
              type="text"
              placeholder="搜索对话标题"
              autocomplete="off"
              @input="onSearchInput"
            >
            <kbd>/</kbd>
          </div>
          <button class="btn-ghost" @click="clearHistory">清空所有</button>
          <button class="btn-primary" @click="emit('select-session', null)">+ 新对话</button>
        </div>
      </header>

      <!-- 筛选行：区间预设（分段控件）+ 自定义日期 + 总量摘要 -->
      <div class="filter-bar">
        <div class="mode-toggle filter-seg">
          <button type="button" :class="{ active: activePreset === 'all' }" @click="applyPreset('all')">全部</button>
          <button type="button" :class="{ active: activePreset === 'today' }" @click="applyPreset('today')">今天</button>
          <button type="button" :class="{ active: activePreset === '7' }" @click="applyPreset('7')">近 7 天</button>
          <button type="button" :class="{ active: activePreset === '30' }" @click="applyPreset('30')">近 30 天</button>
        </div>
        <div class="range">
          <input v-model="startDate" class="date-input" type="date" aria-label="起始日期" @change="onDateChange">
          <span class="range-sep">→</span>
          <input v-model="endDate" class="date-input" type="date" aria-label="结束日期" @change="onDateChange">
        </div>
        <span class="filter-spacer"></span>
        <span class="log-count">共 <b>{{ totalSessions }}</b> 条 · 已载入 <b>{{ sessions.length }}</b></span>
      </div>
    </div>

    <!-- 日志区：外层只负责占位，真正的滚动发生在日志簿内部，
         这样日期册页头既能粘顶，撕线缺口也仍被面板裁切 -->
    <div class="log-list">
      <!-- 首次加载：同尺寸面板占位，避免页面塌陷 -->
      <div v-if="isLoading" class="logbook state-panel">加载中...</div>

      <!-- 空态：同尺寸面板（脸标 + 主文案 + 引导） -->
      <div v-else-if="sessions.length === 0" class="logbook empty-log">
        <span class="empty-face">·︿·</span>
        <span class="empty-title">{{ searchQuery.trim() ? '没有匹配的对话' : '暂无历史记录' }}</span>
        <span class="empty-hint">
          {{ searchQuery.trim() ? '换个关键词，或把时间区间切回「全部」' : '点右上角「+ 新对话」开始第一段记录' }}
        </span>
      </div>

      <!-- 日志簿：一个描边面板，按日期分册；它自身是滚动容器 -->
      <div v-else ref="logbookRef" class="logbook">
        <template v-for="day in groupedSessions" :key="day.key">
          <!-- 日期册页头：mono 日期 + 星期 + 今日标记 + 当日条数 + 延伸线 -->
          <div class="day-band">
            <span class="d-month">{{ day.month }}</span>
            <span class="d-day">{{ day.label }}</span>
            <span class="d-wd">{{ day.weekday }}</span>
            <span v-if="day.isToday" class="today-tag">今天</span>
            <span class="d-line"></span>
            <span class="d-count">{{ day.items.length }} 条</span>
          </div>

          <div
            v-for="session in day.items"
            :key="session.id"
            class="log-row"
            @click="openSession(session.id)"
          >
            <!-- 时刻 + 时间轴刻度 -->
            <span class="t">{{ formatTime(session.updated_at) }}</span>
            <span class="rail"></span>

            <div class="rec">
              <!-- 重命名：行内输入，Enter 保存 / Esc 取消 / 失焦保存 -->
              <input
                v-if="renamingId === session.id"
                :ref="setRenameInput"
                v-model="renameDraft"
                class="rename-input"
                type="text"
                maxlength="120"
                @click.stop
                @keydown.enter.prevent="commitRename(session)"
                @keydown.esc.prevent="cancelRename"
                @blur="commitRename(session)"
              >
              <div v-else class="rec-title" :title="session.title || '未命名对话'">
                {{ session.title || '未命名对话' }}
              </div>

              <!-- 元信息：编号 / 建立时刻 / 跨度，全部为真实字段可计算 -->
              <div class="rec-meta">
                <span class="rec-id">#{{ shortId(session.id) }}</span>
                <span class="meta-sep">/</span>
                <span>建于 {{ formatTime(session.created_at) }}</span>
                <span class="meta-sep">/</span>
                <span>{{ spanLabel(session) }}</span>
              </div>
            </div>

            <!-- 操作组常显：继续（打开）/ 重命名 / 删除 -->
            <div class="row-actions" @click.stop>
              <button class="act" @click="openSession(session.id)">继续</button>
              <button class="icon-btn" title="重命名" aria-label="重命名" @click="startRename(session)">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>
              </button>
              <button class="icon-btn danger" title="删除对话" aria-label="删除对话" @click="deleteSession(session.id)">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16"/><path d="M9 7V5h6v2"/><path d="M6 7l1 13h10l1-13"/></svg>
              </button>
            </div>
          </div>
        </template>

        <!-- 撕线页脚：日志到底 + 已载入/总量（对应 countSessions） -->
        <div class="perf-divider">
          <span class="end-label">End of log</span>
          <span class="end-note">
            <template v-if="isLoadingMore">加载更多…</template>
            <template v-else>
              已载入 <b>{{ sessions.length }}</b> / 共 <b>{{ totalSessions }}</b> 条
              · {{ hasMore ? '滚动加载' : '已到底' }}
            </template>
          </span>
        </div>

        <!-- 无限滚动 sentinel：必须放在滚动容器（日志簿）内部才会被观测到 -->
        <div ref="sentinelRef" class="scroll-sentinel"></div>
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
   「会话日志簿」隐喻（design-system 3.2）：
   - 日期册页头：一天一册，粘顶，带当日条数
   - 时刻轨：mono 时刻栏 + 1px 竖线 + 圆点刻度，同一天连成时间轴
   - 记录行：标题 + mono 元信息（编号 / 建立时刻 / 跨度）
   - 撕线页脚：END OF LOG + 已载入 / 共 N 条
   左右 28px 由 App main-content 统一提供，视图内水平归零
   ============================================================ */
.history-view {
  display: flex;
  flex-direction: column;
  height: 100%;
  /* 顶部 38px 为 TitleBar 让位 */
  padding: 38px 0 0;
  color: var(--text);
  overflow: hidden;
}

/* 页头 + 筛选行的公共内容列：整幅铺满内容区，与笔记仓库模块同宽 */
.history-frame {
  flex: none;
  width: 100%;
}

/* ========== 页头（20px 顶距 + 14px 底距 + 底部分隔线） ========== */
.page-header {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 20px;
  padding: 20px 0 14px;
  border-bottom: 1px solid var(--border);
}

.brand {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.brand-label {
  font-size: var(--fs-xs);
  letter-spacing: 1.5px;
  text-transform: uppercase;
  color: var(--text-3);
}

.page-header h2 {
  margin: 0;
  font-size: var(--fs-xl);
  font-weight: 500;
  color: var(--text);
}

.page-sub {
  margin: 5px 0 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-3);
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
}

/* 描边按钮：与 .btn-primary（30px）同高，避免页头按钮高低参差 */
.btn-ghost {
  height: 30px;
  padding: 0 12px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--panel);
  color: var(--text-2);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
  transition: border-color 0.12s, color 0.12s;
  white-space: nowrap;
}

.btn-ghost:hover {
  border-color: var(--danger);
  color: var(--danger);
}

/* ========== 搜索框（规范 5.2：描边输入语言 + kbd 提示） ========== */
.search-box {
  position: relative;
  flex: none;
}

.search-box svg {
  position: absolute;
  left: 9px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--text-3);
  pointer-events: none;
}

.search-input {
  width: 224px;
  height: 30px;
  padding: 0 26px 0 28px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--panel);
  color: var(--text);
  font-family: inherit;
  font-size: 12px;
  outline: none;
  transition: border-color 0.12s;
}

.search-input::placeholder {
  color: var(--text-3);
}

.search-input:focus {
  border-color: var(--text-3);
}

.search-box kbd {
  position: absolute;
  right: 7px;
  top: 50%;
  transform: translateY(-50%);
  font-family: var(--mono);
  font-size: 10px;
  line-height: 14px;
  color: var(--text-3);
  background: var(--kbd-bg);
  border: 1px solid var(--border-soft);
  border-bottom-width: 2px;
  border-radius: 4px;
  padding: 0 4px;
  pointer-events: none;
}

/* ========== 筛选行 ========== */
.filter-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 0;
}

/* 复用全局 .mode-toggle（人格配置 / 能力中心同款），此处仅收紧尺寸 */
.filter-seg {
  flex: none;
}

.filter-seg button {
  flex: none;
  padding: 5px 11px;
  font-size: 12px;
  white-space: nowrap;
}

.range {
  display: flex;
  align-items: center;
  gap: 6px;
}

.date-input {
  height: 30px;
  padding: 0 8px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--panel);
  color: var(--text);
  font-family: var(--mono);
  font-size: 11px;
  /* 让原生日期选择器跟随主题 */
  color-scheme: var(--color-scheme, dark);
  transition: border-color 0.12s;
}

.date-input:focus {
  outline: none;
  border-color: var(--text-3);
}

.range-sep {
  color: var(--text-3);
  font-family: var(--mono);
  font-size: 11px;
}

.filter-spacer {
  flex: 1;
}

/* 总量摘要：mono + tabular-nums，多行数字对齐 */
.log-count {
  font-family: var(--mono);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  color: var(--text-3);
  white-space: nowrap;
}

.log-count b {
  color: var(--text-2);
  font-weight: 600;
}

/* ========== 日志区（外层占位，滚动在日志簿内部） ========== */
.log-list {
  flex: 1;
  min-height: 0;
  overflow: hidden;
  padding: 12px 0 24px;
}

/* ========== 日志簿面板 ========== */
.logbook {
  /* 宽度跟随内容区（与笔记仓库卡片区一致），不再居中收窄 */
  width: 100%;
  max-height: 100%;
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  background: var(--panel);
  box-shadow: var(--shadow-1);
  /* 自身是滚动容器：日期册页头才能粘在面板顶部；
     同时 overflow 也让撕线缺口被面板边圆角裁切成半孔 */
  overflow-y: auto;
  /* 预留滚动条槽位，避免出现滚动条时内容列跳 8px */
  scrollbar-gutter: stable;
}

/* ========== 日期册页头（粘顶） ========== */
.day-band {
  position: sticky;
  top: 0;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 7px 14px;
  background: var(--panel-2);
  border-bottom: 1px solid var(--border-soft);
  border-top: 1px solid var(--border-soft);
}

.day-band:first-child {
  border-top: 0;
}

.d-month {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 1.4px;
  text-transform: uppercase;
  color: var(--text-3);
}

.d-day {
  font-family: var(--mono);
  font-size: 13px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.02em;
  color: var(--text);
}

.d-wd {
  font-size: 11px;
  color: var(--text-2);
}

.today-tag {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.06em;
  color: var(--accent);
  background: var(--accent-soft);
  border-radius: 4px;
  padding: 1px 5px;
}

.d-line {
  flex: 1;
  height: 1px;
  background: var(--border-soft);
}

.d-count {
  font-family: var(--mono);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  color: var(--text-3);
}

/* ========== 记录行：时刻 | 轨道 | 记录 | 操作 ========== */
.log-row {
  display: grid;
  grid-template-columns: 46px 18px minmax(0, 1fr) auto;
  align-items: stretch;
  gap: 10px;
  padding: 0 14px 0 0;
  border-bottom: 1px solid var(--border-soft);
  cursor: pointer;
  transition: background 0.12s;
}

.log-row:hover {
  background: var(--panel-2);
}

.t {
  padding-top: 12px;
  font-family: var(--mono);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.01em;
  text-align: right;
  color: var(--text-3);
}

/* 时刻轨：竖线 + 圆点刻度。主线用 --border 而非 --border-soft，
   否则暗色下与面板同色、时间轴线索消失 */
.rail {
  position: relative;
  display: flex;
  justify-content: center;
}

.rail::before {
  content: "";
  position: absolute;
  top: 0;
  bottom: 0;
  width: 1px;
  background: var(--border);
}

.rail::after {
  content: "";
  position: absolute;
  top: 15px;
  width: 5px;
  height: 5px;
  border-radius: 999px;
  background: var(--panel);
  border: 1px solid var(--text-3);
  transition: border-color 0.12s;
}

.log-row:hover .rail::after {
  border-color: var(--text-2);
}

.rec {
  min-width: 0;
  padding: 10px 0 11px;
}

.rec-title {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transition: color 0.12s;
}

.log-row:hover .rec-title {
  color: var(--accent-hover);
}

.rename-input {
  width: 100%;
  height: 24px;
  padding: 0 6px;
  margin: -2px 0;
  border: 1px solid var(--accent);
  border-radius: var(--r-sm);
  background: var(--panel);
  color: var(--text);
  font-family: inherit;
  font-size: 13.5px;
  font-weight: 600;
  outline: none;
}

/* 元信息行：编号 / 建立时刻 / 跨度 */
.rec-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 4px;
  font-family: var(--mono);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  color: var(--text-3);
}

.rec-id {
  color: var(--text-2);
}

.meta-sep {
  color: var(--border);
}

/* 操作组常显（不做 hover 才浮现） */
.row-actions {
  display: flex;
  align-items: center;
  gap: 3px;
  align-self: center;
}

.act {
  height: 26px;
  padding: 0 9px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--panel);
  color: var(--text-2);
  font-family: inherit;
  font-size: 11.5px;
  cursor: pointer;
  transition: border-color 0.12s, color 0.12s;
}

.act:hover {
  border-color: var(--text-3);
  color: var(--text);
}

/* ========== 撕线页脚（全局 .perf-divider 提供几何，见 components.css） ========== */
.end-label {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 1.4px;
  text-transform: uppercase;
  color: var(--text-3);
}

.end-note {
  font-family: var(--mono);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  color: var(--text-3);
}

.end-note b {
  color: var(--text-2);
  font-weight: 600;
}

/* ========== 加载 / 空态面板 ========== */
.state-panel {
  padding: 56px 0;
  text-align: center;
  font-size: var(--fs-base);
  color: var(--text-2);
}

.empty-log {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 72px 24px 76px;
}

.empty-face {
  font-family: var(--mono);
  font-size: 18px;
  letter-spacing: 0.08em;
  color: var(--text-3);
}

.empty-title {
  margin-top: 4px;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-2);
}

.empty-hint {
  font-size: 11.5px;
  color: var(--text-3);
}

/* ========== 无限滚动 sentinel ========== */
.scroll-sentinel {
  height: 1px;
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

/* ========== 窄屏：收起日期区间与副标，操作组保留 ========== */
@media (max-width: 900px) {
  .range {
    display: none;
  }
}

@media (max-width: 760px) {
  .page-sub {
    display: none;
  }
  .search-input {
    width: 150px;
  }
}
</style>
