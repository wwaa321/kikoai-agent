import { ipcMain, BrowserWindow, Notification, app } from 'electron';
import type sqlite3 from 'sqlite3';
import { focusOrCreateMainWindow } from '../window-activation';
import { randomUUID } from 'crypto';
import OpenAI from 'openai';
import path from 'path';
import { dynamicToolRegistry } from '../toolbox-service';
import { getMemoryService } from '../memory-service';
import { resolveAgentMaxTokens } from '../llm';
// P0 状态总线：定时任务通知改为广播，mini 窗口也能收到
// P0/P2 状态总线：通知改为广播（mini 也能收到），执行期间同步聚合状态
import { broadcastToAllWindows, setAgentState } from '../agent-status-bus';

let schedulerInterval: ReturnType<typeof setInterval> | null = null;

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

/** 计算下次执行时间 */
function computeNextRunAt(frequency: string, from?: Date): Date {
  const base = from || new Date();
  switch (frequency) {
    case 'once':
      return base;
    case 'hourly':
      return new Date(base.getTime() + 3600_000);
    case 'daily':
      return new Date(base.getTime() + 86400_000);
    case 'weekly':
      return new Date(base.getTime() + 7 * 86400_000);
    case 'monthly': {
      const d = new Date(base);
      d.setMonth(d.getMonth() + 1);
      return d;
    }
    default:
      return new Date(base.getTime() + 86400_000);
  }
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
    console.error('[Scheduler] Notification failed:', e);
  }

  // 同时通过 IPC 通知所有窗口（原为只发首个窗口，加 mini 后会漏发）
  broadcastToAllWindows('scheduler:task-executed', { title, message });
}

