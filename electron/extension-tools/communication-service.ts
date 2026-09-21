import { ipcMain, BrowserWindow, Notification, app } from 'electron';
import type sqlite3 from 'sqlite3';
import { randomUUID } from 'crypto';
import { createCipheriv, createDecipheriv, scryptSync } from 'crypto';
import OpenAI from 'openai';
import path from 'path';
import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';
import { simpleParser } from 'mailparser';
import { dynamicToolRegistry } from '../toolbox-service';
import { resolveAgentMaxTokens } from '../llm';

// ========== 监控状态 ==========
let monitorInterval: ReturnType<typeof setInterval> | null = null;
let monitorRunning = false;
let lastCheckAt: string | null = null;
let successCount = 0;
let failCount = 0;
let isChecking = false; // 并发锁：防止 checkEmails 重入
let currentMonitorIntervalMs: number | null = null; // 当前定时器间隔（毫秒）

// ========== 加密工具 ==========
const ENCRYPTION_KEY_SALT = 'kikoai-communication-salt';
const ENCRYPTION_ALGORITHM = 'aes-256-cbc';

// 基于应用路径生成加密密钥
function getEncryptionKey(): Buffer {
  const keySource = app.getPath('userData') + ENCRYPTION_KEY_SALT;
  return scryptSync(keySource, 'kikoai-salt', 32);
}

// 加密密码
export function encryptPassword(password: string): string {
  const key = getEncryptionKey();
  const iv = randomUUID().substring(0, 16);
  const cipher = createCipheriv(ENCRYPTION_ALGORITHM, key, iv);
  let encrypted = cipher.update(password, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  return iv + ':' + encrypted;
}

// 解密密码
export function decryptPassword(encrypted: string): string {
  try {
    const key = getEncryptionKey();
    const parts = encrypted.split(':');
    if (parts.length !== 2) return encrypted;
    const iv = parts[0];
    const encryptedData = parts[1];
    const decipher = createDecipheriv(ENCRYPTION_ALGORITHM, key, iv);
    let decrypted = decipher.update(encryptedData, 'hex', 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted;
  } catch {
    return encrypted;
  }
}

// ========== 数据库工具函数 ==========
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

// ========== 系统通知 ==========
function sendNotification(title: string, message: string) {
  try {
    if (Notification.isSupported()) {
      const iconPath = app.isPackaged
        ? path.join(process.resourcesPath, 'icon.ico')
        : path.join(__dirname, '../../build/icon.ico');
      const notification = new Notification({ title, body: message, icon: iconPath });
      notification.show();
      notification.on('click', () => {
        const w = BrowserWindow.getAllWindows()[0];
        if (w && !w.isDestroyed()) {
          w.show();
          w.focus();
        }
      });
    }
  } catch (e) {
    console.error('[Communication] Notification failed:', e);
  }

  // 通过 IPC 通知渲染进程
  const win = BrowserWindow.getAllWindows()[0];
  if (win && !win.isDestroyed()) {
    win.webContents.send('communication:monitor-event', { type: 'notification', title, message });
  }
}

// ========== IMAP 连接测试 ==========
async function testImapConnection(config: {
  imap_server: string;
  imap_port: number;
  imap_username: string;
  imap_password: string;
}): Promise<{ success: boolean; error?: string }> {
  const client = new ImapFlow({
    host: config.imap_server,
    port: config.imap_port,
    secure: config.imap_port === 993,
    auth: {
      user: config.imap_username,
      pass: config.imap_password,
    },
    logger: false as any,
  });

  try {
    await client.connect();
    await client.logout();
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message || 'IMAP 连接失败' };
  }
}

// ========== SMTP 连接测试 ==========
async function testSmtpConnection(config: {
  smtp_server: string;
  smtp_port: number;
  smtp_username: string;
  smtp_password: string;
}): Promise<{ success: boolean; error?: string }> {
  const transporter = nodemailer.createTransport({
    host: config.smtp_server,
    port: config.smtp_port,
    secure: config.smtp_port === 465,
    auth: {
      user: config.smtp_username,
      pass: config.smtp_password,
    },
  });

  try {
    await transporter.verify();
    transporter.close();
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message || 'SMTP 连接失败' };
  }
}

