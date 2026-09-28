<script setup lang="ts">
/**
 * QuickCommandManager — 快捷指令管理界面
 *
 * 功能：
 * - 查看所有指令列表（预置 + 自定义）
 * - 创建/编辑/删除自定义指令
 * - 切换指令启用状态
 * - 模板编辑中可引用 Agent 工具名称（右侧面板）
 */
import { ref, computed, onMounted, nextTick } from 'vue';
import { useQuickCommandStore } from '../../quick-commands/QuickCommandStore';
import { useUserStore } from '../../store/user';
import type { QuickCommand, CommandVariable } from '../../quick-commands/types';
import { isSystemVariable, SYSTEM_VARIABLES } from '../../quick-commands/types';
import ActivationModal from '../../components/ActivationModal.vue';
import { useModalA11y } from '../../composables/useModalA11y';

const quickCommandStore = useQuickCommandStore();
const userStore = useUserStore();
const showActivationModal = ref(false);

// 搜索
const searchQuery = ref('');

// 删除确认弹窗状态
const confirmVisible = ref(false);
/** U-1: 确认弹窗 a11y 增强（焦点陷阱/Esc/焦点转移） */
const confirmModalRef = ref<HTMLElement | null>(null);
const { modalAttrs: confirmModalAttrs } = useModalA11y(confirmVisible, confirmModalRef, onConfirmCancel);
const confirmTitle = ref('');
const confirmMessage = ref('');
let confirmResolve: ((value: boolean) => void) | null = null;

/** 显示确认弹窗，返回 Promise 等待用户操作 */
function showConfirm(title: string, message: string): Promise<boolean> {
  confirmTitle.value = title;
  confirmMessage.value = message;
  confirmVisible.value = true;
  return new Promise(resolve => { confirmResolve = resolve; });
}

/** 确认弹窗 - 点击确定 */
function onConfirmOk() {
  confirmVisible.value = false;
  confirmResolve?.(true);
  confirmResolve = null;
}

/** 确认弹窗 - 点击取消 */
function onConfirmCancel() {
  confirmVisible.value = false;
  confirmResolve?.(false);
  confirmResolve = null;
}

// 编辑状态
const editingCommand = ref<QuickCommand | null>(null);
const showEditor = ref(false);
/** U-1: 编辑器弹窗 a11y 增强 */
const showEditorModalRef = ref<HTMLElement | null>(null);
const { modalAttrs: showEditorModalAttrs } = useModalA11y(showEditor, showEditorModalRef, closeEditor);
const isCreating = ref(false);

// Agent 工具引用面板
const showToolPanel = ref(false);
interface ToolCategory {
  name: string;
  tools: { name: string; description: string }[];
}
const agentToolList = ref<ToolCategory[]>([]);
const toolPanelLoading = ref(false);

// 编辑表单
const formName = ref('');
const formTrigger = ref('');
const formDescription = ref('');
const formPromptTemplate = ref('');
const formVariables = ref<CommandVariable[]>([]);
// 变量列表的稳定 key（与 formVariables 并行维护），避免 splice 后 index 错位导致输入串号
let _varKeyCounter = 0;
/** 生成下一个变量项稳定 key */
function nextVarKey(): number {
  return ++_varKeyCounter;
}
const formVariableKeys = ref<number[]>([]);
const formEnabled = ref(true);

/** 所有指令列表 */
const allCommands = computed(() => quickCommandStore.allCommands);

/** 搜索过滤后的指令 */
const filteredCommands = computed(() => {
  if (!searchQuery.value.trim()) return allCommands.value;
  const q = searchQuery.value.toLowerCase();
  return allCommands.value.filter(c =>
    c.name.toLowerCase().includes(q) ||
    c.trigger.toLowerCase().includes(q) ||
    c.description.toLowerCase().includes(q)
  );
});

/** 预置指令 */
const builtinCommands = computed(() => filteredCommands.value.filter(c => c.isBuiltin));

/** 自定义指令 */
const customCommands = computed(() => filteredCommands.value.filter(c => !c.isBuiltin));

