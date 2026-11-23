<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed, watch, nextTick, type Component } from 'vue';
import { useUserStore } from '../store/user';
import { useExpressionStore, EXPRESSIONS, CUSTOM_EXPRESSION_ID, type SystemState, type EmotionState } from '../store/expression';
import { useToolboxStore } from '../toolbox/ToolboxStore';
import { useHeartbeatStore } from '../tools/heartbeat/HeartbeatStore';
import { resolveIcon } from '../toolbox/icon-resolver';
import ActivationModal from './ActivationModal.vue';
import {
  MessageSquare,
  History,
  BookOpen,
  Settings,
  User,
  Crown,
  Moon,
  MoreHorizontal
} from 'lucide-vue-next';

const userStore = useUserStore();
const expressionStore = useExpressionStore();
const toolboxStore = useToolboxStore();
const heartbeatStore = useHeartbeatStore();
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

/** 分组导航容器（demo kiko-agent-ui 语言：组标签 + 条目列表） */
interface NavGroup {
  label: string;
  items: MenuItem[];
}

/** 语义上属于知识域的扩展工具 id：收编进「知识」组而非「工具」组 */
const KNOWLEDGE_EXTENSION_IDS = new Set(['note-vault', 'memory']);

/** 分组导航：对话 / 知识（扩展工具统一归「工具」组，见 extensionMenuItems） */
const navGroups = computed<NavGroup[]>(() => [
  {
    label: '对话',
    items: [
      { id: 'chat', icon: MessageSquare, label: '聊天' },
      { id: 'history', icon: History, label: '历史' },
    ],
  },
  {
    label: '知识',
    items: [
      { id: 'knowledge', icon: BookOpen, label: '知识' },
      // 知识域扩展工具收编：随工具箱启用状态出现/消失
      ...extensionMenuItems.value.filter(item => KNOWLEDGE_EXTENSION_IDS.has(item.id)),
    ],
  },
]);

/** 工具组剩余扩展（剔除知识域收编项） */
const toolboxExtItems = computed<MenuItem[]>(() =>
  extensionMenuItems.value.filter(item => !KNOWLEDGE_EXTENSION_IDS.has(item.id)),
);

/** 底部 foot 区：低频项沉底（demo sidebar-foot 语言），与导航区隔开 */
const footItems = computed<MenuItem[]>(() => {
  const items: MenuItem[] = [{ id: 'settings', icon: Settings, label: '设置' }];

  // 免费模式：产品不再暴露付费身份与激活入口，直接隐藏用户项
  if (!userStore.isFreeMode) {
    items.push({
      id: 'user',
      icon: userStore.isPremium ? Crown : User,
      label: userStore.isPremium ? 'Premium' : 'Activate',
    });
  }

  return items;
});

const extensionMenuItems = computed<MenuItem[]>(() => {
  return toolboxStore.sidebarEntries.map(entry => ({
    id: entry.id,
    icon: resolveIcon(entry.icon),
    label: entry.label,
    badge: entry.badge,
  }));
});

/** 心跳三态判定（侧栏呼吸点数据源，阶段4 已接通）：
 *  - off：调度停（全局关，或无启用规则——只开全局但无规则时调度器
 *    无事可做，不点亮以免误导）
 *  - idle：调度运行中、Agent 待命（sleeping，等待下次触发）
 *  - active：Agent 执行中（thinking）——主进程在执行起止时推送 phase，
 *    经 App 层常驻监听写入 store，此处被动消费即可，零额外监听
 *  开关/规则增删/阶段流转均经 Pinia 响应式自动联动 */
const heartbeatStatus = computed<'off' | 'idle' | 'active'>(() => {
  if (!heartbeatStore.state.globallyEnabled || heartbeatStore.enabledRules.length === 0) {
    return 'off';
  }
  return heartbeatStore.isExecuting ? 'active' : 'idle';
});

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

