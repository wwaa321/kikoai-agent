<script setup lang="ts">
/**
 * RuntimeShell — AAA Runtime 管理界面外壳
 *
 * 维护应用列表与当前选中应用的状态，实现"应用列表 ↔ 应用运行时"切换。
 * 不依赖 App.vue 路由，内部通过 currentAppId 状态切换视图。
 *
 * 监听 aaa:app-registered / aaa:app-unregistered 事件实时刷新列表。
 *
 * 所有确认/提示均使用模态窗口（不使用 confirm/alert），
 * 避免原生弹窗导致聊天输入框失焦。
 */
import { ref, computed, onMounted, onUnmounted } from 'vue';
import type { AAAApp } from './types';
import AppGallery from './AppGallery.vue';
import RuntimeView from './RuntimeView.vue';
import { registerBuiltinWidgets } from '../widgets';
import { useModalA11y } from '../composables/useModalA11y';

// 注册预置 Widget（确保 Form 等视图 Widget 可用）
registerBuiltinWidgets();

// ── 状态 ──
const apps = ref<AAAApp[]>([]);
const currentAppId = ref<string | null>(null);
const loading = ref(false);

// ── 计算属性 ──
const currentApp = computed(() =>
  apps.value.find(a => a.id === currentAppId.value) ?? null
);

// ── 模态窗口状态 ──
const confirmVisible = ref(false);
/** U-1: 确认弹窗 a11y 增强（焦点陷阱/Esc/焦点转移） */
const confirmModalRef = ref<HTMLElement | null>(null);
const { modalAttrs: confirmModalAttrs } = useModalA11y(confirmVisible, confirmModalRef, onConfirmCancel);
const confirmTitle = ref('');
const confirmMessage = ref('');
const confirmDanger = ref(false);
let confirmResolve: ((value: boolean) => void) | null = null;

const alertVisible = ref(false);
/** U-1: 提示弹窗 a11y 增强 */
const alertModalRef = ref<HTMLElement | null>(null);
const { modalAttrs: alertModalAttrs } = useModalA11y(alertVisible, alertModalRef, onAlertOk);
const alertTitle = ref('');
const alertMessage = ref('');

/** 显示确认弹窗，返回 Promise 等待用户操作 */
function showConfirm(title: string, message: string, danger = false): Promise<boolean> {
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

/** 显示提示弹窗（替代 alert） */
function showAlert(title: string, message: string) {
  alertTitle.value = title;
  alertMessage.value = message;
  alertVisible.value = true;
}

function onAlertOk() {
  alertVisible.value = false;
}

// ── 方法 ──

/** 加载应用列表 */
async function loadApps() {
  loading.value = true;
  try {
    apps.value = await window.electron.aaa.listApps();
  } catch (err) {
    console.error('[RuntimeShell] 加载应用列表失败:', err);
    apps.value = [];
  } finally {
    loading.value = false;
  }
}

/** 选择应用 */
function selectApp(app: AAAApp) {
  currentAppId.value = app.id;
}

/** 返回应用列表 */
function backToGallery() {
  currentAppId.value = null;
}

/** 删除应用 */
async function deleteApp(appId: string) {
  const ok = await showConfirm('删除应用', '确定要删除此应用及其全部数据吗？此操作不可撤销。', true);
  if (!ok) return;
  try {
    await window.electron.aaa.deleteApp(appId);
    if (currentAppId.value === appId) {
      currentAppId.value = null;
    }
    await loadApps();
  } catch (err: any) {
    showAlert('删除失败', `删除应用失败: ${err.message}`);
  }
}

/**
 * 切换单个应用的 Agent 工具暴露开关
 *
 * 停用后该应用的 6 个 CRUD 工具不对 Agent 可见（省上下文 token），
 * 前端运行时不受影响。成功后刷新列表以同步卡片徽章状态。
 */
async function toggleAgentTools(app: AAAApp, enabled: boolean) {
  try {
    await window.electron.aaa.setAppToolsEnabled(app.id, enabled);
    await loadApps();
  } catch (err: any) {
    showAlert('操作失败', `更新应用「${app.name}」的 Agent 工具开关失败: ${err.message}`);
  }
}

// ── 事件监听 ──
function onAppRegistered() {
  loadApps();
}

function onAppUnregistered() {
  loadApps();
}

function onAppUpdated() {
  loadApps();
}

onMounted(() => {
  loadApps();
  window.electron.aaa.onAppRegistered(onAppRegistered);
  window.electron.aaa.onAppUnregistered(onAppUnregistered);
  window.electron.aaa.onAppUpdated(onAppUpdated);
});

onUnmounted(() => {
  window.electron.aaa.removeListeners();
});
</script>

<template>
  <div class="aaa-runtime-shell">
    <RuntimeView
      v-if="currentApp"
      :app="currentApp"
      @back="backToGallery"
    />
    <AppGallery
      v-else
      :apps="apps"
      :loading="loading"
      @select="selectApp"
      @delete="deleteApp"
      @toggle-agent-tools="toggleAgentTools"
    />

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
            <button class="btn-danger" @click="onConfirmOk" v-if="confirmDanger">确认删除</button>
            <button class="btn-save" @click="onConfirmOk" v-else>确认</button>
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
          <div class="modal-body">{{ alertMessage }}</div>
          <div class="modal-actions">
            <button class="btn-save" @click="onAlertOk">确定</button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.aaa-runtime-shell {
  height: 100%;
  overflow: hidden;
}

/* 模态窗口 */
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

.confirm-card {
  width: 400px;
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
  font-size: var(--fs-md);
  color: var(--text-2);
  line-height: 1.7;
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

.btn-cancel:hover {
  background: var(--hover);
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

.btn-save:hover {
  opacity: 0.9;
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

.btn-danger:hover {
  opacity: 0.85;
}
</style>
