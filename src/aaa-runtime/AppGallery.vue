<script setup lang="ts">
/**
 * AppGallery — AAA 应用画廊
 *
 * 显示所有已注册的 AAA 应用卡片。
 * 用户点击卡片进入应用运行时；支持删除/导出应用，支持从目录导入应用。
 *
 * 所有确认/提示均使用模态窗口（不使用 confirm/alert），
 * 避免原生弹窗导致聊天输入框失焦。
 */
import { ref } from 'vue';
import type { AAAApp } from './types';
import { useModalA11y } from '../composables/useModalA11y';

withDefaults(defineProps<{
  /** 应用列表 */
  apps: AAAApp[];
  /** 是否加载中 */
  loading?: boolean;
}>(), {
  loading: false,
});

const emit = defineEmits<{
  (e: 'select', app: AAAApp): void;
  (e: 'delete', appId: string): void;
  /** 切换单个应用的 Agent CRUD 工具暴露开关（IPC 由父组件统一处理） */
  (e: 'toggle-agent-tools', app: AAAApp, enabled: boolean): void;
}>();

/** 正在导出的应用 ID（用于按钮禁用状态） */
const exportingId = ref<string | null>(null);
/** 正在导入 */
const importing = ref(false);

// ── 模态窗口状态 ──
const alertVisible = ref(false);
/** U-1: 提示弹窗 a11y 增强（焦点陷阱/Esc/焦点转移） */
const alertModalRef = ref<HTMLElement | null>(null);
const { modalAttrs: alertModalAttrs } = useModalA11y(alertVisible, alertModalRef, onAlertOk);
const alertTitle = ref('');
const alertMessage = ref('');

/** 显示提示弹窗（替代 alert） */
function showAlert(title: string, message: string) {
  alertTitle.value = title;
  alertMessage.value = message;
  alertVisible.value = true;
}

function onAlertOk() {
  alertVisible.value = false;
}

/** 格式化时间 */
function formatTime(dateStr: string): string {
  try {
    return new Date(dateStr).toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' });
  } catch {
    return dateStr;
  }
}

/** 判断是否为 emoji（非纯 ASCII 字符串） */
function isEmoji(str: string): boolean {
  // emoji 包含非 ASCII 字符，纯英文字母/数字不是 emoji
  return !/^[a-zA-Z0-9_]+$/.test(str);
}

/** 获取应用图标（icon 为 lucide 图标名时显示默认 emoji） */
function getAppIcon(icon: string | undefined): string {
  if (!icon) return '📦';
  // 如果 icon 是纯 ASCII 字符串（如 "Kanban"、"Blocks"），视为 lucide 图标名，不显示
  return isEmoji(icon) ? icon : '📦';
}

/** 应用 Agent 工具是否对 Agent 暴露（undefined 视为启用，兼容旧数据） */
function isAgentToolsEnabled(app: AAAApp): boolean {
  return app.agentToolsEnabled !== false;
}

/** 导出应用为目录 */
async function onExport(app: AAAApp, e: Event) {
  e.stopPropagation();
  if (exportingId.value) return;
  exportingId.value = app.id;
  try {
    const result = await window.electron.aaa.exportApp(app.id);
    if (result.success) {
      showAlert('导出成功', `已导出应用「${app.name}」到：\n${result.dir}`);
    } else if (result.error) {
      showAlert('导出失败', result.error);
    }
    // canceled 时不提示
  } catch (err: any) {
    showAlert('导出失败', err.message ?? String(err));
  } finally {
    exportingId.value = null;
  }
}

/** 从目录导入应用 */
async function onImport() {
  if (importing.value) return;
  importing.value = true;
  try {
    const result = await window.electron.aaa.importApp();
    if (result.success && result.app) {
      showAlert('导入成功', `已导入应用「${result.app.name}」`);
    } else if (result.error) {
      showAlert('导入失败', result.error);
    }
    // canceled 时不提示
  } catch (err: any) {
    showAlert('导入失败', err.message ?? String(err));
  } finally {
    importing.value = false;
  }
}
</script>

