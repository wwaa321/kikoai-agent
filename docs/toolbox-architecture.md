# KikoAI Plus 扩展工具箱架构设计文档

> 版本: v1.0  
> 日期: 2026-05-28  
> 设计原则: 低侵入 · 松耦合 · 渐进增强

---

## 一、设计背景与目标

当前 KikoAI Plus 已具备聊天、Agent 模式、知识库、Obsidian 集成、人格配置等核心能力，但扩展工具（番茄时钟、TodoList、备忘录等）尚无统一的接入框架。本设计旨在建立一套**低侵入、松耦合**的扩展工具箱体系，使新工具可以像"插卡"一样接入系统，同时满足以下关键需求：

| # | 需求 | 核心关注点 |
|---|------|-----------|
| 1 | 启用状态控制 | 用户可自主开关工具，状态持久化 |
| 2 | 侧边栏管理 | 启用的工具自动注册图标与路由到侧边栏 |
| 3 | Agent 函数工具注册 | 启用的工具向 Agent 注册可调用函数，关闭则移除 |
| 4 | 系统通知 | 统一的通知服务，各工具可调用 |
| 5 | 高级用户功能 | 试用结束后工具箱功能不可用 |

---

## 二、现有架构分析

### 2.1 当前模块依赖关系

```
┌─────────────────────────────────────────────────────────┐
│                    Electron Main                        │
│  ┌──────┐ ┌──────┐ ┌──────────┐ ┌──────┐ ┌──────────┐  │
│  │ db   │ │ llm  │ │ history  │ │ kb   │ │ profile  │  │
│  └──┬───┘ └──┬───┘ └────┬─────┘ └──┬───┘ └────┬─────┘  │
│     │        │          │          │           │         │
│     └────────┴──────────┴──────────┴───────────┘         │
│                        │                                  │
│              ┌─────────┴─────────┐                       │
│              │   agent-tools.ts  │ ← 硬编码工具列表       │
│              └───────────────────┘                       │
└─────────────────────────────────────────────────────────┘
                         │ IPC
                         ▼
┌─────────────────────────────────────────────────────────┐
│                   Vue Renderer                           │
│  ┌──────┐ ┌──────────┐ ┌────────┐ ┌──────────────────┐ │
│  │ App  │→│ Sidebar  │→│ Router │ │  ChatWindow      │ │
│  └──┬───┘ └────┬─────┘ └────────┘ │  (Agent Mode)    │ │
│     │          │                   └──────┬───────────┘ │
│     ▼          ▼                          │              │
│  ┌──────┐  ┌──────────┐          ┌───────┴────────┐     │
│  │Store │  │ Settings │          │ plugins/       │     │
│  │(Pinia)│  │          │          │ runtime.ts     │     │
│  └──────┘  └──────────┘          └────────────────┘     │
└─────────────────────────────────────────────────────────┘
```

### 2.2 现有可复用资源

| 模块 | 位置 | 可复用点 |
|------|------|---------|
| `plugins/core.ts` | `src/plugins/` | `Plugin` 接口、`PluginContext`、`KikoApp` |
| `plugins/runtime.ts` | `src/plugins/` | `PluginManager` 命令注册机制 |
| `agent-tools.ts` | `electron/` | `AgentTool` 接口、工具定义格式 |
| `LicenseService.ts` | `src/services/` | 许可证状态检查（`isPremium`） |
| `store/user.ts` | `src/store/` | `useUserStore`（`licenseStatus`、`isPremium`） |
| `db.ts` | `electron/` | `plugins` 表已存在但未使用 |
| `Sidebar.vue` | `src/components/` | 菜单项渲染逻辑（当前硬编码） |
| `Settings.vue` | `src/components/` | Tab 页签式设置界面 |

### 2.3 现有痛点

1. **侧边栏菜单硬编码** — `menuItems` 在 `Sidebar.vue` 中写死，新增工具需手动修改
2. **Agent 工具硬编码** — `agentTools` 数组在 `agent-tools.ts` 中静态导出，无法动态增减
3. **无统一通知服务** — 各组件各自实现 `showNotification`，逻辑重复
4. **`plugins` 表闲置** — 数据库中已有 `plugins` 表但未被使用
5. **无工具启用/禁用控制** — 缺少用户侧的工具管理入口

---

## 三、架构设计

### 3.1 整体架构图

