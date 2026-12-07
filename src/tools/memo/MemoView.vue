<script setup lang="ts">
/**
 * MemoView — 备忘录（便签墙 Memo Wall）
 *
 * 设计隐喻：一张便签 = 一张贴在墙上的纸
 * - 便签头：创建日期 + 提醒签（绝对时间 · 倒计时）
 * - 便签身：标题 + 三行内容
 * - 便签脚：更新时间 + 完成 / 编辑 / 删除（半隐，悬停才实显）
 * 墙面分三排：Ringing（有提醒，按到点时间升序）/ Slips（纯备忘）/ Archived（已完成）
 *
 * 数据全部取自 memos 表真实字段：
 * title / content / remind_at / remind_notified / is_done / created_at / updated_at
 * 提醒由主进程每 30s 扫描（remind_at <= now 且未通知且未完成 → 系统通知）
 */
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
const formDone = ref(false);
const isLoading = ref(false);
const searchQuery = ref('');

/**
 * 倒计时基准时刻：每分钟刷新一次
 * 便签上的「还剩 18 小时」是算出来的，不刷新就会停在打开页面的那一刻
 */
const nowTs = ref(Date.now());
let tickTimer: ReturnType<typeof setInterval> | null = null;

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

/* ── 时间工具：remind_at 是本地 "YYYY-MM-DDTHH:mm" 字符串，按本地解析 ── */
function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** Date → <input type="datetime-local"> 需要的本地字符串 */
function toLocalInput(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** 便签头日期：当年 MM/DD，跨年补两位年份 */
function formatCardDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--/--';
  const mm = pad2(d.getMonth() + 1);
  const dd = pad2(d.getDate());
  return d.getFullYear() === new Date().getFullYear()
    ? `${mm}/${dd}`
    : `${String(d.getFullYear()).slice(2)}/${mm}/${dd}`;
}

