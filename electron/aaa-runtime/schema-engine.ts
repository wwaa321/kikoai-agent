/**
 * Schema Engine — 数据结构引擎
 *
 * 职责：
 * 1. 校验 SchemaDef 结构合法性
 * 2. 生成 SQLite 建表 DDL
 * 3. 为数据填充默认值
 * 4. 校验单条数据是否符合 schema
 * 5. 类型转换：SQLite 行 ↔ schema 类型
 *
 * 安全要点：
 * - appId 严格校验 ^[a-z0-9_]+$，防止 SQL 注入
 * - 字段名校验为合法 SQLite 标识符
 * - 建表 DDL 由引擎统一生成，不接受外部拼接
 */

import type {
  FieldType,
  FieldDef,
  SchemaDef,
} from './types';

/** appId 合法性校验正则（仅小写字母/数字/下划线） */
const APP_ID_PATTERN = /^[a-z0-9_]+$/;

/** 单应用字段数上限（防止 Agent 生成超复杂 schema） */
export const MAX_FIELDS_PER_APP = 50;

/** 应用总数上限（防止 Agent 失控创建过多应用） */
export const MAX_APP_COUNT = 100;

/** 单表数据量软上限（超过后警告，不阻断写入） */
export const DATA_ROW_SOFT_LIMIT = 100_000;

/** 字段名合法性校验正则（合法 SQLite 标识符） */
const FIELD_ID_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

/** 系统列（每张 AAA 应用表统一附加） */
const SYSTEM_COLUMNS = ['id', 'created_at', 'updated_at', 'created_by'];

/** FieldType 到 SQLite 列类型的映射 */
export const FIELD_TYPE_TO_SQLITE: Record<FieldType, string> = {
  string: 'TEXT',
  text: 'TEXT',
  number: 'REAL',
  boolean: 'INTEGER',
  enum: 'TEXT',
  'multi-enum': 'TEXT',     // JSON 数组字符串
  date: 'TEXT',             // ISO 日期
  datetime: 'TEXT',          // ISO 时间戳
  image: 'TEXT',             // 文件路径
  file: 'TEXT',              // 文件路径
  tag: 'TEXT',               // JSON 数组字符串
  relation: 'TEXT',          // 关联 ID 或 JSON 数组
  json: 'TEXT',              // JSON 字符串
};

export class SchemaEngine {
  /**
   * 校验 SchemaDef 结构合法性
   *
   * @returns true 表示合法；false 时可从返回的错误信息获取原因
   */
  validate(schema: unknown): schema is SchemaDef {
    if (!schema || typeof schema !== 'object') return false;
    const s = schema as Record<string, any>;
    if (typeof s.name !== 'string' || !s.name.trim()) return false;
    if (!Array.isArray(s.fields) || s.fields.length === 0) return false;
    // 字段数上限校验（防止 Agent 生成超复杂 schema）
    if (s.fields.length > MAX_FIELDS_PER_APP) {
      console.warn(`[SchemaEngine] 字段数 ${s.fields.length} 超过上限 ${MAX_FIELDS_PER_APP}`);
      return false;
    }

    const fieldIds = new Set<string>();
    for (const f of s.fields) {
      if (!this.validateField(f)) return false;
      // 检查字段 ID 重复
      if (fieldIds.has(f.id)) return false;
      fieldIds.add(f.id);
      // 检查字段名与系统列冲突
      if (SYSTEM_COLUMNS.includes(f.id)) return false;
    }
    return true;
  }

  /** 校验单个字段定义 */
  private validateField(f: any): f is FieldDef {
    if (!f || typeof f !== 'object') return false;
    if (typeof f.id !== 'string' || !FIELD_ID_PATTERN.test(f.id)) return false;
    if (!this.isValidFieldType(f.type)) return false;
    if (typeof f.label !== 'string' || !f.label.trim()) return false;
    // enum/multi-enum 必须提供 options
    if ((f.type === 'enum' || f.type === 'multi-enum') && !Array.isArray(f.options)) return false;
    // relation 必须提供 relationAppId
    if (f.type === 'relation' && typeof f.relationAppId !== 'string') return false;
    return true;
  }

  private isValidFieldType(t: string): t is FieldType {
    return t in FIELD_TYPE_TO_SQLITE;
  }

  /**
   * 校验 appId 合法性
   * @throws Error 如果 appId 不合法
   */
  validateAppId(appId: string): void {
    if (!APP_ID_PATTERN.test(appId)) {
      throw new Error(`Invalid appId: "${appId}" (must match ^[a-z0-9_]+$)`);
    }
  }

