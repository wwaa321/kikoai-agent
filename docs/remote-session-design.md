# KIKO AI Plus 远程对话（移动端）技术设计方案

> 版本：v1.2（设计评审稿）
> 日期：2026-10-13
> 状态：已讨论收敛，待评审
> 范围：桌面端（本项目）改造与协议设计；Android App 为唯一移动端交付形态（独立项目实施，本方案输出其协议与技术选型）；Web 联调页仅作开发期脚手架，不进入交付路径
> v1.1 变更：移动端交付形态修正（附录 A.5）——PWA 降级为联调脚手架，Android App（Capacitor 起步）为唯一交付形态；新增 2.1 用户视角使用矩阵
> v1.2 变更：场景 B 载体重构（附录 A.6）——外网非实时对话由 App 内"邮箱慢中转"通道承接（国内邮箱使用习惯假设修正）；通道与会话绑定、创建时选择；App 端仅适配 QQ 邮箱

---

## 1. 背景与目标

KIKO AI Plus 目前是纯桌面端应用，用户与 Agent 的对话只能在电脑前进行。本方案为 Agent 增加**远程对话能力**：用户在手机上与桌面端 Agent 进行多轮对话，覆盖以下两个核心场景：

- **场景 A（主力）——"离开办公桌的轻办公"**：用户在家中/办公室同一局域网内，处于相对休息状态（沙发、床上、厨房），需要轻量信息查询或简单任务指令。要求实时体感（流式回复）。
- **场景 B（兜底）——纯远程、非实时敏感**：用户在外网环境（出差、通勤），通过 **App 内"邮箱慢中转"通道**与 Agent 进行多轮问答，分钟级延迟可接受（邮箱仅作传输管道，用户全程在对话界面交互，见 12.5 节）。

**明确不做的事（需求边界）**：

- 不承诺"桌面端离线时仍可对话"——Agent 运行在桌面端，桌面端常驻在线是一切方案的前提（除非 Agent 上云，超出本项目范围）。
- 不为外网实时通道开发专属中转服务——公网实时访问由技术型用户自行解决（公网 IP、DDNS、frp、组网等），协议层零适配。
- 不在本项目内开发 Android App——App 为独立项目实施，按本方案冻结的 WS 协议开发；Web 联调测试页仅服务于协议验证，不是交付物（见第 12 节）。

---

## 2. 方案选型结论

经多方案对比（详见附录 A 决策记录），收敛为**双通道组合**：

| 通道 | 覆盖场景 | 延迟 | 体验 | 开发量 |
|---|---|---|---|---|
| **局域网 WS 直连**（新建） | 场景 A | 毫秒级 | 流式回复，与桌面版一致 | 中（桌面端一个新扩展模块）；客户端为 Android App（Capacitor，独立项目） |
| **邮箱慢中转**（现有模块改造 + App 内嵌） | 场景 B | 分钟级 | App 对话界面（邮箱协议被 UI 层屏蔽） | 桌面端小（多轮改造几十行）；App 端中（Capacitor 原生插件） |
| 公网 IP / frp / 组网 | 技术型用户的外网实时 | 秒级 | 同 WS 直连 | **零**（同一端口，同一协议） |

选型核心逻辑：

1. **公网访问对代码是零增量**。局域网 WS 服务本质是一个 TCP 监听，流量来自局域网还是公网，服务端无法感知也无需感知。NAS 玩家 DDNS + 端口转发、frp、Tailscale，都只是把流量引到同一个端口，协议不变。等于把"外网实时"这个最贵的需求从产品包袱降级为用户自选项。
2. **两个通道终结于同一个 Agent 入口**（`callAgent` 的泛化形态），Agent 侧零改动，符合最小侵入原则。
3. **安全设计第一天就按公网标准执行**（见第 8 节），使"局域网版"与"公网版"安全等级一致，零分叉。

### 2.1 用户视角使用矩阵

终端形态与通道**不是按内外网二分的**——WS 服务不区分流量来自局域网还是公网，外网用户不必然走邮箱：

| 用户情况 | 手机上用什么 | 消息通道 | 实时性 |
|---|---|---|---|
| 在家/办公室，同一 WiFi | Android App | WS 直连桌面端 | 毫秒级，流式 |
| 外网 + 有折腾能力（NAS 玩家、公网 IP） | Android App（访问公网地址） | 仍是 WS——用户自行解决端口暴露（DDNS/端口转发/frp/Tailscale） | 秒级，流式 |
| 外网 + 不折腾网络（大多数普通用户） | Android App（邮箱慢中转） | App → SMTP → 用户 QQ 邮箱 → 桌面端 IMAP 轮询 → SMTP 回复 → App 拉取 | 分钟级，对话界面 |

