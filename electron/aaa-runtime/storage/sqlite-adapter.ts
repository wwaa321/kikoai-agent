/**
 * SQLite Storage Adapter — AAA Runtime 存储适配器
 *
 * 职责：
 * 1. 实现 StorageAdapter 接口，提供 CRUD + 查询 + 计数能力
 * 2. 依赖 SchemaEngine 完成 DDL 生成与类型转换
 * 3. 通过参数化查询防止 SQL 注入
 *
 * 表结构：
 *   表名 = aaa_data_<appId>
 *   系统列 = id (PK), created_at, updated_at, created_by
 *   业务列 = schema.fields 映射
 *
 * 安全要点：
 * - appId 通过 SchemaEngine.validateAppId 校验（^[a-z0-9_]+$）
 * - where/like/orderBy 中的字段名必须为 schema 内合法字段或系统列
 * - 所有值通过 ? 占位符传参，禁止字符串拼接
 */

import type sqlite3 from 'sqlite3';
import { randomUUID } from 'crypto';
import type {
  SchemaDef,
  QueryOptions,
  QueryResult,
  StorageAdapter,
  FieldDef,
} from '../types';
import { SchemaEngine, DATA_ROW_SOFT_LIMIT } from '../schema-engine';

/** 字段名合法性校验正则（合法 SQLite 标识符） */
const FIELD_ID_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

/** 系统列白名单（允许在 where/orderBy 中使用） */
const SYSTEM_COLUMNS = ['id', 'created_at', 'updated_at', 'created_by'];

/** 允许排序的字段类型集合（避免在 TEXT 大字段上排序产生不必要开销，此处仍允许） */
const ALLOWED_ORDER_DIRECTIONS = new Set(['ASC', 'DESC']);

export class SQLiteAdapter implements StorageAdapter {
  private readonly db: sqlite3.Database;
  private readonly schemaEngine: SchemaEngine;

  constructor(db: sqlite3.Database, schemaEngine?: SchemaEngine) {
    this.db = db;
    // 复用外部传入的 SchemaEngine 实例，避免重复创建
    this.schemaEngine = schemaEngine ?? new SchemaEngine();
  }

  /**
   * 初始化存储：为应用创建专属数据表
   *
   * DDL 由 SchemaEngine 生成，幂等执行（CREATE TABLE IF NOT EXISTS）。
   */
  async initStorage(appId: string, schema: SchemaDef): Promise<void> {
    this.schemaEngine.validateAppId(appId);
    if (!this.schemaEngine.validate(schema)) {
      throw new Error(`Invalid schema for app "${appId}"`);
    }
    const ddl = this.schemaEngine.toCreateTableDDL(appId, schema);
    await this.run(ddl, []);
  }

