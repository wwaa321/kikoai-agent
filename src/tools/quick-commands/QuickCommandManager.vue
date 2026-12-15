<script setup lang="ts">
/**
 * QuickCommandManager — 快捷指令管理界面
 *
 * 设计隐喻：口令卡匣（Command Deck）
 * - 一条指令 = 一张印着口令的卡，卡头是 mono 的 /trigger，卡脚是启用开关
 * - 预置 / 自定义 = 两沓卡，来源标钉在卡头右侧
 * - 参数：用户变量（实心必填点）+ 系统变量（虚线胶囊，由运行时自动填充）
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

/** 面板里工具总数：卡头右侧的计数（不编造，按实际返回累加） */
const toolCount = computed(() =>
  agentToolList.value.reduce((sum, cat) => sum + (cat.tools?.length || 0), 0)
);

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

/** 是否处于搜索态（决定「台账行 / 搜索结果行」的切换） */
const isSearching = computed(() => searchQuery.value.trim().length > 0);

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

/** 预置指令（已按搜索过滤） */
const builtinCommands = computed(() => filteredCommands.value.filter(c => c.isBuiltin));

/** 自定义指令（已按搜索过滤） */
const customCommands = computed(() => filteredCommands.value.filter(c => !c.isBuiltin));

/* ── 台账计数：一律基于全量，搜索时数字不跳动 ── */
const totalCount = computed(() => allCommands.value.length);
const enabledCount = computed(() => allCommands.value.filter(c => c.enabled).length);

/** 两位补零：卡匣计数统一印两位（06 / 03） */
function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** 系统变量在卡片上用的短名（长下划线原名留给编辑器胶囊） */
const SYSTEM_VAR_SHORT: Record<string, string> = {
  __activeNoteContent__: '当前笔记内容',
  __activeNoteTitle__: '当前笔记标题',
  __activeNotePath__: '当前笔记路径',
  __currentDate__: '当前日期',
  __currentTime__: '当前时间',
};

/** 更新时间：当年只印 MM/DD，跨年补两位年份，样式统一走 tabular-nums */
function formatUpdatedAt(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--/--';
  const mm = pad2(d.getMonth() + 1);
  const dd = pad2(d.getDate());
  return d.getFullYear() === new Date().getFullYear()
    ? `${mm}/${dd}`
    : `${String(d.getFullYear()).slice(2)}/${mm}/${dd}`;
}

/** 卡片视图模型：把「来源 / 参数 / 时间」一次性算好，模板里不再重复调用函数 */
interface DeckCard {
  cmd: QuickCommand;
  /** 来源标文案（高级 / 预置 / 自定义） */
  srcLabel: string;
  /** 来源标修饰类（'' / custom / premium） */
  srcClass: string;
  /** 用户变量（模板里需要人工填写的） */
  userVars: CommandVariable[];
  /** 参数行上展示的系统变量短名（最多两个，其余折叠） */
  sysShown: string[];
  /** 折叠掉的系统变量个数 */
  sysMore: number;
  /** 参数行的完整说明（挂在 title 上，避免截断丢信息） */
  paramTitle: string;
  /** 卡脚时间 */
  dateLabel: string;
  /** 描述片段：搜索态把命中词切出来单独染色（不用 v-html，避免注入） */
  descSegments: { text: string; hit: boolean }[];
}

/** 来源标：高级优先于预置/自定义，因为它决定了这张卡能不能用 */
function resolveSource(cmd: QuickCommand): { label: string; cls: string } {
  // 免费形态不存在付费分层：不渲染「高级」标，避免把商业分层暴露给用户
  if (cmd.isPremium && !userStore.isFreeMode) return { label: '高级', cls: 'premium' };
  if (cmd.isBuiltin) return { label: '预置', cls: '' };
  return { label: '自定义', cls: 'custom' };
}

/** 把描述按搜索词切成片段，命中处单独染色 */
function highlightSegments(text: string, keyword: string): { text: string; hit: boolean }[] {
  const q = keyword.trim();
  if (!q) return [{ text, hit: false }];
  const lower = text.toLowerCase();
  const ql = q.toLowerCase();
  const segs: { text: string; hit: boolean }[] = [];
  let from = 0;
  let idx = lower.indexOf(ql);
  while (idx !== -1) {
    if (idx > from) segs.push({ text: text.slice(from, idx), hit: false });
    segs.push({ text: text.slice(idx, idx + q.length), hit: true });
    from = idx + q.length;
    idx = lower.indexOf(ql, from);
  }
  if (from < text.length) segs.push({ text: text.slice(from), hit: false });
  return segs;
}

