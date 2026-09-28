<script setup lang="ts">
/**
 * 能力中心 - 管理页面
 *
 * 提供能力的增删改查、启用/禁用切换、测试执行等功能。
 * 采用与备忘录类似的卡片网格布局。
 */

import { ref, onMounted, computed } from 'vue';
import { storeToRefs } from 'pinia';
import { useCapabilityStore } from './CapabilityStore';
import { NotificationService } from '../../services/NotificationService';
import { useModalA11y } from '../../composables/useModalA11y';
import CapabilityEditor from './CapabilityEditor.vue';
import type { CapabilityManifest, CapabilityCategory } from '../../../electron/capability-types';

const store = useCapabilityStore();
/** U-1: 测试面板 a11y 增强（焦点陷阱/Esc/焦点转移）
 *  注：testPanelVisible 是 store state（reactive），需通过 storeToRefs 转 ref */
const { testPanelVisible } = storeToRefs(store);
const testPanelModalRef = ref<HTMLElement | null>(null);
const { modalAttrs: testPanelModalAttrs } = useModalA11y(testPanelVisible, testPanelModalRef, () => store.closeTestPanel());

// ========== 配置完整度计算（渲染进程轻量版，与主进程 computeAuthStatus/computeReadiness 逻辑保持一致） ==========

/** 占位符检测：匹配 {{var}} 形式 */
const PLACEHOLDER_PATTERN = /\{\{(\w+)\}\}/;

/** 判断字符串是否为占位符（未填写真实值） */
function isPlaceholder(value?: string | null): boolean {
  if (!value) return true;
  return PLACEHOLDER_PATTERN.test(value);
}

/**
 * 计算能力卡片的配置完整度标识
 * - 'ok'：可直接执行（绿色 ✓）
 * - 'warning'：可执行但有提示（黄色 ⚠）
 * - 'error'：不可执行（红色 ✗）
 */
function getReadinessLevel(cap: CapabilityManifest): 'ok' | 'warning' | 'error' {
  let level: 'ok' | 'warning' | 'error' = 'ok';

  // 1. 认证检查
  if (cap.executor.type === 'http') {
    const auth = cap.executor.auth;
    if (auth) {
      let authMissing = false;
      switch (auth.type) {
        case 'bearer':
        case 'api_key':
          if (isPlaceholder(auth.token)) authMissing = true;
          break;
        case 'basic':
          if (isPlaceholder(auth.username) || isPlaceholder(auth.password)) authMissing = true;
          break;
      }
      if (authMissing) return 'error';
    }
  }

  // 2. URL 检查
  if (cap.executor.type === 'http') {
    const url = cap.executor.url;
    if (!url || !url.startsWith('http')) return 'error';
    if (PLACEHOLDER_PATTERN.test(url)) level = 'warning';
  }

  // 3. inputSchema 检查
  if (!cap.inputSchema || !cap.inputSchema.properties) {
    if (level === 'ok') level = 'warning';
  }

  // 4. examples 检查
  if (!cap.examples || cap.examples.length === 0) {
    if (level === 'ok') level = 'warning';
  }

  return level;
}

/** 配置完整度图标与说明映射 */
const readinessLabels: Record<'ok' | 'warning' | 'error', { icon: string; text: string }> = {
  ok: { icon: '✓', text: '可直接执行' },
  warning: { icon: '⚠', text: '可执行但有提示' },
  error: { icon: '✗', text: '配置未完成' },
};

/**
 * ★ F3: 检测能力是否需要补全认证
 *
 * 返回值：
 * - { needed: true, type, missingFields } 需要补全认证
 * - { needed: false } 无需补全（要么不需要认证，要么已配置）
 */
