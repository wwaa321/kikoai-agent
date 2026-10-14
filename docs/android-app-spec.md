# KIKO 远程会话 Android App 开发规格书（P3）

> 读者：在**有 Android 开发环境的设备**上进行开发的人或 AI 会话（零本项目上下文冷启动）
> 上游依赖：桌面端 `kikoai_plus`（服务端，已交付）+ [ws-protocol-v1.md](./ws-protocol-v1.md)（协议，已冻结）
> 本文档与协议文档共同构成开发基线；冲突时以 ws-protocol-v1.md 为准

---

## 1. 项目背景（一分钟版）

KIKO（kikoai_plus）是 Windows/Electron 桌面端 AI 助手，具备人格系统、LLM 多 Provider、动态工具箱（日程/待办/邮件/记忆等 150+ 工具）。**本 App 的使命：让用户在手机上与桌面端 Agent 实时对话**——消息由桌面端 Agent 处理（可调用全部桌面工具），回复流式返回手机。

服务端能力（已上线、可运行）：
- HTTP 静态服务 + WebSocket 共享端口，默认 `27392`，路径 `/ws`，监听 `0.0.0.0`
- 两段式配对认证、频控、会话历史落库、流式分片（见协议 v1）
- 桌面端配置页：生成配对码（二维码）、设备管理/吊销、会话日志

**参照实现**：桌面端自带 Web 联调页（浏览器打开 `http://<桌面IP>:27392/?pair=<码>`），它是协议的完整参考实现（认证/流式/历史/重连全流程）。开发 App 时可随时打开对照行为，**验收标准即"行为与联调页一致且体验更原生"**。

## 2. P3 范围

### 2.1 做（In Scope）

| 模块 | 说明 |
|---|---|
| 扫码配对 | 扫桌面端二维码 / 手输配对 URL，完成 pair_token → device_token 换发与持久化 |
| 实时对话 | chat.send / delta 流式打字机渲染 / done 全文定稿（替换式） |
| 会话列表与历史 | 会话列表 App 端自维护（协议无 session.list）；进入会话 history.list 拉取 + 游标翻页 |
| 断线自愈 | 指数退避重连（1s→30s）+ 重连自动 re-auth + 会话历史恢复 |
| 设置 | 桌面端地址展示/修改、设备名、断开/重置配对（清除本地 token） |

### 2.2 不做（Out of Scope，后续阶段）

- 邮件通道离线推送（设计文档 P4，场景 B）
- TLS / 公网穿透（P4，wss + 域名证书）
- 通知推送 / 后台保活（P4+ 评估）
- 服务端 mDNS 自动发现（**设计决策：不做**，App 通过扫码/手输获取地址）

## 3. 协议对接要点（摘要 + 实测细节）

完整协议见 [ws-protocol-v1.md](./ws-protocol-v1.md)。以下是联调实测确认的行为细节，协议文档未完全展开、开发时容易踩坑的部分：

1. **配对 URL 格式**：`http://<LAN-IP>:27392/?pair=<pair_token>`。扫码/手输后解析出三要素：host、port、pair_token。**WebSocket 地址是 `ws://<host>:<port>/ws`（带路径 `/ws`，勿漏）**。
2. **auth 可选 `name` 字段**：配对时随 auth 上报设备名（≤50 字符），缺省服务端命名 `设备-XXXX`。建议用 `Settings.Global`/`Build.MODEL` 预填并允许用户改。
3. **`auth.ok` 的 `device_token` 仅配对流程返回**——必须立即持久化（加密存储），后续连接只发 device_token。
4. **流式语义**：`chat.delta` 可能包含**中间轮过程文本**（Agent 调工具前的叙述，如"我来查一下"），seq 跨工具轮持续递增。客户端渲染策略：delta 逐片追加到"生成中"气泡（打字机），`chat.done` 到达后**用 done.content 替换整条气泡**——终态以 done 为准，丢分片与过程文本同时自愈。
5. **`chat.error`**：`busy`（同连接并发限制）/频控类不携带 message_id；处理失败类携带 user 消息 message_id。
6. **关闭码 4xxx（4001/4003/4004）不自动重连**：4003 提示 token 无效/IP 锁定，4004 引导重新配对（设备已被桌面端吊销）。1001/1008/1013 按指数退避重连。
7. **session_id 客户端控制**：新会话由 App 生成 UUID；首条 chat.send 可发空 session_id 由服务端回填（chat.ack 返回）——两种都支持，建议 App 侧主动生成（便于本地会话列表先建壳）。
8. **history.items 时间升序**返回，`before`（消息 id）游标向更早翻页，limit ≤ 50。

## 4. 页面与交互设计

> **视觉契约**：本节的完整可视化基准见 [android-app-ui-prototype.html](./android-app-ui-prototype.html)（浏览器直接打开）——四页可切换原型，头部含 Design Token 对照表与 Compose 映射建议。**视觉还原以原型为准**：暖纸底、赭橙强调（每屏至多一处实心）、层级靠 1px 描边、无 emoji（纯 CSS 指示器）。冲突时：协议 > 原型 > 本节文字。

