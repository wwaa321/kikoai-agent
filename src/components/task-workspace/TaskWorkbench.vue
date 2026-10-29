<script setup lang="ts">
/**
 * TaskWorkbench — 任务工作台
 *
 * 职责：
 * 1. 加载并展示当前任务的帧序列（Frame 列表 + 翻页）
 * 2. 显示当前任务状态面板（State：已完成/当前阶段/待完成）
 * 3. 提供底部指令输入框，触发 Agent 生成下一帧
 * 4. 监听主进程 `task-workspace:frame-rendered` 事件，刷新帧列表
 *
 * 交互流程：
 * - 用户点击帧内按钮 → 调用 clickAction → Agent 生成下一帧 → 事件通知 → 刷新
 * - 用户输入指令 → 调用 sendCommand → Agent 生成下一帧 → 事件通知 → 刷新
 * - 用户点击「重新生成」→ 调用 rebuildFrame → Agent 重构当前帧 → 事件通知 → 刷新
 *
 * 设计要点：
 * - 帧列表支持翻页（上一帧/下一帧），默认定位到最新帧
 * - State 面板可折叠，节省垂直空间
 * - loading 期间禁用所有交互（按钮/输入/翻页）
 */
import { ref, computed, onMounted, onBeforeUnmount, watch, nextTick } from 'vue';
import type { Frame, TaskState, Task } from '../../task-workspace/types';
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
 * 设置导出结果提示（标题栏内联展示，5s 后自动清除）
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
/** State 面板是否展开 */
const statePanelExpanded = ref(true);
/** 错误信息 */
const errorMsg = ref<string | null>(null);
/** 任务完成确认弹窗是否可见 */
const completeConfirmVisible = ref(false);
/** U-1: 完成确认弹窗 a11y 增强（焦点陷阱/Esc/焦点转移） */
const completeConfirmModalRef = ref<HTMLElement | null>(null);
const { modalAttrs: completeConfirmModalAttrs } = useModalA11y(completeConfirmVisible, completeConfirmModalRef, cancelComplete);
/** 帧导航菜单是否展开（用于快速跳转到任意帧） */
const frameMenuVisible = ref(false);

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

// ── Agent 实时工作流面板状态 ──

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
/** 工作流面板是否可见（Agent 事件触发） */
const progressVisible = ref(false);
/**
 * 用户在 0 帧 loading 期间手动关闭强制展开的面板
 * （关闭后本次 loading 周期内不再强制弹出，避免打扰）
 */
const progressPanelDismissed = ref(false);
/** LLM 是否推理中（llm_progress 心跳区间），用于面板头部状态显示 */
const llmBusy = ref(false);
/** LLM 已推理时长（毫秒） */
const llmElapsed = ref(0);
/** 当前轮次 */
const currentRound = ref(0);
/** 最大轮次 */
const maxRounds = ref(15);
/** Agent 是否已完成（用于面板自动收起延迟） */
const agentFinished = ref(false);
/** 面板自动收起定时器 */
let panelHideTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * 面板最终可见性（模板使用）
 *
 * 两部分来源：
 * 1. progressVisible —— 收到 Agent 进度事件后打开
 * 2. 0 帧 loading 强制展开 —— 新建任务首帧生成期间 Agent 可能长时间静默
 *    （LLM 推理 30s+），强制展开让用户立刻看到工作流面板而非干等转圈
 */
const progressPanelShown = computed(() => {
  return progressVisible.value
    || (loading.value && frames.value.length === 0 && !progressPanelDismissed.value);
});

/**
 * 任务已进行时长（面板头部展示，回答"是不是卡住了"）
 *
 * 取首条与最新事件的时间差；推理/工具心跳每 3s 刷新一次，
 * 无需额外定时器即可保持"活"的观感。
 */
