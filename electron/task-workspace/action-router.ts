/**
 * Action Router — 交互动作路由
 *
 * 路由用户的交互动作到 Agent Runner：
 * 1. 按钮点击（HITL 按钮组）→ 生成下一帧（或标记任务完成）
 * 2. 文本指令输入 → 生成下一帧
 * 3. 重新生成当前帧 → rebuildCurrentFrame
 *
 * 特殊动作处理：
 * - actionId 为 'finish' 或 'task_complete' 时，标记任务完成并通知渲染进程，
 *   不走 Agent Loop 生成新帧（符合设计文档 6.5 节）
 */

import { BrowserWindow } from 'electron';
import type { Frame } from './types';
import type { TaskWorkspaceAgentRunner } from './agent-runner';
import type { FrameManager } from './frame-manager';
import type { TaskManager } from './task-manager';

/** 视为"任务完成"的动作 ID */
const TASK_COMPLETE_ACTIONS = new Set(['finish', 'task_complete']);

export class ActionRouter {
  constructor(
    private runner: TaskWorkspaceAgentRunner,
    private frameManager: FrameManager,
    private taskManager: TaskManager,
  ) {}

  /**
   * 处理按钮点击
   */
  async handleButtonClick(taskId: string, frameId: string, actionId: string, preferredModel?: string): Promise<Frame | null> {
    const frame = await this.frameManager.getFrame(frameId);
    if (!frame) {
      throw new Error(`帧不存在: ${frameId}`);
    }

    const action = frame.actions.find(a => a.id === actionId);
    if (!action) {
      throw new Error(`动作不存在: ${actionId}`);
    }

    // 特殊动作：任务完成 — 标记完成并通知，不走 Agent Loop
    if (TASK_COMPLETE_ACTIONS.has(actionId)) {
      await this.taskManager.updateStatus(taskId, 'completed');
      this.notifyTaskCompleted(taskId);
      return null;
    }

    // 构造结构化触发消息，提供帧上下文帮助 Agent 理解用户意图
    const triggerMessage = `[用户操作] 在第 ${frame.index} 帧中点击了「${action.label}」按钮\n` +
      `当前帧标题: ${frame.title}\n` +
      `请根据此操作生成下一帧。`;

    return await this.runner.run({
      taskId,
      triggerMessage,
      triggerType: 'button',
      currentFrameContext: frame,
      preferredModel,
    });
  }

  /**
   * 处理文本指令输入
   */
  async handleTextInput(taskId: string, text: string, preferredModel?: string): Promise<Frame | null> {
    const latestFrame = await this.frameManager.getLatestFrame(taskId);

    return await this.runner.run({
      taskId,
      triggerMessage: text,
      triggerType: 'text_input',
      currentFrameContext: latestFrame ?? undefined,
      preferredModel,
    });
  }

  /**
   * 处理"重新生成当前帧"请求
   */
  async rebuildFrame(taskId: string, preferredModel?: string): Promise<Frame | null> {
    return await this.runner.rebuildCurrentFrame(taskId, preferredModel);
  }

  /**
   * 通知渲染进程任务已完成
   */
  private notifyTaskCompleted(taskId: string): void {
    const windows = BrowserWindow.getAllWindows();
    for (const win of windows) {
      if (!win.isDestroyed()) {
        win.webContents.send('task-workspace:task-completed', { taskId });
      }
    }
  }
}
