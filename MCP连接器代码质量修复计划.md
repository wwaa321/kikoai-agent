# MCP 连接器代码质量修复计划

> 本文档用于跟踪 MCP 连接器模块代码质量审计问题的修复进度。
> 每完成一项：勾选该条 checklist，并将总览表状态改为 ✅，在文末「进度更新记录」补一行。

## 1. 文档信息

| 项 | 内容 |
| --- | --- |
| 审计对象 | MCP 连接器模块（`electron/mcp/*`、前端 `McpSettings.vue` / `ChatWindow.vue` 集成层、`llm.ts` 挂载过滤、`db.ts` 建表迁移、`preload.ts`） |
| 审计日期 | 2026-11-20 |
| 问题总数 | 15（P0 × 4 / P1 × 5 / P2 × 6） |
| 状态图例 | ⬜ 未开始 / 🟡 进行中 / ✅ 已完成 / ⏸ 暂缓 / 🚫 不修复（需注明理由） |

## 2. 修复总览

| 编号 | 优先级 | 问题 | 影响文件 | 状态 |
| --- | --- | --- | --- | --- |
| M-01 | P0 | 保存响应把明文凭据回传渲染进程 | `mcp-handlers.ts`、`mcp-db.ts` | ✅ |
| M-02 | P0 | 工具命名空间歧义 + 挂载过滤前缀串味 | `mcp-tool-adapter.ts`、`llm.ts` | ✅ |
| M-03 | P0 | 连接/断开竞态，旧 `onclose` 清掉新会话 | `mcp-client-manager.ts` | ✅ |
| M-04 | P0 | 保存即测试后禁用服务器仍常驻连接/子进程 | `mcp-client-manager.ts` | ✅ |
| M-05 | P1 | 三处服务器名规范化规则不一致 | `mcp-types.ts`、`mcp-db.ts`、`McpSettings.vue` | ✅ |
| M-06 | P1 | `enabled` 更新语义与 headers/env 不对称 | `mcp-db.ts` | ✅ |
| M-07 | P1 | `deleteMcpServer` 两条 DELETE 无事务 | `mcp-db.ts` | ✅ |
| M-08 | P1 | 写操作启发式漏判 camelCase 工具名 | `mcp-tool-adapter.ts` | ✅ |
| M-09 | P1 | 工具调用结果无长度上限（上下文风险） | `mcp-tool-adapter.ts` | ✅ |
| M-10 | P2 | JSON 导入串行保存 + 逐个 45s 超时 | `McpSettings.vue` | ✅ |
| M-11 | P2 | 会话级挂载落库失败被静默吞掉 | `ChatWindow.vue` | ✅ |
| M-12 | P2 | IPC 边界缺少 headers/env 结构校验 | `mcp-handlers.ts` | ✅ |
| M-13 | P2 | `lastError` 不读库，重启后历史错误丢失 | `mcp-client-manager.ts`、`mcp-db.ts` | ✅ |
| M-14 | P2 | 加密密钥强度需如实定位（文档/注释） | `communication-service.ts` 注释 | ✅ |
| M-15 | P2 | 类型双份定义已发生漂移 | `vite-env.d.ts`、`src/mcp-types.ts`、`mcp-contract-check.ts` | ✅ |
| M-16 | P2 | 不支持 MCP Resources（只读资源对 Agent 不可见） | `mcp-tool-adapter.ts`、`mcp-client-manager.ts` | ✅ |
| M-17 | P0 | 工具名含 `.` 等字符导致供应商 400（tools[n].function.name） | `mcp-tool-adapter.ts` | ✅ |

## 3. 详细修复项

### M-01 [P0] 保存响应把明文凭据回传渲染进程

- [x] 修复
- [x] 静态验证（Electron / Vue 双侧类型检查通过）
- [ ] 运行时确认（DevTools 观察 save-server 返回值不含明文，需人工回归）

**问题**：`saveMcpServer` 返回解密后的完整配置（含 `headers`/`env` 明文），handler 直接返回给渲染进程；与列表接口只回 `hasHeaders/hasEnv` 的设计不一致。

