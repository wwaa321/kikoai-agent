<script setup lang="ts">
import Sidebar from './components/Sidebar.vue';
import ChatWindow from './components/ChatWindow.vue';
import DashboardView from './components/DashboardView.vue';
import Settings from './components/Settings.vue';
import HistoryView from './components/HistoryView.vue';
import MemoryView from './components/MemoryView.vue';
import KnowledgeView from './components/KnowledgeView.vue';
import TitleBar from './components/TitleBar.vue';
import OnboardingWizard from './components/OnboardingWizard.vue';
// 定时任务执行提示：任何页面都能收到（原先只有定时任务页订阅）
import TaskExecutedToast from './components/TaskExecutedToast.vue';
import { useToolboxStore } from './toolbox/ToolboxStore';
import { useHeartbeatStore } from './tools/heartbeat/HeartbeatStore';
import { ref, onMounted, nextTick, type Component } from 'vue';

import MemoView from './tools/memo/MemoView.vue';
import TodolistView from './tools/todolist/TodolistView.vue';
import SchedulerView from './tools/scheduler/SchedulerView.vue';
import CommunicationView from './tools/communication/CommunicationView.vue';
import RemoteSessionView from './tools/remote-session/RemoteSessionView.vue';
import BrowserView from './tools/browser/BrowserView.vue';
import NoteVaultView from './tools/note-vault/NoteVaultView.vue';
import QuickCommandManager from './tools/quick-commands/QuickCommandManager.vue';
import CapabilityCenterView from './tools/capability-center/CapabilityCenterView.vue';
import HeartbeatView from './tools/heartbeat/HeartbeatView.vue';
import RuntimeShell from './aaa-runtime/RuntimeShell.vue';
import VisionConfigView from './tools/vision/VisionConfigView.vue';
import TaskWorkspace from './components/task-workspace/TaskWorkspace.vue';

const extensionComponentMap: Record<string, Component> = {
  memo: MemoView,
  todolist: TodolistView,
  scheduler: SchedulerView,
  communication: CommunicationView,
  'remote-session': RemoteSessionView,
  browser: BrowserView,
  'note-vault': NoteVaultView,
  'quick-commands': QuickCommandManager,
  memory: MemoryView,
  'capability-center': CapabilityCenterView,
  heartbeat: HeartbeatView,
  'aaa-runtime': RuntimeShell,
  vision: VisionConfigView,
  'task-workspace': TaskWorkspace,
};

const toolboxStore = useToolboxStore();

const activePage = ref(readStartupPage());
const currentSessionId = ref<string | null>(null);

/**
 * 启动落点：默认聊天；用户在设置里开启「启动时进入仪表盘」后落在仪表盘。
 * 用 localStorage 持久化（与 sidebar-expanded / kiko-theme 同一套偏好存储）。
 */
function readStartupPage(): string {
  try {
    return localStorage.getItem('kiko-startup-page') === 'dashboard' ? 'dashboard' : 'chat';
  } catch (err) {
    // 存储不可用时回退默认值，不影响启动
    console.warn('[App] 读取启动页偏好失败，回退聊天:', err);
    return 'chat';
  }
}

// 侧边栏默认展开；用户主动收起后由 localStorage 记住偏好
const sidebarExpanded = ref(true);

// 核心页面 ID 列表（用于 placeholder 条件判断）
const corePageIds = ['dashboard', 'chat', 'history', 'memory', 'knowledge', 'settings'];

const pendingNotePath = ref<string | null>(null);

// 首启引导向导的显示状态（onMounted 中按配置状态判定）
const showOnboardingWizard = ref(false);

function handleMenuChange(id: string) {
  activePage.value = id;
}

/** 处理从聊天窗口跳转到笔记仓库的导航请求 */
function handleNavigateToNote(notePath: string) {
  pendingNotePath.value = notePath;
  activePage.value = 'note-vault';
}

function handleSessionSelect(id: string | null) {
  currentSessionId.value = id;
  activePage.value = 'chat';
}

function handleSessionCreated(id: string) {
  currentSessionId.value = id;
}

function toggleSidebar() {
  sidebarExpanded.value = !sidebarExpanded.value;
  localStorage.setItem('sidebar-expanded', sidebarExpanded.value.toString());
}

onMounted(async () => {
  const saved = localStorage.getItem('sidebar-expanded');
  if (saved === 'false') {
    sidebarExpanded.value = false;
  }
  await toolboxStore.loadEnabledStates();

  // 心跳 IPC 监听器在 App 层级注册，不随 HeartbeatView 组件销毁而移除
  // 确保切换页面时前端始终接收后端推送的状态更新
  const heartbeatStore = useHeartbeatStore();
  heartbeatStore.registerListeners();

  // 监听全局导航到笔记的事件
  window.addEventListener('navigate-to-note', ((e: CustomEvent) => {
    handleNavigateToNote(e.detail);
  }) as EventListener);

  // ---- 首启引导判定（失败静默不弹向导，不阻塞主流程）----
  try {
    const res = await window.electron.config.getStatus();
    if (res.success && res.data && !res.data.onboardingCompleted) {
      // 存量用户静默跳过：已有 active 服务商或已配置 vault/workspace 任一项视为老用户，
      // 自动补写完成标记，不打扰
      if (res.data.hasActiveProvider || res.data.vaultReady || res.data.workspaceReady) {
        await window.electron.db.query(
          `INSERT OR REPLACE INTO app_settings (key, value) VALUES ('onboarding_completed', ?)`,
          [new Date().toISOString()]
        );
      } else {
        // 真新用户：弹出引导向导
        showOnboardingWizard.value = true;
      }
    }
  } catch (err) {
    console.error('[App] 首启引导判定失败:', err);
  }

  // 监听"前往设置页"导航（ChatWindow 服务商引导条等触发）
  // Settings 为 v-if 挂载，事件派发时其监听尚未注册，由常驻的 App 接住并转发
  window.addEventListener('open-settings', ((e: CustomEvent) => {
    activePage.value = 'settings';
    // 等 Settings 挂载完成后转发定位事件（不同事件名，避免 App 自身监听到转发造成循环）
    nextTick(() => {
      window.dispatchEvent(new CustomEvent('settings-locate-tab', { detail: e.detail }));
    });
  }) as EventListener);
});
</script>

