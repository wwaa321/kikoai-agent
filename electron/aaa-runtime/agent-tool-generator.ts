/**
 * Agent Tool Generator — AAA 应用 Agent 工具自动生成
 *
 * 职责：
 * 为每个 AAA 应用生成 6 个标准 CRUD Agent 工具，注册到 DynamicAgentToolRegistry。
 *
 * 工具命名约定（前缀 = appId）：
 * - <appId>_create  创建记录   HITL: 无（提升 Agent 自动化执行体验）
 * - <appId>_update  更新记录   HITL: 无（提升 Agent 自动化执行体验）
 * - <appId>_delete  删除记录   HITL: confirm
 * - <appId>_query   条件查询   HITL: 无（输出按行数自适应，见下）
 * - <appId>_get     获取单条   HITL: 无（返回完整记录，含长文本全文）
 * - <appId>_count   条件计数   HITL: 无（只返回总数，token 成本趋近于零）
 *
 * _query 输出 token 优化（防止大量记录涌入对话上下文，tool result 常驻历史重复计费）：
 * 1. 分页保护: pageSize 钳制上限 50（默认 20）
 * 2. 行数自适应: ≤3 条 → 详情模式（全字段 + 不截断 + 缩进 JSON，保单查准确率）
 *               >3 条 → 摘要模式（投影 + 长值截断 + 紧凑 JSON）
 * 3. 摘要字段回退链: showInList 标记 → 前 5 个轻量类型字段 → 全字段兜底（均限 8 个）
 * 4. 长值截断: text/json >100 字符（其他字符串 >300），截断标记显式指向 _get 防误读
 * 5. Agent 可传 fields 显式指定投影列（schema 字段 + 系统列白名单校验）
 *
 * 设计要点：
 * 1. 写操作默认要求人工确认（创建记录除外，以提升 Agent 自动化体验），兑现"AI 与人工共同操作"理念
 * 2. 工具描述包含字段说明，便于 Agent 理解数据结构
 * 3. parameters 由 SchemaEngine.toFunctionParameters 自动转换
 * 4. execute 内部调用 StorageAdapter，错误统一捕获并返回友好字符串
 */

import type { AgentTool } from '../agent-tools';
import type { AAAApp, SchemaDef, StorageAdapter, QueryOptions, FieldDef } from './types';
import { SchemaEngine } from './schema-engine';

/** HITL 确认超时时间（5 分钟） */
const HITL_TIMEOUT = 300_000;

// ─────────────────── _query 输出 token 优化配置 ───────────────────

/** 查询工具每页条数上限（防止 Agent 一次拉取海量记录涌入对话上下文） */
const MAX_QUERY_PAGE_SIZE = 50;

/** 查询工具默认每页条数 */
const DEFAULT_QUERY_PAGE_SIZE = 20;

/** 详情模式行数阈值：结果 ≤ 此数时返回完整记录（单目标查找场景，准确率优先） */
const DETAIL_MODE_ROW_THRESHOLD = 3;

/** 摘要模式下 text/json 字段截断长度（字符） */
const SUMMARY_TEXT_TRUNCATE = 100;

/** 摘要模式下其他字符串值的通用截断上限（防病态长数据，如超长路径/ID） */
const SUMMARY_STRING_TRUNCATE = 300;

/** 摘要字段数量上限（防止 showInList 标记过多导致摘要本身膨胀） */
const SUMMARY_FIELD_LIMIT = 8;

/** 摘要回退时取轻量类型字段的数量 */
const FALLBACK_FIELD_LIMIT = 5;

/** 轻量标量字段类型（摘要回退候选，排除 text/json/image/file/relation 等大值类型） */
const LIGHTWEIGHT_FIELD_TYPES = new Set<string>(['string', 'number', 'boolean', 'enum', 'date', 'datetime']);

/** 允许出现在投影中的系统列（与存储层 SYSTEM_COLUMNS 白名单保持一致） */
const PROJECTION_SYSTEM_COLUMNS = ['id', 'created_at', 'updated_at', 'created_by'];

export class AgentToolGenerator {
  private readonly schemaEngine: SchemaEngine;

  constructor(schemaEngine?: SchemaEngine) {
    this.schemaEngine = schemaEngine ?? new SchemaEngine();
  }