// ========== 读取并解密配置 ==========
export async function getDecryptedConfig(db: sqlite3.Database): Promise<any | null> {
  const config = await dbGet<any>(db, 'SELECT * FROM email_configs WHERE id = ?', ['default']);
  if (!config) return null;

  // 解密密码
  config.imap_password = decryptPassword(config.imap_password);
  config.smtp_password = decryptPassword(config.smtp_password);
  return config;
}

// ========== 获取配置（密码脱敏） ==========
async function getConfigMasked(db: sqlite3.Database): Promise<any | null> {
  const config = await dbGet<any>(db, 'SELECT * FROM email_configs WHERE id = ?', ['default']);
  if (!config) return null;

  // 密码脱敏：仅返回是否已设置
  config.imap_password = config.imap_password ? '••••••••' : '';
  config.smtp_password = config.smtp_password ? '••••••••' : '';
  return config;
}

// ========== 邮件主题格式过滤 ==========
// 匹配包含 [kiko] 标识的主题，支持回复/转发前缀
function isSubjectMatch(subject: string): boolean {
  const normalized = subject.trim();
  return /\[kiko\]/i.test(normalized);
}

// ========== 发件人白名单过滤 ==========
function isSenderAllowed(sender: string, allowedSenders: string | null): boolean {
  if (!allowedSenders || allowedSenders.trim() === '') return true;

  const whitelist = allowedSenders
    .split(',')
    .map(s => s.trim().toLowerCase())
    .filter(s => s.length > 0);

  if (whitelist.length === 0) return true;

  const senderLower = sender.toLowerCase();
  return whitelist.some(allowed => senderLower.includes(allowed));
}

