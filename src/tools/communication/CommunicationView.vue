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
const directionLabels: Record<string, { label: string; icon: string }> = {
  inbound: { label: '接收', icon: '📥' },
  outbound: { label: '发送', icon: '📤' },
};

const statusLabels: Record<string, { label: string; color: string }> = {
  pending: { label: '处理中', color: 'var(--warning)' },
  processed: { label: '已处理', color: 'var(--success)' },
  failed: { label: '失败', color: 'var(--error)' },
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
        <button
          v-if="activeTab === 'overview'"
          class="btn-monitor"
          :class="{ running: monitorStatus.isRunning }"
          @click="toggleMonitor"
        >
          {{ monitorStatus.isRunning ? '⏹ 停止监控' : '▶ 启动监控' }}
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
        <div class="empty-icon">📧</div>
        <p class="empty-title">尚未配置 Email 服务</p>
        <p class="empty-hint">请先完成 Email 配置才能使用通信功能</p>
        <button class="btn-primary" @click="switchTab('config')">前往配置</button>
      </div>

      <template v-else>
        <!-- 统计卡片区 -->
        <div class="stats-grid">
          <!-- 监控状态卡片 -->
          <div class="stat-card">
            <div class="stat-header">
              <span class="stat-icon">📡</span>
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
          <div class="stat-card">
            <div class="stat-header">
              <span class="stat-icon">✅</span>
              <span class="stat-title">成功处理</span>
            </div>
            <div class="stat-value success">{{ monitorStatus.successCount }}</div>
            <div class="stat-details">
              <span>总处理: {{ totalProcessed }}</span>
            </div>
          </div>

          <!-- 处理失败卡片 -->
          <div class="stat-card">
            <div class="stat-header">
              <span class="stat-icon">❌</span>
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
          <button class="action-card" @click="switchTab('config')">
            <span class="action-icon">⚙️</span>
            <span class="action-label">配置管理</span>
          </button>
          <button class="action-card" @click="switchTab('logs')">
            <span class="action-icon">📋</span>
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
              <span class="direction-icon">{{ directionLabels[log.direction]?.icon || '📧' }}</span>
              <div class="recent-info">
                <span class="recent-subject">{{ log.subject }}</span>
                <div class="recent-meta">
                  <span class="status-tag" :style="{ color: statusLabels[log.status]?.color }">
                    {{ statusLabels[log.status]?.label || log.status }}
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
        <!-- IMAP 配置区 -->
        <div class="config-section">
          <h3 class="section-title">📥 IMAP 配置（接收邮件）</h3>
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
              <button class="btn-toggle-pw" @click="showImapPassword = !showImapPassword">
                {{ showImapPassword ? '🙈' : '👁️' }}
              </button>
            </div>
          </div>
          <div class="test-section">
            <button class="btn-test" :disabled="testingImap || !formImapServer" @click="testConnection('imap')">
              {{ testingImap ? '测试中...' : '测试 IMAP 连接' }}
            </button>
            <div v-if="imapTestResult" class="test-result" :class="{ success: imapTestResult.success, fail: !imapTestResult.success }">
              {{ imapTestResult.success ? '✅ 连接成功' : `❌ ${imapTestResult.error}` }}
            </div>
          </div>
        </div>

        <!-- SMTP 配置区 -->
        <div class="config-section">
          <h3 class="section-title">📤 SMTP 配置（发送邮件）</h3>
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
              <button class="btn-toggle-pw" @click="showSmtpPassword = !showSmtpPassword">
                {{ showSmtpPassword ? '🙈' : '👁️' }}
              </button>
            </div>
          </div>
          <div class="test-section">
            <button class="btn-test" :disabled="testingSmtp || !formSmtpServer" @click="testConnection('smtp')">
              {{ testingSmtp ? '测试中...' : '测试 SMTP 连接' }}
            </button>
            <div v-if="smtpTestResult" class="test-result" :class="{ success: smtpTestResult.success, fail: !smtpTestResult.success }">
              {{ smtpTestResult.success ? '✅ 连接成功' : `❌ ${smtpTestResult.error}` }}
            </div>
          </div>
        </div>

        <!-- 监控配置区 -->
        <div class="config-section">
          <h3 class="section-title">⏱ 监控配置</h3>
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
        <div class="config-section">
          <h3 class="section-title">🛡 发件人白名单</h3>
          <div class="form-field">
            <textarea
              v-model="formAllowedSenders"
              placeholder="允许的发件人邮箱，逗号分隔或每行一个。留空表示允许所有发件人。"
              class="form-textarea"
              rows="3"
            ></textarea>
            <p class="field-hint">⚠️ 建议设置白名单，避免处理恶意邮件</p>
          </div>
        </div>

        <!-- 操作按钮 -->
        <div class="config-actions">
          <button class="btn-test-all" :disabled="testingAll" @click="testConnection('all')">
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
      <!-- 筛选栏 -->
      <div class="log-filter-bar">
        <select v-model="logDirectionFilter" class="filter-select" @change="onLogFilterChange()">
          <option value="">全部方向</option>
          <option value="inbound">接收</option>
          <option value="outbound">发送</option>
        </select>
        <select v-model="logStatusFilter" class="filter-select" @change="onLogFilterChange()">
          <option value="">全部状态</option>
          <option value="processed">已处理</option>
          <option value="pending">处理中</option>
          <option value="failed">失败</option>
        </select>
        <button class="btn-refresh" @click="loadLogs()" title="刷新">↻</button>
        <div class="filter-spacer"></div>
        <span class="log-count-label">共 {{ logTotalCount }} 条</span>
        <button
          class="btn-clear-logs"
          :disabled="logClearing || logTotalCount === 0"
          @click="clearAllLogs"
        >
          {{ logClearing ? '清空中...' : '🗑 清空日志' }}
        </button>
      </div>

      <div v-if="filteredLogs.length === 0" class="state-block">
        <div class="empty-icon">📋</div>
        <p class="empty-title">暂无通信日志</p>
        <p class="empty-hint">邮件处理后将在此显示日志记录</p>
      </div>

      <template v-else>
        <div class="log-list">
          <div v-for="log in filteredLogs" :key="log.id" class="log-card">
            <div class="log-left">
              <span class="direction-icon">{{ directionLabels[log.direction]?.icon || '📧' }}</span>
              <div class="log-info">
                <span class="log-subject">{{ log.subject }}</span>
                <div class="log-meta">
                  <span class="status-tag" :style="{ color: statusLabels[log.status]?.color }">
                    {{ statusLabels[log.status]?.label || log.status }}
                  </span>
                  <span class="meta-item">{{ log.direction === 'inbound' ? '来自' : '发至' }}: {{ log.direction === 'inbound' ? log.sender : log.recipient }}</span>
                  <span class="meta-item">{{ formatTime(log.created_at) }}</span>
                </div>
                <p v-if="log.error_message" class="log-error">{{ log.error_message }}</p>
              </div>
            </div>
            <button class="btn-view" @click="viewLogDetail(log)">查看</button>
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

    <!-- ===== Toast 通知 ===== -->
    <Teleport to="body">
      <Transition name="toast">
        <div v-if="showToast" class="toast-container" :class="toastType">
          <span class="toast-icon">{{ toastType === 'success' ? '✅' : toastType === 'error' ? '❌' : 'ℹ️' }}</span>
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
                <span class="detail-value">{{ directionLabels[logDetail.direction]?.icon }} {{ directionLabels[logDetail.direction]?.label || logDetail.direction }}</span>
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
              <span class="detail-label" style="color: var(--error)">错误信息</span>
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
/* ========== 布局 ========== */
.communication-view {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding-top: 48px;
}

/* ========== 顶部栏 ========== */
.comm-topbar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 18px 24px;
  border-bottom: 1px solid var(--line);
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
  color: var(--muted);
}

