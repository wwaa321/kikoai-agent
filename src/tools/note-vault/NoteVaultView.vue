<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed, watch, nextTick } from 'vue';
import MarkdownIt from 'markdown-it';
// 代码块语法高亮：复用 ChatWindow 同款 highlight.js + github-dark 主题
// 使用 lib/common 子集（约 40 种常用语言），与 ChatWindow 保持一致，避免打包全部语言
import hljs from 'highlight.js/lib/common';
import 'highlight.js/styles/github-dark.css';
import { useModalA11y } from '../../composables/useModalA11y';

/** Markdown 渲染器（安全：html: false 禁用原始 HTML 注入，防止 XSS） */
const md = new MarkdownIt({
  html: false,
  linkify: true,
  typographer: true,
  // 代码块语法高亮：若语言已注册则用 highlight.js 染色，否则转义原样输出
  highlight: function (str: string, lang: string): string {
    if (lang && hljs.getLanguage(lang)) {
      try {
        return '<pre class="hljs"><code>' +
               hljs.highlight(str, { language: lang, ignoreIllegals: true }).value +
               '</code></pre>';
      } catch {
        // 高亮失败时回退到转义输出，保证不抛错中断渲染
      }
    }
    return '<pre class="hljs"><code>' + md.utils.escapeHtml(str) + '</code></pre>';
  },
});

/**
 * 生成标题 slug：用于 TOC 锚点跳转
 * - 保留中文、字母、数字，其余字符替换为 -
 * - 纯符号标题回退为 heading-{idx}，避免空 id
 */
function slugify(text: string, idx: number): string {
  const trimmed = (text || '').trim().toLowerCase();
  const slug = trimmed
    .replace(/[^\w\u4e00-\u9fa5]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || `heading-${idx}`;
}

/**
 * 自定义 heading_open rule：给 h1-h6 加 id 和 data-level，供 TOC 锚点跳转
 * id 取下一个 inline token 的文本经 slugify 生成
 */
md.renderer.rules.heading_open = (tokens, idx, options, _env, self) => {
  const token = tokens[idx];
  // heading_open 后紧跟 inline token（含标题文本），再跟 heading_close
  const nextToken = tokens[idx + 1];
  const text = (nextToken && nextToken.type === 'inline') ? nextToken.content : '';
  const level = parseInt(token.tag.replace('h', ''), 10) || 1;
  const slug = slugify(text, idx);
  token.attrSet('id', slug);
  token.attrSet('data-level', String(level));
  return self.renderToken(tokens, idx, options);
};

/**
 * 自定义 wikilink inline rule：支持 Obsidian [[笔记名]] 双链语法
 * - 渲染为 <a class="wikilink" data-title="笔记名">笔记名</a>
 * - 点击由 detail-content 的 click 代理处理：findByTitle → selectNote
 * - 不引入 markdown-it-wikilinks 依赖，用原生 inline ruler 扩展
 */
md.inline.ruler.before('emphasis', 'wikilink', (state, silent) => {
  const src = state.src.slice(state.pos);
  // 匹配 [[笔记名]]，不支持换行，避免误匹配
  const match = src.match(/^\[\[([^\]\n]+?)\]\]/);
  if (!match) return false;
  if (silent) return true;
  const title = match[1].trim();
  const token = state.push('wikilink', '', 0);
  token.content = title;
  token.meta = { title };
  state.pos += match[0].length;
  return true;
});

// wikilink 渲染：输出带 data-title 的 a 标签，转义防 XSS
md.renderer.rules['wikilink'] = (tokens, idx) => {
  const title = tokens[idx].meta.title as string;
  const safe = md.utils.escapeHtml(title);
  return `<a class="wikilink" data-title="${safe}" href="#">${safe}</a>`;
};

/**
 * 自定义 image rule：将相对路径图片重写为 vault-image:// 协议
 * - vault-image:///attachments/xxx.png 由主进程 protocol.handle 解析为本地文件
 * - http(s)://、data: 等绝对 URL 保持原样
 */
const VAULT_IMAGE_PROTOCOL = 'vault-image:///';
md.renderer.rules.image = (tokens, idx, options, _env, self) => {
  const token = tokens[idx];
  const rawSrc = token.attrGet('src') || '';

  let targetSrc = rawSrc;
  try {
    // 仅对相对路径（非 http(s)://、data:、vault-image: 开头）做重写
    if (rawSrc && !/^(https?:|data:|vault-image:|file:|blob:)/i.test(rawSrc)) {
      // encodeURI 防止中文/空格路径在协议 URL 中出错
      targetSrc = VAULT_IMAGE_PROTOCOL + encodeURI(rawSrc.replace(/^\/+/, ''));
    }
  } catch {
    // 解析失败时保持原 src，避免渲染崩溃
    targetSrc = rawSrc;
  }
  token.attrSet('src', targetSrc);

  return self.renderToken(tokens, idx, options);
};

/**
 * 处理 Obsidian wikilink 图片语法 ![[image.png]]
 * - 在 markdown-it 内联规则之前预解析，把 ![[xxx.png]] 转为标准 ![xxx](xxx)
 * - 仅匹配图片扩展名（jpg/jpeg/png/gif/webp/bmp/svg），其余 wikilink 不动
 */
const WIKILINK_IMAGE_RE = /!\[\[([^\]]+\.(?:jpg|jpeg|png|gif|webp|bmp|svg))\]\]/gi;
const ORIGINAL_MD_RENDER = md.render.bind(md);
md.render = (src: string, env?: any): string => {
  let normalized = src;
  try {
    if (src && src.indexOf('![[') >= 0) {
      normalized = src.replace(WIKILINK_IMAGE_RE, (_m, name: string) => {
        const trimmed = name.trim();
        const alt = trimmed.replace(/\.[^.]+$/, '');
        return `![${alt}](${trimmed})`;
      });
    }
  } catch {
    normalized = src;
  }
  return ORIGINAL_MD_RENDER(normalized, env);
};

const props = withDefaults(defineProps<{
  pendingNotePath?: string | null;
}>(), {
  pendingNotePath: null,
});

const emit = defineEmits<{
  (e: 'note-opened'): void;
}>();

/** 笔记条目 */
interface NoteItem {
  title: string;
  path: string;
  wordCount: number;
  modifiedAt: string;
  /** 搜索结果正文预览（仅 FlexSearch 全文检索时存在，标题 fallback 无此字段） */
  preview?: string;
}

const notes = ref<NoteItem[]>([]);
const folders = ref<string[]>([]);
const currentFolder = ref('');
const searchQuery = ref('');
const isLoading = ref(false);
const selectedNotePath = ref<string | null>(null);
const selectedNoteContent = ref('');
const selectedNoteTitle = ref('');
const selectedNoteModifiedAt = ref('');
const vaultReady = ref(false);
const isEditMode = ref(false);
const isPreview = ref(false);
const editContent = ref('');
const isSaving = ref(false);
const editorTextarea = ref<HTMLTextAreaElement | null>(null);

/** Toast 通知 */
const showToast = ref(false);
const toastMessage = ref('');
const toastType = ref<'success' | 'error'>('success');
let toastTimeout: ReturnType<typeof setTimeout> | null = null;

function notify(message: string, type: 'success' | 'error' = 'success') {
  if (toastTimeout) { clearTimeout(toastTimeout); toastTimeout = null; }
  toastMessage.value = message;
  toastType.value = type;
  showToast.value = true;
  toastTimeout = setTimeout(() => { showToast.value = false; toastTimeout = null; }, 2500);
}

/** 确认弹窗 */
const confirmVisible = ref(false);
/** U-1: 确认弹窗 a11y 增强（焦点陷阱/Esc/焦点转移） */
const confirmModalRef = ref<HTMLElement | null>(null);
const { modalAttrs: confirmModalAttrs } = useModalA11y(confirmVisible, confirmModalRef, onConfirmCancel);
const confirmTitle = ref('');
const confirmMessage = ref('');
const confirmDanger = ref(false);
let confirmResolve: ((value: boolean) => void) | null = null;

