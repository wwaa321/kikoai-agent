/**
 * AAA Runtime Service — 主入口
 *
 * 职责：
 * 1. 实例化 AppRegistry / SchemaEngine / SQLiteAdapter / AgentToolGenerator
 * 2. 加载已存在的 AAA 应用并生成 Agent 工具
 * 3. 定义并注册应用级 Agent 工具（aaa_app_create / aaa_app_list / aaa_app_delete）
 * 4. 注册 IPC handlers，供渲染进程调用
 * 5. 应用注册/注销时推送 IPC 事件到渲染进程
 *
 * 调用方式：在 main.ts 的 app.whenReady 中调用 initAAARuntime(db)
 */

import type sqlite3 from 'sqlite3';
import { BrowserWindow, ipcMain, dialog } from 'electron';
import type { AgentTool } from '../agent-tools';
import { AppRegistry, generateDefaultLayout } from './app-registry';
import { SchemaEngine } from './schema-engine';
import { dynamicToolRegistry } from '../toolbox-service';
import type { AAAApp, AAAAppInput, QueryOptions, SchemaDef, LayoutDef, CapabilityType, AIActionDef } from './types';
import { exportApp, importApp } from './app-io';
import { capabilityRegistry } from '../capability-registry';
import { runAIAction } from './ai-action-runner';

/** 单例：应用注册中心 */
let appRegistry: AppRegistry | null = null;

/** 获取 AppRegistry 实例（供外部模块使用） */
export function getAppRegistry(): AppRegistry {
  if (!appRegistry) {
    throw new Error('[AAA Runtime] AppRegistry not initialized, call initAAARuntime first');
  }
  return appRegistry;
}

/**
 * 初始化 AAA Runtime 服务
 *
 * 在 main.ts 的 app.whenReady 中调用。
 * 幂等：重复调用不会重复初始化。
 */
export async function initAAARuntime(db: sqlite3.Database): Promise<void> {
  if (appRegistry) {
    console.log('[AAA Runtime] Already initialized, skip');
    return;
  }

  const schemaEngine = new SchemaEngine();
  appRegistry = new AppRegistry(db, schemaEngine);

  // 0. 恢复模块开关状态（必须先于 loadAll 执行）
  //    从 plugins 表读取「AI 应用工厂」(aaa-runtime) 的启用状态，
  //    禁用时 loadAll 只注册工具定义、跳过自动启用，防止重启后禁用状态失效。
  //    查询失败降级为启用（可用性优先，不让状态查询故障砍掉全部工具）。
  const moduleEnabled = await readModuleEnabled(db);
  appRegistry.setToolsAutoEnabled(moduleEnabled);
  console.log(`[AAA Runtime] Module switch restored: ${moduleEnabled ? 'enabled' : 'disabled'}`);

  // 1. 注册应用级 Agent 工具（受模块开关控制：禁用时只注册定义不自动启用）
  registerAppLevelAgentTools(appRegistry, moduleEnabled);

  // 2. 注册 IPC handlers
  registerIPCHandlers(appRegistry, db);

  // 3. 加载已存在的应用（会自动生成 CRUD Agent 工具，受上面恢复的开关控制）
  await appRegistry.loadAll();

  console.log('[AAA Runtime] Initialized');
}

/**
 * 查询 plugins 表中 aaa-runtime 模块的启用状态
 *
 * 语义与前端 ToolboxStore 一致：无行（从未启用过）或 enabled=0 均视为禁用。
 * 返回 Promise 而非直接同步查询，便于未来扩展为异步配置源。
 */
async function readModuleEnabled(db: sqlite3.Database): Promise<boolean> {
  return new Promise((resolve) => {
    db.get('SELECT enabled FROM plugins WHERE id = ?', ['aaa-runtime'], (err, row: any) => {
      if (err) {
        console.error('[AAA Runtime] Failed to read module switch from plugins table:', err);
        resolve(true); // 查询失败降级为启用
        return;
      }
      resolve(!!row?.enabled);
    });
  });
}

// ─────────────────────────── 应用级 Agent 工具 ───────────────────────────

/**
 * 应用级工具名缓存（aaa_app_* / aaa_capability_* / aaa_ai_action_*）
 *
 * 由 registerAppLevelAgentTools 在注册时写入，
 * 供 aaa:set-tools-enabled handler 做标记的移除/恢复（模块开关联动），
 * 单一事实来源，避免 handler 硬编码工具名列表产生漂移。
 */
let appLevelToolNames: string[] = [];

/**
 * 定义并注册应用级 Agent 工具
 *
 * 这些工具管理 AAA 应用本身（创建/列出/删除），
 * 与每个应用自动生成的 CRUD 工具（<appId>_create 等）区分开。
 *
 * 所有写操作（create/delete）都带 x-hitl 确认。
 *
 * @param autoEnable 模块开关状态（来自 plugins 表）：仅启用时添加自动启用标记，
 *                   禁用时只注册定义（Agent 不可见），保持「暂停」语义
 */
