# KIKO 表情反馈系统设计方案

> **文档状态**：已与当前实现同步（2026-12-07）。
> 本文以 `src/store/expression.ts`、`src/components/Sidebar.vue`、`electron/agent-tools.ts`、`electron/llm.ts`、`electron/preload.ts` 为准；如文档与代码不一致，以代码为准。
>
> 与旧版的主要差异：
> - 旧版「系统状态帧 + 情绪修饰叠加」已废弃，现为**三层优先级**：自定义表情 > 情绪 > 系统状态；
> - 新增 `custom_text` 自定义表情模式（Emoji / 颜文字）；
> - 非循环表情播完后**保持最后一帧**，不再提前回落到系统状态；
> - `loading` / `listening` 目前只定义、未接入自动触发。

## 一、系统总览

### 1.1 设计目标

侧边栏顶部的表情铭牌（收缩态 56×56，展开态通栏 44px 高）承担三件事：

- **系统状态可视化**：根据 AI 当前行为（空闲、思考、输出等）自动切换表情；
- **情绪反馈能力**：Agent 通过 `express_emotion` 工具主动表达情绪；
- **有限度的自定义表达**：预设不足以覆盖时，允许 Agent 提交一段短文本表情（Emoji 或颜文字）。

所有表情都带 CSS 微动画；多帧表情由 JS 定时器驱动。

### 1.2 三层状态与优先级

```
┌──────────────────────────────────────────────┐
│                表情反馈系统                    │
├────────────────┬─────────────────┬───────────┤
│ 系统状态层       │ 情绪状态层        │ 自定义层   │
│ System          │ Emotion         │ Custom    │
│                │                 │           │
│ · idle         │ · happy         │ · 任意短文本 │
│ · thinking     │ · excited       │   (≤20)   │
│ · speaking     │ · confident     │ · 动画可选  │
│ · listening*   │ · confused      │ · 时长可调  │
│ · loading*     │ · embarrassed   │           │
│ · sleeping     │ · sad           │           │
│                │ · angry         │           │
│ 聊天流程自动触发 │ · serious       │ Agent 工具  │
│                │ · shocked       │ 触发       │
│                │ · sleepy        │           │
│                │ Agent 工具触发    │           │
└────────────────┴─────────────────┴───────────┘
* listening / loading 为预留状态，当前没有自动发送方。
```

**优先级规则**（`activeExpression`）：

1. 存在自定义表情 → 显示 `__custom__`；
2. 否则存在情绪 → 显示情绪表情（`sleepy` 映射为 `sleepy_emotion`，避免与系统 `sleeping` 混淆）；
3. 否则显示系统状态。

情绪与自定义表情**互斥**：

- `setEmotion()` 会清除自定义表情；
- `setCustomExpression()` 会先 `setEmotion(null)`，再设置自定义表情；
- 两者都有独立的自动消退计时器，到期后回落到系统状态。

表情之间**不做帧叠加**：不会出现「thinking 的 `...` 后缀 + confused 的脸」这种组合；系统状态只在没有情绪/自定义时显示。

---

## 二、表情定义

### 2.1 系统状态表情（自动触发）

| 状态 | 标识 | 帧序列（时长 ms） | 循环 | 动画 | 触发时机 |
|------|------|------------------|------|------|----------|
| 空闲 | `idle` | `( •ᴗ• )` 1200 → `( •‿• )` 800 → `( -ᴗ• )` 300 → `( •ᴗ• )` 1200 | 是 | breathe | 无任务 / 完成后恢复 |
| 思考 | `thinking` | `( •⤙• )` 400 → `( •⤙• ) .` 300 → `( •⤙• ) ..` 300 → `( •⤙• ) ...` 400 | 是 | pulse | 发起 LLM 请求前、每个 Agent 步骤开始 |
| 回应 | `speaking` | `( •ᴗ• )` 200 → `( •ω• )` 200 → `( •□• )` 150 → `( •ω• )` 200 | 是 | float | 流式输出开始、最终内容播放 |
| 倾听 | `listening` | `( •◡• )♪` 1500 → `( •ᴗ• )？` 800 | 是 | float | **预留**，暂无发送方 |
| 载入 | `loading` | `( •_• ) ⟳` 600 → `( •_• ) ◌` 600 | 是 | pulse | **预留**，暂无发送方 |
| 休眠 | `sleeping` | `(－_－) zzZ` 3000 → `( u ω u )` 2000 | 是 | breathe | 客户端 idle 满 5 分钟 |

