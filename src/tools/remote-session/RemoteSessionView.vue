<script setup lang="ts">
/**
 * 远程会话配置页（远程对话方案 P1，5.3 节）
 *
 * 隐喻：门禁台 / 发卡机（Remote Access）
 * - 服务启停 = 门磁；端口 = 门牌号；配对码 = 5 分钟一次性访客卡；
 *   已配对设备 = 长期门禁卡（可挂失）；会话日志 = 出入记录表。
 * 数据边界严格对齐 remote-session:* IPC，不新增字段、不改契约。
 */
import { ref, computed, onMounted, onUnmounted } from 'vue';
import QRCode from 'qrcode';
import { useModalA11y } from '../../composables/useModalA11y';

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

/** 配对码有效期（服务端 5 分钟），用于有效期量规的比例换算 */
const PAIR_TOKEN_TTL_SECONDS = 300;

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
const tlsMode = ref('off');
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

// 会话记录详情弹窗
const showLogDetail = ref(false);
const logDetail = ref<SessionLog | null>(null);
const logDetailModalRef = ref<HTMLElement | null>(null);
const { modalAttrs: logDetailModalAttrs } = useModalA11y(showLogDetail, logDetailModalRef, closeLogDetail);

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

// ========== 派生数据（只做展示换算，不引入新字段） ==========
/** 在线设备 id 集合：台账用它判断「在线 / 离线」，与 remote_messages 无关 */
const onlineDeviceIds = computed(() =>
  new Set(status.value.onlineDevices.map(d => d.deviceId).filter(Boolean))
);

/** 访问地址列表（局域网 IP × 当前端口） */
const accessUrls = computed(() => {
  if (!status.value.isRunning || !status.value.port) return [];
  return status.value.lanIps.map(ip => `ws://${ip}:${status.value.port}/ws`);
});

/** 门牌页地址（联调页），主 IP 优先 */
const pageUrl = computed(() => {
  if (!status.value.isRunning || !status.value.port) return '';
  const ip = status.value.primaryIp || status.value.lanIps[0];
  return ip ? `http://${ip}:${status.value.port}/` : '';
});

/** 页头状态签文案 */
const statePillText = computed(() =>
  status.value.isRunning
    ? `门磁开启 · 端口 ${status.value.port ?? '—'}`
    : '门磁关闭 · 服务未启动'
);

/** 页头 mono 元信息：在位台数 / 地址条数 / TLS 模式 */
const headMetaText = computed(() => {
  const online = status.value.onlineDevices.length;
  const addrs = status.value.lanIps.length;
  return `在位 ${online} 台 · 地址 ${addrs} 条 · TLS ${tlsMode.value.toUpperCase()}`;
});

/** 台账统计：在用 / 已吊销 */
const activeDeviceCount = computed(() => devices.value.filter(d => d.is_active).length);
const revokedCount = computed(() => devices.value.length - activeDeviceCount.value);

/** 当前在线设备名（配对页发卡无关联，仅用于监看盘） */
const onlineList = computed(() => status.value.onlineDevices);

/** 配对码有效期量规宽度（按 5 分钟总时长换算） */
const ttlPercent = computed(() => {
  const pct = (pairingCountdown.value / PAIR_TOKEN_TTL_SECONDS) * 100;
  return `${Math.max(0, Math.min(100, pct))}%`;
});

/** 剩余不足 1 分钟时转琥珀色警示 */
const ttlWarn = computed(() => pairingCountdown.value > 0 && pairingCountdown.value <= 60);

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
    tlsMode.value = config.tls_mode || 'off';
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
    const expiresAt = result.expiresAt ?? Date.now() + PAIR_TOKEN_TTL_SECONDS * 1000;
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

// ========== 会话记录详情 ==========
function openLogDetail(log: SessionLog) {
  logDetail.value = log;
  showLogDetail.value = true;
}

function closeLogDetail() {
  showLogDetail.value = false;
}

/** 记录详情里的设备列：优先显示设备名，退化为 device_id */
function deviceLabelOf(log: SessionLog): string {
  if (!log.device_id) return '—';
  const hit = devices.value.find(d => d.id === log.device_id);
  return hit ? `${hit.name} · ${log.device_id}` : log.device_id;
}

// ========== 工具函数 ==========
/** 完整时间：详情弹窗用，补零保证 mono 数字对齐 */
function formatTime(iso: string | null): string {
  if (!iso) return '—';
  try {
    const d = new Date(iso);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  } catch {
    return iso;
  }
}

/** 短时间：台账两行 mono 用 MM/DD HH:mm，省宽度又保留可比性 */
function formatShortTime(iso: string | null): string {
  if (!iso) return '—';
  try {
    const d = new Date(iso);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  } catch {
    return iso;
  }
}

/** 日志时刻：保留秒，便于对齐同一会话的问答 */
function formatLogTime(iso: string | null): string {
  if (!iso) return '—';
  try {
    const d = new Date(iso);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  } catch {
    return iso;
  }
}

