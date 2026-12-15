import { ipcMain } from 'electron';
import type sqlite3 from 'sqlite3';
import { vaultService } from './vault-service';

/**
 * 仪表盘聚合服务
 *
 * 设计原则：
 * - 只做「读聚合」，不写入任何业务数据；
 * - 每个卡片单独 guard，单模块查询失败只让该卡降级（返回默认值），不抛全局错误；
 * - 数据全部来自既有表：conversations / messages / todos / memos / kb_* /
 *   agent_handoffs / heartbeat_* / scheduled_* / memory_* / personality_profiles；
 * - notifications 是历史死表，不参与聚合。
 *
 * IPC：dashboard:overview → DashboardOverview
 */

// ========== sqlite3 Promise 包装（本文件私有，避免跨模块依赖） ==========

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

/**
 * 单卡片容错包装：任何查询异常都被吞掉并记录，返回该卡片的默认值。
 * 这样某张卡失败不会拖垮整个仪表盘。
 */
async function guard<T>(label: string, fallback: T, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err: any) {
    console.error(`[Dashboard] ${label} 聚合失败:`, err?.message || err);
    return fallback;
  }
}

// ========== 返回结构 ==========

export interface DashboardOverview {
  generatedAt: string;
  /** 最近对话（会话续页） */
  session: {
    id: string;
    title: string;
    createdAt: string;
    updatedAt: string;
    messageCount: number;
    firstMessageAt: string | null;
    lastMessageAt: string | null;
    /** 最后一条消息（内容截断，避免长文传输） */
    lastMessage: { role: string; content: string; createdAt: string } | null;
  } | null;
  /** 今日台账：待办 + 提醒 */
  today: {
    todos: Array<{
      id: string;
      content: string;
      isCompleted: boolean;
      priority: number;
      dueDate: string | null;
    }>;
    memos: Array<{
      id: string;
      title: string;
      remindAt: string;
      notified: boolean;
    }>;
    /** 近 7 天提醒总量 / 已响数量（台账页脚） */
    memoWeekCount: number;
    memoNotifiedCount: number;
  };
  /** 笔记仓库（卡片目录） */
  noteVault: {
    noteCount: number;
    totalWords: number;
    folderCount: number;
    folders: Array<{ name: string; noteCount: number }>;
    recentNote: { title: string; wordCount: number; updatedAt: string } | null;
    weekNewCount: number;
    updatedAt: string | null;
  };
  /** 知识库编目量规 */
  knowledge: {
    folderCount: number;
    noteCount: number;
    indexedCount: number;
    indexingCount: number;
    coveredFolders: number;
  };
  /** Agent 交接收件箱 */
  handoffs: {
    pendingCount: number;
    items: Array<{ id: string; title: string; createdAt: string }>;
    weekTotal: number;
    weekInjected: number;
  };
  /** 心跳监护条 */
  heartbeat: {
    globallyEnabled: boolean;
    ruleCount: number;
    enabledRuleCount: number;
    todayTriggers: number;
    dailyLimit: number;
    lastAt: string | null;
    nextAt: string | null;
    quietStart: string | null;
    quietEnd: string | null;
    execMode: 'stationed' | 'away';
  };
  /** 定时任务时刻盘 */
  scheduler: {
    tasks: Array<{
      id: string;
      title: string;
      nextRunAt: string;
      frequency: string;
      isEnabled: boolean;
    }>;
    enabledCount: number;
    todaySuccess: number;
    todayError: number;
  };
  /** 长期记忆盘点 */
  memory: {
    activeCount: number;
    coreCount: number;
    archiveCount: number;
    reflectionCount: number;
    /** 近 30 天新增量（趋势用） */
    added30d: number;
  };
  /** 当前在岗人格 */
  personality: {
    name: string;
    description: string;
    /** 人格头像 emoji（来自人格配置，与设置页一致） */
    avatar: string;
    temperature: number;
    promptChars: number;
  } | null;
  /** 近 3 天活动流水 */
  activity: Array<{
    at: string;
    text: string;
    source: 'chat' | 'memory' | 'task';
  }>;
}

