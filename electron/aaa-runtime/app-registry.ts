/**
 * Application Registry — AAA 应用注册中心
 *
 * 职责：
 * 1. 管理所有 AAA 应用的元数据（内存缓存 + aaa_apps 表持久化）
 * 2. 应用注册时自动初始化存储（建表）并生成 Agent 工具
 * 3. 应用注销时清理数据表与注册记录
 * 4. 提供查询接口供前端管理界面与 IPC handler 使用
 *
 * 与其他模块协作：
 * - SchemaEngine: schema 校验与 DDL 生成
 * - SQLiteAdapter: 实际存储操作
 * - AgentToolGenerator: 为每个应用生成 CRUD Agent 工具
 * - DynamicAgentToolRegistry: 注册生成的 Agent 工具（受 enabledFunctionNames 控制）
 *
 * 已知限制：
 * DynamicAgentToolRegistry 当前未提供 unregister 方法，
 * 应用注销时其工具会保留在注册表中（但应用数据表已删除，调用会失败）。
 * 这是 Toolbox 架构的渐进式增强特性，由前端通过 syncAgentTools 控制启用。
 */

import type sqlite3 from 'sqlite3';
import type { AAAApp, AAAAppInput, SchemaDef, LayoutDef, FieldDef, ViewDef } from './types';
import { SchemaEngine, MAX_APP_COUNT, FIELD_TYPE_TO_SQLITE } from './schema-engine';
import { SQLiteAdapter } from './storage/sqlite-adapter';
import { AgentToolGenerator } from './agent-tool-generator';
import { dynamicToolRegistry } from '../toolbox-service';

// ─────────────────────────── Layout 生成与合并 ───────────────────────────

/**
 * 根据 Schema 智能推导默认 Layout
 *
 * 策略：
 * - 始终包含列表视图（list），带默认工具栏
 * - 有 image 字段 → 追加画廊视图（gallery）
 * - 有 enum 字段 → 追加看板视图（kanban），分组字段取首个 enum
 * - 有 number 字段 → 追加统计视图（statistics），对每个 number 字段求 sum
 * - 有 date/datetime 字段 → 追加时间线视图（timeline），时间字段取首个 date/datetime
 */
export function generateDefaultLayout(schema: SchemaDef): LayoutDef {
  const views: LayoutDef['views'] = [
    {
      id: 'list',
      name: '列表',
      type: 'list',
      widgets: [{ type: 'Table' }, { type: 'SearchBar' }],
      toolbar: {
        actions: [
          { id: 'create', label: '新建', icon: '+', variant: 'primary' },
        ],
      },
    },
  ];

  const hasImage = schema.fields.some(f => f.type === 'image');
  const enumFields = schema.fields.filter(f => f.type === 'enum');
  const numberFields = schema.fields.filter(f => f.type === 'number');
  const timeFields = schema.fields.filter(f => f.type === 'date' || f.type === 'datetime');

  if (hasImage) {
    views.push({
      id: 'gallery',
      name: '画廊',
      type: 'gallery',
      widgets: [{ type: 'Gallery' }],
    });
  }

  if (enumFields.length > 0) {
    views.push({
      id: 'kanban',
      name: '看板',
      type: 'kanban',
      widgets: [{ type: 'Kanban' }],
      kanbanColumnField: enumFields[0].id,
    });
  }

  if (numberFields.length > 0) {
    views.push({
      id: 'statistics',
      name: '统计',
      type: 'statistics',
      widgets: [{ type: 'Statistics' }],
      statistics: numberFields.map(f => ({
        fieldId: f.id,
        aggregator: 'sum' as const,
        label: `${f.label} 总计`,
      })),
    });
  }

  if (timeFields.length > 0) {
    views.push({
      id: 'timeline',
      name: '时间线',
      type: 'timeline',
      widgets: [{ type: 'Timeline' }],
      timeField: timeFields[0].id,
    });
  }

  return { views };
}

/**
 * 合并现有 Layout 与新推导的默认 Layout
 *
 * 策略（渐进增强 + 失效视图清理）：
 * - 保留现有 layout 中所有有效视图（用户可能自定义了视图配置）
 * - 校验视图引用的字段是否仍存在于新 schema，失效则移除该视图
 *   （如：删除 enum 字段后，引用该字段做 kanbanColumnField 的看板视图变为无效）
 * - 补充新 schema 推导出但现有 layout 中不存在的默认视图
 */
