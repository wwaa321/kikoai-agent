<script setup lang="ts">
/**
 * TaskWorkbench — 图纸台（任务工作台）
 *
 * 职责：
 * 1. 加载并展示当前任务的帧序列（一帧 = 一页阶段性交付内容）
 * 2. 显示任务状态（State → 工序卡：已完成 / 当前阶段 / 待完成）
 * 3. 提供底部指令行，触发 Agent 继续交付下一页
 * 4. 监听主进程 `task-workspace:frame-rendered` 事件，刷新帧列表
 *
 * 交互流程：
 * - 用户点击帧内按钮 → 调用 clickAction → Agent 生成下一帧 → 事件通知 → 刷新
 * - 用户输入指令 → 调用 sendCommand → Agent 生成下一帧 → 事件通知 → 刷新
 * - 用户点击「重新生成」→ 调用 rebuildFrame → Agent 重构当前帧 → 事件通知 → 刷新
 *
 * 设计隐喻（图纸台）：
 * - 工单条：`WO-XXXX` 工单号 + 标题 + 状态章 + `P 03 / 07`，右侧「作业日志 / 导出 PDF」
 * - 工序卡：页头下方一条可折叠的卡，头部印 `PROCESS` + 当前阶段 + 「完成 3 / 6」
 * - 图纸区：一页交付内容（FrameRenderer）；各页不并排，靠页码条翻
 * - 页码条：一格一页（01 02 [03]），重构页用虚线格；右侧「第 3 / 7 页」
 * - 指令行：本屏唯一的实心强调「发送」，右侧 mono 提示下一页是第几页
 *
 * 产品认知：一次追加不是「给原需求出新版本」，而是连续任务的下一段阶段性交付，
 * 所以全篇用「页」而不是「版」——页与页之间是并列的成果，不是同一需求的迭代。
 * - 作业日志：右侧 320px 滑出栏，挤压主区而非遮罩（窄窗口降级为浮层）
 *
 * 边界：
 * - 帧内部（各 Widget）一律不动，本组件只管外壳
 * - loading 期间禁用所有交互（按钮 / 输入 / 翻页）
 */
import { ref, computed, onMounted, onBeforeUnmount, watch, nextTick } from 'vue';
import type { Frame, TaskState, Task, TaskStatus } from '../../task-workspace/types';
import FrameRenderer from './FrameRenderer.vue';
import { useModalA11y } from '../../composables/useModalA11y';

defineOptions({ name: 'TaskWorkbench' });

const props = defineProps<{
  /** 当前任务 */
  task: Task;
}>();

const emit = defineEmits<{
  /** 任务已变更（帧数/状态更新后通知父级刷新任务列表） */
  (e: 'task-changed'): void;
}>();

/** 帧列表（按 index 升序） */
const frames = ref<Frame[]>([]);
/** 当前展示的帧索引（在 frames 数组中的位置） */
const currentIndex = ref(0);
/** 任务状态 */
const state = ref<TaskState | null>(null);
/** 是否加载中（Agent 生成中） */
const loading = ref(false);
/** 加载提示文案 */
const loadingHint = ref('Agent 正在生成...');
/** 是否正在导出 PDF（导出期间禁用按钮，避免重复触发保存对话框） */
const exporting = ref(false);
/** 导出结果内联提示文案（空串表示不显示） */
const exportMsg = ref('');
/** 导出提示是否为错误态（决定文案配色） */
const exportMsgIsError = ref(false);
/** 导出提示自动清除定时器 */
let exportMsgTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * 设置导出结果提示（工单条内联展示，5s 后自动清除）
 *
 * 不使用 NotificationService：该项目未注册任何 UI handler，
 * 调用不会产生可见反馈，故在此做组件内提示。
 */
function setExportMsg(message: string, isError: boolean): void {
  exportMsg.value = message;
  exportMsgIsError.value = isError;
  if (exportMsgTimer) clearTimeout(exportMsgTimer);
  exportMsgTimer = setTimeout(() => {
    exportMsg.value = '';
    exportMsgTimer = null;
  }, 5000);
}

/**
 * 导出当前任务为 PDF
 *
 * 主进程会创建隐藏窗口复用本组件渲染后 printToPDF（见 export-service.ts）。
 * 无帧或 Agent 生成中不允许导出（按钮已禁用，此处再兜底一次）。
 * 结果处理：成功提示保存路径；用户取消保存属正常操作，静默；其余失败提示错误。
 */
async function handleExportPdf() {
  if (exporting.value || loading.value || frames.value.length === 0) return;
  exporting.value = true;
  try {
    const result = await window.electron.taskWorkspace.exportPdf(props.task.id);
    if (result.success) {
      setExportMsg(`已导出 PDF：${result.path}`, false);
    } else if (!result.canceled) {
      setExportMsg(result.error || '导出失败', true);
    }
  } catch (err) {
    // IPC 异常兜底，避免未捕获异常打断工作台
    setExportMsg(`导出失败：${err instanceof Error ? err.message : String(err)}`, true);
  } finally {
    exporting.value = false;
  }
}

/** 指令输入文本 */
const commandText = ref('');
/** 工序卡（State）是否展开 */
const statePanelExpanded = ref(true);
/** 错误信息 */
const errorMsg = ref<string | null>(null);
/** 任务完成确认弹窗是否可见 */
const completeConfirmVisible = ref(false);
/** U-1: 完成确认弹窗 a11y 增强（焦点陷阱/Esc/焦点转移） */
const completeConfirmModalRef = ref<HTMLElement | null>(null);
const { modalAttrs: completeConfirmModalAttrs } = useModalA11y(completeConfirmVisible, completeConfirmModalRef, cancelComplete);

/** 任务描述是否展开（默认折叠为 2 行省略号） */
const descExpanded = ref(false);
/** 任务描述是否溢出 2 行（用于决定是否显示「展开/收起」按钮） */
const descOverflow = ref(false);
/** 任务描述 <p> 元素引用，用于测量 scrollHeight 判断是否溢出 */
const descRef = ref<HTMLParagraphElement | null>(null);

/**
 * 获取用户在对话窗口中选择的模型
 * 读取 localStorage 中 `last_model_<providerId>` 的值
 */
async function getPreferredModel(): Promise<string | undefined> {
  try {
    const provider = await window.electron.taskWorkspace.getActiveProvider();
    if (!provider?.id) return undefined;
    return localStorage.getItem(`last_model_${provider.id}`) || undefined;
  } catch {
    return undefined;
  }
}
/** onFrameRendered 事件取消订阅函数 */
let unsubscribeFrameRendered: (() => void) | null = null;
/** onFrameError 事件取消订阅函数 */
let unsubscribeFrameError: (() => void) | null = null;
/** onTaskCompleted 事件取消订阅函数 */
let unsubscribeTaskCompleted: (() => void) | null = null;
/** onAgentProgress 事件取消订阅函数 */
let unsubscribeAgentProgress: (() => void) | null = null;

// ── Agent 实时工作流（作业日志）状态 ──

