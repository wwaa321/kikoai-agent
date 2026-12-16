<script setup lang="ts">
/**
 * MemoryView — Agent 长期记忆管理界面
 *
 * 设计方案：左右分栏布局
 *   - 左侧：导航菜单（概览/核心/活跃/归档/反思/关系图谱/设置）
 *   - 右侧：内容区域
 *
 * 功能：
 *   - 概览面板：各层记忆数量、分类分布、优先级分布、最近记忆
 *   - 核心记忆管理：查看/编辑身份、原则、用户画像
 *   - 活跃记忆管理：查看/搜索/编辑/归档/删除
 *   - 归档记忆管理：查看/恢复/清理
 *   - 反思记忆管理：查看反思结论、手动触发反思
 *   - 设置面板：人格同步、衰减设置、反思设置、数据管理
 */

import { ref, onMounted, onBeforeUnmount, computed, nextTick, watch, type Component } from 'vue';
import {
  BarChart3, ClipboardList, Zap, Archive, RefreshCw, Share2, Brain, Settings,
  Search, X, Pencil, RotateCcw, Eye, Trash2, Check, Snowflake,
} from 'lucide-vue-next';
import GraphCanvas from './GraphCanvas.vue';
import { useModalA11y } from '../composables/useModalA11y';

// ========== 类型定义 ==========

interface CoreMemory {
  id: string;
  category: string;
  key: string;
  value: string;
  source: string;
  is_confirmed: number;
  created_at: string;
  updated_at: string;
}

interface ActiveMemory {
  id: string;
  category: string;
  content: string;
  priority: number;
  heat: number;
  status: string;
  tags: string;
  source_conversation_id: string | null;
  last_accessed_at: string | null;
  access_count: number;
  created_at: string;
  updated_at: string;
}

interface ArchiveMemory {
  id: string;
  original_id: string;
  category: string;
  content: string;
  original_priority: number;
  retention: string;
  archived_at: string;
  expires_at: string | null;
  reactivated_count: number;
  created_at: string;
  updated_at: string;
}

interface ReflectionMemory {
  id: string;
  type: string;
  title: string;
  content: string;
  source_memory_ids: string;
  confidence: number;
  trigger_type: string | null;
  created_at: string;
  updated_at: string;
}

interface MemoryStats {
  activeCount: number;
  coreCount: number;
  archiveCount: number;
  reflectionCount: number;
  categoryDistribution: { category: string; count: number }[];
  priorityDistribution: { priority: number; count: number }[];
  recentMemories: ActiveMemory[];
  growthTrend: { date: string; count: number }[];
  /** 历史写入分布（来自操作日志，不受衰减与清理影响）：all / 近90天 / 近30天 */
  writeHistory: {
    all: Record<number, number>;
    d90: Record<number, number>;
    d30: Record<number, number>;
  };
}

// ========== 导航项定义 ==========

type NavKey = 'stats' | 'core' | 'active' | 'archive' | 'reflection' | 'graph' | 'cognitive' | 'settings';

// 导航图标：lucide 线性 SVG（15px / stroke 1.6，与外壳侧栏同语言），替代旧 emoji
// 分组沿用档案室的语义：核心/活跃/归档/反思是同一生命周期的四层抽屉，
// 关系图谱与认知模型是两册编目；只在分组标题上表达，不再给每行加序号与计数。
const navItems: { key: NavKey; icon: Component; label: string }[] = [
  { key: 'stats', icon: BarChart3, label: '概览' },
  { key: 'core', icon: ClipboardList, label: '核心记忆' },
  { key: 'active', icon: Zap, label: '活跃记忆' },
  { key: 'archive', icon: Archive, label: '归档记忆' },
  { key: 'reflection', icon: RefreshCw, label: '反思记忆' },
  { key: 'graph', icon: Share2, label: '关系图谱' },
  { key: 'cognitive', icon: Brain, label: '认知模型' },
];

/** 左柜屉分组：前五项是档案层，后两项是编目（设置单独在柜脚） */
const layerNavItems = navItems.slice(0, 5);
const catalogNavItems = navItems.slice(5);

/** 认知条目冻结/解冻共用图标（动作差异由 title 表达） */
const freezeIcon = Snowflake;

/** 模态/页头等处的操作图标（模板内直接引用组件） */
const actionIcons = {
  settings: Settings,
  search: Search,
  close: X,
  edit: Pencil,
  delete: Trash2,
  archive: Archive,
  restore: RotateCcw,
  view: Eye,
  check: Check,
  reflect: RefreshCw,
  rollback: RotateCcw,
};

// ========== 状态 ==========

const activeNav = ref<NavKey>('stats');
const isLoading = ref(false);
const searchQuery = ref('');
const searchResults = ref<any[]>([]);
const isSearching = ref(false);

// 各层数据
const coreMemories = ref<CoreMemory[]>([]);
const activeMemories = ref<{ items: ActiveMemory[]; total: number }>({ items: [], total: 0 });
const archiveMemories = ref<{ items: ArchiveMemory[]; total: number }>({ items: [], total: 0 });
const reflectionMemories = ref<ReflectionMemory[]>([]);
const stats = ref<MemoryStats | null>(null);

// 分页
const activePage = ref(1);
const archivePage = ref(1);
const pageSize = 20;

// 分类筛选
const activeCategoryFilter = ref<string>('');
const archiveRetentionFilter = ref<string>('');
// 视图内筛选（仅过滤已加载列表，不改数据契约）：
// 核心记忆按分类、反思记忆按类型，配合柜屉内的 chip 行使用
const coreCategoryFilter = ref<string>('');
const reflectionTypeFilter = ref<string>('');

// 编辑状态
const editingMemory = ref<any>(null);
const editForm = ref<Record<string, any>>({});
const showEditModal = ref(false);
/** U-1: 编辑弹窗 a11y 增强（焦点陷阱/Esc/焦点转移） */
const showEditModalRef = ref<HTMLElement | null>(null);
const { modalAttrs: showEditModalAttrs } = useModalA11y(showEditModal, showEditModalRef, () => { showEditModal.value = false; });

// 新增核心记忆表单
const showAddCoreForm = ref(false);
const newCoreCategory = ref('user_profile');
const newCoreKey = ref('');
const newCoreValue = ref('');

// 反思记忆来源查看
const showSourceMemories = ref(false);
/** U-1: 来源记忆弹窗 a11y 增强 */
const showSourceMemoriesRef = ref<HTMLElement | null>(null);
const { modalAttrs: showSourceMemoriesAttrs } = useModalA11y(showSourceMemories, showSourceMemoriesRef, () => { showSourceMemories.value = false; });
const sourceMemoryIds = ref<string[]>([]);
const sourceMemoryDetails = ref<any[]>([]);

// 手动反思
const isReflecting = ref(false);

// 确认对话框（替代浏览器原生 confirm()，遵循项目硬约束：使用 Vue Teleport + 自定义模态窗）
const confirmVisible = ref(false);
/** U-1: 确认弹窗 a11y 增强 */
const confirmVisibleRef = ref<HTMLElement | null>(null);
const { modalAttrs: confirmVisibleAttrs } = useModalA11y(confirmVisible, confirmVisibleRef, onConfirmCancel);
const confirmTitle = ref('');
const confirmMessage = ref('');
const confirmDanger = ref(false);
let confirmResolve: ((value: boolean) => void) | null = null;

/** 显示确认对话框，返回 Promise 以支持 await 调用 */
function showConfirmDialog(title: string, message: string, danger = false): Promise<boolean> {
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

// 消息提示对话框（替代浏览器原生 alert()，遵循项目硬约束：使用 Vue Teleport + 自定义模态窗）
// 与 showConfirmDialog 区别：仅展示信息，只有一个"确定"按钮，语义为提示而非确认
// 解决 Electron 中原生 alert() 导致输入框焦点无法激活的问题
const messageVisible = ref(false);
/** U-1: 消息弹窗 a11y 增强（焦点陷阱/Esc/焦点转移） */
const messageVisibleRef = ref<HTMLElement | null>(null);
const { modalAttrs: messageVisibleAttrs } = useModalA11y(messageVisible, messageVisibleRef, onMessageClose);
const messageTitle = ref('');
const messageText = ref('');
let messageResolve: (() => void) | null = null;

/** 显示消息提示对话框，返回 Promise 以支持 await 调用 */
function showMessageDialog(title: string, message: string): Promise<void> {
  messageTitle.value = title;
  messageText.value = message;
  messageVisible.value = true;
  return new Promise(resolve => { messageResolve = resolve; });
}

function onMessageOk() {
  messageVisible.value = false;
  messageResolve?.();
  messageResolve = null;
}

function onMessageClose() {
  messageVisible.value = false;
  messageResolve?.();
  messageResolve = null;
}

// 关系图谱数据
interface RelationData {
  id: string;
  source_id: string;
  target_id: string;
  relation_type: string;
  strength: number;
  source?: string;
  source_archived?: number;
  target_archived?: number;
  created_at: string;
  source_preview?: string;
  target_preview?: string;
}
interface GraphStats {
  total: number;
  byType: Record<string, number>;
  avgStrength: number;
}
const graphRelations = ref<RelationData[]>([]);
const graphStats = ref<GraphStats>({ total: 0, byType: {}, avgStrength: 0 });
const graphShowArchived = ref(false); // 是否显示已归档关系（默认隐藏悬空引用）
const graphViewMode = ref<'graph' | 'list'>('list'); // 关系图谱视图模式：图形化 / 列表
const graphCanvasRef = ref<InstanceType<typeof GraphCanvas> | null>(null);

// 图谱视图的节点和边数据（从 graphRelations 转换）
const graphNodes = computed(() => {
  const nodes: any[] = [];
  const nodeMap = new Map<string, any>();

  // 从关系中提取所有节点
  for (const rel of filteredGraphRelations.value) {
    if (!nodeMap.has(rel.source_id)) {
      nodeMap.set(rel.source_id, {
        id: rel.source_id,
        label: rel.source_preview || rel.source_id.slice(0, 8),
        memoryType: rel.source_archived ? 'archive' : 'active',
        preview: rel.source_preview,
      });
    }
    if (!nodeMap.has(rel.target_id)) {
      nodeMap.set(rel.target_id, {
        id: rel.target_id,
        label: rel.target_preview || rel.target_id.slice(0, 8),
        memoryType: rel.target_archived ? 'archive' : 'active',
        preview: rel.target_preview,
      });
    }
  }

  for (const node of nodeMap.values()) {
    nodes.push(node);
  }
  return nodes;
});

const graphEdges = computed(() => {
  return filteredGraphRelations.value.map((rel: any) => ({
    id: rel.id,
    from: rel.source_id,
    to: rel.target_id,
    relationType: rel.relation_type,
    strength: rel.strength,
  }));
});
const graphFilterType = ref<string>('');
// 关系图谱搜索与分页状态
const graphSearchQuery = ref('');
const graphCurrentPage = ref(1);
const GRAPH_PAGE_SIZE = 20;
// 节点详情查看（点击关系节点 → 查看记忆详情 + 关联记忆，复用 searchRelations 通道）
const nodeDetailVisible = ref(false);
/** U-1: 节点详情弹窗 a11y 增强 */
const nodeDetailVisibleRef = ref<HTMLElement | null>(null);
const { modalAttrs: nodeDetailVisibleAttrs } = useModalA11y(nodeDetailVisible, nodeDetailVisibleRef, () => { nodeDetailVisible.value = false; });
const nodeDetailLoading = ref(false);
const nodeDetailData = ref<any>(null);
const nodeDetailRelations = ref<any[]>([]);

// 关系手动管理状态（删除/编辑/创建）
const editRelationVisible = ref(false);
/** U-1: 编辑关系弹窗 a11y 增强 */
const editRelationVisibleRef = ref<HTMLElement | null>(null);
const { modalAttrs: editRelationVisibleAttrs } = useModalA11y(editRelationVisible, editRelationVisibleRef, () => { editRelationVisible.value = false; });
const editRelationData = ref<any>(null);
const editRelationStrength = ref(0.5);
const createRelationVisible = ref(false);
/** U-1: 创建关系弹窗 a11y 增强 */
const createRelationVisibleRef = ref<HTMLElement | null>(null);
const { modalAttrs: createRelationVisibleAttrs } = useModalA11y(createRelationVisible, createRelationVisibleRef, () => { createRelationVisible.value = false; });
const createRelationForm = ref({
  sourceId: '',
  targetId: '',
  relationType: 'RELATED_TO' as string,
  strength: 0.8,
});
const memorySearchQuery = ref('');
const memorySearchResults = ref<any[]>([]);
const memorySelectTarget = ref<'source' | 'target'>('source');

// 当前筛选的类型已无数据时，自动回退到"全部"（避免显示空列表）
watch(() => graphStats.value.byType, (byType) => {
  if (graphFilterType.value && !byType[graphFilterType.value]) {
    graphFilterType.value = '';
  }
}, { deep: true });

// 关系类型映射（色标为新令牌体系；图标由模板 CSS 色点表达，旧 emoji 移除）
const relationTypeLabels: Record<string, { label: string; color: string }> = {
  RELATED_TO: { label: '关联', color: 'var(--info)' },
  BELONGS_TO: { label: '同源', color: 'var(--ok)' },
  DEPENDS_ON: { label: '依赖', color: 'var(--danger)' },
  BEFORE: { label: '先后', color: 'var(--text-3)' },
  OWNER_OF: { label: '拥有', color: 'var(--warn)' },
  PART_OF: { label: '从属', color: 'var(--purple)' },
};

// 增长趋势图Canvas引用
const trendCanvas = ref<HTMLCanvasElement | null>(null);

// 设置状态（默认值与后端 DEFAULT_SETTINGS 保持一致）
const settingsForm = ref({
  autoSyncProfile: true,
  decayFrequency: 'hourly' as string,
  autoArchive: true,
  archiveHeatThreshold: 0.15,
  autoReflect: true,
  reflectFrequency: 'daily' as string,
  reflectThreshold: 10,
  // 认知模型配置
  cognitiveModelEnabled: false,
  cognitiveUpdateThreshold: 3,
  cognitiveMaxPerDimension: 6,
  cognitiveLastUpdateAt: '',
});

// 设置是否已从后端加载（避免加载过程中触发 save）
let settingsLoaded = false;

/** 从后端加载持久化的设置 */
async function loadSettings() {
  try {
    const res = await window.electron.memory.getSettings();
    if (res?.data) {
      settingsForm.value = { ...settingsForm.value, ...res.data };
    }
  } catch (err) {
    console.warn('[MemoryView] Failed to load settings:', err);
  }
  settingsLoaded = true;
}

/** 保存设置到后端（支持部分变更） */
let saveTimer: ReturnType<typeof setTimeout> | null = null;
function saveSettings(changes: Record<string, any>) {
  if (!settingsLoaded) return;
  // 300ms 防抖，避免连续输入时频繁写入
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      await window.electron.memory.updateSettings(changes);
    } catch (err) {
      console.warn('[MemoryView] Failed to save settings:', err);
    }
  }, 300);
}

// 上次同步时间
const lastSyncTime = ref<string>('');

// ========== 分类映射 ==========

const categoryLabels: Record<string, string> = {
  identity: '身份',
  principle: '原则',
  user_profile: '用户画像',
  long_term_fact: '长期事实',
  fact: '事实',
  preference: '偏好',
  project: '项目',
  task: '任务',
  experience: '经验',
};

// 优先级色：语义令牌（P5 危险红 / P4-P3 琥珀 / P2 成功绿 / P1 中性灰）
const priorityLabels: Record<number, { label: string; color: string; percent: number }> = {
  5: { label: 'P5 核心', color: 'var(--danger)', percent: 100 },
  4: { label: 'P4 高', color: 'var(--warn)', percent: 80 },
  3: { label: 'P3 普通', color: 'var(--warn)', percent: 60 },
  2: { label: 'P2 低', color: 'var(--ok)', percent: 40 },
  1: { label: 'P1 临时', color: 'var(--text-3)', percent: 20 },
};

const statusLabels: Record<string, { label: string; color: string }> = {
  NEW: { label: '新建', color: 'var(--info)' },
  ACTIVE: { label: '活跃', color: 'var(--ok)' },
  STABLE: { label: '稳定', color: 'var(--warn)' },
  DECAYING: { label: '衰减', color: 'var(--warn)' },
};

const retentionLabels: Record<string, string> = {
  short: '短期',
  medium: '中期',
  long: '长期',
  permanent: '永久',
};

const reflectionTypeLabels: Record<string, string> = {
  user_profile: '用户画像',
  project_summary: '项目总结',
  behavior_pattern: '行为规律',
  experience_rule: '经验规则',
};

// 反思触发方式：库表枚举见 electron/db.ts（daily/weekly/monthly/threshold/event），
// 当前写入固定为 manual；未知值原样回显，避免吞掉后端新增类型。
const reflectionTriggerLabels: Record<string, string> = {
  manual: '手动',
  daily: '每日',
  weekly: '每周',
  monthly: '每月',
  threshold: '阈值触发',
  event: '事件触发',
};

// ========== 计算属性 ==========

const totalMemories = computed(() => {
  if (!stats.value) return 0;
  return stats.value.activeCount + stats.value.coreCount + stats.value.archiveCount + stats.value.reflectionCount;
});

/** 关系图谱：按类型 + 搜索关键词过滤后的关系列表 */
const filteredGraphRelations = computed(() => {
  let result = graphRelations.value;
  // 按类型筛选
  if (graphFilterType.value) {
    result = result.filter(r => r.relation_type === graphFilterType.value);
  }
  // 按搜索关键词筛选（匹配源/目标节点预览内容）
  const query = graphSearchQuery.value.trim().toLowerCase();
  if (query) {
    result = result.filter(r =>
      (r.source_preview || '').toLowerCase().includes(query) ||
      (r.target_preview || '').toLowerCase().includes(query)
    );
  }
  return result;
});

/** 关系图谱：当前页的关系列表（客户端分页，避免大量数据一次性渲染卡顿） */
const graphTotalPages = computed(() =>
  Math.max(1, Math.ceil(filteredGraphRelations.value.length / GRAPH_PAGE_SIZE))
);

const pagedGraphRelations = computed(() => {
  const start = (graphCurrentPage.value - 1) * GRAPH_PAGE_SIZE;
  return filteredGraphRelations.value.slice(start, start + GRAPH_PAGE_SIZE);
});

// 切换筛选类型或搜索关键词时重置到第一页
watch([graphFilterType, graphSearchQuery], () => {
  graphCurrentPage.value = 1;
});

// ========== 柜屉视图的展示层派生数据 ==========
// 只做「已有字段的重排与计数」，不新增任何数据契约字段。

/** 各层分类的固定顺序（与后端枚举一致，顺序稳定便于比对） */
const coreCategories = ['identity', 'principle', 'user_profile', 'long_term_fact'];
const activeCategories = ['fact', 'preference', 'project', 'task', 'experience'];
const reflectionTypes = ['user_profile', 'project_summary', 'behavior_pattern', 'experience_rule'];
const retentionKeys = ['short', 'medium', 'long', 'permanent'];
const cognitiveDimensions = [
  'decision_preference', 'reasoning_pattern', 'risk_awareness', 'confidence_calibration', 'strategy_library',
];