  /**
   * 为一个 AAA 应用生成 CRUD 工具集
   *
   * @returns 6 个 AgentTool 实例（create/update/delete/query/get/count），
   *          调用方负责注册到 DynamicAgentToolRegistry
   */
  generate(app: AAAApp, storage: StorageAdapter): AgentTool[] {
    return [
      this.genCreate(app, storage),
      this.genUpdate(app, storage),
      this.genDelete(app, storage),
      this.genQuery(app, storage),
      this.genGet(app, storage),
      this.genCount(app, storage),
    ];
  }

  /** 生成 <appId>_create 工具 */
  private genCreate(app: AAAApp, storage: StorageAdapter): AgentTool {
    const toolName = `${app.id}_create`;
    const fieldDesc = this.schemaEngine.describeFields(app.schema);

    return {
      definition: {
        type: 'function',
        function: {
          name: toolName,
          description: `在「${app.name}」中创建一条记录。字段: ${fieldDesc}`,
          parameters: this.schemaEngine.toFunctionParameters(app.schema),
        },
      },
      execute: async (args) => {
        try {
          // 数据校验在 storage.create 内部完成
          const result = await storage.create(app.id, app.schema, args, 'agent');
          return `已在「${app.name}」中创建记录，ID: ${result.id}\n数据: ${JSON.stringify(result.data, null, 2)}`;
        } catch (err: any) {
          return `创建失败: ${err.message}`;
        }
      },
    };
  }

  /** 生成 <appId>_update 工具 */
  private genUpdate(app: AAAApp, storage: StorageAdapter): AgentTool {
    const toolName = `${app.id}_update`;
    const fieldDesc = this.schemaEngine.describeFields(app.schema);

    return {
      definition: {
        type: 'function',
        function: {
          name: toolName,
          description: `更新「${app.name}」中的一条记录。仅传入需要修改的字段，未提供的字段保持不变。字段: ${fieldDesc}`,
          parameters: {
            type: 'object',
            properties: {
              id: {
                type: 'string',
                description: '要更新的记录 ID',
              },
              data: {
                type: 'object',
                description: '要更新的字段键值对（仅包含需要变更的字段）',
                properties: this.schemaEngine.toFunctionParameters(app.schema).properties,
              },
            },
            required: ['id', 'data'],
          },
        },
      },
      execute: async (args) => {
        try {
          if (!args.id) {
            return '更新失败: 缺少记录 ID';
          }
          if (!args.data || typeof args.data !== 'object') {
            return '更新失败: 缺少 data 参数或格式不正确';
          }
          const updated = await storage.update(app.id, app.schema, args.id, args.data);
          return `已更新「${app.name}」中的记录 ${args.id}\n最新数据: ${JSON.stringify(updated, null, 2)}`;
        } catch (err: any) {
          return `更新失败: ${err.message}`;
        }
      },
    };
  }

  /** 生成 <appId>_delete 工具 */
  private genDelete(app: AAAApp, storage: StorageAdapter): AgentTool {
    const toolName = `${app.id}_delete`;

    return {
      definition: {
        type: 'function',
        function: {
          name: toolName,
          description: `从「${app.name}」中删除一条记录。此操作不可撤销。`,
          parameters: {
            type: 'object',
            properties: {
              id: {
                type: 'string',
                description: '要删除的记录 ID',
              },
            },
            required: ['id'],
          },
          'x-hitl': {
            type: 'confirm',
            message: `允许 Agent 从「${app.name}」中删除记录 {id} 吗？此操作不可撤销。`,
            timeout: HITL_TIMEOUT,
          },
        },
      },
      execute: async (args) => {
        try {
          if (!args.id) {
            return '删除失败: 缺少记录 ID';
          }
          await storage.delete(app.id, args.id);
          return `已从「${app.name}」中删除记录 ${args.id}`;
        } catch (err: any) {
          return `删除失败: ${err.message}`;
        }
      },
    };
  }

