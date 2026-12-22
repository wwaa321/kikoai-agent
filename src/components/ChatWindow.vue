<script setup lang="ts">
import { ref, nextTick, onMounted, onUnmounted, watch, computed } from 'vue';
import MarkdownIt from 'markdown-it';
// 代码块语法高亮：highlight.js + github-dark 主题
// 两主题统一黑底代码块（与 NoteVault 策略一致，无需主题覆盖规则）
// 使用 lib/common 子集（约 40 种常用语言）：全量引入会打包全部 ~190 种语言（900KB+），
// 未注册语言在 highlight 回调中自动回退为转义纯文本输出，不影响渲染
import hljs from 'highlight.js/lib/common';
import 'highlight.js/styles/github-dark.css';
import { useToolboxStore } from '../toolbox/ToolboxStore';
import { useQuickCommandStore } from '../quick-commands/QuickCommandStore';
import type { QuickCommand, CommandFormState } from '../quick-commands/types';
import { isSystemVariable } from '../quick-commands/types';

// HITL (Human-in-the-Loop) 类型定义（与主进程 hitl-types.ts 保持一致）
const HITLType = {
  CONFIRM: 'confirm',
  INPUT: 'input',
  SELECT: 'select',
} as const;

type HITLTypeValue = typeof HITLType[keyof typeof HITLType];

/** HITL 结构化详情块（与主进程 hitl-types.ts HITLDetailBlock 保持一致） */
interface HITLDetail {
  label: string;
  content: string;
  /** 语义色调：removed 红调（原内容）/ added 绿调（新内容）/ neutral 中性 */
  tone?: 'removed' | 'added' | 'neutral';
}

interface HITLRequest {
  id: string;
  type: HITLTypeValue;
  title: string;
  message: string;
  options?: string[];
  placeholder?: string;
  defaultInput?: string;
  timeout?: number;
  /** 结构化详情块（可选）：内容保留行结构，按 markdown 分块渲染 */
  details?: HITLDetail[];
}

interface HITLResponse {
  id: string;
  approved: boolean;
  value?: string;
}

const props = defineProps<{
  sessionId: string | null
}>();

const quickCommandStore = useQuickCommandStore();

const emit = defineEmits<{
  (e: 'session-created', id: string): void
  (e: 'new-session'): void
}>();

// Custom Plugin for [[WikiLinks]]
function wikilinkPlugin(md: any) {
  md.inline.ruler.push('wikilink', (state: any, silent: boolean) => {
    const src = state.src;
    const pos = state.pos;

    if (src.charCodeAt(pos) !== 0x5B || src.charCodeAt(pos + 1) !== 0x5B) { // [[
      return false;
    }

    const match = src.slice(pos).match(/^\[\[([^\]]+)\]\]/);
    if (!match) {
      return false;
    }

    if (!silent) {
      const token = state.push('wikilink', '', 0);
      token.content = match[1];
    }

    state.pos += match[0].length;
    return true;
  });

  md.renderer.rules.wikilink = (tokens: any, idx: number) => {
    const content = tokens[idx].content;
    return `<span class="wikilink" data-title="${content}">[[${content}]]</span>`;
  };
}

// 安全：html: false 禁用原始 HTML 注入，防止 XSS（参考 MarkdownText.vue 实现）
// 自定义 link_open / code_inline / wikilink / fence 渲染均通过 markdown-it renderer.rules 实现，不依赖 html:true
const md = new MarkdownIt({
  html: false,
  linkify: true,
  typographer: true,
});

/**
 * 自定义 fence 渲染（方案 C-⑤⑥）：
 * 1. 普通代码块 → 带语言标签 + 复制按钮的容器结构（点击代理见 handleGlobalClick）
 * 2. mermaid 代码块 → 占位容器（data-src 保留源码），流式完成后由
 *    renderMermaidBlocks() 懒加载 mermaid 库渲染为 SVG（流式期间显示源码占位）
 */
md.renderer.rules.fence = (tokens: any, idx: number) => {
  const token = tokens[idx];
  // info 形如 "typescript foo=bar"，取第一个词作为语言标识
  const lang = (token.info || '').trim().split(/\s+/)[0].toLowerCase();
  const code = token.content;

  // mermaid：不进 hljs，交给懒加载渲染器
  if (lang === 'mermaid') {
    const escaped = md.utils.escapeHtml(code);
    // data-src 存转义源码（attribute 解析时浏览器自动反转义，渲染时可取回原文）
    return `<div class="md-mermaid" data-src="${escaped}"><pre class="md-mermaid-src">${escaped}</pre></div>`;
  }

  // 普通代码块：hljs 高亮（语言已注册则染色，否则转义输出）
  let highlighted: string;
  if (lang && hljs.getLanguage(lang)) {
    try {
      highlighted = hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
    } catch {
      // 高亮失败时回退到转义输出，保证不抛错中断渲染
      highlighted = md.utils.escapeHtml(code);
    }
  } else {
    highlighted = md.utils.escapeHtml(code);
  }

  const langLabel = lang || 'text';
  return `<div class="md-code-block">` +
    `<div class="md-code-header"><span class="md-code-lang">${langLabel}</span>` +
    `<button class="md-code-copy" type="button">复制</button></div>` +
    `<pre class="hljs"><code>${highlighted}</code></pre>` +
    `</div>`;
};

// 自定义 note:// 协议链接渲染，点击跳转到笔记仓库
const defaultLinkRender = md.renderer.rules.link_open || function (tokens: any, idx: number, options: any, _env: any, self: any) {
  return self.renderToken(tokens, idx, options);
};

md.renderer.rules.link_open = function (tokens: any, idx: number, options: any, env: any, self: any) {
  const href = tokens[idx].attrGet('href');
  if (href && href.startsWith('note://')) {
    // 将 note:// 路径转为 data-note-path 属性，阻止默认跳转
    const notePath = decodeURIComponent(href.slice(7));
    tokens[idx].attrSet('href', '#');
    tokens[idx].attrSet('data-note-path', notePath);
    tokens[idx].attrSet('class', 'note-link');
  } else if (href && href !== '#') {
    // 非 note:// 的外部链接：添加 target="_blank" 和 rel="noopener"，
    // 防止在 Electron 窗口内导航导致白屏
    tokens[idx].attrSet('target', '_blank');
    tokens[idx].attrSet('rel', 'noopener noreferrer');
  }
  return defaultLinkRender(tokens, idx, options, env, self);
};

// 自定义行内代码渲染：自动识别 .md 路径为可点击的笔记链接
const defaultCodeInlineRender = md.renderer.rules.code_inline || function (tokens: any, idx: number, _options: any, _env: any, _self: any) {
  return `<code>${tokens[idx].content}</code>`;
};

md.renderer.rules.code_inline = function (tokens: any, idx: number, options: any, env: any, self: any) {
  const content = tokens[idx].content;
  // 匹配类似 "Daily/2024-01-01.md" 或 "notes/test.md" 的路径
  if (content.endsWith('.md') && content.includes('/')) {
    return `<code class="note-link" data-note-path="${content}" style="cursor:pointer">${content}</code>`;
  }
  return defaultCodeInlineRender(tokens, idx, options, env, self);
};

md.use(wikilinkPlugin);

interface Message {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  agentSteps?: AgentStepDisplay[];
  attachments?: AttachmentMeta[];  // 附件元数据（用于历史消息展示）
}

/** 附件元数据（轻量，用于消息存储和历史展示） */
interface AttachmentMeta {
  fileName: string;
  fileType: string;
  fileSize: number;
  charCount: number;
  isImage?: boolean;      // 是否为图片附件
  imagePreview?: string;  // 图片预览 data URL（仅用于历史展示）
}

/** 附件完整数据（含解析内容，仅发送前临时持有） */
interface Attachment {
  id: string;
  fileName: string;
  fileType: string;
  fileSize: number;
  content: string;       // 解析后的文本内容
  charCount: number;
  status: 'loading' | 'ready' | 'error';
  error?: string;
  sourcePath?: string;    // 源文件绝对路径（会话挂载持久化后用于重新解析）
  sent?: boolean;         // 是否已参与过发送（仅本轮元数据写库标记，不持久化）
  tokenEstimate?: number; // 解析后估算的 token 数（附件预算用，不持久化）
  // 图片附件字段
  isImage?: boolean;
  imageBase64?: string;   // base64（不含 data: 前缀）
  imageMime?: string;     // MIME 类型，如 'image/jpeg'
  imagePreview?: string;  // 图片预览 data URL
  imageId?: string;       // 主进程缓存 ID（发送后填充，用于清理）
}

// Agent 步骤展示类型（与全局 AgentStepStatus 保持一致）
interface AgentStepDisplay {
  type: 'thinking' | 'tool_call' | 'tool_progress' | 'tool_result' | 'content' | 'error' | 'hitl_request' | 'hitl_response' | 'hitl_auto_approved' | 'reasoning' | 'reasoning_delta';
  step: number;
  tool?: string;
  args?: string;
  result?: string;
  content?: string;
  /** 工具已执行时长（毫秒，仅 type=tool_progress 时存在） */
  elapsed?: number;
  /** 推理模型思考过程内容（仅 type=reasoning，如 DeepSeek-R1 / QwQ / GLM-Zero） */
  reasoning?: string;
  /** HITL 请求对象（仅 type=hitl_request） */
  hitl?: {
    id: string;
    type: 'confirm' | 'input' | 'select';
    title: string;
    message: string;
    options?: string[];
    placeholder?: string;
    defaultInput?: string;
    timeout?: number;
    /** 结构化详情块（可选）：内容保留行结构，按 markdown 分块渲染 */
    details?: HITLDetail[];
  };
  /** HITL 响应结果（仅 type=hitl_response） */
  approved?: boolean;
}

const messages = ref<Message[]>([]);

// ===== 消息级 markdown 渲染缓存（性能优化） =====
// 背景：模板中 v-html 直接调用 md.render 不会缓存，任何响应式更新（如输入框打字）
// 都会触发全部历史消息重新 parse + render（含 hljs 同步高亮），长对话下输入明显卡顿。
// 策略：以 msg.id 为 key 缓存 { content 快照, html }，content 未变化时直接命中缓存。
// 流式中的消息 content 持续变化，快照比对不命中 → 每次全量渲染（必要开销）；
// 内容定格后自动开始命中 → 历史消息渲染开销降为字符串比较。
const MD_RENDER_CACHE_LIMIT = 500; // 防呆上限：极端长对话下整表重建，避免内存无限增长
const mdRenderCache = new Map<string, { content: string; html: string }>();

/**
 * 检测未闭合代码围栏（方案 C-⑦：流式中间态降级）：
 * 流式中 fence 尚未闭合时，markdown-it 会把后续所有内容当作代码块渲染到文末，
 * 与闭合后的最终布局存在差异且可能引发跳动；渲染前在副本末尾补一个闭合围栏，
 * 让中间态与最终态的块结构一致。简化实现：按行统计 ``` 开头行数的奇偶，
 * 四反引号嵌套等边缘场景不处理（AI 输出中极罕见）。仅影响渲染副本，不污染原内容。
 */
function hasUnclosedFence(src: string): boolean {
  let count = 0;
  for (const line of src.split('\n')) {
    if (/^\s*```/.test(line)) count++;
  }
  return count % 2 === 1;
}

/** 渲染消息 markdown（带缓存）。模板专用，替代直接调用 md.render */
function renderMessageContent(msg: Message): string {
  const hit = mdRenderCache.get(msg.id);
  if (hit && hit.content === msg.content) {
    return hit.html;
  }
  // 未闭合 fence 补全：确定性变换，相同 content 产出相同 html，不影响缓存正确性
  const source = hasUnclosedFence(msg.content) ? msg.content + '\n```' : msg.content;
  const html = md.render(source);
  if (mdRenderCache.size >= MD_RENDER_CACHE_LIMIT) {
    mdRenderCache.clear();
  }
  mdRenderCache.set(msg.id, { content: msg.content, html });
  return html;
}

/** 清空渲染缓存（切换会话时调用，避免不同会话的 msg.id 撞 key） */
function clearMdRenderCache() {
  mdRenderCache.clear();
}

// ===== HITL 详情块 markdown 渲染缓存（方案②）=====
// 与消息级缓存同理：HITL 面板存续期间的响应式更新不重复 parse + render。
// 详情块数量少（通常 ≤3 块），缓存上限取小值即可。
const hitlDetailRenderCache = new Map<string, string>();

/**
 * 渲染 HITL 详情块内容为 markdown HTML。
 * 安全：复用消息正文的 md 实例（html:false 禁用原始 HTML 注入，XSS 防护同级），
 * 自定义 fence / link / code_inline 规则自动生效（代码块带语言标签+复制按钮）。
 */
function renderHITLDetail(detail: HITLDetail): string {
  const hit = hitlDetailRenderCache.get(detail.content);
  if (hit) return hit;
  const html = md.render(detail.content);
  if (hitlDetailRenderCache.size >= 16) {
    hitlDetailRenderCache.clear();
  }
  hitlDetailRenderCache.set(detail.content, html);
  return html;
}

// ===== 交接详情 Drawer markdown 渲染（复用 renderHITLDetail 同构模式）=====
// Agent 的 content / heartbeatThinking 均为 markdown 输出，纯文本展示会暴露语法符号。
// Drawer 单次只展示一条交接的两段文本，缓存上限 8 足够（关闭 Drawer 时可整体丢弃）。
const handoffDetailRenderCache = new Map<string, string>();

/**
 * 渲染交接详情文本为 markdown HTML。
 * 安全：复用消息正文的 md 实例（html:false 禁用原始 HTML 注入，XSS 防护同级），
 * 自定义 fence / link / code_inline 规则自动生效（代码块带语言标签+复制按钮）。
 */
function renderHandoffMarkdown(text: string): string {
  const hit = handoffDetailRenderCache.get(text);
  if (hit) return hit;
  const html = md.render(text);
  if (handoffDetailRenderCache.size >= 8) {
    handoffDetailRenderCache.clear();
  }
  handoffDetailRenderCache.set(text, html);
  return html;
}

// ===== 流式 chunk rAF 合并（性能优化） =====
// 背景：llm-chunk 高频到达（每个 chunk 都触发响应式更新 → 整条消息重新 markdown 渲染），
// O(n²) 开销随回复变长线性恶化。策略：chunk 先累积到缓冲区，每帧（requestAnimationFrame）
// 最多 commit 一次；onDone 时同步 flush 保证落库内容完整。
// 注意：Electron 窗口最小化时 rAF 暂停，内容仅延迟显示不丢失（flush 兜底在 onDone）。
let pendingChunkText = '';
let chunkFlushScheduled = false;

/** 将缓冲的 chunk 文本追加到最后一条 assistant 消息（rAF 回调 / onDone 同步调用） */
function flushPendingChunks() {
  chunkFlushScheduled = false;
  if (!pendingChunkText) return;
  const text = pendingChunkText;
  pendingChunkText = '';
  const lastMsg = messages.value[messages.value.length - 1];
  if (lastMsg && lastMsg.role === 'assistant') {
    lastMsg.content += text;
    scrollToBottom();
  }
  // 无 assistant 目标消息时丢弃缓冲（与原逻辑一致：chunk 仅在存在 assistant 消息时追加）
}

// ===== 聊天内 mermaid 懒加载渲染（方案 C-⑥） =====
// fence rule 将 ```mermaid 输出为 .md-mermaid 占位（内含源码 pre），本函数在
// 消息完成后（onDone / 历史加载）扫描未渲染的占位块，懒加载 mermaid 库渲染为 SVG。
// 不在流式期间触发：源码不全时 mermaid 必然解析失败，且 done 标记会阻止完成后重试。
// 复用 Task Workspace Mermaid Widget 的同款方案：动态 import 不进主 bundle、
// strict 安全级、主题跟随（observer 监听 html class 切换后重渲染）。
let mermaidRenderSeq = 0;
let mermaidThemeObserver: MutationObserver | null = null;

/** 扫描消息容器内未渲染的 mermaid 占位块并渲染（幂等，可安全重复调用） */
async function renderMermaidBlocks() {
  const container = messagesContainerRef.value;
  if (!container) return;
  const blocks = container.querySelectorAll<HTMLElement>('.md-mermaid:not([data-mm-done])');
  if (!blocks.length) return;

  let mermaidLib: any;
  try {
    // 动态 import：mermaid ~2MB，仅在首次出现 mermaid 图表时加载
    mermaidLib = (await import('mermaid')).default;
    mermaidLib.initialize({
      startOnLoad: false,
      // strict 模式对 SVG 消毒，防注入
      securityLevel: 'strict',
      theme: document.documentElement.getAttribute('data-theme') !== 'dark' ? 'default' : 'dark',
    });
  } catch (err) {
    console.error('[ChatWindow] mermaid 库加载失败:', err);
    return; // 库加载失败不标记 done，下次触发时重试
  }

  for (const block of Array.from(blocks)) {
    const el = block as HTMLElement;
    // data-src 在 attribute 解析时已反转义，直接得到原始源码
    const src = el.getAttribute('data-src') || '';
    if (!src.trim()) {
      el.setAttribute('data-mm-done', '1');
      continue;
    }
    try {
      mermaidRenderSeq++;
      const chartId = `chat-mermaid-${mermaidRenderSeq}`;
      const { svg } = await mermaidLib.render(chartId, src);
      el.innerHTML = svg;
      el.setAttribute('data-mm-done', '1');
      // mermaid 渲染失败时可能在 body 留下临时错误元素（社区已知问题），防御性清理
      const orphan = document.getElementById(`d${chartId}`);
      if (orphan) orphan.remove();
    } catch (err) {
      // 语法错误：标记已处理避免反复重试，保留源码占位供用户阅读/复制
      el.setAttribute('data-mm-done', '1');
      el.classList.add('md-mermaid-error');
      console.error('[ChatWindow] mermaid 图表渲染失败:', err);
    }
  }
}

/** 主题切换时重渲染已完成的 mermaid 图表（SVG 不消费 CSS 变量，需换主题重绘） */
function resetRenderedMermaid() {
  const container = messagesContainerRef.value;
  if (!container) return;
  // 仅重置已成功渲染（存在 SVG）的块；失败块保持源码降级显示，不重试
  container.querySelectorAll<HTMLElement>('.md-mermaid[data-mm-done]').forEach((el) => {
    if (el.querySelector('svg')) {
      el.removeAttribute('data-mm-done');
    }
  });
  renderMermaidBlocks();
}

const inputValue = ref('');
const inputRef = ref<HTMLTextAreaElement | null>(null);
const isLoading = ref(false);
const messagesEndRef = ref<HTMLElement | null>(null);

// Agent 步骤追踪
const currentAgentSteps = ref<AgentStepDisplay[]>([]);
const agentStepsExpanded = ref(true);
// ★ P1 进度反馈：当前工具执行时长（毫秒），由 tool_progress 心跳更新
// tool_call 时置 null，tool_progress 时更新，tool_result 时置 null
// getAgentProgressText 读取此值展示"调用工具: xxx...（已 Xs）"
const currentToolElapsed = ref<number | null>(null);

// 安全超时：防止 isLoading 卡在 true 导致输入框永久禁用
// 采用空闲超时策略：每次收到 Agent 活动事件（agent-status / llm-chunk）时重置计时器
// 仅在 Agent 真正无响应时才触发，不会因复杂多步任务耗时长而误超时
let loadingSafetyTimer: ReturnType<typeof setTimeout> | null = null;
const LOADING_SAFETY_TIMEOUT = 120_000; // 120 秒空闲超时

/** 重置安全超时计时器，每次 Agent 有活动时调用 */
function resetSafetyTimer() {
  // HITL 等待期间不重置安全超时，避免用户还在思考时触发超时
  if (!isLoading.value || isWaitingHITL.value) return;
  if (loadingSafetyTimer) {
    clearTimeout(loadingSafetyTimer);
  }
  loadingSafetyTimer = setTimeout(() => {
    if (isLoading.value) {
      console.warn('[ChatWindow] Loading safety timeout triggered (idle timeout), resetting isLoading');
      // 仅重置 loading 状态以恢复 UI 交互，不破坏步骤数据和 session 关联
      isLoading.value = false;
    }
  }, LOADING_SAFETY_TIMEOUT);
}

function setLoading(loading: boolean) {
  isLoading.value = loading;
  if (loading) {
    resetSafetyTimer();
  } else {
    // isLoading 设为 false 时，清除安全计时器
    if (loadingSafetyTimer) {
      clearTimeout(loadingSafetyTimer);
      loadingSafetyTimer = null;
    }
  }
}
const messagesContainerRef = ref<HTMLElement | null>(null);
const generatingSessionId = ref<string | null>(null);

/** 中断当前正在进行的 AI 生成 */
async function stopGeneration() {
  if (!isLoading.value) return;
  try {
    await window.electron.llm.chatAbort();
  } catch (err) {
    console.error('[ChatWindow] Failed to abort generation:', err);
  }
  // 状态清理由 onDone 回调完成，此处无需额外操作
}

// Model selection state
const providerId = ref('');
const providerName = ref('');
const availableModels = ref<string[]>([]);
const currentModel = ref('');
const showModelSelector = ref(false);
// 是否存在启用的模型服务商：false 时顶部显示兜底引导条（行动入口）
const hasActiveProvider = ref(true);

// Profile display state (read-only, switching is only in Settings)
const activeProfileName = ref('');
const activeProfileAvatar = ref('🤖');

// Vault (笔记仓库) 状态
const vaultReady = ref(false);
const selectedNotePath = ref<string | null>(null);
const selectedNoteTitle = ref<string>('');

// 将当前选中笔记路径暴露给 variable-parser 的 fillSystemVariables
watch(selectedNotePath, (path) => {
  (window as any).__kikoActiveNotePath = path;
}, { immediate: true });
const showNoteSidebar = ref(false);
const noteSidebarNotes = ref<{ title: string; path: string; wordCount: number; modifiedAt: string }[]>([]);
const noteSidebarFolders = ref<string[]>([]);
const noteSidebarFolderPath = ref<string>('');
const noteSidebarSearchQuery = ref('');

// ===== 笔记抽屉（方案 B · 索引台账）交互状态 =====
/** 排序：最近修改保留后端顺序（按 modifiedAt 倒序），标题 A–Z 仅本地重排 */
const noteSidebarSortMode = ref<'date' | 'title'>('date');
/** 键盘游标序号（-1 = 尚未定位，↑↓ 从 0 开始） */
const noteSidebarCursor = ref(-1);
/** 加载态：打开 / 切目录 / 搜索时显示骨架，避免闪空列表 */
const noteSidebarLoading = ref(false);
/** 「其余 N」抽屉索引浮层的开关与本地筛选词 */
const noteFolderPopOpen = ref(false);
const noteFolderFilter = ref('');
/** 打开抽屉后自动聚焦，键盘操作可立即开始 */
const noteSearchInputRef = ref<HTMLInputElement | null>(null);
/** 请求序号：快速输入 / 连续切目录时丢弃过期响应，避免旧结果覆盖新结果 */
let noteSidebarRequestSeq = 0;

/** 行内最多直接展示的文件夹数，其余收进「其余 N」浮层（设计系统 3.6 密度降级） */
const NOTE_FOLDER_INLINE_MAX = 3;
const visibleSidebarFolders = computed(() => noteSidebarFolders.value.slice(0, NOTE_FOLDER_INLINE_MAX));
const hiddenSidebarFolderCount = computed(() => Math.max(0, noteSidebarFolders.value.length - NOTE_FOLDER_INLINE_MAX));
const filteredSidebarFolders = computed(() => {
  const q = noteFolderFilter.value.trim().toLowerCase();
  const list = noteSidebarFolders.value.map((name, idx) => ({ name, no: idx + 1 }));
  return q ? list.filter(f => f.name.toLowerCase().includes(q)) : list;
});

/** 是否处于搜索态：搜索是全局的，路径条与抽屉标签都要让位给范围行 */
const noteSidebarSearching = computed(() => noteSidebarSearchQuery.value.trim().length > 0);

/** 展示顺序：标题排序不改原数组，切回「最近修改」即恢复后端顺序 */
const displayedSidebarNotes = computed(() => {
  if (noteSidebarSortMode.value !== 'title') return noteSidebarNotes.value;
  return [...noteSidebarNotes.value].sort((a, b) => a.title.localeCompare(b.title, 'zh-Hans-CN'));
});

/** 路径分段：mono 轨迹与逐级返回共用 */
const sidebarFolderSegments = computed(() => noteSidebarFolderPath.value.split('/').filter(Boolean));

/** 位次补零：台账编号统一两位 */
function padNoteNo(n: number): string {
  return String(n).padStart(2, '0');
}

/** modifiedAt 是 ISO 字符串，格式化成 MM/DD；无效值降级为「—」 */
function formatNoteDate(value: string): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return `${padNoteNo(d.getMonth() + 1)}/${padNoteNo(d.getDate())}`;
}

/** 点击浮层外部收起「其余 N」清单（浮层内部点击由 @click.stop 挡住） */
function handleNoteFolderDocClick(e: MouseEvent) {
  if (!noteFolderPopOpen.value) return;
  if ((e.target as HTMLElement)?.closest?.('.note-folder-more-wrap')) return;
  noteFolderPopOpen.value = false;
}
onMounted(() => document.addEventListener('click', handleNoteFolderDocClick));

/**
 * mini 快捷输入注入（P2）
 *
 * 主进程把 mini 输入的文本经 chat:inject-input 投递过来：
 * - 先写入输入框，即使当前正在生成也能让用户看到内容；
 * - 仅在空闲时自动发送，生成中交给用户手动确认，避免打断流式输出。
 */
let offInjectInput: (() => void) | null = null;
onMounted(() => {
  try {
    offInjectInput = window.electron?.chat?.onInjectInput(async (data: { text?: string }) => {
      const text = String(data?.text || '').trim();
      if (!text) return;
      inputValue.value = text;
      if (isLoading.value) return;
      await nextTick();
      await sendMessage();
    }) || null;
  } catch (err) {
    // 注入通道不可用不应影响正常输入与发送
    console.warn('[ChatWindow] 注册 mini 输入注入失败:', err);
  }
});
onUnmounted(() => { offInjectInput?.(); });
onUnmounted(() => document.removeEventListener('click', handleNoteFolderDocClick));

// 视觉识别工具状态
const toolboxStore = useToolboxStore();
// 视觉工具是否启用（从工具箱 store 读取）
const visionToolEnabled = computed(() => toolboxStore.enabledMap.get('vision') ?? false);
// 图片上传按钮显示条件：视觉工具已启用（产品已定位为桌面 Agent 产品，Agent 模式常驻）
const showImageButton = computed(() => visionToolEnabled.value);
// 待清理的视觉图片缓存 ID（发送时填充，onDone 回调中清理）
const pendingVisionImageIds = ref<string[]>([]);

// ========== MCP 挂载选择器（T1.6b）==========
// MCP 服务器条目类型（vite-env.d.ts 为模块声明不可跨文件引类型，组件内推断——McpSettings 先例）
type McpServerItem = NonNullable<Awaited<ReturnType<typeof window.electron.mcp.listServers>>['servers']>[number];

// 全量 MCP 服务器列表（含未启用；enabled 全局连接开关与 mounted 会话级挂载分离）
const mcpServers = ref<McpServerItem[]>([]);
// 当前对话已挂载（注入上下文）的服务器名列表（会话级，T1.6a 底座持久化）
const mountedServerNames = ref<string[]>([]);
// 挂载选择 popover 开关
const showMcpPopover = ref(false);
// popover 的 fixed 定位样式（Teleport 到 body 后按按钮位置计算，规避 composer 的 overflow: hidden 裁剪）
const mcpPopoverStyle = ref<Record<string, string>>({});
// 挂载列表当前归属的会话 ID：新会话首条消息落库前后防 watch 重载冲掉本地选择
let mountedLoadedForSession: string | null = null;
// 最近一次成功落库的挂载列表快照：持久化失败时用于回滚本地勾选态（M-11）
let lastPersistedMounted: string[] = [];
// MCP 状态广播退订函数（onUnmounted 时调用防监听器泄漏）
let unsubscribeMcpStatus: (() => void) | null = null;

// 仅已启用（enabled）的服务器参与挂载选择
const mcpEnabledServers = computed(() => mcpServers.value.filter(s => s.enabled));
// MCP 入口按钮显示条件：存在已启用的 MCP 服务器（条件显示惯例同图片按钮）
const showMcpButton = computed(() => mcpEnabledServers.value.length > 0);

// ========== Agent 交接收件箱（心跳等自主路径 → 用户接续）==========
// 交接条目结构见 vite-env.d.ts handoff 段注释
/** 待处理交接数量（收件箱徽标数据源） */
const handoffPendingCount = ref(0);
/** 收件箱 popover 开关 */
const showHandoffPopover = ref(false);
/** 收件箱待处理条目列表 */
const handoffItems = ref<any[]>([]);
/** popover 的 fixed 定位样式（Teleport 到 body，模式同 MCP popover） */
const handoffPopoverStyle = ref<Record<string, string>>({});
/**
 * 待注入的交接事项：点击「接续处理」后暂存，
 * 发送时拼接进最后一条 user 消息 + markInjected，对话完成后 onDone 销账。
 * DB 状态延迟到实际发送才流转，取消 chip 可无损退回收件箱。
 */
const pendingHandoffInjection = ref<{ id: string; title: string; text: string } | null>(null);
/** 交接详情 Drawer 开关（右侧滑动面板，模式同笔记选择侧边栏） */
const showHandoffDrawer = ref(false);
/** Drawer 当前详情：get-context 返回的完整数据（content 全文 + 心跳思考证据） */
const handoffDetail = ref<{ item: any; heartbeatThinking: string | null } | null>(null);
/** 心跳思考证据折叠态（默认收起，避免长思考内容喧宾夺主） */
const handoffThinkingExpanded = ref(false);
/** 详情拉取中（防重复点击，加载态展示） */
const handoffDetailLoading = ref(false);

/** 刷新收件箱待处理数量（徽标数据源，静默降级不打断主流程） */
async function refreshHandoffCount(): Promise<void> {
  try {
    const res = await window.electron.handoff.pendingCount();
    if (res.success) handoffPendingCount.value = res.count;
  } catch (err) {
    console.error('获取交接待处理数量失败:', err);
  }
}

/** 加载收件箱待处理条目列表 */
async function loadHandoffItems(): Promise<void> {
  try {
    const res = await window.electron.handoff.list({ status: 'pending' });
    if (res.success) handoffItems.value = res.items;
  } catch (err) {
    console.error('加载交接列表失败:', err);
  }
}

/** 格式化交接条目时间（相对化描述：今天显示时分，更早显示日期） */
function formatHandoffTime(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  return sameDay
    ? d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });
}