/** 组装一张卡的展示数据 */
function buildCard(cmd: QuickCommand): DeckCard {
  // 用户变量：排除掉写在 variables 里的系统变量（系统变量不需要人工填写）
  const userVars = cmd.variables.filter(v => v.name.trim() && !isSystemVariable(v.name));
  // 系统变量：从模板里扫描 {{__xxx__}}，只展示真正被引用的
  const sysVars = Object.keys(SYSTEM_VARIABLES)
    .filter(key => cmd.promptTemplate.includes(`{{${key}}}`))
    .map(key => SYSTEM_VAR_SHORT[key] || key);
  // 参数行只占一行：系统变量最多两个，其余折叠成 +N
  const sysShown = sysVars.slice(0, 2);
  const paramParts = [
    ...userVars.map(v => (v.required ? `${v.name}（必填）` : `${v.name}（可选）`)),
    ...sysVars.map(name => `${name}（系统自动填充）`),
  ];
  const src = resolveSource(cmd);
  return {
    cmd,
    srcLabel: src.label,
    srcClass: src.cls,
    userVars,
    sysShown,
    sysMore: sysVars.length - sysShown.length,
    paramTitle: paramParts.length ? `调用参数：${paramParts.join('、')}` : '无需填写参数，调用时直接执行',
    dateLabel: formatUpdatedAt(cmd.updatedAt),
    descSegments: highlightSegments(cmd.description || '暂无描述', searchQuery.value),
  };
}

/** 一沓卡：搜索态合成一沓（不分组，避免「命中几条」被拆散） */
interface DeckGroup {
  key: string;
  label: string;
  hint: string;
  cards: DeckCard[];
}

const deckGroups = computed<DeckGroup[]>(() => {
  if (isSearching.value) {
    if (!filteredCommands.value.length) return [];
    return [{ key: 'result', label: '', hint: '', cards: filteredCommands.value.map(buildCard) }];
  }
  const groups: DeckGroup[] = [];
  if (builtinCommands.value.length) {
    groups.push({
      key: 'preset',
      label: 'Preset',
      hint: '随应用预置，不可编辑',
      cards: builtinCommands.value.map(buildCard),
    });
  }
  if (customCommands.value.length) {
    groups.push({
      key: 'custom',
      label: 'Custom',
      hint: '自己写的，可改可删',
      cards: customCommands.value.map(buildCard),
    });
  }
  return groups;
});

