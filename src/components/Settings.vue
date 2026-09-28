<script setup lang="ts">
import { ref, computed, onMounted } from 'vue';
import ToolboxManager from './ToolboxManager.vue';

const appVersion = '2.5.11';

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
  { label: 'DeepSeek', name: 'DeepSeek', base_url: 'https://api.deepseek.com', default_models: '["deepseek-v4-flash", "deepseek-v4-pro"]' },
  { label: 'DashScope (阿里云)', name: 'DashScope', base_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1', default_models: '["qwen3.7-plus", "qwen3.7-max", "qwen3.6-plus]' },
  { label: '智谱AI (Zhipu)', name: 'Zhipu', base_url: 'https://open.bigmodel.cn/api/paas/v4/', default_models: '["glm-5", "glm-5.1"]' },
  { label: 'OpenAI', name: 'OpenAI', base_url: 'https://api.openai.com/v1', default_models: '["gpt-3.5-turbo", "gpt-4"]' },
  { label: 'Ollama', name: 'Ollama', base_url: 'http://localhost:11434/v1', default_models: '[]' },
];

const activeTab = ref<'profiles' | 'providers' | 'vault' | 'workspace' | 'knowledge' | 'toolbox'>('profiles');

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

onMounted(async () => {
  await loadProfiles();
  await loadProviders();
  await loadVaultConfig();
  await loadWorkspaceConfig();
  await loadKBConfig();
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
    <div class="settings-topbar">
      <h2>设置</h2>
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
      </div>
    </div>

    <div class="settings-content">
      <!-- Tab 1: Personality Profiles -->
      <section v-if="activeTab === 'profiles'" class="settings-section">
        <header>
          <h3>人格配置</h3>
          <button class="btn-primary" @click="openNewProfileForm">+ 新建方案</button>
        </header>

        <p class="hint" style="margin-top: -16px; margin-bottom: 20px;">
          每个人格方案定义了 AI 的系统提示词和行为参数，切换方案即可改变 AI 的"人格"风格。
        </p>

        <div class="profiles-list">
          <div 
            v-for="p in profiles" 
            :key="p.id" 
            class="profile-card"
            :class="{ active: p.is_active }"
          >
            <div class="profile-card-header">
              <span class="profile-avatar">{{ p.avatar || '🤖' }}</span>
              <div class="profile-info">
                <h4>{{ p.name }}</h4>
                <p class="profile-desc">{{ p.description || '暂无描述' }}</p>
              </div>
              <span v-if="p.is_active" class="profile-active-badge">使用中 ✓</span>
            </div>
            <div class="profile-card-meta">
              <span class="meta-item">T: {{ p.temperature }}</span>
              <span class="meta-item">M: {{ p.max_tokens === 0 ? '不限' : p.max_tokens }}</span>
              <span v-if="p.is_builtin" class="meta-item builtin-tag">内置</span>
            </div>
            <div class="profile-card-actions">
              <button v-if="!p.is_active" class="btn-use" @click="activateProfile(p.id)">使用</button>
              <button @click="openEditProfileForm(p)">编辑</button>
              <button @click="duplicateProfile(p.id)">复制</button>
              <button v-if="!p.is_builtin" class="text-danger" @click="deleteProfile(p.id)">删除</button>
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
          <div v-for="p in providers" :key="p.id" class="provider-card" :class="{ active: p.is_active }">
            <div class="card-header">
              <span class="badge">{{ p.type }}</span>
              <h4>{{ p.name }}</h4>
              <div class="actions">
                <button @click="editProvider(p)">编辑</button>
                <button @click="deleteProvider(p.id)" class="text-danger">删除</button>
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

        <div class="form-group">
          <label>仓库目录</label>
          <div class="path-selector">
            <input v-model="vaultPath" placeholder="选择笔记仓库目录..." readonly>
            <button class="btn-secondary" @click="selectVaultDirectory">选择目录</button>
          </div>
          <p class="hint">选择包含 Markdown 笔记的本地目录作为仓库。支持 Obsidian Vault 目录。</p>
        </div>

        <div class="form-group">
          <label>默认保存文件夹 (Kiko Folder)</label>
          <input v-model="kikoFolder" placeholder="例如: KikoAI">
          <p class="hint">AI 创建的新笔记将保存到此子目录下。</p>
        </div>

        <div class="form-group">
          <label>附件目录名 (Attachments Folder)</label>
          <input v-model="vaultAttachmentsFolder" placeholder="attachments">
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

        <div class="form-group">
          <label>工作空间目录</label>
          <div class="path-selector">
            <input v-model="workspacePath" placeholder="选择工作空间目录..." readonly>
            <button class="btn-secondary" @click="selectWorkspaceDirectory">选择目录</button>
          </div>
          <p class="hint">Agent 下载和保存的文件将存放在此目录下。建议与笔记仓库目录分开使用。</p>
        </div>

        <div class="form-group">
          <label>子目录组织方式</label>
          <select v-model="workspaceSubdirPolicy">
            <option value="by_type">按文件类型（images/documents/audio/other）</option>
            <option value="by_date">按日期（年月归档）</option>
            <option value="flat">平铺（不分子目录）</option>
          </select>
          <p class="hint">控制保存文件时的目录组织方式。</p>
        </div>

        <div class="form-group">
          <label>单文件大小上限 (MB)</label>
          <input type="number" v-model.number="workspaceMaxFileSize" min="1" max="500" placeholder="50">
          <p class="hint">超过此大小的文件将被拒绝保存。默认 50MB。</p>
        </div>

        <div class="form-group">
          <label>下载超时 (秒)</label>
          <input type="number" v-model.number="workspaceDownloadTimeout" min="5" max="300" placeholder="30">
          <p class="hint">从 URL 下载文件的超时时间。默认 30 秒。</p>
        </div>
      </section>

      <!-- Tab 5: Knowledge Base -->
      <section v-if="activeTab === 'knowledge'" class="settings-section">
        <header>
          <h3>知识库配置</h3>
          <div class="header-actions">
            <button class="btn-secondary" @click="kbFetchFolders" :disabled="kbIsLoading">
              {{ kbIsLoading ? '获取中...' : '获取文件夹' }}
            </button>
            <button class="btn-primary" @click="kbScanNotes" :disabled="kbIsScanning || kbFolders.filter(f => f.is_selected).length === 0">
              {{ kbIsScanning ? '扫描中...' : '扫描笔记' }}
            </button>
          </div>
        </header>

        <div class="kb-stats">
          <div class="stat-item">
            <span class="stat-value">{{ kbStats.folderCount }}</span>
            <span class="stat-label">已选目录</span>
          </div>
          <div class="stat-item">
            <span class="stat-value">{{ kbStats.noteCount }}</span>
            <span class="stat-label">笔记总数</span>
          </div>
          <div class="stat-item">
            <span class="stat-value">{{ kbStats.indexedCount }}</span>
            <span class="stat-label">已索引</span>
          </div>
          <div class="stat-item">
            <span class="stat-value">{{ kbStats.totalWords.toLocaleString() }}</span>
            <span class="stat-label">总字数</span>
          </div>
        </div>

        <div class="form-group">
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
              <span class="folder-checkbox">{{ isFolderSelected(folder) ? '☑' : '☐' }}</span>
              <span class="folder-icon">📁</span>
              <span class="folder-name">{{ folder }}</span>
            </div>
          </div>
          <div v-else class="empty-folders">
            <p>点击「获取文件夹」从笔记仓库加载目录列表</p>
          </div>
        </div>

        <div class="form-group" v-if="kbFolders.filter(f => f.is_selected).length > 0">
          <label>已选择的目录</label>
          <div class="selected-folders">
            <div v-for="folder in kbFolders.filter(f => f.is_selected)" :key="folder.id" class="selected-folder-item">
              <span class="folder-icon">📁</span>
              <span class="folder-name">{{ folder.path }}</span>
              <span class="folder-stats">{{ folder.note_count }} 篇笔记</span>
              <button class="btn-remove" @click="toggleFolderSelection(folder.path)">×</button>
            </div>
          </div>
        </div>
      </section>

      <!-- Tab 5: Toolbox -->
      <section v-if="activeTab === 'toolbox'" class="settings-section">
        <ToolboxManager />
      </section>

      <!-- Footer: Version Info -->
      <footer class="settings-footer">
        <span class="version">KikoAI Agent v{{ appVersion }}</span>
        <span class="copyright">© 2025-2026 Moaono.com All rights reserved.</span>
      </footer>
    </div>

    <!-- Profile Modal -->
    <div v-if="showProfileForm" class="modal-overlay">
      <div class="modal profile-modal">
        <h3>{{ editingProfile ? '编辑人格方案' : '新建人格方案' }}</h3>
        
        <div class="form-group">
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

        <div class="form-group">
          <label>方案名称</label>
          <input v-model="profileForm.name" placeholder="例如: 温柔陪伴">
        </div>

        <div class="form-group">
          <label>方案描述</label>
          <input v-model="profileForm.description" placeholder="简短描述这个人格的特点">
        </div>

        <div class="form-group">
          <label>System Prompt (系统提示词)</label>
          <textarea 
            v-model="profileForm.system_prompt" 
            rows="5" 
            placeholder="你是一个乐于助人的 AI 助手..."
          ></textarea>
          <p class="hint">这是决定 AI 人格的核心配置，将作为第一条消息发送给 AI。</p>
        </div>

        <div class="form-group">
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

        <div class="form-group">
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
          <button @click="showProfileForm = false">取消</button>
          <button class="btn-primary" @click="saveProfile">保存方案</button>
        </div>
      </div>
    </div>

    <!-- Provider Modal -->
    <div v-if="showForm" class="modal-overlay">
      <div class="modal">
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

        <div v-if="!editingId && addMode === 'preset'" class="form-group">
          <label>选择服务商</label>
          <select v-model="selectedPresetIndex" @change="onPresetChange">
            <option v-for="(p, index) in PRESET_PROVIDERS" :key="p.name + '-' + index" :value="index">
              {{ p.label }}
            </option>
          </select>
        </div>

        <div class="form-group">
          <label>名称</label>
          <input v-model="form.name" placeholder="例如: OpenAI, DeepSeek" :readonly="!editingId && addMode === 'preset'">
        </div>
        
        <div class="form-group" v-if="editingId || addMode === 'custom'">
          <label>类型</label>
          <select v-model="form.type">
            <option value="openai">OpenAI Compatible</option>
          </select>
        </div>
        
        <div class="form-group">
          <label>Base URL</label>
          <input v-model="form.base_url" placeholder="https://api.openai.com/v1" :readonly="!editingId && addMode === 'preset'">
        </div>
        
        <div class="form-group">
          <label>API Key</label>
          <input v-model="form.api_key" type="password" placeholder="sk-...">
        </div>
        
        <div class="form-group">
          <label>
            支持模型
            <span 
              v-if="canAutoFetch()" 
              @click="fetchModels(false)" 
              class="refresh-link"
            >
              🔄 自动获取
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
                class="model-input"
              >
              <button class="btn-add-model" @click="addModel">+ 添加</button>
            </div>
          </div>
          <p class="hint">输入模型名称后按 Enter 或点击添加按钮。点击标签上的 × 可删除模型。</p>
        </div>
        
        <div class="modal-actions">
          <button @click="showForm = false">取消</button>
          <button class="btn-primary" @click="saveProvider">保存</button>
        </div>
      </div>
    </div>

    <!-- 确认对话框 -->
    <div v-if="showConfirm" class="confirm-overlay" @click.self="handleConfirm(false)">
      <div class="confirm-dialog">
        <h4>{{ confirmTitle }}</h4>
        <p>{{ confirmMessage }}</p>
        <div class="confirm-actions">
          <button class="confirm-btn cancel" @click="handleConfirm(false)">取消</button>
          <button class="confirm-btn confirm" @click="handleConfirm(true)">确定</button>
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
.settings-page {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--glass-bg);
  color: var(--text);
  overflow: hidden;
  padding-top: 48px;
}

.settings-topbar {
  width: 100%;
  height: 64px;
  background: rgba(255, 255, 255, 0.015);
  border-bottom: 1px solid var(--line);
  padding: 0 28px;
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 30px;
  flex-shrink: 0;
}

.settings-topbar h2,
.tabs {
  -webkit-app-region: no-drag;
}

.settings-topbar h2 {
  font-size: var(--fs-md);
  font-weight: 500;
  margin: 0;
  color: var(--text);
  margin-right: 20px;
}

.tabs {
  display: flex;
  flex-direction: row;
  gap: 4px;
  height: 100%;
}

.tab-item {
  padding: 0 18px;
  display: flex;
  align-items: center;
  cursor: pointer;
  color: var(--muted);
  transition: all 0.25s ease;
  font-size: var(--fs-base);
  height: 100%;
  border-bottom: 2px solid transparent;
  letter-spacing: 0.3px;
}

.tab-item:hover {
  color: var(--text);
}

.tab-item.active {
  color: var(--text);
  border-bottom: 2px solid var(--accent);
}

.settings-content {
  flex: 1;
  padding: 36px 48px;
  overflow-y: auto;
}

.settings-section {
  max-width: 100%;
  margin: 0 auto;
}

header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 28px;
  border-bottom: 1px solid var(--line);
  padding-bottom: 16px;
}

h3 {
  margin: 0;
  font-size: var(--fs-xl);
  font-weight: 500;
}

.form-group {
  margin-bottom: 22px;
}

.form-group label {
  display: block;
  margin-bottom: 10px;
  color: var(--muted);
  font-size: var(--fs-base);
  letter-spacing: 0.3px;
}

.form-group input,
.form-group select,
.form-group textarea {
  width: 100%;
  background: var(--input-bg);
  border: 1px solid var(--input-border);
  border-radius: var(--radius-lg);
  padding: 12px 14px;
  color: var(--text);
  font-size: var(--fs-md);
  box-sizing: border-box;
  transition: all 0.2s ease;
}

/* Range 滑块样式 */
.form-group input[type="range"] {
  -webkit-appearance: none;
  appearance: none;
  width: 100%;
  height: 6px;
  background: rgba(255, 255, 255, 0.08);
  border-radius: var(--radius-xs);
  border: none;
  padding: 0;
  cursor: pointer;
  outline: none;
}

/* 不限制回复长度复选框：横向排列，与滑块上下间距 */
.form-group .checkbox-label {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-secondary, rgba(255, 255, 255, 0.6));
  cursor: pointer;
  user-select: none;
  margin-bottom: 4px;
}

