# MCP 客户端设计方案（Model Context Protocol）

> **版本**: v1.0
> **状态**: 设计已确认，待实施
> **创建日期**: 2026-10-09
> **目标版本**: 应用 2.6.x
> **文档用途**: 实施进度跟踪 + 开发过程设计偏移记录。每完成一项任务请勾选对应条目；发生设计变更请追加至「设计偏移记录」章节，勿直接篡改已确认的决策章节。

---

## 1. 背景与目标

为 KikoAI Agent 增加 MCP 客户端能力，连接第三方 MCP 服务，扩展业务场景：

- **远程 SaaS 服务**：飞书（云文档/多维表格/消息/日历）、腾讯文档等官方 MCP 端点
- **本地程序服务**：用户机器上其他程序自带的 MCP 服务（监听 localhost 端口），或通过 npx 拉起的本地 stdio 服务器

Agent 通过现有工具调用链路（`DynamicAgentToolRegistry`）透明地调用这些外部工具，无需修改核心会话结构。

### 1.1 可行性结论（已分析确认）

| 维度 | 结论 |
|---|---|
| 架构契合度 | 高。`AgentTool` 接口与 MCP Tool 定义（name + description + JSON Schema）几乎 1:1 映射 |
| 侵入性 | 极低。`llm.ts` / `agent-tools.ts` / `toolbox-service.ts` 零改动，全部新代码进独立 `electron/mcp/` 目录 |
| 现成扩展点 | `DynamicAgentToolRegistry.registerExtensionTool()` + `addAutoEnabledFunctions()`（AAA Runtime 已有完整先例） |
| 周边设施 | 60s 超时（`executeToolWithTimeout`）、HITL 确认（`x-hitl`）、AES 加密（vision 先例）全部可复用 |

---

## 2. 目标服务接入形态（调研结论 2026-10-09）

| 服务 | 传输 | 端点/命令 | 认证 |
|---|---|---|---|
| 飞书（远程） | StreamableHTTP | `https://mcp.feishu.cn/mcp`（POST） | HTTP 请求头携带 Access Token（开放平台建应用 + 申请 API 权限） |
| 飞书（本地） | stdio | `npx -y @larksuiteoapi/lark-mcp mcp -a <app_id> -s <app_secret>` | 命令行参数 / 环境变量 |
| 腾讯文档 | StreamableHTTP | `https://docs.qq.com/openapi/mcp` | `Authorization` 请求头（开放平台获取 MCP token） |
| 本地程序自带 | StreamableHTTP 或 stdio | `http://localhost:<port>/mcp` 或程序自带命令 | 通常无认证或简单 token |

**关键事实**：
- 主流远程服务均为 StreamableHTTP + 自定义 header 认证，官方 SDK 原生支持
- stdio 是本地生态标配（飞书官方推荐本地形态也是 stdio，SSE 已被其标记 Deprecated）
- 飞书 access_token 有效期约 2 小时，P0 阶段手动更换，P1 做自动刷新

> **⚠ 验证标准声明（2026-10-09 更新）**：上表飞书/腾讯文档仅为接入形态示例，**不作为 P0 开发与验证标准**（配置复杂、验证成本高）。实际验证用例由产品负责人按需提供。首个验证用例：Kiko Workbench MCP adapter（stdio 型，`node` 直启 + env 注入 `KIKO_WS_URL`/`KIKO_TOKEN`，依赖本地程序监听 `ws://127.0.0.1:47830`）。

---

## 3. 设计决策记录（ADR）

以下决策已与产品负责人确认，实施过程中如需变更必须走「设计偏移记录」流程。

