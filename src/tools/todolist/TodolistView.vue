<script setup lang="ts">
/**
 * TodolistView — 待办清单（检核单 Checklist）
 *
 * 设计隐喻：整份清单是一张纸
 * - 行与行之间是虚线，左侧一个印刷式勾选框，勾上只加一道笔迹（不做实心强调）
 * - 行内固定四栏：勾选框 / 条目（有分类才印 mono 小标）/ 三格优先级信号条 / 到期章
 * - 分组是纸上的段落标题：逾期（Already late）/ 今天（Today）/ 之后（Later）
 * - 纸脚折一段「已完成」，默认收起：勾掉的东西不该继续占版面
 * - 顶部台账行 + 分段进度尺替代原来的三张大数字卡：一格一条，勾掉几条亮几格
 *
 * 数据边界（electron/db.ts todos 表 + extension-tools/todo-handlers.ts）：
 * id / content（单行文本）/ is_completed(0|1) / priority(0 普通 · 1 低 · 2 中 · 3 高)
 * / due_date('YYYY-MM-DD' | null) / category(可空) / created_at / updated_at
 * → todo-add 只接受 content / priority / dueDate，category 恒写 NULL，
 *   所以编辑器里不提供分类输入；分类只在行上「有值时」显示。
 * → todo-complete 只能把 is_completed 置 1，取消勾选要改走 update({ is_completed: 0 })。
 * → 后端排序是 is_completed ASC, priority DESC, created_at DESC；
 *   这里按 due_date 重新分组只是「先清快到期的」，不改库里的任何字段。
 */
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
const formDone = ref(false);
const isLoading = ref(false);
const searchQuery = ref('');
/** 「已完成」那一段默认收起，点纸脚才展开 */
const doneOpen = ref(false);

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

/* ── 日期工具：due_date 是本地 "YYYY-MM-DD"，按本地 0 点解析，不经过时区 ── */
function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** Date → 'YYYY-MM-DD'（<input type="date"> 需要的本地字符串） */
function toDateInput(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** 'YYYY-MM-DD' → 本地 0 点 Date；格式不对返回 null（坏数据不炸整页） */
function parseDueDate(value: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) ? null : d;
}

/** 把某天折算成「第几天」，按 UTC 计算避免夏令时/残留时分秒影响天数差 */
function dayIndex(d: Date): number {
  return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000);
}

/** 目标日相对今天的天数差：今天 = 0，昨天 = -1 */
function dayOffset(d: Date): number {
  return dayIndex(d) - dayIndex(new Date());
}

/** 日期压成 MM/DD；跨年补两位年份 */
function formatMonthDay(d: Date): string {
  const md = `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())}`;
  return d.getFullYear() === new Date().getFullYear()
    ? md
    : `${String(d.getFullYear()).slice(2)}/${md}`;
}

/** 创建时间戳 → MM/DD（只印月日，清单上看不出年份也没关系） */
function isoToMonthDay(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '--/--' : formatMonthDay(d);
}

/* ── 到期章：只印「什么时候到期」，不印「创建于什么时候」 ── */
type DueTone = 'late' | 'today' | 'future' | 'none';

interface DueStamp {
  text: string;
  tone: DueTone;
}

function buildDue(dueDate: string | null): DueStamp {
  if (!dueDate) return { text: '—', tone: 'none' };
  const d = parseDueDate(dueDate);
  if (!d) return { text: '—', tone: 'none' };
  const offset = dayOffset(d);
  if (offset < 0) return { text: `已过期 ${-offset} 天`, tone: 'late' };
  if (offset === 0) return { text: '今天', tone: 'today' };
  if (offset === 1) return { text: '明天', tone: 'future' };
  return { text: formatMonthDay(d), tone: 'future' };
}

/** 优先级文案：信号条只有三格，读屏和 tooltip 需要文字兜底 */
const PRIORITY_TEXT = ['普通', '低优先', '中优先', '高优先'];
/** 编辑器四段按钮上的短文案 */
const PRIORITY_SHORT = ['普通', '低', '中', '高'];

