# 前端 UI 重构 · 现状分析报告

> 生成日期：2026-09-28 ｜ 基线存档点：`67c3165`（重构前快照）
> 分析范围：`src/` 渲染进程全部代码 + `前端UI重构设计及参考/` 设计规范与 demo
> 定位：本文档是《实施方案》的前置输入，只陈述事实与差距，不做实施决策

---

## 1. 执行摘要

- 前端共约 **100 个 Vue/TS 源文件、3 万+ 行**，其中 **2 个 4000 行级巨型组件**（ChatWindow 3973 行、MemoryView 3697 行）是重构最大风险区。
- 现有令牌体系**基础良好但不完整**：间距、圆角、字号、z-index 尺度齐全（前次重构成果），但**缺字体令牌、缺阴影令牌**，且色彩命名与目标规范不一致（`--muted` vs `--text-2`、`--success` vs `--ok`）。
- **133 处硬编码 hex 颜色**散布在 29 个组件文件中；**31 处 Teleport 模态**在 15 个文件中各自实现——两者是本次重构要消化的主要技术债。
- 现有产品为**暗色优先**（`.light-theme` class 覆盖式切换）；目标规范为**亮色优先**（`[data-theme="dark"]` 属性切换）——主题机制方向相反，且强调色系完全不同（灰褐 `#8c7b67` → 赭橙 `#D9734F`）。
- Demo 中**不含**多个现有产品功能（HITL 面板、上下文指示器、图片附件、视觉工具、表情系统等），全部默认保留，demo 仅作视觉语言参考。

---

## 2. 现有架构总览

### 2.1 应用外壳与视图切换

