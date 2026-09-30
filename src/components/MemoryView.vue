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

import { ref, onMounted, computed, nextTick, watch, type Component } from 'vue';
import {
  BarChart3, ClipboardList, Zap, Archive, RefreshCw, Share2, Brain, Settings,
  Search, X, Pencil, RotateCcw, Eye, Trash2, Check,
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
}

// ========== 导航项定义 ==========

type NavKey = 'stats' | 'core' | 'active' | 'archive' | 'reflection' | 'graph' | 'cognitive' | 'settings';

// 导航图标：lucide 线性 SVG（16px / stroke 1.6，与外壳侧栏同语言），替代旧 emoji
const navItems: { key: NavKey; icon: Component; label: string }[] = [
  { key: 'stats', icon: BarChart3, label: '概览' },
  { key: 'core', icon: ClipboardList, label: '核心记忆' },
  { key: 'active', icon: Zap, label: '活跃记忆' },
  { key: 'archive', icon: Archive, label: '归档记忆' },
  { key: 'reflection', icon: RefreshCw, label: '反思记忆' },
  { key: 'graph', icon: Share2, label: '关系图谱' },
  { key: 'cognitive', icon: Brain, label: '认知模型' },
];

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
  const ok = await showConfirmDialog('回滚认知模型', '确定回滚到上一版认知模型摘要？');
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
  if (nav === 'stats') await loadStats();
  else if (nav === 'core') await loadCoreMemories();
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
  // 数据线用强调色（规范：图表主线与全站单一强调色同语言），网格/轴标签走中性令牌
  const rootStyle = getComputedStyle(document.documentElement);
  const accentColor = rootStyle.getPropertyValue('--accent').trim() || '#D9734F';
  const accentRgb = rootStyle.getPropertyValue('--accent-rgb').trim() || '217, 115, 79';
  const gridColor = rootStyle.getPropertyValue('--border-soft').trim() || '#E8E4DC';
  const axisColor = rootStyle.getPropertyValue('--text-3').trim() || '#8F8A80';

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

  // 绘制折线
  if (data.length < 2) return;
  ctx.beginPath();
  ctx.strokeStyle = accentColor;
  ctx.lineWidth = 2;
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

  // 绘制渐变填充（强调色 15% → 透明，随主题令牌联动）
  const gradient = ctx.createLinearGradient(0, padding.top, 0, padding.top + chartH);
  gradient.addColorStop(0, `rgba(${accentRgb}, 0.15)`);
  gradient.addColorStop(1, `rgba(${accentRgb}, 0)`);
  ctx.lineTo(points[points.length - 1].x, padding.top + chartH);
  ctx.lineTo(points[0].x, padding.top + chartH);
  ctx.closePath();
  ctx.fillStyle = gradient;
  ctx.fill();

  // 绘制数据点
  for (const p of points) {
    ctx.beginPath();
    ctx.arc(p.x, p.y, 2.5, 0, Math.PI * 2);
    ctx.fillStyle = accentColor;
    ctx.fill();
  }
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

