/**
 * 远程会话服务（remote-session-service，方案 P1，见 docs/remote-session-design.md 第 5~8/11/13 节）
 *
 * 职责：
 * 1. HTTP 静态服务：托管 Web 联调测试页（electron/remote-web/，开发期协议验证脚手架，非交付物）
 * 2. WebSocket 服务：与移动端的双向实时通道（ws 库 noServer + upgrade，与 HTTP 共享端口）
 * 3. 配对与认证：两段式（pair_token 短时效一次性 → device_token 长期，服务端只存 SHA-256 哈希）
 * 4. 会话调度：chat.send → 写库 → 查历史 → runAgentSession → chat.done（P1 非流式，P2 接入 onDelta）
 * 5. 日志与会话存储：remote_messages / remote_devices 表
 *
 * 安全基线（按公网标准设计，见第 8 节）：
 * - 认证超时 5s 断连；认证失败 IP 级计数，5 次锁 5 分钟
 * - 连接级频控：10s 内最多 10 条消息，超 3 倍硬断连；全局最大并发连接 4
 * - 单条消息 32KB 上限
 */
import { ipcMain, BrowserWindow, Notification, app } from 'electron';
// P2：远程会话事件改为广播，mini 常驻窗口也要能显示连接状态
import { broadcastToAllWindows } from '../agent-status-bus';
import type sqlite3 from 'sqlite3';
import { createServer, type Server } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import { randomUUID, randomBytes, createHash } from 'crypto';
import { networkInterfaces } from 'os';
import path from 'path';
import fs from 'fs';
import { runAgentSession, MAX_HISTORY_MESSAGES } from '../agent-session';
import type { AgentSessionHistoryMessage } from '../agent-session';

// ========== 常量 ==========
const DEFAULT_PORT = 27392;

/** 配对码时效（5 分钟，一次性） */
const PAIR_TOKEN_TTL_MS = 5 * 60 * 1000;
/** 认证超时：连接建立后 5s 内必须完成 auth */
const AUTH_TIMEOUT_MS = 5 * 1000;
/** 全局最大并发连接数 */
const MAX_CONNECTIONS = 4;
/** 连接级频控窗口与上限：单连接 10s 内最多 10 条消息 */
const RATE_WINDOW_MS = 10 * 1000;
const RATE_MAX_MESSAGES = 10;
/** 频控硬断连阈值（超上限 3 倍视为洪泛，直接断连） */
const RATE_HARD_LIMIT = RATE_MAX_MESSAGES * 3;
/** 单条消息长度上限（32KB） */
const MAX_MESSAGE_BYTES = 32 * 1024;
/** IP 级认证失败锁定：5 次失败锁 5 分钟 */
const IP_FAIL_LIMIT = 5;
const IP_LOCK_MS = 5 * 60 * 1000;

// ========== 模块状态（仿照 communication-service 的管理模式） ==========
let httpServer: Server | null = null;
let wss: WebSocketServer | null = null;
let serviceRunning = false;
let currentPort: number | null = null;
let dbRef: sqlite3.Database | null = null;

/** 待使用配对码（内存态：5 分钟时效 + 使用即删，服务重启自然失效） */
const pairTokens = new Map<string, { expiresAt: number }>();

/** IP 级认证失败计数（内存态，含锁定截止时间） */
const ipFails = new Map<string, { count: number; lockedUntil: number }>();

/** 活跃连接信息 */
interface ConnInfo {
  ip: string;
  authenticated: boolean;
  deviceId?: string;
  deviceName?: string;
  /** 频控固定窗口 */
  windowStart: number;
  msgCount: number;
  /** 同一连接同时只处理一条 chat.send */
  processing: boolean;
}
const connections = new Map<WebSocket, ConnInfo>();

// ========== 数据库工具函数（模块自持） ==========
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

// ========== 通用工具 ==========
/** SHA-256 哈希（服务端只存 token 哈希，数据库泄露不等于凭证泄露） */
function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** 获取本机局域网 IPv4 地址列表（供配置页展示访问地址） */
function getLanIps(): string[] {
  const result: string[] = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const ni of list || []) {
      if (ni.family === 'IPv4' && !ni.internal) {
        result.push(ni.address);
      }
    }
  }
  return result;
}

