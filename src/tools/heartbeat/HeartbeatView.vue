<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed, watch } from 'vue';
import { useHeartbeatStore } from './HeartbeatStore';
import type { HeartbeatRule, HeartbeatLog, MentalModel, HeartbeatTemplate } from './types';
import { useModalA11y } from '../../composables/useModalA11y';
// 复用 Task Workspace 的 MarkdownText 组件渲染 Agent 输出：
// 自带 markdown-it 实例（html:false 防 XSS）+ 全套排版样式 + 渲染失败兜底，零重复配置
import MarkdownText from '../../components/task-workspace/widgets/MarkdownText.vue';

/** 预置范式模板（内联定义，避免 Rollup tree-shaking 裁剪独立模块导出） */
const HEARTBEAT_TEMPLATES: HeartbeatTemplate[] = [
  {
    id: 'tmpl-patrol',
    name: '日常巡检',
    description: '定期检查待办/邮件/备忘，有变化时通知用户',
    purpose: 'patrol',
    defaultTrigger: { interval: 600000, quietHours: { start: '23:00', end: '07:00' }, maxDailyTriggers: 10 },
    defaultActions: [
      { type: 'think', instruction: '检查所有待办和备忘的到期情况，以及是否有未读邮件', priority: 'normal' },
      { type: 'notify', instruction: '如果有到期事项或重要邮件，通知用户', priority: 'high' },
    ],
    defaultMentalUnit: { enabled: true, iterationInterval: 10, portraitCapacity: 5, notifyOnIteration: true },
    defaultExecMode: 'away',
  },
  {
    id: 'tmpl-growth',
    name: '自我成长',
    description: 'Agent 回顾近期执行结果，反思行为模式，规划改进方向',
    purpose: 'growth',
    defaultTrigger: { interval: 1800000, quietHours: { start: '23:00', end: '07:00' }, maxDailyTriggers: 5 },
    defaultActions: [
      { type: 'reflect', instruction: '回顾最近执行的心跳结果，分析哪些行动有效、哪些无效或重复', priority: 'normal' },
      { type: 'think', instruction: '基于反思结果，思考如何优化行为策略，避免重复无效操作', priority: 'normal' },
      { type: 'notify', instruction: '将反思结论和改进建议告知用户，征询是否采纳', priority: 'high' },
    ],
    defaultMentalUnit: { enabled: true, iterationInterval: 5, portraitCapacity: 7, notifyOnIteration: true },
    defaultExecMode: 'stationed',
  },
  {
    id: 'tmpl-proactive',
    name: '主动建议',
    description: 'Agent 分析当前状态，主动向用户提出下一步行动建议',
    purpose: 'proactive',
    defaultTrigger: { interval: 600000, quietHours: { start: '22:00', end: '08:00' }, maxDailyTriggers: 10 },
    defaultActions: [
      { type: 'think', instruction: '查询当前待办、日程、邮件等状态，分析用户当前最需要关注的事项', priority: 'normal' },
      { type: 'notify', instruction: '基于分析结果，向用户提出1-3条具体的下一步行动建议，等待用户确认', priority: 'high' },
    ],
    defaultMentalUnit: { enabled: true, iterationInterval: 8, portraitCapacity: 5, notifyOnIteration: false },
    defaultExecMode: 'stationed',
  },
  {
    id: 'tmpl-maintenance',
    name: '系统维护',
    description: '定期对记忆进行反思和归档维护',
    purpose: 'maintenance',
    defaultTrigger: { interval: 3600000, quietHours: { start: '23:00', end: '07:00' }, maxDailyTriggers: 5 },
    defaultActions: [
      { type: 'reflect', instruction: '对活跃记忆进行反思，检查是否有需要归档或更新的记忆', priority: 'low' },
      { type: 'execute', instruction: '执行必要的记忆归档操作', priority: 'low' },
    ],
    defaultMentalUnit: { enabled: false, iterationInterval: 10, portraitCapacity: 5, notifyOnIteration: false },
    defaultExecMode: 'away',
  },
];

const store = useHeartbeatStore();

// ── 本地 UI 状态 ──
const activeTab = ref<'overview' | 'rules' | 'logs' | 'mental'>('overview');
const showRuleEditor = ref(false);
/** U-1: 规则编辑弹窗 a11y 增强（焦点陷阱/Esc/焦点转移） */
const showRuleEditorModalRef = ref<HTMLElement | null>(null);
const { modalAttrs: showRuleEditorModalAttrs } = useModalA11y(showRuleEditor, showRuleEditorModalRef, () => { showRuleEditor.value = false; });
const editingRule = ref<HeartbeatRule | null>(null);
const showLogDetail = ref(false);
/** U-1: 日志详情弹窗 a11y 增强 */
const showLogDetailModalRef = ref<HTMLElement | null>(null);
const { modalAttrs: showLogDetailModalAttrs } = useModalA11y(showLogDetail, showLogDetailModalRef, () => { showLogDetail.value = false; });
const logDetailData = ref<any>(null);
const showMentalDetail = ref(false);
/** U-1: 心智模型详情弹窗 a11y 增强 */
const showMentalDetailModalRef = ref<HTMLElement | null>(null);
const { modalAttrs: showMentalDetailModalAttrs } = useModalA11y(showMentalDetail, showMentalDetailModalRef, () => { showMentalDetail.value = false; });
const mentalDetailRuleId = ref<string>('');

// ── 规则效果反馈模态窗 ──
const showFeedbackModal = ref(false);
/** U-1: 反馈弹窗 a11y 增强 */
const showFeedbackModalRef = ref<HTMLElement | null>(null);
const { modalAttrs: showFeedbackModalAttrs } = useModalA11y(showFeedbackModal, showFeedbackModalRef, () => { showFeedbackModal.value = false; });
const feedbackRuleId = ref<string>('');
const feedbackRuleName = ref<string>('');
const feedbackText = ref('');

// ── 模板列表（从 types.ts 获取） ──
const templates = HEARTBEAT_TEMPLATES;

// ── 规则编辑表单 ──
const formName = ref('');
const formDescription = ref('');
const formTemplateId = ref('');
const formInterval = ref(600000);
const formQuietStart = ref('');
const formQuietEnd = ref('');
const formMaxDailyTriggers = ref(0);
const formExecMode = ref<'stationed' | 'away'>('stationed');
const formMentalEnabled = ref(false);
const formIterationInterval = ref(10);
const formPortraitCapacity = ref(5);
const formNotifyOnIteration = ref(true);
const formUseCustomModel = ref(false);
const formModelProvider = ref('');
const formModelName = ref('');
const formModelTemperature = ref(0.7);
const formModelMaxTokens = ref(2000);
const formActions = ref<{ type: string; instruction: string }[]>([
  { type: 'think', instruction: '' },
]);
// 行动列表的稳定 key（与 formActions 并行维护），避免 splice 后 index 错位导致输入串号
let _actionKeyCounter = 0;
/** 生成下一个行动项稳定 key */
function nextActionKey(): number {
  return ++_actionKeyCounter;
}
const formActionKeys = ref<number[]>([nextActionKey()]);

// ── 可用模型列表 ──
const availableModels = ref<{ provider_id: string | null; provider_name: string | null; models: string[] }>({
  provider_id: null, provider_name: null, models: [],
});

// ── 日志筛选 ──
const logStatusFilter = ref('');
const logRuleFilter = ref('');
const logStartDate = ref('');
const logEndDate = ref('');

// ── 心智迭代中状态 ──
const mentalIterating = ref(false);

// ── Toast 通知 ──
const showToast = ref(false);
const toastMessage = ref('');
const toastType = ref<'success' | 'error' | 'info'>('success');
let toastTimeout: ReturnType<typeof setTimeout> | null = null;