```
┌──────────────────────────────────────────────────────────────────┐
│                        Vue Renderer                              │
│                                                                  │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │              ToolboxStore (Pinia)                        │   │
│  │  ┌─────────────┐  ┌──────────────┐  ┌────────────────┐  │   │
│  │  │ ToolRegistry│  │ EnabledState │  │ AgentToolState │  │   │
│  │  │ (工具元数据) │  │ (启用/禁用)   │  │ (函数工具映射) │  │   │
│  │  └──────┬──────┘  └──────┬───────┘  └───────┬────────┘  │   │
│  │         │                │                   │           │   │
│  │         └────────────────┼───────────────────┘           │   │
│  │                          ▼                               │   │
│  │              ┌─────────────────────┐                     │   │
│  │              │  NotificationService│                     │   │
│  │              │  (统一通知服务)       │                     │   │
│  │              └─────────────────────┘                     │   │
│  └──────────────────────────────────────────────────────────┘   │
│                          │                                       │
│           ┌──────────────┼──────────────┐                      │
│           ▼              ▼              ▼                        │
│  ┌──────────────┐ ┌───────────┐ ┌──────────────┐               │
│  │  Sidebar      │ │  ToolBox  │ │  ChatWindow  │               │
│  │  (动态菜单)   │ │  Manager  │ │  (Agent工具)  │               │
│  └──────────────┘ └───────────┘ └──────────────┘               │
│                                                                  │
└──────────────────────────────────┬───────────────────────────────┘
                                   │ IPC
                                   ▼
┌──────────────────────────────────────────────────────────────────┐
│                      Electron Main                               │
│                                                                  │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │              DynamicAgentToolRegistry                     │   │
│  │  ┌────────────────┐  ┌─────────────────────────────┐     │   │
│  │  │ 核心工具(常驻)   │  │ 扩展工具(按启用状态动态注册) │     │   │
│  │  │ - current_time │  │ - memo_create               │     │   │
│  │  │ - search_note  │  │ - memo_delete               │     │   │
│  │  │ - ...          │  │ - todo_add / todo_list      │     │   │
│  │  └────────────────┘  └─────────────────────────────┘     │   │
│  └──────────────────────────────────────────────────────────┘   │
│                                                                  │
│  ┌──────────────────┐  ┌──────────────────────────────────┐     │
│  │  NotificationIPC │  │  ToolboxService (IPC Handlers)   │     │
│  │  (通知桥接)       │  │  - toolbox:get-tools             │     │
│  │                  │  │  - toolbox:toggle-tool            │     │
│  │                  │  │  - toolbox:get-agent-tools        │     │
│  └──────────────────┘  └──────────────────────────────────┘     │
│                                                                  │
└──────────────────────────────────────────────────────────────────┘
```

### 3.2 核心概念定义

#### ToolDefinition — 工具元数据

```typescript
// src/toolbox/types.ts

/** 工具唯一标识 */
export type ToolId = string;

/** 工具分类 */
export type ToolCategory = 'productivity' | 'reminder' | 'note' | 'social' | 'other';

/** 侧边栏图标渲染信息 */
export interface SidebarEntry {
  id: ToolId;
  icon: string;           // lucide icon name，如 'Clock'、'ListTodo'、'StickyNote'
  label: string;          // 显示名称，如 '番茄时钟'
  order: number;          // 排序权重，越小越靠前
  badge?: string | number; // 可选角标，如未读数量
  component?: string;      // 对应的 Vue 组件路径（动态导入用）
}

/** Agent 函数工具定义（与现有 AgentTool.definition 格式对齐） */
export interface AgentFunctionDef {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, any>;
  };
}

/** 工具完整定义 */
export interface ToolDefinition {
  id: ToolId;
  name: string;                              // 工具名称
  description: string;                        // 工具描述
  category: ToolCategory;                     // 分类
  version: string;                            // 版本号
  isPremium: boolean;                         // 是否为高级功能
  sidebar: SidebarEntry | null;               // 侧边栏入口（null 表示无侧边栏图标）
  agentFunctions: AgentFunctionDef[];          // 提供给 Agent 的函数工具列表
  agentHandlers: Record<string, Function>;    // 函数名 → 执行函数的映射
  onEnable?: () => void | Promise<void>;      // 启用回调
  onDisable?: () => void | Promise<void>;     // 禁用回调
}
```

#### ToolState — 工具运行时状态

```typescript
// src/toolbox/types.ts

export interface ToolState {
  id: ToolId;
  enabled: boolean;         // 是否启用
  available: boolean;       // 是否可用（受许可证控制）
}
```

---

## 四、模块详细设计

### 4.1 ToolboxStore — 工具箱状态管理（渲染进程）

**文件**: `src/toolbox/ToolboxStore.ts`

**职责**: 管理所有已注册工具的元数据、启用状态、侧边栏入口、Agent 函数映射。

