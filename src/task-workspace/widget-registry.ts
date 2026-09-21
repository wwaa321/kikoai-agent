/**
 * Task Workspace Widget Registry — Task Workspace 专用 Widget 注册中心
 *
 * 职责：
 * 1. 注册 / 查询 Task Workspace 的 Widget 组件（按 WidgetType 字符串索引）
 * 2. 列出所有已注册的 Widget 类型，供调试与动态渲染使用
 *
 * 设计要点：
 * - 与 AAA Runtime 的 WidgetRegistry 物理隔离，避免类型耦合
 * - 只有一种 Widget 类型（展示型），不区分字段 / 视图 Widget
 * - 支持运行时注册，未来可由插件或 Agent 动态扩展
 * - WidgetType 受限于 src/task-workspace/types.ts 中定义的 6 种，但 registry
 *   本身不强制校验，以保持灵活性（调用方负责传入合法类型）
 */

import type { Component } from 'vue';

class TaskWorkspaceWidgetRegistryImpl {
  /** Widget 注册表：WidgetType 字符串 → Vue 组件 */
  private widgets = new Map<string, Component>();

  /** 注册一个 Widget 组件到指定 type */
  register(type: string, component: Component): void {
    this.widgets.set(type, component);
  }

  /** 按 type 获取 Widget 组件，未注册时返回 null */
  get(type: string): Component | null {
    return this.widgets.get(type) ?? null;
  }

  /** 列出所有已注册的 Widget 类型字符串 */
  listTypes(): string[] {
    return Array.from(this.widgets.keys());
  }
}

/** Task Workspace Widget 注册中心单例 */
export const taskWorkspaceWidgetRegistry = new TaskWorkspaceWidgetRegistryImpl();
