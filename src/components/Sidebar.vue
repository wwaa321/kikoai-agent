<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed, watch, nextTick, type Component } from 'vue';
import { useUserStore } from '../store/user';
import { useExpressionStore, EXPRESSIONS, type SystemState, type EmotionState } from '../store/expression';
import { useToolboxStore } from '../toolbox/ToolboxStore';
import { resolveIcon } from '../toolbox/icon-resolver';
import ActivationModal from './ActivationModal.vue';
import {
  MessageSquare,
  History,
  BookOpen,
  Settings,
  User,
  Crown,
  Sun,
  Moon,
  MoreHorizontal
} from 'lucide-vue-next';

const userStore = useUserStore();
const expressionStore = useExpressionStore();
const toolboxStore = useToolboxStore();
const showActivationModal = ref(false);

const props = withDefaults(defineProps<{
  expanded?: boolean;
}>(), {
  expanded: false,
});

interface MenuItem {
  id: string;
  icon: Component;
  label: string;
  badge?: string | number;
}

const coreMenuItems = computed<MenuItem[]>(() => [
  { id: 'chat', icon: MessageSquare, label: '聊天' },
  { id: 'history', icon: History, label: '历史' },
  { id: 'knowledge', icon: BookOpen, label: '知识' },
  { id: 'settings', icon: Settings, label: '设置' },
  { 
    id: 'user', 
    icon: userStore.isPremium ? Crown : User, 
    label: userStore.isPremium ? 'Premium' : 'Activate' 
  }
]);

const extensionMenuItems = computed<MenuItem[]>(() => {
  return toolboxStore.sidebarEntries.map(entry => ({
    id: entry.id,
    icon: resolveIcon(entry.icon),
    label: entry.label,
    badge: entry.badge,
  }));
});

const menuItems = computed<MenuItem[]>(() => [
  ...coreMenuItems.value,
  ...extensionMenuItems.value,
]);

const activeItem = ref('chat');
// 阶段0（D-1）：亮色暖纸底为默认主题；真实值由 onMounted 从 kiko-theme 键同步
const isDark = ref(false);

// ========== 扩展工具溢出检测 ==========
const extensionScrollRef = ref<HTMLElement | null>(null);
const isOverflowTop = ref(false);
const isOverflowBottom = ref(false);
const showOverflowPopover = ref(false);

/** 检测扩展工具区域是否溢出，更新渐隐遮罩状态 */
function checkOverflow() {
  const el = extensionScrollRef.value;
  if (!el) return;
  isOverflowTop.value = el.scrollTop > 4;
  isOverflowBottom.value = el.scrollTop + el.clientHeight < el.scrollHeight - 4;
}

/** 切换溢出弹出层 */
function toggleOverflowPopover() {
  showOverflowPopover.value = !showOverflowPopover.value;
}

/** 关闭溢出弹出层 */
function closeOverflowPopover() {
  showOverflowPopover.value = false;
}

// 监听扩展工具数量变化，重新检测溢出
watch(() => extensionMenuItems.value.length, () => {
  nextTick(() => checkOverflow());
});

// 表情帧动画状态
const currentFrame = ref('( •ᴗ• )');
const expressionAnimation = ref('anim-breathe');
let frameTimer: ReturnType<typeof setTimeout> | null = null;
let frameIndex = 0;

const emit = defineEmits<{
  (e: 'change', id: string): void
}>();

function selectItem(id: string) {
  if (id === 'theme') {
    toggleTheme();
    return;
  }
  
  activeItem.value = id;
  emit('change', id);
}

/** 阶段0（T0-5）：主题切换——html 上显式设置 data-theme（light/dark 二值），
 *  持久化到 kiko-theme 新键。旧 light-theme class 机制已全面替换为
 *  :root[data-theme="light"] 选择器（T0-6 批量迁移）。 */
function toggleTheme() {
  isDark.value = !isDark.value;
  const theme = isDark.value ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', theme);
  try {
    localStorage.setItem('kiko-theme', theme);
  } catch (err) {
    // 持久化失败（如存储被禁用）不影响本次会话的主题切换
    console.warn('[Sidebar] 主题偏好持久化失败:', err);
  }
}

// ========== 表情帧动画引擎 ==========