关键：邮箱通道服务的是"不想解决网络可达性"的用户，而非所有外网用户；桌面端不在线时它天然支持消息积压（邮箱暂存，上线后处理）。用户全程在 App 对话界面交互，**不直接接触邮箱客户端**——国内用户无邮箱使用习惯，此为 v1.2 关键假设修正（附录 A.6）。

---

## 3. 总体架构

```
Android 端（原生 App = 唯一交付形态；Web 联调页 = 开发期脚手架）
   │
   ├─ 场景 A：局域网
   │    Android App ──ws://<桌面端局域网IP>:<port>──┐
   │                                                 │
   │    技术用户外网（可选，用户自行解决）：            │
   │    公网IP/DDNS/端口转发/frp/Tailscale ────────────┤ 同一端口
   │                                                 │
   │                                       ┌─────────▼──────────┐
   │                                       │ remote-session-      │
   │                                       │ service（新扩展模块） │
   │                                       │ · HTTP 静态服务(联调页)│
   │                                       │ · WebSocket 服务     │
   │                                       │ · 配对/认证/频控     │
   │                                       └─────────┬──────────┘
   │                                                 │
   │                                       runAgentSession(共享)
   │                                                 │
   ├─ 场景 B：邮箱慢中转（App 内嵌通道）               │
   │    Android App ──SMTP──> 用户QQ邮箱 ──IMAP轮询──┐  │
   │                                              │  │
   │                    ┌─────────────────────────▼──▼──────┐
   │                    │ callAgent（泛化为支持历史注入+流式） │
   │                    └───────────────┬────────────────────┘
   │                                    │
   │                    ┌───────────────▼────────────────────┐
   │                    │ 现有 Agent Loop（工具调用、人格等）   │
   │                    └────────────────────────────────────┘
   │
   └─ Agent 回复：WS 通道流式直推 / 邮箱通道 SMTP 整封回复（App 轮询拉取后按气泡展示）
```

---

## 4. 现状盘点（代码事实）

方案建立在以下已验证的代码事实之上：

| 事实 | 位置 | 说明 |
|---|---|---|
| Agent 已有独立于 UI 的调用入口 | `electron/extension-tools/communication-service.ts` L294 `callAgent()` | 邮件链路为「IMAP 轮询 → 过滤 → callAgent → SMTP 回复」，消息转发层与 Agent 已解耦 |
| **邮件通道当前不支持多轮对话** | 同上 L318-L323 | `callAgent` 每次仅构建 `system prompt + 单条邮件` 的 messages，无历史注入 |
| 多轮对话所需数据已存在但未被利用 | 同上 L642-L658 `communication_logs` 表 | 表内已有 `message_id`、`reply_to_id`、`agent_response`、`sender` 等完整字段 |
| 邮件协议层线程化已完成 | 同上 L426-L437 `sendReplyEmail` | 回复邮件已携带 `In-Reply-To` / `References` 头 |
| 邮件过滤规则健壮 | 同上 L183-L186、L189-L201 | `[kiko]` 主题匹配（`/\[kiko\]/i`，兼容 Re:/Fwd: 前缀）+ 发件人白名单 |
| 消息去重已有 | 同上 L224-L235 | 按 `message_id` 去重，防重复处理 |
| 扩展模块模式成熟 | 同上 L617 `registerCommunicationHandlers(db)` | IPC 注册 + 建表安全检查 + 全局 `__db` + 渲染进程事件通知 + 启动自动恢复 + 导出 stop 函数 |

**结论**：新模块 `remote-session-service` 完全仿照 `communication-service` 的模块模式实现；邮箱通道只做"多轮历史注入"的小改造；两者共享一个从 `callAgent` 泛化出的 `runAgentSession` 函数。

---

## 5. 模块设计：remote-session-service（新扩展模块）

新建 `electron/extension-tools/remote-session-service.ts`，职责：

1. **HTTP 静态服务**：托管 Web 联调测试页静态文件（见 12.4 节）
2. **WebSocket 服务**：与移动端的双向实时通道
3. **配对与认证**：扫码配对、token 校验、设备管理
4. **会话调度**：接收消息 → 查历史 → 调用 Agent → 流式回推
5. **日志与会话存储**：写 `remote_messages` 表

### 5.1 服务结构

```typescript
// 新增依赖（均为轻量）：ws、qrcode（渲染端生成二维码用）
import { createServer } from 'http';
import { WebSocketServer } from 'ws';

// 默认监听端口，可在配置中修改
const DEFAULT_PORT = 27392;

// 模块级状态（仿照 communication-service 的监控状态管理模式）
let httpServer: ReturnType<typeof createServer> | null = null;
let wss: WebSocketServer | null = null;
let serviceRunning = false;
```