/** 数字补零：柜屉编号 / 分组序号统一两位（mono 对齐） */
function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** 馆藏分层：四层的条数、占比与无障碍描述（概览签名图） */
const strata = computed(() => {
  const total = totalMemories.value;
  const rows = [
    { key: 'core', name: '核心', count: stats.value?.coreCount ?? 0 },
    { key: 'active', name: '活跃', count: stats.value?.activeCount ?? 0 },
    { key: 'archive', name: '归档', count: stats.value?.archiveCount ?? 0 },
    { key: 'reflect', name: '反思', count: stats.value?.reflectionCount ?? 0 },
  ];
  return rows.map(r => ({ ...r, pct: total > 0 ? Math.round((r.count / total) * 100) : 0 }));
});

const strataAriaLabel = computed(() =>
  strata.value.map(s => `${s.name} ${s.count} 条`).join('、')
);

/** 近 30 天入藏摘要：新增总数与峰值日（与折线图取同一批日期，避免口径不一致） */
const trendSummary = computed(() => {
  const trend = stats.value?.growthTrend ?? [];
  const now = new Date();
  let total = 0;
  let peakDate = '';
  let peakCount = 0;
  for (let i = 29; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(d.getDate() - i);
    const dateStr = d.toISOString().slice(0, 10);
    const count = trend.find(t => t.date === dateStr)?.count ?? 0;
    total += count;
    if (count > 0 && count >= peakCount) {
      peakCount = count;
      peakDate = dateStr.slice(5);
    }
  }
  return { total, peakDate, peakCount };
});

/** 分类分布行：条数、占活跃层比例、相对最大值的比例（用于 10 格量规） */
const categoryRows = computed(() => {
  const dist = stats.value?.categoryDistribution ?? [];
  if (dist.length === 0) return [];
  const total = Math.max(1, stats.value?.activeCount ?? 0);
  const max = Math.max(1, ...dist.map(d => d.count));
  return dist.map(d => ({
    key: d.category,
    name: categoryLabels[d.category] || d.category,
    count: d.count,
    pct: Math.round((d.count / total) * 100),
    ratio: d.count / max,
  }));
});

/** 优先级分布行：P5→P1 固定五行，缺失按 0 补齐 */
const priorityRows = computed(() => {
  const dist = stats.value?.priorityDistribution ?? [];
  const max = Math.max(1, ...dist.map(d => d.count));
  return [5, 4, 3, 2, 1].map(p => {
    const count = dist.find(d => d.priority === p)?.count ?? 0;
    return { priority: p, label: priorityLabels[p].label, count, ratio: count / max };
  });
});

/** 历史写入分布时间窗：全部 / 近 90 天 / 近 30 天 */
type WriteRange = 'all' | 'd90' | 'd30';
const writeRange = ref<WriteRange>('all');
const writeRangeTabs: { key: WriteRange; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'd90', label: '近 90 天' },
  { key: 'd30', label: '近 30 天' },
];

/** 历史写入 vs 当前存量对照行
 *  左轨 = 操作日志累计写入（不受衰减/清理影响），右轨 = 活跃层当前存量
 */
const writeHistoryRows = computed(() => {
  const dist = stats.value?.priorityDistribution ?? [];
  const win = stats.value?.writeHistory?.[writeRange.value] ?? {};
  const stockMax = Math.max(0, ...dist.map(d => d.count));
  const writeMax = Math.max(0, ...Object.values(win).map(Number));
  return [5, 4, 3, 2, 1].map(p => {
    const write = Number((win as Record<number, number>)[p] ?? 0);
    const stock = dist.find(d => d.priority === p)?.count ?? 0;
    return {
      priority: p,
      label: priorityLabels[p].label,
      write,
      stock,
      writeRatio: writeMax > 0 ? write / writeMax : 0,
      stockRatio: stockMax > 0 ? stock / stockMax : 0,
    };
  });
});

/** 历史写入汇总：窗口内总量 / 低等级占比 */
const writeHistorySummary = computed(() => {
  const rows = writeHistoryRows.value;
  const total = rows.reduce((sum, row) => sum + row.write, 0);
  const low = rows
    .filter(row => row.priority <= 2)
    .reduce((sum, row) => sum + row.write, 0);
  return {
    total,
    low,
    lowPct: total > 0 ? Math.round((low / total) * 100) : 0,
  };
});

/** 映射为 10 格量规的亮格数（至少亮 1 格表示"有数据"） */
function cells10(ratio: number): number {
  if (!Number.isFinite(ratio) || ratio <= 0) return 0;
  return Math.min(10, Math.max(1, Math.round(ratio * 10)));
}

/** 置信度 → 10 格刻度亮格数 */
function confCells(confidence: number): number {
  return Math.min(10, Math.max(0, Math.round((confidence || 0) * 10)));
}

/** 热度 0–1 → 5 格信号条亮格数 */
function heatCells(heat: number): number {
  return Math.min(5, Math.max(0, Math.round((heat || 0) * 5)));
}

/** 优先级 → 印刷块配色类（P4 与 P3 同为琥珀档） */
function prioTone(priority: number): string {
  if (priority >= 5) return 'p5';
  if (priority >= 3) return 'p4';
  if (priority === 2) return 'p2';
  return 'p1';
}

/** 活跃记忆状态 → 印章色调类 */
function statusTone(status: string): string {
  if (status === 'ACTIVE' || status === 'STABLE') return 'ok';
  if (status === 'DECAYING') return 'warn';
  if (status === 'NEW') return 'info';
  return 'mute';
}

/** 保留期完整文案（后端只存 short/medium/long/permanent，天数在此表达） */
const retentionTexts: Record<string, string> = {
  short: '短期 30 天',
  medium: '中期 90 天',
  long: '长期 180 天',
  permanent: '永久',
};

function retentionText(retention: string): string {
  return retentionTexts[retention] || retentionLabels[retention] || retention;
}

/** 归档条是否已过期（无到期时间视为永久，不算过期） */
function isExpired(expiresAt: string | null): boolean {
  if (!expiresAt) return false;
  const t = new Date(expiresAt).getTime();
  return Number.isFinite(t) && t <= Date.now();
}

/** 核心条目来源说明（把 source 枚举翻译成可读的一句话） */
function coreSourceText(mem: CoreMemory): string {
  if (mem.source === 'profile_sync') return '来自人格配置';
  if (mem.source === 'agent_suggest') return mem.is_confirmed ? 'Agent 建议 · 已确认' : 'Agent 建议 · 待确认';
  return '手动添加';
}

/** 反思条目的来源记忆数量（JSON 解析失败时按 0 处理，避免整页渲染中断） */
function reflectionSources(mem: ReflectionMemory): number {
  try {
    const ids = JSON.parse(mem.source_memory_ids || '[]');
    return Array.isArray(ids) ? ids.length : 0;
  } catch {
    return 0;
  }
}

/** 核心记忆分类计数（chip 与分组头共用） */
function coreCount(category: string): number {
  return coreMemories.value.filter(m => m.category === category).length;
}

/** 活跃层分类计数：取统计接口的分布数据（筛选后会重新拉取，避免用当前页数据误算） */
function categoryCount(category: string): number {
  return stats.value?.categoryDistribution?.find(c => c.category === category)?.count ?? 0;
}

/** 反思类型计数 */
function reflectionTypeCount(type: string): number {
  return reflectionMemories.value.filter(m => m.type === type).length;
}

/** 反思触发方式文案 */
function triggerText(trigger: string): string {
  return reflectionTriggerLabels[trigger] || trigger;
}

/** 当前筛选下要显示的核心分组（仅影响渲染，不改数据） */
const visibleCoreCategories = computed(() =>
  coreCategoryFilter.value ? [coreCategoryFilter.value] : coreCategories
);

/** 当前筛选下要显示的反思条目 */
const visibleReflections = computed(() =>
  reflectionTypeFilter.value
    ? reflectionMemories.value.filter(m => m.type === reflectionTypeFilter.value)
    : reflectionMemories.value
);

/** 活跃层总页数（分页器与柜屉标题共用同一口径） */
const activeTotalPages = computed(() => Math.max(1, Math.ceil(activeMemories.value.total / pageSize)));

/** 关系类型台账行（保持后端返回的类型顺序） */
const graphTypeStats = computed(() =>
  Object.entries(graphStats.value.byType || {}).map(([type, count]) => ({
    type,
    label: relationTypeLabels[type]?.label || type,
    count,
  }))
);

/** 柜脚与页头展示的衰减频率文案 */
const decayFrequencyText = computed(() => {
  const map: Record<string, string> = { hourly: '每小时', daily: '每日', manual: '手动' };
  return map[settingsForm.value.decayFrequency] || settingsForm.value.decayFrequency;
});

// ========== 方法 ==========

/** 加载统计数据 */
async function loadStats() {
  try {
    const res = await window.electron.memory.getStats();
    if (res.success) stats.value = res.data;
  } catch (err) {
    console.error('[MemoryView] Failed to load stats:', err);
  }
}

/** 加载核心记忆 */
async function loadCoreMemories() {
  isLoading.value = true;
  try {
    const res = await window.electron.memory.listCore({});
    if (res.success) coreMemories.value = res.data ?? [];
  } catch (err) {
    console.error('[MemoryView] Failed to load core memories:', err);
  } finally {
    isLoading.value = false;
  }
}

/** 加载活跃记忆 */
async function loadActiveMemories() {
  isLoading.value = true;
  try {
    const res = await window.electron.memory.listActive({
      category: activeCategoryFilter.value || undefined,
      page: activePage.value,
      pageSize,
    });
    if (res.success) activeMemories.value = res.data ?? { items: [], total: 0 };
  } catch (err) {
    console.error('[MemoryView] Failed to load active memories:', err);
  } finally {
    isLoading.value = false;
  }
}

/** 加载归档记忆 */
async function loadArchiveMemories() {
  isLoading.value = true;
  try {
    const res = await window.electron.memory.listArchive({
      retention: archiveRetentionFilter.value || undefined,
      page: archivePage.value,
      pageSize,
    });
    if (res.success) archiveMemories.value = res.data ?? { items: [], total: 0 };
  } catch (err) {
    console.error('[MemoryView] Failed to load archive memories:', err);
  } finally {
    isLoading.value = false;
  }
}

/** 加载反思记忆 */
async function loadReflectionMemories() {
  isLoading.value = true;
  try {
    const res = await window.electron.memory.listReflection({});
    if (res.success) reflectionMemories.value = res.data ?? [];
  } catch (err) {
    console.error('[MemoryView] Failed to load reflection memories:', err);
  } finally {
    isLoading.value = false;
  }
}

/** 加载关系图谱数据 */
async function loadGraphData() {
  isLoading.value = true;
  try {
    const res = await window.electron.memory.getAllRelations(graphShowArchived.value);
    if (res.success && res.data) {
      graphRelations.value = res.data.relations ?? [];
      graphStats.value = res.data.stats ?? { total: 0, byType: {}, avgStrength: 0 };
    }
  } catch (err) {
    console.error('[MemoryView] Failed to load graph data:', err);
  } finally {
    isLoading.value = false;
  }
}

/** 图谱视图：节点单击 → 高亮邻居 */
function onGraphNodeClick(nodeId: string) {
  if (graphCanvasRef.value) {
    graphCanvasRef.value.highlightNode(nodeId);
  }
}

/** 图谱视图：节点双击 → 展开二度关联（调用 searchRelations depth=2） */
async function onGraphNodeDoubleClick(nodeId: string) {
  // 复用 viewNodeDetail 查看详情和关联
  await viewNodeDetail(nodeId);
}

/** 图谱视图：边单击 → 查看关系详情 */
function onGraphEdgeClick(edgeId: string) {
  const rel = graphRelations.value.find(r => r.id === edgeId);
  if (rel) {
    startEditRelation(rel);
  }
}

/** 点击关系节点 → 查看记忆详情 + 关联记忆（复用 searchRelations 通道，支持图谱探索）
 *  设计文档 6.2 memory:search-relations 通道 + 9.4 关系图谱扩展
 */
async function viewNodeDetail(memoryId: string) {
  nodeDetailVisible.value = true;
  nodeDetailLoading.value = true;
  nodeDetailData.value = null;
  nodeDetailRelations.value = [];
  try {
    // 并行获取：记忆详情（getByIds）+ 关联关系（searchRelations depth=1）
    const [detailRes, relationsRes] = await Promise.all([
      window.electron.memory.getByIds([memoryId]),
      window.electron.memory.searchRelations({ memoryId, depth: 1 }),
    ]);

    if (detailRes.success && detailRes.data && detailRes.data.length > 0) {
      nodeDetailData.value = detailRes.data[0];
    }

    if (relationsRes.success && Array.isArray(relationsRes.data) && relationsRes.data.length > 0) {
      // searchRelations 返回关系记录，含 related_id 字段；批量获取关联记忆预览
      const relatedIds = relationsRes.data
        .map((r: any) => r.related_id)
        .filter((id: string) => id);
      if (relatedIds.length > 0) {
        const previewRes = await window.electron.memory.getByIds(relatedIds);
        const previewMap = new Map<string, any>();
        if (previewRes.success && previewRes.data) {
          for (const m of previewRes.data) {
            const trackId = m.memory_type === 'archive' ? m.original_id : m.id;
            previewMap.set(trackId, m);
          }
        }
        nodeDetailRelations.value = relationsRes.data.map((r: any) => {
          const mem = previewMap.get(r.related_id);
          const preview = mem?.content?.slice(0, 50) || mem?.value?.slice(0, 50) || '(已删除)';
          return {
            ...r,
            related_preview: mem?.memory_type === 'archive' ? `[已归档] ${preview}` : preview,
          };
        });
      }
    }
  } catch (err) {
    console.error('[MemoryView] View node detail failed:', err);
  } finally {
    nodeDetailLoading.value = false;
  }
}

/** 确认删除关系（复用 showConfirmDialog 自定义弹窗） */
async function confirmDeleteRelation(rel: any) {
  const ok = await showConfirmDialog(
    '删除关系',
    `确定要删除这条 ${relationTypeLabels[rel.relation_type]?.label || rel.relation_type} 关系吗？`,
    true
  );
  if (!ok) return;
  try {
    const res = await window.electron.memory.deleteRelation(rel.id);
    if (res.success) {
      await loadGraphData();
    } else {
      await showMessageDialog('删除失败', res.error || '删除失败');
    }
  } catch (err: any) {
    console.error('[MemoryView] Delete relation failed:', err);
    await showMessageDialog('删除关系失败', err?.message || '删除关系失败');
  }
}

/** 开始编辑关系强度 */
function startEditRelation(rel: any) {
  editRelationData.value = rel;
  editRelationStrength.value = rel.strength;
  editRelationVisible.value = true;
}

/** 保存编辑后的关系强度 */
async function saveEditRelation() {
  if (!editRelationData.value) return;
  try {
    const res = await window.electron.memory.updateRelation({
      relationId: editRelationData.value.id,
      strength: editRelationStrength.value,
    });
    if (res.success) {
      editRelationVisible.value = false;
      await loadGraphData();
    } else {
      await showMessageDialog('更新失败', res.error || '更新失败');
    }
  } catch (err: any) {
    console.error('[MemoryView] Update relation failed:', err);
    await showMessageDialog('更新关系失败', err?.message || '更新关系失败');
  }
}

/** 打开手动创建关系弹窗 */
function openCreateRelation() {
  createRelationForm.value = {
    sourceId: '',
    targetId: '',
    relationType: 'RELATED_TO',
    strength: 0.8,
  };
  memorySearchQuery.value = '';
  memorySearchResults.value = [];
  memorySelectTarget.value = 'source';
  createRelationVisible.value = true;
}

/** 搜索记忆（用于创建关系时选择源/目标记忆） */
async function searchMemoryForRelation() {
  const query = memorySearchQuery.value.trim();
  if (!query) return;
  try {
    const res = await window.electron.memory.search({
      query,
      includeArchive: true,
      limit: 10,
    });
    if (res.success && res.data) {
      memorySearchResults.value = res.data;
    } else {
      memorySearchResults.value = [];
    }
  } catch (err) {
    console.error('[MemoryView] Search memory for relation failed:', err);
  }
}

/** 选择记忆作为源或目标 */
function selectMemoryForRelation(mem: any) {
  const trackId = mem.memory_type === 'archive' ? mem.original_id : mem.id;
  if (memorySelectTarget.value === 'source') {
    createRelationForm.value.sourceId = trackId;
  } else {
    createRelationForm.value.targetId = trackId;
  }
  memorySearchResults.value = [];
  memorySearchQuery.value = '';
}

/** 确认创建关系 */
async function confirmCreateRelation() {
  const form = createRelationForm.value;
  if (!form.sourceId || !form.targetId) {
    await showMessageDialog('提示', '请选择源记忆和目标记忆');
    return;
  }
  if (form.sourceId === form.targetId) {
    await showMessageDialog('提示', '源记忆和目标记忆不能相同');
    return;
  }
  try {
    const res = await window.electron.memory.createRelation({
      sourceId: form.sourceId,
      targetId: form.targetId,
      relationType: form.relationType,
      strength: form.strength,
    });
    if (res.success) {
      if (!res.data?.created) {
        await showMessageDialog('提示', '该关系已存在，无需重复创建');
      }
      createRelationVisible.value = false;
      await loadGraphData();
    } else {
      await showMessageDialog('创建失败', res.error || '创建失败');
    }
  } catch (err: any) {
    console.error('[MemoryView] Create relation failed:', err);
    await showMessageDialog('创建关系失败', err?.message || '创建关系失败');
  }
}

/** 搜索记忆 */
async function searchMemories() {
  if (!searchQuery.value.trim()) return;
  isSearching.value = true;
  try {
    const res = await window.electron.memory.search({
      query: searchQuery.value,
      includeArchive: true,
      limit: 10,
    });
    if (res.success) searchResults.value = res.data ?? [];
  } catch (err) {
    console.error('[MemoryView] Search failed:', err);
  } finally {
    isSearching.value = false;
  }
}

// ========== 认知模型 ==========

interface CognitiveItem {
  id: string;
  dimension: string;
  title: string;
  content: string;
  confidence: number;
  hit_count: number;
  source_reflection_ids: string[];
  version: number;
  is_active: number;
  is_frozen: number;
  created_at: string;
  updated_at: string;
}

const cognitiveItems = ref<CognitiveItem[]>([]);
const cognitiveStats = ref<any>(null);
const cognitiveSummary = ref<string>('');
const isUpdatingCognitive = ref(false);

// 认知条目编辑弹窗（后端 editCognitiveModel 早已就绪，此前缺 UI 入口）
const cognitiveEditVisible = ref(false);
const cognitiveEditRef = ref<HTMLElement | null>(null);
const { modalAttrs: cognitiveEditAttrs } = useModalA11y(cognitiveEditVisible, cognitiveEditRef, () => { cognitiveEditVisible.value = false; });
const cognitiveEditItem = ref<CognitiveItem | null>(null);
const cognitiveEditForm = ref({ title: '', content: '', confidencePercent: 80 });