function formatCountdown(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** 日志状态文案（不新增状态值，未知值原样显示） */
function logStatusLabel(s: string): string {
  if (s === 'processed') return '完成';
  if (s === 'processing') return '处理中';
  if (s === 'error') return '失败';
  return s;
}

/** 日志状态章的语义类（实线=已定 / 虚线=进行中 / 语义色=结果） */
function logStatusClass(s: string): string {
  if (s === 'processed') return 'ok';
  if (s === 'processing') return 'warn';
  if (s === 'error') return 'fail';
  return 'mute';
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
    <!-- ========== 页头：门磁状态 + 无纸化信息 + 启停主操作 ========== -->
    <header class="rs-header">
      <div class="rs-head-main">
        <span class="brand-label">Remote Access</span>
        <div class="rs-title-row">
          <h2>远程会话</h2>
          <span class="rs-state-pill" :class="{ off: !status.isRunning }">
            <i></i>{{ statePillText }}
          </span>
          <span class="rs-head-meta">{{ headMetaText }}</span>
        </div>
        <p class="page-sub">
          让手机在同一个局域网里直接跟 KIKO 对话：先开闸，再发一张 <b>5 分钟一次性</b> 的访客卡，
          扫码进门；进门后设备换领长期卡，随时可挂失。
        </p>
      </div>
      <div class="rs-head-actions">
        <button
          class="rs-gate-btn"
          :aria-pressed="status.isRunning"
          :disabled="isLoading"
          @click="status.isRunning ? stopService() : startService()"
        >
          <span class="switch" :class="{ on: status.isRunning }"></span>
          <span>{{ status.isRunning ? '停止服务' : '开启服务' }}</span>
        </button>
      </div>
    </header>

    <!-- ========== 页签 ========== -->
    <nav class="rs-tabs" aria-label="远程会话视图">
      <button class="rs-tab" :class="{ active: activeTab === 'overview' }" @click="switchTab('overview')">门禁总览</button>
      <button class="rs-tab" :class="{ active: activeTab === 'devices' }" @click="switchTab('devices')">发卡与设备</button>
      <button class="rs-tab" :class="{ active: activeTab === 'logs' }" @click="switchTab('logs')">会话记录</button>
    </nav>

    <!-- ===== 一、门禁总览 ===== -->
    <main v-if="activeTab === 'overview'" class="rs-body">
      <!-- 签名单元：门禁盘 -->
      <section class="rs-board">
        <div class="rs-board-head">
          <span class="rs-rec-dot"></span>
          <span class="rs-board-title">门禁盘</span>
          <span class="rs-board-id">Access Panel · RS-01</span>
          <span class="rs-board-state">
            PORT <b>{{ status.port ?? '—' }}</b> · TLS <b>{{ tlsMode.toUpperCase() }}</b>
            · LAN <b>{{ status.lanIps.length }}</b>
          </span>
        </div>

        <div class="rs-board-body">
          <!-- 左：门牌地址（手机连这里） -->
          <div class="rs-gate">
            <span class="rs-col-label">门牌地址 · 手机连这里</span>

            <div v-if="status.isRunning && accessUrls.length" class="rs-addr-list">
              <div v-for="url in accessUrls" :key="url" class="rs-addr-row">
                <span class="rs-addr-tag">WS</span>
                <code class="rs-addr-val">{{ url }}</code>
              </div>
              <div v-if="pageUrl" class="rs-addr-row">
                <span class="rs-addr-tag">页面</span>
                <code class="rs-addr-val">{{ pageUrl }}</code>
              </div>
            </div>

            <!-- 服务未启动 / 无局域网地址：都用虚线空槽，不用灰字糊弄 -->
            <div v-else-if="!status.isRunning" class="rs-slot">
              门磁关闭 —— 没有可连接的地址。开启服务后这里会列出本机局域网地址。
            </div>
            <div v-else class="rs-slot">
              未检测到局域网 IPv4 地址（可能仅回环可用）
            </div>

            <p class="rs-note">
              手机与电脑必须处在同一个局域网；Windows 首次监听会弹防火墙授权，请允许「专用网络」。
            </p>
          </div>

          <!-- 右：在位设备（现在谁在门内） -->
          <div class="rs-settle">
            <span class="rs-col-label">在位设备</span>
            <div class="rs-big">
              <b>{{ String(status.onlineDevices.length).padStart(2, '0') }}</b>
              <span>台已认证在线</span>
            </div>
            <div class="rs-settle-mini">
              <span>连接 <b>{{ String(status.connectedCount).padStart(2, '0') }}</b></span>
              <span>地址 <b>{{ String(status.lanIps.length).padStart(2, '0') }}</b></span>
            </div>

            <div v-if="onlineList.length" class="rs-online-list">
              <div v-for="d in onlineList" :key="d.ip + (d.deviceId || '')" class="rs-online-row">
                <i></i>
                <span class="rs-online-name">{{ d.deviceName || '未知设备' }}</span>
                <em>{{ d.ip }}</em>
              </div>
            </div>
            <div v-else class="rs-slot rs-slot-sm">
              暂无设备在位 —— 用手机扫码配对后，它会出现在这里。
            </div>
          </div>
        </div>
      </section>

      <!-- 门禁设置 -->
      <section class="rs-card">
        <div class="rs-card-head">
          <div>
            <span class="rs-panel-label">Gate Settings</span>
            <h3 class="rs-card-title">门禁设置</h3>
            <p class="rs-card-hint">端口即门牌号；改完保存，运行中的服务会自动按新端口重开。</p>
          </div>
          <span class="rs-bar-meta">配置 <b>{{ configLoaded ? '已载入' : '读取中' }}</b></span>
        </div>
        <div class="rs-card-body">
          <div class="rs-set-row">
            <div class="rs-field port">
              <label for="rs-port-input">监听端口</label>
              <input
                id="rs-port-input"
                v-model.number="formPort"
                type="number"
                min="1"
                max="65535"
                class="form-input"
                :disabled="!configLoaded"
              />
            </div>
            <button
              class="rs-toggle-line"
              type="button"
              role="switch"
              :aria-checked="formEnabled"
              :disabled="!configLoaded"
              @click="formEnabled = !formEnabled"
            >
              <span class="switch" :class="{ on: formEnabled }"></span>
              <span>应用启动时自动开启服务</span>
            </button>
          </div>
          <div class="rs-set-actions">
            <button class="btn-primary" :disabled="isLoading || !configLoaded" @click="saveConfig">
              {{ isLoading ? '保存中…' : '保存配置' }}
            </button>
            <span class="rs-hint">保存后服务按新配置重启；正在对话的手机会被短暂断开。</span>
          </div>
        </div>
      </section>

      <!-- 门规：全部是服务端真实规则，别在这里改数字 -->
      <section class="rs-card">
        <div class="rs-card-head">
          <div>
            <span class="rs-panel-label">Access Rules</span>
            <h3 class="rs-card-title">
              门规 <span class="rs-count">05 条</span>
            </h3>
          </div>
          <span class="rs-bar-meta">明文 WS · 建议内网使用</span>
        </div>
        <div class="rs-card-body">
          <div class="rs-rules">
            <div class="rs-rule">
              <span class="rs-rule-idx">01</span>
              <span>配对码 5 分钟有效且一次性，服务端只保存设备令牌的 SHA-256 哈希。</span>
              <span class="rs-rule-tag">5 MIN</span>
            </div>
            <div class="rs-rule">
              <span class="rs-rule-idx">02</span>
              <span>认证失败 5 次的 IP 将被锁定 5 分钟。</span>
              <span class="rs-rule-tag">LOCK 5M</span>
            </div>
            <div class="rs-rule">
              <span class="rs-rule-idx">03</span>
              <span>单条连接 10 秒内最多 10 条消息，超出直接拒绝。</span>
              <span class="rs-rule-tag">10 / 10s</span>
            </div>
            <div class="rs-rule">
              <span class="rs-rule-idx">04</span>
              <span>一张卡 = 一台设备，只带连接权，不分角色与权限等级。</span>
              <span class="rs-rule-tag">TOKEN</span>
            </div>
            <div class="rs-rule">
              <span class="rs-rule-idx">05</span>
              <span>局域网默认明文 ws://；公网访问请自行配置 TLS 与端口转发。</span>
              <span class="rs-rule-tag">TLS {{ tlsMode.toUpperCase() }}</span>
            </div>
          </div>
        </div>
        <div class="perf-divider rs-card-foot">
          <span class="rs-bar-meta">END OF RULES</span>
          <span class="rs-bar-meta">门禁盘 <b>RS-01</b></span>
        </div>
      </section>
    </main>

    <!-- ===== 二、发卡与设备 ===== -->
    <main v-else-if="activeTab === 'devices'" class="rs-body">
      <!-- 一次性访客卡 -->
      <section class="rs-card">
        <div class="rs-card-head">
          <div>
            <span class="rs-panel-label">One-time Pass</span>
            <h3 class="rs-card-title">
              一次性访客卡
              <span class="rs-count">{{ pairing ? '有效中' : status.isRunning ? '未生成' : '服务未启动' }}</span>
            </h3>
            <p class="rs-card-hint">扫码进门即作废；进门后 App 拿到长期令牌，这台设备才算入了台账。</p>
          </div>
          <button
            class="chip"
            :disabled="pairingGenerating || !status.isRunning"
            @click="generatePairing"
          >
            {{ pairingGenerating ? '生成中…' : pairing ? '重新生成' : '生成访客卡' }}
          </button>
        </div>

        <div class="rs-card-body">
          <!-- 服务未启动 -->
          <div v-if="!status.isRunning" class="rs-slot rs-pass-off">
            门磁还关着 —— 先在「门禁总览」开启服务，才能发卡。
          </div>

          <!-- 未生成 -->
          <div v-else-if="!pairing" class="rs-slot">
            点「生成访客卡」领一张 5 分钟内有效的一次性卡，手机扫码即可进门。
          </div>

          <!-- 已生成 -->
          <div v-else class="rs-pass-body">
            <div class="rs-qr-frame">
              <img v-if="pairingQrDataUrl" :src="pairingQrDataUrl" alt="配对二维码" class="rs-qr-img" />
              <span class="rs-qr-cap">扫一扫 · App 自动配对</span>
            </div>

            <div class="rs-pass-col">
              <div class="rs-ttl">
                <div class="rs-ttl-head">
                  <b :class="{ warn: ttlWarn }">{{ formatCountdown(pairingCountdown) }}</b>
                  <span>卡片剩余有效期</span>
                </div>
                <div class="rs-ttl-track">
                  <i :class="{ warn: ttlWarn }" :style="{ width: ttlPercent }"></i>
                </div>
                <div class="rs-ttl-ends"><span>5:00</span><span>0:00</span></div>
              </div>

              <div class="rs-kv">
                <div class="rs-kv-row">
                  <span>卡号</span>
                  <b>{{ pairing.token.slice(0, 10) }}…</b>
                </div>
                <div class="rs-kv-row">
                  <span>内容</span>
                  <b>{{ pairing.url }}</b>
                </div>
              </div>

              <div class="rs-pass-foot">
                <span class="rs-stamp dash"><i></i>一次性</span>
                <span>配对成功后此码立即作废；过期需重新生成。</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- 门禁卡台账 -->
      <section class="rs-card">
        <div class="rs-card-head">
          <div>
            <span class="rs-panel-label">Card Ledger</span>
            <h3 class="rs-card-title">
              门禁卡台账
              <span class="rs-count">在用 {{ activeDeviceCount }} / 共 {{ devices.length }}</span>
            </h3>
            <p class="rs-card-hint">
              一张卡 = 一台设备；挂失后立即断开它的连接，历史记录仍保留。
            </p>
          </div>
          <button class="icon-btn" title="刷新台账" aria-label="刷新台账" @click="loadDevices()">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/></svg>
          </button>
        </div>

        <div v-if="devices.length === 0" class="rs-empty-box">
          <h4>台账还是空的</h4>
          <p>生成访客卡、用手机扫码配对之后，这台设备才会出现在这里；卡号、配发时间、最后登录都记在这一行。</p>
        </div>

        <template v-else>
          <div class="rs-dev-head">
            <span>位次</span>
            <span>设备 / 卡号</span>
            <span>状态</span>
            <span class="rs-dev-times-col-head">配发 / 最后登录</span>
            <span>操作</span>
          </div>

          <div class="rs-dev-rows">
            <div
              v-for="(d, i) in devices"
              :key="d.id"
              class="rs-dev-row"
              :class="{ revoked: !d.is_active }"
            >
              <span class="rs-dev-idx">{{ String(i + 1).padStart(2, '0') }}</span>

              <div class="rs-dev-main-wrap">
                <div class="rs-dev-main">
                  <span class="rs-dev-name">{{ d.name }}</span>
                </div>
                <div class="rs-dev-sub">{{ d.id }}</div>
              </div>

              <div class="rs-dev-stamp">
                <span v-if="!d.is_active" class="rs-stamp fail dash"><i></i>已吊销</span>
                <span v-else-if="onlineDeviceIds.has(d.id)" class="rs-stamp ok"><i></i>在线</span>
                <span v-else class="rs-stamp dash mute"><i></i>离线</span>
              </div>

              <div class="rs-dev-times">
                <span><em>配发</em>{{ formatShortTime(d.paired_at) }}</span>
                <span><em>最后</em>{{ d.last_seen_at ? formatShortTime(d.last_seen_at) : '—' }}</span>
              </div>

              <div class="rs-dev-action">
                <button v-if="d.is_active" class="rs-chip-danger" @click="revokeDevice(d)">吊销</button>
              </div>
            </div>
          </div>
        </template>

        <div class="perf-divider rs-card-foot">
          <span class="rs-bar-meta">END OF LEDGER</span>
          <span class="rs-bar-meta">在用 <b>{{ activeDeviceCount }}</b> · 已吊销 <b>{{ revokedCount }}</b></span>
        </div>
      </section>
    </main>

    <!-- ===== 三、会话记录 ===== -->
    <main v-else class="rs-body">
      <section class="rs-card">
        <div class="rs-card-head">
          <div>
            <span class="rs-panel-label">Session Log</span>
            <h3 class="rs-card-title">
              会话记录
              <span class="rs-count">本页 {{ logs.length }} 条</span>
            </h3>
            <p class="rs-card-hint">门内每一问每一答都留底；失败的那条会写明原因，点开看全文。</p>
          </div>
          <span class="rs-bar-meta">按时间倒序 · 单页 {{ logPageSize }} 条</span>
        </div>

        <div class="rs-log-toolbar">
          <span class="rs-pager-label">第 <b>{{ logPage }}</b> 页</span>
          <div class="rs-pager">
            <button
              class="icon-btn"
              :disabled="logPage <= 1 || logs.length === 0"
              title="上一页"
              aria-label="上一页"
              @click="logPage--; loadLogs()"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
            </button>
            <button
              class="icon-btn"
              :disabled="logs.length < logPageSize"
              title="下一页"
              aria-label="下一页"
              @click="logPage++; loadLogs()"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
            </button>
            <button class="icon-btn" title="刷新记录" aria-label="刷新记录" @click="loadLogs()">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/></svg>
            </button>
          </div>
        </div>

        <div v-if="logs.length === 0" class="rs-empty-box">
          <h4>暂无会话记录</h4>
          <p>远程设备发出第一条消息后，这里会按时间倒序留下角色、状态和内容；失败的那条也会留，并写明原因。</p>
        </div>

        <template v-else>
          <div class="rs-log-head">
            <span>时刻</span>
            <span>角色</span>
            <span>状态</span>
            <span>会话</span>
            <span>内容</span>
          </div>

          <div class="rs-log-rows">
            <div
              v-for="log in logs"
              :key="log.id"
              class="rs-log-row"
              role="button"
              tabindex="0"
              @click="openLogDetail(log)"
              @keydown.enter="openLogDetail(log)"
              @keydown.space.prevent="openLogDetail(log)"
            >
              <span class="rs-log-time">{{ formatLogTime(log.created_at) }}</span>
              <span class="rs-role" :class="{ agent: log.role !== 'user' }">
                {{ log.role === 'user' ? 'USER' : 'AGENT' }}
              </span>
              <span class="rs-stamp" :class="logStatusClass(log.status)">
                <i></i>{{ logStatusLabel(log.status) }}
              </span>
              <span class="rs-sess">#{{ log.session_id.slice(0, 8) }}</span>
              <div class="rs-log-main">
                <p class="rs-log-text">{{ log.content }}</p>
                <p v-if="log.error_message" class="rs-log-err">{{ log.error_message }}</p>
              </div>
            </div>
          </div>
        </template>

        <div class="perf-divider rs-card-foot">
          <span class="rs-bar-meta">END OF LOG</span>
          <span class="rs-bar-meta">本页 <b>{{ logs.length }}</b> 条 · 单页上限 <b>{{ logPageSize }}</b></span>
        </div>
      </section>
    </main>

    <!-- ===== 会话记录详情（只读，字段全部来自 remote_messages） ===== -->
    <Teleport to="body">
      <div v-if="showLogDetail" class="modal-overlay" @click.self="closeLogDetail">
        <div class="modal-card modal-lg rs-record-card" ref="logDetailModalRef" v-bind="logDetailModalAttrs">
          <div class="modal-header">
            <div>
              <span class="rs-modal-label">
                Session Record · {{ logDetail ? formatLogTime(logDetail.created_at) : '—' }}
              </span>
              <h3>会话记录</h3>
            </div>
            <button class="modal-close" aria-label="关闭" @click="closeLogDetail">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>
            </button>
          </div>

          <div v-if="logDetail">
            <div class="rs-record">
              <div class="rs-dl">
                <span>角色</span>
                <b>{{ logDetail.role === 'user' ? '用户来信' : 'Agent 回信' }}</b>
              </div>
              <div class="rs-dl">
                <span>状态</span>
                <b>
                  <span class="rs-stamp" :class="logStatusClass(logDetail.status)">
                    <i></i>{{ logStatusLabel(logDetail.status) }}
                  </span>
                </b>
              </div>
              <div class="rs-dl">
                <span>会话号</span>
                <b class="mono">{{ logDetail.session_id }}</b>
              </div>
              <div class="rs-dl">
                <span>设备</span>
                <b class="mono">{{ deviceLabelOf(logDetail) }}</b>
              </div>
              <div class="rs-dl">
                <span>发生时间</span>
                <b class="mono">{{ formatTime(logDetail.created_at) }}</b>
              </div>
              <div class="rs-dl">
                <span>消息 ID</span>
                <b class="mono">{{ logDetail.id }}</b>
              </div>
            </div>

            <div class="rs-block">
              <span class="rs-block-label">内容</span>
              <div class="rs-letter" :class="{ agent: logDetail.role !== 'user' }">{{ logDetail.content }}</div>
            </div>

            <div v-if="logDetail.error_message" class="rs-block">
              <span class="rs-block-label danger">错误信息</span>
              <div class="rs-letter err">{{ logDetail.error_message }}</div>
            </div>
          </div>

          <div class="modal-actions">
            <button class="btn-cancel" @click="closeLogDetail">关闭</button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- Toast -->
    <Transition name="rs-toast">
      <div v-if="showToast" class="rs-toast" :class="toastType">{{ toastMessage }}</div>
    </Transition>
  </div>
</template>

<style scoped>
/* ============================================================
   远程会话 · 门禁台
   - 页头 / 页签固定，内容区独立滚动（与通信模块同骨架）
   - 左右 28px 由 App.vue 的 .main-content 提供，这里不再写
   - 颜色一律走令牌，亮色默认 + [data-theme='dark'] 覆盖
   ============================================================ */

/* ═══════ 骨架 ═══════ */
.remote-session-view {
  display: flex;
  flex-direction: column;
  height: 100%;
  padding: 38px 0 0;   /* TitleBar 浮层让位 */
  overflow: hidden;
}

/* ═══════ 页头 ═══════ */
.rs-header {
  flex-shrink: 0;
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 24px;
  padding: 18px 0 14px;
  border-bottom: 1px solid var(--border);
}
.rs-head-main { min-width: 0; }
.brand-label {
  display: block;
  font-family: var(--mono);
  font-size: 10px;
  font-weight: 500;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--text-3);
  margin-bottom: 6px;
}
.rs-title-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.rs-title-row h2 {
  margin: 0;
  font-size: 20px;
  font-weight: 600;
  letter-spacing: -0.02em;
  line-height: 1.2;
  color: var(--text);
}

/* 门磁状态签：开=绿点 / 关=灰点 */
.rs-state-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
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
.rs-state-pill i {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--ok);
}
.rs-state-pill.off i { background: var(--text-3); }
.rs-head-meta {
  font-family: var(--mono);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.03em;
  color: var(--text-3);
  white-space: nowrap;
}
.page-sub {
  margin: 6px 0 0;
  max-width: 660px;
  font-size: 12px;
  line-height: 1.65;
  color: var(--text-3);
}
.page-sub b {
  font-family: var(--mono);
  font-weight: 500;
  color: var(--text-2);
  padding: 0 3px;
  border-radius: 3px;
  background: var(--chip-bg);
}
.rs-head-actions { display: flex; align-items: center; gap: 8px; flex: none; }

