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
  <!-- sidebar-expanded 联动 drag-region 左缘（72/180px），
       防止展开态顶栏底色压住侧栏表情区 -->
  <div class="title-bar" :class="{ 'sidebar-expanded': sidebarExpanded }">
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
      <div class="win-btn minimize" @click="minimize">
        <svg width="10" height="1" viewBox="0 0 10 1" fill="none" xmlns="http://www.w3.org/2000/svg">
          <rect width="10" height="1" fill="currentColor"/>
        </svg>
      </div>
      <div class="win-btn maximize" @click="maximize">
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" xmlns="http://www.w3.org/2000/svg">
          <rect x="0.5" y="0.5" width="9" height="9" stroke="currentColor"/>
        </svg>
      </div>
      <div class="win-btn close" @click="close">
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path d="M1 1L9 9M9 1L1 9" stroke="currentColor" stroke-width="1.2"/>
        </svg>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* ============================================================
   阶段2（T2-1）· 规范 03 布局框架：
   标题栏高 38px · 背景 --sidebar · 可拖拽区域避开侧栏
   窗口控制三键 46×38 系统规格 · 关闭键 hover 系统红 #E81123
   ============================================================ */
.title-bar {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 38px;
  display: flex;
  justify-content: flex-end;
  align-items: center;
  z-index: var(--z-max);
  /* 背景透明：--sidebar 底色落在 drag-region 上，
     避免左侧 72px 区域覆盖侧栏（侧栏同为 --sidebar 底，视觉无缝） */
  background: transparent;
  /* 容器全宽覆盖 38px 顶带但空白区不拦截点击——
     否则侧栏表情区顶部（y<38px）的悬停/点击会被本层吞掉 */
  pointer-events: none;
}

/* 拖拽区左缘跟随侧栏宽度：收缩 72px / 展开 180px（与 App 侧栏动画同步），
   展开态若仍固定 72px，不透明底色会盖住侧栏表情文字上段 */
.drag-region {
  position: absolute;
  top: 0;
  left: 72px;
  right: 0;
  bottom: 0;
  -webkit-app-region: drag;
  z-index: -1;
  background: var(--sidebar);
  /* 容器放行后子元素需显式恢复，app-region 拖拽依赖 pointer-events */
  pointer-events: auto;
  transition: left 0.3s cubic-bezier(0.16, 1, 0.3, 1);
}

/* 展开态：拖拽区从侧栏右缘 180px 起 */
.title-bar.sidebar-expanded .drag-region {
  left: 180px;
}

.window-controls {
  display: flex;
  align-items: center;
  -webkit-app-region: no-drag;
  gap: 2px;
  pointer-events: auto;
}

/* 功能按钮（侧栏开关 / 置顶）：圆角小按钮语言，与窗口控制区分组 */
.control-btn {
  width: 34px;
  height: 28px;
  display: flex;
  justify-content: center;
  align-items: center;
  color: var(--text-2);
  cursor: pointer;
  transition: all 0.12s ease;
  border-radius: var(--r-sm);
}

.control-btn:hover {
  background: var(--hover);
  color: var(--text);
}

.control-btn.active {
  color: var(--accent);
  background: var(--accent-soft);
}

/* 置顶按钮与窗口控制三键之间留出组间距 */
.pin-btn {
  margin-right: 8px;
}

/* 窗口控制三键：46×38 贴合标题栏高度，直角系统惯例 */
.win-btn {
  width: 46px;
  height: 38px;
  display: flex;
  justify-content: center;
  align-items: center;
  color: var(--text-2);
  cursor: pointer;
  transition: background 0.12s ease, color 0.12s ease;
}

.win-btn:hover {
  background: var(--hover);
  color: var(--text);
}

/* 关闭键 hover：系统红（Windows 窗口惯例），图标反白 */
.win-btn.close:hover {
  background: #E81123;
  color: #fff;
}
</style>