function registerAppLevelAgentTools(registry: AppRegistry, autoEnable: boolean): void {
  const tools: AgentTool[] = [
    {
      definition: {
        type: 'function',
        function: {
          name: 'aaa_app_create',
          description:
            '创建一个新的 AAA 应用（AI 原生动态 CRUD 应用）。' +
            '需要提供应用 ID（小写字母+下划线）、显示名、数据结构 schema。' +
            '创建后自动生成该应用的 CRUD Agent 工具（如 <appId>_create / <appId>_query 等），' +
            '用户可在「AI 应用」管理界面中查看和使用。',
          parameters: {
            type: 'object',
            properties: {
              app_id: {
                type: 'string',
                description: '应用 ID，仅小写字母/数字/下划线，如 "book"、"todo_list"',
              },
              name: {
                type: 'string',
                description: '应用显示名，如 "图书管理"',
              },
              icon: {
                type: 'string',
                description: '应用图标（单个 emoji 字符），如 📚📊📋📝🎯等，默认 "📦"',
              },
              schema: {
                type: 'object',
                description:
                  '数据结构定义。结构: { name: string, fields: FieldDef[] }。\n' +
                  'FieldDef 完整属性:\n' +
                  '- id: 字段标识（^[a-zA-Z_][a-zA-Z0-9_]*$，不能为 id/created_at/updated_at/created_by）\n' +
                  '- type: 字段类型，可选值: string | text | number | boolean | enum | multi-enum | date | datetime | image | file | tag | relation | json\n' +
                  '- label: 显示名（必填）\n' +
                  '- description: 字段说明（可选）\n' +
                  '- required: 是否必填（可选）\n' +
                  '- default: 默认值（可选）\n' +
                  '- options: enum/multi-enum 必填，格式为 string[] 或 {value, label}[]\n' +
                  '- multiple: relation 类型是否多选（可选）\n' +
                  '- relationAppId: relation 类型必填，关联的 AAA 应用 ID\n' +
                  '- validation: { min?, max?, pattern? } 校验规则（可选）\n' +
                  '- showInList: 是否在列表视图默认显示（可选）\n' +
                  '- searchable: 是否可搜索（可选）',
              },
              layout: {
                type: 'object',
                description:
                  'UI 布局定义。结构: { views: ViewDef[] }。可选，未提供时根据 schema 自动推导（会按字段类型自动追加 gallery/kanban/statistics/timeline 视图）。\n' +
                  'ViewDef 结构: { id, name, type, widgets, listFields?, kanbanColumnField?, statistics?, coverField?, titleField?, subtitleField?, chartType?, groupField?, chartConfig?, timeField?, descField?, filter?, toolbar? }\n' +
                  'type 可选值: list | gallery | kanban | statistics | chart | timeline\n' +
                  'widgets: [{ type: Table|Gallery|Kanban|Statistics|Chart|Timeline|SearchBar|Pagination|Form|Toolbar, options? }]\n' +
                  '各视图可选配置:\n' +
                  '- list: listFields(显示字段ID数组, 默认前5个)、toolbar\n' +
                  '- gallery: coverField(封面字段ID)、titleField(标题字段ID)、subtitleField(副标题字段ID)\n' +
                  '- kanban: kanbanColumnField(分组字段ID，必须为enum类型)\n' +
                  '- statistics: statistics数组，每项 { fieldId, aggregator: count|sum|avg|min|max, label?, groupBy? }\n' +
                  '  groupBy(可选): 分组字段ID，按该字段值分组后分别聚合，如 groupBy="gender" 输出"男:60/女:40"的分组卡片。常用于按分类/状态等维度分别统计\n' +
                  '- chart: 推荐用 chartConfig 声明式配置（见下），旧字段 chartType+groupField+statistics 仍兼容但功能受限\n' +
                  '  chartConfig: { type: "bar"|"line"|"area"|"pie"|"scatter"|"radar", xField?, yFields?, seriesField?, indicators?, xLabel?, yLabel?, horizontal?, stacked?, legend? }\n' +
                  '  · bar柱状图: xField(X轴分类字段)+yFields(数值字段数组,多系列对比) 或 xField+seriesField+yFields[0](按字段值拆分系列), 支持 horizontal/stacked\n' +
                  '  · line折线图/area面积图: xField(有序字段如date/number)+yFields, 适合趋势展示, 支持 stacked\n' +
                  '  · pie饼图: seriesField(按分组计数/求和) 或 xField+yFields[0](每行一个扇区), 展示占比分布\n' +
                  '  · scatter散点图: xField(X数值字段)+yFields[0](Y数值字段), 适合相关性分析, 可选 seriesField 多系列\n' +
                  '  · radar雷达图: indicators(多维数值字段ID数组, 每字段一个维度)+可选 seriesField(分组取平均) 或每行一个系列, 适合多维对比\n' +
                  '  旧字段(兼容): chartType(bar|pie, 默认bar)+groupField(分组字段ID)+statistics(聚合配置, 同statistics视图, 未配置时对所有number字段求sum)\n' +
                  '- timeline: timeField(时间字段ID, 必须为date或datetime类型)、titleField(标题字段ID, 默认首个string字段)、descField(描述字段ID, 可选)\n' +
                  '- 所有视图: filter(数据过滤条件, 可选, { fieldName: value } 等值过滤, 如 { "status": "已完成" } 仅显示该条件的记录)、toolbar: { actions: [{ id, label, variant?: default|primary|danger, icon? }] }\n' +
                  '视图选用建议:\n' +
                  '- list: 默认表格视图，适合通用数据管理\n' +
                  '- gallery: 有图片字段时，卡片网格展示\n' +
                  '- kanban: 有状态/分类(enum)字段时，按列分组拖拽管理\n' +
                  '- statistics: 纯数值聚合卡片，展示汇总指标\n' +
                  '- chart: 数据可视化图表。bar对比分类、line/area趋势、pie占比、scatter相关性、radar多维对比。当用户需要"可视化""图表""占比""对比""趋势"时使用\n' +
                  '- timeline: 有时间字段时，按时间倒序展示事件流。适合日志、活动记录、待办、版本历史等时间敏感数据',
              },
              capability: {
                type: 'object',
                description:
                  '能力声明。结构: { capabilities: string[], customCapabilities?: CustomCapabilityBinding[] }。\n' +
                  'capabilities 可选值: crud | search | statistics | export_csv | import_csv | custom 等。默认为 ["crud"]。\n' +
                  '注意：创建应用时不要主动绑定 custom 能力（customCapabilities 留空）。' +
                  '如需绑定外部能力，请在应用创建后使用 aaa_capability_bind 工具。',
              },
            },
            required: ['app_id', 'name', 'schema'],
          },
          'x-hitl': {
            type: 'confirm',
            message: '允许 Agent 创建应用「{app_id}」吗？',
            timeout: 300_000,
          },
        },
      },
      execute: async (args) => {
        try {
          // 兼容 LLM 将 schema 序列化为字符串的情况
          let schema = args.schema;
          if (typeof schema === 'string') {
            try { schema = JSON.parse(schema); } catch {
              return 'schema 参数格式错误：无法解析为 JSON 对象';
            }
          }
          let layout = args.layout;
          if (typeof layout === 'string') {
            try { layout = JSON.parse(layout); } catch {
              return 'layout 参数格式错误：无法解析为 JSON 对象';
            }
          }
          let capability = args.capability;
          if (typeof capability === 'string') {
            try { capability = JSON.parse(capability); } catch {
              return 'capability 参数格式错误：无法解析为 JSON 对象';
            }
          }

          const input: AAAAppInput = {
            id: args.app_id,
            name: args.name,
            icon: args.icon || '📦',
            version: '1.0.0',
            schema,
            layout: layout || generateDefaultLayout(schema),
            capability: capability || { capabilities: ['crud'] },
          };

          const app = await registry.register(input);

          // 推送事件到渲染进程
          notifyAppRegistered(app);

          return `已创建应用「${app.name}」，ID: ${app.id}。\n` +
            `已自动生成工具: ${app.id}_create / ${app.id}_update / ${app.id}_delete / ${app.id}_query / ${app.id}_get / ${app.id}_count\n` +
            `用户可在「AI 应用」管理界面中查看。`;
        } catch (err: any) {
          return `创建应用失败: ${err.message}`;
        }
      },
    },
    {
      definition: {
        type: 'function',
        function: {
          name: 'aaa_app_list',
          description: '列出所有已创建的 AAA 应用。',
          parameters: {
            type: 'object',
            properties: {},
          },
        },
      },
      execute: async () => {
        try {
          const apps = registry.list();
          if (apps.length === 0) {
            return '当前没有任何 AAA 应用';
          }
          const lines = apps.map(a =>
            `- [${a.id}] ${a.name} (v${a.version}, ${a.schema.fields.length} 个字段)`
          );
          return `共 ${apps.length} 个 AAA 应用:\n${lines.join('\n')}`;
        } catch (err: any) {
          return `列出应用失败: ${err.message}`;
        }
      },
    },
    {
      definition: {
        type: 'function',
        function: {
          name: 'aaa_app_get',
          description:
            '获取单个 AAA 应用的完整配置（包含 schema/layout/capability）。' +
            '用于在修改应用前查看现有配置，避免修改 layout 时丢失原有视图。',
          parameters: {
            type: 'object',
            properties: {
              app_id: {
                type: 'string',
                description: '应用 ID',
              },
            },
            required: ['app_id'],
          },
        },
      },
      execute: async (args) => {
        try {
          if (!args.app_id) {
            return '获取失败: 缺少 app_id 参数';
          }
          const app = registry.get(args.app_id);
          if (!app) {
            return `应用「${args.app_id}」不存在`;
          }
          // 返回完整配置，供 Agent 参考
          return JSON.stringify({
            id: app.id,
            name: app.name,
            icon: app.icon,
            version: app.version,
            schema: app.schema,
            layout: app.layout,
            capability: app.capability,
          }, null, 2);
        } catch (err: any) {
          return `获取应用失败: ${err.message}`;
        }
      },
    },
    {
      definition: {
        type: 'function',
        function: {
          name: 'aaa_app_delete',
          description: '删除一个 AAA 应用及其全部数据。此操作不可撤销。',
          parameters: {
            type: 'object',
            properties: {
              app_id: {
                type: 'string',
                description: '要删除的应用 ID',
              },
            },
            required: ['app_id'],
          },
          'x-hitl': {
            type: 'confirm',
            message: '允许 Agent 删除应用「{app_id}」及其全部数据吗？此操作不可撤销。',
            timeout: 300_000,
          },
        },
      },
      execute: async (args) => {
        try {
          if (!args.app_id) {
            return '删除失败: 缺少 app_id 参数';
          }
          await registry.unregister(args.app_id);
          notifyAppUnregistered(args.app_id);
          return `已删除应用: ${args.app_id}`;
        } catch (err: any) {
          return `删除应用失败: ${err.message}`;
        }
      },
    },
    {
      definition: {
        type: 'function',
        function: {
          name: 'aaa_app_update',
          description:
            '更新一个已存在的 AAA 应用的配置（name/icon/version/schema/layout/capability）。' +
            '重要：修改 layout 前建议先调用 aaa_app_get 获取现有配置，在此基础上修改后传入完整 layout。' +
            '更新 schema 新增字段时会自动迁移数据表（ALTER TABLE ADD COLUMN），' +
            '并自动补充新 schema 推导的默认视图到 layout 中。' +
            '仅提供需要更新的字段，未提供的字段保持不变。',
          parameters: {
            type: 'object',
            properties: {
              app_id: {
                type: 'string',
                description: '要更新的应用 ID',
              },
              name: {
                type: 'string',
                description: '应用显示名（可选）',
              },
              icon: {
                type: 'string',
                description: '应用图标（单个 emoji 字符，可选）',
              },
              version: {
                type: 'string',
                description: '应用版本号（可选）',
              },
              schema: {
                type: 'object',
                description:
                  '数据结构定义（可选）。结构: { name: string, fields: FieldDef[] }。\n' +
                  'FieldDef 属性同 aaa_app_create 的 schema 参数描述。\n' +
                  '新增字段时会自动 ALTER TABLE ADD COLUMN 迁移数据表，' +
                  '并自动补充新 schema 推导的默认视图（如新增 enum 字段自动补看板视图）。' +
                  '注意：不支持删除或修改已有字段的类型（SQLite ALTER TABLE 限制）。',
              },
              layout: {
                type: 'object',
                description:
                  'UI 布局定义（可选）。结构同 aaa_app_create 的 layout 参数描述。\n' +
                  '注意：layout 是完整替换，必须传入完整结构。' +
                  '若只想修改某个视图（如看板分组字段），需先调用 aaa_app_get 获取现有 layout，' +
                  '在此基础上修改后传入完整结构。',
              },
              capability: {
                type: 'object',
                description:
                  '能力声明（可选）。注意：custom 能力的绑定/解绑请使用 aaa_capability_bind / aaa_capability_unbind 工具，' +
                  '不要通过 aaa_app_update 的 capability 参数直接修改 customCapabilities。',
              },
            },
            required: ['app_id'],
          },
          'x-hitl': {
            type: 'confirm',
            message: '允许 Agent 更新应用「{app_id}」的配置吗？',
            timeout: 300_000,
          },
        },
      },
      execute: async (args) => {
        try {
          if (!args.app_id) {
            return '更新失败: 缺少 app_id 参数';
          }

          // 构造更新对象，仅包含实际提供的字段
          const updates: Partial<AAAAppInput> = {};
          if (args.name !== undefined) updates.name = args.name;
          if (args.icon !== undefined) updates.icon = args.icon;
          if (args.version !== undefined) updates.version = args.version;

          // 兼容 LLM 将对象序列化为字符串的情况
          if (args.schema !== undefined) {
            let schema = args.schema;
            if (typeof schema === 'string') {
              try { schema = JSON.parse(schema); } catch {
                return 'schema 参数格式错误：无法解析为 JSON 对象';
              }
            }
            updates.schema = schema;
          }
          if (args.layout !== undefined) {
            let layout = args.layout;
            if (typeof layout === 'string') {
              try { layout = JSON.parse(layout); } catch {
                return 'layout 参数格式错误：无法解析为 JSON 对象';
              }
            }
            updates.layout = layout;
          }
          if (args.capability !== undefined) {
            let capability = args.capability;
            if (typeof capability === 'string') {
              try { capability = JSON.parse(capability); } catch {
                return 'capability 参数格式错误：无法解析为 JSON 对象';
              }
            }
            updates.capability = capability;
          }

          if (Object.keys(updates).length === 0) {
            return '未提供任何更新字段';
          }

          const app = await registry.update(args.app_id, updates);
          notifyAppUpdated(app);
          return `已更新应用「${app.name}」，ID: ${app.id}。\n` +
            `更新字段: ${Object.keys(updates).join(', ')}\n` +
            `Agent 工具已重新生成。`;
        } catch (err: any) {
          return `更新应用失败: ${err.message}`;
        }
      },
    },
    // ── 能力绑定/解绑（独立于 create/update，避免 Agent 擅自绑定）──
    {
      definition: {
        type: 'function',
        function: {
          name: 'aaa_capability_bind',
          description:
            '为 AAA 应用绑定一个 capability-center 外部能力（如发邮件、生成图片等）。' +
            '绑定后该能力会作为按钮显示在应用 Toolbar 中，用户点击后对选中记录执行能力调用。\n' +
            '重要：绑定前必须先调用 capability_discover 查看目标能力的 inputSchema，' +
            '然后对照应用的 schema 字段，生成正确的 input_mapping。' +
            'input_mapping 的每个 key 是能力参数名，value 是 { field: "字段ID" }（从记录取值）' +
            '或 { literal: "固定值" }（直接传入）。' +
            '可选的 output_mapping 将能力返回数据回填到记录字段。',
          parameters: {
            type: 'object',
            properties: {
              app_id: {
                type: 'string',
                description: '要绑定能力的 AAA 应用 ID',
              },
              capability_id: {
                type: 'string',
                description: 'capability-center 中已注册的能力 ID（需先通过 capability_discover 确认存在）',
              },
              button_label: {
                type: 'string',
                description: 'Toolbar 按钮显示文本，如"发邮件""生成封面图"',
              },
              input_mapping: {
                type: 'object',
                description:
                  '输入参数映射。key=能力参数名，value={field:字段ID}|{literal:固定值}。\n' +
                  '示例: {"to": {"field": "email"}, "lang": {"literal": "zh-CN"}}',
              },
              output_mapping: {
                type: 'object',
                description:
                  '输出映射（可选）。key=能力返回data的字段名，value=app字段ID。\n' +
                  '示例: {"image_url": "cover"} 表示把返回的 image_url 写入记录的 cover 字段',
              },
            },
            required: ['app_id', 'capability_id', 'button_label', 'input_mapping'],
          },
          'x-hitl': {
            type: 'confirm',
            message: '允许 Agent 为应用「{app_id}」绑定能力「{capability_id}」吗？',
            timeout: 300_000,
          },
        },
      },
      execute: async (args) => {
        try {
          if (!args.app_id) return '绑定失败: 缺少 app_id 参数';
          if (!args.capability_id) return '绑定失败: 缺少 capability_id 参数';
          if (!args.button_label) return '绑定失败: 缺少 button_label 参数';
          if (!args.input_mapping) return '绑定失败: 缺少 input_mapping 参数';

          // 兼容 LLM 将 input_mapping/output_mapping 序列化为字符串的情况
          let inputMapping = args.input_mapping;
          if (typeof inputMapping === 'string') {
            try { inputMapping = JSON.parse(inputMapping); } catch {
              return 'input_mapping 参数格式错误：无法解析为 JSON 对象';
            }
          }
          let outputMapping = args.output_mapping;
          if (typeof outputMapping === 'string') {
            try { outputMapping = JSON.parse(outputMapping); } catch {
              return 'output_mapping 参数格式错误：无法解析为 JSON 对象';
            }
          }

          // 取现有应用配置
          const app = registry.get(args.app_id);
          if (!app) return `应用「${args.app_id}」不存在`;

          // 构造新的 capability（过滤同 capabilityId 旧绑定后追加新的）
          const capabilities: CapabilityType[] = app.capability.capabilities.includes('custom')
            ? app.capability.capabilities
            : [...app.capability.capabilities, 'custom' as CapabilityType];
          const customCapabilities = [
            ...(app.capability.customCapabilities || []).filter(
              (b) => b.capabilityId !== args.capability_id,
            ),
            {
              capabilityId: args.capability_id,
              buttonLabel: args.button_label,
              inputMapping,
              ...(outputMapping ? { outputMapping } : {}),
            },
          ];

          const updated = await registry.update(args.app_id, {
            capability: { capabilities, customCapabilities },
          });
          notifyAppUpdated(updated);

          return `已为应用「${updated.name}」绑定能力「${args.capability_id}」。\n` +
            `按钮文本: ${args.button_label}\n` +
            `输入映射: ${JSON.stringify(inputMapping)}\n` +
            (outputMapping ? `输出映射: ${JSON.stringify(outputMapping)}` : '无输出映射（仅执行不回填）');
        } catch (err: any) {
          return `绑定能力失败: ${err.message}`;
        }
      },
    },
    {
      definition: {
        type: 'function',
        function: {
          name: 'aaa_capability_unbind',
          description: '解除 AAA 应用绑定的一个 capability-center 外部能力。',
          parameters: {
            type: 'object',
            properties: {
              app_id: {
                type: 'string',
                description: '应用 ID',
              },
              capability_id: {
                type: 'string',
                description: '要解绑的能力 ID',
              },
            },
            required: ['app_id', 'capability_id'],
          },
          'x-hitl': {
            type: 'confirm',
            message: '允许 Agent 解除应用「{app_id}」的能力绑定「{capability_id}」吗？',
            timeout: 300_000,
          },
        },
      },
      execute: async (args) => {
        try {
          if (!args.app_id) return '解绑失败: 缺少 app_id 参数';
          if (!args.capability_id) return '解绑失败: 缺少 capability_id 参数';

          const app = registry.get(args.app_id);
          if (!app) return `应用「${args.app_id}」不存在`;

          const existing = (app.capability.customCapabilities || [])
            .find((b) => b.capabilityId === args.capability_id);
          if (!existing) {
            return `应用「${app.name}」未绑定能力「${args.capability_id}」，无需解绑`;
          }

          // 过滤掉指定绑定
          const customCapabilities = (app.capability.customCapabilities || [])
            .filter((b) => b.capabilityId !== args.capability_id);

          // 若 customCapabilities 变空，从 capabilities 移除 'custom'
          const capabilities: CapabilityType[] = customCapabilities.length > 0
            ? app.capability.capabilities
            : app.capability.capabilities.filter((c: CapabilityType) => c !== 'custom');

          const updated = await registry.update(args.app_id, {
            capability: { capabilities, customCapabilities },
          });
          notifyAppUpdated(updated);

          return `已解除应用「${updated.name}」的能力绑定「${args.capability_id}」。`;
        } catch (err: any) {
          return `解绑能力失败: ${err.message}`;
        }
      },
    },
    {
      definition: {
        type: 'function',
        function: {
          name: 'aaa_ai_action_define',
          description:
            '为 AAA 应用定义一个 AI Action（基于 LLM 的应用级能力模板）。' +
            '定义后该 Action 会作为按钮显示在应用行操作区，用户点击后对单条记录执行 LLM 调用。\n' +
            '适用场景：为记录生成摘要、推荐语、翻译、分类标签、改写润色等文本生成任务。\n' +
            '与 aaa_capability_bind 的区别：ai_action 调用 LLM 生成文本，capability_bind 调用外部 HTTP 能力。\n' +
            '重要：prompt 模板中使用 {{字段ID}} 占位符引用记录字段，运行时会自动替换为字段值。',
          parameters: {
            type: 'object',
            properties: {
              app_id: {
                type: 'string',
                description: '要定义 AI Action 的 AAA 应用 ID',
              },
              action_id: {
                type: 'string',
                description: 'Action 唯一 ID（^[a-zA-Z_][a-zA-Z0-9_]*$），如 write_summary、translate',
              },
              button_label: {
                type: 'string',
                description: '按钮显示文本，如"写摘要""翻译""生成推荐语"',
              },
              system_prompt: {
                type: 'string',
                description:
                  'System prompt 模板。支持 {{字段ID}} 占位符。\n' +
                  '示例: "你是图书推荐助手，根据书名和简介生成 100 字以内的推荐语。"',
              },
              user_prompt: {
                type: 'string',
                description:
                  'User prompt 模板。支持 {{字段ID}} 占位符。\n' +
                  '示例: "书名：{{title}}\n简介：{{description}}\n请生成推荐语。"',
              },
              output_mapping: {
                type: 'object',
                description:
                  '输出映射（可选）。key 为输出字段名，value 为要回填的 app 字段 ID。\n' +
                  '单 key 时：LLM 返回整段文本直接回填到对应字段。\n' +
                  '多 key 时：要求 LLM 在 system_prompt 中输出 JSON 对象，按 key 映射回填到多个字段。若 LLM 输出非 JSON 则仅回填第一个 key。\n' +
                  '示例: {"summary": "recommendation"} 表示把生成的文本写入 recommendation 字段。\n' +
                  '多字段示例: {"score": "rating", "reason": "comment"} 表示从 LLM 输出的 JSON 中取 score/rason 分别写入 rating/comment 字段。\n' +
                  '未配置时仅展示结果不回填。',
              },
              temperature: {
                type: 'number',
                description: 'LLM 温度参数（0-2），默认 0.7。创意任务建议 0.7-1.0，精确任务建议 0.3',
              },
              max_tokens: {
                type: 'number',
                description: 'LLM 最大输出 token 数，默认 800',
              },
            },
            required: ['app_id', 'action_id', 'button_label', 'system_prompt', 'user_prompt'],
          },
          'x-hitl': {
            type: 'confirm',
            message: '允许 Agent 为应用「{app_id}」定义 AI Action「{action_id}」吗？',
            timeout: 300_000,
          },
        },
      },
      execute: async (args) => {
        try {
          if (!args.app_id) return '定义失败: 缺少 app_id 参数';
          if (!args.action_id) return '定义失败: 缺少 action_id 参数';
          if (!args.button_label) return '定义失败: 缺少 button_label 参数';
          if (!args.system_prompt) return '定义失败: 缺少 system_prompt 参数';
          if (!args.user_prompt) return '定义失败: 缺少 user_prompt 参数';

          // 兼容 LLM 将 output_mapping 序列化为字符串的情况
          let outputMapping: Record<string, string> | undefined;
          if (args.output_mapping) {
            if (typeof args.output_mapping === 'string') {
              try { outputMapping = JSON.parse(args.output_mapping); } catch {
                return 'output_mapping 参数格式错误：无法解析为 JSON 对象';
              }
            } else {
              outputMapping = args.output_mapping;
            }
          }

          const app = registry.get(args.app_id);
          if (!app) return `应用「${args.app_id}」不存在`;

          // 构造 AIActionDef
          const action: AIActionDef = {
            id: args.action_id,
            buttonLabel: args.button_label,
            systemPrompt: args.system_prompt,
            userPrompt: args.user_prompt,
            ...(outputMapping ? { outputMapping } : {}),
            ...(typeof args.temperature === 'number' ? { temperature: args.temperature } : {}),
            ...(typeof args.max_tokens === 'number' ? { maxTokens: args.max_tokens } : {}),
          };

          // 更新 capability：确保包含 'ai_action'，过滤同 id 旧定义后追加新的
          const capabilities: CapabilityType[] = app.capability.capabilities.includes('ai_action')
            ? app.capability.capabilities
            : [...app.capability.capabilities, 'ai_action' as CapabilityType];
          const aiActions = [
            ...(app.capability.aiActions || []).filter((a) => a.id !== args.action_id),
            action,
          ];

          const updated = await registry.update(args.app_id, {
            capability: { capabilities, aiActions },
          });
          notifyAppUpdated(updated);

          return `已为应用「${updated.name}」定义 AI Action「${args.action_id}」。\n` +
            `按钮文本: ${args.button_label}\n` +
            `System prompt: ${args.system_prompt.slice(0, 80)}${args.system_prompt.length > 80 ? '...' : ''}\n` +
            `User prompt: ${args.user_prompt.slice(0, 80)}${args.user_prompt.length > 80 ? '...' : ''}\n` +
            (outputMapping ? `输出映射: ${JSON.stringify(outputMapping)}` : '无输出映射（仅展示结果不回填）');
        } catch (err: any) {
          return `定义 AI Action 失败: ${err.message}`;
        }
      },
    },
    {
      definition: {
        type: 'function',
        function: {
          name: 'aaa_ai_action_remove',
          description: '移除 AAA 应用的一个 AI Action 定义。',
          parameters: {
            type: 'object',
            properties: {
              app_id: {
                type: 'string',
                description: '应用 ID',
              },
              action_id: {
                type: 'string',
                description: '要移除的 AI Action ID',
              },
            },
            required: ['app_id', 'action_id'],
          },
          'x-hitl': {
            type: 'confirm',
            message: '允许 Agent 移除应用「{app_id}」的 AI Action「{action_id}」吗？',
            timeout: 300_000,
          },
        },
      },
      execute: async (args) => {
        try {
          if (!args.app_id) return '移除失败: 缺少 app_id 参数';
          if (!args.action_id) return '移除失败: 缺少 action_id 参数';

          const app = registry.get(args.app_id);
          if (!app) return `应用「${args.app_id}」不存在`;

          const existing = (app.capability.aiActions || []).find((a) => a.id === args.action_id);
          if (!existing) {
            return `应用「${app.name}」未定义 AI Action「${args.action_id}」，无需移除`;
          }

          // 过滤掉指定 action
          const aiActions = (app.capability.aiActions || []).filter((a) => a.id !== args.action_id);

          // 若 aiActions 变空，从 capabilities 移除 'ai_action'
          const capabilities: CapabilityType[] = aiActions.length > 0
            ? app.capability.capabilities
            : app.capability.capabilities.filter((c: CapabilityType) => c !== 'ai_action');

          const updated = await registry.update(args.app_id, {
            capability: { capabilities, aiActions },
          });
          notifyAppUpdated(updated);

          return `已移除应用「${updated.name}」的 AI Action「${args.action_id}」。`;
        } catch (err: any) {
          return `移除 AI Action 失败: ${err.message}`;
        }
      },
    },
  ];

  // 注册工具定义到 DynamicAgentToolRegistry（定义始终注册，保留「暂停」语义）
  const toolNames = tools.map(t => t.definition.function.name);
  for (const tool of tools) {
    dynamicToolRegistry.registerExtensionTool(tool);
  }
  // 缓存工具名，供 set-tools-enabled handler 的运行时开关联动使用
  appLevelToolNames = toolNames;
  // 仅模块启用时添加自动启用标记；禁用时 Agent 看不到这批工具
  if (autoEnable) {
    dynamicToolRegistry.addAutoEnabledFunctions(toolNames);
  }
}

