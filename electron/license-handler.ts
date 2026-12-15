import { ipcMain } from 'electron';
import { machineIdSync } from 'node-machine-id';
import sqlite3 from 'sqlite3';
import { IS_FREE_MODE, LICENSE_MODE } from './license-config';
import { createActivationProvider } from './license/provider';

/**
 * 授权模块（主进程）
 *
 * 脱敏约定（开源版本）：
 * - 本文件不出现任何激活服务器地址、后台路径与运营话术；
 * - 远程验证一律交给 license/provider.ts 的 Provider，端点由运行时配置注入；
 * - 未注入端点时产品按完全免费运行，激活通道关闭。
 */

// 试用期天数（仅商业形态生效）
const TRIAL_DAYS = 30;

/**
 * 异步获取设备指纹（带持久化降级策略）
 * 优先使用 node-machine-id 获取操作系统级机器码；
 * 取不到时生成一次性降级 ID 并落库，保证同一台设备后续仍可复用同一标识。
 */
async function getDeviceIdAsync(db: sqlite3.Database): Promise<string> {
  try {
    return machineIdSync();
  } catch (error) {
    console.error('Failed to get machine ID, checking fallback:', error);
    // 尝试从数据库读取之前保存的降级 ID
    const savedFallback = await dbGet(db, "SELECT value FROM app_settings WHERE key = 'fallback_device_id'");
    if (savedFallback && savedFallback.value) {
      return savedFallback.value;
    }
    // 生成新的降级 ID 并持久化
    const fallbackId = `FALLBACK-${Date.now()}-${Math.random().toString(36).substring(2, 10)}`;
    await dbRun(db, "INSERT INTO app_settings (key, value) VALUES ('fallback_device_id', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [fallbackId]);
    return fallbackId;
  }
}

/**
 * 封装 db.get 为 Promise
 */
function dbGet(db: sqlite3.Database, sql: string, params: any[] = []): Promise<any | undefined> {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
      if (err) reject(err);
      else resolve(row);
    });
  });
}

/**
 * 封装 db.run 为 Promise
 */
function dbRun(db: sqlite3.Database, sql: string, params: any[] = []): Promise<sqlite3.RunResult> {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
      if (err) reject(err);
      else resolve(this);
    });
  });
}

/**
 * 注册所有 license 相关的 IPC 处理器
 */