/* 门磁开关：页头唯一主操作 */
.rs-gate-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 30px;
  padding: 0 12px 0 10px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--panel);
  color: var(--text-2);
  font-size: 12.5px;
  white-space: nowrap;
  transition: border-color 0.12s, color 0.12s;
}
.rs-gate-btn:hover:not(:disabled) { border-color: var(--text-3); color: var(--text); }
.rs-gate-btn:disabled { opacity: 0.55; cursor: default; }

/* ═══════ 页签（下划线式） ═══════ */
.rs-tabs {
  flex-shrink: 0;
  display: flex;
  gap: 2px;
  border-bottom: 1px solid var(--border);
  overflow-x: auto;
  scrollbar-width: none;
}
.rs-tabs::-webkit-scrollbar { display: none; }
.rs-tab {
  position: relative;
  margin-bottom: -1px;
  padding: 9px 14px 10px;
  border: 0;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--text-2);
  font-size: 12.5px;
  white-space: nowrap;
  transition: color 0.12s;
}
.rs-tab:hover { color: var(--text); }
.rs-tab.active { color: var(--text); font-weight: 600; border-bottom-color: var(--accent); }

/* ═══════ 内容区 ═══════ */
.rs-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  scrollbar-gutter: stable;
  padding: 16px 0 28px;
}