/** 重置编辑表单 */
function resetForm() {
  formName.value = '';
  formTrigger.value = '';
  formDescription.value = '';
  formPromptTemplate.value = '';
  formVariables.value = [];
  formVariableKeys.value = [];
  formEnabled.value = true;
}

/** 打开创建指令编辑器 */
function openCreateEditor() {
  if (!userStore.isPremium) {
    showActivationModal.value = true;
    return;
  }
  resetForm();
  isCreating.value = true;
  editingCommand.value = null;
  showEditor.value = true;
}

/** 打开编辑指令编辑器 */
function openEditEditor(command: QuickCommand) {
  if (command.isBuiltin) return;
  isCreating.value = false;
  editingCommand.value = command;
  formName.value = command.name;
  formTrigger.value = command.trigger;
  formDescription.value = command.description;
  formPromptTemplate.value = command.promptTemplate;
  formVariables.value = [...command.variables];
  formVariableKeys.value = formVariables.value.map(() => nextVarKey());
  formEnabled.value = command.enabled;
  showEditor.value = true;
}

/** 关闭编辑器 */
function closeEditor() {
  showEditor.value = false;
  editingCommand.value = null;
  showToolPanel.value = false;
}

/** 添加变量 */
function addVariable() {
  formVariables.value.push({
    name: '',
    description: '',
    required: true,
  });
  formVariableKeys.value.push(nextVarKey());
}

/** 移除变量 */
function removeVariable(index: number) {
  formVariables.value.splice(index, 1);
  formVariableKeys.value.splice(index, 1);
}

/** 保存指令 */
async function saveCommand() {
  if (!formName.value.trim()) {
    alert('请输入指令名称');
    return;
  }
  if (!formTrigger.value.trim() || /\s/.test(formTrigger.value.trim())) {
    alert('触发词不能包含空格');
    return;
  }
  if (!formPromptTemplate.value.trim()) {
    alert('请输入 Prompt 模板');
    return;
  }

  const now = new Date().toISOString();
  const command: QuickCommand = {
    id: isCreating.value ? `custom_${Date.now()}` : editingCommand.value!.id,
    name: formName.value.trim(),
    trigger: formTrigger.value.trim().toLowerCase(),
    description: formDescription.value.trim(),
    promptTemplate: formPromptTemplate.value,
    variables: formVariables.value.filter(v => v.name.trim()),
    isBuiltin: false,
    isPremium: false,
    enabled: formEnabled.value,
    order: isCreating.value ? allCommands.value.length : editingCommand.value!.order,
    createdAt: isCreating.value ? now : editingCommand.value!.createdAt,
    updatedAt: now,
  };

  try {
    await quickCommandStore.saveCommand(command);
    closeEditor();
  } catch (e: any) {
    alert(`保存失败：${e.message}`);
  }
}

/** 删除指令 */
async function deleteCommand(command: QuickCommand) {
  if (command.isBuiltin) return;
  const ok = await showConfirm('删除指令', `确定删除指令 "${command.name}"？此操作不可恢复。`);
  if (!ok) return;

  try {
    await quickCommandStore.deleteCommand(command.id);
  } catch (e: any) {
    alert(`删除失败：${e.message}`);
  }
}

/** 切换启用状态 */
async function toggleEnabled(command: QuickCommand) {
  if (command.isPremium && !userStore.isPremium) {
    showActivationModal.value = true;
    return;
  }
  await quickCommandStore.toggleCommand(command.id);
}

/**
 * 加载 Agent 工具列表
 * 主进程返回 [{name, tools}] 数组格式
 */
async function loadAgentTools() {
  toolPanelLoading.value = true;
  try {
    const result = await window.electron.toolbox.getAgentToolList();
    if (Array.isArray(result)) {
      // 主进程直接返回数组，字段名为 name
      agentToolList.value = result;
    } else if (result && Array.isArray((result as any).categories)) {
      // 兼容包装格式
      agentToolList.value = (result as any).categories;
    }
  } catch (e) {
    console.error('[QuickCommandManager] Failed to load agent tools:', e);
  } finally {
    toolPanelLoading.value = false;
  }
  showToolPanel.value = true;
}