- HTTP 服务托管 `electron/remote-web/` 下的**联调测试页**静态文件（开发期协议验证工具，非交付物，见第 12.4 节）。
- Android App 的聊天 UI 资源**打包在 App 内**（Capacitor WebView 本地加载），不依赖桌面端托管——桌面端离线时 App 仍能展示界面与连接错误提示，也避免 UI 更新被桌面端版本绑定（取舍分析见 12.2 节）。
- WebSocket 与 HTTP 共享同一端口（`ws` 库的 `noServer` + `upgrade` 事件方式）。
- 仅监听 `0.0.0.0`（允许局域网/公网访问）；是否可达由网络环境决定。

### 5.2 IPC Handlers（仿照现有注册模式）

```
remote-session:get-config          读取配置（端口、开关、TLS 模式）
remote-session:update-config       更新配置（变更后自动重启服务）
remote-session:start / stop        手动启停服务
remote-session:get-status          运行状态、连接设备列表
remote-session:generate-pairing    生成配对码（短时效），返回二维码内容
remote-session:list-devices        已配对设备列表
remote-session:revoke-device       吊销某设备（删除 token 记录，立即断开其连接）
remote-session:list-logs           远程会话日志（分页）
```

渲染进程事件通知沿用现有模式：`win.webContents.send('remote-session:event', { type: ... })`，事件类型包括 `started` / `stopped` / `device-paired` / `device-connected` / `device-disconnected` / `message`。

### 5.3 前端配置页

新建 `src/tools/remote-session/`（`RemoteSessionView.vue` + `index.ts`），仿照 `src/tools/communication/` 的组织方式注册进工具箱。页面包含：

- 服务开关、端口配置、运行状态（当前 IP:端口、已连接设备）
- **配对新设备**：点击生成短时效配对码，用 `qrcode` 渲染二维码
- 已配对设备管理（名称、最后在线时间、吊销）
- 远程会话日志查看

---

## 6. 配对与认证设计

### 6.1 配对流程（两段式）

```
桌面端                          手机端 App
   │                               │
   │ 1. 点击"配对新设备"             │
   │    生成 pair_token（32字节随机， │
   │    5分钟有效，一次性）           │
   │    二维码内容：                  │
   │    http://<LAN-IP>:<port>      │
   │      /?pair=<pair_token>       │
   │ ─────────── 扫码打开 ────────> │
   │                               │ 2. App 建立 WS 连接，
   │                               │    发送 auth(pair_token)
   │ <────── auth(pair_token) ───── │
   │ 3. 校验通过：                  │
   │    · 生成 device_token(长期)    │
   │    · 入库 token 的 SHA-256 哈希 │
   │    · 作废 pair_token           │
   │ ───── auth.ok(device_token) ─> │
   │                               │ 4. App 持久化 device_token，
   │                               │    后续连接直接用它认证
```

设计要点：

- **服务端只存 token 哈希**（SHA-256），数据库泄露不等于凭证泄露。
- 配对码一次性 + 5 分钟时效，防止被截获后重放。
- 配对成功后服务端弹系统通知（复用 `communication-service` 的 `sendNotification` 模式），用户可感知陌生设备配对。
- 设备可随时吊销，吊销后该 token 的存量连接立即断开。

### 6.2 消息认证

- 每次 WS 连接建立后第一条消息必须是 `auth`，携带 `device_token`；认证失败直接关闭连接并计入失败计数。
- 认证超时 5 秒未完成视为非法连接。

---

## 7. WebSocket 消息协议

统一 JSON 文本帧。版本字段预留（`v`），便于 App 后续版本迭代演进。

### 7.1 客户端 → 服务端

```jsonc
// 认证（连接后第一条）
{ "v": 1, "type": "auth", "token": "<device_token 或 pair_token>" }

// 发送对话消息；session_id 为空则服务端新建会话
{ "v": 1, "type": "chat.send", "session_id": "...", "content": "帮我查一下明天的日程" }

// 拉取历史（断线恢复、翻页）
{ "v": 1, "type": "history.list", "session_id": "...", "before": "<消息id>", "limit": 50 }

// 心跳
{ "v": 1, "type": "ping" }
```

### 7.2 服务端 → 客户端

```jsonc
// 认证结果
{ "v": 1, "type": "auth.ok", "device_name": "我的手机" }
{ "v": 1, "type": "auth.error", "error": "token 无效" }

// 确认收到用户消息（客户端可显示"已送达"）
{ "v": 1, "type": "chat.ack", "message_id": "<服务端生成>", "session_id": "..." }

// 流式回复分片（Agent 生成过程中持续推送）
{ "v": 1, "type": "chat.delta", "message_id": "...", "seq": 3, "delta": "明天的日程有" }

// 回复完成（携带全文，客户端以 done 为准覆盖拼接结果，自愈丢分片）
{ "v": 1, "type": "chat.done", "message_id": "...", "content": "<完整回复文本>" }

// 处理失败
{ "v": 1, "type": "chat.error", "message_id": "...", "error": "..." }

// 历史消息
{ "v": 1, "type": "history.items", "items": [ { "id": "...", "role": "user", "content": "...", "created_at": "..." } ] }

{ "v": 1, "type": "pong" }
```

