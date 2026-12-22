import { app, BrowserWindow, ipcMain, screen, shell, Notification, protocol, net } from 'electron';
import path from 'path';
import { pathToFileURL } from 'url';
import { initDB, getDB } from './db';
import { initLLM } from './llm';
import { initHistory } from './history';
import { initKnowledgeBase } from './knowledge-base';
import { initProfile } from './profile';
import { registerVaultHandlers, vaultService } from './vault-service';
import { registerWorkspaceHandlers, workspaceService } from './workspace-service';
import { registerCacheHandlers } from './cache-manager';
import { registerConfigStatusHandlers } from './config-status';
// 复用 vault-image-service 的附件目录配置与路径解析能力
import {
  setAttachmentsFolder as vaultSetAttachmentsFolder,
  resolveImagePath as vaultResolveImagePath,
} from './vault-image-service';
import { vaultWatcher } from './vault-watcher';
import { vaultSearchEngine } from './vault-search';
import { registerMemoHandlers } from './extension-tools/memo-handlers';
import { registerTodoHandlers } from './extension-tools/todo-handlers';
import { registerSchedulerHandlers } from './extension-tools/scheduler-service';
import { registerCommunicationHandlers } from './extension-tools/communication-service';
import { BrowserWindowManager } from './browser/browser-window-manager';
import { registerBrowserHandlers } from './extension-tools/browser-handlers';
import { createBrowserAgentTools } from './extension-tools/browser-agent-tools';
import { dynamicToolRegistry } from './toolbox-service';
import { agentTools } from './agent-tools';
import { extensionAgentTools } from './extension-tools/agent-definitions';
import { memoryAgentTools } from './extension-tools/memory-agent-tools';
import { initMemoryService } from './memory-service';
import { capabilityRegistry } from './capability-registry';
import { registerCapabilityHandlers } from './extension-tools/capability-handlers';
import { capabilityAgentTools } from './extension-tools/capability-agent-tools';
import { registerAttachmentHandlers } from './attachment-service';
import { registerHeartbeatHandlers, stopHeartbeat } from './extension-tools/heartbeat-service';
import { handoffAgentTool, registerHandoffHandlers } from './extension-tools/handoff-service';
// 仪表盘聚合服务（只读：把各模块数据汇总成一个 overview 返回前端）
import { registerDashboardHandlers } from './dashboard-service';
import { registerVisionHandlers, visionAgentTools } from './extension-tools/vision-agent-tools';
import { agentEnhancementTools } from './extension-tools/agent-enhancement-tools';
// 远程会话服务（WS，远程对话方案 P1）：HTTP+WS+配对认证+频控
import { registerRemoteSessionHandlers, stopRemoteSessionService } from './extension-tools/remote-session-service';
import { initAAARuntime } from './aaa-runtime';
import { initTaskWorkspace } from './task-workspace';
// 主窗口唤醒器：供通知点击等「可能没有窗口」的场景复用（Mac 关窗不退出时必需）
import { setMainWindowActivator } from './window-activation';
// P0 状态总线：统一广播 + 聚合状态快照（mini 常驻窗口的数据来源）
import { registerAgentStatusHandlers } from './agent-status-bus';
// P1 窗口三态：完整窗口 / mini 常驻 / 托盘
// mini 窗口 IPC 与显示器变化监听（同一模块，合并引入）
import { registerMiniWindowHandlers, registerMiniDisplayWatchers } from './mini-window';
import {
  registerWindowModeHandlers,
  setMainWindowController,
  applyWindowMode,
  enterBackgroundMode,
  isQuitting,
  markQuitting,
} from './window-mode';
import { createTray, destroyTray } from './tray-manager';
// MCP 客户端模块（设计方案见 MCP客户端设计方案.md）：连接生命周期 + IPC handlers
import { initMcpModule, shutdownAll as shutdownMcp } from './mcp/mcp-client-manager';
import { registerMcpHandlers } from './mcp/mcp-handlers';

process.env.DIST = path.join(__dirname, '../dist');
process.env.PUBLIC = app.isPackaged ? process.env.DIST : path.join(__dirname, '../public');

/**
 * 注册自定义协议为「特权协议」
 * - vault-image://  —— 笔记仓库附件图片
 * - workspace-image:// —— 任务工作空间图片（Agent 下载的图片在 Widget 中展示）
 * - 必须在 app.whenReady() 之前调用，否则不生效
 * - privileges 配置：
 *   - standard：作为标准协议解析（支持 host + pathname）
 *   - supportFetchAPI：允许 fetch/img.src 等接口访问
 *   - stream：以流式响应（适合大图）
 */
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'vault-image',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      bypassCSP: false,
    },
  },
  {
    scheme: 'workspace-image',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      bypassCSP: false,
    },
  },
]);

