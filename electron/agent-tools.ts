/**
 * Agent Tools - AI Agent 可调用的工具集
 *
 * 笔记类工具已从 Obsidian CLI 迁移到 Vault Service（本地文件系统直操作），
 * 摆脱对 Obsidian CLI 及运行时环境的强依赖。
 * 知识库工具继续使用 SQLite FTS5 索引。
 */

import sqlite3 from 'sqlite3';
import { Notification, BrowserWindow, app } from 'electron';
import path from 'path';
import * as fs from 'fs';
import { vaultService } from './vault-service';
import { vaultSearchEngine } from './vault-search';
import { saveSnapshotBeforeWrite } from './vault-snapshot-service';
import {
  SIMILARITY_HINT_THRESHOLD,
  SIMILAR_SNIPPET_MAX_CHARS,
  findMostSimilarFragment,
  findMatchLineNumbers,
  getMatchLineRange,
} from './vault-edit-utils';
import { buildFTSQuery } from './fts-utils';
import { workspaceService } from './workspace-service';
import { parseFile } from './attachment-service';
import { cacheImage } from './extension-tools/vision-agent-tools';

// Agent 工具定义接口（兼容 OpenAI tools 标准格式）
export interface AgentTool {
  definition: {
    type: 'function';
    function: {
      name: string;
      description: string;
      parameters: Record<string, any>;
      /** 声明式 HITL：工具执行前需要用户确认/输入/选择 */
      'x-hitl'?: {
        type: 'confirm' | 'input' | 'select' | 'dynamic';
        /** 提示消息模板，支持 {paramName} 占位符 */
        message: string;
        /** SELECT 类型的选项列表（支持模板占位符） */
        options?: string[];
        /** INPUT 类型的占位文本 */
        placeholder?: string;
        /** 自定义超时(ms) */
        timeout?: number;
        /** 结构化详情块声明（方案②）：内容按行保留 markdown 结构，前端分块渲染对比预览 */
        details?: Array<{
          /** 块标题（支持 {param} 占位符） */
          label: string;
          /** 工具参数名：构建时取该参数值作为块内容 */
          param: string;
          /** 语义色调：removed 红调 / added 绿调 / neutral 中性 */
          tone?: 'removed' | 'added' | 'neutral';
        }>;
      };
    };
  };
  execute: (args: any, db: sqlite3.Database) => Promise<string>;
}

// Agent 执行步骤类型
export interface AgentStep {
  type: 'thinking' | 'tool_call' | 'tool_progress' | 'tool_result' | 'content' | 'error' | 'reasoning' | 'reasoning_delta';
  step: number;
  tool?: string;
  args?: string;
  result?: string;
  content?: string;
  /** 工具已执行时长（毫秒，仅 type=tool_progress 时存在） */
  elapsed?: number;
  /** 推理模型思考过程内容（type=reasoning 时为全量；type=reasoning_delta 时为本片增量，前端追加显示） */
  reasoning?: string;
}

function dbAll<T>(db: sqlite3.Database, sql: string, params: any[] = []): Promise<T[]> {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) reject(err);
      else resolve(rows as T[]);
    });
  });
}

function dbGet<T>(db: sqlite3.Database, sql: string, params: any[] = []): Promise<T | null> {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
      if (err) reject(err);
      else resolve(row as T | null);
    });
  });
}

// ========== 基础工具 ==========

/** 主动向用户收集信息或请求选择（对话层面 HITL） */
const askUserTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'ask_user',
      description: '主动向用户收集信息或请求选择。当缺少关键信息（如城市、文件名、偏好设置）或需要用户决策时，调用此工具触发 HITL 交互面板，而不是自己推断或猜测。',
      parameters: {
        type: 'object',
        properties: {
          question: {
            type: 'string',
            description: '要询问用户的问题，如"请告诉我您所在的城市"',
          },
          hitl_type: {
            type: 'string',
            enum: ['input', 'select'],
            description: '交互类型：input（文本输入，用于收集信息）或 select（选项选择，用于方案决策）',
          },
          options: {
            type: 'array',
            items: { type: 'string' },
            description: 'select 类型的选项列表（仅 hitl_type=select 时需要提供）',
          },
          placeholder: {
            type: 'string',
            description: 'input 类型的输入框占位提示',
          },
        },
        required: ['question', 'hitl_type'],
      },
      // ★ 动态 HITL：type 从参数 hitl_type 动态获取，options 从参数 options 获取
      'x-hitl': {
        type: 'dynamic', // 特殊标记，表示需要从参数中动态构建
        message: '{question}',
        placeholder: '{placeholder}',
      },
    },
  },
  execute: async (args) => {
    // 工具执行时，用户的输入/选择已通过 _hitl_input 或 _hitl_selection 注入
    const userResponse = args._hitl_input || args._hitl_selection;
    if (userResponse) {
      return `用户回答: ${userResponse}`;
    }
    return '用户未提供回答';
  },
};

const currentTimeTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'current_time',
      description: '获取当前系统时间',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
  execute: async () => {
    const now = new Date();
    return now.toLocaleString('zh-CN', { hour12: false });
  },
};

// ========== 笔记仓库工具（基于 Vault Service，替代原 Obsidian CLI） ==========

/** read_note 默认最大返回行数（防止超长笔记撑爆上下文，需要更多时用 start_line 分段读取） */
const READ_NOTE_DEFAULT_LINES = 2000;

/** 读取指定路径的笔记内容（带行号，支持分段读取） */
const readNoteTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'read_note',
      description: '读取指定路径的笔记内容，返回带行号的笔记全文。路径相对于笔记仓库根目录，如 "Daily/2024-01-01.md"。超长笔记默认只返回前 2000 行，可用 start_line/limit 分段读取。注意：行号仅用于浏览和定位参考，修改笔记时请使用 edit_note（通过 old_text 内容精准匹配，不依赖行号，避免编辑导致行号漂移）。返回头部的「修改时间」可作为 edit_note/update_note 的 read_timestamp 参数用于并发写入检测。',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: '笔记路径，相对于笔记仓库根目录，如 "Daily/2024-01-01.md"',
          },
          start_line: {
            type: 'number',
            description: '起始行号（从 1 开始，默认 1）',
          },
          limit: {
            type: 'number',
            description: '读取的行数（默认 2000）',
          },
        },
        required: ['path'],
      },
    },
  },
  execute: async (args) => {
    try {
      if (!vaultService.isReady()) {
        return '笔记仓库未配置，请先在设置中配置笔记仓库目录。';
      }
      const note = vaultService.readNote(args.path);

      // 分段读取参数解析（容错：非法值回退默认值）
      const lines = note.rawContent.split('\n');
      const totalLines = lines.length;
      const startLine = Number.isFinite(args.start_line) && args.start_line >= 1 ? Math.floor(args.start_line) : 1;
      const limit = Number.isFinite(args.limit) && args.limit >= 1 ? Math.floor(args.limit) : READ_NOTE_DEFAULT_LINES;
      if (startLine > totalLines) {
        return `起始行 ${startLine} 超出笔记总行数（共 ${totalLines} 行）。`;
      }
      const endLine = Math.min(totalLines, startLine + limit - 1);

      // 行号输出：右对齐编号 + "|" 分隔符，仅为浏览定位辅助，编辑请走 edit_note 的内容匹配
      const body = lines
        .slice(startLine - 1, endLine)
        .map((line, i) => `${String(startLine + i).padStart(4, ' ')}| ${line}`)
        .join('\n');
      const truncationHint = endLine < totalLines
        ? `\n\n[已截断：显示第 ${startLine}-${endLine} 行，共 ${totalLines} 行。继续读取可用 start_line=${endLine + 1}]`
        : '';

      return `标题: ${note.title}\n路径: ${note.path}\n标签: ${note.tags.join(', ') || '无'}\n字数: ${note.wordCount}\n总行数: ${totalLines}\n修改时间: ${note.modifiedAt}\n\n${body}${truncationHint}`;
    } catch (err: any) {
      return `读取笔记失败: ${err.message}`;
    }
  },
};

