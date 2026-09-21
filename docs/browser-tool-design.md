# KikoAI Plus 内置浏览器功能设计方案

> 版本: v1.0  
> 日期: 2026-06-02  
> 基于: 扩展工具箱架构 v1.0  
> 状态: 待评估

---

## 一、可行性分析

### 1.1 结论：✅ 完全可行

内置浏览器功能完全可以在现有扩展工具箱架构上实现，理由如下：

| 维度 | 评估 | 说明 |
|------|------|------|
| 架构兼容性 | ✅ 完全兼容 | 浏览器工具可按 `ToolDefinition` 标准注册，与现有工具（备忘录、番茄时钟等）平级 |
| Agent 集成 | ✅ 天然支持 | `DynamicAgentToolRegistry` 已支持扩展工具动态注册，浏览器 Agent 函数可按相同模式接入 |
| 侧边栏集成 | ✅ 已有模式 | `SidebarEntry` + `icon-resolver` 机制可直接复用 |
| Electron 能力 | ✅ 原生支持 | Electron 基于 Chromium，天然具备浏览器渲染能力 |
| 许可证控制 | ✅ 已有机制 | `isPremium` 字段 + `LicenseService` 可直接控制高级功能 |

### 1.2 核心约束

| 约束 | 影响 | 应对策略 |
|------|------|---------|
| 主窗口仅 420px 宽 | 无法在主窗口内嵌入可用浏览器 | 采用独立 BrowserWindow 方案 |
| 安全性要求高 | 浏览器加载第三方网页存在 XSS/注入风险 | 沙箱隔离 + 严格 CSP + 禁用 Node.js |
| 网页内容提取复杂 | 不同网站结构差异大 | 多策略提取：Readability → HTML-to-Text → 原始文本 |
| 搜索引擎依赖 | 需要外部搜索 API 或爬取搜索结果 | 支持多种搜索后端，优先使用免费方案 |

---

## 二、功能范围定义

### 2.1 核心功能

| # | 功能 | 优先级 | 说明 |
|---|------|--------|------|
| F1 | Agent 网页抓取 | P0 | Agent 可获取指定 URL 的网页内容（纯文本/Markdown） |
| F2 | Agent 网页搜索 | P0 | Agent 可搜索互联网并返回结果摘要 |
| F3 | 内置浏览器窗口 | P1 | 用户可在应用内打开独立浏览器窗口浏览网页 |
| F4 | Agent 打开网页 | P1 | Agent 可调用浏览器窗口打开指定 URL |
| F5 | 浏览器书签管理 | P2 | 用户可保存常用网页书签 |
| F6 | 浏览历史记录 | P2 | 记录浏览历史，支持搜索和回看 |

### 2.2 不在范围内

- ❌ 浏览器扩展/插件支持
- ❌ 多标签页浏览（V1 简化为单页）
- ❌ 开发者工具集成
- ❌ 下载管理器
- ❌ 表单自动填充

---

## 三、架构设计

### 3.1 整体架构图

```
┌──────────────────────────────────────────────────────────────────┐
│                        Vue Renderer                              │
│                                                                  │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │              ToolboxStore (Pinia)                        │   │
│  │  ┌──────────────────────────────────────────────────┐    │   │
│  │  │  browserTool: ToolDefinition                     │    │   │
│  │  │  - id: 'browser'                                 │    │   │
│  │  │  - sidebar: { icon: 'Globe', label: '浏览器' }    │    │   │
│  │  │  - agentFunctions: [web_fetch, web_search, ...]  │    │   │
│  │  │  - agentHandlers: { ... }                        │    │   │
│  │  └──────────────────────────────────────────────────┘    │   │
│  └──────────────────────────────────────────────────────────┘   │
│                          │                                       │
│           ┌──────────────┼──────────────┐                       │
│           ▼              ▼              ▼                        │
│  ┌──────────────┐ ┌───────────┐ ┌──────────────┐               │
│  │  Sidebar      │ │ Browser   │ │  ChatWindow  │               │
│  │  (Globe图标)  │ │ View      │ │  (Agent调用)  │               │
│  └──────────────┘ └─────┬─────┘ └──────────────┘               │
│                         │ IPC                                    │
└─────────────────────────┼────────────────────────────────────────┘
                          │
           ┌──────────────┼──────────────┐
           ▼              ▼              ▼
┌──────────────────────────────────────────────────────────────────┐
│                      Electron Main                               │
│                                                                  │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │              browser-handlers.ts (IPC Handlers)          │   │
│  │  - browser:fetch-url          获取网页内容               │   │
│  │  - browser:search             搜索互联网                 │   │
│  │  - browser:open               打开浏览器窗口             │   │
│  │  - browser:close              关闭浏览器窗口             │   │
│  │  - browser:navigate           浏览器导航                 │   │
│  │  - browser:get-bookmarks      获取书签列表               │   │
│  │  - browser:add-bookmark       添加书签                   │   │
│  │  - browser:remove-bookmark    删除书签                   │   │
│  │  - browser:get-history        获取浏览历史               │   │
│  │  - browser:clear-history      清除浏览历史               │   │
│  └──────────────────────────────────────────────────────────┘   │
│                                                                  │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │              BrowserWindowManager                        │   │
│  │  - createBrowserWindow()     创建独立浏览器窗口          │   │
│  │  - navigateTo(url)           导航到指定 URL              │   │
│  │  - getCurrentURL()           获取当前页面 URL            │   │
│  │  - goBack/Forward/Refresh    浏览器导航控制              │   │
│  └──────────────────────────────────────────────────────────┘   │
│                                                                  │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │              WebContentExtractor                          │   │
│  │  - extractText(html)         HTML → 纯文本              │   │
│  │  - extractMarkdown(html)     HTML → Markdown            │   │
│  │  - extractWithReadability()  使用 Readability 提取正文   │   │
│  └──────────────────────────────────────────────────────────┘   │
│                                                                  │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │              agent-definitions.ts (扩展)                 │   │
│  │  + web_fetch_tool           Agent 网页抓取工具           │   │
│  │  + web_search_tool          Agent 搜索工具               │   │
│  │  + web_open_tool            Agent 打开浏览器工具         │   │
│  └──────────────────────────────────────────────────────────┘   │
└──────────────────────────────────────────────────────────────────┘
```

### 3.2 为什么选择独立 BrowserWindow 而非嵌入主窗口

| 方案 | 优点 | 缺点 | 结论 |
|------|------|------|------|
| **A. 独立 BrowserWindow** | 窗口大小自由、安全隔离彻底、不影响主窗口性能 | 需要额外窗口管理 | ✅ **推荐** |
| B. BrowserView 嵌入主窗口 | 视觉一体化 | 主窗口仅 420px、API 已废弃、安全隔离困难 | ❌ 不推荐 |
| C. `<webview>` 标签 | 实现简单 | 安全风险高、Electron 不推荐、性能差 | ❌ 不推荐 |
| D. WebContentsView | 新 API、官方推荐 | Electron 29 支持不完善、文档不足 | ⚠️ 备选 |

**选择方案 A 的核心理由**：
1. 主窗口 420px 宽度无法提供可用浏览体验
2. 独立窗口可实现完全的安全隔离（独立进程、独立 CSP）
3. 用户可自由调整浏览器窗口大小和位置
4. 关闭浏览器窗口不影响主应用运行

---

## 四、模块详细设计

### 4.1 Agent 工具定义（主进程）

