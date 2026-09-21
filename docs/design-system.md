# kikoai_plus 设计系统（Design System）

> 本文档沉淀项目所有设计令牌（Design Tokens）与使用规范，作为组件开发的唯一设计源真理。
> 变量定义见 `src/style.css`，配套 lint 见 `.eslintrc.cjs` / `.stylelintrc.cjs`，PR 检查项见 `.github/pull_request_template.md`。

---

## 一、色板（Color Palette）

### 1.1 暗色主题（默认，`:root`）

| 变量 | 值 | 用途 |
| --- | --- | --- |
| `--bg` | `#111315` | 应用主背景 |
| `--panel` | `#17191c` | 面板 / 模态背景 |
| `--soft` | `#1f2226` | 次级背景 / 悬浮态 |
| `--line` | `rgba(255,255,255,0.06)` | 分隔线 / 边框 |
| `--text` | `#f3f4f6` | 主文本 |
| `--muted` | `#8b9097` | 次要文本 / 占位符 |
| `--secondary` | `#c8ccd2` | 次级文本 |
| `--accent` | `#d6d0c4` | 主题强调色（按钮 / 链接 / 选中态） |
| `--accent-glow` | `rgba(214,208,196,0.15)` | 强调光晕 |
| `--neon-purple` | `#b8b1a3` | 紫色光晕（暗色下偏暖） |
| `--purple` | `#8b5cf6` | 紫色语义色 |
| `--success` | `#7dd3a8` | 成功 |
| `--warning` | `#e8c468` | 警告 |
| `--error` | `#e87878` | 错误 |
| `--info` | `#78a8e8` | 信息 |

### 1.2 透明叠加色（卡片 / 输入 / 悬浮）

| 变量 | 值 | 用途 |
| --- | --- | --- |
| `--glass-bg` | `rgba(20,22,25,0.92)` | 玻璃拟态背景 |
| `--border-glow` | `rgba(255,255,255,0.05)` | 边框光晕 |
| `--card-bg` | `rgba(255,255,255,0.03)` | 卡片背景 |
| `--card-border` | `rgba(255,255,255,0.05)` | 卡片边框 |
| `--input-bg` | `rgba(255,255,255,0.035)` | 输入框背景 |
| `--input-border` | `rgba(255,255,255,0.06)` | 输入框边框 |
| `--modal-bg` | `#17191c` | 模态背景（不透明） |
| `--toast-bg` | `#1f2226` | Toast 背景 |
| `--hover-bg` | `rgba(255,255,255,0.05)` | 悬浮态 |
| `--chip-bg` | `rgba(255,255,255,0.04)` | 标签 / Chip 背景 |
| `--chip-border` | `rgba(255,255,255,0.06)` | 标签边框 |

### 1.3 亮色主题（`:root.light-theme`）

| 变量 | 值 | 用途 |
| --- | --- | --- |
| `--bg` | `#f3efe7` | 应用主背景（米白） |
| `--panel` | `#ffffff` | 面板背景 |
| `--soft` | `#ece7df` | 次级背景 |
| `--line` | `rgba(0,0,0,0.06)` | 分隔线 |
| `--text` | `#151515` | 主文本 |
| `--muted` | `#7a7a7a` | 次要文本 |
| `--secondary` | `#444` | 次级文本 |
| `--accent` | `#8c7b67` | 主题强调色（亮色下偏棕） |
| `--accent-glow` | `rgba(140,123,103,0.1)` | 强调光晕 |
| `--purple` | `#7c3aed` | 紫色语义色 |
| `--success` | `#4a9d6b` | 成功 |
| `--warning` | `#b8963a` | 警告 |
| `--error` | `#c45a5a` | 错误 |
| `--info` | `#5a8ac4` | 信息 |

亮色主题下透明叠加色统一使用 `rgba(0,0,0,...)` 形式，详见 `src/style.css` `:root.light-theme` 段。

---

## 二、字号系统（Font Size）