.form-group .checkbox-label input[type="checkbox"] {
  /* 覆盖通用 input 样式，还原原生 checkbox 外观 */
  width: auto;
  margin: 0;
  padding: 0;
  background: none;
  border: none;
  border-radius: 0;
  cursor: pointer;
  accent-color: var(--accent);
}

/* 滑块禁用态（勾选"不限制"时置灰） */
.form-group input[type="range"]:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}

.form-group input[type="range"]::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--accent);
  cursor: pointer;
  border: 2px solid rgba(255, 255, 255, 0.1);
  box-shadow: 0 0 8px var(--accent-glow);
  transition: transform 0.15s ease;
}

.form-group input[type="range"]::-webkit-slider-thumb:hover {
  transform: scale(1.15);
}

.form-group input[type="range"]::-moz-range-thumb {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--accent);
  cursor: pointer;
  border: 2px solid rgba(255, 255, 255, 0.1);
  box-shadow: 0 0 8px var(--accent-glow);
}

.form-group input[type="range"]::-moz-range-track {
  height: 6px;
  background: rgba(255, 255, 255, 0.08);
  border-radius: var(--radius-xs);
  border: none;
}

.form-group input:focus:not([type="range"]),
.form-group textarea:focus {
  outline: none;
  border-color: var(--accent);
  background: rgba(255, 255, 255, 0.05);
}

