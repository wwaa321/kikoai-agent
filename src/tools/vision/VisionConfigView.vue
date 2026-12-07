<script setup lang="ts">
/**
 * 视觉识别配置页
 *
 * 启用视觉识别工具后，侧边栏点击「视觉识别」进入此页面。
 * 用户配置专用视觉模型的服务端点、API Key、模型 ID 等信息，
 * Agent 模式下通过 vision_analyze 工具调用此模型识别图片内容。
 *
 * 隐喻：取景通道卡 / 试拍回执（Vision Channel）
 * - 整页只有一条通道：卡头答「这是哪条通道、通没通」，卡身五行参数，
 *   卡脚「测试连接 / 保存配置」，页脚撕线收尾。
 * - 试拍结果不塞进表单：单独出一张回执（邮戳章 + 模型原话）。
 * - 配置页保持朴素，装饰只出现在卡头与卡脚。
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
// 试拍发生时刻（仅用于回执抬头展示，不落库）
const testedAt = ref('');
// 密钥显隐（前端展示态，不参与保存）
const apiKeyVisible = ref(false);
// 最后保存时间：来自 getConfig 返回行的 updated_at，未保存过则为空
const updatedAt = ref('');

const message = ref<{ type: 'success' | 'error'; text: string } | null>(null);
// 消息提示自动消失定时器句柄，组件卸载时需清理
let messageTimer: ReturnType<typeof setTimeout> | null = null;

// 常用视觉模型预设（只填端点与模型，不碰密钥）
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

const DETAIL_OPTIONS = [
  { value: 'low', desc: '低分辨率 · 更快更省' },
  { value: 'auto', desc: '由服务商默认决定' },
  { value: 'high', desc: '高分辨率 · 更细更贵' },
] as const;

// 表单中以 MB 为单位展示，保存时转换为字节
const maxImageSizeMB = computed({
  get: () => config.value.max_image_size / (1024 * 1024),
  set: (val: number) => {
    config.value.max_image_size = Math.round(val * 1024 * 1024);
  },
});

// 字节换算展示（纯展示，帮助用户确认实际存的是字节）
const maxImageSizeBytesText = computed(
  () => '= ' + Math.round(config.value.max_image_size || 0).toLocaleString('en-US') + ' B'
);

// 卡头状态点：由三项是否齐全推导，不是新增字段
const isConfigured = computed(
  () =>
    !!(config.value.service_url.trim() && config.value.api_key.trim() && config.value.model_id.trim())
);

// 命中哪个预设：按端点 + 模型完全一致判断，避免额外维护选中态
const activePresetLabel = computed(
  () =>
    PRESET_MODELS.find(
      (p) =>
        p.service_url === config.value.service_url.trim() && p.model_id === config.value.model_id.trim()
    )?.label ?? ''
);

// 试拍回执里的端点主机名（解析失败时降级为占位符，不抛错）
const endpointHost = computed(() => {
  try {
    return new URL(config.value.service_url).hostname || '—';
  } catch {
    return '—';
  }
});

// 页脚更新时间：ISO → YYYY/MM/DD HH:mm，空值显示破折号
const updatedAtText = computed(() => (updatedAt.value ? 'UPDATED · ' + formatDateTime(updatedAt.value) : 'UPDATED · —'));

/** ISO 时间转本地 YYYY/MM/DD HH:mm */
function formatDateTime(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  } catch {
    return iso;
  }
}

