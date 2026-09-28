<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed } from 'vue';
import { useModalA11y } from '../../composables/useModalA11y';

// ========== 类型定义 ==========
interface EmailConfig {
  id: string;
  imap_server: string;
  imap_port: number;
  imap_username: string;
  imap_password: string;
  smtp_server: string;
  smtp_port: number;
  smtp_username: string;
  smtp_password: string;
  monitor_enabled: number;
  monitor_interval: number;
  mail_folder: string;
  allowed_senders: string;
  is_active: number;
}

interface MonitorStatus {
  isRunning: boolean;
  isEnabled: boolean;
  monitorInterval: number;
  lastCheckAt: string | null;
  nextCheckAt: string | null;
  successCount: number;
  failCount: number;
}

interface LogItem {
  id: string;
  direction: string;
  channel: string;
  sender: string;
  recipient: string;
  subject: string;
  content: string;
  message_id: string | null;
  reply_to_id: string | null;
  status: string;
  error_message: string | null;
  agent_response: string | null;
  received_at: string | null;
  processed_at: string | null;
  created_at: string;
}

// ========== 状态 ==========
const activeTab = ref<'overview' | 'config' | 'logs'>('overview');
const isLoading = ref(false);

// 监控状态
const monitorStatus = ref<MonitorStatus>({
  isRunning: false,
  isEnabled: false,
  monitorInterval: 300,
  lastCheckAt: null,
  nextCheckAt: null,
  successCount: 0,
  failCount: 0,
});

// 配置表单
const config = ref<EmailConfig | null>(null);
const hasConfig = ref(false);

// 配置表单字段
const formImapServer = ref('');
const formImapPort = ref(993);
const formImapUsername = ref('');
const formImapPassword = ref('');
const formSmtpServer = ref('');
const formSmtpPort = ref(465);
const formSmtpUsername = ref('');
const formSmtpPassword = ref('');
const formMonitorEnabled = ref(false);
const formMonitorInterval = ref(300);
const formMailFolder = ref('INBOX');
const formAllowedSenders = ref('');

// 密码可见性
const showImapPassword = ref(false);
const showSmtpPassword = ref(false);

// Toast 通知
const showToast = ref(false);
const toastMessage = ref('');
const toastType = ref<'success' | 'error' | 'info'>('success');
let toastTimeout: ReturnType<typeof setTimeout> | null = null;

function showNotification(message: string, type: 'success' | 'error' | 'info' = 'success') {
  if (toastTimeout) {
    clearTimeout(toastTimeout);
    toastTimeout = null;
  }
  toastMessage.value = message;
  toastType.value = type;
  showToast.value = true;
  toastTimeout = setTimeout(() => {
    showToast.value = false;
    toastTimeout = null;
  }, 3000);
}

// 连接测试
const testingImap = ref(false);
const testingSmtp = ref(false);
const testingAll = ref(false);
const imapTestResult = ref<{ success: boolean; error?: string } | null>(null);
const smtpTestResult = ref<{ success: boolean; error?: string } | null>(null);

// 日志
const logs = ref<LogItem[]>([]);
const logDirectionFilter = ref('');
const logStatusFilter = ref('');
const logCurrentPage = ref(1);
const logPageSize = 15;
const logTotalCount = ref(0);
const logClearing = ref(false);

// 日志详情
const showLogDetail = ref(false);
/** U-1: 日志详情弹窗 a11y 增强（焦点陷阱/Esc/焦点转移） */
const showLogDetailModalRef = ref<HTMLElement | null>(null);
const { modalAttrs: showLogDetailModalAttrs } = useModalA11y(showLogDetail, showLogDetailModalRef, closeLogDetail);
const logDetail = ref<LogItem | null>(null);

// 自动刷新定时器
let autoRefreshTimer: ReturnType<typeof setInterval> | null = null;

// ========== 计算属性 ==========
// 方向标签（图标改用模板内联 svg，去 emoji）
const directionLabels: Record<string, { label: string }> = {
  inbound: { label: '接收' },
  outbound: { label: '发送' },
};

// 状态标签色（令牌语义化：处理中=warn / 已处理=ok / 失败=danger）
const statusLabels: Record<string, { label: string; color: string }> = {
  pending: { label: '处理中', color: 'var(--warn)' },
  processed: { label: '已处理', color: 'var(--ok)' },
  failed: { label: '失败', color: 'var(--danger)' },
};

// 状态 → status-pill 语义类映射（ok/danger/running→warn）
const statusPillClass: Record<string, string> = {
  pending: 'running',
  processed: 'ok',
  failed: 'danger',
};

const totalProcessed = computed(() => monitorStatus.value.successCount + monitorStatus.value.failCount);
const failRate = computed(() => {
  if (totalProcessed.value === 0) return '0%';
  return ((monitorStatus.value.failCount / totalProcessed.value) * 100).toFixed(1) + '%';
});

const filteredLogs = computed(() => {
  let list = logs.value;
  if (logDirectionFilter.value) {
    list = list.filter(l => l.direction === logDirectionFilter.value);
  }
  if (logStatusFilter.value) {
    list = list.filter(l => l.status === logStatusFilter.value);
  }
  return list;
});

// 分页：总页数
const logTotalPages = computed(() => {
  if (logTotalCount.value <= 0) return 1;
  return Math.ceil(logTotalCount.value / logPageSize);
});

// 分页：页码列表（最多显示 7 个页码）
const logPageNumbers = computed(() => {
  const total = logTotalPages.value;
  const current = logCurrentPage.value;
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }
  const pages: number[] = [1];
  let start = Math.max(2, current - 2);
  let end = Math.min(total - 1, current + 2);
  if (current <= 3) {
    end = Math.min(5, total - 1);
  }
  if (current >= total - 2) {
    start = Math.max(total - 4, 2);
  }
  if (start > 2) pages.push(-1); // -1 表示省略号
  for (let i = start; i <= end; i++) pages.push(i);
  if (end < total - 1) pages.push(-2); // -2 表示省略号
  if (total > 1) pages.push(total);
  return pages;
});