/** 单条进度记录 */
interface ProgressEntry {
  type: 'round_start' | 'tool_call' | 'tool_progress' | 'llm_progress' | 'tool_result' | 'frame_generated' | 'finished';
  round?: number;
  toolName?: string;
  toolArgs?: string;
  result?: string;
  success?: boolean;
  message?: string;
  frameTitle?: string;
  /** 已执行时长（毫秒，仅心跳类型携带，就地刷新对应条目） */
  elapsed?: number;
  timestamp: number;
}

/** 进度记录列表 */
const progressEntries = ref<ProgressEntry[]>([]);
/** 作业日志是否可见（Agent 事件触发 / 用户点「作业日志」） */
const progressVisible = ref(false);
/**
 * 用户在 0 帧 loading 期间手动关闭强制展开的日志栏
 * （关闭后本次 loading 周期内不再强制弹出，避免打扰）
 */
const progressPanelDismissed = ref(false);
/** LLM 是否推理中（llm_progress 心跳区间），用于日志头状态显示 */
const llmBusy = ref(false);
/** LLM 已推理时长（毫秒） */
const llmElapsed = ref(0);
/** 当前轮次 */
const currentRound = ref(0);
/** 最大轮次 */
const maxRounds = ref(15);
/** Agent 是否已完成（用于日志栏自动收起延迟） */
const agentFinished = ref(false);
/** 日志栏自动收起定时器 */
let panelHideTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * 日志栏最终可见性（模板使用）
 *
 * 两部分来源：
 * 1. progressVisible —— 收到 Agent 进度事件后打开 / 用户点「作业日志」打开
 * 2. 0 帧 loading 强制展开 —— 新建任务首帧生成期间 Agent 可能长时间静默
 *    （LLM 推理 30s+），强制展开让用户立刻看到工作流而非干等转圈
 */
const progressPanelShown = computed(() => {
  return progressVisible.value
    || (loading.value && frames.value.length === 0 && !progressPanelDismissed.value);
});

/** 切换作业日志栏（工单条上的 chip） */
function toggleLog() {
  if (progressPanelShown.value) {
    closeProgressPanel();
    return;
  }
  progressPanelDismissed.value = false;
  progressVisible.value = true;
}

/**
 * 任务已进行时长（日志头展示，回答"是不是卡住了"）
 *
 * 取首条与最新事件的时间差；推理/工具心跳每 3s 刷新一次，
 * 无需额外定时器即可保持"活"的观感。
 */
const taskElapsedMs = computed(() => {
  const entries = progressEntries.value;
  if (entries.length === 0) return 0;
  return (entries[entries.length - 1].timestamp - entries[0].timestamp);
});

/** 已调用的工具数（生成中提示用） */
const toolCallCount = computed(() => {
  return progressEntries.value.filter(e => e.type === 'tool_call').length;
});

/** 历史事件去重集合（key: timestamp|type|toolName|round，防止挂载拉取与订阅窗口期重复） */
const seenEventKeys = new Set<string>();

/** 当前展示的帧 */
const currentFrame = computed<Frame | null>(() => {
  return frames.value[currentIndex.value] ?? null;
});

/** 是否为最新帧（用于决定是否显示「重新生成」按钮） */
const isLatestFrame = computed(() => {
  return currentIndex.value === frames.value.length - 1;
});

/** 帧总数 */
const frameCount = computed(() => frames.value.length);

/** 是否可上一帧 */
const canPrev = computed(() => currentIndex.value > 0 && !loading.value);

/** 是否可下一帧 */
const canNext = computed(() => currentIndex.value < frames.value.length - 1 && !loading.value);

/** 状态章文案（工单条与工单夹保持一致） */
const statusStamps: Record<TaskStatus, string> = {
  active: '在办',
  completed: '已结',
  archived: '归档',
};

/** 工单条状态章样式（在办用成功色，其余中性） */
const statusBadgeClass = computed(() => {
  return props.task.status === 'active' ? 'ok' : '';
});

/**
 * 工序卡进度：已完成 + 待完成 = 总步数
 *
 * 当前阶段通常已经在 pendingItems 里（Agent 的写法如此），不再重复计数，
 * 保证「完成 3 / 6」这种读法成立；只有当待完成为空却仍有当前阶段时，
 * 才把阶段本身算作一步，避免显示成 3 / 3 已完成。
 */
const doneCount = computed(() => state.value?.completedItems.length ?? 0);
const totalSteps = computed(() => {
  if (!state.value) return 0;
  const pending = state.value.pendingItems.length;
  const phaseStep = pending === 0 && state.value.currentPhase ? 1 : 0;
  return state.value.completedItems.length + pending + phaseStep;
});

/** 指令行右侧 mono 提示：下一页是第几页 / 当前状态 */
const cmdHint = computed(() => {
  if (props.task.status === 'completed') return '工单已结';
  if (loading.value) return '交付中';
  return `下一页 = ${pad2(frameCount.value + 1)}`;
});

/** 指令行占位文案 */
const cmdPlaceholder = computed(() => {
  if (props.task.status === 'completed') return '任务已完成，不能再追加要求';
  if (loading.value) return 'Agent 正在交付内容，稍后可继续追加要求';
  return '输入追加要求，Agent 会据此继续交付下一页（Enter 发送 · Shift+Enter 换行）';
});

/** 两位补零（页码 / 工单号统一宽度） */
function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** 工单号：`WO-` + id 前 4 位（库里没有人类可读编号，只做展示派生） */
function workOrderNo(id: string): string {
  return `WO-${id.replace(/-/g, '').slice(0, 4).toUpperCase()}`;
}