function mergeLayouts(existing: LayoutDef, generated: LayoutDef, newSchema: SchemaDef): LayoutDef {
  const existingViewIds = new Set(existing.views.map(v => v.id));
  const fieldIds = new Set(newSchema.fields.map(f => f.id));

  // 校验现有视图的引用字段是否仍存在，移除失效视图
  const validViews = existing.views.filter(view => {
    // kanban: kanbanColumnField 必须存在且为 enum 类型
    if (view.type === 'kanban' && view.kanbanColumnField && !fieldIds.has(view.kanbanColumnField)) {
      return false;
    }
    // gallery: coverField/titleField/subtitleField 引用的字段必须存在
    if (view.coverField && !fieldIds.has(view.coverField)) return false;
    if (view.titleField && !fieldIds.has(view.titleField)) return false;
    if (view.subtitleField && !fieldIds.has(view.subtitleField)) return false;
    // chart: groupField 引用的字段必须存在
    if (view.groupField && !fieldIds.has(view.groupField)) return false;
    // timeline: timeField 引用的字段必须存在
    if (view.timeField && !fieldIds.has(view.timeField)) return false;
    // statistics: 每项的 fieldId 必须存在
    if (view.statistics) {
      for (const stat of view.statistics) {
        if (!fieldIds.has(stat.fieldId)) return false;
        if (stat.groupBy && !fieldIds.has(stat.groupBy)) return false;
      }
    }
    // list: listFields 中的字段必须存在（空列表视为合法）
    if (view.listFields) {
      for (const fId of view.listFields) {
        if (!fieldIds.has(fId)) return false;
      }
    }
    return true;
  });

  const newViews = [...validViews];

  // 补充生成的默认视图中尚未存在的视图
  for (const view of generated.views) {
    if (!existingViewIds.has(view.id)) {
      newViews.push(view);
    }
  }

  return { views: newViews };
}

// ─────────────────────────── AppRegistry 类 ───────────────────────────

export class AppRegistry {
  /** 内存缓存：appId → AAAApp */
  private readonly apps = new Map<string, AAAApp>();
  /** 存储适配器 */
  private readonly storage: SQLiteAdapter;
  /** Agent 工具生成器 */
  private readonly toolGen: AgentToolGenerator;
  /** 数据库实例 */
  private readonly db: sqlite3.Database;
  /** Schema 引擎 */
  private readonly schemaEngine: SchemaEngine;
  /**
   * Agent 工具自动启用开关（对应 Toolbox 中「AI 应用工厂」模块开关）
   *
   * - true：registerAgentTools 注册定义的同时自动启用（Agent 可调用）
   * - false：仅注册工具定义，跳过自动启用（暂停语义，Agent 不可见）
   *
   * 状态来源：
   * - 启动时由 initAAARuntime 从 plugins 表恢复（防止重启后禁用状态失效）
   * - 运行时由 aaa:set-tools-enabled IPC handler 同步（onEnable/onDisable 联动）
   */
  private toolsAutoEnabled = true;

  constructor(db: sqlite3.Database, schemaEngine?: SchemaEngine) {
    this.db = db;
    this.schemaEngine = schemaEngine ?? new SchemaEngine();
    this.storage = new SQLiteAdapter(db, this.schemaEngine);
    this.toolGen = new AgentToolGenerator(this.schemaEngine);
  }

  /** 设置 Agent 工具自动启用开关（模块启用状态的唯一写入点） */
  setToolsAutoEnabled(enabled: boolean): void {
    this.toolsAutoEnabled = enabled;
  }

