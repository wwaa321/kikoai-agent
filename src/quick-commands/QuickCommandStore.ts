/**
 * QuickCommandStore — 快捷指令状态管理
 *
 * 管理所有已注册快捷指令的元数据、启用状态、建议列表。
 * 数据持久化到 DB 的 quick_commands 表。
 */

import { defineStore } from 'pinia';
import { useUserStore } from '../store/user';
import type { QuickCommand, CommandId, CommandSuggestion } from './types';
import { renderPrompt } from './prompt-renderer';
import { fillSystemVariables, parseVariablesFromInput } from './variable-parser';

export const useQuickCommandStore = defineStore('quickCommands', {
  state: () => ({
    /** 所有已注册的指令（预置 + 自定义） */
    commands: new Map<CommandId, QuickCommand>(),
    /** 是否已完成初始化 */
    initialized: false,
  }),

  getters: {
    /** 获取所有指令列表 */
    allCommands(state): QuickCommand[] {
      return Array.from(state.commands.values()).sort((a, b) => a.order - b.order);
    },

    /** 获取已启用的指令列表（同时受许可证控制） */
    enabledCommands(): QuickCommand[] {
      const userStore = useUserStore();
      return this.allCommands.filter(cmd => {
        if (!cmd.enabled) return false;
        if (cmd.isPremium && !userStore.isPremium) return false;
        return true;
      });
    },

    /** 获取 / 唤起的建议列表 */
    suggestions(): CommandSuggestion[] {
      return this.enabledCommands.map(cmd => ({
        label: `${cmd.name} (${cmd.trigger})`,
        value: `/${cmd.trigger} `,
        description: cmd.description,
        command: cmd,
      }));
    },

    /** 根据 trigger 查找指令 */
    getCommandByTrigger(): (trigger: string) => QuickCommand | undefined {
      return (trigger: string) => {
        return this.allCommands.find(cmd => cmd.trigger.toLowerCase() === trigger.toLowerCase());
      };
    },
  },

  actions: {
    /** 注册一个指令 */
    registerCommand(command: QuickCommand) {
      this.commands.set(command.id, command);
    },

    /** 批量注册指令 */
    registerCommands(commands: QuickCommand[]) {
      commands.forEach(cmd => this.registerCommand(cmd));
    },

    /** 从 DB 加载指令列表 */
    async loadCommands() {
      try {
        const rows = await window.electron.db.query(
          'SELECT * FROM quick_commands ORDER BY "order" ASC'
        ) as any[];

        for (const row of rows) {
          const cmd: QuickCommand = {
            id: row.id,
            name: row.name,
            trigger: row.trigger,
            description: row.description,
            promptTemplate: row.prompt_template,
            variables: JSON.parse(row.variables || '[]'),
            isBuiltin: !!row.is_builtin,
            isPremium: !!row.is_premium,
            enabled: !!row.enabled,
            order: row.order || 0,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
          };
          this.commands.set(cmd.id, cmd);
        }
      } catch (e) {
        console.error('[QuickCommandStore] Failed to load commands:', e);
      }

      this.initialized = true;
    },

    /** 保存指令到 DB */
    async saveCommand(command: QuickCommand) {
      try {
        await window.electron.db.query(
          `INSERT INTO quick_commands (id, name, trigger, description, prompt_template, variables, is_builtin, is_premium, enabled, "order", created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             name = excluded.name,
             trigger = excluded.trigger,
             description = excluded.description,
             prompt_template = excluded.prompt_template,
             variables = excluded.variables,
             is_premium = excluded.is_premium,
             enabled = excluded.enabled,
             "order" = excluded."order",
             updated_at = excluded.updated_at`,
          [
            command.id,
            command.name,
            command.trigger,
            command.description,
            command.promptTemplate,
            JSON.stringify(command.variables),
            command.isBuiltin ? 1 : 0,
            command.isPremium ? 1 : 0,
            command.enabled ? 1 : 0,
            command.order,
            command.createdAt,
            command.updatedAt,
          ]
        );

        // 更新内存状态
        this.commands.set(command.id, command);
      } catch (e) {
        console.error('[QuickCommandStore] Failed to save command:', e);
        throw e;
      }
    },

    /** 删除指令（预置指令不可删除） */
    async deleteCommand(id: CommandId) {
      const cmd = this.commands.get(id);
      if (!cmd) return;
      if (cmd.isBuiltin) {
        throw new Error('预置指令不可删除');
      }

      try {
        await window.electron.db.query(
          'DELETE FROM quick_commands WHERE id = ?',
          [id]
        );
        this.commands.delete(id);
      } catch (e) {
        console.error('[QuickCommandStore] Failed to delete command:', e);
        throw e;
      }
    },

    /** 切换指令启用状态 */
    async toggleCommand(id: CommandId, enabled?: boolean) {
      const cmd = this.commands.get(id);
      if (!cmd) return;

      const newState = enabled ?? !cmd.enabled;

      // 许可证检查
      if (newState && cmd.isPremium) {
        const userStore = useUserStore();
        if (!userStore.isPremium) {
          return { success: false, reason: 'premium_required' };
        }
      }

      // 更新状态
      const updated: QuickCommand = {
        ...cmd,
        enabled: newState,
        updatedAt: new Date().toISOString(),
      };

      await this.saveCommand(updated);
      return { success: true };
    },

    /**
     * 执行快捷指令
     *
     * @param command 要执行的指令
     * @param rawArgs 用户在 /trigger 后输入的原始文本
     * @param formValues 多变量表单提交的值（可选，优先于 rawArgs）
     * @returns 渲染后的 prompt 文本
     */
    async executeCommand(
      command: QuickCommand,
      rawArgs: string,
      formValues?: Record<string, string>
    ): Promise<string> {
      let variables: Record<string, string>;

      if (formValues) {
        // 多变量表单提交
        variables = { ...formValues };
      } else {
        // 单变量或无变量
        variables = parseVariablesFromInput(rawArgs, command.variables);
      }

      // 自动填充系统变量
      await fillSystemVariables(variables, command.variables);

      // 填充默认值
      for (const varDef of command.variables) {
        if (!variables[varDef.name] && varDef.defaultValue) {
          variables[varDef.name] = varDef.defaultValue;
        }
      }

      // 渲染 prompt
      return renderPrompt(command, variables);
    },

    /** 根据用户输入匹配指令 */
    matchCommand(input: string): QuickCommand | null {
      if (!input.startsWith('/')) return null;

      const trigger = input.substring(1).split(/\s/)[0].toLowerCase();
      return this.getCommandByTrigger(trigger) || null;
    },
  },
});
