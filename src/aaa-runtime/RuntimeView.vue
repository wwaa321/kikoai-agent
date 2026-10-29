<script setup lang="ts">
/**
 * RuntimeView — AAA 应用运行时视图
 *
 * 渲染单个 AAA 应用的 CRUD 界面，支持多视图切换：
 * - 列表视图：SearchBar + Table + Pagination，支持搜索、分页、创建/编辑/删除
 * - 画廊视图：Gallery，以卡片网格展示 image 类型字段
 * - 看板视图：Kanban，按 enum 字段分组为多列
 * - 统计视图：Statistics，展示聚合指标卡片
 * - 表单弹窗：Form Widget，支持新增和编辑
 *
 * 视图切换基于 app.layout.views 配置，用户通过标签页切换。
 * 所有视图共享同一份数据（rows/total）。
 */
import { ref, computed, onMounted, watch, toRaw } from 'vue';
import type { AAAApp, QueryOptions, ViewDef } from './types';
import { widgetRegistry } from './widget-registry';
import SearchBar from '../widgets/views/SearchBar.vue';
import Table from '../widgets/views/Table.vue';
import Form from '../widgets/views/Form.vue';
import Pagination from '../widgets/views/Pagination.vue';
import Gallery from '../widgets/views/Gallery.vue';
import Kanban from '../widgets/views/Kanban.vue';
import Statistics from '../widgets/views/Statistics.vue';
import Chart from '../widgets/views/Chart.vue';
import Timeline from '../widgets/views/Timeline.vue';
import Toolbar from '../widgets/views/Toolbar.vue';
import type { ToolbarAction } from '../widgets/views/Toolbar.vue';
import { useModalA11y } from '../composables/useModalA11y';

const props = defineProps<{
  /** 当前应用 */
  app: AAAApp;
}>();

const emit = defineEmits<{
  (e: 'back'): void;
}>();

// ── 数据状态 ──
const rows = ref<Record<string, any>[]>([]);
const total = ref(0);
const loading = ref(false);
const searchKeyword = ref('');
const currentPage = ref(1);
const pageSize = ref(20);

// ── 非列表视图的全量数据（看板/画廊/统计需要全量数据，不能用分页数据）──
const allRows = ref<Record<string, any>[]>([]);
const allRowsLoading = ref(false);
/** 全量数据查询返回的总条数（用于检测是否被截断） */
const allRowsTotal = ref(0);

// ── 表单状态 ──
const showForm = ref(false);
/** U-1: 表单弹窗 a11y 增强（焦点陷阱/Esc/焦点转移） */
const showFormModalRef = ref<HTMLElement | null>(null);
const { modalAttrs: showFormModalAttrs } = useModalA11y(showForm, showFormModalRef, cancelForm);
const editingId = ref<string | null>(null);
const formData = ref<Record<string, any>>({});

// ── 行操作区能力按钮（custom capability + ai action）──
const customActions = computed(() => props.app.capability.customCapabilities || []);
const aiActions = computed(() => props.app.capability.aiActions || []);

// ── AI Action 执行结果展示弹窗 ──
const aiActionVisible = ref(false);
/** U-1: AI Action 结果弹窗 a11y 增强 */
const aiActionModalRef = ref<HTMLElement | null>(null);
const { modalAttrs: aiActionModalAttrs } = useModalA11y(aiActionVisible, aiActionModalRef, closeAIAction);
const aiActionTitle = ref('');
const aiActionContent = ref('');
const aiActionLoading = ref(false);

// ── 删除确认 ──
const confirmVisible = ref(false);
/** U-1: 确认弹窗 a11y 增强 */
const confirmModalRef = ref<HTMLElement | null>(null);
const { modalAttrs: confirmModalAttrs } = useModalA11y(confirmVisible, confirmModalRef, onConfirmCancel);
const confirmMessage = ref('');
let confirmResolve: ((value: boolean) => void) | null = null;

