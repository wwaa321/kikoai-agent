/**
 * 心跳机制类型定义（Electron 主进程专用）
 *
 * 从 src/tools/heartbeat/types.ts 镜像的类型和常量，
 * 避免跨 rootDir 引用导致 electron 编译失败。
 * 前端使用 src/tools/heartbeat/types.ts，主进程使用本文件。
 */

// ========== 类型定义 ==========

/** 心跳规则 ID */
export type HeartbeatRuleId = string;

/** 心跳执行模式 */
export type HeartbeatExecMode = 'stationed' | 'away';

/** 心跳规则触发条件 */
export interface HeartbeatTrigger {
  interval: number;
  quietHours?: { start: string; end: string };
  maxDailyTriggers?: number;
}

/** 心跳规则行动定义 */
export interface HeartbeatAction {
  type: 'think' | 'notify' | 'execute' | 'reflect';
  instruction: string;
  priority: 'low' | 'normal' | 'high';
}

/** 心智单元配置 */
export interface MentalUnit {
  enabled: boolean;
  iterationInterval: number;
  portraitCapacity: number;
  notifyOnIteration: boolean;
}

/** 心智模型 */
export interface MentalModel {
  ruleId: HeartbeatRuleId;
  totalExecutions: number;
  lastIterationAt: string | null;
  version: number;
  selfPortrait: {
    strengths: string[];
    weaknesses: string[];
    userPreferences: string[];
    behaviorPatterns: string[];
  };
  behavioralGuidelines: {
    shouldDo: string[];
    shouldNotDo: string[];
    caveats: string[];
  };
  growthLog: {
    version: number;
    timestamp: string;
    summary: string;
  }[];
}

/** 心跳规则 */
export interface HeartbeatRule {
  id: HeartbeatRuleId;
  name: string;
  description: string;
  templateId?: string;
  trigger: HeartbeatTrigger;
  actions: HeartbeatAction[];
  execMode: HeartbeatExecMode;
  mentalUnit: MentalUnit;
  modelConfig?: {
    providerId?: string;
    model?: string;
    temperature?: number;
    maxTokens?: number;
  };
  enabled: boolean;
  isPremium: boolean;
  lastTriggeredAt?: string;
  /** 用户对规则执行效果的整体反馈（心智迭代时注入） */
  feedbackText?: string;
  createdAt: string;
  updatedAt: string;
}

/** 心跳阶段 */
export type HeartbeatPhase = 'sleeping' | 'thinking' | 'acting' | 'resting';

/** 心跳状态 */
export interface HeartbeatState {
  phase: HeartbeatPhase;
  activeRuleId: HeartbeatRuleId | null;
  lastHeartbeatAt: string | null;
  nextHeartbeatAt: string | null;
  todayTriggerCount: number;
  globallyEnabled: boolean;
  /** 全局执行模式：驻守 / 外出 */
  globalExecMode: HeartbeatExecMode;
}

/** 心跳日志 */
export interface HeartbeatLog {
  id: string;
  ruleId: HeartbeatRuleId;
  ruleName: string;
  thinking: string | null;
  status: 'success' | 'skipped' | 'failed' | 'idle';
  skipReason?: string;
  durationMs: number;
  model: string;
  tokenUsage?: { input: number; output: number };
  createdAt: string;
  archived: number;
  /** 用户对单次执行的轻量标记：1=有帮助, -1=无帮助, null=未标记 */
  feedbackScore?: number | null;
}

// ========== 运行时常量 ==========

/** 心智单元默认配置 */
export const DEFAULT_MENTAL_UNIT: MentalUnit = {
  enabled: false,
  iterationInterval: 10,
  portraitCapacity: 5,
  notifyOnIteration: true,
};

/** 创建空的心智模型 */
export function createEmptyMentalModel(ruleId: HeartbeatRuleId): MentalModel {
  return {
    ruleId,
    totalExecutions: 0,
    lastIterationAt: null,
    version: 0,
    selfPortrait: {
      strengths: [],
      weaknesses: [],
      userPreferences: [],
      behaviorPatterns: [],
    },
    behavioralGuidelines: {
      shouldDo: [],
      shouldNotDo: [],
      caveats: [],
    },
    growthLog: [],
  };
}

/** 预置范式模板 */
export const HEARTBEAT_TEMPLATES: {
  id: string;
  name: string;
  description: string;
  purpose: string;
  defaultTrigger: Partial<HeartbeatTrigger>;
  defaultActions: HeartbeatAction[];
  defaultMentalUnit: Partial<MentalUnit>;
  defaultExecMode: HeartbeatExecMode;
}[] = [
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
