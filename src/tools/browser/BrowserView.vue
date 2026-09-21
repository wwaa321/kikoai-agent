<script setup lang="ts">
/**
 * BrowserView.vue — AI 增强浏览器面板
 *
 * V1：OmniBar（搜索/URL 一体化）+ 导航工具栏 + 内嵌浏览区域
 * V1.5：页面加载进度条 + 卡片式书签导航 + 划词气泡菜单 + 备忘录/待办联动
 * 网页通过主进程的 BrowserView 内嵌渲染，本组件负责 UI 控制层
 */

import { ref, onMounted, onUnmounted, nextTick, computed, watch } from 'vue';
import { useToolboxStore } from '../../toolbox/ToolboxStore';
import MarkdownIt from 'markdown-it';

// Markdown 渲染器（参考 ChatWindow.vue / MarkdownText.vue 的方案）
// 安全：html: false 禁用原始 HTML 注入，防止 XSS
const md = new MarkdownIt({
  html: false,
  linkify: true,
  typographer: true,
});

// ========== 定时器管理 ==========
// 收集所有 setTimeout 句柄，组件卸载时统一清理，防止操作已销毁的 ref
const pendingTimers = new Set<ReturnType<typeof setTimeout>>();
function safeTimeout(fn: () => void, delay: number): ReturnType<typeof setTimeout> {
  const id = setTimeout(() => {
    pendingTimers.delete(id);
    fn();
  }, delay);
  pendingTimers.add(id);
  return id;
}

// ========== OmniBar 状态 ==========
const omniInput = ref('');
const omniFocused = ref(false);
const currentUrl = ref('');
const pageTitle = ref('');
const canGoBack = ref(false);
const canGoForward = ref(false);
const isLoading = ref(false);
const errorMessage = ref('');
/** HTTPS→HTTP 回退提示 */
const fallbackMessage = ref('');

// ========== 浏览区域引用（用于计算 BrowserView bounds） ==========
// 注意：ref 绑定到左侧 browser-content 容器，而非整个 browser-area
// 这样 BrowserView 只占左侧空间，右侧 AI 侧边栏不会被原生视图层遮挡
const browserContentRef = ref<HTMLElement | null>(null);

/** 判断输入是 URL 还是搜索关键词 */
function isUrl(input: string): boolean {
  if (input.startsWith('http://') || input.startsWith('https://')) return true;
  // 简单域名检测：包含 . 且无空格
  if (/^[^\s]+\.[^\s]+$/.test(input) && !input.includes(' ')) return true;
  return false;
}

/** 处理 OmniBar 提交 */
async function handleOmniSubmit() {
  const input = omniInput.value.trim();
  if (!input) return;

  errorMessage.value = '';

  if (isUrl(input)) {
    // 作为 URL 导航
    let url = input;
    if (!url.startsWith('http://') && !url.startsWith('https://')) {
      url = 'https://' + url;
    }
    await navigateEmbedded(url);
  } else {
    // 作为搜索关键词：直接跳转到搜索引擎结果页
    await performSearch(input);
  }
}

/** 内嵌视图导航到指定 URL */
async function navigateEmbedded(url: string) {
  isLoading.value = true;
  try {
    await window.electron.browser.embeddedNavigate(url);
    currentUrl.value = url;

    // 如果导航到真实页面，确保 BrowserView 可见
    if (url !== 'about:blank') {
      await showEmbeddedView();
    } else {
      // 导航到空白页时隐藏 BrowserView，露出欢迎页
      await hideEmbeddedView();
    }
  } catch (err: any) {
    errorMessage.value = `导航失败: ${err.message}`;
  } finally {
    safeTimeout(() => { isLoading.value = false; }, 3000);
  }
}

/** 执行搜索：直接跳转到搜索引擎结果页 */
async function performSearch(query: string) {
  // 使用 Bing 搜索，如需切换可改为其他搜索引擎
  const searchUrl = `https://cn.bing.com/search?q=${encodeURIComponent(query)}`;
  await navigateEmbedded(searchUrl);
}

/** 在外部浏览器中打开 */
async function openExternal(url: string) {
  try {
    await window.electron.browser.openExternal(url);
  } catch (err: any) {
    errorMessage.value = `打开失败: ${err.message}`;
  }
}

// ========== 导航控制 ==========
async function goBack() {
  await window.electron.browser.embeddedGoBack();
}

async function goForward() {
  await window.electron.browser.embeddedGoForward();
}

async function reload() {
  isLoading.value = true;
  await window.electron.browser.embeddedReload();
  safeTimeout(() => { isLoading.value = false; }, 2000);
}

/** 停止当前页面加载 */
async function stopLoading() {
  await window.electron.browser.embeddedStop();
  isLoading.value = false;
}

/** 返回默认首页（显示欢迎页） */
async function goHome() {
  await navigateEmbedded('about:blank');
}

// ========== BrowserView bounds 管理 ==========

/** 根据浏览区域 DOM 位置计算 BrowserView 的 bounds */
function calcBounds(): { x: number; y: number; width: number; height: number } | null {
  // 绑定到 browser-content（左侧容器），BrowserView 只占左侧空间
  // 右侧 AI 侧边栏作为正常 Vue 组件显示，不会被原生视图层遮挡
  if (!browserContentRef.value) return null;

  const rect = browserContentRef.value.getBoundingClientRect();

  // 重要：getBoundingClientRect() 返回逻辑像素（CSS 像素），
  // Electron 的 BrowserView.setBounds() 和 BrowserWindow.getContentSize()
  // 也都使用逻辑像素（DIP），因此【不要】乘以 devicePixelRatio。
  //
  // 历史Bug：曾误用 rect * dpr 转成物理像素，导致在 125% 缩放（dpr=1.25）下
  // BrowserView 被放大 56%（1.25*1.25）溢出遮挡右侧 AI 侧边栏。
  // 100% 缩放（dpr=1）时物理=逻辑，Bug 被掩盖；dpr>1 时问题暴露。
  //
  // 使用 floor 确保 BrowserView 不会因像素取整而超出窗口边界
  return {
    x: Math.round(rect.left),
    y: Math.round(rect.top),
    width: Math.floor(rect.width),
    height: Math.floor(rect.height),
  };
}

/** 计算浏览区域的 bounds 并通知主进程 */
async function updateBrowserViewBounds() {
  const bounds = calcBounds();
  if (!bounds) return;
  await window.electron.browser.embeddedUpdateBounds(bounds);
}

/** 显示内嵌 BrowserView */
async function showEmbeddedView() {
  const bounds = calcBounds();
  if (!bounds) return;
  await window.electron.browser.embeddedShow(bounds);
}

/** 隐藏内嵌 BrowserView */
async function hideEmbeddedView() {
  await window.electron.browser.embeddedHide();
}

// ========== 导航事件监听 ==========

