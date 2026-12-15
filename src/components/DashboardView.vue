<script setup lang="ts">
/**
 * DashboardView — 壳层仪表盘
 *
 * 设计基准：preview-tmp/dashboard-prototype.html + docs/design-system.md
 * - 中央栏：用户数据（最近对话 / 今日台账 / 笔记｜知识库 / 工具箱 / 活动流水）
 * - 右侧栏：Agent（工牌 / 交接收件箱 / 心跳 / 定时任务 / 长期记忆）
 * - 三态：normal（有数据）/ empty（模块已启用但无数据）/ disabled（模块未启用）
 *   功能显示与否只取决于模块是否启用（不再有 Premium 概念）
 *
 * 数据来源：主进程 dashboard:overview 聚合 + 前端 ToolboxStore（启用状态与工具清单）
 */
import { ref, computed, onMounted, onUnmounted } from 'vue';
import { useToolboxStore } from '../toolbox/ToolboxStore';
import { useHeartbeatStore } from '../tools/heartbeat/HeartbeatStore';
import { resolveIcon } from '../toolbox/icon-resolver';

// ========== 本地类型（与 electron/dashboard-service.ts 的返回结构对应） ==========

interface TodoRow {
  id: string;
  content: string;
  isCompleted: boolean;
  priority: number;
  dueDate: string | null;
}
interface MemoRow {
  id: string;
  title: string;
  remindAt: string;
  notified: boolean;
}
interface ActivityRow {
  at: string;
  text: string;
  source: 'chat' | 'memory' | 'task';
}
interface Overview {
  generatedAt: string;
  session: {
    id: string;
    title: string;
    createdAt: string;
    updatedAt: string;
    messageCount: number;
    firstMessageAt: string | null;
    lastMessageAt: string | null;
    lastMessage: { role: string; content: string; createdAt: string } | null;
  } | null;
  today: {
    todos: TodoRow[];
    memos: MemoRow[];
    memoWeekCount: number;
    memoNotifiedCount: number;
  };
  noteVault: {
    noteCount: number;
    totalWords: number;
    folderCount: number;
    folders: Array<{ name: string; noteCount: number }>;
    recentNote: { title: string; wordCount: number; updatedAt: string } | null;
    weekNewCount: number;
    updatedAt: string | null;
  };
  knowledge: {
    folderCount: number;
    noteCount: number;
    indexedCount: number;
    indexingCount: number;
    coveredFolders: number;
  };
  handoffs: {
    pendingCount: number;
    items: Array<{ id: string; title: string; createdAt: string }>;
    weekTotal: number;
    weekInjected: number;
  };
  heartbeat: {
    globallyEnabled: boolean;
    ruleCount: number;
    enabledRuleCount: number;
    todayTriggers: number;
    dailyLimit: number;
    lastAt: string | null;
    nextAt: string | null;
    quietStart: string | null;
    quietEnd: string | null;
    execMode: 'stationed' | 'away';
  };
  scheduler: {
    tasks: Array<{
      id: string;
      title: string;
      nextRunAt: string;
      frequency: string;
      isEnabled: boolean;
    }>;
    enabledCount: number;
    todaySuccess: number;
    todayError: number;
  };
  memory: {
    activeCount: number;
    coreCount: number;
    archiveCount: number;
    reflectionCount: number;
    added30d: number;
  };
  personality: {
    name: string;
    description: string;
    avatar: string;
    temperature: number;
    promptChars: number;
  } | null;
  activity: ActivityRow[];
}

// ========== 空数据兜底（渲染期永远有结构可读） ==========

function emptyOverview(): Overview {
  return {
    generatedAt: '',
    session: null,
    today: { todos: [], memos: [], memoWeekCount: 0, memoNotifiedCount: 0 },
    noteVault: {
      noteCount: 0, totalWords: 0, folderCount: 0, folders: [],
      recentNote: null, weekNewCount: 0, updatedAt: null,
    },
    knowledge: { folderCount: 0, noteCount: 0, indexedCount: 0, indexingCount: 0, coveredFolders: 0 },
    handoffs: { pendingCount: 0, items: [], weekTotal: 0, weekInjected: 0 },
    heartbeat: {
      globallyEnabled: false, ruleCount: 0, enabledRuleCount: 0, todayTriggers: 0, dailyLimit: 0,
      lastAt: null, nextAt: null, quietStart: null, quietEnd: null, execMode: 'stationed',
    },
    scheduler: { tasks: [], enabledCount: 0, todaySuccess: 0, todayError: 0 },
    memory: { activeCount: 0, coreCount: 0, archiveCount: 0, reflectionCount: 0, added30d: 0 },
    personality: null,
    activity: [],
  };
}

const emit = defineEmits<{
  (e: 'navigate', id: string): void
  (e: 'open-session', id: string): void
  (e: 'new-chat'): void
}>();

const toolboxStore = useToolboxStore();
const heartbeatStore = useHeartbeatStore();

const overview = ref<Overview>(emptyOverview());
const loading = ref(false);
const loaded = ref(false);
const errorText = ref('');
/** 当前时间（页头日期栏 + 时刻盘 NOW 线共用，每 30 秒推进） */
const now = ref(new Date());
/** 在岗人格使用的模型名（取当前活跃服务商的第一个模型） */
const activeModel = ref('未配置');
/** Agent 已注册函数数量（工具箱卡页脚） */
const agentFnCount = ref(0);

let clockTimer: ReturnType<typeof setInterval> | null = null;

// ========== 模块启用判定（唯一显示依据） ==========

function isToolEnabled(id: string): boolean {
  return toolboxStore.enabledMap.get(id) === true;
}

const todoEnabled = computed(() => isToolEnabled('todolist'));
const memoEnabled = computed(() => isToolEnabled('memo'));
const noteVaultEnabled = computed(() => isToolEnabled('note-vault'));
const memoryEnabled = computed(() => isToolEnabled('memory'));
const heartbeatEnabled = computed(() => isToolEnabled('heartbeat'));
const schedulerEnabled = computed(() => isToolEnabled('scheduler'));

/** 今日台账三态：两个模块都关=disabled，只开一个=partial，都开=normal */
const todayState = computed<'normal' | 'partial' | 'disabled'>(() => {
  if (todoEnabled.value && memoEnabled.value) return 'normal';
  if (todoEnabled.value || memoEnabled.value) return 'partial';
  return 'disabled';
});

// ========== 通用格式化 ==========

function pad(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function localDateStr(d: Date = new Date()): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function parseDate(iso: string | null): Date | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

function fmtTime(iso: string | null): string {
  const d = parseDate(iso);
  return d ? `${pad(d.getHours())}:${pad(d.getMinutes())}` : '—';
}

function fmtMonthDay(iso: string | null): string {
  const d = parseDate(iso);
  return d ? `${d.getMonth() + 1}/${d.getDate()}` : '—';
}

/** 活动流水的时刻：今天 HH:MM / 昨天 昨 HH:MM / 更早 M/D */
function fmtLogTime(iso: string): string {
  const d = parseDate(iso);
  if (!d) return '—';
  const today = localDateStr();
  const dateStr = localDateStr(d);
  if (dateStr === today) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  if (dateStr === localDateStr(yesterday)) return `昨 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function relTime(iso: string | null): string {
  const d = parseDate(iso);
  if (!d) return '—';
  const diff = Date.now() - d.getTime();
  if (diff < 60_000) return '刚刚';
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86400_000) return `${Math.floor(diff / 3600_000)} 小时前`;
  return `${Math.floor(diff / 86400_000)} 天前`;
}

function fmtNum(n: number): string {
  return (n || 0).toLocaleString('zh-CN');
}

/** 消息跨度：1h42m / 24m */
function spanText(first: string | null, last: string | null): string {
  const a = parseDate(first);
  const b = parseDate(last);
  if (!a || !b) return '';
  const mins = Math.round((b.getTime() - a.getTime()) / 60_000);
  if (mins <= 0) return '';
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h}h${m}m` : `${h}h`;
}

/** 待办期限标签：今天 / 逾期 N 天 / M/D / 无期限 */
function dueLabel(due: string | null): string {
  if (!due) return '无期限';
  const datePart = due.slice(0, 10);
  const today = localDateStr();
  if (datePart === today) return '今天';
  if (datePart < today) {
    const days = Math.round((Date.parse(today) - Date.parse(datePart)) / 86400_000);
    return `逾期 ${Math.max(1, days)} 天`;
  }
  return datePart.slice(5).replace('-', '/');
}

function dueClass(due: string | null): string {
  if (!due) return '';
  const datePart = due.slice(0, 10);
  const today = localDateStr();
  if (datePart === today) return 'today';
  if (datePart < today) return 'late';
  return '';
}

/** 提醒是否已过点且未响（台账里需要标出来，别让过期提醒悄悄消失） */
function isRemindOverdue(memo: MemoRow): boolean {
  if (memo.notified) return false;
  const d = parseDate(memo.remindAt);
  return !!d && d.getTime() < now.value.getTime();
}

/** 提醒时刻：今天只显示 HH:MM，跨天补月/日，避免把昨天的 17:00 误读成今天 */
function fmtRemindTime(iso: string): string {
  const d = parseDate(iso);
  if (!d) return '—';
  return localDateStr(d) === localDateStr() ? fmtTime(iso) : fmtMonthDay(iso);
}

const nowDateNum = computed(() => `${pad(now.value.getMonth() + 1)}/${pad(now.value.getDate())}`);
const nowWeekday = computed(() => ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][now.value.getDay()]);
const nowFullDate = computed(() => `${localDateStr(now.value)} · ${nowWeekday.value}`);
/** ISO 周序号（页头「第 N 周」） */
const nowWeekNo = computed(() => {
  const d = new Date(now.value.getTime());
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7));
  const firstThursday = new Date(d.getFullYear(), 0, 4);
  return 1 + Math.round(
    ((d.getTime() - firstThursday.getTime()) / 86400_000 - 3 + ((firstThursday.getDay() + 6) % 7)) / 7
  );
});
const nowClock = computed(() => `${pad(now.value.getHours())}:${pad(now.value.getMinutes())}`);