.form-group select option {
  background-color: var(--panel);
  color: var(--text);
}

.hint {
  font-size: var(--fs-sm);
  color: var(--muted);
  margin-top: 8px;
  line-height: 1.5;
}

.btn-primary {
  background: var(--accent);
  color: var(--bg);
  border: none;
  padding: 10px 22px;
  border-radius: var(--radius-md);
  cursor: pointer;
  font-size: var(--fs-base);
  font-weight: 500;
  transition: all 0.2s ease;
}

.btn-primary:hover {
  opacity: 0.9;
  transform: translateY(-1px);
}

.profiles-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 16px;
}

.profile-card {
  background: var(--card-bg);
  border: 1px solid var(--card-border);
  border-radius: var(--radius-lg);
  padding: 20px;
  transition: all 0.25s ease;
}

.profile-card:hover {
  background: var(--hover-bg);
}

.profile-card.active {
  border-color: var(--accent);
  background: var(--accent-glow);
  box-shadow: 0 0 0 1px var(--accent), inset 0 0 12px var(--accent-glow);
}

.profile-card-header {
  display: flex;
  align-items: center;
  gap: 14px;
  margin-bottom: 12px;
}

.profile-avatar {
  font-size: var(--fs-3xl);
  width: 44px;
  height: 44px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(255, 255, 255, 0.05);
  border-radius: var(--radius-lg);
  flex-shrink: 0;
}

