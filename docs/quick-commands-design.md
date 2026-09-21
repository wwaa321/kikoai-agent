# 快捷指令工具设计方案 — 替换现有 Plugins 模块

> 版本: v1.0
> 日期: 2026-06-08
> 设计原则: 复用现有架构 · 用户可扩展 · 低侵入替换

---

## 一、设计背景与动机

### 1.1 现有 Plugins 模块的问题

当前 `src/plugins/` 模块存在以下问题：

| # | 问题 | 说明 |
|---|------|------|
| 1 | **使用场景有限** | 3 个插件（笔记摘要、元数据补全、知识库问答）本质上都是"对当前笔记执行一段固定 LLM 调用"，用户无法自定义 |
| 2 | **不便于用户扩展** | 新增插件需要编写 TypeScript 类、实现 `Plugin` 接口、注册命令、在 `ChatWindow.vue` 中硬编码 `/command` 处理逻辑，门槛极高 |
| 3 | **硬编码严重** | `ChatWindow.vue` 中 `sendMessage()` 函数包含大量 `if (content.startsWith('/xxx'))` 分支（约 200 行），且指令建议列表也是硬编码 |
| 4 | **与 Toolbox 架构脱节** | Plugins 模块独立于 ToolboxStore 运作，无法通过工具箱管理界面统一管控 |
| 5 | **核心能力可被 Agent 模式覆盖** | 3 个插件的功能在 Agent 模式下完全可通过自然语言指令实现，无需单独的插件机制 |

### 1.2 设计目标

用一个**快捷指令（Quick Commands）**工具替换现有 Plugins 模块：

- **用户可自编自管**：用户可以创建、编辑、删除、启用/禁用快捷指令
- **固定 Prompt 提交**：每条指令本质是一个预制的 prompt 模板，支持变量占位符
- **复用 `/` 唤起入口**：在聊天输入框中通过 `/` 唤起指令列表，与现有交互习惯一致
- **融入 Toolbox 体系**：作为 Toolbox 的一个工具注册，复用启用/禁用、Premium 控制等机制
- **低侵入替换**：移除 `src/plugins/` 模块，清理 `ChatWindow.vue` 中的硬编码分支

---

## 二、现有代码分析

### 2.1 需要移除的模块

| 文件 | 说明 |
|------|------|
| `src/plugins/core.ts` | Plugin 接口定义（KikoApp, PluginContext, Plugin） |
| `src/plugins/runtime.ts` | PluginManager 类、命令注册机制 |
| `src/plugins/note-summarizer.ts` | 笔记摘要插件 |
| `src/plugins/metadata-assistant.ts` | 元数据补全插件 |
| `src/plugins/knowledge-base-qa.ts` | 知识库问答插件 |

### 2.2 需要修改的文件

| 文件 | 修改内容 |
|------|---------|
| `src/components/ChatWindow.vue` | 移除 plugins 导入、移除 `setupPlugins()`、移除所有 `if (content.startsWith('/xxx'))` 硬编码分支、改造 `/` 唤起逻辑为动态加载 |
| `electron/db.ts` | 新增 `quick_commands` 表 |

### 2.3 可复用的现有架构

| 模块 | 复用方式 |
|------|---------|
| `src/toolbox/ToolboxStore.ts` | 快捷指令工具作为 ToolDefinition 注册，复用启用/禁用、Premium 控制 |
| `src/toolbox/types.ts` | 复用 ToolDefinition、SidebarEntry 等类型 |
| `src/toolbox/register.ts` | 注册快捷指令工具 |
| `src/toolbox/icon-resolver.ts` | 复用图标解析 |
| `src/components/ToolboxManager.vue` | 工具箱管理界面中展示快捷指令工具 |
| `src/components/Sidebar.vue` | 侧边栏动态菜单（已支持 ToolboxStore） |
| `electron/toolbox-service.ts` | 复用 IPC 通信机制 |

### 2.4 ChatWindow 中 `/` 唤起的现有逻辑

当前 `ChatWindow.vue` 中与 `/` 指令相关的代码分布：