function getAuthCompletionNeeded(cap: CapabilityManifest):
  | { needed: true; type: 'bearer' | 'basic' | 'api_key'; missingFields: string[] }
  | { needed: false } {
  if (cap.executor.type !== 'http') return { needed: false };
  const auth = cap.executor.auth;
  if (!auth) return { needed: false };

  const missingFields: string[] = [];
  switch (auth.type) {
    case 'bearer':
    case 'api_key':
      if (isPlaceholder(auth.token)) missingFields.push('token');
      break;
    case 'basic':
      if (isPlaceholder(auth.username)) missingFields.push('username');
      if (isPlaceholder(auth.password)) missingFields.push('password');
      break;
  }

  if (missingFields.length === 0) return { needed: false };
  return { needed: true, type: auth.type, missingFields };
}

/** 搜索关键词 */
const searchQuery = ref('');
/** 分类筛选 */
const activeCategory = ref<string>('all');

/** 分类标签映射 */
const categoryLabels: Record<string, string> = {
  information: '信息查询',
  content: '内容处理',
  system: '系统操作',
  external: '外部服务',
};

/** 执行器类型标签 */
const executorTypeLabels: Record<string, string> = {
  http: 'HTTP',
  script: 'Script',
};

/** 筛选后的能力列表 */
const filteredCapabilities = computed(() => {
  let list = store.capabilities;

  // 分类筛选
  if (activeCategory.value !== 'all') {
    list = list.filter(c => c.category === activeCategory.value);
  }

  // 搜索筛选
  if (searchQuery.value.trim()) {
    const q = searchQuery.value.toLowerCase();
    list = list.filter(c =>
      c.name.toLowerCase().includes(q) ||
      c.id.toLowerCase().includes(q) ||
      c.description.toLowerCase().includes(q) ||
      c.tags.some(t => t.toLowerCase().includes(q))
    );
  }

  return list;
});

/** 删除确认弹窗状态 */
const confirmVisible = ref(false);
/** U-1: 确认弹窗 a11y 增强 */
const confirmModalRef = ref<HTMLElement | null>(null);
const { modalAttrs: confirmModalAttrs } = useModalA11y(confirmVisible, confirmModalRef, onConfirmCancel);
const confirmTitle = ref('');
const confirmMessage = ref('');
let confirmResolve: ((value: boolean) => void) | null = null;

function showConfirm(title: string, message: string): Promise<boolean> {
  confirmTitle.value = title;
  confirmMessage.value = message;
  confirmVisible.value = true;
  return new Promise(resolve => { confirmResolve = resolve; });
}

function onConfirmOk() {
  confirmVisible.value = false;
  confirmResolve?.(true);
  confirmResolve = null;
}

function onConfirmCancel() {
  confirmVisible.value = false;
  confirmResolve?.(false);
  confirmResolve = null;
}

/** 切换能力启用/禁用 */
async function handleToggle(cap: CapabilityManifest) {
  const result = await store.toggleCapability(cap.id, !cap.enabled);
  if (result.success) {
    NotificationService.success(cap.enabled ? '已禁用' : '已启用', 'capability');
  } else {
    NotificationService.error(result.error || '操作失败', 'capability');
  }
}

/** 删除能力 */
async function handleDelete(cap: CapabilityManifest) {
  const ok = await showConfirm('删除能力', `确定删除「${cap.name}」？此操作不可恢复。`);
  if (!ok) return;
  const result = await store.deleteCapability(cap.id);
  if (result.success) {
    NotificationService.success('已删除', 'capability');
  } else {
    NotificationService.error(result.error || '删除失败', 'capability');
  }
}

/** 编辑能力 */
function handleEdit(cap: CapabilityManifest) {
  store.openEditEditor(cap.id);
}

/** 新建能力 */
function handleCreate() {
  store.openCreateEditor();
}

/** 测试能力 */
function handleTest(cap: CapabilityManifest) {
  // 构造默认测试参数
  const defaultArgs: Record<string, any> = {};
  if (cap.inputSchema.properties) {
    for (const [key, schema] of Object.entries(cap.inputSchema.properties)) {
      const s = schema as any;
      if (s.type === 'string') defaultArgs[key] = '';
      else if (s.type === 'number') defaultArgs[key] = 0;
      else if (s.type === 'boolean') defaultArgs[key] = false;
    }
  }
  store.testCapability(cap.id, defaultArgs);
}