.profile-info {
  flex: 1;
  min-width: 0;
}

.profile-info h4 {
  margin: 0;
  font-size: var(--fs-md);
  font-weight: 500;
}

.profile-desc {
  font-size: var(--fs-sm);
  color: var(--muted);
  margin: 4px 0 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.profile-active-badge {
  background: var(--accent);
  color: var(--bg);
  padding: 4px 12px;
  border-radius: var(--radius-full);
  font-size: var(--fs-sm);
  font-weight: 500;
  flex-shrink: 0;
  white-space: nowrap;
}

.profile-card-meta {
  display: flex;
  gap: 8px;
  margin-bottom: 14px;
  flex-wrap: wrap;
}

.meta-item {
  font-size: var(--fs-sm);
  color: var(--muted);
  background: rgba(255, 255, 255, 0.04);
  padding: 3px 10px;
  border-radius: var(--radius-md);
}

.meta-item.builtin-tag {
  color: var(--accent);
  background: rgba(214, 208, 196, 0.08);
}

.profile-card-actions {
  display: flex;
  gap: 8px;
  padding-top: 14px;
  border-top: 1px solid var(--line);
}

.profile-card-actions button {
  background: none;
  border: 1px solid rgba(255, 255, 255, 0.06);
  color: var(--muted);
  cursor: pointer;
  font-size: var(--fs-sm);
  padding: 6px 14px;
  border-radius: var(--radius-md);
  transition: all 0.2s;
}

.profile-card-actions button:hover {
  color: var(--text);
  background: rgba(255, 255, 255, 0.05);
}

.profile-card-actions .btn-use {
  background: var(--accent);
  color: var(--bg);
  border-color: var(--accent);
  font-weight: 500;
}

.profile-card-actions .btn-use:hover {
  opacity: 0.9;
}

.profile-card-actions .text-danger:hover {
  color: var(--error) !important;
  border-color: var(--error);
}

.profile-modal {
  width: 500px;
  max-height: 85vh;
  overflow-y: auto;
}

.avatar-picker {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.avatar-option {
  font-size: var(--fs-2xl);
  width: 40px;
  height: 40px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-lg);
  cursor: pointer;
  background: rgba(255, 255, 255, 0.04);
  border: 2px solid transparent;
  transition: all 0.2s;
}

.avatar-option:hover {
  background: rgba(255, 255, 255, 0.08);
}

.avatar-option.selected {
  border-color: var(--accent);
  background: var(--accent-glow);
}

.range-labels {
  display: flex;
  justify-content: space-between;
  font-size: var(--fs-sm);
  color: var(--muted);
  margin-top: 4px;
}

.providers-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 16px;
}

