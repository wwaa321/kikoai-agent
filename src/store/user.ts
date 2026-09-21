import { defineStore } from 'pinia';
import { LicenseService } from '../services/LicenseService';
import { useToolboxStore } from '../toolbox/ToolboxStore';

export const useUserStore = defineStore('user', {
  state: () => ({
    licenseStatus: 'trial' as 'trial' | 'active' | 'expired',
    daysRemaining: 30,
    isPremium: true,
    isLoading: true
  }),
  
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