**证据**：`electron/mcp/mcp-db.ts:193-230`（返回 `McpServerConfig`）、`electron/mcp/mcp-handlers.ts:104-109`（`return { success: true, server, testResult }`）。

**修复方案**：
1. 新增「安全摘要」类型（如 `McpServerSafeSummary`：`id/name/transport/enabled/hasHeaders/hasEnv`），`save-server` 与 `toggle-server` 一律返回摘要，不回传明文凭据。
2. 同步更新 `src/vite-env.d.ts` 的 `saveServer` 返回类型。
3. 检查前端对 `res.server` 的使用（`McpSettings.vue:779`）仅用 `name`，改后不受影响。

**验收标准**：
- 渲染进程任意 IPC 返回值中不出现 `Authorization` / token 明文（可用 DevTools 断点或日志断言）。
- 保存、编辑、启停、导入流程功能正常。

**落地实现（2026-11-20）**：
- `mcp-types.ts` 新增 `McpServerSafeSummary` 与纯函数 `toSafeServerSummary`（`hasHeaders` / `hasEnv` 口径与列表接口一致）。
- `mcp:save-server` 返回改为 `toSafeServerSummary(server)`，headers/env 明文不再跨 IPC。
- `vite-env.d.ts` 同步替换 `McpServerConfig` 为 `McpServerSafeSummary`；前端仅使用 `server.name`，无行为影响。

---

### M-02 [P0] 工具命名空间歧义 + 挂载过滤前缀串味

- [x] 方案定稿（**方案 A**：注册时登记归属索引 + 过滤精确匹配，不改注册名，存量数据零迁移）
- [x] 修复
- [x] 验证（`npx tsc -p electron/tsconfig.json --noEmit` 通过；运行时用例待人工回归）

**问题**：
1. `mcp_<server>_<tool>` 未转义分隔符：server `a` + tool `b_c` 与 server `a_b` + tool `c` 生成同名工具，`dynamicToolRegistry` 的 Map 静默覆盖。
2. `llm.ts` 用 `startsWith('mcp_' + server + '_')` 判断归属，server `feishu` 会误匹配 `feishu_docs` 的工具。

**证据**：`electron/mcp/mcp-tool-adapter.ts:99-104`、`electron/llm.ts:685-689`。

**修复方案（二选一，需在实现前定稿）**：
- 方案 A（推荐，改动可控）：manager 维护 `namespacedName → serverId` 映射（注册时写入、注销时删除），`llm.ts` 过滤改按映射精确判断；同时保留前缀匹配作为兜底并校验边界。
- 方案 B：命名改为 `mcp_<serverHash>_<tool>` 或对 server/tool 中的 `_` 做转义，从根上消除歧义（会影响存量 `mcp_tool_overrides` 与用户可见工具名，需要迁移说明）。

**验收标准**：
- 构造 `a`/`a_b` 两个服务器同名冲突用例，注册表不互相覆盖。
- 仅挂载 `a` 时，`a_b` 的工具不注入上下文（日志断言注入数量）。
- 工具级开关、跨会话挂载、重启恢复均正常。

**落地实现（2026-11-20）**：
- 新增 `electron/mcp/mcp-tool-index.ts`：纯内存 `namespacedName → serverName` 索引（`indexToolOwner` / `unindexToolOwner` / `getToolOwnerServer`）。
- `mcp-client-manager.ts`：`ManagedServer` 增加 `registeredNames` 精确注销集合；注册时登记归属，注册名已被其他服务器占用则跳过并 `console.warn`（不覆盖）；注销时同步清理索引。
- `llm.ts`：挂载过滤改为 `belongsToMounted`（索引优先，未命中才退回前缀），诊断日志同步使用同一判定。
- 选择理由：不改注册名 → 存量 `mcp_tool_overrides`、会话挂载列表、用户可见工具名零迁移。

---

### M-03 [P0] 连接/断开竞态，旧 `onclose` 清掉新会话

- [x] 修复
- [x] 静态验证（`npx tsc -p electron/tsconfig.json --noEmit` 通过）
- [ ] 运行时压测（快速启停 / 连续重连，需起 Electron 人工回归）