- [App.vue](file:///d:/project/kikoai_plus/src/App.vue)（210 行）组织三段式外壳：`TitleBar` + `Sidebar` + `main-content`。
- 视图切换由 `activePage` 状态驱动：核心页面（chat / history / knowledge / settings / user）+ 助工具视图（动态注册）。
- 主内容区宽度由 `margin-left` + `sidebar-expanded` 类联动侧栏展开状态控制。

### 2.2 工具注册机制（重构必须完整保留的架构）

```
src/toolbox/register.ts        → registerAllTools() 注册入口
src/toolbox/ToolboxStore.ts    → enabledTools / sidebarEntries getter
src/toolbox/types.ts           → SidebarEntry { id, icon, label, order, badge, component }
```

侧栏菜单 = 静态核心项（computed `coreMenuItems`）+ 动态扩展项（`toolboxStore.sidebarEntries`，按启用状态与 Premium 状态过滤）。**这是扩展工具生态的骨架，任何 UI 改造不得破坏此契约。**

### 2.3 现有侧栏形态

[Sidebar.vue](file:///d:/project/kikoai_plus/src/components/Sidebar.vue)（590 行）当前为**可收缩图标栏（rail 式）**：

- 默认收缩（`expanded: false` prop），点击展开
- 核心菜单 5 项：聊天 / 历史 / 知识 / 设置 / Premium（lucide-vue-next 图标）
- 扩展工具区带**溢出检测**（滚动渐隐遮罩 + `MoreHorizontal` 弹出层）
- 内嵌**表情帧动画引擎**（`expressionStore`，颜文字帧序列如 `( •ᴗ• )`）——产品特有功能，demo 未包含
- 主题切换按钮：`documentElement.classList` 增删 `light-theme` + `localStorage['theme']`

---

## 3. 组件规模清单

### 3.1 规模 Top 10

| 组件 | 行数 | 职责 |
|---|---|---|
| [ChatWindow.vue](file:///d:/project/kikoai_plus/src/components/ChatWindow.vue) | 3973 | 对话主界面（重构核心对象） |
| [MemoryView.vue](file:///d:/project/kikoai_plus/src/components/MemoryView.vue) | 3697 | 记忆管理，8 个 tab |
| [Settings.vue](file:///d:/project/kikoai_plus/src/components/Settings.vue) | 2071 | 设置页 |
| [NoteVaultView.vue](file:///d:/project/kikoai_plus/src/tools/note-vault/NoteVaultView.vue) | 1940 | 笔记仓库 |
| [CommunicationView.vue](file:///d:/project/kikoai_plus/src/tools/communication/CommunicationView.vue) | 1694 | 通信模块 |
| [BrowserView.vue](file:///d:/project/kikoai_plus/src/tools/browser/BrowserView.vue) | 1692 | 浏览器 |
| [HeartbeatView.vue](file:///d:/project/kikoai_plus/src/tools/heartbeat/HeartbeatView.vue) | 1681 | 心跳 |
| [KnowledgeView.vue](file:///d:/project/kikoai_plus/src/components/KnowledgeView.vue) | 1543 | 知识库 |
| [TaskWorkbench.vue](file:///d:/project/kikoai_plus/src/components/task-workspace/TaskWorkbench.vue) | 1500 | 任务工作台 |
| [SchedulerView.vue](file:///d:/project/kikoai_plus/src/tools/scheduler/SchedulerView.vue) | 1142 | 日程 |

### 3.2 ChatWindow 功能分区（3973 行解剖）

| 分区 | 位置 | 内容 |
|---|---|---|
| 核心类型定义 | L1-220 | HITL / Message / Attachment / AgentStep |
| 渲染缓存 | L247-313 | 历史消息 markdown 渲染缓存、HITL 详情块缓存、缓存清理 |
| 流式渲染子系统 | L315-405 | chunk 合并、mermaid 懒加载渲染、主题切换重绘 |
| HITL 交互 + 容量指示 | L503-552 | 等待/响应 HITL、字符统计、三级上下文胶囊 |
| 附件处理 | L807-1009 | 文件选择/解析/移除、图片 base64、客户端压缩 |
| 主进程事件调度 | L1206-1364 | llm-chunk / agent-status / onDone / HITL 请求响应 / 工具进度 / 安全超时 |
| 样式段 | L2620 起（约 1350 行） | 消息列表、ai/user/system 卡片、agent steps、`:deep()` markdown 样式 |

### 3.3 MemoryView 结构（3697 行）

8 个 tab：stats / core / active / archive / reflection / graph / cognitive / settings，含关系图谱（GraphCanvas）数据准备、编辑记忆 modal、来源记忆查看 modal、认知模型设置等多个内嵌面板。

---

## 4. 现有设计令牌体系

[style.css](file:///d:/project/kikoai_plus/src/style.css)（192 行），**暗色为默认根**，亮色通过 `:root.light-theme` 覆盖：

| 类别 | 现有令牌 | 说明 |
|---|---|---|
| 表面 | `--bg` `--panel` `--soft` `--line` | 暗 `#111315/#17191c/#1f2226`；亮 `#f3efe7/#fff/#ece7df` |
| 文字 | `--text` `--muted` `--secondary` | 两档灰度 + 主文字 |
| 强调 | `--accent` `--accent-glow` `--accent-hover` | 暗 `#d6d0c4`、亮 `#8c7b67`（灰褐系） |
| 语义色 | `--success` `--warning` `--error` `--info` `--purple` | 各带 `-bg/-border/-text` 透明叠加变体 |
| 容器 | `--card-bg` `--input-bg` `--modal-bg` `--toast-bg` `--chip-bg` 等 | 多为 rgba 透明白/黑叠加 |
| 间距 | `--space-1` ~ `--space-12`（10 档） | ✅ 良好基础 |
| 圆角 | `--radius-xs` ~ `--radius-full`（8 档） | ✅ 良好基础 |
| 字号 | `--fs-xs` ~ `--fs-3xl`（8 档） | ✅ 良好基础 |
| 层级 | `--z-base` ~ `--z-max`（9 档） | ✅ 良好基础 |
| 字体 | **无令牌** | body 直接写系统字体栈，无 `--sans`/`--mono` 双轨 |
| 阴影 | **无令牌** | 散落各组件 |

**主题机制**：`documentElement.classList` 切换 `light-theme`；`localStorage['theme']` 持久化；body 用 radial-gradient 双层背景。

---

## 5. 样式痛点（量化）

| 痛点 | 量化数据 | 影响 |
|---|---|---|
| 硬编码 hex 颜色 | **133 处 / 29 文件**（components 67、tools 61、其余 5） | 主题适配不可控，换色需逐处排查 |
| Teleport 模态重复实现 | **31 处 / 15 文件** | 每个视图自建 modal 样式，视觉语言漂移的最大来源 |
| 滚动条样式重复 | 9 处 / 3 文件 | ChatWindow(6) / Sidebar(1) / NoteVault(2) 各自实现 |
| markdown-body 样式重复 | ChatWindow + BrowserView 各自维护 | 代码块风格统一曾靠手工同步 |
| 巨型组件 | 2 个 ≈4000 行 + 5 个 ≈1700 行 | 单文件改动风险高，样式重构触及面大 |

---

## 6. 目标设计语言摘要（来自设计规范 v1.0）

> 来源：[kiko-ui-design-spec.html](file:///d:/project/kikoai_plus/前端UI重构设计及参考/kiko-ui-design-spec.html)，2026-09-24 定稿，基于 6 份 demo 源码提炼（**注意：memory demo 为规范审计后补做，不在 v1.0 覆盖内**）

**六条设计原则**：

1. **暖调纸感**——中性色全部带暖倾向（底 `#FBFAF8`、字 `#1C1B18`），规避冷灰工业感
2. **单一强调色，克制使用**——赭橙 `#D9734F`，每屏至多一处实心强调
3. **语义色收编**——仅 `--ok` 绿 / `--warn` 琥珀 / `--danger` 红三种
4. **统一 Chip 容器语言**——页头控件全部同高同圆角同描边，语义靠内容表达
5. **渐进式披露**——次级操作 `opacity:0`，hover 浮现
6. **数据双轨排版**——路径/数字/时间戳/参数一律 `--mono` 等宽

**关键机制规范**：

- 令牌挂载：`:root`（亮色默认）+ `[data-theme="dark"]` 属性覆盖
- 字体：`--sans`（Inter 栈）/ `--mono`（SF Mono 栈）双令牌
- 圆角：`--r-sm 6px / --r-md 10px / --r-lg 14px`；阴影 `--shadow-1/2` 极轻抬升，层级主要靠 1px 描边
- 布局：titlebar 38px + sidebar 224px 固定文字栏 + main padding 28px；内容栏宽 740（对话）/ 820（历史）/ 960（管理页）
- 动效：≤.18s、只动 transform/opacity/颜色、无弹跳
- 主题：`data-theme` 属性 + `localStorage['kiko-theme']` + `prefers-color-scheme` 兜底
- 图标：线性 SVG `stroke:currentColor`，`·‿·` 颜文字作品牌脸标

**组件家族**：chip（含 active/on-state/paused-state/chip-sm 变体）、btn-primary、icon-btn（danger 变体）、switch/switch-sm、search-box（kbd 提示）、nav-item（选中 = 白底 + shadow-1 + 3px 强调竖条）、s-tab 下划线 tabs、卡片（hover 描边加深 / 选中 accent 描边 + 暖底）、status-pill、role 角色标签、tool-card（工具调用卡片）、消息气泡（用户右对齐白底 / agent 无气泡流式正文）、空状态（`·︿·` 脸标）、批量浮条（深色反转）、spin/pulse 指示器。

---

## 7. 差距分析：现状 vs 目标

### 7.1 令牌命名映射

| 现有 | 目标（规范） | 迁移性质 |
|---|---|---|
| `--bg/--panel` | `--bg/--panel/--panel-2/--sidebar` | 值变 + 目标拆分更细 |
| `--line` | `--border/--border-soft` | 更名 + 拆分强弱两档 |
| `--text/--muted/--secondary` | `--text/--text-2/--text-3` | 更名（`--secondary` 与 `--text-3` 语义需对齐） |
| `--accent` 灰褐系 | `--accent` 赭橙系 + `--accent-soft` | 值大变 + 新增浅底变体 |
| `--success/--warning/--error` | `--ok/--warn/--danger` | 更名 + 各配 `-soft` 浅底 |
| `--info` | **无对应** | 目标语义色只收编 3 种，info 去向待决策 |
| `--purple` | **无对应** | 图谱节点等用途，去向待决策 |
| `--space-*` `--z-*` `--fs-*` | 规范未定义 | ✅ 现有优势，保留并入新体系 |
| `--radius-*`（8 档） | `--r-sm/md/lg`（3 档） | 命名不同 + 档位归并策略待定 |
| （无） | `--sans/--mono` | 新增字体双轨 |
| （无） | `--shadow-1/2` | 新增阴影令牌 |

### 7.2 机制差异

| 维度 | 现有 | 目标 | 差距等级 |
|---|---|---|---|
| 主题默认 | 暗色优先 | 亮色优先（暖纸底） | ⚠️ 高——方向相反 |
| 切换机制 | `.light-theme` class | `[data-theme]` 属性 | 中——全局统一改动点 |
| 持久化键 | `localStorage['theme']` | `localStorage['kiko-theme']` | 低 |
| 系统偏好兜底 | 无 | `prefers-color-scheme` | 低——增强项 |
| 侧栏形态 | 可收缩图标 rail | 固定 224px 文字分组栏 | ⚠️ 高——交互模式差异 |
| 字体 | 系统栈单轨 | sans/mono 双轨 | 中 |
| 背景 | radial-gradient 双层 | 纯色 `--bg` | 低 |

---

## 8. Demo 与现有产品的出入点（需用户决策）

> 用户已明确：**demo 仅供参考（样式与整体性设计建议），不照搬布局**。以下出入点在方案设计前需要逐一拍板。

| # | 出入点 | demo 提案 | 现有产品 | 冲突性质 |
|---|---|---|---|---|
| C-1 | 侧栏形态 | 固定 224px，文字常显，三分组（对话/知识/工具）+ foot | 可收缩 rail，图标为主，核心+动态扩展 | 布局冲突 |
| C-2 | 对话窗口头部 | agent 身份区 + 模型胶囊 + 仓库状态 + 新对话 | 无独立头部（功能在侧栏/输入区） | 布局冲突（用户已预警） |
| C-3 | 消息区 | 用户白底气泡 / agent 无气泡 + 工具卡片 + hover 操作组 | 现有消息卡片体系 + agent steps + HITL 面板 | 需逐功能对齐 |
| C-4 | 输入区 | 引用 chip + 附件/引用按钮 + kbd 提示 + 字数统计 + 底部合规条 | 现有输入区含视觉工具图片上传、上下文指示器、快捷提示 | 功能超集——demo 没画的必须保留 |
| C-5 | 现有独有功能 | demo 未包含 | HITL 面板、上下文长度指示器、图片附件、视觉工具、表情系统、mermaid、任务空间 widgets | **全部默认保留** |

---

## 9. 风险区域标注（改造时的雷区）

1. **ChatWindow 渲染子系统**（L247-405）：markdown 渲染缓存、mermaid 懒加载、主题切换重绘——近期刚优化过（存档点 `7066f3a`），重构样式时不得破坏逻辑。
2. **scoped CSS 的 `:deep()` 陷阱**：`:global()` 与 `:deep()` 组合写法会被编译器静默丢弃（经验教训在案），涉及 v-html 渲染区域的样式必须实测验证。
3. **HITL 面板结构化渲染**（存档点 `48bb80b`）：details 分块 + 红/绿调 markdown 渲染，改造时保持数据结构。
4. **代码块黑底统一**：ChatWindow 与 NoteVault 的 github-dark 风格刚统一，两处需同步改。
5. **Task Workspace widgets**：数据契约 camelCase、`--success/--error/--warning` 语义色依赖（硬性约束在案），样式令牌更名时需同步映射。
6. **MemoryView 后端约束**：memory_relations 归档标记、图谱节点配色按 memoryType 分色（active 绿/核心蓝/反思紫/归档灰）——这些配色是功能语义，不能被"语义色收编"误伤。
7. **视觉工具配置页**：vision_config 独立表 + AES-256-CBC 加密，纯 UI 改造不触碰。

---

## 10. 重构策略方向（初步，供方案设计参考）

1. **令牌先行 + 别名兼容**：新建目标令牌层（spec 命名），同时保留现有令牌名作为别名指向新值——133 处旧引用与 29 个文件可以渐进迁移，避免一次性全量替换。
2. **机制切换一次完成**：主题机制（class → data-theme + 亮色默认）是全局性改动，应在阶段 0 一次性统一，不宜分批。
3. **公共组件沉淀**：模态（Teleport 31 处）、滚动条、空状态、chip 家族沉淀为共享样式/组件，先于各视图改造落地。
4. **外壳先于内容**：TitleBar → Sidebar → App 布局先行，再逐视图改造（ChatWindow 最后，风险最高）。
5. **每阶段 git 存档 + 构建验证**：`npm run build` 通过 + 手动视觉检查双门槛。

> 具体阶段划分、顺序、验证清单见下一步的《前端UI重构-实施方案.md》（待本报告确认后编写）。

---

## 附：分析数据来源

- 代码结构：`src/` 全量文件行数扫描（git 基线 `67c3165`）
- 令牌体系：[style.css](file:///d:/project/kikoai_plus/src/style.css) 全文精读
- 硬编码统计：`#[0-9a-fA-F]{3,8}` 正则扫描 src/components、src/tools、src/aaa-runtime、src/widgets
- 重复度：`::-webkit-scrollbar`、`.markdown-body`、`Teleport` 正则扫描
- 组件内部结构：ChatWindow / MemoryView / Sidebar / App / style.css / toolbox 注册链路精读
- 目标设计语言：[kiko-ui-design-spec.html](file:///d:/project/kikoai_plus/前端UI重构设计及参考/kiko-ui-design-spec.html) 全文精读 + [kiko-agent-ui-demo.html](file:///d:/project/kikoai_plus/前端UI重构设计及参考/kiko-agent-ui-demo.html) 结构核对