| 变量 | 值 | 用途 |
| --- | --- | --- |
| `--fs-xs` | `10px` | 辅助 / 极小标注 |
| `--fs-sm` | `12px` | 次要说明 / 标签 |
| `--fs-base` | `13px` | **基准字号**（正文 / 默认） |
| `--fs-md` | `14px` | 标题 / 强调文本 |
| `--fs-lg` | `16px` | 区块标题 |
| `--fs-xl` | `18px` | 大标题 |
| `--fs-2xl` | `24px` | 页面标题 |
| `--fs-3xl` | `36px` | Hero / 数据展示 |

> 相近值已归并（如 `11px → 12px`，`17px → 16px`），禁止新增未归并字号。

---

## 三、间距系统（Spacing）

| 变量 | 值 | 典型用途 |
| --- | --- | --- |
| `--space-1` | `4px` | 极小间距（图标与文字） |
| `--space-2` | `8px` | 紧凑元素内边距 |
| `--space-3` | `12px` | 列表项内边距 |
| `--space-4` | `16px` | 卡片内边距（默认） |
| `--space-5` | `20px` | 区块内边距 |
| `--space-6` | `24px` | 区块间距 |
| `--space-8` | `32px` | 大区块间距 |
| `--space-10` | `40px` | 页面边距 |
| `--space-12` | `48px` | 大型留白 / 页面顶部避让 TitleBar |

适用于 `padding` / `margin` / `gap` / `inset` 等所有间距属性。

### 3.1 页面顶部避让 TitleBar

`TitleBar` 组件（`src/components/TitleBar.vue`）采用 `position: absolute; height: 36px` 浮在 `main-content` 之上，不占据文档流。因此所有渲染在 `main-content` 内的扩展工具页面（MemoView、NoteVaultView、VisionConfigView 等）**必须**在根容器设置 `padding-top: var(--space-12)`（48px = 36px TitleBar + 12px 呼吸空间）进行避让，否则页面标题会被 TitleBar 遮挡或紧贴。

参考实现：

```css
.xxx-view {
  padding-top: var(--space-12); /* 48px，避让 TitleBar */
}
```

> 历史遗留：现有扩展工具页面（MemoView、NoteVaultView、CapabilityCenterView、SchedulerView、BrowserView、TodolistView、CommunicationView、QuickCommandManager、HeartbeatView）使用字面量 `48px`，后续迭代应统一替换为 `var(--space-12)`。新增页面必须直接使用令牌形式。

---

## 四、圆角系统（Border Radius）

| 变量 | 值 | 典型用途 |
| --- | --- | --- |
| `--radius-xs` | `3px` | 小按钮 / 标签 |
| `--radius-sm` | `4px` | 输入框 / 小按钮 |
| `--radius-md` | `6px` | 卡片 / 中型按钮 |
| `--radius-lg` | `12px` | 大卡片 / 面板 |
| `--radius-xl` | `16px` | 模态 / 抽屉 |
| `--radius-2xl` | `22px` | 大型容器 |
| `--radius-full` | `999px` | 胶囊形 / 圆形头像 |

> 相近值已归并（如 `3px/2px → 3px`，`10px/11px/12px/14px → 12px`），禁止新增未归并圆角。

---

## 五、z-index 层级（Stacking Order）

| 变量 | 值 | 典型场景 |
| --- | --- | --- |
| `--z-base` | `0` | 普通内容（默认） |
| `--z-dropdown` | `100` | 下拉菜单 |
| `--z-sticky` | `200` | 吸顶元素 / Sticky |
| `--z-modal` | `1000` | 普通模态 |
| `--z-modal-high` | `1500` | 嵌套模态（模态上的模态） |
| `--z-overlay` | `2000` | 全屏遮罩 |
| `--z-toast` | `3000` | Toast 通知 |
| `--z-popover` | `9000` | Tooltip / Popover（最顶层交互） |
| `--z-max` | `9999` | 极端场景兜底（慎用） |

> 层级统一令牌化，禁止硬编码 `z-index: 999` 等魔数，避免层叠冲突。

---

## 六、暗色 / 亮色主题切换

### 6.1 切换机制

- 暗色为默认主题，变量定义在 `:root`。
- 亮色通过在 `<html>` 或根容器上添加 `light-theme` 类切换，变量覆盖在 `:root.light-theme`。
- `--color-scheme` 变量同步设置（`dark` / `light`），用于浏览器原生控件（滚动条、表单元素）主题适配。

