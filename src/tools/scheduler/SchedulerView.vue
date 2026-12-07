<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed } from 'vue';
import { NotificationService } from '../../services/NotificationService';
import { useModalA11y } from '../../composables/useModalA11y';

interface TaskItem {
  id: string;
  title: string;
  instruction: string;
  model: string | null;
  provider_id: string | null;
  frequency: string;
  cron_expr: string | null;
  next_run_at: string;
  last_run_at: string | null;
  is_enabled: number;
  created_at: string;
  updated_at: string;
}

interface LogItem {
  id: string;
  task_id: string;
  task_title: string;
  status: string;
  model: string | null;
  result: string | null;
  error: string | null;
  started_at: string | null;
  completed_at: string | null;
  duration_ms: number | null;
  created_at: string;
}

interface ModelInfo {
  provider_id: string | null;
  provider_name: string | null;
  models: string[];
}

const activeTab = ref<'tasks' | 'logs'>('tasks');
const tasks = ref<TaskItem[]>([]);
const logs = ref<LogItem[]>([]);
const isLoading = ref(false);

// 任务表单
const showForm = ref(false);
/** U-1: 模态框 a11y 增强（焦点陷阱/Esc/焦点转移） */
const showFormModalRef = ref<HTMLElement | null>(null);
const { modalAttrs: showFormModalAttrs } = useModalA11y(showForm, showFormModalRef, closeForm);
const editingId = ref<string | null>(null);
const formTitle = ref('');
const formInstruction = ref('');
const formModel = ref('');
const formFrequency = ref('daily');
const formNextRunAt = ref('');
const modelInfo = ref<ModelInfo>({ provider_id: null, provider_name: null, models: [] });

// 日志筛选
const logStatusFilter = ref('');
const logKeyword = ref('');

// 日志详情
const showLogDetail = ref(false);
/** U-1: 日志详情弹窗 a11y 增强 */
const showLogDetailModalRef = ref<HTMLElement | null>(null);
const { modalAttrs: showLogDetailModalAttrs } = useModalA11y(showLogDetail, showLogDetailModalRef, closeLogDetail);
const logDetail = ref<LogItem | null>(null);

/** 当前时刻：每 30 秒走一次，驱动时刻盘的「现在线」与倒计时 */
const now = ref(new Date());
let clockTimer: ReturnType<typeof setInterval> | null = null;

const frequencyLabels: Record<string, string> = {
  once: '仅一次',
  hourly: '每小时',
  daily: '每天',
  weekly: '每周',
  monthly: '每月',
};

/** 状态展示：mark 为台账上的状态符号，cls 复用语义色 */
const statusLabels: Record<string, { label: string; mark: string; cls: string }> = {
  pending: { label: '待执行', mark: '·', cls: 'idle' },
  running: { label: '执行中', mark: '→', cls: 'run' },
  success: { label: '成功', mark: '✓', cls: 'ok' },
  failed: { label: '失败', mark: '✕', cls: 'fail' },
  timeout: { label: '超时', mark: '!', cls: 'fail' },
};

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const MS_PER_DAY = 86_400_000;

/** 两位补零（编号 / 时刻共用） */
function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** 是否同一天（本地时区，按日历日判断） */
function isSameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear()
    && a.getMonth() === b.getMonth()
    && a.getDate() === b.getDate();
}

/** 当天 00:00 的时间戳，用于算「还有几天」 */
function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** 分钟数（0–1439），时刻盘刻度的坐标基准 */
function minutesOf(d: Date): number {
  return d.getHours() * 60 + d.getMinutes();
}

/** 分钟数 → 24h 轨上的百分比 */
function percentOf(minutes: number): number {
  return (minutes / 1440) * 100;
}

/** 分钟数 → HH:MM */
function formatMinute(minutes: number): string {
  return `${pad2(Math.floor(minutes / 60))}:${pad2(minutes % 60)}`;
}

