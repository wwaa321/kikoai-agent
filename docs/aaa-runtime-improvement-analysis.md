# AAA Runtime 提升空间分析报告

> 版本: v1.0
> 日期: 2026-07-13
> 分析范围: 前端 UI / 后端引擎 / AI 能力 / 工程化 / 用户体验
> 基于代码: `electron/aaa-runtime/*` + `src/aaa-runtime/*` + `src/widgets/*`
> 上游设计: [aaa-runtime-design.md](file:///d:/project/kikoai_plus/docs/aaa-runtime-design.md)

---

## 一、总体评价

AAA Runtime v1 已完整兑现上游设计方案的核心承诺：**配置驱动、Widget 组合、Agent 自动生成 CRUD 工具、HITL 人工确认、应用导入导出**。整体架构清晰、模块职责明确、安全防护到位（appId 校验 / 字段白名单 / 参数化查询），已具备生产可用的基础能力。

然而，作为一个"AI Native Runtime"，v1 在以下层面仍有显著提升空间：

| 维度 | 当前完成度 | 主要短板 |
|---|---|---|
| Schema 演进 | ⚠️ 60% | 仅支持新增字段，不支持删除/改类型/重命名 |
| 查询能力 | ⚠️ 70% | 无索引、无 FTS5 全文搜索、无聚合 Agent 工具 |
| AI 能力 | ⚠️ 50% | AI Action 无流式输出、无批量、缺 ai_qa/ai_auto_fill |
| 前端交互 | ⚠️ 65% | 无布局编辑器、Kanban 不支持拖拽、Table 列功能弱 |
| 工程化 | ⚠️ 55% | 无测试、无性能监控、无审计日志、无数据备份 |
| 可访问性 | ⚠️ 30% | 无 ARIA、无键盘导航、无 i18n |

以下按优先级（高/中/低）逐项展开。

---

## 二、高优先级提升项（P0）

### 2.1 Schema 演进能力补全

**现状**：[app-registry.ts:323-353](file:///d:/project/kikoai_plus/electron/aaa-runtime/app-registry.ts#L323-L353) 仅支持 `ALTER TABLE ADD COLUMN`，明确拒绝字段类型变更；字段删除、字段重命名完全不支持。

**问题**：
- Agent 通过 `aaa_app_update` 删除字段时，SQL 层面无法实现（SQLite 不支持 DROP COLUMN before 3.35），但当前代码**静默忽略**删除请求，仅更新 schema 元数据，导致 schema 与表结构不一致
- 字段类型变更直接抛错，用户只能"删除应用重建"，数据丢失
- 无 schema 版本管理，无法回滚到历史版本

**建议**：
1. **字段删除**：SQLite 3.35+ 支持 `ALTER TABLE DROP COLUMN`，可升级 better-sqlite3 或在 schema-engine 中实现"软删除"（标记 deprecated，UI 隐藏，数据保留）
2. **字段类型变更**：实现"新建字段 + 数据迁移 + 旧字段软删除"三步走策略
3. **Schema 版本管理**：在 `aaa_apps` 表新增 `schema_version` 列，记录每次变更并支持 diff 查看
4. **变更预览**：Agent 调用 `aaa_app_update` 时，先返回变更计划（新增/删除/迁移），用户确认后执行

### 2.2 索引与查询性能优化

**现状**：[sqlite-adapter.ts](file:///d:/project/kikoai_plus/electron/aaa-runtime/storage/sqlite-adapter.ts) 没有任何索引管理逻辑；`query` 方法的 `where`/`like`/`orderBy` 在大数据量下全表扫描。

**问题**：
- 软上限 10 万行（[schema-engine.ts:33](file:///d:/project/kikoai_plus/electron/aaa-runtime/schema-engine.ts#L33)）只警告不阻断，实际 1 万行以上 LIKE 查询就会卡顿
- `fullText` 在所有 TEXT 列做 OR LIKE（[sqlite-adapter.ts:355-369](file:///d:/project/kikoai_plus/electron/aaa-runtime/storage/sqlite-adapter.ts#L355-L369)），性能极差
- 非列表视图强制 `pageSize: 10000`（[RuntimeView.vue:287](file:///d:/project/kikoai_plus/src/aaa-runtime/RuntimeView.vue#L287)），超过即截断并提示

**建议**：
1. **自动建索引**：在 `initStorage` 时，为 `enum` 字段、`required` 字段、`searchable: true` 字段自动创建索引
2. **FTS5 全文搜索**：为每个应用表配套一个 FTS5 虚拟表，`fullText` 查询走 FTS5 而非 LIKE
3. **看板/画廊懒加载**：按分组字段分页拉取，而非一次性加载 10000 条
4. **统计聚合下推 SQL**：[Statistics.vue:34-54](file:///d:/project/kikoai_plus/src/widgets/views/Statistics.vue#L34-L54) 在前端 JS 计算 sum/avg/min/max，应改为 SQL `SELECT SUM(), AVG() ... GROUP BY`，性能提升数个数量级

### 2.3 AI Action 流式输出与批量执行

**现状**：[ai-action-runner.ts:102-111](file:///d:/project/kikoai_plus/electron/aaa-runtime/ai-action-runner.ts#L102-L111) 使用 `chat.completions.create` 一次性等待完整结果；[RuntimeView.vue:204-236](file:///d:/project/kikoai_plus/src/aaa-runtime/RuntimeView.vue#L204-L236) 的 AI Action 弹窗只显示加载动画，用户无法看到生成过程。

**问题**：
- 长文本生成（如总结、推荐）用户等待 10-30 秒，期间无任何反馈
- 无法对多条记录批量执行 AI Action（如"为所有阅读中的图书生成摘要"）
- 无重试机制，LLM 调用失败直接抛错

**建议**：
1. **流式输出**：改用 `stream: true`，通过 IPC `aaa:ai-action-chunk` 事件推送增量内容，前端弹窗实时渲染
2. **批量执行**：新增 `aaa_ai_action_batch` Agent 工具，支持 `where` 条件筛选批量执行
3. **重试与超时**：失败自动重试 2 次，超时 60 秒
4. **并发控制**：批量执行时并发数限制为 3，避免 LLM API 限流

### 2.4 Kanban 拖拽与 Table 列增强

**现状**：[Kanban.vue](file:///d:/project/kikoai_plus/src/widgets/views/Kanban.vue) 只能查看分组，无法拖动卡片改变分组；[Table.vue](file:///d:/project/kikoai_plus/src/widgets/views/Table.vue) 不支持列宽调整、列排序、列固定、单元格编辑。

**问题**：看板视图的核心价值就是拖拽改变状态，当前实现只完成了"展示"功能，用户体验大打折扣。

**建议**：
1. **Kanban 拖拽**：集成 `vuedraggable` 或原生 HTML5 拖拽 API，拖动后自动调用 `crud.update` 更新分组字段
2. **Table 列功能**：
   - 列宽调整（`colgroup` + `resize` 监听）
   - 列排序（点击表头切换 ASC/DESC）
   - 列固定（左固定操作列、右固定主键列）
   - 单元格双击编辑（inline edit）
3. **Table 行选择**：支持多选 checkbox，批量删除/批量执行 AI Action

### 2.5 应用模板库

**现状**：每次创建应用都依赖 Agent 从零生成 schema/layout/capability，质量参差不齐；[AppGallery.vue](file:///d:/project/kikoai_plus/src/aaa-runtime/AppGallery.vue) 没有模板入口。

**问题**：
- 用户说"创建一个图书管理应用"，Agent 可能漏字段、视图配置不合理
- 常见应用（图书/客户/Todo/资产/食谱）每次重新生成浪费时间
- 无法形成"应用生态"

**建议**：
1. **预置模板**：在 `src/aaa-runtime/templates/` 内置 10+ 常见应用模板（book/customer/todo/recipe/inventory/npc/travel/asset/prompt_library/knowledge_base）
2. **模板选择 UI**：AppGallery 新增"从模板创建"按钮，弹出模板选择器
3. **Agent 优先匹配**：`aaa_app_create` 工具描述中提示 Agent"如有匹配模板可参考"，并提供 `aaa_template_list` 工具
4. **用户自定义模板**：用户可将已有应用"另存为模板"，存入 `aaa_templates` 表

---

## 三、中优先级提升项（P1）

### 3.1 布局编辑器

**现状**：[RuntimeView.vue](file:///d:/project/kikoai_plus/src/aaa-runtime/RuntimeView.vue) 完全依赖 `app.layout.views` 配置渲染，用户无法可视化调整视图组合；改 layout 只能通过 Agent 调用 `aaa_app_update`。

**问题**：上游设计方案 Phase 4 明确提到"布局编辑器（用户可视化调整 View 的 Widget 组合）"，但未实现。

**建议**：
1. **视图编辑器**：在 RuntimeView 顶部新增"编辑布局"按钮，进入编辑模式
2. **拖拽组合**：左侧 Widget 列表，中间画布，右侧属性面板
3. **字段绑定**：可视化为视图绑定 `kanbanColumnField`/`coverField`/`timeField` 等
4. **保存**：编辑后调用 `window.electron.aaa.updateApp` 持久化

### 3.2 表单校验与字段联动

**现状**：[Form.vue](file:///d:/project/kikoai_plus/src/widgets/views/Form.vue) 只渲染字段 Widget，无实时校验反馈；字段之间完全独立，无法联动。

**问题**：
- 校验只在提交时触发（[sqlite-adapter.ts:99-102](file:///d:/project/kikoai_plus/electron/aaa-runtime/storage/sqlite-adapter.ts#L99-L102)），用户填写完才知道哪里错了
- 无法实现"选择类别 A 后，子类别字段选项动态变化"这类常见需求

**建议**：
1. **实时校验**：Form Widget 监听字段变化，调用 `SchemaEngine.validateData` 单字段校验，错误信息显示在字段下方
2. **字段联动**：在 `FieldDef` 新增 `dependsOn` 与 `visibleWhen` 配置，支持基于其他字段值控制可见性/选项
3. **公式字段**：支持 `computed` 类型字段，如 `total = price * quantity`

### 3.3 数据备份与审计

**现状**：无任何备份机制；[sqlite-adapter.ts:219-222](file:///d:/project/kikoai_plus/electron/aaa-runtime/storage/sqlite-adapter.ts#L219-L222) 的 `delete` 是硬删除，数据永久丢失；无操作历史记录。

**问题**：用户误删数据无法恢复；Agent 误操作无法追溯。

**建议**：
1. **软删除**：在 schema 中支持 `is_deleted` 字段，delete 操作改为 `UPDATE ... SET is_deleted = 1`，查询默认过滤
2. **回收站**：AppGallery 新增"回收站"入口，可恢复已删除记录
3. **变更日志**：新增 `aaa_change_log` 表，记录每条记录的 create/update/delete 历史（before/after JSON）
4. **定时备份**：主进程定时将 `aaa_data_*` 表导出为 JSON 备份文件

### 3.4 应用搜索与排序

**现状**：[AppGallery.vue:134-172](file:///d:/project/kikoai_plus/src/aaa-runtime/AppGallery.vue#L134-L172) 仅按数据库返回顺序展示应用卡片，无搜索、无排序、无分组。

**问题**：应用数量超过 20 个后，查找困难。

**建议**：
1. **搜索栏**：按应用名/字段名搜索
2. **排序**：按名称/创建时间/最近使用时间排序
3. **分组**：按标签分组（用户可给应用打标签）
4. **最近使用**：记录 `last_opened_at`，置顶展示最近使用的应用

### 3.5 统一状态管理（Pinia）

**现状**：[RuntimeShell.vue](file:///d:/project/kikoai_plus/src/aaa-runtime/RuntimeShell.vue)、[RuntimeView.vue](file:///d:/project/kikoai_plus/src/aaa-runtime/RuntimeView.vue)、[AppGallery.vue](file:///d:/project/kikoai_plus/src/aaa-runtime/AppGallery.vue) 各自维护状态，弹窗逻辑重复实现三遍。

**问题**：
- 确认/提示弹窗代码在三个组件中重复（[RuntimeShell.vue:44-73](file:///d:/project/kikoai_plus/src/aaa-runtime/RuntimeShell.vue#L44-L73)、[RuntimeView.vue:428-455](file:///d:/project/kikoai_plus/src/aaa-runtime/RuntimeView.vue#L428-L455)、[AppGallery.vue:37-45](file:///d:/project/kikoai_plus/src/aaa-runtime/AppGallery.vue#L37-L45)）
- 应用列表在 RuntimeShell 加载，但 RuntimeView 修改后需要通过事件回传刷新

**建议**：
1. **引入 Pinia store**：`useAAARuntimeStore` 管理应用列表、当前应用、弹窗状态
2. **统一弹窗组件**：抽离 `useModal` composable，提供 `confirm()`/`alert()` 方法
3. **统一数据缓存**：RuntimeView 的 `rows`/`allRows` 提升到 store，避免视图切换重复加载

### 3.6 Agent 工具补全

**现状**：[agent-tool-generator.ts](file:///d:/project/kikoai_plus/electron/aaa-runtime/agent-tool-generator.ts) 只生成 5 个 CRUD 工具，缺统计/批量/导出工具。

**问题**：Agent 无法直接回答"阅读中的图书有多少本""按作者分组统计""导出 CSV"等问题。

**建议**：
1. **`<appId>_count`**：条件计数工具
2. **`<appId>_aggregate`**：聚合查询（sum/avg/min/max + groupBy）
3. **`<appId>_batch_create`**：批量创建（最多 100 条/次）
4. **`<appId>_export_csv`**：导出 CSV 文件
5. **`<appId>_distinct`**：获取字段去重值（用于"有哪些作者"等问答）

### 3.7 Chart 图表类型扩充

**现状**：[Chart.vue](file:///d:/project/kikoai_plus/src/widgets/views/Chart.vue) 仅支持 bar/pie，纯 SVG 实现。

**问题**：无法满足折线图（趋势）、散点图（相关性）、面积图等常见需求。

**建议**：
1. **新增 line/area/scatter**：扩展 chartType
2. **引入 ECharts**：复杂图表场景使用 ECharts，简单场景保留 SVG
3. **多系列支持**：一个图表展示多个聚合指标
4. **时间序列**：按 date/datetime 字段分组，展示时间趋势

---

## 四、低优先级提升项（P2）

### 4.1 可访问性（a11y）

**现状**：所有 Widget 组件均无 ARIA 属性；Table 无 `role="table"`、按钮无 `aria-label`、弹窗无 `aria-modal`。

**建议**：
1. 为 Table/Form/Kanban 添加语义化 role 与 aria 属性
2. 支持键盘导航（Tab/Enter/Esc）
3. 高对比度主题适配

### 4.2 国际化（i18n）

**现状**：所有文案硬编码中文（"新建"/"删除"/"确认"/"加载中..."等）。

**建议**：接入 vue-i18n，提取文案到 locale 文件，支持中英文切换。

### 4.3 富文本与 Markdown 字段

**现状**：`text` 类型字段用 Textarea 渲染，无格式支持。

**建议**：新增 `markdown` 字段类型，集成 Milkdown 或 Tiptap，支持 Markdown 编辑与预览。

### 4.4 图片预览与文件管理

**现状**：[Gallery.vue](file:///d:/project/kikoai_plus/src/widgets/views/Gallery.vue) 仅展示缩略图，无灯箱预览；[ImageUploader.vue](file:///d:/project/kikoai_plus/src/widgets/fields/ImageUploader.vue) 上传后无文件管理。

**建议**：
1. Gallery 点击图片打开灯箱（lightbox）
2. 图片字段支持裁剪/压缩
3. 文件字段支持拖拽上传、批量上传

### 4.5 应用市场与分享

**现状**：应用只能通过导出目录分享，无中心化市场。

**建议**：
1. 内置应用市场（可选，对接 GitHub 仓库或自有服务）
2. 一键安装模板
3. 应用评分与评论

### 4.6 性能监控与错误边界

**现状**：无性能埋点；组件异常会导致整个 RuntimeShell 崩溃。

**建议**：
1. **错误边界**：为 RuntimeView 包裹 `<ErrorBoundary>`，捕获 Widget 渲染异常
2. **性能埋点**：记录查询耗时、Widget 渲染耗时
3. **加载骨架屏**：替换"加载中..."文本为骨架屏

### 4.7 测试覆盖

**现状**：无任何单元测试或 E2E 测试。

**建议**：
1. **Schema Engine 单元测试**：覆盖校验、DDL 生成、类型转换
2. **SQLite Adapter 集成测试**：覆盖 CRUD、查询、分页、并发
3. **Agent Tool Generator 测试**：验证生成的工具描述与参数结构
4. **E2E 测试**：Playwright 验证"创建应用→添加数据→查询"全流程

### 4.8 键盘快捷键

**现状**：无任何快捷键支持。

**建议**：
- `Ctrl+N`：新建记录
- `Ctrl+S`：保存表单
- `Esc`：关闭弹窗
- `Ctrl+F`：聚焦搜索框
- `←/→`：切换视图标签

---

## 五、技术债务清理

### 5.1 弹窗逻辑三处重复

[RuntimeShell.vue:44-73](file:///d:/project/kikoai_plus/src/aaa-runtime/RuntimeShell.vue#L44-L73)、[RuntimeView.vue:428-455](file:///d:/project/kikoai_plus/src/aaa-runtime/RuntimeView.vue#L428-L455)、[AppGallery.vue:37-45](file:///d:/project/kikoai_plus/src/aaa-runtime/AppGallery.vue#L37-L45) 各自实现了一遍 `showConfirm`/`showAlert`/模态窗口模板。

**清理方案**：抽离 `src/aaa-runtime/composables/useModal.ts`，三处组件统一调用。

### 5.2 聚合计算前端化

[Statistics.vue:34-54](file:///d:/project/kikoai_plus/src/widgets/views/Statistics.vue#L34-L54) 与 [Chart.vue:33-53](file:///d:/project/kikoai_plus/src/widgets/views/Chart.vue#L33-L53) 在前端 JS 计算 sum/avg/min/max，且两处代码完全重复。

**清理方案**：在 SQLiteAdapter 新增 `aggregate(appId, schema, config)` 方法，SQL 层完成聚合；前端 Widget 直接消费结果。

### 5.3 导入数据循环单条 create

[app-io.ts:187-192](file:///d:/project/kikoai_plus/electron/aaa-runtime/app-io.ts#L187-L192) 导入数据时循环调用 `storage.create`，每条记录一次 INSERT + 一次 COUNT 查询（软上限检查），1000 条数据要执行 2000+ 次 SQL。

**清理方案**：新增 `storage.batchCreate` 方法，使用事务 + 单条 prepared statement 批量插入。

### 5.4 Widget 注册未懒加载

[RuntimeShell.vue:17-20](file:///d:/project/kikoai_plus/src/aaa-runtime/RuntimeShell.vue#L17-L20) 在启动时同步注册所有 Widget，首屏体积膨胀。

**清理方案**：字段 Widget 改用 `defineAsyncComponent` 按需加载。

---

## 六、上游方案对照检查

| 上游承诺 | v1 状态 | 提升方向 |
|---|---|---|
| AI 自动生成应用 | ✅ 已实现 | 模板库优先匹配 |
| 极轻量级 | ✅ 已实现 | Widget 懒加载 |
| 无代码生成 | ✅ 已实现 | - |
| 本地数据存储 | ✅ 已实现 | 备份/恢复/软删除 |
| AI 与人工共同操作 | ✅ 已实现 | - |
| Runtime 长期可扩展 | ✅ 已实现 | - |
| Widget 可持续扩充 | ✅ 已实现 | 富文本/Markdown |
| Storage 可自由替换 | ⚠️ 仅 SQLite | 接口已预留，按需实现 DuckDB |
| Schema Engine | ✅ 已实现 | 演进能力补全 |
| Widget Engine | ✅ 已实现 | a11y/i18n |
| Storage Engine | ✅ 已实现 | 索引/FTS5/事务 |
| Action Engine | ✅ 已实现 | 批量工具/聚合工具 |
| Query Engine | ✅ 合并进 Storage | 索引优化 |
| AI Engine | ⚠️ 仅 AI Action | ai_qa/ai_auto_fill/ai_recommend/ai_batch_tag |
| View 系统 | ✅ 已实现 | 布局编辑器/Chart 扩充 |
| 应用注册中心 | ✅ 已实现 | 搜索/排序/分组 |
| 复制目录新增应用 | ✅ 已实现 | 应用市场 |
| 不推荐 CSV | ✅ 已实现 | - |

---

## 七、建议实施路线

### Phase 5: 核心能力补全（P0）
- Schema 演进（字段删除/类型变更/版本管理）
- 索引与 FTS5 全文搜索
- AI Action 流式输出与批量执行
- Kanban 拖拽与 Table 列增强
- 应用模板库（10+ 预置模板）

### Phase 6: 体验优化（P1）
- 布局编辑器
- 表单实时校验与字段联动
- 数据备份与审计日志
- 应用搜索/排序/分组
- Pinia 状态管理重构
- Agent 工具补全（count/aggregate/batch_create/export_csv）
- Chart 图表类型扩充（line/area/scatter）

### Phase 7: 工程化与生态（P2）
- 可访问性（a11y）
- 国际化（i18n）
- 富文本/Markdown 字段
- 图片预览与文件管理
- 应用市场（可选）
- 性能监控与错误边界
- 测试覆盖（单元 + E2E）
- 键盘快捷键

---

## 八、总结

AAA Runtime v1 已打下坚实基础，核心架构经得起推敲。下一步提升的重点应聚焦于三个方面：

1. **数据层健壮性**：Schema 演进、索引优化、备份审计，让 Runtime 能承载真实业务数据
2. **AI 能力深度**：流式输出、批量执行、ai_qa/ai_auto_fill，让 Agent 真正成为"数据助手"而非"CRUD 工具"
3. **交互体验**：布局编辑器、Kanban 拖拽、Table 列功能，让用户管理数据时"用得爽"

> 三方面齐头并进，AAA Runtime 才能从"能用"升级为"好用"，最终兑现"AI Anything App Runtime"的愿景。

---

**附：本报告基于 2026-07-13 代码快照分析，后续实现可能有变化，建议实施前重新核对相关文件。**
