<template>
  <!--
    mini 待机窗口（P1 · 精修版）
    设计依据：docs/mini-window-redesign-prototype.html + docs/design-system.md 4.6「值守铭牌」
    两形态共用同一套状态与交互：
    - 外层 .mini-root 是含 16px 透明边距的视口（不挂 drag，专用于让内卡短模糊柔影自然衰减收尾）
    - 内层 .mini-shell 即可视卡片（pill 460×52 / 展开 96，card 300×152 / 展开 196），挂 drag 区
  -->
  <div class="mini-root" :class="[`form-${form}`, { expanded, busy }]">
    <!-- ========== FORM A：胶囊条 ========== -->
    <template v-if="form === 'pill'">
      <div class="mini-shell">
        <div class="pill-main">
          <!-- 内嵌点阵表情屏：固定 100px 宽 + 脸主体帧，宽度永不抖动；点击可展开输入 -->
          <button type="button" class="face-screen face-btn" title="点击展开对话输入" @click="toggleInput">
            <span class="face-glyph" :class="faceAnimClass">{{ faceGlyph }}</span>
          </button>

          <div class="feed">
            <div class="feed-top">
              <i class="led" :class="{ busy }"></i>
              <span class="state-word">{{ state.label }}</span>
              <span class="dots" :class="{ on: busy }"><i></i><i></i><i></i></span>
            </div>
            <div class="sub-line" :title="pillSubText">{{ pillSubText }}</div>
          </div>

          <button
            class="talk"
            type="button"
            :class="{ active: expanded }"
            :title="expanded ? '收起输入（Esc）' : '展开对话输入'"
            @click="toggleInput"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 9.4 9.4 0 0 1-3.6-.7L3 21l1.8-4.6A8.2 8.2 0 0 1 3.6 11.5 8.4 8.4 0 0 1 12 3.1a8.4 8.4 0 0 1 9 8.4z" />
            </svg>
          </button>
        </div>

        <!-- 输入行：44px 高，展开时外窗增高 44px；键位说明放 placeholder 与 title，不占行宽 -->
        <div v-if="expanded" class="input-row">
          <input
            ref="inputRef"
            v-model="draft"
            type="text"
            placeholder="说点什么，回车直接发送…（Esc 收起）"
            aria-label="对话输入"
            @keydown.enter.prevent="submit"
            @keydown.esc="closeInput"
          />
          <button class="send-btn" type="button" :disabled="!draft.trim()" @click="submit">发送</button>
        </div>
      </div>
    </template>

    <!-- ========== FORM B：状态卡 ========== -->
    <template v-else>
      <div class="mini-shell">
        <div class="card-head">
          <div class="face-screen"><span class="face-glyph" :class="faceAnimClass">{{ faceGlyph }}</span></div>
          <div class="head-text">
            <div class="head-line">
              <i class="led" :class="{ busy }"></i>
              <span class="state-word">{{ state.label }}</span>
              <span class="dots" :class="{ on: busy }"><i></i><i></i><i></i></span>
            </div>
            <div class="card-sub" :title="cardSubText">{{ cardSubText }}</div>
          </div>
          <button
            class="talk card-talk"
            type="button"
            :class="{ active: expanded }"
            :title="expanded ? '收起输入（Esc）' : '展开对话输入'"
            @click="toggleInput"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 9.4 9.4 0 0 1-3.6-.7L3 21l1.8-4.6A8.2 8.2 0 0 1 3.6 11.5 8.4 8.4 0 0 1 12 3.1a8.4 8.4 0 0 1 9 8.4z" />
            </svg>
          </button>
        </div>

        <div class="card-rows">
          <div class="row">
            <span class="row-key">心跳</span>
            <!-- 凹槽波形轨道：--chip-bg 底 + 1px 弱描边，恢复原型丢失的轨道层 -->
            <div class="pulse-well" :class="{ live: busy }">
              <svg class="pulse" viewBox="0 0 120 18" preserveAspectRatio="none" aria-hidden="true">
                <polyline
                  :points="pulsePoints"
                  vector-effect="non-scaling-stroke"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.4"
                />
              </svg>
            </div>
          </div>
          <div class="row">
            <span class="row-key">下次</span>
            <span class="row-main" :title="nextTaskText">{{ nextTaskText }}</span>
          </div>
        </div>

        <div v-if="expanded" class="input-row card-input">
          <input
            ref="inputRef"
            v-model="draft"
            type="text"
            placeholder="说点什么，回车发送…"
            aria-label="对话输入"
            @keydown.enter.prevent="submit"
            @keydown.esc="closeInput"
          />
          <button class="send-btn" type="button" :disabled="!draft.trim()" @click="submit">发送</button>
        </div>

        <!-- 台账页脚：只放真实派生数据（当前状态持续时长 + 最近任务时刻），不用撕线 -->
        <div class="card-foot">
          <span class="meta" title="进入当前状态后的持续时长">持续 <b>{{ elapsedText }}</b></span>
          <span class="meta" title="最近的启用定时任务触发时刻">NEXT {{ nextClockText }}</span>
        </div>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, nextTick, ref, watch } from 'vue'