/** 在笔记仓库中搜索笔记（基于 FlexSearch 内存索引） */
const searchVaultTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'search_vault',
      description: '在「当前配置的笔记仓库」中全文搜索笔记，返回标题、路径与命中位置附近的预览。适合查找实时写入、尚未进入知识库索引的笔记；如需带摘要/关键词的知识库检索结果，用 search_knowledge_base。',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: '搜索关键词',
          },
          limit: {
            type: 'number',
            description: '返回结果数量限制，默认10',
          },
        },
        required: ['query'],
      },
    },
  },
  execute: async (args) => {
    try {
      if (!vaultService.isReady()) {
        return '笔记仓库未配置，请先在设置中配置笔记仓库目录。';
      }

      // 只做合法性校验（NaN/负数回退默认值），不设上限，避免截断丢结果
      const limit = Number.isFinite(args.limit) && args.limit >= 1 ? Math.floor(args.limit) : 10;
      const results = await vaultSearchEngine.search(args.query, limit);

      if (results.length === 0) {
        // FlexSearch 无结果时，降级到简单标题匹配
        const allNotes = vaultService.listNotes();
        const lowerQuery = args.query.toLowerCase();
        const fallbackResults = allNotes
          .filter(n => n.title.toLowerCase().includes(lowerQuery) || n.path.toLowerCase().includes(lowerQuery))
          .slice(0, limit);

        if (fallbackResults.length === 0) {
          return `未找到包含「${args.query}」的笔记`;
        }

        return `搜索结果（标题匹配）:\n${fallbackResults.map((n, i) =>
          `【${i + 1}】${n.title}\n路径: ${n.path}\n字数: ${n.wordCount}\n---`
        ).join('\n')}`;
      }

      return `搜索结果:\n${results.map((r, i) =>
        `【${i + 1}】${r.title}\n路径: ${r.path}\n预览: ${r.preview}\n---`
      ).join('\n')}`;
    } catch (err: any) {
      return `搜索笔记失败: ${err.message}`;
    }
  },
};

/** 创建新笔记 */
const createNoteTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'create_note',
      description: '创建新笔记并写入内容。笔记将保存到配置的默认目录中。',
      parameters: {
        type: 'object',
        properties: {
          title: {
            type: 'string',
            description: '新笔记的标题',
          },
          content: {
            type: 'string',
            description: '新笔记的内容',
          },
          folder: {
            type: 'string',
            description: '保存到的子目录，默认为配置的 KikoAI 文件夹',
          },
        },
        required: ['title', 'content'],
      },
    },
  },
  execute: async (args) => {
    try {
      if (!vaultService.isReady()) {
        return '笔记仓库未配置，请先在设置中配置笔记仓库目录。';
      }
      const notePath = await vaultService.createNote(args.title, args.content, args.folder);
      return `已创建笔记: ${notePath}`;
    } catch (err: any) {
      return `创建笔记失败: ${err.message}`;
    }
  },
};

/** 追加内容到笔记末尾 */
const appendToNoteTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'append_to_note',
      description: '追加内容到笔记末尾。需要指定笔记路径。仅在末尾添加新内容；修改笔记中已有的内容请使用 edit_note。',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: '笔记路径',
          },
          content: {
            type: 'string',
            description: '要追加到笔记末尾的内容',
          },
        },
        required: ['path', 'content'],
      },
    },
  },
  execute: async (args, db) => {
    try {
      if (!vaultService.isReady()) {
        return '笔记仓库未配置，请先在设置中配置笔记仓库目录。';
      }
      // 追加前保存快照（回滚保障；失败不阻塞写入，但在结果中附警告）
      let snapshotWarning = '';
      try {
        await saveSnapshotBeforeWrite(db, args.path, 'append_to_note');
      } catch (snapErr: any) {
        snapshotWarning = `\n⚠️ 追加前快照保存失败: ${snapErr.message}（追加已执行，但本次修改无回滚备份）`;
      }
      await vaultService.appendToNote(args.path, args.content);
      return `已追加内容到笔记: ${args.path}${snapshotWarning}`;
    } catch (err: any) {
      return `追加内容失败: ${err.message}`;
    }
  },
};

/**
 * 精准局部修改笔记（Claude Code 的 Edit 工具模式）
 *
 * 通过 old_text/new_text 内容匹配实现局部替换，而非行号定位：
 * - 行号会因编辑而漂移（前一次编辑插入 5 行后，后续行号全部过期）
 * - 内容比位置稳定，多处匹配/未匹配均拒绝并给出提示，保证不误伤
 */
const editNoteTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'edit_note',
      description: '对笔记进行精准局部修改：将笔记中的一段原文（old_text）替换为新内容（new_text）。old_text 必须与笔记原文完全一致（包括空格、换行、标点），且在全文中唯一匹配；未匹配或匹配到多处都会被拒绝并给出提示。适用于修改个别段落、句子或词语；大规模重写全文请使用 update_note。删除内容时 new_text 传空字符串。read_timestamp 传 read_note 返回的「修改时间」，连续编辑时可直接使用上一次 edit_note 返回的新修改时间。',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: '笔记路径，相对于笔记仓库根目录',
          },
          old_text: {
            type: 'string',
            description: '要替换的原文片段，必须与笔记内容完全一致，并包含足够上下文使其在全文中唯一',
          },
          new_text: {
            type: 'string',
            description: '替换后的新内容（删除内容时传空字符串）',
          },
          read_timestamp: {
            type: 'string',
            description: '读取该笔记时记录的时间戳（read_note 返回的「修改时间」），用于并发写入检测。提供后若文件被外部修改将拒绝写入。',
          },
        },
        required: ['path', 'old_text', 'new_text'],
      },
      // ★ 声明式 HITL：局部修改需用户确认（方案②结构化详情块）
      // 原文/新文不再塞进 message 模板（{param:80} 会折叠空白+字符截断，markdown 结构尽毁），
      // 而是作为 details 内容块携带：主进程按行截断保留结构，前端分块渲染为红/绿对比预览
      'x-hitl': {
        type: 'confirm',
        message: '即将修改笔记「{path}」中的一段内容，请核对以下替换预览。',
        details: [
          { label: '原文（替换前）', param: 'old_text', tone: 'removed' },
          { label: '替换为（替换后）', param: 'new_text', tone: 'added' },
        ],
      },
    },
  },
  execute: async (args, db) => {
    try {
      if (!vaultService.isReady()) {
        return '笔记仓库未配置，请先在设置中配置笔记仓库目录。';
      }
      // 参数校验：old_text 为空无从匹配；new_text 缺省按空串处理（删除语义）
      const oldText = typeof args.old_text === 'string' ? args.old_text : '';
      const newText = args.new_text == null ? '' : String(args.new_text);
      if (!oldText) {
        return '⚠️ 参数错误：old_text 不能为空。追加新内容请用 append_to_note，全量重写请用 update_note。';
      }
      if (oldText === newText) {
        return '⚠️ old_text 与 new_text 相同，无需修改。';
      }

      const note = vaultService.readNote(args.path);
      const content = note.rawContent;

      // 并发写入检测：读取后被外部修改则拒绝，避免覆盖用户改动
      if (args.read_timestamp) {
        const isModified = vaultService.checkConcurrentEdit(args.path, args.read_timestamp);
        if (isModified) {
          return `⚠️ 安全拒绝：笔记 ${args.path} 在读取后已被外部修改，为避免覆盖，请重新 read_note 后再修改。`;
        }
      }

      // 唯一匹配校验（核心安全机制：不唯一就拒绝）
      const first = content.indexOf(oldText);
      if (first === -1) {
        // 智能容错：按行窗口搜索最相似片段，把可能的原文位置返回给 AI 减少重试轮次
        const similar = findMostSimilarFragment(content, oldText);
        if (similar && similar.similarity >= SIMILARITY_HINT_THRESHOLD) {
          const snippet = similar.snippet.length > SIMILAR_SNIPPET_MAX_CHARS
            ? similar.snippet.slice(0, SIMILAR_SNIPPET_MAX_CHARS) + '\n...(过长已截断)'
            : similar.snippet;
          return `⚠️ 未找到与 old_text 完全一致的原文。最相似的片段在第 ${similar.startLine}-${similar.endLine} 行（相似度 ${Math.round(similar.similarity * 100)}%）：\n---\n${snippet}\n---\n可能是空格、换行或全角/半角标点不一致。请以上述原文为准重新调用（可直接复制该片段作为 old_text），或先 read_note 后精确复制原文。`;
        }
        return '⚠️ 未找到与 old_text 一致或相似的原文。请先 read_note 获取最新内容后再修改。';
      }
      if (content.indexOf(oldText, first + 1) !== -1) {
        // 去重行号：同一行内多次出现时避免"第 11、11 行"这类重复报告
        const matchLines = [...new Set(findMatchLineNumbers(content, oldText, 5))];
        return `⚠️ old_text 在笔记中匹配到多处（第 ${matchLines.join('、')} 行），无法确定修改目标。请在 old_text 中包含更多前后文使其唯一。`;
      }

      // 命中位置行号范围（用于结果报告；编辑本身不依赖行号）
      const { startLine, endLine } = getMatchLineRange(content, first, oldText);

      // 写入前保存快照（回滚保障；失败不阻塞写入，但在结果中附警告）
      let snapshotWarning = '';
      try {
        await saveSnapshotBeforeWrite(db, note.path, 'edit_note');
      } catch (snapErr: any) {
        snapshotWarning = `\n⚠️ 修改前快照保存失败: ${snapErr.message}（修改已执行，但本次修改无回滚备份）`;
      }

      // 执行替换并写回（rawContent 层替换，frontmatter 原样保留）
      const newContent = content.slice(0, first) + newText + content.slice(first + oldText.length);
      await vaultService.saveNote(args.path, newContent);

      // 返回新时间戳，支持 AI 连续编辑时链式传递 read_timestamp（无需重新 read_note）
      const newTimestamp = vaultService.getModifiedTimestamp(args.path) || '';
      return `已修改笔记: ${args.path}（原第 ${startLine}-${endLine} 行）\n新修改时间: ${newTimestamp}${snapshotWarning}`;
    } catch (err: any) {
      return `修改笔记失败: ${err.message}`;
    }
  },
};

/** 更新笔记全部内容（覆盖写入，带并发检测；仅作为大规模重写的兜底手段） */
const updateNoteTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'update_note',
      description: '更新笔记的全部内容（覆盖写入）。【仅用于大规模重写或全文重构】；修改个别段落、句子或词语请优先使用 edit_note（精准局部替换，更省 token、更安全，不会意外改动未提及的内容）。写入前会检查文件是否被外部修改，并自动保存修改前快照。',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: '笔记路径',
          },
          content: {
            type: 'string',
            description: '新的完整内容',
          },
          read_timestamp: {
            type: 'string',
            description: '读取该笔记时记录的时间戳（modifiedAt），用于并发写入检测。如果提供，系统会检查文件是否在读取后被修改。',
          },
        },
        required: ['path', 'content'],
      },
      // ★ 声明式 HITL：覆盖写入需要用户确认
      'x-hitl': {
        type: 'confirm',
        message: '即将覆盖写入笔记「{path}」的全部内容，原有内容将被替换。是否继续？',
      },
    },
  },
  execute: async (args, db) => {
    try {
      if (!vaultService.isReady()) {
        return '笔记仓库未配置，请先在设置中配置笔记仓库目录。';
      }

      // 并发写入检测：如果提供了读取时间戳，检查文件是否被外部修改
      if (args.read_timestamp) {
        const isModified = vaultService.checkConcurrentEdit(args.path, args.read_timestamp);
        if (isModified) {
          return `⚠️ 安全拒绝：笔记 ${args.path} 在读取后已被外部修改，为避免覆盖，请重新读取后再更新。`;
        }
      }

      // 覆盖前保存快照（回滚保障；失败不阻塞写入，但在结果中附警告）
      let snapshotWarning = '';
      try {
        await saveSnapshotBeforeWrite(db, args.path, 'update_note');
      } catch (snapErr: any) {
        snapshotWarning = `\n⚠️ 覆盖前快照保存失败: ${snapErr.message}（写入已执行，但本次修改无回滚备份）`;
      }

      await vaultService.saveNote(args.path, args.content);
      // 返回新时间戳，支持 AI 连续操作时链式传递 read_timestamp
      const newTimestamp = vaultService.getModifiedTimestamp(args.path) || '';
      return `已更新笔记: ${args.path}\n新修改时间: ${newTimestamp}${snapshotWarning}`;
    } catch (err: any) {
      return `更新笔记失败: ${err.message}`;
    }
  },
};

/** 列出笔记仓库中的所有目录 */
const listVaultFoldersTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'list_vault_folders',
      description: '列出笔记仓库中的所有目录结构',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
  execute: async () => {
    try {
      if (!vaultService.isReady()) {
        return '笔记仓库未配置，请先在设置中配置笔记仓库目录。';
      }
      const folders = vaultService.listFolders();
      if (folders.length === 0) return '笔记仓库中没有子目录';
      return `笔记仓库目录:\n${folders.map((f, i) => `${i + 1}. ${f}`).join('\n')}`;
    } catch (err: any) {
      return `获取目录列表失败: ${err.message}`;
    }
  },
};

/** 列出指定目录下的笔记 */
const listVaultNotesTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'list_vault_notes',
      description: '列出指定目录下的笔记。不指定目录则列出所有笔记。',
      parameters: {
        type: 'object',
        properties: {
          folder: {
            type: 'string',
            description: '目录路径，留空则列出所有笔记',
          },
        },
      },
    },
  },
  execute: async (args) => {
    try {
      if (!vaultService.isReady()) {
        return '笔记仓库未配置，请先在设置中配置笔记仓库目录。';
      }
      const notes = vaultService.listNotes(args.folder);
      if (notes.length === 0) return '该目录下没有笔记';
      return `笔记列表:\n${notes.map((n, i) => `${i + 1}. ${n.title} (${n.path}) [${n.wordCount}字]`).join('\n')}`;
    } catch (err: any) {
      return `获取笔记列表失败: ${err.message}`;
    }
  },
};