// ========== 卡片派生数据 ==========

/** 最近对话 */
const session = computed(() => overview.value.session);
const sessionMeta = computed(() => {
  const s = session.value;
  if (!s) return [] as string[];
  const items = [`${s.messageCount} 条消息`];
  const span = spanText(s.firstMessageAt, s.lastMessageAt);
  if (span) items.push(`跨度 ${span}`);
  return items;
});

/** 今日待办统计 */
const todoDone = computed(() => overview.value.today.todos.filter(t => t.isCompleted).length);
const todoTotal = computed(() => overview.value.today.todos.length);
const todoOpen = computed(() => todoTotal.value - todoDone.value);
const todoPercent = computed(() => todoTotal.value > 0 ? (todoDone.value / todoTotal.value) * 100 : 0);

/** 下一条尚未到点的提醒（都过了就退回最早一条） */
const nextReminder = computed(() => {
  const list = overview.value.today.memos;
  if (list.length === 0) return null;
  const nowMs = now.value.getTime();
  return list.find(m => {
    const d = parseDate(m.remindAt);
    return d ? d.getTime() >= nowMs : false;
  }) || list[0];
});

/** 笔记仓库字数文案（万 / 字两档） */
const noteWordText = computed(() => {
  const words = overview.value.noteVault.totalWords || 0;
  if (words >= 10000) return { num: (words / 10000).toFixed(1), unit: '万字' };
  return { num: fmtNum(words), unit: '字' };
});

/** 知识库编目覆盖率 */
const kbPercent = computed(() => {
  const k = overview.value.knowledge;
  if (k.noteCount <= 0) return 0;
  return Math.round((k.indexedCount / k.noteCount) * 100);
});
/** 20 格编目量规 */
const kbCells = computed(() => {
  const filled = Math.round((kbPercent.value / 100) * 20);
  return Array.from({ length: 20 }, (_, i) => i < filled);
});
const kbUnindexed = computed(() => Math.max(0, overview.value.knowledge.noteCount - overview.value.knowledge.indexedCount));

/** 长期记忆总量与分段 */
const memoryTotal = computed(() => {
  const m = overview.value.memory;
  return m.activeCount + m.coreCount + m.archiveCount + m.reflectionCount;
});
const memorySegments = computed(() => {
  const m = overview.value.memory;
  const total = memoryTotal.value || 1;
  const rows = [
    { label: '核心', count: m.coreCount, cls: 's1' },
    { label: '活跃', count: m.activeCount, cls: 's2' },
    { label: '归档', count: m.archiveCount, cls: 's3' },
    { label: '反思', count: m.reflectionCount, cls: 's4' },
  ];
  const max = Math.max(1, ...rows.map(r => r.count));
  return rows.map(r => ({
    ...r,
    segWidth: (r.count / total) * 100,
    miniWidth: (r.count / max) * 100,
    percent: Math.round((r.count / total) * 100),
  }));
});
const memoryTrend = computed(() => {
  const m = overview.value.memory;
  const base = Math.max(1, memoryTotal.value - m.added30d);
  return Math.round((m.added30d / base) * 100);
});

/** 心跳运行判定 */
const heartbeatRunning = computed(() =>
  heartbeatEnabled.value && overview.value.heartbeat.globallyEnabled && overview.value.heartbeat.enabledRuleCount > 0
);
const heartbeatElapsed = computed(() => {
  const d = parseDate(overview.value.heartbeat.lastAt);
  if (!d) return '—';
  const mins = Math.max(0, Math.floor((now.value.getTime() - d.getTime()) / 60_000));
  if (mins < 60) return `${mins}m`;
  return `${Math.floor(mins / 60)}h${pad(mins % 60)}m`;
});
const heartbeatPhase = computed(() => (heartbeatStore.isExecuting ? 2 : 0));

/** 定时任务：时刻盘刻度与班次表 */
const FREQ_LABEL: Record<string, string> = {
  once: '单次', hourly: '每小时', daily: '每日', weekly: '每周', monthly: '每月',
};
function minuteOfDay(iso: string): number {
  const d = parseDate(iso);
  return d ? d.getHours() * 60 + d.getMinutes() : 0;
}
function isToday(iso: string): boolean {
  const d = parseDate(iso);
  return !!d && localDateStr(d) === localDateStr();
}
const clockStops = computed(() =>
  overview.value.scheduler.tasks
    .filter(t => t.isEnabled && isToday(t.nextRunAt))
    .map(t => ({ left: (minuteOfDay(t.nextRunAt) / 1440) * 100 }))
);
const nowLeft = computed(() => ((now.value.getHours() * 60 + now.value.getMinutes()) / 1440) * 100);
const dutyRows = computed(() => overview.value.scheduler.tasks.slice(0, 3));
const nextDutyId = computed(() => {
  const t = overview.value.scheduler.tasks.find(x => x.isEnabled);
  return t?.id || '';
});

/** 工具箱派生 */
const allTools = computed(() => toolboxStore.allTools);
const enabledToolCount = computed(() => allTools.value.filter(t => isToolEnabled(t.id)).length);
const toolCategoryCount = computed(() => new Set(allTools.value.map(t => t.category)).size);
const visibleTools = computed(() => allTools.value.slice(0, 5));
const otherToolCount = computed(() => Math.max(0, allTools.value.length - visibleTools.value.length));
const toolGauge = computed(() =>
  allTools.value.length > 0 ? (enabledToolCount.value / allTools.value.length) * 100 : 0
);
const CATEGORY_LABEL: Record<string, string> = {
  productivity: 'PRODUCTIVITY', reminder: 'REMINDER', note: 'NOTE', social: 'SOCIAL', other: 'OTHER',
};

// ========== 数据加载 ==========

/** 拉取聚合数据（失败保留上次快照，只在页头提示） */
async function loadOverview(): Promise<void> {
  if (loading.value) return;
  loading.value = true;
  errorText.value = '';
  try {
    const res = await window.electron.dashboard.getOverview();
    if (res.success && res.data) {
      overview.value = res.data as Overview;
      loaded.value = true;
    } else {
      errorText.value = res.error || '仪表盘数据加载失败';
    }
  } catch (err: any) {
    console.error('[Dashboard] 加载概览失败:', err);
    errorText.value = err?.message || '仪表盘数据加载失败';
  } finally {
    loading.value = false;
  }
}

/** 读取当前活跃模型的名称（工牌参数列） */
async function loadActiveModel(): Promise<void> {
  try {
    const rows = await window.electron.db.query(
      'SELECT name, models FROM llm_providers WHERE is_active = 1 LIMIT 1'
    );
    if (!Array.isArray(rows) || rows.length === 0) return;
    const row = rows[0];
    let models: string[] = [];
    try {
      models = JSON.parse(row.models || '[]');
    } catch (err) {
      // 模型列表是历史脏数据时退回服务商名，不影响卡片渲染
      console.warn('[Dashboard] 解析模型列表失败:', err);
    }
    activeModel.value = models[0] || row.name || '未配置';
  } catch (err) {
    console.error('[Dashboard] 读取活跃模型失败:', err);
  }
}

/** 刷新 Agent 已注册函数数量 */
async function loadAgentFnCount(): Promise<void> {
  try {
    const tools = await window.electron.toolbox.getRegisteredTools();
    agentFnCount.value = Array.isArray(tools) ? tools.length : 0;
  } catch (err) {
    console.error('[Dashboard] 读取 Agent 工具数量失败:', err);
  }
}

// ========== 交互 ==========

function openPage(id: string): void {
  emit('navigate', id);
}

function openSettings(tab: string): void {
  window.dispatchEvent(new CustomEvent('open-settings', { detail: { tab } }));
}

function continueSession(): void {
  if (session.value) emit('open-session', session.value.id);
}

/** 勾选待办：写库成功后刷新聚合（失败只提示，不改本地态） */
async function completeTodo(row: TodoRow): Promise<void> {
  if (row.isCompleted) return;
  try {
    await window.electron.todo.complete(row.id);
    await loadOverview();
  } catch (err: any) {
    console.error('[Dashboard] 完成待办失败:', err);
    errorText.value = '待办状态更新失败：' + (err?.message || '未知错误');
  }
}

/** 切换模块启用状态（仅工具箱卡内使用） */
async function toggleTool(id: string): Promise<void> {
  try {
    const res = await toolboxStore.toggleTool(id);
    if (!res.success) {
      errorText.value = '工具开关失败：' + (res.reason || '未知原因');
      return;
    }
    // 启用状态变化会改变 Agent 可见函数数量
    await loadAgentFnCount();
  } catch (err: any) {
    console.error('[Dashboard] 切换工具失败:', err);
    errorText.value = '工具开关失败：' + (err?.message || '未知错误');
  }
}

/** 交接事项：注入当前对话（复用 ChatWindow 的收件箱注入流程） */
function injectHandoff(item: { id: string; title: string }): void {
  window.dispatchEvent(new CustomEvent('inject-handoff', { detail: { id: item.id, title: item.title } }));
  emit('navigate', 'chat');
}

// ========== 生命周期 ==========

onMounted(async () => {
  // 直接进入仪表盘时父级 App 的加载可能尚未完成，这里补一次（内含 initialized 判定）
  if (!toolboxStore.initialized) {
    try {
      await toolboxStore.loadEnabledStates();
    } catch (err) {
      console.error('[Dashboard] 加载工具启用状态失败:', err);
    }
  }

  await Promise.all([loadOverview(), loadActiveModel(), loadAgentFnCount()]);
  await heartbeatStore.loadState();

  clockTimer = setInterval(() => {
    now.value = new Date();
  }, 30_000);
});

