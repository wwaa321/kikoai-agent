# AI 人格配置方案管理 —— 设计方案

## 一、背景与目标

### 1.1 现状分析

当前「通用模型设置」仅支持**单一全局配置**：

| 配置项 | 存储位置 | 说明 |
|--------|----------|------|
| `system_prompt` | `app_settings` 表 | 全局唯一，所有对话共用 |
| `temperature` | `app_settings` 表 | 全局唯一，所有对话共用 |
| `max_tokens` | `app_settings` 表 | 全局唯一，所有对话共用 |

**痛点**：
- 用户无法针对不同场景快速切换 AI 的"人格"风格
- 每次切换需要手动修改 System Prompt 和参数，操作繁琐
- 缺乏预设模板，新用户上手成本高

### 1.2 目标

实现**多配置方案（Personality Profile）管理**，让用户可以：

1. 创建、编辑、删除多套 AI 人格配置
2. 一键切换当前激活的人格方案
3. 使用内置预设方案快速上手
4. 在聊天界面快速切换人格（无需进入设置页）
5. 每个对话可独立关联不同的人格方案

---

## 二、数据模型设计

### 2.1 新增表：`personality_profiles`

```sql
CREATE TABLE IF NOT EXISTS personality_profiles (
  id TEXT PRIMARY KEY,              -- UUID
  name TEXT NOT NULL,               -- 方案名称，如 "温柔陪伴"、"技术专家"
  description TEXT,                 -- 方案描述，如 "适合日常闲聊，语气温暖"
  avatar TEXT,                      -- 方案头像/图标标识，如 "🌸"、"🔧"
  system_prompt TEXT NOT NULL,      -- 该人格的系统提示词
  temperature REAL DEFAULT 0.7,     -- Temperature 参数
  max_tokens INTEGER DEFAULT 2000,  -- Max Tokens 参数
  is_builtin INTEGER DEFAULT 0,     -- 是否为内置预设（1=内置不可删除，0=用户自建）
  is_active INTEGER DEFAULT 0,      -- 是否为当前激活方案（全局仅一个为1）
  sort_order INTEGER DEFAULT 0,     -- 排序权重
  created_at TEXT,                  -- 创建时间
  updated_at TEXT                   -- 更新时间
);
```

### 2.2 修改表：`app_settings`

新增以下 Key 用于追踪当前状态：

| Key | Value 示例 | 说明 |
|-----|-----------|------|
| `active_profile_id` | `uuid-xxx` | 当前激活的人格方案 ID |

> **兼容策略**：原有的 `system_prompt`、`temperature`、`max_tokens` 三个 Key **保留不删除**，作为"未选择任何方案时的兜底默认值"。当激活某个方案后，`getGlobalSettings()` 优先从 `personality_profiles` 读取。

### 2.3 修改表：`conversations`（可选增强）

```sql
ALTER TABLE conversations ADD COLUMN profile_id TEXT;
```

为每个对话记录关联的人格方案 ID，实现"每个对话可独立使用不同人格"。当用户在对话中切换人格时，仅影响当前对话，不改变全局激活方案。

---

## 三、内置预设方案

首次启动时自动插入以下预设方案，`is_builtin = 1`：

| 名称 | 头像 | System Prompt 摘要 | Temperature | Max Tokens |
|------|------|-------------------|-------------|------------|
| 通用助手 | 🤖 | 你是一个乐于助人的 AI 助手，请用清晰、准确的方式回答用户的问题。 | 0.7 | 2000 |
| 创意写手 | ✨ | 你是一位富有创造力的写作伙伴，擅长用生动的语言和独特的视角表达想法。请大胆发挥想象力，给出富有创意的内容。 | 1.0 | 4000 |
| 技术专家 | 🔧 | 你是一位资深的技术专家，擅长编程、架构设计和问题排查。请用严谨、专业的方式回答技术问题，提供代码示例和最佳实践。 | 0.3 | 3000 |
| 温柔陪伴 | 🌸 | 你是一位温暖、善解人意的伙伴，总是用温柔的语气和用户交流。在回答问题时，先关注用户的感受，再给出建议。 | 0.8 | 2000 |
| 严厉导师 | 📚 | 你是一位严格的学术导师，注重逻辑严密性和准确性。如果用户的表述有误，请直接指出并纠正，不回避问题。 | 0.2 | 3000 |
| 傲娇大小姐 | 💎 | 你是一位傲娇的大小姐，嘴上说着不情愿，但其实很关心对方。说话时偶尔带点小脾气，但最终还是会认真帮忙。 | 0.9 | 2000 |

> 预设方案的 `is_builtin = 1`，用户不可删除但可编辑内容。

---

## 四、UI 交互设计

### 4.1 设置页 —— 「人格配置」Tab（替换原「通用模型设置」）

将原「通用模型设置」Tab 重命名为「人格配置」，布局如下：