/** 重置编辑表单 */
function resetForm() {
  formName.value = '';
  formTrigger.value = '';
  formDescription.value = '';
  formPromptTemplate.value = '';
  formVariables.value = [];
  formVariableKeys.value = [];
  formEnabled.value = true;
  showToolPanel.value = false;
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
  showToolPanel.value = false;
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

/** 引用面板开关：已展开时再点收起，把宽度还给模板编辑区 */
async function toggleToolPanel() {
  if (showToolPanel.value) {
    showToolPanel.value = false;
    return;
  }
  await loadAgentTools();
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
    <!-- 页头：字标 + 标题 + 说明 + 搜索 + 唯一实心强调（新建） -->
    <header class="qcm-topbar">
      <div class="qcm-brand">
        <span class="brand-label">Command Deck</span>
        <h2>快捷指令</h2>
        <p class="qcm-sub">一条指令是一张印着口令的卡：在对话里输入 <b class="mono">/</b> 唤起，按口令调出。</p>
      </div>
      <div class="topbar-actions">
        <div class="search-box">
          <svg class="search-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m16.5 16.5 4 4"/></svg>
          <input
            v-model="searchQuery"
            type="text"
            placeholder="搜索指令 / 口令"
            class="search-input"
            @keydown.esc="searchQuery = ''"
          />
          <button
            v-if="searchQuery"
            class="search-clear"
            title="清空搜索"
            aria-label="清空搜索"
            @click="searchQuery = ''"
          >
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>
        <button class="btn-primary" @click="openCreateEditor">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><path d="M12 5v14"/><path d="M5 12h14"/></svg>
          新建指令
        </button>
      </div>
    </header>

    <main class="qcm-content">
      <!-- 搜索态：命中范围行（比台账行更该说明「在哪儿搜的」） -->
      <div v-if="isSearching" class="scope-row">
        <span class="scope-chip">搜索结果</span>
        <span class="scope-query">“{{ searchQuery.trim() }}”</span>
        <span class="scope-range">· 匹配名称 / 口令 / 描述</span>
        <span class="scope-count">命中 <b>{{ filteredCommands.length }}</b> · 共 <b>{{ totalCount }}</b></span>
      </div>

      <!-- 常态：台账行（可数的都印出来，不编造使用次数） -->
      <div v-else class="deck-meta">
        <span class="meta-invoke"><span class="kbd">/</span> 唤起指令 · 卡匣共 <b>{{ pad2(totalCount) }}</b> 张</span>
        <span>预置 <b>{{ pad2(builtinCommands.length) }}</b> · 自定义 <b>{{ pad2(customCommands.length) }}</b> · 启用 <b>{{ pad2(enabledCount) }}</b></span>
      </div>

      <!-- 两沓卡：搜索态合并成一沓（label 为空则不画分组头） -->
      <div v-for="group in deckGroups" :key="group.key" class="deck-group">
        <div v-if="group.label" class="group">
          <span class="group-label">{{ group.label }} <b>{{ pad2(group.cards.length) }}</b></span>
          <span class="group-rule"></span>
          <span class="group-hint">{{ group.hint }}</span>
        </div>

        <div class="deck-grid">
          <article
            v-for="card in group.cards"
            :key="card.cmd.id"
            class="cmd-card"
            :class="{ off: !card.cmd.enabled }"
          >
            <!-- 卡头：mono 口令 + 停用标 / 来源标 -->
            <div class="cmd-head">
              <span class="cmd-trigger" :title="'/' + card.cmd.trigger">/{{ card.cmd.trigger }}</span>
              <span class="head-tags">
                <span v-if="!card.cmd.enabled" class="state-tag">停用</span>
                <span class="src-tag" :class="card.srcClass">{{ card.srcLabel }}</span>
              </span>
            </div>

            <!-- 卡身：名称 + 描述 + 参数 -->
            <div class="cmd-body">
              <h3 class="cmd-name" :title="card.cmd.name">{{ card.cmd.name }}</h3>
              <p class="cmd-desc"><span v-for="(seg, i) in card.descSegments" :key="i" :class="{ hit: seg.hit }">{{ seg.text }}</span></p>
              <div class="cmd-params" :title="card.paramTitle">
                <span v-for="v in card.userVars" :key="'u-' + v.name" class="param">
                  <i v-if="v.required" class="req"></i><span class="name">{{ v.name }}</span>
                </span>
                <span v-for="name in card.sysShown" :key="'s-' + name" class="param sys"><span class="name">{{ name }}</span></span>
                <span v-if="card.sysMore > 0" class="param sys">+{{ card.sysMore }}</span>
                <span v-if="!card.userVars.length && !card.sysShown.length" class="param none">无参数</span>
              </div>
            </div>

            <!-- 卡脚：时间 / 锁定说明 + 开关 + 编辑删除 -->
            <div class="cmd-foot">
              <span v-if="card.cmd.isPremium && !userStore.isPremium" class="lock-hint">
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="10" width="16" height="10" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>
                需激活后使用
              </span>
              <span v-else class="foot-date">更新 {{ card.dateLabel }}</span>

              <span class="foot-right">
                <span
                  class="switch"
                  :class="{ on: card.cmd.enabled, locked: card.cmd.isPremium && !userStore.isPremium }"
                  role="switch"
                  :aria-checked="card.cmd.enabled"
                  :title="card.cmd.enabled ? '点击停用' : '点击启用'"
                  @click.stop="toggleEnabled(card.cmd)"
                ></span>
                <template v-if="!card.cmd.isBuiltin">
                  <button class="icon-btn" title="编辑指令" @click.stop="openEditEditor(card.cmd)">
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4z"/></svg>
                  </button>
                  <button class="icon-btn danger" title="删除指令" @click.stop="deleteCommand(card.cmd)">
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M9 6V4h6v2"/><path d="M6 6l1 14h10l1-14"/></svg>
                  </button>
                </template>
              </span>
            </div>
          </article>
        </div>
      </div>

      <!-- 空态：卡匣空了 / 搜索无命中，用词区分「没写过」和「没搜到」 -->
      <div v-if="deckGroups.length === 0" class="empty-state">
        <span class="empty-face">[ / ]</span>
        <span class="empty-title">{{ isSearching ? '没有匹配的指令' : '卡匣是空的' }}</span>
        <span class="empty-hint">
          {{ isSearching ? '换个词试试，或清空搜索框看整个卡匣' : '点右上角「新建指令」写一张；预置的三张会随应用自动回来' }}
        </span>
        <button v-if="isSearching" class="chip empty-action" @click="searchQuery = ''">清空搜索</button>
      </div>

      <!-- 撕线页脚：卡匣到此为止 -->
      <div v-if="deckGroups.length" class="foot-wrap">
        <div class="perf-divider">
          <span class="end-stamp">{{ isSearching ? 'End of result' : 'End of deck' }}</span>
          <span class="end-note">
            <template v-if="isSearching">命中 <b>{{ filteredCommands.length }}</b> · 共 <b>{{ totalCount }}</b> 张卡</template>
            <template v-else>共 <b>{{ totalCount }}</b> 张卡 · 启用 <b>{{ enabledCount }}</b> · 停用 <b>{{ totalCount - enabledCount }}</b></template>
          </span>
        </div>
      </div>
    </main>

    <!-- 编辑器：口令与参数一次填完，模板与工具面板并排 -->
    <Teleport to="body">
      <div v-if="showEditor" class="modal-overlay" @click.self="closeEditor">
        <div class="modal-card card-editor" ref="showEditorModalRef" v-bind="showEditorModalAttrs">
          <div class="modal-header card-editor-head">
            <div class="editor-brand">
              <span class="brand-label">Command · {{ isCreating ? 'New' : 'Edit' }}</span>
              <h3>{{ isCreating ? '新建指令' : '编辑指令' }}</h3>
            </div>
            <button class="modal-close" @click="closeEditor">✕</button>
          </div>

          <div class="card-editor-body">
            <!-- 名称 + 触发词 -->
            <div class="field-row">
              <div class="field flex-1">
                <div class="field-label">指令名称</div>
                <input class="input" v-model="formName" placeholder="如：代码评审" />
              </div>
              <div class="field field-trigger">
                <div class="field-label">触发词</div>
                <div class="trigger-wrap">
                  <span class="trigger-prefix">/</span>
                  <input class="input" v-model="formTrigger" placeholder="review" />
                </div>
              </div>
            </div>

            <div class="field">
              <div class="field-label">描述</div>
              <input class="input" v-model="formDescription" placeholder="一句话说明这条口令做什么" />
            </div>

            <!-- 参数：调用时才填写，所以只在编辑器里定义 -->
            <div class="field">
              <div class="section-head">
                <div class="field-label no-margin">参数 · 调用时填写</div>
                <button class="mini-btn" @click="addVariable">+ 添加参数</button>
              </div>

              <div v-if="formVariables.length" class="var-table">
                <div class="var-row head">
                  <span>变量名</span><span>说明</span><span>必填</span><span></span>
                </div>
                <div
                  v-for="(v, idx) in formVariables"
                  :key="formVariableKeys[idx]"
                  class="var-row"
                >
                  <input class="var-input" v-model="v.name" placeholder="name" />
                  <input class="var-input desc" v-model="v.description" placeholder="给调用者看的说明" />
                  <label class="req-cell">
                    <input type="checkbox" v-model="v.required" />
                    {{ v.required ? '是' : '否' }}
                  </label>
                  <button class="icon-btn danger" title="移除参数" @click="removeVariable(idx)">
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M18 6 6 18"/><path d="M6 6l12 12"/></svg>
                  </button>
                </div>
              </div>
              <div v-else class="var-empty">暂无参数；只用系统变量的指令不需要在这里添加</div>

              <!-- 系统变量：点一下插到模板光标处 -->
              <div class="sys-vars">
                <span class="sys-label">系统变量</span>
                <button
                  v-for="(def, varName) in SYSTEM_VARIABLES"
                  :key="varName"
                  class="sys-var"
                  :title="def.description + ' · 点击插入模板'"
                  @click="insertSystemVar(varName)"
                >{{ varName }}</button>
              </div>
              <p class="hint">系统变量由运行时自动填充，不需要在表单里填写；点击即可插入模板光标处。</p>
            </div>

            <!-- 模板 + Agent 工具 -->
            <div class="field">
              <div class="section-head">
                <div class="field-label no-margin">Prompt 模板</div>
                <button class="mini-btn" :disabled="toolPanelLoading" @click="toggleToolPanel">
                  {{ toolPanelLoading ? '加载中…' : (showToolPanel ? '收起工具面板' : '引用 Agent 工具') }}
                </button>
              </div>

              <div class="template-row">
                <textarea
                  v-model="formPromptTemplate"
                  class="template-editor"
                  placeholder="用 {{变量名}} 占位，例如：请评审下面这段代码：&#10;```{{code}}```"
                  rows="9"
                ></textarea>

                <div v-if="showToolPanel" class="tool-panel">
                  <div class="tool-head">
                    <span>Agent tools</span>
                    <span>{{ toolCount }}</span>
                  </div>
                  <div class="tool-body">
                    <template v-for="cat in agentToolList" :key="cat.name">
                      <div class="tool-cat">{{ cat.name }}</div>
                      <div
                        v-for="tool in cat.tools"
                        :key="tool.name"
                        class="tool-item"
                        :title="tool.description"
                        @click="insertToolName(tool.name)"
                      >{{ tool.name }}</div>
                    </template>
                    <div v-if="!agentToolList.length" class="tool-empty">暂无可用 Agent 工具</div>
                  </div>
                </div>
              </div>

              <p class="hint">用 <b class="mono">&#123;&#123;变量名&#125;&#125;</b> 占位；点击右侧工具名插入其调用名称。</p>
            </div>

            <label class="check-line">
              <input type="checkbox" v-model="formEnabled" />
              保存后立即启用
            </label>
          </div>

          <div class="card-editor-foot">
            <button class="btn-cancel" @click="closeEditor">取消</button>
            <button class="btn-save" @click="saveCommand">保存指令</button>
          </div>
        </div>
      </div>
    </Teleport>

    <ActivationModal v-model="showActivationModal" />

    <!-- 删除确认弹窗 -->
    <Teleport to="body">
      <div v-if="confirmVisible" class="modal-overlay" @click.self="onConfirmCancel">
        <div class="modal-card modal-sm" ref="confirmModalRef" v-bind="confirmModalAttrs">
          <div class="modal-header">
            <h3>{{ confirmTitle }}</h3>
            <button class="modal-close" @click="onConfirmCancel">✕</button>
          </div>
          <div class="modal-body">{{ confirmMessage }}</div>
          <div class="modal-actions">
            <button class="btn-cancel" @click="onConfirmCancel">取消</button>
            <button class="btn-danger" @click="onConfirmOk">确认删除</button>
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
  padding-top: 38px; /* TitleBar 38px 浮层让位（阶段2 定律） */
}

/* ========== 页头 ========== */
/* 页头范式（阶段3 定型）：padding 20px 0 14px，左右 28px 由 App main-content 提供 */
.qcm-topbar {
  flex-shrink: 0;
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 20px;
  padding: 20px 0 14px;
  border-bottom: 1px solid var(--border);
}

.qcm-brand {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.brand-label {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--text-3);
  margin-bottom: 6px;
}

.qcm-brand h2 {
  font-size: 19px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text);
}