onUnmounted(() => {
  if (clockTimer) {
    clearInterval(clockTimer);
    clockTimer = null;
  }
});
</script>

<template>
  <div class="dashboard-page">
    <div class="shell">
      <!-- 页头：台账日期栏 + 数据摘要（动作全部下放到卡片内） -->
      <header class="page-head">
        <div class="date-block">
          <div class="date-main">
            <span class="date-num">{{ nowDateNum }}</span>
            <span class="date-unit">{{ nowWeekday }}</span>
          </div>
          <div class="date-meta">
            <span class="d1">{{ now.getFullYear() }} 年 第 {{ nowWeekNo }} 周</span>
            <span class="d2">TODAY · {{ nowClock }}</span>
          </div>
        </div>
        <div class="summary">
          <span><span class="k">待办</span> <span class="n">{{ todoOpen }}</span></span>
          <span class="sep"></span>
          <span><span class="k">提醒</span> <span class="n">{{ overview.today.memos.length }}</span></span>
          <span class="sep"></span>
          <span><span class="k">模块</span> <span class="n">{{ enabledToolCount }}</span></span>
        </div>
      </header>

      <!-- 聚合异常提示：单模块失败不影响其它卡片 -->
      <div v-if="errorText" class="error-bar">
        <span>{{ errorText }}</span>
        <button class="link" type="button" @click="loadOverview">重试</button>
      </div>

      <div v-if="!loaded" class="db-loading">正在汇总今日数据…</div>

      <div v-else class="grid">
        <!-- ============ 主栏 ============ -->
        <div class="col-main">

          <!-- 最近对话 · 最近一页会话 -->
          <section class="card enabled current">
            <div class="card-top">
              <span class="mark">Latest Session</span>
              <span class="meta">
                <template v-if="session">#{{ session.id.slice(0, 4).toUpperCase() }} · {{ relTime(session.updatedAt) }}</template>
                <template v-else>无会话</template>
              </span>
            </div>

            <div v-if="session" class="session-body">
              <div class="session-main">
                <div class="session-title" :title="session.title">{{ session.title }}</div>
                <div class="session-desc">
                  {{ session.lastMessage ? session.lastMessage.content : '这个会话还没有消息。' }}
                </div>
                <div class="session-meta">
                  <template v-for="(item, i) in sessionMeta" :key="item">
                    <span class="sp" v-if="i > 0"></span>
                    <span>{{ item }}</span>
                  </template>
                </div>
              </div>
              <span class="icon-plate plate-sm" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M21 12a8 8 0 0 1-8 8H4l2-3a8 8 0 1 1 15-5z" stroke-linejoin="round"/></svg>
              </span>
            </div>

            <div v-else class="empty-block">
              <span class="eb-plate">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M21 12a8 8 0 0 1-8 8H4l2-3a8 8 0 1 1 15-5z" stroke-linejoin="round"/></svg>
              </span>
              <span class="eb-title">还没有对话记录</span>
              <span class="eb-sub">第一次对话会出现在这里，之后可以从这张卡直接续上。</span>
            </div>

            <div class="perf-divider">
              <span class="pf-l">
                <span class="mono">{{ session ? '停在 ' + fmtTime(session.lastMessageAt || session.updatedAt) : '尚未开始' }}</span>
              </span>
              <span class="pf-r">
                <template v-if="session">
                  <button class="btn btn-sm" type="button" @click="emit('new-chat')">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M12 5v14M5 12h14" stroke-linecap="round"/></svg>
                    新对话
                  </button>
                  <button class="btn btn-primary btn-sm" type="button" @click="continueSession">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M5 12h14M13 6l6 6-6 6" stroke-linecap="round" stroke-linejoin="round"/></svg>
                    继续对话
                  </button>
                </template>
                <button v-else class="btn btn-primary btn-sm" type="button" @click="emit('new-chat')">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M12 5v14M5 12h14" stroke-linecap="round"/></svg>
                  开始对话
                </button>
              </span>
            </div>
          </section>

          <!-- 今天 · 今日台账 -->
          <section class="card">
            <div class="card-top">
              <span class="mark">Today Ledger</span>
              <span class="meta">{{ nowFullDate }}</span>
            </div>

            <!-- 两个模块都未启用：整卡禁用态 -->
            <div v-if="todayState === 'disabled'" class="empty-block">
              <span class="eb-plate">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="4" y="5" width="16" height="15" rx="2"/><path d="M8 3v4M16 3v4M4 10h16" stroke-linecap="round"/></svg>
              </span>
              <span class="eb-title">待办与提醒模块都未启用</span>
              <span class="eb-sub">启用待办清单或备忘录后，今天的安排会汇总到这张台账里。</span>
              <span class="eb-action" @click="openSettings('toolbox')">去启用工具</span>
            </div>

            <div v-else class="ledger">
              <!-- 待办栏 -->
              <div class="ledger-pane">
                <div class="pane-head">
                  <span class="pane-label">待办</span>
                  <span class="pane-count"><b>{{ todoDone }}</b>/{{ todoTotal }}</span>
                  <span class="gauge"><i :style="{ width: todoPercent + '%' }"></i></span>
                </div>

                <template v-if="todoEnabled">
                  <div
                    v-for="row in overview.today.todos"
                    :key="row.id"
                    class="todo"
                    :class="{ done: row.isCompleted }"
                  >
                    <span
                      class="box"
                      :class="{ checked: row.isCompleted }"
                      role="checkbox"
                      :aria-checked="row.isCompleted"
                      @click="completeTodo(row)"
                    >
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M5 13l4 4L19 7" stroke-linecap="round" stroke-linejoin="round"/></svg>
                    </span>
                    <span class="todo-text" :title="row.content">{{ row.content }}</span>
                    <span class="todo-meta" :class="row.isCompleted ? '' : dueClass(row.dueDate)">
                      {{ row.isCompleted ? '已完成' : dueLabel(row.dueDate) }}
                    </span>
                  </div>
                  <div v-if="overview.today.todos.length === 0" class="pane-empty">今天没有待办</div>
                </template>

                <div v-else class="lock-note">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16h.01" stroke-linecap="round"/></svg>
                  <span>待办清单模块未启用，这里不会显示待办。</span>
                </div>
              </div>

              <!-- 提醒栏 -->
              <div class="ledger-pane">
                <div class="pane-head">
                  <span class="pane-label">提醒</span>
                  <span class="pane-count">{{ overview.today.memos.length }} 项</span>
                </div>

                <template v-if="memoEnabled">
                  <div v-for="memo in overview.today.memos" :key="memo.id" class="rem">
                    <span class="rem-time" :class="{ late: isRemindOverdue(memo) }">{{ fmtRemindTime(memo.remindAt) }}</span>
                    <div class="rem-main">
                      <div class="rem-title" :title="memo.title">{{ memo.title }}</div>
                      <div class="rem-meta" :class="{ late: isRemindOverdue(memo) }">
                        来自备忘录 · {{ memo.notified ? '已提醒' : isRemindOverdue(memo) ? '已到点未响' : '待提醒' }}
                      </div>
                    </div>
                  </div>
                  <div v-if="overview.today.memos.length === 0" class="pane-empty">没有待响提醒</div>
                  <div class="pane-foot">近 7 天 {{ overview.today.memoWeekCount }} 项 · 已响 {{ overview.today.memoNotifiedCount }} 项</div>
                </template>

                <div v-else class="lock-note">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16h.01" stroke-linecap="round"/></svg>
                  <span>备忘录模块未启用，今天不会有提醒。</span>
                </div>
              </div>
            </div>

            <div class="perf-divider">
              <span class="pf-l mono">
                <template v-if="todayState === 'disabled'">台账未启用</template>
                <template v-else-if="nextReminder">下次提醒 {{ fmtTime(nextReminder.remindAt) }}</template>
                <template v-else>暂无提醒</template>
              </span>
              <span class="pf-r mono">{{ loading ? '同步中' : '同步 ' + nowClock }}</span>
            </div>
          </section>

          <!-- 用户内容资产 · 双列统计单 -->
          <div class="stat-grid">
            <!-- 笔记仓库 -->
            <section class="card">
              <div class="card-top">
                <span class="mark">Note Vault</span>
                <span class="meta">
                  <template v-if="noteVaultEnabled">更新 {{ fmtMonthDay(overview.noteVault.updatedAt) }}</template>
                  <template v-else>未启用</template>
                </span>
              </div>

              <!-- 模块未启用：禁用态 -->
              <div v-if="!noteVaultEnabled" class="empty-block">
                <span class="eb-plate">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z" stroke-linejoin="round"/><path d="M4 19a2 2 0 0 1 2-2h13"/></svg>
                </span>
                <span class="eb-title">笔记仓库未启用</span>
                <span class="eb-sub">启用后即可扫描本地 Obsidian 目录，这里会显示笔记量。</span>
                <span class="eb-action" @click="openSettings('toolbox')">去启用</span>
              </div>

              <div v-else-if="overview.noteVault.noteCount > 0" class="stat-body">
                <div class="drawer">
                  <span v-for="(f, i) in overview.noteVault.folders" :key="f.name" class="d-tab" :title="f.name">
                    <i>{{ pad(i + 1) }}</i>{{ f.name }}
                  </span>
                  <span v-if="overview.noteVault.folderCount > overview.noteVault.folders.length" class="d-tab more">
                    +{{ overview.noteVault.folderCount - overview.noteVault.folders.length }}
                  </span>
                </div>

                <div class="kpi">
                  <span class="kpi-num">{{ fmtNum(overview.noteVault.noteCount) }}</span>
                  <span class="kpi-unit">篇 · <span class="num">{{ noteWordText.num }}</span> {{ noteWordText.unit }}</span>
                  <span class="kpi-side">近 7 天 +{{ overview.noteVault.weekNewCount }}</span>
                </div>

                <div v-if="overview.noteVault.recentNote" class="vault-recent">
                  <span class="vr-date">{{ fmtMonthDay(overview.noteVault.recentNote.updatedAt) }}</span>
                  <span class="vr-title" :title="overview.noteVault.recentNote.title">{{ overview.noteVault.recentNote.title }}</span>
                  <span class="vr-wc">{{ fmtNum(overview.noteVault.recentNote.wordCount) }} 字</span>
                </div>
              </div>

              <div v-else class="empty-block">
                <span class="eb-plate">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z" stroke-linejoin="round"/><path d="M4 19a2 2 0 0 1 2-2h13"/></svg>
                </span>
                <span class="eb-title">还没有笔记</span>
                <span class="eb-sub">在设置里选择 Obsidian 目录，扫描后这里显示笔记量。</span>
                <span class="eb-action" @click="openSettings('vault')">选择目录</span>
              </div>

              <div class="perf-divider">
                <span class="pf-l mono">
                  <template v-if="!noteVaultEnabled">模块未启用</template>
                  <template v-else-if="overview.noteVault.noteCount > 0">本地 Obsidian · 只读扫描</template>
                  <template v-else>未扫描到笔记</template>
                </span>
                <span class="pf-r">
                  <button class="link" type="button" @click="openPage('note-vault')">
                    进入笔记库
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M9 6l6 6-6 6" stroke-linecap="round" stroke-linejoin="round"/></svg>
                  </button>
                </span>
              </div>
            </section>

            <!-- 知识库编目 -->
            <section class="card">
              <div class="card-top">
                <span class="mark">Knowledge Index</span>
                <span class="meta">
                  <template v-if="overview.knowledge.indexedCount > 0">已编目 {{ fmtNum(overview.knowledge.indexedCount) }}</template>
                  <template v-else>未编目</template>
                </span>
              </div>

              <div v-if="overview.knowledge.noteCount > 0" class="stat-body">
                <div class="kpi">
                  <span class="kpi-num">{{ fmtNum(overview.knowledge.indexedCount) }}</span>
                  <span class="kpi-unit">篇已编目</span>
                  <span class="kpi-side">{{ kbPercent }}%</span>
                </div>

                <!-- 20 格编目覆盖量规 -->
                <div class="cells" aria-hidden="true">
                  <i v-for="(on, i) in kbCells" :key="i" :class="{ on }"></i>
                </div>

                <div class="stat-rows">
                  <div class="sr-row"><span class="k">已编目 · 可被检索</span><span class="v">{{ fmtNum(overview.knowledge.indexedCount) }}</span></div>
                  <div class="sr-row"><span class="k">未编目</span><span class="v">{{ fmtNum(kbUnindexed) }}</span></div>
                  <div class="sr-row"><span class="k">覆盖目录</span><span class="v">{{ overview.knowledge.coveredFolders }} / {{ overview.knowledge.folderCount }}</span></div>
                </div>
              </div>

              <div v-else class="empty-block">
                <span class="eb-plate">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M4 7h16M4 12h16M4 17h10" stroke-linecap="round"/><circle cx="18.5" cy="17" r="1.6"/></svg>
                </span>
                <span class="eb-title">还没有编目</span>
                <span class="eb-sub">把笔记加入知识库并建立索引，Agent 才能检索它们。</span>
                <span class="eb-action" @click="openPage('knowledge')">建立索引</span>
              </div>

              <div class="perf-divider">
                <span class="pf-l mono">
                  <template v-if="overview.knowledge.noteCount > 0">仅已编目内容可被 Agent 引用</template>
                  <template v-else>索引为空</template>
                </span>
                <span class="pf-r">
                  <button class="link" type="button" @click="openPage('knowledge')">
                    进入知识库
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M9 6l6 6-6 6" stroke-linecap="round" stroke-linejoin="round"/></svg>
                  </button>
                </span>
              </div>
            </section>
          </div>

          <!-- 工具箱 · 功能件列表 -->
          <section class="card">
            <div class="kit-head">
              <span class="icon-plate plate-sm">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M14.7 6.3a4 4 0 0 0 5 5L11 20l-2.5-2.5L17.2 8.8a4 4 0 0 1-2.5-2.5z" stroke-linejoin="round"/><path d="M4 20l3-3" stroke-linecap="round"/></svg>
              </span>
              <div class="kh-main">
                <div class="kit-title">工具箱</div>
                <div class="kit-meta">{{ allTools.length }} 个工具 · {{ toolCategoryCount }} 个分类</div>
              </div>
              <div class="kit-count">{{ enabledToolCount }}<small> / {{ allTools.length }}</small></div>
            </div>

            <div class="kit-gauge"><i :style="{ width: toolGauge + '%' }"></i></div>

            <div v-if="allTools.length > 0" class="kit-rows">
              <div
                v-for="tool in visibleTools"
                :key="tool.id"
                class="kit-row"
                :class="{ off: !isToolEnabled(tool.id) }"
              >
                <span class="icon-plate plate-sm">
                  <component :is="resolveIcon(tool.sidebar?.icon || '')" :size="16" :stroke-width="1.6" />
                </span>
                <div class="kr-main">
                  <div class="kit-name" :title="tool.name">{{ tool.name }}</div>
                  <div class="kit-sub">{{ CATEGORY_LABEL[tool.category] || tool.category }} · v{{ tool.version }}</div>
                </div>
                <span
                  class="switch"
                  :class="{ on: isToolEnabled(tool.id) }"
                  role="switch"
                  :aria-checked="isToolEnabled(tool.id)"
                  :title="`${tool.name}：${isToolEnabled(tool.id) ? '已启用' : '未启用'}`"
                  @click="toggleTool(tool.id)"
                ></span>
              </div>

              <div v-if="otherToolCount > 0" class="kit-row">
                <span class="icon-plate plate-sm">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="12" cy="12" r="3"/><circle cx="12" cy="12" r="9"/></svg>
                </span>
                <div class="kr-main">
                  <div class="kit-name">另有 {{ otherToolCount }} 个工具</div>
                  <div class="kit-sub">在工具箱中统一管理</div>
                </div>
                <button class="link" type="button" @click="openSettings('toolbox')">
                  管理
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M9 6l6 6-6 6" stroke-linecap="round" stroke-linejoin="round"/></svg>
                </button>
              </div>
            </div>

            <div v-else class="empty-block">
              <span class="eb-plate">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M14.7 6.3a4 4 0 0 0 5 5L11 20l-2.5-2.5L17.2 8.8a4 4 0 0 1-2.5-2.5z" stroke-linejoin="round"/><path d="M4 20l3-3" stroke-linecap="round"/></svg>
              </span>
              <span class="eb-title">还没有启用任何工具</span>
              <span class="eb-sub">工具决定 Agent 能做什么，按需启动即可。</span>
              <span class="eb-action" @click="openSettings('toolbox')">去启用工具</span>
            </div>

            <div class="perf-divider">
              <span class="pf-l mono">Agent 函数 {{ agentFnCount }} 个</span>
              <span class="pf-r">
                <button class="link" type="button" @click="openSettings('toolbox')">
                  管理工具
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M9 6l6 6-6 6" stroke-linecap="round" stroke-linejoin="round"/></svg>
                </button>
              </span>
            </div>
          </section>

          <!-- 最近活动 · 流水台账（近 3 天） -->
          <section class="card grow">
            <div class="card-top">
              <span class="mark">Activity Log</span>
              <span class="meta">
                <template v-if="overview.activity.length > 0">近 3 天 · {{ overview.activity.length }} 条</template>
                <template v-else>暂无记录</template>
              </span>
            </div>

            <div v-if="overview.activity.length > 0" class="log">
              <div v-for="(row, i) in overview.activity" :key="row.at + i" class="log-row" :class="{ mark: i === 0 }">
                <span class="log-time">{{ fmtLogTime(row.at) }}</span>
                <span class="log-dot" :class="row.source === 'memory' ? 'mem' : row.source === 'task' ? 'task' : ''"></span>
                <span class="log-text" :title="row.text">{{ row.text }}</span>
                <span class="log-src">{{ row.source }}</span>
              </div>
            </div>

            <div v-else class="empty-block">
              <span class="eb-plate">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2" stroke-linecap="round"/></svg>
              </span>
              <span class="eb-title">近 3 天没有活动</span>
              <span class="eb-sub">对话、记忆写入、任务执行都会按时间落在这里。</span>
            </div>

            <div class="perf-divider">
              <span class="pf-l mono">来自 conversations / memory_logs / task_logs</span>
              <span class="pf-r mono">实时汇总</span>
            </div>
          </section>

        </div>

        <!-- ============ 侧栏 ============ -->
        <div class="col-side">

          <!-- 当前人格 · 工牌 -->
          <section class="card enabled">
            <div class="card-top accent">
              <span class="cord" aria-hidden="true"></span>
              <span class="mark">Staff Badge</span>
              <span class="meta">KIKO-01</span>
            </div>

            <div class="staff-badge">
              <div class="badge-photo" :title="overview.personality?.name || 'Kiko'">
                <span class="badge-emoji">{{ overview.personality?.avatar || '🤖' }}</span>
              </div>
              <div class="badge-main">
                <div class="badge-name">
                  <span :title="overview.personality?.name">{{ overview.personality?.name || '未配置人格' }}</span>
                  <span class="stamp">在岗</span>
                </div>
                <div class="badge-desc">{{ overview.personality?.description || '当前人格没有填写说明。' }}</div>
                <div class="badge-params">
                  <div class="bp"><span class="k">模型</span><span class="v" :title="activeModel">{{ activeModel }}</span></div>
                  <div class="bp"><span class="k">温度</span><span class="v">{{ (overview.personality?.temperature || 0).toFixed(2) }}</span></div>
                  <div class="bp"><span class="k">提示词</span><span class="v">{{ fmtNum(overview.personality?.promptChars || 0) }} 字</span></div>
                </div>
              </div>
            </div>

            <div class="perf-divider">
              <span class="pf-l mono">TEMP {{ (overview.personality?.temperature || 0).toFixed(2) }} · PROMPT {{ fmtNum(overview.personality?.promptChars || 0) }}</span>
              <span class="pf-r">
                <button class="link" type="button" @click="openSettings('profiles')">
                  切换人格
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M9 6l6 6-6 6" stroke-linecap="round" stroke-linejoin="round"/></svg>
                </button>
              </span>
            </div>
          </section>

          <!-- Agent 交接收件箱 -->
          <section class="card">
            <div class="card-top">
              <span class="mark">Handoff Inbox</span>
              <span class="meta">
                <template v-if="overview.handoffs.pendingCount > 0">{{ overview.handoffs.pendingCount }} 待接续</template>
                <template v-else>空</template>
              </span>
            </div>

            <div v-if="overview.handoffs.pendingCount > 0" class="stat-body">
              <div class="kpi">
                <span class="kpi-num">{{ overview.handoffs.pendingCount }}</span>
                <span class="kpi-unit">条待接续</span>
                <span class="kpi-side">近 7 天 {{ overview.handoffs.weekTotal }} · 已注入 {{ overview.handoffs.weekInjected }}</span>
              </div>
              <div class="stat-rows clickable">
                <div
                  v-for="item in overview.handoffs.items"
                  :key="item.id"
                  class="sr-row"
                  title="点击进入对话处理这条接续"
                  @click="injectHandoff(item)"
                >
                  <span class="k" :title="item.title">{{ item.title }}</span>
                  <span class="v">{{ fmtLogTime(item.createdAt) }}</span>
                </div>
              </div>
            </div>

            <div v-else class="empty-block">
              <span class="eb-plate">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M4 13l2-7h12l2 7v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z" stroke-linejoin="round"/><path d="M4 13h4l1 2h6l1-2h4" stroke-linejoin="round"/></svg>
              </span>
              <span class="eb-title">没有待接续事项</span>
              <span class="eb-sub">心跳或定时任务产出需要你接手的内容时，会先落到这里。</span>
            </div>

            <div class="perf-divider">
              <span class="pf-l mono">{{ overview.handoffs.pendingCount > 0 ? '来自心跳 · 定时任务' : '收件箱为空' }}</span>
              <span class="pf-r">
                <button class="link" type="button" @click="openPage('chat')">
                  进入对话
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M9 6l6 6-6 6" stroke-linecap="round" stroke-linejoin="round"/></svg>
                </button>
              </span>
            </div>
          </section>

          <!-- 心跳 · 监护条 -->
          <section class="card">
            <div class="card-top">
              <span class="mark">Pulse Monitor</span>
              <span class="meta">
                <template v-if="heartbeatRunning"><span class="lamp" aria-hidden="true"></span>运行中</template>
                <template v-else>未运行</template>
              </span>
            </div>

            <div v-if="heartbeatRunning" class="monitor">
              <div class="monitor-print">
                <span><b>HR</b>{{ heartbeatElapsed }}</span>
                <span class="sep"></span>
                <span><b>NEXT</b>{{ fmtTime(overview.heartbeat.nextAt) }}</span>
                <span class="sep"></span>
                <span><b>TODAY</b>{{ overview.heartbeat.todayTriggers }}/{{ overview.heartbeat.dailyLimit || '—' }}</span>
              </div>
              <div class="monitor-strip">
                <svg viewBox="0 0 300 44" preserveAspectRatio="none" aria-hidden="true">
                  <defs>
                    <pattern id="hbGrid" width="12" height="10" patternUnits="userSpaceOnUse">
                      <path class="g" d="M12 0H0V10"/>
                    </pattern>
                  </defs>
                  <rect width="300" height="44" fill="url(#hbGrid)"/>
                  <path class="wave" d="M0 26H34L38 26L42 12L47 34L52 26H86L90 26L94 22L98 26H140L144 26L148 9L153 36L158 26H196L200 26L204 21L208 26H252L256 26L260 13L265 33L270 26H300"/>
                </svg>
              </div>
              <div class="phase">
                <span v-for="(label, i) in ['休眠', '思考', '执行', '休息']" :key="label" :class="{ on: heartbeatPhase === i }">
                  {{ label }}
                </span>
              </div>
            </div>

            <div v-else class="empty-block">
              <span class="eb-plate">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M3 12h4l2-5 3 10 2-5h7" stroke-linecap="round" stroke-linejoin="round"/></svg>
              </span>
              <span class="eb-title">{{ heartbeatEnabled ? '心跳未运行' : '心跳模块未启用' }}</span>
              <span class="eb-sub">开启后 Agent 会按规则自主思考，产出需要你接手的部分会进收件箱。</span>
              <span class="eb-action" @click="openPage('heartbeat')">{{ heartbeatEnabled ? '前往心跳设置' : '去启用' }}</span>
            </div>

            <div class="perf-divider">
              <span class="pf-l mono">
                <template v-if="heartbeatRunning">上次 {{ fmtTime(overview.heartbeat.lastAt) }}<template v-if="overview.heartbeat.quietStart"> · 窗口 {{ overview.heartbeat.quietStart }}–{{ overview.heartbeat.quietEnd }}</template></template>
                <template v-else>未配置节律</template>
              </span>
              <span class="pf-r">
                <button class="link" type="button" @click="openPage('heartbeat')">
                  心跳设置
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M9 6l6 6-6 6" stroke-linecap="round" stroke-linejoin="round"/></svg>
                </button>
              </span>
            </div>
          </section>

          <!-- 定时任务 · 班次表 -->
          <section class="card">
            <div class="card-top">
              <span class="mark">Timetable</span>
              <span class="meta">
                <template v-if="schedulerEnabled">{{ overview.scheduler.enabledCount }} 项待执行</template>
                <template v-else>未启用</template>
              </span>
            </div>

            <template v-if="schedulerEnabled && overview.scheduler.tasks.length > 0">
              <div>
                <div class="clock" aria-hidden="true">
                  <span class="track"></span>
                  <span class="tk" style="left:0;transform:none">00</span>
                  <span class="tk" style="left:25%">06</span>
                  <span class="tk" style="left:50%">12</span>
                  <span class="tk" style="left:75%">18</span>
                  <span v-for="(stop, i) in clockStops" :key="'s' + i" class="stop" :style="{ left: stop.left + '%' }"></span>
                  <span class="now" :style="{ left: nowLeft + '%' }"></span>
                </div>

                <div class="duty">
                  <div
                    v-for="(task, i) in dutyRows"
                    :key="task.id"
                    class="duty-row"
                    :class="{ next: task.id === nextDutyId && task.isEnabled, off: !task.isEnabled }"
                  >
                    <span class="duty-time">{{ fmtTime(task.nextRunAt) }}</span>
                    <span class="duty-id">T-{{ pad(i + 1) }}</span>
                    <span class="duty-name" :title="task.title">{{ task.title }}</span>
                    <span v-if="!task.isEnabled" class="duty-stamp">停开</span>
                    <span v-else-if="task.id === nextDutyId" class="duty-tag">下一班</span>
                    <span v-else class="duty-tag">{{ FREQ_LABEL[task.frequency] || '单次' }}</span>
                  </div>
                </div>
              </div>
            </template>

            <div v-else class="empty-block">
              <span class="eb-plate">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2" stroke-linecap="round"/></svg>
              </span>
              <span class="eb-title">{{ schedulerEnabled ? '还没有排班' : '定时任务模块未启用' }}</span>
              <span class="eb-sub">按时间重复执行的任务会在这里排班，失败会立刻标出来。</span>
              <span class="eb-action" @click="openPage('scheduler')">{{ schedulerEnabled ? '新建任务' : '去启用' }}</span>
            </div>

            <div class="perf-divider">
              <span class="pf-l mono">
                <template v-if="schedulerEnabled">今日 成功 {{ overview.scheduler.todaySuccess }} · <span :class="{ bad: overview.scheduler.todayError > 0 }">失败 {{ overview.scheduler.todayError }}</span></template>
                <template v-else>无班次</template>
              </span>
              <span class="pf-r">
                <button class="link" type="button" @click="openPage('scheduler')">
                  定时任务
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M9 6l6 6-6 6" stroke-linecap="round" stroke-linejoin="round"/></svg>
                </button>
              </span>
            </div>
          </section>

          <!-- 长期记忆 · 盘点单 -->
          <section class="card">
            <div class="card-top">
              <span class="mark">Memory Inventory</span>
              <span class="meta">
                <template v-if="memoryEnabled">盘点 {{ nowClock }}</template>
                <template v-else>未启用</template>
              </span>
            </div>

            <div v-if="!memoryEnabled" class="empty-block">
              <span class="eb-plate">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M12 3a7 7 0 0 1 7 7c0 2.4-1.2 3.9-2.3 5.2-.9 1-1.7 1.8-1.7 3.3h-6c0-1.5-.8-2.3-1.7-3.3C6.2 13.9 5 12.4 5 10a7 7 0 0 1 7-7z" stroke-linejoin="round"/><path d="M10 21h4" stroke-linecap="round"/></svg>
              </span>
              <span class="eb-title">长期记忆未启用</span>
              <span class="eb-sub">启用后 Agent 会自动提炼事实、偏好与项目上下文。</span>
              <span class="eb-action" @click="openSettings('toolbox')">去启用</span>
            </div>

            <div v-else-if="memoryTotal > 0" class="inv">
              <div class="inv-total">
                <span class="inv-num">{{ fmtNum(memoryTotal) }}</span>
                <span class="inv-unit">条馆藏</span>
                <span class="inv-trend">30D +{{ memoryTrend }}%</span>
              </div>

              <div class="seg" aria-hidden="true">
                <i
                  v-for="seg in memorySegments"
                  :key="seg.label"
                  :class="seg.cls"
                  :style="{ width: seg.segWidth + '%' }"
                ></i>
              </div>

              <div class="inv-rows">
                <div v-for="seg in memorySegments" :key="'row-' + seg.label" class="inv-row">
                  <span class="sw" :class="seg.cls"></span>
                  <span class="nm">{{ seg.label }}</span>
                  <span class="mini"><i :class="seg.cls" :style="{ width: seg.miniWidth + '%' }"></i></span>
                  <span class="ct">{{ seg.count }}</span>
                  <span class="pc">{{ seg.percent }}%</span>
                </div>
              </div>
            </div>

            <div v-else class="empty-block">
              <span class="eb-plate">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M12 3a7 7 0 0 1 7 7c0 2.4-1.2 3.9-2.3 5.2-.9 1-1.7 1.8-1.7 3.3h-6c0-1.5-.8-2.3-1.7-3.3C6.2 13.9 5 12.4 5 10a7 7 0 0 1 7-7z" stroke-linejoin="round"/><path d="M10 21h4" stroke-linecap="round"/></svg>
              </span>
              <span class="eb-title">记忆还是空的</span>
              <span class="eb-sub">多聊几次，Agent 会自动提炼事实、偏好与项目上下文。</span>
            </div>

            <div class="perf-divider">
              <span class="pf-l mono">
                <template v-if="memoryEnabled">活跃 {{ overview.memory.activeCount }} 条参与检索</template>
                <template v-else>模块未启用</template>
              </span>
              <span class="pf-r">
                <button class="link" type="button" @click="openPage('memory')">
                  进入记忆库
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M9 6l6 6-6 6" stroke-linecap="round" stroke-linejoin="round"/></svg>
                </button>
              </span>
            </div>
          </section>

        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* ============================================================
   仪表盘样式（遵循 docs/design-system.md）
   - 仅使用 src/style.css 令牌，不写颜色字面量
   - 卡片语言：mono 顶栏 + 点阵图标牌 + mono 元信息 + 打孔撕线页脚
   - hover 只改描边/底色；每屏至多一处实心强调（人格工牌顶栏 + 主行动按钮）
   - 数字一律 mono + tabular-nums，最小字号 10px
   ============================================================ */