/** 切换收件箱 popover（fixed 定位模式同 MCP popover） */
function toggleHandoffPopover(): void {
  showHandoffPopover.value = !showHandoffPopover.value;
  if (showHandoffPopover.value) {
    loadHandoffItems();
    // Teleport 到 body 后需 fixed 定位：向上弹出、左对齐入口按钮（留 8px 间距）
    const btn = document.querySelector('.handoff-entry .attachment-btn');
    if (btn) {
      const rect = btn.getBoundingClientRect();
      handoffPopoverStyle.value = {
        left: `${Math.max(8, rect.left)}px`,
        bottom: `${window.innerHeight - rect.top + 8}px`,
      };
    }
  }
}

/** 接续处理：拉取交接背景（含关联心跳日志），暂存待发送注入（不立即变更 DB 状态） */
async function injectHandoffItem(item: any): Promise<void> {
  try {
    const res = await window.electron.handoff.getContext(item.id);
    if (!res.success || !res.item) {
      showNotification('获取交接详情失败: ' + (res.error || ''), 'error');
      return;
    }
    // 拼接背景块：交接条目 + 心跳日志证据链（注入格式沿用 #CurrentNote 的 contextInjection 惯例）
    let text = `\n\n[Agent 交接事项: ${res.item.title}]\n`;
    text += `类型: ${res.item.type === 'ask' ? '需要你确认或决策' : '通知'}\n`;
    text += `来源: ${res.item.ruleName ? `心跳规则「${res.item.ruleName}」` : res.item.source}\n`;
    text += `时间: ${new Date(res.item.createdAt).toLocaleString('zh-CN')}\n`;
    text += `内容:\n${res.item.content}`;
    if (Array.isArray(res.item.suggestedActions) && res.item.suggestedActions.length > 0) {
      text += `\nAgent 建议的操作: ${res.item.suggestedActions.join('、')}`;
    }
    if (res.heartbeatThinking) {
      text += `\n\n[该 Agent 最近一次自主执行的完整输出]\n${res.heartbeatThinking}`;
    }
    text += `\n[End Agent 交接事项]\n请基于以上交接背景协助我处理这个事项。`;

    pendingHandoffInjection.value = { id: item.id, title: item.title, text };
    showHandoffPopover.value = false;
    // 本地即时移除（DB 状态在发送时才标 injected，取消 chip 无损退回）
    handoffItems.value = handoffItems.value.filter(i => i.id !== item.id);
    handoffPendingCount.value = Math.max(0, handoffPendingCount.value - 1);
  } catch (err: any) {
    showNotification('接续失败: ' + err.message, 'error');
  }
}

/**
 * 接收仪表盘「接续处理」请求（window 自定义事件）
 * 复用收件箱同一套注入流程：getContext 拼接背景 → 暂存待发送 chip
 */
function handleDashboardInjectHandoff(e: Event): void {
  const detail = (e as CustomEvent).detail;
  if (detail && detail.id) {
    injectHandoffItem({ id: detail.id, title: detail.title || '' });
  }
}

/** 忽略交接事项（dismissed 后心跳侧不再注入该条） */
async function dismissHandoffItem(id: string): Promise<void> {
  try {
    const res = await window.electron.handoff.markDismissed(id);
    if (res.success) {
      handoffItems.value = handoffItems.value.filter(i => i.id !== id);
      handoffPendingCount.value = Math.max(0, handoffPendingCount.value - 1);
    } else {
      showNotification('忽略失败: ' + (res.error || ''), 'error');
    }
  } catch (err: any) {
    console.error('忽略交接事项失败:', err);
  }
}

/**
 * 打开交接详情 Drawer：拉取完整上下文（content 全文 + 心跳思考证据）。
 * 解决 popover 仅显示标题、看不到完整交接内容的体验缺口。
 */
async function openHandoffDetail(item: any): Promise<void> {
  if (handoffDetailLoading.value) return; // 加载中防重复点击
  handoffDetailLoading.value = true;
  showHandoffPopover.value = false; // 切换到详情视图，关闭 popover
  try {
    const res = await window.electron.handoff.getContext(item.id);
    if (!res.success || !res.item) {
      showNotification('获取交接详情失败: ' + (res.error || ''), 'error');
      return;
    }
    handoffDetail.value = { item: res.item, heartbeatThinking: res.heartbeatThinking ?? null };
    handoffThinkingExpanded.value = false; // 每次打开重置折叠态
    showHandoffDrawer.value = true;
  } catch (err: any) {
    showNotification('获取交接详情失败: ' + err.message, 'error');
  } finally {
    handoffDetailLoading.value = false;
  }
}

/** 关闭详情 Drawer（纯查看行为，无任何状态副作用） */
function closeHandoffDrawer(): void {
  showHandoffDrawer.value = false;
  handoffDetail.value = null;
}

/** Drawer 内接续处理：先关 Drawer 再复用 popover 的注入逻辑（chip 挂载输入框） */
async function injectHandoffFromDrawer(): Promise<void> {
  if (!handoffDetail.value) return;
  const target = handoffDetail.value.item;
  closeHandoffDrawer();
  await injectHandoffItem(target);
}

/** Drawer 内忽略：先关 Drawer 再复用 popover 的忽略逻辑（dismissed 销账） */
async function dismissHandoffFromDrawer(): Promise<void> {
  if (!handoffDetail.value) return;
  const id = handoffDetail.value.item.id;
  closeHandoffDrawer();
  await dismissHandoffItem(id);
}

/** 切换心跳思考证据折叠态 */
function toggleHandoffThinking(): void {
  handoffThinkingExpanded.value = !handoffThinkingExpanded.value;
}

/** 取消待注入的交接（chip 移除：条目无损退回收件箱） */
function cancelHandoffInjection(): void {
  if (!pendingHandoffInjection.value) return;
  pendingHandoffInjection.value = null;
  // 状态未落库，直接重拉保证列表与徽标一致
  loadHandoffItems();
  refreshHandoffCount();
}

/** 拉取 MCP 服务器列表（静默刷新入口按钮显隐与 popover 数据） */
async function refreshMcpServers(): Promise<void> {
  try {
    const res = await window.electron.mcp.listServers();
    if (res.success && Array.isArray(res.servers)) {
      mcpServers.value = res.servers;
    }
  } catch (err) {
    // 拉取失败静默降级（入口按钮保持原状），不打断聊天主流程
    console.error('加载 MCP 服务器列表失败:', err);
  }
}

/** 加载指定对话的挂载列表（切换对话 / 组件初始化时调用） */
async function loadMountedServers(convId: string | null): Promise<void> {
  if (!convId) {
    // 新对话默认不挂载任何 MCP 服务（T1.6 设计决策）
    mountedServerNames.value = [];
    mountedLoadedForSession = null;
    lastPersistedMounted = [];
    return;
  }
  // 归属守卫：本地态已属于目标会话（新会话首条消息刚落库）时跳过，防并发覆盖
  if (mountedLoadedForSession === convId) return;
  try {
    const res = await window.electron.mcp.getMountedServers(convId);
    if (res.success && Array.isArray(res.servers)) {
      mountedServerNames.value = res.servers;
      lastPersistedMounted = [...res.servers];
      mountedLoadedForSession = convId;
    }
  } catch (err) {
    console.error('加载 MCP 挂载列表失败:', err);
  }
}

/** 将当前挂载选择落库（会话级持久化，下一轮对话注入生效） */
async function persistMountedServers(convId: string): Promise<void> {
  try {
    // 先标记归属再落库：即使 watch 并发触发 loadMountedServers 也会因归属一致跳过
    mountedLoadedForSession = convId;
    // 修复：mountedServerNames.value 是 Vue 深层响应式的 Proxy 数组，
    // 直接传给 ipcRenderer.invoke 会因 structured clone 无法序列化 Proxy 而
    // 抛 "An object could not be cloned"（曾被 catch 静默吞掉，导致挂载从未落库）。
    // 展开为普通数组（元素为 string 原始值）后再传 IPC
    const plain = [...mountedServerNames.value];
    await window.electron.mcp.setMountedServers(convId, plain);
    // 落库成功才更新快照（M-11）
    lastPersistedMounted = [...plain];
  } catch (err) {
    console.error('保存 MCP 挂载列表失败:', err);
    // M-11：失败不能再静默。回滚本地勾选态，避免"界面已勾选但实际未保存"的假象
    mountedServerNames.value = [...lastPersistedMounted];
    showNotification(
      `保存 MCP 挂载列表失败：${err instanceof Error ? err.message : String(err)}`,
      'error'
    );
  }
}

/** 切换某服务器的挂载状态（popover 勾选行 / chip 移除按钮共用） */
async function toggleMountedServer(name: string): Promise<void> {
  mountedServerNames.value = mountedServerNames.value.includes(name)
    ? mountedServerNames.value.filter(n => n !== name)
    : [...mountedServerNames.value, name];
  // 已有会话：立即落库；新对话（sessionId 为 null）：保留本地选择，首条消息发送时落库
  if (props.sessionId) {
    await persistMountedServers(props.sessionId);
  }
}

/** MCP 挂载 popover 开关（打开时刷新服务器列表 + 按按钮位置计算 fixed 定位） */
function toggleMcpPopover(): void {
  showMcpPopover.value = !showMcpPopover.value;
  if (showMcpPopover.value) {
    refreshMcpServers();
    // Teleport 到 body 后需 fixed 定位：向上弹出、左对齐入口按钮（留 8px 间距），
    // left 下限 8px 防窄窗口时溢出视口左缘
    const btn = document.querySelector('.mcp-entry .attachment-btn');
    if (btn) {
      const rect = btn.getBoundingClientRect();
      mcpPopoverStyle.value = {
        left: `${Math.max(8, rect.left)}px`,
        bottom: `${window.innerHeight - rect.top + 8}px`,
      };
    }
  }
}

/** 窗口尺寸变化时关闭 MCP popover（fixed 定位基于旧视口计算会偏移，重开即重算） */
function handleWindowResizeClose() {
  if (showMcpPopover.value) showMcpPopover.value = false;
}

/** popover 服务器行的连接状态点 class（已连接绿 / 连接中琥珀 / 其他中性） */
function mcpStatusDotClass(s: McpServerItem): string {
  if (s.status === 'connected') return 'ok';
  if (s.status === 'connecting') return 'busy';
  return 'bad';
}

/** popover 服务器行的连接状态文字 */
function mcpStatusText(s: McpServerItem): string {
  switch (s.status) {
    case 'connected': return '已连接';
    case 'connecting': return '连接中';
    case 'error': return '连接失败';
    default: return '未连接';
  }
}

// HITL (Human-in-the-Loop) 状态
const hitlRequest = ref<HITLRequest | null>(null);
const hitlInputValue = ref('');
const hitlSelectedOption = ref('');

// ★ 会话级「自动确认」开关：仅存内存，切换会话各自独立，应用重启后重置为关闭
const autoConfirmEnabled = ref(false);
const autoConfirmBySession = new Map<string, boolean>();
/** 新会话尚未分配 id 时使用 draft 键，创建会话后再把选择迁移过去 */
const autoConfirmKey = computed(() => props.sessionId ?? '__draft__');

function toggleAutoConfirm() {
  autoConfirmEnabled.value = !autoConfirmEnabled.value;
  autoConfirmBySession.set(autoConfirmKey.value, autoConfirmEnabled.value);
}

// 切换会话时恢复该会话的开关状态（没有记录则默认关闭）
watch(() => props.sessionId, (id) => {
  autoConfirmEnabled.value = autoConfirmBySession.get(id ?? '__draft__') ?? false;
}, { immediate: true });

/** 是否正在等待 HITL 用户响应 */
const isWaitingHITL = computed(() => hitlRequest.value !== null);

// ========== 上下文容量管理（L1 被动预警）==========
// 展示口径以主进程的 context-usage 事件为准：它统计的是真实请求体
// （含 system prompt、记忆注入、工具 schema、Agent 工具结果），远大于界面可见文本；
// 尚未收到事件时退回「可见文本字符数」的保守估算（1 字≈1 token、128K 窗口）。
const contextUsage = ref<{ tokens: number; contextWindow: number; source: 'estimate' | 'usage'; iteration?: number } | null>(null);

/** 可见文本字符数：仅在主进程数据到达前作为兜底口径 */
const contextCharCount = computed(() => {
  return messages.value.reduce((sum, m) => sum + (m.content?.length || 0), 0);
});

/** 占窗口百分比；无数据时返回 null */
const contextPercent = computed(() => {
  const usage = contextUsage.value;
  if (!usage || !(usage.contextWindow > 0)) return null;
  return Math.round((usage.tokens / usage.contextWindow) * 100);
});

// 容量级别：有主进程用量时按窗口百分比（50% 提示 / 75% 警告）
// 兜底口径按保守假设判断（6.4 万字符≈50%、9.6 万≈75% 的 128K 窗口）
const contextLevel = computed<'normal' | 'notice' | 'warning'>(() => {
  const percent = contextPercent.value;
  if (percent === null) {
    const count = contextCharCount.value;
    if (count > 96000) return 'warning';
    if (count > 64000) return 'notice';
    return 'normal';
  }
  if (percent >= 75) return 'warning';
  if (percent >= 50) return 'notice';
  return 'normal';
});

// 兜底口径使用的窗口假设（与主进程对未知模型的默认值保持一致）
const FALLBACK_CONTEXT_WINDOW = 128000;

/**
 * 会话内上下文用量的历史峰值。
 * 工具调用结果只存在于当轮 Agent 循环、不会写入会话历史，因此下一轮的真实请求可能更小；
 * 记录峰值可避免指示器出现「倒退」错觉，也更接近用户对「对话累计变长」的直觉。
 */
const contextPeakTokens = ref(0);

/** 环形指示器的占用比例（0–100）：优先真实用量，无数据时按可见文本兜底 */
const contextRingPercent = computed(() => {
  const percent = contextPercent.value;
  if (percent !== null) return Math.min(100, Math.max(0, percent));
  return Math.min(100, Math.max(0, (contextCharCount.value / FALLBACK_CONTEXT_WINDOW) * 100));
});

/** token 数紧凑显示：12.3K / 1M */
function formatCompactTokens(tokens: number): string {
  if (tokens >= 1000000) return (tokens / 1000000).toFixed(1).replace(/\.0$/, '') + 'M';
  if (tokens >= 1000) return (tokens / 1000).toFixed(1).replace(/\.0$/, '') + 'K';
  return String(tokens);
}

/**
 * 悬浮说明文案：默认不展示任何数字（避免上下文焦虑），
 * 仅在鼠标移入 / 键盘聚焦时给出用量、口径、轮次与峰值。
 */
const contextTooltip = computed(() => {
  const usage = contextUsage.value;
  if (!usage) {
    return '发送消息后按真实上下文用量统计';
  }

  const percent = Math.round((usage.tokens / usage.contextWindow) * 100);
  const parts = [
    `上下文 ${formatCompactTokens(usage.tokens)} / ${formatCompactTokens(usage.contextWindow)}（${percent}%）`,
    usage.source === 'usage' ? '实测' : '估算',
  ];
  if (usage.iteration) parts.push(`第 ${usage.iteration} 轮`);
  // 峰值只在高于当前值时展示，避免重复信息
  if (contextPeakTokens.value > usage.tokens) {
    parts.push(`峰值 ${formatCompactTokens(contextPeakTokens.value)}`);
  }

  const prefix = contextLevel.value === 'warning'
    ? '上下文偏满，建议新建对话 · '
    : contextLevel.value === 'notice'
      ? '对话较长 · '
      : '';
  return `${prefix}${parts.join(' · ')}`;
});

// ========== 说明气泡（悬浮/聚焦显示）==========
// composer 容器带 overflow: hidden，气泡必须 Teleport 到 body 才能不被裁剪
const contextTipVisible = ref(false);
const contextTipPos = ref({ left: 0, top: 0 });

/** 显示说明气泡：按指示器位置向上居中定位 */
function showContextTip(e: Event) {
  const target = e.currentTarget as HTMLElement | null;
  if (!target) return;
  const rect = target.getBoundingClientRect();
  contextTipPos.value = { left: rect.left + rect.width / 2, top: rect.top - 8 };
  contextTipVisible.value = true;
}

/** 隐藏说明气泡 */
function hideContextTip() {
  contextTipVisible.value = false;
}

/** 用户响应 HITL 请求 */
async function respondHITL(approved: boolean) {
  if (!hitlRequest.value) return;

  const response: HITLResponse = {
    id: hitlRequest.value.id,
    approved,
    value: hitlRequest.value.type === HITLType.INPUT
      ? hitlInputValue.value
      : hitlRequest.value.type === HITLType.SELECT
        ? hitlSelectedOption.value
        : undefined,
  };

  try {
    await window.electron.llm.respondHITL(response);
  } catch (err) {
    console.error('[ChatWindow] Failed to send HITL response:', err);
  }

  // 清空 HITL 状态
  hitlRequest.value = null;
  hitlInputValue.value = '';
  hitlSelectedOption.value = '';
}

// 附件状态
const attachments = ref<Attachment[]>([]);
const MAX_ATTACHMENTS = 5;

// ========== 附件 token 预算（按模型上下文窗口自适应） ==========
/** 附件预算占模型窗口的比例：小窗口更保守，大窗口给 40% */
const ATTACHMENT_BUDGET_RATIO_SMALL = 0.35;
const ATTACHMENT_BUDGET_RATIO = 0.4;
/** 预算下限/上限（tokens）：兼顾 32K 小模型与 1M 大模型的单轮成本 */
const ATTACHMENT_BUDGET_MIN_TOKENS = 8000;
const ATTACHMENT_BUDGET_MAX_TOKENS = 120000;
/** 当前模型上下文窗口（tokens），由主进程 resolveContextWindow 解析；默认 128K */
const modelContextWindow = ref(128000);

/**
 * 是否存在仍在解析中的附件
 * 解析完成前正文为空，此时发送会因 status !== 'ready' 被静默丢弃，故禁止发送
 */
const hasPendingAttachments = computed(() => attachments.value.some(a => a.status === 'loading'));

/** 附件 token 预算：窗口 ≤64K 取 35%，其余取 40%，并夹在上下限之间 */
const attachmentTokenBudget = computed(() => {
  const win = modelContextWindow.value;
  const ratio = win <= 64000 ? ATTACHMENT_BUDGET_RATIO_SMALL : ATTACHMENT_BUDGET_RATIO;
  return Math.min(
    ATTACHMENT_BUDGET_MAX_TOKENS,
    Math.max(ATTACHMENT_BUDGET_MIN_TOKENS, Math.floor(win * ratio))
  );
});

/** 已挂载附件占用的 token 估算（文本按 CJK/ASCII 加权，图片 1024/张，与主进程口径一致） */
const mountedAttachmentTokens = computed(() =>
  attachments.value.reduce((sum, a) => {
    if (a.status !== 'ready') return sum;
    return sum + (a.isImage ? 1024 : (a.tokenEstimate || 0));
  }, 0)
);

/** 附件是否超出当前模型的预算 */
const attachmentBudgetExceeded = computed(
  () => mountedAttachmentTokens.value > attachmentTokenBudget.value
);

/**
 * 估算文本 token 数（CJK ≈ 1 token/字，其余 ≈ 4 字符/token）
 * 与 electron/context-usage.ts 的 estimateTextTokens 同一口径；
 * 渲染进程无法直接引用主进程模块，故保留纯函数副本（改动时需两边同步）
 */
function estimateTextTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    const isCjk =
      (cp >= 0x2e80 && cp <= 0xa4cf) ||
      (cp >= 0xac00 && cp <= 0xd7af) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe30 && cp <= 0xfe4f) ||
      (cp >= 0xff00 && cp <= 0xffef) ||
      (cp >= 0x1f300 && cp <= 0x1faff);
    if (isCjk) cjk++;
    else other++;
  }
  return cjk + Math.ceil(other / 4);
}

/** 按当前模型解析上下文窗口，刷新附件预算（模型切换/服务商更新时生效） */
async function refreshAttachmentBudget(): Promise<void> {
  try {
    const res = await window.electron.llm.resolveContextWindow(currentModel.value || undefined);
    if (res.success && res.contextWindow) {
      modelContextWindow.value = res.contextWindow;
    }
  } catch (err) {
    // 解析失败保留默认窗口，不影响附件挂载
    console.warn('[ChatWindow] 解析模型上下文窗口失败:', err);
  }
}

// 模型变化（首次加载 / 手动切换 / 服务商更新）时重新计算附件预算
watch(currentModel, () => {
  void refreshAttachmentBudget();
}, { immediate: true });

/** 新建对话：生成中禁止（当前为单流架构，不支持并行会话，实际禁用逻辑在按钮 disabled 上，此处兜底） */
function handleNewSession() {
  if (isLoading.value) return;
  emit('new-session');
}

// Generic Input Modal State
const showInputModal = ref(false);
const inputModalTitle = ref('');
const inputModalPlaceholder = ref('');
const inputModalValue = ref('');
let inputModalResolve: ((value: string | null) => void) | null = null;

// Command Suggestion State
const showCommandSuggestions = ref(false);
const suggestionPosition = ref({ top: 0, left: 0 });
const suggestions = ref<{ label: string; value: string; type?: string; command?: QuickCommand }[]>([
  { label: 'Current Note', value: '#CurrentNote', type: 'context' }
]);
const activeSuggestionIndex = ref(0);

// 多变量结构化表单状态
const activeCommandForm = ref<CommandFormState | null>(null);

function openInputModal(title: string, placeholder: string): Promise<string | null> {
  inputModalTitle.value = title;
  inputModalPlaceholder.value = placeholder;
  inputModalValue.value = '';
  showInputModal.value = true;
  return new Promise((resolve) => {
    inputModalResolve = resolve;
  });
}

function handleModalConfirm() {
  if (inputModalResolve) {
    inputModalResolve(inputModalValue.value);
    inputModalResolve = null;
  }
  showInputModal.value = false;
}

function handleModalCancel() {
  if (inputModalResolve) {
    inputModalResolve(null);
    inputModalResolve = null;
  }
  showInputModal.value = false;
}

const showToast = ref(false);
const toastMessage = ref('');
const toastType = ref<'success' | 'error'>('success');

watch(() => props.sessionId, async (newId) => {
  // 切换对话：上下文用量属于会话级数据，先清空（收到该会话首次请求事件后重新填充）
  contextUsage.value = null;
  // 峰值同样按会话隔离，避免把上一个会话的水位带到新会话
  contextPeakTokens.value = 0;
  // T1.6b：切换对话时重新加载该对话的 MCP 挂载列表（与附件清理同惯例）
  loadMountedServers(newId);
  if (newId) {
    // 本次发送刚创建的新会话：sendMessage 正在消费 attachments（注入 + 元数据落库），
    // 此处若清空会导致附件在读取前丢失（修复：附件未注入 + 消息气泡无附件标识）。
    // 附件为会话级挂载，不随发送清空，交给切换逻辑按对话恢复
    if (newId === generatingSessionId.value) {
      return;
    }
    // 切换到其他历史对话时才清空附件列表，并恢复该对话已挂载的附件
    attachments.value = [];
    await loadMountedAttachments(newId);
    await loadSession(newId);
  } else {
    // 新建空对话：附件与消息一并清空
    attachments.value = [];
    messages.value = [];
    // 会话清空时同步清空渲染缓存，避免残留旧会话的缓存条目
    clearMdRenderCache();
  }
});

async function loadSession(id: string) {
  setLoading(true);
  // 切换会话：清空渲染缓存，避免不同会话的 msg.id 撞 key 导致串渲染
  clearMdRenderCache();
  try {
    const dbMessages = await window.electron.history.getMessages(id);
    messages.value = dbMessages.map((m: any) => {
      // 从 metadata 中恢复附件元数据
      let attachments: AttachmentMeta[] | undefined;
      if (m.metadata) {
        try {
          const meta = typeof m.metadata === 'string' ? JSON.parse(m.metadata) : m.metadata;
          if (meta.attachments && Array.isArray(meta.attachments)) {
            attachments = meta.attachments;
          }
        } catch { /* ignore parse error */ }
      }
      return {
        id: m.id,
        role: m.role,
        content: m.content,
        attachments,
      };
    });
    scrollToBottom();
    // 历史消息可能含 mermaid 图表，DOM 就绪后渲染
    nextTick(renderMermaidBlocks);
  } catch (err) {
    console.error(err);
    showNotification('Failed to load history', 'error');
  } finally {
    setLoading(false);
  }
}

let toastTimeout: any = null;

function showNotification(message: string, type: 'success' | 'error' = 'success') {
  if (toastTimeout) {
    clearTimeout(toastTimeout);
    toastTimeout = null;
  }
  toastMessage.value = message;
  toastType.value = type;
  showToast.value = true;
  toastTimeout = setTimeout(() => {
    showToast.value = false;
    toastTimeout = null;
  }, 3000);
}

// 快捷指令系统已替代插件系统，初始化在 onMounted 中通过 QuickCommandStore 完成

async function checkVaultStatus() {
  try {
    const ready = await window.electron.vault.isReady();
    vaultReady.value = ready;
  } catch {
    vaultReady.value = false;
  }
}

/** 打开笔记选择侧边栏：重置交互状态，聚焦搜索框让键盘操作可立即开始 */
async function openNoteSidebar() {
  showNoteSidebar.value = true;
  noteSidebarSearchQuery.value = '';
  noteSidebarFolderPath.value = '';
  noteSidebarSortMode.value = 'date';
  noteSidebarCursor.value = -1;
  noteFolderPopOpen.value = false;
  noteFolderFilter.value = '';
  await loadNoteSidebarList();
  await nextTick();
  noteSearchInputRef.value?.focus();
}

