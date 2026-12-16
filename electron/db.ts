import sqlite3 from 'sqlite3';
import path from 'path';
import { app, ipcMain } from 'electron';
import fs from 'fs-extra';

// Ensure userData directory exists
const isDev = !app.isPackaged;
const dbFolder = isDev 
  ? path.join(__dirname, '../db') 
  : app.getPath('userData');

fs.ensureDirSync(dbFolder);

const dbPath = path.join(dbFolder, 'kikoai.db');
let dbInstance: sqlite3.Database;

export function initDB() {
  dbInstance = new sqlite3.Database(dbPath, (err) => {
    if (err) {
      console.error('Could not connect to database', err);
    } else {
      console.log('Connected to database at', dbPath);
    }
  });

  // Create tables based on design doc
  const schema = `
    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT
    );
    
    CREATE TABLE IF NOT EXISTS llm_providers (
      id TEXT PRIMARY KEY,
      name TEXT,
      type TEXT,
      base_url TEXT,
      api_key TEXT,
      models TEXT,
      is_active INTEGER,
      config TEXT,
      created_at TEXT
    );

    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      title TEXT,
      created_at TEXT,
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT,
      role TEXT,
      content TEXT,
      type TEXT,
      metadata TEXT,
      created_at TEXT,
      FOREIGN KEY(conversation_id) REFERENCES conversations(id)
    );
    
    CREATE TABLE IF NOT EXISTS plugins (
      id TEXT PRIMARY KEY,
      version TEXT,
      enabled INTEGER,
      settings TEXT,
      installed_at TEXT
    );

    -- Knowledge Base Tables
    CREATE TABLE IF NOT EXISTS kb_folders (
      id TEXT PRIMARY KEY,
      path TEXT UNIQUE,
      name TEXT,
      parent_path TEXT,
      is_selected INTEGER DEFAULT 0,
      note_count INTEGER DEFAULT 0,
      indexed_count INTEGER DEFAULT 0,
      created_at TEXT,
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS kb_notes (
      id TEXT PRIMARY KEY,
      path TEXT UNIQUE,
      folder_id TEXT,
      title TEXT,
      content TEXT,
      content_hash TEXT,
      summary TEXT,
      keywords TEXT,
      category TEXT,
      tags TEXT,
      word_count INTEGER,
      is_favorite INTEGER DEFAULT 0,
      is_indexed INTEGER DEFAULT 0,
      index_error TEXT,
      obsidian_modified TEXT,
      indexed_at TEXT,
      created_at TEXT,
      updated_at TEXT,
      FOREIGN KEY (folder_id) REFERENCES kb_folders(id)
    );

    CREATE TABLE IF NOT EXISTS kb_index_tasks (
      id TEXT PRIMARY KEY,
      note_id TEXT,
      note_path TEXT,
      action TEXT,
      status TEXT,
      error TEXT,
      created_at TEXT,
      started_at TEXT,
      completed_at TEXT,
      FOREIGN KEY (note_id) REFERENCES kb_notes(id)
    );

    CREATE TABLE IF NOT EXISTS kb_categories (
      id TEXT PRIMARY KEY,
      name TEXT UNIQUE,
      description TEXT,
      color TEXT,
      icon TEXT,
      parent_id TEXT,
      sort_order INTEGER DEFAULT 0,
      created_at TEXT
    );

    CREATE TABLE IF NOT EXISTS kb_tags (
      id TEXT PRIMARY KEY,
      name TEXT UNIQUE,
      color TEXT,
      usage_count INTEGER DEFAULT 0,
      created_at TEXT
    );

    CREATE TABLE IF NOT EXISTS kb_note_tags (
      note_id TEXT,
      tag_id TEXT,
      PRIMARY KEY (note_id, tag_id),
      FOREIGN KEY (note_id) REFERENCES kb_notes(id),
      FOREIGN KEY (tag_id) REFERENCES kb_tags(id)
    );

    CREATE TABLE IF NOT EXISTS kb_qa_history (
      id TEXT PRIMARY KEY,
      question TEXT,
      answer TEXT,
      source_notes TEXT,
      feedback INTEGER,
      created_at TEXT
    );

    CREATE TABLE IF NOT EXISTS personality_profiles (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      avatar TEXT,
      system_prompt TEXT NOT NULL,
      temperature REAL DEFAULT 0.7,
      max_tokens INTEGER DEFAULT 0, -- 0 = 不限制（由模型/服务商决定输出上限）
      is_builtin INTEGER DEFAULT 0,
      is_active INTEGER DEFAULT 0,
      sort_order INTEGER DEFAULT 0,
      created_at TEXT,
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS memos (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      content TEXT,
      remind_at TEXT,
      remind_notified INTEGER DEFAULT 0,
      is_done INTEGER DEFAULT 0,
      created_at TEXT,
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS todos (
      id TEXT PRIMARY KEY,
      content TEXT NOT NULL,
      is_completed INTEGER DEFAULT 0,
      priority INTEGER DEFAULT 0,
      due_date TEXT,
      category TEXT,
      created_at TEXT,
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL DEFAULT 'info',
      message TEXT NOT NULL,
      source TEXT,
      is_read INTEGER DEFAULT 0,
      created_at TEXT
    );

    CREATE TABLE IF NOT EXISTS scheduled_tasks (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      instruction TEXT NOT NULL,
      model TEXT,
      provider_id TEXT,
      frequency TEXT NOT NULL DEFAULT 'once',
      cron_expr TEXT,
      next_run_at TEXT NOT NULL,
      last_run_at TEXT,
      is_enabled INTEGER DEFAULT 1,
      created_at TEXT,
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS scheduled_task_logs (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      task_title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      model TEXT,
      result TEXT,
      error TEXT,
      started_at TEXT,
      completed_at TEXT,
      duration_ms INTEGER,
      created_at TEXT
    );

    CREATE TABLE IF NOT EXISTS email_configs (
      id TEXT PRIMARY KEY,
      imap_server TEXT NOT NULL,
      imap_port INTEGER DEFAULT 993,
      imap_username TEXT NOT NULL,
      imap_password TEXT NOT NULL,
      smtp_server TEXT NOT NULL,
      smtp_port INTEGER DEFAULT 465,
      smtp_username TEXT NOT NULL,
      smtp_password TEXT NOT NULL,
      monitor_enabled INTEGER DEFAULT 0,
      monitor_interval INTEGER DEFAULT 300,
      mail_folder TEXT DEFAULT 'INBOX',
      allowed_senders TEXT,
      is_active INTEGER DEFAULT 1,
      created_at TEXT,
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS communication_logs (
      id TEXT PRIMARY KEY,
      direction TEXT NOT NULL,
      channel TEXT DEFAULT 'email',
      sender TEXT NOT NULL,
      recipient TEXT NOT NULL,
      subject TEXT NOT NULL,
      content TEXT NOT NULL,
      message_id TEXT,
      reply_to_id TEXT,
      status TEXT DEFAULT 'pending',
      error_message TEXT,
      agent_response TEXT,
      received_at TEXT,
      processed_at TEXT,
      created_at TEXT
    );

    CREATE TABLE IF NOT EXISTS quick_commands (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      trigger TEXT UNIQUE NOT NULL,
      description TEXT,
      prompt_template TEXT NOT NULL,
      variables TEXT DEFAULT '[]',
      is_builtin INTEGER DEFAULT 0,
      is_premium INTEGER DEFAULT 0,
      enabled INTEGER DEFAULT 1,
      "order" INTEGER DEFAULT 0,
      created_at TEXT,
      updated_at TEXT
    );

    -- ========== 记忆系统表 ==========

    -- Layer0: 核心记忆层（Agent身份、工作原则、用户画像、长期事实）
    CREATE TABLE IF NOT EXISTS memory_core (
      id TEXT PRIMARY KEY,
      category TEXT NOT NULL,                 -- 'identity' | 'principle' | 'user_profile' | 'long_term_fact'
      key TEXT NOT NULL,                      -- 分类下的键名，如 'name', 'role', 'work_method'
      value TEXT NOT NULL,                    -- 值内容
      source TEXT DEFAULT 'user',             -- 'user' | 'profile_sync' | 'agent_suggest'
      is_confirmed INTEGER DEFAULT 1,         -- 是否经用户确认（agent_suggest 需确认后变为1）
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(category, key)
    );

    -- Layer1: 活跃记忆层（事实/偏好/项目/任务/经验）
    CREATE TABLE IF NOT EXISTS memory_active (
      id TEXT PRIMARY KEY,
      category TEXT NOT NULL,                -- 'fact' | 'preference' | 'project' | 'task' | 'experience'
      content TEXT NOT NULL,                 -- 记忆内容
      priority INTEGER NOT NULL DEFAULT 3,   -- 1-5 (P1临时 ~ P5核心)
      heat REAL NOT NULL DEFAULT 1.0,        -- 热度值 (0.0-1.0)
      status TEXT NOT NULL DEFAULT 'NEW',    -- 'NEW' | 'ACTIVE' | 'STABLE' | 'DECAYING'
      tags TEXT DEFAULT '[]',                -- 标签列表 (JSON数组)
      source_conversation_id TEXT,           -- 来源对话ID
      last_accessed_at TEXT,                 -- 最后访问时间
      access_count INTEGER DEFAULT 0,        -- 访问次数
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_memory_active_cat_pri ON memory_active(category, priority DESC);
    CREATE INDEX IF NOT EXISTS idx_memory_active_heat ON memory_active(heat ASC, status);

    -- Layer2: 归档记忆层（低活跃度历史记忆）
    CREATE TABLE IF NOT EXISTS memory_archive (
      id TEXT PRIMARY KEY,
      original_id TEXT NOT NULL,             -- 原活跃记忆ID
      category TEXT NOT NULL,
      content TEXT NOT NULL,
      original_priority INTEGER,             -- 归档前的优先级
      retention TEXT NOT NULL DEFAULT 'medium', -- 'short'(30d) | 'medium'(90d) | 'long'(180d) | 'permanent'
      archived_at TEXT NOT NULL,
      expires_at TEXT,                        -- 过期时间（permanent为NULL）
      reactivated_count INTEGER DEFAULT 0,    -- 被重新激活的次数
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_memory_archive_expires ON memory_archive(expires_at);

    -- Layer3: 反思记忆层（从大量事实中提炼规律）
    CREATE TABLE IF NOT EXISTS memory_reflection (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,                    -- 'user_profile' | 'project_summary' | 'behavior_pattern' | 'experience_rule'
      title TEXT NOT NULL,                   -- 反思结论标题
      content TEXT NOT NULL,                -- 反思结论内容
      source_memory_ids TEXT DEFAULT '[]',   -- 来源记忆ID列表 (JSON数组)
      confidence REAL DEFAULT 0.5,           -- 置信度 (0.0-1.0)
      trigger_type TEXT,                     -- 'daily' | 'weekly' | 'monthly' | 'threshold' | 'event'
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    -- Layer4: 关系图谱层（记忆之间的连接关系）
    CREATE TABLE IF NOT EXISTS memory_relations (
      id TEXT PRIMARY KEY,
      source_id TEXT NOT NULL,               -- 源记忆ID
      target_id TEXT NOT NULL,               -- 目标记忆ID
      relation_type TEXT NOT NULL,           -- 'BELONGS_TO' | 'DEPENDS_ON' | 'RELATED_TO' | 'BEFORE' | 'OWNER_OF' | 'PART_OF'
      strength REAL DEFAULT 1.0,             -- 关系强度 (0.0-1.0)
      source TEXT DEFAULT 'auto',            -- 关系来源: 'auto_tag' | 'auto_conversation' | 'auto_reflection' | 'manual'
      source_archived INTEGER DEFAULT 0,     -- 源记忆是否已归档（0=活跃, 1=已归档）
      target_archived INTEGER DEFAULT 0,     -- 目标记忆是否已归档（0=活跃, 1=已归档）
      created_at TEXT NOT NULL,
      UNIQUE(source_id, target_id, relation_type)
    );

    CREATE INDEX IF NOT EXISTS idx_memory_relations_source ON memory_relations(source_id);
    CREATE INDEX IF NOT EXISTS idx_memory_relations_target ON memory_relations(target_id);

    -- 记忆操作日志
    CREATE TABLE IF NOT EXISTS memory_logs (
      id TEXT PRIMARY KEY,
      operation TEXT NOT NULL,               -- 'create' | 'read' | 'update' | 'archive' | 'restore' | 'delete' | 'reflect'
      memory_id TEXT,                        -- 操作的记忆ID
      memory_type TEXT,                      -- 'core' | 'active' | 'archive' | 'reflection'
      detail TEXT,                           -- 操作详情
      created_at TEXT NOT NULL
    );

    -- 记忆模块设置（简单的 key-value 持久化）
    CREATE TABLE IF NOT EXISTS memory_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    -- Layer5: 认知模型层（Agent 的思考方式元认知）
    -- 描述 Agent 当前形成的思考方式，由反思记忆提炼而来，注入 system prompt 引导思考
    CREATE TABLE IF NOT EXISTS memory_cognitive_model (
      id TEXT PRIMARY KEY,
      dimension TEXT NOT NULL,                 -- 维度: 'decision_preference' | 'reasoning_pattern' | 'risk_awareness' | 'confidence_calibration' | 'strategy_library'
      title TEXT NOT NULL,                     -- 该条认知的简短标题
      content TEXT NOT NULL,                   -- 认知内容（结构化描述）
      confidence REAL DEFAULT 0.5,             -- 置信度 (0.0-1.0)
      hit_count INTEGER DEFAULT 0,             -- 命中次数（被注入 prompt 的次数）
      source_reflection_ids TEXT DEFAULT '[]', -- 来源反思记忆 ID 列表 (JSON 数组)
      version INTEGER DEFAULT 1,               -- 版本号，每次更新递增
      is_active INTEGER DEFAULT 1,             -- 是否生效（0=已失效/被替换，1=生效中）
      is_frozen INTEGER DEFAULT 0,             -- 是否冻结（1=用户锁定，不被自动更新覆盖）
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_cognitive_model_dim ON memory_cognitive_model(dimension, is_active);
    CREATE INDEX IF NOT EXISTS idx_cognitive_model_active ON memory_cognitive_model(is_active, updated_at DESC);

    -- 认知模型摘要表（压缩后的核心要点，用于 prompt 注入，避免全量注入浪费 token）
    -- 保留当前版本 + 上一版本，用于回滚
    CREATE TABLE IF NOT EXISTS memory_cognitive_summary (
      id TEXT PRIMARY KEY,
      summary TEXT NOT NULL,                   -- 压缩后的核心要点（几十 token）
      token_estimate INTEGER,                  -- 预估 token 数
      generated_at TEXT NOT NULL,
      is_current INTEGER DEFAULT 1             -- 是否为当前生效版本
    );

    -- 认知模型快照表（摘要 + 条目完整快照，回滚时一起恢复，避免摘要与条目错配）
    CREATE TABLE IF NOT EXISTS memory_cognitive_snapshot (
      id TEXT PRIMARY KEY,
      items_json TEXT NOT NULL,                -- 生效条目的完整 JSON 快照
      summary TEXT NOT NULL,                   -- 该版本的压缩摘要
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_cognitive_snapshot_time ON memory_cognitive_snapshot(created_at DESC);

    -- ========== 能力注册中心表 ==========

    CREATE TABLE IF NOT EXISTS capabilities (
      id TEXT PRIMARY KEY,
      version TEXT NOT NULL DEFAULT '1.0.0',
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'external',
      tags TEXT DEFAULT '[]',
      enabled INTEGER DEFAULT 1,
      is_premium INTEGER DEFAULT 0,
      permissions TEXT DEFAULT '[]',
      executor TEXT NOT NULL,
      agent_usage TEXT NOT NULL,
      input_schema TEXT NOT NULL,
      output_schema TEXT,
      examples TEXT,
      source TEXT DEFAULT 'user',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_capabilities_category ON capabilities(category);
    CREATE INDEX IF NOT EXISTS idx_capabilities_enabled ON capabilities(enabled);

    -- ========== AAA Runtime 表 ==========

    -- AAA 应用注册表：每个 AAA 应用一行，存储 schema/layout/capability 配置
    CREATE TABLE IF NOT EXISTS aaa_apps (
      id TEXT PRIMARY KEY,             -- 应用 ID, 如 'book'
      name TEXT NOT NULL,              -- 显示名
      icon TEXT NOT NULL DEFAULT 'AppWindow',  -- lucide 图标名
      version TEXT NOT NULL DEFAULT '1.0.0',
      schema TEXT NOT NULL,            -- SchemaDef JSON
      layout TEXT NOT NULL,            -- LayoutDef JSON
      capability TEXT NOT NULL,        -- CapabilityDef JSON
      agent_tools_enabled INTEGER NOT NULL DEFAULT 1,  -- 该应用的 Agent CRUD 工具是否暴露给 Agent（0=仅前端可用，不占 Agent 上下文）
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    -- 视觉识别工具配置表（单行配置，id 固定为 'default'）
    CREATE TABLE IF NOT EXISTS vision_config (
      id TEXT PRIMARY KEY DEFAULT 'default',
      service_url TEXT,                -- 视觉模型服务商 OpenAI 兼容端点
      api_key TEXT,                    -- API Key（AES-256-CBC 加密存储）
      model_id TEXT,                   -- 视觉模型 ID，如 gpt-4o / qwen3.7-plus / glm-4.6v-flash
      detail TEXT DEFAULT 'auto',      -- OpenAI Vision detail 参数：low/high/auto
      max_image_size INTEGER DEFAULT 5242880,  -- 单张图片体积上限（字节），默认 5MB
      updated_at TEXT
    );

    -- Task Workspace 任务表
    CREATE TABLE IF NOT EXISTS task_ws_tasks (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      current_frame_id TEXT,
      frame_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    -- Task Workspace 任务状态表（与任务一对一）
    CREATE TABLE IF NOT EXISTS task_ws_states (
      task_id TEXT PRIMARY KEY,
      completed_items TEXT NOT NULL DEFAULT '[]',
      current_phase TEXT,
      pending_items TEXT NOT NULL DEFAULT '[]',
      context_summary TEXT NOT NULL DEFAULT '',
      frame_summaries TEXT NOT NULL DEFAULT '[]',  -- JSON: FrameSummary[]，按帧累积的历史摘要
      updated_at TEXT NOT NULL,
      FOREIGN KEY (task_id) REFERENCES task_ws_tasks(id) ON DELETE CASCADE
    );

    -- Task Workspace 帧表
    CREATE TABLE IF NOT EXISTS task_ws_frames (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      "index" INTEGER NOT NULL,
      title TEXT NOT NULL,
      subtitle TEXT,
      icon TEXT,
      widgets TEXT NOT NULL,
      actions TEXT NOT NULL,
      trigger_message TEXT NOT NULL,
      trigger_type TEXT NOT NULL,
      agent_note TEXT,
      is_rebuilt INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      FOREIGN KEY (task_id) REFERENCES task_ws_tasks(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_task_ws_frames_task_id ON task_ws_frames(task_id, "index");

    -- ========== 笔记仓库快照表 ==========
    -- Agent 工具写入/删除笔记前保存旧版本快照（类似 Obsidian File Recovery），
    -- 为笔记仓库前端的 AI 修改 diff 查看与回滚功能提供数据基础
    CREATE TABLE IF NOT EXISTS vault_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      path TEXT NOT NULL,                  -- 笔记相对路径（相对 vault 根目录，/ 分隔符）
      content TEXT NOT NULL,               -- 快照时的完整原文（含 YAML frontmatter）
      word_count INTEGER DEFAULT 0,        -- 字数（纯文本，去空白）
      source TEXT NOT NULL DEFAULT 'ai',   -- 写入来源: 'ai'（预留 'user' 手动快照）
      tool TEXT,                           -- 触发快照的 Agent 工具名（如 edit_note）
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_vault_snapshots_path ON vault_snapshots(path, id);

    -- ========== MCP 服务器配置表（MCP 客户端模块，设计方案 §5.1）==========
    -- headers/env 列存 JSON 字符串，其中敏感值（Authorization/token/secret/key 类）
    -- 已用 AES-256-CBC 单值加密（D8），非敏感项明文便于调试
    CREATE TABLE IF NOT EXISTS mcp_servers (
      id TEXT PRIMARY KEY,                   -- UUID
      name TEXT NOT NULL UNIQUE,             -- 服务器名（工具命名空间一部分，限 [a-z0-9_] 小写规范）
      transport TEXT NOT NULL,               -- 'http' | 'sse' | 'stdio'
      url TEXT,                              -- http/sse 型端点
      headers TEXT,                          -- JSON：HTTP 认证头（敏感值加密后存储）
      command TEXT,                          -- stdio 型可执行命令（如 node/npx）
      args TEXT,                             -- JSON：命令参数数组
      env TEXT,                              -- JSON：环境变量（敏感值加密后存储）
      enabled INTEGER DEFAULT 0,             -- 服务器级开关（D3）
      status TEXT DEFAULT 'disconnected',    -- connected | disconnected | error | connecting
      last_error TEXT,                       -- 最近一次连接/调用错误信息
      tool_count INTEGER DEFAULT 0,          -- 已发现工具数（缓存展示用）
      created_at TEXT,
      updated_at TEXT
    );

    -- MCP 工具级开关表（D3 工具级细控，设计方案 §5.2）
    -- 默认全部启用（enabled=1），用户可单独禁用某工具以控制上下文成本
    CREATE TABLE IF NOT EXISTS mcp_tool_overrides (
      server_id TEXT NOT NULL,
      tool_name TEXT NOT NULL,               -- MCP 原始工具名（不含 mcp_ 前缀）
      enabled INTEGER DEFAULT 1,
      PRIMARY KEY (server_id, tool_name),
      FOREIGN KEY (server_id) REFERENCES mcp_servers(id) ON DELETE CASCADE
    );

    -- AAA 应用数据表 (动态建表, 每应用一张)
    -- 命名规则: aaa_data_<app_id>
    -- 由 SQLiteAdapter.initStorage() 创建, 字段由 SchemaEngine.toCreateTableDDL() 生成
    -- 统一系统列: id, created_at, updated_at, created_by
  `;

  dbInstance.exec(schema, (err) => {
    if (err) {
      console.error('Failed to initialize database:', err);
    } else {
      console.log('Database initialized');
      migrateCapabilitiesTable();
      migrateMemoryRelationsTable();
      migrateTaskWsStatesTable();
      createFTSTables();
      createMemoryFTSTables();
      seedPersonalityProfiles();
      seedQuickCommands();
      migrateMaxTokensUnlimited();
      migrateNoteVaultDefault();
      migrateConversationsMcpMounted();
      migrateConversationsAttachmentsMounted();
      migrateAAAppsAgentToolsEnabled();
    }
  });

  /**
   * T1.6a 列迁移：conversations 表新增 mcp_mounted 列（会话级 MCP 挂载，设计方案 §8 T1.6）
   *
   * - 存储 JSON 数组字符串（规范化服务器名列表），NULL/空数组 = 该对话不挂载任何 MCP 工具
   * - 旧库升级不丢数据：ALTER TABLE ADD COLUMN 追加可空列，旧行保持 NULL
   * - 注意：项目未开启 PRAGMA foreign_keys，此处为纯列追加不涉级联
   */
  function migrateConversationsMcpMounted() {
    dbInstance.all("PRAGMA table_info(conversations)", (err, columns: any[]) => {
      if (err) {
        console.error('[DB] Failed to check conversations columns:', err);
        return;
      }
      const columnNames = columns.map(col => col.name);
      if (!columnNames.includes('mcp_mounted')) {
        dbInstance.run(
          'ALTER TABLE conversations ADD COLUMN mcp_mounted TEXT DEFAULT NULL',
          (alterErr) => {
            if (alterErr) {
              console.error('[DB] Failed to add mcp_mounted column:', alterErr);
            } else {
              console.log('[DB] Migrated conversations table: added mcp_mounted column');
            }
          }
        );
      }
    });
  }

  /**
   * 列迁移：conversations 表新增 attachments_mounted 列（会话级附件挂载）
   *
   * - 存储 JSON 数组字符串（附件描述信息：文件名/类型/大小/字数/源路径/是否图片），
   *   不存储解析后的正文，避免数据库膨胀；恢复挂载时按源路径重新解析
   * - NULL/空数组 = 该对话未挂载任何附件
   * - 旧库升级不丢数据：ALTER TABLE ADD COLUMN 追加可空列，旧行保持 NULL
   */
  function migrateConversationsAttachmentsMounted() {
    dbInstance.all("PRAGMA table_info(conversations)", (err, columns: any[]) => {
      if (err) {
        console.error('[DB] Failed to check conversations columns:', err);
        return;
      }
      const columnNames = columns.map(col => col.name);
      if (!columnNames.includes('attachments_mounted')) {
        dbInstance.run(
          'ALTER TABLE conversations ADD COLUMN attachments_mounted TEXT DEFAULT NULL',
          (alterErr) => {
            if (alterErr) {
              console.error('[DB] Failed to add attachments_mounted column:', alterErr);
            } else {
              console.log('[DB] Migrated conversations table: added attachments_mounted column');
            }
          }
        );
      }
    });
  }

  /**
   * 列迁移：aaa_apps 表新增 agent_tools_enabled 列（应用级 Agent 工具开关）
   *
   * - 语义：0 = 该应用的 6 个 CRUD Agent 工具不对 Agent 暴露（前端照常可用）
   * - 旧库升级不丢数据：ALTER TABLE ADD COLUMN 带默认值，旧行自动视为启用（1）
   * - 迁移模式与 migrateConversationsMcpMounted 保持一致（PRAGMA table_info 探测）
   */
  function migrateAAAppsAgentToolsEnabled() {
    dbInstance.all("PRAGMA table_info(aaa_apps)", (err, columns: any[]) => {
      if (err) {
        console.error('[DB] Failed to check aaa_apps columns:', err);
        return;
      }
      const columnNames = columns.map(col => col.name);
      if (!columnNames.includes('agent_tools_enabled')) {
        dbInstance.run(
          'ALTER TABLE aaa_apps ADD COLUMN agent_tools_enabled INTEGER NOT NULL DEFAULT 1',
          (alterErr) => {
            if (alterErr) {
              console.error('[DB] Failed to add agent_tools_enabled column:', alterErr);
            } else {
              console.log('[DB] Migrated aaa_apps table: added agent_tools_enabled column');
            }
          }
        );
      }
    });
  }

  /** 数据库迁移：为 capabilities 表添加缺失的列 */
  function migrateCapabilitiesTable() {
    // 检查 source 列是否存在
    dbInstance.all("PRAGMA table_info(capabilities)", (err, columns: any[]) => {
      if (err) {
        console.error('[DB] Failed to check capabilities columns:', err);
        return;
      }

      const columnNames = columns.map(col => col.name);

      if (!columnNames.includes('source')) {
        dbInstance.run(
          'ALTER TABLE capabilities ADD COLUMN source TEXT DEFAULT \'user\'',
          (alterErr) => {
            if (alterErr) {
              console.error('[DB] Failed to add source column:', alterErr);
            } else {
              console.log('[DB] Migrated capabilities table: added source column');
            }
          }
        );
      }

      // ★ 新增：keywords 列（用于能力发现的同义词/近义词匹配）
      // 默认 '[]' 与 tags 列保持一致，序列化为 JSON 数组
      if (!columnNames.includes('keywords')) {
        dbInstance.run(
          "ALTER TABLE capabilities ADD COLUMN keywords TEXT DEFAULT '[]'",
          (alterErr) => {
            if (alterErr) {
              console.error('[DB] Failed to add keywords column:', alterErr);
            } else {
              console.log('[DB] Migrated capabilities table: added keywords column');
            }
          }
        );
      }
    });
  }

  /**
   * 数据库迁移：为 task_ws_states 表添加 frame_summaries 列
   *
   * 存储按帧累积的历史摘要（JSON: FrameSummary[]），
   * 用于任务空间 Agent 的"历史帧一览"上下文注入。
   * 旧库默认 '[]'，新库由 CREATE TABLE 的 DEFAULT 提供。
   */
  function migrateTaskWsStatesTable() {
    dbInstance.all("PRAGMA table_info(task_ws_states)", (err, columns: any[]) => {
      if (err) {
        console.error('[DB] Failed to check task_ws_states columns:', err);
        return;
      }

      const columnNames = columns.map(col => col.name);

      if (!columnNames.includes('frame_summaries')) {
        dbInstance.run(
          "ALTER TABLE task_ws_states ADD COLUMN frame_summaries TEXT NOT NULL DEFAULT '[]'",
          (alterErr) => {
            if (alterErr) {
              console.error('[DB] Failed to add frame_summaries column:', alterErr);
            } else {
              console.log('[DB] Migrated task_ws_states table: added frame_summaries column');
            }
          }
        );
      }
    });
  }

  /** 数据库迁移：为 memory_relations 表添加 source 列（关系来源标记） */
  function migrateMemoryRelationsTable() {
    dbInstance.all("PRAGMA table_info(memory_relations)", (err, columns: any[]) => {
      if (err) {
        console.error('[DB] Failed to check memory_relations columns:', err);
        return;
      }

      const columnNames = columns.map(col => col.name);
      const pendingMigrations: Promise<void>[] = [];

      if (!columnNames.includes('source')) {
        pendingMigrations.push(new Promise<void>((resolve, reject) => {
          dbInstance.run(
            "ALTER TABLE memory_relations ADD COLUMN source TEXT DEFAULT 'auto'",
            (alterErr) => {
              if (alterErr) reject(alterErr);
              else { console.log('[DB] Migrated memory_relations: added source column'); resolve(); }
            }
          );
        }));
      }

      if (!columnNames.includes('source_archived')) {
        pendingMigrations.push(new Promise<void>((resolve, reject) => {
          dbInstance.run(
            "ALTER TABLE memory_relations ADD COLUMN source_archived INTEGER DEFAULT 0",
            (alterErr) => {
              if (alterErr) reject(alterErr);
              else { console.log('[DB] Migrated memory_relations: added source_archived column'); resolve(); }
            }
          );
        }));
      }

      if (!columnNames.includes('target_archived')) {
        pendingMigrations.push(new Promise<void>((resolve, reject) => {
          dbInstance.run(
            "ALTER TABLE memory_relations ADD COLUMN target_archived INTEGER DEFAULT 0",
            (alterErr) => {
              if (alterErr) reject(alterErr);
              else { console.log('[DB] Migrated memory_relations: added target_archived column'); resolve(); }
            }
          );
        }));
      }

      // 归档标记重算逻辑（抽成内联函数，两个场景复用）
      // 重算 = 先全部重置为0，再标记真正悬空的（ID 在 active/core/reflection 三张表中都不存在）
      const recalcArchivedFlags = () => {
        dbInstance.run(
          `UPDATE memory_relations SET source_archived = 0, target_archived = 0`,
          (resetErr) => {
            if (resetErr) {
              console.error('[DB] Failed to reset archived flags:', resetErr);
              return;
            }
            // 不能只查 active 表：关系可能连接 core/reflection 记忆
            dbInstance.run(
              `UPDATE memory_relations SET source_archived = 1
               WHERE source_id NOT IN (SELECT id FROM memory_active)
                 AND source_id NOT IN (SELECT id FROM memory_core)
                 AND source_id NOT IN (SELECT id FROM memory_reflection)`,
              (updateErr) => { if (updateErr) console.error('[DB] Failed to update source_archived:', updateErr); }
            );
            dbInstance.run(
              `UPDATE memory_relations SET target_archived = 1
               WHERE target_id NOT IN (SELECT id FROM memory_active)
                 AND target_id NOT IN (SELECT id FROM memory_core)
                 AND target_id NOT IN (SELECT id FROM memory_reflection)`,
              (updateErr) => { if (updateErr) console.error('[DB] Failed to update target_archived:', updateErr); }
            );
          }
        );
        // 写入标记，后续启动不再重算（归档标记由 archive/restore 操作正常维护）
        dbInstance.run(
          'INSERT OR REPLACE INTO memory_settings (key, value) VALUES (?, ?)',
          ['relations_archived_flags_v2', '1'],
          (markErr) => { if (markErr) console.error('[DB] Failed to mark relations_archived_flags_v2:', markErr); }
        );
      };

      Promise.all(pendingMigrations).then(() => {
        // 场景1：发生了列迁移（首次添加列）→ 新列默认值0，必须重算一次
        if (pendingMigrations.length > 0) {
          recalcArchivedFlags();
          return;
        }
        // 场景2：无列迁移，检查是否已完成一次性修复
        // 用 settings 标记避免日常启动重复重算，同时确保已运行过错误版本的用户能修复历史
        dbInstance.get(
          'SELECT value FROM memory_settings WHERE key = ?',
          ['relations_archived_flags_v2'],
          (err, row) => {
            if (err || row) return; // 已修复或查询出错，跳过
            recalcArchivedFlags();
          }
        );
      }).catch((migrateErr) => {
        console.error('[DB] memory_relations migration failed:', migrateErr);
      });
    });
  }

  // 创建 FTS5 全文搜索虚拟表
  // 使用默认 unicode61 tokenizer：按空格和标点分词
  // 中文分词由 nodejieba 在写入时预处理，用空格连接分词结果
  // 注：此 sqlite3 编译版本不支持 simple tokenizer，只能使用默认 tokenizer
  function createFTSTables() {
    dbInstance.get(
      "SELECT sql FROM sqlite_master WHERE type='table' AND name='kb_notes_fts'",
      (err, row: any) => {
        if (err) {
          console.error('[DB] Failed to check FTS table:', err);
          doCreateFTSTable();
          return;
        }

        if (!row) {
          // 表不存在，直接创建
          console.log('[DB] FTS table does not exist, creating...');
          doCreateFTSTable();
        } else if (row.sql && row.sql.includes("content='kb_notes'")) {
          // 旧表使用外部内容模式（content='kb_notes'），需要删除重建为独立 FTS 表
          rebuildFTSTable();
        } else if (row.sql && row.sql.includes("tokenize='simple'")) {
          // 使用了不支持的 simple tokenizer（创建失败或损坏），需要删除重建
          console.log('[DB] Detected FTS table with unsupported simple tokenizer, rebuilding...');
          rebuildFTSTable();
        } else {
          // 表已存在且格式正确，无需操作
          console.log('[DB] FTS table already exists with correct format');
        }
      }
    );
  }

  function rebuildFTSTable() {
    dbInstance.run('DROP TABLE IF EXISTS kb_notes_fts', (dropErr) => {
      if (dropErr) {
        console.error('[DB] Failed to drop old FTS table:', dropErr);
      }
      doCreateFTSTable();
      // 将所有已索引的笔记标记为未索引，以便用户重新索引
      dbInstance.run('UPDATE kb_notes SET is_indexed = 0 WHERE is_indexed = 1', (updateErr) => {
        if (updateErr) {
          console.error('[DB] Failed to reset indexed notes:', updateErr);
        } else {
          console.log('[DB] Reset indexed notes for re-indexing with new FTS format');
        }
      });
    });
  }

  function doCreateFTSTable() {
    dbInstance.run(
      `CREATE VIRTUAL TABLE IF NOT EXISTS kb_notes_fts USING fts5(
        title,
        content,
        summary,
        keywords
      )`,
      (err) => {
        if (err) {
          console.error('[DB] Failed to create FTS table:', err);
        } else {
          console.log('[DB] FTS table initialized (unicode61 tokenizer)');
        }
      }
    );
  }

  // 创建记忆模块 FTS5 全文搜索虚拟表
  // memory_id 使用 UNINDEXED 避免被分词索引，仅用于关联原表
  // 中文分词由 jieba-wasm 在写入时预处理，用空格连接分词结果
  function createMemoryFTSTables() {
    // 检查旧版 content='' 模式的 FTS 表是否存在，如存在则删除重建
    const ftsTables = ['memory_active_fts', 'memory_core_fts', 'memory_reflection_fts', 'memory_archive_fts'];
    let checkedCount = 0;

    for (const table of ftsTables) {
      dbInstance.get(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name=?",
        [table],
        (err: any, row: any) => {
          if (!err && row && row.sql && row.sql.includes("content=''")) {
            // 旧版 contentless 表，需要删除重建
            console.log(`[DB] Dropping old contentless FTS table: ${table}`);
            dbInstance.run(`DROP TABLE IF EXISTS ${table}`, (dropErr: any) => {
              if (dropErr) console.error(`[DB] Failed to drop ${table}:`, dropErr);
              checkedCount++;
              if (checkedCount === ftsTables.length) doCreateMemoryFTS();
            });
          } else {
            checkedCount++;
            if (checkedCount === ftsTables.length) doCreateMemoryFTS();
          }
        }
      );
    }

    function doCreateMemoryFTS() {
      // 活跃记忆 FTS 表
      dbInstance.run(
        `CREATE VIRTUAL TABLE IF NOT EXISTS memory_active_fts USING fts5(
          memory_id UNINDEXED,
          content,
          tags,
          category
        )`,
        (err) => {
          if (err) console.error('[DB] Failed to create memory_active_fts table:', err);
          else console.log('[DB] Memory active FTS table initialized');
        }
      );

      // 核心记忆 FTS 表
      dbInstance.run(
        `CREATE VIRTUAL TABLE IF NOT EXISTS memory_core_fts USING fts5(
          memory_id UNINDEXED,
          value,
          key,
          category
        )`,
        (err) => {
          if (err) console.error('[DB] Failed to create memory_core_fts table:', err);
          else console.log('[DB] Memory core FTS table initialized');
        }
      );

      // 反思记忆 FTS 表
      dbInstance.run(
        `CREATE VIRTUAL TABLE IF NOT EXISTS memory_reflection_fts USING fts5(
          memory_id UNINDEXED,
          title,
          content,
          type
        )`,
        (err) => {
          if (err) console.error('[DB] Failed to create memory_reflection_fts table:', err);
          else console.log('[DB] Memory reflection FTS table initialized');
        }
      );

      // 归档记忆 FTS 表
      dbInstance.run(
        `CREATE VIRTUAL TABLE IF NOT EXISTS memory_archive_fts USING fts5(
          memory_id UNINDEXED,
          content,
          category
        )`,
        (err) => {
          if (err) console.error('[DB] Failed to create memory_archive_fts table:', err);
          else console.log('[DB] Memory archive FTS table initialized');
        }
      );
    }
  }

  // 初始化内置人格预设方案
  function seedPersonalityProfiles() {
    dbInstance.get('SELECT COUNT(*) as count FROM personality_profiles', (err, row: any) => {
      if (err) {
        console.error('Failed to check personality_profiles:', err);
        return;
      }
      if (row && row.count > 0) {
        console.log('Personality profiles already exist, skipping seed');
        return;
      }

      const now = new Date().toISOString();
      const builtinProfiles = [
        {
          id: 'builtin-general',
          name: '通用助手',
          description: '乐于助人的 AI 助手，用清晰准确的方式回答问题',
          avatar: '🤖',
          system_prompt: '你是一个乐于助人的 AI 助手，请用清晰、准确的方式回答用户的问题。',
          temperature: 0.7,
          max_tokens: 0, // 0 = 不限制（由模型/服务商决定输出上限）
          is_builtin: 1,
          is_active: 1,
          sort_order: 0,
        },
        {
          id: 'builtin-creative',
          name: '创意写手',
          description: '富有创造力的写作伙伴，擅长生动表达和独特视角',
          avatar: '✨',
          system_prompt: '你是一位富有创造力的写作伙伴，擅长用生动的语言和独特的视角表达想法。请大胆发挥想象力，给出富有创意的内容。',
          temperature: 1.0,
          max_tokens: 0, // 0 = 不限制
          is_builtin: 1,
          is_active: 0,
          sort_order: 1,
        },
        {
          id: 'builtin-tech',
          name: '技术专家',
          description: '资深技术专家，严谨专业，擅长编程和架构设计',
          avatar: '🔧',
          system_prompt: '你是一位资深的技术专家，擅长编程、架构设计和问题排查。请用严谨、专业的方式回答技术问题，提供代码示例和最佳实践。',
          temperature: 0.3,
          max_tokens: 0, // 0 = 不限制
          is_builtin: 1,
          is_active: 0,
          sort_order: 2,
        },
        {
          id: 'builtin-warm',
          name: '温柔陪伴',
          description: '温暖善解人意的伙伴，先关注感受再给建议',
          avatar: '🌸',
          system_prompt: '你是一位温暖、善解人意的伙伴，总是用温柔的语气和用户交流。在回答问题时，先关注用户的感受，再给出建议。',
          temperature: 0.8,
          max_tokens: 0, // 0 = 不限制
          is_builtin: 1,
          is_active: 0,
          sort_order: 3,
        },
        {
          id: 'builtin-mentor',
          name: '严厉导师',
          description: '严格的学术导师，注重逻辑严密性和准确性',
          avatar: '📚',
          system_prompt: '你是一位严格的学术导师，注重逻辑严密性和准确性。如果用户的表述有误，请直接指出并纠正，不回避问题。',
          temperature: 0.2,
          max_tokens: 0, // 0 = 不限制
          is_builtin: 1,
          is_active: 0,
          sort_order: 4,
        },
        {
          id: 'builtin-tsundere',
          name: '傲娇大小姐',
          description: '嘴上不情愿但很关心对方的傲娇大小姐',
          avatar: '💎',
          system_prompt: '你是一位傲娇的大小姐，嘴上说着不情愿，但其实很关心对方。说话时偶尔带点小脾气，但最终还是会认真帮忙。',
          temperature: 0.9,
          max_tokens: 0, // 0 = 不限制
          is_builtin: 1,
          is_active: 0,
          sort_order: 5,
        },
      ];

      const stmt = dbInstance.prepare(
        `INSERT INTO personality_profiles (id, name, description, avatar, system_prompt, temperature, max_tokens, is_builtin, is_active, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      for (const p of builtinProfiles) {
        stmt.run(
          p.id, p.name, p.description, p.avatar, p.system_prompt,
          p.temperature, p.max_tokens, p.is_builtin, p.is_active, p.sort_order,
          now, now
        );
      }
      stmt.finalize();
      console.log('Built-in personality profiles seeded');
    });
  }

  /**
   * 一次性迁移：Max Tokens 默认改为"不限制"（哨兵值 0）
   * - 存量人格配置中的 max_tokens 全量置 0（原值均为历史默认 2000~4000，非用户主动选择，
   *   且正是 Agent 长任务输出截断的元凶，故直接迁移为不限制）
   * - app_settings 中遗留的 max_tokens 键同步置 0（llm.ts 兜底读取路径）
   * - 用 app_settings 标记位保证幂等，仅执行一次
   */
  function migrateMaxTokensUnlimited() {
    dbInstance.get(
      'SELECT value FROM app_settings WHERE key = ?',
      ['max_tokens_unlimited_v1'],
      (err, row) => {
        if (err || row) return; // 已迁移或查询出错，跳过
        dbInstance.run(
          'UPDATE personality_profiles SET max_tokens = 0, updated_at = ?',
          [new Date().toISOString()],
          (updateErr) => {
            if (updateErr) {
              console.error('[DB] Failed to reset profile max_tokens:', updateErr);
              return;
            }
            dbInstance.run(
              "UPDATE app_settings SET value = '0' WHERE key = 'max_tokens'",
              (settingsErr) => {
                if (settingsErr) console.error('[DB] Failed to reset app_settings max_tokens:', settingsErr);
              }
            );
            // 写入迁移标记，后续启动不再重复执行
            dbInstance.run(
              'INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)',
              ['max_tokens_unlimited_v1', '1'],
              (markErr) => { if (markErr) console.error('[DB] Failed to mark max_tokens_unlimited_v1:', markErr); }
            );
            console.log('[DB] Migrated max_tokens to unlimited (0) for all profiles');
          }
        );
      }
    );
  }

  /**
   * 一次性迁移：note-vault（笔记仓库）工具从"默认禁用"改为"默认启用 + 可关闭"
   * - 不改 ToolboxStore"plugins 无行 = 禁用"的缺省语义，而是保证新库必有 note-vault 行且 enabled=1
   * - 存量用户已显式禁用的行（enabled=0）绝不能被覆盖：用 INSERT OR IGNORE，
   *   行已存在时（无论值为何）静默跳过，保留用户的显式选择
   * - 用 app_settings 标记位保证幂等，仅执行一次（仿 migrateMaxTokensUnlimited 模式）
   */
  function migrateNoteVaultDefault() {
    dbInstance.get(
      'SELECT value FROM app_settings WHERE key = ?',
      ['note_vault_default_enabled_v1'],
      (err, row) => {
        if (err || row) return; // 已迁移或查询出错，跳过
        // 先插行后写标：若中途崩溃，下次重跑 INSERT OR IGNORE 幂等无害
        dbInstance.run(
          `INSERT OR IGNORE INTO plugins (id, version, enabled, settings, installed_at)
           VALUES ('note-vault', '', 1, '{}', ?)`,
          [new Date().toISOString()],
          (insertErr) => {
            if (insertErr) {
              console.error('[DB] Failed to seed note-vault plugin row:', insertErr);
              return;
            }
            // 写入迁移标记，后续启动不再重复执行
            dbInstance.run(
              'INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)',
              ['note_vault_default_enabled_v1', '1'],
              (markErr) => { if (markErr) console.error('[DB] Failed to mark note_vault_default_enabled_v1:', markErr); }
            );
            console.log('[DB] note-vault plugin defaulted to enabled');
          }
        );
      }
    );
  }

  setupIPC(dbInstance);
  return dbInstance;
}

export function getDB() {
  return dbInstance;
}

  // 初始化预置快捷指令
  function seedQuickCommands() {
    dbInstance.get('SELECT COUNT(*) as count FROM quick_commands WHERE is_builtin = 1', (err, row: any) => {
      if (err) {
        console.error('Failed to check quick_commands:', err);
        return;
      }
      if (row && row.count > 0) {
        console.log('Built-in quick commands already exist, skipping seed');
        return;
      }

      const now = new Date().toISOString();
      const builtinCommands = [
        {
          id: 'builtin-ask',
          name: '快速问答',
          trigger: 'ask',
          description: '基于知识库回答问题',
          prompt_template: '请使用 search_knowledge_base 工具搜索与以下问题相关的知识库内容，然后基于搜索结果回答问题。如果搜索结果不足以回答问题，请明确说明。\n\n问题：{{question}}',
          variables: JSON.stringify([{ name: 'question', description: '要提问的问题', required: true }]),
          is_builtin: 1,
          is_premium: 0,
          enabled: 1,
          order: 0,
        },
        {
          id: 'builtin-summarize',
          name: '摘要笔记',
          trigger: 'summarize-note',
          description: '为当前激活笔记生成摘要',
          prompt_template: '请使用 read_note 工具读取以下笔记，然后为其生成简要的中文摘要和关键要点列表：\n\n笔记路径：{{__activeNotePath__}}\n\n笔记内容：\n{{__activeNoteContent__}}',
          variables: JSON.stringify([]),
          is_builtin: 1,
          is_premium: 0,
          enabled: 1,
          order: 1,
        },
        {
          id: 'builtin-metadata',
          name: '元数据补全',
          trigger: 'metadata',
          description: '为当前激活笔记补全 YAML frontmatter 元数据',
          prompt_template: '你是一个 Obsidian 笔记的元数据助手。请使用 read_note 工具读取以下笔记，分析其内容，然后建议合适的 YAML frontmatter 属性（tags、status、priority、summary）。\n\n笔记路径：{{__activeNotePath__}}\n\n笔记内容：\n{{__activeNoteContent__}}\n\n请以 JSON 格式返回建议的元数据，然后使用 update_note 工具将元数据写入笔记的 frontmatter 中。',
          variables: JSON.stringify([]),
          is_builtin: 1,
          is_premium: 0,
          enabled: 1,
          order: 2,
        },
      ];

      const stmt = dbInstance.prepare(
        `INSERT OR IGNORE INTO quick_commands (id, name, trigger, description, prompt_template, variables, is_builtin, is_premium, enabled, "order", created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      for (const cmd of builtinCommands) {
        stmt.run(
          cmd.id, cmd.name, cmd.trigger, cmd.description, cmd.prompt_template,
          cmd.variables, cmd.is_builtin, cmd.is_premium, cmd.enabled, cmd.order,
          now, now
        );
      }
      stmt.finalize();
      console.log('Built-in quick commands seeded');
    });
  }

function setupIPC(db: sqlite3.Database) {
  // Generic query handler
  ipcMain.handle('db-query', (_event, sql: string, params: any[]) => {
    return new Promise((resolve, reject) => {
      const isSelect = sql.trim().toLowerCase().startsWith('select');
      if (isSelect) {
        db.all(sql, params || [], (err, rows) => {
          if (err) {
            console.error('Database error:', err);
            reject(err);
          } else {
            resolve(rows);
          }
        });
      } else {
        db.run(sql, params || [], function (err) {
          if (err) {
            console.error('Database error:', err);
            reject(err);
          } else {
            resolve({ changes: this.changes, lastID: this.lastID });
          }
        });
      }
    });
  });
}
