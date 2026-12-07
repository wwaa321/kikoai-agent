<script setup lang="ts">
/**
 * 能力中心 - 管理页面
 *
 * 提供能力的增删改查、启用/禁用切换、试运行等功能。
 * 布局为「能力控制台」：一张面板 + 若干能力行，展开行时从行内翻出一张折页纸，
 * 展示参数、示例与该行的试运行结果（设计依据见 docs/design-system.md 3.2 / 3.5.1）。
 */

import { ref, onMounted, computed } from 'vue';
import { useCapabilityStore } from './CapabilityStore';
import { NotificationService } from '../../services/NotificationService';
import { useModalA11y } from '../../composables/useModalA11y';
import CapabilityEditor from './CapabilityEditor.vue';
import type { CapabilityManifest } from '../../../electron/capability-types';

const store = useCapabilityStore();

// ========== 配置完整度计算（渲染进程轻量版，与主进程 computeAuthStatus/computeReadiness 逻辑保持一致） ==========

/** 占位符检测：匹配 {{var}} 形式 */
const PLACEHOLDER_PATTERN = /\{\{(\w+)\}\}/;

/** 判断字符串是否为占位符（未填写真实值） */
function isPlaceholder(value?: string | null): boolean {
  if (!value) return true;
  return PLACEHOLDER_PATTERN.test(value);
}

/**
 * 计算能力的配置完整度标识（行内状态灯与就绪概览共用）
 * - 'ok'：可直接执行
 * - 'warning'：可执行但有提示
 * - 'error'：不可执行
 */