// 维度中文标签
const dimensionLabels: Record<string, string> = {
  decision_preference: '决策偏好',
  reasoning_pattern: '推理模式',
  risk_awareness: '风险意识',
  confidence_calibration: '置信度校准',
  strategy_library: '策略库',
};

/** 加载认知模型数据 */
async function loadCognitiveModels() {
  isLoading.value = true;
  try {
    const [listRes, statsRes, summaryRes] = await Promise.all([
      window.electron.memory.cognitiveList(),
      window.electron.memory.cognitiveStats(),
      window.electron.memory.cognitiveSummary(),
    ]);
    cognitiveItems.value = listRes.success ? (listRes.data ?? []) : [];
    cognitiveStats.value = statsRes.success ? statsRes.data : null;
    cognitiveSummary.value = summaryRes.success && summaryRes.data ? summaryRes.data.summary : '';
  } catch (err) {
    console.error('[MemoryView] Load cognitive models failed:', err);
  } finally {
    isLoading.value = false;
  }
}

/** 手动触发认知模型更新 */
async function updateCognitiveModel() {
  isUpdatingCognitive.value = true;
  try {
    // 获取用户在对话窗口中选择的当前模型，与对话调用保持一致
    // 避免 fallback 到 gpt-4o-mini 导致第三方 API 不识别
    let preferredModel: string | undefined;
    try {
      const provider = await window.electron.taskWorkspace.getActiveProvider();
      if (provider?.id) {
        preferredModel = localStorage.getItem(`last_model_${provider.id}`) || undefined;
      }
    } catch {
      // 获取失败时让后端从 provider.models 解析
    }

    const res = await window.electron.memory.cognitiveUpdate(preferredModel);
    if (res.success) {
      // 直接用返回的 summary 设置 UI，避免二次查询加载不到
      if (res.data?.summary) {
        cognitiveSummary.value = res.data.summary;
      }
      await loadCognitiveModels();
      await loadSettings(); // 刷新 lastUpdateAt
    } else {
      await showMessageDialog('更新失败', res.error || '更新失败');
    }
  } catch (err: any) {
    console.error('[MemoryView] Cognitive update failed:', err);
    await showMessageDialog('认知模型更新失败', err?.message || '认知模型更新失败');
  } finally {
    isUpdatingCognitive.value = false;
  }
}

/** 打开认知条目编辑弹窗 */
function openCognitiveEdit(item: CognitiveItem) {
  cognitiveEditItem.value = item;
  cognitiveEditForm.value = {
    title: item.title,
    content: item.content,
    confidencePercent: Math.round((item.confidence ?? 0.8) * 100),
  };
  cognitiveEditVisible.value = true;
}

/** 保存认知条目编辑（后端会把摘要标记为待重算，下次注入自动用当前条目兜底） */
async function saveCognitiveEdit() {
  if (!cognitiveEditItem.value) return;
  const title = cognitiveEditForm.value.title.trim();
  const content = cognitiveEditForm.value.content.trim();
  if (!title || !content) {
    await showMessageDialog('保存失败', '标题与内容不能为空');
    return;
  }
  try {
    const res = await window.electron.memory.cognitiveEdit({
      id: cognitiveEditItem.value.id,
      fields: {
        title,
        content,
        confidence: Math.min(Math.max(cognitiveEditForm.value.confidencePercent / 100, 0), 1),
      },
    });
    if (!res.success) {
      await showMessageDialog('保存失败', res.error || '保存失败');
      return;
    }
    cognitiveEditVisible.value = false;
    await loadCognitiveModels();
  } catch (err) {
    console.error('[MemoryView] Save cognitive item failed:', err);
  }
}

/** 切换冻结状态 */
async function toggleFreezeCognitive(id: string) {
  try {
    const res = await window.electron.memory.cognitiveToggleFreeze(id);
    if (res.success) {
      await loadCognitiveModels();
    } else {
      await showMessageDialog('操作失败', res.error || '操作失败');
    }
  } catch (err) {
    console.error('[MemoryView] Toggle freeze failed:', err);
  }
}

/** 删除认知模型条目 */
async function deleteCognitive(id: string) {
  const ok = await showConfirmDialog('删除认知模型', '确定删除该条认知？此操作不可恢复。', true);
  if (!ok) return;
  try {
    const res = await window.electron.memory.cognitiveDelete(id);
    if (res.success) {
      await loadCognitiveModels();
    } else {
      await showMessageDialog('删除失败', res.error || '删除失败');
    }
  } catch (err) {
    console.error('[MemoryView] Delete cognitive failed:', err);
  }
}

/** 回滚 summary 到上一版 */
async function rollbackCognitiveSummary() {
  const ok = await showConfirmDialog('回滚认知模型', '确定回滚到上一版认知模型？摘要与条目将一起恢复到该版本。');
  if (!ok) return;
  try {
    const res = await window.electron.memory.cognitiveRollback();
    if (res.success) {
      await loadCognitiveModels();
    } else {
      await showMessageDialog('回滚失败', res.error || '回滚失败');
    }
  } catch (err) {
    console.error('[MemoryView] Rollback failed:', err);
  }
}

/** 切换导航时加载数据 */
async function switchNav(nav: NavKey) {
  activeNav.value = nav;
  searchResults.value = [];
  if (nav === 'stats') {
    await loadStats();
    // 概览是 Canvas 图，画布只在 DOM 存在时才能绘制：
    // 每次进入概览都重绘一次（不依赖 stats 引用是否变化），避免复访时画布空白
    await nextTick();
    drawTrendChart();
  } else if (nav === 'core') await loadCoreMemories();
  else if (nav === 'active') await loadActiveMemories();
  else if (nav === 'archive') await loadArchiveMemories();
  else if (nav === 'reflection') await loadReflectionMemories();
  else if (nav === 'graph') await loadGraphData();
  else if (nav === 'cognitive') await loadCognitiveModels();
  else if (nav === 'settings') await loadStats();
}

/** 打开编辑弹窗 */
function openEditModal(memory: any, type: string) {
  editingMemory.value = { ...memory, _type: type };
  editForm.value = { ...memory };
  showEditModal.value = true;
}

/** 保存编辑 */
async function saveEdit() {
  if (!editingMemory.value) return;
  try {
    const type = editingMemory.value._type;
    if (type === 'core') {
      await window.electron.memory.update({
        id: editingMemory.value.id,
        memoryType: 'core',
        fields: { key: editForm.value.key, value: editForm.value.value },
      });
    } else if (type === 'active') {
      await window.electron.memory.update({
        id: editingMemory.value.id,
        memoryType: 'active',
        fields: { content: editForm.value.content, priority: editForm.value.priority },
      });
    }
    showEditModal.value = false;
    await switchNav(activeNav.value);
  } catch (err) {
    console.error('[MemoryView] Save failed:', err);
  }
}

/** 删除记忆 */
async function deleteMemory(id: string, type: string) {
  const ok = await showConfirmDialog('删除记忆', '确定要删除这条记忆吗？此操作不可撤销。', true);
  if (!ok) return;
  try {
    await window.electron.memory.delete({ id, memoryType: type });
    await switchNav(activeNav.value);
  } catch (err) {
    console.error('[MemoryView] Delete failed:', err);
  }
}

/** 归档活跃记忆 → 调用真正的归档流程（写入 archive 表 + 清理活跃表和 FTS 索引） */
async function archiveActiveMemory(id: string) {
  const ok = await showConfirmDialog('归档记忆', '确定要归档这条记忆吗？归档后可在归档层恢复。');
  if (!ok) return;
  try {
    await window.electron.memory.archive({ id });
    await loadActiveMemories();
  } catch (err) {
    console.error('[MemoryView] Archive failed:', err);
  }
}

/** 从归档恢复 */
async function restoreFromArchive(id: string) {
  try {
    const res = await window.electron.memory.restore({ id });
    if (!res.success) {
      await showMessageDialog('恢复失败', res.error || '恢复失败');
      return;
    }
    await loadArchiveMemories();
  } catch (err: any) {
    // 后端抛出的错误（如重复恢复）通过 IPC 返回，此处兜底
    console.error('[MemoryView] Restore failed:', err);
    await showMessageDialog('恢复失败', err?.message || '恢复失败');
  }
}

/** 添加核心记忆 */
async function addCoreMemory() {
  if (!newCoreKey.value.trim() || !newCoreValue.value.trim()) return;
  try {
    await window.electron.memory.writeCore({
      category: newCoreCategory.value,
      key: newCoreKey.value,
      value: newCoreValue.value,
    });
    newCoreKey.value = '';
    newCoreValue.value = '';
    showAddCoreForm.value = false;
    await loadCoreMemories();
  } catch (err) {
    console.error('[MemoryView] Add core memory failed:', err);
  }
}

/** 同步人格配置 */
async function syncProfile() {
  try {
    await window.electron.memory.syncProfile();
    lastSyncTime.value = new Date().toLocaleString('zh-CN');
    await loadCoreMemories();
  } catch (err) {
    console.error('[MemoryView] Sync profile failed:', err);
  }
}

/** 确认 Agent 建议的核心记忆 */
async function confirmCoreMemory(id: string) {
  try {
    await window.electron.memory.confirmCore({ id });
    await loadCoreMemories();
  } catch (err) {
    console.error('[MemoryView] Confirm core memory failed:', err);
  }
}

/** 拒绝 Agent 建议的核心记忆（直接删除） */
async function rejectCoreMemory(id: string) {
  const ok = await showConfirmDialog('拒绝建议', '确定要拒绝这条建议记忆吗？该记忆将被删除。', true);
  if (!ok) return;
  try {
    await window.electron.memory.delete({ id, memoryType: 'core' });
    await loadCoreMemories();
  } catch (err) {
    console.error('[MemoryView] Reject core memory failed:', err);
  }
}

/** 手动触发反思 */
async function triggerReflection() {
  isReflecting.value = true;
  try {
    await window.electron.memory.reflect({
      domain: 'user_profile',
      focus: '综合反思',
    });
    await loadReflectionMemories();
  } catch (err) {
    console.error('[MemoryView] Trigger reflection failed:', err);
  } finally {
    isReflecting.value = false;
  }
}

/** 查看反思记忆的来源记忆
 *  通过 memory:get-by-ids 通道按 ID 批量查询，避免用 UUID 做 FTS 搜索导致的匹配失效
 */
async function viewSourceMemories(mem: ReflectionMemory) {
  try {
    const ids: string[] = JSON.parse(mem.source_memory_ids || '[]');
    sourceMemoryIds.value = ids;
    if (ids.length === 0) {
      sourceMemoryDetails.value = [];
      showSourceMemories.value = true;
      return;
    }
    // 限制最多查询 20 条，避免来源记忆过多导致查询缓慢
    const res = await window.electron.memory.getByIds(ids.slice(0, 20));
    sourceMemoryDetails.value = res?.success ? (res.data ?? []) : [];
    showSourceMemories.value = true;
  } catch (err) {
    console.error('[MemoryView] View source memories failed:', err);
    sourceMemoryDetails.value = [];
    showSourceMemories.value = true;
  }
}

/** 手动运行衰减 */
async function runDecay() {
  try {
    await window.electron.memory.runDecay();
    await loadStats();
  } catch (err) {
    console.error('[MemoryView] Run decay failed:', err);
  }
}

/** 重置所有记忆 */
async function resetAllMemories() {
  // 二次确认，确保用户明确知晓不可恢复
  const ok1 = await showConfirmDialog('重置所有记忆', '确定要重置所有记忆吗？此操作不可恢复！', true);
  if (!ok1) return;
  const ok2 = await showConfirmDialog('再次确认', '这将删除所有核心、活跃、归档和反思记忆。', true);
  if (!ok2) return;
  try {
    // 逐层删除所有记忆
    const coreList = await window.electron.memory.listCore({});
    if (coreList.success && coreList.data) {
      for (const m of coreList.data) {
        if (m.source !== 'profile_sync') {
          await window.electron.memory.delete({ id: m.id, memoryType: 'core' });
        }
      }
    }
    await switchNav(activeNav.value);
  } catch (err) {
    console.error('[MemoryView] Reset failed:', err);
  }
}