/** 回执抬头时刻：MM/DD HH:mm:ss */
function nowStamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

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
      // updated_at 由 getMaskedVisionConfig 的 {...row} 带出，用于页脚展示
      updatedAt.value = result.config.updated_at || '';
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
      // 保存成功后本地刷新页脚时间，与服务端 updated_at 语义一致
      updatedAt.value = new Date().toISOString();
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
    testedAt.value = nowStamp();
  } catch (err: any) {
    testResult.value = { success: false, error: err.message };
    testedAt.value = nowStamp();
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
    <!-- 页头：字标 + 标题 + 右侧通道编号（固定，不随内容滚动；内层与 760px 主体列对齐） -->
    <header class="vision-topbar">
      <div class="topbar-inner">
        <div class="vision-brand">
          <span class="brand-label">VISION CHANNEL</span>
          <h2>视觉识别</h2>
        </div>
        <span class="vision-head-meta">CHANNEL <b>VC-01</b> · 单通道</span>
      </div>
    </header>

    <!-- 主体滚动区：760px 窄列居中 -->
    <div class="vision-scroll">
      <div class="vision-page">
        <p class="page-sub">
          Agent 在对话里收到图片时，把图交给这条通道识别。它<em>独立于主对话模型</em>——换对话模型，也不会换掉这只「眼睛」。
        </p>

        <div v-if="loading" class="vision-loading">加载中...</div>

        <template v-else>
          <!-- 预设模板 -->
          <div class="vision-presets">
            <span class="presets-label">预设模板</span>
            <div class="preset-list">
              <button
                v-for="preset in PRESET_MODELS"
                :key="preset.label"
                class="preset"
                :class="{ active: activePresetLabel === preset.label }"
                @click="applyPreset(preset)"
              >
                <b>{{ preset.label }}</b>
                <span>{{ preset.model_id }}</span>
              </button>
            </div>
          </div>

          <!-- 首次接入提示：三项未齐时出现 -->
          <div v-if="!isConfigured" class="vision-empty-note">
            <i></i>
            <span>还没有配置完整。选一个预设模板、填入 API Key，再点「测试连接」确认这条通道真的通。</span>
          </div>

          <!-- 通道卡 -->
          <section class="vision-card">
            <div class="vision-card-head">
              <div class="vision-plate">
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                  stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12Z" />
                  <circle cx="12" cy="12" r="2.6" />
                </svg>
              </div>
              <div class="head-text">
                <span class="card-kicker">OpenAI Compatible · Vision</span>
                <h3>专用视觉通道</h3>
              </div>
              <span class="vision-state" :class="{ off: !isConfigured }">
                <i></i>
                <span>{{ isConfigured ? '已配置' : '未配置' }}</span>
              </span>
            </div>

            <div class="vision-form">
              <!-- 服务端点 -->
              <div class="form-row">
                <label class="row-label">服务端点<em>Base url</em></label>
                <div class="row-ctrl">
                  <input
                    v-model="config.service_url"
                    class="form-input vision-input"
                    placeholder="https://api.openai.com/v1"
                  />
                  <p class="row-hint">OpenAI 兼容端点</p>
                </div>
              </div>

              <!-- API Key -->
              <div class="form-row">
                <label class="row-label">API Key<em>Secret</em></label>
                <div class="row-ctrl">
                  <div class="input-wrap">
                    <input
                      v-model="config.api_key"
                      class="form-input vision-input"
                      :type="apiKeyVisible ? 'text' : 'password'"
                      placeholder="sk-..."
                    />
                    <button
                      class="icon-btn key-eye"
                      type="button"
                      :title="apiKeyVisible ? '隐藏密钥' : '显示密钥'"
                      :aria-label="apiKeyVisible ? '隐藏密钥' : '显示密钥'"
                      @click="apiKeyVisible = !apiKeyVisible"
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                        stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12Z" />
                        <circle cx="12" cy="12" r="2.6" />
                        <line v-if="!apiKeyVisible" x1="4" y1="20" x2="20" y2="4" />
                      </svg>
                    </button>
                  </div>
                  <p class="row-hint">已加密存储；留空或保持掩码，保存时保留原值</p>
                </div>
              </div>

              <!-- 视觉模型 ID -->
              <div class="form-row">
                <label class="row-label">视觉模型 ID<em>Model</em></label>
                <div class="row-ctrl">
                  <input
                    v-model="config.model_id"
                    class="form-input vision-input"
                    placeholder="gpt-4o / qwen3-vl-plus / glm-4.6v-flash"
                  />
                  <p class="row-hint">必须选服务商支持图片输入（image_url）的视觉模型</p>
                </div>
              </div>

              <!-- Detail 三档取样 -->
              <div class="form-row">
                <label class="row-label">Detail 参数<em>Sampling</em></label>
                <div class="row-ctrl">
                  <div class="vision-detail" role="radiogroup" aria-label="Detail 参数">
                    <button
                      v-for="opt in DETAIL_OPTIONS"
                      :key="opt.value"
                      type="button"
                      role="radio"
                      :aria-checked="config.detail === opt.value"
                      :class="{ active: config.detail === opt.value }"
                      @click="config.detail = opt.value"
                    >
                      <b>{{ opt.value }}</b>
                      <span>{{ opt.desc }}</span>
                    </button>
                  </div>
                  <p class="row-hint">珍惜上下文时用 low；读小字、看细节用 high</p>
                </div>
              </div>

              <!-- 体积上限 -->
              <div class="form-row">
                <label class="row-label">单张体积上限<em>Max size</em></label>
                <div class="row-ctrl">
                  <div class="size-row">
                    <input
                      v-model.number="maxImageSizeMB"
                      class="form-input vision-input size-input"
                      type="number"
                      min="1"
                      max="20"
                    />
                    <span class="size-unit">MB</span>
                    <span class="size-conv">{{ maxImageSizeBytesText }}</span>
                  </div>
                  <p class="row-hint">默认 5 MB，可填 1–20</p>
                </div>
              </div>
            </div>

            <div class="vision-card-actions">
              <span class="save-note">保存后立即生效，无需重启 Agent</span>
              <div class="card-actions">
                <button class="chip" :disabled="testing" @click="testConnection">
                  {{ testing ? '测试中...' : '测试连接' }}
                </button>
                <button class="btn-primary" :disabled="saving" @click="saveConfig">
                  {{ saving ? '保存中...' : '保存配置' }}
                </button>
              </div>
            </div>

            <div class="perf-divider vision-card-foot">
              <span>End of channel</span>
              <span>{{ updatedAtText }}</span>
            </div>
          </section>

          <!-- 试拍回执：成功 -->
          <section v-if="testResult && testResult.success" class="vision-receipt">
            <div class="receipt-head">
              <span>试拍回执 · Test shot</span>
              <span>{{ testedAt }}</span>
            </div>
            <div class="receipt-body">
              <span class="vision-stamp ok"><i></i>通道连通</span>
              <p class="receipt-reply">{{ testResult.reply }}</p>
              <div class="receipt-meta">
                <div><dt>测试图</dt><dd>32 × 32 PNG</dd></div>
                <div><dt>模型</dt><dd>{{ config.model_id || '—' }}</dd></div>
                <div><dt>端点</dt><dd>{{ endpointHost }}</dd></div>
              </div>
              <p class="receipt-note">回执只是验证通道可用，不会写入配置；识别结果会随 Agent 的回答一起出现。</p>
            </div>
          </section>

          <!-- 试拍回执：失败 -->
          <section v-if="testResult && !testResult.success" class="vision-receipt">
            <div class="receipt-head">
              <span>试拍回执 · Test shot</span>
              <span>{{ testedAt }}</span>
            </div>
            <div class="receipt-body">
              <span class="vision-stamp fail"><i></i>未能连通</span>
              <div class="receipt-error">{{ testResult.error }}</div>
              <p class="receipt-note">
                常见原因：密钥不对或已过期、端点少了 <code>/v1</code>、模型名不是视觉模型。改完可再试一次。
              </p>
            </div>
          </section>

          <!-- 使用规则 -->
          <section class="vision-rules">
            <div class="rules-head">使用规则 · How it works</div>
            <div class="rule">
              <b>触发时机</b>
              <span>消息里出现 <code>[Image: image_id, 文件名]</code> 占位符时，Agent 才会调用 <code>vision_analyze</code> 识别，不会主动扫描本地图片。</span>
            </div>
            <div class="rule">
              <b>与主模型无关</b>
              <span>识别固定走本页配置的模型；主对话模型怎么换，这条通道都不受影响。</span>
            </div>
            <div class="rule">
              <b>图片不落盘</b>
              <span>图片发送前进入主进程内存缓存，该轮流式回答结束后即清理。</span>
            </div>
          </section>
        </template>
      </div>
    </div>

    <!-- 消息提示 -->
    <div v-if="message" class="message" :class="message.type">{{ message.text }}</div>
  </div>
</template>

<style scoped>
/* 布局骨架：顶部 38px 让位浮层 TitleBar，左右留白由 App main-content 的 28px 提供；
   页头固定、主体独立滚动 */
.vision-config {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding-top: 38px;
}

/* 页头：字标 + 标题竖排，右侧通道编号；内层与主体同列宽 */
.vision-topbar {
  flex-shrink: 0;
  padding: 18px 0 14px;
  border-bottom: 1px solid var(--border);
}

.topbar-inner {
  max-width: 760px;
  margin: 0 auto;
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 20px;
}

.vision-brand {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.brand-label {
  font-family: var(--mono);
  font-size: var(--fs-xs);
  letter-spacing: 1.5px;
  text-transform: uppercase;
  color: var(--text-3);
}

.vision-brand h2 {
  margin: 0;
  font-size: var(--fs-xl);
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text);
}

/* 右侧 mono 元信息：不换行，窄屏时允许被挤出（主体更优先） */
.vision-head-meta {
  font-family: var(--mono);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.04em;
  color: var(--text-3);
  white-space: nowrap;
}

.vision-head-meta b {
  color: var(--text-2);
  font-weight: 500;
}

/* 滚动容器：gutter 固定，避免内容变化导致横向跳动 */
.vision-scroll {
  flex: 1;
  overflow-y: auto;
  scrollbar-gutter: stable;
}

.vision-page {
  max-width: 760px;
  margin: 0 auto;
  padding-bottom: var(--space-8);
}

.page-sub {
  margin: 12px 0 0;
  max-width: 640px;
  font-size: 12.5px;
  line-height: 1.75;
  color: var(--text-3);
}

/* 关键词用 mono 浅底标出，避免加粗正文破坏阅读节奏 */
.page-sub em {
  font-family: var(--mono);
  font-style: normal;
  font-size: 11.5px;
  color: var(--text-2);
  padding: 0 3px;
  border-radius: 3px;
  background: var(--chip-bg);
}

.vision-loading {
  padding: var(--space-10);
  text-align: center;
  color: var(--text-3);
  font-size: var(--fs-base);
}

/* ============ 预设模板 ============ */
.vision-presets {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 16px 0 14px;
}

.presets-label {
  flex: none;
  font-family: var(--mono);
  font-size: var(--fs-xs);
  letter-spacing: 1.4px;
  text-transform: uppercase;
  color: var(--text-3);
}

.preset-list {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.preset {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 6px 11px 7px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel);
  text-align: left;
  transition: border-color 0.12s, background 0.12s;
}

.preset b {
  font-size: var(--fs-sm);
  font-weight: 500;
  color: var(--text);
}

.preset span {
  font-family: var(--mono);
  font-size: var(--fs-xs);
  letter-spacing: 0.02em;
  color: var(--text-3);
}

.preset:hover {
  border-color: var(--text-3);
}

/* 选中态用中性加深而非强调色，把强调色留给「保存配置」 */
.preset.active {
  border-color: color-mix(in srgb, var(--text) 26%, var(--border));
  background: var(--panel-2);
}

.preset.active span {
  color: var(--text-2);
}

/* 首次接入提示：虚线框，暗示「待填」 */
.vision-empty-note {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-bottom: 12px;
  padding: 9px 12px;
  border: 1px dashed var(--border);
  border-radius: 8px;
  background: var(--panel-2);
  font-size: 11.5px;
  line-height: 1.65;
  color: var(--text-3);
}

.vision-empty-note i {
  flex: none;
  width: 6px;
  height: 6px;
  margin-top: 6px;
  border-radius: 50%;
  border: 1px solid var(--text-3);
}

/* ============ 通道卡 ============ */
.vision-card {
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  background: var(--panel);
  box-shadow: var(--shadow-1);
  overflow: hidden;
}

.vision-card-head {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 13px 16px;
  border-bottom: 1px solid var(--border-soft);
  background: var(--panel-2);
}

/* 点阵图标牌：点阵底纹 + 顶部内高光（材质基元） */
.vision-plate {
  position: relative;
  flex: none;
  width: 38px;
  height: 38px;
  display: grid;
  place-items: center;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--panel);
  color: var(--text-2);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.55);
}

