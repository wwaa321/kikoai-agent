/**
 * 能力中心 - Pinia Store
 *
 * 管理能力中心的渲染进程状态，包括：
 * - 能力列表的加载与缓存
 * - 能力的 CRUD 操作（通过 IPC 调用主进程）
 * - 编辑器状态管理
 */

import { defineStore } from 'pinia';
import type { CapabilityManifest, CapabilityCategory } from '../../../electron/capability-types';

interface CapabilityState {
  /** 能力列表 */
  capabilities: CapabilityManifest[];
  /** 是否正在加载 */
  loading: boolean;
  /** 当前正在编辑的能力 ID（null 表示新建模式） */
  editingId: string | null;
  /** 编辑器是否可见 */
  editorVisible: boolean;
  /** 测试面板是否可见 */
  testPanelVisible: boolean;
  /** 当前测试的能力 ID */
  testingId: string | null;
  /** 测试结果 */
  testResult: { success: boolean; data?: any; error?: string } | null;
}

export const useCapabilityStore = defineStore('capability', {
  state: (): CapabilityState => ({
    capabilities: [],
    loading: false,
    editingId: null,
    editorVisible: false,
    testPanelVisible: false,
    testingId: null,
    testResult: null,
  }),

  getters: {
    /** 已启用的能力 */
    enabledCapabilities(state): CapabilityManifest[] {
      return state.capabilities.filter(c => c.enabled);
    },
    /** 已禁用的能力 */
    disabledCapabilities(state): CapabilityManifest[] {
      return state.capabilities.filter(c => !c.enabled);
    },
    /** 按分类分组的能力 */
    capabilitiesByCategory(state): Record<string, CapabilityManifest[]> {
      const groups: Record<string, CapabilityManifest[]> = {};
      for (const cap of state.capabilities) {
        if (!groups[cap.category]) {
          groups[cap.category] = [];
        }
        groups[cap.category].push(cap);
      }
      return groups;
    },
    /** 当前编辑的能力 */
    editingCapability(state): CapabilityManifest | null {
      if (!state.editingId) return null;
      return state.capabilities.find(c => c.id === state.editingId) || null;
    },
  },

  actions: {
    /** 加载能力列表 */
    async fetchCapabilities() {
      this.loading = true;
      try {
        const result = await window.electron.capability.list();
        if (result.success) {
          this.capabilities = result.data || [];
        }
      } catch (err) {
        console.error('[CapabilityStore] Failed to fetch capabilities:', err);
      } finally {
        this.loading = false;
      }
    },

    /** 创建能力 */
    async createCapability(manifest: CapabilityManifest): Promise<{ success: boolean; error?: string }> {
      try {
        const result = await window.electron.capability.create(manifest);
        if (result.success) {
          await this.fetchCapabilities();
        }
        return result;
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    },

    /** 更新能力 */
    async updateCapability(id: string, updates: Partial<CapabilityManifest>): Promise<{ success: boolean; error?: string }> {
      try {
        const result = await window.electron.capability.update(id, updates);
        if (result.success) {
          await this.fetchCapabilities();
        }
        return result;
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    },

    /** 删除能力 */
    async deleteCapability(id: string): Promise<{ success: boolean; error?: string }> {
      try {
        const result = await window.electron.capability.delete(id);
        if (result.success) {
          await this.fetchCapabilities();
          // 如果正在编辑被删除的能力，关闭编辑器
          if (this.editingId === id) {
            this.editorVisible = false;
            this.editingId = null;
          }
        }
        return result;
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    },

    /** 切换能力启用/禁用状态 */
    async toggleCapability(id: string, enabled: boolean): Promise<{ success: boolean; error?: string }> {
      try {
        const result = await window.electron.capability.toggle(id, enabled);
        if (result.success) {
          await this.fetchCapabilities();
        }
        return result;
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    },

    /** 测试能力执行 */
    async testCapability(id: string, args: Record<string, any>) {
      this.testingId = id;
      this.testResult = null;
      this.testPanelVisible = true;
      try {
        const result = await window.electron.capability.testExecute(id, args);
        this.testResult = result;
      } catch (err: any) {
        this.testResult = { success: false, error: err.message };
      }
    },

    /** 打开编辑器（新建模式） */
    openCreateEditor() {
      this.editingId = null;
      this.editorVisible = true;
    },

    /** 打开编辑器（编辑模式） */
    openEditEditor(id: string) {
      this.editingId = id;
      this.editorVisible = true;
    },

    /** 关闭编辑器 */
    closeEditor() {
      this.editorVisible = false;
      this.editingId = null;
    },

    /** 关闭测试面板 */
    closeTestPanel() {
      this.testPanelVisible = false;
      this.testingId = null;
      this.testResult = null;
    },

    /** 导出能力为 .kiko-capability 文件 */
    async exportCapability(id: string): Promise<{ success: boolean; path?: string; error?: string }> {
      try {
        const result = await window.electron.capability.exportCapability(id);
        return result;
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    },

    /** 导入能力包文件 */
    async importCapability(): Promise<{ success: boolean; id?: string; error?: string }> {
      try {
        const result = await window.electron.capability.importCapability();
        if (result.success) {
          await this.fetchCapabilities();
        }
        return result;
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    },
  },
});
