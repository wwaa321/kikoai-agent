<script setup lang="ts">
/**
 * TimelineView Widget — 时间线视图
 *
 * Task Workspace 展示型 Widget，按事件顺序展示时间线。
 * - vertical（默认）：左侧时间轴，右侧内容，纵向排列
 * - horizontal：上方时间，下方内容，横向排列
 *
 * 每个事件节点用圆点标记；若提供 icon，则显示在圆点位置（替换纯圆点）。
 * 事件之间用连接线串联（最后一个事件不画线）。
 */
import { computed } from 'vue';

defineOptions({ name: 'TimelineView' });

/** 单个时间线事件 */
interface TimelineEvent {
  time: string;
  title: string;
  desc?: string;
  icon?: string;
}

const props = withDefaults(defineProps<{
  /** 事件数组 */
  events: TimelineEvent[];
  /** 排列方向，默认 vertical */
  direction?: 'vertical' | 'horizontal';
}>(), {
  direction: 'vertical',
});

/** 实际方向，未指定时默认 vertical */
const dir = computed<'vertical' | 'horizontal'>(() => props.direction ?? 'vertical');
</script>

<template>
  <div class="tw-timeline-view" :class="`dir-${dir}`">
    <div v-if="events.length === 0" class="tl-empty">暂无事件</div>

    <!-- 垂直时间线：左侧时间轴 + 右侧内容 -->
    <div v-else-if="dir === 'vertical'" class="tl-vertical">
      <div v-for="(ev, idx) in events" :key="ev.time + '-' + ev.title + '-' + idx" class="tl-item">
        <div class="tl-marker">
          <div class="tl-dot" :class="{ 'has-icon': !!ev.icon }">
            <span v-if="ev.icon" class="tl-icon">{{ ev.icon }}</span>
          </div>
          <div v-if="idx < events.length - 1" class="tl-line"></div>
        </div>
        <div class="tl-content">
          <div class="tl-time">{{ ev.time }}</div>
          <div class="tl-title">{{ ev.title }}</div>
          <div v-if="ev.desc" class="tl-desc">{{ ev.desc }}</div>
        </div>
      </div>
    </div>

    <!-- 水平时间线：上方时间 + 中间圆点 + 下方内容 -->
    <div v-else class="tl-horizontal">
      <div v-for="(ev, idx) in events" :key="ev.time + '-' + ev.title + '-' + idx" class="tl-h-item">
        <div class="tl-h-time">{{ ev.time }}</div>
        <div class="tl-h-rail">
          <div class="tl-dot" :class="{ 'has-icon': !!ev.icon }">
            <span v-if="ev.icon" class="tl-icon">{{ ev.icon }}</span>
          </div>
          <div v-if="idx < events.length - 1" class="tl-h-line"></div>
        </div>
        <div class="tl-h-content">
          <div class="tl-title">{{ ev.title }}</div>
          <div v-if="ev.desc" class="tl-desc">{{ ev.desc }}</div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.tw-timeline-view {
  width: 100%;
}

.tl-empty {
  text-align: center;
  color: var(--text-2);
  font-size: var(--fs-base);
  padding: 32px;
}

/* ── 圆点（垂直 / 水平共用） ── */
.tl-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: var(--accent);
  border: 2px solid var(--panel);
  box-shadow: 0 0 0 1px var(--accent);
  flex-shrink: 0;
}

/* 含 icon 的圆点：放大并显示图标 */
.tl-dot.has-icon {
  width: 28px;
  height: 28px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--panel-2);
  box-shadow: 0 0 0 1px var(--border);
  font-size: var(--fs-lg);
  line-height: 1;
}

.tl-icon {
  pointer-events: none;
}

.tl-time {
  font-size: var(--fs-sm);
  color: var(--text-2);
}

.tl-title {
  font-size: var(--fs-md);
  font-weight: 500;
  color: var(--text);
}

.tl-desc {
  margin-top: 4px;
  font-size: var(--fs-sm);
  color: var(--text-2);
  line-height: 1.5;
}

/* ────────── 垂直时间线 ────────── */
.tl-vertical {
  position: relative;
  padding: 4px 0;
}

.tl-item {
  display: flex;
  gap: 14px;
  padding-bottom: 18px;
}

.tl-item:last-child {
  padding-bottom: 0;
}

.tl-marker {
  position: relative;
  flex-shrink: 0;
  width: 28px;
  display: flex;
  justify-content: center;
  padding-top: 2px;
}

/* 垂直连接线：从圆点底部延伸到下一项 */
.tl-line {
  position: absolute;
  top: 32px;
  bottom: -18px;
  left: 50%;
  transform: translateX(-50%);
  width: 2px;
  background: var(--border);
}

.tl-content {
  flex: 1;
  min-width: 0;
}

.tl-vertical .tl-time {
  margin-bottom: 4px;
}

/* ────────── 水平时间线 ────────── */
.tl-horizontal {
  display: flex;
  align-items: stretch;
  overflow-x: auto;
  padding: 4px 0 8px;
  gap: 0;
}

.tl-h-item {
  flex: 1 0 160px;
  min-width: 160px;
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  padding: 0 8px;
}

.tl-h-time {
  font-size: var(--fs-sm);
  color: var(--text-2);
  margin-bottom: 8px;
}

.tl-h-rail {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 28px;
  margin-bottom: 10px;
}

/* 水平连接线：从当前圆点右侧延伸到下一项 */
.tl-h-line {
  position: absolute;
  top: 50%;
  left: 50%;
  right: -100%;
  transform: translateY(-50%);
  height: 2px;
  background: var(--border);
  z-index: 0;
}

/* 圆点置于线之上 */
.tl-h-rail .tl-dot {
  position: relative;
  z-index: 1;
}

.tl-h-content {
  max-width: 100%;
}

.tl-h-content .tl-title {
  margin-bottom: 4px;
}
</style>
