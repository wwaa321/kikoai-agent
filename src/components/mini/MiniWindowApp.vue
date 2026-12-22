<template>
  <!--
    mini 待机窗口（P1）
    设计依据：docs/mini-window-prototype.html + docs/design-system.md 3.2 / 4.4「值守铭牌」
    两形态共用同一套状态与交互，只有布局模板不同：
    - pill：单行紧凑条（3.6 工牌→紧凑行 降级档）
    - card：完整铭牌（含心跳折线与定时任务预览）
  -->
  <div class="mini-root" :class="[`form-${form}`, { expanded, busy }]">
    <!-- ========== FORM A：胶囊条 ========== -->
    <template v-if="form === 'pill'">
      <div class="pill-main">
        <div class="face-plate"><span class="alive">{{ face }}</span></div>

        <div class="feed">
          <div class="feed-top">
            <i class="led" :class="{ busy }"></i>
            <span class="state-word">{{ state.label }}</span>
            <span class="dots" :class="{ on: busy }"><i></i><i></i><i></i></span>
            <span class="state-code">{{ state.phase.toUpperCase() }}</span>
          </div>
          <div class="ticker">
            <span :title="feedText">{{ feedText }}</span>
          </div>
        </div>

        <button class="talk" title="展开对话输入" @click="toggleInput">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 9.4 9.4 0 0 1-3.6-.7L3 21l1.8-4.6A8.2 8.2 0 0 1 3.6 11.5 8.4 8.4 0 0 1 12 3.1a8.4 8.4 0 0 1 9 8.4z" />
          </svg>
        </button>
      </div>

      <div v-if="expanded" class="input-row">
        <input
          ref="inputRef"
          v-model="draft"
          type="text"
          placeholder="说点什么，回车直接发送…"
          aria-label="对话输入"
          @keydown.enter.prevent="submit"
          @keydown.esc="closeInput"
        />
        <button class="btn-primary" @click="submit">发送</button>
        <span class="hint"><span class="kbd">Enter</span> 发送 · <span class="kbd">Esc</span> 收起</span>
      </div>
    </template>

    <!-- ========== FORM B：状态卡 ========== -->
    <template v-else>
      <div class="card-head">
        <div class="face-plate"><span class="alive">{{ face }}</span></div>
        <div class="head-text">
          <div class="head-line">
            <i class="led" :class="{ busy }"></i>
            <span class="state-word">{{ state.label }}</span>
          </div>
          <div class="state-code">{{ state.phase.toUpperCase() }}</div>
        </div>
        <button class="talk square" title="展开对话输入" @click="toggleInput">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 9.4 9.4 0 0 1-3.6-.7L3 21l1.8-4.6A8.2 8.2 0 0 1 3.6 11.5 8.4 8.4 0 0 1 12 3.1a8.4 8.4 0 0 1 9 8.4z" />
          </svg>
        </button>
      </div>

      <div class="card-rows">
        <div class="row">
          <span class="row-key">心跳</span>
          <!-- P2：真实波形（heartbeat:wave-point 累积），无数据时退回静态基线 -->
          <svg class="pulse" :class="{ live: busy }" viewBox="0 0 120 18" preserveAspectRatio="none">
            <polyline
              :points="pulsePoints"
              fill="none"
              stroke="currentColor"
              stroke-width="1.4"
            />
          </svg>
          <span class="row-val">{{ heartbeatText }}</span>
        </div>
        <div class="row">
          <span class="row-key">下次</span>
          <span class="row-main" :title="nextTaskText">{{ nextTaskText }}</span>
        </div>
      </div>

      <div v-if="expanded" class="input-row">
        <input
          ref="inputRef"
          v-model="draft"
          type="text"
          placeholder="回车直接发送…"
          aria-label="对话输入"
          @keydown.enter.prevent="submit"
          @keydown.esc="closeInput"
        />
        <button class="btn-primary" @click="submit">发送</button>
      </div>

      <!-- 台账页脚：普通 1px 分隔 + mono 元信息（常驻物件不用撕线，见 4.4） -->
      <div class="card-foot">
        <span class="meta">{{ heartbeatText }} · SESS {{ sessionCount }}</span>
        <span class="meta">{{ shortId }}</span>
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