```typescript
// src/toolbox/ToolboxStore.ts

import { defineStore } from 'pinia';
import { useUserStore } from '../store/user';
import type { ToolDefinition, ToolId, ToolState, SidebarEntry, AgentFunctionDef } from './types';

export const useToolboxStore = defineStore('toolbox', {
  state: () => ({
    /** 所有已注册的工具定义 */
    registry: new Map<ToolId, ToolDefinition>(),
    /** 工具启用状态（持久化到 DB） */
    enabledMap: new Map<ToolId, boolean>(),
    /** 是否已完成初始化 */
    initialized: false,
  }),

  getters: {
    /** 获取所有已注册工具列表 */
    allTools(state): ToolDefinition[] {
      return Array.from(state.registry.values());
    },

    /** 获取已启用的工具列表（同时受许可证控制） */
    enabledTools(): ToolDefinition[] {
      const userStore = useUserStore();
      return this.allTools.filter(tool => {
        if (!this.enabledMap.get(tool.id)) return false;
        if (tool.isPremium && !userStore.isPremium) return false;
        return true;
      });
    },

    /** 获取侧边栏入口列表（已启用且有侧边栏配置的工具） */
    sidebarEntries(): SidebarEntry[] {
      return this.enabledTools
        .filter(tool => tool.sidebar !== null)
        .map(tool => tool.sidebar!)
        .sort((a, b) => a.order - b.order);
    },

    /** 获取当前可用的 Agent 函数工具列表 */
    agentFunctionDefs(): AgentFunctionDef[] {
      return this.enabledTools.flatMap(tool => tool.agentFunctions);
    },

    /** 获取工具状态列表（用于管理界面） */
    toolStates(): ToolState[] {
      const userStore = useUserStore();
      return this.allTools.map(tool => ({
        id: tool.id,
        enabled: this.enabledMap.get(tool.id) ?? false,
        available: !(tool.isPremium && !userStore.isPremium),
      }));
    },
  },

  actions: {
    /** 注册一个工具 */
    registerTool(tool: ToolDefinition) {
      this.registry.set(tool.id, tool);
    },

    /** 批量注册工具 */
    registerTools(tools: ToolDefinition[]) {
      tools.forEach(t => this.registerTool(t));
    },

    /** 从 DB 加载启用状态 */
    async loadEnabledStates() {
      try {
        const rows = await window.electron.db.query(
          'SELECT id, enabled FROM plugins'
        );
        for (const row of rows) {
          this.enabledMap.set(row.id, !!row.enabled);
        }
      } catch (e) {
        console.error('[ToolboxStore] Failed to load enabled states:', e);
      }
      this.initialized = true;
    },

    /** 切换工具启用状态 */
    async toggleTool(id: ToolId, enabled?: boolean) {
      const tool = this.registry.get(id);
      if (!tool) return;

      const newState = enabled ?? !this.enabledMap.get(id);

      // 许可证检查
      if (newState && tool.isPremium) {
        const userStore = useUserStore();
        if (!userStore.isPremium) {
          return { success: false, reason: 'premium_required' };
        }
      }

      // 执行回调
      try {
        if (newState && tool.onEnable) {
          await tool.onEnable();
        }
        if (!newState && tool.onDisable) {
          await tool.onDisable();
        }
      } catch (e) {
        console.error(`[ToolboxStore] Tool ${id} callback error:`, e);
        return { success: false, reason: 'callback_error' };
      }

      // 更新状态
      this.enabledMap.set(id, newState);

      // 持久化到 DB
      try {
        await window.electron.db.query(
          `INSERT INTO plugins (id, enabled, version, settings, installed_at)
           VALUES (?, ?, '', '{}', ?)
           ON CONFLICT(id) DO UPDATE SET enabled = ?`,
          [id, newState ? 1 : 0, new Date().toISOString(), newState ? 1 : 0]
        );
      } catch (e) {
        console.error('[ToolboxStore] Failed to persist state:', e);
      }

      // 通知主进程更新 Agent 工具列表
      await window.electron.toolbox.syncAgentTools(
        this.agentFunctionDefs.map(f => f.function.name)
      );

      return { success: true };
    },

    /** 获取指定工具的 Agent 函数执行器 */
    getAgentHandler(functionName: string): Function | null {
      for (const tool of this.enabledTools) {
        if (tool.agentHandlers[functionName]) {
          return tool.agentHandlers[functionName];
        }
      }
      return null;
    },
  },
});
```

### 4.2 NotificationService — 统一通知服务

**文件**: `src/services/NotificationService.ts`

**设计理念**: 替代各组件中分散的 `showNotification` 实现，提供全局单例服务，支持多种通知类型和来源标记。

```typescript
// src/services/NotificationService.ts

export type NotificationType = 'success' | 'error' | 'info' | 'warning';

export interface NotificationOptions {
  type: NotificationType;
  message: string;
  duration?: number;        // 显示时长（ms），默认 3000
  source?: string;          // 来源工具 ID，用于追踪
  action?: {                // 可选操作按钮
    label: string;
    handler: () => void;
  };
}

/** 通知事件回调类型 */
export type NotificationHandler = (notification: NotificationOptions) => void;

/**
 * 统一通知服务
 * 
 * 职责：
 * 1. 接收来自各工具/模块的通知请求
 * 2. 分发给 UI 层展示
 * 3. 支持主进程通过 IPC 发送通知
 */
class NotificationServiceImpl {
  private handlers: NotificationHandler[] = [];
  private history: NotificationOptions[] = [];
  private maxHistory = 50;

  /** 注册通知展示处理器（由 App 层调用） */
  registerHandler(handler: NotificationHandler) {
    this.handlers.push(handler);
  }

  /** 移除通知展示处理器 */
  removeHandler(handler: NotificationHandler) {
    this.handlers = this.handlers.filter(h => h !== handler);
  }

  /** 发送通知 */
  notify(options: NotificationOptions) {
    const enriched: NotificationOptions = {
      duration: 3000,
      ...options,
    };

    // 记录历史
    this.history.unshift(enriched);
    if (this.history.length > this.maxHistory) {
      this.history.pop();
    }

    // 分发给所有处理器
    this.handlers.forEach(handler => {
      try {
        handler(enriched);
      } catch (e) {
        console.error('[NotificationService] Handler error:', e);
      }
    });
  }

  /** 快捷方法 */
  success(message: string, source?: string) {
    this.notify({ type: 'success', message, source });
  }

  error(message: string, source?: string) {
    this.notify({ type: 'error', message, source });
  }

  info(message: string, source?: string) {
    this.notify({ type: 'info', message, source });
  }

  warning(message: string, source?: string) {
    this.notify({ type: 'warning', message, source });
  }

  /** 获取通知历史 */
  getHistory(): NotificationOptions[] {
    return [...this.history];
  }
}

/** 全局单例 */
export const NotificationService = new NotificationServiceImpl();
```

