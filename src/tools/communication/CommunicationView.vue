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
// 方向标签（与台账列的「来信 / 去信」保持同一套词，别让用户在两个词之间换算）
const directionLabels: Record<string, { label: string }> = {
  inbound: { label: '来信' },
  outbound: { label: '去信' },
};

// 状态标签（邮戳章文案；样式在 statusPillClass 里按状态取）
const statusLabels: Record<string, { label: string }> = {
  pending: { label: '处理中' },
  processed: { label: '已处理' },
  failed: { label: '失败' },
};

// 状态 → status-pill 语义类映射（ok/danger/running→warn）
// 状态 → 邮戳章样式（处理中=虚线琥珀 / 已处理=实线绿 / 失败=实线红）
const statusPillClass: Record<string, string> = {
  pending: 'warn dashed',
  processed: 'ok',
  failed: 'fail',
};

const totalProcessed = computed(() => monitorStatus.value.successCount + monitorStatus.value.failCount);
const failRate = computed(() => {
  if (totalProcessed.value === 0) return '0%';
  return ((monitorStatus.value.failCount / totalProcessed.value) * 100).toFixed(1) + '%';
});

// 页头状态签：未开户 / 巡查中 · 每 N 分钟 / 巡查已停
const statePillText = computed(() => {
  if (!hasConfig.value) return '未开户';
  if (monitorStatus.value.isRunning) {
    return `巡查中 · 每 ${formatInterval(monitorStatus.value.monitorInterval)}`;
  }
  return '巡查已停';
});

// 白名单数量：allowed_senders 是逗号 / 换行分隔的字符串，这里只做展示统计
const allowedSenderCount = computed(
  () =>
    (formAllowedSenders.value || '')
      .split(/[,，\n]/)
      .map(s => s.trim())
      .filter(Boolean).length
);

