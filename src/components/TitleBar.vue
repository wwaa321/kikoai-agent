<script setup lang="ts">
import { ref } from 'vue';

const props = withDefaults(defineProps<{
  sidebarExpanded?: boolean;
}>(), {
  sidebarExpanded: false,
});

const emit = defineEmits<{
  (e: 'toggle-sidebar'): void;
}>();

const isPinned = ref(false);

async function togglePin() {
  const newState = await window.electron.window.toggleAlwaysOnTop();
  isPinned.value = newState;
}

function minimize() {
  window.electron.window.minimize();
}
function maximize() {
  window.electron.window.maximize();
}
function close() {
  window.electron.window.close();
}
</script>

<template>
  <div class="title-bar">
    <div class="drag-region"></div>
    <div class="window-controls">
      <div 
        class="control-btn sidebar-btn" 
        :class="{ active: sidebarExpanded }" 
        @click="emit('toggle-sidebar')" 
        title="Toggle Sidebar"
      >
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
          <rect x="1" y="2" width="4" height="12" rx="1" :fill="sidebarExpanded ? 'currentColor' : 'none'" stroke="currentColor" stroke-width="1.2"/>
          <rect x="7" y="2" width="8" height="12" rx="1" stroke="currentColor" stroke-width="1.2"/>
        </svg>
      </div>
      <div 
        class="control-btn pin-btn" 
        :class="{ active: isPinned }" 
        @click="togglePin" 
        title="Always on Top"
      >
        <svg width="11" height="11" viewBox="0 0 16 16" xmlns="http://www.w3.org/2000/svg" fill="currentColor">
          <path d="M11.5 8.5l-1-1V4h1a.5.5 0 0 0 .5-.5v-1a.5.5 0 0 0-.5-.5h-6a.5.5 0 0 0-.5.5v1a.5.5 0 0 0 .5.5h1v3.5l-1 1a.5.5 0 0 0 .15.85H7v3.5a.5.5 0 0 0 .5.5h1a.5.5 0 0 0 .5-.5V12h2.35a.5.5 0 0 0 .15-.85z"/>
        </svg>
      </div>
      <div class="control-btn minimize" @click="minimize">
        <svg width="10" height="1" viewBox="0 0 10 1" fill="none" xmlns="http://www.w3.org/2000/svg">
          <rect width="10" height="1" fill="currentColor"/>
        </svg>
      </div>
      <div class="control-btn maximize" @click="maximize">
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" xmlns="http://www.w3.org/2000/svg">
          <rect x="0.5" y="0.5" width="9" height="9" stroke="currentColor"/>
        </svg>
      </div>
      <div class="control-btn close" @click="close">
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path d="M1 1L9 9M9 1L1 9" stroke="currentColor" stroke-width="1.2"/>
        </svg>
      </div>
    </div>
  </div>
</template>

<style scoped>
.title-bar {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 36px;
  display: flex;
  justify-content: flex-end;
  align-items: center;
  z-index: var(--z-max);
  background: transparent;
}

.drag-region {
  position: absolute;
  top: 0;
  left: 72px;
  right: 0;
  bottom: 0;
  -webkit-app-region: drag;
  z-index: -1;
}

.window-controls {
  display: flex;
  -webkit-app-region: no-drag;
  margin-right: 12px;
  gap: 2px;
}

.control-btn {
  width: 36px;
  height: 28px;
  display: flex;
  justify-content: center;
  align-items: center;
  color: var(--muted);
  cursor: pointer;
  transition: all 0.2s ease;
  border-radius: var(--radius-md);
}

.control-btn:hover {
  background: rgba(255, 255, 255, 0.08);
  color: var(--text);
}

.control-btn.active {
  color: var(--accent);
  background: var(--accent-glow);
}

.control-btn.close:hover {
  background: rgba(232, 120, 120, 0.15);
  color: var(--error);
}

:root[data-theme="light"] .control-btn:hover {
  background: rgba(0, 0, 0, 0.05);
  color: var(--text);
}

:root[data-theme="light"] .control-btn.active {
  background: var(--accent-glow);
}

:root[data-theme="light"] .control-btn.close:hover {
  background: rgba(196, 90, 90, 0.1);
}
</style>
