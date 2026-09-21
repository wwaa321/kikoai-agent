# Agent 工作空间文件保存功能 — 设计方案

## 1. 需求背景

当 Agent 通过 LLM 自身生成（如调用通义万相 API）或从外部 HTTP API 获取图片、文档等资源时，目前缺乏将资源持久化保存到本地文件系统的能力。用户希望：

1. Agent 具备将获取到的文件资源保存到本地指定目录的能力
2. 用户可在设置模块中配置一个「工作空间目录」作为资源保存的根路径
3. 保存后的资源可通过文件管理器直接查看和访问

## 2. 现有架构分析

### 2.1 设置模块模式

项目使用 **SQLite `app_settings` 表**（key-value 模式）存储配置。目录类设置的完整流程为：

| 步骤 | 机制 | 示例 |
|------|------|------|
| 选择目录 | Electron `dialog.showOpenDialog` → IPC | `vault:select-directory` |
| 写入内存 | Service 类的内存 config 对象 | `vaultService.setVaultPath()` |
| 持久化 | 前端通过 `db.query` 写入 `app_settings` | key=`vault_path` |
| 启动恢复 | main.ts 从 DB 读取 → 调用 Service 方法 | 行 107-127 |

### 2.2 Agent 工具架构

- 工具实现 `AgentTool` 接口（`definition` + `execute`），兼容 OpenAI tools 格式
- 核心工具通过 `registerCoreTool()` 注册，始终可用
- 扩展工具通过 `registerExtensionTool()` 注册，需用户在工具箱中启用
- 敏感操作可通过 `x-hitl` 声明式配置触发人工确认
- 工具的 `execute` 函数运行在主进程，可直接使用 Node.js API（`fs`、`https`、`Buffer`）

### 2.3 现有文件操作能力

| 模块 | 能力 | 局限 |
|------|------|------|
| vault-service | Markdown 笔记 CRUD | 仅限仓库目录内，仅支持 `.md` |
| web_fetch | 抓取网页文本内容 | 只返回文本，不保存文件 |
| attachment | 解析上传文件内容 | 仅读取不写入 |

**结论：目前没有任何 Agent 工具支持二进制文件的下载与保存。**

## 3. 设计方案

### 3.1 总体架构

```
┌──────────────────────────────────────────────────────┐
│ Settings.vue                                         │
│  ┌──────────────────────────────────────────────┐    │
│  │ 笔记仓库 Tab (vault)    ← 现有               │    │
│  │ 工作空间 Tab (workspace) ← 新增              │    │
│  │   · workspace_path 设置                      │    │
│  │   · 目录选择器                               │    │
│  │   · 保存配置按钮                             │    │
│  └──────────────────────────────────────────────┘    │
└──────────────────┬───────────────────────────────────┘
                   │ IPC
┌──────────────────▼───────────────────────────────────┐
│ Main Process                                         │
│  ┌──────────────────────────────────────────────┐    │
│  │ workspace-service.ts ← 新增                   │    │
│  │   · WorkspaceService 单例                     │    │
│  │   · config: { workspacePath, subDirPolicy }  │    │
│  │   · registerWorkspaceHandlers()              │    │
│  │   · saveFile() / saveFromUrl() / listFiles() │    │
│  └──────────────────────────────────────────────┘    │
│  ┌──────────────────────────────────────────────┐    │
│  │ agent-tools.ts ← 新增工具                     │    │
│  │   · save_file     (核心工具)                  │    │
│  │   · save_from_url (核心工具)                  │    │
│  │   · list_workspace_files (核心工具)           │    │
│  └──────────────────────────────────────────────┘    │
└──────────────────────────────────────────────────────┘
```

### 3.2 设置模块：工作空间目录配置

#### 3.2.1 存储方案

沿用 `app_settings` key-value 模式：

| key | 说明 | 默认值 |
|-----|------|--------|
| `workspace_path` | 工作空间根目录的绝对路径 | 空（未配置） |
| `workspace_subdir_policy` | 子目录组织策略 | `by_type` |

子目录组织策略（`workspace_subdir_policy`）：