// 监听扩展工具数量变化，重新检测溢出（以工具组实际条目数为准）
watch(() => toolboxExtItems.value.length, () => {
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
  // 自定义表情：不走帧动画引擎（EXPRESSIONS 表中没有对应定义），
  // 直接显示文本并应用单一动画，到期后由 store 清空状态自然回落
  if (newExpr === CUSTOM_EXPRESSION_ID) {
    stopFrameAnimation();
    const custom = expressionStore.customExpression.value;
    if (custom) {
      currentFrame.value = custom.text;
      expressionAnimation.value = `anim-${custom.animation}`;
    }
    return;
  }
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

  // 心跳指示器数据源：主动拉取初始快照（推送监听已在 App 层常驻注册，
  // 此处补冷启动快照即可，store 内部已做异常捕获，失败仅指示器保持熄灭）
  await heartbeatStore.loadState();
  await heartbeatStore.loadRules();

  // 监听系统状态更新
  window.electron.emotion.onSystemStateUpdate((data) => {
    expressionStore.setSystemState(data.state as SystemState);
  });

  // 监听情绪更新（预设情绪 / 自定义表情两种模式共用同一通道，按字段 presence 区分）
  window.electron.emotion.onEmotionUpdate((data) => {
    if (data.customText) {
      // 自定义表情模式：Agent 指定的 Emoji/颜文字文本，可选携带动画与时长
      expressionStore.setCustomExpression(data.customText, data.animation, data.duration);
    } else if (data.emotion) {
      // 预设情绪模式：映射到固定颜文字
      expressionStore.setEmotion(data.emotion as EmotionState);
    }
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

    <!-- 分组导航（demo kiko-agent-ui 语言）：组标签仅展开态渲染，
         收缩态以加大组间距示意分组（决策：方案 A） -->
    <div v-for="group in navGroups" :key="group.label" class="nav-group">
      <div class="nav-label" v-if="expanded">{{ group.label }}</div>
      <div
        v-for="item in group.items"
        :key="item.id"
        class="rail-icon"
        :class="{
          active: activeItem === item.id,
          'is-premium': item.id === 'user' && userStore.isPremium
        }"
        @click="selectItem(item.id)"
        :title="item.label"
      >
        <!-- 心跳运行指示（呼吸圆点）：三态 off/idle/active（阶段4 已接通），
             与计数 badge 解耦——badge 语义归还给计数专用 -->
        <span
          class="pulse-dot"
          :class="{ active: heartbeatStatus === 'active' }"
          v-if="item.id === 'heartbeat' && heartbeatStatus !== 'off'"
        ></span>
        <component :is="item.icon" :size="16" :stroke-width="1.6" class="icon-svg" />
        <span class="icon-label" v-if="expanded">{{ item.label }}</span>
        <!-- 计数 badge：展开态推右，收缩态吸附右上角 -->
        <span class="rail-badge" v-if="item.badge">{{ item.badge }}</span>
      </div>
    </div>

    <!-- 工具组（扩展工具）：组标签在滚动容器外常驻，列表滚动 + 渐隐遮罩 -->
    <div v-if="toolboxExtItems.length > 0" class="nav-group rail-extension-wrapper">
      <div class="nav-label" v-if="expanded">工具</div>
      <div class="fade-mask fade-top" v-if="isOverflowTop"></div>
      <div
        ref="extensionScrollRef"
        class="rail-extension"
        @scroll="checkOverflow"
      >
        <div
          v-for="item in toolboxExtItems"
          :key="item.id"
          class="rail-icon"
          :class="{ active: activeItem === item.id }"
          @click="selectItem(item.id)"
          :title="item.label"
        >
          <span
            class="pulse-dot"
            :class="{ active: heartbeatStatus === 'active' }"
            v-if="item.id === 'heartbeat' && heartbeatStatus !== 'off'"
          ></span>
          <component :is="item.icon" :size="16" :stroke-width="1.6" class="icon-svg" />
          <span class="icon-label" v-if="expanded">{{ item.label }}</span>
          <span class="rail-badge" v-if="item.badge">{{ item.badge }}</span>
        </div>
        <!-- 溢出时显示 "..." 按钮 -->
        <div
          v-if="isOverflowBottom"
          class="rail-icon overflow-trigger"
          @click.stop="toggleOverflowPopover"
          title="更多工具"
        >
          <MoreHorizontal :size="16" :stroke-width="1.6" class="icon-svg" />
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
        v-for="item in toolboxExtItems"
        :key="item.id"
        class="popover-item"
        :class="{ active: activeItem === item.id }"
        @click="selectItem(item.id); closeOverflowPopover()"
      >
        <component :is="item.icon" :size="16" :stroke-width="1.5" class="icon-svg" />
        <span>{{ item.label }}</span>
      </div>
    </div>

    <!-- 底部 foot 区（demo sidebar-foot 语言）：设置/用户沉底 + 主题开关，
         上缘细分隔线与导航区隔开 -->
    <div class="rail-footer">
      <div
        v-for="item in footItems"
        :key="item.id"
        class="rail-icon"
        :class="{
          active: activeItem === item.id,
          'is-premium': item.id === 'user' && userStore.isPremium
        }"
        @click="selectItem(item.id)"
        :title="item.label"
      >
        <component :is="item.icon" :size="16" :stroke-width="1.6" class="icon-svg" />
        <span class="icon-label" v-if="expanded">{{ item.label }}</span>
        <span class="rail-badge" v-if="item.badge">{{ item.badge }}</span>
      </div>
      <div
        class="theme-toggle"
        @click="toggleTheme"
        :title="isDark ? '切换到亮色模式' : '切换到深色模式'"
      >
        <Moon :size="16" :stroke-width="1.6" class="icon-svg" />
        <span class="icon-label" v-if="expanded">深色模式</span>
        <!-- switch 基类必须挂上：switch-sm 仅是尺寸变体（30×17），
             轨道圆角/底色/滑块全在基类——漏挂会导致亮色隐形、深色露出直角橙块 -->
        <span class="switch switch-sm" aria-hidden="true"></span>
      </div>
    </div>

    <ActivationModal v-model="showActivationModal" />
  </aside>
</template>

<style scoped>
/* ============================================================
   阶段2（T2-2/T2-3/T2-4）· 规范 06 导航组件：
   - 侧栏底 --sidebar 纯色，hover --hover，选中态 --panel 白底
     + --shadow-1 + 左侧 3×16px 强调竖条（::before 绝对定位）
   - 图标 16px / stroke 1.6 · 收缩/展开交互与溢出检测全数保留
   - 表情脸标底色 --face-bg 随主题自适应（demo 的反转示例经确认有误，已对调）
   - 所有颜色走令牌，两主题自适应，无 :root 特判
   ============================================================ */
.left-rail {
  width: 72px;
  height: 100%;
  border-right: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 24px 0;
  background: var(--sidebar);
  transition: width 0.3s cubic-bezier(0.16, 1, 0.3, 1);
  position: absolute;
  left: 0;
  top: 0;
  z-index: var(--z-dropdown);
}

.left-rail.expanded {
  width: 180px;
  align-items: stretch;
  padding-left: 14px;
  padding-right: 14px;
}

/* ========== 表情反馈区域（脸标底色随主题自适应） ========== */
.expression-area {
  width: 52px;
  height: 52px;
  border-radius: var(--radius-xl);
  background: var(--face-bg);
  display: flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 18px;
  transition: all 0.3s ease;
  overflow: hidden;
  cursor: default;
  user-select: none;
  flex-shrink: 0;
}

.left-rail.expanded .expression-area {
  width: 100%;
  height: 56px;
  /* 品牌区下间距收敛（窗口矮 + 工具多时为工具组让空间） */
  margin-bottom: 16px;
}

.expression-text {
  font-family: var(--mono);
  font-size: var(--fs-sm);
  white-space: nowrap;
  color: var(--accent);
  letter-spacing: 0.5px;
  transition: opacity 0.15s ease;
}

.left-rail.expanded .expression-text {
  font-size: var(--fs-base);
}

/* ========== 表情动画（帧动画引擎，全数保留） ========== */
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

/* ========== 分组导航（demo kiko-agent-ui 语言） ========== */
/* 组容器：标签 + 条目列表；不可压缩，溢出压力交给工具组滚动区 */
.nav-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
  flex-shrink: 0;
  padding: 0 10px;
  margin-bottom: 10px;
}

.left-rail.expanded .nav-group {
  padding: 0;
}

/* 收缩态：组标签不渲染（v-if），加大组间距示意分组（方案 A） */
.left-rail:not(.expanded) .nav-group {
  margin-bottom: 14px;
}

/* 组标签：11px 弱化小字 + 字距（demo 规格）；仅展开态渲染 */
.nav-label {
  font-size: 11px;
  color: var(--text-3);
  padding: 0 10px;
  letter-spacing: 0.06em;
}

/* ========== 扩展工具区域（溢出检测保留） ========== */
/* 工具组：标签在滚动容器外常驻。
   flex 0 1 auto——内容少时占自然高度（剩余空白由 foot 的 margin-top:auto
   统一吸收，空白归属导航区与 foot 之间而非悬在组内）；内容多时被压缩，
   内部列表滚动（min-height:0 保证 shrink 生效） */
.rail-extension-wrapper {
  position: relative;
  flex: 0 1 auto;
  min-height: 0;
}

.rail-extension {
  display: flex;
  flex-direction: column;
  width: 100%;
  overflow-y: auto;
  overflow-x: hidden;
  /* basis 必须为 auto（内容高度）：wrapper 以 auto 基准取内容自然高度，
     若 basis 0 则 wrapper 高度塌缩、工具组整体不可见 */
  flex: 1 1 auto;
  min-height: 0;
  gap: 6px; /* 与 nav-group 条目间距统一 */

  /* 隐藏原生滚动条（渐隐遮罩承担溢出指示） */
  scrollbar-width: none;
  -ms-overflow-style: none;
}

.rail-extension::-webkit-scrollbar {
  display: none;
}

/* 渐隐遮罩：与侧栏底同色渐隐（令牌随主题自适应） */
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
  background: linear-gradient(to bottom, var(--sidebar), transparent);
}