function notify(message: string, type: 'success' | 'error' | 'info' = 'success') {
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

// ── 自定义确认弹窗（替代浏览器原生 confirm） ──
const showConfirm = ref(false);
/** U-1: 确认弹窗 a11y 增强 */
const showConfirmModalRef = ref<HTMLElement | null>(null);
const { modalAttrs: showConfirmModalAttrs } = useModalA11y(showConfirm, showConfirmModalRef, () => handleConfirm(false));
const confirmTitle = ref('');
const confirmMessage = ref('');
const confirmDanger = ref(false);
let confirmResolve: ((value: boolean) => void) | null = null;

function showConfirmDialog(message: string, title: string = '确认操作', danger: boolean = false): Promise<boolean> {
  confirmTitle.value = title;
  confirmMessage.value = message;
  confirmDanger.value = danger;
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

// ── 日志批量操作：归档旧日志 / 清理归档 ──
const archiving = ref(false);
const cleaning = ref(false);

async function handleArchiveLogs() {
  if (archiving.value) return;
  archiving.value = true;
  try {
    const result = await store.archiveLogs();
    // 用当前过滤条件重新加载，避免丢失筛选状态
    await applyLogFilters();
    if (result.archived === 0 && result.deleted === 0) {
      notify('没有需要归档的旧日志（7天前/30天前）', 'info');
    } else {
      const parts: string[] = [];
      if (result.archived > 0) parts.push(`归档 ${result.archived} 条`);
      if (result.deleted > 0) parts.push(`删除 ${result.deleted} 条`);
      notify(parts.join('，'), 'success');
    }
  } catch (e) {
    console.error('[HeartbeatView] archiveLogs failed:', e);
    notify('归档失败，请查看控制台', 'error');
  } finally {
    archiving.value = false;
  }
}

async function handleCleanupArchived() {
  if (cleaning.value) return;
  // 先确认
  const ok = await showConfirmDialog(
    '将永久删除所有已归档日志，此操作不可撤销。是否继续？',
    '清理归档',
    true
  );
  if (!ok) return;
  cleaning.value = true;
  try {
    const result = await store.cleanupArchivedLogs();
    if (result.deleted === 0) {
      notify('没有已归档的日志可清理', 'info');
    } else {
      notify(`已清理 ${result.deleted} 条归档日志`, 'success');
    }
  } catch (e) {
    console.error('[HeartbeatView] cleanupArchivedLogs failed:', e);
    notify('清理失败，请查看控制台', 'error');
  } finally {
    cleaning.value = false;
  }
}

// ── 单条日志归档/删除 ──
const operatingLogId = ref<string | null>(null);

async function handleArchiveLog(log: any) {
  if (operatingLogId.value) return;
  operatingLogId.value = log.id;
  try {
    await store.archiveLog(log.id);
    notify('日志已归档', 'success');
  } catch (e) {
    console.error('[HeartbeatView] archiveLog failed:', e);
    notify('归档失败', 'error');
  } finally {
    operatingLogId.value = null;
  }
}

async function handleDeleteLog(log: any) {
  if (operatingLogId.value) return;
  const ok = await showConfirmDialog(
    `确定删除这条日志吗？（${formatTime(log.createdAt)} · ${log.ruleName}）\n此操作不可撤销。`,
    '删除日志',
    true
  );
  if (!ok) return;
  operatingLogId.value = log.id;
  try {
    await store.deleteLog(log.id);
    notify('日志已删除', 'success');
  } catch (e) {
    console.error('[HeartbeatView] deleteLog failed:', e);
    notify('删除失败', 'error');
  } finally {
    operatingLogId.value = null;
  }
}

// ── 计算属性 ──
const phaseLabel = computed(() => {
  const labels: Record<string, string> = {
    sleeping: '休眠中', thinking: '思考中', acting: '执行中', resting: '休息中',
  };
  return labels[store.state.phase] || '未知';
});

/** 阶段色映射（令牌语义化：休眠=中性灰 / 思考=info蓝 / 执行=warn琥珀 / 休息=ok绿） */
const phaseColor = computed(() => {
  const colors: Record<string, string> = {
    sleeping: 'var(--text-3)', thinking: 'var(--info)', acting: 'var(--warn)', resting: 'var(--ok)',
  };
  return colors[store.state.phase] || 'var(--text-3)';
});

/**
 * 心跳频率（次/小时）
 *
 * 聚合「当前执行模式下所有启用规则」的触发频率 = Σ(60 / 间隔分钟)，
 * 与调度器过滤口径一致（只执行 execMode 匹配当前全局模式的规则）。
 * 旧实现只取第一条启用规则、按 BPM（每分钟次）保留 1 位小数，
 * 导致 30 分钟及更长的间隔一律显示 0。
 */
const heartbeatRate = computed(() => {
  const globalMode = store.state.globalExecMode;
  const rules = store.enabledRules.filter(
    r => r.execMode === globalMode && r.trigger.interval > 0
  );
  if (rules.length === 0) return 0;
  return rules.reduce((sum, r) => sum + 60 / (r.trigger.interval / 60000), 0);
});

/** 频率展示文案：≥1 次/时保留 1 位小数；<1（如 24 小时间隔）保留 2 位，避免显示成 0 */
const heartbeatRateText = computed(() => {
  const v = heartbeatRate.value;
  if (v <= 0) return '0';
  return v >= 1 ? v.toFixed(1) : v.toFixed(2);
});

/** 当前活跃规则模型（监护条 MODEL 打印块；无启用规则时明确显示未配置） */
const activeRuleModel = computed(() => {
  const rule = store.enabledRules.length > 0 ? store.enabledRules[0] : null;
  if (!rule) return '—';
  return rule.modelConfig?.model || 'default';
});

/** 模型来源说明（系统默认 / 独立模型 / 未配置） */
const activeRuleModelHint = computed(() => {
  if (activeRuleModel.value === '—') return '未配置';
  return activeRuleModel.value === 'default' ? '系统默认' : '独立模型';
});

/** 根据筛选条件过滤日志（本地二次过滤，主要依赖服务端筛选） */
const filteredLogs = computed(() => {
  let list = store.logs;
  if (logStatusFilter.value) {
    list = list.filter(l => l.status === logStatusFilter.value);
  }
  if (logRuleFilter.value) {
    list = list.filter(l => l.ruleId === logRuleFilter.value);
  }
  return list;
});

/** 应用日志筛选（重新请求服务端数据） */
async function applyLogFilters() {
  await store.loadLogs(true, {
    rule_id: logRuleFilter.value || undefined,
    status: logStatusFilter.value || undefined,
    start_date: logStartDate.value || undefined,
    end_date: logEndDate.value || undefined,
  });
}

/** 当前心智详情 */
const mentalDetailModel = computed(() => {
  if (!mentalDetailRuleId.value) return null;
  return store.mentalModels[mentalDetailRuleId.value] || null;
});

const intervalOptions = [
  { label: '5 分钟', value: 300000 },
  { label: '10 分钟', value: 600000 },
  { label: '30 分钟', value: 1800000 },
  { label: '1 小时', value: 3600000 },
  { label: '2 小时', value: 7200000 },
  { label: '6 小时', value: 21600000 },
  { label: '12 小时', value: 43200000 },
  { label: '24 小时', value: 86400000 },
];

const actionTypeLabels: Record<string, string> = {
  think: '思考', notify: '通知', execute: '执行', reflect: '反思',
};

// ── 格式化工具 ──
function formatTime(dateStr: string | null): string {
  if (!dateStr) return '-';
  try {
    const d = new Date(dateStr);
    return d.toLocaleString('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch { return dateStr; }
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatInterval(ms: number): string {
  const min = Math.floor(ms / 60000);
  if (min < 60) return `${min} 分钟`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} 小时`;
  return `${Math.floor(hr / 24)} 天`;
}

/* ══════════════════════════════════════════════════════════════
   监护仪视图派生数据（不改数据契约，只把真实字段换算成图形）
   - 24h 节拍轨：interval / quietHours / maxDailyTriggers → 节拍点与安静带
   - 方格纸波形：store.wavePoints（0~1 活跃度）→ SVG 折线
   - 记录纸卷：logs 按天分段
   - NEXT 倒计时：nextHeartbeatAt 与当前时刻的差值（1s 心跳刷新）
   ══════════════════════════════════════════════════════════════ */

/** 当前执行模式下会被调度的启用规则（与「心率」聚合口径一致） */
const activeRhythms = computed(() =>
  store.enabledRules.filter(r => r.execMode === store.state.globalExecMode)
);

/** 一条规则都没有：监护条与页头数据归零（原型空态） */
const noRules = computed(() => store.rules.length === 0);

/** 相位刻度（四态是真实枚举） */
const PHASES = [
  { key: 'sleeping', label: '休眠', title: '休眠：等待下一次触发' },
  { key: 'thinking', label: '思考', title: '思考：模型推理中' },
  { key: 'acting', label: '执行', title: '执行：调用工具中' },
  { key: 'resting', label: '休息', title: '休息：本次执行收尾' },
] as const;

/** 分钟 → 24h 轨道百分比（1440 分钟为满宽） */
function minToPct(minutes: number): number {
  return (minutes / 1440) * 100;
}

/** 'HH:MM' → 当日分钟数 */
function timeToMin(text: string): number {
  const [h, m] = String(text).split(':');
  return (Number(h) || 0) * 60 + (Number(m) || 0);
}

/** 分钟数 → 'HH:MM'（节拍点悬停提示用） */
function minToClock(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** 24h 节拍轨几何（纯计算结果，模板只负责摆放） */
interface RailGeometry {
  /** 安静带：跨夜时拆成两段（00:00–结束 / 开始–24:00） */
  quietBands: { left: number; width: number }[];
  /** 安静时段文案（挂在活跃窗口中央，避免压在两段安静带上） */
  quietLabel: { left: number; text: string } | null;
  /** 节拍点：落在每格中点，读起来像一次「跳动」 */
  ticks: { left: number; title: string }[];
  /** 活跃窗口内可容纳的节拍数（已受日上限约束） */
  beatCount: number;
}

const EMPTY_RAIL: RailGeometry = { quietBands: [], quietLabel: null, ticks: [], beatCount: 0 };

/**
 * 把一条规则的触发条件换算成节拍轨几何。
 * 节拍数 = 活跃窗口可容纳的间隔数，再受 maxDailyTriggers 约束（与调度器口径一致）。
 */
function buildRail(rule: HeartbeatRule): RailGeometry {
  // 间隔按分钟计，异常值（0/负数）兜底成 10 分钟，避免除零
  const intervalMin = Math.max(rule.trigger.interval / 60000, 1);
  const maxDaily = rule.trigger.maxDailyTriggers || 0;
  let activeStart = 0;
  let activeEnd = 1440;
  const quietBands: { left: number; width: number }[] = [];
  let quietLabel: { left: number; text: string } | null = null;

  const quiet = rule.trigger.quietHours;
  if (quiet && quiet.start && quiet.end && quiet.start !== quiet.end) {
    const qStart = timeToMin(quiet.start);
    const qEnd = timeToMin(quiet.end);
    if (qEnd > qStart) {
      // 同日安静带：活跃窗口从安静结束到 24:00 之前
      quietBands.push({ left: minToPct(qStart), width: minToPct(qEnd - qStart) });
      activeStart = qEnd;
    } else {
      // 跨夜安静带：拆成 00:00–qEnd 与 qStart–24:00 两段
      quietBands.push({ left: minToPct(0), width: minToPct(qEnd) });
      quietBands.push({ left: minToPct(qStart), width: minToPct(1440 - qStart) });
      activeStart = qEnd;
      activeEnd = qStart;
    }
    quietLabel = {
      left: minToPct((activeStart + activeEnd) / 2),
      text: `安静 ${quiet.start}–${quiet.end}`,
    };
  }

  let beatCount = Math.floor((activeEnd - activeStart) / intervalMin);
  if (maxDaily > 0) beatCount = Math.min(beatCount, maxDaily);
  beatCount = Math.max(0, Math.min(beatCount, 40));

  const step = (activeEnd - activeStart) / Math.max(beatCount, 1);
  const ticks: { left: number; title: string }[] = [];
  for (let i = 0; i < beatCount; i++) {
    const minute = activeStart + step * i + step / 2;
    ticks.push({ left: minToPct(minute), title: `预计 ${minToClock(minute)} 触发` });
  }

  return { quietBands, quietLabel, ticks, beatCount };
}

/** 规则 id → 节拍轨几何（概览与规则页共用同一份计算） */
const railMap = computed<Record<string, RailGeometry>>(() => {
  const map: Record<string, RailGeometry> = {};
  for (const rule of store.rules) map[rule.id] = buildRail(rule);
  return map;
});

/** 取某条规则的节拍轨（规则未加载完时给空几何，模板无需判空） */
function railOf(rule: HeartbeatRule): RailGeometry {
  return railMap.value[rule.id] || EMPTY_RAIL;
}

/** 监护条波形点（value 0~1 映射到基线 76 上方 46px 以内） */
const mappedWave = computed<{ x: number; y: number }[]>(() => {
  const pts = store.wavePoints;
  if (pts.length < 2) return [];
  const lastIndex = pts.length - 1;
  return pts.map((p, i) => ({
    x: (i / lastIndex) * 1000,
    y: 76 - Math.max(0, Math.min(1, p.value)) * 46,
  }));
});

/** 全段波形折线（方格纸上的历史走纸痕迹） */
const wavePolyline = computed(() =>
  mappedWave.value.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')
);

/** 尾部高亮折线（最近 12 个点，对应「当前笔尖」） */
const waveLivePolyline = computed(() =>
  mappedWave.value.slice(-12).map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')
);

/** 笔尖横坐标（无波形时停在纸尾） */
const penX = computed(() =>
  mappedWave.value.length ? mappedWave.value[mappedWave.value.length - 1].x : 1000
);

/** 笔尖纵坐标（无波形时停在基线） */
const penY = computed(() =>
  mappedWave.value.length ? mappedWave.value[mappedWave.value.length - 1].y : 76
);

/** 当前时刻（1s 刷新，只服务 NEXT 倒计时文案） */
const nowMs = ref(Date.now());
let nowTimer: ReturnType<typeof setInterval> | null = null;

/** 距下次触发的倒计时：'3分41秒后' / '即将触发' / '无排程' */
const nextInText = computed(() => {
  const next = store.state.nextHeartbeatAt;
  if (!next) return '无排程';
  const diff = new Date(next).getTime() - nowMs.value;
  if (Number.isNaN(diff)) return '—';
  if (diff <= 0) return '即将触发';
  const total = Math.floor(diff / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h} 小时 ${m} 分后` : `${m} 分 ${s} 秒后`;
});

/** 距下次触发的剩余时长（mono 格式 '03:41'，超过 1 小时给 'hh:mm:ss'） */
const nextRemain = computed(() => {
  const next = store.state.nextHeartbeatAt;
  if (!next) return '—';
  const diff = new Date(next).getTime() - nowMs.value;
  if (Number.isNaN(diff) || diff <= 0) return '—';
  const total = Math.floor(diff / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
});

/** 记录纸时刻栏：HH:MM:SS（日志行/思考流共用） */
function formatClock(dateStr: string | null): string {
  if (!dateStr) return '—';
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return '—';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** 卡片元信息：MM/DD HH:MM（上次触发 / 上次迭代） */
function formatShort(dateStr: string | null | undefined): string {
  if (!dateStr) return '未触发';
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return '未触发';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 概览/最近心跳专用：HH:MM（监护条的 NEXT 打印块也用） */
function formatHM(dateStr: string | null): string {
  if (!dateStr) return '—';
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return '—';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 安静时段文案（未配置时明说，不用空白占位） */
function quietRange(rule: HeartbeatRule): string {
  const quiet = rule.trigger.quietHours;
  return quiet ? `${quiet.start}–${quiet.end}` : '未设置';
}

/** 日志行的 token / 跳过说明（纸卷第二列右侧台账） */
function logMetaText(log: HeartbeatLog): string {
  if (log.tokenUsage) return `${log.tokenUsage.input} → ${log.tokenUsage.output} tok`;
  if (log.status === 'skipped') return '跳过原因';
  if (log.status === 'idle') return '未执行';
  return '—';
}

/** 页签定义（顺序即导航顺序） */
const TABS = [
  { key: 'overview', label: '概览' },
  { key: 'rules', label: '规则' },
  { key: 'logs', label: '日志' },
  { key: 'mental', label: '心智' },
] as const;

/** 自我画像四维（key 与 MentalModel 字段一一对应） */
const PORTRAIT_DIMS = [
  { key: 'strengths', label: '擅长' },
  { key: 'weaknesses', label: '不擅长' },
  { key: 'userPreferences', label: '用户偏好' },
  { key: 'behaviorPatterns', label: '行为模式' },
] as const;

/** 行为准则三维 */
const GUIDELINE_DIMS = [
  { key: 'shouldDo', label: '应该做' },
  { key: 'shouldNotDo', label: '不应该做' },
  { key: 'caveats', label: '注意' },
] as const;

/** 心智模型某维度的条目（模型未加载时给空数组，模板无需判空） */
function portraitItems(ruleId: string, key: keyof MentalModel['selfPortrait']): string[] {
  return store.mentalModels[ruleId]?.selfPortrait[key] || [];
}

/** 行为准则某维度的条目 */
function guidelineItems(ruleId: string, key: keyof MentalModel['behavioralGuidelines']): string[] {
  return store.mentalModels[ruleId]?.behavioralGuidelines[key] || [];
}

/** 成长轨迹（版本脊按倒序展示由模板决定） */
function growthOf(ruleId: string): MentalModel['growthLog'] {
  return store.mentalModels[ruleId]?.growthLog || [];
}

/** 记录纸分段头：MM/DD 周X */
function formatDayLabel(dateStr: string): string {
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return '未知日期';
  const pad = (n: number) => String(n).padStart(2, '0');
  const week = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()];
  return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${week}`;
}

/** 判断日志是否属于今天（分段头 TODAY 标记） */
function isTodayDate(dateStr: string): boolean {
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return false;
  const now = new Date();
  return d.getFullYear() === now.getFullYear()
    && d.getMonth() === now.getMonth()
    && d.getDate() === now.getDate();
}

/** 状态符号（记录纸/最近心跳共用） */
const LOG_MARK: Record<string, string> = { success: '✓', failed: '✕', skipped: '→', idle: '—' };
/** 状态符号色（ok / fail / skip / idle） */
const LOG_MARK_CLASS: Record<string, string> = {
  success: 'ok', failed: 'fail', skipped: 'skip', idle: 'idle',
};
/** 状态中文名 */
const LOG_STATUS_LABEL: Record<string, string> = {
  success: '成功', failed: '失败', skipped: '跳过', idle: '空闲',
};

/** 一行摘要：优先思考内容；失败/跳过/空闲回落到原因，避免出现「无输出」这类空话 */
function logSummary(log: HeartbeatLog): string {
  if (log.status === 'skipped' || log.status === 'idle') {
    return log.skipReason || (log.status === 'skipped' ? '本次跳过' : '空闲未执行');
  }
  const text = (log.thinking || '').replace(/\s+/g, ' ').trim();
  if (text) return text;
  return log.skipReason || (log.status === 'failed' ? '本次执行失败' : '无输出');
}

/** 记录纸按天分段（保持日志原有倒序，不重新排序） */
interface LogDayGroup {
  key: string;
  label: string;
  today: boolean;
  logs: HeartbeatLog[];
}

const logDayGroups = computed<LogDayGroup[]>(() => {
  const groups: LogDayGroup[] = [];
  const index: Record<string, LogDayGroup> = {};
  for (const log of filteredLogs.value) {
    const d = new Date(log.createdAt);
    const key = Number.isNaN(d.getTime())
      ? 'unknown'
      : `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
    if (!index[key]) {
      index[key] = {
        key,
        label: Number.isNaN(d.getTime()) ? '未知日期' : formatDayLabel(log.createdAt),
        today: isTodayDate(log.createdAt),
        logs: [],
      };
      groups.push(index[key]);
    }
    index[key].logs.push(log);
  }
  return groups;
});

/** 当前筛选结果的状态构成（记录纸工具条右侧台账） */
const logStatusCounts = computed(() => {
  const counts = { success: 0, skipped: 0, failed: 0, idle: 0 };
  for (const log of filteredLogs.value) {
    if (log.status in counts) counts[log.status]++;
  }
  return counts;
});

/** 最近心跳（概览右栏取最近 6 条） */
const recentBeats = computed(() => store.logs.slice(0, 6));

/** 思考流展示序：最新在上（store 里是最旧在前） */
const streamRows = computed(() => store.thoughtStream.slice(-20).reverse());

/** 思考流 role 文案（type → 中文标签） */
const STREAM_ROLE: Record<string, { label: string; cls: string }> = {
  thinking: { label: '思考', cls: 'think' },
  tool_call: { label: '工具', cls: 'tool' },
  tool_result: { label: '结果', cls: 'result' },
  content: { label: '输出', cls: 'content' },
  reflect: { label: '反思', cls: 'reflect' },
  error: { label: '错误', cls: 'error' },
};

/** 思考流时间戳（ms 数值 → HH:MM:SS） */
function formatStreamTime(ts: number): string {
  return formatClock(new Date(ts).toISOString());
}

/** 心智详情弹窗对应的规则（用于画像容量等配置项） */
const mentalDetailRule = computed(() =>
  store.rules.find(r => r.id === mentalDetailRuleId.value) || null
);

/** 已启用心智单元的规则（心智页列表） */
const mentalRules = computed(() => store.rules.filter(r => r.mentalUnit.enabled));

/** 规则卡脚注：上次触发 · 心智状态 · 反馈是否已填 */
function ruleFootNote(rule: HeartbeatRule): string {
  const parts: string[] = [`上次 ${formatShort(rule.lastTriggeredAt)}`];
  if (rule.mentalUnit.enabled) {
    parts.push(`心智 v${store.mentalModels[rule.id]?.version ?? 0}`);
    parts.push(`每 ${rule.mentalUnit.iterationInterval} 次迭代`);
  } else {
    parts.push('心智未启用');
  }
  if (rule.feedbackText) parts.push('反馈已填');
  return parts.join(' · ');
}

// ── 模板预填充 ──
function applyTemplate(templateId: string) {
  const tmpl = templates.find(t => t.id === templateId);
  if (!tmpl) return;
  formName.value = tmpl.name;
  formDescription.value = tmpl.description;
  formInterval.value = tmpl.defaultTrigger.interval || 600000;
  formQuietStart.value = tmpl.defaultTrigger.quietHours?.start || '';
  formQuietEnd.value = tmpl.defaultTrigger.quietHours?.end || '';
  formMaxDailyTriggers.value = tmpl.defaultTrigger.maxDailyTriggers || 0;
  formExecMode.value = tmpl.defaultExecMode;
  if (tmpl.defaultMentalUnit.enabled !== undefined) formMentalEnabled.value = tmpl.defaultMentalUnit.enabled;
  if (tmpl.defaultMentalUnit.iterationInterval) formIterationInterval.value = tmpl.defaultMentalUnit.iterationInterval;
  if (tmpl.defaultMentalUnit.portraitCapacity) formPortraitCapacity.value = tmpl.defaultMentalUnit.portraitCapacity;
  if (tmpl.defaultMentalUnit.notifyOnIteration !== undefined) formNotifyOnIteration.value = tmpl.defaultMentalUnit.notifyOnIteration;
  formActions.value = tmpl.defaultActions.map(a => ({
    type: a.type,
    instruction: a.instruction,
  }));
  formActionKeys.value = formActions.value.map(() => nextActionKey());
}

// ── 规则编辑 ──
function openCreateRule(templateId?: string) {
  editingRule.value = null;
  formName.value = '';
  formDescription.value = '';
  formTemplateId.value = templateId || '';
  formInterval.value = 600000;
  formQuietStart.value = '';
  formQuietEnd.value = '';
  formMaxDailyTriggers.value = 0;
  formExecMode.value = 'stationed';
  formMentalEnabled.value = false;
  formIterationInterval.value = 10;
  formPortraitCapacity.value = 5;
  formNotifyOnIteration.value = true;
  formUseCustomModel.value = false;
  formModelProvider.value = '';
  formModelName.value = '';
  formModelTemperature.value = 0.7;
  formModelMaxTokens.value = 2000;
  formActions.value = [{ type: 'think', instruction: '' }];
  formActionKeys.value = [nextActionKey()];
  // 应用模板预填充
  if (templateId) applyTemplate(templateId);
  showRuleEditor.value = true;
  // 加载可用模型
  loadModels();
}

function openEditRule(rule: HeartbeatRule) {
  editingRule.value = rule;
  formName.value = rule.name;
  formDescription.value = rule.description;
  formTemplateId.value = rule.templateId || '';
  formInterval.value = rule.trigger.interval;
  formQuietStart.value = rule.trigger.quietHours?.start || '';
  formQuietEnd.value = rule.trigger.quietHours?.end || '';
  formMaxDailyTriggers.value = rule.trigger.maxDailyTriggers || 0;
  formExecMode.value = rule.execMode;
  formMentalEnabled.value = rule.mentalUnit.enabled;
  formIterationInterval.value = rule.mentalUnit.iterationInterval;
  formPortraitCapacity.value = rule.mentalUnit.portraitCapacity;
  formNotifyOnIteration.value = rule.mentalUnit.notifyOnIteration;
  formUseCustomModel.value = !!rule.modelConfig?.providerId;
  formModelProvider.value = rule.modelConfig?.providerId || '';
  formModelName.value = rule.modelConfig?.model || '';
  formModelTemperature.value = rule.modelConfig?.temperature ?? 0.7;
  formModelMaxTokens.value = rule.modelConfig?.maxTokens ?? 2000;
  formActions.value = rule.actions.map(a => ({
    type: a.type,
    instruction: a.instruction,
  }));
  formActionKeys.value = formActions.value.map(() => nextActionKey());
  showRuleEditor.value = true;
  loadModels();
}

function addAction() {
  formActions.value.push({ type: 'think', instruction: '' });
  formActionKeys.value.push(nextActionKey());
}

function removeAction(index: number) {
  formActions.value.splice(index, 1);
  formActionKeys.value.splice(index, 1);
}

async function loadModels() {
  try {
    availableModels.value = await window.electron.heartbeat.getModels();
    if (!formModelProvider.value && availableModels.value.provider_id) {
      formModelProvider.value = availableModels.value.provider_id;
    }
  } catch (e) {
    console.error('[HeartbeatView] Load models failed:', e);
  }
}

async function saveRule() {
  if (!formName.value.trim()) return;

  const trigger: any = { interval: formInterval.value };
  if (formQuietStart.value && formQuietEnd.value) {
    trigger.quietHours = { start: formQuietStart.value, end: formQuietEnd.value };
  }
  if (formMaxDailyTriggers.value > 0) {
    trigger.maxDailyTriggers = formMaxDailyTriggers.value;
  }

  const ruleData: any = {
    name: formName.value.trim(),
    description: formDescription.value.trim(),
    templateId: formTemplateId.value || undefined,
    trigger,
    execMode: formExecMode.value,
    mentalUnit: {
      enabled: formMentalEnabled.value,
      iterationInterval: formIterationInterval.value,
      portraitCapacity: formPortraitCapacity.value,
      notifyOnIteration: formNotifyOnIteration.value,
    },
    actions: formActions.value
      .filter(a => a.instruction.trim())
      .map(a => ({
        type: a.type,
        instruction: a.instruction.trim(),
        priority: 'normal' as const,
      })),
    enabled: true,
    isPremium: false,
  };

  // 模型配置
  if (formUseCustomModel.value && formModelName.value) {
    ruleData.modelConfig = {
      providerId: formModelProvider.value || undefined,
      model: formModelName.value,
      temperature: formModelTemperature.value,
      maxTokens: formModelMaxTokens.value,
    };
  }

  try {
    if (editingRule.value) {
      await store.updateRule(editingRule.value.id, ruleData);
    } else {
      await store.createRule(ruleData);
    }
    showRuleEditor.value = false;
  } catch (e) {
    console.error('[HeartbeatView] Save rule failed:', e);
  }
}

async function deleteRule(id: string) {
  // 自定义确认弹窗替代浏览器原生 confirm（防 Electron 焦点控制问题）
  const ok = await showConfirmDialog('确定删除这条心跳规则吗？此操作不可撤销。', '删除规则', true);
  if (!ok) return;
  await store.deleteRule(id);
}

async function triggerManual(ruleId: string) {
  await store.triggerManual(ruleId);
  activeTab.value = 'overview';
  store.clearStream();
}

// ── 规则效果反馈 ──
function openFeedbackModal(rule: HeartbeatRule) {
  feedbackRuleId.value = rule.id;
  feedbackRuleName.value = rule.name;
  feedbackText.value = rule.feedbackText || '';
  showFeedbackModal.value = true;
}

async function saveFeedback() {
  await store.updateRuleFeedback(feedbackRuleId.value, feedbackText.value);
  showFeedbackModal.value = false;
}

// ── 日志级轻量标记 ──
async function setLogFeedback(log: any, score: number) {
  // 切换标记：再次点击同一分数则取消
  const targetScore = log.feedbackScore === score ? 0 : score;
  await store.updateLogFeedback(log.id, targetScore);
  // 同步更新详情弹窗中的数据
  if (logDetailData.value?.id === log.id) {
    logDetailData.value.feedbackScore = targetScore === 0 ? null : targetScore;
  }
}

// ── 日志详情 ──
function openLogDetail(log: any) {
  logDetailData.value = log;
  showLogDetail.value = true;
}

// ── 心智模型面板 ──
async function openMentalDetail(ruleId: string) {
  mentalDetailRuleId.value = ruleId;
  await store.loadMentalModel(ruleId);
  showMentalDetail.value = true;
}

async function resetMental(ruleId: string) {
  // 自定义确认弹窗替代浏览器原生 confirm
  const ok = await showConfirmDialog('确定重置心智模型吗？所有自省数据将被清除。', '重置心智模型', true);
  if (!ok) return;
  await store.resetMentalModel(ruleId);
  await store.loadMentalModel(ruleId);
}

// ── 手动触发心智迭代 ──
async function triggerMentalIteration(ruleId: string) {
  mentalIterating.value = true;
  try {
    await store.triggerMentalIteration(ruleId);
    await store.loadMentalModel(ruleId);
  } catch (e) {
    console.error('[HeartbeatView] Trigger mental iteration failed:', e);
    // alert 替换为应用内 Toast 通知
    notify('心智迭代失败，请检查模型配置是否正确。', 'error');
  } finally {
    mentalIterating.value = false;
  }
}

// ── 生命周期 ──
/** 标签内容滚动容器（切页签时回到顶部，避免沿用上一页的滚动位置） */
const bodyRef = ref<HTMLElement | null>(null);

watch(activeTab, () => {
  bodyRef.value?.scrollTo({ top: 0 });
});

onMounted(async () => {
  await Promise.all([
    store.loadState(),
    store.loadRules(),
    store.loadLogs(true),
  ]);
  // 批量加载所有启用心智单元的规则的心智模型，使心智标签页卡片立即显示数据
  await Promise.all(
    store.rules
      .filter(r => r.mentalUnit.enabled)
      .map(r => store.loadMentalModel(r.id))
  );
  // NEXT 倒计时每秒刷新（只驱动文案，不触发请求）
  nowTimer = setInterval(() => {
    nowMs.value = Date.now();
  }, 1000);
  // IPC 监听器已在 App.vue 层级注册，无需在此处重复注册
  // 切换页面时组件销毁，但监听器持续运行，切回时 loadState 同步最新状态
});

onUnmounted(() => {
  // 组件销毁必须清掉秒级定时器，否则切走后仍在空转
  if (nowTimer) {
    clearInterval(nowTimer);
    nowTimer = null;
  }
});
</script>

<template>
  <div class="hb-view">
    <!-- ═══════ 页头：阶段 + 今日次数 + 执行模式 + 全局启停 ═══════ -->
    <header class="hb-header">
      <div class="hb-head-main">
        <span class="brand-label">Agent Heartbeat</span>
        <div class="hb-title-row">
          <h2>心跳</h2>
          <span class="hb-state-pill"><i :style="{ background: phaseColor }"></i>{{ phaseLabel }}</span>
          <span class="hb-head-meta">今日 <b>{{ store.state.todayTriggerCount }}</b> 次</span>
        </div>
        <p class="page-sub">让 Agent 按预设节律自主行动：不用等对话，到点自己检查、执行，把任务做完。</p>
      </div>
      <div class="hb-head-actions">
        <!-- 执行模式：驻守 / 外出（点击切换，图标随模式变化） -->
        <button
          class="chip"
          :class="store.state.globalExecMode === 'stationed' ? 'on-state' : 'mode-away'"
          :title="store.state.globalExecMode === 'stationed' ? '切换到外出模式' : '切换到驻守模式'"
          @click="store.setExecMode(store.state.globalExecMode === 'stationed' ? 'away' : 'stationed')"
        >
          <svg v-if="store.state.globalExecMode === 'stationed'" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 10.5L12 3l9 7.5M5 9.5V20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9.5" stroke-linejoin="round"/><path d="M10 21v-6h4v6" stroke-linejoin="round"/></svg>
          <svg v-else width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M20 13A8 8 0 1 1 11 4a6.5 6.5 0 0 0 9 9z" stroke-linejoin="round"/></svg>
          {{ store.state.globalExecMode === 'stationed' ? '驻守' : '外出' }}
        </button>
        <!-- 全局启停：复用全局 span.switch（规范 5.1 载体必须是 span） -->
        <button
          type="button"
          class="hb-run"
          :aria-pressed="store.state.globallyEnabled"
          @click="store.toggleGlobal()"
        >
          <span class="switch" :class="{ on: store.state.globallyEnabled }"></span>
          <span class="hb-run-label">{{ store.state.globallyEnabled ? '运行中' : '已暂停' }}</span>
        </button>
      </div>
    </header>

    <!-- ═══════ 页签 ═══════ -->
    <nav class="hb-tabs" aria-label="心跳视图">
      <button
        v-for="tab in TABS"
        :key="tab.key"
        class="hb-tab"
        :class="{ active: activeTab === tab.key }"
        @click="activeTab = tab.key"
      >
        {{ tab.label }}
      </button>
    </nav>

    <!-- ═══════ 内容区（独立滚动，切页签回到顶部） ═══════ -->
    <div ref="bodyRef" class="hb-body">
      <!-- ══════════ 概览 ══════════ -->
      <section v-if="activeTab === 'overview'" class="hb-panel">
        <!-- 监护条：方格纸 + 真实波形 + 机器打印参数块 -->
        <article class="hb-strip" :class="{ paused: !store.state.globallyEnabled || noRules }">
          <div class="hb-strip-head">
            <span class="hb-rec-dot"></span>
            <span class="hb-strip-title">心跳曲线</span>
            <span class="hb-strip-id">Monitor · 24H</span>
            <span class="hb-strip-state">{{ noRules ? '等待第一条节律' : (store.state.globallyEnabled ? '走纸中' : '已暂停') }}</span>
            <div class="hb-phases" aria-label="心跳相位刻度">
              <span
                v-for="ph in PHASES"
                :key="ph.key"
                class="hb-ph"
                :class="[ph.key, { on: store.state.phase === ph.key }]"
                :title="ph.title"
              ><i></i>{{ ph.label }}</span>
            </div>
          </div>
          <div class="hb-strip-body">
            <svg class="hb-trace" viewBox="0 0 1000 120" preserveAspectRatio="none" aria-hidden="true">
              <!-- 基线：心电图纸上的零线 -->
              <line class="hb-trace-base" x1="0" y1="76" x2="1000" y2="76" />
              <!-- 历史波形（真实 wavePoints 折算） -->
              <polyline v-if="wavePolyline" class="hb-trace-line" :points="wavePolyline" />
              <!-- 尾部高亮 = 当前笔尖所在区段 -->
              <polyline v-if="waveLivePolyline" class="hb-trace-live" :points="waveLivePolyline" />
              <line class="hb-pen-line" :x1="penX" y1="10" :x2="penX" y2="112" />
              <circle class="hb-pen-dot" :cx="penX" :cy="penY" r="2.4" />
            </svg>
            <!-- 打印块：监护仪在纸角打出的当前生命体征（全部来自真实字段） -->
            <div class="hb-print">
              <div class="hb-pc"><span>心率 HR</span><b>{{ heartbeatRateText }}</b><em>次/时</em></div>
              <div class="hb-pc">
                <span>下一次 NEXT</span>
                <b :class="{ sm: !store.state.nextHeartbeatAt }">{{ formatHM(store.state.nextHeartbeatAt) }}</b>
                <em>{{ noRules ? '无规则' : nextInText }}</em>
              </div>
              <div class="hb-pc"><span>今日 TODAY</span><b>{{ store.state.todayTriggerCount }}</b><em>次</em></div>
              <div class="hb-pc">
                <span>模型 MODEL</span>
                <b :class="{ sm: activeRuleModel === 'default' || activeRuleModel === '—' }">{{ activeRuleModel }}</b>
                <em>{{ activeRuleModelHint }}</em>
              </div>
            </div>
          </div>
          <div class="perf-divider hb-strip-foot">
            <span>上次心跳 <b>{{ formatClock(store.state.lastHeartbeatAt) }}</b> · 格子 = 5 分钟</span>
            <span class="hb-foot-side">下次 <b>{{ formatClock(store.state.nextHeartbeatAt) }}</b> · 还有 <b>{{ nextRemain }}</b></span>
          </div>
        </article>

        <!-- 空态：一条规则都没有 -->
        <div v-if="noRules" class="hb-empty-box">
          <span class="hb-plate">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M3 12h4l2-5 3 10 2.5-7 1.5 2h5"/></svg>
          </span>
          <h3>还没有节律程序</h3>
          <p>心跳靠规则驱动。先选一个范式，把间隔、安静时段和行动填好，监护仪才会开始走纸。</p>
          <div class="hb-empty-tmpl">
            <button v-for="tmpl in templates" :key="tmpl.id" class="chip" @click="openCreateRule(tmpl.id)">{{ tmpl.name }}</button>
          </div>
          <button class="btn-primary" @click="openCreateRule()">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>
            新建第一条规则
          </button>
        </div>

        <template v-else>
          <div class="hb-ov-grid">
            <!-- 当前节律：当前模式下会执行的规则，各自一条 24h 节拍轨 -->
            <section class="hb-box">
              <div class="hb-box-head">
                <span class="hb-box-title">当前节律</span>
                <span class="hb-box-mono">Rhythms {{ String(activeRhythms.length).padStart(2, '0') }}</span>
              </div>
              <div v-for="rule in activeRhythms" :key="rule.id" class="hb-rhythm">
                <div class="hb-rhythm-top">
                  <span class="hb-rhythm-name">{{ rule.name }}</span>
                  <span class="hb-stamp mute"><i></i>{{ rule.execMode === 'stationed' ? '驻守' : '外出' }}</span>
                  <span v-if="rule.mentalUnit.enabled" class="hb-stamp info">心智 v{{ store.mentalModels[rule.id]?.version ?? 0 }}</span>
                  <span class="hb-rhythm-int mono">{{ formatInterval(rule.trigger.interval) }}</span>
                  <button class="icon-btn" title="立即执行一次" @click="triggerManual(rule.id)">
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13l11-6.5z"/></svg>
                  </button>
                </div>
                <div class="hb-rail">
                  <div class="hb-rail-track">
                    <div
                      v-for="(band, bi) in railOf(rule).quietBands"
                      :key="'q' + bi"
                      class="hb-quiet"
                      :style="{ left: band.left + '%', width: band.width + '%' }"
                    ></div>
                    <span
                      v-if="railOf(rule).quietLabel"
                      class="hb-quiet-label"
                      :style="{ left: (railOf(rule).quietLabel?.left ?? 0) + '%' }"
                    >{{ railOf(rule).quietLabel?.text }}</span>
                    <span
                      v-for="(tick, ti) in railOf(rule).ticks"
                      :key="'t' + ti"
                      class="hb-tick"
                      :style="{ left: tick.left + '%' }"
                      :title="tick.title"
                    ></span>
                  </div>
                  <div class="hb-rail-axis"><span>00</span><span>06</span><span>12</span><span>18</span><span>24</span></div>
                </div>
                <div class="hb-rhythm-meta">
                  <span>安静 <b>{{ quietRange(rule) }}</b></span>
                  <span>预计 <b>{{ railOf(rule).beatCount }}</b> 次/日</span>
                  <span>模型 <b>{{ rule.modelConfig?.model || 'default' }}</b></span>
                </div>
              </div>
              <div v-if="activeRhythms.length === 0" class="hb-empty-hint">
                当前模式下没有会执行的规则，到「规则」新建或调整执行模式
              </div>
              <div class="hb-box-foot">
                <span>只列当前模式下会执行的规则</span>
                <button class="hb-link-btn" @click="activeTab = 'rules'">全部规则</button>
              </div>
            </section>

            <!-- 最近心跳：记录纸尾端的 6 条打印 -->
            <section class="hb-box">
              <div class="hb-box-head">
                <span class="hb-box-title">最近心跳</span>
                <span class="hb-box-mono">Last {{ String(recentBeats.length).padStart(2, '0') }}</span>
              </div>
              <div class="hb-beat-list">
                <div v-for="log in recentBeats" :key="log.id" class="hb-beat" @click="openLogDetail(log)">
                  <span class="hb-beat-t">{{ formatHM(log.createdAt) }}</span>
                  <span class="hb-beat-g" :class="LOG_MARK_CLASS[log.status]">{{ LOG_MARK[log.status] || '—' }}</span>
                  <span class="hb-beat-rule">{{ log.ruleName }}</span>
                  <span class="hb-beat-txt" :class="{ mute: log.status === 'skipped' || log.status === 'idle' }">{{ logSummary(log) }}</span>
                </div>
                <div v-if="recentBeats.length === 0" class="hb-empty-hint">暂无心跳记录</div>
              </div>
              <div class="hb-box-foot">
                <span>成功 {{ logStatusCounts.success }} · 跳过 {{ logStatusCounts.skipped }} · 失败 {{ logStatusCounts.failed }}</span>
                <button class="hb-link-btn" @click="activeTab = 'logs'">查看全部记录</button>
              </div>
            </section>
          </div>

          <!-- 实时思考流：本次执行的打印输出（最新在上） -->
          <section v-if="store.thoughtStream.length > 0" class="hb-stream">
            <div class="hb-stream-head">
              <span class="hb-stream-title">实时思考流</span>
              <span class="hb-live"><i></i>LIVE</span>
              <span class="hb-stream-hint">保留最近 100 条 · 仅执行中推送</span>
            </div>
            <div class="hb-stream-body">
              <div v-for="(entry, i) in streamRows" :key="i + '-' + entry.type" class="hb-th">
                <span class="hb-th-ts">{{ formatStreamTime(entry.timestamp) }}</span>
                <span class="hb-role" :class="(STREAM_ROLE[entry.type] || { cls: 'content' }).cls">{{ (STREAM_ROLE[entry.type] || { label: entry.type }).label }}</span>
                <span class="hb-th-txt">{{ entry.content || entry.tool || entry.result || '' }}</span>
              </div>
            </div>
          </section>
        </template>
      </section>

      <!-- ══════════ 规则 ══════════ -->
      <section v-else-if="activeTab === 'rules'" class="hb-panel">
        <div class="hb-panel-bar">
          <div>
            <span class="hb-panel-label">Rhythm Programs</span>
            <h3 class="hb-panel-title">节律程序 <span class="hb-count">{{ String(store.rules.length).padStart(2, '0') }}</span></h3>
            <p class="hb-panel-hint">一条程序就是一段节律：多久跳一次、哪个时段不该跳、一天跳到几次为止。</p>
          </div>
          <button class="btn-primary" @click="openCreateRule()">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>
            新建规则
          </button>
        </div>

        <div class="hb-rule-list">
          <article v-for="(rule, idx) in store.rules" :key="rule.id" class="hb-rule-card" :class="{ off: !rule.enabled }">
            <div class="hb-rule-top">
              <span class="hb-rule-no">RULE {{ String(idx + 1).padStart(2, '0') }}</span>
              <div class="hb-rule-head">
                <h3>
                  {{ rule.name }}
                  <span class="hb-stamp mute"><i></i>{{ rule.execMode === 'stationed' ? '驻守' : '外出' }}</span>
                  <span v-if="rule.mentalUnit.enabled" class="hb-stamp info">心智 v{{ store.mentalModels[rule.id]?.version ?? 0 }}</span>
                  <span v-if="!rule.enabled" class="hb-stamp mute">已停用</span>
                </h3>
                <p>{{ rule.description || '未填写描述' }}</p>
              </div>
              <button
                type="button"
                class="hb-switch-wrap"
                :aria-pressed="rule.enabled"
                :title="rule.enabled ? '停用该规则' : '启用该规则'"
                @click="store.toggleRule(rule.id)"
              >
                <span class="switch" :class="{ on: rule.enabled }"></span>
              </button>
            </div>
            <div class="hb-rule-grid">
              <div class="hb-rule-rhythm">
                <div class="hb-rail">
                  <div class="hb-rail-track">
                    <div
                      v-for="(band, bi) in railOf(rule).quietBands"
                      :key="'q' + bi"
                      class="hb-quiet"
                      :style="{ left: band.left + '%', width: band.width + '%' }"
                    ></div>
                    <span
                      v-if="railOf(rule).quietLabel"
                      class="hb-quiet-label"
                      :style="{ left: (railOf(rule).quietLabel?.left ?? 0) + '%' }"
                    >{{ railOf(rule).quietLabel?.text }}</span>
                    <span
                      v-for="(tick, ti) in railOf(rule).ticks"
                      :key="'t' + ti"
                      class="hb-tick"
                      :style="{ left: tick.left + '%' }"
                      :title="tick.title"
                    ></span>
                  </div>
                  <div class="hb-rail-axis"><span>00</span><span>06</span><span>12</span><span>18</span><span>24</span></div>
                </div>
                <div class="hb-rhythm-meta">
                  <span>间隔 <b>{{ formatInterval(rule.trigger.interval) }}</b></span>
                  <span>安静 <b>{{ quietRange(rule) }}</b></span>
                  <span>日上限 <b>{{ rule.trigger.maxDailyTriggers || '不限' }}</b></span>
                  <span>预计 <b>{{ railOf(rule).beatCount }}</b> 次/日</span>
                  <span>模型 <b>{{ rule.modelConfig?.model || 'default' }}</b></span>
                </div>
              </div>
              <div class="hb-rule-actions">
                <div class="hb-mini-label">行动序列</div>
                <div v-for="(action, ai) in rule.actions" :key="ai" class="hb-act">
                  <span class="hb-act-type" :class="action.type">{{ actionTypeLabels[action.type] }}</span>
                  <span class="hb-act-txt">{{ action.instruction }}</span>
                </div>
                <div v-if="rule.actions.length === 0" class="hb-empty-hint">未配置行动</div>
              </div>
            </div>
            <div class="perf-divider hb-rule-foot">
              <span class="hb-foot-note">{{ ruleFootNote(rule) }}</span>
              <span class="hb-foot-actions">
                <button class="hb-btn sm" @click="openFeedbackModal(rule)">效果反馈</button>
                <button class="hb-btn sm" @click="triggerManual(rule.id)">立即执行</button>
                <button class="icon-btn" title="编辑规则" @click="openEditRule(rule)">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 20h4L19.5 8.5a2.1 2.1 0 0 0-3-3L5 17v3z" stroke-linejoin="round"/></svg>
                </button>
                <button class="icon-btn danger" title="删除规则" @click="deleteRule(rule.id)">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-12M9 7V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3" stroke-linecap="round" stroke-linejoin="round"/></svg>
                </button>
              </span>
            </div>
          </article>
        </div>

        <!-- 空态：没有规则 -->
        <div v-if="store.rules.length === 0" class="hb-empty-box hb-mt-lg">
          <span class="hb-plate">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M3 12h4l2-5 3 10 2.5-7 1.5 2h5"/></svg>
          </span>
          <h3>还没有节律程序</h3>
          <p>心跳靠规则驱动。先选一个范式，把间隔、安静时段和行动填好，监护仪才会开始走纸。</p>
          <div class="hb-empty-tmpl">
            <button v-for="tmpl in templates" :key="tmpl.id" class="chip" @click="openCreateRule(tmpl.id)">{{ tmpl.name }}</button>
          </div>
          <button class="btn-primary" @click="openCreateRule()">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>
            新建第一条规则
          </button>
        </div>

        <!-- 范式模板：新建时的起点，不做成「功能推荐」 -->
        <div class="hb-template-block">
          <div class="hb-mini-label">从范式开始</div>
          <div class="hb-template-grid">
            <button v-for="tmpl in templates" :key="tmpl.id" class="hb-tmpl" @click="openCreateRule(tmpl.id)">
              <b>{{ tmpl.name }}</b>
              <span>{{ tmpl.description }}</span>
              <em>默认 {{ formatInterval(tmpl.defaultTrigger.interval || 600000) }} · {{ tmpl.defaultExecMode === 'stationed' ? '驻守' : '外出' }}</em>
            </button>
          </div>
        </div>
      </section>

      <!-- ══════════ 日志 ══════════ -->
      <section v-else-if="activeTab === 'logs'" class="hb-panel">
        <div class="hb-panel-bar">
          <div>
            <span class="hb-panel-label">Strip Records</span>
            <h3 class="hb-panel-title">记录纸 <span class="hb-count">{{ String(filteredLogs.length).padStart(2, '0') }}</span></h3>
            <p class="hb-panel-hint">每次心跳都在纸卷上留一格：时刻、状态、耗时与 token，段尾可裁下归档。</p>
          </div>
          <div class="hb-log-actions">
            <button class="chip" :disabled="archiving" @click="handleArchiveLogs">{{ archiving ? '归档中…' : '归档旧日志' }}</button>
            <button class="chip btn-danger" :disabled="cleaning" @click="handleCleanupArchived">{{ cleaning ? '清理中…' : '清理归档' }}</button>
          </div>
        </div>

        <div class="hb-log-toolbar">
          <select v-model="logStatusFilter" class="hb-select" aria-label="按状态筛选" @change="applyLogFilters">
            <option value="">全部状态</option>
            <option value="success">成功</option>
            <option value="failed">失败</option>
            <option value="skipped">跳过</option>
            <option value="idle">空闲</option>
          </select>
          <select v-model="logRuleFilter" class="hb-select" aria-label="按规则筛选" @change="applyLogFilters">
            <option value="">全部规则</option>
            <option v-for="rule in store.rules" :key="rule.id" :value="rule.id">{{ rule.name }}</option>
          </select>
          <input type="date" v-model="logStartDate" class="hb-date" aria-label="起始日期" @change="applyLogFilters" />
          <span class="hb-toolbar-sep">→</span>
          <input type="date" v-model="logEndDate" class="hb-date" aria-label="结束日期" @change="applyLogFilters" />
          <button class="chip" @click="logStartDate = ''; logEndDate = ''; applyLogFilters()">重置</button>
          <span class="hb-toolbar-note">
            成功 <b>{{ logStatusCounts.success }}</b> · 跳过 <b>{{ logStatusCounts.skipped }}</b> · 失败 <b>{{ logStatusCounts.failed }}</b>
          </span>
        </div>

        <div class="hb-roll">
          <template v-for="(group, gi) in logDayGroups" :key="group.key">
            <div class="hb-roll-seg">
              <span class="hb-seg-day">{{ group.label }}</span>
              <span v-if="group.today" class="hb-seg-today">TODAY</span>
              <span class="hb-seg-rule"></span>
              <span class="hb-seg-meta">{{ group.logs.length }} 条</span>
            </div>
            <div v-for="log in group.logs" :key="log.id" class="hb-log-row" :class="log.status" @click="openLogDetail(log)">
              <span class="hb-log-time">{{ formatClock(log.createdAt) }}</span>
              <span class="hb-log-mark" :class="LOG_MARK_CLASS[log.status]">{{ LOG_MARK[log.status] || '—' }}</span>
              <div class="hb-log-main">
                <div class="hb-log-line">
                  <span class="hb-log-rule">{{ log.ruleName }}</span>
                  <span class="hb-log-dur">{{ formatDuration(log.durationMs) }}</span>
                  <span class="hb-log-tok">{{ logMetaText(log) }}</span>
                </div>
                <p class="hb-log-txt">{{ logSummary(log) }}</p>
              </div>
              <div class="hb-log-ops">
                <button class="icon-btn" title="归档此条" :disabled="operatingLogId === log.id" @click.stop="handleArchiveLog(log)">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 8l9-4.5L21 8l-9 4.5z" stroke-linejoin="round"/><path d="M3 8v8l9 4.5 9-4.5V8M12 12.5V20.5" stroke-linejoin="round"/></svg>
                </button>
                <button class="icon-btn danger" title="删除此条" :disabled="operatingLogId === log.id" @click.stop="handleDeleteLog(log)">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-12M9 7V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3" stroke-linecap="round" stroke-linejoin="round"/></svg>
                </button>
              </div>
            </div>
            <div v-if="gi < logDayGroups.length - 1" class="hb-roll-cut">裁下本段</div>
          </template>
          <div v-if="logDayGroups.length === 0" class="hb-empty-hint">暂无心跳日志</div>
          <div class="perf-divider hb-roll-foot">
            <span>End of Strip · 已载入 {{ filteredLogs.length }} 条</span>
            <button v-if="store.logsHasMore" class="hb-btn sm" @click="store.loadMoreLogs()">加载更多</button>
          </div>
        </div>
      </section>

      <!-- ══════════ 心智 ══════════ -->
      <section v-else class="hb-panel">
        <div class="hb-panel-bar">
          <div>
            <span class="hb-panel-label">Mental Iterations</span>
            <h3 class="hb-panel-title">心智迭代 <span class="hb-count">{{ String(mentalRules.length).padStart(2, '0') }}</span></h3>
            <p class="hb-panel-hint">每跑够 N 次心跳迭代一次：把执行结果回灌成自我画像与行为准则。</p>
          </div>
        </div>

        <div class="hb-mental-list">
          <article v-for="rule in mentalRules" :key="rule.id" class="hb-mc">
            <div class="hb-mc-head">
              <span class="hb-mc-label">MENTAL</span>
              <div class="hb-mc-id">
                <h3>{{ rule.name }}</h3>
                <p class="hb-mc-sub">每 {{ rule.mentalUnit.iterationInterval }} 次心跳迭代一次 · 画像容量 {{ rule.mentalUnit.portraitCapacity }} 条/维度</p>
              </div>
              <span class="hb-stamp info">v{{ store.mentalModels[rule.id]?.version ?? 0 }}</span>
              <span class="hb-mc-exec">执行 {{ store.mentalModels[rule.id]?.totalExecutions ?? 0 }} 次 · 上次迭代 {{ formatShort(store.mentalModels[rule.id]?.lastIterationAt) }}</span>
            </div>
            <div class="hb-mc-body">
              <div class="hb-mc-col">
                <div class="hb-mini-label">自我画像</div>
                <div v-for="dim in PORTRAIT_DIMS" :key="dim.key" class="hb-dim-row">
                  <span>{{ dim.label }}</span>
                  <b>{{ portraitItems(rule.id, dim.key).length }}</b>
                  <span class="hb-dim-first">{{ portraitItems(rule.id, dim.key).join(' · ') || '暂无' }}</span>
                </div>
              </div>
              <div class="hb-mc-col">
                <div class="hb-mini-label">行为准则</div>
                <div v-for="dim in GUIDELINE_DIMS" :key="dim.key" class="hb-dim-row">
                  <span>{{ dim.label }}</span>
                  <b>{{ guidelineItems(rule.id, dim.key).length }}</b>
                  <span class="hb-dim-first">{{ guidelineItems(rule.id, dim.key).join(' · ') || '暂无' }}</span>
                </div>
              </div>
              <div class="hb-mc-col">
                <div class="hb-mini-label">最近迭代</div>
                <div v-for="log in growthOf(rule.id).slice(-2).reverse()" :key="log.version" class="hb-gm">
                  <span>v{{ log.version }} · {{ formatShort(log.timestamp) }}</span>
                  <p>{{ log.summary }}</p>
                </div>
                <div v-if="growthOf(rule.id).length === 0" class="hb-empty-hint">尚未产生迭代</div>
              </div>
            </div>
            <div class="perf-divider hb-mc-foot">
              <span class="hb-foot-note">成长轨迹 {{ growthOf(rule.id).length }} 条 · 上次迭代 {{ formatShort(store.mentalModels[rule.id]?.lastIterationAt) }}</span>
              <span class="hb-foot-actions">
                <button class="hb-btn sm" @click="openMentalDetail(rule.id)">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12z" stroke-linejoin="round"/><circle cx="12" cy="12" r="2.6"/></svg>
                  查看详情
                </button>
                <button class="hb-btn sm" :disabled="mentalIterating" @click="triggerMentalIteration(rule.id)">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/></svg>
                  {{ mentalIterating ? '迭代中…' : '触发迭代' }}
                </button>
                <button class="hb-btn sm danger" @click="resetMental(rule.id)">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 4v6h6"/><path d="M4.6 13A8 8 0 1 0 6 6.3L4 8.2"/></svg>
                  重置
                </button>
              </span>
            </div>
          </article>
        </div>

        <div v-if="mentalRules.length === 0" class="hb-empty-box">
          <span class="hb-plate">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M12 3a5 5 0 0 1 3.5 8.6c-.6.6-1 1.4-1 2.4H9.5c0-1-.4-1.8-1-2.4A5 5 0 0 1 12 3z"/><path d="M10 17.5h4M10.5 20h3"/></svg>
          </span>
          <h3>没有心智迭代</h3>
          <p>编辑任意规则并开启「心智单元」，Agent 每跑够 N 次心跳就会在这里留下自我画像与成长轨迹。</p>
        </div>
      </section>
    </div>

    <!-- ═══════ 规则编辑弹窗 ═══════ -->
    <Teleport to="body">
      <div v-if="showRuleEditor" class="modal-overlay" @click.self="showRuleEditor = false">
        <div class="modal-card hb-modal" ref="showRuleEditorModalRef" v-bind="showRuleEditorModalAttrs">
          <div class="hb-modal-head">
            <div>
              <span class="hb-panel-label">Rhythm · {{ editingRule ? 'Edit' : 'New' }}</span>
              <h3>{{ editingRule ? `编辑规则 · ${editingRule.name}` : '新建规则' }}</h3>
            </div>
            <button class="hb-modal-close" aria-label="关闭" @click="showRuleEditor = false">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>
            </button>
          </div>
          <div class="hb-modal-body">
            <div class="hb-form-row">
              <label>规则名称 *</label>
              <input v-model="formName" class="hb-input" placeholder="如：日常巡检" />
            </div>
            <div class="hb-form-row">
              <label>描述</label>
              <input v-model="formDescription" class="hb-input" placeholder="规则用途描述（可选）" />
            </div>

            <!-- 模板选择（仅新建时；编辑不覆盖已有配置） -->
            <template v-if="!editingRule">
              <div class="hb-form-sec">从范式开始</div>
              <div class="hb-chips">
                <button class="chip" :class="{ active: formTemplateId === '' }" @click="formTemplateId = ''">空白</button>
                <button
                  v-for="tmpl in templates"
                  :key="tmpl.id"
                  class="chip"
                  :class="{ active: formTemplateId === tmpl.id }"
                  @click="formTemplateId = tmpl.id; applyTemplate(tmpl.id)"
                >{{ tmpl.name }}</button>
              </div>
            </template>

            <div class="hb-form-sec">触发条件</div>
            <div class="hb-form-grid-2">
              <div class="hb-form-row">
                <label>心跳间隔</label>
                <select v-model.number="formInterval" class="hb-input">
                  <option v-for="opt in intervalOptions" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
                </select>
              </div>
              <div class="hb-form-row">
                <label>每日触发上限（0 = 不限）</label>
                <input v-model.number="formMaxDailyTriggers" class="hb-input" type="number" min="0" max="100" />
              </div>
            </div>
            <div class="hb-form-row">
              <label>安静时段</label>
              <div class="hb-range-row">
                <input v-model="formQuietStart" class="hb-input" type="time" />
                <span>至</span>
                <input v-model="formQuietEnd" class="hb-input" type="time" />
                <span class="hb-hint">此区间内不触发心跳</span>
              </div>
            </div>

            <div class="hb-form-sec">执行模式</div>
            <div class="hb-mode-cards">
              <label class="hb-mode-card">
                <input v-model="formExecMode" type="radio" value="stationed" />
                <div><b>驻守</b><span>用户在线时运行，通过系统通知反馈</span></div>
              </label>
              <label class="hb-mode-card">
                <input v-model="formExecMode" type="radio" value="away" />
                <div><b>外出</b><span>用户不在时自主执行，仅通知反馈</span></div>
              </label>
            </div>

            <div class="hb-form-sec">模型</div>
            <label class="hb-check">
              <input v-model="formUseCustomModel" type="checkbox" />
              使用独立模型（不勾选则跟随系统默认）
            </label>
            <template v-if="formUseCustomModel">
              <div class="hb-form-row hb-mt">
                <label>模型</label>
                <select v-model="formModelName" class="hb-input">
                  <option value="">选择模型</option>
                  <option v-for="m in availableModels.models" :key="m" :value="m">{{ m }}</option>
                </select>
              </div>
              <div class="hb-form-grid-2">
                <div class="hb-form-row">
                  <label>Temperature</label>
                  <input v-model.number="formModelTemperature" class="hb-input" type="number" min="0" max="2" step="0.1" />
                </div>
                <div class="hb-form-row">
                  <label>Max Tokens</label>
                  <input v-model.number="formModelMaxTokens" class="hb-input" type="number" min="100" max="8000" step="100" />
                </div>
              </div>
            </template>

            <div class="hb-form-sec">心智单元</div>
            <label class="hb-check">
              <input v-model="formMentalEnabled" type="checkbox" />
              启用心智模型（每 N 次心跳迭代一次自我画像）
            </label>
            <div v-if="formMentalEnabled" class="hb-form-grid-3 hb-mt">
              <div class="hb-form-row">
                <label>迭代间隔</label>
                <input v-model.number="formIterationInterval" class="hb-input" type="number" min="3" max="100" />
              </div>
              <div class="hb-form-row">
                <label>画像容量（条/维度）</label>
                <input v-model.number="formPortraitCapacity" class="hb-input" type="number" min="3" max="10" />
              </div>
              <div class="hb-form-row">
                <label>迭代后</label>
                <select v-model="formNotifyOnIteration" class="hb-input">
                  <option :value="true">通知用户</option>
                  <option :value="false">静默迭代</option>
                </select>
              </div>
            </div>

            <div class="hb-form-sec">行动序列</div>
            <div v-for="(action, i) in formActions" :key="formActionKeys[i]" class="hb-action-edit-row">
              <select v-model="action.type" class="hb-input">
                <option v-for="(label, key) in actionTypeLabels" :key="key" :value="key">{{ label }}</option>
              </select>
              <input v-model="action.instruction" class="hb-input" placeholder="行动指令描述" />
              <button v-if="formActions.length > 1" class="icon-btn danger" title="删除该行动" @click="removeAction(i)">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M6 6l12 12M18 6L6 18" stroke-linecap="round"/></svg>
              </button>
            </div>
            <button class="hb-btn sm" @click="addAction">
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>
              添加行动
            </button>
          </div>
          <div class="hb-modal-foot">
            <span class="hb-foot-note">
              {{ editingRule ? `建于 ${formatShort(editingRule.createdAt)} · 更新 ${formatShort(editingRule.updatedAt)}` : '保存后立即开始计时' }}
            </span>
            <button class="hb-btn" @click="showRuleEditor = false">取消</button>
            <button class="hb-btn primary" @click="saveRule">保存规则</button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- ═══════ 规则效果反馈弹窗 ═══════ -->
    <Teleport to="body">
      <div v-if="showFeedbackModal" class="modal-overlay" @click.self="showFeedbackModal = false">
        <div class="modal-card hb-modal slim" ref="showFeedbackModalRef" v-bind="showFeedbackModalAttrs">
          <div class="hb-modal-head">
            <div>
              <span class="hb-panel-label">Rule Feedback</span>
              <h3>效果反馈 · {{ feedbackRuleName }}</h3>
            </div>
            <button class="hb-modal-close" aria-label="关闭" @click="showFeedbackModal = false">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>
            </button>
          </div>
          <div class="hb-modal-body">
            <p class="hb-hint hb-mb">告诉 Agent 这条规则执行得怎么样，内容会注入下一次心智迭代；可随时更新。</p>
            <div class="hb-form-row">
              <textarea v-model="feedbackText" class="hb-input" rows="6" placeholder="例如：通知太频繁了，希望只在有真正重要事项时才通知；或者：建议很精准，继续保持..."></textarea>
            </div>
          </div>
          <div class="hb-modal-foot">
            <span class="hb-foot-note">保存后在下一次迭代时生效</span>
            <button class="hb-btn" @click="showFeedbackModal = false">取消</button>
            <button class="hb-btn primary" @click="saveFeedback">保存反馈</button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- ═══════ 日志详情弹窗 ═══════ -->
    <Teleport to="body">
      <div v-if="showLogDetail && logDetailData" class="modal-overlay" @click.self="showLogDetail = false">
        <div class="modal-card hb-modal slim" ref="showLogDetailModalRef" v-bind="showLogDetailModalAttrs">
          <div class="hb-modal-head">
            <div>
              <span class="hb-panel-label">Strip Record · {{ formatShort(logDetailData.createdAt) }}</span>
              <h3>日志详情 · {{ formatClock(logDetailData.createdAt) }}</h3>
            </div>
            <button class="hb-modal-close" aria-label="关闭" @click="showLogDetail = false">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>
            </button>
          </div>
          <div class="hb-modal-body">
            <div class="hb-kv-grid">
              <div class="hb-kv"><span>规则</span><b>{{ logDetailData.ruleName }}</b></div>
              <div class="hb-kv">
                <span>状态</span>
                <b :class="logDetailData.status === 'success' ? 'ok' : logDetailData.status === 'failed' ? 'fail' : ''">
                  {{ LOG_STATUS_LABEL[logDetailData.status] || logDetailData.status }}
                </b>
              </div>
              <div class="hb-kv"><span>耗时</span><b class="mono">{{ formatDuration(logDetailData.durationMs) }}</b></div>
              <div class="hb-kv"><span>模型</span><b class="mono">{{ logDetailData.model || '—' }}</b></div>
              <div class="hb-kv"><span>Token</span><b class="mono">{{ logDetailData.tokenUsage ? `${logDetailData.tokenUsage.input} → ${logDetailData.tokenUsage.output}` : '—' }}</b></div>
              <div class="hb-kv"><span>归档</span><b>{{ logDetailData.archived ? '已归档' : '未归档' }}</b></div>
            </div>

            <div v-if="logDetailData.skipReason" class="hb-form-sec">跳过原因</div>
            <p v-if="logDetailData.skipReason" class="hb-hint">{{ logDetailData.skipReason }}</p>

            <template v-if="logDetailData.thinking">
              <div class="hb-form-sec">Agent 输出</div>
              <div class="hb-md-box">
                <MarkdownText :content="logDetailData.thinking" mode="full" />
              </div>
            </template>

            <div class="hb-form-sec">这次执行效果如何</div>
            <div class="hb-fb-row">
              <button class="chip" :class="{ active: logDetailData.feedbackScore === 1 }" @click="setLogFeedback(logDetailData, 1)">有帮助</button>
              <button class="chip" :class="{ active: logDetailData.feedbackScore === -1 }" @click="setLogFeedback(logDetailData, -1)">无帮助</button>
              <span class="hb-hint">标记会参与下一次心智迭代</span>
            </div>
          </div>
          <div class="hb-modal-foot">
            <span class="hb-foot-note">{{ formatShort(logDetailData.createdAt) }} · {{ logDetailData.archived ? '已归档' : '未归档' }}</span>
            <button class="hb-btn" @click="showLogDetail = false">关闭</button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- ═══════ 心智模型详情弹窗 ═══════ -->
    <Teleport to="body">
      <div v-if="showMentalDetail && mentalDetailModel" class="modal-overlay" @click.self="showMentalDetail = false">
        <div class="modal-card hb-modal" ref="showMentalDetailModalRef" v-bind="showMentalDetailModalAttrs">
          <div class="hb-modal-head">
            <div>
              <span class="hb-panel-label">Mental · {{ mentalDetailRule?.name || '心智模型' }}</span>
              <h3>心智模型 v{{ mentalDetailModel.version }}</h3>
            </div>
            <button class="hb-modal-close" aria-label="关闭" @click="showMentalDetail = false">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>
            </button>
          </div>
          <div class="hb-modal-body">
            <div class="hb-kv-grid">
              <div class="hb-kv"><span>累计执行</span><b class="mono">{{ mentalDetailModel.totalExecutions }} 次</b></div>
              <div class="hb-kv"><span>上次迭代</span><b class="mono">{{ formatShort(mentalDetailModel.lastIterationAt) }}</b></div>
              <div class="hb-kv"><span>画像容量</span><b class="mono">{{ mentalDetailRule?.mentalUnit.portraitCapacity ?? '—' }} 条 / 维度</b></div>
            </div>

            <div class="hb-form-sec">自我画像</div>
            <div class="hb-dim-grid">
              <div v-for="dim in PORTRAIT_DIMS" :key="dim.key" class="hb-dim-card">
                <div class="hb-dim-title">
                  <span>{{ dim.label }}</span>
                  <b>{{ portraitItems(mentalDetailRuleId, dim.key).length }}</b>
                </div>
                <div v-if="portraitItems(mentalDetailRuleId, dim.key).length > 0" class="hb-dim-tags">
                  <span v-for="(item, i) in portraitItems(mentalDetailRuleId, dim.key)" :key="item + '-' + i" class="hb-dim-tag" :class="{ neg: dim.key === 'weaknesses' }">{{ item }}</span>
                </div>
                <div v-else class="hb-dim-empty">暂无</div>
              </div>
            </div>

            <div class="hb-form-sec">行为准则</div>
            <div class="hb-dim-grid three">
              <div v-for="dim in GUIDELINE_DIMS" :key="dim.key" class="hb-dim-card">
                <div class="hb-dim-title">
                  <span>{{ dim.label }}</span>
                  <b>{{ guidelineItems(mentalDetailRuleId, dim.key).length }}</b>
                </div>
                <div v-if="guidelineItems(mentalDetailRuleId, dim.key).length > 0" class="hb-dim-tags">
                  <span v-for="(item, i) in guidelineItems(mentalDetailRuleId, dim.key)" :key="item + '-' + i" class="hb-dim-tag" :class="{ neg: dim.key === 'shouldNotDo', warn: dim.key === 'caveats' }">{{ item }}</span>
                </div>
                <div v-else class="hb-dim-empty">暂无</div>
              </div>
            </div>

            <div class="hb-form-sec">成长轨迹</div>
            <div class="hb-growth">
              <div v-for="log in growthOf(mentalDetailRuleId).slice().reverse()" :key="log.version" class="hb-growth-item">
                <span class="hb-growth-ver">v{{ log.version }}</span>
                <div>
                  <div class="hb-gh">{{ formatShort(log.timestamp) }}</div>
                  <p>{{ log.summary }}</p>
                </div>
              </div>
              <div v-if="growthOf(mentalDetailRuleId).length === 0" class="hb-dim-empty">尚未产生迭代</div>
            </div>
          </div>
          <div class="hb-modal-foot">
            <span class="hb-foot-note">迭代后需用户确认是否采纳新准则</span>
            <button class="hb-btn danger" @click="resetMental(mentalDetailRuleId); showMentalDetail = false">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 4v6h6"/><path d="M4.6 13A8 8 0 1 0 6 6.3L4 8.2"/></svg>
              重置
            </button>
            <button class="hb-btn" @click="showMentalDetail = false">关闭</button>
            <button class="hb-btn primary" :disabled="mentalIterating" @click="triggerMentalIteration(mentalDetailRuleId)">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/></svg>
              {{ mentalIterating ? '迭代中…' : '手动迭代' }}
            </button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- ═══════ 自定义确认弹窗（替代原生 confirm） ═══════ -->
    <Teleport to="body">
      <div v-if="showConfirm" class="modal-overlay" @click.self="handleConfirm(false)">
        <div class="modal-card hb-modal sm" ref="showConfirmModalRef" v-bind="showConfirmModalAttrs">
          <div class="hb-modal-head">
            <div>
              <span class="hb-panel-label">Confirm</span>
              <h3 :class="{ 'hb-danger-title': confirmDanger }">{{ confirmTitle }}</h3>
            </div>
            <button class="hb-modal-close" aria-label="关闭" @click="handleConfirm(false)">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>
            </button>
          </div>
          <div class="hb-modal-body">
            <pre class="hb-confirm-msg">{{ confirmMessage }}</pre>
          </div>
          <div class="hb-modal-foot">
            <button class="hb-btn" @click="handleConfirm(false)">取消</button>
            <button :class="confirmDanger ? 'hb-btn danger' : 'hb-btn primary'" @click="handleConfirm(true)">确定</button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- ═══════ Toast 通知（语义色圆点，无 emoji） ═══════ -->
    <Teleport to="body">
      <Transition name="toast">
        <div v-if="showToast" class="toast-container" :class="toastType">
          <i class="toast-dot"></i>
          <span class="toast-message">{{ toastMessage }}</span>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>

<style scoped>
/* ============================================================
   心跳 · 监护仪 / 心电记录纸（Pulse Monitor）
   - 监护条 = 方格纸（1 格 = 5 分钟）+ 波形 + 机器打印块 + 相位刻度
   - 规则 = 节律程序卡（24h 节拍轨按真实 interval / quietHours / maxDailyTriggers 绘制）
   - 日志 = 记录纸卷（按天分段、状态符号、段尾「裁下本段」）
   - 心智 = 迭代册（自我画像 / 行为准则 / 最近迭代 + 版本脊）
   方格纸只服务本页，按 3.5.1 准入不升格为全局基元，留在本组件内。
   ============================================================ */

/* ═══════ 布局骨架：顶部 38px 让位 TitleBar；页头/页签固定，内容独立滚动 ═══════ */
.hb-view {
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
.hb-header {
  flex-shrink: 0;
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 24px;
  padding: 18px 0 14px;
  border-bottom: 1px solid var(--border);
}
.hb-head-main { min-width: 0; }
.brand-label {
  display: block;
  font-family: var(--mono);
  font-size: 10px;
  font-weight: 500;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--text-3);
  margin-bottom: 6px;
}
.hb-title-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.hb-title-row h2 {
  margin: 0;
  font-size: 20px;
  font-weight: 600;
  letter-spacing: -0.01em;
  line-height: 1.2;
  color: var(--text);
}
/* 阶段签：圆点 + 文案，颜色由相位令牌内联覆盖 */
.hb-state-pill {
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
.hb-state-pill i { width: 5px; height: 5px; border-radius: 50%; background: currentColor; }
.hb-head-meta {
  font-family: var(--mono);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  color: var(--text-3);
  letter-spacing: 0.03em;
}
.hb-head-meta b { color: var(--text-2); font-weight: 500; }
.page-sub {
  margin: 6px 0 0;
  font-size: 12px;
  color: var(--text-3);
  line-height: 1.6;
  max-width: 560px;
}
.hb-head-actions { display: flex; align-items: center; gap: 10px; flex: none; }
/* 外出模式：info 描边（驻守复用全局 chip.on-state 绿描边） */
.hb-head-actions .chip.mode-away { border-color: var(--info); color: var(--info); }
/* 全局启停：按钮载体，内部复用全局 span.switch */
.hb-run {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: pointer;
}
.hb-run-label { font-size: 11.5px; color: var(--text-2); white-space: nowrap; }
.hb-run[aria-pressed='true'] .hb-run-label { color: var(--text); }

/* ═══════ 页签（下划线式：选中靠描边而非实心底） ═══════ */
.hb-tabs {
  flex-shrink: 0;
  display: flex;
  gap: 2px;
  border-bottom: 1px solid var(--border);
  overflow-x: auto;
  scrollbar-width: none;
}
.hb-tabs::-webkit-scrollbar { display: none; }
.hb-tab {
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
.hb-tab:hover { color: var(--text); }
.hb-tab.active { color: var(--text); font-weight: 600; border-bottom-color: var(--accent); }

/* ═══════ 内容区 ═══════ */
.hb-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  scrollbar-gutter: stable;
  padding: 16px 0 28px;
}
.hb-panel { display: flex; flex-direction: column; }

/* 面板标题行（规则 / 日志 / 心智共用） */
.hb-panel-bar {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 16px;
}
.hb-panel-label {
  display: block;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--text-3);
  margin-bottom: 5px;
}
.hb-panel-title {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text);
}
.hb-count {
  padding: 1px 5px;
  border: 1px solid var(--border-soft);
  border-radius: 4px;
  background: var(--panel-2);
  font-family: var(--mono);
  font-size: 10px;
  font-weight: 500;
  color: var(--text-3);
}
.hb-panel-hint { margin: 4px 0 0; font-size: 11.5px; color: var(--text-3); }

/* ═══════ 监护条（签名单元） ═══════ */
.hb-strip {
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  background: var(--panel);
  box-shadow: var(--shadow-1);
  overflow: hidden;
  flex: none;
}
.hb-strip-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 14px;
  border-bottom: 1px solid var(--border-soft);
  background: var(--panel-2);
}
.hb-rec-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex: none;
  background: var(--accent);
  animation: hb-rec-pulse 1.8s ease-in-out infinite;
}
.hb-strip.paused .hb-rec-dot { background: var(--text-3); animation: none; }
@keyframes hb-rec-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }
.hb-strip-title { font-size: 12.5px; font-weight: 600; color: var(--text); }
.hb-strip-id {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--text-3);
}
.hb-strip-state { font-size: 11px; color: var(--text-3); }
.hb-strip.paused .hb-strip-state { color: var(--warn); }

