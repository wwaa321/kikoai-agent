# Agent 长期记忆模块设计方案

> 版本: v1.0  
> 日期: 2026-06-09  
> 架构遵循: 低侵入 · 松耦合 · 渐进增强  
> 定位: 非高级用户功能（isPremium = false）

---

## 一、设计背景与目标

### 1.1 现状分析

当前 KikoAI Plus 的 Agent 记忆能力仅依赖：

| 机制 | 存储位置 | 能力 | 局限 |
|------|---------|------|------|
| 人格配置 | `personality_profiles` 表 | 定义 Agent 身份与行为风格 | 静态、无演化能力 |
| 上下文窗口 | 对话 `messages` | 短期上下文 | 窗口有限、对话结束即丢失 |
| 知识库 | `kb_notes` + FTS5 | 文档检索 | 仅限 Obsidian 笔记，无用户画像 |

**痛点**：

1. Agent 无法跨对话积累经验
2. 用户偏好需要每次重复告知
3. 项目上下文无法自动沉淀
4. 缺乏遗忘与衰减机制，记忆无限增长
5. 重要信息可能被淹没在噪声中

### 1.2 目标

基于《记忆模块设计需求.md》的五层架构，构建一套具备长期稳定运行能力、可控成长、可解释、可维护的 Agent 长期记忆系统，并：

- 遵循现有工具箱架构（ToolDefinition / ToolboxStore / DynamicAgentToolRegistry）
- 提供可视化管理的 UI 界面
- 与现有人格配置系统合理集成
- 作为非高级用户功能提供

---

## 二、核心决策：人格配置与记忆模块的关系

### 2.1 两种方案对比

| 维度 | 方案A：互斥模式 | 方案B：融合模式 |
|------|----------------|----------------|
| 核心思路 | 启用记忆模块后禁用人格配置 | 人格配置作为核心记忆层的数据源 |
| 用户体验 | 二选一，切换成本高 | 无感过渡，记忆模块增强人格配置 |
| 数据关系 | 人格配置与核心记忆完全独立 | 人格配置动态注入核心记忆层 |
| 改造成本 | 低（仅互斥逻辑） | 中（需改造人格配置数据结构） |
| 长期价值 | 低（两套独立体系） | 高（统一认知框架） |
| 人格漂移风险 | 低（互斥隔离） | 中（需防护机制） |

### 2.2 决策：采用方案B — 融合模式

**理由**：

1. **人格配置本身就是核心记忆** — `personality_profiles` 中的 `system_prompt`、`name`、`avatar` 本质上就是 Agent 身份定义，与 Layer0 核心记忆层的"Agent身份"和"工作原则"高度重叠
2. **避免数据割裂** — 互斥模式会导致用户在人格配置中维护的身份信息与记忆模块中的身份信息不一致
3. **渐进增强** — 用户无需做"二选一"决策，启用记忆模块后自动获得增强能力
4. **向后兼容** — 未启用记忆模块时，人格配置照常工作，零影响

### 2.3 融合策略

```
┌─────────────────────────────────────────────────────────┐
│                  记忆模块启用前                            │
│                                                         │
│  personality_profiles ──→ getGlobalSettings() ──→ LLM  │
│  (人格配置直接作为 system prompt)                         │
└─────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────┐
│                  记忆模块启用后                            │
│                                                         │
│  personality_profiles ──→ 核心记忆层(Layer0) ──┐        │
│  (人格配置注入为身份+原则)                       │        │
│                                                ↓        │
│  核心记忆层 + 活跃记忆层 + 反思记忆层 ──→ Prompt构建 ──→ LLM │
└─────────────────────────────────────────────────────────┘
```

**关键规则**：

1. 人格配置的 `system_prompt` 被拆解注入核心记忆层的"Agent身份"和"工作原则"
2. 人格配置的 `temperature` / `max_tokens` 继续由 `getGlobalSettings()` 管理，不受记忆模块影响
3. 记忆模块启用后，`getGlobalSettings()` 返回的 `system_prompt` 不再直接使用，改为从记忆系统构建
4. 核心记忆层不允许自动写入，人格配置的修改需经用户确认后同步到核心记忆

---

## 三、整体架构

### 3.1 架构定位

记忆模块作为**扩展工具箱**的一个工具注册，遵循 `ToolDefinition` 接口规范：

```typescript
// src/tools/memory/index.ts

const memoryTool: ToolDefinition = {
  id: 'memory',
  name: '长期记忆',
  description: 'Agent 长期记忆系统，支持跨对话积累经验与用户画像',
  category: 'productivity',
  version: '1.0.0',
  isPremium: false,        // 非高级用户功能
  sidebar: {
    id: 'memory',
    icon: 'Brain',
    label: '记忆',
    order: 30,             // 在"知识"之后
    component: 'MemoryView',
  },
  agentFunctions: [
    memorySearchDef,
    memoryWriteDef,
    memoryReflectDef,
  ],
  agentHandlers: {
    memory_search: handleMemorySearch,
    memory_write: handleMemoryWrite,
    memory_reflect: handleMemoryReflect,
  },
  onEnable: async () => { /* 初始化记忆系统 */ },
  onDisable: async () => { /* 关闭记忆系统，回退到人格配置模式 */ },
};
```

### 3.2 五层架构映射