**文件**: `electron/extension-tools/browser-agent-tools.ts`

#### 4.1.1 web_fetch — 网页内容抓取

```typescript
const webFetchTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'web_fetch',
      description: '获取指定 URL 的网页内容。返回网页的正文文本，自动提取主要内容区域。支持提取纯文本或 Markdown 格式。',
      parameters: {
        type: 'object',
        properties: {
          url: {
            type: 'string',
            description: '要获取的网页 URL',
          },
          format: {
            type: 'string',
            enum: ['text', 'markdown'],
            description: '返回格式：text（纯文本）或 markdown，默认 markdown',
          },
          max_length: {
            type: 'number',
            description: '返回内容的最大字符数，默认 5000',
          },
        },
        required: ['url'],
      },
    },
  },
  execute: async (args) => {
    // 实现见 4.3 节
  },
};
```

**提取策略（按优先级）**：

```
1. @mozilla/readability  → 提取文章正文（最佳质量）
   ↓ 失败/非文章页面
2. HTML 语义标签提取     → <article>, <main>, <section> 内容
   ↓ 失败
3. body 文本提取         → 移除 <script>, <style>, <nav> 等标签后提取
   ↓ 失败
4. 原始文本兜底          → 直接返回 body.innerText
```

#### 4.1.2 web_search — 互联网搜索

```typescript
const webSearchTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'web_search',
      description: '搜索互联网，返回搜索结果列表。每个结果包含标题、链接和摘要。',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: '搜索关键词',
          },
          count: {
            type: 'number',
            description: '返回结果数量，默认 5，最大 10',
          },
        },
        required: ['query'],
      },
    },
  },
  execute: async (args) => {
    // 实现见 4.3 节
  },
};
```

**搜索后端策略**（多引擎自动降级，详见附录 A）：

| 优先级 | 后端 | 说明 | 依赖 | 国内可用 |
|--------|------|------|------|---------|
| 1 | Bing HTML | `cn.bing.com` 直接抓取，速度快 | 无 | ✅ |
| 2 | 百度 HTML | `baidu.com` 直接抓取，中文搜索质量高 | 无 | ✅ |
| 3 | 浏览器自动化 | 隐藏 BrowserWindow 加载搜索页提取结果 | 无 | ✅ |

> V1 版本实现多引擎降级方案（Bing → 百度 → 浏览器自动化），使用 Electron `net.fetch` 绕过 TLS 指纹检测。

#### 4.1.3 web_open — 打开浏览器

```typescript
const webOpenTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'web_open',
      description: '在应用内置浏览器中打开指定 URL，或在外部浏览器中打开。用于需要用户查看完整网页的场景。',
      parameters: {
        type: 'object',
        properties: {
          url: {
            type: 'string',
            description: '要打开的网页 URL',
          },
          target: {
            type: 'string',
            enum: ['internal', 'external'],
            description: 'internal=内置浏览器打开，external=系统默认浏览器打开。默认 internal',
          },
        },
        required: ['url'],
      },
    },
  },
  execute: async (args) => {
    // 通过 IPC 通知主进程打开浏览器窗口
  },
};
```

### 4.2 BrowserWindowManager — 浏览器窗口管理（主进程）

**文件**: `electron/browser/browser-window-manager.ts`

```typescript
import { BrowserWindow, ipcMain, shell } from 'electron';
import path from 'path';

export class BrowserWindowManager {
  private browserWin: BrowserWindow | null = null;
  private mainWin: BrowserWindow | null = null;

  constructor(mainWindow: BrowserWindow) {
    this.mainWin = mainWindow;
    this.registerIPC();
  }

  /** 创建浏览器窗口 */
  createBrowserWindow(url?: string): BrowserWindow {
    // 如果已有浏览器窗口，聚焦并导航
    if (this.browserWin && !this.browserWin.isDestroyed()) {
      this.browserWin.focus();
      if (url) this.browserWin.webContents.loadURL(url);
      return this.browserWin;
    }

    this.browserWin = new BrowserWindow({
      width: 1024,
      height: 720,
      minWidth: 600,
      minHeight: 400,
      title: 'KikoAI Browser',
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, 'browser-preload.js'),
        nodeIntegration: false,       // 禁用 Node.js
        contextIsolation: true,        // 启用上下文隔离
        sandbox: true,                 // 启用沙箱
        webviewTag: false,             // 禁用 webview
        webSecurity: true,             // 启用同源策略
        allowRunningInsecureContent: false,
      },
    });

    // 安全策略：所有新窗口请求都在内置浏览器中打开
    this.browserWin.webContents.setWindowOpenHandler((details) => {
      this.browserWin?.webContents.loadURL(details.url);
      return { action: 'deny' }; // 阻止创建新窗口，在当前窗口导航
    });

    // 导航事件通知主窗口
    this.browserWin.webContents.on('did-navigate', (_event, url) => {
      this.mainWin?.webContents.send('browser:navigation-event', {
        type: 'navigate',
        url,
        canGoBack: this.browserWin?.webContents.canGoBack() ?? false,
        canGoForward: this.browserWin?.webContents.canGoForward() ?? false,
      });
    });

    this.browserWin.on('closed', () => {
      this.browserWin = null;
      this.mainWin?.webContents.send('browser:closed');
    });

    if (url) {
      this.browserWin.loadURL(url);
    } else {
      // 加载浏览器首页（内置欢迎页）
      this.browserWin.loadFile(
        path.join(__dirname, '../dist/browser-home.html')
      );
    }

    return this.browserWin;
  }

  /** 导航到指定 URL */
  navigateTo(url: string) {
    if (this.browserWin && !this.browserWin.isDestroyed()) {
      this.browserWin.webContents.loadURL(url);
    }
  }

  /** 浏览器导航控制 */
  goBack() { this.browserWin?.webContents.goBack(); }
  goForward() { this.browserWin?.webContents.goForward(); }
  reload() { this.browserWin?.webContents.reload(); }

  /** 获取当前 URL */
  getCurrentURL(): string {
    return this.browserWin?.webContents.getURL() ?? '';
  }

  /** 关闭浏览器窗口 */
  close() {
    if (this.browserWin && !this.browserWin.isDestroyed()) {
      this.browserWin.close();
    }
  }

  /** 注册 IPC 处理器 */
  private registerIPC() {
    ipcMain.handle('browser:open', async (_event, args: { url?: string }) => {
      this.createBrowserWindow(args.url);
      return { success: true };
    });

    ipcMain.handle('browser:close', async () => {
      this.close();
      return { success: true };
    });

    ipcMain.handle('browser:navigate', async (_event, args: { url: string }) => {
      this.navigateTo(args.url);
      return { success: true };
    });

    ipcMain.handle('browser:go-back', async () => {
      this.goBack();
      return { success: true };
    });

    ipcMain.handle('browser:go-forward', async () => {
      this.goForward();
      return { success: true };
    });

    ipcMain.handle('browser:reload', async () => {
      this.reload();
      return { success: true };
    });

    ipcMain.handle('browser:get-current-url', async () => {
      return this.getCurrentURL();
    });

    ipcMain.handle('browser:is-open', async () => {
      return this.browserWin !== null && !this.browserWin.isDestroyed();
    });
  }

  /** 销毁管理器 */
  destroy() {
    this.close();
    // 移除所有 IPC handlers（注意：Electron 不支持移除单个 handle）
  }
}
```

### 4.3 WebContentExtractor — 网页内容提取（主进程）