let win: BrowserWindow | null;
let browserManager: BrowserWindowManager | null = null;
const isDev = !app.isPackaged;
const devUrl = process.env.VITE_DEV_SERVER_URL || 'http://localhost:5173';

/**
 * 单实例锁：禁止软件多开，同一时刻只允许一个实例运行
 * - 必须在创建任何 BrowserWindow 之前调用；只有第一个进程能拿到锁，
 *   后续启动的进程 requestSingleInstanceLock() 返回 false
 * - 避免多实例同时读写同一个 SQLite 数据库、抢占远程会话服务端口、
 *   重复注册全局 IPC handler 等冲突
 * - 注意：开发调试时若已有一个实例（包括 dev 实例）在运行，新启动的进程也会直接退出
 */
const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  // 已有实例在运行：当前进程立即退出（whenReady 内的初始化逻辑也会被跳过）
  app.quit();
} else {
  /**
   * 用户重复双击图标触发第二个实例时，Electron 会把该事件派发到持锁的首个实例：
   * 这里把已存在的主窗口从最小化/隐藏状态恢复并聚焦，让用户感知到软件已经打开
   */
  app.on('second-instance', () => {
    try {
      // 窗口尚未创建或已在退出流程中被销毁时无需处理
      if (!win) return;
      // 处于 mini / 托盘模式时，用户重复启动的意图是「回到完整窗口」
      applyWindowMode('full');
    } catch (err: any) {
      // 窗口可能在关闭过程中被销毁，聚焦失败不应影响主进程稳定性
      console.warn('[Main] second-instance 聚焦主窗口失败:', err?.message || err);
    }
  });
}

function createWindow() {
  const primaryDisplay = screen.getPrimaryDisplay();
  const { workArea } = primaryDisplay;
  const windowWidth = 1024;
  // 4:3 比例：宽 1024 → 高 768
  const windowHeight = Math.min(768, workArea.height);
  
  win = new BrowserWindow({
    width: windowWidth,
    height: windowHeight,
    // 设置最小尺寸，防止窗口过度压缩导致浏览器右侧 AI 侧边栏等布局崩溃
    minWidth: 800,
    minHeight: 600,
    x: workArea.x + Math.floor((workArea.width - windowWidth) / 2),
    y: workArea.y + Math.floor((workArea.height - windowHeight) / 2),
    frame: false,
    titleBarStyle: 'hidden',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
    },
    title: 'KikoAI',
    icon: path.join(process.env.PUBLIC || '', 'icon.ico'),
    autoHideMenuBar: true,
  });

  // Open urls in the user's browser
  win.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url);
    return { action: 'deny' };
  });

  // Test active push message to Renderer-process.
  win.webContents.on('did-finish-load', () => {
    win?.webContents.send('main-process-message', (new Date).toLocaleString());
  });

  // P1：关闭按钮之外的关闭途径（Alt+F4 / 系统菜单）同样收起而不是退出，
  // 保证后台心跳与定时任务继续运行；托盘「退出」先 markQuitting 再放行。
  win.on('close', (event) => {
    if (isQuitting()) return;
    event.preventDefault();
    void enterBackgroundMode();
  });

  if (isDev) {
    win.loadURL(devUrl);
    win.webContents.openDevTools();
  } else {
    win.loadFile(path.join(__dirname, '../dist/index.html'));
  }
}

app.on('window-all-closed', () => {
  // 主窗口引用置空：showOrCreateMainWindow / activate 依赖它判断是否需要重建窗口
  win = null;
  // P1 起「窗口全关」不再等于退出：mini 与托盘都是常驻入口，
  // 退出统一由托盘「退出 KikoAI」触发（markQuitting 之后才放行 close 拦截）。
  if (isQuitting()) {
    app.quit();
    return;
  }
  // 兜底：非退出场景下所有窗口都没了（例如 mini 被销毁），
  // 至少保证托盘还在，否则会留下一个没有任何界面的后台进程。
  createTrayForBackground();
});