| # | 决策项 | 结论 | 理由 | 日期 |
|---|---|---|---|---|
| D1 | P0 认证方式 | 手动填 token（HTTP 走 headers，stdio 走 env） | 快速跑通全链路；飞书 token 过期问题 P1 解决 | 2026-10-09 |
| D2 | UI 入口 | 设置页第 8 个标签页「MCP 服务」 | 沿用缓存管理/视觉工具既有模式，信息架构一致 | 2026-10-09 |
| D3 | 工具注入策略 | 服务器级开关 + 工具级细控 | 飞书一家即几十个工具，需防撑爆上下文 | 2026-10-09 |
| D4 | 传输支持 | P0 同时支持 StreamableHTTP + stdio，SSE 兼容 | SDK 内两者仅 transport 参数差异，核心代码 90% 复用 | 2026-10-09 |
| D5 | 配置导入格式 | 业界标准 `mcpServers` JSON 格式（Claude Desktop / Cursor 兼容） | 用户可直接粘贴任意来源的 MCP 配置 | 2026-10-09 |
| D6 | 连接测试时机 | 保存配置时立即测试连接 | JSON 错误/token 失效在保存刻暴露，不等启用 | 2026-10-09 |
| D7 | 工具命名空间 | `mcp_<server>_<tool>` | 防与现有 14 组工具撞名 | 2026-10-09 |
| D8 | 凭据存储 | AES-256-CBC 加密落库，复用 vision_config 加密机制 | 安全一致性 | 2026-10-09 |
| D9 | SDK 依赖 | `@modelcontextprotocol/sdk`（官方 TS SDK） | 与项目栈完美匹配，三传输齐备 | 2026-10-09 |
| D10 | 进程模型认知 | 每个服务器 = 一个连接会话；仅 stdio 型背后挂子进程（由我们拉起并回收） | 生命周期工程量仅作用于 stdio 型 | 2026-10-09 |
| D11 | 启动行为 | 应用启动后异步连接已启用服务器，不阻塞启动 | 启动性能优先 | 2026-10-09 |
| D12 | 写操作安全 | MCP 工具按名称启发式（create/update/delete/write/set/send 等前缀）挂 `x-hitl: confirm` | 外部工具不可预知语义，写操作默认人工确认 | 2026-10-09 |

---

## 4. 架构设计

### 4.1 模块关系

```
┌─ KikoAI Agent ─────────────────────────────────────────────┐
│  Agent Loop（llm.ts，零改动）                               │
│      ↓ getAvailableToolDefinitions / executeTool            │
│  DynamicAgentToolRegistry（toolbox-service.ts，零改动）      │
│      ↑ registerExtensionTool + addAutoEnabledFunctions      │
│  ┌─ electron/mcp/（全新独立模块）────────────────────────┐  │
│  │ MCP Client Manager（常驻主进程，非独立进程）           │  │
│  │  ├─ StreamableHTTP ← 飞书远程/腾讯文档/本地端口       │  │
│  │  ├─ stdio（spawn 子进程）← npx/本地程序 MCP 命令      │  │
│  │  ├─ SSE（兼容旧服务器）                               │  │
│  │  └─ 认证层：headers 注入（HTTP）/ env 注入（stdio）    │  │
│  │ MCP Tool Adapter：mcp_<server>_<tool> 命名空间转换     │  │
│  │ IPC Handlers：配置 CRUD / 连接测试 / 工具开关同步      │  │
│  └───────────────────────────────────────────────────────┘  │
│  前端：Settings.vue 第 8 标签页 → McpSettings.vue            │
└────────────────────────────────────────────────────────────┘
```

### 4.2 数据流

1. **启动**：`initMcpModule(db)` → 读取 `mcp_servers` 中 `enabled=1` 的配置 → 异步逐个连接 → `tools/list` → 转换注册（autoEnabled）→ 广播状态给前端
2. **对话中调用**：Agent Loop 选中 `mcp_<server>_<tool>` → `executeToolWithTimeout`（60s 兜底）→ adapter 桥接 `client.callTool()` → 结果序列化为字符串返回
3. **工具列表变更**：SDK `tools/list_changed` 通知 → 重新拉取清单 → 增量同步注册表 + `mcp_tool_overrides`
4. **退出**：`app.on('will-quit')` → 逐个 `client.close()`（stdio 型同步 kill 子进程，防孤儿）

### 4.3 工具执行结果约定

MCP `callTool` 返回 content 数组，转换规则：

| content type | 处理 |
|---|---|
| `text` | 直接取 text 字段 |
| `image` | 序列化为 `[MCP 图片，略]` 占位（P0 不渲染外部工具图片） |
| `resource` | 取 uri + 文本摘要 |
| `isError: true` | 原样返回错误文本（Agent 自行决策重试或求助） |

结果统一追加来源标注：`[来自 MCP 服务器: <name>]`。

---

## 5. 数据库设计

### 5.1 mcp_servers（服务器配置表）

```sql
CREATE TABLE IF NOT EXISTS mcp_servers (
  id TEXT PRIMARY KEY,              -- UUID
  name TEXT NOT NULL UNIQUE,        -- 服务器显示名（同时用于工具命名空间，限 [a-z0-9_] 小写规范）
  transport TEXT NOT NULL,          -- 'http' | 'sse' | 'stdio'
  url TEXT,                         -- http/sse 型端点
  headers TEXT,                     -- JSON：HTTP 认证头（值 AES 加密后存储）
  command TEXT,                     -- stdio 型可执行命令（如 npx）
  args TEXT,                        -- JSON：命令参数数组
  env TEXT,                         -- JSON：环境变量（值 AES 加密后存储）
  enabled INTEGER DEFAULT 0,        -- 服务器级开关
  status TEXT DEFAULT 'disconnected', -- connected | disconnected | error | connecting
  last_error TEXT,                  -- 最近一次连接/调用错误信息
  tool_count INTEGER DEFAULT 0,     -- 已发现工具数（缓存展示用）
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
```