/** 关闭笔记选择侧边栏 */
function closeNoteSidebar() {
  showNoteSidebar.value = false;
  noteFolderPopOpen.value = false;
  noteSidebarCursor.value = -1;
}

/** 加载笔记列表（含文件夹）；加载期间显示骨架，失败时退回空列表 */
async function loadNoteSidebarList() {
  const seq = ++noteSidebarRequestSeq;
  noteSidebarLoading.value = true;
  noteSidebarCursor.value = -1;
  try {
    // 加载当前目录下的笔记（后端已按 modifiedAt 倒序）
    const notesRes = await window.electron.vault.listNotes(noteSidebarFolderPath.value || undefined, true);
    if (seq !== noteSidebarRequestSeq) return; // 已有更新的请求，丢弃这次结果
    if (notesRes.success) {
      noteSidebarNotes.value = notesRes.notes || [];
    }
    // 加载文件夹列表
    const foldersRes = await window.electron.vault.listFolders();
    if (seq !== noteSidebarRequestSeq) return;
    if (foldersRes.success) {
      const allFolders: string[] = foldersRes.folders || [];
      // 根据当前路径过滤：只显示当前目录的直属子文件夹
      if (noteSidebarFolderPath.value) {
        const prefix = noteSidebarFolderPath.value + '/';
        noteSidebarFolders.value = allFolders
          .filter(f => f.startsWith(prefix))
          .map(f => f.slice(prefix.length))
          .filter(f => !f.includes('/'));
      } else {
        noteSidebarFolders.value = allFolders.filter(f => !f.includes('/'));
      }
    }
  } catch (err) {
    console.error('加载笔记列表失败:', err);
    // 异常时清空，避免旧目录内容与当前路径错配
    if (seq === noteSidebarRequestSeq) {
      noteSidebarNotes.value = [];
      noteSidebarFolders.value = [];
    }
  } finally {
    // 只有最新请求能结束加载态，避免旧请求提前收掉骨架
    if (seq === noteSidebarRequestSeq) {
      noteSidebarLoading.value = false;
      noteSidebarCursor.value = -1;
    }
  }
}

/** 导航到指定文件夹（folder 为完整相对路径，如 '一级/二级/三级'） */
async function navigateNoteFolder(folder: string) {
  // 如果 folder 不包含 '/'，说明是当前目录下的直属子文件夹名，需要拼接完整路径
  if (folder && !folder.includes('/') && noteSidebarFolderPath.value) {
    noteSidebarFolderPath.value = noteSidebarFolderPath.value + '/' + folder;
  } else {
    noteSidebarFolderPath.value = folder;
  }
  noteSidebarSearchQuery.value = '';
  noteFolderPopOpen.value = false;
  noteFolderFilter.value = '';
  await loadNoteSidebarList();
}

/** 返回上一级：路径去掉最后一段 */
async function navigateNoteParent() {
  const segs = sidebarFolderSegments.value;
  await navigateNoteFolder(segs.slice(0, -1).join('/'));
}

/** 面包屑跳转到第 idx 级（-1 = 仓库根目录） */
async function navigateNoteBreadcrumb(idx: number) {
  const segs = sidebarFolderSegments.value.slice(0, idx + 1);
  await navigateNoteFolder(segs.join('/'));
}

/** 搜索笔记（搜索是全局的，结果会替换当前目录内容） */
async function searchNoteSidebar() {
  if (!noteSidebarSearchQuery.value.trim()) {
    await loadNoteSidebarList();
    return;
  }
  const seq = ++noteSidebarRequestSeq;
  noteSidebarLoading.value = true;
  noteSidebarCursor.value = -1;
  try {
    const res = await window.electron.vault.search(noteSidebarSearchQuery.value);
    if (seq !== noteSidebarRequestSeq) return; // 输入过快时丢弃过期结果
    if (res.success) {
      noteSidebarNotes.value = (res.results || []).map((r: any) => ({
        title: r.title,
        path: r.path,
        wordCount: r.wordCount || 0,
        modifiedAt: r.modifiedAt || '',
      }));
      // 搜索时清空文件夹（搜索是全局的）
      noteSidebarFolders.value = [];
    }
  } catch (err) {
    console.error('搜索笔记失败:', err);
    if (seq === noteSidebarRequestSeq) {
      noteSidebarNotes.value = [];
      noteSidebarFolders.value = [];
    }
  } finally {
    if (seq === noteSidebarRequestSeq) {
      noteSidebarLoading.value = false;
      noteSidebarCursor.value = -1;
    }
  }
}

/** 清空搜索并回到当前目录列表 */
async function clearNoteSidebarSearch() {
  noteSidebarSearchQuery.value = '';
  await loadNoteSidebarList();
  await nextTick();
  noteSearchInputRef.value?.focus();
}

/** 切换排序：顺序变了，游标要重置，避免指向旧位置 */
function setNoteSidebarSort(mode: 'date' | 'title') {
  noteSidebarSortMode.value = mode;
  noteSidebarCursor.value = -1;
}

/** 「其余 N」抽屉索引浮层：开合时清空上一次筛选 */
function toggleNoteFolderPop() {
  noteFolderPopOpen.value = !noteFolderPopOpen.value;
  noteFolderFilter.value = '';
}

/** 从「其余 N」浮层进入某个抽屉 */
async function pickNoteFolder(folder: string) {
  noteFolderPopOpen.value = false;
  await navigateNoteFolder(folder);
}

/**
 * 抽屉内键盘操作：↑↓ 定位、↵ 引用、esc 关闭。
 * 搜索框内也生效——输入关键词后直接按 ↓ 就能挑第一条，减少鼠标往返。
 */
function handleNoteSidebarKeydown(e: KeyboardEvent) {
  if (!showNoteSidebar.value) return;

  if (e.key === 'Escape') {
    e.preventDefault();
    if (noteFolderPopOpen.value) {
      noteFolderPopOpen.value = false;
    } else {
      closeNoteSidebar();
    }
    return;
  }

  if (noteSidebarLoading.value) return;

  // 浮层里的筛选框保留原生方向键行为，不驱动主台账游标
  if ((e.target as HTMLElement)?.closest?.('.note-folder-pop')) return;

  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const total = displayedSidebarNotes.value.length;
    if (!total) return;
    const next = noteSidebarCursor.value + (e.key === 'ArrowDown' ? 1 : -1);
    noteSidebarCursor.value = Math.min(Math.max(next, 0), total - 1);
    // 等游标类挂到 DOM 后再滚动，保证长列表里选中项始终可见
    nextTick(() => {
      const el = document.querySelector(`.note-sidebar-row[data-note-index="${noteSidebarCursor.value}"]`);
      (el as HTMLElement | null)?.scrollIntoView({ block: 'nearest' });
    });
    return;
  }

  if (e.key === 'Enter') {
    const list = displayedSidebarNotes.value;
    const note = list[noteSidebarCursor.value] || list[0];
    if (note) {
      e.preventDefault();
      selectConversationNote(note.path, note.title);
    }
  }
}

/** 选择对话笔记 */
async function selectConversationNote(notePath: string, noteTitle: string) {
  selectedNotePath.value = notePath;
  selectedNoteTitle.value = noteTitle;
  closeNoteSidebar();
  showNotification(`已选择笔记: ${noteTitle}`, 'success');
}

/** 取消选择对话笔记 */
function deselectConversationNote() {
  selectedNotePath.value = null;
  selectedNoteTitle.value = '';
}

// ========== 附件操作 ==========

/** 点击附件按钮，弹出系统文件选择对话框 */
async function selectAttachmentFiles() {
  if (attachments.value.length >= MAX_ATTACHMENTS) {
    showNotification(`最多上传 ${MAX_ATTACHMENTS} 个附件`, 'error');
    return;
  }

  try {
    const result = await window.electron.attachment.selectFiles();
    if (!result.success || result.canceled || !result.files) return;

    const remaining = MAX_ATTACHMENTS - attachments.value.length;
    const filesToAdd = result.files.slice(0, remaining);

    // 为每个文件创建 loading 状态的附件条目，然后逐个解析
    for (const file of filesToAdd) {
      const att: Attachment = {
        id: Date.now().toString() + Math.random().toString(36).slice(2, 6),
        fileName: file.name,
        fileType: '',
        fileSize: 0,
        content: '',
        charCount: 0,
        status: 'loading',
        sourcePath: file.path,
        sent: false,
      };
      attachments.value.push(att);

      // 异步解析文件内容
      parseAttachment(att.id, file.path);
    }
    // 选中即落库（charCount 待解析完成后回填）：避免解析期间切换对话导致挂载丢失
    void persistMountedAttachments(props.sessionId);
  } catch (err: any) {
    showNotification('选择文件失败: ' + err.message, 'error');
  }
}

/**
 * 解析单个附件文件内容
 * @param silent 恢复会话挂载时为 true：失败不弹提示，避免一次恢复多个失效文件时刷屏
 */
async function parseAttachment(attId: string, filePath: string, silent = false) {
  const att = attachments.value.find(a => a.id === attId);
  if (!att) return;
  // 固定解析发起时的对话归属：解析是异步的，期间可能已切换对话。
  // 仅当会话未变化时才回写（当前 attachments 属于该会话），避免把别的会话挂载写进来
  const mountConvId = props.sessionId;

  try {
    const result = await window.electron.attachment.parseFile(filePath);
    if (result.success) {
      att.fileName = result.fileName || att.fileName;
      att.fileType = result.fileType || '';
      att.fileSize = result.fileSize || 0;
      att.content = result.content || '';
      att.charCount = result.charCount || 0;
      att.tokenEstimate = estimateTextTokens(att.content);
      att.sourcePath = filePath;
      att.status = 'ready';
    } else {
      att.status = 'error';
      att.error = result.error || '解析失败';
      if (!silent) showNotification(`附件解析失败: ${result.error}`, 'error');
    }
  } catch (err: any) {
    att.status = 'error';
    att.error = err.message;
    if (!silent) showNotification(`附件解析失败: ${err.message}`, 'error');
  } finally {
    // 会话未变化时回填 charCount 等元数据；选中时已落库，切换会话后无需重复写
    if (!silent && mountConvId === props.sessionId) {
      void persistMountedAttachments(mountConvId);
    }
  }
}

/** 移除指定附件（卸载即生效：下一次发送不再注入，并同步持久化） */
function removeAttachment(attId: string) {
  attachments.value = attachments.value.filter(a => a.id !== attId);
  void persistMountedAttachments(props.sessionId);
}

// ========== 会话级附件挂载（持久化 + 恢复） ==========

/** 将当前附件列表作为会话挂载描述持久化（只存元数据，不存解析正文） */
async function persistMountedAttachments(convId: string | null): Promise<void> {
  if (!convId) return;
  try {
    const descriptors = attachments.value
      .filter(a => !!a.sourcePath)
      .map(a => ({
        id: a.id,
        fileName: a.fileName,
        fileType: a.fileType,
        fileSize: a.fileSize,
        charCount: a.charCount,
        sourcePath: a.sourcePath as string,
        isImage: a.isImage,
      }));
    const res = await window.electron.attachment.setMountedAttachments(convId, descriptors);
    if (!res.success) {
      console.warn('[ChatWindow] 保存附件挂载失败:', res.error);
    }
  } catch (err) {
    // 持久化失败不影响本会话内的挂载使用，仅记录日志
    console.error('[ChatWindow] 保存附件挂载异常:', err);
  }
}

/**
 * 恢复指定对话的附件挂载
 * 数据库只存元数据，此处按源路径重新解析正文（文本）或读取图片；
 * 文件缺失/变更时条目置为 error，用户可手动卸载
 */
async function loadMountedAttachments(convId: string | null): Promise<void> {
  if (!convId) {
    attachments.value = [];
    return;
  }
  try {
    const res = await window.electron.attachment.getMountedAttachments(convId);
    if (!res.success || !res.attachments) {
      attachments.value = [];
      return;
    }
    attachments.value = res.attachments.slice(0, MAX_ATTACHMENTS).map(a => ({
      id: a.id || Date.now().toString() + Math.random().toString(36).slice(2, 6),
      fileName: a.fileName,
      fileType: a.fileType || '',
      fileSize: a.fileSize || 0,
      content: '',
      charCount: a.charCount || 0,
      status: 'loading' as const,
      sourcePath: a.sourcePath,
      isImage: a.isImage,
      // 恢复的附件视为已参与过历史发送，避免切换对话后历史消息重复出现附件标识
      sent: true,
    }));
    // 并行恢复正文；silent=true 避免批量恢复时弹多个失败提示
    await Promise.all(
      attachments.value.map(att =>
        att.isImage
          ? readImageAttachment(att.id, att.sourcePath as string, true)
          : parseAttachment(att.id, att.sourcePath as string, true)
      )
    );
  } catch (err) {
    console.error('[ChatWindow] 恢复附件挂载失败:', err);
    attachments.value = [];
  }
}

// ========== 图片附件（视觉识别工具） ==========

/** 单次对话图片数量上限 */
const MAX_IMAGES = 5;

/** 点击图片上传按钮，弹出图片选择对话框 */
async function selectImageFiles() {
  if (!showImageButton.value) return;

  const imageCount = attachments.value.filter(a => a.isImage).length;
  if (imageCount >= MAX_IMAGES) {
    showNotification(`最多上传 ${MAX_IMAGES} 张图片`, 'error');
    return;
  }

  try {
    const result = await window.electron.attachment.selectImages();
    if (!result.success || result.canceled || !result.files) return;

    for (const file of result.files) {
      const att: Attachment = {
        id: Date.now().toString() + Math.random().toString(36).slice(2, 6),
        fileName: file.name,
        fileType: 'image',
        fileSize: file.size,
        content: '',
        charCount: 0,
        status: 'loading',
        isImage: true,
        sourcePath: file.path,
        sent: false,
      };
      attachments.value.push(att);
      // 异步读取图片 base64 + 客户端压缩
      readImageAttachment(att.id, file.path);
    }
    // 选中即落库（图片体积等元数据待读取完成后回填）：避免读取期间切换对话导致挂载丢失
    void persistMountedAttachments(props.sessionId);
  } catch (err: any) {
    showNotification('选择图片失败: ' + err.message, 'error');
  }
}

/** 读取图片文件为 base64，并执行客户端压缩 */
async function readImageAttachment(attId: string, filePath: string, silent = false) {
  const att = attachments.value.find(a => a.id === attId);
  if (!att) return;
  // 同文本附件：固定读取发起时的对话归属，仅会话未变化时回写元数据
  const mountConvId = props.sessionId;

  try {
    const result = await window.electron.attachment.readImage(filePath);
    if (result.success && result.base64 && result.mime) {
      // 客户端压缩：缩放至最长边 2048px + JPEG 重新编码
      const compressed = await compressImage(result.base64, result.mime);
      att.imageBase64 = compressed.base64;
      att.imageMime = compressed.mime;
      att.imagePreview = `data:${compressed.mime};base64,${compressed.base64}`;
      att.fileSize = result.size ?? 0;
      att.sourcePath = filePath;
      att.status = 'ready';
    } else {
      att.status = 'error';
      att.error = result.error || '图片读取失败';
      if (!silent) showNotification(`图片读取失败: ${result.error}`, 'error');
    }
  } catch (err: any) {
    att.status = 'error';
    att.error = err.message;
    if (!silent) showNotification(`图片读取失败: ${err.message}`, 'error');
  } finally {
    // 会话未变化时回填文件大小等元数据；选中时已落库，切换会话后无需重复写
    if (!silent && mountConvId === props.sessionId) {
      void persistMountedAttachments(mountConvId);
    }
  }
}

/**
 * 客户端图片压缩：缩放至最长边 2048px，重新编码为 JPEG
 * - 大幅减小 base64 体积，降低视觉模型 API 调用延迟
 * - GIF 保持原样（避免破坏动图帧）
 * - 压缩失败时回退原图
 */
const COMPRESS_MAX_EDGE = 2048;
const COMPRESS_QUALITY = 0.85;

async function compressImage(
  base64: string,
  mime: string
): Promise<{ base64: string; mime: string }> {
  // GIF 不压缩（保留动图帧）
  if (mime === 'image/gif') {
    return { base64, mime };
  }

  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      try {
        let { width, height } = img;
        const maxEdge = Math.max(width, height);
        if (maxEdge > COMPRESS_MAX_EDGE) {
          const scale = COMPRESS_MAX_EDGE / maxEdge;
          width = Math.round(width * scale);
          height = Math.round(height * scale);
        }

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve({ base64, mime });
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);

        const dataUrl = canvas.toDataURL('image/jpeg', COMPRESS_QUALITY);
        const newBase64 = dataUrl.split(',')[1];
        resolve({ base64: newBase64, mime: 'image/jpeg' });
      } catch {
        // 压缩失败时回退原图
        resolve({ base64, mime });
      }
    };
    img.onerror = () => reject(new Error('图片加载失败'));
    img.src = `data:${mime};base64,${base64}`;
  });
}

/** 获取附件类型图标 */
function getAttachmentIcon(fileType: string): string {
  const iconMap: Record<string, string> = {
    'pdf': '📕', 'docx': '📘', 'markdown': '📝', 'text': '📄',
    'csv': '📊', 'json': '📋', 'code': '💻', 'xml': '📋',
    'yaml': '📋',
  };
  return iconMap[fileType] || '📎';
}

/** 格式化文件大小显示 */
function formatFileSize(bytes: number): string {
  if (bytes < 1024) return bytes + 'B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + 'KB';
  return (bytes / 1024 / 1024).toFixed(1) + 'MB';
}

async function loadActiveModelInfo() {
  try {
    const rows = await window.electron.db.query('SELECT id, name, models FROM llm_providers WHERE is_active = 1 LIMIT 1');
    if (rows && rows.length > 0) {
      const row = rows[0];
      providerId.value = row.id;
      providerName.value = row.name.toUpperCase();
      hasActiveProvider.value = true;
      
      let parsedModels: string[] = [];
      try {
        parsedModels = JSON.parse(row.models);
      } catch (e) { /* ignore */ }
      
      if (Array.isArray(parsedModels) && parsedModels.length > 0) {
        availableModels.value = parsedModels;
        
        // Restore last used model
        const stored = localStorage.getItem(`last_model_${row.id}`);
        if (stored && parsedModels.includes(stored)) {
          currentModel.value = stored;
        } else {
          currentModel.value = parsedModels[0];
        }
      } else {
        availableModels.value = [];
        currentModel.value = 'Default';
      }
    } else {
      providerName.value = 'NO ACTIVE PROVIDER';
      currentModel.value = '';
      availableModels.value = [];
      hasActiveProvider.value = false;
    }
  } catch (err) {
    console.error('Failed to load active model:', err);
    providerName.value = 'ERROR';
  }
}

/** 引导条"去配置"按钮：跳转设置页并定位到模型服务商 tab
 *  事件由常驻的 App.vue 接住并转发（Settings 为 v-if 挂载，直接监听会错过事件） */
function goToProviderSettings() {
  window.dispatchEvent(new CustomEvent('open-settings', { detail: { tab: 'providers' } }));
}

async function loadActiveProfile() {
  try {
    const active = await window.electron.profile.active();
    if (active) {
      activeProfileName.value = active.name;
      activeProfileAvatar.value = active.avatar || '🤖';
    }
  } catch (err) {
    console.error('Failed to load active profile:', err);
  }
}

function toggleModelSelector() {
  if (availableModels.value.length > 1) {
    showModelSelector.value = !showModelSelector.value;
  }
}

function closeDropdown(e: Event) {
  const target = e.target as HTMLElement;
  if (showModelSelector.value && !target.closest('.model-info')) {
    showModelSelector.value = false;
  }
  // T1.6b：MCP 挂载 popover 外点关闭（popover 已 Teleport 到 body，入口按钮与弹层分处两处需分别判定）
  if (showMcpPopover.value && !target.closest('.mcp-entry') && !target.closest('.mcp-popover')) {
    showMcpPopover.value = false;
  }
  // 交接收件箱 popover 外点关闭（模式同 MCP popover）
  if (showHandoffPopover.value && !target.closest('.handoff-entry') && !target.closest('.handoff-popover')) {
    showHandoffPopover.value = false;
  }
}

function selectModel(model: string) {
  currentModel.value = model;
  showModelSelector.value = false;
  if (providerId.value) {
    localStorage.setItem(`last_model_${providerId.value}`, model);
  }
}

// Scroll to bottom helper
function scrollToBottom() {
  nextTick(() => {
    if (messagesContainerRef.value) {
      messagesContainerRef.value.scrollTo({
        top: messagesContainerRef.value.scrollHeight,
        behavior: 'smooth'
      });
    }
  });
}

async function handleGlobalClick(e: MouseEvent) {
  const target = e.target as HTMLElement;

  // 处理代码块复制按钮点击（方案 C-⑤：fence rule 生成的 .md-code-copy）
  const copyBtn = target.closest('.md-code-copy') as HTMLButtonElement | null;
  if (copyBtn) {
    e.preventDefault();
    // 从同容器的 pre 元素取代码原文（textContent 天然无高亮标签）
    const pre = copyBtn.closest('.md-code-block')?.querySelector('pre');
    const code = pre?.textContent ?? '';
    const ok = await copyTextToClipboard(code);
    // 按钮文案即时反馈，短暂延时后复原
    copyBtn.textContent = ok ? '已复制' : '失败';
    setTimeout(() => {
      copyBtn.textContent = '复制';
    }, 1200);
    return;
  }

  // 拦截普通 <a> 标签点击，阻止窗口内导航导致白屏
  const anchorEl = target.closest('a') as HTMLAnchorElement | null;
  if (anchorEl) {
    const href = anchorEl.getAttribute('href') || '';
    // note-link 和 wikilink 由下方专门处理，此处跳过
    if (!anchorEl.classList.contains('note-link') && !anchorEl.classList.contains('wikilink') && href && href !== '#') {
      e.preventDefault();
      e.stopPropagation();
      // 使用系统默认浏览器打开外部链接
      try {
        await window.electron.browser.openExternal(href);
      } catch {
        // fallback: 如果 shell API 不可用，不做任何操作
        console.warn('无法打开外部链接:', href);
      }
      return;
    }
  }

  // 处理 note-link 点击（行内代码中的 .md 路径、note:// 协议链接）
  const noteLink = target.closest('.note-link') as HTMLElement | null;
  if (noteLink) {
    const notePath = noteLink.getAttribute('data-note-path');
    if (notePath) {
      e.preventDefault();
      e.stopPropagation();
      // 校验笔记路径是否存在，避免跳转到不存在的路径导致白屏
      try {
        const res = await window.electron.vault.readNote(notePath);
        if (res.success && res.data) {
          window.dispatchEvent(new CustomEvent('navigate-to-note', { detail: notePath }));
        } else {
          // 路径不存在，尝试按标题搜索
          const fileName = notePath.split('/').pop() || notePath;
          const titleName = fileName.replace(/\.md$/i, '');
          const searchRes = await window.electron.vault.findByTitle(titleName);
          if (searchRes.success && searchRes.path) {
            window.dispatchEvent(new CustomEvent('navigate-to-note', { detail: searchRes.path }));
          } else {
            showNotification(`未找到笔记: ${notePath}`, 'error');
          }
        }
      } catch {
        showNotification(`未找到笔记: ${notePath}`, 'error');
      }
      return;
    }
  }

  // 处理 wikilink 点击，跳转到笔记仓库
  if (target.classList.contains('wikilink') || target.closest('.wikilink')) {
     const el = (target.classList.contains('wikilink') ? target : target.closest('.wikilink')) as HTMLElement;
     const noteTitle = el.getAttribute('data-title');
     if (noteTitle) {
        e.preventDefault();
        e.stopPropagation();
        // wikilink 存的是标题，需要解析为路径
        try {
          const res = await window.electron.vault.findByTitle(noteTitle);
          if (res.success && res.path) {
            window.dispatchEvent(new CustomEvent('navigate-to-note', { detail: res.path }));
          } else {
            showNotification(`未找到笔记: ${noteTitle}`, 'error');
          }
        } catch {
          showNotification(`未找到笔记: ${noteTitle}`, 'error');
        }
     }
  }
}