  /** 生成 <appId>_query 工具（条件查询，无 HITL；输出按行数自适应，防止大量记录涌入上下文） */
  private genQuery(app: AAAApp, storage: StorageAdapter): AgentTool {
    const toolName = `${app.id}_query`;
    const fieldDesc = this.schemaEngine.describeFields(app.schema);
    // 注册时计算一次摘要字段（schema 变更时工具会被重新生成，不会失联）
    const summaryFields = this.computeSummaryFields(app.schema);

    return {
      definition: {
        type: 'function',
        function: {
          name: toolName,
          description:
            `在「${app.name}」中查询记录。支持等值过滤、模糊搜索、排序与分页。字段: ${fieldDesc}\n` +
            `返回规则: 结果 ≤${DETAIL_MODE_ROW_THRESHOLD} 条时返回完整记录; 更多时仅返回摘要字段` +
            `（${summaryFields.join(', ')}），长文本截断至 ${SUMMARY_TEXT_TRUNCATE} 字。` +
            `可传 fields 指定返回列; 单条完整详情用 ${app.id}_get; 只数总数用 ${app.id}_count。`,
          parameters: {
            type: 'object',
            properties: {
              where: {
                type: 'object',
                description: '等值过滤条件，键为字段名，值为期望值',
              },
              like: {
                type: 'object',
                description: '模糊匹配条件，键为字段名，值为关键词',
              },
              fullText: {
                type: 'string',
                description: '全文搜索关键词（在所有文本字段上做 LIKE 匹配）',
              },
              fields: {
                type: 'array',
                items: { type: 'string' },
                description: '指定返回的字段 ID 列表（可选）。不传时按返回规则自动选择摘要字段',
              },
              orderBy: {
                type: 'object',
                description: '排序配置',
                properties: {
                  field: { type: 'string', description: '排序字段名' },
                  direction: { type: 'string', enum: ['ASC', 'DESC'], description: '排序方向' },
                },
              },
              page: {
                type: 'number',
                description: '页码，从 1 开始，默认 1',
              },
              pageSize: {
                type: 'number',
                description: `每页条数，默认 ${DEFAULT_QUERY_PAGE_SIZE}，最大 ${MAX_QUERY_PAGE_SIZE}`,
              },
            },
          },
        },
      },
      execute: async (args) => {
        try {
          // ── 解析显式投影字段（兼容 LLM 传数组 / JSON 字符串 / 逗号分隔字符串）──
          let rawFields: any = args.fields;
          if (typeof rawFields === 'string') {
            try {
              const parsed = JSON.parse(rawFields);
              rawFields = Array.isArray(parsed) ? parsed : null;
            } catch {
              rawFields = rawFields.split(',').map((s: string) => s.trim()).filter(Boolean);
            }
          }
          let explicitFields: string[] | null = null;
          if (Array.isArray(rawFields) && rawFields.length > 0) {
            // 白名单校验：非法字段名直接报错并列出合法字段，让 Agent 可自我纠正
            const invalid = rawFields.filter((f: string) => !this.isValidProjectionField(f, app.schema));
            if (invalid.length > 0) {
              const valid = [...app.schema.fields.map(f => f.id), ...PROJECTION_SYSTEM_COLUMNS];
              return `查询失败: fields 含非法字段: ${invalid.join(', ')}。合法字段: ${valid.join(', ')}`;
            }
            // 始终附带 id（后续 _get 钻取的标识），去重
            explicitFields = Array.from(new Set(['id', ...rawFields]));
          }

          // ── 分页保护：钳制 pageSize，防止一次拉取海量记录撑爆对话上下文 ──
          const requestedPageSize = typeof args.pageSize === 'number' && args.pageSize > 0
            ? args.pageSize
            : DEFAULT_QUERY_PAGE_SIZE;
          const pageSize = Math.min(requestedPageSize, MAX_QUERY_PAGE_SIZE);
          const page = typeof args.page === 'number' && args.page > 0 ? args.page : 1;

          const options: QueryOptions = {
            where: args.where,
            like: args.like,
            fullText: args.fullText,
            orderBy: args.orderBy,
            page,
            pageSize,
          };
          const result = await storage.query(app.id, app.schema, options);
          if (result.rows.length === 0) {
            return `在「${app.name}」中未找到符合条件的记录（共 0 条）`;
          }

          // ── 行数自适应输出 ──
          // ≤ 阈值（多为单目标查找）→ 详情模式: 全字段 + 不截断 + 缩进 JSON
          // > 阈值（批量浏览场景）→ 摘要模式: 投影 + 长值截断 + 紧凑 JSON
          const isDetailMode = result.rows.length <= DETAIL_MODE_ROW_THRESHOLD;
          const shouldTruncate = !isDetailMode;
          // 显式 fields 始终生效（Agent 明确的投影意图）；未传时仅摘要模式投影
          let projectedFields: string[] | null = explicitFields;
          if (!projectedFields && !isDetailMode) {
            projectedFields = ['id', ...summaryFields];
          }
          const rows = projectedFields
            ? result.rows.map(row => this.projectRow(row, app.schema, projectedFields!, shouldTruncate ? app.id : null))
            : result.rows;

          // 头部披露返回模式与摘要字段清单，让 Agent 明确知道"省略了什么"
          const clampNote = requestedPageSize > MAX_QUERY_PAGE_SIZE
            ? `（注: 请求每页 ${requestedPageSize} 条，已钳制为 ${MAX_QUERY_PAGE_SIZE}）`
            : '';
          const pagePrefix = `在「${app.name}」中找到 ${result.total} 条记录（第 ${page} 页，每页 ${pageSize} 条，当前 ${result.rows.length} 条）${clampNote}`;
          let header: string;
          if (isDetailMode && !explicitFields) {
            header = `${pagePrefix}:\n`;
          } else if (explicitFields) {
            header = `${pagePrefix}。返回指定字段${shouldTruncate ? `（长值已截断，完整内容用 ${app.id}_get）` : ''}:\n`;
          } else {
            header = `${pagePrefix}。结果较多，仅返回摘要字段: ${summaryFields.join(', ')}（可传 fields 指定，完整记录用 ${app.id}_get）:\n`;
          }

          // 摘要模式用紧凑 JSON（缩进与换行同样消耗 token），详情模式保留缩进便于阅读
          const body = rows.map((row, i) =>
            `【${i + 1}】ID: ${row.id}\n${JSON.stringify(row, null, isDetailMode ? 2 : 0)}`
          ).join('\n---\n');

          // ── 后续引导（结果集大时引导 Agent 收窄查询，避免逐页全量拉取）──
          const hints: string[] = [];
          if (result.total > page * pageSize) {
            hints.push(`还有更多记录，可传 page=${page + 1} 获取下一页。`);
          }
          if (!args.where && !args.like && !args.fullText && result.total > pageSize) {
            hints.push(`本次查询未带过滤条件且结果较多，建议补充 where/like/fullText 条件；若只需计数可用 ${app.id}_count。`);
          }

          return header + body + (hints.length > 0 ? `\n\n${hints.join('\n')}` : '');
        } catch (err: any) {
          return `查询失败: ${err.message}`;
        }
      },
    };
  }