**问题**：
1. `onclose` 闭包直接操作共享 `managed`，`safeClose` 在 `finally` 把 `manualClose` 复位为 `false`；旧连接延迟触发的 `onclose` 可能注销新会话工具、清空清单、状态打回 disconnected。
2. `disconnectServer` 无法取消在途 `connectServer`：连接中关闭开关，连接成功后仍保持 connected。

**证据**：`electron/mcp/mcp-client-manager.ts:365-374`（onclose）、`:455-474`（safeClose）、`:486-491`（disconnectServer）、`:318-330`（connectServer 防抖）。

**修复方案**：
1. `ManagedServer` 增加 `generation: number`，每次 `doConnect` 自增并捕获局部 `myGen`；所有 `onclose/onerror/applyStatus/register` 回调先校验 `managed.generation === myGen`，不匹配直接返回。
2. `manualClose` 改为按代次比较（如 `closedGeneration`），避免复位时序问题。
3. `disconnectServer` 递增 generation 使在途连接失效，并在连接完成回调中检测到失效时立即 `safeClose`。

**验收标准**：
- 连续快速「测试连接 × 3 / 启用-禁用-启用」压测，最终状态与最后一次操作一致，无工具残留、无状态闪回。
- 断网/杀子进程模拟意外断开，工具按预期注销且不影响其他服务器。

**落地实现（2026-11-20）**：
- `ManagedServer` 新增 `generation`，移除 `manualClose` / `stderrBuffer`（改为尝试内局部变量，避免旧尝试的 stderr 污染新尝试）。
- `connectServer` / `disconnectServer` / `removeServer` / `shutdownAll` 均推进代次；`connecting` 防抖 Promise 仅在代次未变时清空。
- `doConnect(managed, gen)`：会话资源提交前只存于局部变量；teardown、状态写库、握手、拉清单、刷新清单、注册工具每个异步节点后校验代次，失效即关闭本地资源并放弃提交。
- `onclose` / `onerror` / `applyStatus` / `refreshDiscovered` / `registerServerTools` 全部支持代次校验；`applyStatus` 在写库前后各校验一次，避免旧状态广播。
- 新增 `closeSession(client, transport)` 与 `safeClose` 解耦：失效尝试可只回收自己的资源，不触碰共享字段。
- `refreshToolRegistration` 在连接进行中直接跳过，固定代次执行，避免与在途连接交错。

---

### M-04 [P0] 保存即测试后禁用服务器仍常驻连接/子进程

- [x] 修复
- [x] 静态验证（Electron / Vue 双侧类型检查通过）
- [ ] 运行时确认（禁用服务器保存后无残留子进程、卡片状态为未连接，需人工回归）

**问题**：编辑 `enabled=false` 的服务器时，`save-server` → `connectServer` 测试成功后连接不关闭；stdio 型留下常驻子进程，卡片显示「已连接」但开关是关的。`registerServerTools` 的 `if (!enabled) return` 只阻止注册，不阻止连接存活。

**证据**：`electron/mcp/mcp-client-manager.ts:318-330`、`:292-301`。

**修复方案**：区分「测试连接」与「上线连接」两条语义：
- 测试完成后，若 `!managed.config.enabled`，立即 `teardown` 并将状态落为 `disconnected`（保留测试结果返回给前端）。
- 或在 `connectServer` 增加参数 `{ keepAlive: boolean }`，`save-server` 传 `false`（当未启用时）。

**验收标准**：
- 保存一个未启用的 stdio 服务器，任务管理器中无残留子进程。
- 未启用服务器的卡片状态为「已禁用/未连接」，而非「已连接」。
- 已启用服务器保存后仍保持连接与工具注册。

**落地实现（2026-11-20）**：
- 新增 `closeTestConnection(serverId)`：推进代次 → teardown 回收会话与子进程 → 状态落 `disconnected`，但**保留 `lastError`**（测试失败摘要仍可见）。
- `mcp:save-server`：未启用且测试成功的服务器，测试后立即 `closeTestConnection`；测试失败时连接已在错误分支内回收，无需二次关闭。
- `reconnectServer`（测试连接按钮）：同样对未启用服务器在测试成功后关闭，避免绕过保存路径重新引入常驻连接。

---

### M-05 [P1] 三处服务器名规范化规则不一致