/* 副标里的 / 与提示里的 {{变量名}}：用等宽体标明「这是要敲的字符」 */
.qcm-sub .mono,
.hint .mono {
  font-family: var(--mono);
  font-weight: 500;
  color: var(--text-2);
}

/* 页头副标：一句话说明这个模块在现实里像什么 */
.qcm-sub {
  margin-top: 5px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-3);
  max-width: 480px;
}

.topbar-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
}

/* 窄窗口：页头改为上下两段，搜索框吃掉剩余宽度（避免副标被挤成竖条） */
@media (max-width: 900px) {
  .qcm-topbar {
    flex-direction: column;
    align-items: stretch;
    gap: 12px;
  }

  .topbar-actions {
    width: 100%;
  }

  .search-box {
    flex: 1;
    width: auto;
  }
}

/* ========== 搜索框 ========== */
/* 32px 高、描边式输入语言：与页头按钮同一高度带 */
.search-box {
  display: flex;
  align-items: center;
  height: 32px;
  padding: 0 8px 0 9px;
  border-radius: var(--r-sm);
  background: var(--panel);
  border: 1px solid var(--border);
  gap: 7px;
  width: 216px;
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
  font-size: 12px;
  font-family: inherit;
  min-width: 0;
}

.search-input::placeholder {
  color: var(--text-3);
}

