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

const phaseColor = computed(() => {
  const colors: Record<string, string> = {
    sleeping: 'var(--muted)', thinking: 'var(--info)', acting: 'var(--warning)', resting: 'var(--success)',
  };
  return colors[store.state.phase] || 'var(--muted)';
});

/** 根据规则间隔换算 BPM */
const bpmValue = computed(() => {
  const activeRule = store.enabledRules.length > 0 ? store.enabledRules[0] : null;
  if (!activeRule) return 0;
  const intervalMin = activeRule.trigger.interval / 60000;
  if (intervalMin <= 0) return 0;
  return Math.round(1 / intervalMin * 10) / 10; // 每分钟心跳次数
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

/** 当前活跃规则模式 */
const activeRuleMode = computed(() => {
  const rule = store.enabledRules.length > 0 ? store.enabledRules[0] : null;
  return rule?.execMode === 'stationed' ? '&#127968; 驻守' : '&#127769; 外出';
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
  if (!confirm('确定删除这条心跳规则吗？')) return;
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
  if (!confirm('确定重置心智模型吗？所有自省数据将被清除。')) return;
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
    alert('心智迭代失败，请检查模型配置是否正确。');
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
    <!-- 顶部状态栏 -->
    <div class="heartbeat-header">
      <div class="header-left">
        <div class="header-brand">
          <span class="brand-icon">&#9829;</span>
          <span class="brand-title">Agent 心跳</span>
        </div>
        <div class="phase-indicator" :style="{ color: phaseColor }">
          <span class="phase-dot" :style="{ background: phaseColor }"></span>
          {{ phaseLabel }}
        </div>
        <span class="trigger-count">今日 {{ store.state.todayTriggerCount }} 次</span>
      </div>
      <div class="header-right">
        <button
          class="exec-mode-btn"
          :class="{ stationed: store.state.globalExecMode === 'stationed', away: store.state.globalExecMode === 'away' }"
          @click="store.setExecMode(store.state.globalExecMode === 'stationed' ? 'away' : 'stationed')"
          :title="store.state.globalExecMode === 'stationed' ? '切换到外出模式' : '切换到驻守模式'"
        >
          {{ store.state.globalExecMode === 'stationed' ? '&#127968; 驻守' : '&#127769; 外出' }}
        </button>
        <button
          class="toggle-btn"
          :class="{ active: store.state.globallyEnabled }"
          @click="store.toggleGlobal()"
        >
          {{ store.state.globallyEnabled ? '&#9654; 运行中' : '&#9208; 已暂停' }}
        </button>
      </div>
    </div>

    <!-- 波形可视化 -->
    <div class="wave-container" v-if="store.wavePoints.length > 0">
      <svg class="wave-svg" viewBox="0 0 240 40" preserveAspectRatio="none">
        <!-- 休眠区段 -->
        <polyline
          :points="store.wavePoints
            .filter(p => p.phase === 'sleeping')
            .map((p, i, arr) => `${(i / Math.max(arr.length - 1, 1)) * 240},${40 - p.value * 40}`)
            .join(' ')"
          fill="none" stroke="var(--muted)" stroke-width="1" opacity="0.4"
        />
        <!-- 思考区段 -->
        <polyline
          :points="store.wavePoints
            .filter(p => p.phase === 'thinking')
            .map((p, i, arr) => `${(i / Math.max(arr.length - 1, 1)) * 240},${40 - p.value * 40}`)
            .join(' ')"
          fill="none" stroke="var(--info)" stroke-width="1.5" opacity="0.7"
        />
        <!-- 全段波形 -->
        <polyline
          :points="store.wavePoints.map((p, i) => `${(i / Math.max(store.wavePoints.length - 1, 1)) * 240},${40 - p.value * 40}`).join(' ')"
          fill="none" stroke="var(--accent)" stroke-width="1.5" opacity="0.8"
        />
      </svg>
      <div class="wave-status">
        <span :style="{ color: phaseColor }">{{ phaseLabel }}</span>
        <span>{{ store.state.globalExecMode === 'stationed' ? '&#127968; 驻守模式' : '&#127769; 外出模式' }}</span>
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
      <!-- 状态卡片 + 最近摘要 -->
      <div class="overview-top">
        <!-- 生命体征状态卡片 -->
        <div class="vital-card">
          <div class="vital-bpm">
            <span class="bpm-value" :class="{ pulsing: store.state.phase === 'thinking' }">{{ bpmValue }}</span>
            <span class="bpm-unit">BPM</span>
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
              <span class="vital-val" v-html="activeRuleMode"></span>
            </div>
            <div class="vital-row">
              <span class="vital-label">模型</span>
              <span class="vital-val">{{ activeRuleModel }}</span>
            </div>
          </div>
        </div>

        <!-- 最近心跳摘要 -->
        <div class="recent-summary">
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

      <!-- 实时思考流 -->
      <div class="thought-stream" v-if="store.thoughtStream.length > 0">
        <div class="section-title">实时思考流</div>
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

      <!-- 规则概览卡片 -->
      <div class="rules-overview">
        <div class="section-title">活跃规则</div>
        <div class="rule-cards">
          <div
            v-for="rule in store.enabledRules"
            :key="rule.id"
            class="rule-card"
            :class="{ active: store.state.activeRuleId === rule.id }"
            @click="triggerManual(rule.id)"
          >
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
        <div v-for="rule in store.rules" :key="rule.id" class="rule-item">
          <div class="rule-item-left">
            <button
              class="rule-toggle"
              :class="{ on: rule.enabled }"
              @click="store.toggleRule(rule.id)"
            >
              {{ rule.enabled ? 'ON' : 'OFF' }}
            </button>
            <div class="rule-item-info">
              <div class="rule-item-name">
                {{ rule.name }}
                <span class="rule-mode-icon">{{ rule.execMode === 'stationed' ? '&#127968;' : '&#127769;' }}</span>
              </div>
              <div class="rule-item-meta">
                {{ formatInterval(rule.trigger.interval) }}
                / {{ rule.execMode === 'stationed' ? '驻守' : '外出' }}
                <span v-if="rule.mentalUnit.enabled"> / 心智</span>
                <span v-if="rule.modelConfig?.model"> / {{ rule.modelConfig.model }}</span>
              </div>
            </div>
          </div>
          <div class="rule-item-actions">
            <button class="btn-icon" @click="triggerManual(rule.id)" title="手动触发">&#9654;</button>
            <button class="btn-icon" @click="openFeedbackModal(rule)" title="效果反馈" :class="{ 'has-feedback': rule.feedbackText }">&#10003;&#10003;</button>
            <button class="btn-icon" @click="openEditRule(rule)" title="编辑">&#9998;</button>
            <button class="btn-icon danger" @click="deleteRule(rule.id)" title="删除">&#10005;</button>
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
            class="template-chip"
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
        <button class="btn-secondary btn-tiny" @click="logStartDate = ''; logEndDate = ''; applyLogFilters()">重置日期</button>
      </div>
      <div class="logs-actions">
        <button class="btn-secondary btn-tiny" :disabled="archiving" @click="handleArchiveLogs">
          {{ archiving ? '归档中...' : '归档旧日志' }}
        </button>
        <button class="btn-secondary btn-tiny btn-danger" :disabled="cleaning" @click="handleCleanupArchived">
          {{ cleaning ? '清理中...' : '清理归档' }}
        </button>
      </div>
      <div class="log-list">
        <div v-for="log in filteredLogs" :key="log.id" class="log-item" :class="log.status">
          <div class="log-item-main" @click="openLogDetail(log)">
            <div class="log-item-header">
              <span class="log-rule-name">{{ log.ruleName }}</span>
              <span class="log-status" :class="log.status">
                {{ { success: 'OK', failed: 'FAIL', skipped: 'SKIP', idle: 'IDLE' }[log.status] || log.status }}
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
              class="btn-icon"
              title="归档此日志"
              :disabled="operatingLogId === log.id"
              @click.stop="handleArchiveLog(log)"
            >&#128230;</button>
            <button
              class="btn-icon danger"
              title="删除此日志"
              :disabled="operatingLogId === log.id"
              @click.stop="handleDeleteLog(log)"
            >&#128465;</button>
          </div>
        </div>
        <div v-if="filteredLogs.length === 0" class="empty-hint">暂无心跳日志</div>
        <button
          v-if="store.logsHasMore"
          class="btn-secondary load-more"
          @click="store.loadMoreLogs()"
        >
          加载更多
        </button>
      </div>
    </div>

    <!-- ═══════ 心智面板 ═══════ -->
    <div v-if="activeTab === 'mental'" class="tab-content">
      <div class="section-title">心智模型</div>
      <div v-for="rule in store.rules.filter(r => r.mentalUnit.enabled)" :key="rule.id" class="mental-card">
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
          <button class="btn-small" @click="openMentalDetail(rule.id)">查看详情</button>
          <button class="btn-small btn-approve" :disabled="mentalIterating" @click="triggerMentalIteration(rule.id)">
            {{ mentalIterating ? '迭代中...' : '触发迭代' }}
          </button>
          <button class="btn-small btn-reject" @click="resetMental(rule.id)">重置</button>
        </div>
      </div>
      <div v-if="!store.rules.some(r => r.mentalUnit.enabled)" class="empty-hint">
        没有启用心智模型的规则，编辑规则时可开启
      </div>
    </div>

    <!-- ═══════ 规则编辑弹窗 ═══════ -->
    <div v-if="showRuleEditor" class="modal-overlay" @click.self="showRuleEditor = false">
      <div class="modal-content" ref="showRuleEditorModalRef" v-bind="showRuleEditorModalAttrs">
        <div class="modal-header">
          <h3>{{ editingRule ? '编辑规则' : '新建规则' }}</h3>
          <button class="btn-icon" @click="showRuleEditor = false">&#10005;</button>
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
              class="template-chip"
              :class="{ active: formTemplateId === '' }"
              @click="formTemplateId = ''"
            >
              空白
            </button>
            <button
              v-for="tmpl in templates"
              :key="tmpl.id"
              class="template-chip"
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
          <div v-for="(action, i) in formActions" :key="formActionKeys[i]" class="action-item">
            <select v-model="action.type" class="action-type">
              <option v-for="(label, key) in actionTypeLabels" :key="key" :value="key">
                {{ label }}
              </option>
            </select>
            <input v-model="action.instruction" placeholder="行动指令描述" class="action-input" />
            <button class="btn-icon danger" @click="removeAction(i)" v-if="formActions.length > 1">&#10005;</button>
          </div>
          <button class="btn-secondary" @click="addAction">+ 添加行动</button>
        </div>
        <div class="modal-footer">
          <button class="btn-secondary" @click="showRuleEditor = false">取消</button>
          <button class="btn-primary" @click="saveRule">保存</button>
        </div>
      </div>
    </div>

    <!-- ═══════ 规则效果反馈弹窗 ═══════ -->
    <div v-if="showFeedbackModal" class="modal-overlay" @click.self="showFeedbackModal = false">
      <div class="modal-content modal-feedback" ref="showFeedbackModalRef" v-bind="showFeedbackModalAttrs">
        <div class="modal-header">
          <h3>效果反馈 — {{ feedbackRuleName }}</h3>
          <button class="btn-icon" @click="showFeedbackModal = false">&#10005;</button>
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
        <div class="modal-footer">
          <button class="btn-secondary" @click="showFeedbackModal = false">取消</button>
          <button class="btn-primary" @click="saveFeedback">保存</button>
        </div>
      </div>
    </div>

    <!-- ═══════ 日志详情弹窗 ═══════ -->
    <div v-if="showLogDetail && logDetailData" class="modal-overlay" @click.self="showLogDetail = false">
      <div class="modal-content" ref="showLogDetailModalRef" v-bind="showLogDetailModalAttrs">
        <div class="modal-header">
          <h3>日志详情</h3>
          <button class="btn-icon" @click="showLogDetail = false">&#10005;</button>
        </div>
        <div class="modal-body">
          <div class="detail-row">
            <span class="detail-label">规则</span>
            <span>{{ logDetailData.ruleName }}</span>
          </div>
          <div class="detail-row">
            <span class="detail-label">状态</span>
            <span class="log-status" :class="logDetailData.status">{{ logDetailData.status }}</span>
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
              >&#128077; 有帮助</button>
              <button
                class="feedback-mark-btn"
                :class="{ active: logDetailData.feedbackScore === -1 }"
                @click="setLogFeedback(logDetailData, -1)"
              >&#128078; 无帮助</button>
            </div>
          </div>
        </div>
        <div class="modal-footer">
          <button class="btn-secondary" @click="showLogDetail = false">关闭</button>
        </div>
      </div>
    </div>

    <!-- ═══════ 心智模型详情弹窗 ═══════ -->
    <div v-if="showMentalDetail && mentalDetailModel" class="modal-overlay" @click.self="showMentalDetail = false">
      <div class="modal-content" ref="showMentalDetailModalRef" v-bind="showMentalDetailModalAttrs">
        <div class="modal-header">
          <h3>心智模型 v{{ mentalDetailModel.version }}</h3>
          <button class="btn-icon" @click="showMentalDetail = false">&#10005;</button>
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
        <div class="modal-footer">
          <button class="btn-small btn-approve" :disabled="mentalIterating" @click="triggerMentalIteration(mentalDetailRuleId)">
            {{ mentalIterating ? '迭代中...' : '手动迭代' }}
          </button>
          <button class="btn-small btn-reject" @click="resetMental(mentalDetailRuleId); showMentalDetail = false">重置</button>
          <button class="btn-secondary" @click="showMentalDetail = false">关闭</button>
        </div>
      </div>
    </div>

    <!-- ═══════ 自定义确认弹窗（替代原生 confirm） ═══════ -->
    <Teleport to="body">
      <div v-if="showConfirm" class="modal-overlay" @click.self="handleConfirm(false)">
        <div class="modal-content modal-confirm" ref="showConfirmModalRef" v-bind="showConfirmModalAttrs">
          <div class="modal-header">
            <h3 :class="{ 'confirm-danger-title': confirmDanger }">{{ confirmTitle }}</h3>
            <button class="btn-icon" @click="handleConfirm(false)">&#10005;</button>
          </div>
          <div class="modal-body">
            <pre class="confirm-message">{{ confirmMessage }}</pre>
          </div>
          <div class="modal-footer">
            <button class="btn-secondary" @click="handleConfirm(false)">取消</button>
            <button
              :class="confirmDanger ? 'btn-confirm-danger' : 'btn-primary'"
              @click="handleConfirm(true)"
            >确定</button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- ═══════ Toast 通知 ═══════ -->
    <Teleport to="body">
      <Transition name="toast">
        <div v-if="showToast" class="toast-container" :class="toastType">
          <span class="toast-icon">{{ toastType === 'success' ? '&#9989;' : toastType === 'error' ? '&#10060;' : '&#8505;&#65039;' }}</span>
          <span class="toast-message">{{ toastMessage }}</span>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>

<style scoped>
.heartbeat-view {
  display: flex;
  flex-direction: column;
  height: 100%;
  padding: 16px;
  padding-top: 48px;
  gap: 12px;
  overflow-y: auto;
}

/* ── 顶部状态栏 ── */
.heartbeat-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  background: var(--card-bg);
  border: 1px solid var(--card-border);
  border-radius: var(--radius-lg);
}
.header-left { display: flex; align-items: center; gap: 12px; }
.header-brand { display: flex; align-items: center; gap: 5px; }
.brand-icon { color: var(--accent); font-size: var(--fs-lg); }
.brand-title { font-size: var(--fs-md); font-weight: 600; color: var(--text); letter-spacing: 0.3px; }
.phase-indicator { display: flex; align-items: center; gap: 6px; font-size: var(--fs-base); font-weight: 500; }
.phase-dot {
  width: 8px; height: 8px; border-radius: 50%;
  animation: pulse 2s infinite;
}
@keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.4; } }
.trigger-count { font-size: var(--fs-sm); color: var(--muted); }
.toggle-btn {
  padding: 4px 14px; border-radius: var(--radius-md); font-size: var(--fs-sm); font-weight: 600;
  border: 1px solid var(--card-border); background: var(--card-bg); color: var(--muted);
  cursor: pointer; transition: all 0.2s;
}
.toggle-btn.active { background: var(--accent); color: var(--bg); border-color: var(--accent); }

.exec-mode-btn {
  padding: 4px 10px; border-radius: var(--radius-md); font-size: var(--fs-sm); font-weight: 600;
  border: 1px solid var(--card-border); background: var(--card-bg); color: var(--muted);
  cursor: pointer; transition: all 0.2s; margin-right: 4px;
}
.exec-mode-btn.stationed { border-color: var(--accent); color: var(--accent); background: rgba(var(--accent-rgb, 99,102,241), 0.08); }
.exec-mode-btn.away { border-color: var(--success); color: var(--success); background: rgba(var(--success-rgb, 52,211,153), 0.08); }

.btn-small { padding: 3px 10px; font-size: var(--fs-sm); border-radius: var(--radius-sm); border: 1px solid var(--card-border); background: var(--card-bg); color: var(--secondary); cursor: pointer; }
.btn-approve { border-color: var(--success); color: var(--success); }
.btn-approve:hover { background: var(--success); color: var(--bg); }
.btn-reject { border-color: var(--error); color: var(--error); }
.btn-reject:hover { background: var(--error); color: var(--bg); }

/* ── 波形 ── */
.wave-container {
  border-radius: var(--radius-lg); overflow: hidden; background: var(--card-bg);
  border: 1px solid var(--card-border); padding: 8px 10px;
}
.wave-svg { width: 100%; height: 40px; }
.wave-status {
  display: flex; justify-content: space-between; align-items: center;
  margin-top: 4px; font-size: var(--fs-sm); color: var(--muted);
}

/* ── 标签栏 ── */
.tab-bar { display: flex; gap: 2px; background: var(--card-bg); border-radius: var(--radius-md); padding: 3px; border: 1px solid var(--card-border); }
.tab-btn { flex: 1; padding: 6px 0; font-size: var(--fs-sm); border: none; border-radius: var(--radius-md); background: transparent; color: var(--muted); cursor: pointer; transition: all 0.2s; }
.tab-btn.active { background: var(--accent); color: var(--bg); font-weight: 600; }

/* ── 标签内容 ── */
.tab-content { flex: 1; overflow-y: auto; display: flex; flex-direction: column; gap: 12px; }

/* ── 思考流 ── */
.section-title { font-size: var(--fs-sm); font-weight: 600; color: var(--muted); text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 6px; }
.thought-stream { background: var(--card-bg); border: 1px solid var(--card-border); border-radius: var(--radius-lg); padding: 10px; }
.thought-list { display: flex; flex-direction: column; gap: 3px; max-height: 200px; overflow-y: auto; font-family: 'Consolas', 'Monaco', monospace; font-size: var(--fs-sm); }
.thought-item { display: flex; gap: 6px; padding: 2px 0; color: var(--secondary); }
.thought-tag {
  font-size: var(--fs-xs); padding: 1px 5px; border-radius: var(--radius-xs); flex-shrink: 0;
  font-weight: 600; font-family: inherit;
}
.thought-tag.thinking { background: rgba(var(--info-rgb, 59,130,246), 0.12); color: var(--info); }
.thought-tag.tool_call { background: rgba(var(--warning-rgb, 234,179,8), 0.12); color: var(--warning); }
.thought-tag.tool_result { background: rgba(var(--success-rgb, 34,197,94), 0.12); color: var(--success); }
.thought-tag.reflect { background: rgba(var(--accent-rgb, 99,102,241), 0.12); color: var(--accent); }
.thought-content { word-break: break-all; }

/* ── 规则概览卡片 ── */
.rule-cards { display: flex; flex-direction: column; gap: 6px; }
.rule-card {
  display: flex; justify-content: space-between; align-items: center;
  padding: 10px 12px; background: var(--card-bg); border: 1px solid var(--card-border);
  border-radius: var(--radius-md); cursor: pointer; transition: all 0.2s;
}
.rule-card:hover { border-color: var(--accent); }
.rule-card.active { border-color: var(--info); box-shadow: 0 0 0 1px var(--info); }
.rule-card-name { font-size: var(--fs-base); font-weight: 600; }
.rule-card-meta { font-size: var(--fs-sm); color: var(--muted); }
.rule-card-badges { display: flex; gap: 4px; }
.badge {
  font-size: var(--fs-xs); color: var(--accent); background: var(--accent-glow);
  padding: 1px 6px; border-radius: var(--radius-sm);
}

/* ── 规则管理 ── */
.rules-toolbar { display: flex; gap: 8px; }
.rule-list { display: flex; flex-direction: column; gap: 4px; }
.rule-item {
  display: flex; justify-content: space-between; align-items: center;
  padding: 10px 12px; background: var(--card-bg); border: 1px solid var(--card-border); border-radius: var(--radius-md);
}
.rule-item-left { display: flex; align-items: center; gap: 10px; }
.rule-toggle {
  padding: 2px 8px; font-size: var(--fs-xs); font-weight: 700; border-radius: var(--radius-sm);
  border: 1px solid var(--card-border); background: transparent; color: var(--muted); cursor: pointer;
}
.rule-toggle.on { background: var(--success); color: var(--bg); border-color: var(--success); }
.rule-item-name { font-size: var(--fs-base); font-weight: 600; }
.rule-item-meta { font-size: var(--fs-sm); color: var(--muted); }
.rule-item-actions { display: flex; gap: 4px; }

/* ── 模板选择 ── */
.template-section { margin-top: 8px; }
.template-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.template-chip {
  padding: 5px 12px; font-size: var(--fs-sm); border-radius: var(--radius-md);
  border: 1px solid var(--card-border); background: var(--card-bg); color: var(--secondary);
  cursor: pointer; transition: all 0.2s;
}
.template-chip:hover { border-color: var(--accent); color: var(--accent); }
.template-chip.active { border-color: var(--accent); background: var(--accent-glow); color: var(--accent); }
.template-select-chips { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 4px; }

/* ── 日志 ── */
.logs-toolbar { display: flex; gap: 6px; }
.filter-select {
  padding: 5px 8px; font-size: var(--fs-sm); border-radius: var(--radius-md);
  border: 1px solid var(--input-border); background: var(--input-bg); color: var(--text);
}
.log-list { display: flex; flex-direction: column; gap: 4px; }
.log-item {
  display: flex; align-items: stretch; gap: 4px;
  padding: 8px 12px; background: var(--card-bg); border: 1px solid var(--card-border);
  border-radius: var(--radius-md); transition: border-color 0.2s;
}
.log-item:hover { border-color: var(--accent); }
.log-item-main { flex: 1; cursor: pointer; min-width: 0; }
.log-item-actions { display: flex; align-items: center; gap: 4px; flex-shrink: 0; }
.log-item-actions .btn-icon { width: 24px; height: 24px; font-size: var(--fs-sm); }
.log-item-actions .btn-icon:disabled { opacity: 0.4; cursor: not-allowed; }
.log-item-header { display: flex; justify-content: space-between; align-items: center; }
.log-rule-name { font-size: var(--fs-sm); font-weight: 600; }
.log-status { font-size: var(--fs-xs); font-weight: 700; padding: 1px 6px; border-radius: var(--radius-sm); }
.log-status.success { color: var(--success); background: rgba(125, 211, 168, 0.1); }
.log-status.failed { color: var(--error); background: rgba(232, 120, 120, 0.1); }
.log-status.skipped { color: var(--muted); background: var(--chip-bg); }
.log-status.idle { color: var(--muted); background: var(--chip-bg); }
.log-thinking { font-size: var(--fs-sm); color: var(--secondary); margin-top: 4px; line-height: 1.4; word-break: break-all; }
.log-meta { display: flex; justify-content: space-between; font-size: var(--fs-xs); color: var(--muted); margin-top: 4px; }
.load-more { width: 100%; margin-top: 8px; }

/* ── 心智面板 ── */
.mental-card {
  background: var(--card-bg); border: 1px solid var(--card-border); border-radius: var(--radius-lg); padding: 12px;
  display: flex; flex-direction: column; gap: 8px;
}
.mental-card-header { display: flex; justify-content: space-between; align-items: center; cursor: pointer; }
.mental-rule-name { font-size: var(--fs-base); font-weight: 600; }
.mental-version { font-size: var(--fs-sm); color: var(--accent); margin-left: 6px; }
.mental-meta { font-size: var(--fs-sm); color: var(--muted); }
.mental-preview { display: flex; flex-direction: column; gap: 4px; }
.mental-dimension { display: flex; gap: 6px; font-size: var(--fs-sm); }
.dim-label { color: var(--muted); min-width: 36px; flex-shrink: 0; }
.dim-value { color: var(--secondary); word-break: break-all; }
.mental-actions { display: flex; gap: 6px; justify-content: flex-end; }

/* ── 心智详情 ── */
.mental-section { font-size: var(--fs-sm); font-weight: 700; color: var(--accent); text-transform: uppercase; letter-spacing: 0.5px; padding-top: 8px; border-top: 1px solid var(--card-border); }
.mental-dim-grid { display: flex; flex-direction: column; gap: 8px; }
.mental-dim-item { padding: 6px 0; }
.dim-title { font-size: var(--fs-sm); font-weight: 600; color: var(--muted); margin-bottom: 4px; }
.dim-tags { display: flex; flex-wrap: wrap; gap: 4px; }
.dim-tag {
  font-size: var(--fs-sm); padding: 2px 8px; border-radius: var(--radius-sm);
  background: var(--chip-bg); border: 1px solid var(--chip-border); color: var(--secondary);
}
.tag-negative { border-color: rgba(232, 120, 120, 0.2); color: var(--error); background: rgba(232, 120, 120, 0.06); }
.tag-warning { border-color: rgba(232, 196, 104, 0.2); color: var(--warning); background: rgba(232, 196, 104, 0.06); }
.dim-empty { font-size: var(--fs-sm); color: var(--muted); font-style: italic; }
.growth-list { display: flex; flex-direction: column; gap: 6px; }
.growth-item { padding: 6px 0; border-bottom: 1px solid var(--card-border); }
.growth-header { display: flex; justify-content: space-between; margin-bottom: 2px; }
.growth-ver { font-size: var(--fs-sm); font-weight: 700; color: var(--accent); }
.growth-time { font-size: var(--fs-xs); color: var(--muted); }
.growth-summary { font-size: var(--fs-sm); color: var(--secondary); line-height: 1.4; }

/* ── 详情弹窗通用 ── */
.detail-row { display: flex; justify-content: space-between; padding: 4px 0; font-size: var(--fs-sm); }
.detail-label { color: var(--muted); font-weight: 600; }
.detail-block { display: flex; flex-direction: column; gap: 4px; margin-top: 4px; }
/* Agent 输出 markdown 容器：沿用原 detail-pre 的框体视觉与滚动上限 */
.detail-md {
  font-size: var(--fs-sm); background: var(--input-bg); border: 1px solid var(--input-border);
  border-radius: var(--radius-md); padding: 8px; max-height: 300px; overflow-y: auto;
}

/* ── 弹窗 ── */
.modal-overlay {
  position: fixed; top: 0; left: 0; right: 0; bottom: 0;
  background: rgba(0, 0, 0, 0.6); display: flex; align-items: center; justify-content: center; z-index: var(--z-modal);
}
.modal-content {
  width: 90%; max-width: 480px; max-height: 80vh;
  background: var(--modal-bg); border: 1px solid var(--card-border); border-radius: var(--radius-lg);
  display: flex; flex-direction: column; overflow: hidden;
}
.modal-header { display: flex; justify-content: space-between; align-items: center; padding: 14px 18px; border-bottom: 1px solid var(--card-border); }
.modal-header h3 { font-size: var(--fs-md); font-weight: 700; margin: 0; }
.modal-body { padding: 18px; overflow-y: auto; display: flex; flex-direction: column; gap: 12px; }
.modal-footer { display: flex; justify-content: flex-end; gap: 8px; padding: 14px 18px; border-top: 1px solid var(--card-border); }

/* ── 表单 ── */
.form-group { display: flex; flex-direction: column; gap: 4px; }
.form-group label { font-size: var(--fs-sm); color: var(--muted); font-weight: 600; }
.form-group input, .form-group select {
  padding: 7px 10px; font-size: var(--fs-base); border-radius: var(--radius-md);
  border: 1px solid var(--input-border); background: var(--input-bg); color: var(--text); outline: none;
}
.form-group input:focus, .form-group select:focus { border-color: var(--accent); }
.form-section {
  font-size: var(--fs-sm); font-weight: 700; color: var(--accent);
  text-transform: uppercase; letter-spacing: 0.5px; padding-top: 6px; border-top: 1px solid var(--card-border);
}
.form-group-inline { display: flex; gap: 12px; }
.form-group.half { flex: 1; }
.form-hint { font-size: var(--fs-xs); color: var(--muted); }
.radio-group { display: flex; flex-direction: column; gap: 8px; }
.radio-label { display: flex; align-items: center; gap: 6px; font-size: var(--fs-base); cursor: pointer; }
.radio-hint { font-size: var(--fs-sm); color: var(--muted); margin-left: 4px; }
.checkbox-label { display: flex; align-items: center; gap: 6px; font-size: var(--fs-base); cursor: pointer; }
.action-item { display: flex; gap: 6px; align-items: center; }
.action-type {
  width: 70px; padding: 6px; font-size: var(--fs-sm); border-radius: var(--radius-md);
  border: 1px solid var(--input-border); background: var(--input-bg); color: var(--text);
}
.action-input {
  flex: 1; padding: 6px 10px; font-size: var(--fs-sm); border-radius: var(--radius-md);
  border: 1px solid var(--input-border); background: var(--input-bg); color: var(--text); outline: none;
}
.action-input:focus { border-color: var(--accent); }
.model-config, .mental-config { display: flex; flex-direction: column; gap: 8px; }

/* ── 通用按钮 ── */
.btn-primary {
  padding: 6px 16px; font-size: var(--fs-sm); font-weight: 600; border-radius: var(--radius-md);
  border: none; background: var(--accent); color: var(--bg); cursor: pointer;
}
.btn-secondary {
  padding: 6px 16px; font-size: var(--fs-sm); font-weight: 600; border-radius: var(--radius-md);
  border: 1px solid var(--card-border); background: var(--card-bg); color: var(--secondary); cursor: pointer;
}
.btn-icon {
  width: 26px; height: 26px; display: flex; align-items: center; justify-content: center;
  border-radius: var(--radius-sm); border: 1px solid var(--card-border); background: transparent; color: var(--muted); cursor: pointer; font-size: var(--fs-sm);
}
.btn-icon:hover { border-color: var(--accent); color: var(--accent); }
.btn-icon.danger:hover { border-color: var(--error); color: var(--error); }

.empty-hint { text-align: center; color: var(--muted); font-size: var(--fs-sm); padding: 20px; }

/* ── 日志日期筛选 ── */
.filter-date {
  padding: 5px 6px; font-size: var(--fs-sm); border-radius: var(--radius-md);
  border: 1px solid var(--input-border); background: var(--input-bg); color: var(--text);
  max-width: 120px;
}
.btn-tiny {
  padding: 3px 10px; font-size: var(--fs-xs); font-weight: 600; border-radius: var(--radius-sm);
  border: 1px solid var(--card-border); background: var(--card-bg); color: var(--secondary); cursor: pointer;
}
.btn-tiny:hover { border-color: var(--accent); color: var(--accent); }
.btn-tiny.btn-danger { color: var(--error); border-color: var(--error); }
.btn-tiny.btn-danger:hover { background: var(--error); color: var(--bg); }

/* ── 日志操作栏 ── */
.logs-actions { display: flex; gap: 6px; margin-top: 2px; }

/* ── 心智面板 ── */
.mental-actions { display: flex; gap: 6px; margin-top: 8px; }
.mental-card { padding: 12px; background: var(--card-bg); border: 1px solid var(--card-border); border-radius: var(--radius-lg); cursor: default; }
.mental-card-header { display: flex; justify-content: space-between; align-items: center; cursor: pointer; }
.mental-rule-name { font-size: var(--fs-base); font-weight: 600; }
.mental-version { font-size: var(--fs-sm); color: var(--accent); margin-left: 6px; }
.mental-meta { font-size: var(--fs-sm); color: var(--muted); }
.mental-preview { margin-top: 8px; display: flex; flex-direction: column; gap: 4px; }
.mental-dimension { display: flex; gap: 6px; font-size: var(--fs-sm); }
.dim-label { color: var(--muted); flex-shrink: 0; min-width: 36px; }
.dim-value { color: var(--secondary); word-break: break-all; }

/* ── 心智详情弹窗 ── */
.mental-section { font-size: var(--fs-sm); font-weight: 700; color: var(--accent); text-transform: uppercase; letter-spacing: 0.5px; margin-top: 12px; margin-bottom: 6px; border-top: 1px solid var(--card-border); padding-top: 8px; }
.mental-dim-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.mental-dim-item { padding: 6px 8px; background: var(--chip-bg); border-radius: var(--radius-md); }
.dim-title { font-size: var(--fs-xs); font-weight: 700; color: var(--muted); margin-bottom: 4px; }
.dim-tags { display: flex; flex-wrap: wrap; gap: 3px; }
.dim-tag { font-size: var(--fs-xs); padding: 1px 6px; border-radius: var(--radius-xs); background: var(--accent-glow); color: var(--accent); }
.dim-tag.tag-negative { background: rgba(232, 120, 120, 0.1); color: var(--error); }
.dim-tag.tag-warning { background: rgba(232, 196, 104, 0.1); color: var(--warning); }
.dim-empty { font-size: var(--fs-xs); color: var(--muted); font-style: italic; }

/* ── 成长轨迹 ── */
.growth-list { display: flex; flex-direction: column; gap: 6px; max-height: 200px; overflow-y: auto; }
.growth-item { padding: 6px 8px; background: var(--chip-bg); border-radius: var(--radius-md); }
.growth-header { display: flex; justify-content: space-between; font-size: var(--fs-xs); color: var(--muted); margin-bottom: 2px; }
.growth-ver { font-weight: 700; color: var(--accent); }
.growth-time { }
.growth-summary { font-size: var(--fs-sm); color: var(--secondary); line-height: 1.4; }

/* ── 弹窗通用 ── */
.modal-overlay { position: fixed; inset: 0; background: rgba(0,0,0,0.5); display: flex; align-items: center; justify-content: center; z-index: var(--z-dropdown); }
.modal-content { background: var(--bg); border: 1px solid var(--card-border); border-radius: var(--radius-lg); width: 90%; max-width: 520px; max-height: 80vh; display: flex; flex-direction: column; }
.modal-header { display: flex; justify-content: space-between; align-items: center; padding: 12px 16px; border-bottom: 1px solid var(--card-border); }
.modal-header h3 { font-size: var(--fs-md); font-weight: 700; margin: 0; }
.modal-body { padding: 12px 16px; overflow-y: auto; flex: 1; }
.modal-footer { display: flex; gap: 8px; justify-content: flex-end; padding: 10px 16px; border-top: 1px solid var(--card-border); }
.detail-row { display: flex; justify-content: space-between; align-items: center; padding: 4px 0; font-size: var(--fs-sm); }
.detail-label { color: var(--muted); font-weight: 600; }
.detail-block { margin-top: 8px; }

/* ── 加载更多 ── */
.load-more { width: 100%; margin-top: 8px; }

/* ── 概览顶部：状态卡片 + 最近摘要 ── */
.overview-top { display: grid; grid-template-columns: 200px 1fr; gap: 12px; }

.vital-card {
  display: flex; flex-direction: column; gap: 8px;
  padding: 12px; background: var(--card-bg); border: 1px solid var(--card-border);
  border-radius: var(--radius-lg);
}
.vital-bpm { display: flex; align-items: baseline; gap: 4px; }
.bpm-value { font-size: var(--fs-3xl); font-weight: 700; color: var(--accent); line-height: 1; }
.bpm-value.pulsing { animation: bpmPulse 1s ease-in-out infinite; }
@keyframes bpmPulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.6; } }
.bpm-unit { font-size: var(--fs-sm); color: var(--muted); font-weight: 600; }
.vital-rows { display: flex; flex-direction: column; gap: 3px; }
.vital-row { display: flex; justify-content: space-between; align-items: center; font-size: var(--fs-sm); }
.vital-label { color: var(--muted); font-weight: 500; }
.vital-val { color: var(--text); font-weight: 600; }

