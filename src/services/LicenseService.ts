/**
 * LicenseService（渲染进程侧）
 * 
 * 职责：作为渲染进程与主进程之间的薄封装层，
 * 所有授权相关的数据库操作和网络请求均在主进程完成，
 * 本服务仅通过 IPC 调用主进程的 license handler。
 * 
 * 安全优势：
 * - 不再暴露 Supabase API Key 到渲染进程
 * - 激活码验证逻辑完全在主进程执行，无法被 DevTools 篡改
 * - 设备指纹在主进程获取，渲染进程无法伪造
 */

export interface LicenseInfo {
  status: 'trial' | 'active' | 'expired';
  daysRemaining: number;
  isPremium: boolean;
}

export class LicenseService {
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

    // 降级：IPC 不可用时返回试用状态，不阻断用户
    return {
      status: 'trial',
      daysRemaining: 30,
      isPremium: true,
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