### 5.2 mcp_tool_overrides（工具级开关表）

```sql
CREATE TABLE IF NOT EXISTS mcp_tool_overrides (
  server_id TEXT NOT NULL,
  tool_name TEXT NOT NULL,          -- MCP 原始工具名（不含 mcp_ 前缀）
  enabled INTEGER DEFAULT 1,        -- 默认启用，用户可单独禁用
  PRIMARY KEY (server_id, tool_name),
  FOREIGN KEY (server_id) REFERENCES mcp_servers(id) ON DELETE CASCADE
);
```

### 5.3 加密说明

- `headers` / `env` 中的**敏感值**（Authorization、token、secret 类 key 名启发式识别）使用 AES-256-CBC 加密，复用 `vision_config` 表同款加密工具函数
- 其余非敏感配置明文存储，便于调试

---

## 6. 模块设计

### 6.1 新增文件

| 文件 | 职责 | 关键接口 |
|---|---|---|
| `electron/mcp/mcp-types.ts` | 类型定义 | `McpServerConfig` / `McpServerStatus` / `McpDiscoveredTool` / IPC 通道名常量 |
| `electron/mcp/mcp-db.ts` | 数据层（偏移 #2 新增） | 两表 Promise 化 CRUD + headers/env 敏感值单值加密序列化 + 运行状态写回 |
| `electron/mcp/mcp-client-manager.ts` | 连接生命周期核心 | `initMcpModule(db)` / `connectServer(id)` / `disconnectServer(id)` / `reconnectServer(id)` / `shutdownAll()` / `getServerStatuses()` / `listServerTools(id)` |
| `electron/mcp/mcp-tool-adapter.ts` | MCP→AgentTool 转换 | `adaptTools(serverName, mcpTools, callFn): AgentTool[]` + `buildDiscoveredTools`（含 D7 命名空间、D12 HITL 启发式、4.3 结果转换） |
| `electron/mcp/mcp-handlers.ts` | IPC 注册 | `registerMcpHandlers(db)`：`mcp:save-server`（含 D6 保存即测试）/ `mcp:delete-server` / `mcp:toggle-server` / `mcp:list-servers` / `mcp:list-tools` / `mcp:toggle-tool` / `mcp:test-connection` |
| `src/components/McpSettings.vue` | 设置页标签组件 | 服务器卡片列表 + JSON 导入解析 + 编辑表单 + 连接状态徽标 + 工具清单开关 |

### 6.2 接入点（既有文件的最小改动）

| 文件 | 改动 |
|---|---|
| `electron/main.ts` | +`initMcpModule(db)`、+`registerMcpHandlers(db)`、+`app.on('will-quit')` 回收调用 |
| `electron/db.ts` | +两张表建表语句 |
| `electron/preload.ts` | +MCP 相关 IPC API 暴露 |
| `src/vite-env.d.ts` | +类型声明 |
| `src/components/Settings.vue` | +第 8 个标签页「MCP 服务」 |
| `src/App.vue` | +McpSettings 组件映射（如按 vision 模式拆分） |

### 6.3 关键实现细节

**JSON 导入解析（D5）**：

```typescript
// 输入业界标准格式，逐项解析为 McpServerConfig
// 规则：有 command → stdio；有 url → http（默认）或 sse（显式 "type": "sse"）
// name 取顶层 key，自动规范化为 [a-z0-9_]
{
  "mcpServers": {
    "feishu": { "command": "npx", "args": ["-y", "..."], "env": { "APP_ID": "..." } },
    "tencent-docs": { "url": "https://docs.qq.com/openapi/mcp", "headers": { "Authorization": "Bearer xxx" } }
  }
}
```

- 解析结果**预览确认**后再落库（列出将创建的服务器清单，用户确认）
- 同名服务器提示覆盖/跳过

**stdio 启动（Windows）**：

- `command: "npx"` 时使用 `shell: true` + Windows 下 `npx.cmd` 探测
- 启动失败（无 Node 环境）返回友好错误：`未检测到 Node.js/npx 环境，stdio 型 MCP 服务器依赖本机 Node 运行时`
- npx 冷启动慢（首次下载包可达 30s+），连接测试超时设 45s，UI 显示「正在下载依赖…」进度提示

**工具注册同步**：