/** 处理内嵌视图导航事件 */
function onEmbeddedNavigation(data: any) {
  if (data.type === 'navigate') {
    currentUrl.value = data.url;
    omniInput.value = data.url;
    canGoBack.value = data.canGoBack ?? false;
    canGoForward.value = data.canGoForward ?? false;
    isLoading.value = false;

    // 页面内导航到 about:blank 时隐藏 BrowserView，露出欢迎页
    if (data.url === 'about:blank') {
      hideEmbeddedView();
    }
  } else if (data.type === 'title-updated') {
    pageTitle.value = data.title;
  }
}

// ========== OmniBar 聚焦时显示当前 URL ==========
function onOmniFocus() {
  omniFocused.value = true;
  // 聚焦时显示当前 URL，方便编辑
  if (currentUrl.value) {
    omniInput.value = currentUrl.value;
  }
}

function onOmniBlur() {
  omniFocused.value = false;
}

// ========== V1.5：页面加载进度条 ==========
const loadProgress = ref(0);
const showProgressBar = ref(false);
let progressTimer: ReturnType<typeof setInterval> | null = null;
let progressCleanup: (() => void) | null = null;

/** 处理加载状态变化，驱动进度条动画 */
function onLoadingStateChanged(data: { loading: boolean }) {
  if (data.loading) {
    // 开始加载：显示进度条，模拟进度增长
    showProgressBar.value = true;
    loadProgress.value = 0;

    // 清除之前的定时器
    if (progressTimer) clearInterval(progressTimer);

    // 模拟进度：快速到 30%，然后缓慢增长到 90%，等待实际完成
    progressTimer = setInterval(() => {
      if (loadProgress.value < 30) {
        loadProgress.value += 5 + Math.random() * 5; // 快速到 30%
      } else if (loadProgress.value < 80) {
        loadProgress.value += 1 + Math.random() * 2; // 缓慢到 80%
      } else if (loadProgress.value < 90) {
        loadProgress.value += 0.3; // 更慢到 90%
      } else {
        // 停在 90% 等待实际完成
        if (progressTimer) clearInterval(progressTimer);
        progressTimer = null;
      }
    }, 200);
  } else {
    // 加载完成：跳到 100% 然后淡出
    if (progressTimer) {
      clearInterval(progressTimer);
      progressTimer = null;
    }
    loadProgress.value = 100;
    safeTimeout(() => {
      showProgressBar.value = false;
      loadProgress.value = 0;
    }, 400);
  }
}

// ========== V1.5：卡片式书签导航 ==========
interface Bookmark {
  id: string;
  title: string;
  url: string;
  icon?: string; // emoji 图标
}

const bookmarks = ref<Bookmark[]>([]);
const showBookmarkEditor = ref(false);
const editingBookmark = ref<Bookmark | null>(null);
const bookmarkForm = ref({ title: '', url: '', icon: '' });

// 默认书签
const defaultBookmarks: Bookmark[] = [
  { id: 'bing', title: 'Bing', url: 'https://cn.bing.com', icon: '🔍' },
  { id: 'baidu', title: '百度', url: 'https://www.baidu.com', icon: '🔴' },
  { id: 'github', title: 'GitHub', url: 'https://github.com', icon: '🐙' },
  { id: 'google', title: 'Google', url: 'https://www.google.com', icon: '🌐' },
  { id: 'zhihu', title: '知乎', url: 'https://www.zhihu.com', icon: '💡' },
  { id: 'juejin', title: '掘金', url: 'https://juejin.cn', icon: '⛏️' },
];

/** 从 localStorage 加载书签，若无则使用默认书签 */
function loadBookmarks() {
  try {
    const saved = localStorage.getItem('kikoai-browser-bookmarks');
    if (saved) {
      bookmarks.value = JSON.parse(saved);
      return;
    }
  } catch {
    // 解析失败，使用默认书签
  }
  bookmarks.value = [...defaultBookmarks];
}

/** 保存书签到 localStorage */
function saveBookmarks() {
  try {
    localStorage.setItem('kikoai-browser-bookmarks', JSON.stringify(bookmarks.value));
  } catch {
    // 存储失败，忽略
  }
}

/** 打开书签编辑对话框（新增模式） */
function openAddBookmark() {
  editingBookmark.value = null;
  bookmarkForm.value = { title: '', url: '', icon: '' };
  showBookmarkEditor.value = true;
}

/** 打开书签编辑对话框（编辑模式） */
function openEditBookmark(bookmark: Bookmark) {
  editingBookmark.value = bookmark;
  bookmarkForm.value = { title: bookmark.title, url: bookmark.url, icon: bookmark.icon ?? '' };
  showBookmarkEditor.value = true;
}

/** 保存书签 */
function saveBookmarkForm() {
  const { title, url, icon } = bookmarkForm.value;
  if (!title.trim() || !url.trim()) return;

  if (editingBookmark.value) {
    // 编辑模式
    const idx = bookmarks.value.findIndex(b => b.id === editingBookmark.value!.id);
    if (idx >= 0) {
      bookmarks.value[idx] = { ...editingBookmark.value, title: title.trim(), url: url.trim(), icon: icon.trim() };
    }
  } else {
    // 新增模式
    bookmarks.value.push({
      id: `bookmark-${Date.now()}`,
      title: title.trim(),
      url: url.trim(),
      icon: icon.trim() || '',
    });
  }

  saveBookmarks();
  showBookmarkEditor.value = false;
}

/** 删除书签 */
function deleteBookmark(bookmark: Bookmark) {
  bookmarks.value = bookmarks.value.filter(b => b.id !== bookmark.id);
  saveBookmarks();
}

/** 点击书签导航 */
function openBookmark(bookmark: Bookmark) {
  navigateEmbedded(bookmark.url);
}

// ========== V1.5：划词气泡菜单 + 备忘录/待办联动 ==========
const selectedText = ref('');
const selectedSourceUrl = ref('');
const selectedSourceTitle = ref('');
const showSelectionBar = ref(false);
let selectionCleanup: (() => void) | null = null;
let selectionClearedCleanup: (() => void) | null = null;
let actionFeedback = ref(''); // 操作反馈提示

// 工具箱状态：根据备忘录/待办/笔记仓库工具是否启用来控制按钮显示
const toolboxStore = useToolboxStore();
const memoEnabled = computed(() => toolboxStore.enabledMap.get('memo') ?? false);
const todoEnabled = computed(() => toolboxStore.enabledMap.get('todolist') ?? false);
const noteVaultEnabled = computed(() => toolboxStore.enabledMap.get('note-vault') ?? false);

/** 处理文字选中事件 */
function onTextSelected(data: { text: string; sourceUrl: string; sourceTitle: string }) {
  if (!data.text || data.text.length > 2000) {
    // 文字太长则忽略（避免性能问题）
    return;
  }
  selectedText.value = data.text;
  selectedSourceUrl.value = data.sourceUrl;
  selectedSourceTitle.value = data.sourceTitle;
  showSelectionBar.value = true;
}

/** 清除选中状态 */
function onSelectionCleared() {
  showSelectionBar.value = false;
  // 延迟清除文本，让动画过渡
  safeTimeout(() => {
    selectedText.value = '';
  }, 300);
}

/** 显示反馈提示 */
function showFeedback(msg: string) {
  actionFeedback.value = msg;
  safeTimeout(() => {
    actionFeedback.value = '';
  }, 2000);
}