协议要点：

- **自愈设计**：`chat.done` 携带完整文本。若流式过程中断线/丢分片，客户端重连后可直接以 `history.list` 拉取最终结果，不依赖分片重传。
- **会话模型**：`session_id` 由客户端控制（"新话题"按钮生成新 id）。服务端按 `session_id` 查询近 N 轮注入 Agent 上下文（与邮件多轮策略一致，见第 9 节）。
- 并发限制：同一连接同时只处理一条 `chat.send`，处理中收到新消息返回 `chat.error`（`busy`）。

---

## 8. 安全威胁模型与对策

安全设计**不以"局域网内网环境"为放宽前提**——因为用户可能随时把服务暴露到公网。

| 威胁 | 对策 |
|---|---|
| 未授权连接 | 强 token 认证；配对码一次性 + 5 分钟时效；认证超时断连 |
| 数据库泄露 | 服务端只存 token 的 SHA-256 哈希 |
| 公网明文窃听 | 支持 `wss://`（TLS 模式配置项）。局域网默认 `ws://` 并在 UI 明确提示差异；公网用户建议配置 TLS（自有域名证书），自签证书 + App 端指纹校验列为 P4 扩展 |
| 公网扫描/暴力认证 | IP 级失败计数：5 次失败锁定 5 分钟；认证前不暴露任何业务接口 |
| 消息洪泛 | 连接级频控：单连接 10s 内最多 10 条消息；全局最大并发连接数（默认 4）|
| 陌生设备配对 | 配对成功即时系统通知；设备管理页可吊销 |
| 超长输入 | 单条消息长度上限（默认 32KB），超出拒绝 |

**运维注意（写入用户文档）**：

- Windows 首次监听端口会弹防火墙授权，需允许"专用网络"。
- 公网访问需用户自行完成路由器端口转发 / frp 等网络配置，本项目不提供穿透服务。
- 局域网 `http://` 下联调测试页无 Service Worker（浏览器安全上下文限制），属预期且不影响联调；App 的 WebView 本地加载不受此限。

---

## 9. Agent 调用层改造：callAgent 泛化（唯一动到 Agent 侧的改动）

### 9.1 提取共享函数 runAgentSession

将 `callAgent`（communication-service.ts L294）的 Agent Loop 主体（L341 起：读人格/Provider、构建 OpenAI Client、工具过滤、迭代执行）提取为共享模块，接口草案：

```typescript
/**
 * 通用 Agent 会话执行（邮件与远程 WS 通道共享）
 * @param history  按时间升序的多轮历史（inbound→user，outbound→assistant），
 *                 为空数组时行为与现有 callAgent 完全一致（单轮）
 * @param onDelta  流式回调（可选）。Agent 生成过程中逐段推送；
 *                 邮件场景不传，行为不变
 */
export async function runAgentSession(
  db: sqlite3.Database,
  options: {
    prompt: string;                    // 本轮用户输入
    history?: Array<{ role: 'user' | 'assistant'; content: string }>;
    excludeTools?: string[];          // 场景化工具排除（邮件场景排除 communication_send_email）
    onDelta?: (delta: string, seq: number) => void;
  }
): Promise<{ content: string }>;
```

- **邮件通道**：`callAgent(db, from, subject, content)` 保持签名不变，内部改为「查线程历史 → runAgentSession」，不传 `onDelta`，对外行为完全兼容。
- **WS 通道**：`remote-session-service` 查会话历史后调用 `runAgentSession`，传 `onDelta` 逐段推送 `chat.delta`，完成后推 `chat.done`。
- 工具可用性：WS 通道**不排除** `communication_send_email`（Agent 在远程会话中可代用户发邮件，合理且有用）；邮件场景维持现有排除逻辑，防止回复环。

### 9.2 历史注入策略（两通道统一）

- 注入最近 **10 轮**（user/assistant 交替），可配置，防 token 膨胀。
- 超出轮数的历史直接截断，不做摘要压缩（P2 阶段可评估）。

---

## 10. 邮箱通道多轮对话改造

改造点全部位于 `communication-service.ts`，改动量约几十行：

### 10.1 线程归一化匹配函数

```typescript
// 将邮件主题归一化为线程键：剥离 Re:/Fwd:/[kiko] 等前缀与标记
// 例："Re: [kiko] 帮我查日程" → "帮我查日程"
function normalizeSubject(subject: string): string {
  return subject
    .replace(/((re|fwd|fw)\s*:\s*)/gi, '')   // 回复/转发前缀
    .replace(/\[kiko\]/gi, '')                // 业务标记
    .trim();
}
```

