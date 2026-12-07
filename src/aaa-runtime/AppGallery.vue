<script setup lang="ts">
/**
 * AppGallery — AAA 应用画廊（App Rack / 成品架）
 *
 * 显示所有已注册的 AAA 应用。每张卡是一件"应用件"：
 * 点阵图标牌 + 真实 app id 铭牌 + 规格（版本 / 字段 / 视图）+ 底座控制条（Agent 读写开关 + 打开）。
 * 用户点击卡片或「打开」进入应用运行时；支持导出/删除/导入与 Agent 工具暴露开关。
 *
 * 设计依据：docs/design-system.md 3.2（成品架隐喻）、4.2（点阵图标牌）、第七章（开关与交互）。
 * 所有确认/提示均使用模态窗口（不使用 confirm/alert），避免原生弹窗导致聊天输入框失焦。
 */
import { ref, computed } from 'vue';
import type { Component } from 'vue';
import { AppWindow, Download, Search, Trash2, Upload } from 'lucide-vue-next';
import type { AAAApp } from './types';
import { useModalA11y } from '../composables/useModalA11y';
import { resolveIcon } from '../toolbox/icon-resolver';

const props = withDefaults(defineProps<{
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

// ── 筛选状态（纯前端派生，不新增后端字段）──

/** 搜索关键词：匹配应用名称、ID 与视图名称 */
const searchQuery = ref('');
/** Agent 暴露筛选：all = 全部，on = Agent 可读写，off = 仅本地 */
const agentFilter = ref<'all' | 'on' | 'off'>('all');

/** Agent 可读写的应用数量 */
const agentOnCount = computed(() => props.apps.filter(isAgentToolsEnabled).length);
/** Agent 工具已停用的应用数量 */
const agentOffCount = computed(() => props.apps.length - agentOnCount.value);

/** 全部应用的字段总数（架层规模概览，避免与筛选计数重复） */
const totalFields = computed(() =>
  props.apps.reduce((sum, app) => sum + (app.schema?.fields?.length ?? 0), 0)
);

/** 全部应用的视图总数 */
const totalViews = computed(() =>
  props.apps.reduce((sum, app) => sum + (app.layout?.views?.length ?? 0), 0)
);

/** Agent 条件 + 关键词联合过滤后的应用列表 */
const filteredApps = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  return props.apps.filter((app) => {
    const agentHit =
      agentFilter.value === 'all' ||
      (agentFilter.value === 'on' ? isAgentToolsEnabled(app) : !isAgentToolsEnabled(app));
    if (!agentHit) return false;
    if (!q) return true;

    // 关键词覆盖面与卡片可见信息一致：名称 / ID / 视图名
    return (
      app.name.toLowerCase().includes(q) ||
      app.id.toLowerCase().includes(q) ||
      (app.schema?.name ?? '').toLowerCase().includes(q) ||
      (app.layout?.views ?? []).some(v => v.name.toLowerCase().includes(q))
    );
  });
});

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

