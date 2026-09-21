<script setup lang="ts">
/**
 * TaskCreator — 任务创建器
 *
 * 职责：
 * 1. 提供任务标题 + 描述输入表单
 * 2. 校验必填项（标题不能为空）
 * 3. 暴露「创建」「取消」事件给父级
 *
 * 设计要点：
 * - 描述支持多行，Shift+Enter 换行，Enter（在 textarea 中为换行）
 * - 创建按钮在标题为空时禁用
 * - 提交后自动清空表单
 */
import { ref, computed, nextTick } from 'vue';

defineOptions({ name: 'TaskCreator' });

const emit = defineEmits<{
  /** 创建任务 */
  (e: 'create', title: string, description: string): void;
  /** 取消创建 */
  (e: 'cancel'): void;
}>();

/** 标题输入 */
const title = ref('');
/** 描述输入 */
const description = ref('');
/** 提交中（loading 态） */
const submitting = ref(false);
/** 标题输入框 ref，用于挂载后自动聚焦 */
const titleInputRef = ref<HTMLTextAreaElement | null>(null);

/** 是否可提交（标题非空且非提交中） */
const canSubmit = computed(() => {
  return title.value.trim().length > 0 && !submitting.value;
});

/** 挂载后自动聚焦标题输入框 */
nextTick(() => {
  titleInputRef.value?.focus();
});

/** 提交创建 */
function handleSubmit() {
  if (!canSubmit.value) return;
  submitting.value = true;
  const t = title.value.trim();
  const d = description.value.trim();
  emit('create', t, d);
  // 保持 submitting = true 和表单内容不变
  // 父组件成功时会关闭创建面板（creating = false → 组件卸载）
  // 父组件失败时会显示告警，此时需要重置 submitting 让用户可以重试
  // 父组件通过 ref 调用 resetSubmitting() 来重置
}

/** 重置提交状态（供父组件在创建失败时调用） */
function resetSubmitting() {
  submitting.value = false;
}

defineExpose({ resetSubmitting });

/** 取消创建 */
function handleCancel() {
  title.value = '';
  description.value = '';
  emit('cancel');
}

/** Ctrl/Cmd + Enter 快捷提交 */
function handleKeydown(e: KeyboardEvent) {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault();
    handleSubmit();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    handleCancel();
  }
}
</script>

<template>
  <div class="tw-task-creator" @keydown="handleKeydown">
    <header class="tc-header">
      <h3>新建任务</h3>
      <button class="tc-close" @click="handleCancel" title="取消（Esc）">×</button>
    </header>

    <div class="tc-body">
      <!-- 标题输入 -->
      <div class="tc-field">
        <label class="tc-label">
          任务标题 <span class="tc-required">*</span>
        </label>
        <textarea
          ref="titleInputRef"
          v-model="title"
          class="tc-input tc-title-input"
          placeholder="例如：青岛七日旅行攻略"
          rows="1"
          maxlength="100"
        />
      </div>

      <!-- 描述输入 -->
      <div class="tc-field">
        <label class="tc-label">任务描述</label>
        <textarea
          v-model="description"
          class="tc-input tc-desc-input"
          placeholder="详细描述你的任务目标，例如：&#10;帮我整理一份七月份青岛的旅行攻略，包含天气、景点、美食、交通和住宿建议。"
          rows="5"
          maxlength="1000"
        />
        <div class="tc-hint">
          <span>Ctrl/⌘ + Enter 快速创建</span>
          <span class="tc-count">{{ description.length }} / 1000</span>
        </div>
      </div>
    </div>

    <!-- 底部操作 -->
    <footer class="tc-footer">
      <button class="tc-btn tc-btn-cancel" @click="handleCancel">取消</button>
      <button
        class="tc-btn tc-btn-create"
        :disabled="!canSubmit"
        @click="handleSubmit"
      >
        创建任务
      </button>
    </footer>
  </div>
</template>

<style scoped>
.tw-task-creator {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--card-bg);
}

/* 头部 */
.tc-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 20px;
  border-bottom: 1px solid var(--line);
}

.tc-header h3 {
  font-size: var(--fs-md);
  font-weight: 600;
  color: var(--text);
  margin: 0;
}

.tc-close {
  width: 28px;
  height: 28px;
  border-radius: var(--radius-md);
  border: none;
  background: transparent;
  color: var(--muted);
  font-size: var(--fs-xl);
  cursor: pointer;
  transition: all 0.15s;
}

.tc-close:hover {
  background: var(--bg-secondary, rgba(0, 0, 0, 0.06));
  color: var(--text);
}

/* 表单区 */
.tc-body {
  flex: 1;
  overflow-y: auto;
  padding: 16px 20px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.tc-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.tc-label {
  font-size: var(--fs-sm);
  font-weight: 600;
  color: var(--muted);
}

.tc-required {
  color: var(--error);
}

.tc-input {
  width: 100%;
  padding: 10px 12px;
  border-radius: var(--radius-md);
  border: 1px solid var(--card-border);
  background: var(--bg-secondary, rgba(0, 0, 0, 0.02));
  color: var(--text);
  font-size: var(--fs-md);
  font-family: inherit;
  resize: vertical;
  transition: border-color 0.15s;
}

.tc-input:focus {
  outline: none;
  border-color: var(--accent);
  box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.1);
}

.tc-title-input {
  resize: none;
  font-weight: 600;
}

.tc-hint {
  display: flex;
  justify-content: space-between;
  font-size: var(--fs-sm);
  color: var(--muted);
}

/* 底部 */
.tc-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 20px;
  border-top: 1px solid var(--line);
}

.tc-btn {
  padding: 8px 16px;
  border-radius: var(--radius-md);
  border: 1px solid var(--card-border);
  background: transparent;
  color: var(--text);
  font-size: var(--fs-base);
  cursor: pointer;
  transition: all 0.15s;
}

.tc-btn-cancel:hover {
  background: var(--bg-secondary, rgba(0, 0, 0, 0.04));
}

.tc-btn-create {
  background: var(--accent);
  color: #fff;
  border-color: var(--accent);
}

.tc-btn-create:hover:not(:disabled) {
  filter: brightness(1.1);
}

.tc-btn-create:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>