function showConfirm(title: string, message: string, danger = false): Promise<boolean> {
  confirmTitle.value = title;
  confirmMessage.value = message;
  confirmDanger.value = danger;
  confirmVisible.value = true;
  return new Promise(resolve => { confirmResolve = resolve; });
}

function onConfirmOk() {
  confirmVisible.value = false;
  confirmResolve?.(true);
  confirmResolve = null;
}

function onConfirmCancel() {
  confirmVisible.value = false;
  confirmResolve?.(false);
  confirmResolve = null;
}

/** 输入对话框 */
const inputVisible = ref(false);
/** U-1: 输入弹窗 a11y 增强 */
const inputModalRef = ref<HTMLElement | null>(null);
const { modalAttrs: inputModalAttrs } = useModalA11y(inputVisible, inputModalRef, onInputCancel);
const inputTitle = ref('');
const inputValue = ref('');
const inputPlaceholder = ref('');
let inputResolve: ((value: string | null) => void) | null = null;

function showInputDialog(title: string, placeholder = '', defaultValue = ''): Promise<string | null> {
  inputTitle.value = title;
  inputPlaceholder.value = placeholder;
  inputValue.value = defaultValue;
  inputVisible.value = true;
  return new Promise(resolve => { inputResolve = resolve; });
}

function onInputOk() {
  inputVisible.value = false;
  const val = inputValue.value.trim();
  inputResolve?.(val || null);
  inputResolve = null;
}

function onInputCancel() {
  inputVisible.value = false;
  inputResolve?.(null);
  inputResolve = null;
}

/** 右键菜单 */
const contextMenu = ref<{ x: number; y: number; type: 'folder' | 'note'; name: string; path: string } | null>(null);

function onContextMenu(e: MouseEvent, type: 'folder' | 'note', name: string, itemPath: string) {
  e.preventDefault();
  e.stopPropagation();
  contextMenu.value = { x: e.clientX, y: e.clientY, type, name, path: itemPath };
}

function closeContextMenu() {
  contextMenu.value = null;
}

/** 新建文件夹 */
async function handleCreateFolder() {
  const name = await showInputDialog('新建文件夹', '输入文件夹名称');
  if (!name) return;
  // 拼接完整路径：当前目录 + 文件夹名
  const fullPath = currentFolder.value ? `${currentFolder.value}/${name}` : name;
  const res = await window.electron.vault.createFolder(fullPath);
  if (res.success) {
    notify('文件夹已创建');
    await loadNotes();
  } else {
    notify(res.error || '创建失败', 'error');
  }
}

/** 新建笔记 */
async function handleCreateNote() {
  const title = await showInputDialog('新建笔记', '输入笔记标题');
  if (!title) return;
  const folder = currentFolder.value || undefined;
  const res = await window.electron.vault.createNote(title, '', folder);
  if (res.success) {
    notify('笔记已创建');
    await loadNotes();
    // 自动打开新笔记并进入编辑模式
    if (res.path) {
      await selectNote(res.path);
      isEditMode.value = true;
      editContent.value = selectedNoteContent.value;
    }
  } else {
    notify(res.error || '创建失败', 'error');
  }
}

/** 重命名文件夹 */
async function handleRenameFolder() {
  if (!contextMenu.value) return;
  const { name, path } = contextMenu.value;
  closeContextMenu();
  const newName = await showInputDialog('重命名文件夹', '输入新名称', name);
  if (!newName || newName === name) return;
  const res = await window.electron.vault.renameFolder(path, newName);
  if (res.success) {
    notify('文件夹已重命名');
    // 如果当前正在重命名的文件夹内，更新路径
    if (currentFolder.value === path || currentFolder.value.startsWith(path + '/')) {
      currentFolder.value = res.newPath || currentFolder.value.replace(path, newName);
    }
    await loadNotes();
  } else {
    notify(res.error || '重命名失败', 'error');
  }
}

/** 删除文件夹 */
async function handleDeleteFolder() {
  if (!contextMenu.value) return;
  const { name, path } = contextMenu.value;
  closeContextMenu();
  const ok = await showConfirm('删除文件夹', `确定删除文件夹「${name}」及其所有内容？此操作不可恢复。`, true);
  if (!ok) return;
  const res = await window.electron.vault.deleteFolder(path);
  if (res.success) {
    notify('文件夹已删除');
    // 如果当前在该文件夹内，返回上级
    if (currentFolder.value === path || currentFolder.value.startsWith(path + '/')) {
      currentFolder.value = '';
    }
    await loadNotes();
  } else {
    notify(res.error || '删除失败', 'error');
  }
}

/** 重命名笔记 */
async function handleRenameNote() {
  if (!contextMenu.value) return;
  const { name, path } = contextMenu.value;
  closeContextMenu();
  const newName = await showInputDialog('重命名笔记', '输入新标题', name);
  if (!newName || newName === name) return;
  // 计算新路径：保持目录不变，替换文件名
  const dir = path.includes('/') ? path.substring(0, path.lastIndexOf('/')) : '';
  const newPath = dir ? `${dir}/${newName}.md` : `${newName}.md`;
  const res = await window.electron.vault.moveNote(path, newPath);
  if (res.success) {
    notify('笔记已重命名');
    // 如果当前正在查看该笔记，更新路径
    if (selectedNotePath.value === path) {
      selectedNotePath.value = newPath;
      selectedNoteTitle.value = newName;
    }
    await loadNotes();
  } else {
    notify(res.error || '重命名失败', 'error');
  }
}

/** 删除笔记 */
async function handleDeleteNote() {
  if (!contextMenu.value) return;
  const { name, path } = contextMenu.value;
  closeContextMenu();
  const ok = await showConfirm('删除笔记', `确定删除笔记「${name}」？此操作不可恢复。`, true);
  if (!ok) return;
  const res = await window.electron.vault.deleteNote(path);
  if (res.success) {
    notify('笔记已删除');
    // 如果当前正在查看该笔记，返回列表
    if (selectedNotePath.value === path) {
      backToList();
    }
    await loadNotes();
  } else {
    notify(res.error || '删除失败', 'error');
  }
}

/** 渲染后的 Markdown HTML（预览模式下渲染编辑中内容） */
const renderedContent = computed(() => {
  const source = (isEditMode.value && isPreview.value) ? editContent.value : selectedNoteContent.value;
  if (!source) return '';
  return md.render(source);
});

// ========== TOC 目录大纲 ==========
/** TOC 条目（从渲染后 DOM 提取的标题列表） */
interface TocItem {
  id: string;
  text: string;
  level: number; // 1-6
}
const tocItems = ref<TocItem[]>([]);
/** 当前滚动可见的标题 id（用于 TOC 高亮） */
const activeHeadingId = ref('');
/** 渲染容器 ref（用于提取标题与滚动跳转） */
const detailContentRef = ref<HTMLElement | null>(null);
/** IntersectionObserver 实例（滚动同步高亮） */
let tocObserver: IntersectionObserver | null = null;

/** 是否显示 TOC：仅浏览/预览模式且标题数 ≥ 2 */
const showToc = computed(() => {
  const isViewMode = !isEditMode.value || isPreview.value;
  return isViewMode && tocItems.value.length >= 2;
});

/**
 * 从渲染后 DOM 提取标题，构建 TOC 列表
 * - 必须在 nextTick 后调用（确保 v-html 已渲染）
 * - 同时启动 IntersectionObserver 监听标题可见性
 */