/** 日志条目的时刻（HH:MM） */
function formatClock(ts: number): string {
  const d = new Date(ts);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/**
 * 按页名反查页码（日志里「第 03 页已交付」用）
 * 找不到就返回空串，模板退化为只显示页名。
 */
function frameRevByTitle(title?: string): string {
  if (!title) return '';
  const idx = frames.value.findIndex(f => f.title === title);
  return idx >= 0 ? pad2(idx + 1) : '';
}

/** 加载任务数据（帧列表 + State） */
async function loadTaskData() {
  try {
    loading.value = true;
    loadingHint.value = '加载任务数据...';
    errorMsg.value = null;

    const [frameList, taskState] = await Promise.all([
      window.electron.taskWorkspace.getFrames(props.task.id),
      window.electron.taskWorkspace.getState(props.task.id),
    ]);

    frames.value = (frameList as Frame[]) || [];
    state.value = (taskState as TaskState) || null;

    // 默认定位到最新帧
    currentIndex.value = Math.max(0, frames.value.length - 1);

    // 如果 0 帧，说明 Agent 可能正在生成第一帧（新建任务场景）
    // 保持 loading 状态，等待 onFrameRendered / onFrameError / onAgentProgress 事件
    if (frames.value.length === 0) {
      loading.value = true;
      loadingHint.value = 'Agent 正在生成第一帧...';
    }
  } catch (err) {
    errorMsg.value = `加载失败：${err instanceof Error ? err.message : String(err)}`;
  } finally {
    // 仅当已有帧时才关闭 loading（0 帧场景由事件回调关闭）
    if (frames.value.length > 0) {
      loading.value = false;
    }
  }
}

/** 处理帧内按钮点击 */
async function handleActionClick(actionId: string) {
  if (!currentFrame.value || loading.value) return;
  try {
    loading.value = true;
    loadingHint.value = 'Agent 正在处理操作，生成下一帧...';
    errorMsg.value = null;
    const preferredModel = await getPreferredModel();
    await window.electron.taskWorkspace.clickAction(
      props.task.id,
      currentFrame.value.id,
      actionId,
      preferredModel,
    );
    // 等待 onFrameRendered 事件触发刷新
  } catch (err) {
    loading.value = false;
    errorMsg.value = `操作失败：${err instanceof Error ? err.message : String(err)}`;
  }
}

/** 处理指令输入提交 */
async function handleSendCommand() {
  const text = commandText.value.trim();
  if (!text || loading.value) return;
  try {
    loading.value = true;
    loadingHint.value = 'Agent 正在基于指令生成下一帧...';
    errorMsg.value = null;
    commandText.value = '';
    const preferredModel = await getPreferredModel();
    await window.electron.taskWorkspace.sendCommand(props.task.id, text, preferredModel);
    // 等待 onFrameRendered 事件触发刷新
  } catch (err) {
    loading.value = false;
    errorMsg.value = `发送失败：${err instanceof Error ? err.message : String(err)}`;
  }
}

/** 处理重新生成当前帧 */
async function handleRebuild() {
  if (loading.value) return;
  try {
    loading.value = true;
    loadingHint.value = 'Agent 正在基于当前 State 重新生成此帧...';
    errorMsg.value = null;
    const preferredModel = await getPreferredModel();
    await window.electron.taskWorkspace.rebuildFrame(props.task.id, preferredModel);
    // 等待 onFrameRendered 事件触发刷新
  } catch (err) {
    loading.value = false;
    errorMsg.value = `重新生成失败：${err instanceof Error ? err.message : String(err)}`;
  }
}

/** 处理标记任务完成：显示二次确认弹窗 */
function handleComplete() {
  if (loading.value || props.task.status === 'completed') return;
  completeConfirmVisible.value = true;
}

/** 确认标记任务完成 */
async function confirmComplete() {
  completeConfirmVisible.value = false;
  try {
    loading.value = true;
    loadingHint.value = '正在标记任务完成...';
    await window.electron.taskWorkspace.completeTask(props.task.id);
    // onTaskCompleted 事件会触发刷新
  } catch (err) {
    loading.value = false;
    errorMsg.value = `标记完成失败：${err instanceof Error ? err.message : String(err)}`;
  }
}

/** 取消标记任务完成 */
function cancelComplete() {
  completeConfirmVisible.value = false;
}

/** 帧渲染完成事件回调：刷新帧列表并定位到最新帧 */
async function onFrameRendered(data: { taskId: string; frame: any }) {
  // 仅处理当前任务的事件
  if (data.taskId !== props.task.id) return;
  try {
    // 重新拉取帧列表与 State
    const [frameList, taskState] = await Promise.all([
      window.electron.taskWorkspace.getFrames(props.task.id),
      window.electron.taskWorkspace.getState(props.task.id),
    ]);
    frames.value = (frameList as Frame[]) || [];
    state.value = (taskState as TaskState) || null;
    // 定位到最新帧
    currentIndex.value = Math.max(0, frames.value.length - 1);
    // 通知父级任务已变更（帧数/状态可能变化）
    emit('task-changed');
  } catch (err) {
    errorMsg.value = `刷新失败：${err instanceof Error ? err.message : String(err)}`;
  } finally {
    loading.value = false;
    // loading 结束：退出强制展开周期（帧已就绪，日志栏不再需要兜底展示）
    progressPanelDismissed.value = false;
  }
}

/** 帧生成失败事件回调：显示错误并停止 loading */
function onFrameError(data: { taskId: string; error: string }) {
  // 仅处理当前任务的事件
  if (data.taskId !== props.task.id) return;
  loading.value = false;
  progressPanelDismissed.value = false;
  errorMsg.value = data.error;
}

/** 任务完成事件回调：停止 loading 并通知父级刷新任务列表 */
function onTaskCompleted(data: { taskId: string }) {
  // 仅处理当前任务的事件
  if (data.taskId !== props.task.id) return;
  loading.value = false;
  loadingHint.value = '任务已完成';
  // 通知父级任务已变更（状态变为 completed）
  emit('task-changed');
}

/**
 * Agent 工作进度事件回调：更新作业日志
 *
 * 事件类型：
 * - round_start: 新一轮开始 → 显示日志栏、更新轮次
 * - tool_call: 工具调用中 → 添加进度条目
 * - tool_progress: 工具执行心跳 → 不追加条目，就地刷新对应 tool_call 的耗时
 * - llm_progress: 推理心跳 → 不追加条目，更新日志头"推理中"状态与 loading 提示
 * - tool_result: 工具执行完成 → 添加结果条目
 * - frame_generated: 帧已生成 → 添加成功条目
 * - finished: Agent 结束 → 标记完成，3 秒后自动收起日志栏
 */
function onAgentProgress(data: {
  taskId: string;
  type: ProgressEntry['type'];
  round?: number;
  maxRounds?: number;
  toolName?: string;
  toolArgs?: string;
  result?: string;
  success?: boolean;
  message?: string;
  frameTitle?: string;
  elapsed?: number;
  /** 事件产生时间戳（主进程时钟，历史回放排序/去重用） */
  timestamp?: number;
}, opts?: { silent?: boolean }) {
  // 仅处理当前任务的事件
  if (data.taskId !== props.task.id) return;

  // 历史回放去重：挂载时先拉历史再订阅存在窗口期，同一事件可能经两条路径到达
  const eventKey = `${data.timestamp ?? 0}|${data.type}|${data.toolName ?? ''}|${data.round ?? ''}`;
  if (seenEventKeys.has(eventKey)) return;
  seenEventKeys.add(eventKey);

  // 任何非心跳事件都意味着 LLM 推理已结束（进入工具调用/出结果）
  if (data.type !== 'llm_progress') {
    llmBusy.value = false;
  }

  // silent 模式（回放已结束任务的历史）：只填充数据，不打开日志栏
  if (!opts?.silent && !progressVisible.value) {
    progressVisible.value = true;
  }
  // 清除自动收起定时器（Agent 还在工作）
  if (panelHideTimer) {
    clearTimeout(panelHideTimer);
    panelHideTimer = null;
  }

  // 更新轮次信息
  if (data.round) currentRound.value = data.round;
  if (data.maxRounds) maxRounds.value = data.maxRounds;

  // 心跳事件就地刷新，不产生新条目（防止长任务条目无限膨胀）
  if (data.type === 'tool_progress') {
    // 从后往前找最近的同名 tool_call 条目，刷新其耗时
    for (let i = progressEntries.value.length - 1; i >= 0; i--) {
      const entry = progressEntries.value[i];
      if (entry.type === 'tool_call' && entry.toolName === data.toolName) {
        entry.elapsed = data.elapsed;
        entry.timestamp = data.timestamp ?? Date.now();
        break;
      }
    }
    // 同步 loading 提示：让工单条的状态跟手
    loadingHint.value = `正在${formatToolName(data.toolName || '')} · ${formatDuration(data.elapsed ?? 0)}`;
    return;
  }
  if (data.type === 'llm_progress') {
    llmBusy.value = true;
    llmElapsed.value = data.elapsed ?? 0;
    // 推理期此前是反馈真空期：动态提示让用户明确知道"模型在思考"
    loadingHint.value = `模型推理中 · ${formatDuration(data.elapsed ?? 0)}`;
    return;
  }

  // 普通事件：添加进度条目
  progressEntries.value.push({ ...data, timestamp: data.timestamp ?? Date.now() });

  // 动态更新 loading 提示（跟随 Agent 实际动作）
  if (data.type === 'round_start') {
    loadingHint.value = `第 ${data.round}/${data.maxRounds ?? maxRounds.value} 轮进行中...`;
  } else if (data.type === 'tool_call') {
    loadingHint.value = `正在${formatToolName(data.toolName || '')}...`;
  } else if (data.type === 'frame_generated') {
    loadingHint.value = `帧「${data.frameTitle ?? ''}」已生成`;
  }

  // finished 事件：3 秒后自动收起日志栏
  if (data.type === 'finished') {
    agentFinished.value = true;
    llmBusy.value = false;
    loadingHint.value = data.success ? '任务处理完成' : (data.message || 'Agent 已结束');
    // 安全保障：如果 Agent 结束时仍无帧（失败场景），关闭 loading
    if (!data.success && frames.value.length === 0) {
      loading.value = false;
      progressPanelDismissed.value = false;
    }
    // silent 模式日志栏本就未打开，无需安排自动收起
    if (!opts?.silent) {
      panelHideTimer = setTimeout(() => {
        progressVisible.value = false;
      }, 3000);
    }
  }
}

/**
 * 拉取任务的 Agent 进度历史（挂载时调用，补齐订阅前丢失的早期事件）
 *
 * 分两种模式：
 * - Agent 仍在工作（缓冲无 finished）：正常回放，日志栏打开实时跟进
 * - Agent 已结束（缓冲含 finished）：静默回放，只填充条目不打开日志栏——
 *   切换任务再切回、或挂载晚于 Agent 完成时，弹出已完成日志毫无意义
 */
async function loadAgentProgressHistory() {
  try {
    const history = await window.electron.taskWorkspace.getAgentProgress(props.task.id);
    if (Array.isArray(history) && history.length > 0) {
      const agentDone = history.some(ev => ev.type === 'finished');
      // 逐条走 onAgentProgress（含去重），保证与实时事件同一套合并/展示逻辑
      for (const ev of history) {
        onAgentProgress(ev, { silent: agentDone });
      }
    }
  } catch {
    // 历史拉取失败不阻塞主流程（实时订阅仍在工作）
  }
}

/**
 * 手动收起作业日志栏
 *
 * 两种场景：
 * 1. 正常事件驱动打开（progressVisible=true）→ 直接关闭
 * 2. 0 帧 loading 强制展开 → 记录 dismissed，本次 loading 周期不再弹出
 */
function closeProgressPanel() {
  if (!progressVisible.value && progressPanelShown.value) {
    // 处于强制展开状态：标记用户主动关闭
    progressPanelDismissed.value = true;
    return;
  }
  progressVisible.value = false;
  if (panelHideTimer) {
    clearTimeout(panelHideTimer);
    panelHideTimer = null;
  }
}

/** 格式化时长（毫秒 → "3s" / "1m 24s"） */
function formatDuration(ms: number): string {
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.round((ms % 60_000) / 1000);
  return `${m}m ${s}s`;
}

/** 清空进度记录（切换任务时调用） */
function resetProgress() {
  progressEntries.value = [];
  currentRound.value = 0;
  agentFinished.value = false;
  llmBusy.value = false;
  llmElapsed.value = 0;
  progressPanelDismissed.value = false;
  seenEventKeys.clear();
  if (panelHideTimer) {
    clearTimeout(panelHideTimer);
    panelHideTimer = null;
  }
}

/** 格式化工具名（将下划线转为可读文本） */
function formatToolName(name: string): string {
  const displayNames: Record<string, string> = {
    'web_search': '网页搜索',
    'web_fetch': '网页抓取',
    'current_time': '获取时间',
    'memory_search': '记忆检索',
    'memory_write': '记忆写入',
    'memory_reflect': '记忆反思',
    'memory_explore_relations': '记忆关系探索',
    'search_knowledge_base': '知识库搜索',
    'search_vault': '笔记搜索',
    'create_note': '创建笔记',
    'task_ws_render_frame': '生成帧',
    'task_ws_update_state': '更新状态',
  };
  return displayNames[name] || name;
}

/** 上一帧 */
function goPrev() {
  if (canPrev.value) currentIndex.value--;
}

/** 下一帧 */
function goNext() {
  if (canNext.value) currentIndex.value++;
}

/** 跳转到最新帧 */
function goLatest() {
  currentIndex.value = Math.max(0, frames.value.length - 1);
}

/** 跳转到指定页（页码条刻度点击） */
function goToFrame(index: number) {
  if (loading.value) return;
  if (index < 0 || index >= frames.value.length) return;
  currentIndex.value = index;
}

/**
 * 检测任务描述是否溢出（实际行数 > 2）
 *
 * 实现思路：
 * 1. 临时移除 `.collapsed` 类，测量文本完整高度（scrollHeight）
 * 2. 重新加上 `.collapsed` 类，测量截断后高度
 * 3. 完整高度 > 截断高度（含 1px 容差，规避亚像素误差）即认为溢出
 *
 * 触发时机：挂载后、任务切换后、描述内容变化后
 */
function checkDescOverflow() {
  const el = descRef.value;
  if (!el) {
    descOverflow.value = false;
    return;
  }
  // 临时移除截断以测量完整高度
  el.classList.remove('collapsed');
  const fullHeight = el.scrollHeight;
  // 恢复截断以测量折叠高度
  el.classList.add('collapsed');
  const clampedHeight = el.scrollHeight;
  // +1px 容差避免亚像素导致误判
  descOverflow.value = fullHeight > clampedHeight + 1;
}

/** 切换任务描述展开/收起状态 */
function toggleDesc() {
  descExpanded.value = !descExpanded.value;
}

/** 指令输入框快捷键：Enter 发送，Shift+Enter 换行 */
function handleCommandKeydown(e: KeyboardEvent) {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    handleSendCommand();
  }
}

