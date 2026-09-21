/**
 * 能力注册中心 - 核心服务
 *
 * 负责能力的全生命周期管理：
 * - 内存缓存：启动时从数据库加载所有能力到内存，加速发现查询
 * - 渐进式发现：Agent 通过 capability_discover 按意图查找能力
 * - 能力执行：根据执行器类型分发到 HTTP / Script 执行器
 * - CRUD 操作：增删改查能力清单
 *
 * 设计原则：
 * - 能力中心本身是 Toolbox 的一个扩展工具
 * - 注册的能力是能力中心内部管理的数据，不直接暴露为 Agent 函数
 * - Agent 只看到 capability_discover 和 capability_execute 两个函数
 */

import sqlite3 from 'sqlite3';
import { randomUUID } from 'crypto';
import type {
  CapabilityManifest,
  CapabilityRecord,
  CapabilityCategory,
  CapabilitySource,
  DiscoverResult,
  ExecuteResult,
  CapabilityAuthStatus,
  CapabilityReadiness,
  CapabilityReadinessLevel,
} from './capability-types';
import { executeHttpCapability } from './capability-executor-http';

// ========== 认证与配置完整度工具函数 ==========

/** 占位符检测正则：匹配 {{var}} 形式 */
const PLACEHOLDER_PATTERN = /\{\{(\w+)\}\}/;

/**
 * 判断字符串是否为占位符（未填写真实值）
 * - 空 / null / undefined 视为占位符
 * - 含 {{var}} 模板视为占位符
 */
function isPlaceholder(value?: string | null): boolean {
  if (!value) return true;
  return PLACEHOLDER_PATTERN.test(value);
}

/**
 * 计算能力的认证配置状态
 *
 * 判断逻辑：
 * - auth 不存在或 type 未指定 → required=false, configured=true（无认证需求）
 * - auth 存在 → 检查对应类型所需的字段是否为占位符
 *   - bearer / api_key: 检查 token
 *   - basic: 检查 username + password
 *
 * @param cap 能力清单
 * @returns 认证状态
 */
export function computeAuthStatus(cap: CapabilityManifest): CapabilityAuthStatus {
  // 仅 HTTP 执行器支持 auth
  if (cap.executor.type !== 'http') {
    return { required: false, configured: true };
  }
  const auth = cap.executor.auth;
  if (!auth) {
    return { required: false, configured: true };
  }

  const missingFields: string[] = [];

  switch (auth.type) {
    case 'bearer':
    case 'api_key':
      if (isPlaceholder(auth.token)) missingFields.push('token');
      break;
    case 'basic':
      if (isPlaceholder(auth.username)) missingFields.push('username');
      if (isPlaceholder(auth.password)) missingFields.push('password');
      break;
  }

  return {
    required: true,
    type: auth.type,
    configured: missingFields.length === 0,
    missingFields: missingFields.length > 0 ? missingFields : undefined,
  };
}

/**
 * 计算能力的整体配置完整度
 *
 * 检查项：
 * 1. 认证配置（缺失 → error，直接不可执行）
 * 2. URL 有效性（无效 → error；含占位符 → warning）
 * 3. inputSchema 完整性（缺失 → warning）
 * 4. examples 配置（缺失 → warning，建议性）
 *
 * @param cap 能力清单
 * @returns 配置完整度报告
 */
export function computeReadiness(cap: CapabilityManifest): CapabilityReadiness {
  const issues: string[] = [];
  let level: CapabilityReadinessLevel = 'ok';

  // 1. 认证检查（error 级别，缺失则不可执行）
  const authStatus = computeAuthStatus(cap);
  if (authStatus.required && !authStatus.configured) {
    issues.push(`认证未配置: 缺少 ${authStatus.missingFields?.join(', ')}`);
    level = 'error';
  }

  // 2. URL 检查（仅 HTTP 执行器）
  if (cap.executor.type === 'http') {
    const url = cap.executor.url;
    if (!url || !url.startsWith('http')) {
      issues.push('URL 无效或缺失');
      level = 'error';
    } else if (PLACEHOLDER_PATTERN.test(url)) {
      // URL 中存在未替换占位符（通常是认证占位符泄漏到 URL）
      issues.push('URL 中存在未替换占位符');
      if (level === 'ok') level = 'warning';
    }
  }

  // 3. inputSchema 检查（warning 级别）
  if (!cap.inputSchema || !cap.inputSchema.properties) {
    issues.push('inputSchema 缺失');
    if (level === 'ok') level = 'warning';
  }

  // 4. examples 检查（warning 级别，建议性）
  if (!cap.examples || cap.examples.length === 0) {
    issues.push('未配置使用示例，Agent 调用时可能参数构建困难');
    if (level === 'ok') level = 'warning';
  }

  return {
    readyToExecute: level !== 'error',
    issues,
    level,
  };
}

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