.comm-brand h2 {
  font-size: var(--fs-xl);
  font-weight: 500;
  color: var(--text);
}

.topbar-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.btn-monitor {
  height: 38px;
  padding: 0 16px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--line);
  background: transparent;
  color: var(--muted);
  font-size: var(--fs-base);
  font-family: inherit;
  cursor: pointer;
  transition: all 0.25s ease;
  white-space: nowrap;
}

.btn-monitor.running {
  background: var(--error);
  border-color: var(--error);
  color: #fff;
}

.btn-monitor:hover {
  opacity: 0.88;
}

/* ========== 标签页 ========== */
.tab-bar {
  flex-shrink: 0;
  display: flex;
  gap: 4px;
  padding: 12px 24px;
  border-bottom: 1px solid var(--line);
}

.tab-btn {
  height: 36px;
  padding: 0 18px;
  border-radius: var(--radius-lg);
  border: 1px solid transparent;
  background: transparent;
  color: var(--muted);
  font-size: var(--fs-base);
  font-family: inherit;
  cursor: pointer;
  transition: all 0.2s ease;
}

.tab-btn.active {
  background: var(--hover-bg);
  border-color: var(--line);
  color: var(--text);
}

.tab-btn:hover:not(.active) {
  color: var(--muted);
}

/* ========== 内容区 ========== */
.comm-content {
  flex: 1;
  overflow-y: auto;
  padding: 20px 24px 100px;
}