```
┌──────────────────────────────────────────────────────────────────┐
│                        记忆系统五层架构                           │
│                                                                  │
│  Layer0 核心记忆层                                                │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │ 来源: personality_profiles (动态注入)                      │   │
│  │ 内容: Agent身份 + 工作原则 + 用户画像 + 长期事实           │   │
│  │ 存储: memory_core 表                                       │   │
│  │ 更新: 仅用户确认后写入                                      │   │
│  └──────────────────────────────────────────────────────────┘   │
│                          ↓                                       │
│  Layer1 活跃记忆层                                                │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │ 内容: 事实/偏好/项目/任务/经验记忆                          │   │
│  │ 存储: memory_active 表                                     │   │
│  │ 评分: Priority(P1-P5) + Heat + 生命周期状态               │   │
│  └──────────────────────────────────────────────────────────┘   │
│                          ↓ 衰减                                  │
│  Layer2 归档记忆层                                                │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │ 内容: 低活跃度历史记忆                                      │   │
│  │ 存储: memory_archive 表                                    │   │
│  │ 保留: 30天/90天/180天/永久                                  │   │
│  └──────────────────────────────────────────────────────────┘   │
│                          ↓ 提炼                                  │
│  Layer3 反思记忆层                                                │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │ 内容: 用户画像/项目总结/行为规律/经验规则                   │   │
│  │ 存储: memory_reflection 表                                 │   │
│  │ 触发: 定时/数量/事件                                        │   │
│  └──────────────────────────────────────────────────────────┘   │
│                          ↓ 关联                                  │
│  Layer4 关系图谱层                                                │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │ 内容: 记忆间的关联关系                                      │   │
│  │ 存储: memory_relations 表                                  │   │
│  │ 关系: BELONGS_TO/DEPENDS_ON/RELATED_TO/BEFORE/OWNER_OF   │   │
│  └──────────────────────────────────────────────────────────┘   │
└──────────────────────────────────────────────────────────────────┘
```

### 3.3 系统运行流程

```
用户输入
    ↓
任务分析
    ↓
检索 Layer0 核心记忆
    ↓
检索 Layer1 活跃记忆（按 Priority 降序）
    ↓
关系扩展（Layer4）
    ↓
结果不足时检索 Layer2 归档记忆
    ↓
构建 Prompt（Core > Reflection > Active > Archive）
    ↓
Agent 执行任务
    ↓
生成结果
    ↓
评估是否产生新记忆（长期价值/用户价值/项目价值/经验价值）
    ↓
写入 Layer1 活跃记忆 + 更新 Layer4 关系
    ↓
定期触发 Layer3 反思
```

---

## 四、数据模型设计

### 4.1 核心记忆表 `memory_core`

```sql
CREATE TABLE IF NOT EXISTS memory_core (
  id TEXT PRIMARY KEY,                    -- UUID
  category TEXT NOT NULL,                 -- 'identity' | 'principle' | 'user_profile' | 'long_term_fact'
  key TEXT NOT NULL,                      -- 分类下的键名，如 'name', 'role', 'work_method'
  value TEXT NOT NULL,                    -- 值内容
  source TEXT DEFAULT 'user',             -- 'user' | 'profile_sync' | 'agent_suggest'
  is_confirmed INTEGER DEFAULT 1,        -- 是否经用户确认（agent_suggest 需确认后变为1）
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(category, key)                   -- 同一分类下键名唯一
);
```

**与人格配置的映射关系**：

| personality_profiles 字段 | memory_core 映射 |
|--------------------------|-----------------|
| name | category='identity', key='name' |
| avatar | category='identity', key='avatar' |
| system_prompt | category='principle', key='system_prompt'（拆解后可生成多条） |
| description | category='identity', key='description' |

### 4.2 活跃记忆表 `memory_active`

```sql
CREATE TABLE IF NOT EXISTS memory_active (
  id TEXT PRIMARY KEY,                    -- UUID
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

-- 按分类和优先级检索的索引
CREATE INDEX IF NOT EXISTS idx_memory_active_cat_pri ON memory_active(category, priority DESC);
-- 按热度衰减检索的索引
CREATE INDEX IF NOT EXISTS idx_memory_active_heat ON memory_active(heat ASC, status);
```

### 4.3 归档记忆表 `memory_archive`

```sql
CREATE TABLE IF NOT EXISTS memory_archive (
  id TEXT PRIMARY KEY,                    -- 原活跃记忆ID
  original_id TEXT NOT NULL,             -- 原活跃记忆ID（归档后新ID）
  category TEXT NOT NULL,
  content TEXT NOT NULL,
  original_priority INTEGER,            -- 归档前的优先级
  retention TEXT NOT NULL DEFAULT 'medium', -- 'short'(30d) | 'medium'(90d) | 'long'(180d) | 'permanent'
  archived_at TEXT NOT NULL,
  expires_at TEXT,                       -- 过期时间（permanent为NULL）
  reactivated_count INTEGER DEFAULT 0,   -- 被重新激活的次数
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_memory_archive_expires ON memory_archive(expires_at);
```

### 4.4 反思记忆表 `memory_reflection`

```sql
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
```

### 4.5 关系图谱表 `memory_relations`

```sql
CREATE TABLE IF NOT EXISTS memory_relations (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL,               -- 源记忆ID
  target_id TEXT NOT NULL,               -- 目标记忆ID
  relation_type TEXT NOT NULL,           -- 'BELONGS_TO' | 'DEPENDS_ON' | 'RELATED_TO' | 'BEFORE' | 'OWNER_OF' | 'PART_OF'
  strength REAL DEFAULT 1.0,             -- 关系强度 (0.0-1.0)
  created_at TEXT NOT NULL,
  UNIQUE(source_id, target_id, relation_type)
);

CREATE INDEX IF NOT EXISTS idx_memory_relations_source ON memory_relations(source_id);
CREATE INDEX IF NOT EXISTS idx_memory_relations_target ON memory_relations(target_id);
```

### 4.6 记忆操作日志表 `memory_logs`

