<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed } from 'vue';
import { NotificationService } from '../../services/NotificationService';
import { useModalA11y } from '../../composables/useModalA11y';

interface TaskItem {
  id: string;
  title: string;
  instruction: string;
  model: string | null;
  provider_id: string | null;
  frequency: string;
  cron_expr: string | null;
  next_run_at: string;
  last_run_at: string | null;
  is_enabled: number;
  created_at: string;
  updated_at: string;
}

interface LogItem {
  id: string;
  task_id: string;
  task_title: string;
  status: string;
  model: string | null;
  result: string | null;
  error: string | null;
  started_at: string | null;
  completed_at: string | null;
  duration_ms: number | null;
  created_at: string;
}

interface ModelInfo {
  provider_id: string | null;
  provider_name: string | null;
  models: string[];
}

const activeTab = ref<'tasks' | 'logs'>('tasks');
const tasks = ref<TaskItem[]>([]);
const logs = ref<LogItem[]>([]);
const isLoading = ref(false);

// 任务表单
const showForm = ref(false);
/** U-1: 模态框 a11y 增强（焦点陷阱/Esc/焦点转移） */
const showFormModalRef = ref<HTMLElement | null>(null);
const { modalAttrs: showFormModalAttrs } = useModalA11y(showForm, showFormModalRef, closeForm);
const editingId = ref<string | null>(null);
const formTitle = ref('');
const formInstruction = ref('');
const formModel = ref('');
const formFrequency = ref('daily');
const formNextRunAt = ref('');
const modelInfo = ref<ModelInfo>({ provider_id: null, provider_name: null, models: [] });

// 日志筛选
const logStatusFilter = ref('');
const logKeyword = ref('');

// 日志详情
const showLogDetail = ref(false);
/** U-1: 日志详情弹窗 a11y 增强 */
const showLogDetailModalRef = ref<HTMLElement | null>(null);
const { modalAttrs: showLogDetailModalAttrs } = useModalA11y(showLogDetail, showLogDetailModalRef, closeLogDetail);
const logDetail = ref<LogItem | null>(null);

const frequencyLabels: Record<string, string> = {
  once: '仅一次',
  hourly: '每小时',
  daily: '每天',
  weekly: '每周',
  monthly: '每月',
};

const statusLabels: Record<string, { label: string; icon: string; color: string }> = {
  pending: { label: '待执行', icon: '⏳', color: 'var(--muted)' },
  running: { label: '执行中', icon: '🔄', color: 'var(--accent)' },
  success: { label: '成功', icon: '✅', color: 'var(--success)' },
  failed: { label: '失败', icon: '❌', color: 'var(--error)' },
  timeout: { label: '超时', icon: '⏱️', color: 'var(--warning)' },
};

const filteredLogs = computed(() => {
  let list = logs.value;
  if (logStatusFilter.value) {
    list = list.filter(l => l.status === logStatusFilter.value);
  }
  if (logKeyword.value.trim()) {
    const q = logKeyword.value.toLowerCase();
    list = list.filter(l => l.task_title.toLowerCase().includes(q));
  }
  return list;
});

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

