/**
 * 心跳机制核心服务
 *
 * 负责：心跳调度、Agent 执行、心智模型迭代、日志管理、IPC 注册。
 * 遵循低侵入、松耦合、渐进增强原则，作为工具箱扩展注册。
 */

import { ipcMain, BrowserWindow, Notification, app } from 'electron';
import type sqlite3 from 'sqlite3';
import { focusOrCreateMainWindow } from '../window-activation';
import { randomUUID } from 'crypto';
import OpenAI from 'openai';
import path from 'path';
import { dynamicToolRegistry } from '../toolbox-service';
import { getMemoryService } from '../memory-service';
import { agentActivityLock } from '../agent-lock';
import { resolveAgentMaxTokens } from '../llm';
import { setExecutionContext, buildHeartbeatHandoffContext } from './handoff-service';
// P0 状态总线：心跳事件原本只发给「第一个窗口」，新增 mini 后会漏发
import { broadcastToAllWindows, setAgentState } from '../agent-status-bus';
import {
  type HeartbeatRule,
  type HeartbeatRuleId,
  type HeartbeatTrigger,
  type HeartbeatAction,
  type HeartbeatPhase,
  type HeartbeatState,
  type HeartbeatLog,
  type MentalUnit,
  type MentalModel,
  type HeartbeatExecMode,
  DEFAULT_MENTAL_UNIT,
  createEmptyMentalModel,
  HEARTBEAT_TEMPLATES,
} from './heartbeat-types';

// ========== DB 辅助函数 ==========

function dbRun(db: sqlite3.Database, sql: string, params: any[] = []): Promise<void> {
  return new Promise((resolve, reject) => {
    db.run(sql, params, (err: any) => (err ? reject(err) : resolve()));
  });
}

function dbAll<T>(db: sqlite3.Database, sql: string, params: any[] = []): Promise<T[]> {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err: any, rows: any[]) => (err ? reject(err) : resolve(rows || [])));
  });
}

function dbGet<T>(db: sqlite3.Database, sql: string, params: any[] = []): Promise<T | null> {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err: any, row: any) => (err ? reject(err) : resolve(row || null)));
  });
}

// ========== 心跳引擎 ==========

let schedulerInterval: ReturnType<typeof setInterval> | null = null;
let archiveInterval: ReturnType<typeof setInterval> | null = null;
let executing = false; // 并发守卫
let todayTriggerCount = 0;
let todayDate = new Date().toDateString();

/** 重置每日计数器（跨日时） */
function resetDailyCountIfNeeded() {
  const today = new Date().toDateString();
  if (today !== todayDate) {
    todayDate = today;
    todayTriggerCount = 0;
  }
}

/** 判断当前时间是否在安静时段内 */
function isInQuietHours(quietHours?: HeartbeatTrigger['quietHours']): boolean {
  if (!quietHours) return false;
  const now = new Date();
  const [startH, startM] = quietHours.start.split(':').map(Number);
  const [endH, endM] = quietHours.end.split(':').map(Number);
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const startMinutes = startH * 60 + startM;
  const endMinutes = endH * 60 + endM;

  // 处理跨午夜的情况，如 23:00 - 07:00
  if (startMinutes > endMinutes) {
    return nowMinutes >= startMinutes || nowMinutes < endMinutes;
  }
  return nowMinutes >= startMinutes && nowMinutes < endMinutes;
}

/** 判断是否应该触发心跳 */
function shouldTrigger(rule: HeartbeatRule, globalExecMode: HeartbeatExecMode): boolean {
  if (!rule.enabled) return false;
  // 执行模式过滤：全局模式与规则模式不匹配则跳过
  // 驻守模式（用户在线）只执行驻守规则，外出模式（用户不在）只执行外出规则
  if (rule.execMode !== globalExecMode) return false;
  if (isInQuietHours(rule.trigger.quietHours)) return false;

  // 每日触发上限检查
  resetDailyCountIfNeeded();
  if (rule.trigger.maxDailyTriggers && todayTriggerCount >= rule.trigger.maxDailyTriggers) {
    return false;
  }

  // 周期性触发：检查距上次触发是否已过间隔
  if (rule.trigger.interval && rule.lastTriggeredAt) {
    const elapsed = Date.now() - new Date(rule.lastTriggeredAt).getTime();
    if (elapsed < rule.trigger.interval) return false;
  }

  return true;
}

/** 发送系统通知 */
function sendNotification(title: string, message: string) {
  try {
    if (Notification.isSupported()) {
      const iconPath = app.isPackaged
        ? path.join(process.resourcesPath, 'icon.ico')
        : path.join(__dirname, '../../build/icon.ico');
      const notification = new Notification({ title, body: message, icon: iconPath });
      notification.show();
      // 点击通知唤起主窗口：macOS 关窗不退出时窗口可能不存在，由唤醒器负责重建（P1-05）
      notification.on('click', () => focusOrCreateMainWindow());
    }
  } catch (e) {
    console.error('[Heartbeat] Notification failed:', e);
  }
}

/**
 * 心跳相位 → 聚合状态
 *
 * mini 常驻窗口靠 agent:state 显示"心跳执行中"，不必自己拼心跳相位与规则。
 * 对话优先级更高：正处在对话中时不允许心跳覆盖状态（与 agent-lock 的抢占规则一致）。
 */
function syncAgentStateWithPhase(phase: HeartbeatPhase, ruleId: HeartbeatRuleId | null): void {
  if (agentActivityLock.getCurrentActivity() === 'conversation') return;

  const phaseMap: Record<string, { activity: 'idle' | 'heartbeat'; label: string }> = {
    sleeping: { activity: 'idle', label: '静默待命' },
    resting: { activity: 'heartbeat', label: '心跳 · 休整' },
    thinking: { activity: 'heartbeat', label: '心跳 · 思考' },
    acting: { activity: 'heartbeat', label: '心跳 · 执行' },
  };
  const mapped = phaseMap[phase] || phaseMap.sleeping;

  setAgentState({
    activity: mapped.activity,
    phase,
    label: mapped.label,
    detail: ruleId ? String(ruleId).slice(0, 8) : '',
  });
}

/** 向所有窗口广播心跳状态（原为只发首个窗口，加 mini 后会漏发） */
function broadcastPhase(phase: HeartbeatPhase, ruleId: HeartbeatRuleId | null) {
  broadcastToAllWindows('heartbeat:state-update', {
    phase,
    activeRuleId: ruleId,
  });
  // 同步推送波形数据点，振幅根据阶段映射
  const amplitudeMap: Record<string, number> = { sleeping: 0.05, thinking: 0.6, acting: 0.9, resting: 0.15 };
  broadcastWavePoint(amplitudeMap[phase] || 0.05, phase);
  // 同步聚合状态，供 mini 状态行读取
  syncAgentStateWithPhase(phase, ruleId);
}