// ========== 各卡片聚合实现 ==========

/** 最近对话 + 最后一条消息 + 消息统计 */
async function collectSession(db: sqlite3.Database): Promise<DashboardOverview['session']> {
  const conv = await dbGet<any>(db,
    `SELECT id, title, created_at, updated_at FROM conversations ORDER BY updated_at DESC LIMIT 1`
  );
  if (!conv) return null;

  const stat = await dbGet<any>(db,
    `SELECT COUNT(*) AS c, MIN(created_at) AS f, MAX(created_at) AS l
     FROM messages WHERE conversation_id = ?`,
    [conv.id]
  );

  const last = await dbGet<any>(db,
    `SELECT role, SUBSTR(content, 1, 200) AS content, created_at
     FROM messages WHERE conversation_id = ?
     ORDER BY created_at DESC LIMIT 1`,
    [conv.id]
  );

  return {
    id: conv.id,
    title: conv.title || '未命名对话',
    createdAt: conv.created_at,
    updatedAt: conv.updated_at,
    messageCount: stat?.c || 0,
    firstMessageAt: stat?.f || null,
    lastMessageAt: stat?.l || null,
    lastMessage: last ? { role: last.role, content: last.content || '', createdAt: last.created_at } : null,
  };
}

/** 今日台账：未完成/今日到期的待办 + 今日提醒 */
async function collectToday(db: sqlite3.Database): Promise<DashboardOverview['today']> {
  // 今日相关待办：未完成且（无期限 / 今日到期 / 已逾期），最多 8 条
  const todoRows = await dbAll<any>(db,
    `SELECT id, content, is_completed, priority, due_date
     FROM todos
     WHERE is_completed = 0
       AND (due_date IS NULL OR date(due_date) <= date('now', 'localtime'))
     ORDER BY (due_date IS NULL) ASC, date(due_date) ASC, priority DESC, created_at ASC
     LIMIT 8`
  );

  // 今日完成的待办（台账进度需要它，单独取出让前端合并展示）
  const doneRows = await dbAll<any>(db,
    `SELECT id, content, is_completed, priority, due_date
     FROM todos
     WHERE is_completed = 1
       AND date(updated_at, 'localtime') = date('now', 'localtime')
     ORDER BY updated_at DESC
     LIMIT 5`
  );

  const todoMap = new Map<string, any>();
  for (const row of doneRows) {
    todoMap.set(row.id, {
      id: row.id,
      content: row.content || '',
      isCompleted: true,
      priority: row.priority || 0,
      dueDate: row.due_date || null,
    });
  }
  for (const row of todoRows) {
    if (todoMap.has(row.id)) continue;
    todoMap.set(row.id, {
      id: row.id,
      content: row.content || '',
      isCompleted: false,
      priority: row.priority || 0,
      dueDate: row.due_date || null,
    });
  }

  // 今日提醒（未完成）：包含今天到点与已逾期未响的，避免过期提醒从台账里消失。
  // 注意：memos.remind_at 是本地 "YYYY-MM-DDTHH:mm" 字符串（无时区），
  // 不能再套 'localtime' 修饰符，否则会被当成 UTC 再 +8 小时导致跨日错位。
  const memoRows = await dbAll<any>(db,
    `SELECT id, title, remind_at, remind_notified
     FROM memos
     WHERE is_done = 0
       AND remind_at IS NOT NULL
       AND date(remind_at) <= date('now', 'localtime')
     ORDER BY remind_at ASC
     LIMIT 6`
  );

  // 近 7 天提醒统计（提醒栏页脚），同样按本地时间字符串直接取日期
  const weekStat = await dbGet<any>(db,
    `SELECT COUNT(*) AS total, SUM(CASE WHEN remind_notified = 1 THEN 1 ELSE 0 END) AS notified
     FROM memos
     WHERE remind_at IS NOT NULL
       AND date(remind_at) >= date('now', 'localtime', '-6 days')`
  );

  return {
    todos: Array.from(todoMap.values()),
    memos: memoRows.map((r: any) => ({
      id: r.id,
      title: r.title || '',
      remindAt: r.remind_at,
      notified: !!r.remind_notified,
    })),
    memoWeekCount: weekStat?.total || 0,
    memoNotifiedCount: weekStat?.notified || 0,
  };
}