系统状态由主进程在聊天流程中通过 `system-state-update` 推送；`sleeping` 完全由渲染端计时器触发，主进程不感知。

### 2.2 情绪状态表情（Agent 工具触发）

| 情绪 | 标识 | 表情 | 帧时长 | 实际显示 | 动画 | 语义 |
|------|------|------|--------|----------|------|------|
| 高兴 | `happy` | `( ≧ᴗ≦ )` | 5000 | 5s | bounce | 开心 / 满意 |
| 兴奋 | `excited` | `( ✧ᴗ✧ )` | 5000 | 5s | bounce | 兴奋 / 期待 |
| 自信 | `confident` | `( •̀ᴗ•́ )و` | 5000 | 5s | float | 自信 / 确定 |
| 困惑 | `confused` | `( •-• )?` | 5000 | 5s | shake | 疑惑 / 不解 |
| 尴尬 | `embarrassed` | `( ˶•▿•˶ )` | 5000 | 5s | shake | 尴尬 / 出错 |
| 失落 | `sad` | `( ;ᴗ; )` | 5000 | 5s | breathe | 忧伤 / 遗憾 |
| 生气 | `angry` | `( •̀_•́ )` | 5000 | 5s | shake | 不满 / 不高兴（克制，不攻击） |
| 认真 | `serious` | `( •̀ - •́ )` | 5000 | 5s | pulse | 认真 / 郑重（不含不满） |
| 惊讶 | `shocked` | `( °o° )` | 3000 | 5s（帧播完后保持） | shake | 震惊 / 意外 |
| 困倦 | `sleepy` → `sleepy_emotion` | `( u ω u )` | 5000 | 5s | breathe | 困倦 / 慵懒 |

**情绪统一时长**：`EMOTION_DURATION = 5000ms`，到点由 store 清除情绪并回落到系统状态。

**`shocked` 的特殊处理**：单帧只有 3000ms，但情绪状态持续 5000ms。帧引擎在非循环表情播完时**保持最后一帧**，不会提前切回 `idle`；因此第 3–5s 仍显示 `( °o° )`，不会再出现「脸已回 idle、铭牌仍写惊讶」的错位。

**`angry` 与 `serious` 的边界**：

- `angry` 表达的是「不高兴 / 不满」，但保持克制、不表现攻击性；
- `serious` 表达「认真、严谨、郑重」，不含不满情绪；
- 两者不要混用：需要强调重要性时用 `serious`，需要表达不满时用 `angry`。

### 2.3 回落与休眠

- 情绪 / 自定义表情到期 → `activeExpression` 变为系统状态 → watch 触发系统状态帧动画；
- 系统状态变化（`setSystemState`）会重置休眠计时器；
- 只有 `systemState === 'idle'` 时，5 分钟计时器才会把状态切为 `sleeping`；
- 鼠标移动、点击、键盘按下都会 `wakeUp()`：`sleeping → idle` 并重置计时器。

---

## 三、动画系统设计

### 3.1 五种 CSS 微动画

动画类作用在 `.expression-text` 上，不在铭牌容器上。

| 类名 | Keyframes | 时长 | 循环 | 使用场景 |
|------|-----------|------|------|----------|
| `anim-breathe` | `scale(1) → 1.03 → 1` | 3s | 是 | idle、sleeping、sad、sleepy |
| `anim-pulse` | `opacity 1 → 0.7 → 1` | 1.5s | 是 | thinking、loading、serious |
| `anim-float` | `translateY(0 → -2px → 0)` | 2.5s | 是 | speaking、listening、confident |
| `anim-shake` | `translateX(0 → -2px → 2px → 0)` | 0.4s | 否（一次） | confused、embarrassed、angry、shocked |
| `anim-bounce` | `translateY(0 → -4px → 0)` | 0.6s | 否（一次） | happy、excited |