function startFrameAnimation(expressionId: string) {
  stopFrameAnimation();

  const expr = EXPRESSIONS[expressionId];
  if (!expr) return;

  frameIndex = 0;
  expressionAnimation.value = `anim-${expr.animation}`;

  function showNextFrame() {
    const currentExpr = EXPRESSIONS[expressionId];
    if (!currentExpr || frameIndex >= currentExpr.frames.length) {
      if (currentExpr && currentExpr.loop) {
        frameIndex = 0;
      } else {
        // 非循环表情播放完毕，回到系统状态
        const systemExprId = expressionStore.systemState.value;
        const systemExpr = EXPRESSIONS[systemExprId];
        if (systemExpr) {
          expressionAnimation.value = `anim-${systemExpr.animation}`;
          startFrameAnimation(systemExprId);
        }
        return;
      }
    }

    const frame = currentExpr.frames[frameIndex];
    currentFrame.value = frame.text;
    frameIndex++;
    frameTimer = setTimeout(showNextFrame, frame.duration);
  }

  showNextFrame();
}

function stopFrameAnimation() {
  if (frameTimer) {
    clearTimeout(frameTimer);
    frameTimer = null;
  }
}

// 监听表情变化，驱动帧动画
watch(() => expressionStore.activeExpression.value, (newExpr) => {
  startFrameAnimation(newExpr);
});

// 用户交互时唤醒 sleeping 状态
function handleUserInteraction() {
  expressionStore.wakeUp();
}

onMounted(async () => {
  // 阶段0（T0-5）：index.html 防闪烁脚本已完成主题初始化与旧键迁移，
  // 此处仅需同步开关状态（kiko-theme 恒为 light/dark 之一，异常缺失时按默认亮色处理）
  try {
    isDark.value = localStorage.getItem('kiko-theme') === 'dark';
  } catch (err) {
    console.warn('[Sidebar] 读取主题偏好失败，按默认亮色处理:', err);
  }
  
  await userStore.checkStatus();

  // 监听系统状态更新
  window.electron.emotion.onSystemStateUpdate((data) => {
    expressionStore.setSystemState(data.state as SystemState);
  });

  // 监听情绪更新
  window.electron.emotion.onEmotionUpdate((data) => {
    expressionStore.setEmotion(data.emotion as EmotionState);
  });

  // 初始化为 idle 表情
  startFrameAnimation('idle');

  // 用户交互唤醒
  document.addEventListener('mousemove', handleUserInteraction);
  document.addEventListener('click', handleUserInteraction);
  document.addEventListener('keydown', handleUserInteraction);

  // 初始溢出检测 + 窗口 resize 时重新检测
  nextTick(() => checkOverflow());
  window.addEventListener('resize', checkOverflow);
});

onUnmounted(() => {
  stopFrameAnimation();
  window.electron.emotion.removeListener('emotion-update');
  window.electron.emotion.removeListener('system-state-update');
  document.removeEventListener('mousemove', handleUserInteraction);
  document.removeEventListener('click', handleUserInteraction);
  document.removeEventListener('keydown', handleUserInteraction);
  window.removeEventListener('resize', checkOverflow);
});
</script>

<template>
  <aside class="left-rail" :class="{ expanded: expanded }" @click="closeOverflowPopover">
    <div class="expression-area" :class="expressionAnimation">
      <span class="expression-text">{{ currentFrame }}</span>
    </div>

    <!-- 核心菜单：始终可见，不可压缩 -->
    <div class="rail-group rail-core">
      <div 
        v-for="item in coreMenuItems" 
        :key="item.id" 
        class="rail-icon"
        :class="{ 
          active: activeItem === item.id,
          'is-premium': item.id === 'user' && userStore.isPremium
        }"
        @click="selectItem(item.id)"
        :title="item.label"
      >
        <component :is="item.icon" :size="18" :stroke-width="1.5" class="icon-svg" />
        <span class="icon-label" v-if="expanded">{{ item.label }}</span>
      </div>
    </div>

    <!-- 扩展工具区域：可滚动，带渐隐遮罩 -->
    <div v-if="extensionMenuItems.length > 0" class="rail-extension-wrapper">
      <div class="fade-mask fade-top" v-if="isOverflowTop"></div>
      <div 
        ref="extensionScrollRef"
        class="rail-group rail-extension"
        @scroll="checkOverflow"
      >
        <div 
          v-for="item in extensionMenuItems" 
          :key="item.id" 
          class="rail-icon"
          :class="{ active: activeItem === item.id }"
          @click="selectItem(item.id)"
          :title="item.label"
        >
          <component :is="item.icon" :size="18" :stroke-width="1.5" class="icon-svg" />
          <span class="icon-label" v-if="expanded">{{ item.label }}</span>
        </div>
        <!-- 溢出时显示 "..." 按钮 -->
        <div 
          v-if="isOverflowBottom"
          class="rail-icon overflow-trigger"
          @click.stop="toggleOverflowPopover"
          title="更多工具"
        >
          <MoreHorizontal :size="18" :stroke-width="1.5" class="icon-svg" />
          <span class="icon-label" v-if="expanded">更多</span>
        </div>
      </div>
      <div class="fade-mask fade-bottom" v-if="isOverflowBottom"></div>
    </div>

    <!-- 溢出弹出层：轻量 popover -->
    <div 
      v-if="showOverflowPopover" 
      class="overflow-popover"
      :class="{ 'popover-expanded': expanded }"
      @click.stop
    >
      <div class="popover-title">更多工具</div>
      <div 
        v-for="item in extensionMenuItems" 
        :key="item.id"
        class="popover-item"
        :class="{ active: activeItem === item.id }"
        @click="selectItem(item.id); closeOverflowPopover()"
      >
        <component :is="item.icon" :size="16" :stroke-width="1.5" class="icon-svg" />
        <span>{{ item.label }}</span>
      </div>
    </div>

    <div class="rail-footer">
      <div class="rail-icon theme-toggle" @click="toggleTheme" :title="isDark ? 'Light Mode' : 'Dark Mode'">
        <Sun v-if="isDark" :size="18" :stroke-width="1.5" class="icon-svg" />
        <Moon v-else :size="18" :stroke-width="1.5" class="icon-svg" />
        <span class="icon-label" v-if="expanded">{{ isDark ? 'Light' : 'Dark' }}</span>
      </div>
    </div>

    <ActivationModal v-model="showActivationModal" />
  </aside>