<template>
  <div class="app-shell">
    <TitleBar 
      :sidebar-expanded="sidebarExpanded" 
      @toggle-sidebar="toggleSidebar" 
    />
    <Sidebar 
      :expanded="sidebarExpanded" 
      :active-page="activePage"
      @change="handleMenuChange" 
    />
    <main class="main-content" :class="{ 'sidebar-expanded': sidebarExpanded }">
      <ChatWindow
        v-show="activePage === 'chat'"
        :session-id="currentSessionId"
        @session-created="handleSessionCreated"
        @new-session="handleSessionSelect(null)"
      />
      <DashboardView
        v-if="activePage === 'dashboard'"
        @navigate="handleMenuChange"
        @open-session="handleSessionSelect"
        @new-chat="handleSessionSelect(null)"
      />
      <HistoryView 
        v-if="activePage === 'history'" 
        @select-session="handleSessionSelect" 
      />
      <MemoryView v-if="activePage === 'memory'" />
      <KnowledgeView v-if="activePage === 'knowledge'" />
      <Settings v-if="activePage === 'settings'" />
      <!-- 扩展工具组件：v-if 确保切换页面时重新挂载刷新数据 -->
      <component
        v-if="activePage === 'memo'"
        :is="MemoView"
      />
      <component
        v-if="activePage === 'todolist'"
        :is="TodolistView"
      />
      <component
        v-if="activePage === 'scheduler'"
        :is="SchedulerView"
      />
      <component
        v-if="activePage === 'communication'"
        :is="CommunicationView"
      />
      <component
        v-if="activePage === 'remote-session'"
        :is="RemoteSessionView"
      />
      <component
        v-if="activePage === 'browser'"
        :is="BrowserView"
      />
      <component
        v-if="activePage === 'note-vault'"
        :is="NoteVaultView"
        :pending-note-path="pendingNotePath"
        @note-opened="pendingNotePath = null"
      />
      <component
        v-if="activePage === 'quick-commands'"
        :is="QuickCommandManager"
      />
      <component
        v-if="activePage === 'capability-center'"
        :is="CapabilityCenterView"
      />
      <component
        v-if="activePage === 'heartbeat'"
        :is="HeartbeatView"
      />
      <component
        v-if="activePage === 'aaa-runtime'"
        :is="RuntimeShell"
      />
      <component
        v-if="activePage === 'vision'"
        :is="VisionConfigView"
      />
      <component
        v-if="activePage === 'task-workspace'"
        :is="TaskWorkspace"
      />
      <div v-if="!corePageIds.includes(activePage) && !extensionComponentMap[activePage]" class="placeholder">
        <h2>{{ activePage }}</h2>
        <p>Coming soon...</p>
      </div>
    </main>
    <!-- 首启引导向导：App 级全局弹层（Teleport 到 body），完成/跳过后关闭 -->
    <OnboardingWizard v-if="showOnboardingWizard" @done="showOnboardingWizard = false" />
    <!-- 定时任务执行提示：固定在右下角，4s 自动收起 -->
    <TaskExecutedToast />
  </div>
</template>

<style scoped>
/* 阶段2（T2-5）：外壳纯色化（--bg），窗口内无圆角场景删除无效投影 */
.app-shell {
  width: 100vw;
  height: 100vh;
  background: var(--bg);
  position: relative;
  display: flex;
  overflow: hidden;
  border-radius: 0;
}

/* 主内容区：左右 28px 统一留白（规范 03 布局）。
   顶部 padding 不在此层加——各视图自带 padding-top 48px 为
   TitleBar（38px 浮层）让位，待阶段3+ 逐视图归一到
   「页头 20px 28px 14px」规格时统一消化 */
.main-content {
  flex: 1;
  display: flex;
  flex-direction: column;
  margin-left: 72px;
  padding: 0 28px;
  transition: margin-left 0.3s cubic-bezier(0.16, 1, 0.3, 1);
  position: relative;
  overflow: hidden;
}

.main-content.sidebar-expanded {
  margin-left: 180px;
}

.placeholder {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  color: var(--text-2);
  font-size: var(--fs-md);
}

.placeholder h2 {
  font-size: var(--fs-2xl);
  font-weight: 300;
  margin-bottom: 12px;
  color: var(--text);
}

.placeholder p {
  color: var(--text-2);
}
</style>
