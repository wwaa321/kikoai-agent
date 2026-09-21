# KikoAI Plus 架构升级：可行性评估与详细设计方案

## 一、可行性评估

### 1.1 总体结论：**方案可行，建议分阶段实施**

经过对现有代码库的全面审查，本小姐认为你的方案在技术上是可行的，且收益明确。现有架构已经具备了良好的分层基础（Electron 主进程 + Vue 3 渲染进程 + IPC 通信层），改造的核心工作量集中在"替换 Obsidian CLI 通信层为本地文件系统直操作"，而非推翻重建。

### 1.2 现有代码中 Obsidian CLI 的依赖点清单

| # | 文件 | 依赖方式 | 改造难度 | 说明 |
|---|------|---------|---------|------|
| 1 | `electron/obsidian-cli.ts` | **核心通信层** | 🔴 替换 | 所有 CLI 通信的 IPC Handler 集中在此，需整体替换 |
| 2 | `electron/agent-tools.ts` | 5 个 Agent 工具 | 🟡 中等 | `openCurrentNoteTool`, `updateCurrentNoteTool`, `createNewNoteTool`, `searchNoteTool`, `openNoteTool` 需重写 execute |
| 3 | `electron/knowledge-base.ts` | 文件夹/笔记获取 | 🟡 中等 | `fetchFoldersFromObsidianCLI()`, `fetchNotesFromObsidianCLI()`, `readNoteContent()` 三个函数依赖 CLI |
| 4 | `src/plugins/core.ts` | 接口定义 | 🟢 简单 | `KikoAppObsidian` 接口需重命名为 `KikoAppNoteVault` 并调整方法 |
| 5 | `src/plugins/runtime.ts` | 插件初始化 | 🟢 简单 | 无直接 CLI 依赖，仅通过 `KikoApp` 接口间接使用 |
| 6 | `src/plugins/note-summarizer.ts` | 通过接口调用 | 🟢 简单 | 仅调用 `context.app.obsidian.getActiveNote()` 和 `createNote()` |
| 7 | `src/plugins/metadata-assistant.ts` | 通过接口调用 | 🟢 简单 | 调用 `getActiveNote()`, `saveNote()` |
| 8 | `src/plugins/canvas-mindmap.ts` | 通过接口调用 | 🟢 简单 | 调用 `getActiveNote()`, `createCanvas()` |
| 9 | `src/plugins/knowledge-base-qa.ts` | 通过接口调用 | 🟡 中等 | 调用 `search()`, `readNote()`，搜索逻辑需适配 |
| 10 | `src/plugins/example-save-active-note.ts` | 通过接口调用 | 🟢 简单 | 调用 `getActiveNote()`, `createNote()` |
| 11 | `src/components/ChatWindow.vue` | IPC 调用 + 插件桥接 | 🟡 中等 | `setupPlugins()` 中构造 `KikoApp.obsidian` 对象，wikilink 点击处理 |
| 12 | `src/components/Settings.vue` | Obsidian 配置页 | 🟡 中等 | "Obsidian 集成"标签页需改为"笔记仓库"，UI 需调整 |
| 13 | `src/components/MemoryView.vue` | 搜索/创建笔记 | 🟢 简单 | 3 处 `window.electron.obsidian` 调用 |
| 14 | `electron/preload.ts` | IPC 桥接 | 🟢 简单 | `obsidian` 命名空间需调整或保留兼容 |
| 15 | `electron/main.ts` | 注册 Handler | 🟢 简单 | `registerObsidianCLIHandlers()` 调用处需替换 |

### 1.3 风险评估

| 风险项 | 等级 | 应对策略 |
|--------|------|---------|
| 并发写入冲突（Obsidian 与 Agent 同时修改同一文件） | 🟡 中 | 方案中已提出 mtime 校验策略，可行 |
| 现有知识库数据迁移 | 🟢 低 | 现有 `kb_notes` 表结构无需变更，只需替换数据获取方式 |
| Obsidian Deep Link 失效 | 🟢 低 | 方案明确"不替代 Obsidian 重度编辑"，Deep Link 可作为可选功能保留 |
| FlexSearch 内存占用 | 🟡 中 | 方案已提出流式分块加载策略，可行 |
| 插件兼容性 | 🟢 低 | 插件通过 `KikoApp` 接口间接调用，只需修改接口实现即可 |