/** 向所有窗口广播 Agent 执行步骤 */
function broadcastAgentStep(step: any) {
  broadcastToAllWindows('heartbeat:agent-step', step);
}

/** 向所有窗口广播波形数据点 */
function broadcastWavePoint(value: number, phase: string = 'sleeping') {
  broadcastToAllWindows('heartbeat:wave-point', { timestamp: Date.now(), value, phase });
}

/** 向所有窗口广播心智迭代完成通知 */
function broadcastMentalIteration(ruleId: HeartbeatRuleId, model: MentalModel) {
  const lastLog = model.growthLog[model.growthLog.length - 1];
  broadcastToAllWindows('heartbeat:mental-iteration', {
    ruleId,
    version: model.version,
    summary: lastLog?.summary || '',
  });
}

// ========== 心智模型管理 ==========

/** 获取心智模型 */
async function getMentalModel(db: sqlite3.Database, ruleId: string): Promise<MentalModel> {
  const row = await dbGet<any>(db,
    'SELECT * FROM heartbeat_mental_models WHERE rule_id = ?',
    [ruleId]
  );
  if (!row) {
    // 不存在则创建初始模型
    const model = createEmptyMentalModel(ruleId);
    await saveMentalModel(db, model);
    return model;
  }
  return {
    ruleId: row.rule_id,
    totalExecutions: row.total_executions || 0,
    lastIterationAt: row.last_iteration_at,
    version: row.version || 0,
    selfPortrait: JSON.parse(row.self_portrait || '{}'),
    behavioralGuidelines: JSON.parse(row.behavioral_guidelines || '{}'),
    growthLog: JSON.parse(row.growth_log || '[]'),
  };
}

/** 保存心智模型 */
async function saveMentalModel(db: sqlite3.Database, model: MentalModel): Promise<void> {
  const now = new Date().toISOString();
  await dbRun(db,
    `INSERT INTO heartbeat_mental_models (rule_id, total_executions, last_iteration_at, version, self_portrait, behavioral_guidelines, growth_log, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(rule_id) DO UPDATE SET
       total_executions = excluded.total_executions,
       last_iteration_at = excluded.last_iteration_at,
       version = excluded.version,
       self_portrait = excluded.self_portrait,
       behavioral_guidelines = excluded.behavioral_guidelines,
       growth_log = excluded.growth_log,
       updated_at = excluded.updated_at`,
    [
      model.ruleId,
      model.totalExecutions,
      model.lastIterationAt,
      model.version,
      JSON.stringify(model.selfPortrait),
      JSON.stringify(model.behavioralGuidelines),
      JSON.stringify(model.growthLog),
      now,
    ]
  );
}

/** 心跳执行后检查是否需要心智迭代 */
async function checkMentalIteration(db: sqlite3.Database, rule: HeartbeatRule): Promise<void> {
  if (!rule.mentalUnit.enabled) return;

  const model = await getMentalModel(db, rule.id);
  model.totalExecutions++;

  // 计数器判断：是否达到迭代间隔
  if (model.totalExecutions % rule.mentalUnit.iterationInterval !== 0) {
    await saveMentalModel(db, model);
    return;
  }

  // 触发心智迭代
  await performMentalIteration(db, rule, model);
}

/** 执行心智迭代 */
async function performMentalIteration(
  db: sqlite3.Database,
  rule: HeartbeatRule,
  model: MentalModel
): Promise<void> {
  try {
    // 1. 读取最近 iterationInterval 条执行日志
    const logs = await dbAll<any>(db,
      `SELECT * FROM heartbeat_logs WHERE rule_id = ? AND archived = 0 ORDER BY created_at DESC LIMIT ?`,
      [rule.id, rule.mentalUnit.iterationInterval]
    );

    // 2. 构建迭代提示词
    const iterationPrompt = buildMentalIterationPrompt(rule, model, logs);

    // 3. 调用 LLM 生成新版本心智模型
    const newModel = await callMentalIterationLLM(rule, iterationPrompt);
    if (!newModel) return; // LLM 调用失败，跳过本次迭代

    // 4. 合并更新：保留结构，替换内容
    model.version++;
    model.lastIterationAt = new Date().toISOString();
    model.selfPortrait = newModel.selfPortrait;
    model.behavioralGuidelines = newModel.behavioralGuidelines;

    // 容量约束：每个维度裁剪到 portraitCapacity
    const cap = rule.mentalUnit.portraitCapacity;
    model.selfPortrait.strengths = model.selfPortrait.strengths.slice(0, cap);
    model.selfPortrait.weaknesses = model.selfPortrait.weaknesses.slice(0, cap);
    model.selfPortrait.userPreferences = model.selfPortrait.userPreferences.slice(0, cap);
    model.selfPortrait.behaviorPatterns = model.selfPortrait.behaviorPatterns.slice(0, cap);
    model.behavioralGuidelines.shouldDo = model.behavioralGuidelines.shouldDo.slice(0, cap);
    model.behavioralGuidelines.shouldNotDo = model.behavioralGuidelines.shouldNotDo.slice(0, cap);
    model.behavioralGuidelines.caveats = model.behavioralGuidelines.caveats.slice(0, cap);

    // 5. 记录成长轨迹（保留最近10条）
    model.growthLog.push({
      version: model.version,
      timestamp: new Date().toISOString(),
      summary: newModel.iterationSummary || '',
    });
    if (model.growthLog.length > 10) {
      model.growthLog = model.growthLog.slice(-10);
    }

    // 6. 持久化
    await saveMentalModel(db, model);

    // 7. 通知用户（可选）
    if (rule.mentalUnit.notifyOnIteration) {
      broadcastMentalIteration(rule.id, model);
      const summary = newModel.iterationSummary || '心智模型已更新';
      sendNotification(`心智迭代 v${model.version}`, summary);
    }

    console.log(`[Heartbeat] Mental model iteration v${model.version} for rule ${rule.id}`);
  } catch (err) {
    console.error('[Heartbeat] Mental iteration failed:', err);
  }
}