// 退出前清理：停止后台服务 + 回收 MCP 子进程
// （taskkill /T /F 杀整棵进程树，防 stdio 孤儿进程 R6）
app.on('will-quit', () => {
  stopHeartbeat();
  // 远程会话服务释放端口与连接
  stopRemoteSessionService();
  shutdownMcp();
  // 托盘图标需要在进程退出前释放，否则 Windows 上会残留幽灵图标
  destroyTray();
});

/**
 * 唤起主窗口：已存在则恢复/显示/聚焦，不存在则重建
 *
 * 使用场景：Dock 图标激活（activate）、系统通知点击（window-activation 模块）。
 * 重建后复用已有 BrowserWindowManager 并重新绑定窗口——不能新建实例，
 * 其构造函数会重复注册 ipcMain.handle，运行时会报 "second handler" 错误。
 */
function showOrCreateMainWindow(): void {
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    if (!win.isVisible()) win.show();
    win.focus();
    return;
  }
  createWindow();
  if (win && browserManager) {
    browserManager.attachWindow(win);
  }
}

/**
 * 创建托盘（幂等）
 *
 * 托盘是后台模式的唯一出口：mini 与主窗口都收起后，
 * 用户仍能从这里唤回窗口或真正退出进程。
 */
function createTrayForBackground(): void {
  createTray({
    onShowMain: () => { void applyWindowMode('full'); },
    onShowMini: () => { void applyWindowMode('mini'); },
    onQuit: () => {
      // 先置退出标记再 quit：否则主窗口的 close 拦截会把退出流程挡回去
      markQuitting();
      destroyTray();
      app.quit();
    },
  });
}

// 注册窗口唤醒器：macOS 关闭窗口后进程仍驻留，通知点击需要能把主窗口重新拉起来（P1-05）
setMainWindowActivator(showOrCreateMainWindow);

app.on('activate', () => {
  // 关闭窗口后点 Dock 图标：统一走唤醒器（有窗口则聚焦、无窗口则重建）
  showOrCreateMainWindow();
});

/**
 * 按当前仓库路径启动/重启文件监听并重建搜索索引
 * - vaultWatcher.start 内部会比对路径：同一目录直接跳过，变化时先停旧监听再启动
 * - 切换仓库后必须重建索引，否则搜索仍命中旧仓库内容
 */
function restartVaultServices(): void {
  const vaultPath = vaultService.getVaultPath();
  if (!vaultPath) return;
  try {
    vaultWatcher.start(vaultPath);
  } catch (err: any) {
    // 监听启动失败不应阻断索引重建与后续初始化
    console.error('[Main] 启动仓库监听失败:', err?.message || err);
  }
  vaultSearchEngine.buildIndex().catch((err: any) => {
    console.error('[Main] 构建搜索索引失败:', err?.message || err);
  });
}