### 1.4 需要注意的问题

1. **"当前活动笔记"概念变化**：原方案中 `openCurrentNoteTool` 依赖 Obsidian 的"当前活动笔记"概念，脱离 Obsidian 后需重新定义。建议改为"最近查看/编辑的笔记"。
2. **Canvas 文件支持**：`canvas-mindmap.ts` 插件创建 `.canvas` 文件，这是 Obsidian 专有格式。独立化后需评估是否继续支持。
3. **知识库文件夹获取**：原方案通过 `obsidian folders` CLI 命令获取，独立化后需改为 `fs.readdir` 直接扫描目录。

---

## 二、详细设计方案

### 2.1 新增模块：Vault Service（笔记仓库服务）

在 `electron/` 目录下新增 `vault-service.ts`，作为所有笔记文件操作的统一入口，替代原 `obsidian-cli.ts`。

```
electron/vault-service.ts    ← 新增：笔记仓库核心服务
electron/vault-watcher.ts    ← 新增：基于 chokidar 的目录监听
electron/vault-search.ts     ← 新增：FlexSearch 内存检索引擎
```

#### 2.1.1 Vault Service 核心接口设计

```typescript
// electron/vault-service.ts

import * as fs from 'fs';
import * as path from 'path';
import matter from 'gray-matter'; // 已有依赖（metadata-assistant 使用）

/** 笔记元数据 */
export interface NoteMeta {
  title: string;
  path: string;       // 相对于 vault 根目录的路径
  tags: string[];
  aliases: string[];
  wordCount: number;
  modifiedAt: string;  // ISO 时间戳
  createdAt: string;
}

/** 笔记完整内容 */
export interface NoteContent extends NoteMeta {
  content: string;     // Markdown 正文（不含 YAML frontmatter）
  rawContent: string;  // 原始完整内容（含 YAML frontmatter）
  frontmatter: Record<string, any>;
}

/** Vault 服务配置 */
export interface VaultConfig {
  vaultPath: string;   // 笔记仓库根目录的绝对路径
  kikoFolder: string;  // KikoAI 默认子目录，默认 'KikoAI'
}

class VaultService {
  private config: VaultConfig | null = null;

  /** 设置仓库路径（由设置页面调用） */
  setVaultPath(vaultPath: string, kikoFolder: string = 'KikoAI'): void;

  /** 获取当前仓库路径 */
  getVaultPath(): string | null;

  /** 检查仓库是否已配置且目录存在 */
  isReady(): boolean;

  // ---- 读取操作 ----

  /** 读取笔记完整内容 */
  readNote(notePath: string): Promise<NoteContent>;

  /** 列出指定目录下的所有 .md 文件 */
  listNotes(folderPath?: string): Promise<NoteMeta[]>;

  /** 列出所有子目录 */
  listFolders(): Promise<string[]>;

  /** 获取笔记的纯文本内容（用于搜索索引） */
  getNotePlainText(notePath: string): Promise<string>;

  // ---- 写入操作 ----

  /** 创建新笔记 */
  createNote(title: string, content: string, folder?: string): Promise<string>;

  /** 追加内容到笔记末尾 */
  appendToNote(notePath: string, content: string): Promise<void>;

  /** 保存笔记（全量覆盖，含 frontmatter 处理） */
  saveNote(notePath: string, content: string, frontmatter?: Record<string, any>): Promise<void>;

  /** 删除笔记 */
  deleteNote(notePath: string): Promise<void>;

  /** 移动/重命名笔记 */
  moveNote(oldPath: string, newPath: string): Promise<void>;

  // ---- 安全机制 ----

  /** 检查文件是否在读取后被外部修改（mtime 校验） */
  checkConcurrentEdit(notePath: string, readTimestamp: string): Promise<boolean>;

  // ---- YAML Frontmatter 操作 ----

  /** 更新笔记的 frontmatter 字段（基于 AST，安全修改） */
  updateFrontmatter(notePath: string, updates: Record<string, any>): Promise<void>;

  /** 获取笔记的 frontmatter */
  getFrontmatter(notePath: string): Promise<Record<string, any>>;
}

export const vaultService = new VaultService();
```

#### 2.1.2 关键实现要点