// ── 提示弹窗（替代 alert） ──
const alertVisible = ref(false);
/** U-1: 提示弹窗 a11y 增强 */
const alertModalRef = ref<HTMLElement | null>(null);
const { modalAttrs: alertModalAttrs } = useModalA11y(alertVisible, alertModalRef, onAlertOk);
const alertTitle = ref('');
const alertMessageVal = ref('');

/** 列表视图配置 */
const listView = computed(() => props.app.layout.views.find(v => v.type === 'list'));

/** 默认显示字段 */
const listFields = computed(() => listView.value?.listFields ?? []);

/** 当前应用的字段定义 */
const fields = computed(() => props.app.schema.fields);

/** 是否显示表单组件 */
const hasFormWidget = computed(() => widgetRegistry.getViewWidget('Form') !== null);

// ── 视图切换状态 ──

/** 当前选中视图 ID，默认取第一个视图 */
const currentViewId = ref<string>(props.app.layout.views[0]?.id ?? '');

/** 当前视图定义 */
const currentView = computed<ViewDef | undefined>(() =>
  props.app.layout.views.find(v => v.id === currentViewId.value)
);

/** 当前视图类型 */
const currentViewType = computed(() => currentView.value?.type ?? 'list');

/** 是否为列表视图 */
const isListView = computed(() => currentViewType.value === 'list');

/** 看板分组字段：优先用视图配置，否则取首个 enum 字段 */
const kanbanGroupField = computed(() => {
  if (currentView.value?.kanbanColumnField) {
    return currentView.value.kanbanColumnField;
  }
  return fields.value.find(f => f.type === 'enum')?.id ?? '';
});

/** 统计配置：取视图配置，无则生成默认（对 number 字段求 sum） */
const statisticsConfig = computed(() => {
  if (currentView.value?.statistics && currentView.value.statistics.length > 0) {
    return currentView.value.statistics;
  }
  // 默认：对每个 number 字段求 sum
  return fields.value
    .filter(f => f.type === 'number')
    .map(f => ({ fieldId: f.id, aggregator: 'sum' as const, label: `${f.label} 总计` }));
});

/** 图表视图配置：图表类型 + 分组字段 + chartConfig（推荐） */
const chartConfig = computed(() => ({
  chartType: currentView.value?.chartType ?? 'bar',
  groupField: currentView.value?.groupField,
  chartConfig: currentView.value?.chartConfig,
}));

/** 时间线视图配置：时间字段 + 标题字段 + 描述字段 */
const timelineConfig = computed(() => ({
  // 时间字段：优先用视图配置，否则取首个 date/datetime 字段
  timeField: currentView.value?.timeField
    ?? fields.value.find(f => f.type === 'datetime' || f.type === 'date')?.id
    ?? '',
  // 标题字段：优先用视图配置，否则取首个 string 字段
  titleField: currentView.value?.titleField
    ?? fields.value.find(f => f.type === 'string')?.id
    ?? '',
  descField: currentView.value?.descField,
}));

/** 判断是否为 emoji（非纯 ASCII 字符串） */
function isEmoji(str: string): boolean {
  return !/^[a-zA-Z0-9_]+$/.test(str);
}

/** 获取应用图标（icon 为 lucide 图标名时显示默认 emoji） */
function getAppIcon(icon: string | undefined): string {
  if (!icon) return '📦';
  return isEmoji(icon) ? icon : '📦';
}

/**
 * 工具栏按钮列表（配置驱动）
 *
 * 优先取当前视图的 toolbar 配置；未配置时使用默认按钮（仅列表视图有"新建"）。
 * 按钮 id 通过 onToolbarAction 路由到对应方法。
 */
const toolbarActions = computed<ToolbarAction[]>(() => {
  const cfg = currentView.value?.toolbar;
  if (cfg && cfg.actions && cfg.actions.length > 0) {
    return cfg.actions;
  }
  // 默认按钮：仅列表视图有"新建"
  if (isListView.value) {
    return [{ id: 'create', label: '新建', icon: '+', variant: 'primary' as const }];
  }
  return [];
});

