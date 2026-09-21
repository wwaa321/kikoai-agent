"use strict";
/**
 * 心跳机制类型定义
 *
 * 基于 heartbeat-design.md v1.3 设计方案
 * 心跳机制让 Agent 具备周期性自主运行能力，
 * 按可编辑的规则思考或执行任务。
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.HEARTBEAT_TEMPLATES = exports.DEFAULT_MENTAL_UNIT = void 0;
exports.createEmptyMentalModel = createEmptyMentalModel;
/** 心智单元默认配置 — 运行时常量已移至 constants.ts */
var constants_1 = require("./constants");
Object.defineProperty(exports, "DEFAULT_MENTAL_UNIT", { enumerable: true, get: function () { return constants_1.DEFAULT_MENTAL_UNIT; } });
/** 范式模板 — 运行时常量已移至 constants.ts */
var constants_2 = require("./constants");
Object.defineProperty(exports, "HEARTBEAT_TEMPLATES", { enumerable: true, get: function () { return constants_2.HEARTBEAT_TEMPLATES; } });
/** 心智模型初始状态 */
function createEmptyMentalModel(ruleId) {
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