/* ========== 状态提示 ========== */
.state-block {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 60px 0;
  color: var(--muted);
  gap: 12px;
}

.empty-icon {
  font-size: var(--fs-3xl);
  opacity: 0.6;
}

.empty-title {
  font-size: var(--fs-md);
  color: var(--muted);
}

.empty-hint {
  font-size: var(--fs-base);
}

.btn-primary {
  height: 38px;
  padding: 0 20px;
  border-radius: var(--radius-lg);
  border: none;
  background: var(--accent);
  color: var(--bg);
  font-size: var(--fs-base);
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  transition: all 0.25s ease;
  margin-top: 8px;
}

.btn-primary:hover {
  opacity: 0.88;
}

/* ========== 统计卡片 ========== */
.stats-grid {
  display: grid;
  grid-template-columns: 1fr 1fr 1fr;
  gap: 12px;
  margin-bottom: 20px;
}

.stat-card {
  background: var(--hover-bg);
  border-radius: var(--radius-lg);
  padding: 16px;
  border: 1px solid var(--line);
}

.stat-header {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 8px;
}

.stat-icon {
  font-size: var(--fs-lg);
}

.stat-title {
  font-size: var(--fs-sm);
  color: var(--muted);
}

.stat-value {
  font-size: var(--fs-2xl);
  font-weight: 600;
  color: var(--text);
  margin-bottom: 6px;
}

.stat-value.running {
  color: var(--success);
}

.stat-value.success {
  color: var(--success);
}

.stat-value.error {
  color: var(--error);
}

.stat-details {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: var(--fs-sm);
  color: var(--muted);
}

/* ========== 快速操作 ========== */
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
  border-radius: var(--radius-lg);
  border: 1px solid var(--line);
  background: var(--hover-bg);
  cursor: pointer;
  transition: all 0.2s ease;
  font-family: inherit;
  color: var(--text);
}

.action-card:hover {
  border-color: var(--accent);
}

.action-icon {
  font-size: var(--fs-xl);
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
  color: var(--muted);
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
  border-radius: var(--radius-lg);
  border: 1px solid var(--line);
  cursor: pointer;
  transition: all 0.2s ease;
}

.recent-item:hover {
  background: var(--hover-bg);
}

.direction-icon {
  font-size: var(--fs-lg);
  flex-shrink: 0;
  margin-top: 2px;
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
  color: var(--muted);
}

.status-tag {
  font-weight: 500;
}

