/**
 * 心跳机制 Pinia Store
 *
 * 管理心跳规则、运行时状态、日志、心智模型等前端状态。
 * 通过 IPC 与主进程心跳服务通信。
 */

import { defineStore } from 'pinia';
import type {
  HeartbeatRule,
  HeartbeatState,
  HeartbeatLog,
  MentalModel,
  ThoughtStreamEntry,
  WavePoint,
} from './types';

export const useHeartbeatStore = defineStore('heartbeat', {
  state: () => ({
    /** 心跳规则列表 */
    rules: [] as HeartbeatRule[],
    /** 运行时状态 */
    state: {
      phase: 'sleeping' as HeartbeatState['phase'],
      activeRuleId: null as string | null,
      lastHeartbeatAt: null as string | null,
      nextHeartbeatAt: null as string | null,
      todayTriggerCount: 0,
      globallyEnabled: false,
      globalExecMode: 'stationed' as 'stationed' | 'away',
    } as HeartbeatState,
    /** 心跳日志 */
    logs: [] as HeartbeatLog[],
    /** 日志分页 */
    logsPage: 1,
    logsHasMore: true,
    /** 实时思考流 */
    thoughtStream: [] as ThoughtStreamEntry[],
    /** 波形数据点 */
    wavePoints: [] as WavePoint[],
    /** 心智模型映射（ruleId → MentalModel） */
    mentalModels: {} as Record<string, MentalModel>,
    /** 加载状态 */
    isLoading: false,
    /** IPC 监听器是否已注册（防重复注册） */
    _listenersRegistered: false,
  }),

  getters: {
    /** 当前活跃阶段 */
    phase(state): string {
      return state.state.phase;
    },
    /** 是否正在执行心跳 */
    isExecuting(state): boolean {
      return state.state.phase === 'thinking' || state.state.phase === 'acting';
    },
    /** 当前活跃规则 */
    activeRule(state): HeartbeatRule | undefined {
      return state.rules.find(r => r.id === state.state.activeRuleId);
    },
    /** 已启用的规则 */
    enabledRules(state): HeartbeatRule[] {
      return state.rules.filter(r => r.enabled);
    },
  },

  actions: {
    /** 加载全局状态 */
    async loadState() {
      try {
        const state = await window.electron.heartbeat.getState();
        if (state) this.state = state;
      } catch (e) {
        console.error('[HeartbeatStore] Failed to load state:', e);
      }
    },

    /** 切换全局启用 */
    async toggleGlobal(enabled?: boolean) {
      const newState = enabled ?? !this.state.globallyEnabled;
      try {
        await window.electron.heartbeat.toggleGlobal(newState);
        this.state.globallyEnabled = newState;
      } catch (e) {
        console.error('[HeartbeatStore] Failed to toggle global:', e);
      }
    },

    /** 切换全局执行模式 */
    async setExecMode(mode: 'stationed' | 'away') {
      try {
        await window.electron.heartbeat.setExecMode(mode);
        this.state.globalExecMode = mode;
      } catch (e) {
        console.error('[HeartbeatStore] Failed to set exec mode:', e);
      }
    },

    /** 加载规则列表 */
    async loadRules() {
      this.isLoading = true;
      try {
        const rules = await window.electron.heartbeat.listRules();
        this.rules = rules || [];
      } catch (e) {
        console.error('[HeartbeatStore] Failed to load rules:', e);
      } finally {
        this.isLoading = false;
      }
    },

    /** 创建规则 */
    async createRule(args: Record<string, any>) {
      try {
        const result = await window.electron.heartbeat.createRule(args);
        await this.loadRules();
        return result;
      } catch (e) {
        console.error('[HeartbeatStore] Failed to create rule:', e);
        throw e;
      }
    },

    /** 更新规则 */
    async updateRule(id: string, fields: Record<string, any>) {
      try {
        await window.electron.heartbeat.updateRule(id, fields);
        await this.loadRules();
      } catch (e) {
        console.error('[HeartbeatStore] Failed to update rule:', e);
        throw e;
      }
    },

    /** 删除规则 */
    async deleteRule(id: string) {
      try {
        await window.electron.heartbeat.deleteRule(id);
        await this.loadRules();
        // 清理心智模型缓存
        delete this.mentalModels[id];
      } catch (e) {
        console.error('[HeartbeatStore] Failed to delete rule:', e);
        throw e;
      }
    },

    /** 切换规则启用 */
    async toggleRule(id: string, enabled?: boolean) {
      const rule = this.rules.find(r => r.id === id);
      if (!rule) return;
      const newState = enabled ?? !rule.enabled;
      try {
        await window.electron.heartbeat.toggleRule(id, newState);
        rule.enabled = newState;
      } catch (e) {
        console.error('[HeartbeatStore] Failed to toggle rule:', e);
      }
    },

    /** 加载日志（支持时间范围筛选） */
    async loadLogs(resetPage = false, filters?: { rule_id?: string; status?: string; start_date?: string; end_date?: string }) {
      if (resetPage) {
        this.logsPage = 1;
        this.logs = [];
        this.logsHasMore = true;
      }
      try {
        const logs = await window.electron.heartbeat.getLogs({
          ...filters,
          page: this.logsPage,
          page_size: 20,
        });
        if (logs && logs.length > 0) {
          if (resetPage) {
            this.logs = logs;
          } else {
            this.logs.push(...logs);
          }
          this.logsHasMore = logs.length >= 20;
        } else {
          this.logsHasMore = false;
        }
      } catch (e) {
        console.error('[HeartbeatStore] Failed to load logs:', e);
      }
    },

    /** 加载更多日志 */
    async loadMoreLogs() {
      this.logsPage++;
      await this.loadLogs();
    },

    /** 批量归档日志（7天前压缩归档，30天前删除）。返回归档/删除条数，由调用方负责刷新列表 */
    async archiveLogs(): Promise<{ success: boolean; archived: number; deleted: number }> {
      try {
        const result = await window.electron.heartbeat.archiveLogs();
        return result ?? { success: true, archived: 0, deleted: 0 };
      } catch (e) {
        console.error('[HeartbeatStore] Failed to archive logs:', e);
        throw e;
      }
    },

    /** 清理已归档日志（删除所有 archived=1 的记录）。返回删除条数 */
    async cleanupArchivedLogs(): Promise<{ success: boolean; deleted: number }> {
      try {
        const result = await window.electron.heartbeat.cleanupArchivedLogs();
        return result ?? { success: true, deleted: 0 };
      } catch (e) {
        console.error('[HeartbeatStore] Failed to cleanup archived logs:', e);
        throw e;
      }
    },

    /** 归档单条日志（压缩 thinking 并标记 archived=1） */
    async archiveLog(id: string): Promise<void> {
      try {
        await window.electron.heartbeat.archiveLog(id);
        // 从本地列表中移除该条（归档后不再展示）
        this.logs = this.logs.filter(l => l.id !== id);
      } catch (e) {
        console.error('[HeartbeatStore] Failed to archive log:', e);
        throw e;
      }
    },

    /** 删除单条日志 */
    async deleteLog(id: string): Promise<void> {
      try {
        await window.electron.heartbeat.deleteLog(id);
        // 从本地列表中移除该条
        this.logs = this.logs.filter(l => l.id !== id);
      } catch (e) {
        console.error('[HeartbeatStore] Failed to delete log:', e);
        throw e;
      }
    },

    /** 手动触发心跳 */
    async triggerManual(ruleId: string) {
      try {
        await window.electron.heartbeat.triggerManual(ruleId);
      } catch (e) {
        console.error('[HeartbeatStore] Failed to trigger manual:', e);
      }
    },

    /** 更新规则级效果反馈 */
    async updateRuleFeedback(id: string, feedbackText: string) {
      try {
        await window.electron.heartbeat.updateRuleFeedback(id, feedbackText);
        // 同步更新本地规则列表
        const rule = this.rules.find(r => r.id === id);
        if (rule) rule.feedbackText = feedbackText;
      } catch (e) {
        console.error('[HeartbeatStore] Failed to update rule feedback:', e);
        throw e;
      }
    },

    /** 更新日志级轻量标记（1=有帮助, -1=无帮助, 0=取消） */
    async updateLogFeedback(logId: string, score: number) {
      try {
        await window.electron.heartbeat.updateLogFeedback(logId, score);
        // 同步更新本地日志
        const log = this.logs.find(l => l.id === logId);
        if (log) log.feedbackScore = score === 0 ? null : score;
      } catch (e) {
        console.error('[HeartbeatStore] Failed to update log feedback:', e);
        throw e;
      }
    },

    /** 加载心智模型 */
    async loadMentalModel(ruleId: string) {
      try {
        const model = await window.electron.heartbeat.getMentalModel(ruleId);
        if (model) this.mentalModels[ruleId] = model;
      } catch (e) {
        console.error('[HeartbeatStore] Failed to load mental model:', e);
      }
    },

    /** 重置心智模型 */
    async resetMentalModel(ruleId: string) {
      try {
        await window.electron.heartbeat.resetMentalModel(ruleId);
        delete this.mentalModels[ruleId];
      } catch (e) {
        console.error('[HeartbeatStore] Failed to reset mental model:', e);
      }
    },

    /** 手动触发心智迭代 */
    async triggerMentalIteration(ruleId: string) {
      try {
        const updatedModel = await window.electron.heartbeat.triggerMentalIteration(ruleId);
        if (updatedModel) {
          this.mentalModels[ruleId] = updatedModel;
        }
        return updatedModel;
      } catch (e) {
        console.error('[HeartbeatStore] Failed to trigger mental iteration:', e);
        throw e;
      }
    },

    /** 注册 IPC 事件监听（防重复注册，App 层级调用一次即可） */
    registerListeners() {
      if (this._listenersRegistered) return;

      window.electron.heartbeat.onStateUpdate((data) => {
        if (data.phase) this.state.phase = data.phase;
        if (data.activeRuleId !== undefined) this.state.activeRuleId = data.activeRuleId;
      });

      window.electron.heartbeat.onAgentStep((data) => {
        this.thoughtStream.push({
          ...data,
          timestamp: data.timestamp || Date.now(),
        });
        // 保留最近 100 条
        if (this.thoughtStream.length > 100) {
          this.thoughtStream = this.thoughtStream.slice(-100);
        }
      });

      window.electron.heartbeat.onWavePoint((data) => {
        this.wavePoints.push(data);
        // 保留最近 120 个数据点
        if (this.wavePoints.length > 120) {
          this.wavePoints = this.wavePoints.slice(-120);
        }
      });

      window.electron.heartbeat.onMentalIteration((data) => {
        // 心智迭代完成后刷新模型
        this.loadMentalModel(data.ruleId);
      });

      this._listenersRegistered = true;
    },

    /** 移除所有事件监听（通常不需要调用，监听器生命周期与应用一致） */
    unregisterListeners() {
      if (!this._listenersRegistered) return;
      window.electron.heartbeat.removeListeners();
      this._listenersRegistered = false;
    },

    /** 清空思考流和波形 */
    clearStream() {
      this.thoughtStream = [];
      this.wavePoints = [];
    },
  },
});