function readinessLevel(cap: CapabilityManifest): 'ok' | 'warning' | 'error' {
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

// ========== 行内交互：展开 / 试运行 / 状态 ==========

/** 当前展开的能力 id（同一时间只展开一行，避免整页变成表单堆） */
const expandedId = ref<string | null>(null);

/** 切换行的展开状态 */
function toggleExpand(cap: CapabilityManifest) {
  expandedId.value = expandedId.value === cap.id ? null : cap.id;
}

/** 单个能力的试运行状态：loading 用于禁用按钮，result 最近一次结果 */
interface RunState {
  loading: boolean;
  result?: { success: boolean; data?: any; error?: string };
}

/** 按能力 id 记录试运行状态，结果只落在该行展开区内 */
const runStates = ref<Record<string, RunState>>({});

/** 分类计数：不受当前筛选影响，保证 chip 上的数字始终代表整体分布 */
const categoryCounts = computed<Record<string, number>>(() => {
  const counts: Record<string, number> = {};
  for (const cap of store.capabilities) {
    counts[cap.category] = (counts[cap.category] ?? 0) + 1;
  }
  return counts;
});

/** 就绪概览：给筛选栏右侧的"就绪 x / 总数"用 */
const readinessCounts = computed(() => {
  const counts: { ok: number; warning: number; error: number } = { ok: 0, warning: 0, error: 0 };
  for (const cap of store.capabilities) counts[readinessLevel(cap)] += 1;
  return counts;
});

/**
 * 行状态（决定状态灯颜色与停用行的弱化样式）
 * 优先级：配置错误 > 已停用 > 有提示 > 就绪
 * 错误优先于停用：坏配置即使被关掉也需要被看见
 */
function rowState(cap: CapabilityManifest): 'ok' | 'warn' | 'error' | 'off' {
  const level = readinessLevel(cap);
  if (level === 'error') return 'error';
  if (!cap.enabled) return 'off';
  return level === 'warning' ? 'warn' : 'ok';
}

/** 执行器摘要：HTTP 显示「方法 + 路径」，其他类型退化为类型名 */
function executorSummary(cap: CapabilityManifest): string {
  const executor = cap.executor;
  if (executor.type !== 'http') return executor.type;
  try {
    const url = new URL(executor.url);
    return `${executor.method} ${url.pathname}${url.search}`;
  } catch {
    // 占位符或相对路径无法被 URL 解析时，直接展示原文
    return executor.url;
  }
}

/** 参数列表：把 inputSchema 拍平成「名称 / 类型 / 是否必填」，供行内展示 */
function paramList(cap: CapabilityManifest): Array<{ name: string; type: string; required: boolean }> {
  const properties = cap.inputSchema?.properties ?? {};
  const required = new Set(cap.inputSchema?.required ?? []);
  return Object.entries(properties).map(([name, schema]) => {
    const raw = schema as any;
    let type = String(raw?.type ?? 'any');
    // 数组补上元素类型，如 string[]
    if (type === 'array' && raw?.items?.type) type = `${raw.items.type}[]`;
    return { name, type, required: required.has(name) };
  });
}

/** 试运行结果文本：字符串直接展示，对象序列化为可读 JSON */
function runText(cap: CapabilityManifest): string {
  const result = runStates.value[cap.id]?.result;
  if (!result) return '';
  if (!result.success) return result.error || '未知错误';
  if (typeof result.data === 'string') return result.data;
  try {
    return JSON.stringify(result.data, null, 2);
  } catch {
    return String(result.data);
  }
}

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

/** 行内试运行：先展开该行，再把结果写回这一行（不弹窗、不打断整页操作） */
async function runTest(cap: CapabilityManifest) {
  expandedId.value = cap.id;

  // 按 schema 类型构造中性默认参数，保证请求结构合法
  const args: Record<string, any> = {};
  for (const [key, schema] of Object.entries(cap.inputSchema?.properties ?? {})) {
    const s = schema as any;
    if (s?.default !== undefined) {
      args[key] = s.default;
    } else if (s?.type === 'string') {
      args[key] = '';
    } else if (s?.type === 'number' || s?.type === 'integer') {
      args[key] = 0;
    } else if (s?.type === 'boolean') {
      args[key] = false;
    } else if (s?.type === 'array') {
      args[key] = [];
    } else if (s?.type === 'object') {
      args[key] = {};
    }
  }

  // 保留上一次结果，避免加载中时展开区突然变空
  runStates.value[cap.id] = { loading: true, result: runStates.value[cap.id]?.result };
  try {
    const result = await window.electron.capability.testExecute(cap.id, args);
    runStates.value[cap.id] = { loading: false, result };
  } catch (err: any) {
    // IPC 层异常（如主进程未注册通道）也要给出可读反馈
    runStates.value[cap.id] = {
      loading: false,
      result: { success: false, error: err?.message || '试运行失败：IPC 调用异常' },
    };
  }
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
    <!-- 页头：搜索 + 导入 + 注册（注册只保留这一个入口，移除浮动按钮） -->
    <header class="topbar">
      <div class="brand">
        <span class="brand-label">Capability Console</span>
        <h2>能力中心</h2>
        <p class="page-sub">注册、试运行与分发 Agent 可调用的能力。配置不完整的能力会提前标出，避免调用时才失败。</p>
      </div>
      <div class="topbar-actions">
        <div class="search-box">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m16.5 16.5 4 4"/></svg>
          <input
            v-model="searchQuery"
            type="text"
            placeholder="搜索名称 / ID / 描述"
            class="search-input"
            autocomplete="off"
          />
        </div>
        <button class="btn-import" @click="handleImport" title="导入能力包">导入能力包</button>
        <button class="btn-create" @click="handleCreate">注册能力</button>
      </div>
    </header>

    <!-- 筛选：分段控件与人格配置页同款；右侧给就绪概览 -->
    <div class="filter-bar">
      <div class="mode-toggle filter-seg">
        <button
          type="button"
          :class="{ active: activeCategory === 'all' }"
          @click="activeCategory = 'all'"
        >全部 ({{ store.capabilities.length }})</button>
        <button
          v-for="(label, key) in categoryLabels"
          :key="key"
          type="button"
          :class="{ active: activeCategory === key }"
          @click="activeCategory = key"
        >{{ label }} ({{ categoryCounts[key] ?? 0 }})</button>
      </div>
      <span class="filter-spacer"></span>
      <span class="readiness-summary">
        就绪 <b>{{ readinessCounts.ok }}</b> / {{ store.capabilities.length }}
        · 待补全 {{ readinessCounts.warning }}
        · 不可用 {{ readinessCounts.error }}
      </span>
    </div>

    <!-- 内容区：一张控制台面板 + 行（行内展开） -->
    <main class="content">
      <div v-if="store.loading" class="state-block">
        <div class="loading-spinner"></div>
        <p>加载中...</p>
      </div>

      <div v-else-if="filteredCapabilities.length === 0" class="state-block">
        <div class="empty-icon">·︿·</div>
        <p class="empty-title">{{ searchQuery.trim() || activeCategory !== 'all' ? '没有匹配的能力' : '暂无能力' }}</p>
        <p class="empty-hint">{{ searchQuery.trim() || activeCategory !== 'all' ? '换个关键词或切回「全部」分类' : '点击右上角「注册能力」创建第一个能力' }}</p>
      </div>

      <div v-else class="console">
        <div class="console-head">
          <span></span>
          <span>能力</span>
          <span class="exec-col">执行器</span>
          <span class="right">操作</span>
        </div>

        <div
          v-for="cap in filteredCapabilities"
          :key="cap.id"
          class="row"
          :class="{ open: expandedId === cap.id }"
          :data-state="rowState(cap)"
        >
          <div class="row-main" @click="toggleExpand(cap)">
            <!-- 状态灯：就绪 / 待补全 / 不可用 / 停用 -->
            <span class="led"></span>

            <div class="row-info">
              <div class="name-line">
                <span class="name" :title="cap.name">{{ cap.name }}</span>
                <span class="cap-id">{{ cap.id }}</span>
                <!-- 只在异常时出现，正常态不占位 -->
                <span v-if="getAuthCompletionNeeded(cap).needed" class="issue needs-auth">待补全认证</span>
                <span v-else-if="readinessLevel(cap) === 'error'" class="issue broken">配置未完成</span>
              </div>
              <p class="desc" :title="cap.description">{{ cap.description }}</p>
            </div>

            <div class="executor" :title="executorSummary(cap)">
              <span class="kind">{{ executorTypeLabels[cap.executor.type] || cap.executor.type }}</span>{{ executorSummary(cap) }}
            </div>

            <div class="row-actions">
              <button
                class="run-btn"
                :disabled="readinessLevel(cap) === 'error' || !cap.enabled || !!runStates[cap.id]?.loading"
                @click.stop="runTest(cap)"
              >{{ runStates[cap.id]?.loading ? '运行中…' : '试运行' }}</button>
              <span class="switch" :class="{ on: cap.enabled }" :title="cap.enabled ? '已启用' : '已停用'" @click.stop="handleToggle(cap)"></span>
              <button class="chev" aria-label="展开" @click.stop="toggleExpand(cap)">
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6"><path d="M6 9l6 6 6-6" stroke-linecap="round" stroke-linejoin="round"/></svg>
              </button>
            </div>
          </div>

          <!-- 展开区：一张从行内翻折出来的纸（内缩 + 折痕双线，见 design-system 3.5.1） -->
          <div v-if="expandedId === cap.id" class="detail">
            <div class="detail-grid">
              <span class="detail-label">参数</span>
              <div class="param-list">
                <span v-for="p in paramList(cap)" :key="p.name" class="param" :class="{ required: p.required }">
                  <span class="pname">{{ p.name }}</span>
                  <span class="ptype">{{ p.type }}</span>
                </span>
                <span v-if="paramList(cap).length === 0" class="hint-text">该能力未声明输入参数</span>
              </div>

              <span class="detail-label">示例</span>
              <span class="hint-text">
                <template v-if="(cap.examples?.length ?? 0) > 0">{{ cap.examples?.length }} 条示例 · 可直接用于 Agent 提示词</template>
                <template v-else>暂无示例，Agent 可能猜错参数格式</template>
              </span>
            </div>

            <!-- 试运行结果：内联展示，不打断整页操作 -->
            <div
              v-if="runStates[cap.id]?.result"
              class="run-result"
              :class="runStates[cap.id].result?.success ? 'success' : 'fail'"
            >
              <div class="run-head">
                <span class="badge">{{ runStates[cap.id].result?.success ? '成功' : '失败' }}</span>
                {{ runStates[cap.id].result?.success ? '执行完成' : '执行失败' }}
              </div>
              <pre class="run-body">{{ runText(cap) }}</pre>
            </div>

            <div class="detail-actions">
              <button v-if="getAuthCompletionNeeded(cap).needed" class="text-btn accent" @click="handleEdit(cap)">补全认证</button>
              <button class="text-btn" @click="handleEdit(cap)">编辑</button>
              <button class="text-btn" @click="handleExport(cap)">导出</button>
              <button class="text-btn danger" @click="handleDelete(cap)">删除</button>
            </div>
          </div>
        </div>
      </div>
    </main>

    <!-- 能力编辑器 -->
    <CapabilityEditor
      v-if="store.editorVisible"
      :capability="store.editingCapability"
      @close="store.closeEditor()"
      @saved="store.fetchCapabilities()"
    />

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

/* 页头：左标题+说明，右搜索与主操作；与原型一致按底边对齐 */
.topbar {
  flex-shrink: 0;
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  padding: 18px 24px 14px;
  border-bottom: 1px solid var(--border);
}

.brand {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.brand-label {
  font-size: var(--fs-xs);
  letter-spacing: 1.5px;
  text-transform: uppercase;
  color: var(--text-2);
}

.brand h2 {
  font-size: var(--fs-xl);
  font-weight: 500;
  color: var(--text);
}

/* 页头副标题：一句话说明这块东西干什么、为什么这样标注 */
.page-sub {
  margin-top: 4px;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--text-3);
  max-width: 560px;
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
  background: var(--chip-bg);
  border: 1px solid var(--border);
  gap: 8px;
  width: 200px;
}

/* 搜索图标：不参与伸缩，颜色压到辅助级 */
.search-box svg {
  flex: none;
  color: var(--text-3);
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
  color: var(--text-2);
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
  border: 1px solid var(--border);
  background: var(--chip-bg);
  color: var(--text-2);
  font-size: var(--fs-base);
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  transition: all 0.25s ease;
  white-space: nowrap;
}

.btn-import:hover {
  background: var(--hover);
  color: var(--text);
}

/* ========== 筛选栏 ========== */
.filter-bar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 24px;
  border-bottom: 1px solid var(--border);
}

/* 分段筛选：复用全局 .mode-toggle（人格配置页同款），此处只收紧尺寸 */
.filter-seg {
  flex: none;
}

.filter-seg button {
  flex: none;
  padding: 5px 11px;
  font-size: 12px;
  white-space: nowrap;
}

/* 撑开左右两组，让就绪概览贴右 */
.filter-spacer {
  flex: 1;
}

/* 就绪概览：一句话给出整体健康状况，数字用等宽加粗 */
.readiness-summary {
  flex: none;
  font-family: var(--mono);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  color: var(--text-3);
  white-space: nowrap;
}

.readiness-summary b {
  color: var(--ok);
  font-weight: 600;
}

/* 内容区：唯一的滚动容器（页头与筛选栏固定在顶部） */
.content {
  flex: 1;
  overflow-y: auto;
  padding: 16px 24px 32px;
}

/* ========== 状态提示 ========== */
.state-block {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 60px 0;
  color: var(--text-2);
  gap: 12px;
}

.empty-icon {
  font-size: var(--fs-3xl);
  opacity: 0.6;
}

.empty-title {
  font-size: var(--fs-md);
  color: var(--text-2);
}

.empty-hint {
  font-size: var(--fs-base);
}

.loading-spinner {
  width: 24px;
  height: 24px;
  border: 2px solid var(--border);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

/* ========== 控制台面板 + 行（能力件语言） ========== */
.console {
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  background: var(--panel);
  box-shadow: var(--shadow-1);
  overflow: hidden;
}

/* 表头与行共用同一套网格列，保证对齐 */
.console-head,
.row-main {
  display: grid;
  grid-template-columns: 10px minmax(0, 1fr) 232px auto;
  align-items: center;
  gap: 12px;
}

.console-head {
  padding: 8px 14px;
  border-bottom: 1px solid var(--border-soft);
  background: var(--panel-2);
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--text-3);
}

.console-head .exec-col,
.console-head .right {
  text-align: right;
}

.row {
  border-bottom: 1px solid var(--border-soft);
  transition: background 0.12s;
}

.row:last-child {
  border-bottom: 0;
}

.row:hover {
  background: var(--hover);
}

/* 展开后由折痕接管分隔线，避免两条平行线并存 */
.row.open {
  border-bottom-color: transparent;
}

.row-main {
  padding: 11px 14px;
  cursor: pointer;
}

/* 状态灯：8px 圆点 + 同色淡环，不发光、不呼吸 */
.led {
  width: 8px;
  height: 8px;
  border-radius: var(--radius-full);
  background: var(--text-3);
  box-shadow: 0 0 0 3px color-mix(in srgb, currentColor 14%, transparent);
  color: var(--text-3);
}

.row[data-state='ok'] .led {
  background: var(--ok);
  color: var(--ok);
}

.row[data-state='warn'] .led {
  background: var(--warn);
  color: var(--warn);
}

.row[data-state='error'] .led {
  background: var(--danger);
  color: var(--danger);
}

.row-info {
  min-width: 0;
}

.name-line {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.name {
  font-size: 14px;
  font-weight: 600;
  letter-spacing: -0.01em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cap-id {
  flex: none;
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-3);
}

.issue {
  flex: none;
  padding: 0 5px;
  border-radius: 3px;
  font-size: 10px;
  line-height: 1.7;
}

.issue.needs-auth {
  background: var(--warn-bg);
  color: var(--warn);
}

.issue.broken {
  background: var(--danger-soft);
  color: var(--danger);
}

.desc {
  margin-top: 3px;
  font-size: 11.5px;
  color: var(--text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 执行器列：类型字标 + 地址，等宽单行截断 */
.executor {
  min-width: 0;
  text-align: right;
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.executor .kind {
  margin-right: 6px;
  padding: 1px 5px;
  border: 1px solid var(--border-soft);
  border-radius: 3px;
  background: var(--chip-bg);
  color: var(--text-2);
}

.row-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.run-btn {
  height: 26px;
  padding: 0 9px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--panel);
  color: var(--text-2);
  font-family: inherit;
  font-size: 11.5px;
  cursor: pointer;
  transition: border-color 0.12s, color 0.12s;
}

.run-btn:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}

.run-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
  border-color: var(--border);
  color: var(--text-3);
}

/* 开关：直接复用全局 span.switch 基元（components.css 5.1），
   此处不再重复定义轨道/滑块，避免 scoped 规则与全局 .on 位移叠加导致滑块偏出轨道 */
.chev {
  width: 18px;
  height: 18px;
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: none;
  color: var(--text-3);
  cursor: pointer;
  transition: transform 0.15s;
}

.row.open .chev {
  transform: rotate(180deg);
}

/* 停用行：压一档，仍可读 */
.row[data-state='off'] .name {
  color: var(--text-2);
}

.row[data-state='off'] .desc {
  opacity: 0.7;
}

/* ========== 展开区：从行内翻折出来的纸 ========== */
.detail {
  position: relative;
  /* 比行窄一圈：纸页"折进"卡片里，折叠感的主要来源 */
  margin: 0 10px 10px;
  padding: 10px 12px 12px 26px;
  border: 1px solid var(--border-soft);
  border-top: none;
  border-radius: 0 0 8px 8px;
  background: var(--panel-2);
  /* 折痕上沿的受光边：1px 单色，不用渐变 */
  box-shadow: inset 0 1px 0 var(--panel);
  transform-origin: top center;
  animation: unfold 0.16s ease-out;
}

/* 折痕：横贯整行的一条压线，替代虚线分隔 */
.detail::before {
  content: '';
  position: absolute;
  top: -1px;
  left: -11px;
  right: -11px;
  height: 1px;
  background: color-mix(in srgb, var(--text) 12%, var(--border-soft));
}

/* 展开动效：只做纵向缩放与透明度，不引入 3D */
@keyframes unfold {
  from {
    opacity: 0;
    transform: scaleY(0.94);
  }
  to {
    opacity: 1;
    transform: scaleY(1);
  }
}

.detail-grid {
  display: grid;
  grid-template-columns: 64px minmax(0, 1fr);
  row-gap: 8px;
  column-gap: 10px;
  align-items: start;
}

.detail-label {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--text-3);
  padding-top: 3px;
}

.param-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.param {
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
  height: 22px;
  padding: 0 8px;
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-full);
  background: var(--panel);
  font-size: 11px;
  color: var(--text-2);
}