`bounce` / `shake` 是一次性动画：播放完毕后表情保持静止，直到下一次表情切换。

### 3.2 帧动画引擎

多帧文本无法用 CSS keyframes 驱动，使用 `setTimeout` 串联：

```typescript
function showNextFrame() {
  const currentExpr = EXPRESSIONS[expressionId];
  if (!currentExpr || frameIndex >= currentExpr.frames.length) {
    if (currentExpr && currentExpr.loop) {
      frameIndex = 0;
    } else {
      // 非循环表情：保持最后一帧，等 store 到期把 activeExpression 切回系统状态，
      // 再由 watch 启动系统动画。避免帧时长短于情绪时长时提前回落。
      return;
    }
  }

  const frame = currentExpr.frames[frameIndex];
  currentFrame.value = frame.text;
  frameIndex++;
  frameTimer = setTimeout(showNextFrame, frame.duration);
}
```

关键点：

- 每次切换表情先 `stopFrameAnimation()` 清掉旧定时器，避免两条帧链并行；
- `watch(activeExpression)` 是唯一的帧动画入口；
- 自定义表情不走帧引擎：直接设置文本与动画类，到期由 store 清空。

### 3.3 表情数据总表

完整定义在 `src/store/expression.ts` 的 `EXPRESSIONS` 中，结构为：

```typescript
interface ExpressionFrame {
  text: string;      // 帧文本
  duration: number;  // 该帧持续 ms
}

interface ExpressionDefinition {
  id: string;
  frames: ExpressionFrame[];
  loop: boolean;     // 系统状态循环；情绪单帧不循环
  animation: string; // breathe / pulse / float / shake / bounce
}
```

情绪部分统一为单帧、`loop: false`、时长 5000ms（`shocked` 为 3000ms）；系统状态为循环帧。新增表情时只需在 `EXPRESSIONS` 中补定义，并在需要时同步 `emotion` 枚举与工具文案。

---

## 四、Agent 工具设计

### 4.1 `express_emotion` 工具

位于 `electron/agent-tools.ts`。支持两种表达方式，**同时提供时以 `custom_text` 为准**。

#### 参数

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `emotion` | string（10 种枚举） | 否 | 预设情绪，与 `custom_text` 二选一 |
| `custom_text` | string | 否 | 自定义表情文本，UTF-16 长度 ≤ 20；超长直接报错，不做截断（避免切坏 Emoji ZWJ 序列） |
| `animation` | string（5 种枚举） | 否 | 仅自定义模式生效；默认 `bounce` |
| `duration` | number | 否 | 仅自定义模式生效；1000–15000ms，默认 5000，超界钳制 |
| `reason` | string | 否 | 预留调试字段，当前 `execute` 未消费 |

预设情绪枚举：`happy / excited / confident / confused / embarrassed / sad / angry / serious / shocked / sleepy`。
动画枚举：`bounce / shake / float / pulse / breathe`。

#### 工具描述（模型可见文案）

```text
表达当前情绪状态，在侧边栏显示对应的颜文字表情。可用于增强交互的拟人感和情感表达。
有两种表达方式（emotion 与 custom_text 二选一，同时提供时以 custom_text 为准）：
1. 预设情绪：通过 emotion 参数指定预设类型，映射到固定颜文字
2. 自定义表情：通过 custom_text 参数直接指定表情文本（Emoji 或颜文字，如 "🎉"、"( ˶ˆᗜˆ˵ )"），适合预设类型无法覆盖的细腻情感

可用预设情绪类型：
- happy: 开心、满意、愉快时使用
- excited: 兴奋、激动、期待时使用
- confident: 自信、确定、胸有成竹时使用
- confused: 疑惑、不解、困惑时使用
- embarrassed: 尴尬、不好意思、出错时使用
- sad: 忧伤、遗憾、抱歉时使用
- angry: 生气、不满时使用（克制表达，不表现攻击性，更接近「不高兴」而非「发火」）
- serious: 认真、严谨、郑重时使用（不含不满情绪）
- shocked: 震惊、意外、惊讶时使用
- sleepy: 困倦、慵懒时使用

使用建议：
1. 当成功完成用户任务时，可以表达 happy
2. 当找到令人兴奋的信息时，可以表达 excited
3. 当对答案很确定时，可以表达 confident
4. 当遇到无法理解的问题时，可以表达 confused
5. 当犯错或无法满足用户需求时，可以表达 embarrassed
6. 当传达坏消息时，可以表达 sad
7. 当需要强调重要性、表达郑重态度时，可以表达 serious
8. 当需要克制地表达不满或「不高兴」时，可以表达 angry
9. 当遇到意外情况时，可以表达 shocked
10. 当用户显得疲惫、话题收尾或气氛慵懒时，可以表达 sleepy
11. 当预设情绪不足以表达时（如庆祝、无奈、得意等），使用 custom_text 自定义表情
不要过度使用，仅在情绪表达能增强交互体验时调用。
```