onMounted(async () => {
  await loadSettings();
  await loadStats();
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
    <!-- 左侧导航：nav-item 语言与外壳侧栏统一（选中 = panel 白底 + shadow-1 + 3px 强调竖条） -->
    <aside class="sidebar">
      <nav class="sidebar-nav">
        <button
          v-for="item in navItems"
          :key="item.key"
          :class="['nav-item', { active: activeNav === item.key }]"
          @click="switchNav(item.key)"
        >
          <component :is="item.icon" class="nav-icon" :size="16" :stroke-width="1.6" />
          <span class="nav-label">{{ item.label }}</span>
          <span v-if="item.key === 'core' && stats?.coreCount" class="nav-count">{{ stats.coreCount }}</span>
          <span v-if="item.key === 'active' && stats?.activeCount" class="nav-count">{{ stats.activeCount }}</span>
          <span v-if="item.key === 'archive' && stats?.archiveCount" class="nav-count">{{ stats.archiveCount }}</span>
          <span v-if="item.key === 'reflection' && stats?.reflectionCount" class="nav-count">{{ stats.reflectionCount }}</span>
        </button>
        <!-- 底部设置入口：与导航同语言，激活时高亮 -->
        <button
          :class="['nav-item nav-item-settings', { active: activeNav === 'settings' }]"
          @click="switchNav('settings')"
          title="记忆设置"
        >
          <component :is="actionIcons.settings" class="nav-icon" :size="16" :stroke-width="1.6" />
          <span class="nav-label">设置</span>
        </button>
      </nav>
    </aside>

    <!-- 右侧内容区 -->
    <main class="content">
      <!-- 页头：规范规格（20px 28px 14px，主标题 + 副说明 + 右侧操作） -->
      <div class="page-header">
        <div class="page-title-wrap">
          <div>
            <div class="page-title">长期记忆</div>
            <div class="page-sub">跨会话沉淀的记忆资产总览：核心、活跃、归档与反思</div>
          </div>
        </div>
      </div>

      <!-- 搜索栏：与 HistoryView 同款 search-box 语言（32px 高 / focus 描边 / SVG 放大镜） -->
      <div class="search-bar">
        <div class="search-box">
          <component :is="actionIcons.search" :size="14" :stroke-width="1.8" />
          <input
            v-model="searchQuery"
            placeholder="搜索记忆..."
            @keyup.enter="searchMemories"
            class="search-input"
          />
          <button v-if="searchQuery" @click="searchQuery = ''; searchResults = []" class="clear-btn" title="清空">&times;</button>
        </div>
      </div>

      <!-- 搜索结果 -->
      <div v-if="searchResults.length > 0" class="search-results">
        <div class="results-header">
          <span>搜索结果 ({{ searchResults.length }})</span>
          <button @click="searchResults = []" class="btn-text">关闭</button>
        </div>
        <div class="results-list">
          <div v-for="mem in searchResults" :key="mem.id" class="memory-card search-result-card">
            <div class="card-header">
              <span class="card-type-badge" :class="mem.memory_type">{{ categoryLabels[mem.category || mem.type] || mem.category }}</span>
              <span v-if="mem.priority" class="priority-badge" :style="{ color: priorityLabels[mem.priority]?.color }">
                {{ priorityLabels[mem.priority]?.label || `P${mem.priority}` }}
              </span>
            </div>
            <div class="card-content">{{ mem.content || mem.value || mem.title }}</div>
            <div class="card-footer">
              <span class="card-time">{{ formatTime(mem.created_at) }}</span>
            </div>
          </div>
        </div>
      </div>

      <!-- ===== 概览面板 ===== -->
      <div v-if="activeNav === 'stats'" class="panel-content">
        <div v-if="stats" class="stats-panel">
          <!-- 总数卡片：19px mono 大数字（规范统计卡语言），活跃层为强调位 -->
          <div class="stat-cards">
            <div class="stat-card card card-hover">
              <div class="stat-number">{{ stats.coreCount }}</div>
              <div class="stat-label">核心记忆</div>
            </div>
            <div class="stat-card card card-hover accent">
              <div class="stat-number">{{ stats.activeCount }}</div>
              <div class="stat-label">活跃记忆</div>
            </div>
            <div class="stat-card card card-hover">
              <div class="stat-number">{{ stats.archiveCount }}</div>
              <div class="stat-label">归档记忆</div>
            </div>
            <div class="stat-card card card-hover">
              <div class="stat-number">{{ stats.reflectionCount }}</div>
              <div class="stat-label">反思记忆</div>
            </div>
          </div>

          <!-- 记忆增长趋势 -->
          <div class="distribution-section">
            <h3>记忆增长趋势（近30天）</h3>
            <canvas ref="trendCanvas" class="trend-chart"></canvas>
          </div>

          <!-- 分类分布 -->
          <div class="distribution-section">
            <h3>分类分布</h3>
            <div class="distribution-bars">
              <div v-for="item in stats.categoryDistribution" :key="item.category" class="dist-row">
                <span class="dist-label">{{ categoryLabels[item.category] || item.category }}</span>
                <div class="dist-bar-wrap">
                  <div
                    class="dist-bar"
                    :style="{ width: Math.max(4, (item.count / Math.max(1, stats.activeCount)) * 100) + '%' }"
                  ></div>
                </div>
                <span class="dist-count">{{ item.count }}</span>
              </div>
            </div>
          </div>

          <!-- 优先级分布 -->
          <div class="distribution-section">
            <h3>优先级分布</h3>
            <div class="priority-dist">
              <div v-for="item in stats.priorityDistribution" :key="item.priority" class="pri-row">
                <span class="pri-label" :style="{ color: priorityLabels[item.priority]?.color }">
                  {{ priorityLabels[item.priority]?.label || `P${item.priority}` }}
                </span>
                <span class="pri-count">{{ item.count }}</span>
              </div>
            </div>
          </div>

          <!-- 最近记忆 -->
          <div class="recent-section">
            <h3>最近记忆</h3>
            <div class="recent-list">
              <div v-for="mem in stats.recentMemories" :key="mem.id" class="recent-item">
                <span class="recent-priority" :style="{ color: priorityLabels[mem.priority]?.color }">[P{{ mem.priority }}]</span>
                <span class="recent-content">{{ mem.content }}</span>
                <span class="recent-meta">{{ categoryLabels[mem.category] || mem.category }} · {{ formatTime(mem.created_at) }} · 访问{{ mem.access_count }}次</span>
              </div>
            </div>
          </div>
        </div>

        <div v-else class="empty-state">
          <div class="face">·︿·</div>
          <p class="title">记忆系统尚未初始化</p>
        </div>
      </div>

      <!-- ===== 核心记忆 ===== -->
      <div v-if="activeNav === 'core'" class="panel-content">
        <div class="section-toolbar">
          <button @click="showAddCoreForm = !showAddCoreForm" class="btn-primary">
            {{ showAddCoreForm ? '取消' : '+ 添加' }}
          </button>
          <button @click="syncProfile" class="btn-cancel compact">同步人格配置</button>
        </div>

        <!-- 添加核心记忆表单 -->
        <div v-if="showAddCoreForm" class="add-form">
          <select v-model="newCoreCategory" class="form-select">
            <option value="identity">身份</option>
            <option value="principle">原则</option>
            <option value="user_profile">用户画像</option>
            <option value="long_term_fact">长期事实</option>
          </select>
          <input v-model="newCoreKey" placeholder="键名 (如 name, role)" class="form-input" />
          <textarea v-model="newCoreValue" placeholder="值内容" class="form-textarea" rows="3"></textarea>
          <button @click="addCoreMemory" class="btn-primary">保存</button>
        </div>

        <!-- 按分类分组显示 -->
        <div v-for="cat in ['identity', 'principle', 'user_profile', 'long_term_fact']" :key="cat" class="core-group">
          <h3 class="group-title">{{ categoryLabels[cat] }}</h3>
          <div v-if="coreMemories.filter(m => m.category === cat).length === 0" class="group-empty">暂无</div>
          <div v-for="mem in coreMemories.filter(m => m.category === cat)" :key="mem.id" class="core-item card card-hover">
            <div class="core-item-header">
              <span class="core-key">{{ mem.key }}</span>
              <span class="core-source" v-if="mem.source === 'profile_sync'">来自人格配置</span>
              <span class="core-source unconfirmed" v-if="mem.source === 'agent_suggest' && !mem.is_confirmed">待确认</span>
            </div>
            <div class="core-value">{{ mem.value }}</div>
            <div class="core-actions">
              <!-- profile_sync 条目允许编辑（在人格配置中修改），但不允许直接删除 -->
              <button @click="openEditModal(mem, 'core')" class="icon-btn" title="编辑">
                <component :is="actionIcons.edit" :size="15" :stroke-width="1.8" />
              </button>
              <button v-if="mem.source !== 'profile_sync'" @click="deleteMemory(mem.id, 'core')" class="icon-btn danger" title="删除">
                <component :is="actionIcons.delete" :size="15" :stroke-width="1.8" />
              </button>
              <button v-if="!mem.is_confirmed" @click="confirmCoreMemory(mem.id)" class="icon-btn confirm" title="确认">
                <component :is="actionIcons.check" :size="15" :stroke-width="1.8" />
              </button>
              <button v-if="!mem.is_confirmed && mem.source === 'agent_suggest'" @click="rejectCoreMemory(mem.id)" class="icon-btn danger" title="拒绝">
                <component :is="actionIcons.close" :size="15" :stroke-width="1.8" />
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- ===== 活跃记忆 ===== -->
      <div v-if="activeNav === 'active'" class="panel-content">
        <div class="section-toolbar">
          <div class="filter-tabs">
            <button
              v-for="tab in [{ value: '', label: '全部' }, { value: 'fact', label: '事实' }, { value: 'preference', label: '偏好' }, { value: 'project', label: '项目' }, { value: 'task', label: '任务' }, { value: 'experience', label: '经验' }]"
              :key="tab.value"
              :class="['chip chip-sm', { active: activeCategoryFilter === tab.value }]"
              @click="activeCategoryFilter = tab.value; activePage = 1; loadActiveMemories()"
            >{{ tab.label }}</button>
          </div>
          <span class="total-label">共 {{ activeMemories.total }} 条</span>
        </div>

        <div class="memory-list">
          <div v-for="mem in activeMemories.items" :key="mem.id" class="memory-card card card-hover">
            <!-- 优先级进度条 -->
            <div class="priority-bar-wrap">
              <div
                class="priority-bar"
                :style="{
                  width: (priorityLabels[mem.priority]?.percent || 20) + '%',
                  background: priorityLabels[mem.priority]?.color || 'var(--text-3)'
                }"
              ></div>
              <span class="priority-bar-label" :style="{ color: priorityLabels[mem.priority]?.color }">
                {{ priorityLabels[mem.priority]?.label || `P${mem.priority}` }}
              </span>
            </div>
            <div class="card-content">{{ mem.content }}</div>
            <div class="card-tags" v-if="parseTags(mem.tags).length">
              <span v-for="tag in parseTags(mem.tags)" :key="tag" class="tag">{{ tag }}</span>
            </div>
            <div class="card-footer">
              <span class="card-meta">
                {{ categoryLabels[mem.category] || mem.category }}
                · 热度 {{ formatHeat(mem.heat) }}
                · {{ statusLabels[mem.status]?.label || mem.status }}
                · 访问{{ mem.access_count }}次
                · {{ formatTime(mem.created_at) }}
              </span>
              <div class="card-actions">
                <button @click="openEditModal(mem, 'active')" class="icon-btn" title="编辑">
                  <component :is="actionIcons.edit" :size="15" :stroke-width="1.8" />
                </button>
                <button @click="archiveActiveMemory(mem.id)" class="icon-btn archive" title="归档">
                  <component :is="actionIcons.archive" :size="15" :stroke-width="1.8" />
                </button>
                <button @click="deleteMemory(mem.id, 'active')" class="icon-btn danger" title="删除">
                  <component :is="actionIcons.delete" :size="15" :stroke-width="1.8" />
                </button>
              </div>
            </div>
          </div>
        </div>

        <!-- 分页 -->
        <div v-if="activeMemories.total > pageSize" class="pagination">
          <span class="page-info">显示 {{ (activePage - 1) * pageSize + 1 }}-{{ Math.min(activePage * pageSize, activeMemories.total) }} / 共 {{ activeMemories.total }} 条</span>
          <button :disabled="activePage <= 1" @click="activePage--; loadActiveMemories()" class="btn-page">&laquo; 上一页</button>
          <button :disabled="activePage * pageSize >= activeMemories.total" @click="activePage++; loadActiveMemories()" class="btn-page">下一页 &raquo;</button>
        </div>
      </div>

      <!-- ===== 归档记忆 ===== -->
      <div v-if="activeNav === 'archive'" class="panel-content">
        <div class="section-toolbar">
          <div class="filter-tabs">
            <button
              v-for="tab in [{ value: '', label: '全部' }, { value: 'short', label: '短期30天' }, { value: 'medium', label: '中期90天' }, { value: 'long', label: '长期180天' }, { value: 'permanent', label: '永久' }]"
              :key="tab.value"
              :class="['chip chip-sm', { active: archiveRetentionFilter === tab.value }]"
              @click="archiveRetentionFilter = tab.value; archivePage = 1; loadArchiveMemories()"
            >{{ tab.label }}</button>
          </div>
          <span class="total-label">共 {{ archiveMemories.total }} 条</span>
        </div>

        <div class="memory-list">
          <div v-for="mem in archiveMemories.items" :key="mem.id" class="memory-card card card-hover archived">
            <div class="card-content">{{ mem.content }}</div>
            <div class="card-footer">
              <span class="card-meta">
                {{ retentionLabels[mem.retention] || mem.retention }}
                · 归档于{{ formatTime(mem.archived_at) }}
                <template v-if="mem.expires_at"> · 过期于{{ formatExpiry(mem.expires_at) }}</template>
                <template v-if="mem.original_priority"> · 原优先级: P{{ mem.original_priority }}</template>
              </span>
              <span v-if="mem.reactivated_count > 0" class="restored-badge" title="该记忆已恢复到活跃层，不可重复恢复">已恢复</span>
              <div class="card-actions">
                <button
                  @click="restoreFromArchive(mem.id)"
                  class="icon-btn restore"
                  :disabled="mem.reactivated_count > 0"
                  :title="mem.reactivated_count > 0 ? '已恢复，不可重复恢复' : '恢复到活跃层'"
                >
                  <component :is="actionIcons.restore" :size="15" :stroke-width="1.8" />
                </button>
                <button @click="deleteMemory(mem.id, 'archive')" class="icon-btn danger" title="永久删除">
                  <component :is="actionIcons.delete" :size="15" :stroke-width="1.8" />
                </button>
              </div>
            </div>
          </div>
        </div>

        <div v-if="archiveMemories.total > pageSize" class="pagination">
          <span class="page-info">显示 {{ (archivePage - 1) * pageSize + 1 }}-{{ Math.min(archivePage * pageSize, archiveMemories.total) }} / 共 {{ archiveMemories.total }} 条</span>
          <button :disabled="archivePage <= 1" @click="archivePage--; loadArchiveMemories()" class="btn-page">&laquo; 上一页</button>
          <button :disabled="archivePage * pageSize >= archiveMemories.total" @click="archivePage++; loadArchiveMemories()" class="btn-page">下一页 &raquo;</button>
        </div>
      </div>

      <!-- ===== 反思记忆 ===== -->
      <div v-if="activeNav === 'reflection'" class="panel-content">
        <div class="section-toolbar">
          <button @click="triggerReflection" :disabled="isReflecting" class="btn-primary">
            <component :is="actionIcons.reflect" :size="14" :stroke-width="1.8" />
            {{ isReflecting ? '反思中...' : '立即反思' }}
          </button>
        </div>

        <div class="memory-list">
          <div v-for="mem in reflectionMemories" :key="mem.id" class="memory-card card card-hover reflection">
            <div class="card-header">
              <span class="card-type-badge reflection-type">{{ reflectionTypeLabels[mem.type] || mem.type }}</span>
              <span class="confidence-badge">置信度 {{ (mem.confidence * 100).toFixed(0) }}%</span>
              <span v-if="mem.trigger_type" class="trigger-badge">{{ mem.trigger_type }}</span>
            </div>
            <div class="card-title">{{ mem.title }}</div>
            <div class="card-content">{{ mem.content }}</div>
            <div class="card-footer">
              <span class="card-meta">
                {{ formatTime(mem.created_at) }}
                · 来源记忆: {{ JSON.parse(mem.source_memory_ids || '[]').length }}条
              </span>
              <div class="card-actions">
                <button @click="viewSourceMemories(mem)" class="icon-btn" title="查看来源">
                  <component :is="actionIcons.view" :size="15" :stroke-width="1.8" />
                </button>
                <button @click="deleteMemory(mem.id, 'reflection')" class="icon-btn danger" title="删除">
                  <component :is="actionIcons.delete" :size="15" :stroke-width="1.8" />
                </button>
              </div>
            </div>
          </div>
        </div>

        <div v-if="reflectionMemories.length === 0 && !isLoading" class="empty-state small">
          <div class="face">·︿·</div>
          <p class="title">暂无反思记忆</p>
          <p class="hint">Agent 会在积累足够记忆后自动进行反思总结，也可点击上方按钮手动触发</p>
        </div>
      </div>

      <!-- ===== 认知模型 ===== -->
      <div v-if="activeNav === 'cognitive'" class="panel-content">
        <div class="cognitive-panel">
          <!-- 认知模型说明 -->
          <div class="cognitive-intro">
            <h3>认知模型</h3>
            <p class="hint">认知模型描述 Agent 当前形成的"思考方式"，由反思记忆提炼而来，注入 system prompt 引导 Agent 如何思考。与反思记忆的差异：反思是"观察到的规律"，认知模型是"应该怎样思考"。</p>
          </div>

          <!-- 总开关提示 -->
          <div v-if="!settingsForm.cognitiveModelEnabled" class="cognitive-disabled-hint">
            <p>认知模型未启用。请在「设置」中开启"认知模型"开关后生效。</p>
          </div>

          <template v-else>
            <!-- 操作栏 -->
            <div class="cognitive-toolbar">
              <button @click="updateCognitiveModel" :disabled="isUpdatingCognitive" class="btn-primary">
                <component :is="actionIcons.reflect" :size="14" :stroke-width="1.8" />
                {{ isUpdatingCognitive ? '更新中...' : '立即更新' }}
              </button>
              <button @click="rollbackCognitiveSummary" class="btn-cancel" :disabled="!cognitiveSummary">
                <component :is="actionIcons.rollback" :size="14" :stroke-width="1.8" />
                回滚上一版
              </button>
              <span v-if="cognitiveStats?.lastUpdateAt" class="cognitive-last-update">
                上次更新：{{ cognitiveStats.lastUpdateAt }}
              </span>
            </div>

            <!-- 当前摘要 -->
            <div v-if="cognitiveSummary" class="cognitive-summary-card card">
              <h4>当前认知要点</h4>
              <p>{{ cognitiveSummary }}</p>
            </div>

            <!-- 统计概览 -->
            <div v-if="cognitiveStats" class="cognitive-stats">
              <div v-for="(count, dim) in cognitiveStats.byDimension" :key="dim" class="stat-card card">
                <div class="stat-number">{{ count }}</div>
                <div class="stat-label">{{ dimensionLabels[dim] || dim }}</div>
              </div>
            </div>

            <!-- 条目列表（按维度分组） -->
            <div v-if="cognitiveItems.length > 0" class="cognitive-list">
              <div v-for="dim in ['decision_preference','reasoning_pattern','risk_awareness','confidence_calibration','strategy_library']" :key="dim" class="cognitive-dimension-group">
                <template v-if="cognitiveItems.filter(i => i.dimension === dim).length > 0">
                  <h4 class="dimension-title">{{ dimensionLabels[dim] || dim }}</h4>
                  <div v-for="item in cognitiveItems.filter(i => i.dimension === dim)" :key="item.id" class="cognitive-item card" :class="{ frozen: item.is_frozen === 1 }">
                    <div class="cognitive-item-header">
                      <span class="cognitive-item-title">{{ item.title }}</span>
                      <span class="cognitive-confidence">置信度 {{ (item.confidence * 100).toFixed(0) }}%</span>
                      <span class="cognitive-hit">命中 {{ item.hit_count }} 次</span>
                      <span v-if="item.is_frozen === 1" class="cognitive-frozen-tag">已冻结</span>
                    </div>
                    <p class="cognitive-item-content">{{ item.content }}</p>
                    <div class="cognitive-item-actions">
                      <button @click="toggleFreezeCognitive(item.id)" class="btn-link">
                        {{ item.is_frozen === 1 ? '解冻' : '冻结' }}
                      </button>
                      <button @click="deleteCognitive(item.id)" class="btn-link btn-link-danger">删除</button>
                    </div>
                  </div>
                </template>
              </div>
            </div>

            <!-- 空状态 -->
            <div v-else-if="!isUpdatingCognitive" class="cognitive-empty">
              <p>尚无认知模型数据。点击"立即更新"基于现有反思记忆生成认知模型。</p>
              <p class="hint">若反思记忆也为空，请先在「反思记忆」页触发反思，积累素材后再更新认知模型。</p>
            </div>
          </template>
        </div>
      </div>

      <!-- ===== 关系图谱 ===== -->
      <div v-if="activeNav === 'graph'" class="panel-content">
        <!-- 统计概览 -->
        <div class="graph-stats">
          <div class="stat-card card">
            <div class="stat-number">{{ graphStats.total }}</div>
            <div class="stat-label">关系总数</div>
          </div>
          <div class="stat-card card">
            <div class="stat-number">{{ graphStats.avgStrength.toFixed(2) }}</div>
            <div class="stat-label">平均强度</div>
          </div>
          <div class="stat-card card" v-for="(count, rtype) in graphStats.byType" :key="rtype">
            <div class="stat-number">{{ count }}</div>
            <div class="stat-label">{{ relationTypeLabels[rtype]?.label || rtype }}</div>
          </div>
        </div>

        <!-- 类型筛选 + 搜索 + 手动创建 -->
        <div class="section-toolbar">
          <div class="filter-tabs">
            <button :class="['chip chip-sm', { active: !graphFilterType }]" @click="graphFilterType = ''">全部</button>
            <button
              v-for="(info, rtype) in relationTypeLabels"
              :key="rtype"
              :class="['chip chip-sm', { active: graphFilterType === rtype }]"
              @click="graphFilterType = rtype"
              v-show="graphStats.byType[rtype]"
            >
              <span class="rel-dot" :style="{ background: info.color }"></span>
              {{ info.label }} ({{ graphStats.byType[rtype] || 0 }})
            </button>
          </div>
          <input
            v-model="graphSearchQuery"
            class="graph-search-input"
            placeholder="搜索记忆内容..."
          />
          <label class="archive-toggle">
            <input type="checkbox" v-model="graphShowArchived" @change="loadGraphData" />
            <span>显示已归档</span>
          </label>
          <button class="btn-primary compact" @click="openCreateRelation">+ 手动创建</button>
        </div>

        <!-- 视图切换：chip 语言（选中 = 强调浅底） -->
        <div class="view-mode-tabs">
          <button :class="['chip chip-sm', { active: graphViewMode === 'list' }]" @click="graphViewMode = 'list'">列表视图</button>
          <button :class="['chip chip-sm', { active: graphViewMode === 'graph' }]" @click="graphViewMode = 'graph'">图谱视图</button>
          <div v-if="graphViewMode === 'graph'" class="graph-toolbar-actions">
            <button class="btn-cancel compact" @click="graphCanvasRef?.resetHighlight()">重置高亮</button>
            <button class="btn-cancel compact" @click="graphCanvasRef?.fitView()">适配视图</button>
          </div>
        </div>

        <!-- 图谱视图：vis-network 图形化网络 -->
        <div v-if="graphViewMode === 'graph'" class="graph-canvas-area">
          <GraphCanvas
            ref="graphCanvasRef"
            :nodes="graphNodes"
            :edges="graphEdges"
            :loading="isLoading"
            @nodeClick="onGraphNodeClick"
            @nodeDoubleClick="onGraphNodeDoubleClick"
            @edgeClick="onGraphEdgeClick"
          />
          <!-- 图例：记忆类型分色为功能语义色（active 绿/核心蓝/反思紫/归档灰），不收编 -->
          <div class="graph-legend">
            <div class="legend-section">
              <span class="legend-title">记忆类型</span>
              <span class="legend-item"><span class="dot" style="background:var(--ok)"></span>活跃</span>
              <span class="legend-item"><span class="dot" style="background:var(--info)"></span>核心</span>
              <span class="legend-item"><span class="dot" style="background:var(--purple)"></span>反思</span>
              <span class="legend-item"><span class="dot" style="background:var(--text-3)"></span>归档</span>
            </div>
            <div class="legend-section">
              <span class="legend-title">操作</span>
              <span class="legend-item">单击:高亮邻居</span>
              <span class="legend-item">双击:查看详情</span>
              <span class="legend-item">点击边:编辑强度</span>
            </div>
          </div>
        </div>

        <!-- 关系列表（分页） -->
        <div v-else-if="pagedGraphRelations.length > 0" class="graph-relation-list">
          <div v-for="rel in pagedGraphRelations" :key="rel.id" class="graph-relation-card card card-hover">
            <div class="relation-header">
              <span class="relation-type-badge" :style="{ color: relationTypeLabels[rel.relation_type]?.color || 'var(--text-3)' }">
                <span class="rel-dot" :style="{ background: relationTypeLabels[rel.relation_type]?.color || 'var(--text-3)' }"></span>
                {{ relationTypeLabels[rel.relation_type]?.label || rel.relation_type }}
              </span>
              <span class="relation-source-tag" :class="{ manual: rel.source === 'manual' }">
                {{ rel.source === 'manual' ? '手动' : '自动' }}
              </span>
              <span class="relation-strength">强度 {{ rel.strength.toFixed(2) }}</span>
              <span class="relation-time">{{ formatTime(rel.created_at) }}</span>
              <div class="relation-actions">
                <button class="icon-btn" @click="startEditRelation(rel)" title="编辑强度">
                  <component :is="actionIcons.edit" :size="15" :stroke-width="1.8" />
                </button>
                <button class="icon-btn danger" @click="confirmDeleteRelation(rel)" title="删除关系">
                  <component :is="actionIcons.delete" :size="15" :stroke-width="1.8" />
                </button>
              </div>
            </div>
            <div class="relation-nodes">
              <div class="relation-node clickable" @click="viewNodeDetail(rel.source_id)" title="点击查看记忆详情和关联">
                <span class="node-label">源</span>
                <span class="node-preview">{{ rel.source_preview || rel.source_id.slice(0, 8) }}</span>
              </div>
              <span class="relation-arrow">→</span>
              <div class="relation-node clickable" @click="viewNodeDetail(rel.target_id)" title="点击查看记忆详情和关联">
                <span class="node-label">目标</span>
                <span class="node-preview">{{ rel.target_preview || rel.target_id.slice(0, 8) }}</span>
              </div>
            </div>
            <!-- 强度进度条 -->
            <div class="strength-bar-wrap">
              <div class="strength-bar" :style="{ width: (rel.strength * 100) + '%' }"></div>
            </div>
          </div>
        </div>

        <!-- 分页控件 -->
        <div v-if="graphTotalPages > 1" class="graph-pagination">
          <button @click="graphCurrentPage--" :disabled="graphCurrentPage <= 1" class="page-btn">上一页</button>
          <span class="page-info">{{ graphCurrentPage }} / {{ graphTotalPages }} (共 {{ filteredGraphRelations.length }} 条)</span>
          <button @click="graphCurrentPage++" :disabled="graphCurrentPage >= graphTotalPages" class="page-btn">下一页</button>
        </div>

        <!-- 空状态 -->
        <div v-else-if="filteredGraphRelations.length === 0" class="empty-state">
          <div class="face">·︿·</div>
          <p v-if="graphSearchQuery" class="title">未找到匹配 "{{ graphSearchQuery }}" 的关系</p>
          <p v-else class="title">暂无关系数据</p>
          <p class="hint">记忆之间的关系会在写入时自动构建（标签聚类、对话共现、反思驱动）</p>
        </div>
      </div>

      <!-- ===== 设置面板 ===== -->
      <div v-if="activeNav === 'settings'" class="panel-content">
        <div class="settings-panel">
          <!-- 人格配置同步 -->
          <div class="settings-section">
            <h3>人格配置同步</h3>
            <div class="settings-item">
              <div class="settings-item-info">
                <span class="settings-item-label">自动同步人格配置到核心记忆</span>
                <span class="settings-item-desc">开启后，人格配置变更会自动同步到核心记忆层</span>
              </div>
              <label class="toggle-switch">
                <input type="checkbox" v-model="settingsForm.autoSyncProfile" />
                <span class="toggle-slider"></span>
              </label>
            </div>
            <div class="settings-item" v-if="lastSyncTime">
              <div class="settings-item-info">
                <span class="settings-item-label">上次同步</span>
                <span class="settings-item-desc">{{ lastSyncTime }}</span>
              </div>
              <button @click="syncProfile" class="btn-cancel compact">立即同步</button>
            </div>
            <div class="settings-item" v-else>
              <div class="settings-item-info">
                <span class="settings-item-label">尚未同步</span>
              </div>
              <button @click="syncProfile" class="btn-cancel compact">立即同步</button>
            </div>
          </div>

          <!-- 衰减设置 -->
          <div class="settings-section">
            <h3>衰减设置</h3>
            <div class="settings-item">
              <div class="settings-item-info">
                <span class="settings-item-label">衰减评估频率</span>
              </div>
              <select v-model="settingsForm.decayFrequency" class="form-select small">
                <option value="hourly">每小时</option>
                <option value="daily">每日</option>
                <option value="manual">手动</option>
              </select>
            </div>
            <div class="settings-item">
              <div class="settings-item-info">
                <span class="settings-item-label">自动归档</span>
                <span class="settings-item-desc">热度低于阈值时自动归档到归档层</span>
              </div>
              <label class="toggle-switch">
                <input type="checkbox" v-model="settingsForm.autoArchive" />
                <span class="toggle-slider"></span>
              </label>
            </div>
            <div class="settings-item">
              <div class="settings-item-info">
                <span class="settings-item-label">归档热度阈值</span>
              </div>
              <input
                type="range"
                v-model.number="settingsForm.archiveHeatThreshold"
                min="0.1"
                max="0.8"
                step="0.1"
                class="range-input"
              />
              <span class="range-value">{{ settingsForm.archiveHeatThreshold.toFixed(1) }}</span>
            </div>
            <div class="settings-item">
              <div class="settings-item-info">
                <span class="settings-item-label">手动执行衰减</span>
              </div>
              <button @click="runDecay" class="btn-cancel compact">执行衰减</button>
            </div>
          </div>

          <!-- 反思设置 -->
          <div class="settings-section">
            <h3>反思设置</h3>
            <div class="settings-item">
              <div class="settings-item-info">
                <span class="settings-item-label">自动反思</span>
              </div>
              <label class="toggle-switch">
                <input type="checkbox" v-model="settingsForm.autoReflect" />
                <span class="toggle-slider"></span>
              </label>
            </div>
            <div class="settings-item">
              <div class="settings-item-info">
                <span class="settings-item-label">反思频率</span>
              </div>
              <select v-model="settingsForm.reflectFrequency" class="form-select small">
                <option value="daily">每日</option>
                <option value="weekly">每周</option>
              </select>
            </div>
            <div class="settings-item">
              <div class="settings-item-info">
                <span class="settings-item-label">新增记忆阈值</span>
                <span class="settings-item-desc">新增 N 条记忆后触发反思</span>
              </div>
              <input
                type="range"
                v-model.number="settingsForm.reflectThreshold"
                min="5"
                max="50"
                step="5"
                class="range-input"
              />
              <span class="range-value">{{ settingsForm.reflectThreshold }}条</span>
            </div>
          </div>

          <!-- 认知模型设置 -->
          <div class="settings-section">
            <h3>认知模型</h3>
            <div class="settings-item">
              <div class="settings-item-info">
                <span class="settings-item-label">启用认知模型</span>
                <span class="settings-item-desc">开启后，Agent 的思考方式元认知将注入 system prompt，引导其决策、推理、风险意识等</span>
              </div>
              <label class="toggle-switch">
                <input type="checkbox" v-model="settingsForm.cognitiveModelEnabled" />
                <span class="toggle-slider"></span>
              </label>
            </div>
            <div class="settings-item">
              <div class="settings-item-info">
                <span class="settings-item-label">更新阈值</span>
                <span class="settings-item-desc">积累 N 条新反思后自动触发认知模型更新</span>
              </div>
              <input
                type="range"
                v-model.number="settingsForm.cognitiveUpdateThreshold"
                min="1"
                max="10"
                step="1"
                class="range-input"
              />
              <span class="range-value">{{ settingsForm.cognitiveUpdateThreshold }}条</span>
            </div>
            <div class="settings-item">
              <div class="settings-item-info">
                <span class="settings-item-label">每维度最大条目数</span>
                <span class="settings-item-desc">5 个维度合计上限 = N × 5</span>
              </div>
              <input
                type="range"
                v-model.number="settingsForm.cognitiveMaxPerDimension"
                min="3"
                max="8"
                step="1"
                class="range-input"
              />
              <span class="range-value">{{ settingsForm.cognitiveMaxPerDimension }}条</span>
            </div>
            <div class="settings-item" v-if="settingsForm.cognitiveLastUpdateAt">
              <div class="settings-item-info">
                <span class="settings-item-label">上次更新</span>
                <span class="settings-item-desc">{{ settingsForm.cognitiveLastUpdateAt }}</span>
              </div>
            </div>
          </div>

          <!-- 数据管理 -->
          <div class="settings-section">
            <h3>数据管理</h3>
            <div class="settings-item">
              <div class="settings-item-info">
                <span class="settings-item-label">导出记忆数据</span>
                <span class="settings-item-desc">将所有记忆数据导出为JSON文件</span>
              </div>
              <button @click="exportMemories" class="btn-cancel compact">导出</button>
            </div>
            <div class="settings-item">
              <div class="settings-item-info">
                <span class="settings-item-label">清理过期归档记忆</span>
                <span class="settings-item-desc">移除已过期的归档记忆</span>
              </div>
              <button @click="runDecay" class="btn-cancel compact">执行清理</button>
            </div>
            <div class="settings-item">
              <div class="settings-item-info">
                <span class="settings-item-label danger">重置所有记忆</span>
                <span class="settings-item-desc">删除所有记忆数据（不可恢复）</span>
              </div>
              <button @click="resetAllMemories" class="btn-danger compact">重置</button>
            </div>
          </div>
        </div>
      </div>

      <!-- 编辑弹窗：接入阶段1全局模态语言（modal-overlay + modal-card） -->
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

      <!-- 来源记忆查看弹窗 -->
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

      <!-- 加载状态 -->
      <div v-if="isLoading" class="loading-overlay">
        <div class="loading-spinner"></div>
      </div>

      <!-- 节点详情弹窗（点击关系节点 → 查看记忆详情 + 关联记忆，支持图谱探索） -->
      <div v-if="nodeDetailVisible" class="modal-overlay" @click.self="nodeDetailVisible = false">
        <div class="modal-card modal-lg" ref="nodeDetailVisibleRef" v-bind="nodeDetailVisibleAttrs">
          <div class="modal-header"><h3>记忆详情与关联</h3></div>
          <div v-if="nodeDetailLoading" class="loading-spinner"></div>
          <template v-else>
            <!-- 记忆详情 -->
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

            <!-- 关联记忆列表（点击可继续探索） -->
            <div v-if="nodeDetailRelations.length > 0" class="node-relations">
              <h4>关联记忆 ({{ nodeDetailRelations.length }}条)</h4>
              <div
                v-for="rel in nodeDetailRelations"
                :key="rel.id"
                class="node-relation-item clickable"
                @click="viewNodeDetail(rel.related_id)"
                :title="'点击查看此记忆的关联'"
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

      <!-- 编辑关系强度弹窗 -->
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

      <!-- 手动创建关系弹窗 -->
      <div v-if="createRelationVisible" class="modal-overlay" @click.self="createRelationVisible = false">
        <div class="modal-card modal-lg" ref="createRelationVisibleRef" v-bind="createRelationVisibleAttrs">
          <div class="modal-header"><h3>手动创建关系</h3></div>

          <!-- 关系类型选择 -->
          <div class="form-field">
            <label>关系类型</label>
            <select v-model="createRelationForm.relationType" class="form-select">
              <option v-for="(info, rtype) in relationTypeLabels" :key="rtype" :value="rtype">
                {{ info.label }}
              </option>
            </select>
          </div>

          <!-- 强度 -->
          <div class="form-field">
            <label>强度 (0-1): {{ createRelationForm.strength.toFixed(2) }}</label>
            <input type="range" v-model.number="createRelationForm.strength" min="0" max="1" step="0.05" class="strength-slider" />
          </div>

          <!-- 源记忆选择 -->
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

          <!-- 目标记忆选择 -->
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

    <!-- 确认对话框（Teleport 到 body，避免 Electron 焦点控制问题；视觉接入全局模态语言） -->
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

    <!-- 消息提示对话框（Teleport 到 body，替代原生 alert，避免 Electron 焦点控制问题） -->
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
.memory-view {
  display: flex;
  height: 100%;
  background: var(--bg);
  color: var(--text);
  overflow: hidden;
  /* TitleBar 让位（38px，与 HistoryView/KnowledgeView 惯例一致） */
  padding-top: 38px;
}

/* ===== 左侧二级导航（memory demo subnav 语言：选中 = panel 白底浮起 + 3px 强调竖条） ===== */
.sidebar {
  width: 184px;
  min-width: 184px;
  border-right: 1px solid var(--border-soft);
  display: flex;
  flex-direction: column;
  background: var(--bg);
}

.sidebar-nav {
  padding: 12px 10px 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.nav-item {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 6px 10px;
  border: none;
  background: transparent;
  color: var(--text-2);
  font-size: 13px;
  font-family: inherit;
  border-radius: var(--r-sm);
  cursor: pointer;
  transition: background 0.12s, color 0.12s;
  text-align: left;
  width: 100%;
  position: relative;
}

.nav-item:hover {
  color: var(--text);
  background: var(--hover);
}

.nav-item.active {
  color: var(--text);
  background: var(--panel);
  box-shadow: var(--shadow-1);
  font-weight: 500;
}

/* 选中态左侧 3px 强调竖条（与外壳导航同语言） */
.nav-item.active::before {
  content: '';
  position: absolute;
  left: -10px;
  top: 50%;
  transform: translateY(-50%);
  width: 3px;
  height: 16px;
  border-radius: 0 3px 3px 0;
  background: var(--accent);
}

.nav-icon {
  flex: none;
}

.nav-label {
  flex: 1;
}

/* 计数：mono 中性计数（次级信息不抢强调色） */
.nav-count {
  font-size: 10.5px;
  font-family: var(--mono);
  color: var(--text-3);
}

/* ===== 右侧内容区 ===== */
.content {
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  /* 主区内容与侧栏分隔线的左右间距（demo page-header 左右 28px 语言，
     提升至容器层统一管辖——App main-content 的 28px 只作用于视图外缘，
     管不到 sidebar 与主区之间） */
  padding: 0 28px;
}

/* 页头：主标题 + 副说明（左右留白由 .content 的 28px padding 统一提供） */
.page-header {
  flex: none;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 20px 0 14px;
}

.page-title-wrap {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.page-title {
  font-size: 17px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text);
}

.page-sub {
  font-size: var(--fs-sm);
  color: var(--text-3);
  margin-top: 2px;
}

/* 搜索栏：search-box 语言（与 HistoryView 同款：32px 高 / panel 底 / focus 描边加深） */
.search-bar {
  flex: none;
  padding: 0 0 14px;
}

.search-box {
  max-width: 420px;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 32px;
  padding: 0 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel);
  color: var(--text-3);
  transition: border-color 0.12s;
}

.search-box:focus-within {
  border-color: var(--text-3);
}

.search-input {
  flex: 1;
  background: none;
  border: none;
  color: var(--text);
  font-size: 13px;
  font-family: inherit;
  outline: none;
  min-width: 0;
}

.search-input::placeholder {
  color: var(--text-3);
}

.clear-btn {
  background: none;
  border: none;
  color: var(--text-3);
  cursor: pointer;
  font-size: var(--fs-lg);
  padding: 0 4px;
  line-height: 1;
}

.clear-btn:hover {
  color: var(--text);
}

/* 搜索结果 */
.search-results {
  padding: 0 0 12px;
  border-bottom: 1px solid var(--border-soft);
  max-height: 300px;
  overflow-y: auto;
}

.results-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 10px;
  font-size: var(--fs-sm);
  color: var(--text-3);
}