onMounted(() => {
  // 加载快捷指令
  quickCommandStore.loadCommands();
  loadActiveModelInfo();
  loadActiveProfile();
  checkVaultStatus();
  // T1.6b：拉取 MCP 服务器列表 + 订阅状态广播（连接状态/工具数变化时刷新入口与 popover）
  refreshMcpServers();
  unsubscribeMcpStatus = window.electron.mcp.onStatusChanged(() => {
    refreshMcpServers();
  });
  // 初始加载当前会话的挂载列表（组件挂载时 sessionId 可能已有值，如从历史列表切回）
  loadMountedServers(props.sessionId);
  // 初始恢复当前会话已挂载的附件（会话级挂载，追问时持续生效）
  loadMountedAttachments(props.sessionId);
  // Check periodically every 30s
  const intervalId = setInterval(checkVaultStatus, 30000);

  window.addEventListener('provider-updated', loadActiveModelInfo);
  window.addEventListener('profile-updated', loadActiveProfile);
  // 仪表盘交接卡点击行 → 注入当前对话（事件由 DashboardView 派发）
  window.addEventListener('inject-handoff', handleDashboardInjectHandoff as EventListener);
  // 窗口尺寸变化时关闭 MCP 挂载 popover（fixed 定位会随视口变化偏移）
  window.addEventListener('resize', handleWindowResizeClose);
  document.addEventListener('click', closeDropdown);
  document.addEventListener('click', handleGlobalClick);

  // 主题切换时重渲染已完成的 mermaid 图表（SVG 不消费 CSS 变量，需换主题重绘）
  // 阶段0（T0-6）：监听 data-theme 属性变化（原 light-theme class 机制已废弃）
  mermaidThemeObserver = new MutationObserver(() => {
    resetRenderedMermaid();
  });
  mermaidThemeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
  });

  // Listen for chunks from main process
  window.electron.llm.onChunk((chunk) => {
    // Check if we are still on the same session
    if (generatingSessionId.value && generatingSessionId.value !== props.sessionId) {
      return;
    }

    // 每次收到内容输出时重置安全超时，防止长时间流式输出触发误超时
    resetSafetyTimer();

    if (!chunk) return;

    // rAF 合并：chunk 只进缓冲区，每帧统一 commit 一次（见 flushPendingChunks 注释）
    pendingChunkText += chunk;
    if (!chunkFlushScheduled) {
      chunkFlushScheduled = true;
      requestAnimationFrame(flushPendingChunks);
    }
  });

  // 监听 Agent 执行步骤
  window.electron.llm.onAgentStatus((status) => {
    if (generatingSessionId.value && generatingSessionId.value !== props.sessionId) {
      return;
    }

    // ★ 真流式：思维链增量追加（type=reasoning_delta，设计方案 docs/Agent真流式改造设计方案.md）
    // 找同 step 号最后一个 reasoning 步骤拼接增量文本；无则创建新步骤。
    // agentSteps 内部始终只存 type='reasoning'（合并后全量文本），delta 类型不落库、
    // 渲染层（getStepRoleLabel/getStepDescription/details 模板）自动复用，无需任何改动。
    if (status.type === 'reasoning_delta') {
      const deltaText = status.reasoning || '';
      if (deltaText) {
        // 逆序查找当前步骤列表中同 step 号的最后一个 reasoning 步骤
        let lastReasoning: AgentStepDisplay | undefined;
        for (let k = currentAgentSteps.value.length - 1; k >= 0; k--) {
          const s = currentAgentSteps.value[k];
          if (s.step === status.step && s.type === 'reasoning') {
            lastReasoning = s;
            break;
          }
        }
        if (lastReasoning) {
          // 增量拼接（节流合并后的片段，顺序有保证）
          lastReasoning.reasoning = (lastReasoning.reasoning || '') + deltaText;
        } else {
          // 本 step 首片：创建 reasoning 步骤
          currentAgentSteps.value.push({ type: 'reasoning', step: status.step, reasoning: deltaText });
        }
        const lastMsg = messages.value[messages.value.length - 1];
        if (lastMsg && lastMsg.role === 'assistant') {
          lastMsg.agentSteps = [...currentAgentSteps.value];
        }
        scrollToBottom();
      }
      // 增量属 Agent 活动信号：重置安全计时器，长思考（>120s）不再误触发空闲超时
      resetSafetyTimer();
      return;
    }

    // ★ 处理 HITL 请求：暂停安全超时，展示交互面板
    if (status.type === 'hitl_request' && status.hitl) {
      hitlRequest.value = status.hitl;
      hitlInputValue.value = status.hitl.defaultInput || '';
      hitlSelectedOption.value = '';
      // 新 HITL 请求到达：清理上一轮详情块渲染缓存（内容 keyed，不清也不会错，但保持干净）
      hitlDetailRenderCache.clear();
      // HITL 等待期间不重置安全超时，避免用户还在思考时触发超时
      // 仍将步骤加入追踪
      currentAgentSteps.value.push(status);
      const lastMsg = messages.value[messages.value.length - 1];
      if (lastMsg && lastMsg.role === 'assistant') {
        lastMsg.agentSteps = [...currentAgentSteps.value];
      }
      scrollToBottom();
      return;
    }

    // ★ 自动确认通过：跳过等待，仅记录步骤并继续；执行仍在进行，重置安全超时
    if (status.type === 'hitl_auto_approved') {
      resetSafetyTimer();
      currentAgentSteps.value.push(status);
      const lastMsg = messages.value[messages.value.length - 1];
      if (lastMsg && lastMsg.role === 'assistant') {
        lastMsg.agentSteps = [...currentAgentSteps.value];
      }
      scrollToBottom();
      return;
    }

    // ★ 处理 HITL 响应完成：记录步骤
    if (status.type === 'hitl_response') {
      currentAgentSteps.value.push(status);
      const lastMsg = messages.value[messages.value.length - 1];
      if (lastMsg && lastMsg.role === 'assistant') {
        lastMsg.agentSteps = [...currentAgentSteps.value];
      }
      scrollToBottom();
      return;
    }

    // ★ P1 进度反馈：工具执行心跳，不堆积步骤，只更新执行时长
    // 心跳期间重置安全超时，避免长时间工具调用触发误超时
    if (status.type === 'tool_progress') {
      resetSafetyTimer();
      currentToolElapsed.value = status.elapsed ?? null;
      scrollToBottom();
      return;
    }

    // 每次收到 Agent 步骤事件时重置安全超时，防止慢速工具调用触发误超时
    // HITL 等待期间不调用 resetSafetyTimer（上面已提前 return）
    resetSafetyTimer();
    // tool_call / tool_result 时重置工具执行时长追踪
    if (status.type === 'tool_call' || status.type === 'tool_result') {
      currentToolElapsed.value = null;
    }
    currentAgentSteps.value.push(status);
    // 更新当前 assistant 消息的 agentSteps
    const lastMsg = messages.value[messages.value.length - 1];
    if (lastMsg && lastMsg.role === 'assistant') {
      lastMsg.agentSteps = [...currentAgentSteps.value];
    }
    scrollToBottom();
  });

  window.electron.llm.onDone(() => {
    // 同步 flush 流式缓冲：onDone 会将 lastMsg.content 落库，
    // 必须先把 pending chunk 追加进去，否则尾部内容丢失
    // （已调度的 rAF 回调随后空转一次，无害）
    flushPendingChunks();
    // 消息内容已定格：渲染本轮新增的 mermaid 图表（等 v-html 更新进 DOM）
    nextTick(renderMermaidBlocks);

    setLoading(false);
    // Save assistant message
    const lastMsg = messages.value[messages.value.length - 1];
    const currentSession = generatingSessionId.value;

    if (lastMsg && lastMsg.role === 'assistant' && currentSession) {
       window.electron.history.saveMessage(currentSession, 'assistant', lastMsg.content)
         .then(() => {
            // Check if we should auto-generate a smart title
            // Condition: 2 messages (User + Assistant) and it's a new conversation
            if (messages.value.length === 2 && currentSession) {
               generateSmartTitle(currentSession, messages.value);
            }
         })
         .catch(err => console.error('Failed to save assistant message', err));
    }
    generatingSessionId.value = null;
    // 清空 Agent 步骤追踪
    currentAgentSteps.value = [];
    // 清空工具执行时长追踪
    currentToolElapsed.value = null;
    // 清理视觉图片缓存（Agent 模式下发送消息时缓存的图片 base64）
    if (pendingVisionImageIds.value.length > 0) {
      // 展开为纯数组，避免 IPC 结构化克隆 Proxy 失败
      window.electron.vision.clearCache([...pendingVisionImageIds.value]).catch((err: any) => {
        console.error('[ChatWindow] Failed to clear vision image cache:', err);
      });
      pendingVisionImageIds.value = [];
    }
    // 回复完成后自动聚焦输入框，方便用户继续对话
    // 必须等 nextTick，因为 setLoading(false) 后 DOM 才移除 disabled 属性
    nextTick(() => {
      if (inputRef.value) {
        inputRef.value.focus();
      }
    });

    // 交接销账回写：本轮注入的交接事项已随对话处理完成，
    // 标记 resolved 并附 assistant 处理摘要（摘要将注入心跳上下文，告知其用户的最终决策）
    if (pendingHandoffInjection.value && lastMsg && lastMsg.role === 'assistant') {
      const ho = pendingHandoffInjection.value;
      pendingHandoffInjection.value = null;
      const summary = lastMsg.content ? lastMsg.content.substring(0, 500) : undefined;
      window.electron.handoff.resolve(ho.id, summary).catch((err: any) => {
        console.error('[ChatWindow] Failed to resolve handoff:', err);
      });
    }
  });

  // 上下文用量广播：主进程每次请求前估算、拿到服务商 usage 后覆盖
  // 仅接受当前会话的数据，避免其它会话/后台调用污染指示器
  window.electron.llm.onContextUsage((data) => {
    if (data.conversationId && data.conversationId !== props.sessionId) {
      return;
    }
    contextUsage.value = {
      tokens: data.tokens,
      contextWindow: data.contextWindow,
      source: data.source,
      iteration: data.iteration,
    };
    // 记录会话峰值：工具结果不入历史导致下一轮数值回落时，仍能反映历史最高水位
    if (data.tokens > contextPeakTokens.value) {
      contextPeakTokens.value = data.tokens;
    }
  });

  // 收件箱实时推送：新交接事项到达时更新徽标（popover 打开中则同步刷新列表）
  window.electron.handoff.onNew(() => {
    refreshHandoffCount();
    if (showHandoffPopover.value) loadHandoffItems();
  });
  // 初始拉取收件箱徽标（历史 pending 条目）
  refreshHandoffCount();

  onUnmounted(() => {
    clearInterval(intervalId);
    // 清理安全超时计时器
    if (loadingSafetyTimer) {
      clearTimeout(loadingSafetyTimer);
      loadingSafetyTimer = null;
    }
    window.removeEventListener('provider-updated', loadActiveModelInfo);
    window.removeEventListener('profile-updated', loadActiveProfile);
    window.removeEventListener('inject-handoff', handleDashboardInjectHandoff as EventListener);
    window.removeEventListener('resize', handleWindowResizeClose);
    document.removeEventListener('click', closeDropdown);
    document.removeEventListener('click', handleGlobalClick);
    window.electron.llm.removeListener('llm-chunk');
    window.electron.llm.removeListener('llm-done');
    window.electron.llm.removeListener('agent-status');
    window.electron.llm.removeListener('context-usage');
    // T1.6b：退订 MCP 状态广播，防监听器泄漏
    unsubscribeMcpStatus?.();
    unsubscribeMcpStatus = null;
    // 退订交接推送广播，防监听器泄漏
    window.electron.handoff.removeListeners();
    // 清理主题观察器
    mermaidThemeObserver?.disconnect();
    mermaidThemeObserver = null;
  });
});

// 动态调整 textarea 高度，最多 6 行（原为 3 行，输入较长内容时体验不佳）
function adjustTextareaHeight() {
  if (!inputRef.value) return;

  const textarea = inputRef.value;

  // 重置高度以获取正确的 scrollHeight
  textarea.style.height = 'auto';

  // 计算单行高度
  const lineHeight = parseInt(getComputedStyle(textarea).lineHeight) || 22;
  const maxHeight = lineHeight * 6;
  const padding = parseInt(getComputedStyle(textarea).paddingTop) + parseInt(getComputedStyle(textarea).paddingBottom);

  // 设置新高度，不超过 6 行
  const newHeight = Math.min(textarea.scrollHeight, maxHeight + padding);
  textarea.style.height = `${newHeight}px`;

  // 如果超过 6 行，显示滚动条
  textarea.style.overflowY = textarea.scrollHeight > maxHeight + padding ? 'auto' : 'hidden';
}

// 重置 textarea 高度到单行
function resetTextareaHeight() {
  if (!inputRef.value) return;
  
  inputRef.value.style.height = 'auto';
  inputRef.value.style.overflowY = 'hidden';
}

function handleInput(e: Event) {
  const target = e.target as HTMLTextAreaElement;
  const val = target.value;
  const cursor = target.selectionStart || 0;
  
  // 动态调整 textarea 高度，最多 3 行
  adjustTextareaHeight();
  
  // Check if cursor is after a '#'
  const lastHashIndex = val.lastIndexOf('#', cursor - 1);
  const slashIndex = val.lastIndexOf('/', cursor - 1);
  
  if (lastHashIndex !== -1 && (cursor - lastHashIndex) <= 15) {
    // Show suggestions for notes
    // Simple positioning (rough approximation, can be improved with canvas measurement)
    // For now, fixed position relative to input area or just above input
    
    // Simulate searching for notes (mock data for now or we can implement real search later)
    // Actually we don't have a real-time search API for suggestions yet, 
    // but user asked for '#' suggestions previously.
    // For now let's just show some recently used or a hint.
    // Or if we want to support note search:
    // We can call search API with debounce.
    
    // Re-using the logic from previous implementation if any, or defining it now.
    // Based on previous code context, it seems we might need to populate suggestions.
    // Let's assume we want to trigger suggestions.
    
    showCommandSuggestions.value = true;
    activeSuggestionIndex.value = 0;
    
    // Let's fetch some suggestions if we have a keyword
    const keyword = val.substring(lastHashIndex + 1, cursor);
    if (keyword.length > 0) {
       // Ideally: debounce fetch suggestions
       // For now: just show current note as option if available
       suggestions.value = [
          { label: 'Current Note', value: '#CurrentNote', type: 'context' }
       ];
    } else {
       suggestions.value = [
          { label: 'Current Note', value: '#CurrentNote', type: 'context' }
       ];
    }

  } else if (slashIndex !== -1 && (cursor - slashIndex) <= 15 && val.trim().startsWith('/')) {
    // 从 QuickCommandStore 动态加载指令建议
    showCommandSuggestions.value = true;
    activeSuggestionIndex.value = 0;
    
    const keyword = val.substring(slashIndex + 1, cursor).toLowerCase();
    
    // 从 Store 获取已启用的指令列表
    const commandSuggestions = quickCommandStore.suggestions;
    const filtered = keyword
      ? commandSuggestions.filter(c => c.value.toLowerCase().includes('/' + keyword) || c.label.toLowerCase().includes(keyword))
      : commandSuggestions;
    
    suggestions.value = filtered.map(c => ({
      label: c.label,
      value: c.value,
      type: 'command' as const,
      command: c.command,
    }));
    
    if (suggestions.value.length === 0) {
      showCommandSuggestions.value = false;
    }

  } else {
    showCommandSuggestions.value = false;
  }
}

function selectSuggestion(suggestion: { label: string; value: string; type?: string; command?: QuickCommand }) {
  const val = inputValue.value;
  const cursor = (document.querySelector('.input-field') as HTMLTextAreaElement).selectionStart || 0;
  
  // Check what triggered this
  const lastHashIndex = val.lastIndexOf('#', cursor - 1);
  const slashIndex = val.lastIndexOf('/', cursor - 1);
  
  let triggerChar = '';
  let triggerIndex = -1;
  
  if (suggestion.type === 'command') {
     triggerChar = '/';
     triggerIndex = slashIndex;
  } else {
     triggerChar = '#';
     triggerIndex = lastHashIndex;
  }

  if (triggerIndex !== -1) {
    const before = val.substring(0, triggerIndex);
    const after = val.substring(cursor);

    // 检查是否为多变量指令，如果是则切换到结构化表单
    if (suggestion.type === 'command' && suggestion.command) {
      const userVars = suggestion.command.variables.filter(v => !isSystemVariable(v.name));
      if (userVars.length > 1) {
        // 多变量指令：切换到结构化表单
        activeCommandForm.value = {
          command: suggestion.command,
          values: {},
        };
        inputValue.value = '';
        showCommandSuggestions.value = false;
        return;
      }
    }
    
    // 单变量 / 无变量 / #context：替换输入内容
    inputValue.value = before + suggestion.value + after;
    
    showCommandSuggestions.value = false;
    
    // Focus back
    nextTick(() => {
      if (inputRef.value) {
        inputRef.value.focus();
        const newCursorPos = before.length + suggestion.value.length;
        inputRef.value.setSelectionRange(newCursorPos, newCursorPos);
      }
    });
  }
}

function handleInputKeydown(e: KeyboardEvent) {
  if (showCommandSuggestions.value) {
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      activeSuggestionIndex.value = (activeSuggestionIndex.value - 1 + suggestions.value.length) % suggestions.value.length;
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      activeSuggestionIndex.value = (activeSuggestionIndex.value + 1) % suggestions.value.length;
    } else if (e.key === 'Enter') {
      e.preventDefault();
      selectSuggestion(suggestions.value[activeSuggestionIndex.value]);
    } else if (e.key === 'Escape') {
      showCommandSuggestions.value = false;
    }
  } else if (e.key === 'Enter' && !e.shiftKey) {
    // Enter 键发送消息，Shift+Enter 换行
    e.preventDefault();
    sendMessage();
  }
}

/**
 * 执行快捷指令：渲染 prompt 模板并发送到 LLM
 * 使用 QuickCommandStore.executeCommand 统一处理变量解析和系统变量填充
 */
async function executeQuickCommand(command: QuickCommand, rawInput: string) {
  // 提取用户输入中 /trigger 之后的内容
  const userInput = rawInput.replace(new RegExp(`^/${command.trigger}\\s*`), '').trim();

  try {
    // 通过 Store 统一渲染 prompt（自动处理变量解析和系统变量填充）
    const renderedPrompt = await quickCommandStore.executeCommand(command, userInput);

    // 添加用户消息（显示指令名）
    messages.value.push({
      id: Date.now().toString(),
      role: 'user',
      content: `/${command.trigger}${userInput ? ' ' + userInput : ''}`,
    });
    inputValue.value = '';
    resetTextareaHeight();
    setLoading(true);
    scrollToBottom();

    // 添加空的 assistant 消息用于流式填充
    messages.value.push({
      id: (Date.now() + 1).toString(),
      role: 'assistant',
      content: '',
    });

    // 使用流式 API 发送渲染后的 prompt
    const apiMessages = [{ role: 'user', content: renderedPrompt }];
    // T1.6a：传会话 ID 供主进程做 MCP 挂载过滤（快捷指令在无会话场景下为 null → 全量，不劣于现状）
    const result = await window.electron.llm.chatStream('default', apiMessages, currentModel.value, true, props.sessionId ?? undefined, autoConfirmEnabled.value);

    if (!result.success) {
      messages.value.pop();
      messages.value.push({
        id: Date.now().toString(),
        role: 'assistant',
        content: `指令执行失败：${result.error}`,
      });
      showNotification('指令执行失败', 'error');
    }
    // 流式响应由 onChunk/onDone 回调处理
  } catch (err: any) {
    messages.value.push({
      id: (Date.now() + 1).toString(),
      role: 'assistant',
      content: `指令执行失败：${err.message}`,
    });
    showNotification('指令执行失败', 'error');
  } finally {
    setLoading(false);
    scrollToBottom();
  }
}

/**
 * 提交多变量结构化表单
 * 使用 QuickCommandStore.executeCommand 统一处理系统变量填充
 */
async function submitCommandForm() {
  if (!activeCommandForm.value) return;
  const { command, values } = activeCommandForm.value;

  // 验证所有用户变量已填写
  const userVars = command.variables.filter(v => !isSystemVariable(v.name));
  for (const v of userVars) {
    if (!values[v.name]?.trim()) {
      showNotification(`请填写变量: ${v.description || v.name}`, 'error');
      return;
    }
  }

  try {
    // 通过 Store 统一渲染 prompt（自动处理系统变量填充）
    const renderedPrompt = await quickCommandStore.executeCommand(command, '', values);

    // 添加用户消息
    messages.value.push({
      id: Date.now().toString(),
      role: 'user',
      content: `/${command.trigger}`,
    });
    activeCommandForm.value = null;
    setLoading(true);
    scrollToBottom();

    // 添加空的 assistant 消息用于流式填充
    messages.value.push({
      id: (Date.now() + 1).toString(),
      role: 'assistant',
      content: '',
    });

    // 使用流式 API 发送渲染后的 prompt
    const apiMessages = [{ role: 'user', content: renderedPrompt }];
    // T1.6a：传会话 ID 供主进程做 MCP 挂载过滤（快捷指令在无会话场景下为 null → 全量，不劣于现状）
    const result = await window.electron.llm.chatStream('default', apiMessages, currentModel.value, true, props.sessionId ?? undefined, autoConfirmEnabled.value);

    if (!result.success) {
      messages.value.pop();
      messages.value.push({
        id: Date.now().toString(),
        role: 'assistant',
        content: `指令执行失败：${result.error}`,
      });
      showNotification('指令执行失败', 'error');
    }
  } catch (err: any) {
    messages.value.push({
      id: (Date.now() + 1).toString(),
      role: 'assistant',
      content: `指令执行失败：${err.message}`,
    });
    showNotification('指令执行失败', 'error');
  } finally {
    setLoading(false);
    scrollToBottom();
  }
}

/** 取消结构化表单 */
function cancelCommandForm() {
  activeCommandForm.value = null;
}

async function sendMessage() {
  const content = inputValue.value.trim();
  if (!content || isLoading.value) return;

  // 附件仍在解析中时禁止发送：解析未完成的附件不满足 ready 条件，会被静默丢弃
  if (hasPendingAttachments.value) {
    showNotification('附件解析中，请稍候再发送', 'error');
    return;
  }

  // 会话挂载的附件每轮都会随当前消息携带一份，超出模型预算直接拦截（不做静默截断）
  if (attachmentBudgetExceeded.value) {
    showNotification(
      `附件约 ${mountedAttachmentTokens.value.toLocaleString('zh-CN')} tokens，超出本模型预算 ${attachmentTokenBudget.value.toLocaleString('zh-CN')} tokens，请卸载部分附件`,
      'error'
    );
    return;
  }

  // 附件快照：后续存在创建会话、持久化 MCP 挂载等多个 await，
  // 期间 props.sessionId 变化会触发切换逻辑。在入口固定本轮要发送的附件，
  // 保证注入内容与消息元数据使用同一份数据，不受响应式状态变化影响
  const attachmentsSnapshot = [...attachments.value];

  // 快捷指令处理：匹配 /trigger 格式
  if (content.startsWith('/')) {
    const matchedCommand = quickCommandStore.matchCommand(content);
    if (matchedCommand) {
      await executeQuickCommand(matchedCommand, content);
      return;
    }
    // 未匹配到指令，继续正常发送（用户可能输入的是普通文本以 / 开头）
  }

  let currentId = props.sessionId;
  // 标记本条消息是否触发了新会话创建（T1.6b：新会话需在 chatStream 前落库 MCP 挂载草稿）
  let createdNewSession = false;

  // Create session if needed
  if (!currentId) {
    try {
      const title = content.slice(0, 30) + (content.length > 30 ? '...' : '');
      const session = await window.electron.history.createSession(title);
      currentId = session.id;
      generatingSessionId.value = currentId;
      createdNewSession = true;
      // 新会话接管 draft 期间的自动确认选择，避免用户首次发送时设置丢失
      autoConfirmBySession.set(session.id, autoConfirmEnabled.value);
      emit('session-created', session.id);
    } catch (err: any) {
      console.error(err);
      showNotification('Failed to create session: ' + err.message, 'error');
      return;
    }
  } else {
    generatingSessionId.value = currentId;
  }

  // T1.6b：新会话首条消息——将本地 MCP 挂载选择落库。
  // 必须早于 chatStream 调用（主进程按 conversationId 过滤注入），否则首轮挂载不生效；
  // 老会话的挂载变更已在勾选时即时落库，此处无需重复写
  if (createdNewSession) {
    await persistMountedServers(currentId);
    // 会话级附件挂载同样在首条消息时落库（draft 阶段的附件选择此时才归属到具体对话）
    await persistMountedAttachments(currentId);
  }

  // Process Context Injection
  let contextInjection = '';
  if (content.includes('#CurrentNote') && selectedNotePath.value) {
    try {
      const noteRes = await window.electron.vault.readNote(selectedNotePath.value);
      if (noteRes.success && noteRes.data) {
        contextInjection = `\n\n[Context from Note: ${noteRes.data.title}]\n${noteRes.data.content}\n[End Context]\n`;
      } else {
        showNotification('无法获取当前笔记: ' + noteRes.error, 'error');
      }
    } catch (err: any) {
      console.error(err);
    }
  }

  // Process Handoff Injection（收件箱接续的 Agent 交接背景，随本条消息注入）
  // markInjected 延迟到会话确定后（chatStream 前）执行；取消发送由 chip 移除兜底
  const handoffInjection = pendingHandoffInjection.value
    ? pendingHandoffInjection.value.text
    : '';

  // Process Attachment Injection（将附件内容拼接到上下文中）
  // 区分文本附件与图片附件：文本走拼接，图片走主进程缓存 + 占位符
  // 使用入口处的快照，避免 await 期间的会话切换清空 attachments 导致注入丢失
  const readyAttachments = attachmentsSnapshot.filter(a => a.status === 'ready');
  const readyTextAttachments = readyAttachments.filter(a => !a.isImage);
  const readyImages = readyAttachments.filter(a => a.isImage);

  let attachmentInjection = '';
  const attachmentMetas: AttachmentMeta[] = [];

  // 文本附件：拼接到上下文
  if (readyTextAttachments.length > 0) {
    // 明确标注为会话挂载（非本轮重新上传），避免模型误判用户又传了一次文件
    attachmentInjection =
      '\n\n[以下为本会话持续挂载的附件，非本轮新上传；用户就附件内容追问时可直接引用]\n--- Attached Files ---\n';
    for (const att of readyTextAttachments) {
      attachmentInjection += `\n[File: ${att.fileName}]\n${att.content}\n`;
    }
    attachmentInjection += '\n--- End Attached Files ---\n';
    // 消息元数据只记录本轮新挂载的附件，避免历史消息每轮重复展示同一批附件
    for (const att of readyTextAttachments.filter(a => !a.sent)) {
      attachmentMetas.push({
        fileName: att.fileName,
        fileType: att.fileType,
        fileSize: att.fileSize,
        charCount: att.charCount,
      });
    }
  }

  // 图片附件：添加元数据（仅本轮新挂载的图片写入历史展示）
  for (const img of readyImages) {
    if (img.sent) continue;
    attachmentMetas.push({
      fileName: img.fileName,
      fileType: 'image',
      fileSize: img.fileSize,
      charCount: 0,
      isImage: true,
      imagePreview: img.imagePreview,
    });
  }

  // 标记本轮已参与发送：后续轮次继续注入正文，但不再重复写入消息元数据
  for (const att of readyAttachments) {
    att.sent = true;
  }

  // 图片：缓存到主进程，生成占位符注入到 content（Agent 常驻，占位符由 vision_analyze 工具消费）
  let imagePlaceholderInjection = '';
  pendingVisionImageIds.value = [];
  if (readyImages.length > 0) {
    const imagePlaceholders: string[] = [];
    for (const img of readyImages) {
      if (!img.imageBase64 || !img.imageMime) continue;
      try {
        const cacheResult = await window.electron.vision.cacheImage(
          img.imageBase64,
          img.imageMime,
          img.fileName
        );
        if (cacheResult.success && cacheResult.imageId) {
          img.imageId = cacheResult.imageId;
          pendingVisionImageIds.value.push(cacheResult.imageId);
          imagePlaceholders.push(`[Image: ${cacheResult.imageId}, ${img.fileName}]`);
        }
      } catch (err) {
        console.error('[ChatWindow] Failed to cache image:', err);
      }
    }
    if (imagePlaceholders.length > 0) {
      imagePlaceholderInjection =
        '\n\n[用户上传了以下图片，需要识别时请调用 vision_analyze 工具]\n' +
        imagePlaceholders.join('\n');
    }
  }
  
  // Add user message (UI shows original input)
  messages.value.push({
    id: Date.now().toString(),
    role: 'user',
    content: content,
    attachments: attachmentMetas.length > 0 ? attachmentMetas : undefined,
  });
  
  // Save User Message to DB（含附件元数据）
  try {
    const userMetadata = attachmentMetas.length > 0 ? { attachments: attachmentMetas } : undefined;
    await window.electron.history.saveMessage(currentId, 'user', content, userMetadata);
  } catch (err) {
    console.error('Failed to save user message', err);
  }
  
  inputValue.value = '';
  resetTextareaHeight();
  // 附件为会话级挂载：发送后保留挂载状态，后续追问继续注入；
  // 用户主动点击 × 卸载后才从下一次发送中移除
  setLoading(true);
  scrollToBottom();

  // Create empty assistant message for streaming
  messages.value.push({
    id: (Date.now() + 1).toString(),
    role: 'assistant',
    content: '',
    agentSteps: [],
  });

  // 清空步骤追踪（Agent 模式常驻）
  currentAgentSteps.value = [];
  currentToolElapsed.value = null;

  try {
    // Convert messages to API format
    // For the last message, we append the context if it exists
    const apiMessages = messages.value.slice(0, -1).map(m => ({
      role: m.role,
      content: m.content
    }));

    // Check if the last user message needs context injection for the API call
    const lastUserMsg = apiMessages[apiMessages.length - 1];
    if (lastUserMsg && lastUserMsg.role === 'user') {
      if (contextInjection) {
        lastUserMsg.content += contextInjection;
      }
      if (handoffInjection) {
        lastUserMsg.content += handoffInjection;
      }
      if (attachmentInjection) {
        lastUserMsg.content += attachmentInjection;
      }
      if (imagePlaceholderInjection) {
        lastUserMsg.content += imagePlaceholderInjection;
      }
    }

    // 交接状态流转：pending → injected（此刻 currentId 必已创建，fire-and-forget 不阻塞发送）
    if (pendingHandoffInjection.value) {
      window.electron.handoff.markInjected(pendingHandoffInjection.value.id, currentId).catch((err: any) => {
        console.error('[ChatWindow] Failed to mark handoff injected:', err);
      });
    }

    // Start streaming (using default active provider)
    // T1.6a：传 currentId（此刻必已创建会话）供主进程做 MCP 挂载过滤
    const result = await window.electron.llm.chatStream('default', apiMessages, currentModel.value, true, currentId, autoConfirmEnabled.value);

    if (!result.success) {
      messages.value.pop();
      messages.value.push({
        id: Date.now().toString(),
        role: 'assistant',
        content: `Error: ${result.error}`
      });
      setLoading(false);
      generatingSessionId.value = null;
      // 流式失败时交接条目已标 injected：直接销账附失败说明，避免残留导致下轮重复注入
      if (pendingHandoffInjection.value) {
        const ho = pendingHandoffInjection.value;
        pendingHandoffInjection.value = null;
        window.electron.handoff.resolve(ho.id, `发送失败: ${result.error}`).catch(() => { /* 静默 */ });
      }
    }
    // 成功时 isLoading 由 onDone 回调重置，安全超时作为兜底
  } catch (err: any) {
    console.error(err);
    messages.value.pop();
    messages.value.push({
      id: Date.now().toString(),
      role: 'assistant',
      content: `Error: ${err.message}`
    });
    setLoading(false);
    generatingSessionId.value = null;
    // 异常路径同上：销账避免交接背景重复注入
    if (pendingHandoffInjection.value) {
      const ho = pendingHandoffInjection.value;
      pendingHandoffInjection.value = null;
      window.electron.handoff.resolve(ho.id, `发送异常: ${err.message}`).catch(() => { /* 静默 */ });
    }
  }
}