/** 执行单个到期任务 */
async function executeTask(db: sqlite3.Database, task: any): Promise<void> {
  const logId = randomUUID();
  const now = new Date().toISOString();
  const startTime = Date.now();

  // 创建日志记录
  await dbRun(db,
    `INSERT INTO scheduled_task_logs (id, task_id, task_title, status, model, started_at, created_at)
     VALUES (?, ?, ?, 'running', ?, ?, ?)`,
    [logId, task.id, task.title, task.model || 'default', now, now]
  );

  try {
    // 读取激活人格
    const profile = await dbGet<any>(db,
      'SELECT * FROM personality_profiles WHERE is_active = 1 LIMIT 1'
    );

    // 读取指定 Provider 或默认 Provider
    const provider = task.provider_id
      ? await dbGet<any>(db, 'SELECT * FROM llm_providers WHERE id = ?', [task.provider_id])
      : await dbGet<any>(db, 'SELECT * FROM llm_providers WHERE is_active = 1 LIMIT 1');

    if (!provider) {
      throw new Error('未找到可用的模型服务商');
    }

    // 创建 OpenAI Client
    const client = new OpenAI({
      apiKey: provider.api_key,
      baseURL: provider.base_url,
    });

    // 构建 messages
    const messages: any[] = [];
    if (profile?.system_prompt) {
      messages.push({ role: 'system', content: profile.system_prompt });
    }
    messages.push({ role: 'user', content: task.instruction });

    // 注入 Agent 工具使用引导，确保 LLM 在任务执行中正确调用工具
    const agentSystemSuffix = `\n\n你是一个智能助手，可以使用工具来帮助用户完成任务。当需要获取信息或执行操作时，请主动使用合适的工具。请用中文回答。`;
    if (messages.length > 0 && messages[0].role === 'system') {
      messages[0].content += agentSystemSuffix;
    } else {
      messages.unshift({ role: 'system', content: agentSystemSuffix.trim() });
    }

    // 注入记忆上下文，让 Agent 在任务执行中访问长期记忆
    try {
      const memService = getMemoryService();
      if (memService) {
        const enabledRow = await new Promise<{ enabled: number } | null>((resolve, reject) => {
          db.get('SELECT enabled FROM plugins WHERE id = ?', ['memory'], (err: any, row: any) => {
            if (err) reject(err);
            else resolve(row || null);
          });
        });
        if (enabledRow?.enabled) {
          const memoryPrompt = await memService.buildMemoryPrompt(task.instruction);
          if (memoryPrompt) {
            if (messages.length > 0 && messages[0].role === 'system') {
              messages[0].content += '\n\n' + memoryPrompt;
            } else {
              messages.unshift({ role: 'system', content: memoryPrompt });
            }
          }
        }
      }
    } catch (memErr) {
      // 记忆上下文注入失败不影响任务执行主流程
      console.error('[Scheduler] Failed to inject memory context:', memErr);
    }

    // 确定模型
    let model = task.model;
    if (!model) {
      try {
        const list = JSON.parse(provider.models || '[]');
        if (Array.isArray(list) && list.length > 0) {
          model = list[0];
        }
      } catch { /* ignore */ }
    }
    if (!model) model = 'gpt-4o-mini';

    // 获取工具定义
    const toolDefinitions = dynamicToolRegistry.getAvailableToolDefinitions();

    // 执行 Agent Loop（独立会话，不发送 IPC 事件）
    const settings = {
      temperature: profile?.temperature ?? 0.7,
      max_tokens: profile?.max_tokens ?? 2000,
    };

    let result = '';
    const currentMessages = [...messages];
    // 定时任务常需多步工具编排（查数据→处理→写回→通知），原 15 轮偏紧且到顶无收尾，
    // 会静默落盘一条 success + 空结果的日志，表现为「任务没完成」
    const MAX_ITERATIONS = 40;
    let exhausted = true;

    for (let i = 0; i < MAX_ITERATIONS; i++) {
      const response = await client.chat.completions.create({
        model,
        messages: currentMessages,
        tools: toolDefinitions,
        tool_choice: 'auto',
        temperature: settings.temperature,
        // Agent 路径：max_tokens 兜底 ≥8192（人格 max_tokens=0 表示不限），防止工具参数 JSON 被截断
        max_tokens: resolveAgentMaxTokens(settings.max_tokens),
      });

      const choice = response.choices[0];
      if (!choice) throw new Error('LLM 未返回有效响应');

      const assistantMessage = choice.message;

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
        try {
          const args = JSON.parse(call.function.arguments);
          const execResult = await dynamicToolRegistry.executeTool(call.function.name, args, db);
          toolResult = execResult || `未知工具: ${call.function.name}`;
        } catch (err: any) {
          toolResult = `工具执行失败: ${err.message}`;
        }
        currentMessages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: toolResult,
        });
      }
    }

    // 达到轮次上限仍未产出最终文本：补一轮「禁止调用工具」的收尾请求，
    // 让模型总结已做/未做，避免任务被截断后只留一条空成功日志
    let truncatedReason: string | null = null;
    if (exhausted) {
      truncatedReason = `达到最大工具轮次（${MAX_ITERATIONS}），任务可能未完成`;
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
          temperature: settings.temperature,
          max_tokens: resolveAgentMaxTokens(settings.max_tokens),
        });
        result = result || (wrapUp.choices[0]?.message?.content || '');
      } catch (wrapErr: any) {
        console.error('[Scheduler] 收尾总结调用失败:', wrapErr?.message || wrapErr);
      }
    }

    // 更新日志：达上限记 failed 并写明原因（result 保留收尾总结，便于用户看到进度）
    const durationMs = Date.now() - startTime;
    await dbRun(db,
      `UPDATE scheduled_task_logs SET status = ?, result = ?, error = ?, completed_at = ?, duration_ms = ? WHERE id = ?`,
      [
        truncatedReason ? 'failed' : 'success',
        result,
        truncatedReason,
        new Date().toISOString(),
        durationMs,
        logId,
      ]
    );

    // 更新任务状态
    if (task.frequency === 'once') {
      await dbRun(db,
        `UPDATE scheduled_tasks SET last_run_at = ?, is_enabled = 0, updated_at = ? WHERE id = ?`,
        [new Date().toISOString(), new Date().toISOString(), task.id]
      );
    } else {
      const nextRun = computeNextRunAt(task.frequency);
      await dbRun(db,
        `UPDATE scheduled_tasks SET last_run_at = ?, next_run_at = ?, updated_at = ? WHERE id = ?`,
        [new Date().toISOString(), nextRun.toISOString(), new Date().toISOString(), task.id]
      );
    }

    // 通知区分「完成」与「未跑完」，避免把截断结果当成成功告知用户
    if (truncatedReason) {
      sendNotification('定时任务未完成', `「${task.title}」${truncatedReason}`);
    } else {
      sendNotification('定时任务完成', `「${task.title}」执行成功`);
    }

  } catch (err: any) {
    // 更新日志 (status = failed)
    const durationMs = Date.now() - startTime;
    await dbRun(db,
      `UPDATE scheduled_task_logs SET status = 'failed', error = ?, completed_at = ?, duration_ms = ? WHERE id = ?`,
      [err.message, new Date().toISOString(), durationMs, logId]
    );

    // 更新任务状态（失败也继续调度）
    if (task.frequency !== 'once') {
      const nextRun = computeNextRunAt(task.frequency);
      await dbRun(db,
        `UPDATE scheduled_tasks SET next_run_at = ?, updated_at = ? WHERE id = ?`,
        [nextRun.toISOString(), new Date().toISOString(), task.id]
      );
    } else {
      await dbRun(db,
        `UPDATE scheduled_tasks SET is_enabled = 0, updated_at = ? WHERE id = ?`,
        [new Date().toISOString(), task.id]
      );
    }

    sendNotification('定时任务失败', `「${task.title}」执行失败: ${err.message}`);
  }
}