.btn-text {
  background: none;
  border: none;
  color: var(--text-3);
  cursor: pointer;
  font-size: var(--fs-sm);
  font-family: inherit;
}

.btn-text:hover {
  color: var(--text);
}

/* 面板内容：左右留白依赖外层 main-content 28px */
.panel-content {
  flex: 1;
  overflow-y: auto;
  padding: 0 0 24px;
}

/* 统计面板 */
.stat-cards {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 12px;
  margin-bottom: 24px;
}

/* 视觉底座由全局 .card 提供，此处只保留内边距与排版 */
.stat-card {
  padding: 18px;
  text-align: center;
}

/* 活跃层为强调位：浅强调底 + 强调描边 */
.stat-card.accent {
  border-color: var(--accent);
  background: var(--accent-soft);
}

.stat-card.accent .stat-number {
  color: var(--accent);
}

/* 19px mono 大数字（规范统计卡语言） */
.stat-number {
  font-size: 19px;
  font-weight: 600;
  font-family: var(--mono);
  letter-spacing: -0.02em;
  line-height: 1.2;
  color: var(--text);
  margin-bottom: 4px;
}

.stat-label {
  font-size: 11px;
  color: var(--text-3);
  letter-spacing: 0.3px;
}

/* 分布图与最近记忆小节标题 */
.distribution-section,
.recent-section {
  margin-bottom: 24px;
}

