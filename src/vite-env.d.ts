export {};

// MCP 类型已迁移到 src/mcp-types.ts（M-15），这里仅为 window.electron.mcp 签名引用
import type {
  McpServerSaveInput,
  McpServerSafeSummary,
  McpServerListItem,
  McpDiscoveredTool,
  McpTestResult,
  McpStatusChangedPayload,
} from './mcp-types';

// Agent 步骤状态类型
interface AgentStepStatus {
  type: 'thinking' | 'tool_call' | 'tool_progress' | 'tool_result' | 'content' | 'error' | 'hitl_request' | 'hitl_response' | 'hitl_auto_approved' | 'reasoning' | 'reasoning_delta';
  step: number;
  tool?: string;
  args?: string;
  result?: string;
  content?: string;
  /** 工具已执行时长（毫秒，仅 type=tool_progress 时存在，用于展示"已执行 Xs"） */
  elapsed?: number;
  /** 推理模型思考过程（type=reasoning 时为全量；type=reasoning_delta 时为本片增量，前端追加显示） */
  reasoning?: string;
  /** HITL 请求对象（仅 type=hitl_request 时存在） */
  hitl?: {
    id: string;
    type: 'confirm' | 'input' | 'select';
    title: string;
    message: string;
    options?: string[];
    placeholder?: string;
    defaultInput?: string;
    timeout?: number;
    /** 结构化详情块（可选）：内容保留行结构，按 markdown 分块渲染 */
    details?: Array<{
      label: string;
      content: string;
      tone?: 'removed' | 'added' | 'neutral';
    }>;
  };
  /** HITL 响应结果（仅 type=hitl_response 时存在） */
  approved?: boolean;
}

// ========== MCP 客户端渲染侧类型 ==========
// 已迁移至 src/mcp-types.ts，并由 src/mcp-contract-check.ts 与主进程类型做严格相等校验（M-15）。