```sql
CREATE TABLE IF NOT EXISTS memory_logs (
  id TEXT PRIMARY KEY,
  operation TEXT NOT NULL,               -- 'create' | 'read' | 'update' | 'archive' | 'restore' | 'delete' | 'reflect'
  memory_id TEXT,                        -- 操作的记忆ID
  memory_type TEXT,                      -- 'core' | 'active' | 'archive' | 'reflection'
  detail TEXT,                           -- 操作详情
  created_at TEXT NOT NULL
);
```

---

## 五、Agent 函数工具设计

记忆模块向 Agent 注册以下三个函数工具，遵循现有 `AgentTool` 接口：

### 5.1 `memory_search` — 记忆检索

```typescript
{
  type: 'function',
  function: {
    name: 'memory_search',
    description: '检索 Agent 的长期记忆。可按关键词、分类或关联关系搜索，返回与查询最相关的记忆内容。在回答关于用户偏好、历史决策、项目背景等问题时优先使用。',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: '搜索关键词或描述要查找的内容'
        },
        category: {
          type: 'string',
          description: '限定记忆分类：fact(事实) | preference(偏好) | project(项目) | task(任务) | experience(经验)',
          enum: ['fact', 'preference', 'project', 'task', 'experience']
        },
        include_archive: {
          type: 'boolean',
          description: '是否包含归档记忆（默认false）',
          default: false
        },
        limit: {
          type: 'number',
          description: '返回结果数量上限（默认5）',
          default: 5
        }
      },
      required: ['query']
    }
  }
}
```

### 5.2 `memory_write` — 记忆写入

```typescript
{
  type: 'function',
  function: {
    name: 'memory_write',
    description: '将重要信息写入长期记忆。仅写入具有长期价值的信息（30天后仍有价值、能描述用户特征、影响未来任务、可复用经验）。不要写入临时性、重复性或低价值信息。',
    parameters: {
      type: 'object',
      properties: {
        category: {
          type: 'string',
          description: '记忆分类：fact(事实) | preference(偏好) | project(项目) | task(任务) | experience(经验)',
          enum: ['fact', 'preference', 'project', 'task', 'experience']
        },
        content: {
          type: 'string',
          description: '记忆内容（简洁、结构化的描述）'
        },
        priority: {
          type: 'number',
          description: '重要度 1-5（1临时 2低 3普通 4高 5核心），默认3',
          default: 3,
          enum: [1, 2, 3, 4, 5]
        },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: '标签列表，便于分类检索和自动关联'
        }
      },
      required: ['category', 'content']
    }
  }
}
```

### 5.3 `memory_reflect` — 记忆反思

```typescript
{
  type: 'function',
  function: {
    name: 'memory_reflect',
    description: '对指定领域的记忆进行反思总结，提炼规律和经验。适用于：用户行为模式总结、项目经验提炼、偏好规律归纳。反思结果会存入反思记忆层，长期影响Agent认知。',
    parameters: {
      type: 'object',
      properties: {
        domain: {
          type: 'string',
          description: '反思领域：user_profile(用户画像) | project_summary(项目总结) | behavior_pattern(行为规律) | experience_rule(经验规则)',
          enum: ['user_profile', 'project_summary', 'behavior_pattern', 'experience_rule']
        },
        focus: {
          type: 'string',
          description: '反思焦点描述（如"总结用户在代码风格上的偏好"）'
        }
      },
      required: ['domain', 'focus']
    }
  }
}
```

### 5.4 `memory_explore_relations` — 关系图谱探索

```typescript
{
  type: 'function',
  function: {
    name: 'memory_explore_relations',
    description: '从指定记忆出发，探索关系图谱中的关联记忆。返回关联记忆列表，含关系类型、强度和路径。适用场景：发现记忆间的依赖关系（如 A DEPENDS_ON B → 先完成 B）、回溯反思记忆的来源、探索同一对话产生的记忆。与 memory_search 的区别：search 按关键词检索，explore_relations 按关系网络探索。',
    parameters: {
      type: 'object',
      properties: {
        memory_id: {
          type: 'string',
          description: '起始记忆 ID（从 memory_search 结果中获取）'
        },
        depth: {
          type: 'number',
          description: '探索深度（1=直接关联，2=二度关联，3=三度关联）。默认 1，最大 3',
          default: 1,
          minimum: 1,
          maximum: 3
        },
        relation_type: {
          type: 'string',
          description: '只返回指定类型的关系（可选）',
          enum: ['RELATED_TO', 'BELONGS_TO', 'DEPENDS_ON', 'BEFORE', 'OWNER_OF', 'PART_OF']
        }
      },
      required: ['memory_id']
    }
  }
}
```

**与 `memory_search` 的协作:**

1. Agent 先用 `memory_search` 按关键词检索到记忆 A
2. 若需了解 A 的关联记忆（如 A 依赖什么、A 属于哪个对话），调用 `memory_explore_relations`
3. 返回结果含 `path` 字段（从 A 到关联记忆的 ID 序列），Agent 可理解多跳关联

---

## 六、主进程服务设计

### 6.1 MemoryService — 记忆核心服务

**文件**: `electron/memory-service.ts`