const taskElapsedMs = computed(() => {
  const entries = progressEntries.value;
  if (entries.length === 0) return 0;
  return (entries[entries.length - 1].timestamp - entries[0].timestamp);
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
    // loading 结束：退出强制展开周期（帧已就绪，面板不再需要兜底展示）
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
 * Agent 工作进度事件回调：更新工作流面板
 *
 * 事件类型：
 * - round_start: 新一轮开始 → 显示面板、更新轮次
 * - tool_call: 工具调用中 → 添加进度条目
 * - tool_progress: 工具执行心跳 → 不追加条目，就地刷新对应 tool_call 的耗时
 * - llm_progress: 推理心跳 → 不追加条目，更新面板头部"推理中"状态与 loading 提示
 * - tool_result: 工具执行完成 → 添加结果条目
 * - frame_generated: 帧已生成 → 添加成功条目
 * - finished: Agent 结束 → 标记完成，3 秒后自动收起面板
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

  // silent 模式（回放已结束任务的历史）：只填充数据，不打开面板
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
    // 同步 loading 提示：让标题栏的"正在生成"跟随工具进度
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

  // finished 事件：3 秒后自动收起面板
  if (data.type === 'finished') {
    agentFinished.value = true;
    llmBusy.value = false;
    loadingHint.value = data.success ? '任务处理完成' : (data.message || 'Agent 已结束');
    // 安全保障：如果 Agent 结束时仍无帧（失败场景），关闭 loading
    if (!data.success && frames.value.length === 0) {
      loading.value = false;
      progressPanelDismissed.value = false;
    }
    // silent 模式面板本就未打开，无需安排自动收起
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
 * - Agent 仍在工作（缓冲无 finished）：正常回放，面板打开实时跟进
 * - Agent 已结束（缓冲含 finished）：静默回放，只填充条目不打开面板——
 *   切换任务再切回、或挂载晚于 Agent 完成时，弹出已完成面板毫无意义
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
 * 手动关闭工作流面板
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
  // 跳转后关闭帧导航菜单
  frameMenuVisible.value = false;
}

/**
 * 帧导航菜单相关交互
 * - toggleFrameMenu: 切换菜单显隐（触发器使用 @click.stop 阻止冒泡，避免被根 div 关闭逻辑误关）
 * - goToFrame: 跳转到指定帧索引（菜单项点击）
 * - closeFrameMenu: 点击菜单外部区域时关闭菜单（由根 div @click 触发）
 */
function toggleFrameMenu() {
  if (loading.value) return;
  frameMenuVisible.value = !frameMenuVisible.value;
}

/** 跳转到指定帧索引（帧导航菜单项点击） */
function goToFrame(index: number) {
  if (loading.value) return;
  if (index < 0 || index >= frames.value.length) return;
  currentIndex.value = index;
  frameMenuVisible.value = false;
}

/** 关闭帧导航菜单（点击菜单外部时由根 div @click 触发） */
function closeFrameMenu() {
  if (frameMenuVisible.value) frameMenuVisible.value = false;
}

/**
 * 检测任务描述是否溢出（实际行数 > 2）
 *
 * 实现思路：
 * 1. 临时移除 `.wb-desc-collapsed` 类，测量文本完整高度（scrollHeight）
 * 2. 重新加上 `.wb-desc-collapsed` 类，测量截断后高度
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
  el.classList.remove('wb-desc-collapsed');
  const fullHeight = el.scrollHeight;
  // 恢复截断以测量折叠高度
  el.classList.add('wb-desc-collapsed');
  const clampedHeight = el.scrollHeight;
  // +1px 容差避免亚像素导致误判
  descOverflow.value = fullHeight > clampedHeight + 1;
}

/** 切换任务描述展开/收起状态 */
function toggleDesc() {
  descExpanded.value = !descExpanded.value;
}

/** 指令输入框快捷键 */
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
    // 切换任务时关闭帧导航菜单，避免菜单残留
    frameMenuVisible.value = false;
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
  // 订阅 Agent 工作进度事件（实时工作流面板）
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
  // 清理面板定时器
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
  <div
    class="tw-workbench"
    :class="{ 'panel-visible': progressPanelShown }"
    @click="closeFrameMenu"
  >
    <!-- 任务标题栏 -->
    <header class="wb-header">
      <div class="wb-title-area">
        <h2 class="wb-title">{{ task.title }}</h2>
        <span class="wb-status">{{ task.status }}</span>
        <!-- 加载提示：内嵌在标题栏，不遮挡内容 -->
        <span v-if="loading" class="wb-loading-inline">
          <span class="wb-loading-dot"></span>
          <span class="wb-loading-text">{{ loadingHint }}</span>
        </span>
        <!-- 导出区：结果提示 + 导出按钮（无帧或生成中禁用） -->
        <div class="wb-export-group">
          <span
            v-if="exportMsg"
            class="wb-export-msg"
            :class="{ 'is-error': exportMsgIsError }"
            :title="exportMsg"
          >{{ exportMsg }}</span>
          <button
            class="wb-export-btn"
            type="button"
            :disabled="loading || exporting || frames.length === 0"
            :title="frames.length === 0 ? '暂无帧内容可导出' : '导出为 PDF 文件，便于分享'"
            @click.stop="handleExportPdf"
          >
            {{ exporting ? '导出中…' : '导出 PDF' }}
          </button>
        </div>
      </div>
      <!-- 任务描述：默认 2 行截断，溢出时显示「展开/收起」按钮，避免抢占帧渲染区空间 -->
      <div v-if="task.description" class="wb-desc-wrap">
        <p
          ref="descRef"
          class="wb-desc"
          :class="{ 'wb-desc-collapsed': !descExpanded }"
        >{{ task.description }}</p>
        <button
          v-if="descOverflow"
          class="wb-desc-toggle"
          type="button"
          :aria-expanded="descExpanded"
          @click="toggleDesc"
        >
          <span>{{ descExpanded ? '收起' : '展开' }}</span>
          <span class="wb-desc-toggle-icon">{{ descExpanded ? '▴' : '▾' }}</span>
        </button>
      </div>
    </header>

    <!-- State 面板（可折叠） -->
    <section v-if="state" class="wb-state-panel" :class="{ collapsed: !statePanelExpanded }">
      <button class="wb-panel-toggle" @click="statePanelExpanded = !statePanelExpanded">
        <span class="wb-toggle-icon">{{ statePanelExpanded ? '▾' : '▸' }}</span>
        <span>任务状态</span>
        <span v-if="state.currentPhase" class="wb-current-phase">当前：{{ state.currentPhase }}</span>
      </button>
      <div v-if="statePanelExpanded" class="wb-state-body">
        <!-- 已完成项 -->
        <div v-if="state.completedItems.length > 0" class="wb-state-group">
          <span class="wb-state-label completed">✓ 已完成</span>
          <div class="wb-state-items">
            <span v-for="item in state.completedItems" :key="item" class="wb-state-tag completed">
              {{ item }}
            </span>
          </div>
        </div>
        <!-- 当前阶段 -->
        <div v-if="state.currentPhase" class="wb-state-group">
          <span class="wb-state-label current">▶ 当前阶段</span>
          <span class="wb-state-tag current">{{ state.currentPhase }}</span>
        </div>
        <!-- 待完成项 -->
        <div v-if="state.pendingItems.length > 0" class="wb-state-group">
          <span class="wb-state-label pending">○ 待完成</span>
          <div class="wb-state-items">
            <span v-for="item in state.pendingItems" :key="item" class="wb-state-tag pending">
              {{ item }}
            </span>
          </div>
        </div>
        <!-- 上下文摘要 -->
        <div v-if="state.contextSummary" class="wb-state-summary">
          <span class="wb-summary-label">摘要：</span>
          <span class="wb-summary-text">{{ state.contextSummary }}</span>
        </div>
      </div>
    </section>

    <!-- 帧渲染区 -->
    <div class="wb-frame-area">
      <!-- 错误提示 -->
      <div v-if="errorMsg" class="wb-error">
        <span>⚠ {{ errorMsg }}</span>
        <button @click="errorMsg = null">×</button>
      </div>

      <!-- 空态：无帧且非加载中（Agent 未运行或已失败） -->
      <div v-if="!loading && frames.length === 0" class="wb-empty">
        <p>尚未生成任何帧</p>
        <p class="wb-empty-hint">在下方输入指令开始任务</p>
      </div>

      <!-- 生成中：0 帧且 loading（新建任务后 Agent 正在生成第一帧） -->
      <div v-if="loading && frames.length === 0" class="wb-generating">
        <div class="wb-gen-spinner"></div>
        <p class="wb-gen-text">{{ loadingHint }}</p>
        <p class="wb-gen-subtext">右侧工作流面板实时展示 Agent 行动，可随时查看进展</p>
      </div>

      <!-- 帧渲染 -->
      <div v-if="currentFrame" class="wb-frame-wrapper">
        <FrameRenderer
          :frame="currentFrame"
          :is-current="isLatestFrame"
          :loading="loading"
          :task-completed="props.task.status === 'completed'"
          @action-click="handleActionClick"
          @rebuild="handleRebuild"
          @complete="handleComplete"
        />
      </div>
    </div>

    <!-- 帧翻页栏（含帧导航菜单：点击中间区域展开帧列表浮层，可快速跳转到任意帧） -->
    <footer v-if="frames.length > 0" class="wb-pager">
      <button class="wb-pager-btn" :disabled="!canPrev" @click="goPrev">← 上一帧</button>
      <div class="wb-pager-info">
        <!-- 帧导航菜单触发器：@click.stop 阻止冒泡到根 div，避免触发 closeFrameMenu 立即关闭 -->
        <button
          class="wb-frame-trigger"
          :disabled="loading"
          @click.stop="toggleFrameMenu"
        >
          <span>第 {{ currentIndex + 1 }} / {{ frameCount }} 帧</span>
          <span class="wb-frame-trigger-arrow" :class="{ open: frameMenuVisible }">▾</span>
        </button>
        <button v-if="!isLatestFrame" class="wb-pager-latest" @click="goLatest">跳到最新</button>
        <!-- 帧导航浮层菜单：向上展开，展示所有帧供快速跳转（@click.stop 避免点击菜单内部时关闭） -->
        <Transition name="wb-frame-menu-fade">
          <div v-if="frameMenuVisible" class="wb-frame-menu" @click.stop>
            <div class="wb-frame-menu-header">帧导航（共 {{ frameCount }} 帧）</div>
            <div class="wb-frame-menu-list">
              <button
                v-for="(frame, idx) in frames"
                :key="frame.id"
                class="wb-frame-menu-item"
                :class="{ active: idx === currentIndex }"
                :disabled="loading"
                @click="goToFrame(idx)"
              >
                <span class="wb-frame-menu-index">{{ idx + 1 }}</span>
                <span v-if="frame.icon" class="wb-frame-menu-icon">{{ frame.icon }}</span>
                <span class="wb-frame-menu-title">{{ frame.title || '未命名帧' }}</span>
                <span v-if="frame.isRebuilt" class="wb-frame-menu-rebuilt" title="重构帧">🔄</span>
                <span v-if="idx === currentIndex" class="wb-frame-menu-current">当前</span>
              </button>
            </div>
          </div>
        </Transition>
      </div>
      <button class="wb-pager-btn" :disabled="!canNext" @click="goNext">下一帧 →</button>
    </footer>

    <!-- 指令输入框 -->
    <div class="wb-command-bar" :class="{ 'wb-command-disabled': props.task.status === 'completed' }">
      <textarea
        v-model="commandText"
        class="wb-command-input"
        :placeholder="props.task.status === 'completed' ? '任务已完成' : '输入指令，Agent 将生成下一帧（Enter 发送，Shift+Enter 换行）'"
        rows="1"
        :disabled="loading || props.task.status === 'completed'"
        @keydown="handleCommandKeydown"
      />
      <button
        class="wb-send-btn"
        :disabled="!commandText.trim() || loading || props.task.status === 'completed'"
        @click="handleSendCommand"
      >
        发送
      </button>
    </div>

    <!-- Agent 实时工作流面板（从右侧滑出） -->
    <Teleport to="body">
      <Transition name="wb-progress-slide">
        <div v-if="progressPanelShown" class="wb-progress-panel">
          <!-- 面板头部 -->
          <header class="wb-progress-header">
            <div class="wb-progress-title">
              <span class="wb-progress-icon" :class="{ working: !agentFinished }">⚙</span>
              <span>Agent 工作流</span>
            </div>
            <div class="wb-progress-meta">
              <!-- 推理中状态：LLM 推理期此前是反馈真空期，单独标示让用户明确"在思考" -->
              <span v-if="llmBusy && !agentFinished" class="wb-progress-llm">
                推理中 · {{ formatDuration(llmElapsed) }}
              </span>
              <span v-if="!agentFinished" class="wb-progress-round">
                第 {{ currentRound }}/{{ maxRounds }} 轮
              </span>
              <span v-else class="wb-progress-done">已完成</span>
              <!-- 任务总耗时：比轮次更直观地回答"是不是卡住了" -->
              <span v-if="taskElapsedMs > 0" class="wb-progress-elapsed">
                ⏱ {{ formatDuration(taskElapsedMs) }}
              </span>
              <button class="wb-progress-close" @click="closeProgressPanel">×</button>
            </div>
          </header>

          <!-- 进度时间线 -->
          <div class="wb-progress-body">
            <div
              v-for="(entry, idx) in progressEntries"
              :key="idx + '-' + entry.type"
              class="wb-progress-entry"
              :class="`entry-${entry.type}`"
            >
              <!-- 轮次开始 -->
              <template v-if="entry.type === 'round_start'">
                <div class="wb-entry-round">
                  <span class="wb-entry-bullet">⟳</span>
                  <span>第 {{ entry.round }} 轮开始</span>
                </div>
              </template>

              <!-- 工具调用（tool_progress 心跳就地刷新 elapsed，条目数不膨胀） -->
              <template v-else-if="entry.type === 'tool_call'">
                <div class="wb-entry-tool">
                  <span class="wb-entry-bullet calling">▸</span>
                  <span class="wb-entry-tool-name">{{ formatToolName(entry.toolName || '') }}</span>
                  <span v-if="entry.toolArgs" class="wb-entry-tool-args">{{ entry.toolArgs }}</span>
                  <span v-if="entry.elapsed != null" class="wb-entry-tool-elapsed">{{ formatDuration(entry.elapsed) }}</span>
                </div>
              </template>

              <!-- 工具结果 -->
              <template v-else-if="entry.type === 'tool_result'">
                <div class="wb-entry-result" :class="{ success: entry.success, error: !entry.success }">
                  <span class="wb-entry-bullet">{{ entry.success ? '✓' : '✗' }}</span>
                  <span class="wb-entry-result-text">{{ entry.result }}</span>
                </div>
              </template>

              <!-- 帧生成 -->
              <template v-else-if="entry.type === 'frame_generated'">
                <div class="wb-entry-frame">
                  <span class="wb-entry-bullet frame">🎬</span>
                  <span>帧「{{ entry.frameTitle }}」已生成</span>
                </div>
              </template>

              <!-- 完成 -->
              <template v-else-if="entry.type === 'finished'">
                <div class="wb-entry-finished" :class="{ success: entry.success, error: !entry.success }">
                  <span class="wb-entry-bullet">{{ entry.success ? '✅' : '❌' }}</span>
                  <span>{{ entry.message }}</span>
                </div>
              </template>
            </div>
          </div>
        </div>
      </Transition>
    </Teleport>

    <!-- 任务完成确认弹窗（Teleport 到 body，遵循项目硬约束：使用自定义模态窗） -->
    <Teleport to="body">
      <div v-if="completeConfirmVisible" class="wb-confirm-overlay" @click.self="cancelComplete">
        <div class="wb-confirm-dialog" ref="completeConfirmModalRef" v-bind="completeConfirmModalAttrs">
          <p class="wb-confirm-message">确定将此任务标记为已完成吗？完成后将无法继续生成新帧。</p>
          <div class="wb-confirm-actions">
            <button class="wb-confirm-btn cancel" @click="cancelComplete">取消</button>
            <button class="wb-confirm-btn confirm" @click="confirmComplete">确认完成</button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.tw-workbench {
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: hidden;
  /* 面板可见时，内容区右移避让，避免重叠 */
  transition: padding-right 0.3s ease;
}

.tw-workbench.panel-visible {
  padding-right: 380px;
}

/* 任务标题栏 */
.wb-header {
  padding: 16px 20px;
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}

.wb-title-area {
  display: flex;
  align-items: center;
  gap: 10px;
}

/* 导出区：靠右对齐，不与标题区左侧内容争抢空间 */
.wb-export-group {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex-shrink: 0;
}

/* 导出结果提示：单行截断，完整路径通过 title 悬浮查看 */
.wb-export-msg {
  max-width: 320px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--fs-sm);
  color: var(--ok);
}

.wb-export-msg.is-error {
  color: var(--error);
}

/* 导出 PDF 按钮 */
.wb-export-btn {
  padding: 5px 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--panel);
  color: var(--text);
  font-size: var(--fs-sm);
  cursor: pointer;
  flex-shrink: 0;
  transition: border-color 0.2s, color 0.2s;
}