```
1. handleInput() — 检测 "/" 输入，弹出建议列表（硬编码 4 条指令）
2. selectSuggestion() — 选中建议后替换输入框内容
3. sendMessage() — 约 200 行 if-else 分支处理各 /command
4. placeholder 文案 — "输入指令或使用 '/' 唤起插件..."
5. shortcut-hints — "/ (Plugins)" 标签
```

---

## 三、核心设计

### 3.1 快捷指令数据模型

```typescript
// src/quick-commands/types.ts

/** 快捷指令唯一标识 */
export type CommandId = string;

/** 变量占位符定义 */
export interface CommandVariable {
  /** 变量名，如 "keyword"、"question" */
  name: string;
  /** 变量描述，用于输入提示 */
  description: string;
  /** 是否必填 */
  required: boolean;
  /** 默认值（可选） */
  defaultValue?: string;
}

/** 快捷指令完整定义 */
export interface QuickCommand {
  id: CommandId;
  /** 指令名称，如 "快速问答" */
  name: string;
  /** 指令前缀，如 "ask"，用户输入 /ask 触发 */
  trigger: string;
  /** 指令描述 */
  description: string;
  /** 预制 prompt 模板，支持 {{variable}} 占位符 */
  promptTemplate: string;
  /** 变量定义列表 */
  variables: CommandVariable[];
  /** 是否启用 */
  enabled: boolean;
  /** 是否为预置指令（不可删除） */
  isBuiltin: boolean;
  /** 是否为高级功能 */
  isPremium: boolean;
  /** 排序权重 */
  order: number;
  /** 创建时间 */
  createdAt: string;
  /** 更新时间 */
  updatedAt: string;
}

/** 渲染到建议列表的简化结构 */
export interface CommandSuggestion {
  label: string;       // 显示名称，如 "快速问答"
  value: string;       // 替换值，如 "/ask "
  trigger: string;     // 触发词，如 "ask"
  hasVariables: boolean; // 是否需要用户补充变量
}
```

### 3.2 数据库表设计

```sql
CREATE TABLE IF NOT EXISTS quick_commands (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  trigger TEXT NOT NULL UNIQUE,
  description TEXT,
  prompt_template TEXT NOT NULL,
  variables TEXT DEFAULT '[]',         -- JSON 序列化的 CommandVariable[]
  enabled INTEGER DEFAULT 1,
  is_builtin INTEGER DEFAULT 0,
  is_premium INTEGER DEFAULT 0,
  sort_order INTEGER DEFAULT 0,
  created_at TEXT,
  updated_at TEXT
);
```

> **注意**：`trigger` 字段设为 UNIQUE，确保指令前缀不冲突。

### 3.3 预置指令定义

移除 plugins 后，将原有 3 个插件的核心能力转化为预置快捷指令：

| 原 Plugin | 新预置指令 | trigger | promptTemplate |
|-----------|-----------|---------|---------------|
| KnowledgeBaseQAPlugin | 快速问答 | `ask` | `请基于知识库回答以下问题：\n\n{{question}}` |
| NoteSummarizerPlugin | 摘要笔记 | `summarize` | `请为以下笔记内容生成简要中文摘要和关键要点列表：\n\n{{content}}` |
| MetadataAssistantPlugin | 元数据补全 | `metadata` | `请分析以下笔记内容，建议合适的 YAML frontmatter 属性（tags、status、priority、summary）：\n\n{{content}}` |

> 预置指令的 `isBuiltin = true`，用户不可删除但可禁用。原有的"搜索笔记"功能由笔记仓库模块提供，不再作为快捷指令重复实现。

### 3.4 QuickCommandStore — 快捷指令状态管理