/** 提醒签上的绝对时间：MM/DD HH:mm */
function formatRemindTime(value: string): string {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '--/-- --:--';
  return `${formatCardDate(value)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** 编辑页脚用的完整时间：MM/DD HH:mm */
function formatFullTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--/-- --:--';
  return `${formatCardDate(iso)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** 便签脚：更新时间的相对说法（7 天以上退回日期） */
function formatRelative(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--';
  const diffMs = Date.now() - d.getTime();
  const diffMin = Math.floor(diffMs / 60000);
  const diffHour = Math.floor(diffMs / 3600000);
  const diffDay = Math.floor(diffMs / 86400000);
  if (diffMin < 1) return '刚刚';
  if (diffMin < 60) return `${diffMin} 分钟前`;
  if (diffHour < 24) return `${diffHour} 小时前`;
  if (diffDay < 7) return `${diffDay} 天前`;
  return formatCardDate(iso);
}

/** 距离到点还有多久（到点未通知时由主进程 30s 内弹通知，所以只写「即将提醒」） */
function formatCountdown(value: string): string {
  const target = new Date(value).getTime();
  if (Number.isNaN(target)) return '';
  const diff = target - nowTs.value;
  if (diff <= 0) return '即将提醒';
  const min = Math.floor(diff / 60000);
  if (min < 60) return `还剩 ${min} 分钟`;
  const hour = Math.floor(min / 60);
  if (hour < 24) return `还剩 ${hour} 小时`;
  return `还剩 ${Math.floor(hour / 24)} 天`;
}

/** 搜索命中切片：把标题/内容里的命中词切出来单独染色（不用 v-html） */
function highlightSegments(text: string, keyword: string): { text: string; hit: boolean }[] {
  const q = keyword.trim();
  if (!q) return [{ text, hit: false }];
  const lower = text.toLowerCase();
  const ql = q.toLowerCase();
  const segs: { text: string; hit: boolean }[] = [];
  let from = 0;
  let idx = lower.indexOf(ql);
  while (idx !== -1) {
    if (idx > from) segs.push({ text: text.slice(from, idx), hit: false });
    segs.push({ text: text.slice(idx, idx + q.length), hit: true });
    from = idx + q.length;
    idx = lower.indexOf(ql, from);
  }
  if (from < text.length) segs.push({ text: text.slice(from), hit: false });
  return segs;
}

/** 两位补零：台账计数统一印两位（09 / 03） */
function p2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** 是否处于搜索态 */
const isSearching = computed(() => searchQuery.value.trim().length > 0);

/** 搜索过滤：标题 + 内容 */
const filteredMemos = computed(() => {
  if (!searchQuery.value.trim()) return memos.value;
  const q = searchQuery.value.toLowerCase();
  return memos.value.filter(m =>
    m.title.toLowerCase().includes(q) || m.content.toLowerCase().includes(q)
  );
});

/* ── 台账计数：一律基于全量，搜索时数字不跳动 ── */
const totalCount = computed(() => memos.value.length);
const ringingCount = computed(() => memos.value.filter(m => !m.is_done && !!m.remind_at).length);
const plainCount = computed(() => memos.value.filter(m => !m.is_done && !m.remind_at).length);
const archivedCount = computed(() => memos.value.filter(m => m.is_done).length);

/** 便签视图模型：把提醒文案、时间、切片一次算好，模板里不再重复调用 */
interface MemoCard {
  memo: MemoItem;
  titleSegs: { text: string; hit: boolean }[];
  bodySegs: { text: string; hit: boolean }[];
  /** 便签头左侧：创建日期 */
  dateLabel: string;
  /** 便签脚左侧：更新时间（已完成则直接写「已完成」） */
  footLabel: string;
  /** 提醒签：无提醒为 null */
  remind: null | {
    /** 「12/05 09:00 · 还剩 18 小时」 */
    text: string;
    /** 已过点且未通知：用 warn 色，别再显示「还剩 0 分钟」 */
    overdue: boolean;
    /** 已经响过了 */
    notified: boolean;
  };
}

/** 组装一张便签的展示数据 */
function buildCard(memo: MemoItem): MemoCard {
  let remind: MemoCard['remind'] = null;
  if (memo.remind_at) {
    const notified = memo.remind_notified === 1;
    const overdue = !notified && new Date(memo.remind_at).getTime() <= nowTs.value;
    const countdown = notified ? '已提醒' : formatCountdown(memo.remind_at);
    remind = {
      text: `${formatRemindTime(memo.remind_at)} · ${countdown}`,
      overdue,
      notified,
    };
  }
  return {
    memo,
    titleSegs: highlightSegments(memo.title, searchQuery.value),
    bodySegs: highlightSegments(memo.content || '', searchQuery.value),
    dateLabel: formatCardDate(memo.created_at),
    footLabel: memo.is_done ? '已完成' : formatRelative(memo.updated_at),
    remind,
  };
}

interface MemoGroup {
  key: string;
  label: string;
  hint: string;
  tone: 'ringing' | 'plain';
  cards: MemoCard[];
}

const wallGroups = computed<MemoGroup[]>(() => {
  // 搜索态：命中结果合成一面墙，不再分组（分组会把「命中几条」拆散）
  if (isSearching.value) {
    if (!filteredMemos.value.length) return [];
    return [{
      key: 'result',
      label: '',
      hint: '',
      tone: 'plain',
      cards: filteredMemos.value.map(buildCard),
    }];
  }

  const active = memos.value.filter(m => !m.is_done);
  // 待响按到点时间升序：最早要响的排最前
  const ringing = active
    .filter(m => !!m.remind_at)
    .sort((a, b) => (a.remind_at! < b.remind_at! ? -1 : 1));
  const plain = active.filter(m => !m.remind_at);
  const archived = memos.value.filter(m => m.is_done);

  const groups: MemoGroup[] = [];
  if (ringing.length) {
    groups.push({
      key: 'ringing',
      label: 'Ringing',
      hint: '到点由系统弹通知；完成或删掉就不再响',
      tone: 'ringing',
      cards: ringing.map(buildCard),
    });
  }
  if (plain.length) {
    groups.push({
      key: 'slips',
      label: 'Slips',
      hint: '纯备忘，不会响',
      tone: 'plain',
      cards: plain.map(buildCard),
    });
  }
  if (archived.length) {
    groups.push({
      key: 'archived',
      label: 'Archived',
      hint: '已完成，不再提醒；可恢复',
      tone: 'plain',
      cards: archived.map(buildCard),
    });
  }
  return groups;
});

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

/** 创建 / 更新便签 */
async function saveMemo() {
  const title = formTitle.value.trim();
  if (!title) return;
  const remindAt = formRemindAt.value || null;

  try {
    if (editingId.value) {
      const original = memos.value.find(m => m.id === editingId.value);
      const payload: Record<string, any> = {
        title,
        content: formContent.value.trim(),
        remind_at: remindAt,
        is_done: formDone.value ? 1 : 0,
      };
      // 只有提醒时间被改过才重置通知标记，否则会把已经响过的旧提醒再弹一次
      if (remindAt && original?.remind_at !== remindAt) {
        payload.remind_notified = 0;
      }
      await window.electron.memo.update(editingId.value, payload);
      NotificationService.success('便签已更新', 'memo');
    } else {
      await window.electron.memo.create(title, formContent.value.trim(), remindAt || undefined);
      NotificationService.success('便签已创建', 'memo');
    }
    closeForm();
    await loadMemos();
  } catch (e) {
    console.error('[MemoView] Failed to save memo:', e);
    NotificationService.error(editingId.value ? '更新便签失败' : '创建便签失败', 'memo');
  }
}

/** 完成 / 恢复：复用 is_done 字段，完成的便签不再触发提醒 */
async function toggleDone(memo: MemoItem) {
  try {
    await window.electron.memo.update(memo.id, { is_done: memo.is_done ? 0 : 1 });
    await loadMemos();
  } catch (e) {
    console.error('[MemoView] Failed to toggle memo done:', e);
    NotificationService.error('更新便签状态失败', 'memo');
  }
}

async function deleteMemo(id: string) {
  /* 弹出确认窗口，用户确认后才执行删除 */
  const ok = await showConfirm('删除便签', '确定删除这张便签？此操作不可恢复。', true);
  if (!ok) return;
  try {
    await window.electron.memo.delete(id);
    await loadMemos();
    NotificationService.success('便签已删除', 'memo');
  } catch (e) {
    console.error('[MemoView] Failed to delete memo:', e);
    NotificationService.error('删除便签失败', 'memo');
  }
}

function openForm() {
  editingId.value = null;
  formTitle.value = '';
  formContent.value = '';
  formRemindAt.value = '';
  formDone.value = false;
  showForm.value = true;
}

function editMemo(memo: MemoItem) {
  editingId.value = memo.id;
  formTitle.value = memo.title;
  formContent.value = memo.content;
  formRemindAt.value = memo.remind_at || '';
  formDone.value = memo.is_done === 1;
  showForm.value = true;
}

function closeForm() {
  showForm.value = false;
  editingId.value = null;
  formTitle.value = '';
  formContent.value = '';
  formRemindAt.value = '';
  formDone.value = false;
}

/** 编辑中的便签（用于页脚的创建/更新时间） */
const editingMemo = computed(() =>
  editingId.value ? memos.value.find(m => m.id === editingId.value) || null : null
);

/** 提醒时间快捷设定：省得手敲日期 */
function applyQuick(kind: 'today' | 'tomorrow' | 'nextMon' | 'plus1h') {
  const now = new Date();
  if (kind === 'plus1h') {
    formRemindAt.value = toLocalInput(new Date(now.getTime() + 3600_000));
    return;
  }
  const d = new Date(now);
  if (kind === 'today') {
    d.setHours(18, 0, 0, 0);
  } else if (kind === 'tomorrow') {
    d.setDate(d.getDate() + 1);
    d.setHours(9, 0, 0, 0);
  } else {
    // 下一个周一（今天就是周一则取下周一）
    const add = (8 - d.getDay()) % 7 || 7;
    d.setDate(d.getDate() + add);
    d.setHours(9, 0, 0, 0);
  }
  formRemindAt.value = toLocalInput(d);
}

onMounted(() => {
  loadMemos();
  tickTimer = setInterval(() => { nowTs.value = Date.now(); }, 60_000);
  window.electron.memo.onRemind((data: { id: string; title: string; content: string; remind_at: string }) => {
    NotificationService.info(`便签提醒: ${data.title}`, 'memo');
    loadMemos();
  });
});

onUnmounted(() => {
  if (tickTimer) clearInterval(tickTimer);
  window.electron.memo.removeRemindListener();
});
</script>

<template>
  <div class="memo-view">
    <!-- 页头：字标 + 标题 + 说明 + 搜索 + 唯一实心强调（新建） -->
    <header class="memo-topbar">
      <div class="memo-brand">
        <span class="brand-label">Memo Wall</span>
        <h2>备忘录</h2>
        <p class="memo-sub">一张便签记一件事：撕下来贴到墙上，带提醒的会被钉在最上面，到点自己响。</p>
      </div>
      <div class="topbar-actions">
        <div class="search-box">
          <svg class="search-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m16.5 16.5 4 4"/></svg>
          <input
            v-model="searchQuery"
            type="text"
            placeholder="搜索便签（标题 / 内容）"
            class="search-input"
            @keydown.esc="searchQuery = ''"
          />
          <button
            v-if="searchQuery"
            class="search-clear"
            title="清空搜索"
            aria-label="清空搜索"
            @click="searchQuery = ''"
          >
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>
        <button class="btn-primary" @click="openForm">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><path d="M12 5v14"/><path d="M5 12h14"/></svg>
          新建便签
        </button>
      </div>
    </header>

    <main class="memo-content">
      <!-- 搜索态：命中范围行 -->
      <div v-if="isSearching" class="scope-row">
        <span class="scope-chip">搜索结果</span>
        <span class="scope-query">“{{ searchQuery.trim() }}”</span>
        <span class="scope-range">· 匹配标题 / 内容</span>
        <span class="scope-count">命中 <b>{{ filteredMemos.length }}</b> · 共 <b>{{ totalCount }}</b></span>
      </div>

      <!-- 常态：台账行（只印能数出来的，没有标签/颜色这类不存在的字段） -->
      <div v-else class="wall-meta">
        <span class="meta-invoke">便签共 <b>{{ p2(totalCount) }}</b> 张</span>
        <span>
          待响 <b>{{ p2(ringingCount) }}</b>
          · 无提醒 <b>{{ p2(plainCount) }}</b>
          · 已完成 <b>{{ p2(archivedCount) }}</b>
        </span>
      </div>

      <!-- 加载态：只在首次冷启动时占位，避免便签墙闪一下空白 -->
      <div v-if="isLoading && !memos.length" class="state-block">
        <div class="loading-spinner"></div>
        <p>加载中...</p>
      </div>

      <!-- 墙面：待响 / 纯备忘 / 已完成 -->
      <div v-for="group in wallGroups" :key="group.key" class="wall-group">
        <div v-if="group.label" class="group" :class="{ ringing: group.tone === 'ringing' }">
          <span class="group-label">{{ group.label }} <b>{{ p2(group.cards.length) }}</b></span>
          <span class="group-rule"></span>
          <span class="group-hint">{{ group.hint }}</span>
        </div>

        <div class="wall">
          <article
            v-for="card in group.cards"
            :key="card.memo.id"
            class="slip"
            :class="{ ringing: !!card.remind && !card.memo.is_done, done: card.memo.is_done }"
          >
            <!-- 便签头：创建日期 + 提醒签 -->
            <div class="slip-head">
              <span class="slip-date">{{ card.dateLabel }}</span>
              <span
                v-if="card.remind"
                class="alarm"
                :class="{ overdue: card.remind.overdue, notified: card.remind.notified }"
              >
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2"/><path d="M5 3 2.5 5.5"/><path d="M19 3l2.5 2.5"/></svg>
                {{ card.remind.text }}
              </span>
            </div>

            <!-- 便签身：标题 + 内容（命中词单独染色） -->
            <h3 class="slip-title" :title="card.memo.title"><span v-for="(seg, i) in card.titleSegs" :key="i" :class="{ hit: seg.hit }">{{ seg.text }}</span></h3>
            <p class="slip-body" :title="card.memo.content"><span v-for="(seg, i) in card.bodySegs" :key="i" :class="{ hit: seg.hit }">{{ seg.text }}</span></p>

            <!-- 便签脚：更新时间 + 完成 / 编辑 / 删除 -->
            <div class="slip-foot">
              <span class="foot-time">{{ card.footLabel }}</span>
              <span class="foot-actions">
                <button
                  class="icon-btn"
                  :class="card.memo.is_done ? '' : 'ok'"
                  :title="card.memo.is_done ? '恢复为待办' : '标记完成'"
                  @click.stop="toggleDone(card.memo)"
                >
                  <svg v-if="card.memo.is_done" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7v6h6"/><path d="M3.5 13a9 9 0 1 0 2.6-8"/></svg>
                  <svg v-else width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 12.5 9.5 18 20 6.5"/></svg>
                </button>
                <button class="icon-btn" title="编辑便签" @click.stop="editMemo(card.memo)">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4z"/></svg>
                </button>
                <button class="icon-btn danger" title="删除便签" @click.stop="deleteMemo(card.memo.id)">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M9 6V4h6v2"/><path d="M6 6l1 14h10l1-14"/></svg>
                </button>
              </span>
            </div>
          </article>
        </div>
      </div>

      <!-- 空态：墙上没便签 / 搜索无命中，用词区分「没写过」和「没搜到」 -->
      <div v-if="!isLoading && wallGroups.length === 0" class="empty-state">
        <span class="empty-face">[ + ]</span>
        <span class="empty-title">{{ isSearching ? '没有匹配的便签' : '墙上还是空的' }}</span>
        <span class="empty-hint">
          {{ isSearching ? '换个词试试，或清空搜索看整面墙' : '点右上角「新建便签」写第一张；要它响，就顺手定个提醒时间' }}
        </span>
        <button v-if="isSearching" class="chip empty-action" @click="searchQuery = ''">清空搜索</button>
      </div>

      <!-- 撕线页脚：墙到此为止 -->
      <div v-if="wallGroups.length" class="foot-wrap">
        <div class="perf-divider">
          <span class="end-stamp">{{ isSearching ? 'End of result' : 'End of wall' }}</span>
          <span class="end-note">
            <template v-if="isSearching">命中 <b>{{ filteredMemos.length }}</b> · 共 <b>{{ totalCount }}</b> 张</template>
            <template v-else>共 <b>{{ totalCount }}</b> 张 · 待响 <b>{{ ringingCount }}</b> · 无提醒 <b>{{ plainCount }}</b> · 已完成 <b>{{ archivedCount }}</b></template>
          </span>
        </div>
      </div>
    </main>

    <!-- 编辑器：标题 / 内容 / 提醒时间（带快捷设定）/ 完成态 -->
    <Teleport to="body">
      <div v-if="showForm" class="modal-overlay" @click.self="closeForm">
        <div class="modal-card memo-editor" ref="showFormModalRef" v-bind="showFormModalAttrs">
          <div class="modal-header memo-editor-head">
            <div class="editor-brand">
              <span class="brand-label">Memo · {{ editingId ? 'Edit' : 'New' }}</span>
              <h3>{{ editingId ? '编辑便签' : '新建便签' }}</h3>
            </div>
            <button class="modal-close" @click="closeForm">✕</button>
          </div>

          <div class="memo-editor-body">
            <div class="field">
              <div class="field-label">标题</div>
              <input
                v-model="formTitle"
                type="text"
                class="input"
                placeholder="一句话说清这件事"
                @keyup.enter="saveMemo"
              />
            </div>

            <div class="field">
              <div class="field-label">
                <span>内容</span>
                <span class="count">{{ formContent.length }} 字</span>
              </div>
              <textarea
                v-model="formContent"
                class="textarea"
                rows="6"
                placeholder="补充细节：数量、时间、找谁、别忘什么"
              ></textarea>
            </div>

            <div class="field">
              <div class="field-label">提醒时间（可选）</div>
              <div class="remind-row">
                <input v-model="formRemindAt" type="datetime-local" class="input remind-input" />
                <button v-if="formRemindAt" class="chip" @click="formRemindAt = ''">清除提醒</button>
              </div>
              <div class="quick-times">
                <button class="quick-time" @click="applyQuick('today')">今天 18:00</button>
                <button class="quick-time" @click="applyQuick('tomorrow')">明天 09:00</button>
                <button class="quick-time" @click="applyQuick('nextMon')">下周一 09:00</button>
                <button class="quick-time" @click="applyQuick('plus1h')">+1 小时</button>
              </div>
              <p class="hint">到点由系统弹通知（每 30 秒检查一次）；标记完成或删掉便签就不再提醒。</p>
            </div>

            <label class="check-line">
              <input type="checkbox" v-model="formDone" />
              已完成（不再提醒）
            </label>
          </div>

          <div class="memo-editor-foot">
            <span v-if="editingMemo" class="edit-meta">
              建于 {{ formatFullTime(editingMemo.created_at) }} · 更新 {{ formatFullTime(editingMemo.updated_at) }}
            </span>
            <button class="btn-cancel" @click="closeForm">取消</button>
            <button class="btn-save" :disabled="!formTitle.trim()" @click="saveMemo">
              {{ editingId ? '保存便签' : '创建便签' }}
            </button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- 删除确认弹窗 -->
    <Teleport to="body">
      <div v-if="confirmVisible" class="modal-overlay" @click.self="onConfirmCancel">
        <div class="modal-card modal-sm" ref="confirmModalRef" v-bind="confirmModalAttrs">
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
  padding-top: 38px; /* TitleBar 38px 浮层让位（阶段2 定律） */
}

/* ========== 页头 ========== */
/* 页头范式（阶段3 定型）：padding 20px 0 14px，左右 28px 由 App main-content 提供 */
.memo-topbar {
  flex-shrink: 0;
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 20px;
  padding: 20px 0 14px;
  /* 右侧让出滚动条（8px）+ 便签墙右留白（12px），页头按钮与便签右边缘对齐 */
  margin-right: 20px;
  border-bottom: 1px solid var(--border);
}

.memo-brand {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.brand-label {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--text-3);
  margin-bottom: 6px;
}

.memo-brand h2 {
  font-size: 19px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text);
}