/** 保存选中文字为备忘录 */
async function saveAsMemo() {
  try {
    const content = `来源: ${selectedSourceUrl.value}\n\n${selectedText.value}`;
    await (window.electron as any).memo.create(selectedSourceTitle.value || '网页摘录', content);
    showFeedback('已保存为备忘录');
    showSelectionBar.value = false;
  } catch (err: any) {
    showFeedback(`保存失败: ${err.message}`);
  }
}

/** 添加选中文字为待办事项 */
async function addAsTodo() {
  try {
    const content = selectedText.value.length > 100
      ? selectedText.value.slice(0, 100) + '...'
      : selectedText.value;
    await (window.electron as any).todo.add(content);
    showFeedback('已添加为待办事项');
    showSelectionBar.value = false;
  } catch (err: any) {
    showFeedback(`添加失败: ${err.message}`);
  }
}

/** 保存选中文字为新笔记 */
async function saveAsNote() {
  try {
    // 构建笔记内容：包含来源信息和选中文字
    const title = `网页摘录 - ${selectedSourceTitle.value || '无标题'}`;
    const content = `---\nsource: ${selectedSourceUrl.value}\ntitle: "${selectedSourceTitle.value || ''}"\ntype: web-clip\n---\n\n${selectedText.value}\n\n---\n来源: ${selectedSourceUrl.value}`;
    const result = await window.electron.vault.createNote(title, content);
    if (result.success) {
      showFeedback('已保存为新笔记');
    } else {
      showFeedback(`保存失败: ${result.error}`);
    }
    showSelectionBar.value = false;
  } catch (err: any) {
    showFeedback(`保存失败: ${err.message}`);
  }
}

/** 将当前网页保存为新笔记（Markdown 格式） */
async function savePageAsNote() {
  if (!currentUrl.value || currentUrl.value === 'about:blank') return;

  try {
    // 调用后端提取 Markdown 格式的网页内容
    const extractResult = await window.electron.browser.embeddedExtractMarkdown();
    if (!extractResult.success || !extractResult.data) {
      showFeedback(`提取失败: ${extractResult.error || '无法获取网页内容'}`);
      return;
    }

    const { title, url, markdown } = extractResult.data;
    // 构建笔记：frontmatter + 正文
    const noteTitle = `网页笔记 - ${title || new URL(url).hostname}`;
    const content = `---\nsource: ${url}\ntitle: "${(title || '').replace(/"/g, '\\"')}"\ntype: web-page\n---\n\n${markdown}\n\n---\n来源: ${url}`;
    const result = await window.electron.vault.createNote(noteTitle, content);
    if (result.success) {
      showFeedback('网页已保存为笔记');
    } else {
      showFeedback(`保存失败: ${result.error}`);
    }
  } catch (err: any) {
    showFeedback(`保存失败: ${err.message}`);
  }
}

/** 用选中文字进行 AI 搜索 */
async function searchWithAI() {
  showSelectionBar.value = false;
  await performSearch(selectedText.value);
}

/** 关闭选中操作栏 */
function closeSelectionBar() {
  showSelectionBar.value = false;
}

// 监听 selection-bar 显示/隐藏，同步调整 BrowserView bounds
// BrowserView 是原生视图层，不会随 HTML 布局自动调整，需手动更新
watch(showSelectionBar, async (visible) => {
  if (currentUrl.value && currentUrl.value !== 'about:blank') {
    // 等待 DOM 更新（selection-bar 出现/消失导致 browser-area 高度变化）
    await nextTick();
    // 再等一帧确保布局完成
    await new Promise(resolve => requestAnimationFrame(resolve));
    updateBrowserViewBounds();
  }
});

// ========== 生命周期 ==========

let resizeObserver: ResizeObserver | null = null;
/** HTTPS→HTTP 回退事件监听器的清理函数 */
let cleanupFallbackListener: (() => void) | null = null;

onMounted(async () => {
  // 加载书签
  loadBookmarks();

  // 监听内嵌视图导航事件
  window.electron.browser.onEmbeddedNavigation(onEmbeddedNavigation);

  // 监听 HTTPS→HTTP 回退事件
  cleanupFallbackListener = window.electron.browser.onEmbeddedFallbackHttp((data) => {
    fallbackMessage.value = `HTTPS 连接失败，已自动回退到 HTTP：${data.toUrl}`;
    // 3 秒后自动清除提示
    safeTimeout(() => { fallbackMessage.value = ''; }, 3000);
  });

  // 监听加载状态（V1.5 进度条）
  progressCleanup = window.electron.browser.onEmbeddedLoadingState(onLoadingStateChanged);

  // 监听划词选择事件（V1.5 划词气泡）
  selectionCleanup = window.electron.browser.onEmbeddedTextSelected(onTextSelected);
  selectionClearedCleanup = window.electron.browser.onEmbeddedTextSelectionCleared(onSelectionCleared);

  // 等待 DOM 渲染后显示内嵌视图
  await nextTick();

  // 检查内嵌视图是否已有内容
  const hasContent = await window.electron.browser.embeddedHasContent();
  if (hasContent) {
    const url = await window.electron.browser.embeddedGetUrl();
    currentUrl.value = url;
    omniInput.value = url;
    // 有内容时才显示 BrowserView，否则让欢迎页展示
    if (url && url !== 'about:blank') {
      await showEmbeddedView();
    }
  }

  // 监听浏览区域尺寸变化，动态更新 BrowserView bounds
  // 监听 browser-content（左侧容器），当 AI 侧边栏出现/消失导致左侧宽度变化时自动更新
  if (browserContentRef.value) {
    resizeObserver = new ResizeObserver(() => {
      updateBrowserViewBounds();
    });
    resizeObserver.observe(browserContentRef.value);
  }

  // 监听窗口 resize（同时驱动响应式侧边栏宽度计算）
  window.addEventListener('resize', onWindowResize);
});

/** 窗口 resize 回调：更新 BrowserView bounds + 触发响应式宽度重算 */
function onWindowResize() {
  updateBrowserViewBounds();
  // 触发 windowWidth 重算（computed 会自动响应，但显式更新确保即时）
  windowWidth.value = window.innerWidth;
}

onUnmounted(async () => {
  // 隐藏内嵌视图（不销毁，保留浏览状态）
  await hideEmbeddedView();

  // 清理监听
  if (resizeObserver) {
    resizeObserver.disconnect();
    resizeObserver = null;
  }
  window.removeEventListener('resize', onWindowResize);
  window.electron.browser.removeEmbeddedNavigationListener();
  if (cleanupFallbackListener) {
    cleanupFallbackListener();
    cleanupFallbackListener = null;
  }
  // 清理 V1.5 新增监听
  if (progressCleanup) {
    progressCleanup();
    progressCleanup = null;
  }
  if (progressTimer) {
    clearInterval(progressTimer);
    progressTimer = null;
  }
  if (selectionCleanup) {
    selectionCleanup();
    selectionCleanup = null;
  }
  if (selectionClearedCleanup) {
    selectionClearedCleanup();
    selectionClearedCleanup = null;
  }
  // 清理所有未完成的 setTimeout，防止操作已销毁的 ref
  pendingTimers.forEach(id => clearTimeout(id));
  pendingTimers.clear();
});