/** 工具栏按钮事件路由 */
function onToolbarAction(actionId: string) {
  switch (actionId) {
    case 'create':
      openCreateForm();
      break;
    default:
      console.warn(`[RuntimeView] 未知的工具栏动作: ${actionId}`);
  }
}

/** 执行自定义能力（由行操作区的 custom 按钮触发，直接传入记录） */
async function executeCustomCapability(capabilityId: string, row: Record<string, any>) {
  try {
    const result = await window.electron.aaa.executeCustomCapability(
      props.app.id,
      capabilityId,
      row.id,
    );
    const dataStr = result.data ? JSON.stringify(result.data, null, 2) : '（无返回数据）';
    showAlert('能力执行成功', dataStr);
    await loadData();
    if (!isListView.value) {
      await loadAllRows();
    }
  } catch (err: any) {
    showAlert('能力执行失败', err.message ?? String(err));
  }
}

/** 执行 AI Action（由行操作区的 ai action 按钮触发，直接传入记录） */
async function executeAIAction(actionId: string, row: Record<string, any>) {
  const action = aiActions.value.find((a) => a.id === actionId);
  if (!action) {
    showAlert('AI Action 不存在', `未找到 ID 为「${actionId}」的 AI Action`);
    return;
  }

  // 打开 loading 弹窗
  aiActionVisible.value = true;
  aiActionTitle.value = action.buttonLabel;
  aiActionContent.value = '';
  aiActionLoading.value = true;

  try {
    const result = await window.electron.aaa.executeAIAction(
      props.app.id,
      actionId,
      row.id,
    );
    aiActionContent.value = result.content ?? '（无返回内容）';
    // 若有 outputMapping 则说明已回填，刷新数据
    if (action.outputMapping && Object.keys(action.outputMapping).length > 0) {
      await loadData();
      if (!isListView.value) {
        await loadAllRows();
      }
    }
  } catch (err: any) {
    aiActionContent.value = `[执行失败] ${err.message ?? String(err)}`;
  } finally {
    aiActionLoading.value = false;
  }
}

/** 关闭 AI Action 结果弹窗 */
function closeAIAction() {
  aiActionVisible.value = false;
}

/**
 * 是否启用虚拟滚动
 *
 * 策略：当 pageSize > 50 时自动启用 Table 的虚拟滚动模式，
 * 避免大数据量下一次渲染上千个 DOM 节点导致卡顿。
 */
const virtualScrollEnabled = computed(() => pageSize.value > 50);

/** 加载数据 */
async function loadData() {
  loading.value = true;
  try {
    const options: QueryOptions = {
      page: currentPage.value,
      pageSize: pageSize.value,
    };
    if (searchKeyword.value.trim()) {
      options.fullText = searchKeyword.value.trim();
    }
    const result = await window.electron.aaa.crud.query(props.app.id, options);
    rows.value = result.rows || [];
    total.value = result.total || 0;
  } catch (err: any) {
    console.error('[RuntimeView] 加载数据失败:', err);
    rows.value = [];
    total.value = 0;
  } finally {
    loading.value = false;
  }
}

/**
 * 加载全量数据（用于看板/画廊/统计/图表/时间线视图）
 *
 * 这些视图需要基于全量数据展示，不能使用分页数据。
 * 拉取较大 pageSize（10000）以覆盖大多数场景。
 * 搜索关键字和视图级 filter 会同步应用。
 */
async function loadAllRows() {
  allRowsLoading.value = true;
  try {
    const options: QueryOptions = {
      page: 1,
      pageSize: 10000,
    };
    // 视图级 filter：注入到 QueryOptions.where（等值条件）
    if (currentView.value?.filter) {
      options.where = { ...currentView.value.filter };
    }
    if (searchKeyword.value.trim()) {
      options.fullText = searchKeyword.value.trim();
    }
    const result = await window.electron.aaa.crud.query(props.app.id, options);
    allRows.value = result.rows || [];
    allRowsTotal.value = result.total || 0;
  } catch (err: any) {
    console.error('[RuntimeView] 加载全量数据失败:', err);
    allRows.value = [];
    allRowsTotal.value = 0;
  } finally {
    allRowsLoading.value = false;
  }
}