/** 是否处于"正在干活"：驱动状态点闪烁、折线走笔、脸标动画 */
const busy = computed(() => state.value.activity !== 'idle')

/**
 * 表情帧
 *
 * 复用 store/expression.ts 的 EXPRESSIONS（纯常量，不依赖 Pinia），
 * 按 phase 选定义、再按每帧 duration 轮播，观感与主界面完全一致。
 * 心跳相位没有对应定义，归到 thinking（同属"在动"）。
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

/** 状态行文案：有 detail 时拼在后面，没有就走兜底说明 */
const feedText = computed(() => {
  const s = state.value
  if (s.detail) return `${s.label} · ${s.detail}`
  if (s.activity === 'idle') return '无进行中的任务 · 后台静默待命'
  if (s.activity === 'conversation') return '对话进行中 · 点击右侧按钮接话'
  return s.label
})

/** 心跳相位文案：直接用 agent:state 的 phase（心跳服务已把相位同步进聚合状态） */
const heartbeatText = computed(() => {
  const p = state.value.phase
  if (p === 'thinking') return 'HB 思考'
  if (p === 'acting') return 'HB 执行'
  if (p === 'resting') return 'HB 休整'
  return busy.value ? 'HB 执行中' : 'HB 静默'
})

/**
 * 心跳波形
 *
 * P2 起接真实数据：订阅 heartbeat:wave-point，累积最近 48 个点后
 * 归一化到 120×18 视口。一个点都还没有时退回原型里的静态基线，
 * 避免窗口刚起来就画出一条空线。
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

const nextTaskText = computed(() => {
  const list = nextTasks.value
  if (!list.length) return '暂无计划任务'
  const nearest = [...list].sort(
    (a, b) => new Date(a.next_run_at).getTime() - new Date(b.next_run_at).getTime()
  )[0]
  const when = formatRelative(nearest.next_run_at)
  return when ? `${when} · ${nearest.title}` : nearest.title
})

/** 会话计数与短 ID 用于页脚台账 */
const sessionCount = ref(0)
const shortId = computed(() => `#${String(Math.abs(state.value.since) % 1000).padStart(3, '0')}`)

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
 * style.css 的深色令牌挂在 `:root[data-theme="dark"]` 上，
 * mini 是独立 webContents，必须自己给 documentElement 打标记，
 * 否则主窗口切了深色 mini 仍是亮色。
 */
function applyTheme(theme: 'light' | 'dark') {
  document.documentElement.setAttribute('data-theme', theme)
}

/** 展开输入行
 *
 * 顺序很关键：先等主进程把窗口撑开，再渲染输入行。
 * 反过来（先 v-if 出内容、后调 setExpanded）会出现「内容已占位但窗口还没长高」的裁切抖动，
 * 这正是切换时卡顿感的来源。
 */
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

/**
 * 发送
 *
 * P1 只做"交接"：把内容暂存并切回完整窗口；
 * P2 由 ChatWindow 读取后自动发送并清空暂存。
 */