.param .pname {
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text);
}

.param .ptype {
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text-3);
}

.param.required {
  border-color: rgba(var(--accent-rgb), 0.38);
}

.param.required .pname::after {
  content: '*';
  color: var(--accent);
  margin-left: 1px;
}

.hint-text {
  font-size: 11.5px;
  color: var(--text-3);
  line-height: 1.7;
}

/* 试运行结果：行内展开 */
.run-result {
  margin-top: 10px;
  border: 1px solid var(--border-soft);
  border-radius: 8px;
  background: var(--panel);
  overflow: hidden;
}

.run-result.success {
  border-color: color-mix(in srgb, var(--ok) 35%, var(--border-soft));
}

.run-result.fail {
  border-color: color-mix(in srgb, var(--danger) 35%, var(--border-soft));
}

.run-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border-bottom: 1px solid var(--border-soft);
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-3);
}

.run-head .badge {
  padding: 0 5px;
  border-radius: 3px;
  font-family: var(--sans);
  font-size: 10px;
  line-height: 1.7;
}

.run-result.success .badge {
  background: var(--ok-soft);
  color: var(--ok);
}

.run-result.fail .badge {
  background: var(--danger-soft);
  color: var(--danger);
}

.run-body {
  margin: 0;
  padding: 9px 10px;
  max-height: 220px;
  overflow: auto;
  font-family: var(--mono);
  font-size: 11px;
  line-height: 1.7;
  color: var(--text-2);
  white-space: pre-wrap;
  word-break: break-all;
}

