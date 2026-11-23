import { defineStore } from 'pinia';
import { LicenseService } from '../services/LicenseService';
import { useToolboxStore } from '../toolbox/ToolboxStore';

export const useUserStore = defineStore('user', {
  state: () => ({
    /** 当前商业形态：驱动 UI 是否展示付费相关内容 */
    licenseMode: LicenseService.mode,
    // 免费模式直接视为已激活，避免首屏出现试用倒计时
    licenseStatus: (LicenseService.isFreeMode ? 'active' : 'trial') as 'trial' | 'active' | 'expired',
    daysRemaining: LicenseService.isFreeMode ? 0 : 30,
    isPremium: true,
    isLoading: true
  }),

  getters: {
    /** 免费模式：隐藏激活入口与付费身份展示 */
    isFreeMode: (state): boolean => state.licenseMode === 'free',
  },

  actions: {
    async checkStatus() {
      this.isLoading = true;
      try {
        const info = await LicenseService.checkLicense();
        const wasPremium = this.isPremium;
        this.licenseStatus = info.status;
        this.daysRemaining = info.daysRemaining;
        this.isPremium = info.isPremium;

        if (wasPremium && !this.isPremium) {
          const toolbox = useToolboxStore();
          await toolbox.disablePremiumTools();
        }
      } catch (e) {
        console.error('Failed to check license status', e);
      } finally {
        this.isLoading = false;
      }
    },

    async activate(code: string): Promise<{ success: boolean; message: string }> {
      const result = await LicenseService.activate(code);
      if (result.success) {
        await this.checkStatus();
      }
      return result;
    }
  }
});
