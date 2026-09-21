<script setup lang="ts">
import { ref, computed } from 'vue';
import { useUserStore } from '../store/user';

const userStore = useUserStore();
const activationCode = ref('');
const isActivating = ref(false);
const message = ref('');
const messageType = ref<'success' | 'error'>('success');

const handleActivate = async () => {
  if (!activationCode.value.trim()) return;
  
  isActivating.value = true;
  message.value = '';
  
  try {
    const result = await userStore.activate(activationCode.value.trim());
    message.value = result.message;
    messageType.value = result.success ? 'success' : 'error';
    
    if (result.success) {
      activationCode.value = '';
    }
  } catch (e) {
    message.value = '发生意外错误';
    messageType.value = 'error';
  } finally {
    isActivating.value = false;
  }
};

const statusText = computed(() => {
  if (userStore.licenseStatus === 'active') return '尊贵的高级版用户';
  if (userStore.licenseStatus === 'trial') return `试用版（剩余 ${userStore.daysRemaining} 天）`;
  return '试用期已结束';
});
</script>

<template>
  <div class="user-view">
    <div class="content-container">
      <div class="header">
        <h2>激活 KikoAI Agent</h2>
        <p class="status-badge" :class="userStore.licenseStatus">{{ statusText }}</p>
      </div>

      <div class="body">
        <div v-if="userStore.licenseStatus !== 'active'">
          <p class="description">
            获取激活码以解锁所有高级功能，包括 Agent 智能体、插件系统和记忆库。
          </p>
          
          <div class="input-group">
            <input 
              v-model="activationCode" 
              type="text" 
              placeholder="请输入您的激活码"
              :disabled="isActivating"
              @keyup.enter="handleActivate"
            />
            <button 
              class="activate-btn" 
              :disabled="isActivating || !activationCode"
              @click="handleActivate"
            >
              {{ isActivating ? '激活中...' : '立即激活' }}
            </button>
          </div>

          <p v-if="message" class="message" :class="messageType">{{ message }}</p>

          <div class="purchase-link">
            还没有激活码？
            <a href="http://www.moaono.com/ai-assistant" target="_blank">点击此处获取</a>
          </div>
        </div>
        
        <div v-else class="success-state">
          <div class="icon">👑</div>
          <p>您已经是高级用户，感谢您的支持！</p>
          <p class="sub-text">现在您可以尽情使用所有高级功能。</p>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.user-view {
  display: flex;
  justify-content: center;
  align-items: center;
  height: 100%;
  width: 100%;
  background: var(--bg);
  color: var(--text);
}

.content-container {
  width: 100%;
  max-width: 500px;
  padding: 40px;
  background: var(--panel);
  border-radius: var(--radius-xl);
  border: 1px solid var(--border-color);
  box-shadow: 0 4px 20px rgba(0, 0, 0, 0.2);
}

.header {
  text-align: center;
  margin-bottom: 32px;
}

.header h2 {
  margin: 0 0 12px 0;
  color: var(--text);
  font-size: var(--fs-2xl);
}

.status-badge {
  display: inline-block;
  padding: 6px 16px;
  border-radius: var(--radius-xl);
  font-size: var(--fs-md);
  font-weight: 500;
  background: var(--bg);
  color: var(--muted);
}

.status-badge.active {
  background: rgba(255, 215, 0, 0.15);
  color: var(--warning);
  border: 1px solid rgba(255, 215, 0, 0.3);
}

.status-badge.trial {
  background: rgba(143, 0, 255, 0.15);
  color: var(--neon-purple);
  border: 1px solid rgba(143, 0, 255, 0.3);
}

.status-badge.expired {
  background: rgba(255, 59, 48, 0.15);
  color: var(--error);
}

.description {
  color: var(--muted);
  text-align: center;
  margin-bottom: 24px;
  font-size: var(--fs-md);
  line-height: 1.5;
}

.input-group {
  display: flex;
  gap: 12px;
  margin-bottom: 20px;
}

input {
  flex: 1;
  padding: 12px 16px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-color);
  background: var(--bg);
  color: var(--text);
  outline: none;
  font-size: var(--fs-lg);
  transition: border-color 0.2s;
}

input:focus {
  border-color: var(--neon-purple);
}

.activate-btn {
  padding: 0 24px;
  border-radius: var(--radius-md);
  border: none;
  background: var(--neon-purple);
  color: white;
  font-weight: 600;
  cursor: pointer;
  transition: opacity 0.2s;
  font-size: var(--fs-md);
}

.activate-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.message {
  text-align: center;
  font-size: var(--fs-md);
  margin: 16px 0;
  padding: 8px;
  border-radius: var(--radius-md);
  background: rgba(0,0,0,0.1);
}

.message.success {
  color: #4cd964;
  background: rgba(76, 217, 100, 0.1);
}

.message.error {
  color: var(--error);
  background: rgba(255, 59, 48, 0.1);
}

.purchase-link {
  text-align: center;
  font-size: var(--fs-md);
  color: var(--muted);
  margin-top: 24px;
  padding-top: 20px;
  border-top: 1px solid var(--border-color);
}

.purchase-link a {
  color: var(--neon-purple);
  text-decoration: none;
  font-weight: 500;
  margin-left: 5px;
}

.purchase-link a:hover {
  text-decoration: underline;
}

.success-state {
  text-align: center;
  padding: 30px 0;
}

.success-state .icon {
  font-size: 64px;
  margin-bottom: 24px;
}

.success-state p {
  font-size: var(--fs-xl);
  margin: 0 0 8px 0;
  color: var(--text);
}

.success-state .sub-text {
  font-size: var(--fs-md);
  color: var(--muted);
}
</style>