.dashboard-page {
  height: 100%;
  overflow-y: auto;
  overflow-x: hidden;
  /* 顶部 38px 为 TitleBar 让位（App 已给左右 28px 留白） */
  padding: 38px 0 0;
  color: var(--text);
  /* 滚动条不在此覆盖：沿用 style.css 全局规范（8px · --track-off · 胶囊 ·
     hover 提亮），与长期记忆等模块保持一致 */
}

.shell {
  max-width: 1200px;
  margin: 0 auto;
  padding: 22px 0 40px;
}

/* ========== 页头 ========== */
.page-head {
  display: flex;
  align-items: flex-end;
  gap: 16px;
  margin-bottom: 16px;
  flex-wrap: wrap;
}
.date-block {
  display: flex;
  align-items: flex-end;
  gap: 12px;
}
.date-main {
  display: flex;
  align-items: baseline;
  gap: 6px;
  line-height: 1;
}
.date-num {
  font-family: var(--mono);
  font-size: 34px;
  font-weight: 600;
  letter-spacing: -0.03em;
  font-variant-numeric: tabular-nums;
}
.date-unit {
  font-family: var(--mono);
  font-size: var(--fs-md);
  color: var(--text-3);
  letter-spacing: 0.04em;
}
.date-meta {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding-bottom: 3px;
  border-left: 1px solid var(--border);
  padding-left: 12px;
}
.date-meta .d1 {
  font-size: var(--fs-sm);
  color: var(--text-2);
}
.date-meta .d2 {
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-3);
  letter-spacing: 0.06em;
}
.summary {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-bottom: 5px;
  font-size: var(--fs-sm);
  color: var(--text-2);
}
.summary .sep {
  width: 1px;
  height: 11px;
  background: var(--border);
  display: block;
}
.summary .k {
  color: var(--text-3);
}
.summary .n {
  font-family: var(--mono);
  font-variant-numeric: tabular-nums;
  color: var(--text);
}

