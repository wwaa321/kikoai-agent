import { createApp } from 'vue'
import { Buffer } from 'buffer'
import './style.css'
import './styles/components.css'   // T1-2/T1-3：公共组件样式库（chip/switch/kbd/模态样式包等）
import App from './App.vue'
import TaskExportApp from './components/task-workspace/TaskExportApp.vue'
import MiniWindowApp from './components/mini/MiniWindowApp.vue'
import { createPinia } from 'pinia'
import { registerAllTools } from './toolbox/register'

// Polyfill Buffer for gray-matter and other Node libs
window.Buffer = Buffer

/**
 * 入口分支：任务导出页 or 主应用
 *
 * 主进程通过隐藏 BrowserWindow 加载 `?mode=task-export&taskId=xxx`，
 * 复用同一份构建产物与 preload，避免新增构建入口与重复渲染逻辑。
 * 详见 docs/task-workspace-export-design.md 第 6.2 节。
 */
const query = new URLSearchParams(window.location.search)
const mode = query.get('mode')
const isTaskExport = mode === 'task-export'
const isMini = mode === 'mini'

if (isTaskExport) {
  // 导出页：只渲染任务快照，不需要 Pinia 与 Agent 工具注册，保持最小依赖
  createApp(TaskExportApp, { taskId: query.get('taskId') ?? '' }).mount('#app')
} else if (isMini) {
  /**
   * mini 待机窗口（P1）
   *
   * 独立轻量入口：不挂 Pinia、不注册工具箱——常驻窗口只需展示状态与接话，
   * 少一层初始化能让它更快出图，也避免与主窗口争用后台服务。
   * 形态由主进程通过 ?form=pill|card 传入，之后变更走 mini:form-changed。
   */
  createApp(MiniWindowApp).mount('#app')
} else {
  const pinia = createPinia()
  const app = createApp(App)

  app.use(pinia)

  registerAllTools()

  app.mount('#app')
}