.memo-sub {
  margin-top: 5px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-3);
  max-width: 480px;
}

.topbar-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
}

/* 窄窗口：页头改为上下两段，搜索框吃掉剩余宽度（避免副标被挤成竖条） */
@media (max-width: 900px) {
  .memo-topbar {
    flex-direction: column;
    align-items: stretch;
    gap: 12px;
  }

  .topbar-actions {
    width: 100%;
  }

  .search-box {
    flex: 1;
    width: auto;
  }
}

/* ========== 搜索框 ========== */
.search-box {
  display: flex;
  align-items: center;
  height: 32px;
  padding: 0 8px 0 9px;
  border-radius: var(--r-sm);
  background: var(--panel);
  border: 1px solid var(--border);
  gap: 7px;
  width: 224px;
  transition: border-color 0.12s ease;
}

.search-box:focus-within {
  border-color: var(--text-3);
}

.search-icon {
  color: var(--text-3);
  flex-shrink: 0;
}

.search-input {
  flex: 1;
  background: transparent;
  border: none;
  outline: none;
  color: var(--text);
  font-size: 12px;
  font-family: inherit;
  min-width: 0;
}

.search-input::placeholder {
  color: var(--text-3);
}

.search-clear {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  width: 18px;
  height: 18px;
  border: none;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
  flex-shrink: 0;
  transition: color 0.12s ease, background 0.12s ease;
}