**文件**: `electron/browser/web-content-extractor.ts`

```typescript
import { JSDOM } from 'jsdom';
import { Readability } from '@mozilla/readability';
import { TurndownService } from 'turndown';

export interface ExtractResult {
  title: string;
  content: string;       // 提取的正文内容
  format: 'text' | 'markdown';
  url: string;
  excerpt?: string;      // 摘要
  siteName?: string;     // 站点名
}

export class WebContentExtractor {
  private turndown = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
  });

  /**
   * 从 HTML 提取正文内容
   * 策略：Readability → 语义标签 → body 文本 → 兜底
   */
  async extract(
    html: string,
    url: string,
    format: 'text' | 'markdown' = 'markdown',
    maxLength: number = 5000
  ): Promise<ExtractResult> {
    const dom = new JSDOM(html, { url });
    const document = dom.window.document;

    // 策略 1：使用 Readability 提取文章正文
    const reader = new Readability(document);
    const article = reader.parse();

    if (article && article.textContent && article.textContent.trim().length > 100) {
      const content = format === 'markdown'
        ? this.turndown.turndown(article.content)
        : article.textContent;

      return {
        title: article.title || '',
        content: this.truncate(content, maxLength),
        format,
        url,
        excerpt: article.excerpt,
        siteName: article.siteName,
      };
    }

    // 策略 2：语义标签提取
    const semanticContent = this.extractFromSemanticTags(document);
    if (semanticContent && semanticContent.trim().length > 50) {
      const content = format === 'markdown'
        ? this.turndown.turndown(semanticContent)
        : this.htmlToText(semanticContent);

      return {
        title: document.title || '',
        content: this.truncate(content, maxLength),
        format,
        url,
      };
    }

    // 策略 3：body 文本提取（移除噪音标签）
    const bodyText = this.extractBodyText(document);
    return {
      title: document.title || '',
      content: this.truncate(bodyText, maxLength),
      format: 'text',
      url,
    };
  }

  /** 从语义标签提取内容 */
  private extractFromSemanticTags(document: Document): string | null {
    const selectors = ['article', 'main', '[role="main"]', '.post-content', '.article-body'];
    for (const selector of selectors) {
      const el = document.querySelector(selector);
      if (el && el.innerHTML && el.innerHTML.trim().length > 100) {
        return el.innerHTML;
      }
    }
    return null;
  }

  /** 提取 body 文本，移除噪音标签 */
  private extractBodyText(document: Document): string {
    const clone = document.body.cloneNode(true) as HTMLElement;
    const noiseTags = ['script', 'style', 'nav', 'header', 'footer', 'aside', 'noscript', 'iframe'];
    for (const tag of noiseTags) {
      clone.querySelectorAll(tag).forEach(el => el.remove());
    }
    return (clone.textContent || '').replace(/\s+/g, ' ').trim();
  }

  /** HTML 转纯文本 */
  private htmlToText(html: string): string {
    const dom = new JSDOM(html);
    return (dom.window.document.body.textContent || '').replace(/\s+/g, ' ').trim();
  }

  /** 截断内容 */
  private truncate(text: string, maxLength: number): string {
    if (text.length <= maxLength) return text;
    return text.substring(0, maxLength) + '\n\n[...内容已截断，共 ' + text.length + ' 字符]';
  }
}
```

### 4.4 browser-handlers.ts — IPC 处理器（主进程）

**文件**: `electron/extension-tools/browser-handlers.ts`

```typescript
import { ipcMain, shell } from 'electron';
import type sqlite3 from 'sqlite3';
import { randomUUID } from 'crypto';
import { WebContentExtractor } from '../browser/web-content-extractor';
import { BrowserWindowManager } from '../browser/browser-window-manager';

const extractor = new WebContentExtractor();
let browserManager: BrowserWindowManager | null = null;

export function registerBrowserHandlers(
  db: sqlite3.Database,
  mainWindow: Electron.BrowserWindow
) {
  browserManager = new BrowserWindowManager(mainWindow);

  // ========== 网页内容获取 ==========
  ipcMain.handle('browser:fetch-url', async (_event, args: {
    url: string;
    format?: 'text' | 'markdown';
    max_length?: number;
  }) => {
    try {
      const response = await fetch(args.url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        },
        signal: AbortSignal.timeout(15000), // 15秒超时
      });

      if (!response.ok) {
        return { success: false, error: `HTTP ${response.status}: ${response.statusText}` };
      }

      const html = await response.text();
      const result = await extractor.extract(
        html,
        args.url,
        args.format || 'markdown',
        args.max_length || 5000
      );

      // 记录浏览历史
      await saveBrowseHistory(db, args.url, result.title);

      return { success: true, data: result };
    } catch (err: any) {
      return { success: false, error: `获取网页失败: ${err.message}` };
    }
  });

  // ========== 互联网搜索（多引擎降级） ==========
  ipcMain.handle('browser:search', async (_event, args: {
    query: string;
    count?: number;
  }) => {
    try {
      const count = Math.min(args.count || 5, 10);
      const { results, backend } = await searchWithFallback(args.query, count);
      return { success: true, data: results, backend };
    } catch (err: any) {
      return { success: false, error: `搜索失败: ${err.message}` };
    }
  });

  // ========== 书签管理 ==========
  ipcMain.handle('browser:get-bookmarks', async () => {
    return dbAll(db, 'SELECT * FROM browser_bookmarks ORDER BY created_at DESC');
  });

  ipcMain.handle('browser:add-bookmark', async (_event, args: {
    url: string;
    title: string;
    folder?: string;
  }) => {
    const id = randomUUID();
    const now = new Date().toISOString();
    await dbRun(db,
      `INSERT INTO browser_bookmarks (id, url, title, folder, created_at) VALUES (?, ?, ?, ?, ?)`,
      [id, args.url, args.title, args.folder || null, now]
    );
    return { success: true, id };
  });

  ipcMain.handle('browser:remove-bookmark', async (_event, args: { id: string }) => {
    await dbRun(db, 'DELETE FROM browser_bookmarks WHERE id = ?', [args.id]);
    return { success: true };
  });

  // ========== 浏览历史 ==========
  ipcMain.handle('browser:get-history', async (_event, args?: {
    limit?: number;
    offset?: number;
    keyword?: string;
  }) => {
    const limit = args?.limit || 50;
    const offset = args?.offset || 0;
    if (args?.keyword) {
      return dbAll(db,
        `SELECT * FROM browser_history WHERE title LIKE ? OR url LIKE ? ORDER BY visited_at DESC LIMIT ? OFFSET ?`,
        [`%${args.keyword}%`, `%${args.keyword}%`, limit, offset]
      );
    }
    return dbAll(db,
      `SELECT * FROM browser_history ORDER BY visited_at DESC LIMIT ? OFFSET ?`,
      [limit, offset]
    );
  });

  ipcMain.handle('browser:clear-history', async () => {
    await dbRun(db, 'DELETE FROM browser_history');
    return { success: true };
  });
}

/** 保存浏览历史 */
async function saveBrowseHistory(db: sqlite3.Database, url: string, title: string) {
  try {
    const id = randomUUID();
    const now = new Date().toISOString();
    await dbRun(db,
      `INSERT INTO browser_history (id, url, title, visited_at) VALUES (?, ?, ?, ?)`,
      [id, url, title || url, now]
    );
    // 保留最近 1000 条历史
    await dbRun(db,
      `DELETE FROM browser_history WHERE id NOT IN (
        SELECT id FROM browser_history ORDER BY visited_at DESC LIMIT 1000
      )`
    );
  } catch { /* 静默失败，不影响主流程 */ }
}

/** 解析 Bing HTML 搜索结果 */
function parseBingHtml(html: string, count: number): Array<{
  title: string;
  url: string;
  snippet: string;
}> {
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM(html);
  const document = dom.window.document;
  const results: Array<{ title: string; url: string; snippet: string }> = [];

  // Bing 搜索结果选择器：li.b_algo
  const resultElements = document.querySelectorAll('li.b_algo');
  for (let i = 0; i < Math.min(resultElements.length, count); i++) {
    const el = resultElements[i];
    const titleEl = el.querySelector('h2 a');
    const snippetEl = el.querySelector('.b_caption p');

    if (titleEl) {
      let url = titleEl.getAttribute('href') || '';
      // Bing 的链接可能是 bing.com/ck/a 重定向格式，解码真实 URL
      const urlMatch = url.match(/uddg=([^&]+)/);
      if (urlMatch) {
        url = decodeURIComponent(urlMatch[1]);
      }

      results.push({
        title: titleEl.textContent?.trim() || '',
        url,
        snippet: snippetEl?.textContent?.trim() || '',
      });
    }
  }

  return results;
}

/** 解析百度 HTML 搜索结果 */
function parseBaiduHtml(html: string, count: number): Array<{
  title: string;
  url: string;
  snippet: string;
}> {
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM(html);
  const document = dom.window.document;
  const results: Array<{ title: string; url: string; snippet: string }> = [];

  // 百度搜索结果选择器
  const resultElements = document.querySelectorAll('.result.c-container');
  for (let i = 0; i < Math.min(resultElements.length, count); i++) {
    const el = resultElements[i];
    const titleEl = el.querySelector('h3 a');
    const snippetEl = el.querySelector('.content-right_8Zs40') || el.querySelector('.c-abstract');

    if (titleEl) {
      results.push({
        title: titleEl.textContent?.trim() || '',
        url: titleEl.getAttribute('href') || '', // 百度链接是重定向 URL，需后续解析
        snippet: snippetEl?.textContent?.trim() || '',
      });
    }
  }

  return results;
}

function dbRun(db: sqlite3.Database, sql: string, params: any[] = []): Promise<void> {
  return new Promise((resolve, reject) => {
    db.run(sql, params, (err: any) => (err ? reject(err) : resolve()));
  });
}

function dbAll<T>(db: sqlite3.Database, sql: string, params: any[] = []): Promise<T[]> {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows as T[])));
  });
}
```

