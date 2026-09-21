下面是一份可直接落地使用的「Kiko 插件开发规范文档」初稿，大纲和语言都偏工程实用，可以作为项目内统一约定。

---

## 1. 文档目的与适用范围

- 明确 Kiko 插件的开发模型、能力边界与最佳实践  
- 约束插件在权限、安全、性能上的基本要求  
- 规范插件的目录结构、代码风格、错误处理与日志上报方式  
- 面向对象：
  - 核心团队内部插件开发
  - 第三方开发者编写社区插件

---

## 2. 插件基础概念

- **插件（Plugin）**  
  - 基于统一 API 规范开发的功能模块，通过插件管理器动态加载、启用/禁用。  
  - 插件不能直接操作底层系统资源，只能通过 Kiko 提供的能力接口（`KikoApp`）访问 Obsidian、LLM、UI 等。

- **微内核 + 插件架构**  
  - 核心应用负责：
    - 与 Obsidian 的通信与状态同步  
    - 对话引擎与 LLM Provider 管理  
    - 插件生命周期管理、权限校验、安全模式  
  - 插件负责：
    - 具体业务能力（笔记摘要、任务整理、图谱增强等）

- **插件清单与配置存储**  
  - 插件基础信息和配置存储在 SQLite 的 `plugins` 表中：  
    - `id`、`version`、`enabled`、`settings` 等  
  - 每个插件在加载时会从 `plugins` 读取当前启用状态与配置。

---

## 3. 插件文件结构与命名规范

### 3.1 推荐目录结构（示例）

以插件 ID `com.kiko.summary` 为例：

- `plugins/com.kiko.summary/`
  - `manifest.json`（必需）
  - `index.ts`（插件入口）
  - `settings.ts`（配置 schema 与默认值）
  - `commands/`（命令定义）
  - `ui/`（UI 组件或注册逻辑）
  - `services/`（与 Obsidian/LLM 交互的业务逻辑）
  - `tests/`（单元测试）

### 3.2 命名规范

- 插件 ID：  
  - 格式：`<namespace>.<product>.<name>`  
  - 例：`com.kiko.summary`、`com.kiko.topic-review`
- 入口类/默认导出：  
  - 默认导出一个插件类，例如 `SummaryPlugin`。
- 文件命名：
  - 使用 kebab-case，如 `topic-review.service.ts`。

---

## 4. Manifest 规范

每个插件必须包含 `manifest.json`，用于声明元数据与权限。

### 4.1 基本字段

```json
{
  "id": "com.kiko.summary",
  "name": "Note Summarizer",
  "version": "1.0.0",
  "description": "为当前笔记生成摘要和要点。",
  "author": "Kiko Team",
  "homepage": "https://example.com",
  "minAppVersion": "0.1.0",
  "enabledByDefault": false,
  "entry": "index.ts"
}
```

说明：

- `id`：与数据库 `plugins.id` 一致，作为唯一标识  
- `minAppVersion`：声明兼容的最小 Kiko 版本  
- `entry`：入口文件路径，相对插件根目录

### 4.2 权限声明

```json
{
  "permissions": {
    "obsidian": {
      "read": true,
      "write": true,
      "search": true,
      "canvas": false
    },
    "network": {
      "enabled": false
    },
    "llm": {
      "usage": "standard"
    }
  }
}
```

建议权限项：

- `obsidian.read` / `obsidian.write` / `obsidian.search` / `obsidian.canvas`  
- `network.enabled`：是否允许访问外部网络  
- `llm.usage`：`none | standard | heavy`，用于内部限流和配额策略  

### 4.3 UI 声明（可选）

用于插件中心展示和 UI 自动挂载：

```json
{
  "ui": {
    "ribbonIcon": "mdi-file-document",
    "commands": [
      { "id": "summarize-active-note", "title": "总结当前笔记" }
    ],
    "contextMenus": [
      { "context": "note", "commandId": "summarize-active-note" }
    ]
  }
}
```

---

## 5. 插件生命周期与接口规范

### 5.1 插件入口接口

```ts
interface PluginContext {
  app: KikoApp;
  settings: any;
  manifest: PluginManifest;
}

interface Plugin {
  onLoad(context: PluginContext): void;
  onEnable?(): void;
  onDisable?(): void;
  onSettingsChange?(newSettings: any): void;
}
```

- `onLoad`：插件被加载时调用，仅调用一次，注册命令和 UI。  
- `onEnable`：插件被用户启用时调用，可建立长连接或初始化资源。  
- `onDisable`：插件被禁用或在安全模式下被卸载时调用，释放资源。  
- `onSettingsChange`：用户变更插件设置时调用。

### 5.2 生命周期约定

- 插件必须保证：
  - `onLoad` 中不做阻塞性长耗时操作，将其拆分到异步任务中。  
  - `onDisable` 中释放计时器、事件监听、WebSocket 等资源。  
- 插件异常时：
  - 不得直接让异常冒泡到宿主，需捕获并交给 `app.logger` 或 `app.ui.toast` 处理。

---

## 6. KikoApp 能力接口规范

### 6.1 Obsidian 接口

```ts
interface ObsidianAPI {
  getNote(path: string): Promise<string>;
  createNote(path: string, content: string): Promise<void>;
  updateNote(path: string, content: string): Promise<void>;
  search(query: string): Promise<SearchResult[]>;
  getActiveNote(): Promise<{ path: string; content: string }>;
  updateProperties(path: string, props: Record<string, any>): Promise<void>;
  getBacklinks(path: string): Promise<Backlink[]>;
  createCanvas(path: string, graph: CanvasGraph): Promise<void>;
}
```

开发规范：

