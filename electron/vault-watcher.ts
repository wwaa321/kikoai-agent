/**
 * Vault Watcher - 基于 chokidar 的笔记仓库目录监听守护
 *
 * 实时监听 Vault 目录结构及内容变动，通知搜索索引更新和渲染进程。
 * 当外部（如 Obsidian）修改了某个文件，捕获 change 事件并同步到系统。
 */

import chokidar from 'chokidar';
import * as path from 'path';
import { BrowserWindow } from 'electron';
import { vaultService } from './vault-service';

class VaultWatcher {
  private watcher: any = null;
  private onChangeCallbacks: ((event: string, filePath: string) => void)[] = [];
  private isRunning = false;
  /** 当前正在监听的目录，用于切换仓库时判断是否需要重启 */
  private currentPath: string | null = null;

  /** 启动监听 */
  start(vaultPath: string): void {
    // 已在监听同一目录时跳过；目录变化（如设置页切换仓库）时继续向下重启监听
    if (this.isRunning && this.watcher && this.currentPath === vaultPath) {
      return;
    }

    // 停止旧的监听
    this.stop();

    console.log('[VaultWatcher] 启动监听:', vaultPath);

    this.watcher = chokidar.watch(vaultPath, {
      ignored: [
        /(^|[/\\])\../,           // 忽略隐藏文件/目录
        /(^|[/\\])node_modules/,  // 忽略 node_modules
        /\.obsidian/,             // 忽略 Obsidian 配置目录
        /\.trash/,                // 忽略回收站
      ],
      persistent: true,
      ignoreInitial: true,        // 忽略初始扫描（避免启动时大量事件）
      awaitWriteFinish: {
        stabilityThreshold: 500,  // 文件稳定 500ms 后才触发，避免写入中间状态
        pollInterval: 100,
      },
    });

    this.watcher.on('all', (event: string, filePath: string) => {
      // 只关注 .md 文件
      if (!filePath.endsWith('.md')) return;

      const relativePath = path.relative(vaultPath, filePath).replace(/\\/g, '/');

      // 通知搜索索引更新
      for (const cb of this.onChangeCallbacks) {
        try {
          cb(event, relativePath);
        } catch (err) {
          console.error('[VaultWatcher] 回调执行错误:', err);
        }
      }

      // 通知渲染进程
      BrowserWindow.getAllWindows().forEach(win => {
        win.webContents.send('vault:changed', { event, path: relativePath });
      });
    });

    this.watcher.on('error', (err: any) => {
      console.error('[VaultWatcher] 监听错误:', err);
    });

    this.isRunning = true;
    this.currentPath = vaultPath;
  }

  /** 停止监听 */
  stop(): void {
    if (this.watcher) {
      console.log('[VaultWatcher] 停止监听');
      this.watcher.close();
      this.watcher = null;
    }
    this.isRunning = false;
    this.currentPath = null;
  }

  /** 注册变更回调（用于搜索索引同步） */
  onChange(callback: (event: string, filePath: string) => void): void {
    this.onChangeCallbacks.push(callback);
  }

  /** 移除变更回调 */
  offChange(callback: (event: string, filePath: string) => void): void {
    const index = this.onChangeCallbacks.indexOf(callback);
    if (index > -1) {
      this.onChangeCallbacks.splice(index, 1);
    }
  }

  /** 获取运行状态 */
  getIsRunning(): boolean {
    return this.isRunning;
  }
}

// 导出单例
export const vaultWatcher = new VaultWatcher();