// ========== 显示状态 ==========
const displayTitle = computed(() => {
  if (pageTitle.value && pageTitle.value !== currentUrl.value) {
    return pageTitle.value;
  }
  return currentUrl.value ? new URL(currentUrl.value).hostname : '浏览器';
});

// ========== V2：AI 对话侧边栏 + 预摘要卡片 + 页面内容问答 ==========
const showAiSidebar = ref(false); // 侧边栏是否展开
const aiMessages = ref<{ role: 'user' | 'assistant'; content: string }[]>([]); // 对话消息
const aiInput = ref(''); // 输入框
const aiThinking = ref(false); // AI 正在思考
/** 页面预摘要 */
const pageSummary = ref('');
const summaryLoading = ref(false);
/** 当前提取的页面内容（作为 AI 上下文） */
let pageContext = '';
let pageContextUrl = '';

// ========== 响应式侧边栏宽度 ==========
// 根据窗口宽度动态调整 AI 侧边栏宽度，避免窄窗口下浏览区被压缩过小
// 主窗口 minWidth=800，扣除左侧 Sidebar(72) + padding(48) 后浏览区最小约 680px
const windowWidth = ref(window.innerWidth);
const aiSidebarWidth = computed(() => {
  const w = windowWidth.value;
  if (w >= 1280) return 380;   // 宽窗口：舒适宽度
  if (w >= 1100) return 340;   // 标准宽度
  if (w >= 900) return 300;    // 窄窗口：紧凑
  return 280;                  // 最小宽度（主窗口 minWidth=800 时仍可用）
});

// 监听 AI 侧边栏显示/隐藏，同步调整 BrowserView bounds
// 侧边栏出现时 browser-content 宽度缩小，BrowserView 需让出右侧空间
// 虽 ResizeObserver 会自动捕获，但显式 watch 确保 DOM 完全渲染后再计算，避免竞争
watch(showAiSidebar, async (visible) => {
  if (currentUrl.value && currentUrl.value !== 'about:blank') {
    await nextTick();
    await new Promise(resolve => requestAnimationFrame(resolve));
    updateBrowserViewBounds();
  }
});

// 监听响应式宽度变化，侧边栏宽度切换时同步更新 BrowserView bounds
watch(aiSidebarWidth, async () => {
  if (showAiSidebar.value && currentUrl.value && currentUrl.value !== 'about:blank') {
    await nextTick();
    updateBrowserViewBounds();
  }
});

/** 切换 AI 助手面板（右侧侧边栏展开/收起，BrowserView 自动让出空间） */
async function toggleAiSidebar() {
  showAiSidebar.value = !showAiSidebar.value;

  if (showAiSidebar.value) {
    // 如果还没有页面内容，尝试提取
    if (!pageContext && currentUrl.value && currentUrl.value !== 'about:blank') {
      await extractPageContent();
    }
  }
}

/** 提取当前页面内容 */
async function extractPageContent(): Promise<boolean> {
  if (!currentUrl.value || currentUrl.value === 'about:blank') return false;

  try {
    const result = await window.electron.browser.embeddedExtractContent();
    if (result.success && result.data) {
      pageContext = result.data.content;
      pageContextUrl = result.data.url;
      return true;
    }
  } catch (err) {
    console.error('[BrowserView] 提取页面内容失败:', err);
  }
  return false;
}

/** 生成页面预摘要 */
async function generateSummary() {
  if (!pageContext) {
    const extracted = await extractPageContent();
    if (!extracted) return;
  }

  summaryLoading.value = true;
  pageSummary.value = '';

  try {
    const systemPrompt = `你是一个网页内容摘要助手。请根据用户提供的网页内容，生成一段简洁的中文摘要（100-200字），概括页面的核心信息。如果内容是新闻，请概括新闻要点；如果是技术文章，请概括主要观点；如果是产品页面，请概括产品特点。`;

    const result = await window.electron.llm.chatOnce('default', [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: `请为以下网页内容生成摘要：\n\n标题: ${pageTitle.value}\nURL: ${pageContextUrl}\n\n内容:\n${pageContext}` },
    ], undefined, false);

    if (result.success && result.content) {
      pageSummary.value = result.content;
    } else {
      pageSummary.value = '摘要生成失败';
    }
  } catch (err: any) {
    pageSummary.value = `摘要生成失败: ${err.message}`;
  } finally {
    summaryLoading.value = false;
  }
}

/** 发送 AI 对话消息 */
async function sendAiMessage() {
  const input = aiInput.value.trim();
  if (!input || aiThinking.value) return;

  // 如果没有页面内容，先提取
  if (!pageContext && currentUrl.value && currentUrl.value !== 'about:blank') {
    await extractPageContent();
  }

  aiMessages.value.push({ role: 'user', content: input });
  aiInput.value = '';
  aiThinking.value = true;

  try {
    const systemPrompt = `你是一个网页内容问答助手。用户正在浏览一个网页，请根据提供的网页内容回答用户的问题。如果问题超出网页内容范围，可以结合你的知识回答，但要明确说明哪些信息来自网页，哪些是你的补充。

网页标题: ${pageTitle.value}
网页URL: ${pageContextUrl}

网页内容:
${pageContext || '（未能提取到页面内容）'}`;

    // 构建对话历史（最近 10 条消息）
    const recentMessages = aiMessages.value.slice(-10);
    const messages = [
      { role: 'system' as const, content: systemPrompt },
      ...recentMessages.map(m => ({ role: m.role as 'user' | 'assistant', content: m.content })),
    ];

    const result = await window.electron.llm.chatOnce('default', messages, undefined, false);

    if (result.success && result.content) {
      aiMessages.value.push({ role: 'assistant', content: result.content });
    } else {
      aiMessages.value.push({ role: 'assistant', content: `抱歉，回答生成失败: ${result.error || '未知错误'}` });
    }
  } catch (err: any) {
    aiMessages.value.push({ role: 'assistant', content: `抱歉，回答生成失败: ${err.message}` });
  } finally {
    aiThinking.value = false;
  }
}

/** 清空 AI 对话 */
function clearAiChat() {
  aiMessages.value = [];
}

// AI 面板展开/收起时，browser-area 高度变化，ResizeObserver 会自动更新 BrowserView bounds

// 页面加载完成后自动生成摘要
watch(currentUrl, async (newUrl) => {
  // 重置页面内容状态
  pageContext = '';
  pageContextUrl = '';
  pageSummary.value = '';
  aiMessages.value = [];

  if (newUrl && newUrl !== 'about:blank' && showAiSidebar.value) {
    // 侧边栏已打开时，页面切换后自动提取并生成摘要
    await new Promise(resolve => setTimeout(resolve, 2000)); // 等待页面加载
    const extracted = await extractPageContent();
    if (extracted) {
      generateSummary();
    }
  }
});
</script>