// 与侧栏/对话区共用同一份颜文字数据，避免两处表情口径漂移
import { EXPRESSIONS, type SystemState as ExpressionState } from '../../store/expression'

/** 聚合状态：与 electron/agent-status-bus.ts 的 AgentState 保持一致 */
interface AgentState {
  activity: 'idle' | 'conversation' | 'heartbeat' | 'scheduler' | 'task'
  phase: string
  label: string
  detail: string
  since: number
  updatedAt: number
}

const query = new URLSearchParams(window.location.search)
const form = ref<'pill' | 'card'>(query.get('form') === 'card' ? 'card' : 'pill')
const expanded = ref(false)
const draft = ref('')
const inputRef = ref<HTMLInputElement | null>(null)

const state = ref<AgentState>({
  activity: 'idle',
  phase: 'idle',
  label: '待命中',
  detail: '',
  since: Date.now(),
  updatedAt: Date.now(),
})

/** 是否处于"正在干活"：驱动状态点呼吸、波形走笔、卡描边转 accent */
const busy = computed(() => state.value.activity !== 'idle')

/**
 * 表情帧
 *
 * 复用 store/expression.ts 的 EXPRESSIONS（纯常量，不依赖 Pinia），
 * 按 phase 选定义、再按每帧 duration 轮播，观感与主界面一致。
 */
const faceFrameIndex = ref(0)
let faceTimer: ReturnType<typeof setTimeout> | null = null

const expressionKey = computed<ExpressionState>(() => {
  const p = state.value.phase
  if (p === 'acting' || p === 'resting') return 'thinking'
  if (p === 'thinking' || p === 'speaking' || p === 'sleeping' || p === 'listening' || p === 'loading') {
    return p as ExpressionState
  }
  return 'idle'
})

const currentFrames = computed(() => {
  const def = EXPRESSIONS[expressionKey.value] || EXPRESSIONS.idle
  return def?.frames?.length ? def.frames : [{ text: '( •ᴗ• )', duration: 1000 }]
})

const face = computed(() => {
  const frames = currentFrames.value
  return frames[faceFrameIndex.value % frames.length]?.text || '( •ᴗ• )'
})

/**
 * 屏幕显示用的「脸主体」：只取括号部分（如 "( •⤙• ) ..." → "( •⤙• )"）。
 * 省略号/加载符号改由右侧三点节拍表达，避免长后缀顶破固定屏宽。
 */
const faceGlyph = computed(() => {
  const raw = face.value
  const m = /\([^)]*\)/.exec(raw)
  return m ? m[0] : raw
})

/** 表情动效类型与定义同步（breathe / pulse / float），只作用在屏内的脸上 */
const faceAnimClass = computed(() => {
  const def = EXPRESSIONS[expressionKey.value] || EXPRESSIONS.idle
  return `anim-${def?.animation || 'breathe'}`
})

/** 按当前帧时长链式调度下一帧；单帧定义直接停表 */
function scheduleFace() {
  if (faceTimer) clearTimeout(faceTimer)
  const frames = currentFrames.value
  if (frames.length <= 1) return
  const duration = frames[faceFrameIndex.value % frames.length]?.duration || 800
  faceTimer = setTimeout(() => {
    faceFrameIndex.value = (faceFrameIndex.value + 1) % frames.length
    scheduleFace()
  }, duration)
}

