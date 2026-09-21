# KIKO 表情反馈系统设计方案

## 一、系统总览

### 1.1 设计目标

将 Sidebar 顶部的品牌标识区域（当前显示 "K" 的 42×42 圆角矩形）改造为 AI 表情反馈系统，实现：

- **系统状态可视化**：根据 AI 当前行为（空闲、思考、输出等）自动切换表情
- **情绪反馈能力**：Agent 可通过工具调用主动表达情绪，增强交互拟人感
- **微动画驱动**：所有表情均带 CSS 微动画，避免静态死板

### 1.2 双层状态架构

```
┌─────────────────────────────────────────────┐
│              表情反馈系统                      │
├──────────────────┬──────────────────────────┤
│  系统状态层       │  情绪状态层                │
│  (System Layer)  │  (Emotion Layer)          │
│                  │                           │
│  · idle          │  · happy                  │
│  · thinking      │  · excited                │
│  · speaking      │  · confused               │
│  · listening     │  · embarrassed            │
│  · loading       │  · sad                    │
│  · sleeping      │  · angry                  │
│                  │  · serious                │
│  自动触发         │  · shocked                │
│  (由聊天流程驱动)  │  · sleepy                 │
│                  │                           │
│                  │  Agent 工具触发             │
│                  │  (由 LLM 主动调用)          │
└──────────────────┴──────────────────────────┘
```

**组合规则**：系统状态为基础层，情绪状态为叠加层。最终显示 = 系统状态帧 + 情绪修饰。

例如：
- `thinking + confused` → 显示思考帧 + 疑惑修饰（加 `?` 后缀）
- `speaking + happy` → 显示输出帧 + 开心修饰（嘴型上扬）
- `idle + happy` → 显示待机帧 + 开心修饰

---

## 二、表情定义

### 2.1 系统状态表情（自动触发）

| 状态 | 标识 | 帧序列 | FPS | 触发时机 |
|------|------|--------|-----|----------|
| idle | `idle` | `( •ᴗ• )` → `( •‿• )` → `( -ᴗ• )` → `( •ᴗ• )` | 1 | 无交互时默认 |
| thinking | `thinking` | `( •⤙• )` → `( •⤙• ) .` → `( •⤙• ) ..` → `( •⤙• ) ...` | 3 | Agent 思考中 |
| speaking | `speaking` | `( •ᴗ• )` → `( •ω• )` → `( •□• )` → `( •ω• )` | 4 | AI 正在输出文本 |
| listening | `listening` | `( •◡• )♪` → `( •ᴗ• )？` | 1 | 语音监听（预留） |
| loading | `loading` | `( •_• ) ⟳` → `( •_• ) ◌` | 2 | 加载/处理中 |
| sleeping | `sleeping` | `(－_－) zzZ` | 0.5 | 长时间无交互 |

### 2.2 情绪状态表情（Agent 工具触发）

| 情绪 | 标识 | 表情 | 持续时间 | 说明 |
|------|------|------|----------|------|
| happy | `happy` | `( ≧ᴗ≦ )` | 5s | 开心/满意 |
| excited | `excited` | `( ✧ᴗ✧ )` | 5s | 兴奋/激动 |
| confident | `confident` | `( •̀ᴗ•́ )و` | 5s | 自信/确定 |
| confused | `confused` | `( •-• )?` | 5s | 疑惑/不解 |
| embarrassed | `embarrassed` | `( ˶•▿•˶ )` | 5s | 尴尬/不好意思 |
| sad | `sad` | `( ;ᴗ; )` | 5s | 忧伤/遗憾 |
| angry | `angry` | `( •̀_•́ )` | 5s | 严肃/不满（克制版） |
| serious | `serious` | `( •̀ - •́ )` | 5s | 认真/严肃 |
| shocked | `shocked` | `( °o° )` | 3s | 震惊/意外 |
| sleepy | `sleepy` | `( u ω u )` | 5s | 困倦/慵懒 |

### 2.3 组合表情映射表

当系统状态 + 情绪同时存在时，优先显示情绪表情，但保留系统状态的动画节奏：