**并发写入防护**：
```typescript
async function saveNote(notePath: string, content: string): Promise<void> {
  const fullPath = path.join(this.config!.vaultPath, notePath);
  
  // 安全检查：验证文件自读取后未被外部修改
  const stat = fs.statSync(fullPath);
  // 调用方需传入读取时的 mtime，若不匹配则拒绝写入
  // 此逻辑在 Agent 工具层实现，Vault Service 提供 mtime 获取接口
}
```

**Frontmatter 安全操作**：使用已有的 `gray-matter` 依赖（`metadata-assistant.ts` 已引入），解析 → 修改 → 序列化写回，保证 YAML 格式安全。

**目录扫描**：
```typescript
async function listFolders(): Promise<string[]> {
  const vaultPath = this.config!.vaultPath;
  const result: string[] = [];
  
  function walk(dir: string, relativeTo: string) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.name.startsWith('.')) {
        const relPath = path.join(relativeTo, entry.name);
        result.push(relPath);
        walk(path.join(dir, entry.name), relPath);
      }
    }
  }
  
  walk(vaultPath, '');
  return result.sort();
}
```

### 2.2 新增模块：Vault Watcher（目录监听守护）

```typescript
// electron/vault-watcher.ts

import chokidar from 'chokidar';
import { vaultService } from './vault-service';

class VaultWatcher {
  private watcher: chokidar.FSWatcher | null = null;
  private onChangeCallbacks: ((event: string, filePath: string) => void)[] = [];

  /** 启动监听 */
  start(vaultPath: string): void {
    this.watcher = chokidar.watch(vaultPath, {
      ignored: /(^|[/\\])\../,       // 忽略隐藏文件
      persistent: true,
      ignoreInitial: true,            // 忽略初始扫描
      awaitWriteFinish: {
        stabilityThreshold: 500,      // 文件稳定 500ms 后才触发
        pollInterval: 100,
      },
    });

    this.watcher.on('all', (event, filePath) => {
      if (!filePath.endsWith('.md') && !filePath.endsWith('.canvas')) return;
      
      const relativePath = path.relative(vaultPath, filePath);
      
      // 通知搜索索引更新
      for (const cb of this.onChangeCallbacks) {
        cb(event, relativePath);
      }

      // 通知渲染进程
      // 通过 IPC 推送 vault 变更事件
      BrowserWindow.getAllWindows().forEach(win => {
        win.webContents.send('vault:changed', { event, path: relativePath });
      });
    });
  }

  /** 停止监听 */
  stop(): void;

  /** 注册变更回调 */
  onChange(callback: (event: string, filePath: string) => void): void;
}

export const vaultWatcher = new VaultWatcher();
```

### 2.3 新增模块：Vault Search（内存检索引擎）

```typescript
// electron/vault-search.ts

import FlexSearch from 'flexsearch';
import { vaultService } from './vault-service';

class VaultSearchEngine {
  private index: FlexSearch.Index;
  private docMap: Map<string, { title: string; path: string; preview: string }> = new Map();
  private isInitialized = false;

  constructor() {
    this.index = new FlexSearch.Index({
      tokenize: 'forward',    // 支持中文前缀匹配
      resolution: 9,
      context: { depth: 2 },  // 上下文深度
    });
  }

  /** 从 vault 目录构建索引（启动时调用） */
  async buildIndex(vaultPath: string): Promise<void>;

  /** 增量更新：单文件变更时调用 */
  async updateNote(notePath: string): Promise<void>;

  /** 增量删除：文件被删除时调用 */
  async removeNote(notePath: string): Promise<void>;

  /** 搜索 */
  async search(query: string, limit?: number): Promise<Array<{
    path: string;
    title: string;
    preview: string;
    score: number;
  }>>;
}

export const vaultSearchEngine = new VaultSearchEngine();
```

**冷启动优化**：启动时优先索引最近修改的 Top 100 文件，剩余文件后台异步构建。

### 2.4 Agent 工具替换方案

将 `electron/agent-tools.ts` 中的 5 个 Obsidian CLI 工具替换为基于 Vault Service 的实现：

| 原工具 | 新工具名 | 实现变化 |
|--------|---------|---------|
| `open_current_note` | `read_note` | 不再有"当前活动笔记"概念，改为按路径读取。Agent 需先通过搜索或目录列表获取路径 |
| `update_current_note` | `append_to_note` | 改为指定路径追加内容，增加 mtime 校验 |
| `create_new_note` | `create_note` | 基本不变，底层从 CLI 改为 `vaultService.createNote()` |
| `search_note` | `search_vault` | 从 CLI search 改为 FlexSearch 内存搜索，响应速度大幅提升 |
| `open_note` | 合并到 `read_note` | 不再区分"打开"和"读取"，统一为按路径读取 |