async function saveToActiveNote(content: string) {
  if (!selectedNotePath.value) {
    showNotification('请先选择对话笔记', 'error');
    return;
  }
  try {
    const res = await window.electron.vault.appendToNote(selectedNotePath.value, content);
    if (res.success) {
      showNotification('已追加到当前笔记');
    } else {
      showNotification('保存失败: ' + res.error, 'error');
    }
  } catch (err: any) {
    showNotification('保存失败: ' + err.message, 'error');
  }
}

async function saveToNewNote(content: string) {
  const title = await openInputModal('保存为新笔记', '请输入笔记标题');
  if (!title) return;

  try {
    const res = await window.electron.vault.createNote(title, content);
    if (res.success) {
      showNotification('已保存为新笔记');
    } else {
      showNotification('保存失败: ' + res.error, 'error');
    }
  } catch (err: any) {
    showNotification('保存失败: ' + err.message, 'error');
  }
}

/** 复制文本到剪贴板（clipboard API + execCommand 回退），返回是否成功 */
async function copyTextToClipboard(content: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(content);
    return true;
  } catch {
    // 回退方案：临时创建 textarea 触发 execCommand('copy')
    try {
      const textarea = document.createElement('textarea');
      textarea.value = content;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(textarea);
      return ok;
    } catch {
      return false;
    }
  }
}

async function copyMessage(content: string) {
  const ok = await copyTextToClipboard(content);
  if (ok) {
    showNotification('已复制到剪贴板');
  } else {
    showNotification('复制失败，请手动选择文本复制', 'error');
  }
}

async function importNoteAsContext() {
  const notePath = await openInputModal('导入上下文', '请输入笔记路径（相对仓库根目录）');
  if (!notePath) return;

  try {
    const res = await window.electron.vault.readNote(notePath);
    if (!res.success || !res.data) {
      showNotification('读取失败: ' + res.error, 'error');
      return;
    }
    messages.value.push({
      id: Date.now().toString(),
      role: 'assistant',
      content: `从笔记 \`${notePath}\` 导入的内容：\n\n${res.data.content}`,
    });
    scrollToBottom();
  } catch (err: any) {
    console.error(err);
    showNotification('读取失败: ' + err.message, 'error');
  }
}

async function generateSmartTitle(sessionId: string, currentMessages: Message[]) {
  try {
    const conversationText = currentMessages
      .map(m => `${m.role.toUpperCase()}: ${m.content}`)
      .join('\n\n');
      
    const prompt = `Based on the following conversation, generate a short, concise, and descriptive title (max 5-8 words).
    Do NOT use special characters like '#', '*', or markdown.
    Return ONLY the title text.
    
    Conversation:
    ${conversationText}`;
    
    const res = await window.electron.llm.chatOnce('default', [{ role: 'user', content: prompt }]);
    
    if (res.success && res.content) {
      let newTitle = res.content.trim();
      newTitle = newTitle.replace(/^["']|["']$/g, '');
      
      await window.electron.history.updateSessionTitle(sessionId, newTitle);
      window.dispatchEvent(new CustomEvent('session-title-updated', { detail: { id: sessionId, title: newTitle } }));
    }
  } catch (err) {
    console.error('Failed to auto-generate title', err);
  }
}

// Agent 进度文本
function getAgentProgressText(): string {
  const steps = currentAgentSteps.value;
  if (steps.length === 0) return 'Agent 思考中...';

  const lastStep = steps[steps.length - 1];
  switch (lastStep.type) {
    case 'thinking':
      return `Agent 思考中 (Step ${lastStep.step})...`;
    case 'tool_call': {
      // ★ P1 进度反馈：工具执行中时附加已执行时长，让用户知道还在跑
      const toolLabel = getToolDisplayName(lastStep.tool || '');
      if (currentToolElapsed.value !== null) {
        const seconds = Math.round(currentToolElapsed.value / 1000);
        return `调用工具: ${toolLabel}...（已 ${seconds}s）`;
      }
      return `调用工具: ${toolLabel}...`;
    }
    case 'tool_result':
      return `工具 ${getToolDisplayName(lastStep.tool || '')} 执行完成`;
    case 'hitl_request':
      return `等待用户确认: ${getToolDisplayName(lastStep.tool || '')}`;
    case 'hitl_response':
      return `用户已响应 ${getToolDisplayName(lastStep.tool || '')}`;
    case 'hitl_auto_approved':
      return `已自动确认 ${getToolDisplayName(lastStep.tool || '')}`;
    case 'reasoning':
      return `推理思考中 (Step ${lastStep.step})...`;
    case 'content':
      // content 生成中（含打字机播放期）：模型已完成推理，正在构建回复正文
      return `回复生成中 (Step ${lastStep.step})...`;
    case 'error':
      return `Agent 出错: ${lastStep.content || '未知错误'}`;
    default:
      return 'Agent 处理中...';
  }
}

// 工具名称友好显示
function getToolDisplayName(toolName: string): string {
  const nameMap: Record<string, string> = {
    'current_time': '获取时间',
    'open_current_note': '读取当前笔记',
    'update_current_note': '更新当前笔记',
    'create_new_note': '创建新笔记',
    'search_note': '搜索笔记',
    'open_note': '打开笔记',
    'search_knowledge_base': '搜索知识库',
    'get_knowledge_note': '获取知识库笔记',
    'list_knowledge_folders': '列出知识库目录',
  };
  return nameMap[toolName] || toolName;
}

// 步骤角色标签（阶段7 T7-2）：替代旧 emoji 图标（无 emoji UI 约定），
// 标签色彩由 .step-{type} 行类的 .step-role 规则驱动，此处只负责文案
function getStepRoleLabel(step: AgentStepDisplay): string {
  switch (step.type) {
    case 'thinking':
    case 'reasoning_delta':
      return '思考';
    case 'tool_call':
    case 'tool_progress':
      return '工具';
    case 'tool_result':
      return '结果';
    case 'content':
      return '正文';
    case 'error':
      return '错误';
    case 'hitl_request':
      return '确认';
    case 'hitl_response':
      return '回复';
    default:
      return '步骤';
  }
}

// Agent 步骤描述文本
function getStepDescription(step: AgentStepDisplay): string {
  switch (step.type) {
    case 'thinking':
      return `思考中... (Step ${step.step})`;
    case 'reasoning': {
      // 推理内容预览：截断到 80 字，避免摘要过长
      const text = step.reasoning || '';
      const preview = text.length > 80 ? text.substring(0, 80) + '...' : text;
      return `推理思考 (Step ${step.step}): ${preview}`;
    }
    case 'content':
      // content 生成阶段的过程记录行（正文本体仍由 llm-chunk 承载）
      return `生成回复内容 (Step ${step.step})`;
    case 'tool_call':
      return `调用 ${getToolDisplayName(step.tool || '')}`;
    case 'tool_result': {
      const result = step.result || '';
      const preview = result.length > 80 ? result.substring(0, 80) + '...' : result;
      return `${getToolDisplayName(step.tool || '')} → ${preview}`;
    }
    case 'hitl_request':
      return `等待用户确认: ${getToolDisplayName(step.tool || '')}`;
    case 'hitl_response':
      return `用户${(step as any).approved ? '确认' : '拒绝'}了 ${getToolDisplayName(step.tool || '')}`;
    case 'error':
      return `错误: ${step.content || '未知'}`;
    default:
      return '...';
  }
}

// 切换 Agent 步骤面板展开/折叠
function toggleAgentSteps(msg: Message) {
  // 使用消息 id 作为 key 来追踪展开状态
  // 简单实现：直接修改消息对象的 _expanded 属性
  (msg as any)._stepsExpanded = !(msg as any)._stepsExpanded;
}
</script>

<template>
  <div class="chat-window">
    <header class="status-header">
      <div class="status-left">
        <div class="profile-info-header">
          <span class="profile-avatar-small">{{ activeProfileAvatar }}</span>
          <span class="profile-name-small">{{ activeProfileName || '未设置' }}</span>
        </div>
        <div class="model-info" @click="toggleModelSelector" :class="{ clickable: availableModels.length > 1 }">
          <span>MODEL: {{ providerName }}</span>
          <span v-if="currentModel" class="model-name"> / {{ currentModel }}</span>
          <span v-if="availableModels.length > 1" class="dropdown-icon">▼</span>
          
          <div v-if="showModelSelector" class="model-dropdown">
            <div 
              v-for="m in availableModels" 
              :key="m" 
              class="model-option"
              :class="{ active: m === currentModel }"
              @click.stop="selectModel(m)"
            >
              {{ m }}
            </div>
          </div>
        </div>
      </div>
      <div class="status-right">
        <!-- 新建对话：替代原 Agent 模式开关位置；生成中禁用（单流架构不支持并行会话） -->
        <!-- 阶段7 C-2：接入全局 chip 家族（规范 4.1 btn-new 描边式页头主操作），+ 改为线性 SVG 图标 -->
        <button
          class="new-chat-tag chip btn-new"
          :disabled="isLoading"
          @click="handleNewSession"
          :title="isLoading ? '生成中，请等待完成后再新建对话' : '新建对话'"
        >
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>
          新对话
        </button>
        <!-- 仓库状态：chip + 纯 CSS 状态点（替代文字圆点符），点击选笔记逻辑不变 -->
        <span
          class="vault-tag chip"
          :class="{ ready: vaultReady, notready: !vaultReady }"
          @click="openNoteSidebar"
          title="点击选择对话笔记"
        >
          <span class="state-dot"></span>
          <span class="vault-label">{{ selectedNoteTitle ? selectedNoteTitle : (vaultReady ? '仓库已就绪' : '仓库未设置') }}</span>
        </span>
      </div>
    </header>

    <!-- 无可用服务商兜底引导条：向导被跳过/服务商被删后的常驻行动入口（与 header 的状态显示互补） -->
    <div v-if="!hasActiveProvider" class="setup-banner">
      <span class="setup-dot"></span>
      <span class="setup-text">尚未配置可用的模型服务商，暂时无法对话</span>
      <button class="setup-btn" @click="goToProviderSettings">去配置</button>
    </div>

    <div class="messages" ref="messagesContainerRef">
      <div
        v-for="msg in messages"
        :key="msg.id"
        class="ai-card"
        :class="{ 'user-card': msg.role === 'user', 'system-card': msg.role === 'system', 'msg-assistant': msg.role === 'assistant' }"
      >
        <!-- Agent 头像（阶段7 T7-1）：人格配置 emoji 头像，绝对定位悬挂于内容流左缘 -->
        <span v-if="msg.role === 'assistant'" class="agent-avatar">{{ activeProfileAvatar }}</span>
        <!-- Agent 步骤面板（阶段7 T7-2）：映射为规范 tool-card 语言（图标 + 工具名 + mono 标识 + 可折叠头部） -->
        <div v-if="msg.role === 'assistant' && msg.agentSteps && msg.agentSteps.length > 0" class="agent-steps-panel">
          <div class="agent-steps-header" @click="toggleAgentSteps(msg)">
            <span class="agent-steps-icon">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>
            </span>
            <span class="agent-steps-title">Agent 执行过程</span>
            <span class="agent-steps-cap">{{ msg.agentSteps.length }} steps</span>
            <!-- 折叠指示改 CSS 旋转箭头（替代 ▼/▶ 文本符号），展开态沿用 _stepsExpanded 原有约定 -->
            <span class="agent-steps-toggle" :class="{ collapsed: (msg as any)._stepsExpanded === false }">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>
            </span>
          </div>
          <div class="agent-steps-list" v-if="(msg as any)._stepsExpanded !== false">
            <template v-for="(step, idx) in msg.agentSteps" :key="idx + '-' + step.type">
              <!--
                reasoning 步骤：用原生 <details> 实现子折叠，默认折叠。
                点击 summary 区域可展开查看完整推理思考链。
                采用原生元素无需任何 JS 状态管理，最低侵入。
              -->
              <details v-if="step.type === 'reasoning'" class="agent-step-item agent-step-details step-reasoning">
                <summary class="step-summary">
                  <span class="step-role">思考</span>
                  <span class="step-desc">{{ getStepDescription(step) }}</span>
                </summary>
                <div class="reasoning-content">{{ step.reasoning }}</div>
              </details>
              <!-- 其他步骤：保持原有行式渲染，emoji 图标改为 role 角色标签 -->
              <div v-else class="agent-step-item" :class="'step-' + step.type">
                <span class="step-role">{{ getStepRoleLabel(step) }}</span>
                <span class="step-desc">{{ getStepDescription(step) }}</span>
              </div>
            </template>
          </div>
        </div>

        <div class="card-content">
          <!-- 附件指示器（仅用户消息且含附件时显示） -->
          <div v-if="msg.role === 'user' && msg.attachments && msg.attachments.length > 0" class="msg-attachments">
            <div v-for="(att, idx) in msg.attachments" :key="att.fileName + '-' + idx" class="msg-attachment-item">
              <!-- 图片附件：显示缩略图 -->
              <img
                v-if="att.isImage && att.imagePreview"
                :src="att.imagePreview"
                :alt="att.fileName"
                class="msg-attachment-thumbnail"
              >
              <span v-else class="msg-attachment-icon">{{ getAttachmentIcon(att.fileType) }}</span>
              <span class="msg-attachment-name">{{ att.fileName }}</span>
              <span class="msg-attachment-size">{{ formatFileSize(att.fileSize) }}</span>
            </div>
          </div>
          <!--
            消息内容渲染：用户消息用文本插值（自动 HTML 转义防 XSS）+ pre-wrap 保留换行；
            AI/system 消息走 markdown 渲染。用户消息不需要 markdown 支持（已确认）。
          -->
          <div
            v-if="msg.role === 'user'"
            class="user-msg-text"
          >{{ msg.content }}</div>
          <div
            v-else
            class="markdown-body"
            v-html="renderMessageContent(msg)"
          ></div>
        </div>

        <!-- 操作组（规范 7.4 hover 浮现 icon-btn 载体）：功能不变，文字标签转 title 提示 + 线性图标 -->
        <div class="card-tools" v-if="msg.role === 'user' || msg.role === 'assistant'">
           <button class="tool-btn" title="复制" @click="copyMessage(msg.content)">
             <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
           </button>
           <template v-if="msg.role === 'assistant'">
             <button class="tool-btn" title="保存到当前笔记" @click="saveToActiveNote(msg.content)">
               <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M19 21l-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>
             </button>
             <button class="tool-btn" title="另存为新笔记" @click="saveToNewNote(msg.content)">
               <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M5 4h11l3 3v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z"/><path d="M12 10v6M9 13h6" stroke-linecap="round"/></svg>
             </button>
           </template>
        </div>
      </div>
      <div ref="messagesEndRef"></div>
    </div>
    
    <div class="input-system">
      <!-- 多变量结构化表单 -->
      <div v-if="activeCommandForm" class="command-form">
        <div class="command-form-header">
          <span class="command-form-title">/{{ activeCommandForm.command.trigger }} - {{ activeCommandForm.command.name }}</span>
          <button class="command-form-cancel" @click="cancelCommandForm" title="取消">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>
        <div class="command-form-fields">
          <div
            v-for="v in activeCommandForm.command.variables.filter(v => !isSystemVariable(v.name))"
            :key="v.name"
            class="command-form-field"
          >
            <label class="command-form-label">{{ v.description || v.name }}</label>
            <input
              v-model="activeCommandForm.values[v.name]"
              class="command-form-input"
              :placeholder="v.description || v.name"
              @keydown.enter="submitCommandForm"
            />
          </div>
        </div>
        <div class="command-form-actions">
          <button class="command-form-submit" @click="submitCommandForm">执行</button>
          <button class="command-form-cancel-btn" @click="cancelCommandForm">取消</button>
        </div>
      </div>

      <!-- Suggestions Popup -->
      <div v-if="showCommandSuggestions" class="suggestions-popup">
        <div 
          v-for="(item, index) in suggestions" 
          :key="item.value"
          class="suggestion-item"
          :class="{ active: index === activeSuggestionIndex }"
          @click="selectSuggestion(item)"
        >
          <span class="suggestion-icon">{{ item.type === 'command' ? '⚡' : '📄' }}</span>
          <span class="suggestion-label">{{ item.label }}</span>
          <span v-if="item.type === 'command' && (item as any).command" class="suggestion-desc">{{ ((item as any).command as QuickCommand).description }}</span>
        </div>
      </div>

      <!-- 输入区 composer（阶段7 T7-4）：三段式 = 引用 chip 行 + textarea + 操作条，14px 圆角 + --shadow-2 -->
      <div v-if="!activeCommandForm" class="composer">
        <!-- 引用 chip（已确认决策项）：已选对话笔记时显示，移除复用现有 deselectConversationNote，零逻辑新增 -->
        <!-- T1.6b：MCP 挂载 chips 与引用 chip 共用上下文行（同为"上下文注入"语义） -->
        <!-- 交接 chip：收件箱接续的 Agent 事项，随下一条消息注入（同为上下文注入语义） -->
        <div v-if="selectedNotePath || mountedServerNames.length > 0 || pendingHandoffInjection" class="composer-context">
          <span v-if="selectedNotePath" class="ctx-chip" :title="selectedNotePath">
            <span class="dot"></span>
            已引用 · {{ selectedNoteTitle }}
            <button class="ctx-chip-remove" @click="deselectConversationNote" title="取消引用">
              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            </button>
          </span>
          <!-- MCP 挂载 chip：dot 用成功色与引用笔记的强调色区分 -->
          <span
            v-for="name in mountedServerNames"
            :key="'mcp-' + name"
            class="ctx-chip mcp-chip"
            :title="`MCP 服务器已挂载：${name}（其工具已注入本对话上下文）`"
          >
            <span class="dot"></span>
            MCP · {{ name }}
            <button class="ctx-chip-remove" @click="toggleMountedServer(name)" title="取消挂载">
              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            </button>
          </span>
          <!-- Agent 交接 chip：待注入的交接事项（发送后由 onDone 自动销账） -->
          <span
            v-if="pendingHandoffInjection"
            class="ctx-chip handoff-chip"
            :title="`Agent 交接：${pendingHandoffInjection.title}（背景将随下一条消息注入对话）`"
          >
            <span class="dot"></span>
            交接 · {{ pendingHandoffInjection.title }}
            <button class="ctx-chip-remove" @click="cancelHandoffInjection" title="取消接续（退回收件箱）">
              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            </button>
          </span>
        </div>
        <textarea
          v-model="inputValue"
          ref="inputRef"
          class="input-field"
          placeholder="输入消息，或键入 / 唤起快捷指令…"
          @keydown="handleInputKeydown"
          @input="handleInput"
          :disabled="isLoading"
          rows="1"
        ></textarea>
        <div class="composer-bar">
          <button class="attachment-btn" @click="selectAttachmentFiles" :disabled="isLoading || attachments.length >= MAX_ATTACHMENTS" title="添加附件（.txt .md .pdf .docx .json .csv .xml .yaml）">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>
          </button>
          <!-- 图片上传按钮：仅视觉工具启用 + Agent 模式时显示 -->
          <button
            v-if="showImageButton"
            class="attachment-btn"
            @click="selectImageFiles"
            :disabled="isLoading || attachments.filter(a => a.isImage).length >= MAX_IMAGES"
            title="上传图片（.jpg .png .gif .webp，最大 5MB）"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>
          </button>
          <!-- T1.6b：MCP 挂载入口——仅存在已启用 MCP 服务器时显示（条件显示惯例同图片按钮） -->
          <div v-if="showMcpButton" class="mcp-entry">
            <button
              class="attachment-btn"
              :class="{ 'mcp-active': showMcpPopover || mountedServerNames.length > 0 }"
              @click="toggleMcpPopover"
              title="MCP 服务挂载（选择注入本对话上下文的服务器）"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 7V3M15 7V3M7 7h10v4a5 5 0 0 1-5 5 5 5 0 0 1-5-5V7zM12 16v5"/></svg>
            </button>
          </div>
          <!-- Agent 交接收件箱入口：常驻显示，徽标提示待处理数（纯 CSS 指示器，无 emoji） -->
          <div class="handoff-entry">
            <button
              class="attachment-btn"
              :class="{ 'mcp-active': showHandoffPopover || pendingHandoffInjection }"
              @click="toggleHandoffPopover"
              :disabled="isLoading"
              title="Agent 交接收件箱（心跳等自主任务推送给你的事项）"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>
              <span v-if="handoffPendingCount > 0" class="handoff-badge">{{ handoffPendingCount > 9 ? '9+' : handoffPendingCount }}</span>
            </button>
          </div>
          <!-- 挂载选择 popover：Teleport 到 body + fixed 定位，规避 composer 的 overflow: hidden 裁剪（bug 修复）；
               teleport 弹层仍带本组件 scope id，scoped 样式照常生效 -->
          <Teleport to="body">
            <div v-if="showMcpPopover" class="mcp-popover" :style="mcpPopoverStyle">
              <div class="mcp-popover-title">MCP 服务挂载</div>
              <div class="mcp-popover-sub">勾选后该服务的工具将注入本对话上下文（下一轮生效）</div>
              <div class="mcp-popover-list">
                <button
                  v-for="s in mcpEnabledServers"
                  :key="s.id"
                  class="mcp-server-row"
                  :class="{ mounted: mountedServerNames.includes(s.name) }"
                  @click="toggleMountedServer(s.name)"
                >
                  <span class="mcp-check" aria-hidden="true">
                    <svg v-if="mountedServerNames.includes(s.name)" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
                  </span>
                  <span class="mcp-server-name" :title="s.name">{{ s.name }}</span>
                  <span class="mcp-server-meta">
                    <i class="mcp-dot" :class="mcpStatusDotClass(s)"></i>
                    {{ mcpStatusText(s) }}<template v-if="s.toolCount > 0"> · {{ s.toolCount }} 工具</template>
                  </span>
                </button>
              </div>
            </div>
          </Teleport>
          <!-- 交接收件箱 popover：Teleport 到 body + fixed 定位（模式同 MCP popover） -->
          <Teleport to="body">
            <div v-if="showHandoffPopover" class="mcp-popover handoff-popover" :style="handoffPopoverStyle">
              <div class="mcp-popover-title">Agent 交接收件箱</div>
              <div class="mcp-popover-sub">点击条目查看详情与心跳思考，或「接续处理」将背景随下一条消息注入对话</div>
              <div class="mcp-popover-list">
                <div v-if="handoffItems.length === 0" class="handoff-empty">暂无待处理交接事项</div>
                <div v-for="item in handoffItems" :key="item.id" class="handoff-item">
                  <!-- 标题区可点击：打开右侧详情 Drawer（content 全文 + 思考证据） -->
                  <div class="handoff-item-main" :class="{ loading: handoffDetailLoading }" title="点击查看详情" @click="openHandoffDetail(item)">
                    <div class="handoff-item-head">
                      <span class="handoff-type-tag" :class="{ ask: item.type === 'ask' }">{{ item.type === 'ask' ? '需确认' : '通知' }}</span>
                      <span class="handoff-item-title" :title="item.title">{{ item.title }}</span>
                      <svg class="handoff-item-chevron" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
                    </div>
                    <div class="handoff-item-meta">
                      <span v-if="item.ruleName">{{ item.ruleName }}</span><span v-if="item.ruleName"> · </span>{{ formatHandoffTime(item.createdAt) }}
                    </div>
                  </div>
                  <div class="handoff-item-actions">
                    <button class="handoff-btn handoff-btn-primary" @click="injectHandoffItem(item)">接续处理</button>
                    <button class="handoff-btn" @click="dismissHandoffItem(item.id)">忽略</button>
                  </div>
                </div>
              </div>
            </div>
          </Teleport>
          <!-- kbd 快捷提示（规范 5.3 键帽语言） -->
          <span class="composer-hint"><kbd>/</kbd> 快捷指令 · <kbd>#</kbd> 引用笔记</span>
          <div class="composer-right">
            <!-- 会话级自动确认开关：仅跳过 confirm 型 HITL，删除笔记始终人工确认 -->
            <button
              class="auto-confirm-toggle"
              :class="{ active: autoConfirmEnabled }"
              :disabled="isLoading"
              :aria-pressed="autoConfirmEnabled"
              :title="autoConfirmEnabled
                ? '当前会话已开启自动确认（删除笔记除外），点击关闭'
                : '当前会话内跳过工具确认面板（删除笔记除外）'"
              @click="toggleAutoConfirm"
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6l7-3z" />
                <path d="M9 12l2 2 4-4" />
              </svg>
              <span>自动确认</span>
            </button>
            <!-- 上下文容量指示器（T7-5）：默认只呈现环形进度，不显示数字以减少上下文焦虑；
                 用量/口径/峰值仅在悬浮或键盘聚焦时通过说明气泡展示 -->
            <div
              class="context-capsule"
              :class="'level-' + contextLevel"
              role="img"
              tabindex="0"
              :aria-label="contextTooltip"
              @mouseenter="showContextTip"
              @mouseleave="hideContextTip"
              @focus="showContextTip"
              @blur="hideContextTip"
            >
              <svg class="capsule-ring" viewBox="0 0 20 20" width="15" height="15" aria-hidden="true">
                <circle class="ring-track" cx="10" cy="10" r="7.5" />
                <circle
                  class="ring-value"
                  cx="10"
                  cy="10"
                  r="7.5"
                  pathLength="100"
                  stroke-dasharray="100"
                  :stroke-dashoffset="100 - contextRingPercent"
                />
              </svg>
            </div>
            <!-- 上下文说明气泡：Teleport 到 body，避免被 composer 的 overflow: hidden 裁剪 -->
            <Teleport to="body">
              <div
                v-if="contextTipVisible"
                class="context-tooltip"
                :style="{ left: contextTipPos.left + 'px', top: contextTipPos.top + 'px' }"
                role="tooltip"
              >
                {{ contextTooltip }}
              </div>
            </Teleport>
            <!-- 字数统计：mono 数字，min-width 防位数增长时发送键位移 -->
            <span class="char-count">{{ inputValue.length }} 字</span>
            <!-- 发送键：32×32 赭橙实心 = 对话页唯一实心强调；Enter 仍可发送 -->
            <button
              class="submit-btn"
              @click="sendMessage"
              :disabled="isLoading || !inputValue.trim() || hasPendingAttachments || attachmentBudgetExceeded"
              :title="hasPendingAttachments
                ? '附件解析中，请稍候'
                : (attachmentBudgetExceeded ? '附件总量超出上限，请卸载部分附件' : '发送消息')"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5 12l7-7 7 7"/></svg>
            </button>
          </div>
        </div>
      </div>

      <!-- 附件标签列表 -->
      <div v-if="attachments.length > 0" class="attachment-tags">
        <div
          v-for="att in attachments"
          :key="att.id"
          class="attachment-tag"
          :class="{
            'attachment-tag--loading': att.status === 'loading',
            'attachment-tag--error': att.status === 'error',
            'attachment-tag--image': att.isImage
          }"
          :title="att.status === 'error' ? att.error : att.fileName"
        >
          <!-- 图片缩略图 -->
          <img
            v-if="att.isImage && att.imagePreview"
            :src="att.imagePreview"
            class="attachment-tag-thumbnail"
            alt="preview"
          >
          <span class="attachment-tag-icon">{{ att.status === 'loading' ? '⏳' : (att.isImage ? '🖼️' : getAttachmentIcon(att.fileType)) }}</span>
          <span class="attachment-tag-name">{{ att.fileName }}</span>
          <span v-if="att.status === 'ready'" class="attachment-tag-size">{{ formatFileSize(att.fileSize) }}</span>
          <button class="attachment-tag-remove" @click="removeAttachment(att.id)" title="移除">
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>
      </div>

      <!-- 附件生命周期提示：会话级挂载，追问持续生效；超预算时给出明确的卸载指引 -->
      <div
        v-if="attachments.length > 0"
        class="attachment-hint"
        :class="{ 'attachment-hint--over': attachmentBudgetExceeded }"
      >
        <template v-if="attachmentBudgetExceeded">
          附件约 {{ mountedAttachmentTokens.toLocaleString('zh-CN') }} tokens，超出本模型预算 {{ attachmentTokenBudget.toLocaleString('zh-CN') }} tokens，请卸载部分附件
        </template>
        <template v-else>
          附件已挂载到本会话，追问时持续生效（约 {{ mountedAttachmentTokens.toLocaleString('zh-CN') }} / {{ attachmentTokenBudget.toLocaleString('zh-CN') }} tokens），点击 × 可卸载
        </template>
      </div>

      <!-- 底部合规提示条（C-4 决策项）：文件类型支持 + 本地存储说明（原 shortcut-hints 行升级，emoji 改线性图标） -->
      <div v-if="!activeCommandForm" class="composer-foot">
        <span class="f-item">
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M5 4h11l3 3v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z"/></svg>
          文档 .txt .md .pdf .docx .json .csv .xml .yaml
        </span>
        <span v-if="showImageButton" class="f-item">
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>
          图片 .jpg .png .gif .webp（最大 5MB）
        </span>
        <span class="f-item">
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="4" y="10" width="16" height="10" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>
          数据仅存储在本地
        </span>
      </div>
    </div>

    <!-- 笔记选择侧边栏（方案 B · 索引台账：单容器行式台账 + 抽屉索引 + 键盘操作） -->
    <div v-if="showNoteSidebar" class="note-sidebar-overlay" @click.self="closeNoteSidebar">
      <div class="note-sidebar" @keydown="handleNoteSidebarKeydown">
        <!-- 抽屉头：mono 字标 + 仓库状态 / 标题 / 搜索 -->
        <header class="note-head">
          <div class="note-kicker">
            <span class="note-kicker-mark">NOTE INDEX</span>
            <span class="note-kicker-state">
              <i class="note-dot" :class="{ ok: vaultReady }"></i>
              {{ vaultReady ? '仓库就绪' : '未配置仓库' }}
            </span>
          </div>
          <div class="note-title-row">
            <span class="note-icon-plate" aria-hidden="true">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M8 6h13M8 12h13M8 18h13"/><path d="M3 6h.01M3 12h.01M3 18h.01"/></svg>
            </span>
            <div class="note-title-text">
              <h3>选择对话笔记</h3>
              <p>↑↓ 移动 · ↵ 引用 · 输入即筛选</p>
            </div>
            <button class="note-close" @click="closeNoteSidebar" title="关闭" aria-label="关闭">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            </button>
          </div>
          <div class="note-search">
            <svg class="note-search-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m16.5 16.5 4 4"/></svg>
            <input
              ref="noteSearchInputRef"
              v-model="noteSidebarSearchQuery"
              type="text"
              placeholder="输入标题或路径，即时筛选"
              aria-label="搜索笔记"
              @input="searchNoteSidebar"
            >
            <button
              v-if="noteSidebarSearchQuery"
              class="note-search-clear"
              title="清除搜索"
              aria-label="清除搜索"
              @click="clearNoteSidebarSearch"
            >
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            </button>
          </div>
        </header>

        <div class="note-body">
          <!-- 索引头（粘顶）：路径 + 抽屉标签；搜索时换成范围行 -->
          <section class="note-index-head" :class="{ searching: noteSidebarSearching }">
            <div v-if="!noteSidebarSearching" class="note-trail-row">
              <button v-if="noteSidebarFolderPath" class="note-back" @click="navigateNoteParent" title="返回上一层">
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
              </button>
              <nav class="note-trail" aria-label="路径">
                <button
                  class="note-trail-item"
                  :class="{ current: !noteSidebarFolderPath }"
                  title="仓库根目录"
                  @click="navigateNoteBreadcrumb(-1)"
                >~/vault</button>
                <template v-for="(seg, idx) in sidebarFolderSegments" :key="idx + '-' + seg">
                  <span class="note-trail-sep">/</span>
                  <span v-if="idx === sidebarFolderSegments.length - 1" class="note-trail-item current">{{ seg }}</span>
                  <button v-else class="note-trail-item" @click="navigateNoteBreadcrumb(idx)">{{ seg }}</button>
                </template>
              </nav>
              <span class="note-count">抽屉 <b>{{ padNoteNo(noteSidebarFolders.length) }}</b> · 笔记 <b>{{ padNoteNo(noteSidebarNotes.length) }}</b></span>
            </div>

            <!-- 抽屉标签行：前 3 个直接铺开，其余收进「其余 N」（3.6 密度降级） -->
            <div v-if="!noteSidebarSearching" class="note-folder-row">
              <span class="note-row-label">抽屉</span>
              <div class="note-folder-tabs">
                <button v-if="noteSidebarFolderPath" class="note-folder-tab back" @click="navigateNoteParent" title="返回上一层">
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
                  上一层
                </button>
                <button
                  v-for="(folder, idx) in visibleSidebarFolders"
                  :key="'f-' + folder"
                  class="note-folder-tab"
                  :title="'进入 ' + folder"
                  @click="navigateNoteFolder(folder)"
                >
                  <span class="note-tab-no">{{ padNoteNo(idx + 1) }}</span>
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
                  {{ folder }}
                </button>
              </div>

              <!-- 收纳入口：固定在裁剪容器之外，强调描边 + 淡底 + 计数 -->
              <div v-if="hiddenSidebarFolderCount > 0" class="note-folder-more-wrap">
                <button
                  class="note-folder-more"
                  :aria-expanded="noteFolderPopOpen"
                  :title="`展开全部抽屉（共 ${noteSidebarFolders.length} 个）`"
                  @click.stop="toggleNoteFolderPop"
                >
                  其余 <span class="mono">{{ hiddenSidebarFolderCount }}</span>
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
                </button>

                <!-- 抽屉清单：本地筛选，不触发扫描 -->
                <div v-if="noteFolderPopOpen" class="note-folder-pop" @click.stop>
                  <div class="note-pop-head"><span>Drawer index</span><span>共 {{ padNoteNo(noteSidebarFolders.length) }} 个</span></div>
                  <div class="note-pop-filter">
                    <input v-model="noteFolderFilter" type="text" placeholder="筛选抽屉…" aria-label="筛选抽屉">
                  </div>
                  <div class="note-pop-list">
                    <button
                      v-for="folder in filteredSidebarFolders"
                      :key="'p-' + folder.name"
                      class="note-pop-item"
                      @click="pickNoteFolder(folder.name)"
                    >
                      <span class="note-pop-no">{{ padNoteNo(folder.no) }}</span>
                      <span class="note-pop-name" :title="folder.name">{{ folder.name }}</span>
                      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
                    </button>
                    <div v-if="filteredSidebarFolders.length === 0" class="note-pop-empty">没有匹配的抽屉</div>
                  </div>
                </div>
              </div>
            </div>

            <!-- 搜索范围行：替代路径条与抽屉标签，避免与目录状态混淆 -->
            <template v-else>
              <div class="note-scope-row">
                <span class="note-scope-chip">搜索</span>
                <span class="note-scope-query">“{{ noteSidebarSearchQuery.trim() }}”</span>
                <span class="note-scope-count">命中 <b>{{ padNoteNo(noteSidebarNotes.length) }}</b> 篇</span>
              </div>
              <div class="note-scope-sub">全仓库匹配标题与正文 · 结果按相关度排序</div>
            </template>
          </section>

          <!-- 排序条：切标题排序只重排本地数组，编号随顺序重排 -->
          <div v-if="!noteSidebarLoading && noteSidebarNotes.length > 0" class="note-list-bar">
            <button class="note-sort" :class="{ on: noteSidebarSortMode === 'date' }" @click="setNoteSidebarSort('date')">最近修改</button>
            <button class="note-sort" :class="{ on: noteSidebarSortMode === 'title' }" @click="setNoteSidebarSort('title')">标题 A–Z</button>
            <span class="note-count">共 <b>{{ padNoteNo(noteSidebarNotes.length) }}</b> 篇</span>
          </div>

          <div class="note-ledger-wrap">
            <!-- 载入骨架：只做透明度脉冲，不做渐变扫光 -->
            <div v-if="noteSidebarLoading" class="note-ledger">
              <div v-for="n in 5" :key="'skel-' + n" class="note-skel-row">
                <span class="note-skel-line w30"></span>
                <span class="note-skel-col">
                  <span class="note-skel-line w75"></span>
                  <span class="note-skel-line w45"></span>
                </span>
              </div>
            </div>

            <!-- 台账：单一容器 + 行间 1px 分隔，扫读成本最低 -->
            <div v-else-if="displayedSidebarNotes.length > 0" class="note-ledger">
              <button
                v-for="(note, idx) in displayedSidebarNotes"
                :key="'n-' + note.path"
                class="note-sidebar-row"
                :class="{ selected: note.path === selectedNotePath, cursor: noteSidebarCursor === idx }"
                :data-note-index="idx"
                @click="selectConversationNote(note.path, note.title)"
              >
                <span class="note-row-no">{{ padNoteNo(idx + 1) }}</span>
                <span class="note-row-main">
                  <span class="note-row-title" :title="note.title">{{ note.title }}</span>
                  <span class="note-row-path" :title="note.path">{{ note.path }}</span>
                </span>
                <span class="note-row-meta">
                  <span>{{ formatNoteDate(note.modifiedAt) }}</span>
                  <span class="note-row-wc">{{ note.wordCount ? note.wordCount.toLocaleString() : '—' }}</span>
                </span>
              </button>
            </div>

            <!-- 空态：区分「搜索无结果」与「目录为空 / 仓库未配置」 -->
            <div v-else class="note-sidebar-empty">
              <div class="note-empty-face">·︿·</div>
              <p class="note-empty-title">
                {{ noteSidebarSearching ? '没有找到匹配的笔记' : (vaultReady ? '这个抽屉还是空的' : '笔记仓库还没配置') }}
              </p>
              <p class="note-empty-hint">
                {{ noteSidebarSearching
                  ? '换个关键词，或清空搜索回到目录列表'
                  : (vaultReady ? '把 .md 文件放进当前目录即可自动识别' : '到 设置 → 笔记仓库 指定一个本地目录') }}
              </p>
              <button v-if="noteSidebarSearching" class="note-empty-btn" @click="clearNoteSidebarSearch">返回目录列表</button>
            </div>
          </div>
        </div>

        <!-- 抽屉脚：已选条 + 键位提示 -->
        <footer class="note-foot">
          <div v-if="selectedNotePath" class="note-selbar">
            <span class="note-sel-dot"></span>
            <span class="note-sel-text">当前引用：<b>{{ selectedNoteTitle }}</b></span>
            <button class="note-sel-clear" @click="deselectConversationNote">取消选择</button>
          </div>
          <div class="note-keybar">
            <span class="note-key-group"><kbd>↑</kbd><kbd>↓</kbd> 选择</span>
            <span class="note-key-group"><kbd>↵</kbd> 引用</span>
            <span class="note-key-group"><kbd>esc</kbd> 关闭</span>
            <span class="note-key-count">END OF INDEX · 已载入 <b>{{ padNoteNo(noteSidebarNotes.length) }}</b></span>
          </div>
        </footer>
      </div>
    </div>

    <!-- 交接详情 Drawer：右侧滑动面板（模式同笔记选择侧边栏），查看交接全文 + 心跳思考证据 -->
    <div v-if="showHandoffDrawer" class="handoff-drawer-overlay" @click.self="closeHandoffDrawer">
      <div class="handoff-drawer">
        <template v-if="handoffDetail">
          <!-- 头部：类型标签 + 标题 + 关闭 -->
          <div class="handoff-drawer-header">
            <span class="handoff-type-tag" :class="{ ask: handoffDetail.item.type === 'ask' }">
              {{ handoffDetail.item.type === 'ask' ? '需确认' : '通知' }}
            </span>
            <h3 class="handoff-drawer-title" :title="handoffDetail.item.title">{{ handoffDetail.item.title }}</h3>
            <button class="handoff-drawer-close" @click="closeHandoffDrawer" title="关闭">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            </button>
          </div>
          <!-- meta 行：来源规则 + 完整时间（详情页用确切时间，区别于 popover 的相对化时间） -->
          <div class="handoff-drawer-meta">
            <span v-if="handoffDetail.item.ruleName">来源: 心跳规则「{{ handoffDetail.item.ruleName }}」</span>
            <span>{{ new Date(handoffDetail.item.createdAt).toLocaleString('zh-CN') }}</span>
          </div>
          <!-- 滚动正文区：事项全文 + 建议操作 + 思考证据 -->
          <div class="handoff-drawer-body">
            <!-- 事项全文：markdown 渲染（Agent 输出 md 语法，复用消息正文渲染管线） -->
            <div class="handoff-drawer-content markdown-body" v-html="renderHandoffMarkdown(handoffDetail.item.content)"></div>
            <!-- Agent 建议的操作 -->
            <div v-if="Array.isArray(handoffDetail.item.suggestedActions) && handoffDetail.item.suggestedActions.length > 0" class="handoff-drawer-section">
              <div class="handoff-drawer-section-title">Agent 建议的操作</div>
              <ul class="handoff-drawer-actions-list">
                <li v-for="(action, i) in handoffDetail.item.suggestedActions" :key="i">{{ action }}</li>
              </ul>
            </div>
            <!-- 心跳思考证据：可折叠区块（默认收起，长内容不喧宾夺主）；markdown 渲染 -->
            <div v-if="handoffDetail.heartbeatThinking" class="handoff-drawer-section">
              <button class="handoff-drawer-collapse" @click="toggleHandoffThinking">
                <svg class="handoff-collapse-icon" :class="{ expanded: handoffThinkingExpanded }" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
                Agent 思考过程（同规则最近一次心跳）
              </button>
              <div v-if="handoffThinkingExpanded" class="handoff-drawer-thinking markdown-body" v-html="renderHandoffMarkdown(handoffDetail.heartbeatThinking)"></div>
            </div>
          </div>
          <!-- 底部操作条：与 popover 操作语义一致（复用同一套销账/注入逻辑） -->
          <div class="handoff-drawer-footer">
            <button class="handoff-btn" @click="dismissHandoffFromDrawer">忽略</button>
            <button class="handoff-btn handoff-btn-primary" @click="injectHandoffFromDrawer">接续处理</button>
          </div>
        </template>
      </div>
    </div>

    <!-- Generic Input Modal -->
    <div v-if="showInputModal" class="modal-overlay" @click.self="handleModalCancel">
      <div class="modal">
        <h3>{{ inputModalTitle }}</h3>
        <input 
          v-model="inputModalValue" 
          class="modal-input" 
          :placeholder="inputModalPlaceholder" 
          @keydown.enter="handleModalConfirm"
          @keydown.esc="handleModalCancel"
          autofocus
        />
        <div class="modal-actions">
          <button class="btn-cancel" @click="handleModalCancel">取消</button>
          <button class="btn-confirm" @click="handleModalConfirm">确认</button>
        </div>
      </div>
    </div>

    <!-- HITL (Human-in-the-Loop) 交互面板 -->
    <div v-if="hitlRequest" class="hitl-panel">
      <div class="hitl-header">
        <!-- 阶段7 T7-3：emoji 改线性盾形图标（无 emoji UI 约定）；详情渲染逻辑（48bb80b）零改动 -->
        <span class="hitl-icon">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M12 2l8 4v6c0 5-3.4 8.6-8 10-4.6-1.4-8-5-8-10V6l8-4z"/></svg>
        </span>
        <span class="hitl-title">{{ hitlRequest.title }}</span>
      </div>
      <p class="hitl-message">{{ hitlRequest.message }}</p>

      <!-- 结构化详情块（方案②）：原文/新文对比预览，内容按 markdown 渲染 -->
      <!-- markdown-body 类复用消息正文的全部 :deep 样式（代码块/表格/列表/引用） -->
      <div
        v-for="(detail, idx) in hitlRequest.details"
        :key="hitlRequest.id + '-detail-' + idx"
        class="hitl-detail"
        :class="'hitl-detail--' + (detail.tone || 'neutral')"
      >
        <div class="hitl-detail-label">{{ detail.label }}</div>
        <div class="hitl-detail-content markdown-body" v-html="renderHITLDetail(detail)"></div>
      </div>

      <!-- INPUT 类型：文本输入 -->
      <div v-if="hitlRequest.type === 'input'" class="hitl-input-group">
        <input
          v-model="hitlInputValue"
          class="hitl-input"
          :placeholder="hitlRequest.placeholder || '请输入...'"
          @keydown.enter="respondHITL(true)"
          autofocus
        />
      </div>

      <!-- SELECT 类型：选项选择 -->
      <div v-if="hitlRequest.type === 'select' && hitlRequest.options" class="hitl-options">
        <button
          v-for="(opt, idx) in hitlRequest.options"
          :key="opt + '-' + idx"
          class="hitl-option"
          :class="{ active: hitlSelectedOption === opt }"
          @click="hitlSelectedOption = opt"
        >
          {{ opt }}
        </button>
      </div>

      <div class="hitl-actions">
        <button class="hitl-approve" @click="respondHITL(true)">
          {{ hitlRequest.type === 'confirm' ? '确认' : '提交' }}
        </button>
        <button class="hitl-reject" @click="respondHITL(false)">拒绝</button>
      </div>
    </div>

    <!-- 当 HITL 弹窗显示时，将进度气泡移到左下角，避免遮挡 HITL 交互面板 -->
    <div v-if="isLoading" class="progress-indicator" :class="{ 'progress-indicator--hitl-active': hitlRequest }">
      <div class="progress-spinner"></div>
      <span class="progress-text" v-if="currentAgentSteps.length > 0">
        {{ getAgentProgressText() }}
      </span>
      <span class="progress-text" v-else>正在处理任务...</span>
      <button class="stop-btn" @click="stopGeneration" title="停止生成">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><rect x="4" y="4" width="16" height="16" rx="2"/></svg>
        <span>停止</span>
      </button>
    </div>

    <!-- Toast Notification -->
    <div v-if="showToast" class="toast" :class="toastType">
      {{ toastMessage }}
    </div>
  </div>
</template>

<style scoped>
.chat-window {
  flex: 1;
  display: flex;
  flex-direction: column;
  height: 100%;
  padding: 48px 54px;
  box-sizing: border-box;
  position: relative;
}

.status-header {
  display: flex;
  justify-content: space-between;
  font-size: var(--fs-sm);
  color: var(--text-2);
  letter-spacing: 1.5px;
  text-transform: uppercase;
  margin-bottom: 28px;
  flex-shrink: 0;
}

/* ===== 无可用服务商兜底引导条（消息流之外的常驻行动入口） ===== */
.setup-banner {
  display: flex;
  align-items: center; /* 多高度元素混排行必须显式居中（项目教训） */
  gap: 10px;
  padding: 8px 14px;
  margin-bottom: 18px;
  flex-shrink: 0;
  background: var(--accent-soft);
  border: 1px solid var(--border);
  border-radius: var(--r-md);
}

.setup-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--warning);
  flex-shrink: 0;
}