/** 格式化时间：卡片上使用「月 + 日」，足够比较新旧 */
function formatTime(dateStr: string): string {
  // 旧数据可能没有 updatedAt，避免渲染出 Invalid Date
  if (!dateStr) return '—';
  try {
    const date = new Date(dateStr);
    if (Number.isNaN(date.getTime())) return '—';
    return date.toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' });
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

/** 字段数：写在规格行，替代原来泛泛的“N 个字段” */
function fieldCount(app: AAAApp): number {
  return app.schema?.fields?.length ?? 0;
}

/** 视图数 */
function viewCount(app: AAAApp): number {
  return app.layout?.views?.length ?? 0;
}

/** 视图构成：名称用「/」串联，交给 CSS 单行截断并配 title */
function viewsSummary(app: AAAApp): string {
  const names = (app.layout?.views ?? []).map(v => v.name).filter(Boolean);
  return names.length > 0 ? names.join(' / ') : '—';
}

/** 切换 Agent 工具暴露开关（状态由父组件刷新后回填） */
function toggleAgentTools(app: AAAApp) {
  emit('toggle-agent-tools', app, !isAgentToolsEnabled(app));
}

/**
 * 卡片键盘可达：Enter / Space 等同点击打开
 * 内部按钮与开关自行处理键盘事件，避免一次按键触发两个动作
 */
function onCardKeydown(e: KeyboardEvent, app: AAAApp) {
  if ((e.target as HTMLElement).closest('button, .switch')) return;
  if (e.key !== 'Enter' && e.key !== ' ') return;
  e.preventDefault();
  emit('select', app);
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
    <!-- 页头：字标 + 说明 + 搜索/导入；创建动作在聊天里，不放置假按钮 -->
    <div class="page-topbar">
      <div class="page-brand">
        <span class="brand-label">App Rack</span>
        <h2>我的应用</h2>
        <p class="page-sub">对话生成的应用都挂在这张架子上：点开即用，可导出备份，也能随时收回 Agent 的读写权限。</p>
      </div>
      <div class="header-actions">
        <div class="search-box">
          <Search :size="12" :stroke-width="1.9" />
          <input
            v-model="searchQuery"
            type="text"
            placeholder="搜索名称 / ID / 视图"
            class="search-input"
            autocomplete="off"
          />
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
    </div>

    <!-- 架层工具条：分段筛选 + 整体规模（字段/视图不与筛选计数重复） -->
    <div v-if="apps.length > 0" class="rack-bar">
      <div class="mode-toggle rack-filter">
        <button
          type="button"
          :class="{ active: agentFilter === 'all' }"
          @click="agentFilter = 'all'"
        >全部 ({{ apps.length }})</button>
        <button
          type="button"
          :class="{ active: agentFilter === 'on' }"
          @click="agentFilter = 'on'"
        >Agent 可读写 ({{ agentOnCount }})</button>
        <button
          type="button"
          :class="{ active: agentFilter === 'off' }"
          @click="agentFilter = 'off'"
        >仅本地 ({{ agentOffCount }})</button>
      </div>
      <span class="rack-spacer"></span>
      <span class="rack-summary">{{ totalFields }} 字段 · {{ totalViews }} 视图</span>
    </div>

    <!-- 首次加载：仅在没有可展示数据时占位，避免刷新开关时整页闪空 -->
    <div v-if="loading && apps.length === 0" class="state-block">
      <div class="loading-spinner"></div>
      <span>加载中...</span>
    </div>

    <!-- 首次使用空态：说明创建入口在聊天，并给一句可照抄的示范 -->
    <div v-else-if="apps.length === 0" class="empty-state">
      <div class="face">·︿·</div>
      <div class="title">架子上还没有应用</div>
      <div class="hint">在聊天窗口对 KIKO 说一句，就能生成第一个应用</div>
      <div class="prompt-example">
        <span class="prompt-key">试试</span>
        <code>帮我做一个图书管理应用，能记录书名、作者和阅读状态</code>
      </div>
    </div>

    <!-- 筛选无结果 -->
    <div v-else-if="filteredApps.length === 0" class="empty-state">
      <div class="face">·︿·</div>
      <div class="title">没有匹配的应用</div>
      <div class="hint">换个关键词，或切回「全部」</div>
    </div>

    <!-- 应用架：每张卡是一件可启动的应用件 -->
    <div v-else class="rack">
      <article
        v-for="app in filteredApps"
        :key="app.id"
        class="rack-card"
        :data-agent="isAgentToolsEnabled(app) ? 'on' : 'off'"
        tabindex="0"
        :aria-label="`打开应用：${app.name}`"
        @click="emit('select', app)"
        @keydown="onCardKeydown($event, app)"
      >
        <div class="card-head">
          <!-- 点阵图标牌：全局基元 .icon-plate（44×44 / 10px 圆角 / 点阵底纹） -->
          <span class="icon-plate" aria-hidden="true">
            <component
              :is="appIconComponent(app.icon)"
              v-if="appIconComponent(app.icon)"
              :size="20"
              :stroke-width="1.75"
            />
            <template v-else>{{ appIconEmoji(app.icon) }}</template>
          </span>

          <div class="ident">
            <h3 class="app-name" :title="app.name">{{ app.name }}</h3>
            <span class="app-id" :title="app.id">{{ app.id }}</span>
          </div>

          <!-- 维护动作：常显但安静，悬停才着色（规范 7） -->
          <div class="card-actions">
            <button
              class="icon-btn"
              type="button"
              :disabled="exportingId === app.id"
              :title="exportingId === app.id ? '导出中...' : '导出应用'"
              aria-label="导出应用"
              @click="onExport(app, $event)"
            >
              <Download :size="14" />
            </button>
            <button
              class="icon-btn danger"
              type="button"
              title="删除应用"
              aria-label="删除应用"
              @click.stop="emit('delete', app.id)"
            >
              <Trash2 :size="14" />
            </button>
          </div>
        </div>

        <div class="card-body">
          <!-- 规格行：版本 · 字段 · 视图，右侧贴更新时间，便于横向比较 -->
          <div class="spec-line">
            <span>v{{ app.version }}</span>
            <span class="sep">·</span>
            <span>{{ fieldCount(app) }} 字段</span>
            <span class="sep">·</span>
            <span>{{ viewCount(app) }} 视图</span>
            <span class="updated">更新 {{ formatTime(app.updatedAt) }}</span>
          </div>
          <p class="views" :title="`视图：${viewsSummary(app)}`">{{ viewsSummary(app) }}</p>
        </div>

        <!-- 底座控制条：Agent 权限 + 启动 -->
        <div class="card-foot">
          <div class="agent">
            <span class="agent-key">Agent</span>
            <!-- 全局开关基元：32×18 / 14px 白滑块，不在组件内重复定义 -->
            <span
              class="switch"
              :class="{ on: isAgentToolsEnabled(app) }"
              role="switch"
              :aria-checked="isAgentToolsEnabled(app)"
              :aria-label="isAgentToolsEnabled(app) ? 'Agent 可读写，点击收回' : 'Agent 仅本地，点击开放'"
              tabindex="0"
              :title="isAgentToolsEnabled(app) ? 'Agent 可读写此应用数据' : 'Agent 工具已停用，仅前端可用'"
              @click.stop="toggleAgentTools(app)"
              @keydown.enter.stop.prevent="toggleAgentTools(app)"
              @keydown.space.stop.prevent="toggleAgentTools(app)"
            ></span>
            <span class="agent-state">{{ isAgentToolsEnabled(app) ? '可读写' : '仅本地' }}</span>
          </div>
          <button class="open-btn" type="button" @click.stop="emit('select', app)">
            打开 <span aria-hidden="true">→</span>
          </button>
        </div>
      </article>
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

/* 页头：全局 .page-topbar 默认无 gap，这里补上标题与操作区的最小间距（垂直仍居中） */
.page-topbar {
  gap: 16px;
}

/* 页头说明：一句话交代这张"架子"的用法 */
.page-sub {
  margin-top: 4px;
  max-width: 620px;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--text-3);
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
}

/* 导入按钮：复用全局 .chip.btn-new，仅补禁用态（全局 chip 未定义 disabled） */
.header-actions .chip:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* ========== 搜索框：与 28px 的 chip 同高 ========== */
.search-box {
  position: relative;
  flex: none;
}

.search-box svg {
  position: absolute;
  left: 9px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--text-3);
  pointer-events: none;
}

.search-input {
  width: 200px;
  height: 28px;
  padding: 0 10px 0 27px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--panel);
  color: var(--text);
  font-family: inherit;
  font-size: var(--fs-sm);
  outline: none;
  transition: border-color 0.12s, box-shadow 0.12s;
}