- [x] 修复
- [x] 静态验证（Electron / Vue 双侧类型检查通过）
- [ ] 运行时确认（`my-server` / 中文名 / 前后空格三种输入的预览名与落库名一致性）

**问题**：主进程 `[^a-z0-9_]` → `_`；前端 `[^a-z0-9_-]+` → `_`（保留连字符）；挂载落库 `replace(/[^a-z0-9_]/g, '')`（直接删除）。前端预览与实际落库名可能不同，`mcp-db.ts` 注释声称"与 normalizeServerName 对齐"不成立。

**证据**：`electron/mcp/mcp-types.ts:149-158`、`src/components/McpSettings.vue:382-390`、`electron/mcp/mcp-db.ts:388-392`。

**修复方案**：
1. 以 `normalizeServerName` 为唯一权威实现。
2. 前端删除本地副本：导入预览改为直接展示主进程规范化结果（或在 `vite-env.d.ts` 暴露纯函数副本并由构建脚本校验一致性）。
3. `setConversationMountedServers` 的清洗改为调用同一规则（非法字符转 `_` 而非删除），并修正错误的注释。

**验收标准**：
- 输入 `my-server` / `Kiko Workbench` / 纯中文，前端预览名、实际落库名、挂载列表三者一致。
- 挂载列表写入后能正确参与 `llm.ts` 过滤。

**落地实现（2026-11-20）**：前端 `normalizeServerName` 改为与主进程逐条一致（`trim` → `[^a-z0-9_]` 替换 → 去首尾 `_` → 合并 `_`）；`setConversationMountedServers` 直接复用 `normalizeServerName`，删除原先"直接删字符"的自定义清洗；错误注释一并修正。

---

### M-06 [P1] `enabled` 更新语义与 headers/env 不对称

- [x] 修复
- [x] 静态验证（类型检查通过）

**问题**：`saveMcpServer` 更新分支无条件 `enabled = input.enabled ? 1 : 0`，未传 `enabled` 的调用会静默禁用服务器；而 headers/env 走"undefined 保持原值"的三态语义。

**证据**：`electron/mcp/mcp-db.ts:198-213`。

**修复方案**：`enabled` 未提供（`undefined`）时跳过该列（同 headers/env 的动态 SET 写法）；新建时仍默认 0。同步更新 `McpServerSaveInput.enabled` 注释。

**验收标准**：
- 不传 `enabled` 执行更新，库中原值保持不变。
- 前端编辑/启停行为不变（前端始终显式传值）。

**落地实现（2026-11-20）**：`saveMcpServer` 更新分支把 `enabled` 从基础 SET 列表移出，改为 `input.enabled !== undefined` 时才追加；文档注释同步标明 `enabled` 也遵循三态语义。

---

### M-07 [P1] `deleteMcpServer` 两条 DELETE 无事务

- [x] 修复
- [x] 静态验证（类型检查通过）
- [ ] 运行时确认（删除后无残留行；失败回滚需构造异常，难度较高，可选）

**问题**：先删 `mcp_tool_overrides` 再删 `mcp_servers`，中途失败会留孤儿开关行（仅靠下次连接 prune 兜底）。

**证据**：`electron/mcp/mcp-db.ts:238-241`。

**修复方案**：使用 `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK` 包裹两条语句（项目未开启 `PRAGMA foreign_keys`，不能依赖级联）。

**验收标准**：
- 正常删除无残留行（`SELECT COUNT(*) FROM mcp_tool_overrides WHERE server_id=?` 为 0）。
- 构造第二条语句失败场景，第一条被回滚。

**落地实现（2026-11-20）**：`BEGIN TRANSACTION` / `COMMIT` / `ROLLBACK` 包裹两条 DELETE，rollback 自身失败只记录日志、不掩盖原始错误。

---

### M-08 [P1] 写操作启发式漏判 camelCase 工具名

- [x] 修复
- [x] 静态验证（类型检查通过；分词逻辑人工推演覆盖 camelCase / 缩写 / snake_case）

**问题**：`split(/[^a-z]+/)` 不会在大小写边界切分，`sendMessage` → `sendmessage`，无法命中写操作词根，HITL 徽标缺失。