watch(expressionKey, () => {
  faceFrameIndex.value = 0
  scheduleFace()
})

/**
 * 心跳波形
 *
 * 订阅 heartbeat:wave-point 累积最近 48 个点后归一化到 120×18 视口；
 * 一个点都还没有时退回静态基线，避免窗口刚起来就画出一条空线。
 */
const DEFAULT_PULSE = '0,9 14,9 18,4 22,14 26,9 46,9 50,6 54,12 58,9 78,9 82,5 86,13 90,9 120,9'
const wavePoints = ref<number[]>([])
const pulsePoints = computed(() => {
  const pts = wavePoints.value
  if (pts.length < 2) return DEFAULT_PULSE
  const step = 120 / Math.max(pts.length - 1, 1)
  return pts
    .map((v, i) => `${(i * step).toFixed(1)},${(9 - Math.min(Math.max(v, 0), 1) * 7).toFixed(1)}`)
    .join(' ')
})

/** 下次定时任务：来自 scheduler:list-tasks 中最近一条启用任务 */
interface NextTask { title: string; next_run_at: string }
const nextTasks = ref<NextTask[]>([])
const nowTick = ref(Date.now())
let nowTimer: ReturnType<typeof setInterval> | null = null

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function formatRelative(iso: string): string {
  const target = new Date(iso).getTime()
  if (!Number.isFinite(target)) return ''
  const diff = target - nowTick.value
  if (diff <= 0) return '即将执行'
  const min = Math.round(diff / 60000)
  if (min < 60) return `${min} 分钟后`
  const hour = Math.round(min / 60)
  if (hour < 24) return `${hour} 小时后`
  return `${Math.round(hour / 24)} 天后`
}

/** 最近的启用任务：nextTaskText 与页脚 NEXT 时刻共用同一排序口径 */
const nearestTask = computed<NextTask | null>(() => {
  const list = nextTasks.value
  if (!list.length) return null
  return [...list].sort(
    (a, b) => new Date(a.next_run_at).getTime() - new Date(b.next_run_at).getTime()
  )[0] || null
})

const nextTaskText = computed(() => {
  const nearest = nearestTask.value
  if (!nearest) return '暂无计划任务'
  const when = formatRelative(nearest.next_run_at)
  return when ? `${when} · ${nearest.title}` : nearest.title
})

/** 页脚右侧 NEXT：最近任务本地 HH:mm 时刻；无任务或时间非法时显示占位 — */
const nextClockText = computed(() => {
  const nearest = nearestTask.value
  if (!nearest) return '—'
  const t = new Date(nearest.next_run_at).getTime()
  if (!Number.isFinite(t)) return '—'
  const d = new Date(t)
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
})

/** 页脚左侧持续时长：由真实 agent:state.since 计算，格式 mm:ss（超 1 小时为 hh:mm:ss） */
const elapsedText = computed(() => {
  const sec = Math.max(0, Math.floor((nowTick.value - state.value.since) / 1000))
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = sec % 60
  return h > 0 ? `${pad2(h)}:${pad2(m)}:${pad2(s)}` : `${pad2(m)}:${pad2(s)}`
})

/**
 * 胶囊副行文案：第一行已有 state.label，这里只补增量信息，不再 label · detail 重复拼接
 */
const pillSubText = computed(() => {
  const s = state.value
  if (s.detail && s.detail !== s.label) return s.detail
  if (s.activity === 'idle' && s.phase === 'idle') {
    return nextTasks.value.length ? nextTaskText.value : '随时叫我 · 点右侧直接说话'
  }
  if (s.phase === 'sleeping') return '后台低频值守 · 随时可唤醒'
  if (s.phase === 'thinking') return '正在理解上下文与手头线索…'
  if (s.phase === 'speaking') return '正在生成回复 · 点右侧进入完整对话'
  if (s.phase === 'acting') return '按预设节律自主执行中'
  return s.label
})