.error-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 12px;
  padding: 8px 12px;
  border: 1px solid var(--danger-soft);
  border-radius: var(--r-sm);
  background: var(--danger-soft);
  color: var(--danger);
  font-size: var(--fs-sm);
}
.error-bar .link {
  color: var(--danger);
}

.db-loading {
  padding: 64px 0;
  text-align: center;
  color: var(--text-3);
  font-size: var(--fs-sm);
}

/* ========== 栅格 ========== */
.grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 336px;
  gap: 16px;
  align-items: start;
}
@media (max-width: 1120px) {
  .grid {
    grid-template-columns: 1fr;
  }
}
.col-main,
.col-side {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}

/* ========== 卡片底座 ========== */
.card {
  display: flex;
  flex-direction: column;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  box-shadow: var(--shadow-1);
  overflow: hidden;
}
/* hover 只加深描边，不位移不放大 */
.card:hover {
  border-color: var(--text-3);
}
.card.grow {
  flex: 1;
}
/* 强调态只覆盖两个撕线局部变量 */
.card.enabled {
  --perf-line: rgba(var(--accent-rgb), 0.45);
  --perf-ring: rgba(var(--accent-rgb), 0.7);
}

/* ========== 卡片顶栏 ========== */
.card-top {
  position: relative;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 32px;
  flex: none;
  padding: 0 12px;
  background: var(--panel-2);
  border-bottom: 1px solid var(--border-soft);
  font-family: var(--mono);
  font-size: 10.5px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--text-3);
}
.card-top .mark {
  color: var(--text-2);
  font-weight: 500;
  white-space: nowrap;
}
.card-top .meta {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 8px;
  font-family: var(--mono);
  font-size: 10.5px;
  letter-spacing: 0.04em;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
  text-transform: none;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
/* 挂绳孔：圆心压在卡片上描边线，外层半圆被 overflow:hidden 裁掉 */
.card-top .cord {
  position: absolute;
  left: 50%;
  top: -5px;
  margin-left: -5px;
  width: 10px;
  height: 10px;
  border-radius: 99px;
  background: var(--bg);
  border: 1px solid rgba(255, 255, 255, 0.55);
}
/* 在岗/当前态：整条实心强调顶栏（全屏仅人格工牌一处） */
.card-top.accent {
  background: var(--accent);
  border-bottom-color: var(--accent);
  color: rgba(255, 255, 255, 0.78);
}
.card-top.accent .mark {
  color: #fff;
}
.card-top.accent .meta {
  color: rgba(255, 255, 255, 0.78);
}
.card-top.accent .cord {
  border-color: rgba(255, 255, 255, 0.65);
}

/* ========== 点阵图标牌（复用全局 .icon-plate，仅覆盖尺寸） ========== */
.plate-sm {
  width: 34px;
  height: 34px;
  border-radius: 9px;
  position: relative;
}
.plate-sm :deep(svg) {
  width: 16px;
  height: 16px;
}

/* ========== 按钮 ========== */
.btn {
  height: 34px;
  padding: 0 14px;
  border-radius: var(--r-sm);
  border: 1px solid var(--border);
  background: var(--panel);
  color: var(--text-2);
  font-size: var(--fs-sm);
  font-family: var(--sans);
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  white-space: nowrap;
}
.btn:hover {
  border-color: var(--text-3);
  color: var(--text);
}
.btn svg {
  width: 14px;
  height: 14px;
  stroke-width: 1.7;
}
.btn-primary {
  background: var(--accent);
  border-color: var(--accent);
  color: #fff;
  font-weight: 500;
}
.btn-primary:hover {
  background: var(--accent-hover);
  border-color: var(--accent-hover);
  color: #fff;
}
.btn-sm {
  height: 28px;
  padding: 0 11px;
  font-size: 10.5px;
  gap: 5px;
}
.btn-sm svg {
  width: 12px;
  height: 12px;
}

/* 文字型轻操作 */
.link {
  font-size: var(--fs-xs);
  color: var(--text-3);
  cursor: pointer;
  background: none;
  border: 0;
  font-family: var(--sans);
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 0;
}
.link:hover {
  color: var(--accent);
}
.link svg {
  width: 11px;
  height: 11px;
  stroke-width: 1.9;
}

/* ========== 撕线页脚：结构来自全局 .perf-divider，这里补字号与局部色 ========== */
.perf-divider {
  font-size: var(--fs-xs);
  color: var(--text-3);
  flex: none;
  margin-top: auto;
}
.perf-divider .pf-l {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.perf-divider .pf-r {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}
.perf-divider .mono {
  font-family: var(--mono);
  font-variant-numeric: tabular-nums;
}
.perf-divider .bad {
  color: var(--danger);
}

/* ========== 最近对话 ========== */
.session-body {
  display: flex;
  gap: 12px;
  padding: 13px 14px;
  align-items: flex-start;
}
.session-main {
  min-width: 0;
  flex: 1;
}
.session-title {
  font-size: 15px;
  font-weight: 600;
  line-height: 1.3;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.session-desc {
  margin-top: 4px;
  font-size: var(--fs-base);
  color: var(--text-2);
  line-height: 1.55;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.session-meta {
  margin-top: 8px;
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}
.session-meta .sp {
  width: 1px;
  height: 9px;
  background: var(--border);
  display: block;
  flex: none;
}

/* ========== 双列统计单 ========== */
.stat-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
  align-items: stretch;
}
@media (max-width: 860px) {
  .stat-grid {
    grid-template-columns: 1fr;
  }
}
.stat-grid .card {
  height: 100%;
}
.stat-body {
  padding: 12px 14px 13px;
  display: flex;
  flex-direction: column;
  gap: 9px;
}
.kpi {
  display: flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
}
.kpi-num {
  font-family: var(--mono);
  font-size: var(--fs-2xl);
  font-weight: 600;
  letter-spacing: -0.03em;
  line-height: 1;
  font-variant-numeric: tabular-nums;
}
.kpi-unit {
  font-size: 10.5px;
  color: var(--text-3);
  line-height: 1.4;
  white-space: nowrap;
}
.kpi-unit .num {
  font-family: var(--mono);
  font-variant-numeric: tabular-nums;
  color: var(--text-2);
  font-weight: 500;
}
.kpi-side {
  margin-left: auto;
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.stat-rows {
  display: flex;
  flex-direction: column;
  gap: 5px;
  border-top: 1px dashed var(--border-soft);
  padding-top: 8px;
}
.sr-row {
  display: flex;
  align-items: center;
  font-size: 10.5px;
}
.sr-row .k {
  color: var(--text-3);
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sr-row .v {
  font-family: var(--mono);
  font-variant-numeric: tabular-nums;
  color: var(--text-2);
  flex: none;
  margin-left: 8px;
}
.stat-rows.clickable .sr-row {
  cursor: pointer;
  border-radius: 4px;
  padding: 2px 4px;
  margin: 0 -4px;
}
.stat-rows.clickable .sr-row:hover {
  background: var(--hover);
}
.stat-rows.clickable .sr-row:hover .k {
  color: var(--text);
}
.stat-rows.clickable .sr-row:hover .v {
  color: var(--accent);
}

/* 抽屉标签 + 索引卡 */
.drawer {
  display: flex;
  gap: 4px;
  border-bottom: 1px solid var(--border-soft);
  overflow: hidden;
}
.d-tab {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
  padding: 2px 7px 3px 5px;
  border: 1px solid var(--border-soft);
  border-bottom: 0;
  border-radius: 4px 4px 0 0;
  background: var(--panel-2);
  font-size: 10.5px;
  color: var(--text-2);
  white-space: nowrap;
  max-width: 96px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.d-tab i {
  font-family: var(--mono);
  font-style: normal;
  font-size: 10px;
  color: var(--text-3);
}
.d-tab.more {
  font-family: var(--mono);
  color: var(--text-3);
  padding: 2px 6px 3px;
}
.vault-recent {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 9px;
  border: 1px solid var(--border-soft);
  border-radius: var(--r-sm);
  background: var(--panel-2);
}
.vr-date {
  flex: none;
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text-3);
  letter-spacing: 0.02em;
}
.vr-title {
  flex: 1;
  min-width: 0;
  font-size: 10.5px;
  color: var(--text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vr-wc {
  flex: none;
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}

/* 20 格编目量规 */
.cells {
  display: grid;
  grid-template-columns: repeat(20, 1fr);
  gap: 2px;
  height: 9px;
}
.cells i {
  display: block;
  height: 100%;
  border-radius: 1px;
  border: 1px dashed color-mix(in srgb, var(--text-3) 55%, transparent);
}
.cells i.on {
  background: rgba(var(--accent-rgb), 0.82);
  border: 1px solid rgba(var(--accent-rgb), 0.82);
}

/* ========== 今日台账 ========== */
.ledger {
  display: grid;
  grid-template-columns: 1.15fr 1fr;
  min-height: 0;
}
@media (max-width: 760px) {
  .ledger {
    grid-template-columns: 1fr;
  }
}
.ledger-pane {
  padding: 13px 14px 14px;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.ledger-pane + .ledger-pane {
  border-left: 1px solid var(--border-soft);
}
@media (max-width: 760px) {
  .ledger-pane + .ledger-pane {
    border-left: 0;
    border-top: 1px solid var(--border-soft);
  }
}
.pane-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 9px;
}
.pane-label {
  font-family: var(--mono);
  font-size: 10.5px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--text-3);
}
.pane-count {
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}
.pane-count b {
  color: var(--text);
  font-weight: 600;
}
.gauge {
  height: 3px;
  border-radius: 99px;
  background: var(--border-soft);
  overflow: hidden;
  flex: 1;
  min-width: 36px;
}
.gauge > i {
  display: block;
  height: 100%;
  border-radius: 99px;
  background: var(--accent);
  transition: width 0.6s cubic-bezier(0.16, 1, 0.3, 1);
}

/* 待办行：印刷式勾选框，勾上只加笔迹不做实心 */
.todo {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 6px 0;
  border-bottom: 1px dashed var(--border-soft);
}
.todo:last-child {
  border-bottom: 0;
}
.box {
  width: 15px;
  height: 15px;
  flex: none;
  border: 1.5px solid var(--border);
  border-radius: 3px;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  color: transparent;
}
.box svg {
  width: 10px;
  height: 10px;
  stroke-width: 2.6;
}
.box.checked {
  border-color: var(--text-3);
  color: var(--text-2);
}
.todo-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--fs-base);
  color: var(--text);
}
.todo.done .todo-text {
  color: var(--text-3);
  text-decoration: line-through;
  text-decoration-color: var(--border);
}
.todo-meta {
  margin-left: auto;
  flex: none;
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.02em;
}
.todo-meta.late {
  color: var(--danger);
}
.todo-meta.today {
  color: var(--warn);
}
.pane-empty {
  padding: 10px 0 2px;
  font-size: 10.5px;
  color: var(--text-3);
}

/* 提醒行：mono 时刻 + 竖线刻度 */
.rem {
  display: flex;
  gap: 9px;
  padding: 5px 0;
}
.rem-time {
  flex: none;
  width: 38px;
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
  padding-top: 3px;
  letter-spacing: -0.02em;
}
.rem-time.late {
  color: var(--danger);
}
.rem-main {
  min-width: 0;
  border-left: 1px solid var(--border-soft);
  padding-left: 9px;
}
.rem-title {
  font-size: var(--fs-base);
  color: var(--text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rem-meta {
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-3);
  margin-top: 1px;
  letter-spacing: 0.02em;
}
.rem-meta.late {
  color: var(--danger);
}
.pane-foot {
  margin-top: auto;
  padding-top: 10px;
  border-top: 1px dashed var(--border-soft);
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.02em;
}

/* 未启用说明 */
.lock-note {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 9px 11px;
  margin-top: 2px;
  border: 1px dashed var(--border);
  border-radius: var(--r-sm);
  font-size: 10.5px;
  color: var(--text-3);
  line-height: 1.55;
}
.lock-note svg {
  width: 12px;
  height: 12px;
  flex: none;
  margin-top: 1px;
  stroke-width: 1.8;
}

/* ========== 活动流水 ========== */
.log {
  padding: 6px 14px 10px;
}
.log-row {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 7px 0;
  border-bottom: 1px dashed var(--border-soft);
}
.log-row:last-child {
  border-bottom: 0;
}
.log-time {
  flex: none;
  width: 48px;
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.02em;
  white-space: nowrap;
}
.log-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  flex: none;
  background: var(--text-3);
}
.log-dot.mem {
  background: var(--accent);
}
.log-dot.task {
  background: var(--ok);
}
.log-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--fs-base);
  color: var(--text-2);
  flex: 1;
}
.log-row.mark .log-text {
  color: var(--text);
}
.log-src {
  flex: none;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.06em;
  color: var(--text-3);
  text-transform: uppercase;
}

/* ========== 人格工牌 ========== */
/* 注意：容器不能叫 .badge —— 全局 components.css 里 .badge 是强调计数胶囊 */
.staff-badge {
  padding: 13px 13px 12px;
  display: flex;
  gap: 12px;
  align-items: flex-start;
}
/* 证件相框：与设置页人格配置同构（点阵底纹 + 圆角方块 + 22px emoji） */
.badge-photo {
  position: relative;
  flex: none;
  width: 58px;
  height: 70px;
  border-radius: 10px;
  overflow: hidden;
  background: var(--panel);
  border: 1px solid rgba(var(--accent-rgb), 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
}
/* 点阵底纹：伪元素 + 透明度，亮暗主题通吃 */
.badge-photo::before {
  content: '';
  position: absolute;
  inset: 0;
  color: var(--text-2);
  opacity: 0.18;
  background-image: radial-gradient(currentColor 1px, transparent 1px);
  background-size: 8px 8px;
}
.badge-emoji {
  position: relative;
  font-size: 22px;
  line-height: 1;
}
.badge-main {
  min-width: 0;
  flex: 1;
}
.badge-name {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 15px;
  font-weight: 600;
}
.badge-name span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* 在岗章：实线框表示已生效 */
.stamp {
  flex: none;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.08em;
  color: var(--accent);
  border: 1px solid rgba(var(--accent-rgb), 0.5);
  border-radius: 3px;
  padding: 0 4px;
  line-height: 1.5;
}
.badge-desc {
  font-size: 10.5px;
  color: var(--text-3);
  margin-top: 3px;
  line-height: 1.5;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.badge-params {
  margin-top: 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.bp {
  display: flex;
  align-items: center;
  font-size: 10.5px;
}
.bp .k {
  color: var(--text-3);
  width: 52px;
  flex: none;
}
.bp .v {
  color: var(--text-2);
  font-family: var(--mono);
  font-variant-numeric: tabular-nums;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ========== 心跳监护条 ========== */
.lamp {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex: none;
  background: var(--ok);
  box-shadow: 0 0 0 3px var(--ok-soft);
  animation: kikoPulse 2.6s ease-in-out infinite;
}
@keyframes kikoPulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.4; }
}
@media (prefers-reduced-motion: reduce) {
  .lamp { animation: none; }
}
.monitor {
  padding: 10px 12px 9px;
}
.monitor-print {
  display: flex;
  align-items: center;
  gap: 7px;
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text-3);
  letter-spacing: 0.02em;
  margin-bottom: 6px;
  font-variant-numeric: tabular-nums;
}
.monitor-print b {
  color: var(--text-2);
  font-weight: 600;
  margin-right: 2px;
}
.monitor-print .sep {
  width: 1px;
  height: 8px;
  background: var(--border);
  flex: none;
}
.monitor-strip {
  position: relative;
  height: 44px;
  border: 1px solid var(--border-soft);
  border-radius: var(--r-sm);
  overflow: hidden;
  background: var(--panel-2);
}
.monitor-strip svg {
  display: block;
  width: 100%;
  height: 100%;
}
.monitor-strip .g {
  fill: none;
  stroke: var(--border-soft);
  stroke-width: 1;
}
.monitor-strip .wave {
  fill: none;
  stroke: var(--text-2);
  stroke-width: 1.2;
  stroke-linejoin: round;
  stroke-linecap: round;
}
.phase {
  display: flex;
  margin-top: 8px;
}
.phase span {
  flex: 1;
  position: relative;
  padding-top: 7px;
  text-align: center;
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text-3);
  letter-spacing: 0.02em;
}
.phase span::before {
  content: "";
  position: absolute;
  top: 0;
  left: 1px;
  right: 1px;
  height: 1px;
  background: var(--border-soft);
}
.phase span.on {
  color: var(--accent);
}
.phase span.on::before {
  height: 2px;
  background: var(--accent);
}

/* ========== 定时任务时刻盘 ========== */
.clock {
  position: relative;
  height: 44px;
  margin: 11px 12px 0;
}
.clock .track {
  position: absolute;
  left: 0;
  right: 0;
  top: 19px;
  height: 1px;
  background: var(--border);
}
.clock .tk {
  position: absolute;
  top: 24px;
  transform: translateX(-50%);
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text-3);
  letter-spacing: 0.02em;
  font-variant-numeric: tabular-nums;
}
.clock .stop {
  position: absolute;
  top: 15px;
  width: 1px;
  height: 9px;
  background: var(--text-2);
}
.clock .now {
  position: absolute;
  top: 7px;
  width: 1px;
  height: 17px;
  background: var(--accent);
}
.clock .now::before {
  content: "NOW";
  position: absolute;
  top: -11px;
  left: -9px;
  font-family: var(--mono);
  font-size: 10px;
  color: var(--accent);
  letter-spacing: 0.04em;
}
.duty {
  border-top: 1px solid var(--border-soft);
  margin-top: 10px;
}
.duty-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  border-bottom: 1px dashed var(--border-soft);
  font-size: 10.5px;
}
.duty-row:last-child {
  border-bottom: 0;
}
.duty-time {
  flex: none;
  width: 34px;
  font-family: var(--mono);
  font-size: 13px;
  color: var(--text);
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.02em;
}
.duty-id {
  flex: none;
  width: 28px;
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text-3);
}
.duty-name {
  flex: 1;
  min-width: 0;
  color: var(--text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.duty-tag {
  flex: none;
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text-3);
}
.duty-row.next {
  background: var(--accent-soft);
  box-shadow: inset 2px 0 0 var(--accent);
}
.duty-row.next .duty-time {
  color: var(--accent);
}
.duty-row.off .duty-name {
  color: var(--text-3);
}
.duty-row.off .duty-time {
  color: var(--text-3);
  text-decoration: line-through;
  text-decoration-color: var(--border);
}
.duty-stamp {
  flex: none;
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text-3);
  border: 1px dashed var(--border);
  border-radius: 3px;
  padding: 0 4px;
  line-height: 1.6;
}