/* ═══════ 通用卡片 ═══════ */
.rs-card {
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  background: var(--panel);
  box-shadow: var(--shadow-1);
  overflow: hidden;      /* 撕线页脚的缺口露底，父容器必须裁切 */
}
.rs-card + .rs-card { margin-top: 16px; }
.rs-card-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--border-soft);
  background: var(--panel-2);
}
.rs-card-body { padding: 14px; }
/* 撕线页脚必须通栏：左右留白交给 padding，
   这样 .perf-divider 的缺口圆心正好落在卡片边缘，被 overflow:hidden 裁成边上的半圆缺口 */
.rs-card-foot { margin: 0; padding: 9px 14px 11px; }

.rs-panel-label {
  display: block;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--text-3);
  margin-bottom: 5px;
}
.rs-card-title {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text);
}
.rs-count {
  padding: 1px 5px;
  border: 1px solid var(--border-soft);
  border-radius: 4px;
  background: var(--panel);
  font-family: var(--mono);
  font-size: 10px;
  font-weight: 500;
  color: var(--text-3);
}
.rs-card-hint { margin: 4px 0 0; font-size: 11.5px; line-height: 1.6; color: var(--text-3); }
.rs-bar-meta {
  flex: none;
  font-family: var(--mono);
  font-size: 10.5px;
  letter-spacing: 0.03em;
  color: var(--text-3);
}
.rs-bar-meta b { color: var(--text-2); font-weight: 500; }