**证据**：`electron/mcp/mcp-tool-adapter.ts:72-76`。

**修复方案**：分词前插入大小写边界：`tool.name.replace(/([a-z0-9])([A-Z])/g, '$1_$2')`，再转小写并按 `[^a-z]+` 切分；`readOnlyHint === true` 的豁免逻辑保持不变。

**验收标准**：
- `sendMessage` / `createDoc` / `update_user` 均判定为写操作。
- `searchNotes` / `getFileList` 判定为只读。
- 现有 `snake_case` 用例结果不变。

**落地实现（2026-11-20）**：分词前插入两条大小写边界正则（`aB` → `a_B`，`ABc` → `A_Bc`），兼容 `sendMessage` / `parseHTMLDoc` 等写法；`readOnlyHint` 优先级不变。

---

### M-09 [P1] 工具调用结果无长度上限

- [x] 修复（阈值 100,000 字符，头 80% + 尾 20% 保留，中间省略并附取回引导）
- [x] 静态验证（类型检查通过）
- [ ] 运行时确认（构造超长结果，验证截断提示与总长度）

**问题**：工具描述做了 T1.3 精简，但 `serializeCallToolResult` 把 `content` 原样拼进上下文，大结果会撑爆上下文窗口。

**证据**：`electron/mcp/mcp-tool-adapter.ts:283-309`。

**修复方案**：为单次 MCP 结果设字符上限（最终取值 100k，见落地实现），超限保留头尾并追加「省略 N 字符 / 原始共 M 字符」提示；`isError` 分支同样兜底截断。

**验收标准**：
- 模拟返回 100k 字符结果的工具，注入上下文长度受控且含截断提示。
- 正常小结果不受影响。

**落地实现（2026-11-20）**：
- 阈值 `MAX_TOOL_RESULT_CHARS = 100_000` 字符（中文约 5~10 万 token，英文约 2.5 万 token）：1~5 万字长文、完整文档/代码等常见长结果不触发，仅拦截整库导出、超长日志等异常返回。
- 截断策略：保留头 80% + 尾 20%，中间省略，并输出「省略 N 字符 / 原始共 M 字符 / 建议用更精确参数或分页重新调用」提示，避免 Agent 误判内容完整。
- 阈值定位为可调常量，注释写明了取值依据；若实际业务有更大的合理返回，直接调大即可。
- 图片/音频块本就走占位文本，二进制资源只输出长度，不会因 base64 触发截断。

---

### M-10 [P2] JSON 导入串行保存 + 逐个 45s 超时

- [x] 修复
- [x] 静态验证（Vue 类型检查通过）
- [ ] 运行时确认（导入 5 个服务器观察总耗时与 `x/y` 进度）

**问题**：`confirmImport` 循环 `await saveServer`，每次保存都立即连接测试；导入多个远程服务器时耗时线性叠加，无进度反馈。

**证据**：`src/components/McpSettings.vue:946-989`。

**修复方案**：分两阶段——先并发（限流 3~5）落库，再逐个/并发测试连接并汇总；导入过程中显示进度（`已处理 x/y`）。

**验收标准**：
- 导入 5 个服务器总耗时显著低于串行，进度可见。
- 部分失败时仍能正确汇总成功/跳过/失败数量。

**落地实现（2026-11-20）**：共享游标 + 3 并发 worker（`IMPORT_CONCURRENCY = 3`）替代串行 `for await`；进度通过 `importProgress` 实时显示在导入按钮（`导入中… x/y`）；失败明细汇总逻辑与原先一致，异常已收敛到单条。

---

### M-11 [P2] 会话级挂载落库失败被静默吞掉

- [x] 修复
- [x] 静态验证（Vue 类型检查通过）
- [ ] 运行时确认（模拟 IPC 失败，看到 Toast 且勾选态回滚）

**问题**：`persistMountedServers` 失败只 `console.error`，用户以为已保存，实际下一轮对话不生效。

**证据**：`src/components/ChatWindow.vue:762-775`。

**修复方案**：捕获失败后给出轻量提示（Toast 或 composer 内联提示），并回滚本地勾选态（或标记"未保存"）。