  /** 生成 <appId>_get 工具（按 ID 获取单条，无 HITL） */
  private genGet(app: AAAApp, storage: StorageAdapter): AgentTool {
    const toolName = `${app.id}_get`;

    return {
      definition: {
        type: 'function',
        function: {
          name: toolName,
          description: `按 ID 获取「${app.name}」中的单条记录详情。返回完整记录（含长文本全文）。当 ${app.id}_query 返回摘要或截断内容后，可用此工具钻取详情。`,
          parameters: {
            type: 'object',
            properties: {
              id: {
                type: 'string',
                description: '记录 ID',
              },
            },
            required: ['id'],
          },
        },
      },
      execute: async (args) => {
        try {
          if (!args.id) {
            return '获取失败: 缺少记录 ID';
          }
          const row = await storage.findById(app.id, app.schema, args.id);
          if (!row) {
            return `在「${app.name}」中未找到 ID 为 ${args.id} 的记录`;
          }
          return `「${app.name}」记录详情：\n${JSON.stringify(row, null, 2)}`;
        } catch (err: any) {
          return `获取失败: ${err.message}`;
        }
      },
    };
  }

  /** 生成 <appId>_count 工具（条件计数，无 HITL；只返回总数，token 成本趋近于零） */
  private genCount(app: AAAApp, storage: StorageAdapter): AgentTool {
    const fieldDesc = this.schemaEngine.describeFields(app.schema);

    return {
      definition: {
        type: 'function',
        function: {
          name: `${app.id}_count`,
          description:
            `统计「${app.name}」中符合条件的记录总数。适合"有多少 X"类问题，` +
            `无需为计数调用 ${app.id}_query 拉取记录。字段: ${fieldDesc}`,
          parameters: {
            type: 'object',
            properties: {
              where: {
                type: 'object',
                description: '等值过滤条件，键为字段名，值为期望值',
              },
              like: {
                type: 'object',
                description: '模糊匹配条件，键为字段名，值为关键词',
              },
              fullText: {
                type: 'string',
                description: '全文搜索关键词（在所有文本字段上做 LIKE 匹配）',
              },
            },
          },
        },
      },
      execute: async (args) => {
        try {
          const options: QueryOptions = {
            where: args.where,
            like: args.like,
            fullText: args.fullText,
          };
          const total = await storage.count(app.id, app.schema, options);
          const hasFilter = args.where || args.like || args.fullText;
          return hasFilter
            ? `「${app.name}」中有 ${total} 条符合条件的记录。`
            : `「${app.name}」当前共有 ${total} 条记录。`;
        } catch (err: any) {
          return `计数失败: ${err.message}`;
        }
      },
    };
  }