```typescript
// src/quick-commands/QuickCommandStore.ts

import { defineStore } from 'pinia';
import { useUserStore } from '../store/user';
import type { QuickCommand, CommandId, CommandSuggestion, CommandVariable } from './types';

export const useQuickCommandStore = defineStore('quickCommands', {
  state: () => ({
    /** 所有指令（内置 + 自定义） */
    commands: new Map<CommandId, QuickCommand>(),
    /** 是否已完成初始化 */
    initialized: false,
  }),

  getters: {
    /** 所有已启用的指令 */
    enabledCommands(state): QuickCommand[] {
      const userStore = useUserStore();
      return Array.from(state.commands.values()).filter(cmd => {
        if (!cmd.enabled) return false;
        if (cmd.isPremium && !userStore.isPremium) return false;
        return true;
      });
    },

    /** 获取建议列表（用于 / 唤起） */
    suggestions(): CommandSuggestion[] {
      return this.enabledCommands
        .sort((a, b) => a.order - b.order)
        .map(cmd => ({
          label: cmd.name,
          value: `/${cmd.trigger} `,
          trigger: cmd.trigger,
          hasVariables: cmd.variables.length > 0,
        }));
    },

    /** 根据 trigger 查找指令 */
    getCommandByTrigger(): (trigger: string) => QuickCommand | undefined {
      return (trigger: string) => {
        return Array.from(this.commands.values()).find(c => c.trigger === trigger);
      };
    },
  },

  actions: {
    /** 从 DB 加载指令列表 */
    async loadCommands() { ... },

    /** 创建自定义指令 */
    async createCommand(cmd: Omit<QuickCommand, 'id' | 'createdAt' | 'updatedAt' | 'isBuiltin'>) { ... },

    /** 更新自定义指令 */
    async updateCommand(id: CommandId, updates: Partial<QuickCommand>) { ... },

    /** 删除自定义指令（内置不可删） */
    async deleteCommand(id: CommandId) { ... },

    /** 切换启用状态 */
    async toggleCommand(id: CommandId, enabled?: boolean) { ... },

    /** 渲染 prompt 模板，替换变量占位符 */
    renderPrompt(command: QuickCommand, variables: Record<string, string>): string {
      let prompt = command.promptTemplate;
      for (const v of command.variables) {
        const value = variables[v.name] || v.defaultValue || '';
        prompt = prompt.replaceAll(`{{${v.name}}}`, value);
      }
      return prompt;
    },
  },
});
```

### 3.5 ChatWindow 交互改造

#### 3.5.1 `/` 唤起逻辑改造

**改造前**（硬编码）：
```typescript
const commands = [
  { label: '快速问答 (Knowledge QA)', value: '/ask ', type: 'command' },
  { label: '摘要当前笔记 (Note Summarizer)', value: '/summarize-note ', type: 'command' },
  { label: '元数据补全 (Metadata Assistant)', value: '/metadata ', type: 'command' },
];
suggestions.value = commands.filter(c => c.value.toLowerCase().includes('/' + keyword));
```

**改造后**（动态加载）：
```typescript
const quickCommandStore = useQuickCommandStore();

// 从 store 动态获取已启用的指令建议
const allSuggestions = quickCommandStore.suggestions;
suggestions.value = allSuggestions.filter(c => 
  c.value.toLowerCase().includes('/' + keyword) || 
  c.label.toLowerCase().includes(keyword)
);
```

#### 3.5.2 sendMessage() 改造

**改造前**（约 200 行 if-else 分支）：
```typescript
if (content.startsWith('/ask')) { ... }
if (content.startsWith('/summarize-note')) { ... }
if (content.startsWith('/metadata')) { ... }
if (content.startsWith('/plugin-demo')) { ... }
```

**改造后**（统一处理）：
```typescript
// 检测是否为快捷指令
if (content.startsWith('/')) {
  const parts = content.substring(1).split(/\s+/);
  const trigger = parts[0];
  const args = parts.slice(1).join(' ');

  const command = quickCommandStore.getCommandByTrigger(trigger);
  if (command) {
    await executeQuickCommand(command, args);
    return;
  }
  // 未匹配到指令，走普通消息发送
}
```

#### 3.5.3 指令执行流程