- 连接成功 → `tools/list` → 过滤 `mcp_tool_overrides` 中 `enabled=0` 的工具 → `adaptTools()` → 逐个 `registerExtensionTool` + `addAutoEnabledFunctions`
- 断开/禁用 → 逐个 `unregisterExtensionTool`
- 工具数量上限保护：单服务器超过 50 个工具时 UI 警告提示（不阻断），建议用户细控

---

## 7. 用户旅程（UI 流程）

1. 设置 → 切换「MCP 服务」标签页 → 首次进入显示空状态引导 + 「导入 JSON 配置」按钮
2. 点击导入 → 粘贴 `mcpServers` JSON → 解析预览（服务器名/类型/端点或命令）→ 确认落库
3. 保存成功即自动测试连接（D6）→ 状态徽标：`连接中…` → `已连接（N 个工具）` 或 `失败（错误摘要）`
4. 展开服务器卡片 → 工具清单（名称 + 描述 + 单独开关）→ 默认全部启用
5. 启用服务器开关 → 工具注册进 Agent → 对话中可直接调用（写操作弹 HITL 确认，D12）
6. 禁用/删除服务器 → 工具即时注销，Agent 不再可见

---

## 8. 实施计划与进度跟踪

> 每完成一项将 `[ ]` 改为 `[x]`。任务发生变更见「设计偏移记录」。

### 阶段 P0：最小可用（目标：能连、能用、能管）