### 4.5 Agent 工具注册（主进程扩展）

**文件**: `electron/extension-tools/agent-definitions.ts`（追加）

在现有 `extensionAgentTools` 数组中追加以下工具：

```typescript
// ========== 浏览器 Agent 工具 ==========

const webFetchTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'web_fetch',
      description: '获取指定 URL 的网页内容。返回网页的正文文本，自动提取主要内容区域。当需要了解某个网页的内容时使用此工具。',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: '要获取的网页 URL' },
          format: {
            type: 'string',
            enum: ['text', 'markdown'],
            description: '返回格式：text（纯文本）或 markdown，默认 markdown',
          },
          max_length: { type: 'number', description: '返回内容的最大字符数，默认 5000' },
        },
        required: ['url'],
      },
    },
  },
  execute: async (args, db) => {
    try {
      const response = await fetch(args.url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        },
        signal: AbortSignal.timeout(15000),
      });

      if (!response.ok) {
        return `获取网页失败: HTTP ${response.status}`;
      }

      const html = await response.text();
      const { JSDOM } = require('jsdom');
      const { Readability } = require('@mozilla/readability');
      const TurndownService = require('turndown');

      const dom = new JSDOM(html, { url: args.url });
      const reader = new Readability(dom.window.document);
      const article = reader.parse();

      const format = args.format || 'markdown';
      const maxLength = args.max_length || 5000;

      let content: string;
      let title: string = dom.window.document.title || args.url;

      if (article && article.textContent && article.textContent.trim().length > 100) {
        title = article.title || title;
        if (format === 'markdown') {
          const turndown = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced' });
          content = turndown.turndown(article.content);
        } else {
          content = article.textContent;
        }
      } else {
        // 兜底：提取 body 文本
        const body = dom.window.document.body;
        if (body) {
          const clone = body.cloneNode(true) as HTMLElement;
          ['script', 'style', 'nav', 'header', 'footer', 'aside'].forEach(tag => {
            clone.querySelectorAll(tag).forEach(el => el.remove());
          });
          content = (clone.textContent || '').replace(/\s+/g, ' ').trim();
        } else {
          content = '';
        }
      }

      if (content.length > maxLength) {
        content = content.substring(0, maxLength) + `\n\n[...内容已截断，共 ${content.length} 字符]`;
      }

      // 记录浏览历史
      try {
        const id = randomUUID();
        const now = new Date().toISOString();
        db.run(
          `INSERT INTO browser_history (id, url, title, visited_at) VALUES (?, ?, ?, ?)`,
          [id, args.url, title, now]
        );
      } catch { /* ignore */ }

      return `标题: ${title}\nURL: ${args.url}\n\n${content}`;
    } catch (err: any) {
      return `获取网页失败: ${err.message}`;
    }
  },
};

const webSearchTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'web_search',
      description: '搜索互联网，返回搜索结果列表。每个结果包含标题、链接和摘要。当需要查找网络上的信息时使用此工具。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '搜索关键词' },
          count: { type: 'number', description: '返回结果数量，默认 5，最大 10' },
        },
        required: ['query'],
      },
    },
  },
  execute: async (args) => {
    try {
      const count = Math.min(args.count || 5, 10);
      // 使用多引擎降级搜索（Bing → 百度 → 浏览器自动化）
      const { results, backend } = await searchWithFallback(args.query, count);

      if (results.length === 0) {
        return `未找到与「${args.query}」相关的搜索结果`;
      }

      const formatted = results.map((r: any, i: number) =>
        `${i + 1}. ${r.title}\n   链接: ${r.url}\n   摘要: ${r.snippet || '无'}`
      );

      return `搜索「${args.query}」的结果 (via ${backend}):\n\n${formatted.join('\n\n')}`;
    } catch (err: any) {
      return `搜索失败: ${err.message}`;
    }
  },
};

const webOpenTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'web_open',
      description: '在浏览器中打开指定 URL。当用户需要查看完整网页内容，或需要交互式浏览时使用。默认在内置浏览器中打开。',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: '要打开的网页 URL' },
          target: {
            type: 'string',
            enum: ['internal', 'external'],
            description: 'internal=内置浏览器打开，external=系统默认浏览器打开。默认 internal',
          },
        },
        required: ['url'],
      },
    },
  },
  execute: async (args) => {
    // 返回特殊标记，由 Agent Loop 拦截并通过 IPC 处理
    return `__BROWSER_OPEN__:${args.url}:${args.target || 'internal'}`;
  },
};
```

### 4.6 前端工具定义

**文件**: `src/tools/browser/index.ts`