  /**
   * 创建一条记录
   *
   * 流程：
   * 1. 填充默认值
   * 2. 校验数据
   * 3. 转换为 SQLite 存储格式
   * 4. 参数化 INSERT
   *
   * @returns 新建记录的 id 与转换后的业务数据（前端可直接使用）
   */
  async create(
    appId: string,
    schema: SchemaDef,
    data: Record<string, any>,
    createdBy?: string,
  ): Promise<{ id: string; data: Record<string, any> }> {
    this.schemaEngine.validateAppId(appId);

    // 数据量软上限检查（超过后仅警告，不阻断写入）
    // 使用轻量 COUNT 查询而非 this.count()，避免额外的 schema 校验开销
    const countRow = await this.get(
      `SELECT COUNT(*) AS cnt FROM ${this.tableName(appId)}`, []
    );
    const currentCount = countRow?.cnt ?? 0;
    if (currentCount >= DATA_ROW_SOFT_LIMIT) {
      console.warn(
        `[SQLiteAdapter] 应用 "${appId}" 数据量已达 ${currentCount}，超过软上限 ${DATA_ROW_SOFT_LIMIT}，建议归档旧数据`
      );
    }

    // 1. 默认值填充
    const withDefaults = this.schemaEngine.applyDefaults(data, schema);

    // 2. 数据校验
    const { valid, errors } = this.schemaEngine.validateData(withDefaults, schema);
    if (!valid) {
      throw new Error(`数据校验失败: ${errors.join('; ')}`);
    }

    // 3. 转换为存储格式
    const storageData = this.schemaEngine.toStorage(withDefaults, schema);

    // 4. 构造参数化 INSERT
    const id = randomUUID();
    const now = new Date().toISOString();
    const columns: string[] = ['id', 'created_at', 'updated_at'];
    const placeholders: string[] = ['?', '?', '?'];
    const values: any[] = [id, now, now];

    if (createdBy !== undefined) {
      columns.push('created_by');
      placeholders.push('?');
      values.push(createdBy);
    }

    for (const field of schema.fields) {
      if (storageData[field.id] !== undefined) {
        columns.push(field.id);
        placeholders.push('?');
        values.push(storageData[field.id]);
      }
    }

    const tableName = this.tableName(appId);
    const sql = `INSERT INTO ${tableName} (${columns.join(', ')}) VALUES (${placeholders.join(', ')})`;
    await this.run(sql, values);

    // 返回前端可用的业务数据（含类型转换后的值）
    const rowData: Record<string, any> = { ...withDefaults, id, created_at: now, updated_at: now };
    if (createdBy !== undefined) rowData.created_by = createdBy;
    return { id, data: rowData };
  }

  /**
   * 更新一条记录
   *
   * 仅更新 data 中提供的字段，未提供的字段保持不变。
   * 自动刷新 updated_at。
   *
   * @returns 转换后的完整记录（前端可直接使用）
   */
  async update(
    appId: string,
    schema: SchemaDef,
    id: string,
    data: Record<string, any>,
  ): Promise<Record<string, any>> {
    this.schemaEngine.validateAppId(appId);

    // 仅保留 schema 内字段，过滤系统列与非法字段
    const fieldMap = new Map<string, FieldDef>();
    for (const f of schema.fields) fieldMap.set(f.id, f);

    const updateData: Record<string, any> = {};
    for (const [key, value] of Object.entries(data)) {
      if (fieldMap.has(key)) {
        updateData[key] = value;
      }
    }

    if (Object.keys(updateData).length === 0) {
      // 无业务字段需要更新，仅刷新 updated_at
      const now = new Date().toISOString();
      await this.run(
        `UPDATE ${this.tableName(appId)} SET updated_at = ? WHERE id = ?`,
        [now, id],
      );
    } else {
      // 构造仅包含待更新字段的临时 schema（去掉 required，因为部分更新不应触发未传字段的必填校验）
      const tempSchema: SchemaDef = {
        name: schema.name,
        fields: schema.fields
          .filter(f => f.id in updateData)
          .map(f => ({ ...f, required: false })),
      };

      // 数据校验（类型、枚举、validation 规则）
      const { valid, errors } = this.schemaEngine.validateData(updateData, tempSchema);
      if (!valid) {
        throw new Error(`数据校验失败: ${errors.join('; ')}`);
      }

      // 转换为存储格式
      const storageData = this.schemaEngine.toStorage(updateData, tempSchema);

      const setClauses: string[] = [];
      const values: any[] = [];
      for (const [key, value] of Object.entries(storageData)) {
        setClauses.push(`${key} = ?`);
        values.push(value);
      }
      setClauses.push('updated_at = ?');
      const now = new Date().toISOString();
      values.push(now);
      values.push(id);

      const sql = `UPDATE ${this.tableName(appId)} SET ${setClauses.join(', ')} WHERE id = ?`;
      await this.run(sql, values);
    }

    // 返回最新记录（含类型转换）
    const updated = await this.findById(appId, schema, id);
    if (!updated) {
      throw new Error(`更新后未找到记录: appId=${appId}, id=${id}`);
    }
    return updated;
  }

