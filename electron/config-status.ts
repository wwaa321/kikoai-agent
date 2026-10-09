/**
 * 配置状态聚合模块
 * - config:get-status：一次性返回引导（onboarding）与"待配置"软耦合标记所需的全部状态
 *
 * 数据来源分为两类：
 * - service 单例（vault / workspace）：启动时已从 app_settings 恢复（main.ts），
 *   isReady() 内含 existsSync 校验，可识别"路径已配置但目录被删除"的脏状态
 * - 数据库表（llm_providers / plugins / app_settings）：惰性查询，
 *   渲染端任意时刻 invoke 都能拿到当前真实状态
 */

import { app, ipcMain } from 'electron';
import path from 'path';
import { getDB } from './db';
import { vaultService } from './vault-service';
import { workspaceService } from './workspace-service';

/** config:get-status 返回的数据结构 */
export interface ConfigStatusData {
  /** 引导完成时间戳（app_settings.onboarding_completed），null = 未完成（首启判定依据） */
  onboardingCompleted: string | null;
  /** 是否存在启用的模型服务商（llm_providers.is_active = 1） */
  hasActiveProvider: boolean;
  /** 服务商总数（向导用于判断本次新增是否为第一个 → 自动置 is_active） */
  providerCount: number;
  /** 笔记仓库是否就绪（已配置且目录存在） */
  vaultReady: boolean;
  /** 笔记仓库路径（未配置为 null） */
  vaultPath: string | null;
  /** 工作空间是否就绪（已配置且目录存在） */
  workspaceReady: boolean;
  /** 工作空间路径（未配置为 null） */
  workspacePath: string | null;
  /** 笔记仓库工具是否在工具箱中启用（plugins 表 note-vault 行） */
  noteVaultEnabled: boolean;
  /** 建议的笔记仓库默认路径（用户文档目录下） */
  suggestedVaultPath: string;
  /** 建议的工作空间默认路径（用户文档目录下） */
  suggestedWorkspacePath: string;
}

/**
 * 将 sqlite3 的 db.get 包装为 Promise（仿 main.ts 恢复配置处的写法）
 * @returns 查询结果行，无匹配时返回 null
 */
function dbGet(sql: string, params: any[] = []): Promise<any> {
  return new Promise((resolve, reject) => {
    getDB().get(sql, params, (err: any, row: any) => {
      if (err) reject(err);
      else resolve(row ?? null);
    });
  });
}

/** 汇总查询配置状态（单次 IPC 调用的内部实现） */
async function queryConfigStatus(): Promise<ConfigStatusData> {
  // ---- service 单例状态（内存真实现状，含目录存在性校验）----
  const vaultReady = vaultService.isReady();
  const vaultPath = vaultService.getVaultPath();
  const workspaceReady = workspaceService.isReady();
  const workspacePath = workspaceService.getWorkspacePath();

  // ---- 数据库状态（逐条独立 try/catch，单项失败不拖垮整体）----
  let onboardingCompleted: string | null = null;
  try {
    const row = await dbGet('SELECT value FROM app_settings WHERE key = ?', ['onboarding_completed']);
    onboardingCompleted = row?.value ?? null;
  } catch (err) {
    console.error('[ConfigStatus] 查询 onboarding_completed 失败:', err);
  }

  let hasActiveProvider = false;
  let providerCount = 0;
  try {
    const activeRow = await dbGet('SELECT id FROM llm_providers WHERE is_active = 1 LIMIT 1');
    hasActiveProvider = !!activeRow;
    const countRow = await dbGet('SELECT COUNT(*) AS n FROM llm_providers');
    providerCount = countRow?.n ?? 0;
  } catch (err) {
    console.error('[ConfigStatus] 查询 llm_providers 失败:', err);
  }

  let noteVaultEnabled = false;
  try {
    const pluginRow = await dbGet('SELECT enabled FROM plugins WHERE id = ?', ['note-vault']);
    noteVaultEnabled = !!pluginRow?.enabled;
  } catch (err) {
    console.error('[ConfigStatus] 查询 plugins(note-vault) 失败:', err);
  }

  // ---- 建议默认路径：用户文档目录下固定子目录（向导一键选项使用）----
  const documentsDir = app.getPath('documents');

  return {
    onboardingCompleted,
    hasActiveProvider,
    providerCount,
    vaultReady,
    vaultPath,
    workspaceReady,
    workspacePath,
    noteVaultEnabled,
    suggestedVaultPath: path.join(documentsDir, 'KikoAI Vault'),
    suggestedWorkspacePath: path.join(documentsDir, 'KikoAI Workspace'),
  };
}

/** 注册配置状态 IPC handlers（main.ts app.whenReady 中调用） */
export function registerConfigStatusHandlers(): void {
  ipcMain.handle('config:get-status', async () => {
    try {
      const data = await queryConfigStatus();
      return { success: true, data };
    } catch (err) {
      console.error('[ConfigStatus] 获取配置状态失败:', err);
      return { success: false, error: String(err) };
    }
  });
}