/** 监听任务切换：重新加载数据 */
watch(
  () => props.task.id,
  () => {
    resetProgress();
    // 切换任务时重置描述展开状态（新任务默认折叠为 2 行）
    descExpanded.value = false;
    loadTaskData();
  },
);

/**
 * 监听任务描述变化：重置展开状态并重新检测是否溢出
 * - immediate 保证组件挂载时也会检测一次（首次渲染即长描述场景）
 * - 切换任务、描述被更新时均会触发
 */
watch(
  () => props.task.description,
  () => {
    descExpanded.value = false;
    nextTick(checkDescOverflow);
  },
  { immediate: true },
);

onMounted(() => {
  loadTaskData();
  // 订阅帧渲染事件
  unsubscribeFrameRendered = window.electron.taskWorkspace.onFrameRendered(onFrameRendered);
  // 订阅帧生成失败事件
  unsubscribeFrameError = window.electron.taskWorkspace.onFrameError(onFrameError);
  // 订阅任务完成事件（用户点击"任务完成"按钮触发）
  unsubscribeTaskCompleted = window.electron.taskWorkspace.onTaskCompleted(onTaskCompleted);
  // 订阅 Agent 工作进度事件（作业日志）
  // ★ 反馈链修复：先同步订阅再异步拉取主进程缓冲的历史事件——
  // 创建任务 IPC 返回后 Agent 立即开始工作，round_start 等早期事件
  // 在本组件挂载前就已发出，仅靠订阅必然丢失。拉取历史经
  // seenEventKeys 去重，与实时事件双路径安全合并。
  unsubscribeAgentProgress = window.electron.taskWorkspace.onAgentProgress(onAgentProgress);
  loadAgentProgressHistory();
});