.distribution-section h3,
.recent-section h3 {
  font-size: 11px;
  color: var(--text-3);
  text-transform: uppercase;
  letter-spacing: 0.08em;
  margin: 0 0 14px 0;
  font-weight: 500;
}

/* 增长趋势图（Canvas 用色在 drawTrendChart 中动态读取令牌） */
.trend-chart {
  width: 100%;
  height: 160px;
  background: var(--panel);
  border: 1px solid var(--border-soft);
  border-radius: var(--r-md);
}

.dist-row {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 8px;
}

.dist-label {
  width: 60px;
  font-size: var(--fs-sm);
  color: var(--text-2);
  text-align: right;
}

.dist-bar-wrap {
  flex: 1;
  height: 6px;
  background: var(--neutral-soft);
  border-radius: 99px;
  overflow: hidden;
}

.dist-bar {
  height: 100%;
  background: var(--accent);
  border-radius: 99px;
  transition: width 0.3s ease;
}

.dist-count {
  width: 30px;
  font-size: var(--fs-sm);
  font-family: var(--mono);
  color: var(--text-3);
}

/* 优先级分布 */
.priority-dist {
  display: flex;
  gap: 16px;
  flex-wrap: wrap;
}

.pri-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.pri-label {
  font-size: var(--fs-sm);
  font-weight: 500;
}