/** 导出能力 */
async function handleExport(cap: CapabilityManifest) {
  const result = await store.exportCapability(cap.id);
  if (result.success) {
    NotificationService.success(`已导出到 ${result.path}`, 'capability');
  } else if (result.error !== '用户取消导出') {
    NotificationService.error(result.error || '导出失败', 'capability');
  }
}

/** 导入能力 */
async function handleImport() {
  const result = await store.importCapability();
  if (result.success) {
    NotificationService.success('能力导入成功', 'capability');
  } else if (result.error !== '用户取消导入') {
    NotificationService.error(result.error || '导入失败', 'capability');
  }
}

onMounted(() => {
  store.fetchCapabilities();
});
</script>

<template>
  <div class="capability-view">
    <!-- 顶部栏 -->
    <header class="topbar">
      <div class="brand">
        <span class="brand-label">CAPABILITY CENTER</span>
        <h2>能力中心</h2>
      </div>
      <div class="topbar-actions">
        <div class="search-box">
          <span class="search-icon">⌘</span>
          <input
            v-model="searchQuery"
            type="text"
            placeholder="搜索能力..."
            class="search-input"
          />
        </div>
        <button class="btn-import" @click="handleImport" title="导入能力包">↑ 导入</button>
        <button class="btn-create" @click="handleCreate">+ 注册能力</button>
      </div>
    </header>

    <!-- 筛选栏 -->
    <div class="filter-bar">
      <div class="filters">
        <button
          class="filter-chip"
          :class="{ active: activeCategory === 'all' }"
          @click="activeCategory = 'all'"
        >全部</button>
        <button
          v-for="(label, key) in categoryLabels"
          :key="key"
          class="filter-chip"
          :class="{ active: activeCategory === key }"
          @click="activeCategory = key"
        >{{ label }}</button>
      </div>
      <span class="count">{{ filteredCapabilities.length }} 个能力</span>
    </div>

    <!-- 内容区 -->
    <main class="content">
      <!-- 加载状态 -->
      <div v-if="store.loading" class="state-block">
        <div class="loading-spinner"></div>
        <p>加载中...</p>
      </div>

      <!-- 空状态 -->
      <div v-else-if="filteredCapabilities.length === 0" class="state-block">
        <div class="empty-icon">⚡</div>
        <p class="empty-title">暂无能力</p>
        <p class="empty-hint">点击右下角按钮注册第一个能力</p>
      </div>

      <!-- 卡片网格 -->
      <div v-else class="card-grid">
        <div
          v-for="cap in filteredCapabilities"
          :key="cap.id"
          class="cap-card"
          :class="{ disabled: !cap.enabled }"
        >
          <div class="card-top">
            <div class="card-tags">
              <span class="tag-category">{{ categoryLabels[cap.category] || cap.category }}</span>
              <span class="tag-executor">{{ executorTypeLabels[cap.executor.type] || cap.executor.type }}</span>
              <!-- ★ F1: 配置完整度角标 -->
              <span
                class="tag-readiness"
                :class="`readiness-${getReadinessLevel(cap)}`"
                :title="readinessLabels[getReadinessLevel(cap)].text"
              >{{ readinessLabels[getReadinessLevel(cap)].icon }}</span>
            </div>
            <div class="card-actions">
              <button class="action-btn" @click="handleTest(cap)" title="测试">▶</button>
              <button class="action-btn" @click="handleExport(cap)" title="导出">↓</button>
              <button class="action-btn" @click="handleEdit(cap)" title="编辑">✎</button>
              <button class="action-btn" @click="handleDelete(cap)" title="删除">✕</button>
            </div>
          </div>

          <h3 class="card-title">{{ cap.name }}</h3>
          <p class="card-desc">{{ cap.description }}</p>

          <div class="card-tags-row">
            <span v-for="tag in cap.tags.slice(0, 3)" :key="tag" class="tag-item">#{{ tag }}</span>
          </div>

          <div class="card-footer">
            <span class="card-id">{{ cap.id }}</span>
            <div class="footer-actions">
              <!-- ★ F3: 认证未配置时显示"补全认证"按钮 -->
              <button
                v-if="getAuthCompletionNeeded(cap).needed"
                class="auth-complete-btn"
                :title="`缺少 ${(getAuthCompletionNeeded(cap) as any).missingFields.join(', ')}，点击补全`"
                @click="handleEdit(cap)"
              >🔑 补全认证</button>
              <button
                class="toggle-btn"
                :class="{ on: cap.enabled }"
                @click="handleToggle(cap)"
              >{{ cap.enabled ? '已启用' : '已禁用' }}</button>
            </div>
          </div>
        </div>
      </div>
    </main>

    <!-- FAB -->
    <button class="fab" @click="handleCreate" title="注册新能力">+</button>

    <!-- 能力编辑器 -->
    <CapabilityEditor
      v-if="store.editorVisible"
      :capability="store.editingCapability"
      @close="store.closeEditor()"
      @saved="store.fetchCapabilities()"
    />

    <!-- 测试结果面板 -->
    <Teleport to="body">
      <div v-if="store.testPanelVisible" class="modal-overlay" @click.self="store.closeTestPanel()">
        <div class="modal-card" ref="testPanelModalRef" v-bind="testPanelModalAttrs">
          <div class="modal-header">
            <h3>测试结果</h3>
            <button class="modal-close" @click="store.closeTestPanel()">✕</button>
          </div>
          <div class="modal-body">
            <div v-if="!store.testResult" class="state-block">
              <div class="loading-spinner"></div>
              <p>执行中...</p>
            </div>
            <div v-else-if="store.testResult.success" class="test-success">
              <div class="test-badge success">成功</div>
              <pre class="test-output">{{ JSON.stringify(store.testResult.data, null, 2) }}</pre>
            </div>
            <div v-else class="test-fail">
              <div class="test-badge fail">失败</div>
              <p class="test-error">{{ store.testResult.error }}</p>
            </div>
          </div>
          <div class="modal-actions">
            <button class="btn-cancel" @click="store.closeTestPanel()">关闭</button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- 删除确认弹窗 -->
    <Teleport to="body">
      <div v-if="confirmVisible" class="modal-overlay" @click.self="onConfirmCancel">
        <div class="modal-card confirm-card" ref="confirmModalRef" v-bind="confirmModalAttrs">
          <div class="modal-header">
            <h3>{{ confirmTitle }}</h3>
            <button class="modal-close" @click="onConfirmCancel">✕</button>
          </div>
          <div class="modal-body">{{ confirmMessage }}</div>
          <div class="modal-actions">
            <button class="btn-cancel" @click="onConfirmCancel">取消</button>
            <button class="btn-danger" @click="onConfirmOk">确认删除</button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