```typescript
async function executeQuickCommand(command: QuickCommand, rawArgs: string) {
  // 1. 根据变量数量选择交互方式
  const userVars = command.variables.filter(v => !v.name.startsWith('__'));

  if (userVars.length > 1) {
    // 多变量：切换到结构化表单模式
    activeCommandForm.value = {
      command,
      values: {},  // 表单填写后由用户提交
    };
    return;  // 等待用户在表单中填写后调用 submitCommandForm()
  }

  // 单变量 / 无变量：直接解析并执行
  const variables = parseVariablesFromInput(rawArgs, command.variables);

  // 2. 自动填充系统变量
  await fillSystemVariables(variables, command.variables);

  // 3. 检查必填变量
  const missingVars = command.variables
    .filter(v => v.required && !variables[v.name] && !v.defaultValue);
  if (missingVars.length > 0) {
    showNotification(`请提供: ${missingVars.map(v => v.description).join(', ')}`, 'error');
    return;
  }

  // 4. 渲染 prompt 并发送
  const prompt = quickCommandStore.renderPrompt(command, variables);
  messages.value.push({
    id: Date.now().toString(),
    role: 'user',
    content: prompt,
  });
  // 后续走正常的 Agent/Chat 发送流程
}

/** 多变量表单提交回调 */
async function submitCommandForm(command: QuickCommand, formValues: Record<string, string>) {
  const variables = { ...formValues };
  await fillSystemVariables(variables, command.variables);

  const prompt = quickCommandStore.renderPrompt(command, variables);
  messages.value.push({
    id: Date.now().toString(),
    role: 'user',
    content: prompt,
  });
  activeCommandForm.value = null;  // 退回普通输入模式
}
```

#### 3.5.4 预置指令的执行方式

3 条预置指令本质上都是"渲染 prompt 后发送给 LLM"，与自定义指令行为一致：

| 预置指令 | 执行方式 |
|---------|---------|
| `/ask` | 渲染 prompt 后作为用户消息发送给 Agent（走 LLM） |
| `/summarize` | 渲染 prompt 后作为用户消息发送给 Agent（走 LLM） |
| `/metadata` | 渲染 prompt 后作为用户消息发送给 Agent（走 LLM） |

> 预置指令与自定义指令的唯一区别：不可删除。执行逻辑完全统一，无需特殊处理。

### 3.6 快捷指令管理界面

在设置页的"工具箱"Tab 下新增"快捷指令"分区，或单独作为一个 Tab。

#### 管理界面功能

| 功能 | 说明 |
|------|------|
| 指令列表 | 展示所有指令（内置 + 自定义），内置标记"内置"标签 |
| 新建指令 | 表单：名称、触发词、描述、prompt 模板、变量定义 |
| 编辑指令 | 仅自定义指令可编辑 |
| 删除指令 | 仅自定义指令可删除 |
| 启用/禁用 | 所有指令可切换启用状态 |
| 排序 | 拖拽或手动调整 order |

#### 新建/编辑指令表单

```
┌───────────────────────────────────────────────────────────────────┐
│  新建快捷指令                                                       │
├───────────────────────────────────────────────────────────────────┤
│  指令名称:  [ 快速问答                    ]                          │
│  触发词:    [ ask                       ]  → /ask                   │
│  描述:      [ 基于知识库回答问题             ]                          │
│                                                                    │
│  Prompt 模板:                              [可用工具列表]            │
│  ┌─────────────────────────────────────┐  ┌──────────────────────┐ │
│  │ 请使用 search_knowledge_base 工具      │  │ 📚 笔记仓库           │ │
│  │ 搜索关于 {{topic}} 的笔记，             │  │  - read_note         │ │
│  │ 并用 read_note 读取相关内容后回答。     │  │  - search_vault      │ │
│  │                                     │  │  - create_note       │ │
│  │                                     │  │  - append_to_note    │ │
│  │                                     │  │  ...                 │ │
│  └─────────────────────────────────────┘  │                      │ │
│  提示: 使用 {{变量名}} 定义变量占位符         │  🧠 知识库             │ │
│  点击右侧工具名可快速插入                   │  - search_knowledge   │ │
│                                           │  - get_knowledge_note │ │
│  变量定义:                                 │                      │ │
│  ┌────────────────────────────────────┐   │ 📦 扩展工具            │ │
│  │ 变量名: topic  描述: 搜索主题         │   │  - memo_create        │ │
│  │ 必填: [✓]  默认值: [          ]      │   │  - todo_add           │ │
│  │                     [+ 添加变量]    │   │  - pomodoro_start     │ │
│  └────────────────────────────────────┘   │  ...                 │ │
│                                           │                      │ │
│                                           │                     │ │
│                                           └──────────────────────┘ │
│                  [ 取消 ]  [ 保存 ]                                 │
└───────────────────────────────────────────────────────────────────┘
```

