# 新增组件 PR Checklist

> 本模板用于评审新增 / 修改组件的 PR。请在提交前自检以下项，未通过项请在描述中说明原因。
> 完整设计令牌定义见 `docs/design-system.md`。

## 一、可访问性（a11y）

- [ ] **焦点陷阱**：模态/抽屉/弹层组件实现焦点陷阱（Tab/Shift+Tab 不跳出组件边界）
- [ ] **ARIA 属性**：组件具备正确的 `role`、`aria-modal`、`aria-labelledby`、`aria-hidden` 等属性
- [ ] **键盘导航**：关键交互（菜单/下拉/选项卡）支持方向键 / Enter / Space
- [ ] **Esc 关闭**：模态/抽屉/弹层支持 Esc 键关闭并恢复焦点到触发元素
- [ ] **可见焦点**：所有可聚焦元素有清晰的 `:focus-visible` 样式
- [ ] **色彩对比**：前景/背景对比度 ≥ 4.5:1（参照 WCAG AA）

## 二、v-for key 检查

- [ ] **唯一 key**：所有 `v-for` 使用业务唯一标识（id 等）作为 key
- [ ] **非 index key**：避免使用数组 `index` 作为 key（除非列表静态且无增删）
- [ ] **key 稳定**：key 不依赖随机数、时间戳等不稳定值

## 三、错误处理

- [ ] **IPC 调用**：Electron IPC 调用（`window.electronAPI.*` / `ipcRenderer.invoke`）包裹 try-catch
- [ ] **异步操作**：`async/await` 或 `Promise` 链具备 `.catch()` 或 try-catch
- [ ] **加载态**：异步操作展示 loading，失败时展示错误提示（toast / inline）
- [ ] **空状态**：列表 / 数据为空时有占位 UI，避免空白

## 四、清理钩子

- [ ] **定时器**：`setTimeout` / `setInterval` 在 `onUnmounted` / `onBeforeUnmount` 中清理（`clearTimeout` / `clearInterval`）
- [ ] **事件监听**：`addEventListener` / `window.addEventListener` / `document.addEventListener` 在卸载时移除
- [ ] **订阅清理**：自定义事件总线订阅、`MutationObserver`、`ResizeObserver`、`IntersectionObserver` 已 disconnect
- [ ] **Watch 清理**：`watch` 返回的 stop 函数已调用（如需提前停止）
- [ ] **Web Worker**：创建的 Worker 在卸载时 `terminate()`

## 五、设计系统（CSS 变量）

> 完整变量清单见 `docs/design-system.md`，配置见 `.stylelintrc.cjs`。

- [ ] **颜色**：使用 `var(--bg)` / `var(--panel)` / `var(--text)` / `var(--accent)` 等令牌，禁止硬编码 `#fff` / `rgb(0,0,0)`
- [ ] **间距**：`padding` / `margin` / `gap` 使用 `var(--space-1)` ~ `var(--space-12)`，禁止硬编码 `12px` / `16px`
- [ ] **圆角**：`border-radius` 使用 `var(--radius-xs)` ~ `var(--radius-full)`，禁止硬编码 `6px` / `12px`
- [ ] **字号**：`font-size` 使用 `var(--fs-xs)` ~ `var(--fs-3xl)`，禁止硬编码 `13px` / `14px`
- [ ] **z-index**：使用 `var(--z-base)` ~ `var(--z-max)`，禁止硬编码 `z-index: 999`
- [ ] **主题适配**：组件在暗色（默认）与亮色（`.light-theme`）下均显示正常

## 六、性能

- [ ] **虚拟滚动**：大列表（>100 项）使用虚拟滚动（如 `vue-virtual-scroller`），避免一次性渲染
- [ ] **computed 合理**：避免在 `computed` 中执行重计算 / 深拷贝；高频变更数据用 `shallowRef`
- [ ] **v-if vs v-show**：频繁切换用 `v-show`，一次性渲染用 `v-if`
- [ ] **图片优化**：大图懒加载（`loading="lazy"`），SVG 内联
- [ ] **防抖节流**：搜索输入、resize、scroll 等高频事件做防抖 / 节流
- [ ] **响应式解构**：避免 `reactive` 后 `toRefs` 时的解构丢失响应性（必要时使用 `toRef`）

## 七、其他

- [ ] **TypeScript**：无 `any` 类型（或已标注 TODO）；props 使用 `defineProps<T>()` + `withDefaults`
- [ ] **文件行数**：单文件 ≤ 800 行（`.eslintrc.cjs` 的 `max-lines` 规则）
- [ ] **组件命名**：组件名为多单词（PascalCase），避免与 HTML 元素冲突
- [ ] **测试**：核心逻辑已补充单元测试（如适用）
- [ ] **文档**：复杂组件已补充 `<!-- usage -->` 注释或 README