/** 笔记仓库（档案柜）：直接读实时文件清单，保证新建/保存笔记后卡片立即变化 */
async function collectNoteVault(): Promise<DashboardOverview['noteVault']> {
  if (!vaultService.isReady()) {
    return {
      noteCount: 0, totalWords: 0, folderCount: 0, folders: [], recentNote: null, weekNewCount: 0, updatedAt: null,
    };
  }

  // kb_notes 只覆盖「已选为知识库目录」的笔记，创建笔记时不会立即落库；
  // 直接走 vaultService.listNotes()（内部按 mtime/size 缓存，避免重复读正文）。
  const notes = vaultService.listNotes();

  let totalWords = 0;
  const folderMap = new Map<string, number>();
  for (const note of notes) {
    totalWords += note.wordCount || 0;
    // 一级目录作为抽屉标签；根目录笔记归入「根目录」
    const top = note.path.includes('/') ? note.path.split('/')[0] : '根目录';
    folderMap.set(top, (folderMap.get(top) || 0) + 1);
  }

  const folders = Array.from(folderMap.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([name, noteCount]) => ({ name, noteCount }));

  // 近 7 天新建（含今天，口径与其它卡的 -6 days 一致）
  const weekStart = new Date();
  weekStart.setHours(0, 0, 0, 0);
  weekStart.setDate(weekStart.getDate() - 6);
  const weekNewCount = notes.filter((n) => {
    const t = new Date(n.createdAt).getTime();
    return !Number.isNaN(t) && t >= weekStart.getTime();
  }).length;

  // listNotes 已按 modifiedAt 倒序，首条即最近更新的笔记
  const recent = notes[0];

  return {
    noteCount: notes.length,
    totalWords,
    folderCount: folderMap.size,
    folders,
    recentNote: recent
      ? { title: recent.title || '', wordCount: recent.wordCount || 0, updatedAt: recent.modifiedAt }
      : null,
    weekNewCount,
    updatedAt: recent?.modifiedAt || null,
  };
}

/** 知识库编目：已编目 / 未编目 / 覆盖目录 */
async function collectKnowledge(db: sqlite3.Database): Promise<DashboardOverview['knowledge']> {
  // 口径与 kb-stats 保持一致：只统计已选目录、排除已删除
  const selected = `folder_id IN (SELECT id FROM kb_folders WHERE is_selected = 1)`;

  const folderRow = await dbGet<any>(db,
    `SELECT COUNT(*) AS c FROM kb_folders WHERE is_selected = 1`
  );
  const noteRow = await dbGet<any>(db,
    `SELECT COUNT(*) AS c FROM kb_notes WHERE COALESCE(is_indexed, 0) != -1 AND ${selected}`
  );
  const indexedRow = await dbGet<any>(db,
    `SELECT COUNT(*) AS c FROM kb_notes WHERE is_indexed = 1 AND ${selected}`
  );
  const indexingRow = await dbGet<any>(db,
    `SELECT COUNT(*) AS c FROM kb_notes WHERE is_indexed = 2 AND ${selected}`
  );
  const coveredRow = await dbGet<any>(db,
    `SELECT COUNT(DISTINCT f.id) AS c
     FROM kb_folders f
     JOIN kb_notes n ON n.folder_id = f.id AND n.is_indexed = 1
     WHERE f.is_selected = 1`
  );

  return {
    folderCount: folderRow?.c || 0,
    noteCount: noteRow?.c || 0,
    indexedCount: indexedRow?.c || 0,
    indexingCount: indexingRow?.c || 0,
    coveredFolders: coveredRow?.c || 0,
  };
}

