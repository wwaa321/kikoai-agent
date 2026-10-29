# Task Workspace 任务导出方案设计（PDF 优先 · 离屏渲染复用）

> 版本: v2.0
> 日期: 2026-10-29
> 状态: **方案已定，尚未实现**
> 设计原则: 复用优先 · 单一事实来源 · 低侵入 · 零新依赖
> 上游约束: [live-app-design.md](file:///d:/project/kikoai_plus/docs/live-app-design.md)
> 复用基础: [design-workspace-file-saver.md](file:///d:/project/kikoai_plus/docs/design-workspace-file-saver.md)

---

## 〇、变更记录与同步约定

### 0.1 变更记录

| 版本 | 日期 | 变更 |
|---|---|---|
| v1.0 | 2026-07-29 | 初版：主进程字符串拼装 HTML 自包含单文件；覆盖 8 种 Widget |
| **v2.0** | **2026-10-29** | **推翻 v1.0 核心方案**：改为「离屏 BrowserWindow 复用 Vue 组件渲染 + `webContents.printToPDF`」；Widget 清单校正为 12 种；补齐自定义协议图片、Mermaid 渲染、异步就绪握手等 v1.0 遗漏的关键约束 |

> v1.0 的具体决策仍保留在第 12 章「决策记录」中并标注为已废弃，便于日后追溯"为什么改"。

### 0.2 同步约定（重要）

本文档是导出功能的**唯一事实来源**。以下任一变更发生时，**必须同步更新本文档**，否则以文档为准排查问题时会产生误判：

1. `src/task-workspace/types.ts` 的 `WidgetType` 增加/删除 Widget → 更新第 2.1 节 Widget 清单
2. `electron/task-workspace/index.ts` 的 `task-workspace:*` IPC 变更 → 更新第 7 章
3. `electron/preload.ts` / `src/vite-env.d.ts` 的 `taskWorkspace` 命名空间变更 → 更新第 7 章
4. `workspace-image://` / `vault-image://` 协议注册方式变更 → 更新第 3.2 节
5. 导出能力实际落地后 → 更新第 10 章「实现状态」

---

## 一、需求与目标

### 1.1 需求

用户在 Task Workspace 完成一个任务后，希望把任务成果（Task + State + Frame 序列）导出为文件，用于归档、分享、打印。

### 1.2 目标

- 导出为**单个 PDF 文件**，任意 PDF 阅读器/浏览器/打印机可直接打开
- 忠实呈现任务结构：标题、State 面板、所有帧的 Widget 布局与内容
- **最大化复用现有 Vue 组件渲染**，不在主进程重写任一 Widget
- 复用现有 `dialog.showSaveDialog` 落地文件，不引入新依赖

### 1.3 非目标

- 不做 HTML 单文件导出（原因见第 3.2 节，图片协议问题是硬伤）
- 不做图片（PNG）导出、不做导入、不做增量更新、不做版本管理
- 不保留帧间交互（actions 按钮、重新生成等）

---

## 二、现有能力盘点（已核对代码）

### 2.1 Widget 清单：实际 12 种

`WidgetType` 定义见 [types.ts#L9-L21](file:///d:/project/kikoai_plus/src/task-workspace/types.ts#L9-L21)，注册见 [widgets/index.ts#L36-L47](file:///d:/project/kikoai_plus/src/components/task-workspace/widgets/index.ts#L36-L47)，校验白名单见 [frame-validator.ts#L13-L19](file:///d:/project/kikoai_plus/electron/task-workspace/frame-validator.ts#L13-L19)。

| # | Widget | 渲染技术 | 导出关注点 |
|---|---|---|---|
| 1 | DataTable | 纯 DOM | 无特殊处理 |
| 2 | MetricCard | 纯 DOM | 无特殊处理 |
| 3 | MarkdownText | markdown-it → v-html | 无特殊处理 |
| 4 | ComparisonGrid | 纯 DOM | `image` 字段走自定义协议 |
| 5 | InfoCard | 纯 DOM + markdown | `cover` 字段走自定义协议 |
| 6 | TimelineView | 纯 DOM | 无特殊处理 |
| 7 | PaperList | 纯 DOM | 外链在 PDF 中不可点，可接受 |
| 8 | EvidenceBoard | 纯 DOM | 无特殊处理 |
| 9 | ClaimVerifyCard | 纯 DOM | 无特殊处理 |
| 10 | DataChart | ECharts **Canvas** | 需要真实 DOM + 容器宽度 |
| 11 | Diagram | vis-network **Canvas** | 需要真实 DOM，hierarchical 布局 |
| 12 | Mermaid | **动态 import + 浏览器 DOM 渲染** | 主进程 Node 侧无法渲染 |

> 结论：12 种中 9 种纯 DOM、2 种 Canvas、1 种动态 import 异步渲染。**全部只能在渲染进程（浏览器环境）正确渲染**。

### 2.2 数据层（已就绪）

| 数据 | 获取方式 | 说明 |
|---|---|---|
| Task | `taskManager.getTask(taskId)` | 标题/描述/状态/帧数/时间 |
| TaskState | `stateManager.getState(taskId)` | 已完成/当前阶段/待完成/摘要 |
| Frame[] | `frameManager.listFrames(taskId)` | 帧序列（含 widgets/actions/agentNote） |

三层数据均已通过 IPC 暴露（`task-workspace:get-task` / `get-state` / `get-frames`），见 [index.ts#L65-L67](file:///d:/project/kikoai_plus/electron/task-workspace/index.ts#L65-L67) 与 [preload.ts#L929-L955](file:///d:/project/kikoai_plus/electron/preload.ts#L929-L955)。

### 2.3 规模约束（已核对）

| 约束 | 值 | 出处 |
|---|---|---|
| 单任务帧数上限 | 100 | [frame-manager.ts#L13](file:///d:/project/kikoai_plus/electron/task-workspace/frame-manager.ts#L13) |
| 单帧 Widget 数量上限 | 12 | [frame-validator.ts#L22](file:///d:/project/kikoai_plus/electron/task-workspace/frame-validator.ts#L22) |
| 单帧 JSON 序列化大小上限 | 512KB | [frame-validator.ts#L25](file:///d:/project/kikoai_plus/electron/task-workspace/frame-validator.ts#L25) |

### 2.4 文件保存（已就绪）

[workspace-service.ts#L138](file:///d:/project/kikoai_plus/electron/workspace-service.ts#L138) `saveFile(filename, data: Buffer, subdir?)`：文件名 sanitize、同名冲突序号、大小限制。`dialog.showSaveDialog` 已有先例（[aaa-runtime/index.ts#L923](file:///d:/project/kikoai_plus/electron/aaa-runtime/index.ts#L923)、[capability-handlers.ts#L115](file:///d:/project/kikoai_plus/electron/extension-tools/capability-handlers.ts#L115)）。

### 2.5 现有缺口（需新建）

- 无 `printToPDF` / `capturePage` 使用先例
- 无独立导出页面（项目**未使用 vue-router**，[App.vue](file:///d:/project/kikoai_plus/src/App.vue#L153-L215) 靠 `activePage` 状态切换视图）
- 无"渲染完成就绪"信号机制

---

## 三、关键技术约束（v1.0 遗漏，v2.0 核心依据）

### 3.1 渲染必须在渲染进程完成

- `DataChart` → ECharts Canvas（[BaseChart.vue#L33-L37](file:///d:/project/kikoai_plus/src/shared/charts/BaseChart.vue#L33-L37)）
- `Diagram` → vis-network Canvas（[Diagram.vue#L86-L126](file:///d:/project/kikoai_plus/src/components/task-workspace/widgets/Diagram.vue#L86-L126)）
- `Mermaid` → `await import('mermaid')` 后调用 `mermaid.render()` 注入 SVG（[Mermaid.vue#L54-L63](file:///d:/project/kikoai_plus/src/components/task-workspace/widgets/Mermaid.vue#L54-L63)），**依赖真实 DOM，且异步**

主进程是 Node 环境，无 DOM/Canvas，**不具备任何 Widget 的渲染能力**。

### 3.2 图片走自定义协议，这是"HTML 单文件"方案的硬伤

Widget 的 `cover` / `image` 字段支持三种 URL（[agent-tools.ts#L103-L107](file:///d:/project/kikoai_plus/electron/task-workspace/agent-tools.ts#L103-L107)）：

1. `workspace-image:///相对路径` —— 任务工作空间图片
2. `vault-image:///相对路径` —— 笔记仓库附件图片
3. `https://...` —— 网络图片

协议由主进程在 `app.whenReady` 后通过 `protocol.handle` 注册到**默认 session**（[main.ts#L215](file:///d:/project/kikoai_plus/electron/main.ts#L215)、scheme 特权声明 [main.ts#L64-L78](file:///d:/project/kikoai_plus/electron/main.ts#L64-L78)）。

**后果：**

- 导出成 HTML 后在**普通浏览器**双击打开，`workspace-image://` / `vault-image://` 全部无法解析 → 图片全部失效。要修复必须逐张读盘转 base64 内联，且要处理目录穿越校验与体积膨胀。
- 导出走 **Electron 内部窗口** 时，默认 session 下这两种协议**天然可用**，图片零处理。

> 这是选择「PDF + Electron 内部渲染」而非「HTML 单文件」的决定性理由。

### 3.3 PDF 能力是 Electron 原生内置

`webContents.printToPDF(options)` 属于 Electron 内置能力，**无需新增任何依赖**。它对隐藏窗口（`show: false`）同样可用，且支持 `printBackground`、`pageSize`、`margins`、`preferCSSPageSize`。

---

## 四、方案选型论证

| 维度 | A. 主进程拼 HTML（v1.0，已废弃） | **B. 离屏渲染 + printToPDF（采用）** | C. 渲染进程 DOM 序列化 HTML |
|---|---|---|---|
| 渲染逻辑复用 | ❌ 需重写 12 份 `renderXxx` | ✅ 100% 复用现有组件 | ✅ 复用 |
| 图表/Mermaid 保真 | 需内联 echarts/vis-network/mermaid，Mermaid 仍需浏览器 | ✅ 浏览器原生渲染 | ✅ 原生 |
| 图片（自定义协议） | ❌ 失效，需 base64 内联 | ✅ 默认 session 直接可用 | ❌ 需逐个转 dataURI |
| 文件体积 | ~3.5MB+（12 种后更大） | KB–MB 级 | 中 |
| 维护成本 | 高（Widget 改版需同步两份） | **低（单一实现）** | 中（CSS 内联/画布转图） |
| 侵入性 | 隐性高（平行实现即隐性侵入） | **低** | 低–中 |
| 开发复杂度 | 高 | **中** | 中高 |
| 离线可用 | ✅ | ✅ | ✅ |
| 分享体验 | 需对方有浏览器 | ✅ PDF 全平台通吃 | 需浏览器 |

**采用 B 的核心理由：** 把"重写渲染"变成"复用渲染"，让 Widget 实现保持单一事实来源；同时原生解决图片协议与 Canvas/Mermaid 渲染三个最难的问题。

---

## 五、总体架构

```
┌───────────────────────────────────────────────────────────┐
│ 渲染进程（TaskWorkbench.vue）                                │
│   [导出 PDF] 按钮 → window.electron.taskWorkspace.exportPdf  │
│                       (taskId)                             │
└──────────────────────────┬────────────────────────────────┘
                           │ IPC: task-workspace:export-pdf
┌──────────────────────────▼────────────────────────────────┐
│ 主进程（electron/task-workspace/export-service.ts 新增）     │
│  1. 参数校验（taskId 是否存在、frames.length > 0）           │
│  2. 创建隐藏 BrowserWindow（show:false，默认 session）        │
│  3. 加载 dist/index.html?mode=task-export&taskId=xxx         │
│  4. 等待渲染就绪信号（带超时兜底）                            │
│  5. webContents.printToPDF({ printBackground: true })       │
│  6. dialog.showSaveDialog → fs.writeFile                    │
│  7. 销毁隐藏窗口，返回 { success, path }                     │
└──────────────────────────┬────────────────────────────────┘
                           │ 隐藏窗口内（与主窗口同一套前端代码）
┌──────────────────────────▼────────────────────────────────┐
│ ExportApp.vue（新增）                                        │
│  · 通过现有 IPC 拉取 task / state / frames                   │
│  · 复用 FrameRenderer + 12 个 Widget 组件，v-for 渲染全部帧   │
│  · 强制 light 主题 · 打印样式 · 就绪握手                     │
└───────────────────────────────────────────────────────────┘
```

**关键决策：渲染完全交给渲染进程，主进程只做「造窗口 → 等就绪 → 打印 → 落盘 → 销毁」。**

---

## 六、导出页面设计（ExportApp.vue）

### 6.1 页面结构

```
<header class="ex-header">      任务标题 / 描述 / 状态 · 帧数 · 导出时间
<section class="ex-state">      State 摘要（已完成 / 当前阶段 / 待完成）
<main class="ex-frames">        v-for frame → <FrameRenderer :readonly="true">
<footer class="ex-footer">      由 KikoAI Task Workspace 导出 · {时间}
```

- 多帧时可选生成帧目录（TOC）锚点导航，PDF 中锚点可点击。
- 单帧任务不生成 TOC。

### 6.2 入口分支（如何进到导出页面）

项目未使用 vue-router，因此用**查询参数分支**，改动集中在两个入口：

1. **主进程**：隐藏窗口加载
   - dev：`${devUrl}?mode=task-export&taskId=xxx`
   - prod：`loadFile(dist/index.html, { query: { mode: 'task-export', taskId } })`
2. **渲染进程** [src/main.ts](file:///d:/project/kikoai_plus/src/main.ts)：挂载前读取 `location.search`，`mode === 'task-export'` 时挂 `TaskExportApp`，否则挂 `App`。

> 这样导出页面与主应用共享同一份 Vite 构建产物、同一份 preload，**无需新增构建入口**。

### 6.3 数据获取

复用现有 IPC，不新增查询接口：

```ts
const [task, state, frames] = await Promise.all([
  window.electron.taskWorkspace.getTask(taskId),
  window.electron.taskWorkspace.getState(taskId),
  window.electron.taskWorkspace.getFrames(taskId),
]);
```

### 6.4 复用 FrameRenderer 的唯一改动

[FrameRenderer.vue](file:///d:/project/kikoai_plus/src/components/task-workspace/FrameRenderer.vue) 当前会渲染 `actions` 按钮区（L123-L135）与底部操作栏（L138-L155）。导出是静态快照，这两块应隐藏。

新增一个可选 prop：

```ts
/** 只读导出模式：隐藏 actions 按钮区与底部操作栏（导出静态快照用） */
readonly?: boolean; // 默认 false，不影响现有调用
```

模板上用 `v-if="!props.readonly"` 包裹两处即可，**约 5 行改动，不改变现有行为**。

### 6.5 主题与打印样式

- 导出页根节点强制 `data-theme="light"`（`Mermaid` / `BaseChart` / `Diagram` 均从 `document.documentElement` 读主题），保证打印可读
- 打印样式：

```css
@page { size: A4; margin: 12mm; }
.ex-frames .fr-widget-cell { break-inside: avoid; } /* 单个 Widget 尽量不跨页 */
.ex-header, .ex-state { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
```

- 12 栅格沿用 [FrameRenderer.vue#L219-L223](file:///d:/project/kikoai_plus/src/components/task-workspace/FrameRenderer.vue#L219-L223)，导出页容器固定宽度（建议 1120px），窄屏堆叠规则不参与打印。

---

### 6.6 Widget 注册前置（实测踩坑）

`FrameRenderer` 通过 `taskWorkspaceWidgetRegistry` 动态解析组件，而注册是**副作用函数** `registerTaskWorkspaceWidgets()`（[widgets/index.ts#L33](file:///d:/project/kikoai_plus/src/components/task-workspace/widgets/index.ts#L33)），正常路径由 [TaskWorkspace.vue#L207](file:///d:/project/kikoai_plus/src/components/task-workspace/TaskWorkspace.vue#L207) 的 `onMounted` 触发。

导出页不经过 `TaskWorkspace`，**必须在 `TaskExportApp` 入口显式调用注册**，否则 registry 为空，12 种 Widget 全部退化为「未知 Widget 类型」占位（导出页面只剩标题与 State 可读）。

> 该问题与渲染时序无关，是纯初始化缺失；首次实机验证时曾误判为「异步渲染未就绪」。

---

## 七、IPC 与类型

### 7.1 新增 IPC handler（`electron/task-workspace/index.ts`）

```ts
/** 导出任务为 PDF（离屏渲染 + printToPDF） */
ipcMain.handle('task-workspace:export-pdf', async (event, args: { taskId: string }) => {
  return await exportTaskToPdf(
    BrowserWindow.fromWebContents(event.sender),   // 保存对话框归属窗口
    args.taskId,
    {                                             // 数据依赖注入，避免耦合 manager 单例
      getTask: (id) => taskManager!.getTask(id),
      getFrames: (id) => frameManager!.listFrames(id),
    },
  );
});
```

具体实现放 `electron/task-workspace/export-service.ts`，职责单一：

```ts
export async function exportTaskToPdf(taskId: string): Promise<ExportResult> {
  // 1. 数据存在性前置校验，避免白开窗口
  // 2. 创建隐藏窗口（必须默认 session，自定义图片协议才生效）
  // 3. 加载导出页 + 等待 ready 信号（超时兜底）
  // 4. printToPDF
  // 5. showSaveDialog + writeFile
  // 6. finally：destroy 隐藏窗口
}
```

返回契约：

```ts
type ExportResult =
  | { success: true; path: string }
  | { success: false; canceled?: true; error?: string };
```

### 7.2 就绪握手（本方案唯一真正的难点）

Widget 异步渲染完成时间不可控，直接 `printToPDF` 会打出空白图表。握手流程：

1. `ExportApp.vue` 完成 `getFrames` → 渲染 → `await nextTick()`
2. **图片**：统计所有 `<img>`，`load`/`error` 计数 + 上限超时（如 10s）
3. **Mermaid**：轮询 DOM，直至不存在 `.mm-loading`（[Mermaid.vue#L118](file:///d:/project/kikoai_plus/src/components/task-workspace/widgets/Mermaid.vue#L118)），且每个 `.tw-mermaid` 内已有 `svg` 或错误降级节点
4. **ECharts / vis-network**：轮询容器内是否已出现 `canvas`，出现后再等一个短暂稳定期（如 300ms）
5. 通过 preload 专用通道 `task-export:ready` 通知主进程
6. 主进程 `Promise.race([readyEvent, timeout(20s)])`；超时则记录告警**仍然尝试打印**（避免永久挂起）

> 不采用"给每个 Widget 加 ready 事件"，因为那会侵入 12 个组件的公共接口；用 DOM 轮询把侵入性锁死在导出页内部。

### 7.3 preload 桥接（`electron/preload.ts`，`taskWorkspace` 命名空间，L929 起）

```ts
/** 导出任务为 PDF */
exportPdf: (taskId: string) =>
  ipcRenderer.invoke('task-workspace:export-pdf', { taskId }),
/** 导出页就绪信号（仅导出窗口使用） */
notifyExportReady: () =>
  ipcRenderer.send('task-export:ready'),
```

### 7.4 类型声明（`src/vite-env.d.ts`，L739 起）

```ts
/** 导出任务为 PDF（离屏渲染） */
exportPdf: (taskId: string) => Promise<
  { success: boolean; path?: string; error?: string; canceled?: boolean }
>;
/** 导出页渲染就绪通知（仅导出窗口使用） */
notifyExportReady: () => void;
```

---

## 八、UI 集成

### 8.1 按钮位置

[TaskWorkbench.vue#L685-L694](file:///d:/project/kikoai_plus/src/components/task-workspace/TaskWorkbench.vue#L685-L694) 标题栏 `wb-title-area` 右侧追加「导出 PDF」按钮。

### 8.2 交互规则

- `frames.length === 0` 或 `loading` 时禁用
- 导出中显示「导出中…」并禁用
- 成功：标题栏内联提示保存路径（单行截断，`title` 悬浮看全文，5s 自动消失）
- 取消：静默
- 失败：标题栏内联错误提示

> 提示采用**组件内联展示**，不使用 `NotificationService`——该项目未注册任何 UI handler，调用不会产生可见反馈（已核对 `src/services/NotificationService.ts` 仅有 `registerHandler` 定义，无调用方）。

### 8.3 文案

固定「导出 PDF」，**不提供格式下拉**（只承诺一种格式，避免虚假期望）。

---

## 九、边界与异常处理

| 场景 | 处理 |
|---|---|
| 任务不存在 | 前置校验直接返回 `{ success:false, error:'任务不存在' }` |
| 任务无帧 | 按钮禁用；强行调用则返回错误 |
| 单帧任务 | 正常导出，不生成 TOC |
| 未知 Widget 类型 | 沿用 [FrameRenderer.vue#L110](file:///d:/project/kikoai_plus/src/components/task-workspace/FrameRenderer.vue#L110) 占位提示，不中断 |
| widget.data 字段缺失 | Widget 组件自身已有 `withDefaults` 兜底 |
| 图片加载失败 | Widget 内已有降级（如 [DataTable.vue#L63-L66](file:///d:/project/kikoai_plus/src/components/task-workspace/widgets/DataTable.vue#L63-L66)） |
| Mermaid 语法错误 | 组件内降级显示源码（[Mermaid.vue#L111-L115](file:///d:/project/kikoai_plus/src/components/task-workspace/widgets/Mermaid.vue#L111-L115)） |
| 渲染就绪超时 | 记录告警，仍尝试打印 |
| 用户取消保存 | `{ success:false, canceled:true }`，前端静默 |
| 写文件失败 | 捕获并返回 `error: err.message` |
| 隐藏窗口崩溃 | `render-process-gone` 监听 → 返回错误并销毁 |
| 100 帧大任务 | 一次性渲染可能内存吃紧；超阈值（建议 >50 帧）时提示或分批，见第 10 章风险 |

---

## 十、变更清单与实现状态

### 10.1 变更清单

| # | 文件 | 类型 | 说明 |
|---|---|---|---|
| 1 | `electron/task-workspace/export-service.ts` | **新建** | 隐藏窗口创建 / 就绪等待 / printToPDF / 落盘 / 销毁 |
| 2 | `electron/task-workspace/index.ts` | 修改 | 注册 `task-workspace:export-pdf`、`task-export:ready` |
| 3 | `electron/preload.ts` | 修改 | `taskWorkspace` 追加 `exportPdf` / `notifyExportReady` |
| 4 | `src/vite-env.d.ts` | 修改 | 追加类型声明 |
| 5 | `src/components/task-workspace/TaskExportApp.vue` | **新建** | 导出页：拉数据 + 渲染全部帧 + 打印样式 + 就绪握手 |
| 6 | `src/main.ts` | 修改 | `mode=task-export` 时挂载 `TaskExportApp` |
| 7 | `src/components/task-workspace/FrameRenderer.vue` | 修改 | 新增 `readonly` prop 隐藏 actions 与底部操作栏（~5 行） |
| 8 | `src/components/task-workspace/TaskWorkbench.vue` | 修改 | 标题栏导出按钮 + 交互状态 |
| 9 | 12 个 Widget 组件 | **零改动** | — |

**侵入性总结**：新增 2 个文件，修改 6 处（其中 3 处为声明/桥接），唯一涉及共享组件的是 `FrameRenderer` 的一个可选 prop，默认值不改变现有行为。

### 10.2 实现状态

> 维护要求：下述状态在实现推进时逐项更新。

| 阶段 | 内容 | 状态 |
|---|---|---|
| Phase 1 | `TaskExportApp.vue` + 入口分支 + `FrameRenderer` readonly 开关 + 单帧静态渲染验证 | ✅ 已实机验证 |
| Phase 2 | `export-service.ts` + 隐藏窗口 + printToPDF + 保存 | ✅ 已实机验证（PDF 成功生成） |
| Phase 3 | 就绪握手（图片/Mermaid/ECharts/vis 轮询） | ✅ 已实机验证（12 种 Widget 全部正常渲染） |
| Phase 4 | TaskWorkbench 按钮与状态反馈 | ✅ 已实现（标题栏按钮 + 导出中禁用态 + 内联结果提示；待交互验证） |
| Phase 5 | 全场景验证（单帧/多帧/含图表/含 Mermaid/含自定义协议图片/100 帧） | ✅ 基本验证通过（用户实机确认：单帧/多帧/图表/Mermaid/图片均正常） |

---

## 十一、风险与取舍

### 11.1 风险

| 风险 | 等级 | 缓解 |
|---|---|---|
| 异步渲染未就绪导致空白图 | **高** | 第 7.2 节就绪握手 + 超时兜底 |
| 隐藏窗口宽度影响 ECharts 尺寸 | 中 | 窗口固定宽度（如 1200）+ 导出容器定宽 |
| 100 帧大任务内存/耗时 | 中 | 超阈值提示或分批导出 |
| 打印分页断裂 | 低 | `break-inside: avoid` + `@page` |
| 窗口 session 选错导致图片失效 | **高** | **强制默认 session**，代码内加注释与断言 |
| 打印后台背景被剔除 | 低 | `printBackground: true` + `print-color-adjust: exact` |
| 隐藏窗口残留 | 低 | `try/finally` 中 `destroy()`，并监听 `render-process-gone` |

### 11.2 明确取舍

- **不追求像素级一致**：PDF 是"A4 版式的忠实呈现"，不保证与屏幕 1:1
- **不做 HTML**：只要出现图片自定义协议，HTML 单文件的成本就会反超 PDF
- **不保留交互**：actions、重新生成、帧导航菜单均不导出
- **不做版本化快照**：导出为一次性产物

---

## 十二、决策记录

| # | 问题 | 决策 | 理由 | 状态 |
|---|---|---|---|---|
| 1 | 导出格式 | **PDF** | 分享/打印全平台通吃；HTML 受自定义图片协议制约 | ✅ v2.0 采用 |
| 2 | 渲染位置 | **渲染进程（离屏窗口）** | 主进程无 DOM/Canvas，无法渲染 ECharts/vis/Mermaid | ✅ v2.0 采用 |
| 3 | Widget 渲染 | **复用现有组件** | 避免 12 份平行实现与持续漂移 | ✅ v2.0 采用 |
| 4 | PDF 生成方式 | `webContents.printToPDF` | Electron 内置，零新依赖 | ✅ v2.0 采用 |
| 5 | 就绪判定 | DOM 轮询 + IPC 信号 + 超时 | 不给 12 个 Widget 加公共接口，侵入最小 | ✅ v2.0 采用 |
| 6 | 导出入口 | 查询参数分支（无 router） | 复用同一份构建产物与 preload | ✅ v2.0 采用 |
| 7 | actions 是否渲染 | 不渲染 | 静态快照中无意义 | ✅ 沿用 v1.0 |
| 8 | 主题 | 固定亮色 | 保证打印/分享可读性 | ✅ 沿用 v1.0 |
| 9 | 主进程拼 HTML 字符串 | **废弃** | 12 份 renderXxx + 3 个库内联 + 图片 base64，成本被低估且逻辑重复 | ❌ v1.0 废弃 |
| 10 | Canvas 内联库 + 数据驱动 | **废弃** | 与"复用组件"路线冲突，体积 ~3.5MB 且 Mermaid 仍难处理 | ❌ v1.0 废弃 |
| 11 | 帧目录 TOC | 多帧时生成 | 长文档导航 | ✅ 沿用 v1.0 |
| 12 | JSON 快照导出 | 暂不实现 | 无导入需求 | ⬜ 保持预留 |

---

## 十三、后续可选扩展（不在本期）

| 扩展 | 价值 | 成本 | 备注 |
|---|---|---|---|
| Markdown 导出 | 高（可二次编辑） | 低 | 纯文本拼装，图表降级为表格 / mermaid 源码 |
| HTML 单文件 | 中 | 高 | 需补图片 base64 内联 + 画布转 dataURL |
| 图片（PNG）导出 | 低 | 中 | 多帧拼接性价比低 |
| 分享直传（邮件/IM） | 中 | 中 | 复用现有 nodemailer / 通信能力 |

---

## 附录 A：复用接口清单

| 复用项 | 位置 | 用途 |
|---|---|---|
| `taskManager.getTask` | [task-manager.ts](file:///d:/project/kikoai_plus/electron/task-workspace/task-manager.ts) | 拉取 Task |
| `stateManager.getState` | [state-manager.ts](file:///d:/project/kikoai_plus/electron/task-workspace/state-manager.ts) | 拉取 TaskState |
| `frameManager.listFrames` | [frame-manager.ts#L141](file:///d:/project/kikoai_plus/electron/task-workspace/frame-manager.ts#L141) | 拉取 Frame[] |
| `dialog.showSaveDialog` | [aaa-runtime/index.ts#L923](file:///d:/project/kikoai_plus/electron/aaa-runtime/index.ts#L923) | 保存路径选择 |
| `workspaceService.saveFile` | [workspace-service.ts#L138](file:///d:/project/kikoai_plus/electron/workspace-service.ts#L138) | 备选落盘方式 |
| `FrameRenderer` | [FrameRenderer.vue](file:///d:/project/kikoai_plus/src/components/task-workspace/FrameRenderer.vue) | 帧渲染（加 readonly 开关） |
| 12 个 Widget 组件 | [widgets/](file:///d:/project/kikoai_plus/src/components/task-workspace/widgets/index.ts) | 直接复用 |
| `protocol.handle` 图片协议 | [main.ts#L215](file:///d:/project/kikoai_plus/electron/main.ts#L215) | 默认 session 下图片可用 |
| `printToPDF` | Electron 内置 | PDF 生成（本方案新增使用） |
