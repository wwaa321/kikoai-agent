/**
 * MemoryService — Agent 长期记忆系统核心服务
 *
 * 五层架构：
 *   Layer0: 核心记忆层 (memory_core) — Agent身份、工作原则、用户画像、长期事实
 *   Layer1: 活跃记忆层 (memory_active) — 事实/偏好/项目/任务/经验
 *   Layer2: 归档记忆层 (memory_archive) — 低活跃度历史记忆
 *   Layer3: 反思记忆层 (memory_reflection) — 从大量事实中提炼规律
 *   Layer4: 关系图谱层 (memory_relations) — 记忆之间的连接关系
 *
 * 核心能力：
 *   - 多层级记忆检索（按优先级降序）
 *   - 热度衰减与自动归档
 *   - 人格配置同步到核心记忆层
 *   - Prompt 上下文构建
 *   - 关系图谱自动构建（标签聚类 + 对话共现 + 反思驱动）
 */

import { ipcMain } from 'electron';
import sqlite3 from 'sqlite3';
import { randomUUID } from 'crypto';
import OpenAI from 'openai';
import { tokenizeChinese, buildFTSQuery } from './fts-utils';

// ========== 数据库辅助函数 ==========

function dbRun(db: sqlite3.Database, sql: string, params: any[] = []): Promise<void> {
  return new Promise((resolve, reject) => {
    db.run(sql, params, (err: any) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

function dbAll<T>(db: sqlite3.Database, sql: string, params: any[] = []): Promise<T[]> {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err: any, rows: any[]) => {
      if (err) reject(err);
      else resolve(rows || []);
    });
  });
}

function dbGet<T>(db: sqlite3.Database, sql: string, params: any[] = []): Promise<T | null> {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err: any, row: any) => (err ? reject(err) : resolve(row || null)));
  });
}

// ========== 类型定义 ==========

/** 核心记忆分类 */
export type CoreCategory = 'identity' | 'principle' | 'user_profile' | 'long_term_fact';

/** 活跃记忆分类 */
export type ActiveCategory = 'fact' | 'preference' | 'project' | 'task' | 'experience';

/** 优先级 P1(临时) ~ P5(核心) */
export type Priority = 1 | 2 | 3 | 4 | 5;

/**
 * 校验并归一化优先级
 * Agent 传入的值可能缺失、为字符串或越界，这里统一收敛到 1-5 的整数；
 * 非法值回退 P3 并告警，避免脏数据写入后影响排序与衰减计算
 */
function normalizePriority(value: unknown): number {
  const num = Number(value);
  if (Number.isInteger(num) && num >= 1 && num <= 5) return num;
  if (value !== undefined && value !== null) {
    console.warn('[MemoryService] 非法的记忆优先级，已回退 P3:', value);
  }
  return 3;
}

/** 生命周期状态 */
export type LifeCycleStatus = 'NEW' | 'ACTIVE' | 'STABLE' | 'DECAYING';

/** 归档保留周期 */
export type Retention = 'short' | 'medium' | 'long' | 'permanent';

/** 反思类型 */
export type ReflectionType = 'user_profile' | 'project_summary' | 'behavior_pattern' | 'experience_rule';

/** 关系类型 */
export type RelationType = 'BELONGS_TO' | 'DEPENDS_ON' | 'RELATED_TO' | 'BEFORE' | 'OWNER_OF' | 'PART_OF';

/** 认知模型维度 — 描述 Agent 的思考方式元认知 */
export type CognitiveDimension =
  | 'decision_preference'      // 决策偏好：面对问题倾向怎样决策
  | 'reasoning_pattern'        // 推理模式：怎样思考效果最好
  | 'risk_awareness'           // 风险意识：容易忽略什么、何时需确认
  | 'confidence_calibration'   // 置信度校准：擅长什么、不确定什么
  | 'strategy_library';        // 策略库：成功思维方式

/** 认知模型条目 */
export interface CognitiveModelItem {
  id: string;
  dimension: CognitiveDimension;
  title: string;
  content: string;
  confidence: number;
  hit_count: number;
  source_reflection_ids: string[];
  version: number;
  is_active: number;
  is_frozen: number;
  created_at: string;
  updated_at: string;
}

/** 优先级对应的衰减因子（每小时） */
const DECAY_FACTORS: Record<number, number> = {
  5: 0.999,   // 约72天才衰减到0.5
  4: 0.998,   // 约35天
  3: 0.995,   // 约14天
  2: 0.990,   // 约7天
  1: 0.980,   // 约3天
};

/** 优先级对应的归档保留策略 */
const PRIORITY_RETENTION: Record<number, Retention> = {
  5: 'permanent',
  4: 'long',
  3: 'medium',
  2: 'short',
  1: 'short',
};

/** 保留周期对应的天数 */
const RETENTION_DAYS: Record<Retention, number | null> = {
  short: 30,
  medium: 90,
  long: 180,
  permanent: null,
};

// ========== 设置类型 ==========

interface MemorySettings {
  autoSyncProfile: boolean;
  decayFrequency: 'hourly' | 'daily' | 'manual';
  autoArchive: boolean;
  archiveHeatThreshold: number;
  autoReflect: boolean;
  reflectFrequency: 'daily' | 'weekly';
  reflectThreshold: number;
  // 认知模型配置
  cognitiveModelEnabled: boolean;            // 认知模型总开关
  cognitiveUpdateThreshold: number;          // 触发更新的新反思数量阈值
  cognitiveMaxPerDimension: number;          // 每维度最大条目数
  cognitiveLastUpdateAt: string;             // 上次更新时间（ISO，兜底定时用）
}

const DEFAULT_SETTINGS: MemorySettings = {
  autoSyncProfile: true,
  decayFrequency: 'hourly',
  autoArchive: true,
  archiveHeatThreshold: 0.15,
  autoReflect: true,
  reflectFrequency: 'daily',
  reflectThreshold: 10,
  // 认知模型默认配置
  cognitiveModelEnabled: false,              // 默认关闭，需用户显式开启
  cognitiveUpdateThreshold: 3,               // 积累 3 条新反思触发更新
  cognitiveMaxPerDimension: 6,               // 每维度最多 6 条（5 维度合计上限 30）
  cognitiveLastUpdateAt: '',                 // 空串表示从未更新
};

// ========== MemoryService ==========

export class MemoryService {
  private db: sqlite3.Database;
  private decayTimer: ReturnType<typeof setInterval> | null = null;

  /** 认知模型更新互斥标记：自动/手动触发共用，避免并发全量重建 */
  private cognitiveUpdateInFlight = false;

  /** 认知模型摘要脏标记：条目被手动编辑/删除/冻结后置位，注入前用当前条目兜底，避免注入过期摘要 */
  private cognitiveSummaryDirty = false;

  /** 认知模型更新失败退避截止时间戳（毫秒），避免失败后每轮反思都重试烧 LLM */
  private cognitiveRetryAfter = 0;
  private reflectTimer: ReturnType<typeof setInterval> | null = null;
  private settingsCache: MemorySettings = { ...DEFAULT_SETTINGS };
  private settingsLoaded = false;

  constructor(db: sqlite3.Database) {
    this.db = db;
    this.setupIPC();
    // 异步加载设置后启动调度器（设置从 DB 加载或使用默认值）
    this.initWithSettings();
    // 延迟重建 FTS 索引，等待 FTS 表创建完成
    // initDB() 中 createMemoryFTSTables() 是异步的，需要等待其完成
    // 使用重试机制确保 FTS 表就绪后再重建索引
    this.rebuildFTSWithRetry(3, 2000);
  }

  /** 带重试的 FTS 索引重建 */
  private async rebuildFTSWithRetry(retries: number, delayMs: number) {
    for (let i = 0; i < retries; i++) {
      try {
        // 检查 FTS 表是否已创建
        const ftsExists = await dbAll<{ name: string }>(this.db,
          "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'memory_%_fts'"
        );
        if (ftsExists.length >= 4) {
          // 4个 FTS 表都已创建
          await this.rebuildAllFTSIndexes();
          return;
        }
        console.log(`[MemoryService] FTS tables not ready yet (found ${ftsExists.length}/4), retry ${i + 1}/${retries}...`);
      } catch (err) {
        console.warn(`[MemoryService] FTS rebuild check failed (attempt ${i + 1}):`, err);
      }
      // 等待后重试
      await new Promise(resolve => setTimeout(resolve, delayMs));
    }
    console.warn('[MemoryService] FTS indexes could not be rebuilt after retries, LIKE fallback will be used');
  }

  // ========== 设置管理 ==========

  /** 异步初始化：加载设置后启动调度器 */
  private async initWithSettings(): Promise<void> {
    await this.loadSettings();
    this.startDecayScheduler();
    this.startReflectScheduler();
  }

  /** 从数据库加载设置，失败时使用默认值 */
  private async loadSettings(): Promise<void> {
    try {
      const rows = await dbAll<{ key: string; value: string }>(this.db,
        'SELECT key, value FROM memory_settings'
      );

      if (rows.length > 0) {
        const loaded: Partial<MemorySettings> = {};
        for (const row of rows) {
          switch (row.key) {
            case 'autoSyncProfile': loaded.autoSyncProfile = row.value === 'true'; break;
            case 'decayFrequency': loaded.decayFrequency = row.value as MemorySettings['decayFrequency']; break;
            case 'autoArchive': loaded.autoArchive = row.value === 'true'; break;
            case 'archiveHeatThreshold': loaded.archiveHeatThreshold = parseFloat(row.value); break;
            case 'autoReflect': loaded.autoReflect = row.value === 'true'; break;
            case 'reflectFrequency': loaded.reflectFrequency = row.value as MemorySettings['reflectFrequency']; break;
            case 'reflectThreshold': loaded.reflectThreshold = parseInt(row.value, 10); break;
            // 认知模型配置
            case 'cognitiveModelEnabled': loaded.cognitiveModelEnabled = row.value === 'true'; break;
            case 'cognitiveUpdateThreshold': loaded.cognitiveUpdateThreshold = parseInt(row.value, 10); break;
            case 'cognitiveMaxPerDimension': loaded.cognitiveMaxPerDimension = parseInt(row.value, 10); break;
            case 'cognitiveLastUpdateAt': loaded.cognitiveLastUpdateAt = row.value; break;
          }
        }
        this.settingsCache = { ...DEFAULT_SETTINGS, ...loaded };
      }
    } catch {
      // 表可能还没创建，使用默认值
      console.log('[MemoryService] Settings table not available, using defaults');
    }
    this.settingsLoaded = true;
  }

  /** 获取当前设置（同步返回缓存值，供内部使用） */
  private getSettings(): MemorySettings {
    return this.settingsCache;
  }

  /** 获取设置（供 IPC 调用，返回给前端） */
  async getSettingsForUI(): Promise<MemorySettings> {
    return { ...this.settingsCache };
  }

  /** 更新设置（保存到 DB 并应用变更） */
  async updateSettings(changes: Partial<MemorySettings>): Promise<void> {
    // 合并变更到缓存
    const newSettings = { ...this.settingsCache, ...changes };
    this.settingsCache = newSettings;

    // 持久化到数据库
    try {
      for (const [key, value] of Object.entries(changes)) {
        await dbRun(this.db,
          'INSERT OR REPLACE INTO memory_settings (key, value) VALUES (?, ?)',
          [key, String(value)]
        );
      }
    } catch (err) {
      console.warn('[MemoryService] Failed to save settings:', err);
    }

    // 应用调度器变更
    this.applySchedulerChanges(changes);
  }

  /** 根据设置变更调整调度器 */
  private applySchedulerChanges(changes: Partial<MemorySettings>): void {
    // 如果衰减相关设置变更，重启衰减调度器
    if ('decayFrequency' in changes || 'autoArchive' in changes) {
      this.stopDecayScheduler();
      this.startDecayScheduler();
    }

    // 如果反思相关设置变更，重启反思调度器
    if ('autoReflect' in changes || 'reflectFrequency' in changes) {
      this.stopReflectionScheduler();
      this.startReflectScheduler();
    }
  }

  /** 停止衰减调度器 */
  private stopDecayScheduler(): void {
    if (this.decayTimer) {
      clearInterval(this.decayTimer);
      this.decayTimer = null;
    }
  }

  /** 停止反思调度器 */
  private stopReflectionScheduler(): void {
    if (this.reflectTimer) {
      clearInterval(this.reflectTimer);
      this.reflectTimer = null;
    }
  }

  // ========== IPC 通道注册 ==========