/** 插入工具名称到模板光标位置 */
function insertToolName(toolName: string) {
  const textarea = document.querySelector('.template-editor') as HTMLTextAreaElement;
  if (textarea) {
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const text = formPromptTemplate.value;
    formPromptTemplate.value = text.substring(0, start) + toolName + text.substring(end);
    nextTick(() => {
      textarea.selectionStart = textarea.selectionEnd = start + toolName.length;
      textarea.focus();
    });
  } else {
    formPromptTemplate.value += toolName;
  }
}

/** 插入系统变量到模板光标位置 */
function insertSystemVar(varName: string) {
  const insertion = `{{${varName}}}`;
  const textarea = document.querySelector('.template-editor') as HTMLTextAreaElement;
  if (textarea) {
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const text = formPromptTemplate.value;
    formPromptTemplate.value = text.substring(0, start) + insertion + text.substring(end);
    nextTick(() => {
      textarea.selectionStart = textarea.selectionEnd = start + insertion.length;
      textarea.focus();
    });
  } else {
    formPromptTemplate.value += insertion;
  }
}

onMounted(() => {
  if (!quickCommandStore.initialized) {
    quickCommandStore.loadCommands();
  }
});
</script>

<template>
  <div class="qcm">
    <!-- 顶部栏 -->
    <header class="qcm-topbar">
      <div class="qcm-brand">
        <span class="brand-label">QUICK COMMANDS</span>
        <h2>快捷指令</h2>
      </div>
      <div class="topbar-actions">
        <div class="search-box">
          <span class="search-icon">⌘</span>
          <input
            v-model="searchQuery"
            type="text"
            placeholder="搜索指令..."
            class="search-input"
          />
        </div>
        <button class="btn-create" @click="openCreateEditor">+ 新建指令</button>
      </div>
    </header>

    <!-- 指令列表 -->
    <main class="qcm-content">
      <!-- 预置指令 -->
      <section v-if="builtinCommands.length > 0" class="cmd-section">
        <h3 class="section-title">预置指令</h3>
        <div class="cmd-grid">
          <div
            v-for="cmd in builtinCommands"
            :key="cmd.id"
            class="cmd-card"
            :class="{ active: cmd.enabled }"
          >
            <div class="cmd-info">
              <div class="cmd-name-row">
                <span class="cmd-trigger">/{{ cmd.trigger }}</span>
                <span class="cmd-name">{{ cmd.name }}</span>
              </div>
              <p class="cmd-desc">{{ cmd.description }}</p>
            </div>
            <label class="switch" :class="{ disabled: cmd.isPremium && !userStore.isPremium }">
              <input
                type="checkbox"
                :checked="cmd.enabled"
                :disabled="cmd.isPremium && !userStore.isPremium"
                @change="toggleEnabled(cmd)"
              />
              <span class="slider"></span>
            </label>
          </div>
        </div>
      </section>

      <!-- 自定义指令 -->
      <section v-if="customCommands.length > 0" class="cmd-section">
        <h3 class="section-title">自定义指令</h3>
        <div class="cmd-grid">
          <div
            v-for="cmd in customCommands"
            :key="cmd.id"
            class="cmd-card"
            :class="{ active: cmd.enabled }"
          >
            <div class="cmd-info">
              <div class="cmd-name-row">
                <span class="cmd-trigger">/{{ cmd.trigger }}</span>
                <span class="cmd-name">{{ cmd.name }}</span>
              </div>
              <p class="cmd-desc">{{ cmd.description }}</p>
            </div>
            <div class="cmd-actions">
              <label class="switch">
                <input
                  type="checkbox"
                  :checked="cmd.enabled"
                  @change="toggleEnabled(cmd)"
                />
                <span class="slider"></span>
              </label>
              <button class="btn-icon" @click="openEditEditor(cmd)" title="编辑">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
              </button>
              <button class="btn-icon btn-danger" @click="deleteCommand(cmd)" title="删除">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
              </button>
            </div>
          </div>
        </div>
      </section>

      <div v-if="allCommands.length === 0" class="state-block">
        <div class="empty-icon">⚡</div>
        <p class="empty-title">暂无快捷指令</p>
        <p class="empty-hint">点击右上角"新建指令"创建</p>
      </div>
    </main>

    <!-- 编辑器模态框 -->
    <Teleport to="body">
      <div v-if="showEditor" class="modal-overlay" @click.self="closeEditor">
        <div class="editor-modal" ref="showEditorModalRef" v-bind="showEditorModalAttrs">
          <div class="modal-header">
            <h3>{{ isCreating ? '新建指令' : '编辑指令' }}</h3>
            <button class="modal-close" @click="closeEditor">✕</button>
          </div>

        <div class="editor-body">
          <!-- 基本信息 -->
          <div class="form-row">
            <div class="form-group flex-1">
              <label>指令名称</label>
              <input v-model="formName" placeholder="如：知识库问答" />
            </div>
            <div class="form-group" style="width: 160px; flex-shrink: 0;">
              <label>触发词</label>
              <div class="trigger-input-wrap">
                <span class="trigger-prefix">/</span>
                <input v-model="formTrigger" placeholder="ask" />
              </div>
            </div>
          </div>

          <div class="form-group">
            <label>描述</label>
            <input v-model="formDescription" placeholder="指令功能描述" />
          </div>

          <!-- 变量定义 -->
          <div class="form-group">
            <div class="section-header">
              <label>变量定义</label>
              <button class="btn-small" @click="addVariable">+ 添加变量</button>
            </div>
            <div class="variable-list">
              <div v-for="(v, idx) in formVariables" :key="formVariableKeys[idx]" class="variable-item">
                <input v-model="v.name" placeholder="变量名" class="var-name" />
                <input v-model="v.description" placeholder="描述" class="var-desc" />
                <label class="var-required">
                  <input type="checkbox" v-model="v.required" />
                  必填
                </label>
                <button class="btn-remove" @click="removeVariable(idx)">&times;</button>
              </div>
              <div v-if="formVariables.length === 0" class="empty-hint">
                暂无变量，点击"添加变量"按钮添加
              </div>
            </div>
            <!-- 系统变量提示 -->
            <div class="system-vars-hint">
              <span class="hint-label">系统变量：</span>
              <span
                v-for="(def, varName) in SYSTEM_VARIABLES"
                :key="varName"
                class="system-var-tag"
                @click="insertSystemVar(varName)"
                :title="def.description"
              >{{ varName }}</span>
            </div>
          </div>

          <!-- Prompt 模板 + Agent 工具面板（左右布局） -->
          <div class="form-group">
            <div class="section-header">
              <label>Prompt 模板</label>
              <button class="btn-small" @click="loadAgentTools" :disabled="toolPanelLoading">
                {{ toolPanelLoading ? '加载中...' : '引用 Agent 工具' }}
              </button>
            </div>
            <div class="template-row">
              <!-- 左侧：模板编辑区 -->
              <textarea
                v-model="formPromptTemplate"
                class="template-editor"
                placeholder="输入 Prompt 模板，使用 {{变量名}} 引用变量&#10;&#10;示例：请使用 {{__activeNoteContent__}} 笔记内容，回答以下问题：{{question}}"
                rows="10"
              ></textarea>

              <!-- 右侧：Agent 工具引用面板 -->
              <div v-if="showToolPanel" class="tool-panel">
                <div class="tool-panel-header">
                  <span>Agent 工具</span>
                  <button class="btn-close-panel" @click="showToolPanel = false">&times;</button>
                </div>
                <div class="tool-panel-body">
                  <div v-for="cat in agentToolList" :key="cat.name" class="tool-category">
                    <div class="cat-title">{{ cat.name }}</div>
                    <div
                      v-for="tool in cat.tools"
                      :key="tool.name"
                      class="tool-item"
                      @click="insertToolName(tool.name)"
                      :title="tool.description"
                    >
                      <span class="tool-name">{{ tool.name }}</span>
                    </div>
                  </div>
                  <div v-if="agentToolList.length === 0" class="empty-hint">
                    暂无可用 Agent 工具
                  </div>
                </div>
              </div>
            </div>
            <p class="form-hint">使用 &#123;&#123;变量名&#125;&#125; 定义变量占位符，点击右侧工具名可快速插入</p>
          </div>

          <!-- 选项 -->
          <div class="form-group">
            <label class="option-label">
              <input type="checkbox" v-model="formEnabled" />
              启用此指令
            </label>
          </div>
        </div>

        <div class="modal-actions">
          <button class="btn-cancel" @click="closeEditor">取消</button>
          <button class="btn-save" @click="saveCommand">保存</button>
        </div>
      </div>
    </div>
    </Teleport>

    <ActivationModal v-model="showActivationModal" />

    <!-- 删除确认弹窗 -->
    <Teleport to="body">
      <div v-if="confirmVisible" class="modal-overlay" @click.self="onConfirmCancel">
        <div class="modal-card confirm-card" ref="confirmModalRef" v-bind="confirmModalAttrs">
          <div class="modal-header">
            <h3>{{ confirmTitle }}</h3>
            <button class="modal-close" @click="onConfirmCancel">✕</button>
          </div>
          <div class="modal-body">{{ confirmMessage }}</div>
          <div class="modal-actions">
            <button class="btn-cancel" @click="onConfirmCancel">取消</button>
            <button class="btn-confirm-danger" @click="onConfirmOk">确认删除</button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