**UI 层集成** — 在 `App.vue` 中注册全局通知组件：

```typescript
// App.vue 中集成示例
import { NotificationService } from './services/NotificationService';

onMounted(() => {
  NotificationService.registerHandler((notification) => {
    // 更新全局通知 UI 状态
    globalToast.value = notification;
    // 自动消失
    setTimeout(() => { globalToast.value = null; }, notification.duration || 3000);
  });
});
```

### 4.3 DynamicAgentToolRegistry — 动态 Agent 工具注册（主进程）

**文件**: `electron/toolbox-service.ts`

**职责**: 在主进程侧维护动态的 Agent 工具列表，根据渲染进程同步的启用状态动态增减可用工具。

```typescript
// electron/toolbox-service.ts

import { ipcMain } from 'electron';
import sqlite3 from 'sqlite3';
import { AgentTool } from './agent-tools';

/**
 * 动态 Agent 工具注册表
 * 
 * 核心思路：
 * - 核心工具（current_time, search_note 等）始终可用
 * - 扩展工具（memo, todo, pomodoro 等）根据启用状态动态注册/移除
 * - 渲染进程通过 IPC 同步当前启用的工具函数名列表
 */
class DynamicAgentToolRegistry {
  /** 核心工具（始终可用） */
  private coreTools: Map<string, AgentTool> = new Map();

  /** 扩展工具（按启用状态动态加载） */
  private extensionTools: Map<string, AgentTool> = new Map();

  /** 当前已启用的扩展工具函数名集合 */
  private enabledFunctionNames: Set<string> = new Set();

  /** 注册核心工具 */
  registerCoreTool(tool: AgentTool) {
    const name = tool.definition.function.name;
    this.coreTools.set(name, tool);
  }

  /** 注册扩展工具 */
  registerExtensionTool(tool: AgentTool) {
    const name = tool.definition.function.name;
    this.extensionTools.set(name, tool);
  }

  /** 同步启用状态（由渲染进程调用） */
  syncEnabledFunctions(functionNames: string[]) {
    this.enabledFunctionNames = new Set(functionNames);
  }

  /** 获取当前所有可用的 Agent 工具列表 */
  getAvailableTools(): AgentTool[] {
    const tools: AgentTool[] = [];

    // 核心工具始终包含
    for (const tool of this.coreTools.values()) {
      tools.push(tool);
    }

    // 扩展工具按启用状态过滤
    for (const [name, tool] of this.extensionTools) {
      if (this.enabledFunctionNames.has(name)) {
        tools.push(tool);
      }
    }

    return tools;
  }

  /** 获取当前可用的工具定义列表（用于 LLM API 调用） */
  getAvailableToolDefinitions() {
    return this.getAvailableTools().map(t => t.definition);
  }

  /** 根据函数名查找并执行工具 */
  async executeTool(functionName: string, args: any, db: sqlite3.Database): Promise<string | null> {
    // 先查核心工具
    const coreTool = this.coreTools.get(functionName);
    if (coreTool) {
      return coreTool.execute(args, db);
    }

    // 再查已启用的扩展工具
    if (this.enabledFunctionNames.has(functionName)) {
      const extTool = this.extensionTools.get(functionName);
      if (extTool) {
        return extTool.execute(args, db);
      }
    }

    return null; // 未找到或不启用
  }
}

/** 全局单例 */
export const dynamicToolRegistry = new DynamicAgentToolRegistry();

/**
 * 初始化工具箱 IPC 服务
 */
export function initToolboxService(db: sqlite3.Database) {
  // 渲染进程同步启用的工具函数名列表
  ipcMain.handle('toolbox:sync-agent-tools', (_event, functionNames: string[]) => {
    dynamicToolRegistry.syncEnabledFunctions(functionNames);
    return { success: true };
  });

  // 渲染进程获取所有已注册的工具信息
  ipcMain.handle('toolbox:get-registered-tools', () => {
    const allTools: any[] = [];
    for (const [name, tool] of dynamicToolRegistry.extensionTools) {
      allTools.push({
        functionName: name,
        description: tool.definition.function.description,
        isCore: false,
      });
    }
    for (const [name, tool] of dynamicToolRegistry.coreTools) {
      allTools.push({
        functionName: name,
        description: tool.definition.function.description,
        isCore: true,
      });
    }
    return allTools;
  });
}
```

**对 `llm.ts` 的最小改动** — 在 `runAgentLoop` 中替换硬编码的 `agentTools`：

```typescript
// electron/llm.ts 中的改动点（仅展示关键变更）

// 改动前：
// const toolDefinitions = agentTools.map(tool => tool.definition);
// const tool = agentTools.find(t => t.definition.function.name === toolName);

// 改动后：
import { dynamicToolRegistry } from './toolbox-service';

// 在 runAgentLoop 中：
const toolDefinitions = dynamicToolRegistry.getAvailableToolDefinitions();

// 在工具执行时：
const result = await dynamicToolRegistry.executeTool(toolName, args, this.db);
if (result === null) {
  result = `未知工具或工具未启用: ${toolName}`;
}
```

