# KIKO 远程会话 WS 协议 v1（冻结版）

> 状态：**已冻结**（P2 联调页全协议覆盖验证通过后冻结，作为 Android App（P3）开发的协议基线）
> 传输：WebSocket（`ws://<host>:<port>/ws`，与 HTTP 静态服务共享端口）
> 编码：UTF-8 JSON 文本帧；单条消息上限 **32KB**
> 版本协商：所有消息携带 `"v": 1`；v1 服务端对未知 `type` 回 `chat.error`（宽松演进），`v` 字段为未来协议升级预留

---

## 1. 连接与认证

### 1.1 两段式认证

连接建立后 **5 秒内**必须发送 `auth`，否则服务端以 `4001 auth timeout` 关闭。

**首次配对**（pair_token，短时效一次性）：

```json
{ "v": 1, "type": "auth", "token": "<pair_token>", "name": "我的手机" }
```

- `name` 可选：设备名（≤50 字符），缺省服务端自动生成 `设备-XXXX`
- 配对成功回 `auth.ok`（携带换发的 `device_token`），客户端**必须持久化**该 token
- pair_token 5 分钟有效、使用即作废（无论后续成败）

**后续连接**（device_token，长期）：

```json
{ "v": 1, "type": "auth", "token": "<device_token>" }
```

### 1.2 auth.ok

```json
{ "v": 1, "type": "auth.ok", "device_name": "我的手机", "device_token": "<仅配对流程携带>" }
```

### 1.3 auth.error

```json
{ "v": 1, "type": "auth.error", "error": "token 无效" }
```

发送后服务端以 `4003 auth failed` 关闭连接。同一 IP 认证失败 **5 次锁定 5 分钟**（锁定期间直接 `4003 ip locked`）。

---

## 2. 客户端 → 服务端

### 2.1 chat.send（发送对话消息）

```json
{ "v": 1, "type": "chat.send", "session_id": "<可选，空则服务端新建>", "content": "帮我查下日程" }
```

- 同一连接同时只处理一条 `chat.send`；处理中再发回 `chat.error`（`error: "busy"`）
- `session_id` 由客户端控制（App 端会话列表的自维护依据）

### 2.2 history.list（拉取会话历史）

```json
{ "v": 1, "type": "history.list", "session_id": "<必填>", "limit": 50, "before": "<可选，消息 id 游标>" }
```

- `limit` 默认 50、上限 50；`before` 翻页游标（取该消息之前的记录）

### 2.3 ping

```json
{ "v": 1, "type": "ping" }
```

---

## 3. 服务端 → 客户端

### 3.1 chat.ack（消息已受理）

```json
{ "v": 1, "type": "chat.ack", "message_id": "<user 消息 id>", "session_id": "<会话 id>" }
```

`session_id` 服务端新建时由此回填，客户端应记录。

### 3.2 chat.delta（流式分片）

```json
{ "v": 1, "type": "chat.delta", "message_id": "<assistant 消息 id>", "session_id": "...", "seq": 0, "delta": "好的，" }
```

- `seq` 从 0 开始、**单次回复周期内单调递增**（跨工具轮持续累积），客户端用于丢片检测
- 中间轮（触发工具调用前）的叙述性文本同样推送——属过程展示
- **客户端不得以 delta 拼接结果为终态**：`chat.done` 全文到达后替换整条消息（自愈丢分片）

### 3.3 chat.done（回复完成，终态）

```json
{ "v": 1, "type": "chat.done", "message_id": "<assistant 消息 id>", "session_id": "...", "content": "<完整回复全文>" }
```

### 3.4 chat.error（处理失败）

```json
{ "v": 1, "type": "chat.error", "message_id": "<user 消息 id，失败场景携带>", "session_id": "...", "error": "处理失败原因" }
```

`busy` / 频控类错误不携带 `message_id`。

### 3.5 history.items（历史返回）

```json
{ "v": 1, "type": "history.items", "items": [
  { "id": "...", "role": "user", "content": "...", "created_at": "ISO8601" },
  { "id": "...", "role": "assistant", "content": "...", "created_at": "ISO8601" }
] }
```

`items` 按**时间升序**返回（便于客户端逐条 append），仅含成功完成的消息。

### 3.6 auth.ok / auth.error / pong

见 1.2 / 1.3；`pong`：`{ "v": 1, "type": "pong" }`。

---

## 4. 关闭码语义

| Code | 含义 | 客户端应对 |
|---|---|---|
| 1000 | 正常关闭 | 不重连 |
| 1001 | 服务停止（重启/退出） | 指数退避重连 |
| 1008 | 消息洪泛（超频控 3 倍） | 退避重连，降低发送频率 |
| 1009 | 单条消息超 32KB | 不重连，修正内容 |
| 1013 | 并发连接数满（上限 4） | 退避重连 |
| 4001 | 认证超时（5s） | 重连并重新 auth |
| 4003 | 认证失败 / IP 锁定 / token 无效 | **不自动重连**，提示用户 |
| 4004 | 设备已被吊销 | **不自动重连**，引导重新配对 |

**重连建议**：指数退避（1s→2s→4s…上限 30s），重连成功自动重新 auth；已持有 session_id 时认证成功后自动 `history.list` 恢复会话（服务端消息已落库，自愈依据）。

---

## 5. 频控与限制（服务端执行）

- 全局并发连接上限 **4**
- 连接级频控：**10s 内最多 10 条**（超出回 `chat.error`，超 3 倍直接 `1008` 断连）
- 单条消息 32KB
- 认证超时 5s；IP 失败锁定 5 次/5 分钟

## 6. 会话语义

- `session_id`：客户端生成（UUID）或首条消息由服务端回填；会话列表由 App 端自维护（服务端不提供 session.list）
- 服务端历史注入：近 10 轮（user/assistant 交替），仅 `processed` 状态消息
- 断线期间服务端完成的消息照常落库，重连后 `history.list` 拉回

## 7. 变更政策

v1 冻结后桌面端与服务端实现不得变更既有字段语义；新增**可选**字段不构成 v2。破坏性变更走 `v: 2` 并保留 v1 兼容期。
