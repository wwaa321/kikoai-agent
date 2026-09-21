<script setup lang="ts">
import { ref, computed, onBeforeUnmount } from 'vue';
import { useUserStore } from '../store/user';

const props = defineProps<{
  modelValue: boolean;
}>();

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void;
}>();

const userStore = useUserStore();
const activationCode = ref('');
const isActivating = ref(false);
const message = ref('');
const messageType = ref<'success' | 'error'>('success');
// 激活成功后自动关闭的定时器句柄，组件卸载/手动关闭时需清理
let closeTimer: ReturnType<typeof setTimeout> | null = null;

const close = () => {
  // 清理待执行的自动关闭定时器，防止重复触发
  if (closeTimer) {
    clearTimeout(closeTimer);
    closeTimer = null;
  }
  emit('update:modelValue', false);
  message.value = '';
  activationCode.value = '';
};

// 组件卸载时清理定时器，防止操作已销毁的 ref
onBeforeUnmount(() => {
  if (closeTimer) {
    clearTimeout(closeTimer);
    closeTimer = null;
  }
});

const handleActivate = async () => {
  if (!activationCode.value.trim()) return;
  
  isActivating.value = true;
  message.value = '';
  
  try {
    const result = await userStore.activate(activationCode.value.trim());
    message.value = result.message;
    messageType.value = result.success ? 'success' : 'error';
    
    if (result.success) {
      closeTimer = setTimeout(() => {
        close();
      }, 2000);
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
  <div v-if="modelValue" class="modal-overlay" @click.self="close">
    <div class="modal-content">
      <button class="close-btn" @click="close">×</button>
      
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
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.modal-overlay {
  position: fixed;
  top: 0;
  left: 0;
  width: 100vw;
  height: 100vh;
  background: rgba(0, 0, 0, 0.6);
  backdrop-filter: blur(4px);
  display: flex;
  justify-content: center;
  align-items: center;
  z-index: var(--z-modal);
}

.modal-content {
  background: var(--bg);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-lg);
  width: 450px;
  max-width: 90%;
  padding: 24px;
  position: relative;
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.5);
}

.close-btn {
  position: absolute;
  top: 12px;
  right: 12px;
  background: none;
  border: none;
  color: var(--muted);
  font-size: var(--fs-2xl);
  cursor: pointer;
}

.header {
  text-align: center;
  margin-bottom: 24px;
}

.header h2 {
  margin: 0 0 8px 0;
  color: var(--text);
}

.status-badge {
  display: inline-block;
  padding: 4px 12px;
  border-radius: var(--radius-xl);
  font-size: var(--fs-md);
  font-weight: 500;
  background: var(--panel);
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
  margin-bottom: 20px;
  font-size: var(--fs-md);
}

.input-group {
  display: flex;
  gap: 10px;
  margin-bottom: 16px;
}

input {
  flex: 1;
  padding: 10px 12px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-color);
  background: var(--panel);
  color: var(--text);
  outline: none;
}

input:focus {
  border-color: var(--neon-purple);
}

.activate-btn {
  padding: 0 20px;
  border-radius: var(--radius-md);
  border: none;
  background: var(--neon-purple);
  color: white;
  font-weight: 600;
  cursor: pointer;
  transition: opacity 0.2s;
}

.activate-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.message {
  text-align: center;
  font-size: var(--fs-base);
  margin: 10px 0;
}

.message.success {
  color: #4cd964;
}

.message.error {
  color: var(--error);
}

.purchase-link {
  text-align: center;
  font-size: var(--fs-base);
  color: var(--muted);
  margin-top: 16px;
}

.purchase-link a {
  color: var(--neon-purple);
  text-decoration: none;
}

.purchase-link a:hover {
  text-decoration: underline;
}

.success-state {
  text-align: center;
  padding: 20px 0;
}

.success-state .icon {
  font-size: 48px;
  margin-bottom: 16px;
}
</style>