function formatDuration(ms: number | null): string {
  if (!ms) return '-';
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatNextRun(dateStr: string): string {
  try {
    const d = new Date(dateStr);
    return d.toLocaleString('zh-CN', {
      month: 'short', day: 'numeric',
      hour: '2-digit', minute: '2-digit',
    });
  } catch {
    return dateStr;
  }
}

function getDefaultNextRunAt(): string {
  const d = new Date();
  d.setHours(d.getHours() + 1, 0, 0, 0);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

async function loadTasks() {
  isLoading.value = true;
  try {
    const rows = await window.electron.scheduler.listTasks();
    tasks.value = rows || [];
  } catch (e) {
    console.error('[SchedulerView] Failed to load tasks:', e);
    NotificationService.error('加载任务列表失败', 'scheduler');
  } finally {
    isLoading.value = false;
  }
}

async function loadLogs() {
  try {
    const rows = await window.electron.scheduler.listLogs({
      status: logStatusFilter.value || undefined,
      keyword: logKeyword.value.trim() || undefined,
    });
    logs.value = rows || [];
  } catch (e) {
    console.error('[SchedulerView] Failed to load logs:', e);
    NotificationService.error('加载日志失败', 'scheduler');
  }
}

async function loadModels() {
  try {
    modelInfo.value = await window.electron.scheduler.getModels();
  } catch (e) {
    console.error('[SchedulerView] Failed to load models:', e);
  }
}

async function saveTask() {
  if (!formTitle.value.trim() || !formInstruction.value.trim()) return;
  try {
    if (editingId.value) {
      await window.electron.scheduler.updateTask(editingId.value, {
        title: formTitle.value.trim(),
        instruction: formInstruction.value.trim(),
        model: formModel.value || null,
        provider_id: modelInfo.value.provider_id,
        frequency: formFrequency.value,
        next_run_at: new Date(formNextRunAt.value).toISOString(),
      });
      NotificationService.success('任务已更新', 'scheduler');
    } else {
      await window.electron.scheduler.createTask({
        title: formTitle.value.trim(),
        instruction: formInstruction.value.trim(),
        model: formModel.value || undefined,
        provider_id: modelInfo.value.provider_id || undefined,
        frequency: formFrequency.value,
        next_run_at: new Date(formNextRunAt.value).toISOString(),
      });
      NotificationService.success('任务已创建', 'scheduler');
    }
    closeForm();
    await loadTasks();
  } catch (e) {
    console.error('[SchedulerView] Failed to save task:', e);
    NotificationService.error(editingId.value ? '更新任务失败' : '创建任务失败', 'scheduler');
  }
}

async function deleteTask(id: string) {
  try {
    await window.electron.scheduler.deleteTask(id);
    await loadTasks();
    NotificationService.success('任务已删除', 'scheduler');
  } catch (e) {
    console.error('[SchedulerView] Failed to delete task:', e);
    NotificationService.error('删除任务失败', 'scheduler');
  }
}

async function toggleTaskEnabled(task: TaskItem) {
  try {
    await window.electron.scheduler.toggleTask(task.id, !task.is_enabled);
    await loadTasks();
  } catch (e) {
    console.error('[SchedulerView] Failed to toggle task:', e);
    NotificationService.error('切换任务状态失败', 'scheduler');
  }
}

function openForm() {
  editingId.value = null;
  formTitle.value = '';
  formInstruction.value = '';
  formModel.value = '';
  formFrequency.value = 'daily';
  formNextRunAt.value = getDefaultNextRunAt();
  showForm.value = true;
  loadModels();
}

function editTask(task: TaskItem) {
  editingId.value = task.id;
  formTitle.value = task.title;
  formInstruction.value = task.instruction;
  formModel.value = task.model || '';
  formFrequency.value = task.frequency;
  try {
    const d = new Date(task.next_run_at);
    const pad = (n: number) => String(n).padStart(2, '0');
    formNextRunAt.value = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  } catch {
    formNextRunAt.value = getDefaultNextRunAt();
  }
  showForm.value = true;
  loadModels();
}

function closeForm() {
  showForm.value = false;
  editingId.value = null;
}

async function viewLogDetail(log: LogItem) {
  try {
    const detail = await window.electron.scheduler.getLog(log.id);
    logDetail.value = detail;
    showLogDetail.value = true;
  } catch (e) {
    console.error('[SchedulerView] Failed to load log detail:', e);
    logDetail.value = log;
    showLogDetail.value = true;
  }
}

function closeLogDetail() {
  showLogDetail.value = false;
  logDetail.value = null;
}

function switchTab(tab: 'tasks' | 'logs') {
  activeTab.value = tab;
  if (tab === 'logs') {
    loadLogs();
  }
}

onMounted(() => {
  loadTasks();
  window.electron.scheduler.onTaskExecuted((data) => {
    NotificationService.info(data.message, 'scheduler');
    if (activeTab.value === 'tasks') loadTasks();
    if (activeTab.value === 'logs') loadLogs();
  });
});

onUnmounted(() => {
  window.electron.scheduler.removeTaskExecutedListener();
});
</script>

<template>
  <div class="scheduler-view">
    <!-- 顶部栏 -->
    <header class="scheduler-topbar">
      <div class="scheduler-brand">
        <span class="brand-label">SCHEDULED TASKS</span>
        <h2>定时任务</h2>
      </div>
      <div class="topbar-actions">
        <button v-if="activeTab === 'tasks'" class="btn-create" @click="openForm">+ 新建</button>
      </div>
    </header>

    <!-- 标签页切换 -->
    <div class="tab-bar">
      <button
        class="tab-btn"
        :class="{ active: activeTab === 'tasks' }"
        @click="switchTab('tasks')"
      >任务列表</button>
      <button
        class="tab-btn"
        :class="{ active: activeTab === 'logs' }"
        @click="switchTab('logs')"
      >任务日志</button>
    </div>

    <!-- ===== 任务列表页 ===== -->
    <main v-if="activeTab === 'tasks'" class="scheduler-content">
      <div v-if="isLoading" class="state-block">
        <div class="loading-spinner"></div>
        <p>加载中...</p>
      </div>

      <div v-else-if="tasks.length === 0" class="state-block">
        <div class="empty-icon">⏰</div>
        <p class="empty-title">暂无定时任务</p>
        <p class="empty-hint">点击右上角按钮创建第一个定时任务</p>
      </div>

      <div v-else class="task-list">
        <div v-for="task in tasks" :key="task.id" class="task-card">
          <div class="card-top">
            <div class="card-meta">
              <span class="freq-badge">{{ frequencyLabels[task.frequency] || task.frequency }}</span>
              <span v-if="task.model" class="model-badge">{{ task.model }}</span>
            </div>
            <div class="card-actions">
              <label class="toggle-switch" :title="task.is_enabled ? '点击禁用' : '点击启用'">
                <input type="checkbox" :checked="!!task.is_enabled" @change="toggleTaskEnabled(task)" />
                <span class="toggle-slider"></span>
              </label>
              <button class="action-btn" @click="editTask(task)" title="编辑">✎</button>
              <button class="action-btn delete" @click="deleteTask(task.id)" title="删除">✕</button>
            </div>
          </div>

          <h3 class="card-title" :class="{ disabled: !task.is_enabled }">{{ task.title }}</h3>
          <p class="card-instruction">{{ task.instruction }}</p>

          <div class="card-footer">
            <span class="card-time">
              ⏱ 下次: {{ formatNextRun(task.next_run_at) }}
            </span>
            <span v-if="task.last_run_at" class="card-time">
              上次: {{ formatTime(task.last_run_at) }}
            </span>
          </div>
        </div>
      </div>
    </main>

    <!-- ===== 任务日志页 ===== -->
    <main v-else class="scheduler-content">
      <!-- 筛选栏 -->
      <div class="log-filter-bar">
        <select v-model="logStatusFilter" class="filter-select" @change="loadLogs()">
          <option value="">全部状态</option>
          <option value="pending">待执行</option>
          <option value="running">执行中</option>
          <option value="success">成功</option>
          <option value="failed">失败</option>
          <option value="timeout">超时</option>
        </select>
        <div class="search-box">
          <span class="search-icon">🔍</span>
          <input
            v-model="logKeyword"
            type="text"
            placeholder="搜索任务名称..."
            class="search-input"
            @keyup.enter="loadLogs()"
          />
        </div>
        <button class="btn-refresh" @click="loadLogs()" title="刷新">↻</button>
      </div>

      <div v-if="filteredLogs.length === 0" class="state-block">
        <div class="empty-icon">📋</div>
        <p class="empty-title">暂无执行日志</p>
        <p class="empty-hint">任务执行后将在此显示日志记录</p>
      </div>

      <div v-else class="log-list">
        <div v-for="log in filteredLogs" :key="log.id" class="log-card">
          <div class="log-left">
            <span class="status-icon">{{ statusLabels[log.status]?.icon || '❓' }}</span>
            <div class="log-info">
              <span class="log-title">{{ log.task_title }}</span>
              <div class="log-meta">
                <span v-if="log.model" class="meta-item">{{ log.model }}</span>
                <span class="meta-item">耗时 {{ formatDuration(log.duration_ms) }}</span>
                <span class="meta-item">{{ formatTime(log.started_at) }}</span>
              </div>
              <p v-if="log.error" class="log-error">{{ log.error }}</p>
            </div>
          </div>
          <button class="btn-view" @click="viewLogDetail(log)">查看</button>
        </div>
      </div>
    </main>

    <!-- ===== 新建/编辑任务模态框 ===== -->
    <Teleport to="body">
      <div v-if="showForm" class="modal-overlay" @click.self="closeForm">
        <div class="modal-card" ref="showFormModalRef" v-bind="showFormModalAttrs">
          <div class="modal-header">
            <h3>{{ editingId ? '编辑定时任务' : '新建定时任务' }}</h3>
            <button class="modal-close" @click="closeForm">✕</button>
          </div>

          <div class="form-field">
            <label>任务标题</label>
            <input v-model="formTitle" type="text" placeholder="例如：每日新闻摘要" class="form-input" />
          </div>

          <div class="form-field">
            <label>任务指令</label>
            <textarea
              v-model="formInstruction"
              placeholder="描述你希望 Agent 执行的任务，例如：请帮我搜索今天的科技新闻并生成摘要..."
              class="form-textarea"
              rows="4"
            ></textarea>
          </div>

          <div class="form-row">
            <div class="form-field form-field-half">
              <label>执行模型</label>
              <select v-model="formModel" class="form-input form-select">
                <option value="">默认模型</option>
                <option v-for="m in modelInfo.models" :key="m" :value="m">{{ m }}</option>
              </select>
            </div>
            <div class="form-field form-field-half">
              <label>执行频次</label>
              <select v-model="formFrequency" class="form-input form-select">
                <option value="once">仅一次</option>
                <option value="hourly">每小时</option>
                <option value="daily">每天</option>
                <option value="weekly">每周</option>
                <option value="monthly">每月</option>
              </select>
            </div>
          </div>

          <div class="form-field">
            <label>首次执行时间</label>
            <input v-model="formNextRunAt" type="datetime-local" class="form-input" />
          </div>

          <div class="modal-actions">
            <button class="btn-cancel" @click="closeForm">取消</button>
            <button class="btn-save" @click="saveTask" :disabled="!formTitle.trim() || !formInstruction.trim()">
              {{ editingId ? '保存' : '创建' }}
            </button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- ===== 日志详情模态框 ===== -->
    <Teleport to="body">
      <div v-if="showLogDetail" class="modal-overlay" @click.self="closeLogDetail">
        <div class="modal-card modal-lg" ref="showLogDetailModalRef" v-bind="showLogDetailModalAttrs">
          <div class="modal-header">
            <h3>执行详情</h3>
            <button class="modal-close" @click="closeLogDetail">✕</button>
          </div>

          <div v-if="logDetail" class="log-detail">
            <div class="detail-meta">
              <div class="detail-row">
                <span class="detail-label">任务</span>
                <span class="detail-value">{{ logDetail.task_title }}</span>
              </div>
              <div class="detail-row">
                <span class="detail-label">状态</span>
                <span class="detail-value" :style="{ color: statusLabels[logDetail.status]?.color || 'var(--text)' }">
                  {{ statusLabels[logDetail.status]?.icon }} {{ statusLabels[logDetail.status]?.label || logDetail.status }}
                </span>
              </div>
              <div class="detail-row">
                <span class="detail-label">模型</span>
                <span class="detail-value">{{ logDetail.model || '默认' }}</span>
              </div>
              <div class="detail-row">
                <span class="detail-label">开始</span>
                <span class="detail-value">{{ logDetail.started_at ? new Date(logDetail.started_at).toLocaleString('zh-CN') : '-' }}</span>
              </div>
              <div class="detail-row">
                <span class="detail-label">完成</span>
                <span class="detail-value">{{ logDetail.completed_at ? new Date(logDetail.completed_at).toLocaleString('zh-CN') : '-' }}</span>
              </div>
              <div class="detail-row">
                <span class="detail-label">耗时</span>
                <span class="detail-value">{{ formatDuration(logDetail.duration_ms) }}</span>
              </div>
            </div>

            <div v-if="logDetail.error" class="detail-error">
              <span class="detail-label">错误信息</span>
              <p class="error-text">{{ logDetail.error }}</p>
            </div>

            <div v-if="logDetail.result" class="detail-result">
              <span class="detail-label">Agent 返回内容</span>
              <div class="result-content">{{ logDetail.result }}</div>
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
.scheduler-view {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding-top: 48px;
}

/* ========== 顶部栏 ========== */
.scheduler-topbar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 18px 24px;
  border-bottom: 1px solid var(--line);
}

.scheduler-brand {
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

.scheduler-brand h2 {
  font-size: var(--fs-xl);
  font-weight: 500;
  color: var(--text);
}

.topbar-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.btn-create {
  height: 38px;
  padding: 0 16px;
  border-radius: var(--radius-lg);
  border: none;
  background: var(--accent);
  color: var(--bg);
  font-size: var(--fs-base);
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  transition: all 0.25s ease;
  white-space: nowrap;
}

.btn-create:hover {
  opacity: 0.88;
  transform: translateY(-1px);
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
.scheduler-content {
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

.loading-spinner {
  width: 24px;
  height: 24px;
  border: 2px solid var(--line);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

/* ========== 任务列表 ========== */
.task-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.task-card {
  background: var(--card-bg);
  border: 1px solid var(--card-border);
  border-radius: var(--radius-xl);
  padding: 18px;
  transition: all 0.25s ease;
}

.task-card:hover {
  transform: translateY(-1px);
  background: var(--hover-bg);
  border-color: var(--line);
}

.card-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 12px;
}

.card-meta {
  display: flex;
  gap: 8px;
  align-items: center;
}

.freq-badge {
  height: 24px;
  padding: 0 10px;
  border-radius: var(--radius-full);
  background: var(--chip-bg);
  font-size: var(--fs-sm);
  display: flex;
  align-items: center;
  color: var(--accent);
  letter-spacing: 0.3px;
}

.model-badge {
  height: 24px;
  padding: 0 10px;
  border-radius: var(--radius-full);
  background: var(--chip-bg);
  font-size: var(--fs-sm);
  display: flex;
  align-items: center;
  color: var(--muted);
}

.card-actions {
  display: flex;
  gap: 4px;
  align-items: center;
}

.action-btn {
  width: 28px;
  height: 28px;
  border-radius: var(--radius-md);
  border: none;
  background: transparent;
  color: var(--muted);
  font-size: var(--fs-base);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all 0.2s ease;
}

.action-btn:hover {
  background: var(--hover-bg);
  color: var(--text);
}

.action-btn.delete:hover {
  color: var(--error);
}

.card-title {
  font-size: var(--fs-lg);
  font-weight: 500;
  line-height: 1.4;
  color: var(--text);
  margin-bottom: 8px;
  word-break: break-word;
}

.card-title.disabled {
  opacity: 0.5;
}

.card-instruction {
  font-size: var(--fs-base);
  color: var(--muted);
  line-height: 1.6;
  word-break: break-word;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.card-footer {
  margin-top: 14px;
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.card-time {
  font-size: var(--fs-sm);
  color: var(--muted);
}

/* ========== 开关组件 ========== */
.toggle-switch {
  position: relative;
  display: inline-block;
  width: 38px;
  height: 22px;
  cursor: pointer;
}

.toggle-switch input {
  opacity: 0;
  width: 0;
  height: 0;
}

.toggle-slider {
  position: absolute;
  inset: 0;
  background-color: var(--input-border);
  transition: 0.3s;
  border-radius: var(--radius-2xl);
}

.toggle-slider::before {
  content: "";
  position: absolute;
  height: 16px;
  width: 16px;
  left: 3px;
  bottom: 3px;
  background-color: var(--muted);
  transition: 0.3s;
  border-radius: 50%;
}

.toggle-switch input:checked + .toggle-slider {
  background-color: var(--accent);
}

.toggle-switch input:checked + .toggle-slider::before {
  transform: translateX(16px);
  background-color: var(--bg);
}

/* ========== 日志筛选栏 ========== */
.log-filter-bar {
  display: flex;
  gap: 10px;
  align-items: center;
  margin-bottom: 16px;
}

.filter-select {
  height: 36px;
  padding: 0 12px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--input-border);
  background: var(--input-bg);
  color: var(--text);
  font-size: var(--fs-base);
  font-family: inherit;
  outline: none;
  cursor: pointer;
  min-width: 110px;
}

.filter-select:focus {
  border-color: var(--accent);
}

.search-box {
  flex: 1;
  display: flex;
  align-items: center;
  height: 36px;
  padding: 0 12px;
  border-radius: var(--radius-lg);
  background: var(--input-bg);
  border: 1px solid var(--input-border);
  gap: 8px;
}

.search-icon {
  font-size: var(--fs-sm);
  flex-shrink: 0;
}

.search-input {
  flex: 1;
  background: transparent;
  border: none;
  outline: none;
  color: var(--text);
  font-size: var(--fs-base);
  font-family: inherit;
  min-width: 0;
}

.search-input::placeholder {
  color: var(--muted);
}

.btn-refresh {
  width: 36px;
  height: 36px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--input-border);
  background: var(--input-bg);
  color: var(--muted);
  font-size: var(--fs-lg);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all 0.2s ease;
}

.btn-refresh:hover {
  background: var(--hover-bg);
  color: var(--text);
}

/* ========== 日志列表 ========== */
.log-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.log-card {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 14px 16px;
  background: var(--card-bg);
  border: 1px solid var(--card-border);
  border-radius: var(--radius-lg);
  transition: all 0.2s ease;
}

.log-card:hover {
  background: var(--hover-bg);
  border-color: var(--line);
}

.log-left {
  display: flex;
  gap: 12px;
  align-items: flex-start;
  flex: 1;
  min-width: 0;
}

.status-icon {
  font-size: var(--fs-lg);
  flex-shrink: 0;
  margin-top: 2px;
}

.log-info {
  flex: 1;
  min-width: 0;
}

.log-title {
  font-size: var(--fs-md);
  font-weight: 500;
  color: var(--text);
  display: block;
  margin-bottom: 4px;
}

.log-meta {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
}

.meta-item {
  font-size: var(--fs-sm);
  color: var(--muted);
}

.log-error {
  font-size: var(--fs-sm);
  color: var(--error);
  margin-top: 6px;
  word-break: break-word;
  display: -webkit-box;
  -webkit-line-clamp: 1;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.btn-view {
  flex-shrink: 0;
  height: 30px;
  padding: 0 14px;
  border-radius: var(--radius-md);
  border: 1px solid var(--line);
  background: var(--chip-bg);
  color: var(--muted);
  font-size: var(--fs-sm);
  font-family: inherit;
  cursor: pointer;
  transition: all 0.2s ease;
  margin-left: 12px;
}

.btn-view:hover {
  background: var(--hover-bg);
  color: var(--text);
}

/* ========== 模态框 ========== */
.modal-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.45);
  backdrop-filter: blur(10px);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: var(--z-sticky);
  animation: fadeIn 0.2s ease;
}

@keyframes fadeIn {
  from { opacity: 0; }
  to { opacity: 1; }
}

.modal-card {
  width: 520px;
  max-width: 92vw;
  max-height: 85vh;
  background: var(--modal-bg);
  border: 1px solid var(--line);
  border-radius: var(--radius-2xl);
  padding: 24px;
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.35);
  animation: slideUp 0.25s ease;
  overflow-y: auto;
}

:root[data-theme="light"] .modal-card {
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.1);
}

.modal-lg {
  width: 640px;
}

@keyframes slideUp {
  from {
    opacity: 0;
    transform: translateY(16px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.modal-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 20px;
}

.modal-header h3 {
  font-size: var(--fs-lg);
  font-weight: 500;
  color: var(--text);
}

.modal-close {
  width: 34px;
  height: 34px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--line);
  background: var(--chip-bg);
  color: var(--muted);
  font-size: var(--fs-md);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all 0.2s ease;
}

.modal-close:hover {
  background: var(--hover-bg);
  color: var(--text);
}

/* ========== 表单 ========== */
.form-field {
  margin-bottom: 16px;
}

.form-field label {
  display: block;
  margin-bottom: 8px;
  font-size: var(--fs-sm);
  color: var(--muted);
  letter-spacing: 0.3px;
}

.form-row {
  display: flex;
  gap: 12px;
}

.form-field-half {
  flex: 1;
}

.form-input {
  width: 100%;
  padding: 12px 14px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--input-border);
  background: var(--input-bg);
  color: var(--text);
  font-size: var(--fs-md);
  font-family: inherit;
  outline: none;
  transition: border-color 0.2s ease;
}

.form-input:focus {
  border-color: var(--accent);
}

.form-input::placeholder {
  color: var(--muted);
}

.form-select {
  cursor: pointer;
  appearance: none;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%23999' stroke-width='2'%3E%3Cpath d='M6 9l6 6 6-6'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 12px center;
  padding-right: 32px;
}

.form-textarea {
  width: 100%;
  padding: 12px 14px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--input-border);
  background: var(--input-bg);
  color: var(--text);
  font-size: var(--fs-md);
  font-family: inherit;
  outline: none;
  resize: vertical;
  min-height: 100px;
  line-height: 1.7;
  transition: border-color 0.2s ease;
}

