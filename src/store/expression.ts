import { ref, computed } from 'vue';

// 系统状态类型
export type SystemState = 'idle' | 'thinking' | 'speaking' | 'listening' | 'loading' | 'sleeping';

// 情绪状态类型
export type EmotionState = 'happy' | 'excited' | 'confident' | 'confused' |
  'embarrassed' | 'sad' | 'angry' | 'serious' | 'shocked' | 'sleepy' | null;

// 表情帧定义
export interface ExpressionFrame {
  text: string;
  duration: number;
}

// 表情定义
export interface ExpressionDefinition {
  id: string;
  frames: ExpressionFrame[];
  loop: boolean;
  animation: string;
}

// 完整表情数据
export const EXPRESSIONS: Record<string, ExpressionDefinition> = {
  // ===== 系统状态 =====
  idle: {
    id: 'idle',
    frames: [
      { text: '( •ᴗ• )', duration: 1200 },
      { text: '( •‿• )', duration: 800 },
      { text: '( -ᴗ• )', duration: 300 },
      { text: '( •ᴗ• )', duration: 1200 },
    ],
    loop: true,
    animation: 'breathe',
  },
  thinking: {
    id: 'thinking',
    frames: [
      { text: '( •⤙• )', duration: 400 },
      { text: '( •⤙• ) .', duration: 300 },
      { text: '( •⤙• ) ..', duration: 300 },
      { text: '( •⤙• ) ...', duration: 400 },
    ],
    loop: true,
    animation: 'pulse',
  },
  speaking: {
    id: 'speaking',
    frames: [
      { text: '( •ᴗ• )', duration: 200 },
      { text: '( •ω• )', duration: 200 },
      { text: '( •□• )', duration: 150 },
      { text: '( •ω• )', duration: 200 },
    ],
    loop: true,
    animation: 'float',
  },
  listening: {
    id: 'listening',
    frames: [
      { text: '( •◡• )♪', duration: 1500 },
      { text: '( •ᴗ• )？', duration: 800 },
    ],
    loop: true,
    animation: 'float',
  },
  loading: {
    id: 'loading',
    frames: [
      { text: '( •_• ) ⟳', duration: 600 },
      { text: '( •_• ) ◌', duration: 600 },
    ],
    loop: true,
    animation: 'pulse',
  },
  sleeping: {
    id: 'sleeping',
    frames: [
      { text: '(－_－) zzZ', duration: 3000 },
      { text: '( u ω u )', duration: 2000 },
    ],
    loop: true,
    animation: 'breathe',
  },

  // ===== 情绪状态 =====
  happy: {
    id: 'happy',
    frames: [
      { text: '( ≧ᴗ≦ )', duration: 5000 },
    ],
    loop: false,
    animation: 'bounce',
  },
  excited: {
    id: 'excited',
    frames: [
      { text: '( ✧ᴗ✧ )', duration: 5000 },
    ],
    loop: false,
    animation: 'bounce',
  },
  confident: {
    id: 'confident',
    frames: [
      { text: '( •̀ᴗ•́ )و', duration: 5000 },
    ],
    loop: false,
    animation: 'float',
  },
  confused: {
    id: 'confused',
    frames: [
      { text: '( •-• )?', duration: 5000 },
    ],
    loop: false,
    animation: 'shake',
  },
  embarrassed: {
    id: 'embarrassed',
    frames: [
      { text: '( ˶•▿•˶ )', duration: 5000 },
    ],
    loop: false,
    animation: 'shake',
  },
  sad: {
    id: 'sad',
    frames: [
      { text: '( ;ᴗ; )', duration: 5000 },
    ],
    loop: false,
    animation: 'breathe',
  },
  angry: {
    id: 'angry',
    frames: [
      { text: '( •̀_•́ )', duration: 5000 },
    ],
    loop: false,
    animation: 'shake',
  },
  serious: {
    id: 'serious',
    frames: [
      { text: '( •̀ - •́ )', duration: 5000 },
    ],
    loop: false,
    animation: 'pulse',
  },
  shocked: {
    id: 'shocked',
    frames: [
      { text: '( °o° )', duration: 3000 },
    ],
    loop: false,
    animation: 'shake',
  },
  sleepy_emotion: {
    id: 'sleepy_emotion',
    frames: [
      { text: '( u ω u )', duration: 5000 },
    ],
    loop: false,
    animation: 'breathe',
  },
};

// 情绪持续时间（ms）
const EMOTION_DURATION = 5000;
// 进入 sleeping 状态的超时时间（5 分钟）
const SLEEP_TIMEOUT = 5 * 60 * 1000;

// 全局状态（模块级别，跨组件共享）
const systemState = ref<SystemState>('idle');
const currentEmotion = ref<EmotionState>(null);
let emotionTimer: ReturnType<typeof setTimeout> | null = null;
let sleepTimer: ReturnType<typeof setTimeout> | null = null;

export function useExpressionStore() {
  // 最终显示的表情 ID（情绪优先）
  const activeExpression = computed(() => {
    if (currentEmotion.value) {
      if (currentEmotion.value === 'sleepy') return 'sleepy_emotion';
      return currentEmotion.value;
    }
    return systemState.value;
  });

  // 更新系统状态
  function setSystemState(state: SystemState) {
    systemState.value = state;
    // 任何系统状态变更都重置 sleep 计时器
    resetSleepTimer();
  }

  // 更新情绪状态（带自动超时恢复）
  function setEmotion(emotion: EmotionState) {
    if (emotionTimer) {
      clearTimeout(emotionTimer);
      emotionTimer = null;
    }

    currentEmotion.value = emotion;

    // 情绪自动消退
    if (emotion) {
      emotionTimer = setTimeout(() => {
        currentEmotion.value = null;
        emotionTimer = null;
      }, EMOTION_DURATION);
    }
  }

  // 重置为空闲
  function resetToIdle() {
    systemState.value = 'idle';
    resetSleepTimer();
  }

  // 重置 sleep 计时器
  function resetSleepTimer() {
    if (sleepTimer) {
      clearTimeout(sleepTimer);
      sleepTimer = null;
    }
    sleepTimer = setTimeout(() => {
      if (systemState.value === 'idle') {
        systemState.value = 'sleeping';
      }
    }, SLEEP_TIMEOUT);
  }

  // 唤醒（用户交互时调用）
  function wakeUp() {
    if (systemState.value === 'sleeping') {
      systemState.value = 'idle';
    }
    resetSleepTimer();
  }

  // 初始化 sleep 计时器
  resetSleepTimer();

  return {
    systemState: computed(() => systemState.value),
    currentEmotion: computed(() => currentEmotion.value),
    activeExpression,
    setSystemState,
    setEmotion,
    resetToIdle,
    wakeUp,
  };
}
