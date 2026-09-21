/**
 * 快捷指令类型定义
 *
 * 快捷指令允许用户通过 /trigger 快速提交一个预制 prompt，
 * 提高对重复性指令的快速提交效果。
 */

/** 指令唯一标识 */
export type CommandId = string;

/** 变量定义 */
export interface CommandVariable {
  /** 变量名（对应模板中 {{name}} 的 name） */
  name: string;
  /** 变量描述（用于表单标签和提示） */
  description: string;
  /** 是否必填 */
  required: boolean;
  /** 默认值（可选） */
  defaultValue?: string;
}

/** 系统变量（由运行时自动填充，不出现在用户输入表单中） */
export const SYSTEM_VARIABLES: Record<string, { description: string; resolver: string }> = {
  __activeNoteContent__: {
    description: '当前激活笔记的完整内容',
    resolver: 'vault:activeNoteContent',
  },
  __activeNoteTitle__: {
    description: '当前激活笔记的标题',
    resolver: 'vault:activeNoteTitle',
  },
  __activeNotePath__: {
    description: '当前激活笔记的路径',
    resolver: 'vault:activeNotePath',
  },
  __currentDate__: {
    description: '当前日期（YYYY-MM-DD）',
    resolver: 'system:currentDate',
  },
  __currentTime__: {
    description: '当前时间（HH:mm:ss）',
    resolver: 'system:currentTime',
  },
};

/** 判断变量名是否为系统变量 */
export function isSystemVariable(name: string): boolean {
  return name in SYSTEM_VARIABLES;
}

/** 快捷指令完整定义 */
export interface QuickCommand {
  /** 唯一标识 */
  id: CommandId;
  /** 指令名称 */
  name: string;
  /** 触发词（不含 / 前缀） */
  trigger: string;
  /** 描述 */
  description: string;
  /** Prompt 模板（使用 {{variable}} 占位符） */
  promptTemplate: string;
  /** 变量定义列表 */
  variables: CommandVariable[];
  /** 是否为预置指令（不可删除） */
  isBuiltin: boolean;
  /** 是否为高级功能 */
  isPremium: boolean;
  /** 是否启用 */
  enabled: boolean;
  /** 排序权重 */
  order: number;
  /** 创建时间 */
  createdAt: string;
  /** 更新时间 */
  updatedAt: string;
}

/** 指令建议列表项（用于 / 唤起） */
export interface CommandSuggestion {
  label: string;
  value: string;
  description: string;
  command: QuickCommand;
}

/** 多变量结构化表单状态 */
export interface CommandFormState {
  /** 当前激活的指令 */
  command: QuickCommand;
  /** 用户填写的变量值 */
  values: Record<string, string>;
}