.form-textarea:focus {
  border-color: var(--accent);
}

.form-textarea::placeholder {
  color: var(--muted);
}

/* ========== 模态框按钮 ========== */
.modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 4px;
}

.btn-cancel {
  height: 38px;
  padding: 0 18px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--line);
  background: var(--chip-bg);
  color: var(--muted);
  font-size: var(--fs-base);
  font-family: inherit;
  cursor: pointer;
  transition: all 0.2s ease;
}

.btn-cancel:hover {
  background: var(--hover-bg);
  color: var(--text);
}

.btn-save {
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
  transition: all 0.2s ease;
}

.btn-save:hover {
  opacity: 0.88;
}

.btn-save:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

/* ========== 日志详情 ========== */
.log-detail {
  margin-bottom: 16px;
}

.detail-meta {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 8px 16px;
  margin-bottom: 16px;
}

.detail-row {
  display: contents;
}

.detail-label {
  font-size: var(--fs-sm);
  color: var(--muted);
  white-space: nowrap;
  line-height: 1.8;
}

.detail-value {
  font-size: var(--fs-base);
  color: var(--text);
}

.detail-error {
  margin-bottom: 16px;
}

.error-text {
  margin-top: 6px;
  padding: 12px;
  border-radius: var(--radius-lg);
  background: rgba(239, 68, 68, 0.08);
  border: 1px solid rgba(239, 68, 68, 0.15);
  color: var(--error);
  font-size: var(--fs-base);
  line-height: 1.6;
  word-break: break-word;
}

.detail-result {
  margin-bottom: 8px;
}

.result-content {
  margin-top: 6px;
  padding: 14px;
  border-radius: var(--radius-lg);
  background: var(--input-bg);
  border: 1px solid var(--input-border);
  color: var(--text);
  font-size: var(--fs-base);
  line-height: 1.8;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 400px;
  overflow-y: auto;
}
</style>
