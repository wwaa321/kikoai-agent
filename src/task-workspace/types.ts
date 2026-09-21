/**
 * Task Workspace 类型定义
 *
 * 三层模型：Task（任务）+ State（任务状态）+ Frame（帧/任务快照）
 * 前后端共享的类型定义，后端 electron/task-workspace/types.ts 可引用此文件
 */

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
  /** Widget 类型 */
  type: WidgetType;
  /** Widget 标题（可选，显示在 Widget 上方） */
  title?: string;
  /** Widget 数据（Agent 提供的快照，Widget 直接消费） */
  data: Record<string, any>;
  /** 网格布局：占据的列数（1-12，默认 12 即整行） */
  colSpan?: number;
}

/** 交互按钮 */
export interface CardAction {
  /** 动作 ID */
  id: string;
  /** 按钮文本 */
  label: string;
  /** 按钮样式 */
  variant?: ActionVariant;
  /** 图标（emoji） */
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
  /** 所属任务 ID（一对一关系） */
  taskId: string;
  /** 已完成事项（如"天气查询"、"景点整理"） */
  completedItems: string[];
  /** 当前阶段（如"酒店筛选"），任务完成时为 null */
  currentPhase: string | null;
  /** 待完成事项（如"交通规划"、"行程安排"） */
  pendingItems: string[];
  /** 上下文摘要（Agent 生成的任务进展概述，供下一轮规划使用） */
  contextSummary: string;
  /** 按帧累积的历史摘要列表（最新在后），超过阈值自动压缩最早一批 */
  frameSummaries: FrameSummary[];
  /** 最后更新时间 */
  updatedAt: string;
}

/** 帧（Agent 单次输出的完整界面快照） */
export interface Frame {
  /** 帧唯一 ID */
  id: string;
  /** 所属任务 ID */
  taskId: string;
  /** 帧序号（从 1 开始） */
  index: number;
  /** 帧标题 */
  title: string;
  /** 帧副标题 */
  subtitle: string | null;
  /** 帧图标（emoji） */
  icon: string | null;
  /** Widget 布局数组 */
  widgets: WidgetPlacement[];
  /** 可交互按钮列表 */
  actions: CardAction[];
  /** 触发该帧的用户输入（首帧为任务描述） */
  triggerMessage: string;
  /** 触发类型 */
  triggerType: TriggerType;
  /** Agent 的文字补充说明 */
  agentNote: string | null;
  /** 是否为重新生成的帧（默认 false） */
  isRebuilt: boolean;
  /** 生成时间 */
  createdAt: string;
}

/** 任务 */
export interface Task {
  /** 任务唯一 ID */
  id: string;
  /** 任务标题 */
  title: string;
  /** 任务描述（用户输入的自然语言需求） */
  description: string;
  /** 任务状态 */
  status: TaskStatus;
  /** 当前浏览的帧 ID */
  currentFrameId: string | null;
  /** 帧总数 */
  frameCount: number;
  /** 创建时间 */
  createdAt: string;
  /** 最后更新时间 */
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