  /**
   * 生成 SQLite 建表 DDL
   *
   * 表名: aaa_data_<appId>
   * 统一系统列: id (PK), created_at, updated_at, created_by
   * 业务列: 由 schema.fields 映射
   */
  toCreateTableDDL(appId: string, schema: SchemaDef): string {
    this.validateAppId(appId);
    const tableName = `aaa_data_${appId}`;

    const columnDefs: string[] = [
      'id TEXT PRIMARY KEY',
      'created_at TEXT NOT NULL',
      'updated_at TEXT NOT NULL',
      'created_by TEXT',  // 'agent' | 'user' | null
    ];

    for (const field of schema.fields) {
      // 字段名已由 validate() 校验，此处二次防御
      if (!FIELD_ID_PATTERN.test(field.id)) {
        throw new Error(`Invalid field id: "${field.id}"`);
      }
      const colType = FIELD_TYPE_TO_SQLITE[field.type];
      const nullable = field.required ? ' NOT NULL' : '';
      columnDefs.push(`${field.id} ${colType}${nullable}`);
    }

    return `CREATE TABLE IF NOT EXISTS ${tableName} (\n  ${columnDefs.join(',\n  ')}\n)`;
  }

  /**
   * 为给定数据填充默认值
   *
   * 不修改原始对象，返回新对象。
   * 缺失的字段如果定义了 default，则填充。
   */
  applyDefaults(data: Record<string, any>, schema: SchemaDef): Record<string, any> {
    const result: Record<string, any> = { ...data };
    for (const field of schema.fields) {
      if (result[field.id] === undefined && field.default !== undefined) {
        result[field.id] = field.default;
      }
    }
    return result;
  }

  /**
   * 校验单条数据是否符合 schema
   *
   * @returns { valid, errors } — valid 为 true 时 errors 为空数组
   */
  validateData(data: Record<string, any>, schema: SchemaDef): { valid: boolean; errors: string[] } {
    const errors: string[] = [];

    for (const field of schema.fields) {
      const value = data[field.id];

      // 必填校验
      if (field.required && (value === undefined || value === null || value === '')) {
        errors.push(`字段「${field.label}」为必填项`);
        continue;
      }

      // 值为空时跳过后续校验
      if (value === undefined || value === null || value === '') continue;

      // 类型校验
      const typeError = this.validateFieldType(value, field);
      if (typeError) errors.push(typeError);

      // 校验规则
      if (field.validation) {
        const ruleError = this.validateRules(value, field);
        if (ruleError) errors.push(ruleError);
      }

      // enum / multi-enum 选项校验
      if ((field.type === 'enum' || field.type === 'multi-enum') && field.options) {
        const validValues = field.options.map(o => typeof o === 'string' ? o : o.value);
        if (field.type === 'enum') {
          // 单选：值必须是选项之一
          if (!validValues.includes(value)) {
            errors.push(`字段「${field.label}」的值「${value}」不在选项中`);
          }
        } else {
          // 多选：数组中每个元素都必须是选项之一
          if (Array.isArray(value)) {
            for (const v of value) {
              if (!validValues.includes(v)) {
                errors.push(`字段「${field.label}」的值「${v}」不在选项中`);
              }
            }
          }
        }
      }
    }

    return { valid: errors.length === 0, errors };
  }

  /** 校验字段值类型 */
  private validateFieldType(value: any, field: FieldDef): string | null {
    switch (field.type) {
      case 'string':
      case 'text':
      case 'enum':
      case 'date':
      case 'datetime':
      case 'image':
      case 'file':
        if (typeof value !== 'string') return `字段「${field.label}」应为文本类型`;
        break;
      case 'number':
        if (typeof value !== 'number' || isNaN(value)) return `字段「${field.label}」应为数值类型`;
        break;
      case 'boolean':
        if (typeof value !== 'boolean') return `字段「${field.label}」应为布尔类型`;
        break;
      case 'multi-enum':
      case 'tag':
        if (!Array.isArray(value)) return `字段「${field.label}」应为数组类型`;
        break;
    }
    return null;
  }

  /** 校验字段的 validation 规则 */
  private validateRules(value: any, field: FieldDef): string | null {
    const v = field.validation!;
    if (field.type === 'number') {
      if (v.min !== undefined && value < v.min) return `字段「${field.label}」不能小于 ${v.min}`;
      if (v.max !== undefined && value > v.max) return `字段「${field.label}」不能大于 ${v.max}`;
    } else if (field.type === 'string' || field.type === 'text') {
      if (v.min !== undefined && value.length < v.min) return `字段「${field.label}」长度不能少于 ${v.min}`;
      if (v.max !== undefined && value.length > v.max) return `字段「${field.label}」长度不能超过 ${v.max}`;
      if (v.pattern && !new RegExp(v.pattern).test(value)) return `字段「${field.label}」格式不正确`;
    }
    return null;
  }

