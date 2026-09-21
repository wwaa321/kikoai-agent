<script setup lang="ts">
import Sidebar from './components/Sidebar.vue';
import ChatWindow from './components/ChatWindow.vue';
import Settings from './components/Settings.vue';
import HistoryView from './components/HistoryView.vue';
import MemoryView from './components/MemoryView.vue';
import UserView from './components/UserView.vue';
import KnowledgeView from './components/KnowledgeView.vue';
import TitleBar from './components/TitleBar.vue';
import { useToolboxStore } from './toolbox/ToolboxStore';
import { useHeartbeatStore } from './tools/heartbeat/HeartbeatStore';
import { ref, onMounted, type Component } from 'vue';

import MemoView from './tools/memo/MemoView.vue';
import PomodoroView from './tools/pomodoro/PomodoroView.vue';
import TodolistView from './tools/todolist/TodolistView.vue';
import SchedulerView from './tools/scheduler/SchedulerView.vue';
import CommunicationView from './tools/communication/CommunicationView.vue';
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
  pomodoro: PomodoroView,
  todolist: TodolistView,
  scheduler: SchedulerView,
  communication: CommunicationView,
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

const activePage = ref('chat');
const currentSessionId = ref<string | null>(null);

const sidebarExpanded = ref(false);

// 核心页面 ID 列表（用于 placeholder 条件判断）
const corePageIds = ['chat', 'history', 'memory', 'knowledge', 'settings', 'user'];

const pendingNotePath = ref<string | null>(null);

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
  if (saved === 'true') {
    sidebarExpanded.value = true;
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
      @change="handleMenuChange" 
    />
    <main class="main-content" :class="{ 'sidebar-expanded': sidebarExpanded }">
      <ChatWindow
        v-show="activePage === 'chat'"
        :session-id="currentSessionId"
        @session-created="handleSessionCreated"
        @new-session="handleSessionSelect(null)"
      />
      <HistoryView 
        v-if="activePage === 'history'" 
        @select-session="handleSessionSelect" 
      />
      <MemoryView v-if="activePage === 'memory'" />
      <KnowledgeView v-if="activePage === 'knowledge'" />
      <Settings v-if="activePage === 'settings'" />
      <UserView v-if="activePage === 'user'" />
      <!-- 扩展工具组件：v-if 确保切换页面时重新挂载刷新数据 -->
      <component
        v-if="activePage === 'memo'"
        :is="MemoView"
      />
      <component
        v-if="activePage === 'pomodoro'"
        :is="PomodoroView"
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
  </div>
</template>

<style scoped>
.app-shell {
  width: 100vw;
  height: 100vh;
  background: var(--glass-bg);
  position: relative;
  display: flex;
  overflow: hidden;
  border-radius: 0;
  box-shadow: 0 30px 80px rgba(0, 0, 0, 0.55), inset 0 1px 0 rgba(255, 255, 255, 0.03);
}

.main-content {
  flex: 1;
  display: flex;
  flex-direction: column;
  margin-left: 72px;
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
  color: var(--muted);
  font-size: var(--fs-md);
}

.placeholder h2 {
  font-size: var(--fs-2xl);
  font-weight: 300;
  margin-bottom: 12px;
  color: var(--text);
}

.placeholder p {
  color: var(--muted);
}

:root.light-theme .app-shell {
  background: rgba(255, 255, 255, 0.85);
  box-shadow: 0 30px 80px rgba(0, 0, 0, 0.08), inset 0 1px 0 rgba(255, 255, 255, 0.8);
}
</style>