:root[data-theme='dark'] .vision-plate {
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06);
}

.vision-plate::before {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  background-image: radial-gradient(currentColor 1px, transparent 1px);
  background-size: 4px 4px;
  opacity: 0.18;
  pointer-events: none;
}

.vision-plate svg {
  position: relative;
}

.head-text {
  flex: 1;
  min-width: 0;
}

.card-kicker {
  display: block;
  font-family: var(--mono);
  font-size: var(--fs-xs);
  letter-spacing: 1.4px;
  text-transform: uppercase;
  color: var(--text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.head-text h3 {
  margin: 3px 0 0;
  font-size: 14.5px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text);
}

/* 状态签：绿点已配置 / 灰点未配置（由三项推导，不是新字段） */
.vision-state {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: none;
  height: 21px;
  padding: 0 8px;
  border: 1px solid var(--border);
  border-radius: 99px;
  background: var(--panel);
  font-family: var(--mono);
  font-size: 10.5px;
  letter-spacing: 0.04em;
  color: var(--text-2);
  white-space: nowrap;
}

.vision-state i {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--ok);
}

.vision-state.off i {
  background: var(--text-3);
}

/* 表单区：左标签列 + 右控件列 */
.vision-form {
  padding: 4px 16px 14px;
}

.form-row {
  display: flex;
  gap: 16px;
  padding: 10px 0;
}