/* ═══════ 签名单元：门禁盘 ═══════ */
.rs-board {
  margin-bottom: 16px;
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  background: var(--panel);
  box-shadow: var(--shadow-1);
  overflow: hidden;
}
.rs-board-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 14px;
  border-bottom: 1px solid var(--border-soft);
  background: var(--panel-2);
}
/* 门磁指示灯：开 = 强调色呼吸；关 = 灰点静止 */
.rs-rec-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent);
  animation: rsPulse 1.8s ease-in-out infinite;
}
@keyframes rsPulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.35; }
}
.rs-board-title { font-size: 12.5px; font-weight: 600; color: var(--text); }
.rs-board-id {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.14em;
  color: var(--text-3);
}
.rs-board-state {
  margin-left: auto;
  font-family: var(--mono);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.03em;
  color: var(--text-3);
}
.rs-board-state b { color: var(--text-2); font-weight: 500; }

.rs-board-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 300px;
  gap: 18px;
  padding: 16px 14px 14px;
}
.rs-col-label {
  display: block;
  margin-bottom: 9px;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--text-3);
}

/* 左：门牌地址清单 */
.rs-gate { min-width: 0; }
.rs-addr-list { display: flex; flex-direction: column; gap: 6px; }
.rs-addr-row {
  display: grid;
  grid-template-columns: 40px minmax(0, 1fr);
  align-items: center;
  gap: 10px;
  padding: 7px 10px;
  border: 1px solid var(--border-soft);
  border-radius: 8px;
  background: var(--panel-2);
}
.rs-addr-tag {
  padding-right: 8px;
  border-right: 1px solid var(--border-soft);
  font-family: var(--mono);
  font-size: 9.5px;
  letter-spacing: 0.1em;
  text-align: center;
  color: var(--text-3);
}
.rs-addr-val {
  overflow: hidden;
  font-family: var(--mono);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--text-2);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rs-note { margin: 9px 0 0; font-size: 11px; line-height: 1.6; color: var(--text-3); }

