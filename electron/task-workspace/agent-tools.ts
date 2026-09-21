/**
 * Agent 工具定义与执行器
 *
 * 两个工具：
 * 1. task_ws_render_frame — 生成帧（写入数据库）
 * 2. task_ws_update_state — 更新任务状态
 *
 * 工具不注册到 DynamicAgentToolRegistry，由 Agent Runner 直接管理执行。
 * 这样 Agent Runner 可以注入 taskId 等上下文，且不影响其他 Agent 的工具列表。
 *
 * Phase B: 通过 dynamicToolRegistry 只读导入外部工具（current_time/web_search/memory_search 等），
 * 外部工具的执行委托给 dynamicToolRegistry.executeTool(name, args, db)。
 */

import type sqlite3 from 'sqlite3';
import type { WidgetPlacement, CardAction } from './types';
import type { FrameManager } from './frame-manager';
import type { StateManager } from './state-manager';

/** 工具执行上下文（由 Agent Runner 注入） */
export interface ToolExecutionContext {
  taskId: string;
  frameManager: FrameManager;
  stateManager: StateManager;
  isRebuild: boolean;
  /** 数据库引用，供 dynamicToolRegistry.executeTool 使用（Phase B） */
  db: sqlite3.Database;
}

/** OpenAI 兼容的工具定义格式 */
export interface ToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, any>;
  };
}

/** 获取所有工具定义（传给 LLM） */
export function getToolDefinitions(): ToolDefinition[] {
  return [RENDER_FRAME_DEF, UPDATE_STATE_DEF];
}

/** 执行工具 */
export async function executeTool(
  name: string,
  args: any,
  ctx: ToolExecutionContext,
): Promise<string> {
  switch (name) {
    case 'task_ws_render_frame':
      return executeRenderFrame(args, ctx);
    case 'task_ws_update_state':
      return executeUpdateState(args, ctx);
    default:
      return `未知工具: ${name}`;
  }
}

// ── task_ws_render_frame ──

const RENDER_FRAME_DEF: ToolDefinition = {
  type: 'function',
  function: {
    name: 'task_ws_render_frame',
    description:
      '生成一帧完整的界面。每次响应必须调用此工具。帧内通过 widgets 数组组合 Widget，通过 actions 数组提供可交互按钮。',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '帧标题' },
        subtitle: { type: 'string', description: '帧副标题（可选）' },
        icon: { type: 'string', description: '帧图标 emoji（可选）' },
        widgets: {
          type: 'array',
          description: 'Widget 布局数组',
          items: {
            type: 'object',
            properties: {
              type: {
                type: 'string',
                enum: ['DataTable', 'MetricCard', 'MarkdownText', 'ComparisonGrid', 'InfoCard', 'TimelineView', 'Diagram', 'DataChart', 'PaperList', 'EvidenceBoard', 'ClaimVerifyCard', 'Mermaid'],
                description: 'Widget 类型',
              },
              title: { type: 'string', description: 'Widget 标题（可选）' },
              data: {
                type: 'object',
                description:
                  'Widget 数据，结构因 type 而异（标注「必填」的字段不可省略）：\n' +
                  'DataTable: { columns: string[], rows: any[][], cellRenderers? }\n' +
                  'MetricCard: { metrics: [{ label, value, unit?, icon?, trend?, trendValue? }] }\n' +
                  'MarkdownText: { content(必填): "markdown 文本", mode?: "full"|"preview" }\n' +
                  'ComparisonGrid: { items: [{ name(必填), image?, highlight?, specs: { k: v } }] }\n' +
                  'InfoCard: { title(必填), icon?, content(必填): "markdown 文本", attributes?: [{ label, value }], cover?: "图片URL" }\n' +
                  'TimelineView: { events: [{ time, title, desc?, icon? }], direction?: "vertical"|"horizontal" }\n' +
                  'Diagram: { layout: "mindmap"|"flowchart", direction?: "LR"|"UD"|"RL"|"DU", nodes: [{ id, label, group? }], edges: [{ from, to, label? }] }\n' +
                  'DataChart: { type: "bar"|"line"|"area"|"pie"|"scatter"|"radar", xLabels?: string[], series: [{ name, data: number[], color? }], xLabel?, yLabel?, horizontal?, stacked?, legend?, indicators? }\n' +
                  'PaperList: { papers(必填): [{ title(必填), authors?: string[], abstract?, year?, doi?, url?, source?, citationCount? }] } — 学术论文卡片列表，paper_search 工具返回的结果可直接填入（字段名一致）\n' +
                  'EvidenceBoard: { items(必填): [{ source(必填), claim(必填), quote?, pageOrSection?, stance(必填): "supports"|"contradicts"|"neutral", relevance?, reliability? }] } — 证据面板，stance 用语义色区分立场，extract_evidence 工具的记录可填入（注意 page_or_section 改为 pageOrSection）\n' +
                  'ClaimVerifyCard: { claim(必填), verdict(必填): "confirmed"|"needs_revision"|"inconclusive", confidence?, assumptions?, supportingEvidence?, counterexamples?, reasoningIssues?: [{ type, description }], verificationMethod? } — 结论审视卡片，verify_claim 工具的审视结果可填入（注意 supporting_evidence→supportingEvidence、reasoning_issues→reasoningIssues、verification_method→verificationMethod）\n' +
                  'Mermaid: { chart(必填): "mermaid 语法源码字符串（不含 markdown 代码块包裹）" } — Mermaid 图表，支持 flowchart（含 subgraph 泳道）/sequenceDiagram/stateDiagram-v2/erDiagram/gantt/mindmap 语法，适用于业务流程（泳道/判断/并行分支）、系统交互时序、状态机、ER 图等需要形状语义的图；简单思维导图仍建议用 Diagram\n' +
                  '【图片引用】cover/image 等图片字段支持三种 URL：\n' +
                  '  1. workspace-image:///相对路径 —— 引用任务工作空间图片（URL 由 save_from_url / save_file 工具返回值提供，直接复制使用）\n' +
                  '  2. vault-image:///相对路径 —— 引用笔记仓库附件图片\n' +
                  '  3. https://... —— 网络图片\n' +
                  '若要展示 Agent 下载的图片，先调 save_from_url 下载，再把返回值中的 workspace-image:/// URL 填入 cover/image 字段。',
              },
              colSpan: { type: 'number', description: '占据列数 1-12，默认 12（整行）' },
            },
            required: ['type', 'data'],
          },
        },
        actions: {
          type: 'array',
          description: '可交互按钮列表（可选）',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: '动作 ID' },
              label: { type: 'string', description: '按钮文本' },
              variant: { type: 'string', enum: ['default', 'primary', 'danger'], description: '按钮样式（可选）' },
              icon: { type: 'string', description: '按钮图标 emoji（可选）' },
            },
            required: ['id', 'label'],
          },
        },
        agentNote: { type: 'string', description: 'Agent 的文字补充说明（可选）' },
      },
      required: ['title', 'widgets'],
    },
  },
};

