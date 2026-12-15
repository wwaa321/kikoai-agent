import { defineStore } from 'pinia';
import type { ToolDefinition, ToolId, ToolState, SidebarEntry, AgentFunctionDef } from './types';

export const useToolboxStore = defineStore('toolbox', {
  state: () => ({
    registry: new Map<ToolId, ToolDefinition>(),
    enabledMap: new Map<ToolId, boolean>(),
    initialized: false,
  }),

  getters: {
    allTools(state): ToolDefinition[] {
      return Array.from(state.registry.values());
    },

    enabledTools(): ToolDefinition[] {
      return this.allTools.filter(tool => {
        if (!this.enabledMap.get(tool.id)) return false;
        return true;
      });
    },

    sidebarEntries(): SidebarEntry[] {
      return this.enabledTools
        .filter(tool => tool.sidebar !== null)
        .map(tool => tool.sidebar!)
        .sort((a, b) => a.order - b.order);
    },

    agentFunctionDefs(): AgentFunctionDef[] {
      // agentFunctions 为可选字段（纯界面型工具无 Agent 能力），需判空
      return this.enabledTools.flatMap(tool => tool.agentFunctions ?? []);
    },

    toolStates(): ToolState[] {
      return this.allTools.map(tool => ({
        id: tool.id,
        enabled: this.enabledMap.get(tool.id) ?? false,
        // 开源版无授权概念：所有已注册工具均可用（isPremium 仅作能力分级元数据）
        available: true,
      }));
    },
  },

  actions: {
    registerTool(tool: ToolDefinition) {
      this.registry.set(tool.id, tool);
    },

    registerTools(tools: ToolDefinition[]) {
      tools.forEach(t => this.registerTool(t));
    },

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

      try {
        await window.electron.toolbox.syncAgentTools(
          this.agentFunctionDefs.map(f => f.function.name)
        );
      } catch (e) {
        console.error('[ToolboxStore] Failed to sync agent tools on load:', e);
      }
    },

    async toggleTool(id: ToolId, enabled?: boolean): Promise<{ success: boolean; reason?: string }> {
      const tool = this.registry.get(id);
      if (!tool) return { success: false, reason: 'not_found' };

      const newState = enabled ?? !this.enabledMap.get(id);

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

      this.enabledMap.set(id, newState);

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

      try {
        await window.electron.toolbox.syncAgentTools(
          this.agentFunctionDefs.map(f => f.function.name)
        );
      } catch (e) {
        console.error('[ToolboxStore] Failed to sync agent tools:', e);
      }

      return { success: true };
    },

    getAgentHandler(functionName: string): ((...args: any[]) => any) | null {
      for (const tool of this.enabledTools) {
        // agentHandlers 为可选字段（纯界面型工具无 Agent 能力），需判空
        const handler = tool.agentHandlers?.[functionName];
        if (handler) return handler;
      }
      return null;
    },
  },
});