.setup-text {
  flex: 1;
  font-size: var(--fs-md);
  color: var(--text-2);
  text-transform: none; /* 提示文案不走 header 的大写字距风格 */
  letter-spacing: normal;
}

.setup-btn {
  height: 28px;
  padding: 0 14px;
  border: none;
  border-radius: 7px;
  background: var(--accent);
  color: #fff;
  font-size: var(--fs-base);
  font-family: inherit;
  cursor: pointer;
  transition: background 0.12s ease;
  flex-shrink: 0;
}

.setup-btn:hover {
  background: var(--accent-hover);
}

.status-left {
  display: flex;
  align-items: center;
  gap: 16px;
}

.profile-info-header {
  display: flex;
  align-items: center;
  gap: 6px;
  user-select: none;
}

.profile-avatar-small {
  font-size: var(--fs-md);
}

.profile-name-small {
  font-size: var(--fs-sm);
  letter-spacing: 1px;
}

.status-right {
  display: flex;
  align-items: center;
  gap: 18px;
}

/*
  新建对话 + 仓库状态（阶段7 C-2）：容器形态全部交给全局 chip 家族
  （28px 高 / 1px --border / 圆角 7px / --panel 底，hover 描边加深），
  scoped 仅保留状态语义：disabled 三态与仓库状态点。
  覆盖 .status-header 的 1.5px 宽字距（该字距对中文只剩松散），纯 CSS 无 emoji。
*/
.new-chat-tag {
  letter-spacing: 0.5px;
}

/* disabled：退灰 = 不可用；显式压掉 chip:hover 描边加深，保持 title 提示可弹出（不能 pointer-events:none） */
.new-chat-tag:disabled,
.new-chat-tag:disabled:hover {
  color: var(--text-3);
  border-color: var(--border);
  background: var(--panel);
  cursor: not-allowed;
  opacity: 0.55;
}

.vault-tag {
  letter-spacing: 0.5px;
  /* 已选笔记名可能较长：限宽省略，chip 形态不撑破头部 */
  max-width: 260px;
}

.vault-label {
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 纯 CSS 状态点：ready 绿 / notready 中性灰，语义色随主题自适应 */
.state-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
  transition: background 0.18s;
}

.vault-tag.ready .state-dot {
  background: var(--ok);
}

.vault-tag.notready .state-dot {
  background: var(--text-3);
  opacity: 0.55;
}

.messages {
  flex: 1;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 20px;
  padding-right: 10px;
}

/* 滚动条：T1-1 起由全局样式统一（原 4 处本地实现与全局基线重复，已删除） */

/*
  消息区（阶段7 T7-1 · C-3 采纳）：
  - 用户消息 = 右对齐白底气泡（--panel 底 + 1px --border，圆角 --r-lg 且右下 4px 方向感，--shadow-1）
  - agent 消息 = 无气泡阅读流：人格 emoji 头像悬挂左缘，正文不装箱（含 steps 面板/操作组）
  - system 消息 = ok 色浅底虚线卡（color-mix 令牌化）
  布局保持现有全宽消息流（D-4：布局以现有产品为准，不引入 demo 的 740px 窄栏）
*/
.ai-card {
  position: relative;
  color: var(--text);
}

/* agent 消息容器：左缘让位给头像（28px 头像 + 12px 间距） */
.ai-card.msg-assistant {
  padding-left: 40px;
}

/* agent 头像：人格配置 emoji，neutral-soft 底圆角方块（用户指定人格头像替代 demo 渐变脸标） */
.agent-avatar {
  position: absolute;
  left: 0;
  top: 2px;
  width: 28px;
  height: 28px;
  border-radius: var(--r-sm);
  background: var(--neutral-soft);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 14px;
  line-height: 1;
  user-select: none;
}

.user-card {
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--r-lg) var(--r-lg) 4px var(--r-lg);
  padding: 11px 15px;
  box-shadow: var(--shadow-1);
  align-self: flex-end;
  max-width: 78%;
}

.system-card {
  background: color-mix(in srgb, var(--ok) 6%, transparent);
  border: 1px dashed color-mix(in srgb, var(--ok) 25%, transparent);
  border-radius: var(--r-md);
  padding: 12px 16px;
  max-width: 90%;
  font-size: 0.9em;
}

/*
  操作组（规范 7.4）：默认隐藏，hover / 键盘聚焦（focus-within 可达性兜底，
  与 Settings p-actions 同惯例）浮现；icon-btn 语言 = 28px 透明底方块。
  pointer-events: none —— 隐形态不接收点击，防止误触"看不见的按钮"（显现后恢复）。
*/
.card-tools {
  display: flex;
  gap: 4px;
  margin-top: 10px;
  opacity: 0;
  pointer-events: none; /* 隐藏时禁用交互 */
  transition: opacity 0.15s;
}

.ai-card:hover .card-tools,
.ai-card:focus-within .card-tools {
  opacity: 1;
  pointer-events: auto; /* 显现后恢复可点击，键盘聚焦可达性兜底 */
}

/*
  用户消息操作组（移出气泡）：绝对定位悬挂于气泡左下侧，与气泡底部对齐——
  主流 IM 惯例，视线从气泡末尾自然延续到按钮；气泡回归内容真实高度。
  hover 链桥接（bugfix）：外置间隙（right: calc(100% + Npx)）不属于任何元素的盒模型，
  鼠标穿越时 .ai-card:hover 中断 → 按钮淡出且 pointer-events 立即失效，无法点中。
  改为 right: 100%（容器右缘贴住气泡 padding box 左缘）+ padding-right 再造视觉间隙：
  padding 属于盒模型、可参与 hover 命中，"气泡 → 容器 padding → 按钮"指针路径全程连续。
  隐藏态容器 pointer-events: none，桥接区不产生多余热区。
  Assistant 消息为无气泡阅读流，操作组保持正文下方的文档流位置不变。
*/
.user-card .card-tools {
  position: absolute;
  right: 100%;
  bottom: 0;
  margin-top: 0;
  padding-right: 8px; /* 视觉间隙由 padding 承担（盒模型内、可命中），替代外置 calc 间隙（hover 死区） */
}

/* ===== Agent 步骤面板（阶段7 T7-2）：规范 7.3 tool-card 语言 ===== */
/* 容器：--panel 底 + 1px --border + --r-md + --shadow-1，嵌在 agent 无气泡正文流中 */
.agent-steps-panel {
  margin: 12px 0;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--panel);
  box-shadow: var(--shadow-1);
  overflow: hidden;
}

/* 头部：panel-2 底 + 下分隔线，点击折叠逻辑沿用 toggleAgentSteps 不变 */
.agent-steps-header {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 9px 13px;
  background: var(--panel-2);
  border-bottom: 1px solid var(--border-soft);
  cursor: pointer;
  user-select: none;
  transition: background 0.12s;
}

.agent-steps-header:hover {
  background: var(--hover);
}

/* 22px 强调浅底图标位（规范 tool-icon） */
.agent-steps-icon {
  width: 22px;
  height: 22px;
  border-radius: 6px;
  background: var(--accent-soft);
  color: var(--accent);
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
}

.agent-steps-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text);
}

/* mono 能力标识：步骤计数（规范 tool-cap） */
.agent-steps-cap {
  font-size: 11.5px;
  color: var(--text-3);
  font-family: var(--mono);
}

/* 折叠指示：CSS 旋转箭头（替代 ▼/▶ 文本符号），.15s 状态切换动效 */
.agent-steps-toggle {
  margin-left: auto;
  display: flex;
  align-items: center;
  color: var(--text-3);
  transition: transform 0.15s;
}

.agent-steps-toggle.collapsed {
  transform: rotate(-90deg);
}

/* 步骤列表：mono 行语言（规范 tool-card-body），色彩语义收敛到 role 标签 */
.agent-steps-list {
  padding: 8px 13px 10px;
  font-family: var(--mono);
  font-size: 12px;
  line-height: 1.9;
  color: var(--text-2);
}

.agent-step-item {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 2px 0;
}

/* 结果行缩进：维持「调用 → 结果」的层级读感 */
.agent-step-item.step-tool_result {
  padding-left: 16px;
}

/* 思考中行：斜体示弱 */
.agent-step-item.step-thinking .step-desc {
  font-style: italic;
  color: var(--text-3);
}

/* 角色标签（规范 7.2 role 语言）：4px 圆角小方块，默认中性 */
.step-role {
  flex: none;
  margin-top: 5px;
  font-family: var(--sans);
  font-size: 10px;
  letter-spacing: 0.05em;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--neutral-soft);
  color: var(--text-3);
}

/* 工具类 = accent */
.agent-step-item.step-tool_call .step-role,
.agent-step-item.step-tool_progress .step-role {
  background: var(--accent-soft);
  color: var(--accent);
}

/* 结果 / 回复 = ok */
.agent-step-item.step-tool_result .step-role,
.agent-step-item.step-hitl_response .step-role {
  background: var(--ok-soft);
  color: var(--ok);
}

/* 确认等待 = warn */
.agent-step-item.step-hitl_request .step-role {
  background: color-mix(in srgb, var(--warn) 12%, transparent);
  color: var(--warn);
}