/** 构建心智迭代提示词 */
function buildMentalIterationPrompt(
  rule: HeartbeatRule,
  model: MentalModel,
  logs: any[]
): string {
  const logLines = logs.map((log: any, i: number) => {
    const time = new Date(log.created_at).toLocaleString('zh-CN');
    const status = log.status === 'success' ? 'OK' : log.status === 'idle' ? 'SKIP' : 'FAIL';
    // 附加用户轻量标记（有帮助/无帮助）
    let feedbackTag = '';
    if (log.feedback_score === 1) feedbackTag = ' [用户标记:有帮助]';
    else if (log.feedback_score === -1) feedbackTag = ' [用户标记:无帮助]';
    return `${i + 1}. [${time}] ${status}${feedbackTag} ${log.thinking?.substring(0, 200) || '(无输出)'}`;
  }).join('\n');

  const sp = model.selfPortrait;
  const bg = model.behavioralGuidelines;

  // 用户对规则效果的整体反馈
  const ruleFeedback = rule.feedbackText?.trim()
    ? `\n【用户对规则执行效果的整体反馈】\n${rule.feedbackText.trim()}\n`
    : '';

  return `你是一个正在进行自我反思的 Agent。请基于以下信息更新你的心智模型。

【当前自我画像】
- 擅长：${sp.strengths.join('；') || '暂无'}
- 不擅长：${sp.weaknesses.join('；') || '暂无'}
- 用户偏好：${sp.userPreferences.join('；') || '暂无'}
- 行为模式：${sp.behaviorPatterns.join('；') || '暂无'}

【当前行为准则】
- 应该做：${bg.shouldDo.join('；') || '暂无'}
- 不应该做：${bg.shouldNotDo.join('；') || '暂无'}
- 注意事项：${bg.caveats.join('；') || '暂无'}
${ruleFeedback}
【最近${logs.length}次执行记录】
${logLines || '暂无执行记录'}

请分析以上执行记录和用户反馈，更新你的自我画像和行为准则。要求：
1. 基于事实归纳，不要臆造
2. 重点关注用户标记为"有帮助"或"无帮助"的执行，以及用户的整体反馈
3. 每个维度最多${rule.mentalUnit.portraitCapacity}条，超出则保留最重要的
4. 如果新证据与旧认知矛盾，以新证据为准（迭代替换，而非追加）
5. 用简洁的陈述句，每条不超过30字

请以 JSON 格式返回：
{
  "selfPortrait": {
    "strengths": ["..."],
    "weaknesses": ["..."],
    "userPreferences": ["..."],
    "behaviorPatterns": ["..."]
  },
  "behavioralGuidelines": {
    "shouldDo": ["..."],
    "shouldNotDo": ["..."],
    "caveats": ["..."]
  },
  "iterationSummary": "本次迭代的关键变化，限200字"
}`;
}

/** 调用 LLM 执行心智迭代 */
async function callMentalIterationLLM(
  rule: HeartbeatRule,
  prompt: string
): Promise<any> {
  try {
    // 获取 Provider
    const { db } = getDbRef();
    const provider = rule.modelConfig?.providerId
      ? await dbGet<any>(db, 'SELECT * FROM llm_providers WHERE id = ?', [rule.modelConfig.providerId])
      : await dbGet<any>(db, 'SELECT * FROM llm_providers WHERE is_active = 1 LIMIT 1');

    if (!provider) {
      console.warn('[Heartbeat] No LLM provider available for mental iteration');
      return null;
    }

    const client = new OpenAI({
      apiKey: provider.api_key,
      baseURL: provider.base_url,
    });

    let model = rule.modelConfig?.model;
    if (!model) {
      try {
        const list = JSON.parse(provider.models || '[]');
        if (Array.isArray(list) && list.length > 0) model = list[0];
      } catch { /* ignore */ }
    }
    if (!model) model = 'gpt-4o-mini';

    const response = await client.chat.completions.create({
      model,
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.4,
      max_tokens: 1500,
    });

    const content = response.choices[0]?.message?.content || '';
    // 提取 JSON
    const jsonMatch = content.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return null;

    const parsed = JSON.parse(jsonMatch[0]);
    // 确保结构完整
    return {
      selfPortrait: {
        strengths: parsed.selfPortrait?.strengths || [],
        weaknesses: parsed.selfPortrait?.weaknesses || [],
        userPreferences: parsed.selfPortrait?.userPreferences || [],
        behaviorPatterns: parsed.selfPortrait?.behaviorPatterns || [],
      },
      behavioralGuidelines: {
        shouldDo: parsed.behavioralGuidelines?.shouldDo || [],
        shouldNotDo: parsed.behavioralGuidelines?.shouldNotDo || [],
        caveats: parsed.behavioralGuidelines?.caveats || [],
      },
      iterationSummary: parsed.iterationSummary || '',
    };
  } catch (err) {
    console.error('[Heartbeat] Mental iteration LLM call failed:', err);
    return null;
  }
}

/** 构建行为准则注入块（每次心跳执行前调用） */
async function buildMentalGuidanceBlock(db: sqlite3.Database, rule: HeartbeatRule): Promise<string> {
  if (!rule.mentalUnit.enabled) return '';

  const model = await getMentalModel(db, rule.id);
  if (model.version === 0) return ''; // 尚未产生心智模型

  const { behavioralGuidelines: bg } = model;
  let block = `\n【我的行为准则】（基于${model.version}次自省迭代形成）\n`;
  if (bg.shouldDo.length > 0) block += `应该做：${bg.shouldDo.join('；')}\n`;
  if (bg.shouldNotDo.length > 0) block += `不应该做：${bg.shouldNotDo.join('；')}\n`;
  if (bg.caveats.length > 0) block += `注意：${bg.caveats.join('；')}\n`;

  return block;
}

// ========== DB 引用（避免循环依赖） ==========

let dbRef: { db: sqlite3.Database } = { db: null as any };

function getDbRef() {
  return dbRef;
}

// ========== 心跳执行核心 ==========

/** 检查是否有其他 Agent 活动占用锁 */
function isConversationActive(): boolean {
  // 通过 AgentActivityLock 检查是否有对话或定时任务正在执行
  const current = agentActivityLock.getCurrentActivity();
  return current === 'conversation' || current === 'scheduler';
}

/** 记录跳过日志 */
async function logSkipped(db: sqlite3.Database, rule: HeartbeatRule, reason: string): Promise<void> {
  await dbRun(db,
    `INSERT INTO heartbeat_logs (id, rule_id, rule_name, thinking, status, skip_reason, duration_ms, model, created_at, archived)
     VALUES (?, ?, ?, NULL, 'skipped', ?, 0, '', ?, 0)`,
    [randomUUID(), rule.id, rule.name, reason, new Date().toISOString()]
  );
}