  /**
   * 启动时加载所有已注册应用
   *
   * 流程：
   * 1. 从 aaa_apps 表读取所有应用
   * 2. 反序列化 schema/layout/capability
   * 3. 缓存到内存
   * 4. 为每个应用生成 Agent 工具并注册到 DynamicAgentToolRegistry
   *
   * 注意：不再调用 initStorage，因为表在 register 时已创建；
   * 若数据库被外部重置，可手动调用 ensureStorageForApp 重建。
   */
  async loadAll(): Promise<void> {
    const rows = await this.dbAll<any>('SELECT * FROM aaa_apps');
    for (const row of rows) {
      try {
        const app: AAAApp = {
          id: row.id,
          name: row.name,
          icon: row.icon,
          version: row.version,
          schema: JSON.parse(row.schema),
          layout: JSON.parse(row.layout),
          capability: JSON.parse(row.capability),
          // 应用级 Agent 工具开关（旧库行为 NULL/1 → 启用，0 → 停用）
          agentToolsEnabled: row.agent_tools_enabled === 0 ? false : true,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        };
        this.apps.set(app.id, app);
        // 为已加载应用生成 Agent 工具
        this.registerAgentTools(app);
      } catch (err) {
        // 单条应用解析失败不应阻断整体启动
        console.error(`[AAARegistry] Failed to load app ${row.id}:`, err);
      }
    }
    console.log(`[AAARegistry] Loaded ${this.apps.size} AAA app(s)`);
  }