### 6.2 切换实现示例

```ts
// 切换为亮色
document.documentElement.classList.add('light-theme');

// 切换为暗色
document.documentElement.classList.remove('light-theme');

// 读取当前主题
const isLight = document.documentElement.classList.contains('light-theme');
```

### 6.3 主题适配规范

- **禁止在组件内硬编码颜色**：所有颜色必须通过 `var(--xxx)` 引用，确保切换主题时自动跟随。
- **半透明叠加色需成对定义**：暗色用 `rgba(255,255,255,...)`，亮色用 `rgba(0,0,0,...)`，已在 `src/style.css` 中统一维护。
- **图片 / 图标**：SVG 图标使用 `currentColor`，跟随文本色变化；位图需准备暗 / 亮两套或使用 CSS filter。
- **滚动条**：已通过 `:root.light-theme ::-webkit-scrollbar-*` 适配，无需组件单独处理。

---

## 七、变量使用规范（强约束）

### 7.1 禁止项

| 类别 | 禁止示例 | 应使用 |
| --- | --- | --- |
| 颜色 | `color: #fff` / `background: #111315` | `color: var(--text)` / `background: var(--bg)` |
| 间距 | `padding: 12px` / `margin: 16px` | `padding: var(--space-3)` / `margin: var(--space-4)` |
| 圆角 | `border-radius: 6px` | `border-radius: var(--radius-md)` |
| 字号 | `font-size: 14px` | `font-size: var(--fs-md)` |
| z-index | `z-index: 999` | `z-index: var(--z-toast)` |

### 7.2 例外场景

以下场景允许使用字面量，不视为违规：

1. **`0` / `auto` / `inherit` / `unset`**：合法关键字值。
2. **`50%`**：圆形 / 半圆形元素 `border-radius: 50%`（或使用 `var(--radius-full)`）。
3. **`1px` 边框**：分隔线 `border: 1px solid var(--line)` 中的 `1px` 是边框宽度，不属于间距令牌。
4. **`transform: translate(...)` 中的像素值**：动画位移，不属于间距令牌。
5. **`box-shadow` 中的偏移 / 模糊值**：阴影参数，不属于间距令牌。
6. **`--bg` / `--panel` / `--text` 等**：`:root` 变量定义本身使用字面量是必要的。

### 7.3 自动化检测

| 工具 | 检测内容 | 配置文件 |
| --- | --- | --- |
| Stylelint | 禁止十六进制颜色、限制属性值必须为 `var()` 形式 | `.stylelintrc.cjs` |
| ESLint | 限制文件行数、禁止 `any`、Vue 组件规范 | `.eslintrc.cjs` |
| Code Review | 变量命名是否符合令牌体系（`--z-*` / `--space-*` / `--radius-*` / `--fs-*`） | `.github/pull_request_template.md` |

> Stylelint 原生不支持"变量名必须匹配某模式"的语义规则，命名约束依赖 code review 或后续自定义 stylelint 插件实现。

---

## 八、扩展与变更

### 8.1 新增令牌

如现有令牌无法满足需求，按以下流程新增：

1. 在 `src/style.css` 的对应章节（色板 / 字号 / 间距 / 圆角 / z-index）新增变量。
2. 检查是否可归并到现有令牌（优先归并，避免碎片化）。
3. 在本文档对应表格补充说明。
4. 更新 `.stylelintrc.cjs` 的 `declaration-property-value-allowed-list` 正则（如涉及）。
5. PR 中说明新增原因与归并考虑。

### 8.2 令牌废弃

废弃令牌时：

1. 保留变量定义（避免直接删除导致引用断裂），添加 `/* @deprecated */` 注释。
2. 提供替代令牌映射（如 `--warn-text: var(--warning);`）。
3. 在本文档标注废弃版本与替代方案。
4. 排查全量引用并逐步迁移。

---

## 九、参考

- 变量定义源文件：`src/style.css`
- ESLint 配置：`.eslintrc.cjs`
- Stylelint 配置：`.stylelintrc.cjs`
- PR 检查清单：`.github/pull_request_template.md`
