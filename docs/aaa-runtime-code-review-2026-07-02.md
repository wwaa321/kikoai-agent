# AAA Runtime 代码审查报告

> 审查日期：2026-07-02
> 审查范围：electron/aaa-runtime、src/aaa-runtime、src/widgets、docs/aaa-runtime-design.md
> 审查基准：设计方案文档 + 已实现代码交叉对比

---

## 问题汇总

| 级别 | 数量 | 说明 |
|---|---|---|
| Critical | 5 | 影响数据正确性或核心功能 |
| High | 8 | 影响功能完整性或安全 |
| Medium | 9 | 影响体验或可维护性 |
| Low | 10 | 优化项 |

---

## 一、Critical（严重，影响数据正确性或核心功能）

### C1. Schema 字段类型变更时不做 ALTER，导致 schema 与表结构静默不一致
- **文件**：[app-registry.ts](file:///d:/project/kikoai_plus/electron/aaa-runtime/app-registry.ts#L271-L285)
- **问题**：`update()` 方法的 ALTER TABLE 逻辑只处理"新增字段"（`newFields`），完全不检测"字段类型变更"。若 Agent 把某字段从 `string` 改成 `number`，`aaa_apps.schema` 会更新成 number，但 `aaa_data_<id>` 表的列类型仍是 TEXT。后续 `toStorage`/`coerceRow` 按新类型转换，旧数据格式不匹配，且 `validateData` 也会对历史数据报错。这是静默数据损坏。
- **建议**：在 `update()` 中对比 existing 与 new schema 的字段类型，检测到类型变更时要么拒绝（抛错让 Agent 重试），要么走"新增列+数据迁移+旧列保留"流程。文档声称"v1 不支持 schema 变更"（design.md:1285），但代码却部分支持 ADD COLUMN，这种半吊子支持比完全不支持更危险。

### C2. SQLiteAdapter.update 不做数据校验，可写入非法数据
- **文件**：[sqlite-adapter.ts](file:///d:/project/kikoai_plus/electron/aaa-runtime/storage/sqlite-adapter.ts#L146-L201)
- **问题**：`create()` 调用了 `schemaEngine.validateData()`（第 99 行），但 `update()` 完全跳过校验，直接 `toStorage` 后写入。Agent 或前端通过 `aaa:crud-update` 可写入违反 required/枚举/pattern 的数据。`<appId>_update` Agent 工具的 execute 也没有任何字段校验。
- **建议**：`update()` 在 `toStorage` 前对 `updateData` 调用 `validateData`（针对部分字段需放宽 required 检查，因为部分更新不应触发未传字段的必填校验）。

### C3. multi-enum 字段值未做选项校验
- **文件**：[schema-engine.ts](file:///d:/project/kikoai_plus/electron/aaa-runtime/schema-engine.ts#L192)
- **问题**：`validateData` 第 192 行 `if (field.type === 'enum' && field.options)` 只校验 `enum`，漏掉了 `multi-enum`。Agent 或前端可写入 options 之外的 multi-enum 值，前端 MultiSelect 渲染时这些非法值会"消失"但仍在数据库里。
- **建议**：改为 `if ((field.type === 'enum' || field.type === 'multi-enum') && field.options)`，并对 multi-enum 校验数组中每个元素。

### C4. exportApp 导出数据被静默截断到 10000 条
- **文件**：[app-io.ts](file:///d:/project/kikoai_plus/electron/aaa-runtime/app-io.ts#L88)
- **问题**：`storage.query(app.id, app.schema, { page: 1, pageSize: 10000 })` 硬编码 10000。设计文档 12.4 节软上限是 10 万行，但导出连 1 万都覆盖不了。超 1 万行的应用导出后 `data.json` 缺数据，且 `totalCount` 写的是真实总数、`rows` 是截断后的，导入时静默丢失。无任何告警。
- **建议**：循环分页拉取全部数据（每页 1000，循环到无数据），或显式告知用户超限。

### C5. `detail` 视图类型已声明但 RuntimeView 完全不渲染
- **文件**：[RuntimeView.vue](file:///d:/project/kikoai_plus/src/aaa-runtime/RuntimeView.vue#L493-L568)、[types.ts](file:///d:/project/kikoai_plus/src/aaa-runtime/types.ts#L55)
- **问题**：`ViewType` 包含 `'list' | 'detail' | 'gallery' | 'kanban' | 'statistics'`，但 RuntimeView 模板只有 `isListView`/`gallery`/`kanban`/`statistics` 四个分支，无 `detail` 分支。若 Agent 创建 `type:'detail'` 的视图，用户切到该视图会看到一片空白，无任何提示。
- **建议**：要么从 `ViewType` 移除 `detail`（明确"详情走表单弹窗而非独立视图"），要么补一个 detail 视图分支（用 Form Widget readonly 模式渲染选中记录）。

---

## 二、High（高，影响功能完整性或安全）

### H1. RelationSelect 不支持 multiple 模式
- **文件**：[RelationSelect.vue](file:///d:/project/kikoai_plus/src/widgets/fields/RelationSelect.vue#L81-L103)
- **问题**：`FieldDef.multiple` 是 relation 字段的核心属性（types.ts:53），但 RelationSelect 只渲染单选 `<select>`，完全忽略 `field.multiple`。当 `multiple: true` 时，`toStorage` 会 `JSON.stringify` 数组（schema-engine.ts:307），但前端无法输入数组值，存进去的永远是单值字符串。多对多关联场景完全不可用。
- **建议**：根据 `field.multiple` 切换为 MultiSelect 风格的多选 UI，emit `string[]`。同时记录只加载前 100 条（第 56 行），大应用关联选择会丢选项，应加分页搜索。

### H2. Chart Widget 饼图所有扇区从同一起点绘制，互相覆盖
- **文件**：[Chart.vue](file:///d:/project/kikoai_plus/src/widgets/views/Chart.vue#L160-L176)
- **问题**：饼图每个 `<circle>` 都用 `transform="rotate(-90)"`（围绕原点），`stroke-dasharray` 只控制弧长，没有为每个扇区累加旋转偏移。结果所有扇区从 12 点钟方向开始重叠绘制，饼图实际渲染错误。
- **建议**：为第 i 个扇区计算累计偏移角度 `rotate(-90 + sumOfPreviousAngles)`，或改用 SVG `<path>` 的 arc 命令绘制。

### H3. Timeline / Chart Widget 已注册但 RuntimeView 永不渲染
- **文件**：[widgets/index.ts](file:///d:/project/kikoai_plus/src/widgets/index.ts#L140-L141)、[RuntimeView.vue](file:///d:/project/kikoai_plus/src/aaa-runtime/RuntimeView.vue#L493-L568)、[types.ts](file:///d:/project/kikoai_plus/src/aaa-runtime/types.ts#L57-L67)
- **问题**：`ViewWidgetType` 含 `'Timeline'` 和 `'Chart'`，`widget-registry.ts` 也注册了组件，但 RuntimeView 的视图分支只按 `currentViewType`（list/gallery/kanban/statistics）路由，根本不消费 `view.widgets` 配置去渲染 Timeline/Chart。即使 Agent 在某个 view 的 widgets 里声明 `{type:'Chart'}`，也不会被渲染。设计文档 4.2.3 节把 Timeline/Chart 列为预置 Widget，但实际无渲染入口。
- **建议**：要么在 statistics 视图分支内根据 `view.widgets` 进一步选择渲染 Statistics 还是 Chart；要么扩展 `ViewType` 增加 `'timeline'`/`'chart'` 并补渲染分支。当前状态是"注册了但死代码"。

### H4. 非列表视图的全量数据加载有 10000 条硬上限，统计/看板/画廊数据不准且无提示
- **文件**：[RuntimeView.vue](file:///d:/project/kikoai_plus/src/aaa-runtime/RuntimeView.vue#L266-L284)、[Statistics.vue](file:///d:/project/kikoai_plus/src/widgets/views/Statistics.vue#L32-L51)
- **问题**：`loadAllRows` 用 `pageSize: 10000` 拉取，超 1 万行的应用看板分组、画廊、统计聚合全部基于截断数据。`Statistics.aggregate` 在客户端对 `viewRows` 求和/平均，结果偏小且无任何"数据已截断"提示。设计文档 12.4 节软上限是 10 万，但前端连 1 万都到不了。
- **建议**：统计聚合应下沉到 SQL 层（`SELECT COUNT/SUM/AVG FROM ...`），不再依赖全量拉取；看板/画廊可保留分页加载+无限滚动。至少在数据被截断时显示"仅显示前 10000 条"提示。

### H5. aaa:crud-delete IPC handler 缺 appId 存在性校验
- **文件**：[index.ts](file:///d:/project/kikoai_plus/electron/aaa-runtime/index.ts#L833-L836)
- **问题**：`aaa:crud-delete` handler 直接 `storage.delete(payload.appId, payload.id)`，没有先 `registry.get(appId)` 校验应用是否存在（对比 `aaa:crud-create/update/get/query` 都有校验）。虽然 `storage.delete` 内部 `validateAppId` 会校验格式，但若应用已注销、表已 DROP，DELETE 语句会因"no such table"报错——错误信息不友好。
- **建议**：补 `const app = registry.get(payload.appId); if (!app) throw new Error(...)` 与其他 handler 一致。

### H6. IPC handler 错误处理契约不一致
- **文件**：[index.ts](file:///d:/project/kikoai_plus/electron/aaa-runtime/index.ts#L792-L850)（无 try-catch）vs L909-L1027（有 try-catch 返回 `{success, error}`）
- **问题**：`aaa:list-apps`/`aaa:get-app`/`aaa:create-app`/`aaa:update-app`/`aaa:delete-app`/`aaa:crud-*` 全部无 try-catch，错误以 rejected promise 抛给渲染进程，前端必须 `try/catch`。而 `aaa:execute-custom-capability`/`aaa:execute-ai-action`/`aaa:export-app`/`aaa:import-app` 用 try-catch 返回 `{success: false, error}`。RuntimeView 里调用方混用两种风格。前端若误用 `result.success` 去判断 crud-create 结果会崩。
- **建议**：统一契约。建议全部用 throw（让前端统一 try-catch），或全部返回 `{success, error}`。当前混用是 bug 温床。

### H7. 应用更新事件触发后 RuntimeView 不刷新数据，schema 变更后界面错乱
- **文件**：[RuntimeShell.vue](file:///d:/project/kikoai_plus/src/aaa-runtime/RuntimeShell.vue#L124-L126)、[RuntimeView.vue](file:///d:/project/kikoai_plus/src/aaa-runtime/RuntimeView.vue#L433-L451)
- **问题**：`onAppUpdated` 调用 `loadApps()` 重新拉取应用列表，`currentApp` computed 重新求值得到新 app 对象引用，RuntimeView 的 `props.app` 变更。但 RuntimeView 只在 `onMounted` 调过一次 `loadData()`，没有 `watch(() => props.app)` 监听 app 变更。结果：Agent 通过 `aaa_app_update` 改了 schema（新增字段）后，当前界面仍显示旧 schema 的列、旧数据。另外 `currentViewId` 是 ref 初始化自 `props.app.layout.views[0]?.id`，若 Agent 删掉了当前视图，`currentViewId` 指向不存在的视图，界面空白。
- **建议**：RuntimeView 增加 `watch(() => props.app, () => { loadData(); if (!isListView) loadAllRows(); 重置 currentViewId 到合法视图 })`。

### H8. 视图切换后搜索关键字状态污染非列表视图数据
- **文件**：[RuntimeView.vue](file:///d:/project/kikoai_plus/src/aaa-runtime/RuntimeView.vue#L447-L451)
- **问题**：`watch(currentViewId)` 仅在 `allRows.value.length === 0` 时触发 `loadAllRows`。场景：用户在列表视图搜索"三体"（`searchKeyword='三体'`），切到看板视图，allRows 为空触发 `loadAllRows`——但 `loadAllRows` 会带上 `searchKeyword`，所以看板会带搜索过滤。再切回列表清空搜索，再切看板，allRows 非空（仍是"三体"过滤后的数据），不重新加载，看板显示残缺数据。用户在非列表视图根本看不到搜索栏，无法清除过滤。
- **建议**：`watch(currentViewId)` 切到非列表视图时无条件 `loadAllRows`（或至少在 `searchKeyword` 非空时强制刷新）；非列表视图也应提供清空搜索的入口。

---

## 三、Medium（中，影响体验或可维护性）

### M1. SchemaEngine.validateFieldType 漏掉 relation/json 的类型检查
- **文件**：[schema-engine.ts](file:///d:/project/kikoai_plus/electron/aaa-runtime/schema-engine.ts#L204-L227)
- **问题**：`validateFieldType` 的 switch 没有 `relation` 和 `json` 分支，直接 fall through 返回 null（通过）。`relation` 单选时应为 string、多选时应为 array；`json` 应为 object。当前任何值都能通过校验。
- **建议**：补 `case 'relation'` 和 `case 'json'` 分支。

### M2. toStorage 对 relation 单选+数组值、file 对象值处理不严谨
- **文件**：[schema-engine.ts](file:///d:/project/kikoai_plus/electron/aaa-runtime/schema-engine.ts#L286-L316)
- **问题**：
  - `relation` 单选（`multiple:false`）但传入数组时，直接存数组，SQLite 会序列化为字符串。
  - `file` 类型 fall through 到 default，若 Agent 传入对象（非字符串），会原样存入。
- **建议**：`file` 显式分支：`result[field.id] = typeof value === 'object' ? JSON.stringify(value) : value;`；`relation` 单选分支校验非数组。

### M3. Statistics 的 count 聚合语义错误
- **文件**：[Statistics.vue](file:///d:/project/kikoai_plus/src/widgets/views/Statistics.vue#L38-L40)
- **问题**：`case 'count': return rows.length;` 返回总行数，忽略 `config.fieldId`。SQL 语义里 `COUNT(field)` 应统计该字段非空值数量。当前 `count(any_field)` 永远等于 `count(*)`。
- **建议**：改为 `return rows.filter(r => r[config.fieldId] !== null && r[config.fieldId] !== undefined).length;`

### M4. unregister 不清理 DynamicAgentToolRegistry 中的工具定义
- **文件**：[app-registry.ts](file:///d:/project/kikoai_plus/electron/aaa-runtime/app-registry.ts#L351-L370)
- **问题**：注释承认 `DynamicAgentToolRegistry` 不支持 unregister，只调了 `removeAutoEnabledFunction`。工具定义残留，若 Agent 调用 `<appId>_create` 会因表已 DROP 报错。工具列表里会越来越多死工具。
- **建议**：给 `DynamicAgentToolRegistry` 加 `unregisterExtensionTool(name)` 方法。

### M5. AppRegistry 并发注册竞态
- **文件**：[app-registry.ts](file:///d:/project/kikoai_plus/electron/aaa-runtime/app-registry.ts#L192-L248)
- **问题**：`register` 先 `this.apps.has(app.id)` 检查再异步 `dbRun` INSERT。两个并发 `register` 同一 appId 都能通过检查，第二个 INSERT 会因 PRIMARY KEY 冲突抛错。
- **建议**：用内存互斥锁（Promise 队列）包裹 register/unregister，或捕获 SQLITE_CONSTRAINT 错误转友好提示。

### M6. ai-service.js 残留编译产物 + 5 个 @deprecated CapabilityType
- **文件**：`dist-electron/aaa-runtime/ai-service.js`（残留）、[types.ts](file:///d:/project/kikoai_plus/electron/aaa-runtime/types.ts#L168-L172)
- **问题**：源 `electron/aaa-runtime/ai-service.ts` 已删除，但 `dist-electron` 仍有编译产物。`types.ts` 里 `ai_summary/ai_qa/ai_batch_tag/ai_auto_fill/ai_recommend` 仍作为 `@deprecated` 保留，但实际已无执行代码。Agent 可能在 capabilities 里填入这些废弃值。
- **建议**：删除 dist-electron 残留；考虑从 CapabilityType 彻底移除已废弃类型。

### M7. 前端 agentHandlers 与后端 DynamicAgentToolRegistry 双重定义同一组工具
- **文件**：[src/tools/aaa-runtime/index.ts](file:///d:/project/kikoai_plus/src/tools/aaa-runtime/index.ts#L178-L297) vs [electron/aaa-runtime/index.ts](file:///d:/project/kikoai_plus/electron/aaa-runtime/index.ts#L73-L776)
- **问题**：前端 `agentHandlers` 实现了 9 个工具的 IPC 薄包装，后端 `registerAppLevelAgentTools` 也注册了同名 9 个工具到 `DynamicAgentToolRegistry`。实际 LLM 调用走后端路径，前端 agentHandlers 实际是死代码。
- **建议**：移除前端 `agentHandlers`（保留 `agentFunctions` 供 ToolboxManager 展示即可）。

### M8. AppGallery 应用图标处理与后端默认值不一致
- **文件**：[AppGallery.vue](file:///d:/project/kikoai_plus/src/aaa-runtime/AppGallery.vue#L57-L67)、[app-registry.ts](file:///d:/project/kikoai_plus/electron/aaa-runtime/app-registry.ts#L220)
- **问题**：设计文档 db schema 默认图标是 `'AppWindow'`（lucide 名），但代码用 `'📦'` emoji。前端 `getAppIcon` 把非 emoji 字符串一律降级为 `'📦'`。lucide 图标体系完全没用上。
- **建议**：统一图标策略。要么全用 emoji，要么接入 `icon-resolver` 渲染 lucide 组件。

### M9. fullText 搜索在 tag 字段上匹配 JSON 语法字符
- **文件**：[sqlite-adapter.ts](file:///d:/project/kikoai_plus/electron/aaa-runtime/storage/sqlite-adapter.ts#L347-L349)
- **问题**：`fullText` 把 `tag` 类型字段纳入 LIKE 搜索，但 tag 存储为 JSON 数组字符串 `["a","b"]`，LIKE `%keyword%` 会匹配到方括号、引号、逗号。搜"a"会匹配所有非空 tag 字段。
- **建议**：tag 字段不纳入 fullText，或改用 `json_each` 提取元素后 LIKE。

---

## 四、Low（低，优化项）

### L1. 事件监听无单独取消机制
- **文件**：[preload.ts](file:///d:/project/kikoai_plus/electron/preload.ts#L691-L704)
- **问题**：`onAppRegistered`/`onAppUnregistered`/`onAppUpdated` 返回 void，无法单独取消回调。
- **建议**：返回 `() => ipcRenderer.off(channel, handler)`。

### L2. onEnable/onDisable 是空壳
- **文件**：[src/tools/aaa-runtime/index.ts](file:///d:/project/kikoai_plus/src/tools/aaa-runtime/index.ts#L299-L305)
- **问题**：只 `console.log`，禁用工具后后端 IPC handler 和 Agent 工具仍活跃。
- **建议**：`onDisable` 通知主进程注销 IPC handler 与 Agent 工具。

### L3. Widget 全量静态 import，未按需加载
- **文件**：[src/widgets/index.ts](file:///d:/project/kikoai_plus/src/widgets/index.ts#L19-L43)
- **问题**：23 个 Widget 全部静态 import，首屏体积膨胀。
- **建议**：字段 Widget 改异步加载（`defineAsyncComponent`）。

### L4. importApp 不保留原记录 ID 与时间戳
- **文件**：[app-io.ts](file:///d:/project/kikoai_plus/electron/aaa-runtime/app-io.ts#L177-L180)
- **问题**：导入时丢弃系统字段，每条记录生成新 UUID。导出再导入同一应用，记录 ID 全变，关联该应用的 relation 字段全部失效。
- **建议**：保留原 id（若不冲突），或提供"保留原 ID"选项。

### L5. mergeLayouts 对字段删除场景不清理失效视图配置
- **文件**：[app-registry.ts](file:///d:/project/kikoai_plus/electron/aaa-runtime/app-registry.ts#L105-L117)
- **问题**：`mergeLayouts` 只追加新视图、不删除旧视图。若 Agent 删除了某个 enum 字段，原引用该字段做 `kanbanColumnField` 的看板视图仍保留，切到该视图显示"分组字段不存在"。
- **建议**：合并时校验视图引用的字段是否存在，失效则移除该视图或重置配置。

### L6. VirtualScroll 阈值依赖用户手动改 pageSize
- **文件**：[RuntimeView.vue](file:///d:/project/kikoai_plus/src/aaa-runtime/RuntimeView.vue#L234)
- **问题**：`virtualScrollEnabled = pageSize.value > 50`，默认 pageSize=20，用户不主动改 pageSize 就永远不启用虚拟滚动。即使总数 5000 条，仍全量渲染 DOM。
- **建议**：改为基于 `rows.length` 判断，如 `rows.value.length > 100`。

### L7. importApp 数据导入逐条 create，性能差且无事务
- **文件**：[app-io.ts](file:///d:/project/kikoai_plus/electron/aaa-runtime/app-io.ts#L177-L182)
- **问题**：循环 `storage.create`，每条都跑 validateData+INSERT+COUNT 检查。导入 1000 条会触发 1000 次 COUNT(*) 全表扫描。
- **建议**：批量 INSERT + 事务包裹，跳过软上限检查。

### L8. AIAction outputMapping 仅支持单 key 回填
- **文件**：[index.ts](file:///d:/project/kikoai_plus/electron/aaa-runtime/index.ts#L1012-L1019)
- **问题**：`if (action.outputMapping && Object.keys(action.outputMapping).length === 1)` 才回填。多 key 时不回填也不报错，Agent 定义了多 key outputMapping 会静默失效。Agent 工具描述没告诉 Agent 这个限制。
- **建议**：要么实现 JSON 解析多 key 回填，要么在 `aaa_ai_action_define` 工具描述里明确"outputMapping 当前仅支持单 key"。

### L9. aaa_app_create 的 icon 默认值与 db schema 不一致
- **文件**：[index.ts](file:///d:/project/kikoai_plus/electron/aaa-runtime/index.ts#L98)、[app-registry.ts](file:///d:/project/kikoai_plus/electron/aaa-runtime/app-registry.ts#L220)
- **问题**：工具描述和代码用 `'📦'`，db schema 默认是 `'AppWindow'`（lucide）。若直接 SQL 插入会拿到 AppWindow。
- **建议**：统一 db schema 默认值与代码默认值。

### L10. RuntimeView alert 弹窗不支持换行
- **文件**：[RuntimeView.vue](file:///d:/project/kikoai_plus/src/aaa-runtime/RuntimeView.vue#L622)
- **问题**：RuntimeView 的 alert 弹窗 `<div class="modal-body">` 无 `white-space: pre-line`，而 AppGallery.vue 已修。导出路径多行内容在 RuntimeView 里会挤成一行。
- **建议**：RuntimeView 的 modal-body 加 `white-space: pre-line`。

---

## 五、审查要点覆盖结论

| 审查项 | 结论 |
|---|---|
| 1. 前后端 types.ts 一致性 | ✅ 一致，两边字段定义完全同步 |
| 2. FieldType 覆盖 | ✅ 13 种全部有字段 Widget |
| 3. ViewType 覆盖 | ❌ detail 未渲染（C5）；Timeline/Chart 注册但无渲染入口（H3） |
| 4. Widget 配置链路 | ✅ listFields/kanbanColumnField/coverField/titleField/subtitleField/statistics/toolbar 均正确传递 |
| 5. Agent 工具描述 | ✅ 9 个工具参数描述完整，Agent 可构造；HITL 模板插值正确 |
| 6. 数据隔离与性能 | ⚠️ 列表分页 OK；非列表 10000 硬上限（H4）；导出截断（C4） |
| 7. 错误处理 | ❌ IPC 契约不一致（H6）；update 无校验（C2） |
| 8. 废弃代码 | ⚠️ ai-service.js 残留 + 5 个 @deprecated CapabilityType（M6） |
| 9. 存储适配器 | ⚠️ toStorage/coerceRow 覆盖全 FieldType，但 relation 单选数组、file 对象处理不严谨（M2）；update 无校验（C2） |
| 10. Schema 迁移 | ❌ 仅支持 ADD COLUMN，类型变更静默失败（C1），删除字段不支持 |
| 11. 布局生成与合并 | ⚠️ generateDefaultLayout 覆盖完整；mergeLayouts 不清理失效视图（L5） |
| 12. HITL 流程 | ✅ 全部工具配置 confirm HITL，模板插值正确 |
| 13. 安全 | ⚠️ appId 正则校验、字段名白名单、参数化查询均到位；aaa:crud-delete 漏 appId 存在性校验（H5） |
| 14. 前端交互 | ⚠️ 表单提交后刷新 OK；视图切换后状态污染（H8）；app 更新后不刷新（H7） |
| 15. 导入导出 | ❌ exportApp 截断（C4）；importApp 不保留 ID（L4）；aiActions/customCapabilities 处理正确 |

---

## 六、优先修复建议

| 优先级 | 问题编号 | 说明 |
|---|---|---|
| **P0（必须修）** | C1、C2、C3、C4、C5 | 数据正确性/核心功能 |
| **P1（尽快修）** | H1、H2、H4、H6、H7 | 功能完整性/安全 |
| **P2（排期修）** | H3、H5、H8、M1、M2、M6、M7 | 体验/可维护性 |
| **P3（择机修）** | M3-M9、L1-L10 | 优化项 |
