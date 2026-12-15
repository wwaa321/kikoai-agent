<template>
  <!-- App 级首启引导向导：Teleport 到 body 的全局弹层（复用全局 modal 家族样式） -->
  <Teleport to="body">
    <div class="modal-overlay">
      <div class="modal-card modal-lg onboarding-card">
        <!-- 头部：步骤标题 + 纯 CSS 进度圆点 -->
        <header class="modal-header">
          <h3>{{ stepTitle }}</h3>
          <div class="wizard-steps" aria-hidden="true">
            <span
              v-for="(s, i) in FLOW_STEPS"
              :key="s"
              class="step-dot"
              :class="stepDotClass(i)"
            ></span>
          </div>
        </header>

        <div class="modal-body wizard-body">
          <!-- 内联错误条：任意步骤的保存失败在此提示，不阻断流程 -->
          <div v-if="error" class="error-bar">{{ error }}</div>

          <!-- ===== 步骤 0：欢迎 / 配置总览 ===== -->
          <div v-if="step === 'welcome'" class="welcome-pane">
            <p class="welcome-lead">
              只需三步即可完成基础配置。模型服务商是开始对话的必要条件，
              笔记仓库与工作空间可以现在配置，也可以之后再设置。
            </p>
            <ul class="checklist">
              <li class="check-item">
                <span class="check-dot" :class="{ done: isProviderReady }"></span>
                <div class="check-text">
                  <span class="check-title">模型服务商</span>
                  <span class="check-desc">对话能力的来源，至少配置一个</span>
                </div>
                <span class="check-state">{{ isProviderReady ? '已配置' : '未配置' }}</span>
              </li>
              <li class="check-item">
                <span class="check-dot" :class="{ done: isVaultReady }"></span>
                <div class="check-text">
                  <span class="check-title">笔记仓库</span>
                  <span class="check-desc">本地知识库目录，AI 助你搜索、创建和管理笔记</span>
                </div>
                <span class="check-state">{{ isVaultReady ? '已配置' : '未配置' }}</span>
              </li>
              <li class="check-item">
                <span class="check-dot" :class="{ done: isWorkspaceReady }"></span>
                <div class="check-text">
                  <span class="check-title">工作空间</span>
                  <span class="check-desc">Agent 任务文件的存放目录（下载、导出等）</span>
                </div>
                <span class="check-state">{{ isWorkspaceReady ? '已配置' : '未配置' }}</span>
              </li>
            </ul>
          </div>

          <!-- ===== 步骤 1：模型服务商（硬步骤，可跳过） ===== -->
          <div v-else-if="step === 'provider'" class="provider-pane">
            <label class="field">
              <span class="field-label">预置服务商</span>
              <select v-model="selectedPreset" class="field-input">
                <option value="">— 手动填写 —</option>
                <option v-for="p in PRESET_PROVIDERS" :key="p.name" :value="p.name">{{ p.label }}</option>
              </select>
            </label>
            <div class="field-grid">
              <label class="field">
                <span class="field-label">名称</span>
                <input v-model.trim="providerForm.name" class="field-input" placeholder="如 DeepSeek" />
              </label>
              <label class="field">
                <span class="field-label">API 地址</span>
                <input v-model.trim="providerForm.baseUrl" class="field-input" placeholder="https://..." />
              </label>
            </div>
            <label class="field">
              <span class="field-label">API Key</span>
              <input
                v-model.trim="providerForm.apiKey"
                class="field-input"
                type="password"
                placeholder="服务商控制台获取的密钥"
              />
            </label>
            <label class="field">
              <span class="field-label">模型（多个用英文逗号分隔，可留空稍后获取）</span>
              <input v-model.trim="providerForm.modelsText" class="field-input" placeholder="如 deepseek-chat, deepseek-reasoner" />
            </label>
          </div>

          <!-- ===== 步骤 2：笔记仓库（推荐步骤，可跳过） ===== -->
          <div v-else-if="step === 'vault'" class="vault-pane">
            <p class="pane-lead">
              指定笔记仓库目录。可以新建一个专属目录，也可以直接选择已有的笔记仓库（如 Obsidian 库）。
            </p>
            <div class="path-row">
              <input class="field-input path-input" :value="vaultForm.path" readonly placeholder="尚未选择目录" />
            </div>
            <div class="path-actions">
              <button class="btn-cancel" @click="useSuggestedVaultPath">使用默认路径</button>
              <button class="btn-cancel" @click="selectVaultDirectory">选择已有目录</button>
            </div>
            <p v-if="status?.suggestedVaultPath" class="path-hint">默认路径：{{ status.suggestedVaultPath }}</p>
          </div>

          <!-- ===== 步骤 3：工作空间（推荐步骤，可跳过） ===== -->
          <div v-else-if="step === 'workspace'" class="workspace-pane">
            <p class="pane-lead">
              指定工作空间目录，Agent 执行任务时产生的文件（下载、导出等）会存放在这里。
            </p>
            <div class="path-row">
              <input class="field-input path-input" :value="workspaceForm.path" readonly placeholder="尚未选择目录" />
            </div>
            <div class="path-actions">
              <button class="btn-cancel" @click="useSuggestedWorkspacePath">使用默认路径</button>
              <button class="btn-cancel" @click="selectWorkspaceDirectory">选择已有目录</button>
            </div>
            <p v-if="status?.suggestedWorkspacePath" class="path-hint">默认路径：{{ status.suggestedWorkspacePath }}</p>
          </div>

          <!-- ===== 步骤 4：扩展工具（可选，勾选即时生效） ===== -->
          <div v-else-if="step === 'toolbox'" class="toolbox-pane">
            <p class="pane-lead">
              启用后工具会出现在侧边栏，AI 也将获得对应能力。现在不选也没关系，之后随时可以调整。
            </p>
            <ul class="tool-pick-list">
              <li
                v-for="tool in recommendedTools"
                :key="tool.id"
                class="tool-pick-card"
                :class="{ picked: isToolPicked(tool.id) }"
              >
                <label class="tool-pick-row">
                  <input
                    type="checkbox"
                    :checked="isToolPicked(tool.id)"
                    @change="handleToggleTool(tool.id, ($event.target as HTMLInputElement).checked)"
                  />
                  <span class="tool-pick-check"></span>
                  <div class="tool-pick-text">
                    <span class="tool-pick-name">{{ tool.name }}</span>
                    <span class="tool-pick-desc">{{ tool.description }}</span>
                  </div>
                </label>
              </li>
            </ul>
            <p class="toolbox-more-hint">
              更多工具（备忘录、待办清单、定时任务等）可在 设置 → 工具箱 中查看启用
            </p>
          </div>

          <!-- ===== 步骤 5：完成总结 ===== -->
          <div v-else-if="step === 'finish'" class="finish-pane">
            <ul class="checklist">
              <li class="check-item">
                <span class="check-dot" :class="{ done: isProviderReady }"></span>
                <div class="check-text">
                  <span class="check-title">模型服务商</span>
                  <span class="check-desc">{{ isProviderReady ? '已配置，可以开始对话' : '已跳过 —— 发送消息前请在 设置 → 模型服务商 中配置' }}</span>
                </div>
              </li>
              <li class="check-item">
                <span class="check-dot" :class="{ done: isVaultReady }"></span>
                <div class="check-text">
                  <span class="check-title">笔记仓库</span>
                  <span class="check-desc">{{ isVaultReady ? '已配置' : '已跳过 —— 可在 设置 → 笔记仓库 中随时配置' }}</span>
                </div>
              </li>
              <li class="check-item">
                <span class="check-dot" :class="{ done: isWorkspaceReady }"></span>
                <div class="check-text">
                  <span class="check-title">工作空间</span>
                  <span class="check-desc">{{ isWorkspaceReady ? '已配置' : '已跳过 —— 可在 设置 → 工作空间 中随时配置' }}</span>
                </div>
              </li>
              <li class="check-item">
                <span class="check-dot done"></span>
                <div class="check-text">
                  <span class="check-title">扩展工具</span>
                  <span class="check-desc">已启用 {{ enabledRecommendedCount }} 个精选工具，其余可在 设置 → 工具箱 中调整</span>
                </div>
              </li>
            </ul>
          </div>
        </div>

        <!-- 底部按钮区：随步骤切换主/次行动 -->
        <footer class="modal-actions wizard-actions">
          <!-- 次级按钮区（左） -->
          <div class="actions-left">
            <button v-if="step !== 'welcome' && step !== 'finish'" class="btn-cancel" @click="skipCurrentStep">
              跳过此步
            </button>
            <button v-else-if="step === 'welcome'" class="btn-cancel" @click="skipWizard">跳过引导</button>
            <button v-else class="btn-cancel" @click="step = 'toolbox'">返回检查</button>
          </div>
          <!-- 主按钮区（右） -->
          <button
            v-if="step === 'welcome'"
            class="btn-save"
            :disabled="!status"
            @click="step = 'provider'"
          >开始配置</button>
          <button
            v-else-if="step === 'provider'"
            class="btn-save"
            :disabled="!providerFormValid || saving"
            @click="saveProvider"
          >{{ saving ? '保存中…' : '保存并继续' }}</button>
          <button
            v-else-if="step === 'vault'"
            class="btn-save"
            :disabled="!vaultForm.path || saving"
            @click="saveVault"
          >{{ saving ? '保存中…' : '保存并继续' }}</button>
          <button
            v-else-if="step === 'workspace'"
            class="btn-save"
            :disabled="!workspaceForm.path || saving"
            @click="saveWorkspace"
          >{{ saving ? '保存中…' : '保存并继续' }}</button>
          <!-- 工具勾选即时生效，无需保存动作，直接进入总结页 -->
          <button
            v-else-if="step === 'toolbox'"
            class="btn-save"
            @click="step = 'finish'"
          >完成</button>
          <button v-else class="btn-save" :disabled="saving" @click="finishOnboarding">开始使用</button>
        </footer>

        <!-- 跳过服务商的后果说明（仅 provider 步显示） -->
        <p v-if="step === 'provider'" class="skip-note">
          跳过后暂时无法对话，可稍后在 设置 → 模型服务商 中配置
        </p>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, reactive, watch } from 'vue';