**工具引用面板功能说明**：

| 功能 | 说明 |
|------|------|
| 工具分类展示 | 按模块分组（笔记仓库、知识库、扩展工具），方便查找 |
| 工具描述提示 | hover 工具名时显示 `function.description`，帮助理解用途 |
| 快速插入 | 点击工具名后，在 Prompt 模板光标位置插入工具名称（纯文本） |
| 数据来源 | 从 `agent-tools.ts` 和 `extension-tools/agent-definitions.ts` 提取 |

**实现要点**：

1. **工具数据提取**：主进程新增 IPC handler `toolbox:get-agent-tool-list`，遍历所有 Agent 工具定义，提取 `name` 和 `description`，按模块分类返回
2. **渲染进程获取**：指令管理界面初始化时调用 IPC 获取工具列表，缓存到组件状态
3. **插入交互**：点击工具名 → 获取模板编辑器当前光标位置 → 插入工具名称字符串（无特殊语法，用户可自由编辑）
4. **工具分类映射**：根据工具名前缀或定义位置判断所属模块（如 `read_note` 属于笔记仓库，`memo_create` 属于扩展工具）

---

## 四、与 Toolbox 架构的集成

### 4.1 作为 ToolDefinition 注册

快捷指令工具作为一个整体注册到 ToolboxStore：

```typescript
// src/quick-commands/tool-definition.ts

import type { ToolDefinition } from '../toolbox/types';

export const quickCommandTool: ToolDefinition = {
  id: 'quick-commands',
  name: '快捷指令',
  description: '创建和管理自定义快捷指令，在聊天中通过 / 快速提交预制 prompt',
  category: 'productivity',
  version: '1.0.0',
  isPremium: false,  // 基础功能免费，单条指令可标记 Premium

  sidebar: {
    id: 'quick-commands',
    icon: 'Zap',      // 闪电图标，代表"快捷"
    label: '快捷指令',
    order: 50,        // 排在扩展工具前面
    component: 'QuickCommandManager',  // 侧边栏打开管理面板
  },

  // 快捷指令不注册 Agent 函数工具
  // 它的交互方式是用户主动触发，而非 Agent 调用
  agentFunctions: [],
  agentHandlers: {},

  onEnable: async () => {
    console.log('[QuickCommands] Tool enabled');
  },
  onDisable: async () => {
    console.log('[QuickCommands] Tool disabled');
  },
};
```

### 4.2 注册流程

```typescript
// src/toolbox/register.ts（修改）

import { quickCommandTool } from '../quick-commands/tool-definition';

export function registerAllTools() {
  const store = useToolboxStore();
  store.registerTools([
    quickCommandTool,   // 新增：快捷指令
    noteVaultTool,
    memoTool,
    pomodoroTool,
    todolistTool,
    schedulerTool,
    communicationTool,
    browserTool,
  ]);
}
```

### 4.3 启用/禁用联动

- **快捷指令工具被禁用** → `ChatWindow` 中 `/` 唤起不显示自定义指令（仅显示预置指令）
- **单条指令被禁用** → 不出现在 `/` 建议列表中
- **Premium 控制** → 标记为 Premium 的自定义指令，非 Premium 用户不可使用

---

## 五、详细改动清单

### 5.1 新增文件