  /**
   * 删除一条记录（硬删除）
   *
   * AAA Runtime 当前不提供软删除；如需保留审计轨迹，由调用方在 schema 中
   * 声明 is_deleted 字段并使用 update 接口实现。
   */
  async delete(appId: string, id: string): Promise<void> {
    this.schemaEngine.validateAppId(appId);
    await this.run(`DELETE FROM ${this.tableName(appId)} WHERE id = ?`, [id]);
  }

  /**
   * 按主键查询单条记录
   *
   * @returns 转换后的记录；不存在时返回 null
   */
  async findById(
    appId: string,
    schema: SchemaDef,
    id: string,
  ): Promise<Record<string, any> | null> {
    this.schemaEngine.validateAppId(appId);
    const row = await this.get(`SELECT * FROM ${this.tableName(appId)} WHERE id = ?`, [id]);
    if (!row) return null;
    return this.schemaEngine.coerceRow(row, schema);
  }

  /**
   * 条件查询
   *
   * 支持：
   * - where: 等值条件
   * - like: 模糊匹配
   * - fullText: 在所有 TEXT 业务列上做 LIKE 匹配
   * - orderBy: 排序
   * - page/pageSize: 分页
   *
   * @returns { rows, total } — rows 为转换后的记录数组，total 为符合条件的总条数
   */
  async query(
    appId: string,
    schema: SchemaDef,
    options: QueryOptions,
  ): Promise<QueryResult> {
    this.schemaEngine.validateAppId(appId);

    const tableName = this.tableName(appId);
    const { whereSql, likeSql, fullTextSql, params } = this.buildWhereClause(schema, options);
    const whereClause = [whereSql, likeSql, fullTextSql].filter(Boolean).join(' AND ');
    const where = whereClause ? `WHERE ${whereClause}` : '';

    // 统计总数
    const countSql = `SELECT COUNT(*) AS cnt FROM ${tableName} ${where}`;
    const countRow = await this.get(countSql, params);
    const total = countRow?.cnt ?? 0;

    // 构造排序与分页
    const orderClause = this.buildOrderClause(schema, options.orderBy);
    const { limit, offset, pageParams } = this.buildPagination(options);

    const dataSql = `SELECT * FROM ${tableName} ${where} ${orderClause} ${limit} ${offset}`.trim();
    const rows = await this.all(dataSql, [...params, ...pageParams]);

    return {
      rows: rows.map(r => this.schemaEngine.coerceRow(r, schema)),
      total,
    };
  }

  /**
   * 统计符合条件的记录数
   *
   * 与 query 共享同一套 where 构造逻辑，但不分页。
   * schema 用于字段名白名单校验，与 query 保持一致。
   */
  async count(appId: string, schema: SchemaDef, options?: QueryOptions): Promise<number> {
    this.schemaEngine.validateAppId(appId);
    const tableName = this.tableName(appId);

    if (!options) {
      const row = await this.get(`SELECT COUNT(*) AS cnt FROM ${tableName}`, []);
      return row?.cnt ?? 0;
    }

    const { whereSql, likeSql, fullTextSql, params } = this.buildWhereClause(schema, options);
    const whereClause = [whereSql, likeSql, fullTextSql].filter(Boolean).join(' AND ');
    const where = whereClause ? `WHERE ${whereClause}` : '';

    const row = await this.get(`SELECT COUNT(*) AS cnt FROM ${tableName} ${where}`, params);
    return row?.cnt ?? 0;
  }

  // ─────────────────────────── 私有辅助方法 ───────────────────────────

  /** 生成数据表名 */
  private tableName(appId: string): string {
    return `aaa_data_${appId}`;
  }