async function extractTocFromDom() {
  // 先清理旧 observer
  if (tocObserver) {
    tocObserver.disconnect();
    tocObserver = null;
  }
  activeHeadingId.value = '';

  await nextTick();
  const container = detailContentRef.value;
  if (!container) {
    tocItems.value = [];
    return;
  }

  const headings = container.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6');
  const items: TocItem[] = [];
  headings.forEach(h => {
    const id = h.getAttribute('id') || '';
    if (!id) return;
    const level = parseInt(h.getAttribute('data-level') || h.tagName.replace('H', ''), 10) || 1;
    items.push({ id, text: h.textContent || '', level });
  });
  tocItems.value = items;

  // 启动 observer 同步高亮（仅当有标题时）
  if (items.length > 0 && container) {
    setupTocObserver(container, items);
  }
}

/**
 * 启动 IntersectionObserver 监听标题可见性
 * - root 为渲染容器，rootMargin 让"接近顶部"的标题算作活跃
 * - 取最后一个 isIntersecting 的标题作为当前章节
 */
function setupTocObserver(root: HTMLElement, items: TocItem[]) {
  tocObserver = new IntersectionObserver((entries) => {
    // 收集当前可见的标题 id
    const visibleIds: string[] = [];
    for (const entry of entries) {
      if (entry.isIntersecting) {
        visibleIds.push(entry.target.id);
      }
    }
    if (visibleIds.length > 0) {
      // 取在 tocItems 中顺序最靠前的可见标题作为当前章节
      const firstVisible = items.find(it => visibleIds.includes(it.id));
      if (firstVisible) {
        activeHeadingId.value = firstVisible.id;
      }
    }
  }, {
    root,
    // 顶部留 20px 缓冲，底部留 70% 让下一个标题提前激活
    rootMargin: '0px 0px -70% 0px',
    threshold: 0,
  });

  for (const item of items) {
    const el = root.querySelector<HTMLElement>(`#${CSS.escape(item.id)}`);
    if (el) tocObserver.observe(el);
  }
}

/** 点击 TOC 项：平滑滚动到对应标题 */
function scrollToHeading(id: string) {
  const container = detailContentRef.value;
  if (!container) return;
  const el = container.querySelector<HTMLElement>(`#${CSS.escape(id)}`);
  if (el) {
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    activeHeadingId.value = id;
  }
}

/**
 * wikilink 点击代理：处理 [[笔记名]] 渲染出的 a.wikilink 点击
 * - 从 data-title 取标题，调 findByTitle 查路径，命中则 selectNote 跳转
 * - 未命中提示"未找到笔记"
 */
async function handleDetailClick(e: MouseEvent) {
  const target = e.target as HTMLElement;
  const wikilink = target.closest('a.wikilink') as HTMLElement | null;
  if (!wikilink) return;
  e.preventDefault();
  const title = wikilink.getAttribute('data-title');
  if (!title) return;
  try {
    const res = await window.electron.vault.findByTitle(title);
    if (res.success && res.path) {
      await selectNote(res.path);
    } else {
      notify(`未找到笔记「${title}」`, 'error');
    }
  } catch (err) {
    console.error('wikilink 跳转失败:', err);
    notify('跳转失败', 'error');
  }
}

/** 监听渲染内容/模式变化，重新提取 TOC */
watch(
  [renderedContent, isEditMode, isPreview],
  () => {
    extractTocFromDom();
  },
);

/** 检查仓库状态 */
async function checkVaultStatus() {
  try {
    vaultReady.value = await window.electron.vault.isReady();
  } catch {
    vaultReady.value = false;
  }
}

/** 加载当前目录的笔记和文件夹 */
async function loadNotes() {
  isLoading.value = true;
  try {
    // 加载当前目录下的笔记
    const notesRes = await window.electron.vault.listNotes(currentFolder.value || undefined, true);
    if (notesRes.success) {
      notes.value = notesRes.notes || [];
    }
    // 加载文件夹列表并过滤为当前目录的直属子文件夹
    const foldersRes = await window.electron.vault.listFolders();
    if (foldersRes.success) {
      const allFolders: string[] = foldersRes.folders || [];
      if (currentFolder.value) {
        const prefix = currentFolder.value + '/';
        folders.value = allFolders
          .filter(f => f.startsWith(prefix))
          .map(f => f.slice(prefix.length))
          .filter(f => !f.includes('/'));
      } else {
        folders.value = allFolders.filter(f => !f.includes('/'));
      }
    }
  } catch (err) {
    console.error('加载笔记列表失败:', err);
  } finally {
    isLoading.value = false;
  }
}

/** 导航到子文件夹 */
async function navigateFolder(folder: string) {
  currentFolder.value = folder;
  searchQuery.value = '';
  await loadNotes();
}

/** 面包屑路径段 */
const breadcrumbSegments = computed(() => {
  if (!currentFolder.value) return [];
  return currentFolder.value.split('/').filter(Boolean);
});

/** 导航到面包屑指定层级 */
async function navigateBreadcrumb(index: number) {
  if (index < 0) {
    currentFolder.value = '';
  } else {
    currentFolder.value = breadcrumbSegments.value.slice(0, index + 1).join('/');
  }
  searchQuery.value = '';
  await loadNotes();
}

/** 搜索笔记 */
async function searchNotes() {
  if (!searchQuery.value.trim()) {
    await loadNotes();
    return;
  }
  isLoading.value = true;
  try {
    const res = await window.electron.vault.search(searchQuery.value);
    if (res.success) {
      notes.value = (res.results || []).map((r: any) => ({
        title: r.title,
        path: r.path,
        wordCount: 0,
        modifiedAt: '',
        // 保留 FlexSearch 返回的正文预览，用于卡片高亮展示
        preview: r.preview || '',
      }));
      // 搜索时清空文件夹（搜索是全局的）
      folders.value = [];
    }
  } catch (err) {
    console.error('搜索失败:', err);
  } finally {
    isLoading.value = false;
  }
}

/** 转义 HTML 特殊字符，防止 XSS（preview 内容来自笔记正文，不可直接 v-html） */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * 生成高亮预览 HTML：先转义 preview，再把匹配 query 的部分用 <mark> 包裹
 * - 大小写不敏感匹配
 * - query 中的正则元字符会被转义，避免正则注入
 */
function highlightPreview(preview: string): string {
  const escaped = escapeHtml(preview);
  const query = searchQuery.value.trim();
  if (!query) return escaped;
  // 转义 query 中的正则元字符
  const escapedQuery = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  try {
    return escaped.replace(new RegExp(escapedQuery, 'gi'), (m) => `<mark>${m}</mark>`);
  } catch {
    // 正则构造失败时回退为纯转义文本
    return escaped;
  }
}

/** 选中笔记查看内容 */
async function selectNote(notePath: string) {
  selectedNotePath.value = notePath;
  isEditMode.value = false;
  isPreview.value = false;
  try {
    const res = await window.electron.vault.readNote(notePath);
    if (res.success && res.data) {
      selectedNoteContent.value = res.data.content;
      selectedNoteTitle.value = res.data.title;
      selectedNoteModifiedAt.value = res.data.modifiedAt;
    } else {
      // 读取失败：回退到列表视图，避免停留在空白详情页
      console.warn('读取笔记失败:', res.error);
      selectedNotePath.value = null;
      selectedNoteContent.value = '';
      selectedNoteTitle.value = '';
    }
  } catch (err) {
    // 异常时同样回退到列表视图
    console.error('读取笔记失败:', err);
    selectedNotePath.value = null;
    selectedNoteContent.value = '';
    selectedNoteTitle.value = '';
  }
}

/** 切换编辑/预览模式 */
function toggleEditMode() {
  if (isEditMode.value && !isPreview.value) {
    // 编辑中点击"预览"：在编辑模式下预览未保存内容
    isPreview.value = true;
  } else if (isEditMode.value && isPreview.value) {
    // 预览中点击"编辑"：回到编辑器
    isPreview.value = false;
  } else {
    // 浏览模式进入编辑模式
    editContent.value = selectedNoteContent.value;
    isEditMode.value = true;
    isPreview.value = false;
  }
}