  /**
   * 类型转换：SQLite 返回的行 → schema 类型
   *
   * 主要处理：
   * - INTEGER → boolean (0/1 → false/true)
   * - TEXT (JSON) → array/object (multi-enum/tag/json/relation)
   */
  coerceRow(row: Record<string, any>, schema: SchemaDef): Record<string, any> {
    const result: Record<string, any> = { ...row };
    for (const field of schema.fields) {
      const value = result[field.id];
      if (value === undefined || value === null) continue;

      switch (field.type) {
        case 'boolean':
          result[field.id] = value === 1 || value === true;
          break;
        case 'multi-enum':
        case 'tag':
          result[field.id] = this.safeParseArray(value);
          break;
        case 'json':
          result[field.id] = this.safeParseJSON(value);
          break;
        case 'relation':
          if (field.multiple) {
            result[field.id] = this.safeParseArray(value);
          }
          // single relation 保持字符串
          break;
      }
    }
    return result;
  }

  /**
   * 类型转换：前端输入 → SQLite 可存储的格式
   *
   * 主要处理：
   * - boolean → INTEGER (0/1)
   * - array → JSON 字符串 (multi-enum/tag/relation)
   * - object → JSON 字符串 (json)
   */
  toStorage(data: Record<string, any>, schema: SchemaDef): Record<string, any> {
    const result: Record<string, any> = {};
    for (const field of schema.fields) {
      const value = data[field.id];
      if (value === undefined || value === null) {
        result[field.id] = null;
        continue;
      }

      switch (field.type) {
        case 'boolean':
          result[field.id] = value ? 1 : 0;
          break;
        case 'multi-enum':
        case 'tag':
          result[field.id] = Array.isArray(value) ? JSON.stringify(value) : value;
          break;
        case 'json':
          result[field.id] = typeof value === 'object' ? JSON.stringify(value) : value;
          break;
        case 'relation':
          result[field.id] = field.multiple && Array.isArray(value)
            ? JSON.stringify(value)
            : value;
          break;
        default:
          result[field.id] = value;
      }
    }
    return result;
  }

  /** 安全解析 JSON 数组（容错） */
  private safeParseArray(value: any): any[] {
    if (Array.isArray(value)) return value;
    if (typeof value === 'string') {
      try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    }
    return [];
  }

  /** 安全解析 JSON（容错） */
  private safeParseJSON(value: any): any {
    if (typeof value !== 'string') return value;
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }

  /**
   * 生成字段的简短描述（供 Agent 工具 description 使用）
   *
   * 例如: "title(string,必填), author(string), status(enum: 未开始/阅读中/已完成)"
   */
  describeFields(schema: SchemaDef): string {
    return schema.fields.map(f => {
      let desc = `${f.id}(${f.type}`;
      if (f.required) desc += ',必填';
      if (f.type === 'enum' && f.options) {
        const opts = f.options.map(o => typeof o === 'string' ? o : o.value).join('/');
        desc += `: ${opts}`;
      }
      desc += ')';
      return desc;
    }).join(', ');
  }

  /**
   * 将 SchemaDef 转换为 OpenAI function parameters 格式
   *
   * 用于自动生成 Agent 工具的 parameters 定义。
   */
  toFunctionParameters(schema: SchemaDef): Record<string, any> {
    const properties: Record<string, any> = {};
    const required: string[] = [];

    for (const f of schema.fields) {
      properties[f.id] = {
        type: this.fieldTypeToJsonSchemaType(f.type),
        description: f.label + (f.description ? ` - ${f.description}` : ''),
        ...(f.type === 'enum' && f.options ? {
          enum: f.options.map(o => typeof o === 'string' ? o : o.value)
        } : {}),
      };
      if (f.required) required.push(f.id);
    }

    return {
      type: 'object',
      properties,
      ...(required.length > 0 ? { required } : {}),
    };
  }

  /** FieldType → JSON Schema type 映射 */
  private fieldTypeToJsonSchemaType(type: FieldType): string {
    switch (type) {
      case 'number': return 'number';
      case 'boolean': return 'boolean';
      case 'multi-enum':
      case 'tag': return 'array';
      case 'json': return 'object';
      default: return 'string';
    }
  }
}
