/**
 * Task Workspace 后端类型定义
 *
 * 数据库行类型 + Agent Runner 配置类型 + 共享领域类型
 *
 * 设计说明：
 * - 此文件重新定义前后端共享的领域类型（WidgetType/Task/Frame/TaskState 等），
 *   不 import 前端 src/task-workspace/types.ts，因为后端 tsconfig 的 rootDir 限制为 electron/，
 *   跨目录 import 会导致 TS6059 错误
 * - 类型定义与前端 src/task-workspace/types.ts 保持同步，修改时请同步更新
 * - 数据库行类型（DB*Row）和转换函数（rowTo*）是后端独有
 */

// ========== 共享领域类型（与 src/task-workspace/types.ts 保持同步） ==========

/** Widget 类型枚举（Task Workspace 专用，与 AAA Runtime 物理隔离） */
export type WidgetType =
  | 'DataTable'
  | 'MetricCard'
  | 'MarkdownText'
  | 'ComparisonGrid'
  | 'InfoCard'
  | 'TimelineView'
  | 'Diagram'
  | 'DataChart'
  | 'PaperList'
  | 'EvidenceBoard'
  | 'ClaimVerifyCard'
  | 'Mermaid';

/** 任务状态枚举 */
export type TaskStatus = 'active' | 'completed' | 'archived';

/** 帧触发类型 */
export type TriggerType = 'task_init' | 'button' | 'text_input' | 'rebuild';

/** 按钮样式 */
export type ActionVariant = 'default' | 'primary' | 'danger';

/** Widget 布局配置 */
export interface WidgetPlacement {
  type: WidgetType;
  title?: string;
  data: Record<string, any>;
  colSpan?: number;
}

/** 交互按钮 */
export interface CardAction {
  id: string;
  label: string;
  variant?: ActionVariant;
  icon?: string;
}

/**
 * 帧摘要（按帧累积的历史记录）
 *
 * 用于构建"历史帧一览"，让后续帧的 Agent 能感知所有历史帧的核心内容，
 * 避免重复生成已介绍过的实体/内容。超过阈值后最早一批会被压缩合并。
 */
export interface FrameSummary {
  /** 帧序号 */
  index: number;
  /** 帧标题 */
  title: string;
  /** 该帧的核心内容摘要（含实体名，来自该帧生成后的 contextSummary） */
  summary: string;
}

/** 任务状态（Agent 的"记忆"） */
export interface TaskState {
  taskId: string;
  completedItems: string[];
  currentPhase: string | null;
  pendingItems: string[];
  contextSummary: string;
  /** 按帧累积的历史摘要列表（最新在后），超过阈值自动压缩最早一批 */
  frameSummaries: FrameSummary[];
  updatedAt: string;
}

/** 帧（Agent 单次输出的完整界面快照） */
export interface Frame {
  id: string;
  taskId: string;
  index: number;
  title: string;
  subtitle: string | null;
  icon: string | null;
  widgets: WidgetPlacement[];
  actions: CardAction[];
  triggerMessage: string;
  triggerType: TriggerType;
  agentNote: string | null;
  isRebuilt: boolean;
  createdAt: string;
}

/** 任务 */
export interface Task {
  id: string;
  title: string;
  description: string;
  status: TaskStatus;
  currentFrameId: string | null;
  frameCount: number;
  createdAt: string;
  updatedAt: string;
}

/** 任务列表项（精简版，用于任务列表展示） */
export interface TaskListItem {
  id: string;
  title: string;
  description: string;
  status: TaskStatus;
  frameCount: number;
  icon: string | null;
  createdAt: string;
  updatedAt: string;
}

// ========== 后端独有类型 ==========

/** 数据库行：task_ws_tasks */
export interface DBTaskRow {
  id: string;
  title: string;
  description: string;
  status: string;
  current_frame_id: string | null;
  frame_count: number;
  created_at: string;
  updated_at: string;
}

/** 数据库行：task_ws_states */
export interface DBStateRow {
  task_id: string;
  completed_items: string;   // JSON: string[]
  current_phase: string | null;
  pending_items: string;     // JSON: string[]
  context_summary: string;
  frame_summaries: string;   // JSON: FrameSummary[]
  updated_at: string;
}

/** 数据库行：task_ws_frames */
export interface DBFrameRow {
  id: string;
  task_id: string;
  index: number;
  title: string;
  subtitle: string | null;
  icon: string | null;
  widgets: string;           // JSON: WidgetPlacement[]
  actions: string;           // JSON: CardAction[]
  trigger_message: string;
  trigger_type: string;
  agent_note: string | null;
  is_rebuilt: number;        // 0 or 1
  created_at: string;
}

/** Agent Runner 运行选项 */
export interface AgentRunOptions {
  taskId: string;
  triggerMessage: string;
  triggerType: TriggerType;
  currentFrameContext?: Frame;
  isRebuild?: boolean;
  /** 用户在对话窗口中选择的模型（优先于 provider.models[0]） */
  preferredModel?: string;
}

/** Agent Runner LLM 配置 */
export interface LLMConfig {
  providerId: string;
  model: string;
  apiKey: string;
  baseURL: string;
}

// ========== 行 → 对象 转换函数 ==========

/** 行 → Task 对象 */
export function rowToTask(row: DBTaskRow): Task {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    status: row.status as Task['status'],
    currentFrameId: row.current_frame_id,
    frameCount: row.frame_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** 行 → Frame 对象 */
export function rowToFrame(row: DBFrameRow): Frame {
  return {
    id: row.id,
    taskId: row.task_id,
    index: row.index,
    title: row.title,
    subtitle: row.subtitle,
    icon: row.icon,
    widgets: JSON.parse(row.widgets || '[]') as WidgetPlacement[],
    actions: JSON.parse(row.actions || '[]') as CardAction[],
    triggerMessage: row.trigger_message,
    triggerType: row.trigger_type as TriggerType,
    agentNote: row.agent_note,
    isRebuilt: row.is_rebuilt === 1,
    createdAt: row.created_at,
  };
}

/** 行 → TaskState 对象 */
export function rowToState(row: DBStateRow): TaskState {
  let frameSummaries: FrameSummary[] = [];
  try {
    // 解析失败时回退为空列表，不影响其他字段使用
    frameSummaries = JSON.parse(row.frame_summaries || '[]') as FrameSummary[];
  } catch {
    frameSummaries = [];
  }
  return {
    taskId: row.task_id,
    completedItems: JSON.parse(row.completed_items || '[]') as string[],
    currentPhase: row.current_phase,
    pendingItems: JSON.parse(row.pending_items || '[]') as string[],
    contextSummary: row.context_summary || '',
    frameSummaries,
    updatedAt: row.updated_at,
  };
}