<template>
  <div class="app-gallery">
    <div class="gallery-header">
      <div class="header-brand">
        <span class="brand-label">AI 应用工厂</span>
        <h2>我的应用</h2>
      </div>
      <button
        class="import-btn"
        type="button"
        :disabled="importing"
        @click="onImport"
      >{{ importing ? '导入中...' : '📥 导入应用' }}</button>
    </div>

    <div v-if="loading" class="gallery-empty">
      <p>加载中...</p>
    </div>

    <div v-else-if="apps.length === 0" class="gallery-empty">
      <div class="empty-icon">📦</div>
      <h3>还没有任何应用</h3>
      <p>在聊天窗口告诉 AI 你想要什么应用，例如：<br/>"帮我创建一个图书管理应用"</p>
    </div>

    <div v-else class="gallery-grid">
      <div
        v-for="app in apps"
        :key="app.id"
        class="app-card"
        @click="emit('select', app)"
      >
        <div class="card-header">
          <span class="app-icon">{{ getAppIcon(app.icon) }}</span>
          <div class="card-actions">
            <button
              class="agent-toggle-btn"
              :class="{ 'is-off': !isAgentToolsEnabled(app) }"
              type="button"
              :title="isAgentToolsEnabled(app) ? '停用 Agent 工具（应用仍可正常使用）' : '启用 Agent 工具（Agent 可读写该应用数据）'"
              @click.stop="emit('toggle-agent-tools', app, !isAgentToolsEnabled(app))"
            >🤖</button>
            <button
              class="export-btn"
              type="button"
              :disabled="exportingId === app.id"
              :title="exportingId === app.id ? '导出中...' : '导出应用'"
              @click="onExport(app, $event)"
            >{{ exportingId === app.id ? '⏳' : '📥' }}</button>
            <button
              class="delete-btn"
              type="button"
              @click.stop="emit('delete', app.id)"
              title="删除应用"
            >✕</button>
          </div>
        </div>
        <div class="card-body">
          <h3 class="app-name">{{ app.name }}</h3>
          <p class="app-meta">
            <span class="meta-field">{{ app.schema.fields.length }} 个字段</span>
            <span class="meta-sep">·</span>
            <span class="meta-version">v{{ app.version }}</span>
            <span v-if="!isAgentToolsEnabled(app)" class="agent-off-badge" title="Agent 工具已停用，仅前端可用">Agent 已停</span>
          </p>
          <p class="app-time">创建于 {{ formatTime(app.createdAt) }}</p>
        </div>
        <div class="card-footer">
          <span class="enter-hint">点击进入 →</span>
        </div>
      </div>
    </div>

    <!-- 提示弹窗（替代 alert） -->
    <Teleport to="body">
      <div v-if="alertVisible" class="modal-overlay" @click.self="onAlertOk">
        <div class="modal-card confirm-card" ref="alertModalRef" v-bind="alertModalAttrs">
          <div class="modal-header">
            <h3>{{ alertTitle }}</h3>
            <button class="modal-close" @click="onAlertOk">✕</button>
          </div>
          <div class="modal-body" style="white-space: pre-line;">{{ alertMessage }}</div>
          <div class="modal-actions">
            <button class="btn-save" @click="onAlertOk">确定</button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.app-gallery {
  height: 100%;
  overflow-y: auto;
  padding: 48px 24px 24px;
}

.gallery-header {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 24px;
}

.header-brand {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.import-btn {
  padding: 8px 16px;
  background: var(--chip-bg);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  color: var(--text);
  font-size: var(--fs-base);
  cursor: pointer;
  transition: all 0.15s;
  white-space: nowrap;
}

.import-btn:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}

.import-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.brand-label {
  font-size: var(--fs-xs);
  letter-spacing: 1.5px;
  text-transform: uppercase;
  color: var(--text-2);
}

.gallery-header h2 {
  font-size: var(--fs-xl);
  font-weight: 600;
  color: var(--text);
}

.gallery-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 64px 24px;
  text-align: center;
  color: var(--text-2);
}

.empty-icon {
  font-size: 48px;
  margin-bottom: 16px;
  opacity: 0.5;
}

.gallery-empty h3 {
  font-size: var(--fs-lg);
  color: var(--text);
  margin-bottom: 8px;
}

.gallery-empty p {
  font-size: var(--fs-md);
  line-height: 1.6;
}

.gallery-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 16px;
}

