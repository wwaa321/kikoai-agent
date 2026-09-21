# Task Workspace 任务导出方案设计（HTML 自包含单文件）

> 版本: v1.0
> 日期: 2026-07-29
> 设计原则: 低侵入 · 复用优先 · 单文件自包含 · 零新依赖
> 上游约束: [live-app-design.md](file:///d:/project/kikoai_plus/docs/live-app-design.md)
> 复用基础: [design-workspace-file-saver.md](file:///d:/project/kikoai_plus/docs/design-workspace-file-saver.md)（workspace-service 文件保存能力）

---

## 一、需求与目标

### 1.1 需求

用户在 Task Workspace 完成一个任务后，希望将任务成果（Task + State + Frame 序列）导出到外部使用：归档、分享、二次编辑、打印留存。

### 1.2 目标

- 导出为**单个自包含 HTML 文件**，双击即可在浏览器打开
- 保留任务结构、状态面板、所有帧的布局与样式
- 复用现有 `workspace-service.saveFile` 落地，不引入新依赖
- 不破坏 Task Workspace 现有架构，纯新增模块

### 1.3 非目标

- 不开发 PDF 导出（用户可从 HTML 浏览器 `Ctrl+P → 另存为 PDF` 自行完成）
- 不开发图片导出（多帧拼接性价比低）
- 不做导入功能（JSON 数据快照预留，见第十四章决策记录）

---

## 二、现有能力盘点

### 2.1 数据层（已就绪）

| 数据 | 来源 | 说明 |
|---|---|---|
| Task | `taskManager.getTask(taskId)` | 标题/描述/状态/帧数/时间 |
| TaskState | `stateManager.getState(taskId)` | 已完成/当前阶段/待完成/摘要 |
| Frame[] | `frameManager.getFrames(taskId)` | 帧序列（含 widgets/actions/agentNote） |

> 三层数据均已有 IPC 暴露（`task-workspace:get-task` / `get-state` / `get-frames`），导出器可直接在主进程复用 manager 方法，无需新增查询逻辑。

### 2.2 文件保存（已就绪，关键复用）

[workspace-service.ts#L138](file:///d:/project/kikoai_plus/electron/workspace-service.ts#L138) `saveFile(filename, data: Buffer, subdir?)`：

- 已实现文件名 sanitize、同名冲突自动追加序号、子目录策略
- 已有 `dialog.showSaveDialog` 使用先例（[aaa-runtime/index.ts#L879](file:///d:/project/kikoai_plus/electron/aaa-runtime/index.ts#L879)、[capability-handlers.ts#L115](file:///d:/project/kikoai_plus/electron/extension-tools/capability-handlers.ts#L115)）

**结论：导出文件的"落地"环节零开发成本。**

### 2.3 Markdown 渲染（已就绪）

`markdown-it` 已安装（[package.json](file:///d:/project/kikoai_plus/package.json)），[MarkdownText.vue#L27](file:///d:/project/kikoai_plus/src/components/task-workspace/widgets/MarkdownText.vue#L27) 已有模块级单例配置（`html: false, linkify: true, typographer: true`），导出器可直接复用相同配置。

### 2.4 IPC 注册模式

[index.ts#L56](file:///d:/project/kikoai_plus/electron/task-workspace/index.ts#L56) `registerIpcHandlers(db)` 集中注册所有 `task-workspace:*` handler，preload 在 [preload.ts#L794](file:///d:/project/kikoai_plus/electron/preload.ts#L794) `taskWorkspace` 命名空间统一桥接。

### 2.5 无现成能力（需新建）

- 无 HTML 文档组装器
- 无 `printToPDF` / `capturePage` 使用先例（本方案也不依赖它们）

---

## 三、格式选型论证

| 格式 | 开发成本 | 侵入性 | 表达力 | 结论 |
|---|---|---|---|---|
| **HTML 自包含** | **中低** | **低** | **高** | **✅ 采用** |
| PDF | 中高 | 中 | 高 | ❌ 用户可从 HTML 自行打印 |
| 图片 PNG | 中 | 低-中 | 中 | ❌ 多帧拼接性价比低 |
| Markdown | 低 | 极低 | 低 | ❌ 图表/复杂表格信息丢失 |
| JSON | 极低 | 零 | 数据完整不可视 | ⚠️ 附带提供（数据备份） |

**选 HTML 的核心理由**：

1. 8 种 Widget 中 6 种为纯 DOM，转 HTML 简单
2. 2 种 Canvas Widget（DataChart/Diagram）可通过"内联库 + 数据驱动"保留渲染，无需截图
3. 完全复用 `workspace.saveFile` + `markdown-it`，零新依赖
4. 单文件自包含，用户体验闭环；PDF/打印由用户从 HTML 自行完成

---

## 四、总体架构

```
┌──────────────────────────────────────────────────────┐
│ 渲染进程（TaskWorkbench.vue）                         │
│  ┌──────────────────────────────────────────────┐    │
│  │ [导出任务] 按钮 → window.electron.taskWorkspace│    │
│  │                     .exportTask(taskId)       │    │
│  └──────────────────────────────────────────────┘    │
└──────────────────┬───────────────────────────────────┘
                   │ IPC: task-workspace:export-task
┌──────────────────▼───────────────────────────────────┐
│ 主进程（task-workspace/index.ts）                     │
│  ┌──────────────────────────────────────────────┐    │
│  │ 1. taskManager.getTask / stateManager.getState│    │
│  │    / frameManager.getFrames  拉取三层数据      │    │
│  │ 2. dialog.showSaveDialog 选择保存路径          │    │
│  │ 3. frame-exporter.buildHtml(task,state,frames)│    │
│  │ 4. workspace.saveFile(name, Buffer) 落地       │    │
│  └──────────────────────────────────────────────┘    │
│  ┌──────────────────────────────────────────────┐    │
│  │ frame-exporter.ts ← 新增                       │    │
│  │   · buildHtml()  组装完整 HTML 文档字符串       │    │
│  │   · renderWidget() 8 种 Widget → HTML          │    │
│  │   · buildStyles()  主题样式内联                 │    │
│  └──────────────────────────────────────────────┘    │
└──────────────────────────────────────────────────────┘
```

**关键决策**：导出器运行在**主进程**，纯字符串拼装生成 HTML，不依赖渲染进程的 Vue 组件实例。Canvas Widget 通过"内联库 + 数据驱动"在浏览器打开时渲染（见第六章）。

---

## 五、数据契约（8 种 Widget 的 HTML 渲染规则）

导出器为每种 Widget 实现一个 `renderXxx(data)` 函数，输入为 `widget.data`，输出为 HTML 字符串。

### 5.1 纯 DOM Widget（6 种，简单）

| Widget | 数据契约 | HTML 渲染规则 |
|---|---|---|
| **DataTable** | `{ columns: string[], rows: any[][], cellRenderers?: Record<number, 'text'\|'emoji'\|'image'\|'link'\|'currency'> }` | `<table>` + 表头 + 行；`image` 列渲染 `<img>`，`link` 列渲染 `<a target="_blank">`，`currency` 列加 `¥` 前缀 |
| **MetricCard** | `{ metrics: Array<{label, value, unit?, icon?, trend?: 'up'\|'down'\|'flat', trendValue?}>, columns? }` | CSS Grid 卡片；`trend=up` 绿色 ↑，`down` 红色 ↓，`flat` 灰色 → |
| **MarkdownText** | `{ content: string, mode?: 'full'\|'preview' }` | 复用 `markdown-it`（`html:false, linkify:true`）转 HTML；`preview` 模式截前 200 字符 |
| **InfoCard** | `{ title, icon?, content(markdown), attributes?: Array<{label,value}>, cover? }` | 卡片：标题行 + 可选封面图 + markdown 内容 + 属性键值表 |
| **TimelineView** | `{ events: Array<{time, title, desc?, icon?}>, direction?: 'vertical'\|'horizontal' }` | 垂直/横向时间线；每节点圆点（或 icon）+ 连接线 |
| **ComparisonGrid** | `{ items: Array<{name, image?, highlight?, specs: Record<string,string>}> }` | `<table>`：列=对比项，行=specs key 并集；`highlight` 列加边框 |

### 5.2 Canvas Widget（2 种，见第六章）

| Widget | 数据契约 | 处理方式 |
|---|---|---|
| **DataChart** | `{ type, xLabels?, series, xLabel?, yLabel?, horizontal?, stacked?, legend?, indicators? }`（ChartData 契约） | 内联 echarts 库 + 数据，浏览器打开时渲染 |
| **Diagram** | `{ layout: 'mindmap'\|'flowchart', direction?, nodes: Array<{id,label,group?}>, edges: Array<{from,to,label?}> }` | 内联 vis-network 库 + 数据，浏览器打开时渲染 |

### 5.3 未知 Widget 类型

渲染为占位提示框（沿用 [FrameRenderer.vue#L107](file:///d:/project/kikoai_plus/src/components/task-workspace/FrameRenderer.vue#L107) 的设计）：`未知 Widget 类型：{type}`，确保导出不崩溃。

---

## 六、Canvas Widget 静态化策略（核心技术决策）

### 6.1 问题背景

DataChart 基于 ECharts Canvas（[BaseChart.vue#L53](file:///d:/project/kikoai_plus/src/shared/charts/BaseChart.vue#L53)），Diagram 基于 vis-network Canvas（[Diagram.vue#L51](file:///d:/project/kikoai_plus/src/components/task-workspace/widgets/Diagram.vue#L51)）。两者实例均为组件内局部变量，**未通过 defineExpose 暴露**。

更关键的约束：TaskWorkbench 一次只渲染当前帧（`currentFrame`），导出多帧时 DOM 中只有当前帧的 canvas，无法直接截图所有帧。

### 6.2 三种策略对比

| 策略 | 实现 | 文件大小 | 交互保留 | 离线可用 | 实现复杂度 |
|---|---|---|---|---|---|
| **A. 内联库 + 数据驱动**（推荐） | HTML 内联 echarts/vis-network 库 + widget.data，浏览器打开时实时渲染 | 大（~1.5-2MB） | ✅ 完整保留 | ✅ | 低 |
| B. 转静态 PNG | 渲染进程离屏渲染每个图表 → `getDataURL()`/`toDataURL()` → base64 内联 | 小 | ❌ 丢失 | ✅ | 高 |
| C. CDN 引用 + 数据驱动 | HTML 通过 `<script src="cdn">` 引用库 | 小 | ✅ | ❌ 离线不可用 | 低 |

### 6.3 推荐：策略 A（内联库 + 数据驱动）

**理由**：

1. **实现最简**：导出器只需把 `widget.data` 序列化为 JSON 内联到 HTML，配合一段初始化 JS，无需截图逻辑
2. **体验最佳**：图表保留缩放/悬浮等交互，远胜静态图
3. **离线可用**：单文件自包含，不依赖网络
4. **避开核心约束**：不依赖当前帧是否渲染、不需要改 Widget 组件暴露实例、无需离屏渲染协调

**代价**：HTML 文件约 1.5-2MB（echarts 按需构建约 600KB-1MB，vis-network 约 500KB）。桌面应用导出场景可接受。

### 6.4 库内联实现方式

主进程构建时读取 `node_modules` 下已安装的库文件，内联为 `<script>` 标签：

```typescript
// frame-exporter.ts（示意）
import * as fs from 'fs';
import * as path from 'path';

/** 读取并内联 JS 库为 <script> 标签 */
function inlineLib(libPath: string): string {
  const abs = path.resolve(__dirname, libPath);
  const code = fs.readFileSync(abs, 'utf-8');
  return `<script>${code}</script>`;
}
```

**库文件选择**：
- ECharts：从 `node_modules/echarts/dist/echarts.min.js` 读取（完整版，确保 6 种图表类型都可用；若需精简可按需构建）
- vis-network：从 `node_modules/vis-network/standalone/umd/vis-network.min.js` 读取（standalone 包含 vis-data）

### 6.5 浏览器端渲染初始化

HTML 末尾追加一段初始化脚本，遍历所有 `[data-widget="DataChart"]` 和 `[data-widget="Diagram"]` 容器，用内联库渲染：

```javascript
// 内联到 HTML 末尾的初始化脚本（示意）
document.querySelectorAll('[data-widget="DataChart"]').forEach(el => {
  const data = JSON.parse(el.getAttribute('data-chart-data'));
  echarts.init(el).setOption(buildEChartsOption(data));
});
document.querySelectorAll('[data-widget="Diagram"]').forEach(el => {
  const data = JSON.parse(el.getAttribute('data-diagram-data'));
  new vis.Network(el, { nodes: new vis.DataSet(data.nodes), edges: new vis.DataSet(data.edges) }, buildVisOptions(data));
});
```

> `buildEChartsOption` / `buildVisOptions` 需内联到 HTML（可从现有 [chart-options-builder.ts](file:///d:/project/kikoai_plus/src/shared/charts/chart-options-builder.ts) 和 [Diagram.vue#L78](file:///d:/project/kikoai_plus/src/components/task-workspace/widgets/Diagram.vue#L78) `buildOptions` 提取纯函数版本）。

### 6.6 主题色处理

现有 BaseChart 通过 `getComputedStyle` 读取 CSS 变量（[BaseChart.vue#L65](file:///d:/project/kikoai_plus/src/shared/charts/BaseChart.vue#L65)）。导出 HTML 中主题色已硬编码为 CSS 变量，初始化脚本可直接读取同一套变量，保持一致。

---

## 七、HTML 文档结构设计

```
┌─────────────────────────────────────────────────┐
│ <!DOCTYPE html>                                 │
│ <html><head>                                    │
│   <meta charset="utf-8">                        │
│   <title>{任务标题} — Task Workspace 导出</title>│
│   <style>{内联主题样式}</style>                  │
│   <script>{内联 echarts.min.js}</script>         │
│   <script>{内联 vis-network.min.js}</script>     │
│   <script>{内联 option 构建函数}</script>        │
│ </head><body>                                   │
│   <header>                                      │
│     <h1>{任务标题}</h1>                          │
│     <p>{任务描述}</p>                            │
│     <div class="meta">{状态} · {帧数} · {时间}</div>│
│   </header>                                     │
│   <section class="state-panel">                 │
│     {已完成 / 当前阶段 / 待完成 / 摘要}           │
│   </section>                                    │
│   <main>                                        │
│     <article class="frame" id="frame-{i}">      │ ← 每帧一个锚点
│       <header>{icon} {title} {重构标记}</header> │
│       <div class="widgets">{12栅格}</div>        │
│       <div class="agent-note">{agentNote}</div> │
│       <nav class="frame-toc">第 i/N 帧</nav>    │
│     </article>                                  │
│     ...                                         │
│   </main>                                       │
│   <footer>由 KikoAI Task Workspace 导出 · {时间}</footer>│
│   <script>{图表初始化脚本}</script>              │
│ </body></html>                                  │
└─────────────────────────────────────────────────┘
```

### 7.1 帧目录（TOC）

多帧任务时，顶部生成可点击的帧目录，跳转到对应锚点 `#frame-{i}`。提升长任务的导航体验。

### 7.2 12 栅格布局

沿用 [FrameRenderer.vue#L216](file:///d:/project/kikoai_plus/src/components/task-workspace/FrameRenderer.vue#L216) 的 `grid-template-columns: repeat(12, 1fr)`，每个 widget cell 用 `grid-column: span {colSpan}` 控制宽度。

### 7.3 动作按钮的处理

帧的 `actions` 是交互按钮（触发下一帧生成），在静态导出中无意义。**导出时不渲染 actions**，只保留 widgets + agentNote + 标题。

---

## 八、主题与样式策略

### 8.1 单主题硬编码

导出 HTML 不做主题切换，固定使用**亮色主题**（保证打印/分享可读性）。主题色从项目现有 CSS 变量提取为硬编码值：

| 变量 | 亮色值 | 用途 |
|---|---|---|
| `--text` | `#1f2937` | 主文字 |
| `--muted` | `#6b7280` | 次要文字 |
| `--line` | `#e5e7eb` | 分隔线 |
| `--accent` | `#3b82f6` | 强调色 |
| `--card-bg` | `#ffffff` | 卡片背景 |
| `--card-border` | `#e2e8f0` | 卡片边框 |

### 8.2 打印优化

追加 `@media print` 规则：
- 隐藏帧目录 TOC
- 每帧 `break-inside: avoid` 尽量不跨页
- 背景色强制打印（`-webkit-print-color-adjust: exact`）

### 8.3 响应式

- 桌面：12 栅格
- 窄屏（<768px）：widgets 自动堆叠为单列（`grid-template-columns: 1fr`）

---

## 九、IPC 与 preload 设计

### 9.1 新增 IPC handler

在 [index.ts](file:///d:/project/kikoai_plus/electron/task-workspace/index.ts) `registerIpcHandlers` 中追加：

```typescript
/** 导出任务为 HTML 自包含文件 */
ipcMain.handle('task-workspace:export-task', async (_event, args: { taskId: string }) => {
  // 1. 拉取三层数据（复用现有 manager）
  const task = await taskManager!.getTask(args.taskId);
  if (!task) throw new Error(`任务「${args.taskId}」不存在`);
  const [state, frames] = await Promise.all([
    stateManager!.getState(args.taskId),
    frameManager!.getFrames(args.taskId),
  ]);

  // 2. 弹出保存对话框（复用 showSaveDialog 先例）
  const defaultName = `${task.title.replace(/[\\/:*?"<>|]/g, '-')} - Task导出.html`;
  const result = await dialog.showSaveDialog({
    title: `导出任务「${task.title}」`,
    defaultPath: defaultName,
    filters: [{ name: 'HTML', extensions: ['html'] }],
  });
  if (result.canceled || !result.filePath) {
    return { success: false, canceled: true };
  }

  // 3. 构建 HTML
  const html = buildHtml(task, state, frames);

  // 4. 直接写入用户选择的路径（showSaveDialog 已给完整路径，无需走 workspace.saveFile）
  await fs.promises.writeFile(result.filePath, html, 'utf-8');

  return { success: true, path: result.filePath };
});
```

> 注：因 `showSaveDialog` 返回用户指定的完整路径，直接 `fs.writeFile` 即可，无需经 `workspace.saveFile`（后者用于工作空间目录归类场景）。`workspace.saveFile` 作为备选方案保留。

### 9.2 preload 桥接

在 [preload.ts#L794](file:///d:/project/kikoai_plus/electron/preload.ts#L794) `taskWorkspace` 命名空间追加：

```typescript
// ── 导出 ──
exportTask: (taskId: string) =>
  ipcRenderer.invoke('task-workspace:export-task', { taskId }),
```

### 9.3 类型声明

在 `src/vite-env.d.ts` 的 `taskWorkspace` 接口追加 `exportTask(taskId: string): Promise<{ success: boolean; path?: string; error?: string; canceled?: boolean }>`。

---

## 十、UI 集成

### 10.1 导出按钮位置

在 [TaskWorkbench.vue](file:///d:/project/kikoai_plus/src/components/task-workspace/TaskWorkbench.vue) 标题栏（[L480-L492](file:///d:/project/kikoai_plus/src/components/task-workspace/TaskWorkbench.vue#L480-L492)）右侧追加导出按钮：

```
┌─────────────────────────────────────────────────┐
│  📋 任务标题  [active]              [导出 HTML]  │  ← 标题栏右侧
│  任务描述...                                     │
└─────────────────────────────────────────────────┘
```

### 10.2 交互逻辑

- 仅在 `frames.length > 0` 时启用（无帧任务无可导出内容）
- 导出期间 `loading` 禁用按钮，显示"导出中..."
- 成功后用项目内 toast/通知提示路径；用户确认后可选择打开所在文件夹（复用 `shell.showItemInFolder`）
- 失败提示错误信息

### 10.3 按钮文案

固定为"导出 HTML"，不提供格式下拉（本方案只做 HTML，避免给用户虚假期望）。

---

## 十一章、边界与异常处理

| 场景 | 处理 |
|---|---|
| 任务不存在 | IPC 返回 `{ success: false, error: '任务不存在' }` |
| 任务无帧 | 按钮禁用；即使强行调用，生成仅含 Task+State 的 HTML（空 main 区） |
| 0 帧任务 | 不允许导出（按钮禁用） |
| 单帧任务 | 正常导出，不生成帧目录 TOC |
| 未知 Widget 类型 | 渲染占位提示框，不中断导出 |
| widget.data 字段缺失 | 各 `renderXxx` 内部 `?? ''` / `?? []` 兜底，不抛错 |
| 库文件读取失败（node_modules 缺失） | 图表容器显示降级提示"图表库缺失，无法渲染"，其余内容正常 |
| 用户取消保存对话框 | 返回 `{ success: false, canceled: true }`，前端静默处理 |
| 文件写入失败（权限/磁盘） | 捕获异常，返回 `{ success: false, error: err.message }` |
| 任务标题含非法字符 | `showSaveDialog` 的 `defaultPath` 已做 sanitize |
| 超大任务（100 帧） | HTML 体积可能达数 MB；可接受，不做分片 |

---

## 十二、变更清单

| 序号 | 文件 | 变更类型 | 说明 |
|---|---|---|---|
| 1 | `electron/task-workspace/frame-exporter.ts` | **新建** | 导出器核心：`buildHtml` + 8 种 `renderXxx` + 库内联 + 初始化脚本生成 |
| 2 | `electron/task-workspace/index.ts` | 修改 | `registerIpcHandlers` 追加 `export-task` handler |
| 3 | `electron/preload.ts` | 修改 | `taskWorkspace` 命名空间追加 `exportTask` |
| 4 | `src/vite-env.d.ts` | 修改 | `taskWorkspace` 接口追加 `exportTask` 类型 |
| 5 | `src/components/task-workspace/TaskWorkbench.vue` | 修改 | 标题栏追加"导出 HTML"按钮 + handler |

**侵入性总结**：4 处小改 + 1 个新文件。不触碰任何 Widget 组件、不改数据层、不改 Agent Runner、不破坏现有渲染逻辑。

---

## 十三、实现顺序

1. **Phase 1 — 导出器核心**：`frame-exporter.ts`，实现 6 种纯 DOM Widget 的 `renderXxx` + `buildHtml` + 样式内联。先用单帧任务验证 HTML 结构正确。
2. **Phase 2 — Canvas Widget**：内联 echarts/vis-network 库 + 数据驱动初始化脚本。提取 `buildEChartsOption` / `buildVisOptions` 纯函数版本。
3. **Phase 3 — IPC 集成**：index.ts handler + preload + 类型声明。
4. **Phase 4 — UI 集成**：TaskWorkbench 导出按钮 + loading + 成功/失败提示。
5. **Phase 5 — 验证**：单帧/多帧/含图表/含 Diagram/超大任务全场景测试；浏览器打开验证布局；`Ctrl+P` 验证打印效果。

---

## 十四、决策记录

| # | 问题 | 决策 | 理由 |
|---|---|---|---|
| 1 | 导出格式 | HTML 自包含单文件 | 性价比最高，PDF/图片可由用户从 HTML 自行完成 |
| 2 | Canvas Widget 处理 | 内联库 + 数据驱动（策略 A） | 实现最简、保留交互、离线可用；文件 ~2MB 可接受 |
| 3 | 导出器运行位置 | 主进程 | 纯字符串拼装，无需渲染进程 Vue 实例；可直接复用 manager 方法 |
| 4 | 是否提供 JSON 导出 | 预留不实现 | 成本极低但当前无导入需求；本方案聚焦 HTML |
| 5 | 是否渲染 actions 按钮 | 不渲染 | 交互按钮在静态导出中无意义 |
| 6 | 主题 | 固定亮色 | 保证打印/分享可读性，不做主题切换 |
| 7 | 文件落地方式 | `showSaveDialog` + 直接 `fs.writeFile` | 用户指定完整路径，无需经 workspace.saveFile 归类 |
| 8 | 库版本 | echarts 完整 min + vis-network standalone | 确保 6 种图表类型全覆盖；后续可按需精简 echarts 体积 |
| 9 | 帧目录 TOC | 多帧时生成 | 提升长任务导出的导航体验 |

---

## 十五章、风险与取舍

### 15.1 已知风险

| 风险 | 等级 | 缓解措施 |
|---|---|---|
| HTML 文件较大（~2MB） | 低 | 桌面导出场景可接受；后续可提供"精简版"（CDN 引用）选项 |
| 图表初始化脚本与现有 option 构建逻辑重复 | 中 | 提取纯函数版本内联，后续若 option 逻辑变更需同步 |
| 内联库随项目依赖升级需手动同步 | 低 | 在 frame-exporter 中集中管理库路径，便于维护 |
| 复杂帧跨页打印可能断裂 | 低 | `break-inside: avoid` 尽量避免；用户可自行调整 |
| vis-network 层次布局在窄屏可能溢出 | 低 | 导出 HTML 固定宽度容器，配置 `autoResize: true` |

### 15.2 明确取舍

- **不追求像素级还原**：导出 HTML 是"忠实于数据结构的可读呈现"，不保证与 Electron 内渲染 100% 像素一致（CSS 变量体系不同）
- **不保留帧间交互**：导出是静态快照，actions 按钮、重新生成等交互能力不保留
- **不做版本管理**：导出是一次性快照，不记录导出版本号、不支持增量更新

---

## 附录 A：8 种 Widget 数据契约速查表

| Widget | 关键 props | 渲染要点 |
|---|---|---|
| DataTable | `columns, rows, cellRenderers?` | `<table>`，image/link/currency 列特殊处理 |
| MetricCard | `metrics[{label,value,unit?,icon?,trend?,trendValue?}], columns?` | Grid 卡片，trend 箭头着色 |
| MarkdownText | `content, mode?` | markdown-it 转 HTML |
| InfoCard | `title, icon?, content, attributes?[{label,value}], cover?` | 卡片 + markdown 内容 + 属性表 |
| TimelineView | `events[{time,title,desc?,icon?}], direction?` | 垂直/横向时间线 |
| ComparisonGrid | `items[{name,image?,highlight?,specs}]` | 对比表，highlight 列高亮 |
| DataChart | `type, xLabels?, series, xLabel?, yLabel?, horizontal?, stacked?, legend?, indicators?` | ECharts 内联渲染 |
| Diagram | `layout, direction?, nodes[{id,label,group?}], edges[{from,to,label?}]` | vis-network 内联渲染 |

---

## 附录 B：复用接口清单

| 复用项 | 位置 | 用途 |
|---|---|---|
| `taskManager.getTask` | task-manager.ts | 拉取 Task |
| `stateManager.getState` | state-manager.ts | 拉取 TaskState |
| `frameManager.getFrames` | frame-manager.ts | 拉取 Frame[] |
| `dialog.showSaveDialog` | electron 内置 | 保存路径选择 |
| `markdown-it` | node_modules | MarkdownText 转 HTML |
| `echarts/dist/echarts.min.js` | node_modules | DataChart 内联渲染 |
| `vis-network/standalone` | node_modules | Diagram 内联渲染 |
| `chart-options-builder.ts` | src/shared/charts/ | 提取 option 纯函数 |
| `Diagram.vue buildOptions` | widgets/Diagram.vue | 提取 vis 配置纯函数 |