/** 状态卡头副行：下方已有「下次」行，此处不重复下次任务，优先给 detail 或场景短句 */
const cardSubText = computed(() => {
  const s = state.value
  if (s.detail && s.detail !== s.label) return s.detail
  if (s.phase === 'thinking') return '正在梳理上下文…'
  if (s.phase === 'speaking') return '正在组织回复…'
  if (s.phase === 'sleeping') return '低频值守 · 节律运行中'
  if (s.activity !== 'idle') return '后台作业进行中'
  return '桌面常驻 · 随时叫我'
})

/** 拉取启用中的定时任务（失败时保持"暂无计划任务"，不影响状态展示） */
async function loadNextTasks() {
  try {
    const rows = await window.electron?.scheduler?.listTasks()
    const list = Array.isArray(rows) ? rows : []
    nextTasks.value = list
      .filter((t: any) => t?.is_enabled === 1 || t?.is_enabled === true)
      .map((t: any) => ({
        title: String(t.title || '未命名任务'),
        next_run_at: String(t.next_run_at || ''),
      }))
  } catch (err) {
    console.warn('[Mini] 读取定时任务失败:', err)
  }
}

let offState: (() => void) | null = null
let offForm: (() => void) | null = null
let offExpanded: (() => void) | null = null
let offTheme: (() => void) | null = null

/**
 * 应用主题
 *
 * style.css 的深色令牌挂在 [data-theme="dark"] 上，
 * mini 是独立 webContents，必须自己给 documentElement 打标记。
 */
function applyTheme(theme: 'light' | 'dark') {
  document.documentElement.setAttribute('data-theme', theme)
}

/** 展开输入行：先等主进程把窗口撑开，再渲染输入行，避免内容已占位但窗口未长高的裁切抖动 */
async function toggleInput() {
  if (expanded.value) {
    closeInput()
    return
  }
  try {
    await window.electron?.mini?.setExpanded(true)
  } catch (err) {
    // 窗口增高失败不影响输入框可用性（最坏情况输入行被压缩）
    console.warn('[Mini] 展开窗口失败:', err)
  }
  expanded.value = true
  await nextTick()
  inputRef.value?.focus()
}

async function closeInput() {
  draft.value = ''
  // 先收起内容再缩窗口：内容立即消失，窗口缩小过程不会留下半截输入行
  expanded.value = false
  try {
    await window.electron?.mini?.setExpanded(false)
  } catch (err) {
    console.warn('[Mini] 收起窗口失败:', err)
  }
}

/** 发送：交给主进程切回完整窗口并注入输入框，由 ChatWindow 负责自动发送 */
async function submit() {
  const text = draft.value.trim()
  if (!text) return
  try {
    await closeInput()
    await window.electron?.mini?.sendToChat(text)
  } catch (err) {
    console.error('[Mini] 发送失败:', err)
  }
}

onMounted(async () => {
  try {
    // 主题：优先读持久化偏好（dev 下与主窗口同 origin 共享 localStorage），
    // 读不到再问主进程（打包后 file:// 可能不共享存储），最后才回落亮色
    let theme: 'light' | 'dark' = 'light'
    try {
      const stored = localStorage.getItem('kiko-theme')
      if (stored === 'dark' || stored === 'light') {
        theme = stored
      } else {
        const fromMain = await window.electron?.theme?.get()
        if (fromMain?.theme === 'dark') theme = 'dark'
      }
    } catch (err) {
      console.warn('[Mini] 读取主题失败，回落亮色:', err)
    }
    applyTheme(theme)
    offTheme = window.electron?.theme?.onChanged((data) => {
      if (data?.theme) applyTheme(data.theme)
    }) || null

    const initial = await window.electron?.agent?.getState()
    if (initial?.success && initial.data) state.value = initial.data
    offState = window.electron?.agent?.onState((data) => {
      if (data) state.value = data
    }) || null

    offForm = window.electron?.mini?.onFormChanged((data) => {
      if (data?.form) form.value = data.form
    }) || null

    offExpanded = window.electron?.mini?.onExpandedChanged((data) => {
      // 以主进程为准：用户点窗口外部收起时也要同步 UI
      if (typeof data?.expanded === 'boolean') expanded.value = data.expanded
    }) || null

    // 心跳波形：订阅真实数据点（preload 未提供单事件退订，卸载时统一 removeListeners）
    window.electron?.heartbeat?.onWavePoint((data: any) => {
      const value = Number(data?.value)
      if (!Number.isFinite(value)) return
      wavePoints.value = [...wavePoints.value, value].slice(-48)
    })

    // 下次任务与持续时长：1s 一跳更新 nowTick（仅驱动页脚两处文本与相对时间计算，开销极小）
    await loadNextTasks()
    nowTimer = setInterval(() => { nowTick.value = Date.now() }, 1000)

    // 任务执行后重新拉取列表，否则"下次"会一直停在已过期的时间上
    window.electron?.scheduler?.onTaskExecuted(() => { void loadNextTasks() })

    // 表情帧轮播随状态启动
    scheduleFace()
  } catch (err) {
    console.error('[Mini] 初始化状态订阅失败:', err)
  }
})

