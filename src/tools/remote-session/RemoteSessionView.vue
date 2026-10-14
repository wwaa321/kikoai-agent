<script setup lang="ts">
/**
 * 远程会话配置页（远程对话方案 P1，5.3 节）
 * 页面职责：服务启停/端口配置、配对新设备（二维码）、已配对设备管理、远程会话日志
 * UI 组织仿照 CommunicationView（topbar + tab + card，chip 语言复用全局样式）
 */
import { ref, computed, onMounted, onUnmounted } from 'vue';
import QRCode from 'qrcode';

// ========== 类型定义 ==========
interface ServiceStatus {
  isRunning: boolean;
  port: number | null;
  lanIps: string[];
  primaryIp: string | null;
  connectedCount: number;
  onlineDevices: Array<{ deviceId?: string; deviceName?: string; ip: string }>;
}

interface DeviceItem {
  id: string;
  name: string;
  is_active: number;
  paired_at: string;
  last_seen_at: string | null;
}

interface SessionLog {
  id: string;
  session_id: string;
  device_id: string | null;
  role: string;
  content: string;
  status: string;
  error_message: string | null;
  created_at: string;
}

// ========== 状态 ==========
const activeTab = ref<'overview' | 'devices' | 'logs'>('overview');
const isLoading = ref(false);

// 服务状态
const status = ref<ServiceStatus>({
  isRunning: false,
  port: null,
  lanIps: [],
  primaryIp: null,
  connectedCount: 0,
  onlineDevices: [],
});

// 配置表单
const formPort = ref(27392);
const formEnabled = ref(false);
const configLoaded = ref(false);

// 配对状态
const pairing = ref<{ token: string; url: string; expiresAt: number } | null>(null);
const pairingQrDataUrl = ref('');
const pairingCountdown = ref(0);
const pairingGenerating = ref(false);
let countdownTimer: ReturnType<typeof setInterval> | null = null;

// 设备列表
const devices = ref<DeviceItem[]>([]);

// 会话日志
const logs = ref<SessionLog[]>([]);
const logPage = ref(1);
const logPageSize = 20;

// Toast
const showToast = ref(false);
const toastMessage = ref('');
const toastType = ref<'success' | 'error' | 'info'>('success');
let toastTimeout: ReturnType<typeof setTimeout> | null = null;

function notify(message: string, type: 'success' | 'error' | 'info' = 'success') {
  if (toastTimeout) clearTimeout(toastTimeout);
  toastMessage.value = message;
  toastType.value = type;
  showToast.value = true;
  toastTimeout = setTimeout(() => {
    showToast.value = false;
    toastTimeout = null;
  }, 3000);
}

// 在线设备 id 集合（设备列表高亮在线状态）
const onlineDeviceIds = computed(() =>
  new Set(status.value.onlineDevices.map(d => d.deviceId).filter(Boolean))
);

// 访问地址列表（局域网 IP × 当前端口）
const accessUrls = computed(() => {
  if (!status.value.isRunning || !status.value.port) return [];
  return status.value.lanIps.map(ip => `ws://${ip}:${status.value.port}/ws`);
});

// ========== 数据加载 ==========
async function loadStatus() {
  try {
    status.value = await window.electron.remoteSession.getStatus();
  } catch (e: any) {
    console.error('[RemoteSessionView] Failed to load status:', e);
  }
}

async function loadConfig() {
  try {
    const config = await window.electron.remoteSession.getConfig();
    formPort.value = config.port || 27392;
    formEnabled.value = !!config.enabled;
    configLoaded.value = true;
  } catch (e: any) {
    console.error('[RemoteSessionView] Failed to load config:', e);
  }
}

async function loadDevices() {
  try {
    devices.value = await window.electron.remoteSession.listDevices();
  } catch (e: any) {
    console.error('[RemoteSessionView] Failed to load devices:', e);
  }
}

async function loadLogs() {
  try {
    logs.value = await window.electron.remoteSession.listLogs({
      limit: logPageSize,
      offset: (logPage.value - 1) * logPageSize,
    });
  } catch (e: any) {
    console.error('[RemoteSessionView] Failed to load logs:', e);
  }
}