onBeforeUnmount(() => {
  // 取消订阅
  if (unsubscribeFrameRendered) {
    unsubscribeFrameRendered();
    unsubscribeFrameRendered = null;
  }
  if (unsubscribeFrameError) {
    unsubscribeFrameError();
    unsubscribeFrameError = null;
  }
  if (unsubscribeTaskCompleted) {
    unsubscribeTaskCompleted();
    unsubscribeTaskCompleted = null;
  }
  if (unsubscribeAgentProgress) {
    unsubscribeAgentProgress();
    unsubscribeAgentProgress = null;
  }
  // 清理日志栏定时器
  if (panelHideTimer) {
    clearTimeout(panelHideTimer);
    panelHideTimer = null;
  }
  // 清理导出提示定时器
  if (exportMsgTimer) {
    clearTimeout(exportMsgTimer);
    exportMsgTimer = null;
  }
});
</script>

<template>
  <div class="bench">
    <!-- 左：图纸台主区 -->
    <div class="bench-main">
      <!-- 工单条 -->
      <header class="bench-head">
        <div class="bench-head-row">
          <span class="bench-no">{{ workOrderNo(task.id) }}</span>
          <h2 class="bench-title">{{ task.title }}</h2>
          <span class="bench-badges">
            <span class="badge" :class="statusBadgeClass">{{ statusStamps[task.status] }}</span>
            <span v-if="frames.length > 0" class="badge">P {{ pad2(currentIndex + 1) }} / {{ pad2(frames.length) }}</span>
            <!-- 生成中：直接用 Agent 当前动作做状态章，比单纯转圈更有信息量 -->
            <span v-if="loading" class="badge live bench-live" :title="loadingHint">{{ loadingHint }}</span>
          </span>
          <div class="bench-head-actions">
            <button
              class="chip"
              :class="{ accent: progressPanelShown }"
              :title="progressPanelShown ? '收起作业日志' : '展开作业日志'"
              @click="toggleLog"
            >
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M4 6h16" /><path d="M4 12h16" /><path d="M4 18h10" /></svg>
              作业日志
            </button>
            <button
              class="chip"
              :disabled="loading || exporting || frames.length === 0"
              :title="frames.length === 0 ? '暂无可导出的内容页' : '导出为 PDF 文件，便于分享'"
              @click.stop="handleExportPdf"
            >
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12" /><path d="M7.5 10.5 12 15l4.5-4.5" /><path d="M4 19h16" /></svg>
              {{ exporting ? '导出中…' : '导出 PDF' }}
            </button>
          </div>
        </div>

        <!-- 工单说明：默认两行截断 -->
        <div v-if="task.description" class="bench-desc-wrap">
          <p
            ref="descRef"
            class="bench-desc"
            :class="{ collapsed: !descExpanded }"
          >{{ task.description }}</p>
          <button
            v-if="descOverflow"
            class="bench-desc-toggle"
            type="button"
            :aria-expanded="descExpanded"
            @click="toggleDesc"
          >{{ descExpanded ? '收起' : '展开' }}</button>
        </div>

        <!-- 导出结果提示（行内，5s 自动消失） -->
        <p
          v-if="exportMsg"
          class="bench-export-msg"
          :class="{ 'is-error': exportMsgIsError }"
          :title="exportMsg"
        >{{ exportMsg }}</p>
      </header>

      <!-- 工序卡（TaskState） -->
      <section v-if="state" class="proc">
        <button class="proc-head" :aria-expanded="statePanelExpanded" @click="statePanelExpanded = !statePanelExpanded">
          <svg
            class="proc-caret"
            :class="{ open: statePanelExpanded }"
            width="9"
            height="9"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2.4"
            stroke-linecap="round"
            stroke-linejoin="round"
          ><polyline points="6 9 12 15 18 9" /></svg>
          <span class="proc-label">Process</span>
          <span class="proc-phase">
            当前阶段 <b>{{ state.currentPhase || '—' }}</b>
          </span>
          <span class="proc-ratio">完成 {{ doneCount }} / {{ totalSteps }}</span>
        </button>

        <div v-if="statePanelExpanded" class="proc-body">
          <div v-if="state.completedItems.length > 0" class="pgroup">
            <span class="pkey">已完成</span>
            <span v-for="item in state.completedItems" :key="item" class="pchip done">{{ item }}</span>
          </div>
          <div v-if="state.pendingItems.length > 0" class="pgroup">
            <span class="pkey">待完成</span>
            <span v-for="item in state.pendingItems" :key="item" class="pchip todo">{{ item }}</span>
          </div>
          <div v-if="state.contextSummary" class="proc-summary">
            <b>摘要</b>{{ state.contextSummary }}
          </div>
        </div>
      </section>

      <!-- 图纸区（可滚） -->
      <div class="bench-body">
        <!-- 错误提示 -->
        <div v-if="errorMsg" class="bench-error">
          <span>{{ errorMsg }}</span>
          <button class="icon-btn" title="关闭" @click="errorMsg = null">
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12" /><path d="M18 6 6 18" /></svg>
          </button>
        </div>

        <!-- 空态：无帧且非加载中（Agent 未运行或已失败） -->
        <div v-if="!loading && frames.length === 0" class="generating">
          <span class="gen-face">[ &nbsp;]</span>
          <span class="gen-title">还没有出图</span>
          <span class="gen-hint">在下方指令行写清要求，Agent 会开始交付第一页内容。</span>
        </div>

        <!-- 生成中：0 帧且 loading（新建任务后 Agent 正在生成第一帧） -->
        <div v-if="loading && frames.length === 0" class="generating">
          <span class="gen-face">[ <span class="gen-spin">⟳</span> ]</span>
          <span class="gen-title">正在准备第一页交付内容</span>
          <span class="gen-hint">Agent 正在读取任务描述并规划要查什么；右侧「作业日志」可实时看它每一步。</span>
          <div class="gen-steps">
            第 <b>{{ currentRound || 1 }}</b> / <b>{{ maxRounds }}</b> 轮 · 已调用 <b>{{ toolCallCount }}</b> 个工具 · <b>{{ formatDuration(taskElapsedMs) }}</b>
          </div>
        </div>

        <!-- 一张图纸 -->
        <FrameRenderer
          v-if="currentFrame"
          :frame="currentFrame"
          :is-current="isLatestFrame"
          :loading="loading"
          :task-completed="task.status === 'completed'"
          @action-click="handleActionClick"
          @rebuild="handleRebuild"
          @complete="handleComplete"
        />
      </div>

      <!-- 页码条 -->
      <footer v-if="frames.length > 0" class="reel">
        <button class="reel-btn" :disabled="!canPrev" @click="goPrev">← 上一页</button>
        <div class="reel-track">
          <button
            v-for="(frame, idx) in frames"
            :key="frame.id"
            class="reel-tick"
            :class="{ 'is-current': idx === currentIndex, 'is-rebuilt': frame.isRebuilt }"
            :disabled="loading"
            :title="frame.title || '未命名图纸'"
            @click="goToFrame(idx)"
          >{{ pad2(idx + 1) }}</button>
        </div>
        <span class="reel-label">第 <b>{{ currentIndex + 1 }}</b> / <b>{{ frames.length }}</b> 页</span>
        <button v-if="!isLatestFrame" class="reel-btn" @click="goLatest">跳到最新</button>
        <button class="reel-btn" :disabled="!canNext" @click="goNext">下一页 →</button>
      </footer>

      <!-- 指令行 -->
      <div class="cmdbar">
        <textarea
          v-model="commandText"
          class="cmd-input"
          rows="1"
          :placeholder="cmdPlaceholder"
          :disabled="loading || task.status === 'completed'"
          @keydown="handleCommandKeydown"
        />
        <span class="cmd-hint">{{ cmdHint }}</span>
        <button
          class="cmd-send"
          :disabled="!commandText.trim() || loading || task.status === 'completed'"
          @click="handleSendCommand"
        >发送</button>
      </div>
    </div>

    <!-- 右：作业日志（挤压主区，不是遮罩） -->
    <Transition name="log-slide">
      <aside v-if="progressPanelShown" class="log-panel">
        <header class="log-head">
          <span class="log-title">Agent Log</span>
          <span class="log-round">{{ currentRound }} / {{ maxRounds }} 轮</span>
          <span class="log-state">
            <span class="log-dot" :class="{ idle: agentFinished }"></span>
            <template v-if="agentFinished">已结束</template>
            <template v-else-if="llmBusy">推理中 {{ formatDuration(llmElapsed) }}</template>
            <template v-else>执行中 {{ formatDuration(taskElapsedMs) }}</template>
          </span>
          <button class="icon-btn" title="收起" @click="closeProgressPanel">
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12" /><path d="M18 6 6 18" /></svg>
          </button>
        </header>

        <div class="log-body">
          <template v-for="(entry, idx) in progressEntries" :key="idx + '-' + entry.type">
            <!-- 轮次分隔 -->
            <div v-if="entry.type === 'round_start'" class="entry-round">
              <span>⟳</span>
              <span>第 {{ entry.round }} 轮开始</span>
              <span class="entry-elapsed">{{ formatClock(entry.timestamp) }}</span>
            </div>

            <!-- 工具调用 -->
            <div v-else-if="entry.type === 'tool_call'" class="entry">
              <span class="entry-time">{{ formatClock(entry.timestamp) }}</span>
              <div class="entry-body">
                <div class="entry-tool">
                  <b>{{ formatToolName(entry.toolName || '') }}</b>
                  <span v-if="entry.toolArgs" class="entry-args">{{ entry.toolArgs }}</span>
                </div>
                <span v-if="entry.elapsed != null" class="entry-elapsed">{{ formatDuration(entry.elapsed) }}</span>
              </div>
            </div>

            <!-- 工具结果 -->
            <div v-else-if="entry.type === 'tool_result'" class="entry">
              <span class="entry-time">{{ formatClock(entry.timestamp) }}</span>
              <div class="entry-body">
                <div class="entry-result" :class="entry.success ? 'ok' : 'err'">{{ entry.result }}</div>
              </div>
            </div>

            <!-- 出图 -->
            <div v-else-if="entry.type === 'frame_generated'" class="entry">
              <span class="entry-time">{{ formatClock(entry.timestamp) }}</span>
              <div class="entry-body">
                <div class="entry-frame">
                  <template v-if="frameRevByTitle(entry.frameTitle)">
                    ▤ 第 <b>{{ frameRevByTitle(entry.frameTitle) }}</b> 页已交付 · {{ entry.frameTitle }}
                  </template>
                  <template v-else>
                    ▤ 内容页已交付 · {{ entry.frameTitle }}
                  </template>
                </div>
              </div>
            </div>

            <!-- Agent 结束 -->
            <div v-else-if="entry.type === 'finished'" class="entry">
              <span class="entry-time">{{ formatClock(entry.timestamp) }}</span>
              <div class="entry-body">
                <div class="entry-result" :class="entry.success ? 'ok' : 'err'">{{ entry.message }}</div>
              </div>
            </div>
          </template>
        </div>
      </aside>
    </Transition>

    <!-- 任务完成确认弹窗（Teleport 到 body，遵循项目硬约束：使用自定义模态窗） -->
    <Teleport to="body">
      <div v-if="completeConfirmVisible" class="bench-confirm-overlay" @click.self="cancelComplete">
        <div class="bench-confirm-dialog" ref="completeConfirmModalRef" v-bind="completeConfirmModalAttrs">
          <p class="bench-confirm-message">确定将此工单标记为已完成吗？完成后将无法继续追加内容页。</p>
          <div class="bench-confirm-actions">
            <button class="bench-confirm-btn cancel" @click="cancelComplete">取消</button>
            <button class="bench-confirm-btn confirm" @click="confirmComplete">确认完成</button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