/**
 * 挑选主局域网 IP（用于生成配对 URL）。
 * 过滤常见虚拟网卡段，避免手机扫码连到 VirtualBox/ICS/Docker 虚拟地址：
 * - 192.168.56.*  VirtualBox Host-Only 默认段
 * - 192.168.137.* Windows 移动热点/ICS 默认段
 * - 169.254.*     链路本地地址
 */
function pickPrimaryLanIp(): string | null {
  const ips = getLanIps().filter(ip =>
    !ip.startsWith('192.168.56.') &&
    !ip.startsWith('192.168.137.') &&
    !ip.startsWith('169.254.')
  );
  return ips[0] || null;
}

/** 安全发送 JSON 帧（连接已关闭时静默跳过） */
function sendSafe(ws: WebSocket, obj: any): void {
  if (ws.readyState === WebSocket.OPEN) {
    try {
      ws.send(JSON.stringify(obj));
    } catch (e) {
      console.error('[RemoteSession] Send failed:', e);
    }
  }
}

/** 通知所有窗口（remote-session:event，事件类型见 5.2 节；mini 也要能显示连接状态） */
function notifyRender(type: string, payload?: any): void {
  broadcastToAllWindows('remote-session:event', { type, ...(payload || {}) });
}

/** 系统通知（陌生设备配对等安全感知事件，复用 communication-service 的通知模式） */
function sendSystemNotification(title: string, body: string): void {
  try {
    if (Notification.isSupported()) {
      const iconPath = app.isPackaged
        ? path.join(process.resourcesPath, 'icon.ico')
        : path.join(__dirname, '../../build/icon.ico');
      new Notification({ title, body, icon: iconPath }).show();
    }
  } catch (e) {
    console.error('[RemoteSession] Notification failed:', e);
  }
}

// ========== 配对码管理 ==========

/**
 * 生成一次性配对码（需服务运行中）。
 * 二维码/手输内容：http://<LAN-IP>:<port>/?pair=<pair_token>（见 6.1 节配对流程）
 */
function generatePairToken(): { token: string; url: string; expiresAt: number } | null {
  if (!serviceRunning) return null;

  const token = randomBytes(32).toString('base64url');
  const expiresAt = Date.now() + PAIR_TOKEN_TTL_MS;
  pairTokens.set(token, { expiresAt });

  // 配对 URL 用主 IP（过滤虚拟网卡段），手机扫码才能路由到真实局域网
  const lanIp = pickPrimaryLanIp() || getLanIps()[0] || '127.0.0.1';
  const url = `http://${lanIp}:${currentPort}/?pair=${token}`;
  return { token, url, expiresAt };
}

/** 清理过期配对码（避免 Map 无限增长） */
function prunePairTokens(): void {
  const now = Date.now();
  for (const [token, info] of pairTokens) {
    if (info.expiresAt < now) pairTokens.delete(token);
  }
}

// ========== IP 失败计数（公网暴力认证防护） ==========

function isIpLocked(ip: string): boolean {
  const f = ipFails.get(ip);
  return !!f && f.lockedUntil > Date.now();
}

/** 记录一次认证失败；达到阈值则锁定 5 分钟并返回 true */
function recordAuthFail(ip: string): boolean {
  const f = ipFails.get(ip) || { count: 0, lockedUntil: 0 };
  f.count += 1;
  if (f.count >= IP_FAIL_LIMIT) {
    f.lockedUntil = Date.now() + IP_LOCK_MS;
    f.count = 0; // 锁定后重新计数
    console.warn(`[RemoteSession] IP ${ip} locked for 5min (auth failures)`);
  }
  ipFails.set(ip, f);
  return f.lockedUntil > Date.now();
}

// ========== 会话历史查询 ==========