.search-input::placeholder {
  color: var(--text-3);
}

.search-input:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px rgba(var(--accent-rgb), 0.12);
}

/* ========== 架层工具条 ========== */
.rack-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 16px 0 12px;
}

/* 分段筛选：复用全局 .mode-toggle（人格配置页同款），此处只收紧尺寸 */
.rack-filter {
  flex: none;
}

.rack-filter button {
  flex: none;
  padding: 5px 11px;
  font-size: 12px;
  white-space: nowrap;
}

.rack-spacer {
  flex: 1;
}

.rack-summary {
  font-family: var(--mono);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  color: var(--text-3);
  white-space: nowrap;
}

/* ========== 应用架 ========== */
.rack {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(286px, 1fr));
  gap: 16px;
}

/* 应用件：面板 + 1px 描边；hover 只加深描边（规范 7，不位移不放大） */
.rack-card {
  display: flex;
  flex-direction: column;
  min-height: 160px;
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  background: var(--panel);
  box-shadow: var(--shadow-1);
  overflow: hidden;
  cursor: pointer;
  transition: border-color 0.12s;
}

.rack-card:hover {
  border-color: var(--text-3);
}

.rack-card:focus-visible {
  outline: 2px solid rgba(var(--accent-rgb), 0.5);
  outline-offset: 2px;
}