/** 保存编辑内容 */
/**
 * 应用内保存操作的防误判标记
 * - saveEdit 保存后记录路径+时间戳
 * - onChanged 收到 change 事件时，若是自己刚保存的（2 秒内），忽略
 *   （vault-watcher 会监听到应用内自身的写文件操作，需过滤）
 */
let lastSelfSavePath = '';
let lastSelfSaveTime = 0;
const SELF_SAVE_IGNORE_WINDOW = 2000; // 2 秒窗口

async function saveEdit() {
  if (!selectedNotePath.value) return;
  isSaving.value = true;
  try {
    const res = await window.electron.vault.saveNote(selectedNotePath.value, editContent.value);
    if (res.success) {
      selectedNoteContent.value = editContent.value;
      isEditMode.value = false;
      isPreview.value = false;
      // 记录本次保存，供 onChanged 过滤自身触发的 change 事件
      lastSelfSavePath = selectedNotePath.value;
      lastSelfSaveTime = Date.now();
    } else {
      console.error('保存失败:', res.error);
    }
  } catch (err) {
    console.error('保存出错:', err);
  } finally {
    isSaving.value = false;
  }
}

/** 插入 Markdown 语法到编辑器光标位置 */
function insertMarkdown(type: string) {
  const textarea = editorTextarea.value;
  if (!textarea) return;

  const start = textarea.selectionStart;
  const end = textarea.selectionEnd;
  const text = editContent.value;
  const selected = text.substring(start, end);

  // 各类型对应的包裹语法
  // 注意：image 不在此表中，由 insertImageFromVault 异步处理
  const wrapMap: Record<string, [string, string]> = {
    heading: ['## ', ''],
    bold: ['**', '**'],
    italic: ['*', '*'],
    strikethrough: ['~~', '~~'],
    link: ['[', '](url)'],
    code: ['`', '`'],
    codeblock: ['```\n', '\n```'],
    ul: ['- ', ''],
    ol: ['1. ', ''],
    quote: ['> ', ''],
    hr: ['\n---\n', ''],
  };

  // 图片走异步选图流程，不复用同步插入逻辑
  if (type === 'image') {
    insertImageFromVault();
    return;
  }

  const [prefix, suffix] = wrapMap[type] || ['', ''];
  const replacement = `${prefix}${selected || '文本'}${suffix}`;
  editContent.value = text.substring(0, start) + replacement + text.substring(end);

  // 恢复光标位置
  requestAnimationFrame(() => {
    textarea.focus();
    const cursorPos = start + prefix.length + (selected ? selected.length : 2);
    textarea.setSelectionRange(cursorPos, cursorPos);
  });
}

/**
 * 从本地选择图片并插入到编辑器
 * - 调用 vault:select-and-insert-image：弹出选图对话框 + 压缩复制到 attachments
 * - 成功后在光标位置插入 ![](attachments/xxx.png) 语法
 * - 失败时用通知提示，不阻塞编辑器
 */
async function insertImageFromVault() {
  const textarea = editorTextarea.value;
  if (!textarea) return;

  try {
    const res = await window.electron.vault.selectAndInsertImage();
    if (!res.success) {
      // 用户取消选择时不弹错误通知（canceled 标记）
      if (!res.canceled) {
        notify(res.error || '插入图片失败', 'error');
      }
      return;
    }

    // 在光标位置插入 markdown 图片语法，使用相对路径
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const text = editContent.value;
    const relPath = res.path || '';
    const alt = relPath.replace(/^.*\//, '').replace(/\.[^.]+$/, '');
    const replacement = `![${alt}](${relPath})`;
    editContent.value = text.substring(0, start) + replacement + text.substring(end);

    // 恢复光标到插入内容之后
    requestAnimationFrame(() => {
      textarea.focus();
      const cursorPos = start + replacement.length;
      textarea.setSelectionRange(cursorPos, cursorPos);
    });
  } catch (err: any) {
    notify('插入图片失败: ' + (err.message || err), 'error');
  }
}

/**
 * 处理编辑器粘贴事件：检测剪贴板中的图片并保存到 attachments
 * - 仅处理 image/* 类型，文本粘贴保持原生行为
 * - 多个图片项依次保存并插入
 */
async function handleEditorPaste(event: ClipboardEvent) {
  // 没有剪贴板数据时直接放行
  if (!event.clipboardData) return;

  const items = event.clipboardData.items;
  if (!items || items.length === 0) return;

  // 收集所有图片项（避免在循环中异步操作导致 clipboardData 失效）
  const imageItems: { kind: string; type: string }[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      imageItems.push({ kind: item.kind, type: item.type });
    }
  }

  // 没有图片则放行，让原生粘贴处理文本
  if (imageItems.length === 0) return;

  // 有图片时阻止默认粘贴（避免插入二进制乱码文本）
  event.preventDefault();

  const textarea = editorTextarea.value;
  if (!textarea) return;

  // 逐张保存并插入
  for (const itemMeta of imageItems) {
    // 重新从 clipboardData 取 file 对象（避免引用失效）
    let file: File | null = null;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.kind === 'file' && it.type === itemMeta.type) {
        file = it.getAsFile();
        break;
      }
    }
    if (!file) continue;

    try {
      // 读取为 base64
      const base64 = await readFileAsBase64(file);
      // 推断格式：从 mime 提取（image/png → png）
      const format = itemMeta.type.split('/')[1] || 'png';

      const res = await window.electron.vault.saveClipboardImage(base64, format);
      if (!res.success) {
        notify(res.error || '保存剪贴板图片失败', 'error');
        continue;
      }

      // 在光标位置插入
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      const text = editContent.value;
      const relPath = res.path || '';
      const alt = `clipboard-${Date.now()}`;
      const replacement = `![${alt}](${relPath})`;
      editContent.value = text.substring(0, start) + replacement + text.substring(end);

      // 同步光标位置，供下一张图片接力插入
      const newCursor = start + replacement.length;
      requestAnimationFrame(() => {
        textarea.focus();
        textarea.setSelectionRange(newCursor, newCursor);
      });
    } catch (err: any) {
      notify('粘贴图片失败: ' + (err.message || err), 'error');
    }
  }
}

/** 将 File 对象读取为不含 data: 前缀的纯 base64 字符串 */
function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== 'string') {
        reject(new Error('剪贴板图片读取失败'));
        return;
      }
      // 移除 data:image/png;base64, 前缀
      const base64 = result.split(',')[1] || '';
      resolve(base64);
    };
    reader.onerror = () => reject(reader.error || new Error('FileReader 错误'));
    reader.readAsDataURL(file);
  });
}

/** 返回列表 */
function backToList() {
  selectedNotePath.value = null;
  selectedNoteContent.value = '';
  selectedNoteTitle.value = '';
  isEditMode.value = false;
  isPreview.value = false;
}

/** 格式化时间 */
function formatDate(dateStr: string): string {
  if (!dateStr) return '';
  try {
    return new Date(dateStr).toLocaleDateString('zh-CN');
  } catch {
    return dateStr;
  }
}