/**
 * 查询指定会话的历史（近 N 条，时间升序）。
 * 仅纳入 status='processed' 的成功轮次；当前正在处理的消息为 processing 状态，天然排除自身。
 * （与邮件通道 P0 改造的排除策略同款，见方案 9.2/10.2 节）
 */
async function loadSessionHistory(
  sessionId: string
): Promise<AgentSessionHistoryMessage[]> {
  const rows = await dbAll<any>(
    dbRef!,
    `SELECT role, content FROM remote_messages
     WHERE session_id = ? AND status = 'processed'
     ORDER BY created_at DESC, rowid DESC
     LIMIT ?`,
    [sessionId, MAX_HISTORY_MESSAGES]
  );
  // 逆序翻转为时间升序；表中 role 即 user/assistant，直接映射
  return rows.reverse().map(r => ({ role: r.role, content: r.content }));
}

// ========== WS 消息处理 ==========

/** 认证处理：pair_token 走配对流程换发 device_token；device_token 直接校验 */
async function handleAuth(ws: WebSocket, info: ConnInfo, msg: any): Promise<void> {
  if (info.authenticated) {
    sendSafe(ws, { v: 1, type: 'auth.error', error: '连接已认证，无需重复认证' });
    return;
  }
  const token = typeof msg.token === 'string' ? msg.token : '';
  if (!token) {
    authFail(ws, info, '缺少 token');
    return;
  }

  // ---- 分支一：配对码（一次性 + 5 分钟时效） ----
  prunePairTokens();
  const pair = pairTokens.get(token);
  if (pair) {
    pairTokens.delete(token); // 一次性：无论后续成败均作废
    if (Date.now() > pair.expiresAt) {
      authFail(ws, info, '配对码已过期');
      return;
    }

    // 换发长期 device_token（48 字节随机），服务端仅存哈希
    const deviceToken = randomBytes(48).toString('base64url');
    const deviceId = randomUUID();
    // 设备名：配对端可随 auth 上报（协议 v1 可选字段），缺省自动生成
    const deviceName = (typeof msg.name === 'string' && msg.name.trim())
      ? msg.name.trim().substring(0, 50)
      : `设备-${randomBytes(2).toString('hex').toUpperCase()}`;
    const now = new Date().toISOString();

    await dbRun(dbRef!,
      `INSERT INTO remote_devices (id, name, token_hash, is_active, paired_at, last_seen_at)
       VALUES (?, ?, ?, 1, ?, ?)`,
      [deviceId, deviceName, sha256(deviceToken), now, now]
    );

    // 标记连接已认证
    info.authenticated = true;
    info.deviceId = deviceId;
    info.deviceName = deviceName;

    // 配对成功即时系统通知（陌生设备配对感知，见第 8 节）
    sendSystemNotification('远程会话', `新设备「${deviceName}」完成配对`);
    notifyRender('device-paired', { deviceId, deviceName });

    // 回传 device_token 供 App 持久化（协议 6.1 节流程）
    sendSafe(ws, { v: 1, type: 'auth.ok', device_name: deviceName, device_token: deviceToken });
    console.log(`[RemoteSession] Device paired: ${deviceName} (${deviceId})`);
    return;
  }

  // ---- 分支二：设备 token（校验哈希 + 激活状态） ----
  const device = await dbGet<any>(
    dbRef!,
    'SELECT * FROM remote_devices WHERE token_hash = ? AND is_active = 1 LIMIT 1',
    [sha256(token)]
  );
  if (device) {
    info.authenticated = true;
    info.deviceId = device.id;
    info.deviceName = device.name;
    await dbRun(dbRef!, 'UPDATE remote_devices SET last_seen_at = ? WHERE id = ?',
      [new Date().toISOString(), device.id]);

    sendSafe(ws, { v: 1, type: 'auth.ok', device_name: device.name });
    notifyRender('device-connected', { deviceId: device.id, deviceName: device.name });
    return;
  }

  authFail(ws, info, 'token 无效');
}

