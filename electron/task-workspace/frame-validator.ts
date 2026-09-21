/**
 * Frame Validator — 帧布局校验
 *
 * 校验 Agent 生成的帧数据是否合法：
 * 1. 必填字段检查
 * 2. Widget 类型检查
 * 3. 数据大小限制
 */

import type { WidgetPlacement, CardAction } from './types';

/** 合法 Widget 类型（与 src/task-workspace/types.ts 的 WidgetType 保持同步） */
const VALID_WIDGET_TYPES = new Set([
  'DataTable', 'MetricCard', 'MarkdownText',
  'ComparisonGrid', 'InfoCard', 'TimelineView',
  'Diagram', 'DataChart',
  'PaperList', 'EvidenceBoard', 'ClaimVerifyCard',
  'Mermaid',
]);

/** 单帧 Widget 数量上限 */
const MAX_WIDGETS = 12;

/** 单帧 JSON 序列化后的大小上限（512KB） */
const MAX_FRAME_SIZE = 512 * 1024;

/** 校验结果 */
export interface ValidationResult {
  valid: boolean;
  error?: string;
}

/** 校验帧布局 */
export function validateFrame(frame: {
  title?: string;
  widgets?: WidgetPlacement[];
  actions?: CardAction[];
  agentNote?: string | null;
}): ValidationResult {
  // 标题校验
  if (!frame.title || typeof frame.title !== 'string' || frame.title.trim().length === 0) {
    return { valid: false, error: '帧标题不能为空' };
  }

  // Widget 数组校验
  if (!Array.isArray(frame.widgets)) {
    return { valid: false, error: 'widgets 必须是数组' };
  }

  if (frame.widgets.length === 0) {
    return { valid: false, error: '帧至少包含一个 Widget' };
  }

  if (frame.widgets.length > MAX_WIDGETS) {
    return { valid: false, error: `Widget 数量不能超过 ${MAX_WIDGETS} 个` };
  }

  // 逐个校验 Widget
  for (let i = 0; i < frame.widgets.length; i++) {
    const w = frame.widgets[i];
    const err = validateWidget(w, i);
    if (err) return { valid: false, error: err };
  }

  // 按钮数组校验
  if (frame.actions && !Array.isArray(frame.actions)) {
    return { valid: false, error: 'actions 必须是数组' };
  }

  if (frame.actions) {
    for (let i = 0; i < frame.actions.length; i++) {
      const a = frame.actions[i];
      if (!a.id || !a.label) {
        return { valid: false, error: `第 ${i + 1} 个按钮缺少 id 或 label` };
      }
    }
  }

  // 整体大小校验
  const serialized = JSON.stringify(frame);
  if (serialized.length > MAX_FRAME_SIZE) {
    return { valid: false, error: `帧数据过大（${(serialized.length / 1024).toFixed(0)}KB），上限 ${MAX_FRAME_SIZE / 1024}KB` };
  }

  return { valid: true };
}

/** 校验单个 Widget */
function validateWidget(w: WidgetPlacement, index: number): string | null {
  if (!w.type || !VALID_WIDGET_TYPES.has(w.type)) {
    return `第 ${index + 1} 个 Widget 的类型 "${w.type}" 不合法，可用类型: ${Array.from(VALID_WIDGET_TYPES).join('/')}`;
  }

  if (!w.data || typeof w.data !== 'object') {
    return `第 ${index + 1} 个 Widget 缺少 data 字段`;
  }

  // colSpan 范围校验
  if (w.colSpan !== undefined) {
    if (typeof w.colSpan !== 'number' || w.colSpan < 1 || w.colSpan > 12) {
      return `第 ${index + 1} 个 Widget 的 colSpan 必须在 1-12 之间`;
    }
  }

  // 各 Widget 类型的必需字段校验（漏填时给出明确错误，避免渲染层 Vue warn）
  const dataErr = validateWidgetData(w.type, w.data, index);
  if (dataErr) return dataErr;

  return null;
}

/**
 * 校验各 Widget 类型的必需字段
 * - 与前端 Widget 组件的 required props 对齐
 * - 漏填时返回明确错误，Agent 收到后可自动补全重试
 */