// ========== 处理单封邮件 ==========
// mail 参数为 simpleParser 解析后的 ParsedMail 对象
async function processEmail(db: sqlite3.Database, emailConfig: any, mail: any, uid?: number): Promise<void> {
  const logId = randomUUID();
  const now = new Date().toISOString();

  // simpleParser 解析后的字段：
  // mail.from.value — [{ address, name }] 发件人数组
  // mail.subject — 邮件主题
  // mail.text — 纯文本正文
  // mail.html — HTML 正文
  // mail.messageId — Message-ID
  // mail.date — Date 对象
  const fromAddress = mail.from?.value?.[0]?.address || mail.from?.text || 'unknown';
  const fromName = mail.from?.value?.[0]?.name || '';
  const from = fromName ? `${fromName} <${fromAddress}>` : fromAddress;
  const subject = mail.subject || '(无主题)';
  const textContent = mail.text || (mail.html ? mail.html.replace(/<[^>]*>/g, '') : '') || '(无正文)';
  const messageId = mail.messageId || '';
  const receivedAt = mail.date ? new Date(mail.date).toISOString() : now;

  // 按 message_id 去重：如果该邮件已处理过，跳过
  if (messageId) {
    const existing = await dbGet<any>(db,
      'SELECT id FROM communication_logs WHERE message_id = ? AND direction = ? LIMIT 1',
      [messageId, 'inbound']
    );
    if (existing) {
      console.log(`[Communication] Email already processed (message_id=${messageId}), skipping`);
      if (uid) await markEmailAsSeen(emailConfig, uid);
      return;
    }
  }

  // 创建接收日志
  await dbRun(db,
    `INSERT INTO communication_logs (id, direction, channel, sender, recipient, subject, content, message_id, status, received_at, created_at)
     VALUES (?, 'inbound', 'email', ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    [logId, from, emailConfig.imap_username, subject, textContent.substring(0, 10000), messageId, receivedAt, now]
  );

  try {
    // 发件人白名单过滤
    if (!isSenderAllowed(from, emailConfig.allowed_senders)) {
      await dbRun(db,
        `UPDATE communication_logs SET status = 'processed', error_message = '发件人不在白名单中', processed_at = ? WHERE id = ?`,
        [new Date().toISOString(), logId]
      );
      if (uid) await markEmailAsSeen(emailConfig, uid);
      return;
    }

    // 主题格式过滤
    if (!isSubjectMatch(subject)) {
      await dbRun(db,
        `UPDATE communication_logs SET status = 'processed', error_message = '主题不符合格式要求', processed_at = ? WHERE id = ?`,
        [new Date().toISOString(), logId]
      );
      if (uid) await markEmailAsSeen(emailConfig, uid);
      return;
    }

    // 调用智能助理 Agent 处理邮件内容
    const agentResponse = await callAgent(db, from, subject, textContent);

    // 发送回复邮件
    await sendReplyEmail(emailConfig, from, subject, agentResponse, messageId);

    // 更新日志状态为已处理
    await dbRun(db,
      `UPDATE communication_logs SET status = 'processed', agent_response = ?, processed_at = ? WHERE id = ?`,
      [agentResponse, new Date().toISOString(), logId]
    );

    successCount++;

    // 处理成功后标记邮件为已读
    if (uid) {
      await markEmailAsSeen(emailConfig, uid);
    }
  } catch (err: any) {
    // 更新日志状态为失败
    await dbRun(db,
      `UPDATE communication_logs SET status = 'failed', error_message = ?, processed_at = ? WHERE id = ?`,
      [err.message, new Date().toISOString(), logId]
    );
    failCount++;
  }
}

// ========== 调用 Agent 处理邮件 ==========
async function callAgent(db: sqlite3.Database, from: string, subject: string, content: string): Promise<string> {
  // 读取激活人格
  const profile = await dbGet<any>(db,
    'SELECT * FROM personality_profiles WHERE is_active = 1 LIMIT 1'
  );

  // 读取激活 Provider
  const provider = await dbGet<any>(db,
    'SELECT * FROM llm_providers WHERE is_active = 1 LIMIT 1'
  );

  if (!provider) {
    throw new Error('未找到可用的模型服务商');
  }

  // 创建 OpenAI Client
  const client = new OpenAI({
    apiKey: provider.api_key,
    baseURL: provider.base_url,
  });

  // 构建 prompt
  const prompt = `[邮件通信]\n发件人: ${from}\n主题: ${subject}\n正文:\n${content}`;

  // 构建 messages
  const messages: any[] = [];
  if (profile?.system_prompt) {
    messages.push({ role: 'system', content: profile.system_prompt });
  }
  messages.push({ role: 'user', content: prompt });

  // 确定模型
  let model: string | undefined;
  try {
    const list = JSON.parse(provider.models || '[]');
    if (Array.isArray(list) && list.length > 0) {
      model = list[0];
    }
  } catch { /* ignore */ }
  if (!model) model = 'gpt-4o-mini';

  // 获取工具定义（排除邮件发送工具，因为邮件处理流程会自动发送回复）
  const allToolDefinitions = dynamicToolRegistry.getAvailableToolDefinitions();
  const toolDefinitions = allToolDefinitions.filter(
    (t: any) => t?.function?.name !== 'communication_send_email'
  );

  // 执行 Agent Loop（独立会话）
  const settings = {
    temperature: profile?.temperature ?? 0.7,
    max_tokens: profile?.max_tokens ?? 2000,
  };

  let result = '';
  const currentMessages = [...messages];
  const MAX_ITERATIONS = 8;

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

    // LLM 返回普通文本，结束循环
    // 不以 finish_reason === 'tool_calls' 分流：length 截断时 tool_calls 可能仍可用，走工具路径自愈
    if (!assistantMessage.tool_calls?.length) {
      result = assistantMessage.content || '';
      break;
    }

    // LLM 请求调用工具
    currentMessages.push(assistantMessage);

    for (const call of assistantMessage.tool_calls) {
      let toolResult: string;
      try {
        const args = JSON.parse(call.function.arguments);

        // ★ 无人值守模式安全检查：带 x-hitl 声明的敏感工具自动拒绝
        const toolDef = dynamicToolRegistry.getToolDefinition(call.function.name);
        const hitlDecl = toolDef?.function?.['x-hitl'];
        if (hitlDecl) {
          toolResult = `⚠️ 操作被拒绝：工具「${call.function.name}」需要用户确认，但当前为自动执行模式，无法与用户交互。请改用其他方式或跳过此操作。`;
        } else {
          const execResult = await dynamicToolRegistry.executeTool(call.function.name, args, db);
          toolResult = execResult || `未知工具: ${call.function.name}`;
        }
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

  return result;
}

// ========== 发送回复邮件 ==========
async function sendReplyEmail(
  emailConfig: any,
  to: string,
  originalSubject: string,
  body: string,
  originalMessageId: string
): Promise<void> {
  const transporter = nodemailer.createTransport({
    host: emailConfig.smtp_server,
    port: emailConfig.smtp_port,
    secure: emailConfig.smtp_port === 465,
    auth: {
      user: emailConfig.smtp_username,
      pass: emailConfig.smtp_password,
    },
  });

  // 回复主题格式
  const replySubject = originalSubject.startsWith('Re:') ? originalSubject : `Re: ${originalSubject}`;

  // 构建邮件选项，携带 In-Reply-To 和 References 头
  const mailOptions: any = {
    from: emailConfig.smtp_username,
    to,
    subject: replySubject,
    text: body,
  };

  if (originalMessageId) {
    mailOptions.inReplyTo = originalMessageId;
    mailOptions.references = originalMessageId;
  }

  await transporter.sendMail(mailOptions);
  transporter.close();

  // 记录发送日志
  const logId = randomUUID();
  const now = new Date().toISOString();
  const db = (global as any).__db as sqlite3.Database;
  if (db) {
    await dbRun(db,
      `INSERT INTO communication_logs (id, direction, channel, sender, recipient, subject, content, reply_to_id, status, processed_at, created_at)
       VALUES (?, 'outbound', 'email', ?, ?, ?, ?, ?, 'processed', ?, ?)`,
      [logId, emailConfig.smtp_username, to, replySubject, body.substring(0, 10000), originalMessageId, now, now]
    );
  }
}

// ========== 标记邮件为已读 ==========
async function markEmailAsSeen(emailConfig: any, uid: number): Promise<void> {
  const client = new ImapFlow({
    host: emailConfig.imap_server,
    port: emailConfig.imap_port,
    secure: emailConfig.imap_port === 993,
    auth: {
      user: emailConfig.imap_username,
      pass: emailConfig.imap_password,
    },
    logger: false as any,
  });

  try {
    await client.connect();
    const lock = await client.getMailboxLock(emailConfig.mail_folder || 'INBOX');
    try {
      await client.messageFlagsAdd(uid, ['\\Seen'], { uid: true });
    } finally {
      lock.release();
    }
    await client.logout();
  } catch (err) {
    console.error('[Communication] Failed to mark email as seen:', err);
  }
}

// ========== 邮件监控检查 ==========
async function checkEmails(db: sqlite3.Database): Promise<void> {
  // 并发锁：如果上一次检查尚未完成，跳过本次
  if (isChecking) {
    console.log('[Communication] Previous check still running, skipping');
    return;
  }
  isChecking = true;

  try {
    const emailConfig = await getDecryptedConfig(db);
    if (!emailConfig || !emailConfig.is_active) return;

    const client = new ImapFlow({
      host: emailConfig.imap_server,
      port: emailConfig.imap_port,
      secure: emailConfig.imap_port === 993,
      auth: {
        user: emailConfig.imap_username,
        pass: emailConfig.imap_password,
      },
      logger: false as any,
    });

    try {
      await client.connect();
      const lock = await client.getMailboxLock(emailConfig.mail_folder || 'INBOX');
      try {
        // 搜索未读邮件的 UID
        const unseenUids = await client.search({ seen: false }, { uid: true });
        if (!unseenUids || !Array.isArray(unseenUids) || unseenUids.length === 0) {
          lastCheckAt = new Date().toISOString();
          return;
        }

        // 限制最多处理 10 封
        const uidsToFetch = unseenUids.slice(0, 10);

        // 使用 fetchAll 获取原始邮件源码（避免在 fetch 循环中执行其他 IMAP 操作导致死锁）
        const messages = await client.fetchAll(uidsToFetch, {
          source: true,
        }, { uid: true });

        for (const msg of messages) {
          try {
            if (!msg.source) continue;
            // 使用 mailparser 的 simpleParser 解析原始邮件源码
            const parsed = await simpleParser(msg.source);
            await processEmail(db, emailConfig, parsed, msg.uid);
          } catch (err) {
            console.error('[Communication] Failed to process email:', err);
          }
        }
      } finally {
        lock.release();
      }
      await client.logout();
    } catch (err) {
      console.error('[Communication] IMAP check failed:', err);
    }
  } finally {
    isChecking = false;
  }

  lastCheckAt = new Date().toISOString();
}

// ========== 启动监控 ==========
function startMonitor(db: sqlite3.Database) {
  if (monitorInterval) {
    clearInterval(monitorInterval);
  }

  monitorRunning = true;
  successCount = 0;
  failCount = 0;

  const check = async () => {
    try {
      // 重新读取配置以获取最新监控间隔
      const config = await dbGet<any>(db, 'SELECT monitor_interval FROM email_configs WHERE id = ?', ['default']);
      const intervalSec = config?.monitor_interval || 300;
      const intervalMs = intervalSec * 1000;

      await checkEmails(db);

      // 仅当间隔真正变化时才重启定时器（避免不可靠的 _idleTimeout 比较）
      if (currentMonitorIntervalMs !== intervalMs) {
        currentMonitorIntervalMs = intervalMs;
        clearInterval(monitorInterval!);
        monitorInterval = setInterval(check, intervalMs);
      }
    } catch (err) {
      console.error('[Communication] Monitor check error:', err);
    }
  };

  // 首次立即检查
  check();

  // 使用配置的间隔轮询
  const config = dbGet<any>(db, 'SELECT monitor_interval FROM email_configs WHERE id = ?', ['default']);
  config.then(c => {
    const intervalMs = (c?.monitor_interval || 300) * 1000;
    currentMonitorIntervalMs = intervalMs;
    monitorInterval = setInterval(check, intervalMs);
  }).catch(() => {
    currentMonitorIntervalMs = 300_000;
    monitorInterval = setInterval(check, 300_000);
  });

  // 通知渲染进程
  const win = BrowserWindow.getAllWindows()[0];
  if (win && !win.isDestroyed()) {
    win.webContents.send('communication:monitor-event', { type: 'started' });
  }
}

// ========== 停止监控 ==========
function stopMonitor() {
  if (monitorInterval) {
    clearInterval(monitorInterval);
    monitorInterval = null;
  }
  monitorRunning = false;
  currentMonitorIntervalMs = null;

  // 通知渲染进程
  const win = BrowserWindow.getAllWindows()[0];
  if (win && !win.isDestroyed()) {
    win.webContents.send('communication:monitor-event', { type: 'stopped' });
  }
}

// ========== 注册所有 IPC Handlers ==========
export function registerCommunicationHandlers(db: sqlite3.Database) {
  // 将 db 实例挂到全局，供 sendReplyEmail 中记录发送日志使用
  (global as any).__db = db;

  // 初始化数据库表（已在 db.ts 的 schema 中创建，此处做安全检查）
  db.exec(`
    CREATE TABLE IF NOT EXISTS email_configs (
      id TEXT PRIMARY KEY,
      imap_server TEXT NOT NULL,
      imap_port INTEGER DEFAULT 993,
      imap_username TEXT NOT NULL,
      imap_password TEXT NOT NULL,
      smtp_server TEXT NOT NULL,
      smtp_port INTEGER DEFAULT 465,
      smtp_username TEXT NOT NULL,
      smtp_password TEXT NOT NULL,
      monitor_enabled INTEGER DEFAULT 0,
      monitor_interval INTEGER DEFAULT 300,
      mail_folder TEXT DEFAULT 'INBOX',
      allowed_senders TEXT,
      is_active INTEGER DEFAULT 1,
      created_at TEXT,
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS communication_logs (
      id TEXT PRIMARY KEY,
      direction TEXT NOT NULL,
      channel TEXT DEFAULT 'email',
      sender TEXT NOT NULL,
      recipient TEXT NOT NULL,
      subject TEXT NOT NULL,
      content TEXT NOT NULL,
      message_id TEXT,
      reply_to_id TEXT,
      status TEXT DEFAULT 'pending',
      error_message TEXT,
      agent_response TEXT,
      received_at TEXT,
      processed_at TEXT,
      created_at TEXT
    );
  `);

  // ===== Email 配置管理 =====

  // 获取配置（密码脱敏）
  ipcMain.handle('communication:get-config', async () => {
    return getConfigMasked(db);
  });

  // 创建配置
  ipcMain.handle('communication:create-config', async (_event, args) => {
    const existing = await dbGet<any>(db, 'SELECT id FROM email_configs WHERE id = ?', ['default']);
    if (existing) {
      return { success: false, error: '配置已存在，请使用更新操作' };
    }

    const now = new Date().toISOString();
    const encryptedImapPassword = encryptPassword(args.imap_password);
    const encryptedSmtpPassword = encryptPassword(args.smtp_password);

    await dbRun(db,
      `INSERT INTO email_configs (id, imap_server, imap_port, imap_username, imap_password,
       smtp_server, smtp_port, smtp_username, smtp_password,
       monitor_enabled, monitor_interval, mail_folder, allowed_senders, is_active, created_at, updated_at)
       VALUES ('default', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      [
        args.imap_server, args.imap_port || 993, args.imap_username, encryptedImapPassword,
        args.smtp_server, args.smtp_port || 465, args.smtp_username, encryptedSmtpPassword,
        args.monitor_enabled ? 1 : 0, args.monitor_interval || 300,
        args.mail_folder || 'INBOX', args.allowed_senders || null,
        now, now
      ]
    );

    // 如果启用监控，自动启动
    if (args.monitor_enabled) {
      startMonitor(db);
    }

    return { success: true };
  });

  // 更新配置（不存在则创建）
  ipcMain.handle('communication:update-config', async (_event, args) => {
    const existing = await dbGet<any>(db, 'SELECT id FROM email_configs WHERE id = ?', ['default']);
    const now = new Date().toISOString();

    if (!existing) {
      // 不存在则创建
      const encryptedImapPassword = args.imap_password ? encryptPassword(args.imap_password) : '';
      const encryptedSmtpPassword = args.smtp_password ? encryptPassword(args.smtp_password) : '';

      await dbRun(db,
        `INSERT INTO email_configs (id, imap_server, imap_port, imap_username, imap_password,
         smtp_server, smtp_port, smtp_username, smtp_password,
         monitor_enabled, monitor_interval, mail_folder, allowed_senders, is_active, created_at, updated_at)
         VALUES ('default', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        [
          args.imap_server, args.imap_port || 993, args.imap_username, encryptedImapPassword,
          args.smtp_server, args.smtp_port || 465, args.smtp_username, encryptedSmtpPassword,
          args.monitor_enabled ? 1 : 0, args.monitor_interval || 300,
          args.mail_folder || 'INBOX', args.allowed_senders || null,
          now, now
        ]
      );
    } else {
      // 更新已有配置
      const updates: string[] = [];
      const values: any[] = [];

      const allowedFields: Record<string, string> = {
        imap_server: 'imap_server',
        imap_port: 'imap_port',
        imap_username: 'imap_username',
        smtp_server: 'smtp_server',
        smtp_port: 'smtp_port',
        smtp_username: 'smtp_username',
        monitor_enabled: 'monitor_enabled',
        monitor_interval: 'monitor_interval',
        mail_folder: 'mail_folder',
        allowed_senders: 'allowed_senders',
        is_active: 'is_active',
      };

      for (const [key, column] of Object.entries(allowedFields)) {
        if (args[key] !== undefined) {
          updates.push(`${column} = ?`);
          if (key === 'monitor_enabled') {
            values.push(args[key] ? 1 : 0);
          } else {
            values.push(args[key]);
          }
        }
      }

      // 密码单独处理（需要加密）
      if (args.imap_password && args.imap_password !== '••••••••') {
        updates.push('imap_password = ?');
        values.push(encryptPassword(args.imap_password));
      }
      if (args.smtp_password && args.smtp_password !== '••••••••') {
        updates.push('smtp_password = ?');
        values.push(encryptPassword(args.smtp_password));
      }

      if (updates.length === 0) return { success: true };

      updates.push('updated_at = ?');
      values.push(now);
      values.push('default');

      await dbRun(db, `UPDATE email_configs SET ${updates.join(', ')} WHERE id = ?`, values);
    }

    // 配置更新后，若监控正在运行，自动重启以应用新配置
    if (monitorRunning) {
      stopMonitor();
      const updatedConfig = await dbGet<any>(db, 'SELECT monitor_enabled FROM email_configs WHERE id = ?', ['default']);
      if (updatedConfig?.monitor_enabled) {
        startMonitor(db);
      }
    } else {
      // 监控未运行但配置启用了监控，自动启动
      const updatedConfig = await dbGet<any>(db, 'SELECT monitor_enabled FROM email_configs WHERE id = ?', ['default']);
      if (updatedConfig?.monitor_enabled) {
        startMonitor(db);
      }
    }

    return { success: true };
  });

  // 测试连接
  ipcMain.handle('communication:test-connection', async (_event, args) => {
    const result: { imap?: { success: boolean; error?: string }; smtp?: { success: boolean; error?: string } } = {};

    // 获取密码：如果传入的是脱敏占位符，则使用数据库中的加密密码
    let imapPassword = args.imap_password;
    let smtpPassword = args.smtp_password;

    if (imapPassword === '••••••••' || !imapPassword) {
      const config = await dbGet<any>(db, 'SELECT imap_password FROM email_configs WHERE id = ?', ['default']);
      imapPassword = config ? decryptPassword(config.imap_password) : '';
    }
    if (smtpPassword === '••••••••' || !smtpPassword) {
      const config = await dbGet<any>(db, 'SELECT smtp_password FROM email_configs WHERE id = ?', ['default']);
      smtpPassword = config ? decryptPassword(config.smtp_password) : '';
    }

    if (args.test_type === 'imap' || args.test_type === 'all') {
      result.imap = await testImapConnection({
        imap_server: args.imap_server,
        imap_port: args.imap_port || 993,
        imap_username: args.imap_username,
        imap_password: imapPassword,
      });
    }

    if (args.test_type === 'smtp' || args.test_type === 'all') {
      result.smtp = await testSmtpConnection({
        smtp_server: args.smtp_server,
        smtp_port: args.smtp_port || 465,
        smtp_username: args.smtp_username,
        smtp_password: smtpPassword,
      });
    }

    return result;
  });

  // ===== 监控控制 =====

  // 启动监控
  ipcMain.handle('communication:start-monitor', async () => {
    const config = await dbGet<any>(db, 'SELECT * FROM email_configs WHERE id = ?', ['default']);
    if (!config || !config.is_active) {
      return { success: false, error: 'Email 配置不存在或未激活' };
    }

    // 更新配置中的 monitor_enabled 标记
    await dbRun(db, 'UPDATE email_configs SET monitor_enabled = 1, updated_at = ? WHERE id = ?', [new Date().toISOString(), 'default']);

    startMonitor(db);
    return { success: true };
  });

  // 停止监控
  ipcMain.handle('communication:stop-monitor', async () => {
    // 更新配置中的 monitor_enabled 标记
    await dbRun(db, 'UPDATE email_configs SET monitor_enabled = 0, updated_at = ? WHERE id = ?', [new Date().toISOString(), 'default']);

    stopMonitor();
    return { success: true };
  });

  // 获取监控状态
  ipcMain.handle('communication:get-monitor-status', async () => {
    const config = await dbGet<any>(db, 'SELECT monitor_enabled, monitor_interval FROM email_configs WHERE id = ?', ['default']);

    const nextCheckAt = monitorRunning && lastCheckAt && config?.monitor_interval
      ? new Date(new Date(lastCheckAt).getTime() + config.monitor_interval * 1000).toISOString()
      : null;

    return {
      isRunning: monitorRunning,
      isEnabled: !!config?.monitor_enabled,
      monitorInterval: config?.monitor_interval || 300,
      lastCheckAt,
      nextCheckAt,
      successCount,
      failCount,
    };
  });

  // ===== 调试功能 =====

  // 列出邮箱文件夹
  ipcMain.handle('communication:list-folders', async () => {
    const emailConfig = await getDecryptedConfig(db);
    if (!emailConfig) {
      return { success: false, error: 'Email 配置不存在' };
    }

    const client = new ImapFlow({
      host: emailConfig.imap_server,
      port: emailConfig.imap_port,
      secure: emailConfig.imap_port === 993,
      auth: {
        user: emailConfig.imap_username,
        pass: emailConfig.imap_password,
      },
      logger: false as any,
    });

    try {
      await client.connect();
      const folders = await client.list();
      await client.logout();
      return {
        success: true,
        folders: folders.map(f => ({ name: f.name, path: f.path, delimiter: f.delimiter })),
      };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 手动检查邮件
  ipcMain.handle('communication:check-emails', async (_event, args) => {
    const emailConfig = await getDecryptedConfig(db);
    if (!emailConfig) {
      return { success: false, error: 'Email 配置不存在', count: 0, emails: [] };
    }

    const client = new ImapFlow({
      host: emailConfig.imap_server,
      port: emailConfig.imap_port,
      secure: emailConfig.imap_port === 993,
      auth: {
        user: emailConfig.imap_username,
        pass: emailConfig.imap_password,
      },
      logger: false as any,
    });

    try {
      await client.connect();
      const lock = await client.getMailboxLock(emailConfig.mail_folder || 'INBOX');
      try {
        const searchCriteria = args?.include_read ? {} : { seen: false };
        const messages = client.fetch(searchCriteria, { source: false, envelope: true });
        const emails: any[] = [];

        for await (const msg of messages) {
          if (emails.length >= 10) break;
          emails.push({
            from: msg.envelope?.from?.[0]?.address || 'unknown',
            subject: msg.envelope?.subject || '(无主题)',
            date: msg.envelope?.date?.toISOString() || null,
            preview: '', // IMAP flow 不直接提供正文预览，需单独获取
          });
        }

        await client.logout();
        return { success: true, count: emails.length, emails };
      } finally {
        lock.release();
      }
    } catch (err: any) {
      return { success: false, error: err.message, count: 0, emails: [] };
    }
  });

  // 发送邮件
  ipcMain.handle('communication:send-email', async (_event, args) => {
    const emailConfig = await getDecryptedConfig(db);
    if (!emailConfig) {
      return { success: false, error: 'Email 配置不存在' };
    }

    try {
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

      // 记录发送日志
      const logId = randomUUID();
      const now = new Date().toISOString();
      await dbRun(db,
        `INSERT INTO communication_logs (id, direction, channel, sender, recipient, subject, content, status, processed_at, created_at)
         VALUES (?, 'outbound', 'email', ?, ?, ?, ?, 'processed', ?, ?)`,
        [logId, emailConfig.smtp_username, args.to, args.subject, args.body.substring(0, 10000), now, now]
      );

      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // ===== 通信日志 =====

  // 获取日志列表
  ipcMain.handle('communication:list-logs', async (_event, args) => {
    let sql = `SELECT * FROM communication_logs WHERE 1=1`;
    const params: any[] = [];

    if (args?.direction) {
      sql += ` AND direction = ?`;
      params.push(args.direction);
    }
    if (args?.status) {
      sql += ` AND status = ?`;
      params.push(args.status);
    }

    sql += ` ORDER BY created_at DESC`;

    // 分页
    const limit = args?.limit || 50;
    const offset = args?.offset || 0;
    sql += ` LIMIT ? OFFSET ?`;
    params.push(limit, offset);

    return dbAll(db, sql, params);
  });

  // 获取日志详情
  ipcMain.handle('communication:get-log', async (_event, args: { id: string }) => {
    return dbGet(db, `SELECT * FROM communication_logs WHERE id = ?`, [args.id]);
  });

  // 获取日志总数（用于分页计算）
  ipcMain.handle('communication:get-log-count', async (_event, args) => {
    let sql = `SELECT COUNT(*) as total FROM communication_logs WHERE 1=1`;
    const params: any[] = [];

    if (args?.direction) {
      sql += ` AND direction = ?`;
      params.push(args.direction);
    }
    if (args?.status) {
      sql += ` AND status = ?`;
      params.push(args.status);
    }

    const result = await dbGet<any>(db, sql, params);
    return result?.total || 0;
  });

  // 清空所有日志
  ipcMain.handle('communication:clear-logs', async () => {
    try {
      await dbRun(db, 'DELETE FROM communication_logs');
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // ===== 应用启动时自动启动监控 =====
  dbGet<any>(db, 'SELECT monitor_enabled, is_active FROM email_configs WHERE id = ?', ['default']).then(config => {
    if (config?.monitor_enabled && config?.is_active) {
      startMonitor(db);
      console.log('[Communication] Auto-started monitor on app launch');
    }
  }).catch(err => {
    console.error('[Communication] Failed to check auto-start config:', err);
  });
}

// 导出停止监控函数，供 onDisable 调用
export function stopCommunicationMonitor() {
  stopMonitor();
}