.search-clear:hover {
  color: var(--text);
  background: var(--hover);
}

/* ========== 内容区 ========== */
.memo-content {
  flex: 1;
  overflow-y: auto;
  /* scrollbar-gutter: stable 让滚动条位置恒定，右留白 12px 才不会随滚动条出现/消失而跳动 */
  scrollbar-gutter: stable;
  padding: 0 12px 100px 0;
}

/* ========== 台账行（mono 计数） ========== */
.wall-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  height: 38px;
  font-family: var(--mono);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.04em;
  color: var(--text-3);
}

.wall-meta b {
  color: var(--text-2);
  font-weight: 500;
}

.meta-invoke {
  display: flex;
  align-items: center;
  gap: 7px;
}

/* ========== 搜索范围行 ========== */
.scope-row {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 38px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 16px;
  font-size: 11.5px;
  color: var(--text-3);
}

.scope-chip {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 8px;
  border: 1px solid rgba(var(--accent-rgb), 0.35);
  border-radius: 99px;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 10.5px;
}

.scope-query {
  font-family: var(--mono);
  font-size: 11px;
  color: var(--text-2);
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.scope-range {
  white-space: nowrap;
}

.scope-count {
  margin-left: auto;
  font-family: var(--mono);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  color: var(--text-3);
  white-space: nowrap;
}

.scope-count b {
  color: var(--text-2);
  font-weight: 500;
}

/* ========== 分组头 ========== */
.group {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 4px 0 12px;
}

.group-label {
  display: flex;
  align-items: center;
  gap: 7px;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--text-3);
  white-space: nowrap;
}