```typescript
import type { ToolDefinition } from '../../toolbox/types';

export const browserTool: ToolDefinition = {
  id: 'browser',
  name: '内置浏览器',
  description: '浏览互联网、搜索信息，Agent 可获取网页内容并打开网页',
  category: 'productivity',
  version: '1.0.0',
  isPremium: true,

  sidebar: {
    id: 'browser',
    icon: 'Globe',
    label: '浏览器',
    order: 50,
    component: 'BrowserView',
  },

  agentFunctions: [
    {
      type: 'function',
      function: {
        name: 'web_fetch',
        description: '获取指定 URL 的网页内容',
        parameters: {
          type: 'object',
          properties: {
            url: { type: 'string', description: '要获取的网页 URL' },
            format: { type: 'string', enum: ['text', 'markdown'], description: '返回格式，默认 markdown' },
            max_length: { type: 'number', description: '最大字符数，默认 5000' },
          },
          required: ['url'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'web_search',
        description: '搜索互联网',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: '搜索关键词' },
            count: { type: 'number', description: '结果数量，默认 5' },
          },
          required: ['query'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'web_open',
        description: '在浏览器中打开指定 URL',
        parameters: {
          type: 'object',
          properties: {
            url: { type: 'string', description: '要打开的网页 URL' },
            target: { type: 'string', enum: ['internal', 'external'], description: '打开方式' },
          },
          required: ['url'],
        },
      },
    },
  ],

  agentHandlers: {
    web_fetch: async (args: any) => {
      const result = await window.electron.browser.fetchUrl(
        args.url, args.format, args.max_length
      );
      if (!result.success) return result.error;
      const data = result.data;
      return `标题: ${data.title}\nURL: ${data.url}\n\n${data.content}`;
    },
    web_search: async (args: any) => {
      const result = await window.electron.browser.search(args.query, args.count);
      if (!result.success) return result.error;
      return result.data.map((r: any, i: number) =>
        `${i + 1}. ${r.title}\n   链接: ${r.url}\n   摘要: ${r.snippet}`
      ).join('\n\n');
    },
    web_open: async (args: any) => {
      if (args.target === 'external') {
        await window.electron.browser.openExternal(args.url);
        return `已在外部浏览器中打开: ${args.url}`;
      }
      await window.electron.browser.open(args.url);
      return `已在内置浏览器中打开: ${args.url}`;
    },
  },

  onEnable: async () => {
    console.log('[Browser] Tool enabled');
  },

  onDisable: async () => {
    // 禁用时关闭浏览器窗口
    try {
      await window.electron.browser.close();
    } catch { /* ignore */ }
    console.log('[Browser] Tool disabled, browser closed');
  },
};
```

### 4.7 前端视图组件

**文件**: `src/tools/browser/BrowserView.vue`

浏览器工具的侧边栏视图，作为浏览器窗口的控制面板：

```
┌─────────────────────────────────┐
│  🌐 浏览器                      │
│─────────────────────────────────│
│  [URL 输入框          ] [前往]  │
│                                 │
│  ┌─ 快捷操作 ─────────────────┐ │
│  │ [打开浏览器窗口]           │ │
│  │ [搜索互联网]               │ │
│  └────────────────────────────┘ │
│                                 │
│  ┌─ 书签 ─────────────────────┐ │
│  │ 📄 GitHub           github │ │
│  │ 📄 MDN         developer. │ │
│  │ [+ 添加书签]               │ │
│  └────────────────────────────┘ │
│                                 │
│  ┌─ 最近浏览 ─────────────────┐ │
│  │ • Example Page  10:30      │ │
│  │ • Another Site  09:15      │ │
│  │ [查看全部] [清除历史]       │ │
│  └────────────────────────────┘ │
└─────────────────────────────────┘
```

> 组件实现为控制面板角色，实际网页浏览在独立 BrowserWindow 中进行。

### 4.8 Preload 脚本

**文件**: `electron/browser-preload.ts`（浏览器窗口专用）

```typescript
import { contextBridge, ipcRenderer } from 'electron';

/**
 * 浏览器窗口专用 preload
 * 仅暴露浏览器导航相关 API，不暴露任何文件系统或数据库访问
 */
contextBridge.exposeInMainWorld('browserAPI', {
  navigate: (url: string) => ipcRenderer.send('browser-internal:navigate', url),
  goBack: () => ipcRenderer.send('browser-internal:go-back'),
  goForward: () => ipcRenderer.send('browser-internal:go-forward'),
  reload: () => ipcRenderer.send('browser-internal:reload'),
  getCurrentURL: () => ipcRenderer.invoke('browser-internal:get-current-url'),
  onNavigationUpdate: (callback: (data: { url: string; canGoBack: boolean; canGoForward: boolean }) => void) =>
    ipcRenderer.on('browser:navigation-event', (_event, data) => callback(data)),
});
```

**文件**: `electron/preload.ts`（主窗口，追加浏览器相关 API）

```typescript
// 在现有 electron 对象中追加：
browser: {
  fetchUrl: (url: string, format?: string, maxLength?: number) =>
    ipcRenderer.invoke('browser:fetch-url', { url, format, max_length: maxLength }),
  search: (query: string, count?: number) =>
    ipcRenderer.invoke('browser:search', { query, count }),
  open: (url?: string) =>
    ipcRenderer.invoke('browser:open', { url }),
  close: () =>
    ipcRenderer.invoke('browser:close'),
  navigate: (url: string) =>
    ipcRenderer.invoke('browser:navigate', { url }),
  goBack: () =>
    ipcRenderer.invoke('browser:go-back'),
  goForward: () =>
    ipcRenderer.invoke('browser:go-forward'),
  reload: () =>
    ipcRenderer.invoke('browser:reload'),
  getCurrentUrl: () =>
    ipcRenderer.invoke('browser:get-current-url'),
  isOpen: () =>
    ipcRenderer.invoke('browser:is-open'),
  openExternal: (url: string) =>
    ipcRenderer.invoke('browser:open-external', { url }),
  getBookmarks: () =>
    ipcRenderer.invoke('browser:get-bookmarks'),
  addBookmark: (url: string, title: string, folder?: string) =>
    ipcRenderer.invoke('browser:add-bookmark', { url, title, folder }),
  removeBookmark: (id: string) =>
    ipcRenderer.invoke('browser:remove-bookmark', { id }),
  getHistory: (options?: { limit?: number; offset?: number; keyword?: string }) =>
    ipcRenderer.invoke('browser:get-history', options),
  clearHistory: () =>
    ipcRenderer.invoke('browser:clear-history'),
  onNavigationEvent: (callback: (data: any) => void) =>
    ipcRenderer.on('browser:navigation-event', (_event, data) => callback(data)),
  onClosed: (callback: () => void) =>
    ipcRenderer.on('browser:closed', () => callback()),
},
```

---

## 五、数据库 Schema 扩展

在 `electron/db.ts` 的 `schema` 变量中追加：

```sql
-- 浏览器书签表
CREATE TABLE IF NOT EXISTS browser_bookmarks (
  id TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  title TEXT NOT NULL,
  favicon_url TEXT,
  folder TEXT,
  sort_order INTEGER DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT
);

-- 浏览历史表
CREATE TABLE IF NOT EXISTS browser_history (
  id TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  title TEXT,
  favicon_url TEXT,
  visit_count INTEGER DEFAULT 1,
  visited_at TEXT NOT NULL
);

-- 浏览器搜索历史表（可选）
CREATE TABLE IF NOT EXISTS browser_search_history (
  id TEXT PRIMARY KEY,
  query TEXT NOT NULL,
  result_count INTEGER,
  searched_at TEXT NOT NULL
);
```

---

## 六、安全性设计

### 6.1 威胁模型与防护