/** 认证失败：计数 + 回错 + 断连 */
function authFail(ws: WebSocket, info: ConnInfo, reason: string): void {
  const locked = recordAuthFail(info.ip);
  sendSafe(ws, { v: 1, type: 'auth.error', error: locked ? '认证失败次数过多，IP 已锁定 5 分钟' : reason });
  ws.close(4003, 'auth failed');
}

/** 对话消息处理：chat.ack → 查历史 → runAgentSession → chat.done（P1 非流式） */
async function handleChatSend(ws: WebSocket, info: ConnInfo, msg: any): Promise<void> {
  if (!info.authenticated) {
    sendSafe(ws, { v: 1, type: 'chat.error', error: '未认证' });
    return;
  }
  // 并发限制：同一连接同时只处理一条 chat.send（协议要点）
  if (info.processing) {
    sendSafe(ws, { v: 1, type: 'chat.error', error: 'busy' });
    return;
  }
  const content = typeof msg.content === 'string' ? msg.content : '';
  if (!content.trim()) {
    sendSafe(ws, { v: 1, type: 'chat.error', error: '消息内容不能为空' });
    return;
  }
  // session_id 由客户端控制；为空则服务端新建
  const sessionId = (typeof msg.session_id === 'string' && msg.session_id.trim())
    ? msg.session_id.trim()
    : randomUUID();
  const userMsgId = randomUUID();
  const now = new Date().toISOString();

  info.processing = true;
  try {
    // 先写 user 消息（processing 状态），ack 回传服务端 message_id 与 session_id
    await dbRun(dbRef!,
      `INSERT INTO remote_messages (id, session_id, device_id, role, content, status, created_at)
       VALUES (?, ?, ?, 'user', ?, 'processing', ?)`,
      [userMsgId, sessionId, info.deviceId || null, content.substring(0, MAX_MESSAGE_BYTES), now]
    );
    sendSafe(ws, { v: 1, type: 'chat.ack', message_id: userMsgId, session_id: sessionId });
    notifyRender('message', { session_id: sessionId, role: 'user', content: content.substring(0, 200) });

    // 查会话历史（当前消息 processing 状态天然排除，不会重复注入）
    const history = await loadSessionHistory(sessionId);

    // 调用共享 Agent 会话执行：
    // - WS 通道不排除 communication_send_email（Agent 在远程会话中可代用户发邮件，见 9.1 节）
    // - P2 流式：onDelta 逐分片推 chat.delta（seq 单调递增），客户端以 chat.done 全文自愈丢分片（7.2 节）
    // - replyMsgId 需在生成前确定：delta 与 done 共用同一 message_id，客户端据此定位同一条消息
    const replyMsgId = randomUUID();
    const { content: reply, truncated } = await runAgentSession(dbRef!, {
      prompt: content,
      history,
      onDelta: (delta, seq) => {
        sendSafe(ws, { v: 1, type: 'chat.delta', message_id: replyMsgId, session_id: sessionId, seq, delta });
      },
    });

    // 达到轮次上限时为进度总结而非最终答复，留一条日志便于排查「回复不完整」
    if (truncated) {
      console.warn(`[RemoteSession] Agent 达到工具轮次上限，回复为进度总结（会话: ${sessionId}）`);
    }

    // 写 assistant 消息并落定 user 消息状态
    const doneAt = new Date().toISOString();
    await dbRun(dbRef!,
      `INSERT INTO remote_messages (id, session_id, device_id, role, content, status, created_at)
       VALUES (?, ?, ?, 'assistant', ?, 'processed', ?)`,
      [replyMsgId, sessionId, info.deviceId || null, reply.substring(0, MAX_MESSAGE_BYTES), doneAt]
    );
    await dbRun(dbRef!,
      `UPDATE remote_messages SET status = 'processed' WHERE id = ?`,
      [userMsgId]
    );

    // chat.done 携带完整文本（客户端以 done 为准，自愈丢分片，见 7.2 节）
    sendSafe(ws, { v: 1, type: 'chat.done', message_id: replyMsgId, session_id: sessionId, content: reply });
    notifyRender('message', { session_id: sessionId, role: 'assistant', content: reply.substring(0, 200) });
  } catch (err: any) {
    // 处理失败：user 消息落定 error 状态，回 chat.error
    await dbRun(dbRef!,
      `UPDATE remote_messages SET status = 'error', error_message = ? WHERE id = ?`,
      [err.message || String(err), userMsgId]
    ).catch(() => undefined); // 落库失败不掩盖原始错误
    sendSafe(ws, { v: 1, type: 'chat.error', message_id: userMsgId, session_id: sessionId, error: err.message || '处理失败' });
  } finally {
    info.processing = false;
  }
}