/* ========== 布局 ========== */
.capability-view {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding-top: 48px;
}

/* ========== 顶部栏 ========== */
.topbar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 18px 24px;
  border-bottom: 1px solid var(--line);
}

.brand {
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

.brand h2 {
  font-size: var(--fs-xl);
  font-weight: 500;
  color: var(--text);
}

.topbar-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

/* ========== 搜索框 ========== */
.search-box {
  display: flex;
  align-items: center;
  height: 38px;
  padding: 0 14px;
  border-radius: var(--radius-lg);
  background: var(--input-bg);
  border: 1px solid var(--input-border);
  gap: 8px;
  width: 200px;
}

.search-icon {
  color: var(--muted);
  font-size: var(--fs-base);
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

/* ========== 按钮 ========== */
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

.btn-import {
  height: 38px;
  padding: 0 16px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--line);
  background: var(--chip-bg);
  color: var(--muted);
  font-size: var(--fs-base);
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  transition: all 0.25s ease;
  white-space: nowrap;
}

.btn-import:hover {
  background: var(--hover-bg);
  color: var(--text);
}

/* ========== 筛选栏 ========== */
.filter-bar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 24px;
  border-bottom: 1px solid var(--line);
}

.filters {
  display: flex;
  gap: 8px;
}

.filter-chip {
  height: 32px;
  padding: 0 14px;
  border-radius: var(--radius-full);
  border: 1px solid transparent;
  background: var(--chip-bg);
  color: var(--muted);
  font-size: var(--fs-sm);
  font-family: inherit;
  cursor: pointer;
  transition: all 0.2s ease;
}

