/**
 * Agent 状态总线（P0）
 *
 * 背景：
 * 当前各模块向渲染进程推送状态时口径不一：
 * - llm.ts 用 `event.sender.send` / `sender.send`，只发给「发起请求的那个窗口」；
 * - heartbeat-service / scheduler-service 用 `BrowserWindow.getAllWindows()[0]`，
 *   默认列表第 0 个就是主窗口。
 * 一旦新增 mini 常驻窗口，这两种写法都送不到 mini：
 * 单播只认发起者，`[0]` 又不可靠。故把「与窗口无关的状态事件」收敛到本模块。
 *
 * 边界（很重要，别拿它转发流式数据）：
 * - 适合广播：system-state-update / emotion-update / heartbeat:* / scheduler:task-executed /
 *   handoff:new 等「谁在跑都一样」的状态与通知；
 * - 不适合广播：llm-chunk / llm-done / context-usage / agent-status，
 *   这些与具体对话窗口绑定，广播会把对话流串到其他窗口。
 *
 * 本模块只依赖 electron，不反向依赖业务模块，避免循环依赖。
 */

import { BrowserWindow, ipcMain } from 'electron';

/** Agent 活动类型：与 agent-lock.ts 的优先级分类保持一致 */
export type AgentActivity = 'idle' | 'conversation' | 'heartbeat' | 'scheduler' | 'task';

/** 系统表情状态（与 src/store/expression.ts 的 SystemState 对齐） */
export type SystemState = 'idle' | 'thinking' | 'speaking' | 'listening' | 'loading' | 'sleeping';

/**
 * 聚合状态快照：mini 窗口与仪表盘只需读这一个对象，
 * 不必分别订阅 heartbeat / scheduler / llm 三套事件。
 */
export interface AgentState {
  /** 当前谁在占用 Agent */
  activity: AgentActivity;
  /** 细粒度阶段：idle / thinking / speaking / sleeping / executing ... */
  phase: string;
  /** 人类可读状态词，直接用于 mini 状态行 */
  label: string;
  /** 补充说明（当前规则名、工具名、任务名等），可为空 */
  detail: string;
  /** 进入当前状态的时间戳（activity 或 phase 变化时重置） */
  since: number;
  /** 最近一次更新（含同状态内的 detail 变化） */
  updatedAt: number;
}

/** 默认快照：应用启动完成、无任何任务在跑 */
const initialState: AgentState = {
  activity: 'idle',
  phase: 'idle',
  label: '待命中',
  detail: '',
  since: Date.now(),
  updatedAt: Date.now(),
};

let agentState: AgentState = { ...initialState };

/**
 * 向所有存活窗口广播一个事件
 *
 * 与 `getAllWindows()[0]` 的差别：逐个遍历并跳过已销毁窗口，
 * 既保证主窗口照常收到（行为与旧版一致），也让后续新增的窗口自动纳入。
 *
 * 注意：调用方必须先确认该事件与窗口无关，见文件头边界说明。
 */
export function broadcastToAllWindows(channel: string, payload?: unknown): void {
  try {
    for (const win of BrowserWindow.getAllWindows()) {
      // 窗口可能正处于关闭流程，此时 webContents 已不可用
      if (win.isDestroyed() || win.webContents.isDestroyed()) continue;
      try {
        win.webContents.send(channel, payload);
      } catch (err: any) {
        // 单个窗口发送失败不应影响其余窗口
        console.warn(`[AgentStatusBus] 广播 ${channel} 到窗口失败:`, err?.message || err);
      }
    }
  } catch (err: any) {
    console.error('[AgentStatusBus] 广播失败:', err?.message || err);
  }
}

/**
 * 更新聚合状态并按需广播 `agent:state`
 *
 * - activity / phase 发生变化时重置 since；
 * - 仅 detail / label 变化时不重置 since（否则同一心跳里的文案更新会让计时反复归零）；
 * - 无实际变化则不广播，避免高频空转。
 */
export function setAgentState(patch: Partial<Omit<AgentState, 'since' | 'updatedAt'>>): AgentState {
  try {
    const now = Date.now();
    const next: AgentState = { ...agentState, ...patch };

    const statusChanged = next.activity !== agentState.activity || next.phase !== agentState.phase;
    if (statusChanged) next.since = now;
    next.updatedAt = now;

    const changed =
      statusChanged ||
      next.label !== agentState.label ||
      next.detail !== agentState.detail ||
      next.activity !== agentState.activity;

    agentState = next;
    if (changed) {
      broadcastToAllWindows('agent:state', agentState);
    }
    return agentState;
  } catch (err: any) {
    // 状态总线自身异常不能拖垮业务调用方（llm / heartbeat 都会调用它）
    console.error('[AgentStatusBus] 更新状态失败:', err?.message || err);
    return agentState;
  }
}

/** 读取当前快照（IPC 初始快照与新窗口挂载时使用） */
export function getAgentState(): AgentState {
  return agentState;
}

/**
 * 系统表情状态专用入口
 *
 * 同时做两件事：
 * 1. 广播 `system-state-update`——保持既有通道名与 payload 结构不变，
 *    侧栏表情区与 ChatWindow 现有监听逻辑无需改动；
 * 2. 同步聚合状态，供 mini 窗口读取。
 */
export function setSystemState(state: SystemState): void {
  broadcastToAllWindows('system-state-update', { state, timestamp: Date.now() });

  // 表情状态到聚合状态的映射：对话执行中统一记 conversation
  if (state === 'thinking' || state === 'speaking') {
    setAgentState({ activity: 'conversation', phase: state, label: state === 'thinking' ? '思考中' : '回应中' });
  } else if (state === 'idle') {
    setAgentState({ activity: 'idle', phase: 'idle', label: '待命中', detail: '' });
  } else {
    // listening / loading / sleeping：仅同步 phase，不改变 activity 归属
    setAgentState({ phase: state });
  }
}

/**
 * 注册状态总线 IPC
 *
 * 必须在 app.whenReady 内调用一次；重复调用会因 handler 冲突报错，
 * 故本函数只由 main.ts 单点调用。
 */
export function registerAgentStatusHandlers(): void {
  try {
    ipcMain.handle('agent:get-state', () => {
      try {
        return { success: true, data: getAgentState() };
      } catch (err: any) {
        return { success: false, error: err?.message || String(err) };
      }
    });
  } catch (err: any) {
    console.error('[AgentStatusBus] 注册 IPC 失败:', err?.message || err);
  }
}