**新增工具**：

| 工具名 | 说明 |
|--------|------|
| `list_vault_folders` | 列出笔记仓库目录结构 |
| `list_vault_notes` | 列出指定目录下的笔记 |
| `update_note` | 全量更新笔记内容（含 frontmatter），带 mtime 校验 |
| `delete_note` | 删除笔记 |
| `move_note` | 移动/重命名笔记 |

#### 新 Agent 工具定义

```typescript
// 替换后的笔记工具集

const readNoteTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'read_note',
      description: '读取指定路径的笔记内容。路径相对于笔记仓库根目录。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '笔记路径，如 "Daily/2024-01-01.md"' },
        },
        required: ['path'],
      },
    },
  },
  execute: async (args) => {
    const note = await vaultService.readNote(args.path);
    // 格式化返回内容，包含 frontmatter 信息
    return `标题: ${note.title}\n路径: ${note.path}\n标签: ${note.tags.join(', ') || '无'}\n字数: ${note.wordCount}\n\n${note.rawContent}`;
  },
};

const searchVaultTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'search_vault',
      description: '在笔记仓库中搜索笔记。返回匹配的笔记列表和内容预览。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '搜索关键词' },
          limit: { type: 'number', description: '返回结果数量，默认10' },
        },
        required: ['query'],
      },
    },
  },
  execute: async (args) => {
    const results = await vaultSearchEngine.search(args.query, args.limit || 10);
    if (results.length === 0) return `未找到包含「${args.query}」的笔记`;
    return results.map((r, i) => 
      `【${i + 1}】${r.title}\n路径: ${r.path}\n预览: ${r.preview}\n---`
    ).join('\n');
  },
};

const createNoteTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'create_note',
      description: '创建新笔记并写入内容',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: '笔记标题' },
          content: { type: 'string', description: '笔记内容' },
          folder: { type: 'string', description: '保存到的子目录，默认为 KikoAI 配置的文件夹' },
        },
        required: ['title', 'content'],
      },
    },
  },
  execute: async (args) => {
    const notePath = await vaultService.createNote(args.title, args.content, args.folder);
    return `已创建笔记: ${notePath}`;
  },
};

const appendToNoteTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'append_to_note',
      description: '追加内容到笔记末尾',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '笔记路径' },
          content: { type: 'string', description: '要追加的内容' },
        },
        required: ['path', 'content'],
      },
    },
  },
  execute: async (args) => {
    await vaultService.appendToNote(args.path, args.content);
    return `已追加内容到笔记: ${args.path}`;
  },
};

const updateNoteTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'update_note',
      description: '更新笔记的全部内容（覆盖写入）。写入前会检查文件是否被外部修改，若被修改则拒绝写入。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '笔记路径' },
          content: { type: 'string', description: '新的完整内容' },
          read_timestamp: { type: 'string', description: '读取该笔记时记录的时间戳，用于并发写入检测' },
        },
        required: ['path', 'content'],
      },
    },
  },
  execute: async (args) => {
    // 并发写入检测
    if (args.read_timestamp) {
      const isModified = await vaultService.checkConcurrentEdit(args.path, args.read_timestamp);
      if (isModified) {
        return `⚠️ 安全拒绝：笔记 ${args.path} 在读取后已被外部修改，为避免覆盖，请重新读取后再更新。`;
      }
    }
    await vaultService.saveNote(args.path, args.content);
    return `已更新笔记: ${args.path}`;
  },
};

const listVaultFoldersTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'list_vault_folders',
      description: '列出笔记仓库中的所有目录',
      parameters: { type: 'object', properties: {} },
    },
  },
  execute: async () => {
    const folders = await vaultService.listFolders();
    if (folders.length === 0) return '笔记仓库为空或未配置';
    return folders.map((f, i) => `${i + 1}. ${f}`).join('\n');
  },
};

const listVaultNotesTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'list_vault_notes',
      description: '列出指定目录下的笔记',
      parameters: {
        type: 'object',
        properties: {
          folder: { type: 'string', description: '目录路径，留空则列出根目录' },
        },
      },
    },
  },
  execute: async (args) => {
    const notes = await vaultService.listNotes(args.folder);
    if (notes.length === 0) return '该目录下没有笔记';
    return notes.map((n, i) => `${i + 1}. ${n.title} (${n.path}) [${n.wordCount}字]`).join('\n');
  },
};

const deleteNoteTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'delete_note',
      description: '删除指定笔记',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '要删除的笔记路径' },
        },
        required: ['path'],
      },
    },
  },
  execute: async (args) => {
    await vaultService.deleteNote(args.path);
    return `已删除笔记: ${args.path}`;
  },
};
```