- [x] T0.1 安装 `@modelcontextprotocol/sdk`，验证与 Electron 29 / TS 5.4 兼容性 ✅ 2026-10-09（锁定 1.32.1；engines node>=18 满足 Electron 29/Node 20.9；strict 编译通过；三 transport 导入验证含 requestInit 自定义 headers；结论：客户端 capabilities 无 tools 字段——为服务端能力）
- [x] T0.2 `mcp-types.ts`：类型定义 + IPC 通道常量 ✅ 2026-10-09（McpTransport/McpServerConfig/McpServerSaveInput/McpServerListItem/McpDiscoveredTool/McpTestResult/McpStatusChangedPayload + MCP_IPC_CHANNELS 8 通道含 STATUS_CHANGED 状态广播 + normalizeServerName 规范化；strict 编译通过）
- [x] T0.3 `db.ts`：建 `mcp_servers` + `mcp_tool_overrides` 表，敏感字段加密读写工具函数 ✅ 2026-10-09（建表 SQL 落 db.ts；CRUD + 敏感值单值加密序列化独立为 `electron/mcp/mcp-db.ts`，见偏移记录 #2；删除不依赖 FK CASCADE（项目未开 PRAGMA foreign_keys），手动两步清理）
- [x] T0.4 `mcp-client-manager.ts`：连接/断开/重连/状态机 + stdio 子进程管理（spawn/close/错误监听）✅ 2026-10-09（并发防抖复用在途 Promise；45s 连接超时/30s listTools/55s callTool；stdio Windows 细节：npx/npm/yarn/pnpm 经 cmd.exe /c 包装、stderr pipe 诊断收集、taskkill /T /F 进程树回收；tools/list nextCursor 分页循环；意外断开 onclose 监听注销工具；shutdownAll 同步杀树防孤儿；状态三写一致：内存+库+STATUS_CHANGED 广播）
- [x] T0.5 `mcp-tool-adapter.ts`：工具转换（命名空间 + HITL 启发式 + 结果序列化）✅ 2026-10-09（纯转换层无连接状态；HITL 判定优先协议级 readOnlyHint、名称分词启发式兜底；超 64 字符名截断 + djb2 确定性哈希后缀防撞名；结果序列化覆盖 text/image/audio/resource/resource_link/structuredContent；adaptTools 签名扩展 callFn 桥接参数，见偏移记录 #3）
- [x] T0.6 `mcp-handlers.ts`：全部 IPC handlers + JSON 导入解析 + 保存即测试 ✅ 2026-10-09（7 通道全注册；save-server 校验链：transport 完备性/URL 协议/同名冲突/名称规范化，落库后 connectServer 立即测试（D6，enabled=0 也测）；JSON 解析按前端预览方案——解析规则落 McpSettings.vue（§6.3），主进程 save-server 做最终校验双层防线；附带修复：manager 的 refreshDiscovered 与注册解耦，未启用服务器保存后工具清单亦可展示）
- [x] T0.7 `main.ts` 接入：init + handlers 注册 + will-quit 回收 ✅ 2026-10-09（whenReady 内 registerMcpHandlers(db) + void initMcpModule(db)（D11 异步不阻塞）；新增 will-quit 钩子调 shutdownMcp() 同步杀进程树防孤儿 R6）
- [x] T0.8 `preload.ts` + `vite-env.d.ts`：API 暴露与类型声明 ✅ 2026-10-09（electron.mcp 命名空间 8 方法（7 invoke + onStatusChanged 返回退订函数防泄漏）；preload 以 type-only import 引 mcp-types（编译期擦除零运行时依赖）；vite-env.d.ts 顶层渲染侧类型双份定义（task-workspace 惯例）；electron tsc + vue-tsc 双侧通过）
- [x] T0.9 `McpSettings.vue`：服务器卡片列表 + JSON 导入 + 状态徽标 + 工具开关 ✅ 2026-10-09（独立组件遵循 ToolboxManager 先例；卡片 = 名称 + 传输徽标 + status-pill 状态徽标（订阅 onStatusChanged 广播实时刷新）+ 服务器开关 + 配置摘要 + 错误块 + 测试/编辑/删除 + 展开工具清单（逐工具开关 + 写操作标记 + >50 琥珀警告）；JSON 导入模态本地解析（mcpServers 标准格式 + 裸多服务器对象格式）→ 预览（同名标记"将跳过"）→ 逐个保存汇总反馈；编辑表单 transport 三选 chip + 按类型显隐字段 + 名称规范化预览提示；组件类型从 window.electron.mcp API 签名推断（vite-env.d.ts 模块级类型不可跨文件引用，ChatWindow L218 先例）；全 UI 复用 components.css 全局资产（card/btn-*/chip/status-pill/span.switch/form-*/modal-*）；saveMcpServer UPDATE 分支改为动态 SET 支撑敏感值不回显，见偏移记录 #4）
- [x] T0.10 `Settings.vue` 第 8 标签页接入 ✅ 2026-10-09（activeTab 类型/VALID_TABS 白名单/标签按钮「MCP 服务」/`<section v-if="activeTab === 'mcp'">` 内嵌 `<McpSettings />`，全部遵循 ToolboxManager 先例，零额外样式；vue-tsc 通过）
- [x] T0.11 端到端验证：本地 stdio 服务器（Kiko Workbench mcp-adapter，产品负责人提供）✅ 2026-10-09（三层验证全通过，验证后已清理测试数据：**协议层** SDK 直连 adapter——initialize 握手 + tools/list 26 工具 + 干净关闭，假 token 场景验证失败路径正常（Workbench 拒绝 → adapter 退出 → 连接关闭）；**API 层** Electron + CDP Runtime.evaluate 在真实渲染进程调用 window.electron.mcp 全 7 通道——saveServer 保存即测试（名称规范化 kiko-workbench→kiko_workbench，连接成功 26 工具）、listServers 卡片数据（connected/toolCount/hasEnv）、listTools（命名空间 mcp_kiko_workbench_* 格式正确、写操作标记 5 个：document.create/file.write/flashcard.add/flashcard.delete/window.set_plugin_ui_bounds）、toggleTool 开关生效、toggleServer 禁用→disconnected/启用→重连 connected 26 工具、deleteServer 级联清理；**UI 层** CDP DOM 操作 + 截图目检——设置页第 8 标签导航、McpSettings 页头双按钮、服务器卡片（stdio 徽标/绿色"已连接 · 26 个工具"状态徽标/开关/命令行摘要含"（含环境变量）"标记）、工具清单展开 26 行（名称+描述+开关、写操作红描边标记、行分隔线）、工具开关 UI 点击即时生效；token 取自 Workbench settings.json access_token；远程 HTTP 用例待产品负责人提供后补充验证）
- [x] T0.12 打包验证：electron-builder 产物中 stdio 启动、IPC、加密读写正常 ✅ 2026-10-09（npm run build 全链路成功：vue-tsc + vite build + tsc + electron-builder（Setup 155.9MB + win-unpacked）；打包版以 --remote-debugging-port 启动 + CDP 验证——**preload 注入** asar 内 preload.js OK（window.electron.mcp 可用）；**加密读写 + stdio** saveServer（KIKO_TOKEN AES-256-CBC 加密落库 → 解密注入 env → spawn 外部 node → stdio 握手）连接成功 26 工具；**IPC 通道** listServers（connected/toolCount 26/hasEnv true）+ listTools（26 个，命名空间 mcp_kiko_workbench_* 正确）+ deleteServer 级联清理；**UI** CDP DOM 导航至「MCP 服务」标签渲染正常（页头双按钮/空状态引导/8 标签齐全，截图目检；注：CDP 直调 API 保存绕过 UI 组件刷新逻辑，卡片列表为空属测试方法限制非产品缺陷——真实流程 saveForm 成功后即 refreshServers）；验证后已清理：应用进程、测试数据、临时脚本；**P0 全部 13 项完成**，远程 HTTP 用例待产品负责人提供后补充验证）
- [x] T0.13 P0 回归：现有 14 组工具注册与调用不受影响（重点：注册表无撞名）✅ 2026-10-09（**静态回归** electron/ 全目录无 `name: 'mcp_` 工具定义（mcp_ 前缀与现有工具命名空间天然隔离）；注册机制零侵入（DynamicAgentToolRegistry.registerExtensionTool + addAutoEnabledFunctions，AAA Runtime 同款路径）；llm.ts 零改动；**运行时回归** dev 实例（vite 5174 + CDP 9222）——启动日志 `[CapabilityRegistry] Initialized with 17 capabilities` 正常；toolbox:get-registered-tools 基线 52 个工具全量在列（核心 + 启用扩展 + AAA 9 个 + 3 个 AAA 应用 CRUD 18 个）且 0 个 mcp_ 前缀；**动态注册/注销周期** saveServer 内联 echo 型 stdio 服务器（node -e 最小协议面）→ mcp_t13_echo_test_ping 注册（52→53，原有 52 个无丢失）；同名重复保存正确触发冲突检测（success:false）；deleteServer → mcp_ 工具注销、总数回落 52、无残留、服务器列表清空；结论：现有工具注册与调用不受 MCP 模块影响，注册表无撞名）