  // ─────────────────── 查询输出优化：私有辅助方法 ───────────────────

  /**
   * 自动计算列表输出的摘要字段（schema 驱动，兼容任意字段结构）
   *
   * 回退链（每级兜底上一级为空的情况）:
   * ① schema 中标记 showInList 的字段 —— 应用创建者的"列表显示"意图，最优先
   * ② 前 N 个轻量类型字段（string/number/boolean/enum/date/datetime）—— 类型启发式
   * ③ 全部字段的前 N 个 —— 极端情况（schema 几乎全为大值类型）兜底
   *
   * 各级均截断至 SUMMARY_FIELD_LIMIT，防止摘要字段本身过多导致膨胀；
   * 被截去的字段不影响正确性 —— 返回头部披露了实际字段清单，Agent 可通过
   * fields 参数显式索取，或用 <appId>_get 获取完整记录。
   */
  private computeSummaryFields(schema: SchemaDef): string[] {
    // ① showInList 标记优先
    const listMarked = schema.fields.filter(f => f.showInList).map(f => f.id);
    if (listMarked.length > 0) {
      return listMarked.slice(0, SUMMARY_FIELD_LIMIT);
    }
    // ② 轻量类型字段回退
    const lightweight = schema.fields
      .filter(f => LIGHTWEIGHT_FIELD_TYPES.has(f.type))
      .slice(0, FALLBACK_FIELD_LIMIT)
      .map(f => f.id);
    if (lightweight.length > 0) {
      return lightweight;
    }
    // ③ 全字段兜底（截断至安全上限）
    return schema.fields.slice(0, SUMMARY_FIELD_LIMIT).map(f => f.id);
  }

  /** 校验字段是否允许出现在投影中（schema 业务字段 或 系统列，与存储层白名单一致） */
  private isValidProjectionField(fieldId: string, schema: SchemaDef): boolean {
    return PROJECTION_SYSTEM_COLUMNS.includes(fieldId) || schema.fields.some(f => f.id === fieldId);
  }

  /**
   * 投影输出单条记录：仅保留指定字段，按需截断长值
   *
   * @param truncateAppId 传入 appId 时启用截断（摘要模式）；传 null 时不截断（详情模式 + 显式字段）
   */
  private projectRow(
    row: Record<string, any>,
    schema: SchemaDef,
    fields: string[],
    truncateAppId: string | null,
  ): Record<string, any> {
    const out: Record<string, any> = {};
    for (const key of fields) {
      // 投影字段在行数据中无值时跳过（如部分路径下行数据不含系统列）
      if (!(key in row)) continue;
      const field = schema.fields.find(f => f.id === key);
      out[key] = truncateAppId ? this.truncateValue(row[key], field, truncateAppId) : row[key];
    }
    return out;
  }

  /**
   * 截断摘要模式下的长值
   *
   * - text/json 字段：截断至 SUMMARY_TEXT_TRUNCATE 字符（大值重灾区）
   * - 其他字符串值（路径/长 ID 等）：通用上限 SUMMARY_STRING_TRUNCATE 兜底
   * - 截断标记显式指向 <appId>_get，防止 Agent 把半截内容误当完整值回答用户
   */
  private truncateValue(value: any, field: FieldDef | undefined, appId: string): any {
    if (typeof value !== 'string') return value;
    const isLongField = field?.type === 'text' || field?.type === 'json';
    const limit = isLongField ? SUMMARY_TEXT_TRUNCATE : SUMMARY_STRING_TRUNCATE;
    if (value.length > limit) {
      return `${value.slice(0, limit)}…[已截断，完整内容用 ${appId}_get 获取]`;
    }
    return value;
  }
}
