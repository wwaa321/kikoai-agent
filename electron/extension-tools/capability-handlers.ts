/**
 * 能力注册中心 - IPC 通道注册
 *
 * 注册渲染进程与主进程之间的 IPC 通道，提供能力的 CRUD 操作接口。
 * 所有通道以 `capability:` 为前缀。
 */

import { ipcMain, dialog, BrowserWindow } from 'electron';
import fs from 'fs';
import type sqlite3 from 'sqlite3';
import { capabilityRegistry } from '../capability-registry';
import type { CapabilityManifest, CapabilityCategory } from '../capability-types';

export function registerCapabilityHandlers(db: sqlite3.Database) {
  /** 获取所有能力列表 */
  ipcMain.handle('capability:list', async () => {
    try {
      const capabilities = await capabilityRegistry.listCapabilities(db);
      return { success: true, data: capabilities };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  /** 获取单个能力 */
  ipcMain.handle('capability:get', async (_event, id: string) => {
    try {
      const capability = await capabilityRegistry.getCapability(db, id);
      if (!capability) {
        return { success: false, error: '能力不存在' };
      }
      return { success: true, data: capability };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  /** 创建能力 */
  ipcMain.handle('capability:create', async (_event, manifest: CapabilityManifest) => {
    return capabilityRegistry.createCapability(db, manifest);
  });

  /** 更新能力 */
  ipcMain.handle('capability:update', async (_event, id: string, updates: Partial<CapabilityManifest>) => {
    return capabilityRegistry.updateCapability(db, id, updates);
  });

  /** 删除能力 */
  ipcMain.handle('capability:delete', async (_event, id: string) => {
    return capabilityRegistry.deleteCapability(db, id);
  });

  /** 切换能力启用/禁用状态 */
  ipcMain.handle('capability:toggle', async (_event, id: string, enabled: boolean) => {
    return capabilityRegistry.toggleCapability(db, id, enabled);
  });

  /** 测试能力执行（仅用于管理页面的测试功能，不走 Agent Loop） */
  ipcMain.handle('capability:test-execute', async (_event, id: string, args: Record<string, any>) => {
    try {
      const result = await capabilityRegistry.execute(db, id, args);
      return result;
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  /** 能力发现（供渲染进程 agentHandler 调用） */
  ipcMain.handle('capability:discover', async (_event, query: string, category?: string) => {
    try {
      const result = await capabilityRegistry.discover(db, query, category as CapabilityCategory | undefined);
      return result;
    } catch (err: any) {
      return { found: false, message: `能力发现失败: ${err.message}` };
    }
  });

  /** 能力执行（供渲染进程 agentHandler 调用） */
  ipcMain.handle('capability:execute', async (_event, id: string, args: Record<string, any>) => {
    try {
      const result = await capabilityRegistry.execute(db, id, args);
      return result;
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  /**
   * 能力概览列表（供渲染进程 capability_list agentHandler 调用）
   * 返回轻量版能力列表，包含认证状态与可执行状态
   * 与 capability:list 的区别：仅返回已启用能力，附带 authStatus/readiness，且不含完整 inputSchema
   */
  ipcMain.handle('capability:list-brief', async (_event, category?: string) => {
    try {
      const list = await capabilityRegistry.listCapabilitiesBrief(
        db,
        category as CapabilityCategory | undefined
      );
      return list;
    } catch (err: any) {
      return [];
    }
  });

  /** 导出能力：弹出保存对话框，将能力包保存为 .kiko-capability 文件 */
  ipcMain.handle('capability:export', async (_event, id: string) => {
    try {
      const result = await capabilityRegistry.exportCapability(db, id);
      if (!result.success) return result;

      // 弹出保存文件对话框
      const cap = await capabilityRegistry.getCapability(db, id);
      const defaultName = cap ? `${cap.id}.kiko-capability` : 'capability.kiko-capability';

      const saveResult = await dialog.showSaveDialog(BrowserWindow.getFocusedWindow()!, {
        title: '导出能力包',
        defaultPath: defaultName,
        filters: [
          { name: '能力包', extensions: ['kiko-capability'] },
          { name: 'JSON', extensions: ['json'] },
        ],
      });

      if (saveResult.canceled || !saveResult.filePath) {
        return { success: false, error: '用户取消导出' };
      }

      // 写入文件
      fs.writeFileSync(saveResult.filePath, result.data!, 'utf-8');
      return { success: true, path: saveResult.filePath };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  /** 导入能力：弹出打开对话框，读取 .kiko-capability 文件并导入 */
  ipcMain.handle('capability:import', async () => {
    try {
      const openResult = await dialog.showOpenDialog(BrowserWindow.getFocusedWindow()!, {
        title: '导入能力包',
        filters: [
          { name: '能力包', extensions: ['kiko-capability'] },
          { name: 'JSON', extensions: ['json'] },
        ],
        properties: ['openFile'],
      });

      if (openResult.canceled || openResult.filePaths.length === 0) {
        return { success: false, error: '用户取消导入' };
      }

      // 读取文件内容
      const packageData = fs.readFileSync(openResult.filePaths[0], 'utf-8');
      const result = await capabilityRegistry.importCapability(db, packageData);
      return result;
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  console.log('[CapabilityHandlers] IPC handlers registered');
}