/* 相位刻度：四态是真实枚举，当前态高亮 */
.hb-phases { margin-left: auto; display: flex; align-items: center; gap: 2px; }
.hb-ph {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 7px;
  border: 1px solid transparent;
  border-radius: 4px;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.04em;
  color: var(--text-3);
}
.hb-ph i { width: 5px; height: 5px; border-radius: 50%; background: currentColor; opacity: 0.45; }
.hb-ph.sleeping i { color: var(--text-3); }
.hb-ph.thinking i { color: var(--info); }
.hb-ph.acting i { color: var(--warn); }
.hb-ph.resting i { color: var(--ok); }
.hb-ph.on { border-color: var(--border); background: var(--panel); color: var(--text); }
.hb-ph.on i { opacity: 1; }

/* 方格纸：1 格 = 5 分钟（纯 CSS 结构线，不使用纹理贴图） */
.hb-strip-body {
  position: relative;
  height: 152px;
  background-color: var(--panel-2);
  background-image:
    repeating-linear-gradient(to right, color-mix(in srgb, var(--text) 7%, transparent) 0 1px, transparent 1px 12px),
    repeating-linear-gradient(to bottom, color-mix(in srgb, var(--text) 7%, transparent) 0 1px, transparent 1px 12px),
    repeating-linear-gradient(to right, color-mix(in srgb, var(--text) 13%, transparent) 0 1px, transparent 1px 60px),
    repeating-linear-gradient(to bottom, color-mix(in srgb, var(--text) 13%, transparent) 0 1px, transparent 1px 60px);
}
/* 深色下格线降一档，否则方格纸会盖过波形（局部降级，无法用单一令牌表达） */
:root[data-theme='dark'] .hb-strip-body {
  background-image:
    repeating-linear-gradient(to right, color-mix(in srgb, var(--text) 5%, transparent) 0 1px, transparent 1px 12px),
    repeating-linear-gradient(to bottom, color-mix(in srgb, var(--text) 5%, transparent) 0 1px, transparent 1px 12px),
    repeating-linear-gradient(to right, color-mix(in srgb, var(--text) 9%, transparent) 0 1px, transparent 1px 60px),
    repeating-linear-gradient(to bottom, color-mix(in srgb, var(--text) 9%, transparent) 0 1px, transparent 1px 60px);
}
.hb-strip.paused .hb-strip-body { opacity: 0.55; }