.provider-card {
  background: var(--card-bg);
  border: 1px solid var(--card-border);
  border-radius: var(--radius-lg);
  padding: 20px;
  transition: all 0.25s ease;
}

.provider-card:hover {
  background: var(--hover-bg);
}

.provider-card.active {
  border-color: var(--accent);
  background: var(--accent-glow);
  box-shadow: 0 0 0 1px var(--accent), inset 0 0 12px var(--accent-glow);
}

.card-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 14px;
}

.card-header h4 {
  margin: 0;
  flex: 1;
  margin-left: 10px;
  font-weight: 500;
}

.badge {
  background: rgba(255, 255, 255, 0.06);
  padding: 3px 8px;
  border-radius: var(--radius-md);
  font-size: var(--fs-sm);
  text-transform: uppercase;
  letter-spacing: 0.5px;
}

.actions button {
  background: none;
  border: none;
  color: var(--muted);
  cursor: pointer;
  font-size: var(--fs-sm);
  margin-left: 8px;
  padding: 4px 8px;
  border-radius: var(--radius-sm);
  transition: all 0.2s;
}

.actions button:hover {
  color: var(--text);
  background: rgba(255, 255, 255, 0.05);
}

.text-danger:hover {
  color: var(--error) !important;
}

.card-body p {
  font-size: var(--fs-base);
  color: var(--muted);
  word-break: break-all;
  margin: 6px 0;
  line-height: 1.5;
}

