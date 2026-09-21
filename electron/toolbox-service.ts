import sqlite3 from 'sqlite3';
import { AgentTool } from './agent-tools';

class DynamicAgentToolRegistry {
  private coreTools: Map<string, AgentTool> = new Map();
  private extensionTools: Map<string, AgentTool> = new Map();
  /** 用户通过 ToolboxManager 启用的扩展工具名称 */
  private enabledFunctionNames: Set<string> = new Set();
  /** 系统动态添加的扩展工具名称（如 AAA 应用自动生成的 CRUD 工具） */
  private autoEnabledFunctionNames: Set<string> = new Set();

  registerCoreTool(tool: AgentTool) {
    const name = tool.definition.function.name;
    this.coreTools.set(name, tool);
  }

  registerExtensionTool(tool: AgentTool) {
    const name = tool.definition.function.name;
    this.extensionTools.set(name, tool);
  }

  /**
   * 同步用户启用的扩展工具名称列表
   *
   * 此方法仅替换用户启用的部分，不影响 autoEnabledFunctionNames。
   * 系统动态添加的工具（如 AAA 应用 CRUD 工具）始终保留启用状态。
   */
  syncEnabledFunctions(functionNames: string[]) {
    this.enabledFunctionNames = new Set(functionNames);
  }

  /**
   * 动态添加自动启用的扩展工具名称
   *
   * 供 AAA Runtime 等动态工具注册场景使用。
   * 添加后即使 syncEnabledFunctions 被调用，这些工具仍保持启用。
   */
  addAutoEnabledFunction(name: string): void {
    this.autoEnabledFunctionNames.add(name);
  }

  /** 批量添加自动启用的扩展工具名称 */
  addAutoEnabledFunctions(names: string[]): void {
    for (const name of names) {
      this.autoEnabledFunctionNames.add(name);
    }
  }

  /** 移除自动启用的扩展工具名称（应用注销时调用） */
  removeAutoEnabledFunction(name: string): void {
    this.autoEnabledFunctionNames.delete(name);
  }

  /**
   * 注销扩展工具定义（应用注销时调用）
   *
   * 同时移除 extensionTools 中的工具定义和 autoEnabledFunctionNames 中的启用标记，
   * 防止工具列表中残留死工具（表已 DROP 但 Agent 仍可看到工具定义）。
   */
  unregisterExtensionTool(name: string): void {
    this.extensionTools.delete(name);
    this.autoEnabledFunctionNames.delete(name);
  }

  /** 判断扩展工具是否启用（用户启用 或 自动启用） */
  private isExtensionEnabled(name: string): boolean {
    return this.enabledFunctionNames.has(name) || this.autoEnabledFunctionNames.has(name);
  }

  getAvailableTools(): AgentTool[] {
    const tools: AgentTool[] = [];
    for (const tool of this.coreTools.values()) {
      tools.push(tool);
    }
    for (const [name, tool] of this.extensionTools) {
      if (this.isExtensionEnabled(name)) {
        tools.push(tool);
      }
    }
    return tools;
  }

  getAvailableToolDefinitions() {
    return this.getAvailableTools().map(t => t.definition);
  }

  async executeTool(functionName: string, args: any, db: sqlite3.Database): Promise<string | null> {
    const coreTool = this.coreTools.get(functionName);
    if (coreTool) {
      return coreTool.execute(args, db);
    }

    if (this.isExtensionEnabled(functionName)) {
      const extTool = this.extensionTools.get(functionName);
      if (extTool) {
        return extTool.execute(args, db);
      }
    }

    return null;
  }

  /**
   * 获取指定工具的完整定义（含 x-hitl 等扩展字段）
   * 用于 Agent Loop 检测声明式 HITL
   */
  getToolDefinition(functionName: string): AgentTool['definition'] | null {
    const coreTool = this.coreTools.get(functionName);
    if (coreTool) {
      return coreTool.definition;
    }

    if (this.isExtensionEnabled(functionName)) {
      const extTool = this.extensionTools.get(functionName);
      if (extTool) {
        return extTool.definition;
      }
    }

    return null;
  }
}

export const dynamicToolRegistry = new DynamicAgentToolRegistry();