### 4.4 Sidebar 动态化改造

**设计思路**: 将 `Sidebar.vue` 中硬编码的 `menuItems` 改为从 `ToolboxStore` 动态获取，保持核心菜单项（chat, history, memory, knowledge, settings, user）不变，扩展工具的侧边栏入口插入到核心菜单与底部主题切换之间。

```typescript
// src/components/Sidebar.vue 改造要点

import { useToolboxStore } from '../toolbox/ToolboxStore';

const toolboxStore = useToolboxStore();

// 核心菜单项（保持不变）
const coreMenuItems = computed<MenuItem[]>(() => [
  { id: 'chat', icon: MessageSquare, label: '聊天' },
  { id: 'history', icon: History, label: '历史' },
  { id: 'memory', icon: Brain, label: '记忆' },
  { id: 'knowledge', icon: BookOpen, label: '知识' },
  { id: 'settings', icon: Settings, label: '设置' },
  { id: 'user', icon: userStore.isPremium ? Crown : User, label: userStore.isPremium ? 'Premium' : 'Activate' },
]);

// 扩展工具菜单项（从 ToolboxStore 动态获取）
const extensionMenuItems = computed<MenuItem[]>(() => {
  return toolboxStore.sidebarEntries.map(entry => ({
    id: entry.id,
    icon: getIconComponent(entry.icon),  // 根据名称获取 lucide 图标组件
    label: entry.label,
    badge: entry.badge,
  }));
});

// 合并后的完整菜单
const menuItems = computed<MenuItem[]>(() => [
  ...coreMenuItems.value,
  ...extensionMenuItems.value,
]);
```

**图标解析辅助函数**:

```typescript
// src/toolbox/icon-resolver.ts

import {
  Clock, ListTodo, StickyNote, Bell, Calendar,
  Timer, CheckSquare, FileText, Bookmark,
  // ... 按需导入 lucide 图标
} from 'lucide-vue-next';
import type { Component } from 'vue';

const ICON_MAP: Record<string, Component> = {
  Clock,
  ListTodo,
  StickyNote,
  Bell,
  Calendar,
  Timer,
  CheckSquare,
  FileText,
  Bookmark,
};

/** 根据图标名称获取组件，找不到则回退到默认图标 */
export function resolveIcon(name: string, fallback: Component = FileText): Component {
  return ICON_MAP[name] || fallback;
}
```

### 4.5 ToolboxManager — 工具管理界面

**文件**: `src/components/ToolboxManager.vue`

**职责**: 在设置页面中新增一个 Tab，展示所有已注册工具的启用/禁用状态，供用户控制。

**界面设计要点**:

```
┌─────────────────────────────────────────┐
│  设置                                   │
│  ┌──────┐ ┌──────┐ ┌──────┐ ┌──────┐  │
│  │人格  │ │模型  │ │Obsid │ │知识库│  │
│  └──────┘ └──────┘ └──────┘ └──────┘  │
│  ┌──────────────────────────────────┐   │
│  │工具箱          ← 新增 Tab         │   │
│  └──────────────────────────────────┘   │
│                                         │
│  ┌─────────────────────────────────────┐│
│  │ 🍅 番茄时钟           [开关]       ││
│  │    专注计时与休息提醒               ││
│  │    👑 高级功能                      ││
│  ├─────────────────────────────────────┤│
│  │ ✅ 待办清单           [开关]       ││
│  │    任务管理与追踪                   ││
│  │    👑 高级功能                      ││
│  ├─────────────────────────────────────┤│
│  │ 📝 备忘录             [开关]       ││
│  │    快速记录与提醒                   ││
│  │    👑 高级功能                      ││
│  └─────────────────────────────────────┘│
└─────────────────────────────────────────┘
```

**关键交互逻辑**:

```typescript
// 当用户点击开关时
async function handleToggle(toolId: string) {
  const tool = toolboxStore.registry.get(toolId);
  if (!tool) return;

  // 许可证检查
  if (tool.isPremium && !userStore.isPremium) {
    showActivationModal.value = true;  // 弹出激活弹窗
    return;
  }

  const result = await toolboxStore.toggleTool(toolId);
  if (!result.success && result.reason === 'premium_required') {
    showActivationModal.value = true;
  }
}
```

### 4.6 App.vue 路由动态化

**设计思路**: 在 `App.vue` 的 `handleMenuChange` 中，当 `id` 匹配到扩展工具时，动态加载对应的 Vue 组件。

```typescript
// App.vue 改造要点

import { useToolboxStore } from './toolbox/ToolboxStore';
import { defineAsyncComponent } from 'vue';

const toolboxStore = useToolboxStore();

// 扩展工具的动态组件缓存
const extensionComponents = ref<Record<string, any>>({});

// 在 onMounted 中预加载已启用工具的组件
watch(() => toolboxStore.sidebarEntries, (entries) => {
  for (const entry of entries) {
    if (entry.component && !extensionComponents.value[entry.id]) {
      extensionComponents.value[entry.id] = defineAsyncComponent(
        () => import(`../tools/${entry.id}/${entry.component}.vue`)
      );
    }
  }
}, { immediate: true });

// 在 template 中渲染扩展工具页面
// <component 
//   v-if="toolboxStore.sidebarEntries.some(e => e.id === activePage)"
//   :is="extensionComponents[activePage]" 
// />
```