.filter-chip.active {
  background: var(--hover-bg);
  border-color: var(--line);
  color: var(--text);
}

.filter-chip:hover:not(.active) {
  color: var(--muted);
}

.count {
  font-size: var(--fs-sm);
  color: var(--muted);
}

/* ========== 内容区 ========== */
.content {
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

/* ========== 卡片网格 ========== */
.card-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 16px;
}

/* ========== 卡片 ========== */
.cap-card {
  background: var(--card-bg);
  border: 1px solid var(--card-border);
  border-radius: var(--radius-xl);
  padding: 18px;
  min-height: 160px;
  display: flex;
  flex-direction: column;
  transition: all 0.25s ease;
}

.cap-card:hover {
  transform: translateY(-2px);
  background: var(--hover-bg);
  border-color: var(--line);
}

.cap-card.disabled {
  opacity: 0.55;
}

.card-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 12px;
}

.card-tags {
  display: flex;
  gap: 6px;
}

.tag-category,
.tag-executor {
  height: 22px;
  padding: 0 8px;
  border-radius: var(--radius-full);
  font-size: var(--fs-xs);
  display: flex;
  align-items: center;
  letter-spacing: 0.3px;
}

.tag-category {
  background: var(--chip-bg);
  color: var(--muted);
}

.tag-executor {
  background: rgba(214, 208, 196, 0.08);
  color: var(--accent);
}

:root[data-theme="light"] .tag-executor {
  background: rgba(140, 123, 103, 0.1);
}

/* ★ F1: 配置完整度角标 */
.tag-readiness {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: var(--fs-sm);
  font-weight: 600;
  cursor: help;
}

/* 可直接执行：绿色 */
.tag-readiness.readiness-ok {
  background: rgba(34, 197, 94, 0.15);
  color: var(--success);
  border: 1px solid rgba(34, 197, 94, 0.3);
}

/* 可执行但有提示：黄色 */
.tag-readiness.readiness-warning {
  background: rgba(245, 158, 11, 0.15);
  color: var(--warning);
  border: 1px solid rgba(245, 158, 11, 0.3);
}

/* 配置未完成：红色 */
.tag-readiness.readiness-error {
  background: rgba(239, 68, 68, 0.15);
  color: var(--error);
  border: 1px solid rgba(239, 68, 68, 0.3);
}

.card-actions {
  display: flex;
  gap: 2px;
}

