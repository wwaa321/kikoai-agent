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

// 日志状态标签：pill 类映射全局 .status-pill 语义色（ok/neutral/running/danger）
const statusLabels: Record<string, { label: string; pill: string }> = {
  pending: { label: '待执行', pill: 'neutral' },
  running: { label: '执行中', pill: 'running' },
  success: { label: '成功', pill: 'ok' },
  failed: { label: '失败', pill: 'danger' },
  timeout: { label: '超时', pill: 'danger' },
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
        <button v-if="activeTab === 'tasks'" class="btn-primary" @click="openForm">+ 新建</button>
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

      <div v-else-if="tasks.length === 0" class="empty-state">
        <div class="face">·︿·</div>
        <p class="title">暂无定时任务</p>
        <p class="hint">点击右上角按钮创建第一个定时任务</p>
      </div>

      <div v-else class="task-list">
        <div v-for="task in tasks" :key="task.id" class="task-card card card-hover">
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
              <button class="icon-btn" @click="editTask(task)" title="编辑">✎</button>
              <button class="icon-btn danger" @click="deleteTask(task.id)" title="删除">✕</button>
            </div>
          </div>

          <h3 class="card-title" :class="{ disabled: !task.is_enabled }">{{ task.title }}</h3>
          <p class="card-instruction">{{ task.instruction }}</p>

          <div class="card-footer">
            <span class="card-time">
              下次: {{ formatNextRun(task.next_run_at) }}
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
          <!-- 搜索图标：与 HistoryView 同款 svg 放大镜（替换旧 🔍 emoji） -->
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5" stroke-linecap="round"/></svg>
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

      <div v-if="filteredLogs.length === 0" class="empty-state">
        <div class="face">·︿·</div>
        <p class="title">暂无执行日志</p>
        <p class="hint">任务执行后将在此显示日志记录</p>
      </div>

      <div v-else class="log-list">
        <div v-for="log in filteredLogs" :key="log.id" class="log-card card card-hover">
          <div class="log-left">
            <span class="status-pill" :class="statusLabels[log.status]?.pill || 'neutral'">
              <i></i>{{ statusLabels[log.status]?.label || log.status }}
            </span>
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
          <button class="chip btn-view" @click="viewLogDetail(log)">查看</button>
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
                <span class="status-pill" :class="statusLabels[logDetail.status]?.pill || 'neutral'">
                  <i></i>{{ statusLabels[logDetail.status]?.label || logDetail.status }}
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
  padding-top: 38px; /* TitleBar 38px 浮层让位（阶段2 定律） */
}

/* ========== 顶部栏 ========== */
/* 页头范式（阶段3 定型）：padding 20px 0 14px，左右 28px 由 App main-content 提供 */
.scheduler-topbar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 20px 0 14px;
  border-bottom: 1px solid var(--border);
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
  color: var(--text-3);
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

/* 新建按钮：T4-3 起接入全局 .btn-primary（components.css） */

/* ========== 标签页 ========== */
.tab-bar {
  flex-shrink: 0;
  display: flex;
  gap: 4px;
  padding: 0 0 14px;
  border-bottom: 1px solid var(--border);
}

.tab-btn {
  height: 36px;
  padding: 0 18px;
  border-radius: var(--radius-lg);
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-2);
  font-size: var(--fs-base);
  font-family: inherit;
  cursor: pointer;
  transition: all 0.2s ease;
}

.tab-btn.active {
  background: var(--hover);
  border-color: var(--border);
  color: var(--text);
}

/* ========== 内容区 ========== */
.scheduler-content {
  flex: 1;
  overflow-y: auto;
  padding: 20px 0 100px;
}

/* ========== 状态提示 ========== */
/* 加载态与空状态：T4-3 起接入全局 .state-block / .loading-spinner /
   .empty-state（components.css） */

/* ========== 任务列表 ========== */
.task-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

/* 视觉底座由全局 .card + .card-hover 提供，此处仅布局与上浮动效 */
.task-card {
  border-radius: var(--radius-xl);
  padding: 18px;
  transition: transform 0.25s ease;
}

.task-card:hover {
  transform: translateY(-1px);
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
  color: var(--text-2);
}