function validateWidgetData(type: string, data: any, index: number): string | null {
  const pos = `第 ${index + 1} 个 Widget（${type}）`;
  switch (type) {
    case 'MarkdownText':
      if (!data.content || typeof data.content !== 'string') {
        return `${pos} 缺少必需字段 data.content（markdown 文本）`;
      }
      break;
    case 'InfoCard':
      if (!data.title || typeof data.title !== 'string') {
        return `${pos} 缺少必需字段 data.title（卡片标题）`;
      }
      if (!data.content || typeof data.content !== 'string') {
        return `${pos} 缺少必需字段 data.content（markdown 文本）`;
      }
      break;
    case 'ComparisonGrid':
      if (!Array.isArray(data.items) || data.items.length === 0) {
        return `${pos} 缺少必需字段 data.items（对比项数组）`;
      }
      for (let j = 0; j < data.items.length; j++) {
        if (!data.items[j].name) {
          return `${pos} 第 ${j + 1} 个 item 缺少必需字段 name`;
        }
      }
      break;
    case 'DataTable':
      if (!Array.isArray(data.columns)) {
        return `${pos} 缺少必需字段 data.columns（列名数组）`;
      }
      if (!Array.isArray(data.rows)) {
        return `${pos} 缺少必需字段 data.rows（行数据数组）`;
      }
      break;
    case 'MetricCard':
      if (!Array.isArray(data.metrics) || data.metrics.length === 0) {
        return `${pos} 缺少必需字段 data.metrics（指标数组）`;
      }
      break;
    case 'TimelineView':
      if (!Array.isArray(data.events) || data.events.length === 0) {
        return `${pos} 缺少必需字段 data.events（事件数组）`;
      }
      break;
    case 'Diagram':
      if (!data.layout) {
        return `${pos} 缺少必需字段 data.layout（mindmap|flowchart）`;
      }
      if (!Array.isArray(data.nodes)) {
        return `${pos} 缺少必需字段 data.nodes（节点数组）`;
      }
      break;
    case 'DataChart':
      if (!data.type) {
        return `${pos} 缺少必需字段 data.type（图表类型）`;
      }
      if (!Array.isArray(data.series)) {
        return `${pos} 缺少必需字段 data.series（系列数组）`;
      }
      break;
    case 'PaperList':
      if (!Array.isArray(data.papers) || data.papers.length === 0) {
        return `${pos} 缺少必需字段 data.papers（论文数组）`;
      }
      for (let j = 0; j < data.papers.length; j++) {
        if (!data.papers[j].title) {
          return `${pos} 第 ${j + 1} 篇论文缺少必需字段 title`;
        }
      }
      break;
    case 'EvidenceBoard':
      if (!Array.isArray(data.items) || data.items.length === 0) {
        return `${pos} 缺少必需字段 data.items（证据数组）`;
      }
      for (let j = 0; j < data.items.length; j++) {
        const item = data.items[j];
        if (!item.claim) {
          return `${pos} 第 ${j + 1} 条证据缺少必需字段 claim`;
        }
        if (!item.source) {
          return `${pos} 第 ${j + 1} 条证据缺少必需字段 source`;
        }
        // stance 校验：非法值会导致前端徽标渲染异常
        const VALID_STANCES = ['supports', 'contradicts', 'neutral'];
        if (!VALID_STANCES.includes(item.stance)) {
          return `${pos} 第 ${j + 1} 条证据的 stance 必须为 ${VALID_STANCES.join('/')}`;
        }
      }
      break;
    case 'Mermaid':
      // mermaid 源码必须是字符串（语法正确性由前端渲染时校验，失败降级显示源码）
      if (!data.chart || typeof data.chart !== 'string') {
        return `${pos} 缺少必需字段 data.chart（mermaid 源码字符串）`;
      }
      break;
    case 'ClaimVerifyCard':
      if (!data.claim || typeof data.claim !== 'string') {
        return `${pos} 缺少必需字段 data.claim（待验证结论）`;
      }
      // verdict 校验：非法值会导致前端状态徽标渲染异常
      const VALID_VERDICTS = ['confirmed', 'needs_revision', 'inconclusive'];
      if (!VALID_VERDICTS.includes(data.verdict)) {
        return `${pos} data.verdict 必须为 ${VALID_VERDICTS.join('/')}`;
      }
      break;
  }
  return null;
}