/** 两位补零：台账计数统一印两位（09 / 03） */
function p2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** 搜索命中切片：把内容里的命中词切出来单独染色（不用 v-html） */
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

/** 是否处于搜索态 */
const isSearching = computed(() => searchQuery.value.trim().length > 0);

/* ── 行视图模型：一次算好到期章、信号条、命中切片，模板里不再重复调用 ── */
interface TodoRow {
  id: string;
  content: string;
  is_completed: number;
  priority: number;
  category: string | null;
  segs: { text: string; hit: boolean }[];
  dueLabel: string;
  dueTone: DueTone;
  priorityLabel: string;
  /** 已完成行改印完成日期（updated_at 即勾掉那一刻） */
  doneLabel: string;
}

function toRow(todo: TodoItem): TodoRow {
  const due = buildDue(todo.due_date);
  const priority = Math.min(3, Math.max(0, todo.priority || 0));
  return {
    id: todo.id,
    content: todo.content,
    is_completed: todo.is_completed,
    priority,
    category: todo.category || null,
    segs: highlightSegments(todo.content || '', searchQuery.value),
    dueLabel: due.text,
    dueTone: due.tone,
    priorityLabel: PRIORITY_TEXT[priority] ?? '普通',
    doneLabel: `完成 ${isoToMonthDay(todo.updated_at)}`,
  };
}

/* ── 台账计数：一律基于全量，搜索时数字不跳动 ── */
const totalCount = computed(() => todos.value.length);
const doneCount = computed(() => todos.value.filter(t => t.is_completed).length);
const pendingCount = computed(() => totalCount.value - doneCount.value);
const donePercent = computed(() =>
  totalCount.value ? Math.round((doneCount.value / totalCount.value) * 100) : 0
);

/** 进度尺：一格一条；条数过多时压到 24 格等比显示，否则几百格看着像条纹布 */
const rulerTicks = computed(() => {
  const slots = Math.min(totalCount.value, 24);
  if (!slots) return [] as boolean[];
  const filled = Math.round((doneCount.value / totalCount.value) * slots);
  return Array.from({ length: slots }, (_, i) => i < filled);
});

/** 未完成按到期日分三段：逾期 / 今天 / 之后（没有期限的排在之后段末尾） */
interface TodoGroup {
  key: string;
  label: string;
  hint: string;
  tone: 'late' | 'plain' | 'done';
  /** 是否可折叠（只有「已完成」那一段折叠） */
  foldable: boolean;
  items: TodoRow[];
}

/** 已完成单列出来，展开状态由纸脚决定 */
const done = computed<TodoItem[]>(() =>
  todos.value
    .filter(t => t.is_completed)
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
);

const groups = computed<TodoGroup[]>(() => {
  const late: TodoItem[] = [];
  const today: TodoItem[] = [];
  const later: TodoItem[] = [];

  for (const todo of todos.value) {
    if (todo.is_completed) continue;
    const due = todo.due_date ? parseDueDate(todo.due_date) : null;
    if (!due) {
      later.push(todo);
      continue;
    }
    const offset = dayOffset(due);
    if (offset < 0) late.push(todo);
    else if (offset === 0) today.push(todo);
    else later.push(todo);
  }

  // 逾期：最该先清的排最前（过期越久越靠上）
  late.sort((a, b) => (a.due_date || '').localeCompare(b.due_date || ''));
  // 今天：按优先级降序，同档按创建时间倒序（与后端排序一致）
  today.sort((a, b) => b.priority - a.priority || b.created_at.localeCompare(a.created_at));
  // 之后：有期限的按日期升序，没期限的沉到这一段末尾
  later.sort((a, b) => {
    if (a.due_date && b.due_date) return a.due_date.localeCompare(b.due_date);
    if (a.due_date) return -1;
    if (b.due_date) return 1;
    return b.priority - a.priority || b.created_at.localeCompare(a.created_at);
  });

  const list: TodoGroup[] = [];
  if (late.length) {
    list.push({
      key: 'late',
      label: 'Already late',
      hint: '过了截止日还没勾，先清这里',
      tone: 'late',
      foldable: false,
      items: late.map(toRow),
    });
  }
  if (today.length) {
    list.push({
      key: 'today',
      label: 'Today',
      hint: '今天到期；勾掉才算完',
      tone: 'plain',
      foldable: false,
      items: today.map(toRow),
    });
  }
  if (later.length) {
    list.push({
      key: 'later',
      label: 'Later',
      hint: '按截止日升序；没期限的排在最后',
      tone: 'plain',
      foldable: false,
      items: later.map(toRow),
    });
  }
  if (done.value.length) {
    list.push({
      key: 'done',
      label: 'Done',
      hint: doneOpen.value ? '点标题收起' : '已完成，默认收起；点开可恢复或删除',
      tone: 'done',
      foldable: true,
      items: done.value.map(toRow),
    });
  }
  return list;
});

