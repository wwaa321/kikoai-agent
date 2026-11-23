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
  <!-- 阶段3（T3-2）：接入阶段1通用模态样式包（modal-overlay + modal-card modal-sm） -->
  <!-- 免费模式：整个激活弹窗不渲染，内部统一拦截可覆盖全部调用点 -->
  <div v-if="modelValue && !userStore.isFreeMode" class="modal-overlay" @click.self="close">
    <div class="modal-card modal-sm activation-card">
      <button class="close-btn icon-btn" @click="close" title="关闭">×</button>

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
              class="form-input"
              placeholder="请输入您的激活码"
              :disabled="isActivating"
              @keyup.enter="handleActivate"
            />
            <button
              class="activate-btn btn-save"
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
/* ============================================================
   阶段3（T3-2）· 接入公共组件类：
   - 容器：全局 .modal-overlay / .modal-card.modal-sm
   - 关闭键：全局 .icon-btn（本地仅定位）
   - 输入：全局 .form-input · 主行动：全局 .btn-save
   - 状态徽章 / 提示文案颜色全部令牌化
     （旧紫/金硬编码 → --purple/--warn 语义族）
   ============================================================ */

/* 激活卡内容窄列 */
.activation-card {
  padding-bottom: 28px;
}

.close-btn {
  position: absolute;
  top: 10px;
  right: 10px;
  z-index: 1;
}

.header {
  text-align: center;
  margin-bottom: 24px;
}

.header h2 {
  margin: 0 0 8px 0;
  color: var(--text);
}

/* 状态徽章：暖纸语义色（active 金 warn / trial 紫 / expired 红 danger） */
.status-badge {
  display: inline-block;
  padding: 4px 12px;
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
  margin-bottom: 20px;
  font-size: var(--fs-md);
}

.input-group {
  display: flex;
  gap: 10px;
  margin-bottom: 16px;
}

/* 输入框在行内拉伸（基础描边/聚焦语言走全局 .form-input） */
.input-group .form-input {
  flex: 1;
}

.message {
  text-align: center;
  font-size: var(--fs-base);
  margin: 10px 0;
}

.message.success {
  color: var(--ok);
}

.message.error {
  color: var(--danger);
}

.purchase-link {
  text-align: center;
  font-size: var(--fs-base);
  color: var(--text-2);
  margin-top: 16px;
}

.purchase-link a {
  color: var(--accent);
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