| 威胁 | 风险等级 | 防护措施 |
|------|---------|---------|
| 恶意网页执行 JS 获取本地数据 | 🔴 高 | 浏览器窗口禁用 Node.js + 启用沙箱 + 上下文隔离 |
| XSS 攻击注入主进程 | 🔴 高 | 浏览器窗口使用独立 preload，不暴露任何系统 API |
| 钓鱼网站窃取凭据 | 🟡 中 | URL 栏显示完整域名 + 安全指示器（HTTPS 锁图标） |
| 恶意弹窗/重定向 | 🟡 中 | `setWindowOpenHandler` 拦截所有新窗口请求 |
| Agent 被诱导访问恶意 URL | 🟡 中 | URL 白名单/黑名单 + 域名安全检查 |
| 浏览历史泄露 | 🟢 低 | 本地 SQLite 加密存储 + 可一键清除 |

### 6.2 浏览器窗口安全配置

```typescript
webPreferences: {
  nodeIntegration: false,              // 禁用 Node.js
  contextIsolation: true,              // 启用上下文隔离
  sandbox: true,                       // 启用沙箱模式
  webviewTag: false,                   // 禁用 webview 标签
  webSecurity: true,                   // 启用同源策略
  allowRunningInsecureContent: false,  // 禁止混合内容
  enableRemoteModule: false,           // 禁用 remote 模块
  navigateOnDragDrop: false,           // 禁止拖拽导航
}
```

### 6.3 Agent URL 安全策略

```typescript
// 禁止访问的协议和域名
const BLOCKED_PROTOCOLS = ['file:', 'data:', 'javascript:'];
const BLOCKED_DOMAINS = ['localhost', '127.0.0.1', '0.0.0.0'];

function isURLSafe(url: string): { safe: boolean; reason?: string } {
  try {
    const parsed = new URL(url);
    
    // 协议检查
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      return { safe: false, reason: `不支持的协议: ${parsed.protocol}` };
    }
    
    // 域名检查
    if (BLOCKED_DOMAINS.includes(parsed.hostname)) {
      return { safe: false, reason: '不允许访问本地地址' };
    }
    
    return { safe: true };
  } catch {
    return { safe: false, reason: '无效的 URL 格式' };
  }
}
```

---

## 七、新增依赖

| 包名 | 用途 | 大小 | 必要性 |
|------|------|------|--------|
| `@mozilla/readability` | 提取网页正文内容 | ~50KB | 必需 |
| `turndown` | HTML 转 Markdown | ~30KB | 必需 |
| `jsdom` | 服务端 DOM 解析 | ~2MB | 必需（Readability 依赖） |

> **注意**: `jsdom` 体积较大（~2MB），但它是 `@mozilla/readability` 的必要依赖。如果对包体积敏感，可考虑替代方案：使用 Electron 内置的 `BrowserWindow` 加载页面后通过 `webContents.executeJavaScript` 提取内容，但此方案需要启动完整的浏览器进程，资源消耗更大。

### 替代方案：轻量级提取

如果不想引入 `jsdom`，可使用以下轻量方案：

```typescript
// 方案 B：使用 Electron BrowserWindow 的 offscreen 渲染
async function fetchWithElectron(url: string): Promise<string> {
  const win = new BrowserWindow({
    width: 800, height: 600,
    show: false,
    webPreferences: { offscreen: true, sandbox: true },
  });
  await win.loadURL(url);
  const text = await win.webContents.executeJavaScript('document.body.innerText');
  win.close();
  return text;
}
```

> 此方案无需额外依赖，但每次抓取需启动完整渲染进程，性能较差。建议作为 V1 的快速实现方案，后续再切换到 `jsdom + Readability`。

---

## 八、文件变更清单

### 新增文件

| 文件路径 | 说明 |
|---------|------|
| `electron/browser/browser-window-manager.ts` | 浏览器窗口管理器 |
| `electron/browser/web-content-extractor.ts` | 网页内容提取器 |
| `electron/extension-tools/browser-handlers.ts` | 浏览器 IPC 处理器 |
| `electron/extension-tools/browser-agent-tools.ts` | 浏览器 Agent 工具定义 |
| `electron/browser-preload.ts` | 浏览器窗口专用 preload |
| `src/tools/browser/index.ts` | 前端工具定义 |
| `src/tools/browser/BrowserView.vue` | 浏览器控制面板组件 |

### 修改文件

| 文件路径 | 变更内容 |
|---------|---------|
| `electron/main.ts` | 引入 `registerBrowserHandlers`，传入 `mainWindow` |
| `electron/db.ts` | 追加 `browser_bookmarks`、`browser_history`、`browser_search_history` 表 |
| `electron/preload.ts` | 追加 `browser` 命名空间的 IPC 接口 |
| `electron/extension-tools/agent-definitions.ts` | 追加 `web_fetch`、`web_search`、`web_open` 工具 |
| `src/toolbox/register.ts` | 注册 `browserTool` |
| `src/toolbox/icon-resolver.ts` | 添加 `Globe` 图标映射 |
| `src/App.vue` | 添加 `BrowserView` 组件映射 |
| `package.json` | 添加 `@mozilla/readability`、`turndown`、`jsdom` 依赖 |

---

## 九、Agent Loop 集成

### 9.1 `__BROWSER_OPEN__` 标记处理