/** HH:MM（页头 / 打印块用） */
function formatClock(d: Date | string | null): string {
  if (!d) return '—';
  const date = typeof d === 'string' ? new Date(d) : d;
  if (isNaN(date.getTime())) return '—';
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/** MM/DD HH:MM（运行记录台账） */
function formatLogTime(dateStr: string | null): string {
  if (!dateStr) return '—';
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return '—';
  return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** YYYY/MM/DD HH:MM:SS（记录单） */
function formatFullTime(dateStr: string | null): string {
  if (!dateStr) return '—';
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return '—';
  return `${d.getFullYear()}/${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} `
    + `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

/** 上次开行：今天只写「今天 HH:MM」，其余写 MM/DD HH:MM */
function formatLastRun(dateStr: string | null): string {
  if (!dateStr) return '—';
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return '—';
  if (isSameDay(d, now.value)) return `今天 ${formatClock(d)}`;
  return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${formatClock(d)}`;
}

/** 下次开行那一列的日期副标：今日 · 周五 / 12/05 周六 */
function nextRunDateLabel(dateStr: string): string {
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return '—';
  const wd = WEEKDAYS[d.getDay()];
  if (isSameDay(d, now.value)) return `今日 · ${wd}`;
  return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${wd}`;
}

/** 倒计时文案：分钟 / 小时 / 明天 / N 天后 */
function countdownText(date: Date): string {
  const diff = date.getTime() - now.value.getTime();
  if (diff <= 0) return '已到点';
  const mins = Math.floor(diff / 60_000);
  if (mins < 60) return `${Math.max(1, mins)} 分钟后`;
  const hours = Math.floor(mins / 60);
  const rest = mins % 60;
  if (isSameDay(date, now.value)) {
    return rest ? `${hours} 小时 ${rest} 分` : `${hours} 小时后`;
  }
  const dayDiff = Math.round((startOfDay(date) - startOfDay(now.value)) / MS_PER_DAY);
  if (dayDiff <= 1) return '明天';
  return `${dayDiff} 天后`;
}

function formatDuration(ms: number | null): string {
  if (!ms) return '—';
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

/** 时间戳（解析失败排到最后，避免脏数据把顺序打乱） */
function timeValue(dateStr: string | null): number {
  if (!dateStr) return Number.MAX_SAFE_INTEGER;
  const t = new Date(dateStr).getTime();
  return isNaN(t) ? Number.MAX_SAFE_INTEGER : t;
}

/** 在运行 / 停开分组：各自按下次开行升序（停开班次排在表尾） */
const runningTasks = computed(() =>
  tasks.value.filter(t => !!t.is_enabled).slice().sort((a, b) => timeValue(a.next_run_at) - timeValue(b.next_run_at)),
);
const stoppedTasks = computed(() =>
  tasks.value.filter(t => !t.is_enabled).slice().sort((a, b) => timeValue(a.next_run_at) - timeValue(b.next_run_at)),
);
const sortedTasks = computed(() => [...runningTasks.value, ...stoppedTasks.value]);

/** 今日时刻盘刻度：启用班次的下次开行落在今天才打点；hourly 从下次起每小时补到 23:59 */
const boardMarks = computed<number[]>(() => {
  const marks: number[] = [];
  for (const t of runningTasks.value) {
    const d = new Date(t.next_run_at);
    if (isNaN(d.getTime()) || !isSameDay(d, now.value)) continue;
    const start = minutesOf(d);
    if (t.frequency === 'hourly') {
      for (let m = start; m <= 23 * 60 + 59; m += 60) marks.push(m);
    } else {
      marks.push(start);
    }
  }
  return marks.sort((a, b) => a - b);
});

const nowMinutes = computed(() => minutesOf(now.value));
const nowPercent = computed(() => percentOf(nowMinutes.value));

/** 最近的下一次开行刻度：加高并标时刻 */
const leadMark = computed<number | null>(() => {
  const mark = boardMarks.value.find(m => m >= nowMinutes.value);
  return typeof mark === 'number' ? mark : null;
});

const todayTickCount = computed(() => boardMarks.value.length);

/** 下次开行不在今天的在运行班次（时刻盘画不到，页脚要交代） */
const notTodayCount = computed(() => {
  return runningTasks.value.filter((t) => {
    const d = new Date(t.next_run_at);
    return !isNaN(d.getTime()) && !isSameDay(d, now.value);
  }).length;
});

/** NEXT UP：接下来要开的三班 */
const nextUpList = computed(() => {
  return runningTasks.value.slice(0, 3).map(t => {
    const d = new Date(t.next_run_at);
    return {
      id: t.id,
      title: t.title,
      time: isNaN(d.getTime()) ? '—' : formatClock(d),
      countdown: isNaN(d.getTime()) ? '—' : countdownText(d),
    };
  });
});

/** 页头：下一班与倒计时 */
const nextTask = computed(() => runningTasks.value[0] || null);
const nextTaskCountdown = computed(() => {
  if (!nextTask.value) return '';
  const d = new Date(nextTask.value.next_run_at);
  return isNaN(d.getTime()) ? '' : countdownText(d);
});

const filteredLogs = computed(() => {
  let list = logs.value;
  if (logStatusFilter.value) {
    list = list.filter(l => l.status === logStatusFilter.value);
  }
  if (logKeyword.value.trim()) {
    const q = logKeyword.value.toLowerCase();
    list = list.filter(l => l.task_title.toLowerCase().includes(q));
  }
  return list;
});

/** 状态筛选上的条数：始终按已载入记录统计，不受当前筛选影响 */
const statusFilters = computed(() => {
  const countOf = (status: string) => logs.value.filter(l => l.status === status).length;
  return [
    { key: '', label: '全部', count: logs.value.length },
    { key: 'success', label: '成功', count: countOf('success') },
    { key: 'failed', label: '失败', count: countOf('failed') },
    { key: 'timeout', label: '超时', count: countOf('timeout') },
    { key: 'running', label: '执行中', count: countOf('running') },
    { key: 'pending', label: '待执行', count: countOf('pending') },
  ];
});

/** 台账第二行摘要：优先错误，其次结果；没有内容时按状态给一句人话 */
function logSummary(log: LogItem): string {
  const collapse = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, 140);
  if (log.error) return collapse(log.error);
  if (log.result) return collapse(log.result);
  if (log.status === 'running') return '正在执行…';
  if (log.status === 'pending') return '排队中，等待到点开行';
  return '没有留下返回内容';
}

function getDefaultNextRunAt(): string {
  const d = new Date();
  d.setHours(d.getHours() + 1, 0, 0, 0);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

async function loadTasks() {
  isLoading.value = true;
  try {
    const rows = await window.electron.scheduler.listTasks();
    tasks.value = rows || [];
  } catch (e) {
    console.error('[SchedulerView] Failed to load tasks:', e);
    NotificationService.error('加载任务列表失败', 'scheduler');
  } finally {
    isLoading.value = false;
  }
}

/**
 * 拉全部记录（不带服务端筛选）：状态条数要按完整集合统计，
 * 筛选（状态 + 关键词）统一在 filteredLogs 里做，避免条数随筛选变化而失真。
 */
async function loadLogs() {
  try {
    const rows = await window.electron.scheduler.listLogs();
    logs.value = rows || [];
  } catch (e) {
    console.error('[SchedulerView] Failed to load logs:', e);
    NotificationService.error('加载日志失败', 'scheduler');
  }
}

async function loadModels() {
  try {
    modelInfo.value = await window.electron.scheduler.getModels();
  } catch (e) {
    console.error('[SchedulerView] Failed to load models:', e);
  }
}

async function saveTask() {
  if (!formTitle.value.trim() || !formInstruction.value.trim()) return;
  try {
    if (editingId.value) {
      await window.electron.scheduler.updateTask(editingId.value, {
        title: formTitle.value.trim(),
        instruction: formInstruction.value.trim(),
        model: formModel.value || null,
        provider_id: modelInfo.value.provider_id,
        frequency: formFrequency.value,
        next_run_at: new Date(formNextRunAt.value).toISOString(),
      });
      NotificationService.success('任务已更新', 'scheduler');
    } else {
      await window.electron.scheduler.createTask({
        title: formTitle.value.trim(),
        instruction: formInstruction.value.trim(),
        model: formModel.value || undefined,
        provider_id: modelInfo.value.provider_id || undefined,
        frequency: formFrequency.value,
        next_run_at: new Date(formNextRunAt.value).toISOString(),
      });
      NotificationService.success('任务已创建', 'scheduler');
    }
    closeForm();
    await loadTasks();
  } catch (e) {
    console.error('[SchedulerView] Failed to save task:', e);
    NotificationService.error(editingId.value ? '更新任务失败' : '创建任务失败', 'scheduler');
  }
}

async function deleteTask(id: string) {
  try {
    await window.electron.scheduler.deleteTask(id);
    await loadTasks();
    NotificationService.success('任务已删除', 'scheduler');
  } catch (e) {
    console.error('[SchedulerView] Failed to delete task:', e);
    NotificationService.error('删除任务失败', 'scheduler');
  }
}

async function toggleTaskEnabled(task: TaskItem) {
  try {
    await window.electron.scheduler.toggleTask(task.id, !task.is_enabled);
    await loadTasks();
  } catch (e) {
    console.error('[SchedulerView] Failed to toggle task:', e);
    NotificationService.error('切换任务状态失败', 'scheduler');
  }
}

function openForm() {
  editingId.value = null;
  formTitle.value = '';
  formInstruction.value = '';
  formModel.value = '';
  formFrequency.value = 'daily';
  formNextRunAt.value = getDefaultNextRunAt();
  showForm.value = true;
  loadModels();
}

function editTask(task: TaskItem) {
  editingId.value = task.id;
  formTitle.value = task.title;
  formInstruction.value = task.instruction;
  formModel.value = task.model || '';
  formFrequency.value = task.frequency;
  try {
    const d = new Date(task.next_run_at);
    formNextRunAt.value = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  } catch {
    formNextRunAt.value = getDefaultNextRunAt();
  }
  showForm.value = true;
  loadModels();
}

function closeForm() {
  showForm.value = false;
  editingId.value = null;
}

async function viewLogDetail(log: LogItem) {
  try {
    const detail = await window.electron.scheduler.getLog(log.id);
    logDetail.value = detail;
    showLogDetail.value = true;
  } catch (e) {
    console.error('[SchedulerView] Failed to load log detail:', e);
    logDetail.value = log;
    showLogDetail.value = true;
  }
}

function closeLogDetail() {
  showLogDetail.value = false;
  logDetail.value = null;
}

function switchTab(tab: 'tasks' | 'logs') {
  activeTab.value = tab;
  if (tab === 'logs') {
    loadLogs();
  }
}

onMounted(() => {
  loadTasks();
  // 时刻盘的现在线与倒计时：30 秒刷新一次即可，不必逐秒重排
  clockTimer = setInterval(() => {
    now.value = new Date();
  }, 30_000);
  window.electron.scheduler.onTaskExecuted((data) => {
    NotificationService.info(data.message, 'scheduler');
    if (activeTab.value === 'tasks') loadTasks();
    if (activeTab.value === 'logs') loadLogs();
  });
});

onUnmounted(() => {
  if (clockTimer) {
    clearInterval(clockTimer);
    clockTimer = null;
  }
  window.electron.scheduler.removeTaskExecutedListener();
});
</script>

<template>
  <div class="tt-view">
    <!-- ═══════ 页头：在运行班数 + 下一班倒计时 + 排一班 ═══════ -->
    <header class="tt-header">
      <div class="tt-head-main">
        <span class="brand-label">Agent Timetable</span>
        <div class="tt-title-row">
          <h2>定时任务</h2>
          <span class="tt-state-pill" :class="{ empty: runningTasks.length === 0 }">
            <i></i>{{ runningTasks.length }} 班在运行
          </span>
          <span v-if="nextTask" class="tt-head-meta">
            下一班 <b>{{ formatClock(nextTask.next_run_at) }}</b> · 还有 <b>{{ nextTaskCountdown }}</b>
          </span>
          <span v-else class="tt-head-meta">还没有排班</span>
        </div>
        <p class="page-sub">把要做的事排进时刻表：到点 Agent 自己开工，写完结果再留一条记录，不用你在旁边盯着。</p>
      </div>
      <div class="tt-head-actions">
        <button v-if="activeTab === 'tasks'" class="btn-primary" @click="openForm">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>
          排一班
        </button>
      </div>
    </header>

    <!-- ═══════ 页签（下划线式） ═══════ -->
    <nav class="tt-tabs" aria-label="定时任务视图">
      <button class="tt-tab" :class="{ active: activeTab === 'tasks' }" @click="switchTab('tasks')">时刻表</button>
      <button class="tt-tab" :class="{ active: activeTab === 'logs' }" @click="switchTab('logs')">运行记录</button>
    </nav>

    <div class="tt-body">
      <!-- ══════════ 时刻表 ══════════ -->
      <section v-if="activeTab === 'tasks'" class="tt-panel">
        <div v-if="isLoading" class="state-block">
          <div class="loading-spinner"></div>
          <p>加载中...</p>
        </div>

        <!-- 空态：一班都没有 -->
        <div v-else-if="sortedTasks.length === 0" class="tt-empty-box">
          <span class="tt-plate">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 1.8"/></svg>
          </span>
          <h3>时刻表还是空的</h3>
          <p>定时任务就是一张时刻表：写清做什么、多久开一班，剩下的交给 Agent。到点它自己开工，做完把结果留在运行记录里。</p>
          <button class="btn-primary" @click="openForm">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>
            排第一班
          </button>
        </div>

        <template v-else>
          <!-- 今日时刻盘：24h 刻度 + 下次开行刻度 + 现在线 + NEXT UP -->
          <article class="tt-board">
            <div class="tt-board-head">
              <span class="tt-rec-dot"></span>
              <span class="tt-board-title">今日时刻盘</span>
              <span class="tt-board-id">TODAY · 24H</span>
              <span class="tt-board-state">现在 <b>{{ formatClock(now) }}</b> · 在运行 <b>{{ runningTasks.length }}</b> 班</span>
            </div>
            <div class="tt-board-body">
              <div class="tt-scale">
                <div class="tt-scale-track">
                  <span
                    v-for="(mark, mi) in boardMarks"
                    :key="mi"
                    class="tt-tick"
                    :class="{ past: mark < nowMinutes, lead: mark === leadMark }"
                    :style="{ left: percentOf(mark) + '%' }"
                  ></span>
                  <span
                    v-if="leadMark !== null"
                    class="tt-tick-label"
                    :style="{ left: percentOf(leadMark) + '%' }"
                  >{{ formatMinute(leadMark) }}</span>
                  <span class="tt-now" :style="{ left: nowPercent + '%' }"></span>
                </div>
                <div class="tt-scale-axis"><span>00</span><span>06</span><span>12</span><span>18</span><span>24</span></div>
              </div>
              <div class="tt-next">
                <span class="tt-next-label">Next up</span>
                <div
                  v-for="(item, ni) in nextUpList"
                  :key="item.id"
                  class="tt-next-item"
                  :class="{ primary: ni === 0 }"
                >
                  <span class="tt-next-time">{{ item.time }}</span>
                  <span class="tt-next-name" :title="item.title">{{ item.title }}</span>
                  <span class="tt-next-in">{{ item.countdown }}</span>
                </div>
                <div v-if="nextUpList.length === 0" class="tt-empty-hint">当前没有启用的班次</div>
              </div>
            </div>
            <div class="perf-divider tt-board-foot">
              <span>今日刻度 <b>{{ todayTickCount }}</b> 个 · 不在今日 <b>{{ notTodayCount }}</b> 班</span>
              <span>每格 <b>2</b> 小时 · 刻度 = 下一次开行</span>
            </div>
          </article>

          <!-- 班次表标题行 -->
          <div class="tt-panel-bar">
            <div>
              <span class="tt-panel-label">Timetable</span>
              <h3 class="tt-panel-title">班次表 <span class="tt-count">{{ pad2(sortedTasks.length) }}</span></h3>
              <p class="tt-panel-hint">启用的班次按下次开行排序；停开的留在表尾，只是不会到点开工。</p>
            </div>
            <span class="tt-bar-meta">在运行 <b>{{ runningTasks.length }}</b> · 停开 <b>{{ stoppedTasks.length }}</b></span>
          </div>

          <div class="tt-sheet">
            <div class="tt-sheet-head">
              <span>下次开行</span>
              <span>班次与指令</span>
              <span class="tt-c-last">上次开行</span>
              <span class="tt-c-ctrl">开关 / 操作</span>
            </div>

            <article
              v-for="(task, ti) in sortedTasks"
              :key="task.id"
              class="tt-row"
              :class="{ next: ti === 0 && !!task.is_enabled, off: !task.is_enabled }"
            >
              <div class="tt-when">
                <b>{{ formatClock(task.next_run_at) }}</b>
                <span>{{ nextRunDateLabel(task.next_run_at) }}</span>
              </div>
              <div class="tt-main">
                <div class="tt-main-top">
                  <span class="tt-id">T-{{ pad2(ti + 1) }}</span>
                  <h4 :title="task.title">{{ task.title }}</h4>
                  <span class="tt-tag">{{ frequencyLabels[task.frequency] || task.frequency }}</span>
                  <span class="tt-tag mono" :class="{ ghost: !task.model }">{{ task.model || '默认模型' }}</span>
                  <span v-if="ti === 0 && task.is_enabled" class="tt-stamp next"><i></i>下一班</span>
                  <span v-if="!task.is_enabled" class="tt-stamp off">停开</span>
                </div>
                <p class="tt-inst" :title="task.instruction">{{ task.instruction }}</p>
              </div>
              <div class="tt-last">{{ formatLastRun(task.last_run_at) }}</div>
              <div class="tt-ctrl">
                <button
                  class="tt-switch"
                  :aria-pressed="!!task.is_enabled"
                  :title="task.is_enabled ? '停开该班次' : '复开该班次'"
                  @click="toggleTaskEnabled(task)"
                >
                  <span class="switch" :class="{ on: !!task.is_enabled }"></span>
                </button>
                <button class="icon-btn" title="编辑班次" @click="editTask(task)">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M4 20h4L19.5 8.5a2.1 2.1 0 0 0-3-3L5 17v3z"/></svg>
                </button>
                <button class="icon-btn danger" title="删除班次" @click="deleteTask(task.id)">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-12M9 7V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3"/></svg>
                </button>
              </div>
            </article>

            <div class="perf-divider tt-sheet-foot">
              <span>End of timetable</span>
              <span>共 <b>{{ sortedTasks.length }}</b> 班 · 下次开行 <b>{{ nextUpList[0]?.time || '—' }}</b></span>
            </div>
          </div>
        </template>
      </section>

      <!-- ══════════ 运行记录 ══════════ -->
      <section v-else class="tt-panel">
        <div class="tt-panel-bar">
          <div>
            <span class="tt-panel-label">Run Log</span>
            <h3 class="tt-panel-title">运行记录 <span class="tt-count">{{ pad2(logs.length) }}</span></h3>
            <p class="tt-panel-hint">每次到点开行都留一条：哪一班、成没成、用了多久。点开看完整结果。</p>
          </div>
          <span class="tt-bar-meta">仅保留最近 <b>200</b> 条</span>
        </div>

        <div class="tt-toolbar">
          <div class="tt-search">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5" stroke-linecap="round"/></svg>
            <input v-model="logKeyword" type="text" placeholder="按班次名称搜索…" aria-label="按班次名称搜索" />
          </div>
          <div class="mode-toggle" role="group" aria-label="按状态筛选">
            <button
              v-for="f in statusFilters"
              :key="f.key || 'all'"
              :class="{ active: logStatusFilter === f.key }"
              @click="logStatusFilter = f.key"
            >{{ f.label }} {{ f.count }}</button>
          </div>
          <button class="tt-icon-sq" title="刷新" @click="loadLogs()">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/></svg>
          </button>
        </div>

        <!-- 空态：一条记录都没有 -->
        <div v-if="logs.length === 0" class="tt-empty-box">
          <span class="tt-plate">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M5 3.5h9.5L19 8v12.5H5z"/><path d="M14.5 3.5V8H19M8 12h8M8 16h5"/></svg>
          </span>
          <h3>还没有开过班</h3>
          <p>第一班到点开过之后，这里会留下它的状态、结果和用时；失败的也会留一条，并写明原因。</p>
        </div>

        <!-- 空态：筛选后没有结果 -->
        <div v-else-if="filteredLogs.length === 0" class="tt-empty-box">
          <span class="tt-plate">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5" stroke-linecap="round"/></svg>
          </span>
          <h3>没有匹配的记录</h3>
          <p>换个状态或清空搜索词试试。记录只保留最近 200 条，更早的不会出现在这里。</p>
        </div>

        <div v-else class="tt-sheet">
          <div class="tt-log-head">
            <span>开行时刻</span>
            <span>状态</span>
            <span>班次与结果</span>
            <span class="tt-c-model">模型</span>
            <span>用时</span>
            <span></span>
          </div>

          <button
            v-for="log in filteredLogs"
            :key="log.id"
            type="button"
            class="tt-log-row"
            @click="viewLogDetail(log)"
          >
            <span class="tt-log-time">{{ formatLogTime(log.started_at || log.created_at) }}</span>
            <span class="tt-log-status" :class="statusLabels[log.status]?.cls || 'idle'">
              <i>{{ statusLabels[log.status]?.mark || '·' }}</i>{{ statusLabels[log.status]?.label || log.status }}
            </span>
            <span class="tt-log-main">
              <span class="tt-log-title">{{ log.task_title }}</span>
              <span class="tt-log-sub" :class="{ err: !!log.error }">{{ logSummary(log) }}</span>
            </span>
            <span class="tt-log-model">{{ log.model && log.model !== 'default' ? log.model : '默认' }}</span>
            <span class="tt-log-dur">{{ formatDuration(log.duration_ms) }}</span>
            <span class="tt-log-go">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>
            </span>
          </button>

          <div class="perf-divider tt-log-foot">
            <span>End of log</span>
            <span>已载入 <b>{{ filteredLogs.length }}</b> 条 · 只显示最近 200 条</span>
          </div>
        </div>
      </section>
    </div>

    <!-- ═══════ 排班单（新建 / 编辑同一结构） ═══════ -->
    <Teleport to="body">
      <div v-if="showForm" class="modal-overlay" @click.self="closeForm">
        <div class="modal-card tt-entry-card" ref="showFormModalRef" v-bind="showFormModalAttrs">
          <div class="modal-header">
            <div>
              <span class="tt-modal-label">Timetable Entry</span>
              <h3>{{ editingId ? '改这一班' : '排一班' }}</h3>
            </div>
            <button class="modal-close" aria-label="关闭" @click="closeForm">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>
            </button>
          </div>

          <div class="tt-entry-note">
            {{ editingId ? '保存后按新规律继续排班' : '编号在排入后生成 · 到点由调度器唤起 Agent' }}
          </div>

          <div class="form-field">
            <label>班次名称</label>
            <input v-model="formTitle" type="text" placeholder="例如：每日晨报摘要" class="form-input" />
          </div>

          <div class="form-field">
            <label>这一班要做什么</label>
            <textarea
              v-model="formInstruction"
              placeholder="描述你希望 Agent 执行的任务，例如：请帮我搜索今天的科技新闻并生成摘要..."
              class="form-textarea"
              rows="4"
            ></textarea>
          </div>

          <div class="form-row">
            <div class="form-field form-field-half">
              <label>执行模型</label>
              <select v-model="formModel" class="form-input form-select">
                <option value="">默认模型</option>
                <option v-for="m in modelInfo.models" :key="m" :value="m">{{ m }}</option>
              </select>
            </div>
            <div class="form-field form-field-half">
              <label>开行规律</label>
              <select v-model="formFrequency" class="form-input form-select">
                <option value="once">仅一次</option>
                <option value="hourly">每小时</option>
                <option value="daily">每天</option>
                <option value="weekly">每周</option>
                <option value="monthly">每月</option>
              </select>
            </div>
          </div>

          <div class="form-field">
            <label>{{ editingId ? '下次开行时间' : '首次开行时间' }}</label>
            <input v-model="formNextRunAt" type="datetime-local" class="form-input" />
          </div>

          <div class="modal-actions">
            <button class="btn-cancel" @click="closeForm">取消</button>
            <button class="btn-save" @click="saveTask" :disabled="!formTitle.trim() || !formInstruction.trim()">
              {{ editingId ? '保存' : '排入时刻表' }}
            </button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- ═══════ 运行记录单 ═══════ -->
    <Teleport to="body">
      <div v-if="showLogDetail" class="modal-overlay" @click.self="closeLogDetail">
        <div class="modal-card modal-lg" ref="showLogDetailModalRef" v-bind="showLogDetailModalAttrs">
          <div class="modal-header">
            <div>
              <span class="tt-modal-label">Run Log · {{ formatLogTime(logDetail?.started_at || logDetail?.created_at || null) }}</span>
              <h3>运行记录</h3>
            </div>
            <button class="modal-close" aria-label="关闭" @click="closeLogDetail">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>
            </button>
          </div>

          <div v-if="logDetail">
            <div class="tt-detail">
              <div class="tt-dl">
                <span>班次</span>
                <b>{{ logDetail.task_title }}</b>
              </div>
              <div class="tt-dl">
                <span>状态</span>
                <b>
                  <span class="tt-log-status" :class="statusLabels[logDetail.status]?.cls || 'idle'">
                    <i>{{ statusLabels[logDetail.status]?.mark || '·' }}</i>{{ statusLabels[logDetail.status]?.label || logDetail.status }}
                  </span>
                </b>
              </div>
              <div class="tt-dl">
                <span>模型</span>
                <b class="mono">{{ logDetail.model && logDetail.model !== 'default' ? logDetail.model : '默认' }}</b>
              </div>
              <div class="tt-dl">
                <span>用时</span>
                <b class="mono">{{ formatDuration(logDetail.duration_ms) }}</b>
              </div>
              <div class="tt-dl">
                <span>开行</span>
                <b class="mono">{{ formatFullTime(logDetail.started_at) }}</b>
              </div>
              <div class="tt-dl">
                <span>结束</span>
                <b class="mono">{{ formatFullTime(logDetail.completed_at) }}</b>
              </div>
            </div>

            <div v-if="logDetail.error" class="tt-block">
              <span class="tt-block-label">错误信息</span>
              <p class="tt-error">{{ logDetail.error }}</p>
            </div>

            <div v-if="logDetail.result" class="tt-block">
              <span class="tt-block-label">Agent 返回</span>
              <div class="tt-result">{{ logDetail.result }}</div>
            </div>

            <div v-if="!logDetail.error && !logDetail.result" class="tt-block">
              <span class="tt-block-label">返回内容</span>
              <p class="tt-empty-hint">这一班没有留下返回内容。</p>
            </div>
          </div>

          <div class="modal-actions">
            <button class="btn-cancel" @click="closeLogDetail">关闭</button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
/* ============================================================
   定时任务 · 车站时刻表 / 班次表（Timetable）
   - 签名单元 = 今日时刻盘：24h 刻度（每格 2 小时）+ 每条启用班次的下次开行刻度
     + 现在线；刻度由 next_run_at + frequency 推导（hourly 每小时补到 23:59）。
   - 班次表是一张表而不是卡片墙：时刻列用 20px mono 打头、按下次开行排序，
     停开班次留在表尾并降档（虚线「停开」章）。
   - 运行记录 = 运行台账：mono 时刻 + 状态符 + 结果/错误一行 + 用时，点行看记录单。
   3.5.1 准入：时刻刻度复用「结构线索」思路（不引入贴图/渐变高光），
   只服务本页，不升格为全局基元。
   ============================================================ */

/* ═══════ 布局骨架：顶部 38px 让位 TitleBar；页头/页签固定，内容独立滚动 ═══════ */
.tt-view {
  display: flex;
  flex-direction: column;
  height: 100%;
  padding: 38px 0 0;
  overflow: hidden;
}

.mono {
  font-family: var(--mono);
  font-variant-numeric: tabular-nums;
}

/* ═══════ 页头 ═══════ */
.tt-header {
  flex-shrink: 0;
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 24px;
  padding: 18px 0 14px;
  border-bottom: 1px solid var(--border);
}
.tt-head-main { min-width: 0; }
.tt-title-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.tt-title-row h2 {
  margin: 0;
  font-size: 20px;
  font-weight: 600;
  letter-spacing: -0.01em;
  line-height: 1.2;
  color: var(--text);
}
/* 在运行班数：圆点 + 计数（没有启用班次时圆点转灰） */
.tt-state-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 21px;
  padding: 0 8px;
  border: 1px solid var(--border);
  border-radius: 99px;
  background: var(--panel);
  font-family: var(--mono);
  font-size: 10.5px;
  letter-spacing: 0.04em;
  color: var(--text-2);
}
.tt-state-pill i { width: 5px; height: 5px; border-radius: 50%; background: var(--ok); }
.tt-state-pill.empty i { background: var(--text-3); }
.tt-head-meta {
  font-family: var(--mono);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  color: var(--text-3);
  letter-spacing: 0.03em;
}
.tt-head-meta b { color: var(--text-2); font-weight: 500; }
.page-sub {
  margin: 6px 0 0;
  max-width: 600px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-3);
}
.tt-head-actions { display: flex; align-items: center; gap: 8px; flex: none; }

/* ═══════ 页签（下划线式：选中靠描边而非实心底） ═══════ */
.tt-tabs {
  flex-shrink: 0;
  display: flex;
  gap: 2px;
  border-bottom: 1px solid var(--border);
  overflow-x: auto;
  scrollbar-width: none;
}
.tt-tabs::-webkit-scrollbar { display: none; }
.tt-tab {
  position: relative;
  margin-bottom: -1px;
  padding: 9px 14px 10px;
  border: 0;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--text-2);
  font-size: 12.5px;
  font-family: inherit;
  white-space: nowrap;
  cursor: pointer;
  transition: color 0.12s;
}
.tt-tab:hover { color: var(--text); }
.tt-tab.active { color: var(--text); font-weight: 600; border-bottom-color: var(--accent); }

/* ═══════ 内容区 ═══════ */
.tt-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  scrollbar-gutter: stable;
  padding: 16px 0 28px;
}
.tt-panel { display: flex; flex-direction: column; }

/* 面板标题行（班次表 / 运行记录共用） */
.tt-panel-bar {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 14px;
}
.tt-panel-label {
  display: block;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--text-3);
  margin-bottom: 5px;
}
.tt-panel-title {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text);
}
.tt-count {
  padding: 1px 5px;
  border: 1px solid var(--border-soft);
  border-radius: 4px;
  background: var(--panel-2);
  font-family: var(--mono);
  font-size: 10px;
  font-weight: 500;
  color: var(--text-3);
}
.tt-panel-hint { margin: 4px 0 0; font-size: 11.5px; color: var(--text-3); }
.tt-bar-meta {
  flex: none;
  font-family: var(--mono);
  font-size: 10.5px;
  letter-spacing: 0.03em;
  color: var(--text-3);
}
.tt-bar-meta b { color: var(--text-2); font-weight: 500; }

/* ═══════ 今日时刻盘（签名单元） ═══════ */
.tt-board {
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  background: var(--panel);
  box-shadow: var(--shadow-1);
  overflow: hidden;
  margin-bottom: 18px;
  flex: none;
}
.tt-board-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 14px;
  border-bottom: 1px solid var(--border-soft);
  background: var(--panel-2);
}
.tt-rec-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--accent); flex: none; }
.tt-board-title { font-size: 12.5px; font-weight: 600; color: var(--text); }
.tt-board-id {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.14em;
  color: var(--text-3);
}
.tt-board-state {
  margin-left: auto;
  font-family: var(--mono);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.03em;
  color: var(--text-3);
}
.tt-board-state b { color: var(--text-2); font-weight: 500; }

.tt-board-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 306px;
  gap: 18px;
  padding: 16px 14px 14px;
}

/* 24h 刻度轨：格线 = 2 小时；刻度 = 该班次下一次开行 */
.tt-scale { min-width: 0; }
.tt-scale-track {
  position: relative;
  height: 54px;
  border: 1px solid var(--border-soft);
  border-radius: 6px;
  background-color: var(--panel-2);
  background-image: repeating-linear-gradient(90deg, var(--border-soft) 0 1px, transparent 1px 8.3333%);
  overflow: hidden;
}
.tt-tick {
  position: absolute;
  bottom: 0;
  width: 2px;
  height: 11px;
  border-radius: 1px 1px 0 0;
  background: color-mix(in srgb, var(--accent) 62%, transparent);
}
.tt-tick.past { background: var(--track-off); }
.tt-tick.lead { height: 17px; background: var(--accent); }
.tt-tick-label {
  position: absolute;
  top: 8px;
  transform: translateX(-50%);
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.04em;
  color: var(--accent);
  white-space: nowrap;
}
/* 现在线：细竖线 + 顶部圆点 */
.tt-now {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 1px;
  background: var(--text-3);
}
.tt-now::before {
  content: '';
  position: absolute;
  top: 0;
  left: -2.5px;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--text-3);
}
.tt-scale-axis {
  display: flex;
  justify-content: space-between;
  margin-top: 3px;
  padding: 0 1px;
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text-3);
}

/* 右侧 NEXT UP：接下来开哪几班 */
.tt-next {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-left: 16px;
  border-left: 1px dashed var(--border-soft);
  min-width: 0;
}
.tt-next-label {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--text-3);
  margin-bottom: 3px;
}
.tt-next-item {
  display: grid;
  grid-template-columns: 48px minmax(0, 1fr) auto;
  align-items: baseline;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 6px;
  min-width: 0;
}
.tt-next-item.primary { background: var(--accent-soft); box-shadow: inset 2px 0 var(--accent); }
.tt-next-time {
  font-family: var(--mono);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--text);
}
.tt-next-item.primary .tt-next-time { color: var(--accent); font-weight: 600; }
.tt-next-name {
  font-size: 12px;
  color: var(--text-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.tt-next-in {
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-3);
  white-space: nowrap;
}
.tt-board-foot {
  padding: 7px 14px;
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-3);
}
.tt-board-foot b { color: var(--text-2); font-weight: 500; }

/* ═══════ 班次表 ═══════ */
.tt-sheet {
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  background: var(--panel);
  box-shadow: var(--shadow-1);
  overflow: hidden;
}
.tt-sheet-head,
.tt-row {
  display: grid;
  grid-template-columns: 132px minmax(0, 1fr) 118px 108px;
  align-items: center;
  gap: 14px;
}
.tt-sheet-head {
  padding: 8px 14px;
  border-bottom: 1px solid var(--border-soft);
  background: var(--panel-2);
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.13em;
  text-transform: uppercase;
  color: var(--text-3);
}
.tt-sheet-head .tt-c-ctrl { text-align: right; }

.tt-row { padding: 13px 14px; transition: background 0.12s; }
.tt-row + .tt-row { border-top: 1px dashed var(--border-soft); }
.tt-row:hover { background: var(--hover); }
/* 下一班：强调浅底 + 左强调竖条（实心强调仍只留给主按钮） */
.tt-row.next {
  background: var(--accent-soft);
  box-shadow: inset 2px 0 var(--accent);
}
.tt-row.next:hover { background: color-mix(in srgb, var(--accent) 12%, var(--panel)); }

/* 时刻列：这一格必须最响 */
.tt-when { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.tt-when b {
  font-family: var(--mono);
  font-size: 20px;
  font-weight: 500;
  line-height: 1.1;
  letter-spacing: -0.01em;
  color: var(--text);
}
.tt-row.next .tt-when b { color: var(--accent); }
.tt-when span {
  font-family: var(--mono);
  font-size: 10.5px;
  letter-spacing: 0.03em;
  color: var(--text-3);
  white-space: nowrap;
}

.tt-main { min-width: 0; }
.tt-main-top {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
  min-width: 0;
}
.tt-id {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.08em;
  color: var(--text-3);
}
.tt-main-top h4 {
  font-size: 13.5px;
  font-weight: 600;
  letter-spacing: -0.005em;
  color: var(--text);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tt-tag {
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 6px;
  border: 1px solid var(--border-soft);
  border-radius: 4px;
  background: var(--chip-bg);
  font-size: 10.5px;
  color: var(--text-2);
  white-space: nowrap;
}
.tt-tag.ghost { color: var(--text-3); }
.tt-stamp {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 18px;
  padding: 0 6px;
  border: 1px solid var(--border);
  border-radius: 4px;
  font-size: 10px;
  letter-spacing: 0.06em;
  color: var(--text-3);
  white-space: nowrap;
}
.tt-stamp i { width: 4px; height: 4px; border-radius: 50%; background: currentColor; }
.tt-stamp.next { border-color: color-mix(in srgb, var(--accent) 45%, var(--border)); color: var(--accent); }
.tt-stamp.off { border-style: dashed; }

.tt-inst {
  margin-top: 3px;
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
/* 停开：时刻与标题降档，仍然可读、仍然留在表里 */
.tt-row.off .tt-when b,
.tt-row.off .tt-main-top h4 { color: var(--text-3); }
.tt-row.off .tt-inst { opacity: 0.8; }

.tt-last {
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-3);
  white-space: nowrap;
}

.tt-ctrl { display: flex; align-items: center; justify-content: flex-end; gap: 2px; }
.tt-switch {
  border: 0;
  background: transparent;
  padding: 0 6px 0 0;
  display: inline-flex;
  align-items: center;
  flex: none;
  cursor: pointer;
}

.tt-sheet-foot {
  padding: 7px 14px;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--text-3);
}
.tt-sheet-foot b { color: var(--text-2); font-weight: 500; }
.tt-sheet-foot > span:last-child { text-transform: none; letter-spacing: 0.04em; }

/* ═══════ 运行台账 ═══════ */
.tt-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}
.tt-search {
  flex: 1;
  min-width: 180px;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--panel);
}
.tt-search svg { color: var(--text-3); flex: none; }
.tt-search input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--text);
  font-size: 12.5px;
  font-family: inherit;
}
.tt-search input::placeholder { color: var(--text-3); }
/* 状态筛选沿用全局 .mode-toggle（与人格配置同款），这里只压紧尺寸 */
.tt-toolbar .mode-toggle { flex: none; }
.tt-toolbar .mode-toggle button { padding: 5px 9px; font-size: 11.5px; white-space: nowrap; }
.tt-icon-sq {
  flex: none;
  width: 32px;
  height: 32px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--panel);
  color: var(--text-2);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background 0.12s, color 0.12s;
}
.tt-icon-sq:hover { background: var(--hover); color: var(--text); }

.tt-log-head,
.tt-log-row {
  display: grid;
  grid-template-columns: 116px 74px minmax(0, 1fr) 104px 56px 20px;
  align-items: center;
  gap: 12px;
}
.tt-log-head {
  padding: 8px 14px;
  border-bottom: 1px solid var(--border-soft);
  background: var(--panel-2);
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.13em;
  text-transform: uppercase;
  color: var(--text-3);
}
/* 整行可点：语义上是按钮，视觉上是台账行 */
.tt-log-row {
  width: 100%;
  padding: 10px 14px;
  border: 0;
  border-radius: 0;
  background: transparent;
  text-align: left;
  font-family: inherit;
  cursor: pointer;
  transition: background 0.12s;
}
.tt-log-row + .tt-log-row { border-top: 1px dashed var(--border-soft); }
.tt-log-row:hover { background: var(--hover); }
.tt-log-row:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.tt-log-time {
  font-family: var(--mono);
  font-size: 10.5px;
  letter-spacing: 0.02em;
  color: var(--text-3);
  white-space: nowrap;
}
.tt-log-status {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  white-space: nowrap;
}
.tt-log-status i {
  font-family: var(--mono);
  font-style: normal;
  font-size: 11px;
  width: 11px;
  text-align: center;
}
.tt-log-status.ok { color: var(--ok); }
.tt-log-status.fail { color: var(--danger); }
.tt-log-status.run { color: var(--warn); }
.tt-log-status.idle { color: var(--text-3); }
.tt-log-main { min-width: 0; }
.tt-log-title {
  display: block;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.tt-log-sub {
  display: block;
  margin-top: 2px;
  font-size: 11px;
  color: var(--text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.tt-log-sub.err { color: var(--danger); }
.tt-log-model,
.tt-log-dur {
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.tt-log-go { color: var(--text-3); display: flex; justify-content: flex-end; }
.tt-log-foot {
  padding: 7px 14px;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--text-3);
}
.tt-log-foot b { color: var(--text-2); font-weight: 500; }
.tt-log-foot > span:last-child { text-transform: none; letter-spacing: 0.04em; }

/* ═══════ 空态（点阵铭牌 + 主文案 + 引导 + 主操作） ═══════ */
.tt-empty-box {
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  background: var(--panel);
  box-shadow: var(--shadow-1);
  padding: 42px 24px 46px;
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
}
.tt-plate {
  position: relative;
  width: 44px;
  height: 44px;
  border-radius: var(--r-md);
  border: 1px solid var(--border-soft);
  background: var(--panel-2);
  color: var(--text-2);
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.55);
}
.tt-plate::before {
  content: '';
  position: absolute;
  inset: 0;
  color: var(--text-2);
  opacity: 0.18;
  background-image: radial-gradient(currentColor 1px, transparent 1px);
  background-size: 8px 8px;
}
.tt-plate > * { position: relative; }
:root[data-theme='dark'] .tt-plate { box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06); }
.tt-empty-box h3 { margin: 13px 0 0; font-size: 14px; font-weight: 600; color: var(--text); }
.tt-empty-box p {
  margin: 6px 0 0;
  max-width: 430px;
  font-size: 12px;
  line-height: 1.7;
  color: var(--text-3);
}
.tt-empty-box .btn-primary { margin-top: 16px; }
.tt-empty-hint { padding: 8px 8px; font-size: 11.5px; color: var(--text-3); }

/* 排班单是长表单：单独定宽并限高滚动（不动全局 .modal-lg，运行记录单要 640） */
.tt-entry-card {
  width: 520px;
  max-height: 85vh;
  overflow-y: auto;
}
.modal-header { align-items: flex-start; }
.tt-modal-label {
  display: block;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--text-3);
  margin-bottom: 4px;
}
.tt-entry-note {
  margin: -4px 0 14px;
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-3);
}
/* select 原生箭头补偿（appearance:none 后） */
.form-select {
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%23A3A099' stroke-width='2'%3E%3Cpath d='M6 9l6 6 6-6'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 11px center;
  padding-right: 30px;
}

/* ═══════ 运行记录单 ═══════ */
.tt-detail {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px 18px;
  padding-bottom: 14px;
  margin-bottom: 14px;
  border-bottom: 1px dashed var(--border-soft);
}
.tt-dl { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.tt-dl > span {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--text-3);
}
.tt-dl > b { font-size: 12.5px; font-weight: 500; color: var(--text); word-break: break-word; }
.tt-dl > b.mono { font-family: var(--mono); font-size: 11.5px; }
.tt-block { margin-bottom: 14px; }
.tt-block-label {
  display: block;
  margin-bottom: 6px;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--text-3);
}
.tt-error {
  padding: 10px 12px;
  border: 1px solid var(--error-border);
  border-radius: 8px;
  background: var(--danger-soft);
  color: var(--danger);
  font-size: 12px;
  line-height: 1.65;
  word-break: break-word;
}
.tt-result {
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--chip-bg);
  font-size: 12.5px;
  line-height: 1.8;
  color: var(--text);
  white-space: pre-wrap;
  word-break: break-word;
}

/* ═══════ 响应式 ═══════ */
@media (max-width: 1100px) {
  .tt-board-body { grid-template-columns: minmax(0, 1fr) 268px; }
}

@media (max-width: 1024px) {
  /* 上次开行先让位：它是最不重要的一列 */
  .tt-sheet-head,
  .tt-row { grid-template-columns: 122px minmax(0, 1fr) 104px; }
  .tt-c-last,
  .tt-last { display: none; }
  .tt-log-head,
  .tt-log-row { grid-template-columns: 108px 72px minmax(0, 1fr) 56px 20px; }
  .tt-c-model,
  .tt-log-model { display: none; }
}

@media (max-width: 860px) {
  .tt-board-body { grid-template-columns: 1fr; gap: 12px; }
  .tt-next {
    padding-left: 0;
    padding-top: 12px;
    border-left: 0;
    border-top: 1px dashed var(--border-soft);
  }
  .tt-next-item { padding: 5px 8px; }
  .tt-row { gap: 10px; padding: 12px; }
  .tt-when b { font-size: 18px; }
}

@media (max-width: 760px) {
  .tt-header { flex-direction: column; align-items: flex-start; gap: 12px; }
  .page-sub { max-width: none; }
  /* 窄屏：页头主操作独占一行，够大够好点 */
  .tt-head-actions { width: 100%; }
  .tt-head-actions .btn-primary { width: 100%; height: 34px; }
  .tt-sheet-head { display: none; }
  .tt-row { grid-template-columns: 86px minmax(0, 1fr) auto; gap: 10px; padding: 12px; }
  .tt-when b { font-size: 17px; }
  .tt-toolbar .mode-toggle { max-width: 100%; overflow-x: auto; }
  .tt-search { min-width: 100%; }
  .tt-log-head { display: none; }
  .tt-log-row {
    grid-template-columns: 88px minmax(0, 1fr) 20px;
    row-gap: 3px;
    padding: 11px 12px;
  }
  .tt-log-time { grid-column: 1; }
  .tt-log-status { grid-column: 2; }
  .tt-log-main { grid-column: 1 / -1; grid-row: 2; }
  .tt-log-dur { display: none; }
  .tt-log-go { grid-column: 3; grid-row: 1; }
  .tt-detail { grid-template-columns: 1fr; }
}
</style>