async function executeRenderFrame(args: any, ctx: ToolExecutionContext): Promise<string> {
  const widgets: WidgetPlacement[] = (args.widgets || []).map((w: any, i: number) => ({
    type: w.type,
    title: w.title,
    data: w.data || {},
    colSpan: w.colSpan,
  }));

  const actions: CardAction[] = (args.actions || []).map((a: any) => ({
    id: a.id,
    label: a.label,
    variant: a.variant,
    icon: a.icon,
  }));

  if (ctx.isRebuild) {
    // 重新生成当前帧
    const latestFrame = await ctx.frameManager.getLatestFrame(ctx.taskId);
    if (!latestFrame) {
      throw new Error('重新生成失败：找不到当前帧');
    }
    await ctx.frameManager.rebuildFrame(latestFrame.id, {
      title: args.title,
      subtitle: args.subtitle,
      icon: args.icon,
      widgets,
      actions,
      agentNote: args.agentNote,
    });
    return `已重新生成第 ${latestFrame.index} 帧「${args.title}」`;
  } else {
    // 创建新帧（triggerMessage 和 triggerType 由 Agent Runner 通过 args 注入）
    const frame = await ctx.frameManager.createFrame({
      taskId: ctx.taskId,
      title: args.title,
      subtitle: args.subtitle,
      icon: args.icon,
      widgets,
      actions,
      triggerMessage: args._triggerMessage || '',
      triggerType: args._triggerType || 'task_init',
      agentNote: args.agentNote,
    });
    return `已生成第 ${frame.index} 帧「${args.title}」`;
  }
}

// ── task_ws_update_state ──

const UPDATE_STATE_DEF: ToolDefinition = {
  type: 'function',
  function: {
    name: 'task_ws_update_state',
    description:
      '更新任务状态。生成帧后必须调用此工具，记录任务当前的完成进度和下一步计划。\n' +
      '这是 Agent 的"记忆"，后续帧的生成将基于此状态进行规划。',
    parameters: {
      type: 'object',
      properties: {
        completedItems: {
          type: 'array',
          items: { type: 'string' },
          description: '已完成的事项列表（如 ["天气查询", "景点整理"]）',
        },
        currentPhase: {
          type: 'string',
          description: '当前正在进行的工作阶段（如"酒店筛选"）。如果任务已完成，设为 null',
        },
        pendingItems: {
          type: 'array',
          items: { type: 'string' },
          description: '待完成的事项列表（如 ["交通规划", "行程安排"]）',
        },
        contextSummary: {
          type: 'string',
          description:
            '任务进展与上一帧关键数据的简要概述（1-3 句话），供下一轮规划使用。\n' +
            '【重要】必须包含上一帧中出现的核心实体名（景点名/航班号/酒店名/商品名等），\n' +
            '禁止空泛描述（如"任务进行中"、"已生成帧"），\n' +
            '示例 ✅ "已整理青岛景点：栈桥、八大关、崂山；找到3个航班，南航CZ3852性价比最高"\n' +
            '示例 ❌ "已完成景点查询，正在继续"',
        },
      },
      required: ['completedItems', 'currentPhase', 'pendingItems', 'contextSummary'],
    },
  },
};

async function executeUpdateState(args: any, ctx: ToolExecutionContext): Promise<string> {
  await ctx.stateManager.updateState(ctx.taskId, {
    completedItems: args.completedItems,
    currentPhase: args.currentPhase,
    pendingItems: args.pendingItems,
    contextSummary: args.contextSummary ?? '',
  });
  return `任务状态已更新：已完成 ${args.completedItems?.length ?? 0} 项，当前阶段「${args.currentPhase || '无'}」，待完成 ${args.pendingItems?.length ?? 0} 项`;
}