.wb-export-btn:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}

.wb-export-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.wb-title {
  font-size: var(--fs-xl);
  font-weight: 600;
  color: var(--text);
  margin: 0;
  line-height: 1.3;
}

.wb-status {
  font-size: var(--fs-sm);
  padding: 2px 8px;
  border-radius: var(--radius-lg);
  background: rgba(34, 197, 94, 0.15);
  color: var(--ok);
  text-transform: uppercase;
  letter-spacing: 0.5px;
}

/* 任务描述容器：包裹描述文本与「展开/收起」按钮 */
.wb-desc-wrap {
  margin: 6px 0 0;
}

.wb-desc {
  font-size: var(--fs-base);
  color: var(--text-2);
  margin: 0;
  line-height: 1.5;
  /* 保留用户在 TaskCreator 中输入的换行符 */
  white-space: pre-wrap;
  word-break: break-word;
}

/* 折叠态：使用 -webkit-line-clamp 限制为 2 行，超出部分以省略号收尾 */
.wb-desc-collapsed {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
}

/* 「展开/收起」按钮：低调蓝色文字按钮，避免抢眼 */
.wb-desc-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-top: 4px;
  padding: 2px 8px;
  border: none;
  background: transparent;
  color: var(--accent);
  font-size: var(--fs-sm);
  line-height: 1.4;
  cursor: pointer;
  transition: opacity 0.15s;
}