</template>

<style scoped>
.left-rail {
  width: 72px;
  height: 100%;
  border-right: 1px solid var(--line);
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 24px 0;
  background: rgba(255, 255, 255, 0.015);
  transition: width 0.3s cubic-bezier(0.16, 1, 0.3, 1);
  position: absolute;
  left: 0;
  top: 0;
  z-index: var(--z-dropdown);
  backdrop-filter: blur(10px);
}

.left-rail.expanded {
  width: 180px;
  align-items: stretch;
  padding-left: 14px;
  padding-right: 14px;
}

/* ========== 表情反馈区域 ========== */
.expression-area {
  width: 52px;
  height: 52px;
  border-radius: var(--radius-xl);
  background: rgba(255, 255, 255, 0.04);
  display: flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 28px;
  transition: all 0.3s ease;
  overflow: hidden;
  cursor: default;
  user-select: none;
  flex-shrink: 0;
}

.left-rail.expanded .expression-area {
  width: 100%;
  height: 56px;
  margin-bottom: 24px;
}

.expression-text {
  font-family: 'JetBrains Mono', 'Maple Mono', 'Noto Sans', monospace;
  font-size: var(--fs-sm);
  white-space: nowrap;
  color: var(--accent);
  letter-spacing: 0.5px;
  transition: opacity 0.15s ease;
}

.left-rail.expanded .expression-text {
  font-size: var(--fs-base);
}

/* ========== 表情动画 ========== */
.expression-area.anim-breathe {
  animation: breathe 3s ease-in-out infinite;
}

.expression-area.anim-pulse {
  animation: pulse 1.5s ease-in-out infinite;
}

.expression-area.anim-float {
  animation: float 2.5s ease-in-out infinite;
}

.expression-area.anim-shake {
  animation: shake 0.4s ease-in-out;
}

.expression-area.anim-bounce {
  animation: bounce 0.6s ease-in-out;
}

@keyframes breathe {
  0%, 100% { transform: scale(1); }
  50% { transform: scale(1.03); }
}

@keyframes pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.7; }
}

@keyframes float {
  0%, 100% { transform: translateY(0); }
  50% { transform: translateY(-2px); }
}

@keyframes shake {
  0%, 100% { transform: translateX(0); }
  25% { transform: translateX(-2px); }
  75% { transform: translateX(2px); }
}

@keyframes bounce {
  0%, 100% { transform: translateY(0); }
  50% { transform: translateY(-4px); }
}

/* ========== 菜单区域（通用） ========== */
.rail-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
  padding: 0 10px;
}

.left-rail.expanded .rail-group {
  padding: 0;
}

/* 核心菜单：不可压缩，始终可见 */
.rail-core {
  flex-shrink: 0;
}

/* ========== 扩展工具区域 ========== */
.rail-extension-wrapper {
  position: relative;
  flex: 1 1 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  margin-top: 10px;
}

.rail-extension {
  overflow-y: auto;
  overflow-x: hidden;
  flex: 1 1 0;
  min-height: 0;
  gap: 8px;

  /* 隐藏原生滚动条 */
  scrollbar-width: none;
  -ms-overflow-style: none;
}

.rail-extension::-webkit-scrollbar {
  display: none;
}

/* 渐隐遮罩 */
.fade-mask {
  position: absolute;
  left: 0;
  right: 0;
  height: 24px;
  pointer-events: none;
  z-index: 2;
}

.fade-top {
  top: 0;
  background: linear-gradient(to bottom, rgba(18, 18, 22, 0.9), transparent);
}