.card-footer {
  margin-top: 14px;
  padding-top: 14px;
  border-top: 1px solid var(--line);
}

.switch {
  display: flex;
  align-items: center;
  cursor: pointer;
}

.switch input {
  display: none;
}

.slider {
  width: 38px;
  height: 22px;
  background-color: var(--input-border);
  border-radius: var(--radius-full);
  position: relative;
  transition: 0.3s ease;
  margin-right: 12px;
}

.slider:before {
  content: "";
  position: absolute;
  height: 16px;
  width: 16px;
  left: 3px;
  bottom: 3px;
  background-color: var(--muted);
  border-radius: 50%;
  transition: 0.3s ease;
}

input:checked + .slider {
  background-color: var(--accent);
}

input:checked + .slider:before {
  transform: translateX(16px);
  background-color: var(--bg);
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
  z-index: var(--z-modal);
  backdrop-filter: blur(8px);
}

.modal {
  background: var(--panel);
  border: 1px solid var(--line);
  padding: 32px;
  border-radius: var(--radius-xl);
  width: 450px;
  color: var(--text);
  box-shadow: 0 20px 50px rgba(0, 0, 0, 0.3);
}

.modal h3 {
  margin-top: 0;
  margin-bottom: 20px;
  font-weight: 500;
}

.modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 25px;
}

.modal-actions button {
  padding: 10px 18px;
  border-radius: var(--radius-md);
  cursor: pointer;
  border: 1px solid var(--line);
  background: transparent;
  color: var(--text);
  font-size: var(--fs-base);
  transition: all 0.2s;
}

.modal-actions .btn-primary {
  background: var(--accent);
  border: none;
  color: var(--bg);
  font-weight: 500;
}

.mode-toggle {
  display: flex;
  margin-bottom: 20px;
  background: rgba(255, 255, 255, 0.03);
  padding: 4px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--line);
}

.mode-toggle button {
  flex: 1;
  background: transparent;
  border: none;
  color: var(--muted);
  padding: 10px;
  border-radius: var(--radius-md);
  cursor: pointer;
  transition: all 0.2s;
  font-size: var(--fs-base);
}

.mode-toggle button:hover {
  color: var(--text);
}

.mode-toggle button.active {
  background: var(--accent);
  color: var(--bg);
  font-weight: 500;
}

.refresh-link {
  margin-left: 10px;
  font-size: var(--fs-sm);
  color: var(--accent);
  cursor: pointer;
  transition: opacity 0.2s;
}

.refresh-link:hover {
  opacity: 0.8;
}

.model-tags-container {
  background: var(--input-bg);
  border: 1px solid var(--input-border);
  border-radius: var(--radius-lg);
  padding: 12px;
}

.model-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 12px;
  min-height: 10px;
}

.model-tag {
  display: inline-flex;
  align-items: center;
  background: var(--accent-glow);
  border: 1px solid rgba(214, 208, 196, 0.2);
  border-radius: var(--radius-full);
  padding: 5px 12px;
  font-size: var(--fs-sm);
  color: var(--text);
  transition: all 0.2s;
}

.model-tag:hover {
  background: rgba(214, 208, 196, 0.2);
}

.tag-remove {
  background: none;
  border: none;
  color: var(--muted);
  margin-left: 8px;
  padding: 0;
  font-size: var(--fs-lg);
  cursor: pointer;
  line-height: 1;
  transition: color 0.2s;
}

.tag-remove:hover {
  color: var(--error);
}

.model-input-row {
  display: flex;
  gap: 10px;
}

.model-input {
  flex: 1;
  background: rgba(0, 0, 0, 0.2);
  border: 1px solid rgba(255, 255, 255, 0.06);
  border-radius: var(--radius-md);
  padding: 10px 14px;
  color: var(--text);
  font-size: var(--fs-base);
}