### 4.2 返回值与 Agent Loop 拦截

工具本身不直接发 IPC，而是返回特殊标记，由 `electron/llm.ts` 的 Agent Loop 拦截：

| 模式 | 工具返回值 | LLM 侧处理 |
|------|-----------|------------|
| 预设情绪 | `__EMOTION__:happy` | 校验后发送 `emotion-update { emotion }`，工具结果替换为「已表达情绪: happy」 |
| 自定义表情 | `__EMOTION_CUSTOM__:{"text":"🎉","animation":"bounce","duration":5000}` | JSON 解析并校验 `text` 非空后发送 `emotion-update { customText, animation, duration }`，工具结果替换为「已表达自定义表情: 🎉」 |

异常处理：

- 预设情绪不在枚举内 → 返回带可用类型的错误文本，由模型重试；
- 自定义文本超长 → 返回「文本过长」错误，不截断；
- 自定义标记 JSON 解析失败或 `text` 为空 → 记录错误，工具结果告知模型「表达式未显示」。

动画与时长属于低风险参数：非法动画回退 `bounce`，越界时长钳制到边界，不浪费一轮工具调用。

### 4.3 工具注册

`expressEmotionTool` 统一加入 `electron/agent-tools.ts` 文件末尾导出的 `agentTools: AgentTool[]` 数组，由 Agent Loop 从该数组取工具列表，无需在别处重复声明。

---

## 五、IPC 通信设计

### 5.1 通道

| 通道名 | 方向 | 数据格式 | 说明 |
|--------|------|----------|------|
| `emotion-update` | Main → Renderer | `{ emotion?, customText?, animation?, duration?, timestamp }` | 预设情绪与自定义表情共用；渲染端按字段 presence 区分，`customText` 优先 |
| `system-state-update` | Main → Renderer | `{ state, timestamp }` | 系统状态变更 |

### 5.2 preload 桥接

```typescript
emotion: {
  onEmotionUpdate: (callback: (data: {
    emotion?: string;
    customText?: string;
    animation?: string;
    duration?: number;
    timestamp: number;
  }) => void) => ipcRenderer.on('emotion-update', (_event, data) => callback(data)),

  onSystemStateUpdate: (callback: (data: { state: string; timestamp: number }) => void) =>
    ipcRenderer.on('system-state-update', (_event, data) => callback(data)),

  removeListener: (channel: string) => ipcRenderer.removeAllListeners(channel),
},
```

### 5.3 系统状态发送点

`electron/llm.ts` 中的主要发送点：

| 状态 | 发送时机 |
|------|----------|
| `thinking` | 非 Agent 模式发起请求前；Agent 模式每个步骤开始前 |
| `speaking` | 普通模式流开始；Agent 模式最终内容播放前 |
| `idle` | 正常完成、中断、错误、无工具调用提前结束等路径 |

`loading` / `listening` 仅在前端类型与表情表中定义，当前没有自动发送方；`sleeping` 由渲染端计时器触发。

---

## 六、前端组件设计

### 6.1 表情状态 Store（`src/store/expression.ts`）

模块级单例状态（跨组件共享）：