### 阶段 P1：体验完善

- [ ] T1.1 飞书 app_id/app_secret 自动换取 tenant_access_token 并定时刷新（token 过期自愈）
- [ ] T1.2 断线自动重连（指数退避，最多 3 次）+ 状态变化实时推送前端
- [x] T1.3 工具定义精简（上下文优化·方案 A，2026-10-09 与产品负责人确认）✅ 2026-10-09（mcp-tool-adapter 转换层新增 compactText + compactInputSchema：**顶层描述**空白折叠为单空格后截断 ~160 字符（词边界优先，回溯点 <60% 位置则硬截兼容纯中文，省略号结尾）；**inputSchema** 深拷贝后递归截断所有层级 description ~60 字符（含嵌套 properties/items，type/required/enum 结构信息原样保留）；**仅 adaptTools 注入 LLM 路径精简**，buildDiscoveredTools（UI 展示）保留完整描述与 schema，深拷贝隔离保证原始对象不被修改；HITL 写操作标记与命名空间不受影响；tsc 编译 + 17 用例纯函数验证全通过（长/短描述、中英文、多行折叠、三层嵌套截断、深拷贝隔离、UI 路径完整性、HITL 保留））
- [ ] T1.4 连接日志面板（最近调用记录/错误历史，替换 last_error 单字段）
- [ ] T1.5 手动「重新连接」按钮 + 工具清单手动刷新
- [x] T1.6 手动按需挂载（上下文优化·方案 C 调整版，2026-10-09 二次确认：以对话窗口内用户手动选择为主形式，替代 Agent 自动挂载）：
  - **挂载模型**：`enabled`（连接管理，全局）与 `mounted`（上下文注入，**会话级**）分离——启用的服务器保持连接/状态徽标/清单可见，但仅当前对话 mounted 的服务器工具注入 LLM；新对话默认不挂载任何 MCP（上下文最省）
  - **存储**：conversations 表加 `mcp_mounted` 列（TEXT，JSON 数组，存规范化服务器名）
  - **注入过滤**：MCP 工具照常注册 registry（不改 DynamicAgentToolRegistry），llm.ts 请求入口按当前对话 mounted 集合过滤 `mcp_{server}_` 前缀工具——registry 零改动，会话隔离天然实现
  - **传参**：`llm-chat-stream`/`llm-chat-once` 增加 conversationId；主进程查库过滤
  - **T1.6a 底座** ✅ 2026-10-09（db.ts 列迁移 `migrateConversationsMcpMounted`（conversations.mcp_mounted TEXT NULL，PRAGMA 检查按需 ALTER）；mcp-db 新增 getConversationMountedServers（NULL/脏数据兜底空数组）+ setConversationMountedServers（全量替换，清洗规则与 normalizeServerName 对齐：先小写再剔除 [^a-z0-9_] + 去重）；mcp-handlers 注册 mcp:get-mounted / mcp:set-mounted 两通道（含参数校验）；**llm.ts 注入过滤**：新增私有方法 getAgentToolDefinitions——非 MCP 工具恒注入、MCP 工具按 `mcp_{server}_` 前缀逐服务器比对（server 名可含下划线不可切分）、未传 conversationId 不过滤（插件兼容）、读库失败降级全量（可用性优先）；runAgentLoop/runAgentLoopOnce 签名加可选 conversationId；**llm-chat-stream/once 解构加 conversationId**；preload chatStream 加第 5 可选参；ChatWindow 三处调用点传参（主路径 currentId、快捷指令路径 props.sessionId ?? undefined）；CDD 运行时验证通过：迁移日志 + IPC 往返（初始空/清洗去重/清空回 NULL/参数校验），过滤逻辑端到端验证随 T1.6b UI 一并执行）
  - **T1.6b UI（ChatWindow）** ✅ 2026-10-09（composer 操作条加 MCP 挂载入口按钮 `v-if="showMcpButton"`（存在已启用服务器时显示，插头线性图标，挂载/popover 打开时染强调色）；入口容器 .mcp-entry 相对定位锚定向上弹出的挂载 popover（标题 + 说明「勾选后该服务的工具将注入本对话上下文（下一轮生效）」+ 服务器行 = 纯 CSS 方形勾选框 + 名称 + 连接状态点(绿/琥珀/中性) + 状态文字 + 工具数，整行可点切换）；挂载 chips 展示在 composer-context 行（与引用笔记 chip 共用上下文行，dot 成功色区分 accent，chip 内 × 可移除）；watch(sessionId) 切对话重新加载挂载列表（与清附件同惯例）；onMounted 订阅 onStatusChanged 广播静默刷新列表 + onUnmounted 退订；closeDropdown 扩展外点关闭（.mcp-entry 容器判定）；**新对话草稿时序**：sessionId=null 时勾选仅本地草稿，sendMessage 创建会话后、chatStream 前落库（persistMountedServers 先标记归属再写库防 watch 并发覆盖，loadMountedSessions 归属守卫），老会话勾选即时落库；vue-tsc 通过；CDP 运行时验证全过：按钮条件显隐、popover 渲染（含真实 kiko_workbench「已连接 · 10 工具」/echo「已连接 · 1 工具」状态行）、勾选/chip 出现、chip 移除、外点关闭、toggle 闭环、IPC 往返+清洗（'Bad-Name!'→'badname'）+去重、**差分验证切对话重载**（挂载 echo 的会话 → 新对话 chip 清空 → 挂载改为 kiko_workbench → 切回会话 chip 恢复为 DB 新值，确证 watch 恢复逻辑非内存残留））
  - 与 T1.3 正交叠加：挂载后 Agent 看到的也是精简定义
  - **P2 遗留（T2.5）**：Agent 元工具 `mcp_toolbox` 自动挂载作为补充兜底（用户未手动选择时 Agent 自主发现能力，共享同一 mounted 存储），待手动挂载实际使用反馈后再评估