export function registerLicenseHandlers(db: sqlite3.Database): void {
  /**
   * IPC: license:get-mode（同步）
   * 供沙箱 preload 在窗口加载时同步读取商业形态。
   * 不能在 preload 中 require('./license-config')：沙箱 preload 不支持加载本地模块，
   * 一旦加载失败会导致整个 preload 中断、window.electron 不可用。
   */
  ipcMain.on('license:get-mode', (event) => {
    event.returnValue = LICENSE_MODE;
  });

  // 启动自检：只打印形态与通道是否就绪，不输出端点地址，避免日志泄露
  const startupProvider = createActivationProvider();
  console.log(`[License] 形态=${LICENSE_MODE}，激活通道=${startupProvider.kind === 'remote' ? '已配置' : '未配置'}`);

  // 初始化 license 表
  db.run(`CREATE TABLE IF NOT EXISTS license (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT UNIQUE NOT NULL,
    device_id TEXT NOT NULL,
    activated_at TEXT NOT NULL,
    is_active INTEGER DEFAULT 1,
    created_at TEXT DEFAULT (datetime('now'))
  )`, (err) => {
    if (err) {
      console.error('Failed to create license table:', err);
    } else {
      console.log('License table initialized');
    }
  });

  /**
   * IPC: license:check
   * 检查当前授权状态（试用/已激活/已过期）
   */
  ipcMain.handle('license:check', async () => {
    // 免费模式：直接返回已激活高级授权。
    // 注意必须在任何数据库读写之前返回，确保不初始化试用期、不写 license_status。
    if (IS_FREE_MODE) {
      return {
        status: 'active' as const,
        daysRemaining: 0,
        isPremium: true,
      };
    }

    try {
      // 1. 检查是否有有效的激活记录
      const license = await dbGet(db, 'SELECT * FROM license WHERE is_active = 1 LIMIT 1');
      if (license) {
        return {
          status: 'active' as const,
          daysRemaining: 0,
          isPremium: true,
        };
      }

      // 2. 检查试用期状态
      let trialStartRow = await dbGet(db, "SELECT value FROM app_settings WHERE key = 'trial_start_date'");

      // 首次运行，初始化试用开始日期
      if (!trialStartRow || !trialStartRow.value) {
        const now = new Date().toISOString();
        await dbRun(db, "INSERT INTO app_settings (key, value) VALUES ('trial_start_date', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [now]);
        await dbRun(db, "INSERT INTO app_settings (key, value) VALUES ('license_status', 'trial') ON CONFLICT(key) DO UPDATE SET value = excluded.value", ['trial']);
        trialStartRow = { value: now };
      }

      // 3. 计算试用剩余天数
      const startDate = new Date(trialStartRow.value);
      const now = new Date();
      const diffTime = now.getTime() - startDate.getTime();
      const daysUsed = Math.floor(diffTime / (1000 * 60 * 60 * 24));
      const daysRemaining = Math.max(0, TRIAL_DAYS - daysUsed);

      // 4. 试用过期则更新状态
      let status: 'trial' | 'active' | 'expired' = 'trial';
      if (daysRemaining <= 0) {
        status = 'expired';
        await dbRun(db, "UPDATE app_settings SET value = 'expired' WHERE key = 'license_status'");
      }

      return {
        status,
        daysRemaining,
        isPremium: status === 'trial' && daysRemaining > 0,
      };
    } catch (error) {
      console.error('Failed to check license:', error);
      // 容错：查询失败时返回试用状态，不阻断用户
      return {
        status: 'trial' as const,
        daysRemaining: TRIAL_DAYS,
        isPremium: true,
      };
    }
  });

  /**
   * IPC: license:activate
   * 提交激活码进行远程验证并写入本地凭证
   */
  ipcMain.handle('license:activate', async (_event, code: string) => {
    // 免费模式：关闭激活通道，不发起远程验证。
    // 原验证逻辑完整保留在 Provider 中，恢复商业形态时只需注入激活端点。
    if (IS_FREE_MODE) {
      return { success: false, message: '当前版本已全部免费，无需激活' };
    }

    try {
      // 1. 参数格式校验：8位字母数字
      if (!code || !/^[A-Za-z0-9]{8}$/.test(code.trim())) {
        return { success: false, message: '激活码格式不正确，请输入8位字母数字' };
      }

      const trimmedCode = code.trim();

      // 2. 防重复激活
      const existingLicense = await dbGet(db, 'SELECT * FROM license WHERE is_active = 1 LIMIT 1');
      if (existingLicense) {
        return { success: false, message: '当前设备已激活，无需重复激活' };
      }

      // 3. 获取设备指纹
      const deviceId = await getDeviceIdAsync(db);

      // 4. 远程验证：端点未注入时视为配置缺失，明确报错而不是静默放行
      const provider = createActivationProvider();
      if (provider.kind !== 'remote') {
        return { success: false, message: '激活服务未配置，请使用官方发行版本' };
      }

      const result = await provider.verify(trimmedCode, deviceId);
      if (!result.success) return result;

      // 5. 写入本地凭证
      const activatedAt = new Date().toISOString();
      await dbRun(db, 'INSERT INTO license (code, device_id, activated_at, is_active) VALUES (?, ?, ?, 1)', [trimmedCode, deviceId, activatedAt]);

      // 6. 同步更新 app_settings 中的授权状态（兼容旧逻辑）
      await dbRun(db, "UPDATE app_settings SET value = 'active' WHERE key = 'license_status'");

      return { success: true, message: '激活成功！感谢您的支持。' };
    } catch (error: any) {
      console.error('Activation error:', error);
      return { success: false, message: error.message || '激活过程中发生未知错误' };
    }
  });

  /**
   * IPC: license:get-status
   * 获取详细授权状态信息
   */
  ipcMain.handle('license:get-status', async () => {
    try {
      const license = await dbGet(db, 'SELECT * FROM license WHERE is_active = 1 LIMIT 1');
      if (license) {
        return {
          isActivated: true,
          activatedAt: license.activated_at,
          deviceId: license.device_id,
        };
      }
      return { isActivated: false };
    } catch (error) {
      console.error('Failed to get license status:', error);
      return { isActivated: false };
    }
  });
}