### 2.5 设置模块改造

#### 2.5.1 "Obsidian 集成" → "笔记仓库"

**UI 变更**：

| 原字段 | 新字段 | 说明 |
|--------|--------|------|
| "Vault 名称 (用于 Deep Links)" | "工作空间" | 改为目录选择器，用户选择本地文件夹 |
| "默认保存文件夹 (Kiko Folder)" | 保留 | 不变 |
| — | 新增：仓库连接状态 | 显示目录是否有效、笔记数量等 |
| — | 新增：Obsidian 集成开关（可选） | 如果检测到目录是 Obsidian vault，显示"在 Obsidian 中打开"按钮 |

**数据存储变更**：

```sql
-- 原 app_settings 键值
-- obsidian_vault_name → 删除
-- obsidian_kiko_folder → 保留

-- 新增
-- vault_path: 笔记仓库的绝对路径
-- vault_configured: 是否已配置（0/1）
```

#### 2.5.2 目录选择实现

使用 Electron 的 `dialog.showOpenDialog` 让用户选择目录：

```typescript
// 在 IPC Handler 中
ipcMain.handle('vault:select-directory', async () => {
  const result = await dialog.showOpenDialog({
    properties: ['openDirectory'],
    title: '选择笔记仓库目录',
  });
  if (result.canceled) return { success: false };
  return { success: true, path: result.filePaths[0] };
});
```

### 2.6 插件系统改造

#### 2.6.1 接口重命名与调整

```typescript
// src/plugins/core.ts

// 原 KikoAppObsidian → KikoAppNoteVault
export interface KikoAppNoteVault {
  /** 读取指定路径的笔记 */
  readNote(path: string): Promise<NoteContent | null>;
  /** 创建新笔记 */
  createNote(title: string, content: string, folder?: string): Promise<string>;
  /** 创建 Canvas 文件（Obsidian 专有，标记为可选） */
  createCanvas?(filename: string, content: string): Promise<void>;
  /** 保存笔记 */
  saveNote(path: string, content: string): Promise<void>;
  /** 搜索笔记 */
  search(keyword: string): Promise<SearchResult[]>;
  /** 列出目录 */
  listFolders(): Promise<string[]>;
  /** 列出笔记 */
  listNotes(folder?: string): Promise<NoteMeta[]>;
  /** 追加内容 */
  appendToNote(path: string, content: string): Promise<void>;
  /** 删除笔记 */
  deleteNote(path: string): Promise<void>;
}

export interface KikoApp {
  noteVault: KikoAppNoteVault;  // 原 obsidian → noteVault
  ui: KikoAppUI;
  llm: KikoAppLLM;
}
```

#### 2.6.2 各插件改造评估

| 插件 | 改造内容 | 是否保留 |
|------|---------|---------|
| `example-save-active-note` | `getActiveNote()` → `readNote()`，需指定路径 | ⚠️ 评估：功能过于简单，建议移除 |
| `note-summarizer` | `getActiveNote()` → `readNote()`；`createNote()` 接口不变 | ✅ 保留 |
| `metadata-assistant` | `getActiveNote()` → `readNote()`；`saveNote()` 接口不变 | ✅ 保留 |
| `canvas-mindmap` | `getActiveNote()` → `readNote()`；`createCanvas()` 为 Obsidian 专有 | ⚠️ 评估：Canvas 格式为 Obsidian 专有，独立化后建议降级为创建 Markdown 笔记，或标记为"需 Obsidian 集成" |
| `knowledge-base-qa` | `search()` → 使用新的搜索接口；`readNote()` 接口不变 | ✅ 保留，搜索逻辑适配 |

### 2.7 聊天窗口改造