onMounted(async () => {
  await checkVaultStatus();
  if (vaultReady.value) {
    await loadNotes();
  }

  // 订阅仓库文件变更事件：外部修改/删除时同步 UI
  // path 为相对 vault 根目录的路径（与 selectedNotePath 格式一致，可直接比较）
  window.electron.vault.onChanged(async ({ event, path: changedPath }) => {
    // 当前在列表视图：刷新列表即可
    if (!selectedNotePath.value) {
      await loadNotes();
      return;
    }
    // 当前打开的笔记被外部修改：弹自定义 modal 询问是否重新加载
    if (event === 'change' && changedPath === selectedNotePath.value) {
      // 过滤应用内自身保存触发的 change 事件（2 秒窗口内同路径）
      const isSelfSave = changedPath === lastSelfSavePath &&
        (Date.now() - lastSelfSaveTime) < SELF_SAVE_IGNORE_WINDOW;
      if (isSelfSave) {
        // 自身保存触发，清空标记避免后续误判
        lastSelfSavePath = '';
        lastSelfSaveTime = 0;
        return;
      }
      const ok = await showConfirm(
        '笔记已被外部修改',
        '该笔记在外部被修改，是否重新加载？未保存的本地修改将被覆盖。',
        false,
      );
      if (ok) {
        await selectNote(selectedNotePath.value);
      }
      return;
    }
    // 当前打开的笔记被外部删除：回退到列表
    if (event === 'unlink' && changedPath === selectedNotePath.value) {
      notify('笔记已被外部删除', 'error');
      backToList();
      await loadNotes();
    }
  });
});

onUnmounted(() => {
  // 清理 vault:changed 监听，防止内存泄漏与重复回调
  window.electron.vault.removeChangedListener();
  // 清理 TOC IntersectionObserver
  if (tocObserver) {
    tocObserver.disconnect();
    tocObserver = null;
  }
});

/** 监听外部传入的笔记路径，自动打开对应笔记 */
watch([() => props.pendingNotePath, vaultReady], async ([newPath, ready]) => {
  if (newPath && ready) {
    await selectNote(newPath);
    emit('note-opened');
  }
});
</script>

<template>
  <div class="note-vault-view">
    <!-- 未配置仓库提示 -->
    <div v-if="!vaultReady" class="state-block">
      <div class="empty-icon">📂</div>
      <p class="empty-title">未配置笔记仓库</p>
      <p class="empty-hint">请前往 设置 → 笔记仓库 配置本地目录</p>
    </div>

    <!-- 笔记详情视图 -->
    <div v-else-if="selectedNotePath" class="note-detail">
      <div class="detail-header">
        <div class="detail-header-top">
          <button class="btn-back" @click="backToList">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
            返回
          </button>
          <div class="detail-actions">
            <button
              class="btn-toggle-mode"
              :class="{ active: isEditMode }"
              @click="toggleEditMode"
              :title="isEditMode ? (isPreview ? '继续编辑' : '预览') : '编辑'"
            >
              <svg v-if="!isEditMode" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
              <svg v-else-if="isPreview" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
              <svg v-else width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
              {{ isEditMode ? (isPreview ? '编辑' : '预览') : '编辑' }}
            </button>
            <button v-if="isEditMode" class="btn-save" @click="saveEdit" :disabled="isSaving">
              {{ isSaving ? '保存中...' : '保存' }}
            </button>
          </div>
        </div>
        <h3 class="detail-title">{{ selectedNoteTitle }}</h3>
        <span class="detail-path">{{ selectedNotePath }}</span>
      </div>
      <div class="detail-body">
        <!-- 编辑模式（非预览） -->
        <div v-if="isEditMode && !isPreview" class="detail-editor">
          <div class="editor-toolbar">
          <button class="toolbar-btn" @click="insertMarkdown('heading')" title="标题">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 12h8m-8-6h16M4 18h16"/></svg>
          </button>
          <button class="toolbar-btn" @click="insertMarkdown('bold')" title="加粗">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M6 4h8a4 4 0 0 1 4 4 4 4 0 0 1-4 4H6z"/><path d="M6 12h9a4 4 0 0 1 4 4 4 4 0 0 1-4 4H6z"/></svg>
          </button>
          <button class="toolbar-btn" @click="insertMarkdown('italic')" title="斜体">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="19" y1="4" x2="10" y2="4"/><line x1="14" y1="20" x2="5" y2="20"/><line x1="15" y1="4" x2="9" y2="20"/></svg>
          </button>
          <button class="toolbar-btn" @click="insertMarkdown('strikethrough')" title="删除线">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M16 4H9a3 3 0 0 0-3 3v0a3 3 0 0 0 3 3h6"/><line x1="4" y1="12" x2="20" y2="12"/><path d="M15 12a3 3 0 0 1 0 6H8"/></svg>
          </button>
          <span class="toolbar-sep"></span>
          <button class="toolbar-btn" @click="insertMarkdown('link')" title="链接">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>
          </button>
          <button class="toolbar-btn" @click="insertMarkdown('image')" title="图片">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>
          </button>
          <button class="toolbar-btn" @click="insertMarkdown('code')" title="代码">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>
          </button>
          <button class="toolbar-btn" @click="insertMarkdown('codeblock')" title="代码块">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M8 10l-2 2 2 2"/><path d="M16 10l2 2-2 2"/><line x1="13" y1="8" x2="11" y2="16"/></svg>
          </button>
          <span class="toolbar-sep"></span>
          <button class="toolbar-btn" @click="insertMarkdown('ul')" title="无序列表">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><circle cx="4" cy="6" r="1" fill="currentColor"/><circle cx="4" cy="12" r="1" fill="currentColor"/><circle cx="4" cy="18" r="1" fill="currentColor"/></svg>
          </button>
          <button class="toolbar-btn" @click="insertMarkdown('ol')" title="有序列表">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="10" y1="6" x2="21" y2="6"/><line x1="10" y1="12" x2="21" y2="12"/><line x1="10" y1="18" x2="21" y2="18"/><text x="3" y="8" font-size="8" fill="currentColor" stroke="none">1</text><text x="3" y="14" font-size="8" fill="currentColor" stroke="none">2</text><text x="3" y="20" font-size="8" fill="currentColor" stroke="none">3</text></svg>
          </button>
          <button class="toolbar-btn" @click="insertMarkdown('quote')" title="引用">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 21c3 0 7-1 7-8V5c0-1.25-.756-2.017-2-2H4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2 1 0 1 0 1 1v1c0 1-1 2-2 2s-1 .008-1 1.031V21z"/><path d="M15 21c3 0 7-1 7-8V5c0-1.25-.757-2.017-2-2h-4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2h.75c0 2.25.25 4-2.75 4v3z"/></svg>
          </button>
          <button class="toolbar-btn" @click="insertMarkdown('hr')" title="分割线">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="2" y1="12" x2="22" y2="12"/></svg>
          </button>
        </div>
        <textarea
          ref="editorTextarea"
          v-model="editContent"
          class="editor-textarea"
          placeholder="编辑笔记内容..."
          @paste="handleEditorPaste"
        ></textarea>
        </div>
        <!-- 浏览/预览模式 -->
        <div v-else class="detail-content markdown-body" :class="{ 'preview-mode': isEditMode && isPreview }" ref="detailContentRef" v-html="renderedContent" @click="handleDetailClick">
        </div>
        <!-- TOC 目录大纲侧边栏（仅浏览/预览模式且标题数 ≥ 2 时显示） -->
        <aside v-if="showToc" class="toc-sidebar">
          <div class="toc-header">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>
            大纲
          </div>
          <ul class="toc-list">
            <li
              v-for="item in tocItems"
              :key="item.id"
              :class="['toc-item', `toc-level-${item.level}`, { active: activeHeadingId === item.id }]"
              :title="item.text"
              @click="scrollToHeading(item.id)"
            >{{ item.text }}</li>
          </ul>
        </aside>
      </div>
      <!-- 预览模式提示条 -->
      <div v-if="isEditMode && isPreview" class="preview-hint">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
        预览模式 · 未保存
      </div>
    </div>

    <!-- 笔记列表视图 -->
    <div v-else class="note-list-view">
      <!-- 顶部栏 -->
      <header class="vault-topbar">
        <div class="vault-brand">
          <span class="brand-label">NOTE VAULT</span>
          <h2>笔记仓库</h2>
        </div>
        <div class="topbar-actions">
          <button class="btn-action" @click="handleCreateFolder" title="新建文件夹">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/><line x1="12" y1="11" x2="12" y2="17"/><line x1="9" y1="14" x2="15" y2="14"/></svg>
          </button>
          <button class="btn-action" @click="handleCreateNote" title="新建笔记">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
          </button>
          <div class="search-box">
            <span class="search-icon">⌘</span>
            <input
              v-model="searchQuery"
              type="text"
              placeholder="搜索笔记..."
              class="search-input"
              @keydown.enter="searchNotes"
            />
          </div>
        </div>
      </header>

      <!-- 面包屑导航 + 统计 -->
      <div class="filter-bar">
        <div class="breadcrumb">
          <button class="breadcrumb-chip" :class="{ active: !currentFolder }" @click="navigateBreadcrumb(-1)">根目录</button>
          <template v-for="(seg, idx) in breadcrumbSegments" :key="idx + '-' + seg">
            <span class="breadcrumb-sep">/</span>
            <button class="breadcrumb-chip" :class="{ active: idx === breadcrumbSegments.length - 1 }" @click="navigateBreadcrumb(idx)">{{ seg }}</button>
          </template>
        </div>
        <span class="note-count">{{ notes.length }} 篇笔记</span>
      </div>

      <!-- 内容区 -->
      <main class="vault-content">
        <!-- 加载状态 -->
        <div v-if="isLoading" class="state-block">
          <div class="loading-spinner"></div>
          <p>加载中...</p>
        </div>

        <!-- 空状态 -->
        <div v-else-if="notes.length === 0 && folders.length === 0" class="state-block">
          <div class="empty-icon">📝</div>
          <p class="empty-title">暂无笔记</p>
          <p class="empty-hint">在仓库目录中添加 .md 文件即可自动识别</p>
        </div>

        <!-- 卡片网格 -->
        <div v-else class="note-grid">
          <!-- 文件夹卡片 -->
          <div
            v-for="folder in folders"
            :key="'f-' + folder"
            class="note-card folder-card"
            @click="navigateFolder(currentFolder ? currentFolder + '/' + folder : folder)"
            @contextmenu="onContextMenu($event, 'folder', folder, currentFolder ? currentFolder + '/' + folder : folder)"
          >
            <div class="card-top">
              <span class="card-tag">📁 文件夹</span>
            </div>
            <h3 class="card-title">{{ folder }}</h3>
          </div>
          <!-- 笔记卡片 -->
          <div
            v-for="note in notes"
            :key="note.path"
            class="note-card"
            @click="selectNote(note.path)"
            @contextmenu="onContextMenu($event, 'note', note.title, note.path)"
          >
            <div class="card-top">
              <span class="card-tag">📄 笔记</span>
              <span class="card-time">{{ formatDate(note.modifiedAt) }}</span>
            </div>
            <h3 class="card-title">{{ note.title }}</h3>
            <!-- 搜索结果正文预览：高亮匹配关键词，限制两行省略 -->
            <p
              v-if="note.preview"
              class="card-preview"
              v-html="highlightPreview(note.preview)"
            ></p>
            <div class="card-footer">
              <span v-if="note.wordCount" class="card-meta">{{ note.wordCount }} 字</span>
              <span class="card-path">{{ note.path }}</span>
            </div>
          </div>
        </div>
      </main>
    </div>

    <!-- 右键菜单 -->
    <Teleport to="body">
      <div v-if="contextMenu" class="context-overlay" @click="closeContextMenu" @contextmenu.prevent="closeContextMenu">
        <div class="context-menu" :style="{ left: contextMenu.x + 'px', top: contextMenu.y + 'px' }">
          <template v-if="contextMenu.type === 'folder'">
            <button class="ctx-item" @click="handleRenameFolder">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
              重命名
            </button>
            <button class="ctx-item ctx-danger" @click="handleDeleteFolder">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
              删除文件夹
            </button>
          </template>
          <template v-if="contextMenu.type === 'note'">
            <button class="ctx-item" @click="handleRenameNote">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
              重命名
            </button>
            <button class="ctx-item ctx-danger" @click="handleDeleteNote">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
              删除笔记
            </button>
          </template>
        </div>
      </div>
    </Teleport>

    <!-- 确认弹窗 -->
    <Teleport to="body">
      <div v-if="confirmVisible" class="modal-overlay" @click.self="onConfirmCancel">
        <div class="modal-dialog" ref="confirmModalRef" v-bind="confirmModalAttrs">
          <h4 class="modal-title">{{ confirmTitle }}</h4>
          <p class="modal-message">{{ confirmMessage }}</p>
          <div class="modal-actions">
            <button class="btn-modal btn-cancel" @click="onConfirmCancel">取消</button>
            <button class="btn-modal" :class="confirmDanger ? 'btn-danger' : 'btn-primary'" @click="onConfirmOk">确定</button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- 输入对话框 -->
    <Teleport to="body">
      <div v-if="inputVisible" class="modal-overlay" @click.self="onInputCancel">
        <div class="modal-dialog" ref="inputModalRef" v-bind="inputModalAttrs">
          <h4 class="modal-title">{{ inputTitle }}</h4>
          <input
            v-model="inputValue"
            class="modal-input"
            :placeholder="inputPlaceholder"
            @keydown.enter="onInputOk"
            autofocus
          />
          <div class="modal-actions">
            <button class="btn-modal btn-cancel" @click="onInputCancel">取消</button>
            <button class="btn-modal btn-primary" @click="onInputOk">确定</button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- Toast 通知 -->
    <Teleport to="body">
      <Transition name="toast-fade">
        <div v-if="showToast" class="toast" :class="toastType">{{ toastMessage }}</div>
      </Transition>
    </Teleport>
  </div>