.search-clear {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  width: 18px;
  height: 18px;
  border: none;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
  flex-shrink: 0;
  transition: color 0.12s ease, background 0.12s ease;
}

.search-clear:hover {
  color: var(--text);
  background: var(--hover);
}

/* ========== 列表容器 ========== */
.qcm-content {
  flex: 1;
  overflow-y: auto;
  padding: 0 0 100px;
}

/* ========== 台账行（mono 计数） ========== */
.deck-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  height: 38px;
  font-family: var(--mono);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.04em;
  color: var(--text-3);
}

.deck-meta b {
  color: var(--text-2);
  font-weight: 500;
}

.meta-invoke {
  display: flex;
  align-items: center;
  gap: 7px;
}

/* ========== 搜索范围行 ========== */
.scope-row {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 38px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 16px;
  font-size: 11.5px;
  color: var(--text-3);
}

.scope-chip {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 8px;
  border: 1px solid rgba(var(--accent-rgb), 0.35);
  border-radius: 99px;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 10.5px;
}

.scope-query {
  font-family: var(--mono);
  font-size: 11px;
  color: var(--text-2);
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.scope-range {
  white-space: nowrap;
}

.scope-count {
  margin-left: auto;
  font-family: var(--mono);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  color: var(--text-3);
  white-space: nowrap;
}

.scope-count b {
  color: var(--text-2);
  font-weight: 500;
}

/* ========== 分组头（两沓卡） ========== */
.group {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 4px 0 12px;
}

.group-label {
  display: flex;
  align-items: center;
  gap: 7px;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--text-3);
  white-space: nowrap;
}

