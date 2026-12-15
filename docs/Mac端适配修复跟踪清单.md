# Mac 端适配与打包修复跟踪清单

> 用途：管理、查阅、跟踪 KikoAI Agent 未来 Mac 端（macOS / Apple Silicon + Intel）打包与运行的适配工作。
> 本文档是**跟踪台账**，不是设计方案；每项修复完成后回填「状态 / 验证结果 / 提交号」。

| 项目 | 内容 |
|---|---|
| 文档版本 | v1.0（2026-12-10 建立） |
| 评估基线 | `package.json` 2.5.14 / Electron 29.4.6 / electron-builder 24.13.3 |
| 当前结论 | 业务代码跨平台基础良好；**打包配置为纯 Windows，直接 `--mac` 会失败**，另有 6 处仅 macOS 暴露的运行期缺陷 |
| 适用范围 | 主进程 `electron/**`、打包配置 `package.json#build`、渲染层窗口框架 |

## 0. 状态约定

| 状态 | 含义 |
|---|---|
| `未开始` | 已确认问题，尚未动代码 |
| `进行中` | 已开始改动，未验证 |
| `待验证` | 代码已改完，等待 Mac 真机/打包验证 |
| `已完成` | Mac 上冒烟测试通过（见 §5） |
| `已搁置` | 评审后决定本期不做，需写明原因 |

修改本文档时：只改状态列与「变更记录」，问题描述与证据行号随代码变更同步更新（行号漂移属正常，以符号名为准）。

---

## 1. 任务总表

| ID | 优先级 | 问题 | 状态 |
|---|---|---|---|
| MAC-P0-01 | P0 | `package.json#build` 缺 `mac` 段（target/category/icon/asarUnpack） | 未开始 |
| MAC-P0-02 | P0 | 图标仅 `.ico`，缺 `.icns`；根目录 `icon-1024.png` 未接入构建 | 未开始 |
| MAC-P0-03 | P0 | sqlite3 原生模块：仓内为 win32 二进制，且未 `asarUnpack` | 未开始 |
| MAC-P0-04 | P0 | 无签名 / 公证（hardenedRuntime、entitlements、notarize） | 未开始 |
| MAC-P0-05 | P0 | 构建环境：dmg 必须在 macOS 构建（Windows 不可交叉编译） | 未开始 |
| MAC-P0-06 | P0 | Info.plist 扩展缺失（本地网络权限描述、应用类别） | 未开始 |
| MAC-P1-01 | P1 | 关窗后 `stopHeartbeat` / `stopRemoteSessionService` 在 mac 上不随重开恢复 | 未开始 |
| MAC-P1-02 | P1 | MCP stdio：非 win32 分支不做 PATH 修复，`npx`/`node` 找不到；进程树回收仅 SIGTERM | 未开始 |
| MAC-P1-03 | P1 | 自定义图片协议手拼 `file:///` + 绝对值路径 → 四斜杠，脆弱 | 未开始 |
| MAC-P1-04 | P1 | 远程会话 `0.0.0.0` 监听触发 macOS 本地网络授权 / 防火墙拦截 | 未开始 |
| MAC-P1-05 | P1 | 通知点击依赖现存窗口；mac 关窗后点通知无任何反应（6 处通知均如此） | 未开始 |
| MAC-P1-06 | P1 | 备忘录提醒硬依赖窗口，mac 关窗后提醒静默失效 | 未开始 |
| MAC-P2-01 | P2 | 窗口框架：`frame:false` 自绘右上三键，无红绿灯、`maximize` 语义为 zoom | 未开始 |
| MAC-P2-02 | P2 | Notification 传 `icon.ico`，macOS 忽略，需依赖 bundle icon | 未开始 |
| MAC-P2-03 | P2 | 默认目录 `~/Documents` 触发 TCC 授权，向导需文案告知 | 未开始 |
| MAC-P2-04 | P2 | Electron 29 已 EOL，建议评估升级（Chromium 122） | 未开始 |
| MAC-P2-05 | P2 | 仓库内 win 专用杂物（`local_node/`、`rcedit.exe`、`scripts/fix-exe-metadata.js`） | 未开始 |
| MAC-P2-06 | P2 | macOS 通知权限状态未检测、前台抑制横幅、无引导 | 未开始 |

---

## 2. P0 · 打包链路（不做则无法产出可安装的 Mac 包）

### MAC-P0-01 补 `mac` 构建配置

