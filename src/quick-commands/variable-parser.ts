/**
 * 变量解析器
 *
 * 从 Prompt 模板中提取变量、解析用户输入、自动填充系统变量。
 * 变量语法: {{variableName}}，系统变量以 __ 开头和结尾。
 */

import type { CommandVariable } from './types';
import { isSystemVariable } from './types';

/** 从模板中提取所有变量名（去重） */
export function extractVariables(template: string): string[] {
  const matches = template.match(/\{\{(\w+)\}\}/g);
  if (!matches) return [];
  // 去重
  return [...new Set(matches.map(m => m.replace(/^\{\{|\}\}$/g, '')))];
}

/** 从模板中提取用户变量（排除系统变量） */
export function extractUserVariables(template: string): string[] {
  return extractVariables(template).filter(name => !isSystemVariable(name));
}

/** 从模板中提取系统变量 */
export function extractSystemVariables(template: string): string[] {
  return extractVariables(template).filter(name => isSystemVariable(name));
}

/**
 * 从用户输入中解析变量值
 *
 * 单变量：整个剩余输入作为该变量值（在输入框中直接追加）
 * 多变量：由结构化表单收集，此处不再按空格分割
 * 调用方应直接传入 Record<string, string> 而非 rawArgs
 */
export function parseVariablesFromInput(
  rawArgs: string,
  variables: CommandVariable[]
): Record<string, string> {
  const result: Record<string, string> = {};

  if (variables.length === 0) return result;

  // 过滤出用户变量（排除系统变量）
  const userVars = variables.filter(v => !isSystemVariable(v.name));

  if (userVars.length === 0) return result;

  if (userVars.length === 1) {
    // 单变量：整个输入作为值
    result[userVars[0].name] = rawArgs.trim();
    return result;
  }

  // 多变量：由结构化表单收集，此处不做分割
  // 调用方应直接传入 Record<string, string>
  return result;
}

/**
 * 自动填充系统变量值
 *
 * 根据系统变量名从对应的数据源获取值，
 * 填入 variables Record 中。
 */
export async function fillSystemVariables(
  variables: Record<string, string>,
  definedVars: CommandVariable[]
): Promise<void> {
  const now = new Date();

  for (const varName of Object.keys(variables)) {
    // 跳过非系统变量和已有值的变量
    if (!isSystemVariable(varName)) continue;
  }

  // 填充日期时间类系统变量（不依赖外部数据源）
  if (variables.__currentDate__ === undefined || variables.__currentDate__ === '') {
    variables.__currentDate__ = now.toISOString().split('T')[0];
  }
  if (variables.__currentTime__ === undefined || variables.__currentTime__ === '') {
    variables.__currentTime__ = now.toTimeString().split(' ')[0];
  }

  // 填充笔记相关系统变量（需要从 vault 获取）
  const needsNoteContent = !variables.__activeNoteContent__ || !variables.__activeNoteTitle__ || !variables.__activeNotePath__;
  if (needsNoteContent) {
    try {
      // 通过 IPC 获取当前激活笔记
      const notePath = await getCurrentNotePath();
      if (notePath) {
        const res = await window.electron.vault.readNote(notePath);
        if (res.success && res.data) {
          if (!variables.__activeNoteContent__) {
            variables.__activeNoteContent__ = res.data.content || '';
          }
          if (!variables.__activeNoteTitle__) {
            variables.__activeNoteTitle__ = res.data.title || '';
          }
          if (!variables.__activeNotePath__) {
            variables.__activeNotePath__ = res.data.path || notePath;
          }
        }
      }
    } catch (e) {
      console.error('[variable-parser] Failed to fill note system variables:', e);
    }
  }
}

/**
 * 获取当前激活笔记路径
 *
 * 尝试从 ChatWindow 暴露的全局状态中获取，
 * 如果不可用则返回 null。
 */
async function getCurrentNotePath(): Promise<string | null> {
  // ChatWindow 会将当前选中笔记路径挂载到 window 上
  // 这是渲染进程内的通信，不需要 IPC
  const win = window as any;
  if (win.__kikoActiveNotePath) {
    return win.__kikoActiveNotePath;
  }
  return null;
}