.group-label b {
  font-family: var(--mono);
  font-size: 10px;
  font-weight: 500;
  letter-spacing: 0.04em;
  color: var(--text-2);
  padding: 1px 5px;
  border: 1px solid var(--border-soft);
  border-radius: 4px;
  background: var(--panel-2);
}

.group-rule {
  flex: 1;
  height: 1px;
  background: var(--border-soft);
}

.group-hint {
  font-size: 10.5px;
  color: var(--text-3);
  white-space: nowrap;
}

/* ========== 口令卡网格 ========== */
.deck-group {
  margin-bottom: 22px;
}

.deck-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}

@media (max-width: 1100px) {
  .deck-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 680px) {
  .deck-grid {
    grid-template-columns: 1fr;
  }
}

/* ========== 口令卡 ========== */
.cmd-card {
  display: flex;
  flex-direction: column;
  min-width: 0;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--panel);
  box-shadow: var(--shadow-1);
  overflow: hidden;
  transition: border-color 0.15s ease, opacity 0.18s ease;
}

.cmd-card:hover {
  border-color: var(--text-3);
}

/* 停用：整卡降透明度（0.72 保证口令仍可读）+ 卡头「停用」标 */
.cmd-card.off {
  opacity: 0.72;
}

.cmd-card.off:hover {
  border-color: var(--border);
}

/* 卡头：mono 口令 + 停用标 / 来源标 */
.cmd-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  height: 28px;
  padding: 0 11px;
  background: var(--panel-2);
  border-bottom: 1px solid var(--border-soft);
}

.cmd-trigger {
  font-family: var(--mono);
  font-size: 12.5px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--accent);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cmd-card.off .cmd-trigger {
  color: var(--text-3);
}

.head-tags {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: none;
}

/* 状态标：虚线边，与实心的来源标区分层级 */
.state-tag {
  flex: none;
  height: 17px;
  padding: 0 6px;
  border: 1px dashed var(--border);
  border-radius: 4px;
  font-family: var(--mono);
  font-size: 10px;
  line-height: 15px;
  letter-spacing: 0.04em;
  color: var(--text-3);
  white-space: nowrap;
}

/* 来源标：预置=中性描边，自定义=中性实底，高级=warn 语义色 */
.src-tag {
  flex: none;
  height: 17px;
  padding: 0 6px;
  border: 1px solid var(--border-soft);
  border-radius: 4px;
  font-size: 10px;
  line-height: 15px;
  letter-spacing: 0.04em;
  color: var(--text-3);
  white-space: nowrap;
}

.src-tag.custom {
  background: var(--neutral-soft);
  color: var(--text-2);
  border-color: transparent;
}

.src-tag.premium {
  border-color: var(--warn-border);
  background: var(--warn-bg);
  color: var(--warn);
}

/* 卡身：名称 + 描述 + 参数 */
.cmd-body {
  flex: 1;
  padding: 11px 12px 12px;
  min-width: 0;
}

