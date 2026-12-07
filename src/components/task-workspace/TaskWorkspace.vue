<script setup lang="ts">
/**
 * TaskWorkspace — 任务工作空间主容器（工单台）
 *
 * 职责：
 * 1. 作为侧边栏「任务空间」入口的顶层组件
 * 2. 左侧：TaskList（工单夹）
 * 3. 右侧：TaskWorkbench（图纸台）或 TaskCreator（开新工单）
 * 4. 管理任务列表的加载、选中、创建、删除、归档、完成
 *
 * 布局（页内全高双栏，不加外层容器）：
 * ┌──────────────┬──────────────────────────────┐
 * │   工单夹 288  │   图纸台（工单条/工序卡/图纸/   │
 * │              │   页码条/指令行 + 作业日志栏）  │
 * └──────────────┴──────────────────────────────┘
 *
 * 设计要点：
 * - Widget 注册在 onMounted 中触发（registerTaskWorkspaceWidgets 幂等）
 * - 任务列表默认展示全部状态，归档任务通过状态筛选查看
 * - 创建任务后自动选中并切换到工作台
 * - 空态是本屏唯一的实心强调（「开第一张工单」）
 */
import { ref, computed, onMounted } from 'vue';
import type { Task, TaskListItem } from '../../task-workspace/types';
import { registerTaskWorkspaceWidgets } from './widgets';
import TaskList from './TaskList.vue';
import TaskCreator from './TaskCreator.vue';
import TaskWorkbench from './TaskWorkbench.vue';
import { useModalA11y } from '../../composables/useModalA11y';

defineOptions({ name: 'TaskWorkspace' });

/**
 * 获取用户在对话窗口中选择的模型
 *
 * 对话窗口将选中的模型存储在 localStorage 的 `last_model_<providerId>` 键中。
 * 本函数查询当前活跃 Provider 的 ID，然后读取对应的 localStorage 键。
 * 如果读取失败或未找到，返回 undefined（后端会回退到 provider.models[0]）。
 */
async function getPreferredModel(): Promise<string | undefined> {
  try {
    const provider = await window.electron.taskWorkspace.getActiveProvider();
    if (!provider?.id) return undefined;
    const model = localStorage.getItem(`last_model_${provider.id}`);
    return model || undefined;
  } catch {
    return undefined;
  }
}

/** 任务列表 */
const tasks = ref<TaskListItem[]>([]);
/** 当前选中的任务（完整 Task 对象） */
const currentTask = ref<Task | null>(null);
/** 是否处于创建模式 */
const creating = ref(false);
/** TaskCreator 组件引用（用于创建失败时重置提交状态） */
const creatorRef = ref<InstanceType<typeof TaskCreator> | null>(null);
/** 全局加载态 */
const loading = ref(false);

/** 自定义告警对话框状态（替代原生 alert()，遵循项目硬约束：使用 Teleport + 自定义模态窗） */
const alertVisible = ref(false);
/** U-1: 告警弹窗 a11y 增强（焦点陷阱/Esc/焦点转移） */
const alertModalRef = ref<HTMLElement | null>(null);
const { modalAttrs: alertModalAttrs } = useModalA11y(alertVisible, alertModalRef, closeAlert);
const alertMessage = ref('');

/** 显示告警对话框 */
function showAlert(msg: string) {
  alertMessage.value = msg;
  alertVisible.value = true;
}

/** 关闭告警对话框 */
function closeAlert() {
  alertVisible.value = false;
}

/** 右侧面板类型 */
type RightPanel = 'workbench' | 'creator' | 'empty';
const rightPanel = computed<RightPanel>(() => {
  if (creating.value) return 'creator';
  if (currentTask.value) return 'workbench';
  return 'empty';
});

/** 加载任务列表 */
async function loadTasks() {
  try {
    loading.value = true;
    const list = await window.electron.taskWorkspace.listTasks();
    tasks.value = (list as TaskListItem[]) || [];
  } catch (err) {
    console.error('[TaskWorkspace] 加载任务列表失败:', err);
  } finally {
    loading.value = false;
  }
}

/** 选中任务：加载完整 Task 对象 */
async function handleSelectTask(taskId: string) {
  try {
    loading.value = true;
    creating.value = false;
    const task = await window.electron.taskWorkspace.getTask(taskId);
    if (task) {
      currentTask.value = task as Task;
    }
  } catch (err) {
    console.error('[TaskWorkspace] 加载任务详情失败:', err);
  } finally {
    loading.value = false;
  }
}

/** 切换到创建模式 */
function handleCreate() {
  creating.value = true;
  currentTask.value = null;
}