**设计决策**：不依赖邮件客户端的引用行为（各客户端 `> >` 引用块格式不一），不解析邮件正文引用；线程识别完全基于**发件人 + 归一化主题**查本地 `communication_logs`，这是唯一可靠的真相源。

### 10.2 callAgent 内部改造

```typescript
// 查询同线程历史（发件人 + 归一化主题匹配，近 10 轮，时间升序）
// inbound 记录 → role: 'user'，outbound 记录 → role: 'assistant'
const history = await dbAll(db,
  `SELECT direction, content FROM communication_logs
   WHERE channel = 'email'
     AND (
       (direction = 'inbound' AND sender LIKE ?)
       OR (direction = 'outbound' AND recipient LIKE ?)
     )
     AND subject LIKE ?
   ORDER BY created_at DESC
   LIMIT 20`, [ `%${fromAddress}%`, `%${fromAddress}%`, `%${normalizedSubject}%` ]);

// 逆序结果翻转为时间升序后注入 runAgentSession 的 history 参数
```

注意事项：

- 现有 `processEmail` 在调用前已将本封邮件写入 `communication_logs`，**查询历史时须排除当前邮件自身的 message_id**（L224 去重逻辑保证了唯一性，可复用该字段做排除条件）。
- 用户在邮件客户端手动修改主题会导致线程断裂（新线程开始），属可接受行为，写入用户文档。
- `reply_to_id` 字段与 `In-Reply-To` 头已就绪，但 MVP 不依赖 messageId 链做匹配（部分手机客户端转发/回复行为不规范），作为 P2 的可选增强。

---

## 11. 数据库设计（新增两张表）

```sql
-- 已配对设备（token 只存哈希）
CREATE TABLE IF NOT EXISTS remote_devices (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,               -- 设备名（配对时用户输入或默认）
  token_hash TEXT NOT NULL,         -- SHA-256(device_token)
  is_active INTEGER DEFAULT 1,      -- 0 = 已吊销
  paired_at TEXT,
  last_seen_at TEXT
);

-- 远程会话消息（WS 通道专用；邮件通道继续用 communication_logs，职责分离）
CREATE TABLE IF NOT EXISTS remote_messages (
  id TEXT PRIMARY KEY,              -- 服务端 UUID
  session_id TEXT NOT NULL,         -- 会话 id（客户端控制）
  device_id TEXT,
  role TEXT NOT NULL,               -- 'user' | 'assistant'
  content TEXT NOT NULL,
  status TEXT DEFAULT 'processed',  -- pending/processing/processed/error
  error_message TEXT,
  created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_remote_messages_session
  ON remote_messages(session_id, created_at);
```

**为什么不复用 `communication_logs`**：现有表是邮件审计模型（direction/sender/recipient/subject/message_id），远程会话是"会话-轮次"模型（session/role/seq）。强行混表需在邮件表上加大量可空列且语义纠缠，两表职责分离更清晰；两者在 `runAgentSession` 层汇合即可。

---

## 12. 移动端设计（App + 联调页）

### 12.1 交付定位

- **Android App 是唯一面向用户的移动端交付形态**；Web 联调测试页仅作为桌面端开发期的协议验证脚手架（见 12.4），不进入交付路径、不对用户暴露。
- 决策原因：面向用户的"远程对话"是产品能力而非内部工具，交付形态本身承载产品感知——"给个网址自己扫"在国内用户语境下是半成品交付（PWA 添加主屏幕入口深、无图标/启动屏、浏览器地址栏常驻）。详见附录 A.5。

### 12.2 App 技术选型

| 选型 | 交付感知 | 成本 | 判断 |
|---|---|---|---|
| **Capacitor（Vue 3 WebView 套壳）** | 中高：独立图标、启动屏、全屏沉浸，可分发 APK | 低：复用 Vue 3/TS 技术栈，聊天 UI 与桌面端同构 | **推荐的起步形态**，国内轻量 App 主流做法 |
| Kotlin 纯原生 | 最高 | 高：新技术栈，UI 全量重写 | 未来需要极致体验/深度系统集成时迁移；WS 协议不变则迁移成本低 |
| Flutter / React Native | 高 | 中 | 与现有技术栈零重叠，性价比居中，不推荐 |

选型结论与约束：

- **Capacitor 起步，协议留好迁移空间**——未来切换 Kotlin 纯原生时，桌面端与 WS 协议一行不动，仅重写客户端。
- App 聊天 UI 资源**打包进 APK**（WebView 本地加载），不从桌面端远程拉取：桌面端离线时 App 仍能展示界面与错误提示；代价是 UI 更新需发布新版 APK——聊天 UI 迭代频率低，此取舍可接受。
- 原生能力（推送、相机扫码、分享等）通过 Capacitor 插件按需引入，起步阶段不预支。

