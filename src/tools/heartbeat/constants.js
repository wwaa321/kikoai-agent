"use strict";
/**
 * 心跳机制运行时常量
 *
 * 包含范式模板、默认配置等运行时数据，
 * 从 types.ts 拆分以避免 Vite/Rollup 将文件视为纯类型文件而裁剪运行时导出。
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.HEARTBEAT_TEMPLATES = exports.DEFAULT_MENTAL_UNIT = void 0;
/** 心智单元默认配置 */
exports.DEFAULT_MENTAL_UNIT = {
    enabled: false,
    iterationInterval: 10,
    portraitCapacity: 5,
    notifyOnIteration: true,
};
/** 预置范式模板 */
exports.HEARTBEAT_TEMPLATES = [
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
            { type: 'notify', instruction: '将反思结论和改进建议告知用户，征询是否采纳', priority: 'high', requireConfirmation: true },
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
            { type: 'notify', instruction: '基于分析结果，向用户提出1-3条具体的下一步行动建议，等待用户确认', priority: 'high', requireConfirmation: true },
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
