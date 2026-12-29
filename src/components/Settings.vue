<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch } from 'vue';
import ToolboxManager from './ToolboxManager.vue';
import McpSettings from './McpSettings.vue';

const appVersion = '2.5.15';

interface Provider {
  id: string;
  name: string;
  type: string;
  base_url: string;
  api_key: string;
  models: string;
  is_active: number;
}

// Toast 通知状态
const showToast = ref(false);
const toastMessage = ref('');
const toastType = ref<'success' | 'error' | 'info'>('success');
let toastTimeout: ReturnType<typeof setTimeout> | null = null;

function showNotification(message: string, type: 'success' | 'error' | 'info' = 'success') {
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

// 确认对话框状态
const showConfirm = ref(false);
const confirmMessage = ref('');
const confirmTitle = ref('');
let confirmResolve: ((value: boolean) => void) | null = null;

function showConfirmDialog(message: string, title: string = '确认'): Promise<boolean> {
  confirmMessage.value = message;
  confirmTitle.value = title;
  showConfirm.value = true;
  return new Promise((resolve) => {
    confirmResolve = resolve;
  });
}

function handleConfirm(result: boolean) {
  showConfirm.value = false;
  if (confirmResolve) {
    confirmResolve(result);
    confirmResolve = null;
  }
}

const PRESET_PROVIDERS = [
  { label: 'DeepSeek', name: 'DeepSeek', base_url: 'https://api.deepseek.com', default_models: '["deepseek-flash", "deepseek-v4-pro"]' },
  { label: 'DashScope (阿里云)', name: 'DashScope', base_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1', default_models: '["qwen3.7-plus", "qwen3.7-max", "qwen3.8-max"]' },
  { label: '智谱AI (Zhipu)', name: 'Zhipu', base_url: 'https://open.bigmodel.cn/api/paas/v4/', default_models: '["glm-5.3", "GLM-5.3-Flash"]' },
  { label: 'OpenAI', name: 'OpenAI', base_url: 'https://api.openai.com/v1', default_models: '["gpt-3.5-turbo", "gpt-4"]' },
  { label: 'Ollama', name: 'Ollama', base_url: 'http://localhost:11434/v1', default_models: '[]' },
];

const activeTab = ref<'profiles' | 'providers' | 'vault' | 'workspace' | 'knowledge' | 'toolbox' | 'cache' | 'mcp' | 'general'>('profiles');

/**
 * 启动时进入仪表盘（localStorage 偏好，与 App.vue 的 readStartupPage 保持一致）。
 * 默认关闭：应用仍落在聊天页。
 */
const startupDashboard = ref(false);

/** 切换启动落点：写入 localStorage，下次启动生效 */
function toggleStartupDashboard() {
  startupDashboard.value = !startupDashboard.value;
  try {
    localStorage.setItem('kiko-startup-page', startupDashboard.value ? 'dashboard' : 'chat');
  } catch (err) {
    // 存储不可用时仅本次会话内生效，不阻断设置页
    console.warn('[Settings] 保存启动页偏好失败:', err);
  }
}

/**
 * mini 待机窗口形态（P1）
 *
 * 与主进程 app_settings.mini_form_factor 双向同步：
 * 形态是窗口级配置（决定窗口尺寸与布局模板），不能只存渲染层 localStorage。
 */
const miniForm = ref<'pill' | 'card'>('pill');
/** mini 是否启用：关闭后不显示待机窗口，关闭主窗口直接退到托盘 */
const miniEnabled = ref(true);

async function loadMiniForm() {
  try {
    const result = await window.electron?.mini?.getForm();
    if (result?.form) miniForm.value = result.form;
    const enabledResult = await window.electron?.mini?.isEnabled();
    if (typeof enabledResult?.enabled === 'boolean') miniEnabled.value = enabledResult.enabled;
  } catch (err) {
    // 读取失败保持默认（pill + 启用），不阻断设置页渲染
    console.warn('[Settings] 读取 mini 配置失败:', err);
  }
}
void loadMiniForm();

/** 选择形态：若此前是关闭状态，一并重新启用 */
async function enableMini(form: 'pill' | 'card') {
  try {
    if (!miniEnabled.value) {
      await window.electron?.mini?.setEnabled(true);
      miniEnabled.value = true;
    }
    if (miniForm.value !== form) {
      miniForm.value = form;
      await window.electron?.mini?.setForm(form);
    }
  } catch (err) {
    console.error('[Settings] 启用 mini 失败:', err);
  }
}

/** 关闭 mini：主进程会立即收起待机窗口，必要时回落托盘 */
async function disableMini() {
  if (!miniEnabled.value) return;
  try {
    await window.electron?.mini?.setEnabled(false);
    miniEnabled.value = false;
  } catch (err) {
    console.error('[Settings] 关闭 mini 失败:', err);
  }
}

// --- Tab 1: Personality Profiles ---
interface Profile {
  id: string;
  name: string;
  description: string;
  avatar: string;
  system_prompt: string;
  temperature: number;
  max_tokens: number;
  is_builtin: number;
  is_active: number;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

const profiles = ref<Profile[]>([]);
const showProfileForm = ref(false);
const editingProfile = ref<Profile | null>(null);
const profileForm = ref({
  name: '',
  description: '',
  avatar: '🤖',
  system_prompt: '',
  temperature: 0.7,
  max_tokens: 0, // 0 = 不限制（哨兵值，不传 max_tokens 给 API，由模型/服务商决定输出上限）
});

// 是否不限制回复长度：max_tokens 为 0 时勾选；取消勾选时回落到 4096 默认值
const unlimitedTokens = computed({
  get: () => profileForm.value.max_tokens === 0,
  set: (v: boolean) => {
    profileForm.value.max_tokens = v ? 0 : 4096;
  },
});

/**
 * 工牌英文岗位标签：数据层没有该字段，前端按内置人格 id 派生。
 * 自定义人格统一回退 CUSTOM，避免为纯展示信息引入数据库迁移。
 */
const BADGE_ROLE_MAP: Record<string, string> = {
  'builtin-general': 'GENERALIST',
  'builtin-creative': 'CREATIVE',
  'builtin-tech': 'ARCHITECT',
  'builtin-warm': 'COMPANION',
  'builtin-mentor': 'MENTOR',
  'builtin-tsundere': 'TSUNDERE',
};

/** 人格工牌筛选：全部 / 内置 / 自定义（纯前端过滤，不请求接口） */
const profileFilter = ref<'all' | 'builtin' | 'custom'>('all');

const filteredProfiles = computed(() => {
  if (profileFilter.value === 'builtin') return profiles.value.filter((p) => p.is_builtin);
  if (profileFilter.value === 'custom') return profiles.value.filter((p) => !p.is_builtin);
  return profiles.value;
});

const profileCounts = computed(() => ({
  all: profiles.value.length,
  builtin: profiles.value.filter((p) => p.is_builtin).length,
  custom: profiles.value.filter((p) => !p.is_builtin).length,
}));

/** 工牌编号：按列表顺序（sort_order 排序后）派生，仅用于展示，不写库 */
function badgeCode(id: string): string {
  const idx = profiles.value.findIndex((p) => p.id === id);
  return 'KIKO-' + String((idx < 0 ? 0 : idx) + 1).padStart(2, '0');
}

function badgeRole(p: Profile): string {
  return BADGE_ROLE_MAP[p.id] || 'CUSTOM';
}

/** 随机性点阵：temperature 区间 0~2，映射到 1~5 格（至少点亮 1 格） */
function badgeTempLevel(temp: number): number {
  const level = Math.round((temp / 2) * 5);
  return Math.max(1, Math.min(5, level));
}

/** 弹窗内的工牌编号/岗位预览：新建时按「追加到末尾」预演编号 */
const profileBadgeMeta = computed(() => {
  if (editingProfile.value) {
    return {
      code: badgeCode(editingProfile.value.id),
      role: badgeRole(editingProfile.value),
    };
  }
  return {
    code: 'KIKO-' + String(profiles.value.length + 1).padStart(2, '0'),
    role: 'CUSTOM',
  };
});

// --- Tab 2: Providers ---
const providers = ref<Provider[]>([]);
const showForm = ref(false);
const editingId = ref<string | null>(null);
const addMode = ref<'preset' | 'custom'>('preset');
const selectedPresetIndex = ref(0);

const form = ref({
  name: '',
  type: 'openai',
  base_url: 'https://api.openai.com/v1',
  api_key: '',
  models: '["gpt-3.5-turbo", "gpt-4"]',
});

// 模型标签管理相关变量
const modelList = ref<string[]>([]);
const newModel = ref('');

// --- Tab 3: Vault (笔记仓库) ---
const vaultPath = ref('');
const kikoFolder = ref('KikoAI');
/** 附件目录名（用于存放插入的图片等附件，默认 'attachments'） */
const vaultAttachmentsFolder = ref('attachments');
const vaultReady = ref(false);
const vaultNoteCount = ref(0);
const vaultIsLoading = ref(false);

/** 仓库名：取路径末段（兼容 Windows 反斜杠与 POSIX 斜杠），未选择时回退文案 */
const vaultName = computed(() => {
  const parts = vaultPath.value.trim().split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : '笔记仓库';
});

/**
 * 目录结构预览行：把三个独立字段拼成一棵可读的树。
 * 纯前端派生，不增加后端调用——只为了让"这三个配置共同定义什么结构"可见。
 */
const vaultTreeRows = computed(() => {
  const root = vaultPath.value.trim();
  if (!root) return [];
  const kiko = kikoFolder.value.trim() || 'KikoAI';
  const attachments = vaultAttachmentsFolder.value.trim() || 'attachments';
  return [
    { branch: '', path: root, note: '', muted: false },
    { branch: '├─', path: `${kiko}/`, note: 'AI 新建的笔记', muted: false },
    { branch: '├─', path: `${attachments}/`, note: '图片与附件', muted: false },
    { branch: '└─', path: '…… 你的笔记与已有目录', note: '', muted: true },
  ];
});

// --- Tab 4: Knowledge Base ---
interface KBFolder {
  id: string;
  path: string;
  name: string;
  parent_path: string | null;
  is_selected: number;
  note_count: number;
  indexed_count: number;
}

interface KBFolderItem {
  path: string;
  name: string;
  is_selected: number;
}

/** 目录树节点：由扁平路径列表按 / 切分构建，仅用于渲染 */
interface KBTreeNode {
  path: string;
  name: string;
  depth: number;
  parent: string | null;
  children: KBTreeNode[];
}

/** 目录树的一行（已按折叠/搜索过滤后的可见行） */
interface KBTreeRow {
  path: string;
  name: string;
  depth: number;
  hasChildren: boolean;
  collapsed: boolean;
  state: 'on' | 'half' | 'off';
  isAnchor: boolean;
  isMatch: boolean;
  count: number;
}

const kbFolders = ref<KBFolder[]>([]);
const kbAvailableFolders = ref<string[]>([]);
const kbIsLoading = ref(false);
const kbIsScanning = ref(false);
const kbStats = ref({ folderCount: 0, noteCount: 0, indexedCount: 0, totalWords: 0 });
/** 目录搜索关键词（空串 = 不过滤） */
const kbSearchTerm = ref('');
/** 折叠中的目录路径集合（数组便于模板与 localStorage 友好） */
const kbCollapsed = ref<string[]>([]);

// --- Tab 7: Cache Management (缓存管理) ---
interface CacheCategory {
  id: string;
  name: string;
  desc: string;
  sizeBytes: number;
}

/** 分类文案与图标（后端只回 id + 字节数，UI 文案归渲染层） */
const CACHE_META: Record<string, { name: string; desc: string; icon: string }> = {
  web: {
    name: '网页资源缓存',
    desc: '浏览网页时下载的图片、脚本等资源',
    icon: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6.4"/><ellipse cx="8" cy="8" rx="2.8" ry="6.4"/><path d="M1.6 8h12.8"/></svg>',
  },
  code: {
    name: '界面代码缓存',
    desc: '加速界面加载的预编译代码',
    icon: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5.6 4.6 2.2 8l3.4 3.4M10.4 4.6 13.8 8l-3.4 3.4"/></svg>',
  },
  gpu: {
    name: '图形渲染缓存',
    desc: '加速画面渲染的着色器数据',
    icon: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M8 1.8 14.2 5.2 8 8.6 1.8 5.2 8 1.8z"/><path d="M2.6 8.8 8 12l5.4-3.2"/></svg>',
  },
  misc: {
    name: '其他运行缓存',
    desc: '压缩字典等杂项数据',
    icon: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2.4 4.8 8 2.2l5.6 2.6v6.4L8 13.8l-5.6-2.6V4.8z"/><path d="M2.4 4.8 8 7.4l5.6-2.6M8 7.4v6.4"/></svg>',
  },
};

const cacheCategories = ref<CacheCategory[]>([]);
const cacheTotalBytes = ref(0);
const cacheIsLoading = ref(false);
const cacheIsCleaning = ref(false);

/** 字节数格式化：< 1MB 显示 KB，否则 MB（保留 1 位小数） */
function formatCacheSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** 堆叠比例条分段（最小 0.4% 保证可见性） */
const cacheSegments = computed(() => {
  const total = cacheTotalBytes.value || 1;
  return cacheCategories.value.map((c) => ({
    id: c.id,
    width: Math.max((c.sizeBytes / total) * 100, 0.4),
  }));
});

/** 分类配色：按顺序取 accent 明度梯度；后端新增分类（索引超出）回退中性描边色，避免出现透明段 */
const CACHE_COLOR_STOPS = [1, 0.68, 0.42, 0.22];

function cacheColor(index: number): string {
  const stop = CACHE_COLOR_STOPS[index];
  if (stop === undefined) return 'var(--border)';
  return stop === 1 ? 'var(--accent)' : `color-mix(in srgb, var(--accent) ${stop * 100}%, var(--bg))`;
}

/** 分类占比（用于微型条宽度） */
function cachePercent(c: CacheCategory): number {
  return cacheTotalBytes.value ? (c.sizeBytes / cacheTotalBytes.value) * 100 : 0;
}

/** 占比文案：极小但非零的分类显示 <1%，避免出现 0% 却有条的歧义 */
function cachePercentText(c: CacheCategory): string {
  if (!c.sizeBytes) return '0%';
  const pct = cachePercent(c);
  return pct < 1 ? '<1%' : `${Math.round(pct)}%`;
}

/** 统计时间：前端记录，仅用于告诉用户这份数据的新鲜度（不改后端） */
const cacheStatsAt = ref<Date | null>(null);
const cacheStatsTime = computed(() => {
  if (!cacheStatsAt.value) return '';
  const d = cacheStatsAt.value;
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
});

/** hover 明细行时联动量规：当前段加亮，其余压暗 */
const hoverCacheId = ref('');

async function loadCacheStats() {
  cacheIsLoading.value = true;
  try {
    const result = await window.electron.cache.getStats();
    if (result.success && result.categories) {
      cacheCategories.value = result.categories.map((c) => ({
        id: c.id,
        name: CACHE_META[c.id]?.name || c.id,
        desc: CACHE_META[c.id]?.desc || '',
        sizeBytes: c.sizeBytes,
      }));
      cacheTotalBytes.value = result.totalBytes || 0;
      cacheStatsAt.value = new Date();
    } else {
      showNotification('缓存统计失败：' + (result.error || '未知错误'), 'error');
    }
  } catch (err) {
    console.error('Failed to load cache stats:', err);
    showNotification('缓存统计失败：' + String(err), 'error');
  } finally {
    cacheIsLoading.value = false;
  }
}

async function handleCacheCleanup() {
  const confirmed = await showConfirmDialog(
    `即将清理 ${formatCacheSize(cacheTotalBytes.value)} 缓存文件。清理后界面首次加载可能稍慢，网页资源将按需重新下载。聊天记录、笔记、记忆与配置不受影响。`,
    '清理缓存'
  );
  if (!confirmed) return;
  cacheIsCleaning.value = true;
  try {
    const result = await window.electron.cache.cleanup();
    if (result.success) {
      showNotification(`已释放 ${formatCacheSize(result.freedBytes || 0)} 磁盘空间`, 'success');
      await loadCacheStats();
    } else {
      showNotification('清理失败：' + (result.error || '未知错误'), 'error');
    }
  } catch (err) {
    console.error('Failed to cleanup cache:', err);
    showNotification('清理失败：' + String(err), 'error');
  } finally {
    cacheIsCleaning.value = false;
  }
}

// ---- 外部 tab 定位（ChatWindow 引导条 → App.vue 转发）----
// 合法 tab 白名单：非法值忽略，防止错误定位导致空白页
const VALID_TABS = ['profiles', 'providers', 'vault', 'workspace', 'knowledge', 'toolbox', 'cache', 'mcp', 'general'];

function handleLocateTab(e: Event) {
  const tab = (e as CustomEvent).detail?.tab;
  if (VALID_TABS.includes(tab)) {
    activeTab.value = tab;
  }
}

onMounted(async () => {
  // 监听外部 tab 定位请求（监听挂 window 上，卸载时必须显式移除防泄漏）
  window.addEventListener('settings-locate-tab', handleLocateTab);

  // 初始化启动落点偏好
  try {
    startupDashboard.value = localStorage.getItem('kiko-startup-page') === 'dashboard';
  } catch (err) {
    console.warn('[Settings] 读取启动页偏好失败，按聊天页处理:', err);
  }

  await loadProfiles();
  await loadProviders();
  await loadVaultConfig();
  await loadWorkspaceConfig();
  await loadKBConfig();
});

onUnmounted(() => {
  window.removeEventListener('settings-locate-tab', handleLocateTab);
});

// 缓存统计按需加载：首次切到「缓存管理」标签页时获取（避免拖慢设置页首屏）
watch(activeTab, (tab) => {
  if (tab === 'cache' && cacheCategories.value.length === 0 && !cacheIsLoading.value) {
    loadCacheStats();
  }
  // 目录树需要完整目录列表才能建树，首次进入知识库页时按需拉取
  if (tab === 'knowledge' && kbAvailableFolders.value.length === 0 && !kbIsLoading.value) {
    kbFetchFolders();
  }
});

// --- Profile Logic ---
async function loadProfiles() {
  try {
    const rows = await window.electron.profile.list();
    profiles.value = rows || [];
  } catch (err) {
    console.error('Failed to load profiles:', err);
  }
}

function openNewProfileForm() {
  editingProfile.value = null;
  profileForm.value = {
    name: '',
    description: '',
    avatar: '🤖',
    system_prompt: '',
    temperature: 0.7,
    max_tokens: 0, // 默认不限制
  };
  showProfileForm.value = true;
}

function openEditProfileForm(p: Profile) {
  editingProfile.value = p;
  profileForm.value = {
    name: p.name,
    description: p.description || '',
    avatar: p.avatar || '🤖',
    system_prompt: p.system_prompt,
    temperature: p.temperature,
    // null/undefined 兜底为 0（不限制），兼容历史数据
    max_tokens: p.max_tokens ?? 0,
  };
  showProfileForm.value = true;
}

async function saveProfile() {
  try {
    const data: any = {
      name: profileForm.value.name,
      description: profileForm.value.description,
      avatar: profileForm.value.avatar,
      system_prompt: profileForm.value.system_prompt,
      temperature: profileForm.value.temperature,
      max_tokens: profileForm.value.max_tokens,
    };

    if (editingProfile.value) {
      data.id = editingProfile.value.id;
    }

    await window.electron.profile.save(data);
    showProfileForm.value = false;
    await loadProfiles();
    window.dispatchEvent(new Event('profile-updated'));
    showNotification(editingProfile.value ? '人格方案已更新' : '人格方案已创建', 'success');
  } catch (err) {
    showNotification('保存失败: ' + err, 'error');
  }
}

async function activateProfile(id: string) {
  try {
    await window.electron.profile.activate(id);
    await loadProfiles();
    window.dispatchEvent(new Event('profile-updated'));
    showNotification('已切换人格方案', 'success');
  } catch (err) {
    showNotification('切换失败: ' + err, 'error');
  }
}

async function duplicateProfile(id: string) {
  try {
    await window.electron.profile.duplicate(id);
    await loadProfiles();
    showNotification('已复制人格方案', 'success');
  } catch (err) {
    showNotification('复制失败: ' + err, 'error');
  }
}

async function deleteProfile(id: string) {
  const confirmed = await showConfirmDialog('确定要删除这个人格方案吗？', '删除确认');
  if (!confirmed) return;
  try {
    const result = await window.electron.profile.delete(id);
    if (result.success === false) {
      showNotification(result.error || '删除失败', 'error');
      return;
    }
    await loadProfiles();
    window.dispatchEvent(new Event('profile-updated'));
    showNotification('人格方案已删除', 'success');
  } catch (err) {
    showNotification('删除失败: ' + err, 'error');
  }
}

// --- Provider Logic ---
async function loadProviders() {
  try {
    const rows = await window.electron.db.query('SELECT * FROM llm_providers ORDER BY created_at DESC');
    providers.value = rows;
  } catch (err) {
    console.error('Failed to load providers:', err);
  }
}

async function fetchModels(silent = false) {
  if (!form.value.base_url) return;
  
  try {
    let url = form.value.base_url;
    if (url.endsWith('/')) url = url.slice(0, -1);
    
    // Construct URL for fetching models
    // If it's the OpenAI compatible endpoint (/v1), append /models
    // Otherwise, try /api/tags for Ollama native
    let fetchUrl = '';
    if (url.endsWith('/v1')) {
      fetchUrl = `${url}/models`;
    } else if (form.value.name === 'Ollama' || url.includes('11434')) {
      // Fallback for Ollama if user removed /v1 or using native port
      fetchUrl = url.includes('/v1') ? `${url}/models` : `${url}/api/tags`;
    } else {
       // Default try OpenAI format
       fetchUrl = `${url}/models`;
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 5000);
    
    const res = await fetch(fetchUrl, { signal: controller.signal });
    clearTimeout(timeoutId);

    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    
    const data = await res.json();
    let models: string[] = [];
    
    // Handle OpenAI compatible format { data: [{ id: '...' }] }
    if (data.data && Array.isArray(data.data)) {
      models = data.data.map((m: any) => m.id);
    } 
    // Handle Ollama native format { models: [{ name: '...' }] }
    else if (data.models && Array.isArray(data.models)) {
      models = data.models.map((m: any) => m.name);
    }

    if (models.length > 0) {
      modelList.value = models;
      if (!silent) showNotification(`成功获取 ${models.length} 个模型`, 'success');
    } else {
      if (!silent) showNotification('未找到模型数据', 'info');
    }
  } catch (e: any) {
    console.error(e);
    if (!silent) showNotification('获取模型列表失败: ' + (e.message || e), 'error');
  }
}

// 将 JSON 字符串同步到 modelList 数组
function syncModelsToList() {
  try {
    if (form.value.models) {
      const parsed = JSON.parse(form.value.models);
      modelList.value = Array.isArray(parsed) ? parsed : [];
    } else {
      modelList.value = [];
    }
  } catch {
    modelList.value = [];
  }
}

// 将 modelList 数组同步到 form.models JSON 字符串
function syncListToModels() {
  form.value.models = JSON.stringify(modelList.value);
}

// 添加单个模型
function addModel() {
  const model = newModel.value.trim();
  if (!model) return;
  if (modelList.value.includes(model)) {
    showNotification('该模型已存在', 'info');
    return;
  }
  modelList.value.push(model);
  newModel.value = '';
}

// 删除单个模型
function removeModel(model: string) {
  const index = modelList.value.indexOf(model);
  if (index > -1) {
    modelList.value.splice(index, 1);
  }
}

// 判断是否支持自动获取模型（Ollama 或本地服务）
function canAutoFetch(): boolean {
  const name = form.value.name?.toLowerCase() || '';
  const url = form.value.base_url?.toLowerCase() || '';
  return name === 'ollama' || url.includes('localhost') || url.includes('127.0.0.1');
}

async function onPresetChange() {
  const p = PRESET_PROVIDERS[selectedPresetIndex.value];
  form.value.name = p.name;
  form.value.base_url = p.base_url;
  form.value.models = p.default_models;
  form.value.api_key = '';
  syncModelsToList();
  
  if (p.name === 'Ollama') {
    await fetchModels(true);
  }
}

function openAddForm() {
  editingId.value = null;
  addMode.value = 'preset';
  selectedPresetIndex.value = 0;
  newModel.value = '';
  onPresetChange();
  showForm.value = true;
}

function editProvider(p: Provider) {
  editingId.value = p.id;
  form.value = {
    name: p.name,
    type: p.type,
    base_url: p.base_url,
    api_key: p.api_key,
    models: p.models,
  };
  newModel.value = '';
  syncModelsToList();
  showForm.value = true;
}

async function saveProvider() {
  syncListToModels();
  const id = editingId.value || crypto.randomUUID();
  const now = new Date().toISOString();
  try {
    if (editingId.value) {
      await window.electron.db.query(
        `UPDATE llm_providers SET name = ?, type = ?, base_url = ?, api_key = ?, models = ? WHERE id = ?`,
        [form.value.name, form.value.type, form.value.base_url, form.value.api_key, form.value.models, id]
      );
    } else {
      const isFirst = providers.value.length === 0;
      await window.electron.db.query(
        `INSERT INTO llm_providers (id, name, type, base_url, api_key, models, is_active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, form.value.name, form.value.type, form.value.base_url, form.value.api_key, form.value.models, isFirst ? 1 : 0, now]
      );
    }
    showForm.value = false;
    loadProviders();
    window.dispatchEvent(new Event('provider-updated'));
  } catch (err) {
    showNotification('保存失败: ' + err, 'error');
  }
}

async function toggleActive(p: Provider) {
  try {
    await window.electron.db.query('UPDATE llm_providers SET is_active = 0');
    await window.electron.db.query('UPDATE llm_providers SET is_active = 1 WHERE id = ?', [p.id]);
    loadProviders();
    window.dispatchEvent(new Event('provider-updated'));
  } catch (err) {
    console.error(err);
  }
}

async function deleteProvider(id: string) {
  const confirmed = await showConfirmDialog('确定要删除这个提供商吗？', '删除确认');
  if (!confirmed) return;
  try {
    await window.electron.db.query('DELETE FROM llm_providers WHERE id = ?', [id]);
    loadProviders();
    window.dispatchEvent(new Event('provider-updated'));
  } catch (err) {
    console.error(err);
  }
}

/**
 * 服务商卡片展示模型：把 models 的 JSON 字符串解析成数组，并派生网关编号/协议字标。
 * 统一在 computed 里算一次，避免模板里重复 JSON.parse 与容错逻辑。
 */
const providerCards = computed(() =>
  providers.value.map((p, index) => {
    let modelsList: string[] = [];
    try {
      const parsed = JSON.parse(p.models || '[]');
      modelsList = Array.isArray(parsed) ? parsed.map((m) => String(m)) : [];
    } catch {
      // 历史脏数据兜底：解析失败按"未配置模型"渲染，不阻断列表
      modelsList = [];
    }
    return {
      ...p,
      modelsList,
      code: 'GW-' + String(index + 1).padStart(2, '0'),
      gateway: `${(p.type || 'openai').toUpperCase()} GATEWAY`,
    };
  })
);

/** 复制接口地址：Electron 渲染进程具备 Clipboard API 权限 */
async function copyBaseUrl(url: string) {
  if (!url) return;
  try {
    await navigator.clipboard.writeText(url);
    showNotification('已复制接口地址', 'success');
  } catch {
    showNotification('复制失败，请手动选中文本复制', 'error');
  }
}

// --- Vault Logic ---
async function loadVaultConfig() {
  try {
    const status = await window.electron.vault.isReady();
    vaultReady.value = status;
    if (status) {
      const path = await window.electron.vault.getVaultPath();
      vaultPath.value = path || '';
      // 加载配置中的 kikoFolder 与 attachmentsFolder
      const rows = await window.electron.db.query(
        'SELECT key, value FROM app_settings WHERE key IN (?, ?)',
        ['vault_kiko_folder', 'vault_attachments_folder']
      );
      const map: Record<string, string> = {};
      for (const row of rows) map[row.key] = row.value;
      kikoFolder.value = map['vault_kiko_folder'] || 'KikoAI';
      vaultAttachmentsFolder.value = map['vault_attachments_folder'] || 'attachments';
      // 统计笔记数
      const notesRes = await window.electron.vault.listNotes();
      if (notesRes.success) vaultNoteCount.value = notesRes.notes?.length || 0;
    } else {
      // 尝试从数据库读取之前配置的路径
      const rows = await window.electron.db.query(
        'SELECT key, value FROM app_settings WHERE key IN (?, ?, ?)',
        ['vault_path', 'vault_kiko_folder', 'vault_attachments_folder']
      );
      const map: Record<string, string> = {};
      for (const row of rows) map[row.key] = row.value;
      vaultPath.value = map['vault_path'] || '';
      kikoFolder.value = map['vault_kiko_folder'] || 'KikoAI';
      vaultAttachmentsFolder.value = map['vault_attachments_folder'] || 'attachments';
    }
  } catch (err) {
    console.error('Failed to load vault config:', err);
  }
}

async function selectVaultDirectory() {
  try {
    const res = await window.electron.vault.selectDirectory();
    if (res.success && res.path) {
      vaultPath.value = res.path;
    }
  } catch (err: any) {
    showNotification('选择目录失败: ' + err.message, 'error');
  }
}

async function saveVaultConfig() {
  if (!vaultPath.value) {
    showNotification('请先选择笔记仓库目录', 'error');
    return;
  }
  vaultIsLoading.value = true;
  try {
    // 设置仓库路径
    const setRes = await window.electron.vault.setVaultPath(vaultPath.value);
    if (!setRes.success) {
      showNotification('设置仓库失败: ' + setRes.error, 'error');
      return;
    }
    // 同步附件目录名到主进程内存（持久化在下方统一写入 db）
    const folderRes = await window.electron.vault.setAttachmentsFolder(vaultAttachmentsFolder.value);
    if (!folderRes.success) {
      showNotification('设置附件目录名失败: ' + folderRes.error, 'error');
      return;
    }
    // 持久化到数据库
    const entries = [
      ['vault_path', vaultPath.value],
      ['vault_kiko_folder', kikoFolder.value],
      ['vault_attachments_folder', folderRes.folder || vaultAttachmentsFolder.value],
    ];
    for (const [key, value] of entries) {
      await window.electron.db.query(
        'INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)',
        [key, value]
      );
    }
    // 刷新状态
    vaultReady.value = true;
    const notesRes = await window.electron.vault.listNotes();
    if (notesRes.success) vaultNoteCount.value = notesRes.notes?.length || 0;
    showNotification('笔记仓库配置已保存', 'success');
  } catch (err: any) {
    showNotification('保存失败: ' + err.message, 'error');
  } finally {
    vaultIsLoading.value = false;
  }
}

// --- Workspace Logic ---
const workspacePath = ref('');
const workspaceSubdirPolicy = ref('by_type');
const workspaceMaxFileSize = ref(50);
const workspaceDownloadTimeout = ref(30);
const workspaceReady = ref(false);
const workspaceIsLoading = ref(false);
const workspaceFileCount = ref(0);

/** 工作空间名：取路径末段，未选择时回退文案 */
const workspaceName = computed(() => {
  const parts = workspacePath.value.trim().split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : '工作空间';
});

/**
 * 存放规则的目录预览：直接展示该策略会生成什么目录，
 * 让"策略下拉"这种抽象选项变成可被看见的结构。
 */
const workspaceSubdirRows = computed(() => {
  const policy = workspaceSubdirPolicy.value;

  if (policy === 'by_date') {
    const fmt = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const now = new Date();
    const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    return [
      { branch: '├─', path: `${fmt(now)}/`, note: '本月', muted: false },
      { branch: '├─', path: `${fmt(prev)}/`, note: '上月', muted: false },
      { branch: '└─', path: '……', note: '按月归档', muted: true },
    ];
  }

  if (policy === 'flat') {
    return [
      { branch: '└─', path: '（不创建子目录）', note: '文件直接存放在根目录', muted: true },
    ];
  }

  // by_type：与 electron/workspace-service.ts 的 TYPE_DIR_MAP 保持一致
  return [
    { branch: '├─', path: 'images/', note: '图片', muted: false },
    { branch: '├─', path: 'documents/', note: '文档', muted: false },
    { branch: '├─', path: 'audio/', note: '音频', muted: false },
    { branch: '├─', path: 'videos/', note: '视频', muted: false },
    { branch: '└─', path: 'other/', note: '其他', muted: false },
  ];
});

/** 工作空间与笔记仓库路径是否重叠（相同或互相包含），用于页脚提示 */
const workspaceOverlapsVault = computed(() => {
  const norm = (p: string) =>
    p.trim().replace(/[\\/]+/g, '\\').replace(/\\+$/, '').toLowerCase();
  const ws = norm(workspacePath.value);
  const vault = norm(vaultPath.value);
  if (!ws || !vault) return false;
  return ws === vault || ws.startsWith(`${vault}\\`) || vault.startsWith(`${ws}\\`);
});

async function loadWorkspaceConfig() {
  try {
    workspaceReady.value = await window.electron.workspace.isReady();
    if (workspaceReady.value) {
      workspacePath.value = (await window.electron.workspace.getPath()) || '';
    }
    /* 从数据库读取详细配置 */
    const rows = await window.electron.db.query(
      'SELECT key, value FROM app_settings WHERE key IN (?, ?, ?, ?)',
      ['workspace_path', 'workspace_subdir_policy', 'workspace_max_file_size', 'workspace_download_timeout']
    );
    const map: Record<string, string> = {};
    for (const row of rows) map[row.key] = row.value;
    if (map['workspace_path']) workspacePath.value = map['workspace_path'];
    if (map['workspace_subdir_policy']) workspaceSubdirPolicy.value = map['workspace_subdir_policy'];
    if (map['workspace_max_file_size']) workspaceMaxFileSize.value = parseInt(map['workspace_max_file_size'], 10);
    if (map['workspace_download_timeout']) workspaceDownloadTimeout.value = parseInt(map['workspace_download_timeout'], 10);

    /* 统计文件数 */
    if (workspaceReady.value) {
      const res = await window.electron.workspace.listFiles();
      if (res.success) workspaceFileCount.value = res.files?.length || 0;
    }
  } catch (err) {
    console.error('Failed to load workspace config:', err);
  }
}

async function selectWorkspaceDirectory() {
  try {
    const res = await window.electron.workspace.selectDirectory();
    if (res.success && res.path) {
      workspacePath.value = res.path;
    }
  } catch (err: any) {
    showNotification('选择目录失败: ' + err.message, 'error');
  }
}

async function saveWorkspaceConfig() {
  if (!workspacePath.value) {
    showNotification('请先选择工作空间目录', 'error');
    return;
  }
  workspaceIsLoading.value = true;
  try {
    /* 设置到内存 */
    const setRes = await window.electron.workspace.setPath(
      workspacePath.value,
      workspaceSubdirPolicy.value,
      workspaceMaxFileSize.value,
      workspaceDownloadTimeout.value,
    );
    if (!setRes.success) {
      showNotification('设置工作空间失败: ' + setRes.error, 'error');
      return;
    }
    /* 持久化到数据库 */
    const entries = [
      ['workspace_path', workspacePath.value],
      ['workspace_subdir_policy', workspaceSubdirPolicy.value],
      ['workspace_max_file_size', String(workspaceMaxFileSize.value)],
      ['workspace_download_timeout', String(workspaceDownloadTimeout.value)],
    ];
    for (const [key, value] of entries) {
      await window.electron.db.query(
        'INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)',
        [key, value]
      );
    }
    /* 刷新状态 */
    workspaceReady.value = true;
    const res = await window.electron.workspace.listFiles();
    if (res.success) workspaceFileCount.value = res.files?.length || 0;
    showNotification('工作空间配置已保存', 'success');
  } catch (err: any) {
    showNotification('保存失败: ' + err.message, 'error');
  } finally {
    workspaceIsLoading.value = false;
  }
}

// --- Knowledge Base Logic ---
async function loadKBConfig() {
  try {
    const [foldersRes, statsRes] = await Promise.all([
      window.electron.kb.getFolders(),
      window.electron.kb.stats(),
    ]);
    
    if (foldersRes.success && foldersRes.folders) {
      kbFolders.value = foldersRes.folders;
    }
    if (statsRes.success && statsRes.stats) {
      kbStats.value = statsRes.stats;
    }
  } catch (err) {
    console.error('Failed to load KB config:', err);
  }
}

async function kbFetchFolders() {
  kbIsLoading.value = true;
  kbAvailableFolders.value = [];
  try {
    const res = await window.electron.kb.fetchFolders();
    if (res.success) {
      if (res.folders && res.folders.length > 0) {
        kbAvailableFolders.value = res.folders;
      } else {
        showNotification('未找到任何文件夹。可能原因：所有笔记都在根目录下，或仓库中没有子文件夹', 'info');
      }
    } else {
      showNotification('获取文件夹失败: ' + (res.error || '未知错误'), 'error');
    }
  } catch (err: any) {
    console.error('Failed to fetch folders:', err);
    showNotification('获取文件夹失败: ' + (err.message || '未知错误'), 'error');
  } finally {
    kbIsLoading.value = false;
  }
}

// --- 知识库目录树 ---
/** 已保存目录的「直属数量」映射，用于行尾篇数展示（扫描后为子树合计） */
const kbCountMap = computed(() => {
  const map = new Map<string, number>();
  kbFolders.value.forEach(f => map.set(f.path, f.note_count || 0));
  return map;
});

/**
 * 锚点目录：真正写入 kb_folders 的顶层目录。
 * 新语义下勾选父级 = 纳入整棵子树，因此锚点之间不允许存在祖先关系；
 * 历史数据里的父子同选会在这里被过滤掉（后端扫描时也会同步降级）。
 */
const kbAnchors = computed<string[]>(() => {
  const selected = kbFolders.value.filter(f => f.is_selected === 1).map(f => f.path).sort();
  return selected.filter(p => !selected.some(other => other !== p && p.startsWith(other + '/')));
});

/** 目录树：由仓库返回的扁平路径逐级补齐祖先后挂成树 */
const kbTree = computed<KBTreeNode[]>(() => {
  const roots: KBTreeNode[] = [];
  const map = new Map<string, KBTreeNode>();

  kbAvailableFolders.value.slice().sort().forEach(path => {
    if (map.has(path)) return;
    const segments = path.split('/');
    let acc = '';
    let parent: KBTreeNode | null = null;

    segments.forEach((seg, index) => {
      acc = acc ? `${acc}/${seg}` : seg;
      let node = map.get(acc);
      if (!node) {
        // 中间层级若不在列表里（理论上不会），也补一个节点，保证断链路径可见
        node = { path: acc, name: seg, depth: index, parent: parent ? parent.path : null, children: [] };
        map.set(acc, node);
        if (parent) parent.children.push(node);
        else roots.push(node);
      }
      parent = node;
    });
  });

  return roots;
});

const kbNodeMap = computed(() => {
  const map = new Map<string, KBTreeNode>();
  const walk = (nodes: KBTreeNode[]) => {
    nodes.forEach(node => {
      map.set(node.path, node);
      walk(node.children);
    });
  };
  walk(kbTree.value);
  return map;
});

/** 该路径是否已被某个锚点覆盖（自身或祖先被选中） */
function kbIsCovered(path: string): boolean {
  return kbAnchors.value.some(a => path === a || path.startsWith(a + '/'));
}

/** 三态推导：全选 / 部分选中 / 未选 */
function kbStateOf(node: KBTreeNode): 'on' | 'half' | 'off' {
  if (kbIsCovered(node.path)) return 'on';
  return node.children.some(child => kbStateOf(child) !== 'off') ? 'half' : 'off';
}

/** 搜索命中集合（含命中项的祖先链），空搜索返回 null 表示不过滤 */
const kbMatchedPaths = computed<Set<string> | null>(() => {
  const term = kbSearchTerm.value.trim().toLowerCase();
  if (!term) return null;

  const matched = new Set<string>();
  kbNodeMap.value.forEach(node => {
    if (!node.name.toLowerCase().includes(term)) return;
    let cur: KBTreeNode | undefined = node;
    while (cur) {
      matched.add(cur.path);
      cur = cur.parent ? kbNodeMap.value.get(cur.parent) : undefined;
    }
  });
  return matched;
});

/** 过滤后的可见行：折叠态在搜索时被忽略，保证命中项一定可见 */
const kbTreeRows = computed<KBTreeRow[]>(() => {
  const matched = kbMatchedPaths.value;
  if (matched && matched.size === 0) return [];

  const rows: KBTreeRow[] = [];
  const walk = (nodes: KBTreeNode[]) => {
    nodes.forEach(node => {
      if (matched && !matched.has(node.path)) return;

      const collapsed = !matched && kbCollapsed.value.includes(node.path);
      rows.push({
        path: node.path,
        name: node.name,
        depth: node.depth,
        hasChildren: node.children.length > 0,
        collapsed,
        state: kbStateOf(node),
        isAnchor: kbAnchors.value.includes(node.path),
        isMatch: !!kbSearchTerm.value.trim() && node.name.toLowerCase().includes(kbSearchTerm.value.trim().toLowerCase()),
        count: kbCountMap.value.get(node.path) || 0,
      });

      if (!collapsed && node.children.length > 0) walk(node.children);
    });
  };
  walk(kbTree.value);
  return rows;
});

/** 已选目录覆盖的笔记总数（锚点的 note_count 扫描后即为子树合计） */
const kbCoveredCount = computed(() =>
  kbAnchors.value.reduce((sum, path) => sum + (kbCountMap.value.get(path) || 0), 0)
);

/** chips 文案：深层目录补上父级一段，避免同名目录无法区分 */
function kbChipLabel(path: string): string {
  const segments = path.split('/');
  return segments.length > 1 ? segments.slice(-2).join('/') : path;
}

/** 取 from → to 的路径链（含两端） */
function kbPathChain(from: string, to: string): string[] {
  const chain = [from];
  let acc = from;
  to.slice(from.length + 1).split('/').forEach(seg => {
    acc = `${acc}/${seg}`;
    chain.push(acc);
  });
  return chain;
}

/** 兄弟分支全部为锚点时向上合并，避免 chips 被同级目录塞满 */
function kbMergeUp(set: Set<string>) {
  let changed = true;
  while (changed) {
    changed = false;
    [...set].forEach(anchor => {
      const node = kbNodeMap.value.get(anchor);
      if (!node || node.children.length === 0) return;
      if (node.children.every(child => set.has(child.path))) {
        set.delete(anchor);
        set.add(node.path);
        changed = true;
      }
    });
  }
}

/** 取消某个路径的覆盖：若它被祖先锚点包含，则把链外分支还原成锚点 */
function kbDeselectPath(set: Set<string>, path: string) {
  const cover = [...set].find(a => path === a || path.startsWith(a + '/'));
  if (!cover) return;

  set.delete(cover);
  const chain = kbPathChain(cover, path);
  for (let i = 0; i < chain.length - 1; i++) {
    const parent = kbNodeMap.value.get(chain[i]);
    const nextPath = chain[i + 1];
    parent?.children.forEach(child => {
      if (child.path !== nextPath) set.add(child.path);
    });
  }
  kbMergeUp(set);
}

/** 持久化锚点集合：只写顶层目录，之前选中但不再是锚点的目录统一置为未选 */
async function kbApplyAnchors(next: string[]) {
  const nextSet = new Set(next);
  const entries: KBFolderItem[] = next.map(path => ({
    path,
    name: path.split('/').pop() || path,
    is_selected: 1,
  }));

  kbFolders.value
    .filter(f => f.is_selected === 1 && !nextSet.has(f.path))
    .forEach(f => entries.push({ path: f.path, name: f.name, is_selected: 0 }));

  if (entries.length === 0) return;

  try {
    const res = await window.electron.kb.saveFolders(entries);
    if (res.success) await loadKBConfig();
    else showNotification('保存失败: ' + res.error, 'error');
  } catch (err: any) {
    showNotification('保存失败: ' + err.message, 'error');
  }
}

/** 点击目录行：已全选则取消（必要时拆分），否则整棵子树纳入 */
async function kbToggleFolder(path: string) {
  const node = kbNodeMap.value.get(path);
  if (!node) return;

  const next = new Set(kbAnchors.value);
  if (kbStateOf(node) === 'on') {
    kbDeselectPath(next, path);
  } else {
    // 选中父级前清掉子树内已有锚点，保持锚点互不嵌套
    [...next].forEach(a => {
      if (a === path || a.startsWith(path + '/')) next.delete(a);
    });
    next.add(path);
  }
  await kbApplyAnchors([...next]);
}

/** 从 chips 上移除某个已选目录 */
async function kbRemoveAnchor(path: string) {
  const next = new Set(kbAnchors.value);
  next.delete(path);
  await kbApplyAnchors([...next]);
}

function kbToggleCollapse(path: string) {
  kbCollapsed.value = kbCollapsed.value.includes(path)
    ? kbCollapsed.value.filter(p => p !== path)
    : [...kbCollapsed.value, path];
}

function kbExpandAll() {
  kbCollapsed.value = [];
}

function kbCollapseAll() {
  kbCollapsed.value = [...kbNodeMap.value.keys()].filter(path => {
    const node = kbNodeMap.value.get(path);
    return !!node && node.children.length > 0;
  });
}

async function kbScanNotes() {
  kbIsScanning.value = true;
  try {
    const res = await window.electron.kb.scanNotes();
    if (res.success) {
      let msg = `扫描完成！发现 ${res.totalNotes} 篇笔记，其中 ${res.newNotes} 篇为新笔记`;
      if (res.deletedNotes && res.deletedNotes > 0) {
        msg += `，已清理 ${res.deletedNotes} 篇已删除的笔记`;
      }
      showNotification(msg, 'success');
      await loadKBConfig();
    } else {
      showNotification('扫描失败: ' + res.error, 'error');
    }
  } catch (err: any) {
    showNotification('扫描失败: ' + err.message, 'error');
  } finally {
    kbIsScanning.value = false;
  }
}
</script>

<template>
  <div class="settings-page">
    <!-- 设置页顶部 tab：独立于侧栏的下划线导航（persona demo 语言） -->
    <nav class="settings-topbar">
      <div class="tabs">
        <div 
          class="tab-item" 
          :class="{ active: activeTab === 'profiles' }"
          @click="activeTab = 'profiles'"
        >
          人格配置
        </div>
        <div 
          class="tab-item" 
          :class="{ active: activeTab === 'providers' }"
          @click="activeTab = 'providers'"
        >
          模型服务商
        </div>
        <div 
          class="tab-item" 
          :class="{ active: activeTab === 'vault' }"
          @click="activeTab = 'vault'"
        >
          笔记仓库
        </div>
        <div
          class="tab-item"
          :class="{ active: activeTab === 'workspace' }"
          @click="activeTab = 'workspace'"
        >
          工作空间
        </div>
        <div 
          class="tab-item" 
          :class="{ active: activeTab === 'knowledge' }"
          @click="activeTab = 'knowledge'"
        >
          知识库配置
        </div>
        <div
          class="tab-item"
          :class="{ active: activeTab === 'toolbox' }"
          @click="activeTab = 'toolbox'"
        >
          工具箱
        </div>
        <div
          class="tab-item"
          :class="{ active: activeTab === 'cache' }"
          @click="activeTab = 'cache'"
        >
          缓存管理
        </div>
        <div
          class="tab-item"
          :class="{ active: activeTab === 'mcp' }"
          @click="activeTab = 'mcp'"
        >
          MCP 服务
        </div>
        <div
          class="tab-item"
          :class="{ active: activeTab === 'general' }"
          @click="activeTab = 'general'"
        >
          通用
        </div>
      </div>
    </nav>

    <div class="settings-content">
      <!-- Tab 1: Personality Profiles -->
      <section v-if="activeTab === 'profiles'" class="settings-section persona-section">
        <!-- 页头：标题 + 副标题 + 主行动（demo page-header 语言） -->
        <header>
          <div class="page-header-text">
            <h3>人格配置</h3>
            <p class="page-sub">每个人格方案定义了 AI 的系统提示词和行为参数，切换方案即可改变 AI 的"人格"风格。</p>
          </div>
          <button class="btn-primary" @click="openNewProfileForm">
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M12 5v14M5 12h14" stroke-linecap="round"/></svg>
            新建方案
          </button>
        </header>

        <!-- 筛选栏：分段控件复用 .mode-toggle 视觉，右侧为操作提示 -->
        <div class="persona-toolbar">
          <div class="mode-toggle persona-filter">
            <button :class="{ active: profileFilter === 'all' }" @click="profileFilter = 'all'">
              全部 ({{ profileCounts.all }})
            </button>
            <button :class="{ active: profileFilter === 'builtin' }" @click="profileFilter = 'builtin'">
              内置 ({{ profileCounts.builtin }})
            </button>
            <button :class="{ active: profileFilter === 'custom' }" @click="profileFilter = 'custom'">
              自定义 ({{ profileCounts.custom }})
            </button>
          </div>
          <p class="persona-hint">点击「切换上岗」更换当前人格，点击工牌主体查看或编辑提示词</p>
        </div>

        <div v-if="filteredProfiles.length > 0" class="profiles-list">
          <div
            v-for="p in filteredProfiles"
            :key="p.id"
            class="persona-badge"
            :class="{ active: p.is_active }"
          >
            <!-- 工牌顶栏：PASS 字标 + 挂绳孔 + 编号 -->
            <div class="badge-strip">
              <span class="badge-pass">KIKOAI PASS</span>
              <span class="badge-slot" aria-hidden="true"></span>
              <span class="badge-code">{{ badgeCode(p.id) }}</span>
            </div>

            <!-- 工牌主体：证件相框 + 身份信息（点击整块编辑） -->
            <div class="badge-body" @click="openEditProfileForm(p)">
              <div class="badge-photo-col">
                <div class="badge-photo">
                  <span class="badge-emoji">{{ p.avatar || '🤖' }}</span>
                  <span class="badge-role">{{ badgeRole(p) }}</span>
                </div>
                <div class="badge-photo-foot">
                  <span class="badge-barcode" aria-hidden="true">
                    <i v-for="n in 7" :key="n"></i>
                  </span>
                  <span class="badge-kind" :class="{ custom: !p.is_builtin }">{{ p.is_builtin ? '内置' : '自定义' }}</span>
                </div>
              </div>

              <div class="badge-info">
                <div class="badge-name-row">
                  <h4 :title="p.name">{{ p.name }}</h4>
                  <!-- 在岗：勾选圆标；待命：切换按钮 -->
                  <span v-if="p.is_active" class="badge-on" title="当前使用中">
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><path d="M20 6L9 17l-5-5" stroke-linecap="round" stroke-linejoin="round"/></svg>
                  </span>
                  <button v-else class="chip chip-sm badge-use" @click.stop="activateProfile(p.id)">切换上岗</button>
                </div>
                <span v-if="p.is_active" class="badge-stamp">● 在岗使用中</span>
                <span v-else class="badge-standby">○ 待命中</span>
                <p class="badge-desc" :title="p.description">{{ p.description || '暂无描述' }}</p>
              </div>
            </div>

            <!-- 打孔分隔线 + 参数规格 + 操作组 -->
            <div class="perf-divider">
              <div class="badge-spec" :title="`随机性 T=${p.temperature} · 最大输出 M=${p.max_tokens === 0 ? '不限' : p.max_tokens}`">
                <span class="temp-dots">
                  <i v-for="n in 5" :key="n" :class="{ lit: n <= badgeTempLevel(p.temperature) }"></i>
                </span>
                <span class="spec-text">T {{ p.temperature }} · M {{ p.max_tokens === 0 ? '不限' : p.max_tokens }}</span>
              </div>
              <div class="badge-actions">
                <button class="icon-btn" title="编辑" @click="openEditProfileForm(p)">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M4 20h4l11-11a2.1 2.1 0 0 0-3-3L5 17v3z" stroke-linejoin="round"/></svg>
                </button>
                <button class="icon-btn" title="复制" @click="duplicateProfile(p.id)">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
                </button>
                <button v-if="!p.is_builtin" class="icon-btn danger" title="删除" @click="deleteProfile(p.id)">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2m-9 0l1 13a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-13" stroke-linecap="round" stroke-linejoin="round"/></svg>
                </button>
              </div>
            </div>
          </div>
        </div>

        <!-- 空状态：筛选无结果 / 完全没有自定义人格 两种文案 -->
        <div v-else class="empty-state">
          <span class="face">·︿·</span>
          <span class="title">{{ profileFilter === 'custom' ? '还没有自定义人格工牌' : '暂无匹配的人格工牌' }}</span>
          <span class="hint">{{ profileFilter === 'custom' ? '点击右上角「新建方案」签发第一张自定义工牌' : '换个筛选条件，或新建一个人格方案' }}</span>
        </div>
      </section>

      <!-- Tab 2: Providers -->
      <section v-if="activeTab === 'providers'" class="settings-section">
        <header>
          <div class="page-header-text">
            <h3>模型服务商管理</h3>
            <p class="page-sub">配置大语言模型 API 接入网关。同一时间只有一个服务商处于启用状态，切换即切换对话使用的网关。</p>
          </div>
          <button class="btn-primary" @click="openAddForm">
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M12 5v14M5 12h14" stroke-linecap="round"/></svg>
            添加服务商
          </button>
        </header>

        <div v-if="providerCards.length > 0" class="providers-list">
          <div
            v-for="p in providerCards"
            :key="p.id"
            class="provider-card"
            :class="{ active: p.is_active }"
          >
            <!-- 顶栏：协议字标 + 网关编号 + 启用状态 -->
            <div class="provider-strip">
              <span class="provider-proto" :title="p.gateway">{{ p.gateway }}</span>
              <span class="provider-code">{{ p.code }}</span>
              <span class="provider-state">
                <i></i>{{ p.is_active ? '已启用' : '未启用' }}
              </span>
            </div>

            <!-- 主体：网关标识 + 名称 + 开关 / 接口地址 / 模型 chips -->
            <div class="provider-body">
              <div class="provider-id-row">
                <div class="provider-avatar">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M7 10h4M7 14h10"/></svg>
                </div>
                <div class="provider-id-text">
                  <h4 :title="p.name">{{ p.name }}</h4>
                  <span class="provider-model-count">{{ p.modelsList.length }} 个模型</span>
                </div>
                <!-- 开关：顶栏已有状态文案，label 文字仅供读屏 -->
                <label class="switch provider-switch" :title="p.is_active ? '停用该网关' : '启用该网关'">
                  <input type="checkbox" :checked="!!p.is_active" @change="toggleActive(p)">
                  <span class="slider"></span>
                  <span class="label-text">{{ p.is_active ? '已启用' : '未启用' }}</span>
                </label>
              </div>

              <!-- 接口地址：单行截断 + 复制 -->
              <div class="provider-endpoint">
                <span class="endpoint-tag">URL</span>
                <span class="endpoint-text" :title="p.base_url">{{ p.base_url }}</span>
                <button class="endpoint-copy" title="复制接口地址" @click="copyBaseUrl(p.base_url)">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
                </button>
              </div>

              <!-- 模型矩阵：最多 3 个 + 剩余计数（固定高度保证卡片等高） -->
              <div class="provider-models">
                <template v-if="p.modelsList.length > 0">
                  <span v-for="m in p.modelsList.slice(0, 3)" :key="m" class="model-chip" :title="m">{{ m }}</span>
                  <span
                    v-if="p.modelsList.length > 3"
                    class="model-chip more"
                    :title="p.modelsList.slice(3).join(', ')"
                  >+{{ p.modelsList.length - 3 }}</span>
                </template>
                <span v-else class="model-empty">未配置模型</span>
              </div>
            </div>

            <!-- 打孔页脚：状态提示 + 操作组 -->
            <div class="provider-foot perf-divider">
              <span class="provider-foot-hint">{{ p.is_active ? '当前对话使用此网关' : '待命网关' }}</span>
              <div class="provider-actions">
                <button class="icon-btn" title="编辑" @click="editProvider(p)">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M4 20h4l11-11a2.1 2.1 0 0 0-3-3L5 17v3z" stroke-linejoin="round"/></svg>
                </button>
                <button class="icon-btn danger" title="删除" @click="deleteProvider(p.id)">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2m-9 0l1 13a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-13" stroke-linecap="round" stroke-linejoin="round"/></svg>
                </button>
              </div>
            </div>
          </div>
        </div>

        <!-- 空状态 -->
        <div v-else class="empty-state">
          <span class="face">·︿·</span>
          <span class="title">还没有配置模型服务商</span>
          <span class="hint">点击右上角「添加服务商」接入第一个 API 网关</span>
        </div>
      </section>

      <!-- Tab 3: 笔记仓库（档案柜隐喻：顶栏铭牌 + 柜格字段 + 结构预览 + 撕线页脚） -->
      <section v-if="activeTab === 'vault'" class="settings-section vault-section">
        <header>
          <div class="page-header-text">
            <h3>笔记仓库</h3>
            <p class="page-sub">指定本地 Markdown 目录作为你的知识仓库。笔记与附件全部保存在自己的磁盘上。</p>
          </div>
        </header>

        <div class="config-card" :class="{ 'is-empty': !vaultReady }">
          <!-- 顶栏：档案柜字标 + 就绪状态 + 笔记数 -->
          <div class="config-strip">
            <span class="strip-brand">NOTE VAULT</span>
            <span class="strip-state"><i></i>{{ vaultReady ? '已就绪' : '未配置仓库' }}</span>
            <span class="strip-count">{{ vaultReady ? vaultNoteCount + ' 篇笔记' : '尚无笔记' }}</span>
          </div>

          <div class="config-body">
            <!-- 身份区：点阵图标牌 + 仓库名（路径末段）+ 完整路径 -->
            <div class="config-id">
              <div class="icon-plate">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8"/><path d="M10 12h4"/></svg>
              </div>
              <div class="config-id-text">
                <div class="config-name-row">
                  <h4 :title="vaultName">{{ vaultReady ? vaultName : '未选择仓库' }}</h4>
                  <span class="config-tag">Obsidian 兼容</span>
                </div>
                <span class="config-path" :title="vaultPath">{{ vaultPath || '尚未选择目录' }}</span>
              </div>
            </div>

            <!-- 三个柜格字段：01 仓库 / 02 Kiko 文件夹 / 03 附件目录 -->
            <div class="config-fields">
              <div class="config-field">
                <div class="config-field-label"><span class="field-no">01</span>仓库目录</div>
                <div class="config-field-row">
                  <input
                    v-model="vaultPath"
                    class="form-input config-path-input"
                    placeholder="选择笔记仓库目录…"
                    readonly
                  >
                  <button class="btn-cancel" @click="selectVaultDirectory">更换目录</button>
                </div>
                <p class="config-hint">包含 Markdown 笔记的本地目录，支持直接指向 Obsidian Vault。</p>
              </div>

              <div class="config-field-grid">
                <div class="config-field">
                  <div class="config-field-label"><span class="field-no">02</span>Kiko 文件夹</div>
                  <input v-model="kikoFolder" class="form-input" placeholder="KikoAI">
                  <p class="config-hint">AI 新建的笔记保存到此子目录。</p>
                </div>
                <div class="config-field">
                  <div class="config-field-label"><span class="field-no">03</span>附件目录</div>
                  <input v-model="vaultAttachmentsFolder" class="form-input" placeholder="attachments">
                  <p class="config-hint">图片与附件的统一落点，兼容 Obsidian。</p>
                </div>
              </div>
            </div>

            <!-- 目录结构预览：让三个字段组合出的结构可被直接看见 -->
            <div class="config-tree-block">
              <div class="config-tree-head">目录结构预览</div>
              <div v-if="vaultTreeRows.length" class="config-tree">
                <div v-for="(row, i) in vaultTreeRows" :key="i" class="tree-row">
                  <span class="tree-branch">{{ row.branch }}</span>
                  <span class="tree-path" :class="{ 'is-note': row.muted }">{{ row.path }}</span>
                  <span class="tree-cmt">{{ row.note }}</span>
                </div>
              </div>
              <p v-else class="config-tree-empty">选择仓库目录后，这里会显示实际生成的目录结构</p>
            </div>
          </div>

          <!-- 撕线页脚：本地存储声明与保存动作同处 -->
          <div class="perf-divider config-foot">
            <span class="config-foot-note">
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6.4"/><path d="m5.2 8.3 2 2 3.6-4.2"/></svg>
              全部数据保存在本地磁盘，不上传云端
            </span>
            <button
              class="btn-primary"
              :disabled="vaultIsLoading || !vaultPath.trim()"
              @click="saveVaultConfig"
            >
              {{ vaultIsLoading ? '保存中…' : '保存配置' }}
            </button>
          </div>
        </div>
      </section>

      <!-- Tab 4: 工作空间（与笔记仓库同一套档案柜语言：铭牌 + 柜格字段 + 结构预览 + 撕线页脚） -->
      <section v-if="activeTab === 'workspace'" class="settings-section workspace-section">
        <header>
          <div class="page-header-text">
            <h3>工作空间</h3>
            <p class="page-sub">Agent 下载与生成的文件存放在此。建议与笔记仓库分开，避免混在一起。</p>
          </div>
        </header>

        <div class="config-card" :class="{ 'is-empty': !workspaceReady }">
          <!-- 顶栏：字标 + 就绪状态 + 文件数 -->
          <div class="config-strip">
            <span class="strip-brand">WORKSPACE</span>
            <span class="strip-state"><i></i>{{ workspaceReady ? '已就绪' : '未配置工作空间' }}</span>
            <span class="strip-count">{{ workspaceReady ? workspaceFileCount + ' 个文件' : '暂无文件' }}</span>
          </div>

          <div class="config-body">
            <!-- 身份区 -->
            <div class="config-id">
              <div class="icon-plate">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/><path d="M12 11v6M9 14h6"/></svg>
              </div>
              <div class="config-id-text">
                <div class="config-name-row">
                  <h4 :title="workspaceName">{{ workspaceReady ? workspaceName : '未选择目录' }}</h4>
                  <span class="config-tag">本地存储</span>
                </div>
                <span class="config-path" :title="workspacePath">{{ workspacePath || '尚未选择目录' }}</span>
              </div>
            </div>

            <!-- 柜格字段 -->
            <div class="config-fields">
              <div class="config-field">
                <div class="config-field-label"><span class="field-no">01</span>工作空间目录</div>
                <div class="config-field-row">
                  <input
                    v-model="workspacePath"
                    class="form-input config-path-input"
                    placeholder="选择工作空间目录…"
                    readonly
                  >
                  <button class="btn-cancel" @click="selectWorkspaceDirectory">更换目录</button>
                </div>
                <p class="config-hint">Agent 下载与生成的文件都保存到这里。</p>
              </div>

              <div class="config-field">
                <div class="config-field-label"><span class="field-no">02</span>存放规则</div>
                <select v-model="workspaceSubdirPolicy" class="form-select">
                  <option value="by_type">按文件类型（images / documents / audio / videos / other）</option>
                  <option value="by_date">按日期（年月归档）</option>
                  <option value="flat">平铺（不分子目录）</option>
                </select>
                <!-- 规则预览：把抽象下拉变成可见的目录结构 -->
                <div class="config-tree-block">
                  <div class="config-tree-head">规则预览</div>
                  <div class="config-tree">
                    <div v-for="(row, i) in workspaceSubdirRows" :key="i" class="tree-row">
                      <span class="tree-branch">{{ row.branch }}</span>
                      <span class="tree-path" :class="{ 'is-note': row.muted }">{{ row.path }}</span>
                      <span class="tree-cmt">{{ row.note }}</span>
                    </div>
                  </div>
                </div>
              </div>

              <div class="config-field-grid">
                <div class="config-field">
                  <div class="config-field-label"><span class="field-no">03</span>单文件上限</div>
                  <div class="config-unit-row">
                    <input
                      type="number"
                      v-model.number="workspaceMaxFileSize"
                      class="form-input"
                      min="1"
                      max="500"
                      placeholder="50"
                    >
                    <span class="config-unit">MB</span>
                  </div>
                  <p class="config-hint">超过此大小的文件会被拒绝保存。</p>
                </div>
                <div class="config-field">
                  <div class="config-field-label"><span class="field-no">04</span>下载超时</div>
                  <div class="config-unit-row">
                    <input
                      type="number"
                      v-model.number="workspaceDownloadTimeout"
                      class="form-input"
                      min="5"
                      max="300"
                      placeholder="30"
                    >
                    <span class="config-unit">秒</span>
                  </div>
                  <p class="config-hint">从 URL 下载文件的最长等待时间。</p>
                </div>
              </div>
            </div>
          </div>

          <!-- 撕线页脚：路径重叠提醒优先于常规说明 -->
          <div class="perf-divider config-foot">
            <span class="config-foot-note" :class="{ 'is-warn': workspaceOverlapsVault }">
              <svg v-if="workspaceOverlapsVault" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6.4"/><path d="M8 4.8v3.8M8 11.2h.01"/></svg>
              <svg v-else width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6.4"/><path d="m5.2 8.3 2 2 3.6-4.2"/></svg>
              {{ workspaceOverlapsVault ? '与笔记仓库目录重叠，建议分开存放' : '文件保存在本地，随时可在系统文件夹中查看' }}
            </span>
            <button
              class="btn-primary"
              :disabled="workspaceIsLoading || !workspacePath.trim()"
              @click="saveWorkspaceConfig"
            >
              {{ workspaceIsLoading ? '保存中…' : '保存配置' }}
            </button>
          </div>
        </div>
      </section>

      <!-- Tab 5: 知识库（索引卡盒：只圈定范围，索引动作在知识库页） -->
      <section v-if="activeTab === 'knowledge'" class="settings-section knowledge-section">
        <header>
          <div class="page-header-text">
            <h3>知识库配置</h3>
            <p class="page-sub">从笔记仓库中圈定要纳入知识库的目录。勾选父级即包含其下所有子目录的笔记。</p>
          </div>
        </header>

        <div class="config-card" :class="{ 'is-empty': kbAnchors.length === 0 }">
          <!-- 铭牌：本页只表达「圈定范围」，索引进展不在这一页 -->
          <div class="config-strip">
            <span class="strip-brand">KNOWLEDGE INDEX</span>
            <span class="strip-state"><i></i>{{ kbAnchors.length > 0 ? '目录已就绪' : '未选择目录' }}</span>
          </div>

          <div class="config-body">
            <!-- 身份区：来源指向笔记仓库 -->
            <div class="config-id">
              <div class="icon-plate">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 9h6M7 13h10"/></svg>
              </div>
              <div class="config-id-text">
                <div class="config-name-row">
                  <h4>知识库</h4>
                  <span class="config-tag">语义检索</span>
                </div>
                <span class="config-path">
                  来源：笔记仓库 <span class="kb-source-path">{{ vaultPath || '未配置' }}</span>
                </span>
              </div>
            </div>

            <!-- 指标条：只读统计，索引与检索不在这里操作 -->
            <div class="kb-metrics">
              <div class="kb-metric">
                <span class="kb-metric-value">{{ kbStats.folderCount }}</span>
                <span class="kb-metric-label">已选目录</span>
              </div>
              <div class="kb-metric">
                <span class="kb-metric-value">{{ kbStats.noteCount }}</span>
                <span class="kb-metric-label">纳入笔记</span>
              </div>
              <div class="kb-metric">
                <span class="kb-metric-value">{{ kbStats.indexedCount }}<span class="kb-metric-sub">/{{ kbStats.noteCount }}</span></span>
                <span class="kb-metric-label">已建索引</span>
              </div>
              <div class="kb-metric">
                <span class="kb-metric-value">{{ kbStats.totalWords.toLocaleString() }}</span>
                <span class="kb-metric-label">总字数</span>
              </div>
            </div>

            <!-- 职责说明：索引与检索属于知识库模块 -->
            <div class="kb-wayfinding">
              <span class="kb-wayfinding-line"></span>
              索引与检索在「知识库」页操作
            </div>

            <!-- 目录抽屉：工具栏 + 三态勾选树 + chips 汇总 -->
            <div class="kb-drawer">
              <div class="kb-drawer-head">
                <span class="kb-drawer-title">目录抽屉</span>
                <!-- 无目录可搜可折叠时收起工具栏控件，避免空操作 -->
                <span class="kb-drawer-sub" v-if="kbTreeRows.length > 0">父级半选表示仅部分子目录纳入</span>
                <span class="kb-drawer-spacer"></span>
                <div class="kb-search" v-if="kbTreeRows.length > 0">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m16.5 16.5 4 4"/></svg>
                  <input v-model="kbSearchTerm" class="kb-search-input" type="text" placeholder="搜索目录" autocomplete="off">
                </div>
                <button class="btn-cancel kb-mini" v-if="kbTreeRows.length > 0" @click="kbExpandAll">展开</button>
                <button class="btn-cancel kb-mini" v-if="kbTreeRows.length > 0" @click="kbCollapseAll">收起</button>
              </div>

              <div class="folder-list" v-if="kbTreeRows.length > 0">
                <div
                  v-for="row in kbTreeRows"
                  :key="row.path"
                  class="folder-item"
                  :class="[row.state, { anchor: row.isAnchor, hit: row.isMatch }]"
                  :style="{ paddingLeft: (10 + row.depth * 18) + 'px' }"
                  @click="kbToggleFolder(row.path)"
                >
                  <!-- 折叠箭头：无子目录时占位隐藏，保持勾选框对齐 -->
                  <button
                    class="folder-chev"
                    :class="{ collapsed: row.collapsed, leaf: !row.hasChildren }"
                    @click.stop="row.hasChildren && kbToggleCollapse(row.path)"
                  >
                    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 3.5 5 6.5 7.5 3.5"/></svg>
                  </button>
                  <!-- 纯 CSS 三态勾选框：实心=全选，横杠=部分 -->
                  <span class="folder-checkbox"></span>
                  <svg class="folder-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M4 5a2 2 0 0 1 2-2h4l2 2h6a1 1 0 0 1 1 1v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" stroke-linejoin="round"/></svg>
                  <span class="folder-name">{{ row.name }}</span>
                  <span class="folder-count" v-if="row.count > 0">{{ row.count }} 篇</span>
                </div>
              </div>
              <!-- 空状态：搜索无结果 / 目录未加载 两种文案 -->
              <div v-else class="empty-state">
                <span class="face">·︿·</span>
                <span class="title">{{ kbSearchTerm.trim() ? '没有匹配的目录' : '还没有可选目录' }}</span>
                <span class="hint">{{ kbSearchTerm.trim() ? '换个关键词试试，或清空搜索框' : '点击「获取文件夹」从笔记仓库加载目录列表' }}</span>
              </div>

              <div class="kb-summary" v-if="kbTreeRows.length > 0">
                <span class="kb-summary-label" v-if="kbAnchors.length > 0">已纳入</span>
                <div class="kb-chips">
                  <span v-for="path in kbAnchors" :key="path" class="kb-chip" :title="path">
                    <i class="dot"></i>{{ kbChipLabel(path) }}
                    <button class="kb-chip-x" title="移除" @click="kbRemoveAnchor(path)">×</button>
                  </span>
                  <span v-if="kbAnchors.length === 0" class="kb-summary-empty">尚未选择目录，点击上方树中的目录即可纳入</span>
                </div>
                <span class="kb-summary-count">覆盖 {{ kbCoveredCount }} 篇</span>
              </div>
            </div>
          </div>

          <!-- 撕线页脚：本页只做「同步」，不建索引 -->
          <div class="perf-divider config-foot">
            <span class="config-foot-note">
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6.4"/><path d="m5.2 8.3 2 2 3.6-4.2"/></svg>
              同步会把仓库中新增 / 删除的笔记更新到列表，不改变已有索引
            </span>
            <div class="config-foot-actions">
              <button class="btn-cancel" @click="kbFetchFolders" :disabled="kbIsLoading">
                {{ kbIsLoading ? '获取中…' : '获取文件夹' }}
              </button>
              <button class="btn-primary" @click="kbScanNotes" :disabled="kbIsScanning || kbAnchors.length === 0">
                {{ kbIsScanning ? '同步中…' : '同步仓库' }}
              </button>
            </div>
          </div>
        </div>
      </section>

      <!-- Tab 5: Toolbox -->
      <section v-if="activeTab === 'toolbox'" class="settings-section">
        <ToolboxManager />
      </section>

      <!-- Tab 7: Cache Management -->
      <section v-if="activeTab === 'cache'" class="settings-section">
        <!-- 页头：只留标题与说明，主行动移到单据撕线处 -->
        <header>
          <div class="page-header-text">
            <h3>缓存管理</h3>
            <p class="page-sub">清理运行时产生的缓存文件，为磁盘腾出空间。不会影响任何个人数据。</p>
          </div>
        </header>

        <!-- 盘点单：总量 → 量规 → 分类明细 → 撕线（影响声明 + 操作） -->
        <div class="cache-ledger">
          <div class="cache-strip">
            <span class="cache-strip-title">CACHE LEDGER</span>
            <span class="cache-strip-meta">
              {{ cacheCategories.length }} 类{{ cacheStatsTime ? ' · 统计于 ' + cacheStatsTime : '' }}
            </span>
          </div>

          <div class="cache-body">
            <!-- 总量 KPI -->
            <div class="cache-kpi-row">
              <span v-if="cacheIsLoading" class="cache-kpi-skeleton"></span>
              <span v-else class="cache-kpi">{{ formatCacheSize(cacheTotalBytes) }}</span>
              <span class="cache-kpi-label">可清理缓存</span>
            </div>

            <!-- 分段量规：hover 明细行时对应段加亮、其余压暗 -->
            <div v-if="cacheTotalBytes > 0" class="cache-gauge">
              <div
                v-for="(seg, i) in cacheSegments"
                :key="seg.id"
                class="cache-gauge-seg"
                :class="{ dim: hoverCacheId && hoverCacheId !== seg.id }"
                :style="{ width: seg.width + '%', background: cacheColor(i) }"
              ></div>
            </div>
            <p v-else class="cache-empty-note">
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m3.6 8.4 2.6 2.6 6.2-6.2"/></svg>
              {{ cacheIsLoading ? '正在统计缓存占用…' : '缓存很干净，暂无可清理内容' }}
            </p>

            <!-- 分类明细：图标牌 + 名称/说明 + 大小 + 占比 + 微型条 -->
            <div v-if="cacheCategories.length > 0" class="cache-rows">
              <div
                v-for="(c, i) in cacheCategories"
                :key="c.id"
                class="cache-row"
                @mouseenter="hoverCacheId = c.id"
                @mouseleave="hoverCacheId = ''"
              >
                <span class="cache-row-ic" v-html="CACHE_META[c.id]?.icon"></span>
                <div class="cache-row-main">
                  <div class="cache-row-top">
                    <span class="cache-row-name">{{ c.name }}</span>
                    <span class="cache-row-size">{{ formatCacheSize(c.sizeBytes) }}</span>
                  </div>
                  <p class="cache-row-desc">{{ c.desc }}</p>
                  <div class="cache-bar-row">
                    <div class="cache-mini">
                      <span
                        :style="{
                          width: Math.max(cachePercent(c), c.sizeBytes > 0 ? 2 : 0) + '%',
                          background: cacheColor(i),
                        }"
                      ></span>
                    </div>
                    <span class="cache-pct">{{ cachePercentText(c) }}</span>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <!-- 撕线页脚：影响声明与清理动作同处，减少误操作顾虑 -->
          <div class="cache-foot perf-divider">
            <span class="cache-safety">
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6.4"/><path d="m5.2 8.3 2 2 3.6-4.2"/></svg>
              聊天记录、笔记、记忆与配置不受影响
            </span>
            <button
              class="btn-primary"
              :disabled="cacheIsCleaning || cacheIsLoading || cacheTotalBytes === 0"
              @click="handleCacheCleanup"
            >
              {{ cacheIsCleaning ? '清理中…' : '一键清理' }}
            </button>
          </div>
        </div>
      </section>

      <!-- Tab 8: MCP 服务（独立组件，ToolboxManager 先例） -->
      <section v-if="activeTab === 'mcp'" class="settings-section">
        <McpSettings />
      </section>

      <!-- Tab 9: 通用 -->
      <section v-if="activeTab === 'general'" class="settings-section">
        <header>
          <div class="page-header-text">
            <h3>通用</h3>
            <p class="page-sub">应用启动与界面偏好。</p>
          </div>
        </header>

        <!-- 偏好登记卡：复用 .config-card 档案卡语言（铭牌 + 内容区），与知识库/笔记仓库页签一致 -->
        <div class="config-card general-card">
          <div class="config-strip">
            <span class="strip-brand">PREFERENCES</span>
            <span class="strip-state"><i></i>更改即时生效</span>
          </div>

          <div class="general-body">
            <div class="general-row">
              <div class="general-main">
                <h4>启动时进入仪表盘</h4>
                <p>开启后，应用启动直接落在仪表盘；关闭则回到聊天。</p>
              </div>
              <div class="general-control">
                <label class="switch" :title="startupDashboard ? '关闭后启动进入聊天' : '开启后启动进入仪表盘'">
                  <input
                    type="checkbox"
                    aria-label="启动时进入仪表盘"
                    :checked="startupDashboard"
                    @change="toggleStartupDashboard"
                  >
                  <span class="slider"></span>
                  <span class="label-text">{{ startupDashboard ? '已开启' : '已关闭' }}</span>
                </label>
              </div>
            </div>

            <!-- mini 待机窗口形态（P1）：写入主进程 app_settings.mini_form_factor -->
            <div class="general-row">
              <div class="general-main">
                <h4>mini 待机窗口</h4>
                <p>开启后，关闭主窗口会收起为常驻小窗。紧凑条贴近任务栏、信息最少；状态卡可看心跳与下次任务。选择「关闭」则不显示待机窗口，关闭主窗口直接退到托盘。</p>
              </div>
              <div class="general-control">
                <div class="mode-toggle mini-form-toggle" role="group" aria-label="mini 待机窗口形态">
                  <button
                    type="button"
                    :class="{ active: miniEnabled && miniForm === 'pill' }"
                    :aria-pressed="miniEnabled && miniForm === 'pill'"
                    @click="enableMini('pill')"
                  >紧凑条</button>
                  <button
                    type="button"
                    :class="{ active: miniEnabled && miniForm === 'card' }"
                    :aria-pressed="miniEnabled && miniForm === 'card'"
                    @click="enableMini('card')"
                  >状态卡</button>
                  <button
                    type="button"
                    :class="{ active: !miniEnabled }"
                    :aria-pressed="!miniEnabled"
                    @click="disableMini"
                  >关闭</button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- Footer: Version Info -->
      <footer class="settings-footer">
        <span class="version">KikoAI Agent v{{ appVersion }}</span>
        <span class="copyright">© 2025-2026 Moaono.com All rights reserved.</span>
      </footer>
    </div>

    <!-- Profile Modal -->
    <div v-if="showProfileForm" class="modal-overlay">
      <div class="modal-card profile-modal">
        <h3>{{ editingProfile ? '编辑人格方案' : '新建人格方案' }}</h3>

        <div class="form-field">
          <label>头像标识</label>
          <div class="avatar-picker">
            <span
              v-for="emoji in ['🤖', '✨', '🔧', '🌸', '📚', '💎', '🎨', '🧙', '🐱', '🎭', '🌟', '🦊']"
              :key="emoji"
              class="avatar-option"
              :class="{ selected: profileForm.avatar === emoji }"
              @click="profileForm.avatar = emoji"
            >{{ emoji }}</span>
          </div>
        </div>

        <div class="form-field">
          <label>方案名称</label>
          <input v-model="profileForm.name" class="form-input" placeholder="例如: 温柔陪伴">
        </div>

        <!-- 工牌编号与岗位：纯前端派生，只读展示，让用户知道这张牌在列表中的身份 -->
        <div class="badge-meta-line">
          <span>工牌编号</span>
          <span class="badge-meta-code">{{ profileBadgeMeta.code }}</span>
          <span class="badge-meta-sep">·</span>
          <span>岗位</span>
          <span class="badge-meta-code">{{ profileBadgeMeta.role }}</span>
          <span class="badge-meta-tip">自动生成</span>
        </div>

        <div class="form-field">
          <label>方案描述</label>
          <input v-model="profileForm.description" class="form-input" placeholder="简短描述这个人格的特点">
        </div>

        <div class="form-field">
          <label>System Prompt (系统提示词)</label>
          <textarea
            v-model="profileForm.system_prompt"
            class="form-textarea"
            rows="5"
            placeholder="你是一个乐于助人的 AI 助手..."
          ></textarea>
          <p class="hint">这是决定 AI 人格的核心配置，将作为第一条消息发送给 AI。</p>
        </div>

        <div class="form-field">
          <label>Temperature (随机性): {{ profileForm.temperature }}</label>
          <input
            type="range"
            v-model.number="profileForm.temperature"
            min="0"
            max="2"
            step="0.1"
          >
          <div class="range-labels">
            <span>严谨</span>
            <span>创意</span>
          </div>
        </div>

        <div class="form-field">
          <label>Max Tokens (最大回复长度): {{ unlimitedTokens ? '不限制' : profileForm.max_tokens }}</label>
          <label class="checkbox-label">
            <input
              type="checkbox"
              v-model="unlimitedTokens"
            >
            不限制回复长度
          </label>
          <input
            type="range"
            v-model.number="profileForm.max_tokens"
            min="256"
            max="16384"
            step="256"
            :disabled="unlimitedTokens"
          >
          <p class="hint">不限制时由模型与服务商决定输出上限；部分服务商默认上限较小，若回复过短可取消勾选并手动设置。建议手动设置 1024~4096。</p>
        </div>

        <div class="modal-actions">
          <button class="btn-cancel" @click="showProfileForm = false">取消</button>
          <button class="btn-save" @click="saveProfile">保存方案</button>
        </div>
      </div>
    </div>

    <!-- Provider Modal -->
    <div v-if="showForm" class="modal-overlay">
      <div class="modal-card provider-modal">
        <h3>{{ editingId ? '编辑服务商' : '添加服务商' }}</h3>

        <div v-if="!editingId" class="mode-toggle">
          <button
            :class="{ active: addMode === 'preset' }"
            @click="addMode = 'preset'; onPresetChange()"
          >预置服务商</button>
          <button
            :class="{ active: addMode === 'custom' }"
            @click="addMode = 'custom'; form.name=''; form.base_url=''; form.models='[]'; form.api_key=''; modelList=[]; newModel=''"
          >自定义</button>
        </div>

        <div v-if="!editingId && addMode === 'preset'" class="form-field">
          <label>选择服务商</label>
          <select v-model="selectedPresetIndex" class="form-select" @change="onPresetChange">
            <option v-for="(p, index) in PRESET_PROVIDERS" :key="p.name + '-' + index" :value="index">
              {{ p.label }}
            </option>
          </select>
        </div>

        <div class="form-field">
          <label>名称</label>
          <input v-model="form.name" class="form-input" placeholder="例如: OpenAI, DeepSeek" :readonly="!editingId && addMode === 'preset'">
        </div>

        <div class="form-field" v-if="editingId || addMode === 'custom'">
          <label>类型</label>
          <select v-model="form.type" class="form-select">
            <option value="openai">OpenAI Compatible</option>
          </select>
        </div>

        <div class="form-field">
          <label>Base URL</label>
          <input v-model="form.base_url" class="form-input" placeholder="https://api.openai.com/v1" :readonly="!editingId && addMode === 'preset'">
        </div>

        <div class="form-field">
          <label>API Key</label>
          <input v-model="form.api_key" class="form-input" type="password" placeholder="sk-...">
        </div>

        <div class="form-field">
          <label>
            支持模型
            <span
              v-if="canAutoFetch()"
              @click="fetchModels(false)"
              class="refresh-link"
            >
              自动获取
            </span>
          </label>
          <div class="model-tags-container">
            <div class="model-tags">
              <span
                v-for="model in modelList"
                :key="model"
                class="model-tag"
              >
                {{ model }}
                <button class="tag-remove" @click="removeModel(model)">×</button>
              </span>
            </div>
            <div class="model-input-row">
              <input
                v-model="newModel"
                placeholder="输入模型名称"
                @keyup.enter="addModel"
                class="form-input model-input"
              >
              <button class="btn-add-model" @click="addModel">+ 添加</button>
            </div>
          </div>
          <p class="hint">输入模型名称后按 Enter 或点击添加按钮。点击标签上的 × 可删除模型。</p>
        </div>

        <div class="modal-actions">
          <button class="btn-cancel" @click="showForm = false">取消</button>
          <button class="btn-save" @click="saveProvider">保存</button>
        </div>
      </div>
    </div>

    <!-- 确认对话框：全局模态家族（窄卡 + 危险确认按钮） -->
    <div v-if="showConfirm" class="modal-overlay" @click.self="handleConfirm(false)">
      <div class="modal-card modal-sm confirm-dialog">
        <h4>{{ confirmTitle }}</h4>
        <p>{{ confirmMessage }}</p>
        <div class="modal-actions">
          <button class="btn-cancel" @click="handleConfirm(false)">取消</button>
          <button class="btn-danger" @click="handleConfirm(true)">确定</button>
        </div>
      </div>
    </div>

    <!-- Toast Notification -->
    <div v-if="showToast" class="toast" :class="toastType">
      {{ toastMessage }}
    </div>
  </div>
</template>

<style scoped>
/* ========== 页面骨架 ========== */
.settings-page {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--bg);
  color: var(--text);
  overflow: hidden;
  /* 顶部 38px 为浮层 TitleBar 让位（与 History/Knowledge 同惯例），左右由 App main-content 提供 */
  padding-top: 38px;
}

/* ========== 顶部 tabs：demo s-tab 下划线语言 ========== */
.settings-topbar {
  flex: none;
  display: flex;
  border-bottom: 1px solid var(--border-soft);
}

.tabs {
  display: flex;
  gap: 4px;
}

.tab-item {
  padding: 11px 13px;
  font-size: 13px;
  color: var(--text-2);
  cursor: pointer;
  border-bottom: 2px solid transparent;
  margin-bottom: -1px;
  transition: color 0.12s;
  white-space: nowrap;
}

.tab-item:hover {
  color: var(--text);
}

.tab-item.active {
  color: var(--text);
  font-weight: 600;
  border-bottom-color: var(--accent);
}

.settings-content {
  flex: 1;
  padding: 4px 0 24px;
  overflow-y: auto;
  /* 常驻滚动条槽：避免长页面出现滚动条时内容列被挤窄、整体左移 4px，
     导致切换页签时几像素的横向跳动 */
  scrollbar-gutter: stable;
}

/* 内容列收窄居中（demo persona-col 语言） */
.settings-section {
  max-width: 960px;
  margin: 0 auto;
}

/* ========== 节页头（KnowledgeView 同款：20px 顶距 + 底部分隔线） ========== */
header {
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
  gap: 16px;
  padding: 20px 0 14px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 20px;
}

h3 {
  margin: 0;
  font-size: 17px;
  font-weight: 600;
  letter-spacing: -0.01em;
}

.page-header-text {
  min-width: 0;
}

.page-sub {
  margin: 6px 0 0;
  font-size: 12.5px;
  color: var(--text-3);
  line-height: 1.6;
  max-width: 520px;
}

/* 次级按钮挂全局 .btn-cancel，这里只补禁用态 */
.btn-cancel:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.hint {
  font-size: 12px;
  color: var(--text-3);
  margin: 8px 0 0;
  line-height: 1.5;
}

/* ========== Tab 1: 人格工牌（工牌语言，收敛在设计规范 token 内） ========== */
/* 三列工牌在统一容器 960px 下每列约 296px，仍高于 250px 的最小舒适宽度 */

/* 筛选栏：左分段控件 + 右操作提示 */
.persona-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 18px;
}

/* 分段控件复用 .mode-toggle 的视觉语言，仅取消拉伸与下间距 */
.persona-filter.mode-toggle {
  margin-bottom: 0;
}

.persona-filter.mode-toggle button {
  flex: none;
  padding: 5px 11px;
  font-size: 12px;
  white-space: nowrap;
}

.persona-hint {
  margin: 0;
  font-size: 11.5px;
  color: var(--text-3);
}

.profiles-list {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px;
}

@media (max-width: 1100px) {
  .profiles-list {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 720px) {
  .profiles-list {
    grid-template-columns: minmax(0, 1fr);
  }
}

/* 工牌卡片：白底 + 1px 描边 + 大圆角，hover 只加深描边（不做位移/投影） */
/* 工牌/通行卡共用底座（人格工牌与服务商卡片同一套卡片语言） */
.persona-badge,
.provider-card {
  position: relative;
  display: flex;
  flex-direction: column;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  box-shadow: var(--shadow-1);
  transition: border-color 0.15s;
  /* 必须裁剪：页脚两侧的打孔缺口靠它截成半圆，否则小圆会整个露在卡片外 */
  overflow: hidden;
}

.persona-badge:hover,
.provider-card:hover {
  border-color: var(--text-3);
}

/* 在岗/启用：强调描边 + 暖白底（与全局 .card-selected 同语言） */
.persona-badge.active,
.provider-card.active {
  border-color: var(--accent);
  background: var(--accent-soft);
}

/* ---- 顶栏：PASS 字标 / 挂绳孔 / 编号 ---- */
.badge-strip {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 12px 6px;
  border-bottom: 1px solid var(--border-soft);
  border-radius: var(--r-lg) var(--r-lg) 0 0;
  background: var(--panel-2);
  color: var(--text-3);
  font-family: var(--mono);
  font-size: 10px;
}

/* 在岗工牌：顶栏实心强调色（工牌"上岗"语义），卡身保留暖白底 */
.persona-badge.active .badge-strip {
  background: var(--accent);
  color: #fff;
  border-bottom-color: transparent;
}

.badge-pass {
  letter-spacing: 0.12em;
  text-transform: uppercase;
  white-space: nowrap;
}

.badge-code {
  letter-spacing: 0.02em;
  white-space: nowrap;
}

/* 挂绳孔：绝对居中于顶栏，模拟模切开孔 */
.badge-slot {
  position: absolute;
  left: 50%;
  top: 9px;
  transform: translateX(-50%);
  width: 36px;
  height: 6px;
  border-radius: 99px;
  background: var(--neutral-soft);
  border: 1px solid var(--border);
  box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.1);
}

/* 在岗顶栏为实心强调色，挂绳孔改为半透明白，模拟塑料膜开孔 */
.persona-badge.active .badge-slot {
  background: rgba(255, 255, 255, 0.3);
  border-color: rgba(255, 255, 255, 0.5);
  box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.18);
}

/* ---- 主体：证件相框 + 身份信息 ---- */
.badge-body {
  display: flex;
  gap: 12px;
  padding: 12px;
  flex: 1;
  cursor: pointer;
}

.badge-photo-col {
  width: 72px;
  flex: none;
}

/* 证件相框：点阵底纹 + 圆角方块，emoji 与岗位标签上下叠放 */
.badge-photo {
  position: relative;
  height: 80px;
  border-radius: 10px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 5px;
  background: var(--panel-2);
  border: 1px solid var(--border-soft);
}

/* 点阵底纹：用伪元素 + 透明度，避免硬编码色值破坏暗色主题 */
.badge-photo::before {
  content: '';
  position: absolute;
  inset: 0;
  color: var(--text-2);
  opacity: 0.18;
  background-image: radial-gradient(currentColor 1px, transparent 1px);
  background-size: 8px 8px;
}

.persona-badge.active .badge-photo {
  background: var(--panel);
  /* 与在岗服务商卡片的图标框保持一致：强调浅描边 */
  border-color: rgba(var(--accent-rgb), 0.5);
}

.badge-emoji {
  position: relative;
  font-size: 22px;
  line-height: 1;
}

.badge-role {
  position: relative;
  padding: 0 2px;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.02em;
  color: var(--text-3);
  text-transform: uppercase;
}

.persona-badge.active .badge-role {
  color: var(--accent);
}

.badge-photo-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  margin-top: 8px;
  color: var(--text-3);
}

/* 微型条码：纯装饰，宽度差异做出疏密感 */
.badge-barcode {
  display: flex;
  align-items: center;
  gap: 1.5px;
  height: 11px;
  opacity: 0.35;
}

.badge-barcode i {
  display: block;
  height: 100%;
  width: 1px;
  background: currentColor;
  border-radius: 0.5px;
}

.badge-barcode i:nth-child(1),
.badge-barcode i:nth-child(5) {
  width: 1.5px;
}

.badge-barcode i:nth-child(3) {
  width: 2px;
}

.badge-kind {
  font-size: 10px;
  font-weight: 600;
  color: var(--text-2);
  white-space: nowrap;
}

.badge-kind.custom {
  color: var(--accent);
}

.badge-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.badge-name-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.badge-info h4 {
  margin: 0;
  min-width: 0;
  font-size: 15px;
  font-weight: 600;
  letter-spacing: -0.01em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 在岗勾选圆标：实心浅底 + 强调色对勾 */
.badge-on {
  flex: none;
  width: 20px;
  height: 20px;
  border-radius: 99px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: rgba(var(--accent-rgb), 0.14);
  color: var(--accent);
}

/* 「切换上岗」紧凑 chip，不抢主体点击区 */
.badge-use {
  flex: none;
  padding: 0 8px;
  font-size: 11px;
}

/* 在岗章：细描边小方章，暗示工牌盖章 */
.badge-stamp {
  align-self: flex-start;
  margin-top: 6px;
  padding: 1px 5px;
  border: 1px solid var(--accent);
  border-radius: 4px;
  background: var(--panel);
  color: var(--accent);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.02em;
  white-space: nowrap;
}

.badge-standby {
  margin-top: 7px;
  font-size: 10.5px;
  color: var(--text-3);
}

/* 描述：两行截断，保留更多语义 */
.badge-desc {
  margin: 8px 0 0;
  font-size: 12px;
  line-height: 1.55;
  color: var(--text-2);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

/* ---- 页脚：打孔虚线分隔（.perf-divider 几何已提到 components.css 全局，三处卡片共用） ---- */
/* 在岗/启用：撕线与缺口环转强调色
   （原型 #ECC2B2 与 #E39577，按叠在卡片底色上换算成 accent 的 45% / 70%） */
.persona-badge.active,
.provider-card.active {
  --perf-line: rgba(var(--accent-rgb), 0.45);
  --perf-ring: rgba(var(--accent-rgb), 0.7);
}

.badge-spec {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

/* 随机性点阵：5 格表示 0~2 的 temperature */
.temp-dots {
  display: inline-flex;
  gap: 3px;
  flex: none;
}

.temp-dots i {
  width: 5px;
  height: 5px;
  border-radius: 99px;
  background: var(--border);
}

.temp-dots i.lit {
  background: var(--text-2);
}

.persona-badge.active .temp-dots i.lit {
  background: var(--accent);
}

.spec-text {
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 操作组常显（替代 hover 才现），保证触控与键盘可达性 */
.badge-actions {
  display: flex;
  align-items: center;
  gap: 1px;
  flex: none;
}

/* ========== Tab 2: 服务商卡片（网关通行卡，与人格工牌同 DNA） ========== */
.providers-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  gap: 16px;
}

/* ---- 顶栏：协议字标 + 网关编号 + 启用状态 ---- */
.provider-strip {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 12px 6px;
  border-bottom: 1px solid var(--border-soft);
  background: var(--panel-2);
  color: var(--text-3);
  font-family: var(--mono);
  font-size: 10px;
}

/* 启用态顶栏实心强调色（与人格工牌"在岗"同语言） */
.provider-card.active .provider-strip {
  background: var(--accent);
  color: #fff;
  border-bottom-color: transparent;
}

.provider-proto {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  letter-spacing: 0.1em;
  text-transform: uppercase;
}

.provider-code {
  margin-left: auto;
  flex: none;
  white-space: nowrap;
}

/* 状态点 + 文案：点用 currentColor，启用态自然变白 */
.provider-state {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
  font-size: 10px;
  white-space: nowrap;
}

.provider-state i {
  width: 5px;
  height: 5px;
  border-radius: 99px;
  background: currentColor;
  opacity: 0.55;
}

.provider-card.active .provider-state i {
  opacity: 1;
}

/* ---- 主体 ---- */
.provider-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  flex: 1;
}

.provider-id-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

/* 网关图标：点阵底纹圆角方块，与工牌证件相框同一语言 */
.provider-avatar {
  position: relative;
  width: 44px;
  height: 44px;
  border-radius: 10px;
  flex: none;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--panel-2);
  border: 1px solid var(--border-soft);
  color: var(--text-2);
}

.provider-avatar::before {
  content: '';
  position: absolute;
  inset: 0;
  color: var(--text-2);
  opacity: 0.18;
  background-image: radial-gradient(currentColor 1px, transparent 1px);
  background-size: 8px 8px;
}

.provider-avatar svg {
  position: relative;
}

.provider-card.active .provider-avatar {
  background: var(--panel);
  /* 选中态图标框转强调浅描边（原型 #EBB8A5 ≈ accent 50%） */
  border-color: rgba(var(--accent-rgb), 0.5);
  color: var(--accent);
}

.provider-id-text {
  flex: 1;
  min-width: 0;
}

.provider-id-text h4 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  letter-spacing: -0.01em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.provider-model-count {
  display: block;
  margin-top: 2px;
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-3);
}

/* 开关：顶栏已重复状态文案，label 文字仅保留给读屏 */
.provider-switch {
  position: relative;
  flex: none;
}

.provider-switch .slider {
  margin-right: 0;
}

.provider-switch .label-text {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}

/* 接口地址：单行截断条 */
.provider-endpoint {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 5px 8px;
  border: 1px solid var(--border-soft);
  border-radius: 7px;
  background: var(--chip-bg);
}

.provider-card.active .provider-endpoint {
  background: var(--panel);
  /* 选中态 URL 条转强调浅描边（原型 #F0D3C7 ≈ accent 32%） */
  border-color: rgba(var(--accent-rgb), 0.32);
}

.endpoint-tag {
  flex: none;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.08em;
  color: var(--text-3);
}

.endpoint-text {
  flex: 1;
  min-width: 0;
  font-family: var(--mono);
  font-size: 11px;
  color: var(--text-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.endpoint-copy {
  flex: none;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: background 0.12s, color 0.12s;
}

.endpoint-copy:hover {
  background: var(--hover);
  color: var(--text);
}

/* 模型矩阵：固定下限高度，保证多卡片等高对齐 */
.provider-models {
  display: flex;
  flex-wrap: wrap;
  align-content: flex-start;
  gap: 6px;
  min-height: 46px;
}

.model-chip {
  display: inline-flex;
  align-items: center;
  max-width: 150px;
  padding: 2px 7px;
  border: 1px solid var(--border-soft);
  border-radius: 5px;
  background: var(--chip-bg);
  font-family: var(--mono);
  font-size: 11px;
  color: var(--text-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.provider-card.active .model-chip {
  background: var(--panel);
  /* 选中态模型 chip 转强调浅描边（原型 #F0C8B8 ≈ accent 38%） */
  border-color: rgba(var(--accent-rgb), 0.38);
}

.model-chip.more {
  color: var(--text-3);
}

.model-empty {
  font-size: 11.5px;
  color: var(--text-3);
}

/* ---- 页脚：打孔撕线由 .perf-divider 提供，这里只补文案与操作组 ---- */
.provider-foot-hint {
  min-width: 0;
  font-size: 11px;
  color: var(--text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.provider-card.active .provider-foot-hint {
  color: var(--accent);
}

.provider-actions {
  display: flex;
  align-items: center;
  gap: 1px;
  flex: none;
}

/* 启用开关：label.switch input 结构保留（阶段1隔离决策），仅滑块令牌化 */
.switch {
  display: flex;
  align-items: center;
  cursor: pointer;
}

.switch input {
  display: none;
}

.slider {
  width: 32px;
  height: 18px;
  background: var(--track-off);
  border-radius: 99px;
  position: relative;
  transition: background 0.15s;
  margin-right: 10px;
  flex: none;
}

.slider::before {
  content: "";
  position: absolute;
  top: 2px;
  left: 2px;
  width: 14px;
  height: 14px;
  background: #fff;
  border-radius: 50%;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.15);
  transition: transform 0.15s;
}

.switch input:checked + .slider {
  background: var(--accent);
}

.switch input:checked + .slider::before {
  transform: translateX(14px);
}

.label-text {
  font-size: 12px;
  color: var(--text-2);
}

/* ========== Tab 3: 笔记仓库（档案柜卡：铭牌 + 柜格字段 + 结构预览 + 撕线页脚） ========== */
/* 容器宽度与其余页签统一为 .settings-section 的 960px，不再单独收敛 */

.config-card {
  display: flex;
  flex-direction: column;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  box-shadow: var(--shadow-1);
  /* 撕线缺口依赖裁剪 */
  overflow: hidden;
  transition: border-color 0.15s;
}

.config-card:hover {
  border-color: var(--text-3);
}

/* 顶栏：档案柜字标 + 就绪状态 + 笔记数 */
.config-strip {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 14px 6px;
  border-bottom: 1px solid var(--border-soft);
  background: var(--panel-2);
  color: var(--text-3);
  font-family: var(--mono);
  font-size: 10px;
}

.strip-brand {
  letter-spacing: 0.12em;
}

.strip-state {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-left: auto;
  color: var(--ok);
}

.strip-state i {
  width: 5px;
  height: 5px;
  border-radius: 99px;
  background: currentColor;
}

/* 未配置态：状态点与文字转警告色 */
.config-card.is-empty .strip-state {
  color: var(--warn);
}

.config-body {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 16px;
}

/* ---- 身份区：点阵图标牌 + 仓库名 + 路径 ---- */
.config-id {
  display: flex;
  align-items: center;
  gap: 12px;
}

/* 点阵图标牌由全局 .icon-plate 提供（components.css），此处不再重复定义 */

.config-id-text {
  flex: 1;
  min-width: 0;
}

.config-name-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.config-name-row h4 {
  margin: 0;
  min-width: 0;
  font-size: 15px;
  font-weight: 600;
  letter-spacing: -0.01em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.config-tag {
  flex: none;
  padding: 1px 6px;
  border: 1px solid var(--border-soft);
  border-radius: 4px;
  background: var(--chip-bg);
  color: var(--text-2);
  font-size: 10px;
  white-space: nowrap;
}

.config-path {
  display: block;
  margin-top: 3px;
  font-family: var(--mono);
  font-size: 11px;
  color: var(--text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* ---- 柜格字段 ---- */
.config-fields {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding-top: 14px;
  border-top: 1px solid var(--border-soft);
}

.config-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.config-field-label {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text-2);
}

/* 柜格编号：mono 序号，提示"这是柜子的第几格" */
.config-field-label .field-no {
  padding: 1px 4px;
  border: 1px solid var(--border-soft);
  border-radius: 3px;
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text-3);
}

.config-field-row {
  display: flex;
  align-items: stretch;
  gap: 8px;
}

.config-field-row .form-input {
  flex: 1;
  min-width: 0;
}

/* 同行按钮与输入框等高（覆盖 .btn-cancel 的固定 34px） */
.config-field-row .btn-cancel {
  height: auto;
}

/* 只读路径：mono + 次级底，与可编辑输入框区分 */
.config-path-input {
  font-family: var(--mono);
  font-size: 12px;
  background: var(--panel-2);
  color: var(--text-2);
}

.config-field-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
}

.config-hint {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--text-3);
}

/* 数值输入 + 单位后缀（MB / 秒） */
.config-unit-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.config-unit-row .form-input {
  /* 数值字段不需要满宽，单位紧随其后 */
  flex: 0 0 104px;
  width: 104px;
  font-family: var(--mono);
}

.config-unit {
  flex: none;
  font-family: var(--mono);
  font-size: 11.5px;
  color: var(--text-3);
}

/* ---- 目录结构预览 ---- */
.config-tree-block {
  padding: 10px 12px;
  border: 1px solid var(--border-soft);
  border-radius: 8px;
  background: var(--panel-2);
}

.config-tree-head {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 8px;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--text-3);
}

/* 标题右侧延伸一条发丝线，做出标签贴纸感 */
.config-tree-head::after {
  content: '';
  flex: 1;
  height: 1px;
  background: var(--border-soft);
}

.config-tree {
  display: flex;
  flex-direction: column;
}

/* 三栏对齐：分支符 / 路径列 / 注释列，路径列按最长路径自适应，注释紧贴其后 */
.tree-row {
  display: grid;
  grid-template-columns: 14px minmax(0, max-content) 1fr;
  column-gap: 6px;
  align-items: baseline;
  font-family: var(--mono);
  font-size: 11.5px;
  line-height: 1.8;
}

.tree-branch {
  color: var(--text-3);
}

.tree-path {
  min-width: 0;
  color: var(--accent);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tree-path.is-note {
  color: var(--text-3);
}

.tree-cmt {
  padding-left: 12px;
  color: var(--text-3);
  opacity: 0.75;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.config-tree-empty {
  margin: 0;
  font-size: 11.5px;
  color: var(--text-3);
}

/* ---- 撕线页脚 ---- */
.config-foot {
  padding: 9px 14px;
}

.config-foot-note {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-size: 11.5px;
  color: var(--text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.config-foot-note svg {
  color: var(--ok);
  flex: none;
}

/* 路径冲突时页脚转为警告色（图标与文字同时变色） */
.config-foot-note.is-warn,
.config-foot-note.is-warn svg {
  color: var(--warn);
}

.config-foot .btn-primary {
  flex: none;
}

/* 窄屏：两列字段落回单列 */
@media (max-width: 620px) {
  .config-field-grid {
    grid-template-columns: 1fr;
  }
}

/* ========== 模态 ========== */
/* 遮罩/面板/动作区/表单由全局 modal 家族与 form 家族接管；这里只留尺寸与内部细节 */
.profile-modal {
  width: 500px;
}

.provider-modal {
  width: 460px;
}

/* 超高表单模态限高滚动 */
.profile-modal,
.provider-modal {
  max-height: 85vh;
  overflow-y: auto;
}

.modal-card h3 {
  margin: 0 0 18px;
  font-size: 15px;
  font-weight: 600;
}

/* 模态动作区：全局 margin-top 偏小，补齐与表单的间距 */
.modal-actions {
  margin-top: 20px;
}

/* 分段切换（预置/自定义）：视觉已升格为全局 .mode-toggle（components.css），
   组件内仅保留人格配置页的紧凑变体与表单内的下间距 */
.provider-modal .mode-toggle {
  margin-bottom: 18px;
}

/* 自动获取链接 */
.refresh-link {
  margin-left: 10px;
  font-size: 12px;
  color: var(--accent);
  font-weight: 500;
  cursor: pointer;
  transition: opacity 0.12s;
}

.refresh-link:hover {
  opacity: 0.8;
}

/* 模型标签 */
.model-tags-container {
  background: var(--chip-bg);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 10px;
}

.model-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 10px;
  min-height: 10px;
}

.model-tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  background: var(--panel);
  border: 1px solid var(--border-soft);
  border-radius: 99px;
  padding: 3px 10px;
  font-family: var(--mono);
  font-size: 11px;
  color: var(--text-2);
  transition: border-color 0.12s;
}

.model-tag:hover {
  border-color: var(--text-3);
}

.tag-remove {
  background: none;
  border: none;
  color: var(--text-3);
  margin-left: 2px;
  padding: 0;
  font-size: 13px;
  cursor: pointer;
  line-height: 1;
  transition: color 0.12s;
}

.tag-remove:hover {
  color: var(--danger);
}

.model-input-row {
  display: flex;
  gap: 8px;
}

.model-input {
  flex: 1;
}

.btn-add-model {
  height: 38px;
  padding: 0 14px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 8px;
  color: var(--text-2);
  cursor: pointer;
  font-size: 12.5px;
  font-family: inherit;
  transition: border-color 0.12s, color 0.12s;
  white-space: nowrap;
}

.btn-add-model:hover {
  border-color: var(--accent);
  color: var(--accent);
}

/* 头像选择器：圆角方块 + 选中 accent 描边 */
.avatar-picker {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.avatar-option {
  font-size: 17px;
  width: 34px;
  height: 34px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 8px;
  cursor: pointer;
  background: var(--neutral-soft);
  border: 1.5px solid transparent;
  transition: border-color 0.12s, background 0.12s;
}

.avatar-option:hover {
  background: var(--hover);
}

.avatar-option.selected {
  border-color: var(--accent);
  background: var(--accent-soft);
}

/* 工牌编号/岗位只读行：mono 语言，与工牌顶栏编号呼应 */
.badge-meta-line {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: -4px 0 16px;
  padding: 7px 10px;
  border: 1px solid var(--border-soft);
  border-radius: 7px;
  background: var(--chip-bg);
  font-family: var(--mono);
  font-size: 11px;
  color: var(--text-3);
}

.badge-meta-line .badge-meta-code {
  color: var(--text-2);
}

.badge-meta-line .badge-meta-sep {
  color: var(--border);
}

.badge-meta-line .badge-meta-tip {
  margin-left: auto;
  color: var(--text-3);
  opacity: 0.85;
}

.range-labels {
  display: flex;
  justify-content: space-between;
  font-size: 11px;
  color: var(--text-3);
  margin-top: 4px;
}

/* ========== Range 滑块与复选框特判 ========== */
/* 全局 form-input 只作用于文本/选择框，range 需重绘原生轨道 */
.form-field input[type="range"] {
  -webkit-appearance: none;
  appearance: none;
  width: 100%;
  height: 6px;
  background: var(--track-off);
  border-radius: 99px;
  border: none;
  padding: 0;
  margin: 10px 0 4px;
  cursor: pointer;
  outline: none;
}

/* 滑块禁用态（勾选"不限制"时置灰） */
.form-field input[type="range"]:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}

.form-field input[type="range"]::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--accent);
  border: 2px solid #fff;
  box-shadow: var(--shadow-1);
  cursor: pointer;
  transition: transform 0.15s;
}

.form-field input[type="range"]::-webkit-slider-thumb:hover {
  transform: scale(1.12);
}

.form-field input[type="range"]::-moz-range-thumb {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--accent);
  border: 2px solid #fff;
  box-shadow: var(--shadow-1);
  cursor: pointer;
}

/* ========== Tab 7: 缓存管理 ========== */
/* ---- 盘点单：单张单据承载 总量 → 量规 → 明细 → 操作 ---- */
.cache-ledger {
  display: flex;
  flex-direction: column;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  box-shadow: var(--shadow-1);
  /* 撕线缺口靠卡片裁剪成半圆 */
  overflow: hidden;
}

/* 顶栏：账本字标 + 数据新鲜度 */
.cache-strip {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 14px 6px;
  border-bottom: 1px solid var(--border-soft);
  background: var(--panel-2);
  color: var(--text-3);
  font-family: var(--mono);
  font-size: 10px;
}

.cache-strip-title {
  letter-spacing: 0.12em;
}

.cache-strip-meta {
  margin-left: auto;
  white-space: nowrap;
}

.cache-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px 16px 6px;
}

/* 总量 KPI：mono + 等宽数字，与通行卡参数区同语言 */
.cache-kpi-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.cache-kpi {
  font-family: var(--mono);
  font-size: 26px;
  font-weight: 600;
  letter-spacing: -0.02em;
  font-variant-numeric: tabular-nums;
}

.cache-kpi-label {
  font-size: 12px;
  color: var(--text-3);
}

/* 加载骨架：替代原来的省略号 */
.cache-kpi-skeleton {
  display: inline-block;
  width: 118px;
  height: 26px;
  border-radius: 6px;
  background: var(--chip-bg);
  animation: cachePulse 1.4s ease-in-out infinite;
}

@keyframes cachePulse {
  0%, 100% { opacity: 0.5; }
  50% { opacity: 1; }
}

/* 分段量规：段间 2px 缝 + 内阴影，做出玻璃管分层质感 */
.cache-gauge {
  display: flex;
  gap: 2px;
  height: 12px;
  border-radius: 99px;
  background: var(--chip-bg);
  overflow: hidden;
  box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.06);
}

.cache-gauge-seg {
  height: 100%;
  border-radius: 99px;
  transition: width 0.4s ease, opacity 0.15s;
}

/* hover 明细行：其余段压暗，当前段保持满亮度 */
.cache-gauge-seg.dim {
  opacity: 0.3;
}

.cache-empty-note {
  display: flex;
  align-items: center;
  gap: 7px;
  margin: 0;
  font-size: 12px;
  color: var(--text-3);
}

.cache-empty-note svg {
  color: var(--success);
  flex: none;
}

/* ---- 分类明细行 ---- */
.cache-rows {
  display: flex;
  flex-direction: column;
}

.cache-row {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  /* 负外边距让 hover 底色比文字更宽一点，避免紧贴文字 */
  margin: 0 -8px;
  padding: 11px 8px;
  border-radius: 8px;
  transition: background 0.12s;
}

.cache-row + .cache-row {
  border-top: 1px solid var(--border-soft);
}

.cache-row:hover {
  background: var(--hover);
}

/* 图标牌：点阵底纹 + 顶部内高光（与工具卡同语言，小一号） */
.cache-row-ic {
  position: relative;
  width: 34px;
  height: 34px;
  border-radius: 9px;
  flex: none;
  overflow: hidden;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--panel-2);
  border: 1px solid var(--border-soft);
  color: var(--text-2);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.5);
}

.cache-row-ic::before {
  content: '';
  position: absolute;
  inset: 0;
  color: var(--text-2);
  opacity: 0.18;
  background-image: radial-gradient(currentColor 1px, transparent 1px);
  background-size: 8px 8px;
}

.cache-row-ic > * {
  position: relative;
}

:root[data-theme='dark'] .cache-row-ic {
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06);
}

.cache-row-main {
  flex: 1;
  min-width: 0;
}

.cache-row-top {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.cache-row-name {
  min-width: 0;
  font-size: 13.5px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cache-row-size {
  margin-left: auto;
  flex: none;
  font-family: var(--mono);
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
}

.cache-row-desc {
  margin: 2px 0 0;
  font-size: 12px;
  color: var(--text-3);
  line-height: 1.5;
}

/* 微型占比条 + 百分比 */
.cache-bar-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
}

.cache-mini {
  flex: 1;
  height: 3px;
  border-radius: 99px;
  /* 轨道用描边色而非 chip-bg，否则在面板底色上几乎看不见 */
  background: var(--border-soft);
  overflow: hidden;
}

.cache-mini span {
  display: block;
  height: 100%;
  border-radius: 99px;
  transition: width 0.4s ease;
}

.cache-pct {
  flex: none;
  font-family: var(--mono);
  font-size: 10.5px;
  line-height: 1;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}

/* ---- 撕线页脚：影响声明 + 清理动作 ---- */
.cache-foot {
  padding: 9px 14px;
}

.cache-safety {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-size: 11.5px;
  color: var(--text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cache-safety svg {
  color: var(--success);
  flex: none;
}

.cache-foot .btn-primary {
  flex: none;
}

.form-field input[type="range"]::-moz-range-track {
  height: 6px;
  background: var(--track-off);
  border-radius: 99px;
  border: none;
}

/* checkbox：还原原生外观并 accent 着色（不挂 form-input 类） */
.form-field .checkbox-label {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-2);
  cursor: pointer;
  user-select: none;
  margin-bottom: 4px;
}

.form-field .checkbox-label input[type="checkbox"] {
  width: auto;
  margin: 0;
  padding: 0;
  accent-color: var(--accent);
  cursor: pointer;
}

/* ========== 页脚版本信息（demo version-foot 语言） ========== */
.settings-footer {
  margin: 36px 0 0;
  padding: 16px 0 4px;
  border-top: 1px solid var(--border-soft);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
}

.settings-footer .version {
  font-size: 11.5px;
  color: var(--text-2);
  font-weight: 500;
}

.settings-footer .copyright {
  font-size: 10.5px;
  color: var(--text-3);
}

/* ========== Tab 5: 知识库（索引卡盒：只圈定范围，索引动作在知识库页） ========== */
/* 目录树在统一容器 960px 下可正常展示，不再单独放宽 */

/* 指标条：单条带发丝分隔，数字可纵向比较 */
.kb-metrics {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  border: 1px solid var(--border-soft);
  border-radius: 8px;
  background: var(--panel-2);
  overflow: hidden;
}

.kb-metric {
  padding: 9px 12px 8px;
  border-left: 1px solid var(--border-soft);
}

.kb-metric:first-child {
  border-left: none;
}

.kb-metric-value {
  display: block;
  font-family: var(--mono);
  font-size: 17px;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.02em;
  color: var(--text);
}

/* 分母：与分子区分但保持等宽 */
.kb-metric-sub {
  margin-left: 1px;
  font-size: 11px;
  color: var(--text-3);
}

.kb-metric-label {
  display: block;
  margin-top: 2px;
  font-size: 10.5px;
  color: var(--text-3);
}

/* 职责说明：只做指路，不提供动作 */
.kb-wayfinding {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11px;
  color: var(--text-3);
}

.kb-wayfinding-line {
  flex: 1;
  height: 1px;
  background: var(--border-soft);
}

/* 来源路径：等宽，与身份区其余文字区分 */
.kb-source-path {
  font-family: var(--mono);
  font-size: 10.5px;
}

/* ========== 目录抽屉（工具栏 / 树 / chips 汇总） ========== */
.kb-drawer {
  border: 1px solid var(--border-soft);
  border-radius: 8px;
  background: var(--panel);
  overflow: hidden;
}

.kb-drawer-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--border-soft);
  background: var(--panel-2);
}

.kb-drawer-title {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--text-3);
  white-space: nowrap;
}

.kb-drawer-sub {
  font-size: 11px;
  color: var(--text-3);
  white-space: nowrap;
}

.kb-drawer-spacer {
  flex: 1;
}

.kb-search {
  position: relative;
  flex: none;
}

.kb-search svg {
  position: absolute;
  left: 9px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--text-3);
  pointer-events: none;
}

.kb-search-input {
  width: 150px;
  height: 28px;
  padding: 0 9px 0 27px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--panel);
  color: var(--text);
  font-size: 12px;
  font-family: inherit;
  outline: none;
  transition: border-color 0.12s, box-shadow 0.12s;
}

.kb-search-input::placeholder {
  color: var(--text-3);
}

.kb-search-input:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px rgba(var(--accent-rgb), 0.12);
}

/* 抽屉内的紧凑次级按钮 */
.kb-mini {
  height: 28px;
  padding: 0 9px;
  font-size: 11.5px;
}

/* 树容器：滚动区在抽屉内部，避免整页跟着长 */
.folder-list {
  max-height: 360px;
  overflow-y: auto;
  padding: 4px 0;
}

.folder-item {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding-right: 10px;
  font-size: 12.5px;
  color: var(--text-2);
  cursor: pointer;
  transition: background 0.12s;
}

.folder-item:hover {
  background: var(--hover);
}

.folder-chev {
  width: 14px;
  height: 14px;
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: none;
  background: none;
  color: var(--text-3);
  cursor: pointer;
  transition: transform 0.15s;
}

.folder-chev.collapsed {
  transform: rotate(-90deg);
}

/* 无子目录时保留占位，保证勾选框列对齐 */
.folder-chev.leaf {
  visibility: hidden;
}

/* 纯 CSS 三态勾选框 */
.folder-checkbox {
  position: relative;
  width: 14px;
  height: 14px;
  flex: none;
  border: 1px solid var(--border);
  border-radius: 3px;
  background: var(--panel);
  transition: background 0.12s, border-color 0.12s;
}

.folder-item:hover .folder-checkbox {
  border-color: var(--text-3);
}

.folder-item.on .folder-checkbox,
.folder-item.half .folder-checkbox {
  background: var(--accent);
  border-color: var(--accent);
}

/* 实心 = 全选：白色对勾 */
.folder-item.on .folder-checkbox::after {
  content: '';
  position: absolute;
  left: 3.5px;
  top: 1px;
  width: 4px;
  height: 7px;
  border: solid #fff;
  border-width: 0 1.6px 1.6px 0;
  transform: rotate(42deg);
}

/* 横杠 = 部分选中 */
.folder-item.half .folder-checkbox::after {
  content: '';
  position: absolute;
  left: 2.5px;
  top: 5.5px;
  width: 7px;
  height: 1.6px;
  border-radius: 1px;
  background: #fff;
}

.folder-icon {
  flex: none;
  display: flex;
  color: var(--text-3);
}

.folder-item.on .folder-icon,
.folder-item.half .folder-icon {
  color: var(--accent);
}

.folder-name {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.folder-item.on .folder-name {
  color: var(--text);
}

.folder-count {
  margin-left: auto;
  flex: none;
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-3);
}

.folder-item.on .folder-count,
.folder-item.half .folder-count {
  color: var(--text-2);
}

/* 搜索命中的目录名用 accent 标出 */
.folder-item.hit .folder-name {
  color: var(--accent);
}

/* 空状态由全局 .empty-state 结构类接管，无需本地样式 */

/* ========== chips 汇总条（替代原「已选择的目录」重复列表） ========== */
.kb-summary {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border-top: 1px solid var(--border-soft);
  background: var(--panel-2);
}

.kb-summary-label {
  flex: none;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--text-3);
}

.kb-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  flex: 1;
  min-width: 0;
}

.kb-chip {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 22px;
  padding: 0 4px 0 9px;
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-full);
  background: var(--panel);
  font-size: 11.5px;
  color: var(--text-2);
}

.kb-chip .dot {
  width: 5px;
  height: 5px;
  flex: none;
  margin-right: 4px;
  border-radius: 50%;
  background: var(--accent);
}

.kb-chip-x {
  width: 16px;
  height: 16px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--text-3);
  font-size: 13px;
  font-family: inherit;
  line-height: 1;
  cursor: pointer;
}

.kb-chip-x:hover {
  background: var(--hover);
  color: var(--danger);
}

.kb-summary-empty {
  font-size: 11.5px;
  color: var(--text-3);
}

.kb-summary-count {
  flex: none;
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-3);
}

/* 页脚双动作：获取文件夹  precedes 同步 */
.config-foot-actions {
  display: flex;
  gap: 8px;
  flex: none;
}

@media (max-width: 720px) {
  .kb-drawer-sub {
    display: none;
  }

  .kb-metrics {
    grid-template-columns: repeat(2, 1fr);
  }

  .kb-metric:nth-child(3) {
    border-left: none;
  }

  .kb-metric:nth-child(n + 3) {
    border-top: 1px solid var(--border-soft);
  }
}

/* ========== 确认对话框（全局 modal 家族接管容器，仅留文案细节） ========== */
.confirm-dialog h4 {
  margin: 0 0 10px;
  font-size: 14px;
  font-weight: 600;
  color: var(--text);
}

.confirm-dialog p {
  margin: 0 0 20px;
  font-size: 13px;
  color: var(--text-2);
  line-height: 1.6;
}

/* ========== Toast 通知 ========== */
.toast {
  position: fixed;
  bottom: 30px;
  left: 50%;
  transform: translateX(-50%);
  background: var(--panel);
  border: 1px solid var(--border);
  padding: 12px 20px;
  border-radius: var(--r-md);
  font-size: 12.5px;
  color: var(--text);
  z-index: var(--z-toast);
  box-shadow: var(--shadow-2);
  animation: toastUp 0.25s ease;
}

/* 语义色左侧条：随主题令牌自动切换 */
.toast.success { border-left: 3px solid var(--ok); }
.toast.error { border-left: 3px solid var(--danger); }
.toast.info { border-left: 3px solid var(--info); }

@keyframes toastUp {
  from {
    opacity: 0;
    transform: translateX(-50%) translateY(14px);
  }
  to {
    opacity: 1;
    transform: translateX(-50%) translateY(0);
  }
}

/* ========== 通用页签：偏好登记卡 ========== */
/* 卡片底座与铭牌复用 .config-card / .config-strip，这里只写内容区与设置行 */
.general-body {
  display: flex;
  flex-direction: column;
  padding: 0 16px;
}

.general-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px 24px;
  padding: 16px 0;
}

/* 设置行之间用弱分隔线区分，两行不再贴在一起 */
.general-row + .general-row {
  border-top: 1px solid var(--border-soft);
}

.general-main {
  flex: 1;
  min-width: 0;
}

.general-main h4 {
  margin: 0;
  font-size: var(--fs-md);
  font-weight: 500;
  line-height: 1.5;
  color: var(--text);
}

/* 说明限宽 600px：长文案在 960px 容器中折成两行，避免单行过长 */
.general-main p {
  max-width: 600px;
  margin: 4px 0 0;
  font-size: var(--fs-sm);
  color: var(--text-3);
  line-height: 1.6;
}

.general-control {
  flex: none;
  display: flex;
  align-items: center;
}

/* mini 形态分段控件：取消 .mode-toggle 默认的整行拉伸，收敛到设置页紧凑密度 */
.mini-form-toggle {
  flex: none;
  width: auto;
}

.mini-form-toggle button {
  flex: none;
  padding: 5px 12px;
  font-size: 12px;
  white-space: nowrap;
}

/* 窄窗口下控件折到说明下方，保持左对齐 */
@media (max-width: 720px) {
  .general-row {
    flex-wrap: wrap;
  }
}
</style>