| 策略 | 说明 | 示例 |
|------|------|------|
| `by_type` | 按文件类型分目录 | `images/`, `documents/`, `audio/`, `other/` |
| `by_date` | 按日期分目录 | `2026-06/`, `2026-07/` |
| `flat` | 不分子目录，全部平铺在根目录 | 所有文件直接放在 workspace_path 下 |

#### 3.2.2 Settings.vue 修改

在现有 Tab 列表中新增 `workspace` Tab（位于 `vault` 与 `knowledge` 之间）：

```typescript
// Tab 类型扩展
const activeTab = ref<'profiles' | 'providers' | 'vault' | 'workspace' | 'knowledge' | 'toolbox'>('profiles');
```

UI 布局参照 vault Tab 的目录选择器模式：

```html
<section v-if="activeTab === 'workspace'" class="settings-section">
  <header>
    <h3>工作空间</h3>
    <button class="btn-primary" @click="saveWorkspaceConfig">保存配置</button>
  </header>

  <div class="workspace-status" :class="{ ready: workspaceReady, notready: !workspaceReady }">
    <span class="status-dot"></span>
    <span>{{ workspaceReady ? '工作空间已就绪' : '未配置工作空间' }}</span>
    <span v-if="workspaceReady" class="file-count">{{ workspaceFileCount }} 个文件</span>
  </div>

  <div class="form-group">
    <label>工作空间目录</label>
    <div class="path-selector">
      <input v-model="workspacePath" placeholder="选择工作空间目录..." readonly>
      <button class="btn-secondary" @click="selectWorkspaceDirectory">选择目录</button>
    </div>
    <p class="hint">Agent 下载和保存的文件将存放在此目录下。</p>
  </div>

  <div class="form-group">
    <label>子目录组织方式</label>
    <select v-model="workspaceSubdirPolicy">
      <option value="by_type">按文件类型（images/documents/audio/other）</option>
      <option value="by_date">按日期（年月归档）</option>
      <option value="flat">平铺（不分子目录）</option>
    </select>
    <p class="hint">控制保存文件时的目录组织方式。</p>
  </div>
</section>
```

#### 3.2.3 IPC 通道

在 `workspace-service.ts` 中注册：

| 通道 | 方向 | 说明 |
|------|------|------|
| `workspace:select-directory` | 渲染→主 | 弹出系统目录选择对话框 |
| `workspace:set-path` | 渲染→主 | 设置工作空间路径到内存 |
| `workspace:get-path` | 渲染→主 | 获取当前工作空间路径 |
| `workspace:is-ready` | 渲染→主 | 检查工作空间是否已配置 |
| `workspace:list-files` | 渲染→主 | 列出工作空间中的文件 |

在 `preload.ts` 中添加对应的 `window.electron.workspace.*` 桥接。

#### 3.2.4 启动恢复

在 `main.ts` 的 `app.whenReady()` 中，仿照 vault 配置恢复逻辑：

```typescript
// 从数据库恢复工作空间配置
try {
  const wsRow = await dbGet(rawDb, 'SELECT value FROM app_settings WHERE key = ?', ['workspace_path']);
  if (wsRow && wsRow.value) {
    const policyRow = await dbGet(rawDb, 'SELECT value FROM app_settings WHERE key = ?', ['workspace_subdir_policy']);
    workspaceService.setPath(wsRow.value, policyRow?.value || 'by_type');
    console.log('[Main] 已恢复工作空间配置:', wsRow.value);
  }
} catch (err) {
  console.warn('[Main] 恢复工作空间配置失败:', err);
}
```

### 3.3 WorkspaceService 设计

新建 `electron/workspace-service.ts`：