.form-row + .form-row {
  border-top: 1px dashed var(--border-soft);
}

.row-label {
  flex: 0 0 132px;
  padding-top: 7px;
  font-size: 12.5px;
  line-height: 1.4;
  color: var(--text-2);
}

.row-label em {
  display: block;
  margin-top: 2px;
  font-family: var(--mono);
  font-style: normal;
  font-size: var(--fs-xs);
  letter-spacing: 1px;
  text-transform: uppercase;
  color: var(--text-3);
}

.row-ctrl {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.row-hint {
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--text-3);
}

/* 输入框：全局 .form-input 体积偏大，这里压到 32px 并改等宽字体（数值/地址要好读） */
.vision-input {
  height: 32px;
  padding: 0 10px;
  border-radius: 7px;
  font-family: var(--mono);
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
}

.vision-input::placeholder {
  font-family: var(--sans);
}

.input-wrap {
  position: relative;
  display: flex;
  align-items: center;
}

.input-wrap .vision-input {
  padding-right: 36px;
}

.key-eye {
  position: absolute;
  right: 4px;
  width: 26px;
  height: 26px;
}

/* detail 三档取样刻度 */
.vision-detail {
  display: flex;
  gap: 6px;
}

.vision-detail button {
  flex: 1 1 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 1px;
  padding: 6px 10px 7px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel);
  text-align: left;
  transition: border-color 0.12s, background 0.12s;
}

