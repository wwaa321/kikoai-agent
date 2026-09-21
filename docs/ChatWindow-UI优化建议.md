# ChatWindow.vue 前端 UI 优化建议

> 评估文件：`src/components/ChatWindow.vue`
> 整理时间：2026-08-03
> 范围：对话窗口 UI/UX 问题排查与改进建议

---

## 一、用户反馈的问题

### 问题 1：用户消息换行丢失

**现象**：在输入框中输入多行内容（按 Enter 软换行或 Shift+Enter），发送后对话气泡中显示为单行连续文本，换行符被吞掉。

**根因定位**：

[ChatWindow.vue#L1792-L1795](file:///d:/project/kikoai_plus/src/components/ChatWindow.vue#L1792-L1795)

```vue
<div 
  class="markdown-body"
  v-html="(msg.role === 'assistant' || msg.role === 'system') ? md.render(msg.content) : msg.content"
></div>
```

- 用户消息（`role === 'user'`）走 `msg.content` 分支，直接作为纯文本塞进 `v-html`。
- `v-html` 期望 HTML 字符串，而 `msg.content` 中的 `\n` 在 HTML 中默认会被折叠为空格（`white-space: normal`）。
- `.markdown-body` 样式（[L2281-L2285](file:///d:/project/kikoai_plus/src/components/ChatWindow.vue#L2281-L2285)）未设置 `white-space` 属性，所以换行丢失。

**附带风险**：用户消息未经 HTML 转义直接进入 `v-html`，若用户输入包含 `<script>` 等标签，存在 XSS 隐患（虽然是本人输入，但仍不规范）。

**建议方案**（任选其一，推荐方案 A）：

- **方案 A（推荐）**：为用户消息单独加 class，应用 `white-space: pre-wrap`，并做 HTML 转义。
  ```vue
  <div
    :class="msg.role === 'user' ? 'user-msg-text' : 'markdown-body'"
    v-html="(msg.role === 'assistant' || msg.role === 'system') 
      ? md.render(msg.content) 
      : escapeHtml(msg.content)"
  ></div>
  ```
  ```css
  .user-msg-text {
    white-space: pre-wrap;
    word-break: break-word;
    font-size: var(--fs-md);
    line-height: 1.7;
    color: var(--text);
  }
  ```

- **方案 B**：用户消息也走 `md.render()`，依赖 markdown 的换行规则（两个空格+换行或空行）。缺点：用户输入的 `#`、`*` 等字符会被误解析为 markdown 语法。

- **方案 C**：简单替换 `\n` 为 `<br>`，但仍需转义 HTML。

---

### 问题 2：AI 回复表格无边框

**现象**：AI 输出 markdown 表格时，表格能渲染出来，但没有任何边框线，看起来像散乱的文字。

**根因定位**：

[ChatWindow.vue#L2281-L2343](file:///d:/project/kikoai_plus/src/components/ChatWindow.vue#L2281-L2343)

当前 `.markdown-body` 样式只覆盖了：`p`、`pre`、`code`、`a`、`wikilink`、`note-link`。

**完全缺失**以下元素的样式：`table`、`thead`、`tbody`、`tr`、`th`、`td`、`blockquote`、`ul`、`ol`、`li`、`h1`~`h6`、`img`、`hr`、`strong`、`em`。

markdown-it 默认输出的 `<table>` 没有任何 inline 样式，全靠外部 CSS 控制，所以无样式 = 无边框。

**建议方案**：补充表格样式（使用项目已有的 CSS 变量保持一致）。

```css
:deep(.markdown-body table) {
  border-collapse: collapse;
  width: 100%;
  margin: 12px 0;
  font-size: var(--fs-sm);
  overflow-x: auto;
  display: block;
}

:deep(.markdown-body th),
:deep(.markdown-body td) {
  border: 1px solid var(--line);
  padding: 8px 12px;
  text-align: left;
}

:deep(.markdown-body th) {
  background: var(--soft);
  font-weight: 600;
}

:deep(.markdown-body tr:nth-child(even)) {
  background: var(--chip-bg);
}

:deep(.markdown-body tr:hover) {
  background: var(--hover-bg);
}
```

---

## 二、排查中发现的其他 UI 改进点

### 改进 3：Markdown 样式覆盖不全

**位置**：[L2281-L2343](file:///d:/project/kikoai_plus/src/components/ChatWindow.vue#L2281-L2343)

除表格外，以下 markdown 元素也缺少样式，渲染效果较差：

| 元素 | 现状 | 问题 |
|------|------|------|
| `h1`~`h6` | 无样式 | 标题与正文无区分，无法体现层级 |
| `ul` / `ol` / `li` | 无样式 | 列表缩进/符号依赖浏览器默认值，不同平台不一致 |
| `blockquote` | 无样式 | 引用块无左边框、无背景，与正文混为一体 |
| `img` | 无样式 | 图片可能溢出气泡宽度 |
| `hr` | 无样式 | 分割线不可见 |
| `strong` / `em` | 无样式 | 加粗/斜体效果依赖浏览器默认（一般可用，但建议统一） |

**建议**：补充上述元素的基础样式，参考 GitHub Markdown 的视觉规范，颜色统一使用项目 CSS 变量。

---

### 改进 4：代码块缺少语法高亮

**位置**：[L2295-L2310](file:///d:/project/kikoai_plus/src/components/ChatWindow.vue#L2295-L2310)

当前 `pre` / `code` 只有纯色背景，没有语法高亮。

**建议**（按需评估）：
- 轻量方案：引入 `highlight.js` 或 `prismjs`，配合 markdown-it 的 `highlight` 选项。
- 若不希望增加依赖，可维持现状，但建议至少区分行内代码与代码块样式（当前两者样式接近）。

---

### 改进 5：消息卡片 hover 位移可能导致抖动

**位置**：[L2145-L2148](file:///d:/project/kikoai_plus/src/components/ChatWindow.vue#L2145-L2148)

```css
.ai-card:hover {
  background: var(--hover-bg);
  transform: translateY(-1px);
}
```

`translateY(-1px)` 在鼠标悬停时触发，滚动或快速移动鼠标时可能产生轻微抖动；且会触发 GPU 合成层，长对话列表下有性能开销。

**建议**：移除 `transform`，仅保留背景色变化；或改为 `box-shadow` 提升层次感。

---

### 改进 6：输入框最大高度偏小

**位置**：[L2415-L2418](file:///d:/project/kikoai_plus/src/components/ChatWindow.vue#L2415-L2418)

```css
resize: none;
overflow-y: hidden;
min-height: 54px;
max-height: 120px;
```

`max-height: 120px` 约只能显示 3-4 行，输入较长内容时滚动体验不佳。

**建议**：放宽到 `180px` 或 `200px`，并改为 `overflow-y: auto`（当前 `hidden` 会导致超出部分直接裁剪，无法滚动查看）。

---

### 改进 7：AI 消息卡片缺少宽度约束

**位置**：[L2136-L2155](file:///d:/project/kikoai_plus/src/components/ChatWindow.vue#L2136-L2155)

- `.user-card` 有 `max-width: 85%`，靠右对齐。
- `.ai-card`（AI 消息）没有 `max-width`，会撑满整行。

当 AI 输出短文本时，气泡横跨整个对话区，视觉上偏空旷。这是设计选择而非 bug，但若希望更接近 ChatGPT 风格，可考虑给 AI 卡片也加 `max-width: 95%` 或保持全宽（全宽对表格/代码块更友好）。

**建议**：保持 AI 全宽（便于表格/代码块展示），仅作记录，可不做修改。

---

### 改进 8：滚动条未定制

**位置**：[L2127-L2134](file:///d:/project/kikoai_plus/src/components/ChatWindow.vue#L2127-L2134)

`.messages` 容器使用默认浏览器滚动条，在 Electron + 深色主题下会显得突兀（白色滚动条）。

**建议**：补充 `::-webkit-scrollbar` 样式，与项目其他模块（如笔记侧栏）保持一致。

```css
.messages::-webkit-scrollbar {
  width: 6px;
}
.messages::-webkit-scrollbar-thumb {
  background: var(--line);
  border-radius: 3px;
}
.messages::-webkit-scrollbar-thumb:hover {
  background: var(--muted);
}
```

---

### 改进 9：用户消息缺少复制按钮

**位置**：[L1798-L1801](file:///d:/project/kikoai_plus/src/components/ChatWindow.vue#L1798-L1801)

```vue
<div class="card-tools" v-if="msg.role === 'assistant'">
   <div class="tool-btn" @click="saveToActiveNote(msg.content)">Save to Current</div>
   <div class="tool-btn" @click="saveToNewNote(msg.content)">Save as New</div>
</div>
```

工具按钮仅对 AI 消息显示，用户消息无复制按钮。常见聊天应用支持点击气泡即可复制。

**建议**：为用户消息也提供"复制"按钮（hover 时浮现），提升可用性。优先级较低。

---

### 改进 10：工具按钮文案为英文，与中文界面不一致

**位置**：[L1799-L1800](file:///d:/project/kikoai_plus/src/components/ChatWindow.vue#L1799-L1800)

"Save to Current"、"Save as New" 与全中文 UI 风格不一致。

**建议**：改为"保存到当前笔记"、"另存为新笔记"（需确认是否符合产品定位）。

---

## 三、优先级建议

| 优先级 | 问题 | 理由 |
|--------|------|------|
| P0 | 问题 1：用户消息换行丢失 | 功能性 bug，直接影响基础体验 |
| P0 | 问题 2：表格无边框 | 功能性 bug，AI 输出表格不可读 |
| P1 | 改进 3：Markdown 样式补全 | 影响多种内容类型的展示效果 |
| P1 | 改进 6：输入框 max-height/overflow | 影响长文本输入体验 |
| P2 | 改进 8：滚动条定制 | 视觉一致性 |
| P2 | 改进 5：hover 位移抖动 | 细节体验 |
| P3 | 改进 4：代码高亮 | 需引入依赖，按需评估 |
| P3 | 改进 7：AI 卡片宽度 | 设计选择，可不动 |
| P3 | 改进 9：用户消息复制按钮 | 增强功能，非必需 |
| P3 | 改进 10：按钮中文化 | 文案规范，按产品定位决定 |

---

## 四、待确认事项

1. **用户消息是否需要支持 markdown 渲染？** 当前仅 AI/system 走 markdown。若用户希望输入 `**加粗**` 也能渲染，需调整方案（但需权衡误解析风险）。
2. **是否引入语法高亮库？** 会增加打包体积，需确认产品方向。
3. **工具按钮文案是否需要中文化？** 取决于产品定位（技术向 vs 通用向）。
4. **表格是否需要横向滚动？** 宽表格在窄气泡中会被截断，建议确认处理策略（`overflow-x: auto` 还是强制换行）。

请评估以上建议，确认后我再按优先级实施。