### 12.3 App 功能

- 配对引导：首次启动扫码（相机权限）或手输配对码完成配对，持久化 device_token
- **双通道会话模型**：会话与通道绑定，创建会话时选择通道（详见 12.5）；默认按 WS 可达性自动建议，用户可手动指定
- 聊天主界面：气泡流、流式打字机渲染（WS 通道）、发送状态（送达/处理中）、自动重连
- 会话管理：历史会话列表（按通道分组）、"新话题"
- 连接状态提示：断线后指数退避重连，恢复后拉 `history.list` 自愈
- MVP 明确不承诺：后台推送、息屏收消息——见风险 #1，推迟到 App 迭代阶段专项评估

### 12.4 Web 联调测试页（开发期脚手架，非交付物）

- **定位**：桌面端 `remote-session-service` 完成后的协议联调工具——在 App 项目启动前跑通端到端、冻结 WS 协议 v1，避免协议停留在纸面导致 App 侧返工。
- 由桌面端 HTTP 服务托管（`electron/remote-web/`），投入压到最低：功能覆盖认证、收发、流式、历史即可，UI 无需打磨。
- 协议冻结后，App 按协议文档开发；联调页保留在仓库中，用于后续桌面端协议变更的回归测试，维护成本极低。

### 12.5 邮箱慢中转通道（场景 B 承载，App 内嵌）

**定位**：App 内的第二通道。用户全程在对话界面交互，邮箱仅作传输管道——主题、`[kiko]` 标记、SMTP/IMAP 细节全部被 UI 层屏蔽。决策依据见附录 A.6。

**通道与会话绑定**：

- WS 与邮箱两套会话存储天然分离（`remote_messages` / `communication_logs`），**不支持跨通道续接同一话题**（迁移需建立两套存储的映射，MVP 不做）。
- 交互采用"**创建会话时选通道**"：默认根据 WS 可达性自动建议（可达 → WS，不可达 → 邮箱），用户可手动切换。
- 通道约束明示：WS 会话在 WS 不可达时只读（等待回局域网继续）；邮箱会话任何时候可续（桌面端不在线时消息积压于邮箱，上线后处理）。

**QQ 邮箱独占适配（App 端）**：

- App 端预设且仅支持 QQ 邮箱（`imap.qq.com:993` / `smtp.qq.com:465` + 授权码），配置引导只做 QQ 流程——网易等邮箱授权码流程繁琐，适配投入产出比低（附录 A.6）。
- **桌面端邮件模块保持通用配置能力**（任意邮箱均可作 Agent 邮箱），App 端限制不反向阉割桌面端。
- 会话主题约定：App 每个邮箱会话生成 `[kiko] <session-uuid>` 主题，与桌面端现有 `/\[kiko\]/i` 过滤（L183-L186）天然兼容，且比人工邮件线程更规整、多轮匹配更准确。
- 引导流程需完成双账号检测：App 侧配置用户 QQ 邮箱授权码；桌面端需已配置 Agent 邮箱并开启监控、且用户 QQ 邮箱地址在 `allowed_senders` 白名单内。

**App 端技术要点**：

- IMAP/SMTP 需原生能力（WebView 无法建立原始 TCP 连接），以 **Capacitor 原生插件封装 JavaMail**（Android 成熟路径）实现，是 App 端除聊天 UI 外最大的一块原生工作。
- App 前台时 IMAP 轮询拉取回复（30~60 秒级，含节流退避），桌面端回复仍是 SMTP 整封投递——App 展示为对话气泡，并以"慢通道"状态管理用户预期。
- 按 `message_id` 去重，只拉取"来自 Agent 邮箱且主题匹配本会话"的邮件。
- QQ 邮箱对自动化高频收发存在风控/限流，轮询间隔保守并做好退避（风险 #8）。

---

## 13. Electron 生命周期与运维

| 事项 | 处理方式 |
|---|---|
| 服务启停 | 仿照邮件监控：应用启动时读配置自动恢复（`monitor_enabled` 同款逻辑）；导出 `stopRemoteSessionService()` 供退出清理 |
| 端口冲突 | 监听失败时报告错误并提示修改端口，不阻塞应用启动 |
| 系统睡眠/唤醒 | WS 连接断开后由客户端自动重连；服务端无需特殊处理 |
| 与邮件模块互不干扰 | 两模块独立启停，WS 服务不依赖邮件配置 |
| 防火墙 | 首次监听触发系统授权弹窗，文档引导允许专用网络 |

---

## 14. 风险清单