/* ========== 布局 ========== */
.qcm {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding-top: 48px;
}

/* ========== 顶部栏 ========== */
.qcm-topbar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 18px 24px;
  border-bottom: 1px solid var(--line);
}

.qcm-brand {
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

.qcm-brand h2 {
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
  width: 200px;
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

/* ========== 新建按钮 ========== */
.btn-create {
  height: 38px;
  padding: 0 16px;
  border-radius: var(--radius-lg);
  border: none;
  background: var(--accent);
  color: var(--bg);
  font-size: var(--fs-base);
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  transition: all 0.25s ease;
  white-space: nowrap;
}

.btn-create:hover {
  opacity: 0.88;
  transform: translateY(-1px);
}

/* ========== 指令列表 ========== */
.qcm-content {
  flex: 1;
  overflow-y: auto;
  padding: 20px 24px 100px;
}

.cmd-section {
  margin-bottom: 28px;
}

.section-title {
  font-size: var(--fs-base);
  font-weight: 500;
  color: var(--muted);
  margin: 0 0 14px 0;
  letter-spacing: 0.5px;
}

/* 双列网格布局 */
.cmd-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 12px;
}

.cmd-card {
  background: var(--card-bg);
  border: 1px solid var(--card-border);
  border-radius: var(--radius-xl);
  padding: 18px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  transition: all 0.25s ease;
}

.cmd-card:hover {
  transform: translateY(-2px);
  background: var(--hover-bg);
  border-color: var(--line);
}

.cmd-card.active {
  border-color: var(--accent);
  background: var(--accent-glow);
}

.cmd-info {
  flex: 1;
  min-width: 0;
}

.cmd-name-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
}