// ========== 能力注册中心类 ==========

class CapabilityRegistry {
  /** 内存缓存：id -> CapabilityManifest */
  private cache: Map<string, CapabilityManifest> = new Map();
  /** 是否已初始化 */
  private initialized = false;

  /**
   * 初始化：从数据库加载所有已启用的能力到内存缓存
   * 应在应用启动时调用
   */
  async initialize(db: sqlite3.Database): Promise<void> {
    if (this.initialized) return;

    try {
      const rows = await dbAll<CapabilityRecord>(
        db,
        'SELECT * FROM capabilities ORDER BY created_at DESC'
      );

      for (const row of rows) {
        const manifest = this.recordToManifest(row);
        if (manifest) {
          this.cache.set(manifest.id, manifest);
        }
      }

      this.initialized = true;
      console.log(`[CapabilityRegistry] Initialized with ${this.cache.size} capabilities`);
    } catch (err: any) {
      console.error('[CapabilityRegistry] Failed to initialize:', err);
    }
  }

  /**
   * 渐进式发现：根据用户意图关键词查找匹配的能力
   *
   * 匹配策略（按优先级，支持双向匹配 + 分词匹配）：
   * 1. ID 完全相等 / ID 双向包含（query 含 id 或 id 含 query）
   * 2. keywords 完全匹配（用户填写的同义词，权重高）
   * 3. 名称完全相等 / 名称双向包含
   * 4. keywords 分词匹配
   * 5. ID 分词匹配
   * 6. 名称分词匹配
   * 7. 标签双向分词匹配
   * 8. 描述分词匹配
   * 9. agentUsage 分词匹配
   * 10. 仅分类匹配（无关键词时）
   *
   * 仅返回已启用的能力，附带认证与配置完整度状态。
   */
  async discover(db: sqlite3.Database, query: string, category?: CapabilityCategory): Promise<DiscoverResult> {
    // 确保缓存已初始化
    if (!this.initialized) {
      await this.initialize(db);
    }

    const lowerQuery = query.toLowerCase().trim();

    if (!lowerQuery && !category) {
      return { found: false, message: '请提供搜索关键词或分类' };
    }

    // 分词：按空格切分，过滤空 token
    const queryTokens = lowerQuery ? lowerQuery.split(/\s+/).filter(t => t.length > 0) : [];

    // 收集所有匹配结果及其得分
    const matches: Array<{ cap: CapabilityManifest; score: number }> = [];

    for (const cap of this.cache.values()) {
      // 跳过未启用的能力
      if (!cap.enabled) continue;

      // 分类过滤
      if (category && cap.category !== category) continue;

      let score = 0;

      // 仅分类匹配（无关键词时）
      if (!lowerQuery && category) {
        score = 10;
        matches.push({ cap, score });
        continue;
      }

      const capId = cap.id.toLowerCase();
      const capName = cap.name.toLowerCase();
      const capDesc = cap.description.toLowerCase();
      const capUsage = cap.agentUsage.toLowerCase();
      const capTags = cap.tags.map(t => t.toLowerCase());
      const capKeywords = (cap.keywords || []).map(k => k.toLowerCase());

      // 1. ID 完全相等
      if (capId === lowerQuery) {
        score = Math.max(score, 100);
      }
      // 1.1 ID 双向包含（query 含 id 或 id 含 query）
      else if (capId.includes(lowerQuery) || lowerQuery.includes(capId)) {
        score = Math.max(score, 85);
      }

      // 2. keywords 完整匹配（用户填写的同义词）
      if (capKeywords.some(k => k === lowerQuery)) {
        score = Math.max(score, 95);
      }

      // 3. 名称完全相等
      if (capName === lowerQuery) {
        score = Math.max(score, 90);
      }
      // 3.1 名称双向包含
      else if (capName.includes(lowerQuery) || lowerQuery.includes(capName)) {
        score = Math.max(score, 70);
      }

      // 4-9. 分词匹配（当 queryTokens 长度 > 1 或单 token 时都适用）
      for (const token of queryTokens) {
        // 4. keywords 分词匹配（权重高于 tags）
        if (capKeywords.some(k => k.includes(token) || token.includes(k))) {
          score = Math.max(score, 65);
        }
        // 5. ID 分词匹配
        if (capId.includes(token)) {
          score = Math.max(score, 60);
        }
        // 6. 名称分词匹配
        if (capName.includes(token)) {
          score = Math.max(score, 55);
        }
        // 7. 标签双向分词匹配
        if (capTags.some(t => t.includes(token) || token.includes(t))) {
          score = Math.max(score, 50);
        }
        // 8. 描述分词匹配
        if (capDesc.includes(token)) {
          score = Math.max(score, 35);
        }
        // 9. agentUsage 分词匹配
        if (capUsage.includes(token)) {
          score = Math.max(score, 30);
        }
      }

      if (score > 0) {
        matches.push({ cap, score });
      }
    }

    if (matches.length === 0) {
      // 未命中时返回所有已启用能力概览，便于 Agent 二次决策
      // ★ A4 增强：明确提示 Agent 可调用 capability_list 浏览全部能力
      return {
        found: false,
        message: `未找到与「${query}」相关的能力。可用能力: ${this.getEnabledCapabilityOverview()}\n` +
                 `提示：如需浏览全部能力的完整概览（含配置状态），可调用 capability_list 工具；` +
                 `也可尝试更换关键词（如使用更通用的术语、英文 ID 或能力的同义词）。`,
      };
    }

    // 按匹配度降序排列，最多返回 5 个
    matches.sort((a, b) => b.score - a.score);
    const topMatches = matches.slice(0, 5);

    return {
      found: true,
      capabilities: topMatches.map(({ cap }) => ({
        id: cap.id,
        name: cap.name,
        description: cap.description,
        category: cap.category,
        agentUsage: cap.agentUsage,
        inputSchema: cap.inputSchema,
        examples: cap.examples,
        // ★ 新增：嵌入配置状态
        authStatus: computeAuthStatus(cap),
        readiness: computeReadiness(cap),
      })),
    };
  }

