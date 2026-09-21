<script setup lang="ts">
/**
 * 视觉识别配置页
 *
 * 启用视觉识别工具后，侧边栏点击「视觉识别」进入此页面。
 * 用户配置专用视觉模型的服务端点、API Key、模型 ID 等信息，
 * Agent 模式下通过 vision_analyze 工具调用此模型识别图片内容。
 */

import { ref, computed, onMounted, onBeforeUnmount, toRaw } from 'vue';

interface VisionConfig {
  service_url: string;
  api_key: string;
  model_id: string;
  detail: string;
  max_image_size: number;
}

const config = ref<VisionConfig>({
  service_url: '',
  api_key: '',
  model_id: '',
  detail: 'auto',
  max_image_size: 5242880,
});

const loading = ref(false);
const saving = ref(false);
const testing = ref(false);
const testResult = ref<{ success: boolean; reply?: string; error?: string } | null>(null);
const message = ref<{ type: 'success' | 'error'; text: string } | null>(null);
// 消息提示自动消失定时器句柄，组件卸载时需清理
let messageTimer: ReturnType<typeof setTimeout> | null = null;

// 常用视觉模型预设
const PRESET_MODELS = [
  { label: 'OpenAI GPT-4o', service_url: 'https://api.openai.com/v1', model_id: 'gpt-4o' },
  {
    label: '通义千问 (DashScope)',
    service_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    // 通义千问视觉模型为 qwen-vl-* 系列（qwen3.7-plus 等为纯文本模型，不支持 image_url）；
    // model_id 取自阿里云百炼 OpenAI Vision 兼容文档示例（2026-06-25 更新）
    model_id: 'qwen3-vl-plus',
  },
  {
    label: '智谱 GLM-4.6V',
    service_url: 'https://open.bigmodel.cn/api/paas/v4/',
    model_id: 'glm-4.6v-flash',
  },
];

// 表单中以 MB 为单位展示，保存时转换为字节
const maxImageSizeMB = computed({
  get: () => config.value.max_image_size / (1024 * 1024),
  set: (val: number) => {
    config.value.max_image_size = Math.round(val * 1024 * 1024);
  },
});

onMounted(loadConfig);

async function loadConfig() {
  loading.value = true;
  try {
    const result = await window.electron.vision.getConfig();
    // 后端 IPC 返回 { success, config }（见 vision-agent-tools.ts vision:get-config）
    if (result.success && result.config) {
      config.value = {
        service_url: result.config.service_url || '',
        api_key: result.config.api_key || '',
        model_id: result.config.model_id || '',
        detail: result.config.detail || 'auto',
        max_image_size: result.config.max_image_size || 5242880,
      };
    }
  } catch (err: any) {
    showMessage('error', '加载配置失败: ' + err.message);
  } finally {
    loading.value = false;
  }
}

async function saveConfig() {
  saving.value = true;
  try {
    // toRaw: 去除 Vue 响应式 Proxy 包装，否则 IPC 结构化克隆会失败
    const result = await window.electron.vision.saveConfig(toRaw(config.value));
    if (result.success) {
      showMessage('success', '配置保存成功');
    } else {
      showMessage('error', '保存失败: ' + result.error);
    }
  } catch (err: any) {
    showMessage('error', '保存失败: ' + err.message);
  } finally {
    saving.value = false;
  }
}

async function testConnection() {
  testing.value = true;
  testResult.value = null;
  try {
    // toRaw: 去除 Vue 响应式 Proxy 包装，否则 IPC 结构化克隆会失败
    const result = await window.electron.vision.testConnection(toRaw(config.value));
    testResult.value = result;
  } catch (err: any) {
    testResult.value = { success: false, error: err.message };
  } finally {
    testing.value = false;
  }
}

function applyPreset(preset: (typeof PRESET_MODELS)[0]) {
  config.value.service_url = preset.service_url;
  config.value.model_id = preset.model_id;
}