.wb-desc-toggle:hover {
  opacity: 0.75;
}

.wb-desc-toggle-icon {
  font-size: var(--fs-xs);
  line-height: 1;
}

/* State 面板 */
.wb-state-panel {
  border-bottom: 1px solid var(--border);
  background: var(--bg-secondary, rgba(0, 0, 0, 0.02));
  flex-shrink: 0;
}

.wb-panel-toggle {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 20px;
  border: none;
  background: transparent;
  color: var(--text);
  font-size: var(--fs-base);
  font-weight: 600;
  cursor: pointer;
  text-align: left;
}

.wb-panel-toggle:hover {
  background: rgba(0, 0, 0, 0.03);
}

.wb-toggle-icon {
  font-size: var(--fs-xs);
  color: var(--text-2);
}

.wb-current-phase {
  margin-left: auto;
  font-size: var(--fs-sm);
  color: var(--accent);
  font-weight: 500;
}

.wb-state-body {
  padding: 0 20px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.wb-state-group {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  font-size: var(--fs-sm);
}

.wb-state-label {
  font-weight: 600;
  white-space: nowrap;
  padding-top: 2px;
}

.wb-state-label.completed {
  color: var(--ok);
}

.wb-state-label.current {
  color: var(--accent);
}

.wb-state-label.pending {
  color: var(--text-2);
}

.wb-state-items {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.wb-state-tag {
  padding: 2px 8px;
  border-radius: var(--radius-lg);
  font-size: var(--fs-sm);
}

.wb-state-tag.completed {
  background: rgba(34, 197, 94, 0.1);
  color: var(--ok);
}

.wb-state-tag.current {
  background: rgba(59, 130, 246, 0.12);
  color: var(--accent);
  font-weight: 600;
}

.wb-state-tag.pending {
  background: rgba(107, 114, 128, 0.1);
  color: var(--text-2);
}

.wb-state-summary {
  font-size: var(--fs-sm);
  color: var(--text-2);
  padding: 6px 10px;
  background: rgba(0, 0, 0, 0.03);
  border-radius: var(--radius-md);
  line-height: 1.5;
}

.wb-summary-label {
  font-weight: 600;
}

/* 帧渲染区 */
.wb-frame-area {
  flex: 1;
  overflow-y: auto;
  padding: 20px;
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

/* 标题栏内嵌加载提示 */
.wb-loading-inline {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
  padding: 4px 10px;
  border-radius: var(--radius-lg);
  background: rgba(59, 130, 246, 0.1);
  color: var(--accent);
  font-size: var(--fs-sm);
  font-weight: 500;
}

.wb-loading-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--accent);
  animation: wb-pulse 1.2s ease-in-out infinite;
}

@keyframes wb-pulse {
  0%, 100% { opacity: 0.3; transform: scale(0.8); }
  50% { opacity: 1; transform: scale(1.2); }
}

.wb-loading-inline .wb-loading-text {
  white-space: nowrap;
}

/* 错误提示 */
.wb-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  background: rgba(239, 68, 68, 0.1);
  border: 1px solid rgba(239, 68, 68, 0.3);
  border-radius: var(--radius-md);
  color: var(--danger);
  font-size: var(--fs-base);
}