.recent-sender {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.recent-time {
  white-space: nowrap;
}

/* ========== 配置表单 ========== */
.config-form {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.config-section {
  background: var(--hover-bg);
  border-radius: var(--radius-lg);
  padding: 18px;
  border: 1px solid var(--line);
}

.section-title {
  font-size: var(--fs-md);
  font-weight: 500;
  color: var(--text);
  margin-bottom: 14px;
}

.form-row {
  display: flex;
  gap: 12px;
}

.form-field {
  margin-bottom: 12px;
}

.form-field.flex-1 {
  flex: 1;
}

.form-field.port-field {
  width: 100px;
  flex-shrink: 0;
}

.form-field label {
  display: block;
  font-size: var(--fs-sm);
  color: var(--muted);
  margin-bottom: 4px;
}

.form-input {
  width: 100%;
  height: 36px;
  padding: 0 12px;
  border-radius: var(--radius-md);
  border: 1px solid var(--line);
  background: var(--bg);
  color: var(--text);
  font-size: var(--fs-base);
  font-family: inherit;
  outline: none;
  transition: border-color 0.2s;
  box-sizing: border-box;
}

.form-input:focus {
  border-color: var(--accent);
}

.form-textarea {
  width: 100%;
  padding: 10px 12px;
  border-radius: var(--radius-md);
  border: 1px solid var(--line);
  background: var(--bg);
  color: var(--text);
  font-size: var(--fs-base);
  font-family: inherit;
  outline: none;
  resize: vertical;
  transition: border-color 0.2s;
  box-sizing: border-box;
}

.form-textarea:focus {
  border-color: var(--accent);
}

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
  background: none;
  border: none;
  cursor: pointer;
  font-size: var(--fs-md);
  padding: 4px;
}

.field-hint {
  font-size: var(--fs-sm);
  color: var(--muted);
  margin-top: 4px;
}

/* 开关 */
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
  border-radius: var(--radius-lg);
  background: #3a3a3a;
  position: relative;
  transition: background 0.25s ease;
  flex-shrink: 0;
  vertical-align: middle;
  cursor: pointer;
  border: 1px solid rgba(255, 255, 255, 0.08);
}

.toggle-switch::after {
  content: '';
  position: absolute;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: #888;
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

/* 测试区 */
.test-section {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 4px;
}

.btn-test {
  height: 32px;
  padding: 0 14px;
  border-radius: var(--radius-md);
  border: 1px solid var(--line);
  background: transparent;
  color: var(--muted);
  font-size: var(--fs-sm);
  font-family: inherit;
  cursor: pointer;
  transition: all 0.2s;
}

.btn-test:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}

.btn-test:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.test-result {
  font-size: var(--fs-sm);
}

.test-result.success {
  color: var(--success);
}

.test-result.fail {
  color: var(--error);
}

/* 操作按钮 */
.config-actions {
  display: flex;
  gap: 12px;
  justify-content: flex-end;
  padding-top: 8px;
}

.btn-test-all {
  height: 40px;
  padding: 0 20px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--line);
  background: transparent;
  color: var(--muted);
  font-size: var(--fs-base);
  font-family: inherit;
  cursor: pointer;
  transition: all 0.2s;
}

.btn-test-all:hover:not(:disabled) {
  border-color: var(--accent);
}

.btn-test-all:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.btn-save {
  height: 40px;
  padding: 0 24px;
  border-radius: var(--radius-lg);
  border: none;
  background: var(--accent);
  color: var(--bg);
  font-size: var(--fs-base);
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  transition: all 0.25s;
}

.btn-save:hover:not(:disabled) {
  opacity: 0.88;
}

.btn-save:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* ========== 日志筛选 ========== */
.log-filter-bar {
  display: flex;
  gap: 10px;
  margin-bottom: 16px;
  align-items: center;
}

.filter-select {
  height: 34px;
  padding: 0 10px;
  border-radius: var(--radius-md);
  border: 1px solid var(--line);
  background: var(--bg);
  color: var(--text);
  font-size: var(--fs-sm);
  font-family: inherit;
  outline: none;
  cursor: pointer;
}

.btn-refresh {
  width: 34px;
  height: 34px;
  border-radius: var(--radius-md);
  border: 1px solid var(--line);
  background: transparent;
  color: var(--muted);
  font-size: var(--fs-md);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all 0.2s;
}

.btn-refresh:hover {
  border-color: var(--accent);
  color: var(--accent);
}