| 文件 | 说明 |
|------|------|
| `src/quick-commands/types.ts` | 快捷指令类型定义 |
| `src/quick-commands/QuickCommandStore.ts` | 快捷指令状态管理（Pinia Store） |
| `src/quick-commands/tool-definition.ts` | 作为 Toolbox 工具的注册定义 |
| `src/quick-commands/builtin-commands.ts` | 预置指令定义（ask, summarize, metadata） |
| `src/quick-commands/variable-parser.ts` | 变量解析器（从用户输入解析变量值、从模板提取变量） |
| `src/components/QuickCommandEditor.vue` | 指令新建/编辑表单组件 |
| `src/components/QuickCommandList.vue` | 指令列表组件（嵌入设置页或侧边栏） |

### 5.2 删除文件

| 文件 | 说明 |
|------|------|
| `src/plugins/core.ts` | Plugin 接口定义 |
| `src/plugins/runtime.ts` | PluginManager 类 |
| `src/plugins/note-summarizer.ts` | 笔记摘要插件 |
| `src/plugins/metadata-assistant.ts` | 元数据补全插件 |
| `src/plugins/knowledge-base-qa.ts` | 知识库问答插件 |

### 5.3 修改文件

| 文件 | 修改内容 |
|------|---------|
| `src/components/ChatWindow.vue` | 1) 移除 `import { initPlugins, getPluginManager }` 和 `import type { KikoApp }`<br>2) 移除 `setupPlugins()` 函数和 `pluginManager` 变量<br>3) 移除 `sendMessage()` 中所有 `if (content.startsWith('/xxx'))` 硬编码分支<br>4) 改造 `handleInput()` 中 `/` 建议列表为动态加载<br>5) 新增 `executeQuickCommand()` 统一处理函数<br>6) 更新 placeholder 和 hint 文案 |
| `src/toolbox/register.ts` | 新增 `quickCommandTool` 注册 |
| `src/toolbox/icon-resolver.ts` | 新增 `Zap` 图标映射 |
| `src/components/Settings.vue` | 工具箱 Tab 中集成快捷指令管理（或新增 Tab） |
| `src/components/ToolboxManager.vue` | 快捷指令工具卡片展示 |
| `src/components/QuickCommandForm.vue` | 新建/编辑指令表单组件（含工具引用面板） |
| `electron/db.ts` | 新增 `quick_commands` 表创建语句 |
| `electron/preload.ts` | 新增 `quick-commands` 和 `toolbox:get-agent-tool-list` IPC 桥接 |
| `electron/main.ts` | 新增 `quick-commands` IPC Handler + `toolbox:get-agent-tool-list` Handler |

---

## 六、变量解析设计

### 6.1 模板语法

使用 `{{variableName}}` 作为变量占位符，与常见模板引擎一致：

```
请基于知识库回答以下问题：

{{question}}
```

支持多变量：

```
请将以下 {{source_language}} 内容翻译为 {{target_language}}：

{{content}}
```

### 6.2 变量解析器

```typescript
// src/quick-commands/variable-parser.ts

/** 从模板中提取所有变量名 */
export function extractVariables(template: string): string[] {
  const matches = template.match(/\{\{(\w+)\}\}/g);
  if (!matches) return [];
  return [...new Set(matches.map(m => m.replace(/\{\{|\}\}/g, '')))];
}

/** 从用户输入中解析变量值
 *
 * 单变量：整个剩余输入作为该变量值（在输入框中直接追加）
 * 多变量：由结构化表单收集，传入已解析好的 Record
 */
export function parseVariablesFromInput(
  rawArgs: string,
  variables: CommandVariable[]
): Record<string, string> {
  const result: Record<string, string> = {};

  if (variables.length === 0) return result;

  if (variables.length === 1) {
    // 单变量：整个输入作为值
    result[variables[0].name] = rawArgs.trim();
    return result;
  }

  // 多变量：由结构化表单收集，此处不再按空格分割
  // 调用方应直接传入 Record<string, string> 而非 rawArgs
  return result;
}
```

### 6.3 多变量输入的 UX 设计

快捷指令的变量数量决定了输入交互方式：