**验收标准**：
- 模拟 IPC 失败，用户可见错误提示，本地状态与库一致。

**落地实现（2026-11-20）**：新增 `lastPersistedMounted` 快照（加载成功与落库成功时更新）；失败时回滚 `mountedServerNames` 并调用 `showNotification(..., 'error')`，不再只写 console。

---

### M-12 [P2] IPC 边界缺少 headers/env 结构校验

- [x] 修复
- [x] 静态验证（Electron 类型检查通过）

**问题**：`validateAndNormalizeInput` 只校验 name/transport/url/command，`headers`/`env` 原样透传，非对象值会以奇怪方式落库或触发类型异常。

**证据**：`electron/mcp/mcp-handlers.ts:40-74`。

**修复方案**：在 handler 层校验：必须是普通对象，键值均为 string（非 string 标量可 `String()` 转换），拒绝数组/嵌套对象；`args` 必须是 string 数组。

**验收标准**：
- 传入数组/嵌套对象/数字，返回明确错误信息而非落库脏数据。

**落地实现（2026-11-20）**：新增 `normalizeStringMap`（拒绝数组/嵌套对象/null，string 保留、number/boolean 转 string）；`args` 校验为标量数组；入参本身非对象或 `id` 非 string 也直接报错。

---

### M-13 [P2] `lastError` 不读库，重启后历史错误丢失

- [x] 修复
- [x] 静态验证（Electron 类型检查通过）
- [ ] 运行时确认（连接失败后重启，卡片仍显示上次错误）

**问题**：`getServerStatuses` 的 `lastError` 只取内存，DB 中 `last_error` 列仅写不读。

**证据**：`electron/mcp/mcp-client-manager.ts:549-568`。

**修复方案**：`McpServerConfig` 增加运行时字段，或在 `getServerStatuses` 内直接读取行级 `last_error`/`tool_count` 作为内存缺失时的回退。

**验收标准**：
- 连接失败后重启应用，卡片仍显示上次错误摘要。

**落地实现（2026-11-20）**：`mcp-db.ts` 新增 `listMcpServerRuntime`（单条 SQL 批量取 `id/last_error/tool_count`，避免 N+1）；`getServerStatuses` 以内存态为准，内存缺失时回退库中 `lastError/toolCount`，`status` 仍固定为 `disconnected`（重启后进程态不可信）。

---

### M-14 [P2] 加密密钥强度需如实定位

- [x] 修复（仅注释/文档表述）
- [x] 静态验证（无代码行为变化）

**问题**：密钥由 `userData 路径 + 固定盐` 派生，可预测，仅防明文裸奔，不防具备本地文件读取能力的攻击者。

**证据**：`electron/extension-tools/communication-service.ts:22-29`。

**修复方案**：本项不做加密改造，仅修正文档与注释表述（明确安全边界：本地静态存储保护，非端到端安全），避免误导。若后续需要更强保护，单独立项。

**验收标准**：
- `mcp-types.ts` / `mcp-db.ts` / 设计文档中关于 D8 的描述与实际能力一致。

**落地实现（2026-11-20）**：`communication-service.ts` 加密工具段补充定位说明（静态混淆，非强加密；明确不防本机文件读取者，并给出钥匙串/口令派生作为独立改造方向）；`mcp-types.ts` 的 D8 描述同步更新为"明文只存在于主进程内存，跨 IPC 用安全摘要"。

---

### M-15 [P2] 类型双份定义已发生漂移

- [x] 修复
- [x] 静态验证（`vue-tsc` 通过；契约校验对字段增删/可选性变化会立即报错）
- [ ] 运行时确认（无需，纯类型层）

**问题**：`vite-env.d.ts` 与 `mcp-types.ts` 各维护一份，M-05 即为漂移实证。

**证据**：`src/vite-env.d.ts:226-256`、`electron/mcp/mcp-types.ts`。

**修复方案**：主进程构建输出 `.d.ts` 供前端引用，或抽 `shared/mcp-types.ts` 由两端共同 import；`vite-env.d.ts` 仅保留 `window.electron.mcp` 的签名声明。

**验收标准**：
- 修改类型后前端编译能立即发现不兼容（`vue-tsc` 报错）。