/**
 * 非列表视图数据是否被截断
 *
 * H4 修复：loadAllRows 用 pageSize:10000 拉取，超 1 万行的应用数据会被截断。
 * 当 result.total > allRows.length 时，统计/看板/画廊基于不完整数据，需提示用户。
 */
const isAllRowsTruncated = computed(() =>
  !isListView.value && allRowsTotal.value > allRows.value.length
);

/**
 * 非列表视图使用的数据源
 *
 * 优先使用全量数据；若全量数据未加载（空数组），会触发一次加载。
 */
const viewRows = computed(() => {
  if (isListView.value) return rows.value;
  return allRows.value;
});

/** 非列表视图的 loading 状态 */
const viewLoading = computed(() => {
  if (isListView.value) return loading.value;
  return allRowsLoading.value;
});

/** 搜索 */
function onSearch(keyword: string) {
  searchKeyword.value = keyword;
  currentPage.value = 1;
  loadData();
  // 非列表视图也需要刷新全量数据
  if (!isListView.value) {
    loadAllRows();
  }
}

/** 翻页：Pagination 触发 page-change 时调用 */
function onPageChange(page: number) {
  currentPage.value = page;
  loadData();
}

/** 每页条数变化：重置到第一页并重新加载 */
function onPageSizeChange(size: number) {
  pageSize.value = size;
  currentPage.value = 1;
  loadData();
}

/** 打开创建表单 */
function openCreateForm() {
  editingId.value = null;
  formData.value = {};
  showForm.value = true;
}

/** 打开编辑表单 */
function openEditForm(row: Record<string, any>) {
  editingId.value = row.id;
  formData.value = { ...row };
  showForm.value = true;
}

/**
 * 净化数据以便通过 Electron IPC 传输
 *
 * 根因：Vue 3 的 ref 会深度代理对象/数组。query 返回的 row 被赋给 rows.value
 * 后变成 reactive Proxy；openEditForm 用 { ...row } 浅拷贝时，嵌套的对象/数组
 * （如 multi-enum、tag、json、multiple-relation 字段值）仍是 reactive Proxy。
 * Electron 的结构化克隆算法无法克隆 Proxy，会抛出 "An object could not be cloned"。
 *
 * 解法：toRaw 剥离顶层 Proxy，JSON 序列化剥离所有深层 Proxy，得到纯数据对象。
 * 对 base64 字符串、普通对象/数组均安全；undefined 会被丢弃（AAA 字段应为 null 而非 undefined）。
 */
function sanitizeForIPC(value: Record<string, any>): Record<string, any> {
  return JSON.parse(JSON.stringify(toRaw(value)));
}

/** 提交表单 */
async function submitForm() {
  try {
    // 提交前净化：剥离 Vue 响应式 Proxy，确保可被 Electron IPC 结构化克隆
    const payload = sanitizeForIPC(formData.value);
    if (editingId.value) {
      await window.electron.aaa.crud.update(props.app.id, editingId.value, payload);
    } else {
      await window.electron.aaa.crud.create(props.app.id, payload);
    }
    showForm.value = false;
    await loadData();
    // 若当前在非列表视图，同步刷新全量数据
    if (!isListView.value) {
      await loadAllRows();
    }
  } catch (err: any) {
    showAlert('保存失败', err.message);
  }
}

/** 取消表单 */
function cancelForm() {
  showForm.value = false;
}

/** 删除记录 */
async function onDelete(row: Record<string, any>) {
  const confirmed = await showConfirm(`确定要删除此记录吗？此操作不可撤销。`);
  if (!confirmed) return;
  try {
    await window.electron.aaa.crud.delete(props.app.id, row.id);
    await loadData();
    if (!isListView.value) {
      await loadAllRows();
    }
  } catch (err: any) {
    showAlert('删除失败', err.message);
  }
}