.vision-detail b {
  font-family: var(--mono);
  font-size: 11.5px;
  font-weight: 500;
  letter-spacing: 0.04em;
  color: var(--text-2);
}

.vision-detail span {
  font-size: 10.5px;
  line-height: 1.4;
  color: var(--text-3);
}

.vision-detail button:hover {
  border-color: var(--text-3);
}

.vision-detail button.active {
  border-color: color-mix(in srgb, var(--accent) 46%, var(--border));
  background: var(--accent-soft);
}

.vision-detail button.active b {
  color: var(--accent);
}

/* 体积上限：数字 + 单位 + 字节换算 */
.size-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.size-input {
  width: 78px;
  text-align: right;
}

.size-unit {
  font-size: var(--fs-sm);
  color: var(--text-2);
}

.size-conv {
  font-family: var(--mono);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.02em;
  color: var(--text-3);
}

/* 卡脚：左侧说明 + 右侧动作 */
.vision-card-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 11px 16px;
  border-top: 1px solid var(--border-soft);
  background: var(--panel-2);
}

.save-note {
  font-size: 11px;
  line-height: 1.5;
  color: var(--text-3);
}

.card-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
}

/* 撕线页脚：左右 14px 内边距让缺口圆压在卡片描边上（不要用 margin 缩进） */
.vision-card-foot {
  padding: 9px 14px 11px;
  font-family: var(--mono);
  font-size: var(--fs-xs);
  letter-spacing: 1px;
  text-transform: uppercase;
  color: var(--text-3);
}

/* ============ 试拍回执 ============ */
.vision-receipt {
  margin-top: 16px;
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  background: var(--panel);
  box-shadow: var(--shadow-1);
  overflow: hidden;
}

.receipt-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 14px;
  border-bottom: 1px dashed var(--border);
  background: var(--panel-2);
  font-family: var(--mono);
  font-size: var(--fs-xs);
  letter-spacing: 1px;
  text-transform: uppercase;
  color: var(--text-3);
}

.receipt-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px 13px;
}

/* 邮戳章：实线 = 定论，语义色 = 结果（与通信 / 远程会话同族） */
.vision-stamp {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  align-self: flex-start;
  height: 18px;
  padding: 0 6px;
  border: 1px solid var(--border);
  border-radius: 4px;
  font-size: var(--fs-xs);
  letter-spacing: 0.04em;
  color: var(--text-2);
  white-space: nowrap;
}

.vision-stamp i {
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: currentColor;
}

.vision-stamp.ok {
  border-color: var(--ok);
  color: var(--ok);
}

