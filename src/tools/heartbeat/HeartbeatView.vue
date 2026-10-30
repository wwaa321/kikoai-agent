<script setup lang="ts">
import { ref, onMounted, computed, watch } from 'vue';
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

/** 当前活跃规则名称 */
const activeRuleName = computed(() => {
  if (store.state.activeRuleId) {
    const rule = store.rules.find(r => r.id === store.state.activeRuleId);
    return rule?.name || '-';
  }
  // 显示第一个启用的规则
  return store.enabledRules.length > 0 ? store.enabledRules[0].name : '-';
});

/** 当前活跃规则模型 */
const activeRuleModel = computed(() => {
  const rule = store.enabledRules.length > 0 ? store.enabledRules[0] : null;
  return rule?.modelConfig?.model || 'default';
});

/** 当前活跃规则模式（纯文字，图标由模板 svg 呈现） */
const activeRuleMode = computed(() => {
  const rule = store.enabledRules.length > 0 ? store.enabledRules[0] : null;
  return rule?.execMode === 'stationed' ? '驻守' : '外出';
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
  if (min < 60) return `${min}分钟`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}小时`;
  return `${Math.floor(hr / 24)}天`;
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
  // IPC 监听器已在 App.vue 层级注册，无需在此处重复注册
  // 切换页面时组件销毁，但监听器持续运行，切回时 loadState 同步最新状态
});
</script>

<template>
  <div class="heartbeat-view">
    <!-- 页头（页头范式：brand-label + h2 竖排，右侧阶段胶囊/计数/模式 chip）：
         标题 + 阶段胶囊 + 计数说明 + chip 操作 -->
    <div class="heartbeat-header">
      <div class="heartbeat-brand">
        <span class="brand-label">AGENT HEARTBEAT</span>
        <div class="title-row">
          <h2>心跳</h2>
          <span class="state-pill" :style="{ color: phaseColor }"><i :style="{ background: phaseColor }"></i>{{ phaseLabel }}</span>
          <span class="header-note">今日 {{ store.state.todayTriggerCount }} 次</span>
        </div>
      </div>
      <div class="header-right">
        <button
          class="chip"
          :class="store.state.globalExecMode === 'stationed' ? 'on-state' : 'mode-away'"
          @click="store.setExecMode(store.state.globalExecMode === 'stationed' ? 'away' : 'stationed')"
          :title="store.state.globalExecMode === 'stationed' ? '切换到外出模式' : '切换到驻守模式'"
        >
          <!-- 驻守=房子图标 / 外出=月亮图标 -->
          <svg v-if="store.state.globalExecMode === 'stationed'" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 10.5L12 3l9 7.5M5 9.5V20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9.5" stroke-linejoin="round"/><path d="M10 21v-6h4v6" stroke-linejoin="round"/></svg>
          <svg v-else width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M20 13A8 8 0 1 1 11 4a6.5 6.5 0 0 0 9 9z" stroke-linejoin="round"/></svg>
          {{ store.state.globalExecMode === 'stationed' ? '驻守' : '外出' }}
        </button>
        <button
          class="chip"
          :class="store.state.globallyEnabled ? 'on-state' : 'paused-state'"
          @click="store.toggleGlobal()"
        >
          <!-- 运行=播放三角 / 暂停=双竖线 -->
          <svg v-if="store.state.globallyEnabled" width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13l11-6.5z"/></svg>
          <svg v-else width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><rect x="7" y="5" width="3.5" height="14" rx="1"/><rect x="13.5" y="5" width="3.5" height="14" rx="1"/></svg>
          {{ store.state.globallyEnabled ? '运行中' : '已暂停' }}
        </button>
      </div>
    </div>

    <!-- 标签页 -->
    <div class="tab-bar">
      <button
        v-for="tab in (['overview', 'rules', 'logs', 'mental'] as const)"
        :key="tab"
        class="tab-btn"
        :class="{ active: activeTab === tab }"
        @click="activeTab = tab"
      >
        {{ { overview: '概览', rules: '规则', logs: '日志', mental: '心智' }[tab] }}
      </button>
    </div>

    <!-- ═══════ 概览面板 ═══════ -->
    <div v-if="activeTab === 'overview'" class="tab-content">
      <!-- ECG 心跳曲线卡（demo 设计语言：live-dot + 网格基线 + 分段波形）：
           归属概览面板——曲线是运行状态的一部分，不应在规则/日志/心智 tab 下常驻 -->
      <div class="ecg-card" v-if="store.wavePoints.length > 0">
        <div class="ecg-head">
          <span class="live-dot" :class="{ paused: !store.state.globallyEnabled }"></span>
          <span>心跳曲线</span>
          <span class="last">上次心跳 · {{ store.logs.length > 0 ? formatTime(store.logs[0].createdAt) : '—' }}</span>
        </div>
        <div class="ecg-body">
          <svg class="wave-svg" viewBox="0 0 240 40" preserveAspectRatio="none">
            <!-- 网格基线（border-soft 三条横线） -->
            <line class="ecg-grid-line" x1="0" y1="10" x2="240" y2="10" />
            <line class="ecg-grid-line" x1="0" y1="20" x2="240" y2="20" />
            <line class="ecg-grid-line" x1="0" y1="30" x2="240" y2="30" />
            <!-- 休眠区段（ghost 灰） -->
            <polyline
              :points="store.wavePoints
                .filter(p => p.phase === 'sleeping')
                .map((p, i, arr) => `${(i / Math.max(arr.length - 1, 1)) * 240},${40 - p.value * 40}`)
                .join(' ')"
              fill="none" class="wave-ghost" stroke-width="1"
            />
            <!-- 思考区段（info 蓝） -->
            <polyline
              :points="store.wavePoints
                .filter(p => p.phase === 'thinking')
                .map((p, i, arr) => `${(i / Math.max(arr.length - 1, 1)) * 240},${40 - p.value * 40}`)
                .join(' ')"
              fill="none" class="wave-thinking" stroke-width="1.5"
            />
            <!-- 全段波形（accent） -->
            <polyline
              :points="store.wavePoints.map((p, i) => `${(i / Math.max(store.wavePoints.length - 1, 1)) * 240},${40 - p.value * 40}`).join(' ')"
              fill="none" class="wave-all" stroke-width="1.5"
            />
          </svg>
          <span class="ecg-label">{{ phaseLabel }} · {{ store.state.globalExecMode === 'stationed' ? '驻守模式' : '外出模式' }}</span>
        </div>
      </div>
      <!-- 状态卡片 + 最近摘要 -->
      <div class="overview-top">
        <!-- 生命体征状态卡片（挂全局 .card 底座） -->
        <div class="vital-card card">
          <div class="vital-rate">
            <span class="rate-value" :class="{ pulsing: store.state.phase === 'thinking' }">{{ heartbeatRateText }}</span>
            <span class="rate-unit">次/时</span>
          </div>
          <div class="vital-rows">
            <div class="vital-row">
              <span class="vital-label">阶段</span>
              <span class="vital-val" :style="{ color: phaseColor }">{{ phaseLabel }}</span>
            </div>
            <div class="vital-row">
              <span class="vital-label">今日</span>
              <span class="vital-val">{{ store.state.todayTriggerCount }} 次</span>
            </div>
            <div class="vital-row">
              <span class="vital-label">规则</span>
              <span class="vital-val">{{ activeRuleName }}</span>
            </div>
            <div class="vital-row">
              <span class="vital-label">模式</span>
              <span class="vital-val">{{ activeRuleMode }}</span>
            </div>
            <div class="vital-row">
              <span class="vital-label">模型</span>
              <span class="vital-val">{{ activeRuleModel }}</span>
            </div>
          </div>
        </div>

        <!-- 最近心跳（beat-row 语言：mono 时间 + 规则胶囊 + 状态符号 + 摘要） -->
        <div class="recent-summary card">
          <div class="section-title">最近心跳</div>
          <div class="recent-list">
            <div v-for="log in store.logs.slice(0, 5)" :key="log.id" class="recent-item" @click="openLogDetail(log)">
              <span class="recent-time">{{ formatTime(log.createdAt) }}</span>
              <span class="recent-rule">{{ log.ruleName }}</span>
              <span class="recent-status" :class="log.status">
                {{ { success: '&#10003;', failed: '&#10007;', skipped: '&#10145;', idle: '&#8212;' }[log.status] || '-' }}
              </span>
              <span class="recent-hint" v-if="log.thinking">{{ log.thinking.substring(0, 40) }}...</span>
            </div>
            <div v-if="store.logs.length === 0" class="empty-hint">暂无心跳记录</div>
          </div>
        </div>
      </div>

      <!-- 实时思考流（stream-card 语言：head 带 LIVE 呼吸点 + mono 正文 + role 语义色标签） -->
      <div class="thought-stream card" v-if="store.thoughtStream.length > 0">
        <div class="stream-head">
          <span class="t">实时思考流</span>
          <span class="live"><i></i>LIVE</span>
        </div>
        <div class="thought-list">
          <div
            v-for="(entry, i) in store.thoughtStream.slice(-20)"
            :key="i + '-' + entry.type"
            class="thought-item"
            :class="entry.type"
          >
            <span class="thought-tag" :class="entry.type">
              {{ entry.type === 'thinking' ? '思考' : entry.type === 'tool_call' ? '工具' : entry.type === 'tool_result' ? '结果' : entry.type === 'reflect' ? '反思' : entry.type }}
            </span>
            <span class="thought-content">
              {{ entry.content || entry.tool || entry.result || '' }}
            </span>
          </div>
        </div>
      </div>

      <!-- 规则概览卡片（rule-card 语言：accent-soft 图标块 + mono meta） -->
      <div class="rules-overview">
        <div class="section-title">活跃规则</div>
        <div class="rule-cards">
          <div
            v-for="rule in store.enabledRules"
            :key="rule.id"
            class="rule-card card card-hover"
            :class="{ active: store.state.activeRuleId === rule.id }"
            @click="triggerManual(rule.id)"
          >
            <span class="rule-icon">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 12a8 8 0 0 1 16 0v5a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3M4 12v5a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H4" stroke-linejoin="round"/></svg>
            </span>
            <div class="rule-card-info">
              <div class="rule-card-name">{{ rule.name }}</div>
              <div class="rule-card-meta">
                {{ formatInterval(rule.trigger.interval) }} / {{ rule.execMode === 'stationed' ? '驻守' : '外出' }}
              </div>
            </div>
            <div class="rule-card-badges">
              <span class="badge" v-if="rule.mentalUnit.enabled" @click.stop="openMentalDetail(rule.id)">
                心智 v{{ store.mentalModels[rule.id]?.version ?? 0 }}
              </span>
              <span class="badge" v-if="rule.modelConfig?.model">{{ rule.modelConfig.model }}</span>
            </div>
          </div>
          <div v-if="store.enabledRules.length === 0" class="empty-hint">
            暂无活跃规则，请先创建规则
          </div>
        </div>
      </div>
    </div>

    <!-- ═══════ 规则管理面板 ═══════ -->
    <div v-if="activeTab === 'rules'" class="tab-content">
      <div class="rules-toolbar">
        <button class="btn-primary" @click="openCreateRule()">+ 新建规则</button>
      </div>

      <!-- 规则列表 -->
      <div class="rule-list">
        <div v-for="rule in store.rules" :key="rule.id" class="rule-item card card-hover">
          <div class="rule-item-left">
            <button
              class="rule-toggle"
              :class="{ on: rule.enabled }"
              @click="store.toggleRule(rule.id)"
            >
              {{ rule.enabled ? 'ON' : 'OFF' }}
            </button>
            <div class="rule-item-info">
              <div class="rule-item-name">{{ rule.name }}</div>
              <div class="rule-item-meta">
                {{ formatInterval(rule.trigger.interval) }}
                / {{ rule.execMode === 'stationed' ? '驻守' : '外出' }}
                <span v-if="rule.mentalUnit.enabled"> / 心智</span>
                <span v-if="rule.modelConfig?.model"> / {{ rule.modelConfig.model }}</span>
              </div>
            </div>
          </div>
          <div class="rule-item-actions">
            <button class="icon-btn" @click="triggerManual(rule.id)" title="手动触发">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13l11-6.5z"/></svg>
            </button>
            <button class="icon-btn" @click="openFeedbackModal(rule)" title="效果反馈" :class="{ 'has-feedback': rule.feedbackText }">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M9 11.5l2 2 4-4.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M5 4h14a1 1 0 0 1 1 1v13l-3.5-2.5H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z" stroke-linejoin="round"/></svg>
            </button>
            <button class="icon-btn" @click="openEditRule(rule)" title="编辑">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 20h4L19.5 8.5a2.1 2.1 0 0 0-3-3L5 17v3z" stroke-linejoin="round"/></svg>
            </button>
            <button class="icon-btn danger" @click="deleteRule(rule.id)" title="删除">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-12M9 7V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3" stroke-linecap="round" stroke-linejoin="round"/></svg>
            </button>
          </div>
        </div>
        <div v-if="store.rules.length === 0" class="empty-hint">
          还没有心跳规则，点击上方按钮创建
        </div>
      </div>

      <!-- 快速创建模板 -->
      <div class="template-section">
        <div class="section-title">快速创建</div>
        <div class="template-chips">
          <button
            v-for="tmpl in templates"
            :key="tmpl.id"
            class="chip"
            @click="openCreateRule(tmpl.id)"
          >
            {{ tmpl.name }}
          </button>
        </div>
      </div>
    </div>

    <!-- ═══════ 日志面板 ═══════ -->
    <div v-if="activeTab === 'logs'" class="tab-content">
      <div class="logs-toolbar">
        <select v-model="logStatusFilter" class="filter-select" @change="applyLogFilters">
          <option value="">全部状态</option>
          <option value="success">成功</option>
          <option value="failed">失败</option>
          <option value="skipped">跳过</option>
          <option value="idle">空闲</option>
        </select>
        <select v-model="logRuleFilter" class="filter-select" @change="applyLogFilters">
          <option value="">全部规则</option>
          <option v-for="rule in store.rules" :key="rule.id" :value="rule.id">{{ rule.name }}</option>
        </select>
        <input type="date" v-model="logStartDate" class="filter-date" title="起始日期" @change="applyLogFilters" />
        <input type="date" v-model="logEndDate" class="filter-date" title="结束日期" @change="applyLogFilters" />
        <button class="chip chip-sm" @click="logStartDate = ''; logEndDate = ''; applyLogFilters()">重置日期</button>
      </div>
      <div class="logs-actions">
        <button class="chip chip-sm" :disabled="archiving" @click="handleArchiveLogs">
          {{ archiving ? '归档中...' : '归档旧日志' }}
        </button>
        <button class="chip chip-sm btn-danger" :disabled="cleaning" @click="handleCleanupArchived">
          {{ cleaning ? '清理中...' : '清理归档' }}
        </button>
      </div>
      <div class="log-list">
        <div v-for="log in filteredLogs" :key="log.id" class="log-item card card-hover" :class="log.status">
          <div class="log-item-main" @click="openLogDetail(log)">
            <div class="log-item-header">
              <span class="log-rule-name">{{ log.ruleName }}</span>
              <span class="status-pill" :class="log.status === 'success' ? 'ok' : log.status === 'failed' ? 'danger' : 'neutral'">
                <i></i>{{ { success: '成功', failed: '失败', skipped: '跳过', idle: '空闲' }[log.status] || log.status }}
              </span>
            </div>
            <div class="log-thinking" v-if="log.thinking">
              {{ log.thinking.substring(0, 150) }}
            </div>
            <div class="log-meta">
              <span>{{ formatTime(log.createdAt) }}</span>
              <span>{{ formatDuration(log.durationMs) }}</span>
            </div>
          </div>
          <div class="log-item-actions">
            <button
              class="icon-btn"
              title="归档此日志"
              :disabled="operatingLogId === log.id"
              @click.stop="handleArchiveLog(log)"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 8l9-4.5L21 8l-9 4.5z" stroke-linejoin="round"/><path d="M3 8v8l9 4.5 9-4.5V8M12 12.5V20.5" stroke-linejoin="round"/></svg>
            </button>
            <button
              class="icon-btn danger"
              title="删除此日志"
              :disabled="operatingLogId === log.id"
              @click.stop="handleDeleteLog(log)"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-12M9 7V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3" stroke-linecap="round" stroke-linejoin="round"/></svg>
            </button>
          </div>
        </div>
        <div v-if="filteredLogs.length === 0" class="empty-hint">暂无心跳日志</div>
        <button
          v-if="store.logsHasMore"
          class="chip load-more"
          @click="store.loadMoreLogs()"
        >
          加载更多
        </button>
      </div>
    </div>

    <!-- ═══════ 心智面板 ═══════ -->
    <div v-if="activeTab === 'mental'" class="tab-content">
      <div class="section-title">心智模型</div>
      <div v-for="rule in store.rules.filter(r => r.mentalUnit.enabled)" :key="rule.id" class="mental-card card">
        <div class="mental-card-header" @click="openMentalDetail(rule.id)">
          <div>
            <span class="mental-rule-name">{{ rule.name }}</span>
            <span class="mental-version">v{{ store.mentalModels[rule.id]?.version ?? 0 }}</span>
          </div>
          <div class="mental-meta">
            执行 {{ store.mentalModels[rule.id]?.totalExecutions ?? 0 }} 次
            / 每 {{ rule.mentalUnit.iterationInterval }} 次迭代
          </div>
        </div>
        <!-- 自我画像摘要 -->
        <div class="mental-preview" v-if="store.mentalModels[rule.id]">
          <div class="mental-dimension">
            <span class="dim-label">擅长</span>
            <span class="dim-value">{{ (store.mentalModels[rule.id].selfPortrait.strengths || []).join('；') || '-' }}</span>
          </div>
          <div class="mental-dimension">
            <span class="dim-label">准则</span>
            <span class="dim-value">{{ (store.mentalModels[rule.id].behavioralGuidelines.shouldDo || []).join('；') || '-' }}</span>
          </div>
        </div>
        <div class="mental-actions">
          <button class="chip chip-sm" @click="openMentalDetail(rule.id)">查看详情</button>
          <button class="chip chip-sm approve" :disabled="mentalIterating" @click="triggerMentalIteration(rule.id)">
            {{ mentalIterating ? '迭代中...' : '触发迭代' }}
          </button>
          <button class="chip chip-sm reject" @click="resetMental(rule.id)">重置</button>
        </div>
      </div>
      <div v-if="!store.rules.some(r => r.mentalUnit.enabled)" class="empty-hint">
        没有启用心智模型的规则，编辑规则时可开启
      </div>
    </div>

    <!-- ═══════ 规则编辑弹窗（宽表单卡：全局 modal-xl + 本地 flex 滚动覆盖） ═══════ -->
    <Teleport to="body">
      <div v-if="showRuleEditor" class="modal-overlay" @click.self="showRuleEditor = false">
        <div class="modal-card modal-xl rule-editor" ref="showRuleEditorModalRef" v-bind="showRuleEditorModalAttrs">
          <div class="modal-header">
            <h3>{{ editingRule ? '编辑规则' : '新建规则' }}</h3>
            <button class="modal-close" @click="showRuleEditor = false">&#10005;</button>
          </div>
          <div class="modal-body">
            <!-- 基本信息 -->
            <div class="form-group">
              <label>规则名称 *</label>
              <input v-model="formName" placeholder="如：日常巡检" />
            </div>
            <div class="form-group">
              <label>描述</label>
              <input v-model="formDescription" placeholder="规则用途描述（可选）" />
            </div>

            <!-- 模板选择（仅新建时） -->
            <div v-if="!editingRule" class="form-section">选择模板</div>
            <div v-if="!editingRule" class="template-select-chips">
              <button
                class="chip"
                :class="{ active: formTemplateId === '' }"
                @click="formTemplateId = ''"
              >
                空白
              </button>
              <button
                v-for="tmpl in templates"
                :key="tmpl.id"
                class="chip"
                :class="{ active: formTemplateId === tmpl.id }"
                @click="formTemplateId = tmpl.id; applyTemplate(tmpl.id)"
              >
                {{ tmpl.name }}
              </button>
            </div>

            <!-- 触发条件 -->
            <div class="form-section">触发条件</div>
            <div class="form-group">
              <label>心跳间隔</label>
              <select v-model.number="formInterval">
                <option v-for="opt in intervalOptions" :key="opt.value" :value="opt.value">
                  {{ opt.label }}
                </option>
              </select>
            </div>
            <div class="form-group-inline">
              <div class="form-group half">
                <label>安静时段 开始</label>
                <input type="time" v-model="formQuietStart" />
              </div>
              <div class="form-group half">
                <label>安静时段 结束</label>
                <input type="time" v-model="formQuietEnd" />
              </div>
            </div>
            <div class="form-group">
              <label>每日触发上限 <span class="form-hint">（0 = 不限）</span></label>
              <input type="number" v-model.number="formMaxDailyTriggers" min="0" max="100" />
            </div>

            <!-- 执行模式 -->
            <div class="form-section">执行模式</div>
            <div class="form-group">
              <div class="radio-group">
                <label class="radio-label">
                  <input type="radio" v-model="formExecMode" value="stationed" />
                  <span>驻守模式</span>
                  <span class="radio-hint">用户在线时运行，通过通知反馈</span>
                </label>
                <label class="radio-label">
                  <input type="radio" v-model="formExecMode" value="away" />
                  <span>外出模式</span>
                  <span class="radio-hint">用户不在时自主执行，仅通知反馈</span>
                </label>
              </div>
            </div>

            <!-- 模型配置 -->
            <div class="form-section">模型配置</div>
            <div class="form-group">
              <label class="checkbox-label">
                <input type="checkbox" v-model="formUseCustomModel" />
                <span>使用自定义模型</span>
              </label>
            </div>
            <div v-if="formUseCustomModel" class="model-config">
              <div class="form-group">
                <label>模型</label>
                <select v-model="formModelName">
                  <option value="">选择模型</option>
                  <option v-for="m in availableModels.models" :key="m" :value="m">{{ m }}</option>
                </select>
              </div>
              <div class="form-group-inline">
                <div class="form-group half">
                  <label>Temperature</label>
                  <input type="number" v-model.number="formModelTemperature" min="0" max="2" step="0.1" />
                </div>
                <div class="form-group half">
                  <label>Max Tokens</label>
                  <input type="number" v-model.number="formModelMaxTokens" min="100" max="8000" step="100" />
                </div>
              </div>
            </div>

            <!-- 心智单元 -->
            <div class="form-section">心智单元</div>
            <div class="form-group">
              <label class="checkbox-label">
                <input type="checkbox" v-model="formMentalEnabled" />
                <span>启用心智模型</span>
              </label>
            </div>
            <div v-if="formMentalEnabled" class="mental-config">
              <div class="form-group-inline">
                <div class="form-group half">
                  <label>迭代间隔</label>
                  <input type="number" v-model.number="formIterationInterval" min="3" max="100" />
                  <span class="form-hint">次心跳触发一次迭代</span>
                </div>
                <div class="form-group half">
                  <label>画像容量</label>
                  <input type="number" v-model.number="formPortraitCapacity" min="3" max="10" />
                  <span class="form-hint">条/维度</span>
                </div>
              </div>
              <div class="form-group">
                <label class="checkbox-label">
                  <input type="checkbox" v-model="formNotifyOnIteration" />
                  <span>迭代后通知用户</span>
                </label>
              </div>
            </div>

            <!-- 行动列表 -->
            <div class="form-section">行动列表</div>
            <div class="action-list">
              <div v-for="(action, i) in formActions" :key="formActionKeys[i]" class="action-item">
                <select v-model="action.type" class="action-type">
                  <option v-for="(label, key) in actionTypeLabels" :key="key" :value="key">
                    {{ label }}
                  </option>
                </select>
                <input v-model="action.instruction" placeholder="行动指令描述" class="action-input" />
                <button
                  class="icon-btn danger"
                  title="删除该行动"
                  @click="removeAction(i)"
                  v-if="formActions.length > 1"
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M6 6l12 12M18 6L6 18" stroke-linecap="round"/></svg>
                </button>
              </div>
            </div>
            <button class="add-action-btn" @click="addAction">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 5v14M5 12h14" stroke-linecap="round"/></svg>
              <span>添加行动</span>
            </button>
          </div>
          <div class="modal-actions">
            <button class="btn-cancel" @click="showRuleEditor = false">取消</button>
            <button class="btn-save" @click="saveRule">保存</button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- ═══════ 规则效果反馈弹窗 ═══════ -->
    <Teleport to="body">
      <div v-if="showFeedbackModal" class="modal-overlay" @click.self="showFeedbackModal = false">
        <div class="modal-card" ref="showFeedbackModalRef" v-bind="showFeedbackModalAttrs">
          <div class="modal-header">
            <h3>效果反馈 — {{ feedbackRuleName }}</h3>
            <button class="modal-close" @click="showFeedbackModal = false">&#10005;</button>
          </div>
          <div class="modal-body">
            <p class="feedback-hint">
              告诉 Agent 这条规则执行效果如何，你的反馈会在心智迭代时被参考。
              可随时更新此内容。
            </p>
            <textarea
              v-model="feedbackText"
              class="feedback-textarea"
              placeholder="例如：通知太频繁了，希望只在有真正重要事项时才通知；或者：建议很精准，继续保持..."
              rows="6"
            ></textarea>
          </div>
          <div class="modal-actions">
            <button class="btn-cancel" @click="showFeedbackModal = false">取消</button>
            <button class="btn-save" @click="saveFeedback">保存</button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- ═══════ 日志详情弹窗 ═══════ -->
    <Teleport to="body">
      <div v-if="showLogDetail && logDetailData" class="modal-overlay" @click.self="showLogDetail = false">
        <div class="modal-card modal-lg" ref="showLogDetailModalRef" v-bind="showLogDetailModalAttrs">
          <div class="modal-header">
            <h3>日志详情</h3>
            <button class="modal-close" @click="showLogDetail = false">&#10005;</button>
          </div>
          <div class="modal-body">
            <div class="detail-row">
              <span class="detail-label">规则</span>
              <span>{{ logDetailData.ruleName }}</span>
            </div>
            <div class="detail-row">
              <span class="detail-label">状态</span>
              <span class="status-pill" :class="logDetailData.status === 'success' ? 'ok' : logDetailData.status === 'failed' ? 'danger' : 'neutral'">
                <i></i>{{ ({ success: '成功', failed: '失败', skipped: '跳过', idle: '空闲' } as Record<string, string>)[logDetailData.status] || logDetailData.status }}
              </span>
            </div>
            <div class="detail-row">
              <span class="detail-label">时间</span>
              <span>{{ formatTime(logDetailData.createdAt) }}</span>
            </div>
            <div class="detail-row">
              <span class="detail-label">耗时</span>
              <span>{{ formatDuration(logDetailData.durationMs) }}</span>
            </div>
            <div class="detail-row" v-if="logDetailData.model">
              <span class="detail-label">模型</span>
              <span>{{ logDetailData.model }}</span>
            </div>
            <div class="detail-row" v-if="logDetailData.skipReason">
              <span class="detail-label">跳过原因</span>
              <span>{{ logDetailData.skipReason }}</span>
            </div>
            <div class="detail-block" v-if="logDetailData.thinking">
              <span class="detail-label">Agent 输出</span>
              <!-- markdown 渲染（替代原 pre 纯文本）：Agent 输出天然携带 markdown 语法 -->
              <div class="detail-md">
                <MarkdownText :content="logDetailData.thinking" mode="full" />
              </div>
            </div>
            <!-- 轻量反馈标记 -->
            <div class="detail-block log-feedback-section">
              <span class="detail-label">这次执行效果如何？</span>
              <div class="log-feedback-buttons">
                <button
                  class="feedback-mark-btn"
                  :class="{ active: logDetailData.feedbackScore === 1 }"
                  @click="setLogFeedback(logDetailData, 1)"
                >有帮助</button>
                <button
                  class="feedback-mark-btn"
                  :class="{ active: logDetailData.feedbackScore === -1 }"
                  @click="setLogFeedback(logDetailData, -1)"
                >无帮助</button>
              </div>
            </div>
          </div>
          <div class="modal-actions">
            <button class="btn-cancel" @click="showLogDetail = false">关闭</button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- ═══════ 心智模型详情弹窗 ═══════ -->
    <Teleport to="body">
      <div v-if="showMentalDetail && mentalDetailModel" class="modal-overlay" @click.self="showMentalDetail = false">
        <div class="modal-card modal-lg" ref="showMentalDetailModalRef" v-bind="showMentalDetailModalAttrs">
          <div class="modal-header">
            <h3>心智模型 v{{ mentalDetailModel.version }}</h3>
            <button class="modal-close" @click="showMentalDetail = false">&#10005;</button>
          </div>
          <div class="modal-body">
            <div class="detail-row">
              <span class="detail-label">累计执行</span>
              <span>{{ mentalDetailModel.totalExecutions }} 次</span>
            </div>
            <div class="detail-row">
              <span class="detail-label">上次迭代</span>
              <span>{{ formatTime(mentalDetailModel.lastIterationAt) }}</span>
            </div>

            <!-- 自我画像 -->
            <div class="mental-section">自我画像</div>
            <div class="mental-dim-grid">
              <div class="mental-dim-item" v-for="(items, key) in mentalDetailModel.selfPortrait" :key="key">
                <div class="dim-title">{{ { strengths: '擅长', weaknesses: '不擅长', userPreferences: '用户偏好', behaviorPatterns: '行为模式' }[key] }}</div>
                <div v-if="(items as string[]).length > 0" class="dim-tags">
                  <span v-for="(item, i) in items" :key="item + '-' + i" class="dim-tag">{{ item }}</span>
                </div>
                <div v-else class="dim-empty">暂无</div>
              </div>
            </div>

            <!-- 行为准则 -->
            <div class="mental-section">行为准则</div>
            <div class="mental-dim-grid">
              <div class="mental-dim-item" v-for="(items, key) in mentalDetailModel.behavioralGuidelines" :key="key">
                <div class="dim-title">{{ { shouldDo: '应该做', shouldNotDo: '不应该做', caveats: '注意事项' }[key] }}</div>
                <div v-if="(items as string[]).length > 0" class="dim-tags">
                  <span v-for="(item, i) in items" :key="item + '-' + i" class="dim-tag" :class="key === 'shouldNotDo' ? 'tag-negative' : key === 'caveats' ? 'tag-warning' : ''">{{ item }}</span>
                </div>
                <div v-else class="dim-empty">暂无</div>
              </div>
            </div>

            <!-- 成长轨迹 -->
            <div class="mental-section">成长轨迹</div>
            <div class="growth-list">
              <div v-for="log in (mentalDetailModel.growthLog || []).slice().reverse()" :key="log.version" class="growth-item">
                <div class="growth-header">
                  <span class="growth-ver">v{{ log.version }}</span>
                  <span class="growth-time">{{ formatTime(log.timestamp) }}</span>
                </div>
                <div class="growth-summary">{{ log.summary }}</div>
              </div>
              <div v-if="!mentalDetailModel.growthLog?.length" class="dim-empty">尚未产生迭代</div>
            </div>
          </div>
          <div class="modal-actions">
            <button class="btn-save" :disabled="mentalIterating" @click="triggerMentalIteration(mentalDetailRuleId)">
              {{ mentalIterating ? '迭代中...' : '手动迭代' }}
            </button>
            <button class="btn-danger" @click="resetMental(mentalDetailRuleId); showMentalDetail = false">重置</button>
            <button class="btn-cancel" @click="showMentalDetail = false">关闭</button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- ═══════ 自定义确认弹窗（替代原生 confirm） ═══════ -->
    <Teleport to="body">
      <div v-if="showConfirm" class="modal-overlay" @click.self="handleConfirm(false)">
        <div class="modal-card modal-sm" ref="showConfirmModalRef" v-bind="showConfirmModalAttrs">
          <div class="modal-header">
            <h3 :class="{ 'confirm-danger-title': confirmDanger }">{{ confirmTitle }}</h3>
            <button class="modal-close" @click="handleConfirm(false)">&#10005;</button>
          </div>
          <div class="modal-body">
            <pre class="confirm-message">{{ confirmMessage }}</pre>
          </div>
          <div class="modal-actions">
            <button class="btn-cancel" @click="handleConfirm(false)">取消</button>
            <button
              :class="confirmDanger ? 'btn-danger' : 'btn-save'"
              @click="handleConfirm(true)"
            >确定</button>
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
/* ═══════ 布局骨架（阶段3 页头范式归一）：视图顶 38px 让位 TitleBar，页头固定、标签内容独立滚动 ═══════ */
.heartbeat-view {
  display: flex;
  flex-direction: column;
  height: 100%;
  padding: 38px 0 0;
  overflow: hidden;
}

/* ═══════ 页头（页头范式：20px 顶距 + 14px 底距 + 底部分隔线，与 MemoView 同规格） ═══════ */
.heartbeat-header {
  flex-shrink: 0;
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  padding: 20px 0 14px;
  border-bottom: 1px solid var(--border);
}
.heartbeat-brand { display: flex; flex-direction: column; gap: 2px; }
.brand-label {
  font-size: var(--fs-xs); letter-spacing: 1.5px;
  text-transform: uppercase; color: var(--text-3);
}
.title-row { display: flex; align-items: center; gap: 10px; }
.heartbeat-brand h2 { margin: 0; font-size: var(--fs-xl); font-weight: 500; color: var(--text); }
/* state-pill 中性底全局提供，阶段色由模板内联覆盖（动态色无法静态收编） */
.state-pill { background: var(--neutral-soft); }
.header-note { font-size: 12px; color: var(--text-3); }
.header-right { margin-left: auto; display: flex; align-items: center; gap: 8px; }
/* 外出模式：info 描边（驻守复用全局 chip.on-state 绿描边） */
.chip.mode-away { border-color: var(--info); color: var(--info); }

/* ═══════ ECG 心跳曲线卡（demo ecg-card 语言） ═══════ */
.ecg-card {
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  box-shadow: var(--shadow-1);
  overflow: hidden;
}
.ecg-head {
  display: flex; align-items: center; gap: 8px;
  padding: 9px 14px; border-bottom: 1px solid var(--border-soft);
  font-size: 12px; color: var(--text-3);
}
.live-dot {
  width: 6px; height: 6px; border-radius: 50%; flex: none;
  background: var(--accent);
  animation: phase-pulse 1.6s ease-in-out infinite;
}
.live-dot.paused { background: var(--text-3); animation: none; }
.ecg-head .last { margin-left: auto; font-family: var(--mono); font-size: 11px; }
.ecg-body { position: relative; padding: 8px 10px; }
.wave-svg { width: 100%; height: 40px; display: block; }
.ecg-grid-line { stroke: var(--border-soft); stroke-width: 1; }
.wave-ghost { stroke: var(--text-3); opacity: 0.45; }
.wave-thinking { stroke: var(--info); opacity: 0.7; }
.wave-all { stroke: var(--accent); opacity: 0.9; }
.ecg-label { position: absolute; right: 14px; bottom: 6px; font-size: 11px; color: var(--text-3); }
@keyframes phase-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.45; } }

/* ═══════ 页内 tab（demo p-tab 语言：下划线式，active 强调下边框） ═══════ */
.tab-bar { display: flex; gap: 4px; border-bottom: 1px solid var(--border-soft); }
.tab-btn {
  padding: 9px 13px; font-size: 13px; font-family: inherit;
  color: var(--text-2); background: transparent; border: none;
  border-bottom: 2px solid transparent; margin-bottom: -1px;
  cursor: pointer; transition: color 0.12s; white-space: nowrap;
}
.tab-btn:hover { color: var(--text); }
.tab-btn.active { color: var(--text); font-weight: 600; border-bottom-color: var(--accent); }

/* ═══════ 标签内容（页头固定后的独立滚动区：min-height 0 允许 flex 收缩，上下留白补回原根容器间距） ═══════ */
.tab-content { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 12px; padding: 12px 0 24px; }
/* 定高滚动容器内的直接子卡片禁止收缩：否则内容超高时卡片被纵向压扁（ECG 曲线不可见的问题根因） */
.tab-content > * { flex-shrink: 0; }
/* 分组标签（demo card-label 语言） */
.section-title {
  font-size: 11px; font-weight: 500; color: var(--text-3);
  letter-spacing: 0.05em; margin-bottom: 10px;
}

/* ═══════ 实时思考流（demo stream-card 语言：LIVE 呼吸点 + mono 正文 + role 语义色标签） ═══════ */
.thought-stream { overflow: hidden; }
.stream-head {
  display: flex; align-items: center; gap: 8px;
  padding: 10px 16px; border-bottom: 1px solid var(--border-soft);
}
.stream-head .t { font-size: 12.5px; font-weight: 600; color: var(--text); }
.stream-head .live {
  display: flex; align-items: center; gap: 4px;
  font-size: 10.5px; color: var(--accent); font-weight: 500; letter-spacing: 0.05em;
}
.stream-head .live i {
  width: 5px; height: 5px; border-radius: 50%;
  background: var(--accent);
  animation: phase-pulse 1.2s ease-in-out infinite;
}
.thought-list {
  padding: 10px 16px; max-height: 220px; overflow-y: auto;
  font-family: var(--mono); font-size: 12px; line-height: 2;
}
.thought-item { display: flex; gap: 10px; align-items: baseline; color: var(--text-2); }
/* role 标签语义色收编：结果=ok绿 / 工具=accent / 思考=warn琥珀 / 反思=purple 扩展色 */
.thought-tag {
  flex: none; font-size: 10px; font-weight: 600; font-family: var(--sans);
  padding: 1px 7px; border-radius: 4px;
  min-width: 32px; text-align: center; letter-spacing: 0.05em;
}
.thought-tag.thinking { background: var(--warn-bg); color: var(--warn); }
.thought-tag.tool_call { background: var(--accent-soft); color: var(--accent); }
.thought-tag.tool_result { background: var(--ok-soft); color: var(--ok); }
.thought-tag.reflect { background: var(--neutral-soft); color: var(--purple); }
.thought-content { word-break: break-all; }

/* ═══════ 活跃规则卡（demo rule-card 语言：accent-soft 图标块 + mono meta） ═══════ */
.rule-cards { display: flex; flex-direction: column; gap: 6px; }
.rule-card {
  display: flex; align-items: center; gap: 14px;
  padding: 14px 16px; cursor: pointer;
}
.rule-card.active { border-color: var(--accent); }
.rule-icon {
  width: 34px; height: 34px; border-radius: 9px; flex: none;
  background: var(--accent-soft); color: var(--accent);
  display: flex; align-items: center; justify-content: center;
}
.rule-card-info { min-width: 0; flex: 1; }
.rule-card-name { font-size: 13px; font-weight: 600; color: var(--text); }
.rule-card-meta { font-size: 11.5px; color: var(--text-3); margin-top: 2px; font-family: var(--mono); }
.rule-card-badges { display: flex; gap: 4px; }

/* ═══════ 规则管理 ═══════ */
.rules-toolbar { display: flex; gap: 8px; }
.rule-list { display: flex; flex-direction: column; gap: 6px; }
.rule-item {
  display: flex; justify-content: space-between; align-items: center;
  padding: 10px 14px;
}
.rule-item-left { display: flex; align-items: center; gap: 10px; }
.rule-toggle {
  padding: 2px 9px; font-size: 10.5px; font-weight: 700; font-family: var(--mono);
  border-radius: 99px; border: 1px solid var(--border);
  background: transparent; color: var(--text-3);
  cursor: pointer; transition: all 0.15s;
}
.rule-toggle.on { background: var(--ok); color: #fff; border-color: var(--ok); }
.rule-item-name { font-size: 13px; font-weight: 600; color: var(--text); }
.rule-item-meta { font-size: 11.5px; color: var(--text-3); font-family: var(--mono); margin-top: 2px; }
.rule-item-actions { display: flex; gap: 2px; }
/* 已有反馈的效果反馈按钮：ok 色 */
.rule-item-actions .icon-btn.has-feedback { color: var(--ok); }

/* 模板选择 chips（全局 .chip + .active） */
.template-section { margin-top: 8px; }
.template-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.template-select-chips { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 4px; }

/* ═══════ 日志面板 ═══════ */
.logs-toolbar { display: flex; gap: 6px; flex-wrap: wrap; }
.filter-select, .filter-date {
  height: 28px; padding: 0 8px; font-size: 12px; font-family: inherit;
  border-radius: 7px; border: 1px solid var(--border);
  background: var(--chip-bg); color: var(--text-2);
}
.filter-date { max-width: 130px; }
.logs-actions { display: flex; gap: 6px; }
.log-list { display: flex; flex-direction: column; gap: 6px; }
.log-item { display: flex; align-items: stretch; gap: 4px; padding: 8px 12px; }
.log-item-main { flex: 1; cursor: pointer; min-width: 0; }
.log-item-header { display: flex; justify-content: space-between; align-items: center; }
.log-rule-name { font-size: 12.5px; font-weight: 600; color: var(--text); }
.log-thinking { font-size: 12px; color: var(--text-2); margin-top: 4px; line-height: 1.4; word-break: break-all; }
.log-meta {
  display: flex; justify-content: space-between;
  font-size: 11px; color: var(--text-3); margin-top: 4px;
  font-family: var(--mono);
}
.log-item-actions { display: flex; align-items: center; gap: 2px; flex-shrink: 0; }
.log-item-actions .icon-btn:disabled { opacity: 0.4; cursor: not-allowed; }
.load-more { width: 100%; margin-top: 4px; }

/* ═══════ 心智面板 ═══════ */
.mental-card { padding: 14px 16px; display: flex; flex-direction: column; gap: 8px; }
.mental-card-header { display: flex; justify-content: space-between; align-items: center; cursor: pointer; }
.mental-rule-name { font-size: 13px; font-weight: 600; color: var(--text); }
.mental-version { font-size: 11px; color: var(--accent); margin-left: 6px; font-family: var(--mono); }
.mental-meta { font-size: 11.5px; color: var(--text-3); }
.mental-preview { display: flex; flex-direction: column; gap: 4px; }
.mental-dimension { display: flex; gap: 6px; font-size: 12px; }
.dim-label { color: var(--text-3); min-width: 36px; flex-shrink: 0; }
.dim-value { color: var(--text-2); word-break: break-all; }
.mental-actions { display: flex; gap: 6px; justify-content: flex-end; }
/* chip 语义变体：触发迭代=ok / 重置=danger */
.mental-actions .chip.approve { border-color: var(--ok); color: var(--ok); }
.mental-actions .chip.reject { border-color: var(--danger); color: var(--danger); }
.mental-actions .chip:disabled { opacity: 0.5; cursor: not-allowed; }

/* ═══════ 心智详情弹窗内容 ═══════ */
.mental-section {
  font-size: 11px; font-weight: 600; color: var(--accent);
  text-transform: uppercase; letter-spacing: 0.05em;
  margin-top: 12px; margin-bottom: 6px;
  border-top: 1px solid var(--border-soft); padding-top: 10px;
}
.mental-dim-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.mental-dim-item { padding: 6px 8px; background: var(--chip-bg); border-radius: var(--r-md); }
.dim-title { font-size: 11px; font-weight: 600; color: var(--text-3); margin-bottom: 4px; }
.dim-tags { display: flex; flex-wrap: wrap; gap: 3px; }
.dim-tag {
  font-size: 11px; padding: 1px 7px; border-radius: var(--r-sm);
  background: var(--accent-soft); color: var(--accent);
}
.dim-tag.tag-negative { background: var(--danger-soft); color: var(--danger); }
.dim-tag.tag-warning { background: var(--warn-bg); color: var(--warn); }
.dim-empty { font-size: 11px; color: var(--text-3); font-style: italic; }
.growth-list { display: flex; flex-direction: column; gap: 6px; max-height: 200px; overflow-y: auto; }
.growth-item { padding: 6px 8px; background: var(--chip-bg); border-radius: var(--r-md); }
.growth-header { display: flex; justify-content: space-between; font-size: 11px; color: var(--text-3); margin-bottom: 2px; font-family: var(--mono); }
.growth-ver { font-weight: 600; color: var(--accent); }
.growth-summary { font-size: 12px; color: var(--text-2); line-height: 1.4; }

/* ═══════ 详情弹窗通用 ═══════ */
.detail-row { display: flex; justify-content: space-between; align-items: center; padding: 4px 0; font-size: 12.5px; color: var(--text); }
.detail-label { color: var(--text-3); font-weight: 500; }
.detail-block { display: flex; flex-direction: column; gap: 4px; margin-top: 8px; }
/* Agent 输出 markdown 容器：沿用框体视觉与滚动上限 */
.detail-md {
  font-size: 12px; background: var(--panel-2); border: 1px solid var(--border);
  border-radius: var(--r-md); padding: 8px; max-height: 300px; overflow-y: auto;
}

/* ═══════ 弹窗（全局 modal 全套已挂，本地仅覆盖结构差异） ═══════ */
/* 模态 body：flex 纵向流（全局 modal-card padding 24px 外框保持） */
.modal-body { display: flex; flex-direction: column; gap: 12px; }
/* 宽表单卡（规则编辑）：覆盖为 header/body/actions 三段式 flex 滚动结构 */
.modal-card.rule-editor {
  display: flex; flex-direction: column; overflow: hidden; padding: 0;
}
.modal-card.rule-editor .modal-header {
  margin-bottom: 0; padding: 14px 20px;
  border-bottom: 1px solid var(--border-soft);
}
.modal-card.rule-editor .modal-body {
  flex: 1; overflow-y: auto; padding: 18px 20px;
}
.modal-card.rule-editor .modal-actions {
  margin-top: 0; padding: 12px 20px;
  border-top: 1px solid var(--border-soft);
}

/* ═══════ 表单（令牌化：chip-bg 底 + border 描边 + accent 焦点） ═══════ */
.form-group { display: flex; flex-direction: column; gap: 4px; }
.form-group label { font-size: 12px; color: var(--text-3); font-weight: 500; }
.form-group input, .form-group select {
  padding: 7px 10px; font-size: 13px; font-family: inherit;
  border-radius: var(--r-sm); border: 1px solid var(--border);
  background: var(--chip-bg); color: var(--text); outline: none;
}
.form-group input:focus, .form-group select:focus { border-color: var(--accent); }
.form-section {
  font-size: 11px; font-weight: 600; color: var(--accent);
  text-transform: uppercase; letter-spacing: 0.05em;
  padding-top: 10px; border-top: 1px solid var(--border-soft);
}
.form-group-inline { display: flex; gap: 12px; }
.form-group.half { flex: 1; }
.form-hint { font-size: 11px; color: var(--text-3); font-weight: 400; }
.radio-group { display: flex; flex-direction: column; gap: 8px; }
.radio-label { display: flex; align-items: center; gap: 6px; font-size: 13px; color: var(--text); cursor: pointer; }
.radio-hint { font-size: 12px; color: var(--text-3); margin-left: 4px; }
.checkbox-label { display: flex; align-items: center; gap: 6px; font-size: 13px; color: var(--text); cursor: pointer; }
/* ═══════ 行动列表（行间留白 + 底部虚线添加控件） ═══════ */
/* 原实现：行动行无间距、添加按钮用 .chip（筛选标签语义），视觉上像标签而非控件 */
.action-list { display: flex; flex-direction: column; gap: 8px; margin-top: 8px; }
.action-item { display: flex; gap: 6px; align-items: center; }
.action-type {
  width: 70px; padding: 6px; font-size: 12px; font-family: inherit;
  border-radius: var(--r-sm); border: 1px solid var(--border);
  background: var(--chip-bg); color: var(--text);
  flex: none;
}
.action-input {
  flex: 1; padding: 6px 10px; font-size: 12.5px; font-family: inherit;
  border-radius: var(--r-sm); border: 1px solid var(--border);
  background: var(--chip-bg); color: var(--text); outline: none;
}
.action-input:focus { border-color: var(--accent); }
/* 添加行动：整行虚线按钮，强调「新增一行」而非筛选 */
.add-action-btn {
  display: flex; align-items: center; justify-content: center; gap: 5px;
  width: 100%; margin-top: 8px; padding: 7px 10px;
  font-size: 12.5px; font-family: inherit; color: var(--text-3);
  background: transparent; border: 1px dashed var(--border);
  border-radius: var(--r-sm); cursor: pointer;
  transition: color 0.15s, border-color 0.15s, background 0.15s;
}
.add-action-btn:hover {
  color: var(--accent); border-color: var(--accent); background: var(--chip-bg);
}
.model-config, .mental-config { display: flex; flex-direction: column; gap: 8px; }

/* ═══════ 空态提示（列表内轻量空文案；大空态用全局 .empty-state） ═══════ */
.empty-hint { text-align: center; color: var(--text-3); font-size: 12.5px; padding: 20px; }

/* ═══════ 概览顶部：统计卡 + 最近心跳（demo overview-grid 语言） ═══════ */
.overview-top { display: grid; grid-template-columns: 230px 1fr; gap: 12px; }
@media (max-width: 900px) { .overview-top { grid-template-columns: 1fr; } }

/* 生命体征统计卡（demo stat-card 语言：34px mono 中性大数字 + 分隔统计行） */
.vital-card { padding: 16px; display: flex; flex-direction: column; }
.vital-rate { display: flex; align-items: baseline; gap: 5px; }
.rate-value {
  font-family: var(--mono); font-size: 34px; font-weight: 600;
  letter-spacing: -0.03em; line-height: 1; color: var(--text);
}
.rate-value.pulsing { animation: rate-pulse 1s ease-in-out infinite; }
@keyframes rate-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.6; } }
.rate-unit { font-size: 11px; color: var(--text-3); font-weight: 500; letter-spacing: 0.06em; }
.vital-rows {
  margin-top: 14px; border-top: 1px solid var(--border-soft);
  padding-top: 10px; display: flex; flex-direction: column; gap: 8px;
}
.vital-row { display: flex; align-items: center; font-size: 12.5px; }
.vital-label { color: var(--text-3); width: 52px; flex: none; }
.vital-val { color: var(--text); font-weight: 500; }

/* 最近心跳（demo beat-row 语言：mono 时间 + 规则胶囊 + 状态符号） */
.recent-summary { padding: 14px 16px; }
.recent-list { display: flex; flex-direction: column; }
.recent-item {
  display: flex; align-items: center; gap: 10px; font-size: 12.5px;
  padding: 7px 4px; cursor: pointer;
  border-bottom: 1px solid var(--border-soft);
}
.recent-item:last-child { border-bottom: 0; }
.recent-item:hover { background: var(--hover); border-radius: var(--r-sm); }
.recent-time { font-family: var(--mono); font-size: 11.5px; color: var(--text-3); flex-shrink: 0; min-width: 86px; }
.recent-rule {
  flex-shrink: 0; font-size: 10.5px; font-weight: 500;
  background: var(--chip-bg); color: var(--text-2);
  padding: 2px 8px; border-radius: 99px;
}
.recent-status { flex-shrink: 0; font-size: 11px; }
.recent-status.success { color: var(--ok); }
.recent-status.failed { color: var(--danger); }
.recent-status.skipped, .recent-status.idle { color: var(--text-3); }
.recent-hint { color: var(--text-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }

/* ═══════ 规则效果反馈弹窗 ═══════ */
.feedback-hint {
  color: var(--text-2);
  font-size: 12.5px;
  margin: 0 0 8px 0;
  line-height: 1.5;
}
.feedback-textarea {
  width: 100%;
  min-height: 120px;
  padding: 10px;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  font-size: 13px;
  font-family: inherit;
  resize: vertical;
  background: var(--chip-bg);
  color: var(--text);
  box-sizing: border-box;
}
.feedback-textarea:focus {
  outline: none;
  border-color: var(--accent);
}

/* ═══════ 日志轻量反馈标记 ═══════ */
.log-feedback-section { margin-top: 12px; }
.log-feedback-buttons {
  display: flex;
  gap: 12px;
  margin-top: 8px;
}
.feedback-mark-btn {
  padding: 6px 14px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--panel);
  color: var(--text-2);
  font-size: 12.5px;
  font-family: inherit;
  cursor: pointer;
  transition: all 0.12s;
}
.feedback-mark-btn:hover {
  border-color: var(--accent);
  color: var(--text);
}
.feedback-mark-btn.active {
  background: var(--accent);
  color: #fff;
  border-color: var(--accent);
}

/* ═══════ 自定义确认弹窗 ═══════ */
.confirm-danger-title { color: var(--danger); }
.confirm-message {
  font-family: inherit;
  font-size: 13px;
  line-height: 1.6;
  color: var(--text-2);
  white-space: pre-wrap;
  word-break: break-word;
  margin: 0;
  background: transparent;
}

/* ═══════ Toast 通知（语义色圆点 + 边框，无 emoji） ═══════ */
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
</style>
