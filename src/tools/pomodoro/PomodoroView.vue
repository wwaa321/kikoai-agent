<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed } from 'vue';
import { NotificationService } from '../../services/NotificationService';

type PomodoroType = 'work' | 'break';

interface PomodoroStatus {
  isRunning: boolean;
  type: PomodoroType;
  endTime: number;
  duration: number;
}

const status = ref<PomodoroStatus | null>(null);
const remainingSeconds = ref(0);
const selectedDuration = ref(25);
const selectedType = ref<PomodoroType>('work');
let timerInterval: ReturnType<typeof setInterval> | null = null;

const isRunning = computed(() => status.value?.isRunning ?? false);

const displayTime = computed(() => {
  const mins = Math.floor(remainingSeconds.value / 60);
  const secs = remainingSeconds.value % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
});

const progressPercent = computed(() => {
  if (!status.value || !status.value.isRunning) return 0;
  const total = status.value.duration * 60;
  return Math.max(0, Math.min(100, ((total - remainingSeconds.value) / total) * 100));
});

async function fetchStatus() {
  try {
    const s = await window.electron.pomodoro.getStatus();
    status.value = s;
    if (s?.isRunning) {
      remainingSeconds.value = Math.max(0, Math.ceil((s.endTime - Date.now()) / 1000));
    }
  } catch (e) {
    console.error('[PomodoroView] Failed to fetch status:', e);
  }
}

async function startPomodoro() {
  try {
    await window.electron.pomodoro.start(selectedDuration.value, selectedType.value);
    await fetchStatus();
    startLocalTimer();
    NotificationService.success(`番茄时钟已启动: ${selectedDuration.value}分钟`, 'pomodoro');
  } catch (e) {
    console.error('[PomodoroView] Failed to start:', e);
    NotificationService.error('启动番茄时钟失败', 'pomodoro');
  }
}

async function stopPomodoro() {
  try {
    await window.electron.pomodoro.stop();
    status.value = null;
    remainingSeconds.value = 0;
    stopLocalTimer();
    NotificationService.success('番茄时钟已停止', 'pomodoro');
  } catch (e) {
    console.error('[PomodoroView] Failed to stop:', e);
    NotificationService.error('停止番茄时钟失败', 'pomodoro');
  }
}

function startLocalTimer() {
  stopLocalTimer();
  timerInterval = setInterval(() => {
    if (status.value?.isRunning) {
      const remaining = Math.ceil((status.value.endTime - Date.now()) / 1000);
      if (remaining <= 0) {
        remainingSeconds.value = 0;
        status.value = null;
        stopLocalTimer();
        NotificationService.success('番茄时钟时间到！', 'pomodoro');
      } else {
        remainingSeconds.value = remaining;
      }
    }
  }, 1000);
}

function stopLocalTimer() {
  if (timerInterval) {
    clearInterval(timerInterval);
    timerInterval = null;
  }
}

onMounted(() => {
  fetchStatus();
  // 监听后端番茄时钟完成事件，确保状态同步
  window.electron.pomodoro.onFinished(() => {
    status.value = null;
    remainingSeconds.value = 0;
    stopLocalTimer();
  });
});

onUnmounted(() => {
  stopLocalTimer();
});
</script>

<template>
  <div class="pomodoro-view">
    <div class="pomodoro-header">
      <h2>番茄时钟</h2>
    </div>

    <div class="timer-display">
      <div class="timer-ring" :style="{ '--progress': progressPercent + '%' }">
        <span class="timer-text">{{ displayTime }}</span>
      </div>
      <div v-if="isRunning" class="timer-type-badge">
        {{ status?.type === 'work' ? '专注' : '休息' }}
      </div>
    </div>

    <div v-if="!isRunning" class="timer-controls">
      <div class="duration-picker">
        <label>时长（分钟）</label>
        <div class="duration-options">
          <button
            v-for="d in [15, 25, 30, 45, 60]"
            :key="d"
            class="duration-btn"
            :class="{ active: selectedDuration === d }"
            @click="selectedDuration = d"
          >
            {{ d }}
          </button>
        </div>
      </div>
      <div class="type-picker">
        <label>模式</label>
        <div class="type-options">
          <button
            class="type-btn"
            :class="{ active: selectedType === 'work' }"
            @click="selectedType = 'work'"
          >
            专注
          </button>
          <button
            class="type-btn"
            :class="{ active: selectedType === 'break' }"
            @click="selectedType = 'break'"
          >
            休息
          </button>
        </div>
      </div>
      <button class="btn-start" @click="startPomodoro">开始</button>
    </div>

    <div v-else class="timer-controls">
      <button class="btn-stop" @click="stopPomodoro">停止</button>
    </div>
  </div>
</template>

<style scoped>
.pomodoro-view {
  height: 100%;
  overflow-y: auto;
  padding: 48px 24px 24px;
  display: flex;
  flex-direction: column;
  align-items: center;
}

.pomodoro-header {
  width: 100%;
  margin-bottom: 32px;
}

.pomodoro-header h2 {
  font-size: var(--fs-xl);
  font-weight: 500;
  margin: 0;
  color: var(--text);
}

.timer-display {
  display: flex;
  flex-direction: column;
  align-items: center;
  margin-bottom: 32px;
}

.timer-ring {
  width: 200px;
  height: 200px;
  border-radius: 50%;
  background: conic-gradient(
    var(--neon-purple) var(--progress, 0%),
    rgba(255, 255, 255, 0.06) var(--progress, 0%)
  );
  display: flex;
  align-items: center;
  justify-content: center;
  transition: --progress 1s linear;
}

.timer-ring::after {
  content: '';
  position: absolute;
  width: 176px;
  height: 176px;
  border-radius: 50%;
  background: var(--bg);
}

.timer-text {
  position: relative;
  z-index: 1;
  font-size: var(--fs-3xl);
  font-weight: 300;
  color: var(--text);
  font-variant-numeric: tabular-nums;
}

.timer-type-badge {
  margin-top: 12px;
  padding: 4px 14px;
  border-radius: var(--radius-lg);
  font-size: var(--fs-sm);
  background: rgba(139, 92, 246, 0.15);
  color: var(--neon-purple);
}

.timer-controls {
  width: 100%;
  max-width: 320px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.duration-picker label,
.type-picker label {
  display: block;
  font-size: var(--fs-base);
  color: var(--muted);
  margin-bottom: 8px;
}

.duration-options {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.duration-btn {
  padding: 6px 14px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-color);
  background: var(--panel);
  color: var(--muted);
  font-size: var(--fs-base);
  cursor: pointer;
  transition: all 0.2s;
}

.duration-btn.active {
  background: var(--neon-purple);
  color: white;
  border-color: var(--neon-purple);
}

.type-options {
  display: flex;
  gap: 8px;
}

.type-btn {
  flex: 1;
  padding: 8px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-color);
  background: var(--panel);
  color: var(--muted);
  font-size: var(--fs-base);
  cursor: pointer;
  transition: all 0.2s;
}

.type-btn.active {
  background: var(--neon-purple);
  color: white;
  border-color: var(--neon-purple);
}

.btn-start, .btn-stop {
  padding: 12px;
  border-radius: var(--radius-lg);
  border: none;
  font-size: var(--fs-md);
  font-weight: 500;
  cursor: pointer;
  transition: opacity 0.2s;
}

.btn-start {
  background: var(--neon-purple);
  color: white;
}

.btn-stop {
  background: rgba(255, 59, 48, 0.15);
  color: var(--error);
}

.btn-start:hover, .btn-stop:hover {
  opacity: 0.85;
}
</style>