.vision-stamp.fail {
  border-color: var(--danger);
  color: var(--danger);
}

/* 模型原话：2px 竖线摘抄，不做气泡 */
.receipt-reply {
  margin: 0;
  padding: 1px 0 1px 10px;
  border-left: 2px solid var(--accent);
  font-size: 12.5px;
  line-height: 1.75;
  color: var(--text-2);
  white-space: pre-wrap;
  word-break: break-word;
}

.receipt-meta {
  display: flex;
  gap: 18px;
  flex-wrap: wrap;
}

.receipt-meta div {
  display: flex;
  gap: 6px;
  align-items: baseline;
  min-width: 0;
}

.receipt-meta dt {
  font-family: var(--mono);
  font-size: var(--fs-xs);
  letter-spacing: 1px;
  text-transform: uppercase;
  color: var(--text-3);
}

.receipt-meta dd {
  margin: 0;
  font-family: var(--mono);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  color: var(--text-2);
  word-break: break-all;
}

.receipt-error {
  padding: 8px 10px;
  border: 1px solid color-mix(in srgb, var(--danger) 32%, var(--border));
  border-radius: 6px;
  background: var(--danger-soft);
  font-family: var(--mono);
  font-size: 11px;
  line-height: 1.65;
  color: var(--danger);
  word-break: break-all;
}

.receipt-note {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.65;
  color: var(--text-3);
}

.receipt-note code,
.rule code {
  font-family: var(--mono);
  font-size: 10.5px;
  padding: 1px 4px;
  border-radius: 3px;
  background: var(--chip-bg);
  color: var(--text-2);
}

/* ============ 使用规则 ============ */
.vision-rules {
  margin-top: 20px;
}

.rules-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding-bottom: 6px;
  font-family: var(--mono);
  font-size: var(--fs-xs);
  letter-spacing: 1.4px;
  text-transform: uppercase;
  color: var(--text-3);
}

.rules-head::after {
  content: '';
  flex: 1;
  height: 1px;
  background: var(--border-soft);
}

.rule {
  display: flex;
  gap: 12px;
  padding: 8px 0;
  border-top: 1px dashed var(--border-soft);
  font-size: 11.5px;
  line-height: 1.7;
  color: var(--text-3);
}

.rule b {
  flex: 0 0 76px;
  white-space: nowrap;
  font-weight: 500;
  color: var(--text-2);
}

/* ============ 消息提示 ============ */
.message {
  position: fixed;
  right: var(--space-6);
  bottom: var(--space-6);
  z-index: var(--z-toast);
  padding: 9px 14px;
  border-radius: 8px;
  font-size: 12.5px;
  box-shadow: var(--shadow-2);
  /* 实色背景上的反白文字，两主题一致（同 .btn-primary 白字处理） */
  color: #fff;
  animation: slideIn 0.18s ease-out;
}

.message.success {
  background: var(--ok);
}

.message.error {
  background: var(--danger);
}

@keyframes slideIn {
  from {
    transform: translateY(6px);
    opacity: 0;
  }
  to {
    transform: translateY(0);
    opacity: 1;
  }
}

/* ============ 响应式 ============ */
@media (max-width: 860px) {
  .topbar-inner {
    flex-wrap: wrap;
    align-items: flex-start;
    gap: 8px;
  }

  .form-row {
    flex-direction: column;
    gap: 6px;
  }

  .row-label {
    flex: none;
    padding-top: 0;
  }

  .row-label em {
    display: inline;
    margin-left: 6px;
  }
}

@media (max-width: 760px) {
  .vision-presets {
    flex-direction: column;
    align-items: flex-start;
    gap: 8px;
  }

  .preset-list {
    width: 100%;
  }

  .preset {
    flex: 1 1 140px;
  }

  .vision-detail {
    flex-direction: column;
  }

  .vision-detail button {
    flex-direction: row;
    align-items: baseline;
    gap: 8px;
  }

  .vision-card-actions {
    flex-direction: column;
    align-items: stretch;
    gap: 9px;
  }

  .save-note {
    order: 2;
  }

  .card-actions {
    order: 1;
  }

  .card-actions .chip,
  .card-actions .btn-primary {
    flex: 1;
    height: 32px;
  }

  .rule {
    flex-direction: column;
    gap: 2px;
  }

  .rule b {
    flex: none;
  }
}
</style>
