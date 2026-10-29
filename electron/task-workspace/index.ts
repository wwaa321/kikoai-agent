/**
 * Task Workspace Service — 主入口
 *
 * 职责：
 * 1. 实例化 TaskManager / FrameManager / StateManager / AgentRunner / ActionRouter
 * 2. 注册 IPC handlers，供渲染进程调用
 * 3. 帧生成后通过 IPC 事件通知渲染进程
 *
 * 调用方式：在 main.ts 的 app.whenReady 中调用 initTaskWorkspace(db)
 */

import type sqlite3 from 'sqlite3';
import { ipcMain, BrowserWindow } from 'electron';
import { TaskManager } from './task-manager';
import { FrameManager } from './frame-manager';
import { StateManager } from './state-manager';
import { TaskWorkspaceAgentRunner } from './agent-runner';
import { ActionRouter } from './action-router';
import { exportTaskToPdf } from './export-service';
import type { TaskStatus } from './types';

/** 单例引用 */
let taskManager: TaskManager | null = null;
let frameManager: FrameManager | null = null;
let stateManager: StateManager | null = null;
let runner: TaskWorkspaceAgentRunner | null = null;
let actionRouter: ActionRouter | null = null;

/**
 * 初始化 Task Workspace 服务
 *
 * 在 main.ts 的 app.whenReady 中调用。
 * 幂等：重复调用不会重复初始化。
 */
export async function initTaskWorkspace(db: sqlite3.Database): Promise<void> {
  if (taskManager) {
    console.log('[TaskWorkspace] Already initialized, skip');
    return;
  }

  // 实例化各模块
  stateManager = new StateManager(db);
  taskManager = new TaskManager(db, stateManager);
  frameManager = new FrameManager(db);
  runner = new TaskWorkspaceAgentRunner(db, taskManager, frameManager, stateManager);
  actionRouter = new ActionRouter(runner, frameManager, taskManager);

  // 注册 IPC handlers
  registerIpcHandlers(db);

  console.log('[TaskWorkspace] Initialized');
}

/**
 * 注册所有 IPC handlers
 */