onBeforeUnmount(() => {
  // 常驻窗口卸载前必须退订，避免主进程继续向已销毁 webContents 发送
  offState?.()
  offForm?.()
  offExpanded?.()
  offTheme?.()
  if (nowTimer) clearInterval(nowTimer)
  if (faceTimer) clearTimeout(faceTimer)
  // 心跳事件在 preload 侧只有批量清理接口，mini 独立 webContents，清理安全
  window.electron?.heartbeat?.removeListeners?.()
  window.electron?.scheduler?.removeTaskExecutedListener?.()
})
</script>

<style scoped>
/* ============================================================
   视口与可视卡分层
   - html/body/#app 透明且撑满外窗
   - .mini-root 留 10px padding 作为阴影缓冲带（不挂 drag）
   - .mini-shell 才是可视卡，内部柔影在 10px 缓冲带内收尾，不被窗口硬切
   ============================================================ */
:global(html),
:global(body),
:global(#app) {
  height: 100%;
  margin: 0;
  background: transparent !important;
  overflow: hidden;
  cursor: default;
}

.mini-root {
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  padding: 16px;
  display: flex;
  flex-direction: column;
  background: transparent;
  color: var(--text);
  font-family: inherit;
  user-select: none;
  overflow: hidden;
  -webkit-app-region: no-drag;
}

/* 柔影只用短模糊（10px + 3px）与极轻偏移（≤2px）：
   不用 --shadow-2（其 24px 模糊在 16px 缓冲带内仍会残留可见 alpha 被窗口边硬切）。
   当前组合在 16px 外窗边距下，最外圈像素残余 alpha < 0.2/255，数学上不可见。 */
.mini-shell {
  flex: 1;
  min-height: 0;
  width: 100%;
  display: flex;
  flex-direction: column;
  background: var(--panel);
  --mini-ring: rgba(28, 27, 24, .10);
  box-shadow: 0 1px 3px rgba(28, 27, 24, .07), 0 2px 10px rgba(28, 27, 24, .09),
              inset 0 0 0 1px var(--mini-ring), inset 0 1px 0 rgba(255, 255, 255, .7);
  overflow: hidden;
  transition: box-shadow .15s ease;
  -webkit-app-region: drag;
}

/* 深色下柔影转纯黑并控制峰值 alpha，顶部高光减弱（沿用 :root[data-theme="dark"] 写法确保 scoped 编译命中） */
:root[data-theme="dark"] .mini-shell {
  --mini-ring: rgba(255, 255, 255, .11);
  box-shadow: 0 1px 3px rgba(0, 0, 0, .24), 0 2px 10px rgba(0, 0, 0, .28),
              inset 0 0 0 1px var(--mini-ring), inset 0 1px 0 rgba(255, 255, 255, .05);
}
.mini-root:hover .mini-shell { --mini-ring: rgba(28, 27, 24, .18); }
:root[data-theme="dark"] .mini-root:hover .mini-shell { --mini-ring: rgba(255, 255, 255, .20); }
.mini-root.busy .mini-shell { --mini-ring: rgba(var(--accent-rgb), .34); }

/* 胶囊态：折叠为胶囊，展开降为 --r-lg（96px 高做胶囊端会失真） */
.form-pill .mini-shell { border-radius: var(--radius-full); }
.form-pill.expanded .mini-shell { border-radius: var(--r-lg); }
.form-card .mini-shell { border-radius: var(--r-lg); }

/* ============================================================
   共用：内嵌点阵表情屏（与侧栏 .expression-area 同一套材质）
   ============================================================ */