/* 图纸台：主区 + 可挤压的作业日志栏
   背景透明，图纸（--panel）才是这一屏唯一的「纸」，与其它模块的卡片语言一致 */
.bench {
  position: relative;
  flex: 1;
  min-width: 0;
  height: 100%;
  display: flex;
  overflow: hidden;
}

.bench-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

/* ===== 工单条 ===== */
.bench-head {
  flex: none;
  padding: 14px 20px 12px;
  border-bottom: 1px solid var(--border);
}

.bench-head-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}

.bench-no {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.06em;
  color: var(--text-3);
  flex: none;
}

.bench-title {
  font-size: 16px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text);
  margin: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
  max-width: 46%;
}

.bench-badges {
  display: flex;
  align-items: center;
  gap: 5px;
  flex: none;
  min-width: 0;
}

.badge {
  display: inline-flex;
  align-items: center;
  height: 17px;
  padding: 0 5px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--panel-2);
  font-family: var(--mono);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.04em;
  color: var(--text-3);
  white-space: nowrap;
}

.badge.ok {
  color: var(--ok);
  border-color: color-mix(in srgb, var(--ok) 35%, transparent);
  background: var(--ok-soft);
}

.badge.live {
  color: var(--accent);
  border-color: rgba(var(--accent-rgb), 0.35);
  background: var(--accent-soft);
}