/** 交接收件箱 */
async function collectHandoffs(db: sqlite3.Database): Promise<DashboardOverview['handoffs']> {
  const pendingRow = await dbGet<any>(db,
    `SELECT COUNT(*) AS c FROM agent_handoffs WHERE status = 'pending'`
  );
  const items = await dbAll<any>(db,
    `SELECT id, title, created_at FROM agent_handoffs
     WHERE status = 'pending' ORDER BY created_at DESC LIMIT 3`
  );
  const weekRow = await dbGet<any>(db,
    `SELECT COUNT(*) AS total,
            SUM(CASE WHEN status = 'injected' THEN 1 ELSE 0 END) AS injected
     FROM agent_handoffs
     WHERE date(created_at, 'localtime') >= date('now', 'localtime', '-6 days')`
  );

  return {
    pendingCount: pendingRow?.c || 0,
    items: items.map((r: any) => ({ id: r.id, title: r.title || '', createdAt: r.created_at })),
    weekTotal: weekRow?.total || 0,
    weekInjected: weekRow?.injected || 0,
  };
}

/** 心跳：开关、规则数、今日触发、节律窗口 */
async function collectHeartbeat(db: sqlite3.Database): Promise<DashboardOverview['heartbeat']> {
  const globalRow = await dbGet<any>(db,
    `SELECT value FROM heartbeat_settings WHERE key = 'globally_enabled'`
  );
  const modeRow = await dbGet<any>(db,
    `SELECT value FROM heartbeat_settings WHERE key = 'global_exec_mode'`
  );

  const rules = await dbAll<any>(db,
    `SELECT enabled, trigger_config FROM heartbeat_rules`
  );

  // 汇总启用规则的最短间隔与安静时段（取第一条配置了安静时段的规则）
  let minInterval = 0;
  let quietStart: string | null = null;
  let quietEnd: string | null = null;
  let dailyLimit = 0;
  let enabledRuleCount = 0;

  for (const rule of rules) {
    if (!rule.enabled) continue;
    enabledRuleCount += 1;
    let trigger: any = {};
    try {
      trigger = JSON.parse(rule.trigger_config || '{}');
    } catch (err) {
      // 单条规则配置损坏不应影响统计，跳过解析
      console.warn('[Dashboard] 心跳规则 trigger_config 解析失败:', err);
      continue;
    }
    const interval = Number(trigger.interval) || 0;
    if (interval > 0 && (minInterval === 0 || interval < minInterval)) minInterval = interval;
    if (!quietStart && trigger.quietHours?.start) {
      quietStart = trigger.quietHours.start;
      quietEnd = trigger.quietHours.end || null;
    }
    dailyLimit += Number(trigger.maxDailyTriggers) || 0;
  }

  const todayRow = await dbGet<any>(db,
    `SELECT COUNT(*) AS c FROM heartbeat_logs
     WHERE date(created_at, 'localtime') = date('now', 'localtime')`
  );
  const lastRow = await dbGet<any>(db,
    `SELECT MAX(created_at) AS last FROM heartbeat_logs`
  );

  // 下次心跳 = 最近一次心跳 + 启用规则的最短间隔；算不出来则为 null
  let nextAt: string | null = null;
  if (lastRow?.last && minInterval > 0) {
    const next = new Date(new Date(lastRow.last).getTime() + minInterval);
    if (!Number.isNaN(next.getTime())) nextAt = next.toISOString();
  }

  return {
    globallyEnabled: globalRow?.value === '1',
    ruleCount: rules.length,
    enabledRuleCount,
    todayTriggers: todayRow?.c || 0,
    dailyLimit,
    lastAt: lastRow?.last || null,
    nextAt,
    quietStart,
    quietEnd,
    execMode: modeRow?.value === 'away' ? 'away' : 'stationed',
  };
}