  /**
   * 注册新应用
   *
   * 流程：
   * 1. 校验 appId 合法性
   * 2. 校验 schema 结构
   * 3. 检查 appId 是否已存在
   * 4. 写入 aaa_apps 表
   * 5. 初始化存储（建表）
   * 6. 缓存到内存
   * 7. 生成并注册 Agent 工具
   *
   * @returns 完整的 AAAApp 对象（含时间戳）
   */
  async register(app: AAAAppInput): Promise<AAAApp> {
    // 1. appId 合法性
    this.schemaEngine.validateAppId(app.id);

    // 2. schema 校验
    if (!this.schemaEngine.validate(app.schema)) {
      throw new Error(`Invalid schema for app "${app.id}"`);
    }

    // 3. 重复注册检查
    if (this.apps.has(app.id)) {
      throw new Error(`应用「${app.id}」已存在，无法重复注册`);
    }

    // 4. 应用总数上限校验（防止 Agent 失控创建过多应用）
    if (this.apps.size >= MAX_APP_COUNT) {
      throw new Error(`应用数量已达上限 ${MAX_APP_COUNT}，无法继续创建`);
    }

    const now = new Date().toISOString();

    // 5. 写入 aaa_apps 表（捕获 SQLITE_CONSTRAINT 防止并发注册竞态）
    try {
      await this.dbRun(
        `INSERT INTO aaa_apps (id, name, icon, version, schema, layout, capability, agent_tools_enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        [
          app.id,
          app.name,
          app.icon || '📦',
          app.version || '1.0.0',
          JSON.stringify(app.schema),
          JSON.stringify(app.layout),
          JSON.stringify(app.capability),
          now,
          now,
        ],
      );
    } catch (err: any) {
      // SQLITE_CONSTRAINT: 并发 register 同一 appId 时，第二个 INSERT 会因 PRIMARY KEY 冲突失败
      if (err.message?.includes('CONSTRAINT') || err.message?.includes('UNIQUE')) {
        throw new Error(`应用「${app.id}」已存在，无法重复注册`);
      }
      throw err;
    }

    // 6. 初始化存储（建表）
    await this.storage.initStorage(app.id, app.schema);

    // 7. 缓存到内存
    const fullApp: AAAApp = {
      ...app,
      icon: app.icon || '📦',
      version: app.version || '1.0.0',
      createdAt: now,
      updatedAt: now,
    };
    this.apps.set(app.id, fullApp);

    // 8. 生成并注册 Agent 工具
    this.registerAgentTools(fullApp);

    console.log(`[AAARegistry] Registered app: ${app.id} (${app.name})`);
    return fullApp;
  }

  /**
   * 更新应用元数据（schema/layout/capability 等）
   *
   * 行为说明：
   * - schema 变更时，自动执行 ALTER TABLE ADD COLUMN 迁移新增字段
   * - schema 变更但未显式提供 layout 时，自动合并新 schema 推导的默认视图
   * - 显式提供 layout 时，使用传入的 layout（Agent 全权负责布局结构）
   *
   * @returns 更新后的 AAAApp
   */
  async update(appId: string, updates: Partial<Omit<AAAAppInput, 'id'>>): Promise<AAAApp> {
    const existing = this.apps.get(appId);
    if (!existing) {
      throw new Error(`应用「${appId}」不存在`);
    }

    // 如果更新了 schema，需要重新校验
    if (updates.schema && !this.schemaEngine.validate(updates.schema)) {
      throw new Error(`Invalid schema for app "${appId}"`);
    }

    // ── Schema 变更：ALTER TABLE ADD COLUMN 迁移新增字段 ──
    if (updates.schema) {
      const existingFieldMap = new Map(existing.schema.fields.map(f => [f.id, f]));
      const newFieldMap = new Map(updates.schema.fields.map(f => [f.id, f]));

      // 检测字段类型变更（SQLite 不支持 ALTER COLUMN，需拒绝以避免静默数据损坏）
      const typeChanged: string[] = [];
      for (const [fieldId, newField] of newFieldMap.entries()) {
        const oldField = existingFieldMap.get(fieldId);
        if (oldField && oldField.type !== newField.type) {
          typeChanged.push(`${fieldId}(${oldField.type}→${newField.type})`);
        }
      }
      if (typeChanged.length > 0) {
        throw new Error(
          `不支持修改字段类型（SQLite 限制）：${typeChanged.join(', ')}。` +
          `请删除原字段并新增字段，或创建新应用。`
        );
      }

      // 仅处理新增字段（ALTER TABLE ADD COLUMN）
      const newFields = updates.schema.fields.filter(f => !existingFieldMap.has(f.id));
      if (newFields.length > 0) {
        for (const field of newFields) {
          const colType = FIELD_TYPE_TO_SQLITE[field.type] ?? 'TEXT';
          await this.dbRun(
            `ALTER TABLE aaa_data_${appId} ADD COLUMN "${field.id}" ${colType}`,
          );
        }
        console.log(`[AAARegistry] Added ${newFields.length} columns to aaa_data_${appId}: ${newFields.map(f => f.id).join(', ')}`);
      }
    }

    // ── Schema 变更时自动合并 Layout ──
    // 仅当用户没有显式提供 layout 时，才根据新 schema 补充缺失的默认视图
    if (updates.schema && !updates.layout) {
      const newLayout = generateDefaultLayout(updates.schema);
      updates.layout = mergeLayouts(existing.layout, newLayout, updates.schema);
    }

    const now = new Date().toISOString();
    const setClauses: string[] = [];
    const values: any[] = [];

    // 可更新字段白名单（排除 id，id 不可更新）
    const updatableFields: (keyof Omit<AAAAppInput, 'id'>)[] = ['name', 'icon', 'version', 'schema', 'layout', 'capability'];
    for (const field of updatableFields) {
      if (updates[field] !== undefined) {
        setClauses.push(`${field} = ?`);
        // schema/layout/capability 需要序列化为 JSON 字符串
        if (field === 'schema' || field === 'layout' || field === 'capability') {
          values.push(JSON.stringify(updates[field]));
        } else {
          values.push(updates[field]);
        }
      }
    }

    if (setClauses.length === 0) {
      return existing; // 无更新
    }

    setClauses.push('updated_at = ?');
    values.push(now);
    values.push(appId);

    await this.dbRun(
      `UPDATE aaa_apps SET ${setClauses.join(', ')} WHERE id = ?`,
      values,
    );

    // 更新内存缓存
    const updatedApp: AAAApp = {
      ...existing,
      ...updates,
      updatedAt: now,
    };
    this.apps.set(appId, updatedApp);

    // 重新注册 Agent 工具（schema 可能变更）
    this.registerAgentTools(updatedApp);

    console.log(`[AAARegistry] Updated app: ${appId}`);
    return updatedApp;
  }

  /**
   * 注销应用
   *
   * 流程：
   * 1. 删除数据表 aaa_data_<appId>
   * 2. 删除 aaa_apps 表中的注册记录
   * 3. 注销 Agent 工具定义 + 移除自动启用标记
   * 4. 清除内存缓存
   */
  async unregister(appId: string): Promise<void> {
    this.schemaEngine.validateAppId(appId);

    // 1. 删除数据表
    await this.dbRun(`DROP TABLE IF EXISTS aaa_data_${appId}`);

    // 2. 删除注册记录
    await this.dbRun('DELETE FROM aaa_apps WHERE id = ?', [appId]);

    // 3. 注销 Agent 工具（同时移除工具定义和自动启用标记）
    const toolSuffixes = ['create', 'update', 'delete', 'query', 'get', 'count'];
    for (const suffix of toolSuffixes) {
      dynamicToolRegistry.unregisterExtensionTool(`${appId}_${suffix}`);
    }

    // 4. 清除缓存
    this.apps.delete(appId);

    console.log(`[AAARegistry] Unregistered app: ${appId}`);
  }

  /** 列出所有已注册应用 */
  list(): AAAApp[] {
    return Array.from(this.apps.values());
  }

  /** 获取单个应用 */
  get(appId: string): AAAApp | undefined {
    return this.apps.get(appId);
  }

  /** 获取存储适配器（供 IPC handler 调用 CRUD） */
  getStorage(): SQLiteAdapter {
    return this.storage;
  }

  /**
   * 确保应用的存储表存在（用于数据库被外部重置后的恢复）
   */
  async ensureStorageForApp(appId: string): Promise<void> {
    const app = this.apps.get(appId);
    if (!app) {
      throw new Error(`应用「${appId}」不存在`);
    }
    await this.storage.initStorage(appId, app.schema);
  }

  // ─────────────────────────── 私有辅助方法 ───────────────────────────

  /**
   * 为应用生成 Agent 工具并注册到 DynamicAgentToolRegistry
   *
   * 同一应用重复调用会覆盖旧工具（Map 特性）。
   * 工具定义始终注册（保留暂停语义，重新启用后无需重新生成）；
   * 自动启用标记仅在「模块开关 && 应用级开关」同时开启时添加，
   * 否则 Agent 看不到这些工具（两级开关状态均跨重启保持）。
   */
  private registerAgentTools(app: AAAApp): void {
    const tools = this.toolGen.generate(app, this.storage);
    const toolNames: string[] = [];
    for (const tool of tools) {
      dynamicToolRegistry.registerExtensionTool(tool);
      toolNames.push(tool.definition.function.name);
    }
    // 两级开关 AND 语义：模块禁用 或 应用级停用（agentToolsEnabled === false）时跳过自动启用
    if (this.toolsAutoEnabled && app.agentToolsEnabled !== false) {
      dynamicToolRegistry.addAutoEnabledFunctions(toolNames);
    }
  }

  /**
   * 设置单个应用的 Agent CRUD 工具暴露开关（应用级开关的唯一写入点）
   *
   * 行为：
   * 1. 持久化到 aaa_apps.agent_tools_enabled（不触碰 updated_at，应用定义未变更）
   * 2. 同步内存缓存
   * 3. 联动 DynamicAgentToolRegistry 的自动启用标记：
   *    - 停用：移除 6 个工具的标记（定义保留，Agent 不可见）
   *    - 启用：仅在模块开关开启时恢复标记（AND 语义，模块关闭时应用级开启不生效）
   *
   * @returns 更新后的 AAAApp
   */
  async setAgentToolsEnabled(appId: string, enabled: boolean): Promise<AAAApp> {
    const app = this.apps.get(appId);
    if (!app) {
      throw new Error(`应用「${appId}」不存在`);
    }

    // 1. 持久化（列带 NOT NULL DEFAULT 1，此更新恒有值）
    await this.dbRun(
      'UPDATE aaa_apps SET agent_tools_enabled = ? WHERE id = ?',
      [enabled ? 1 : 0, appId],
    );

    // 2. 同步内存缓存
    app.agentToolsEnabled = enabled;

    // 3. 联动工具注册表的自动启用标记（6 个 CRUD 工具）
    const toolSuffixes = ['create', 'update', 'delete', 'query', 'get', 'count'];
    const shouldAutoEnable = enabled && this.toolsAutoEnabled;
    for (const suffix of toolSuffixes) {
      const toolName = `${appId}_${suffix}`;
      if (shouldAutoEnable) {
        dynamicToolRegistry.addAutoEnabledFunction(toolName);
      } else {
        dynamicToolRegistry.removeAutoEnabledFunction(toolName);
      }
    }

    console.log(`[AAARegistry] Agent tools ${enabled ? 'enabled' : 'disabled'} for app: ${appId}`);
    return app;
  }

  /** 封装 db.all 为 Promise */
  private dbAll<T>(sql: string, params: any[] = []): Promise<T[]> {
    return new Promise((resolve, reject) => {
      this.db.all(sql, params, (err, rows) => {
        if (err) reject(err);
        else resolve((rows ?? []) as T[]);
      });
    });
  }

  /** 封装 db.run 为 Promise */
  private dbRun(sql: string, params: any[] = []): Promise<void> {
    return new Promise((resolve, reject) => {
      this.db.run(sql, params, (err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  }
}
