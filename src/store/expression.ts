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

// 自定义表情定义（Agent 通过 express_emotion 的 custom_text 模式触发）
export interface CustomExpression {
  text: string;
  animation: string;
}

// 自定义表情允许的动画白名单（与 agent-tools.ts 的 VALID_EMOTION_ANIMATIONS 保持一致，
// 渲染端二次校验形成纵深防御）
const VALID_CUSTOM_ANIMATIONS = ['bounce', 'shake', 'float', 'pulse', 'breathe'];

// 自定义表情持续时间范围（ms），超范围钳制到边界
const MIN_CUSTOM_DURATION = 1000;
const MAX_CUSTOM_DURATION = 15000;
const DEFAULT_CUSTOM_DURATION = 5000;

// activeExpression 返回的特殊 ID：表示当前正在显示 Agent 自定义表情
export const CUSTOM_EXPRESSION_ID = '__custom__';

// 全局状态（模块级别，跨组件共享）
const systemState = ref<SystemState>('idle');
const currentEmotion = ref<EmotionState>(null);
// 当前自定义表情（优先级最高，到期后自动清空回落到情绪/系统状态）
const customExpression = ref<CustomExpression | null>(null);
let emotionTimer: ReturnType<typeof setTimeout> | null = null;
let customTimer: ReturnType<typeof setTimeout> | null = null;
let sleepTimer: ReturnType<typeof setTimeout> | null = null;

export function useExpressionStore() {
  // 最终显示的表情 ID（自定义表情 > 情绪 > 系统状态）
  const activeExpression = computed(() => {
    if (customExpression.value) return CUSTOM_EXPRESSION_ID;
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
    // 情绪与自定义表情互斥：表达预设情绪时清除自定义表情
    clearCustomExpression();

    currentEmotion.value = emotion;

    // 情绪自动消退
    if (emotion) {
      emotionTimer = setTimeout(() => {
        currentEmotion.value = null;
        emotionTimer = null;
      }, EMOTION_DURATION);
    }
  }

  // 清除自定义表情状态与计时器
  function clearCustomExpression() {
    if (customTimer) {
      clearTimeout(customTimer);
      customTimer = null;
    }
    customExpression.value = null;
  }

  // 设置自定义表情（Agent 通过 IPC 触发，带自动超时恢复）
  function setCustomExpression(text: string, animation?: string, duration?: number) {
    // 参数防御：文本为空则不显示，直接忽略
    if (!text || text.trim().length === 0) return;

    // 动画白名单二次校验：非法值回退默认 bounce
    const anim = VALID_CUSTOM_ANIMATIONS.includes(animation as string)
      ? (animation as string)
      : 'bounce';

    // 时长钳制到安全范围
    let dur = DEFAULT_CUSTOM_DURATION;
    if (typeof duration === 'number' && Number.isFinite(duration)) {
      dur = Math.min(MAX_CUSTOM_DURATION, Math.max(MIN_CUSTOM_DURATION, Math.round(duration)));
    }

    // 自定义表情与预设情绪互斥：显示自定义表情时清除情绪状态
    setEmotion(null);

    if (customTimer) {
      clearTimeout(customTimer);
      customTimer = null;
    }

    customExpression.value = { text: text.trim(), animation: anim };

    // 自定义表情自动消退，回落到系统状态
    customTimer = setTimeout(() => {
      customExpression.value = null;
      customTimer = null;
    }, dur);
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
    // 当前自定义表情（null 表示无）
    customExpression: computed(() => customExpression.value),
    activeExpression,
    setSystemState,
    setEmotion,
    setCustomExpression,
    resetToIdle,
    wakeUp,
  };
}
