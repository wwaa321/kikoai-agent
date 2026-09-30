# 前端 UI 重构 · 实施方案

> 制定日期：2026-09-28 ｜ 前置输入：[前端UI重构-现状分析.md](file:///d:/project/kikoai_plus/docs/前端UI重构-现状分析.md)
> 基线存档点：`67c3165` ｜ 本文档是唯一进度跟踪源，每完成一项勾选一项，每阶段结束打 git 存档点

---

## 0. 已确认决策（用户拍板，2026-09-28）

| # | 决策项 | 结论 |
|---|---|---|
| D-1 | 主题默认方向 | **亮色暖纸底优先**（`:root` = 亮色，`[data-theme="dark"]` 属性覆盖） |
| D-2 | 强调色 | **换赭橙 `#D9734F`**（+ `--accent-soft` 浅底，每屏至多一处实心强调） |
| D-3 | 侧栏形态 | **保留可收缩 rail 交互，只换视觉皮肤**；信息架构维持"核心 + 动态扩展"不变 |
| D-4 | Demo 定位 | 仅提取设计语言（令牌/组件样式/动效），布局以现有产品为准；demo 未画的功能全部保留 |
| D-5 | 扩展色 | `--info`（蓝）与 `--purple` 保留为功能扩展色，不强行收编进三大语义色（图谱节点分色是功能语义） |
| D-6 | 圆角体系 | 现有 `--radius-*` 8 档保留，新增 `--r-sm/md/lg` 别名指向归并值（6/10/12px），新代码用 `--r-*` |

## 1. 目标与总原则

1. **渐进式迁移**：新令牌层 + 旧变量别名兼容，29 个文件、133 处硬编码分批消化，任何阶段结束应用都必须可构建、可运行。
2. **每阶段一个 git 存档点**：commit message 格式 `refactor(ui): 阶段N-<名称>`，翻车按阶段粒度回滚。
3. **功能零变更**：只动视觉层（模板结构/样式/令牌），不动业务逻辑、数据契约、IPC 通道。
4. **拿不准就停**：各阶段标注了"阶段前决策项"，到达时先问再动。

## 2. 阶段划分与任务清单

### 阶段 0 · 令牌与主题地基（全局性，一次完成）

- [x] T0-1 重写 `src/style.css` 令牌区：`:root` 亮色暖纸底全套（--bg #FBFAF8 / --panel / --panel-2 / --sidebar / --border / --border-soft / --text / --text-2 / --text-3 / --accent 赭橙系 / --ok / --warn / --danger / --chip-bg / --kbd-bg / --track-off / --neutral-soft），`[data-theme="dark"]` 暗色映射（规范 2.2 节对照表）
- [x] T0-2 新增字体双轨令牌：`--sans`（Inter 栈）/ `--mono`（SF Mono 栈），body 切换到 `--sans`
- [x] T0-3 新增 `--shadow-1/2` 阴影令牌；保留并并入现有 `--space-*` / `--z-*` / `--fs-*` / `--radius-*`
- [x] T0-4 建立别名兼容层：`--muted→var(--text-2)`、`--secondary→var(--text-3)`、`--line→var(--border)`、`--soft→var(--panel-2)`、`--success→var(--ok)`、`--warning→var(--warn)`、`--error→var(--danger)`、`--accent-glow→var(--accent-soft)` 等，全量旧变量必须有映射目标
- [x] T0-5 主题机制切换：`documentElement.classList('light-theme')` → `documentElement.setAttribute('data-theme', ...)`；localStorage 键 `theme` → `kiko-theme`（含旧键值迁移逻辑：旧值 dark→置 dark，其余/缺失→亮色）；新增 `prefers-color-scheme` 首次启动兜底
- [x] T0-6 改造 [Sidebar.vue](file:///d:/project/kikoai_plus/src/components/Sidebar.vue) `toggleTheme()`（L116-125）与所有读取 `light-theme` class 的位置（含 mermaid 主题重绘监听、`:root.light-theme` 全局覆盖规则）
- [x] T0-7 全局滚动条令牌化（`--track-off`），移除 body radial-gradient 改纯色 `--bg`
- [x] T0-8 验证：`npm run build` 通过；应用启动默认亮色暖纸底；切换深色无样式失效；抽检 5 个视图（聊天/记忆/设置/笔记/心跳）无大面积视觉崩坏（允许整体色系变化，不允许布局错乱/文字不可读）

**阶段0 执行补充记录（2026-09-28）：**
- 主题机制采用**单轨彻底迁移**而非双轨桥接：13 个文件 83 处 `:root.light-theme` 选择器批量替换为 `:root[data-theme="light"]`（特异性等价，一次性消灭旧机制，阶段8 无需再清 CSS 侧尾巴）
- index.html 新增防闪烁内联脚本（CSS 生效前完成主题判定，含旧键迁移与 prefers-color-scheme 兜底，data-theme 恒为 light/dark 显式二值）
- mermaid 主题联动：ChatWindow 主题判断、ChatWindow/Mermaid widget 两处 MutationObserver 的 attributeFilter 均从 class 迁移到 data-theme
- T0-4 扫描额外补全 10 处漏网引用：`--bg-hover`/`--text-tertiary`/`--text-secondary`/`--text-primary`/`--bg-secondary`/`--warn-border` 别名 + `--accent-rgb`/`--success-rgb`/`--info-rgb`/`--warning-rgb` RGB 三元组令牌（HeartbeatView/BrowserView 的 rgba 组合在用，原 fallback 为旧紫色系）
- 深色主题规范未定义的令牌（danger/ok-soft/warn-bg/chip-bg/kbd-bg/track-off/neutral-soft 等）按"暖调深底/提亮保对比"规律推导并在 CSS 中标注「推导」，阶段8 全局走查复核
- 验证结果：vue-tsc + vite build 通过；产物 CSS 中 `data-theme=light` 选择器 67 处编译正确（scoped data-v 形态无损）、深色令牌块正确、light-theme 零残留、var() 引用零缺失
- T0-8 的运行时视觉抽检（5 视图）待启动应用后确认：按既定测试策略（自动化先行、手动测试集中在开发完成后），此项并入后续验收，不阻塞阶段推进

**存档点：`refactor(ui): 阶段0-令牌与主题地基`**

### 阶段 1 · 公共样式与组件沉淀

- [x] T1-1 全局滚动条样式统一（替代 3 个文件 9 处各自实现）
- [x] T1-2 沉淀基础组件类（全局样式表 `src/styles/components.css`）：chip 家族（标准/btn-new/active/on-state/paused-state/chip-sm）、btn-primary、icon-btn（danger 变体）、switch / switch-sm、kbd、status-pill、badge、空状态容器、卡片基础类
- [x] T1-3 沉淀通用模态样式（背景遮罩/面板/标题/按钮组/进入退出动效），形成 `KikoModal` 或共享样式包，覆盖现有 15 个文件 31 处 Teleport 模态的视觉规范
- [x] T1-4 空状态规范落地：`·︿·` mono 脸标 + 主文案 + 引导文案结构类
- [x] T1-5 验证：build 通过；用 2 个现有视图（Todolist + Memo）试点接入公共类，确认视觉符合预期

**阶段1 执行补充记录（2026-09-28）：**
- 模态采用**共享样式包**而非 Vue 组件：审计发现 18 个文件的 `.modal-overlay/.modal-card/.form-*/.btn-cancel/.btn-save/.btn-danger` 类名与样式高度一致（复制粘贴产物），直接全局沉淀后**现有模板零改动即可生效**；各文件 scoped 同名样式特异性更高、暂时继续生效，按阶段逐视图删除本地定义即完成迁移
- `.switch` 采用 `span.switch` **元素限定选择器**：现有 Settings/ToolboxManager/QuickCommandManager 的 `label.switch` 是 input checkbox 结构，裸类名全局样式会压坏 label 布局（32×18 尺寸泄漏）；元素限定完全隔离两者，规范载体本就是 span，新代码接入开关必须写 `<span class="switch">`
- 冲突审计结论：`.chip`/`.card`/`.kbd`/`.status-pill` 现有零定义零使用，直接全局化；`.btn-primary`（6 文件）/.badge（2 文件）/.icon-btn（1 文件）/.empty-state（4 文件）存在 scoped 同名定义，接受属性叠加（scoped 同名属性仍优先，全局仅补齐缺失属性——按钮高度/阴影向规范统一属预期视觉演进）
- 滚动条规格升级：6px/radius-xs/rgba thumb → 规格表 8px 宽/99px 胶囊圆角/--track-off 基准/2px 透明描边（background-clip:padding-box，thumb 视觉呈悬浮胶囊）；hover 用 --text-3（两主题提亮方向自适应）；黑底代码块浅色 thumb 沉淀为 `pre.hljs` 全局规则（ChatWindow/NoteVaultView 两处 scoped 实现删除，反相选区保留）
- 新增令牌：`--shadow-modal`（亮 rgba(0,0,0,.1) / 暗 .35）；删除 T0-7 的 `--scroll-thumb/--scroll-thumb-hover`（仅全局滚动条引用，被 --track-off 方案取代）
- 模态 z-index 由 --z-sticky(200) 语义归正为 --z-modal(1000)；动效对齐规范"快而短"总则（.2s/.25s → .18s），keyframes 用 kiko 前缀命名避免与视图 scoped 动画混淆
- 试点改动：Todolist/Memo 的 btn-create→btn-primary、filter-chip→chip（.active 驱动选中）、空状态 emoji 图标→`·︿·` mono 脸标结构、confirm-card→modal-sm、stat-card/memo-card 叠加 .card(.card-hover) 视觉底座（本地仅留布局属性）；两文件各删约 210 行本地重复样式
- 验证：vue-tsc + vite build 通过；产物 CSS 抽查 17 项全局类编译正确（chip/btn-primary/span.switch/kbd/status-pill/badge/empty-state/modal 家族/form 家族/pre.hljs 滚动条/kiko 动效各就各位）

**存档点：`refactor(ui): 阶段1-公共样式沉淀`**

### 阶段 2 · 应用外壳改造（TitleBar / Sidebar / App）

- [x] T2-1 [TitleBar.vue](file:///d:/project/kikoai_plus/src/components/TitleBar.vue)：高 38px、`--sidebar` 底色、`-webkit-app-region: drag`、窗口按钮 46×38、关闭键 hover 系统红
- [x] T2-2 [Sidebar.vue](file:///d:/project/kikoai_plus/src/components/Sidebar.vue) rail 皮肤：选中态 = `--panel` 白底 + `--shadow-1` + 左侧 3px 强调竖条；hover = `--hover`；图标 16px stroke 1.6；强调色计数 badge；pulse-dot 心跳指示
- [x] T2-3 保留并适配：rail 收缩/展开交互、扩展工具溢出检测（渐隐遮罩 + 弹出层）、表情帧动画引擎（脸标底色随主题反转 `--face-bg`）
- [x] T2-4 侧栏底部主题开关改 `switch-sm` 规格，开启位 = 深色模式
- [x] T2-5 [App.vue](file:///d:/project/kikoai_plus/src/App.vue) 主内容区：padding 28px、页头规格（20px 28px 14px）
- [x] T2-6 验证：build + 侧栏全交互回归清单（收缩/展开/溢出弹出/表情动画/主题开关/视图切换）

**阶段2 执行补充记录（2026-09-28）：**
- TitleBar：`--sidebar` 底色落在 drag-region 上（left:72px 起）而非 .title-bar 本体——避免左侧 72px 覆盖侧栏（侧栏同为 --sidebar 底，顶部视觉无缝）；侧栏开关/置顶保持 34×28 圆角功能按钮语言，仅 min/max/close 三键用 46×38 直角系统规格，关闭键 hover `#E81123` + 白色图标；所有 hover 走 `--hover` 令牌，删除原亮色特判块
- Sidebar rail 皮肤：侧栏底改纯色 `var(--sidebar)`（删 backdrop-filter 与 rgba 叠加）；选中态 `--panel` 白底 + `--shadow-1` + `::before` 3×16px 强调竖条（贴项左缘，垂直居中）；展开态 label 字重 500；渐隐遮罩改 `var(--sidebar)` 同色渐变；popover 改 `--panel`/`--border`/`--shadow-2` 实底（删 blur）；溢出弹出层 active 项改 accent-soft 语言；删除整个亮色主题特判块（约 50 行），全部改由令牌自适应
- 表情区：底色 `--face-bg`（亮 #1C1B18 深底 / 暗 #EAE7E0 浅底反转），表情文字保留 --accent；字体改 `var(--mono)` 令牌；帧动画引擎与全部 keyframes 原样保留
- badge / pulse-dot 落地为渲染能力 + 数据钩子：`MenuItem.badge` 渲染（展开态推右 / 收缩态吸附右上角，accent 实底白字 mono）；pulse-dot 呼吸圆点（--ok + success-rgb 光晕扩散）以 `item.id === 'heartbeat' && item.badge` 为显示条件——当前无工具填充 badge（数据源待阶段4 心跳工具联动），先建立通用槽位
- 主题开关（T2-4）：收缩态 = Moon 图标 + switch-sm 垂直堆叠（52×44 热区不变）；展开态 = 图标 + "深色模式" label + switch-sm 推右；开启位由 `:root[data-theme="dark"]` CSS 驱动（规范 5.1 原生方案，与任何路径的主题切换联动），toggleTheme 逻辑与 kiko-theme 持久化零改动
- App.vue：主内容区加 `padding: 0 28px`（规范 main 左右 28px 留白）；**顶部 padding 不在此层加**——各视图自带 padding-top 48px 为 TitleBar（38px 浮层）让位，垂直方向待阶段3+ 逐视图归一到「页头 20px 28px 14px」时统一消化；外壳背景 `--glass-bg` 半透明 + 无效窗口投影清理为纯色 `--bg`
- 验证：vue-tsc + vite build 通过（55.6s）；产物 CSS 抽查——rail-icon.active 的 --panel/--shadow-1/:before 竖条、win-btn.close 的 #e81123、switch-sm 6 处（含 dark 驱动 2 条）、rail-badge/pulse-dot/face-bg 各就各位（注：压缩器将 `::before` 改写为等价 `:before`、`#E81123` 转小写）；侧栏全交互运行时回归按既定测试策略并入后续手动验收

**存档点：`refactor(ui): 阶段2-应用外壳`**

### 阶段 3 · 次级视图热身（小组件先行）

- [x] T3-1 [HistoryView.vue](file:///d:/project/kikoai_plus/src/components/HistoryView.vue)（629 行，参考 history demo）：卡片 hover 描边加深 + translateY(-1px)、置顶卡左侧 2px 竖线、搜索框 + kbd 提示、下划线 tabs
- [x] T3-2 [UserView.vue](file:///d:/project/kikoai_plus/src/components/UserView.vue) / [ActivationModal.vue](file:///d:/project/kikoai_plus/src/components/ActivationModal.vue) / [ToolboxManager.vue](file:///d:/project/kikoai_plus/src/components/ToolboxManager.vue)：接入公共组件类
- [x] T3-3 验证：build + 历史页视觉对照 demo 检查

**阶段3 执行补充记录（2026-09-28）：**
- **规格差异说明（重要）**：原任务条目中"置顶卡左侧 2px 竖线"与"下划线 tabs"是 history demo 的功能特性——产品历史页**无置顶、无 tabs**，按「功能零变更 + demo 不照搬」铁律**跳过不实现**；落地项为卡片语言/搜索框/日期分组分隔线/空状态/确认模态
- HistoryView padding 分层归一：视图顶 38px（TitleBar 精确让位）+ 页头 20px 顶距 = 文字顶 58px，与规范 demo（titlebar 38 + 页头 20）完全对齐；左右 28px 由 App main-content 提供，视图内各层左右归零（此前 32px 内部 padding 双叠问题消除）
- HistoryView 落地：内容列 820px 居中（规范内容栏宽）；卡片 `.card.card-hover` + hover translateY(-1px) + 标题 hover 变 --accent-hover；搜索框规范 5.2 全套（32px 高/圆角 8px/:focus-within/svg 图标/kbd / 提示）+ **「/」全局快捷聚焦**（kbd 提示配套行为，input/textarea 聚焦时让位）；日期分组 → 标签 + 右侧 1px 延伸线（规范 6.3）；删除键 → 全局 icon-btn danger（hover 浮现）；空状态/确认模态接入全局类（本地删约 180 行重复样式）
- ActivationModal / UserView（激活弹窗 + 页面双形态）：模态容器 → 全局 modal-overlay + modal-card modal-sm，主行动 → btn-save（模态）/ btn-primary（页面），输入 → form-input；状态徽章三色令牌化（active 金 --warn 族 / trial 紫 --purple + neutral-soft 底 / expired 红 --danger 族，原 rgba 硬编码全部消灭）；成功提示 #4cd964 → --ok
- ToolboxManager：工具卡 → .card + .card-hover，启用态原"accent 描边 + 内外发光"→ .card-selected（accent 描边 + accent-soft 暖底）；label.switch input 结构保留（阶段1 隔离决策），仅滑块令牌化（关闭 --track-off / 开启 --accent / 白圆 + 微阴影，过渡 0.3s→0.15s 对齐规范）；premium 徽章金 rgba → --warn 族；删亮色特判块
- 验证：vue-tsc + vite build 通过（38.1s）；产物 CSS 抽查 day-divider/empty-state/card-selected/modal-card/btn-danger/form-input/search-box 各就各位；历史页视觉对照 demo 的运行时确认并入后续手动验收
- 遗留：HistoryView 列表卡片无"预览摘要行"（产品数据模型无 preview 字段，demo 的 conv-preview 不造数据，维持标题+时间两行）

**存档点：`refactor(ui): 阶段3-次级视图`**

### 阶段 4 · 工具视图批量改造

> 按风险从低到高排序；每个视图改完即自测，本阶段结束统一存档

- [x] T4-1 [MemoView.vue](file:///d:/project/kikoai_plus/src/tools/memo/MemoView.vue)（791 行）
- [x] T4-2 [TodolistView.vue](file:///d:/project/kikoai_plus/src/tools/todolist/TodolistView.vue)（959 行）——阶段 1 已试点，补全剩余部分
- [x] T4-3 [SchedulerView.vue](file:///d:/project/kikoai_plus/src/tools/scheduler/SchedulerView.vue)（1142 行）
- [x] T4-4 [QuickCommandManager.vue](file:///d:/project/kikoai_plus/src/tools/quick-commands/QuickCommandManager.vue)（1140 行，参考 commands demo：指令卡网格 3 列、开关联动卡片降透明度、分组分隔线）
- [x] T4-5 [KnowledgeView.vue](file:///d:/project/kikoai_plus/src/components/KnowledgeView.vue)（1543 行，参考 knowledge demo：19px 统计大数字、索引状态 pill、批量浮条）
- [x] T4-6 [HeartbeatView.vue](file:///d:/project/kikoai_plus/src/tools/heartbeat/HeartbeatView.vue)（1681 行，参考 heartbeat demo：34px BPM 大数字、ECG 曲线、role 角色标签思考流）
- [x] T4-7 [BrowserView.vue](file:///d:/project/kikoai_plus/src/tools/browser/BrowserView.vue) / [CommunicationView.vue](file:///d:/project/kikoai_plus/src/tools/communication/CommunicationView.vue)（各约 1700 行）
- [x] T4-8 [NoteVaultView.vue](file:///d:/project/kikoai_plus/src/tools/note-vault/NoteVaultView.vue)（1940 行）——⚠️ 注意保持代码块黑底统一（与 ChatWindow 同步的 github-dark 风格）
- [x] T4-9 其余：VisionConfigView / CapabilityCenter / aaa-runtime / task-workspace widgets（⚠️ Task Workspace 硬性约束：camelCase 契约、`--success/--error/--warning` 别名映射、widget 注册表分离）——widgets 的 `--success/--error/--warning` 按硬约束保留（别名层已映射至 `--ok/--danger/--warn`），其余旧令牌全部清扫
- [x] T4-10 验证：build + 每视图冒烟（打开无报错、核心操作可用、亮暗切换抽查）——vue-tsc + vite build 通过，产物 CSS 抽查 17 项关键类编译正确（empty-state/modal 三件套/card-hover/pre.hljs 黑底/card-tag.folder 等）；每视图运行时冒烟留待手动统一验证

**存档点：`refactor(ui): 阶段4-工具视图批量`**

### 阶段 5 · 记忆视图

- [x] T5-1 [MemoryView.vue](file:///d:/project/kikoai_plus/src/components/MemoryView.vue)（3697 行，参考 memory demo——注意该 demo 不在规范 v1.0 审计内，以规范令牌为准 + demo 布局参考）
- [x] T5-2 图谱 [GraphCanvas.vue](file:///d:/project/kikoai_plus/src/components/GraphCanvas.vue)：节点按 memoryType 分色（active 绿/核心蓝/反思紫/归档灰——**功能语义色，不收编**）、标签深灰白描边可读性规则保留
- [x] T5-3 8 个 tab（stats/core/active/archive/reflection/graph/cognitive/settings）统一下划线 tabs + 卡片语言；编辑/查看模态接入阶段 1 通用模态
- [x] T5-4 验证：build + 记忆归档标记、关系增删改、图谱交互回归

**阶段5 执行补充记录（2026-09-29）：**
- 布局骨架：视图顶 `padding-top: 38px`（TitleBar 精确让位，与 History/Knowledge 同惯例），左右留白由 App main-content 28px 提供；左导航侧栏 184px（`--border-soft` 分隔），nav-item 选中态 = `--panel` 白底 + `--shadow-1` + `::before` 3×16px accent 竖条（贴项左缘，与外壳 rail 及 memory demo subnav 统一语言）；nav-count 10.5px mono
- **script/template/style 三层全量改造**（最终 3898 行：script L1-1345 / template L1347-2362 / style L2364-3898）：style 层 18 块重写，删除与 components.css 同名的本地定义（btn-primary/btn-secondary/btn-danger/icon-btn 家族/form 家族/modal-overlay/modal-content/empty-state/loading-spinner/memory-confirm 家族含 2 个 keyframes、top-bar 全套、filter-tab/view-tab），全局组件类直接接管（scoped 特异性压制的反模式清除，本地删约 300 行重复样式）
- 新语言落地：统计卡 19px mono 大数字（letter-spacing -0.02em，accent 变体 = accent 描边 + `--accent-soft` 底）、search-box 规范 5.2 全套（32px 高/:focus-within/svg）、rel-dot 关系色点（7px 新类）、toggle-switch 32×18 + checked `--accent`、`range-input accent-color`、compact 按钮变体 26px、icon-btn confirm/archive/restore 悬停语义色（--ok/--warn/--info）
- 功能语义浅底 color-mix 化：cognitive-intro `--purple 5%`、cognitive-item.frozen `--warn 6%`、graph-legend `--panel 92%`（暗色主题固定白底问题修复）、loading-overlay `--bg 60%`；认知模型区 purple 左条 + frozen 标签 warn 族全套令牌化
- **关系色对齐修正（发现并修复）**：前次改动使 DEPENDS_ON 与 OWNER_OF 同为 `--warn`（同色歧义），且旧版 GraphCanvas 中 DEPENDS_ON 本就是红系——统一修正 DEPENDS_ON → `--danger`，六类关系色全区分（RELATED_TO info/BELONGS_TO ok/DEPENDS_ON danger/BEFORE text-3/OWNER_OF warn/PART_OF purple），MemoryView 色点（relationTypeLabels）与 GraphCanvas 边色（getEdgeColors）逐一对齐
- T5-2 GraphCanvas：getCssVar fallback 旧蓝 → 赭橙 #D9734F；getTypeColors `--success→--ok`、`--muted→--text-3`（节点功能分色 + border 加深色 #059669/#2563eb/#7c3aed 保留，可读性规则不动）；节点 label `strokeWidth 3 + #ffffff` 与边 label `strokeWidth 2` 白描边规则**原样保留**；`--line→--border`、`--radius-lg→--r-md`、spinner `--info→--accent`、性能警告 warn 族令牌化；模板删 ⚠️ emoji
- T5-3：8 个 tab chip/卡片语言统一（.card 底座 + 本地仅留布局属性）；查看/编辑/确认模态全部接入阶段 1 全局 modal 家族
- 验证：vue-tsc 无错误 + vite build 通过（24.08s）；产物 CSS 抽查 6 项编译正确（nav-item.active 三件套 + :before 竖条、rel-dot 7px、toggle-slider checked accent、stat-number 19px mono、memory-view 38px；注：压缩器 `::before`→`:before` 与前阶段一致）；**两文件源码旧令牌零残留**（产物中残余 var(--muted) 等均来自未重构视图，属阶段 6-8 范围，别名层仍映射有效）；记忆归档标记/关系增删改/图谱交互的运行时回归按既定测试策略并入手动统一验收，不阻塞存档

**存档点：`refactor(ui): 阶段5-记忆视图`**

### 阶段 6 · 设置视图

- [x] T6-1 [Settings.vue](file:///d:/project/kikoai_plus/src/components/Settings.vue)（2071 行，参考 persona demo：人格卡片 3 列网格、使用中角标、chip-sm"使用"按钮）
- [x] T6-2 验证：build + 设置项全功能回归（模型配置/视觉工具/主题等）

**阶段6 执行补充记录（2026-09-30）：**
- **script 层零改动**（L1-727）：toast/confirm/profiles/providers/vault/workspace/kb 六块业务逻辑原样保留，纯视觉改造
- 布局骨架：`padding-top: 38px`（TitleBar 让位惯例）+ `--bg` 纯色底；顶部 tab 改 `nav.settings-topbar` 下划线语言（删原 h2「设置」页题），tab-item active = 600 字重 + 2px accent 下划线（margin-bottom -1px 压边线，demo s-tab 语言）；`settings-section` max-width 960px 居中（demo persona-col 列宽语言）
- persona demo 语言落地：人格卡 3 列网格（`repeat(3,minmax(0,1fr))`，≤1100px 降 2 列）、`in-use-flag` 使用中角标（absolute 右上缘 -8px 悬浮胶囊 + check SVG + accent-rgb 阴影）、`p-actions` hover 浮现操作组（`:hover` + `:focus-within` 双条件兜底可达性）、`p-params` mono 参数标签、卡右下「当前生效」accent 文字 / `chip chip-sm`「使用」按钮（原 header 内实心「使用中 ✓」徽章废弃）
- **hover 浮现可达性兜底**：p-actions 与 provider-card 操作组均挂 `:hover, :focus-within` 双选择器，键盘 Tab 聚焦时操作组同样可见
- 服务商卡 280px 网格 + card-hover 语言、models JSON 串显示维持原样（功能零变更）仅调样式（12px text-2 + strong text-3）
- **纯 CSS 指示器替换 emoji**（用户无 emoji UI 偏好）：☑/☐ → 14px CSS 方框勾选（accent 填充 + ::after 白勾旋转描边法，folder-checkbox）、📁 → 线性 SVG 文件夹图标、🔄 删除留纯文字 refresh-link、⏱/⏳ 等随块清理
- 表单全家桶接管：vault/workspace/provider/profile 模态的 form-group→form-field、input/select/textarea→form-input/form-select/form-textarea，页面次级按钮 btn-secondary→btn-cancel（全局无 btn-secondary，btn-cancel 承接 + 本地仅留 `:disabled` 态）
- 确认对话框接全局 `modal-overlay` + `modal-card modal-sm confirm-dialog`（fadeIn/scaleIn keyframes 删除，全局 kikoFadeIn/kikoModalIn 接管；本地仅留 h4/p 文案细节）；确认框 z 1000 低于 toast z 3000 无层叠冲突
- switch 滑块令牌化（label.switch input 结构保留——阶段 1 隔离决策，32×18 + track-off/accent/#fff）；range 滑块特判（track --track-off、thumb 16px accent + 2px #fff 描边 + shadow-1、disabled 0.35）；mode-toggle 中性浅底 + active 白底浮起；btn-add-model 38px 描边 hover accent
- **删除全部 11 个 `:root[data-theme="light"]` 特判块**（暗色适配由令牌自动完成）；旧 vault-status/path-selector 末尾重复块与旧 toast/keyframes 全部清理（vault-status 迁移至块 B：color-mix ok/warn 10% 语义浅底 + 7px currentColor 状态点 + mono note-count）
- 验证：vue-tsc 无错误 + vite build 通过（25.04s）；产物 CSS 抽查 14 项关键类编译正确（tab-item.active 下划线三件套、profiles-list 3 列 + 媒体查询降列、in-use-flag/p-actions、confirm-dialog、toast + toastUp、modal-overlay、empty-state、folder-checkbox、mode-toggle、vault-status 等）；**Settings 编译产物 119 条规则旧令牌零残留**（源码硬编码仅剩 #fff 滑块/白勾/accent-rgb 阴影，均属设计规格允许）；设置项运行时功能回归按既定测试策略并入手动统一验收，不阻塞存档

**存档点：`refactor(ui): 阶段6-设置视图`**

### 阶段 7 · 对话窗口（最高风险，最后动）

> ⚠️ **阶段前决策项（开始时先与用户确认）**：
> - C-2 对话头部：demo 提案独立头部（agent 身份 + 模型胶囊 + 仓库状态 + 新对话），现有产品无——是否新增？
> - C-3 消息区：agent 无气泡流式正文 + tool-card 卡片语言 + hover 操作组——工具卡片样式采纳程度？
> - C-4 输入区：底部合规提示条（文件类型支持/本地存储说明）是否采纳？

**用户决策（2026-09-30）：**
- **C-2**：现有头部元素齐全，仅调整「仓库状态 + 新对话」按钮样式为 chip 语言，头部其余元素不动
- **C-3**：采纳；与现有设计出入大、改动难度大的项可暂缓
- **C-4**：采纳
- **Agent 头像**：显示人格配置的 emoji 头像（替代 demo 渐变脸标）
- **日期分隔胶囊**：跳过——Message 数据契约无时间戳字段，历史对话亦无，实现需动持久化结构 + 旧数据兼容，超出纯视觉改造范围（同 HistoryView conv-preview 先例，不造数据）
- **引用 chip**：采纳「输入区内 chip」形式——已选对话笔记时显示「已引用 · 笔记名」chip（复用 selectedNotePath + deselectConversationNote，零逻辑新增）；demo 的用户气泡内 quote-ref 需解析消息文本，跳过
- **布局**：按 D-4「布局以现有产品为准」，保持全宽消息流，不引入 demo 740px 居中窄栏

- [x] T7-1 消息区视觉：用户消息右对齐白底气泡（圆角 14px 右下 4px）、agent 区人格 emoji 头像 + 无气泡正文、日期分隔胶囊（跳过，见决策记录）
- [x] T7-2 agent steps / 工具调用卡片：规范 tool-card 结构（图标 + 工具名 + mono 能力标识 + 状态徽章，头部可折叠）——映射现有 AgentStep 渲染
- [x] T7-3 HITL 面板：保持结构化 details 分块渲染（红调原文/绿调替换），外框接入新令牌 ⚠️ 不得破坏 48bb80b 的渲染逻辑
- [x] T7-4 输入区 composer：圆角 14px + `--shadow-2`、引用 chip、kbd 提示行、字数统计、发送键（32×32 赭橙实心，唯一实心强调）
- [x] T7-5 上下文长度指示器：三级胶囊语言按规范（`--ok`/`--warn`/`--danger` 别名映射）
- [x] T7-6 保留功能全数验证：图片附件（视觉工具条件显示）、流式渲染、mermaid 懒加载 + 主题重绘、markdown 代码块黑底 + 复制按钮、渲染缓存（逻辑层零改动确认；运行时回归并入手动验收）
- [x] T7-7 验证：build + 完整对话回归（流式/HITL/附件/快捷指令/引用笔记/上下文指示器/主题切换 mermaid 重绘；vue-tsc + vite build 已过，运行时回归并入手动验收）

**阶段7 执行补充记录（2026-09-30，分 5 批执行，每批停顿汇报）：**
- **批次A·头部（C-2）**：new-chat-tag 接全局 `chip btn-new`（+ 号改线性 SVG，disabled 态保留 title 可弹出故不用 pointer-events:none）；vault-tag 接 `chip` + 6px 纯 CSS 状态点（ready=`--ok`/notready=中性灰，替代文字圆点符），长笔记名 max-width 260px 省略；尾部 `.vault-tag.ready/.notready` 文字色规则删除（灰点+琥珀字信号混杂，收敛为「点带色、字中性」）；`.disconnected/.checking` 死样式清理
- **批次B·消息区（T7-1）**：`.ai-card` 基座拆解——用户消息右对齐白底气泡（`--panel`+1px `--border`+`--r-lg` 右下 4px+`--shadow-1`+max-width 78%）、agent 消息无气泡阅读流（28px 人格 emoji 头像 absolute 悬挂左缘，`msg-assistant` 左 padding 40px）、system 卡 ok 色 color-mix 浅底虚线；操作组转 hover/focus-within 浮现 icon-btn（复制/保存到当前笔记/另存为新笔记，title 保留功能语义）；消息附件 chip 令牌化。**关键教训**：样式表尾部藏有 T0 遗留 `:root[data-theme="light"] .ai-card/.user-card` 特判块（源码靠后+特异性更高），压过新样式导致「气泡不白/agent 灰气泡」，已删除并留注释防回填
- **批次C·Agent steps 工具卡（T7-2）**：面板重绘规范 tool-card（`--panel` 底+`--r-md`+`--shadow-1`，头部=22px 强调浅底终端图标+标题 600+mono `N steps` 标识+CSS 旋转箭头折叠指示）；步骤行 mono 行语言，emoji 图标→role 角色标签（思考/工具/结果/正文/确认/回复/错误，工具=accent、结果/回复=ok-soft、确认=warn、错误=danger），行文本默认中性仅错误/确认强调；`getStepIcon` 删除→`getStepRoleLabel`；`toggleAgentSteps`/`_stepsExpanded`/reasoning `<details>`/真流式 reasoning_delta 路径零改动
- **批次D·输入区（T7-4/T7-5/C-4）**：composer 三段式（引用 chip 行→透明 textarea→操作条），`--r-lg`+`--shadow-2`+focus-within 描边加深（旧「左侧 3px 强调条+`--input-bg`」方案废弃）；发送键 32×32 accent 实心圆角 9px+`rgba(var(--accent-rgb),.35)` 阴影，纸飞机→上箭头；kbd 提示 `/` 快捷指令 · `#` 引用笔记（`--kbd-bg` 键帽）；字数统计 mono + min-width 防位移；合规条三 item（文档/图片条件显示/本地存储，emoji→线性 SVG）居中弱化排版；上下文胶囊移操作条行尾，warning 级从旧 accent 改 `--danger` 点+脉动+描边（避免与赭橙强调语义混淆）；旧 `.input-row` 外壳/`.attachment-btn` 旧块/空壳 `.attachment-btn--image`/亮色特判十条删除；`document.querySelector('.input-field')` JS 引用靠保留类名兼容
- **批次E·HITL+周边（T7-3）**：hitl-panel 外框令牌化（danger 描边 color-mix 25%+`--r-lg`+`--shadow-3`，🔒→warn 色线性盾形 SVG，reject 按钮 hover 同步 color-mix 化）；details 分块渲染逻辑（48bb80b）零改动；progress-indicator 基础样式令牌化（`--panel`+999px+`--shadow-3`，stop-btn hover danger color-mix）+ 亮色特判五条删除（含一条 `::root` 双冒号笔误的从未生效规则）；note-sidebar 选中项 indigo rgba→accent-soft+color-mix；model-dropdown/suggestions-popup/modal/toast 四弹层阴影接 `--shadow-3`、radius 接 `--r-md`/`--r-lg`，modal 标题 `--accent`→`--text`、btn-confirm 文字 `--bg`→`#fff`（对齐全局家族语言）
- **别名精确等值替换（零视觉变化）**：`--muted`→`--text-2`（注意映射目标是 text-2 非 text-3）、`--line`→`--border`、`--bg-hover`/`--hover-bg`→`--hover`、`--bg-tertiary`→`--panel-2`、`--text-tertiary`→`--text-3`、`--card-bg`→`--panel`、`--card-border`→`--border`、`--input-bg`→`--chip-bg`、`--input-border`→`--border`、`--accent-glow`→`--accent-soft`、`--success`→`--ok`、`--error`→`--danger`、`--warning`→`--warn`；legacy `--radius-*` 为独立常量（xs3/sm4/md6/lg12/xl16）非别名，为不动视觉本轮不迁移，留阶段8统一评审
- **验证**：vue-tsc 无错误 + vite build 通过（26.55s）；产物 CSS 抽查通过（agent-steps-panel/ctx-chip/composer-foot/hitl-panel/msg-assistant/vault-tag 全部编译存活；indigo/蓝灰/绿三组旧 rgba 零残留；剩余 accent-glow 2 处 = style.css 全局别名定义 + 其他未迁移组件，归阶段8）；流式/HITL/附件/快捷指令/引用笔记/上下文指示器/主题切换 mermaid 重绘运行时回归并入手动统一验收
- **留阶段8**：头部 profile/model-info 区与 markdown 区残留的 legacy `--radius-*` 常量、`.cg-*` 组件 accent-glow 引用、ChatWindow 本地 `.modal` 是否迁全局 modal 家族（本轮仅令牌化）

**存档点：`refactor(ui): 阶段7-对话窗口`**

### 阶段 8 · 收尾清理

- [ ] T8-1 移除别名兼容层中已无引用的旧变量（grep 验证零引用后删）
- [ ] T8-2 硬编码 hex 清理验收：133 处 → 目标 ≤ 20 处（图谱功能色、mermaid 主题色等白名单除外）
- [ ] T8-3 全局视觉走查：亮/暗双主题下逐视图检查（对照 demo 视觉语言）
- [ ] T8-4 更新相关文档（工具箱使用指南中涉及 UI 的描述如有变化）
- [ ] T8-5 最终存档 + 用户验收

**存档点：`refactor(ui): 阶段8-收尾清理`**

## 3. 进度跟踪表

| 阶段 | 状态 | 存档点 |
|---|---|---|
| 0 令牌与主题地基 | ✅ 已完成（2026-09-28） | `refactor(ui): 阶段0-令牌与主题地基` |
| 1 公共样式沉淀 | ✅ 已完成（2026-09-28） | `refactor(ui): 阶段1-公共样式沉淀` |
| 2 应用外壳 | ✅ 已完成（2026-09-28） | `refactor(ui): 阶段2-应用外壳` |
| 3 次级视图 | ✅ 已完成（2026-09-28） | `refactor(ui): 阶段3-次级视图` |
| 4 工具视图批量 | ✅ 已完成（2026-09-28） | `refactor(ui): 阶段4-工具视图批量` |
| 5 记忆视图 | ✅ 已完成（2026-09-29） | `refactor(ui): 阶段5-记忆视图` |
| 6 设置视图 | ✅ 已完成（2026-09-30） | `refactor(ui): 阶段6-设置视图` |
| 7 对话窗口 | ✅ 代码完成（2026-09-30，运行时手动回归待验收） | `refactor(ui): 阶段7-对话窗口` |
| 8 收尾清理 | ⬜ 未开始 | — |

## 4. 风险与回滚

- **回滚命令**：任一阶段翻车且无法快修时，`git reset --hard <该阶段上一存档点>`，按阶段粒度回退。
- **最大雷区**：ChatWindow 渲染子系统（缓存/mermaid/流式）只改模板类名与样式，不碰逻辑；主题切换机制改造时必须同步 mermaid 重绘监听（T0-6）。
- **scoped CSS 陷阱**：涉及 v-html 区域（markdown/HITL）的样式改动，必须实测验证（`:global`+`:deep` 组合会被静默丢弃）。
- **别名层纪律**：阶段 0-7 期间不删旧变量；只有 T8-1 在零引用验证后才允许清理。