.card-actions {
  display: flex;
  gap: 4px;
  align-items: center;
}

/* 卡片操作钮：T4-3 起接入全局 .icon-btn / .icon-btn.danger（components.css） */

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
  color: var(--text-2);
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
  color: var(--text-3);
}

/* ========== 开关组件 ========== */
/* label.toggle-switch 为 input checkbox 结构（与全局 span.switch 元素隔离，
   阶段1 决策保留 input 结构），此处仅令牌化颜色（规范 5.1 语言） */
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

/* 滑块轨道：关闭 --track-off / 开启 --accent，白圆滑块 */
.toggle-slider {
  position: absolute;
  inset: 0;
  background-color: var(--track-off);
  transition: 0.15s;
  border-radius: var(--radius-full);
}

.toggle-slider::before {
  content: "";
  position: absolute;
  height: 16px;
  width: 16px;
  left: 3px;
  bottom: 3px;
  background-color: #fff;
  transition: 0.15s;
  border-radius: 50%;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.15);
}

.toggle-switch input:checked + .toggle-slider {
  background-color: var(--accent);
}

.toggle-switch input:checked + .toggle-slider::before {
  transform: translateX(16px);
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
  border: 1px solid var(--border);
  background: var(--chip-bg);
  color: var(--text);
  font-size: var(--fs-base);
  font-family: inherit;
  outline: none;
  cursor: pointer;
  min-width: 110px;
}

.filter-select:focus {
  border-color: var(--text-3);
}

.search-box {
  flex: 1;
  display: flex;
  align-items: center;
  height: 36px;
  padding: 0 12px;
  border-radius: var(--radius-lg);
  background: var(--chip-bg);
  border: 1px solid var(--border);
  gap: 8px;
}

.search-box svg {
  color: var(--text-3);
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
  color: var(--text-3);
}

/* 工具条刷新钮：36px 描边方块（与筛选下拉同高，区别于纯 hover 操作钮） */
.btn-refresh {
  width: 36px;
  height: 36px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--border);
  background: var(--chip-bg);
  color: var(--text-2);
  font-size: var(--fs-lg);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all 0.2s ease;
}

.btn-refresh:hover {
  background: var(--hover);
  color: var(--text);
}

/* ========== 日志列表 ========== */
.log-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

/* 视觉底座由全局 .card + .card-hover 提供，此处仅布局 */
.log-card {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 14px 16px;
  border-radius: var(--radius-lg);
}

.log-left {
  display: flex;
  gap: 12px;
  align-items: flex-start;
  flex: 1;
  min-width: 0;
}

/* 状态徽章：T4-3 起接入全局 .status-pill（components.css），
   状态色由 statusLabels.pill 映射（ok/neutral/running/danger） */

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
  color: var(--text-3);
}

.log-error {
  font-size: var(--fs-sm);
  color: var(--danger);
  margin-top: 6px;
  word-break: break-word;
  display: -webkit-box;
  -webkit-line-clamp: 1;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

/* 查看按钮：视觉走全局 .chip，此处仅布局属性 */
.btn-view {
  flex-shrink: 0;
  margin-left: 12px;
}

/* ========== 模态框 / 表单 / 模态按钮 ==========
   T4-3 起接入全局公共类（src/styles/components.css）：
   .modal-overlay / .modal-card(.modal-lg) / .modal-header / .modal-close /
   .modal-body / .modal-actions / .form-* / .btn-cancel / .btn-save */

/* 本地表单卡为多字段长表单：覆盖全局默认宽度并限高滚动 */
.modal-card {
  width: 520px;
  max-height: 85vh;
  overflow-y: auto;
}

/* select 下拉箭头：appearance:none 后的原生箭头补偿（本地增强，不上提全局） */
.form-select {
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%23999' stroke-width='2'%3E%3Cpath d='M6 9l6 6 6-6'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 12px center;
  padding-right: 32px;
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
  color: var(--text-3);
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
  background: var(--danger-soft);
  border: 1px solid var(--error-border);
  color: var(--danger);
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
  background: var(--chip-bg);
  border: 1px solid var(--border);
  color: var(--text);
  font-size: var(--fs-base);
  line-height: 1.8;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 400px;
  overflow-y: auto;
}
</style>