---

## 五、工具开发规范

### 5.1 工具目录结构

每个扩展工具遵循统一的目录结构：

```
src/tools/
├── pomodoro/                    # 番茄时钟
│   ├── index.ts                 # ToolDefinition 导出
│   ├── PomodoroView.vue         # UI 组件
│   └── agent-handlers.ts        # Agent 函数执行器
├── todolist/
│   ├── index.ts
│   ├── TodolistView.vue
│   └── agent-handlers.ts
└── memo/
    ├── index.ts
    ├── MemoView.vue
    └── agent-handlers.ts
```

### 5.2 工具注册示例 — 备忘录

```typescript
// src/tools/memo/index.ts

import type { ToolDefinition } from '../../toolbox/types';
import { agentHandlers } from './agent-handlers';

export const memoTool: ToolDefinition = {
  id: 'memo',
  name: '备忘录',
  description: '快速记录备忘信息，支持 Agent 模式下创建和删除备忘',
  category: 'reminder',
  version: '1.0.0',
  isPremium: true,

  sidebar: {
    id: 'memo',
    icon: 'StickyNote',
    label: '备忘录',
    order: 100,
    component: 'MemoView',
  },

  agentFunctions: [
    {
      type: 'function',
      function: {
        name: 'memo_create',
        description: '创建一条备忘录',
        parameters: {
          type: 'object',
          properties: {
            title: { type: 'string', description: '备忘录标题' },
            content: { type: 'string', description: '备忘录内容' },
            remind_at: { type: 'string', description: '提醒时间（ISO 格式，可选）' },
          },
          required: ['title', 'content'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'memo_delete',
        description: '删除一条备忘录',
        parameters: {
          type: 'object',
          properties: {
            memo_id: { type: 'string', description: '备忘录 ID' },
          },
          required: ['memo_id'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'memo_list',
        description: '列出所有备忘录',
        parameters: {
          type: 'object',
          properties: {},
        },
      },
    },
  ],

  agentHandlers,

  onEnable: async () => {
    console.log('[Memo] Tool enabled');
  },

  onDisable: async () => {
    console.log('[Memo] Tool disabled');
  },
};
```

```typescript
// src/tools/memo/agent-handlers.ts

export const agentHandlers: Record<string, Function> = {
  memo_create: async (args: any) => {
    const { title, content, remind_at } = args;
    const id = crypto.randomUUID();
    await window.electron.db.query(
      `INSERT INTO memos (id, title, content, remind_at, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      [id, title, content, remind_at || null, new Date().toISOString()]
    );
    return `已创建备忘录: ${title}`;
  },

  memo_delete: async (args: any) => {
    const { memo_id } = args;
    await window.electron.db.query('DELETE FROM memos WHERE id = ?', [memo_id]);
    return `已删除备忘录: ${memo_id}`;
  },

  memo_list: async () => {
    const rows = await window.electron.db.query(
      'SELECT id, title, content, remind_at FROM memos ORDER BY created_at DESC'
    );
    if (rows.length === 0) return '当前没有备忘录';
    return rows.map((r: any, i: number) => `${i + 1}. [${r.id}] ${r.title}: ${r.content}`).join('\n');
  },
};
```

### 5.3 工具注册入口

在应用启动时统一注册所有工具：

```typescript
// src/toolbox/register.ts

import { useToolboxStore } from './ToolboxStore';
import { memoTool } from '../tools/memo';
import { pomodoroTool } from '../tools/pomodoro';
import { todolistTool } from '../tools/todolist';

export function registerAllTools() {
  const store = useToolboxStore();
  store.registerTools([
    memoTool,
    pomodoroTool,
    todolistTool,
    // 后续新增工具在此处注册
  ]);
}
```

在 `main.ts` 中调用：

```typescript
// src/main.ts 改动

import { registerAllTools } from './toolbox/register';

const pinia = createPinia();
const app = createApp(App);
app.use(pinia);

// 注册所有扩展工具
registerAllTools();

app.mount('#app');
```

---

## 六、主进程扩展工具注册

### 6.1 扩展工具的 Agent 执行器

扩展工具的 Agent 函数需要在主进程中也有对应的执行器，因为 Agent Loop 运行在主进程。

**文件**: `electron/extension-tools/memo.ts`

```typescript
// electron/extension-tools/memo.ts

import type { AgentTool } from '../agent-tools';

const memoCreateTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'memo_create',
      description: '创建一条备忘录',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: '备忘录标题' },
          content: { type: 'string', description: '备忘录内容' },
          remind_at: { type: 'string', description: '提醒时间（ISO 格式，可选）' },
        },
        required: ['title', 'content'],
      },
    },
  },
  execute: async (args, db) => {
    try {
      const id = crypto.randomUUID();
      await new Promise((resolve, reject) => {
        db.run(
          `INSERT INTO memos (id, title, content, remind_at, created_at) VALUES (?, ?, ?, ?, ?)`,
          [id, args.title, args.content, args.remind_at || null, new Date().toISOString()],
          (err) => err ? reject(err) : resolve(true)
        );
      });
      return `已创建备忘录: ${args.title}`;
    } catch (e: any) {
      return `创建备忘录失败: ${e.message}`;
    }
  },
};