<template>
  <div class="browser-view">
    <!-- OmniBar 区域 -->
    <div class="omnibar-section">
      <div class="omnibar-row">
        <!-- 导航按钮 -->
        <div class="nav-buttons">
          <button class="nav-btn" @click="goBack" :disabled="!canGoBack" title="后退">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M19 12H5M12 19l-7-7 7-7"/></svg>
          </button>
          <button class="nav-btn" @click="goForward" :disabled="!canGoForward" title="前进">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 12h14M12 5l7 7-7 7"/></svg>
          </button>
          <!-- 停止/刷新切换：加载中显示停止，否则显示刷新 -->
          <button v-if="isLoading" class="nav-btn" @click="stopLoading" title="停止">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="6" y1="6" x2="18" y2="18"/><line x1="6" y1="18" x2="18" y2="6"/></svg>
          </button>
          <button v-else class="nav-btn" @click="reload" title="刷新">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M23 4v6h-6M1 20v-6h6"/><path d="M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15"/></svg>
          </button>
          <button class="nav-btn" @click="goHome" title="返回主页">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 9l9-7 9 7v11a2 2 0 01-2 2H5a2 2 0 01-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>
          </button>
        </div>

        <!-- 一体化输入框 -->
        <div class="omnibar-input-wrap" :class="{ focused: omniFocused, loading: isLoading }">
          <svg class="omnibar-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><path d="M21 21l-4.35-4.35"/></svg>
          <input
            v-model="omniInput"
            type="text"
            class="omnibar-input"
            :placeholder="currentUrl ? currentUrl : '搜索或输入网址'"
            @keydown.enter="handleOmniSubmit"
            @focus="onOmniFocus"
            @blur="onOmniBlur"
          />
          <div v-if="isLoading" class="loading-indicator"></div>
        </div>

        <!-- 工具按钮 -->
        <div class="tool-buttons">
          <!-- 保存网页为笔记 -->
          <button v-if="noteVaultEnabled" class="tool-btn" @click="savePageAsNote" :disabled="!currentUrl || currentUrl === 'about:blank'" title="保存为笔记">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M19 21H5a2 2 0 01-2-2V5a2 2 0 012-2h11l5 5v11a2 2 0 01-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>
          </button>
          <!-- V2：AI 对话侧边栏开关 -->
          <button class="tool-btn" :class="{ active: showAiSidebar }" @click="toggleAiSidebar" :disabled="!currentUrl || currentUrl === 'about:blank'" title="AI 助手">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2a8 8 0 018 8c0 3.4-2.1 6.3-5 7.5V20a2 2 0 01-2 2h-2a2 2 0 01-2-2v-2.5C6.1 16.3 4 13.4 4 10a8 8 0 018-8z"/><line x1="10" y1="22" x2="14" y2="22"/></svg>
          </button>
          <button class="tool-btn" @click="openExternal(currentUrl)" :disabled="!currentUrl" title="在外部浏览器打开">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 13v6a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2h6M15 3h6v6M10 14L21 3"/></svg>
          </button>
        </div>
      </div>
    </div>

    <!-- 错误提示 -->
    <div v-if="errorMessage" class="error-message">
      {{ errorMessage }}
      <button class="error-close" @click="errorMessage = ''">&times;</button>
    </div>

    <!-- HTTPS→HTTP 回退提示 -->
    <div v-if="fallbackMessage" class="fallback-info">
      {{ fallbackMessage }}
    </div>

    <!-- V1.5：页面加载进度条 -->
    <div v-if="showProgressBar" class="page-load-bar">
      <div class="page-load-bar-fill" :style="{ width: loadProgress + '%' }"></div>
    </div>

    <!-- 操作反馈提示（放在 OmniBar 区域，避免被 BrowserView 原生视图遮挡） -->
    <Transition name="feedback-toast">
      <div v-if="actionFeedback" class="feedback-toast">{{ actionFeedback }}</div>
    </Transition>

    <!-- V1.5：划词气泡菜单（选中文字后显示在 OmniBar 下方，避免被 BrowserView 原生视图遮挡） -->
    <Transition name="selection-bar">
      <div v-if="showSelectionBar && selectedText" class="selection-bar">
        <div class="selection-bar-text" :title="selectedText">
          &ldquo;{{ selectedText.length > 60 ? selectedText.slice(0, 60) + '...' : selectedText }}&rdquo;
        </div>
        <div class="selection-bar-actions">
          <button v-if="memoEnabled" class="selection-action-btn memo-btn" @click="saveAsMemo" title="保存为备忘录">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>
            <span>备忘录</span>
          </button>
          <button v-if="noteVaultEnabled" class="selection-action-btn note-btn" @click="saveAsNote" title="保存为新笔记">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><line x1="10" y1="9" x2="8" y2="9"/></svg>
            <span>笔记</span>
          </button>
          <button v-if="todoEnabled" class="selection-action-btn todo-btn" @click="addAsTodo" title="添加为待办">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h11"/></svg>
            <span>待办</span>
          </button>
          <button class="selection-action-btn search-btn" @click="searchWithAI" title="搜索选中文字">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><path d="M21 21l-4.35-4.35"/></svg>
            <span>搜索</span>
          </button>
          <button class="selection-action-btn close-btn" @click="closeSelectionBar" title="关闭">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>
      </div>
    </Transition>

    <!-- 浏览区域：双容器横向布局，BrowserView 绑定左侧 browser-content -->
    <!-- 右侧 ai-sidebar 作为正常 Vue 组件显示，因 BrowserView 已缩小宽度不会遮挡 -->
    <div class="browser-area">
      <!-- 左侧：BrowserView 绑定容器（ref 用于 calcBounds 计算） -->
      <div ref="browserContentRef" class="browser-content">
        <!-- 当没有加载任何页面时显示欢迎页 -->
        <div v-if="!currentUrl || currentUrl === 'about:blank'" class="welcome-page">
          <div class="welcome-icon">
            <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15.3 15.3 0 014 10 15.3 15.3 0 01-4 10 15.3 15.3 0 01-4-10 15.3 15.3 0 014-10z"/></svg>
          </div>
          <h2 class="welcome-title">KikoAI 浏览器</h2>
          <p class="welcome-desc">在上方输入网址或搜索关键词开始浏览</p>

          <!-- V1.5：卡片式书签导航 -->
          <div class="bookmarks-section">
            <div class="bookmarks-header">
              <span class="bookmarks-title">常用书签</span>
              <button class="bookmark-add-btn" @click="openAddBookmark" title="添加书签">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 5v14M5 12h14"/></svg>
              </button>
            </div>
            <div class="bookmarks-grid">
              <div
                v-for="bookmark in bookmarks"
                :key="bookmark.id"
                class="bookmark-card"
                @click="openBookmark(bookmark)"
                @contextmenu.prevent="openEditBookmark(bookmark)"
                :title="bookmark.title + '\n' + bookmark.url"
              >
                <div class="bookmark-card-icon">{{ bookmark.icon || '📌' }}</div>
                <div class="bookmark-card-title">{{ bookmark.title }}</div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- 右侧：AI 助手侧边栏（V2 设计原意：右侧布局，与网页并行对话） -->
      <!-- 响应式宽度：宽窗口 380px，窄窗口 280px，由 aiSidebarWidth 计算 -->
      <Transition name="ai-sidebar-slide">
        <aside
          v-if="showAiSidebar"
          class="ai-sidebar"
          :style="{ width: aiSidebarWidth + 'px' }"
        >
          <div class="ai-panel-header">
            <span class="ai-panel-title">AI 助手</span>
            <div class="ai-panel-actions">
              <button class="ai-action-btn" @click="generateSummary" :disabled="summaryLoading || !currentUrl || currentUrl === 'about:blank'" title="生成摘要">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>
                <span>摘要</span>
              </button>
              <button class="ai-action-btn" @click="clearAiChat" title="清空对话">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2"/></svg>
              </button>
              <button class="ai-action-btn" @click="toggleAiSidebar" title="关闭">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
              </button>
            </div>
          </div>

          <!-- 预摘要卡片 -->
          <div v-if="summaryLoading || pageSummary" class="ai-summary-card">
            <div v-if="summaryLoading" class="ai-summary-loading">
              <div class="ai-loading-dots"><span></span><span></span><span></span></div>
              <span>正在生成摘要...</span>
            </div>
            <template v-else>
              <div class="ai-summary-label">页面摘要</div>
              <div class="ai-summary-text markdown-body" v-html="md.render(pageSummary)"></div>
            </template>
          </div>

          <!-- 对话消息列表 -->
          <div class="ai-messages" ref="aiMessagesRef">
            <div v-if="aiMessages.length === 0 && !pageSummary" class="ai-empty">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M12 2a8 8 0 018 8c0 3.4-2.1 6.3-5 7.5V20a2 2 0 01-2 2h-2a2 2 0 01-2-2v-2.5C6.1 16.3 4 13.4 4 10a8 8 0 018-8z"/><line x1="10" y1="22" x2="14" y2="22"/></svg>
              <span>针对当前页面内容提问</span>
            </div>
            <div
              v-for="(msg, idx) in aiMessages"
              :key="idx + '-' + msg.role"
              class="ai-message"
              :class="msg.role"
            >
              <div class="ai-message-avatar">{{ msg.role === 'user' ? '👤' : '🤖' }}</div>
              <div class="ai-message-content markdown-body" v-html="msg.role === 'assistant' ? md.render(msg.content) : msg.content"></div>
            </div>
            <div v-if="aiThinking" class="ai-message assistant">
              <div class="ai-message-avatar">🤖</div>
              <div class="ai-message-content ai-thinking-dots">
                <span></span><span></span><span></span>
              </div>
            </div>
          </div>

          <!-- 输入框 -->
          <div class="ai-input-area">
            <input
              v-model="aiInput"
              type="text"
              class="ai-input"
              placeholder="针对页面内容提问..."
              @keydown.enter="sendAiMessage"
              :disabled="aiThinking"
            />
            <button class="ai-send-btn" @click="sendAiMessage" :disabled="!aiInput.trim() || aiThinking" title="发送">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>
            </button>
          </div>
        </aside>
      </Transition>
    </div>

    <!-- V1.5：书签编辑对话框 -->
    <Transition name="modal">
      <div v-if="showBookmarkEditor" class="modal-overlay" @click.self="showBookmarkEditor = false">
        <div class="modal-dialog">
          <h3 class="modal-title">{{ editingBookmark ? '编辑书签' : '添加书签' }}</h3>
          <div class="modal-body">
            <label class="form-label">标题</label>
            <input v-model="bookmarkForm.title" type="text" class="form-input" placeholder="书签标题" />
            <label class="form-label">网址</label>
            <input v-model="bookmarkForm.url" type="text" class="form-input" placeholder="https://..." />
            <label class="form-label">图标 (emoji)</label>
            <input v-model="bookmarkForm.icon" type="text" class="form-input" placeholder="🔍" maxlength="2" />
          </div>
          <div class="modal-footer">
            <button v-if="editingBookmark" class="modal-btn danger-btn" @click="editingBookmark && deleteBookmark(editingBookmark)">删除</button>
            <div class="modal-spacer"></div>
            <button class="modal-btn cancel-btn" @click="showBookmarkEditor = false">取消</button>
            <button class="modal-btn save-btn" @click="saveBookmarkForm">保存</button>
          </div>
        </div>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.browser-view {
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  color: var(--text);
  position: relative;
  padding-top: 48px; /* 避开标题栏拖拽区域 */
}