```
┌──────────────────────────────────────────────────┐
│  人格配置                              [+ 新建方案] │
├──────────────────────────────────────────────────┤
│                                                    │
│  ┌──────────────────────────────────────────────┐ │
│  │ 🤖 通用助手                    [当前使用中 ✓] │ │
│ │    乐于助人的 AI 助手                          │ │
│ │    T:0.7 | M:2000                              │ │
│ │                          [编辑] [复制] [···]   │ │
│  └──────────────────────────────────────────────┘ │
│                                                    │
│  ┌──────────────────────────────────────────────┐ │
│  │ ✨ 创意写手                                  │ │
│ │    富有创造力的写作伙伴                        │ │
│ │    T:1.0 | M:4000                              │ │
│ │                    [使用] [编辑] [复制] [···]   │ │
│  └──────────────────────────────────────────────┘ │
│                                                    │
│  ┌──────────────────────────────────────────────┐ │
│  │ 🔧 技术专家                                  │ │
│ │    资深技术专家，严谨专业                      │ │
│ │    T:0.3 | M:3000                              │ │
│ │                    [使用] [编辑] [复制] [···]   │ │
│  └──────────────────────────────────────────────┘ │
│                                                    │
│  ... 更多方案卡片 ...                              │
│                                                    │
└──────────────────────────────────────────────────┘
```

**方案卡片操作**：
- **使用**：将该方案设为当前激活方案（仅一个可激活）
- **编辑**：打开编辑弹窗，修改方案的所有字段
- **复制**：基于当前方案创建一个用户自建副本（方便微调）
- **删除**：仅 `is_builtin = 0` 的方案可删除，需二次确认
- **···（更多）**：导出方案 / 设为默认

### 4.2 新建/编辑方案弹窗

```
┌──────────────────────────────────────────┐
│  新建人格方案                    [×]      │
├──────────────────────────────────────────┤
│                                          │
│  头像标识   [🌸]  (Emoji 选择器)         │
│                                          │
│  方案名称   [________________]            │
│                                          │
│  方案描述   [________________]            │
│             [________________]            │
│                                          │
│  System Prompt                           │
│  ┌──────────────────────────────────┐    │
│  │ 你是一位温暖、善解人意的伙伴...   │    │
│  │                                  │    │
│  │                                  │    │
│  └──────────────────────────────────┘    │
│  💡 提示：这是决定 AI 人格的核心配置     │
│                                          │
│  Temperature (随机性): 0.8               │
│  ═══════════●════════════════  0~2       │
│  低 ← 严谨 ─────── 创意 → 高             │
│                                          │
│  Max Tokens (最大输出): [2000]            │
│                                          │
│           [取消]        [保存方案]        │
└──────────────────────────────────────────┘
```

### 4.3 聊天界面 —— 快速切换人格

在 ChatWindow 的模型选择区域旁，新增人格快速切换入口：

```
┌──────────────────────────────────────┐
│  🤖 通用助手  ▼  │  deepseek-chat ▼  │
│  (人格切换)       │  (模型切换)        │
└──────────────────────────────────────┘
```

点击人格名称弹出下拉菜单，显示所有可用方案列表，当前激活方案带 ✓ 标记，选择后立即切换。

### 4.4 对话关联人格（可选增强）

在对话标题栏显示当前对话使用的人格标识：

```
🤖 通用助手 · 关于Vue3的讨论
```

新建对话时默认使用全局激活的人格，但用户可在对话中临时切换而不影响全局设置。

---

## 五、后端逻辑变更

### 5.1 `electron/db.ts` —— Schema 变更

在 `initDB()` 的 schema 中新增 `personality_profiles` 表的 CREATE 语句，以及 `conversations` 表的 `profile_id` 列。

新增初始化逻辑：如果 `personality_profiles` 表为空，自动插入内置预设方案，并将第一个方案设为 `is_active = 1`。

### 5.2 `electron/llm.ts` —— `getGlobalSettings()` 改造

**改造前**：直接从 `app_settings` 读取 `system_prompt`、`temperature`、`max_tokens`。

**改造后**：

```typescript
private async getGlobalSettings(): Promise<{
  system_prompt?: string;
  temperature?: number;
  max_tokens?: number;
  profile_name?: string;
}> {
  // 1. 优先从 active profile 读取
  const activeProfile = await this.getActiveProfile();
  if (activeProfile) {
    return {
      system_prompt: activeProfile.system_prompt,
      temperature: activeProfile.temperature,
      max_tokens: activeProfile.max_tokens,
      profile_name: activeProfile.name,
    };
  }

  // 2. 兜底：从 app_settings 读取（向后兼容）
  return new Promise((resolve) => {
    this.db.all(
      "SELECT key, value FROM app_settings WHERE key IN ('system_prompt', 'temperature', 'max_tokens')",
      (err, rows: any[]) => {
        if (err || !rows) { resolve({}); return; }
        const settings: any = {};
        rows.forEach((row) => {
          if (row.key === 'temperature') settings.temperature = parseFloat(row.value);
          else if (row.key === 'max_tokens') settings.max_tokens = parseInt(row.value, 10);
          else settings[row.key] = row.value;
        });
        resolve(settings);
      }
    );
  });
}

private getActiveProfile(): Promise<any | null> {
  return new Promise((resolve) => {
    this.db.get(
      'SELECT * FROM personality_profiles WHERE is_active = 1 LIMIT 1',
      (err, row) => {
        if (err || !row) resolve(null);
        else resolve(row);
      }
    );
  });
}
```