在 [llm.ts](file:///d:/project/kikoai_plus/electron/llm.ts) 的 Agent Loop 中，需要拦截 `__BROWSER_OPEN__` 标记（类似现有的 `__EMOTION__` 标记处理模式）：

```typescript
// 在 runAgentLoop 的工具执行结果处理中追加：
if (toolResult && toolResult.startsWith('__BROWSER_OPEN__:')) {
  const parts = toolResult.split(':');
  const url = parts.slice(1, -1).join(':'); // URL 可能包含冒号
  const target = parts[parts.length - 1];

  if (target === 'external') {
    shell.openExternal(url);
  } else {
    // 通知主进程打开内置浏览器
    browserManager?.createBrowserWindow(url);
  }

  toolResult = `已在${target === 'external' ? '外部' : '内置'}浏览器中打开: ${url}`;
}
```

---

## 十、实施路线图

### Phase 1：Agent 网页能力（核心价值）

**目标**: Agent 可获取网页内容和搜索互联网

1. 添加 `@mozilla/readability`、`turndown`、`jsdom` 依赖
2. 实现 `WebContentExtractor`
3. 实现 `web_fetch` 和 `web_search` Agent 工具
4. 在 `agent-definitions.ts` 中注册
5. 在 `preload.ts` 中暴露 `browser.fetchUrl` 和 `browser.search`
6. 测试 Agent 网页抓取和搜索功能

### Phase 2：内置浏览器窗口

**目标**: 用户可在应用内浏览网页

1. 实现 `BrowserWindowManager`
2. 创建 `browser-preload.ts`
3. 实现 `browser-handlers.ts` IPC 处理器
4. 创建 `BrowserView.vue` 控制面板
5. 注册 `browserTool` 到 ToolboxStore
6. 在 `main.ts` 中初始化
7. 测试浏览器窗口打开/关闭/导航

### Phase 3：书签与历史

**目标**: 完善浏览器体验

1. 扩展数据库 Schema
2. 实现书签管理功能
3. 实现浏览历史功能
4. 在 `BrowserView.vue` 中展示书签和历史
5. 实现 `web_open` Agent 工具

---

## 十一、风险与缓解

| 风险 | 概率 | 影响 | 缓解措施 |
|------|------|------|---------|
| Bing/百度 HTML 结构变更或反爬 | 中 | 搜索功能不可用 | 多引擎降级 + 浏览器自动化兜底 |
| jsdom 在 Electron 打包后体积过大 | 低 | 安装包变大 ~2MB | 可切换到 Electron offscreen 渲染方案 |
| 部分网站反爬虫机制 | 高 | web_fetch 返回空/错误内容 | 设置合理 User-Agent + 超时重试 + 降级策略 |
| 浏览器窗口安全漏洞 | 低 | 潜在安全风险 | 严格沙箱 + 独立 preload + 安全配置 |
| Readability 对非文章页面提取效果差 | 中 | 返回内容质量低 | 多策略提取 + 语义标签兜底 |

---

## 十二、待评估决策点

请评估以下设计决策，确认后即可进入实施阶段：

| # | 决策点 | 选项 | 建议 |
|---|--------|------|------|
| D1 | 网页内容提取方案 | A. jsdom + Readability（高质量，体积大）<br>B. Electron offscreen 渲染（零依赖，性能差）<br>C. 两者结合（先 B 快速上线，后 A 优化） | **B**（V1 零依赖优先） |
| D2 | 搜索引擎后端 | A. Bing HTML 直接抓取（国内可用）<br>B. 多引擎降级（Bing → 百度 → 浏览器自动化）<br>C. 浏览器自动化（最可靠）<br>D. 可配置（用户选择搜索引擎） | **B**（兼顾速度与可靠性） |
| D3 | 浏览器窗口方案 | A. 独立 BrowserWindow（推荐）<br>B. WebContentsView 嵌入 | **A** |
| D4 | 是否标记为 Premium 功能 | A. 是（isPremium: true）<br>B. 否（isPremium: false） | **A** |
| D5 | V1 是否包含书签/历史 | A. 包含<br>B. 不包含，后续迭代 | **B**（V1 聚焦核心） |
| D6 | 浏览器窗口是否支持多标签 | A. 支持<br>B. 不支持（单页浏览） | **B**（V1 简化） |

---

## 附录 A：搜索引擎后端方案深度评估

### A.1 问题背景

原方案 D2 建议使用 DuckDuckGo HTML 作为搜索后端，但在国内网络环境下：

- **DuckDuckGo** — 不可用（被墙）
- **Google CSE** — 不可用（被墙）
- **SearXNG** — 需要自建部署，用户门槛高
- **Bing Search API** — 微软已于 2025 年 8 月 11 日正式退役，不再提供官方 API

因此需要重新评估适合国内环境的搜索方案。

### A.2 可选方案对比

| # | 方案 | 原理 | 国内可用 | 速度 | 可靠性 | 依赖 | 推荐度 |
|---|------|------|---------|------|--------|------|--------|
| S1 | Bing HTML 直接抓取 | HTTP fetch `cn.bing.com/search?q=xxx`，解析 HTML | ✅ | ⚡ 快 | ⚠️ 中 | 无 | ⭐⭐⭐⭐ |
| S2 | 百度 HTML 直接抓取 | HTTP fetch `baidu.com/s?wd=xxx`，解析 HTML | ✅ | ⚡ 快 | ⚠️ 中 | 无 | ⭐⭐⭐ |
| S3 | Electron 浏览器自动化 | 启动隐藏 BrowserWindow → 加载搜索页 → executeJavaScript 提取结果 | ✅ | 🐢 慢 | ✅ 高 | 无 | ⭐⭐⭐⭐ |
| S4 | 多引擎 + 自动降级 | S1 → S2 → S3 逐级降级 | ✅ | ⚡→🐢 | ✅ 最高 | 无 | ⭐⭐⭐⭐⭐ |
| S5 | OpenSerp 本地部署 | Docker 部署开源搜索聚合服务 | ✅ | ⚡ 快 | ✅ 高 | Docker | ⭐⭐ |
| S6 | 第三方付费 API | ScrapingBee/SerpApi 等 | ✅ | ⚡ 快 | ✅ 高 | API Key + 付费 | ⭐⭐ |

### A.3 方案详细分析

#### S1：Bing HTML 直接抓取（推荐首选）

**原理**：直接 HTTP 请求 `https://cn.bing.com/search?q=xxx`，解析返回的 HTML 提取搜索结果。

**Bing 搜索结果 HTML 结构**（稳定选择器）：

```html
<li class="b_algo">
  <h2><a href="https://example.com">标题</a></h2>
  <div class="b_caption">
    <p>摘要内容...</p>
    <cite>example.com</cite>
  </div>
</li>
```

**优点**：
- 国内可直接访问 `cn.bing.com`
- 无需任何外部依赖和 API Key
- 响应速度快（纯 HTTP 请求，~1-2 秒）
- Bing 搜索结果 HTML 结构相对稳定，`li.b_algo` 选择器长期有效

**风险与应对**：

| 风险 | 说明 | 应对 |
|------|------|------|
| TLS 指纹检测 | Bing 可能检测非浏览器 TLS 指纹返回 403 | Electron 的 `net.fetch` 使用 Chromium 网络栈，TLS 指纹与真实浏览器一致 |
| URL 重定向 | Bing 搜索结果链接是 `bing.com/ck/a?...` 重定向格式 | 解码 `u=a1<base64url>` 参数获取真实 URL |
| 反爬频率限制 | 高频请求可能触发验证码 | Agent 场景请求频率低（用户对话触发），风险极小 |
| HTML 结构变更 | Bing 可能调整页面结构 | 多选择器兜底 + 定期维护 |

**关键实现细节**：使用 Electron 的 `net.fetch` 而非 Node.js 的 `fetch`，因为 `net.fetch` 走 Chromium 网络栈，TLS 指纹与真实浏览器一致，可有效绕过 TLS 指纹检测。

```typescript
import { net } from 'electron';

// 使用 Electron net.fetch 而非 Node.js fetch
// Chromium 网络栈的 TLS 指纹与真实浏览器一致
const response = await net.fetch(`https://cn.bing.com/search?q=${encodeURIComponent(query)}`, {
  headers: {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
  },
});
```

#### S2：百度 HTML 直接抓取（备选）

**原理**：HTTP 请求 `https://www.baidu.com/s?wd=xxx`，解析 HTML。

**百度搜索结果 HTML 结构**：

```html
<div class="result c-container">
  <h3 class="t"><a href="https://www.baidu.com/link?url=...">标题</a></h3>
  <span class="content-right_8Zs40">摘要内容...</span>
</div>
```

**优点**：
- 国内最主流搜索引擎，中文搜索质量最高
- 无需任何外部依赖

**缺点**：
- 百度反爬较为严格，频繁请求可能触发验证码
- HTML 结构变化较频繁
- 搜索结果链接是 `baidu.com/link?url=...` 重定向格式，需额外请求获取真实 URL
- 搜索结果中广告比例较高，需要过滤

**建议**：作为 Bing 的降级备选，仅在 Bing 不可用时启用。

#### S3：Electron 浏览器自动化（你提出的方案）

**原理**：启动一个隐藏的 BrowserWindow → 加载搜索引擎页面 → 等待渲染完成 → 通过 `executeJavaScript` 提取搜索结果。