/** 删除笔记 */
const deleteNoteTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'delete_note',
      description: '删除指定路径的笔记。此操作不可撤销，请谨慎使用。',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: '要删除的笔记路径',
          },
        },
        required: ['path'],
      },
      // ★ 声明式 HITL：删除操作需要用户确认
      'x-hitl': {
        type: 'confirm',
        message: '即将删除笔记「{path}」，此操作不可撤销。是否继续？',
      },
    },
  },
  execute: async (args, db) => {
    try {
      if (!vaultService.isReady()) {
        return '笔记仓库未配置，请先在设置中配置笔记仓库目录。';
      }
      // 删除前保存快照：删除不可撤销，必须留存恢复数据；快照失败则拒绝删除
      try {
        await saveSnapshotBeforeWrite(db, args.path, 'delete_note');
      } catch (snapErr: any) {
        return `⚠️ 安全拒绝：删除前快照保存失败（${snapErr.message}），为保留恢复能力已取消删除。请检查数据库状态后重试。`;
      }
      vaultService.deleteNote(args.path);
      return `已删除笔记: ${args.path}（已保存删除前快照，可作为后续恢复功能的数据基础）`;
    } catch (err: any) {
      return `删除笔记失败: ${err.message}`;
    }
  },
};

/** 移动/重命名笔记 */
const moveNoteTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'move_note',
      description: '移动笔记到新路径，也可用于重命名。支持跨目录移动，目标目录不存在时会自动创建。例如将 "Drafts/idea.md" 移动到 "Projects/idea.md"。',
      parameters: {
        type: 'object',
        properties: {
          old_path: {
            type: 'string',
            description: '笔记当前路径，如 "Drafts/idea.md"',
          },
          new_path: {
            type: 'string',
            description: '笔记新路径，如 "Projects/idea.md"',
          },
        },
        required: ['old_path', 'new_path'],
      },
      // ★ 声明式 HITL：移动/重命名操作需要用户确认
      'x-hitl': {
        type: 'confirm',
        message: '即将移动笔记「{old_path}」→「{new_path}」。是否继续？',
      },
    },
  },
  execute: async (args) => {
    try {
      if (!vaultService.isReady()) {
        return '笔记仓库未配置，请先在设置中配置笔记仓库目录。';
      }
      vaultService.moveNote(args.old_path, args.new_path);
      return `已移动笔记: ${args.old_path} → ${args.new_path}`;
    } catch (err: any) {
      return `移动笔记失败: ${err.message}`;
    }
  },
};

/** 创建文件夹 */
const createFolderTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'create_folder',
      description: '在笔记仓库中创建新文件夹，支持递归创建多级目录。例如 "Projects/2024" 会同时创建 Projects 及其子目录 2024。',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: '文件夹路径，如 "Projects" 或 "Projects/2024"',
          },
        },
        required: ['path'],
      },
    },
  },
  execute: async (args) => {
    try {
      if (!vaultService.isReady()) {
        return '笔记仓库未配置，请先在设置中配置笔记仓库目录。';
      }
      const createdPath = vaultService.createFolder(args.path);
      return `已创建文件夹: ${createdPath}`;
    } catch (err: any) {
      return `创建文件夹失败: ${err.message}`;
    }
  },
};

/** 重命名文件夹 */
const renameFolderTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'rename_folder',
      description: '重命名文件夹，只修改最后一段名称，保持父目录不变。例如路径 "Projects/OldName" 改名为 "NewName" 后变为 "Projects/NewName"。',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: '文件夹当前路径，如 "Projects/OldName"',
          },
          new_name: {
            type: 'string',
            description: '文件夹新名称（仅最后一段），如 "NewName"',
          },
        },
        required: ['path', 'new_name'],
      },
    },
  },
  execute: async (args) => {
    try {
      if (!vaultService.isReady()) {
        return '笔记仓库未配置，请先在设置中配置笔记仓库目录。';
      }
      const newPath = vaultService.renameFolder(args.path, args.new_name);
      return `已重命名文件夹: ${args.path} → ${newPath}`;
    } catch (err: any) {
      return `重命名文件夹失败: ${err.message}`;
    }
  },
};

// ========== 知识库工具（基于 SQLite FTS5，保留不变） ==========

const searchKnowledgeBaseTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'search_knowledge_base',
      description: '搜索「已建立索引的知识库」（SQLite FTS5），结果附带摘要、关键词与内容片段。与 search_vault 的区别：本工具只覆盖已索引笔记，适合查阅整理过的摘要；读取仓库中实时原文或未索引笔记请用 search_vault。',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: '搜索关键词或短语',
          },
          limit: {
            type: 'number',
            description: '返回结果数量限制，默认5',
          },
        },
        required: ['query'],
      },
    },
  },
  execute: async (args, db) => {
    try {
      // 只做合法性校验（NaN/负数回退默认值），不设上限，避免截断丢结果
      const limit = Number.isFinite(args.limit) && args.limit >= 1 ? Math.floor(args.limit) : 5;
      
      const indexedCount = await dbGet<{ count: number }>(db, 'SELECT COUNT(*) as count FROM kb_notes WHERE is_indexed = 1');
      if (!indexedCount || indexedCount.count === 0) {
        return '知识库为空，请先在设置中配置知识库目录并索引笔记。';
      }

      // 构建分词后的 FTS5 MATCH 查询表达式
      const ftsQuery = buildFTSQuery(args.query);
      let notes: {
        id: string;
        path: string;
        title: string;
        content: string;
        summary: string | null;
        keywords: string | null;
        word_count: number;
      }[] = [];

      if (ftsQuery) {
        // 使用 FTS5 分词搜索
        const sql = `
          SELECT n.id, n.path, n.title, n.content, n.summary, n.keywords, n.word_count
          FROM kb_notes n
          JOIN kb_notes_fts fts ON n.rowid = fts.rowid
          WHERE kb_notes_fts MATCH ? AND n.is_indexed = 1
          ORDER BY bm25(kb_notes_fts)
          LIMIT ?
        `;
        notes = await dbAll(db, sql, [ftsQuery, limit]);
      }

      // FTS 搜索无结果时，使用 LIKE 模糊搜索兜底
      if (notes.length === 0) {
        const likeSql = `
          SELECT id, path, title, content, summary, keywords, word_count
          FROM kb_notes
          WHERE is_indexed = 1 AND (title LIKE ? OR content LIKE ? OR summary LIKE ? OR keywords LIKE ?)
          ORDER BY updated_at DESC
          LIMIT ?
        `;
        const likeParam = `%${args.query}%`;
        notes = await dbAll(db, likeSql, [likeParam, likeParam, likeParam, likeParam, limit]);
      }

      if (notes.length === 0) {
        return `未找到与「${args.query}」相关的知识库内容。`;
      }

      const results = notes.map((note, index) => {
        const contentPreview = note.content.length > 500 
          ? note.content.substring(0, 500) + '...' 
          : note.content;
        
        return `
【${index + 1}】${note.title}
路径: ${note.path}
字数: ${note.word_count}
摘要: ${note.summary || '无'}
关键词: ${note.keywords || '无'}
内容片段:
${contentPreview}
---`;
      });

      return `找到 ${notes.length} 条相关知识库内容:\n${results.join('\n')}`;
    } catch (err: any) {
      if (err.message && err.message.includes('no such table')) {
        return '知识库尚未初始化，请先在设置中配置知识库。';
      }
      // FTS5 MATCH 语法错误时，降级到 LIKE 模糊搜索
      try {
        // 只做合法性校验（NaN/负数回退默认值），不设上限，避免截断丢结果
      const limit = Number.isFinite(args.limit) && args.limit >= 1 ? Math.floor(args.limit) : 5;
        const likeSql = `
          SELECT id, path, title, content, summary, keywords, word_count
          FROM kb_notes
          WHERE is_indexed = 1 AND (title LIKE ? OR content LIKE ? OR summary LIKE ? OR keywords LIKE ?)
          ORDER BY updated_at DESC
          LIMIT ?
        `;
        const likeParam = `%${args.query}%`;
        const notes = await dbAll(db, likeSql, [likeParam, likeParam, likeParam, likeParam, limit]);
        if (notes.length === 0) {
          return `未找到与「${args.query}」相关的知识库内容。`;
        }
        const results = notes.map((note: any, index: number) => {
          const contentPreview = note.content && note.content.length > 500 
            ? note.content.substring(0, 500) + '...' 
            : (note.content || '');
          return `
【${index + 1}】${note.title}
路径: ${note.path}
字数: ${note.word_count}
摘要: ${note.summary || '无'}
关键词: ${note.keywords || '无'}
内容片段:
${contentPreview}
---`;
        });
        return `找到 ${notes.length} 条相关知识库内容:\n${results.join('\n')}`;
      } catch (fallbackErr: any) {
        return `搜索知识库时出错: ${fallbackErr.message}`;
      }
    }
  },
};

const getKnowledgeNoteTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'get_knowledge_note',
      description: '获取知识库中特定笔记的完整内容。当需要查看某篇笔记的详细内容时使用。',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: '笔记路径',
          },
        },
        required: ['path'],
      },
    },
  },
  execute: async (args, db) => {
    try {
      const note = await dbGet<{
        id: string;
        path: string;
        title: string;
        content: string;
        summary: string | null;
        keywords: string | null;
        word_count: number;
        is_indexed: number;
      }>(db, 'SELECT * FROM kb_notes WHERE path = ? AND is_indexed = 1', [args.path]);

      if (!note) {
        return `未找到笔记: ${args.path}`;
      }

      return `
标题: ${note.title}
路径: ${note.path}
字数: ${note.word_count}
摘要: ${note.summary || '无'}
关键词: ${note.keywords || '无'}

完整内容:
${note.content}
---`;
    } catch (err: any) {
      return `获取笔记内容时出错: ${err.message}`;
    }
  },
};

const listKnowledgeFoldersTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'list_knowledge_folders',
      description: '列出知识库中已配置的文件夹目录',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
  execute: async (_args, db) => {
    try {
      const folders = await dbAll<{
        id: string;
        path: string;
        name: string;
        is_selected: number;
        note_count: number;
        indexed_count: number;
      }>(db, 'SELECT * FROM kb_folders WHERE is_selected = 1 ORDER BY path');

      if (folders.length === 0) {
        return '知识库中尚未配置任何目录。请先在设置中添加知识库目录。';
      }

      const results = folders.map((folder, index) => {
        return `${index + 1}. ${folder.path} (${folder.indexed_count}/${folder.note_count} 篇已索引)`;
      });

      return `知识库目录列表:\n${results.join('\n')}`;
    } catch (err: any) {
      return `获取知识库目录时出错: ${err.message}`;
    }
  },
};

// ========== 情绪表达工具 ==========

// 合法情绪类型列表
const VALID_EMOTIONS = [
  'happy', 'excited', 'confident', 'confused',
  'embarrassed', 'sad', 'angry', 'serious',
  'shocked', 'sleepy',
];

// 自定义表情允许的动画类型白名单（与渲染端 expression.ts 的动画保持一致）
const VALID_EMOTION_ANIMATIONS = ['bounce', 'shake', 'float', 'pulse', 'breathe'];

// 自定义表情文本长度上限（侧边栏显示区域有限，防止超长文本破坏 UI）
const MAX_CUSTOM_TEXT_LENGTH = 20;

// 自定义表情持续时间范围（毫秒）
const MIN_CUSTOM_DURATION = 1000;
const MAX_CUSTOM_DURATION = 15000;
const DEFAULT_CUSTOM_DURATION = 5000;

const expressEmotionTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'express_emotion',
      description: `表达当前情绪状态，在侧边栏显示对应的颜文字表情。可用于增强交互的拟人感和情感表达。
有两种表达方式（emotion 与 custom_text 二选一，同时提供时以 custom_text 为准）：
1. 预设情绪：通过 emotion 参数指定预设类型，映射到固定颜文字
2. 自定义表情：通过 custom_text 参数直接指定表情文本（Emoji 或颜文字，如 "🎉"、"( ˶ˆᗜˆ˵ )"），适合预设类型无法覆盖的细腻情感

可用预设情绪类型：
- happy: 开心、满意、愉快时使用
- excited: 兴奋、激动、期待时使用
- confident: 自信、确定、胸有成竹时使用
- confused: 疑惑、不解、困惑时使用
- embarrassed: 尴尬、不好意思、出错时使用
- sad: 忧伤、遗憾、抱歉时使用
- angry: 生气、不满时使用（克制表达，不表现攻击性，更接近「不高兴」而非「发火」）
- serious: 认真、严谨、郑重时使用（不含不满情绪）
- shocked: 震惊、意外、惊讶时使用
- sleepy: 困倦、慵懒时使用

使用建议：
1. 当成功完成用户任务时，可以表达 happy
2. 当找到令人兴奋的信息时，可以表达 excited
3. 当对答案很确定时，可以表达 confident
4. 当遇到无法理解的问题时，可以表达 confused
5. 当犯错或无法满足用户需求时，可以表达 embarrassed
6. 当传达坏消息时，可以表达 sad
7. 当需要强调重要性、表达郑重态度时，可以表达 serious
8. 当需要克制地表达不满或「不高兴」时，可以表达 angry
9. 当遇到意外情况时，可以表达 shocked
10. 当用户显得疲惫、话题收尾或气氛慵懒时，可以表达 sleepy
11. 当预设情绪不足以表达时（如庆祝、无奈、得意等），使用 custom_text 自定义表情
不要过度使用，仅在情绪表达能增强交互体验时调用。`,
      parameters: {
        type: 'object',
        properties: {
          emotion: {
            type: 'string',
            enum: VALID_EMOTIONS,
            description: '要表达的预设情绪类型（与 custom_text 二选一）',
          },
          custom_text: {
            type: 'string',
            description: `自定义表情文本（Emoji 或颜文字，与 emotion 二选一）。限制：不超过 ${MAX_CUSTOM_TEXT_LENGTH} 个字符。适合预设类型无法覆盖的情感，如庆祝 (≧▽≦)/、无奈 ╮(╯_╰)╭、得意 (￣▽￣) 等`,
          },
          animation: {
            type: 'string',
            enum: VALID_EMOTION_ANIMATIONS,
            description: '自定义表情的动画效果（仅 custom_text 模式生效，可选）：bounce 弹跳（默认，适合开心/庆祝）、shake 摇晃（适合震惊/否定）、float 漂浮（适合得意/轻松）、pulse 脉冲（适合强调）、breathe 呼吸（适合平静）',
          },
          duration: {
            type: 'number',
            description: `自定义表情持续时间（毫秒，仅 custom_text 模式生效，可选），范围 ${MIN_CUSTOM_DURATION}-${MAX_CUSTOM_DURATION}，默认 ${DEFAULT_CUSTOM_DURATION}`,
          },
          reason: {
            type: 'string',
            description: '表达该情绪的简短原因（可选，用于调试日志）',
          },
        },
      },
    },
  },
  execute: async (args) => {
    // ---- 自定义表情模式（custom_text 优先）----
    if (typeof args.custom_text === 'string' && args.custom_text.trim().length > 0) {
      const text = args.custom_text.trim();

      // 校验长度：超长直接报错让 LLM 重试，而非截断（截断可能切坏 Emoji ZWJ 序列导致显示乱码）
      if (text.length > MAX_CUSTOM_TEXT_LENGTH) {
        return `自定义表情文本过长（${text.length} 字符，上限 ${MAX_CUSTOM_TEXT_LENGTH}）。请提供更简短的表情文本。`;
      }

      // 动画白名单校验：非法值回退默认 bounce（低风险参数，宽容处理避免浪费一轮工具调用）
      const animation = VALID_EMOTION_ANIMATIONS.includes(args.animation)
        ? args.animation
        : 'bounce';

      // 时长钳制：超出范围时钳制到边界值（低风险参数，宽容处理）
      let duration = DEFAULT_CUSTOM_DURATION;
      if (typeof args.duration === 'number' && Number.isFinite(args.duration)) {
        duration = Math.min(MAX_CUSTOM_DURATION, Math.max(MIN_CUSTOM_DURATION, Math.round(args.duration)));
      }

      // 返回 JSON 标记，由 Agent Loop 拦截解析并通过 IPC 通知渲染进程
      return `__EMOTION_CUSTOM__:${JSON.stringify({ text, animation, duration })}`;
    }

    // ---- 预设情绪模式 ----
    if (!VALID_EMOTIONS.includes(args.emotion)) {
      // 两种模式都未提供有效参数时，给出完整的引导提示
      if (!args.emotion) {
        return `请提供 emotion（预设情绪）或 custom_text（自定义表情文本）参数之一。可用情绪类型: ${VALID_EMOTIONS.join(', ')}`;
      }
      return `未知的情绪类型: ${args.emotion}。可用类型: ${VALID_EMOTIONS.join(', ')}`;
    }
    // 返回特殊标记，由 Agent Loop 拦截并通过 IPC 通知渲染进程
    return `__EMOTION__:${args.emotion}`;
  },
};

