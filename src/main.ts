import { createApp } from 'vue'
import { Buffer } from 'buffer'
import './style.css'
import './styles/components.css'   // T1-2/T1-3：公共组件样式库（chip/switch/kbd/模态样式包等）
import App from './App.vue'
import { createPinia } from 'pinia'
import { registerAllTools } from './toolbox/register'

// Polyfill Buffer for gray-matter and other Node libs
window.Buffer = Buffer

const pinia = createPinia()
const app = createApp(App)

app.use(pinia)

registerAllTools()

app.mount('#app')