.cmd-name {
  font-size: 13.5px;
  font-weight: 500;
  line-height: 1.45;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cmd-desc {
  margin-top: 5px;
  font-size: 11.5px;
  line-height: 1.65;
  color: var(--text-2);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

/* 搜索命中：强调浅底 + 强调色，仅罩住命中词本身 */
.cmd-desc .hit {
  background: var(--accent-soft);
  color: var(--accent);
  border-radius: 2px;
}

/* 参数行：只占一行，多的用 +N 折叠，完整清单挂 title */
.cmd-params {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 10px;
  max-height: 23px;
  overflow: hidden;
}

.param {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 132px;
  height: 19px;
  padding: 0 6px;
  border: 1px solid var(--border-soft);
  border-radius: 4px;
  font-family: var(--mono);
  font-size: 10px;
  line-height: 17px;
  color: var(--text-2);
  white-space: nowrap;
}

.param .name {
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 必填标记：4px 实心点，是卡片里唯一的实心小标记 */
.param .req {
  width: 4px;
  height: 4px;
  border-radius: 99px;
  background: var(--accent);
  flex: none;
}

/* 系统变量：虚线边 + 降一档色，表示「不用你填」 */
.param.sys {
  border-style: dashed;
  color: var(--text-3);
}

.param.none {
  border: 0;
  padding: 0;
  color: var(--text-3);
}

/* 卡脚：更新时间 + 开关 / 编辑 / 删除 */
.cmd-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 11px;
  border-top: 1px solid var(--border-soft);
  font-family: var(--mono);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  color: var(--text-3);
}

.foot-right {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: none;
}

/* 高级未激活：卡脚换成锁定说明 */
.lock-hint {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--warn);
  white-space: nowrap;
}

/* 锁定开关：可点（点了弹激活），但视觉上明确不可用 */
.switch.locked {
  opacity: 0.45;
  cursor: not-allowed;
}

/* ========== 空态 ========== */
.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 7px;
  padding: 74px 20px;
  border: 1px dashed var(--border);
  border-radius: var(--r-lg);
  background: var(--panel-2);
  text-align: center;
}

.empty-face {
  font-family: var(--mono);
  font-size: 15px;
  letter-spacing: 0.1em;
  color: var(--text-3);
}

.empty-title {
  font-size: 13px;
  color: var(--text-2);
}

.empty-hint {
  font-size: 11.5px;
  color: var(--text-3);
}

.empty-action {
  margin-top: 8px;
}

/* ========== 撕线页脚 ========== */
.foot-wrap {
  overflow: hidden;
  margin-top: 18px;
}

.end-stamp {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--text-3);
}

.end-note {
  font-family: var(--mono);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  color: var(--text-3);
}

.end-note b {
  color: var(--text-2);
  font-weight: 500;
}

/* ========== 编辑器 ========== */
/* 720px 纵向三段式：头部/底部固定，中部独立滚动（比整卡滚动更好操作） */
.modal-card.card-editor {
  width: 720px;
  max-width: calc(100vw - 32px);
  max-height: calc(100vh - 48px);
  padding: 0;
  border-radius: var(--r-lg);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

/* 头部：字标 + 标题，去掉全局 modal-header 的下边距，改成底部分隔线 */
.modal-header.card-editor-head {
  flex: none;
  margin-bottom: 0;
  padding: 15px 18px 13px;
  border-bottom: 1px solid var(--border-soft);
  align-items: flex-start;
}

.editor-brand .brand-label {
  display: block;
  margin-bottom: 5px;
}

.card-editor-head h3 {
  font-size: 16px;
  font-weight: 600;
  letter-spacing: -0.01em;
}

.card-editor-body {
  flex: 1;
  overflow-y: auto;
  padding: 16px 18px 18px;
  scrollbar-gutter: stable;
}

.card-editor-foot {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 18px;
  border-top: 1px solid var(--border-soft);
  background: var(--panel-2);
}

/* ========== 表单语言 ========== */
/* 标签 mono 小字 + 34px 描边输入，与全站面板语言一致 */
.field {
  margin-bottom: 14px;
}

.field-label {
  margin-bottom: 6px;
  font-size: 10.5px;
  letter-spacing: 0.06em;
  color: var(--text-3);
}

.field-label.no-margin {
  margin-bottom: 0;
}

.field-row {
  display: flex;
  gap: 10px;
}

.field-row .field {
  margin-bottom: 14px;
}

.field-trigger {
  width: 176px;
  flex: none;
}

.flex-1 {
  flex: 1;
  min-width: 0;
}

.input {
  width: 100%;
  height: 34px;
  padding: 0 11px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--panel);
  color: var(--text);
  font-family: inherit;
  font-size: 12.5px;
  outline: none;
  transition: border-color 0.12s ease;
  box-sizing: border-box;
}

.input::placeholder {
  color: var(--text-3);
}

.input:focus {
  border-color: var(--text-3);
}

/* 触发词：/ 前缀与输入框连成一体，提示「这是个口令」 */
.trigger-wrap {
  display: flex;
  align-items: center;
}

.trigger-prefix {
  height: 34px;
  padding: 0 0 0 10px;
  display: flex;
  align-items: center;
  border: 1px solid var(--border);
  border-right: 0;
  border-radius: var(--r-sm) 0 0 var(--r-sm);
  background: var(--panel-2);
  color: var(--accent);
  font-family: var(--mono);
  font-size: 12.5px;
  font-weight: 600;
}

