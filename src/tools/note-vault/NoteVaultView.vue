<script setup lang="ts">
import { ref, shallowRef, onMounted, onUnmounted, computed, watch, nextTick } from 'vue';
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
/** 列表每批渲染的笔记数量：大仓库分批渲染，避免一次性渲染数百张卡片导致卡顿 */
const PAGE_SIZE = 60;
const visibleNoteCount = ref(PAGE_SIZE);
/** 当前实际渲染的笔记（分页切片） */
const displayedNotes = computed(() => notes.value.slice(0, visibleNoteCount.value));
/** 尚未渲染的笔记数量（用于“加载更多”按钮文案与显隐） */
const hiddenNoteCount = computed(() => Math.max(0, notes.value.length - visibleNoteCount.value));
const currentFolder = ref('');
const searchQuery = ref('');
/** 是否处于搜索结果态（用于切换筛选栏展示、空状态文案与结果计数） */
const isSearchActive = ref(false);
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
/**
 * 当前笔记的 YAML frontmatter（只读展示 + 保存时原样回传，防止编辑保存丢失元数据）
 * 注意：必须用 shallowRef，不能用 ref——ref 会把对象转成响应式 Proxy，
 * Proxy 无法通过 IPC 的结构化克隆（会报 "An object could not be cloned"）
 */
const selectedNoteFrontmatter = shallowRef<Record<string, any>>({});
/** 属性区是否展开 */
const showFrontmatter = ref(false);

/** 当前编辑内容是否与已保存内容不同（用于离开前二次确认） */
const isDirty = computed(() => isEditMode.value && editContent.value !== selectedNoteContent.value);

/** frontmatter 标签：兼容数组与逗号分隔字符串，供详情页标签胶囊展示 */
const noteTags = computed(() => {
  const tags = (selectedNoteFrontmatter.value || {}).tags;
  if (Array.isArray(tags)) {
    return tags.map(t => String(t).trim()).filter(Boolean);
  }
  if (typeof tags === 'string') {
    return tags.split(',').map(t => t.trim()).filter(Boolean);
  }
  return [] as string[];
});

/** frontmatter 属性条目：过滤空值，数组/对象转为可读文本 */
const frontmatterEntries = computed(() => {
  const fm = selectedNoteFrontmatter.value || {};
  return Object.entries(fm)
    .filter(([, value]) => value !== null && value !== undefined && value !== '')
    .map(([key, value]) => ({
      key,
      display: Array.isArray(value)
        ? value.join(', ')
        : (typeof value === 'object' ? JSON.stringify(value) : String(value)),
    }));
});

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
/** 右键菜单 DOM 引用：用于测量尺寸并收敛到视口内 */
const contextMenuRef = ref<HTMLElement | null>(null);

async function onContextMenu(e: MouseEvent, type: 'folder' | 'note', name: string, itemPath: string) {
  e.preventDefault();
  e.stopPropagation();
  // 先按点击位置渲染，再测量真实尺寸后收敛，避免靠近窗口右下角时溢出屏幕
  contextMenu.value = { x: e.clientX, y: e.clientY, type, name, path: itemPath };
  await nextTick();
  const el = contextMenuRef.value;
  if (!el || !contextMenu.value) return;
  const margin = 8;
  const maxX = window.innerWidth - el.offsetWidth - margin;
  const maxY = window.innerHeight - el.offsetHeight - margin;
  contextMenu.value = {
    ...contextMenu.value,
    x: Math.max(margin, Math.min(contextMenu.value.x, maxX)),
    y: Math.max(margin, Math.min(contextMenu.value.y, maxY)),
  };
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
    // 如果当前正在查看该笔记，返回列表（文件已删除，无需未保存确认）
    if (selectedNotePath.value === path) {
      resetDetail();
    }
    await loadNotes();
  } else {
    notify(res.error || '删除失败', 'error');
  }
}