.wb-error button {
  border: none;
  background: transparent;
  color: var(--danger);
  font-size: var(--fs-lg);
  cursor: pointer;
  padding: 0 4px;
}

/* 空态 */
.wb-empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  color: var(--text-2);
  font-size: var(--fs-md);
  gap: 4px;
}

.wb-empty-hint {
  font-size: var(--fs-sm);
  opacity: 0.7;
}

/* 生成中（新建任务后 Agent 正在生成第一帧） */
.wb-generating {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
}

.wb-gen-spinner {
  width: 40px;
  height: 40px;
  border: 3px solid rgba(59, 130, 246, 0.2);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: wb-gen-spin 0.8s linear infinite;
}

@keyframes wb-gen-spin {
  to { transform: rotate(360deg); }
}

.wb-gen-text {
  font-size: var(--fs-md);
  font-weight: 600;
  color: var(--text);
  margin: 0;
}

.wb-gen-subtext {
  font-size: var(--fs-sm);
  color: var(--text-2);
  margin: 0;
}

/* 帧容器 */
.wb-frame-wrapper {
  max-width: 960px;
  margin: 0 auto;
  width: 100%;
}

/* 翻页栏 */
.wb-pager {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 20px;
  border-top: 1px solid var(--border);
  font-size: var(--fs-sm);
  color: var(--text-2);
  flex-shrink: 0;
}