.hb-trace { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
.hb-trace-base {
  fill: none;
  stroke: color-mix(in srgb, var(--text-3) 55%, transparent);
  stroke-width: 1;
  stroke-dasharray: 3 5;
  vector-effect: non-scaling-stroke;
}
.hb-trace-line {
  fill: none;
  stroke: color-mix(in srgb, var(--text-2) 62%, transparent);
  stroke-width: 1.4;
  vector-effect: non-scaling-stroke;
  stroke-linejoin: round;
}
.hb-trace-live {
  fill: none;
  stroke: var(--accent);
  stroke-width: 1.6;
  vector-effect: non-scaling-stroke;
  stroke-linejoin: round;
}
.hb-pen-line {
  stroke: color-mix(in srgb, var(--accent) 45%, transparent);
  stroke-width: 1;
  stroke-dasharray: 2 4;
  vector-effect: non-scaling-stroke;
}
.hb-pen-dot { fill: var(--accent); animation: hb-pen-pulse 2.4s ease-in-out infinite; }
.hb-strip.paused .hb-pen-dot { animation: none; fill: var(--text-3); }
@keyframes hb-pen-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }

/* 机器打印参数块：压在方格纸上，纸底遮住格线，像监护仪左上角的打印区 */
.hb-print {
  position: absolute;
  left: 14px;
  top: 12px;
  z-index: 2;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--panel);
  overflow: hidden;
  box-shadow: var(--shadow-1);
}
.hb-pc {
  min-width: 108px;
  padding: 7px 10px 8px;
  border-right: 1px solid var(--border-soft);
  border-bottom: 1px solid var(--border-soft);
}
.hb-pc:nth-child(2n) { border-right: 0; }
.hb-pc:nth-child(n + 3) { border-bottom: 0; }
.hb-pc span {
  display: block;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.08em;
  color: var(--text-3);
}
.hb-pc b {
  display: inline-block;
  margin-top: 2px;
  font-family: var(--mono);
  font-size: 19px;
  font-weight: 600;
  letter-spacing: -0.02em;
  line-height: 1.15;
  color: var(--text);
}
.hb-pc b.sm { font-size: 12px; font-weight: 500; letter-spacing: 0; }
.hb-pc em {
  margin-left: 4px;
  font-style: normal;
  font-family: var(--sans);
  font-size: 10px;
  color: var(--text-3);
}