.filter-spacer {
  flex: 1;
}

.log-count-label {
  font-size: var(--fs-sm);
  color: var(--muted);
  white-space: nowrap;
}

.btn-clear-logs {
  height: 34px;
  padding: 0 14px;
  border-radius: var(--radius-md);
  border: 1px solid var(--line);
  background: transparent;
  color: var(--muted);
  font-size: var(--fs-sm);
  font-family: inherit;
  cursor: pointer;
  transition: all 0.2s;
  white-space: nowrap;
}

.btn-clear-logs:hover:not(:disabled) {
  border-color: var(--error);
  color: var(--error);
}

.btn-clear-logs:disabled {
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
  border-radius: var(--radius-md);
  border: 1px solid var(--line);
  background: transparent;
  color: var(--muted);
  font-size: var(--fs-base);
  font-family: inherit;
  cursor: pointer;
  transition: all 0.2s;
  display: flex;
  align-items: center;
  justify-content: center;
}

.page-btn:hover:not(:disabled):not(.active) {
  border-color: var(--accent);
  color: var(--accent);
}

.page-btn.active {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--bg);
  font-weight: 500;
}

.page-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.page-ellipsis {
  width: 32px;
  text-align: center;
  color: var(--muted);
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
  border-radius: var(--radius-lg);
  border: 1px solid var(--line);
  transition: background 0.2s;
}

.log-card:hover {
  background: var(--hover-bg);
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
  color: var(--muted);
}

.meta-item {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.log-error {
  font-size: var(--fs-sm);
  color: var(--error);
  margin-top: 4px;
}

.btn-view {
  height: 28px;
  padding: 0 12px;
  border-radius: var(--radius-md);
  border: 1px solid var(--line);
  background: transparent;
  color: var(--muted);
  font-size: var(--fs-sm);
  font-family: inherit;
  cursor: pointer;
  flex-shrink: 0;
  margin-left: 10px;
  transition: all 0.2s;
}

.btn-view:hover {
  border-color: var(--accent);
  color: var(--accent);
}

/* ========== 弹窗 ========== */
.modal-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: var(--z-modal);
}

.modal-card {
  background: var(--bg);
  border-radius: var(--radius-xl);
  border: 1px solid var(--line);
  width: 90%;
  max-width: 500px;
  max-height: 80vh;
  display: flex;
  flex-direction: column;
}

.modal-lg {
  max-width: 600px;
}

.modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 18px 20px;
  border-bottom: 1px solid var(--line);
}

.modal-header h3 {
  font-size: var(--fs-md);
  font-weight: 500;
  color: var(--text);
}

.modal-close {
  width: 28px;
  height: 28px;
  border-radius: var(--radius-md);
  border: none;
  background: transparent;
  color: var(--muted);
  font-size: var(--fs-md);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
}

.modal-close:hover {
  background: var(--hover-bg);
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
  color: var(--muted);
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
  border-radius: var(--radius-md);
  background: var(--hover-bg);
  border: 1px solid var(--line);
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
  color: var(--error);
}

.modal-actions {
  display: flex;
  justify-content: flex-end;
  padding: 14px 20px;
  border-top: 1px solid var(--line);
}

.btn-cancel {
  height: 36px;
  padding: 0 18px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--line);
  background: transparent;
  color: var(--muted);
  font-size: var(--fs-base);
  font-family: inherit;
  cursor: pointer;
}

.btn-cancel:hover {
  background: var(--hover-bg);
}

/* ========== Toast 通知 ========== */
.toast-container {
  position: fixed;
  top: 24px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 20px;
  border-radius: var(--radius-lg);
  background: var(--bg);
  border: 1px solid var(--line);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.15);
  z-index: var(--z-overlay);
  font-size: var(--fs-base);
  color: var(--text);
  pointer-events: auto;
}

.toast-container.success {
  border-color: var(--success);
}

.toast-container.error {
  border-color: var(--error);
}

.toast-container.info {
  border-color: var(--accent);
}

.toast-icon {
  font-size: var(--fs-lg);
  flex-shrink: 0;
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