.group-label b {
  font-family: var(--mono);
  font-size: 10px;
  font-weight: 500;
  letter-spacing: 0.04em;
  color: var(--text-2);
  padding: 1px 5px;
  border: 1px solid var(--border-soft);
  border-radius: 4px;
  background: var(--panel-2);
}

.group-rule {
  flex: 1;
  height: 1px;
  background: var(--border-soft);
}

.group-hint {
  font-size: 10.5px;
  color: var(--text-3);
  white-space: nowrap;
}

/* 待响那一排：分组字标与分隔线带强调色，一眼区分「会响的」 */
.group.ringing .group-label {
  color: var(--accent);
}

.group.ringing .group-rule {
  background: rgba(var(--accent-rgb), 0.28);
}

/* ========== 便签墙 ========== */
.wall-group {
  margin-bottom: 24px;
}

.wall {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 12px;
}

/* ========== 便签 ========== */
.slip {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 148px;
  padding: 14px 12px 10px;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--panel);
  box-shadow: var(--shadow-1);
  transition: border-color 0.15s ease, opacity 0.18s ease;
}

.slip:hover {
  border-color: var(--text-3);
}

/* 胶带：把便签贴上墙的那一条（只用形状，不做拟真投影） */
.slip::before {
  content: '';
  position: absolute;
  top: -1px;
  left: 50%;
  transform: translateX(-50%);
  width: 46px;
  height: 7px;
  border: 1px solid var(--border-soft);
  border-top: 0;
  border-radius: 0 0 2px 2px;
  background: var(--panel-2);
}