```typescript
import * as fs from 'fs';
import * as path from 'path';
import * as https from 'https';
import { ipcMain, dialog } from 'electron';

interface WorkspaceConfig {
  workspacePath: string;
  subdirPolicy: 'by_type' | 'by_date' | 'flat';
}

/** 文件类型到子目录名的映射 */
const TYPE_DIR_MAP: Record<string, string> = {
  image: 'images',
  document: 'documents',
  audio: 'audio',
  video: 'videos',
};

/** 扩展名到文件类型的映射 */
const EXT_TYPE_MAP: Record<string, string> = {
  '.png': 'image', '.jpg': 'image', '.jpeg': 'image', '.gif': 'image',
  '.webp': 'image', '.svg': 'image', '.bmp': 'image', '.ico': 'image',
  '.pdf': 'document', '.doc': 'document', '.docx': 'document',
  '.xls': 'document', '.xlsx': 'document', '.ppt': 'document', '.pptx': 'document',
  '.txt': 'document', '.csv': 'document', '.md': 'document',
  '.mp3': 'audio', '.wav': 'audio', '.ogg': 'audio', '.flac': 'audio',
  '.mp4': 'video', '.avi': 'video', '.mov': 'video', '.mkv': 'video',
};

class WorkspaceService {
  private config: WorkspaceConfig | null = null;

  isReady(): boolean { return !!this.config?.workspacePath; }

  getWorkspacePath(): string | null { return this.config?.workspacePath ?? null; }

  getConfig(): WorkspaceConfig | null { return this.config; }

  setPath(workspacePath: string, subdirPolicy: string = 'by_type'): void {
    this.config = {
      workspacePath,
      subdirPolicy: subdirPolicy as WorkspaceConfig['subdirPolicy'],
    };
    // 确保目录存在
    if (!fs.existsSync(workspacePath)) {
      fs.mkdirSync(workspacePath, { recursive: true });
    }
  }

  /** 根据策略计算文件的保存目录 */
  resolveSaveDir(filename: string, subdir?: string): string {
    if (!this.config) throw new Error('工作空间未配置');

    const policy = subdir ? 'flat' : this.config.subdirPolicy;
    const base = this.config.workspacePath;

    if (subdir) {
      // 调用方指定了子目录，直接使用
      return path.join(base, subdir);
    }

    switch (policy) {
      case 'by_type': {
        const ext = path.extname(filename).toLowerCase();
        const fileType = EXT_TYPE_MAP[ext] || 'other';
        const dirName = TYPE_DIR_MAP[fileType] || 'other';
        return path.join(base, dirName);
      }
      case 'by_date': {
        const now = new Date();
        const monthDir = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
        return path.join(base, monthDir);
      }
      case 'flat':
      default:
        return base;
    }
  }

  /** 保存 Buffer 到工作空间 */
  saveFile(filename: string, data: Buffer, subdir?: string): string {
    if (!this.config) throw new Error('工作空间未配置');

    // 清理文件名中的非法字符
    const safeName = filename.replace(/[\\/:*?"<>|]/g, '-').trim();
    const saveDir = this.resolveSaveDir(safeName, subdir);

    // 确保目标目录存在
    if (!fs.existsSync(saveDir)) {
      fs.mkdirSync(saveDir, { recursive: true });
    }

    // 处理同名文件：自动追加序号
    const fullPath = this.resolveUniquePath(saveDir, safeName);
    fs.writeFileSync(fullPath, data);
    return fullPath;
  }

  /** 从 URL 下载文件并保存到工作空间 */
  async saveFromUrl(url: string, filename?: string, subdir?: string): Promise<string> {
    if (!this.config) throw new Error('工作空间未配置');

    // 从 URL 推断文件名
    const resolvedFilename = filename || this.extractFilenameFromUrl(url);
    const saveDir = this.resolveSaveDir(resolvedFilename, subdir);

    if (!fs.existsSync(saveDir)) {
      fs.mkdirSync(saveDir, { recursive: true });
    }

    const fullPath = this.resolveUniquePath(saveDir, resolvedFilename);

    // 下载文件
    const buffer = await this.downloadToBuffer(url);
    fs.writeFileSync(fullPath, buffer);
    return fullPath;
  }

  /** 列出工作空间中的文件 */
  listFiles(subdir?: string): Array<{ name: string; path: string; size: number; modifiedAt: string }> {
    if (!this.config) throw new Error('工作空间未配置');

    const targetDir = subdir ? path.join(this.config.workspacePath, subdir) : this.config.workspacePath;
    if (!fs.existsSync(targetDir)) return [];

    const results: Array<{ name: string; path: string; size: number; modifiedAt: string }> = [];
    const entries = fs.readdirSync(targetDir, { withFileTypes: true });

    for (const entry of entries) {
      if (entry.isFile()) {
        const fullPath = path.join(targetDir, entry.name);
        const stat = fs.statSync(fullPath);
        results.push({
          name: entry.name,
          path: path.relative(this.config.workspacePath, fullPath).replace(/\\/g, '/'),
          size: stat.size,
          modifiedAt: stat.mtime.toISOString(),
        });
      }
    }
    return results;
  }

  // ---- 内部辅助方法 ----

  private resolveUniquePath(dir: string, filename: string): string {
    let fullPath = path.join(dir, filename);
    if (!fs.existsSync(fullPath)) return fullPath;

    const ext = path.extname(filename);
    const base = path.basename(filename, ext);
    let counter = 1;
    while (fs.existsSync(fullPath)) {
      fullPath = path.join(dir, `${base}_${counter}${ext}`);
      counter++;
    }
    return fullPath;
  }

  private extractFilenameFromUrl(url: string): string {
    try {
      const urlObj = new URL(url);
      const pathname = urlObj.pathname;
      const segments = pathname.split('/').filter(Boolean);
      if (segments.length > 0) {
        const last = segments[segments.length - 1];
        if (last.includes('.')) return decodeURIComponent(last);
      }
    } catch { /* ignore */ }
    // 无法从 URL 推断时，使用时间戳 + 扩展名
    return `file_${Date.now()}`;
  }

  private downloadToBuffer(url: string): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const get = url.startsWith('https') ? https.get : require('http').get;
      get(url, (res: any) => {
        // 处理重定向
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          this.downloadToBuffer(res.headers.location).then(resolve).catch(reject);
          return;
        }
        if (res.statusCode !== 200) {
          reject(new Error(`HTTP ${res.statusCode}`));
          return;
        }
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => resolve(Buffer.concat(chunks)));
        res.on('error', reject);
      }).on('error', reject);
    });
  }
}

export const workspaceService = new WorkspaceService();

export function registerWorkspaceHandlers() {
  ipcMain.handle('workspace:select-directory', async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory'],
      title: '选择工作空间目录',
    });
    if (result.canceled) return { success: false };
    return { success: true, path: result.filePaths[0] };
  });

  ipcMain.handle('workspace:set-path', async (_event, wsPath: string, subdirPolicy?: string) => {
    try {
      workspaceService.setPath(wsPath, subdirPolicy || 'by_type');
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('workspace:get-path', async () => {
    return workspaceService.getWorkspacePath();
  });

  ipcMain.handle('workspace:is-ready', async () => {
    return workspaceService.isReady();
  });

  ipcMain.handle('workspace:list-files', async (_event, subdir?: string) => {
    try {
      if (!workspaceService.isReady()) {
        return { success: false, error: '工作空间未配置' };
      }
      const files = workspaceService.listFiles(subdir);
      return { success: true, files };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });
}
```