  /**
   * 构建 WHERE 子句片段
   *
   * 返回三段 SQL（where/like/fullText）与统一参数列表。
   * 字段名通过白名单校验，值通过 ? 占位符传参。
   */
  private buildWhereClause(
    schema: SchemaDef,
    options: QueryOptions,
  ): {
    whereSql: string;
    likeSql: string;
    fullTextSql: string;
    params: any[];
  } {
    const allowedFields = new Set<string>(schema.fields.map(f => f.id));
    const params: any[] = [];
    const whereParts: string[] = [];
    const likeParts: string[] = [];

    // 等值条件
    if (options.where) {
      for (const [key, value] of Object.entries(options.where)) {
        if (!this.isAllowedColumn(key, allowedFields)) {
          throw new Error(`非法查询字段: ${key}`);
        }
        whereParts.push(`${key} = ?`);
        params.push(value);
      }
    }

    // 模糊匹配
    if (options.like) {
      for (const [key, keyword] of Object.entries(options.like)) {
        if (!this.isAllowedColumn(key, allowedFields)) {
          throw new Error(`非法模糊查询字段: ${key}`);
        }
        likeParts.push(`${key} LIKE ?`);
        params.push(`%${keyword}%`);
      }
    }

    // 全文搜索：在所有 TEXT 类业务列上做 OR 模糊匹配
    let fullTextSql = '';
    if (options.fullText && options.fullText.trim()) {
      // tag 字段存储为 JSON 数组字符串（如 ["a","b"]），LIKE %keyword% 会误匹配方括号/引号，
      // 因此不纳入 fullText 搜索范围
      const textFields = schema.fields
        .filter(f => ['string', 'text', 'enum'].includes(f.type))
        .map(f => f.id);
      if (textFields.length > 0) {
        const orParts = textFields.map(f => `${f} LIKE ?`);
        fullTextSql = `(${orParts.join(' OR ')})`;
        const keyword = `%${options.fullText}%`;
        for (let i = 0; i < textFields.length; i++) {
          params.push(keyword);
        }
      }
    }

    return {
      whereSql: whereParts.length ? whereParts.join(' AND ') : '',
      likeSql: likeParts.length ? likeParts.join(' AND ') : '',
      fullTextSql,
      params,
    };
  }

  /** 构建 ORDER BY 子句 */
  private buildOrderClause(
    schema: SchemaDef,
    orderBy?: { field: string; direction: 'ASC' | 'DESC' },
  ): string {
    if (!orderBy) return '';
    const allowedFields = new Set<string>(schema.fields.map(f => f.id));
    if (!this.isAllowedColumn(orderBy.field, allowedFields)) {
      throw new Error(`非法排序字段: ${orderBy.field}`);
    }
    const dir = ALLOWED_ORDER_DIRECTIONS.has(orderBy.direction) ? orderBy.direction : 'ASC';
    return `ORDER BY ${orderBy.field} ${dir}`;
  }

  /** 构建分页子句 */
  private buildPagination(
    options: QueryOptions,
  ): { limit: string; offset: string; pageParams: number[] } {
    const pageSize = options.pageSize && options.pageSize > 0 ? options.pageSize : 20;
    const page = options.page && options.page > 0 ? options.page : 1;
    const offset = (page - 1) * pageSize;
    return {
      limit: 'LIMIT ?',
      offset: 'OFFSET ?',
      pageParams: [pageSize, offset],
    };
  }

  /** 校验列名是否允许在查询中使用（schema 字段 或 系统列 且格式合法） */
  private isAllowedColumn(column: string, allowedFields: Set<string>): boolean {
    if (!FIELD_ID_PATTERN.test(column)) return false;
    return allowedFields.has(column) || SYSTEM_COLUMNS.includes(column);
  }

  /** 封装 db.run 为 Promise */
  private run(sql: string, params: any[]): Promise<void> {
    return new Promise((resolve, reject) => {
      this.db.run(sql, params, (err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  }

  /** 封装 db.all 为 Promise */
  private all(sql: string, params: any[]): Promise<Record<string, any>[]> {
    return new Promise((resolve, reject) => {
      this.db.all(sql, params, (err, rows) => {
        if (err) reject(err);
        else resolve((rows ?? []) as Record<string, any>[]);
      });
    });
  }

  /** 封装 db.get 为 Promise */
  private get(sql: string, params: any[]): Promise<Record<string, any> | null> {
    return new Promise((resolve, reject) => {
      this.db.get(sql, params, (err, row) => {
        if (err) reject(err);
        else resolve(row ?? null);
      });
    });
  }
}
