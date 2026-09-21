/**
 * Widget 组件类型定义
 *
 * 定义字段级 Widget 和视图级 Widget 的统一契约。
 * 字段级 Widget 绑定单个字段值（如 TextInput/Select），
 * 视图级 Widget 用于布局组合（如 Table/SearchBar）。
 */

import type { Component } from 'vue';
import type { FieldType } from '../aaa-runtime/types';

/**
 * 字段级 Widget 统一 props 契约
 *
 * 所有字段 Widget 必须实现此 props 接口，
 * 确保能被 Form Widget 统一调度。
 */
export interface WidgetProps {
  /** 当前字段值（v-model 双向绑定） */
  modelValue: any;
  /** 字段定义（含类型/标签/选项/校验规则等） */
  field: import('../aaa-runtime/types').FieldDef;
  /** 是否禁用 */
  disabled?: boolean;
  /** 占位文本 */
  placeholder?: string;
}

/**
 * 字段 Widget 注册项
 */
export interface WidgetRegistration {
  /** 适配的字段类型 */
  type: FieldType;
  /** Vue 组件 */
  component: Component;
  /** 在布局编辑器中的显示名 */
  displayName: string;
  /** 默认布局宽度 */
  defaultLayout?: 'full' | 'half' | 'third';
}

/** Widget emit 事件类型（v-model 标准） */
export interface WidgetEmits {
  (e: 'update:modelValue', value: any): void;
}

/**
 * 视图级 Widget 类型（非字段绑定，用于布局组合）
 *
 * 与后端 electron/aaa-runtime/types.ts 中的 ViewWidgetType 保持一致。
 */
export type ViewWidgetType =
  | 'SearchBar'
  | 'Table'
  | 'Pagination'
  | 'Form'
  | 'Toolbar'
  | 'Gallery'
  | 'Kanban'
  | 'Timeline'
  | 'Chart'
  | 'Statistics';

/**
 * 视图级 Widget 统一 props 契约
 *
 * 视图 Widget 不绑定单个字段值，而是接收视图配置与数据上下文。
 * 具体字段由各视图 Widget 自行声明，此处仅定义公共基础。
 */
export interface ViewWidgetProps {
  /** 视图配置（ViewWidgetConfig.options） */
  options?: Record<string, any>;
}