function showMessage(type: 'success' | 'error', text: string) {
  // 清理上一个定时器，防止快速连续调用时定时器叠加
  if (messageTimer) {
    clearTimeout(messageTimer);
    messageTimer = null;
  }
  message.value = { type, text };
  messageTimer = setTimeout(() => {
    message.value = null;
    messageTimer = null;
  }, 3000);
}

// 组件卸载时清理定时器，防止操作已销毁的 ref
onBeforeUnmount(() => {
  if (messageTimer) {
    clearTimeout(messageTimer);
    messageTimer = null;
  }
});
</script>

<template>
  <div class="vision-config">
    <div class="config-header">
      <h2>视觉识别配置</h2>
      <p class="hint">
        配置专用视觉模型，Agent 将通过此模型识别图片内容。独立于主对话模型。
      </p>
    </div>

    <div v-if="loading" class="loading">加载中...</div>

    <template v-else>
      <!-- 常用预设 -->
      <div class="preset-section">
        <label class="section-label">常用预设</label>
        <div class="preset-buttons">
          <button
            v-for="preset in PRESET_MODELS"
            :key="preset.label"
            class="preset-btn"
            @click="applyPreset(preset)"
          >
            {{ preset.label }}
          </button>
        </div>
      </div>

      <!-- 配置表单 -->
      <div class="form-section">
        <div class="form-row">
          <label>服务端点 (Base URL)</label>
          <input
            v-model="config.service_url"
            placeholder="https://api.openai.com/v1"
            class="input"
          />
          <span class="field-hint">OpenAI 兼容端点</span>
        </div>

        <div class="form-row">
          <label>API Key</label>
          <input
            v-model="config.api_key"
            type="password"
            placeholder="sk-..."
            class="input"
          />
          <span class="field-hint">已加密存储，留空保留原值</span>
        </div>

        <div class="form-row">
          <label>视觉模型 ID</label>
          <input
            v-model="config.model_id"
            placeholder="gpt-4o / qwen3-vl-plus / glm-4.6v-flash"
            class="input"
          />
        </div>

        <div class="form-row">
          <label>Detail 参数</label>
          <div class="radio-group">
            <label><input type="radio" v-model="config.detail" value="low" /> low</label>
            <label><input type="radio" v-model="config.detail" value="high" /> high</label>
            <label><input type="radio" v-model="config.detail" value="auto" /> auto</label>
          </div>
          <span class="field-hint">low 速度快但精度低，high 精度高但消耗大</span>
        </div>

        <div class="form-row">
          <label>单张图片体积上限 (MB)</label>
          <input
            v-model.number="maxImageSizeMB"
            type="number"
            min="1"
            max="20"
            class="input input-narrow"
          />
        </div>
      </div>

      <!-- 操作按钮 -->
      <div class="actions">
        <button class="btn btn-test" :disabled="testing" @click="testConnection">
          {{ testing ? '测试中...' : '测试连接' }}
        </button>
        <button class="btn btn-save" :disabled="saving" @click="saveConfig">
          {{ saving ? '保存中...' : '保存配置' }}
        </button>
      </div>

      <!-- 测试结果 -->
      <div
        v-if="testResult"
        class="test-result"
        :class="{ success: testResult.success, error: !testResult.success }"
      >
        <strong>{{ testResult.success ? '✓ 连接成功' : '✗ 连接失败' }}</strong>
        <p v-if="testResult.success">模型响应: {{ testResult.reply }}</p>
        <p v-else>错误: {{ testResult.error }}</p>
      </div>
    </template>

    <!-- 消息提示 -->
    <div v-if="message" class="message" :class="message.type">{{ message.text }}</div>
  </div>
</template>

<style scoped>
.vision-config {
  /* 顶部避让绝对定位的 TitleBar（36px）+ 12px 呼吸空间，详见 design-system.md 3.1 节 */
  padding: var(--space-12) var(--space-6) var(--space-6);
  max-width: 640px;
}