/** 显示确认弹窗 */
function showConfirm(message: string): Promise<boolean> {
  confirmMessage.value = message;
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

/** 显示提示弹窗（替代 alert） */
function showAlert(title: string, message: string) {
  alertTitle.value = title;
  alertMessageVal.value = message;
  alertVisible.value = true;
}

function onAlertOk() {
  alertVisible.value = false;
}

/** 更新表单字段 */
function updateFormData(data: Record<string, any>) {
  formData.value = data;
}

// ── AI 能力 ──（已移除内置 AI 问答/总结，改为 AI Action 机制，见 executeAIAction）

onMounted(() => {
  loadData();
  // 预加载全量数据（若初始视图非列表视图则立即需要）
  if (!isListView.value) {
    loadAllRows();
  }
});

/**
 * 监听视图切换：切换到非列表视图时，按需加载全量数据
 *
 * 策略：仅在 allRows 为空时触发加载，避免重复请求。
 * 搜索关键字变化时，列表视图走 loadData 分页，非列表视图需要重新 loadAllRows。
 */
watch(currentViewId, (newId) => {
  // 非列表视图切换时需要全量数据；不同视图可能有不同的 filter，需重新加载
  if (!isListView.value) {
    loadAllRows();
  }
});

/**
 * 监听应用更新（H7 修复）
 *
 * 当应用 schema/layout/capability 被更新（通过 aaa:update-app 或导入）后，
 * RuntimeShell 会重新加载 apps 列表，currentApp computed 返回新引用，
 * 触发此 watch。
 *
 * 处理：
 * 1. 校验 currentViewId 是否仍存在于新 layout，不存在则重置到首个视图
 *    （避免 schema 变更删除视图后，currentViewId 指向无效视图导致界面错乱）
 * 2. 刷新分页数据 + 全量数据（schema 字段变更后旧数据缓存失效）
 */
watch(() => props.app, (newApp) => {
  // 校验当前视图是否仍存在于新 layout
  const viewExists = newApp.layout.views.some(v => v.id === currentViewId.value);
  if (!viewExists) {
    currentViewId.value = newApp.layout.views[0]?.id ?? '';
  }
  // 刷新分页数据
  loadData();
  // 刷新全量数据（非列表视图需要）
  if (!isListView.value) {
    loadAllRows();
  }
});
</script>

<template>
  <div class="runtime-view">
    <!-- 顶部栏 -->
    <div class="view-topbar">
      <button class="back-btn" type="button" @click="emit('back')">← 返回</button>
      <div class="view-brand">
        <span class="app-icon">{{ getAppIcon(app.icon) }}</span>
        <div class="brand-text">
          <span class="brand-label">{{ app.schema.name }}</span>
          <h2>{{ app.name }}</h2>
        </div>
      </div>
      <div class="topbar-actions">
        <Toolbar flat :actions="toolbarActions" @action="onToolbarAction" />
      </div>
    </div>

    <!-- 搜索栏（仅列表视图显示） -->
    <div v-if="isListView" class="view-toolbar">
      <SearchBar
        v-model="searchKeyword"
        placeholder="搜索..."
        @search="onSearch"
      />
    </div>

    <!-- 视图切换标签 -->
    <div v-if="app.layout.views.length > 1" class="view-tabs">
      <button
        v-for="view in app.layout.views"
        :key="view.id"
        class="view-tab"
        :class="{ active: view.id === currentViewId }"
        type="button"
        @click="currentViewId = view.id"
      >{{ view.name }}</button>
    </div>

    <!-- 数据截断提示（非列表视图数据量超过 10000 条上限时显示） -->
    <div v-if="isAllRowsTruncated" class="truncation-banner">
      ⚠️ 数据量超过 {{ allRows.length }} 条上限，当前仅显示前 {{ allRows.length }} 条（共 {{ allRowsTotal }} 条），统计/分组结果可能不准确
    </div>

    <!-- 列表视图：SearchBar + Table + Pagination -->
    <template v-if="isListView">
      <div class="view-content">
        <Table
          :rows="rows"
          :fields="fields"
          :list-fields="listFields"
          :loading="loading"
          show-actions
          :custom-actions="customActions"
          :ai-actions="aiActions"
          :virtual-scroll="virtualScrollEnabled"
          @edit="openEditForm"
          @delete="onDelete"
          @custom-action="({ capabilityId, row }) => executeCustomCapability(capabilityId, row)"
          @ai-action="({ actionId, row }) => executeAIAction(actionId, row)"
        />
      </div>

      <div class="view-pagination">
        <Pagination
          v-model="currentPage"
          :total="total"
          :page-size="pageSize"
          show-size-selector
          :size-options="[10, 20, 50, 100, 500]"
          @page-change="onPageChange"
          @update:page-size="onPageSizeChange"
        />
      </div>
    </template>

    <!-- 画廊视图 -->
    <div v-else-if="currentViewType === 'gallery'" class="view-content">
      <Gallery
        :rows="viewRows"
        :fields="fields"
        :loading="viewLoading"
        :cover-field="currentView?.coverField"
        :title-field="currentView?.titleField"
        :subtitle-field="currentView?.subtitleField"
        :custom-actions="customActions"
        :ai-actions="aiActions"
        @edit="openEditForm"
        @delete="onDelete"
        @custom-action="({ capabilityId, row }) => executeCustomCapability(capabilityId, row)"
        @ai-action="({ actionId, row }) => executeAIAction(actionId, row)"
      />
    </div>

    <!-- 看板视图 -->
    <div v-else-if="currentViewType === 'kanban'" class="view-content">
      <div v-if="!kanbanGroupField" class="view-empty">
        看板视图需要至少一个 enum 类型字段。请在应用中添加 enum 字段，或在视图配置中指定 kanbanColumnField。
      </div>
      <Kanban
        v-else
        :rows="viewRows"
        :fields="fields"
        :group-field="kanbanGroupField"
        :loading="viewLoading"
        :custom-actions="customActions"
        :ai-actions="aiActions"
        @edit="openEditForm"
        @custom-action="({ capabilityId, row }) => executeCustomCapability(capabilityId, row)"
        @ai-action="({ actionId, row }) => executeAIAction(actionId, row)"
      />
    </div>

    <!-- 统计视图 -->
    <div v-else-if="currentViewType === 'statistics'" class="view-content">
      <Statistics
        :rows="viewRows"
        :fields="fields"
        :statistics="statisticsConfig"
      />
    </div>

    <!-- 图表视图（H3：补渲染分支，消费 Chart Widget） -->
    <div v-else-if="currentViewType === 'chart'" class="view-content">
      <Chart
        :rows="viewRows"
        :fields="fields"
        :statistics="statisticsConfig"
        :chart-type="chartConfig.chartType"
        :group-field="chartConfig.groupField"
        :chart-config="chartConfig.chartConfig"
      />
    </div>

    <!-- 时间线视图（H3：补渲染分支，消费 Timeline Widget） -->
    <div v-else-if="currentViewType === 'timeline'" class="view-content">
      <div v-if="!timelineConfig.timeField" class="view-empty">
        时间线视图需要至少一个 date 或 datetime 类型字段。请在应用中添加时间字段，或在视图配置中指定 timeField。
      </div>
      <Timeline
        v-else
        :rows="viewRows"
        :fields="fields"
        :time-field="timelineConfig.timeField"
        :title-field="timelineConfig.titleField"
        :desc-field="timelineConfig.descField"
        :loading="viewLoading"
        @edit="openEditForm"
      />
    </div>

    <!-- 表单弹窗 -->
    <Teleport to="body">
      <div v-if="showForm" class="modal-overlay" @click.self="cancelForm">
        <div class="modal-card" ref="showFormModalRef" v-bind="showFormModalAttrs">
          <div class="modal-header">
            <h3>{{ editingId ? '编辑记录' : '新建记录' }}</h3>
            <button class="modal-close" type="button" @click="cancelForm">✕</button>
          </div>
          <div class="modal-body">
            <Form
              v-if="hasFormWidget"
              :modelValue="formData"
              @update:modelValue="updateFormData"
              :schema="app.schema"
              :show-actions="false"
            />
            <p v-else class="form-unavailable">Form Widget 未注册</p>
          </div>
          <div class="modal-actions">
            <button class="btn-cancel" type="button" @click="cancelForm">取消</button>
            <button class="btn-save" type="button" @click="submitForm">
              {{ editingId ? '保存' : '创建' }}
            </button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- 删除确认弹窗 -->
    <Teleport to="body">
      <div v-if="confirmVisible" class="modal-overlay" @click.self="onConfirmCancel">
        <div class="modal-card confirm-card" ref="confirmModalRef" v-bind="confirmModalAttrs">
          <div class="modal-header">
            <h3>确认删除</h3>
          </div>
          <div class="modal-body">{{ confirmMessage }}</div>
          <div class="modal-actions">
            <button class="btn-cancel" type="button" @click="onConfirmCancel">取消</button>
            <button class="btn-danger" type="button" @click="onConfirmOk">确认删除</button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- 提示弹窗（替代 alert） -->
    <Teleport to="body">
      <div v-if="alertVisible" class="modal-overlay" @click.self="onAlertOk">
        <div class="modal-card confirm-card" ref="alertModalRef" v-bind="alertModalAttrs">
          <div class="modal-header">
            <h3>{{ alertTitle }}</h3>
            <button class="modal-close" @click="onAlertOk">✕</button>
          </div>
          <div class="modal-body">{{ alertMessageVal }}</div>
          <div class="modal-actions">
            <button class="btn-save" @click="onAlertOk">确定</button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- AI Action 结果弹窗 -->
    <Teleport to="body">
      <div v-if="aiActionVisible" class="modal-overlay" @click.self="closeAIAction">
        <div class="modal-card ai-action-modal" ref="aiActionModalRef" v-bind="aiActionModalAttrs">
          <div class="modal-header">
            <h3>✨ {{ aiActionTitle }}</h3>
            <button class="modal-close" type="button" @click="closeAIAction">✕</button>
          </div>
          <div class="modal-body">
            <div v-if="aiActionLoading" class="ai-action-loading">
              <span class="loading-dot"></span>
              <span class="loading-dot"></span>
              <span class="loading-dot"></span>
              <p>AI 正在生成...</p>
            </div>
            <div v-else class="ai-action-content">{{ aiActionContent }}</div>
          </div>
          <div class="modal-actions">
            <button class="btn-cancel" type="button" @click="closeAIAction">关闭</button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
/* 布局骨架（阶段3 页头范式归一）：视图顶 padding-top 38px 精确让位浮层 TitleBar，
   左右留白由 App main-content 28px 统一提供，视图内部各层左右归零 */
.runtime-view {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding-top: 38px;
}

/* 页头范式：20px 顶距 + 14px 底距 + 底部分隔线（与 MemoView/NoteVaultView 同规格） */
.view-topbar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 20px 0 14px;
  border-bottom: 1px solid var(--border);
  gap: 16px;
}