/** 写入执行日志 */
async function writeLog(
  db: sqlite3.Database,
  rule: HeartbeatRule,
  result: string,
  status: 'success' | 'failed' | 'idle',
  durationMs: number,
  model: string = '',
  skipReason: string | null = null
): Promise<void> {
  await dbRun(db,
    `INSERT INTO heartbeat_logs (id, rule_id, rule_name, thinking, status, skip_reason, duration_ms, model, created_at, archived)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
    [randomUUID(), rule.id, rule.name, result.substring(0, 4000), status, skipReason, durationMs, model, new Date().toISOString()]
  );
}

/** 构建心跳系统提示词后缀 */
function buildHeartbeatSystemSuffix(rule: HeartbeatRule): string {
  const now = new Date().toLocaleString('zh-CN', { hour12: false });
  let suffix = `\n\n[心跳模式] 当前时间：${now}`;

  // 执行模式说明（驻守/外出均为 Agent 自主执行，交接事项进入用户收件箱）
  if (rule.execMode === 'away') {
    suffix += '\n你当前处于「外出模式」，用户不在线。请自主执行任务，需要用户知晓或决策的事项请调用 handoff_to_user 工具发起交接（会进入用户收件箱，用户回来后可接续处理）。';
  } else {
    suffix += '\n你当前处于「驻守模式」，用户在线。请自主执行任务，需要用户知晓或决策的事项请调用 handoff_to_user 工具发起交接（会进入用户收件箱，用户可在对话窗口接续处理）。';
  }

  // 行动指令注入：明确告诉 Agent 当前规则要求执行的具体行动
  if (rule.actions.length > 0) {
    suffix += '\n\n【本次心跳需执行的行动】';
    rule.actions.forEach((action, i) => {
      const priorityLabel = { low: '低', normal: '中', high: '高' }[action.priority] || '中';
      const typeLabel = { think: '思考', notify: '通知', execute: '执行', reflect: '反思' }[action.type] || '思考';
      suffix += `\n${i + 1}. [${typeLabel}|优先级:${priorityLabel}] ${action.instruction}`;
    });
  }

  return suffix;
}

/** 心跳 Agent 单轮执行结果 */
interface HeartbeatAgentResult {
  /** Agent 最终输出文本（达到轮次上限时为强制收尾的总结） */
  text: string;
  /** 是否因达到工具轮次上限而提前结束（任务可能未完成） */
  truncated: boolean;
}

/** 执行一次心跳 Agent */
async function runHeartbeatAgent(db: sqlite3.Database, rule: HeartbeatRule): Promise<HeartbeatAgentResult> {
  // 获取 Provider
  const provider = rule.modelConfig?.providerId
    ? await dbGet<any>(db, 'SELECT * FROM llm_providers WHERE id = ?', [rule.modelConfig.providerId])
    : await dbGet<any>(db, 'SELECT * FROM llm_providers WHERE is_active = 1 LIMIT 1');

  if (!provider) {
    throw new Error('未找到可用的模型服务商');
  }

  // 创建 OpenAI Client
  const client = new OpenAI({
    apiKey: provider.api_key,
    baseURL: provider.base_url,
  });

  // 读取激活人格
  const profile = await dbGet<any>(db,
    'SELECT * FROM personality_profiles WHERE is_active = 1 LIMIT 1'
  );

  // 构建 messages
  const messages: any[] = [];

  // 1. 系统提示
  let systemPrompt = profile?.system_prompt || '你是一个智能助手，请用中文回答。';
  systemPrompt += '\n\n你是一个在心跳模式下运行的 Agent，会周期性自主苏醒执行任务。你可以使用工具来感知环境、执行操作。请用中文回答。';

  // 2. 心跳系统提示后缀（时间上下文等）
  systemPrompt += buildHeartbeatSystemSuffix(rule);

  // 3. 心智模型：注入行为准则
  const mentalGuidance = await buildMentalGuidanceBlock(db, rule);
  if (mentalGuidance) {
    systemPrompt += mentalGuidance;
  }

  messages.push({ role: 'system', content: systemPrompt });

  // 4. 上下文注入：最近N条成功执行日志，防止重复操作
  // 仅读取 success 状态日志，排除 failed（thinking 存的是错误信息，会污染上下文）、
  // skipped（跳过未执行）、idle（thinking 为空，无参考价值）
  const recentLogs = await dbAll<any>(db,
    `SELECT * FROM heartbeat_logs WHERE rule_id = ? AND status = 'success' AND archived = 0 ORDER BY created_at DESC LIMIT 5`,
    [rule.id]
  );
  if (recentLogs.length > 0) {
    const contextLines = recentLogs.map((log: any, i: number) => {
      const time = new Date(log.created_at).toLocaleString('zh-CN');
      return `${i + 1}. [${time}] ${log.thinking?.substring(0, 150) || '(无输出)'}`;
    }).join('\n');
    messages.push({ role: 'user', content: `【最近${recentLogs.length}次执行历史】\n${contextLines}\n请参考以上历史，避免重复相同的操作。` });
    messages.push({ role: 'assistant', content: '已了解最近的执行历史，我会避免重复相同的操作。' });
  }

  // 4.5 上下文注入：交接状态（未决 + 最近已处理）
  // 让心跳 Agent 知道哪些事项已推送至用户收件箱、哪些已被用户接续处理，防止重复推送
  const handoffContext = await buildHeartbeatHandoffContext(db, rule.id);
  if (handoffContext) {
    messages.push({ role: 'user', content: handoffContext.trim() });
    messages.push({ role: 'assistant', content: '已了解交接状态，我不会重复推送已在收件箱或已处理的事项。' });
  }

  // 5. 行动指令
  const actionInstructions = rule.actions
    .map(a => `[${a.type}] ${a.instruction}`)
    .join('\n');
  messages.push({ role: 'user', content: actionInstructions });

  // 6. 注入记忆上下文
  try {
    const memService = getMemoryService();
    if (memService) {
      const enabledRow = await dbGet<{ enabled: number } | null>(db,
        'SELECT enabled FROM plugins WHERE id = ?', ['memory']
      );
      if (enabledRow?.enabled) {
        const actionText = rule.actions.map(a => a.instruction).join(' ');
        const memoryPrompt = await memService.buildMemoryPrompt(actionText);
        if (memoryPrompt && messages.length > 0 && messages[0].role === 'system') {
          messages[0].content += '\n\n' + memoryPrompt;
        }
      }
    }
  } catch (memErr) {
    console.error('[Heartbeat] Failed to inject memory context:', memErr);
  }

  // 确定模型
  let model = rule.modelConfig?.model;
  if (!model) {
    try {
      const list = JSON.parse(provider.models || '[]');
      if (Array.isArray(list) && list.length > 0) model = list[0];
    } catch { /* ignore */ }
  }
  if (!model) model = 'gpt-4o-mini';

  // 获取工具定义
  const toolDefinitions = dynamicToolRegistry.getAvailableToolDefinitions();

  // 执行 Agent Loop
  const temperature = rule.modelConfig?.temperature ?? profile?.temperature ?? 0.7;
  // Agent 路径：max_tokens 兜底 ≥8192（人格 max_tokens=0 表示不限，由 resolveAgentMaxTokens 统一处理），
  // 防止工具参数 JSON 被截断导致任务失败
  const maxTokens = resolveAgentMaxTokens(rule.modelConfig?.maxTokens ?? profile?.max_tokens);

  let result = '';
  const currentMessages = [...messages];
  // 心跳任务常需多步工具编排（读数据→写数据→校验→通知），15 轮偏紧，放宽到 40 轮
  const MAX_ITERATIONS = 40;
  let exhausted = true;

  for (let i = 0; i < MAX_ITERATIONS; i++) {
    // 广播波形数据（思考阶段）
    broadcastWavePoint(0.5 + Math.random() * 0.5, 'thinking');

    const response = await client.chat.completions.create({
      model,
      messages: currentMessages,
      tools: toolDefinitions,
      tool_choice: 'auto',
      temperature,
      max_tokens: maxTokens,
    });

    const choice = response.choices[0];
    if (!choice) throw new Error('LLM 未返回有效响应');

    const assistantMessage = choice.message;

    // 广播思考步骤
    if (assistantMessage.content) {
      broadcastAgentStep({
        type: 'thinking',
        step: i + 1,
        content: assistantMessage.content.substring(0, 500),
        timestamp: Date.now(),
      });
    }

    // LLM 返回普通文本，结束
    // 不以 finish_reason === 'tool_calls' 分流：length 截断时 tool_calls 可能仍可用，走工具路径自愈
    if (!assistantMessage.tool_calls?.length) {
      result = assistantMessage.content || '';
      exhausted = false;
      break;
    }

    // LLM 请求调用工具
    currentMessages.push(assistantMessage);

    for (const call of assistantMessage.tool_calls) {
      let toolResult: string;

      // 广播工具调用步骤
      broadcastAgentStep({
        type: 'tool_call',
        step: i + 1,
        tool: call.function.name,
        args: call.function.arguments?.substring(0, 300),
        timestamp: Date.now(),
      });

      // 心跳模式下 Agent 自主执行工具，不进行 HITL 拦截
      // 驻守/外出模式统一直接执行，通过通知反馈用户
      try {
        const args = JSON.parse(call.function.arguments);
        const execResult = await dynamicToolRegistry.executeTool(call.function.name, args, db);
        toolResult = execResult || `未知工具: ${call.function.name}`;
      } catch (err: any) {
        toolResult = `工具执行失败: ${err.message}`;
      }

      // 广播工具结果步骤
      broadcastAgentStep({
        type: 'tool_result',
        step: i + 1,
        tool: call.function.name,
        result: toolResult.substring(0, 300),
        timestamp: Date.now(),
      });

      currentMessages.push({
        role: 'tool',
        tool_call_id: call.id,
        content: toolResult,
      });
    }
  }

  // 达到轮次上限仍未产出最终文本：补一轮「禁止调用工具」的收尾请求，
  // 让模型总结已完成/未完成的部分，避免任务被静默截断后只记一条空 idle 日志
  if (exhausted) {
    broadcastAgentStep({
      type: 'thinking',
      step: MAX_ITERATIONS + 1,
      content: '已达工具调用轮次上限，正在收尾总结',
      timestamp: Date.now(),
    });
    try {
      const wrapUp = await client.chat.completions.create({
        model,
        messages: [
          ...currentMessages,
          {
            role: 'user',
            content: `已达到本轮最大工具调用轮次（${MAX_ITERATIONS}）。不要再调用任何工具，请立即用简短文字总结：已完成哪些操作、还有哪些未完成、下一步建议。`,
          },
        ],
        temperature,
        max_tokens: maxTokens,
      });
      const summary = wrapUp.choices[0]?.message?.content || '';
      result = result || summary;
    } catch (wrapErr: any) {
      console.error('[Heartbeat] 收尾总结调用失败:', wrapErr?.message || wrapErr);
    }
    return { text: result, truncated: true };
  }

  return { text: result, truncated: false };
}

/** 执行一次心跳 */
async function executeHeartbeat(db: sqlite3.Database, rule: HeartbeatRule): Promise<void> {
  // 通过 AgentActivityLock 获取锁，避免与对话/定时任务冲突
  if (!agentActivityLock.tryAcquire('heartbeat')) {
    const current = agentActivityLock.getCurrentActivity();
    await logSkipped(db, rule, `Agent 正忙（${current || '其他任务'}执行中），跳过心跳`);
    return;
  }

  executing = true;
  const startTime = Date.now();

  // 设置交接执行上下文：handoff_to_user 工具落库时据此标注来源规则
  setExecutionContext({ source: 'heartbeat', ruleId: rule.id, ruleName: rule.name });

  try {
    // Agent 自主执行
    broadcastPhase('thinking', rule.id);
    const runResult = await runHeartbeatAgent(db, rule);

    // 记录日志：达上限 → failed（带原因，界面上可解释「任务没完成」）；
    // 有输出 → success；无输出且未达上限 → idle
    const durationMs = Date.now() - startTime;
    const status = runResult.truncated ? 'failed' : (runResult.text ? 'success' : 'idle');
    const skipReason = runResult.truncated ? '达到最大工具轮次（40），任务可能未完成' : null;
    await writeLog(db, rule, runResult.text, status, durationMs, '', skipReason);

    // 更新触发计数
    todayTriggerCount++;
    await dbRun(db,
      'UPDATE heartbeat_rules SET last_triggered_at = ? WHERE id = ?',
      [new Date().toISOString(), rule.id]
    );

    // 心智迭代检查（心跳执行后）
    await checkMentalIteration(db, rule);

    // 交接类事项由 handoff_to_user 工具负责（收件箱 + ask 通知），
    // 此处仅对有实际输出的外出模式补发摘要通知
    if (runResult.text && rule.execMode === 'away') {
      sendNotification(`心跳: ${rule.name}`, runResult.text.substring(0, 200));
    }

  } catch (err: any) {
    const durationMs = Date.now() - startTime;
    await writeLog(db, rule, err.message, 'failed', durationMs);
  } finally {
    executing = false;
    // 清除交接执行上下文（防泄漏到后续对话路径的工具调用）
    setExecutionContext(null);
    agentActivityLock.release('heartbeat');
    broadcastPhase('sleeping', null);
  }
}

// ========== 心跳调度器 ==========

/** 启动心跳调度器 */
function startHeartbeatScheduler(db: sqlite3.Database) {
  if (schedulerInterval) clearInterval(schedulerInterval);

  const CHECK_INTERVAL = 30_000; // 30 秒检查一次

  const check = async () => {
    try {
      // 检查全局开关
      const globalSetting = await dbGet<{ value: string } | null>(db,
        "SELECT value FROM heartbeat_settings WHERE key = 'globally_enabled'"
      );
      if (!globalSetting || globalSetting.value !== '1') return;

      // 读取全局执行模式，用于过滤规则
      // 驻守模式（用户在线）只执行驻守规则，外出模式（用户不在）只执行外出规则
      const execModeRow = await dbGet<{ value: string } | null>(db,
        "SELECT value FROM heartbeat_settings WHERE key = 'global_exec_mode'"
      );
      const globalExecMode: HeartbeatExecMode = (execModeRow?.value as HeartbeatExecMode) || 'stationed';

      // 获取所有启用的规则
      const rules = await dbAll<any>(db,
        'SELECT * FROM heartbeat_rules WHERE enabled = 1'
      );

      for (const row of rules) {
        const rule = rowToRule(row);
        if (shouldTrigger(rule, globalExecMode)) {
          await executeHeartbeat(db, rule);
        }
      }
    } catch (err) {
      console.error('[Heartbeat] Scheduler check failed:', err);
    }
  };

  check();
  schedulerInterval = setInterval(check, CHECK_INTERVAL);

  // 每日归档任务：每6小时执行一次日志归档（7天压缩 + 30天删除）
  if (archiveInterval) clearInterval(archiveInterval);
  const runArchive = async () => {
    try {
      const sevenDaysAgo = new Date(Date.now() - 7 * 86400_000).toISOString();
      await dbRun(db,
        `UPDATE heartbeat_logs SET thinking = SUBSTR(thinking, 1, 200), archived = 1
         WHERE created_at < ? AND archived = 0`,
        [sevenDaysAgo]
      );
      const thirtyDaysAgo = new Date(Date.now() - 30 * 86400_000).toISOString();
      await dbRun(db, 'DELETE FROM heartbeat_logs WHERE created_at < ?', [thirtyDaysAgo]);
      console.log('[Heartbeat] Archive task completed');
    } catch (err) {
      console.error('[Heartbeat] Archive task failed:', err);
    }
  };
  archiveInterval = setInterval(runArchive, 6 * 3600_000); // 6小时

  console.log('[Heartbeat] Scheduler started');
}

/** 停止心跳调度器 */
export function stopHeartbeat() {
  if (schedulerInterval) {
    clearInterval(schedulerInterval);
    schedulerInterval = null;
  }
  if (archiveInterval) {
    clearInterval(archiveInterval);
    archiveInterval = null;
  }
  console.log('[Heartbeat] Scheduler stopped');
}

// ========== 数据库行 ↔ 类型转换 ==========

function rowToRule(row: any): HeartbeatRule {
  return {
    id: row.id,
    name: row.name,
    description: row.description || '',
    templateId: row.template_id || undefined,
    trigger: JSON.parse(row.trigger_config || '{}'),
    actions: JSON.parse(row.actions || '[]'),
    execMode: row.exec_mode || 'stationed',
    mentalUnit: JSON.parse(row.mental_unit || JSON.stringify(DEFAULT_MENTAL_UNIT)),
    modelConfig: row.model_config ? JSON.parse(row.model_config) : undefined,
    enabled: !!row.enabled,
    isPremium: !!row.is_premium,
    lastTriggeredAt: row.last_triggered_at || undefined,
    feedbackText: row.feedback_text || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function ruleToFields(rule: Partial<HeartbeatRule> & { id: string }) {
  return {
    name: rule.name || '',
    description: rule.description || '',
    template_id: rule.templateId || null,
    trigger_config: JSON.stringify(rule.trigger || {}),
    actions: JSON.stringify(rule.actions || []),
    exec_mode: rule.execMode || 'stationed',
    mental_unit: JSON.stringify(rule.mentalUnit || DEFAULT_MENTAL_UNIT),
    model_config: rule.modelConfig ? JSON.stringify(rule.modelConfig) : null,
    enabled: rule.enabled ? 1 : 0,
    is_premium: rule.isPremium ? 1 : 0,
    last_triggered_at: rule.lastTriggeredAt || null,
    feedback_text: rule.feedbackText ?? '',
  };
}

// ========== IPC 注册 ==========

/** 注册所有心跳 IPC Handlers */
export async function registerHeartbeatHandlers(db: sqlite3.Database) {
  dbRef.db = db;

  // 初始化数据库表
  db.exec(`
    -- 心跳规则表
    CREATE TABLE IF NOT EXISTS heartbeat_rules (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT DEFAULT '',
      template_id TEXT,
      trigger_config TEXT NOT NULL DEFAULT '{}',
      actions TEXT NOT NULL DEFAULT '[]',
      exec_mode TEXT NOT NULL DEFAULT 'stationed',
      mental_unit TEXT NOT NULL DEFAULT '${JSON.stringify(DEFAULT_MENTAL_UNIT)}',
      model_config TEXT,
      enabled INTEGER DEFAULT 1,
      is_premium INTEGER DEFAULT 0,
      last_triggered_at TEXT,
      created_at TEXT,
      updated_at TEXT
    );

    -- 心跳日志表
    CREATE TABLE IF NOT EXISTS heartbeat_logs (
      id TEXT PRIMARY KEY,
      rule_id TEXT NOT NULL,
      rule_name TEXT NOT NULL,
      thinking TEXT,
      status TEXT NOT NULL DEFAULT 'success',
      skip_reason TEXT,
      duration_ms INTEGER DEFAULT 0,
      model TEXT DEFAULT '',
      token_usage TEXT,
      created_at TEXT,
      archived INTEGER DEFAULT 0
    );

    -- 心跳全局设置表
    CREATE TABLE IF NOT EXISTS heartbeat_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    -- 心智模型表
    CREATE TABLE IF NOT EXISTS heartbeat_mental_models (
      rule_id TEXT PRIMARY KEY,
      total_executions INTEGER DEFAULT 0,
      last_iteration_at TEXT,
      version INTEGER DEFAULT 0,
      self_portrait TEXT NOT NULL DEFAULT '{}',
      behavioral_guidelines TEXT NOT NULL DEFAULT '{}',
      growth_log TEXT NOT NULL DEFAULT '[]',
      updated_at TEXT
    );
  `);

  // ── 数据库 migration：为已有表新增字段 ──
  // heartbeat_rules 增加 feedback_text（规则级效果反馈）
  try {
    const ruleCols = await dbAll<{ name: string }>(db, "PRAGMA table_info(heartbeat_rules)");
    if (!ruleCols.find(c => c.name === 'feedback_text')) {
      db.exec("ALTER TABLE heartbeat_rules ADD COLUMN feedback_text TEXT DEFAULT ''");
    }
  } catch (_e) { /* 表不存在时忽略 */ }

  // heartbeat_logs 增加 feedback_score（日志级轻量标记：1=有帮助, -1=无帮助, NULL=未标记）
  try {
    const logCols = await dbAll<{ name: string }>(db, "PRAGMA table_info(heartbeat_logs)");
    if (!logCols.find(c => c.name === 'feedback_score')) {
      db.exec("ALTER TABLE heartbeat_logs ADD COLUMN feedback_score INTEGER DEFAULT NULL");
    }
  } catch (_e) { /* 表不存在时忽略 */ }

  // 初始化全局设置
  db.get("SELECT value FROM heartbeat_settings WHERE key = 'globally_enabled'", (err: any, row: any) => {
    if (!err && !row) {
      db.run("INSERT INTO heartbeat_settings VALUES ('globally_enabled', '0')");
      db.run("INSERT INTO heartbeat_settings VALUES ('default_model', 'gpt-4o-mini')");
      db.run("INSERT INTO heartbeat_settings VALUES ('max_concurrent', '1')");
      db.run("INSERT INTO heartbeat_settings VALUES ('global_exec_mode', 'stationed')");
    }
  });

  // ── 全局设置 ──

  /** 获取全局状态 */
  ipcMain.handle('heartbeat:get-state', async () => {
    const globalSetting = await dbGet<{ value: string } | null>(db,
      "SELECT value FROM heartbeat_settings WHERE key = 'globally_enabled'"
    );
    const execModeRow = await dbGet<{ value: string } | null>(db,
      "SELECT value FROM heartbeat_settings WHERE key = 'global_exec_mode'"
    );
    resetDailyCountIfNeeded();
    return {
      phase: executing ? 'thinking' : 'sleeping',
      activeRuleId: null,
      lastHeartbeatAt: null,
      nextHeartbeatAt: null,
      todayTriggerCount,
      globallyEnabled: globalSetting?.value === '1',
      globalExecMode: (execModeRow?.value as HeartbeatExecMode) || 'stationed',
    } as HeartbeatState;
  });

  /** 切换全局启用 */
  ipcMain.handle('heartbeat:toggle-global', async (_event, args: { enabled: boolean }) => {
    await dbRun(db,
      "UPDATE heartbeat_settings SET value = ? WHERE key = 'globally_enabled'",
      [args.enabled ? '1' : '0']
    );
    if (args.enabled) {
      startHeartbeatScheduler(db);
    } else {
      stopHeartbeat();
    }
    return { success: true };
  });

  /** 切换全局执行模式（驻守 / 外出） */
  ipcMain.handle('heartbeat:set-exec-mode', async (_event, args: { mode: HeartbeatExecMode }) => {
    await dbRun(db,
      "UPDATE heartbeat_settings SET value = ? WHERE key = 'global_exec_mode'",
      [args.mode]
    );
    console.log(`[Heartbeat] Global exec mode set to: ${args.mode}`);
    return { success: true };
  });

  // ── 规则 CRUD ──

  /** 创建规则 */
  ipcMain.handle('heartbeat:create-rule', async (_event, args: any) => {
    const id = randomUUID();
    const now = new Date().toISOString();
    const fields = ruleToFields({ id, ...args });
    await dbRun(db,
      `INSERT INTO heartbeat_rules (id, name, description, template_id, trigger_config, actions, exec_mode, mental_unit, model_config, enabled, is_premium, last_triggered_at, feedback_text, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, fields.name, fields.description, fields.template_id, fields.trigger_config,
       fields.actions, fields.exec_mode, fields.mental_unit, fields.model_config,
       fields.enabled, fields.is_premium, fields.last_triggered_at, fields.feedback_text, now, now]
    );

    // 创建对应的心智模型初始记录
    const model = createEmptyMentalModel(id);
    await saveMentalModel(db, model);

    return { id };
  });

  /** 更新规则 */
  ipcMain.handle('heartbeat:update-rule', async (_event, args: any) => {
    const { id, ...updates } = args;
    const fields = ruleToFields({ id, ...updates });
    const allowedFields = [
      'name', 'description', 'template_id', 'trigger_config', 'actions',
      'exec_mode', 'mental_unit', 'model_config', 'enabled', 'is_premium',
      'feedback_text',
    ];
    const setClauses: string[] = [];
    const values: any[] = [];

    for (const key of allowedFields) {
      if ((updates as any)[key] !== undefined || (fields as any)[key] !== undefined) {
        setClauses.push(`${key} = ?`);
        values.push((fields as any)[key]);
      }
    }

    if (setClauses.length === 0) return;

    setClauses.push('updated_at = ?');
    values.push(new Date().toISOString());
    values.push(id);

    await dbRun(db, `UPDATE heartbeat_rules SET ${setClauses.join(', ')} WHERE id = ?`, values);
  });

  /** 删除规则 */
  ipcMain.handle('heartbeat:delete-rule', async (_event, args: { id: string }) => {
    await dbRun(db, 'DELETE FROM heartbeat_rules WHERE id = ?', [args.id]);
    await dbRun(db, 'DELETE FROM heartbeat_logs WHERE rule_id = ?', [args.id]);
    await dbRun(db, 'DELETE FROM heartbeat_mental_models WHERE rule_id = ?', [args.id]);
  });

  /** 列出所有规则 */
  ipcMain.handle('heartbeat:list-rules', async () => {
    const rows = await dbAll(db, 'SELECT * FROM heartbeat_rules ORDER BY created_at DESC');
    return rows.map(rowToRule);
  });

  /** 获取单个规则 */
  ipcMain.handle('heartbeat:get-rule', async (_event, args: { id: string }) => {
    const row = await dbGet<any>(db, 'SELECT * FROM heartbeat_rules WHERE id = ?', [args.id]);
    return row ? rowToRule(row) : null;
  });

  /** 切换规则启用 */
  ipcMain.handle('heartbeat:toggle-rule', async (_event, args: { id: string; enabled: boolean }) => {
    await dbRun(db,
      'UPDATE heartbeat_rules SET enabled = ?, updated_at = ? WHERE id = ?',
      [args.enabled ? 1 : 0, new Date().toISOString(), args.id]
    );
  });

  // ── 日志 ──

  /** 获取日志（支持时间范围、状态、规则筛选） */
  ipcMain.handle('heartbeat:get-logs', async (_event, args?: { rule_id?: string; status?: string; start_date?: string; end_date?: string; page?: number; page_size?: number }) => {
    const page = args?.page || 1;
    const pageSize = args?.page_size || 20;
    const offset = (page - 1) * pageSize;

    let sql = 'SELECT * FROM heartbeat_logs WHERE archived = 0';
    const params: any[] = [];

    if (args?.rule_id) {
      sql += ' AND rule_id = ?';
      params.push(args.rule_id);
    }
    if (args?.status) {
      sql += ' AND status = ?';
      params.push(args.status);
    }
    // 时间范围筛选
    if (args?.start_date) {
      sql += ' AND created_at >= ?';
      params.push(args.start_date);
    }
    if (args?.end_date) {
      sql += ' AND created_at <= ?';
      params.push(args.end_date);
    }

    sql += ' ORDER BY created_at DESC LIMIT ? OFFSET ?';
    params.push(pageSize, offset);

    const rows = await dbAll(db, sql, params);
    // 转换数据库字段名为前端 camelCase 格式
    return rows.map((row: any) => ({
      id: row.id,
      ruleId: row.rule_id,
      ruleName: row.rule_name,
      thinking: row.thinking,
      status: row.status,
      skipReason: row.skip_reason,
      durationMs: row.duration_ms,
      model: row.model,
      tokenUsage: row.token_usage ? JSON.parse(row.token_usage) : undefined,
      createdAt: row.created_at,
      archived: row.archived,
      feedbackScore: row.feedback_score ?? null,
    }));
  });

  /** 归档日志（三层策略：7天压缩 → 30天删除） */
  ipcMain.handle('heartbeat:archive-logs', async () => {
    const sevenDaysAgo = new Date(Date.now() - 7 * 86400_000).toISOString();
    const thirtyDaysAgo = new Date(Date.now() - 30 * 86400_000).toISOString();

    // 先统计待处理数量，用于前端反馈
    const toArchive = await dbGet<{ cnt: number } | null>(db,
      'SELECT COUNT(*) AS cnt FROM heartbeat_logs WHERE created_at < ? AND archived = 0',
      [sevenDaysAgo]
    );
    const toDelete = await dbGet<{ cnt: number } | null>(db,
      'SELECT COUNT(*) AS cnt FROM heartbeat_logs WHERE created_at < ?',
      [thirtyDaysAgo]
    );

    // 第一步：7天前的日志压缩 thinking 内容，标记 archived=1（温数据）
    await dbRun(db,
      `UPDATE heartbeat_logs
       SET thinking = SUBSTR(thinking, 1, 200), archived = 1
       WHERE created_at < ? AND archived = 0`,
      [sevenDaysAgo]
    );

    // 第二步：30天前的日志直接删除（冷数据）
    await dbRun(db,
      'DELETE FROM heartbeat_logs WHERE created_at < ?',
      [thirtyDaysAgo]
    );

    return {
      success: true,
      archived: toArchive?.cnt ?? 0,
      deleted: toDelete?.cnt ?? 0,
    };
  });

  /** 清理已归档日志（删除所有 archived=1 的日志记录，释放空间） */
  ipcMain.handle('heartbeat:cleanup-archived-logs', async () => {
    const row = await dbGet<{ cnt: number } | null>(db,
      'SELECT COUNT(*) AS cnt FROM heartbeat_logs WHERE archived = 1'
    );
    const count = row?.cnt ?? 0;
    await dbRun(db, 'DELETE FROM heartbeat_logs WHERE archived = 1');
    console.log(`[Heartbeat] Cleaned up ${count} archived logs`);
    return { success: true, deleted: count };
  });

  /** 归档单条日志（标记 archived=1 并压缩 thinking） */
  ipcMain.handle('heartbeat:archive-log', async (_event, args: { id: string }) => {
    await dbRun(db,
      `UPDATE heartbeat_logs
       SET thinking = SUBSTR(thinking, 1, 200), archived = 1
       WHERE id = ?`,
      [args.id]
    );
    return { success: true };
  });

  /** 删除单条日志 */
  ipcMain.handle('heartbeat:delete-log', async (_event, args: { id: string }) => {
    await dbRun(db, 'DELETE FROM heartbeat_logs WHERE id = ?', [args.id]);
    return { success: true };
  });

  // ── 效果反馈 ──

  /** 更新规则级效果反馈文本 */
  ipcMain.handle('heartbeat:update-rule-feedback', async (_event, args: { id: string; feedbackText: string }) => {
    await dbRun(db,
      'UPDATE heartbeat_rules SET feedback_text = ?, updated_at = ? WHERE id = ?',
      [args.feedbackText ?? '', new Date().toISOString(), args.id]
    );
  });

  /** 更新日志级轻量标记（1=有帮助, -1=无帮助, 0=取消标记） */
  ipcMain.handle('heartbeat:update-log-feedback', async (_event, args: { logId: string; score: number }) => {
    // score=0 表示取消标记，存储为 NULL
    const dbScore = args.score === 0 ? null : args.score;
    await dbRun(db,
      'UPDATE heartbeat_logs SET feedback_score = ? WHERE id = ?',
      [dbScore, args.logId]
    );
  });

  // ── 手动触发 ──

  /** 手动触发一次心跳 */
  ipcMain.handle('heartbeat:trigger-manual', async (_event, args: { ruleId: string }) => {
    const row = await dbGet<any>(db, 'SELECT * FROM heartbeat_rules WHERE id = ?', [args.ruleId]);
    if (!row) throw new Error('规则不存在');
    const rule = rowToRule(row);
    await executeHeartbeat(db, rule);
  });

  // ── 心智模型 ──

  /** 获取心智模型 */
  ipcMain.handle('heartbeat:get-mental-model', async (_event, args: { ruleId: string }) => {
    return getMentalModel(db, args.ruleId);
  });

  /** 重置心智模型 */
  ipcMain.handle('heartbeat:reset-mental-model', async (_event, args: { ruleId: string }) => {
    const model = createEmptyMentalModel(args.ruleId);
    await saveMentalModel(db, model);
  });

  /** 手动触发心智迭代 */
  ipcMain.handle('heartbeat:trigger-mental-iteration', async (_event, args: { ruleId: string }) => {
    const row = await dbGet<any>(db, 'SELECT * FROM heartbeat_rules WHERE id = ?', [args.ruleId]);
    if (!row) throw new Error('规则不存在');
    const rule = rowToRule(row);
    if (!rule.mentalUnit.enabled) throw new Error('该规则未启用心智模型');

    const model = await getMentalModel(db, args.ruleId);
    await performMentalIteration(db, rule, model);
    // 返回迭代后的模型
    return getMentalModel(db, args.ruleId);
  });

  // ── 模板 ──

  /** 获取预置模板列表 */
  ipcMain.handle('heartbeat:get-templates', async () => {
    return HEARTBEAT_TEMPLATES;
  });

  // ── 模型列表 ──

  /** 获取可用模型列表 */
  ipcMain.handle('heartbeat:get-models', async () => {
    const provider = await dbGet<any>(db, 'SELECT * FROM llm_providers WHERE is_active = 1 LIMIT 1');
    if (!provider) return { provider_id: null, provider_name: null, models: [] };

    let models: string[] = [];
    try {
      models = JSON.parse(provider.models || '[]');
    } catch { /* ignore */ }

    return {
      provider_id: provider.id,
      provider_name: provider.name,
      models,
    };
  });

  // 启动调度器（如果全局已启用）
  const globalSetting = await dbGet<{ value: string } | null>(db,
    "SELECT value FROM heartbeat_settings WHERE key = 'globally_enabled'"
  );
  if (globalSetting?.value === '1') {
    startHeartbeatScheduler(db);
  }
}
