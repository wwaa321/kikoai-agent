import { contextBridge, ipcRenderer } from 'electron';
// MCP 模块类型（type-only import，编译期擦除，preload 运行时零业务依赖）
import type { McpServerSaveInput, McpStatusChangedPayload } from './mcp/mcp-types';

// --------- Expose some API to the Renderer process ---------
contextBridge.exposeInMainWorld('ipcRenderer', {
  on(...args: Parameters<typeof ipcRenderer.on>) {
    const [channel, listener] = args;
    return ipcRenderer.on(channel, (event, ...args) => listener(event, ...args));
  },
  off(...args: Parameters<typeof ipcRenderer.off>) {
    const [channel, ...omit] = args;
    return ipcRenderer.off(channel, ...omit);
  },
  send(...args: Parameters<typeof ipcRenderer.send>) {
    const [channel, ...omit] = args;
    return ipcRenderer.send(channel, ...omit);
  },
  invoke(...args: Parameters<typeof ipcRenderer.invoke>) {
    const [channel, ...omit] = args;
    return ipcRenderer.invoke(channel, ...omit);
  },

  // You can expose other APTs you need here.
  // ...
});

contextBridge.exposeInMainWorld('electron', {
  db: {
    query: (sql: string, params?: any[]) => ipcRenderer.invoke('db-query', sql, params),
  },
  llm: {
    chatStream: (providerId: string, messages: any[], model?: string, agentMode?: boolean, conversationId?: string, autoConfirm?: boolean) =>
      ipcRenderer.invoke('llm-chat-stream', { providerId, messages, model, agentMode, conversationId, autoConfirm }),
    onChunk: (callback: (chunk: string) => void) => 
      ipcRenderer.on('llm-chunk', (_event, chunk) => callback(chunk)),
    onDone: (callback: () => void) =>
      ipcRenderer.on('llm-done', () => callback()),
    onAgentStatus: (callback: (status: any) => void) =>
      ipcRenderer.on('agent-status', (_event, status) => callback(status)),
    /** 上下文用量事件：主进程在每次请求前估算、拿到服务商 usage 后覆盖 */
    onContextUsage: (callback: (data: { conversationId?: string; model: string; tokens: number; contextWindow: number; source: 'estimate' | 'usage'; iteration?: number }) => void) =>
      ipcRenderer.on('context-usage', (_event, data) => callback(data)),
    removeListener: (channel: string) => ipcRenderer.removeAllListeners(channel),
    chatOnce: (providerId: string, messages: any[], model?: string, agentMode?: boolean) =>
      ipcRenderer.invoke('llm-chat-once', { providerId, messages, model, agentMode }),
    /** 解析模型上下文窗口（附件 token 预算用） */
    resolveContextWindow: (model?: string) =>
      ipcRenderer.invoke('llm-resolve-context-window', model),
    chatAbort: () =>
      ipcRenderer.invoke('llm-chat-abort'),
    /** 响应 HITL 请求（用户确认/拒绝后回调主进程） */
    respondHITL: (response: { id: string; approved: boolean; value?: string }) =>
      ipcRenderer.invoke('hitl-respond', response),
  },
  vault: {
    /** 选择笔记仓库目录（弹出系统目录选择对话框） */
    selectDirectory: () =>
      ipcRenderer.invoke('vault:select-directory'),
    /** 设置笔记仓库路径 */
    setVaultPath: (dirPath: string) =>
      ipcRenderer.invoke('vault:set-vault-path', dirPath),
    /** 获取当前仓库路径 */
    getVaultPath: () =>
      ipcRenderer.invoke('vault:get-vault-path'),
    /** 检查仓库是否就绪 */
    isReady: () =>
      ipcRenderer.invoke('vault:is-ready'),
    /** 读取笔记 */
    readNote: (notePath: string) =>
      ipcRenderer.invoke('vault:read-note', notePath),
    /** 保存笔记（frontmatter 可选：传入时由主进程用 gray-matter 序列化写回，保留 YAML 元数据） */
    saveNote: (notePath: string, content: string, frontmatter?: Record<string, any>) =>
      ipcRenderer.invoke('vault:save-note', notePath, content, frontmatter),
    /** 创建新笔记 */
    createNote: (title: string, content: string, folder?: string) =>
      ipcRenderer.invoke('vault:create-note', title, content, folder),
    /** 追加内容到笔记末尾 */
    appendToNote: (notePath: string, content: string) =>
      ipcRenderer.invoke('vault:append-to-note', notePath, content),
    /** 删除笔记 */
    deleteNote: (notePath: string) =>
      ipcRenderer.invoke('vault:delete-note', notePath),
    /** 移动/重命名笔记 */
    moveNote: (oldPath: string, newPath: string) =>
      ipcRenderer.invoke('vault:move-note', oldPath, newPath),
    /** 创建文件夹 */
    createFolder: (folderPath: string) =>
      ipcRenderer.invoke('vault:create-folder', folderPath),
    /** 删除文件夹 */
    deleteFolder: (folderPath: string) =>
      ipcRenderer.invoke('vault:delete-folder', folderPath),
    /** 重命名文件夹 */
    renameFolder: (oldPath: string, newName: string) =>
      ipcRenderer.invoke('vault:rename-folder', oldPath, newName),
    /** 列出笔记 */
    listNotes: (folder?: string, shallow?: boolean) =>
      ipcRenderer.invoke('vault:list-notes', folder, shallow),
    /** 列出目录 */
    listFolders: () =>
      ipcRenderer.invoke('vault:list-folders'),
    /** 根据标题查找笔记路径 */
    findByTitle: (title: string) =>
      ipcRenderer.invoke('vault:find-by-title', title),
    /** 搜索笔记 */
    search: (query: string, limit?: number) =>
      ipcRenderer.invoke('vault:search', query, limit),
    /** 检查并发编辑 */
    checkConcurrentEdit: (notePath: string, readTimestamp: string) =>
      ipcRenderer.invoke('vault:check-concurrent-edit', notePath, readTimestamp),
    /** 监听仓库变更事件 */
    onChanged: (callback: (data: { event: string; path: string }) => void) =>
      ipcRenderer.on('vault:changed', (_event, data) => callback(data)),
    /** 移除仓库变更监听 */
    removeChangedListener: () =>
      ipcRenderer.removeAllListeners('vault:changed'),
    /** 获取搜索索引状态 */
    getSearchStatus: () =>
      ipcRenderer.invoke('vault:search-status'),
    /** 重建搜索索引 */
    rebuildIndex: () =>
      ipcRenderer.invoke('vault:rebuild-index'),
    /** 选择外部图片并插入到 vault 的 attachments 目录，返回相对路径 */
    selectAndInsertImage: () =>
      ipcRenderer.invoke('vault:select-and-insert-image'),
    /** 将剪贴板粘贴的 base64 图片保存到 attachments 目录，返回相对路径 */
    saveClipboardImage: (base64: string, format?: string) =>
      ipcRenderer.invoke('vault:save-clipboard-image', base64, format),
    /** 设置附件目录名（仅同步内存值，持久化由调用方负责） */
    setAttachmentsFolder: (folder: string) =>
      ipcRenderer.invoke('vault:set-attachments-folder', folder),
  },
  window: {
    minimize: () => ipcRenderer.send('window-minimize'),
    maximize: () => ipcRenderer.send('window-maximize'),
    close: () => ipcRenderer.send('window-close'),
    toggleAlwaysOnTop: () => ipcRenderer.invoke('window-toggle-always-on-top'),
  },
  history: {
    getSessions: (limit?: number, offset?: number, keyword?: string, startDate?: string, endDate?: string) =>
      ipcRenderer.invoke('history-get-sessions', { limit, offset, keyword, startDate, endDate }),
    /** 统计符合条件的会话总数（用于无限滚动判断是否还有更多） */
    countSessions: (keyword?: string, startDate?: string, endDate?: string) =>
      ipcRenderer.invoke('history-count-sessions', { keyword, startDate, endDate }),
    getMessages: (sessionId: string) => 
      ipcRenderer.invoke('history-get-messages', { sessionId }),
    createSession: (title?: string) => 
      ipcRenderer.invoke('history-create-session', { title }),
    saveMessage: (sessionId: string, role: string, content: string, metadata?: any) => 
      ipcRenderer.invoke('history-save-message', { sessionId, role, content, metadata }),
    updateSessionTitle: (sessionId: string, title: string) => 
      ipcRenderer.invoke('history-update-session-title', { sessionId, title }),
    deleteSession: (sessionId: string) => 
      ipcRenderer.invoke('history-delete-session', { sessionId }),
    clearAll: () => 
      ipcRenderer.invoke('history-clear-all'),
    search: (keyword: string) => 
      ipcRenderer.invoke('history-search', { keyword }),
  },
  kb: {
    fetchFolders: () => 
      ipcRenderer.invoke('kb-fetch-folders'),
    getFolders: () => 
      ipcRenderer.invoke('kb-get-saved-folders'),
    saveFolders: (folders: { path: string; name: string; is_selected: number }[]) => 
      ipcRenderer.invoke('kb-save-folders', folders),
    scanNotes: () => 
      ipcRenderer.invoke('kb-scan-notes'),
    getNotes: (options?: { isIndexed?: number; limit?: number; offset?: number }) => 
      ipcRenderer.invoke('kb-get-notes', options || {}),
    indexNotes: (noteIds: string[]) => 
      ipcRenderer.invoke('kb-index-notes', noteIds),
    search: (query: string, limit?: number) => 
      ipcRenderer.invoke('kb-search', { query, limit }),
    stats: () => 
      ipcRenderer.invoke('kb-stats'),
    getNoteContent: (notePath: string) => 
      ipcRenderer.invoke('kb-get-note-content', notePath),
    regenerateSummary: (notePath: string) => 
      ipcRenderer.invoke('kb-regenerate-summary', notePath),
    checkUpdates: () => 
      ipcRenderer.invoke('kb-check-updates'),
    syncUpdates: () => 
      ipcRenderer.invoke('kb-sync-updates'),
    removeFromIndex: (noteId: string) => 
      ipcRenderer.invoke('kb-remove-from-index', noteId),
    onIndexProgress: (callback: (data: { current: number; total: number; successCount: number; failCount: number }) => void) =>
      ipcRenderer.on('kb-index-progress', (_event, data) => callback(data)),
  },
  workspace: {
    /** 选择工作空间目录（弹出系统目录选择对话框） */
    selectDirectory: () =>
      ipcRenderer.invoke('workspace:select-directory'),
    /** 设置工作空间路径及配置 */
    setPath: (dirPath: string, subdirPolicy?: string, maxFileSizeMB?: number, downloadTimeoutSec?: number) =>
      ipcRenderer.invoke('workspace:set-path', dirPath, subdirPolicy, maxFileSizeMB, downloadTimeoutSec),
    /** 获取当前工作空间路径 */
    getPath: () =>
      ipcRenderer.invoke('workspace:get-path'),
    /** 检查工作空间是否已配置 */
    isReady: () =>
      ipcRenderer.invoke('workspace:is-ready'),
    /** 列出工作空间中的文件（支持递归子目录） */
    listFiles: (subdir?: string, recursive?: boolean) =>
      ipcRenderer.invoke('workspace:list-files', subdir, recursive),
  },
  cache: {
    /** 获取缓存占用统计（分类字节数 + 总量，文案由前端维护） */
    getStats: () =>
      ipcRenderer.invoke('cache:get-stats'),
    /** 一键清理安全缓存，返回实际释放的字节数 */
    cleanup: () =>
      ipcRenderer.invoke('cache:cleanup'),
  },
  mcp: {
    /** 保存服务器配置（新建/编辑），保存成功立即测试连接（D6） */
    saveServer: (input: McpServerSaveInput) =>
      ipcRenderer.invoke('mcp:save-server', input),
    /** 删除服务器（断开连接 + 注销工具 + 级联删除配置与工具开关） */
    deleteServer: (serverId: string) =>
      ipcRenderer.invoke('mcp:delete-server', serverId),
    /** 服务器级启停：启用立即连接注册，禁用立即断开注销 */
    toggleServer: (serverId: string, enabled: boolean) =>
      ipcRenderer.invoke('mcp:toggle-server', serverId, enabled),
    /** 服务器卡片列表（配置摘要 + 实时连接状态） */
    listServers: () =>
      ipcRenderer.invoke('mcp:list-servers'),
    /** 指定服务器的工具清单（未连接返回空数组） */
    listTools: (serverId: string) =>
      ipcRenderer.invoke('mcp:list-tools', serverId),
    /** 工具级开关（即时同步 Agent 注册表，禁用即对 Agent 不可见） */
    toggleTool: (serverId: string, toolName: string, enabled: boolean) =>
      ipcRenderer.invoke('mcp:toggle-tool', serverId, toolName, enabled),
    /** 手动测试连接（断开重连语义） */
    testConnection: (serverId: string) =>
      ipcRenderer.invoke('mcp:test-connection', serverId),
    /** T1.6a：读取对话的会话级 MCP 挂载列表（切换对话时恢复勾选态） */
    getMountedServers: (conversationId: string) =>
      ipcRenderer.invoke('mcp:get-mounted', conversationId),
    /** T1.6a：写入对话的会话级 MCP 挂载列表（选择器勾选/取消，下一轮对话生效） */
    setMountedServers: (conversationId: string, serverNames: string[]) =>
      ipcRenderer.invoke('mcp:set-mounted', conversationId, serverNames),
    /** 订阅服务器状态变化广播，返回退订函数（组件卸载时调用防监听器泄漏） */
    onStatusChanged: (callback: (payload: McpStatusChangedPayload) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: McpStatusChangedPayload) => callback(payload);
      ipcRenderer.on('mcp:status-changed', listener);
      return () => {
        ipcRenderer.removeListener('mcp:status-changed', listener);
      };
    },
  },
  config: {
    /** 获取引导/配置状态聚合（服务商可用性、仓库/工作空间就绪度、建议路径等） */
    getStatus: () =>
      ipcRenderer.invoke('config:get-status'),
  },
  emotion: {
    /**
     * 监听情绪/表情更新
     * - 预设情绪模式：data.emotion 为预设情绪类型（happy/excited/...）
     * - 自定义表情模式：data.customText 为自定义文本（Emoji/颜文字），
     *   可选携带 animation（动画类型）与 duration（持续时间 ms）
     * 两种模式共用同一 IPC 通道，渲染端根据字段 presence 区分
     */
    onEmotionUpdate: (callback: (data: {
      emotion?: string;
      customText?: string;
      animation?: string;
      duration?: number;
      timestamp: number;
    }) => void) =>
      ipcRenderer.on('emotion-update', (_event, data) => callback(data)),
    onSystemStateUpdate: (callback: (data: { state: string; timestamp: number }) => void) =>
      ipcRenderer.on('system-state-update', (_event, data) => callback(data)),
    removeListener: (channel: string) => ipcRenderer.removeAllListeners(channel),
  },
  agent: {
    /** 读取聚合状态快照（新窗口挂载时先取一次，再订阅后续增量） */
    getState: () =>
      ipcRenderer.invoke('agent:get-state'),
    /**
     * 订阅聚合状态变化（活动类型 / 阶段 / 状态词 / 说明）
     * @returns 退订函数，组件卸载时务必调用，避免监听器泄漏
     */
    onState: (callback: (data: any) => void) => {
      const handler = (_event: any, data: any) => callback(data);
      ipcRenderer.on('agent:state', handler);
      return () => ipcRenderer.off('agent:state', handler);
    },
  },
  /** mini 待机窗口（P1）：形态、展开态与启用开关 */
  mini: {
    getForm: () => ipcRenderer.invoke('mini:get-form'),
    setForm: (form: 'pill' | 'card') => ipcRenderer.invoke('mini:set-form', form),
    /** 展开 / 收起输入行：主进程据此增高窗口，而非渲染层越界浮层 */
    setExpanded: (expanded: boolean) => ipcRenderer.invoke('mini:set-expanded', expanded),
    isEnabled: () => ipcRenderer.invoke('mini:is-enabled'),
    setEnabled: (enabled: boolean) => ipcRenderer.invoke('mini:set-enabled', enabled),
    /** 把输入内容交给主窗口并切回完整窗口（P2） */
    sendToChat: (text: string) => ipcRenderer.invoke('mini:send-to-chat', { text }),
    onFormChanged: (callback: (data: { form: 'pill' | 'card' }) => void) => {
      const handler = (_event: any, data: any) => callback(data);
      ipcRenderer.on('mini:form-changed', handler);
      return () => ipcRenderer.off('mini:form-changed', handler);
    },
    onExpandedChanged: (callback: (data: { expanded: boolean }) => void) => {
      const handler = (_event: any, data: any) => callback(data);
      ipcRenderer.on('mini:expanded-changed', handler);
      return () => ipcRenderer.off('mini:expanded-changed', handler);
    },
  },
  /** 窗口三态（P1）：完整窗口 / mini 常驻 / 托盘 */
  windowMode: {
    get: () => ipcRenderer.invoke('ui:get-mode'),
    set: (mode: 'full' | 'mini' | 'tray') => ipcRenderer.invoke('ui:set-mode', mode),
    onChanged: (callback: (data: { mode: 'full' | 'mini' | 'tray' }) => void) => {
      const handler = (_event: any, data: any) => callback(data);
      ipcRenderer.on('ui:mode-changed', handler);
      return () => ipcRenderer.off('ui:mode-changed', handler);
    },
  },
  /** 主题同步（P2 修复）：mini 等独立窗口不共享渲染层状态，需经主进程广播 */
  theme: {
    sync: (theme: 'light' | 'dark') => ipcRenderer.invoke('theme:sync', theme),
    get: () => ipcRenderer.invoke('theme:get'),
    onChanged: (callback: (data: { theme: 'light' | 'dark' }) => void) => {
      const handler = (_event: any, data: any) => callback(data);
      ipcRenderer.on('theme:changed', handler);
      return () => ipcRenderer.off('theme:changed', handler);
    },
  },
  /** 对话输入注入（P2）：mini 快捷输入 → 主窗口输入框并自动发送 */
  chat: {
    onInjectInput: (callback: (data: { text: string }) => void) => {
      const handler = (_event: any, data: any) => callback(data);
      ipcRenderer.on('chat:inject-input', handler);
      return () => ipcRenderer.off('chat:inject-input', handler);
    },
  },
  profile: {
    list: () => ipcRenderer.invoke('profile-list'),
    get: (id: string) => ipcRenderer.invoke('profile-get', id),
    save: (profile: any) => ipcRenderer.invoke('profile-save', profile),
    delete: (id: string) => ipcRenderer.invoke('profile-delete', id),
    activate: (id: string) => ipcRenderer.invoke('profile-activate', id),
    active: () => ipcRenderer.invoke('profile-active'),
    duplicate: (id: string) => ipcRenderer.invoke('profile-duplicate', id),
  },
  toolbox: {
    syncAgentTools: (functionNames: string[]) =>
      ipcRenderer.invoke('toolbox:sync-agent-tools', functionNames),
    getRegisteredTools: () =>
      ipcRenderer.invoke('toolbox:get-registered-tools'),
    getAgentToolList: () =>
      ipcRenderer.invoke('toolbox:get-agent-tool-list'),
  },
  memo: {
    create: (title: string, content: string, remindAt?: string) =>
      ipcRenderer.invoke('memo-create', { title, content, remindAt }),
    delete: (id: string) =>
      ipcRenderer.invoke('memo-delete', { id }),
    list: () =>
      ipcRenderer.invoke('memo-list'),
    update: (id: string, fields: Record<string, any>) =>
      ipcRenderer.invoke('memo-update', { id, ...fields }),
    onRemind: (callback: (data: { id: string; title: string; content: string; remind_at: string }) => void) =>
      ipcRenderer.on('memo:remind', (_event, data) => callback(data)),
    removeRemindListener: () =>
      ipcRenderer.removeAllListeners('memo:remind'),
  },
  todo: {
    add: (content: string, priority?: number, dueDate?: string) =>
      ipcRenderer.invoke('todo-add', { content, priority, dueDate }),
    complete: (id: string) =>
      ipcRenderer.invoke('todo-complete', { id }),
    list: (category?: string) =>
      ipcRenderer.invoke('todo-list', { category }),
    delete: (id: string) =>
      ipcRenderer.invoke('todo-delete', { id }),
    update: (id: string, fields: Record<string, any>) =>
      ipcRenderer.invoke('todo-update', { id, ...fields }),
  },
  scheduler: {
    createTask: (args: {
      title: string;
      instruction: string;
      model?: string;
      provider_id?: string;
      frequency: string;
      cron_expr?: string;
      next_run_at: string;
    }) => ipcRenderer.invoke('scheduler:create-task', args),
    updateTask: (id: string, fields: Record<string, any>) =>
      ipcRenderer.invoke('scheduler:update-task', { id, ...fields }),
    deleteTask: (id: string) =>
      ipcRenderer.invoke('scheduler:delete-task', { id }),
    listTasks: () =>
      ipcRenderer.invoke('scheduler:list-tasks'),
    toggleTask: (id: string, enabled: boolean) =>
      ipcRenderer.invoke('scheduler:toggle-task', { id, enabled }),
    listLogs: (filters?: { status?: string; keyword?: string; task_id?: string }) =>
      ipcRenderer.invoke('scheduler:list-logs', filters),
    getLog: (id: string) =>
      ipcRenderer.invoke('scheduler:get-log', { id }),
    getModels: () =>
      ipcRenderer.invoke('scheduler:get-models'),
    // 切换调度器全局启停（不修改已存在任务的状态）
    toggleGlobal: (enabled: boolean) =>
      ipcRenderer.invoke('scheduler:toggle-global', { enabled }),
    onTaskExecuted: (callback: (data: { title: string; message: string }) => void) => {
      const handler = (_event: any, data: any) => callback(data);
      ipcRenderer.on('scheduler:task-executed', handler);
    },
    removeTaskExecutedListener: () => {
      ipcRenderer.removeAllListeners('scheduler:task-executed');
    },
  },
  communication: {
    getConfig: () =>
      ipcRenderer.invoke('communication:get-config'),
    createConfig: (args: {
      imap_server: string;
      imap_port: number;
      imap_username: string;
      imap_password: string;
      smtp_server: string;
      smtp_port: number;
      smtp_username: string;
      smtp_password: string;
      monitor_enabled: boolean;
      monitor_interval: number;
      mail_folder: string;
      allowed_senders: string;
    }) => ipcRenderer.invoke('communication:create-config', args),
    updateConfig: (args: Record<string, any>) =>
      ipcRenderer.invoke('communication:update-config', args),
    testConnection: (args: {
      test_type: 'imap' | 'smtp' | 'all';
      imap_server: string;
      imap_port: number;
      imap_username: string;
      imap_password: string;
      smtp_server: string;
      smtp_port: number;
      smtp_username: string;
      smtp_password: string;
    }) => ipcRenderer.invoke('communication:test-connection', args),
    startMonitor: () =>
      ipcRenderer.invoke('communication:start-monitor'),
    stopMonitor: () =>
      ipcRenderer.invoke('communication:stop-monitor'),
    getMonitorStatus: () =>
      ipcRenderer.invoke('communication:get-monitor-status'),
    listFolders: () =>
      ipcRenderer.invoke('communication:list-folders'),
    checkEmails: (args?: { include_read?: boolean }) =>
      ipcRenderer.invoke('communication:check-emails', args),
    sendEmail: (args: { to: string; subject: string; body: string }) =>
      ipcRenderer.invoke('communication:send-email', args),
    listLogs: (filters?: { direction?: string; status?: string; limit?: number; offset?: number }) =>
      ipcRenderer.invoke('communication:list-logs', filters),
    getLog: (id: string) =>
      ipcRenderer.invoke('communication:get-log', { id }),
    getLogCount: (filters?: { direction?: string; status?: string }) =>
      ipcRenderer.invoke('communication:get-log-count', filters),
    clearLogs: () =>
      ipcRenderer.invoke('communication:clear-logs'),
    onMonitorEvent: (callback: (data: any) => void) => {
      const handler = (_event: any, data: any) => callback(data);
      ipcRenderer.on('communication:monitor-event', handler);
    },
    removeMonitorEventListener: () => {
      ipcRenderer.removeAllListeners('communication:monitor-event');
    },
  },
  remoteSession: {
    // 读取配置（端口、开关、TLS 模式）
    getConfig: () =>
      ipcRenderer.invoke('remote-session:get-config'),
    // 更新配置（变更后按需自动重启服务）
    updateConfig: (args: { enabled: boolean; port: number; tls_mode?: string }) =>
      ipcRenderer.invoke('remote-session:update-config', args),
    // 手动启停服务
    start: () =>
      ipcRenderer.invoke('remote-session:start'),
    stop: () =>
      ipcRenderer.invoke('remote-session:stop'),
    // 运行状态（含局域网 IP 列表与在线设备）
    getStatus: () =>
      ipcRenderer.invoke('remote-session:get-status'),
    // 生成配对码（短时效、一次性），返回二维码内容
    generatePairing: () =>
      ipcRenderer.invoke('remote-session:generate-pairing'),
    // 已配对设备列表
    listDevices: () =>
      ipcRenderer.invoke('remote-session:list-devices'),
    // 吊销设备（删除 token 记录，立即断开其连接）
    revokeDevice: (id: string) =>
      ipcRenderer.invoke('remote-session:revoke-device', { id }),
    // 远程会话日志（分页）
    listLogs: (filters?: { session_id?: string; status?: string; limit?: number; offset?: number }) =>
      ipcRenderer.invoke('remote-session:list-logs', filters),
    // 服务事件监听（started/stopped/device-paired/device-connected/device-disconnected/message）
    onEvent: (callback: (data: any) => void) => {
      const handler = (_event: any, data: any) => callback(data);
      ipcRenderer.on('remote-session:event', handler);
    },
    removeEventListener: () => {
      ipcRenderer.removeAllListeners('remote-session:event');
    },
  },
  memory: {
    /** 检索记忆 */
    search: (args: { query: string; category?: string; includeArchive?: boolean; limit?: number }) =>
      ipcRenderer.invoke('memory:search', args),
    /** 写入活跃记忆 */
    write: (args: { category: string; content: string; priority?: number; tags?: string[]; sourceConversationId?: string }) =>
      ipcRenderer.invoke('memory:write', args),
    /** 执行反思 */
    reflect: (args: { domain: string; focus: string }) =>
      ipcRenderer.invoke('memory:reflect', args),
    /** 列出核心记忆 */
    listCore: (args?: { category?: string }) =>
      ipcRenderer.invoke('memory:list-core', args),
    /** 列出活跃记忆 */
    listActive: (args?: { category?: string; page?: number; pageSize?: number }) =>
      ipcRenderer.invoke('memory:list-active', args),
    /** 列出归档记忆 */
    listArchive: (args?: { retention?: string; page?: number; pageSize?: number }) =>
      ipcRenderer.invoke('memory:list-archive', args),
    /** 列出反思记忆 */
    listReflection: (args?: { type?: string }) =>
      ipcRenderer.invoke('memory:list-reflection', args),
    /** 获取记忆统计数据 */
    getStats: () =>
      ipcRenderer.invoke('memory:get-stats'),
    /** 更新记忆 */
    update: (args: { id: string; memoryType: string; fields: Record<string, any> }) =>
      ipcRenderer.invoke('memory:update', args),
    /** 删除记忆 */
    delete: (args: { id: string; memoryType: string }) =>
      ipcRenderer.invoke('memory:delete', args),
    /** 从归档恢复到活跃层 */
    restore: (args: { id: string }) =>
      ipcRenderer.invoke('memory:restore', args),
    /** 手动触发人格配置同步 */
    syncProfile: () =>
      ipcRenderer.invoke('memory:sync-profile'),
    /** 手动触发衰减评估 */
    runDecay: () =>
      ipcRenderer.invoke('memory:run-decay'),
    /** 手动归档活跃记忆 */
    archive: (args: { id: string }) =>
      ipcRenderer.invoke('memory:archive', args),
    /** 查询记忆关系图谱 */
    searchRelations: (args: { memoryId: string; depth?: number }) =>
      ipcRenderer.invoke('memory:search-relations', args),
    /** 写入核心记忆 */
    writeCore: (args: { category: string; key: string; value: string; source?: string }) =>
      ipcRenderer.invoke('memory:write-core', args),
    /** 确认Agent建议的核心记忆 */
    confirmCore: (args: { id: string }) =>
      ipcRenderer.invoke('memory:confirm-core', args),
    /** 检查记忆模块是否启用 */
    isEnabled: () =>
      ipcRenderer.invoke('memory:is-enabled'),
    /** 获取记忆模块设置 */
    getSettings: () =>
      ipcRenderer.invoke('memory:get-settings'),
    /** 更新记忆模块设置 */
    updateSettings: (changes: Record<string, any>) =>
      ipcRenderer.invoke('memory:update-settings', { changes }),
    /** 获取全量关系图谱数据（默认过滤已归档关系） */
    getAllRelations: (includeArchived?: boolean) =>
      ipcRenderer.invoke('memory:get-all-relations', { includeArchived }),
    /** 按 ID 批量查询记忆（跨表查找） */
    getByIds: (ids: string[]) =>
      ipcRenderer.invoke('memory:get-by-ids', { ids }),
    /** 手动创建关系（source 标记为 'manual'，不会被自动构建覆盖） */
    createRelation: (args: { sourceId: string; targetId: string; relationType: string; strength: number }) =>
      ipcRenderer.invoke('memory:create-relation', args),
    /** 更新关系强度 */
    updateRelation: (args: { relationId: string; strength: number }) =>
      ipcRenderer.invoke('memory:update-relation', args),
    /** 删除关系 */
    deleteRelation: (relationId: string) =>
      ipcRenderer.invoke('memory:delete-relation', { relationId }),
    // ========== 认知模型 ==========
    /** 列出认知模型条目（可按维度过滤） */
    cognitiveList: (args?: { dimension?: string }) =>
      ipcRenderer.invoke('memory:cognitive-list', args),
    /** 获取认知模型统计 */
    cognitiveStats: () =>
      ipcRenderer.invoke('memory:cognitive-stats'),
    /** 获取当前 summary */
    cognitiveSummary: () =>
      ipcRenderer.invoke('memory:cognitive-summary'),
    /** 手动触发认知模型更新（可选传入当前模型名，与对话窗口一致） */
    cognitiveUpdate: (model?: string) =>
      ipcRenderer.invoke('memory:cognitive-update', model ? { model } : undefined),
    /** 编辑单条认知模型 */
    cognitiveEdit: (args: { id: string; fields: { title?: string; content?: string; confidence?: number } }) =>
      ipcRenderer.invoke('memory:cognitive-edit', args),
    /** 切换冻结状态 */
    cognitiveToggleFreeze: (id: string) =>
      ipcRenderer.invoke('memory:cognitive-toggle-freeze', { id }),
    /** 删除认知模型条目 */
    cognitiveDelete: (id: string) =>
      ipcRenderer.invoke('memory:cognitive-delete', { id }),
    /** 回滚 summary 到上一版 */
    cognitiveRollback: () =>
      ipcRenderer.invoke('memory:cognitive-rollback'),
  },
  browser: {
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
    fetchUrl: (url: string, format?: string, maxLength?: number) =>
      ipcRenderer.invoke('browser:fetch-url', { url, format, max_length: maxLength }),
    search: (query: string, count?: number) =>
      ipcRenderer.invoke('browser:search', { query, count }),
    /**
     * 监听独立浏览器窗口（Agent 通过 web_open 打开）的导航事件
     * @returns 取消监听的函数（组件卸载时务必调用，避免重复注册）
     */
    onNavigationEvent: (callback: (data: any) => void) => {
      const handler = (_event: any, data: any) => callback(data);
      ipcRenderer.on('browser:navigation-event', handler);
      return () => ipcRenderer.removeListener('browser:navigation-event', handler);
    },
    /** 监听独立浏览器窗口关闭事件，返回取消监听函数 */
    onClosed: (callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on('browser:closed', handler);
      return () => ipcRenderer.removeListener('browser:closed', handler);
    },
    removeListener: (channel: string) => ipcRenderer.removeAllListeners(channel),
    // --- 内嵌浏览器视图 IPC ---
    embeddedShow: (bounds: { x: number; y: number; width: number; height: number }) =>
      ipcRenderer.invoke('browser:embedded-show', { bounds }),
    embeddedHide: () =>
      ipcRenderer.invoke('browser:embedded-hide'),
    /** 彻底关闭内嵌视图（禁用浏览器工具时调用） */
    embeddedClose: () =>
      ipcRenderer.invoke('browser:embedded-close'),
    embeddedUpdateBounds: (bounds: { x: number; y: number; width: number; height: number }) =>
      ipcRenderer.invoke('browser:embedded-update-bounds', { bounds }),
    embeddedNavigate: (url: string) =>
      ipcRenderer.invoke('browser:embedded-navigate', { url }),
    embeddedGoBack: () =>
      ipcRenderer.invoke('browser:embedded-go-back'),
    embeddedGoForward: () =>
      ipcRenderer.invoke('browser:embedded-go-forward'),
    embeddedReload: () =>
      ipcRenderer.invoke('browser:embedded-reload'),
    embeddedStop: () =>
      ipcRenderer.invoke('browser:embedded-stop'),
    embeddedGetUrl: () =>
      ipcRenderer.invoke('browser:embedded-get-url'),
    embeddedHasContent: () =>
      ipcRenderer.invoke('browser:embedded-has-content'),
    onEmbeddedNavigation: (callback: (data: any) => void) => {
      const handler = (_event: any, data: any) => callback(data);
      ipcRenderer.on('browser:embedded-navigation', handler);
    },
    removeEmbeddedNavigationListener: () =>
      ipcRenderer.removeAllListeners('browser:embedded-navigation'),
    onEmbeddedFallbackHttp: (callback: (data: any) => void) => {
      const handler = (_event: any, data: any) => callback(data);
      ipcRenderer.on('browser:embedded-fallback-http', handler);
      return () => ipcRenderer.removeListener('browser:embedded-fallback-http', handler);
    },
    onEmbeddedLoadingState: (callback: (data: { loading: boolean }) => void) => {
      const handler = (_event: any, data: any) => callback(data);
      ipcRenderer.on('browser:embedded-loading-state', handler);
      return () => ipcRenderer.removeListener('browser:embedded-loading-state', handler);
    },
    onEmbeddedTextSelected: (callback: (data: { text: string; sourceUrl: string; sourceTitle: string }) => void) => {
      const handler = (_event: any, data: any) => callback(data);
      ipcRenderer.on('browser:embedded-text-selected', handler);
      return () => ipcRenderer.removeListener('browser:embedded-text-selected', handler);
    },
    onEmbeddedTextSelectionCleared: (callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on('browser:embedded-text-selection-cleared', handler);
      return () => ipcRenderer.removeListener('browser:embedded-text-selection-cleared', handler);
    },
    /** 主框架加载失败（DNS 失败/超时/证书错误等） */
    onEmbeddedLoadFailed: (callback: (data: { url: string; errorCode: number; errorDescription: string }) => void) => {
      const handler = (_event: any, data: any) => callback(data);
      ipcRenderer.on('browser:embedded-load-failed', handler);
      return () => ipcRenderer.removeListener('browser:embedded-load-failed', handler);
    },
    /** 网页下载开始 */
    onDownloadStarted: (callback: (data: { filename: string; url: string; totalBytes: number }) => void) => {
      const handler = (_event: any, data: any) => callback(data);
      ipcRenderer.on('browser:download-started', handler);
      return () => ipcRenderer.removeListener('browser:download-started', handler);
    },
    /** 网页下载结束 */
    onDownloadDone: (callback: (data: { filename: string; state: 'completed' | 'cancelled' | 'interrupted' }) => void) => {
      const handler = (_event: any, data: any) => callback(data);
      ipcRenderer.on('browser:download-done', handler);
      return () => ipcRenderer.removeListener('browser:download-done', handler);
    },
    /** 提取内嵌 BrowserView 当前页面的文本内容（用于 AI 问答/摘要） */
    embeddedExtractContent: () =>
      ipcRenderer.invoke('browser:embedded-extract-content'),
    /** 提取内嵌 BrowserView 当前页面的 Markdown 内容（用于保存为笔记） */
    embeddedExtractMarkdown: () =>
      ipcRenderer.invoke('browser:embedded-extract-markdown'),
  },
  capability: {
    /** 获取所有能力列表 */
    list: () =>
      ipcRenderer.invoke('capability:list'),
    /** 获取单个能力 */
    get: (id: string) =>
      ipcRenderer.invoke('capability:get', id),
    /** 创建能力 */
    create: (manifest: any) =>
      ipcRenderer.invoke('capability:create', manifest),
    /** 更新能力 */
    update: (id: string, updates: any) =>
      ipcRenderer.invoke('capability:update', id, updates),
    /** 删除能力 */
    delete: (id: string) =>
      ipcRenderer.invoke('capability:delete', id),
    /** 切换能力启用/禁用状态 */
    toggle: (id: string, enabled: boolean) =>
      ipcRenderer.invoke('capability:toggle', id, enabled),
    /** 测试能力执行 */
    testExecute: (id: string, args: Record<string, any>) =>
      ipcRenderer.invoke('capability:test-execute', id, args),
    /** 能力发现（供渲染进程 agentHandler 调用） */
    discover: (query: string, category?: string) =>
      ipcRenderer.invoke('capability:discover', query, category),
    /** 能力执行（供渲染进程 agentHandler 调用） */
    execute: (id: string, args: Record<string, any>) =>
      ipcRenderer.invoke('capability:execute', id, args),
    /** 能力概览列表（供渲染进程 capability_list agentHandler 调用，轻量版含配置状态） */
    listBrief: (category?: string) =>
      ipcRenderer.invoke('capability:list-brief', category),
    /** 导出能力为 .kiko-capability 文件 */
    exportCapability: (id: string) =>
      ipcRenderer.invoke('capability:export', id),
    /** 导入能力包文件 */
    importCapability: () =>
      ipcRenderer.invoke('capability:import'),
  },
  attachment: {
    /** 弹出系统文件选择对话框，选择附件文件 */
    selectFiles: () =>
      ipcRenderer.invoke('attachment:select-files'),
    /** 解析指定路径的文件，返回纯文本内容 */
    parseFile: (filePath: string) =>
      ipcRenderer.invoke('attachment:parse-file', filePath),
    /** 弹出图片选择对话框（仅图片格式），供视觉识别工具使用 */
    selectImages: () =>
      ipcRenderer.invoke('attachment:select-images'),
    /** 读取图片文件为 base64 编码 */
    readImage: (filePath: string) =>
      ipcRenderer.invoke('attachment:read-image', filePath),
    /** 读取对话的会话级附件挂载列表 */
    getMountedAttachments: (conversationId: string) =>
      ipcRenderer.invoke('attachment:get-mounted', conversationId),
    /** 写入对话的会话级附件挂载列表 */
    setMountedAttachments: (conversationId: string, attachments: any[]) =>
      ipcRenderer.invoke('attachment:set-mounted', conversationId, attachments),
  },
  vision: {
    /** 缓存图片到主进程，返回 image_id（Agent 模式发送消息前调用） */
    cacheImage: (base64: string, mime: string, fileName: string) =>
      ipcRenderer.invoke('vision:cache-image', { base64, mime, fileName }),
    /** 清理图片缓存（消息发送完成后调用） */
    clearCache: (imageIds: string[]) =>
      ipcRenderer.invoke('vision:clear-cache', imageIds),
    /** 读取视觉模型配置（api_key 脱敏，配置页展示用） */
    getConfig: () =>
      ipcRenderer.invoke('vision:get-config'),
    /** 保存视觉模型配置 */
    saveConfig: (config: {
      service_url: string;
      api_key?: string;
      model_id: string;
      detail: string;
      max_image_size: number;
    }) =>
      ipcRenderer.invoke('vision:save-config', config),
    /** 测试视觉模型连接 */
    testConnection: (config: {
      service_url: string;
      api_key?: string;
      model_id: string;
      detail: string;
      max_image_size: number;
    }) =>
      ipcRenderer.invoke('vision:test-connection', config),
  },
  heartbeat: {
    /** 获取心跳全局状态 */
    getState: () =>
      ipcRenderer.invoke('heartbeat:get-state'),
    /** 切换心跳全局启用 */
    toggleGlobal: (enabled: boolean) =>
      ipcRenderer.invoke('heartbeat:toggle-global', { enabled }),
    /** 切换全局执行模式（驻守/外出） */
    setExecMode: (mode: 'stationed' | 'away') =>
      ipcRenderer.invoke('heartbeat:set-exec-mode', { mode }),
    /** 创建心跳规则 */
    createRule: (args: Record<string, any>) =>
      ipcRenderer.invoke('heartbeat:create-rule', args),
    /** 更新心跳规则 */
    updateRule: (id: string, fields: Record<string, any>) =>
      ipcRenderer.invoke('heartbeat:update-rule', { id, ...fields }),
    /** 删除心跳规则 */
    deleteRule: (id: string) =>
      ipcRenderer.invoke('heartbeat:delete-rule', { id }),
    /** 列出所有心跳规则 */
    listRules: () =>
      ipcRenderer.invoke('heartbeat:list-rules'),
    /** 获取单个心跳规则 */
    getRule: (id: string) =>
      ipcRenderer.invoke('heartbeat:get-rule', { id }),
    /** 切换心跳规则启用 */
    toggleRule: (id: string, enabled: boolean) =>
      ipcRenderer.invoke('heartbeat:toggle-rule', { id, enabled }),
    /** 获取心跳日志（支持时间范围筛选） */
    getLogs: (filters?: { rule_id?: string; status?: string; start_date?: string; end_date?: string; page?: number; page_size?: number }) =>
      ipcRenderer.invoke('heartbeat:get-logs', filters),
    /** 归档日志（批量：7天前压缩归档，30天前删除） */
    archiveLogs: () =>
      ipcRenderer.invoke('heartbeat:archive-logs'),
    /** 清理已归档日志（删除所有 archived=1 的记录） */
    cleanupArchivedLogs: () =>
      ipcRenderer.invoke('heartbeat:cleanup-archived-logs'),
    /** 归档单条日志 */
    archiveLog: (id: string) =>
      ipcRenderer.invoke('heartbeat:archive-log', { id }),
    /** 删除单条日志 */
    deleteLog: (id: string) =>
      ipcRenderer.invoke('heartbeat:delete-log', { id }),
    /** 手动触发一次心跳 */
    triggerManual: (ruleId: string) =>
      ipcRenderer.invoke('heartbeat:trigger-manual', { ruleId }),
    /** 获取心智模型 */
    getMentalModel: (ruleId: string) =>
      ipcRenderer.invoke('heartbeat:get-mental-model', { ruleId }),
    /** 重置心智模型 */
    resetMentalModel: (ruleId: string) =>
      ipcRenderer.invoke('heartbeat:reset-mental-model', { ruleId }),
    /** 手动触发心智迭代 */
    triggerMentalIteration: (ruleId: string) =>
      ipcRenderer.invoke('heartbeat:trigger-mental-iteration', { ruleId }),
    /** 获取预置模板 */
    getTemplates: () =>
      ipcRenderer.invoke('heartbeat:get-templates'),
    /** 获取可用模型列表 */
    getModels: () =>
      ipcRenderer.invoke('heartbeat:get-models'),
    /** 更新规则级效果反馈文本 */
    updateRuleFeedback: (id: string, feedbackText: string) =>
      ipcRenderer.invoke('heartbeat:update-rule-feedback', { id, feedbackText }),
    /** 更新日志级轻量标记（1=有帮助, -1=无帮助, 0=取消标记） */
    updateLogFeedback: (logId: string, score: number) =>
      ipcRenderer.invoke('heartbeat:update-log-feedback', { logId, score }),

    // ── 事件监听 ──
    /** 心跳状态变更 */
    onStateUpdate: (callback: (data: any) => void) => {
      ipcRenderer.on('heartbeat:state-update', (_event, data) => callback(data));
    },

    /** Agent 执行步骤 */
    onAgentStep: (callback: (data: any) => void) => {
      ipcRenderer.on('heartbeat:agent-step', (_event, data) => callback(data));
    },
    /** 波形数据点 */
    onWavePoint: (callback: (data: any) => void) => {
      ipcRenderer.on('heartbeat:wave-point', (_event, data) => callback(data));
    },
    /** 心智迭代完成通知 */
    onMentalIteration: (callback: (data: any) => void) => {
      ipcRenderer.on('heartbeat:mental-iteration', (_event, data) => callback(data));
    },
    /** 移除所有心跳事件监听 */
    removeListeners: () => {
      ipcRenderer.removeAllListeners('heartbeat:state-update');
      ipcRenderer.removeAllListeners('heartbeat:agent-step');
      ipcRenderer.removeAllListeners('heartbeat:wave-point');
      ipcRenderer.removeAllListeners('heartbeat:mental-iteration');
    },
  },
  handoff: {
    /** 列出交接事项（默认 pending，可按状态过滤） */
    list: (args?: { status?: string; limit?: number }) =>
      ipcRenderer.invoke('handoff:list', args),
    /** 获取待处理数量（收件箱徽标） */
    pendingCount: () =>
      ipcRenderer.invoke('handoff:pending-count'),
    /** 获取交接条目详情 + 关联心跳日志背景（注入对话时拼接上下文） */
    getContext: (id: string) =>
      ipcRenderer.invoke('handoff:get-context', { id }),
    /** 标记为已注入对话（记录会话归属） */
    markInjected: (id: string, conversationId: string) =>
      ipcRenderer.invoke('handoff:mark-injected', { id, conversationId }),
    /** 标记为已忽略 */
    markDismissed: (id: string) =>
      ipcRenderer.invoke('handoff:mark-dismissed', { id }),
    /** 销账回写：对话处理完成后标记 resolved，附处理摘要 */
    resolve: (id: string, summary?: string) =>
      ipcRenderer.invoke('handoff:resolve', { id, summary }),
    // ── 事件监听 ──
    /** 新交接事项推送（收件箱徽标实时更新） */
    onNew: (callback: (data: any) => void) => {
      ipcRenderer.on('handoff:new', (_event, data) => callback(data));
    },
    /** 移除交接事件监听 */
    removeListeners: () => {
      ipcRenderer.removeAllListeners('handoff:new');
    },
  },
  dashboard: {
    /** 仪表盘聚合数据（11 张卡的只读概览） */
    getOverview: () =>
      ipcRenderer.invoke('dashboard:overview'),
  },
  aaa: {
    // ── 应用管理 ──
    /** 列出所有 AAA 应用 */
    listApps: () =>
      ipcRenderer.invoke('aaa:list-apps'),
    /** 获取单个 AAA 应用 */
    getApp: (appId: string) =>
      ipcRenderer.invoke('aaa:get-app', appId),
    /** 创建 AAA 应用 */
    createApp: (config: any) =>
      ipcRenderer.invoke('aaa:create-app', config),
    /** 更新 AAA 应用元数据 */
    updateApp: (appId: string, updates: any) =>
      ipcRenderer.invoke('aaa:update-app', appId, updates),
    /** 删除 AAA 应用及其全部数据 */
    deleteApp: (appId: string) =>
      ipcRenderer.invoke('aaa:delete-app', appId),

    // ── 数据 CRUD（经主进程校验）──
    crud: {
      /** 创建记录 */
      create: (appId: string, data: Record<string, any>) =>
        ipcRenderer.invoke('aaa:crud-create', { appId, data }),
      /** 更新记录 */
      update: (appId: string, id: string, data: Record<string, any>) =>
        ipcRenderer.invoke('aaa:crud-update', { appId, id, data }),
      /** 删除记录 */
      delete: (appId: string, id: string) =>
        ipcRenderer.invoke('aaa:crud-delete', { appId, id }),
      /** 获取单条记录 */
      get: (appId: string, id: string) =>
        ipcRenderer.invoke('aaa:crud-get', { appId, id }),
      /** 条件查询 */
      query: (appId: string, options: any) =>
        ipcRenderer.invoke('aaa:crud-query', { appId, options }),
    },

    // ── 应用导出/导入 ──
    /** 导出应用为目录（弹出目录选择对话框） */
    exportApp: (appId: string) =>
      ipcRenderer.invoke('aaa:export-app', { appId }),
    /** 从目录导入应用（弹出目录选择对话框） */
    importApp: () =>
      ipcRenderer.invoke('aaa:import-app'),

    // ── 自定义能力执行 ──
    /** 对选中记录执行已绑定的 custom capability */
    executeCustomCapability: (appId: string, capabilityId: string, recordId: string) =>
      ipcRenderer.invoke('aaa:execute-custom-capability', { appId, capabilityId, recordId }),

    // ── AI Action 执行 ──
    /** 对选中记录执行已定义的 AI Action（基于 LLM 的应用级能力模板） */
    executeAIAction: (appId: string, actionId: string, recordId: string) =>
      ipcRenderer.invoke('aaa:execute-ai-action', { appId, actionId, recordId }),
    /** 控制所有 AAA 应用的 Agent 工具是否自动启用（onEnable/onDisable 调用） */
    setToolsEnabled: (enabled: boolean) =>
      ipcRenderer.invoke('aaa:set-tools-enabled', { enabled }),
    /** 控制单个 AAA 应用的 Agent CRUD 工具是否对 Agent 暴露（前端运行时不受影响） */
    setAppToolsEnabled: (appId: string, enabled: boolean) =>
      ipcRenderer.invoke('aaa:set-app-tools-enabled', { appId, enabled }),

    // ── 事件监听 ──
    /** 应用注册事件（返回取消监听函数） */
    onAppRegistered: (callback: (app: any) => void) => {
      const handler = (_event: any, app: any) => callback(app);
      ipcRenderer.on('aaa:app-registered', handler);
      return () => ipcRenderer.off('aaa:app-registered', handler);
    },
    /** 应用注销事件（返回取消监听函数） */
    onAppUnregistered: (callback: (appId: string) => void) => {
      const handler = (_event: any, appId: string) => callback(appId);
      ipcRenderer.on('aaa:app-unregistered', handler);
      return () => ipcRenderer.off('aaa:app-unregistered', handler);
    },
    /** 应用更新事件（返回取消监听函数，schema/layout/capability 等变更后触发） */
    onAppUpdated: (callback: (app: any) => void) => {
      const handler = (_event: any, app: any) => callback(app);
      ipcRenderer.on('aaa:app-updated', handler);
      return () => ipcRenderer.off('aaa:app-updated', handler);
    },
    /** 移除所有 AAA 事件监听 */
    removeListeners: () => {
      ipcRenderer.removeAllListeners('aaa:app-registered');
      ipcRenderer.removeAllListeners('aaa:app-unregistered');
      ipcRenderer.removeAllListeners('aaa:app-updated');
    },
  },
  taskWorkspace: {
    // ── 任务管理 ──
    listTasks: (status?: string) =>
      ipcRenderer.invoke('task-workspace:list-tasks', { status }),
    getTask: (taskId: string) =>
      ipcRenderer.invoke('task-workspace:get-task', taskId),
    createTask: (title: string, description: string, preferredModel?: string) =>
      ipcRenderer.invoke('task-workspace:create-task', { title, description, preferredModel }),
    /** 拉取任务的 Agent 进度事件历史（挂载时先拉取再订阅，消除竞态） */
    getAgentProgress: (taskId: string) =>
      ipcRenderer.invoke('task-workspace:get-agent-progress', taskId),
    deleteTask: (taskId: string) =>
      ipcRenderer.invoke('task-workspace:delete-task', taskId),
    archiveTask: (taskId: string) =>
      ipcRenderer.invoke('task-workspace:archive-task', taskId),
    completeTask: (taskId: string) =>
      ipcRenderer.invoke('task-workspace:complete-task', taskId),

    // ── 帧管理 ──
    getFrames: (taskId: string) =>
      ipcRenderer.invoke('task-workspace:get-frames', taskId),
    getFrame: (frameId: string) =>
      ipcRenderer.invoke('task-workspace:get-frame', frameId),

    // ── 任务状态 ──
    getState: (taskId: string) =>
      ipcRenderer.invoke('task-workspace:get-state', taskId),

    // ── 导出 ──
    /** 导出任务为 PDF（主进程离屏渲染 + printToPDF） */
    exportPdf: (taskId: string) =>
      ipcRenderer.invoke('task-workspace:export-pdf', { taskId }),
    /**
     * 通知主进程「导出页渲染就绪」
     *
     * 仅导出窗口（?mode=task-export）使用：图片/Mermaid/Canvas 全部渲染完成后
     * 才发送，主进程据此决定 printToPDF 时机，避免导出空白图表。
     */
    notifyExportReady: () =>
      ipcRenderer.send('task-export:ready'),

    // ── 交互 ──
    clickAction: (taskId: string, frameId: string, actionId: string, preferredModel?: string) =>
      ipcRenderer.invoke('task-workspace:click-action', { taskId, frameId, actionId, preferredModel }),
    sendCommand: (taskId: string, text: string, preferredModel?: string) =>
      ipcRenderer.invoke('task-workspace:send-command', { taskId, text, preferredModel }),
    rebuildFrame: (taskId: string, preferredModel?: string) =>
      ipcRenderer.invoke('task-workspace:rebuild-frame', { taskId, preferredModel }),

    // ── Provider 信息 ──
    /** 获取当前活跃 Provider 的 ID 和模型列表 */
    getActiveProvider: () =>
      ipcRenderer.invoke('task-workspace:get-active-provider'),

    // ── 事件监听 ──
    // 注意：on 注册的 handler 引用必须保存，off 时传入同一引用才能真正移除
    onFrameRendered: (callback: (data: { taskId: string; frame: any }) => void) => {
      const handler = (_event: any, data: any) => callback(data);
      ipcRenderer.on('task-workspace:frame-rendered', handler);
      return () => ipcRenderer.off('task-workspace:frame-rendered', handler);
    },
    onFrameError: (callback: (data: { taskId: string; error: string }) => void) => {
      const handler = (_event: any, data: any) => callback(data);
      ipcRenderer.on('task-workspace:frame-error', handler);
      return () => ipcRenderer.off('task-workspace:frame-error', handler);
    },
    onTaskCompleted: (callback: (data: { taskId: string }) => void) => {
      const handler = (_event: any, data: any) => callback(data);
      ipcRenderer.on('task-workspace:task-completed', handler);
      return () => ipcRenderer.off('task-workspace:task-completed', handler);
    },
    onAgentProgress: (callback: (data: {
      taskId: string;
      type: 'round_start' | 'tool_call' | 'tool_result' | 'frame_generated' | 'finished';
      round?: number;
      maxRounds?: number;
      toolName?: string;
      toolArgs?: string;
      result?: string;
      success?: boolean;
      message?: string;
      frameTitle?: string;
    }) => void) => {
      const handler = (_event: any, data: any) => callback(data);
      ipcRenderer.on('task-workspace:agent-progress', handler);
      return () => ipcRenderer.off('task-workspace:agent-progress', handler);
    },
    removeListeners: () => {
      ipcRenderer.removeAllListeners('task-workspace:frame-rendered');
      ipcRenderer.removeAllListeners('task-workspace:frame-error');
      ipcRenderer.removeAllListeners('task-workspace:task-completed');
      ipcRenderer.removeAllListeners('task-workspace:agent-progress');
    },
  },
});