**落地实现（2026-11-20）**：渲染侧 MCP 类型从 `vite-env.d.ts` 抽出为 `src/mcp-types.ts`（单一来源）；`vite-env.d.ts` 改为 `import type` 引用，仅保留 `window.electron.mcp` 签名；新增 `src/mcp-contract-check.ts`，用严格类型相等断言把渲染侧与 `electron/mcp/mcp-types.ts` 逐项锁死，任一字段漂移都会让 `vue-tsc` 失败。

### M-16 [P2] 支持 MCP Resources（虚拟工具方案）

**问题**：模块只接入了 `tools/list` 与 `tools/call`，服务器声明的只读资源（文件、日志、DB schema、知识条目）完全不可见；只暴露 resources 的服务器会显示「0 个工具」，价值被浪费。

**修复方案（虚拟工具，最小可行）**：
- 服务器 capabilities 含 `resources` 时，追加两个只读虚拟工具：
  - `mcp_<server>_list_resources`：聚合 `resources/list` 与 `resources/templates/list`
  - `mcp_<server>_read_resource`：按 `uri` 调 `resources/read`
- 虚拟工具进入 `discovered` 清单，与真实工具一样受服务器级/工具级开关控制
- 与真实工具同名时真实工具优先，不注册虚拟工具，避免调用被错误路由
- 文本内容直接返回；blob 只返回类型与长度摘要；最终结果复用 M-09 截断
- 不新增 UI / 数据表 / IPC

**证据位置**：`mcp-tool-adapter.ts`（工具定义与序列化）、`mcp-client-manager.ts`（能力检测、调用路由、工具清单合并）

**验收标准**：
- `- [x]` 声明 resources 的服务器出现两个虚拟工具，`toolCount` 同步增加
- `- [x]` `list_resources` 能同时展示静态资源与 URI 模板（模板接口失败时降级为仅资源）
- `- [x]` `read_resource` 能读文本资源；非法/空 uri 返回明确错误
- `- [ ]` 运行时确认（需用真实 resources 服务器验证）

**落地实现（2026-11-20）**：`mcp-tool-adapter.ts` 新增 `buildResourceVirtualTools` / `serializeResourceListText` / `serializeReadResourceContents` 及虚拟工具名常量；`mcp-client-manager.ts` 新增 `ManagedServer.virtualTools`、能力检测 `buildVirtualResourceTools`、合并视图 `allRawTools`、调用路由 `callListResources` / `callReadResource`；工具修剪、清单刷新、注册过滤均改用合并视图，生命周期清理同步覆盖虚拟工具。

### M-17 [P0] 工具名含 `.` 等字符导致供应商 400

**问题**：`buildNamespacedName` 直接拼接 `mcp_<server>_<tool>`，未校验字符。MCP 协议允许工具名包含 `.`（Commerce Visual Editor 暴露 `project.create`、`canvas.update`、`design.applyLanguage` 等），但 OpenAI 兼容接口要求 `^[a-zA-Z0-9_-]+$`，点号会让整个 Chat Completions 请求报 `400 Invalid 'tools[63].function.name'`，表现为"能发现工具、一对话就报错"。

**修复方案**：
- `serverName` / `toolName` 中不符合 `[a-zA-Z0-9_-]` 的字符统一替换为 `_`
- `toolName` 发生过替换时追加确定性短哈希（`stableHash6`），避免 `a.b` 与 `a_b` 归一化后撞名
- 未发生替换的常见工具名保持简短；空名兜底；超长仍走原有 64 字符截断 + 哈希
- 调用侧无需改动：`adaptTools` 的 execute 闭包本就捕获原始 `tool.name`，注册名与调用名解耦

**证据位置**：`electron/mcp/mcp-tool-adapter.ts` 的 `buildNamespacedName`

**验收标准**：
- `- [x]` `project.create` → `mcp_commerce_visual_editor_project_create_<hash>`，符合 `^[a-zA-Z0-9_-]+$`
- `- [x]` 合法名（如 `echo`）输出保持不变
- `- [x]` 中文/超长/空工具名均输出合法且长度 ≤ 64
- `- [ ]` 运行时确认（Commerce Visual Editor 挂载后正常对话）