// ========== 服务操作 ==========
async function startService() {
  isLoading.value = true;
  try {
    const result = await window.electron.remoteSession.start();
    if (result.success) {
      notify('远程会话服务已启动');
    } else {
      notify(result.error || '启动失败（端口可能被占用）', 'error');
    }
    await loadStatus();
  } catch (e: any) {
    notify(e.message || '启动失败', 'error');
  } finally {
    isLoading.value = false;
  }
}

async function stopService() {
  isLoading.value = true;
  try {
    await window.electron.remoteSession.stop();
    notify('远程会话服务已停止', 'info');
    // 服务停止后配对码全部失效
    clearPairing();
    await loadStatus();
  } catch (e: any) {
    notify(e.message || '停止失败', 'error');
  } finally {
    isLoading.value = false;
  }
}

async function saveConfig() {
  if (!formPort.value || formPort.value < 1 || formPort.value > 65535) {
    notify('端口无效（1-65535）', 'error');
    return;
  }
  isLoading.value = true;
  try {
    const result = await window.electron.remoteSession.updateConfig({
      enabled: formEnabled.value,
      port: formPort.value,
    });
    if (result.success) {
      notify('配置已保存（服务已按新配置应用）');
    } else {
      notify(result.error || '保存失败', 'error');
    }
    await Promise.all([loadConfig(), loadStatus()]);
  } catch (e: any) {
    notify(e.message || '保存失败', 'error');
  } finally {
    isLoading.value = false;
  }
}

// ========== 配对操作 ==========
function clearPairing() {
  pairing.value = null;
  pairingQrDataUrl.value = '';
  pairingCountdown.value = 0;
  if (countdownTimer) {
    clearInterval(countdownTimer);
    countdownTimer = null;
  }
}

async function generatePairing() {
  if (!status.value.isRunning) {
    notify('请先启动服务', 'error');
    return;
  }
  pairingGenerating.value = true;
  try {
    const result = await window.electron.remoteSession.generatePairing();
    if (!result.success || !result.token || !result.url) {
      notify(result.error || '生成配对码失败', 'error');
      return;
    }
    // 渲染二维码（qrcode 库本地生成 data URL）
    pairingQrDataUrl.value = await QRCode.toDataURL(result.url, {
      width: 200,
      margin: 1,
      color: { dark: '#1a1d24', light: '#ffffff' },
    });
    // 服务端保证返回 expiresAt；兜底按 5 分钟时效计算，避免 undefined 导致倒计时立即归零
    const expiresAt = result.expiresAt ?? Date.now() + 5 * 60 * 1000;
    pairing.value = { token: result.token, url: result.url, expiresAt };

    // 5 分钟倒计时（配对码时效，过期自动清空）
    pairingCountdown.value = Math.max(0, Math.floor((expiresAt - Date.now()) / 1000));
    if (countdownTimer) clearInterval(countdownTimer);
    countdownTimer = setInterval(() => {
      pairingCountdown.value = Math.max(0, Math.floor((pairing.value!.expiresAt - Date.now()) / 1000));
      if (pairingCountdown.value <= 0) {
        clearPairing();
        notify('配对码已过期', 'info');
      }
    }, 1000);
  } catch (e: any) {
    notify(e.message || '生成配对码失败', 'error');
  } finally {
    pairingGenerating.value = false;
  }
}

// ========== 设备操作 ==========
async function revokeDevice(device: DeviceItem) {
  try {
    const result = await window.electron.remoteSession.revokeDevice(device.id);
    if (result.success) {
      notify(`已吊销「${device.name}」${result.disconnected > 0 ? '（已断开其连接）' : ''}`, 'info');
      await Promise.all([loadDevices(), loadStatus()]);
    }
  } catch (e: any) {
    notify(e.message || '吊销失败', 'error');
  }
}

// ========== 工具函数 ==========
function formatTime(iso: string | null): string {
  if (!iso) return '-';
  try {
    return new Date(iso).toLocaleString('zh-CN', { hour12: false });
  } catch {
    return iso;
  }
}