/* 错误 = danger */
.agent-step-item.step-error .step-role {
  background: color-mix(in srgb, var(--danger) 10%, transparent);
  color: var(--danger);
}

/* 行文本语义：仅错误/确认需要在正文强调，其余色彩由 role 标签承担 */
.agent-step-item.step-error {
  color: var(--danger);
}

.agent-step-item.step-hitl_request {
  color: var(--warn);
  font-weight: 500;
}

/* reasoning 步骤：原生 <details> 子折叠块，与普通行视觉区分 */
.agent-step-item.step-reasoning {
  display: block;
  margin: 3px 0;
  padding: 0;
  border-radius: 6px;
  overflow: hidden;
}

/* summary 行：flex 布局让角色标签与描述对齐，去掉原生三角标记 */
.agent-step-details > summary {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 3px 6px;
  cursor: pointer;
  user-select: none;
  list-style: none;
  font-style: italic;
  border-radius: 6px;
}

.agent-step-details > summary::-webkit-details-marker {
  display: none;
}

.agent-step-details > summary:hover {
  background: var(--hover);
}

/* 推理思考链全文：pre-wrap 保留换行，中性浅底圆角块 + 限高防刷屏 */
.reasoning-content {
  margin: 2px 0 4px 0;
  padding: 6px 10px;
  background: var(--neutral-soft);
  border-radius: 6px;
  font-size: 11.5px;
  color: var(--text-3);
  font-style: italic;
  line-height: 1.7;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 320px;
  overflow-y: auto;
}

.step-desc {
  word-break: break-all;
}

/* 操作组按钮：icon-btn 语言（规范 4.2），功能语义通过 title 提示传达 */
.tool-btn {
  width: 28px;
  height: 28px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
  padding: 0;
  border-radius: 6px;
  transition: background 0.12s, color 0.12s;
}

.tool-btn:hover {
  background: var(--hover);
  color: var(--text);
}

:deep(.markdown-body) {
  font-size: var(--fs-md);
  line-height: 1.7;
  color: var(--text);
}

:deep(.markdown-body p) {
  margin-bottom: 12px;
}

:deep(.markdown-body p:last-child) {
  margin-bottom: 0;
}

:deep(.markdown-body pre) {
  padding: 16px;
  border-radius: var(--radius-lg);
  overflow-x: auto;
  border: 1px solid var(--border);
}

/* ===== 代码块容器：语言标签 + 复制按钮（fence rule 生成，方案 C-⑤） ===== */
/* 两主题统一深色 header（与黑底代码块策略一致，无需 light-theme 覆盖） */
:deep(.markdown-body .md-code-block) {
  margin: 12px 0;
}

:deep(.markdown-body .md-code-header) {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 6px 12px;
  background: #161b22;
  border: 1px solid #30363d;
  border-bottom: none;
  border-radius: var(--radius-lg) var(--radius-lg) 0 0;
}

:deep(.markdown-body .md-code-lang) {
  font-size: var(--fs-xs);
  color: #8b949e;
  font-family: monospace;
  letter-spacing: 0.3px;
}

:deep(.markdown-body .md-code-copy) {
  background: transparent;
  border: none;
  color: #8b949e;
  font-size: var(--fs-xs);
  cursor: pointer;
  padding: 2px 8px;
  border-radius: var(--radius-sm);
  transition: all 0.15s;
}

:deep(.markdown-body .md-code-copy:hover) {
  color: #f3f4f6;
  background: rgba(255, 255, 255, 0.1);
}

/* 容器内 pre：承接 header 边框，闭合下圆角（覆盖基础 pre 的独立边框） */
:deep(.markdown-body .md-code-block pre.hljs) {
  margin: 0;
  border: 1px solid #30363d;
  border-radius: 0 0 var(--radius-lg) var(--radius-lg);
}

/* ===== mermaid 图表容器（方案 C-⑥：流式期间显示源码占位，完成后替换为 SVG） ===== */
:deep(.markdown-body .md-mermaid) {
  margin: 12px 0;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--panel);
  overflow-x: auto;
}

:deep(.markdown-body .md-mermaid svg) {
  max-width: 100%;
  height: auto;
  display: block;
  margin: 0 auto;
}

/* 源码占位（流式中/渲染失败时可见）：覆盖基础 pre 样式，避免双重边框与横向滚动 */
:deep(.markdown-body .md-mermaid .md-mermaid-src) {
  margin: 0;
  padding: 0;
  background: transparent;
  border: none;
  border-radius: 0;
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--text-2);
  font-size: var(--fs-sm);
}

/* 渲染失败的图表：警示边框提示用户源码有语法问题 */
:deep(.markdown-body .md-mermaid.md-mermaid-error) {
  border-color: var(--warn);
}

/* highlight.js 代码块：使用主题自带的深色背景与文字色（github-dark） */
:deep(.markdown-body pre.hljs) {
  background: #0d1117;
  color: #c9d1d9;
}

/* 代码块内的 code 元素：取消行内代码的背景与内边距，避免双层背景 */
:deep(.markdown-body pre code) {
  background: transparent;
  padding: 0;
  border-radius: 0;
  font-size: var(--fs-base);
}

:deep(.markdown-body code) {
  background: var(--chip-bg);
  padding: 3px 7px;
  border-radius: var(--radius-sm);
  font-family: monospace;
  font-size: var(--fs-base);
}

:deep(.markdown-body a) {
  color: var(--accent);
  text-decoration: none;
  transition: opacity 0.2s;
}

:deep(.markdown-body a:hover) {
  opacity: 0.8;
}

:deep(.wikilink) {
  color: var(--accent);
  cursor: pointer;
  text-decoration: none;
  border-bottom: 1px dashed var(--accent);
  transition: all 0.2s;
}

:deep(.wikilink:hover) {
  border-bottom-style: solid;
}

:deep(.note-link) {
  color: var(--accent);
  text-decoration: none;
  border-bottom: 1px dashed var(--accent);
  transition: all 0.2s;
}

:deep(.note-link:hover) {
  border-bottom-style: solid;
}

/* ===== Markdown 表格样式（修复表格无边框问题） ===== */
:deep(.markdown-body table) {
  border-collapse: collapse;
  width: 100%;
  margin: 12px 0;
  font-size: var(--fs-sm);
  /* 宽表格横向滚动：避免窄气泡中表格被截断 */
  display: block;
  overflow-x: auto;
}

:deep(.markdown-body thead) {
  background: var(--soft);
}

:deep(.markdown-body th),
:deep(.markdown-body td) {
  border: 1px solid var(--border);
  padding: 8px 12px;
  text-align: left;
  white-space: nowrap;
}

:deep(.markdown-body th) {
  font-weight: 600;
  color: var(--text);
}

:deep(.markdown-body tbody tr:nth-child(even)) {
  background: var(--chip-bg);
}

:deep(.markdown-body tbody tr:hover) {
  background: var(--hover);
}

/* ===== 标题样式 ===== */
:deep(.markdown-body h1),
:deep(.markdown-body h2),
:deep(.markdown-body h3),
:deep(.markdown-body h4),
:deep(.markdown-body h5),
:deep(.markdown-body h6) {
  margin: 18px 0 10px;
  font-weight: 600;
  line-height: 1.3;
  color: var(--text);
}

:deep(.markdown-body h1) {
  font-size: 1.5em;
  padding-bottom: 0.3em;
  border-bottom: 1px solid var(--border);
}

:deep(.markdown-body h2) {
  font-size: 1.3em;
  padding-bottom: 0.3em;
  border-bottom: 1px solid var(--border);
}

:deep(.markdown-body h3) {
  font-size: 1.15em;
}

:deep(.markdown-body h4) {
  font-size: 1em;
}

:deep(.markdown-body h5) {
  font-size: 0.9em;
  color: var(--text-2);
}

:deep(.markdown-body h6) {
  font-size: 0.85em;
  color: var(--text-2);
}

:deep(.markdown-body h1:first-child,
.markdown-body h2:first-child,
.markdown-body h3:first-child,
.markdown-body h4:first-child,
.markdown-body h5:first-child,
.markdown-body h6:first-child) {
  margin-top: 0;
}

/* ===== 列表样式 ===== */
:deep(.markdown-body ul),
:deep(.markdown-body ol) {
  margin: 8px 0 12px;
  padding-left: 24px;
}

:deep(.markdown-body li) {
  margin-bottom: 4px;
}

:deep(.markdown-body li > ul,
.markdown-body li > ol) {
  margin: 4px 0 0;
}

/* ===== 引用块样式 ===== */
:deep(.markdown-body blockquote) {
  margin: 12px 0;
  padding: 8px 14px;
  border-left: 3px solid var(--accent);
  background: var(--soft);
  color: var(--text-2);
  border-radius: 0 var(--radius-sm) var(--radius-sm) 0;
}

:deep(.markdown-body blockquote p:last-child) {
  margin-bottom: 0;
}

/* ===== 图片样式：防止溢出气泡 ===== */
:deep(.markdown-body img) {
  max-width: 100%;
  height: auto;
  border-radius: var(--radius-sm);
}

/* ===== 分割线样式 ===== */
:deep(.markdown-body hr) {
  border: none;
  border-top: 1px solid var(--border);
  margin: 16px 0;
}

/* ===== 用户消息文本样式 ===== */
/* 用户消息不走 markdown，用 pre-wrap 保留输入框中的换行与连续空格 */
.user-msg-text {
  white-space: pre-wrap;
  word-break: break-word;
  font-size: var(--fs-md);
  line-height: 1.7;
  color: var(--text);
}

.input-system {
  margin-top: 24px;
  flex-shrink: 0;
  position: relative;
}

.suggestions-popup {
  position: absolute;
  bottom: 100%;
  left: 0;
  margin-bottom: 10px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  width: 320px;
  z-index: var(--z-dropdown);
  box-shadow: var(--shadow-3);
  overflow: hidden;
}

.suggestion-item {
  padding: 12px 16px;
  display: flex;
  align-items: center;
  gap: 12px;
  cursor: pointer;
  color: var(--text-2);
  font-size: var(--fs-base);
  transition: all 0.2s;
}

.suggestion-item:hover,
.suggestion-item.active {
  background: var(--accent-soft);
  color: var(--text);
}

.suggestion-icon {
  font-size: var(--fs-md);
}

/* ===== 输入区 composer（阶段7 T7-4）：三段式容器 = 引用 chip 行 + textarea + 操作条 ===== */
.composer {
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  box-shadow: var(--shadow-2);
  overflow: hidden;
  transition: border-color 0.15s;
}

/* 聚焦态：描边加深（替代旧的左侧 3px 强调条 + 边框变色方案） */
.composer:focus-within {
  border-color: var(--text-3);
}

/* 引用 chip 行（已确认决策项）：已选对话笔记时显示 */
.composer-context {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 10px 14px 0;
}

.ctx-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--text-2);
  background: var(--chip-bg);
  border: 1px solid var(--border-soft);
  padding: 3px 9px;
  border-radius: 99px;
  max-width: 100%;
}

/* 强调色小圆点：引用态视觉锚点（规范 ctx-chip） */
.ctx-chip .dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent);
  flex: none;
}

.ctx-chip-remove {
  display: flex;
  align-items: center;
  border: none;
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
  padding: 0;
  border-radius: 50%;
  transition: color 0.12s;
}

.ctx-chip-remove:hover {
  color: var(--danger);
}

/* textarea：透明嵌入 composer，外观由容器统管（原 --input-bg 描边 + 左侧强调条方案废弃） */
.input-field {
  width: 100%;
  background: transparent;
  border: none;
  padding: 12px 16px 6px;
  color: var(--text);
  outline: none;
  font-size: 14.5px;
  line-height: 1.6;
  box-sizing: border-box;
  resize: none;
  overflow-y: hidden;
  min-height: 54px;
  /* 兜底最大高度，配合 adjustTextareaHeight 的 6 行限制；inline height 会动态覆盖 */
  max-height: 240px;
  font-family: inherit;
}

.input-field:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.input-field::placeholder {
  color: var(--text-3);
}

/* 操作条：附件/图片按钮 + kbd 提示 + 上下文胶囊 + 字数统计 + 发送键 */
.composer-bar {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 6px 10px 10px;
}

/* 附件/图片按钮：icon-btn 语言，30px 透明底 */
.attachment-btn {
  flex: none;
  width: 30px;
  height: 30px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
  padding: 0;
  transition: background 0.12s, color 0.12s;
}

.attachment-btn:hover:not(:disabled) {
  background: var(--hover);
  color: var(--text);
}

.attachment-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

/* ===== T1.6b：MCP 挂载入口 + 挂载选择 popover ===== */
/* 入口容器：popover 的相对定位锚点（向上弹出） */
.mcp-entry {
  position: relative;
  flex: none;
  display: flex;
}

/* 按钮强调态：popover 打开或已有挂载时染强调色 */
.attachment-btn.mcp-active {
  color: var(--accent);
}

/* MCP 挂载 chip：dot 用成功色，与引用笔记的强调色区分 */
.mcp-chip .dot {
  background: var(--success);
}

/* 挂载选择 popover：Teleport 到 body + fixed 定位（left/bottom 由 toggle 时按按钮位置内联提供），
   规避 composer overflow: hidden 对向上弹层的裁剪（bug 修复） */
.mcp-popover {
  position: fixed;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  padding: 6px;
  min-width: 250px;
  max-width: 320px;
  z-index: var(--z-dropdown);
  box-shadow: var(--shadow-3);
}

.mcp-popover-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text);
  padding: 6px 10px 2px;
}

.mcp-popover-sub {
  font-size: 11px;
  color: var(--text-3);
  padding: 0 10px 7px;
  border-bottom: 1px solid var(--border-soft);
  line-height: 1.5;
}

.mcp-popover-list {
  padding: 4px 2px 2px;
  max-height: 240px;
  overflow-y: auto;
}

/* 服务器行：整行可点切换挂载 */
.mcp-server-row {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  border: none;
  background: transparent;
  border-radius: 6px;
  padding: 7px 8px;
  cursor: pointer;
  font-size: 12.5px;
  color: var(--text);
  text-align: left;
  font-family: inherit;
  transition: background 0.12s;
}

.mcp-server-row:hover {
  background: var(--hover);
}

/* 勾选框（纯 CSS 方形指示器，无 emoji） */
.mcp-check {
  flex: none;
  width: 15px;
  height: 15px;
  border: 1.5px solid var(--text-3);
  border-radius: 4px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #fff;
  background: transparent;
  transition: background 0.12s, border-color 0.12s;
}

.mcp-server-row.mounted .mcp-check {
  background: var(--accent);
  border-color: var(--accent);
}

.mcp-server-name {
  flex: 0 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 500;
}

/* 行尾元信息：连接状态点 + 工具数 */
.mcp-server-meta {
  margin-left: auto;
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--text-3);
  white-space: nowrap;
}

/* 连接状态点：已连接绿 / 连接中琥珀 / 其他中性 */
.mcp-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex: none;
}

.mcp-dot.ok { background: var(--success); }
.mcp-dot.busy { background: var(--warning); }
.mcp-dot.bad { background: var(--text-3); opacity: 0.6; }

/* ========== Agent 交接收件箱 ========== */

/* 徽标绝对定位的锚点（relative 使 badge 相对按钮右上角） */
.handoff-entry .attachment-btn {
  position: relative;
}

/* 入口徽标：右上角绝对定位数字胶囊（纯 CSS 指示器，无 emoji） */
.handoff-badge {
  position: absolute;
  top: 1px;
  right: 1px;
  min-width: 14px;
  height: 14px;
  padding: 0 3px;
  border-radius: 99px;
  background: var(--danger);
  color: #fff;
  font-size: 9.5px;
  font-weight: 600;
  line-height: 14px;
  text-align: center;
  box-sizing: border-box;
  pointer-events: none;
}

/* 收件箱 popover 宽度略大于 MCP（需展示标题与操作按钮） */
.handoff-popover {
  min-width: 280px;
  max-width: 360px;
}

/* 空态提示 */
.handoff-empty {
  padding: 18px 10px;
  text-align: center;
  font-size: 12px;
  color: var(--text-3);
}

/* 交接条目卡片 */
.handoff-item {
  padding: 8px;
  border-radius: 6px;
  transition: background 0.12s;
}

.handoff-item:hover {
  background: var(--hover);
}

.handoff-item-head {
  display: flex;
  align-items: center;
  gap: 6px;
}

/* 类型标签：通知=中性 / 需确认=警示色（ask 需要用户动作，视觉上更醒目） */
.handoff-type-tag {
  flex: none;
  font-size: 10px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 99px;
  background: var(--chip-bg);
  color: var(--text-3);
  border: 1px solid var(--border-soft);
}

.handoff-type-tag.ask {
  background: color-mix(in srgb, var(--warning) 14%, transparent);
  color: var(--warning);
  border-color: color-mix(in srgb, var(--warning) 35%, transparent);
}

.handoff-item-title {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text);
}

.handoff-item-meta {
  margin-top: 3px;
  font-size: 11px;
  color: var(--text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 条目操作按钮行 */
.handoff-item-actions {
  display: flex;
  gap: 6px;
  margin-top: 7px;
}

.handoff-btn {
  border: 1px solid var(--border-soft);
  background: transparent;
  color: var(--text-2);
  font-size: 11px;
  padding: 3px 10px;
  border-radius: 5px;
  cursor: pointer;
  font-family: inherit;
  transition: background 0.12s, border-color 0.12s;
}

.handoff-btn:hover {
  background: var(--hover);
}

/* 主操作（接续处理）：accent 强调 */
.handoff-btn-primary {
  background: var(--accent);
  border-color: var(--accent);
  color: #fff;
}

.handoff-btn-primary:hover {
  background: var(--accent);
  opacity: 0.88;
}

/* 交接 chip：dot 用 warning 色与笔记(accent)/MCP(success) 区分 */
.handoff-chip .dot {
  background: var(--warning);
}

/* popover 条目标题区：可点击打开详情 Drawer（chevron 右指暗示） */
.handoff-item-main {
  cursor: pointer;
  border-radius: 6px;
  transition: background 0.12s;
}

.handoff-item-main.loading {
  opacity: 0.55;
  pointer-events: none;
}

.handoff-item-chevron {
  flex: none;
  color: var(--text-3);
  opacity: 0;
  transition: opacity 0.12s, transform 0.12s;
}

.handoff-item:hover .handoff-item-chevron {
  opacity: 1;
}

/* ===== 交接详情 Drawer（右侧滑动面板，模式复用笔记选择侧边栏） ===== */

/* 全屏遮罩 + 右侧对齐（与 note-sidebar-overlay 同构） */
.handoff-drawer-overlay {
  position: fixed;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  background: rgba(0, 0, 0, 0.3);
  z-index: var(--z-modal);
  display: flex;
  justify-content: flex-end;
}

/* 面板：420px（比笔记面板 360px 宽，承载长文阅读）+ 右滑入场动画（keyframes 复用 slideInRight） */
.handoff-drawer {
  width: 420px;
  height: 100%;
  background: var(--panel);
  border-left: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  padding-top: 48px;
  animation: slideInRight 0.2s ease;
}

/* 头部：类型标签 + 单行截断标题 + 关闭按钮 */
.handoff-drawer-header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 14px 16px;
  border-bottom: 1px solid var(--border);
}

.handoff-drawer-title {
  flex: 1 1 auto;
  min-width: 0;
  margin: 0;
  font-size: var(--fs-md);
  font-weight: 600;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.handoff-drawer-close {
  flex: none;
  background: none;
  border: none;
  color: var(--text-2);
  cursor: pointer;
  padding: 4px;
  border-radius: 4px;
  display: inline-flex;
}

.handoff-drawer-close:hover {
  background: var(--hover);
  color: var(--text);
}

/* meta 行：来源规则 + 完整时间 */
.handoff-drawer-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 16px;
  font-size: var(--fs-xs);
  color: var(--text-3);
  border-bottom: 1px solid var(--border);
}

/* 滚动正文区 */
.handoff-drawer-body {
  flex: 1;
  overflow-y: auto;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

/* 事项全文：markdown 渲染容器（p/ul/code 等元素样式由 ::deep(.markdown-body) 接管） */
.handoff-drawer-content {
  font-size: var(--fs-sm);
  line-height: 1.65;
  color: var(--text);
}

/* 分节容器（建议操作 / 思考证据） */
.handoff-drawer-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.handoff-drawer-section-title {
  font-size: var(--fs-xs);
  font-weight: 600;
  color: var(--text-2);
}

/* 建议操作列表 */
.handoff-drawer-actions-list {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: var(--fs-sm);
  color: var(--text);
}

.handoff-drawer-actions-list li::marker {
  color: var(--accent);
}

/* 思考证据折叠开关（chevron 展开时旋转 90°） */
.handoff-drawer-collapse {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  background: none;
  border: none;
  cursor: pointer;
  padding: 0;
  font-size: var(--fs-xs);
  font-weight: 500;
  color: var(--text-2);
  font-family: inherit;
}

.handoff-drawer-collapse:hover {
  color: var(--text);
}

.handoff-collapse-icon {
  flex: none;
  transition: transform 0.15s;
}

.handoff-collapse-icon.expanded {
  transform: rotate(90deg);
}

/* 思考证据内容：弱化底色区分正文 + 限高独立滚动（防超长思考撑爆面板）；markdown 渲染 */
.handoff-drawer-thinking {
  background: var(--chip-bg);
  border: 1px solid var(--border-soft);
  border-radius: 6px;
  padding: 10px 12px;
  font-size: var(--fs-xs);
  line-height: 1.6;
  color: var(--text-2);
  max-height: 40vh;
  overflow-y: auto;
}

/* 底部操作条：主操作靠右（详情页阅读后的决策动线） */
.handoff-drawer-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 16px;
  border-top: 1px solid var(--border);
}

/* kbd 快捷提示行（规范 5.3 键帽语言） */
.composer-hint {
  margin-left: 8px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  color: var(--text-3);
  white-space: nowrap;
}

.composer-hint kbd {
  font-family: var(--mono);
  background: var(--kbd-bg);
  border: 1px solid var(--border-soft);
  border-bottom-width: 2px;
  border-radius: 4px;
  padding: 0 5px;
  font-size: 10.5px;
  color: var(--text-2);
}

.composer-right {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 10px;
}

/* 会话级自动确认开关：24px 胶囊，激活时用强调色描边，保持克制 */
.auto-confirm-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: transparent;
  color: var(--text-3);
  font-size: 11px;
  font-family: inherit;
  white-space: nowrap;
  cursor: pointer;
  transition: color 0.15s, border-color 0.15s, background 0.15s;
}

.auto-confirm-toggle:hover:not(:disabled) {
  color: var(--text-2);
  background: var(--border-soft);
}

.auto-confirm-toggle.active {
  color: var(--accent);
  border-color: var(--accent);
  background: var(--accent-soft, rgba(0, 0, 0, 0.03));
}

.auto-confirm-toggle:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

/* 字数统计：mono 数字，min-width 防止位数增长时发送键位移 */
.char-count {
  font-size: 11px;
  color: var(--text-3);
  font-family: var(--mono);
  min-width: 38px;
  text-align: right;
  white-space: nowrap;
}

/* 发送键（规范 4.2）：32×32 赭橙实心圆角 9px = 对话页唯一实心强调 */
.submit-btn {
  flex: none;
  width: 32px;
  height: 32px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: 9px;
  background: var(--accent);
  color: #fff;
  cursor: pointer;
  padding: 0;
  transition: background 0.12s;
  box-shadow: 0 1px 3px rgba(var(--accent-rgb), 0.35);
}

.submit-btn:hover:not(:disabled) {
  background: var(--accent-hover);
}

.submit-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

/* 上下文容量指示器（T7-5）：环形进度弧 + 三级颜色语义（normal 中性 / notice warn / warning danger）。
   默认不显示任何数字以减少上下文焦虑，用量与口径仅在悬浮/聚焦时通过说明气泡展示 */
.context-capsule {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  cursor: default;
  outline: none;
  user-select: none;
  transition: background 0.18s;
}

/* 悬浮/键盘聚焦时给一个极轻的底盘反馈，暗示可查看说明 */
.context-capsule:hover,
.context-capsule:focus-visible {
  background: var(--chip-bg);
}

.context-capsule:focus-visible {
  box-shadow: 0 0 0 1px var(--border);
}

.capsule-ring {
  display: block;
}

/* 空心轨道环：弱化底环，只做参考刻度 */
.ring-track {
  fill: none;
  stroke: var(--border);
  stroke-width: 2;
}

/* 进度弧：pathLength=100，dashoffset 直接等于剩余百分比；颜色随级别过渡 */
.ring-value {
  fill: none;
  stroke: var(--text-3);
  stroke-width: 2;
  stroke-linecap: round;
  transition: stroke-dashoffset 0.3s ease, stroke 0.2s;
}

/* normal：低占用时保持克制（半透明），不喧宾夺主 */
.level-normal .ring-value {
  opacity: 0.55;
}

/* notice：对话较长，琥珀色提示（仅颜色变化，不弹文案） */
.level-notice .ring-value {
  stroke: var(--warn);
}

/* warning：接近窗口上限，danger 色 + 缓慢呼吸，靠视觉而非数字提醒 */
.level-warning .ring-value {
  stroke: var(--danger);
  animation: ring-pulse 1.6s ease-in-out infinite;
}

@keyframes ring-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.45; }
}

/* 说明气泡：fixed 定位由 JS 依据指示器位置计算，向上居中展开 */
.context-tooltip {
  position: fixed;
  transform: translate(-50%, -100%);
  max-width: 280px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--panel);
  box-shadow: var(--shadow-1);
  color: var(--text-1);
  font-size: var(--fs-xs);
  line-height: 1.5;
  text-align: left;
  white-space: normal;
  pointer-events: none;
  z-index: 9999;
}

/* 底部合规提示条（C-4）：居中弱化排版，弱于主内容两个层级 */
.composer-foot {
  display: flex;
  justify-content: center;
  flex-wrap: wrap;
  gap: 14px;
  margin-top: 8px;
  font-size: 11px;
  color: var(--text-3);
}

.composer-foot .f-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
}

.composer-foot svg {
  opacity: 0.7;
  flex: none;
}

@keyframes dot-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.4; transform: scale(1.3); }
}

/* 多变量结构化表单 */
.command-form {
  background: var(--panel);
  border: 1px solid var(--border);
  border-left: 3px solid var(--accent);
  border-radius: var(--radius-lg);
  padding: 16px 18px;
}

.command-form-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}

.command-form-title {
  font-size: var(--fs-base);
  font-weight: 600;
  color: var(--accent);
}

.command-form-cancel {
  background: none;
  border: none;
  color: var(--text-2);
  cursor: pointer;
  padding: 4px;
  border-radius: var(--radius-sm);
  transition: color 0.2s;
}

.command-form-cancel:hover {
  color: var(--text);
}