.detail-actions {
  display: flex;
  gap: 4px;
  margin-top: 10px;
  padding-top: 9px;
  border-top: 1px solid var(--border-soft);
}

/* 展开区内的文字按钮：轻量，只在悬停时着色 */
.text-btn {
  height: 24px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: var(--r-sm);
  background: none;
  color: var(--text-2);
  font-family: inherit;
  font-size: 11.5px;
  cursor: pointer;
  transition: background 0.12s, color 0.12s;
}

.text-btn:hover {
  background: var(--hover);
  color: var(--text);
}

/* 补全认证：唯一带强调色的文字动作 */
.text-btn.accent {
  color: var(--accent);
}

.text-btn.accent:hover {
  background: var(--accent-soft);
}

.text-btn.danger:hover {
  background: var(--danger-soft);
  color: var(--danger);
}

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
  background: var(--panel);
  border: 1px solid var(--border);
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
  border: 1px solid var(--border);
  background: var(--chip-bg);
  color: var(--text-2);
  font-size: var(--fs-md);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all 0.2s ease;
}

.modal-close:hover {
  background: var(--hover);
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
  border: 1px solid var(--border);
  background: var(--chip-bg);
  color: var(--text-2);
  font-size: var(--fs-base);
  font-family: inherit;
  cursor: pointer;
  transition: all 0.2s ease;
}

.btn-cancel:hover {
  background: var(--hover);
  color: var(--text);
}

.btn-danger {
  height: 38px;
  padding: 0 20px;
  border-radius: var(--radius-lg);
  border: none;
  background: var(--danger);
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

.confirm-card {
  width: 400px;
}
</style>