.cmd-trigger {
  font-size: var(--fs-base);
  font-weight: 600;
  color: var(--accent);
  font-family: monospace;
}

.cmd-name {
  font-size: var(--fs-md);
  font-weight: 500;
  color: var(--text);
}

.cmd-desc {
  font-size: var(--fs-sm);
  color: var(--muted);
  margin: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cmd-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  margin-left: 12px;
}

.btn-icon {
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
  transition: all 0.2s ease;
}

.btn-icon:hover {
  background: var(--hover-bg);
  color: var(--text);
}

.btn-icon.btn-danger:hover {
  color: var(--error);
}

/* ========== 开关 ========== */
.switch {
  display: flex;
  align-items: center;
  cursor: pointer;
}

.switch.disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.switch input {
  display: none;
}

.slider {
  width: 36px;
  height: 20px;
  background-color: var(--chip-bg);
  border: 1px solid var(--line);
  border-radius: var(--radius-full);
  position: relative;
  transition: 0.3s ease;
}

.slider:before {
  position: absolute;
  content: "";
  height: 14px;
  width: 14px;
  left: 3px;
  bottom: 3px;
  background-color: var(--muted);
  transition: 0.3s;
  border-radius: 50%;
}

input:checked + .slider {
  background-color: var(--accent);
}