```typescript
// 核心职责：
// 1. 记忆 CRUD 操作
// 2. 记忆检索（多层级、按优先级）
// 3. 记忆衰减与归档
// 4. 反思触发与执行
// 5. 人格配置同步到核心记忆层
// 6. Prompt 构建

class MemoryService {
  private db: sqlite3.Database;
  private decayTimer: NodeJS.Timer | null = null;
  private reflectTimer: NodeJS.Timer | null = null;

  constructor(db: sqlite3.Database) {
    this.db = db;
    this.setupHandlers();
    this.startDecayScheduler();
    this.startReflectScheduler();
  }

  // ========== 检索 ==========

  /** 多层级记忆检索 */
  async search(query: string, options?: {
    category?: string;
    includeArchive?: boolean;
    limit?: number;
  }): Promise<MemorySearchResult[]> {
    // 第一阶段：检索核心记忆
    // 第二阶段：检索活跃记忆（P5 → P4 → P3）
    // 第三阶段：结果不足时 P2 → P1
    // 第四阶段：归档记忆
    // 第五阶段：关系图谱扩展
  }

  // ========== 写入 ==========

  /** 写入活跃记忆 */
  async writeActiveMemory(params: {
    category: string;
    content: string;
    priority: number;
    tags?: string[];
    sourceConversationId?: string;
  }): Promise<string> {
    // 默认 priority=3, status=NEW
    // 去重检测：相似度检查
    // 写入后由后台关系构建任务自动建立关联
  }

  // ========== 衰减与归档 ==========

  /** 启动衰减调度器 */
  private startDecayScheduler() {
    // 每小时执行一次衰减评估
    // P5: 极慢衰减
    // P4: 30天评估一次
    // P3: 14天评估一次
    // P2: 7天评估一次
    // P1: 快速衰减
  }

  /** 执行衰减评估 */
  private async runDecayCycle() {
    // 1. 更新所有记忆的热度值（基于 last_accessed_at）
    // 2. 更新生命周期状态
    // 3. 将 DECAYING 且热度低于阈值的记忆归档
  }

  // ========== 反思 ==========

  /** 启动反思调度器 */
  private startReflectScheduler() {
    // 每日触发一次反思
  }

  /** 执行反思 */
  async runReflection(params: {
    domain: string;
    focus: string;
  }): Promise<string> {
    // 1. 检索相关活跃记忆
    // 2. 调用 LLM 进行反思总结
    // 3. 将反思结果存入 memory_reflection
  }

  // ========== 人格配置同步 ==========

  /** 从人格配置同步到核心记忆层 */
  async syncFromProfile(): Promise<void> {
    // 1. 读取当前激活的 personality_profile
    // 2. 拆解 system_prompt 为身份+原则
    // 3. 写入/更新 memory_core（source='profile_sync'）
  }

  // ========== Prompt 构建 ==========

  /** 构建记忆上下文注入 Prompt */
  async buildMemoryPrompt(taskDescription: string): Promise<string> {
    // 1. 检索核心记忆
    // 2. 检索与当前任务相关的活跃记忆
    // 3. 检索相关反思记忆
    // 4. 关系图谱扩展
    // 5. 组装为结构化 Prompt 片段
    // 格式：
    //   [Agent身份]
    //   [工作原则]
    //   [用户画像]
    //   [相关记忆]
    //   [经验总结]
  }
}
```

### 6.2 IPC 通道设计

| 通道名 | 方向 | 说明 |
|--------|------|------|
| `memory:search` | Renderer → Main | 检索记忆 |
| `memory:write` | Renderer → Main | 写入记忆 |
| `memory:reflect` | Renderer → Main | 执行反思 |
| `memory:list-active` | Renderer → Main | 列出活跃记忆（支持分页/筛选） |
| `memory:list-archive` | Renderer → Main | 列出归档记忆 |
| `memory:list-reflection` | Renderer → Main | 列出反思记忆 |
| `memory:list-core` | Renderer → Main | 列出核心记忆 |
| `memory:get-stats` | Renderer → Main | 获取记忆统计数据 |
| `memory:update` | Renderer → Main | 更新记忆（优先级、内容等） |
| `memory:delete` | Renderer → Main | 删除记忆 |
| `memory:restore` | Renderer → Main | 从归档恢复到活跃层 |
| `memory:sync-profile` | Renderer → Main | 手动触发人格配置同步 |
| `memory:run-decay` | Renderer → Main | 手动触发衰减评估 |
| `memory:search-relations` | Renderer → Main | 查询记忆关系图谱（从指定记忆出发，BFS 遍历 depth 层关联，depth 上限 3，返回含路径和层级） |
| `memory:get-all-relations` | Renderer → Main | 获取全量关系图谱数据（含预览和统计，用于前端可视化） |
| `memory:get-by-ids` | Renderer → Main | 按 ID 批量查询记忆（跨表查找：活跃→核心→反思→归档，归档通过 original_id 匹配） |
| `memory:create-relation` | Renderer → Main | 手动创建关系（source 标记为 'manual'，UNIQUE 约束防重复） |
| `memory:update-relation` | Renderer → Main | 更新关系强度（0-1 范围校验） |
| `memory:delete-relation` | Renderer → Main | 删除指定关系 |

**关系来源标记 (`source` 字段):**

| 取值 | 含义 | 构建路径 |
|---|---|---|
| `auto_tag` | 标签聚类自动构建 | 路径一：相同标签 ≥2 个 |
| `auto_conversation` | 对话共现自动构建 | 路径二：同一对话 |
| `auto_reflection` | 反思驱动自动构建 | 路径三：LLM 分析 |
| `manual` | 用户手动创建 | 前端"手动创建"按钮 |

**归档关系清理 (`source_archived`/`target_archived` 字段):**

- 记忆归档时,相关关系标记为 `source_archived=1` 或 `target_archived=1`
- `getAllRelations` 和 `searchRelations` 默认过滤已归档关系,前端可切换显示
- 恢复记忆时,关系引用更新为新 ID 并清除归档标记,重新接入图谱

### 6.3 与 LLM 服务的集成

在 `llm.ts` 的 `getGlobalSettings()` 中增加记忆模块感知：

```typescript
// llm.ts 改动要点

private async getGlobalSettings() {
  // 1. 检查记忆模块是否启用
  const memoryEnabled = await this.isMemoryEnabled();

  if (memoryEnabled) {
    // 记忆模块启用时，system_prompt 由记忆系统构建
    const memoryPrompt = await memoryService.buildMemoryPrompt('');
    return {
      system_prompt: memoryPrompt,
      temperature: profile.temperature,
      max_tokens: profile.max_tokens,
    };
  }

  // 2. 记忆模块未启用时，走原有人格配置逻辑
  // ...（现有代码不变）
}
```