| # | 风险 | 等级 | 缓解 |
|---|---|---|---|
| 1 | **国内 Android 后台推送生态**（App 迭代阶段）：FCM 不可用，厂商通道接入成本高，前台服务保活有耗电/杀后台问题 | 高（仅影响 App 后续迭代） | App MVP 明确"仅前台实时"（见 12.3）；推送需求真实出现后再专项评估厂商通道/前台服务的取舍 |
| 2 | 桌面端必须常驻在线 | 高（产品边界） | 明确写入文档，不承诺离线可达；邮件通道天然支持桌面端不在线时消息积压（邮箱暂存，上线后处理）|
| 3 | 公网暴露后的扫描与攻击 | 中 | 第 8 节全量对策已按公网标准设计 |
| 4 | Tailscale/ZeroTier 等组网工具在国内的连通性波动（用户侧自选项） | 低（非产品承诺） | 文档说明"公网方案用户自选，组网工具选择自行评估" |
| 5 | 邮件多轮改造后主题漂移导致线程断裂 | 低 | 视为"新话题"开始，符合直觉 |
| 6 | IMAP 轮询延迟叠加（App 拉取 + 桌面端监控轮询，场景 B 端到端分钟级） | 已知约束 | App 内明示"慢通道"状态管理预期；场景定位即非实时，不做优化承诺 |
| 7 | 自签证书在 App WebView 告警页体验差 | 低 | 局域网默认 `ws://`；公网引导使用正规域名证书 |
| 8 | QQ 邮箱风控/限流（自动化程序高频收发可能触发） | 中 | 轮询间隔保守（≥30s）+ 失败退避；不承诺商业级送达时效 |

---

## 15. 实施分期

| 阶段 | 内容 | 交付物 | 价值 |
|---|---|---|---|
| **P0 邮箱多轮改造** | `runAgentSession` 提取 + `callAgent` 线程历史注入 | 桌面端小版本 | 最小改动独立可发布；直接服务 App 邮箱会话多轮记忆（12.5 节），独立邮箱用户亦可即用 |
| **P1 WS 服务核心** | `remote-session-service`（HTTP+WS+配对+频控）、桌面端配置页、联调测试页（非流式） | 桌面端版本 + 联调页（内部） | 场景 A 服务端能力就绪，端到端跑通 |
| **P2 流式与协议冻结** | `onDelta` 流式分片、断线自愈、历史会话；联调页全协议覆盖后**冻结 WS 协议 v1** | 桌面端版本 + 协议文档 v1 | 体验对齐桌面版；App 开发的协议基线就绪 |
| **P3 Android App**（独立项目） | Capacitor 起步（Vue 3 聊天 UI），按冻结协议 v1 开发；含邮箱慢中转通道（JavaMail 原生插件，12.5 节） | **面向用户的唯一移动端交付物（双通道）** | 场景 A 实时交付 + 场景 B 外网兜底 |
| **P4 可选扩展** | TLS 指纹校验、App 推送专项、Kotlin 迁移评估 | 按需 | 按需启动（Supabase 哑中转已移除：邮箱慢中转覆盖外网非实时场景且零云依赖，见 A.2/A.6） |

---

## 附录 A：备选方案对比与决策记录（ADR）

### A.1 方案一：邮箱前端模拟对话终端（Android App）

- **设想**：Android 开发一个"对话式邮箱终端"App，用第三方邮箱服务转发消息。
- **否决原因**：
  1. IMAP 轮询 + SMTP 投递端到端 1~3 分钟，"对话体感"名存实亡，为美颜界面付出整个 App 的开发量，投入产出比极差；
  2. 邮箱通道现状（手机任意邮箱 App 发 `[kiko]` 主题邮件）已等价于"远程对话 MVP"，App 化的增量价值仅剩 UI；
  3. 不支持流式回复。
- **保留决策**：邮箱通道保留为场景 B 兜底（P0 改造多轮能力），不做专属 App。
- **v1.2 修正**：本方案的"对话式邮箱"思路以 **App 内嵌通道**形态复活（12.5 节）——独立 email 终端 App 依然否决（为一个分钟级通道单独做 App 的判断不变），但作为 KIKO App 内的第二通道（与 WS 共用对话 UI）时，投入产出比成立。

### A.2 方案二：Supabase 托管中转（双端适配）

- **设想**：Supabase Realtime 做消息中转，桌面端与 Android 端各自适配。
- **否决原因**：
  1. 与项目"本地优先"架构哲学冲突（当前 SQLite、本地文件、零云依赖）；
  2. 国内连通性无 SLA，延迟 100~300ms 之外还引入可用性风险；
  3. 双端适配为所有方案中开发量最大；
  4. 其独有收益"桌面端离线消息缓存"与邮箱天然能力重叠。
- **保留决策（v1.2 更新）**：原"保留为外网备选 driver"的决策**移除**——外网非实时场景已由 App 内邮箱慢中转覆盖（零云依赖，A.6）；Supabase 仅在"外网实时且用户普遍拒绝自建穿透"成为真实需求时再评估，第 7 节协议层天然保留该演进空间。