input:checked + .slider:before {
  transform: translateX(16px);
  background-color: #fff;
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
  color: var(--muted);
}

/* ========== 模态框 ========== */
.modal-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.45);
  backdrop-filter: blur(10px);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: var(--z-sticky);
  animation: fadeIn 0.2s ease;
}

@keyframes fadeIn {
  from { opacity: 0; }
  to { opacity: 1; }
}

.editor-modal {
  width: 720px;
  max-width: 92vw;
  max-height: 85vh;
  background: var(--modal-bg);
  border: 1px solid var(--line);
  border-radius: var(--radius-2xl);
  padding: 24px;
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.35);
  animation: slideUp 0.25s ease;
  display: flex;
  flex-direction: column;
}

:root[data-theme="light"] .editor-modal {
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.1);
}

@keyframes slideUp {
  from { opacity: 0; transform: translateY(16px); }
  to { opacity: 1; transform: translateY(0); }
}

.modal-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 20px;
}

.modal-header h3 {
  font-size: var(--fs-lg);
  font-weight: 500;
  color: var(--text);
}

.modal-close {
  width: 34px;
  height: 34px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--line);
  background: var(--chip-bg);
  color: var(--muted);
  font-size: var(--fs-md);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all 0.2s ease;
}

.modal-close:hover {
  background: var(--hover-bg);
  color: var(--text);
}

/* ========== 编辑器主体 ========== */
.editor-body {
  flex: 1;
  overflow-y: auto;
  padding-right: 4px;
}

/* ========== 表单 ========== */
.form-group {
  margin-bottom: 12px;
}

.form-group > label {
  display: block;
  margin-bottom: 6px;
  font-size: var(--fs-sm);
  color: var(--muted);
  letter-spacing: 0.3px;
}

.form-group input[type="text"],
.form-group input:not([type]),
.form-group textarea {
  width: 100%;
  padding: 10px 12px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--input-border);
  background: var(--input-bg);
  color: var(--text);
  font-size: var(--fs-base);
  font-family: inherit;
  outline: none;
  transition: border-color 0.2s ease;
  box-sizing: border-box;
}

.form-group input:focus,
.form-group textarea:focus {
  border-color: var(--accent);
}

.form-group input::placeholder,
.form-group textarea::placeholder {
  color: var(--muted);
}

.form-row {
  display: flex;
  gap: 12px;
}

.flex-1 {
  flex: 1;
  min-width: 0;
}

.trigger-input-wrap {
  display: flex;
  align-items: center;
  background: var(--input-bg);
  border: 1px solid var(--input-border);
  border-radius: var(--radius-lg);
  overflow: hidden;
  transition: border-color 0.2s ease;
}

.trigger-input-wrap:focus-within {
  border-color: var(--accent);
}

.trigger-prefix {
  padding: 10px 0 10px 12px;
  color: var(--accent);
  font-weight: 600;
  font-family: monospace;
}

.trigger-input-wrap input {
  border: none !important;
  border-radius: 0 !important;
  background: transparent !important;
  padding-left: 4px !important;
}

.section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}

.section-header label {
  margin-bottom: 0;
}

.btn-small {
  font-size: var(--fs-sm);
  padding: 4px 10px;
  background: var(--chip-bg);
  color: var(--accent);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  cursor: pointer;
  transition: background 0.2s;
}

.btn-small:hover {
  background: var(--hover-bg);
}

.btn-small:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* ========== 变量列表 ========== */
.variable-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.variable-item {
  display: flex;
  align-items: center;
  gap: 8px;
}

.var-name {
  width: 120px !important;
  flex-shrink: 0;
}

.var-desc {
  flex: 1;
}

.var-required {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: var(--fs-sm);
  color: var(--muted);
  white-space: nowrap;
  flex-shrink: 0;
}

.btn-remove {
  background: none;
  border: none;
  color: var(--muted);
  cursor: pointer;
  font-size: var(--fs-lg);
  padding: 4px;
  flex-shrink: 0;
}

.btn-remove:hover {
  color: var(--error);
}