| 组合 | 显示 | 动画节奏 |
|------|------|----------|
| idle + happy | `( ≧ᴗ≦ )` | 呼吸缩放 |
| thinking + confused | `( •-• )? ...` | 思考点缀动画 |
| speaking + excited | `( ✧ᴗ✧ )` | 说话嘴型切换 |
| idle + sad | `( ;ᴗ; )` | 缓慢呼吸 |
| thinking + confident | `( •̀ᴗ•́ )و ...` | 思考点缀动画 |
| speaking + angry | `( •̀_•́ )` | 说话节奏切换 |

**简化规则**：情绪表情优先显示，系统状态的动画节奏（如 thinking 的 `...` 后缀、speaking 的嘴型切换）作为修饰叠加。

---

## 三、动画系统设计

### 3.1 动画类型

```css
/* 1. 呼吸动画 - idle 状态默认 */
@keyframes breathe {
  0%, 100% { transform: scale(1); }
  50% { transform: scale(1.03); }
}

/* 2. 眨眼动画 - idle 状态随机触发 */
@keyframes blink {
  0%, 90%, 100% { opacity: 1; }
  95% { opacity: 0.3; }
}

/* 3. 浮动动画 - 所有状态轻微浮动 */
@keyframes float {
  0%, 100% { transform: translateY(0); }
  50% { transform: translateY(-2px); }
}

/* 4. 脉冲动画 - thinking 状态 */
@keyframes pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.7; }
}

/* 5. 抖动动画 - shocked 状态 */
@keyframes shake {
  0%, 100% { transform: translateX(0); }
  25% { transform: translateX(-2px); }
  75% { transform: translateX(2px); }
}

/* 6. 弹跳动画 - excited 状态 */
@keyframes bounce {
  0%, 100% { transform: translateY(0); }
  50% { transform: translateY(-4px); }
}
```

### 3.2 帧动画引擎

表情的帧切换不使用 CSS `@keyframes`（因为文本内容变化），而是使用 JS 定时器驱动：

```typescript
interface ExpressionFrame {
  text: string;        // 帧文本
  duration: number;    // 该帧持续时间（ms）
}

interface ExpressionDefinition {
  id: string;
  frames: ExpressionFrame[];
  loop: boolean;       // 是否循环
  animation: string;   // 附加 CSS 动画类名
}
```

### 3.3 完整表情数据定义

```typescript
const EXPRESSIONS: Record<string, ExpressionDefinition> = {
  // ===== 系统状态 =====
  idle: {
    id: 'idle',
    frames: [
      { text: '( •ᴗ• )', duration: 1200 },
      { text: '( •‿• )', duration: 800 },
      { text: '( -ᴗ• )', duration: 300 },   // 眨眼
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
```

---

## 四、Agent 工具设计

### 4.1 工具定义

在 `electron/agent-tools.ts` 中新增 `express_emotion` 工具：

```typescript
const expressEmotionTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'express_emotion',
      description: `表达当前情绪状态，在侧边栏显示对应的颜文字表情。可用于增强交互的拟人感和情感表达。
可用情绪类型：
- happy: 开心、满意、愉快时使用
- excited: 兴奋、激动、期待时使用
- confident: 自信、确定、胸有成竹时使用
- confused: 疑惑、不解、困惑时使用
- embarrassed: 尴尬、不好意思、出错时使用
- sad: 忧伤、遗憾、抱歉时使用
- angry: 严肃、不满时使用（注意：应表达为严肃而非攻击性）
- serious: 认真、严谨时使用
- shocked: 震惊、意外、惊讶时使用
- sleepy: 困倦、慵懒时使用

使用建议：
1. 当成功完成用户任务时，可以表达 happy
2. 当找到令人兴奋的信息时，可以表达 excited
3. 当对答案很确定时，可以表达 confident
4. 当遇到无法理解的问题时，可以表达 confused
5. 当犯错或无法满足用户需求时，可以表达 embarrassed
6. 当传达坏消息时，可以表达 sad
7. 当需要强调重要性或表达不满时，可以表达 serious
8. 当遇到意外情况时，可以表达 shocked
不要过度使用，仅在情绪表达能增强交互体验时调用。`,
      parameters: {
        type: 'object',
        properties: {
          emotion: {
            type: 'string',
            enum: [
              'happy', 'excited', 'confident', 'confused',
              'embarrassed', 'sad', 'angry', 'serious',
              'shocked', 'sleepy'
            ],
            description: '要表达的情绪类型',
          },
          reason: {
            type: 'string',
            description: '表达该情绪的简短原因（可选，用于调试日志）',
          },
        },
        required: ['emotion'],
      },
    },
  },
  execute: async (args, _db) => {
    const validEmotions = [
      'happy', 'excited', 'confident', 'confused',
      'embarrassed', 'sad', 'angry', 'serious',
      'shocked', 'sleepy'
    ];

    if (!validEmotions.includes(args.emotion)) {
      return `未知的情绪类型: ${args.emotion}。可用类型: ${validEmotions.join(', ')}`;
    }

    // 通过 IPC 通知渲染进程更新表情
    // 这里返回一个特殊标记，由 Agent Loop 拦截并发送 IPC 事件
    return `__EMOTION__:${args.emotion}`;
  },
};
```