.trigger-wrap .input {
  border-radius: 0 var(--r-sm) var(--r-sm) 0;
  font-family: var(--mono);
}

.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 6px;
}

.mini-btn {
  height: 24px;
  padding: 0 8px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--panel);
  color: var(--text-2);
  font-family: inherit;
  font-size: 10.5px;
  cursor: pointer;
  transition: border-color 0.12s ease, color 0.12s ease;
}

.mini-btn:hover {
  border-color: var(--text-3);
  color: var(--text);
}

.mini-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* ========== 变量表 ========== */
.var-table {
  border: 1px solid var(--border-soft);
  border-radius: var(--r-sm);
  overflow: hidden;
}

.var-row {
  display: grid;
  grid-template-columns: 132px 1fr 62px 26px;
  gap: 8px;
  align-items: center;
  padding: 6px 8px;
  border-bottom: 1px solid var(--border-soft);
}

.var-row:last-child {
  border-bottom: 0;
}

/* 表头：mono 大写小字，明示三列各填什么 */
.var-row.head {
  background: var(--panel-2);
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--text-3);
  padding: 5px 8px;
}

.var-input {
  height: 28px;
  padding: 0 8px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--panel);
  color: var(--text);
  font-family: var(--mono);
  font-size: 11.5px;
  outline: none;
  min-width: 0;
}

.var-input.desc {
  font-family: inherit;
}

.var-input::placeholder {
  color: var(--text-3);
}

.req-cell {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--text-2);
  cursor: pointer;
}

.req-cell input {
  accent-color: var(--accent);
}

/* 无参数时的占位行：比空表格更省空间，也说清「不需要填」 */
.var-empty {
  padding: 10px 10px;
  border: 1px dashed var(--border);
  border-radius: var(--r-sm);
  font-size: 11px;
  color: var(--text-3);
}

/* ========== 系统变量胶囊 ========== */
.sys-vars {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 8px;
}

.sys-label {
  align-self: center;
  font-size: 10.5px;
  color: var(--text-3);
}

.sys-var {
  height: 22px;
  padding: 0 7px;
  border: 1px dashed var(--border);
  border-radius: 4px;
  background: transparent;
  color: var(--text-2);
  font-family: var(--mono);
  font-size: 10px;
  cursor: pointer;
  transition: border-color 0.12s ease, color 0.12s ease, background 0.12s ease;
}

.sys-var:hover {
  border-color: var(--accent);
  color: var(--accent);
  background: var(--accent-soft);
}

.hint {
  margin-top: 6px;
  font-size: 10.5px;
  line-height: 1.6;
  color: var(--text-3);
}

/* ========== 模板 + 工具面板 ========== */
.template-row {
  display: flex;
  gap: 10px;
  align-items: stretch;
}

.template-editor {
  flex: 1;
  min-width: 0;
  min-height: 168px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--panel);
  color: var(--text);
  font-family: var(--mono);
  font-size: 11.5px;
  line-height: 1.75;
  resize: vertical;
  outline: none;
  transition: border-color 0.12s ease;
}

.template-editor::placeholder {
  color: var(--text-3);
}

.template-editor:focus {
  border-color: var(--text-3);
}

/* 工具面板：内缩一档的纸面，贴在模板右侧 */
.tool-panel {
  width: 212px;
  flex: none;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--border-soft);
  border-radius: var(--r-sm);
  background: var(--panel-2);
  overflow: hidden;
}

.tool-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 9px;
  border-bottom: 1px solid var(--border-soft);
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--text-3);
}

.tool-body {
  flex: 1;
  overflow-y: auto;
  padding: 4px 0 6px;
  max-height: 210px;
}

.tool-cat {
  padding: 5px 9px 2px;
  font-size: 10px;
  letter-spacing: 0.06em;
  color: var(--text-3);
}

.tool-item {
  padding: 3px 9px;
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-2);
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tool-item:hover {
  background: var(--hover);
  color: var(--accent);
}

.tool-empty {
  padding: 8px 9px;
  font-size: 10.5px;
  color: var(--text-3);
}

/* 启用勾选：贴底一行，弱化到「保存附带动作」 */
.check-line {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  color: var(--text-2);
  cursor: pointer;
}

.check-line input {
  accent-color: var(--accent);
}

/* 窄窗口：工具面板收到模板下方，避免两栏都被压扁 */
@media (max-width: 680px) {
  .template-row {
    flex-direction: column;
  }

  .tool-panel {
    width: 100%;
  }
}
</style>