.pri-count {
  font-size: var(--fs-sm);
  font-family: var(--mono);
  color: var(--text-3);
}

/* 最近记忆 */
.recent-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.recent-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 12px;
  background: var(--panel);
  border: 1px solid var(--border-soft);
  border-radius: var(--r-sm);
  font-size: var(--fs-sm);
}

.recent-priority {
  min-width: 30px;
  font-weight: 500;
}

.recent-content {
  flex: 1;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.recent-meta {
  color: var(--text-3);
  font-size: var(--fs-sm);
  white-space: nowrap;
}

/* 工具栏 */
.section-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 16px;
  flex-wrap: wrap;
}

/* 筛选 chip（视觉由全局 chip/chip-sm/.active 接管，此处仅布局） */
.filter-tabs {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.total-label {
  font-size: var(--fs-sm);
  color: var(--text-3);
}

/* 紧凑按钮修饰：压低全局 btn 系列的高度与内距（工具栏/窄空间） */
.btn-primary.compact,
.btn-cancel.compact,
.btn-danger.compact {
  height: 26px;
  padding: 0 10px;
  font-size: var(--fs-sm);
}

/* 全局 btn-cancel 补禁用态（回滚按钮在无摘要时禁用） */
.btn-cancel:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

/* icon-btn 语义变体：hover 转对应功能色（全局仅内置 danger） */
.icon-btn.confirm:hover {
  color: var(--ok);
}

.icon-btn.archive:hover {
  color: var(--warn);
}

.icon-btn.restore:hover {
  color: var(--info);
}

/* 已恢复记忆的恢复按钮禁用态 */
.icon-btn.restore:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}