.wb-pager-btn {
  padding: 4px 10px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: transparent;
  color: var(--text);
  font-size: var(--fs-sm);
  cursor: pointer;
  transition: all 0.15s;
}

.wb-pager-btn:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}

.wb-pager-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.wb-pager-info {
  /* 作为帧导航浮层的定位上下文 */
  position: relative;
  display: flex;
  align-items: center;
  gap: 8px;
}

.wb-pager-latest {
  padding: 2px 8px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--accent);
  background: transparent;
  color: var(--accent);
  font-size: var(--fs-sm);
  cursor: pointer;
}

/* ===== 帧导航菜单（点击翻页栏中间区域，快速跳转到任意帧） ===== */

/* 触发器按钮：包裹"第 X / Y 帧"文本与展开箭头 */
.wb-frame-trigger {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 10px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: transparent;
  color: var(--text);
  font-size: var(--fs-sm);
  cursor: pointer;
  transition: all 0.15s;
}

.wb-frame-trigger:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}

.wb-frame-trigger:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* 展开箭头：菜单打开时旋转 180° */
.wb-frame-trigger-arrow {
  font-size: var(--fs-xs);
  transition: transform 0.2s ease;
}

.wb-frame-trigger-arrow.open {
  transform: rotate(180deg);
}

/* 帧导航浮层：相对 .wb-pager-info 定位，向上展开（避免被翻页栏裁切） */
.wb-frame-menu {
  position: absolute;
  bottom: calc(100% + 6px);
  left: 50%;
  transform: translateX(-50%);
  min-width: 280px;
  max-width: 420px;
  max-height: 360px;
  display: flex;
  flex-direction: column;
  /* 使用 --modal-bg 保证两主题下均不透明，避免底层帧文字透出 */
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.15);
  z-index: var(--z-popover);
  overflow: hidden;
}

.wb-frame-menu-header {
  padding: 8px 12px;
  font-size: var(--fs-sm);
  font-weight: 600;
  color: var(--text-2);
  border-bottom: 1px solid var(--border);
  background: var(--bg-secondary, rgba(0, 0, 0, 0.02));
  flex-shrink: 0;
}

.wb-frame-menu-list {
  overflow-y: auto;
  padding: 4px 0;
}