/* ========== 系统变量提示 ========== */
.system-vars-hint {
  margin-top: 8px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.hint-label {
  font-size: var(--fs-sm);
  color: var(--muted);
}

.system-var-tag {
  font-size: var(--fs-xs);
  padding: 2px 6px;
  background: var(--chip-bg);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  color: var(--accent);
  cursor: pointer;
  font-family: monospace;
  transition: background 0.2s;
}

.system-var-tag:hover {
  background: var(--hover-bg);
}

/* ========== 模板编辑区 + 右侧工具面板 ========== */
.template-row {
  display: flex;
  gap: 12px;
}

.template-editor {
  flex: 1;
  font-family: 'Consolas', 'Monaco', monospace;
  font-size: var(--fs-sm);
  line-height: 1.6;
  resize: vertical;
  min-height: 160px;
  background: var(--input-bg);
  border: 1px solid var(--input-border);
  border-radius: var(--radius-lg);
  padding: 10px 12px;
  color: var(--text);
  outline: none;
  transition: border-color 0.2s ease;
}

.template-editor:focus {
  border-color: var(--accent);
}

.template-editor::placeholder {
  color: var(--muted);
}

.tool-panel {
  width: 200px;
  flex-shrink: 0;
  background: var(--card-bg);
  border: 1px solid var(--card-border);
  border-radius: var(--radius-lg);
  display: flex;
  flex-direction: column;
  max-height: 280px;
}

.tool-panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 10px;
  border-bottom: 1px solid var(--line);
  font-size: var(--fs-sm);
  color: var(--muted);
  flex-shrink: 0;
}

.btn-close-panel {
  background: none;
  border: none;
  color: var(--muted);
  cursor: pointer;
  font-size: var(--fs-md);
  padding: 0 2px;
}

.btn-close-panel:hover {
  color: var(--text);
}

.tool-panel-body {
  overflow-y: auto;
  flex: 1;
}

.tool-category {
  padding: 2px 0;
}

.cat-title {
  font-size: var(--fs-sm);
  color: var(--muted);
  padding: 6px 10px 2px;
  font-weight: 500;
}

.tool-item {
  padding: 4px 10px;
  cursor: pointer;
  transition: background 0.2s;
}

.tool-item:hover {
  background: var(--hover-bg);
}

.tool-name {
  font-size: var(--fs-sm);
  font-family: monospace;
  color: var(--accent);
}

.form-hint {
  font-size: var(--fs-sm);
  color: var(--muted);
  margin: 6px 0 0 0;
  opacity: 0.7;
}

/* ========== 选项 ========== */
.option-label {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--fs-base);
  color: var(--text);
  cursor: pointer;
}

/* ========== 模态框按钮 ========== */
.modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 16px;
}

.btn-cancel {
  height: 38px;
  padding: 0 18px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--line);
  background: var(--chip-bg);
  color: var(--muted);
  font-size: var(--fs-base);
  font-family: inherit;
  cursor: pointer;
  transition: all 0.2s ease;
}

.btn-cancel:hover {
  background: var(--hover-bg);
  color: var(--text);
}

.btn-save {
  height: 38px;
  padding: 0 20px;
  border-radius: var(--radius-lg);
  border: none;
  background: var(--accent);
  color: var(--bg);
  font-size: var(--fs-base);
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  transition: all 0.2s ease;
}

.btn-save:hover {
  opacity: 0.88;
}

/* ========== 删除确认弹窗 ========== */
.confirm-card {
  width: 400px;
  background: var(--modal-bg);
  border: 1px solid var(--line);
  border-radius: var(--radius-2xl);
  padding: 24px;
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.35);
  animation: slideUp 0.25s ease;
}

.modal-body {
  font-size: var(--fs-md);
  color: var(--muted);
  line-height: 1.7;
  margin-bottom: 20px;
}

.btn-confirm-danger {
  height: 38px;
  padding: 0 20px;
  border-radius: var(--radius-lg);
  border: none;
  background: var(--error);
  color: #fff;
  font-size: var(--fs-base);
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  transition: all 0.2s ease;
}

.btn-confirm-danger:hover {
  opacity: 0.85;
}
</style>