/** 搜索态：命中结果合成一张纸，不再分组（分组会把「命中几条」拆散） */
const searchRows = computed<TodoRow[]>(() => {
  const q = searchQuery.value.trim().toLowerCase();
  if (!q) return [];
  return todos.value
    .filter(t => t.content.toLowerCase().includes(q))
    // 未完成在前，其余按到期日升序（无期限沉底）
    .sort((a, b) => {
      if (a.is_completed !== b.is_completed) return a.is_completed - b.is_completed;
      if (a.due_date && b.due_date) return a.due_date.localeCompare(b.due_date);
      if (a.due_date) return -1;
      if (b.due_date) return 1;
      return 0;
    })
    .map(toRow);
});

/** 编辑中的条目（用于编辑器页脚的创建/更新时间） */
const editingTodo = computed(() =>
  editingId.value ? todos.value.find(t => t.id === editingId.value) || null : null
);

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

/** 创建 / 更新条目 */
async function saveTodo() {
  const content = formContent.value.trim();
  if (!content) return;

  try {
    if (editingId.value) {
      await window.electron.todo.update(editingId.value, {
        content,
        priority: formPriority.value,
        due_date: formDueDate.value || null,
        is_completed: formDone.value ? 1 : 0,
      });
      NotificationService.success('待办已更新', 'todolist');
    } else {
      // todo-add 只接受 content / priority / dueDate，分类写不进去，所以这里也不传
      await window.electron.todo.add(content, formPriority.value, formDueDate.value || undefined);
      NotificationService.success('待办已添加', 'todolist');
    }
    closeForm();
    await loadTodos();
  } catch (e) {
    console.error('[TodolistView] Failed to save todo:', e);
    NotificationService.error(editingId.value ? '更新待办失败' : '添加待办失败', 'todolist');
  }
}