```typescript
const systemState = ref<SystemState>('idle');
const currentEmotion = ref<EmotionState>(null);
const customExpression = ref<CustomExpression | null>(null);
```

核心规则：

```typescript
const activeExpression = computed(() => {
  if (customExpression.value) return CUSTOM_EXPRESSION_ID; // '__custom__'
  if (currentEmotion.value) {
    if (currentEmotion.value === 'sleepy') return 'sleepy_emotion';
    return currentEmotion.value;
  }
  return systemState.value;
});
```

| 方法 | 行为 |
|------|------|
| `setSystemState(state)` | 更新系统状态并重置休眠计时器 |
| `setEmotion(emotion)` | 清情绪计时器、清自定义表情、设置情绪；非 null 时启动 5s 消退计时器 |
| `setCustomExpression(text, animation?, duration?)` | 空文本忽略；动画白名单校验（非法回退 bounce）；时长钳制 1000–15000ms（默认 5000）；先清情绪再设置自定义计时器 |
| `resetToIdle()` | 回到 idle 并重置休眠计时器 |
| `wakeUp()` | sleeping → idle，重置休眠计时器 |

常量：

- `EMOTION_DURATION = 5000ms`
- `SLEEP_TIMEOUT = 5 * 60 * 1000`
- `MIN_CUSTOM_DURATION = 1000` / `MAX_CUSTOM_DURATION = 15000` / `DEFAULT_CUSTOM_DURATION = 5000`
- 自定义动画白名单：`bounce / shake / float / pulse / breathe`

### 6.2 侧边栏铭牌（`src/components/Sidebar.vue`）

| 项目 | 收缩态 | 展开态 |
|------|--------|--------|
| 铭牌尺寸 | 56 × 56px | 通栏宽 × 44px |
| 字号 | 11px mono | 13px mono |
| 字距 | 0.5px | 0.6px |
| 内容 | 脸（必要时只留脸核） | 完整帧 |

收缩态可读性处理：

1. 用 canvas 以 11px 等宽字体测量当前帧宽度；
2. 可用宽度上限 52px（56px 铭牌减去左右安全边）；
3. 放不下时先用正则 `/^\(\s*[^)]*\)/` 取「括号里的脸」，丢掉省略号 / 音符 / `zzZ` 后缀；
4. 仍放不下则按比例缩字号，下限 10px，同时把字距收为 0；
5. 仍溢出则交给 `overflow: hidden` 与省略号，完整文本保留在 `title` 中。

无障碍与调试信息：

- `aria-label`：`Agent 当前状态：<中文标签>`；
- `title`：`<中文标签> <当前帧>`；
- 状态中文映射见 `EXPRESSION_META`（空闲 / 思考中 / 回应中 / 倾听中 / 载入中 / 休眠 / 高兴 / 兴奋 / 自信 / 困惑 / 害羞 / 失落 / 生气 / 认真 / 惊讶 / 困倦 / 自定义表情）。

### 6.3 IPC 监听与自定义表情渲染

`Sidebar.vue` 挂载时：

```typescript
window.electron.emotion.onSystemStateUpdate((data) => {
  expressionStore.setSystemState(data.state as SystemState);
});

window.electron.emotion.onEmotionUpdate((data) => {
  if (data.customText) {
    expressionStore.setCustomExpression(data.customText, data.animation, data.duration);
  } else if (data.emotion) {
    expressionStore.setEmotion(data.emotion as EmotionState);
  }
});

startFrameAnimation('idle');
```

自定义表情的显示分支：

```typescript
if (newExpr === CUSTOM_EXPRESSION_ID) {
  stopFrameAnimation();
  const custom = expressionStore.customExpression.value;
  if (custom) {
    currentFrame.value = custom.text;
    expressionAnimation.value = `anim-${custom.animation}`;
  }
  return;
}
```

卸载时停止帧定时器并移除 `emotion-update` / `system-state-update` 监听，避免监听器泄漏。

---

## 七、运行时序