.back-btn {
  background: none;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  color: var(--text);
  padding: 6px 12px;
  cursor: pointer;
  font-size: var(--fs-base);
  transition: background 0.15s;
}

.back-btn:hover {
  background: var(--hover);
}

.view-brand {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: 1;
}

.app-icon {
  font-size: var(--fs-2xl);
}

.brand-text {
  display: flex;
  flex-direction: column;
}

.brand-label {
  font-size: var(--fs-xs);
  letter-spacing: 1.5px;
  text-transform: uppercase;
  color: var(--text-3); /* 与 MemoView 等 brand-label 同色阶 */
}

/* 页头标题：18px · 500 字重（页头范式定型值，与各列表页一致） */
.view-brand h2 {
  margin: 0;
  font-size: var(--fs-xl);
  font-weight: 500;
  color: var(--text);
}

.view-toolbar {
  flex-shrink: 0;
  padding: 12px 0; /* 左右归零，横向留白统一由 App main-content 提供 */
}

/* 视图切换标签 */
.view-tabs {
  flex-shrink: 0;
  display: flex;
  gap: 4px;
  padding: 0;
  border-bottom: 1px solid var(--border);
}

/* 数据截断提示 banner */
.truncation-banner {
  flex-shrink: 0;
  padding: 8px 0;
  background: var(--warn-bg, rgba(246, 168, 54, 0.12));
  color: var(--warn-text);
  font-size: var(--fs-sm);
  text-align: center;
  border-bottom: 1px solid var(--warn-border, rgba(246, 168, 54, 0.3));
}