.fade-bottom {
  bottom: 0;
  background: linear-gradient(to top, rgba(18, 18, 22, 0.9), transparent);
}

/* ========== 菜单图标 ========== */
.rail-icon {
  width: 52px;
  height: 44px;
  border-radius: var(--radius-lg);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--muted);
  transition: all 0.25s ease;
  cursor: pointer;
  font-size: var(--fs-md);
  margin: 0 auto;
}

.left-rail.expanded .rail-icon {
  width: 100%;
  justify-content: flex-start;
  padding: 0 14px;
  margin: 0;
  border-radius: var(--radius-lg);
}

.rail-icon:hover {
  background: rgba(255, 255, 255, 0.05);
  color: #fff;
}

.rail-icon.active {
  background: rgba(255, 255, 255, 0.07);
  color: #fff;
}

.rail-icon.is-premium .icon-svg {
  color: var(--accent);
  filter: drop-shadow(0 0 6px var(--accent-glow));
}

/* "..." 溢出按钮 */
.overflow-trigger {
  color: var(--muted);
  opacity: 0.7;
}

.overflow-trigger:hover {
  opacity: 1;
  color: var(--text);
}

.icon-svg {
  flex-shrink: 0;
  transition: all 0.25s ease;
}

.icon-label {
  margin-left: 12px;
  font-size: var(--fs-base);
  white-space: nowrap;
  opacity: 0;
  transition: opacity 0.2s ease;
  font-weight: 400;
  letter-spacing: 0.3px;
}

.left-rail.expanded .icon-label {
  opacity: 1;
}

.rail-footer {
  width: 100%;
  padding: 0 10px;
  flex-shrink: 0;
  margin-top: 10px;
}

.left-rail.expanded .rail-footer {
  padding: 0;
}

.theme-toggle {
  margin: 0 auto;
}

.left-rail.expanded .theme-toggle {
  margin: 0;
}

/* ========== 溢出弹出层 ========== */
.overflow-popover {
  position: absolute;
  left: 76px;
  top: 50%;
  transform: translateY(-50%);
  width: 180px;
  max-height: 320px;
  overflow-y: auto;
  background: rgba(30, 30, 38, 0.95);
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: var(--radius-lg);
  padding: 8px;
  z-index: var(--z-sticky);
  backdrop-filter: blur(16px);
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.4);
  animation: popover-in 0.15s ease-out;
}

.overflow-popover.popover-expanded {
  left: 184px;
}

@keyframes popover-in {
  from {
    opacity: 0;
    transform: translateY(-50%) translateX(-4px);
  }
  to {
    opacity: 1;
    transform: translateY(-50%) translateX(0);
  }
}

.popover-title {
  font-size: var(--fs-sm);
  color: var(--muted);
  text-transform: uppercase;
  letter-spacing: 0.5px;
  padding: 6px 12px 8px;
  font-weight: 500;
}

.popover-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 12px;
  border-radius: var(--radius-md);
  color: var(--muted);
  font-size: var(--fs-base);
  cursor: pointer;
  transition: all 0.15s ease;
}

.popover-item:hover {
  background: rgba(255, 255, 255, 0.06);
  color: var(--text);
}

.popover-item.active {
  color: var(--text);
  background: rgba(255, 255, 255, 0.08);
}

/* ========== 亮色主题适配 ========== */
:root[data-theme="light"] .left-rail {
  background: rgba(0, 0, 0, 0.01);
}

:root[data-theme="light"] .expression-area {
  background: rgba(0, 0, 0, 0.03);
}

:root[data-theme="light"] .expression-text {
  color: var(--accent);
}

:root[data-theme="light"] .rail-icon {
  color: #7a7a7a;
}

:root[data-theme="light"] .rail-icon:hover,
:root[data-theme="light"] .rail-icon.active {
  background: rgba(0, 0, 0, 0.05);
  color: #111;
}

:root[data-theme="light"] .rail-icon.is-premium .icon-svg {
  color: var(--accent);
}

:root[data-theme="light"] .fade-top {
  background: linear-gradient(to bottom, rgba(245, 245, 247, 0.9), transparent);
}

:root[data-theme="light"] .fade-bottom {
  background: linear-gradient(to top, rgba(245, 245, 247, 0.9), transparent);
}

:root[data-theme="light"] .overflow-popover {
  background: rgba(255, 255, 255, 0.95);
  border-color: rgba(0, 0, 0, 0.08);
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.12);
}

:root[data-theme="light"] .popover-item:hover {
  background: rgba(0, 0, 0, 0.04);
  color: #111;
}

:root[data-theme="light"] .popover-item.active {
  color: #111;
  background: rgba(0, 0, 0, 0.06);
}
</style>