- **现象**：`build` 段只有 `win` / `nsis`，全局 `icon: "build/icon.ico"`。
- **证据**：[package.json](../package.json#L70-L107)
- **要点**
  1. 新增 `mac` 段：`target` 至少 `dmg` + `zip`（zip 用于增量/自动更新预留）、`arch` 覆盖 `x64` 与 `arm64`（或 `universal`）。
  2. `mac.icon` 不能指向 `.ico`，须 `.icns` 或 ≥512px `.png`。
  3. `category`（如 `public.app-category.productivity`）。
  4. `asarUnpack` 见 MAC-P0-03。
  5. 保留 `win` 段不动，确认 Windows 打包行为无回归。
- **验收**：在 macOS 上 `npm run build` 产出 `.dmg` + `.zip`，`open` 后无格式相关报错。

### MAC-P0-02 图标资源链路

- **现象**：`build/` 仅 `icon.ico`；仓库根有 `icon-1024.png` 未被构建引用。
- **证据**：[build/](../build)（仅 icon.ico）、[icon-1024.png](../icon-1024.png)
- **方案**：由 `icon-1024.png` 生成 `build/icon.icns`（`iconutil`），`mac.icon` 指向它；`extraResources` 的 `icon.ico` 保留（Windows 通知在用）。
- **验收**：Dock 图标、Finder 中 .app 图标、通知图标均显示正常，无默认 Electron 图标。

### MAC-P0-03 原生模块与 asar 处理

- **现象**：`app.asar` 内存在 `node_modules/sqlite3/build/Release/node_sqlite3.node`，且 `resources/` 下无 `app.asar.unpacked`；SQLite 是唯一原生依赖。
- **证据**：[db.ts](../electron/db.ts#L1-L14)、`release/win-unpacked/resources/app.asar`（实测路径 `node_modules/sqlite3/build/Release/node_sqlite3.node`）、[package.json](../package.json#L12-L13)（`npmRebuild: false` + `postinstall: install-app-deps`）
- **要点**
  1. Mac 构建机必须重新 `npm install`（不可 `--ignore-scripts`），否则 sqlite3 保留 win32 二进制，启动即崩。
  2. sqlite3 `5.1.7` 官方 release 已提供 `napi-v3/v6-darwin-arm64` 与 `darwin-x64` 预编译（无需 Xcode 编译），但要确认 `.npmrc` 的 `sqlite3_binary_host_mirror` 对 darwin 资源可得。
  3. 增加 `asarUnpack: ["**/*.node"]`（或精确到 `node_modules/sqlite3/**`）：避免公证 + hardenedRuntime 下从临时目录 dlopen 未签名 dylib 被 library validation 拒绝。
- **验收**：Mac 包首次启动能创建 `~/Library/Application Support/KikoAI Agent/kikoai.db`，FTS 搜索、知识库可用。

### MAC-P0-04 签名与公证

- **现象**：无 `hardenedRuntime` / `entitlements` / `notarize` / `afterSign`；产出为未签名包 → Gatekeeper 拦「无法验证开发者」。
- **证据**：[package.json](../package.json#L70-L107)
- **前置**：Apple Developer Program 账号、Developer ID Application 证书、`APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID`。
- **要点**：开启 `hardenedRuntime`；Electron 必需 entitlements（`allow-jit`、`allow-unsigned-executable-memory`，配合 MAC-P0-03 视情况 `disable-library-validation`）；接入 notarize（`@electron/notarize` 或 electron-builder 内置）。
- **验收**：新机器双击 dmg 安装后直接可启动，无「已损坏」提示；`spctl -a -vv` 通过。

### MAC-P0-05 构建环境与产物流转

- **现象**：现有产物在 Windows（`release/win-unpacked`）；electron-builder 无法在 Windows 产出 mac dmg。
- **方案**：确定 Mac 构建机或 CI `macos-latest` runner；`build` 脚本拆分为 `build:win` / `build:mac`，避免误用 `cross-env ELECTRON_BUILDER_CACHE=./.cache` 单一缓存目录导致跨平台产物混用。
- **验收**：Mac 机器上从干净 clone 到出包全流程可复现（README/CI 中记录）。

### MAC-P0-06 Info.plist 扩展

- **现象**：`extendInfo` 为空；远程会话监听 `0.0.0.0:27392`（见 [remote-session-service.ts](../electron/extension-tools/remote-session-service.ts#L560-L623)），macOS 14/15 需要本地网络权限描述。
- **方案**：`mac.extendInfo` 增加 `NSLocalNetworkUsageDescription`（中文说明「用于同一局域网内的手机端与桌面对话」）、`LSApplicationCategoryType`；如后续接通知中心可补 `NSUserNotificationAlertStyle`。
- **验收**：首启远程会话时系统弹出本地网络授权，允许后手机端可连；拒绝后 UI 有明确提示（见 MAC-P1-04）。

---

## 3. P1 · 运行期缺陷（能启动，功能会坏）

### MAC-P1-01 窗口重开不恢复后台服务

- **现象**：`window-all-closed` 中调用 `stopHeartbeat()` 与 `stopRemoteSessionService()`；darwin 下不退出进程，`activate` 仅 `createWindow()`，心跳调度与远程会话不会重新启动。
- **证据**：[main.ts](../electron/main.ts#L170-L194)；`stopHeartbeat` 内 `clearInterval` 后仅由启用开关重新拉起（[heartbeat-service.ts](../electron/extension-tools/heartbeat-service.ts#L873-L880)、[toggle-global 处](../electron/extension-tools/heartbeat-service.ts#L1033-L1045)）
- **附带现象**：定时任务调度器与备忘录检查器**未被停止**，会继续运行；于是 mac 关窗后呈现「定时任务照跑、心跳停摆」的不对称状态，排查时容易误判。
- **方案**：把服务启停与「是否有窗口」解耦，或在 `activate`（重建窗口）时按持久化配置重启心跳/远程会话；停止逻辑改为仅 doc 真正退出时执行。
- **验收**：mac 上关闭窗口 → Dock 重开 → 心跳规则继续按计划触发、远程会话端口重新监听（`lsof -i:27392` 可见）。

### MAC-P1-02 MCP stdio 的 PATH 与进程树回收

- **现象**：`resolveStdioCommand` 非 win32 直接返回原命令；Finder 启动的 app PATH 仅 `/usr/bin:/bin:/usr/sbin:/sbin`，`npx`/`node`/brew 安装的 CLI 全部 ENOENT。`killProcessTree` 在 mac 仅 `process.kill(pid,'SIGTERM')`，无法回收 `npx → node` 孙进程。
- **证据**：[mcp-client-manager.ts](../electron/mcp/mcp-client-manager.ts#L190-L229)
- **方案**：启动时读取登录 shell 环境（如 `shell-env` / `fix-path` 思路，或 `zsh -lic 'echo $PATH'` 注入 `process.env.PATH`）；mac 回收改 `spawn` 时 `detached:true` + `process.kill(-pid, 'SIGTERM')` 杀进程组，超时后升级 `SIGKILL`。
- **验收**：配置一个 `npx` 型 stdio MCP 服务器，Mac 上能连接并列出工具；退出应用后 `ps` 无残留子进程。

### MAC-P1-03 自定义图片协议的 file URL 拼接

- **现象**：`'file:///' + absPath.replace(/\\/g,'/')`。Windows 盘符路径正确；mac 绝对路径以 `/` 开头 → 生成 `file:////Users/...`，依赖 Chromium 容错。
- **证据**：[main.ts](../electron/main.ts#L296-L300)（vault-image）、[main.ts](../electron/main.ts#L343-L345)（workspace-image）
- **方案**：统一改 `pathToFileURL(absPath).toString()`（`node:url`）；保持 URL 编码与目录穿越校验不变。
- **验收**：Mac 上笔记附件图与任务空间图片（`vault-image://`、`workspace-image://`）均正常渲染；Windows 侧无回归。

### MAC-P1-04 本地网络授权与防火墙

- **现象**：HTTP/WS 服务绑定 `0.0.0.0:27392`，macOS 会弹本地网络权限与防火墙入站提示；拒绝后远程会话静默失败。
- **证据**：[remote-session-service.ts](../electron/extension-tools/remote-session-service.ts#L617-L623)
- **方案**：依赖 MAC-P0-06 的 plist 描述；运行期在远程会话面板检测「服务已启动但无外部连接」时给出权限排查提示；错误信息区分 EADDRINUSE / EACCES。
- **验收**：Mac 首次启用远程会话 → 授权弹窗 → 手机端成功配对；拒绝授权时 UI 出现可操作提示。

### MAC-P1-05 通知点击无法唤起窗口

- **现象**：6 处通知的 `click` 回调都是「取 `BrowserWindow.getAllWindows()[0]`，有窗口就 show+focus，没有就什么都不做」。mac 关窗后进程仍存活（主窗口已置空），此时点通知完全无响应，用户会以为应用挂了。
- **证据**：[scheduler-service.ts](../electron/extension-tools/scheduler-service.ts#L61-L67)、[heartbeat-service.ts](../electron/extension-tools/heartbeat-service.ts#L120-L126)、[handoff-service.ts](../electron/extension-tools/handoff-service.ts#L121-L127)、[memo-handlers.ts](../electron/extension-tools/memo-handlers.ts#L111-L117)、[communication-service.ts](../electron/extension-tools/communication-service.ts#L90-L96)、[agent-tools.ts](../electron/agent-tools.ts#L1339-L1345)
- **方案**：抽出统一的「唤起主窗口」函数：无窗口时复用 `main.ts` 的 `activate` 路径重建窗口（并把待查看的上下文通过 IPC 投递给新窗口），有窗口时保持 show+focus。与 MAC-P1-01 一并处理，避免两处各自实现。
- **验收**：mac 上关闭窗口 → 触发一次心跳/定时任务/交接通知 → 点击通知，应用窗口重新出现并聚焦到对应模块。

### MAC-P1-06 备忘录提醒的窗口硬依赖

- **现象**：提醒检查器在取窗口后直接 `if (!win || win.isDestroyed()) return;`，即**无窗口时整轮提醒直接跳过**（连系统通知都不发）。mac 关窗后应用仍运行，备忘录到点后静默无提醒。
- **证据**：[memo-handlers.ts](../electron/extension-tools/memo-handlers.ts#L76-L100)
- **影响面**：`remind_notified` 未被置 1，所以重开窗口后会补发——不会丢数据，但「按时提醒」这一功能在 mac 的常见使用姿势（关窗留着 Dock 图标）下失效。
- **方案**：把窗口依赖拆开——系统通知与 `remind_notified` 更新不依赖窗口；仅 UI 内提醒（`memo:remind` IPC）需要窗口，无窗口时只发通知。
- **验收**：mac 关窗状态下到点仍弹通知；重开窗口后待办提醒不重复轰炸、也不漏。


---

## 4. P2 · 体验与维护性

### MAC-P2-01 窗口框架与 mac 交互习惯

- **现象**：`frame:false` + `titleBarStyle:'hidden'`，自绘最小化/最大化/关闭在右上角；mac 无红绿灯，`win.maximize()` 语义为 zoom 而非全屏；未设 `Menu` 会出现默认 Electron 应用菜单。
- **证据**：[main.ts](../electron/main.ts#L124-L149)、[TitleBar.vue](../src/components/TitleBar.vue#L59-L73)
- **方案（择一，需评审）**：A. 保持自绘统一（仅在 mac 上增加 `titleBarStyle:'hiddenInset'` + 红绿灯占位左侧 padding）；B. mac 分支使用原生 titlebar 并隐藏自绘三键。菜单建议显式 `Menu.setApplicationMenu` 提供标准 Cmd+Q/Cmd+W/Cmd+M。
- **验收**：mac 上窗口可拖拽、可缩放、可全屏（或明确禁用全屏），关闭/最小化行为符合系统习惯；`Cmd+Q` 正常退出。

### MAC-P2-02 通知图标

- **现象**：多处 Notification 传 `path.join(process.resourcesPath,'icon.ico')`，macOS 忽略该参数。
- **证据**：[heartbeat-service.ts](../electron/extension-tools/heartbeat-service.ts#L116)、[scheduler-service.ts](../electron/extension-tools/scheduler-service.ts#L57)、[memo-handlers.ts](../electron/extension-tools/memo-handlers.ts#L103)、[handoff-service.ts](../electron/extension-tools/handoff-service.ts#L111)、[remote-session-service.ts](../electron/extension-tools/remote-session-service.ts#L152)、[communication-service.ts](../electron/extension-tools/communication-service.ts#L86)、[agent-tools.ts](../electron/agent-tools.ts#L1334)
- **方案**：不改调用点（`icon` 在 mac 无害），通过 MAC-P0-02 的 `.icns` 保证通知图标正确；如需分组/权限，再评估 `UNUserNotificationCenter`。
- **验收**：mac 上触发一次心跳通知，图标为应用图标且点击可聚焦窗口。

### MAC-P2-03 默认目录的 TCC 授权

- **现象**：建议默认路径为 `~/Documents/KikoAI Vault` / `~/Documents/KikoAI Workspace`，mac 首次访问触发「文件与文件夹」授权。
- **证据**：[config-status.ts](../electron/config-status.ts#L91-L105)
- **方案**：初始化向导文案说明「首次将请求访问文稿目录」；授权失败时引导改选其他目录，不阻塞流程。
- **验收**：新机器向导全流程无死锁；拒绝授权后可改选 `~/KikoAI` 等目录继续。

### MAC-P2-04 Electron 版本评估

- **现象**：Electron 29（Chromium 122）已 EOL。
- **方案**：单独起一次升级评估（29 → 最新 LTS 线），确认 `protocol.handle`、`printToPDF`、`BrowserWindow` 与 sqlite3 ABI（N-API 不受影响）无行为变化；不改业务逻辑。
- **验收**：升级分支在 Windows + Mac 双端冒烟通过。

### MAC-P2-05 仓库杂物清理

- **现象**：`local_node/node-v20.11.1-win-x64/`（整个 Windows Node 发行版）、`rcedit.exe`、`scripts/fix-exe-metadata.js` 均只在 Windows 有意义的本地工具。
- **证据**：[local_node/](../local_node)、[rcedit.exe](../rcedit.exe)、[fix-exe-metadata.js](../scripts/fix-exe-metadata.js)
- **方案**：确认无脚本引用（主进程代码中无 `local_node` 引用）后移出仓库或加入 `.gitignore`；`files` 白名单已排除，不影响包体。
- **验收**：干净 clone 体积下降，双端构建均不受影响。

### MAC-P2-06 macOS 通知权限与前台行为

- **现象**：所有通知点只用 `Notification.isSupported()` 判断，未检测系统通知授权状态；macOS 用户可在「系统设置 → 通知」里关闭本应用，代码侧完全无感知。另外 macOS 在应用处于前台时通常不展示横幅，用户可能误以为通知没发。
- **证据**：6 处 `Notification` 调用点（见 MAC-P1-05 证据列表）
- **方案**：设置页提供「发送测试通知」；连续多次通知无展示反馈时给出「请检查系统通知权限」的提示文案；前台场景改为应用内提示（现有 IPC 通道已可用）。
- **验收**：mac 关闭系统通知权限后，应用内能提示用户去开启；前台执行任务时用户在应用内能看到结果提示。

---

## 5. Mac 冒烟测试清单（每轮打包后执行）

| # | 用例 | 关联任务 | 期望 |
|---|---|---|---|
| 1 | 新机器双击 dmg 安装并启动 | P0-04 | 无 Gatekeeper 拦截 |
| 2 | 首启创建数据库、完成向导 | P0-03 / P2-03 | 正常建库，路径在 `~/Library/Application Support/KikoAI Agent` |
| 3 | 笔记仓库选择 `~/Documents` 目录并写入笔记 | P2-03 | 授权弹窗后读写正常 |
| 4 | 附件图片、任务空间图片展示 | P1-03 | 图片正常渲染，无 404/403 |
| 5 | 知识库导入文档并搜索（FTS + jieba） | P0-03 | 中文搜索命中 |
| 6 | 关闭窗口 → Dock 重开 | P1-01 | 心跳、远程会话恢复 |
| 7 | 关窗状态下等一个定时任务到点 | 定时任务（§6 已判定逻辑等价） | 任务仍执行并写入日志；系统通知弹出 |
| 8 | 关窗状态下点击该通知 | P1-05 | 主窗口被重建并聚焦到对应模块 |
| 9 | 关窗状态下等备忘录到点 | P1-06 | 系统通知仍弹出，不静默跳过 |
| 10 | 启用远程会话并手机配对 | P0-06 / P1-04 | 授权后连通 |
| 11 | 配置 `npx` 型 MCP 服务器 | P1-02 | 连接成功、工具可列 |
| 12 | 系统设置中关闭本应用通知后再触发 | P2-06 | 应用内有可操作提示，不静默失败 |
| 13 | 退出应用 | P1-02 | 无残留子进程（`ps aux \| grep -i mcp`） |
| 14 | 触发通知（心跳/定时任务） | P2-02 | 图标与应用名正确 |
| 15 | Windows 包回归（同版本） | 全部 | 无行为变化 |

---

## 6. 已核查、判定为非问题（避免重复排查）

| 项 | 结论 | 依据 |
|---|---|---|
| 路径拼接 | 全程 `path.join/resolve`，无硬编码盘符或反斜杠 | [vault-service.ts](../electron/vault-service.ts#L167-L168) |
| 目录穿越校验 | 使用 `path.sep` 归一化，跨平台正确 | [main.ts](../electron/main.ts#L336-L341) |
| Windows 专有命令 | 仅 `cmd.exe` / `taskkill` 两处，且已做 `win32` 分支 | [mcp-client-manager.ts](../electron/mcp/mcp-client-manager.ts#L205-L229) |
| 前端字体 | `Inter → -apple-system → PingFang SC` 回退完备 | [style.css](../src/style.css#L50-L51) |
| `jieba-wasm` | nodejs 版 `readFileSync` 读取 wasm，asar 内可读 | [fts-utils.ts](../electron/fts-utils.ts#L8-L28) |
| 其它依赖 | `jimp`/`mammoth`/`pdf-parse`/`imapflow`/`nodemailer` 均为纯 JS，无原生编译 | `package.json` |
| 渲染层 Node API | `nodeIntegration:false` + `contextIsolation:true`，无平台专有调用 | [main.ts](../electron/main.ts#L141-L145) |
| Obsidian CLI | `obsidian-cli.ts` 未被 `main.ts` 注册，属死代码，不影响 mac | `electron/obsidian-cli.ts` |
| 单实例 / 重启逻辑 | `requestSingleInstanceLock` + `second-instance` 聚焦可用 | [main.ts](../electron/main.ts#L100-L121) |
| 定时任务调度 | 纯 DB 时间戳比对（`next_run_at` 为 UTC ISO 字符串）+ 30s 轮询，无平台 API；时区变化不影响判定 | [scheduler-service.ts](../electron/extension-tools/scheduler-service.ts#L312-L342) |
| 心跳触发判定 | `interval` / `quietHours` / 每日上限全部基于本地时间与 `Date.now()`，无系统空闲检测或平台能力依赖 | [heartbeat-service.ts](../electron/extension-tools/heartbeat-service.ts#L71-L109) |
| 心跳执行链路 | 主进程 LLM + 工具调用，不依赖窗口存在；窗口不存在时仅 `broadcastPhase` 静默跳过 | [heartbeat-service.ts](../electron/extension-tools/heartbeat-service.ts#L133-L141) |
| 通知 API 用法 | 所有调用点均有 `Notification.isSupported()` 保护，仅用 `title`/`body`/`icon`；`icon` 在 macOS 被忽略但不报错 | 见 MAC-P1-05 证据列表 |
| `setAppUserModelId` | 仅 Windows 生效（通知/任务栏归属），mac 无副作用 | [main.ts](../electron/main.ts#L220-L222) |
| 屏幕录制权限 | 代码中无 `desktopCapturer`/`capturePage`，视觉能力走 API 上传，不触发 macOS 屏幕录制 TCC | `electron/**` 全量检索 |
| 睡眠唤醒补偿 | 定时任务按 `next_run_at <= now` 拾取，唤醒后下一轮（≤30s）补跑一次；重复周期不会连环补跑 | [scheduler-service.ts](../electron/extension-tools/scheduler-service.ts#L318-L334) |

---

## 7. 建议执行顺序

1. **P0-05 + P0-01 + P0-02**：先把 Mac 构建链路跑通（能出未签名 dmg）。
2. **P0-03 + P0-06**：解决原生模块加载与权限描述，保证 app 能真正启动。
3. **P1-03 → P1-02 → P1-01 → P1-04**：按「影响面 × 修复成本」排序，先修纯代码级问题。
4. **P0-04**：签名公证放最后，因为它依赖证书到位，且不改代码逻辑。
5. **P2**：随版本迭代插空处理，其中 P2-01 需要交互评审后再动。

---

## 8. 变更记录

| 日期 | 版本 | 变更 |
|---|---|---|
| 2026-12-10 | v1.0 | 初始建立，基于静态代码评估输出 P0/P1/P2 共 15 项 |
| 2026-12-10 | v1.1 | 专项复核「系统通知 / 定时任务 / 心跳」链路：新增 P1-05（通知点击无窗口时失效）、P1-06（备忘录提醒窗口硬依赖）、P2-06（通知权限与前台行为）；补充 7 条已核查结论 |