.recent-summary {
  padding: 10px 12px; background: var(--card-bg); border: 1px solid var(--card-border);
  border-radius: var(--radius-lg);
}
.recent-list { display: flex; flex-direction: column; gap: 4px; }
.recent-item {
  display: flex; align-items: center; gap: 8px; font-size: var(--fs-sm);
  padding: 3px 0; cursor: pointer; border-radius: var(--radius-sm); transition: background 0.15s;
}
.recent-item:hover { background: var(--hover-bg); }
.recent-time { color: var(--muted); flex-shrink: 0; min-width: 60px; }
.recent-rule { font-weight: 500; color: var(--text); flex-shrink: 0; }
.recent-status { flex-shrink: 0; }
.recent-status.success { color: var(--success); }
.recent-status.failed { color: var(--error); }
.recent-status.skipped { color: var(--muted); }
.recent-status.idle { color: var(--muted); }
.recent-hint { color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* ── 规则模式图标 ── */
.rule-mode-icon { font-size: var(--fs-sm); margin-left: 4px; }

/* ── 规则效果反馈按钮 ── */
.rule-item-actions .btn-icon.has-feedback {
  color: var(--success);
}

/* ── 规则效果反馈弹窗 ── */
.modal-feedback .modal-body { min-width: 420px; }
.feedback-hint {
  color: var(--muted);
  font-size: var(--fs-base);
  margin: 0 0 12px 0;
  line-height: 1.5;
}
.feedback-textarea {
  width: 100%;
  min-height: 120px;
  padding: 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  font-size: var(--fs-base);
  font-family: inherit;
  resize: vertical;
  background: var(--panel);
  color: var(--text);
  box-sizing: border-box;
}
.feedback-textarea:focus {
  outline: none;
  border-color: var(--accent);
}

/* ── 日志轻量标记 ── */
.log-feedback-section { margin-top: 16px; }
.log-feedback-buttons {
  display: flex;
  gap: 12px;
  margin-top: 8px;
}
.feedback-mark-btn {
  padding: 6px 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--panel);
  color: var(--muted);
  font-size: var(--fs-base);
  cursor: pointer;
  transition: all 0.2s;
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

/* ── 自定义确认弹窗 ── */
.modal-confirm { max-width: 420px; }
.confirm-danger-title { color: var(--error); }
.confirm-message {
  font-family: inherit;
  font-size: var(--fs-base);
  line-height: 1.6;
  color: var(--text-primary, var(--secondary));
  white-space: pre-wrap;
  word-break: break-word;
  margin: 0;
  background: transparent;
}
.btn-confirm-danger {
  padding: 6px 16px; font-size: var(--fs-sm); font-weight: 600; border-radius: var(--radius-md);
  border: none; background: var(--error); color: #fff; cursor: pointer;
}
.btn-confirm-danger:hover { opacity: 0.88; }

/* ── Toast 通知 ── */
.toast-container {
  position: fixed;
  top: 24px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 18px;
  border-radius: var(--radius-lg);
  background: var(--card-bg, var(--bg));
  border: 1px solid var(--card-border, var(--line));
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.18);
  z-index: var(--z-max);
  font-size: var(--fs-base);
  color: var(--text-primary, var(--text));
  pointer-events: auto;
}
.toast-container.success { border-color: var(--success); }
.toast-container.error { border-color: var(--error); }
.toast-container.info { border-color: var(--accent); }
.toast-icon { font-size: var(--fs-md); flex-shrink: 0; }
.toast-message { white-space: nowrap; }

.toast-enter-active { transition: all 0.3s ease; }
.toast-leave-active { transition: all 0.25s ease; }
.toast-enter-from { opacity: 0; transform: translateX(-50%) translateY(-16px); }
.toast-leave-to { opacity: 0; transform: translateX(-50%) translateY(-16px); }
</style>
