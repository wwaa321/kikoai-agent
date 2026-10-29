import { createApp } from 'vue'
import { Buffer } from 'buffer'
import './style.css'
import './styles/components.css'   // T1-2/T1-3：公共组件样式库（chip/switch/kbd/模态样式包等）
import App from './App.vue'
import TaskExportApp from './components/task-workspace/TaskExportApp.vue'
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
const isTaskExport = query.get('mode') === 'task-export'

if (isTaskExport) {
  // 导出页：只渲染任务快照，不需要 Pinia 与 Agent 工具注册，保持最小依赖
  createApp(TaskExportApp, { taskId: query.get('taskId') ?? '' }).mount('#app')
} else {
  const pinia = createPinia()
  const app = createApp(App)

  app.use(pinia)

  registerAllTools()

  app.mount('#app')
}