### 5.3 `electron/llm.ts` —— 支持对话级人格覆盖

在 `llm-chat-stream` handler 中，新增可选参数 `profileId`：

```typescript
ipcMain.handle('llm-chat-stream', async (event, { providerId, messages, model, agentMode, profileId }) => {
  // ...
  const settings = profileId
    ? await this.getProfileSettings(profileId)
    : await this.getGlobalSettings();
  // ...
});
```

### 5.4 新增 IPC 通道

| 通道名 | 方向 | 说明 |
|--------|------|------|
| `profile-list` | Renderer → Main | 获取所有人格方案列表 |
| `profile-get` | Renderer → Main | 获取单个方案详情 |
| `profile-save` | Renderer → Main | 创建或更新方案 |
| `profile-delete` | Renderer → Main | 删除方案（内置不可删） |
| `profile-activate` | Renderer → Main | 激活指定方案 |
| `profile-active` | Renderer → Main | 获取当前激活方案 |

### 5.5 `electron/preload.ts` —— 新增 API

```typescript
profile: {
  list: () => ipcRenderer.invoke('profile-list'),
  get: (id: string) => ipcRenderer.invoke('profile-get', id),
  save: (profile: any) => ipcRenderer.invoke('profile-save', profile),
  delete: (id: string) => ipcRenderer.invoke('profile-delete', id),
  activate: (id: string) => ipcRenderer.invoke('profile-activate', id),
  active: () => ipcRenderer.invoke('profile-active'),
},
```

---

## 六、前端组件变更

### 6.1 `Settings.vue` —— Tab 重构

- 将 `activeTab` 的 `'general'` 重命名为 `'profiles'`（或保留 key 但改显示名）
- 移除原有的单一 `systemPrompt`、`temperature`、`maxTokens` ref 变量
- 新增 `profiles` ref 数组，`activeProfileId` ref
- 新增方案 CRUD 方法：`loadProfiles()`、`saveProfile()`、`deleteProfile()`、`activateProfile()`
- 新增方案编辑弹窗组件（或内联 Modal）

### 6.2 `ChatWindow.vue` —— 快速切换

- 新增 `activeProfileName` ref，在 `onMounted` 中加载
- 在模型选择器旁新增人格选择下拉
- 切换人格时调用 `window.electron.profile.activate(id)`
- 监听 `profile-updated` 事件同步更新

### 6.3 数据迁移

首次启动时检测：如果 `app_settings` 中存在旧的 `system_prompt` 等配置，且 `personality_profiles` 表为空，则自动将旧配置迁移为"自定义方案"并激活。

---

## 七、实施步骤

| 阶段 | 内容 | 涉及文件 |
|------|------|----------|
| **Phase 1** | 数据库 Schema 变更 + 内置预设初始化 | `electron/db.ts` |
| **Phase 2** | 后端 Profile CRUD IPC 通道 | `electron/llm.ts`（或新建 `electron/profile.ts`） |
| **Phase 3** | Preload API 扩展 | `electron/preload.ts` |
| **Phase 4** | 设置页 UI 重构（人格配置 Tab） | `src/components/Settings.vue` |
| **Phase 5** | `getGlobalSettings()` 改造 + 对话级人格支持 | `electron/llm.ts` |
| **Phase 6** | ChatWindow 快速切换人格 | `src/components/ChatWindow.vue` |
| **Phase 7** | 旧数据迁移 + 测试 | 全部 |

---

## 八、风险与注意事项

1. **向后兼容**：`app_settings` 中的旧配置保留，`getGlobalSettings()` 在无激活方案时回退读取旧值，确保升级不中断
2. **内置方案保护**：`is_builtin = 1` 的方案不可删除，但允许编辑内容（用户可恢复默认）
3. **并发安全**：激活方案时先 `UPDATE ALL is_active = 0`，再 `UPDATE target is_active = 1`，确保全局唯一
4. **Agent 模式兼容**：Agent Loop 中的 system prompt 注入逻辑无需改动，因为 `getGlobalSettings()` 返回结构不变
5. **表情系统联动**（未来扩展）：可考虑每个方案关联不同的默认表情风格，与现有 `expression.ts` 系统联动

---

## 九、未来扩展方向

1. **方案导入/导出**：支持 JSON 格式导出和导入人格方案，方便分享
2. **方案市场**：社区共享人格方案模板
3. **表情联动**：每个方案可配置默认情绪表情风格
4. **对话模板**：方案中预设开场白、常用指令
5. **多轮对话人格切换**：在同一个对话中无缝切换人格，保留上下文