/** 历史拉取（断线恢复、翻页；before 为消息 id 游标，取更早的 limit 条） */
async function handleHistoryList(ws: WebSocket, info: ConnInfo, msg: any): Promise<void> {
  if (!info.authenticated) {
    sendSafe(ws, { v: 1, type: 'chat.error', error: '未认证' });
    return;
  }
  const sessionId = typeof msg.session_id === 'string' ? msg.session_id.trim() : '';
  if (!sessionId) {
    sendSafe(ws, { v: 1, type: 'chat.error', error: '缺少 session_id' });
    return;
  }
  const limit = Math.min(Math.max(1, Number(msg.limit) || 50), 50);

  let rows: any[];
  if (msg.before) {
    // 游标翻页：取 anchor 消息 created_at 之前的记录（rowid 兜底同毫秒排序稳定性）
    const anchor = await dbGet<any>(
      dbRef!,
      'SELECT created_at, rowid AS anchor_rowid FROM remote_messages WHERE session_id = ? AND id = ?',
      [sessionId, msg.before]
    );
    if (!anchor) {
      sendSafe(ws, { v: 1, type: 'history.items', items: [] });
      return;
    }
    rows = await dbAll<any>(
      dbRef!,
      `SELECT id, role, content, created_at FROM remote_messages
       WHERE session_id = ? AND status = 'processed'
         AND (created_at < ? OR (created_at = ? AND rowid < ?))
       ORDER BY created_at DESC, rowid DESC
       LIMIT ?`,
      [sessionId, anchor.created_at, anchor.created_at, anchor.anchor_rowid, limit]
    );
  } else {
    rows = await dbAll<any>(
      dbRef!,
      `SELECT id, role, content, created_at FROM remote_messages
       WHERE session_id = ? AND status = 'processed'
       ORDER BY created_at DESC, rowid DESC
       LIMIT ?`,
      [sessionId, limit]
    );
  }

  // 逆序翻转为时间升序，便于客户端逐条 append
  sendSafe(ws, {
    v: 1,
    type: 'history.items',
    items: rows.reverse().map(r => ({
      id: r.id, role: r.role, content: r.content, created_at: r.created_at,
    })),
  });
}

/** 连接级消息分发（v 字段 P1 宽松处理：仅按 type 分发，为协议演进预留） */
async function dispatchMessage(ws: WebSocket, info: ConnInfo, raw: Buffer): Promise<void> {
  // 单条消息长度上限（字节）
  if (raw.length > MAX_MESSAGE_BYTES) {
    ws.close(1009, 'message too large');
    return;
  }

  // 连接级频控（固定窗口）
  const now = Date.now();
  if (now - info.windowStart > RATE_WINDOW_MS) {
    info.windowStart = now;
    info.msgCount = 0;
  }
  info.msgCount += 1;
  if (info.msgCount > RATE_HARD_LIMIT) {
    // 大幅超限视为洪泛，直接断连
    ws.close(1008, 'rate limit');
    return;
  }
  if (info.msgCount > RATE_MAX_MESSAGES) {
    sendSafe(ws, { v: 1, type: 'chat.error', error: '消息过于频繁，请稍后再试' });
    return;
  }

  // JSON 解析
  let msg: any;
  try {
    msg = JSON.parse(raw.toString('utf8'));
  } catch {
    sendSafe(ws, { v: 1, type: 'chat.error', error: '消息格式错误（非 JSON）' });
    return;
  }

  try {
    switch (msg.type) {
      case 'auth':
        await handleAuth(ws, info, msg);
        break;
      case 'chat.send':
        await handleChatSend(ws, info, msg);
        break;
      case 'history.list':
        await handleHistoryList(ws, info, msg);
        break;
      case 'ping':
        sendSafe(ws, { v: 1, type: 'pong' });
        break;
      default:
        sendSafe(ws, { v: 1, type: 'chat.error', error: `未知消息类型: ${msg.type}` });
    }
  } catch (err: any) {
    console.error('[RemoteSession] Message dispatch error:', err);
    sendSafe(ws, { v: 1, type: 'chat.error', error: err.message || '服务端内部错误' });
  }
}