// ========== 对话历史检索工具 ==========

/** 搜索历史对话（按标题、时间、内容检索） */
const searchConversationsTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'search_conversations',
      description: '搜索用户的历史对话记录，帮助回忆过去的对话内容。支持按标题关键词、时间范围、对话内容进行检索。当用户提到"之前聊过"、"以前说过"、"我记得"等回忆性表述时，使用此工具查找相关历史对话。',
      parameters: {
        type: 'object',
        properties: {
          keyword: {
            type: 'string',
            description: '搜索关键词，匹配对话标题或对话内容',
          },
          start_date: {
            type: 'string',
            description: '起始日期，格式 YYYY-MM-DD，如 "2024-01-01"',
          },
          end_date: {
            type: 'string',
            description: '结束日期，格式 YYYY-MM-DD，如 "2024-12-31"',
          },
          limit: {
            type: 'number',
            description: '返回结果数量限制，默认5',
          },
        },
        required: [],
      },
    },
  },
  execute: async (args, db) => {
    try {
      // 只做合法性校验（NaN/负数回退默认值），不设上限，避免截断丢结果
      const limit = Number.isFinite(args.limit) && args.limit >= 1 ? Math.floor(args.limit) : 5;
      const conditions: string[] = ['1=1'];
      const params: any[] = [];

      // 关键词搜索：标题 + 对话内容
      if (args.keyword) {
        conditions.push(`(c.title LIKE ? OR EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.content LIKE ?))`);
        const pattern = `%${args.keyword}%`;
        params.push(pattern, pattern);
      }

      // 时间范围过滤
      if (args.start_date) {
        conditions.push(`c.updated_at >= ?`);
        params.push(args.start_date);
      }
      if (args.end_date) {
        conditions.push(`c.updated_at <= ?`);
        params.push(args.end_date + 'T23:59:59.999Z');
      }

      const whereClause = conditions.join(' AND ');
      const sql = `SELECT c.id, c.title, c.created_at, c.updated_at FROM conversations c WHERE ${whereClause} ORDER BY c.updated_at DESC LIMIT ?`;
      params.push(limit);

      const conversations = await dbAll<{
        id: string;
        title: string;
        created_at: string;
        updated_at: string;
      }>(db, sql, params);

      if (conversations.length === 0) {
        const hint = args.keyword ? `包含「${args.keyword}」的` : '';
        return `未找到${hint}历史对话。`;
      }

      // 获取每个对话的关键消息摘要
      const results = await Promise.all(conversations.map(async (conv) => {
        // 获取该对话的前几条用户消息作为摘要
        const messages = await dbAll<{
          role: string;
          content: string;
          created_at: string;
        }>(db,
          `SELECT role, content, created_at FROM messages WHERE conversation_id = ? ORDER BY created_at ASC LIMIT 6`,
          [conv.id]
        );

        const messageSummary = messages.map(m => {
          const preview = m.content.length > 150 ? m.content.substring(0, 150) + '...' : m.content;
          const roleLabel = m.role === 'user' ? '用户' : m.role === 'assistant' ? 'AI' : m.role;
          return `[${roleLabel}] ${preview}`;
        }).join('\n');

        const dateStr = new Date(conv.updated_at).toLocaleString('zh-CN', { hour12: false });

        return `【${conv.title}】\n会话ID: ${conv.id}\n时间: ${dateStr}\n对话摘要:\n${messageSummary}`;
      }));

      return `找到 ${conversations.length} 个相关历史对话:\n\n${results.join('\n\n---\n\n')}`;
    } catch (err: any) {
      return `搜索历史对话失败: ${err.message}`;
    }
  },
};

/** 获取指定历史对话的完整消息 */
const getConversationMessagesTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'get_conversation_messages',
      description: '获取指定历史对话的完整消息列表。当需要查看某个历史对话的详细内容时使用。先用 search_conversations 找到会话ID，再用此工具获取完整内容。',
      parameters: {
        type: 'object',
        properties: {
          conversation_id: {
            type: 'string',
            description: '会话ID，从 search_conversations 结果中获取',
          },
          limit: {
            type: 'number',
            description: '返回消息数量限制，默认20，避免返回过多内容',
          },
        },
        required: ['conversation_id'],
      },
    },
  },
  execute: async (args, db) => {
    try {
      const limit = args.limit || 20;

      // 先获取会话信息
      const conv = await dbGet<{
        id: string;
        title: string;
        created_at: string;
        updated_at: string;
      }>(db, 'SELECT * FROM conversations WHERE id = ?', [args.conversation_id]);

      if (!conv) {
        return `未找到会话: ${args.conversation_id}`;
      }

      // 获取消息列表
      const messages = await dbAll<{
        role: string;
        content: string;
        type: string;
        created_at: string;
      }>(db,
        `SELECT role, content, type, created_at FROM messages WHERE conversation_id = ? ORDER BY created_at ASC LIMIT ?`,
        [args.conversation_id, limit]
      );

      if (messages.length === 0) {
        return `会话「${conv.title}」中没有消息。`;
      }

      const formatted = messages.map(m => {
        // 工具调用结果等类型跳过或简化
        if (m.type === 'tool_call' || m.type === 'tool_result') {
          const preview = m.content.length > 100 ? m.content.substring(0, 100) + '...' : m.content;
          return `[${m.type}] ${preview}`;
        }
        const roleLabel = m.role === 'user' ? '用户' : m.role === 'assistant' ? 'AI' : m.role;
        return `[${roleLabel}] ${m.content}`;
      }).join('\n\n');

      const dateStr = new Date(conv.updated_at).toLocaleString('zh-CN', { hour12: false });
      const totalMsgCount = await dbGet<{ count: number }>(db,
        'SELECT COUNT(*) as count FROM messages WHERE conversation_id = ?',
        [args.conversation_id]
      );

      const moreHint = totalMsgCount && totalMsgCount.count > limit
        ? `\n\n(共 ${totalMsgCount.count} 条消息，当前显示前 ${limit} 条)`
        : '';

      return `会话「${conv.title}」(${dateStr}):\n\n${formatted}${moreHint}`;
    } catch (err: any) {
      return `获取对话消息失败: ${err.message}`;
    }
  },
};

// ========== 系统通知提醒工具 ==========