</template>

<style scoped>
/* ========== 布局 ========== */
.note-vault-view {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding-top: 48px;
}

/* ========== 顶部栏 ========== */
.vault-topbar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 18px 24px;
  border-bottom: 1px solid var(--line);
}

.vault-brand {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.brand-label {
  font-size: var(--fs-xs);
  letter-spacing: 1.5px;
  text-transform: uppercase;
  color: var(--muted);
}

.vault-brand h2 {
  font-size: var(--fs-xl);
  font-weight: 500;
  color: var(--text);
}

.topbar-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

/* ========== 搜索框 ========== */
.search-box {
  display: flex;
  align-items: center;
  height: 38px;
  padding: 0 14px;
  border-radius: var(--radius-lg);
  background: var(--input-bg);
  border: 1px solid var(--input-border);
  gap: 8px;
  width: 220px;
}

.search-icon {
  color: var(--muted);
  font-size: var(--fs-base);
  flex-shrink: 0;
}

.search-input {
  flex: 1;
  background: transparent;
  border: none;
  outline: none;
  color: var(--text);
  font-size: var(--fs-base);
  font-family: inherit;
  min-width: 0;
}

.search-input::placeholder {
  color: var(--muted);
}

/* ========== 筛选栏（面包屑+统计） ========== */
.filter-bar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 24px;
  border-bottom: 1px solid var(--line);
}

.breadcrumb {
  display: flex;
  align-items: center;
  gap: 4px;
  overflow-x: auto;
  white-space: nowrap;
}

.breadcrumb-chip {
  height: 28px;
  padding: 0 12px;
  border-radius: var(--radius-full);
  border: 1px solid transparent;
  background: var(--chip-bg);
  color: var(--muted);
  font-size: var(--fs-sm);
  font-family: inherit;
  cursor: pointer;
  transition: all 0.2s ease;
}

.breadcrumb-chip.active {
  background: var(--hover-bg);
  border-color: var(--line);
  color: var(--text);
}

.breadcrumb-chip:hover:not(.active) {
  color: var(--muted);
}

.breadcrumb-sep {
  color: var(--muted);
  font-size: var(--fs-sm);
}

