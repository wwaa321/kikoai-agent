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
import type { Component } from 'vue';
import { AppWindow, Bot, Download, Trash2, Upload } from 'lucide-vue-next';
import type { AAAApp } from './types';
import { useModalA11y } from '../composables/useModalA11y';
import { resolveIcon } from '../toolbox/icon-resolver';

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

/**
 * 应用图标组件
 *
 * icon 为 lucide 图标名（如 DB 默认值 'AppWindow'）时返回图标组件；
 * icon 本身是 emoji 时返回 null（由模板直接渲染 emoji 文本）。
 * 未知图标名或空值统一回退到 AppWindow，避免所有应用都显示同一个 📦 占位。
 */
function appIconComponent(icon: string | undefined): Component | null {
  if (icon && isEmoji(icon)) return null;
  return resolveIcon(icon ?? '', AppWindow);
}

/** 应用 emoji 图标：仅当 icon 本身是 emoji 时返回，否则返回空串 */
function appIconEmoji(icon: string | undefined): string {
  return icon && isEmoji(icon) ? icon : '';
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
    <!-- 页头：复用全局 .page-topbar / .page-brand（20/14 + 底部分隔线） -->
    <div class="page-topbar">
      <div class="page-brand">
        <span class="brand-label">AI 应用工厂</span>
        <h2>我的应用</h2>
      </div>
      <button
        class="chip btn-new"
        type="button"
        :disabled="importing"
        @click="onImport"
      >
        <Upload :size="13" />
        {{ importing ? '导入中...' : '导入应用' }}
      </button>
    </div>

    <div v-if="loading" class="state-block">
      <div class="loading-spinner"></div>
      <span>加载中...</span>
    </div>

    <div v-else-if="apps.length === 0" class="empty-state">
      <div class="face">·︿·</div>
      <div class="title">还没有任何应用</div>
      <div class="hint">在聊天窗口告诉 AI 你想要什么应用，例如「帮我创建一个图书管理应用」</div>
    </div>

    <div v-else class="gallery-grid">
      <div
        v-for="app in apps"
        :key="app.id"
        class="app-card card card-hover"
        @click="emit('select', app)"
      >
        <div class="card-header">
          <span class="app-icon">
            <component
              :is="appIconComponent(app.icon)"
              v-if="appIconComponent(app.icon)"
              :size="24"
              :stroke-width="1.75"
            />
            <template v-else>{{ appIconEmoji(app.icon) }}</template>
          </span>
          <div class="card-actions">
            <button
              class="icon-btn"
              :class="{ 'agent-off': !isAgentToolsEnabled(app) }"
              type="button"
              :title="isAgentToolsEnabled(app) ? '停用 Agent 工具（应用仍可正常使用）' : '启用 Agent 工具（Agent 可读写该应用数据）'"
              @click.stop="emit('toggle-agent-tools', app, !isAgentToolsEnabled(app))"
            >
              <Bot :size="15" />
            </button>
            <button
              class="icon-btn"
              type="button"
              :disabled="exportingId === app.id"
              :title="exportingId === app.id ? '导出中...' : '导出应用'"
              @click="onExport(app, $event)"
            >
              <Download :size="15" />
            </button>
            <button
              class="icon-btn danger"
              type="button"
              @click.stop="emit('delete', app.id)"
              title="删除应用"
            >
              <Trash2 :size="15" />
            </button>
          </div>
        </div>
        <div class="card-body">
          <h3 class="app-name" :title="app.name">{{ app.name }}</h3>
          <p class="app-meta">
            <span class="meta-field">{{ app.schema.fields.length }} 个字段</span>
            <span class="meta-sep">·</span>
            <span class="meta-version">v{{ app.version }}</span>
            <!-- Agent 已停：全局状态胶囊（中性态） -->
            <span
              v-if="!isAgentToolsEnabled(app)"
              class="status-pill neutral"
              title="Agent 工具已停用，仅前端可用"
            ><i></i>Agent 已停</span>
          </p>
          <p class="app-time">创建于 {{ formatTime(app.createdAt) }}</p>
        </div>
      </div>
    </div>

    <!-- 提示弹窗（替代 alert） -->
    <Teleport to="body">
      <div v-if="alertVisible" class="modal-overlay" @click.self="onAlertOk">
        <div class="modal-card modal-sm" ref="alertModalRef" v-bind="alertModalAttrs">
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
/* 视图根容器：padding-top 38px 让位 TitleBar；左右留白由 App main-content 28px 统一提供 */
.app-gallery {
  height: 100%;
  overflow-y: auto;
  padding-top: 38px;
}

/* 导入按钮复用全局 .chip.btn-new，仅补禁用态（全局 chip 未定义 disabled） */
.chip:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.gallery-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 16px;
  margin-top: 16px;
}

/* 卡片底座由全局 .card / .card-hover 提供，本地仅留布局 */
.app-card {
  padding: 16px;
  cursor: pointer;
  display: flex;
  flex-direction: column;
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

/* 卡片操作钮：复用全局 .icon-btn / .icon-btn.danger（28×28 透明底 + hover 浮现） */
.agent-off {
  opacity: 0.42;
}

/* 导出中禁用态（全局 icon-btn 未定义 disabled） */
.icon-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.app-icon {
  display: flex;
  align-items: center;
  color: var(--text-2);
  font-size: var(--fs-2xl);
}

.card-body {
  flex: 1;
}

/* 标题：与图标（24px 线性图标）拉开层级，不再头重脚轻 */
.app-name {
  font-size: var(--fs-lg);
  font-weight: 600;
  color: var(--text);
  margin-bottom: 6px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.app-meta {
  font-size: var(--fs-sm);
  color: var(--text-2);
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  align-items: center;
}

.meta-sep {
  opacity: 0.5;
}

.app-time {
  font-size: var(--fs-sm);
  color: var(--text-2);
  margin-top: 4px;
  opacity: 0.7;
}
</style>