import { useToolboxStore } from '../toolbox/ToolboxStore';
// 授权形态：只用于决定兜底文案是否提及「激活」，免费形态下不出现付费话术
import { useUserStore } from '../store/user';

/** 流程步骤定义（进度圆点与标题均由此驱动） */
type WizardStep = 'welcome' | 'provider' | 'vault' | 'workspace' | 'toolbox' | 'finish';
const FLOW_STEPS: WizardStep[] = ['provider', 'vault', 'workspace', 'toolbox'];

const emit = defineEmits<{ (e: 'done'): void }>();

/** 预置服务商清单（与 Settings.vue PRESET_PROVIDERS 保持一致，避免跨组件耦合） */
const PRESET_PROVIDERS = [
  { label: 'DeepSeek', name: 'DeepSeek', base_url: 'https://api.deepseek.com', default_models: '["deepseek-v4-flash", "deepseek-v4-pro"]' },
  { label: 'DashScope (阿里云)', name: 'DashScope', base_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1', default_models: '["qwen3.7-plus", "qwen3.7-max", "qwen3.6-plus"]' },
  { label: '智谱AI (Zhipu)', name: 'Zhipu', base_url: 'https://open.bigmodel.cn/api/paas/v4/', default_models: '["glm-5", "glm-5.1"]' },
  { label: 'OpenAI', name: 'OpenAI', base_url: 'https://api.openai.com/v1', default_models: '["gpt-3.5-turbo", "gpt-4"]' },
  { label: 'Ollama', name: 'Ollama', base_url: 'http://localhost:11434/v1', default_models: '[]' },
];

// ---- 全局状态 ----
const step = ref<WizardStep>('welcome');
/** config:get-status 聚合状态（挂载时拉取，各步保存后本地同步更新） */
const status = ref<any>(null);
/** 保存进行中标记（防重复提交） */
const saving = ref(false);
/** 内联错误条内容（空 = 不显示） */
const error = ref('');

// ---- 三步完成态（初始来自 status，本会话保存后置真） ----
const providerSaved = ref(false);
const vaultSaved = ref(false);
const workspaceSaved = ref(false);

const isProviderReady = computed(() => providerSaved.value || !!status.value?.hasActiveProvider);
const isVaultReady = computed(() => vaultSaved.value || !!status.value?.vaultReady);
const isWorkspaceReady = computed(() => workspaceSaved.value || !!status.value?.workspaceReady);

// ---- provider 表单 ----
const selectedPreset = ref('');
const providerForm = reactive({ name: '', baseUrl: '', apiKey: '', modelsText: '' });
const providerFormValid = computed(
  () => !!providerForm.name && !!providerForm.baseUrl && !!providerForm.apiKey
);

// ---- vault / workspace 表单 ----
const vaultForm = reactive({ path: '' });
const workspaceForm = reactive({ path: '' });

// ---- 工具箱步骤（精选推荐工具）----
const toolboxStore = useToolboxStore();
// 授权形态（免费形态下无激活概念）
const userStore = useUserStore();
/** 精选推荐工具 ID：长期记忆（零配置即用）+ 浏览器 / AI 应用工厂（产品代表性体验，试用期可用） */
const RECOMMENDED_TOOL_IDS = ['memory', 'browser', 'aaa-runtime'];

/** 精选工具定义列表（从注册表过滤，保持注册顺序） */
const recommendedTools = computed(() =>
  toolboxStore.allTools.filter(t => RECOMMENDED_TOOL_IDS.includes(t.id))
);

/** 已启用的精选工具数量（finish 总结展示用） */
const enabledRecommendedCount = computed(
  () => recommendedTools.value.filter(t => isToolPicked(t.id)).length
);

/** 工具勾选状态（读取 store 的 enabledMap 真实现状，含迁移默认启用的 note-vault） */
function isToolPicked(toolId: string): boolean {
  return toolboxStore.enabledMap.get(toolId) ?? false;
}

/** 勾选/取消工具：直接复用 ToolboxStore.toggleTool（含 onEnable 回调、plugins 持久化、主进程 Agent 工具同步） */
async function handleToggleTool(toolId: string, checked: boolean) {
  const result = await toolboxStore.toggleTool(toolId, checked);
  if (!result.success) {
    // 兜底：启用失败分两种形态给文案——
    // 免费形态不存在激活概念，避免用「需要激活」误导（也避免暴露付费分层）；
    // 商业形态才提示需要激活。
    if (checked) {
      error.value = userStore.isFreeMode
        ? '该工具暂时无法启用，请稍后在 设置 → 工具箱 中处理'
        : '该工具需要激活后才能启用，可稍后在 设置 → 工具箱 中处理';
    } else {
      error.value = '';
    }
  }
}

// 进入工具箱步骤时预勾"长期记忆"（零配置启用即生效，用户可自由取消）。
// memoryAutoPicked 保证只自动勾一次：用户显式取消后，返回该步骤不再强行恢复
const memoryAutoPicked = ref(false);
watch(step, async (s) => {
  if (s === 'toolbox' && !memoryAutoPicked.value && !isToolPicked('memory')) {
    memoryAutoPicked.value = true;
    await handleToggleTool('memory', true);
  }
});

// ---- 步骤标题 ----
const stepTitle = computed(() => {
  switch (step.value) {
    case 'welcome': return '欢迎使用 KikoAI';
    case 'provider': return '配置模型服务商（第 1 步 · 必要）';
    case 'vault': return '配置笔记仓库（第 2 步 · 推荐）';
    case 'workspace': return '配置工作空间（第 3 步 · 推荐）';
    case 'toolbox': return '选择扩展工具（第 4 步 · 可选）';
    default: return '全部完成';
  }
});

/** 进度圆点样式：当前步 accent / 已完成 accent-soft / 未到 chip-bg */
function stepDotClass(index: number): string {
  const currentIdx = FLOW_STEPS.indexOf(step.value as WizardStep);
  if (currentIdx === -1) {
    // 非流程页（welcome / finish）：按完成态渲染
    const doneCount = [isProviderReady.value, isVaultReady.value, isWorkspaceReady.value].filter(Boolean).length;
    return index < doneCount ? 'done' : (step.value === 'finish' ? 'done' : '');
  }
  if (index < currentIdx) return 'done';
  if (index === currentIdx) return 'current';
  return '';
}

// 预置服务商切换时自动填充表单（切换为"手动填写"不覆盖已输入内容）
watch(selectedPreset, (name) => applyPreset(name));

/** 预置服务商选择：自动填充名称/地址/模型（可再手动修改） */
function applyPreset(presetName: string) {
  const preset = PRESET_PROVIDERS.find(p => p.name === presetName);
  if (!preset) return; // 手动填写模式，清空动作不覆盖已输入内容
  providerForm.name = preset.name;
  providerForm.baseUrl = preset.base_url;
  try {
    const models = JSON.parse(preset.default_models);
    providerForm.modelsText = Array.isArray(models) ? models.join(', ') : '';
  } catch {
    providerForm.modelsText = '';
  }
}

/** 挂载时拉取配置聚合状态（失败时按钮保持禁用并提示） */
onMounted(async () => {
  try {
    const res = await window.electron.config.getStatus();
    if (res.success && res.data) {
      status.value = res.data;
    } else {
      error.value = '配置状态读取失败，请关闭后重试';
    }
  } catch (err) {
    console.error('[OnboardingWizard] 获取配置状态失败:', err);
    error.value = '配置状态读取失败，请关闭后重试';
  }
});

/** 保存模型服务商（与 Settings.vue saveProvider 的新增分支同构） */
async function saveProvider() {
  if (!providerFormValid.value) return;
  saving.value = true;
  error.value = '';
  try {
    // 模型输入：逗号分隔文本 → JSON 字符串数组（与 llm_providers.models 存储格式一致）
    const models = JSON.stringify(
      providerForm.modelsText.split(',').map(s => s.trim()).filter(Boolean)
    );
    // 首个服务商自动启用（与 Settings.vue 行为一致）
    const isFirst = (status.value?.providerCount ?? 0) === 0;
    await window.electron.db.query(
      `INSERT INTO llm_providers (id, name, type, base_url, api_key, models, is_active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        crypto.randomUUID(),
        providerForm.name,
        'openai', // 预置服务商均为 OpenAI 兼容接口
        providerForm.baseUrl,
        providerForm.apiKey,
        models,
        isFirst ? 1 : 0,
        new Date().toISOString(),
      ]
    );
    // 通知 ChatWindow 等界面刷新生效服务商
    window.dispatchEvent(new Event('provider-updated'));
    providerSaved.value = true;
    if (status.value) {
      status.value.hasActiveProvider = status.value.hasActiveProvider || isFirst;
      status.value.providerCount += 1;
    }
    step.value = 'vault';
  } catch (err) {
    console.error('[OnboardingWizard] 保存服务商失败:', err);
    error.value = '服务商保存失败：' + String(err);
  } finally {
    saving.value = false;
  }
}

/** 选择已有笔记仓库目录（支持接入 Obsidian 等现有仓库） */
async function selectVaultDirectory() {
  try {
    const res = await window.electron.vault.selectDirectory();
    if (res.success && res.path) vaultForm.path = res.path;
  } catch (err) {
    console.error('[OnboardingWizard] 选择笔记仓库目录失败:', err);
    error.value = '选择目录失败：' + String(err);
  }
}

/** 一键使用默认建议路径 */
function useSuggestedVaultPath() {
  if (status.value?.suggestedVaultPath) vaultForm.path = status.value.suggestedVaultPath;
}

/** 保存笔记仓库配置（与 Settings.vue saveVaultConfig 同构） */
async function saveVault() {
  if (!vaultForm.path) return;
  saving.value = true;
  error.value = '';
  try {
    // 1. 设置仓库路径（主进程内存立即生效）
    const setRes = await window.electron.vault.setVaultPath(vaultForm.path);
    if (!setRes.success) throw new Error(setRes.error || '设置仓库失败');
    // 2. 同步附件目录名（与 Settings 默认值一致）
    const folderRes = await window.electron.vault.setAttachmentsFolder('attachments');
    if (!folderRes.success) throw new Error(folderRes.error || '设置附件目录名失败');
    // 3. 持久化到数据库（重启后由 main.ts 恢复）
    const entries: Array<[string, string]> = [
      ['vault_path', vaultForm.path],
      ['vault_kiko_folder', 'KikoAI'],
      ['vault_attachments_folder', folderRes.folder || 'attachments'],
    ];
    for (const [key, value] of entries) {
      await window.electron.db.query(
        'INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)',
        [key, value]
      );
    }
    vaultSaved.value = true;
    if (status.value) status.value.vaultReady = true;
    step.value = 'workspace';
  } catch (err) {
    console.error('[OnboardingWizard] 保存笔记仓库失败:', err);
    error.value = '笔记仓库保存失败：' + String(err);
  } finally {
    saving.value = false;
  }
}

/** 选择已有工作空间目录 */
async function selectWorkspaceDirectory() {
  try {
    const res = await window.electron.workspace.selectDirectory();
    if (res.success && res.path) workspaceForm.path = res.path;
  } catch (err) {
    console.error('[OnboardingWizard] 选择工作空间目录失败:', err);
    error.value = '选择目录失败：' + String(err);
  }
}

/** 一键使用默认建议路径 */
function useSuggestedWorkspacePath() {
  if (status.value?.suggestedWorkspacePath) workspaceForm.path = status.value.suggestedWorkspacePath;
}

/** 保存工作空间配置（与 Settings.vue saveWorkspaceConfig 同构，策略用默认值） */
async function saveWorkspace() {
  if (!workspaceForm.path) return;
  saving.value = true;
  error.value = '';
  try {
    // 1. 设置到主进程内存（子目录策略/大小上限/超时均用 Settings 默认值）
    const setRes = await window.electron.workspace.setPath(workspaceForm.path, 'by_type', 50, 30);
    if (!setRes.success) throw new Error(setRes.error || '设置工作空间失败');
    // 2. 持久化到数据库
    const entries: Array<[string, string]> = [
      ['workspace_path', workspaceForm.path],
      ['workspace_subdir_policy', 'by_type'],
      ['workspace_max_file_size', '50'],
      ['workspace_download_timeout', '30'],
    ];
    for (const [key, value] of entries) {
      await window.electron.db.query(
        'INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)',
        [key, value]
      );
    }
    workspaceSaved.value = true;
    if (status.value) status.value.workspaceReady = true;
    step.value = 'toolbox';
  } catch (err) {
    console.error('[OnboardingWizard] 保存工作空间失败:', err);
    error.value = '工作空间保存失败：' + String(err);
  } finally {
    saving.value = false;
  }
}

/** 跳过当前步骤（vault/workspace 未选路径时也可跳过） */
function skipCurrentStep() {
  error.value = '';
  if (step.value === 'provider') step.value = 'vault';
  else if (step.value === 'vault') step.value = 'workspace';
  else if (step.value === 'workspace') step.value = 'toolbox';
  else if (step.value === 'toolbox') step.value = 'finish';
}

/** 整体跳过引导：写完成标记后关闭（ChatWindow 引导条兜底） */
async function skipWizard() {
  await completeOnboarding();
}

/** 完成引导：写 onboarding_completed 标记并关闭向导 */
async function finishOnboarding() {
  await completeOnboarding();
}

/** 写入 onboarding_completed（ISO 时间戳）并通知父组件关闭 */
async function completeOnboarding() {
  try {
    await window.electron.db.query(
      'INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)',
      ['onboarding_completed', new Date().toISOString()]
    );
  } catch (err) {
    // 标记写入失败仅记录：下次启动会重新弹向导（welcome 显示已完成项），无损
    console.error('[OnboardingWizard] 写入 onboarding_completed 失败:', err);
  }
  emit('done');
}
</script>

<style scoped>
/* ===== 步骤进度圆点（纯 CSS，无 emoji） ===== */
.wizard-steps {
  display: flex;
  gap: 8px;
  align-items: center;
}
.step-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--chip-bg);
  transition: background 0.2s ease;
}
.step-dot.current {
  background: var(--accent);
}
.step-dot.done {
  background: var(--accent-soft);
}

/* ===== 欢迎页配置清单 ===== */
.welcome-lead {
  margin: 0 0 16px;
  color: var(--text-2);
  line-height: 1.7;
}
.checklist {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.check-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
  border: 1px solid var(--border-soft);
  border-radius: var(--r-md);
  background: var(--chip-bg);
}
.check-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--border);
  flex-shrink: 0;
}
.check-dot.done {
  background: var(--success);
}
.check-text {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.check-title {
  font-size: var(--fs-md);
  font-weight: 500;
  color: var(--text);
}
.check-desc {
  font-size: var(--fs-sm);
  color: var(--text-2);
}
.check-state {
  font-size: var(--fs-sm);
  color: var(--text-2);
  flex-shrink: 0;
}

/* ===== 表单 ===== */
.pane-lead {
  margin: 0 0 16px;
  color: var(--text-2);
  line-height: 1.7;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 14px;
}
.field-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}
.field-grid .field {
  margin-bottom: 14px;
}
.field-label {
  font-size: var(--fs-sm);
  color: var(--text-2);
}
.field-input {
  height: 34px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--chip-bg);
  color: var(--text);
  font-size: var(--fs-base);
  font-family: inherit;
  box-sizing: border-box;
  width: 100%;
  transition: border-color 0.12s ease;
}
.field-input:focus {
  outline: none;
  border-color: var(--accent);
}

/* ===== 目录选择（vault / workspace 共用） ===== */
.path-row {
  margin-bottom: 12px;
}
.path-input {
  color: var(--text-2);
}
.path-actions {
  display: flex;
  gap: 10px;
  align-items: center;
}
.path-hint {
  margin: 10px 0 0;
  font-size: var(--fs-sm);
  color: var(--text-2);
  word-break: break-all;
}

/* ===== 错误条 ===== */
.error-bar {
  padding: 8px 12px;
  margin-bottom: 14px;
  border: 1px solid var(--error);
  border-radius: var(--r-sm);
  color: var(--error);
  font-size: var(--fs-sm);
  line-height: 1.6;
  word-break: break-all;
}

/* ===== 底部按钮区（左侧次级按钮 + 右侧主按钮） ===== */
.wizard-actions {
  justify-content: space-between;
}
.actions-left {
  display: flex;
  gap: 10px;
}

/* ===== 跳过说明（provider 步） ===== */
.skip-note {
  margin: 10px 0 0;
  font-size: var(--fs-sm);
  color: var(--text-2);
}

/* finish 页清单复用 .checklist，无需额外样式 */
.finish-pane {
  margin-top: 4px;
}

/* ===== 工具箱步骤：精选工具勾选卡片 ===== */
.tool-pick-list {
  list-style: none;
  margin: 0 0 14px;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.tool-pick-card {
  border: 1px solid var(--border-soft);
  border-radius: var(--r-md);
  background: var(--chip-bg);
  transition: border-color 0.12s ease;
}

.tool-pick-card.picked {
  border-color: var(--accent);
}

.tool-pick-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
  cursor: pointer;
}

/* 隐藏原生 checkbox，用纯 CSS 勾选框替代 */
.tool-pick-row input {
  display: none;
}

.tool-pick-check {
  width: 18px;
  height: 18px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--panel);
  flex-shrink: 0;
  position: relative;
  transition: all 0.12s ease;
}

/* 勾选态：accent 实底 + 纯 CSS 对勾 */
.tool-pick-row input:checked + .tool-pick-check {
  background: var(--accent);
  border-color: var(--accent);
}

.tool-pick-row input:checked + .tool-pick-check::after {
  content: "";
  position: absolute;
  left: 5px;
  top: 2px;
  width: 5px;
  height: 9px;
  border: solid #fff;
  border-width: 0 2px 2px 0;
  transform: rotate(45deg);
}

.tool-pick-text {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.tool-pick-name {
  font-size: var(--fs-md);
  font-weight: 500;
  color: var(--text);
}

.tool-pick-desc {
  font-size: var(--fs-sm);
  color: var(--text-2);
  line-height: 1.5;
}

/* 更多工具文案引导 */
.toolbox-more-hint {
  margin: 0;
  font-size: var(--fs-sm);
  color: var(--text-2);
}
</style>