/** 勾选 / 取消勾选：完成只能置 1，撤销要走 update */
async function toggleComplete(todo: TodoRow) {
  try {
    if (todo.is_completed) {
      await window.electron.todo.update(todo.id, { is_completed: 0 });
    } else {
      await window.electron.todo.complete(todo.id);
    }
    await loadTodos();
  } catch (e) {
    console.error('[TodolistView] Failed to toggle todo:', e);
    NotificationService.error(todo.is_completed ? '恢复待办失败' : '完成待办失败', 'todolist');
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
  formDone.value = false;
  showForm.value = true;
}

function editTodo(todo: TodoRow) {
  const target = todos.value.find(t => t.id === todo.id);
  if (!target) return;
  editingId.value = target.id;
  formContent.value = target.content;
  formPriority.value = Math.min(3, Math.max(0, target.priority || 0));
  formDueDate.value = target.due_date || '';
  formDone.value = target.is_completed === 1;
  showForm.value = true;
}

function closeForm() {
  showForm.value = false;
  editingId.value = null;
  formContent.value = '';
  formPriority.value = 0;
  formDueDate.value = '';
  formDone.value = false;
}

/** 截止日期快捷：省得手敲日子（只存日期不存时刻） */
function applyQuickDate(kind: 'today' | 'tomorrow' | 'sunday' | 'none') {
  if (kind === 'none') {
    formDueDate.value = '';
    return;
  }
  const d = new Date();
  if (kind === 'tomorrow') d.setDate(d.getDate() + 1);
  // 本周日：今天就是周日则取今天
  if (kind === 'sunday') d.setDate(d.getDate() + ((7 - d.getDay()) % 7));
  formDueDate.value = toDateInput(d);
}

onMounted(() => {
  loadTodos();
});
</script>

<template>
  <div class="todolist-view">
    <!-- 页头：字标 + 标题 + 说明 + 搜索 + 唯一实心强调（新建） -->
    <header class="todo-topbar">
      <div class="todo-brand">
        <span class="brand-label">Checklist</span>
        <h2>待办清单</h2>
        <p class="todo-sub">一张单子只有一列：过期的顶在最上面，有期限的按日子排下去，勾掉的就沉到纸脚。</p>
      </div>
      <div class="topbar-actions">
        <div class="search-box">
          <svg class="search-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m16.5 16.5 4 4"/></svg>
          <input
            v-model="searchQuery"
            type="text"
            placeholder="搜索待办内容"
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
          新建待办
        </button>
      </div>
    </header>

    <main class="todo-content">
      <!-- 搜索态：命中范围行 -->
      <div v-if="isSearching" class="scope-row">
        <span class="scope-chip">搜索结果</span>
        <span class="scope-query">“{{ searchQuery.trim() }}”</span>
        <span class="scope-range">· 只匹配条目内容</span>
        <span class="scope-count">命中 <b>{{ searchRows.length }}</b> · 共 <b>{{ totalCount }}</b></span>
      </div>

      <!-- 常态：台账行 + 分段进度尺（一格一条，勾掉几条亮几格） -->
      <div v-else class="ledger">
        <span>共 <b>{{ p2(totalCount) }}</b> 条 · 未完成 <b>{{ p2(pendingCount) }}</b> · 已完成 <b>{{ p2(doneCount) }}</b></span>
        <span v-if="rulerTicks.length" class="ruler" aria-hidden="true">
          <i v-for="(on, i) in rulerTicks" :key="i" :class="{ on }"></i>
        </span>
        <span class="ledger-rate">完成 <b>{{ totalCount ? `${donePercent}%` : '—' }}</b></span>
      </div>

      <!-- 加载态：只在首次冷启动时占位，避免清单闪一下空白 -->
      <div v-if="isLoading && !todos.length" class="state-block">
        <div class="loading-spinner"></div>
        <p>加载中...</p>
      </div>

      <!-- 搜索命中：一张纸平铺，不再分组 -->
      <div v-else-if="isSearching && searchRows.length" class="sheet">
        <article v-for="row in searchRows" :key="row.id" class="row" :class="{ done: row.is_completed }">
          <button
            class="tick"
            :class="{ on: row.is_completed }"
            :title="row.is_completed ? '取消完成' : '标记完成'"
            :aria-label="row.is_completed ? '取消完成' : '标记完成'"
            @click="toggleComplete(row)"
          >
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 12.5 9.5 18 20 6.5"/></svg>
          </button>
          <div class="row-main">
            <h3 class="row-title" :title="row.content"><span v-for="(seg, i) in row.segs" :key="i" :class="{ hit: seg.hit }">{{ seg.text }}</span></h3>
            <span v-if="row.category" class="cat-tag">{{ row.category }}</span>
          </div>
          <span class="signals" :class="`p${row.priority}`" :title="row.priorityLabel" :aria-label="row.priorityLabel"><i></i><i></i><i></i></span>
          <span v-if="row.is_completed" class="done-stamp">{{ row.doneLabel }}</span>
          <span v-else class="due" :class="row.dueTone">{{ row.dueLabel }}</span>
          <div class="row-actions">
            <button class="icon-btn" title="编辑待办" @click.stop="editTodo(row)">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4z"/></svg>
            </button>
            <button class="icon-btn danger" title="删除待办" @click.stop="deleteTodo(row.id)">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M9 6V4h6v2"/><path d="M6 6l1 14h10l1-14"/></svg>
            </button>
          </div>
        </article>
      </div>

      <!-- 常态：三段分组 + 纸脚折页（搜索无命中时不渲染，交给空态） -->
      <template v-else-if="!isLoading && !isSearching">
        <div v-for="group in groups" :key="group.key" class="group-wrap">
          <!-- 已完成段：分组头本身是按钮，点一下展开/收起 -->
          <button
            v-if="group.foldable"
            class="group group-toggle"
            :aria-expanded="doneOpen"
            @click="doneOpen = !doneOpen"
          >
            <svg class="chev" :class="{ open: doneOpen }" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 5 16 12 9 19"/></svg>
            <span class="group-label">{{ group.label }} <b>{{ p2(group.items.length) }}</b></span>
            <span class="group-rule"></span>
            <span class="group-hint">{{ group.hint }}</span>
          </button>

          <div v-else class="group" :class="{ late: group.tone === 'late' }">
            <span class="group-label">{{ group.label }} <b>{{ p2(group.items.length) }}</b></span>
            <span class="group-rule"></span>
            <span class="group-hint">{{ group.hint }}</span>
          </div>

          <!-- 折叠的已完成不渲染纸，省下版面 -->
          <div v-if="!group.foldable || doneOpen" class="sheet">
            <article
              v-for="row in group.items"
              :key="row.id"
              class="row"
              :class="{ done: row.is_completed }"
            >
              <button
                class="tick"
                :class="{ on: row.is_completed }"
                :title="row.is_completed ? '取消完成' : '标记完成'"
                :aria-label="row.is_completed ? '取消完成' : '标记完成'"
                @click="toggleComplete(row)"
              >
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 12.5 9.5 18 20 6.5"/></svg>
              </button>

              <div class="row-main">
                <h3 class="row-title" :title="row.content"><span v-for="(seg, i) in row.segs" :key="i" :class="{ hit: seg.hit }">{{ seg.text }}</span></h3>
                <span v-if="row.category" class="cat-tag">{{ row.category }}</span>
              </div>

              <span class="signals" :class="`p${row.priority}`" :title="row.priorityLabel" :aria-label="row.priorityLabel"><i></i><i></i><i></i></span>

              <span v-if="row.is_completed" class="done-stamp">{{ row.doneLabel }}</span>
              <span v-else class="due" :class="row.dueTone">{{ row.dueLabel }}</span>

              <div class="row-actions">
                <button class="icon-btn" title="编辑待办" @click.stop="editTodo(row)">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4z"/></svg>
                </button>
                <button class="icon-btn danger" title="删除待办" @click.stop="deleteTodo(row.id)">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M9 6V4h6v2"/><path d="M6 6l1 14h10l1-14"/></svg>
                </button>
              </div>
            </article>
          </div>
        </div>
      </template>

      <!-- 空态：单子空着 / 搜索无命中，用词区分「还没写」和「没搜到」 -->
      <div v-if="!isLoading && (isSearching ? !searchRows.length : !groups.length)" class="empty-state">
        <span class="empty-face">[ &nbsp;]</span>
        <span class="empty-title">{{ isSearching ? '没有匹配的条目' : '单子上还没有条目' }}</span>
        <span class="empty-hint">
          {{ isSearching ? '换个词试试，或清空搜索看整张单子' : '点右上角「新建待办」写下第一件事；填了截止日会自己落到「今天 / 之后」，过期就进「逾期」' }}
        </span>
        <button v-if="isSearching" class="chip empty-action" @click="searchQuery = ''">清空搜索</button>
      </div>

      <!-- 撕线页脚：单子到此为止 -->
      <div v-if="!isLoading && (isSearching ? searchRows.length : groups.length)" class="foot-wrap">
        <div class="perf-divider">
          <span class="end-stamp">{{ isSearching ? 'End of result' : 'End of list' }}</span>
          <span class="end-note">
            <template v-if="isSearching">命中 <b>{{ searchRows.length }}</b> · 共 <b>{{ totalCount }}</b> 条</template>
            <template v-else>共 <b>{{ totalCount }}</b> 条 · 未完成 <b>{{ pendingCount }}</b> · 已完成 <b>{{ doneCount }}</b></template>
          </span>
        </div>
      </div>
    </main>

    <!-- 编辑器：内容 / 优先级（四段）/ 截止日期（带快捷）/ 完成态 -->
    <Teleport to="body">
      <div v-if="showForm" class="modal-overlay" @click.self="closeForm">
        <div class="modal-card todo-editor" ref="showFormModalRef" v-bind="showFormModalAttrs">
          <div class="modal-header todo-editor-head">
            <div class="editor-brand">
              <span class="brand-label">Checklist · {{ editingId ? 'Edit' : 'New' }}</span>
              <h3>{{ editingId ? '编辑条目' : '新建条目' }}</h3>
            </div>
            <button class="modal-close" @click="closeForm">✕</button>
          </div>

          <div class="todo-editor-body">
            <div class="field">
              <div class="field-label">
                <span>内容</span>
                <span class="count">{{ formContent.length }} 字</span>
              </div>
              <textarea
                v-model="formContent"
                class="textarea todo-textarea"
                rows="2"
                placeholder="一句话说清这件事：找谁、做什么、别忘什么"
              ></textarea>
              <p class="hint">清单里一行一条，写得长了会被截断成一行，鼠标悬停看全文。</p>
            </div>

            <div class="field">
              <div class="field-label">优先级</div>
              <div class="seg" role="group" aria-label="优先级">
                <button
                  v-for="level in [0, 1, 2, 3]"
                  :key="level"
                  class="seg-btn"
                  :class="{ active: formPriority === level }"
                  @click="formPriority = level"
                >{{ PRIORITY_SHORT[level] }}</button>
              </div>
              <p class="hint">行尾那三格信号条就是它：低一格、中两格、高三格，普通留空。</p>
            </div>

            <div class="field">
              <div class="field-label">截止日期（可选）</div>
              <div class="date-row">
                <input v-model="formDueDate" type="date" class="input date-input" />
                <button v-if="formDueDate" class="chip" @click="formDueDate = ''">清除日期</button>
              </div>
              <div class="quick-times">
                <button class="quick-time" @click="applyQuickDate('today')">今天</button>
                <button class="quick-time" @click="applyQuickDate('tomorrow')">明天</button>
                <button class="quick-time" @click="applyQuickDate('sunday')">本周日</button>
                <button class="quick-time" @click="applyQuickDate('none')">无期限</button>
              </div>
              <p class="hint">只存日期不存时刻；留空就归到「之后」段的末尾。</p>
            </div>

            <!-- 新建时还没有「完成」这回事，勾选只在编辑既有条目时出现 -->
            <label v-if="editingId" class="check-line">
              <input type="checkbox" v-model="formDone" />
              已完成（勾掉后沉到纸脚的「已完成」里，取消勾选会回到原分组）
            </label>
          </div>

          <div class="todo-editor-foot">
            <span v-if="editingTodo" class="edit-meta">
              建于 {{ isoToMonthDay(editingTodo.created_at) }} · 更新 {{ isoToMonthDay(editingTodo.updated_at) }}
            </span>
            <button class="btn-cancel" @click="closeForm">取消</button>
            <button class="btn-save" :disabled="!formContent.trim()" @click="saveTodo">
              {{ editingId ? '保存待办' : '创建待办' }}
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
.todolist-view {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding-top: 38px; /* TitleBar 38px 浮层让位（阶段2 定律） */
}

/* ========== 页头 ========== */
/* 页头范式（阶段3 定型）：padding 20px 0 14px，左右 28px 由 App main-content 提供 */
.todo-topbar {
  flex-shrink: 0;
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 20px;
  padding: 20px 0 14px;
  /* 右侧让出滚动条（8px）+ 清单右留白（12px），页头按钮与纸右边缘对齐 */
  margin-right: 20px;
  border-bottom: 1px solid var(--border);
}

.todo-brand {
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

.todo-brand h2 {
  font-size: 19px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text);
}

.todo-sub {
  margin-top: 5px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-3);
  max-width: 520px;
}

