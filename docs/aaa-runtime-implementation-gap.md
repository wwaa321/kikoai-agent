# AAA Runtime 设计方案与代码实现差异清单

> 对比基准：
> - 落地方案：[docs/aaa-runtime-design.md](file:///d:/project/kikoai_plus/docs/aaa-runtime-design.md)
> - 上游规划：[AI-Anything-App Runtime（AAA Runtime）设计方案.md](file:///d:/project/kikoai_plus/AI-Anything-App%20Runtime（AAA%20Runtime）设计方案.md)
> - 审查日期：2026-06-29

---

## 一、未实现功能

### 1.1 多视图切换（ViewTabs）— 高优先级 ✅ 已修复

**设计方案要求**（9.2 节）：RuntimeView 应包含 `ViewTabs` 组件，根据 `app.layout.views` 渲染视图切换标签页，支持列表/详情/画廊/看板/统计等多视图切换。

**修复内容**：
- RuntimeView 新增 `currentViewId` 状态，默认取 `app.layout.views[0]`
- 顶部栏下方新增视图切换标签（`.view-tabs`），多视图时自动显示
- 根据 `currentViewType` 动态渲染：`list`→Table+Pagination，`gallery`→Gallery，`kanban`→Kanban，`statistics`→Statistics
- 看板分组字段优先取视图配置 `kanbanColumnField`，否则自动取首个 enum 字段
- 统计配置优先取视图配置 `statistics`，否则自动对 number 字段求 sum
- 后端 `generateDefaultLayout()` 根据 schema 智能推导视图：有 image→画廊，有 enum→看板，有 number→统计

**涉及文件**：`src/aaa-runtime/RuntimeView.vue`、`electron/aaa-runtime/index.ts`

---

### 1.2 安全资源限制 — 高优先级 ✅ 已修复

**设计方案要求**（12.4 节）：

| 限制 | 设计值 | 实现状态 |
|---|---|---|
| 单应用字段数上限 | 50 | ✅ SchemaEngine.validate() 校验 |
| 单表数据量软上限 | 10 万行 | ✅ SQLiteAdapter.create() 警告 |
| 应用总数上限 | 100 | ✅ AppRegistry.register() 校验 |

**修复内容**：
- `schema-engine.ts`：新增 `MAX_FIELDS_PER_APP`/`MAX_APP_COUNT`/`DATA_ROW_SOFT_LIMIT` 三个导出常量；`validate()` 中校验字段数超限返回 false
- `app-registry.ts`：`register()` 中检查 `this.apps.size >= MAX_APP_COUNT`，超限抛出错误
- `sqlite-adapter.ts`：`create()` 中执行轻量 `COUNT(*)` 查询，超软上限仅 `console.warn` 不阻断

**涉及文件**：`electron/aaa-runtime/schema-engine.ts`、`electron/aaa-runtime/app-registry.ts`、`electron/aaa-runtime/storage/sqlite-adapter.ts`

---

### 1.3 aaa_app_update Agent 工具 — 中优先级 ✅ 已修复

**设计方案要求**（4.6.2 节）："Agent 可通过 `aaa_app_update` 工具新增 View"。

**修复内容**：
- 后端 `registerAppLevelAgentTools` 新增 `aaa_app_update` Agent 工具，参数含 app_id（必填）+ name/icon/version/schema/layout/capability（可选），带 x-hitl 确认（5 分钟超时）
- 工具 execute 内部兼容 LLM 将对象序列化为字符串的情况，构造 `Partial<AAAAppInput>` 后调用 `registry.update()`
- 新增 `notifyAppUpdated()` 函数推送 `aaa:app-updated` 事件到所有渲染进程
- IPC handler `aaa:update-app` 同步增加 `notifyAppUpdated()` 调用，前端手动调用 updateApp 也能收到事件
- preload.ts 新增 `onAppUpdated` 监听 + `removeListeners` 同步清理
- vite-env.d.ts 补充 `onAppUpdated` 类型声明
- RuntimeShell.vue 监听 `onAppUpdated` 事件，触发 `loadApps()` 刷新应用列表
- 前端 tools/aaa-runtime/index.ts 补充 `aaa_app_update` 到 agentFunctions 和 agentHandlers

**涉及文件**：`electron/aaa-runtime/index.ts`、`electron/preload.ts`、`src/vite-env.d.ts`、`src/aaa-runtime/RuntimeShell.vue`、`src/tools/aaa-runtime/index.ts`

---

### 1.4 AI 能力未完整实现 — 中优先级

**设计方案 Phase 3 列出 7 项能力**，实际只实现 2 项：

| 能力 | 设计要求 | 状态 |
|---|---|---|
| ai_summary | Phase 3 | ✅ 已实现 |
| ai_qa | Phase 3 | ✅ 已实现 |
| ai_batch_tag | Phase 3 | ❌ 未实现 |
| ai_auto_fill | Phase 3 | ❌ 未实现 |
| ai_recommend | Phase 3 | ❌ 未实现 |
| import_csv | Phase 3 | ❌ 未实现 |
| export_csv | Phase 3 | ❌ 未实现 |

**说明**：用户在 Phase 3 开发时明确指示"仅需要实现 1,4,6 部分"（ai_summary、ai_qa、应用导出/导入），其余被跳过。此处记录为待办而非偏差。

**涉及文件**：`electron/aaa-runtime/ai-service.ts`、`electron/aaa-runtime/index.ts`（IPC handlers）

---

### 1.5 custom capability 与 capability-center 协同 — 中优先级

**设计方案要求**（4.7.2 节、第十一节）：AAA 应用的 `custom` 能力类型可绑定 capability-center 中已注册的外部 HTTP 能力，在 Toolbar 中显示按钮并调用。

**实际实现**：`CustomCapabilityBinding` 接口已定义（types.ts），但无任何代码读取 `customCapabilities` 并在 Toolbar 或其他视图中调用 capability-center。

**影响**：`custom` 能力类型形同虚设，无法实现"客户管理应用绑定发邮件 capability"等场景。

**涉及文件**：`src/aaa-runtime/types.ts`（类型定义）、`src/widgets/views/Toolbar.vue`（应实现调用点）

---

### 1.6 Calendar Widget — 低优先级

**上游方案**（七、Widget 系统）清单中列出 `Calendar` Widget。

**实际实现**：设计方案 4.2.3 节和代码中均无 Calendar Widget。设计方案与代码在此点保持了一致，但与上游方案存在差距。

**涉及文件**：需新增 `src/widgets/views/Calendar.vue`

---

## 二、实现偏差（实现方式不及设计方案）

### 2.1 Toolbar Widget 未被使用 — 中优先级 ✅ 已修复

**设计方案要求**（4.2.3 节）：Toolbar 作为视图级 Widget，在详情视图中渲染（Form + Toolbar 组合）。

**修复内容**：
- Toolbar.vue 新增 `flat` prop 和导出 `ToolbarAction` 接口；flat 模式下移除容器 border/background/padding，可融入外层栏
- types.ts（前后端同步）新增 `ToolbarActionConfig` / `ToolbarConfig` 类型；ViewDef 增加可选 `toolbar` 字段
- RuntimeView 顶部操作区改用 `<Toolbar flat :actions="toolbarActions" @action="onToolbarAction" />`，按钮由 Layout 配置驱动
- `toolbarActions` 计算属性：优先取当前视图 `toolbar` 配置，无配置时使用默认（列表视图="AI问答"+"新建"，其他视图="AI问答"）
- `onToolbarAction(id)` 方法按 id 路由到 `openCreateForm` / `openAIQa`
- `generateDefaultLayout` 给 list 视图加默认 toolbar 配置，新应用开箱即有可配置示例
- 清理 `.ai-btn` / `.create-btn` 等死 CSS

**涉及文件**：`src/widgets/views/Toolbar.vue`、`src/aaa-runtime/types.ts`、`electron/aaa-runtime/types.ts`、`src/aaa-runtime/RuntimeView.vue`、`electron/aaa-runtime/index.ts`

---

### 2.2 Widget 未使用异步加载 — 中优先级

**设计方案要求**（15.1 节风险缓解）："字段 Widget 用 `defineAsyncComponent` 按需加载"。

**实际实现**：`src/widgets/index.ts` 中所有 23 个 Widget 均为静态 import，未使用 `defineAsyncComponent`。

**影响**：首屏体积膨胀，13 个字段 Widget + 10 个视图 Widget 全量打包。当前 Widget 数量尚可接受，但随扩充会日益明显。

**涉及文件**：`src/widgets/index.ts`（第 19-43 行）

---

### 2.3 事件监听缺少取消机制 — 低优先级

**设计方案要求**（6.1 节）：`onAppRegistered` / `onAppUnregistered` 应返回 unsubscribe 函数 `() => ipcRenderer.off(...)`。

**实际实现**：preload.ts 中这两个方法返回 `void`，无法单独取消某个回调。清理只能通过 `removeListeners()` 一次性移除所有 AAA 事件监听。

**影响**：无法精细控制监听器生命周期，可能存在内存泄漏风险（多次注册同一回调无法单独清除）。

**涉及文件**：`electron/preload.ts`（第 674-682 行）、`src/vite-env.d.ts`（第 408-409 行类型声明）

---

### 2.4 onEnable/onDisable 实现空洞 — 低优先级

**设计方案要求**（8.1 节）：
- `onEnable`：初始化管理界面状态（加载应用列表）
- `onDisable`：仅停止 AAA Runtime 服务，保留已创建应用的数据

**实际实现**：两者仅打印 `console.log`，无实际逻辑。应用列表加载被移到 RuntimeShell.vue 的 `onMounted`（功能等价），但 `onDisable` 确实没有停止服务的逻辑——IPC handler 在主进程中注册后不会因前端 `onDisable` 而注销。

**影响**：禁用 AAA Runtime 工具后，后端 IPC handler 和 Agent 工具仍然活跃，Agent 仍可操作 AAA 应用。

**涉及文件**：`src/tools/aaa-runtime/index.ts`（第 90-96 行）

---

### 2.5 RuntimeView 顶部栏未通过 Layout 配置驱动 — 低优先级

**设计方案理念**（4.2.1 节）："界面由预置 Widget 动态组合"。

**实际实现**：RuntimeView 的顶部栏（返回按钮、应用名称、新建按钮、AI 问答按钮）全部硬编码，不读取 Layout 配置。Toolbar Widget 已实现但未被用于此场景。

**影响**：用户无法通过修改 Layout 配置来调整操作区布局，违背"配置驱动 UI"的设计原则。

**涉及文件**：`src/aaa-runtime/RuntimeView.vue`

---

## 三、上游方案与落地方案/代码的共同差距

以下差距同时存在于落地方案和代码中，属于上游方案中有但落地方案主动未纳入的内容：

| 上游方案要求 | 落地方案态度 | 代码状态 |
|---|---|---|
| Markdown 字段类型 | 未纳入 FieldType | 不支持 |
| Code 字段类型 | 未纳入 FieldType | 不支持 |
| Time 字段类型（纯时间） | 未纳入 FieldType | 不支持 |
| Checkbox 字段类型 | boolean → Switch 替代 | 无独立 Checkbox |
| Radio 字段类型 | enum → Select 替代 | 无独立 Radio |
| Calendar 视图 Widget | 未纳入 v1 范围 | 未实现 |
| JSON 存储适配器 | v1 仅 SQLite，接口预留 | 未实现 |
| DuckDB 存储适配器 | v1 仅 SQLite，接口预留 | 未实现 |

---

## 四、已修复的已知问题

| 问题 | 修复方式 | 涉及文件 |
|---|---|---|
| Vue reactive Proxy 导致 IPC 结构化克隆失败 | 提交前 `sanitizeForIPC()` 剥离 Proxy | `src/aaa-runtime/RuntimeView.vue` |
| 侧边栏图标 Boxes/FolderOpened 未注册到 icon-resolver | 注册 Blocks + FolderOpen，修正图标名 | `src/toolbox/icon-resolver.ts`、`src/tools/aaa-runtime/index.ts`、`src/tools/note-vault/index.ts` |

---

## 五、优先级建议

| 优先级 | 项目 | 理由 |
|---|---|---|
| **P0** | ~~安全资源限制（字段数/数据量/应用数上限）~~ | ✅ 已修复 |
| **P1** | ~~多视图切换（ViewTabs）~~ | ✅ 已修复 |
| **P1** | ~~aaa_app_update Agent 工具~~ | ✅ 已修复 |
| **P2** | ~~Toolbar Widget 集成~~ | ✅ 已修复 |
| **P2** | Widget 异步加载 | 当前 23 个 Widget 尚可，扩充后必做 |
| **P2** | custom capability 与 capability-center 协同 | 类型已就绪，缺胶水层 |
| **P3** | 事件监听取消机制 | 低风险，当前使用场景单一 |
| **P3** | onEnable/onDisable 实际行为 | 禁用工具场景极少 |
| **P3** | Calendar Widget | 上游方案差距，非核心 |
| **待定** | AI 能力补全（batch_tag/auto_fill/recommend/csv） | 用户明确跳过，后续按需开发 |