- **无变量**：选中指令后直接发送，无需额外输入
- **单变量**：选中指令后，在输入框直接追加内容即可，零学习成本
- **多变量（2-3 个）**：选中指令后，输入区切换为结构化表单

#### 结构化表单交互

当用户选中一条多变量指令时，输入区从普通文本框切换为带标签的结构化表单：

```
┌─────────────────────────────────────────────┐
│  /translate                                 │
│  源语言: [ English          ]               │
│  目标语言: [ 中文             ]               │
│  内容: [ Hello World        ]               │
│                              [ 发送 ] [ 取消 ]│
└─────────────────────────────────────────────┘
```

每个变量对应一个独立输入框，标签显示变量描述，必填项标记 `*`。用户填写完成后点击"发送"，系统渲染模板并提交给 Agent。

点击"取消"或按 `Esc` 退回普通输入模式。

#### 实现要点

1. **输入区组件切换**：`ChatWindow.vue` 的 `.input-system` 区域需要支持两种模式——普通文本框和结构化表单，通过 `activeCommandForm` 状态控制切换
2. **变量数量上限**：创建指令时限制最多 3 个变量，避免表单过于复杂，引导用户拆分指令
3. **系统变量自动填充**：`{{__activeNoteContent__}}` 等系统变量不出现在表单中，由系统自动填充
4. **表单校验**：必填变量未填写时，"发送"按钮置灰并提示

---

## 七、交互流程

### 7.1 用户使用快捷指令

**单变量 / 无变量指令**（如 `/ask`）：

```
1. 用户在输入框输入 "/"
2. 弹出建议列表（从 QuickCommandStore 动态加载）
3. 用户选择一条指令（如 "/ask"）
4. 输入框替换为 "/ask "
5. 用户继续输入变量值（如 "/ask 什么是量子计算"）
6. 按下 Enter 发送
7. 系统识别为快捷指令，渲染 prompt，发送给 Agent
```

**多变量指令**（如 `/translate`）：

```
1. 用户在输入框输入 "/"
2. 弹出建议列表
3. 用户选择一条多变量指令（如 "/translate"）
4. 输入区切换为结构化表单，显示各变量输入框
5. 用户逐项填写变量值
6. 点击"发送"（或按 Enter）
7. 系统渲染模板，发送给 Agent
8. 按 Esc 或点击"取消"可退回普通输入模式
```

### 7.2 用户创建快捷指令

```
1. 进入设置 → 工具箱 → 快捷指令（或侧边栏快捷指令入口）
2. 点击"新建指令"
3. 填写名称、触发词、描述、prompt 模板、变量定义
4. 保存
5. 指令立即可用，在聊天中输入 /trigger 即可唤起
```

### 7.3 用户管理快捷指令

```
1. 在管理界面查看所有指令列表
2. 预置指令：可禁用/启用，不可编辑/删除
3. 自定义指令：可编辑、删除、禁用/启用
4. 调整排序
```

---

## 八、与原 Plugins 功能的对照

| 原 Plugin 功能 | 新快捷指令实现 | 差异说明 |
|---------------|--------------|---------|
| `/ask` 知识库问答 | 预置指令 `/ask` | prompt 模板化，行为一致 |
| `/summarize-note` 笔记摘要 | 预置指令 `/summarize` | 需要获取当前笔记内容作为变量，见 8.1 |
| `/metadata` 元数据补全 | 预置指令 `/metadata` | 同上 |
| `/搜索笔记` 搜索 | 移除 | 由笔记仓库模块提供搜索功能，不再重复 |
| `/plugin-demo` | 移除 | 无实际用途 |
| `PluginManager.runCommand()` | `QuickCommandStore.renderPrompt()` | 从"执行命令"变为"渲染 prompt" |
| `KikoApp` 接口 | 不再需要 | 快捷指令不依赖 KikoApp 抽象 |

### 8.1 预置指令的上下文变量

`/summarize` 和 `/metadata` 需要当前笔记内容作为输入。处理方式：