function registerIpcHandlers(db: sqlite3.Database): void {
  // ── 任务管理 ──

  /** 列出任务 */
  ipcMain.handle('task-workspace:list-tasks', async (_event, args?: { status?: TaskStatus }) => {
    return await taskManager!.listTasks(args?.status);
  });

  /** 获取单个任务 */
  ipcMain.handle('task-workspace:get-task', async (_event, taskId: string) => {
    return await taskManager!.getTask(taskId);
  });

  /** 创建任务并异步生成第一帧（立即返回，Agent 进度经 agent-progress 事件实时推送） */
  ipcMain.handle('task-workspace:create-task', async (_event, args: { title: string; description: string; preferredModel?: string }) => {
    const task = await taskManager!.createTask(args.title, args.description);

    // ★ 反馈链修复：不 await Agent 执行（fire-and-forget）。
    // 此前 await 会导致 createTask IPC 阻塞至第一帧完全生成，
    // 前端 overlay 挂几十秒、TaskWorkbench 在 Agent 结束后才挂载，
    // 强制展开面板与实时进度全部失效（面板被回放的 finished 事件唤醒，毫无意义）。
    // 错误经 catch 记录，防止 unhandled rejection；失败场景由
    // frame-error 事件通知渲染进程。
    runner!.run({
      taskId: task.id,
      triggerMessage: args.description,
      triggerType: 'task_init',
      preferredModel: args.preferredModel,
    }).catch((err) => {
      console.error('[TaskWorkspace] 首帧生成失败:', err);
    });

    // 立即返回任务（此时 Agent 刚启动，前端挂载后可实时观察其工作）
    return await taskManager!.getTask(task.id);
  });

  /** 删除任务 */
  ipcMain.handle('task-workspace:delete-task', async (_event, taskId: string) => {
    await taskManager!.deleteTask(taskId);
    // 同步清理 Agent 进度缓冲，防止 Map 随任务删除残留增长
    runner!.clearProgressBuffer(taskId);
    return { success: true };
  });

  /** 归档任务 */
  ipcMain.handle('task-workspace:archive-task', async (_event, taskId: string) => {
    await taskManager!.updateStatus(taskId, 'archived');
    return { success: true };
  });

  /** 标记任务完成（同时通知渲染进程，与 action-router 的 TASK_COMPLETE_ACTIONS 路径对齐） */
  ipcMain.handle('task-workspace:complete-task', async (_event, taskId: string) => {
    await taskManager!.updateStatus(taskId, 'completed');
    // 通知渲染进程任务已完成，触发前端 onTaskCompleted 回调
    const windows = BrowserWindow.getAllWindows();
    for (const win of windows) {
      if (!win.isDestroyed()) {
        win.webContents.send('task-workspace:task-completed', { taskId });
      }
    }
    return { success: true };
  });

  // ── 帧管理 ──

  /** 获取任务的所有帧 */
  ipcMain.handle('task-workspace:get-frames', async (_event, taskId: string) => {
    return await frameManager!.listFrames(taskId);
  });

  /** 获取单个帧 */
  ipcMain.handle('task-workspace:get-frame', async (_event, frameId: string) => {
    return await frameManager!.getFrame(frameId);
  });

  // ── 任务状态 ──

  /** 获取任务状态 */
  ipcMain.handle('task-workspace:get-state', async (_event, taskId: string) => {
    return await stateManager!.getState(taskId);
  });

  // ── 交互 ──

  /** 按钮点击 */
  ipcMain.handle('task-workspace:click-action', async (_event, args: { taskId: string; frameId: string; actionId: string; preferredModel?: string }) => {
    return await actionRouter!.handleButtonClick(args.taskId, args.frameId, args.actionId, args.preferredModel);
  });

  /** 文本指令输入 */
  ipcMain.handle('task-workspace:send-command', async (_event, args: { taskId: string; text: string; preferredModel?: string }) => {
    return await actionRouter!.handleTextInput(args.taskId, args.text, args.preferredModel);
  });

  /** 重新生成当前帧 */
  ipcMain.handle('task-workspace:rebuild-frame', async (_event, args: { taskId: string; preferredModel?: string }) => {
    return await actionRouter!.rebuildFrame(args.taskId, args.preferredModel);
  });

  // ── Provider 信息 ──

  /** 获取任务的 Agent 进度事件历史（挂载时先拉取再订阅，消除订阅时机竞态） */
  ipcMain.handle('task-workspace:get-agent-progress', (_event, taskId: string) => {
    return runner!.getAgentProgress(taskId);
  });

  /** 获取当前活跃 Provider 的 ID 和模型列表（供渲染进程读取 localStorage 中的选中模型） */
  ipcMain.handle('task-workspace:get-active-provider', async () => {
    return await new Promise((resolve, reject) => {
      db.get('SELECT id, models FROM llm_providers WHERE is_active = 1 LIMIT 1', (err, row: any) => {
        if (err) reject(err);
        else resolve(row ? { id: row.id, models: row.models } : null);
      });
    });
  });

  // ── 导出 ──

  /**
   * 导出任务为 PDF（离屏渲染 + printToPDF）
   *
   * 数据依赖注入给导出服务，避免其直接持有 manager 单例；
   * ownerWindow 取触发导出的窗口，保证保存对话框归属正确。
   */
  ipcMain.handle('task-workspace:export-pdf', async (event, args: { taskId: string }) => {
    return await exportTaskToPdf(
      BrowserWindow.fromWebContents(event.sender),
      args.taskId,
      {
        getTask: (id) => taskManager!.getTask(id),
        getFrames: (id) => frameManager!.listFrames(id),
      },
    );
  });

  // ── 事件监听 ──

  /** 帧渲染完成事件（通过 BrowserWindow.send 推送） */
  // 在 agent-runner.ts 中通过 win.webContents.send('task-workspace:frame-rendered', ...) 推送
}

/**
 * 获取 StateManager 实例（供外部模块使用）
 */
export function getStateManager(): StateManager {
  if (!stateManager) {
    throw new Error('[TaskWorkspace] StateManager not initialized, call initTaskWorkspace first');
  }
  return stateManager;
}