/* 添加表单：卡片底座语言 */
.add-form {
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  box-shadow: var(--shadow-1);
  padding: 16px;
  margin-bottom: 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

/* form 家族视觉由全局 components.css 接管；small 变体仅做横向布局覆盖 */
.form-select.small {
  /* 在 settings-item 这种 flex 横向布局中，避免被全局 .form-select { width: 100% } 撑满，
     从而挤压左侧 .settings-item-info 导致标签文字一字一行 */
  width: auto;
  min-width: 110px;
  flex-shrink: 0;
  padding: 5px 10px;
  font-size: var(--fs-sm);
}

/* 核心记忆分组 */
.core-group {
  margin-bottom: 20px;
}

.group-title {
  font-size: 11px;
  color: var(--text-3);
  text-transform: uppercase;
  letter-spacing: 0.08em;
  margin: 0 0 10px 0;
  font-weight: 500;
}

.group-empty {
  font-size: var(--fs-sm);
  color: var(--text-3);
  padding-left: 12px;
}

/* 底座由全局 .card/.card-hover 提供，此处仅保留内距与间距 */
.core-item {
  padding: 12px 14px;
  margin-bottom: 8px;
}

.core-item-header {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}

/* 键名：mono 等宽呈现（与统计数字同语言） */
.core-key {
  font-size: 12.5px;
  font-weight: 500;
  font-family: var(--mono);
  color: var(--text);
}

.core-source {
  font-size: var(--fs-xs);
  color: var(--text-3);
  background: var(--neutral-soft);
  padding: 1px 6px;
  border-radius: var(--r-sm);
}

/* 待确认：琥珀警示 */
.core-source.unconfirmed {
  color: var(--warn);
  background: var(--warn-bg);
}

.core-value {
  font-size: var(--fs-base);
  color: var(--text-2);
  line-height: 1.6;
  white-space: pre-wrap;
}

.core-actions {
  display: flex;
  gap: 6px;
  margin-top: 8px;
  justify-content: flex-end;
}

/* 记忆卡片（底座由全局 .card/.card-hover 提供） */
.memory-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.memory-card {
  padding: 14px 16px;
}

.memory-card.archived {
  opacity: 0.7;
}

/* 反思记忆：左侧 3px 紫色标识（功能语义色，不收编） */
.memory-card.reflection {
  border-left: 3px solid var(--purple);
}

/* 已恢复徽章：醒目标记该归档记忆已恢复到活跃层，不可重复恢复 */
.restored-badge {
  display: inline-block;
  padding: 2px 8px;
  font-size: var(--fs-xs);
  font-weight: 500;
  color: var(--ok);
  background: var(--ok-soft);
  border-radius: 99px;
  white-space: nowrap;
}

/* 优先级进度条 */
.priority-bar-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}