.face-screen {
  position: relative;
  isolation: isolate;
  flex: none;
  width: 100px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  background: var(--face-bg);
  border: 1px solid color-mix(in srgb, var(--text) 10%, var(--border));
  border-radius: var(--r-md);
  box-shadow: inset 0 1px 2px rgba(28, 27, 24, .05), inset 0 1px 0 rgba(255, 255, 255, .35);
  overflow: hidden;
}
.face-screen::before {
  content: '';
  position: absolute;
  inset: 0;
  z-index: 0;
  color: var(--text);
  background-image: radial-gradient(currentColor 1px, transparent 1px);
  background-size: 8px 8px;
  background-position: 2px 2px;
  opacity: .10;
  pointer-events: none;
}
.face-screen::after {
  content: '';
  position: absolute;
  inset: 3px;
  z-index: 1;
  border-radius: calc(var(--r-md) - 3px);
  border: 1px solid color-mix(in srgb, var(--text) 7%, transparent);
  pointer-events: none;
}
:root[data-theme="dark"] .face-screen {
  box-shadow: inset 0 2px 5px rgba(0, 0, 0, .32), inset 0 1px 0 rgba(255, 255, 255, .04);
}
:root[data-theme="dark"] .face-screen::before { opacity: .15; }

.face-glyph {
  position: relative;
  z-index: 2;
  font-family: var(--mono);
  font-size: var(--fs-lg);
  letter-spacing: .2px;
  line-height: 1;
  white-space: nowrap;
  color: var(--accent);
}
.face-glyph.anim-breathe { animation: face-breathe 3.2s ease-in-out infinite; }
.face-glyph.anim-pulse { animation: face-pulse 1.5s ease-in-out infinite; }
.face-glyph.anim-float { animation: face-float 2.5s ease-in-out infinite; }

.face-btn {
  cursor: pointer;
  -webkit-app-region: no-drag;
  transition: border-color .14s;
}
.face-btn:hover { border-color: rgba(var(--accent-rgb), .35); }

/* ============================================================
   共用：状态点 / 三点节拍 / 副行
   ============================================================ */
.led {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--text-3);
  transition: background .2s;
}
.led.busy {
  background: var(--accent);
  box-shadow: 0 0 0 3px rgba(var(--accent-rgb), .15);
  animation: led-pulse 1.8s ease-in-out infinite;
}

.dots { display: none; align-items: center; gap: 2px; flex: none; }
.dots.on { display: inline-flex; }
.dots i {
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background: var(--accent);
  animation: beat 1.05s ease-in-out infinite;
}
.dots.on i:nth-child(2) { animation-delay: .14s; }
.dots.on i:nth-child(3) { animation-delay: .28s; }

