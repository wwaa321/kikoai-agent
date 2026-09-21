import type { ToolDefinition } from '../../toolbox/types';

/**
 * 笔记仓库工具箱
 *
 * 仅提供侧边栏界面入口（NoteVaultView 笔记浏览/编辑界面）。
 * Agent 笔记工具（read_note / edit_note / update_note 等）由主进程
 * electron/agent-tools.ts 统一注册为 coreTools，此处不再重复定义，
 * 避免出现两套能力不一致的工具（原 note_vault_* 系列从未被主进程
 * registry 注册，属于死代码，已移除）。
 */
export const noteVaultTool: ToolDefinition = {
  id: 'note-vault',
  name: '笔记仓库',
  description: '本地知识库，帮你搜索、创建和管理笔记，将灵感与知识有序归档',
  category: 'note',
  version: '1.1.0',
  isPremium: false,

  sidebar: {
    id: 'note-vault',
    icon: 'FolderOpen',
    label: '笔记仓库',
    order: 50,
    component: 'NoteVaultView',
  },

  onEnable: async () => {
    console.log('[NoteVault] Tool enabled');
  },

  onDisable: async () => {
    console.log('[NoteVault] Tool disabled');
  },
};