// ========== 连接生命周期 ==========

function handleConnection(ws: WebSocket, request: any): void {
  // 提取客户端 IP（兼容 IPv6 mapped 格式）
  const rawIp = request.socket.remoteAddress || 'unknown';
  const ip = rawIp.replace(/^::ffff:/, '');

  // 全局并发连接数限制
  if (connections.size >= MAX_CONNECTIONS) {
    ws.close(1013, 'max connections');
    return;
  }
  // IP 锁定检查（认证失败 5 次锁定期间直接拒绝）
  if (isIpLocked(ip)) {
    ws.close(4003, 'ip locked');
    return;
  }

  const info: ConnInfo = {
    ip,
    authenticated: false,
    windowStart: Date.now(),
    msgCount: 0,
    processing: false,
  };
  connections.set(ws, info);

  // 认证超时：5s 内未完成 auth 视为非法连接（6.2 节）
  const authTimer = setTimeout(() => {
    if (!info.authenticated) {
      ws.close(4001, 'auth timeout');
    }
  }, AUTH_TIMEOUT_MS);

  ws.on('message', (data: Buffer) => {
    void dispatchMessage(ws, info, data);
  });

  ws.on('close', () => {
    clearTimeout(authTimer);
    connections.delete(ws);
    if (info.authenticated) {
      notifyRender('device-disconnected', { deviceId: info.deviceId, deviceName: info.deviceName });
    }
  });

  ws.on('error', (err: Error) => {
    console.error(`[RemoteSession] WS error from ${ip}:`, err.message);
  });
}

// ========== 服务启停 ==========

/**
 * 启动服务：HTTP 静态服务（联调页）+ WebSocket（/ws 路径），共享端口，监听 0.0.0.0。
 * 监听失败（如端口占用）返回错误信息，不阻塞应用启动（13 节）。
 */
async function startService(db: sqlite3.Database): Promise<{ success: boolean; error?: string }> {
  if (serviceRunning) return { success: true };

  const config = await dbGet<any>(db, 'SELECT * FROM remote_session_configs WHERE id = ?', ['default']);
  const port = config?.port || DEFAULT_PORT;

  // HTTP 服务：托管联调测试页（单文件页；所有 GET 均返回该页，浏览器可直接打开配对 URL）
  // 注意：本模块编译后位于 dist-electron/extension-tools/，须两级向上回到应用根再进 electron/remote-web
  //（与 communication-service 解析 build/icon.ico 的相对层级一致；打包后 app.asar 内结构相同）
  const server = createServer((req, res) => {
    if (req.method === 'GET') {
      const htmlPath = path.join(__dirname, '../../electron/remote-web/index.html');
      fs.readFile(htmlPath, (err, data) => {
        if (err) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Not Found');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(data);
      });
    } else {
      res.writeHead(405);
      res.end('Method Not Allowed');
    }
  });

  // WebSocket 与 HTTP 共享端口（noServer + upgrade 方式）
  const wssInstance = new WebSocketServer({ noServer: true });
  server.on('upgrade', (request, socket, head) => {
    try {
      const { pathname } = new URL(request.url || '/', 'http://localhost');
      if (pathname === '/ws') {
        wssInstance.handleUpgrade(request, socket, head, (ws) => {
          wssInstance.emit('connection', ws, request);
        });
      } else {
        socket.destroy();
      }
    } catch (e) {
      console.error('[RemoteSession] Upgrade error:', e);
      socket.destroy();
    }
  });

  wssInstance.on('connection', handleConnection);

  return new Promise((resolve) => {
    server.once('error', (err: NodeJS.ErrnoException) => {
      // 端口冲突等监听失败：报告错误，不阻塞应用
      console.error(`[RemoteSession] Listen failed on port ${port}:`, err.message);
      try { wssInstance.close(); } catch { /* ignore */ }
      resolve({ success: false, error: `端口 ${port} 监听失败：${err.message}` });
    });
    server.listen(port, '0.0.0.0', () => {
      httpServer = server;
      wss = wssInstance;
      serviceRunning = true;
      currentPort = port;
      dbRef = db;
      console.log(`[RemoteSession] Service started on 0.0.0.0:${port} (ws path: /ws)`);
      notifyRender('started', { port });
      resolve({ success: true });
    });
  });
}