/* 帧菜单项：序号 + 图标 + 标题 + 重构标记 + 当前标记 */
.wb-frame-menu-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 8px 12px;
  border: none;
  background: transparent;
  color: var(--text);
  font-size: var(--fs-sm);
  text-align: left;
  cursor: pointer;
  transition: background 0.12s;
}

.wb-frame-menu-item:hover:not(:disabled):not(.active) {
  background: rgba(0, 0, 0, 0.04);
}

.wb-frame-menu-item.active {
  background: rgba(59, 130, 246, 0.1);
  color: var(--accent);
  font-weight: 600;
}

.wb-frame-menu-item:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* 帧序号圆形徽标 */
.wb-frame-menu-index {
  flex-shrink: 0;
  width: 20px;
  height: 20px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.06);
  color: var(--text-2);
  font-size: var(--fs-sm);
  font-weight: 600;
}

.wb-frame-menu-item.active .wb-frame-menu-index {
  background: var(--accent);
  color: #fff;
}

.wb-frame-menu-icon {
  flex-shrink: 0;
  font-size: var(--fs-md);
}

.wb-frame-menu-title {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wb-frame-menu-rebuilt {
  flex-shrink: 0;
  font-size: var(--fs-sm);
}

.wb-frame-menu-current {
  flex-shrink: 0;
  padding: 1px 6px;
  border-radius: var(--radius-md);
  background: var(--accent);
  color: #fff;
  font-size: var(--fs-xs);
  font-weight: 600;
}

/* 浮层淡入淡出动画（保留 translateX(-50%) 居中定位，叠加 translateY 位移） */
.wb-frame-menu-fade-enter-active,
.wb-frame-menu-fade-leave-active {
  transition: opacity 0.18s ease, transform 0.18s ease;
}

.wb-frame-menu-fade-enter-from,
.wb-frame-menu-fade-leave-to {
  opacity: 0;
  transform: translateX(-50%) translateY(6px);
}

/* 指令输入栏 */
.wb-command-bar {
  display: flex;
  gap: 8px;
  padding: 12px 20px;
  border-top: 1px solid var(--border);
  background: var(--panel);
  flex-shrink: 0;
}

.wb-command-input {
  flex: 1;
  padding: 10px 12px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background: var(--bg-secondary, rgba(0, 0, 0, 0.02));
  color: var(--text);
  font-size: var(--fs-base);
  font-family: inherit;
  resize: none;
  transition: border-color 0.15s;
  max-height: 120px;
}

.wb-command-input:focus {
  outline: none;
  border-color: var(--accent);
  box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.1);
}

.wb-send-btn {
  padding: 10px 20px;
  border-radius: var(--radius-md);
  border: none;
  background: var(--accent);
  color: #fff;
  font-size: var(--fs-base);
  cursor: pointer;
  transition: filter 0.15s;
}

.wb-send-btn:hover:not(:disabled) {
  filter: brightness(1.1);
}

.wb-send-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* 任务完成后的指令栏样式 */
.wb-command-disabled {
  opacity: 0.6;
}

/* ── Agent 实时工作流面板（从右侧滑出） ── */

.wb-progress-panel {
  position: fixed;
  top: 60px;
  right: 20px;
  width: 360px;
  max-height: 70vh;
  /* 确保完全不透明，避免与帧内容重叠时透出底层内容 */
  background: var(--panel);
  /* 双重保障：即使 --card-bg 未定义或半透明，也用 solid 覆盖 */
  background-color: #ffffff;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.15);
  z-index: var(--z-popover);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

/* 面板头部 */
.wb-progress-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-secondary, rgba(0, 0, 0, 0.02));
  flex-shrink: 0;
}

.wb-progress-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--fs-md);
  font-weight: 600;
  color: var(--text);
}

.wb-progress-icon {
  font-size: var(--fs-lg);
  display: inline-block;
}

.wb-progress-icon.working {
  animation: wb-spin 1.5s linear infinite;
}

@keyframes wb-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

.wb-progress-meta {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: var(--fs-sm);
}

.wb-progress-round {
  color: var(--accent);
  font-weight: 500;
  padding: 2px 8px;
  background: rgba(59, 130, 246, 0.1);
  border-radius: var(--radius-lg);
}

/* LLM 推理中徽标：紫色系与轮次/耗时区分，闪烁动画传达"正在思考" */
.wb-progress-llm {
  color: #a855f7;
  font-weight: 500;
  font-size: var(--fs-sm);
  padding: 2px 8px;
  background: rgba(168, 85, 247, 0.12);
  border-radius: var(--radius-lg);
  animation: wb-llm-pulse 2s ease-in-out infinite;
}

@keyframes wb-llm-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.55; }
}

/* 任务总耗时：弱化色，只做参考信息 */
.wb-progress-elapsed {
  color: var(--text-2);
  font-size: var(--fs-sm);
  font-variant-numeric: tabular-nums;
}

.wb-progress-done {
  color: var(--ok);
  font-weight: 500;
}