.model-input:focus {
  outline: none;
  border-color: var(--accent);
}

.btn-add-model {
  background: var(--accent-glow);
  border: 1px solid rgba(214, 208, 196, 0.2);
  border-radius: var(--radius-md);
  padding: 10px 18px;
  color: var(--text);
  cursor: pointer;
  font-size: var(--fs-base);
  transition: all 0.2s;
}

.btn-add-model:hover {
  background: rgba(214, 208, 196, 0.2);
}

.settings-footer {
  max-width: 100%;
  margin: 40px auto 0;
  padding: 20px 0;
  border-top: 1px solid var(--line);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
}

.settings-footer .version {
  font-size: var(--fs-base);
  color: var(--accent);
  font-weight: 500;
}

.settings-footer .copyright {
  font-size: var(--fs-sm);
  color: var(--muted);
}

.header-actions {
  display: flex;
  gap: 10px;
}

.btn-secondary {
  background: transparent;
  border: 1px solid var(--input-border);
  color: var(--text);
  padding: 10px 20px;
  border-radius: var(--radius-md);
  cursor: pointer;
  font-size: var(--fs-base);
  transition: all 0.2s;
}

.btn-secondary:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}

.btn-secondary:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.kb-stats {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 14px;
  margin-bottom: 25px;
}

.stat-item {
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid rgba(255, 255, 255, 0.04);
  border-radius: var(--radius-lg);
  padding: 18px;
  text-align: center;
}

.stat-value {
  display: block;
  font-size: var(--fs-2xl);
  font-weight: 500;
  color: var(--accent);
  margin-bottom: 6px;
}

.stat-label {
  font-size: var(--fs-sm);
  color: var(--muted);
  text-transform: uppercase;
  letter-spacing: 0.5px;
}

.folder-list {
  max-height: 300px;
  overflow-y: auto;
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: rgba(0, 0, 0, 0.1);
}

.folder-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  cursor: pointer;
  transition: all 0.2s;
  border-bottom: 1px solid rgba(255, 255, 255, 0.03);
}

.folder-item:last-child {
  border-bottom: none;
}

.folder-item:hover {
  background: rgba(255, 255, 255, 0.03);
}

.folder-item.selected {
  background: var(--accent-glow);
}

.folder-checkbox {
  font-size: var(--fs-lg);
  color: var(--muted);
}

.folder-item.selected .folder-checkbox {
  color: var(--accent);
}

.folder-icon {
  font-size: var(--fs-lg);
}

.folder-name {
  flex: 1;
  font-size: var(--fs-base);
  color: var(--text);
}

.empty-folders {
  padding: 40px;
  text-align: center;
  color: var(--muted);
  border: 1px dashed var(--line);
  border-radius: var(--radius-lg);
}

.selected-folders {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.selected-folder-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  background: var(--accent-glow);
  border: 1px solid rgba(214, 208, 196, 0.15);
  border-radius: var(--radius-lg);
}

.selected-folder-item .folder-name {
  flex: 1;
}

.folder-stats {
  font-size: var(--fs-sm);
  color: var(--muted);
}

.btn-remove {
  background: none;
  border: none;
  color: var(--muted);
  font-size: var(--fs-xl);
  cursor: pointer;
  padding: 0 5px;
  transition: color 0.2s;
}

.btn-remove:hover {
  color: var(--error);
}

:root[data-theme="light"] .settings-topbar {
  background: rgba(0, 0, 0, 0.01);
}

:root[data-theme="light"] .tab-item.active {
  border-bottom: 2px solid var(--accent);
}

:root[data-theme="light"] .provider-card {
  background: rgba(0, 0, 0, 0.02);
  border: 1px solid rgba(0, 0, 0, 0.03);
}

:root[data-theme="light"] .provider-card:hover {
  background: rgba(0, 0, 0, 0.03);
}

:root[data-theme="light"] .profile-card {
  background: rgba(0, 0, 0, 0.02);
  border: 1px solid rgba(0, 0, 0, 0.03);
}

:root[data-theme="light"] .profile-card:hover {
  background: rgba(0, 0, 0, 0.03);
}