.config-header {
  margin-bottom: var(--space-6);
}

.config-header h2 {
  margin: 0 0 var(--space-2) 0;
  font-size: var(--fs-xl);
  font-weight: 600;
  color: var(--text);
}

.config-header .hint {
  margin: 0;
  font-size: var(--fs-base);
  color: var(--muted);
  line-height: 1.5;
}

.loading {
  padding: var(--space-10);
  text-align: center;
  color: var(--muted);
}

.preset-section {
  margin-bottom: var(--space-6);
}

.section-label {
  display: block;
  margin-bottom: var(--space-2);
  font-size: var(--fs-base);
  font-weight: 500;
  color: var(--muted);
}

.preset-buttons {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.preset-btn {
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--card-border);
  border-radius: var(--radius-md);
  background: var(--panel);
  color: var(--text);
  font-size: var(--fs-sm);
  cursor: pointer;
  transition: all 0.15s;
}

.preset-btn:hover {
  border-color: var(--accent);
  color: var(--accent);
  background: var(--accent-bg);
}

.form-section {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  margin-bottom: var(--space-6);
}

.form-row {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.form-row label {
  font-size: var(--fs-base);
  font-weight: 500;
  color: var(--text);
}

.input {
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--card-border);
  border-radius: var(--radius-md);
  font-size: var(--fs-base);
  color: var(--text);
  background: var(--bg);
  transition: border-color 0.15s;
}

.input:focus {
  outline: none;
  border-color: var(--accent);
}

/* 120px 为宽度上限，非间距令牌场景，按设计系统 7.2 例外豁免 */
.input-narrow {
  max-width: 120px;
}

.field-hint {
  font-size: var(--fs-sm);
  color: var(--muted);
}

.radio-group {
  display: flex;
  gap: var(--space-4);
}

.radio-group label {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  font-size: var(--fs-base);
  font-weight: normal;
  cursor: pointer;
  user-select: none;
}

.actions {
  display: flex;
  gap: var(--space-3);
  margin-bottom: var(--space-4);
}

.btn {
  padding: var(--space-2) var(--space-5);
  border-radius: var(--radius-md);
  font-size: var(--fs-base);
  font-weight: 500;
  cursor: pointer;
  transition: all 0.15s;
  border: 1px solid transparent;
}

.btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.btn-test {
  background: var(--panel);
  border-color: var(--card-border);
  color: var(--text);
}

.btn-test:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}

.btn-save {
  background: var(--accent);
  /* 反色文字：用主背景色，暗色下深字、亮色下浅字，自适应主题 */
  color: var(--bg);
}

.btn-save:hover:not(:disabled) {
  background: var(--accent-hover);
}

.test-result {
  padding: var(--space-3) var(--space-4);
  border-radius: var(--radius-md);
  font-size: var(--fs-base);
  margin-bottom: var(--space-4);
}

.test-result.success {
  background: var(--success-bg);
  border: 1px solid var(--success-border);
  color: var(--success-text);
}

.test-result.error {
  background: var(--error-bg);
  border: 1px solid var(--error-border);
  color: var(--error-text);
}

.test-result p {
  margin: var(--space-1) 0 0 0;
}

.message {
  position: fixed;
  bottom: var(--space-6);
  right: var(--space-6);
  padding: var(--space-3) var(--space-4);
  border-radius: var(--radius-md);
  font-size: var(--fs-base);
  z-index: var(--z-modal);
  animation: slideIn 0.2s ease-out;
}

.message.success {
  background: var(--success);
  color: var(--bg);
}

.message.error {
  background: var(--error);
  color: var(--bg);
}

@keyframes slideIn {
  from {
    transform: translateX(100%);
    opacity: 0;
  }
  to {
    transform: translateX(0);
    opacity: 1;
  }
}
</style>