/* 虚线空槽：门关着 / 没有内容时用 */
.rs-slot {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  padding: 14px 12px;
  border: 1px dashed var(--border);
  border-radius: 8px;
  background: repeating-linear-gradient(
    135deg,
    transparent 0 6px,
    rgba(var(--accent-rgb), 0.03) 6px 12px
  );
  font-size: 11.5px;
  line-height: 1.6;
  text-align: center;
  color: var(--text-3);
}
.rs-slot-sm { margin-top: 10px; padding: 12px 10px; }

/* 右：在位设备结算列 */
.rs-settle {
  min-width: 0;
  padding-left: 18px;
  border-left: 1px dashed var(--border-soft);
}
.rs-big { display: flex; align-items: baseline; gap: 7px; }
.rs-big b {
  font-family: var(--mono);
  font-size: 30px;
  font-weight: 600;
  line-height: 1;
  letter-spacing: -0.03em;
  font-variant-numeric: tabular-nums;
  color: var(--text);
}
.rs-big span { font-size: 11px; color: var(--text-3); }
.rs-settle-mini {
  display: flex;
  gap: 14px;
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--border-soft);
  font-family: var(--mono);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  color: var(--text-3);
}
.rs-settle-mini b { color: var(--text-2); font-weight: 500; }

.rs-online-list { display: flex; flex-direction: column; gap: 5px; margin-top: 10px; }
.rs-online-row {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 5px 8px;
  border: 1px solid var(--border-soft);
  border-radius: 6px;
  background: var(--panel-2);
  font-size: 11.5px;
  color: var(--text-2);
}
.rs-online-row i {
  flex: none;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--ok);
}
.rs-online-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rs-online-row em {
  margin-left: auto;
  font-family: var(--mono);
  font-style: normal;
  font-size: 10.5px;
  color: var(--text-3);
}

/* ═══════ 门禁设置 ═══════ */
.rs-set-row { display: flex; align-items: flex-end; gap: 22px; flex-wrap: wrap; }
.rs-field { display: flex; flex-direction: column; gap: 5px; }
.rs-field label { font-size: 11px; letter-spacing: 0.02em; color: var(--text-3); }
.rs-field.port { width: 128px; }
.rs-field.port .form-input { width: 100%; }
/* 开关行本身是按钮（可键盘操作），视觉沿用全局 span.switch */
.rs-toggle-line {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 0 0 5px;
  border: 0;
  background: transparent;
  font-size: 12.5px;
  color: var(--text-2);
}
.rs-toggle-line:hover:not(:disabled) { color: var(--text); }
.rs-toggle-line:disabled { opacity: 0.55; cursor: default; }
.rs-set-actions { display: flex; align-items: center; gap: 12px; margin-top: 14px; }
.rs-hint { font-size: 11px; line-height: 1.6; color: var(--text-3); }

/* ═══════ 门规清单 ═══════ */
.rs-rules { display: flex; flex-direction: column; }
.rs-rule {
  display: grid;
  grid-template-columns: 24px minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  padding: 8px 0;
  border-top: 1px dashed var(--border-soft);
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-2);
}
.rs-rule:first-child { padding-top: 0; border-top: 0; }
.rs-rule-idx {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.06em;
  color: var(--text-3);
}
.rs-rule-tag {
  padding: 1px 5px;
  border: 1px solid var(--border-soft);
  border-radius: 4px;
  font-family: var(--mono);
  font-size: 9.5px;
  letter-spacing: 0.08em;
  color: var(--text-3);
  white-space: nowrap;
}

/* ═══════ 一次性访客卡 ═══════ */
.rs-pass-off { max-width: 560px; }
.rs-pass-body {
  display: grid;
  grid-template-columns: 200px minmax(0, 1fr);
  gap: 20px;
  align-items: start;
}
.rs-qr-frame {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 7px;
}
.rs-qr-img {
  width: 180px;
  height: 180px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: #fff;      /* 二维码必须白底，深色主题下也不能反色 */
}
.rs-qr-cap {
  font-family: var(--mono);
  font-size: 9.5px;
  letter-spacing: 0.06em;
  color: var(--text-3);
}
.rs-pass-col { display: flex; flex-direction: column; gap: 12px; min-width: 0; }

/* 有效期量规：剩余时长 + 按比例回收的轨道（宽度收住，不做通栏进度条） */
.rs-ttl { max-width: 380px; }
.rs-ttl-head { display: flex; align-items: baseline; gap: 8px; }
.rs-ttl-head b {
  font-family: var(--mono);
  font-size: 22px;
  font-weight: 600;
  letter-spacing: -0.02em;
  font-variant-numeric: tabular-nums;
  color: var(--text);
}
.rs-ttl-head b.warn { color: var(--warn); }
.rs-ttl-head span { font-size: 11px; color: var(--text-3); }
.rs-ttl-track {
  overflow: hidden;
  height: 4px;
  margin-top: 7px;
  border-radius: 99px;
  background: var(--border-soft);
}
.rs-ttl-track i {
  display: block;
  height: 100%;
  border-radius: 99px;
  background: var(--accent);
  transition: width 1s linear, background 0.2s;
}
.rs-ttl-track i.warn { background: var(--warn); }
.rs-ttl-ends {
  display: flex;
  justify-content: space-between;
  margin-top: 4px;
  font-family: var(--mono);
  font-size: 9.5px;
  letter-spacing: 0.04em;
  color: var(--text-3);
}