/**
 * 发送系统通知提醒
 * 复用 scheduler-service 中的通知发送逻辑，
 * 调用 Electron Notification API 弹出系统级通知，
 * 同时通过 IPC 通知渲染进程。
 */
const sendNotificationTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'send_notification',
      description: '发送系统通知提醒。在操作系统层面弹出通知弹窗，用户点击通知可聚焦到应用窗口。适用于提醒用户重要事项、任务完成通知、定时提醒等场景。',
      parameters: {
        type: 'object',
        properties: {
          title: {
            type: 'string',
            description: '通知标题，简短概括通知内容',
          },
          message: {
            type: 'string',
            description: '通知正文，详细描述提醒内容',
          },
        },
        required: ['title', 'message'],
      },
    },
  },
  execute: async (args) => {
    try {
      const title = args.title?.trim();
      const message = args.message?.trim();

      if (!title || !message) {
        return '发送通知失败：标题和内容不能为空';
      }

      /* 调用 Electron Notification API 发送系统级通知 */
      if (Notification.isSupported()) {
        const iconPath = app.isPackaged
          ? path.join(process.resourcesPath, 'icon.ico')
          : path.join(__dirname, '../build/icon.ico');
        const notification = new Notification({ title, body: message, icon: iconPath });
        notification.show();
        /* 用户点击通知时，聚焦到应用主窗口 */
        notification.on('click', () => {
          const win = BrowserWindow.getAllWindows()[0];
          if (win && !win.isDestroyed()) {
            win.show();
            win.focus();
          }
        });
      } else {
        return '当前系统不支持通知功能';
      }

      /* 同时通过 IPC 通知渲染进程 */
      const win = BrowserWindow.getAllWindows()[0];
      if (win && !win.isDestroyed()) {
        win.webContents.send('agent:notification', { title, message });
      }

      return `已发送系统通知：${title}`;
    } catch (err: any) {
      return `发送系统通知失败: ${err.message}`;
    }
  },
};

// ========== 工作空间文件工具 ==========

/**
 * 将工作空间内绝对路径转为相对路径（供 Agent 工具返回值使用）
 * - 避免向 LLM 暴露文件系统真实绝对路径（安全设计）
 * - 与 list_workspace_files / read_workspace_file 的相对路径格式保持一致
 * - 反斜杠统一为正斜杠，便于 Agent 在 markdown/URL 中使用
 */
function toWorkspaceRelative(absPath: string): string {
  const wsPath = workspaceService.getWorkspacePath();
  if (!wsPath) return absPath; // 工作空间未配置，兜底返回原路径
  const rel = path.relative(wsPath, absPath).replace(/\\/g, '/');
  return rel || absPath;
}

/** 将 Base64 编码的数据保存为文件到工作空间目录 */
const saveFileTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'save_file',
      description:
        '将已有的 Base64 编码数据保存为文件到工作空间目录。' +
        '【适用场景】保存外部 API 返回的 Base64 二进制资源（如图片生成 API 返回的图片）。' +
        '【不适用场景】保存你（LLM）自己生成的文本内容——你无法准确进行文本→Base64 编码，' +
        '尤其是中文等多字节字符会导致乱码。如需保存你生成的文本，请使用 create_note 保存到笔记仓库，' +
        '或直接在回复中输出文本让用户自行保存。' +
        '支持自定义文件名和子目录。如果工作空间未配置，会提示用户先配置。' +
        '【返回值】返回相对工作空间根目录的路径（如 "images/landscape.png"），可直接用作 read_workspace_file 的 path 参数。',
      parameters: {
        type: 'object',
        properties: {
          filename: {
            type: 'string',
            description: '文件名（含扩展名），如 "landscape.png"、"report.pdf"',
          },
          data: {
            type: 'string',
            description: 'Base64 编码的文件数据（必须是来自外部 API 或工具返回的现成 Base64，不要自行编码文本）',
          },
          subdir: {
            type: 'string',
            description: '自定义子目录（可选）。不指定则按设置中的组织策略自动归类。',
          },
        },
        required: ['filename', 'data'],
      },
      /* Agent 自身生成的数据无需 HITL 确认，避免频繁打断 */
    },
  },
  execute: async (args) => {
    try {
      if (!workspaceService.isReady()) {
        return '工作空间未配置，请先在设置中配置工作空间目录。';
      }
      const buffer = Buffer.from(args.data, 'base64');
      const absPath = workspaceService.saveFile(args.filename, buffer, args.subdir);
      const sizeKB = (buffer.length / 1024).toFixed(1);
      // 返回相对路径，与 list/read 工具格式一致，避免暴露绝对路径
      const relPath = toWorkspaceRelative(absPath);
      // 附带 workspace-image:// 协议 URL，供 Agent 在任务空间 Frame 的 image 字段直接引用
      return `文件已保存: ${relPath} (${sizeKB} KB)。可在任务空间 Frame 的 image/cover 字段用 workspace-image:///${relPath} 引用此图片进行展示。`;
    } catch (err: any) {
      return `保存文件失败: ${err.message}`;
    }
  },
};

/** 从 URL 下载文件并保存到工作空间目录 */
const saveFromUrlTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'save_from_url',
      description:
        '从指定 URL 下载文件并保存到工作空间目录。适用于保存网络图片、文档等资源。' +
        '系统会自动从 URL 推断文件名，也可手动指定。' +
        '【返回值】返回相对工作空间根目录的路径（如 "images/poster.jpg"），可直接用作 read_workspace_file 的 path 参数。',
      parameters: {
        type: 'object',
        properties: {
          url: {
            type: 'string',
            description: '要下载的文件 URL',
          },
          filename: {
            type: 'string',
            description: '保存的文件名（可选，不指定则从 URL 自动推断）',
          },
          subdir: {
            type: 'string',
            description: '自定义子目录（可选）。不指定则按设置中的组织策略自动归类。',
          },
        },
        required: ['url'],
      },
      /* 外部 URL 下载需要 HITL 确认，防止恶意 URL */
      'x-hitl': {
        type: 'confirm',
        message: '即将从 URL 下载文件并保存到工作空间「{url}」，是否继续？',
      },
    },
  },
  execute: async (args) => {
    try {
      if (!workspaceService.isReady()) {
        return '工作空间未配置，请先在设置中配置工作空间目录。';
      }
      const absPath = await workspaceService.saveFromUrl(args.url, args.filename, args.subdir);
      const stat = fs.statSync(absPath);
      const sizeKB = (stat.size / 1024).toFixed(1);
      // 返回相对路径，与 list/read 工具格式一致，避免暴露绝对路径
      const relPath = toWorkspaceRelative(absPath);
      // 附带 workspace-image:// 协议 URL，供 Agent 在任务空间 Frame 的 image 字段直接引用
      return `文件已下载并保存: ${relPath} (${sizeKB} KB)。可在任务空间 Frame 的 image/cover 字段用 workspace-image:///${relPath} 引用此图片进行展示。`;
    } catch (err: any) {
      return `下载保存文件失败: ${err.message}`;
    }
  },
};