/** 提交创建任务 */
async function handleCreateSubmit(title: string, description: string) {
  try {
    loading.value = true;
    // 获取用户在对话窗口中选择的模型
    const preferredModel = await getPreferredModel();
    // 创建任务（后端会自动触发首帧生成）
    const task = await window.electron.taskWorkspace.createTask(title, description, preferredModel);
    creating.value = false;
    // 刷新任务列表
    await loadTasks();
    // 自动选中新建的任务（TaskWorkbench 挂载后会显示"生成中"状态）
    if (task) {
      currentTask.value = task as Task;
    }
    // 注意：不在此处设置 loading = false
    // TaskWorkbench 会通过 onFrameRendered/onFrameError 事件自行管理 loading 状态
  } catch (err) {
    console.error('[TaskWorkspace] 创建任务失败:', err);
    // 创建失败：重置 TaskCreator 的提交状态，让用户可以重试
    creatorRef.value?.resetSubmitting();
    showAlert(`创建任务失败：${err instanceof Error ? err.message : String(err)}`);
  } finally {
    loading.value = false;
  }
}

/** 取消创建 */
function handleCreateCancel() {
  creating.value = false;
}

/** 删除任务 */
async function handleDeleteTask(taskId: string) {
  try {
    await window.electron.taskWorkspace.deleteTask(taskId);
    // 如果删除的是当前任务，清空选中
    if (currentTask.value?.id === taskId) {
      currentTask.value = null;
    }
    await loadTasks();
  } catch (err) {
    console.error('[TaskWorkspace] 删除任务失败:', err);
    showAlert(`删除失败：${err instanceof Error ? err.message : String(err)}`);
  }
}

/** 完成任务 */
async function handleCompleteTask(taskId: string) {
  try {
    await window.electron.taskWorkspace.completeTask(taskId);
    await loadTasks();
    // 如果完成的是当前任务，刷新详情
    if (currentTask.value?.id === taskId) {
      const updated = await window.electron.taskWorkspace.getTask(taskId);
      if (updated) currentTask.value = updated as Task;
    }
  } catch (err) {
    console.error('[TaskWorkspace] 完成任务失败:', err);
  }
}

/** 归档任务 */
async function handleArchiveTask(taskId: string) {
  try {
    await window.electron.taskWorkspace.archiveTask(taskId);
    // 如果归档的是当前任务，清空选中
    if (currentTask.value?.id === taskId) {
      currentTask.value = null;
    }
    await loadTasks();
  } catch (err) {
    console.error('[TaskWorkspace] 归档任务失败:', err);
  }
}

/** 工作台任务变更后刷新任务列表 */
function handleTaskChanged() {
  loadTasks();
}

onMounted(() => {
  // 注册 Widget（幂等，重复调用无副作用）
  registerTaskWorkspaceWidgets();
  // 加载任务列表
  loadTasks();
});
</script>

<template>
  <div class="tw-container">
    <!-- 左：工单夹 -->
    <aside class="tw-rail">
      <TaskList
        :tasks="tasks"
        :active-task-id="currentTask?.id ?? null"
        :loading="loading"
        @select="handleSelectTask"
        @create="handleCreate"
        @delete="handleDeleteTask"
        @complete="handleCompleteTask"
        @archive="handleArchiveTask"
      />
    </aside>

    <!-- 右：图纸台 / 开新工单 / 空态 -->
    <section class="tw-main">
      <!-- 创建任务时的加载提示（独立于 v-if 链，覆盖在内容上方） -->
      <div v-if="loading && creating" class="tw-creating-overlay">
        <span class="tw-creating-face">[ ⟳ ]</span>
        <p class="tw-creating-text">正在开单并启动 Agent…</p>
        <p class="tw-creating-subtext">Agent 即将交出第一页内容</p>
      </div>

      <!-- 创建器 -->
      <TaskCreator
        v-if="rightPanel === 'creator'"
        ref="creatorRef"
        @create="handleCreateSubmit"
        @cancel="handleCreateCancel"
      />

      <!-- 工作台 -->
      <TaskWorkbench
        v-else-if="rightPanel === 'workbench' && currentTask"
        :key="currentTask.id"
        :task="currentTask"
        @task-changed="handleTaskChanged"
      />

      <!-- 空态：图纸台还空着 -->
      <div v-else class="tw-empty">
        <span class="tw-empty-face">[ ⌗ ]</span>
        <span class="tw-empty-title">图纸台还空着</span>
        <span class="tw-empty-hint">
          一条工单推进一件事：描述目标后，Agent 会一页页交出可点的内容页——不是一段聊天，而是能直接用的阶段成果。
        </span>
        <button class="tw-empty-btn" @click="handleCreate">+ 开第一张工单</button>
      </div>
    </section>

    <!-- 告警对话框（Teleport 到 body，避免 Electron 焦点控制问题） -->
    <Teleport to="body">
      <div v-if="alertVisible" class="tw-alert-overlay" @click.self="closeAlert">
        <div class="tw-alert-dialog" ref="alertModalRef" v-bind="alertModalAttrs">
          <p class="tw-alert-message">{{ alertMessage }}</p>
          <div class="tw-alert-actions">
            <button class="tw-alert-btn" @click="closeAlert">确定</button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