.note-count {
  font-size: var(--fs-sm);
  color: var(--muted);
}

/* ========== 内容区 ========== */
.vault-content {
  flex: 1;
  overflow-y: auto;
  padding: 20px 24px 100px;
}

/* ========== 状态提示 ========== */
.state-block {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 60px 0;
  color: var(--muted);
  gap: 12px;
}

.empty-icon {
  font-size: var(--fs-3xl);
  opacity: 0.6;
}

.empty-title {
  font-size: var(--fs-md);
  color: var(--muted);
}

.empty-hint {
  font-size: var(--fs-base);
}

.loading-spinner {
  width: 24px;
  height: 24px;
  border: 2px solid var(--line);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

/* ========== 卡片网格 ========== */
.note-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  gap: 16px;
}

/* ========== 卡片 ========== */
.note-card {
  background: var(--card-bg);
  border: 1px solid var(--card-border);
  border-radius: var(--radius-xl);
  padding: 18px;
  min-height: 140px;
  display: flex;
  flex-direction: column;
  cursor: pointer;
  transition: all 0.25s ease;
  position: relative;
}

.note-card:hover {
  transform: translateY(-2px);
  background: var(--hover-bg);
  border-color: var(--line);
}

.card-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 14px;
}

.card-tag {
  height: 24px;
  padding: 0 10px;
  border-radius: var(--radius-full);
  background: var(--chip-bg);
  font-size: var(--fs-sm);
  display: flex;
  align-items: center;
  color: var(--muted);
  letter-spacing: 0.3px;
}

.card-time {
  font-size: var(--fs-sm);
  color: var(--muted);
}

.card-title {
  font-size: var(--fs-lg);
  font-weight: 500;
  line-height: 1.4;
  color: var(--text);
  margin-bottom: 10px;
  word-break: break-word;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 搜索结果正文预览：两行省略，匹配关键词用 <mark> 高亮 */
.card-preview {
  margin: -4px 0 10px;
  font-size: var(--fs-sm);
  color: var(--muted);
  line-height: 1.5;
  word-break: break-word;
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}
.card-preview :deep(mark) {
  background: var(--chip-bg);
  color: var(--text);
  padding: 0 2px;
  border-radius: 2px;
  font-weight: 600;
}

.card-footer {
  margin-top: auto;
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.card-meta {
  font-size: var(--fs-sm);
  color: var(--muted);
}

.card-path {
  font-size: var(--fs-sm);
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 60%;
}

/* ========== 文件夹卡片特殊样式 ========== */
.folder-card .card-tag {
  background: rgba(214, 208, 196, 0.08);
  color: var(--accent);
}

:root[data-theme="light"] .folder-card .card-tag {
  background: rgba(140, 123, 103, 0.1);
}

/* ========== 笔记列表视图 ========== */
.note-list-view {
  display: flex;
  flex-direction: column;
  flex: 1;
  overflow: hidden;
}

/* ========== 笔记详情 ========== */
.note-detail {
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: hidden;
}

.detail-header {
  padding: 0 24px 12px;
  flex-shrink: 0;
  border-bottom: 1px solid var(--line);
}

/* 正文 + TOC 横向布局容器 */
.detail-body {
  flex: 1;
  display: flex;
  overflow: hidden;
  min-height: 0;
}

.detail-header-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}

.detail-actions {
  display: flex;
  gap: 6px;
  align-items: center;
}

.btn-back {
  background: none;
  border: none;
  color: var(--accent);
  font-size: var(--fs-base);
  cursor: pointer;
  padding: 4px 0;
  display: flex;
  align-items: center;
  gap: 4px;
  transition: opacity 0.2s ease;
}

.btn-back:hover {
  opacity: 0.8;
}

.btn-toggle-mode {
  background: var(--chip-bg);
  border: 1px solid var(--line);
  color: var(--muted);
  font-size: var(--fs-sm);
  cursor: pointer;
  padding: 4px 10px;
  border-radius: var(--radius-full);
  display: flex;
  align-items: center;
  gap: 4px;
  transition: all 0.2s ease;
  font-family: inherit;
}

.btn-toggle-mode:hover {
  border-color: var(--accent);
  color: var(--accent);
}

.btn-toggle-mode.active {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--bg);
}

.btn-save {
  height: 30px;
  padding: 0 16px;
  border-radius: var(--radius-full);
  border: none;
  background: var(--accent);
  color: var(--bg);
  font-size: var(--fs-sm);
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  transition: opacity 0.2s ease;
}

.btn-save:hover {
  opacity: 0.88;
}

.btn-save:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.detail-title {
  margin: 0 0 4px;
  font-size: var(--fs-lg);
  font-weight: 500;
  color: var(--text);
}

.detail-path {
  font-size: var(--fs-sm);
  color: var(--muted);
}

/* ========== 编辑器 ========== */
.detail-editor {
  flex: 1;
  overflow: hidden;
  padding: 16px 24px;
  display: flex;
  flex-direction: column;
}

.editor-toolbar {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 6px 8px;
  background: var(--chip-bg);
  border: 1px solid var(--line);
  border-radius: 14px 14px 0 0;
  flex-shrink: 0;
  flex-wrap: wrap;
}

.toolbar-btn {
  background: none;
  border: none;
  color: var(--muted);
  cursor: pointer;
  padding: 4px 6px;
  border-radius: var(--radius-md);
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all 0.2s ease;
}

.toolbar-btn:hover {
  background: var(--hover-bg);
  color: var(--accent);
}

.toolbar-sep {
  width: 1px;
  height: 16px;
  background: var(--line);
  margin: 0 4px;
}

.editor-textarea {
  width: 100%;
  flex: 1;
  border: 1px solid var(--line);
  border-top: none;
  border-radius: 0 0 14px 14px;
  background: var(--input-bg);
  color: var(--text);
  font-size: var(--fs-md);
  font-family: 'Consolas', 'Monaco', 'Courier New', monospace;
  line-height: 1.6;
  padding: 12px;
  resize: none;
  outline: none;
  box-sizing: border-box;
  transition: border-color 0.2s ease;
}

.editor-textarea:focus {
  border-color: var(--accent);
}

.detail-content {
  flex: 1;
  overflow-y: auto;
  padding: 16px 24px;
  min-width: 0; /* 允许收缩，让 TOC 侧边栏有空间 */
}

/* ========== TOC 目录大纲 ========== */
.toc-sidebar {
  width: 220px;
  flex-shrink: 0;
  overflow-y: auto;
  padding: 16px 12px 16px 16px;
  border-left: 1px solid var(--line);
  background: var(--bg);
}
.toc-header {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--fs-xs);
  color: var(--muted);
  text-transform: uppercase;
  letter-spacing: 0.05em;
  padding-bottom: 10px;
  margin-bottom: 6px;
  border-bottom: 1px solid var(--line);
  font-weight: 600;
}
.toc-list {
  list-style: none;
  margin: 0;
  padding: 0;
}
.toc-item {
  padding: 5px 8px;
  font-size: var(--fs-xs);
  line-height: 1.4;
  color: var(--muted);
  cursor: pointer;
  border-radius: var(--radius-sm);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transition: background 0.15s, color 0.15s;
}
.toc-item:hover {
  background: var(--input-bg);
  color: var(--text);
}
/* 当前章节高亮 */
.toc-item.active {
  background: var(--chip-bg);
  color: var(--accent);
  font-weight: 600;
}
/* 按标题层级缩进 */
.toc-level-1 { padding-left: 8px; }
.toc-level-2 { padding-left: 18px; }
.toc-level-3 { padding-left: 28px; }
.toc-level-4 { padding-left: 38px; }
.toc-level-5 { padding-left: 48px; }
.toc-level-6 { padding-left: 58px; }