.topbar-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
}

/* 窄窗口：页头改为上下两段，搜索框吃掉剩余宽度 */
@media (max-width: 900px) {
  .todo-topbar {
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
.todo-content {
  flex: 1;
  overflow-y: auto;
  /* scrollbar-gutter: stable 让滚动条位置恒定，右留白 12px 不随滚动条出现而跳动 */
  scrollbar-gutter: stable;
  padding: 0 12px 100px 0;
}

/* ========== 台账行 ========== */
.ledger {
  display: flex;
  align-items: center;
  gap: 16px;
  height: 44px;
  font-family: var(--mono);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.04em;
  color: var(--text-3);
  white-space: nowrap;
}

.ledger b {
  color: var(--text-2);
  font-weight: 500;
}

/* 分段进度尺：一格一条，勾掉几条亮几格；不是装饰，是能数的 */
.ruler {
  display: flex;
  align-items: flex-end;
  gap: 3px;
  height: 13px;
  flex: 1;
  max-width: 320px;
}

.ruler i {
  width: 5px;
  height: 13px;
  border-radius: 1px;
  background: var(--border-soft);
}

.ruler i.on {
  background: var(--text-3);
}

.ledger-rate {
  margin-left: auto;
}

/* ========== 搜索范围行 ========== */
.scope-row {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 44px;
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

/* ========== 分组头（纸上的段落标题） ========== */
.group-wrap {
  margin-bottom: 22px;
}

.group {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 4px 0 10px;
  width: 100%;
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

/* 逾期那一段：字标转成危险色，整段一眼能认出「这里最急」 */
.group.late .group-label {
  color: var(--danger);
}

.group.late .group-label b {
  color: var(--danger);
  border-color: var(--error-border);
}

.group.late .group-rule {
  background: var(--error-border);
}

/* 已完成折页：分组头本身是按钮 */
.group-toggle {
  padding: 0;
  border: 0;
  background: transparent;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
}

.group-toggle:hover .group-label {
  color: var(--text-2);
}

.chev {
  flex: none;
  color: var(--text-3);
  transition: transform 0.15s ease;
}

.chev.open {
  transform: rotate(90deg);
}

/* ========== 纸（单张容器，行间虚线） ========== */
.sheet {
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  background: var(--panel);
  box-shadow: var(--shadow-1);
  overflow: hidden;
}

/* ========== 条目行 ========== */
.row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 12px 9px 13px;
  min-height: 44px;
  border-top: 1px dashed var(--border-soft);
  transition: background 0.12s ease;
}

.row:first-child {
  border-top: 0;
}

.row:hover {
  background: var(--hover);
}

/* 勾选框：印刷检核单的方框，勾上只加一道笔迹，不做实心强调 */
.tick {
  display: grid;
  place-items: center;
  flex: none;
  width: 17px;
  height: 17px;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--panel);
  color: transparent;
  cursor: pointer;
  transition: border-color 0.12s ease, color 0.12s ease;
}

.tick:hover {
  border-color: var(--text-3);
  color: var(--text-3);
}

.tick.on {
  border-color: var(--text-3);
  color: var(--text-2);
}

.row-main {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
  min-width: 0;
}

.row-title {
  font-size: 13px;
  font-weight: 500;
  line-height: 1.5;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}

/* 搜索命中：强调浅底 + 强调色，只罩住命中词本身 */
.row-title .hit {
  background: var(--accent-soft);
  color: var(--accent);
  border-radius: 2px;
}

/* 分类小标：库里大多数行是 NULL，有值才印出来（编辑器不提供入口） */
.cat-tag {
  flex: none;
  height: 17px;
  padding: 0 5px;
  border: 1px solid var(--border-soft);
  border-radius: 4px;
  background: var(--panel-2);
  font-family: var(--mono);
  font-size: 10px;
  line-height: 15px;
  letter-spacing: 0.04em;
  color: var(--text-3);
  white-space: nowrap;
}

/* 优先级信号格：三格，从低到高；只用语义色小方块，不做实心大色块 */
.signals {
  display: inline-flex;
  align-items: flex-end;
  gap: 2px;
  height: 11px;
  flex: none;
}

.signals i {
  width: 3px;
  border-radius: 1px;
  background: var(--border-soft);
}

.signals i:nth-child(1) {
  height: 4px;
}

.signals i:nth-child(2) {
  height: 7px;
}

.signals i:nth-child(3) {
  height: 10px;
}

.signals.p1 i:nth-child(1) {
  background: var(--text-3);
}

.signals.p2 i:nth-child(1),
.signals.p2 i:nth-child(2) {
  background: var(--warn);
}

.signals.p3 i {
  background: var(--danger);
}

/* 到期章：只印「什么时候到期」 */
.due {
  display: inline-flex;
  align-items: center;
  flex: none;
  height: 18px;
  padding: 0 6px;
  border: 1px solid var(--border-soft);
  border-radius: 4px;
  background: var(--panel-2);
  color: var(--text-2);
  font-family: var(--mono);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.04em;
  white-space: nowrap;
}

.due.today {
  border-color: rgba(var(--accent-rgb), 0.35);
  background: var(--accent-soft);
  color: var(--accent);
}

.due.late {
  border-color: var(--error-border);
  background: var(--danger-soft);
  color: var(--danger);
}

/* 没有截止日：留一格虚线空栏，像纸上没填的那一栏 */
.due.none {
  border-style: dashed;
  background: transparent;
  color: var(--text-3);
}

/* 已完成行：不印到期章，改印完成日期 */
.done-stamp {
  flex: none;
  font-family: var(--mono);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.04em;
  color: var(--text-3);
  white-space: nowrap;
}

/* 行尾操作：默认半隐，悬停/聚焦才实显（行本身是内容，不是工具栏） */
.row-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  flex: none;
  opacity: 0.4;
  transition: opacity 0.12s ease;
}

.row:hover .row-actions,
.row:focus-within .row-actions {
  opacity: 1;
}

/* 已完成行：整行降权，标题划线 */
.row.done {
  opacity: 0.62;
}

.row.done .row-title {
  text-decoration: line-through;
  text-decoration-thickness: 1px;
  color: var(--text-2);
}

.row.done:hover {
  opacity: 0.8;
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
.modal-card.todo-editor {
  width: 640px;
  max-width: calc(100vw - 32px);
  max-height: calc(100vh - 48px);
  padding: 0;
  border-radius: var(--r-lg);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.modal-header.todo-editor-head {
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

.todo-editor-head h3 {
  font-size: 16px;
  font-weight: 600;
  letter-spacing: -0.01em;
}

.todo-editor-body {
  flex: 1;
  overflow-y: auto;
  padding: 16px 18px 18px;
  scrollbar-gutter: stable;
}

.todo-editor-foot {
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
  min-height: 68px;
  padding: 9px 11px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--panel);
  color: var(--text);
  font-family: inherit;
  font-size: 12.5px;
  line-height: 1.7;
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

/* 优先级：四段按钮，一段一档，避免下拉框藏住当前值 */
.seg {
  display: inline-flex;
  height: 32px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  overflow: hidden;
}

.seg-btn {
  padding: 0 15px;
  border: 0;
  border-left: 1px solid var(--border-soft);
  background: var(--panel);
  color: var(--text-2);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
  transition: background 0.12s ease, color 0.12s ease;
}

.seg-btn:first-child {
  border-left: 0;
}

.seg-btn:hover {
  background: var(--hover);
  color: var(--text);
}

.seg-btn.active {
  background: var(--accent-soft);
  color: var(--accent);
  font-weight: 500;
}

/* 截止日期：日期框 + 一排快捷设定 */
.date-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.date-input {
  width: 190px;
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
  align-items: flex-start;
  gap: 7px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-2);
  cursor: pointer;
}

.check-line input {
  margin-top: 3px;
  accent-color: var(--accent);
}

/* 窄窗口：页头已折行，行内丢掉分类小标与分组提示，保证条目不被挤扁 */
@media (max-width: 680px) {
  .cat-tag {
    display: none;
  }

  .group-hint {
    display: none;
  }

  .date-row {
    flex-wrap: wrap;
  }

  .date-input {
    width: 100%;
  }
}
</style>