---

## 七、前端 UI 设计

### 7.1 侧边栏入口

记忆模块启用后，侧边栏自动出现"记忆"图标（已有 `Brain` 图标），点击进入记忆管理界面。

### 7.2 记忆管理界面 `MemoryView.vue`

**文件**: `src/tools/memory/MemoryView.vue`

整体布局采用左右分栏：

```
┌──────────────────────────────────────────────────────────────────┐
│  🧠 长期记忆                                        [⚙ 设置]   │
├──────────────┬───────────────────────────────────────────────────┤
│              │                                                   │
│  📊 概览     │  ┌─────────────────────────────────────────────┐ │
│  📋 核心记忆  │  │  📊 记忆概览                                  │ │
│  💡 活跃记忆  │  │                                             │ │
│  📦 归档记忆  │  │  ┌──────┐ ┌──────┐ ┌──────┐ ┌──────┐     │ │
│  🔍 反思记忆  │  │  │  127  │ │  12   │ │  34   │ │  8    │     │ │
│  🔗 关系图谱  │  │  │活跃记忆│ │核心记忆│ │归档记忆│ │反思记忆│     │ │
│              │  │  └──────┘ └──────┘ └──────┘ └──────┘     │ │
│              │  │                                             │ │
│              │  │  📈 记忆增长趋势（近30天）                    │ │
│              │  │  ═══════════════════════════════════════    │ │
│              │  │                                             │ │
│              │  │  🏷️ 分类分布                                 │ │
│              │  │  事实 ████████████ 45                        │ │
│              │  │  偏好 ██████ 22                              │ │
│              │  │  项目 ████ 18                               │ │
│              │  │  任务 ██ 8                                  │ │
│              │  │  经验 ████ 12                               │ │
│              │  └─────────────────────────────────────────────┘ │
│              │                                                   │
│              │  ┌─────────────────────────────────────────────┐ │
│              │  │  🕐 最近记忆                                  │ │
│              │  │                                             │ │
│              │  │  [P4] 用户偏好使用 TypeScript 进行开发        │ │
│              │  │       偏好 · 2小时前 · 访问3次                 │ │
│              │  │                                             │ │
│              │  │  [P3] 项目使用 Vue3 + Pinia 技术栈            │ │
│              │  │       项目 · 1天前 · 访问7次                  │ │
│              │  │                                             │ │
│              │  │  [P5] 用户是全栈开发者，擅长前后端             │ │
│              │  │       事实 · 3天前 · 访问15次                  │ │
│              │  └─────────────────────────────────────────────┘ │
└──────────────┴───────────────────────────────────────────────────┘
```

### 7.3 概览面板

展示记忆系统的整体状态：

| 指标 | 说明 |
|------|------|
| 活跃记忆数 | 当前 Layer1 记忆总数 |
| 核心记忆数 | Layer0 记忆总数 |
| 归档记忆数 | Layer2 记忆总数 |
| 反思记忆数 | Layer3 记忆总数 |
| 记忆增长趋势 | 近30天每日新增记忆数折线图 |
| 分类分布 | 按记忆类别的柱状图 |
| 优先级分布 | P1-P5 各级别的记忆数量 |
| 最近记忆 | 最近写入的记忆列表 |

### 7.4 核心记忆管理

```
┌──────────────────────────────────────────────────────────────┐
│  核心记忆                                        [+ 添加]    │
├──────────────────────────────────────────────────────────────┤
│                                                              │
│  📌 Agent身份                                                │
│  ┌────────────────────────────────────────────────────────┐ │
│  │  名称: KIKO                                [编辑] [×]   │ │
│  │  来源: 人格配置同步                                      │ │
│  └────────────────────────────────────────────────────────┘ │
│  ┌────────────────────────────────────────────────────────┐ │
│  │  角色: 优秀的软件工程师                      [编辑] [×]   │ │
│  │  来源: 人格配置同步                                      │ │
│  └────────────────────────────────────────────────────────┘ │
│                                                              │
│  📏 工作原则                                                 │
│  ┌────────────────────────────────────────────────────────┐ │
│  │  以暗猜接口为耻，以认真查阅为荣                [编辑] [×] │ │
│  │  来源: 人格配置同步                                      │ │
│  └────────────────────────────────────────────────────────┘ │
│                                                              │
│  👤 用户画像                                                 │
│  ┌────────────────────────────────────────────────────────┐ │
│  │  职业: 全栈开发者                            [编辑] [×]   │ │
│  │  来源: Agent建议 (待确认)                                │ │
│  │                                    [✓ 确认] [✗ 拒绝]     │ │
│  └────────────────────────────────────────────────────────┘ │
│                                                              │
│  📎 长期事实                                                 │
│  ┌────────────────────────────────────────────────────────┐ │
│  │  项目使用 Vue3 + Pinia 技术栈                 [编辑] [×] │ │
│  │  来源: 用户确认                                          │ │
│  └────────────────────────────────────────────────────────┘ │
└──────────────────────────────────────────────────────────────┘
```

**核心记忆管理规则**：

1. 来源为 `profile_sync` 的条目显示"人格配置同步"标签，不可直接删除，需在人格配置中修改
2. 来源为 `agent_suggest` 且 `is_confirmed=0` 的条目显示"待确认"状态，需用户确认后生效
3. 用户可直接添加核心记忆（source='user'）
4. 编辑和删除需二次确认

### 7.5 活跃记忆管理