.state-word {
  font-size: var(--fs-base);
  font-weight: 500;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* ============================================================
   FORM A：胶囊（头 52 + 输入行 44 = 展开 96，垂直严丝合缝）
   ============================================================ */
.pill-main {
  flex: none;
  height: 52px;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 8px;
}
.pill-main .face-screen { height: 36px; }

.feed { flex: 1; min-width: 0; display: flex; flex-direction: column; justify-content: center; gap: 2px; }
.feed-top { display: flex; align-items: center; gap: 7px; min-width: 0; }
.sub-line {
  font-size: 11.5px;
  line-height: 16px;
  color: var(--text-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 圆形对话钮：与胶囊外轮廓呼应，hover / 展开态泛 accent-soft */
.talk {
  flex: none;
  width: 34px;
  height: 34px;
  border-radius: var(--radius-full);
  border: 1px solid var(--border-soft);
  background: var(--panel-2);
  color: var(--text-2);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background .14s, border-color .14s, color .14s;
  -webkit-app-region: no-drag;
}
.talk:hover, .talk.active {
  background: var(--accent-soft);
  border-color: rgba(var(--accent-rgb), .35);
  color: var(--accent);
}
.talk svg { width: 15px; height: 15px; }

/* 输入行：用 .send-btn 局部命名避免与全局 .btn-primary 家族撞名 */
.input-row {
  flex: none;
  height: 44px;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: 0 8px;
  border-top: 1px solid var(--border-soft);
  -webkit-app-region: no-drag;
  animation: input-in .14s ease-out;
}
.input-row input {
  flex: 1;
  min-width: 0;
  height: 32px;
  border: 1px solid var(--border-soft);
  background: var(--chip-bg);
  border-radius: var(--r-md);
  padding: 0 10px;
  font-family: inherit;
  font-size: 12.5px;
  color: var(--text);
  outline: none;
  transition: border-color .12s, background .12s, box-shadow .12s;
  -webkit-app-region: no-drag;
}
.input-row input::placeholder { color: var(--text-3); }
.input-row input:focus {
  border-color: rgba(var(--accent-rgb), .5);
  background: var(--panel);
  box-shadow: 0 0 0 3px rgba(var(--accent-rgb), .10);
}
.send-btn {
  flex: none;
  height: 32px;
  padding: 0 14px;
  border: 0;
  border-radius: var(--r-md);
  background: var(--accent);
  color: #fff;
  font-size: 12.5px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  box-shadow: 0 1px 3px rgba(var(--accent-rgb), .28);
  transition: background .12s, opacity .12s;
  white-space: nowrap;
  -webkit-app-region: no-drag;
}
.send-btn:hover:not(:disabled) { background: var(--accent-hover); }
.send-btn:disabled { opacity: .42; cursor: default; box-shadow: none; }

/* ============================================================
   FORM B：状态卡
   垂直预算：头 62 + 体 flex（折叠/展开均 58）+ 脚 32 = 152；展开加 44 输入行 = 196，体高不变
   ============================================================ */
.card-head {
  flex: none;
  height: 62px;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
}
.card-head .face-screen { height: 42px; }
.card-head .head-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.card-head .head-line { display: flex; align-items: center; gap: 6px; min-width: 0; }
.card-head .state-word { font-size: 13px; }
.card-sub {
  font-size: 11px;
  line-height: 15px;
  color: var(--text-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.card-talk { width: 32px; height: 32px; }

.card-rows {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 6px;
  padding: 0 12px;
}
.row { display: flex; align-items: center; gap: var(--space-2); min-width: 0; }
.row-key { flex: none; width: 24px; font-size: 11px; color: var(--text-2); }
.row-main {
  flex: 1;
  min-width: 0;
  font-size: 11.5px;
  color: var(--text-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.pulse-well {
  flex: 1;
  min-width: 0;
  height: 22px;
  border-radius: var(--r-sm);
  background: var(--chip-bg);
  border: 1px solid var(--border-soft);
  position: relative;
  overflow: hidden;
  transition: border-color .2s;
}
.pulse {
  position: absolute;
  left: 6px;
  top: 50%;
  transform: translateY(-50%);
  width: calc(100% - 12px);
  height: 16px;
  color: var(--text-3);
  opacity: .75;
}
.pulse-well.live { border-color: rgba(var(--accent-rgb), .28); }
.pulse-well.live .pulse { color: var(--accent); opacity: 1; }
.pulse-well.live polyline {
  stroke-dasharray: 90 180;
  animation: dash-walk 2.2s linear infinite;
}

.card-input { padding: 0 12px; }

.card-foot {
  flex: none;
  height: 32px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  margin: 0;
  padding: 0 12px;
  border-top: 1px solid var(--border-soft);
}
.meta {
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-3);
  letter-spacing: .03em;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.meta b { font-weight: 500; color: var(--text-2); }

@keyframes input-in {
  from { opacity: 0; transform: translateY(-3px); }
  to { opacity: 1; transform: none; }
}
@keyframes face-breathe {
  0%, 100% { opacity: .76; }
  50% { opacity: 1; }
}
@keyframes face-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: .55; }
}
@keyframes face-float {
  0%, 100% { transform: translateY(0); }
  50% { transform: translateY(-1px); }
}
@keyframes led-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: .45; }
}
@keyframes beat {
  0%, 100% { opacity: .2; }
  50% { opacity: 1; }
}
@keyframes dash-walk {
  0% { stroke-dashoffset: 270; }
  100% { stroke-dashoffset: 0; }
}

@media (prefers-reduced-motion: reduce) {
  .face-glyph, .led.busy, .dots.on i, .pulse-well.live polyline, .input-row { animation: none; }
}
</style>