async function submit() {
  const text = draft.value.trim()
  if (!text) return
  try {
    await closeInput()
    // P2：交给主进程切回完整窗口并注入输入框，由 ChatWindow 负责自动发送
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

    // 下次任务与相对时间：30 秒刷新一次即可，常驻窗口不必秒级重算
    await loadNextTasks()
    nowTimer = setInterval(() => { nowTick.value = Date.now() }, 30000)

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
/* 透明窗口：圆角与描边之外必须是桌面，故全局底色清空。
   height: 100% 必须显式给到 html / body / #app：
   否则 .mini-root 的 height:100% 会退化成 auto，内容只按自身高度铺开，
   窗口明明是 52 / 152 高，看起来却"比设计值矮"（下方留出一片透明空白）。 */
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
  display: flex;
  flex-direction: column;
  background: var(--panel);
  /* 描边方案：改用 inset ring，不再用 border + 外部投影。
     原因有两个，都是实测出来的：
     1) border 占盒模型：52px 高的窗口内容区只剩 50px，胶囊底部会被裁掉 2px，看起来"比设计值矮"；
     2) 外部投影绘制在元素之外，而元素正好等于窗口大小，阴影被透明窗口的边界硬切成一条直线，
        底部不是模糊收尾而是被截断。
     inset 描边完全在元素内部，既不占布局也不会被窗口裁切；
     加重对比度靠颜色更实的描边（而非投影），符合「加粗加重边缘」的要求。 */
  --mini-ring: rgba(28, 27, 24, .24);
  --mini-ring-hi: transparent;
  border: none;
  box-shadow: inset 0 0 0 1px var(--mini-ring), inset 0 1px 0 var(--mini-ring-hi);
  color: var(--text);
  font-family: inherit;
  user-select: none;
  overflow: hidden;
  transition: border-color .15s;
  /* 窗口整体可拖动，按钮与输入框单独声明 no-drag */
  -webkit-app-region: drag;
}

/* 深色下描边要有亮度差，投影改用纯黑并加重（与规范 2.5 深色阴影改黑一致）。
   注意：这里用 `:root[data-theme="dark"] .mini-root` 而不是 :global() 包裹，
   后者在 scoped 编译下不会命中，实测会导致深色描边/阴影不生效。 */
/* 深色下描边改用亮度差（纯黑投影已被去掉，不再需要压暗）。
   顶部高光只在深色出现：亮色面板本身就是白底，白色内高光看不见。 */
:root[data-theme="dark"] .mini-root {
  --mini-ring: rgba(255, 255, 255, .20);
  --mini-ring-hi: rgba(255, 255, 255, .06);
}

/* 胶囊态：折叠为胶囊，展开降为 --r-lg（96px 高做胶囊端会失真） */
.form-pill { border-radius: var(--radius-full); }
.form-pill.expanded { border-radius: var(--r-lg); }
.form-card { border-radius: var(--r-lg); }

.form-pill:not(.expanded) .pill-main { height: 100%; }

.pill-main {
  flex: none;
  height: 52px;
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: 0 var(--space-2);
}

/* 表情铭牌：点阵底纹 + 顶部内高光（规范 4.2 / 3.5.1） */
.face-plate {
  flex: none;
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0 10px;
  height: 30px;
  border-radius: var(--r-sm);
  border: 1px solid var(--border-soft);
  background-color: var(--panel-2);
  background-image: radial-gradient(rgba(var(--accent-rgb), .10) 1px, transparent 1px);
  background-size: 8px 8px;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .4);
  overflow: hidden;
}
.alive {
  font-family: var(--mono);
  font-size: 11.5px;
  line-height: 1;
  /* 与侧栏表情区（Sidebar .expression-text）保持同一套配色与字距 */
  color: var(--accent);
  letter-spacing: .5px;
  white-space: nowrap;
  animation: breathe 3.2s ease-in-out infinite;
}

.feed { flex: 1; min-width: 0; display: flex; flex-direction: column; justify-content: center; gap: 1px; }
.feed-top { display: flex; align-items: center; gap: var(--space-2); min-width: 0; }

.led {
  flex: none;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--text-3);
  transition: background .2s;
}
.led.busy { background: rgba(var(--accent-rgb), .85); animation: blink 1.2s ease-in-out infinite; }

.state-word { font-size: var(--fs-sm); font-weight: 500; color: var(--text); white-space: nowrap; }

.dots { display: inline-flex; gap: 2px; opacity: 0; transition: opacity .2s; }
.dots.on { opacity: 1; }
.dots i {
  width: 2px;
  height: 2px;
  border-radius: 50%;
  background: var(--text-3);
  animation: beat 1.1s ease-in-out infinite;
}
.dots.on i:nth-child(2) { animation-delay: .15s; }
.dots.on i:nth-child(3) { animation-delay: .3s; }

.state-code {
  margin-left: auto;
  font-family: var(--mono);
  font-size: var(--fs-xs);
  color: var(--text-3);
  letter-spacing: .06em;
  font-variant-numeric: tabular-nums;
}