/** 定时任务：班次列表 + 今日成功/失败 */
async function collectScheduler(db: sqlite3.Database): Promise<DashboardOverview['scheduler']> {
  const tasks = await dbAll<any>(db,
    `SELECT id, title, next_run_at, frequency, is_enabled
     FROM scheduled_tasks ORDER BY next_run_at ASC LIMIT 20`
  );
  const enabledRow = await dbGet<any>(db,
    `SELECT COUNT(*) AS c FROM scheduled_tasks WHERE is_enabled = 1`
  );
  const todayStats = await dbAll<any>(db,
    `SELECT status, COUNT(*) AS c FROM scheduled_task_logs
     WHERE date(COALESCE(completed_at, started_at, created_at), 'localtime') = date('now', 'localtime')
     GROUP BY status`
  );

  let todaySuccess = 0;
  let todayError = 0;
  for (const row of todayStats) {
    if (row.status === 'success') todaySuccess = row.c || 0;
    else if (row.status === 'error') todayError = row.c || 0;
  }

  return {
    tasks: tasks.map((t: any) => ({
      id: t.id,
      title: t.title || '',
      nextRunAt: t.next_run_at,
      frequency: t.frequency || 'once',
      isEnabled: !!t.is_enabled,
    })),
    enabledCount: enabledRow?.c || 0,
    todaySuccess,
    todayError,
  };
}

/** 长期记忆盘点 */
async function collectMemory(db: sqlite3.Database): Promise<DashboardOverview['memory']> {
  const active = await dbGet<any>(db, `SELECT COUNT(*) AS c FROM memory_active`);
  const core = await dbGet<any>(db, `SELECT COUNT(*) AS c FROM memory_core`);
  const archive = await dbGet<any>(db, `SELECT COUNT(*) AS c FROM memory_archive`);
  const reflection = await dbGet<any>(db, `SELECT COUNT(*) AS c FROM memory_reflection`);

  // 近 30 天新增（四层合并，与 memory:get-stats 的 growthTrend 同口径）
  const added = await dbGet<any>(db,
    `SELECT COUNT(*) AS c FROM (
       SELECT created_at FROM memory_active WHERE created_at >= date('now', '-30 days')
       UNION ALL SELECT created_at FROM memory_core WHERE created_at >= date('now', '-30 days')
       UNION ALL SELECT created_at FROM memory_reflection WHERE created_at >= date('now', '-30 days')
       UNION ALL SELECT created_at FROM memory_archive WHERE created_at >= date('now', '-30 days')
     )`
  );

  return {
    activeCount: active?.c || 0,
    coreCount: core?.c || 0,
    archiveCount: archive?.c || 0,
    reflectionCount: reflection?.c || 0,
    added30d: added?.c || 0,
  };
}

/** 当前在岗人格（is_active = 1），头像取人格配置里的 emoji，与设置页保持一致 */
async function collectPersonality(db: sqlite3.Database): Promise<DashboardOverview['personality']> {
  const row = await dbGet<any>(db,
    `SELECT name, description, avatar, temperature, LENGTH(system_prompt) AS prompt_chars
     FROM personality_profiles WHERE is_active = 1 LIMIT 1`
  );
  if (!row) return null;
  return {
    name: row.name || '未命名人格',
    description: row.description || '',
    avatar: row.avatar || '🤖',
    temperature: Number(row.temperature) || 0,
    promptChars: row.prompt_chars || 0,
  };
}