/* 待响便签：胶带换成强调色，墙上一眼能看出「这张会响」 */
.slip.ringing::before {
  border-color: rgba(var(--accent-rgb), 0.45);
  background: var(--accent-soft);
}

/* 已完成：整张降透明 + 标题划线 */
.slip.done {
  opacity: 0.62;
}

.slip.done .slip-title {
  text-decoration: line-through;
  text-decoration-thickness: 1px;
  color: var(--text-2);
}

.slip.done:hover {
  border-color: var(--border);
}

/* 便签头：创建日期 + 提醒签 */
.slip-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
  font-family: var(--mono);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.04em;
  color: var(--text-3);
  min-width: 0;
}

.slip-date {
  flex: none;
}

/* 提醒签：绝对时间 + 倒计时，合起来才是「什么时候响」 */
.alarm {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0 6px;
  height: 18px;
  border: 1px solid rgba(var(--accent-rgb), 0.35);
  border-radius: 4px;
  background: var(--accent-soft);
  color: var(--accent);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.alarm.overdue {
  border-color: var(--warn-border);
  background: var(--warn-bg);
  color: var(--warn);
}

/* 已经响过：降成中性，别再抢「即将提醒」的注意力 */
.alarm.notified {
  border-color: var(--border-soft);
  background: var(--panel-2);
  color: var(--text-3);
}

/* 标题 + 内容 */
.slip-title {
  font-size: 13.5px;
  font-weight: 500;
  line-height: 1.45;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.slip-body {
  margin-top: 6px;
  font-size: 11.5px;
  line-height: 1.7;
  color: var(--text-2);
  flex: 1;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}

/* 搜索命中：强调浅底 + 强调色，只罩住命中词本身 */
.slip-title .hit,
.slip-body .hit {
  background: var(--accent-soft);
  color: var(--accent);
  border-radius: 2px;
}

/* 便签脚：更新时间 + 操作（操作半隐，悬停/聚焦才实显） */
.slip-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 10px;
  padding-top: 7px;
  border-top: 1px dashed var(--border-soft);
  font-family: var(--mono);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  color: var(--text-3);
  min-height: 25px;
}

.foot-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  margin-left: auto;
}

