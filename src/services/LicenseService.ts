/**
 * LicenseService（渲染进程侧）
 * 
 * 职责：作为渲染进程与主进程之间的薄封装层，
 * 所有授权相关的数据库操作和网络请求均在主进程完成，
 * 本服务仅通过 IPC 调用主进程的 license handler。
 * 
 * 安全优势：
 * - 渲染进程不持有任何授权凭据与激活端点地址（端点只由主进程运行时配置提供）
 * - 激活码验证逻辑完全在主进程执行，无法被 DevTools 篡改
 * - 设备指纹在主进程获取，渲染进程无法伪造
 */

export interface LicenseInfo {
  status: 'trial' | 'active' | 'expired';
  daysRemaining: number;
  isPremium: boolean;
}

/** 商业形态：与主进程 electron/license-config.ts 的 LicenseMode 保持一致 */
export type LicenseMode = 'free' | 'paid';

export class LicenseService {
  /**
   * 当前商业形态
   * 由 preload 同步注入；读取失败时回退为 free，保证免费版本不被误锁。
   */
  static get mode(): LicenseMode {
    try {
      const mode = window.electron?.license?.mode;
      if (mode === 'free' || mode === 'paid') return mode;
    } catch (e) {
      console.error('Failed to read license mode:', e);
    }
    return 'free';
  }

  /** 是否为完全免费模式 */
  static get isFreeMode(): boolean {
    return LicenseService.mode === 'free';
  }

  /**
   * 检查当前授权状态
   * 通过 IPC 调用主进程的 license:check handler
   */
  static async checkLicense(): Promise<LicenseInfo> {
    try {
      if (window.electron && window.electron.license) {
        return await window.electron.license.check();
      }
    } catch (e) {
      console.error('Failed to check license via IPC:', e);
    }

    // 降级：IPC 不可用时按商业形态返回。
    // 免费模式放行；付费模式返回受限状态，避免异常时绕过授权。
    if (LicenseService.isFreeMode) {
      return {
        status: 'active',
        daysRemaining: 0,
        isPremium: true,
      };
    }

    return {
      status: 'expired',
      daysRemaining: 0,
      isPremium: false,
    };
  }

  /**
   * 提交激活码进行远程验证
   * 通过 IPC 调用主进程的 license:activate handler
   * 主进程会：格式校验 → 防重复激活 → 获取设备指纹 → 远程验证 → 写入本地凭证
   */
  static async activate(code: string): Promise<{ success: boolean; message: string }> {
    try {
      if (window.electron && window.electron.license) {
        return await window.electron.license.activate(code);
      }
    } catch (e) {
      console.error('Failed to activate via IPC:', e);
    }

    return { success: false, message: '系统接口不可用，请重启应用后重试' };
  }
}