```
┌──────────────────────────────────────────────────────────────┐
│  活跃记忆                                                    │
│  [全部] [事实] [偏好] [项目] [任务] [经验]    🔍 搜索...      │
├──────────────────────────────────────────────────────────────┤
│                                                              │
│  ┌────────────────────────────────────────────────────────┐ │
│  │  P5 ████████████████████████████  核心                   │ │
│  │  用户是全栈开发者，擅长前后端开发                          │ │
│  │  🏷️ 事实 · 🔥1.0 · 📊STABLE · 访问15次 · 3天前          │ │
│  │                                    [编辑] [归档] [删除]   │ │
│  └────────────────────────────────────────────────────────┘ │
│                                                              │
│  ┌────────────────────────────────────────────────────────┐ │
│  │  P4 ██████████████████████  高                           │ │
│  │  用户偏好使用 TypeScript 进行开发                          │ │
│  │  🏷️ 偏好 · 🔥0.8 · 📊ACTIVE · 访问3次 · 2小时前          │ │
│  │                                    [编辑] [归档] [删除]   │ │
│  └────────────────────────────────────────────────────────┘ │
│                                                              │
│  ┌────────────────────────────────────────────────────────┐ │
│  │  P3 ████████████████  普通                               │ │
│  │  项目使用 Vue3 + Pinia 技术栈                              │ │
│  │  🏷️ 项目 · 🔥0.6 · 📊NEW · 访问7次 · 1天前              │ │
│  │                                    [编辑] [归档] [删除]   │ │
│  └────────────────────────────────────────────────────────┘ │
│                                                              │
│  ... 更多记忆 ...                                            │
│                                                              │
│  ─────────────────────────────────────────────────────────  │
│  显示 1-20 / 共 127 条                    [上一页] [下一页]  │
└──────────────────────────────────────────────────────────────┘
```

**活跃记忆卡片信息**：

| 字段 | 显示 |
|------|------|
| 优先级 | P1-P5 进度条 + 标签 |
| 内容 | 记忆文本 |
| 分类 | 标签图标 |
| 热度 | 🔥 + 数值 |
| 状态 | 📊 + 状态名 |
| 访问次数 | 数字 |
| 更新时间 | 相对时间 |

**操作**：

- 编辑：修改内容、优先级、标签
- 归档：手动归档到 Layer2
- 删除：需二次确认

### 7.6 归档记忆管理

```
┌──────────────────────────────────────────────────────────────┐
│  归档记忆                                                    │
│  [全部] [短期30天] [中期90天] [长期180天] [永久]  🔍 搜索    │
├──────────────────────────────────────────────────────────────┤
│                                                              │
│  ┌────────────────────────────────────────────────────────┐ │
│  │  用户曾在2025年使用 React 开发项目A                       │ │
│  │  📦中期 · 归档于30天前 · 过期于60天后                      │ │
│  │  原优先级: P3 · 重激活: 0次                               │ │
│  │                                    [恢复] [永久删除]      │ │
│  └────────────────────────────────────────────────────────┘ │
│                                                              │
│  ... 更多归档记忆 ...                                        │
└──────────────────────────────────────────────────────────────┘
```

**归档记忆操作**：

- 恢复：将归档记忆恢复到活跃层（默认 P3）
- 永久删除：需二次确认

### 7.7 反思记忆管理

```
┌──────────────────────────────────────────────────────────────┐
│  反思记忆                                       [🔄 立即反思] │
├──────────────────────────────────────────────────────────────┤
│                                                              │
│  ┌────────────────────────────────────────────────────────┐ │
│  │  📊 用户画像总结                                         │ │
│  │  用户是注重代码质量的全栈开发者，偏好 TypeScript，         │ │
│  │  重视架构设计和代码规范。                                  │ │
│  │  置信度: 0.85 · 触发: 每日反思 · 1天前                    │ │
│  │  来源记忆: 12条                              [查看] [×]   │ │
│  └────────────────────────────────────────────────────────┘ │
│                                                              │
│  ┌────────────────────────────────────────────────────────┐ │
│  │  📝 项目经验总结                                         │ │
│  │  KikoAI Plus 项目采用 Electron + Vue3 + Pinia 架构，     │ │
│  │  扩展工具箱模式是核心设计模式。                            │ │
│  │  置信度: 0.72 · 触发: 阈值触发 · 3天前                    │ │
│  │  来源记忆: 8条                               [查看] [×]   │ │
│  └────────────────────────────────────────────────────────┘ │
│                                                              │
│  ... 更多反思记忆 ...                                        │
└──────────────────────────────────────────────────────────────┘
```

### 7.8 记忆设置面板

```
┌──────────────────────────────────────────────────────────────┐
│  ⚙ 记忆设置                                                  │
├──────────────────────────────────────────────────────────────┤
│                                                              │
│  🔄 人格配置同步                                             │
│  ┌────────────────────────────────────────────────────────┐ │
│  │  自动同步人格配置到核心记忆      [✓ 已开启]              │ │
│  │  上次同步: 2026-06-09 10:30                            │ │
│  │                                    [立即同步]            │ │
│  └────────────────────────────────────────────────────────┘ │
│                                                              │
│  ⏱ 衰减设置                                                 │
│  ┌────────────────────────────────────────────────────────┐ │
│  │  衰减评估频率     [每小时 ▼]                             │ │
│  │  自动归档         [✓ 已开启]                             │ │
│  │  归档热度阈值     [0.2 ─────●────── 0.8]               │ │
│  └────────────────────────────────────────────────────────┘ │
│                                                              │
│  🧠 反思设置                                                 │
│  ┌────────────────────────────────────────────────────────┐ │
│  │  自动反思         [✓ 已开启]                             │ │
│  │  反思频率         [每日 ▼]                               │ │
│  │  新增记忆阈值     [20条触发反思 ────●────]              │ │
│  └────────────────────────────────────────────────────────┘ │
│                                                              │
│  🗑 数据管理                                                 │
│  ┌────────────────────────────────────────────────────────┐ │
│  │  清理过期归档记忆    [执行清理]                           │ │
│  │  重置所有记忆       [⚠ 重置] (不可恢复)                  │ │
│  └────────────────────────────────────────────────────────┘ │
└──────────────────────────────────────────────────────────────┘
```