### 3.4 Agent 工具设计

在 `electron/agent-tools.ts` 中新增三个核心工具：

#### 3.4.1 `save_file` — 保存 Base64 数据到文件

适用场景：Agent 通过 API 获得的图片数据（如通义万相返回的 Base64 编码图片）

```typescript
const saveFileTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'save_file',
      description:
        '将 Base64 编码的数据保存为文件到工作空间目录。适用于保存 API 返回的图片、文档等资源。' +
        '支持自定义文件名和子目录。如果工作空间未配置，会提示用户先配置。',
      parameters: {
        type: 'object',
        properties: {
          filename: {
            type: 'string',
            description: '文件名（含扩展名），如 "landscape.png"、"report.pdf"',
          },
          data: {
            type: 'string',
            description: 'Base64 编码的文件数据',
          },
          subdir: {
            type: 'string',
            description: '自定义子目录（可选）。不指定则按设置中的组织策略自动归类。',
          },
        },
        required: ['filename', 'data'],
      },
      'x-hitl': {
        type: 'confirm',
        message: '即将保存文件「{filename}」到工作空间，是否继续？',
      },
    },
  },
  execute: async (args) => {
    try {
      if (!workspaceService.isReady()) {
        return '工作空间未配置，请先在设置中配置工作空间目录。';
      }
      const buffer = Buffer.from(args.data, 'base64');
      const savedPath = workspaceService.saveFile(args.filename, buffer, args.subdir);
      const sizeKB = (buffer.length / 1024).toFixed(1);
      return `文件已保存: ${savedPath} (${sizeKB} KB)`;
    } catch (err: any) {
      return `保存文件失败: ${err.message}`;
    }
  },
};
```