.app-card {
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  padding: 16px;
  cursor: pointer;
  transition: all 0.15s;
  display: flex;
  flex-direction: column;
}

.app-card:hover {
  background: var(--hover);
  border-color: var(--accent);
  transform: translateY(-2px);
}

.card-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  margin-bottom: 12px;
}

.card-actions {
  display: flex;
  gap: 4px;
  align-items: center;
}

/* Agent 工具开关按钮（🤖）：启用态正常显示，停用态灰度 + 半透明示意 */
.agent-toggle-btn {
  background: none;
  border: none;
  cursor: pointer;
  padding: 2px 6px;
  border-radius: var(--radius-sm);
  font-size: var(--fs-md);
  opacity: 0;
  transition: opacity 0.15s, filter 0.15s, background 0.15s;
}

.app-card:hover .agent-toggle-btn,
.agent-toggle-btn.is-off {
  opacity: 1;
}

.agent-toggle-btn.is-off {
  filter: grayscale(1);
  opacity: 0.55;
}

.agent-toggle-btn:hover {
  background: var(--hover);
}

.export-btn {
  background: none;
  border: none;
  color: var(--text-2);
  cursor: pointer;
  padding: 2px 6px;
  border-radius: var(--radius-sm);
  font-size: var(--fs-md);
  opacity: 0;
  transition: opacity 0.15s, color 0.15s;
}

.app-card:hover .export-btn {
  opacity: 1;
}

.export-btn:hover:not(:disabled) {
  color: var(--accent);
  background: rgba(91, 141, 239, 0.1);
}

.export-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.app-icon {
  font-size: var(--fs-3xl);
}

.delete-btn {
  background: none;
  border: none;
  color: var(--text-2);
  cursor: pointer;
  padding: 2px 6px;
  border-radius: var(--radius-sm);
  font-size: var(--fs-sm);
  opacity: 0;
  transition: opacity 0.15s, color 0.15s;
}

.app-card:hover .delete-btn {
  opacity: 1;
}

.delete-btn:hover {
  color: var(--danger);
  background: rgba(232, 120, 120, 0.1);
}

.card-body {
  flex: 1;
}

.app-name {
  font-size: var(--fs-md);
  font-weight: 600;
  color: var(--text);
  margin-bottom: 6px;
}

.app-meta {
  font-size: var(--fs-sm);
  color: var(--text-2);
  display: flex;
  gap: 4px;
  align-items: center;
}

.meta-sep {
  opacity: 0.5;
}

/* Agent 已停徽章：警示色小胶囊，随主题令牌自适应 */
.agent-off-badge {
  font-size: var(--fs-xs);
  color: var(--warning);
  border: 1px solid var(--warning);
  border-radius: var(--radius-sm);
  padding: 0 5px;
  line-height: 16px;
  opacity: 0.85;
  white-space: nowrap;
}

.app-time {
  font-size: var(--fs-sm);
  color: var(--text-2);
  margin-top: 4px;
  opacity: 0.7;
}

.card-footer {
  margin-top: 12px;
  padding-top: 8px;
  border-top: 1px solid var(--border);
}

.enter-hint {
  font-size: var(--fs-sm);
  color: var(--accent);
}

/* 模态窗口 */
.modal-overlay {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: var(--z-modal);
}

.modal-card {
  background: var(--panel);
  border-radius: var(--radius-lg);
  width: 90%;
  max-width: 600px;
  max-height: 80vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.confirm-card {
  width: 400px;
}

.modal-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 16px 20px;
  border-bottom: 1px solid var(--border);
}

.modal-header h3 {
  font-size: var(--fs-lg);
  color: var(--text);
}

.modal-close {
  background: none;
  border: none;
  color: var(--text-2);
  cursor: pointer;
  font-size: var(--fs-lg);
}

.modal-body {
  font-size: var(--fs-md);
  color: var(--text-2);
  line-height: 1.7;
  padding: 20px;
}

.modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 20px;
  border-top: 1px solid var(--border);
}

.btn-save {
  background: var(--accent);
  color: var(--bg);
  border: none;
  border-radius: var(--radius-md);
  padding: 8px 16px;
  cursor: pointer;
  font-size: var(--fs-md);
}

.btn-save:hover {
  opacity: 0.9;
}
</style>