**落地实现（2026-11-30）**：新增 `ILLEGAL_TOOL_NAME_CHARS` 白名单净化与替换时哈希后缀；模块头注释同步说明。

---

## 4. 修复批次建议

| 批次 | 内容 | 前置条件 | 出口标准 |
| --- | --- | --- | --- |
| 批次一：安全与正确性 | M-01、M-02、M-03、M-04 | M-02 命名方案定稿 | 类型检查通过 + 冒烟测试全绿 |
| 批次二：一致性与健壮性 | M-05、M-06、M-07、M-08、M-09 | 批次一完成 | 上述各验收标准 |
| 批次三：体验与工程化 | M-10 ~ M-15 | 批次二完成 | 导入/挂载体验验证 + 文档修正 |

**依赖说明**：
- M-02 改动横跨 adapter / manager / llm 三处，建议先补最小验证脚本（构造 `a`/`a_b` 冲突用例）再改实现。
- M-15 若提前做，可降低 M-01/M-05 的改动成本；可作为批次二的前置小任务。
- M-14 与其他项无代码依赖，可随时插入。

## 5. 回归验证清单（每批次结束执行）

- [ ] `npx vue-tsc --noEmit` 无新增类型错误
- [ ] `npx tsc -p electron/tsconfig.json --noEmit` 无新增类型错误
- [ ] 新建 HTTP 服务器 → 保存即测试 → 工具清单正确展示
- [ ] 新建 stdio 服务器（node 直启 + npx 两种）→ 连接成功，退出应用无残留子进程
- [ ] 服务器启用/禁用切换，Agent 工具列表即时变化
- [ ] 工具级开关切换，上下文注入数量与界面一致
- [ ] JSON 导入（标准 `mcpServers` 格式 + 裸对象格式 + 非法条目混合）
- [ ] 会话级挂载：勾选 → 发消息生效 → 切走再切回勾选态恢复
- [ ] 删除服务器后无残留 `mcp_tool_overrides` 行
- [ ] 断网/杀子进程模拟意外断开，状态与工具列表正确回收
- [ ] 声明 `resources` 的服务器（如 filesystem）出现 `list_resources` / `read_resource`，且能列出并读取资源
- [ ] 含点号工具名的服务器（Commerce Visual Editor）挂载后能正常对话，不再报 `tools[n].function.name` 400

## 6. 进度更新记录

| 日期 | 更新人 | 内容 |
| --- | --- | --- |
| 2026-11-20 | KIKO | 创建文档，录入审计发现的 15 项问题与批次计划 |
| 2026-11-20 | KIKO | M-02 定稿方案 A 并完成实现（新增归属索引、注册冲突保护、llm 过滤改造），Electron 侧类型检查通过 |
| 2026-11-20 | KIKO | M-03 完成实现（代次保护、会话资源局部化、状态写回防覆盖），Electron 侧类型检查通过；运行时压测待人工回归 |
| 2026-11-20 | KIKO | M-01、M-04 完成实现（保存响应改安全摘要、禁用服务器测试后回收连接），Electron + Vue 双侧类型检查通过；批次一代码改造全部完成，等待运行时回归 |
| 2026-11-20 | KIKO | 批次二 M-05 ~ M-09 完成实现（命名规范化统一、enabled 三态、删除事务、camelCase 分词、工具结果 100k 字符头尾截断），双侧类型检查通过 |
| 2026-11-20 | KIKO | 批次三 M-10 ~ M-15 完成实现（导入限流并发+进度、挂载失败回滚提示、IPC 结构校验、运行态读库回退、加密注释定位、渲染类型单一来源+契约校验），双侧类型检查通过；全部代码改造完成，运行时回归待执行 |
| 2026-11-20 | KIKO | 新增 M-16：按虚拟工具方案支持 MCP Resources（list_resources / read_resource），Electron 类型检查通过；真实 resources 服务器运行时验证待执行 |
| 2026-11-30 | KIKO | 新增并修复 M-17：工具名净化（点号等非法字符 → `_` + 确定性哈希），解决 Commerce Visual Editor 导致的 `tools[n].function.name` 400；Electron 类型检查通过，运行时复测待执行 |