/* 状态章里塞的是 Agent 当前动作，长文案要截断 */
.bench-live {
  display: inline-block;
  max-width: 210px;
  line-height: 15px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bench-head-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
  flex: none;
}

.chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 9px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--panel);
  color: var(--text-2);
  font-family: inherit;
  font-size: 11px;
  cursor: pointer;
  white-space: nowrap;
  transition: border-color 0.12s, color 0.12s, background 0.12s;
}

.chip:hover:not(:disabled) {
  border-color: var(--text-3);
  color: var(--text);
}

.chip.accent {
  border-color: rgba(var(--accent-rgb), 0.45);
  color: var(--accent);
  background: var(--accent-soft);
}

.chip:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* 工单说明：两行截断 */
.bench-desc-wrap {
  margin-top: 7px;
}

.bench-desc {
  font-size: 11.5px;
  line-height: 1.65;
  color: var(--text-3);
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
}

.bench-desc.collapsed {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
}

/* 「展开/收起」按钮：mono 小字，低调 */
.bench-desc-toggle {
  margin-top: 3px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--accent);
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.04em;
  cursor: pointer;
  transition: opacity 0.12s;
}

.bench-desc-toggle:hover {
  opacity: 0.7;
}

.bench-export-msg {
  margin: 6px 0 0;
  font-size: 10.5px;
  color: var(--ok);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bench-export-msg.is-error {
  color: var(--danger);
}

/* ===== 工序卡 ===== */
.proc {
  flex: none;
  margin: 10px 20px 0;
  border: 1px solid var(--border-soft);
  border-radius: var(--r-md);
  background: var(--panel-2);
  overflow: hidden;
}

.proc-head {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 10px;
  border: 0;
  background: transparent;
  font-family: inherit;
  cursor: pointer;
  text-align: left;
  transition: background 0.12s;
}

.proc-head:hover {
  background: var(--hover);
}

.proc-caret {
  color: var(--text-3);
  flex: none;
  transition: transform 0.12s;
}

.proc-caret.open {
  transform: rotate(0deg);
}

.proc-caret:not(.open) {
  transform: rotate(-90deg);
}

.proc-label {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--text-3);
  flex: none;
}

.proc-phase {
  font-size: 11px;
  color: var(--text-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}

.proc-phase b {
  color: var(--accent);
  font-weight: 500;
}

.proc-ratio {
  margin-left: auto;
  font-family: var(--mono);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  color: var(--text-3);
  flex: none;
}

.proc-body {
  display: flex;
  flex-wrap: wrap;
  gap: 14px;
  padding: 0 10px 9px;
}

.pgroup {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  min-width: 0;
}

.pkey {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.04em;
  color: var(--text-3);
  flex: none;
}

.pchip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 18px;
  padding: 0 6px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--panel);
  font-size: 10.5px;
  color: var(--text-2);
  white-space: nowrap;
}

/* 已完成：划掉（印刷式笔迹，不做实心） */
.pchip.done {
  color: var(--text-3);
  text-decoration: line-through;
  text-decoration-thickness: 1px;
}

.pchip.todo {
  border-style: dashed;
  background: transparent;
}

.proc-summary {
  flex-basis: 100%;
  font-size: 10.5px;
  line-height: 1.6;
  color: var(--text-3);
  padding-top: 2px;
}

.proc-summary b {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.06em;
  font-weight: 500;
  color: var(--text-3);
  margin-right: 4px;
}

/* ===== 图纸区 ===== */
.bench-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  scrollbar-gutter: stable;
  padding: 12px 20px 20px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

/**
 * 图纸禁止被压扁
 *
 * FrameRenderer 根节点自带 overflow: hidden，按 flex 规范，这类 flex item 的
 * 自动最小尺寸为 0 —— 不写 flex: none 时它会被压到容器高度，图纸内部内容
 * 直接被裁掉，且因为没撑出高度，.bench-body 也不会出现滚动条。
 */
.bench-body :deep(.sheet) {
  flex: none;
}

/* 错误条同理：不允许被压缩 */
.bench-error {
  flex: none;
}

.bench-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 10px;
  border: 1px solid var(--error-border);
  border-radius: var(--r-sm);
  background: var(--danger-soft);
  color: var(--danger);
  font-size: 11.5px;
  line-height: 1.5;
}

/* ===== 生成中 / 空态 ===== */
.generating {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 30px;
  text-align: center;
}

.gen-face {
  font-family: var(--mono);
  font-size: 15px;
  letter-spacing: 0.1em;
  color: var(--text-3);
}

.gen-spin {
  display: inline-block;
  animation: gen-spin 1.6s linear infinite;
}

@keyframes gen-spin {
  to { transform: rotate(360deg); }
}

.gen-title {
  font-size: 13px;
  color: var(--text-2);
}

.gen-hint {
  font-size: 11.5px;
  color: var(--text-3);
  max-width: 380px;
  line-height: 1.7;
}

.gen-steps {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  justify-content: center;
  margin-top: 8px;
  font-family: var(--mono);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  color: var(--text-3);
}

.gen-steps b {
  color: var(--text-2);
  font-weight: 500;
}

/* ===== 页码条 ===== */
.reel {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 20px;
  border-top: 1px solid var(--border);
}

.reel-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--panel);
  color: var(--text-2);
  font-family: inherit;
  font-size: 11px;
  cursor: pointer;
  white-space: nowrap;
  flex: none;
  transition: border-color 0.12s, color 0.12s;
}

.reel-btn:hover:not(:disabled) {
  border-color: var(--text-3);
  color: var(--text);
}

.reel-btn:disabled {
  color: var(--text-3);
  cursor: default;
  opacity: 0.5;
}

/* 页码刻度：一格一页，当前页浅底强调，重构页虚线 */
.reel-track {
  display: flex;
  align-items: center;
  gap: 3px;
  flex: 1;
  min-width: 0;
  overflow-x: auto;
  overflow-y: hidden;
}

.reel-tick {
  height: 18px;
  min-width: 20px;
  padding: 0 4px;
  border: 1px solid var(--border);
  border-radius: 3px;
  background: var(--panel);
  color: var(--text-3);
  font-family: var(--mono);
  font-size: 9.5px;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  flex: none;
  transition: border-color 0.12s, color 0.12s, background 0.12s;
}

.reel-tick:hover:not(:disabled) {
  border-color: var(--text-3);
  color: var(--text-2);
}

.reel-tick.is-current {
  border-color: rgba(var(--accent-rgb), 0.5);
  background: var(--accent-soft);
  color: var(--accent);
}

.reel-tick.is-rebuilt {
  border-style: dashed;
}

.reel-tick:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.reel-label {
  font-family: var(--mono);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.04em;
  color: var(--text-3);
  flex: none;
}