#### 3.4.2 `save_from_url` — 从 URL 下载文件并保存

适用场景：Agent 获取到资源 URL 后直接下载保存

```typescript
const saveFromUrlTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'save_from_url',
      description:
        '从指定 URL 下载文件并保存到工作空间目录。适用于保存网络图片、文档等资源。' +
        '系统会自动从 URL 推断文件名，也可手动指定。',
      parameters: {
        type: 'object',
        properties: {
          url: {
            type: 'string',
            description: '要下载的文件 URL',
          },
          filename: {
            type: 'string',
            description: '保存的文件名（可选，不指定则从 URL 自动推断）',
          },
          subdir: {
            type: 'string',
            description: '自定义子目录（可选）。不指定则按设置中的组织策略自动归类。',
          },
        },
        required: ['url'],
      },
      'x-hitl': {
        type: 'confirm',
        message: '即将从 URL 下载文件并保存到工作空间「{url}」，是否继续？',
      },
    },
  },
  execute: async (args) => {
    try {
      if (!workspaceService.isReady()) {
        return '工作空间未配置，请先在设置中配置工作空间目录。';
      }
      const savedPath = await workspaceService.saveFromUrl(args.url, args.filename, args.subdir);
      const stat = fs.statSync(savedPath);
      const sizeKB = (stat.size / 1024).toFixed(1);
      return `文件已下载并保存: ${savedPath} (${sizeKB} KB)`;
    } catch (err: any) {
      return `下载保存文件失败: ${err.message}`;
    }
  },
};
```

#### 3.4.3 `list_workspace_files` — 列出工作空间文件

适用场景：Agent 需要查看已保存的文件列表，或确认文件是否已存在

```typescript
const listWorkspaceFilesTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'list_workspace_files',
      description:
        '列出工作空间目录中的文件。可用于确认文件是否已保存，或查看已保存的资源列表。',
      parameters: {
        type: 'object',
        properties: {
          subdir: {
            type: 'string',
            description: '子目录名称（可选），如 "images"、"2026-06"。不指定则列出根目录文件。',
          },
        },
        required: [],
      },
    },
  },
  execute: async (args) => {
    try {
      if (!workspaceService.isReady()) {
        return '工作空间未配置，请先在设置中配置工作空间目录。';
      }
      const files = workspaceService.listFiles(args.subdir);
      if (files.length === 0) {
        return args.subdir ? `目录「${args.subdir}」中没有文件` : '工作空间中没有文件';
      }
      const listing = files.map((f, i) => {
        const sizeKB = (f.size / 1024).toFixed(1);
        return `${i + 1}. ${f.name} (${sizeKB} KB) — ${f.path}`;
      }).join('\n');
      return `工作空间文件列表:\n${listing}`;
    } catch (err: any) {
      return `列出文件失败: ${err.message}`;
    }
  },
};
```

### 3.5 注册与集成

#### 3.5.1 agent-tools.ts 修改

在文件顶部新增 import：

```typescript
import { workspaceService } from './workspace-service';
import * as fs from 'fs';
```

在 `agentTools` 导出数组中追加三个工具：

```typescript
export const agentTools: AgentTool[] = [
  // ... 现有工具 ...
  // 工作空间文件工具
  saveFileTool,
  saveFromUrlTool,
  listWorkspaceFilesTool,
];
```

#### 3.5.2 preload.ts 修改

在 `contextBridge.exposeInMainWorld('electron', {...})` 中新增 `workspace` 命名空间：