### 阶段 P2：进阶形态

- [ ] T2.1 OAuth 2.0 授权流程（飞书 user_access_token，浏览器拉起 + 回调）
- [ ] T2.2 MCP Resources / Prompts 能力支持（当前仅 Tools）
- [ ] T2.3 预置服务器模板库（飞书/腾讯文档一键添加，只填凭据）
- [ ] T2.4 多配置环境（同一服务器多套凭据切换）
- [ ] T2.5 Agent 元工具 `mcp_toolbox` 自动挂载（T1.6 手动挂载的补充兜底：用户未手动选择时 Agent 自主发现并挂载，共享 conversations.mcp_mounted 存储；待 T1.6 实际使用反馈后评估是否需要）

---

## 9. 设计偏移记录

> **使用规则**：开发过程中任何与第 3~7 章已确认设计不一致的实现变更，必须在此追加一行。格式：日期 / 所属任务 / 偏移内容 / 原因 / 影响范围（含是否需要同步修改本档其他章节）/ 状态（提案→已接受→已同步文档）。未经记录的偏移视为违规实现。

| 日期 | 任务 | 偏移内容 | 原因 | 影响范围 | 状态 |
|---|---|---|---|---|---|
| 2026-10-09 | T0.11 | 验证标准变更：飞书/腾讯文档不作为 P0 验证标准，改用产品负责人提供的实际用例（首个：Kiko Workbench mcp-adapter，stdio 型） | 两者配置复杂、验证成本高；实际业务以本地程序 MCP 为主 | §2 增加验证标准声明；§8 T0.11 任务描述已更新；R1/R3 保留为接入飞书/npx 类服务器时的已知限制，不阻塞 P0 | 已同步文档 |
| 2026-10-09 | T0.3 | 新增文件 `electron/mcp/mcp-db.ts`：两表 CRUD + 敏感值加密序列化 + 运行状态写回，未并入 db.ts 或 handlers | mcp-handlers 与 mcp-client-manager 均需 CRUD（公共依赖）；db.ts 仅承载建表（§6.2 接入点约定）；塞入任一既有文件均造成职责混杂 | 纯代码组织偏移，无行为变更；§6.1 表格已补充该文件行；删除操作不依赖 FK CASCADE（项目未开 PRAGMA foreign_keys），由 mcp-db.ts 手动两步清理 | 已接受，已同步文档 |
| 2026-10-09 | T0.5 | `adaptTools` 签名扩展：`adaptTools(serverName, tools, callFn)`，新增 McpCallToolFn 桥接参数（§6.1 原签名无此参数） | adapter 需调用 MCP Client 但不得持有连接状态（职责分离 + 防与 manager 循环依赖），调用能力以函数注入；另新增 buildDiscoveredTools 供 UI 工具清单构建 | 无行为变更；execute 闭包捕获 callFn 与原始工具名，注册名/调用名解耦；§6.1 mcp-tool-adapter 行关键接口同步更新 | 已接受，已同步文档 |
| 2026-10-09 | T0.9 | `saveMcpServer` UPDATE 分支改为动态 SET：headers/env 为 undefined 时跳过该列保持库中原值（原设计无条件覆盖） | 列表接口出于安全只回传 hasHeaders/hasEnv 布尔摘要不回显敏感值，编辑表单留空提交 headers=undefined，若无条件覆盖会把用户 token 误清空 | 三态语义：undefined=保持原值 / {}=清空 / 有值=覆盖（重新加密）；新建路径 undefined 与 {} 均落 NULL 无歧义；JSON 导入显式传值不受影响；url/command/args 保持"传什么存什么"（跨类型切换需清旧值） | 已接受 |