function formatCountdown(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function switchTab(tab: 'overview' | 'devices' | 'logs') {
  activeTab.value = tab;
  if (tab === 'overview') {
    loadStatus();
  } else if (tab === 'devices') {
    loadDevices();
    loadStatus();
  } else if (tab === 'logs') {
    loadLogs();
  }
}

// ========== 生命周期 ==========
onMounted(() => {
  loadStatus();
  loadConfig();

  // 服务事件：任何事件都刷新状态；配对成功/设备上下线刷新设备列表
  window.electron.remoteSession.onEvent((data: any) => {
    loadStatus();
    if (['device-paired', 'device-connected', 'device-disconnected'].includes(data.type)) {
      loadDevices();
      if (data.type === 'device-paired') {
        notify(`新设备「${data.deviceName}」完成配对`);
        // 配对成功后当前配对码已被消费（一次性），自动清空展示
        clearPairing();
      }
    }
  });
});

onUnmounted(() => {
  if (toastTimeout) clearTimeout(toastTimeout);
  clearPairing();
  window.electron.remoteSession.removeEventListener();
});
</script>

<template>
  <div class="remote-session-view">
    <!-- 顶部栏 -->
    <header class="rs-topbar">
      <div class="rs-brand">
        <span class="brand-label">REMOTE SESSION</span>
        <h2>远程会话</h2>
      </div>
      <div class="topbar-actions">
        <button
          v-if="activeTab === 'overview'"
          class="btn-service"
          :class="{ running: status.isRunning }"
          :disabled="isLoading"
          @click="status.isRunning ? stopService() : startService()"
        >
          <i></i>{{ status.isRunning ? '停止服务' : '启动服务' }}
        </button>
      </div>
    </header>

    <!-- 标签页切换 -->
    <div class="tab-bar">
      <button class="tab-btn" :class="{ active: activeTab === 'overview' }" @click="switchTab('overview')">服务总览</button>
      <button class="tab-btn" :class="{ active: activeTab === 'devices' }" @click="switchTab('devices')">设备与配对</button>
      <button class="tab-btn" :class="{ active: activeTab === 'logs' }" @click="switchTab('logs')">会话日志</button>
    </div>

    <!-- ===== 服务总览页 ===== -->
    <main v-if="activeTab === 'overview'" class="rs-content">
      <!-- 运行状态卡 -->
      <section class="card status-card">
        <div class="status-header">
          <span class="status-dot" :class="{ on: status.isRunning }"></span>
          <span class="status-text">{{ status.isRunning ? '服务运行中' : '服务未启动' }}</span>
          <span v-if="status.isRunning" class="status-port">端口 {{ status.port }}</span>
        </div>

        <template v-if="status.isRunning">
          <!-- 访问地址（联调页 + WS） -->
          <div class="addr-group" v-if="accessUrls.length">
            <div class="addr-row" v-for="url in accessUrls" :key="url">
              <span class="addr-label">WS</span>
              <code class="addr-value">{{ url }}</code>
            </div>
            <div class="addr-row" v-if="status.primaryIp || status.lanIps.length">
              <span class="addr-label">页面</span>
              <code class="addr-value">http://{{ status.primaryIp || status.lanIps[0] }}:{{ status.port }}/</code>
            </div>
          </div>
          <p v-else class="addr-hint">未检测到局域网 IPv4 地址（可能仅回环可用）</p>

          <!-- 在线设备 -->
          <div class="online-group">
            <h4 class="group-title">在线设备（{{ status.onlineDevices.length }}）</h4>
            <div v-if="status.onlineDevices.length === 0" class="online-empty">暂无设备连接，等待 App 扫码配对</div>
            <div v-else class="online-list">
              <span v-for="d in status.onlineDevices" :key="d.ip + (d.deviceId || '')" class="online-chip">
                <i></i>{{ d.deviceName || '未知设备' }}
                <em>{{ d.ip }}</em>
              </span>
            </div>
          </div>
        </template>

        <p v-else class="addr-hint">启动服务后，手机 App 可通过局域网地址连接（首次使用请先在「设备与配对」中生成配对码）</p>
      </section>

      <!-- 服务配置卡 -->
      <section class="card config-card">
        <h3 class="section-title">服务配置</h3>
        <div class="config-row">
          <div class="form-field port-field">
            <label>监听端口</label>
            <input v-model.number="formPort" type="number" min="1" max="65535" class="form-input" :disabled="!configLoaded" />
          </div>
          <div class="form-field">
            <label class="toggle-label">
              <input type="checkbox" v-model="formEnabled" class="toggle-checkbox" :disabled="!configLoaded" />
              <span class="toggle-switch"></span>
              <span>应用启动时自动开启服务</span>
            </label>
          </div>
        </div>
        <p class="field-hint">端口变更保存后服务将自动重启；Windows 首次监听会弹出防火墙授权，请允许专用网络</p>
        <div class="config-actions">
          <button class="btn-save" :disabled="isLoading || !configLoaded" @click="saveConfig">
            {{ isLoading ? '保存中...' : '保存配置' }}
          </button>
        </div>
      </section>

      <!-- 安全说明卡 -->
      <section class="card security-card">
        <h3 class="section-title">安全说明</h3>
        <ul class="security-list">
          <li>配对码 5 分钟有效且一次性，服务端只保存设备令牌的 SHA-256 哈希</li>
          <li>认证失败 5 次的 IP 将被锁定 5 分钟；单连接 10 秒内最多 10 条消息</li>
          <li>局域网默认明文 ws://；若需公网访问，建议自行配置 TLS（正规域名证书）与端口转发</li>
        </ul>
      </section>
    </main>

    <!-- ===== 设备与配对页 ===== -->
    <main v-else-if="activeTab === 'devices'" class="rs-content">
      <!-- 配对新设备 -->
      <section class="card pair-card">
        <div class="pair-head">
          <h3 class="section-title">配对新设备</h3>
          <button class="chip" :disabled="pairingGenerating || !status.isRunning" @click="generatePairing">
            {{ pairingGenerating ? '生成中...' : (pairing ? '重新生成' : '生成配对码') }}
          </button>
        </div>

        <div v-if="!status.isRunning" class="pair-offline">
          服务未启动，请先在「服务总览」启动服务
        </div>
        <div v-else-if="!pairing" class="pair-empty">
          点击「生成配对码」创建 5 分钟内有效的一次性配对码，手机 App 扫码即可完成配对
        </div>
        <div v-else class="pair-body">
          <img v-if="pairingQrDataUrl" :src="pairingQrDataUrl" alt="配对二维码" class="pair-qr" />
          <div class="pair-info">
            <div class="pair-countdown" :class="{ warn: pairingCountdown < 60 }">
              <i></i>有效期剩余 {{ formatCountdown(pairingCountdown) }}
            </div>
            <p class="pair-hint">二维码内容（App 扫码或手输）：</p>
            <code class="pair-url">{{ pairing.url }}</code>
            <p class="pair-hint subtle">配对成功后 App 将获得长期设备令牌；当前配对码随即作废</p>
          </div>
        </div>
      </section>

      <!-- 已配对设备 -->
      <section class="card devices-card">
        <div class="pair-head">
          <h3 class="section-title">已配对设备（{{ devices.filter(d => d.is_active).length }}）</h3>
          <button class="icon-btn" @click="loadDevices()" title="刷新">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M23 4v6h-6M1 20v-6h6"/><path d="M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15"/></svg>
          </button>
        </div>

        <div v-if="devices.length === 0" class="state-block slim">
          <p class="empty-title">暂无已配对设备</p>
          <p class="empty-hint">生成配对码并用手机 App 扫码后，设备将出现在此处</p>
        </div>

        <div v-else class="device-list">
          <div
            v-for="d in devices"
            :key="d.id"
            class="device-item"
            :class="{ inactive: !d.is_active }"
          >
            <div class="device-main">
              <span class="device-dot" :class="{ on: onlineDeviceIds.has(d.id) }"></span>
              <div class="device-info">
                <span class="device-name">{{ d.name }}</span>
                <div class="device-meta">
                  <span class="meta-item">配对于 {{ formatTime(d.paired_at) }}</span>
                  <span class="meta-item">最后在线 {{ formatTime(d.last_seen_at) }}</span>
                  <span v-if="onlineDeviceIds.has(d.id)" class="meta-item online-now">当前在线</span>
                  <span v-if="!d.is_active" class="meta-item revoked">已吊销</span>
                </div>
              </div>
            </div>
            <button
              v-if="d.is_active"
              class="chip chip-sm btn-danger-ghost"
              @click="revokeDevice(d)"
            >
              吊销
            </button>
          </div>
        </div>
      </section>
    </main>

    <!-- ===== 会话日志页 ===== -->
    <main v-else class="rs-content">
      <!-- 翻页栏 -->
      <div class="log-toolbar">
        <span class="log-count-label">第 {{ logPage }} 页</span>
        <div class="pager">
          <button class="icon-btn" :disabled="logPage <= 1 || logs.length === 0" @click="logPage--; loadLogs()" title="上一页">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 18 9 12 15 6"/></svg>
          </button>
          <button class="icon-btn" :disabled="logs.length < logPageSize" @click="logPage++; loadLogs()" title="下一页">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"/></svg>
          </button>
          <button class="icon-btn" @click="loadLogs()" title="刷新">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M23 4v6h-6M1 20v-6h6"/><path d="M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15"/></svg>
          </button>
        </div>
      </div>

      <div v-if="logs.length === 0" class="state-block slim">
        <p class="empty-title">暂无会话日志</p>
        <p class="empty-hint">远程设备发送消息后，记录将在此按时间倒序展示</p>
      </div>

      <div v-else class="log-list">
        <div v-for="log in logs" :key="log.id" class="log-card" :class="{ error: log.status === 'error' }">
          <div class="log-head">
            <span class="role-pill" :class="log.role">{{ log.role === 'user' ? '用户' : 'Agent' }}</span>
            <span class="status-pill" :class="log.status">
              <i></i>{{ log.status === 'processed' ? '完成' : log.status === 'processing' ? '处理中' : log.status === 'error' ? '失败' : log.status }}
            </span>
            <span class="meta-item">{{ formatTime(log.created_at) }}</span>
            <span class="meta-item session-id" :title="log.session_id">{{ log.session_id.slice(0, 8) }}…</span>
          </div>
          <p class="log-content">{{ log.content.length > 160 ? log.content.slice(0, 160) + '…' : log.content }}</p>
          <p v-if="log.error_message" class="log-error">{{ log.error_message }}</p>
        </div>
      </div>
    </main>

    <!-- Toast -->
    <Transition name="toast">
      <div v-if="showToast" class="toast" :class="toastType">{{ toastMessage }}</div>
    </Transition>
  </div>
</template>

<style scoped>
.remote-session-view {
  height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--bg-secondary, #f4f5f7);
  overflow: hidden;
  /* TitleBar 为 38px 浮层，视图根容器统一让位（与 CommunicationView 同规范） */
  padding-top: 38px;
}

/* ===== 顶部栏 ===== */
.rs-topbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 16px 24px 12px;
}
.rs-brand .brand-label {
  font-size: 11px;
  letter-spacing: 2px;
  color: var(--text-tertiary, #999);
  font-weight: 600;
}
.rs-brand h2 {
  font-size: 20px;
  font-weight: 700;
  color: var(--text-primary, #222);
  margin-top: 2px;
}
.btn-service {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 8px 16px;
  border-radius: 8px;
  border: 1px solid var(--border-color, #ddd);
  background: var(--bg-primary, #fff);
  color: var(--text-primary, #222);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: all .2s;
}
.btn-service i {
  width: 8px; height: 8px;
  border-radius: 50%;
  background: #ccc;
  transition: all .2s;
}
.btn-service.running i { background: #e05260; }
.btn-service:not(.running) i { background: #3fa96c; }
.btn-service:hover { border-color: var(--accent, #4a6bb5); }

/* ===== 标签页 ===== */
.tab-bar {
  display: flex;
  gap: 4px;
  padding: 0 24px;
  border-bottom: 1px solid var(--border-color, #e5e6ea);
}
.tab-btn {
  padding: 10px 16px;
  background: none;
  border: none;
  border-bottom: 2px solid transparent;
  color: var(--text-secondary, #666);
  font-size: 13.5px;
  cursor: pointer;
  transition: all .2s;
}
.tab-btn.active {
  color: var(--accent, #4a6bb5);
  border-bottom-color: var(--accent, #4a6bb5);
  font-weight: 600;
}

/* ===== 内容区 ===== */
.rs-content {
  flex: 1;
  overflow-y: auto;
  padding: 20px 24px 32px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.section-title {
  font-size: 14.5px;
  font-weight: 700;
  color: var(--text-primary, #222);
  margin-bottom: 12px;
}

/* ===== 状态卡 ===== */
.status-card { padding: 20px; }
.status-header {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 14px;
}
.status-dot {
  width: 10px; height: 10px;
  border-radius: 50%;
  background: #c5c8cf;
}
.status-dot.on {
  background: #3fa96c;
  box-shadow: 0 0 0 4px rgba(63, 169, 108, .15);
  animation: pulse 2s ease-in-out infinite;
}
@keyframes pulse {
  0%, 100% { box-shadow: 0 0 0 4px rgba(63, 169, 108, .15); }
  50% { box-shadow: 0 0 0 7px rgba(63, 169, 108, .07); }
}
.status-text { font-size: 15px; font-weight: 700; color: var(--text-primary, #222); }
.status-port {
  font-size: 12px;
  color: var(--text-tertiary, #999);
  background: var(--bg-secondary, #f0f1f4);
  padding: 2px 8px;
  border-radius: 10px;
}
.addr-group { display: flex; flex-direction: column; gap: 6px; margin-bottom: 16px; }
.addr-row { display: flex; align-items: center; gap: 8px; }
.addr-label {
  font-size: 10px; font-weight: 700;
  letter-spacing: 1px;
  color: var(--accent, #4a6bb5);
  background: rgba(74, 107, 181, .1);
  padding: 2px 6px;
  border-radius: 4px;
  min-width: 36px;
  text-align: center;
}
.addr-value {
  font-family: Consolas, monospace;
  font-size: 12.5px;
  color: var(--text-secondary, #555);
  background: var(--bg-secondary, #f0f1f4);
  padding: 4px 10px;
  border-radius: 6px;
}
.addr-hint { font-size: 13px; color: var(--text-tertiary, #999); }

.group-title { font-size: 12.5px; color: var(--text-tertiary, #888); margin-bottom: 8px; font-weight: 600; }
.online-empty { font-size: 13px; color: var(--text-tertiary, #aaa); }
.online-list { display: flex; flex-wrap: wrap; gap: 8px; }
.online-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  padding: 5px 12px;
  border-radius: 14px;
  background: rgba(63, 169, 108, .1);
  color: #2e8055;
}
.online-chip i { width: 6px; height: 6px; border-radius: 50%; background: #3fa96c; }
.online-chip em { font-style: normal; color: var(--text-tertiary, #99a); font-size: 11px; }

/* ===== 配置卡 ===== */
.config-card { padding: 20px; }
.config-row {
  display: flex;
  gap: 24px;
  align-items: flex-start;
  flex-wrap: wrap;
}
.port-field { max-width: 200px; }
.config-actions { margin-top: 14px; }

/* 开关（与 communication 同款结构） */
.toggle-label {
  display: flex;
  align-items: center;
  gap: 10px;
  cursor: pointer;
  font-size: 13.5px;
  color: var(--text-primary, #333);
  margin-top: 26px;
}
.toggle-checkbox { display: none; }
.toggle-switch {
  width: 38px; height: 22px;
  background: #cfd3da;
  border-radius: 11px;
  position: relative;
  transition: background .2s;
  flex-shrink: 0;
}
.toggle-switch::after {
  content: '';
  position: absolute;
  top: 3px; left: 3px;
  width: 16px; height: 16px;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 1px 3px rgba(0,0,0,.25);
  transition: left .2s;
}
.toggle-checkbox:checked + .toggle-switch { background: #3fa96c; }
.toggle-checkbox:checked + .toggle-switch::after { left: 19px; }

/* ===== 安全说明卡 ===== */
.security-card { padding: 20px; }
.security-list {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.security-list li { font-size: 13px; color: var(--text-secondary, #666); line-height: 1.6; }

/* ===== 配对卡 ===== */
.pair-card { padding: 20px; }
.pair-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.pair-head .section-title { margin-bottom: 0; }
.pair-offline, .pair-empty {
  margin-top: 16px;
  padding: 18px;
  text-align: center;
  font-size: 13px;
  color: var(--text-tertiary, #999);
  background: var(--bg-secondary, #f7f8fa);
  border-radius: 10px;
}
.pair-body {
  margin-top: 16px;
  display: flex;
  gap: 24px;
  align-items: center;
  flex-wrap: wrap;
}
.pair-qr {
  width: 200px; height: 200px;
  border-radius: 10px;
  border: 1px solid var(--border-color, #e5e6ea);
  flex-shrink: 0;
}
.pair-info { display: flex; flex-direction: column; gap: 8px; min-width: 260px; flex: 1; }
.pair-countdown {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  font-weight: 700;
  color: #2e8055;
}
.pair-countdown i { width: 8px; height: 8px; border-radius: 50%; background: #3fa96c; animation: pulse 2s infinite; }
.pair-countdown.warn { color: #c47b16; }
.pair-countdown.warn i { background: #e0a040; }
.pair-hint { font-size: 12.5px; color: var(--text-secondary, #666); margin: 0; }
.pair-hint.subtle { color: var(--text-tertiary, #aaa); }
.pair-url {
  font-family: Consolas, monospace;
  font-size: 12px;
  padding: 8px 12px;
  background: var(--bg-secondary, #f0f1f4);
  border-radius: 8px;
  word-break: break-all;
  color: var(--text-secondary, #555);
}

/* ===== 设备卡 ===== */
.devices-card { padding: 20px; }
.device-list { display: flex; flex-direction: column; gap: 10px; margin-top: 6px; }
.device-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px 14px;
  border: 1px solid var(--border-color, #e5e6ea);
  border-radius: 10px;
  transition: all .2s;
}
.device-item.inactive { opacity: .55; }
.device-item:not(.inactive):hover { border-color: var(--accent, #4a6bb5); }
.device-main { display: flex; align-items: center; gap: 12px; }
.device-dot { width: 9px; height: 9px; border-radius: 50%; background: #c5c8cf; flex-shrink: 0; }
.device-dot.on { background: #3fa96c; box-shadow: 0 0 0 3px rgba(63,169,108,.15); }
.device-name { font-size: 14px; font-weight: 600; color: var(--text-primary, #222); }
.device-meta { display: flex; gap: 12px; margin-top: 3px; flex-wrap: wrap; }
.meta-item { font-size: 12px; color: var(--text-tertiary, #999); }
.meta-item.online-now { color: #2e8055; }
.meta-item.revoked { color: #c05a5a; }

/* state-block 紧凑版（复用全局 .state-block 语言） */
:deep(.state-block.slim) { padding: 26px 16px; margin-top: 6px; }
:deep(.empty-title) { font-size: 13.5px; font-weight: 600; color: var(--text-secondary, #666); margin: 0 0 4px; }
:deep(.empty-hint) { font-size: 12.5px; color: var(--text-tertiary, #aaa); margin: 0; }

/* ===== 日志页 ===== */
.log-toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.log-count-label { font-size: 12.5px; color: var(--text-tertiary, #999); }
.pager { display: flex; gap: 6px; }
.log-list { display: flex; flex-direction: column; gap: 10px; }
.log-card {
  padding: 14px 16px;
  border: 1px solid var(--border-color, #e5e6ea);
  border-radius: 10px;
  background: var(--bg-primary, #fff);
}
.log-card.error { border-color: rgba(192, 90, 90, .4); }
.log-head { display: flex; align-items: center; gap: 10px; margin-bottom: 8px; flex-wrap: wrap; }
.role-pill {
  font-size: 11px;
  font-weight: 700;
  padding: 2px 8px;
  border-radius: 4px;
}
.role-pill.user { background: rgba(74, 107, 181, .12); color: #4a6bb5; }
.role-pill.assistant { background: rgba(63, 169, 108, .12); color: #2e8055; }
.status-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 4px;
  background: var(--bg-secondary, #f0f1f4);
  color: var(--text-secondary, #666);
}
.status-pill i { width: 6px; height: 6px; border-radius: 50%; background: #c5c8cf; }
.status-pill.processed i { background: #3fa96c; }
.status-pill.processing i { background: #e0a040; }
.status-pill.error { color: #c05a5a; }
.status-pill.error i { background: #c05a5a; }
.session-id { font-family: Consolas, monospace; }
.log-content {
  font-size: 13px;
  color: var(--text-secondary, #555);
  line-height: 1.55;
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
}
.log-error { font-size: 12.5px; color: #c05a5a; margin: 6px 0 0; }

/* ===== Toast ===== */
.toast {
  position: fixed;
  bottom: 28px;
  left: 50%;
  transform: translateX(-50%);
  padding: 10px 22px;
  border-radius: 10px;
  font-size: 13.5px;
  font-weight: 600;
  color: #fff;
  box-shadow: 0 6px 20px rgba(0,0,0,.18);
  z-index: 100;
}
.toast.success { background: #3fa96c; }
.toast.error { background: #c05a5a; }
.toast.info { background: #5a6d96; }
.toast-enter-active, .toast-leave-active { transition: all .25s ease; }
.toast-enter-from, .toast-leave-to { opacity: 0; transform: translate(-50%, 8px); }
</style>