.rs-kv { display: flex; flex-direction: column; gap: 7px; }
.rs-kv-row {
  display: grid;
  grid-template-columns: 52px minmax(0, 1fr);
  align-items: baseline;
  gap: 10px;
  font-size: 11.5px;
}
.rs-kv-row > span { font-size: 11px; color: var(--text-3); }
.rs-kv-row > b {
  font-family: var(--mono);
  font-weight: 500;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--text-2);
  word-break: break-all;
}
.rs-pass-foot {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-top: 9px;
  border-top: 1px dashed var(--border-soft);
  font-size: 11px;
  line-height: 1.6;
  color: var(--text-3);
}

/* 邮戳式状态章：实线=已定 / 虚线=进行中 / 语义色描边=结果 */
.rs-stamp {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 18px;
  padding: 0 6px;
  border: 1px solid var(--border);
  border-radius: 4px;
  font-size: 10px;
  letter-spacing: 0.02em;
  color: var(--text-2);
  white-space: nowrap;
}
.rs-stamp i { width: 4px; height: 4px; border-radius: 50%; background: currentColor; }
.rs-stamp.dash { border-style: dashed; }
.rs-stamp.ok { border-color: color-mix(in srgb, var(--ok) 42%, var(--border)); color: var(--ok); }
.rs-stamp.warn { border-style: dashed; border-color: color-mix(in srgb, var(--warn) 48%, var(--border)); color: var(--warn); }
.rs-stamp.fail { border-color: color-mix(in srgb, var(--danger) 42%, var(--border)); color: var(--danger); }
.rs-stamp.mute { color: var(--text-3); }

/* ═══════ 门禁卡台账 ═══════ */
.rs-dev-head,
.rs-dev-row {
  display: grid;
  grid-template-columns: 32px minmax(0, 1fr) 96px 226px 58px;
  gap: 12px;
  align-items: center;
}
.rs-dev-head {
  padding: 10px 14px 8px;
  border-bottom: 1px solid var(--border-soft);
  font-family: var(--mono);
  font-size: 9.5px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--text-3);
}
.rs-dev-row {
  padding: 10px 14px;
  border-top: 1px solid var(--border-soft);
  transition: background 0.12s;
}
.rs-dev-row:first-child { border-top: 0; }
.rs-dev-row:hover { background: var(--panel-2); }
.rs-dev-row.revoked .rs-dev-name { color: var(--text-3); font-weight: 500; }
.rs-dev-idx {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.06em;
  color: var(--text-3);
}
.rs-dev-main-wrap { min-width: 0; }
.rs-dev-main { display: flex; align-items: center; gap: 8px; min-width: 0; }
.rs-dev-name {
  overflow: hidden;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rs-dev-sub {
  margin-top: 2px;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.03em;
  color: var(--text-3);
}
.rs-dev-stamp { justify-self: start; }
.rs-dev-times { display: flex; flex-direction: column; gap: 2px; }
.rs-dev-times span {
  font-family: var(--mono);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  color: var(--text-2);
  white-space: nowrap;
}
.rs-dev-times em {
  margin-right: 5px;
  font-style: normal;
  font-size: 9.5px;
  color: var(--text-3);
}
.rs-chip-danger {
  height: 26px;
  padding: 0 9px;
  border: 1px solid color-mix(in srgb, var(--danger) 34%, var(--border));
  border-radius: 6px;
  background: transparent;
  font-size: 11.5px;
  color: var(--danger);
  white-space: nowrap;
}
.rs-chip-danger:hover { background: var(--danger-soft); }

/* 空态（卡盒 / 记录共用）：一处居中的说明，不做整块灰底 */
.rs-empty-box {
  max-width: 420px;
  margin: 0 auto;
  padding: 34px 16px;
  text-align: center;
}
.rs-empty-box h4 {
  margin: 0 0 5px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-2);
}
.rs-empty-box p {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.7;
  color: var(--text-3);
}

/* ═══════ 会话记录 ═══════ */
.rs-log-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border-soft);
  background: var(--panel-2);
}
.rs-pager-label {
  font-family: var(--mono);
  font-size: 10.5px;
  letter-spacing: 0.04em;
  color: var(--text-3);
}
.rs-pager-label b { color: var(--text-2); font-weight: 500; }
.rs-pager { display: flex; align-items: center; gap: 4px; }

.rs-log-head,
.rs-log-row {
  display: grid;
  grid-template-columns: 128px 62px 84px 96px minmax(0, 1fr);
  gap: 12px;
  align-items: start;
}
.rs-log-head {
  padding: 10px 14px 8px;
  border-bottom: 1px solid var(--border-soft);
  font-family: var(--mono);
  font-size: 9.5px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--text-3);
}
.rs-log-row {
  padding: 11px 14px;
  border-top: 1px solid var(--border-soft);
  cursor: pointer;
  transition: background 0.12s;
}
.rs-log-row:first-child { border-top: 0; }
.rs-log-row:hover { background: var(--panel-2); }
.rs-log-row:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent) 55%, transparent);
  outline-offset: -2px;
}
/* 状态章不跟着网格列拉宽，保持邮戳尺寸 */
.rs-log-row > .rs-stamp { justify-self: start; }
.rs-log-time {
  font-family: var(--mono);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--text-2);
  white-space: nowrap;
}
.rs-role {
  justify-self: start;
  padding: 2px 6px;
  border: 1px solid var(--border-soft);
  border-radius: 4px;
  background: var(--panel-2);
  font-family: var(--mono);
  font-size: 9.5px;
  letter-spacing: 0.06em;
  color: var(--text-2);
  white-space: nowrap;
}
.rs-role.agent {
  border-color: color-mix(in srgb, var(--accent) 34%, var(--border));
  background: var(--accent-soft);
  color: var(--accent);
}
.rs-sess {
  align-self: center;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.02em;
  color: var(--text-3);
  white-space: nowrap;
}
.rs-log-main { min-width: 0; }
.rs-log-text {
  display: -webkit-box;
  overflow: hidden;
  margin: 0;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  font-size: 12px;
  line-height: 1.55;
  color: var(--text-2);
}
.rs-log-err {
  margin: 4px 0 0;
  padding-left: 8px;
  border-left: 2px solid color-mix(in srgb, var(--danger) 45%, transparent);
  font-size: 11px;
  line-height: 1.55;
  color: var(--danger);
}