/** 停止服务：断开全部连接、清理配对码、关闭监听 */
function stopService(): void {
  if (!serviceRunning) return;

  // 断开所有客户端连接
  for (const ws of connections.keys()) {
    try { ws.close(1001, 'service stopping'); } catch { /* ignore */ }
  }
  connections.clear();
  pairTokens.clear();

  if (wss) {
    try { wss.close(); } catch { /* ignore */ }
    wss = null;
  }
  if (httpServer) {
    try { httpServer.close(); } catch { /* ignore */ }
    httpServer = null;
  }
  serviceRunning = false;
  currentPort = null;
  console.log('[RemoteSession] Service stopped');
  notifyRender('stopped');
}

/** 重启服务（配置变更后应用新端口） */
async function restartService(db: sqlite3.Database): Promise<{ success: boolean; error?: string }> {
  stopService();
  return startService(db);
}

// ========== 配置读写 ==========

async function getConfig(db: sqlite3.Database): Promise<any> {
  const config = await dbGet<any>(db, 'SELECT * FROM remote_session_configs WHERE id = ?', ['default']);
  return config || { id: 'default', enabled: 0, port: DEFAULT_PORT, tls_mode: 'off' };
}

// ========== 注册 IPC Handlers（仿照 communication 模式） ==========
export function registerRemoteSessionHandlers(db: sqlite3.Database) {
  dbRef = db;

  // 建表（第 11 节 schema；配置表仿 email_configs 单行模式）
  db.exec(`
    CREATE TABLE IF NOT EXISTS remote_devices (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      token_hash TEXT NOT NULL,
      is_active INTEGER DEFAULT 1,
      paired_at TEXT,
      last_seen_at TEXT
    );

    CREATE TABLE IF NOT EXISTS remote_messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      device_id TEXT,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      status TEXT DEFAULT 'processed',
      error_message TEXT,
      created_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_remote_messages_session
      ON remote_messages(session_id, created_at);

    CREATE TABLE IF NOT EXISTS remote_session_configs (
      id TEXT PRIMARY KEY,
      enabled INTEGER DEFAULT 0,
      port INTEGER DEFAULT ${DEFAULT_PORT},
      tls_mode TEXT DEFAULT 'off',
      created_at TEXT,
      updated_at TEXT
    );
  `);

  // ===== 配置管理 =====

  // 读取配置（端口、开关、TLS 模式）
  ipcMain.handle('remote-session:get-config', async () => {
    return getConfig(db);
  });

  // 更新配置（变更后按需自动重启服务）
  ipcMain.handle('remote-session:update-config', async (_event, args) => {
    const existing = await dbGet<any>(db, 'SELECT id FROM remote_session_configs WHERE id = ?', ['default']);
    const now = new Date().toISOString();

    if (!existing) {
      await dbRun(db,
        `INSERT INTO remote_session_configs (id, enabled, port, tls_mode, created_at, updated_at)
         VALUES ('default', ?, ?, ?, ?, ?)`,
        [args.enabled ? 1 : 0, args.port || DEFAULT_PORT, args.tls_mode || 'off', now, now]
      );
    } else {
      await dbRun(db,
        `UPDATE remote_session_configs SET enabled = ?, port = ?, tls_mode = ?, updated_at = ? WHERE id = ?`,
        [args.enabled ? 1 : 0, args.port || DEFAULT_PORT, args.tls_mode || 'off', now, 'default']
      );
    }

    // 应用变更：运行中 → 重启（应用新端口）；未运行且启用 → 启动；停用 → 停止
    if (serviceRunning) {
      await restartService(db);
    } else if (args.enabled) {
      await startService(db);
    }

    return { success: true };
  });

  // ===== 服务控制 =====

  ipcMain.handle('remote-session:start', async () => {
    const result = await startService(db);
    return result;
  });

  ipcMain.handle('remote-session:stop', async () => {
    stopService();
    return { success: true };
  });

  // 运行状态（含局域网 IP 列表与在线设备，供配置页展示访问地址）
  ipcMain.handle('remote-session:get-status', async () => {
    const onlineDevices = Array.from(connections.values())
      .filter(c => c.authenticated)
      .map(c => ({ deviceId: c.deviceId, deviceName: c.deviceName, ip: c.ip }));

    return {
      isRunning: serviceRunning,
      port: currentPort,
      lanIps: getLanIps(),
      primaryIp: pickPrimaryLanIp(),
      connectedCount: connections.size,
      onlineDevices,
    };
  });

  // ===== 配对 =====

  // 生成配对码（短时效、一次性），返回二维码内容
  ipcMain.handle('remote-session:generate-pairing', async () => {
    const pairing = generatePairToken();
    if (!pairing) {
      return { success: false, error: '服务未运行，请先启动服务' };
    }
    return { success: true, ...pairing };
  });

  // ===== 设备管理 =====

  ipcMain.handle('remote-session:list-devices', async () => {
    return dbAll(db,
      'SELECT id, name, is_active, paired_at, last_seen_at FROM remote_devices ORDER BY paired_at DESC'
    );
  });

  // 吊销设备：标记失效 + 立即断开其存量连接
  ipcMain.handle('remote-session:revoke-device', async (_event, args: { id: string }) => {
    await dbRun(db, 'UPDATE remote_devices SET is_active = 0 WHERE id = ?', [args.id]);

    let disconnected = 0;
    for (const [ws, info] of connections) {
      if (info.deviceId === args.id) {
        try { ws.close(4004, 'device revoked'); } catch { /* ignore */ }
        connections.delete(ws);
        disconnected++;
      }
    }
    return { success: true, disconnected };
  });

  // ===== 会话日志 =====

  ipcMain.handle('remote-session:list-logs', async (_event, args) => {
    let sql = `SELECT id, session_id, device_id, role, content, status, error_message, created_at
               FROM remote_messages WHERE 1=1`;
    const params: any[] = [];

    if (args?.session_id) {
      sql += ` AND session_id = ?`;
      params.push(args.session_id);
    }
    if (args?.status) {
      sql += ` AND status = ?`;
      params.push(args.status);
    }

    sql += ` ORDER BY created_at DESC, rowid DESC`;
    const limit = Math.min(args?.limit || 50, 200);
    const offset = args?.offset || 0;
    sql += ` LIMIT ? OFFSET ?`;
    params.push(limit, offset);

    return dbAll(db, sql, params);
  });

  // ===== 应用启动时自动恢复（仿邮件监控模式） =====
  dbGet<any>(db, 'SELECT enabled FROM remote_session_configs WHERE id = ?', ['default']).then(config => {
    if (config?.enabled) {
      startService(db).then(result => {
        if (!result.success) {
          console.error('[RemoteSession] Auto-start failed:', result.error);
        } else {
          console.log('[RemoteSession] Auto-started service on app launch');
        }
      });
    }
  }).catch(err => {
    console.error('[RemoteSession] Failed to check auto-start config:', err);
  });
}

// 导出停止函数，供 onDisable / 应用退出清理调用
export function stopRemoteSessionService() {
  stopService();
}