/* 撕线页脚：与页面其他页脚同档（10.5px mono），不能继承正文 13px */
.hb-strip-foot {
  padding: 8px 14px;
  font-family: var(--mono);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.02em;
  color: var(--text-3);
}
.hb-strip-foot b { color: var(--text-2); font-weight: 500; }
/* 右侧走普通行内流，避免 flex gap 把「· 还有」拆开撑宽 */
.hb-foot-side { white-space: nowrap; }

/* ═══════ 概览栅格 ═══════ */
.hb-ov-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.5fr) minmax(0, 1fr);
  gap: 16px;
  margin-top: 16px;
}
.hb-box {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  background: var(--panel);
  box-shadow: var(--shadow-1);
  overflow: hidden;
}
.hb-box-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 11px 14px;
  border-bottom: 1px solid var(--border-soft);
  background: var(--panel-2);
}
.hb-box-title { font-size: 12.5px; font-weight: 600; color: var(--text); }
.hb-box-mono {
  margin-left: auto;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--text-3);
}

/* ═══════ 节律条目（概览左） ═══════ */
.hb-rhythm { padding: 13px 14px 12px; }
.hb-rhythm + .hb-rhythm { border-top: 1px dashed var(--border-soft); }
.hb-rhythm-top { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
.hb-rhythm-name { font-size: 13px; font-weight: 600; letter-spacing: -0.005em; color: var(--text); }
.hb-rhythm-int {
  margin-left: auto;
  font-family: var(--mono);
  font-size: 10.5px;
  letter-spacing: 0.05em;
  color: var(--text-2);
}

/* 24 小时节拍轨：格线 = 2 小时，安静带 = quietHours，节拍 = 预计触发点 */
.hb-rail { margin-top: 10px; }
.hb-rail-track {
  position: relative;
  height: 30px;
  border: 1px solid var(--border-soft);
  border-radius: 4px;
  background-color: var(--panel-2);
  background-image: repeating-linear-gradient(90deg, var(--border-soft) 0 1px, transparent 1px 8.3333%);
  overflow: hidden;
}
.hb-quiet {
  position: absolute;
  top: 0;
  bottom: 0;
  background: var(--neutral-soft);
  border-left: 1px dashed var(--border);
  border-right: 1px dashed var(--border);
}
.hb-tick {
  position: absolute;
  bottom: 5px;
  width: 2px;
  height: 9px;
  border-radius: 1px;
  background: color-mix(in srgb, var(--accent) 68%, transparent);
}
.hb-quiet-label {
  position: absolute;
  top: 4px;
  left: 50%;
  transform: translateX(-50%);
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.04em;
  color: var(--text-3);
  white-space: nowrap;
}
.hb-rail-axis {
  display: flex;
  justify-content: space-between;
  margin-top: 3px;
  padding: 0 1px;
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text-3);
}
.hb-rhythm-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  margin-top: 7px;
  font-size: 10.5px;
  color: var(--text-3);
}
.hb-rhythm-meta b { color: var(--text-2); font-weight: 500; font-family: var(--mono); }