### 4.2 Agent Loop 修改

在 `electron/llm.ts` 的 `runAgentLoop` 方法中，拦截工具返回值中的情绪标记：

```typescript
// 在工具执行结果处理部分，添加情绪检测
if (result.startsWith('__EMOTION__:')) {
  const emotion = result.replace('__EMOTION__:', '');
  // 通过 IPC 通知渲染进程
  sender.send('emotion-update', { emotion, timestamp: Date.now() });
  // 返回给 LLM 的结果仍为正常文本
  result = `已表达情绪: ${emotion}`;
}
```

### 4.3 工具注册

将 `expressEmotionTool` 添加到 `agentTools` 导出数组：

```typescript
export const agentTools: AgentTool[] = [
  currentTimeTool,
  openCurrentNoteTool,
  updateCurrentNoteTool,
  createNewNoteTool,
  searchNoteTool,
  openNoteTool,
  searchKnowledgeBaseTool,
  getKnowledgeNoteTool,
  listKnowledgeFoldersTool,
  expressEmotionTool,  // 新增
];
```

---

## 五、IPC 通信设计

### 5.1 新增 IPC 通道

| 通道名 | 方向 | 数据格式 | 说明 |
|--------|------|----------|------|
| `emotion-update` | Main → Renderer | `{ emotion: string, timestamp: number }` | Agent 触发情绪更新 |
| `system-state-update` | Main → Renderer | `{ state: string, timestamp: number }` | 系统状态变更通知 |

### 5.2 preload.ts 新增

```typescript
// 在 electron 对象中新增
emotion: {
  onEmotionUpdate: (callback: (data: { emotion: string; timestamp: number }) => void) =>
    ipcRenderer.on('emotion-update', (_event, data) => callback(data)),
  onSystemStateUpdate: (callback: (data: { state: string; timestamp: number }) => void) =>
    ipcRenderer.on('system-state-update', (_event, data) => callback(data)),
  removeListener: (channel: string) => ipcRenderer.removeAllListeners(channel),
},
```

### 5.3 系统状态自动触发

在 `llm.ts` 的 Agent Loop 关键节点发送系统状态：

```typescript
// 思考阶段
sender.send('system-state-update', { state: 'thinking', timestamp: Date.now() });

// 输出阶段（流式输出开始时）
sender.send('system-state-update', { state: 'speaking', timestamp: Date.now() });

// 完成阶段（llm-done 发送前）
sender.send('system-state-update', { state: 'idle', timestamp: Date.now() });
```

---

## 六、前端组件设计

### 6.1 表情状态 Store

新建 `src/store/expression.ts`，集中管理表情状态：

