/**
 * 心跳机制类型定义
 *
 * 基于 heartbeat-design.md v1.3 设计方案
 * 心跳机制让 Agent 具备周期性自主运行能力，
 * 按可编辑的规则思考或执行任务。
 */

/** 心跳规则 ID */
export type HeartbeatRuleId = string;

/** 心跳执行模式 */
export type HeartbeatExecMode = 'stationed' | 'away';
// stationed: 驻守模式 — 用户在线时运行，Agent 自主执行，通过系统通知反馈
// away: 外出模式 — 用户不在时自主执行，通过系统通知反馈

/** 心跳规则触发条件 */
export interface HeartbeatTrigger {
  /** 周期性触发间隔（毫秒），如 300000 = 5分钟 */
  interval: number;
  /** 安静时段 — 在此时段内不触发心跳 */
  quietHours?: {
    start: string; // 如 '23:00'
    end: string;   // 如 '07:00'
  };
  /** 最大每日触发次数（防止高频心跳消耗资源） */
  maxDailyTriggers?: number;
}

/** 心跳规则行动定义 */
export interface HeartbeatAction {
  /** 行动类型 */
  type: 'think' | 'notify' | 'execute' | 'reflect';
  /** 行动描述（发送给 Agent 的指令） */
  instruction: string;
  /** 行动优先级 */
  priority: 'low' | 'normal' | 'high';
}

/** 心智单元配置 — Agent 的持久化自我模型 */
export interface MentalUnit {
  /** 是否启用心智模型 */
  enabled: boolean;
  /** 心智迭代触发计数器：每执行N次心跳后触发一次心智迭代 */
  iterationInterval: number;  // 默认 10，范围 3-100
  /** 自我画像容量上限：每个维度的条目数上限，超出后迭代替换 */
  portraitCapacity: number;   // 默认 5，范围 3-10
  /** 是否在心智迭代后通知用户（征询是否采纳新的行为准则） */
  notifyOnIteration: boolean; // 默认 true
}

/** 心智模型 — 持久化的自我画像与行为准则 */
export interface MentalModel {
  /** 关联的心跳规则 ID */
  ruleId: HeartbeatRuleId;
  /** 累计心跳执行次数（用于计数器判断） */
  totalExecutions: number;
  /** 上次心智迭代时间 */
  lastIterationAt: string | null;
  /** 迭代版本号（每次迭代+1） */
  version: number;

  /** 自我画像：Agent 对自身能力的认知 */
  selfPortrait: {
    /** 擅长的事：基于历史执行中高效完成的行动归纳 */
    strengths: string[];
    /** 不擅长的事：基于历史执行中失败或低效的行动归纳 */
    weaknesses: string[];
    /** 用户偏好：基于交互反馈归纳的用户习惯和偏好 */
    userPreferences: string[];
    /** 行为模式：从历史执行中发现的自身行为规律 */
    behaviorPatterns: string[];
  };

  /** 行为准则：基于自省形成的行动指南 */
  behavioralGuidelines: {
    /** 应该做的事：归纳出的高效行动策略 */
    shouldDo: string[];
    /** 不应该做的事：归纳出的无效或有害行动 */
    shouldNotDo: string[];
    /** 注意事项：需要特别关注的场景或边界条件 */
    caveats: string[];
  };

  /** 成长轨迹：最近几次迭代的关键变化摘要 */
  growthLog: {
    version: number;
    timestamp: string;
    summary: string; // 本次迭代的关键变化，限200字
  }[]; // 保留最近 10 条
}

/** 心跳规则完整定义 */
export interface HeartbeatRule {
  id: HeartbeatRuleId;
  name: string;
  description: string;
  /** 范式模板 ID（创建时从模板初始化，之后可自由编辑） */
  templateId?: HeartbeatTemplateId;
  trigger: HeartbeatTrigger;
  actions: HeartbeatAction[];
  /** 执行模式：驻守 / 外出 */
  execMode: HeartbeatExecMode;
  /** 心智单元配置 */
  mentalUnit: MentalUnit;
  /** 独立模型配置（为空则使用系统默认模型） */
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

/** 范式模板 ID */
export type HeartbeatTemplateId = string;

/** 范式模板 */
export interface HeartbeatTemplate {
  id: HeartbeatTemplateId;
  name: string;
  description: string;
  /** 模板目的分类 */
  purpose: 'patrol' | 'growth' | 'proactive' | 'maintenance' | 'custom';
  /** 预置的触发条件 */
  defaultTrigger: Partial<HeartbeatTrigger>;
  /** 预置的行动列表 */
  defaultActions: HeartbeatAction[];
  /** 预置的心智单元配置 */
  defaultMentalUnit: Partial<MentalUnit>;
  /** 预置的执行模式 */
  defaultExecMode: HeartbeatExecMode;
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
  /** Agent 思考内容 */
  thinking: string | null;
  /** 执行状态 */
  status: 'success' | 'skipped' | 'failed' | 'idle';
  /** 跳过原因 */
  skipReason?: string;
  /** 执行耗时（ms） */
  durationMs: number;
  /** 使用的模型 */
  model: string;
  /** Token 消耗估算 */
  tokenUsage?: { input: number; output: number };
  createdAt: string;
  archived: number;
  /** 用户对单次执行的轻量标记：1=有帮助, -1=无帮助, null=未标记 */
  feedbackScore?: number | null;
}

/** 思考流条目（实时推送） */
export interface ThoughtStreamEntry {
  type: 'thinking' | 'tool_call' | 'tool_result' | 'content' | 'error' | 'reflect';
  step: number;
  tool?: string;
  args?: string;
  result?: string;
  content?: string;
  timestamp: number;
}

/** 波形数据点 */
export interface WavePoint {
  timestamp: number;
  value: number; // 0-1, 表示活跃度
  phase: HeartbeatPhase; // 当前阶段，用于波形颜色区分
}

/** 心智单元默认配置 */
export const DEFAULT_MENTAL_UNIT: MentalUnit = {
  enabled: false,
  iterationInterval: 10,
  portraitCapacity: 5,
  notifyOnIteration: true,
};

/** 心智模型初始状态 */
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