```
用户发送消息
    │
    ▼
system-state: thinking          ← ( •⤙• ) ...
    │
    ├── 工具调用 express_emotion
    │       └── emotion-update  → ( ≧ᴗ≦ ) 等，持续 5s
    │               （情绪优先级高于系统状态，thinking 被暂时盖住）
    ▼
system-state: speaking          ← 若情绪仍在 5s 内，继续显示情绪；
    │                              情绪消退后才显示 ( •ω• ) 嘴型
    ▼
system-state: idle              ← 情绪/自定义均已消退时恢复 ( •ᴗ• )
```

注意：情绪**不会**与 speaking 的嘴型帧叠加，它只是暂时接管显示；5s 到期后自然回落到当时的系统状态。

---

## 八、Sleeping 状态

```typescript
const SLEEP_TIMEOUT = 5 * 60 * 1000;

function resetSleepTimer() {
  if (sleepTimer) clearTimeout(sleepTimer);
  sleepTimer = setTimeout(() => {
    if (systemState.value === 'idle') {
      systemState.value = 'sleeping';
    }
  }, SLEEP_TIMEOUT);
}

function wakeUp() {
  if (systemState.value === 'sleeping') {
    systemState.value = 'idle';
  }
  resetSleepTimer();
}
```

- 任何 `setSystemState()` 都会重置休眠计时器；
- Sidebar 在 `mousemove` / `click` / `keydown` 时调用 `wakeUp()`；
- 休眠只发生在 idle，思考/输出中不会被计时器打断。

---

## 九、类型声明

`src/vite-env.d.ts` 中 `Window.electron.emotion` 需与 preload 保持一致：

```typescript
emotion: {
  onEmotionUpdate: (callback: (data: {
    emotion?: string;
    customText?: string;
    animation?: string;
    duration?: number;
    timestamp: number;
  }) => void) => void;
  onSystemStateUpdate: (callback: (data: { state: string; timestamp: number }) => void) => void;
  removeListener: (channel: string) => void;
};
```

---

## 十、文件清单

| 文件 | 职责 |
|------|------|
| `src/store/expression.ts` | 表情数据表、三层优先级、情绪 / 自定义 / 休眠计时器 |
| `src/components/Sidebar.vue` | 铭牌渲染、帧动画引擎、自适应测量、IPC 监听、唤醒交互 |
| `electron/agent-tools.ts` | `express_emotion` 工具定义、参数校验、特殊标记返回 |
| `electron/llm.ts` | 拦截情绪标记并发送 IPC；发送 `system-state-update` |
| `electron/preload.ts` | `emotion` 命名空间 IPC 桥接 |
| `src/vite-env.d.ts` | `Window.electron.emotion` 类型声明 |

---

## 十一、设计原则与已知边界

### 11.1 设计原则

1. **极简颜文字**：统一 `( •ᴗ• )` 系列，宽度接近、中心对称，切换不跳；
2. **三层优先级**：自定义 > 情绪 > 系统状态，互斥而不叠加；
3. **情绪自动消退**：预设情绪固定 5s；自定义表情 1–15s，默认 5s；
4. **系统状态自动驱动**：thinking / speaking / idle 由聊天流程触发，无需 Agent 手动控制；
5. **Agent 主动表达**：预设覆盖常见情绪，`custom_text` 作为细腻表达的逃生口，不无限扩充预设；
6. **动效克制**：只有脸在动，铭牌静止；bounce / shake 一次性，其余循环；
7. **小屏可读**：收缩态测量 + 去后缀 + 缩字号三级降级，完整文本保留在 title；
8. **输入护栏**：自定义文本长度、动画白名单、时长范围均在主进程与渲染端各校验一次。

### 11.2 已知边界

- `loading` / `listening` 目前是预留状态，没有自动触发方；
- 工具参数 `reason` 已声明但 `execute` 未消费；
- 自定义文本长度按 UTF-16 单元计数，不是字素簇；含 ZWJ 的复合 Emoji 会按多个单元计算；
- 表情动画暂未接入 `prefers-reduced-motion`；
- 动画白名单在主进程与渲染端各维护一份，新增动画时需同步两处；
- `sleeping` 只存在于渲染端，主进程不知道当前是否休眠。