#### 2.7.1 `ChatWindow.vue` 中的 `setupPlugins()` 改造

```typescript
// 原 KikoApp.obsidian → KikoApp.noteVault
const app: KikoApp = {
  noteVault: {
    async readNote(notePath: string) {
      const res = await window.electron.vault.readNote(notePath);
      if (!res.success) return null;
      return {
        title: res.data.title,
        content: res.data.content,
        path: res.data.path,
      };
    },
    async saveNote(path: string, content: string) {
      const res = await window.electron.vault.saveNote(path, content);
      if (!res.success) throw new Error(res.error);
    },
    async createNote(title: string, content: string, folder?: string) {
      const res = await window.electron.vault.createNote(title, content, folder);
      if (!res.success) throw new Error(res.error);
      return res.path;
    },
    async search(keyword: string) {
      const res = await window.electron.vault.search(keyword);
      if (!res.success) throw new Error(res.error);
      return res.results || [];
    },
    async listFolders() { ... },
    async listNotes(folder?: string) { ... },
    async appendToNote(path: string, content: string) { ... },
    async deleteNote(path: string) { ... },
    // Canvas 可选：仅在检测到 Obsidian 环境时提供
    async createCanvas(filename: string, content: string) { ... },
  },
  // ui 和 llm 不变
};
```

#### 2.7.2 Wikilink 点击处理

```typescript
// 原：点击 [[xxx]] 在 Obsidian 中打开
// 新：点击 [[xxx]] 在应用内打开笔记预览
function handleGlobalClick(e: MouseEvent) {
  const target = e.target as HTMLElement;
  if (target.classList.contains('wikilink') || target.closest('.wikilink')) {
    const el = (target.classList.contains('wikilink') ? target : target.closest('.wikilink')) as HTMLElement;
    const title = el.getAttribute('data-title');
    if (title) {
      // 在应用内搜索并打开笔记，而非跳转到 Obsidian
      window.electron.vault.searchAndOpen(title);
    }
  }
}
```

#### 2.7.3 Obsidian 连接状态检查

原 `checkObsidianStatus()` 改为 `checkVaultStatus()`：

```typescript
async function checkVaultStatus() {
  vaultStatus.value = 'checking';
  try {
    const res = await window.electron.vault.getStatus();
    if (res.success && res.configured) {
      vaultStatus.value = 'connected';
      vaultInfo.value = res; // 包含笔记数量、目录等信息
    } else {
      vaultStatus.value = 'disconnected';
    }
  } catch {
    vaultStatus.value = 'disconnected';
  }
}
```

### 2.8 知识库模块改造

`electron/knowledge-base.ts` 中有 3 个函数直接依赖 Obsidian CLI：

```typescript
// 原实现
async function fetchFoldersFromObsidianCLI(): Promise<string[]> { ... }
async function fetchNotesFromObsidianCLI(folderPath: string): Promise<ObsidianFile[]> { ... }
async function readNoteContent(notePath: string): Promise<string> { ... }
```

**替换方案**：

```typescript
// 新实现：直接使用 fs 扫描
async function fetchFoldersFromVault(): Promise<string[]> {
  const vaultPath = vaultService.getVaultPath();
  if (!vaultPath) throw new Error('笔记仓库未配置');
  return vaultService.listFolders();
}

async function fetchNotesFromVault(folderPath: string): Promise<ObsidianFile[]> {
  const vaultPath = vaultService.getVaultPath();
  if (!vaultPath) throw new Error('笔记仓库未配置');
  const notes = await vaultService.listNotes(folderPath);
  return notes.map(n => ({ filename: n.path, path: n.path }));
}

async function readNoteContent(notePath: string): Promise<string> {
  const note = await vaultService.readNote(notePath);
  return note.rawContent;
}
```

### 2.9 IPC 通道改造

#### 2.9.1 新增 IPC 通道（`vault:` 命名空间）