.ticker {
  min-width: 0;
  font-size: var(--fs-xs);
  color: var(--text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.talk {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border-radius: var(--r-sm);
  border: 1px solid var(--border-soft);
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
  transition: border-color .12s, color .12s, background .12s;
  -webkit-app-region: no-drag;
}
.talk:hover { border-color: var(--text-3); color: var(--text); background: var(--chip-bg); }
.talk svg { width: 15px; height: 15px; }

/* 输入行：由主进程增高窗口承载，不使用越界浮层。
   窗口是瞬时变高的，靠内容淡入 + 轻微上移把这次跳变"接住"，观感才连贯。 */
.input-row {
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  height: 44px;
  padding: 0 var(--space-2);
  border-top: 1px solid var(--border-soft);
  animation: input-in .12s ease-out;
}

@keyframes input-in {
  from { opacity: 0; transform: translateY(-4px); }
  to { opacity: 1; transform: none; }
}
.input-row input {
  flex: 1;
  min-width: 0;
  height: 30px;
  border: 1px solid var(--border-soft);
  background: var(--chip-bg);
  border-radius: var(--r-sm);
  padding: 0 var(--space-2);
  font-family: inherit;
  font-size: 12.5px;
  color: var(--text);
  outline: none;
  -webkit-app-region: no-drag;
}
.input-row input::placeholder { color: var(--text-3); }
.input-row input:focus { border-color: rgba(var(--accent-rgb), .5); }

.btn-primary {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 30px;
  padding: 0 13px;
  border: 0;
  border-radius: 7px;
  background: var(--accent);
  color: #fff;
  font-size: 12.5px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  white-space: nowrap;
  -webkit-app-region: no-drag;
}
.btn-primary:hover { background: var(--accent-hover); }

.hint {
  display: flex;
  align-items: center;
  gap: 4px;
  font-family: var(--mono);
  font-size: var(--fs-xs);
  color: var(--text-3);
  white-space: nowrap;
}
.kbd {
  display: inline-flex;
  align-items: center;
  height: 16px;
  padding: 0 4px;
  border: 1px solid var(--border-soft);
  border-radius: 3px;
  background: var(--panel-2);
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text-2);
}

/* ===== FORM B ===== */
.card-head {
  flex: none;
  height: 60px;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: 0 var(--space-3);
}
/* 卡片脸标按原型 FORM B 规格对齐（44px 高），pill 侧保持 30px 紧凑档 */
.form-card .face-plate { height: 44px; padding: 0 12px; }
.head-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.head-line { display: flex; align-items: center; gap: var(--space-2); }

.card-rows {
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 4px;
  padding: 0 var(--space-3);
  min-height: 0;
}
.row { display: flex; align-items: center; gap: var(--space-2); min-width: 0; }
.row-key {
  flex: none;
  width: 28px;
  font-size: var(--fs-xs);
  color: var(--text-3);
}
.row-val {
  flex: none;
  font-family: var(--mono);
  font-size: var(--fs-xs);
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}
.row-main {
  flex: 1;
  min-width: 0;
  font-size: var(--fs-sm);
  color: var(--text-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.pulse {
  flex: 1;
  height: 18px;
  color: var(--text-3);
  opacity: .7;
  min-width: 0;
}
.pulse.live {
  color: rgba(var(--accent-rgb), .9);
  opacity: 1;
}
/* 执行态走笔：用 dash 偏移扫过折线。
   原型里是整段图形 translateX(-50%) 位移，那是靠重复两段波形做到无缝的；
   这里只有一段真实波形，位移会让折线走出视口只剩空白，故改成扫描式走笔。 */
.pulse.live polyline {
  stroke-dasharray: 48 72;
  animation: dash-walk 1.6s linear infinite;
}

.card-foot {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  margin-top: var(--space-2);
  padding: var(--space-2) var(--space-3);
  border-top: 1px solid var(--border-soft);
  transition: border-color .15s;
}
.mini-root.busy .card-foot { border-top-color: rgba(var(--accent-rgb), .45); }

.meta {
  font-family: var(--mono);
  font-size: var(--fs-xs);
  color: var(--text-3);
  letter-spacing: .04em;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

@keyframes breathe {
  0%, 100% { opacity: .72; }
  50% { opacity: 1; }
}
@keyframes blink {
  0%, 100% { opacity: .35; }
  50% { opacity: 1; }
}
@keyframes beat {
  0%, 100% { opacity: .25; }
  50% { opacity: 1; }
}
@keyframes dash-walk {
  0% { stroke-dashoffset: 120; }
  100% { stroke-dashoffset: 0; }
}

@media (prefers-reduced-motion: reduce) {
  .alive, .led.busy, .dots.on i, .pulse.live polyline { animation: none; }
  .input-row { animation: none; }
}
</style>