### 4.1 配对页（首次启动 / 未配对状态）

- 主操作：扫码（CameraX + ML Kit / ZXing）识别配对 URL
- 备用操作：手动粘贴配对 URL / 手输 `host:port + pair_token`
- 配对流程：解析 URL → 连 WS → `auth(pair_token, name)` → 收 `auth.ok(device_token)` → 持久化 → 进会话列表
- 失败态区分：pair_token 过期（重新生成）、4003 IP 锁定（5 分钟倒计时提示）、网络不可达

### 4.2 会话列表页（主页面）

- 会话卡片：标题（首条消息截断）、最后一条消息预览、时间；本地存储（Room）
- 新建会话入口；左滑/长按删除（仅删本地记录；服务端历史仍在，可重新输入 session_id 不可恢复——建议删除即确认提示"仅移除本地入口"）
- 顶部连接状态指示器：已连接（绿点）/ 重连中（显示退避倒计时）/ 已断开

### 4.3 聊天页

- 消息流：user 右 / assistant 左；assistant 生成中显示打字机光标
- 输入框 + 发送；处理中禁用发送（协议同连接单消息限制，服务端 busy 会拒绝）
- 下拉加载更早历史（history.list before 游标）
- chat.error 展示为气泡内错误态（可重发）

### 4.4 设置页

- 桌面端地址（host:port，可在服务迁移时修改）
- 设备名（仅本地展示参考；改名需桌面端重新配对——协议 v1 无改名消息）
- 断开连接 / 重置配对（清 token 回配对页）

## 5. 技术要求与建议

| 项 | 要求/建议 |
|---|---|
| 语言/UI | Kotlin + Jetpack Compose（建议）；minSdk 26，targetSdk 最新 |
| 架构 | MVVM + 单 Activity；WS 连接生命周期绑定到 Service 或 Application 级单例（会话列表页也要收连接状态） |
| WS 库 | OkHttp WebSocket（成熟、自带重连需自研——本规格的重连策略自己写，见 §6） |
| token 存储 | **EncryptedSharedPreferences**（Android Keystore 背景）；泄露 device_token 等于交出账号 |
| 本地库 | Room（会话列表 + 消息缓存 + 离线回显） |
| 权限 | `INTERNET`、`CAMERA`（扫码） |
| 网络安全 | minSdk 26+ 默认禁明文流量——需 `networkSecurityConfig` 允许 `ws://`（cleartext）到私有网段，或 `android:usesCleartextTraffic="true"`（P4 TLS 前的过渡，需在设置页明示"当前为局域网明文传输"） |

### 开发环境注意

- **模拟器访问宿主机桌面端**：模拟器内 `10.0.2.2` 映射宿主机，配对 URL 里的 IP 需手动替换（或提供"我是模拟器"调试开关）
- 桌面端服务须处于启动状态（桌面端工具箱 → 远程会话 → 启动服务）；首次启动 Windows 防火墙弹窗需允许
- 桌面端重启后配对码全部作废（内存态），但 device_token 长期有效（库表持久化）

## 6. 重连策略（必须实现，与联调页对齐）

```
连接断开（非 4xxx、非手动断开、非 1000/1009）
  → 指数退避：1s → 2s → 4s → 8s → 16s → 30s（封顶），每次重连失败翻倍
  → 连接成功 → 重置计数 → 自动 auth(存储的 device_token)
  → auth.ok → 若当前会话页打开：自动 history.list 恢复（服务端已落库）
手动断开 / 4003 / 4004 → 不重连（UI 引导）
生成中断线 → 丢弃生成中气泡（done 不会再到达），重连后历史恢复补齐
```

## 7. 验收清单（对照联调页行为）

- [ ] 扫码配对成功，重启 App 后免配对直连（device_token 持久化生效）
- [ ] 发送消息 → ack → 打字机流式 → done 定稿（含触发工具调用的长回复）
- [ ] 多轮上下文记忆正确（服务端注入近 10 轮）
- [ ] 新建/切换会话互不串扰（session_id 隔离）
- [ ] 断网重连：退避提示 → 自动恢复 → 历史补齐
- [ ] 桌面端吊销本机设备 → App 收 4004 → 引导重新配对
- [ ] 错误 token → 4003 → 不重连并提示
- [ ] 输入超长内容（>32KB）→ 本地前置拦截（协议 1009 由服务端兜底）

## 8. 相关文件索引（桌面端仓库）

| 文件 | 作用 |
|---|---|
| `docs/ws-protocol-v1.md` | 协议 v1 冻结版（冲突时的最终权威） |
| `docs/android-app-ui-prototype.html` | UI 视觉契约：四页原型 + Design Token 对照表（Compose 映射基准） |
| `docs/remote-session-design.md` | 总体设计（App 端设计见 12.3 节） |
| `electron/remote-web/index.html` | Web 联调页（协议参考实现，行为对照物） |
| `electron/extension-tools/remote-session-service.ts` | 服务端实现（排查服务端行为时读） |