declare global {
  interface Window {
    /** Polyfill: Buffer for gray-matter and other Node libs（main.ts 注入） */
    Buffer: typeof Buffer;
    ipcRenderer: import('electron').IpcRenderer;
    electron: {
      db: {
        query: (sql: string, params?: any[]) => Promise<any>;
      };
      llm: {
        chatStream: (providerId: string, messages: any[], model?: string, agentMode?: boolean, conversationId?: string, autoConfirm?: boolean) => Promise<{ success: boolean; error?: string }>;
        onChunk: (callback: (chunk: string) => void) => void;
        onDone: (callback: () => void) => void;
        onAgentStatus: (callback: (status: AgentStepStatus) => void) => void;
        /** 上下文用量事件：tokens 为估算值或服务商返回的真实 prompt_tokens */
        onContextUsage: (callback: (data: { conversationId?: string; model: string; tokens: number; contextWindow: number; source: 'estimate' | 'usage'; iteration?: number }) => void) => void;
        removeListener: (channel: string) => void;
        chatOnce: (providerId: string, messages: any[], model?: string, agentMode?: boolean) => Promise<{ success: boolean; content?: string; error?: string }>;
        /** 解析模型上下文窗口（附件 token 预算用） */
        resolveContextWindow: (model?: string) => Promise<{ success: boolean; contextWindow?: number; error?: string }>;
        chatAbort: () => Promise<{ success: boolean; error?: string }>;
        /** 响应 HITL 请求，将用户确认/拒绝结果发送回主进程 */
        respondHITL: (response: { id: string; approved: boolean; value?: string }) => Promise<void>;
      };
      vault: {
        selectDirectory: () => Promise<{ success: boolean; path?: string; error?: string }>;
        setVaultPath: (dirPath: string) => Promise<{ success: boolean; error?: string }>;
        getVaultPath: () => Promise<string | null>;
        isReady: () => Promise<boolean>;
        readNote: (notePath: string) => Promise<{ success: boolean; data?: { title: string; path: string; tags: string[]; aliases: string[]; wordCount: number; modifiedAt: string; createdAt: string; content: string; rawContent: string; frontmatter: any }; error?: string }>;
        saveNote: (notePath: string, content: string, frontmatter?: Record<string, any>) => Promise<{ success: boolean; error?: string }>;
        createNote: (title: string, content: string, folder?: string) => Promise<{ success: boolean; path?: string; error?: string }>;
        appendToNote: (notePath: string, content: string) => Promise<{ success: boolean; error?: string }>;
        deleteNote: (notePath: string) => Promise<{ success: boolean; error?: string }>;
        moveNote: (oldPath: string, newPath: string) => Promise<{ success: boolean; error?: string }>;
        createFolder: (folderPath: string) => Promise<{ success: boolean; path?: string; error?: string }>;
        deleteFolder: (folderPath: string) => Promise<{ success: boolean; error?: string }>;
        renameFolder: (oldPath: string, newName: string) => Promise<{ success: boolean; newPath?: string; error?: string }>;
        listNotes: (folder?: string, shallow?: boolean) => Promise<{ success: boolean; notes?: Array<{ title: string; path: string; wordCount: number; modifiedAt: string }>; error?: string }>;
        listFolders: () => Promise<{ success: boolean; folders?: string[]; error?: string }>;
        findByTitle: (title: string) => Promise<{ success: boolean; path?: string | null; error?: string }>;
        search: (query: string, limit?: number) => Promise<{ success: boolean; results?: Array<{ path: string; title: string; preview: string; wordCount: number; modifiedAt: string; score: number }>; error?: string }>;
        checkConcurrentEdit: (notePath: string, readTimestamp: string) => Promise<{ success: boolean; isModified?: boolean; error?: string }>;
        onChanged: (callback: (data: { event: string; path: string }) => void) => void;
        removeChangedListener: () => void;
        getSearchStatus: () => Promise<{ isInitialized: boolean; docCount: number }>;
        rebuildIndex: () => Promise<{ success: boolean; error?: string }>;
        /** 选择外部图片并插入到 vault 的 attachments 目录，返回相对路径 */
        selectAndInsertImage: () => Promise<{ success: boolean; canceled?: boolean; path?: string; error?: string }>;
        /** 将剪贴板粘贴的 base64 图片保存到 attachments 目录，返回相对路径 */
        saveClipboardImage: (base64: string, format?: string) => Promise<{ success: boolean; path?: string; error?: string }>;
        /** 设置附件目录名（仅同步内存值，持久化由调用方负责） */
        setAttachmentsFolder: (folder: string) => Promise<{ success: boolean; folder?: string; error?: string }>;
      };
      history: {
        getSessions: (limit?: number, offset?: number, keyword?: string, startDate?: string, endDate?: string) => Promise<any[]>;
        /** 统计符合条件的会话总数 */
        countSessions: (keyword?: string, startDate?: string, endDate?: string) => Promise<number>;
        getMessages: (sessionId: string) => Promise<any[]>;
        createSession: (title?: string) => Promise<{ id: string; title: string; created_at: string; updated_at: string }>;
        saveMessage: (sessionId: string, role: string, content: string, metadata?: any) => Promise<{ id: string; created_at: string }>;
        updateSessionTitle: (sessionId: string, title: string) => Promise<{ success: boolean }>;
        deleteSession: (sessionId: string) => Promise<{ success: boolean }>;
        clearAll: () => Promise<{ success: boolean }>;
        search: (keyword: string) => Promise<any[]>;
      };
      kb: {
        fetchFolders: () => Promise<{ success: boolean; folders?: string[]; error?: string }>;
        saveFolders: (folders: { path: string; name: string; is_selected: number }[]) => Promise<{ success: boolean; error?: string }>;
        getFolders: () => Promise<{ success: boolean; folders?: any[]; error?: string }>;
        scanNotes: () => Promise<{ success: boolean; totalNotes?: number; newNotes?: number; deletedNotes?: number; error?: string }>;
        getNotes: (options?: { isIndexed?: number; limit?: number; offset?: number }) => Promise<{ success: boolean; notes?: any[]; total?: number; error?: string }>;
        indexNotes: (noteIds: string[]) => Promise<{ success: boolean; indexedCount?: number; successCount?: number; failCount?: number; results?: any[]; error?: string }>;
        search: (query: string, limit?: number) => Promise<{ success: boolean; notes?: any[]; error?: string }>;
        stats: () => Promise<{ success: boolean; stats?: any; error?: string }>;
        getNoteContent: (notePath: string) => Promise<{ success: boolean; content?: string; error?: string }>;
        regenerateSummary: (notePath: string) => Promise<{ success: boolean; summary?: string; keywords?: string; error?: string }>;
        checkUpdates: () => Promise<{ success: boolean; newNotes?: number; deletedNotes?: number; updatedNotes?: number; error?: string }>;
        syncUpdates: () => Promise<{ success: boolean; indexedCount?: number; failedCount?: number; results?: any[]; error?: string }>;
        removeFromIndex: (noteId: string) => Promise<{ success: boolean; error?: string }>;
        onIndexProgress: (callback: (data: {
          current: number;
          total: number;
          successCount: number;
          failCount: number;
          /** 索引阶段：'indexing' 进行中（含开始事件），'completed' 全部完成 */
          phase: 'indexing' | 'completed';
          /** 当前正在处理的笔记 ID（开始事件为 undefined） */
          currentNoteId?: string;
          /** 当前正在处理的笔记标题（用于浮层显示「正在索引：xxx」） */
          currentNoteTitle?: string;
        }) => void) => void;
      };
      workspace: {
        /** 选择工作空间目录（弹出系统目录选择对话框） */
        selectDirectory: () => Promise<{ success: boolean; path?: string; error?: string }>;
        /** 设置工作空间路径及配置 */
        setPath: (dirPath: string, subdirPolicy?: string, maxFileSizeMB?: number, downloadTimeoutSec?: number) => Promise<{ success: boolean; error?: string }>;
        /** 获取当前工作空间路径 */
        getPath: () => Promise<string | null>;
        /** 检查工作空间是否已配置 */
        isReady: () => Promise<boolean>;
        /** 列出工作空间中的文件（支持递归子目录） */
        listFiles: (subdir?: string, recursive?: boolean) => Promise<{ success: boolean; files?: Array<{ name: string; path: string; size: number; modifiedAt: string; ext: string }>; error?: string }>;
      };
      cache: {
        /** 获取缓存占用统计（分类字节数 + 总量，文案由前端维护） */
        getStats: () => Promise<{ success: boolean; categories?: Array<{ id: string; sizeBytes: number }>; totalBytes?: number; error?: string }>;
        /** 一键清理安全缓存，返回实际释放的字节数 */
        cleanup: () => Promise<{ success: boolean; freedBytes?: number; error?: string }>;
      };
      /** MCP 客户端（MCP 服务管理）IPC 命名空间 */
      mcp: {
        /** 保存服务器配置（新建/编辑），保存成功立即测试连接（D6） */
        saveServer: (input: McpServerSaveInput) => Promise<{
          success: boolean;
          server?: McpServerSafeSummary;
          testResult?: McpTestResult;
          error?: string;
        }>;
        /** 删除服务器（断开连接 + 注销工具 + 级联删除配置与工具开关） */
        deleteServer: (serverId: string) => Promise<{ success: boolean; error?: string }>;
        /** 服务器级启停：启用立即连接注册，禁用立即断开注销 */
        toggleServer: (serverId: string, enabled: boolean) => Promise<{
          success: boolean;
          testResult?: McpTestResult;
          error?: string;
        }>;
        /** 服务器卡片列表（配置摘要 + 实时连接状态） */
        listServers: () => Promise<{ success: boolean; servers?: McpServerListItem[]; error?: string }>;
        /** 指定服务器的工具清单（未连接返回空数组） */
        listTools: (serverId: string) => Promise<{ success: boolean; tools?: McpDiscoveredTool[]; error?: string }>;
        /** 工具级开关（即时同步 Agent 注册表，禁用即对 Agent 不可见） */
        toggleTool: (serverId: string, toolName: string, enabled: boolean) => Promise<{ success: boolean; error?: string }>;
        /** 手动测试连接（断开重连语义） */
        testConnection: (serverId: string) => Promise<{ success: boolean; testResult?: McpTestResult; error?: string }>;
        /** T1.6a：读取对话的会话级 MCP 挂载列表（切换对话时恢复勾选态） */
        getMountedServers: (conversationId: string) => Promise<{ success: boolean; servers?: string[]; error?: string }>;
        /** T1.6a：写入对话的会话级 MCP 挂载列表（选择器勾选/取消，下一轮对话生效） */
        setMountedServers: (conversationId: string, serverNames: string[]) => Promise<{ success: boolean; error?: string }>;
        /** 订阅服务器状态变化广播，返回退订函数（组件卸载时调用防监听器泄漏） */
        onStatusChanged: (callback: (payload: McpStatusChangedPayload) => void) => () => void;
      };
      config: {
        /** 获取引导/配置状态聚合（首启判定、待配置标记、向导建议路径） */
        getStatus: () => Promise<{
          success: boolean;
          error?: string;
          data?: {
            /** 引导完成时间戳，null = 未完成（首启判定依据） */
            onboardingCompleted: string | null;
            /** 是否存在启用的模型服务商 */
            hasActiveProvider: boolean;
            /** 服务商总数（向导判断是否第一个 → 自动置 is_active） */
            providerCount: number;
            /** 笔记仓库是否就绪（已配置且目录存在） */
            vaultReady: boolean;
            /** 笔记仓库路径（未配置为 null） */
            vaultPath: string | null;
            /** 工作空间是否就绪（已配置且目录存在） */
            workspaceReady: boolean;
            /** 工作空间路径（未配置为 null） */
            workspacePath: string | null;
            /** 笔记仓库工具是否在工具箱中启用 */
            noteVaultEnabled: boolean;
            /** 建议的笔记仓库默认路径 */
            suggestedVaultPath: string;
            /** 建议的工作空间默认路径 */
            suggestedWorkspacePath: string;
          };
        }>;
      };
      window: {
        minimize: () => void;
        maximize: () => void;
        close: () => void;
        toggleAlwaysOnTop: () => Promise<boolean>;
      };
      emotion: {
        /**
         * 监听情绪/表情更新
         * - 预设情绪模式：emotion 为预设情绪类型
         * - 自定义表情模式：customText 为自定义文本（Emoji/颜文字），
         *   可选携带 animation（动画类型）与 duration（持续时间 ms）
         */
        onEmotionUpdate: (callback: (data: {
          emotion?: string;
          customText?: string;
          animation?: string;
          duration?: number;
          timestamp: number;
        }) => void) => void;
        onSystemStateUpdate: (callback: (data: { state: string; timestamp: number }) => void) => void;
        removeListener: (channel: string) => void;
      };
      /**
       * P0 状态总线：主进程聚合状态（agent-status-bus）
       *
       * 与 emotion / heartbeat 的区别：这里给的是「能不能一句话说清 Agent 在干什么」，
       * mini 常驻窗口与仪表盘只需读这一处，不必分别订阅三套事件。
       */
      agent: {
        /** 当前聚合状态快照 */
        getState: () => Promise<{ success: boolean; data?: {
          activity: 'idle' | 'conversation' | 'heartbeat' | 'scheduler' | 'task';
          phase: string;
          label: string;
          detail: string;
          since: number;
          updatedAt: number;
        }; error?: string }>;
        /** 订阅聚合状态变化，返回退订函数 */
        onState: (callback: (data: {
          activity: 'idle' | 'conversation' | 'heartbeat' | 'scheduler' | 'task';
          phase: string;
          label: string;
          detail: string;
          since: number;
          updatedAt: number;
        }) => void) => () => void;
      };
      /** mini 待机窗口（P1） */
      mini: {
        /** 当前形态与规格表 */
        getForm: () => Promise<{ success: boolean; form: 'pill' | 'card'; spec: { width: number; foldedHeight: number; expandedHeight: number; anchorBottom: boolean } }>;
        /** 切换形态（持久化到 app_settings.mini_form_factor） */
        setForm: (form: 'pill' | 'card') => Promise<{ success: boolean; form: 'pill' | 'card' }>;
        /** 展开 / 收起输入行：主进程据此增高窗口 */
        setExpanded: (expanded: boolean) => Promise<{ success: boolean; expanded: boolean }>;
        isEnabled: () => Promise<{ success: boolean; enabled: boolean }>;
        setEnabled: (enabled: boolean) => Promise<{ success: boolean; enabled: boolean }>;
        /** 把输入内容交给主窗口并切回完整窗口（P2） */
        sendToChat: (text: string) => Promise<{ success: boolean }>;
        onFormChanged: (callback: (data: { form: 'pill' | 'card' }) => void) => () => void;
        onExpandedChanged: (callback: (data: { expanded: boolean }) => void) => () => void;
      };
      /** 窗口三态（P1）：完整窗口 / mini 常驻 / 托盘 */
      windowMode: {
        get: () => Promise<{ success: boolean; mode: 'full' | 'mini' | 'tray'; miniVisible: boolean }>;
        set: (mode: 'full' | 'mini' | 'tray') => Promise<{ success: boolean; mode?: 'full' | 'mini' | 'tray'; error?: string }>;
        onChanged: (callback: (data: { mode: 'full' | 'mini' | 'tray' }) => void) => () => void;
      };
      /** 主题同步（P2 修复）：主窗口切换后经主进程广播给 mini 等独立窗口 */
      theme: {
        sync: (theme: 'light' | 'dark') => Promise<{ success: boolean; theme: 'light' | 'dark' }>;
        get: () => Promise<{ success: boolean; theme: 'light' | 'dark' }>;
        onChanged: (callback: (data: { theme: 'light' | 'dark' }) => void) => () => void;
      };
      /** 对话输入注入（P2）：mini 快捷输入 → 主窗口输入框自动发送 */
      chat: {
        onInjectInput: (callback: (data: { text: string }) => void) => () => void;
      };
      profile: {
        list: () => Promise<any[]>;
        get: (id: string) => Promise<any | null>;
        save: (profile: any) => Promise<{ id?: string; changes?: number; success?: boolean; error?: string }>;
        delete: (id: string) => Promise<{ success: boolean; error?: string; changes?: number }>;
        activate: (id: string) => Promise<{ success: boolean; changes?: number }>;
        active: () => Promise<any | null>;
        duplicate: (id: string) => Promise<{ success: boolean; id?: string; error?: string }>;
      };
      toolbox: {
        syncAgentTools: (functionNames: string[]) => Promise<{ success: boolean }>;
        getRegisteredTools: () => Promise<Array<{ name: string; description: string }>>;
        getAgentToolList: () => Promise<Array<{ name: string; tools: Array<{ name: string; description: string }> }>>;
      };
      memo: {
        create: (title: string, content: string, remindAt?: string) => Promise<void>;
        delete: (id: string) => Promise<void>;
        list: () => Promise<any[]>;
        update: (id: string, fields: Record<string, any>) => Promise<void>;
        onRemind: (callback: (data: { id: string; title: string; content: string; remind_at: string }) => void) => void;
        removeRemindListener: () => void;
      };
      todo: {
        add: (content: string, priority?: number, dueDate?: string) => Promise<void>;
        complete: (id: string) => Promise<void>;
        list: (category?: string) => Promise<any[]>;
        delete: (id: string) => Promise<void>;
        update: (id: string, fields: Record<string, any>) => Promise<void>;
      };
      scheduler: {
        createTask: (args: {
          title: string;
          instruction: string;
          model?: string;
          provider_id?: string;
          frequency: string;
          cron_expr?: string;
          next_run_at: string;
        }) => Promise<{ id: string }>;
        updateTask: (id: string, fields: Record<string, any>) => Promise<void>;
        deleteTask: (id: string) => Promise<void>;
        listTasks: () => Promise<any[]>;
        toggleTask: (id: string, enabled: boolean) => Promise<void>;
        listLogs: (filters?: { status?: string; keyword?: string; task_id?: string }) => Promise<any[]>;
        getLog: (id: string) => Promise<any>;
        getModels: () => Promise<{ provider_id: string | null; provider_name: string | null; models: string[] }>;
        /** 切换调度器全局启停（不修改已存在任务的状态） */
        toggleGlobal: (enabled: boolean) => Promise<{ success: boolean }>;
        onTaskExecuted: (callback: (data: { title: string; message: string }) => void) => void;
        removeTaskExecutedListener: () => void;
      };
      communication: {
        getConfig: () => Promise<any | null>;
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
        }) => Promise<{ success: boolean; error?: string }>;
        updateConfig: (args: Record<string, any>) => Promise<{ success: boolean; error?: string }>;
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
        }) => Promise<{
          imap?: { success: boolean; error?: string };
          smtp?: { success: boolean; error?: string };
        }>;
        startMonitor: () => Promise<{ success: boolean; error?: string }>;
        stopMonitor: () => Promise<{ success: boolean }>;
        getMonitorStatus: () => Promise<{
          isRunning: boolean;
          isEnabled: boolean;
          monitorInterval: number;
          lastCheckAt: string | null;
          nextCheckAt: string | null;
          successCount: number;
          failCount: number;
        }>;
        listFolders: () => Promise<{ success: boolean; folders?: any[]; error?: string }>;
        checkEmails: (args?: { include_read?: boolean }) => Promise<{
          success: boolean;
          count: number;
          emails: any[];
          error?: string;
        }>;
        sendEmail: (args: { to: string; subject: string; body: string }) => Promise<{
          success: boolean;
          error?: string;
        }>;
        listLogs: (filters?: { direction?: string; status?: string; limit?: number; offset?: number }) => Promise<any[]>;
        getLog: (id: string) => Promise<any>;
        getLogCount: (filters?: { direction?: string; status?: string }) => Promise<number>;
        clearLogs: () => Promise<{ success: boolean; error?: string }>;
        onMonitorEvent: (callback: (data: any) => void) => void;
        removeMonitorEventListener: () => void;
      };
      /** 远程会话服务（WS 远程对话方案 P1）IPC 命名空间 */
      remoteSession: {
        /** 读取配置（端口、开关、TLS 模式） */
        getConfig: () => Promise<{ id: string; enabled: number; port: number; tls_mode: string }>;
        /** 更新配置（变更后按需自动重启服务） */
        updateConfig: (args: { enabled: boolean; port: number; tls_mode?: string }) => Promise<{ success: boolean; error?: string }>;
        /** 手动启停服务 */
        start: () => Promise<{ success: boolean; error?: string }>;
        stop: () => Promise<{ success: boolean }>;
        /** 运行状态（含局域网 IP 列表与在线设备） */
        getStatus: () => Promise<{
          isRunning: boolean;
          port: number | null;
          lanIps: string[];
          primaryIp: string | null;
          connectedCount: number;
          onlineDevices: Array<{ deviceId?: string; deviceName?: string; ip: string }>;
        }>;
        /** 生成配对码（短时效、一次性），返回二维码内容 */
        generatePairing: () => Promise<{ success: boolean; token?: string; url?: string; expiresAt?: number; error?: string }>;
        /** 已配对设备列表 */
        listDevices: () => Promise<Array<{ id: string; name: string; is_active: number; paired_at: string; last_seen_at: string | null }>>;
        /** 吊销设备（删除 token 记录，立即断开其连接） */
        revokeDevice: (id: string) => Promise<{ success: boolean; disconnected: number }>;
        /** 远程会话日志（分页） */
        listLogs: (filters?: { session_id?: string; status?: string; limit?: number; offset?: number }) => Promise<Array<{
          id: string; session_id: string; device_id: string | null; role: string;
          content: string; status: string; error_message: string | null; created_at: string;
        }>>;
        /** 服务事件监听（started/stopped/device-paired/device-connected/device-disconnected/message） */
        onEvent: (callback: (data: any) => void) => void;
        removeEventListener: () => void;
      };
      memory: {
        search: (args: { query: string; category?: string; includeArchive?: boolean; limit?: number }) => Promise<{ success: boolean; data?: any[]; error?: string }>;
        write: (args: { category: string; content: string; priority?: number; tags?: string[]; sourceConversationId?: string }) => Promise<{ success: boolean; data?: { id: string; priority: number }; error?: string }>;
        reflect: (args: { domain: string; focus: string }) => Promise<{ success: boolean; data?: { id: string }; error?: string }>;
        listCore: (args?: { category?: string }) => Promise<{ success: boolean; data?: any[]; error?: string }>;
        listActive: (args?: { category?: string; page?: number; pageSize?: number }) => Promise<{ success: boolean; data?: { items: any[]; total: number }; error?: string }>;
        listArchive: (args?: { retention?: string; page?: number; pageSize?: number }) => Promise<{ success: boolean; data?: { items: any[]; total: number }; error?: string }>;
        listReflection: (args?: { type?: string }) => Promise<{ success: boolean; data?: any[]; error?: string }>;
        getStats: () => Promise<{ success: boolean; data?: any; error?: string }>;
        update: (args: { id: string; memoryType: string; fields: Record<string, any> }) => Promise<{ success: boolean; error?: string }>;
        delete: (args: { id: string; memoryType: string }) => Promise<{ success: boolean; error?: string }>;
        restore: (args: { id: string }) => Promise<{ success: boolean; data?: { id: string }; error?: string }>;
        syncProfile: () => Promise<{ success: boolean; error?: string }>;
        runDecay: () => Promise<{ success: boolean; error?: string }>;
        searchRelations: (args: { memoryId: string; depth?: number }) => Promise<{ success: boolean; data?: any[]; error?: string }>;
        writeCore: (args: { category: string; key: string; value: string; source?: string }) => Promise<{ success: boolean; data?: { id: string }; error?: string }>;
        confirmCore: (args: { id: string }) => Promise<{ success: boolean; error?: string }>;
        isEnabled: () => Promise<{ success: boolean; data?: { enabled: boolean }; error?: string }>;
        getSettings: () => Promise<{ success: boolean; data?: any; error?: string }>;
        updateSettings: (changes: Record<string, any>) => Promise<{ success: boolean; error?: string }>;
        getAllRelations: (includeArchived?: boolean) => Promise<{ success: boolean; data?: any; error?: string }>;
        getByIds: (ids: string[]) => Promise<{ success: boolean; data?: any[]; error?: string }>;
        createRelation: (args: { sourceId: string; targetId: string; relationType: string; strength: number }) => Promise<{ success: boolean; data?: { created: boolean; id?: string }; error?: string }>;
        updateRelation: (args: { relationId: string; strength: number }) => Promise<{ success: boolean; error?: string }>;
        deleteRelation: (relationId: string) => Promise<{ success: boolean; error?: string }>;
        archive: (args: { id: string }) => Promise<{ success: boolean; error?: string }>;
        // 认知模型
        cognitiveList: (args?: { dimension?: string }) => Promise<{ success: boolean; data?: any[]; error?: string }>;
        cognitiveStats: () => Promise<{ success: boolean; data?: any; error?: string }>;
        cognitiveSummary: () => Promise<{ success: boolean; data?: { summary: string; token_estimate: number } | null; error?: string }>;
        cognitiveUpdate: (model?: string) => Promise<{ success: boolean; data?: { summary?: string }; error?: string }>;
        cognitiveEdit: (args: { id: string; fields: { title?: string; content?: string; confidence?: number } }) => Promise<{ success: boolean; error?: string }>;
        cognitiveToggleFreeze: (id: string) => Promise<{ success: boolean; data?: { is_frozen: number }; error?: string }>;
        cognitiveDelete: (id: string) => Promise<{ success: boolean; error?: string }>;
        cognitiveRollback: () => Promise<{ success: boolean; error?: string }>;
      };
      browser: {
        open: (url?: string) => Promise<any>;
        close: () => Promise<any>;
        navigate: (url: string) => Promise<any>;
        goBack: () => Promise<any>;
        goForward: () => Promise<any>;
        reload: () => Promise<any>;
        getCurrentUrl: () => Promise<string>;
        isOpen: () => Promise<boolean>;
        openExternal: (url: string) => Promise<any>;
        fetchUrl: (url: string, format?: string, maxLength?: number) => Promise<{ success: boolean; data?: string; error?: string }>;
        search: (query: string, count?: number) => Promise<{ success: boolean; data?: any[]; backend?: string; error?: string }>;
        /** 独立浏览器窗口导航事件（Agent web_open），返回取消监听函数 */
        onNavigationEvent: (callback: (data: any) => void) => () => void;
        /** 独立浏览器窗口关闭事件，返回取消监听函数 */
        onClosed: (callback: () => void) => () => void;
        removeListener: (channel: string) => void;
        // 内嵌浏览器视图
        embeddedShow: (bounds: { x: number; y: number; width: number; height: number }) => Promise<{ success: boolean }>;
        embeddedHide: () => Promise<{ success: boolean }>;
        /** 彻底关闭内嵌视图（禁用浏览器工具时调用） */
        embeddedClose: () => Promise<{ success: boolean }>;
        embeddedUpdateBounds: (bounds: { x: number; y: number; width: number; height: number }) => Promise<{ success: boolean }>;
        embeddedNavigate: (url: string) => Promise<{ success: boolean }>;
        embeddedGoBack: () => Promise<{ success: boolean }>;
        embeddedGoForward: () => Promise<{ success: boolean }>;
        embeddedReload: () => Promise<{ success: boolean }>;
        embeddedStop: () => Promise<{ success: boolean }>;
        embeddedGetUrl: () => Promise<string>;
        embeddedHasContent: () => Promise<boolean>;
        onEmbeddedNavigation: (callback: (data: any) => void) => void;
        removeEmbeddedNavigationListener: () => void;
        onEmbeddedFallbackHttp: (callback: (data: { fromUrl: string; toUrl: string }) => void) => () => void;
        onEmbeddedLoadingState: (callback: (data: { loading: boolean }) => void) => () => void;
        onEmbeddedTextSelected: (callback: (data: { text: string; sourceUrl: string; sourceTitle: string }) => void) => () => void;
        onEmbeddedTextSelectionCleared: (callback: () => void) => () => void;
        /** 主框架加载失败（DNS 失败/超时/证书错误等，非 HTTPS→HTTP 可回退的错误） */
        onEmbeddedLoadFailed: (
          callback: (data: { url: string; errorCode: number; errorDescription: string }) => void
        ) => () => void;
        /** 网页下载开始 */
        onDownloadStarted: (
          callback: (data: { filename: string; url: string; totalBytes: number }) => void
        ) => () => void;
        /** 网页下载结束 */
        onDownloadDone: (
          callback: (data: { filename: string; state: 'completed' | 'cancelled' | 'interrupted' }) => void
        ) => () => void;
        /** 提取内嵌 BrowserView 当前页面的文本内容（用于 AI 问答/摘要） */
        embeddedExtractContent: () => Promise<{ success: boolean; data?: { title: string; url: string; content: string; method: string }; error?: string }>;
        /** 提取内嵌 BrowserView 当前页面的 Markdown 内容（用于保存为笔记） */
        embeddedExtractMarkdown: () => Promise<{ success: boolean; data?: { title: string; url: string; markdown: string; method: string }; error?: string }>;
      };
      capability: {
        /** 获取所有能力列表 */
        list: () => Promise<{ success: boolean; data?: any[]; error?: string }>;
        /** 获取单个能力 */
        get: (id: string) => Promise<{ success: boolean; data?: any; error?: string }>;
        /** 创建能力 */
        create: (manifest: any) => Promise<{ success: boolean; error?: string }>;
        /** 更新能力 */
        update: (id: string, updates: any) => Promise<{ success: boolean; error?: string }>;
        /** 删除能力 */
        delete: (id: string) => Promise<{ success: boolean; error?: string }>;
        /** 切换能力启用/禁用状态 */
        toggle: (id: string, enabled: boolean) => Promise<{ success: boolean; error?: string }>;
        /** 测试能力执行 */
        testExecute: (id: string, args: Record<string, any>) => Promise<{ success: boolean; data?: any; error?: string }>;
        /** 能力发现 */
        discover: (query: string, category?: string) => Promise<{ found: boolean; capabilities?: any[]; message?: string }>;
        /** 能力执行 */
        execute: (id: string, args: Record<string, any>) => Promise<{ success: boolean; data?: any; error?: string }>;
        /**
         * 能力概览列表（轻量版，含认证状态与可执行状态）
         * 返回 DiscoveredCapability 概览数组
         */
        listBrief: (category?: string) => Promise<Array<{
          id: string;
          name: string;
          description: string;
          category: string;
          agentUsage: string;
          tags: string[];
          authStatus: {
            required: boolean;
            type?: 'bearer' | 'basic' | 'api_key';
            configured: boolean;
            missingFields?: string[];
          };
          readiness: {
            readyToExecute: boolean;
            issues: string[];
            level: 'ok' | 'warning' | 'error';
          };
        }>>;
        /** 导出能力为 .kiko-capability 文件 */
        exportCapability: (id: string) => Promise<{ success: boolean; path?: string; error?: string }>;
        /** 导入能力包文件 */
        importCapability: () => Promise<{ success: boolean; id?: string; error?: string }>;
      };
      attachment: {
        /** 弹出系统文件选择对话框，选择附件文件 */
        selectFiles: () => Promise<{ success: boolean; canceled?: boolean; files?: Array<{ path: string; name: string }>; error?: string }>;
        /** 解析指定路径的文件，返回纯文本内容 */
        parseFile: (filePath: string) => Promise<{
          success: boolean;
          fileName?: string;
          fileType?: string;
          fileSize?: number;
          content?: string;
          charCount?: number;
          error?: string;
        }>;
        /** 弹出图片选择对话框（仅图片格式），供视觉识别工具使用 */
        selectImages: () => Promise<{ success: boolean; canceled?: boolean; files?: Array<{ path: string; name: string; size: number }>; error?: string }>;
        /** 读取图片文件为 base64 编码（不含 data: 前缀） */
        readImage: (filePath: string) => Promise<{ success: boolean; base64?: string; mime?: string; fileName?: string; size?: number; error?: string }>;
        /** 读取对话的会话级附件挂载列表 */
        getMountedAttachments: (conversationId: string) => Promise<{
          success: boolean;
          attachments?: Array<{
            id: string;
            fileName: string;
            fileType: string;
            fileSize: number;
            charCount: number;
            sourcePath: string;
            isImage?: boolean;
          }>;
          error?: string;
        }>;
        /** 写入对话的会话级附件挂载列表 */
        setMountedAttachments: (
          conversationId: string,
          attachments: Array<{
            id: string;
            fileName: string;
            fileType: string;
            fileSize: number;
            charCount: number;
            sourcePath: string;
            isImage?: boolean;
          }>
        ) => Promise<{ success: boolean; error?: string }>;
      };
      heartbeat: {
        /** 获取心跳全局状态 */
        getState: () => Promise<any>;
        /** 切换心跳全局启用 */
        toggleGlobal: (enabled: boolean) => Promise<{ success: boolean }>;
        /** 切换全局执行模式（驻守/外出） */
        setExecMode: (mode: 'stationed' | 'away') => Promise<{ success: boolean }>;
        /** 创建心跳规则 */
        createRule: (args: Record<string, any>) => Promise<{ id: string }>;
        /** 更新心跳规则 */
        updateRule: (id: string, fields: Record<string, any>) => Promise<void>;
        /** 删除心跳规则 */
        deleteRule: (id: string) => Promise<void>;
        /** 列出所有心跳规则 */
        listRules: () => Promise<any[]>;
        /** 获取单个心跳规则 */
        getRule: (id: string) => Promise<any | null>;
        /** 切换心跳规则启用 */
        toggleRule: (id: string, enabled: boolean) => Promise<void>;
        /** 获取心跳日志（支持时间范围筛选） */
        getLogs: (filters?: { rule_id?: string; status?: string; start_date?: string; end_date?: string; page?: number; page_size?: number }) => Promise<any[]>;
        /** 归档日志（批量：7天前压缩归档，30天前删除） */
        archiveLogs: () => Promise<{ success: boolean; archived: number; deleted: number }>;
        /** 清理已归档日志（删除所有 archived=1 的记录） */
        cleanupArchivedLogs: () => Promise<{ success: boolean; deleted: number }>;
        /** 归档单条日志 */
        archiveLog: (id: string) => Promise<{ success: boolean }>;
        /** 删除单条日志 */
        deleteLog: (id: string) => Promise<{ success: boolean }>;
        /** 手动触发一次心跳 */
        triggerManual: (ruleId: string) => Promise<void>;
        /** 获取心智模型 */
        getMentalModel: (ruleId: string) => Promise<any>;
        /** 重置心智模型 */
        resetMentalModel: (ruleId: string) => Promise<void>;
        /** 手动触发心智迭代 */
        triggerMentalIteration: (ruleId: string) => Promise<any>;
        /** 获取预置模板 */
        getTemplates: () => Promise<any[]>;
        /** 获取可用模型列表 */
        getModels: () => Promise<{ provider_id: string | null; provider_name: string | null; models: string[] }>;
        /** 更新规则级效果反馈文本 */
        updateRuleFeedback: (id: string, feedbackText: string) => Promise<void>;
        /** 更新日志级轻量标记（1=有帮助, -1=无帮助, 0=取消标记） */
        updateLogFeedback: (logId: string, score: number) => Promise<void>;
        /** 心跳状态变更 */
        onStateUpdate: (callback: (data: any) => void) => void;
        /** Agent 执行步骤 */
        onAgentStep: (callback: (data: any) => void) => void;
        /** 波形数据点 */
        onWavePoint: (callback: (data: any) => void) => void;
        /** 心智迭代完成通知 */
        onMentalIteration: (callback: (data: any) => void) => void;
        /** 移除所有心跳事件监听 */
        removeListeners: () => void;
      };
      handoff: {
        /** 交接事项记录结构（Agent → 用户收件箱）：
         * { id, source, ruleId, ruleName, type: 'notify'|'ask', title, content,
         *   suggestedActions: string[], status: 'pending'|'injected'|'resolved'|'dismissed',
         *   conversationId, resolutionSummary, createdAt, updatedAt } */
        /** 列出交接事项（默认 pending，可按状态过滤） */
        list: (args?: { status?: string; limit?: number }) => Promise<{ success: boolean; items: any[] }>;
        /** 获取待处理数量（收件箱徽标） */
        pendingCount: () => Promise<{ success: boolean; count: number }>;
        /** 获取交接条目详情 + 关联心跳日志背景 */
        getContext: (id: string) => Promise<{ success: boolean; item?: any; heartbeatThinking?: string | null; error?: string }>;
        /** 标记为已注入对话 */
        markInjected: (id: string, conversationId: string) => Promise<{ success: boolean; error?: string }>;
        /** 标记为已忽略 */
        markDismissed: (id: string) => Promise<{ success: boolean; error?: string }>;
        /** 销账回写（对话处理完成后标记 resolved，附摘要） */
        resolve: (id: string, summary?: string) => Promise<{ success: boolean; error?: string }>;
        /** 新交接事项推送 */
        onNew: (callback: (data: any) => void) => void;
        /** 移除交接事件监听 */
        removeListeners: () => void;
      };
      dashboard: {
        /** 仪表盘聚合数据（11 张卡的只读概览，单卡查询失败降级为空值） */
        getOverview: () => Promise<{ success: boolean; data?: any; error?: string }>;
      };
      aaa: {
        /** 列出所有 AAA 应用 */
        listApps: () => Promise<any[]>;
        /** 获取单个 AAA 应用 */
        getApp: (appId: string) => Promise<any | null>;
        /** 创建 AAA 应用 */
        createApp: (config: any) => Promise<any>;
        /** 更新 AAA 应用元数据 */
        updateApp: (appId: string, updates: any) => Promise<any>;
        /** 删除 AAA 应用及其全部数据 */
        deleteApp: (appId: string) => Promise<void>;
        /** 数据 CRUD */
        crud: {
          create: (appId: string, data: Record<string, any>) => Promise<{ id: string; data: Record<string, any> }>;
          update: (appId: string, id: string, data: Record<string, any>) => Promise<Record<string, any>>;
          delete: (appId: string, id: string) => Promise<void>;
          get: (appId: string, id: string) => Promise<Record<string, any> | null>;
          query: (appId: string, options: any) => Promise<{ rows: any[]; total: number }>;
        };
        /** 导出应用为目录（弹出目录选择对话框） */
        exportApp: (appId: string) => Promise<{ success: boolean; dir?: string; error?: string; canceled?: boolean }>;
        /** 从目录导入应用（弹出目录选择对话框） */
        importApp: () => Promise<{ success: boolean; app?: any; error?: string; canceled?: boolean }>;
        /** 对选中记录执行已绑定的 custom capability（失败时 throw，前端 try-catch） */
        executeCustomCapability: (appId: string, capabilityId: string, recordId: string) =>
          Promise<{ data?: any }>;
        /** 对选中记录执行已定义的 AI Action（失败时 throw，前端 try-catch） */
        executeAIAction: (appId: string, actionId: string, recordId: string) =>
          Promise<{ content: string }>;
        /** 控制所有 AAA 应用的 Agent 工具是否自动启用 */
        setToolsEnabled: (enabled: boolean) => Promise<void>;
        /** 控制单个 AAA 应用的 Agent CRUD 工具是否对 Agent 暴露（返回更新后的应用） */
        setAppToolsEnabled: (appId: string, enabled: boolean) => Promise<any>;
        /** 应用注册事件 */
        onAppRegistered: (callback: (app: any) => void) => () => void;
        /** 应用注销事件 */
        onAppUnregistered: (callback: (appId: string) => void) => () => void;
        /** 应用更新事件（schema/layout/capability 等变更后触发） */
        onAppUpdated: (callback: (app: any) => void) => () => void;
        /** 移除所有 AAA 事件监听 */
        removeListeners: () => void;
      };
      vision: {
        /** 缓存图片到主进程，返回 image_id（Agent 模式发送消息前调用） */
        cacheImage: (base64: string, mime: string, fileName: string) => Promise<{ success: boolean; imageId?: string; error?: string }>;
        /** 清理图片缓存（消息发送完成后调用） */
        clearCache: (imageIds: string[]) => Promise<{ success: boolean }>;
        /** 读取视觉模型配置（api_key 脱敏，配置页展示用） */
        getConfig: () => Promise<{ success: boolean; config?: any; error?: string }>;
        /** 保存视觉模型配置 */
        saveConfig: (config: {
          service_url: string;
          api_key?: string;
          model_id: string;
          detail: string;
          max_image_size: number;
        }) => Promise<{ success: boolean; error?: string }>;
        /** 测试视觉模型连接 */
        testConnection: (config: {
          service_url: string;
          api_key?: string;
          model_id: string;
          detail: string;
          max_image_size: number;
        }) => Promise<{ success: boolean; reply?: string; error?: string }>;
      };
      /** Task Workspace（任务工作空间）IPC 命名空间 */
      taskWorkspace: {
        /** 列出任务（可选状态过滤） */
        listTasks: (status?: 'active' | 'completed' | 'archived') => Promise<any[]>;
        /** 获取单个任务详情 */
        getTask: (taskId: string) => Promise<any | null>;
        /** 创建任务（自动生成第一帧） */
        createTask: (title: string, description: string, preferredModel?: string) => Promise<any>;
        /** 拉取任务的 Agent 进度事件历史（挂载时先拉取再订阅，消除竞态） */
        getAgentProgress: (taskId: string) => Promise<any[]>;
        /** 删除任务及其全部状态和帧 */
        deleteTask: (taskId: string) => Promise<void>;
        /** 归档任务 */
        archiveTask: (taskId: string) => Promise<void>;
        /** 标记任务完成 */
        completeTask: (taskId: string) => Promise<void>;
        /** 获取任务下所有帧（按 index 升序） */
        getFrames: (taskId: string) => Promise<any[]>;
        /** 获取单个帧 */
        getFrame: (frameId: string) => Promise<any | null>;
        /** 获取任务状态（Agent 的"记忆"） */
        getState: (taskId: string) => Promise<any | null>;
        /** 导出任务为 PDF（主进程离屏渲染 + printToPDF） */
        exportPdf: (taskId: string) => Promise<
          { success: boolean; path?: string; error?: string; canceled?: boolean }
        >;
        /** 通知主进程导出页渲染就绪（仅导出窗口使用） */
        notifyExportReady: () => void;
        /** 触发帧内按钮动作，Agent 将基于动作生成下一帧 */
        clickAction: (taskId: string, frameId: string, actionId: string, preferredModel?: string) => Promise<void>;
        /** 发送文本指令，Agent 将生成下一帧 */
        sendCommand: (taskId: string, text: string, preferredModel?: string) => Promise<void>;
        /** 重新生成当前帧（基于当前 State，帧序号不变） */
        rebuildFrame: (taskId: string, preferredModel?: string) => Promise<void>;
        /** 获取当前活跃 Provider 的 ID 和模型列表 */
        getActiveProvider: () => Promise<{ id: string; models: string } | null>;
        /** 监听帧渲染完成事件（返回取消订阅函数） */
        onFrameRendered: (callback: (data: { taskId: string; frame: any }) => void) => () => void;
        /** 帧生成失败事件 */
        onFrameError: (callback: (data: { taskId: string; error: string }) => void) => () => void;
        /** 任务完成事件（用户点击"任务完成"按钮触发） */
        onTaskCompleted: (callback: (data: { taskId: string }) => void) => () => void;
        /** Agent 工作进度事件（实时工作流面板使用） */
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
        }) => void) => () => void;
        /** 移除所有 task-workspace 事件监听 */
        removeListeners: () => void;
      };
    };
  }
}