/** 启动定时检查器 */
function startScheduler(db: sqlite3.Database) {
  if (schedulerInterval) clearInterval(schedulerInterval);

  const CHECK_INTERVAL = 30_000;

  const check = async () => {
    try {
      const now = new Date().toISOString();
      const tasks = await dbAll<any>(db,
        `SELECT * FROM scheduled_tasks WHERE is_enabled = 1 AND next_run_at <= ?`,
        [now]
      );

      for (const task of tasks) {
        // 立即推进 next_run_at，防止长时间执行期间被下次轮询重复拾取（并发锁）
        const nextRun = computeNextRunAt(task.frequency);
        await dbRun(db,
          `UPDATE scheduled_tasks SET next_run_at = ?, updated_at = ? WHERE id = ?`,
          [nextRun.toISOString(), new Date().toISOString(), task.id]
        );
        // 执行期间把状态同步给聚合状态（mini 状态行据此显示"定时任务执行中"）
        setAgentState({
          activity: 'scheduler',
          phase: 'executing',
          label: '定时任务执行中',
          detail: String(task.title || ''),
        });
        try {
          await executeTask(db, task);
        } finally {
          // 无论成败都复位，避免 mini 一直停在"执行中"
          setAgentState({ activity: 'idle', phase: 'idle', label: '待命中', detail: '' });
        }
      }
    } catch (err) {
      console.error('[Scheduler] Check failed:', err);
    }
  };

  check();
  schedulerInterval = setInterval(check, CHECK_INTERVAL);
}