- 优先使用 `search` + `getNote` 组合，避免遍历整个 vault。  
- 读写接口必须考虑失败情况，使用 `try/catch` 并提示用户。  
- 对 Canvas 与图谱的操作需要谨慎，避免一次性写入过多节点造成 Obsidian 卡顿。

### 6.2 LLM 接口

```ts
interface LLMAPI {
  chat(messages: Message[], options?: ChatOptions): Promise<Stream<string> | string>;
  plan?(input: PlannerInput): Promise<PlannerPlan>;
}
```

规范：

- 插件不直接选择底层 Provider，由核心应用根据当前激活的 `llm_providers` 配置路由。  
- 插件需控制上下文长度，拆分长文本、分步 summarization 是推荐做法。  
- 对流式输出的处理建议：
  - 将中间结果写到 UI（如进度提示），终态结果再落地到 Obsidian。

### 6.3 UI 接口

```ts
interface UIAPI {
  toast(message: string, type?: "info" | "success" | "warn" | "error"): void;
  showModal(content: any, options?: ModalOptions): void;
  registerCommand(id: string, handler: () => void): void;
  registerRibbonIcon?(id: string, icon: string, tooltip: string, handler: () => void): void;
  registerSidebarPanel?(id: string, component: any): void;
}
```

规范：

- `toast` 用于轻量反馈，文本简短。  
- 长内容或需要用户操作时使用 `showModal` 或侧边栏 panel。  
- 命令注册应与 Manifest 中 `ui.commands` 对齐，ID 一致。

---

## 7. 设置与持久化规范

### 7.1 设置 Schema

每个插件应定义自己的设置 schema 与默认值，例如：

```ts
interface SummaryPluginSettings {
  outputMode: "current-note" | "new-note" | "chat-only";
  maxLength: "short" | "medium" | "long";
  language: "auto" | "zh" | "en";
}
```

规范：

- 插件入口在 `onLoad` 中读取 `context.settings`，若为空则使用默认值。  
- 所有设置变更通过宿主统一写回 `plugins.settings`（JSON 存储）。  
- 设置项应尽量少而精，优先覆盖真正影响行为的参数。

---

## 8. 错误处理与日志规范

### 8.1 错误处理

- 所有与 Obsidian、LLM、网络相关的调用必须使用 `try/catch`。  
- 用户可感知错误：
  - 通过 `app.ui.toast` 或状态栏提示友好信息。  
- 不可恢复的系统错误：
  - 通过 `app.logger.error` 写入本地日志，附带堆栈与插件 ID。

### 8.2 日志级别

结合宿主使用的 `winston` 等日志库，约定日志级别：

- `info`：正常流程记录，如“开始生成摘要”。  
- `warn`：非致命问题，如“部分笔记读取失败，将跳过”。  
- `error`：严重错误，如“LLM 请求连续失败，已中止任务”。

---

## 9. 安全与权限规范

- 插件不得：
  - 在未申请权限的情况下访问 Obsidian 内容或本地网络。  
  - 将任何用户敏感信息（笔记内容、API Key）上传到未授权的服务器。  
- 对 API Key 的访问：
  - 插件不能直接存储或明文读取 LLM Provider 的 API Key，只能通过 `app.llm` 间接使用。  
- 安全模式：
  - 当系统进入安全模式时，所有第三方插件默认禁用，只有核心插件可运行。  
  - 插件应在 `onDisable` 中清理状态，以便安全模式顺利启动。

---

## 10. 性能与 UX 规范

- 长耗时任务（>1s）：
  - 必须展示进度反馈，例如通过步骤条或状态文本。  
- 大规模操作：
  - 批量读写笔记、生成大量 Canvas 节点时，需要分批执行，并允许用户中断。  
- 对话体验：
  - 插件产生的回复，应明确标注来源（如“由插件 Note Summarizer 生成”），便于用户理解上下文。

---

## 11. 测试与发布规范

### 11.1 测试

- 单元测试：
  - 对纯函数、文本处理逻辑、JSON schema 校验等进行测试。  
- 集成测试（建议）：
  - 在本地开发模式下，启动一个 Obsidian 测试库，验证插件的读写行为。  

### 11.2 版本管理

- 使用语义化版本号：`MAJOR.MINOR.PATCH`。  
- 兼容性变更：
  - 修改 KikoApp 接口或 Manifest 格式时，必须更新 `minAppVersion` 要求。  

### 11.3 发布流程（建议）

- 核心团队插件：
  - 通过内部插件仓库统一管理版本与自动更新。  
- 社区插件：
  - 开发者需提供：
    - `manifest.json`  
    - 源码仓库链接  
    - 简要说明文档与权限说明  

---

## 12. 示例：最小可用插件骨架

```ts
// index.ts
import type { Plugin, PluginContext } from "kiko-sdk";

export default class SummaryPlugin implements Plugin {
  context!: PluginContext;

  onLoad(context: PluginContext) {
    this.context = context;
    const { app } = context;

    app.ui.registerCommand("summarize-active-note", async () => {
      await this.summarizeActiveNote();
    });
  }

  async summarizeActiveNote() {
    const { obsidian, llm, ui } = this.context.app;

    try {
      const note = await obsidian.getActiveNote();
      if (!note) {
        ui.toast("未找到当前激活笔记", "warn");
        return;
      }

      const prompt = [
        { role: "user", content: `请用中文总结以下内容的要点：\n\n${note.content}` }
      ];

      const result = await llm.chat(prompt);
      const summary = typeof result === "string" ? result : "";

      const summaryPath = `${note.path} - Summary.md`;
      await obsidian.createNote(summaryPath, summary);
      ui.toast("摘要已生成并保存为新笔记", "success");
    } catch (e) {
      ui.toast("生成摘要时发生错误，请查看日志。", "error");
      this.context.app.logger?.error?.("summary-plugin-error", e);
    }
  }
}
```