// memo_delete, memo_list 类似...

export const memoAgentTools: AgentTool[] = [
  memoCreateTool,
  // memoDeleteTool,
  // memoListTool,
];
```

### 6.2 主进程工具注册入口

```typescript
// electron/extension-tools/index.ts

import { dynamicToolRegistry } from '../toolbox-service';
import { memoAgentTools } from './memo';
// import { pomodoroAgentTools } from './pomodoro';
// import { todolistAgentTools } from './todolist';

export function registerExtensionTools() {
  // 注册备忘录扩展工具
  memoAgentTools.forEach(tool => {
    dynamicToolRegistry.registerExtensionTool(tool);
  });

  // 后续新增工具在此处注册
}
```

在 `main.ts` 中调用：

```typescript
// electron/main.ts 改动

import { initToolboxService, dynamicToolRegistry } from './toolbox-service';
import { registerExtensionTools } from './extension-tools';

app.whenReady().then(() => {
  const db = initDB();
  initLLM(db);
  initHistory(db);
  initKnowledgeBase(db);
  initProfile(db);
  registerObsidianCLIHandlers();

  // 初始化工具箱服务
  initToolboxService(db);
  // 注册扩展工具的 Agent 执行器
  registerExtensionTools();

  createWindow();
});
```

---

## 七、数据库扩展

### 7.1 新增表结构

在 `db.ts` 的 `schema` 中追加以下表：

```sql
-- 备忘录表
CREATE TABLE IF NOT EXISTS memos (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  content TEXT,
  remind_at TEXT,
  is_done INTEGER DEFAULT 0,
  created_at TEXT,
  updated_at TEXT
);

-- 待办清单表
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

-- 番茄时钟记录表
CREATE TABLE IF NOT EXISTS pomodoro_records (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL DEFAULT 'work',
  duration INTEGER NOT NULL DEFAULT 25,
  started_at TEXT,
  ended_at TEXT,
  is_completed INTEGER DEFAULT 0,
  note TEXT,
  created_at TEXT
);

-- 通知记录表（用于系统通知服务持久化）
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL DEFAULT 'info',
  message TEXT NOT NULL,
  source TEXT,
  is_read INTEGER DEFAULT 0,
  created_at TEXT
);
```

### 7.2 plugins 表复用

现有的 `plugins` 表结构已满足需求：

```sql
-- 已有表，无需修改
CREATE TABLE IF NOT EXISTS plugins (
  id TEXT PRIMARY KEY,       -- 工具 ID，如 'memo', 'pomodoro'
  version TEXT,              -- 工具版本号
  enabled INTEGER,          -- 是否启用 (0/1)
  settings TEXT,             -- 工具专属设置 (JSON)
  installed_at TEXT          -- 安装时间
);
```

---

## 八、IPC 通道扩展

在 `preload.ts` 中新增工具箱相关的 IPC 通道：

```typescript
// preload.ts 新增

contextBridge.exposeInMainWorld('electron', {
  // ... 现有 API 保持不变

  toolbox: {
    /** 同步当前启用的 Agent 工具函数名列表到主进程 */
    syncAgentTools: (functionNames: string[]) =>
      ipcRenderer.invoke('toolbox:sync-agent-tools', functionNames),

    /** 获取所有已注册的工具信息 */
    getRegisteredTools: () =>
      ipcRenderer.invoke('toolbox:get-registered-tools'),
  },

  // 扩展工具的专用 IPC（按需添加）
  memo: {
    create: (title: string, content: string, remindAt?: string) =>
      ipcRenderer.invoke('memo-create', { title, content, remindAt }),
    delete: (id: string) =>
      ipcRenderer.invoke('memo-delete', { id }),
    list: () =>
      ipcRenderer.invoke('memo-list'),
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
  },

  pomodoro: {
    start: (duration?: number, type?: string) =>
      ipcRenderer.invoke('pomodoro-start', { duration, type }),
    stop: () =>
      ipcRenderer.invoke('pomodoro-stop'),
    getStatus: () =>
      ipcRenderer.invoke('pomodoro-status'),
  },
});
```

---

## 九、许可证与高级功能控制

### 9.1 控制流程

```
用户点击启用工具
       │
       ▼
  工具是否标记为 isPremium?
       │
    是 │          否 → 直接启用
       ▼
  userStore.isPremium?
       │
    是 → 启用工具     否 → 弹出 ActivationModal
       │
       ▼
  许可证是否过期?
       │
    是 → 禁用所有 isPremium 工具，侧边栏移除
       否 → 正常使用
```

### 9.2 许可证过期联动

在 `useUserStore` 的 `checkStatus` 中增加工具箱联动：

```typescript
// store/user.ts 改动要点