/** 渲染后的 Markdown HTML（仅浏览/预览模式渲染；编辑态展示纯文本编辑器，无需渲染） */
const renderedContent = computed(() => {
  const source = isEditMode.value
    ? (isPreview.value ? editContent.value : '') // 编辑态未预览时无需渲染
    : selectedNoteContent.value;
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
    // 编辑态没有渲染容器（v-html 内容为空），跳过 TOC 提取避免无效查询
    if (isEditMode.value && !isPreview.value) return;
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
  // 重新加载/切换目录时重置分页，回到首批
  visibleNoteCount.value = PAGE_SIZE;
  // 加载目录列表即退出搜索态
  isSearchActive.value = false;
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
  const keyword = searchQuery.value.trim();
  if (!keyword) {
    // 清空关键词后直接恢复目录列表
    await loadNotes();
    return;
  }
  isLoading.value = true;
  isSearchActive.value = true;
  // 新搜索从第一批开始渲染
  visibleNoteCount.value = PAGE_SIZE;
  try {
    const res = await window.electron.vault.search(keyword);
    if (res.success) {
      notes.value = (res.results || []).map((r: any) => ({
        title: r.title,
        path: r.path,
        // 后端已返回真实字数/修改时间，不再硬置空值
        wordCount: r.wordCount ?? 0,
        modifiedAt: r.modifiedAt || '',
        // 保留 FlexSearch 返回的正文预览，用于卡片高亮展示
        preview: r.preview || '',
      }));
      // 搜索时清空文件夹（搜索是全局的）
      folders.value = [];
    } else {
      notify(res.error || '搜索失败', 'error');
      isSearchActive.value = false;
    }
  } catch (err: any) {
    console.error('搜索失败:', err);
    notify('搜索失败: ' + (err?.message || err), 'error');
    isSearchActive.value = false;
  } finally {
    isLoading.value = false;
  }
}

/** 清除搜索并返回当前目录列表 */
async function clearSearch() {
  searchQuery.value = '';
  await loadNotes();
}

/** 追加渲染下一批笔记卡片 */
function loadMoreNotes() {
  visibleNoteCount.value += PAGE_SIZE;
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
  // 切换到另一篇笔记前，先确认是否放弃未保存的修改（同一篇重新加载不提示）
  if (selectedNotePath.value && selectedNotePath.value !== notePath) {
    if (!(await confirmDiscardIfDirty())) return;
  }
  selectedNotePath.value = notePath;
  isEditMode.value = false;
  isPreview.value = false;
  try {
    const res = await window.electron.vault.readNote(notePath);
    if (res.success && res.data) {
      selectedNoteContent.value = res.data.content;
      selectedNoteTitle.value = res.data.title;
      selectedNoteModifiedAt.value = res.data.modifiedAt;
      // 记录 frontmatter：详情页只读展示 + 保存时原样回写
      selectedNoteFrontmatter.value = res.data.frontmatter || {};
      showFrontmatter.value = false;
    } else {
      // 读取失败：回退到列表视图，避免停留在空白详情页
      console.warn('读取笔记失败:', res.error);
      selectedNotePath.value = null;
      selectedNoteContent.value = '';
      selectedNoteTitle.value = '';
      selectedNoteFrontmatter.value = {};
    }
  } catch (err) {
    // 异常时同样回退到列表视图
    console.error('读取笔记失败:', err);
    selectedNotePath.value = null;
    selectedNoteContent.value = '';
    selectedNoteTitle.value = '';
    selectedNoteFrontmatter.value = {};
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
    // 并发校验：打开后文件被外部修改时，先让用户确认是否覆盖
    // 没有读取时间戳（异常场景）时跳过，避免误报
    try {
      if (selectedNoteModifiedAt.value) {
        const check = await window.electron.vault.checkConcurrentEdit(
          selectedNotePath.value,
          selectedNoteModifiedAt.value,
        );
        if (check.success && check.isModified) {
          const ok = await showConfirm(
            '笔记已被外部修改',
            '该笔记在你打开后被外部修改，继续保存将覆盖外部内容，确定覆盖？',
            false,
          );
          if (!ok) return; // 放弃保存，编辑内容保留在编辑器中
        }
      }
    } catch (checkErr: any) {
      // 校验本身失败不阻断保存，仅记录（避免外部修改检测故障导致无法保存）
      console.warn('并发编辑校验失败:', checkErr?.message || checkErr);
    }

    // frontmatter 非空时原样回传，由主进程用 gray-matter 序列化写回，
    // 避免只写正文把 YAML 元数据（tags/aliases/title 等）覆盖丢失
    const fm = selectedNoteFrontmatter.value;
    const res = await window.electron.vault.saveNote(
      selectedNotePath.value,
      editContent.value,
      Object.keys(fm || {}).length > 0 ? fm : undefined,
    );
    if (res.success) {
      // 记录本次保存，供 onChanged 过滤自身触发的 change 事件（先标记再回读）
      lastSelfSavePath = selectedNotePath.value;
      lastSelfSaveTime = Date.now();
      selectedNoteContent.value = editContent.value;
      // 回读文件刷新修改时间/frontmatter，保证下次并发校验的基准是真实 mtime
      try {
        const refreshed = await window.electron.vault.readNote(selectedNotePath.value);
        if (refreshed.success && refreshed.data) {
          selectedNoteModifiedAt.value = refreshed.data.modifiedAt;
          selectedNoteContent.value = refreshed.data.content;
          selectedNoteFrontmatter.value = refreshed.data.frontmatter || {};
        }
      } catch (readErr: any) {
        console.warn('保存后刷新笔记信息失败:', readErr?.message || readErr);
      }
      isEditMode.value = false;
      isPreview.value = false;
      notify('已保存');
    } else {
      console.error('保存失败:', res.error);
      // 保存失败必须让用户看到，否则会误以为已保存而继续丢弃修改
      notify(res.error || '保存失败', 'error');
    }
  } catch (err: any) {
    console.error('保存出错:', err);
    notify('保存失败: ' + (err?.message || err), 'error');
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

  // 收集所有图片 File（必须在同步阶段取好，clipboardData 在事件回调结束后会失效）
  // 直接保存 File 对象，避免之后再按 type 去重新查找——否则多张同类型图片会重复命中第一张
  const imageFiles: File[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      const file = item.getAsFile();
      if (file) imageFiles.push(file);
    }
  }

  // 没有图片则放行，让原生粘贴处理文本
  if (imageFiles.length === 0) return;

  // 有图片时阻止默认粘贴（避免插入二进制乱码文本）
  event.preventDefault();

  const textarea = editorTextarea.value;
  if (!textarea) return;

  // 逐张保存并插入（每张图使用自己的 File，格式从 File.type 推断）
  for (const file of imageFiles) {
    try {
      // 读取为 base64
      const base64 = await readFileAsBase64(file);
      // 推断格式：从 mime 提取（image/png → png）
      const format = file.type.split('/')[1] || 'png';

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

/** 返回列表前的未保存确认：有修改时弹确认框，返回是否允许离开 */
async function confirmDiscardIfDirty(): Promise<boolean> {
  if (!isDirty.value) return true;
  return showConfirm(
    '未保存的修改',
    '当前笔记还有未保存的修改，离开后这些修改会丢失，确定继续？',
    true,
  );
}

/** 重置详情视图状态（不提示，供删除等已确认场景复用） */
function resetDetail() {
  selectedNotePath.value = null;
  selectedNoteContent.value = '';
  selectedNoteTitle.value = '';
  selectedNoteFrontmatter.value = {};
  showFrontmatter.value = false;
  isEditMode.value = false;
  isPreview.value = false;
}

/** 返回列表：有未保存修改时先二次确认 */
async function backToList() {
  if (!(await confirmDiscardIfDirty())) return;
  resetDetail();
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
    // 当前在列表视图：搜索态刷新搜索结果，否则刷新当前目录列表
    if (!selectedNotePath.value) {
      if (isSearchActive.value) {
        await searchNotes();
      } else {
        await loadNotes();
      }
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
    // 当前打开的笔记被外部删除：回退到列表（文件已不存在，无需未保存确认）
    if (event === 'unlink' && changedPath === selectedNotePath.value) {
      notify('笔记已被外部删除', 'error');
      resetDetail();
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
    <!-- 未配置仓库提示（全局 empty-state 结构：脸标 + 主文案 + 引导文案） -->
    <div v-if="!vaultReady" class="empty-state">
      <div class="face">·︿·</div>
      <p class="title">未配置笔记仓库</p>
      <p class="hint">请前往 设置 → 笔记仓库 配置本地目录</p>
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
              class="btn-toggle-mode chip"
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
        <div class="detail-meta-row">
          <span class="detail-path">{{ selectedNotePath }}</span>
          <!-- 修改时间：详情页基础信息 -->
          <span v-if="selectedNoteModifiedAt" class="detail-time">修改于 {{ formatDate(selectedNoteModifiedAt) }}</span>
          <!-- 存在未保存修改时的提示，配合离开前二次确认 -->
          <span v-if="isDirty" class="dirty-hint">未保存</span>
        </div>
        <!-- 标签胶囊：从 frontmatter.tags 读取，快速浏览笔记分类 -->
        <div v-if="noteTags.length > 0" class="detail-tags">
          <span v-for="tag in noteTags" :key="tag" class="detail-tag chip">{{ tag }}</span>
        </div>
        <!-- YAML frontmatter 属性区：只读可折叠，没有属性时整块隐藏 -->
        <div v-if="frontmatterEntries.length > 0" class="fm-section">
          <button
            class="fm-toggle"
            :class="{ open: showFrontmatter }"
            @click="showFrontmatter = !showFrontmatter"
            :aria-expanded="showFrontmatter"
            title="展开/收起笔记属性"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
            属性 · {{ frontmatterEntries.length }}
          </button>
          <div v-if="showFrontmatter" class="fm-grid">
            <template v-for="entry in frontmatterEntries" :key="entry.key">
              <span class="fm-key">{{ entry.key }}</span>
              <span class="fm-value">{{ entry.display }}</span>
            </template>
          </div>
        </div>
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
          <button class="icon-btn" @click="handleCreateFolder" title="新建文件夹">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/><line x1="12" y1="11" x2="12" y2="17"/><line x1="9" y1="14" x2="15" y2="14"/></svg>
          </button>
          <button class="icon-btn" @click="handleCreateNote" title="新建笔记">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
          </button>
          <div class="search-box">
            <svg class="search-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
            <input
              v-model="searchQuery"
              type="text"
              placeholder="搜索笔记..."
              class="search-input"
              @keydown.enter="searchNotes"
              @keydown.esc="clearSearch"
            />
            <!-- 有内容时显示清除按钮：一键退出搜索态，无需再按一次 Enter -->
            <button
              v-if="searchQuery"
              class="search-clear"
              @click="clearSearch"
              title="清除搜索"
              aria-label="清除搜索"
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            </button>
          </div>
        </div>
      </header>

      <!-- 面包屑导航 + 统计（搜索态改为显示搜索范围，避免与目录状态混淆） -->
      <div class="filter-bar">
        <div v-if="isSearchActive" class="search-scope">
          <span class="chip active">搜索结果</span>
          <span class="search-scope-text">“{{ searchQuery.trim() }}”</span>
        </div>
        <div v-else class="breadcrumb">
          <button class="breadcrumb-chip chip" :class="{ active: !currentFolder }" @click="navigateBreadcrumb(-1)">根目录</button>
          <template v-for="(seg, idx) in breadcrumbSegments" :key="idx + '-' + seg">
            <span class="breadcrumb-sep">/</span>
            <button class="breadcrumb-chip chip" :class="{ active: idx === breadcrumbSegments.length - 1 }" @click="navigateBreadcrumb(idx)">{{ seg }}</button>
          </template>
        </div>
        <span class="note-count">{{ notes.length }} {{ isSearchActive ? '条结果' : '篇笔记' }}</span>
      </div>

      <!-- 内容区 -->
      <main class="vault-content">
        <!-- 加载状态 -->
        <div v-if="isLoading" class="state-block">
          <div class="loading-spinner"></div>
          <p>加载中...</p>
        </div>

        <!-- 空状态（全局 empty-state 结构）：区分“搜索无结果”与“目录为空” -->
        <div v-else-if="notes.length === 0 && folders.length === 0" class="empty-state">
          <div class="face">·︿·</div>
          <template v-if="isSearchActive">
            <p class="title">没有找到匹配的笔记</p>
            <p class="hint">换个关键词试试，或点搜索框的 × 返回目录列表</p>
            <button class="clear-search-btn chip" @click="clearSearch">返回目录列表</button>
          </template>
          <template v-else>
            <p class="title">暂无笔记</p>
            <p class="hint">在仓库目录中添加 .md 文件即可自动识别</p>
          </template>
        </div>

        <!-- 卡片网格 -->
        <div v-else class="note-grid">
          <!-- 文件夹卡片（UI 去 emoji：tag 用纯文字，folder 变体以 accent 语义色区分） -->
          <div
            v-for="folder in folders"
            :key="'f-' + folder"
            class="note-card folder-card card card-hover"
            @click="navigateFolder(currentFolder ? currentFolder + '/' + folder : folder)"
            @contextmenu="onContextMenu($event, 'folder', folder, currentFolder ? currentFolder + '/' + folder : folder)"
          >
            <div class="card-top">
              <span class="card-tag folder">文件夹</span>
            </div>
            <h3 class="card-title">{{ folder }}</h3>
          </div>
          <!-- 笔记卡片 -->
          <div
            v-for="note in displayedNotes"
            :key="note.path"
            class="note-card card card-hover"
            @click="selectNote(note.path)"
            @contextmenu="onContextMenu($event, 'note', note.title, note.path)"
          >
            <div class="card-top">
              <span class="card-tag">笔记</span>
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
          <!-- 分页：剩余卡片按需加载，避免首次渲染全部内容 -->
          <div v-if="hiddenNoteCount > 0" class="load-more-wrap">
            <button class="chip load-more-btn" @click="loadMoreNotes">
              加载更多（剩余 {{ hiddenNoteCount }} 篇）
            </button>
          </div>
        </div>
      </main>
    </div>

    <!-- 右键菜单 -->
    <Teleport to="body">
      <div v-if="contextMenu" class="context-overlay" @click="closeContextMenu" @contextmenu.prevent="closeContextMenu">
        <div ref="contextMenuRef" class="context-menu" :style="{ left: contextMenu.x + 'px', top: contextMenu.y + 'px' }">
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

    <!-- 确认弹窗（全局 modal 三件套：overlay + modal-card + actions） -->
    <Teleport to="body">
      <div v-if="confirmVisible" class="modal-overlay" @click.self="onConfirmCancel">
        <div class="modal-card modal-sm" ref="confirmModalRef" v-bind="confirmModalAttrs">
          <div class="modal-header">
            <h3>{{ confirmTitle }}</h3>
          </div>
          <div class="modal-body">{{ confirmMessage }}</div>
          <div class="modal-actions">
            <button class="btn-cancel" @click="onConfirmCancel">取消</button>
            <button :class="confirmDanger ? 'btn-danger' : 'btn-save'" @click="onConfirmOk">确定</button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- 输入对话框（全局 modal + form-input） -->
    <Teleport to="body">
      <div v-if="inputVisible" class="modal-overlay" @click.self="onInputCancel">
        <div class="modal-card modal-sm" ref="inputModalRef" v-bind="inputModalAttrs">
          <div class="modal-header">
            <h3>{{ inputTitle }}</h3>
          </div>
          <div class="modal-body">
            <input
              v-model="inputValue"
              class="form-input"
              :placeholder="inputPlaceholder"
              @keydown.enter="onInputOk"
              autofocus
            />
          </div>
          <div class="modal-actions">
            <button class="btn-cancel" @click="onInputCancel">取消</button>
            <button class="btn-save" @click="onInputOk">确定</button>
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
  padding-top: 38px; /* TitleBar 38px 浮层让位（阶段2 定律） */
}

/* ========== 顶部栏 ========== */
/* 页头范式（阶段3 定型）：padding 20px 0 14px，左右 28px 由 App main-content 提供 */
.vault-topbar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 20px 0 14px;
  border-bottom: 1px solid var(--border);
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
  color: var(--text-3);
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
  background: var(--chip-bg);
  border: 1px solid var(--border);
  gap: 8px;
  width: 220px;
  transition: border-color 0.12s ease;
}

.search-box:focus-within {
  border-color: var(--text-3);
}

.search-icon {
  color: var(--text-3);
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
  color: var(--text-3);
}

/* 搜索框内的清除按钮 */
.search-clear {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  width: 18px;
  height: 18px;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
  flex-shrink: 0;
  transition: color 0.12s ease, background 0.12s ease;
}

.search-clear:hover {
  color: var(--text);
  background: var(--border);
}

/* ========== 筛选栏（面包屑+统计） ========== */
.filter-bar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 0;
  border-bottom: 1px solid var(--border);
}

.breadcrumb {
  display: flex;
  align-items: center;
  gap: 4px;
  overflow-x: auto;
  white-space: nowrap;
}

/* 搜索态筛选栏：用“搜索结果 + 关键词”替代目录面包屑 */
.search-scope {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.search-scope-text {
  font-size: var(--fs-sm);
  color: var(--text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 空结果时的返回按钮 */
.clear-search-btn {
  margin-top: 12px;
}

/* 面包屑层级 chip：已挂全局 .chip；
   当前位置由全局 .chip.active（accent-soft 底 + accent 描边）接管 */
.breadcrumb-chip {
  background: transparent;
  border-color: transparent;
}

.breadcrumb-chip:hover:not(.active) {
  border-color: var(--border);
  color: var(--text-2);
}

.breadcrumb-sep {
  color: var(--text-3);
  font-size: var(--fs-sm);
}

.note-count {
  font-size: var(--fs-sm);
  color: var(--text-3);
}

/* ========== 内容区 ========== */
.vault-content {
  flex: 1;
  overflow-y: auto;
  padding: 20px 0 100px;
}

/* 状态提示：.state-block / .loading-spinner / .empty-state
   均已沉淀至全局（components.css），本地副本删除 */

/* ========== 卡片网格 ========== */
.note-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  gap: 16px;
}

/* ========== 卡片 ========== */
/* 视觉底座已挂全局 .card .card-hover（panel 底 + border 描边 + r-md 圆角 +
   hover 描边加深）；本地仅保留布局与内容排版 */
.note-card {
  padding: 18px;
  min-height: 140px;
  display: flex;
  flex-direction: column;
  cursor: pointer;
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
  border-radius: 99px;
  background: var(--neutral-soft);
  font-size: var(--fs-sm);
  display: flex;
  align-items: center;
  color: var(--text-3);
  letter-spacing: 0.3px;
}

/* 文件夹变体：accent 语义色区分（两主题自适应，替代旧 rgba 硬编码+亮色特判） */
.card-tag.folder {
  background: var(--accent-soft);
  color: var(--accent);
}

.card-time {
  font-size: var(--fs-sm);
  color: var(--text-3);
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
  color: var(--text-3);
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
  color: var(--text-3);
}

.card-path {
  font-size: var(--fs-sm);
  color: var(--text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 60%;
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
  /* 顶部留白与列表页 .vault-topbar 的 20px 保持一致，
     避免返回/编辑按钮紧贴 TitleBar 浮层下沿 */
  padding: 20px 0 12px;
  flex-shrink: 0;
  border-bottom: 1px solid var(--border);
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

/* 模式切换按钮：已挂全局 .chip（28px 描边式），
   active 态由全局 .chip.active（accent-soft 底 + accent 描边）接管；
   保存按钮：全局 .btn-save（34px 实心强调）接管 */

.detail-title {
  margin: 0 0 4px;
  font-size: var(--fs-lg);
  font-weight: 500;
  color: var(--text);
}

.detail-path {
  font-size: var(--fs-sm);
  color: var(--text-3);
}

/* 路径 + 未保存提示的元信息行 */
.detail-meta-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.dirty-hint {
  font-size: var(--fs-xs);
  color: var(--warn);
  border: 1px solid var(--warn);
  border-radius: 99px;
  padding: 1px 8px;
  flex-shrink: 0;
}

.detail-time {
  font-size: var(--fs-sm);
  color: var(--text-3);
}

/* 详情页标签胶囊行 */
.detail-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
}

.detail-tag {
  font-size: var(--fs-xs);
  color: var(--accent);
}

/* ========== frontmatter 属性区（只读折叠） ========== */
.fm-section {
  margin-top: 10px;
}

.fm-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  background: none;
  border: none;
  padding: 2px 0;
  color: var(--text-3);
  font-size: var(--fs-sm);
  font-family: inherit;
  cursor: pointer;
  transition: color 0.15s ease;
}

.fm-toggle:hover {
  color: var(--accent);
}

.fm-toggle svg {
  transition: transform 0.15s ease;
}

/* 展开时箭头由右转下 */
.fm-toggle.open svg {
  transform: rotate(90deg);
}

.fm-grid {
  display: grid;
  grid-template-columns: max-content 1fr;
  gap: 4px 12px;
  margin-top: 8px;
  padding: 10px 12px;
  background: var(--chip-bg);
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  font-size: var(--fs-sm);
}

.fm-key {
  color: var(--text-3);
  white-space: nowrap;
}

.fm-value {
  color: var(--text-2);
  word-break: break-word;
}

/* ========== 编辑器 ========== */
.detail-editor {
  flex: 1;
  overflow: hidden;
  padding: 16px 0;
  display: flex;
  flex-direction: column;
}

.editor-toolbar {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 6px 8px;
  background: var(--chip-bg);
  border: 1px solid var(--border);
  border-radius: 14px 14px 0 0;
  flex-shrink: 0;
  flex-wrap: wrap;
}

.toolbar-btn {
  background: none;
  border: none;
  color: var(--text-3);
  cursor: pointer;
  padding: 4px 6px;
  border-radius: var(--r-sm);
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all 0.2s ease;
}

.toolbar-btn:hover {
  background: var(--hover);
  color: var(--accent);
}

.toolbar-sep {
  width: 1px;
  height: 16px;
  background: var(--border);
  margin: 0 4px;
}

/* 编辑器正文：与 toolbar 连体的特殊结构（上圆角归 toolbar、下圆角归 textarea），
   故不走全局 .form-textarea，仅做令牌替换 */
.editor-textarea {
  width: 100%;
  flex: 1;
  border: 1px solid var(--border);
  border-top: none;
  border-radius: 0 0 14px 14px;
  background: var(--chip-bg);
  color: var(--text);
  font-size: var(--fs-md);
  font-family: var(--mono);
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
  padding: 16px 0;
  min-width: 0; /* 允许收缩，让 TOC 侧边栏有空间 */
}

/* ========== TOC 目录大纲 ========== */
.toc-sidebar {
  width: 220px;
  flex-shrink: 0;
  overflow-y: auto;
  padding: 16px 12px 16px 16px;
  border-left: 1px solid var(--border);
  background: var(--bg);
}
.toc-header {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--fs-xs);
  color: var(--text-3);
  text-transform: uppercase;
  letter-spacing: 0.05em;
  padding-bottom: 10px;
  margin-bottom: 6px;
  border-bottom: 1px solid var(--border);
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
  color: var(--text-3);
  cursor: pointer;
  border-radius: var(--r-sm);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transition: background 0.15s, color 0.15s;
}
.toc-item:hover {
  background: var(--chip-bg);
  color: var(--text);
}
/* 当前章节高亮 */
.toc-item.active {
  background: var(--accent-soft);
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
.detail-content :deep(h1) { font-size: var(--fs-xl); margin: 16px 0 8px; border-bottom: 1px solid var(--border); padding-bottom: 6px; }
.detail-content :deep(h2) { font-size: var(--fs-xl); margin: 14px 0 6px; }
.detail-content :deep(h3) { font-size: var(--fs-lg); margin: 12px 0 4px; }
.detail-content :deep(h4) { font-size: var(--fs-md); margin: 10px 0 4px; }
.detail-content :deep(p) { margin: 8px 0; line-height: 1.7; font-size: var(--fs-md); color: var(--text-2); }
.detail-content :deep(ul), .detail-content :deep(ol) { padding-left: 20px; margin: 8px 0; }
.detail-content :deep(li) { margin: 4px 0; font-size: var(--fs-md); color: var(--text-2); line-height: 1.6; }
.detail-content :deep(code) {
  background: var(--chip-bg);
  padding: 2px 6px;
  border-radius: var(--r-sm);
  font-size: var(--fs-base);
  font-family: var(--mono);
}
.detail-content :deep(pre) {
  background: var(--chip-bg);
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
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
/* 黑底代码块的反相选区适配（同 ChatWindow）：
   浅色主题全局 ::selection 文字为深色（var(--text)），黑底上不可读，需定向覆盖。
   （滚动条 thumb 已沉淀到 src/styles/components.css 的 pre.hljs 全局规则） */
.detail-content :deep(pre.hljs ::selection) {
  background: rgba(214, 208, 196, 0.45);
  color: #f3f4f6;
}

.detail-content :deep(blockquote) {
  border-left: 3px solid var(--accent);
  margin: 12px 0;
  padding: 8px 16px;
  color: var(--text-3);
  background: var(--hover);
  border-radius: 0 8px 8px 0;
}
.detail-content :deep(table) {
  border-collapse: collapse;
  width: 100%;
  margin: 12px 0;
  font-size: var(--fs-base);
}
.detail-content :deep(th), .detail-content :deep(td) {
  border: 1px solid var(--border);
  padding: 8px 12px;
  text-align: left;
}
.detail-content :deep(th) {
  background: var(--hover);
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
  border-radius: var(--r-sm);
}
.detail-content :deep(hr) {
  border: none;
  border-top: 1px solid var(--border);
  margin: 16px 0;
}

/* 顶部操作按钮：已挂全局 .icon-btn（透明底 + hover 浮现），本地副本删除 */

/* ========== 预览模式提示 ========== */
.preview-hint {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 8px 0;
  font-size: var(--fs-sm);
  color: var(--warn);
  border-top: 1px solid var(--border);
  flex-shrink: 0;
}

/* ========== 右键菜单 ========== */
/* 分页“加载更多”：横跨整行居中 */
.load-more-wrap {
  grid-column: 1 / -1;
  display: flex;
  justify-content: center;
  padding: 12px 0 4px;
}

.load-more-btn {
  cursor: pointer;
}

.context-overlay {
  position: fixed;
  inset: 0;
  z-index: var(--z-popover);
}

.context-menu {
  position: fixed;
  min-width: 160px;
  padding: 6px;
  border-radius: var(--r-lg);
  background: var(--panel);
  border: 1px solid var(--border);
  box-shadow: var(--shadow-modal);
  z-index: var(--z-popover);
}

.ctx-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 8px 12px;
  border: none;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--text);
  font-size: var(--fs-base);
  font-family: inherit;
  cursor: pointer;
  transition: background 0.15s;
}

.ctx-item:hover {
  background: var(--hover);
}

.ctx-item.ctx-danger {
  color: var(--danger);
}

.ctx-item.ctx-danger:hover {
  background: var(--danger-soft);
}

/* ========== 弹窗与按钮 ==========
   T4-8 起接入全局公共类（src/styles/components.css）：
   .modal-overlay / .modal-card(.modal-sm) / .modal-header / .modal-body /
   .modal-actions / .form-input / .btn-cancel / .btn-save / .btn-danger，
   本地 modal 全套副本删除 */

/* ========== Toast 通知 ========== */
.toast {
  position: fixed;
  bottom: 30px;
  left: 50%;
  transform: translateX(-50%);
  background: var(--panel);
  border: 1px solid var(--border);
  padding: 12px 22px;
  border-radius: var(--r-lg);
  color: var(--text);
  z-index: var(--z-toast);
  box-shadow: var(--shadow-2);
  font-size: var(--fs-base);
}

.toast.success {
  border-left: 3px solid var(--ok);
}

.toast.error {
  border-left: 3px solid var(--danger);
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
