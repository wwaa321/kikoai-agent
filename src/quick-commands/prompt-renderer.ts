/**
 * Prompt 渲染器
 *
 * 将 QuickCommand 的 promptTemplate 和变量值渲染为最终 prompt 文本。
 * 变量占位符格式: {{variableName}}
 * 未提供值的变量保留原样（便于调试）。
 */

import type { QuickCommand, CommandVariable } from './types';

/**
 * 渲染 prompt 模板
 *
 * 将模板中的 {{variable}} 替换为变量值，
 * 未提供值的必填变量保留占位符并添加警告标记。
 *
 * @param command 快捷指令定义
 * @param variables 变量名 → 值的映射
 * @returns 渲染后的 prompt 文本
 */
export function renderPrompt(
  command: QuickCommand,
  variables: Record<string, string>
): string {
  let result = command.promptTemplate;

  // 替换所有变量占位符
  for (const [name, value] of Object.entries(variables)) {
    const placeholder = `{{${name}}}`;
    // 全局替换（同一变量可能出现多次）
    result = result.split(placeholder).join(value);
  }

  // 检查未替换的必填变量，添加提示
  for (const varDef of command.variables) {
    if (varDef.required && !variables[varDef.name]) {
      const placeholder = `{{${varDef.name}}}`;
      if (result.includes(placeholder)) {
        result = result.replace(
          placeholder,
          `[请提供${varDef.description || varDef.name}]`
        );
      }
    }
  }

  return result;
}

/**
 * 验证变量值是否满足必填要求
 *
 * @returns 未满足的变量名列表，空数组表示全部满足
 */
export function validateVariables(
  variables: CommandVariable[],
  values: Record<string, string>
): string[] {
  const missing: string[] = [];
  for (const v of variables) {
    if (v.required && !values[v.name] && !v.defaultValue) {
      missing.push(v.name);
    }
  }
  return missing;
}