```typescript
import { ref, computed } from 'vue';

// 系统状态类型
type SystemState = 'idle' | 'thinking' | 'speaking' | 'listening' | 'loading' | 'sleeping';

// 情绪状态类型
type EmotionState = 'happy' | 'excited' | 'confident' | 'confused' |
  'embarrassed' | 'sad' | 'angry' | 'serious' | 'shocked' | 'sleepy' | null;

// 当前系统状态
const systemState = ref<SystemState>('idle');

// 当前情绪状态（带超时自动清除）
const currentEmotion = ref<EmotionState>(null);
const emotionTimer = ref<ReturnType<typeof setTimeout> | null>(null);

// 情绪持续时间（ms）
const EMOTION_DURATION = 5000;

export function useExpressionStore() {
  // 最终显示的表情 ID
  const activeExpression = computed(() => {
    // 情绪优先，但需要与系统状态组合
    if (currentEmotion.value) {
      // 特殊组合映射
      if (currentEmotion.value === 'sleepy') return 'sleepy_emotion';
      return currentEmotion.value;
    }
    return systemState.value;
  });

  // 更新系统状态
  function setSystemState(state: SystemState) {
    systemState.value = state;
  }

  // 更新情绪状态（带自动超时恢复）
  function setEmotion(emotion: EmotionState) {
    // 清除旧计时器
    if (emotionTimer.value) {
      clearTimeout(emotionTimer.value);
    }

    currentEmotion.value = emotion;

    // 自动恢复
    if (emotion) {
      emotionTimer.value = setTimeout(() => {
        currentEmotion.value = null;
        emotionTimer.value = null;
      }, EMOTION_DURATION);
    }
  }

  // 重置为空闲
  function resetToIdle() {
    systemState.value = 'idle';
  }

  return {
    systemState: computed(() => systemState.value),
    currentEmotion: computed(() => currentEmotion.value),
    activeExpression,
    setSystemState,
    setEmotion,
    resetToIdle,
  };
}
```

### 6.2 Sidebar.vue 改造

将 brand 区域替换为表情显示组件：

```vue
<template>
  <aside class="left-rail" :class="{ expanded: expanded }">
    <!-- 表情反馈区域 -->
    <div class="expression-area" :class="expressionAnimation">
      <span class="expression-text">{{ currentFrame }}</span>
    </div>

    <!-- 其余菜单项不变 -->
    <div class="rail-group">
      <!-- ... -->
    </div>
  </aside>
</template>
```

**关键样式**：

```css
.expression-area {
  width: 52px;
  height: 52px;
  border-radius: 16px;
  background: rgba(255, 255, 255, 0.04);
  display: flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 28px;
  transition: all 0.3s ease;
  overflow: hidden;
  cursor: default;
  user-select: none;
}

.left-rail.expanded .expression-area {
  width: 100%;
  height: 56px;
}

.expression-text {
  font-family: 'JetBrains Mono', 'Maple Mono', 'Noto Sans', monospace;
  font-size: 13px;
  white-space: nowrap;
  color: var(--accent);
  letter-spacing: 0.5px;
  transition: opacity 0.15s ease;
}

/* 动画类 */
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
```

### 6.3 帧动画驱动逻辑

在 Sidebar.vue 的 `<script setup>` 中：

```typescript
import { ref, computed, watch, onMounted, onUnmounted } from 'vue';
import { useExpressionStore } from '../store/expression';

const expressionStore = useExpressionStore();

// 当前帧文本
const currentFrame = ref('( •ᴗ• )');
// 当前动画类名
const expressionAnimation = ref('anim-breathe');
// 帧定时器
let frameTimer: ReturnType<typeof setInterval> | null = null;
// 当前帧索引
let frameIndex = 0;

// 表情数据（同第三章定义）
const EXPRESSIONS = { /* ... */ };

// 驱动帧动画
function startFrameAnimation(expressionId: string) {
  stopFrameAnimation();

  const expr = EXPRESSIONS[expressionId];
  if (!expr) return;

  frameIndex = 0;
  expressionAnimation.value = `anim-${expr.animation}`;

  function showNextFrame() {
    const expr = EXPRESSIONS[expressionId];
    if (!expr || frameIndex >= expr.frames.length) {
      if (expr && expr.loop) {
        frameIndex = 0;
      } else {
        stopFrameAnimation();
        return;
      }
    }
    currentFrame.value = expr.frames[frameIndex].text;
    const duration = expr.frames[frameIndex].duration;
    frameIndex++;
    frameTimer = setTimeout(showNextFrame, duration);
  }

  showNextFrame();
}

function stopFrameAnimation() {
  if (frameTimer) {
    clearTimeout(frameTimer);
    frameTimer = null;
  }
}

// 监听表情变化
watch(() => expressionStore.activeExpression.value, (newExpr) => {
  startFrameAnimation(newExpr);
});

// 监听 IPC 事件
onMounted(() => {
  // 系统状态更新
  window.electron.emotion.onSystemStateUpdate((data) => {
    expressionStore.setSystemState(data.state as any);
  });

  // 情绪更新
  window.electron.emotion.onEmotionUpdate((data) => {
    expressionStore.setEmotion(data.emotion as any);
  });

  // 初始状态
  startFrameAnimation('idle');
});

onUnmounted(() => {
  stopFrameAnimation();
  window.electron.emotion.removeListener('emotion-update');
  window.electron.emotion.removeListener('system-state-update');
});
```