async checkStatus() {
  this.isLoading = true;
  try {
    const info = await LicenseService.checkLicense();
    this.licenseStatus = info.status;
    this.daysRemaining = info.daysRemaining;
    this.isPremium = info.isPremium;

    // 许可证状态变更时，通知工具箱刷新
    if (!info.isPremium) {
      const { useToolboxStore } = await import('../toolbox/ToolboxStore');
      const toolboxStore = useToolboxStore();
      // 禁用所有高级工具
      for (const tool of toolboxStore.allTools) {
        if (tool.isPremium && toolboxStore.enabledMap.get(tool.id)) {
          await toolboxStore.toggleTool(tool.id, false);
        }
      }
    }
  } catch (e) {
    console.error('Failed to check license status', e);
  } finally {
    this.isLoading = false;
  }
}
```

---

## 十、改造影响评估

### 10.1 需修改的现有文件

| 文件 | 改动范围 | 改动说明 |
|------|---------|---------|
| `electron/llm.ts` | 小 | `runAgentLoop` 中将 `agentTools` 替换为 `dynamicToolRegistry` |
| `electron/main.ts` | 小 | 新增 `initToolboxService` 和 `registerExtensionTools` 调用 |
| `electron/db.ts` | 小 | schema 中追加扩展工具相关表 |
| `electron/preload.ts` | 中 | 新增 `toolbox`、`memo`、`todo`、`pomodoro` IPC 通道 |
| `src/main.ts` | 小 | 新增 `registerAllTools()` 调用 |
| `src/App.vue` | 中 | 新增扩展工具组件动态加载逻辑 |
| `src/components/Sidebar.vue` | 中 | `menuItems` 改为动态获取，增加扩展工具区域 |
| `src/components/Settings.vue` | 小 | 新增"工具箱"Tab |
| `src/store/user.ts` | 小 | `checkStatus` 中增加工具箱联动 |

### 10.2 新增文件

| 文件 | 说明 |
|------|------|
| `src/toolbox/types.ts` | 工具箱类型定义 |
| `src/toolbox/ToolboxStore.ts` | 工具箱 Pinia Store |
| `src/toolbox/register.ts` | 工具统一注册入口 |
| `src/toolbox/icon-resolver.ts` | 图标名称到组件的映射 |
| `src/services/NotificationService.ts` | 统一通知服务 |
| `src/tools/memo/index.ts` | 备忘录工具定义 |
| `src/tools/memo/MemoView.vue` | 备忘录 UI 组件 |
| `src/tools/memo/agent-handlers.ts` | 备忘录 Agent 函数（渲染进程侧） |
| `src/tools/pomodoro/...` | 番茄时钟（同上结构） |
| `src/tools/todolist/...` | 待办清单（同上结构） |
| `src/components/ToolboxManager.vue` | 工具箱管理界面 |
| `electron/toolbox-service.ts` | 主进程动态工具注册表 |
| `electron/extension-tools/memo.ts` | 备忘录 Agent 执行器（主进程侧） |
| `electron/extension-tools/index.ts` | 扩展工具注册入口 |

### 10.3 不受影响的模块

- `electron/history.ts` — 无需改动
- `electron/knowledge-base.ts` — 无需改动
- `electron/profile.ts` — 无需改动
- `electron/obsidian-cli.ts` — 无需改动
- `src/plugins/` — 现有插件系统保持不变，工具箱是并行的新体系
- `src/components/ChatWindow.vue` — Agent 模式的 UI 逻辑无需改动（工具列表由主进程动态控制）
- `src/components/HistoryView.vue` — 无需改动
- `src/components/MemoryView.vue` — 无需改动
- `src/components/KnowledgeView.vue` — 无需改动

---

## 十一、实施路线图

### Phase 1: 基础框架搭建

1. 创建 `src/toolbox/types.ts` — 类型定义
2. 创建 `src/toolbox/ToolboxStore.ts` — 状态管理
3. 创建 `src/services/NotificationService.ts` — 通知服务
4. 创建 `electron/toolbox-service.ts` — 主进程动态注册
5. 改造 `electron/llm.ts` — 接入动态工具注册表
6. 改造 `electron/preload.ts` — 新增 IPC 通道
7. 改造 `electron/db.ts` — 新增表结构

### Phase 2: UI 层集成

1. 改造 `Sidebar.vue` — 动态菜单
2. 改造 `App.vue` — 扩展工具路由
3. 创建 `ToolboxManager.vue` — 工具管理界面
4. 改造 `Settings.vue` — 新增工具箱 Tab

### Phase 3: 首批工具实现

1. 实现备忘录工具
2. 实现番茄时钟工具
3. 实现待办清单工具

### Phase 4: 许可证联动与测试

1. 改造 `store/user.ts` — 许可证过期联动
2. 端到端测试
3. 边界场景测试（试用期过期、网络异常等）

---

## 十二、设计决策记录

| 决策 | 选择 | 理由 |
|------|------|------|
| 工具定义放在渲染进程还是主进程？ | 渲染进程 | UI 元数据（图标、组件路径）仅在渲染进程有意义 |
| Agent 执行器放在渲染进程还是主进程？ | 主进程 | Agent Loop 运行在主进程，工具执行需要 DB 访问 |
| 工具启用状态持久化方式？ | SQLite `plugins` 表 | 已有表结构，复用现有基础设施 |
| 侧边栏改造方式？ | 合并核心+扩展菜单 | 最小改动，不破坏现有布局 |
| 通知服务设计方式？ | 全局单例 + Handler 模式 | 松耦合，UI 层可自由选择展示方式 |
| 扩展工具与现有 Plugin 系统的关系？ | 并行独立 | 现有 Plugin 是 Obsidian 侧功能扩展，Toolbox 是用户侧功能扩展，职责不同 |
| 动态组件加载方式？ | `defineAsyncComponent` | Vue 3 原生支持，按需加载减少首屏体积 |