/* ═══════ 最近心跳（概览右） ═══════ */
.hb-beat-list { display: flex; flex-direction: column; flex: 1; }
.hb-beat {
  display: grid;
  grid-template-columns: 46px 14px 64px minmax(0, 1fr);
  align-items: baseline;
  gap: 8px;
  padding: 8px 14px;
  border-bottom: 1px dashed var(--border-soft);
  font-size: 11.5px;
  cursor: pointer;
  transition: background 0.12s;
}
.hb-beat:hover { background: var(--hover); }
.hb-beat:last-child { border-bottom: 0; }
.hb-beat-t { font-family: var(--mono); font-size: 10.5px; color: var(--text-3); }
.hb-beat-g { font-family: var(--mono); font-size: 11px; text-align: center; }
.hb-beat-g.ok { color: var(--ok); }
.hb-beat-g.fail { color: var(--danger); }
.hb-beat-g.skip, .hb-beat-g.idle { color: var(--text-3); }
.hb-beat-rule {
  color: var(--text-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.hb-beat-txt {
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.hb-beat-txt.mute { color: var(--text-3); }

.hb-box-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: auto;
  padding: 8px 14px;
  border-top: 1px solid var(--border-soft);
  background: var(--panel-2);
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text-3);
}
.hb-link-btn {
  border: 0;
  background: transparent;
  padding: 0;
  font-family: var(--sans);
  font-size: 11px;
  color: var(--accent);
  cursor: pointer;
}
.hb-link-btn:hover { color: var(--accent-hover); }

/* ═══════ 实时思考流 ═══════ */
.hb-stream {
  margin-top: 16px;
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  background: var(--panel);
  box-shadow: var(--shadow-1);
  overflow: hidden;
}
.hb-stream-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border-soft);
  background: var(--panel-2);
}
.hb-stream-title { font-size: 12.5px; font-weight: 600; color: var(--text); }
.hb-live {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.1em;
  color: var(--accent);
}
.hb-live i {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--accent);
  animation: hb-rec-pulse 1.4s ease-in-out infinite;
}
.hb-stream-hint { margin-left: auto; font-family: var(--mono); font-size: 10px; color: var(--text-3); }
.hb-stream-body {
  max-height: 248px;
  overflow-y: auto;
  scrollbar-gutter: stable;
  padding: 8px 14px 10px;
  font-family: var(--mono);
  font-size: 11.5px;
  line-height: 1.95;
}
.hb-th { display: flex; align-items: baseline; gap: 9px; }
.hb-th-ts { flex: none; font-size: 10px; color: var(--text-3); }
.hb-role {
  flex: none;
  min-width: 30px;
  padding: 0 5px;
  border-radius: 3px;
  font-size: 10px;
  line-height: 16px;
  text-align: center;
  letter-spacing: 0.04em;
}
.hb-role.think { background: var(--warn-bg); color: var(--warn); }
.hb-role.tool { background: var(--accent-soft); color: var(--accent); }
.hb-role.result { background: var(--ok-soft); color: var(--ok); }
.hb-role.content { background: var(--chip-bg); color: var(--text-2); }
.hb-role.reflect { background: color-mix(in srgb, var(--info) 15%, var(--panel)); color: var(--info); }
.hb-role.error { background: var(--danger-soft); color: var(--danger); }
.hb-th-txt { min-width: 0; color: var(--text-2); word-break: break-word; }