/* ========== OmniBar ========== */
.omnibar-section {
  padding: 8px 12px;
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}

.omnibar-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.nav-buttons {
  display: flex;
  gap: 2px;
  flex-shrink: 0;
}

.nav-btn {
  width: 28px;
  height: 28px;
  border-radius: var(--radius-md);
  border: none;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: background 0.15s, color 0.15s;
}

.nav-btn:hover:not(:disabled) {
  background: var(--border);
  color: var(--text);
}

.nav-btn:disabled {
  opacity: 0.3;
  cursor: not-allowed;
}

.omnibar-input-wrap {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: var(--radius-md);
  background: var(--glass-bg);
  border: 1px solid var(--border);
  transition: border-color 0.2s, box-shadow 0.2s;
  min-width: 0;
}

.omnibar-input-wrap.focused {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px rgba(var(--accent-rgb, 99, 102, 241), 0.15);
}

.omnibar-input-wrap.loading {
  border-color: var(--accent);
}

.omnibar-icon {
  flex-shrink: 0;
  color: var(--muted);
}

.omnibar-input {
  flex: 1;
  border: none;
  background: transparent;
  color: var(--text);
  font-size: var(--fs-base);
  outline: none;
  min-width: 0;
}

.omnibar-input::placeholder {
  color: var(--muted);
}