/** 列出工作空间目录中的文件（支持递归子目录） */
const listWorkspaceFilesTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'list_workspace_files',
      description:
        '列出工作空间目录中的文件。可用于确认文件是否已保存，或查看已保存的资源列表。' +
        '默认仅列出指定目录的文件，设置 recursive=true 可递归列出所有子目录中的文件。',
      parameters: {
        type: 'object',
        properties: {
          subdir: {
            type: 'string',
            description: '子目录名称（可选），如 "images"、"2026-06"。不指定则列出根目录文件。',
          },
          recursive: {
            type: 'boolean',
            description: '是否递归列出子目录中的文件（默认 false）。当需要查看所有子目录下的文件时设为 true。',
          },
        },
        required: [],
      },
    },
  },
  execute: async (args) => {
    try {
      if (!workspaceService.isReady()) {
        return '工作空间未配置，请先在设置中配置工作空间目录。';
      }
      const files = workspaceService.listFiles(args.subdir, args.recursive === true);
      if (files.length === 0) {
        return args.subdir ? `目录「${args.subdir}」中没有文件` : '工作空间中没有文件';
      }
      const listing = files.map((f, i) => {
        const sizeKB = (f.size / 1024).toFixed(1);
        return `${i + 1}. ${f.name} (${sizeKB} KB, .${f.ext}) — ${f.path}`;
      }).join('\n');
      return `工作空间文件列表:\n${listing}`;
    } catch (err: any) {
      return `列出文件失败: ${err.message}`;
    }
  },
};

// ========== 工作空间文件读取工具 ==========

/** 图片扩展名集合 */
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg']);

/** 图片扩展名到 MIME 类型的映射 */
const IMAGE_MIME_MAP: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
};

/** 图片文件读取大小上限（10MB），避免大图 base64 消耗过多内存 */
const MAX_IMAGE_READ_SIZE = 10 * 1024 * 1024;

/** 文本内容默认最大字符数 */
const DEFAULT_MAX_CHARS = 100_000;

/**
 * 读取工作空间中的文件内容
 * 支持文本/代码文件、PDF/DOCX 文档、图片文件（缓存为 image_id 供 vision_analyze 使用）
 */
const readWorkspaceFileTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'read_workspace_file',
      description:
        '读取工作空间中已保存文件的内容。支持文本/代码文件、PDF/DOCX 文档（提取纯文本），' +
        '以及图片文件（缓存为 image_id，可配合 vision_analyze 工具识别图片内容）。' +
        '路径相对于工作空间根目录，如 "images/landscape.png"、"report.pdf"。' +
        '不支持读取二进制文件（如音视频、压缩包），会返回文件元信息。',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: '文件路径，相对于工作空间根目录，如 "images/photo.png"、"documents/report.pdf"',
          },
          max_chars: {
            type: 'number',
            description: '文本内容最大字符数（可选，默认 100000）。超出会自动截断并标注。',
          },
        },
        required: ['path'],
      },
      /* 无 x-hitl：读取工作空间内文件为只读操作，无需用户确认 */
    },
  },
  execute: async (args) => {
    try {
      if (!workspaceService.isReady()) {
        return '工作空间未配置，请先在设置中配置工作空间目录。';
      }

      // 路径安全校验：防止路径遍历攻击
      const fullPath = workspaceService.resolvePathWithinWorkspace(args.path);

      if (!fs.existsSync(fullPath)) {
        return `文件不存在: ${args.path}`;
      }

      const stat = fs.statSync(fullPath);
      if (!stat.isFile()) {
        return `路径不是文件: ${args.path}`;
      }

      const ext = path.extname(fullPath).toLowerCase().slice(1);
      const maxChars = typeof args.max_chars === 'number' ? args.max_chars : DEFAULT_MAX_CHARS;
      const sizeKB = (stat.size / 1024).toFixed(1);

      // 按文件类型分类处理
      if (IMAGE_EXTENSIONS.has(ext)) {
        // ---- 图片文件：读取 base64 并缓存为 image_id ----
        if (stat.size > MAX_IMAGE_READ_SIZE) {
          return `图片过大（${sizeKB} KB），读取上限 ${MAX_IMAGE_READ_SIZE / 1024 / 1024}MB。文件路径: ${args.path}`;
        }
        const mime = IMAGE_MIME_MAP[ext] || 'application/octet-stream';
        const buffer = fs.readFileSync(fullPath);
        const base64 = buffer.toString('base64');
        const imageId = cacheImage(base64, mime, path.basename(fullPath));
        return `图片已读取并缓存（${sizeKB} KB, ${mime}）\n` +
          `image_id: ${imageId}\n` +
          `文件路径: ${args.path}\n` +
          `可调用 vision_analyze(image_id="${imageId}", question="你的问题") 识别图片内容。`;
      }

      if (ext === 'pdf' || ext === 'docx') {
        // ---- PDF/DOCX 文档：复用 attachment-service 的 parseFile ----
        const wsConfig = workspaceService.getConfig();
        const maxFileBytes = (wsConfig?.maxFileSizeMB ?? 50) * 1024 * 1024;
        const parsed = await parseFile(fullPath, maxFileBytes);
        let content = parsed.content;
        let truncated = false;
        if (content.length > maxChars) {
          content = content.substring(0, maxChars) + `\n\n[内容过长已截断，共 ${content.length} 字符，已显示前 ${maxChars} 字符]`;
          truncated = true;
        }
        return `文件: ${parsed.fileName} (${sizeKB} KB, ${parsed.fileType})\n` +
          (truncated ? '[内容已截断]\n' : '') +
          `内容:\n${content}`;
      }

      // 尝试作为文本文件读取
      const textExts = new Set([
        'md', 'txt', 'csv', 'json', 'xml', 'yaml', 'yml', 'log',
        'js', 'ts', 'jsx', 'tsx', 'py', 'java', 'c', 'cpp', 'h', 'hpp',
        'cs', 'go', 'rs', 'rb', 'php', 'swift', 'kt', 'scala',
        'css', 'scss', 'less', 'html', 'htm', 'vue', 'svelte',
        'sql', 'sh', 'bash', 'ps1', 'bat', 'cmd',
        'r', 'lua', 'dart', 'zig', 'toml', 'ini', 'conf', 'env',
      ]);
      if (textExts.has(ext)) {
        let content = fs.readFileSync(fullPath, 'utf-8');
        let truncated = false;
        if (content.length > maxChars) {
          content = content.substring(0, maxChars) + `\n\n[内容过长已截断，共 ${content.length} 字符，已显示前 ${maxChars} 字符]`;
          truncated = true;
        }
        return `文件: ${path.basename(fullPath)} (${sizeKB} KB, .${ext})\n` +
          (truncated ? '[内容已截断]\n' : '') +
          `内容:\n${content}`;
      }

      // 不支持的二进制文件类型
      return `文件: ${path.basename(fullPath)} (${sizeKB} KB, .${ext})\n` +
        `该文件类型不支持读取内容。支持的类型：文本/代码文件、PDF、DOCX、图片（png/jpg/gif/webp/bmp/svg）。`;
    } catch (err: any) {
      return `读取文件失败: ${err.message}`;
    }
  },
};

// ========== 导出所有工具 ==========

export const agentTools: AgentTool[] = [
  // 基础工具
  askUserTool,
  currentTimeTool,
  // 笔记仓库工具（替代原 Obsidian CLI 工具）
  readNoteTool,
  searchVaultTool,
  createNoteTool,
  appendToNoteTool,
  editNoteTool,
  updateNoteTool,
  listVaultFoldersTool,
  listVaultNotesTool,
  deleteNoteTool,
  moveNoteTool,
  createFolderTool,
  renameFolderTool,
  // 知识库工具（保留）
  searchKnowledgeBaseTool,
  getKnowledgeNoteTool,
  listKnowledgeFoldersTool,
  // 情绪工具
  expressEmotionTool,
  // 对话历史检索工具
  searchConversationsTool,
  getConversationMessagesTool,
  // 系统通知提醒工具
  sendNotificationTool,
  // 工作空间文件工具
  saveFileTool,
  saveFromUrlTool,
  listWorkspaceFilesTool,
  readWorkspaceFileTool,
];