/** 导出记忆数据为JSON文件 */
async function exportMemories() {
  try {
    // 收集各层数据
    const [coreRes, activeRes, archiveRes, reflectionRes, statsRes] = await Promise.all([
      window.electron.memory.listCore({}),
      window.electron.memory.listActive({ page: 1, pageSize: 10000 }),
      window.electron.memory.listArchive({ page: 1, pageSize: 10000 }),
      window.electron.memory.listReflection({}),
      window.electron.memory.getStats(),
    ]);

    const exportData = {
      exportTime: new Date().toISOString(),
      stats: statsRes.success ? statsRes.data : null,
      core: coreRes.success ? coreRes.data : [],
      active: activeRes.success ? activeRes.data : [],
      archive: archiveRes.success ? archiveRes.data : [],
      reflection: reflectionRes.success ? reflectionRes.data : [],
    };

    // 创建并下载JSON文件
    const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `memory-export-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  } catch (err) {
    console.error('[MemoryView] Export failed:', err);
  }
}

/** 格式化时间 */
function formatTime(dateStr: string | null): string {
  if (!dateStr) return '-';
  try {
    const d = new Date(dateStr);
    const now = new Date();
    const diffMs = now.getTime() - d.getTime();
    const diffMin = Math.floor(diffMs / 60000);
    const diffHour = Math.floor(diffMs / 3600000);
    const diffDay = Math.floor(diffMs / 86400000);

    if (diffMin < 1) return '刚刚';
    if (diffMin < 60) return `${diffMin}分钟前`;
    if (diffHour < 24) return `${diffHour}小时前`;
    if (diffDay < 30) return `${diffDay}天前`;
    return d.toLocaleDateString('zh-CN');
  } catch {
    return dateStr;
  }
}

/** 计算过期倒计时 */
function formatExpiry(expiresAt: string | null): string {
  if (!expiresAt) return '永久';
  try {
    const d = new Date(expiresAt);
    const now = new Date();
    const diffMs = d.getTime() - now.getTime();
    if (diffMs <= 0) return '已过期';
    const diffDay = Math.floor(diffMs / 86400000);
    if (diffDay > 30) return `${Math.floor(diffDay / 30)}个月后`;
    return `${diffDay}天后`;
  } catch {
    return '-';
  }
}

/** 格式化热度 */
function formatHeat(heat: number): string {
  return heat.toFixed(2);
}

/** 绘制记忆增长趋势折线图 */
function drawTrendChart() {
  const canvas = trendCanvas.value;
  if (!canvas || !stats.value?.growthTrend) return;

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  // 高DPI适配
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  canvas.width = rect.width * dpr;
  canvas.height = rect.height * dpr;
  ctx.scale(dpr, dpr);

  const w = rect.width;
  const h = rect.height;
  const padding = { top: 20, right: 16, bottom: 30, left: 36 };
  const chartW = w - padding.left - padding.right;
  const chartH = h - padding.top - padding.bottom;

  // 填充30天数据（缺失的日期补0）
  const trend = stats.value.growthTrend;
  const data: { date: string; count: number }[] = [];
  const now = new Date();
  for (let i = 29; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(d.getDate() - i);
    const dateStr = d.toISOString().slice(0, 10);
    const found = trend.find(t => t.date === dateStr);
    data.push({ date: dateStr, count: found?.count || 0 });
  }

  const maxCount = Math.max(1, ...data.map(d => d.count));

  // 清空画布
  ctx.clearRect(0, 0, w, h);

  // Canvas 不支持 CSS 变量字符串，需通过 getComputedStyle 获取实际值
  // 配色对齐原型：折线走中性 --text-3、面积取 --text 的 6%、峰值点用单一强调色；
  // 这样图表不会与全站唯一的实心强调主操作抢注意力，且随主题联动。
  const rootStyle = getComputedStyle(document.documentElement);
  const accentColor = rootStyle.getPropertyValue('--accent').trim() || '#D9734F';
  const gridColor = rootStyle.getPropertyValue('--border-soft').trim() || '#E8E4DC';
  const axisColor = rootStyle.getPropertyValue('--text-3').trim() || '#8F8A80';
  const panelColor = rootStyle.getPropertyValue('--panel').trim() || '#FFFFFF';

  // 绘制网格线
  ctx.strokeStyle = gridColor;
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const y = padding.top + (chartH / 4) * i;
    ctx.beginPath();
    ctx.moveTo(padding.left, y);
    ctx.lineTo(w - padding.right, y);
    ctx.stroke();
  }

  // 绘制Y轴标签
  ctx.fillStyle = axisColor;
  ctx.font = '10px sans-serif';
  ctx.textAlign = 'right';
  for (let i = 0; i <= 4; i++) {
    const y = padding.top + (chartH / 4) * i;
    const val = Math.round(maxCount * (1 - i / 4));
    ctx.fillText(String(val), padding.left - 6, y + 3);
  }

  // 绘制X轴标签（每隔5天显示）
  ctx.textAlign = 'center';
  for (let i = 0; i < data.length; i += 5) {
    const x = padding.left + (chartW / (data.length - 1)) * i;
    const label = data[i].date.slice(5); // MM-DD
    ctx.fillText(label, x, h - 6);
  }

  // 绘制折线（中性色：曲线是事实记录，不与主操作抢强调色）
  if (data.length < 2) return;
  ctx.beginPath();
  ctx.strokeStyle = axisColor;
  ctx.lineWidth = 1.5;
  ctx.lineJoin = 'round';

  const points = data.map((d, i) => ({
    x: padding.left + (chartW / (data.length - 1)) * i,
    y: padding.top + chartH - (d.count / maxCount) * chartH,
  }));

  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length; i++) {
    ctx.lineTo(points[i].x, points[i].y);
  }
  ctx.stroke();

  // 面积填充：同色 6% 透明度（不使用渐变，遵循"材质不拟真"的约束）
  ctx.save();
  ctx.globalAlpha = 0.06;
  ctx.fillStyle = axisColor;
  ctx.lineTo(points[points.length - 1].x, padding.top + chartH);
  ctx.lineTo(points[0].x, padding.top + chartH);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // 绘制数据点：零点不画；峰值点用单一强调色并放大（一屏仅此一处强调）
  const peakIndex = data.reduce((best, d, i) => (d.count > data[best].count ? i : best), 0);
  points.forEach((p, i) => {
    if (data[i].count === 0) return;
    const isPeak = i === peakIndex;
    ctx.beginPath();
    ctx.arc(p.x, p.y, isPeak ? 3.5 : 2, 0, Math.PI * 2);
    ctx.fillStyle = isPeak ? accentColor : panelColor;
    ctx.fill();
    if (!isPeak) {
      ctx.strokeStyle = axisColor;
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }
  });
}

/** 解析标签 */
function parseTags(tagsStr: string): string[] {
  try {
    return JSON.parse(tagsStr || '[]');
  } catch {
    return [];
  }
}

// ========== 初始化 ==========

// Canvas 不能像 CSS 那样跟随令牌变量自动变色，
// 主题切换（侧栏月亮键）时若停留在概览页，需要主动重绘一次
let themeObserver: MutationObserver | null = null;

onMounted(async () => {
  await loadSettings();
  await loadStats();
  themeObserver = new MutationObserver(() => {
    if (activeNav.value === 'stats' && stats.value) {
      nextTick(() => drawTrendChart());
    }
  });
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
});

onBeforeUnmount(() => {
  themeObserver?.disconnect();
  themeObserver = null;
});

// 监听设置变更，自动保存到后端
watch(() => ({ ...settingsForm.value }), (newVal) => {
  saveSettings(newVal);
}, { deep: true });

// 监听stats变化，绘制趋势图
watch(() => stats.value, () => {
  if (stats.value?.growthTrend && activeNav.value === 'stats') {
    nextTick(() => drawTrendChart());
  }
}, { deep: true });
</script>

<template>
  <div class="memory-view">
    <!-- ========== 左柜屉：生命周期四层 + 编目两册 + 设置 ========== -->
    <aside class="cabinet" aria-label="记忆模块导航">
      <div class="cab-brand">
        <span class="icon-plate" aria-hidden="true">
          <component :is="actionIcons.archive" :size="20" :stroke-width="1.6" />
        </span>
        <div class="cab-brand-text">
          <span class="bm">Drawer Index</span>
          <div class="bt">长期记忆</div>
          <span class="bs">{{ stats ? `${totalMemories} 条 · 4 层` : '待初始化' }}</span>
        </div>
      </div>

      <nav class="cab-nav">
        <div class="nav-label">档案层</div>
        <button
          v-for="item in layerNavItems"
          :key="item.key"
          :class="['nav-item', { active: activeNav === item.key }]"
          @click="switchNav(item.key)"
        >
          <component :is="item.icon" class="nav-ico" :size="15" :stroke-width="1.6" />
          <span class="nav-txt">{{ item.label }}</span>
        </button>

        <div class="nav-label">编目</div>
        <button
          v-for="item in catalogNavItems"
          :key="item.key"
          :class="['nav-item', { active: activeNav === item.key }]"
          @click="switchNav(item.key)"
        >
          <component :is="item.icon" class="nav-ico" :size="15" :stroke-width="1.6" />
          <span class="nav-txt">{{ item.label }}</span>
        </button>
      </nav>

      <div class="cab-foot">
        <button :class="['nav-item', { active: activeNav === 'settings' }]" @click="switchNav('settings')" title="记忆设置">
          <component :is="actionIcons.settings" class="nav-ico" :size="15" :stroke-width="1.6" />
          <span class="nav-txt">设置</span>
        </button>
        <!-- 柜脚状态条：反映当前两项自动规则的开关事实，不做装饰 -->
        <div class="cab-status">
          <span class="dot" :class="settingsForm.autoArchive ? 'ok' : ''"></span>
          自动归档 {{ settingsForm.autoArchive ? '开' : '关' }} · 衰减 {{ decayFrequencyText }}
        </div>
      </div>
    </aside>

    <!-- ========== 右台面 ========== -->
    <main class="desk">
      <header class="desk-head">
        <div class="head-main">
          <span class="brand-label">Memory Archive</span>
          <h2>长期记忆</h2>
          <p class="page-sub">跨会话沉淀的记忆资产：核心、活跃、归档与反思，按生命周期分层归档。</p>
        </div>
        <div class="head-side">
          <span class="head-status">
            <span class="dot" :class="settingsForm.autoSyncProfile ? 'ok' : ''"></span>
            人格同步 · {{ settingsForm.autoSyncProfile ? '开' : '关' }}
          </span>
          <label class="search-box">
            <component :is="actionIcons.search" :size="13" :stroke-width="1.8" />
            <input
              v-model="searchQuery"
              class="search-input"
              placeholder="搜索记忆内容、键名或标签（回车）"
              autocomplete="off"
              @keyup.enter="searchMemories"
            />
            <button v-if="searchQuery" class="search-clear" title="清空" @click="searchQuery = ''; searchResults = []">&times;</button>
          </label>
        </div>
      </header>

      <div class="desk-body">
        <!-- 搜索结果：临时覆盖在台面上，关闭后回到当前柜屉 -->
        <div v-if="searchResults.length > 0" class="search-results">
          <div class="results-head">
            <span class="results-title">搜索结果 <span class="mono">{{ searchResults.length }}</span> 条</span>
            <button class="icon-btn" title="关闭搜索结果" @click="searchResults = []">
              <component :is="actionIcons.close" :size="14" :stroke-width="1.8" />
            </button>
          </div>
          <div v-for="mem in searchResults" :key="mem.id" class="result-row">
            <span class="tag">{{ categoryLabels[mem.category || mem.type] || mem.category || '记忆' }}</span>
            <span class="result-text">{{ mem.content || mem.value || mem.title }}</span>
            <span class="result-time mono">{{ formatTime(mem.created_at) }}</span>
          </div>
        </div>

        <!-- ============================================================
             视图 01：概览（馆藏分层 + 入藏曲线 + 分布 + 最近入藏）
             ============================================================ -->
        <section v-if="activeNav === 'stats'" class="pane">
          <template v-if="stats">
            <div class="toolbar">
              <span class="card-note">馆藏总览 · 共 <span class="mono">{{ totalMemories }}</span> 条记忆</span>
              <span class="spacer"></span>
              <button class="btn-cancel compact" @click="syncProfile">同步人格配置</button>
            </div>

            <!-- 签名图：馆藏分层条（四层按真实条数占宽） -->
            <div class="holdings card">
              <div class="holdings-head">
                <div>
                  <span class="holdings-label">Holdings</span>
                  <div class="holdings-title">馆藏分层</div>
                </div>
                <div class="holdings-total">
                  <span class="num">{{ totalMemories }}</span><span class="lbl">条记忆</span>
                </div>
              </div>
              <div class="strata-track" role="img" :aria-label="strataAriaLabel">
                <i
                  v-for="s in strata"
                  :key="s.key"
                  :class="`s-${s.key}`"
                  :style="{ flex: s.count }"
                ></i>
              </div>
              <div class="strata-legend">
                <div v-for="s in strata" :key="s.key" class="legend-item">
                  <span class="legend-swatch" :class="`s-${s.key}`"></span>
                  <span class="legend-name">{{ s.name }}</span>
                  <span class="legend-num">{{ s.count }}</span>
                  <span class="legend-pct">{{ s.pct }}%</span>
                </div>
              </div>
            </div>

            <!-- 入藏曲线（Canvas 绘制，取色走令牌，随主题联动） -->
            <div class="card chart-card">
              <div class="card-head">
                <div class="card-title"><span class="mono-label">Intake</span>入藏曲线 · 近 30 天</div>
                <span class="card-note">
                  新增 <span class="mono">{{ trendSummary.total }}</span> 条
                  <template v-if="trendSummary.peakCount > 0"> · 峰值 {{ trendSummary.peakDate }} +{{ trendSummary.peakCount }}</template>
                </span>
              </div>
              <canvas ref="trendCanvas" class="trend-chart"></canvas>
            </div>

            <div class="split">
              <div class="card dist-card">
                <div class="card-head">
                  <div class="card-title"><span class="mono-label">Category</span>分类分布</div>
                  <span class="card-note">活跃层 {{ stats.activeCount }} 条</span>
                </div>
                <div v-if="categoryRows.length === 0" class="dist-empty">暂无活跃记忆</div>
                <div v-for="row in categoryRows" :key="row.key" class="dist-row">
                  <span class="dist-name">{{ row.name }}</span>
                  <span class="dist-track">
                    <i v-for="i in 10" :key="i" :class="{ on: i <= cells10(row.ratio) }"></i>
                  </span>
                  <span class="dist-val"><b>{{ row.count }}</b> · {{ row.pct }}%</span>
                </div>
              </div>

              <div class="card dist-card">
                <div class="card-head">
                  <div class="card-title"><span class="mono-label">Priority</span>优先级分布</div>
                  <span class="card-note">P5 永久保留 · 仅统计活跃层，P1/P2 会先期衰减归档</span>
                </div>
                <div v-for="row in priorityRows" :key="row.priority" class="prio-row" :class="prioTone(row.priority)">
                  <span class="prio-label" :class="prioTone(row.priority)"><i></i>{{ row.label }}</span>
                  <span class="prio-track">
                    <i v-for="i in 10" :key="i" :class="{ on: i <= cells10(row.ratio) }"></i>
                  </span>
                  <span class="prio-val">{{ row.count }}</span>
                </div>
              </div>
            </div>

            <!-- 历史写入分布：写入（操作日志）与存量（活跃层）并排对照
                 低等级记忆会先期衰减归档并被清理，只看活跃层会误判为「从未写过 P1/P2」 -->
            <div class="card wh-card">
              <div class="card-head">
                <div class="card-title"><span class="mono-label">Write Log</span>历史写入分布</div>
                <div class="wh-tabs" role="tablist" aria-label="时间范围">
                  <button
                    v-for="tab in writeRangeTabs"
                    :key="tab.key"
                    :class="{ active: writeRange === tab.key }"
                    role="tab"
                    @click="writeRange = tab.key"
                  >{{ tab.label }}</button>
                </div>
              </div>

              <div class="wh-kpis">
                <div class="wh-kpi">
                  <span class="k">所选区间写入</span>
                  <span class="v mono">{{ writeHistorySummary.total }}</span><span class="u">条</span>
                </div>
                <div class="wh-kpi">
                  <span class="k">当前存量</span>
                  <span class="v mono">{{ stats.activeCount }}</span><span class="u">条</span>
                </div>
                <div class="wh-kpi">
                  <span class="k">P1/P2 写入占比</span>
                  <span class="v mono" :class="writeHistorySummary.lowPct === 0 ? 'danger' : 'ok'">{{ writeHistorySummary.lowPct }}%</span>
                </div>
              </div>

              <div class="wh-meta">
                <span>写入取自操作日志，不受衰减与清理影响</span>
                <span class="wh-legend">左轨 <em>写入</em>（历史累计）· 右轨 <em>存量</em>（活跃层）</span>
              </div>

              <div
                v-for="row in writeHistoryRows"
                :key="row.priority"
                class="wh-row"
                :class="prioTone(row.priority)"
              >
                <span class="wh-label" :class="prioTone(row.priority)"><i></i>{{ row.label }}</span>
                <span class="wh-track write">
                  <i v-for="i in 10" :key="i" :class="{ on: i <= cells10(row.writeRatio) }"></i>
                </span>
                <span class="wh-num" :class="{ zero: row.write === 0 }">{{ row.write }}</span>
                <span class="wh-track stock">
                  <i v-for="i in 10" :key="i" :class="{ on: i <= cells10(row.stockRatio) }"></i>
                </span>
                <span class="wh-num stock" :class="{ zero: row.stock === 0 }">{{ row.stock }}</span>
              </div>

              <div v-if="writeHistorySummary.low === 0" class="wh-alert">
                <span class="mark"></span>
                <span>{{ writeRange === 'all' ? '累计' : '所选区间内' }}未登记 P1/P2：短期信息未按低等级入藏，分级写入规则可能未生效。</span>
              </div>

              <div class="wh-foot">
                存量取当前活跃层快照（不随时间窗变化）；写入数取自 <span class="mono">memory_logs</span> 的 create 记录，
                即使条目后续被衰减、归档或清理也仍然计入；轨道按所选区间内的最大值归一化。
              </div>
            </div>

            <div class="card recent-card">
              <div class="card-head">
                <div class="card-title"><span class="mono-label">Recent</span>最近入藏</div>
                <button class="btn-cancel compact" @click="switchNav('active')">查看活跃层</button>
              </div>
              <div v-for="mem in stats.recentMemories" :key="mem.id" class="recent-row">
                <span class="recent-prio" :class="prioTone(mem.priority)">P{{ mem.priority }}</span>
                <span class="recent-text" :title="mem.content">{{ mem.content }}</span>
                <span class="recent-meta">{{ categoryLabels[mem.category] || mem.category }} · {{ formatTime(mem.created_at) }}</span>
              </div>
              <div v-if="stats.recentMemories.length === 0" class="dist-empty">暂无记忆条目</div>
            </div>
          </template>

          <!-- 空态：记忆系统尚未初始化 -->
          <div v-else class="empty">
            <span class="icon-plate" aria-hidden="true">
              <component :is="actionIcons.archive" :size="24" :stroke-width="1.5" />
            </span>
            <h3>记忆系统尚未初始化</h3>
            <p>初始化后会创建核心、活跃、归档、反思四层，并建立本地索引。已有的人格配置可以选择同步进来。</p>
          </div>
        </section>

        <!-- ============================================================
             视图 02：核心记忆（常驻档案条目，按分类编目）
             ============================================================ -->
        <section v-if="activeNav === 'core'" class="pane">
          <div class="drawer-band">
            <span class="drawer-no">02</span>
            <span class="drawer-name">核心记忆</span>
            <span class="drawer-sub">身份 / 原则 / 用户画像 / 长期事实</span>
            <span class="drawer-count">{{ coreMemories.length }} 条 · 常驻</span>
          </div>

          <div class="toolbar">
            <div class="mode-toggle mem-filter">
              <button :class="{ active: !coreCategoryFilter }" @click="coreCategoryFilter = ''">
                全部 ({{ coreMemories.length }})
              </button>
              <button
                v-for="cat in coreCategories"
                :key="cat"
                :class="{ active: coreCategoryFilter === cat }"
                @click="coreCategoryFilter = coreCategoryFilter === cat ? '' : cat"
              >
                {{ categoryLabels[cat] }} ({{ coreCount(cat) }})
              </button>
            </div>
            <span class="spacer"></span>
            <button class="btn-cancel compact" @click="syncProfile">同步人格配置</button>
            <button class="btn-primary compact" @click="showAddCoreForm = !showAddCoreForm">
              {{ showAddCoreForm ? '取消' : '＋ 新增条目' }}
            </button>
          </div>

          <!-- 新增核心记忆：表单作为一条临时档案显示在列表顶端 -->
          <div v-if="showAddCoreForm" class="add-form card">
            <div class="add-form-grid">
              <select v-model="newCoreCategory" class="form-select">
                <option value="identity">身份</option>
                <option value="principle">原则</option>
                <option value="user_profile">用户画像</option>
                <option value="long_term_fact">长期事实</option>
              </select>
              <input v-model="newCoreKey" placeholder="键名（如 name、role）" class="form-input" />
            </div>
            <textarea v-model="newCoreValue" placeholder="值内容" class="form-textarea" rows="3"></textarea>
            <div class="add-form-foot">
              <span class="card-note">写入后立即进入核心记忆层，默认标记为常驻</span>
              <button class="btn-primary compact" @click="addCoreMemory">保存</button>
            </div>
          </div>

          <div v-for="(cat, gi) in visibleCoreCategories" :key="cat" class="core-group">
            <div class="group-head">
              <span class="group-no">{{ pad2(gi + 1) }}</span>
              <span class="group-name">{{ categoryLabels[cat] }}</span>
              <span class="group-count">{{ coreCount(cat) }} 条</span>
              <span class="group-line"></span>
            </div>
            <div v-if="coreCount(cat) === 0" class="group-empty">暂无条目</div>
            <div v-for="mem in coreMemories.filter(m => m.category === cat)" :key="mem.id" class="core-row">
              <span class="core-key">{{ mem.key }}</span>
              <div class="core-body">
                <div class="core-value">{{ mem.value }}</div>
                <div class="core-src">{{ coreSourceText(mem) }} · {{ formatTime(mem.updated_at) }}</div>
              </div>
              <div class="core-state">
                <span v-if="mem.is_confirmed" class="stamp ok"><i></i>常驻</span>
                <span v-else class="stamp mute">待确认</span>
              </div>
              <div class="core-actions">
                <button class="icon-btn" title="编辑" @click="openEditModal(mem, 'core')">
                  <component :is="actionIcons.edit" :size="14" :stroke-width="1.8" />
                </button>
                <button v-if="!mem.is_confirmed" class="icon-btn ok" title="确认写入核心记忆" @click="confirmCoreMemory(mem.id)">
                  <component :is="actionIcons.check" :size="14" :stroke-width="2" />
                </button>
                <button v-if="!mem.is_confirmed && mem.source === 'agent_suggest'" class="icon-btn danger" title="拒绝建议" @click="rejectCoreMemory(mem.id)">
                  <component :is="actionIcons.close" :size="14" :stroke-width="1.8" />
                </button>
                <button v-if="mem.source !== 'profile_sync'" class="icon-btn danger" title="删除" @click="deleteMemory(mem.id, 'core')">
                  <component :is="actionIcons.delete" :size="14" :stroke-width="1.8" />
                </button>
              </div>
            </div>
          </div>
        </section>

        <!-- ============================================================
             视图 03：活跃记忆（档案条目 + 热度信号条）
             ============================================================ -->
        <section v-if="activeNav === 'active'" class="pane">
          <div class="drawer-band">
            <span class="drawer-no">03</span>
            <span class="drawer-name">活跃记忆</span>
            <span class="drawer-sub">事实 / 偏好 / 项目 / 任务 / 经验</span>
            <span class="drawer-count">
              {{ activeMemories.total }} 条 · 第 {{ activePage }} / {{ activeTotalPages }} 页
            </span>
          </div>

          <div class="toolbar">
            <div class="mode-toggle mem-filter">
              <button :class="{ active: !activeCategoryFilter }" @click="activeCategoryFilter = ''; activePage = 1; loadActiveMemories()">
                全部 ({{ activeMemories.total }})
              </button>
              <button
                v-for="cat in activeCategories"
                :key="cat"
                :class="{ active: activeCategoryFilter === cat }"
                @click="activeCategoryFilter = cat; activePage = 1; loadActiveMemories()"
              >
                {{ categoryLabels[cat] }} ({{ categoryCount(cat) }})
              </button>
            </div>
            <span class="spacer"></span>
            <span class="card-note">翻页加载 · 每页 {{ pageSize }} 条</span>
          </div>

          <div v-for="mem in activeMemories.items" :key="mem.id" class="mem-card">
            <div class="mem-top">
              <span class="prio" :class="prioTone(mem.priority)">
                <span class="prio-code">P{{ mem.priority }}</span>
                <span class="sig">
                  <i v-for="i in 5" :key="i" :class="{ on: i <= mem.priority }"></i>
                </span>
              </span>
              <div class="mem-text">{{ mem.content }}</div>
              <div class="mem-actions">
                <button class="icon-btn" title="编辑" @click="openEditModal(mem, 'active')">
                  <component :is="actionIcons.edit" :size="14" :stroke-width="1.8" />
                </button>
                <button class="icon-btn" title="归档" @click="archiveActiveMemory(mem.id)">
                  <component :is="actionIcons.archive" :size="14" :stroke-width="1.8" />
                </button>
                <button class="icon-btn danger" title="删除" @click="deleteMemory(mem.id, 'active')">
                  <component :is="actionIcons.delete" :size="14" :stroke-width="1.8" />
                </button>
              </div>
            </div>
            <div class="mem-meta">
              <span class="grp">{{ categoryLabels[mem.category] || mem.category }}</span>
              <span class="grp">
                热度
                <span class="heat" :class="{ low: mem.heat < 0.5 }">
                  <i v-for="i in 5" :key="i" :class="{ on: i <= heatCells(mem.heat) }"></i>
                </span>
                <span class="mono">{{ formatHeat(mem.heat) }}</span>
              </span>
              <span class="stamp" :class="statusTone(mem.status)"><i></i>{{ statusLabels[mem.status]?.label || mem.status }}</span>
              <span class="grp">访问 <span class="mono">{{ mem.access_count }}</span> 次</span>
              <span class="grp mono">{{ formatTime(mem.created_at) }}</span>
              <span v-if="parseTags(mem.tags).length" class="mem-tags">
                <span v-for="tag in parseTags(mem.tags)" :key="tag" class="tag">{{ tag }}</span>
              </span>
            </div>
          </div>

          <div v-if="activeMemories.total > pageSize" class="pagination">
            <span>显示 {{ (activePage - 1) * pageSize + 1 }}–{{ Math.min(activePage * pageSize, activeMemories.total) }} / 共 {{ activeMemories.total }} 条</span>
            <button class="btn-cancel compact" :disabled="activePage <= 1" @click="activePage--; loadActiveMemories()">上一页</button>
            <button class="btn-cancel compact" :disabled="activePage * pageSize >= activeMemories.total" @click="activePage++; loadActiveMemories()">下一页</button>
          </div>

          <div v-if="activeMemories.items.length === 0 && !isLoading" class="empty-state small">
            <div class="face">·︿·</div>
            <p class="title">{{ activeCategoryFilter ? '该分类下暂无记忆' : '暂无活跃记忆' }}</p>
            <p class="hint">对话中产生的记忆会先进入活跃层，访问越频繁热度越高。</p>
          </div>
        </section>

        <!-- ============================================================
             视图 04：归档记忆（冷存条目 + 保留期印章 + 到期日）
             ============================================================ -->
        <section v-if="activeNav === 'archive'" class="pane">
          <div class="drawer-band">
            <span class="drawer-no">04</span>
            <span class="drawer-name">归档记忆</span>
            <span class="drawer-sub">短期 30 天 / 中期 90 天 / 长期 180 天 / 永久</span>
            <span class="drawer-count">{{ archiveMemories.total }} 条 · 冷存</span>
          </div>

          <div class="toolbar">
            <div class="mode-toggle mem-filter">
              <button :class="{ active: !archiveRetentionFilter }" @click="archiveRetentionFilter = ''; archivePage = 1; loadArchiveMemories()">
                全部 ({{ archiveMemories.total }})
              </button>
              <button
                v-for="r in retentionKeys"
                :key="r"
                :class="{ active: archiveRetentionFilter === r }"
                @click="archiveRetentionFilter = r; archivePage = 1; loadArchiveMemories()"
              >
                {{ retentionText(r) }}
              </button>
            </div>
            <span class="spacer"></span>
            <span class="card-note">到期条目由衰减任务自动清理</span>
          </div>

          <div v-for="mem in archiveMemories.items" :key="mem.id" class="arc-card">
            <div class="arc-text">{{ mem.content }}</div>
            <div class="arc-meta">
              <span class="stamp mute">{{ retentionText(mem.retention) }}</span>
              <span>归档于 {{ formatTime(mem.archived_at) }}</span>
              <span v-if="mem.expires_at" :class="{ danger: isExpired(mem.expires_at) }">
                <template v-if="isExpired(mem.expires_at)">已过期 · {{ formatTime(mem.expires_at) }}</template>
                <template v-else>过期于 {{ formatExpiry(mem.expires_at) }}</template>
              </span>
              <span v-if="mem.original_priority">原优先级 P{{ mem.original_priority }}</span>
              <span v-if="mem.reactivated_count > 0" class="stamp ok"><i></i>已恢复</span>
              <span class="arc-actions">
                <button
                  class="icon-btn"
                  :disabled="mem.reactivated_count > 0"
                  :title="mem.reactivated_count > 0 ? '已恢复，不可重复恢复' : '恢复到活跃层'"
                  @click="restoreFromArchive(mem.id)"
                >
                  <component :is="actionIcons.restore" :size="14" :stroke-width="1.8" />
                </button>
                <button class="icon-btn danger" title="永久删除" @click="deleteMemory(mem.id, 'archive')">
                  <component :is="actionIcons.delete" :size="14" :stroke-width="1.8" />
                </button>
              </span>
            </div>
          </div>

          <div v-if="archiveMemories.total > pageSize" class="pagination">
            <span>显示 {{ (archivePage - 1) * pageSize + 1 }}–{{ Math.min(archivePage * pageSize, archiveMemories.total) }} / 共 {{ archiveMemories.total }} 条</span>
            <button class="btn-cancel compact" :disabled="archivePage <= 1" @click="archivePage--; loadArchiveMemories()">上一页</button>
            <button class="btn-cancel compact" :disabled="archivePage * pageSize >= archiveMemories.total" @click="archivePage++; loadArchiveMemories()">下一页</button>
          </div>

          <div v-if="archiveMemories.items.length === 0 && !isLoading" class="empty-state small">
            <div class="face">·︿·</div>
            <p class="title">{{ archiveRetentionFilter ? '该保留期下暂无归档' : '归档层为空' }}</p>
            <p class="hint">活跃记忆热度衰减到阈值以下后会自动进入归档层，可随时恢复。</p>
          </div>
        </section>

        <!-- ============================================================
             视图 05：反思记忆（观察札记，左侧一条 2px 琥珀竖线）
             ============================================================ -->
        <section v-if="activeNav === 'reflection'" class="pane">
          <div class="drawer-band">
            <span class="drawer-no">05</span>
            <span class="drawer-name">反思记忆</span>
            <span class="drawer-sub">从活跃记忆中提炼的规律与偏好</span>
            <span class="drawer-count">{{ reflectionMemories.length }} 条</span>
          </div>

          <div class="toolbar">
            <div class="mode-toggle mem-filter">
              <button :class="{ active: !reflectionTypeFilter }" @click="reflectionTypeFilter = ''">
                全部 ({{ reflectionMemories.length }})
              </button>
              <button
                v-for="t in reflectionTypes"
                :key="t"
                :class="{ active: reflectionTypeFilter === t }"
                @click="reflectionTypeFilter = reflectionTypeFilter === t ? '' : t"
              >
                {{ reflectionTypeLabels[t] }} ({{ reflectionTypeCount(t) }})
              </button>
            </div>
            <span class="spacer"></span>
            <button class="btn-primary compact" :disabled="isReflecting" @click="triggerReflection">
              <component :is="actionIcons.reflect" :size="13" :stroke-width="1.8" />
              {{ isReflecting ? '反思中…' : '立即反思' }}
            </button>
          </div>

          <div v-for="mem in visibleReflections" :key="mem.id" class="refl-card">
            <div class="refl-head">
              <span class="stamp warn">{{ reflectionTypeLabels[mem.type] || mem.type }}</span>
              <span v-if="mem.trigger_type" class="tag">{{ triggerText(mem.trigger_type) }}</span>
              <span class="card-note">{{ formatTime(mem.created_at) }}</span>
            </div>
            <div class="refl-title">{{ mem.title }}</div>
            <div class="refl-body">{{ mem.content }}</div>
            <div class="refl-meta">
              <span class="conf">
                <span class="conf-track">
                  <i v-for="i in 10" :key="i" :class="{ on: i <= confCells(mem.confidence) }"></i>
                </span>
                <span class="conf-num">{{ Math.round(mem.confidence * 100) }}%</span>
              </span>
              <span>来源 <span class="mono">{{ reflectionSources(mem) }}</span> 条</span>
              <span class="spacer"></span>
              <button class="icon-btn" title="查看来源记忆" @click="viewSourceMemories(mem)">
                <component :is="actionIcons.view" :size="14" :stroke-width="1.8" />
              </button>
              <button class="icon-btn danger" title="删除" @click="deleteMemory(mem.id, 'reflection')">
                <component :is="actionIcons.delete" :size="14" :stroke-width="1.8" />
              </button>
            </div>
          </div>

          <div v-if="visibleReflections.length === 0 && !isLoading" class="empty-state small">
            <div class="face">·︿·</div>
            <p class="title">{{ reflectionTypeFilter ? '该类型下暂无反思' : '暂无反思记忆' }}</p>
            <p class="hint">Agent 会在积累足够记忆后自动反思总结，也可点击「立即反思」手动触发。</p>
          </div>
        </section>

        <!-- ============================================================
             视图 06：认知模型（思考手册，按维度分册）
             ============================================================ -->
        <section v-if="activeNav === 'cognitive'" class="pane">
          <div class="drawer-band">
            <span class="drawer-no">07</span>
            <span class="drawer-name">认知模型</span>
            <span class="drawer-sub">由反思记忆提炼的思考方式，注入 system prompt</span>
            <span class="drawer-count">{{ cognitiveItems.length }} 条 · 5 个维度</span>
          </div>

          <!-- 未启用：说明原因与入口，不隐藏整个页面（便于理解） -->
          <div v-if="!settingsForm.cognitiveModelEnabled" class="cognitive-disabled">
            <span class="stamp warn"><i></i>未启用</span>
            <p>认知模型当前关闭。开启后，Agent 的思考方式会注入 system prompt，引导决策、推理与风险意识。</p>
            <button class="btn-cancel compact" @click="switchNav('settings')">前往设置开启</button>
          </div>

          <template v-else>
            <div class="toolbar">
              <span class="card-note">上次更新 {{ cognitiveStats?.lastUpdateAt || '暂无记录' }}</span>
              <span class="spacer"></span>
              <button class="btn-cancel compact" :disabled="!cognitiveSummary" @click="rollbackCognitiveSummary">回滚上一版</button>
              <button class="btn-primary compact" :disabled="isUpdatingCognitive" @click="updateCognitiveModel">
                <component :is="actionIcons.reflect" :size="13" :stroke-width="1.8" />
                {{ isUpdatingCognitive ? '更新中…' : '立即更新' }}
              </button>
            </div>

            <div v-if="cognitiveSummary" class="cog-summary card">
              <span class="label">Cognition Summary</span>
              <p>{{ cognitiveSummary }}</p>
            </div>

            <div v-if="cognitiveStats" class="cog-stats card">
              <div v-for="dim in cognitiveDimensions" :key="dim" class="cog-stat">
                <div class="n">{{ cognitiveStats.byDimension?.[dim] || 0 }}</div>
                <div class="l">{{ dimensionLabels[dim] }}</div>
              </div>
            </div>

            <div v-if="cognitiveItems.length > 0">
              <div v-for="(dim, di) in cognitiveDimensions" :key="dim" class="dim-group">
                <template v-if="cognitiveItems.filter(i => i.dimension === dim).length > 0">
                  <div class="dim-head">
                    <span class="dim-no">{{ pad2(di + 1) }}</span>
                    <span class="dim-name">{{ dimensionLabels[dim] }}</span>
                    <span class="dim-count">{{ cognitiveItems.filter(i => i.dimension === dim).length }} 条</span>
                  </div>
                  <div
                    v-for="(item, ri) in cognitiveItems.filter(i => i.dimension === dim)"
                    :key="item.id"
                    class="rule"
                    :class="{ frozen: item.is_frozen === 1 }"
                  >
                    <span class="rule-no">{{ pad2(ri + 1) }}</span>
                    <div class="rule-main">
                      <div class="rule-title">{{ item.title }}</div>
                      <div class="rule-body">{{ item.content }}</div>
                      <div class="rule-meta">
                        <span>置信度 <span class="mono">{{ Math.round(item.confidence * 100) }}%</span></span>
                        <span>本版命中 <span class="mono">{{ item.hit_count }}</span> 次</span>
                        <span v-if="item.is_frozen === 1" class="stamp mute">已冻结</span>
                      </div>
                    </div>
                    <div class="rule-actions">
                      <button class="icon-btn" title="编辑" @click="openCognitiveEdit(item)">
                        <component :is="actionIcons.edit" :size="14" :stroke-width="1.8" />
                      </button>
                      <button class="icon-btn" :title="item.is_frozen === 1 ? '解冻' : '冻结'" @click="toggleFreezeCognitive(item.id)">
                        <component :is="freezeIcon" :size="14" :stroke-width="1.8" />
                      </button>
                      <button class="icon-btn danger" title="删除" @click="deleteCognitive(item.id)">
                        <component :is="actionIcons.delete" :size="14" :stroke-width="1.8" />
                      </button>
                    </div>
                  </div>
                </template>
              </div>
            </div>

            <div v-else-if="!isUpdatingCognitive" class="empty-state small">
              <div class="face">·︿·</div>
              <p class="title">尚无认知模型条目</p>
              <p class="hint">点击「立即更新」基于现有反思记忆生成；若反思为空，请先在反思记忆页触发反思。</p>
            </div>
          </template>
        </section>

        <!-- ============================================================
             视图 07：关系图谱（图谱 / 列表双视图）
             ============================================================ -->
        <section v-if="activeNav === 'graph'" class="pane">
          <div class="drawer-band">
            <span class="drawer-no">06</span>
            <span class="drawer-name">关系图谱</span>
            <span class="drawer-sub">标签聚类 / 对话共现 / 反思驱动 / 手动建立</span>
            <span class="drawer-count">{{ graphStats.total }} 条关系 · 平均强度 {{ graphStats.avgStrength.toFixed(2) }}</span>
          </div>

          <!-- 统计台账：mono 数字 + 左描边分栏 -->
          <div class="graph-ledger card">
            <div class="graph-stat">
              <div class="n">{{ graphStats.total }}</div>
              <div class="l">关系总数</div>
            </div>
            <div class="graph-stat">
              <div class="n">{{ graphStats.avgStrength.toFixed(2) }}</div>
              <div class="l">平均强度</div>
            </div>
            <div v-for="row in graphTypeStats" :key="row.type" class="graph-stat">
              <div class="n">{{ row.count }}</div>
              <div class="l">{{ row.label }}</div>
            </div>
          </div>

          <div class="toolbar">
            <div class="chips">
              <button :class="['chip', 'chip-sm', { active: !graphFilterType }]" @click="graphFilterType = ''">
                全部<span class="chip-n">{{ graphStats.total }}</span>
              </button>
              <button
                v-for="(info, rtype) in relationTypeLabels"
                :key="rtype"
                v-show="graphStats.byType[rtype]"
                :class="['chip', 'chip-sm', { active: graphFilterType === rtype }]"
                @click="graphFilterType = rtype"
              >
                <span class="rel-dot" :style="{ background: info.color }"></span>
                {{ info.label }}<span class="chip-n">{{ graphStats.byType[rtype] || 0 }}</span>
              </button>
            </div>
            <span class="spacer"></span>
            <label class="switch-row" title="显示已归档记忆参与的关系">
              <label class="toggle-switch">
                <input type="checkbox" v-model="graphShowArchived" @change="loadGraphData" />
                <span class="toggle-slider"></span>
              </label>
              <span class="switch-text">显示已归档</span>
            </label>
            <button class="btn-primary compact" @click="openCreateRelation">＋ 手动创建</button>
          </div>

          <div class="toolbar">
            <div class="chips">
              <button :class="['chip', 'chip-sm', { active: graphViewMode === 'list' }]" @click="graphViewMode = 'list'">列表视图</button>
              <button :class="['chip', 'chip-sm', { active: graphViewMode === 'graph' }]" @click="graphViewMode = 'graph'">图谱视图</button>
            </div>
            <input v-model="graphSearchQuery" class="graph-search" placeholder="搜索关系两端的记忆内容…" />
            <span class="spacer"></span>
            <span v-if="graphViewMode === 'graph'" class="graph-toolbar-actions">
              <button class="btn-cancel compact" @click="graphCanvasRef?.resetHighlight()">重置高亮</button>
              <button class="btn-cancel compact" @click="graphCanvasRef?.fitView()">适配视图</button>
            </span>
          </div>

          <!-- 图谱视图 -->
          <div v-if="graphViewMode === 'graph'" class="graph-stage card">
            <div class="graph-canvas-area">
              <GraphCanvas
                ref="graphCanvasRef"
                :nodes="graphNodes"
                :edges="graphEdges"
                :loading="isLoading"
                @nodeClick="onGraphNodeClick"
                @nodeDoubleClick="onGraphNodeDoubleClick"
                @edgeClick="onGraphEdgeClick"
              />
            </div>
            <div class="graph-legend">
              <span class="lg"><i class="dot" style="background: var(--ok)"></i>活跃</span>
              <span class="lg"><i class="dot" style="background: var(--info)"></i>核心</span>
              <span class="lg"><i class="dot" style="background: var(--purple)"></i>反思</span>
              <span class="lg"><i class="dot" style="background: var(--text-3)"></i>归档</span>
              <span class="spacer"></span>
              <span>单击高亮邻居 · 双击查看详情 · 点击边编辑强度</span>
            </div>
          </div>

          <!-- 列表视图 -->
          <div v-else-if="pagedGraphRelations.length > 0" class="rel-list">
            <div v-for="rel in pagedGraphRelations" :key="rel.id" class="rel-card">
              <div class="rel-head">
                <span class="rel-type" :style="{ color: relationTypeLabels[rel.relation_type]?.color || 'var(--text-3)' }">
                  <i></i>{{ relationTypeLabels[rel.relation_type]?.label || rel.relation_type }}
                </span>
                <span class="tag">{{ rel.source === 'manual' ? '手动' : '自动' }}</span>
                <span>强度 {{ rel.strength.toFixed(2) }}</span>
                <span class="mono">{{ formatTime(rel.created_at) }}</span>
                <span class="spacer"></span>
                <span class="rel-actions">
                  <button class="icon-btn" title="编辑强度" @click="startEditRelation(rel)">
                    <component :is="actionIcons.edit" :size="14" :stroke-width="1.8" />
                  </button>
                  <button class="icon-btn danger" title="删除关系" @click="confirmDeleteRelation(rel)">
                    <component :is="actionIcons.delete" :size="14" :stroke-width="1.8" />
                  </button>
                </span>
              </div>
              <div class="rel-nodes">
                <span class="rel-node clickable" title="查看记忆详情与关联" @click="viewNodeDetail(rel.source_id)">
                  <span class="rel-tag">源</span>{{ rel.source_preview || rel.source_id.slice(0, 8) }}
                </span>
                <span class="rel-arrow">→</span>
                <span class="rel-node clickable" title="查看记忆详情与关联" @click="viewNodeDetail(rel.target_id)">
                  <span class="rel-tag">目标</span>{{ rel.target_preview || rel.target_id.slice(0, 8) }}
                </span>
              </div>
              <div class="strength"><i :style="{ width: (rel.strength * 100) + '%' }"></i></div>
            </div>
          </div>

          <div v-if="graphTotalPages > 1" class="pagination">
            <span>{{ graphCurrentPage }} / {{ graphTotalPages }} · 共 {{ filteredGraphRelations.length }} 条</span>
            <button class="btn-cancel compact" :disabled="graphCurrentPage <= 1" @click="graphCurrentPage--">上一页</button>
            <button class="btn-cancel compact" :disabled="graphCurrentPage >= graphTotalPages" @click="graphCurrentPage++">下一页</button>
          </div>

          <div v-if="filteredGraphRelations.length === 0" class="empty-state small">
            <div class="face">·︿·</div>
            <p class="title">{{ graphSearchQuery ? `未找到匹配「${graphSearchQuery}」的关系` : '暂无关系数据' }}</p>
            <p class="hint">记忆之间的关系会在写入时自动构建（标签聚类、对话共现、反思驱动），也可手动创建。</p>
          </div>
        </section>

        <!-- ============================================================
             视图 08：设置（规则手册，不套档案卡隐喻）
             ============================================================ -->
        <section v-if="activeNav === 'settings'" class="pane">
          <div class="drawer-band">
            <span class="drawer-no">08</span>
            <span class="drawer-name">记忆设置</span>
            <span class="drawer-sub">同步 / 衰减 / 反思 / 认知 / 数据</span>
            <span class="drawer-count">修改后自动保存</span>
          </div>

          <div class="settings-wrap">
            <!-- 01 人格配置同步 -->
            <div class="set-section">
              <div class="set-head"><span class="set-no">01</span><span class="set-name">人格配置同步</span></div>
              <div class="set-row">
                <div class="set-info">
                  <span class="set-label">自动同步人格配置到核心记忆</span>
                  <span class="set-desc">人格配置变更后自动写入核心记忆层，保持 Agent 身份一致。</span>
                </div>
                <div class="set-control">
                  <label class="toggle-switch">
                    <input type="checkbox" v-model="settingsForm.autoSyncProfile" />
                    <span class="toggle-slider"></span>
                  </label>
                </div>
              </div>
              <div class="set-row">
                <div class="set-info">
                  <span class="set-label">上次同步</span>
                  <span class="set-desc">{{ lastSyncTime || '尚未同步' }}</span>
                </div>
                <div class="set-control"><button class="btn-cancel compact" @click="syncProfile">立即同步</button></div>
              </div>
            </div>

            <!-- 02 衰减规则 -->
            <div class="set-section">
              <div class="set-head"><span class="set-no">02</span><span class="set-name">衰减规则</span></div>
              <div class="set-row">
                <div class="set-info">
                  <span class="set-label">衰减评估频率</span>
                  <span class="set-desc">越久未访问，热度越低；低于阈值后归档。</span>
                </div>
                <div class="set-control">
                  <select v-model="settingsForm.decayFrequency" class="form-select compact">
                    <option value="hourly">每小时</option>
                    <option value="daily">每日</option>
                    <option value="manual">手动</option>
                  </select>
                </div>
              </div>
              <div class="set-row">
                <div class="set-info">
                  <span class="set-label">自动归档</span>
                  <span class="set-desc">热度低于阈值时自动移入归档层，可随时恢复。</span>
                </div>
                <div class="set-control">
                  <label class="toggle-switch">
                    <input type="checkbox" v-model="settingsForm.autoArchive" />
                    <span class="toggle-slider"></span>
                  </label>
                </div>
              </div>
              <div class="set-row">
                <div class="set-info">
                  <span class="set-label">归档热度阈值</span>
                  <span class="set-desc">低于该热度的记忆进入归档层。</span>
                </div>
                <div class="set-control">
                  <input type="range" v-model.number="settingsForm.archiveHeatThreshold" min="0.1" max="0.8" step="0.1" class="range" />
                  <span class="range-val">{{ settingsForm.archiveHeatThreshold.toFixed(1) }}</span>
                </div>
              </div>
              <div class="set-row">
                <div class="set-info">
                  <span class="set-label">手动执行衰减</span>
                  <span class="set-desc">立即按当前规则计算热度并归档。</span>
                </div>
                <div class="set-control"><button class="btn-cancel compact" @click="runDecay">执行衰减</button></div>
              </div>
            </div>

            <!-- 03 反思规则 -->
            <div class="set-section">
              <div class="set-head"><span class="set-no">03</span><span class="set-name">反思规则</span></div>
              <div class="set-row">
                <div class="set-info">
                  <span class="set-label">自动反思</span>
                  <span class="set-desc">积累足够新记忆后自动提炼规律与偏好。</span>
                </div>
                <div class="set-control">
                  <label class="toggle-switch">
                    <input type="checkbox" v-model="settingsForm.autoReflect" />
                    <span class="toggle-slider"></span>
                  </label>
                </div>
              </div>
              <div class="set-row">
                <div class="set-info">
                  <span class="set-label">反思频率</span>
                  <span class="set-desc">自动反思的检查周期。</span>
                </div>
                <div class="set-control">
                  <select v-model="settingsForm.reflectFrequency" class="form-select compact">
                    <option value="daily">每日</option>
                    <option value="weekly">每周</option>
                  </select>
                </div>
              </div>
              <div class="set-row">
                <div class="set-info">
                  <span class="set-label">新增记忆阈值</span>
                  <span class="set-desc">新增 N 条记忆后触发一次反思。</span>
                </div>
                <div class="set-control">
                  <input type="range" v-model.number="settingsForm.reflectThreshold" min="5" max="50" step="5" class="range" />
                  <span class="range-val">{{ settingsForm.reflectThreshold }} 条</span>
                </div>
              </div>
            </div>

            <!-- 04 认知模型 -->
            <div class="set-section">
              <div class="set-head"><span class="set-no">04</span><span class="set-name">认知模型</span></div>
              <div class="set-row">
                <div class="set-info">
                  <span class="set-label">启用认知模型</span>
                  <span class="set-desc">将思考方式注入 system prompt，引导决策、推理与风险意识。</span>
                </div>
                <div class="set-control">
                  <label class="toggle-switch">
                    <input type="checkbox" v-model="settingsForm.cognitiveModelEnabled" />
                    <span class="toggle-slider"></span>
                  </label>
                </div>
              </div>
              <div class="set-row">
                <div class="set-info">
                  <span class="set-label">更新阈值</span>
                  <span class="set-desc">积累 N 条新反思后自动更新认知模型。</span>
                </div>
                <div class="set-control">
                  <input type="range" v-model.number="settingsForm.cognitiveUpdateThreshold" min="1" max="10" step="1" class="range" />
                  <span class="range-val">{{ settingsForm.cognitiveUpdateThreshold }} 条</span>
                </div>
              </div>
              <div class="set-row">
                <div class="set-info">
                  <span class="set-label">每维度最大条目数</span>
                  <span class="set-desc">5 个维度合计上限 = N × 5。</span>
                </div>
                <div class="set-control">
                  <input type="range" v-model.number="settingsForm.cognitiveMaxPerDimension" min="3" max="8" step="1" class="range" />
                  <span class="range-val">{{ settingsForm.cognitiveMaxPerDimension }} 条</span>
                </div>
              </div>
              <div v-if="settingsForm.cognitiveLastUpdateAt" class="set-row">
                <div class="set-info">
                  <span class="set-label">上次更新</span>
                  <span class="set-desc">{{ settingsForm.cognitiveLastUpdateAt }}</span>
                </div>
              </div>
            </div>

            <!-- 05 数据管理 -->
            <div class="set-section">
              <div class="set-head"><span class="set-no">05</span><span class="set-name">数据管理</span></div>
              <div class="set-row">
                <div class="set-info">
                  <span class="set-label">导出记忆数据</span>
                  <span class="set-desc">将核心、活跃、归档、反思与统计导出为 JSON。</span>
                </div>
                <div class="set-control"><button class="btn-cancel compact" @click="exportMemories">导出</button></div>
              </div>
              <div class="set-row">
                <div class="set-info">
                  <span class="set-label">清理过期归档记忆</span>
                  <span class="set-desc">移除已过期且未恢复的归档条目。</span>
                </div>
                <div class="set-control"><button class="btn-cancel compact" @click="runDecay">执行清理</button></div>
              </div>
              <div class="set-row">
                <div class="set-info">
                  <span class="set-label danger">重置所有记忆</span>
                  <span class="set-desc">删除全部记忆数据与关系，不可恢复。</span>
                </div>
                <div class="set-control"><button class="btn-danger compact" @click="resetAllMemories">重置</button></div>
              </div>
            </div>

            <p class="auto-save">设置修改后自动保存 · 300ms 防抖 · 仅作用于本地记忆库</p>
          </div>
        </section>

        <!-- 加载状态：覆盖台面内容，避免闪空 -->
        <div v-if="isLoading" class="loading-overlay">
          <div class="loading-spinner"></div>
        </div>
      </div>

      <!-- ===================== 弹窗层（全局模态语言） ===================== -->

      <!-- 编辑记忆 -->
      <div v-if="showEditModal" class="modal-overlay" @click.self="showEditModal = false">
        <div class="modal-card" ref="showEditModalRef" v-bind="showEditModalAttrs">
          <div class="modal-header"><h3>编辑记忆</h3></div>
          <div v-if="editingMemory?._type === 'core'" class="edit-form">
            <label>键名</label>
            <input v-model="editForm.key" class="form-input" />
            <label>值</label>
            <textarea v-model="editForm.value" class="form-textarea" rows="4"></textarea>
          </div>
          <div v-if="editingMemory?._type === 'active'" class="edit-form">
            <label>内容</label>
            <textarea v-model="editForm.content" class="form-textarea" rows="4"></textarea>
            <label>优先级</label>
            <select v-model="editForm.priority" class="form-select">
              <option :value="5">P5 核心</option>
              <option :value="4">P4 高</option>
              <option :value="3">P3 普通</option>
              <option :value="2">P2 低</option>
              <option :value="1">P1 临时</option>
            </select>
          </div>
          <div class="modal-actions">
            <button @click="showEditModal = false" class="btn-cancel">取消</button>
            <button @click="saveEdit" class="btn-save">保存</button>
          </div>
        </div>
      </div>

      <!-- 编辑认知条目 -->
      <div v-if="cognitiveEditVisible" class="modal-overlay" @click.self="cognitiveEditVisible = false">
        <div class="modal-card" ref="cognitiveEditRef" v-bind="cognitiveEditAttrs">
          <div class="modal-header"><h3>编辑认知条目</h3></div>
          <div class="edit-form">
            <label>维度</label>
            <div class="cog-edit-dim">{{ cognitiveEditItem ? (dimensionLabels[cognitiveEditItem.dimension] || cognitiveEditItem.dimension) : '-' }}</div>
            <label>标题</label>
            <input v-model="cognitiveEditForm.title" class="form-input" maxlength="100" />
            <label>内容</label>
            <textarea v-model="cognitiveEditForm.content" class="form-textarea" rows="4" maxlength="500"></textarea>
            <label>置信度（{{ cognitiveEditForm.confidencePercent }}%）</label>
            <input
              v-model.number="cognitiveEditForm.confidencePercent"
              type="range" min="0" max="100" step="5"
              class="cog-confidence-range"
            />
          </div>
          <div class="modal-actions">
            <button @click="cognitiveEditVisible = false" class="btn-cancel">取消</button>
            <button @click="saveCognitiveEdit" class="btn-save">保存</button>
          </div>
        </div>
      </div>

      <!-- 来源记忆 -->
      <div v-if="showSourceMemories" class="modal-overlay" @click.self="showSourceMemories = false">
        <div class="modal-card modal-lg" ref="showSourceMemoriesRef" v-bind="showSourceMemoriesAttrs">
          <div class="modal-header"><h3>来源记忆 ({{ sourceMemoryIds.length }}条)</h3></div>
          <div class="source-list">
            <div v-for="mem in sourceMemoryDetails" :key="mem.id" class="source-item">
              <span class="source-type">{{ categoryLabels[mem.category] || mem.type || mem.memory_type || '-' }}</span>
              <span class="source-content">{{ mem.content || mem.value || mem.title || '-' }}</span>
            </div>
            <div v-if="sourceMemoryDetails.length === 0" class="empty-state small">
              <p class="title">无法加载来源记忆详情</p>
              <p class="hint">来源记忆可能已被永久删除</p>
            </div>
          </div>
          <div class="modal-actions">
            <button @click="showSourceMemories = false" class="btn-cancel">关闭</button>
          </div>
        </div>
      </div>

      <!-- 节点详情与关联 -->
      <div v-if="nodeDetailVisible" class="modal-overlay" @click.self="nodeDetailVisible = false">
        <div class="modal-card modal-lg" ref="nodeDetailVisibleRef" v-bind="nodeDetailVisibleAttrs">
          <div class="modal-header"><h3>记忆详情与关联</h3></div>
          <div v-if="nodeDetailLoading" class="loading-spinner"></div>
          <template v-else>
            <div v-if="nodeDetailData" class="node-detail-info">
              <div class="detail-row">
                <span class="detail-label">类型:</span>
                <span class="detail-value">{{ nodeDetailData.memory_type || '-' }}</span>
              </div>
              <div class="detail-row">
                <span class="detail-label">分类:</span>
                <span class="detail-value">{{ nodeDetailData.category || nodeDetailData.type || '-' }}</span>
              </div>
              <div class="detail-row" v-if="nodeDetailData.priority">
                <span class="detail-label">优先级:</span>
                <span class="detail-value">P{{ nodeDetailData.priority }}</span>
              </div>
              <div class="detail-row">
                <span class="detail-label">内容:</span>
                <span class="detail-value">{{ nodeDetailData.content || nodeDetailData.value || nodeDetailData.title || '-' }}</span>
              </div>
              <div class="detail-row" v-if="nodeDetailData.tags">
                <span class="detail-label">标签:</span>
                <span class="detail-value">{{ nodeDetailData.tags }}</span>
              </div>
            </div>
            <div v-else class="empty-state small">
              <p class="title">记忆不存在或已永久删除</p>
            </div>

            <div v-if="nodeDetailRelations.length > 0" class="node-relations">
              <h4>关联记忆 ({{ nodeDetailRelations.length }}条)</h4>
              <div
                v-for="rel in nodeDetailRelations"
                :key="rel.id"
                class="node-relation-item clickable"
                @click="viewNodeDetail(rel.related_id)"
                title="点击查看此记忆的关联"
              >
                <span class="relation-type-badge" :style="{ color: relationTypeLabels[rel.relation_type]?.color || 'var(--text-3)' }">
                  <span class="rel-dot" :style="{ background: relationTypeLabels[rel.relation_type]?.color || 'var(--text-3)' }"></span>
                  {{ relationTypeLabels[rel.relation_type]?.label || rel.relation_type }}
                </span>
                <span class="relation-strength">强度 {{ rel.strength.toFixed(2) }}</span>
                <span class="related-preview">{{ rel.related_preview }}</span>
              </div>
            </div>
          </template>
          <div class="modal-actions">
            <button @click="nodeDetailVisible = false" class="btn-cancel">关闭</button>
          </div>
        </div>
      </div>

      <!-- 编辑关系强度 -->
      <div v-if="editRelationVisible" class="modal-overlay" @click.self="editRelationVisible = false">
        <div class="modal-card" ref="editRelationVisibleRef" v-bind="editRelationVisibleAttrs">
          <div class="modal-header"><h3>编辑关系强度</h3></div>
          <div class="edit-relation-info" v-if="editRelationData">
            <p>类型: {{ relationTypeLabels[editRelationData.relation_type]?.label || editRelationData.relation_type }}</p>
            <p>源: {{ editRelationData.source_preview || editRelationData.source_id.slice(0, 8) }}</p>
            <p>目标: {{ editRelationData.target_preview || editRelationData.target_id.slice(0, 8) }}</p>
          </div>
          <div class="form-field">
            <label>强度 (0-1): {{ editRelationStrength.toFixed(2) }}</label>
            <input type="range" v-model.number="editRelationStrength" min="0" max="1" step="0.05" class="strength-slider" />
          </div>
          <div class="modal-actions">
            <button @click="editRelationVisible = false" class="btn-cancel">取消</button>
            <button @click="saveEditRelation" class="btn-save">保存</button>
          </div>
        </div>
      </div>

      <!-- 手动创建关系 -->
      <div v-if="createRelationVisible" class="modal-overlay" @click.self="createRelationVisible = false">
        <div class="modal-card modal-lg" ref="createRelationVisibleRef" v-bind="createRelationVisibleAttrs">
          <div class="modal-header"><h3>手动创建关系</h3></div>

          <div class="form-field">
            <label>关系类型</label>
            <select v-model="createRelationForm.relationType" class="form-select">
              <option v-for="(info, rtype) in relationTypeLabels" :key="rtype" :value="rtype">
                {{ info.label }}
              </option>
            </select>
          </div>

          <div class="form-field">
            <label>强度 (0-1): {{ createRelationForm.strength.toFixed(2) }}</label>
            <input type="range" v-model.number="createRelationForm.strength" min="0" max="1" step="0.05" class="strength-slider" />
          </div>

          <div class="form-field">
            <label>源记忆 {{ createRelationForm.sourceId ? '已选择' : '(未选择)' }}</label>
            <div class="memory-search-row">
              <input
                v-model="memorySearchQuery"
                @keyup.enter="searchMemoryForRelation"
                class="form-input"
                placeholder="输入关键词搜索记忆..."
                :disabled="createRelationForm.sourceId !== ''"
              />
              <button v-if="createRelationForm.sourceId" @click="createRelationForm.sourceId = ''" class="btn-cancel compact">重选</button>
              <button v-else @click="searchMemoryForRelation" class="btn-cancel compact">搜索</button>
            </div>
            <div v-if="!createRelationForm.sourceId && memorySearchResults.length > 0" class="memory-search-results">
              <div
                v-for="mem in memorySearchResults"
                :key="mem.id"
                class="memory-search-item"
                @click="memorySelectTarget = 'source'; selectMemoryForRelation(mem)"
              >
                <span class="mem-type">{{ mem.memory_type }}</span>
                <span class="mem-preview">{{ (mem.content || mem.value || mem.title || '').slice(0, 60) }}</span>
              </div>
            </div>
          </div>

          <div class="form-field">
            <label>目标记忆 {{ createRelationForm.targetId ? '已选择' : '(未选择)' }}</label>
            <div class="memory-search-row">
              <input
                v-model="memorySearchQuery"
                @keyup.enter="searchMemoryForRelation"
                class="form-input"
                placeholder="输入关键词搜索记忆..."
                :disabled="createRelationForm.targetId !== ''"
              />
              <button v-if="createRelationForm.targetId" @click="createRelationForm.targetId = ''" class="btn-cancel compact">重选</button>
              <button v-else @click="searchMemoryForRelation" class="btn-cancel compact">搜索</button>
            </div>
            <div v-if="!createRelationForm.targetId && memorySearchResults.length > 0" class="memory-search-results">
              <div
                v-for="mem in memorySearchResults"
                :key="mem.id"
                class="memory-search-item"
                @click="memorySelectTarget = 'target'; selectMemoryForRelation(mem)"
              >
                <span class="mem-type">{{ mem.memory_type }}</span>
                <span class="mem-preview">{{ (mem.content || mem.value || mem.title || '').slice(0, 60) }}</span>
              </div>
            </div>
          </div>

          <div class="modal-actions">
            <button @click="createRelationVisible = false" class="btn-cancel">取消</button>
            <button @click="confirmCreateRelation" class="btn-save">创建</button>
          </div>
        </div>
      </div>
    </main>

    <!-- 确认对话框（Teleport 到 body，避免 Electron 焦点控制问题） -->
    <Teleport to="body">
      <div v-if="confirmVisible" class="modal-overlay" @click.self="onConfirmCancel">
        <div class="modal-card modal-sm" ref="confirmVisibleRef" v-bind="confirmVisibleAttrs">
          <div class="modal-header"><h3>{{ confirmTitle }}</h3></div>
          <p class="modal-body">{{ confirmMessage }}</p>
          <div class="modal-actions">
            <button class="btn-cancel" @click="onConfirmCancel">取消</button>
            <button :class="confirmDanger ? 'btn-danger' : 'btn-save'" @click="onConfirmOk">确定</button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- 消息提示对话框（替代原生 alert，避免 Electron 焦点控制问题） -->
    <Teleport to="body">
      <div v-if="messageVisible" class="modal-overlay" @click.self="onMessageClose">
        <div class="modal-card modal-sm" ref="messageVisibleRef" v-bind="messageVisibleAttrs">
          <div class="modal-header"><h3>{{ messageTitle }}</h3></div>
          <p class="modal-body">{{ messageText }}</p>
          <div class="modal-actions">
            <button class="btn-save" @click="onMessageOk">知道了</button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
/* ============================================================
   长期记忆 · 档案室（Memory Archive）
   ------------------------------------------------------------
   隐喻：分层档案柜。核心 / 活跃 / 归档 / 反思 不是四个并列功能，
   而是同一条记忆生命周期的四层抽屉，所以左侧是「柜屉索引」（01–08）。
   签名视觉：概览的馆藏分层条（四层按真实条数占宽）。
   材质纪律：层级靠 1px 描边，状态用印章，热度用 5 格信号条，
   优先级用印刷块；不铺彩色胶囊、不加渐变与拟真投影。
   ============================================================ */

.memory-view {
  display: flex;
  height: 100%;
  /* 顶部 38px 为 TitleBar（浮层）让位；左右留白由 App main-content 统一提供 */
  padding-top: 38px;
  overflow: hidden;
  background: var(--bg);
  color: var(--text);
  font-family: var(--sans);
}

.mono {
  font-family: var(--mono);
  font-variant-numeric: tabular-nums;
}

.spacer {
  flex: 1;
}

/* ============ 左柜屉 ============ */
.cabinet {
  width: 208px;
  flex: none;
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding: 16px 14px 12px;
  border-right: 1px solid var(--border-soft);
  overflow-y: auto;
  scrollbar-gutter: stable;
}

.cab-brand {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 2px 4px 16px;
}

.cab-brand-text {
  min-width: 0;
}

.cab-brand .bm {
  display: block;
  font-family: var(--mono);
  font-size: 10px;
  font-weight: 500;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--text-3);
}

.cab-brand .bt {
  font-size: 14px;
  font-weight: 600;
  letter-spacing: -0.01em;
  line-height: 1.3;
}

.cab-brand .bs {
  display: block;
  margin-top: 2px;
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text-3);
  white-space: nowrap;
}

.cab-nav {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.nav-label {
  padding: 10px 8px 4px;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--text-3);
}

.nav-item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 32px;
  padding: 0 8px;
  border: none;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--text-2);
  font-size: 12.5px;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  transition: background 0.12s, color 0.12s;
}

.nav-item:hover {
  background: var(--hover);
  color: var(--text);
}

.nav-item.active {
  background: var(--panel);
  color: var(--text);
  font-weight: 500;
  box-shadow: var(--shadow-1);
}

/* 选中态左侧 3px 强调竖条（与外壳导航同语言） */
.nav-item.active::before {
  content: '';
  position: absolute;
  left: -8px;
  top: 50%;
  transform: translateY(-50%);
  width: 3px;
  height: 16px;
  border-radius: 0 3px 3px 0;
  background: var(--accent);
}

.nav-ico {
  flex: none;
  color: var(--text-3);
}

.nav-item.active .nav-ico {
  color: var(--text-2);
}

.nav-txt {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
}

.cab-foot {
  margin-top: auto;
  padding-top: 10px;
  border-top: 1px solid var(--border-soft);
}

.cab-status {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 8px;
  padding: 7px 8px;
  border: 1px dashed var(--border-soft);
  border-radius: var(--r-sm);
  font-size: 10px;
  color: var(--text-3);
  white-space: nowrap;
}

.dot {
  width: 5px;
  height: 5px;
  flex: none;
  border-radius: 50%;
  background: var(--text-3);
}

.dot.ok {
  background: var(--ok);
}

/* ============ 右台面 ============ */
.desk {
  position: relative;
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding-left: 24px;
}

.desk-head {
  flex: none;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 20px;
  padding: 18px 2px 14px 0;
}

.head-main {
  min-width: 0;
}

.brand-label {
  display: block;
  font-family: var(--mono);
  font-size: 10px;
  font-weight: 500;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--text-3);
  margin-bottom: 5px;
}

.desk-head h2 {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  letter-spacing: -0.01em;
  line-height: 1.2;
}

.page-sub {
  margin-top: 3px;
  font-size: 12px;
  color: var(--text-2);
}

.head-side {
  display: flex;
  align-items: center;
  gap: 10px;
  padding-top: 4px;
  flex: none;
}

.head-status {
  display: flex;
  align-items: center;
  gap: 6px;
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text-3);
  white-space: nowrap;
}

.search-box {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 260px;
  height: 32px;
  padding: 0 9px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--panel);
  color: var(--text-3);
  transition: border-color 0.15s;
}

.search-box:hover {
  border-color: color-mix(in srgb, var(--text) 14%, var(--border));
}

.search-box:focus-within {
  border-color: var(--accent);
}

.search-input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: 0;
  background: transparent;
  font-size: 12px;
  font-family: inherit;
  color: var(--text);
}

.search-input::placeholder {
  color: var(--text-3);
}

.search-clear {
  border: 0;
  background: transparent;
  color: var(--text-3);
  font-size: 14px;
  line-height: 1;
  padding: 0 2px;
  cursor: pointer;
}

.search-clear:hover {
  color: var(--text);
}

/* 台面内容：唯一滚动容器，滚动条常驻避免列宽跳动 */
.desk-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  scrollbar-gutter: stable;
  padding: 0 2px 24px 0;
}

/* ============ 搜索结果（临时覆盖层） ============ */
.search-results {
  margin-bottom: 14px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  background: var(--panel);
}

.results-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-bottom: 6px;
  border-bottom: 1px dashed var(--border-soft);
}

.results-title {
  font-size: 11px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--text-3);
}

.results-title .mono {
  color: var(--text);
}

.result-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 0;
  border-bottom: 1px dashed var(--border-soft);
}

.result-row:last-child {
  border-bottom: 0;
}

.result-text {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  color: var(--text-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.result-time {
  font-size: 10px;
  color: var(--text-3);
  white-space: nowrap;
}

/* ============ 抽屉标题带（虚线底边 = 档案柜横格） ============ */
.drawer-band {
  display: flex;
  align-items: baseline;
  gap: 10px;
  padding: 10px 0 9px;
  border-bottom: 1px dashed var(--border);
  margin-bottom: 14px;
}

.drawer-no {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.1em;
  color: var(--text-3);
}

.drawer-name {
  font-size: 15px;
  font-weight: 600;
  letter-spacing: -0.01em;
}

.drawer-sub {
  font-size: 11px;
  color: var(--text-2);
}

.drawer-count {
  margin-left: auto;
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-3);
  white-space: nowrap;
}

/* ============ 工具行 / chip 计数 / 卡片头 ============ */
.toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}

.chips {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

/* 筛选分段控件：复用全局 .mode-toggle，尺寸对齐设置页人格配置的筛选栏
   （不拉伸、5px 11px 内边距、12px 字号），条数直接内联在按钮文字里 */
.mem-filter {
  flex: none;
  max-width: 100%;
  /* 窄窗时允许换行，避免 5 个保留期选项溢出容器 */
  flex-wrap: wrap;
}

.mem-filter button {
  flex: none;
  padding: 5px 11px;
  font-size: 12px;
  white-space: nowrap;
}

.chip-n {
  margin-left: 5px;
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text-3);
}

.chip.active .chip-n {
  color: var(--accent);
}

.card-note {
  font-size: 10.5px;
  color: var(--text-3);
}

.card-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 8px;
}

.card-title {
  font-size: 13px;
  font-weight: 600;
}

.mono-label {
  margin-right: 6px;
  font-family: var(--mono);
  font-size: 10px;
  font-weight: 500;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--text-3);
}

/* ============ 印章 / 标签（状态不铺彩色胶囊） ============ */
.stamp {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 17px;
  padding: 0 5px;
  border: 1px solid currentColor;
  border-radius: 3px;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.05em;
  white-space: nowrap;
  flex: none;
}

.stamp i {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: currentColor;
}

.stamp.ok {
  color: var(--ok);
}

.stamp.warn {
  color: var(--warn);
}

.stamp.danger {
  color: var(--danger);
}

.stamp.info {
  color: var(--info);
}

.stamp.mute {
  color: var(--text-3);
  border-style: dashed;
}

.tag {
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 6px;
  border-radius: 3px;
  background: var(--chip-bg);
  color: var(--text-3);
  font-size: 10px;
  letter-spacing: 0.02em;
  white-space: nowrap;
  flex: none;
}

/* 紧凑按钮：压低全局 btn 系列高度（工具栏 / 行内） */
.btn-primary.compact,
.btn-cancel.compact,
.btn-danger.compact {
  height: 26px;
  padding: 0 10px;
  font-size: 11.5px;
}

.btn-cancel:disabled,
.btn-primary:disabled,
.btn-danger:disabled {
  opacity: 0.38;
  cursor: not-allowed;
}

.icon-btn.ok:hover {
  color: var(--ok);
}

.icon-btn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}

/* ============ 概览：馆藏分层 ============ */
.holdings {
  padding: 14px 16px;
}

.holdings-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
}

.holdings-label {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--text-3);
}

.holdings-title {
  margin-top: 3px;
  font-size: 14px;
  font-weight: 600;
}

.holdings-total {
  text-align: right;
}

.holdings-total .num {
  font-family: var(--mono);
  font-variant-numeric: tabular-nums;
  font-size: 24px;
  font-weight: 600;
  letter-spacing: -0.03em;
  line-height: 1;
}

.holdings-total .lbl {
  margin-left: 4px;
  font-size: 10.5px;
  color: var(--text-3);
}

.strata-track {
  display: flex;
  gap: 2px;
  height: 14px;
  margin: 14px 0 10px;
}

.strata-track i {
  display: block;
  min-width: 3px;
  border-radius: 2px;
}

.s-core {
  background: var(--text-2);
}

.s-active {
  background: var(--ok);
}

.s-archive {
  background: var(--text-3);
}

.s-reflect {
  background: var(--warn);
}

.strata-legend {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 10px;
}

.legend-item {
  display: flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
  padding-left: 10px;
  border-left: 1px solid var(--border-soft);
}

.legend-item:first-child {
  padding-left: 0;
  border-left: 0;
}

.legend-swatch {
  width: 8px;
  height: 8px;
  flex: none;
  border-radius: 2px;
}

.legend-name {
  font-size: 11px;
  color: var(--text-2);
  white-space: nowrap;
}

.legend-num {
  margin-left: auto;
  font-family: var(--mono);
  font-size: 11px;
  color: var(--text);
}

.legend-pct {
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text-3);
}

/* ============ 概览：入藏曲线 ============ */
.chart-card {
  margin-top: 16px;
  padding: 14px 16px 8px;
}

.trend-chart {
  display: block;
  width: 100%;
  height: 168px;
}

/* ============ 概览：分布 ============ */
.split {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
  margin-top: 16px;
}

.dist-card {
  padding: 14px 16px;
}

.dist-row {
  display: grid;
  grid-template-columns: 54px 1fr 62px;
  align-items: center;
  gap: 10px;
  padding: 6px 0;
}

.dist-name {
  font-size: 11.5px;
  color: var(--text-2);
}

.dist-track {
  display: flex;
  gap: 2px;
  height: 6px;
}

.dist-track i {
  flex: 1;
  border-radius: 1px;
  background: var(--border-soft);
}

.dist-track i.on {
  background: var(--text-3);
}

.dist-val {
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-3);
  text-align: right;
  white-space: nowrap;
}

.dist-val b {
  color: var(--text);
  font-weight: 600;
}

.dist-empty {
  padding: 16px 0;
  font-size: 11.5px;
  color: var(--text-3);
}

.prio-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 0;
}

.prio-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  width: 76px;
  flex: none;
  font-size: 11px;
  color: var(--text-2);
}

.prio-label i {
  width: 6px;
  height: 6px;
  border-radius: 1px;
  background: currentColor;
}

.prio-track {
  flex: 1;
  display: flex;
  gap: 2px;
  height: 6px;
}

.prio-track i {
  flex: 1;
  border-radius: 1px;
  background: var(--border-soft);
}

.prio-track i.on {
  background: currentColor;
}

.prio-val {
  width: 30px;
  flex: none;
  text-align: right;
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-2);
}

/* 优先级印刷块配色：P5 危险 / P4-P3 琥珀 / P2 成功 / P1 中性 */
.p5 {
  color: var(--danger);
}

.p4 {
  color: var(--warn);
}

.p2 {
  color: var(--ok);
}

.p1 {
  color: var(--text-3);
}

/* ============ 概览：历史写入分布 ============ */
.wh-card {
  margin-top: 16px;
  padding: 14px 16px 12px;
}

/* 时间窗分段控件：与分布卡同一行的轻量切换，不抢视觉主角 */
.wh-tabs {
  display: flex;
  gap: 2px;
  padding: 2px;
  border-radius: var(--r-sm);
  background: var(--chip-bg);
}

.wh-tabs button {
  height: 22px;
  padding: 0 10px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--text-3);
  font-family: inherit;
  font-size: 11px;
  cursor: pointer;
  transition: background 0.12s, color 0.12s;
}

.wh-tabs button:hover {
  color: var(--text-2);
}

.wh-tabs button.active {
  background: var(--panel);
  color: var(--text);
  font-weight: 500;
  box-shadow: var(--shadow-1);
}

/* 汇总指标：窗口写入 / 当前存量 / 低等级占比 */
.wh-kpis {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  margin: 10px 0 6px;
  padding: 8px 0;
  border-top: 1px dashed var(--border-soft);
  border-bottom: 1px dashed var(--border-soft);
}

.wh-kpi {
  padding-left: 12px;
  border-left: 1px solid var(--border-soft);
}

.wh-kpi:first-child {
  padding-left: 0;
  border-left: 0;
}

.wh-kpi .k {
  display: block;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--text-3);
}

.wh-kpi .v {
  font-size: 18px;
  font-weight: 600;
  letter-spacing: -0.02em;
}

.wh-kpi .v.danger {
  color: var(--danger);
}

.wh-kpi .v.ok {
  color: var(--ok);
}

.wh-kpi .u {
  margin-left: 3px;
  font-size: 10px;
  color: var(--text-3);
}

.wh-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 2px;
  font-size: 10.5px;
  color: var(--text-3);
}

.wh-legend {
  flex: none;
}

.wh-legend em {
  font-style: normal;
  color: var(--text-2);
}

/* 对照行：等级标签 + 写入轨 + 写入数 + 存量轨 + 存量数 */
.wh-row {
  display: grid;
  grid-template-columns: 74px 1fr 34px 1fr 34px;
  align-items: center;
  gap: 8px;
  padding: 5px 6px;
  margin: 0 -6px;
  border-radius: 4px;
  transition: background 0.12s;
}

.wh-row:hover {
  background: var(--hover);
}

.wh-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--text-2);
}

.wh-label i {
  width: 6px;
  height: 6px;
  border-radius: 1px;
  background: currentColor;
}

.wh-track {
  display: flex;
  gap: 2px;
  height: 6px;
}

.wh-track i {
  flex: 1;
  border-radius: 1px;
  background: var(--border-soft);
  transition: background 0.2s;
}

/* 写入轨用中性灰，让存量轨的等级色成为视觉主角 */
.wh-track.write i.on {
  background: var(--text-3);
}

.wh-track.stock i.on {
  background: currentColor;
}

.wh-num {
  font-family: var(--mono);
  font-variant-numeric: tabular-nums;
  font-size: 11px;
  color: var(--text-2);
  text-align: right;
}

.wh-num.stock {
  color: var(--text);
  font-weight: 600;
}

.wh-num.zero {
  color: var(--text-3);
  font-weight: 400;
}

/* 低等级缺失提示：把「分级未生效」显性化，避免再被误读为正常分布 */
.wh-alert {
  display: flex;
  align-items: stretch;
  gap: 8px;
  margin-top: 10px;
  padding: 8px 10px;
  border: 1px dashed var(--border);
  border-radius: var(--r-sm);
  background: var(--panel-2);
  font-size: 11px;
  line-height: 1.55;
  color: var(--text-2);
}

.wh-alert .mark {
  flex: none;
  width: 3px;
  border-radius: 2px;
  background: var(--danger);
}

.wh-foot {
  margin-top: 9px;
  font-size: 10.5px;
  line-height: 1.65;
  color: var(--text-3);
}

/* ============ 概览：最近入藏 ============ */
.recent-card {
  margin-top: 16px;
  padding: 14px 0 4px;
}

.recent-card .card-head {
  padding: 0 16px;
  margin-bottom: 6px;
}

.recent-row {
  display: grid;
  grid-template-columns: 38px 1fr auto;
  align-items: center;
  gap: 10px;
  padding: 9px 16px;
  border-top: 1px dashed var(--border-soft);
}

.recent-row:first-of-type {
  border-top: 0;
}

.recent-prio {
  font-family: var(--mono);
  font-size: 10px;
  font-weight: 600;
  color: var(--text-3);
}

.recent-text {
  min-width: 0;
  font-size: 12px;
  color: var(--text-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.recent-meta {
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text-3);
  white-space: nowrap;
}

/* ============ 核心记忆：常驻档案条目 ============ */
.core-group {
  margin-bottom: 16px;
}

.group-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 0 8px;
}

.group-no {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.1em;
  color: var(--text-3);
}

.group-name {
  font-size: 12.5px;
  font-weight: 600;
}

.group-count {
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text-3);
}

.group-line {
  flex: 1;
  height: 1px;
  background: var(--border-soft);
}

.group-empty {
  padding: 8px 13px;
  font-size: 11.5px;
  color: var(--text-3);
  border: 1px dashed var(--border-soft);
  border-radius: var(--r-md);
}

.core-row {
  display: grid;
  grid-template-columns: 132px 1fr auto auto;
  gap: 12px;
  align-items: start;
  padding: 11px 13px;
  margin-bottom: 6px;
  border: 1px solid var(--border-soft);
  border-radius: var(--r-md);
  background: var(--panel);
  transition: border-color 0.12s;
}

.core-row:hover {
  border-color: var(--text-3);
}

.core-key {
  padding-top: 2px;
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-2);
  word-break: break-all;
}

.core-value {
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--text);
  white-space: pre-wrap;
  word-break: break-word;
}

.core-src {
  margin-top: 3px;
  font-size: 10px;
  color: var(--text-3);
}

.core-state {
  padding-top: 2px;
}

.core-actions {
  display: flex;
  align-items: center;
  gap: 2px;
}

/* 新增核心记忆表单 */
.add-form {
  padding: 14px;
  margin-bottom: 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.add-form-grid {
  display: grid;
  grid-template-columns: 160px 1fr;
  gap: 10px;
}

.add-form .form-select,
.add-form .form-input {
  width: 100%;
}

.add-form-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

/* ============ 活跃记忆：条目 + 信号条 ============ */
.mem-card {
  padding: 11px 13px;
  margin-bottom: 7px;
  border: 1px solid var(--border-soft);
  border-radius: var(--r-md);
  background: var(--panel);
  transition: border-color 0.12s;
}

.mem-card:hover {
  border-color: var(--text-3);
}

.mem-top {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}

.prio {
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  padding-top: 2px;
}

.prio-code {
  font-family: var(--mono);
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.03em;
}

/* 优先级信号条：5 格，格高递增（印刷块，不做胶囊） */
.sig {
  display: flex;
  align-items: flex-end;
  gap: 1px;
  height: 9px;
}

.sig i {
  width: 3px;
  border-radius: 1px;
  background: var(--border);
}

.sig i:nth-child(1) {
  height: 3px;
}

.sig i:nth-child(2) {
  height: 4.5px;
}

.sig i:nth-child(3) {
  height: 6px;
}

.sig i:nth-child(4) {
  height: 7.5px;
}

.sig i:nth-child(5) {
  height: 9px;
}

.sig i.on {
  background: currentColor;
}

.mem-text {
  flex: 1;
  min-width: 0;
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--text);
  word-break: break-word;
}

.mem-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  flex: none;
}

.mem-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 10px;
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px dashed var(--border-soft);
  font-size: 10px;
  color: var(--text-3);
}

.mem-meta .grp {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.mem-meta .mono {
  font-size: 10px;
}

.mem-tags {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}

/* 热度信号条：5 格，低于 0.5 转琥珀 */
.heat {
  display: inline-flex;
  align-items: flex-end;
  gap: 1px;
  height: 10px;
}

.heat i {
  width: 2.5px;
  border-radius: 1px;
  background: var(--border);
}

.heat i:nth-child(1) {
  height: 3px;
}

.heat i:nth-child(2) {
  height: 4.5px;
}

.heat i:nth-child(3) {
  height: 6px;
}

.heat i:nth-child(4) {
  height: 8px;
}

.heat i:nth-child(5) {
  height: 10px;
}

.heat i.on {
  background: var(--ok);
}

.heat.low i.on {
  background: var(--warn);
}

/* ============ 归档记忆：冷存条目 ============ */
.arc-card {
  padding: 11px 13px;
  margin-bottom: 7px;
  border: 1px solid var(--border-soft);
  border-radius: var(--r-md);
  background: var(--panel-2);
}

.arc-text {
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--text-2);
}

.arc-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 10px;
  margin-top: 7px;
  padding-top: 7px;
  border-top: 1px dashed var(--border-soft);
  font-size: 10px;
  color: var(--text-3);
}

.arc-meta .danger {
  color: var(--danger);
}

.arc-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  margin-left: auto;
}

/* ============ 反思记忆：观察札记 ============ */
.refl-card {
  padding: 12px 14px;
  margin-bottom: 8px;
  border: 1px solid var(--border-soft);
  border-left: 2px solid var(--warn);
  border-radius: var(--r-md);
  background: var(--panel);
}

.refl-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.refl-title {
  margin-top: 6px;
  font-size: 13.5px;
  font-weight: 600;
}

.refl-body {
  margin-top: 4px;
  font-size: 12px;
  line-height: 1.65;
  color: var(--text-2);
  white-space: pre-wrap;
}

.refl-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 10px;
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px dashed var(--border-soft);
  font-size: 10px;
  color: var(--text-3);
}

.conf {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.conf-track {
  display: flex;
  gap: 2px;
}

.conf-track i {
  width: 3px;
  height: 8px;
  border-radius: 1px;
  background: var(--border);
}

.conf-track i.on {
  background: var(--warn);
}

.conf-num {
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text-2);
}

/* ============ 认知模型：思考手册 ============ */
.cognitive-disabled {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  padding: 12px 14px;
  border: 1px dashed var(--border);
  border-radius: var(--r-md);
  background: var(--panel-2);
}

.cognitive-disabled p {
  margin: 0;
  flex: 1;
  min-width: 240px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-2);
}

.cog-summary {
  padding: 14px 16px;
}

.cog-summary .label {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--text-3);
}

.cog-summary p {
  margin-top: 8px;
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--text-2);
}

.cog-stats {
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  margin-top: 14px;
  overflow: hidden;
}

.cog-stat {
  padding: 10px 12px;
  border-left: 1px solid var(--border-soft);
}

.cog-stat:first-child {
  border-left: 0;
}

.cog-stat .n {
  font-family: var(--mono);
  font-variant-numeric: tabular-nums;
  font-size: 17px;
  font-weight: 600;
  line-height: 1.1;
}

.cog-stat .l {
  margin-top: 2px;
  font-size: 10px;
  color: var(--text-3);
}

.dim-group {
  margin-top: 16px;
}

.dim-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 6px 0 8px;
  margin-bottom: 8px;
  border-bottom: 1px dashed var(--border-soft);
}

.dim-no {
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text-3);
  letter-spacing: 0.1em;
}

.dim-name {
  font-size: 12.5px;
  font-weight: 600;
}

.dim-count {
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text-3);
}

.rule {
  display: grid;
  grid-template-columns: 28px 1fr auto;
  gap: 10px;
  align-items: start;
  padding: 10px 12px;
  margin-bottom: 6px;
  border: 1px solid var(--border-soft);
  border-radius: var(--r-md);
  background: var(--panel);
}

/* 冻结条：虚线 + 中性底（状态可见但不抢视线） */
.rule.frozen {
  background: var(--neutral-soft);
  border-style: dashed;
}

.rule-no {
  padding-top: 1px;
  font-family: var(--mono);
  font-size: 11px;
  color: var(--text-3);
}

.rule-title {
  font-size: 12.5px;
  font-weight: 600;
}

.rule-body {
  margin-top: 3px;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--text-2);
}

.rule-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 6px;
  font-size: 10px;
  color: var(--text-3);
}

.rule-actions {
  display: flex;
  align-items: center;
  gap: 2px;
}

/* ============ 关系图谱 ============ */
.graph-ledger {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(104px, 1fr));
  overflow: hidden;
  /* 台账与下方筛选栏之间留出卡片间距（与 .toolbar 的下间距 12 对齐） */
  margin-bottom: 12px;
}

.graph-stat {
  padding: 10px 12px;
  border-left: 1px solid var(--border-soft);
}

.graph-stat:first-child {
  border-left: 0;
}

.graph-stat .n {
  font-family: var(--mono);
  font-variant-numeric: tabular-nums;
  font-size: 17px;
  font-weight: 600;
  line-height: 1.1;
}

.graph-stat .l {
  margin-top: 2px;
  font-size: 10px;
  color: var(--text-3);
  white-space: nowrap;
}

.graph-search {
  height: 28px;
  padding: 0 9px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--panel);
  color: var(--text);
  font-size: 11.5px;
  font-family: inherit;
  width: 220px;
  transition: border-color 0.15s;
}

.graph-search:focus {
  outline: none;
  border-color: var(--accent);
}

.graph-search::placeholder {
  color: var(--text-3);
}

.switch-row {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.switch-text {
  font-size: 11px;
  color: var(--text-3);
  white-space: nowrap;
}

.graph-toolbar-actions {
  display: flex;
  gap: 6px;
}

.graph-stage {
  padding: 10px 12px 8px;
}

.graph-canvas-area {
  height: 520px;
}

.graph-legend {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 14px;
  padding-top: 8px;
  border-top: 1px dashed var(--border-soft);
  font-size: 10px;
  color: var(--text-3);
}

.graph-legend .lg {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.graph-legend .dot {
  width: 6px;
  height: 6px;
}

.rel-list {
  margin-top: 4px;
}

.rel-card {
  padding: 10px 12px;
  margin-bottom: 7px;
  border: 1px solid var(--border-soft);
  border-radius: var(--r-md);
  background: var(--panel);
}

.rel-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 9px;
  font-size: 10px;
  color: var(--text-3);
}

.rel-type {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 10.5px;
}

.rel-type i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}

.rel-dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex: none;
}

.rel-actions {
  display: flex;
  align-items: center;
  gap: 2px;
}

.rel-nodes {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-top: 6px;
}

.rel-node {
  flex: 1;
  min-width: 0;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--text-2);
  word-break: break-word;
}

.rel-node.clickable {
  cursor: pointer;
  border-radius: var(--r-sm);
  transition: color 0.12s;
}

.rel-node.clickable:hover {
  color: var(--text);
  text-decoration: underline;
  text-underline-offset: 3px;
}

.rel-tag {
  margin-right: 5px;
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text-3);
}

.rel-arrow {
  flex: none;
  padding-top: 1px;
  font-size: 11px;
  color: var(--text-3);
}

.strength {
  height: 4px;
  margin-top: 8px;
  border-radius: 2px;
  background: var(--border-soft);
  overflow: hidden;
}

.strength i {
  display: block;
  height: 100%;
  border-radius: 2px;
  background: var(--text-3);
}

/* ============ 设置 ============ */
.settings-wrap {
  max-width: 960px;
}

.set-section {
  padding: 4px 0 14px;
  border-bottom: 1px solid var(--border-soft);
}

.set-section:last-child {
  border-bottom: 0;
}

.set-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 8px 0 6px;
}

.set-no {
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text-3);
  letter-spacing: 0.1em;
}

.set-name {
  font-size: 13px;
  font-weight: 600;
}

.set-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 9px 0;
  border-top: 1px dashed var(--border-soft);
}

.set-info {
  min-width: 0;
}

.set-label {
  display: block;
  font-size: 12px;
  color: var(--text);
}

.set-desc {
  display: block;
  margin-top: 2px;
  font-size: 10.5px;
  line-height: 1.5;
  color: var(--text-3);
}

.set-label.danger {
  color: var(--danger);
}

.set-control {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
}

.form-select.compact {
  width: auto;
  min-width: 96px;
  height: 28px;
  padding: 0 8px;
  font-size: 11.5px;
}

.range {
  width: 150px;
  height: 6px;
  -webkit-appearance: none;
  appearance: none;
  background: var(--track-off);
  border-radius: 99px;
  outline: none;
}

.range::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: var(--accent);
  cursor: pointer;
}

.range-val {
  min-width: 40px;
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-2);
  text-align: right;
}

.auto-save {
  margin-top: 10px;
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text-3);
}

/* 开关：32×18，滑块 14px，开启 = 强调色（与全局开关同规格） */
.toggle-switch {
  position: relative;
  display: inline-block;
  width: 32px;
  height: 18px;
  cursor: pointer;
  flex: none;
}

.toggle-switch input {
  opacity: 0;
  width: 0;
  height: 0;
}

.toggle-slider {
  position: absolute;
  inset: 0;
  background: var(--track-off);
  border-radius: 99px;
  transition: background 0.15s;
}

.toggle-slider::before {
  content: '';
  position: absolute;
  width: 14px;
  height: 14px;
  left: 2px;
  top: 2px;
  background: #fff; /* 既定例外：开关滑块两套主题下都保持纯白 */
  border-radius: 50%;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.15);
  transition: transform 0.15s;
}

.toggle-switch input:checked + .toggle-slider {
  background: var(--accent);
}

.toggle-switch input:checked + .toggle-slider::before {
  transform: translateX(14px);
}

/* ============ 分页 ============ */
.pagination {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 0 4px;
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-3);
}

/* ============ 空态 ============ */
.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 72px 24px;
  text-align: center;
}

.empty .icon-plate {
  width: 56px;
  height: 56px;
  border-radius: var(--r-lg);
}

.empty h3 {
  margin-top: 14px;
  font-size: 15px;
  font-weight: 600;
}

.empty p {
  margin-top: 5px;
  max-width: 380px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-3);
}

.empty-state.small {
  padding: 24px 0;
}

/* ============ 弹窗内排版（底座由全局 modal-* 接管） ============ */
.edit-form {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-bottom: 16px;
}

.edit-form label {
  font-size: var(--fs-sm);
  color: var(--text-2);
}

/* 认知条目编辑：维度为只读展示，置信度用滑杆调整 */
.cog-edit-dim {
  font-size: var(--fs-sm);
  color: var(--text-3);
  padding-bottom: 2px;
}

.cog-confidence-range {
  width: 100%;
  accent-color: var(--accent);
}

.source-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 16px;
}

.source-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  background: var(--bg);
  border: 1px solid var(--border-soft);
  border-radius: var(--r-sm);
  font-size: var(--fs-sm);
}

.source-type {
  color: var(--text-2);
  min-width: 40px;
}

.source-content {
  flex: 1;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.node-detail-info {
  margin-bottom: 16px;
}

.node-detail-info .detail-row {
  display: flex;
  gap: 8px;
  padding: 6px 0;
  border-bottom: 1px solid var(--border-soft);
  font-size: var(--fs-base);
}

.node-detail-info .detail-label {
  flex-shrink: 0;
  min-width: 60px;
  color: var(--text-3);
  font-weight: 500;
}

.node-detail-info .detail-value {
  color: var(--text);
  word-break: break-word;
  flex: 1;
}

.node-relations {
  margin-top: 16px;
  border-top: 1px solid var(--border-soft);
  padding-top: 12px;
}

.node-relations h4 {
  margin: 0 0 10px;
  font-size: var(--fs-md);
  font-weight: 500;
  color: var(--text);
}

.node-relation-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  margin-bottom: 6px;
  border: 1px solid var(--border-soft);
  border-radius: var(--r-sm);
  font-size: var(--fs-base);
  transition: border-color 0.12s, background 0.12s;
}

.node-relation-item.clickable {
  cursor: pointer;
}

.node-relation-item.clickable:hover {
  background: var(--hover);
  border-color: var(--accent);
}

.node-relation-item .relation-type-badge {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--fs-sm);
  font-weight: 500;
  flex: none;
}

.node-relation-item .relation-strength {
  font-size: var(--fs-xs);
  font-family: var(--mono);
  color: var(--text-2);
  flex: none;
}

.node-relation-item .related-preview {
  color: var(--text-3);
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.edit-relation-info {
  margin-bottom: 16px;
  padding: 10px;
  background: var(--bg);
  border-radius: var(--r-sm);
}

.edit-relation-info p {
  margin: 4px 0;
  font-size: var(--fs-base);
  color: var(--text-2);
}

.strength-slider {
  width: 100%;
  height: 6px;
  -webkit-appearance: none;
  appearance: none;
  background: var(--track-off);
  border-radius: 99px;
  outline: none;
}

.strength-slider::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--accent);
  cursor: pointer;
}

.memory-search-row {
  display: flex;
  gap: 8px;
}

.memory-search-row .form-input {
  flex: 1;
}

.memory-search-results {
  margin-top: 6px;
  max-height: 200px;
  overflow-y: auto;
  border: 1px solid var(--border-soft);
  border-radius: var(--r-sm);
}

.memory-search-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  cursor: pointer;
  font-size: var(--fs-base);
  border-bottom: 1px solid var(--border-soft);
  transition: background 0.12s;
}

.memory-search-item:last-child {
  border-bottom: none;
}

.memory-search-item:hover {
  background: var(--hover);
}

.memory-search-item .mem-type {
  flex-shrink: 0;
  padding: 2px 6px;
  border-radius: var(--r-sm);
  background: var(--neutral-soft);
  color: var(--text-3);
  font-size: var(--fs-sm);
}

.memory-search-item .mem-preview {
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
}

/* 加载态：覆盖台面，避免切换柜屉时闪空 */
.loading-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: color-mix(in srgb, var(--bg) 60%, transparent);
  z-index: var(--z-dropdown);
}

/* ============ 响应式 ============ */
@media (max-width: 1180px) {
  .cabinet {
    width: 190px;
  }

  .search-box {
    width: 220px;
  }
}

@media (max-width: 980px) {
  .cabinet {
    width: 168px;
    padding-left: 10px;
    padding-right: 10px;
  }

  .desk {
    padding-left: 18px;
  }

  .split {
    grid-template-columns: 1fr;
  }

  .head-status {
    display: none;
  }

  /* 核心行收窄键名列，状态章与操作仍留在同一行（不额外占一行高度） */
  .core-row {
    grid-template-columns: 96px 1fr auto auto;
    gap: 10px;
  }
}

@media (max-width: 820px) {
  /* 窄窗：柜屉转成横向索引条，右台面继续吃剩余高度并由 desk-body 内部滚动
     （外层 .main-content 是 overflow:hidden，不能让内容靠页面滚动） */
  .memory-view {
    flex-direction: column;
  }

  .cabinet {
    width: auto;
    flex: none;
    padding: 10px 0;
    border-right: 0;
    border-bottom: 1px solid var(--border-soft);
    overflow: visible;
  }

  .cab-brand {
    padding: 0 0 10px;
  }

  .cab-nav {
    flex-direction: row;
    flex-wrap: wrap;
    gap: 4px;
  }

  .nav-label {
    display: none;
  }

  .nav-item {
    width: auto;
    flex: none;
    height: 30px;
    padding: 0 9px;
  }

  .nav-item.active::before {
    display: none;
  }

  .cab-foot {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    margin-top: 0;
    padding-top: 4px;
    border-top: 0;
  }

  .cab-status {
    display: none;
  }

  .desk {
    padding-left: 0;
  }

  .desk-head {
    padding: 14px 0 12px;
    flex-wrap: wrap;
  }

  .head-side {
    width: 100%;
    padding-top: 0;
  }

  .search-box {
    width: 100%;
  }

  .desk-body {
    padding-right: 0;
  }

  .drawer-band {
    flex-wrap: wrap;
  }

  .drawer-count {
    margin-left: 0;
  }
}

@media (max-width: 560px) {
  .page-sub {
    display: none;
  }

  .holdings-head {
    align-items: flex-start;
  }

  .strata-legend {
    grid-template-columns: 1fr 1fr;
  }

  .legend-item:nth-child(3) {
    padding-left: 0;
    border-left: 0;
  }

  .core-row {
    grid-template-columns: 1fr;
    gap: 6px;
  }

  .core-state {
    grid-row: 2;
  }

  .core-actions {
    grid-column: 1;
  }

  .mem-top {
    flex-wrap: wrap;
  }

  .mem-text {
    flex-basis: calc(100% - 60px);
  }

  .mem-actions {
    margin-left: auto;
  }

  .rel-nodes {
    flex-direction: column;
    gap: 2px;
  }

  .rel-arrow {
    display: none;
  }

  .cog-stats {
    grid-template-columns: 1fr 1fr;
  }

  .cog-stat:nth-child(3) {
    border-left: 0;
  }

  .cog-stat:nth-child(n + 3) {
    border-top: 1px solid var(--border-soft);
  }

  .set-row {
    flex-direction: column;
    align-items: flex-start;
    gap: 6px;
  }

  .set-control {
    width: 100%;
    justify-content: flex-end;
  }

  .add-form-grid {
    grid-template-columns: 1fr;
  }
}
</style>
