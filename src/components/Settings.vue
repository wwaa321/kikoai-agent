<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch } from 'vue';
import ToolboxManager from './ToolboxManager.vue';
import McpSettings from './McpSettings.vue';

const appVersion = '2.5.13';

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

const activeTab = ref<'profiles' | 'providers' | 'vault' | 'workspace' | 'knowledge' | 'toolbox' | 'cache' | 'mcp'>('profiles');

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

const kbFolders = ref<KBFolder[]>([]);
const kbAvailableFolders = ref<string[]>([]);
const kbIsLoading = ref(false);
const kbIsScanning = ref(false);
const kbStats = ref({ folderCount: 0, noteCount: 0, indexedCount: 0, totalWords: 0 });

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
const VALID_TABS = ['profiles', 'providers', 'vault', 'workspace', 'knowledge', 'toolbox', 'cache', 'mcp'];

function handleLocateTab(e: Event) {
  const tab = (e as CustomEvent).detail?.tab;
  if (VALID_TABS.includes(tab)) {
    activeTab.value = tab;
  }
}

onMounted(async () => {
  // 监听外部 tab 定位请求（监听挂 window 上，卸载时必须显式移除防泄漏）
  window.addEventListener('settings-locate-tab', handleLocateTab);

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

function isFolderSelected(path: string): boolean {
  return kbFolders.value.some(f => f.path === path && f.is_selected === 1);
}

async function toggleFolderSelection(path: string) {
  const isSelected = isFolderSelected(path);
  const name = path.split('/').pop() || path;
  
  const folders: KBFolderItem[] = [{
    path,
    name,
    is_selected: isSelected ? 0 : 1,
  }];
  
  try {
    const res = await window.electron.kb.saveFolders(folders);
    if (res.success) {
      await loadKBConfig();
    } else {
      showNotification('保存失败: ' + res.error, 'error');
    }
  } catch (err: any) {
    showNotification('保存失败: ' + err.message, 'error');
  }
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
      </div>
    </nav>

    <div class="settings-content">
      <!-- Tab 1: Personality Profiles -->
      <section v-if="activeTab === 'profiles'" class="settings-section">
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

        <div class="profiles-list">
          <div
            v-for="p in profiles"
            :key="p.id"
            class="profile-card card card-hover"
            :class="{ active: p.is_active }"
          >
            <!-- 使用中角标：卡片右上缘悬浮胶囊（demo in-use-flag 语言） -->
            <span v-if="p.is_active" class="in-use-flag">
              <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.5"><path d="M20 6L9 17l-5-5" stroke-linecap="round" stroke-linejoin="round"/></svg>
              使用中
            </span>
            <div class="profile-card-header">
              <span class="profile-avatar">{{ p.avatar || '🤖' }}</span>
              <div class="profile-info">
                <h4>{{ p.name }}</h4>
                <p class="profile-desc">{{ p.description || '暂无描述' }}</p>
              </div>
            </div>
            <!-- 参数标签：mono 语言（demo p-params） -->
            <div class="profile-card-meta">
              <span class="meta-item">T: {{ p.temperature }}</span>
              <span class="meta-item">M: {{ p.max_tokens === 0 ? '不限' : p.max_tokens }}</span>
              <span v-if="p.is_builtin" class="meta-item builtin-tag">内置</span>
            </div>
            <div class="profile-card-actions">
              <!-- 操作组：hover 浮现的图标按钮（demo p-actions） -->
              <div class="p-actions">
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
              <span class="p-spacer"></span>
              <!-- 右侧：使用中显示生效文字，未启用显示「使用」chip -->
              <span v-if="p.is_active" class="active-note">当前生效</span>
              <button v-else class="chip chip-sm" @click="activateProfile(p.id)">使用</button>
            </div>
          </div>
        </div>
      </section>

      <!-- Tab 2: Providers -->
      <section v-if="activeTab === 'providers'" class="settings-section">
        <header>
          <h3>模型服务商管理</h3>
          <button class="btn-primary" @click="openAddForm">添加服务商</button>
        </header>

        <div class="providers-list">
          <div v-for="p in providers" :key="p.id" class="provider-card card card-hover" :class="{ active: p.is_active }">
            <div class="card-header">
              <span class="badge">{{ p.type }}</span>
              <h4>{{ p.name }}</h4>
              <!-- 操作组：hover 浮现的图标按钮 -->
              <div class="actions">
                <button class="icon-btn" title="编辑" @click="editProvider(p)">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M4 20h4l11-11a2.1 2.1 0 0 0-3-3L5 17v3z" stroke-linejoin="round"/></svg>
                </button>
                <button class="icon-btn danger" title="删除" @click="deleteProvider(p.id)">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2m-9 0l1 13a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-13" stroke-linecap="round" stroke-linejoin="round"/></svg>
                </button>
              </div>
            </div>
            <div class="card-body">
              <p><strong>URL:</strong> {{ p.base_url }}</p>
              <p><strong>Models:</strong> {{ p.models }}</p>
            </div>
            <div class="card-footer">
              <label class="switch">
                <input type="checkbox" :checked="!!p.is_active" @change="toggleActive(p)">
                <span class="slider"></span>
                <span class="label-text">{{ p.is_active ? '已启用' : '未启用' }}</span>
              </label>
            </div>
          </div>
        </div>
      </section>

      <!-- Tab 3: 笔记仓库 -->
      <section v-if="activeTab === 'vault'" class="settings-section">
        <header>
          <h3>笔记仓库</h3>
          <button class="btn-primary" @click="saveVaultConfig" :disabled="vaultIsLoading">
            {{ vaultIsLoading ? '保存中...' : '保存配置' }}
          </button>
        </header>

        <div class="vault-status" :class="{ ready: vaultReady, notready: !vaultReady }">
          <span class="status-dot"></span>
          <span>{{ vaultReady ? '仓库已就绪' : '未配置仓库' }}</span>
          <span v-if="vaultReady" class="note-count">{{ vaultNoteCount }} 篇笔记</span>
        </div>

        <div class="form-field">
          <label>仓库目录</label>
          <div class="path-selector">
            <input v-model="vaultPath" class="form-input" placeholder="选择笔记仓库目录..." readonly>
            <button class="btn-cancel" @click="selectVaultDirectory">选择目录</button>
          </div>
          <p class="hint">选择包含 Markdown 笔记的本地目录作为仓库。支持 Obsidian Vault 目录。</p>
        </div>

        <div class="form-field">
          <label>默认保存文件夹 (Kiko Folder)</label>
          <input v-model="kikoFolder" class="form-input" placeholder="例如: KikoAI">
          <p class="hint">AI 创建的新笔记将保存到此子目录下。</p>
        </div>

        <div class="form-field">
          <label>附件目录名 (Attachments Folder)</label>
          <input v-model="vaultAttachmentsFolder" class="form-input" placeholder="attachments">
          <p class="hint">笔记中插入的图片将统一存放在仓库根目录下的此子目录。默认 attachments。兼容 Obsidian。</p>
        </div>
      </section>

      <!-- Tab 4: Workspace -->
      <section v-if="activeTab === 'workspace'" class="settings-section">
        <header>
          <h3>工作空间</h3>
          <button class="btn-primary" @click="saveWorkspaceConfig" :disabled="workspaceIsLoading">
            {{ workspaceIsLoading ? '保存中...' : '保存配置' }}
          </button>
        </header>

        <div class="vault-status" :class="{ ready: workspaceReady, notready: !workspaceReady }">
          <span class="status-dot"></span>
          <span>{{ workspaceReady ? '工作空间已就绪' : '未配置工作空间' }}</span>
          <span v-if="workspaceReady" class="note-count">{{ workspaceFileCount }} 个文件</span>
        </div>

        <div class="form-field">
          <label>工作空间目录</label>
          <div class="path-selector">
            <input v-model="workspacePath" class="form-input" placeholder="选择工作空间目录..." readonly>
            <button class="btn-cancel" @click="selectWorkspaceDirectory">选择目录</button>
          </div>
          <p class="hint">Agent 下载和保存的文件将存放在此目录下。建议与笔记仓库目录分开使用。</p>
        </div>

        <div class="form-field">
          <label>子目录组织方式</label>
          <select v-model="workspaceSubdirPolicy" class="form-select">
            <option value="by_type">按文件类型（images/documents/audio/other）</option>
            <option value="by_date">按日期（年月归档）</option>
            <option value="flat">平铺（不分子目录）</option>
          </select>
          <p class="hint">控制保存文件时的目录组织方式。</p>
        </div>

        <div class="form-field">
          <label>单文件大小上限 (MB)</label>
          <input type="number" v-model.number="workspaceMaxFileSize" class="form-input" min="1" max="500" placeholder="50">
          <p class="hint">超过此大小的文件将被拒绝保存。默认 50MB。</p>
        </div>

        <div class="form-field">
          <label>下载超时 (秒)</label>
          <input type="number" v-model.number="workspaceDownloadTimeout" class="form-input" min="5" max="300" placeholder="30">
          <p class="hint">从 URL 下载文件的超时时间。默认 30 秒。</p>
        </div>
      </section>

      <!-- Tab 5: Knowledge Base -->
      <section v-if="activeTab === 'knowledge'" class="settings-section">
        <header>
          <h3>知识库配置</h3>
          <div class="header-actions">
            <button class="btn-cancel" @click="kbFetchFolders" :disabled="kbIsLoading">
              {{ kbIsLoading ? '获取中...' : '获取文件夹' }}
            </button>
            <button class="btn-primary" @click="kbScanNotes" :disabled="kbIsScanning || kbFolders.filter(f => f.is_selected).length === 0">
              {{ kbIsScanning ? '扫描中...' : '扫描笔记' }}
            </button>
          </div>
        </header>

        <div class="kb-stats">
          <div class="stat-item card">
            <span class="stat-value">{{ kbStats.folderCount }}</span>
            <span class="stat-label">已选目录</span>
          </div>
          <div class="stat-item card">
            <span class="stat-value">{{ kbStats.noteCount }}</span>
            <span class="stat-label">笔记总数</span>
          </div>
          <div class="stat-item card">
            <span class="stat-value">{{ kbStats.indexedCount }}</span>
            <span class="stat-label">已索引</span>
          </div>
          <div class="stat-item card">
            <span class="stat-value">{{ kbStats.totalWords.toLocaleString() }}</span>
            <span class="stat-label">总字数</span>
          </div>
        </div>

        <div class="form-field">
          <label>选择知识库目录</label>
          <p class="hint">选择要纳入知识库的文件夹，只有选中的目录中的笔记才会被索引。</p>

          <div class="folder-list" v-if="kbAvailableFolders.length > 0">
            <div
              v-for="folder in kbAvailableFolders"
              :key="folder"
              class="folder-item"
              :class="{ selected: isFolderSelected(folder) }"
              @click="toggleFolderSelection(folder)"
            >
              <!-- 纯 CSS 勾选框：选中态由 accent 填充 + 白勾表示 -->
              <span class="folder-checkbox" :class="{ checked: isFolderSelected(folder) }"></span>
              <svg class="folder-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M4 5a2 2 0 0 1 2-2h4l2 2h6a1 1 0 0 1 1 1v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" stroke-linejoin="round"/></svg>
              <span class="folder-name">{{ folder }}</span>
            </div>
          </div>
          <!-- 空状态：全局结构类（脸标 + 主文案 + 引导文案） -->
          <div v-else class="empty-state">
            <span class="face">·︿·</span>
            <span class="title">还没有可选目录</span>
            <span class="hint">点击「获取文件夹」从笔记仓库加载目录列表</span>
          </div>
        </div>

        <div class="form-field" v-if="kbFolders.filter(f => f.is_selected).length > 0">
          <label>已选择的目录</label>
          <div class="selected-folders">
            <div v-for="folder in kbFolders.filter(f => f.is_selected)" :key="folder.id" class="selected-folder-item">
              <svg class="folder-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M4 5a2 2 0 0 1 2-2h4l2 2h6a1 1 0 0 1 1 1v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" stroke-linejoin="round"/></svg>
              <span class="folder-name">{{ folder.path }}</span>
              <span class="folder-stats">{{ folder.note_count }} 篇笔记</span>
              <button class="icon-btn danger" title="移除" @click="toggleFolderSelection(folder.path)">×</button>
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
        <!-- 页头：标题 + 副标题 + 主行动 -->
        <header>
          <div class="page-header-text">
            <h3>缓存管理</h3>
            <p class="page-sub">清理运行时产生的缓存文件，为磁盘腾出空间。不会影响任何个人数据。</p>
          </div>
          <button
            class="btn-primary"
            :disabled="cacheIsCleaning || cacheIsLoading || cacheTotalBytes === 0"
            @click="handleCacheCleanup"
          >
            {{ cacheIsCleaning ? '清理中…' : '一键清理' }}
          </button>
        </header>

        <!-- 概览卡：总量 + 堆叠比例条 + 图例 -->
        <div class="cache-overview card">
          <div class="cache-kpi-row">
            <span class="cache-kpi">{{ cacheIsLoading ? '…' : formatCacheSize(cacheTotalBytes) }}</span>
            <span class="cache-kpi-label">可清理缓存总量</span>
          </div>
          <div v-if="cacheTotalBytes > 0" class="cache-bar">
            <div
              v-for="seg in cacheSegments"
              :key="seg.id"
              class="cache-seg"
              :class="'seg-' + seg.id"
              :style="{ width: seg.width + '%' }"
            ></div>
          </div>
          <div v-else class="cache-bar"></div>
          <div class="cache-legend">
            <span v-for="c in cacheCategories" :key="c.id" class="cache-lg">
              <i :class="'seg-' + c.id"></i>
              <span>{{ c.name }}</span>
              <b>{{ formatCacheSize(c.sizeBytes) }}</b>
            </span>
          </div>
        </div>

        <!-- 分类明细 -->
        <div class="cache-rows card">
          <div v-for="c in cacheCategories" :key="c.id" class="cache-row">
            <span class="cache-row-ic" v-html="CACHE_META[c.id]?.icon"></span>
            <div class="cache-row-main">
              <div class="cache-row-name">{{ c.name }}</div>
              <div class="cache-row-desc">{{ c.desc }}</div>
            </div>
            <span class="cache-row-size">{{ formatCacheSize(c.sizeBytes) }}</span>
          </div>
        </div>

        <!-- 数据安全声明：常驻底部，打消「会不会误删数据」的顾虑 -->
        <p class="cache-safety">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6.4"/><path d="m5.2 8.3 2 2 3.6-4.2"/></svg>
          聊天记录、笔记、记忆与全部配置不受清理影响
        </p>
      </section>

      <!-- Tab 8: MCP 服务（独立组件，ToolboxManager 先例） -->
      <section v-if="activeTab === 'mcp'" class="settings-section">
        <McpSettings />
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

.header-actions {
  display: flex;
  gap: 10px;
}

/* 次级按钮挂全局 .btn-cancel，这里只补禁用态 */
.btn-cancel:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

/* 知识库动作区：btn-cancel 与主按钮 btn-primary 同行——
   btn-cancel 是模态动作行规格（34px），此场景对齐页头主按钮高度（30px） */
.header-actions .btn-cancel {
  height: 30px;
  padding: 0 13px;
}

.hint {
  font-size: 12px;
  color: var(--text-3);
  margin: 8px 0 0;
  line-height: 1.5;
}

/* ========== Tab 1: 人格卡片（demo persona-card 语言） ========== */
/* 卡片底座由全局 .card/.card-hover 提供，这里只留布局与选中态 */
.profiles-list {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}

@media (max-width: 1100px) {
  .profiles-list {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

.profile-card {
  position: relative;
  padding: 14px 15px;
}

/* 使用中：accent 描边 + 暖底（与全局 .card-selected 同语言） */
.profile-card.active {
  border-color: var(--accent);
  background: var(--accent-soft);
}

/* 使用中角标：右上缘悬浮胶囊 */
.in-use-flag {
  position: absolute;
  top: -8px;
  right: 12px;
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 10.5px;
  font-weight: 600;
  background: var(--accent);
  color: #fff;
  padding: 2px 8px;
  border-radius: 99px;
  box-shadow: 0 1px 3px rgba(var(--accent-rgb), 0.35);
}

.profile-card-header {
  display: flex;
  align-items: center;
  gap: 10px;
}

/* 头像容器：圆角方块中性浅底（emoji 为产品数据，容器语言统一） */
.profile-avatar {
  width: 34px;
  height: 34px;
  border-radius: 9px;
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 17px;
  background: var(--neutral-soft);
}

.profile-card.active .profile-avatar {
  background: var(--accent-soft);
}

.profile-info {
  flex: 1;
  min-width: 0;
}

.profile-info h4 {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
}

.profile-desc {
  margin: 2px 0 0;
  font-size: 11.5px;
  color: var(--text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 参数 mono 标签（demo p-params） */
.profile-card-meta {
  display: flex;
  gap: 6px;
  margin-top: 11px;
  flex-wrap: wrap;
}

.meta-item {
  font-family: var(--mono);
  font-size: 11px;
  color: var(--text-2);
  background: var(--chip-bg);
  border: 1px solid var(--border-soft);
  padding: 2px 7px;
  border-radius: 5px;
}

.meta-item.builtin-tag {
  color: var(--accent);
  background: var(--accent-soft);
  border-color: transparent;
}

/* 卡片页脚：hover 浮现操作组 + 右侧使用状态 */
.profile-card-actions {
  display: flex;
  align-items: center;
  margin-top: 12px;
}

.p-actions {
  display: flex;
  gap: 2px;
  opacity: 0;
  transition: opacity 0.15s;
}

/* hover 或键盘聚焦时浮现，保证可达性 */
.profile-card:hover .p-actions,
.profile-card:focus-within .p-actions {
  opacity: 1;
}

.p-spacer {
  flex: 1;
}

.active-note {
  font-size: 11.5px;
  color: var(--accent);
  font-weight: 500;
}

/* ========== Tab 2: 服务商卡片 ========== */
.providers-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 12px;
}

.provider-card {
  padding: 16px;
}

.provider-card.active {
  border-color: var(--accent);
  background: var(--accent-soft);
}

.card-header {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 12px;
}

.card-header h4 {
  margin: 0;
  flex: 1;
  min-width: 0;
  font-size: 13.5px;
  font-weight: 600;
}

/* 操作组：hover 浮现的图标按钮（全局 .icon-btn 接管按钮本体） */
.actions {
  display: flex;
  gap: 2px;
  opacity: 0;
  transition: opacity 0.15s;
}

.provider-card:hover .actions,
.provider-card:focus-within .actions {
  opacity: 1;
}

.card-body p {
  margin: 6px 0;
  font-size: 12px;
  color: var(--text-2);
  line-height: 1.5;
  word-break: break-all;
}

.card-body strong {
  color: var(--text-3);
  font-weight: 500;
}

.card-footer {
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--border-soft);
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

/* ========== 状态指示条（vault/workspace 就绪状态） ========== */
.vault-status {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 14px;
  border-radius: var(--r-sm);
  margin-bottom: 18px;
  font-size: 12.5px;
}

/* 功能语义浅底：color-mix 随主题自适应 */
.vault-status.ready {
  background: color-mix(in srgb, var(--ok) 10%, transparent);
  color: var(--ok);
}

.vault-status.notready {
  background: color-mix(in srgb, var(--warn) 10%, transparent);
  color: var(--warn);
}

.vault-status .status-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: currentColor;
  flex: none;
}

.vault-status .note-count {
  margin-left: auto;
  font-size: 11.5px;
  font-family: var(--mono);
  opacity: 0.85;
}

/* 目录选择器 */
.path-selector {
  display: flex;
  gap: 8px;
}

.path-selector .form-input {
  flex: 1;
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

/* 分段切换（预置/自定义）：中性语言，选中白底浮起 */
.mode-toggle {
  display: flex;
  gap: 2px;
  margin-bottom: 18px;
  padding: 3px;
  background: var(--neutral-soft);
  border-radius: 8px;
}

.mode-toggle button {
  flex: 1;
  background: transparent;
  border: none;
  color: var(--text-2);
  padding: 7px 10px;
  border-radius: 6px;
  cursor: pointer;
  transition: background 0.12s, color 0.12s;
  font-size: 12.5px;
  font-family: inherit;
}

.mode-toggle button:hover {
  color: var(--text);
}

.mode-toggle button.active {
  background: var(--panel);
  color: var(--text);
  font-weight: 500;
  box-shadow: var(--shadow-1);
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
/* 概览卡：总量 KPI + 堆叠比例条 + 图例（卡片底座由全局 .card 提供） */
.cache-overview {
  padding: 18px 20px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.cache-kpi-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.cache-kpi {
  font-size: 22px;
  font-weight: 600;
  letter-spacing: -0.01em;
  font-variant-numeric: tabular-nums;
}

.cache-kpi-label {
  margin-left: auto;
  font-size: 12px;
  color: var(--text-3);
}

/* 堆叠比例条：accent 单色家族梯度（color-mix 随主题自适应），misc 用 border 色弱化 */
.cache-bar {
  height: 10px;
  border-radius: 999px;
  background: var(--chip-bg);
  display: flex;
  overflow: hidden;
}

.cache-seg {
  height: 100%;
  transition: width 0.4s ease;
}

.seg-web {
  background: var(--accent);
}

.seg-code {
  background: color-mix(in srgb, var(--accent) 65%, var(--bg));
}

.seg-gpu {
  background: color-mix(in srgb, var(--accent) 32%, var(--bg));
}

.seg-misc {
  background: var(--border);
}

.cache-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 16px;
}

.cache-lg {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--text-3);
}

.cache-lg i {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex: none;
}

.cache-lg b {
  font-size: 12px;
  font-weight: 500;
  color: var(--text);
  font-variant-numeric: tabular-nums;
}

/* 分类明细行 */
.cache-rows {
  overflow: hidden;
}

.cache-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 13px 20px;
}

.cache-row + .cache-row {
  border-top: 1px solid var(--border-soft);
}

.cache-row-ic {
  color: var(--text-3);
  display: inline-flex;
  flex: none;
}

.cache-row-main {
  flex: 1;
  min-width: 0;
}

.cache-row-name {
  font-size: 13.5px;
  font-weight: 500;
}

.cache-row-desc {
  margin-top: 2px;
  font-size: 12px;
  color: var(--text-3);
  line-height: 1.5;
}

.cache-row-size {
  font-size: 13px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  flex: none;
}

/* 数据安全声明 */
.cache-safety {
  display: flex;
  align-items: center;
  gap: 7px;
  margin: 2px 0 0;
  font-size: 12px;
  color: var(--text-3);
}

.cache-safety svg {
  color: var(--success);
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

/* ========== Tab 5: 知识库 ========== */
.kb-stats {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 12px;
  margin-bottom: 22px;
}

/* 统计卡底座由全局 .card 提供 */
.stat-item {
  padding: 16px;
  text-align: center;
}

/* 19px mono 大数字（与 Memory/Knowledge 统计卡同语言） */
.stat-value {
  display: block;
  font-size: 19px;
  font-weight: 600;
  font-family: var(--mono);
  letter-spacing: -0.02em;
  line-height: 1.2;
  margin-bottom: 4px;
}

.stat-label {
  font-size: 11px;
  color: var(--text-3);
}

/* 目录列表 */
.folder-list {
  margin-top: 10px;
  max-height: 300px;
  overflow-y: auto;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--panel);
}

.folder-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  cursor: pointer;
  transition: background 0.12s;
  border-bottom: 1px solid var(--border-soft);
}

.folder-item:last-child {
  border-bottom: none;
}

.folder-item:hover {
  background: var(--hover);
}

.folder-item.selected {
  background: var(--accent-soft);
}

/* 纯 CSS 勾选框：14px 方框，选中 accent 填充 + 白勾（替代 ☑/☐ emoji） */
.folder-checkbox {
  width: 14px;
  height: 14px;
  flex: none;
  border: 1.5px solid var(--text-3);
  border-radius: 4px;
  position: relative;
  transition: background 0.12s, border-color 0.12s;
}

.folder-checkbox.checked {
  background: var(--accent);
  border-color: var(--accent);
}

/* 白勾：旋转描边法绘制 */
.folder-checkbox.checked::after {
  content: "";
  position: absolute;
  left: 3.5px;
  top: 0.5px;
  width: 4px;
  height: 8px;
  border: solid #fff;
  border-width: 0 1.5px 1.5px 0;
  transform: rotate(45deg);
}

.folder-icon {
  color: var(--text-3);
  flex: none;
}

.folder-name {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  color: var(--text);
}

/* 空状态由全局 .empty-state 结构类接管，无需本地样式 */

.selected-folders {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 10px;
}

/* 已选目录行：选中语言（accent 描边 + 暖底） */
.selected-folder-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  background: var(--accent-soft);
  border: 1px solid color-mix(in srgb, var(--accent) 35%, transparent);
  border-radius: var(--r-md);
}

.selected-folder-item .folder-name {
  flex: 1;
}

.folder-stats {
  font-size: 11.5px;
  color: var(--text-3);
  font-family: var(--mono);
}

/* 移除按钮挂全局 .icon-btn.danger，无需本地样式 */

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
</style>