/* ═══════ 规则页：节律程序卡 ═══════ */
.hb-rule-list { display: flex; flex-direction: column; gap: 14px; }
.hb-rule-card {
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  background: var(--panel);
  box-shadow: var(--shadow-1);
  overflow: hidden;
  transition: border-color 0.12s;
}
.hb-rule-card:hover { border-color: var(--text-3); }
/* 停用：降一档底色 + 虚线状态签，不隐藏（仍可编辑启停） */
.hb-rule-card.off { background: var(--panel-2); }
.hb-rule-card.off .hb-rule-grid { opacity: 0.55; }

.hb-rule-top { display: flex; align-items: flex-start; gap: 12px; padding: 14px 16px 12px; }
.hb-rule-no {
  flex: none;
  margin-top: 2px;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.1em;
  color: var(--text-3);
}
.hb-rule-head { min-width: 0; flex: 1; }
.hb-rule-head h3 {
  display: flex;
  align-items: center;
  gap: 7px;
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text);
  flex-wrap: wrap;
}
.hb-rule-head p { margin: 3px 0 0; font-size: 11.5px; color: var(--text-3); line-height: 1.5; }
.hb-switch-wrap { padding: 2px 0 0; border: 0; background: transparent; cursor: pointer; display: inline-flex; }

.hb-rule-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 268px;
  gap: 18px;
  align-items: center;
  padding: 0 16px 14px;
}
.hb-rule-rhythm .hb-rail { margin-top: 0; }
.hb-rule-actions { border-left: 1px solid var(--border-soft); padding-left: 16px; }
.hb-mini-label {
  margin-bottom: 7px;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--text-3);
}
.hb-act {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  padding: 4px 0;
  border-bottom: 1px dashed var(--border-soft);
  font-size: 11px;
  line-height: 1.55;
  color: var(--text-2);
}
.hb-act:last-child { border-bottom: 0; }
.hb-act-type {
  flex: none;
  min-width: 28px;
  padding: 0 4px;
  border-radius: 3px;
  font-family: var(--mono);
  font-size: 10px;
  line-height: 16px;
  text-align: center;
}
.hb-act-type.think { background: var(--warn-bg); color: var(--warn); }
.hb-act-type.notify { background: var(--accent-soft); color: var(--accent); }
.hb-act-type.execute { background: var(--chip-bg); color: var(--text-2); }
.hb-act-type.reflect { background: color-mix(in srgb, var(--info) 15%, var(--panel)); color: var(--info); }
.hb-act-txt {
  min-width: 0;
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}

.hb-rule-foot { background: var(--panel-2); padding: 7px 14px; }
.hb-foot-actions { display: flex; align-items: center; gap: 4px; }
.hb-foot-note { font-family: var(--mono); font-size: 10px; color: var(--text-3); }

/* 范式模板：从模板起步，不是「功能推荐」 */
.hb-template-block { margin-top: 22px; }
.hb-template-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}
.hb-tmpl {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 11px 12px;
  border: 1px dashed var(--border);
  border-radius: var(--r-md);
  background: var(--panel);
  text-align: left;
  font-family: inherit;
  cursor: pointer;
  transition: border-color 0.12s, background 0.12s;
}
.hb-tmpl:hover { border-color: var(--accent); background: var(--accent-soft); }
.hb-tmpl b { font-size: 12px; font-weight: 600; color: var(--text); }
.hb-tmpl span { font-size: 10.5px; color: var(--text-3); line-height: 1.5; }
.hb-tmpl em {
  margin-top: 3px;
  font-style: normal;
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text-2);
}

/* ═══════ 日志页：记录纸卷 ═══════ */
.hb-log-actions { display: flex; align-items: center; gap: 6px; flex: none; }
.hb-log-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}
.hb-select, .hb-date {
  height: 30px;
  padding: 0 8px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--panel);
  color: var(--text-2);
  font-size: 11.5px;
  font-family: inherit;
  outline: none;
}
.hb-select:focus, .hb-date:focus { border-color: var(--text-3); }
.hb-date { font-family: var(--mono); font-size: 11px; color: var(--text-2); }
.hb-toolbar-sep { font-family: var(--mono); font-size: 10px; color: var(--text-3); }
.hb-toolbar-note {
  margin-left: auto;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.03em;
  color: var(--text-3);
}
.hb-toolbar-note b { color: var(--text-2); font-weight: 500; }

.hb-roll {
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  background: var(--panel);
  box-shadow: var(--shadow-1);
  overflow: hidden;
}
/* 纸卷分段头：日期 + 当天条数，像从纸卷上折出的一道折痕 */
.hb-roll-seg {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 16px;
  border-top: 1px solid var(--border-soft);
  border-bottom: 1px solid var(--border-soft);
  background: var(--panel-2);
}
.hb-roll-seg:first-child { border-top: 0; }
.hb-seg-day { font-family: var(--mono); font-size: 10.5px; letter-spacing: 0.08em; color: var(--text-2); }
.hb-seg-today { font-family: var(--mono); font-size: 10px; color: var(--accent); letter-spacing: 0.06em; }
.hb-seg-rule { flex: 1; height: 1px; background: var(--border-soft); }
.hb-seg-meta { font-family: var(--mono); font-size: 10px; color: var(--text-3); }

.hb-log-row {
  display: grid;
  grid-template-columns: 64px 18px minmax(0, 1fr) auto;
  gap: 10px;
  align-items: flex-start;
  padding: 9px 16px;
  border-bottom: 1px dashed var(--border-soft);
  cursor: pointer;
  transition: background 0.12s;
}
.hb-log-row:hover { background: var(--hover); }
.hb-log-time { font-family: var(--mono); font-size: 10.5px; color: var(--text-3); padding-top: 1px; }
.hb-log-mark { font-family: var(--mono); font-size: 12px; line-height: 1.2; text-align: center; }
.hb-log-mark.ok { color: var(--ok); }
.hb-log-mark.fail { color: var(--danger); }
.hb-log-mark.skip, .hb-log-mark.idle { color: var(--text-3); }
.hb-log-main { min-width: 0; }
.hb-log-line { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
.hb-log-rule { font-size: 11.5px; color: var(--text-2); }
.hb-log-dur, .hb-log-tok {
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text-3);
  white-space: nowrap;
}
.hb-log-txt {
  margin: 2px 0 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text);
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}
.hb-log-row.skipped .hb-log-txt, .hb-log-row.idle .hb-log-txt { color: var(--text-3); }
.hb-log-ops { display: flex; align-items: center; gap: 2px; opacity: 0.55; transition: opacity 0.12s; }
.hb-log-row:hover .hb-log-ops { opacity: 1; }
.hb-log-ops .icon-btn:disabled { opacity: 0.4; cursor: not-allowed; }

/* 段尾裁切线：两侧虚线 + 中间字标 */
.hb-roll-cut {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 16px;
  border-bottom: 1px solid var(--border-soft);
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text-3);
}
.hb-roll-cut::before, .hb-roll-cut::after {
  content: '';
  flex: 1;
  height: 1px;
  background: repeating-linear-gradient(90deg, var(--border) 0 4px, transparent 4px 8px);
}
.hb-roll-foot { background: var(--panel-2); padding: 7px 16px; }