.action-btn {
  width: 28px;
  height: 28px;
  border-radius: var(--radius-md);
  border: none;
  background: transparent;
  color: var(--muted);
  font-size: var(--fs-sm);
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

.card-title {
  font-size: var(--fs-lg);
  font-weight: 500;
  line-height: 1.4;
  color: var(--text);
  margin-bottom: 8px;
  word-break: break-word;
}

.card-desc {
  font-size: var(--fs-base);
  color: var(--muted);
  line-height: 1.6;
  flex: 1;
  word-break: break-word;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.card-tags-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 10px;
}

.tag-item {
  font-size: var(--fs-sm);
  color: var(--muted);
}

.card-footer {
  margin-top: 14px;
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.card-id {
  font-size: var(--fs-sm);
  color: var(--muted);
  font-family: monospace;
}

.toggle-btn {
  height: 26px;
  padding: 0 12px;
  border-radius: var(--radius-full);
  border: 1px solid var(--line);
  background: var(--chip-bg);
  color: var(--muted);
  font-size: var(--fs-sm);
  font-family: inherit;
  cursor: pointer;
  transition: all 0.2s ease;
}

.toggle-btn.on {
  background: rgba(214, 208, 196, 0.08);
  border-color: var(--accent);
  color: var(--accent);
}

/* ★ F3: footer 操作区容器 */
.footer-actions {
  display: flex;
  gap: 6px;
  align-items: center;
}

/* ★ F3: 补全认证按钮 */
.auth-complete-btn {
  height: 26px;
  padding: 0 10px;
  border-radius: var(--radius-full);
  border: 1px solid rgba(245, 158, 11, 0.4);
  background: rgba(245, 158, 11, 0.1);
  color: var(--warning);
  font-size: var(--fs-sm);
  font-family: inherit;
  cursor: pointer;
  transition: all 0.2s ease;
  animation: pulse-attention 2s ease-in-out infinite;
}

.auth-complete-btn:hover {
  background: rgba(245, 158, 11, 0.2);
  border-color: rgba(245, 158, 11, 0.6);
}

/* 提示性脉冲动画，吸引用户注意 */
@keyframes pulse-attention {
  0%, 100% {
    box-shadow: 0 0 0 0 rgba(245, 158, 11, 0.4);
  }
  50% {
    box-shadow: 0 0 0 4px rgba(245, 158, 11, 0);
  }
}

:root[data-theme="light"] .toggle-btn.on {
  background: rgba(140, 123, 103, 0.1);
}

/* ========== FAB ========== */
.fab {
  position: fixed;
  right: 28px;
  bottom: 28px;
  width: 52px;
  height: 52px;
  border-radius: var(--radius-xl);
  border: none;
  background: var(--accent);
  color: var(--bg);
  font-size: var(--fs-2xl);
  cursor: pointer;
  box-shadow: 0 8px 30px rgba(0, 0, 0, 0.25);
  transition: all 0.25s ease;
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: var(--z-dropdown);
}

:root[data-theme="light"] .fab {
  box-shadow: 0 8px 30px rgba(0, 0, 0, 0.1);
}

.fab:hover {
  transform: translateY(-3px) scale(1.04);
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
  max-height: 80vh;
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

@keyframes slideUp {
  from { opacity: 0; transform: translateY(16px); }
  to { opacity: 1; transform: translateY(0); }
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

.modal-body {
  margin-bottom: 16px;
}

.modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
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

.btn-danger {
  height: 38px;
  padding: 0 20px;
  border-radius: var(--radius-lg);
  border: none;
  background: var(--error);
  color: #fff;
  font-size: var(--fs-base);
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  transition: all 0.2s ease;
}

.btn-danger:hover {
  opacity: 0.85;
}

/* ========== 测试结果 ========== */
.test-badge {
  display: inline-block;
  padding: 4px 12px;
  border-radius: var(--radius-full);
  font-size: var(--fs-sm);
  font-weight: 500;
  margin-bottom: 12px;
}

.test-badge.success {
  background: rgba(34, 197, 94, 0.15);
  color: var(--success);
}

.test-badge.fail {
  background: rgba(239, 68, 68, 0.15);
  color: var(--error);
}

.test-output {
  background: var(--input-bg);
  border: 1px solid var(--input-border);
  border-radius: var(--radius-lg);
  padding: 14px;
  font-size: var(--fs-sm);
  line-height: 1.6;
  overflow-x: auto;
  max-height: 300px;
  overflow-y: auto;
  color: var(--text);
  font-family: 'Consolas', 'Monaco', monospace;
}

.test-error {
  color: var(--error);
  font-size: var(--fs-base);
  line-height: 1.6;
}

.confirm-card {
  width: 400px;
}
</style>