/* ========== 长期记忆盘点 ========== */
.inv {
  padding: 12px 13px 13px;
}
.inv-total {
  display: flex;
  align-items: baseline;
  gap: 6px;
}
.inv-num {
  font-family: var(--mono);
  font-size: var(--fs-2xl);
  font-weight: 600;
  letter-spacing: -0.03em;
  line-height: 1;
  font-variant-numeric: tabular-nums;
}
.inv-unit {
  font-size: 10.5px;
  color: var(--text-3);
}
.inv-trend {
  margin-left: auto;
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--ok);
}
.seg {
  display: flex;
  height: 6px;
  border-radius: 99px;
  overflow: hidden;
  background: var(--border-soft);
  margin-top: 10px;
  gap: 1px;
}
.seg i {
  display: block;
  height: 100%;
}
/* 同一强调色按索引取梯度，避免彩虹 */
.seg .s1 { background: rgba(var(--accent-rgb), 1); }
.seg .s2 { background: rgba(var(--accent-rgb), 0.68); }
.seg .s3 { background: rgba(var(--accent-rgb), 0.42); }
.seg .s4 { background: rgba(var(--accent-rgb), 0.22); }
.inv-rows {
  margin-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.inv-row {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 10.5px;
}
.inv-row .sw {
  width: 7px;
  height: 7px;
  border-radius: 2px;
  flex: none;
}
.inv-row .sw.s1 { background: rgba(var(--accent-rgb), 1); }
.inv-row .sw.s2 { background: rgba(var(--accent-rgb), 0.68); }
.inv-row .sw.s3 { background: rgba(var(--accent-rgb), 0.42); }
.inv-row .sw.s4 { background: rgba(var(--accent-rgb), 0.22); }
.inv-row .nm {
  color: var(--text-2);
  flex: none;
  width: 34px;
}
.inv-row .mini {
  flex: 1;
  height: 3px;
  border-radius: 99px;
  background: var(--border-soft);
  overflow: hidden;
  min-width: 20px;
}
.inv-row .mini > i {
  display: block;
  height: 100%;
  border-radius: 99px;
}
.inv-row .mini > i.s1 { background: rgba(var(--accent-rgb), 1); }
.inv-row .mini > i.s2 { background: rgba(var(--accent-rgb), 0.68); }
.inv-row .mini > i.s3 { background: rgba(var(--accent-rgb), 0.42); }
.inv-row .mini > i.s4 { background: rgba(var(--accent-rgb), 0.22); }
.inv-row .ct {
  font-family: var(--mono);
  font-variant-numeric: tabular-nums;
  color: var(--text);
  flex: none;
  width: 34px;
  text-align: right;
}
.inv-row .pc {
  font-family: var(--mono);
  font-variant-numeric: tabular-nums;
  color: var(--text-3);
  flex: none;
  width: 34px;
  text-align: right;
}

/* ========== 工具箱 ========== */
.kit-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 13px 0;
}
.kit-head .kh-main {
  min-width: 0;
  flex: 1;
}
.kit-title {
  font-size: 15px;
  font-weight: 600;
  line-height: 1.2;
}
.kit-meta {
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-3);
  margin-top: 2px;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.02em;
}
.kit-count {
  flex: none;
  font-family: var(--mono);
  font-size: var(--fs-lg);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.02em;
}
.kit-count small {
  font-size: 10.5px;
  color: var(--text-3);
  font-weight: 400;
}
.kit-gauge {
  margin: 9px 13px 0;
  height: 3px;
  border-radius: 99px;
  background: var(--border-soft);
  overflow: hidden;
}
.kit-gauge > i {
  display: block;
  height: 100%;
  border-radius: 99px;
  background: var(--accent);
}
.kit-rows {
  padding: 8px 13px 10px;
  display: grid;
  grid-template-columns: 1fr 1fr;
  column-gap: 26px;
  row-gap: 0;
}
@media (max-width: 820px) {
  .kit-rows {
    grid-template-columns: 1fr;
  }
}
.kit-row {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 7px 0;
  border-bottom: 1px dashed var(--border-soft);
}
.kit-row:nth-last-child(-n + 2) {
  border-bottom: 0;
}
.kit-row .kr-main {
  min-width: 0;
  flex: 1;
}
.kit-name {
  font-size: var(--fs-base);
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.kit-sub {
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text-3);
  letter-spacing: 0.02em;
  margin-top: 1px;
}
.kit-row.off .kit-name {
  color: var(--text-2);
}
.kit-row.off .icon-plate {
  opacity: 0.55;
}