---

## 10. 风险与已知限制

| # | 风险/限制 | 等级 | 缓解措施 |
|---|---|---|---|
| R1 | 飞书 access_token 约 2h 过期，P0 需手动更换 | 高（体验） | UI 明示过期提醒；P1 自动刷新（T1.1） |
| R2 | stdio 型依赖用户机器 Node/npx 环境，打包版无内置 | 高（可用性） | 启动失败友好提示 + 文档引导安装 Node |
| R3 | npx 冷启动慢（首次下载依赖 30s+） | 中 | 45s 连接超时 + 下载中状态提示 |
| R4 | 单服务器工具数多（飞书 50+），token 成本上升 | 中 | 工具级开关（D3）+ 数量警告（6.3） |
| R5 | 添加 MCP 服务器 = 授权执行任意本地代码（stdio 型） | 中（安全） | UI 安全声明；写操作 HITL（D12） |
| R6 | 子进程泄漏（崩溃 orphan） | 中 | will-quit 强制回收 + 进程 exit 监听清理 |
| R7 | 第三方服务器工具描述质量参差，稀释 Agent 选择准确率 | 低 | 工具级禁用；P1 截断策略（T1.3） |
| R8 | `@modelcontextprotocol/sdk` 协议演进（StreamableHTTP 规范仍在迭代） | 低 | 锁定 SDK 版本，升级走偏移记录 |

---

## 11. 验收标准

### P0 验收

1. 粘贴标准 `mcpServers` JSON 可正确解析并创建服务器配置（stdio/http 两类）
2. 保存后自动测试连接，状态徽标准确反映：已连接（含工具数）/ 失败（含错误摘要）
3. 已启用的 stdio 服务器：应用启动后自动拉起子进程并注册工具；退出应用后无孤儿进程残留（任务管理器验证）
4. 已启用的 HTTP 服务器：token 正确时连接成功，错误时状态准确
5. Agent 对话中可调用 MCP 工具：参数正确传递、结果正确返回、60s 超时兜底生效
6. 写操作类工具（名称含 create/update/delete 等）调用前弹出 HITL 确认面板
7. 工具级开关：禁用后 Agent 不可见该工具，启用后即时恢复
8. 现有功能回归：原 14 组工具的注册与调用完全不受影响
9. 打包版（electron-builder NSIS 产物）全流程可用

---

## 12. 参考链接

- MCP 官方规范：https://modelcontextprotocol.io
- 官方 TS SDK：https://github.com/modelcontextprotocol/typescript-sdk
- 飞书远程 MCP 调用：https://open.feishu.cn/document/mcp_open_tools/developers-call-remote-mcp-server
- 飞书本地 OpenAPI MCP：https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/mcp_integration/mcp_installation
- lark-mcp npm 包：https://www.npmjs.com/package/@larksuiteoapi/lark-mcp
- 腾讯文档 MCP：https://docs.qq.com/open/document/mcp/tool-introduce/