.loading-indicator {
  width: 14px;
  height: 14px;
  border: 2px solid var(--border);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
  flex-shrink: 0;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

.tool-buttons {
  display: flex;
  gap: 2px;
  flex-shrink: 0;
}

.tool-btn {
  width: 28px;
  height: 28px;
  border-radius: var(--radius-md);
  border: none;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: background 0.15s, color 0.15s;
}

.tool-btn:hover:not(:disabled) {
  background: var(--border);
  color: var(--text);
}

.tool-btn:disabled {
  opacity: 0.3;
  cursor: not-allowed;
}

/* ========== 错误提示 ========== */
.error-message {
  padding: 6px 12px;
  background: rgba(239, 68, 68, 0.1);
  color: var(--error);
  font-size: var(--fs-sm);
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-shrink: 0;
}

.error-close {
  background: none;
  border: none;
  color: var(--error);
  cursor: pointer;
  font-size: var(--fs-lg);
  padding: 0 4px;
}

/* ========== HTTPS 回退提示 ========== */
.fallback-info {
  padding: 6px 12px;
  background: rgba(250, 204, 21, 0.1);
  color: #eab308;
  font-size: var(--fs-sm);
  flex-shrink: 0;
}

/* ========== V1.5：页面加载进度条 ========== */
.page-load-bar {
  height: 3px;
  background: var(--glass-bg);
  flex-shrink: 0;
  position: relative;
  overflow: hidden;
}

.page-load-bar-fill {
  height: 100%;
  background: linear-gradient(90deg, var(--accent), var(--purple));
  transition: width 0.2s ease-out;
  border-radius: 0 2px 2px 0;
  position: relative;
}

/* 进度条光亮动画 */
.page-load-bar-fill::after {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(
    90deg,
    transparent,
    rgba(255, 255, 255, 0.3),
    transparent
  );
  animation: progress-shimmer 1.5s ease-in-out infinite;
}

@keyframes progress-shimmer {
  0% { transform: translateX(-100%); }
  100% { transform: translateX(100%); }
}

/* ========== 浏览区域（横向双容器：左 browser-content + 右 ai-sidebar） ========== */
.browser-area {
  flex: 1;
  position: relative;
  overflow: hidden;
  background: #fff;
  /* 关键：横向 flex 布局，让 BrowserView 占左侧、AI 侧边栏占右侧 */
  display: flex;
  flex-direction: row;
}

/* 左侧：BrowserView 绑定容器，占据剩余空间 */
.browser-content {
  flex: 1;
  position: relative;
  overflow: hidden;
  min-width: 0; /* flex 子项必需，防止内容撑爆容器 */
}

/* ========== 欢迎页 ========== */
.welcome-page {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  background: var(--glass-bg);
  z-index: 1;
  gap: 12px;
  overflow-y: auto;
}

.welcome-icon {
  color: var(--muted);
  opacity: 0.5;
}

.welcome-title {
  font-size: var(--fs-xl);
  font-weight: 500;
  margin: 0;
  color: var(--text);
}

.welcome-desc {
  font-size: var(--fs-base);
  color: var(--muted);
  margin: 0;
}

/* ========== V1.5：卡片式书签导航 ========== */
.bookmarks-section {
  width: 100%;
  max-width: 360px;
  padding: 0 16px;
  margin-top: 8px;
}

.bookmarks-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
}

.bookmarks-title {
  font-size: var(--fs-sm);
  color: var(--muted);
  font-weight: 500;
}

.bookmark-add-btn {
  width: 26px;
  height: 26px;
  border-radius: var(--radius-md);
  border: 1px dashed var(--border);
  background: transparent;
  color: var(--muted);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: background 0.15s, color 0.15s, border-color 0.15s;
}

.bookmark-add-btn:hover {
  background: var(--border);
  color: var(--text);
  border-color: var(--accent);
}

.bookmarks-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
}

.bookmark-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 12px 8px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--border);
  background: var(--glass-bg);
  cursor: pointer;
  transition: background 0.15s, border-color 0.15s, transform 0.15s;
  user-select: none;
}

.bookmark-card:hover {
  background: rgba(var(--accent-rgb, 99, 102, 241), 0.08);
  border-color: var(--accent);
  transform: translateY(-1px);
}

.bookmark-card:active {
  transform: translateY(0);
}

.bookmark-card-icon {
  font-size: var(--fs-2xl);
  line-height: 1;
}

.bookmark-card-title {
  font-size: var(--fs-sm);
  color: var(--muted);
  text-align: center;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}

/* ========== V1.5：划词气泡菜单 ========== */
.selection-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  background: var(--glass-bg);
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
  z-index: 10;
}

.selection-bar-text {
  flex: 1;
  font-size: var(--fs-sm);
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-style: italic;
}

.selection-bar-actions {
  display: flex;
  gap: 4px;
  flex-shrink: 0;
}

.selection-action-btn {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 5px 10px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background: var(--glass-bg);
  color: var(--text);
  font-size: var(--fs-sm);
  cursor: pointer;
  transition: background 0.15s, border-color 0.15s;
  white-space: nowrap;
}

.selection-action-btn:hover {
  background: var(--border);
}

.selection-action-btn.memo-btn:hover {
  border-color: var(--purple);
  color: var(--purple);
}

.selection-action-btn.note-btn:hover {
  border-color: var(--purple);
  color: var(--purple);
}

.selection-action-btn.todo-btn:hover {
  border-color: var(--warning);
  color: var(--warning);
}

.selection-action-btn.search-btn:hover {
  border-color: var(--success);
  color: var(--success);
}

.selection-action-btn.close-btn {
  padding: 5px 6px;
}

.selection-action-btn.close-btn:hover {
  border-color: var(--error);
  color: var(--error);
}

/* 气泡菜单过渡动画 */
.selection-bar-enter-active,
.selection-bar-leave-active {
  transition: transform 0.25s ease, opacity 0.25s ease;
}

.selection-bar-enter-from,
.selection-bar-leave-to {
  transform: translateY(-100%);
  opacity: 0;
}

/* ========== V1.5：操作反馈 Toast（与全局 toast 风格统一） ========== */
.feedback-toast {
  display: inline-flex;
  align-items: center;
  padding: 10px 20px;
  border-radius: var(--radius-lg);
  background: var(--toast-bg);
  border: 1px solid var(--line);
  border-left: 3px solid var(--success);
  color: var(--text);
  font-size: var(--fs-sm);
  font-weight: 500;
  text-align: center;
  margin: 6px auto;
  flex-shrink: 0;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.2);
}

.feedback-toast-enter-active,
.feedback-toast-leave-active {
  transition: opacity 0.35s ease, transform 0.35s ease;
}

.feedback-toast-enter-from {
  opacity: 0;
  transform: translateY(6px);
}

.feedback-toast-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}

/* ========== V1.5：书签编辑对话框 ========== */
.modal-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.4);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: var(--z-sticky);
}

.modal-dialog {
  width: 320px;
  max-width: 90vw;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  padding: 20px;
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.2);
}

.modal-title {
  margin: 0 0 16px;
  font-size: var(--fs-md);
  font-weight: 500;
  color: var(--text);
}

.modal-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.form-label {
  font-size: var(--fs-sm);
  color: var(--muted);
  margin-top: 4px;
}

.form-input {
  padding: 8px 10px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background: var(--glass-bg);
  color: var(--text);
  font-size: var(--fs-base);
  outline: none;
  transition: border-color 0.2s;
}

.form-input:focus {
  border-color: var(--accent);
}

.modal-footer {
  display: flex;
  align-items: center;
  margin-top: 16px;
  gap: 8px;
}

.modal-spacer {
  flex: 1;
}

.modal-btn {
  padding: 6px 14px;
  border-radius: var(--radius-md);
  border: none;
  font-size: var(--fs-base);
  cursor: pointer;
  transition: background 0.15s;
}

.cancel-btn {
  background: transparent;
  color: var(--muted);
  border: 1px solid var(--border);
}

.cancel-btn:hover {
  background: var(--border);
}

.save-btn {
  background: var(--accent);
  color: #fff;
}

.save-btn:hover {
  filter: brightness(1.1);
}

.danger-btn {
  background: transparent;
  color: var(--error);
  border: 1px solid rgba(239, 68, 68, 0.3);
  font-size: var(--fs-sm);
}

