<script setup lang="ts">
/**
 * TaskWorkspace — 任务工作空间主容器
 *
 * 职责：
 * 1. 作为侧边栏「任务工作空间」入口的顶层组件
 * 2. 左侧：TaskList（任务列表）
 * 3. 右侧：TaskWorkbench（任务工作台）或 TaskCreator（创建任务）
 * 4. 管理任务列表的加载、选中、创建、删除、归档、完成
 *
 * 布局：
 * ┌──────────────┬──────────────────────────────┐
 * │              │                              │
 * │   TaskList   │   TaskWorkbench / Creator    │
 * │   (280px)    │      (flex: 1)               │
 * │              │                              │
 * └──────────────┴──────────────────────────────┘
 *
 * 设计要点：
 * - Widget 注册在 onMounted 中触发（registerTaskWorkspaceWidgets 幂等）
 * - 任务列表只在 active 状态时默认展示，归档任务通过状态过滤查看
 * - 创建任务后自动选中并切换到工作台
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
    <!-- 左侧：任务列表 -->
    <aside class="tw-sidebar">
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

    <!-- 右侧：工作台 / 创建器 / 空态 -->
    <section class="tw-main">
      <!-- 创建任务时的加载遮罩（独立于 v-if 链，覆盖在内容上方） -->
      <div v-if="loading && creating" class="tw-creating-overlay">
        <div class="tw-creating-spinner"></div>
        <p class="tw-creating-text">正在创建任务并启动 Agent...</p>
        <p class="tw-creating-subtext">Agent 即将开始生成第一帧</p>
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

      <!-- 空态 -->
      <div v-else class="tw-welcome">
        <div class="tw-welcome-icon">🎯</div>
        <h2 class="tw-welcome-title">任务工作空间</h2>
        <p class="tw-welcome-desc">
          围绕一个任务持续组织 Agent 的工作过程。
        </p>
        <p class="tw-welcome-hint">
          从左侧选择一个任务，或点击「新建任务」开始。
        </p>
        <button class="tw-welcome-btn" @click="handleCreate">+ 新建任务</button>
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
.tw-container {
  display: flex;
  width: 100%;
  height: 100%;
  overflow: hidden;
  /* 顶部留白，与备忘录模块保持一致，避免内容紧贴顶栏 */
  padding-top: 48px;
}

/* 左侧任务列表 */
.tw-sidebar {
  width: 280px;
  flex-shrink: 0;
  border-right: 1px solid var(--border);
  overflow: hidden;
}

/* 右侧主区 */
.tw-main {
  flex: 1;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  position: relative; /* 为创建遮罩提供定位基准 */
}

/* 创建任务时的加载遮罩 */
.tw-creating-overlay {
  position: absolute;
  inset: 0;
  background: rgba(255, 255, 255, 0.92);
  backdrop-filter: blur(4px);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  z-index: var(--z-dropdown);
}

.tw-creating-spinner {
  width: 44px;
  height: 44px;
  border: 3px solid rgba(59, 130, 246, 0.2);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: tw-creating-spin 0.8s linear infinite;
}

@keyframes tw-creating-spin {
  to { transform: rotate(360deg); }
}

.tw-creating-text {
  font-size: var(--fs-md);
  font-weight: 600;
  color: var(--text);
  margin: 0;
}

.tw-creating-subtext {
  font-size: var(--fs-sm);
  color: var(--text-2);
  margin: 0;
}

/* 空态欢迎页 */
.tw-welcome {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 40px 20px;
  color: var(--text-2);
  gap: 8px;
}

.tw-welcome-icon {
  font-size: 56px;
  margin-bottom: 12px;
  opacity: 0.6;
}

.tw-welcome-title {
  font-size: var(--fs-2xl);
  font-weight: 600;
  color: var(--text);
  margin: 0;
}

.tw-welcome-desc {
  font-size: var(--fs-md);
  margin: 0;
}

.tw-welcome-hint {
  font-size: var(--fs-base);
  margin: 0 0 20px;
  opacity: 0.8;
}

.tw-welcome-btn {
  padding: 10px 20px;
  border-radius: var(--radius-md);
  border: none;
  background: var(--accent);
  color: #fff;
  font-size: var(--fs-md);
  cursor: pointer;
  transition: filter 0.15s;
}

.tw-welcome-btn:hover {
  filter: brightness(1.1);
}

/* 窄屏：侧边栏隐藏为抽屉（简化处理：保持固定宽度但整体可滚动） */
@media (max-width: 720px) {
  .tw-sidebar {
    width: 220px;
  }
}

/* ===== 告警对话框（Teleport 到 body，避免 Electron 焦点控制问题） ===== */
.tw-alert-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: var(--z-overlay);
  animation: tw-alert-fade-in 0.2s ease;
}

.tw-alert-dialog {
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  padding: 24px;
  max-width: 400px;
  width: 90%;
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.2);
}

.tw-alert-message {
  font-size: var(--fs-md);
  line-height: 1.6;
  color: var(--text);
  margin: 0 0 20px;
  word-break: break-word;
}

.tw-alert-actions {
  display: flex;
  justify-content: flex-end;
}

.tw-alert-btn {
  padding: 8px 20px;
  border-radius: var(--radius-md);
  border: none;
  background: var(--accent);
  color: #fff;
  font-size: var(--fs-base);
  cursor: pointer;
  transition: filter 0.15s;
}

.tw-alert-btn:hover {
  filter: brightness(1.1);
}

@keyframes tw-alert-fade-in {
  from { opacity: 0; }
  to { opacity: 1; }
}
</style>