/* 外壳：顶部给 TitleBar 让位；两栏直接落在页面上，不再套一层圆角面板
   （其它模块都是「页面 + 卡片」，模块外面再包一个框属于多余嵌套） */
.tw-container {
  display: flex;
  width: 100%;
  height: 100%;
  min-height: 0;
  padding: 38px 0 0;
  box-sizing: border-box;
}

/* 左侧工单夹：用一条竖线分栏，不给整列铺底色 */
.tw-rail {
  width: 288px;
  flex: none;
  border-right: 1px solid var(--border);
  overflow: hidden;
}

/* 右侧主区 */
.tw-main {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  position: relative; /* 为创建遮罩与窄屏日志浮层提供定位基准 */
}

/* 创建任务时的加载提示 */
.tw-creating-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  background: var(--glass-bg);
  backdrop-filter: blur(3px);
  -webkit-backdrop-filter: blur(3px);
  z-index: var(--z-dropdown);
}

.tw-creating-face {
  font-family: var(--mono);
  font-size: 15px;
  letter-spacing: 0.1em;
  color: var(--text-3);
  animation: tw-face-pulse 1.4s ease-in-out infinite;
}

@keyframes tw-face-pulse {
  0%, 100% { opacity: 0.45; }
  50% { opacity: 1; }
}

.tw-creating-text {
  font-size: 13px;
  font-weight: 500;
  color: var(--text);
  margin: 0;
}

.tw-creating-subtext {
  font-size: 11.5px;
  color: var(--text-3);
  margin: 0;
}

/* 空态：图纸台还空着 */
.tw-empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 7px;
  padding: 40px 20px;
  text-align: center;
}

.tw-empty-face {
  font-family: var(--mono);
  font-size: 15px;
  letter-spacing: 0.1em;
  color: var(--text-3);
}

.tw-empty-title {
  font-size: 13px;
  color: var(--text-2);
}

.tw-empty-hint {
  font-size: 11.5px;
  color: var(--text-3);
  max-width: 380px;
  line-height: 1.7;
}

/* 本屏唯一的实心强调 */
.tw-empty-btn {
  margin-top: 10px;
  height: 32px;
  padding: 0 14px;
  border: 1px solid var(--accent);
  border-radius: var(--r-sm);
  background: var(--accent);
  color: #fff;
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background 0.12s, border-color 0.12s;
}

.tw-empty-btn:hover {
  background: var(--accent-hover);
  border-color: var(--accent-hover);
}

/* 窄屏：工单夹收窄 */
@media (max-width: 1120px) {
  .tw-rail {
    width: 246px;
  }
}

@media (max-width: 980px) {
  .tw-container {
    padding: 34px 0 0;
  }

  .tw-rail {
    width: 212px;
  }
}

/* ===== 告警对话框（Teleport 到 body，避免 Electron 焦点控制问题） ===== */
.tw-alert-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.55);
  backdrop-filter: blur(3px);
  -webkit-backdrop-filter: blur(3px);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: var(--z-overlay);
  animation: tw-alert-fade-in 0.16s ease;
}

.tw-alert-dialog {
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  padding: 20px;
  max-width: 400px;
  width: 90%;
  box-shadow: var(--shadow-modal);
}

.tw-alert-message {
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--text);
  margin: 0 0 18px;
  word-break: break-word;
}

.tw-alert-actions {
  display: flex;
  justify-content: flex-end;
}

.tw-alert-btn {
  height: 30px;
  padding: 0 14px;
  border: 1px solid var(--accent);
  border-radius: var(--r-sm);
  background: var(--accent);
  color: #fff;
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
  transition: background 0.12s, border-color 0.12s;
}

.tw-alert-btn:hover {
  background: var(--accent-hover);
  border-color: var(--accent-hover);
}

@keyframes tw-alert-fade-in {
  from { opacity: 0; }
  to { opacity: 1; }
}
</style>