```typescript
workspace: {
  selectDirectory: () => ipcRenderer.invoke('workspace:select-directory'),
  setPath: (dirPath: string, subdirPolicy?: string) =>
    ipcRenderer.invoke('workspace:set-path', dirPath, subdirPolicy),
  getPath: () => ipcRenderer.invoke('workspace:get-path'),
  isReady: () => ipcRenderer.invoke('workspace:is-ready'),
  listFiles: (subdir?: string) => ipcRenderer.invoke('workspace:list-files', subdir),
},
```

#### 3.5.3 main.ts 修改

1. 导入 workspace-service：

```typescript
import { registerWorkspaceHandlers, workspaceService } from './workspace-service';
```

2. 在 `app.whenReady()` 中注册 IPC handlers 和恢复配置：

```typescript
registerWorkspaceHandlers();

// 从数据库恢复工作空间配置
try {
  const wsRow = await dbGet(rawDb, 'SELECT value FROM app_settings WHERE key = ?', ['workspace_path']);
  if (wsRow && wsRow.value) {
    const policyRow = await dbGet(rawDb, 'SELECT value FROM app_settings WHERE key = ?', ['workspace_subdir_policy']);
    workspaceService.setPath(wsRow.value, policyRow?.value || 'by_type');
    console.log('[Main] 已恢复工作空间配置:', wsRow.value);
  }
} catch (err) {
  console.warn('[Main] 恢复工作空间配置失败:', err);
}
```

### 3.6 安全性设计

| 风险 | 防护措施 |
|------|----------|
| 路径穿越攻击 | `saveFile` 中对 filename 做 sanitize（替换 `\/:*?"<>|`），且保存路径必须在工作空间根目录内 |
| 大文件下载超时 | `downloadToBuffer` 设置超时限制（30s），超时自动中断 |
| 恶意 URL | `save_from_url` 设置 HITL 确认，用户可拒绝；URL 协议限制为 http/https |
| 文件覆盖 | 自动追加序号避免覆盖已有文件 |
| 磁盘空间 | 下载前不检查（Agent 场景下文件通常不大），由操作系统层面处理 |

### 3.7 Agent System Prompt 增强

在 Agent 的系统提示中补充工作空间工具的使用指引：

```
当你需要保存文件资源（如图片、文档）时：
1. 如果数据已是 Base64 编码，使用 save_file 工具
2. 如果数据在 URL 上，使用 save_from_url 工具
3. 两个工具都需要用户确认（HITL），请向用户说明保存原因
4. 保存成功后会返回文件路径，可告知用户
5. 可用 list_workspace_files 查看已保存的文件
```

## 4. 变更清单

| 序号 | 文件 | 变更类型 | 说明 |
|------|------|----------|------|
| 1 | `electron/workspace-service.ts` | **新建** | 工作空间服务 + IPC handlers |
| 2 | `electron/agent-tools.ts` | 修改 | 新增 3 个工具 + import |
| 3 | `electron/preload.ts` | 修改 | 新增 workspace 命名空间 |
| 4 | `electron/main.ts` | 修改 | 注册 handlers + 启动恢复 |
| 5 | `src/components/Settings.vue` | 修改 | 新增 workspace Tab |

## 5. 实现顺序

1. **Phase 1 — 后端核心**：workspace-service.ts + IPC handlers + preload 桥接 + main.ts 注册/恢复
2. **Phase 2 — Agent 工具**：agent-tools.ts 中新增 3 个工具
3. **Phase 3 — 前端设置**：Settings.vue 新增 workspace Tab
4. **Phase 4 — 联调测试**：完整流程验证

## 6. 决策记录

| # | 问题 | 决策 |
|---|------|------|
| 1 | 工具注册级别 | **核心工具**，始终可用 |
| 2 | HITL 策略 | 仅 `save_from_url`（外部 URL 下载）需要 HITL 确认；`save_file`（Agent 自身生成的数据）无需确认，避免频繁打断 |
| 3 | 文件大小限制 | 需要。单次保存上限 50MB，超限拒绝并提示。通过 `workspace_max_file_size` 配置项可调 |
| 4 | 与 vault 目录关系 | 不做硬性限制，仅在设置页面文字提示"建议工作空间目录与笔记仓库目录分开使用" |
| 5 | 下载超时 | 可配置。新增 `workspace_download_timeout` 配置项（单位秒，默认 30），存储在 `app_settings` |