---

## 八、记忆衰减机制详细设计

### 8.1 热度计算

```
heat = base_heat × decay_factor ^ hours_since_last_access

其中：
- base_heat = 1.0（初始热度）
- decay_factor 按优先级不同：
  - P5: 0.999  (约72天才衰减到0.5)
  - P4: 0.998  (约35天)
  - P3: 0.995  (约14天)
  - P2: 0.990  (约7天)
  - P1: 0.980  (约3天)
```

### 8.2 生命周期状态转换

```
NEW ──(首次访问)──→ ACTIVE ──(7天无访问)──→ STABLE ──(热度<0.3)──→ DECAYING ──(热度<阈值)──→ ARCHIVED
 ↑                                                                              │
 └──────────────────────────(被再次引用)────────────────────────────────────────┘
```

### 8.3 归档保留周期

| 优先级 | 保留周期 | retention 字段 |
|--------|---------|---------------|
| P5 | 永久 | permanent |
| P4 | 180天 | long |
| P3 | 90天 | medium |
| P2 | 30天 | short |
| P1 | 30天 | short |

### 8.4 恢复机制

归档记忆被 `memory_search` 检索到并引用后：

1. 自动恢复到活跃层
2. 默认 Priority = P3
3. Status = ACTIVE
4. `reactivated_count` +1
5. 每次恢复后保留周期延长

---

## 九、关系图谱构建策略

### 9.1 设计原则：隐式关联，后台推导

**核心问题**：关系图谱的构建存在"先有鸡还是先有蛋"的问题。如果要求大模型在 `memory_write` 时传入 `related_to`（关联的已有记忆 ID），由于大模型上下文中没有整个记忆库的 UUID 列表，它要么幻觉编造 ID，要么只能留空 — 两种结果都没有意义。

**决策**：关系建立不应由大模型在写入时实时指定 ID，改为后台自动推导。

### 9.2 三条关系构建路径

#### 路径一：标签聚类（实时）

写入记忆时携带的 `tags` 是最直接的关联信号。

```
规则：两条记忆存在 ≥2 个相同标签 → 自动建立 RELATED_TO 关系
强度：strength = 相同标签数 / max(标签数A, 标签数B)
```

**示例**：
- 记忆A tags: `["vue3", "pinia", "frontend"]`
- 记忆B tags: `["vue3", "pinia", "electron"]`
- 结果：RELATED_TO, strength = 2/3 ≈ 0.67

**触发时机**：每次写入新记忆后，立即与已有记忆进行标签匹配。

#### 路径二：对话共现（实时）

同一对话中产生的记忆天然具有关联性。

```
规则：source_conversation_id 相同的活跃记忆 → 自动建立 BELONGS_TO 关系
强度：strength = 1.0（同一对话产生的记忆关联度最高）
```

**触发时机**：每次写入新记忆后，查找同对话的已有记忆。

#### 路径三：反思驱动（定时）

Layer3 反思总结时，LLM 会分析一组相关记忆并提炼规律，反思结果与来源记忆之间建立显式关系。

```
规则：反思记忆的 source_memory_ids 中的每条记忆 → 与反思记忆建立 RELATED_TO 关系
      来源记忆之间若存在逻辑依赖 → 建立 DEPENDS_ON 或 BEFORE 关系
强度：由反思过程评估
```

**触发时机**：反思完成后自动建立。

### 9.3 关系构建调度

```typescript
// MemoryService 中的关系构建逻辑

/** 写入记忆后立即触发的关系构建 */
private async buildRelationsOnWrite(newMemoryId: string, tags: string[], conversationId?: string) {
  // 路径一：标签聚类
  if (tags.length >= 2) {
    const relatedMemories = await this.findMemoriesByTagOverlap(tags, newMemoryId);
    for (const related of relatedMemories) {
      await this.createRelationIfNotExists(
        newMemoryId, related.id, 'RELATED_TO', related.strength
      );
    }
  }

  // 路径二：对话共现
  if (conversationId) {
    const siblingMemories = await this.findMemoriesByConversation(conversationId, newMemoryId);
    for (const sibling of siblingMemories) {
      await this.createRelationIfNotExists(
        newMemoryId, sibling.id, 'BELONGS_TO', 1.0
      );
    }
  }
}

/** 反思完成后触发的关系构建 */
private async buildRelationsOnReflection(reflectionId: string, sourceMemoryIds: string[]) {
  for (const sourceId of sourceMemoryIds) {
    await this.createRelationIfNotExists(
      reflectionId, sourceId, 'RELATED_TO', 0.8
    );
  }
}
```

### 9.4 关系图谱的检索增强

当 `memory_search` 检索到某条记忆后，通过关系图谱扩展关联记忆：

```
检索结果：记忆A
  ↓ 查询 memory_relations
  记忆A → RELATED_TO → 记忆B (strength=0.8)
  记忆A → BELONGS_TO → 记忆C (strength=1.0)
  ↓ 合并到结果集
最终结果：[记忆A, 记忆C, 记忆B]  // 按 strength 排序
```

---

## 十、Prompt 构建策略

### 10.1 Prompt 上下文组成

当记忆模块启用时，`getGlobalSettings()` 返回的 `system_prompt` 由以下部分按优先级组装：