.wb-progress-close {
  border: none;
  background: transparent;
  color: var(--text-2);
  font-size: var(--fs-xl);
  cursor: pointer;
  padding: 0 4px;
  line-height: 1;
}

.wb-progress-close:hover {
  color: var(--text);
}

/* 进度时间线 */
.wb-progress-body {
  flex: 1;
  overflow-y: auto;
  padding: 8px 0;
}

.wb-progress-entry {
  padding: 4px 16px;
  font-size: var(--fs-sm);
  line-height: 1.5;
  color: var(--text);
  animation: wb-fade-in 0.2s ease;
}

@keyframes wb-fade-in {
  from { opacity: 0; transform: translateX(8px); }
  to { opacity: 1; transform: translateX(0); }
}

.wb-entry-bullet {
  display: inline-block;
  width: 16px;
  text-align: center;
  margin-right: 4px;
  font-size: var(--fs-sm);
}

/* 轮次开始 */
.wb-entry-round {
  color: var(--text-2);
  font-size: var(--fs-sm);
  padding: 6px 0 2px;
  border-top: 1px dashed var(--border);
  margin-top: 4px;
}

.wb-entry-round:first-child {
  border-top: none;
  margin-top: 0;
}

/* 工具调用 */
.wb-entry-tool {
  display: flex;
  align-items: flex-start;
  gap: 4px;
  padding: 3px 0;
}

.wb-entry-bullet.calling {
  color: var(--accent);
  animation: wb-pulse 1s ease-in-out infinite;
}

.wb-entry-tool-name {
  font-weight: 600;
  color: var(--accent);
  white-space: nowrap;
  flex-shrink: 0;
}

.wb-entry-tool-args {
  color: var(--text-2);
  font-size: var(--fs-sm);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 200px;
}

/* 工具调用已执行时长（tool_progress 心跳就地刷新） */
.wb-entry-tool-elapsed {
  color: var(--text-2);
  font-size: var(--fs-xs);
  font-variant-numeric: tabular-nums;
  margin-left: auto;
  flex-shrink: 0;
}

/* 工具结果 */
.wb-entry-result {
  display: flex;
  align-items: flex-start;
  gap: 4px;
  padding: 2px 0 2px 20px;
  font-size: var(--fs-sm);
  color: var(--text-2);
}

.wb-entry-result.success .wb-entry-bullet {
  color: var(--ok);
}

.wb-entry-result.error .wb-entry-bullet {
  color: var(--danger);
}

.wb-entry-result-text {
  overflow: hidden;
  text-overflow: ellipsis;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  max-height: 36px;
}

/* 帧生成 */
.wb-entry-frame {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 0;
  font-weight: 600;
  color: var(--ok);
}

.wb-entry-bullet.frame {
  font-size: var(--fs-md);
}

/* 完成 */
.wb-entry-finished {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 8px 0;
  font-weight: 600;
  border-top: 1px solid var(--border);
  margin-top: 4px;
}

.wb-entry-finished.success {
  color: var(--ok);
}

.wb-entry-finished.error {
  color: var(--danger);
}

/* 滑出动画 */
.wb-progress-slide-enter-active,
.wb-progress-slide-leave-active {
  transition: transform 0.3s ease, opacity 0.3s ease;
}

.wb-progress-slide-enter-from,
.wb-progress-slide-leave-to {
  transform: translateX(400px);
  opacity: 0;
}

/* ===== 任务完成确认弹窗（Teleport 到 body） ===== */
.wb-confirm-overlay {
  position: fixed;
  inset: 0;
  /* 提高不透明度至 0.55，避免底层帧文字透出 */
  background: rgba(0, 0, 0, 0.55);
  /* 模糊底层内容，进一步遮蔽文字（Electron Chromium 支持） */
  backdrop-filter: blur(3px);
  -webkit-backdrop-filter: blur(3px);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: var(--z-modal);
}

.wb-confirm-dialog {
  /* 使用 --modal-bg（两主题下均不透明：暗色 #17191c / 亮色 #ffffff），
     避免 --card-bg（半透明 rgba 0.02/0.03）导致底层帧文字透出 */
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  padding: 24px;
  min-width: 320px;
  max-width: 420px;
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.2);
}

.wb-confirm-message {
  font-size: var(--fs-md);
  line-height: 1.6;
  color: var(--text);
  margin: 0 0 20px;
}

.wb-confirm-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
}

.wb-confirm-btn {
  padding: 8px 18px;
  border-radius: var(--radius-md);
  font-size: var(--fs-base);
  cursor: pointer;
  transition: all 0.15s;
}

.wb-confirm-btn.cancel {
  border: 1px solid var(--border);
  background: transparent;
  color: var(--text);
}

.wb-confirm-btn.cancel:hover {
  background: rgba(0, 0, 0, 0.04);
}

.wb-confirm-btn.confirm {
  border: none;
  background: var(--ok);
  color: #fff;
}

.wb-confirm-btn.confirm:hover {
  filter: brightness(1.1);
}
</style>