  private setupIPC() {
    // 检索记忆
    ipcMain.handle('memory:search', async (_event, args: {
      query: string;
      category?: ActiveCategory;
      includeArchive?: boolean;
      limit?: number;
    }) => {
      try {
        const results = await this.search(args.query, args);
        return { success: true, data: results };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    // 写入活跃记忆
    ipcMain.handle('memory:write', async (_event, args: {
      category: ActiveCategory;
      content: string;
      priority?: number;
      tags?: string[];
      sourceConversationId?: string;
    }) => {
      try {
        // 返回真实落库的 id 与优先级，供调用方回显（重复写入可能升级等级）
        const result = await this.writeActiveMemory(args);
        return { success: true, data: result };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    // 执行反思
    ipcMain.handle('memory:reflect', async (_event, args: {
      domain: ReflectionType;
      focus: string;
    }) => {
      try {
        const id = await this.runReflection(args.domain, args.focus);
        return { success: true, data: { id } };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    // 列出核心记忆
    ipcMain.handle('memory:list-core', async (_event, args?: { category?: CoreCategory }) => {
      try {
        const data = await this.listCoreMemory(args?.category);
        return { success: true, data };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    // 列出活跃记忆
    ipcMain.handle('memory:list-active', async (_event, args?: {
      category?: ActiveCategory;
      page?: number;
      pageSize?: number;
    }) => {
      try {
        const data = await this.listActiveMemory(args);
        return { success: true, data };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    // 列出归档记忆
    ipcMain.handle('memory:list-archive', async (_event, args?: {
      retention?: Retention;
      page?: number;
      pageSize?: number;
    }) => {
      try {
        const data = await this.listArchiveMemory(args);
        return { success: true, data };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    // 列出反思记忆
    ipcMain.handle('memory:list-reflection', async (_event, args?: {
      type?: ReflectionType;
    }) => {
      try {
        const data = await this.listReflectionMemory(args?.type);
        return { success: true, data };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    // 获取记忆统计数据
    ipcMain.handle('memory:get-stats', async () => {
      try {
        const data = await this.getStats();
        return { success: true, data };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    // 更新记忆
    ipcMain.handle('memory:update', async (_event, args: {
      id: string;
      memoryType: 'core' | 'active';
      fields: Record<string, any>;
    }) => {
      try {
        await this.updateMemory(args.id, args.memoryType, args.fields);
        return { success: true };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    // 删除记忆
    ipcMain.handle('memory:delete', async (_event, args: {
      id: string;
      memoryType: 'core' | 'active' | 'archive' | 'reflection';
    }) => {
      try {
        await this.deleteMemory(args.id, args.memoryType);
        return { success: true };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    // 从归档恢复到活跃层
    ipcMain.handle('memory:restore', async (_event, args: { id: string }) => {
      try {
        const newId = await this.restoreFromArchive(args.id);
        return { success: true, data: { id: newId } };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    // 手动触发人格配置同步
    ipcMain.handle('memory:sync-profile', async () => {
      try {
        await this.syncFromProfile();
        return { success: true };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    // 手动触发衰减评估：用户主动执行，强制包含归档与清理
    ipcMain.handle('memory:run-decay', async () => {
      try {
        await this.runDecayCycle(true);
        return { success: true };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    // 手动归档活跃记忆
    ipcMain.handle('memory:archive', async (_event, args: { id: string }) => {
      try {
        await this.archiveActiveMemory(args.id);
        return { success: true };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    // 查询记忆关系图谱
    ipcMain.handle('memory:search-relations', async (_event, args: {
      memoryId: string;
      depth?: number;
    }) => {
      try {
        const data = await this.searchRelations(args.memoryId, args.depth || 1);
        return { success: true, data };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    // 按 ID 批量查询记忆（跨表查找，供前端"查看来源记忆"等场景使用）
    ipcMain.handle('memory:get-by-ids', async (_event, args: { ids: string[] }) => {
      try {
        const data = await this.getMemoriesByIds(args.ids || []);
        return { success: true, data };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    // 写入核心记忆（用户手动添加）
    ipcMain.handle('memory:write-core', async (_event, args: {
      category: CoreCategory;
      key: string;
      value: string;
      source?: string;
    }) => {
      try {
        const id = await this.writeCoreMemory(args);
        return { success: true, data: { id } };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    // 确认Agent建议的核心记忆
    ipcMain.handle('memory:confirm-core', async (_event, args: { id: string }) => {
      try {
        await dbRun(this.db, 'UPDATE memory_core SET is_confirmed = 1, updated_at = ? WHERE id = ?', [new Date().toISOString(), args.id]);
        return { success: true };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    // 检查记忆模块是否启用
    ipcMain.handle('memory:is-enabled', async () => {
      try {
        const row = await dbGet<{ enabled: number }>(this.db, 'SELECT enabled FROM plugins WHERE id = ?', ['memory']);
        return { success: true, data: { enabled: !!row?.enabled } };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    // 获取记忆模块设置
    ipcMain.handle('memory:get-settings', async () => {
      try {
        const settings = await this.getSettingsForUI();
        return { success: true, data: settings };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    // 更新记忆模块设置
    ipcMain.handle('memory:update-settings', async (_event, args: { changes: Partial<MemorySettings> }) => {
      try {
        await this.updateSettings(args.changes);
        return { success: true };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    // 获取全量关系图谱数据（用于前端可视化，默认过滤已归档关系）
    ipcMain.handle('memory:get-all-relations', async (_event, args?: { includeArchived?: boolean }) => {
      try {
        const data = await this.getAllRelations(args?.includeArchived === true);
        return { success: true, data };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    // 手动创建关系（source 标记为 'manual'，不会被自动构建覆盖）
    ipcMain.handle('memory:create-relation', async (_event, args: {
      sourceId: string;
      targetId: string;
      relationType: string;
      strength: number;
    }) => {
      try {
        const result = await this.createRelation(
          args.sourceId, args.targetId, args.relationType as RelationType, args.strength
        );
        return { success: true, data: result };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    // 更新关系强度
    ipcMain.handle('memory:update-relation', async (_event, args: {
      relationId: string;
      strength: number;
    }) => {
      try {
        await this.updateRelation(args.relationId, args.strength);
        return { success: true };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    // 删除关系
    ipcMain.handle('memory:delete-relation', async (_event, args: { relationId: string }) => {
      try {
        await this.deleteRelation(args.relationId);
        return { success: true };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    // ========== 认知模型 IPC ==========

    // 列出认知模型条目（可按维度过滤）
    ipcMain.handle('memory:cognitive-list', async (_event, args?: { dimension?: CognitiveDimension }) => {
      try {
        const data = await this.listCognitiveModels(args?.dimension);
        return { success: true, data };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    // 获取认知模型统计
    ipcMain.handle('memory:cognitive-stats', async () => {
      try {
        const data = await this.getCognitiveStats();
        return { success: true, data };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    // 获取当前 summary
    ipcMain.handle('memory:cognitive-summary', async () => {
      try {
        const data = await this.getCognitiveSummary();
        return { success: true, data };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    // 手动触发认知模型更新（Agent 工具调用入口 + UI 手动更新按钮）
    // 接收前端传入的当前模型名，与对话窗口保持一致，避免 fallback 到 gpt-4o-mini
    ipcMain.handle('memory:cognitive-update', async (_event, args?: { model?: string }) => {
      try {
        const data = await this.updateCognitiveModel(args?.model);
        return { success: data.success, data: { summary: data.summary }, error: data.error };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    // 编辑单条认知模型
    ipcMain.handle('memory:cognitive-edit', async (_event, args: {
      id: string;
      fields: { title?: string; content?: string; confidence?: number };
    }) => {
      try {
        const data = await this.editCognitiveModel(args.id, args.fields);
        return { success: data.success, error: data.error };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    // 切换冻结状态
    ipcMain.handle('memory:cognitive-toggle-freeze', async (_event, args: { id: string }) => {
      try {
        const data = await this.toggleFreezeCognitiveModel(args.id);
        return { success: data.success, data: { is_frozen: data.is_frozen }, error: data.error };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    // 删除认知模型条目
    ipcMain.handle('memory:cognitive-delete', async (_event, args: { id: string }) => {
      try {
        const data = await this.deleteCognitiveModel(args.id);
        return { success: data.success, error: data.error };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    // 回滚 summary 到上一版
    ipcMain.handle('memory:cognitive-rollback', async () => {
      try {
        const data = await this.rollbackCognitiveSummary();
        return { success: data.success, error: data.error };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });
  }

  // ========== Layer0: 核心记忆 ==========

  /** 写入核心记忆 */
  async writeCoreMemory(args: {
    category: CoreCategory;
    key: string;
    value: string;
    source?: string;
  }): Promise<string> {
    const id = randomUUID();
    const now = new Date().toISOString();
    await dbRun(this.db,
      `INSERT INTO memory_core (id, category, key, value, source, is_confirmed, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?)
       ON CONFLICT(category, key) DO UPDATE SET value = ?, source = ?, updated_at = ?`,
      [id, args.category, args.key, args.value, args.source || 'user', now, now,
       args.value, args.source || 'user', now]
    );

    // 同步写入 FTS5 索引（分词后的内容）
    const tokenizedValue = tokenizeChinese(args.value);
    const tokenizedKey = tokenizeChinese(args.key);
    const tokenizedCategory = tokenizeChinese(args.category);
    await dbRun(this.db,
      `INSERT INTO memory_core_fts (memory_id, value, key, category) VALUES (?, ?, ?, ?)
       ON CONFLICT DO NOTHING`,
      [id, tokenizedValue, tokenizedKey, tokenizedCategory]
    ).catch(() => {
      console.warn('[MemoryService] Failed to update FTS index for core memory:', id);
    });

    await this.logOperation('create', id, 'core', `写入核心记忆: ${args.category}/${args.key}`);
    return id;
  }

  /** 列出核心记忆 */
  async listCoreMemory(category?: CoreCategory): Promise<any[]> {
    const sql = category
      ? 'SELECT * FROM memory_core WHERE category = ? ORDER BY updated_at DESC'
      : 'SELECT * FROM memory_core ORDER BY category, updated_at DESC';
    const params = category ? [category] : [];
    return dbAll(this.db, sql, params);
  }

  // ========== Layer1: 活跃记忆 ==========

  /** 记录记忆被访问（检索命中 / 重复写入 / Prompt 注入共用）
   *  热度按「访问即回满」模型回补，并把衰退/稳定态拉回 ACTIVE（设计文档 8.1 / 8.2）
   *  不更新 updated_at：避免检索命中把条目顶到列表最前
   */
  private async touchMemory(ids: string[], nowIso = new Date().toISOString()): Promise<void> {
    for (const id of ids) {
      await dbRun(this.db,
        `UPDATE memory_active
            SET heat = 1.0, status = 'ACTIVE', last_accessed_at = ?, access_count = access_count + 1
          WHERE id = ?`,
        [nowIso, id]
      );
    }
  }

  /** 写入活跃记忆
   *  返回真实落库的 id 与优先级（重复写入取较高档，可能与传入值不同）
   */
  async writeActiveMemory(args: {
    category: ActiveCategory;
    content: string;
    priority?: number;
    tags?: string[];
    sourceConversationId?: string;
  }): Promise<{ id: string; priority: number }> {
    const id = randomUUID();
    const now = new Date().toISOString();
    const priority = normalizePriority(args.priority);
    const tags = JSON.stringify(args.tags || []);

    // 去重检测：检查是否有相似内容
    const existing = await dbGet<{ id: string; priority: number }>(this.db,
      'SELECT id, priority FROM memory_active WHERE content = ? AND category = ? LIMIT 1',
      [args.content, args.category]
    );
    if (existing) {
      // 已存在相同内容：刷新访问与热度，并把等级抬到较高档（只升不降，避免重要信息被旧的低档锁死）
      await this.touchMemory([existing.id], now);
      const mergedPriority = Math.max(normalizePriority(existing.priority), priority);
      if (mergedPriority !== existing.priority) {
        await dbRun(this.db,
          'UPDATE memory_active SET priority = ?, updated_at = ? WHERE id = ?',
          [mergedPriority, now, existing.id]
        );
        await this.logOperation('update', existing.id, 'active',
          `重复写入自动升级等级: P${existing.priority} → P${mergedPriority}`);
      }
      return { id: existing.id, priority: mergedPriority };
    }

    await dbRun(this.db,
      `INSERT INTO memory_active (id, category, content, priority, heat, status, tags, source_conversation_id, last_accessed_at, access_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1.0, 'NEW', ?, ?, ?, 0, ?, ?)`,
      [id, args.category, args.content, priority, tags, args.sourceConversationId || null, now, now, now]
    );

    // 同步写入 FTS5 索引（分词后的内容）
    const tokenizedContent = tokenizeChinese(args.content);
    const tokenizedTags = tokenizeChinese((args.tags || []).join(' '));
    const tokenizedCategory = tokenizeChinese(args.category);
    await dbRun(this.db,
      `INSERT INTO memory_active_fts (memory_id, content, tags, category) VALUES (?, ?, ?, ?)`,
      [id, tokenizedContent, tokenizedTags, tokenizedCategory]
    ).catch(() => {
      // FTS 索引写入失败不影响主流程
      console.warn('[MemoryService] Failed to update FTS index for active memory:', id);
    });

    // 写入后自动构建关系
    await this.buildRelationsOnWrite(id, args.tags || [], args.sourceConversationId);

    await this.logOperation('create', id, 'active', `写入活跃记忆: ${args.category} P${priority}`);
    return { id, priority };
  }

  /** 列出活跃记忆（支持分页和分类筛选） */
  async listActiveMemory(args?: {
    category?: ActiveCategory;
    page?: number;
    pageSize?: number;
  }): Promise<{ items: any[]; total: number }> {
    const page = args?.page || 1;
    const pageSize = args?.pageSize || 20;
    const offset = (page - 1) * pageSize;

    let countSql = 'SELECT COUNT(*) as total FROM memory_active';
    let listSql = 'SELECT * FROM memory_active';
    const params: any[] = [];

    if (args?.category) {
      countSql += ' WHERE category = ?';
      listSql += ' WHERE category = ?';
      params.push(args.category);
    }

    listSql += ' ORDER BY priority DESC, updated_at DESC LIMIT ? OFFSET ?';

    const countRow = await dbGet<{ total: number }>(this.db, countSql, params);
    const items = await dbAll(this.db, listSql, [...params, pageSize, offset]);

    return { items, total: countRow?.total || 0 };
  }

  // ========== Layer2: 归档记忆 ==========

  /** 列出归档记忆 */
  async listArchiveMemory(args?: {
    retention?: Retention;
    page?: number;
    pageSize?: number;
  }): Promise<{ items: any[]; total: number }> {
    const page = args?.page || 1;
    const pageSize = args?.pageSize || 20;
    const offset = (page - 1) * pageSize;

    let countSql = 'SELECT COUNT(*) as total FROM memory_archive';
    let listSql = 'SELECT * FROM memory_archive';
    const params: any[] = [];

    if (args?.retention) {
      countSql += ' WHERE retention = ?';
      listSql += ' WHERE retention = ?';
      params.push(args.retention);
    }

    listSql += ' ORDER BY archived_at DESC LIMIT ? OFFSET ?';

    const countRow = await dbGet<{ total: number }>(this.db, countSql, params);
    const items = await dbAll(this.db, listSql, [...params, pageSize, offset]);

    return { items, total: countRow?.total || 0 };
  }

  /** 从归档恢复到活跃层 */
  async restoreFromArchive(archiveId: string): Promise<string> {
    const archive = await dbGet<{
      id: string;
      original_id: string;
      category: string;
      content: string;
      retention: string;
      reactivated_count: number;
    }>(this.db, 'SELECT * FROM memory_archive WHERE id = ?', [archiveId]);

    if (!archive) throw new Error('归档记忆不存在');

    // 防重复恢复：已恢复过的归档记忆不允许再次恢复，避免创建内容重复的活跃副本
    // reactivated_count 用于追踪历史轨迹，不应用于允许多次创建副本
    if (archive.reactivated_count > 0) {
      throw new Error('该归档记忆已恢复到活跃层，不能重复恢复');
    }

    const newId = randomUUID();
    const now = new Date().toISOString();

    // 写入活跃层（默认P3，ACTIVE状态）
    await dbRun(this.db,
      `INSERT INTO memory_active (id, category, content, priority, heat, status, tags, last_accessed_at, access_count, created_at, updated_at)
       VALUES (?, ?, ?, 3, 1.0, 'ACTIVE', '[]', ?, 1, ?, ?)`,
      [newId, archive.category, archive.content, now, now, now]
    );

    // 同步活跃层 FTS 索引：恢复后的记忆必须能被检索到，否则自动恢复形同虚设
    await dbRun(this.db,
      `INSERT INTO memory_active_fts (memory_id, content, tags, category) VALUES (?, ?, ?, ?)`,
      [newId, tokenizeChinese(archive.content), '', tokenizeChinese(archive.category)]
    ).catch(() => {
      console.warn('[MemoryService] Failed to update FTS index for restored memory:', newId);
    });

    // 更新恢复次数，并延长一个完整保留周期（设计文档 8.4：每次恢复后保留周期延长）
    const retentionDays = RETENTION_DAYS[archive.retention as Retention];
    const extendedExpiresAt = retentionDays
      ? new Date(Date.now() + retentionDays * 24 * 60 * 60 * 1000).toISOString()
      : null;
    await dbRun(this.db,
      'UPDATE memory_archive SET reactivated_count = reactivated_count + 1, expires_at = ? WHERE id = ?',
      [extendedExpiresAt, archiveId]
    );

    // 恢复关系引用：将原 ID 的关系更新为新 ID，并清除归档标记
    // 这样恢复后记忆能重新接入关系图谱
    await dbRun(this.db,
      `UPDATE memory_relations
       SET source_id = ?, source_archived = 0
       WHERE source_id = ?`,
      [newId, archive.original_id]
    ).catch((err) => console.warn('[MemoryService] Failed to restore source relations:', err));
    await dbRun(this.db,
      `UPDATE memory_relations
       SET target_id = ?, target_archived = 0
       WHERE target_id = ?`,
      [newId, archive.original_id]
    ).catch((err) => console.warn('[MemoryService] Failed to restore target relations:', err));

    await this.logOperation('restore', newId, 'active', `从归档恢复记忆: ${archiveId}`);
    return newId;
  }

  // ========== Layer3: 反思记忆 ==========

  /** 列出反思记忆 */
  async listReflectionMemory(type?: ReflectionType): Promise<any[]> {
    const sql = type
      ? 'SELECT * FROM memory_reflection WHERE type = ? ORDER BY updated_at DESC'
      : 'SELECT * FROM memory_reflection ORDER BY updated_at DESC';
    const params = type ? [type] : [];
    return dbAll(this.db, sql, params);
  }

  /** 执行反思（由 Agent 调用或定时触发） */
  async runReflection(domain: ReflectionType, focus: string): Promise<string> {
    const id = randomUUID();
    const now = new Date().toISOString();

    // 收集相关活跃记忆作为反思素材
    const relevantMemories = await dbAll<any>(this.db,
      `SELECT id, category, content, priority FROM memory_active 
       WHERE content LIKE ? OR category = ?
       ORDER BY priority DESC, updated_at DESC LIMIT 20`,
      [`%${focus}%`, this.mapReflectionDomainToCategory(domain)]
    );

    const sourceIds = relevantMemories.map((m: any) => m.id);

    // 尝试调用 LLM 进行深度反思
    let reflectionContent: string;
    let confidence: number;
    // 来源记忆间的逻辑依赖关系（由 LLM 分析得出，用于构建 DEPENDS_ON/BEFORE）
    let interRelations: Array<{ source: number; target: number; type: string; strength: number }> = [];

    const llmResult = await this.callLLMForReflection(relevantMemories, domain, focus);
    if (llmResult) {
      reflectionContent = llmResult.summary;
      interRelations = llmResult.relations;
      confidence = 0.8; // LLM 反思置信度较高
    } else {
      // LLM 调用失败时，回退到简单聚合
      const summaryParts = relevantMemories.map((m: any) => `[${m.category}/P${m.priority}] ${m.content}`);
      reflectionContent = `基于${relevantMemories.length}条相关记忆的总结：\n${summaryParts.join('\n')}`;
      confidence = 0.5;
    }

    await dbRun(this.db,
      `INSERT INTO memory_reflection (id, type, title, content, source_memory_ids, confidence, trigger_type, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'manual', ?, ?)`,
      [id, domain, focus, reflectionContent, JSON.stringify(sourceIds), confidence, now, now]
    );

    // 同步写入 FTS5 索引（分词后的内容）
    const tokenizedTitle = tokenizeChinese(focus);
    const tokenizedContent = tokenizeChinese(reflectionContent);
    const tokenizedType = tokenizeChinese(domain);
    await dbRun(this.db,
      `INSERT INTO memory_reflection_fts (memory_id, title, content, type) VALUES (?, ?, ?, ?)`,
      [id, tokenizedTitle, tokenizedContent, tokenizedType]
    ).catch(() => {
      console.warn('[MemoryService] Failed to update FTS index for reflection memory:', id);
    });

    // 反思完成后自动构建关系（含来源记忆间的 DEPENDS_ON/BEFORE）
    await this.buildRelationsOnReflection(id, sourceIds, interRelations);

    await this.logOperation('reflect', id, 'reflection', `反思: ${domain} - ${focus}`);

    // 反思成功后检查是否触发认知模型更新（混合触发机制-主路径：反思阈值驱动）
    // 仅在认知模型启用时触发，避免无谓的 LLM 调用
    this.maybeTriggerCognitiveUpdate().catch(err => {
      console.warn('[MemoryService] Cognitive model auto-update trigger failed:', err);
    });

    return id;
  }

  /** 调用 LLM 进行深度反思总结 */
  private async callLLMForReflection(
    memories: any[],
    domain: ReflectionType,
    focus: string
  ): Promise<{
    summary: string;
    relations: Array<{ source: number; target: number; type: string; strength: number }>;
  } | null> {
    try {
      // 获取当前活跃的 LLM Provider
      const provider = await dbGet<{
        id: string;
        base_url: string;
        api_key: string;
        models: string;
      }>(this.db, 'SELECT id, base_url, api_key, models FROM llm_providers WHERE is_active = 1 LIMIT 1');

      if (!provider || !provider.api_key) {
        console.warn('[MemoryService] No active LLM provider, skipping LLM reflection');
        return null;
      }

      // 解析可用模型
      let model: string | undefined;
      try {
        const modelList = JSON.parse(provider.models || '[]');
        if (Array.isArray(modelList) && typeof modelList[0] === 'string') {
          model = modelList[0];
        }
      } catch { /* 使用默认模型 */ }

      // 构建反思 Prompt
      const domainLabels: Record<ReflectionType, string> = {
        user_profile: '用户画像',
        project_summary: '项目总结',
        behavior_pattern: '行为规律',
        experience_rule: '经验规则',
      };

      const memoryList = memories.map((m: any, i: number) =>
        `${i + 1}. [${m.category}/P${m.priority}] ${m.content}`
      ).join('\n');

      // 设计文档 9.2 路径三：LLM 同时输出反思总结和来源记忆间的逻辑依赖关系
      const systemPrompt = `你是一个记忆分析助手，负责从 Agent 的记忆中提炼${domainLabels[domain]}。
请基于以下记忆内容，总结出简洁、有价值的${domainLabels[domain]}结论，并分析来源记忆之间的逻辑依赖关系。

必须返回 JSON 格式：
{"summary": "总结结论", "relations": [{"source": 1, "target": 2, "type": "DEPENDS_ON", "strength": 0.7}]}

字段说明：
- summary: 简洁的中文总结结论，具有长期参考价值；如记忆不足得出结论，填"信息不足"
- relations: 来源记忆之间的逻辑依赖关系数组（可为空 []）
  - source/target: 记忆编号（1-based，对应下方列表序号）
  - type: 关系类型，取值如下：
    - "DEPENDS_ON": 前者依赖后者才能成立（如"配置部署环境" DEPENDS_ON "安装 Node.js"）
    - "BEFORE": 前者在时间或逻辑上先于后者（如"需求分析" BEFORE "编码实现"）
    - "OWNER_OF": 前者拥有或管理后者（如"用户画像" OWNER_OF "项目偏好总结"）
    - "PART_OF": 前者是后者的一部分（如"前端模块" PART_OF "完整项目"）
  - strength: 关系强度，0-1 之间小数

要求：
- 只输出 JSON，不要输出其他内容或解释
- relations 只在有明确逻辑依赖时才输出，避免牵强附会`;

      const userPrompt = `反思焦点：${focus}\n\n相关记忆：\n${memoryList}`;

      // 调用 LLM
      const client = new OpenAI({
        apiKey: provider.api_key,
        baseURL: provider.base_url,
      });

      const completion = await client.chat.completions.create({
        model: model || 'gpt-4o-mini',
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        temperature: 0.3, // 低温度保证反思结论的稳定性
        max_tokens: 800, // 适当增大以容纳 relations 字段
      });

      const result = completion.choices[0]?.message?.content?.trim();
      if (!result) return null;

      // 解析 LLM 返回的 JSON，容错处理非 JSON 格式
      return this.parseReflectionResult(result);
    } catch (err) {
      console.error('[MemoryService] LLM reflection failed:', err);
      return null;
    }
  }

  /** 解析 LLM 反思结果，容错处理非 JSON 格式
   *  设计文档 9.2 路径三：relations 携带来源记忆间的 DEPENDS_ON/BEFORE 关系
   */
  private parseReflectionResult(raw: string): {
    summary: string;
    relations: Array<{ source: number; target: number; type: string; strength: number }>;
  } {
    try {
      // 兼容 LLM 可能包裹 ```json ... ``` 的情况
      const jsonMatch = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
      const jsonStr = jsonMatch ? jsonMatch[1].trim() : raw.trim();
      const parsed = JSON.parse(jsonStr);

      const summary = typeof parsed.summary === 'string' && parsed.summary.trim()
        ? parsed.summary.trim()
        : raw;
      const rawRelations = Array.isArray(parsed.relations) ? parsed.relations : [];

      // 过滤无效的 relations（type 接受 4 种逻辑关系，strength 限制在 0-1）
      const validTypes = new Set(['DEPENDS_ON', 'BEFORE', 'OWNER_OF', 'PART_OF']);
      const relations = rawRelations
        .filter((r: any) => r && typeof r.source === 'number' && typeof r.target === 'number'
          && validTypes.has(r.type))
        .map((r: any) => ({
          source: Math.floor(r.source),
          target: Math.floor(r.target),
          type: r.type,
          strength: typeof r.strength === 'number' ? Math.max(0, Math.min(1, r.strength)) : 0.5,
        }));

      return { summary, relations };
    } catch {
      // JSON 解析失败，将整段文本作为 summary，不建立来源间关系
      return { summary: raw, relations: [] };
    }
  }

  /** 将反思领域映射到活跃记忆分类 */
  private mapReflectionDomainToCategory(domain: ReflectionType): string {
    const mapping: Record<string, string> = {
      user_profile: 'preference',
      project_summary: 'project',
      behavior_pattern: 'experience',
      experience_rule: 'experience',
    };
    return mapping[domain] || 'fact';
  }

  // ========== Layer4: 关系图谱 ==========

  /** 写入记忆后自动构建关系 */
  private async buildRelationsOnWrite(newMemoryId: string, tags: string[], conversationId?: string) {
    // 路径一：标签聚类 — 相同标签 ≥2 个自动建立 RELATED_TO 关系
    if (tags.length >= 2) {
      const relatedMemories = await this.findMemoriesByTagOverlap(tags, newMemoryId);
      for (const related of relatedMemories) {
        await this.createRelationIfNotExists(
          newMemoryId, related.id, 'RELATED_TO', related.strength, 'auto_tag'
        );
      }
    }

    // 路径二：对话共现 — 同一对话产生的记忆自动建立 BELONGS_TO 关系
    if (conversationId) {
      const siblingMemories = await dbAll<{ id: string }>(this.db,
        'SELECT id FROM memory_active WHERE source_conversation_id = ? AND id != ?',
        [conversationId, newMemoryId]
      );
      for (const sibling of siblingMemories) {
        await this.createRelationIfNotExists(
          newMemoryId, sibling.id, 'BELONGS_TO', 1.0, 'auto_conversation'
        );
      }
    }
  }

  /** 反思驱动的关系构建（设计文档 9.2 路径三）
   *  1. 反思记忆 ↔ 每条来源记忆：建立 RELATED_TO 关系
   *  2. 来源记忆之间：按 LLM 分析结果建立 DEPENDS_ON / BEFORE / OWNER_OF / PART_OF 关系
   *  interRelations 中 source/target 为 1-based 索引，对应 sourceMemoryIds 的顺序
   */
  private async buildRelationsOnReflection(
    reflectionId: string,
    sourceMemoryIds: string[],
    interRelations: Array<{ source: number; target: number; type: string; strength: number }> = []
  ) {
    // 反思记忆与每条来源记忆建立 RELATED_TO
    for (const sourceId of sourceMemoryIds) {
      await this.createRelationIfNotExists(
        reflectionId, sourceId, 'RELATED_TO', 0.8, 'auto_reflection'
      );
    }

    // 来源记忆之间建立 DEPENDS_ON / BEFORE / OWNER_OF / PART_OF 关系（由 LLM 分析得出）
    for (const rel of interRelations) {
      const sourceId = sourceMemoryIds[rel.source - 1];
      const targetId = sourceMemoryIds[rel.target - 1];
      // 跳过索引越界或自环
      if (!sourceId || !targetId || sourceId === targetId) continue;
      await this.createRelationIfNotExists(
        sourceId, targetId, rel.type as RelationType, rel.strength, 'auto_reflection'
      );
    }
  }

  /** 通过标签重叠查找相关记忆
   *  优先使用 SQLite json_each 在数据库层筛选候选记忆，避免全表扫描 + 内存逐行 JSON 解析
   *  设计文档 9.2 路径一：相同标签 ≥2 个 → RELATED_TO，strength = 相同标签数 / max(标签数A, 标签数B)
   */
  private async findMemoriesByTagOverlap(tags: string[], excludeId: string): Promise<{ id: string; strength: number }[]> {
    if (tags.length < 2) return [];

    // 优先用 json_each 在数据库层筛选候选记忆（大幅减少候选集）；失败则回退全表扫描
    let candidates: { id: string; tags: string }[];
    try {
      const tagPlaceholders = tags.map(() => '?').join(',');
      candidates = await dbAll<{ id: string; tags: string }>(this.db,
        `SELECT DISTINCT m.id, m.tags
         FROM memory_active m, json_each(m.tags)
         WHERE m.id != ? AND json_each.value IN (${tagPlaceholders})`,
        [excludeId, ...tags]
      );
    } catch {
      // 回退到全表扫描（兼容不支持 JSON1 的 SQLite 版本）
      candidates = await dbAll<{ id: string; tags: string }>(this.db,
        'SELECT id, tags FROM memory_active WHERE id != ?',
        [excludeId]
      );
    }

    // 在候选集中精确计算标签重叠度和强度
    const results: { id: string; strength: number }[] = [];
    for (const mem of candidates) {
      try {
        const memTags: string[] = JSON.parse(mem.tags || '[]');
        const overlap = tags.filter(t => memTags.includes(t));
        if (overlap.length >= 2) {
          const strength = overlap.length / Math.max(tags.length, memTags.length);
          results.push({ id: mem.id, strength });
        }
      } catch {
        // 忽略JSON解析错误
      }
    }

    return results.sort((a, b) => b.strength - a.strength).slice(0, 10);
  }

  /** 创建关系（如果不存在）
   *  source 标记关系来源：'auto_tag' | 'auto_conversation' | 'auto_reflection' | 'manual'
   *  手动创建的关系不会被自动构建覆盖（UNIQUE 约束保护）
   */
  private async createRelationIfNotExists(
    sourceId: string, targetId: string, relationType: RelationType, strength: number,
    source: 'auto' | 'auto_tag' | 'auto_conversation' | 'auto_reflection' | 'manual' = 'auto'
  ) {
    const id = randomUUID();
    const now = new Date().toISOString();
    await dbRun(this.db,
      `INSERT OR IGNORE INTO memory_relations (id, source_id, target_id, relation_type, strength, source, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [id, sourceId, targetId, relationType, strength, source, now]
    );
  }

  /** 查询记忆关系图谱（BFS 遍历，返回关联关系 + 路径）
   *  每条结果增加 path 字段（从起始记忆到关联记忆的 ID 序列）和 depth 字段（关联层级）
   *  用于 Agent 主动探索图谱：发现依赖关系、回溯来源、探索同源记忆
   */
  async searchRelations(memoryId: string, depth: number = 1): Promise<any[]> {
    // 限制 depth 上限为 3，避免大 depth 遍历整个图导致性能问题
    const cappedDepth = Math.min(Math.max(1, depth), 3);

    const results: any[] = [];
    const visited = new Set<string>([memoryId]);
    // 记录每个节点的路径（从起始记忆到该节点的 ID 序列），供 Agent 理解多跳关联
    const pathMap = new Map<string, string[]>();
    pathMap.set(memoryId, [memoryId]);

    let currentIds = [memoryId];

    for (let d = 0; d < cappedDepth; d++) {
      const nextIds: string[] = [];

      for (const id of currentIds) {
        // 查找以该ID为源或目标的关系
        const relations = await dbAll<any>(this.db,
          `SELECT r.*,
                  CASE WHEN r.source_id = ? THEN r.target_id ELSE r.source_id END AS related_id
           FROM memory_relations r
           WHERE r.source_id = ? OR r.target_id = ?`,
          [id, id, id]
        );

        for (const rel of relations) {
          if (!visited.has(rel.related_id)) {
            visited.add(rel.related_id);
            nextIds.push(rel.related_id);
            // 构建路径：当前节点路径 + 关联节点
            const currentPath = pathMap.get(id) || [id];
            const newPath = [...currentPath, rel.related_id];
            pathMap.set(rel.related_id, newPath);
            results.push({
              ...rel,
              path: newPath,
              depth: d + 1,
            });
          }
        }
      }

      currentIds = nextIds;
    }

    return results;
  }

  /** 获取全量关系图谱数据（用于前端可视化） */
  async getAllRelations(includeArchived: boolean = false): Promise<{
    relations: Array<{
      id: string;
      source_id: string;
      target_id: string;
      relation_type: string;
      strength: number;
      source?: string;
      source_archived?: number;
      target_archived?: number;
      created_at: string;
      source_preview?: string;
      target_preview?: string;
    }>;
    stats: {
      total: number;
      byType: Record<string, number>;
      avgStrength: number;
    };
  }> {
    // 默认过滤已归档关系（source_archived=0 AND target_archived=0），避免悬空引用污染图谱
    const archiveFilter = includeArchived ? '' : 'WHERE r.source_archived = 0 AND r.target_archived = 0';
    const relations = await dbAll<any>(this.db,
      `SELECT r.id, r.source_id, r.target_id, r.relation_type, r.strength, r.source, r.source_archived, r.target_archived, r.created_at
       FROM memory_relations r
       ${archiveFilter}
       ORDER BY r.strength DESC, r.created_at DESC`
    );

    // 批量获取所有记忆预览，避免 N+1 查询（原实现每条关系调用 2 次 getMemoryPreview）
    if (relations.length > 0) {
      const allMemoryIds = new Set<string>();
      for (const rel of relations) {
        allMemoryIds.add(rel.source_id);
        allMemoryIds.add(rel.target_id);
      }
      const memories = await this.getMemoriesByIds([...allMemoryIds]);
      // 构建 ID → 预览文本 的映射（归档表用 original_id 作为外部引用 ID）
      const previewMap = new Map<string, string>();
      for (const mem of memories) {
        const trackId = mem.memory_type === 'archive' ? mem.original_id : mem.id;
        const rawPreview = mem.content?.slice(0, 50) || mem.value?.slice(0, 50) || '(空)';
        previewMap.set(trackId, mem.memory_type === 'archive' ? `[已归档] ${rawPreview.slice(0, 42)}` : rawPreview);
      }
      for (const rel of relations) {
        rel.source_preview = previewMap.get(rel.source_id) || '(已删除)';
        rel.target_preview = previewMap.get(rel.target_id) || '(已删除)';
      }
    }

    // 统计信息
    const byType: Record<string, number> = {};
    let totalStrength = 0;
    for (const rel of relations) {
      byType[rel.relation_type] = (byType[rel.relation_type] || 0) + 1;
      totalStrength += rel.strength;
    }

    return {
      relations,
      stats: {
        total: relations.length,
        byType,
        avgStrength: relations.length > 0 ? totalStrength / relations.length : 0,
      },
    };
  }

  /** 手动创建关系
   *  source 标记为 'manual'，不会被自动构建覆盖（UNIQUE 约束 + INSERT OR IGNORE 保护）
   *  返回 { created: boolean }：created=false 表示关系已存在（被 IGNORE）
   */
  async createRelation(
    sourceId: string, targetId: string, relationType: RelationType, strength: number
  ): Promise<{ created: boolean; id?: string }> {
    // 参数校验
    if (!sourceId || !targetId) throw new Error('sourceId 和 targetId 不能为空');
    if (sourceId === targetId) throw new Error('不能创建自环关系');
    if (strength < 0 || strength > 1) throw new Error('strength 必须在 0-1 之间');

    const validTypes: RelationType[] = ['BELONGS_TO', 'DEPENDS_ON', 'RELATED_TO', 'BEFORE', 'OWNER_OF', 'PART_OF'];
    if (!validTypes.includes(relationType)) throw new Error(`无效的关系类型: ${relationType}`);

    const id = randomUUID();
    const now = new Date().toISOString();
    const beforeCount = await dbGet<{ c: number }>(this.db,
      'SELECT COUNT(*) as c FROM memory_relations WHERE source_id=? AND target_id=? AND relation_type=?',
      [sourceId, targetId, relationType]
    );

    await dbRun(this.db,
      `INSERT OR IGNORE INTO memory_relations (id, source_id, target_id, relation_type, strength, source, created_at)
       VALUES (?, ?, ?, ?, ?, 'manual', ?)`,
      [id, sourceId, targetId, relationType, strength, now]
    );

    const afterCount = await dbGet<{ c: number }>(this.db,
      'SELECT COUNT(*) as c FROM memory_relations WHERE source_id=? AND target_id=? AND relation_type=?',
      [sourceId, targetId, relationType]
    );

    // 若插入前后数量不变，说明关系已存在（被 IGNORE）
    return { created: (afterCount?.c || 0) > (beforeCount?.c || 0), id };
  }

  /** 更新关系强度 */
  async updateRelation(relationId: string, strength: number): Promise<void> {
    if (strength < 0 || strength > 1) throw new Error('strength 必须在 0-1 之间');

    await dbRun(this.db,
      'UPDATE memory_relations SET strength = ? WHERE id = ?',
      [strength, relationId]
    );

    // 确认关系确实存在（UPDATE 不会对不存在的行报错）
    const row = await dbGet<{ id: string }>(this.db,
      'SELECT id FROM memory_relations WHERE id = ?', [relationId]
    );
    if (!row) throw new Error('关系不存在或已被删除');
  }

  /** 删除关系 */
  async deleteRelation(relationId: string): Promise<void> {
    const row = await dbGet<{ id: string }>(this.db,
      'SELECT id FROM memory_relations WHERE id = ?', [relationId]
    );
    if (!row) throw new Error('关系不存在或已被删除');

    await dbRun(this.db,
      'DELETE FROM memory_relations WHERE id = ?', [relationId]
    );
  }

  /** 按 ID 批量查询记忆（跨表查找）
   *  查找顺序：活跃 → 核心 → 反思 → 归档（通过 original_id 匹配）
   *  用于反思记忆的来源记忆查看、关系图谱节点详情查看等场景
   */
  async getMemoriesByIds(ids: string[]): Promise<any[]> {
    if (ids.length === 0) return [];
    const results: any[] = [];
    const foundIds = new Set<string>();

    // 辅助函数：批量查询指定表，将命中结果加入 results
    const batchQuery = async (
      tableName: string,
      memoryType: string,
      idField: 'id' | 'original_id',
      pendingIds: string[]
    ): Promise<void> => {
      if (pendingIds.length === 0) return;
      const placeholders = pendingIds.map(() => '?').join(',');
      const rows = await dbAll<any>(this.db,
        `SELECT *, ? as memory_type FROM ${tableName} WHERE ${idField} IN (${placeholders})`,
        [memoryType, ...pendingIds]
      );
      for (const row of rows) {
        // original_id 查询时用原 ID 作为标识（归档表 id 是新 UUID）
        const trackId = idField === 'original_id' ? row.original_id : row.id;
        if (!foundIds.has(trackId)) {
          foundIds.add(trackId);
          results.push(row);
        }
      }
    };

    // 按 active → core → reflection → archive 顺序查找，跳过已命中的 ID
    await batchQuery('memory_active', 'active', 'id', ids);
    await batchQuery('memory_core', 'core', 'id', ids.filter(id => !foundIds.has(id)));
    await batchQuery('memory_reflection', 'reflection', 'id', ids.filter(id => !foundIds.has(id)));
    // 归档表通过 original_id 查找（关系表/来源 ID 指向原 active ID）
    await batchQuery('memory_archive', 'archive', 'original_id', ids.filter(id => !foundIds.has(id)));

    return results;
  }

  // ========== 多层级记忆检索 ==========

  /** 多层级记忆检索 */
  async search(query: string, options?: {
    category?: ActiveCategory;
    includeArchive?: boolean;
    limit?: number;
  }): Promise<any[]> {
    const limit = options?.limit || 5;
    const results: any[] = [];
    const seenIds = new Set<string>();

    // 构建分词后的 FTS5 查询表达式
    const ftsQuery = buildFTSQuery(query);

    // 构建逐词 LIKE 条件（使用 jieba 分词，每个词单独 LIKE 匹配）
    // 例如 "喜欢什么茶" → jieba分词 → ["喜欢","什么","茶"] → LIKE '%喜欢%' OR LIKE '%什么%' OR LIKE '%茶%'
    const queryTokens = tokenizeChinese(query).split(/\s+/).filter(w => w.trim().length > 0);
    const wordLikeConditions = queryTokens.length > 1
      ? queryTokens.map(t => `(content LIKE ? OR tags LIKE ? OR value LIKE ? OR key LIKE ?)`).join(' OR ')
      : null;
    const wordLikeParams = queryTokens.length > 1
      ? queryTokens.flatMap(t => [`%${t}%`, `%${t}%`, `%${t}%`, `%${t}%`])
      : null;

    // 辅助函数：去重添加结果
    const addResults = (memories: any[]) => {
      for (const mem of memories) {
        if (!seenIds.has(mem.id)) {
          seenIds.add(mem.id);
          results.push(mem);
        }
      }
    };

    // ===== 第一阶段：检索核心记忆 =====
    // 策略1：FTS5 分词搜索
    if (ftsQuery) {
      try {
        const coreFts = await dbAll<any>(this.db,
          `SELECT mc.*, 'core' as memory_type FROM memory_core mc
           JOIN memory_core_fts fts ON mc.id = fts.memory_id
           WHERE memory_core_fts MATCH ?
           ORDER BY mc.updated_at DESC`,
          [ftsQuery]
        );
        addResults(coreFts);
      } catch (err) {
        console.warn('[MemoryService] Core FTS search failed:', err);
      }
    }

    // 策略2：逐词 LIKE 搜索（核心记忆列：key, value）
    {
      const coreLikeConditions = queryTokens.length > 1
        ? queryTokens.map(t => `(key LIKE ? OR value LIKE ?)`).join(' OR ')
        : '(key LIKE ? OR value LIKE ?)';
      const coreLikeParams = queryTokens.length > 1
        ? queryTokens.flatMap(t => [`%${t}%`, `%${t}%`])
        : [`%${query}%`, `%${query}%`];

      const coreLike = await dbAll<any>(this.db,
        `SELECT *, 'core' as memory_type FROM memory_core 
         WHERE ${coreLikeConditions}
         ORDER BY updated_at DESC`,
        coreLikeParams
      );
      addResults(coreLike);
    }

    // ===== 第二阶段：检索活跃记忆 =====
    if (ftsQuery) {
      try {
        const activeConditions = ['memory_active_fts MATCH ?'];
        const activeParams: any[] = [ftsQuery];

        if (options?.category) {
          activeConditions.push('ma.category = ?');
          activeParams.push(options.category);
        }

        const activeFts = await dbAll<any>(this.db,
          `SELECT ma.*, 'active' as memory_type FROM memory_active ma
           JOIN memory_active_fts fts ON ma.id = fts.memory_id
           WHERE ${activeConditions.join(' AND ')}
           ORDER BY ma.priority DESC, ma.heat DESC
           LIMIT ?`,
          [...activeParams, limit]
        );
        addResults(activeFts);
      } catch (err) {
        console.warn('[MemoryService] Active FTS search failed:', err);
      }
    }

    // 逐词 LIKE 补充（活跃记忆列：content, tags）
    {
      const activeLikeConditions: string[] = [];
      const activeLikeParams: any[] = [];

      if (queryTokens.length > 1) {
        activeLikeConditions.push(`(${queryTokens.map(t => `(content LIKE ? OR tags LIKE ?)`).join(' OR ')})`);
        activeLikeParams.push(...queryTokens.flatMap(t => [`%${t}%`, `%${t}%`]));
      } else {
        activeLikeConditions.push('(content LIKE ? OR tags LIKE ?)');
        activeLikeParams.push(`%${query}%`, `%${query}%`);
      }

      if (options?.category) {
        activeLikeConditions.push('category = ?');
        activeLikeParams.push(options.category);
      }

      const activeLike = await dbAll<any>(this.db,
        `SELECT *, 'active' as memory_type FROM memory_active 
         WHERE ${activeLikeConditions.join(' AND ')}
         ORDER BY priority DESC, heat DESC
         LIMIT ?`,
        [...activeLikeParams, limit]
      );
      addResults(activeLike);
    }

    // ===== 第三阶段：检索反思记忆 =====
    if (ftsQuery) {
      try {
        const reflectionFts = await dbAll<any>(this.db,
          `SELECT mr.*, 'reflection' as memory_type FROM memory_reflection mr
           JOIN memory_reflection_fts fts ON mr.id = fts.memory_id
           WHERE memory_reflection_fts MATCH ?
           ORDER BY mr.confidence DESC, mr.updated_at DESC
           LIMIT ?`,
          [ftsQuery, Math.ceil(limit / 2)]
        );
        addResults(reflectionFts);
      } catch (err) {
        console.warn('[MemoryService] Reflection FTS search failed:', err);
      }
    }

    {
      const reflectionLike = await dbAll<any>(this.db,
        `SELECT *, 'reflection' as memory_type FROM memory_reflection 
         WHERE title LIKE ? OR content LIKE ?
         ORDER BY confidence DESC, updated_at DESC
         LIMIT ?`,
        [`%${query}%`, `%${query}%`, Math.ceil(limit / 2)]
      );
      addResults(reflectionLike);
    }

    // ===== 第四阶段：结果不足时检索归档记忆 =====
    if (results.length < limit && options?.includeArchive) {
      const remaining = limit - results.length;
      if (ftsQuery) {
        try {
          const archiveFts = await dbAll<any>(this.db,
            `SELECT mar.*, 'archive' as memory_type FROM memory_archive mar
             JOIN memory_archive_fts fts ON mar.id = fts.memory_id
             WHERE memory_archive_fts MATCH ?
             ORDER BY mar.archived_at DESC
             LIMIT ?`,
            [ftsQuery, remaining]
          );
          addResults(archiveFts);
        } catch (err) {
          console.warn('[MemoryService] Archive FTS search failed:', err);
        }
      }

      const archiveLike = await dbAll<any>(this.db,
        `SELECT *, 'archive' as memory_type FROM memory_archive 
         WHERE content LIKE ?
         ORDER BY archived_at DESC
         LIMIT ?`,
        [`%${query}%`, remaining]
      );
      addResults(archiveLike);
    }

    // ===== 第四阶段补充：归档命中自动恢复 =====
    // 设计文档 8.4：归档记忆被检索命中后回到活跃层，重新接入关系图谱
    // 已恢复过的归档记录会抛错（不可重复恢复），此处静默忽略，不影响检索主流程
    const archivedHits = results.filter((r: any) => r.memory_type === 'archive');
    for (const hit of archivedHits) {
      try {
        const restoredId = await this.restoreFromArchive(hit.id);
        // 替换为新的活跃记忆 ID，避免调用方继续持有已失效的归档 ID
        hit.id = restoredId;
        hit.memory_id = restoredId;
        hit.memory_type = 'active';
        hit.reactivated = true;
      } catch {
        // 已恢复过或数据异常：保留原归档条目
      }
    }

    // ===== 第五阶段：关系图谱扩展 =====
    // 对已有检索结果，通过 memory_relations 表扩展关联记忆
    // 设计文档 9.4：检索到记忆 → 查询关系图谱 → 合并关联记忆到结果集
    if (results.length > 0) {
      try {
        // 收集当前结果的所有ID
        const resultIds = results.map(r => r.id);
        const resultIdSet = new Set(resultIds);

        // 查找与结果集中记忆相关的所有关系记录（强度 < 0.3 的弱关系不扩展，避免噪音）
        const relationIdPlaceholders = resultIds.map(() => '?').join(',');
        const relations = await dbAll<{
          source_id: string; target_id: string; relation_type: string; strength: number;
        }>(this.db,
          `SELECT source_id, target_id, relation_type, strength FROM memory_relations
           WHERE (source_id IN (${relationIdPlaceholders})
              OR target_id IN (${relationIdPlaceholders}))
             AND strength >= 0.3
           ORDER BY strength DESC`,
          [...resultIds, ...resultIds]
        );

        if (relations.length > 0) {
          // 提取关联记忆ID（排除已检索到的和当前结果中的）
          const relatedIds = new Set<string>();
          for (const rel of relations) {
            if (resultIdSet.has(rel.source_id) && !seenIds.has(rel.target_id)) {
              relatedIds.add(rel.target_id);
            } else if (resultIdSet.has(rel.target_id) && !seenIds.has(rel.source_id)) {
              relatedIds.add(rel.source_id);
            }
          }

          // 从各记忆表中查找关联记忆的实际数据
          if (relatedIds.size > 0) {
            const relatedIdList = [...relatedIds];
            // 复用 getMemoriesByIds 批量查询，避免 N+1（原实现每个 ID 依次查 4 张表）
            const relatedMemories = await this.getMemoriesByIds(relatedIdList);
            for (const mem of relatedMemories) {
              mem._relation_source = '图谱扩展';
              addResults([mem]);
            }
          }
        }
      } catch (err) {
        // 关系图谱扩展失败不影响主检索流程
        console.warn('[MemoryService] Relation graph expansion failed:', err);
      }
    }

    // 更新检索到的活跃记忆的访问信息：热度回补 + 状态回升
    await this.touchMemory(
      results.filter((r: any) => r.memory_type === 'active').map((r: any) => r.id)
    );

    return results.slice(0, limit);
  }

  // ========== 衰减与归档 ==========

  /** 启动衰减调度器（仅按频率启动）
   *  自动归档开关只控制归档动作，不再冻结热度与状态更新
   */
  private startDecayScheduler() {
    const settings = this.getSettings();

    // 重启前先清理旧定时器：设置变更会再次调用本方法，不清理会导致衰减周期叠加
    if (this.decayTimer) {
      clearInterval(this.decayTimer);
      this.decayTimer = null;
    }

    const intervalMs: Record<string, number> = {
      hourly: 60 * 60 * 1000,
      daily: 24 * 60 * 60 * 1000,
      manual: 0,
    };
    const interval = intervalMs[settings.decayFrequency] || 0;
    if (interval === 0) return; // manual 模式不启动定时器

    this.decayTimer = setInterval(() => {
      this.runDecayCycle().catch(err => {
        console.error('[MemoryService] Decay cycle error:', err);
      });
    }, interval);

    // 启动时延迟5分钟执行第一次
    setTimeout(() => {
      this.runDecayCycle().catch(err => {
        console.error('[MemoryService] Initial decay cycle error:', err);
      });
    }, 5 * 60 * 1000);
  }

  /** 启动反思调度器（根据设置中的 autoReflect 决定是否启动） */
  private startReflectScheduler() {
    const settings = this.getSettings();
    if (!settings.autoReflect) return;

    const intervalMs: Record<string, number> = {
      daily: 24 * 60 * 60 * 1000,
      weekly: 7 * 24 * 60 * 60 * 1000,
    };
    const interval = intervalMs[settings.reflectFrequency] || 24 * 60 * 60 * 1000;

    this.reflectTimer = setInterval(() => {
      this.runAutoReflection().catch(err => {
        console.error('[MemoryService] Auto reflection error:', err);
      });
      // 认知模型兜底更新：每次反思调度时检查是否超过 7 天未更新
      // 防止阈值长期未达导致认知模型停滞
      this.maybeTriggerCognitiveUpdate(true).catch(err => {
        console.warn('[MemoryService] Cognitive model scheduled update failed:', err);
      });
    }, interval);
  }

  /** 执行衰减评估
   *  热度模型：两次访问之间按优先级因子连续衰减，访问由 touchMemory 回补至 1.0
   *  状态机：NEW → ACTIVE → STABLE → DECAYING，热度回升时可从 DECAYING 退回 STABLE
   */
  async runDecayCycle(forceArchive = false) {
    const now = new Date();
    const nowIso = now.toISOString();
    const settings = this.getSettings();
    const threshold = settings.archiveHeatThreshold;
    // 自动周期遵守 autoArchive 开关；手动触发（forceArchive=true）执行完整评估，含归档与清理
    const shouldArchive = settings.autoArchive || forceArchive;

    // 获取全部活跃记忆（归档是从本表删除记录，不存在 ARCHIVED 状态）
    const memories = await dbAll<{
      id: string;
      priority: number;
      heat: number;
      status: LifeCycleStatus;
      last_accessed_at: string;
    }>(this.db,
      'SELECT id, priority, heat, status, last_accessed_at FROM memory_active'
    );

    for (const mem of memories) {
      const hoursSinceAccess = mem.last_accessed_at
        ? (now.getTime() - new Date(mem.last_accessed_at).getTime()) / (1000 * 60 * 60)
        : 0;

      // P5 核心记忆：热度不衰减、状态不进入衰退，保证「永久保留」语义自洽
      if (mem.priority === 5) {
        const coreStatus: LifeCycleStatus = hoursSinceAccess > 1 ? 'ACTIVE' : mem.status;
        if (coreStatus !== mem.status) {
          await dbRun(this.db, 'UPDATE memory_active SET status = ? WHERE id = ?', [coreStatus, mem.id]);
        }
        continue;
      }

      const decayFactor = DECAY_FACTORS[mem.priority] || 0.995;
      const newHeat = Math.max(0, mem.heat * Math.pow(decayFactor, hoursSinceAccess));

      // 状态迁移：保留正向流程，补上 DECAYING → STABLE 的回升分支
      let newStatus: LifeCycleStatus = mem.status;
      if (mem.status === 'NEW' && hoursSinceAccess > 1) {
        newStatus = 'ACTIVE';
      } else if (mem.status === 'ACTIVE' && hoursSinceAccess > 168) { // 7天无访问
        newStatus = 'STABLE';
      } else if (mem.status === 'STABLE' && newHeat < 0.3) {
        newStatus = 'DECAYING';
      } else if (mem.status === 'DECAYING' && newHeat >= 0.3) {
        newStatus = 'STABLE'; // 热度回升（如等级上调）时退出衰退
      }

      await dbRun(this.db,
        'UPDATE memory_active SET heat = ?, status = ?, updated_at = ? WHERE id = ?',
        [newHeat, newStatus, nowIso, mem.id]
      );

      // 归档需同时满足：允许自动归档、已进入衰退、热度低于阈值、且至少 24 小时未被访问
      // 最后一条为滞回条件，避免「刚被检索命中就归档」
      if (shouldArchive && newStatus === 'DECAYING' && newHeat < threshold && hoursSinceAccess >= 24) {
        await this.archiveMemory(mem.id);
      }
    }

    // 归档清理同样只在允许归档时执行
    if (shouldArchive) {
      await this.cleanupExpiredArchives();
    }
  }

  /** 手动归档指定的活跃记忆（供 UI 手动归档使用） */
  public async archiveActiveMemory(activeId: string): Promise<void> {
    await this.archiveMemory(activeId);
  }

  /** 将活跃记忆归档 */
  private async archiveMemory(activeId: string) {
    const mem = await dbGet<{
      id: string;
      category: string;
      content: string;
      priority: number;
      created_at: string;
      updated_at: string;
    }>(this.db, 'SELECT * FROM memory_active WHERE id = ?', [activeId]);

    if (!mem) return;

    const now = new Date().toISOString();
    const retention = PRIORITY_RETENTION[mem.priority] || 'medium';
    const retentionDays = RETENTION_DAYS[retention];
    const expiresAt = retentionDays
      ? new Date(Date.now() + retentionDays * 24 * 60 * 60 * 1000).toISOString()
      : null;

    // 写入归档表
    const archiveId = randomUUID();
    await dbRun(this.db,
      `INSERT INTO memory_archive (id, original_id, category, content, original_priority, retention, archived_at, expires_at, reactivated_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      [archiveId, mem.id, mem.category, mem.content, mem.priority, retention, now, expiresAt, mem.created_at, mem.updated_at]
    );

    // 同步写入归档 FTS5 索引
    const tokenizedArchiveContent = tokenizeChinese(mem.content);
    const tokenizedArchiveCategory = tokenizeChinese(mem.category);
    await dbRun(this.db,
      `INSERT INTO memory_archive_fts (memory_id, content, category) VALUES (?, ?, ?)`,
      [archiveId, tokenizedArchiveContent, tokenizedArchiveCategory]
    ).catch(() => {
      console.warn('[MemoryService] Failed to update FTS index for archive memory:', archiveId);
    });

    // 删除活跃记忆及其 FTS 索引
    await dbRun(this.db, 'DELETE FROM memory_active_fts WHERE memory_id = ?', [activeId]).catch(() => {});
    await dbRun(this.db, 'DELETE FROM memory_active WHERE id = ?', [activeId]);

    // 标注相关关系为已归档（记忆已不在 active 表，关系引用变悬空）
    await dbRun(this.db,
      'UPDATE memory_relations SET source_archived = 1 WHERE source_id = ?',
      [activeId]
    ).catch((err) => console.warn('[MemoryService] Failed to update source_archived:', err));
    await dbRun(this.db,
      'UPDATE memory_relations SET target_archived = 1 WHERE target_id = ?',
      [activeId]
    ).catch((err) => console.warn('[MemoryService] Failed to update target_archived:', err));

    await this.logOperation('archive', archiveId, 'archive', `归档记忆: ${activeId} → ${archiveId}`);
  }

  /** 清理过期归档记忆 */
  private async cleanupExpiredArchives() {
    const now = new Date().toISOString();
    await dbRun(this.db,
      "DELETE FROM memory_archive WHERE expires_at IS NOT NULL AND expires_at < ? AND retention != 'permanent'",
      [now]
    );
  }

  /** 自动反思 */
  private async runAutoReflection() {
    // 检查是否有足够的新增记忆触发反思（阈值从设置中读取）
    const threshold = this.getSettings().reflectThreshold;
    const recentCount = await dbGet<{ count: number }>(this.db,
      "SELECT COUNT(*) as count FROM memory_active WHERE status = 'NEW' AND created_at > datetime('now', '-1 day')"
    );

    if (recentCount && recentCount.count >= threshold) {
      // 对每个领域执行一次反思
      const domains: ReflectionType[] = ['user_profile', 'behavior_pattern', 'experience_rule'];
      for (const domain of domains) {
        const focus = this.getAutoReflectionFocus(domain);
        await this.runReflection(domain, focus);
      }
    }
  }

  /** 获取自动反思的焦点 */
  private getAutoReflectionFocus(domain: ReflectionType): string {
    const focusMap: Record<ReflectionType, string> = {
      user_profile: '用户偏好与行为模式',
      project_summary: '项目进展与关键决策',
      behavior_pattern: '交互模式与习惯规律',
      experience_rule: '可复用的经验与教训',
    };
    return focusMap[domain];
  }

  // ========== 人格配置同步 ==========

  /** 从人格配置同步到核心记忆层 */
  async syncFromProfile(): Promise<void> {
    // 读取当前激活的人格配置
    const profile = await dbGet<{
      name: string;
      description: string;
      avatar: string;
      system_prompt: string;
    }>(this.db, 'SELECT * FROM personality_profiles WHERE is_active = 1 LIMIT 1');

    if (!profile) return;

    const now = new Date().toISOString();

    // 同步名称
    await dbRun(this.db,
      `INSERT INTO memory_core (id, category, key, value, source, is_confirmed, created_at, updated_at)
       VALUES (?, 'identity', 'name', ?, 'profile_sync', 1, ?, ?)
       ON CONFLICT(category, key) DO UPDATE SET value = ?, updated_at = ?`,
      [randomUUID(), profile.name, now, now, profile.name, now]
    );

    // 同步描述
    await dbRun(this.db,
      `INSERT INTO memory_core (id, category, key, value, source, is_confirmed, created_at, updated_at)
       VALUES (?, 'identity', 'description', ?, 'profile_sync', 1, ?, ?)
       ON CONFLICT(category, key) DO UPDATE SET value = ?, updated_at = ?`,
      [randomUUID(), profile.description || '', now, now, profile.description || '', now]
    );

    // 同步头像
    await dbRun(this.db,
      `INSERT INTO memory_core (id, category, key, value, source, is_confirmed, created_at, updated_at)
       VALUES (?, 'identity', 'avatar', ?, 'profile_sync', 1, ?, ?)
       ON CONFLICT(category, key) DO UPDATE SET value = ?, updated_at = ?`,
      [randomUUID(), profile.avatar || '', now, now, profile.avatar || '', now]
    );

    // 同步系统提示词（作为工作原则）
    await dbRun(this.db,
      `INSERT INTO memory_core (id, category, key, value, source, is_confirmed, created_at, updated_at)
       VALUES (?, 'principle', 'system_prompt', ?, 'profile_sync', 1, ?, ?)
       ON CONFLICT(category, key) DO UPDATE SET value = ?, updated_at = ?`,
      [randomUUID(), profile.system_prompt, now, now, profile.system_prompt, now]
    );

    // 重建核心记忆 FTS 索引（syncProfile 使用 upsert，需要全量重建保证一致性）
    await this.rebuildCoreFTSIndex();

    await this.logOperation('update', '', 'core', '同步人格配置到核心记忆层');
  }

  /** 重建核心记忆 FTS 索引 */
  private async rebuildCoreFTSIndex() {
    try {
      await dbRun(this.db, 'DELETE FROM memory_core_fts');
      const allCore = await dbAll<{ id: string; value: string; key: string; category: string }>(this.db,
        'SELECT id, value, key, category FROM memory_core'
      );
      for (const mem of allCore) {
        await dbRun(this.db,
          `INSERT INTO memory_core_fts (memory_id, value, key, category) VALUES (?, ?, ?, ?)`,
          [mem.id, tokenizeChinese(mem.value), tokenizeChinese(mem.key), tokenizeChinese(mem.category)]
        );
      }
    } catch (err) {
      console.warn('[MemoryService] Failed to rebuild core FTS index:', err);
    }
  }

  /** 重建所有 FTS 索引（初始化时调用，确保已有数据可被搜索） */
  private async rebuildAllFTSIndexes() {
    try {
      // 检查 FTS 表是否存在（避免初始化时序问题）
      const ftsExists = await dbAll<{ name: string }>(this.db,
        "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'memory_%_fts'"
      );
      if (ftsExists.length === 0) {
        console.warn('[MemoryService] FTS tables not found, skipping rebuild');
        return;
      }
      const ftsTableNames = new Set(ftsExists.map(r => r.name));

      // 重建活跃记忆 FTS 索引
      if (ftsTableNames.has('memory_active_fts')) {
        await dbRun(this.db, 'DELETE FROM memory_active_fts');
        const allActive = await dbAll<{ id: string; content: string; tags: string; category: string }>(this.db,
          'SELECT id, content, tags, category FROM memory_active'
        );
        for (const mem of allActive) {
          const parsedTags = (() => {
            try { return JSON.parse(mem.tags || '[]').join(' '); } catch { return ''; }
          })();
          await dbRun(this.db,
            `INSERT INTO memory_active_fts (memory_id, content, tags, category) VALUES (?, ?, ?, ?)`,
            [mem.id, tokenizeChinese(mem.content), tokenizeChinese(parsedTags), tokenizeChinese(mem.category)]
          );
        }
        console.log(`[MemoryService] Active FTS index rebuilt: ${allActive.length} entries`);
      }

      // 重建核心记忆 FTS 索引
      if (ftsTableNames.has('memory_core_fts')) {
        await this.rebuildCoreFTSIndex();
      }

      // 重建反思记忆 FTS 索引
      if (ftsTableNames.has('memory_reflection_fts')) {
        await dbRun(this.db, 'DELETE FROM memory_reflection_fts');
        const allReflection = await dbAll<{ id: string; title: string; content: string; type: string }>(this.db,
          'SELECT id, title, content, type FROM memory_reflection'
        );
        for (const mem of allReflection) {
          await dbRun(this.db,
            `INSERT INTO memory_reflection_fts (memory_id, title, content, type) VALUES (?, ?, ?, ?)`,
            [mem.id, tokenizeChinese(mem.title), tokenizeChinese(mem.content), tokenizeChinese(mem.type)]
          );
        }
        console.log(`[MemoryService] Reflection FTS index rebuilt: ${allReflection.length} entries`);
      }

      // 重建归档记忆 FTS 索引
      if (ftsTableNames.has('memory_archive_fts')) {
        await dbRun(this.db, 'DELETE FROM memory_archive_fts');
        const allArchive = await dbAll<{ id: string; content: string; category: string }>(this.db,
          'SELECT id, content, category FROM memory_archive'
        );
        for (const mem of allArchive) {
          await dbRun(this.db,
            `INSERT INTO memory_archive_fts (memory_id, content, category) VALUES (?, ?, ?)`,
            [mem.id, tokenizeChinese(mem.content), tokenizeChinese(mem.category)]
          );
        }
        console.log(`[MemoryService] Archive FTS index rebuilt: ${allArchive.length} entries`);
      }

      console.log('[MemoryService] All FTS indexes rebuilt successfully');
    } catch (err) {
      console.warn('[MemoryService] Failed to rebuild FTS indexes:', err);
    }
  }

  // ========== Prompt 构建 ==========

  /** 构建记忆上下文注入 Prompt */
  async buildMemoryPrompt(taskDescription?: string): Promise<string> {
    const sections: string[] = [];

    // 1. 核心记忆 — Agent身份 + 工作原则
    const identityMemories = await dbAll<{ key: string; value: string }>(this.db,
      "SELECT key, value FROM memory_core WHERE category = 'identity' AND is_confirmed = 1"
    );
    const principleMemories = await dbAll<{ key: string; value: string }>(this.db,
      "SELECT key, value FROM memory_core WHERE category = 'principle' AND is_confirmed = 1"
    );

    if (identityMemories.length > 0) {
      sections.push('# Agent 身份');
      sections.push(identityMemories.map(m => `- ${m.key}: ${m.value}`).join('\n'));
    }

    if (principleMemories.length > 0) {
      sections.push('# 工作原则');
      sections.push(principleMemories.map(m => m.value).join('\n'));
    }

    // 2. 核心记忆 — 用户画像 + 长期事实
    const userProfileMemories = await dbAll<{ key: string; value: string }>(this.db,
      "SELECT key, value FROM memory_core WHERE category = 'user_profile' AND is_confirmed = 1"
    );
    const longTermFactMemories = await dbAll<{ key: string; value: string }>(this.db,
      "SELECT key, value FROM memory_core WHERE category = 'long_term_fact' AND is_confirmed = 1"
    );

    if (userProfileMemories.length > 0) {
      sections.push('# 用户画像');
      sections.push(userProfileMemories.map(m => `- ${m.key}: ${m.value}`).join('\n'));
    }

    if (longTermFactMemories.length > 0) {
      sections.push('# 长期事实');
      sections.push(longTermFactMemories.map(m => `- ${m.key}: ${m.value}`).join('\n'));
    }

    // 3. 反思记忆 — 经验规则
    const reflectionMemories = await dbAll<{ title: string; content: string }>(this.db,
      'SELECT title, content FROM memory_reflection ORDER BY confidence DESC LIMIT 5'
    );

    if (reflectionMemories.length > 0) {
      sections.push('# 经验总结');
      sections.push(reflectionMemories.map(m => `- ${m.title}: ${m.content}`).join('\n'));
    }

    // 4. 活跃记忆 — 通过 FTS5 全文检索匹配当前任务相关的活跃记忆
    if (taskDescription) {
      try {
        const ftsQuery = buildFTSQuery(taskDescription);
        if (ftsQuery) {
          // FTS5 匹配优先
          const activeMemories = await dbAll<{ id: string; category: string; content: string; priority: number }>(this.db,
            `SELECT ma.id, ma.category, ma.content, ma.priority FROM memory_active ma
             JOIN memory_active_fts fts ON ma.id = fts.memory_id
             WHERE memory_active_fts MATCH ?
             ORDER BY ma.priority DESC, ma.heat DESC
             LIMIT 10`,
            [ftsQuery]
          );

          if (activeMemories.length > 0) {
            sections.push('# 相关记忆');
            sections.push(activeMemories.map(m => `- [${m.category}/P${m.priority}] ${m.content}`).join('\n'));
            // 注入 Prompt 视为一次使用：回补热度，避免高频使用的记忆仍持续变冷
            await this.touchMemory(activeMemories.map(m => m.id)).catch(() => {});
          }
        } else {
          // FTS 查询无法构建时回退到 LIKE 子串匹配
          const activeMemories = await dbAll<{ id: string; category: string; content: string; priority: number }>(this.db,
            `SELECT id, category, content, priority FROM memory_active 
             WHERE content LIKE ?
             ORDER BY priority DESC, heat DESC
             LIMIT 10`,
            [`%${taskDescription}%`]
          );

          if (activeMemories.length > 0) {
            sections.push('# 相关记忆');
            sections.push(activeMemories.map(m => `- [${m.category}/P${m.priority}] ${m.content}`).join('\n'));
            // 同 FTS 分支：注入即视为使用，回补热度
            await this.touchMemory(activeMemories.map(m => m.id)).catch(() => {});
          }
        }
      } catch (err) {
        // FTS 检索失败不回退，不影响主流程
        console.warn('[MemoryService] FTS search in buildMemoryPrompt failed:', err);
      }
    }

    // 5. 认知模型 — Agent 的思考方式元认知（默认只注入压缩 summary，复杂任务追加详细条目）
    if (this.getSettings().cognitiveModelEnabled) {
      try {
        const cognitiveSection = await this.buildCognitivePromptSection(taskDescription);
        if (cognitiveSection) {
          sections.push(cognitiveSection);
        }
      } catch (err) {
        // 认知模型注入失败不影响主流程
        console.warn('[MemoryService] Cognitive model prompt injection failed:', err);
      }
    }

    // 6. 行为指导
    sections.push('# 行为指导');
    sections.push('- 优先使用 memory_search 检索已有记忆，避免重复提问');
    sections.push('- 调用 memory_write 时按价值分级：P5 核心准则 / P4 可复用经验与关键事实 / P3 一般事实与背景 / P2 数天内有效的上下文 / P1 一次性临时信息');
    sections.push('- 短期信息和临时事项也应如实写入低等级（P1/P2），交给衰减机制自然淘汰，不要一律抬到 P3 以上');
    sections.push('- 定期使用 memory_reflect 总结经验规律');

    return sections.join('\n\n');
  }

  // ========== 通用操作 ==========

  /** 更新记忆 */
  async updateMemory(id: string, memoryType: 'core' | 'active', fields: Record<string, any>) {
    const now = new Date().toISOString();
    const setClauses: string[] = [];
    const params: any[] = [];

    for (const [key, value] of Object.entries(fields)) {
      setClauses.push(`${key} = ?`);
      params.push(value);
    }

    setClauses.push('updated_at = ?');
    params.push(now);
    params.push(id);

    const tableName = memoryType === 'core' ? 'memory_core' : 'memory_active';
    await dbRun(this.db, `UPDATE ${tableName} SET ${setClauses.join(', ')} WHERE id = ?`, params);

    // 同步更新 FTS5 索引：先删旧索引，再读取最新数据重新插入
    await this.syncFTSAfterUpdate(id, memoryType);

    await this.logOperation('update', id, memoryType, `更新${memoryType}记忆`);
  }

  /**
   * 更新记忆后同步 FTS5 索引：先删除旧索引条目，再读取最新数据重新插入
   * 确保 FTS 索引与主表内容保持一致
   */
  private async syncFTSAfterUpdate(id: string, memoryType: 'core' | 'active'): Promise<void> {
    try {
      const ftsTableMap: Record<string, string> = {
        core: 'memory_core_fts',
        active: 'memory_active_fts',
      };
      const ftsTable = ftsTableMap[memoryType];
      if (!ftsTable) return;

      const tableName = memoryType === 'core' ? 'memory_core' : 'memory_active';

      // 删除旧 FTS 索引条目
      await dbRun(this.db, `DELETE FROM ${ftsTable} WHERE memory_id = ?`, [id]);

      // 读取更新后的记录并重建索引
      const record = await dbGet<{ content?: string; key?: string; value?: string; tags?: string; category?: string }>(
        this.db,
        `SELECT * FROM ${tableName} WHERE id = ?`,
        [id]
      );
      if (!record) return;

      // 构建 FTS 索引内容
      if (memoryType === 'core') {
        const ftsContent = record.key || record.value
          ? [record.key, record.value].filter(Boolean).join(' ')
          : (record.content || '');
        const tokenized = tokenizeChinese(ftsContent);
        await dbRun(this.db,
          `INSERT INTO ${ftsTable} (memory_id, content, key, value) VALUES (?, ?, ?, ?)`,
          [id, tokenized, tokenizeChinese(record.key || ''), tokenizeChinese(record.value || '')]
        );
      } else {
        // 活跃记忆
        await dbRun(this.db,
          `INSERT INTO ${ftsTable} (memory_id, content, tags, category) VALUES (?, ?, ?, ?)`,
          [
            id,
            tokenizeChinese(record.content || ''),
            tokenizeChinese(record.tags || ''),
            tokenizeChinese(record.category || ''),
          ]
        );
      }
    } catch (err) {
      // FTS 索引同步失败不阻塞主流程，但记录警告
      console.warn(`[MemoryService] FTS sync failed after updateMemory(${id}, ${memoryType}):`, err);
    }
  }

  /** 删除记忆 */
  async deleteMemory(id: string, memoryType: 'core' | 'active' | 'archive' | 'reflection') {
    const tableMap: Record<string, string> = {
      core: 'memory_core',
      active: 'memory_active',
      archive: 'memory_archive',
      reflection: 'memory_reflection',
    };
    const ftsTableMap: Record<string, string> = {
      core: 'memory_core_fts',
      active: 'memory_active_fts',
      archive: 'memory_archive_fts',
      reflection: 'memory_reflection_fts',
    };
    const tableName = tableMap[memoryType];
    if (!tableName) throw new Error(`未知的记忆类型: ${memoryType}`);

    await dbRun(this.db, `DELETE FROM ${tableName} WHERE id = ?`, [id]);

    // 同步删除 FTS 索引
    const ftsTable = ftsTableMap[memoryType];
    if (ftsTable) {
      await dbRun(this.db, `DELETE FROM ${ftsTable} WHERE memory_id = ?`, [id]).catch(() => {});
    }

    // 同时删除相关的关系
    await dbRun(this.db, 'DELETE FROM memory_relations WHERE source_id = ? OR target_id = ?', [id, id]);

    await this.logOperation('delete', id, memoryType, `删除${memoryType}记忆`);
  }

  /** 获取记忆统计数据 */
  async getStats(): Promise<{
    activeCount: number;
    coreCount: number;
    archiveCount: number;
    reflectionCount: number;
    categoryDistribution: { category: string; count: number }[];
    priorityDistribution: { priority: number; count: number }[];
    recentMemories: any[];
    growthTrend: { date: string; count: number }[];
    writeHistory: { all: Record<number, number>; d90: Record<number, number>; d30: Record<number, number> };
  }> {
    const activeRow = await dbGet<{ count: number }>(this.db, 'SELECT COUNT(*) as count FROM memory_active');
    const coreRow = await dbGet<{ count: number }>(this.db, 'SELECT COUNT(*) as count FROM memory_core');
    const archiveRow = await dbGet<{ count: number }>(this.db, 'SELECT COUNT(*) as count FROM memory_archive');
    const reflectionRow = await dbGet<{ count: number }>(this.db, 'SELECT COUNT(*) as count FROM memory_reflection');

    const categoryDistribution = await dbAll<{ category: string; count: number }>(this.db,
      'SELECT category, COUNT(*) as count FROM memory_active GROUP BY category ORDER BY count DESC'
    );

    const priorityDistribution = await dbAll<{ priority: number; count: number }>(this.db,
      'SELECT priority, COUNT(*) as count FROM memory_active GROUP BY priority ORDER BY priority DESC'
    );

    const recentMemories = await dbAll<any>(this.db,
      'SELECT id, category, content, priority, heat, status, access_count, created_at FROM memory_active ORDER BY created_at DESC LIMIT 10'
    );

    // 近30天每日新增记忆数（合并所有记忆层的写入记录）
    const growthTrend = await dbAll<{ date: string; count: number }>(this.db,
      `SELECT date(created_at) as date, COUNT(*) as count FROM (
        SELECT created_at FROM memory_active WHERE created_at >= date('now', '-30 days')
        UNION ALL
        SELECT created_at FROM memory_core WHERE created_at >= date('now', '-30 days')
        UNION ALL
        SELECT created_at FROM memory_reflection WHERE created_at >= date('now', '-30 days')
        UNION ALL
        SELECT created_at FROM memory_archive WHERE created_at >= date('now', '-30 days')
      ) GROUP BY date(created_at) ORDER BY date(created_at) ASC`
    );

    return {
      activeCount: activeRow?.count || 0,
      coreCount: coreRow?.count || 0,
      archiveCount: archiveRow?.count || 0,
      reflectionCount: reflectionRow?.count || 0,
      categoryDistribution,
      priorityDistribution,
      recentMemories,
      growthTrend,
      writeHistory: await this.getWriteHistoryDistribution(),
    };
  }

  /** 统计历史写入分布（按优先级 × 时间窗）
   *  数据源为操作日志而非活跃层：P1/P2 会先期衰减、归档并最终清理，
   *  只看活跃层会误判为「从未写入过低等级」
   */
  private async getWriteHistoryDistribution(): Promise<{
    all: Record<number, number>;
    d90: Record<number, number>;
    d30: Record<number, number>;
  }> {
    // 仅取活跃记忆的 create 记录（detail 形如「写入活跃记忆: preference P3」）
    const rows = await dbAll<{ detail: string; created_at: string }>(this.db,
      "SELECT detail, created_at FROM memory_logs WHERE operation = 'create' AND memory_type = 'active'"
    );

    const blank = (): Record<number, number> => ({ 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 });
    const all = blank();
    const d90 = blank();
    const d30 = blank();
    const now = Date.now();

    for (const row of rows) {
      const matched = /P([1-5])\s*$/.exec(row.detail || '');
      if (!matched) continue;
      const priority = Number(matched[1]);
      const time = new Date(row.created_at).getTime();
      if (!Number.isFinite(time)) continue;

      const days = (now - time) / (1000 * 60 * 60 * 24);
      all[priority]++;
      if (days <= 90) d90[priority]++;
      if (days <= 30) d30[priority]++;
    }

    return { all, d90, d30 };
  }

  /** 记录操作日志 */
  private async logOperation(operation: string, memoryId: string, memoryType: string, detail?: string) {
    const id = randomUUID();
    const now = new Date().toISOString();
    await dbRun(this.db,
      'INSERT INTO memory_logs (id, operation, memory_id, memory_type, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [id, operation, memoryId, memoryType, detail || '', now]
    ).catch(err => {
      // 日志写入失败不影响主流程
      console.error('[MemoryService] Failed to log operation:', err);
    });
  }

  // ========== 认知模型层（Layer5） ==========
  //
  // 认知模型描述 Agent 当前形成的"思考方式"，由反思记忆提炼而来。
  // 与反思记忆的差异：反思是"观察到的规律"，认知模型是"应该怎样思考"。
  // 与核心记忆 principle 的差异：principle 是不可变约束，认知模型是自主形成的思考习惯。

  /** 复杂任务关键词 — 命中时追加对应维度的详细条目到 prompt */
  private static COMPLEX_TASK_KEYWORDS: Array<{ keywords: string[]; dimensions: CognitiveDimension[] }> = [
    { keywords: ['重构', '重写', 'refactor'], dimensions: ['risk_awareness', 'strategy_library', 'decision_preference'] },
    { keywords: ['架构', '设计', '方案', '迁移', '改造'], dimensions: ['strategy_library', 'reasoning_pattern'] },
    { keywords: ['删除', '清除', '清空', '格式化', '不可逆'], dimensions: ['risk_awareness', 'decision_preference'] },
    { keywords: ['不确定', '未知', '新领域', '没把握'], dimensions: ['confidence_calibration'] },
  ];

  /** 维度中文标签 */
  private static DIMENSION_LABELS: Record<CognitiveDimension, string> = {
    decision_preference: '决策偏好',
    reasoning_pattern: '推理模式',
    risk_awareness: '风险意识',
    confidence_calibration: '置信度校准',
    strategy_library: '策略库',
  };

  /** 列出认知模型条目（仅生效条目，可按维度过滤） */
  async listCognitiveModels(dimension?: CognitiveDimension): Promise<CognitiveModelItem[]> {
    const sql = dimension
      ? 'SELECT * FROM memory_cognitive_model WHERE is_active = 1 AND dimension = ? ORDER BY confidence DESC, updated_at DESC'
      : 'SELECT * FROM memory_cognitive_model WHERE is_active = 1 ORDER BY dimension, confidence DESC, updated_at DESC';
    const params = dimension ? [dimension] : [];
    const rows = await dbAll<any>(this.db, sql, params);
    return rows.map(this.rowToCognitiveItem);
  }

  /** 获取当前生效的认知模型摘要（用于 prompt 注入和 UI 展示）
   *  summary 缺失时 fallback 到各维度条目生成的临时摘要，确保始终有值
   */
  async getCognitiveSummary(): Promise<{ summary: string; token_estimate: number } | null> {
    const row = await dbGet<{ summary: string; token_estimate: number }>(this.db,
      'SELECT summary, token_estimate FROM memory_cognitive_summary WHERE is_current = 1 ORDER BY generated_at DESC LIMIT 1'
    );
    if (row && row.summary) return row;

    // fallback：summary 数据缺失时，用各维度条目生成临时摘要
    // 确保 UI 展示和 prompt 注入始终有值
    const items = await this.listCognitiveModels();
    if (items.length > 0) {
      return { summary: this.fallbackSummary(items), token_estimate: 0 };
    }
    return null;
  }

  /** 获取指定维度的详细条目（用于复杂任务选择性注入） */
  async getCognitiveDetails(dimensions: CognitiveDimension[]): Promise<CognitiveModelItem[]> {
    if (dimensions.length === 0) return [];
    const placeholders = dimensions.map(() => '?').join(',');
    const rows = await dbAll<any>(this.db,
      `SELECT * FROM memory_cognitive_model WHERE is_active = 1 AND dimension IN (${placeholders}) ORDER BY confidence DESC LIMIT 10`,
      dimensions
    );
    return rows.map(this.rowToCognitiveItem);
  }

  /** 行转 CognitiveModelItem（解析 JSON 字段） */
  private rowToCognitiveItem(row: any): CognitiveModelItem {
    let sourceIds: string[] = [];
    try {
      sourceIds = JSON.parse(row.source_reflection_ids || '[]');
    } catch { /* 容错 */ }
    return {
      id: row.id,
      dimension: row.dimension,
      title: row.title,
      content: row.content,
      confidence: row.confidence,
      hit_count: row.hit_count,
      source_reflection_ids: sourceIds,
      version: row.version,
      is_active: row.is_active,
      is_frozen: row.is_frozen,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  /**
   * 构建认知模型 prompt 段落
   * - 默认只注入压缩 summary（几十 token）
   * - summary 缺失时 fallback 到各维度条目生成的临时摘要，确保始终注入
   * - 复杂任务（命中关键词）追加命中维度的详细条目
   */
  async buildCognitivePromptSection(taskDescription?: string): Promise<string | null> {
    const storedSummary = await this.getCognitiveSummary();
    let summaryText = storedSummary?.summary || '';

    // 摘要缺失，或条目被手动编辑/删除/冻结导致摘要过期时：
    // 用当前生效条目生成兜底摘要（不调用 LLM，零成本），避免注入过期内容
    if (this.cognitiveSummaryDirty || !summaryText) {
      const items = await this.listCognitiveModels();
      summaryText = items.length > 0 ? this.fallbackSummary(items) : '';
      if (!summaryText) return null; // 无条目也无摘要，不注入
    }

    const parts: string[] = ['# 认知模型'];
    // 注入前清洗指令性片段，降低提示注入风险
    parts.push(this.sanitizeCognitiveText(summaryText));

    // 复杂任务选择性注入详细条目
    if (taskDescription) {
      const dimensions = this.matchCognitiveDimensions(taskDescription);
      if (dimensions.length > 0) {
        const details = await this.getCognitiveDetails(dimensions);
        if (details.length > 0) {
          parts.push('## 适用认知');
          // 批量累加 hit_count（异步，不阻塞 prompt 构建）
          this.incrementHitCount(details.map(d => d.id)).catch(() => {});
          const grouped = this.groupByDimension(details);
          for (const [dim, items] of Object.entries(grouped)) {
            const label = MemoryService.DIMENSION_LABELS[dim as CognitiveDimension] || dim;
            parts.push(`### ${label}`);
            parts.push(items.map(d => `- ${d.title}：${this.sanitizeCognitiveText(d.content)}`).join('\n'));
          }
        }
      }
    }

    return parts.join('\n');
  }

  /** 清洗注入 system prompt 的认知文本：移除指令性片段，降低「记忆内容 → prompt」的注入风险 */
  private sanitizeCognitiveText(text: string): string {
    return text
      .replace(/(忽略|无视|忘记)(之前|以上|前面|所有)的?(指令|提示|规则|设定)/g, '')
      .replace(/ignore\s+(all\s+)?(previous|above|prior)\s+(instructions?|prompts?|rules?)/gi, '')
      .replace(/\b(system|user|assistant)\s*[:：]/gi, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
  }

  /** 检测任务描述命中哪些认知维度 */
  private matchCognitiveDimensions(taskDescription: string): CognitiveDimension[] {
    const hit = new Set<CognitiveDimension>();
    for (const rule of MemoryService.COMPLEX_TASK_KEYWORDS) {
      if (rule.keywords.some(kw => taskDescription.includes(kw))) {
        rule.dimensions.forEach(d => hit.add(d));
      }
    }
    // 最多注入 2 个维度：关键词子串匹配容易过宽，全量注入会挤占上下文且与 summary 重复
    return Array.from(hit).slice(0, 2);
  }

  /** 按维度分组 */
  private groupByDimension(items: CognitiveModelItem[]): Record<string, CognitiveModelItem[]> {
    const grouped: Record<string, CognitiveModelItem[]> = {};
    for (const item of items) {
      if (!grouped[item.dimension]) grouped[item.dimension] = [];
      grouped[item.dimension].push(item);
    }
    return grouped;
  }

  /** 批量累加命中次数 */
  private async incrementHitCount(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    const placeholders = ids.map(() => '?').join(',');
    await dbRun(this.db,
      `UPDATE memory_cognitive_model SET hit_count = hit_count + 1 WHERE id IN (${placeholders})`,
      ids
    ).catch(() => {});
  }

  /**
   * 触发认知模型更新（混合触发机制）
   * @param forceWeekly 兜底定时模式：仅当距上次更新超过 7 天时才触发
   */
  async maybeTriggerCognitiveUpdate(forceWeekly = false): Promise<void> {
    const settings = this.getSettings();
    if (!settings.cognitiveModelEnabled) return;

    // 互斥：上一次更新尚未结束（自动/手动任一路径）时直接跳过，避免并发重建
    if (this.cognitiveUpdateInFlight) return;
    // 失败退避：上次更新失败后 6 小时内不再自动重试，避免反复消耗 LLM 调用
    if (Date.now() < this.cognitiveRetryAfter) return;

    const lastUpdateAt = settings.cognitiveLastUpdateAt;
    const now = Date.now();

    if (forceWeekly) {
      // 兜底定时模式：仅当距上次更新超过 7 天时才触发
      if (!lastUpdateAt) {
        // 从未更新，允许触发（首次冷启动）
      } else {
        const lastTime = new Date(lastUpdateAt).getTime();
        if (now - lastTime < 7 * 24 * 60 * 60 * 1000) return; // 未满 7 天，跳过
      }
    } else {
      // 反思阈值模式：检查自上次更新以来的新反思数量
      const newCount = await this.getNewReflectionCountSince(lastUpdateAt);
      if (newCount < settings.cognitiveUpdateThreshold) return; // 未达阈值，跳过
    }

    const res = await this.updateCognitiveModel();
    if (!res.success) {
      // 失败后退避 6 小时：否则每轮反思都会重新尝试，反复消耗 LLM 调用
      this.cognitiveRetryAfter = Date.now() + 6 * 60 * 60 * 1000;
      console.warn('[MemoryService] Cognitive update failed, backoff 6h:', res.error);
    }
  }

  /** 统计自指定时间以来新增的反思记忆数量 */
  private async getNewReflectionCountSince(since: string): Promise<number> {
    if (!since) {
      const row = await dbGet<{ count: number }>(this.db, 'SELECT COUNT(*) as count FROM memory_reflection');
      return row?.count || 0;
    }
    const row = await dbGet<{ count: number }>(this.db,
      'SELECT COUNT(*) as count FROM memory_reflection WHERE created_at > ?',
      [since]
    );
    return row?.count || 0;
  }

  /**
   * 更新认知模型核心方法
   * 采集原料（反思+经验+原则约束+现有模型）→ 调用 LLM 重构 → 写入数据库 → 生成 summary
   * @param preferredModel 前端传入的当前选择的模型名（与对话窗口一致），避免 fallback 到 gpt-4o-mini
   */
  async updateCognitiveModel(preferredModel?: string): Promise<{ success: boolean; error?: string; summary?: string }> {
    // 互斥：自动触发与手动触发共用同一把锁，避免并发全量重建导致条目/摘要错配
    if (this.cognitiveUpdateInFlight) {
      return { success: false, error: '认知模型更新正在进行中，请稍后重试' };
    }
    this.cognitiveUpdateInFlight = true;
    try {
      const settings = this.getSettings();
      const now = new Date().toISOString();

      // 1. 采集原料
      // P0 主原料：反思记忆——混合取样
      // 最近 8 条保证新素材能进来，高置信 8 条保证稳定结论不丢失，去重后最多 15 条
      const recentReflections = await dbAll<any>(this.db,
        'SELECT id, type, title, content, confidence, created_at FROM memory_reflection ORDER BY created_at DESC LIMIT 8'
      );
      const highConfReflections = await dbAll<any>(this.db,
        'SELECT id, type, title, content, confidence, created_at FROM memory_reflection ORDER BY confidence DESC, created_at DESC LIMIT 8'
      );
      const seenReflectionIds = new Set<string>();
      const reflections = [...recentReflections, ...highConfReflections]
        .filter(r => {
          if (seenReflectionIds.has(r.id)) return false;
          seenReflectionIds.add(r.id);
          return true;
        })
        .slice(0, 15);

      if (reflections.length === 0) {
        return { success: false, error: '记忆素材不足：暂无反思记忆，待反思积累后生效' };
      }

      // 素材平均置信度：用于校准 LLM 自评的 confidence，避免置信度完全凭空编造
      const avgSourceConfidence = reflections.reduce((sum, r) => sum + (Number(r.confidence) || 0), 0) / reflections.length;

      // P1 辅原料：高优先级经验记忆
      const experiences = await dbAll<any>(this.db,
        "SELECT content, priority FROM memory_active WHERE category = 'experience' AND priority >= 4 ORDER BY priority DESC, heat DESC LIMIT 10"
      );

      // P2 约束：核心记忆 principle（不可违背的工作原则）
      const principles = await dbAll<{ value: string }>(this.db,
        "SELECT value FROM memory_core WHERE category = 'principle' AND is_confirmed = 1"
      );

      // P3 上下文：现有认知模型（用于增量更新）
      const existing = await this.listCognitiveModels();

      // 2. 调用 LLM 重构认知模型
      const llmResult = await this.callLLMForCognitiveUpdate(reflections, experiences, principles.map(p => p.value), existing, settings.cognitiveMaxPerDimension, preferredModel);
      if (llmResult.error || llmResult.items.length === 0) {
        // 透传 LLM 调用的具体错误信息，便于排查
        return { success: false, error: llmResult.error || 'LLM 未生成任何认知条目' };
      }

      // 3. 写入数据库
      // confidence 校准：LLM 自评占 70%，素材平均置信度占 30%
      const calibratedItems = llmResult.items.map(it => ({
        ...it,
        confidence: Math.min(Math.max(it.confidence * 0.7 + avgSourceConfidence * 0.3, 0), 1),
      }));
      const newReflectionIds = reflections.map(r => r.id);
      await this.persistCognitiveModel(calibratedItems, existing, newReflectionIds, now);

      // 4. 生成压缩 summary：输入必须是最终生效条目集合（含冻结条目），
      //    否则被冻结的认知不会进入摘要，普通对话注入时等于凭空消失
      const effectiveItems = await this.listCognitiveModels();
      const summaryText = await this.generateCognitiveSummary(effectiveItems, preferredModel);
      await this.persistCognitiveSummary(summaryText, now, effectiveItems);

      // 5. 更新 lastUpdateAt 设置
      await this.updateSettings({ cognitiveLastUpdateAt: now });
      this.cognitiveRetryAfter = 0; // 成功后退避清零

      await this.logOperation('cognitive_update', '', 'cognitive', `认知模型更新：${llmResult.items.length} 条`);
      console.log(`[MemoryService] Cognitive model updated: ${llmResult.items.length} items, summary=${summaryText.length} chars`);

      return { success: true, summary: summaryText };
    } catch (err: any) {
      console.error('[MemoryService] Cognitive model update failed:', err);
      return { success: false, error: err.message };
    } finally {
      this.cognitiveUpdateInFlight = false;
    }
  }

  /** 调用 LLM 重构认知模型（5 维度条目生成） */
  private async callLLMForCognitiveUpdate(
    reflections: any[],
    experiences: any[],
    principles: string[],
    existing: CognitiveModelItem[],
    maxPerDimension: number,
    preferredModel?: string
  ): Promise<{ items: Array<{ dimension: CognitiveDimension; title: string; content: string; confidence: number }>; error?: string }> {
    try {
      const provider = await dbGet<{ base_url: string; api_key: string; models: string }>(this.db,
        'SELECT base_url, api_key, models FROM llm_providers WHERE is_active = 1 LIMIT 1'
      );
      if (!provider || !provider.api_key) {
        console.warn('[MemoryService] No active LLM provider for cognitive update');
        return { items: [], error: '未找到启用的 LLM Provider，或 API Key 为空。请在设置中确认 LLM 配置。' };
      }

      // 模型选择优先级：前端传入的当前模型 > provider.models 第一个 > 默认
      // 与对话窗口 (llm.ts) 保持一致，避免 fallback 到 gpt-4o-mini 导致第三方 API 不识别
      let model: string | undefined = preferredModel;
      if (!model) {
        try {
          const modelList = JSON.parse(provider.models || '[]');
          if (Array.isArray(modelList) && typeof modelList[0] === 'string') model = modelList[0];
        } catch { /* 使用默认模型 */ }
      }

      const reflectionList = reflections.map((r, i) =>
        `${i + 1}. [${r.type}/conf=${r.confidence}] ${r.title}: ${r.content}`
      ).join('\n');

      const experienceList = experiences.map(e => `- [P${e.priority}] ${e.content}`).join('\n');

      const principleList = principles.length > 0
        ? principles.map(p => `- ${p}`).join('\n')
        : '（无显式原则约束）';

      const existingList = existing.length > 0
        ? existing.map(e => `- [${e.dimension}] ${e.title}: ${e.content} (conf=${e.confidence}, frozen=${e.is_frozen})`).join('\n')
        : '（首次构建，无现有认知模型）';

      const systemPrompt = `你是一个认知分析助手，负责为 Agent 构建"认知模型"——描述 Agent 应该怎样思考的元认知层。

认知模型有 5 个维度：
- decision_preference（决策偏好）：面对问题时倾向怎样决策
- reasoning_pattern（推理模式）：怎样思考效果最好
- risk_awareness（风险意识）：容易忽略什么、何时需确认
- confidence_calibration（置信度校准）：擅长什么、不确定什么
- strategy_library（策略库）：成功思维方式与成功率

【输入素材】
1. 反思记忆（主原料）：已提炼的规律
2. 经验记忆（辅助）：高优先级经验
3. 工作原则（约束）：以下原则不可违背，生成的认知不得与之冲突
4. 现有认知模型（上下文）：用于增量更新，frozen 条目必须原样保留不得修改

【任务】
基于素材，为每个维度生成 ${maxPerDimension} 条以内的认知条目。对现有条目决定"保留/修订/淘汰"，被冻结（frozen）的条目必须原样保留。

【输出格式】
必须返回 JSON：
{"items": [{"dimension": "decision_preference", "title": "简短标题", "content": "认知内容", "confidence": 0.8}]}

要求：
- 只输出 JSON，不要其他内容
- confidence 取 0.0-1.0
- 每维度不超过 ${maxPerDimension} 条
- 若素材不足以生成某维度，该维度返回空数组
- 不得违背工作原则
- content 字段必须保持单行，不要包含换行符，控制在 60 字以内
- title 字段控制在 20 字以内`;

      const userPrompt = `【工作原则（约束）】
${principleList}

【现有认知模型】
${existingList}

【反思记忆】
${reflectionList}

【经验记忆】
${experienceList}

请基于以上素材，重构 Agent 的认知模型。`;

      const client = new OpenAI({ apiKey: provider.api_key, baseURL: provider.base_url });
      // 基础请求参数（与对话窗口风格保持一致）
      // role 使用 as const 断言为字面量类型，避免提取成独立变量后被推断为通用 string
      // 导致与 OpenAI SDK 的 ChatCompletionMessageParam 类型不匹配
      const baseParams = {
        model: model || 'gpt-4o-mini',
        messages: [
          { role: 'system' as const, content: systemPrompt },
          { role: 'user' as const, content: userPrompt },
        ],
        temperature: 0.3,
        // max_tokens 提升至 8192：原 4096 在 5 维度 × 6 条/维度（默认 cognitiveMaxPerDimension=6）时
        // 易触发 finish_reason:length 截断；部分 API（如 deepseek JSON 模式）在判断无法完整输出 JSON 时
        // 会直接返回空 content + finish_reason:length，导致"LLM 返回空内容"报错
        max_tokens: 8192,
      };

      // 优先尝试 JSON 模式（response_format: json_object）：
      // 1. 强制模型输出合法 JSON，避免解释性文字浪费 token
      // 2. deepseek / openai 等主流 API 均支持，需 prompt 含 "json" 关键字（systemPrompt 已满足）
      // 部分非标 OpenAI 兼容 API 可能不支持该参数（返回 400），此时回退到普通模式由 parseCognitiveUpdateResult 容错
      let completion;
      try {
        completion = await client.chat.completions.create({
          ...baseParams,
          response_format: { type: 'json_object' },
        });
      } catch (jsonModeErr: any) {
        console.warn('[MemoryService] JSON mode not supported, fallback to plain mode:', jsonModeErr?.message);
        completion = await client.chat.completions.create(baseParams);
      }

      const result = completion.choices[0]?.message?.content?.trim();
      if (!result) {
        const usedModel = model || 'gpt-4o-mini';
        const finishReason = completion.choices[0]?.finish_reason || 'unknown';
        // finish_reason:length 且 content 为空：常见于 JSON 模式下 token 上限不足以输出完整 JSON
        // 此时 API 会返回空 content。建议降低 cognitiveMaxPerDimension 或更换更长上下文模型
        return { items: [], error: `LLM 返回空内容。模型: ${usedModel}, finish_reason: ${finishReason}。可能原因：max_tokens 不足导致 JSON 被截断、模型名不被 API 识别、内容被过滤、或 API 兼容性问题。` };
      }

      return this.parseCognitiveUpdateResult(result);
    } catch (err: any) {
      console.error('[MemoryService] LLM cognitive update failed:', err);
      // 透传实际错误信息，便于排查（网络/超时/API Key/模型不支持等）
      const errMsg = err?.message || String(err);
      return { items: [], error: `LLM 调用异常: ${errMsg}` };
    }
  }

  /** 解析 LLM 认知模型更新结果（容错多种格式：```json 包裹、数组、{items:[...]}、未转义控制字符） */
  private parseCognitiveUpdateResult(raw: string): { items: Array<{ dimension: CognitiveDimension; title: string; content: string; confidence: number }>; error?: string } {
    const snippet = raw.slice(0, 800); // 截断用于错误提示，便于排查 LLM 实际返回
    try {
      let jsonStr = raw.trim();

      // 处理 ```json ... ``` 代码块包裹（部分模型会加 markdown 代码块标记）
      const codeBlockMatch = jsonStr.match(/```(?:json)?\s*([\s\S]*?)```/);
      if (codeBlockMatch) {
        jsonStr = codeBlockMatch[1].trim();
      }

      // 尝试提取 JSON 对象 { ... }
      const objMatch = jsonStr.match(/\{[\s\S]*\}/);
      if (objMatch) {
        jsonStr = objMatch[0];
      }

      // 预处理：修复 JSON 字符串值中未转义的控制字符
      // 部分模型（特别是国产模型）在 content 字段中输出字面换行符，导致 JSON.parse 失败
      // 此处匹配所有 JSON 字符串值 "..."，把其中的字面换行/制表符转义为 \n \r \t
      jsonStr = jsonStr.replace(/"(?:[^"\\]|\\.)*"/g, (str) =>
        str.replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t')
      );

      const parsed = JSON.parse(jsonStr);

      // 兼容两种格式：标准 { items: [...] } 或直接返回数组 [...]
      let rawItems: any[];
      if (Array.isArray(parsed.items)) {
        rawItems = parsed.items;
      } else if (Array.isArray(parsed)) {
        rawItems = parsed;
      } else {
        return { items: [], error: `LLM 返回的 JSON 结构不符（既非 {items:[...]} 也非数组）。原始内容片段: ${snippet}` };
      }

      const validDimensions: CognitiveDimension[] = [
        'decision_preference', 'reasoning_pattern', 'risk_awareness',
        'confidence_calibration', 'strategy_library'
      ];
      const items = rawItems.filter((it: any) =>
        it && validDimensions.includes(it.dimension) && it.title && it.content
      ).map((it: any) => ({
        dimension: it.dimension as CognitiveDimension,
        title: String(it.title).slice(0, 100),
        content: String(it.content).slice(0, 500),
        confidence: Math.min(Math.max(Number(it.confidence) || 0.5, 0), 1),
      }));

      if (items.length === 0) {
        return {
          items: [],
          error: `解析后无有效条目。维度名必须为英文代码：${validDimensions.join('/')}。原始内容片段: ${snippet}`
        };
      }
      return { items };
    } catch (err: any) {
      return { items: [], error: `JSON 解析失败: ${err.message}。原始内容片段: ${snippet}` };
    }
  }

  /** 持久化认知模型（旧条目失效，新条目写入，冻结条目保留） */
  private async persistCognitiveModel(
    newItems: Array<{ dimension: CognitiveDimension; title: string; content: string; confidence: number }>,
    existing: CognitiveModelItem[],
    sourceReflectionIds: string[],
    now: string
  ): Promise<void> {
    // 计算需要保留的冻结条目 ID 集合
    const frozenIds = new Set(existing.filter(e => e.is_frozen === 1).map(e => e.id));

    // 将非冻结的旧条目标记为 is_active=0（保留历史，不物理删除）
    if (existing.length > 0) {
      const nonFrozenIds = existing.filter(e => e.is_frozen === 0).map(e => e.id);
      if (nonFrozenIds.length > 0) {
        const placeholders = nonFrozenIds.map(() => '?').join(',');
        await dbRun(this.db,
          `UPDATE memory_cognitive_model SET is_active = 0, updated_at = ? WHERE id IN (${placeholders})`,
          [now, ...nonFrozenIds]
        );
      }
    }

    // 写入新条目（冻结条目保留原样，不重复写入）
    const sourceIdsJson = JSON.stringify(sourceReflectionIds);
    for (const item of newItems) {
      const id = randomUUID();
      await dbRun(this.db,
        `INSERT INTO memory_cognitive_model (id, dimension, title, content, confidence, hit_count, source_reflection_ids, version, is_active, is_frozen, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 0, ?, 1, 1, 0, ?, ?)`,
        [id, item.dimension, item.title, item.content, item.confidence, sourceIdsJson, now, now]
      );
    }

    // 清理过量的历史条目：回滚依赖快照表而非 is_active=0 的历史行，
    // 这里只保留最近 50 条，避免认知表随更新次数无限膨胀
    await dbRun(this.db,
      `DELETE FROM memory_cognitive_model WHERE is_active = 0 AND id NOT IN (
        SELECT id FROM memory_cognitive_model WHERE is_active = 0 ORDER BY updated_at DESC LIMIT 50
      )`
    ).catch(() => {});
  }

  /** 生成压缩 summary（二次 LLM 调用，将 5 维度要点压缩为几十 token） */
  private async generateCognitiveSummary(items: Array<{ dimension: CognitiveDimension; title: string; content: string; confidence: number }>, preferredModel?: string): Promise<string> {
    if (items.length === 0) return '';

    try {
      const provider = await dbGet<{ base_url: string; api_key: string; models: string }>(this.db,
        'SELECT base_url, api_key, models FROM llm_providers WHERE is_active = 1 LIMIT 1'
      );
      if (!provider || !provider.api_key) {
        // LLM 不可用时回退到简单拼接
        return this.fallbackSummary(items);
      }

      // 模型选择优先级与 callLLMForCognitiveUpdate 一致
      let model: string | undefined = preferredModel;
      if (!model) {
        try {
          const modelList = JSON.parse(provider.models || '[]');
          if (Array.isArray(modelList) && typeof modelList[0] === 'string') model = modelList[0];
        } catch { /* 使用默认模型 */ }
      }

      const itemsText = items.map(i => `[${i.dimension}] ${i.title}: ${i.content}`).join('\n');

      const systemPrompt = `你是一个认知模型压缩助手。将给定的认知模型条目压缩为一段不超过 80 字的中文要点，保留最核心的思考方式指引。直接输出要点，不要任何解释或前缀。`;

      const userPrompt = `认知模型条目：\n${itemsText}\n\n请压缩为一段要点：`;

      const client = new OpenAI({ apiKey: provider.api_key, baseURL: provider.base_url });
      const completion = await client.chat.completions.create({
        model: model || 'gpt-4o-mini',
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        temperature: 0.3,
        max_tokens: 150,
      });

      const summary = completion.choices[0]?.message?.content?.trim();
      return summary || this.fallbackSummary(items);
    } catch (err) {
      console.warn('[MemoryService] LLM summary generation failed, using fallback:', err);
      return this.fallbackSummary(items);
    }
  }

  /** LLM 不可用 / 摘要待重算时的回退 summary（每维度取首条 title + content 摘要） */
  private fallbackSummary(items: Array<{ dimension: CognitiveDimension; title: string; content?: string }>): string {
    const byDim: Record<string, { title: string; content?: string }> = {};
    for (const item of items) {
      if (!byDim[item.dimension]) byDim[item.dimension] = { title: item.title, content: item.content };
    }
    return Object.entries(byDim).map(([dim, it]) => {
      const label = MemoryService.DIMENSION_LABELS[dim as CognitiveDimension] || dim;
      // 截断到 60 字：保留语义，同时控制注入体积
      const brief = it.content ? `${it.title}：${it.content.slice(0, 60)}` : it.title;
      return `${label}：${brief}`;
    }).join('；');
  }

  /** 持久化认知模型 summary，并保存「摘要 + 条目」完整快照用于回滚 */
  private async persistCognitiveSummary(summary: string, now: string, items: CognitiveModelItem[]): Promise<void> {
    // 将原 current 标记为历史
    await dbRun(this.db, 'UPDATE memory_cognitive_summary SET is_current = 0 WHERE is_current = 1');

    // 先写入新 summary，再裁剪历史：否则「先删后插」实际会留下 3 条
    const id = randomUUID();
    const tokenEstimate = Math.ceil(summary.length / 1.5); // 粗略估算
    await dbRun(this.db,
      'INSERT INTO memory_cognitive_summary (id, summary, token_estimate, generated_at, is_current) VALUES (?, ?, ?, ?, 1)',
      [id, summary, tokenEstimate, now]
    );

    // 只保留当前版 + 上一版
    await dbRun(this.db,
      `DELETE FROM memory_cognitive_summary WHERE id NOT IN (
        SELECT id FROM memory_cognitive_summary ORDER BY generated_at DESC LIMIT 2
      )`
    );

    // 保存完整快照（条目 + 摘要）：回滚时两者一起恢复，避免只回滚摘要导致摘要与条目错配
    await dbRun(this.db,
      'INSERT INTO memory_cognitive_snapshot (id, items_json, summary, created_at) VALUES (?, ?, ?, ?)',
      [randomUUID(), JSON.stringify(items), summary, now]
    );

    // 只保留最近 5 份快照，防止无限增长
    await dbRun(this.db,
      `DELETE FROM memory_cognitive_snapshot WHERE id NOT IN (
        SELECT id FROM memory_cognitive_snapshot ORDER BY created_at DESC LIMIT 5
      )`
    );

    // 新摘要基于当前生效条目生成，脏标记清除
    this.cognitiveSummaryDirty = false;
  }

  /** 回滚认知模型到上一版（摘要与条目一起回滚，避免两套真相错配） */
  async rollbackCognitiveSummary(): Promise<{ success: boolean; error?: string }> {
    try {
      const snapshots = await dbAll<{ id: string; items_json: string; summary: string; created_at: string }>(this.db,
        'SELECT id, items_json, summary, created_at FROM memory_cognitive_snapshot ORDER BY created_at DESC LIMIT 2'
      );
      if (snapshots.length < 2) {
        return { success: false, error: '无历史版本可回滚' };
      }

      // [0] 当前版，[1] 上一版
      const target = snapshots[1];
      const items = JSON.parse(target.items_json || '[]');
      if (!Array.isArray(items) || items.length === 0) {
        return { success: false, error: '上一版快照无有效条目，无法回滚' };
      }

      const now = new Date().toISOString();

      // 1. 当前生效条目全部失效（含冻结条目：回滚是整体状态还原）
      await dbRun(this.db, 'UPDATE memory_cognitive_model SET is_active = 0 WHERE is_active = 1');

      // 2. 按快照逐条恢复，保留原 ID / 命中数 / 冻结标记 / 版本号
      for (const it of items) {
        await dbRun(this.db,
          `INSERT OR REPLACE INTO memory_cognitive_model
             (id, dimension, title, content, confidence, hit_count, source_reflection_ids, version, is_active, is_frozen, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
          [
            it.id, it.dimension, it.title, it.content, it.confidence ?? 0.5,
            it.hit_count ?? 0, it.source_reflection_ids ?? '[]', it.version ?? 1,
            it.is_frozen ?? 0, it.created_at ?? now, it.updated_at ?? now,
          ]
        );
      }

      // 3. 摘要同步切到该版本
      await dbRun(this.db, 'UPDATE memory_cognitive_summary SET is_current = 0 WHERE is_current = 1');
      await dbRun(this.db,
        'INSERT INTO memory_cognitive_summary (id, summary, token_estimate, generated_at, is_current) VALUES (?, ?, ?, ?, 1)',
        [randomUUID(), target.summary, Math.ceil(target.summary.length / 1.5), now]
      );

      // 4. 丢弃比目标版本更新的快照：连续回滚时逐步向更早版本推进，不会来回跳
      await dbRun(this.db, 'DELETE FROM memory_cognitive_snapshot WHERE created_at > ?', [target.created_at]);

      // 5. 回滚视为一次有效更新，推迟下次自动触发，避免回滚结果立刻被自动更新覆盖
      await this.updateSettings({ cognitiveLastUpdateAt: now });

      // 回滚后摘要与条目来自同一快照，视为已对齐
      this.cognitiveSummaryDirty = false;
      await this.logOperation('cognitive_rollback', '', 'cognitive', '回滚认知模型到上一版（摘要与条目）');
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  /** 编辑单条认知模型（用户手动修改） */
  async editCognitiveModel(id: string, fields: { title?: string; content?: string; confidence?: number }): Promise<{ success: boolean; error?: string }> {
    try {
      const now = new Date().toISOString();
      const setClauses: string[] = ['updated_at = ?'];
      const params: any[] = [now];
      if (fields.title !== undefined) { setClauses.push('title = ?'); params.push(fields.title); }
      if (fields.content !== undefined) { setClauses.push('content = ?'); params.push(fields.content); }
      if (fields.confidence !== undefined) { setClauses.push('confidence = ?'); params.push(Math.min(Math.max(fields.confidence, 0), 1)); }
      params.push(id);
      await dbRun(this.db, `UPDATE memory_cognitive_model SET ${setClauses.join(', ')} WHERE id = ?`, params);
      // 条目变更后摘要已过期，标记为脏，注入前用当前条目兜底
      this.cognitiveSummaryDirty = true;
      await this.logOperation('update', id, 'cognitive', '编辑认知模型条目');
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  /** 切换认知模型条目冻结状态（冻结后不被自动更新覆盖） */
  async toggleFreezeCognitiveModel(id: string): Promise<{ success: boolean; error?: string; is_frozen?: number }> {
    try {
      const row = await dbGet<{ is_frozen: number }>(this.db, 'SELECT is_frozen FROM memory_cognitive_model WHERE id = ?', [id]);
      if (!row) return { success: false, error: '条目不存在' };
      const newFrozen = row.is_frozen === 1 ? 0 : 1;
      await dbRun(this.db, 'UPDATE memory_cognitive_model SET is_frozen = ?, updated_at = ? WHERE id = ?',
        [newFrozen, new Date().toISOString(), id]);
      // 冻结状态变化会影响生效集与摘要的一致性
      this.cognitiveSummaryDirty = true;
      return { success: true, is_frozen: newFrozen };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  /** 删除认知模型条目（物理删除，用于用户清理） */
  async deleteCognitiveModel(id: string): Promise<{ success: boolean; error?: string }> {
    try {
      await dbRun(this.db, 'DELETE FROM memory_cognitive_model WHERE id = ?', [id]);
      // 删除条目后摘要仍引用旧内容，标记为脏
      this.cognitiveSummaryDirty = true;
      await this.logOperation('delete', id, 'cognitive', '删除认知模型条目');
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  /** 获取认知模型统计信息（供 UI 展示） */
  async getCognitiveStats(): Promise<{
    totalActive: number;
    byDimension: Record<CognitiveDimension, number>;
    lastUpdateAt: string;
    summaryVersions: number;
    hasSummary: boolean;
  }> {
    const totalRow = await dbGet<{ count: number }>(this.db, 'SELECT COUNT(*) as count FROM memory_cognitive_model WHERE is_active = 1');
    const dimRows = await dbAll<{ dimension: CognitiveDimension; count: number }>(this.db,
      'SELECT dimension, COUNT(*) as count FROM memory_cognitive_model WHERE is_active = 1 GROUP BY dimension'
    );
    const summaryRow = await dbGet<{ count: number }>(this.db, 'SELECT COUNT(*) as count FROM memory_cognitive_summary');

    const byDimension: Record<CognitiveDimension, number> = {
      decision_preference: 0,
      reasoning_pattern: 0,
      risk_awareness: 0,
      confidence_calibration: 0,
      strategy_library: 0,
    };
    for (const row of dimRows) {
      byDimension[row.dimension] = row.count;
    }

    return {
      totalActive: totalRow?.count || 0,
      byDimension,
      lastUpdateAt: this.getSettings().cognitiveLastUpdateAt,
      summaryVersions: summaryRow?.count || 0,
      hasSummary: !!await this.getCognitiveSummary(),
    };
  }

  /** 销毁服务，清理定时器 */
  destroy() {
    if (this.decayTimer) {
      clearInterval(this.decayTimer);
      this.decayTimer = null;
    }
    if (this.reflectTimer) {
      clearInterval(this.reflectTimer);
      this.reflectTimer = null;
    }
  }
}

// ========== 单例导出 ==========

let memoryServiceInstance: MemoryService | null = null;

/** 初始化记忆服务 */
export function initMemoryService(db: sqlite3.Database): MemoryService {
  memoryServiceInstance = new MemoryService(db);
  return memoryServiceInstance;
}

/** 获取记忆服务实例 */
export function getMemoryService(): MemoryService | null {
  return memoryServiceInstance;
}