.priority-bar {
  height: 4px;
  border-radius: 99px;
  flex: 1;
  max-width: 200px;
}

.priority-bar-label {
  font-size: var(--fs-xs);
  font-weight: 500;
  white-space: nowrap;
}

.card-header {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
  flex-wrap: wrap;
}

/* 类型徽章：中性浅底；反思类型走紫色功能语义 */
.card-type-badge {
  font-size: var(--fs-xs);
  padding: 2px 8px;
  border-radius: 99px;
  background: var(--neutral-soft);
  color: var(--text-2);
}

.card-type-badge.reflection-type {
  background: color-mix(in srgb, var(--purple) 12%, transparent);
  color: var(--purple);
}

.priority-badge {
  font-size: var(--fs-xs);
  font-weight: 500;
}

.status-badge {
  font-size: var(--fs-xs);
}

.heat-badge {
  font-size: var(--fs-xs);
  color: var(--text-3);
}

.retention-badge {
  font-size: var(--fs-xs);
  color: var(--warn);
}

.expires-badge {
  font-size: var(--fs-xs);
  color: var(--text-3);
}

.confidence-badge {
  font-size: var(--fs-xs);
  color: var(--ok);
}

.trigger-badge {
  font-size: var(--fs-xs);
  color: var(--text-3);
  background: var(--neutral-soft);
  padding: 1px 6px;
  border-radius: var(--r-sm);
}

.card-title {
  font-size: var(--fs-md);
  font-weight: 500;
  color: var(--text);
  margin-bottom: 6px;
}

.card-content {
  font-size: var(--fs-base);
  color: var(--text-2);
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
}

.card-tags {
  display: flex;
  gap: 4px;
  margin-top: 8px;
  flex-wrap: wrap;
}

.tag {
  font-size: var(--fs-xs);
  padding: 1px 8px;
  border-radius: 99px;
  background: var(--neutral-soft);
  color: var(--text-3);
}

.card-footer {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px solid var(--border-soft);
}

.card-meta {
  font-size: var(--fs-sm);
  color: var(--text-3);
  flex: 1;
}

.card-time {
  font-size: var(--fs-sm);
  color: var(--text-3);
}

.card-actions {
  margin-left: auto;
  display: flex;
  gap: 4px;
}

/* 分页 */
.pagination {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 16px;
  padding: 16px 0;
}

.btn-page {
  background: var(--panel);
  border: 1px solid var(--border);
  color: var(--text-2);
  padding: 4px 12px;
  border-radius: var(--r-sm);
  cursor: pointer;
  font-size: var(--fs-sm);
  font-family: inherit;
  transition: border-color 0.12s;
}

.btn-page:hover:not(:disabled) {
  border-color: var(--text-3);
  color: var(--text);
}

.btn-page:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.page-info {
  font-size: var(--fs-sm);
  color: var(--text-3);
}

/* ===== 设置面板 ===== */
.settings-panel {
  display: flex;
  flex-direction: column;
  gap: 24px;
}

.settings-section {
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  box-shadow: var(--shadow-1);
  padding: 16px;
}

.settings-section h3 {
  font-size: var(--fs-base);
  font-weight: 500;
  color: var(--text);
  margin: 0 0 14px 0;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--border-soft);
}

.settings-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 0;
}

.settings-item + .settings-item {
  border-top: 1px solid var(--border-soft);
}

.settings-item-info {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.settings-item-label {
  font-size: var(--fs-base);
  color: var(--text);
}

.settings-item-label.danger {
  color: var(--danger);
}

.settings-item-desc {
  font-size: var(--fs-sm);
  color: var(--text-3);
}

/* 开关：input 结构（label.toggle-switch + span.toggle-slider），规格对齐全局 32×18，开启 = 强调色 */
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
  background: #fff;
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

/* 滑块 */
.range-input {
  width: 120px;
  accent-color: var(--accent);
}

.range-value {
  font-size: var(--fs-sm);
  font-family: var(--mono);
  color: var(--text-3);
  min-width: 40px;
}

/* 弹窗视觉（遮罩/面板/头部/按钮组）由全局 modal-overlay/modal-card/modal-header/modal-actions 接管，
   此处仅保留模态内表单排版 */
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

/* 来源记忆列表 */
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

/* 空状态视觉由全局 empty-state（face/title/hint）接管，small 变体仅压缩留白 */
.empty-state.small {
  padding: 24px 0;
}

/* ===== 关系图谱 ===== */
.graph-stats {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(120px, 1fr));
  gap: 12px;
  margin-bottom: 20px;
}

.graph-relation-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

/* 底座由全局 .card/.card-hover 提供 */
.graph-relation-card {
  padding: 14px 16px;
}

.relation-header {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 10px;
}

.relation-type-badge {
  font-size: var(--fs-sm);
  font-weight: 500;
  display: flex;
  align-items: center;
  gap: 6px;
}

/* 关系类型色点（色值来自 relationTypeLabels，与图谱边颜色一致） */
.rel-dot {
  display: inline-block;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
}

.relation-strength {
  font-size: var(--fs-xs);
  font-family: var(--mono);
  color: var(--text-2);
  background: var(--neutral-soft);
  padding: 1px 8px;
  border-radius: 99px;
}

.relation-time {
  font-size: var(--fs-sm);
  color: var(--text-3);
  margin-left: auto;
}

.relation-nodes {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 10px;
}

.relation-node {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
  background: var(--bg);
  border-radius: var(--r-sm);
  padding: 8px 12px;
  min-width: 0;
}

.node-label {
  font-size: var(--fs-xs);
  color: var(--text-3);
  text-transform: uppercase;
  letter-spacing: 0.5px;
}