.slip .foot-actions .icon-btn {
  opacity: 0.45;
  transition: opacity 0.12s ease;
}

.slip:hover .foot-actions .icon-btn,
.slip:focus-within .foot-actions .icon-btn {
  opacity: 1;
}

/* ========== 空态 ========== */
.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 7px;
  padding: 84px 20px;
  border: 1px dashed var(--border);
  border-radius: var(--r-lg);
  background: var(--panel-2);
  text-align: center;
}

.empty-face {
  font-family: var(--mono);
  font-size: 15px;
  letter-spacing: 0.1em;
  color: var(--text-3);
}

.empty-title {
  font-size: 13px;
  color: var(--text-2);
}

.empty-hint {
  font-size: 11.5px;
  color: var(--text-3);
}

.empty-action {
  margin-top: 8px;
}

/* ========== 撕线页脚 ========== */
.foot-wrap {
  overflow: hidden;
  margin-top: 18px;
}

.end-stamp {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--text-3);
}

.end-note {
  font-family: var(--mono);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  color: var(--text-3);
}

.end-note b {
  color: var(--text-2);
  font-weight: 500;
}

/* ========== 编辑器 ========== */
/* 640px 纵向三段式：头部/底部固定，中部独立滚动 */
.modal-card.memo-editor {
  width: 640px;
  max-width: calc(100vw - 32px);
  max-height: calc(100vh - 48px);
  padding: 0;
  border-radius: var(--r-lg);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.modal-header.memo-editor-head {
  flex: none;
  margin-bottom: 0;
  padding: 15px 18px 13px;
  border-bottom: 1px solid var(--border-soft);
  align-items: flex-start;
}

.editor-brand .brand-label {
  display: block;
  margin-bottom: 5px;
}

.memo-editor-head h3 {
  font-size: 16px;
  font-weight: 600;
  letter-spacing: -0.01em;
}

.memo-editor-body {
  flex: 1;
  overflow-y: auto;
  padding: 16px 18px 18px;
  scrollbar-gutter: stable;
}

.memo-editor-foot {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 18px;
  border-top: 1px solid var(--border-soft);
  background: var(--panel-2);
}

.edit-meta {
  margin-right: auto;
  font-family: var(--mono);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  color: var(--text-3);
}

/* ========== 表单语言 ========== */
.field {
  margin-bottom: 14px;
}

.field-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
  font-size: 10.5px;
  letter-spacing: 0.06em;
  color: var(--text-3);
}