/* 卡片头：铭牌 + 名称/ID + 维护动作 */
.card-head {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 14px 14px 0;
}

.ident {
  flex: 1;
  min-width: 0;
}

.app-name {
  font-size: 14.5px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 应用真实 ID：可追溯，替代无信息量的序号装饰 */
.app-id {
  display: block;
  margin-top: 2px;
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.card-actions {
  display: flex;
  gap: 2px;
  flex: none;
  margin: -6px -6px 0 0;
}

/* 导出中禁用态（全局 icon-btn 未定义 disabled） */
.card-actions .icon-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

/* 卡片主体：规格行 + 视图清单 */
.card-body {
  padding: 10px 14px 12px;
}

.spec-line {
  display: flex;
  align-items: baseline;
  gap: 6px;
  font-family: var(--mono);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  color: var(--text-2);
  white-space: nowrap;
}

.spec-line .sep {
  color: var(--text-3);
  opacity: 0.6;
}

/* 更新时间贴右：同一行内直接比较新旧 */
.updated {
  margin-left: auto;
  font-size: 10px;
  color: var(--text-3);
  white-space: nowrap;
}

.views {
  margin-top: 5px;
  font-size: 11px;
  color: var(--text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 底座控制条：把"Agent 能不能读写"与"启动"放在同一处操作区 */
.card-foot {
  margin-top: auto;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 14px;
  border-top: 1px solid var(--border-soft);
  background: var(--panel-2);
}

.agent {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.agent-key {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.08em;
  color: var(--text-3);
}

.agent-state {
  font-size: 11px;
  color: var(--text-2);
  white-space: nowrap;
}

/* 仅本地：文案压到辅助色，开关自身已关闭 */
.rack-card[data-agent='off'] .agent-state {
  color: var(--text-3);
}

.open-btn {
  margin-left: auto;
  height: 24px;
  padding: 0 8px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 1px solid transparent;
  border-radius: var(--r-sm);
  background: none;
  color: var(--text-2);
  font-family: inherit;
  font-size: 11.5px;
  cursor: pointer;
  transition: background 0.12s, color 0.12s;
}

.open-btn:hover {
  background: var(--panel);
  color: var(--accent);
}

/* ========== 空态里的示范句：给"该怎么说"一个可照抄的样本 ========== */
.prompt-example {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 14px;
  padding: 8px 12px;
  border: 1px solid var(--border-soft);
  border-radius: var(--r-md);
  background: var(--panel-2);
  max-width: 560px;
}

.prompt-key {
  flex: none;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.08em;
  color: var(--text-3);
}

.prompt-example code {
  font-family: var(--mono);
  font-size: 11px;
  line-height: 1.6;
  color: var(--text-2);
  white-space: normal;
}

/* 窄屏：页头换行，搜索框吃满剩余宽度 */
@media (max-width: 760px) {
  .page-topbar {
    flex-wrap: wrap;
  }

  .header-actions {
    width: 100%;
  }

  .search-box {
    flex: 1;
  }

  .search-input {
    width: 100%;
  }

  .rack {
    grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  }
}
</style>