.view-tab {
  padding: 8px 16px;
  background: none;
  border: none;
  border-bottom: 2px solid transparent;
  color: var(--text-2);
  font-size: var(--fs-base);
  cursor: pointer;
  transition: color 0.15s, border-color 0.15s;
}

.view-tab:hover {
  color: var(--text);
}

.view-tab.active {
  color: var(--accent);
  border-bottom-color: var(--accent);
  font-weight: 500;
}

.view-content {
  flex: 1;
  overflow-y: auto;
  padding: 0;
}

.view-empty {
  padding: 48px 0;
  text-align: center;
  color: var(--text-2);
  font-size: var(--fs-md);
  line-height: 1.7;
}

.view-pagination {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 12px 0;
  border-top: 1px solid var(--border);
  font-size: var(--fs-base);
  color: var(--text-2);
}

/* 弹窗样式 */
.modal-overlay {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: var(--z-modal);
}

.modal-card {
  background: var(--panel);
  border-radius: var(--radius-lg);
  width: 90%;
  max-width: 600px;
  max-height: 80vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.modal-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 16px 20px;
  border-bottom: 1px solid var(--border);
}

.modal-header h3 {
  font-size: var(--fs-lg);
  color: var(--text);
}

.modal-close {
  background: none;
  border: none;
  color: var(--text-2);
  cursor: pointer;
  font-size: var(--fs-lg);
}