.fade-bottom {
  bottom: 0;
  background: linear-gradient(to top, var(--sidebar), transparent);
}

/* ========== 菜单图标（规范 6.1 nav-item） ========== */
.rail-icon {
  position: relative;
  width: 52px;
  height: 40px;
  border-radius: var(--r-sm);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-2);
  transition: all 0.15s ease;
  cursor: pointer;
  font-size: var(--fs-md);
  margin: 0 auto;
}

.left-rail.expanded .rail-icon {
  width: 100%;
  height: 34px;
  justify-content: flex-start;
  padding: 0 10px;
  margin: 0;
}

.rail-icon:hover {
  background: var(--hover);
  color: var(--text);
}

/* 选中态：白底浮起半层 + 左侧 3×16px 强调竖条 */
.rail-icon.active {
  background: var(--panel);
  box-shadow: var(--shadow-1);
  color: var(--text);
}

.rail-icon.active::before {
  content: "";
  position: absolute;
  left: 0;
  top: 50%;
  transform: translateY(-50%);
  width: 3px;
  height: 16px;
  border-radius: 2px;
  background: var(--accent);
}

.rail-icon.is-premium .icon-svg {
  color: var(--accent);
  filter: drop-shadow(0 0 6px rgba(var(--accent-rgb), 0.35));
}