  /**
   * 执行能力：根据能力 ID 和输入参数执行对应的能力
   */
  async execute(db: sqlite3.Database, id: string, args: Record<string, any>): Promise<ExecuteResult> {
    // 确保缓存已初始化
    if (!this.initialized) {
      await this.initialize(db);
    }

    const cap = this.cache.get(id);
    if (!cap) {
      return { success: false, error: `能力不存在: ${id}` };
    }

    if (!cap.enabled) {
      return { success: false, error: `能力已禁用: ${id}` };
    }

    // 根据执行器类型分发
    try {
      if (cap.executor.type === 'http') {
        // ★ 从 inputSchema.required 取出必填参数列表传给执行器
        //   使执行器能区分必填/可选，可选未提供时从请求中移除对应字段
        //   注意：不用 || [] 归一化——undefined（未声明 required，保守视为全必填）
        //   与 []（显式声明全可选）在执行器中语义不同，必须原样传递
        const requiredVars = cap.inputSchema?.required;
        return await executeHttpCapability(cap.executor, args, requiredVars);
      }
      return { success: false, error: `不支持的执行器类型: ${(cap.executor as any).type}` };
    } catch (err: any) {
      return { success: false, error: `能力执行异常: ${err.message}` };
    }
  }

  // ========== CRUD 操作 ==========

  /** 获取所有能力列表 */
  async listCapabilities(db: sqlite3.Database): Promise<CapabilityManifest[]> {
    if (!this.initialized) {
      await this.initialize(db);
    }
    return Array.from(this.cache.values());
  }

  /**
   * 获取能力概览列表（轻量版，供 capability_list 工具调用）
   *
   * 与 listCapabilities 的区别：
   * - 仅返回已启用的能力（Agent 不应看到已禁用的能力）
   * - 不返回完整的 inputSchema / executor / examples 等大字段
   * - 附带 authStatus 与 readiness，让 Agent 一眼判断是否可立即执行
   * - 支持按 category 过滤
   *
   * @param db 数据库实例
   * @param category 可选分类过滤
   * @returns 概览列表
   */
  async listCapabilitiesBrief(
    db: sqlite3.Database,
    category?: CapabilityCategory
  ): Promise<Array<{
    id: string;
    name: string;
    description: string;
    category: CapabilityCategory;
    agentUsage: string;
    tags: string[];
    authStatus: CapabilityAuthStatus;
    readiness: CapabilityReadiness;
  }>> {
    if (!this.initialized) {
      await this.initialize(db);
    }

    const result: Array<{
      id: string;
      name: string;
      description: string;
      category: CapabilityCategory;
      agentUsage: string;
      tags: string[];
      authStatus: CapabilityAuthStatus;
      readiness: CapabilityReadiness;
    }> = [];

    for (const cap of this.cache.values()) {
      if (!cap.enabled) continue;
      if (category && cap.category !== category) continue;

      result.push({
        id: cap.id,
        name: cap.name,
        description: cap.description,
        category: cap.category,
        agentUsage: cap.agentUsage,
        tags: cap.tags,
        authStatus: computeAuthStatus(cap),
        readiness: computeReadiness(cap),
      });
    }

    return result;
  }

