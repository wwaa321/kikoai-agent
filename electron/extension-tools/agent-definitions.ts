import { AgentTool } from '../agent-tools';
import type sqlite3 from 'sqlite3';
import { randomUUID } from 'crypto';
import nodemailer from 'nodemailer';
import { getDecryptedConfig } from './communication-service';
import { startPomodoro, stopPomodoro, getPomodoroState } from './pomodoro-state';

function dbRun(db: sqlite3.Database, sql: string, params: any[] = []): Promise<void> {
  return new Promise((resolve, reject) => {
    db.run(sql, params, (err: any) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

function dbAll<T>(db: sqlite3.Database, sql: string, params: any[] = []): Promise<T[]> {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err: any, rows: any[]) => {
      if (err) reject(err);
      else resolve(rows || []);
    });
  });
}

function dbGet<T>(db: sqlite3.Database, sql: string, params: any[] = []): Promise<T | null> {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err: any, row: any) => (err ? reject(err) : resolve(row || null)));
  });
}

/**
 * 执行写操作并返回受影响的行数（this.changes）。
 * DELETE / UPDATE 在没有匹配行时不会报错但 changes 为 0，
 * 依赖该返回值才能识别"ID 不存在导致的假成功"。
 */
function dbRunWithChanges(db: sqlite3.Database, sql: string, params: any[] = []): Promise<number> {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (err: any) {
      if (err) reject(err);
      else resolve(this.changes);
    });
  });
}

/**
 * 解析记录 ID：优先精确匹配，失败时尝试前缀匹配（list 工具只展示 ID 前 8 位）。
 * 返回完整 ID；无法唯一定位时返回 null 并通过 reason 说明原因。
 * @param tableName 目标表名（如 'todos' / 'memos' / 'scheduled_tasks'），仅限本文件内的固定表名常量
 * @param entityName 错误提示中的实体名称（如 '待办事项' / '备忘录' / '定时任务'）
 */
async function resolveRecordId(
  db: sqlite3.Database,
  tableName: 'todos' | 'memos' | 'scheduled_tasks',
  inputId: string,
  entityName: string
): Promise<{ id: string | null; reason?: string }> {
  // 先尝试完整 ID 精确匹配
  const exactRow = await dbGet<any>(db, `SELECT id FROM ${tableName} WHERE id = ?`, [inputId]);
  if (exactRow) return { id: exactRow.id };

  // 前缀匹配兜底（应对 Agent 使用截断 ID 的情况）
  const prefixRows = await dbAll<any>(db, `SELECT id FROM ${tableName} WHERE id LIKE ?`, [`${inputId}%`]);
  if (prefixRows.length === 1) return { id: prefixRows[0].id };
  if (prefixRows.length > 1) {
    return { id: null, reason: `ID 前缀 "${inputId}" 匹配到 ${prefixRows.length} 条${entityName}，无法确定目标，请提供更完整的 ID` };
  }
  return { id: null, reason: `未找到 ID 为 "${inputId}" 的${entityName}，请先调用列表工具获取正确的 ID` };
}

// ========== 备忘录 Agent 工具 ==========

const memoCreateTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'memo_create',
      description: '创建一条备忘录',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: '备忘录标题' },
          content: { type: 'string', description: '备忘录内容' },
          remind_at: { type: 'string', description: '提醒时间（ISO 格式，可选）' },
        },
        required: ['title', 'content'],
      },
    },
  },
  execute: async (args, db) => {
    try {
      const id = randomUUID();
      const now = new Date().toISOString();
      await dbRun(db,
        `INSERT INTO memos (id, title, content, remind_at, is_done, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?)`,
        [id, args.title, args.content, args.remind_at || null, now, now]
      );
      return `已创建备忘录: ${args.title}`;
    } catch (err: any) {
      return `创建备忘录失败: ${err.message}`;
    }
  },
};

const memoDeleteTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'memo_delete',
      description: '删除一条备忘录',
      parameters: {
        type: 'object',
        properties: {
          memo_id: { type: 'string', description: '备忘录 ID（可使用 memo_list 返回的 ID 前缀）' },
        },
        required: ['memo_id'],
      },
    },
  },
  execute: async (args, db) => {
    try {
      // 解析目标备忘录（精确匹配 + 前缀匹配兜底），避免 ID 不存在时假成功
      const { id, reason } = await resolveRecordId(db, 'memos', args.memo_id, '备忘录');
      if (!id) return `删除备忘录失败: ${reason}`;

      // 校验受影响行数：DELETE 在 ID 不匹配时不报错但影响 0 行
      const changes = await dbRunWithChanges(db, `DELETE FROM memos WHERE id = ?`, [id]);
      if (changes === 0) return `删除备忘录失败: 未找到 ID 为 "${args.memo_id}" 的备忘录，请先调用 memo_list 获取正确的 ID`;
      return `已删除备忘录: ${id}`;
    } catch (err: any) {
      return `删除备忘录失败: ${err.message}`;
    }
  },
};

const memoListTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'memo_list',
      description: '列出所有备忘录',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
  execute: async (_args, db) => {
    try {
      const rows = await dbAll<any>(db, `SELECT * FROM memos ORDER BY created_at DESC`);
      if (!rows || rows.length === 0) return '当前没有备忘录';
      return rows.map((r: any, i: number) => `${i + 1}. [${r.id.substring(0, 8)}] ${r.title}: ${r.content}`).join('\n');
    } catch (err: any) {
      return `获取备忘录列表失败: ${err.message}`;
    }
  },
};

// ========== 待办清单 Agent 工具 ==========

const todoAddTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'todo_add',
      description: '添加一条待办事项',
      parameters: {
        type: 'object',
        properties: {
          content: { type: 'string', description: '待办内容' },
          priority: { type: 'number', description: '优先级 (0-3)，默认0' },
          due_date: { type: 'string', description: '截止日期（ISO 格式，可选）' },
        },
        required: ['content'],
      },
    },
  },
  execute: async (args, db) => {
    try {
      const id = randomUUID();
      const now = new Date().toISOString();
      await dbRun(db,
        `INSERT INTO todos (id, content, is_completed, priority, due_date, category, created_at, updated_at) VALUES (?, ?, 0, ?, ?, NULL, ?, ?)`,
        [id, args.content, args.priority || 0, args.due_date || null, now, now]
      );
      return `已添加待办: ${args.content}`;
    } catch (err: any) {
      return `添加待办失败: ${err.message}`;
    }
  },
};

const todoCompleteTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'todo_complete',
      description: '将待办事项标记为完成',
      parameters: {
        type: 'object',
        properties: {
          todo_id: { type: 'string', description: '待办 ID（可使用 todo_list 返回的 ID 前缀）' },
        },
        required: ['todo_id'],
      },
    },
  },
  execute: async (args, db) => {
    try {
      // 解析目标待办（精确匹配 + 前缀匹配兜底），避免 ID 不存在时假成功
      const { id, reason } = await resolveRecordId(db, 'todos', args.todo_id, '待办事项');
      if (!id) return `完成待办失败: ${reason}`;

      const now = new Date().toISOString();
      const changes = await dbRunWithChanges(db, `UPDATE todos SET is_completed = 1, updated_at = ? WHERE id = ?`, [now, id]);
      if (changes === 0) return `完成待办失败: 未找到 ID 为 "${args.todo_id}" 的待办事项，请先调用 todo_list 获取正确的 ID`;
      return `已完成待办: ${id}`;
    } catch (err: any) {
      return `完成待办失败: ${err.message}`;
    }
  },
};

const todoListTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'todo_list',
      description: '列出待办事项',
      parameters: {
        type: 'object',
        properties: {
          category: { type: 'string', description: '按分类筛选（可选）' },
        },
      },
    },
  },
  execute: async (args, db) => {
    try {
      const query = args?.category
        ? `SELECT * FROM todos WHERE category = ? ORDER BY priority DESC, created_at DESC`
        : `SELECT * FROM todos ORDER BY is_completed ASC, priority DESC, created_at DESC`;
      const params = args?.category ? [args.category] : [];
      const rows = await dbAll<any>(db, query, params);
      if (!rows || rows.length === 0) return '当前没有待办事项';
      return rows.map((r: any, i: number) => {
        const status = r.is_completed ? '✅' : '⬜';
        const pri = r.priority > 0 ? ` [P${r.priority}]` : '';
        // 必须展示 ID，否则 Agent 无法调用 todo_complete / todo_delete 定位目标
        return `${i + 1}. ${status}${pri} [ID: ${r.id.substring(0, 8)}] ${r.content}`;
      }).join('\n');
    } catch (err: any) {
      return `获取待办列表失败: ${err.message}`;
    }
  },
};

const todoDeleteTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'todo_delete',
      description: '删除一条待办事项',
      parameters: {
        type: 'object',
        properties: {
          todo_id: { type: 'string', description: '待办 ID（可使用 todo_list 返回的 ID 前缀）' },
        },
        required: ['todo_id'],
      },
    },
  },
  execute: async (args, db) => {
    try {
      // 解析目标待办（精确匹配 + 前缀匹配兜底），避免 ID 不存在时假成功
      const { id, reason } = await resolveRecordId(db, 'todos', args.todo_id, '待办事项');
      if (!id) return `删除待办失败: ${reason}`;

      // 校验受影响行数：DELETE 在 ID 不匹配时不报错但影响 0 行
      const changes = await dbRunWithChanges(db, `DELETE FROM todos WHERE id = ?`, [id]);
      if (changes === 0) return `删除待办失败: 未找到 ID 为 "${args.todo_id}" 的待办事项，请先调用 todo_list 获取正确的 ID`;
      return `已删除待办: ${id}`;
    } catch (err: any) {
      return `删除待办失败: ${err.message}`;
    }
  },
};

// ========== 番茄时钟 Agent 工具（使用共享状态） ==========

const pomodoroStartTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'pomodoro_start',
      description: '启动一个番茄时钟',
      parameters: {
        type: 'object',
        properties: {
          duration: { type: 'number', description: '时长（分钟），默认 25' },
          type: { type: 'string', enum: ['work', 'break'], description: '类型：work 或 break' },
        },
      },
    },
  },
  execute: async (args, db) => {
    try {
      await startPomodoro(db, { duration: args?.duration, type: args?.type });
      const duration = args?.duration || 25;
      const type = args?.type || 'work';
      return `番茄时钟已启动: ${duration}分钟 ${type === 'break' ? '休息' : '工作'}模式`;
    } catch (err: any) {
      return `启动番茄时钟失败: ${err.message}`;
    }
  },
};

const pomodoroStopTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'pomodoro_stop',
      description: '停止当前番茄时钟',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
  execute: async (_args, db) => {
    try {
      await stopPomodoro(db);
      return '番茄时钟已停止';
    } catch (err: any) {
      return `停止番茄时钟失败: ${err.message}`;
    }
  },
};

const pomodoroStatusTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'pomodoro_status',
      description: '获取当前番茄时钟状态',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
  execute: async (_args, _db) => {
    const state = getPomodoroState();
    if (!state?.isRunning) return '当前没有运行中的番茄时钟';
    const remaining = Math.ceil((state.endTime - Date.now()) / 60000);
    return `番茄时钟运行中: ${state.type === 'break' ? '休息' : '工作'}模式，剩余 ${remaining} 分钟`;
  },
};

// ========== 定时任务 Agent 工具 ==========

const schedulerCreateTaskTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'scheduler_create_task',
      description: '创建一个定时任务，在指定时间自动执行',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: '任务标题' },
          instruction: { type: 'string', description: '任务指令' },
          frequency: { type: 'string', enum: ['once', 'hourly', 'daily', 'weekly', 'monthly'], description: '执行频次' },
          next_run_at: { type: 'string', description: '首次执行时间（ISO 格式）' },
        },
        required: ['title', 'instruction', 'frequency', 'next_run_at'],
      },
    },
  },
  execute: async (args, db) => {
    try {
      const id = randomUUID();
      const now = new Date().toISOString();
      /* 将 LLM 传入的时间字符串标准化为 ISO 格式（UTC），
         避免带时区偏移的格式（如 +08:00）导致 SQLite 字符串比较不一致，
         使调度器的 next_run_at <= now 查询无法正确匹配到期任务 */
      const normalizedNextRunAt = new Date(args.next_run_at).toISOString();
      await dbRun(db,
        `INSERT INTO scheduled_tasks (id, title, instruction, frequency, next_run_at, is_enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
        [id, args.title, args.instruction, args.frequency, normalizedNextRunAt, now, now]
      );
      return `已创建定时任务: ${args.title}，将在 ${normalizedNextRunAt} 执行`;
    } catch (err: any) {
      return `创建定时任务失败: ${err.message}`;
    }
  },
};

const schedulerListTasksTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'scheduler_list_tasks',
      description: '列出所有定时任务',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
  execute: async (_args, db) => {
    try {
      const rows = await dbAll<any>(db, `SELECT * FROM scheduled_tasks ORDER BY created_at DESC`);
      if (!rows || rows.length === 0) return '当前没有定时任务';
      return rows.map((r: any, i: number) => {
        const status = r.is_enabled ? '🟢 启用' : '⚪ 禁用';
        // 必须展示 ID，否则 Agent 无法调用 scheduler_delete_task 定位目标
        return `${i + 1}. ${status} [ID: ${r.id.substring(0, 8)}] [${r.frequency}] ${r.title}: ${r.instruction.substring(0, 50)}... → 下次: ${r.next_run_at}`;
      }).join('\n');
    } catch (err: any) {
      return `获取定时任务列表失败: ${err.message}`;
    }
  },
};

const schedulerDeleteTaskTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'scheduler_delete_task',
      description: '删除一个定时任务',
      parameters: {
        type: 'object',
        properties: {
          task_id: { type: 'string', description: '任务 ID（可使用 scheduler_list_tasks 返回的 ID 前缀）' },
        },
        required: ['task_id'],
      },
    },
  },
  execute: async (args, db) => {
    try {
      // 解析目标定时任务（精确匹配 + 前缀匹配兜底），避免 ID 不存在时假成功
      const { id, reason } = await resolveRecordId(db, 'scheduled_tasks', args.task_id, '定时任务');
      if (!id) return `删除定时任务失败: ${reason}`;

      // 校验受影响行数：DELETE 在 ID 不匹配时不报错但影响 0 行
      const changes = await dbRunWithChanges(db, `DELETE FROM scheduled_tasks WHERE id = ?`, [id]);
      if (changes === 0) return `删除定时任务失败: 未找到 ID 为 "${args.task_id}" 的定时任务，请先调用 scheduler_list_tasks 获取正确的 ID`;

      // 同步清理该任务的执行日志
      await dbRun(db, `DELETE FROM scheduled_task_logs WHERE task_id = ?`, [id]);
      return `已删除定时任务: ${id}`;
    } catch (err: any) {
      return `删除定时任务失败: ${err.message}`;
    }
  },
};

// ========== 通信模块 Agent 工具 ==========

const communicationGetStatusTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'communication_get_status',
      description: '获取通信模块的监控状态和最近通信概况',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
  execute: async (_args, db) => {
    try {
      const config = await dbGet<any>(db, 'SELECT monitor_enabled FROM email_configs WHERE id = ?', ['default']);
      if (!config) return '通信模块尚未配置 Email 服务';
      const enabled = config.monitor_enabled ? '已启用' : '未启用';
      const logs = await dbAll<any>(db, `SELECT * FROM communication_logs ORDER BY created_at DESC LIMIT 5`);
      const recentInfo = logs.length > 0
        ? `\n最近通信:\n${logs.map((l: any, i: number) => `${i + 1}. ${l.direction === 'inbound' ? '📥' : '📤'} ${l.subject} (${l.status})`).join('\n')}`
        : '\n暂无通信记录';
      return `通信模块状态: ${enabled}${recentInfo}`;
    } catch (err: any) {
      return `获取通信状态失败: ${err.message}`;
    }
  },
};

const communicationSendEmailTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'communication_send_email',
      description: '通过已配置的 Email 服务发送邮件',
      parameters: {
        type: 'object',
        properties: {
          to: { type: 'string', description: '收件人邮箱地址' },
          subject: { type: 'string', description: '邮件主题' },
          body: { type: 'string', description: '邮件正文' },
        },
        required: ['to', 'subject', 'body'],
      },
    },
  },
  execute: async (args, db) => {
    try {
      // 获取解密后的邮件配置
      const emailConfig = await getDecryptedConfig(db);
      if (!emailConfig) return '通信模块尚未配置 Email 服务，无法发送邮件';

      // 实际发送邮件
      const transporter = nodemailer.createTransport({
        host: emailConfig.smtp_server,
        port: emailConfig.smtp_port,
        secure: emailConfig.smtp_port === 465,
        auth: {
          user: emailConfig.smtp_username,
          pass: emailConfig.smtp_password,
        },
      });

      await transporter.sendMail({
        from: emailConfig.smtp_username,
        to: args.to,
        subject: args.subject,
        text: args.body,
      });

      transporter.close();

      // 记录发送日志（状态为已处理）
      const id = randomUUID();
      const now = new Date().toISOString();
      await dbRun(db,
        `INSERT INTO communication_logs (id, direction, channel, sender, recipient, subject, content, status, processed_at, created_at)
         VALUES (?, 'outbound', 'email', ?, ?, ?, ?, 'processed', ?, ?)`,
        [id, emailConfig.smtp_username, args.to, args.subject, args.body.substring(0, 10000), now, now]
      );

      return `邮件已成功发送给 ${args.to}，主题: ${args.subject}`;
    } catch (err: any) {
      return `发送邮件失败: ${err.message}`;
    }
  },
};

const communicationCheckEmailsTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'communication_check_emails',
      description: '手动检查邮箱中的新邮件',
      parameters: {
        type: 'object',
        properties: {
          include_read: { type: 'boolean', description: '是否包含已读邮件，默认 false' },
        },
      },
    },
  },
  execute: async (_args, db) => {
    try {
      const config = await dbGet<any>(db, 'SELECT id FROM email_configs WHERE id = ?', ['default']);
      if (!config) return '通信模块尚未配置 Email 服务';

      const recentLogs = await dbAll<any>(db,
        `SELECT * FROM communication_logs WHERE direction = 'inbound' ORDER BY created_at DESC LIMIT 5`
      );

      if (recentLogs.length === 0) return '暂无接收邮件记录';
      return recentLogs.map((l: any, i: number) =>
        `${i + 1}. 来自 ${l.sender} - ${l.subject} (${l.status})`
      ).join('\n');
    } catch (err: any) {
      return `检查邮件失败: ${err.message}`;
    }
  },
};

// ========== 导出所有扩展 Agent 工具 ==========

export const extensionAgentTools: AgentTool[] = [
  memoCreateTool,
  memoDeleteTool,
  memoListTool,
  todoAddTool,
  todoCompleteTool,
  todoListTool,
  todoDeleteTool,
  pomodoroStartTool,
  pomodoroStopTool,
  pomodoroStatusTool,
  schedulerCreateTaskTool,
  schedulerListTasksTool,
  schedulerDeleteTaskTool,
  communicationGetStatusTool,
  communicationSendEmailTool,
  communicationCheckEmailsTool,
];