/* ═══════ 会话记录详情弹窗 ═══════ */
.rs-record-card .modal-header { align-items: flex-start; }
.rs-modal-label {
  display: block;
  margin-bottom: 5px;
  font-family: var(--mono);
  font-size: 9.5px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--text-3);
}
.rs-record {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0 18px;
  margin: 12px 0 4px;
}
.rs-dl {
  display: flex;
  align-items: baseline;
  gap: 10px;
  padding: 7px 0;
  border-top: 1px dashed var(--border-soft);
  font-size: 11.5px;
}
.rs-dl > span { flex: none; width: 58px; font-size: 11px; color: var(--text-3); }
.rs-dl > b {
  min-width: 0;
  font-weight: 500;
  color: var(--text-2);
  word-break: break-all;
}
.rs-dl > b.mono { font-family: var(--mono); font-size: 11px; }
.rs-block { margin-top: 14px; }
.rs-block-label {
  display: block;
  margin-bottom: 6px;
  font-family: var(--mono);
  font-size: 9.5px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--text-3);
}
.rs-block-label.danger { color: var(--danger); }
.rs-letter {
  padding: 10px 12px;
  border: 1px solid var(--border-soft);
  border-radius: 8px;
  background: var(--panel-2);
  font-size: 12px;
  line-height: 1.75;
  color: var(--text-2);
  white-space: pre-wrap;
  word-break: break-word;
}
.rs-letter.agent { border-left: 2px solid var(--accent); background: var(--panel); }
.rs-letter.err {
  border-color: color-mix(in srgb, var(--danger) 32%, transparent);
  background: var(--danger-soft);
  color: var(--danger);
}

/* ═══════ Toast ═══════ */
.rs-toast {
  position: fixed;
  bottom: 28px;
  left: 50%;
  z-index: var(--z-toast, 100);
  transform: translateX(-50%);
  padding: 10px 22px;
  border-radius: 10px;
  font-size: 13.5px;
  font-weight: 600;
  color: #fff;
  box-shadow: var(--shadow-2);
}
.rs-toast.success { background: var(--ok); }
.rs-toast.error { background: var(--danger); }
.rs-toast.info { background: var(--text-2); }
.rs-toast-enter-active,
.rs-toast-leave-active { transition: opacity 0.25s ease, transform 0.25s ease; }
.rs-toast-enter-from,
.rs-toast-leave-to { opacity: 0; transform: translate(-50%, 8px); }

/* ═══════ 响应式 ═══════ */
@media (max-width: 1100px) {
  .rs-board-body { grid-template-columns: minmax(0, 1fr) 260px; }
  .rs-dev-head,
  .rs-dev-row { grid-template-columns: 32px minmax(0, 1fr) 96px 200px 54px; }
}

@media (max-width: 1024px) {
  .rs-qr-img { width: 160px; height: 160px; }
}

@media (max-width: 860px) {
  .rs-board-body { grid-template-columns: 1fr; gap: 14px; }
  .rs-settle {
    padding-top: 13px;
    padding-left: 0;
    border-top: 1px dashed var(--border-soft);
    border-left: 0;
  }
  .rs-settle-mini { max-width: 320px; }
  .rs-big b { font-size: 26px; }

  /* 台账在 860 以下折成三列，别为了保住一列时间而丢掉「配发 / 最后登录」 */
  .rs-dev-head { display: none; }
  .rs-dev-row {
    grid-template-columns: 26px minmax(0, 1fr) auto;
    row-gap: 6px;
  }
  .rs-dev-idx { grid-column: 1; grid-row: 1 / span 3; align-self: start; padding-top: 2px; }
  .rs-dev-main-wrap { grid-column: 2; grid-row: 1; }
  .rs-dev-stamp { grid-column: 2; grid-row: 2; }
  .rs-dev-times { grid-column: 2; grid-row: 3; flex-direction: row; flex-wrap: wrap; gap: 12px; }
  .rs-dev-action { grid-column: 3; grid-row: 1; }
}

@media (max-width: 760px) {
  .rs-header { flex-direction: column; align-items: flex-start; gap: 12px; }
  .page-sub { max-width: none; }
  .rs-head-actions { width: 100%; }
  .rs-head-actions .rs-gate-btn { width: 100%; height: 36px; justify-content: center; }

  /* 卡片头：标题与图标同一行，主操作独占一行 */
  .rs-card-head { flex-wrap: wrap; gap: 10px; }
  .rs-card-head > div { flex: 1 1 auto; min-width: 0; }
  .rs-card-head > .icon-btn { flex: none; margin-left: auto; }
  .rs-card-head > .chip,
  .rs-card-head > .btn-primary { flex: 0 0 100%; width: 100%; height: 34px; justify-content: center; }

  .rs-pass-body { grid-template-columns: 1fr; gap: 14px; }
  .rs-qr-frame { align-items: center; }

  /* 记录表：表头隐藏，行折三排 */
  .rs-log-head { display: none; }
  .rs-log-row {
    grid-template-columns: 1fr auto;
    row-gap: 5px;
    padding: 11px 12px;
  }
  .rs-log-time { grid-column: 1; grid-row: 1; }
  .rs-log-row .rs-role { grid-column: 1; grid-row: 2; }
  .rs-log-row > .rs-stamp { grid-column: 2; grid-row: 1; justify-self: end; }
  .rs-sess { grid-column: 2; grid-row: 2; justify-self: end; }
  .rs-log-main { grid-column: 1 / -1; grid-row: 3; }
  .rs-log-text { -webkit-line-clamp: 3; }

  .rs-set-row { gap: 14px; }
  .rs-field.port { width: 100%; }
  .rs-set-actions { flex-wrap: wrap; }
  .rs-set-actions .rs-hint { width: 100%; }
  .rs-set-actions .btn-primary { flex: 1; height: 34px; }
  .rs-rule { grid-template-columns: 20px minmax(0, 1fr); }
  .rs-rule-tag { display: none; }

  .rs-record { grid-template-columns: 1fr; }
  .rs-log-toolbar { flex-direction: column; align-items: flex-start; gap: 8px; }
}
</style>