- 定义特殊变量 `{{__activeNoteContent__}}`（双下划线前缀表示系统变量）
- 执行时自动从 `selectedNotePath` 读取笔记内容填充
- 用户在模板中可使用 `{{__activeNoteContent__}}` 引用当前笔记

```typescript
// 预置指令定义示例
const summarizeCommand: QuickCommand = {
  id: 'builtin-summarize',
  name: '摘要笔记',
  trigger: 'summarize',
  description: '为当前选中的笔记生成摘要',
  promptTemplate: '请为以下笔记内容生成简要中文摘要和关键要点列表：\n\n{{__activeNoteContent__}}',
  variables: [
    {
      name: '__activeNoteContent__',
      description: '当前笔记内容（自动填充）',
      required: true,
    },
  ],
  enabled: true,
  isBuiltin: true,
  isPremium: false,
  order: 10,
  createdAt: '',
  updatedAt: '',
};
```

系统变量列表：

| 变量名 | 说明 | 来源 |
|--------|------|------|
| `__activeNoteContent__` | 当前选中笔记内容 | `window.electron.vault.readNote()` |
| `__activeNoteTitle__` | 当前选中笔记标题 | `selectedNotePath` |
| `__currentDate__` | 当前日期 | `new Date().toLocaleDateString()` |
| `__currentModel__` | 当前使用模型 | `currentModel` |

---

## 九、风险与注意事项

| # | 风险 | 应对策略 |
|---|------|---------|
| 1 | trigger 冲突：用户自定义 trigger 与预置指令重复 | DB UNIQUE 约束 + 创建时校验 + 内置 trigger 保留列表 |
| 2 | prompt 注入：用户在模板中写入恶意内容 | 快捷指令仅影响自己的会话，不涉及跨用户风险；模板不执行代码 |
| 3 | 预置指令行为变化：`/summarize` 原来是插件直接调 LLM，现在变为发送 prompt | Agent 模式下效果等价；非 Agent 模式下走 chatOnce 调用 |
| 4 | 多变量输入体验差 | 采用结构化表单方案，每个变量独立输入框，变量数量上限 3 个 |
| 5 | 迁移兼容：已有用户 DB 中 plugins 表数据 | plugins 表保留不动（已有 ToolboxStore 使用），quick_commands 为新表，无迁移问题 |

---

## 十、实施建议

### 10.1 分阶段实施

| 阶段 | 内容 | 依赖 |
|------|------|------|
| **P1** | 创建 QuickCommandStore + DB 表 + 预置指令定义 + ChatWindow `/` 唤起改造（含结构化表单） | 无 |
| **P2** | 移除 plugins 模块 + 清理 ChatWindow 硬编码分支 | P1 |
| **P3** | 指令管理界面（新建/编辑/删除/启用禁用）+ 工具引用面板（IPC handler + UI 集成） | P1 |
| **P4** | Toolbox 集成（侧边栏入口 + 工具箱管理） | P1, P3 |

### 10.2 P1 核心改动最小集

P1 阶段只需以下改动即可让快捷指令跑起来：

1. 新增 `electron/db.ts` 中 `quick_commands` 表
2. 新增 `src/quick-commands/` 目录（types + store + builtin + parser）
3. 修改 `ChatWindow.vue` 的 `handleInput()` 和 `sendMessage()`
4. 内置 4 条指令立即可用

---

## 十一、总结

本方案用**快捷指令**替换现有 Plugins 模块，核心思路是：

1. **Plugin → Prompt Template**：从"编写代码插件"降维为"编写 prompt 模板"，用户可自扩展
2. **硬编码 → 动态加载**：`/` 建议列表和指令执行从 if-else 分支改为 Store 驱动
3. **融入 Toolbox**：复用现有的工具箱管理、启用/禁用、Premium 控制体系
4. **保留核心能力**：原有 3 个插件的功能通过预置指令保留，行为等价

改动范围可控，新增约 7 个文件，删除 5 个文件，修改 6 个文件，不影响现有 Toolbox 工具（memo、pomodoro 等）的运行。
