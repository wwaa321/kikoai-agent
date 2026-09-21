/**
 * Widget Registry — Widget 组件注册中心
 *
 * 职责：
 * 1. 注册/查询字段级 Widget（按 FieldType 索引）
 * 2. 注册/查询视图级 Widget（按 ViewWidgetType 索引）
 * 3. 提供按 schema.field.type 自动选择 Widget 的能力
 *
 * 设计要点：
 * - 字段 Widget 遵循统一 props 契约（WidgetProps）
 * - 视图 Widget 为布局组件，props 由调用方按需传入
 * - 支持运行时注册，未来可由 Agent 动态扩展
 */

import type { Component } from 'vue';
import type { FieldType } from './types';
import type { WidgetRegistration, ViewWidgetType } from '../widgets/types';

class WidgetRegistryImpl {
  /** 字段 Widget 注册表：FieldType → WidgetRegistration */
  private fieldWidgets = new Map<FieldType, WidgetRegistration>();
  /** 视图 Widget 注册表：ViewWidgetType → Component */
  private viewWidgets = new Map<ViewWidgetType, Component>();

  /** 注册字段 Widget */
  registerFieldWidget(reg: WidgetRegistration): void {
    this.fieldWidgets.set(reg.type, reg);
  }

  /** 注册视图 Widget */
  registerViewWidget(type: ViewWidgetType, component: Component): void {
    this.viewWidgets.set(type, component);
  }

  /** 按 FieldType 获取字段 Widget 组件 */
  getFieldWidget(type: FieldType): Component | null {
    return this.fieldWidgets.get(type)?.component ?? null;
  }

  /** 获取字段 Widget 的注册信息（含 displayName / defaultLayout） */
  getFieldWidgetRegistration(type: FieldType): WidgetRegistration | null {
    return this.fieldWidgets.get(type) ?? null;
  }

  /** 按 ViewWidgetType 获取视图 Widget 组件 */
  getViewWidget(type: ViewWidgetType): Component | null {
    return this.viewWidgets.get(type) ?? null;
  }

  /** 列出所有已注册的字段 Widget 类型 */
  listFieldWidgetTypes(): FieldType[] {
    return Array.from(this.fieldWidgets.keys());
  }

  /** 列出所有已注册的视图 Widget 类型 */
  listViewWidgetTypes(): ViewWidgetType[] {
    return Array.from(this.viewWidgets.keys());
  }
}

/** Widget 注册中心单例 */
export const widgetRegistry = new WidgetRegistryImpl();