/* 选中态文字字重提升（规范：选中 = 字重 500） */
.left-rail.expanded .rail-icon.active .icon-label {
  font-weight: 500;
}

/* "..." 溢出按钮 */
.overflow-trigger {
  color: var(--text-3);
  opacity: 0.8;
}

.overflow-trigger:hover {
  opacity: 1;
  color: var(--text);
}

.icon-svg {
  flex-shrink: 0;
  transition: all 0.15s ease;
}

.icon-label {
  margin-left: 10px;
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

/* ========== 计数 badge（规范 6.1：强调色计数） ==========
   收缩态吸附图标右上角；展开态 position:static 推到行尾 */
.rail-badge {
  position: absolute;
  top: 3px;
  right: 3px;
  font-family: var(--mono);
  font-size: var(--fs-xs);
  line-height: 15px;
  min-width: 15px;
  height: 15px;
  padding: 0 4px;
  border-radius: var(--radius-full);
  background: var(--accent);
  color: #fff;
  text-align: center;
  flex: none;
}

/* 展开态：推到行尾 */
.left-rail.expanded .rail-badge {
  position: static;
  margin-left: auto;
}

/* ========== 心跳呼吸指示（pulse-dot） ==========
   位置语言与 rail-badge 一致：收缩态吸附条目右上角（类似 Dock 运行指示，
   不挤占 52px 居中布局）；展开态转 static 推到行尾垂直居中 */
.pulse-dot {
  /* 光晕颜色经变量驱动，active 态只需覆盖变量即可整体变色 */
  --pulse-color: var(--success-rgb);
  position: absolute;
  top: 4px;
  right: 4px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--ok);
  animation: pulseDot 3s ease-in-out infinite;
}