```typescript
// electron/preload.ts 新增

vault: {
  // 配置
  selectDirectory: () =>
    ipcRenderer.invoke('vault:select-directory'),
  setVaultPath: (path: string, kikoFolder?: string) =>
    ipcRenderer.invoke('vault:set-vault-path', { path, kikoFolder }),
  getStatus: () =>
    ipcRenderer.invoke('vault:get-status'),

  // 读取
  readNote: (path: string) =>
    ipcRenderer.invoke('vault:read-note', path),
  listFolders: () =>
    ipcRenderer.invoke('vault:list-folders'),
  listNotes: (folder?: string) =>
    ipcRenderer.invoke('vault:list-notes', { folder }),

  // 写入
  createNote: (title: string, content: string, folder?: string) =>
    ipcRenderer.invoke('vault:create-note', { title, content, folder }),
  saveNote: (path: string, content: string) =>
    ipcRenderer.invoke('vault:save-note', { path, content }),
  appendToNote: (path: string, content: string) =>
    ipcRenderer.invoke('vault:append-to-note', { path, content }),
  deleteNote: (path: string) =>
    ipcRenderer.invoke('vault:delete-note', { path }),
  moveNote: (oldPath: string, newPath: string) =>
    ipcRenderer.invoke('vault:move-note', { oldPath, newPath }),

  // 搜索
  search: (query: string, limit?: number) =>
    ipcRenderer.invoke('vault:search', { query, limit }),
  searchAndOpen: (title: string) =>
    ipcRenderer.invoke('vault:search-and-open', { title }),

  // Frontmatter
  updateFrontmatter: (path: string, updates: Record<string, any>) =>
    ipcRenderer.invoke('vault:update-frontmatter', { path, updates }),
  getFrontmatter: (path: string) =>
    ipcRenderer.invoke('vault:get-frontmatter', { path }),

  // 监听
  onVaultChanged: (callback: (data: { event: string; path: string }) => void) => {
    ipcRenderer.on('vault:changed', (_event, data) => callback(data));
  },
  removeVaultChangedListener: () =>
    ipcRenderer.removeAllListeners('vault:changed'),
},
```

#### 2.9.2 旧 IPC 通道处理

原 `obsidian-cli:*` 通道**保留但标记为 deprecated**，内部转发到新的 `vault:*` 实现。设置迁移期后移除。

```typescript
// 兼容层：旧 IPC 转发到新实现
ipcMain.handle('obsidian-cli:getActiveNote', async () => {
  // 不再有"活动笔记"概念，返回最近修改的笔记
  console.warn('[Deprecated] obsidian-cli:getActiveNote, use vault:read-note instead');
  // ... 转发到 vault 实现
});
```

### 2.10 工具箱：新增笔记管理工具

按"扩展工具箱架构"新增一个非 premium 的笔记管理工具：

```typescript
// src/tools/note-vault/index.ts

import type { ToolDefinition } from '../../toolbox/types';

export const noteVaultTool: ToolDefinition = {
  id: 'note-vault',
  name: '笔记管理',
  description: '管理笔记仓库中的笔记文件，支持目录浏览、笔记增删改查',
  category: 'note',          // 使用已有的 'note' 分类
  version: '1.0.0',
  isPremium: false,           // 非 premium

  sidebar: {
    id: 'note-vault',
    icon: 'FolderOpen',       // 图标
    label: '笔记仓库',
    order: 50,                // 排在较前位置
    component: 'NoteVaultView',
  },

  agentFunctions: [
    {
      type: 'function',
      function: {
        name: 'list_vault_folders',
        description: '列出笔记仓库中的所有目录',
        parameters: { type: 'object', properties: {} },
      },
    },
    {
      type: 'function',
      function: {
        name: 'list_vault_notes',
        description: '列出指定目录下的笔记',
        parameters: {
          type: 'object',
          properties: {
            folder: { type: 'string', description: '目录路径，留空则列出根目录' },
          },
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'delete_note',
        description: '删除指定笔记',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: '要删除的笔记路径' },
          },
          required: ['path'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'move_note',
        description: '移动或重命名笔记',
        parameters: {
          type: 'object',
          properties: {
            old_path: { type: 'string', description: '原路径' },
            new_path: { type: 'string', description: '新路径' },
          },
          required: ['old_path', 'new_path'],
        },
      },
    },
  ],

  agentHandlers: {
    list_vault_folders: async () => {
      const res = await window.electron.vault.listFolders();
      if (!res.success) return res.error || '获取目录失败';
      return res.folders.map((f: string, i: number) => `${i + 1}. ${f}`).join('\n');
    },
    list_vault_notes: async (args: any) => {
      const res = await window.electron.vault.listNotes(args?.folder);
      if (!res.success) return res.error || '获取笔记列表失败';
      return res.notes.map((n: any, i: number) => `${i + 1}. ${n.title} (${n.path})`).join('\n');
    },
    delete_note: async (args: any) => {
      const res = await window.electron.vault.deleteNote(args.path);
      if (!res.success) return res.error || '删除失败';
      return `已删除笔记: ${args.path}`;
    },
    move_note: async (args: any) => {
      const res = await window.electron.vault.moveNote(args.old_path, args.new_path);
      if (!res.success) return res.error || '移动失败';
      return `已移动笔记: ${args.old_path} → ${args.new_path}`;
    },
  },
};
```