/* ========== Markdown 渲染样式 ========== */
.detail-content :deep(h1) { font-size: var(--fs-xl); margin: 16px 0 8px; border-bottom: 1px solid var(--line); padding-bottom: 6px; }
.detail-content :deep(h2) { font-size: var(--fs-xl); margin: 14px 0 6px; }
.detail-content :deep(h3) { font-size: var(--fs-lg); margin: 12px 0 4px; }
.detail-content :deep(h4) { font-size: var(--fs-md); margin: 10px 0 4px; }
.detail-content :deep(p) { margin: 8px 0; line-height: 1.7; font-size: var(--fs-md); color: var(--muted); }
.detail-content :deep(ul), .detail-content :deep(ol) { padding-left: 20px; margin: 8px 0; }
.detail-content :deep(li) { margin: 4px 0; font-size: var(--fs-md); color: var(--muted); line-height: 1.6; }
.detail-content :deep(code) {
  background: var(--hover-bg);
  padding: 2px 6px;
  border-radius: var(--radius-md);
  font-size: var(--fs-base);
  font-family: 'Consolas', 'Monaco', monospace;
}
.detail-content :deep(pre) {
  background: var(--input-bg);
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  padding: 12px;
  overflow-x: auto;
  margin: 12px 0;
}
.detail-content :deep(pre code) {
  background: none;
  padding: 0;
  font-size: var(--fs-base);
  line-height: 1.5;
}
/* highlight.js 代码块：用主题自带的深色背景覆盖默认 pre 浅色样式 */
.detail-content :deep(pre.hljs) {
  background: #0d1117;
  border: none;
  color: #c9d1d9;
}
.detail-content :deep(pre.hljs code) {
  color: inherit;
}
/* 代码块配色策略（2026-09 与 ChatWindow 统一）：两主题均保持黑底 github-dark，
   浅色界面 + 深色代码块形成层次对比；不再做浅色主题的浅底覆盖 */
/* 黑底代码块的滚动条与选区适配（同 ChatWindow）：
   浅色主题全局滚动条 thumb 为黑色透明、全局 ::selection 文字为深色（var(--text)），
   在黑底上均不可见/不可读，需在代码块内定向覆盖 */
.detail-content :deep(pre.hljs::-webkit-scrollbar-thumb) {
  background: rgba(255, 255, 255, 0.25);
  border-radius: var(--radius-xs);
}

.detail-content :deep(pre.hljs::-webkit-scrollbar-thumb:hover) {
  background: rgba(255, 255, 255, 0.4);
}

.detail-content :deep(pre.hljs ::selection) {
  background: rgba(214, 208, 196, 0.45);
  color: #f3f4f6;
}

.detail-content :deep(blockquote) {
  border-left: 3px solid var(--accent);
  margin: 12px 0;
  padding: 8px 16px;
  color: var(--muted);
  background: var(--hover-bg);
  border-radius: 0 8px 8px 0;
}
.detail-content :deep(table) {
  border-collapse: collapse;
  width: 100%;
  margin: 12px 0;
  font-size: var(--fs-base);
}
.detail-content :deep(th), .detail-content :deep(td) {
  border: 1px solid var(--line);
  padding: 8px 12px;
  text-align: left;
}
.detail-content :deep(th) {
  background: var(--hover-bg);
  font-weight: 600;
}
.detail-content :deep(a) {
  color: var(--accent);
  text-decoration: none;
}
.detail-content :deep(a:hover) {
  text-decoration: underline;
}
/* wikilink 双链：虚线下划线区分普通链接，鼠标悬停实线 */
.detail-content :deep(a.wikilink) {
  color: var(--accent);
  text-decoration: underline;
  text-decoration-style: dashed;
  cursor: pointer;
}
.detail-content :deep(a.wikilink:hover) {
  text-decoration-style: solid;
}
.detail-content :deep(img) {
  max-width: 100%;
  border-radius: var(--radius-md);
}
.detail-content :deep(hr) {
  border: none;
  border-top: 1px solid var(--line);
  margin: 16px 0;
}

/* ========== 顶部操作按钮 ========== */
.btn-action {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--input-border);
  background: var(--input-bg);
  color: var(--muted);
  cursor: pointer;
  transition: all 0.2s ease;
}

.btn-action:hover {
  color: var(--text);
  background: var(--hover-bg);
  border-color: var(--line);
}

/* ========== 预览模式提示 ========== */
.preview-hint {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 8px 0;
  font-size: var(--fs-sm);
  color: var(--warning);
  border-top: 1px solid var(--line);
  flex-shrink: 0;
}

/* ========== 右键菜单 ========== */
.context-overlay {
  position: fixed;
  inset: 0;
  z-index: var(--z-max);
}

.context-menu {
  position: fixed;
  min-width: 160px;
  padding: 6px;
  border-radius: var(--radius-lg);
  background: var(--modal-bg);
  border: 1px solid var(--line);
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.25);
  z-index: var(--z-max);
}

.ctx-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 8px 12px;
  border: none;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--text);
  font-size: var(--fs-base);
  font-family: inherit;
  cursor: pointer;
  transition: background 0.15s;
}

.ctx-item:hover {
  background: var(--hover-bg);
}

.ctx-item.ctx-danger {
  color: var(--error);
}

.ctx-item.ctx-danger:hover {
  background: rgba(232, 120, 120, 0.1);
}

/* ========== 弹窗通用 ========== */
.modal-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.45);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: var(--z-max);
}

.modal-dialog {
  width: 360px;
  max-width: 90vw;
  padding: 24px;
  border-radius: var(--radius-xl);
  background: var(--modal-bg);
  border: 1px solid var(--line);
  box-shadow: 0 16px 48px rgba(0, 0, 0, 0.3);
}

.modal-title {
  font-size: var(--fs-lg);
  font-weight: 600;
  color: var(--text);
  margin-bottom: 10px;
}

.modal-message {
  font-size: var(--fs-base);
  color: var(--muted);
  line-height: 1.6;
  margin-bottom: 20px;
}

.modal-input {
  width: 100%;
  height: 40px;
  padding: 0 14px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--input-border);
  background: var(--input-bg);
  color: var(--text);
  font-size: var(--fs-md);
  font-family: inherit;
  outline: none;
  margin-bottom: 20px;
  transition: border-color 0.2s;
}

.modal-input:focus {
  border-color: var(--accent);
}

.modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
}

.btn-modal {
  padding: 8px 20px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--line);
  font-size: var(--fs-base);
  font-family: inherit;
  cursor: pointer;
  transition: all 0.2s;
}

.btn-cancel {
  background: var(--input-bg);
  color: var(--muted);
}

.btn-cancel:hover {
  background: var(--hover-bg);
  color: var(--text);
}

.btn-primary {
  background: var(--accent);
  color: var(--bg);
  border-color: var(--accent);
  font-weight: 500;
}

.btn-primary:hover {
  opacity: 0.85;
}

.btn-danger {
  background: var(--error);
  color: #fff;
  border-color: var(--error);
  font-weight: 500;
}

.btn-danger:hover {
  opacity: 0.85;
}

/* ========== Toast 通知 ========== */
.toast {
  position: fixed;
  bottom: 30px;
  left: 50%;
  transform: translateX(-50%);
  background: var(--toast-bg);
  border: 1px solid var(--line);
  padding: 12px 22px;
  border-radius: var(--radius-lg);
  color: var(--text);
  z-index: var(--z-max);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.2);
  font-size: var(--fs-base);
}

.toast.success {
  border-left: 3px solid var(--success);
}

.toast.error {
  border-left: 3px solid var(--error);
}

.toast-fade-enter-active,
.toast-fade-leave-active {
  transition: opacity 0.3s ease, transform 0.3s ease;
}

.toast-fade-enter-from {
  opacity: 0;
  transform: translate(-50%, 12px);
}

.toast-fade-leave-to {
  opacity: 0;
  transform: translate(-50%, -8px);
}
</style>