.field-label .count {
  font-family: var(--mono);
  font-variant-numeric: tabular-nums;
}

.input {
  width: 100%;
  height: 34px;
  padding: 0 11px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--panel);
  color: var(--text);
  font-family: inherit;
  font-size: 12.5px;
  outline: none;
  transition: border-color 0.12s ease;
  box-sizing: border-box;
}

.input::placeholder {
  color: var(--text-3);
}

.input:focus {
  border-color: var(--text-3);
}

.textarea {
  width: 100%;
  min-height: 132px;
  padding: 10px 11px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--panel);
  color: var(--text);
  font-family: inherit;
  font-size: 12.5px;
  line-height: 1.75;
  resize: vertical;
  outline: none;
  transition: border-color 0.12s ease;
  box-sizing: border-box;
}

.textarea::placeholder {
  color: var(--text-3);
}

.textarea:focus {
  border-color: var(--text-3);
}

/* 提醒时间：输入框 + 快捷设定 */
.remind-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.remind-input {
  width: 200px;
  flex: none;
  font-family: var(--mono);
  font-size: 11.5px;
}

.quick-times {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 8px;
}

.quick-time {
  height: 22px;
  padding: 0 8px;
  border: 1px dashed var(--border);
  border-radius: 4px;
  background: transparent;
  color: var(--text-2);
  font-family: var(--mono);
  font-size: 10px;
  cursor: pointer;
  transition: border-color 0.12s ease, color 0.12s ease, background 0.12s ease;
}

.quick-time:hover {
  border-color: var(--accent);
  color: var(--accent);
  background: var(--accent-soft);
}

.hint {
  margin-top: 6px;
  font-size: 10.5px;
  line-height: 1.6;
  color: var(--text-3);
}

.check-line {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  color: var(--text-2);
  cursor: pointer;
}

.check-line input {
  accent-color: var(--accent);
}

/* 窄窗口：提醒输入框独占一行，免得两个控件互相挤 */
@media (max-width: 680px) {
  .remind-row {
    flex-wrap: wrap;
  }

  .remind-input {
    width: 100%;
  }
}
</style>