/* ═══════ 心智页：迭代册 ═══════ */
.hb-mental-list { display: flex; flex-direction: column; gap: 14px; }
.hb-mc {
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  background: var(--panel);
  box-shadow: var(--shadow-1);
  overflow: hidden;
}
.hb-mc-head { display: flex; align-items: center; gap: 10px; padding: 12px 16px; flex-wrap: wrap; }
.hb-mc-label {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.12em;
  color: var(--text-3);
}
.hb-mc-id { min-width: 0; }
.hb-mc-head h3 { margin: 0; font-size: 13.5px; font-weight: 600; color: var(--text); }
.hb-mc-sub { margin: 2px 0 0; font-size: 10.5px; color: var(--text-3); }
.hb-mc-exec { margin-left: auto; font-family: var(--mono); font-size: 10.5px; color: var(--text-2); }
.hb-mc-body {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0 16px;
  padding: 0 16px 12px;
}
.hb-mc-col { min-width: 0; }
.hb-mc-col + .hb-mc-col { border-left: 1px solid var(--border-soft); padding-left: 16px; }

/* 最近迭代摘要：growthLog 的真实内容，填住右侧空档又不新增字段 */
.hb-gm { padding: 4px 0; border-bottom: 1px dashed var(--border-soft); }
.hb-gm:last-child { border-bottom: 0; }
.hb-gm span { font-family: var(--mono); font-size: 10px; color: var(--accent); letter-spacing: 0.03em; }
.hb-gm p {
  margin: 2px 0 0;
  font-size: 10.5px;
  line-height: 1.55;
  color: var(--text-2);
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}
.hb-dim-row {
  display: grid;
  grid-template-columns: 52px 22px minmax(0, 1fr);
  align-items: baseline;
  gap: 6px;
  padding: 5px 0;
  border-bottom: 1px dashed var(--border-soft);
  font-size: 11px;
}
.hb-dim-row:last-child { border-bottom: 0; }
.hb-dim-row > span:first-child { color: var(--text-3); }
.hb-dim-row b { font-family: var(--mono); font-size: 10px; font-weight: 500; color: var(--text-2); }
.hb-dim-first { min-width: 0; color: var(--text-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.hb-mc-foot { background: var(--panel-2); padding: 7px 14px; }

/* ═══════ 空态：一条规则都没有 ═══════ */
.hb-empty-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  margin-top: 16px;
  padding: 34px 20px 30px;
  border: 1px dashed var(--border);
  border-radius: var(--r-lg);
  background: var(--panel);
  text-align: center;
}
.hb-mt-lg { margin-top: 16px; }
.hb-plate {
  position: relative;
  width: 46px;
  height: 46px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--border-soft);
  border-radius: var(--r-md);
  background: var(--panel-2);
  color: var(--text-3);
  overflow: hidden;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.55);
}
.hb-plate::before {
  content: '';
  position: absolute;
  inset: 0;
  color: var(--text-2);
  opacity: 0.18;
  background-image: radial-gradient(currentColor 1px, transparent 1px);
  background-size: 8px 8px;
}
.hb-plate > * { position: relative; }
:root[data-theme='dark'] .hb-plate { box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06); }
.hb-empty-box h3 { margin: 13px 0 0; font-size: 14px; font-weight: 600; color: var(--text); }
.hb-empty-box p {
  margin: 5px 0 0;
  max-width: 380px;
  font-size: 11.5px;
  line-height: 1.65;
  color: var(--text-3);
}
.hb-empty-tmpl { display: flex; flex-wrap: wrap; justify-content: center; gap: 6px; margin-top: 14px; }
.hb-empty-box .btn-primary { margin-top: 14px; }

/* 列表内轻量空文案 */
.hb-empty-hint {
  padding: 18px 12px;
  text-align: center;
  font-size: 11.5px;
  color: var(--text-3);
}

/* ═══════ 通用小件：印章 / 按钮 ═══════ */
.hb-stamp {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 17px;
  padding: 0 5px;
  border: 1px solid currentColor;
  border-radius: 3px;
  font-family: var(--mono);
  font-size: 10px;
  font-weight: 400;
  letter-spacing: 0.04em;
  white-space: nowrap;
}
.hb-stamp i { width: 4px; height: 4px; border-radius: 50%; background: currentColor; }
.hb-stamp.ok { color: var(--ok); }
.hb-stamp.warn { color: var(--warn); }
.hb-stamp.danger { color: var(--danger); }
.hb-stamp.info { color: var(--info); }
.hb-stamp.mute { color: var(--text-3); border-style: dashed; }

.hb-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 30px;
  padding: 0 11px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--panel);
  color: var(--text-2);
  font-size: 12px;
  font-family: inherit;
  white-space: nowrap;
  cursor: pointer;
  transition: border-color 0.12s, color 0.12s, background 0.12s;
}
.hb-btn:hover { border-color: var(--text-3); color: var(--text); }
.hb-btn.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
.hb-btn.primary:hover { background: var(--accent-hover); border-color: var(--accent-hover); }
.hb-btn.danger { color: var(--danger); border-color: color-mix(in srgb, var(--danger) 35%, var(--border)); }
.hb-btn.danger:hover { background: var(--danger-soft); border-color: var(--danger); }
.hb-btn.sm { height: 26px; padding: 0 8px; font-size: 11px; }
.hb-btn[disabled] { opacity: 0.38; cursor: not-allowed; }

/* ═══════ 模态：保留全局 modal-overlay / modal-card（遮罩与动效），仅覆盖结构 ═══════ */
.modal-card.hb-modal {
  display: flex;
  flex-direction: column;
  width: min(760px, calc(100vw - 32px));
  max-width: calc(100vw - 32px);
  max-height: calc(100vh - 64px);
  padding: 0;
  border-radius: var(--r-lg);
  overflow: hidden;
}
.modal-card.hb-modal.slim { width: min(600px, calc(100vw - 32px)); }
.modal-card.hb-modal.sm { width: min(400px, calc(100vw - 32px)); }
.hb-modal-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 16px 12px;
  border-bottom: 1px solid var(--border-soft);
  background: var(--panel-2);
}
.hb-modal-head h3 { margin: 3px 0 0; font-size: 15px; font-weight: 600; color: var(--text); }
.hb-danger-title { color: var(--danger) !important; }
.hb-modal-close {
  border: 0;
  background: transparent;
  color: var(--text-3);
  font-size: 14px;
  line-height: 1;
  padding: 4px;
  cursor: pointer;
}
.hb-modal-close:hover { color: var(--text); }
.hb-modal-close svg { display: block; }
.hb-modal-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  scrollbar-gutter: stable;
  padding: 14px 16px 18px;
}
.hb-modal-foot {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 9px 16px;
  border-top: 1px solid var(--border-soft);
  background: var(--panel-2);
}
.hb-foot-note { margin-right: auto; font-family: var(--mono); font-size: 10px; color: var(--text-3); }

/* ═══════ 模态内表单 ═══════ */
.hb-form-row { margin-bottom: 11px; }
.hb-form-row > label { display: block; margin-bottom: 5px; font-size: 11px; color: var(--text-2); }
.hb-input {
  width: 100%;
  height: 32px;
  padding: 0 9px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--panel);
  color: var(--text);
  font-size: 12px;
  font-family: inherit;
  outline: none;
  box-sizing: border-box;
  transition: border-color 0.12s;
}
.hb-input:focus { border-color: var(--accent); }
select.hb-input { color: var(--text-2); }
textarea.hb-input { height: auto; padding: 8px 9px; line-height: 1.7; resize: vertical; }
.hb-form-grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.hb-form-grid-3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
.hb-mt { margin-top: 10px; }
.hb-mb { margin-bottom: 10px; }
.hb-form-sec {
  margin: 16px 0 10px;
  padding-top: 10px;
  border-top: 1px solid var(--border-soft);
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--text-3);
}
.hb-range-row { display: flex; align-items: center; gap: 8px; }
.hb-range-row .hb-input { width: 108px; font-family: var(--mono); }
.hb-range-row > span { font-size: 11px; color: var(--text-3); }
.hb-hint { margin: 0; font-size: 10.5px; color: var(--text-3); line-height: 1.5; }
.hb-check { display: flex; align-items: center; gap: 7px; font-size: 11.5px; color: var(--text-2); cursor: pointer; }
.hb-check input { accent-color: var(--accent); }
.hb-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.hb-mode-cards { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.hb-mode-card {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--panel);
  cursor: pointer;
  transition: border-color 0.12s, background 0.12s;
}
.hb-mode-card:hover { border-color: var(--text-3); }
.hb-mode-card:has(input:checked) { border-color: var(--accent); background: var(--accent-soft); }
.hb-mode-card input { margin-top: 2px; accent-color: var(--accent); }
.hb-mode-card b { display: block; font-size: 12px; font-weight: 600; color: var(--text); }
.hb-mode-card span { display: block; margin-top: 2px; font-size: 10.5px; line-height: 1.5; color: var(--text-3); }
.hb-action-edit-row {
  display: grid;
  grid-template-columns: 92px minmax(0, 1fr) 28px;
  gap: 8px;
  align-items: center;
  margin-bottom: 8px;
}
.hb-action-edit-row .hb-input { height: 30px; }

/* ═══════ 键值网格 / 详情 ═══════ */
.hb-kv-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 1px;
  border: 1px solid var(--border-soft);
  border-radius: var(--r-sm);
  background: var(--border-soft);
  overflow: hidden;
}
.hb-kv { padding: 8px 10px; background: var(--panel); }
.hb-kv span { display: block; font-size: 10px; color: var(--text-3); }
.hb-kv b { display: block; margin-top: 2px; font-size: 11.5px; font-weight: 500; color: var(--text); }
.hb-kv b.mono { font-family: var(--mono); }
.hb-kv b.ok { color: var(--ok); }
.hb-kv b.fail { color: var(--danger); }

.hb-md-box {
  padding: 10px 12px;
  border: 1px solid var(--border-soft);
  border-radius: var(--r-sm);
  background: var(--panel-2);
  font-size: 12px;
  line-height: 1.8;
  color: var(--text-2);
  max-height: 320px;
  overflow-y: auto;
  scrollbar-gutter: stable;
}
.hb-fb-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }

/* 心智详情：维度网格 + 版本脊 */
.hb-dim-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.hb-dim-grid.three { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.hb-dim-card {
  padding: 10px 11px;
  border: 1px solid var(--border-soft);
  border-radius: var(--r-sm);
  background: var(--panel);
}
.hb-dim-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 6px;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.06em;
  color: var(--text-3);
}
.hb-dim-title b { font-weight: 500; color: var(--text-2); }
.hb-dim-tags { display: flex; flex-wrap: wrap; gap: 4px; }
.hb-dim-tag {
  padding: 1px 6px;
  border: 1px solid var(--border-soft);
  border-radius: 3px;
  background: var(--panel-2);
  font-size: 10.5px;
  line-height: 17px;
  color: var(--text-2);
}
.hb-dim-tag.neg { color: var(--danger); border-color: color-mix(in srgb, var(--danger) 30%, var(--border-soft)); }
.hb-dim-tag.warn { color: var(--warn); border-color: color-mix(in srgb, var(--warn) 30%, var(--border-soft)); }
.hb-dim-empty { font-size: 10.5px; color: var(--text-3); }

.hb-growth { display: flex; flex-direction: column; }
.hb-growth-item {
  display: grid;
  grid-template-columns: 44px minmax(0, 1fr);
  gap: 12px;
  padding: 9px 0;
  border-bottom: 1px dashed var(--border-soft);
}
.hb-growth-item:last-child { border-bottom: 0; }
.hb-growth-ver {
  align-self: start;
  padding-top: 1px;
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--accent);
  border-right: 1px solid var(--border-soft);
}
.hb-gh { font-family: var(--mono); font-size: 10px; color: var(--text-3); }
.hb-growth-item p { margin: 3px 0 0; font-size: 11.5px; line-height: 1.65; color: var(--text-2); }

/* 确认弹窗正文 */
.hb-confirm-msg {
  margin: 0;
  font-family: inherit;
  font-size: 12.5px;
  line-height: 1.65;
  color: var(--text-2);
  white-space: pre-wrap;
  word-break: break-word;
}

/* ═══════ Toast 通知（语义色圆点，无 emoji） ═══════ */
.toast-container {
  position: fixed;
  top: 24px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 18px;
  border-radius: var(--r-lg);
  background: var(--panel);
  border: 1px solid var(--border);
  box-shadow: var(--shadow-2);
  z-index: var(--z-toast);
  font-size: 13px;
  color: var(--text);
  pointer-events: auto;
}
.toast-dot { width: 7px; height: 7px; border-radius: 50%; flex-shrink: 0; background: var(--text-3); }
.toast-container.success { border-color: var(--ok); }
.toast-container.success .toast-dot { background: var(--ok); }
.toast-container.error { border-color: var(--danger); }
.toast-container.error .toast-dot { background: var(--danger); }
.toast-container.info { border-color: var(--accent); }
.toast-container.info .toast-dot { background: var(--accent); }
.toast-message { white-space: nowrap; }
.toast-enter-active { transition: all 0.3s ease; }
.toast-leave-active { transition: all 0.25s ease; }
.toast-enter-from { opacity: 0; transform: translateX(-50%) translateY(-16px); }
.toast-leave-to { opacity: 0; transform: translateX(-50%) translateY(-16px); }

/* ═══════ 响应式 ═══════ */
@media (max-width: 1024px) {
  .hb-ov-grid { grid-template-columns: 1fr; }
  .hb-template-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 860px) {
  .hb-rule-grid { grid-template-columns: 1fr; gap: 12px; }
  .hb-rule-actions {
    border-left: 0;
    padding-left: 0;
    border-top: 1px solid var(--border-soft);
    padding-top: 10px;
  }
  .hb-mc-body { grid-template-columns: 1fr; gap: 0; }
  .hb-mc-col + .hb-mc-col {
    margin-top: 10px;
    padding-top: 6px;
    padding-left: 0;
    border-left: 0;
    border-top: 1px dashed var(--border-soft);
  }
}
@media (max-width: 760px) {
  .hb-header { flex-direction: column; align-items: flex-start; gap: 12px; }
  .hb-head-actions { width: 100%; }
  .page-sub { max-width: none; }
  .hb-strip-body { height: 144px; }
  .hb-print { left: 10px; top: 10px; }
  .hb-pc { min-width: 84px; padding: 6px 8px 7px; }
  .hb-pc b { font-size: 16px; }
  /* 相位在页头阶段签与打印块里仍然可见，窄屏不重复占位 */
  .hb-phases { display: none; }
  .hb-kv-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .hb-dim-grid, .hb-dim-grid.three { grid-template-columns: 1fr; }
  .hb-toolbar-note { margin-left: 0; width: 100%; }
  .hb-beat { grid-template-columns: 42px 14px 64px minmax(0, 1fr); }
  .hb-log-row { grid-template-columns: 58px 18px minmax(0, 1fr) auto; }
  .hb-log-ops { opacity: 1; }
  .hb-form-grid-3 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .modal-card.hb-modal { max-height: calc(100vh - 24px); }
}
@media (max-width: 560px) {
  .hb-beat { grid-template-columns: 42px 14px minmax(0, 1fr); }
  .hb-beat-rule { display: none; }
  .hb-log-tok { display: none; }
  .hb-toolbar-note { display: none; }
}
@media (prefers-reduced-motion: reduce) {
  .hb-rec-dot, .hb-pen-dot, .hb-live i { animation: none; }
}
</style>