```
┌─────────────────────────────────────────────────┐
│  [1] 核心记忆 — Agent身份 + 工作原则             │  ← 最高优先级，始终包含
│  [2] 核心记忆 — 用户画像 + 长期事实              │  ← 始终包含
│  [3] 反思记忆 — 经验规则 + 行为规律              │  ← 高优先级
│  [4] 活跃记忆 — 与当前任务相关的记忆              │  ← 按相关性选取
│  [5] 归档记忆 — 仅在以上不足时补充                │  ← 最低优先级
└─────────────────────────────────────────────────┘
```

### 10.2 Prompt 格式模板

```
# Agent 身份
{核心记忆 - identity 类目}

# 工作原则
{核心记忆 - principle 类目}

# 用户画像
{核心记忆 - user_profile 类目}

# 长期事实
{核心记忆 - long_term_fact 类目}

# 经验总结
{反思记忆 - experience_rule 类型}

# 相关记忆
{活跃记忆 - 与当前任务相关的记忆列表}

# 行为指导
- 优先使用 memory_search 检索已有记忆，避免重复提问
- 发现重要信息时使用 memory_write 写入记忆
- 定期使用 memory_reflect 总结经验规律
```

### 10.3 Token 预算控制

| 部分 | 最大 Token 占比 | 说明 |
|------|---------------|------|
| 核心记忆 | 30% | 身份+原则+画像+事实 |
| 反思记忆 | 20% | 经验规则+行为规律 |
| 活跃记忆 | 40% | 与当前任务相关 |
| 归档记忆 | 10% | 补充性信息 |

总预算不超过 `max_tokens` 的 40%，确保 Agent 有足够的生成空间。

---

## 十一、文件结构规划

### 11.1 新增文件

| 文件 | 说明 |
|------|------|
| `src/tools/memory/index.ts` | 记忆工具定义（ToolDefinition） |
| `src/tools/memory/MemoryView.vue` | 记忆管理主界面 |
| `src/tools/memory/MemoryStats.vue` | 统计面板组件 |
| `src/tools/memory/MemoryCoreList.vue` | 核心记忆列表组件 |
| `src/tools/memory/MemoryActiveList.vue` | 活跃记忆列表组件 |
| `src/tools/memory/MemoryArchiveList.vue` | 归档记忆列表组件 |
| `src/tools/memory/MemoryReflectionList.vue` | 反思记忆列表组件 |
| `src/tools/memory/MemorySettings.vue` | 记忆设置组件 |
| `electron/memory-service.ts` | 记忆核心服务（主进程） |
| `electron/extension-tools/memory-agent-tools.ts` | 记忆 Agent 工具定义 |

### 11.2 需修改的现有文件

| 文件 | 改动范围 | 改动说明 |
|------|---------|---------|
| `electron/db.ts` | 小 | schema 中追加记忆相关表 |
| `electron/llm.ts` | 中 | `getGlobalSettings()` 增加记忆模块感知 |
| `electron/main.ts` | 小 | 新增 `initMemoryService` 调用 |
| `electron/preload.ts` | 中 | 新增 `memory` IPC 通道 |
| `src/toolbox/register.ts` | 小 | 注册 memoryTool |
| `src/components/Settings.vue` | 小 | 记忆模块在工具箱Tab中管理 |

---

## 十二、实施路线图

| 阶段 | 内容 | 涉及文件 |
|------|------|----------|
| **Phase 1** | 数据库 Schema + 记忆表创建 | `electron/db.ts` |
| **Phase 2** | MemoryService 核心服务（CRUD + 检索 + 衰减） | `electron/memory-service.ts` |
| **Phase 3** | Agent 函数工具注册 | `electron/extension-tools/memory-agent-tools.ts` |
| **Phase 4** | IPC 通道 + Preload API | `electron/preload.ts` |
| **Phase 5** | LLM 集成（Prompt 构建 + 人格配置同步） | `electron/llm.ts` |
| **Phase 6** | ToolDefinition 注册 + 侧边栏入口 | `src/tools/memory/index.ts`, `src/toolbox/register.ts` |
| **Phase 7** | 记忆管理 UI（概览 + 列表 + 设置） | `src/tools/memory/MemoryView.vue` 等 |
| **Phase 8** | 反思机制实现 | `electron/memory-service.ts` |
| **Phase 9** | 关系图谱实现 | `electron/memory-service.ts` |
| **Phase 10** | 集成测试 + 优化 | 全部 |

---

## 十三、风险与注意事项

### 13.1 人格配置同步一致性

- 人格配置修改后需自动触发同步到核心记忆层
- 核心记忆中 `source='profile_sync'` 的条目不可在记忆管理中直接修改，需回到人格配置修改
- 记忆模块禁用时，核心记忆层中的人格配置相关条目保留但不参与 Prompt 构建

### 13.2 记忆写入质量控制

- Agent 可能过度写入低价值记忆，需在 `memory_write` 的 description 中明确写入标准
- 去重机制：写入前检查相似度，避免重复记忆
- Token 预算控制：Prompt 中记忆部分不超过总 Token 的 40%

### 13.3 衰减与归档安全性

- P5 级别记忆永不自动归档
- 归档记忆有保留周期，过期后才可被清理
- 永久删除需二次确认
- 归档记忆可被恢复

### 13.4 向后兼容

- 记忆模块默认不启用，不影响现有用户
- 禁用记忆模块后，系统完全回退到人格配置模式
- 数据库表在启动时创建，不破坏现有表结构

### 13.5 性能考虑

- 记忆检索使用索引优化，避免全表扫描
- 衰减评估为异步后台任务，不阻塞主线程
- 反思操作调用 LLM，需控制频率和 Token 消耗
- Prompt 构建中的记忆检索结果需缓存，避免重复查询