/** 近 3 天活动流水：对话 / 记忆 / 定时任务三源合并 */
async function collectActivity(db: sqlite3.Database): Promise<DashboardOverview['activity']> {
  // 统一用 ISO 时间比较，SQLite 的 date() 不参与排序，避免时区歧义
  const since = new Date(Date.now() - 3 * 24 * 3600_000).toISOString();

  const rows = await dbAll<any>(db,
    `SELECT at, text, source FROM (
       SELECT updated_at AS at, COALESCE(NULLIF(title, ''), '未命名对话') AS text, 'chat' AS source
       FROM conversations WHERE updated_at >= ?

       UNION ALL

       SELECT created_at AS at,
              CASE operation
                WHEN 'create' THEN '写入记忆'
                WHEN 'archive' THEN '归档记忆'
                WHEN 'restore' THEN '恢复记忆'
                WHEN 'reflect' THEN '生成反思'
                WHEN 'update' THEN '更新记忆'
                WHEN 'delete' THEN '删除记忆'
                ELSE '记忆操作'
              END || COALESCE(' · ' || SUBSTR(detail, 1, 60), '') AS text,
              'memory' AS source
       FROM memory_logs WHERE created_at >= ?

       UNION ALL

       SELECT COALESCE(completed_at, started_at, created_at) AS at,
              '定时任务「' || task_title || '」' ||
                CASE status
                  WHEN 'success' THEN '执行完成'
                  WHEN 'error' THEN '执行失败'
                  ELSE '执行中'
                END AS text,
              'task' AS source
       FROM scheduled_task_logs
       WHERE COALESCE(completed_at, started_at, created_at) >= ?
     )
     ORDER BY at DESC
     LIMIT 20`,
    [since, since, since]
  );

  return rows.map((r: any) => ({
    at: r.at,
    text: r.text || '',
    source: (r.source === 'memory' || r.source === 'task') ? r.source : 'chat',
  }));
}

// ========== IPC 注册 ==========

export function registerDashboardHandlers(db: sqlite3.Database) {
  ipcMain.handle('dashboard:overview', async (): Promise<{ success: boolean; data?: DashboardOverview; error?: string }> => {
    try {
      const [session, today, noteVault, knowledge, handoffs, heartbeat, scheduler, memory, personality, activity] =
        await Promise.all([
          guard('最近对话', null, () => collectSession(db)),
          guard('今日台账', { todos: [], memos: [], memoWeekCount: 0, memoNotifiedCount: 0 }, () => collectToday(db)),
          guard('笔记仓库', {
            noteCount: 0, totalWords: 0, folderCount: 0, folders: [], recentNote: null, weekNewCount: 0, updatedAt: null,
          }, () => collectNoteVault()),
          guard('知识库', {
            folderCount: 0, noteCount: 0, indexedCount: 0, indexingCount: 0, coveredFolders: 0,
          }, () => collectKnowledge(db)),
          guard('交接收件箱', { pendingCount: 0, items: [], weekTotal: 0, weekInjected: 0 }, () => collectHandoffs(db)),
          guard('心跳', {
            globallyEnabled: false, ruleCount: 0, enabledRuleCount: 0, todayTriggers: 0, dailyLimit: 0,
            lastAt: null, nextAt: null, quietStart: null, quietEnd: null, execMode: 'stationed' as const,
          }, () => collectHeartbeat(db)),
          guard('定时任务', { tasks: [], enabledCount: 0, todaySuccess: 0, todayError: 0 }, () => collectScheduler(db)),
          guard('长期记忆', {
            activeCount: 0, coreCount: 0, archiveCount: 0, reflectionCount: 0, added30d: 0,
          }, () => collectMemory(db)),
          guard('人格', null, () => collectPersonality(db)),
          guard('活动流水', [], () => collectActivity(db)),
        ]);

      return {
        success: true,
        data: {
          generatedAt: new Date().toISOString(),
          session,
          today,
          noteVault,
          knowledge,
          handoffs,
          heartbeat,
          scheduler,
          memory,
          personality,
          activity,
        },
      };
    } catch (err: any) {
      // 理论上不会到这里（各卡片已单独兜底），保留最外层防线
      console.error('[Dashboard] 聚合失败:', err);
      return { success: false, error: err?.message || String(err) };
    }
  });
}