app.whenReady().then(async () => {
  // 单实例锁兜底：未拿到锁的进程正处于退出流程，此处跳过全部初始化，
  // 确保第二个实例不会打开数据库、启动服务或创建窗口
  if (!gotSingleInstanceLock) return;

  // AppUserModelId 必须与 package.json 中的 appId 保持一致，
  // 否则 Windows 通知中心会直接显示该 ID 字符串而非应用正式名称
  app.setAppUserModelId('com.kikoai.agent');
  const db = initDB();
  initLLM(db);
  initHistory(db);
  initKnowledgeBase(db);
  initProfile(db);
  registerVaultHandlers();
  registerWorkspaceHandlers();
  registerCacheHandlers();
  registerConfigStatusHandlers();
  // MCP 客户端：handlers 注册 + 异步连接已启用服务器（D11：不阻塞启动）
  registerMcpHandlers(db);
  void initMcpModule(db);

  // 从数据库恢复笔记仓库配置
  try {
    const rawDb = getDB();
    const vaultRow: any = await new Promise((resolve, reject) => {
      rawDb.get('SELECT value FROM app_settings WHERE key = ?', ['vault_path'], (err: any, row: any) => {
        if (err) reject(err); else resolve(row);
      });
    });
    if (vaultRow && vaultRow.value) {
      const kikoRow: any = await new Promise((resolve, reject) => {
        rawDb.get('SELECT value FROM app_settings WHERE key = ?', ['vault_kiko_folder'], (err: any, row: any) => {
          if (err) reject(err); else resolve(row);
        });
      });
      const kikoFolder = (kikoRow && kikoRow.value) ? kikoRow.value : 'KikoAI';
      vaultService.setVaultPath(vaultRow.value, kikoFolder);
      console.log('[Main] 已恢复笔记仓库配置:', vaultRow.value);

      // 恢复附件目录名配置（与 vault_path 同处恢复，避免顺序依赖）
      const attRow: any = await new Promise((resolve, reject) => {
        rawDb.get('SELECT value FROM app_settings WHERE key = ?', ['vault_attachments_folder'], (err: any, row: any) => {
          if (err) reject(err); else resolve(row);
        });
      });
      const attachmentsFolder = (attRow && attRow.value) ? attRow.value : 'attachments';
      vaultSetAttachmentsFolder(attachmentsFolder);
      console.log('[Main] 已恢复附件目录名:', attachmentsFolder);
    }
  } catch (err) {
    console.warn('[Main] 恢复笔记仓库配置失败:', err);
  }

  /**
   * 注册 vault-image:// 协议处理器
   * - URL 格式：vault-image:///attachments/xxx.png（三斜杠，空 host）
   * - 解析 pathname 后调用 vaultResolveImagePath 解析为绝对路径并做目录穿越校验
   * - 返回本地文件的 Response（net.fetch file:// 走 Electron 内置流式读取）
   *
   * 注意：handler 必须在 app.whenReady 之后注册（protocol.handle 的限制），
   * 但 scheme 必须在 whenReady 之前 registerSchemesAsPrivileged（已在文件顶部完成）。
   */
  protocol.handle('vault-image', async (request) => {
    try {
      const url = new URL(request.url);

      // 兼容两种 URL 形态（Chromium 会把 vault-image:///xxx 标准化）：
      // 1. vault-image:///attachments/xxx.png  → host=''、pathname='/attachments/xxx.png'
      // 2. vault-image://attachments/xxx.png   → host='attachments'、pathname='/xxx.png'
      // 因此把 host 与 pathname 拼接后再去前导斜杠，得到正确的相对路径
      const hostPart = url.hostname || '';
      const pathPart = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
      const relPath = hostPart ? `${hostPart}/${pathPart}` : pathPart;

      if (!relPath) {
        return new Response('Bad request: empty path', { status: 400 });
      }

      // 解析为绝对路径并校验目录穿越
      const absPath = vaultResolveImagePath(relPath);

      // 通过 net.fetch 读取本地文件（file:// 协议），返回标准 Response 直接透传给渲染层
      // 用 pathToFileURL 生成 URL（P1-03）：手拼 'file:///' 在 Windows 盘符路径下恰好三斜杠，
      // 但 POSIX 绝对路径会拼成 file:////Users/...，且文件名中的 # ? 空格不会被转义
      const fileUrl = pathToFileURL(absPath).toString();
      const response = await net.fetch(fileUrl);
      return response;
    } catch (err: any) {
      console.error('[vault-image] 协议处理失败:', err.message);
      return new Response(`Image load failed: ${err.message}`, { status: 500 });
    }
  });

  /**
   * 注册 workspace-image:// 协议处理器
   * - URL 格式：workspace-image:///images/xxx.png（三斜杠，空 host + 相对路径）
   * - 解析 host + pathname 为相对路径，拼接 workspacePath
   * - startsWith(workspacePath) 校验防目录穿越
   * - net.fetch file:// 读取本地文件
   * - 用于任务工作空间 Widget 展示 Agent 下载的图片
   */
  protocol.handle('workspace-image', async (request) => {
    try {
      const url = new URL(request.url);

      // 兼容两种 URL 形态（Chromium 会把 workspace-image:///xxx 标准化）：
      // 1. workspace-image:///images/xxx.png  → host=''、pathname='/images/xxx.png'
      // 2. workspace-image://images/xxx.png   → host='images'、pathname='/xxx.png'
      const hostPart = url.hostname || '';
      const pathPart = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
      const relPath = hostPart ? `${hostPart}/${pathPart}` : pathPart;

      if (!relPath) {
        return new Response('Bad request: empty path', { status: 400 });
      }

      // 工作空间未配置时直接返回 503
      const wsPath = workspaceService.getWorkspacePath();
      if (!wsPath) {
        return new Response('Workspace not configured', { status: 503 });
      }

      // 解析为绝对路径并校验目录穿越（用 path.sep 兜底，避免大小写/符号链接绕过）
      const absPath = path.resolve(wsPath, decodeURIComponent(relPath));
      const normalizedWs = path.resolve(wsPath);
      if (absPath !== normalizedWs && !absPath.startsWith(normalizedWs + path.sep)) {
        return new Response('Forbidden: path outside workspace', { status: 403 });
      }

      // 通过 net.fetch 读取本地文件（file:// 协议）
      // 同样用 pathToFileURL 生成（P1-03），避免手拼产生多余斜杠、特殊字符未转义
      const fileUrl = pathToFileURL(absPath).toString();
      const response = await net.fetch(fileUrl);
      return response;
    } catch (err: any) {
      console.error('[workspace-image] 协议处理失败:', err.message);
      return new Response(`Image load failed: ${err.message}`, { status: 500 });
    }
  });

  // 从数据库恢复工作空间配置
  try {
    const rawDb = getDB();
    const wsRow: any = await new Promise((resolve, reject) => {
      rawDb.get('SELECT value FROM app_settings WHERE key = ?', ['workspace_path'], (err: any, row: any) => {
        if (err) reject(err); else resolve(row);
      });
    });
    if (wsRow && wsRow.value) {
      const policyRow: any = await new Promise((resolve, reject) => {
        rawDb.get('SELECT value FROM app_settings WHERE key = ?', ['workspace_subdir_policy'], (err: any, row: any) => {
          if (err) reject(err); else resolve(row);
        });
      });
      const maxSizeRow: any = await new Promise((resolve, reject) => {
        rawDb.get('SELECT value FROM app_settings WHERE key = ?', ['workspace_max_file_size'], (err: any, row: any) => {
          if (err) reject(err); else resolve(row);
        });
      });
      const timeoutRow: any = await new Promise((resolve, reject) => {
        rawDb.get('SELECT value FROM app_settings WHERE key = ?', ['workspace_download_timeout'], (err: any, row: any) => {
          if (err) reject(err); else resolve(row);
        });
      });
      workspaceService.setPath(
        wsRow.value,
        policyRow?.value || 'by_type',
        maxSizeRow?.value ? parseInt(maxSizeRow.value, 10) : 50,
        timeoutRow?.value ? parseInt(timeoutRow.value, 10) : 30,
      );
      console.log('[Main] 已恢复工作空间配置:', wsRow.value);
    }
  } catch (err) {
    console.warn('[Main] 恢复工作空间配置失败:', err);
  }

  // 初始化 Vault 监听和搜索
  // 回调只注册一次（不受启动时是否已配置仓库影响，首次在设置页配置也要能生效）
  vaultWatcher.onChange(async (event, filePath) => {
    if (event === 'add' || event === 'change') {
      await vaultSearchEngine.updateNote(filePath);
    } else if (event === 'unlink') {
      await vaultSearchEngine.removeNote(filePath);
    }
  });
  vaultService.onVaultPathChanged(() => restartVaultServices());
  // 已配置仓库时立即启动；未配置时 restartVaultServices 内部会直接返回
  restartVaultServices();

  registerMemoHandlers(db);
  registerTodoHandlers(db);
  registerSchedulerHandlers(db);
  registerCommunicationHandlers(db);
  registerRemoteSessionHandlers(db);
  registerVisionHandlers(db);

  // 注册浏览器模块
  // BrowserWindowManager 需要在 createWindow 之后初始化（需要主窗口实例）
  // 此处先注册 IPC handlers（延迟获取 BrowserWindowManager）
  registerBrowserHandlers(() => browserManager!);

  for (const tool of agentTools) {
    dynamicToolRegistry.registerCoreTool(tool);
  }

  for (const tool of extensionAgentTools) {
    dynamicToolRegistry.registerExtensionTool(tool);
  }

  // 注册记忆模块 Agent 工具
  for (const tool of memoryAgentTools) {
    dynamicToolRegistry.registerExtensionTool(tool);
  }

  // 注册能力中心 Agent 工具（capability_discover + capability_execute）
  for (const tool of capabilityAgentTools) {
    dynamicToolRegistry.registerExtensionTool(tool);
  }

  // 注册视觉识别 Agent 工具（vision_analyze）
  for (const tool of visionAgentTools) {
    dynamicToolRegistry.registerExtensionTool(tool);
  }

  // 注册 Agent 增强工具（research_verify, cite_source, make_plan）
  for (const tool of agentEnhancementTools) {
    dynamicToolRegistry.registerExtensionTool(tool);
  }

  // 注册交接工具（handoff_to_user：Agent 向用户收件箱发起交接事项）
  dynamicToolRegistry.registerExtensionTool(handoffAgentTool);

  // 初始化记忆服务
  initMemoryService(db);

  // 初始化能力注册中心
  capabilityRegistry.initialize(db);
  registerCapabilityHandlers(db);

  // 注册附件解析服务（database 用于会话级附件挂载持久化）
  registerAttachmentHandlers(db);

  // 注册交接服务（agent_handoffs 表 + IPC handlers，须在心跳服务前注册：
  // 心跳注册时会立即执行一次调度检查，交接表须先就绪）
  registerHandoffHandlers(db);

  // 注册心跳机制服务
  registerHeartbeatHandlers(db);

  // 仪表盘聚合服务：依赖上面各模块的表已就绪，放在最后注册
  registerDashboardHandlers(db);

  // 初始化 AAA Runtime 服务（加载已存在的应用 + 注册应用级 Agent 工具 + IPC handlers）
  await initAAARuntime(db);
  await initTaskWorkspace(db);

  // 注册浏览器 Agent 工具（需要在主窗口创建后才能初始化 BrowserWindowManager）
  // 先注册工具定义，BrowserWindowManager 在 createWindow 后初始化

  ipcMain.handle('toolbox:sync-agent-tools', async (_event, functionNames: string[]) => {
    dynamicToolRegistry.syncEnabledFunctions(functionNames);
    return { success: true };
  });

  ipcMain.handle('toolbox:get-registered-tools', async () => {
    return dynamicToolRegistry.getAvailableTools().map(t => ({
      name: t.definition.function.name,
      description: t.definition.function.description,
    }));
  });

  // 获取所有 Agent 工具列表（按模块分类），供快捷指令编辑器引用
  ipcMain.handle('toolbox:get-agent-tool-list', async () => {
    const coreTools = agentTools.map(t => ({
      name: t.definition.function.name,
      description: t.definition.function.description,
    }));
    const extTools = extensionAgentTools.map(t => ({
      name: t.definition.function.name,
      description: t.definition.function.description,
    }));
    // 按模块分类
    const categories = [
      {
        name: '笔记仓库',
        tools: coreTools.filter(t =>
          t.name.includes('note') || t.name.includes('vault') || t.name.includes('folder')
        ),
      },
      {
        name: '知识库',
        tools: coreTools.filter(t =>
          t.name.includes('knowledge') || t.name.includes('kb')
        ),
      },
      {
        name: '基础工具',
        tools: coreTools.filter(t =>
          !t.name.includes('note') && !t.name.includes('vault') &&
          !t.name.includes('folder') && !t.name.includes('knowledge') && !t.name.includes('kb')
        ),
      },
      {
        name: '扩展工具',
        tools: extTools,
      },
    ].filter(c => c.tools.length > 0);

    return categories;
  });

  // 状态总线 IPC：必须在窗口加载完成前注册，mini 挂载时立刻要拿到快照
  registerAgentStatusHandlers();
  // P1：mini 窗口 IPC、窗口三态 IPC、主窗口控制器（托盘与模式切换都靠它唤回主窗口）
  registerMiniWindowHandlers();
  // 显示器插拔 / 分辨率变化时自动校正 mini 位置（screen 模块要求 ready 之后再注册）
  registerMiniDisplayWatchers();
  registerWindowModeHandlers();
  setMainWindowController({ get: () => win, ensure: showOrCreateMainWindow });

  createWindow();

  // P1 托盘：进程级入口，与主窗口生命周期解耦
  createTrayForBackground();

  // 主窗口创建后，初始化 BrowserWindowManager 和浏览器 Agent 工具
  if (win) {
    browserManager = new BrowserWindowManager(win);
    // web_open 直接在工具内部通过 browserManager 打开，不再依赖 Agent Loop 拦截标记
    const browserAgentTools = createBrowserAgentTools(browserManager);
    for (const tool of browserAgentTools) {
      dynamicToolRegistry.registerExtensionTool(tool);
    }
  }
});

// Window controls
ipcMain.on('window-minimize', () => {
  win?.minimize();
});
ipcMain.on('window-maximize', () => {
  if (win?.isMaximized()) {
    win.unmaximize();
  } else {
    win?.maximize();
  }
});
ipcMain.on('window-close', () => {
  // P1：关闭 = 收起为 mini / 托盘，不再直接结束进程
  // （否则心跳与定时任务会被一起杀掉；真正退出走托盘菜单）
  void enterBackgroundMode();
});

ipcMain.handle('window-toggle-always-on-top', () => {
  if (win) {
    const isAlwaysOnTop = win.isAlwaysOnTop();
    win.setAlwaysOnTop(!isAlwaysOnTop);
    return !isAlwaysOnTop;
  }
  return false;
});