/** 注册所有 IPC Handlers */
export function registerSchedulerHandlers(db: sqlite3.Database) {
  // 初始化数据库表
  db.exec(`
    CREATE TABLE IF NOT EXISTS scheduled_tasks (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      instruction TEXT NOT NULL,
      model TEXT,
      provider_id TEXT,
      frequency TEXT NOT NULL DEFAULT 'once',
      cron_expr TEXT,
      next_run_at TEXT NOT NULL,
      last_run_at TEXT,
      is_enabled INTEGER DEFAULT 1,
      created_at TEXT,
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS scheduled_task_logs (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      task_title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      model TEXT,
      result TEXT,
      error TEXT,
      started_at TEXT,
      completed_at TEXT,
      duration_ms INTEGER,
      created_at TEXT
    );
  `);

  // 创建任务
  ipcMain.handle('scheduler:create-task', async (_event, args) => {
    const id = randomUUID();
    const now = new Date().toISOString();
    await dbRun(db,
      `INSERT INTO scheduled_tasks (id, title, instruction, model, provider_id, frequency, cron_expr, next_run_at, is_enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      [id, args.title, args.instruction, args.model || null, args.provider_id || null,
       args.frequency, args.cron_expr || null, args.next_run_at, now, now]
    );
    return { id };
  });

  // 更新任务
  ipcMain.handle('scheduler:update-task', async (_event, args) => {
    const allowedFields = ['title', 'instruction', 'model', 'provider_id', 'frequency', 'cron_expr', 'next_run_at', 'is_enabled'];
    const updates: string[] = [];
    const values: any[] = [];

    for (const [key, value] of Object.entries(args)) {
      if (key === 'id') continue;
      if (allowedFields.includes(key)) {
        updates.push(`${key} = ?`);
        values.push(value);
      }
    }

    if (updates.length === 0) return;

    updates.push('updated_at = ?');
    values.push(new Date().toISOString());
    values.push(args.id);

    await dbRun(db, `UPDATE scheduled_tasks SET ${updates.join(', ')} WHERE id = ?`, values);
  });

  // 删除任务
  ipcMain.handle('scheduler:delete-task', async (_event, args: { id: string }) => {
    await dbRun(db, `DELETE FROM scheduled_tasks WHERE id = ?`, [args.id]);
    await dbRun(db, `DELETE FROM scheduled_task_logs WHERE task_id = ?`, [args.id]);
  });

  // 列出所有任务
  ipcMain.handle('scheduler:list-tasks', async () => {
    return dbAll(db, `SELECT * FROM scheduled_tasks ORDER BY created_at DESC`);
  });

  // 切换任务启用状态
  ipcMain.handle('scheduler:toggle-task', async (_event, args: { id: string; enabled: boolean }) => {
    await dbRun(db,
      `UPDATE scheduled_tasks SET is_enabled = ?, updated_at = ? WHERE id = ?`,
      [args.enabled ? 1 : 0, new Date().toISOString(), args.id]
    );
  });

  // 列出任务日志
  ipcMain.handle('scheduler:list-logs', async (_event, args?: { status?: string; keyword?: string; task_id?: string }) => {
    let sql = `SELECT * FROM scheduled_task_logs WHERE 1=1`;
    const params: any[] = [];

    if (args?.status) {
      sql += ` AND status = ?`;
      params.push(args.status);
    }
    if (args?.keyword) {
      sql += ` AND task_title LIKE ?`;
      params.push(`%${args.keyword}%`);
    }
    if (args?.task_id) {
      sql += ` AND task_id = ?`;
      params.push(args.task_id);
    }

    sql += ` ORDER BY created_at DESC LIMIT 200`;
    return dbAll(db, sql, params);
  });

  // 获取单条日志详情
  ipcMain.handle('scheduler:get-log', async (_event, args: { id: string }) => {
    return dbGet(db, `SELECT * FROM scheduled_task_logs WHERE id = ?`, [args.id]);
  });

  // 获取可用模型列表
  ipcMain.handle('scheduler:get-models', async () => {
    const provider = await dbGet<any>(db, `SELECT * FROM llm_providers WHERE is_active = 1 LIMIT 1`);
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

  // 切换调度器全局启停
  // 注意：此 handler 仅控制 30 秒轮询循环的运行/停止，
  // 不修改 scheduled_tasks 表中任何任务的状态。
  // 重新启用后，所有 is_enabled=1 的任务会按原 next_run_at 继续调度。
  ipcMain.handle('scheduler:toggle-global', async (_event, args: { enabled: boolean }) => {
    if (args.enabled) {
      startScheduler(db);
      console.log('[Scheduler] Scheduler started by toolbox toggle');
    } else {
      stopScheduler();
      console.log('[Scheduler] Scheduler stopped by toolbox toggle');
    }
    return { success: true };
  });

  // 启动调度器：读取工具箱中"定时任务"工具的启用状态决定是否启动。
  // 仅当 plugins 表明确记录 enabled=0 时才不启动；
  // 无记录（首次启动或老版本升级）保持原行为启动，避免影响已存在任务。
  // 包在 async IIFE 中，避免将整个函数改为 async 影响调用方签名。
  (async () => {
    const pluginRow = await dbGet<{ enabled: number } | null>(db,
      'SELECT enabled FROM plugins WHERE id = ?',
      ['scheduler']
    );
    if (pluginRow?.enabled === 0) {
      console.log('[Scheduler] Scheduler not started: tool disabled in toolbox');
    } else {
      startScheduler(db);
    }
  })().catch(err => {
    // 读取失败时兜底启动，保证原有行为不退化
    console.error('[Scheduler] Failed to check plugin status, start scheduler anyway:', err);
    startScheduler(db);
  });
}

export function stopScheduler() {
  if (schedulerInterval) {
    clearInterval(schedulerInterval);
    schedulerInterval = null;
  }
}