### A.3 方案三：Tailscale/ZeroTier 组网为主通道

- **设想**：技术用户两端组网，直连 WS。
- **否决原因**：打洞成功率国内不稳定，失败走 DERP 中继延迟劣化明显；终端用户上手成本（注册/安装/登录）不满足"新手适配度"要求。
- **保留决策**：作为技术型用户的外网自选项之一（与公网 IP/frp 并列），产品零支持成本——协议不区分流量来源。

### A.4 关键共识记录

1. 外网实时是**用户自选项**，不是产品承诺——这是本方案开发量最低的根本原因。
2. 安全设计按公网标准一次性做扎实，避免"局域网简化版"埋雷。
3. 两个通道共享 `runAgentSession`，存储层职责分离（`communication_logs` = 邮件审计，`remote_messages` = 会话轮次）。
4. Android 原生 App（Capacitor 起步）为独立后续项目、**唯一移动端交付形态**，Web 端仅为联调脚手架（A.5）；国内推送生态风险（风险 #1）届时专项评估。

### A.5 方案五（修正记录）：PWA 作为交付形态

- **原始设想**：PWA 先行交付移动端，原生 App 后续再议。
- **否决原因**：
  1. 面向用户的"远程对话"是产品能力，交付形态承载产品感知——"给个网址自己扫"在国内用户语境下诚意不足（PWA 添加主屏幕入口深、无图标/启动屏、浏览器地址栏常驻）；
  2. 产品愿景自始即为原生 App，PWA 交付属分期设计错位；
  3. PWA 在国内 Android 浏览器上支持参差，行为不可控。
- **保留决策**：Web 端降级为开发期联调脚手架（第 12.4 节），承担"App 启动前跑通端到端、冻结协议"的工程职责；Android App（Capacitor 起步）为唯一交付形态，MVP 不含推送（风险 #1 推迟评估）。

### A.6 方案六（v1.2 修正记录）：场景 B 载体与邮箱使用习惯假设

- **被修正的假设**：v1.0/v1.1 将"用户手机自带邮箱客户端收发 `[kiko]` 邮件"作为场景 B 的零成本兜底，隐含假设"有邮箱客户端 = 愿意用邮箱对话"。该假设在国内语境不成立——**国内用户几乎没有邮箱使用习惯**，邮箱仅用于收验证码/公司通信，"发邮件问 AI"存在认知排斥，触达率趋近于零。
- **修正决策**：
  1. 场景 B 载体重构为 **App 内"邮箱慢中转"通道**（12.5 节）——邮箱降级为纯传输管道，用户全程在对话界面交互，认知成本归零；零云端依赖，桌面端邮件链路全部复用；
  2. **通道与会话绑定**：WS 与邮箱会话存储天然分离、不做跨通道续接，**创建会话时选择通道**（默认按 WS 可达性自动建议）——避免两套存储做映射的复杂度；
  3. **App 端仅适配 QQ 邮箱**：QQ 授权码流程相对简单、用户基数大；网易等邮箱授权码流程繁琐，适配投入产出比低。桌面端邮件模块保持通用能力不受影响。
- **连带影响**：Supabase 哑中转从备选项移除（A.2）；P0 改造价值从"邮箱用户独立可用"升级为"直接服务 App 会话多轮记忆"；方案一的"对话式邮箱"思路以 App 内嵌形态复活（A.1）。

---

## 附录 B：涉及文件清单（实施时参照）

| 文件 | 变更类型 | 说明 |
|---|---|---|
| `electron/extension-tools/communication-service.ts` | 修改 | `callAgent` 内部改查线程历史，Agent Loop 主体提取 |
| `electron/extension-tools/remote-session-service.ts` | 新建 | WS/HTTP 服务、配对、频控、IPC 注册（仿照 communication-service 模式） |
| `electron/agent-session.ts`（命名待定） | 新建 | `runAgentSession` 共享函数 |
| `electron/remote-web/` | 新建 | Web 联调测试页静态资源（开发期脚手架，非交付物） |
| `src/tools/remote-session/RemoteSessionView.vue` | 新建 | 桌面端配置页 |
| `src/tools/remote-session/index.ts` | 新建 | 工具箱注册 |
| `package.json` | 修改 | 新增依赖 `ws`、`qrcode` |
| 数据库 schema | 修改 | 新增 `remote_devices`、`remote_messages` 两表 |
| Android App 项目 | 独立仓库（不在本表范围） | Capacitor 套壳 + Vue 3 聊天 UI（双通道：WS 协议 v1 + 邮箱慢中转 JavaMail 原生插件，仅适配 QQ 邮箱），P3 阶段启动 |