.node-preview {
  font-size: var(--fs-sm);
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.relation-arrow {
  font-size: var(--fs-lg);
  color: var(--text-3);
  flex-shrink: 0;
}

.strength-bar-wrap {
  height: 3px;
  background: var(--track-off);
  border-radius: 99px;
  overflow: hidden;
}

.strength-bar-wrap .strength-bar {
  height: 100%;
  background: var(--accent);
  border-radius: 99px;
  transition: width 0.3s ease;
}

/* 可点击节点：hover 时高亮提示可探索 */
.relation-node.clickable {
  cursor: pointer;
  transition: background 0.2s ease;
  border-radius: var(--r-sm);
  padding: 4px 6px;
  margin: -4px -6px;
}

.relation-node.clickable:hover {
  background: var(--hover);
}

/* 搜索框 */
.graph-search-input {
  margin-left: auto;
  padding: 6px 12px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--panel);
  color: var(--text);
  font-size: var(--fs-sm);
  font-family: inherit;
  width: 200px;
  transition: border-color 0.2s ease;
}

.graph-search-input:focus {
  outline: none;
  border-color: var(--accent);
}

.graph-search-input::placeholder {
  color: var(--text-3);
}

/* 分页控件 */
.graph-pagination {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 16px 0;
  margin-top: 8px;
}

.graph-pagination .page-btn {
  padding: 4px 12px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--panel);
  color: var(--text-2);
  font-size: var(--fs-sm);
  font-family: inherit;
  cursor: pointer;
  transition: border-color 0.2s ease;
}

.graph-pagination .page-btn:hover:not(:disabled) {
  border-color: var(--text-3);
  color: var(--text);
}

.graph-pagination .page-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.graph-pagination .page-info {
  font-size: var(--fs-sm);
  color: var(--text-3);
}

/* 节点详情弹窗 */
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

/* 关联记忆列表 */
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
  transition: all 0.2s ease;
}

.node-relation-item.clickable {
  cursor: pointer;
}

.node-relation-item.clickable:hover {
  background: var(--hover);
  border-color: var(--accent);
}

.node-relation-item .related-preview {
  color: var(--text-3);
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 关系来源标记（自动/手动）：手动 = 琥珀强调 */
.relation-source-tag {
  font-size: var(--fs-xs);
  padding: 2px 6px;
  border-radius: var(--r-sm);
  background: var(--neutral-soft);
  color: var(--text-3);
}

.relation-source-tag.manual {
  background: var(--warn-bg);
  color: var(--warn);
}

/* 归档关系开关 */
.archive-toggle {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: var(--fs-sm);
  color: var(--text-2);
  cursor: pointer;
  white-space: nowrap;
}

.archive-toggle input {
  cursor: pointer;
  accent-color: var(--accent);
}

/* 视图切换：chip 语言（视觉由全局 chip/chip-sm/.active 接管，此处仅布局） */
.view-mode-tabs {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--border-soft);
}

.graph-toolbar-actions {
  display: flex;
  gap: 6px;
  margin-left: auto;
}

/* 图谱视图区域 */
.graph-canvas-area {
  position: relative;
  height: 600px;
  margin-bottom: 16px;
}

/* 图谱图例：panel 半透底（主题自适应，修复暗色主题下固定白底的问题） */
.graph-legend {
  position: absolute;
  bottom: 12px;
  left: 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 12px;
  background: color-mix(in srgb, var(--panel) 92%, transparent);
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  box-shadow: var(--shadow-1);
  font-size: var(--fs-sm);
  z-index: 5;
  pointer-events: none;
}

.legend-section {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.legend-title {
  font-weight: 600;
  color: var(--text);
}

.legend-item {
  display: flex;
  align-items: center;
  gap: 4px;
  color: var(--text-2);
}

.legend-item .dot {
  display: inline-block;
  width: 10px;
  height: 10px;
  border-radius: 50%;
}

/* 关系操作按钮 */
.relation-actions {
  display: flex;
  gap: 4px;
  margin-left: auto;
}

/* 编辑关系弹窗 */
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

/* 强度滑块：accent 语言 */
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

/* 记忆搜索行 */
.memory-search-row {
  display: flex;
  gap: 8px;
}

.memory-search-row .form-input {
  flex: 1;
}

/* 记忆搜索结果 */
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
  transition: background 0.2s ease;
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

/* 加载状态：spinner 视觉由全局 loading-spinner 接管（accent 顶弧） */
.loading-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: color-mix(in srgb, var(--bg) 60%, transparent);
  z-index: var(--z-dropdown);
}

/* 确认/消息对话框已接入全局模态语言（modal-overlay + modal-card + btn 三件套），
   本地 memory-confirm-* 样式已全部移除 */

/* ========== 认知模型面板 ========== */
.cognitive-panel {
  max-width: 800px;
}

/* 说明条：紫色功能语义浅底（color-mix 随主题自适应） */
.cognitive-intro {
  margin-bottom: 16px;
  padding: 12px 16px;
  background: color-mix(in srgb, var(--purple) 5%, transparent);
  border-radius: var(--r-sm);
  border-left: 3px solid var(--purple);
}

.cognitive-intro h3 {
  margin: 0 0 6px 0;
  font-size: var(--fs-md);
}

.cognitive-intro .hint,
.cognitive-empty .hint {
  font-size: var(--fs-sm);
  color: var(--text-3);
}

/* 未启用提示：琥珀警示底 */
.cognitive-disabled-hint {
  padding: 16px;
  background: var(--warn-bg);
  border-radius: var(--r-sm);
  color: var(--warn);
  margin-bottom: 16px;
}

.cognitive-disabled-hint p {
  margin: 0;
}

.cognitive-toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 16px;
  flex-wrap: wrap;
}

.cognitive-last-update {
  color: var(--text-3);
  font-size: var(--fs-sm);
}

/* 底座由全局 .card 提供 */
.cognitive-summary-card {
  padding: 14px 16px;
  margin-bottom: 16px;
}

.cognitive-summary-card h4 {
  margin: 0 0 8px 0;
  font-size: var(--fs-md);
  color: var(--text);
}

.cognitive-summary-card p {
  margin: 0;
  font-size: var(--fs-md);
  line-height: 1.6;
  color: var(--text-2);
}

.cognitive-stats {
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  gap: 12px;
  margin-bottom: 20px;
}

.cognitive-list {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.cognitive-dimension-group {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.dimension-title {
  margin: 0 0 4px 0;
  font-size: var(--fs-md);
  color: var(--text);
  padding-bottom: 6px;
  border-bottom: 1px solid var(--border-soft);
}

/* 底座由全局 .card 提供 */
.cognitive-item {
  padding: 12px 14px;
}

/* 冻结条目：琥珀描边 + 轻量警示底 */
.cognitive-item.frozen {
  border-color: var(--warn);
  background: color-mix(in srgb, var(--warn) 6%, transparent);
}

.cognitive-item-header {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 6px;
  flex-wrap: wrap;
}

.cognitive-item-title {
  font-weight: 600;
  font-size: var(--fs-md);
  color: var(--text);
}

.cognitive-confidence,
.cognitive-hit {
  font-size: var(--fs-xs);
  font-family: var(--mono);
  color: var(--text-2);
  padding: 2px 8px;
  background: var(--neutral-soft);
  border-radius: 99px;
}

.cognitive-frozen-tag {
  font-size: var(--fs-xs);
  color: var(--warn);
  padding: 2px 8px;
  background: var(--warn-bg);
  border-radius: 99px;
}

.cognitive-item-content {
  margin: 0 0 8px 0;
  font-size: var(--fs-base);
  line-height: 1.6;
  color: var(--text-2);
}

.cognitive-item-actions {
  display: flex;
  gap: 12px;
}

/* 文字链接按钮：强调色 / 危险色（btn-link-danger 独立命名避免与全局实心 .btn-danger 叠加） */
.btn-link {
  background: none;
  border: none;
  color: var(--accent);
  cursor: pointer;
  font-size: var(--fs-base);
  font-family: inherit;
  padding: 0;
}

.btn-link:hover {
  text-decoration: underline;
}

.btn-link.btn-link-danger {
  color: var(--danger);
}

.cognitive-empty {
  padding: 32px 16px;
  text-align: center;
  color: var(--text-2);
}

.cognitive-empty p {
  margin: 0 0 8px 0;
}
</style>