:root[data-theme="light"] .slider {
  background-color: rgba(0, 0, 0, 0.1);
}

:root[data-theme="light"] .stat-item {
  background: rgba(0, 0, 0, 0.02);
  border: 1px solid rgba(0, 0, 0, 0.03);
}

:root[data-theme="light"] .form-group input[type="range"] {
  background: rgba(0, 0, 0, 0.08);
}

:root[data-theme="light"] .form-group input[type="range"]::-webkit-slider-thumb {
  border-color: rgba(0, 0, 0, 0.1);
}

:root[data-theme="light"] .form-group input[type="range"]::-moz-range-thumb {
  border-color: rgba(0, 0, 0, 0.1);
}

:root[data-theme="light"] .form-group input[type="range"]::-moz-range-track {
  background: rgba(0, 0, 0, 0.08);
}

.confirm-overlay {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: var(--z-overlay);
  animation: fadeIn 0.2s ease;
}

.confirm-dialog {
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: var(--radius-xl);
  padding: 24px;
  min-width: 320px;
  max-width: 400px;
  box-shadow: 0 20px 60px rgba(0, 0, 0, 0.4);
  animation: scaleIn 0.2s ease;
}

.confirm-dialog h4 {
  margin: 0 0 12px;
  font-size: var(--fs-md);
  font-weight: 500;
  color: var(--text);
}

.confirm-dialog p {
  margin: 0 0 24px;
  font-size: var(--fs-base);
  color: var(--muted);
  line-height: 1.6;
}

.confirm-actions {
  display: flex;
  gap: 12px;
  justify-content: flex-end;
}

.confirm-btn {
  padding: 10px 20px;
  border-radius: var(--radius-lg);
  font-size: var(--fs-base);
  font-weight: 500;
  cursor: pointer;
  transition: all 0.2s ease;
  border: none;
}

.confirm-btn.cancel {
  background: rgba(255, 255, 255, 0.05);
  color: var(--muted);
  border: 1px solid rgba(255, 255, 255, 0.08);
}

.confirm-btn.cancel:hover {
  background: rgba(255, 255, 255, 0.08);
  color: var(--text);
}

.confirm-btn.confirm {
  background: var(--accent);
  color: #fff;
}

.confirm-btn.confirm:hover {
  filter: brightness(1.1);
}

.toast {
  position: fixed;
  bottom: 30px;
  left: 50%;
  transform: translateX(-50%);
  background: var(--panel);
  border: 1px solid var(--line);
  padding: 14px 24px;
  border-radius: var(--radius-lg);
  font-size: var(--fs-md);
  color: var(--text);
  z-index: var(--z-toast);
  box-shadow: 0 10px 40px rgba(0, 0, 0, 0.4);
  animation: slideUp 0.3s ease;
}

.toast.success {
  border-left: 3px solid var(--success);
}

.toast.error {
  border-left: 3px solid var(--error);
}

.toast.info {
  border-left: 3px solid var(--info);
}

@keyframes fadeIn {
  from { opacity: 0; }
  to { opacity: 1; }
}

@keyframes scaleIn {
  from {
    opacity: 0;
    transform: scale(0.95);
  }
  to {
    opacity: 1;
    transform: scale(1);
  }
}

@keyframes slideUp {
  from {
    opacity: 0;
    transform: translateX(-50%) translateY(20px);
  }
  to {
    opacity: 1;
    transform: translateX(-50%) translateY(0);
  }
}

/* 笔记仓库状态指示器 */
.vault-status {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  border-radius: var(--radius-md);
  margin-bottom: 16px;
  font-size: var(--fs-base);
}

.vault-status.ready {
  background: rgba(46, 204, 113, 0.1);
  color: var(--success);
}

.vault-status.notready {
  background: rgba(241, 196, 15, 0.1);
  color: var(--warning);
}

.vault-status .status-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  display: inline-block;
}

.vault-status.ready .status-dot {
  background: var(--success);
}

.vault-status.notready .status-dot {
  background: var(--warning);
}

.vault-status .note-count {
  margin-left: auto;
  font-size: var(--fs-sm);
  opacity: 0.8;
}

/* 目录选择器 */
.path-selector {
  display: flex;
  gap: 8px;
}

.path-selector input {
  flex: 1;
}
</style>