```typescript
/**
 * 使用 Electron BrowserWindow 自动化搜索
 * 优势：真实浏览器环境，绕过所有反爬检测
 */
async function searchWithBrowser(query: string, engine: 'bing' | 'baidu' = 'bing'): Promise<SearchResult[]> {
  const searchUrl = engine === 'bing'
    ? `https://cn.bing.com/search?q=${encodeURIComponent(query)}`
    : `https://www.baidu.com/s?wd=${encodeURIComponent(query)}`;

  // 创建隐藏的浏览器窗口
  const searchWin = new BrowserWindow({
    width: 1280,
    height: 800,
    show: false,  // 不显示窗口
    webPreferences: {
      offscreen: true,
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  try {
    // 加载搜索页面
    await searchWin.webContents.loadURL(searchUrl);

    // 等待搜索结果加载完成
    await new Promise(resolve => setTimeout(resolve, 2000));

    // 通过 JavaScript 提取搜索结果
    const results = await searchWin.webContents.executeJavaScript(`
      (function() {
        const results = [];
        // Bing 选择器
        document.querySelectorAll('li.b_algo').forEach((el, i) => {
          if (i >= 10) return;
          const titleEl = el.querySelector('h2 a');
          const snippetEl = el.querySelector('.b_caption p');
          if (titleEl) {
            results.push({
              title: titleEl.textContent.trim(),
              url: titleEl.href,
              snippet: snippetEl ? snippetEl.textContent.trim() : '',
            });
          }
        });
        // 百度选择器（降级）
        if (results.length === 0) {
          document.querySelectorAll('.result.c-container').forEach((el, i) => {
            if (i >= 10) return;
            const titleEl = el.querySelector('h3 a');
            const snippetEl = el.querySelector('.content-right_8Zs40') || el.querySelector('.c-abstract');
            if (titleEl) {
              results.push({
                title: titleEl.textContent.trim(),
                url: titleEl.href,
                snippet: snippetEl ? snippetEl.textContent.trim() : '',
              });
            }
          });
        }
        return results;
      })()
    `);

    return results || [];
  } finally {
    searchWin.close();
  }
}
```

**优点**：
- ✅ **真实浏览器环境**：TLS 指纹、JS 执行、Cookie 全部与真实用户一致，绕过所有反爬检测
- ✅ **零外部依赖**：利用 Electron 自身能力，不需要 jsdom/puppeteer
- ✅ **支持任意搜索引擎**：只需更换 URL，即可适配 Bing/百度/搜狗等
- ✅ **处理 JS 渲染页面**：某些搜索结果页面需要 JS 渲染，此方案天然支持
- ✅ **国内完全可用**：加载的是真实的 Bing/百度页面

**缺点**：
- ⚠️ **速度较慢**：每次搜索需启动浏览器进程 + 加载页面 + 等待渲染（~3-5 秒）
- ⚠️ **资源消耗**：每个搜索请求占用一个浏览器进程的内存（~100-200MB）
- ⚠️ **并发限制**：不宜同时启动多个搜索窗口

**可行性结论**：✅ **完全可行**，且是最可靠的方案。速度和资源问题在 Agent 场景下可接受（Agent 搜索频率低，用户可容忍 3-5 秒等待）。

#### S4：多引擎 + 自动降级（推荐最终方案）

**策略**：按优先级尝试多个搜索后端，自动降级到下一个可用方案。

```
搜索请求
  │
  ▼
[S1] net.fetch → cn.bing.com（最快，~1-2s）
  │ 失败/超时/被拦截
  ▼
[S2] net.fetch → baidu.com（备选，~1-2s）
  │ 失败/超时/被拦截
  ▼
[S3] BrowserWindow 自动化（最可靠，~3-5s）
  │
  ▼
返回搜索结果
```

**实现架构**：

```typescript
// electron/browser/search-engine.ts

import { BrowserWindow, net } from 'electron';

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

export type SearchEngine = 'bing' | 'baidu';

interface SearchBackend {
  name: string;
  search: (query: string, count: number) => Promise<SearchResult[]>;
}

/** S1: Bing HTML 直接抓取 */
const bingHtmlBackend: SearchBackend = {
  name: 'bing-html',
  search: async (query, count) => {
    const url = `https://cn.bing.com/search?q=${encodeURIComponent(query)}&count=${count}`;
    const response = await net.fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      },
      signal: AbortSignal.timeout(10000),
    });

    if (!response.ok) throw new Error(`Bing HTTP ${response.status}`);

    const html = await response.text();
    return parseBingHtml(html, count);
  },
};

/** S2: 百度 HTML 直接抓取 */
const baiduHtmlBackend: SearchBackend = {
  name: 'baidu-html',
  search: async (query, count) => {
    const url = `https://www.baidu.com/s?wd=${encodeURIComponent(query)}&rn=${count}`;
    const response = await net.fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept-Language': 'zh-CN,zh;q=0.9',
      },
      signal: AbortSignal.timeout(10000),
    });

    if (!response.ok) throw new Error(`Baidu HTTP ${response.status}`);

    const html = await response.text();
    return parseBaiduHtml(html, count);
  },
};

/** S3: 浏览器自动化搜索 */
const browserAutoBackend: SearchBackend = {
  name: 'browser-automation',
  search: async (query, count) => {
    return searchWithBrowser(query, 'bing', count);
  },
};

/** 搜索后端优先级链 */
const backends: SearchBackend[] = [
  bingHtmlBackend,
  baiduHtmlBackend,
  browserAutoBackend,
];

/** 统一搜索入口：自动降级 */
export async function searchWithFallback(
  query: string,
  count: number = 5
): Promise<{ results: SearchResult[]; backend: string }> {
  let lastError: Error | null = null;

  for (const backend of backends) {
    try {
      const results = await backend.search(query, count);
      if (results && results.length > 0) {
        console.log(`[Search] Success with ${backend.name}, got ${results.length} results`);
        return { results, backend: backend.name };
      }
    } catch (e: any) {
      console.warn(`[Search] Backend ${backend.name} failed:`, e.message);
      lastError = e;
    }
  }

  throw lastError || new Error('所有搜索后端均失败');
}
```

### A.4 方案推荐

| 场景 | 推荐方案 | 理由 |
|------|---------|------|
| **V1 快速上线** | S1（Bing HTML） | 最简单、最快、国内可用，Agent 场景请求频率低不易触发反爬 |
| **V1 稳健版** | S4（多引擎降级） | 最大可用性，自动适配各种网络环境 |
| **用户指定搜索引擎** | S3（浏览器自动化） | 最灵活，支持任意搜索引擎，最可靠 |

### A.5 D2 决策点更新建议

| # | 决策点 | 更新选项 | 更新建议 |
|---|--------|---------|---------|
| D2 | 搜索引擎后端 | A. Bing HTML 直接抓取（国内可用）<br>B. 多引擎降级（Bing → 百度 → 浏览器自动化）<br>C. 浏览器自动化（最可靠）<br>D. 可配置（用户在设置中选择搜索引擎） | **B**（多引擎降级，兼顾速度与可靠性） |

> **补充说明**：方案 D（可配置）可在 B 的基础上实现，在设置页面提供搜索引擎选项，默认使用多引擎降级策略，用户也可手动指定固定使用某个搜索引擎。

---

## 附录 B：用户界面方案设计

> 详见 [browser-ui-design.md](./browser-ui-design.md)

核心决策：选择 **AI 增强浏览器方案**（方案 B），分阶段实现。V1 聚焦搜索/URL 一体化输入框 + 主窗口内嵌 BrowserView，后续逐步增加划词工具、AI 对话侧边栏、知识库联动等能力。
