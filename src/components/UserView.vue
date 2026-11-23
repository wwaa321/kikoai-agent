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
  // 免费模式不展示试用/高级身份
  if (userStore.isFreeMode) return '免费版';
  if (userStore.licenseStatus === 'active') return '尊贵的高级版用户';
  if (userStore.licenseStatus === 'trial') return `试用版（剩余 ${userStore.daysRemaining} 天）`;
  return '试用期已结束';
});
</script>

<template>
  <div class="user-view">
    <!-- 阶段3（T3-2）：卡片底座走全局 .card（--panel/--border/--r-md/--shadow-1） -->
    <div class="content-container card">
      <div class="header">
        <h2>{{ userStore.isFreeMode ? 'KikoAI Agent' : '激活 KikoAI Agent' }}</h2>
        <p class="status-badge" :class="userStore.licenseStatus">{{ statusText }}</p>
      </div>

      <div class="body">
        <!-- 免费模式：入口虽已在侧栏隐藏，这里仍做防御性展示 -->
        <div v-if="userStore.isFreeMode" class="success-state">
          <div class="icon">✓</div>
          <p>当前为免费版</p>
          <p class="sub-text">全部功能已开放，无需激活。</p>
        </div>

        <div v-else-if="userStore.licenseStatus !== 'active'">
          <p class="description">
            获取激活码以解锁所有高级功能，包括 Agent 智能体、插件系统和记忆库。
          </p>

          <div class="input-group">
            <input
              v-model="activationCode"
              type="text"
              class="form-input"
              placeholder="请输入您的激活码"
              :disabled="isActivating"
              @keyup.enter="handleActivate"
            />
            <button
              class="activate-btn btn-primary"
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
/* ============================================================
   阶段3（T3-2）· 接入公共组件类：
   - 卡片底座：全局 .card · 主按钮：全局 .btn-primary
   - 输入：全局 .form-input
   - 旧紫/金硬编码 → --purple/--warn 语义令牌
   ============================================================ */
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

/* 状态徽章：暖纸语义色（与 ActivationModal 同语言） */
.status-badge {
  display: inline-block;
  padding: 6px 16px;
  border-radius: var(--radius-full);
  font-size: var(--fs-md);
  font-weight: 500;
  background: var(--panel-2);
  color: var(--text-2);
}

.status-badge.active {
  background: var(--warn-bg);
  color: var(--warn);
  border: 1px solid var(--warn-border);
}

.status-badge.trial {
  background: var(--neutral-soft);
  color: var(--purple);
}

.status-badge.expired {
  background: var(--danger-soft);
  color: var(--danger);
}

.description {
  color: var(--text-2);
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

/* 输入框在行内拉伸（基础语言走全局 .form-input） */
.input-group .form-input {
  flex: 1;
}

.message {
  text-align: center;
  font-size: var(--fs-md);
  margin: 16px 0;
  padding: 8px;
  border-radius: var(--r-sm);
}

.message.success {
  color: var(--ok);
  background: var(--ok-soft);
}

.message.error {
  color: var(--danger);
  background: var(--danger-soft);
}

.purchase-link {
  text-align: center;
  font-size: var(--fs-md);
  color: var(--text-2);
  margin-top: 24px;
  padding-top: 20px;
  border-top: 1px solid var(--border);
}

.purchase-link a {
  color: var(--accent);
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
  color: var(--text-2);
}
</style>