// 白名单预览：最多显示前两个，其余用 +N 收口，避免门规行被撑成两行
const allowedSenderPreview = computed(() => {
  const list = (formAllowedSenders.value || '')
    .split(/[,，\n]/)
    .map(s => s.trim())
    .filter(Boolean);
  if (list.length === 0) return '留空表示不限制发件人';
  if (list.length <= 2) return list.join(' · ');
  return `${list[0]} · ${list[1]} · +${list.length - 2}`;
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
function formatInterval(seconds: number): string {
  if (seconds < 60) return `${seconds} 秒`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟`;
  return `${(seconds / 3600).toFixed(1)} 小时`;
}

// 只取时钟（HH:mm）：监看盘与页头的巡查时刻要用精确时间，不用「几分钟前」
function formatClock(dateStr: string | null): string {
  if (!dateStr) return '—';
  try {
    return new Date(dateStr).toLocaleTimeString('zh-CN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  } catch {
    return '—';
  }
}

// 台账 / 往来表的紧凑时刻（MM/DD HH:mm）：等宽数字才能跨行对齐
function formatShortTime(dateStr: string | null): string {
  if (!dateStr) return '—';
  try {
    const d = new Date(dateStr);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  } catch {
    return '—';
  }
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

// 方向筛选：点同一项不重复请求，避免无谓刷新
function setDirectionFilter(value: string) {
  if (logDirectionFilter.value === value) return;
  logDirectionFilter.value = value;
  onLogFilterChange();
}

// 状态筛选：与后台 status 取值严格对齐（processed / pending / failed）
function setStatusFilter(value: string) {
  if (logStatusFilter.value === value) return;
  logStatusFilter.value = value;
  onLogFilterChange();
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
    <!-- ========== 页头：巡查状态 + 下次巡查 + 值班开关 ========== -->
    <header class="cm-header">
      <div class="cm-head-main">
        <span class="brand-label">Agent Mailroom</span>
        <div class="cm-title-row">
          <h2>通信模块</h2>
          <span class="cm-state-pill" :class="{ off: !hasConfig || !monitorStatus.isRunning }">
            <i></i>{{ statePillText }}
          </span>
          <span v-if="hasConfig && monitorStatus.isRunning && monitorStatus.nextCheckAt" class="cm-head-meta">
            下次巡查 <b>{{ formatClock(monitorStatus.nextCheckAt) }}</b>
          </span>
          <span v-else-if="hasConfig" class="cm-head-meta">
            下次巡查 <b>—</b> · 打开巡查后重新计时
          </span>
          <span v-else class="cm-head-meta">填好 IMAP / SMTP 才能巡查</span>
        </div>
        <p class="page-sub">给 KIKO 开一个收发信箱：来信带上 <b>[kiko]</b>，它就自己读、自己回，回完在台账里留底；回不了的也留，写明为什么。</p>
      </div>
      <div class="cm-head-actions">
        <!-- 值班开关：一个明确的开 / 关，比「启动监控」按钮更贴近收发室的值班语义 -->
        <button
          v-if="hasConfig"
          class="cm-watch"
          :class="{ running: monitorStatus.isRunning }"
          :aria-pressed="monitorStatus.isRunning"
          @click="toggleMonitor"
        >
          <span class="switch" :class="{ on: monitorStatus.isRunning }"></span>
          <span>{{ monitorStatus.isRunning ? '巡查中' : '已停巡查' }}</span>
        </button>
      </div>
    </header>

    <!-- ========== 页签 ========== -->
    <nav class="cm-tabs" aria-label="通信模块视图">
      <button class="cm-tab" :class="{ active: activeTab === 'overview' }" @click="switchTab('overview')">收发台</button>
      <button class="cm-tab" :class="{ active: activeTab === 'config' }" @click="switchTab('config')">邮局设置</button>
      <button class="cm-tab" :class="{ active: activeTab === 'logs' }" @click="switchTab('logs')">邮件台账</button>
    </nav>

    <!-- ===== 收发台 ===== -->
    <main v-if="activeTab === 'overview'" class="cm-body">
      <!-- 未开户：整页空态，别让用户对着空统计卡发呆 -->
      <div v-if="!hasConfig" class="cm-empty-box">
        <span class="cm-plate">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M3.5 20V11a5 5 0 0 1 5-5h7a5 5 0 0 1 5 5v9"/><path d="M3.5 20h17"/><path d="M8.5 6V4h7"/><path d="M8.5 11h3"/></svg>
        </span>
        <h3>还没有开箱</h3>
        <p>填好 IMAP 与 SMTP 两条线，KIKO 才能替你收信、回信。之后来信只要带上 <b>[kiko]</b>，它就会读、会回，并把每一封留在台账里。</p>
        <button class="btn-primary" @click="switchTab('config')">去开户</button>
      </div>

      <template v-else>
        <!-- 签名单元：收发监看盘（门规 + 结算，全部取自 config / monitorStatus） -->
        <article class="cm-board" :class="{ 'is-off': !monitorStatus.isRunning }">
          <div class="cm-board-head">
            <span class="cm-rec-dot"></span>
            <span class="cm-board-title">收发监看盘</span>
            <span class="cm-board-id">MAILROOM · WATCH</span>
            <span class="cm-board-state">
              上次巡查 <b>{{ monitorStatus.lastCheckAt ? formatClock(monitorStatus.lastCheckAt) : '—' }}</b>
              · 间隔 <b>{{ monitorStatus.monitorInterval }}s</b>
            </span>
          </div>

          <div class="cm-board-body">
            <!-- 左：分拣门规（谁的信进得来） -->
            <div class="cm-gate">
              <span class="cm-col-label">分拣门规 · Gate</span>

              <div class="cm-gate-row">
                <span class="cm-gate-no">01</span>
                <div class="cm-gate-main">
                  <b>主题必须带 <span class="mono">[kiko]</span></b>
                  <span>不带标记的来信只记一条台账，不会触发回信</span>
                </div>
                <span class="cm-stamp mono">内置</span>
              </div>

              <div class="cm-gate-row">
                <span class="cm-gate-no">02</span>
                <div class="cm-gate-main">
                  <b>发件人白名单 · {{ allowedSenderCount }} 个</b>
                  <span class="mono">{{ allowedSenderPreview }}</span>
                </div>
                <span class="cm-stamp mono">{{ allowedSenderCount > 0 ? '已设置' : '未设置' }}</span>
              </div>

              <div class="cm-gate-row">
                <span class="cm-gate-no">03</span>
                <div class="cm-gate-main">
                  <b>只翻一个文件夹</b>
                  <span class="mono">{{ config?.mail_folder || 'INBOX' }}</span>
                </div>
                <span class="cm-stamp mono">已设置</span>
              </div>
            </div>

            <!-- 右：巡查结算（成了几封、败了几封） -->
            <div class="cm-settle">
              <span class="cm-col-label">巡查结算 · Settle</span>
              <div class="cm-set-main">
                <div class="cm-set-big">
                  <b>{{ totalProcessed }}</b>
                  <span>累计处理</span>
                </div>
                <div class="cm-set-pair">
                  <div><b class="ok">{{ monitorStatus.successCount }}</b><span>成功</span></div>
                  <div><b class="fail">{{ monitorStatus.failCount }}</b><span>失败</span></div>
                </div>
              </div>
              <div class="cm-set-rate">
                <div class="cm-rate-track"><i :style="{ width: failRate }"></i></div>
                <span>失败率 <b>{{ failRate }}</b></span>
              </div>
              <p class="cm-set-note">失败的信不会丢，台账里留着原因。</p>
            </div>
          </div>

          <!-- 撕线页脚：巡查节拍与状态必须和页头一致 -->
          <div class="perf-divider cm-board-foot">
            <span>
              巡查节拍 <b>{{ monitorStatus.monitorInterval }}s</b>
              · 上次 <b>{{ monitorStatus.lastCheckAt ? formatClock(monitorStatus.lastCheckAt) : '—' }}</b>
              · 下次 <b>{{ monitorStatus.isRunning && monitorStatus.nextCheckAt ? formatClock(monitorStatus.nextCheckAt) : '—' }}</b>
            </span>
            <span>状态 <b>{{ monitorStatus.isRunning ? '巡查中' : '已停' }}</b></span>
          </div>
        </article>

        <!-- 最近往来：只列 5 封，来信与回信成对出现 -->
        <div class="cm-panel-bar">
          <div>
            <span class="cm-panel-label">Recent Mail</span>
            <h3 class="cm-panel-title">最近往来 <span class="cm-count">{{ String(logs.length).padStart(2, '0') }}</span></h3>
            <p class="cm-panel-hint">只列最近 5 封。来信挨着它的回信，一眼看出哪封还没回。</p>
          </div>
          <button class="chip" @click="switchTab('logs')">打开台账</button>
        </div>

        <div class="cm-sheet">
          <div class="cm-recent-head">
            <span>时刻</span>
            <span>方向</span>
            <span>主题</span>
            <span class="cm-c-party">往来对象</span>
            <span>状态</span>
            <span></span>
          </div>

          <div
            v-for="log in logs.slice(0, 5)"
            :key="log.id"
            class="cm-recent-row"
            @click="viewLogDetail(log)"
          >
            <span class="cm-time">{{ formatShortTime(log.created_at) }}</span>
            <span class="cm-dir" :class="log.direction">
              <i>{{ log.direction === 'inbound' ? '↘' : '↗' }}</i>{{ log.direction === 'inbound' ? '来信' : '去信' }}
            </span>
            <span class="cm-mail-main">
              <span class="cm-mail-subject">{{ log.subject }}</span>
              <!-- 被规则拦下的仍是 processed，用副行说明，避免与后台筛选口径打架 -->
              <span
                v-if="log.error_message"
                class="cm-mail-sub"
                :class="log.status === 'failed' ? 'err' : 'rule'"
              >{{ log.status === 'failed' ? log.error_message : '规则拦下 · ' + log.error_message }}</span>
            </span>
            <span class="cm-party">{{ log.direction === 'inbound' ? log.sender : log.recipient }}</span>
            <span class="cm-stamp" :class="statusPillClass[log.status] || 'mono'">
              <i></i>{{ statusLabels[log.status]?.label || log.status }}
            </span>
            <span class="cm-go">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>
            </span>
          </div>

          <div v-if="logs.length === 0" class="cm-sheet-empty">暂时没有往来记录</div>

          <div class="perf-divider cm-sheet-foot">
            <span>End of recent · 只显示最近 <b>5</b> 封</span>
            <button class="cm-foot-link" @click="switchTab('logs')">打开完整台账</button>
          </div>
        </div>
      </template>
    </main>

    <!-- ===== 邮局设置 ===== -->
    <main v-else-if="activeTab === 'config'" class="cm-body">
      <div class="cm-panel-bar">
        <div>
          <span class="cm-panel-label">Post Office</span>
          <h3 class="cm-panel-title">邮局设置</h3>
          <p class="cm-panel-hint">IMAP 收信、SMTP 发信，两条线都要通，巡查才跑得动。密码只以脱敏形式回显。</p>
        </div>
        <span class="cm-bar-meta">当前账号 <b>{{ formImapUsername || '未填写' }}</b></span>
      </div>

      <div class="cm-offers">
        <!-- 01 收件通道 -->
        <div class="cm-offer">
          <div class="cm-offer-head">
            <span class="cm-offer-no">01</span>
            <div class="cm-offer-title">
              <span class="cm-offer-label">Inbound · IMAP</span>
              <h4>收件通道</h4>
            </div>
            <span
              v-if="imapTestResult"
              class="cm-stamp"
              :class="imapTestResult.success ? 'ok' : 'fail'"
            ><i></i>{{ imapTestResult.success ? '已连接' : '连接失败' }}</span>
            <span v-else class="cm-stamp mono">未测试</span>
          </div>
          <div class="cm-offer-body">
            <div class="cm-field-row">
              <div class="cm-field flex-1">
                <label>服务器地址</label>
                <input v-model="formImapServer" type="text" placeholder="imap.example.com" class="form-input" />
              </div>
              <div class="cm-field port">
                <label>端口</label>
                <input v-model.number="formImapPort" type="number" class="form-input mono" />
              </div>
            </div>
            <div class="cm-field">
              <label>用户名</label>
              <input v-model="formImapUsername" type="text" placeholder="your@email.com" class="form-input" />
            </div>
            <div class="cm-field">
              <label>密码 / 授权码</label>
              <div class="cm-pw">
                <input
                  v-model="formImapPassword"
                  :type="showImapPassword ? 'text' : 'password'"
                  placeholder="邮箱密码或授权码"
                  class="form-input"
                />
                <button class="cm-eye" type="button" :title="showImapPassword ? '隐藏密码' : '显示密码'" @click="showImapPassword = !showImapPassword">
                  <svg v-if="showImapPassword" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17.94 17.94A10.07 10.07 0 0112 20c-7 0-11-8-11-8a18.45 18.45 0 015.06-5.94M9.9 4.24A9.12 9.12 0 0112 4c7 0 11 8 11 8a18.5 18.5 0 01-2.16 3.19m-6.72-1.07a3 3 0 11-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>
                  <svg v-else width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
                </button>
              </div>
            </div>
            <div class="cm-offer-test">
              <button class="chip" :disabled="testingImap || !formImapServer" @click="testConnection('imap')">
                {{ testingImap ? '测试中...' : '测试 IMAP 连接' }}
              </button>
              <span v-if="imapTestResult" class="cm-test-res" :class="{ bad: !imapTestResult.success }">
                <i></i>{{ imapTestResult.success ? '连接成功' : imapTestResult.error }}
              </span>
            </div>
          </div>
        </div>

        <!-- 02 发件通道 -->
        <div class="cm-offer">
          <div class="cm-offer-head">
            <span class="cm-offer-no">02</span>
            <div class="cm-offer-title">
              <span class="cm-offer-label">Outbound · SMTP</span>
              <h4>发件通道</h4>
            </div>
            <span
              v-if="smtpTestResult"
              class="cm-stamp"
              :class="smtpTestResult.success ? 'ok' : 'fail'"
            ><i></i>{{ smtpTestResult.success ? '已连接' : '连接失败' }}</span>
            <span v-else class="cm-stamp mono">未测试</span>
          </div>
          <div class="cm-offer-body">
            <div class="cm-field-row">
              <div class="cm-field flex-1">
                <label>服务器地址</label>
                <input v-model="formSmtpServer" type="text" placeholder="smtp.example.com" class="form-input" />
              </div>
              <div class="cm-field port">
                <label>端口</label>
                <input v-model.number="formSmtpPort" type="number" class="form-input mono" />
              </div>
            </div>
            <div class="cm-field">
              <label>用户名</label>
              <input v-model="formSmtpUsername" type="text" placeholder="your@email.com" class="form-input" />
            </div>
            <div class="cm-field">
              <label>密码 / 授权码</label>
              <div class="cm-pw">
                <input
                  v-model="formSmtpPassword"
                  :type="showSmtpPassword ? 'text' : 'password'"
                  placeholder="邮箱密码或授权码"
                  class="form-input"
                />
                <button class="cm-eye" type="button" :title="showSmtpPassword ? '隐藏密码' : '显示密码'" @click="showSmtpPassword = !showSmtpPassword">
                  <svg v-if="showSmtpPassword" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17.94 17.94A10.07 10.07 0 0112 20c-7 0-11-8-11-8a18.45 18.45 0 015.06-5.94M9.9 4.24A9.12 9.12 0 0112 4c7 0 11 8 11 8a18.5 18.5 0 01-2.16 3.19m-6.72-1.07a3 3 0 11-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>
                  <svg v-else width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
                </button>
              </div>
            </div>
            <div class="cm-offer-test">
              <button class="chip" :disabled="testingSmtp || !formSmtpServer" @click="testConnection('smtp')">
                {{ testingSmtp ? '测试中...' : '测试 SMTP 连接' }}
              </button>
              <span v-if="smtpTestResult" class="cm-test-res" :class="{ bad: !smtpTestResult.success }">
                <i></i>{{ smtpTestResult.success ? '连接成功' : smtpTestResult.error }}
              </span>
            </div>
          </div>
        </div>
      </div>

      <!-- 03 巡查设置（朴素表单，不套隐喻） -->
      <div class="cm-offer cm-offer-block">
        <div class="cm-offer-head">
          <span class="cm-offer-no">03</span>
          <div class="cm-offer-title">
            <span class="cm-offer-label">Watch</span>
            <h4>巡查设置</h4>
          </div>
          <span class="cm-stamp mono">{{ formMonitorInterval }}s · {{ formMailFolder || 'INBOX' }}</span>
        </div>
        <div class="cm-offer-body">
          <div class="cm-field-row">
            <div class="cm-field flex-1">
              <label>巡查频率（秒）</label>
              <input v-model.number="formMonitorInterval" type="number" min="60" class="form-input mono" />
              <p class="cm-field-help">最低 <b>60</b> 秒。太密容易被邮箱服务商限流。</p>
            </div>
            <div class="cm-field flex-1">
              <label>邮件文件夹</label>
              <input v-model="formMailFolder" type="text" class="form-input mono" />
              <p class="cm-field-help">只翻这一个文件夹，默认 <b>INBOX</b>。</p>
            </div>
          </div>
          <label class="cm-toggle-line">
            <input type="checkbox" v-model="formMonitorEnabled" class="cm-toggle-input" />
            <span class="switch" :class="{ on: formMonitorEnabled }"></span>
            <span class="cm-toggle-text">启用邮件巡查
              <small>关掉后即使服务在跑，也不会再去收信。</small>
            </span>
          </label>
        </div>
      </div>

      <!-- 04 分拣门规 -->
      <div class="cm-offer cm-offer-block">
        <div class="cm-offer-head">
          <span class="cm-offer-no">04</span>
          <div class="cm-offer-title">
            <span class="cm-offer-label">Gate Rules</span>
            <h4>分拣门规</h4>
          </div>
          <span class="cm-stamp mono">{{ allowedSenderCount }} 个白名单</span>
        </div>
        <div class="cm-offer-body">
          <div class="cm-field">
            <label>发件人白名单</label>
            <textarea
              v-model="formAllowedSenders"
              placeholder="允许的发件人邮箱，逗号分隔或每行一个。留空表示允许所有发件人。"
              class="form-textarea"
              rows="3"
            ></textarea>
            <p class="cm-field-help">留空表示不限制发件人；建议填写，避免被无关来信触发回信。</p>
          </div>
          <div class="cm-gate-row cm-gate-fixed">
            <span class="cm-gate-no">—</span>
            <div class="cm-gate-main">
              <b>主题必须带 <span class="mono">[kiko]</span></b>
              <span>这条是内置规则，不可关闭；不带标记的来信只记台账。</span>
            </div>
            <span class="cm-stamp mono">内置</span>
          </div>
        </div>
      </div>

      <div class="cm-actions">
        <span class="cm-actions-hint">保存后会重新读一次配置，巡查按新频率计时</span>
        <button class="chip" :disabled="testingAll" @click="testConnection('all')">
          {{ testingAll ? '测试中...' : '测试所有连接' }}
        </button>
        <button
          class="btn-primary"
          :disabled="!formImapServer || !formSmtpServer || isLoading"
          @click="saveConfig"
        >
          {{ isLoading ? '保存中...' : '保存配置' }}
        </button>
      </div>
    </main>

    <!-- ===== 邮件台账 ===== -->
    <main v-else class="cm-body">
      <div class="cm-panel-bar">
        <div>
          <span class="cm-panel-label">Mail Ledger</span>
          <h3 class="cm-panel-title">邮件台账 <span class="cm-count">{{ String(logTotalCount).padStart(2, '0') }}</span></h3>
          <p class="cm-panel-hint">每封信处理完都留一条：谁发来的、回没回、为什么没回。点行看信件单。</p>
        </div>
        <span class="cm-bar-meta">共 <b>{{ logTotalCount }}</b> 条 · 每页 <b>{{ logPageSize }}</b> 条</span>
      </div>

      <div class="cm-toolbar">
        <div class="mode-toggle" role="group" aria-label="按方向筛选">
          <button :class="{ active: logDirectionFilter === '' }" @click="setDirectionFilter('')">全部方向</button>
          <button :class="{ active: logDirectionFilter === 'inbound' }" @click="setDirectionFilter('inbound')">来信</button>
          <button :class="{ active: logDirectionFilter === 'outbound' }" @click="setDirectionFilter('outbound')">去信</button>
        </div>
        <div class="mode-toggle" role="group" aria-label="按状态筛选">
          <button :class="{ active: logStatusFilter === '' }" @click="setStatusFilter('')">全部状态</button>
          <button :class="{ active: logStatusFilter === 'processed' }" @click="setStatusFilter('processed')">已处理</button>
          <button :class="{ active: logStatusFilter === 'pending' }" @click="setStatusFilter('pending')">处理中</button>
          <button :class="{ active: logStatusFilter === 'failed' }" @click="setStatusFilter('failed')">失败</button>
        </div>
        <button class="cm-icon-sq" title="刷新" @click="loadLogs()">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/></svg>
        </button>
        <span class="cm-toolbar-spacer"></span>
        <button
          class="chip cm-danger-ghost"
          :disabled="logClearing || logTotalCount === 0"
          @click="clearAllLogs"
        >
          {{ logClearing ? '清空中...' : '清空台账' }}
        </button>
      </div>

      <div v-if="filteredLogs.length === 0" class="cm-empty-box">
        <span class="cm-plate">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><rect x="3" y="5.5" width="18" height="13" rx="2"/><path d="M3.5 7.5l8.5 6 8.5-6"/></svg>
        </span>
        <h3>台账还是空的</h3>
        <p>第一封信处理过之后，这里会留下它的方向、状态和原因；被规则拦下的也会留一条，写明是哪条门规。</p>
      </div>

      <template v-else>
        <div class="cm-sheet">
          <div class="cm-log-head">
            <span>时刻</span>
            <span>方向</span>
            <span>主题</span>
            <span class="cm-c-party">往来对象</span>
            <span>状态</span>
            <span></span>
          </div>

          <div
            v-for="log in filteredLogs"
            :key="log.id"
            class="cm-log-row"
            @click="viewLogDetail(log)"
          >
            <span class="cm-time">{{ formatShortTime(log.created_at) }}</span>
            <span class="cm-dir" :class="log.direction">
              <i>{{ log.direction === 'inbound' ? '↘' : '↗' }}</i>{{ log.direction === 'inbound' ? '来信' : '去信' }}
            </span>
            <span class="cm-mail-main">
              <span class="cm-mail-subject">{{ log.subject }}</span>
              <span
                v-if="log.error_message"
                class="cm-mail-sub"
                :class="log.status === 'failed' ? 'err' : 'rule'"
              >{{ log.status === 'failed' ? log.error_message : '规则拦下 · ' + log.error_message }}</span>
            </span>
            <span class="cm-party">{{ log.direction === 'inbound' ? log.sender : log.recipient }}</span>
            <span class="cm-stamp" :class="statusPillClass[log.status] || 'mono'">
              <i></i>{{ statusLabels[log.status]?.label || log.status }}
            </span>
            <span class="cm-go">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>
            </span>
          </div>

          <div class="perf-divider cm-log-foot">
            <span>End of ledger</span>
            <span>已载入 <b>{{ filteredLogs.length }}</b> 条 · 共 <b>{{ logTotalCount }}</b> 条</span>
          </div>
        </div>

        <!-- 分页：只有多页时才出现 -->
        <div v-if="logTotalPages > 1" class="cm-pager">
          <span class="cm-pager-info">
            第 <b>{{ logCurrentPage }}</b> / <b>{{ logTotalPages }}</b> 页 · 每页 <b>{{ logPageSize }}</b> 条
          </span>
          <div class="cm-pager-btns">
            <button class="cm-page-btn" :disabled="logCurrentPage <= 1" @click="goToLogPage(logCurrentPage - 1)">‹</button>
            <template v-for="p in logPageNumbers" :key="p">
              <span v-if="p < 0" class="cm-page-ellipsis">…</span>
              <button
                v-else
                class="cm-page-btn"
                :class="{ active: p === logCurrentPage }"
                @click="goToLogPage(p)"
              >{{ p }}</button>
            </template>
            <button class="cm-page-btn" :disabled="logCurrentPage >= logTotalPages" @click="goToLogPage(logCurrentPage + 1)">›</button>
          </div>
        </div>
      </template>
    </main>

    <!-- ===== Toast 通知 ===== -->
    <Teleport to="body">
      <Transition name="toast">
        <div v-if="showToast" class="toast-container" :class="toastType">
          <i class="toast-dot"></i>
          <span class="toast-message">{{ toastMessage }}</span>
        </div>
      </Transition>
    </Teleport>

    <!-- ===== 信件单 ===== -->
    <Teleport to="body">
      <div v-if="showLogDetail" class="modal-overlay" @click.self="closeLogDetail">
        <div class="modal-card modal-lg cm-record-card" ref="showLogDetailModalRef" v-bind="showLogDetailModalAttrs">
          <div class="modal-header">
            <div>
              <span class="cm-modal-label">
                Mail Record · {{ logDetail?.direction === 'outbound' ? 'OUTBOUND' : 'INBOUND' }}
              </span>
              <h3>信件单</h3>
            </div>
            <button class="modal-close" aria-label="关闭" @click="closeLogDetail">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>
            </button>
          </div>

          <div v-if="logDetail">
            <div class="cm-record">
              <div class="cm-dl">
                <span>方向</span>
                <b>{{ directionLabels[logDetail.direction]?.label || logDetail.direction }}</b>
              </div>
              <div class="cm-dl">
                <span>状态</span>
                <b><span class="cm-stamp" :class="statusPillClass[logDetail.status] || 'mono'"><i></i>{{ statusLabels[logDetail.status]?.label || logDetail.status }}</span></b>
              </div>
              <div class="cm-dl">
                <span>发件人</span>
                <b class="mono">{{ logDetail.sender }}</b>
              </div>
              <div class="cm-dl">
                <span>收件人</span>
                <b class="mono">{{ logDetail.recipient }}</b>
              </div>
              <div class="cm-dl">
                <span>接收时间</span>
                <b class="mono">{{ logDetail.received_at ? new Date(logDetail.received_at).toLocaleString('zh-CN') : '—' }}</b>
              </div>
              <div class="cm-dl">
                <span>处理时间</span>
                <b class="mono">{{ logDetail.processed_at ? new Date(logDetail.processed_at).toLocaleString('zh-CN') : '—' }}</b>
              </div>
            </div>

            <div class="cm-block">
              <span class="cm-block-label">主题</span>
              <div class="cm-letter">{{ logDetail.subject }}</div>
            </div>

            <div class="cm-block">
              <span class="cm-block-label">邮件内容</span>
              <div class="cm-letter">{{ logDetail.content }}</div>
            </div>

            <div v-if="logDetail.agent_response" class="cm-block">
              <span class="cm-block-label">Agent 回信</span>
              <div class="cm-letter cm-reply">{{ logDetail.agent_response }}</div>
            </div>

            <div v-if="logDetail.error_message" class="cm-block">
              <span class="cm-block-label danger">错误信息</span>
              <p class="cm-error">{{ logDetail.error_message }}</p>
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
/* ============================================================
   通信模块 · 收发室 / 邮局柜台（Mailroom）
   - 签名单元 = 收发监看盘：左「分拣门规」回答「谁的信进得来」，
     右「巡查结算」回答「巡查跑成什么样」；数据来自 config + monitorStatus。
   - 往来 / 台账用表而非卡片墙：这一页要扫描与比较，来信与回信成对出现。
   - 状态不发明新取值：只显示 pending / processed / failed 三态；被规则拦下的
     仍是 processed，用副行「规则拦下 · 具体原因」说明，避免与后台筛选口径打架。
   - 不新增字段、不新增接口：往来对象取 sender / recipient，白名单数由逗号切分得到。
   布局：顶部 38px 让位 TitleBar，左右 28px 由 App 外壳提供。
   ============================================================ */

/* ═══════ 骨架：页头 / 页签固定，内容区独立滚动 ═══════ */
.communication-view {
  display: flex;
  flex-direction: column;
  height: 100%;
  padding: 38px 0 0;
  overflow: hidden;
}

/* ═══════ 页头 ═══════ */
.cm-header {
  flex-shrink: 0;
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 24px;
  padding: 18px 0 14px;
  border-bottom: 1px solid var(--border);
}
.cm-head-main { min-width: 0; }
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
.cm-title-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.cm-title-row h2 {
  margin: 0;
  font-size: 20px;
  font-weight: 600;
  letter-spacing: -0.01em;
  line-height: 1.2;
  color: var(--text);
}
/* 页头状态签：未开户 / 巡查中 / 已停 都用同一个圆点签 */
.cm-state-pill {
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
.cm-state-pill i { width: 5px; height: 5px; border-radius: 50%; background: var(--ok); }
.cm-state-pill.off i { background: var(--text-3); }
.cm-head-meta {
  font-family: var(--mono);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  color: var(--text-3);
  letter-spacing: 0.03em;
}
.cm-head-meta b { color: var(--text-2); font-weight: 500; }
.page-sub {
  margin: 6px 0 0;
  max-width: 640px;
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
.cm-head-actions { display: flex; align-items: center; gap: 8px; flex: none; }

/* 值班开关（页头主操作） */
.cm-watch {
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
  font-family: inherit;
  white-space: nowrap;
  cursor: pointer;
  transition: border-color 0.12s, color 0.12s;
}
.cm-watch:hover { border-color: var(--text-3); color: var(--text); }

/* ═══════ 页签（下划线式，同心跳 / 设置页语言） ═══════ */
.cm-tabs {
  flex-shrink: 0;
  display: flex;
  gap: 2px;
  border-bottom: 1px solid var(--border);
  overflow-x: auto;
  scrollbar-width: none;
}
.cm-tabs::-webkit-scrollbar { display: none; }
.cm-tab {
  position: relative;
  margin-bottom: -1px;
  padding: 9px 14px 10px;
  border: 0;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--text-2);
  font-size: 12.5px;
  font-family: inherit;
  white-space: nowrap;
  cursor: pointer;
  transition: color 0.12s;
}
.cm-tab:hover { color: var(--text); }
.cm-tab.active { color: var(--text); font-weight: 600; border-bottom-color: var(--accent); }

/* ═══════ 内容区 ═══════ */
.cm-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  scrollbar-gutter: stable;
  padding: 16px 0 28px;
}

/* 面板标题行 */
.cm-panel-bar {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 14px;
}
.cm-panel-label {
  display: block;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--text-3);
  margin-bottom: 5px;
}
.cm-panel-title {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text);
}
.cm-count {
  padding: 1px 5px;
  border: 1px solid var(--border-soft);
  border-radius: 4px;
  background: var(--panel-2);
  font-family: var(--mono);
  font-size: 10px;
  font-weight: 500;
  color: var(--text-3);
}
.cm-panel-hint { margin: 4px 0 0; font-size: 11.5px; color: var(--text-3); }
.cm-bar-meta {
  flex: none;
  font-family: var(--mono);
  font-size: 10.5px;
  letter-spacing: 0.03em;
  color: var(--text-3);
}
.cm-bar-meta b { color: var(--text-2); font-weight: 500; }

/* ═══════ 签名单元：收发监看盘 ═══════ */
.cm-board {
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  background: var(--panel);
  box-shadow: var(--shadow-1);
  overflow: hidden;
  margin-bottom: 18px;
}
.cm-board-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 14px;
  border-bottom: 1px solid var(--border-soft);
  background: var(--panel-2);
}
/* 巡查中呼吸点；停巡查后转灰并停止呼吸 */
.cm-rec-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent);
  flex: none;
  animation: cmPulse 1.8s ease-in-out infinite;
}
@keyframes cmPulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.35; }
}
.cm-board.is-off .cm-rec-dot { background: var(--text-3); animation: none; }
.cm-board-title { font-size: 12.5px; font-weight: 600; color: var(--text); }
.cm-board-id {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.14em;
  color: var(--text-3);
}
.cm-board-state {
  margin-left: auto;
  font-family: var(--mono);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.03em;
  color: var(--text-3);
}
.cm-board-state b { color: var(--text-2); font-weight: 500; }

.cm-board-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 300px;
  gap: 18px;
  padding: 16px 14px 14px;
}
.cm-col-label {
  display: block;
  margin-bottom: 9px;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--text-3);
}

/* 左：分拣门规 */
.cm-gate { min-width: 0; }
.cm-gate-row {
  display: grid;
  grid-template-columns: 22px minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border: 1px solid var(--border-soft);
  border-radius: 8px;
  background: var(--panel-2);
}
.cm-gate-row + .cm-gate-row { margin-top: 6px; }
.cm-gate-no {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.06em;
  color: var(--text-3);
}
.cm-gate-main { min-width: 0; }
.cm-gate-main b {
  display: block;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text);
}
.cm-gate-main b .mono { font-weight: 600; color: var(--accent); }
.cm-gate-main span {
  display: block;
  margin-top: 2px;
  font-size: 11px;
  line-height: 1.5;
  color: var(--text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.cm-gate-main span.mono { font-family: var(--mono); font-size: 10.5px; letter-spacing: 0.01em; }

/* 邮戳式状态章：实线 = 已定，虚线 = 待定 / 进行中 */
.cm-stamp {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 18px;
  padding: 0 6px;
  border: 1px solid var(--border);
  border-radius: 4px;
  font-size: 10px;
  letter-spacing: 0.04em;
  color: var(--text-3);
  white-space: nowrap;
  flex: none;
}
.cm-stamp i { width: 4px; height: 4px; border-radius: 50%; background: currentColor; }
.cm-stamp.ok { color: var(--ok); border-color: color-mix(in srgb, var(--ok) 38%, var(--border)); }
.cm-stamp.warn { color: var(--warn); border-color: color-mix(in srgb, var(--warn) 38%, var(--border)); }
.cm-stamp.fail { color: var(--danger); border-color: color-mix(in srgb, var(--danger) 38%, var(--border)); }
.cm-stamp.dashed { border-style: dashed; }
.cm-stamp.mono { font-family: var(--mono); font-size: 10px; letter-spacing: 0.06em; color: var(--text-2); }

/* 右：巡查结算 */
.cm-settle {
  min-width: 0;
  padding-left: 16px;
  border-left: 1px dashed var(--border-soft);
}
.cm-set-main {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 14px;
}
.cm-set-big b {
  display: block;
  font-family: var(--mono);
  font-size: 30px;
  font-weight: 500;
  line-height: 1.05;
  letter-spacing: -0.02em;
  color: var(--text);
  font-variant-numeric: tabular-nums;
}
.cm-set-big span,
.cm-set-pair span {
  display: block;
  margin-top: 3px;
  font-size: 10.5px;
  color: var(--text-3);
}
.cm-set-pair { display: flex; gap: 16px; padding-bottom: 2px; }
.cm-set-pair b {
  display: block;
  font-family: var(--mono);
  font-size: 15px;
  font-weight: 500;
  line-height: 1.2;
  color: var(--text);
  font-variant-numeric: tabular-nums;
}
.cm-set-pair b.ok { color: var(--ok); }
.cm-set-pair b.fail { color: var(--danger); }
.cm-set-rate { margin-top: 12px; }
.cm-rate-track {
  height: 4px;
  border-radius: 99px;
  background: var(--border-soft);
  overflow: hidden;
}
.cm-rate-track i {
  display: block;
  height: 100%;
  border-radius: 99px;
  background: var(--danger);
  transition: width 0.3s ease;
}
.cm-set-rate span {
  display: block;
  margin-top: 5px;
  font-size: 10.5px;
  color: var(--text-3);
}
.cm-set-rate b { font-family: var(--mono); color: var(--text-2); font-weight: 500; }
.cm-set-note {
  margin-top: 9px;
  font-size: 11px;
  line-height: 1.6;
  color: var(--text-3);
}
.cm-board-foot {
  padding: 7px 14px;
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-3);
}
.cm-board-foot b { color: var(--text-2); font-weight: 500; }

/* ═══════ 往来 / 台账表 ═══════ */
.cm-sheet {
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  background: var(--panel);
  box-shadow: var(--shadow-1);
  overflow: hidden;
}
.cm-recent-head,
.cm-recent-row {
  display: grid;
  grid-template-columns: 100px 72px minmax(0, 1fr) 200px 88px 18px;
  align-items: center;
  gap: 14px;
}
.cm-recent-head {
  padding: 8px 14px;
  border-bottom: 1px solid var(--border-soft);
  background: var(--panel-2);
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.13em;
  text-transform: uppercase;
  color: var(--text-3);
}
.cm-recent-row {
  padding: 10px 14px;
  cursor: pointer;
  transition: background 0.12s;
}
.cm-recent-row + .cm-recent-row { border-top: 1px dashed var(--border-soft); }
.cm-recent-row:hover { background: var(--hover); }

.cm-time {
  font-family: var(--mono);
  font-size: 10.5px;
  letter-spacing: 0.02em;
  color: var(--text-3);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
/* 方向：来信 ↘ 收进 / 去信 ↗ 投出 */
.cm-dir {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  white-space: nowrap;
}
.cm-dir i {
  font-family: var(--mono);
  font-style: normal;
  font-size: 12px;
  width: 12px;
  text-align: center;
}
.cm-dir.inbound { color: var(--ok); }
.cm-dir.outbound { color: var(--accent); }

.cm-mail-main { min-width: 0; }
.cm-mail-subject {
  display: block;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.cm-mail-sub {
  display: block;
  margin-top: 2px;
  font-size: 11px;
  line-height: 1.5;
  color: var(--text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.cm-mail-sub.rule { color: var(--warn); }
.cm-mail-sub.err { color: var(--danger); }

/* 往来对象：邮路上的对方地址（真实 sender / recipient） */
.cm-party {
  font-family: var(--mono);
  font-size: 10.5px;
  letter-spacing: 0.01em;
  color: var(--text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cm-go { color: var(--text-3); display: flex; justify-content: flex-end; }
.cm-sheet-empty {
  padding: 18px 14px;
  text-align: center;
  font-size: 12px;
  color: var(--text-3);
}
.cm-sheet-foot {
  padding: 7px 14px;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--text-3);
}
.cm-sheet-foot b { color: var(--text-2); font-weight: 500; }
.cm-foot-link {
  border: 0;
  background: transparent;
  padding: 0;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--accent);
  cursor: pointer;
}
.cm-foot-link:hover { text-decoration: underline; }

/* ═══════ 邮局设置 ═══════ */
.cm-offers {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
  margin-bottom: 16px;
}
.cm-offer {
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  background: var(--panel);
  box-shadow: var(--shadow-1);
  overflow: hidden;
}
.cm-offer-block { margin-bottom: 16px; }
.cm-offer-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border-soft);
  background: var(--panel-2);
}
.cm-offer-no {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.1em;
  color: var(--text-3);
}
.cm-offer-title { min-width: 0; }
.cm-offer-label {
  display: block;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--text-3);
  margin-bottom: 2px;
}
.cm-offer-title h4 {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  letter-spacing: -0.005em;
  color: var(--text);
  white-space: nowrap;
}
.cm-offer-head .cm-stamp { margin-left: auto; }
.cm-offer-body { padding: 14px; }

.cm-field { margin-bottom: 12px; }
.cm-field:last-child { margin-bottom: 0; }
.cm-field label {
  display: block;
  margin-bottom: 5px;
  font-size: 11.5px;
  letter-spacing: 0.02em;
  color: var(--text-2);
}
.cm-field-row { display: flex; gap: 10px; }
.cm-field.flex-1 { flex: 1; min-width: 0; }
.cm-field.port { width: 104px; flex: none; }
.cm-field .form-input { height: 34px; }
.cm-pw { position: relative; }
.cm-pw .form-input { padding-right: 38px; }
.cm-eye {
  position: absolute;
  right: 6px;
  top: 50%;
  transform: translateY(-50%);
  width: 24px;
  height: 24px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--text-3);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}
.cm-eye:hover { background: var(--hover); color: var(--text); }

.cm-offer-test {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px dashed var(--border-soft);
  min-width: 0;
}
.cm-test-res {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--ok);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cm-test-res i { width: 5px; height: 5px; border-radius: 50%; background: var(--ok); flex: none; }
.cm-test-res.bad { color: var(--danger); }
.cm-test-res.bad i { background: var(--danger); }

.cm-field-help {
  margin-top: 5px;
  font-size: 11px;
  line-height: 1.6;
  color: var(--text-3);
}
.cm-field-help b { font-family: var(--mono); color: var(--text-2); font-weight: 500; }

/* 巡查开关：隐藏原生 checkbox，用全局 span.switch 表达状态 */
.cm-toggle-line {
  display: flex;
  align-items: center;
  gap: 10px;
  padding-top: 12px;
  margin-top: 2px;
  border-top: 1px dashed var(--border-soft);
  font-size: 12.5px;
  color: var(--text);
  cursor: pointer;
}
.cm-toggle-input {
  position: absolute;
  opacity: 0;
  width: 0;
  height: 0;
  pointer-events: none;
}
.cm-toggle-text { flex: 1; min-width: 0; }
.cm-toggle-text small {
  display: block;
  margin-top: 2px;
  font-size: 11px;
  color: var(--text-3);
}

.cm-gate-fixed { margin-top: 10px; }

.cm-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  padding-top: 2px;
}
.cm-actions-hint {
  margin-right: auto;
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-3);
}

/* ═══════ 台账工具条 ═══════ */
.cm-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}
.cm-toolbar .mode-toggle { flex: none; }
/* 筛选按钮按内容定宽：全局 .mode-toggle button 是 flex:1 等分，
   在「全部方向 / 全部状态」这种四字标签上会被挤成两行 */
.cm-toolbar .mode-toggle button {
  flex: 0 0 auto;
  padding: 5px 9px;
  font-size: 11.5px;
  white-space: nowrap;
}
.cm-icon-sq {
  flex: none;
  width: 32px;
  height: 32px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--panel);
  color: var(--text-2);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background 0.12s, color 0.12s;
}
.cm-icon-sq:hover { background: var(--hover); color: var(--text); }
.cm-toolbar-spacer { flex: 1; }
.cm-danger-ghost { color: var(--danger); border-color: color-mix(in srgb, var(--danger) 55%, var(--border)); }
.cm-danger-ghost:hover:not(:disabled) { background: var(--danger-soft); border-color: var(--danger); }

/* 台账表：列宽与「最近往来」保持一致，方便来回切换 */
.cm-log-head,
.cm-log-row {
  display: grid;
  grid-template-columns: 112px 70px minmax(0, 1fr) 200px 88px 18px;
  align-items: center;
  gap: 12px;
}
.cm-log-head {
  padding: 8px 14px;
  border-bottom: 1px solid var(--border-soft);
  background: var(--panel-2);
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.13em;
  text-transform: uppercase;
  color: var(--text-3);
}
.cm-log-row {
  padding: 10px 14px;
  cursor: pointer;
  transition: background 0.12s;
}
.cm-log-row + .cm-log-row { border-top: 1px dashed var(--border-soft); }
.cm-log-row:hover { background: var(--hover); }
.cm-log-foot {
  padding: 7px 14px;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--text-3);
}
.cm-log-foot b { color: var(--text-2); font-weight: 500; }

/* ═══════ 分页 ═══════ */
.cm-pager {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 12px;
}
.cm-pager-info {
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-3);
}
.cm-pager-info b { color: var(--text-2); font-weight: 500; }
.cm-pager-btns { display: flex; align-items: center; gap: 4px; }
.cm-page-btn {
  min-width: 28px;
  height: 28px;
  padding: 0 7px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--panel);
  color: var(--text-2);
  font-family: var(--mono);
  font-size: 11px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: border-color 0.12s, color 0.12s;
}
.cm-page-btn:hover:not(:disabled):not(.active) { border-color: var(--text-3); color: var(--text); }
.cm-page-btn.active { background: var(--accent); border-color: var(--accent); color: #fff; }
.cm-page-btn:disabled { opacity: 0.4; cursor: not-allowed; }
.cm-page-ellipsis {
  width: 20px;
  text-align: center;
  color: var(--text-3);
  font-size: 11px;
  user-select: none;
}

/* ═══════ 空态 ═══════ */
.cm-empty-box {
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  background: var(--panel);
  box-shadow: var(--shadow-1);
  padding: 42px 24px 46px;
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
}
.cm-plate {
  position: relative;
  width: 44px;
  height: 44px;
  border-radius: var(--r-md);
  border: 1px solid var(--border-soft);
  background: var(--panel-2);
  color: var(--text-2);
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.55);
}
.cm-plate::before {
  content: '';
  position: absolute;
  inset: 0;
  color: var(--text-2);
  opacity: 0.18;
  background-image: radial-gradient(currentColor 1px, transparent 1px);
  background-size: 8px 8px;
}
.cm-plate > * { position: relative; }
:root[data-theme='dark'] .cm-plate { box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06); }
.cm-empty-box h3 { margin: 13px 0 0; font-size: 14px; font-weight: 600; color: var(--text); }
.cm-empty-box p {
  margin: 6px 0 0;
  max-width: 450px;
  font-size: 12px;
  line-height: 1.7;
  color: var(--text-3);
}
.cm-empty-box p b { font-family: var(--mono); color: var(--text-2); font-weight: 500; }
.cm-empty-box .btn-primary { margin-top: 16px; }

/* ═══════ 信件单（模态正文） ═══════ */
.cm-record-card .modal-header { align-items: flex-start; }
.cm-modal-label {
  display: block;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--text-3);
  margin-bottom: 4px;
}
.cm-record {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px 18px;
  padding-bottom: 14px;
  margin-bottom: 14px;
  border-bottom: 1px dashed var(--border-soft);
}
.cm-dl { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.cm-dl > span {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--text-3);
}
.cm-dl > b { font-size: 12.5px; font-weight: 500; color: var(--text); word-break: break-word; }
.cm-dl > b.mono { font-family: var(--mono); font-size: 11.5px; }
.cm-block { margin-bottom: 14px; }
.cm-block:last-child { margin-bottom: 0; }
.cm-block-label {
  display: block;
  margin-bottom: 6px;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--text-3);
}
.cm-block-label.danger { color: var(--danger); }
.cm-letter {
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--chip-bg);
  font-size: 12.5px;
  line-height: 1.8;
  color: var(--text);
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 190px;
  overflow-y: auto;
}
/* Agent 回信：虚线强调框，与来信区分 */
.cm-reply {
  border: 1px dashed color-mix(in srgb, var(--accent) 45%, var(--border));
  background: var(--accent-soft);
}
.cm-error {
  padding: 10px 12px;
  border: 1px solid color-mix(in srgb, var(--danger) 35%, transparent);
  border-radius: 8px;
  background: var(--danger-soft);
  color: var(--danger);
  font-size: 12px;
  line-height: 1.65;
  word-break: break-word;
}

/* ═══════ Toast ═══════ */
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
  font-size: 12px;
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
.toast-container.success { border-color: var(--ok); }
.toast-container.success .toast-dot { background: var(--ok); }
.toast-container.error { border-color: var(--danger); }
.toast-container.error .toast-dot { background: var(--danger); }
.toast-container.info { border-color: var(--accent); }
.toast-container.info .toast-dot { background: var(--accent); }
.toast-message { white-space: nowrap; }
.toast-enter-active { transition: all 0.3s ease; }
.toast-leave-active { transition: all 0.25s ease; }
.toast-enter-from,
.toast-leave-to { opacity: 0; transform: translateX(-50%) translateY(-16px); }

/* ═══════ 响应式 ═══════ */
@media (max-width: 1100px) {
  .cm-board-body { grid-template-columns: minmax(0, 1fr) 268px; }
}

@media (max-width: 1024px) {
  .cm-offers { grid-template-columns: 1fr; }
}

@media (max-width: 860px) {
  .cm-board-body { grid-template-columns: 1fr; gap: 14px; }
  .cm-settle {
    padding-left: 0;
    padding-top: 13px;
    border-left: 0;
    border-top: 1px dashed var(--border-soft);
  }
  .cm-set-main { justify-content: flex-start; gap: 34px; }
}

@media (max-width: 760px) {
  .cm-header { flex-direction: column; align-items: flex-start; gap: 12px; }
  .page-sub { max-width: none; }
  .cm-head-actions { width: 100%; }
  .cm-head-actions .cm-watch { width: 100%; height: 36px; justify-content: center; }
  .cm-panel-bar { flex-direction: column; align-items: flex-start; gap: 10px; }

  /* 两张表：表头隐藏，行折三排（时刻 / 主题 / 对方） */
  .cm-recent-head,
  .cm-log-head { display: none; }
  .cm-recent-row,
  .cm-log-row {
    grid-template-columns: 88px minmax(0, 1fr) auto 16px;
    row-gap: 4px;
    padding: 11px 12px;
  }
  .cm-time { grid-column: 1; grid-row: 1; }
  .cm-dir { grid-column: 2; grid-row: 1; }
  .cm-recent-row .cm-stamp,
  .cm-log-row .cm-stamp { grid-column: 3; grid-row: 1; justify-self: end; }
  .cm-mail-main { grid-column: 1 / -1; grid-row: 2; }
  .cm-go { grid-column: 4; grid-row: 1; }
  .cm-party { grid-column: 1 / -1; grid-row: 3; }
  .cm-mail-sub { white-space: normal; }

  .cm-toolbar .mode-toggle { max-width: 100%; }
  .cm-toolbar-spacer { display: none; }
  .cm-danger-ghost { margin-left: auto; }

  .cm-field.port { width: 88px; }
  .cm-actions { flex-wrap: wrap; }
  .cm-actions-hint { width: 100%; }
  .cm-actions .btn-primary { flex: 1; }

  .cm-record { grid-template-columns: 1fr; }
  .cm-pager { flex-direction: column; align-items: flex-start; gap: 8px; }
}
</style>