/* 活动态（Agent 执行中）：强调色 + 呼吸加速，与待命态一眼可辨 */
.pulse-dot.active {
  --pulse-color: var(--accent-rgb);
  background: var(--accent);
  animation-duration: 0.8s;
}

/* 展开态：推到行尾（与 rail-badge 展开态同款位置语言）。
   注意 pulse-dot 在 DOM 中位于 icon 之前（badge 是末位），
   margin-left:auto 会吃掉左侧空间把自身推右、却把 icon/label 挤到身后——
   必须配合 order 提到末尾才能实现"行首图标 + 行尾绿点" */
.left-rail.expanded .pulse-dot {
  position: static;
  margin-left: auto;
  order: 3;
}

@keyframes pulseDot {
  0%, 100% {
    box-shadow: 0 0 0 0 rgba(var(--pulse-color), 0.35);
  }
  50% {
    box-shadow: 0 0 0 4px rgba(var(--pulse-color), 0);
  }
}

/* ========== 侧栏底部 foot 区（demo sidebar-foot 语言） ========== */
/* 设置/用户 + 主题开关沉底，上缘细分隔线与导航区隔开 */
.rail-footer {
  width: 100%;
  padding: 6px 10px;
  flex-shrink: 0;
  margin-top: auto;
  border-top: 1px solid var(--border-soft);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.left-rail.expanded .rail-footer {
  padding: 6px 0;
}

/* 主题开关（T2-4）：收缩态垂直堆叠（图标 + 开关）保持热区，
   展开态单行（图标 + 标签 + 开关推右） */
.theme-toggle {
  width: 52px;
  height: 44px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  margin: 0 auto;
  border-radius: var(--r-sm);
  color: var(--text-2);
  cursor: pointer;
  transition: all 0.15s ease;
}

.theme-toggle:hover {
  background: var(--hover);
  color: var(--text);
}

.left-rail.expanded .theme-toggle {
  width: 100%;
  height: 34px;
  flex-direction: row;
  gap: 0;
  padding: 0 10px;
  margin: 0;
}

.left-rail.expanded .theme-toggle .icon-label {
  opacity: 1;
}

.left-rail.expanded .theme-toggle .switch-sm {
  margin-left: auto;
}

/* 开启位由 html[data-theme="dark"] 驱动（规范 5.1），
   与任何路径的主题切换保持联动；switch-sm 基础样式来自 components.css */
:root[data-theme="dark"] .theme-toggle .switch-sm {
  background: var(--accent);
}

:root[data-theme="dark"] .theme-toggle .switch-sm::after {
  transform: translateX(13px);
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
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  padding: 8px;
  z-index: var(--z-sticky);
  box-shadow: var(--shadow-2);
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
  color: var(--text-3);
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
  border-radius: var(--r-sm);
  color: var(--text-2);
  font-size: var(--fs-base);
  cursor: pointer;
  transition: all 0.15s ease;
}

.popover-item:hover {
  background: var(--hover);
  color: var(--text);
}

.popover-item.active {
  color: var(--accent);
  background: var(--accent-soft);
  font-weight: 500;
}
</style>