  /** 获取单个能力 */
  async getCapability(db: sqlite3.Database, id: string): Promise<CapabilityManifest | null> {
    if (!this.initialized) {
      await this.initialize(db);
    }
    return this.cache.get(id) || null;
  }

  /** 创建能力 */
  async createCapability(db: sqlite3.Database, manifest: CapabilityManifest): Promise<{ success: boolean; error?: string }> {
    try {
      // 检查 ID 是否已存在
      if (this.cache.has(manifest.id)) {
        return { success: false, error: `能力 ID 已存在: ${manifest.id}` };
      }

      const now = new Date().toISOString();
      await dbRun(db,
        `INSERT INTO capabilities (
          id, version, name, description, category, tags, keywords, enabled, is_premium,
          permissions, executor, agent_usage, input_schema, output_schema, examples,
          source, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          manifest.id,
          manifest.version,
          manifest.name,
          manifest.description,
          manifest.category,
          JSON.stringify(manifest.tags),
          JSON.stringify(manifest.keywords || []),  // ★ 新增：keywords 字段，默认空数组
          manifest.enabled ? 1 : 0,
          manifest.isPremium ? 1 : 0,
          JSON.stringify(manifest.permissions),
          JSON.stringify(manifest.executor),
          manifest.agentUsage,
          JSON.stringify(manifest.inputSchema),
          manifest.outputSchema ? JSON.stringify(manifest.outputSchema) : null,
          manifest.examples ? JSON.stringify(manifest.examples) : null,
          manifest.source || 'user',
          now,
          now,
        ]
      );

      // 更新内存缓存
      this.cache.set(manifest.id, manifest);
      console.log(`[CapabilityRegistry] Created capability: ${manifest.id}`);
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  /** 更新能力 */
  async updateCapability(db: sqlite3.Database, id: string, updates: Partial<CapabilityManifest>): Promise<{ success: boolean; error?: string }> {
    try {
      const existing = this.cache.get(id);
      if (!existing) {
        return { success: false, error: `能力不存在: ${id}` };
      }

      // 合并更新
      const updated: CapabilityManifest = { ...existing, ...updates, id }; // 不允许修改 ID

      const now = new Date().toISOString();
      await dbRun(db,
        `UPDATE capabilities SET
          version = ?, name = ?, description = ?, category = ?, tags = ?, keywords = ?,
          enabled = ?, is_premium = ?, permissions = ?, executor = ?,
          agent_usage = ?, input_schema = ?, output_schema = ?, examples = ?,
          updated_at = ?
        WHERE id = ?`,
        [
          updated.version,
          updated.name,
          updated.description,
          updated.category,
          JSON.stringify(updated.tags),
          JSON.stringify(updated.keywords || []),  // ★ 新增：keywords 字段
          updated.enabled ? 1 : 0,
          updated.isPremium ? 1 : 0,
          JSON.stringify(updated.permissions),
          JSON.stringify(updated.executor),
          updated.agentUsage,
          JSON.stringify(updated.inputSchema),
          updated.outputSchema ? JSON.stringify(updated.outputSchema) : null,
          updated.examples ? JSON.stringify(updated.examples) : null,
          now,
          id,
        ]
      );

      // 更新内存缓存
      this.cache.set(id, updated);
      console.log(`[CapabilityRegistry] Updated capability: ${id}`);
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  /** 删除能力 */
  async deleteCapability(db: sqlite3.Database, id: string): Promise<{ success: boolean; error?: string }> {
    try {
      if (!this.cache.has(id)) {
        return { success: false, error: `能力不存在: ${id}` };
      }

      await dbRun(db, 'DELETE FROM capabilities WHERE id = ?', [id]);

      // 更新内存缓存
      this.cache.delete(id);
      console.log(`[CapabilityRegistry] Deleted capability: ${id}`);
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  /** 切换能力启用/禁用状态 */
  async toggleCapability(db: sqlite3.Database, id: string, enabled: boolean): Promise<{ success: boolean; error?: string }> {
    return this.updateCapability(db, id, { enabled });
  }

  // ========== 导入导出 ==========

  /**
   * 导出能力为能力包 JSON 字符串
   * 导出时脱敏认证信息：将 auth 中的 token/password 替换为占位符
   */
  async exportCapability(db: sqlite3.Database, id: string): Promise<{ success: boolean; data?: string; error?: string }> {
    if (!this.initialized) {
      await this.initialize(db);
    }

    const cap = this.cache.get(id);
    if (!cap) {
      return { success: false, error: '能力不存在' };
    }

    // 深拷贝 manifest，脱敏认证信息
    const manifest = JSON.parse(JSON.stringify(cap)) as CapabilityManifest;

    // 脱敏：将 auth 中的敏感字段替换为占位符
    if (manifest.executor.type === 'http' && manifest.executor.auth) {
      const auth = manifest.executor.auth;
      if (auth.token) {
        auth.token = '{{API_KEY}}';
      }
      if (auth.password) {
        auth.password = '{{PASSWORD}}';
      }
    }

    // 构建能力包
    const pkg = {
      version: '1.0.0',
      manifest,
    };

    return { success: true, data: JSON.stringify(pkg, null, 2) };
  }

  /**
   * 从能力包 JSON 字符串导入能力
   * ID 冲突时自动追加时间戳后缀
   */
  async importCapability(db: sqlite3.Database, packageData: string): Promise<{ success: boolean; id?: string; error?: string }> {
    try {
      const pkg = JSON.parse(packageData);
      if (!pkg.manifest) {
        return { success: false, error: '无效的能力包：缺少 manifest 字段' };
      }

      const manifest = pkg.manifest as CapabilityManifest;
      manifest.source = 'import';

      // 兼容设计方案嵌套结构：将 executor.config 提升到 executor 层级
      // 设计格式: { executor: { type: "http", config: { url, method, ... } } }
      // 实现格式: { executor: { type: "http", url, method, ... } }
      if (manifest.executor && (manifest.executor as any).config) {
        const executorAny = manifest.executor as any;
        const config = executorAny.config;
        // 将 config 中的字段提升到 executor 层级
        const flatExecutor = { type: executorAny.type, ...config };
        manifest.executor = flatExecutor as any;
      }

      // 检查 ID 冲突，自动追加时间戳后缀
      if (this.cache.has(manifest.id)) {
        manifest.id = `${manifest.id}_${Date.now()}`;
      }

      // 确保必要字段完整
      manifest.enabled = true;
      manifest.isPremium = manifest.isPremium || false;
      manifest.permissions = manifest.permissions || [];
      manifest.version = manifest.version || '1.0.0';

      const result = await this.createCapability(db, manifest);
      if (!result.success) {
        return { success: false, error: result.error };
      }

      return { success: true, id: manifest.id };
    } catch (err: any) {
      return { success: false, error: `导入失败: ${err.message}` };
    }
  }

  // ========== 辅助方法 ==========

  /**
   * 获取所有已启用能力的概览（用于未找到时的提示）
   * 返回格式：name(id) — description，比仅返回 name(id) 更利于 Agent 二次决策
   */
  private getEnabledCapabilityOverview(): string {
    const caps = Array.from(this.cache.values()).filter(c => c.enabled);
    if (caps.length === 0) return '无';
    return caps.map(c => `${c.name}(${c.id}) — ${c.description}`).join('；');
  }

  /** 将数据库记录转换为 CapabilityManifest */
  private recordToManifest(row: CapabilityRecord): CapabilityManifest | null {
    try {
      return {
        id: row.id,
        version: row.version,
        name: row.name,
        description: row.description,
        category: row.category as CapabilityCategory,
        tags: JSON.parse(row.tags || '[]'),
        keywords: JSON.parse(row.keywords || '[]'),  // ★ 新增：解析 keywords，兼容旧数据
        enabled: row.enabled === 1,
        isPremium: row.is_premium === 1,
        permissions: JSON.parse(row.permissions || '[]'),
        executor: JSON.parse(row.executor),
        agentUsage: row.agent_usage,
        inputSchema: JSON.parse(row.input_schema),
        outputSchema: row.output_schema ? JSON.parse(row.output_schema) : undefined,
        examples: row.examples ? JSON.parse(row.examples) : undefined,
        source: (row.source as CapabilitySource) || 'user',
      };
    } catch (err: any) {
      console.error(`[CapabilityRegistry] Failed to parse capability record ${row.id}:`, err);
      return null;
    }
  }
}

/** 全局单例 */
export const capabilityRegistry = new CapabilityRegistry();