// ========== 工具函数 ==========
function formatTime(dateStr: string | null): string {
  if (!dateStr) return '-';
  try {
    const d = new Date(dateStr);
    const now = new Date();
    const diffMs = now.getTime() - d.getTime();
    const diffMin = Math.floor(diffMs / 60000);
    const diffHour = Math.floor(diffMs / 3600000);
    const diffDay = Math.floor(diffMs / 86400000);

    if (diffMin < 1) return '刚刚';
    if (diffMin < 60) return `${diffMin}分钟前`;
    if (diffHour < 24) return `${diffHour}小时前`;
    if (diffDay < 7) return `${diffDay}天前`;
    return d.toLocaleDateString('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch {
    return dateStr;
  }
}

function formatInterval(seconds: number): string {
  if (seconds < 60) return `${seconds}秒`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}分钟`;
  return `${(seconds / 3600).toFixed(1)}小时`;
}

// ========== 数据加载 ==========
async function loadMonitorStatus() {
  try {
    monitorStatus.value = await window.electron.communication.getMonitorStatus();
  } catch (e) {
    console.error('[CommunicationView] Failed to load monitor status:', e);
  }
}

async function loadConfig() {
  try {
    const result = await window.electron.communication.getConfig();
    if (result) {
      config.value = result;
      hasConfig.value = true;
      // 填充表单
      formImapServer.value = result.imap_server || '';
      formImapPort.value = result.imap_port || 993;
      formImapUsername.value = result.imap_username || '';
      formImapPassword.value = result.imap_password || '';
      formSmtpServer.value = result.smtp_server || '';
      formSmtpPort.value = result.smtp_port || 465;
      formSmtpUsername.value = result.smtp_username || '';
      formSmtpPassword.value = result.smtp_password || '';
      formMonitorEnabled.value = !!result.monitor_enabled;
      formMonitorInterval.value = result.monitor_interval || 300;
      formMailFolder.value = result.mail_folder || 'INBOX';
      formAllowedSenders.value = result.allowed_senders || '';
    } else {
      hasConfig.value = false;
    }
  } catch (e) {
    console.error('[CommunicationView] Failed to load config:', e);
  }
}

async function loadLogs() {
  try {
    const filters: Record<string, any> = {
      direction: logDirectionFilter.value || undefined,
      status: logStatusFilter.value || undefined,
      limit: logPageSize,
      offset: (logCurrentPage.value - 1) * logPageSize,
    };
    const [result, count] = await Promise.all([
      window.electron.communication.listLogs(filters),
      window.electron.communication.getLogCount({
        direction: logDirectionFilter.value || undefined,
        status: logStatusFilter.value || undefined,
      }),
    ]);
    logs.value = result || [];
    logTotalCount.value = count || 0;
  } catch (e) {
    console.error('[CommunicationView] Failed to load logs:', e);
  }
}

async function loadRecentLogs() {
  try {
    const result = await window.electron.communication.listLogs({ limit: 5 });
    logs.value = result || [];
  } catch (e) {
    console.error('[CommunicationView] Failed to load recent logs:', e);
  }
}

// ========== 配置操作 ==========
async function saveConfig() {
  isLoading.value = true;
  try {
    const args = {
      imap_server: formImapServer.value,
      imap_port: formImapPort.value,
      imap_username: formImapUsername.value,
      imap_password: formImapPassword.value,
      smtp_server: formSmtpServer.value,
      smtp_port: formSmtpPort.value,
      smtp_username: formSmtpUsername.value,
      smtp_password: formSmtpPassword.value,
      monitor_enabled: formMonitorEnabled.value,
      monitor_interval: formMonitorInterval.value,
      mail_folder: formMailFolder.value,
      allowed_senders: formAllowedSenders.value,
    };

    let result;
    if (hasConfig.value) {
      result = await window.electron.communication.updateConfig(args);
    } else {
      result = await window.electron.communication.createConfig(args);
    }

    if (result.success) {
      showNotification('配置已保存', 'success');
      await loadConfig();
      await loadMonitorStatus();
    } else {
      showNotification(result.error || '保存配置失败', 'error');
    }
  } catch (e: any) {
    showNotification(e.message || '保存配置失败', 'error');
  } finally {
    isLoading.value = false;
  }
}

// ========== 连接测试 ==========
async function testConnection(type: 'imap' | 'smtp' | 'all') {
  if (type === 'imap' || type === 'all') testingImap.value = true;
  if (type === 'smtp' || type === 'all') testingSmtp.value = true;
  if (type === 'all') testingAll.value = true;

  imapTestResult.value = null;
  smtpTestResult.value = null;

  try {
    const result = await window.electron.communication.testConnection({
      test_type: type,
      imap_server: formImapServer.value,
      imap_port: formImapPort.value,
      imap_username: formImapUsername.value,
      imap_password: formImapPassword.value,
      smtp_server: formSmtpServer.value,
      smtp_port: formSmtpPort.value,
      smtp_username: formSmtpUsername.value,
      smtp_password: formSmtpPassword.value,
    });

    if (result.imap) imapTestResult.value = result.imap;
    if (result.smtp) smtpTestResult.value = result.smtp;
  } catch (e: any) {
    showNotification('连接测试失败: ' + e.message, 'error');
  } finally {
    testingImap.value = false;
    testingSmtp.value = false;
    testingAll.value = false;
  }
}

// ========== 监控控制 ==========
async function toggleMonitor() {
  try {
    if (monitorStatus.value.isRunning) {
      await window.electron.communication.stopMonitor();
      showNotification('邮件监控已停止', 'info');
    } else {
      const result = await window.electron.communication.startMonitor();
      if (result.success) {
        showNotification('邮件监控已启动', 'success');
      } else {
        showNotification(result.error || '启动监控失败', 'error');
      }
    }
    await loadMonitorStatus();
  } catch (e: any) {
    showNotification(e.message || '操作失败', 'error');
  }
}

// ========== 日志操作 ==========
async function viewLogDetail(log: LogItem) {
  try {
    const detail = await window.electron.communication.getLog(log.id);
    logDetail.value = detail;
    showLogDetail.value = true;
  } catch (e) {
    logDetail.value = log;
    showLogDetail.value = true;
  }
}

function closeLogDetail() {
  showLogDetail.value = false;
  logDetail.value = null;
}

// 切换日志页码
function goToLogPage(page: number) {
  if (page < 1 || page > logTotalPages.value) return;
  logCurrentPage.value = page;
  loadLogs();
}

// 筛选变化时重置到第 1 页
function onLogFilterChange() {
  logCurrentPage.value = 1;
  loadLogs();
}

// 清空所有日志
async function clearAllLogs() {
  logClearing.value = true;
  try {
    const result = await window.electron.communication.clearLogs();
    if (result.success) {
      showNotification('日志已清空', 'success');
      logCurrentPage.value = 1;
      await loadLogs();
    } else {
      showNotification(result.error || '清空日志失败', 'error');
    }
  } catch (e: any) {
    showNotification(e.message || '清空日志失败', 'error');
  } finally {
    logClearing.value = false;
  }
}

function switchTab(tab: 'overview' | 'config' | 'logs') {
  activeTab.value = tab;
  if (tab === 'overview') {
    loadMonitorStatus();
    loadRecentLogs();
  } else if (tab === 'config') {
    loadConfig();
  } else if (tab === 'logs') {
    loadLogs();
  }
}

// ========== 生命周期 ==========
onMounted(() => {
  loadMonitorStatus();
  loadConfig();
  loadRecentLogs();

  // 30秒自动刷新监控状态
  autoRefreshTimer = setInterval(() => {
    if (activeTab.value === 'overview') {
      loadMonitorStatus();
    }
  }, 30_000);

  // 监听监控事件
  window.electron.communication.onMonitorEvent((data: any) => {
    if (data.type === 'notification') {
      showNotification(data.message, 'info');
    }
    loadMonitorStatus();
  });
});

onUnmounted(() => {
  if (autoRefreshTimer) {
    clearInterval(autoRefreshTimer);
  }
  window.electron.communication.removeMonitorEventListener();
});
</script>

<template>
  <div class="communication-view">
    <!-- 顶部栏 -->
    <header class="comm-topbar">
      <div class="comm-brand">
        <span class="brand-label">COMMUNICATION</span>
        <h2>通信模块</h2>
      </div>
      <div class="topbar-actions">
        <!-- 监控开关（chip 语言：运行=ok 实心圆点 / 停止=danger 圆点，去 emoji） -->
        <button
          v-if="activeTab === 'overview'"
          class="btn-monitor"
          :class="{ running: monitorStatus.isRunning }"
          @click="toggleMonitor"
        >
          <i></i>{{ monitorStatus.isRunning ? '停止监控' : '启动监控' }}
        </button>
      </div>
    </header>

    <!-- 标签页切换 -->
    <div class="tab-bar">
      <button class="tab-btn" :class="{ active: activeTab === 'overview' }" @click="switchTab('overview')">通信总览</button>
      <button class="tab-btn" :class="{ active: activeTab === 'config' }" @click="switchTab('config')">Email 配置</button>
      <button class="tab-btn" :class="{ active: activeTab === 'logs' }" @click="switchTab('logs')">通信日志</button>
    </div>

    <!-- ===== 通信总览页 ===== -->
    <main v-if="activeTab === 'overview'" class="comm-content">
      <!-- 未配置提示 -->
      <div v-if="!hasConfig" class="state-block">
        <div class="empty-icon">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M2 7l10 6 10-6"/></svg>
        </div>
        <p class="empty-title">尚未配置 Email 服务</p>
        <p class="empty-hint">请先完成 Email 配置才能使用通信功能</p>
        <button class="btn-primary" @click="switchTab('config')">前往配置</button>
      </div>

      <template v-else>
        <!-- 统计卡片区 -->
        <div class="stats-grid">
          <!-- 监控状态卡片（挂全局 .card 底座，svg 替代 emoji 图标） -->
          <div class="stat-card card">
            <div class="stat-header">
              <span class="stat-icon">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M22 12h-4l-3 9L9 3l-3 9H2"/></svg>
              </span>
              <span class="stat-title">监控状态</span>
            </div>
            <div class="stat-value" :class="{ running: monitorStatus.isRunning }">
              {{ monitorStatus.isRunning ? '运行中' : '未运行' }}
            </div>
            <div class="stat-details">
              <span v-if="monitorStatus.lastCheckAt">上次检查: {{ formatTime(monitorStatus.lastCheckAt) }}</span>
              <span v-if="monitorStatus.nextCheckAt">下次检查: {{ formatTime(monitorStatus.nextCheckAt) }}</span>
              <span>频率: {{ formatInterval(monitorStatus.monitorInterval) }}</span>
            </div>
          </div>

          <!-- 成功处理卡片 -->
          <div class="stat-card card">
            <div class="stat-header">
              <span class="stat-icon ok">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg>
              </span>
              <span class="stat-title">成功处理</span>
            </div>
            <div class="stat-value success">{{ monitorStatus.successCount }}</div>
            <div class="stat-details">
              <span>总处理: {{ totalProcessed }}</span>
            </div>
          </div>

          <!-- 处理失败卡片 -->
          <div class="stat-card card">
            <div class="stat-header">
              <span class="stat-icon danger">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
              </span>
              <span class="stat-title">处理失败</span>
            </div>
            <div class="stat-value error">{{ monitorStatus.failCount }}</div>
            <div class="stat-details">
              <span>失败率: {{ failRate }}</span>
            </div>
          </div>
        </div>

        <!-- 快速操作区 -->
        <div class="quick-actions">
          <button class="action-card card card-hover" @click="switchTab('config')">
            <span class="action-icon">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 11-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 11-4 0v-.09a1.65 1.65 0 00-1-1.51 1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 11-2.83-2.83l.06-.06a1.65 1.65 0 00.33-1.82 1.65 1.65 0 00-1.51-1H3a2 2 0 110-4h.09a1.65 1.65 0 001.51-1 1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 112.83-2.83l.06.06a1.65 1.65 0 001.82.33h0a1.65 1.65 0 001-1.51V3a2 2 0 114 0v.09a1.65 1.65 0 001 1.51h0a1.65 1.65 0 001.82-.33l.06-.06a2 2 0 112.83 2.83l-.06.06a1.65 1.65 0 00-.33 1.82v0a1.65 1.65 0 001.51 1H21a2 2 0 110 4h-.09a1.65 1.65 0 00-1.51 1z"/></svg>
            </span>
            <span class="action-label">配置管理</span>
          </button>
          <button class="action-card card card-hover" @click="switchTab('logs')">
            <span class="action-icon">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>
            </span>
            <span class="action-label">查看日志</span>
          </button>
        </div>

        <!-- 最近通信记录 -->
        <div class="recent-section">
          <div class="section-header">
            <h3>最近通信</h3>
            <button class="btn-link" @click="switchTab('logs')">查看全部</button>
          </div>
          <div v-if="logs.length === 0" class="empty-logs">
            <p>暂无通信记录</p>
          </div>
          <div v-else class="recent-list">
            <div v-for="log in logs.slice(0, 5)" :key="log.id" class="recent-item" @click="viewLogDetail(log)">
              <!-- 方向图标（inbound=接收下箭头 / outbound=发送上箭头，svg 替代 emoji） -->
              <span class="direction-icon" :class="log.direction">
                <svg v-if="log.direction === 'outbound'" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 19V5M5 12l7-7 7 7"/></svg>
                <svg v-else width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 5v14M19 12l-7 7-7-7"/></svg>
              </span>
              <div class="recent-info">
                <span class="recent-subject">{{ log.subject }}</span>
                <div class="recent-meta">
                  <span class="status-pill" :class="statusPillClass[log.status] || 'neutral'">
                    <i></i>{{ statusLabels[log.status]?.label || log.status }}
                  </span>
                  <span class="recent-sender">{{ log.sender }}</span>
                  <span class="recent-time">{{ formatTime(log.created_at) }}</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </template>
    </main>

    <!-- ===== Email 配置页 ===== -->
    <main v-else-if="activeTab === 'config'" class="comm-content">
      <div class="config-form">
        <!-- IMAP 配置区（挂全局 .card 底座） -->
        <div class="config-section card">
          <h3 class="section-title">IMAP 配置（接收邮件）</h3>
          <div class="form-row">
            <div class="form-field flex-1">
              <label>服务器地址</label>
              <input v-model="formImapServer" type="text" placeholder="imap.example.com" class="form-input" />
            </div>
            <div class="form-field port-field">
              <label>端口</label>
              <input v-model.number="formImapPort" type="number" class="form-input" />
            </div>
          </div>
          <div class="form-field">
            <label>用户名</label>
            <input v-model="formImapUsername" type="text" placeholder="your@email.com" class="form-input" />
          </div>
          <div class="form-field">
            <label>密码 / 授权码</label>
            <div class="password-field">
              <input
                v-model="formImapPassword"
                :type="showImapPassword ? 'text' : 'password'"
                placeholder="邮箱密码或授权码"
                class="form-input"
              />
              <!-- 密码可见性切换（眼睛 svg 替代 emoji） -->
              <button class="btn-toggle-pw" @click="showImapPassword = !showImapPassword" :title="showImapPassword ? '隐藏密码' : '显示密码'">
                <svg v-if="showImapPassword" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17.94 17.94A10.07 10.07 0 0112 20c-7 0-11-8-11-8a18.45 18.45 0 015.06-5.94M9.9 4.24A9.12 9.12 0 0112 4c7 0 11 8 11 8a18.5 18.5 0 01-2.16 3.19m-6.72-1.07a3 3 0 11-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>
                <svg v-else width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
              </button>
            </div>
          </div>
          <div class="test-section">
            <button class="chip chip-sm" :disabled="testingImap || !formImapServer" @click="testConnection('imap')">
              {{ testingImap ? '测试中...' : '测试 IMAP 连接' }}
            </button>
            <div v-if="imapTestResult" class="test-result" :class="{ success: imapTestResult.success, fail: !imapTestResult.success }">
              <i class="result-dot"></i>{{ imapTestResult.success ? '连接成功' : imapTestResult.error }}
            </div>
          </div>
        </div>

        <!-- SMTP 配置区 -->
        <div class="config-section card">
          <h3 class="section-title">SMTP 配置（发送邮件）</h3>
          <div class="form-row">
            <div class="form-field flex-1">
              <label>服务器地址</label>
              <input v-model="formSmtpServer" type="text" placeholder="smtp.example.com" class="form-input" />
            </div>
            <div class="form-field port-field">
              <label>端口</label>
              <input v-model.number="formSmtpPort" type="number" class="form-input" />
            </div>
          </div>
          <div class="form-field">
            <label>用户名</label>
            <input v-model="formSmtpUsername" type="text" placeholder="your@email.com" class="form-input" />
          </div>
          <div class="form-field">
            <label>密码 / 授权码</label>
            <div class="password-field">
              <input
                v-model="formSmtpPassword"
                :type="showSmtpPassword ? 'text' : 'password'"
                placeholder="邮箱密码或授权码"
                class="form-input"
              />
              <button class="btn-toggle-pw" @click="showSmtpPassword = !showSmtpPassword" :title="showSmtpPassword ? '隐藏密码' : '显示密码'">
                <svg v-if="showSmtpPassword" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17.94 17.94A10.07 10.07 0 0112 20c-7 0-11-8-11-8a18.45 18.45 0 015.06-5.94M9.9 4.24A9.12 9.12 0 0112 4c7 0 11 8 11 8a18.5 18.5 0 01-2.16 3.19m-6.72-1.07a3 3 0 11-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>
                <svg v-else width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
              </button>
            </div>
          </div>
          <div class="test-section">
            <button class="chip chip-sm" :disabled="testingSmtp || !formSmtpServer" @click="testConnection('smtp')">
              {{ testingSmtp ? '测试中...' : '测试 SMTP 连接' }}
            </button>
            <div v-if="smtpTestResult" class="test-result" :class="{ success: smtpTestResult.success, fail: !smtpTestResult.success }">
              <i class="result-dot"></i>{{ smtpTestResult.success ? '连接成功' : smtpTestResult.error }}
            </div>
          </div>
        </div>

        <!-- 监控配置区 -->
        <div class="config-section card">
          <h3 class="section-title">监控配置</h3>
          <div class="form-row">
            <div class="form-field flex-1">
              <label>监控频率（秒）</label>
              <input v-model.number="formMonitorInterval" type="number" min="60" class="form-input" />
            </div>
            <div class="form-field flex-1">
              <label>邮件文件夹</label>
              <input v-model="formMailFolder" type="text" class="form-input" />
            </div>
          </div>
          <div class="form-field">
            <label class="toggle-label">
              <input type="checkbox" v-model="formMonitorEnabled" class="toggle-checkbox" />
              <span class="toggle-switch"></span>
              <span>启用邮件监控</span>
            </label>
          </div>
        </div>

        <!-- 发件人白名单区 -->
        <div class="config-section card">
          <h3 class="section-title">发件人白名单</h3>
          <div class="form-field">
            <textarea
              v-model="formAllowedSenders"
              placeholder="允许的发件人邮箱，逗号分隔或每行一个。留空表示允许所有发件人。"
              class="form-textarea"
              rows="3"
            ></textarea>
            <p class="field-hint">建议设置白名单，避免处理恶意邮件</p>
          </div>
        </div>

        <!-- 操作按钮（挂全局 .btn-save / .chip） -->
        <div class="config-actions">
          <button class="chip" :disabled="testingAll" @click="testConnection('all')">
            {{ testingAll ? '测试中...' : '测试所有连接' }}
          </button>
          <button
            class="btn-save"
            :disabled="!formImapServer || !formSmtpServer || isLoading"
            @click="saveConfig"
          >
            {{ isLoading ? '保存中...' : '保存配置' }}
          </button>
        </div>
      </div>
    </main>

    <!-- ===== 通信日志页 ===== -->
    <main v-else class="comm-content">
      <!-- 筛选栏（select 挂全局 .form-select） -->
      <div class="log-filter-bar">
        <select v-model="logDirectionFilter" class="form-select" @change="onLogFilterChange()">
          <option value="">全部方向</option>
          <option value="inbound">接收</option>
          <option value="outbound">发送</option>
        </select>
        <select v-model="logStatusFilter" class="form-select" @change="onLogFilterChange()">
          <option value="">全部状态</option>
          <option value="processed">已处理</option>
          <option value="pending">处理中</option>
          <option value="failed">失败</option>
        </select>
        <button class="icon-btn" @click="loadLogs()" title="刷新">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M23 4v6h-6M1 20v-6h6"/><path d="M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15"/></svg>
        </button>
        <div class="filter-spacer"></div>
        <span class="log-count-label">共 {{ logTotalCount }} 条</span>
        <button
          class="chip chip-sm btn-danger-ghost"
          :disabled="logClearing || logTotalCount === 0"
          @click="clearAllLogs"
        >
          {{ logClearing ? '清空中...' : '清空日志' }}
        </button>
      </div>

      <div v-if="filteredLogs.length === 0" class="state-block">
        <div class="empty-icon">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>
        </div>
        <p class="empty-title">暂无通信日志</p>
        <p class="empty-hint">邮件处理后将在此显示日志记录</p>
      </div>

      <template v-else>
        <div class="log-list">
          <div v-for="log in filteredLogs" :key="log.id" class="log-card">
            <div class="log-left">
              <span class="direction-icon" :class="log.direction">
                <svg v-if="log.direction === 'outbound'" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 19V5M5 12l7-7 7 7"/></svg>
                <svg v-else width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 5v14M19 12l-7 7-7-7"/></svg>
              </span>
              <div class="log-info">
                <span class="log-subject">{{ log.subject }}</span>
                <div class="log-meta">
                  <span class="status-pill" :class="statusPillClass[log.status] || 'neutral'">
                    <i></i>{{ statusLabels[log.status]?.label || log.status }}
                  </span>
                  <span class="meta-item">{{ log.direction === 'inbound' ? '来自' : '发至' }}: {{ log.direction === 'inbound' ? log.sender : log.recipient }}</span>
                  <span class="meta-item">{{ formatTime(log.created_at) }}</span>
                </div>
                <p v-if="log.error_message" class="log-error">{{ log.error_message }}</p>
              </div>
            </div>
            <button class="chip chip-sm" @click="viewLogDetail(log)">查看</button>
          </div>
        </div>

        <!-- 分页控件 -->
        <div v-if="logTotalPages > 1" class="pagination">
          <button
            class="page-btn"
            :disabled="logCurrentPage <= 1"
            @click="goToLogPage(logCurrentPage - 1)"
          >‹</button>
          <template v-for="p in logPageNumbers" :key="p">
            <span v-if="p < 0" class="page-ellipsis">…</span>
            <button
              v-else
              class="page-btn"
              :class="{ active: p === logCurrentPage }"
              @click="goToLogPage(p)"
            >{{ p }}</button>
          </template>
          <button
            class="page-btn"
            :disabled="logCurrentPage >= logTotalPages"
            @click="goToLogPage(logCurrentPage + 1)"
          >›</button>
        </div>
      </template>
    </main>

    <!-- ===== Toast 通知（语义色圆点替代 emoji 图标） ===== -->
    <Teleport to="body">
      <Transition name="toast">
        <div v-if="showToast" class="toast-container" :class="toastType">
          <i class="toast-dot"></i>
          <span class="toast-message">{{ toastMessage }}</span>
        </div>
      </Transition>
    </Teleport>

    <!-- ===== 日志详情弹窗 ===== -->
    <Teleport to="body">
      <div v-if="showLogDetail" class="modal-overlay" @click.self="closeLogDetail">
        <div class="modal-card modal-lg" ref="showLogDetailModalRef" v-bind="showLogDetailModalAttrs">
          <div class="modal-header">
            <h3>通信详情</h3>
            <button class="modal-close" @click="closeLogDetail">✕</button>
          </div>

          <div v-if="logDetail" class="log-detail">
            <div class="detail-meta">
              <div class="detail-row">
                <span class="detail-label">方向</span>
                <span class="detail-value">{{ directionLabels[logDetail.direction]?.label || logDetail.direction }}</span>
              </div>
              <div class="detail-row">
                <span class="detail-label">状态</span>
                <span class="detail-value" :style="{ color: statusLabels[logDetail.status]?.color }">
                  {{ statusLabels[logDetail.status]?.label || logDetail.status }}
                </span>
              </div>
              <div class="detail-row">
                <span class="detail-label">发件人</span>
                <span class="detail-value">{{ logDetail.sender }}</span>
              </div>
              <div class="detail-row">
                <span class="detail-label">收件人</span>
                <span class="detail-value">{{ logDetail.recipient }}</span>
              </div>
              <div class="detail-row">
                <span class="detail-label">接收时间</span>
                <span class="detail-value">{{ logDetail.received_at ? new Date(logDetail.received_at).toLocaleString('zh-CN') : '-' }}</span>
              </div>
              <div class="detail-row">
                <span class="detail-label">处理时间</span>
                <span class="detail-value">{{ logDetail.processed_at ? new Date(logDetail.processed_at).toLocaleString('zh-CN') : '-' }}</span>
              </div>
            </div>

            <div class="detail-section">
              <span class="detail-label">邮件主题</span>
              <p class="detail-text">{{ logDetail.subject }}</p>
            </div>

            <div class="detail-section">
              <span class="detail-label">邮件内容</span>
              <div class="detail-content-box">{{ logDetail.content }}</div>
            </div>

            <div v-if="logDetail.agent_response" class="detail-section">
              <span class="detail-label">Agent 响应</span>
              <div class="detail-content-box agent-response">{{ logDetail.agent_response }}</div>
            </div>

            <div v-if="logDetail.error_message" class="detail-section">
              <span class="detail-label error-label">错误信息</span>
              <p class="detail-text error-text">{{ logDetail.error_message }}</p>
            </div>
          </div>

          <div class="modal-actions">
            <button class="btn-cancel" @click="closeLogDetail">关闭</button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
/* ========== 布局（TitleBar 让位：padding-top 38px，左右由 App 外壳提供） ========== */
.communication-view {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding-top: 38px;
}

/* ========== 顶部栏（page-title 语言） ========== */
.comm-topbar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 28px 0;
}

.comm-brand {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.brand-label {
  font-size: var(--fs-xs);
  letter-spacing: 1.5px;
  text-transform: uppercase;
  color: var(--text-3);
}

.comm-brand h2 {
  font-size: 16px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text);
}

.topbar-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

/* 监控开关（chip 语义语言：圆点指示状态） */
.btn-monitor {
  display: flex;
  align-items: center;
  gap: 7px;
  height: 28px;
  padding: 0 11px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--panel);
  color: var(--text-2);
  font-size: var(--fs-sm);
  font-family: inherit;
  cursor: pointer;
  transition: border-color 0.12s, color 0.12s;
  white-space: nowrap;
}

.btn-monitor i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--danger);
  flex: none;
}

/* 运行中：ok 色呼吸点 */
.btn-monitor.running i {
  background: var(--ok);
  animation: kikoPulse 1.6s ease-in-out infinite;
}

.btn-monitor.running {
  color: var(--ok);
  border-color: var(--ok);
}

/* 呼吸点动画（运行中指示） */
@keyframes kikoPulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.45; }
}

.btn-monitor:hover {
  border-color: var(--text-3);
  color: var(--text);
}

/* ========== 标签页（下划线式，同 heartbeat/设置页语言） ========== */
.tab-bar {
  flex-shrink: 0;
  display: flex;
  gap: 4px;
  padding: 6px 28px 0;
  border-bottom: 1px solid var(--border-soft);
}

.tab-btn {
  padding: 10px 13px;
  border: none;
  border-bottom: 2px solid transparent;
  margin-bottom: -1px;
  background: transparent;
  color: var(--text-2);
  font-size: var(--fs-base);
  font-family: inherit;
  cursor: pointer;
  transition: color 0.12s;
  white-space: nowrap;
}

.tab-btn.active {
  color: var(--text);
  font-weight: 600;
  border-bottom-color: var(--accent);
}

.tab-btn:hover:not(.active) {
  color: var(--text);
}

/* ========== 内容区 ========== */
.comm-content {
  flex: 1;
  overflow-y: auto;
  padding: 16px 0 24px;
}

/* ========== 状态提示（svg 图标 + 令牌化） ========== */
.state-block {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 60px 0;
  color: var(--text-3);
  gap: 12px;
}

.empty-icon {
  color: var(--text-3);
  opacity: 0.7;
}

.empty-title {
  font-size: var(--fs-md);
  color: var(--text-2);
}

.empty-hint {
  font-size: var(--fs-sm);
}

/* ========== 统计卡片（挂全局 .card 底座，本地仅布局与语义色） ========== */
.stats-grid {
  display: grid;
  grid-template-columns: 1fr 1fr 1fr;
  gap: 12px;
  margin-bottom: 20px;
}

.stat-card {
  padding: 16px;
}

.stat-header {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-bottom: 8px;
}

/* svg 图标语义色（中性/ok/danger） */
.stat-icon {
  display: flex;
  align-items: center;
  color: var(--text-3);
  flex: none;
}

.stat-icon.ok {
  color: var(--ok);
}

.stat-icon.danger {
  color: var(--danger);
}

.stat-title {
  font-size: var(--fs-sm);
  color: var(--text-3);
}

.stat-value {
  font-family: var(--mono);
  font-size: var(--fs-2xl);
  font-weight: 600;
  letter-spacing: -0.02em;
  color: var(--text);
  margin-bottom: 6px;
}

.stat-value.running {
  color: var(--ok);
}

.stat-value.success {
  color: var(--ok);
}

.stat-value.error {
  color: var(--danger);
}

.stat-details {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: var(--fs-sm);
  color: var(--text-3);
}

/* ========== 快速操作（挂全局 .card.card-hover） ========== */
.quick-actions {
  display: flex;
  gap: 12px;
  margin-bottom: 20px;
}

.action-card {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 14px 16px;
  cursor: pointer;
  font-family: inherit;
  color: var(--text);
}

.action-icon {
  display: flex;
  align-items: center;
  color: var(--text-3);
  flex: none;
}

.action-label {
  font-size: var(--fs-base);
}

/* ========== 最近通信 ========== */
.recent-section {
  margin-top: 4px;
}

.section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}

.section-header h3 {
  font-size: var(--fs-md);
  font-weight: 500;
  color: var(--text);
}

.btn-link {
  background: none;
  border: none;
  color: var(--accent);
  font-size: var(--fs-sm);
  cursor: pointer;
  font-family: inherit;
}

.btn-link:hover {
  text-decoration: underline;
}

.empty-logs {
  text-align: center;
  padding: 24px;
  color: var(--text-3);
  font-size: var(--fs-base);
}

.recent-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.recent-item {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 12px;
  border-radius: var(--r-md);
  border: 1px solid var(--border);
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease;
}

.recent-item:hover {
  background: var(--hover);
  border-color: var(--text-3);
}

/* 方向图标（inbound=接收 ok / outbound=发送 accent） */
.direction-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: var(--r-sm);
  flex-shrink: 0;
  margin-top: 1px;
  color: var(--ok);
  background: var(--ok-soft);
}

.direction-icon.outbound {
  color: var(--accent);
  background: var(--accent-soft);
}

.recent-info {
  flex: 1;
  min-width: 0;
}

.recent-subject {
  font-size: var(--fs-base);
  color: var(--text);
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.recent-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 4px;
  font-size: var(--fs-sm);
  color: var(--text-3);
}

.recent-sender {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.recent-time {
  white-space: nowrap;
}

/* ========== 配置表单（挂全局 .card/.form-* 底座） ========== */
.config-form {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.config-section {
  padding: 18px;
}

/* 分节标题（card-label 语言） */
.section-title {
  font-size: var(--fs-sm);
  font-weight: 500;
  color: var(--text-2);
  margin-bottom: 14px;
}

/* 布局修饰（结构样式由全局 .form-row/.form-field 提供） */
.form-field.flex-1 {
  flex: 1;
}

.form-field.port-field {
  width: 110px;
  flex-shrink: 0;
}

/* 密码框 + 可见性切换 */
.password-field {
  position: relative;
}

.password-field .form-input {
  padding-right: 40px;
}

.btn-toggle-pw {
  position: absolute;
  right: 8px;
  top: 50%;
  transform: translateY(-50%);
  display: flex;
  align-items: center;
  background: none;
  border: none;
  color: var(--text-3);
  cursor: pointer;
  padding: 4px;
}

.btn-toggle-pw:hover {
  color: var(--text);
}

.field-hint {
  font-size: var(--fs-sm);
  color: var(--text-3);
  margin-top: 4px;
}

/* 开关（令牌化：track-off/border-soft） */
.toggle-label {
  display: flex;
  align-items: center;
  gap: 12px;
  cursor: pointer;
  font-size: var(--fs-base);
  color: var(--text);
  padding: 8px 0;
}

.toggle-checkbox {
  position: absolute;
  opacity: 0;
  width: 0;
  height: 0;
  pointer-events: none;
}

.toggle-switch {
  display: inline-block;
  width: 44px;
  height: 24px;
  border-radius: 99px;
  background: var(--track-off);
  position: relative;
  transition: background 0.25s ease;
  flex-shrink: 0;
  vertical-align: middle;
  cursor: pointer;
  border: 1px solid var(--border-soft);
}

.toggle-switch::after {
  content: '';
  position: absolute;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--panel);
  top: 2px;
  left: 3px;
  transition: all 0.25s ease;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.3);
}

.toggle-checkbox:checked + .toggle-switch {
  background: var(--accent);
  border-color: var(--accent);
}

.toggle-checkbox:checked + .toggle-switch::after {
  transform: translateX(19px);
  background: #fff;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.2);
}

/* 测试区（按钮挂全局 .chip，结果用语义圆点） */
.test-section {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 4px;
}

.test-result {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--fs-sm);
  color: var(--text-2);
}

.test-result .result-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--text-3);
  display: block;
  flex: none;
}

.test-result.success {
  color: var(--ok);
}

.test-result.success .result-dot {
  background: var(--ok);
}

.test-result.fail {
  color: var(--danger);
}

.test-result.fail .result-dot {
  background: var(--danger);
}

/* 操作按钮区（.btn-save/.chip 全局接管样式） */
.config-actions {
  display: flex;
  gap: 12px;
  justify-content: flex-end;
  padding-top: 8px;
}

/* ========== 日志筛选（select 挂全局 .form-select，按钮挂 .icon-btn/.chip） ========== */
.log-filter-bar {
  display: flex;
  gap: 10px;
  margin-bottom: 16px;
  align-items: center;
}

/* 覆盖全局 .form-select 的 width:100%，筛选场景按内容自适应 */
.log-filter-bar .form-select {
  width: auto;
}

.filter-spacer {
  flex: 1;
}

.log-count-label {
  font-size: var(--fs-sm);
  color: var(--text-3);
  white-space: nowrap;
}

/* 清空日志：danger 色幽灵按钮（挂 .chip 基础形态） */
.btn-danger-ghost {
  color: var(--danger);
  border-color: var(--danger);
}

.btn-danger-ghost:hover:not(:disabled) {
  background: var(--danger-soft);
  border-color: var(--danger);
  color: var(--danger);
}

.btn-danger-ghost:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* ========== 分页 ========== */
.pagination {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  margin-top: 20px;
  padding: 8px 0;
}

.page-btn {
  min-width: 32px;
  height: 32px;
  padding: 0 8px;
  border-radius: var(--r-sm);
  border: 1px solid var(--border);
  background: transparent;
  color: var(--text-2);
  font-family: var(--mono);
  font-size: var(--fs-sm);
  cursor: pointer;
  transition: border-color 0.12s, color 0.12s;
  display: flex;
  align-items: center;
  justify-content: center;
}

.page-btn:hover:not(:disabled):not(.active) {
  border-color: var(--text-3);
  color: var(--text);
}

.page-btn.active {
  background: var(--accent);
  border-color: var(--accent);
  color: #fff;
  font-weight: 500;
}

.page-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.page-ellipsis {
  width: 32px;
  text-align: center;
  color: var(--text-3);
  font-size: var(--fs-md);
  user-select: none;
}

/* ========== 日志列表 ========== */
.log-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.log-card {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  padding: 12px 14px;
  border-radius: var(--r-md);
  border: 1px solid var(--border);
  transition: background 0.15s, border-color 0.15s;
}

.log-card:hover {
  background: var(--hover);
  border-color: var(--text-3);
}

.log-left {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  flex: 1;
  min-width: 0;
}

.log-info {
  flex: 1;
  min-width: 0;
}

.log-subject {
  font-size: var(--fs-base);
  color: var(--text);
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.log-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 4px;
  font-size: var(--fs-sm);
  color: var(--text-3);
}

.meta-item {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.log-error {
  font-size: var(--fs-sm);
  color: var(--danger);
  margin-top: 4px;
}

/* ========== 弹窗（挂全局 modal 全套，本地仅覆盖三段式布局） ========== */
.modal-card.modal-lg {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 0;
}

.modal-card.modal-lg .modal-header {
  margin-bottom: 0;
  padding: 14px 20px;
  border-bottom: 1px solid var(--border-soft);
}

.modal-card.modal-lg .modal-actions {
  margin-top: 0;
  padding: 12px 20px;
  border-top: 1px solid var(--border-soft);
}

.log-detail {
  padding: 18px 20px;
  overflow-y: auto;
  flex: 1;
}

.detail-meta {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
  margin-bottom: 16px;
}

.detail-row {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.detail-label {
  font-size: var(--fs-sm);
  color: var(--text-3);
}

.detail-label.error-label {
  color: var(--danger);
}

.detail-value {
  font-size: var(--fs-base);
  color: var(--text);
}

.detail-section {
  margin-bottom: 14px;
}

.detail-text {
  font-size: var(--fs-base);
  color: var(--text);
  margin-top: 4px;
}

.detail-content-box {
  margin-top: 4px;
  padding: 12px;
  border-radius: var(--r-sm);
  background: var(--panel-2);
  border: 1px solid var(--border);
  font-size: var(--fs-base);
  color: var(--text);
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 200px;
  overflow-y: auto;
}

.agent-response {
  border-color: var(--accent);
  border-style: dashed;
}

.error-text {
  color: var(--danger);
}

/* ========== Toast 通知（语义色圆点） ========== */
.toast-container {
  position: fixed;
  top: 24px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 18px;
  border-radius: var(--r-md);
  background: var(--panel);
  border: 1px solid var(--border);
  box-shadow: var(--shadow-2);
  z-index: var(--z-overlay);
  font-size: var(--fs-sm);
  color: var(--text);
  pointer-events: auto;
}

.toast-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--text-3);
  flex-shrink: 0;
  display: block;
}

.toast-container.success {
  border-color: var(--ok);
}

.toast-container.success .toast-dot {
  background: var(--ok);
}

.toast-container.error {
  border-color: var(--danger);
}

.toast-container.error .toast-dot {
  background: var(--danger);
}

.toast-container.info {
  border-color: var(--accent);
}

.toast-container.info .toast-dot {
  background: var(--accent);
}

.toast-message {
  white-space: nowrap;
}

.toast-enter-active {
  transition: all 0.3s ease;
}

.toast-leave-active {
  transition: all 0.25s ease;
}

.toast-enter-from {
  opacity: 0;
  transform: translateX(-50%) translateY(-16px);
}

.toast-leave-to {
  opacity: 0;
  transform: translateX(-50%) translateY(-16px);
}
</style>