.danger-btn:hover {
  background: rgba(239, 68, 68, 0.1);
}

/* 对话框过渡动画 */
.modal-enter-active,
.modal-leave-active {
  transition: opacity 0.2s ease;
}

.modal-enter-from,
.modal-leave-to {
  opacity: 0;
}

.modal-enter-active .modal-dialog,
.modal-leave-active .modal-dialog {
  transition: transform 0.2s ease;
}

.modal-enter-from .modal-dialog {
  transform: scale(0.95);
}

.modal-leave-to .modal-dialog {
  transform: scale(0.95);
}

/* ========== V2：AI 助手侧边栏（右侧布局，与网页并行对话） ========== */
.ai-sidebar {
  display: flex;
  flex-direction: column;
  /* 左侧分隔线，与网页区域视觉区分 */
  border-left: 1px solid var(--border);
  background: var(--glass-bg);
  flex-shrink: 0; /* 防止被 flex 压缩 */
  height: 100%; /* 占满 browser-area 高度 */
  /* 宽度由 inline style 设置（响应式：280-380px） */
}

.ai-panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}

.ai-panel-title {
  font-size: var(--fs-sm);
  font-weight: 600;
  color: var(--text);
}

.ai-panel-actions {
  display: flex;
  gap: 4px;
}

.ai-action-btn {
  display: flex;
  align-items: center;
  gap: 3px;
  height: 24px;
  padding: 0 8px;
  border-radius: var(--radius-md);
  border: none;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
  font-size: var(--fs-sm);
  transition: background 0.15s, color 0.15s;
}

.ai-action-btn:hover:not(:disabled) {
  background: var(--border);
  color: var(--text);
}

.ai-action-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

/* 预摘要卡片 */
.ai-summary-card {
  margin: 6px 10px;
  padding: 8px 10px;
  background: rgba(99, 102, 241, 0.08);
  border: 1px solid rgba(99, 102, 241, 0.2);
  border-radius: var(--radius-md);
  flex-shrink: 0;
}

.ai-summary-label {
  font-size: var(--fs-xs);
  font-weight: 600;
  color: var(--purple);
  margin-bottom: 3px;
  text-transform: uppercase;
  letter-spacing: 0.5px;
}

.ai-summary-text {
  font-size: var(--fs-sm);
  color: var(--text);
  line-height: 1.5;
  white-space: pre-wrap;
  max-height: 80px;
  overflow-y: auto;
}

.ai-summary-loading {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--fs-sm);
  color: var(--muted);
}

/* 加载动画点 */
.ai-loading-dots,
.ai-thinking-dots {
  display: inline-flex;
  gap: 3px;
  align-items: center;
}

.ai-loading-dots span,
.ai-thinking-dots span {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--purple);
  animation: ai-dot-bounce 1.2s infinite ease-in-out;
}

.ai-loading-dots span:nth-child(2),
.ai-thinking-dots span:nth-child(2) {
  animation-delay: 0.2s;
}

.ai-loading-dots span:nth-child(3),
.ai-thinking-dots span:nth-child(3) {
  animation-delay: 0.4s;
}

@keyframes ai-dot-bounce {
  0%, 80%, 100% { transform: scale(0.6); opacity: 0.4; }
  40% { transform: scale(1); opacity: 1; }
}

/* 对话消息列表 */
.ai-messages {
  flex: 1;
  overflow-y: auto;
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 60px;
}

.ai-empty {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--muted);
  font-size: var(--fs-sm);
  padding: 8px 0;
}

.ai-message {
  display: flex;
  gap: 6px;
  font-size: var(--fs-sm);
  line-height: 1.5;
}

.ai-message.user {
  flex-direction: row-reverse;
}

.ai-message-avatar {
  width: 20px;
  height: 20px;
  border-radius: var(--radius-sm);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: var(--fs-xs);
  flex-shrink: 0;
  background: var(--border);
}

.ai-message.assistant .ai-message-avatar {
  background: rgba(99, 102, 241, 0.15);
}

.ai-message-content {
  max-width: 85%;
  padding: 6px 8px;
  border-radius: var(--radius-md);
  white-space: pre-wrap;
  word-break: break-word;
}

.ai-message.user .ai-message-content {
  background: rgba(99, 102, 241, 0.12);
  color: var(--text);
}

.ai-message.assistant .ai-message-content {
  background: var(--border);
  color: var(--text);
}

/* Markdown 渲染样式（参考 ChatWindow.vue） */
:deep(.markdown-body) {
  font-size: var(--fs-sm);
  line-height: 1.5;
  color: var(--text);
}

:deep(.markdown-body p) {
  margin-bottom: 6px;
}

:deep(.markdown-body p:last-child) {
  margin-bottom: 0;
}

:deep(.markdown-body pre) {
  background: var(--soft);
  color: var(--muted);
  padding: 10px;
  border-radius: var(--radius-md);
  overflow-x: auto;
  border: 1px solid var(--line);
}

:deep(.markdown-body code) {
  background: rgba(255, 255, 255, 0.05);
  padding: 2px 5px;
  border-radius: var(--radius-xs);
  font-family: monospace;
  font-size: var(--fs-sm);
}

:deep(.markdown-body a) {
  color: var(--accent);
  text-decoration: none;
}

:deep(.markdown-body a:hover) {
  opacity: 0.8;
}

:deep(.markdown-body ul),
:deep(.markdown-body ol) {
  padding-left: 16px;
  margin-bottom: 6px;
}

:deep(.markdown-body blockquote) {
  border-left: 3px solid var(--border);
  padding-left: 10px;
  margin: 6px 0;
  color: var(--muted);
}

/* 输入区域 */
.ai-input-area {
  display: flex;
  gap: 6px;
  padding: 8px 10px;
  border-top: 1px solid var(--border);
  flex-shrink: 0;
}

.ai-input {
  flex: 1;
  padding: 6px 8px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background: var(--glass-bg);
  color: var(--text);
  font-size: var(--fs-sm);
  outline: none;
  transition: border-color 0.15s;
}

.ai-input:focus {
  border-color: var(--purple);
}

.ai-input:disabled {
  opacity: 0.6;
}

.ai-send-btn {
  width: 30px;
  height: 30px;
  border-radius: var(--radius-md);
  border: none;
  background: var(--purple);
  color: #fff;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: background 0.15s, opacity 0.15s;
  flex-shrink: 0;
}

.ai-send-btn:hover:not(:disabled) {
  background: #4f46e5;
}

.ai-send-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

/* AI 侧边栏过渡动画：从右侧滑入/滑出 */
.ai-sidebar-slide-enter-active,
.ai-sidebar-slide-leave-active {
  transition: transform 0.25s ease, opacity 0.25s ease;
}

.ai-sidebar-slide-enter-from,
.ai-sidebar-slide-leave-to {
  /* 从右侧滑出（transformX 正值向右移动，移出可视区域） */
  transform: translateX(100%);
  opacity: 0;
}

/* AI 按钮激活状态 */
.tool-btn.active {
  background: rgba(99, 102, 241, 0.15);
  color: var(--purple);
}
</style>