**配套 Vue 组件**：`src/tools/note-vault/NoteVaultView.vue`

提供以下 UI 功能：
- 目录树浏览
- 笔记列表（支持搜索过滤）
- 笔记快速预览（只读 Markdown 渲染）
- 基础操作：新建、重命名、移动、删除
- YAML Frontmatter 可视化编辑

### 2.11 数据库变更

```sql
-- app_settings 新增键值
INSERT OR IGNORE INTO app_settings (key, value) VALUES ('vault_path', '');
INSERT OR IGNORE INTO app_settings (key, value) VALUES ('vault_configured', '0');

-- kb_notes 表无需结构变更
-- 但 obsidian_modified 字段可重命名或保留（语义变化：从"Obsidian 修改时间"变为"外部修改时间"）
```

---

## 三、实施计划（分阶段）

### 阶段一：核心替换（优先级最高）

1. 新增 `electron/vault-service.ts`，实现所有文件操作
2. 新增 `electron/vault-watcher.ts`，实现 chokidar 监听
3. 替换 `electron/agent-tools.ts` 中的 5 个笔记工具
4. 替换 `electron/knowledge-base.ts` 中的 3 个 CLI 调用函数
5. 新增 `vault:` IPC 通道，`preload.ts` 中添加对应桥接
6. 修改 `electron/main.ts`，注册新的 Vault Service Handler

### 阶段二：前端适配

7. 修改 `Settings.vue`，"Obsidian 集成"→"笔记仓库"，添加目录选择器
8. 修改 `ChatWindow.vue`，`KikoApp.obsidian` → `KikoApp.noteVault`
9. 修改 `MemoryView.vue`，替换 `window.electron.obsidian` 调用
10. 修改 `src/plugins/core.ts`，接口重命名

### 阶段三：插件与工具箱

11. 适配 5 个插件的接口调用
12. 评估并处理 `canvas-mindmap.ts` 的 Canvas 依赖
13. 移除 `example-save-active-note.ts`（功能过于简单）
14. 新增 `src/tools/note-vault/` 笔记管理工具

### 阶段四：搜索与编辑器（增强功能）

15. 新增 `electron/vault-search.ts`，实现 FlexSearch 内存检索
16. 新增 `NoteVaultView.vue`，实现轻量级 Markdown 预览
17. 集成 ByteMD 编辑器组件
18. 实现 YAML Frontmatter 可视化编辑

### 阶段五：清理与优化

19. 移除 `electron/obsidian-cli.ts`（或保留为可选兼容层）
20. 清理所有 `obsidian-cli:*` IPC 通道
21. 清理 `filterCLIOutput()` 等工具函数
22. 更新 `package.json`，添加 `chokidar`、`flexsearch`、`bytemd` 依赖

---

## 四、新增依赖清单

| 包名 | 用途 | 大小评估 |
|------|------|---------|
| `chokidar` | 目录监听 | ~2MB（已有间接依赖，Electron 自带） |
| `flexsearch` | 内存全文检索 | ~50KB |
| `bytemd` | Markdown 编辑器 | ~200KB（含插件） |
| `gray-matter` | YAML Frontmatter 解析 | **已有依赖**，无需新增 |

---

## 五、向后兼容策略

1. **数据兼容**：`kb_notes` 表结构不变，已有索引数据完全保留
2. **设置迁移**：首次启动时，若检测到 `obsidian_vault_name` 但无 `vault_path`，自动尝试通过 CLI 获取 vault 路径并写入 `vault_path`
3. **Obsidian 共存**：若用户选择的目录恰好是 Obsidian vault，功能完全兼容，chokidar 可感知 Obsidian 的文件修改
4. **Deep Link 可选保留**：在设置中提供"在 Obsidian 中打开"按钮，需用户配置 vault 名称