.reel-label b {
  color: var(--text-2);
  font-weight: 500;
}

/* ===== 指令行 ===== */
.cmdbar {
  flex: none;
  display: flex;
  align-items: flex-end;
  gap: 8px;
  padding: 10px 20px 12px;
  border-top: 1px solid var(--border);
}

.cmd-input {
  flex: 1;
  min-width: 0;
  min-height: 34px;
  max-height: 96px;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--panel);
  color: var(--text);
  font-family: inherit;
  font-size: 12px;
  line-height: 1.5;
  resize: none;
  outline: none;
  transition: border-color 0.12s;
}

.cmd-input::placeholder {
  color: var(--text-3);
}

.cmd-input:focus {
  border-color: var(--text-3);
}

.cmd-input:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.cmd-hint {
  flex: none;
  font-family: var(--mono);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  color: var(--text-3);
  padding-bottom: 9px;
  white-space: nowrap;
}

/* 本屏唯一的实心强调 */
.cmd-send {
  height: 34px;
  padding: 0 14px;
  border: 1px solid var(--accent);
  border-radius: var(--r-sm);
  background: var(--accent);
  color: #fff;
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  flex: none;
  transition: background 0.12s, border-color 0.12s, opacity 0.12s;
}

.cmd-send:hover:not(:disabled) {
  background: var(--accent-hover);
  border-color: var(--accent-hover);
}

.cmd-send:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* ===== 作业日志（挤压主区） ===== */
.log-panel {
  flex: none;
  width: 320px;
  border-left: 1px solid var(--border);
  background: var(--panel-2);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.log-head {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 11px 12px 9px;
  border-bottom: 1px solid var(--border);
}

.log-title {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--text-3);
  flex: none;
}

.log-round {
  font-family: var(--mono);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  color: var(--text-2);
  flex: none;
}

.log-state {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  font-family: var(--mono);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  color: var(--accent);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 状态灯：工作中呼吸，结束后转灰常亮 */
.log-dot {
  width: 5px;
  height: 5px;
  border-radius: 99px;
  background: var(--accent);
  flex: none;
  animation: log-pulse 1.4s ease-in-out infinite;
}

.log-dot.idle {
  background: var(--text-3);
  animation: none;
}

@keyframes log-pulse {
  0%, 100% { opacity: 0.35; }
  50% { opacity: 1; }
}

.log-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  scrollbar-gutter: stable;
  padding: 10px 12px 16px;
  display: flex;
  flex-direction: column;
  gap: 9px;
}

/* 一条日志 */
.entry {
  display: flex;
  gap: 7px;
  font-size: 11px;
  line-height: 1.6;
  color: var(--text-2);
}

.entry-time {
  flex: none;
  width: 34px;
  font-family: var(--mono);
  font-size: 9.5px;
  font-variant-numeric: tabular-nums;
  color: var(--text-3);
  padding-top: 2px;
}

.entry-body {
  min-width: 0;
  flex: 1;
}

/* 轮次分隔 */
.entry-round {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 3px 0;
  border-top: 1px dashed var(--border);
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.08em;
  color: var(--text-3);
}

.entry-round:first-child {
  border-top: 0;
  padding-top: 0;
}

.entry-tool {
  display: flex;
  align-items: baseline;
  gap: 5px;
  flex-wrap: wrap;
}

.entry-tool b {
  font-family: var(--mono);
  font-size: 10.5px;
  font-weight: 500;
  color: var(--text);
}

.entry-args {
  font-family: var(--mono);
  font-size: 9.5px;
  color: var(--text-3);
  word-break: break-all;
}

.entry-result {
  font-size: 10.5px;
  color: var(--text-2);
  word-break: break-word;
}

/* 结果前加符号，成功绿、失败红 */
.entry-result.ok::before {
  content: '✓ ';
  color: var(--ok);
}

.entry-result.err::before {
  content: '✗ ';
  color: var(--danger);
}

.entry-frame {
  font-size: 10.5px;
  color: var(--text-2);
  padding: 4px 6px;
  border: 1px solid rgba(var(--accent-rgb), 0.3);
  border-radius: 4px;
  background: var(--accent-soft);
  word-break: break-word;
}

.entry-frame b {
  font-family: var(--mono);
  color: var(--accent);
  font-weight: 500;
}

.entry-elapsed {
  font-family: var(--mono);
  font-size: 9.5px;
  font-variant-numeric: tabular-nums;
  color: var(--text-3);
  margin-left: auto;
  flex: none;
}

/* 滑入滑出（宽度已被 flex 占位，这里只做位移淡入） */
.log-slide-enter-active,
.log-slide-leave-active {
  transition: opacity 0.18s ease, transform 0.18s ease;
}

.log-slide-enter-from,
.log-slide-leave-to {
  opacity: 0;
  transform: translateX(16px);
}

/* 窄窗口：日志栏变窄；再窄则浮在主区上方（保留功能，但不再挤压图纸） */
@media (max-width: 1120px) {
  .log-panel {
    width: 280px;
  }
}

@media (max-width: 980px) {
  /* 空间紧张时让位给输入框，页码条已经能说明「第几页」 */
  .cmd-hint {
    display: none;
  }

  .bench-head {
    padding: 12px 14px 10px;
  }

  .proc {
    margin: 10px 14px 0;
  }

  .bench-body {
    padding: 10px 14px 16px;
  }

  .reel {
    padding: 7px 14px;
  }

  .cmdbar {
    padding: 8px 14px 10px;
  }

  /* 空间不够时改为浮层，避免把图纸挤成一条 */
  .log-panel {
    position: absolute;
    top: 0;
    right: 0;
    bottom: 0;
    width: 300px;
    z-index: var(--z-dropdown);
    box-shadow: -8px 0 24px rgba(0, 0, 0, 0.16);
  }

  .bench-title {
    max-width: 100%;
  }
}

/* ===== 完成确认弹窗（Teleport 到 body） ===== */
.bench-confirm-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.55);
  backdrop-filter: blur(3px);
  -webkit-backdrop-filter: blur(3px);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: var(--z-modal);
}

.bench-confirm-dialog {
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  padding: 20px;
  min-width: 320px;
  max-width: 420px;
  box-shadow: var(--shadow-modal);
}

.bench-confirm-message {
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--text);
  margin: 0 0 18px;
}

.bench-confirm-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.bench-confirm-btn {
  height: 30px;
  padding: 0 12px;
  border-radius: var(--r-sm);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
  transition: border-color 0.12s, background 0.12s, color 0.12s;
}

.bench-confirm-btn.cancel {
  border: 1px solid var(--border);
  background: var(--panel);
  color: var(--text-2);
}

.bench-confirm-btn.cancel:hover {
  border-color: var(--text-3);
  color: var(--text);
}

.bench-confirm-btn.confirm {
  border: 1px solid var(--accent);
  background: var(--accent);
  color: #fff;
}

.bench-confirm-btn.confirm:hover {
  background: var(--accent-hover);
  border-color: var(--accent-hover);
}
</style>