// ─────────────────────────── IPC Handlers ───────────────────────────

/**
 * 注册 AAA Runtime 的 IPC handlers
 *
 * 通道命名约定：aaa:<action> 或 aaa:crud-<action>
 * - 应用管理：aaa:list-apps / aaa:get-app / aaa:create-app / aaa:update-app / aaa:delete-app
 * - 数据 CRUD：aaa:crud-create / aaa:crud-update / aaa:crud-delete / aaa:crud-get / aaa:crud-query
 * - AI 能力：aaa:execute-ai-action（基于应用定义的 AI Action 模板调用 LLM）
 * - 导入导出：aaa:export-app / aaa:import-app
 */
function registerIPCHandlers(registry: AppRegistry, db: sqlite3.Database): void {
  // ── 应用管理 ──

  ipcMain.handle('aaa:list-apps', async () => {
    return registry.list();
  });

  ipcMain.handle('aaa:get-app', async (_event, appId: string) => {
    return registry.get(appId) ?? null;
  });

  ipcMain.handle('aaa:create-app', async (_event, config: AAAAppInput) => {
    const app = await registry.register(config);
    notifyAppRegistered(app);
    return app;
  });

  ipcMain.handle('aaa:update-app', async (_event, appId: string, updates: Partial<AAAAppInput>) => {
    const app = await registry.update(appId, updates);
    notifyAppUpdated(app);
    return app;
  });

  ipcMain.handle('aaa:delete-app', async (_event, appId: string) => {
    await registry.unregister(appId);
    notifyAppUnregistered(appId);
  });

  // ── 数据 CRUD ──

  ipcMain.handle('aaa:crud-create', async (_event, payload: { appId: string; data: Record<string, any> }) => {
    const app = registry.get(payload.appId);
    if (!app) throw new Error(`应用「${payload.appId}」不存在`);
    const storage = registry.getStorage();
    return await storage.create(payload.appId, app.schema, payload.data, 'user');
  });

  ipcMain.handle('aaa:crud-update', async (_event, payload: { appId: string; id: string; data: Record<string, any> }) => {
    const app = registry.get(payload.appId);
    if (!app) throw new Error(`应用「${payload.appId}」不存在`);
    const storage = registry.getStorage();
    return await storage.update(payload.appId, app.schema, payload.id, payload.data);
  });

  ipcMain.handle('aaa:crud-delete', async (_event, payload: { appId: string; id: string }) => {
    const storage = registry.getStorage();
    await storage.delete(payload.appId, payload.id);
  });

  ipcMain.handle('aaa:crud-get', async (_event, payload: { appId: string; id: string }) => {
    const app = registry.get(payload.appId);
    if (!app) throw new Error(`应用「${payload.appId}」不存在`);
    const storage = registry.getStorage();
    return await storage.findById(payload.appId, app.schema, payload.id);
  });

  ipcMain.handle('aaa:crud-query', async (_event, payload: { appId: string; options: QueryOptions }) => {
    const app = registry.get(payload.appId);
    if (!app) throw new Error(`应用「${payload.appId}」不存在`);
    const storage = registry.getStorage();
    return await storage.query(payload.appId, app.schema, payload.options || {});
  });

  // ── 应用导出/导入 ──

  // 导出应用为目录（内部调用 dialog 选择目录）
  ipcMain.handle('aaa:export-app', async (_event, payload: { appId: string }) => {
    const app = registry.get(payload.appId);
    if (!app) throw new Error(`应用「${payload.appId}」不存在`);

    // 弹出目录选择对话框
    const result = await dialog.showSaveDialog({
      title: `导出应用「${app.name}」`,
      defaultPath: `aaa-app-${app.id}`,
      buttonLabel: '导出',
      properties: ['createDirectory'],
    });

    if (result.canceled || !result.filePath) {
      return { success: false, canceled: true };
    }

    try {
      await exportApp(registry, payload.appId, result.filePath);
      return { success: true, dir: result.filePath };
    } catch (err: any) {
      return { success: false, error: err.message ?? String(err) };
    }
  });

  // 从目录导入应用（内部调用 dialog 选择目录）
  ipcMain.handle('aaa:import-app', async () => {
    const result = await dialog.showOpenDialog({
      title: '导入 AAA 应用',
      buttonLabel: '导入',
      properties: ['openDirectory'],
    });

    if (result.canceled || result.filePaths.length === 0) {
      return { success: false, canceled: true };
    }

    const sourceDir = result.filePaths[0];
    try {
      const app = await importApp(registry, sourceDir);
      notifyAppRegistered(app);
      return { success: true, app };
    } catch (err: any) {
      return { success: false, error: err.message ?? String(err) };
    }
  });

  // ── 自定义能力执行 ──

  /**
   * 对选中记录执行已绑定的 custom capability
   *
   * 流程：查 app 配置 → 找 binding → 查记录 → 按 inputMapping 构造 args
   *      → 调 capabilityRegistry.execute → 按 outputMapping 回填到记录
   *
   * 错误契约（H6 统一）：失败时 throw Error，由前端 try-catch 捕获。
   * 成功时返回 { data }，data 为 capability 执行结果。
   */
  ipcMain.handle(
    'aaa:execute-custom-capability',
    async (_event, payload: { appId: string; capabilityId: string; recordId: string }) => {
      const { appId, capabilityId, recordId } = payload;

      // 1. 查 app 配置
      const app = registry.get(appId);
      if (!app) {
        throw new Error(`应用「${appId}」不存在`);
      }

      // 2. 找到对应的 CustomCapabilityBinding
      const binding = (app.capability.customCapabilities || [])
        .find((b) => b.capabilityId === capabilityId);
      if (!binding) {
        throw new Error(`应用「${appId}」未绑定能力「${capabilityId}」`);
      }

      // 3. 查记录
      const storage = registry.getStorage();
      const record = await storage.findById(appId, app.schema, recordId);
      if (!record) {
        throw new Error(`记录「${recordId}」不存在`);
      }

      // 4. 按 inputMapping 构造 args
      const args: Record<string, any> = {};
      for (const [paramName, mapping] of Object.entries(binding.inputMapping)) {
        if ('field' in mapping) {
          // 从记录字段取值
          args[paramName] = record[mapping.field];
        } else if ('literal' in mapping) {
          // 字面量直接用
          args[paramName] = mapping.literal;
        }
      }

      // 5. 调用 capability-center 执行能力
      const result = await capabilityRegistry.execute(db, capabilityId, args);

      // capability 内部执行失败也视为错误抛出（统一 throw 契约）
      if (!result.success) {
        throw new Error(result.error || `能力「${capabilityId}」执行失败`);
      }

      // 6. 若有 outputMapping 且执行成功，回填到记录
      if (binding.outputMapping && result.data) {
        try {
          const updateData: Record<string, any> = {};
          for (const [dataField, appFieldId] of Object.entries(binding.outputMapping)) {
            if (result.data[dataField] !== undefined) {
              updateData[appFieldId] = result.data[dataField];
            }
          }
          if (Object.keys(updateData).length > 0) {
            await storage.update(appId, app.schema, recordId, updateData);
          }
        } catch (fillErr: any) {
          // 回填失败不阻断执行结果的返回
          console.warn(`[AAA Runtime] outputMapping 回填失败: ${fillErr.message}`);
        }
      }

      return { data: result.data };
    },
  );

  // ── AI Action 执行 ──

  /**
   * 对选中记录执行已定义的 AI Action
   *
   * 流程：查 app 配置 → 找 AIActionDef → 查记录 → 填充 prompt 模板 → 调 LLM
   *      → 若有 outputMapping 且只有一个 key，将整段文本回填到对应字段
   *
   * 错误契约（H6 统一）：失败时 throw Error，由前端 try-catch 捕获。
   * 成功时返回 { content }，content 为 LLM 生成文本。
   */
  ipcMain.handle(
    'aaa:execute-ai-action',
    async (_event, payload: { appId: string; actionId: string; recordId: string }) => {
      const { appId, actionId, recordId } = payload;

      // 1. 查 app 配置
      const app = registry.get(appId);
      if (!app) {
        throw new Error(`应用「${appId}」不存在`);
      }

      // 2. 找到对应的 AIActionDef
      const action = (app.capability.aiActions || []).find((a) => a.id === actionId);
      if (!action) {
        throw new Error(`应用「${appId}」未定义 AI Action「${actionId}」`);
      }

      // 3. 查记录
      const storage = registry.getStorage();
      const record = await storage.findById(appId, app.schema, recordId);
      if (!record) {
        throw new Error(`记录「${recordId}」不存在`);
      }

      // 4. 调用 LLM 执行 AI Action
      const content = await runAIAction(db, action, record);

      // 5. 若有 outputMapping，将 LLM 输出回填到应用字段
      if (action.outputMapping && Object.keys(action.outputMapping).length > 0) {
        try {
          const updateData: Record<string, any> = {};
          const mappingEntries = Object.entries(action.outputMapping);

          if (mappingEntries.length === 1) {
            // 单 key：整段文本回填到对应字段
            const appFieldId = mappingEntries[0][1];
            updateData[appFieldId] = content;
          } else {
            // 多 key：尝试将 LLM 输出解析为 JSON，按 key 映射回填
            try {
              const parsed = JSON.parse(content);
              if (typeof parsed === 'object' && parsed !== null) {
                for (const [dataField, appFieldId] of mappingEntries) {
                  if (parsed[dataField] !== undefined) {
                    updateData[appFieldId] = parsed[dataField];
                  }
                }
              } else {
                // 解析结果不是对象，仅回填第一个 key
                updateData[mappingEntries[0][1]] = content;
              }
            } catch {
              // JSON 解析失败，仅回填第一个 key
              updateData[mappingEntries[0][1]] = content;
            }
          }

          if (Object.keys(updateData).length > 0) {
            await storage.update(appId, app.schema, recordId, updateData);
          }
        } catch (fillErr: any) {
          // 回填失败不阻断结果返回
          console.warn(`[AAA Runtime] AI Action outputMapping 回填失败: ${fillErr.message}`);
        }
      }

      return { content };
    },
  );

  // ── 工具启用/禁用控制 ──

  /**
   * 控制所有 AAA 应用的 Agent 工具是否自动启用
   *
   * 前端 onEnable/onDisable 调用，实现工具的完整启用/禁用闭环。
   * 覆盖两类工具（均只动启用标记，定义保留）：
   * - 应用 CRUD 工具（<appId>_create 等）：禁用时移除标记，启用时恢复
   * - 应用级工具（aaa_app_create 等 9 个）：同上对称处理
   *
   * 同时同步 AppRegistry 的 toolsAutoEnabled 标志，保证开关切换后
   * 新注册/更新的应用遵循当前状态（如禁用期间 Agent 创建的应用不自动启用）。
   */
  ipcMain.handle('aaa:set-tools-enabled', async (_event, payload: { enabled: boolean }) => {
    const apps = registry.list();
    const toolSuffixes = ['create', 'update', 'delete', 'query', 'get', 'count'];

    // 同步标志：影响后续 register/update 路径的自动启用行为
    registry.setToolsAutoEnabled(payload.enabled);

    // 应用级工具（aaa_app_* 等）与 CRUD 工具同步移除/恢复标记，
    // 否则模块关闭后 Agent 仍可调用 aaa_app_create 等工具绕过禁用状态
    if (payload.enabled) {
      // 重新自动启用应用的 CRUD 工具（尊重应用级开关：停用的应用不恢复）
      for (const app of apps) {
        if (app.agentToolsEnabled === false) continue;
        for (const suffix of toolSuffixes) {
          dynamicToolRegistry.addAutoEnabledFunction(`${app.id}_${suffix}`);
        }
      }
      // 恢复应用级工具的自动启用标记
      dynamicToolRegistry.addAutoEnabledFunctions(appLevelToolNames);
      console.log(`[AAA Runtime] Tools enabled for ${apps.length} app(s)`);
    } else {
      // 移除所有应用的自动启用标记（工具定义保留，但 Agent 不再看到）
      for (const app of apps) {
        for (const suffix of toolSuffixes) {
          dynamicToolRegistry.removeAutoEnabledFunction(`${app.id}_${suffix}`);
        }
      }
      // 移除应用级工具的自动启用标记（同上，定义保留）
      for (const name of appLevelToolNames) {
        dynamicToolRegistry.removeAutoEnabledFunction(name);
      }
      console.log(`[AAA Runtime] Tools disabled for ${apps.length} app(s)`);
    }
  });

  /**
   * 应用级 Agent 工具开关：设置单个应用的 CRUD 工具是否对 Agent 暴露
   *
   * 语义：停用后该应用的 6 个 CRUD 工具不对 Agent 可见（省 token），
   * 前端运行时走 aaa:crud-* IPC 直连存储，不受影响。
   * 与模块级开关（aaa:set-tools-enabled）为 AND 叠加关系。
   */
  ipcMain.handle(
    'aaa:set-app-tools-enabled',
    async (_event, payload: { appId: string; enabled: boolean }) => {
      return registry.setAgentToolsEnabled(payload.appId, payload.enabled);
    },
  );
}

// ─────────────────────────── 事件推送 ───────────────────────────

/** 推送应用注册事件到所有渲染进程 */
function notifyAppRegistered(app: AAAApp): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send('aaa:app-registered', app);
    }
  }
}

/** 推送应用注销事件到所有渲染进程 */
function notifyAppUnregistered(appId: string): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send('aaa:app-unregistered', appId);
    }
  }
}

/** 推送应用更新事件到所有渲染进程（让前端刷新应用列表和当前视图） */
function notifyAppUpdated(app: AAAApp): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send('aaa:app-updated', app);
    }
  }
}
