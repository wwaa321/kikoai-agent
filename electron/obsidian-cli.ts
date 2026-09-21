import { ipcMain } from 'electron';
import { exec } from 'child_process';
import { promisify } from 'util';
import * as fs from 'fs';
import * as path from 'path';

const execAsync = promisify(exec);

// 缓存 vault 路径
let cachedVaultPath: string | null = null;

// 执行 Obsidian CLI 命令
async function runCLI(command: string, timeout: number = 30000): Promise<{ stdout: string; stderr: string }> {
  try {
    const fullCommand = `obsidian ${command}`;
    const result = await execAsync(fullCommand, { timeout });
    return result;
  } catch (err: any) {
    throw new Error(`CLI 执行失败: ${err.message}`);
  }
}

// 获取 Obsidian vault 路径
async function getVaultPath(): Promise<string> {
  if (cachedVaultPath) {
    return cachedVaultPath;
  }
  
  try {
    const { stdout } = await runCLI('vault info=path');
    const cleanOutput = filterCLIOutput(stdout);
    cachedVaultPath = cleanOutput.trim();
    return cachedVaultPath!;
  } catch (err: any) {
    throw new Error(`获取 vault 路径失败: ${err.message}`);
  }
}

// 过滤 CLI 输出中的日志信息，只保留有效内容
function filterCLIOutput(output: string): string {
  const lines = output.split('\n');
  const filteredLines = lines.filter(line => {
    const trimmed = line.trim();
    // 过滤掉日志行（以日期时间开头）
    if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}/.test(trimmed)) {
      return false;
    }
    // 过滤掉常见的日志信息
    if (trimmed.includes('Loading') || trimmed.includes('installer') || trimmed.includes('download')) {
      return false;
    }
    // 过滤空行
    if (trimmed.length === 0) {
      return false;
    }
    return true;
  });
  return filteredLines.join('\n');
}

// 转义 CLI 参数中的特殊字符
function escapeContent(content: string): string {
  return content
    .replace(/\\/g, '\\\\')
    .replace(/\n/g, '\\n')
    .replace(/\t/g, '\\t')
    .replace(/"/g, '\\"');
}

export function registerObsidianCLIHandlers() {
  // 获取当前活动笔记
  ipcMain.handle('obsidian-cli:getActiveNote', async () => {
    try {
      // 使用 file 命令获取活动文件信息
      const { stdout: fileInfo } = await runCLI('file');
      
      // 过滤日志信息
      const cleanFileInfo = filterCLIOutput(fileInfo);
      if (!cleanFileInfo || cleanFileInfo.trim().length === 0) {
        return { success: false, error: '没有打开的笔记' };
      }

      // 解析 obsidian file 命令的输出格式
      // 格式可能是: "path: xxx" 或 "path xxx" 或直接是路径
      let path = '';
      const lines = cleanFileInfo.trim().split('\n');
      for (const line of lines) {
        const trimmed = line.trim();
        
        // 检查是否是 "path: xxx" 或 "path xxx" 格式
        const pathMatch = trimmed.match(/^path\s*[:\s]\s*(.+)$/i);
        if (pathMatch) {
          path = pathMatch[1].trim();
          break;
        }
        
        // 检查是否是 "file: xxx" 格式（跳过）
        if (/^file\s*[:\s]/i.test(trimmed)) {
          continue;
        }
        
        // 如果不是标签行，可能是纯路径（以 / 或字母开头，包含 .md）
        if (!trimmed.includes(':') && trimmed.length > 0 && trimmed.includes('.md')) {
          path = trimmed;
          break;
        }
      }

      if (!path) {
        return { success: false, error: '无法解析笔记路径' };
      }

      const title = path.split('/').pop()?.replace('.md', '') || 'Untitled';

      // 读取内容
      const { stdout: content } = await runCLI('read');
      // 过滤内容的日志信息
      const cleanContent = filterCLIOutput(content);

      return {
        success: true,
        title,
        content: cleanContent,
        path,
      };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 保存笔记（覆盖整个文件内容）
  ipcMain.handle('obsidian-cli:saveNote', async (_event, notePath: string, content: string) => {
    try {
      if (!notePath) {
        // 如果没有指定路径，追加到当前活动文件
        const escapedContent = escapeContent(content);
        await runCLI(`append content="${escapedContent}"`);
        return { success: true };
      }
      
      // 获取 vault 路径并直接写入文件
      const vaultPath = await getVaultPath();
      const fullPath = path.join(vaultPath, notePath);
      
      // 确保目录存在
      const dir = path.dirname(fullPath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      
      // 直接写入文件
      fs.writeFileSync(fullPath, content, 'utf-8');
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 创建新笔记
  ipcMain.handle('obsidian-cli:createNote', async (_event, title: string, content: string) => {
    try {
      // 使用 KikoAI 目录作为默认创建位置
      const notePath = `KikoAI/${title}.md`;
      
      // 获取 vault 路径并直接写入文件
      const vaultPath = await getVaultPath();
      const fullPath = path.join(vaultPath, notePath);
      
      // 确保目录存在
      const dir = path.dirname(fullPath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      
      // 直接写入文件
      fs.writeFileSync(fullPath, content, 'utf-8');
      
      // 使用 CLI 打开文件
      try {
        await runCLI(`open file="${notePath}"`);
      } catch (e) {
        // 忽略打开失败
      }
      
      return { success: true, path: notePath };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 搜索笔记
  ipcMain.handle('obsidian-cli:search', async (_event, keyword: string) => {
    try {
      const { stdout } = await runCLI(`search query="${keyword}" limit=20`);
      
      // 过滤日志信息
      const cleanOutput = filterCLIOutput(stdout);
      if (!cleanOutput || cleanOutput.trim().length === 0) {
        return { success: true, results: [] };
      }

      // 解析搜索结果，每行一个文件路径
      const results = cleanOutput
        .trim()
        .split('\n')
        .filter(line => line.trim().length > 0)
        .map(path => ({
          filename: path.trim(),
          score: 1,
        }));

      return { success: true, results };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 读取笔记内容
  ipcMain.handle('obsidian-cli:loadNote', async (_event, path: string) => {
    try {
      const { stdout } = await runCLI(`read path="${path}"`);
      // 过滤日志信息
      const cleanContent = filterCLIOutput(stdout);
      return { success: true, content: cleanContent };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 打开笔记
  ipcMain.handle('obsidian-cli:openNote', async (_event, path: string) => {
    try {
      await runCLI(`open file="${path}"`);
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 创建 Canvas 文件
  ipcMain.handle('obsidian-cli:createCanvas', async (_event, filename: string, content: string) => {
    try {
      const fname = filename.endsWith('.canvas') ? filename : `${filename}.canvas`;
      const notePath = `KikoAI/${fname}`;
      
      // 获取 vault 路径并直接写入文件
      const vaultPath = await getVaultPath();
      const fullPath = path.join(vaultPath, notePath);
      
      // 确保目录存在
      const dir = path.dirname(fullPath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      
      // 直接写入文件
      fs.writeFileSync(fullPath, content, 'utf-8');
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 检查连接状态（CLI 版本）
  ipcMain.handle('obsidian-cli:checkConnection', async () => {
    try {
      // 尝试执行一个简单的命令来检查 CLI 是否可用
      const { stdout } = await runCLI('version');
      return { 
        success: true, 
        message: `Obsidian CLI 已连接，版本: ${stdout.trim()}` 
      };
    } catch (err: any) {
      return { 
        success: false, 
        error: `Obsidian CLI 不可用: ${err.message}。请确保 Obsidian 正在运行且 CLI 已启用。` 
      };
    }
  });
}