.modal-body {
  flex: 1;
  overflow-y: auto;
  padding: 20px;
}

.modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 20px;
  border-top: 1px solid var(--border);
}

.btn-cancel {
  background: var(--chip-bg);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  color: var(--text);
  padding: 8px 16px;
  cursor: pointer;
  font-size: var(--fs-md);
}

.btn-save {
  background: var(--accent);
  color: var(--bg);
  border: none;
  border-radius: var(--radius-md);
  padding: 8px 16px;
  cursor: pointer;
  font-size: var(--fs-md);
}

.btn-danger {
  background: var(--danger);
  color: #fff;
  border: none;
  border-radius: var(--radius-md);
  padding: 8px 16px;
  cursor: pointer;
  font-size: var(--fs-md);
}

.form-unavailable {
  color: var(--text-2);
  text-align: center;
  padding: 32px;
}

/* 顶部栏操作区 */
.topbar-actions {
  display: flex;
  gap: 8px;
  align-items: center;
}

/* AI Action 结果展示弹窗 */
.ai-action-modal {
  max-width: 560px;
}

.ai-action-loading {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 32px;
  gap: 12px;
  color: var(--text-2);
}

.ai-action-loading p {
  font-size: var(--fs-base);
}

.loading-dot {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--accent);
  margin: 0 3px;
  animation: dot-bounce 1.4s infinite ease-in-out;
}

.loading-dot:nth-child(2) {
  animation-delay: 0.2s;
}

.loading-dot:nth-child(3) {
  animation-delay: 0.4s;
}

@keyframes dot-bounce {
  0%, 80%, 100% {
    transform: scale(0.6);
    opacity: 0.4;
  }
  40% {
    transform: scale(1);
    opacity: 1;
  }
}

.ai-action-content {
  font-size: var(--fs-md);
  line-height: 1.7;
  color: var(--text);
  white-space: pre-wrap;
}
</style>