.command-form-fields {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.command-form-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.command-form-label {
  font-size: var(--fs-sm);
  color: var(--text-2);
}

.command-form-input {
  width: 100%;
  background: var(--chip-bg);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  padding: 8px 12px;
  color: var(--text);
  font-size: var(--fs-base);
  outline: none;
  transition: border-color 0.2s;
  font-family: inherit;
}

.command-form-input:focus {
  border-color: var(--accent);
}

.command-form-input::placeholder {
  color: var(--text-2);
}

.command-form-actions {
  display: flex;
  gap: 8px;
  margin-top: 12px;
}

.command-form-submit {
  padding: 6px 16px;
  background: var(--accent);
  color: #fff;
  border: none;
  border-radius: var(--radius-md);
  font-size: var(--fs-sm);
  cursor: pointer;
  transition: opacity 0.2s;
}

.command-form-submit:hover {
  opacity: 0.85;
}

.command-form-cancel-btn {
  padding: 6px 16px;
  background: var(--chip-bg);
  color: var(--text-2);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  font-size: var(--fs-sm);
  cursor: pointer;
  transition: all 0.2s;
}

.command-form-cancel-btn:hover {
  color: var(--text);
  background: var(--hover);
}

/* 指令建议描述 */
.suggestion-desc {
  font-size: var(--fs-sm);
  color: var(--text-2);
  margin-left: auto;
  max-width: 120px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.model-info {
  position: relative;
  display: flex;
  align-items: center;
  gap: 6px;
  user-select: none;
}

.model-info.clickable {
  cursor: pointer;
}

.model-info.clickable:hover {
  color: var(--text);
}

.model-name {
  color: var(--accent);
}

.dropdown-icon {
  font-size: var(--fs-xs);
  margin-left: 2px;
  opacity: 0.6;
}

.model-dropdown {
  position: absolute;
  top: 100%;
  left: 0;
  margin-top: 8px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  padding: 6px;
  min-width: 200px;
  z-index: var(--z-dropdown);
  backdrop-filter: blur(10px);
  box-shadow: var(--shadow-3);
  max-height: 280px;
  overflow-y: auto;
}

.model-option {
  padding: 10px 14px;
  border-radius: var(--radius-md);
  cursor: pointer;
  color: var(--text-2);
  transition: all 0.2s;
  font-size: var(--fs-base);
}

.model-option:hover {
  background: var(--hover);
  color: var(--text);
}

.model-option.active {
  background: var(--accent-soft);
  color: var(--accent);
}

.modal-overlay {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: rgba(0, 0, 0, 0.7);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: var(--z-overlay);
  backdrop-filter: blur(8px);
}

.modal {
  background: var(--panel);
  border: 1px solid var(--border);
  padding: 32px;
  border-radius: var(--r-lg);
  width: 400px;
  color: var(--text);
  box-shadow: var(--shadow-3);
}

.modal h3 {
  margin-top: 0;
  margin-bottom: 20px;
  /* 标题对齐全局 modal 家族语言（--text 次强，弱于正文的强调色标题旧方案） */
  color: var(--text);
  font-weight: 500;
  font-size: var(--fs-lg);
}

.modal-input {
  width: 100%;
  background: var(--chip-bg);
  border: 1px solid var(--border);
  padding: 12px 14px;
  color: var(--text);
  border-radius: var(--radius-lg);
  outline: none;
  margin-bottom: 20px;
  box-sizing: border-box;
  font-size: var(--fs-md);
}

.modal-input:focus {
  border-color: var(--accent);
}

.modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
}

.modal-actions button {
  padding: 10px 18px;
  border-radius: var(--radius-md);
  cursor: pointer;
  border: 1px solid var(--border);
  background: transparent;
  color: var(--text);
  transition: all 0.2s;
  font-size: var(--fs-base);
}

.modal-actions .btn-confirm {
  background: var(--accent);
  border: none;
  /* 家族语言：accent 实底白字（--bg 在暗色主题下近黑，橙底对比不足） */
  color: #fff;
  font-weight: 500;
}

.modal-actions .btn-confirm:hover {
  opacity: 0.9;
}

.modal-actions .btn-cancel:hover {
  background: var(--hover);
}

.toast {
  position: fixed;
  bottom: 30px;
  left: 50%;
  transform: translateX(-50%);
  background: var(--toast-bg);
  border: 1px solid var(--border);
  padding: 12px 22px;
  border-radius: var(--r-md);
  color: var(--text);
  z-index: var(--z-toast);
  box-shadow: var(--shadow-3);
  display: flex;
  align-items: center;
  animation: slideUp 0.3s ease;
}

.toast.success {
  border-left: 3px solid var(--ok);
}

.toast.error {
  border-left: 3px solid var(--danger);
}

@keyframes slideUp {
  from {
    opacity: 0;
    transform: translate(-50%, 20px);
  }
  to {
    opacity: 1;
    transform: translate(-50%, 0);
  }
}

/* HITL (Human-in-the-Loop) 交互面板 */
/* 外框令牌化（阶段7 T7-3）：danger 描边 color-mix 化、圆角/阴影接新令牌；
   面板内部 details 分块渲染逻辑与样式结构不动（48bb80b 契约） */
.hitl-panel {
  position: absolute;
  right: 28px;
  bottom: 28px;
  min-width: 320px;
  max-width: 420px;
  background: var(--panel);
  border: 1px solid color-mix(in srgb, var(--danger) 25%, transparent);
  border-radius: var(--r-lg);
  padding: 20px;
  z-index: var(--z-modal-high);
  backdrop-filter: blur(12px);
  box-shadow: var(--shadow-3);
  animation: hitl-slide-in 0.25s ease-out;
}

@keyframes hitl-slide-in {
  from {
    opacity: 0;
    transform: translateY(12px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.hitl-header {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 12px;
}

/* 盾形图标位：warn 琥珀色（等待确认语义） */
.hitl-icon {
  display: flex;
  align-items: center;
  color: var(--warn);
}

.hitl-title {
  font-size: var(--fs-md);
  font-weight: 600;
  color: var(--text);
  letter-spacing: 0.3px;
}

.hitl-message {
  font-size: var(--fs-base);
  color: var(--text-2);
  line-height: 1.6;
  margin: 0 0 16px 0;
}

/* ===== 结构化详情块（方案②）：原文红调 / 新文绿调，内容按 markdown 渲染 ===== */
.hitl-detail {
  margin: 0 0 12px 0;
  border: 1px solid var(--border);
  border-left: 3px solid var(--text-2);
  border-radius: var(--radius-lg);
  background: var(--panel-2);
  overflow: hidden; /* 子内容不盖住容器圆角 */
}

/* 语义色调：removed 红（原内容）/ added 绿（新内容），变量两主题自适应 */
.hitl-detail--removed {
  border-left-color: var(--danger);
  background: var(--error-bg);
}

.hitl-detail--added {
  border-left-color: var(--ok);
  background: var(--success-bg);
}

.hitl-detail-label {
  font-size: var(--fs-xs);
  color: var(--text-2);
  padding: 6px 12px;
  border-bottom: 1px dashed var(--border);
  letter-spacing: 0.5px;
}

.hitl-detail-content {
  padding: 10px 12px;
  /* 超长内容块内部滚动，避免撑爆确认面板（主进程已按 30 行截断，这是第二道防线） */
  max-height: 240px;
  overflow-y: auto;
}

/* 面板内更紧凑的排版：链式类选择器（.a.b）编译后带 [data-v] 特异性高于
   消息正文的 :deep(.markdown-body)，且源顺序靠后，稳定覆盖基础字号 */
.hitl-detail-content.markdown-body {
  font-size: var(--fs-sm);
  line-height: 1.6;
}

/* 详情块内压缩标题尺寸：预览场景不需要消息正文的大标题层级 */
.hitl-detail-content.markdown-body :deep(h1),
.hitl-detail-content.markdown-body :deep(h2),
.hitl-detail-content.markdown-body :deep(h3),
.hitl-detail-content.markdown-body :deep(h4),
.hitl-detail-content.markdown-body :deep(h5),
.hitl-detail-content.markdown-body :deep(h6) {
  font-size: 1.05em;
  margin: 8px 0 4px 0;
}

.hitl-input-group {
  margin-bottom: 16px;
}

.hitl-input {
  width: 100%;
  background: var(--chip-bg);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  padding: 10px 14px;
  color: var(--text);
  font-size: var(--fs-base);
  outline: none;
  transition: border-color 0.2s;
  font-family: inherit;
  box-sizing: border-box;
}

.hitl-input:focus {
  border-color: var(--accent);
}

.hitl-input::placeholder {
  color: var(--text-2);
}

.hitl-options {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 16px;
}

.hitl-option {
  width: 100%;
  text-align: left;
  padding: 10px 14px;
  background: var(--chip-bg);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  color: var(--text);
  font-size: var(--fs-base);
  cursor: pointer;
  transition: all 0.2s;
  font-family: inherit;
}

.hitl-option:hover {
  border-color: var(--accent);
  background: var(--hover);
}

.hitl-option.active {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent);
}

.hitl-actions {
  display: flex;
  gap: 10px;
  justify-content: flex-end;
}

.hitl-approve {
  padding: 8px 20px;
  background: var(--accent);
  color: #fff;
  border: none;
  border-radius: var(--radius-lg);
  font-size: var(--fs-base);
  cursor: pointer;
  transition: opacity 0.2s;
  font-family: inherit;
}

.hitl-approve:hover {
  opacity: 0.85;
}

.hitl-reject {
  padding: 8px 20px;
  background: var(--chip-bg);
  color: var(--text-2);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  font-size: var(--fs-base);
  cursor: pointer;
  transition: all 0.2s;
  font-family: inherit;
}

.hitl-reject:hover {
  color: var(--danger);
  border-color: color-mix(in srgb, var(--danger) 35%, transparent);
  background: color-mix(in srgb, var(--danger) 10%, transparent);
}

.progress-indicator {
  position: absolute;
  right: 28px;
  bottom: 28px;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 16px;
  background: var(--panel);
  border-radius: 999px;
  border: 1px solid var(--border);
  color: var(--text-3);
  font-size: var(--fs-sm);
  letter-spacing: 0.3px;
  z-index: var(--z-modal-high);
  backdrop-filter: blur(12px);
  box-shadow: var(--shadow-3);
  /* 平滑过渡位置变化，HITL 弹出/关闭时进度气泡左右切换更柔和 */
  transition: right 0.25s ease, left 0.25s ease;
}

/* HITL 弹窗显示时，进度气泡移到左下角，避免遮挡 HITL 交互面板（默认在右下角） */
.progress-indicator--hitl-active {
  right: auto;
  left: 28px;
}

.progress-indicator .stop-btn {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--chip-bg);
  color: var(--text-3);
  font-size: var(--fs-sm);
  cursor: pointer;
  transition: all 0.2s ease;
  pointer-events: auto;
}

.progress-indicator .stop-btn:hover {
  background: color-mix(in srgb, var(--danger) 12%, transparent);
  border-color: color-mix(in srgb, var(--danger) 35%, transparent);
  color: var(--danger);
}

.progress-spinner {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  border: 1.5px solid var(--border);
  border-top-color: var(--accent);
  animation: spin 0.8s linear infinite;
}

.progress-text {
  white-space: nowrap;
  opacity: 0.8;
}

@keyframes spin {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}

/* ===== 代码块配色策略：两主题统一黑底（github-dark） ===== */
/* 设计取向（2026-09 确认）：浅色界面 + 深色代码块形成层次对比（类似 Notion），
   不做浅色主题下的浅色代码块覆盖，直接回落到基础样式 pre.hljs { background: #0d1117 }。 */
/* 写法要点（旧写法 :global(:root[data-theme="light"]) :deep(...) 会被编译器静默丢弃，
   正确写法是直接写选择器、:deep() 只包 v-html 渲染的部分）：
   1. 黑底代码块在浅色主题下有全局样式的连锁问题，需在此覆盖：
      全局 ::selection 浅色主题为深色文字（var(--text)），黑底上不可读 → 代码块内反相选区。
   （滚动条 thumb 已沉淀到 src/styles/components.css 的 pre.hljs 全局规则） */

/* 代码块选区：反相配色（加亮暖灰底 + 浅色文字），黑底上清晰可读；
   亮色主题下特异性高于全局 :root[data-theme="light"] ::selection，深色主题下选中态也更醒目 */
:deep(.markdown-body pre.hljs ::selection) {
  background: rgba(214, 208, 196, 0.45);
  color: #f3f4f6;
}

/* 旧亮色特判块（.ai-card/.user-card 三条）已删除（阶段7 T7-1）：
   消息区容器/气泡改由令牌驱动（--panel/--border 两主题自适应），
   亮色 rgba 硬编码覆盖会压过新样式（源码靠后 + 特异性更高）导致气泡发灰。
   输入区/进度条的旧特判块归批次 D/E 处理。 */

/* 旧亮色特判块（input-field/input-row/key-tag 十条）已删除（阶段7 T7-4）：
   输入区重构为 composer 令牌方案，两主题自适应；
   亮色 rgba 硬编码覆盖源码靠后 + 特异性更高，会压过新样式（消息区同教训）。
   下方进度条特判块（含一条 ::root 双冒号笔误的失效规则）归批次 E 清理。 */

/* 旧亮色特判块（progress-indicator 五条，含一条 ::root 双冒号笔误的从未生效规则）已删除（阶段7 批次E）：
   基础样式已令牌化，两主题自适应 */

/* 笔记选择侧边栏 */
.note-sidebar-overlay {
  position: fixed;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  background: rgba(0, 0, 0, 0.3);
  z-index: var(--z-modal);
  display: flex;
  justify-content: flex-end;
}

.note-sidebar {
  width: 360px;
  height: 100%;
  background: var(--panel);
  border-left: 1px solid var(--border);
  box-shadow: var(--shadow-2);
  display: flex;
  flex-direction: column;
  padding-top: 48px; /* 顶部标题栏留白，保持与窗口拖拽区不冲突 */
  animation: slideInRight 0.2s ease;
}

@keyframes slideInRight {
  from { transform: translateX(100%); }
  to { transform: translateX(0); }
}

/* ---- 抽屉头：mono 字标 + 标题 + 搜索 ---- */
.note-head {
  flex: none;
  border-bottom: 1px solid var(--border);
  background: var(--panel);
}

.note-kicker {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 14px;
  background: var(--panel-2);
  border-bottom: 1px solid var(--border-soft);
}

.note-kicker-mark {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.14em;
  color: var(--text-2);
  white-space: nowrap;
}

.note-kicker-state {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.06em;
  color: var(--text-3);
  white-space: nowrap;
}

.note-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--text-3);
}

.note-dot.ok {
  background: var(--ok);
}

.note-title-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px 14px 8px;
}

/* 点阵图标牌：32×32，与设计系统列表行档一致 */
.note-icon-plate {
  position: relative;
  width: 32px;
  height: 32px;
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 9px;
  background: var(--panel-2);
  border: 1px solid var(--border-soft);
  color: var(--text-2);
  overflow: hidden;
}

.note-icon-plate::before {
  content: '';
  position: absolute;
  inset: 0;
  color: var(--text-2);
  opacity: 0.18;
  background-image: radial-gradient(currentColor 1px, transparent 1px);
  background-size: 8px 8px;
}

.note-icon-plate > * {
  position: relative;
}

.note-title-text {
  flex: 1;
  min-width: 0;
}

.note-title-text h3 {
  margin: 0;
  font-size: var(--fs-md);
  font-weight: 600;
  line-height: 1.3;
  color: var(--text);
}

.note-title-text p {
  margin: 2px 0 0;
  font-size: 10.5px;
  line-height: 1.4;
  color: var(--text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.note-close {
  flex: none;
  width: 26px;
  height: 26px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--text-3);
  transition: background 0.12s, color 0.12s;
}

.note-close:hover {
  background: var(--hover);
  color: var(--text);
}

/* ---- 粘顶索引头：路径 + 抽屉标签；搜索时整块换成范围行 ---- */
.note-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  scrollbar-gutter: stable;
  background: var(--panel);
}

.note-index-head {
  position: sticky;
  top: 0;
  z-index: 3;
  padding: 8px 14px;
  background: var(--panel);
  border-bottom: 1px solid var(--border-soft);
}

.note-trail-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.note-back {
  flex: none;
  width: 22px;
  height: 22px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px dashed var(--border);
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--text-2);
}

.note-back:hover {
  border-color: var(--text-3);
  color: var(--text);
}

.note-trail {
  display: flex;
  align-items: center;
  gap: 1px;
  min-width: 0;
  overflow-x: auto;
  font-family: var(--mono);
  scrollbar-width: none;
}

.note-trail::-webkit-scrollbar {
  display: none;
}

.note-trail-item {
  flex: none;
  border: 0;
  background: none;
  padding: 2px 3px;
  border-radius: var(--radius-sm);
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-2);
  white-space: nowrap;
}

button.note-trail-item:hover {
  background: var(--hover);
  color: var(--text);
}

.note-trail-item.current {
  color: var(--text);
  font-weight: 600;
}

.note-trail-sep {
  flex: none;
  color: var(--text-3);
  font-size: 10.5px;
}

.note-count {
  flex: none;
  margin-left: auto;
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.note-count b {
  color: var(--text-2);
  font-weight: 600;
}

/* 抽屉标签行：前 3 个铺开，其余进「其余 N」浮层（3.6 密度降级） */
.note-folder-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 5px;
  margin-top: 7px;
  min-width: 0;
}

.note-row-label {
  flex: none;
  font-size: 10.5px;
  color: var(--text-3);
  white-space: nowrap;
}

.note-folder-tabs {
  flex: 1 1 auto;
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  overflow: hidden;
}

.note-folder-tab {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 23px;
  padding: 0 6px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--panel);
  font-size: 10.5px;
  color: var(--text-2);
  white-space: nowrap;
  transition: border-color 0.12s, color 0.12s;
}

.note-folder-tab:hover {
  border-color: var(--text-3);
  color: var(--text);
}

.note-folder-tab.back {
  border-style: dashed;
  background: transparent;
}

.note-folder-tab svg {
  color: var(--text-3);
}

.note-tab-no {
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}

/* 收纳入口：固定在裁剪容器之外，强调描边 + 淡底 + 计数 */
.note-folder-more-wrap {
  position: relative;
  flex: none;
  margin-left: auto;
}

.note-folder-more {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 23px;
  padding: 0 6px;
  border: 1px solid rgba(var(--accent-rgb), 0.38);
  border-radius: var(--r-sm);
  background: var(--accent-soft);
  font-size: 10.5px;
  color: var(--text);
  white-space: nowrap;
}

.note-folder-more .mono {
  font-family: var(--mono);
  font-size: 10px;
  color: var(--accent);
}

/* 抽屉清单：本地筛选，不触发扫描 */
.note-folder-pop {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 6;
  width: 228px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  box-shadow: var(--shadow-2);
  overflow: hidden;
}

.note-pop-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 7px 10px;
  background: var(--panel-2);
  border-bottom: 1px solid var(--border-soft);
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.08em;
  color: var(--text-3);
}

.note-pop-filter {
  padding: 7px 8px;
  border-bottom: 1px solid var(--border-soft);
}

.note-pop-filter input {
  width: 100%;
  height: 26px;
  padding: 0 8px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--chip-bg);
  color: var(--text);
  font-size: 11px;
  outline: none;
  box-sizing: border-box;
}

.note-pop-filter input:focus {
  border-color: var(--accent);
}

.note-pop-list {
  max-height: 210px;
  overflow-y: auto;
  padding: 4px;
}

.note-pop-item {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  padding: 6px 7px;
  border: 0;
  border-radius: var(--r-sm);
  background: transparent;
  text-align: left;
}

.note-pop-item:hover {
  background: var(--hover);
}

.note-pop-no {
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}

.note-pop-name {
  flex: 1;
  min-width: 0;
  font-size: 11.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.note-pop-item svg {
  color: var(--text-3);
}

.note-pop-empty {
  padding: 12px;
  text-align: center;
  font-size: 11px;
  color: var(--text-3);
}

/* 搜索范围行：替代路径条与抽屉标签，避免与目录状态混淆 */
.note-scope-row {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.note-scope-chip {
  flex: none;
  font-size: 10.5px;
  color: var(--accent);
  background: var(--accent-soft);
  border: 1px solid rgba(var(--accent-rgb), 0.3);
  border-radius: var(--radius-sm);
  padding: 2px 6px;
}

.note-scope-query {
  min-width: 0;
  font-size: 12px;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.note-scope-count {
  flex: none;
  margin-left: auto;
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.note-scope-count b {
  color: var(--text-2);
  font-weight: 600;
}

.note-scope-sub {
  margin-top: 4px;
  font-size: 10px;
  color: var(--text-3);
}

.note-search {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 34px;
  margin: 0 14px 12px;
  padding: 0 8px 0 10px;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--chip-bg);
  transition: border-color 0.12s;
}

.note-search:focus-within {
  border-color: var(--accent);
}

.note-search-icon {
  color: var(--text-3);
}

.note-search input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: none;
  background: transparent;
  font-size: var(--fs-base);
  color: var(--text);
}

.note-search input::placeholder {
  color: var(--text-3);
}

.note-search-clear {
  width: 20px;
  height: 20px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-3);
}

.note-search-clear:hover {
  background: var(--hover);
  color: var(--text);
}

/* 排序条：切标题排序只重排本地数组，位次随顺序重排 */
.note-list-bar {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 8px 16px 7px;
}

.note-sort {
  height: 22px;
  padding: 0 7px;
  border: 1px solid transparent;
  border-radius: var(--r-sm);
  background: transparent;
  font-size: 10.5px;
  color: var(--text-3);
}

.note-sort:hover {
  background: var(--hover);
  color: var(--text);
}

.note-sort.on {
  border-color: var(--border);
  background: var(--chip-bg);
  color: var(--text);
}

/* 台账：单一容器 + 行间 1px 分隔，扫读成本最低 */
.note-ledger-wrap {
  padding: 0 14px 16px;
}

.note-ledger {
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  background: var(--panel);
  overflow: hidden;
}

.note-sidebar-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 10px 7px 11px;
  border: 0;
  border-bottom: 1px solid var(--border-soft);
  background: transparent;
  text-align: left;
  transition: background 0.12s;
}

.note-sidebar-row:last-child {
  border-bottom: 0;
}

.note-sidebar-row:hover {
  background: var(--hover);
}

/* 选中：3px 强调竖条 + 浅底，单选语义 */
.note-sidebar-row.selected {
  background: var(--accent-soft);
}

.note-sidebar-row.selected::before {
  content: '';
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 3px;
  background: var(--accent);
}

/* 键盘游标：整行内描边，与「已选中」区分 */
.note-sidebar-row.cursor {
  outline: 1px solid rgba(var(--accent-rgb), 0.5);
  outline-offset: -1px;
}

.note-row-no {
  flex: none;
  width: 20px;
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}

.note-row-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.note-row-title {
  font-size: var(--fs-base);
  font-weight: 500;
  line-height: 1.3;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.note-row-path {
  font-family: var(--mono);
  font-size: 10px;
  line-height: 1.25;
  color: var(--text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.note-row-meta {
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 2px;
  font-family: var(--mono);
  font-size: 10px;
  line-height: 1.25;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}

.note-row-wc {
  opacity: 0.75;
}

/* 载入骨架：只做透明度脉冲，不做渐变扫光 */
.note-skel-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 11px;
  border-bottom: 1px solid var(--border-soft);
}

.note-skel-row:last-child {
  border-bottom: 0;
}

.note-skel-line {
  height: 8px;
  border-radius: 4px;
  background: var(--neutral-soft);
  animation: note-skel-pulse 1.4s ease-in-out infinite;
}

.note-skel-line.w30 { width: 30%; }
.note-skel-line.w45 { width: 45%; }
.note-skel-line.w75 { width: 75%; }

.note-skel-col {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

@keyframes note-skel-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.45; }
}

/* 键盘可达：默认焦点环换成强调色 */
.note-sidebar button:focus-visible {
  outline: 1px solid rgba(var(--accent-rgb), 0.55);
  outline-offset: 1px;
}

/* 空态：区分「搜索无结果」与「目录为空 / 仓库未配置」 */
.note-sidebar-empty {
  padding: 40px 22px 20px;
  text-align: center;
}

.note-empty-face {
  font-family: var(--mono);
  font-size: 17px;
  letter-spacing: 0.06em;
  color: var(--text-3);
}

.note-empty-title {
  margin: 10px 0 0;
  font-size: var(--fs-base);
  font-weight: 600;
  color: var(--text);
}

.note-empty-hint {
  margin: 5px 0 0;
  font-size: 11px;
  line-height: 1.6;
  color: var(--text-3);
}

.note-empty-btn {
  margin-top: 14px;
  height: 26px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--panel);
  font-size: 11.5px;
  color: var(--text-2);
}

.note-empty-btn:hover {
  border-color: var(--text-3);
  color: var(--text);
}

/* ---- 抽屉脚：已选条 + 键位提示 ---- */
.note-foot {
  flex: none;
  background: var(--panel-2);
}

.note-selbar {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 8px 14px;
  background: var(--accent-soft);
  border-top: 1px solid rgba(var(--accent-rgb), 0.2);
}

.note-sel-dot {
  width: 6px;
  height: 6px;
  flex: none;
  border-radius: 999px;
  background: var(--accent);
}

.note-sel-text {
  flex: 1;
  min-width: 0;
  font-size: 11px;
  color: var(--text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.note-sel-text b {
  color: var(--text);
  font-weight: 600;
}

.note-sel-clear {
  flex: none;
  padding: 3px 7px;
  border: 1px solid rgba(var(--accent-rgb), 0.35);
  border-radius: var(--r-sm);
  background: transparent;
  font-size: 10.5px;
  color: var(--text-2);
  white-space: nowrap;
}

.note-sel-clear:hover {
  border-color: var(--accent);
  color: var(--text);
}

.note-keybar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 14px;
  border-top: 1px dashed var(--border);
}

.note-key-group {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 10px;
  color: var(--text-3);
  white-space: nowrap;
}

.note-keybar kbd {
  font-family: var(--mono);
  font-size: 10px;
  line-height: 1;
  padding: 3px 4px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--kbd-bg);
  color: var(--text-2);
}

.note-key-count {
  margin-left: auto;
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.note-key-count b {
  color: var(--text-2);
  font-weight: 600;
}

/* Vault 状态文字色规则已删除（阶段7 批次A）：
   旧 ready=绿字 / notready=琥珀字 与新 chip 设计的状态点信号冲突
   （notready 灰点 + 琥珀字混杂）；统一收敛为「状态点带色、文字中性 chip 默认」 */

/* ========== 附件相关样式 ========== */
/* 旧 .input-row 外壳 / .attachment-btn 基础块已删除（阶段7 T7-4）：
   composer 容器与按钮样式统一收敛至「输入区 composer」段，避免双定义漂移 */

/* 附件标签列表 */
.attachment-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 4px 0;
  max-height: 64px;
  overflow-y: auto;
}

/* 附件生命周期提示：与底部合规条同级的弱化说明文字 */
.attachment-hint {
  padding: 2px 0 0;
  font-size: 11px;
  color: var(--text-3);
}

/* 超出单次请求预算：用错误色提示，引导用户卸载附件 */
.attachment-hint--over {
  color: var(--danger);
}

/* 单个附件标签 */
.attachment-tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border-radius: var(--radius-md);
  background: var(--panel-2);
  border: 1px solid var(--border);
  font-size: var(--fs-sm);
  color: var(--text-2);
  max-width: 180px;
  transition: all 0.2s;
}

.attachment-tag--loading {
  opacity: 0.7;
  border-style: dashed;
}

.attachment-tag--error {
  border-color: var(--danger);
  color: var(--danger);
  opacity: 0.8;
}

.attachment-tag-icon {
  flex-shrink: 0;
  font-size: var(--fs-sm);
}

.attachment-tag-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100px;
}

.attachment-tag-size {
  flex-shrink: 0;
  color: var(--text-3);
  font-size: var(--fs-xs);
}

/* 图片附件标签 */
.attachment-tag--image {
  max-width: 220px;
  padding: 2px 6px 2px 2px;
}

.attachment-tag-thumbnail {
  width: 28px;
  height: 28px;
  object-fit: cover;
  border-radius: var(--radius-sm);
  flex-shrink: 0;
}

.attachment-tag-remove {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  border: none;
  background: none;
  color: var(--text-3);
  cursor: pointer;
  border-radius: 50%;
  padding: 0;
  transition: all 0.15s;
}

.attachment-tag-remove:hover {
  color: var(--danger);
  background: rgba(231, 76, 60, 0.1);
}

/* 消息中的附件指示器 */
.msg-attachments {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-bottom: 8px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--border-soft);
}

.msg-attachment-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 6px;
  border-radius: var(--r-sm);
  background: var(--neutral-soft);
  font-size: var(--fs-sm);
  color: var(--text-3);
}

.msg-attachment-icon {
  font-size: var(--fs-sm);
}

.msg-attachment-thumbnail {
  width: 40px;
  height: 40px;
  object-fit: cover;
  border-radius: var(--radius-sm);
}

.msg-attachment-name {
  max-width: 120px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.msg-attachment-size {
  font-size: var(--fs-xs);
  opacity: 0.7;
}
</style>