/* 开关（32×18，结构为 span） */
.switch {
  width: 32px;
  height: 18px;
  border-radius: 99px;
  background: var(--track-off);
  cursor: pointer;
  position: relative;
  display: inline-block;
  flex: none;
  transition: background 0.15s;
}
.switch::after {
  content: "";
  position: absolute;
  top: 2px;
  left: 2px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.15);
  transition: transform 0.15s;
}
.switch.on {
  background: var(--accent);
}
.switch.on::after {
  transform: translateX(14px);
}

/* ========== 空态块 ========== */
.empty-block {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 24px 16px;
  text-align: center;
}
.empty-block .eb-plate {
  width: 34px;
  height: 34px;
  border-radius: 9px;
  background: var(--panel-2);
  border: 1px solid var(--border-soft);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-3);
  margin-bottom: 2px;
}
.empty-block .eb-plate svg {
  width: 16px;
  height: 16px;
  stroke-width: 1.6;
}
.empty-block .eb-title {
  font-size: var(--fs-base);
  color: var(--text-2);
}
.empty-block .eb-sub {
  font-size: 10.5px;
  color: var(--text-3);
  max-width: 230px;
  line-height: 1.55;
}
.empty-block .eb-action {
  margin-top: 5px;
  font-size: 10.5px;
  color: var(--accent);
  cursor: pointer;
  border: 1px solid rgba(var(--accent-rgb), 0.38);
  background: var(--accent-soft);
  border-radius: 99px;
  padding: 3px 11px;
  font-family: var(--sans);
}

/* ========== 窄窗兜底（窗口最小 800px） ========== */
@media (max-width: 900px) {
  .shell {
    padding: 18px 0 32px;
  }
  .date-num {
    font-size: 28px;
  }
}
</style>