---

## 七、系统状态自动触发时序

```
用户发送消息
    │
    ▼
┌──────────────────────┐
│ setLoading(true)     │
│ → system-state:      │
│   thinking           │  ← 表情切换为 ( •⤙• ) ...
└──────────┬───────────┘
           │
           ▼
┌──────────────────────┐
│ Agent Loop 开始      │
│ → agent-status:      │
│   thinking (step N)  │  ← 表情保持 thinking
└──────────┬───────────┘
           │
           ▼
┌──────────────────────┐
│ 工具调用             │
│ → agent-status:      │
│   tool_call          │  ← 表情保持 thinking
│                      │
│ 若工具为             │
│ express_emotion:     │
│ → emotion-update     │  ← 表情切换为情绪表情
└──────────┬───────────┘
           │
           ▼
┌──────────────────────┐
│ 开始流式输出         │
│ → system-state:      │
│   speaking           │  ← 表情切换为 ( •ω• ) 嘴型切换
│ → llm-chunk          │
└──────────┬───────────┘
           │
           ▼
┌──────────────────────┐
│ 输出完成             │
│ → system-state:      │
│   idle               │  ← 表情恢复 ( •ᴗ• ) 呼吸
│ → llm-done           │
│ → setLoading(false)  │
└──────────────────────┘
```

---

## 八、Sleeping 状态自动触发

长时间无交互时自动进入 sleeping 状态：

```typescript
// 在 expression store 中
const SLEEP_TIMEOUT = 5 * 60 * 1000; // 5 分钟无交互
let sleepTimer: ReturnType<typeof setTimeout> | null = null;

function resetSleepTimer() {
  if (sleepTimer) clearTimeout(sleepTimer);
  sleepTimer = setTimeout(() => {
    if (systemState.value === 'idle') {
      systemState.value = 'sleeping';
    }
  }, SLEEP_TIMEOUT);
}

// 任何用户交互（鼠标移动、点击等）唤醒
function wakeUp() {
  if (systemState.value === 'sleeping') {
    systemState.value = 'idle';
  }
  resetSleepTimer();
}
```

---

## 九、vite-env.d.ts 类型补充

```typescript
// 在现有 Window.electron 接口中新增
emotion: {
  onEmotionUpdate: (callback: (data: { emotion: string; timestamp: number }) => void) => void;
  onSystemStateUpdate: (callback: (data: { state: string; timestamp: number }) => void) => void;
  removeListener: (channel: string) => void;
};
```

---

## 十、文件修改清单

| 文件 | 修改类型 | 说明 |
|------|----------|------|
| `electron/agent-tools.ts` | 新增 | 添加 `expressEmotionTool` 工具定义与实现 |
| `electron/llm.ts` | 修改 | Agent Loop 中拦截情绪标记，发送 `emotion-update` 和 `system-state-update` IPC 事件 |
| `electron/preload.ts` | 修改 | 新增 `emotion` 命名空间下的 IPC 桥接方法 |
| `src/store/expression.ts` | 新建 | 表情状态管理 Store |
| `src/components/Sidebar.vue` | 修改 | brand 区域替换为表情显示，集成帧动画引擎和 IPC 监听 |
| `src/vite-env.d.ts` | 修改 | 新增 `emotion` 类型声明 |

---

## 十一、设计原则总结

1. **极简颜文字风格**：统一使用 `( •ᴗ• )` 系列极简风格，宽度接近、中心对称，动画切换不跳
2. **双层解耦**：系统状态与情绪状态独立管理，可自由组合
3. **情绪自动消退**：Agent 触发的情绪表情 5 秒后自动恢复为系统状态，避免卡在情绪表情
4. **系统状态自动驱动**：thinking/speaking/idle 由聊天流程自动触发，无需 Agent 手动控制
5. **Agent 主动表达**：情绪表情作为工具暴露给 Agent，LLM 可根据上下文自主决定是否表达情绪
6. **CSS 微动画**：呼吸、浮动、脉冲等微动画通过 CSS 实现，帧切换通过 JS 定时器驱动
7. **字体兼容**：使用 JetBrains Mono / Maple Mono 等支持 Unicode 的等宽字体
