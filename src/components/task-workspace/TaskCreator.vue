<script setup lang="ts">
/**
 * TaskCreator — 开一张新工单（任务创建器）
 *
 * 职责：
 * 1. 提供任务标题 + 描述输入表单
 * 2. 校验必填项（标题不能为空）
 * 3. 暴露「创建」「取消」事件给父级
 *
 * 设计隐喻（工单台 / 图纸）：这里是一张待填的工单
 * - 顶部 mono 字标 `Work Order · New` + 表单标题，像单据抬头
 * - 每个字段右侧印 mono 字数配额（`0 / 100`），与纸面刻度一致
 * - 底部一条虚线撕线，右侧是本屏唯一的实心强调「创建并开工」
 * - 下方三段工序说明（01–03）把「工单 → 阶段性交付页」的模型讲清楚
 *
 * 交互保留：
 * - Ctrl / ⌘ + Enter 直接创建，Esc 取消
 * - 创建按钮在标题为空或提交中禁用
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
const titleInputRef = ref<HTMLInputElement | null>(null);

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

/** Ctrl/Cmd + Enter 快捷提交，Esc 取消 */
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
  <div class="creator" @keydown="handleKeydown">
    <!-- 单据抬头 -->
    <header class="creator-head">
      <span class="brand-label">Work Order · New</span>
      <h2 class="creator-title">开一张新工单</h2>
      <p class="creator-sub">写清要交什么、达到什么算完成。开单后 Agent 会边查边交付，一页页把成果交出来；不满意就追加要求，它继续往下交。</p>
    </header>

    <!-- 标题 -->
    <div class="field">
      <div class="field-label">
        <span>任务标题 <span class="req">*</span></span>
        <span class="count">{{ title.length }} / 100</span>
      </div>
      <input
        ref="titleInputRef"
        v-model="title"
        class="input"
        type="text"
        placeholder="例如：青岛七日旅行攻略"
        maxlength="100"
        autocomplete="off"
      />
    </div>

    <!-- 描述 -->
    <div class="field">
      <div class="field-label">
        <span>任务描述</span>
        <span class="count">{{ description.length }} / 1000</span>
      </div>
      <textarea
        v-model="description"
        class="textarea"
        placeholder="详细描述交付目标，例如：帮我整理一份七月份青岛的旅行攻略，包含天气、景点、美食、交通和住宿建议，最后给一份能照着走的七日行程。"
        maxlength="1000"
      />
      <p class="hint">Ctrl / ⌘ + Enter 直接创建；创建后 Agent 会立刻开始整理第一页交付内容。</p>
    </div>

    <!-- 单据落款 -->
    <footer class="creator-foot">
      <button class="btn-cancel" @click="handleCancel">取消</button>
      <button class="btn-create" :disabled="!canSubmit" @click="handleSubmit">
        {{ submitting ? '开单中…' : '创建并开工' }}
      </button>
    </footer>

    <!-- 三段说明：填满右侧空位，解释工单与图纸的关系 -->
    <section class="steps">
      <div class="step">
        <span class="step-no">01</span>
        <b>写清交付物</b>
        <p>标题一句话；描述里写目标、范围、验收标准，越具体第一页越准。</p>
      </div>
      <div class="step">
        <span class="step-no">02</span>
        <b>看第一页内容</b>
        <p>Agent 边查边排版，过程中可以随时打开「作业日志」看它做了什么。</p>
      </div>
      <div class="step">
        <span class="step-no">03</span>
        <b>追加要求继续交付</b>
        <p>把差异说清楚就行；已交付的页留在页码条里，随时回看。</p>
      </div>
    </section>
  </div>
</template>

<style scoped>
/* 表单不铺满整行，右侧留白让人一眼看出「这是一张要填的单」 */
.creator {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  scrollbar-gutter: stable;
  padding: 18px 22px 22px;
}

.creator > * {
  max-width: 760px;
}

.brand-label {
  display: block;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--text-3);
  margin-bottom: 6px;
}

.creator-head {
  margin-bottom: 14px;
}

.creator-title {
  font-size: 16px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text);
  margin: 0;
}

.creator-sub {
  margin-top: 4px;
  font-size: 11.5px;
  color: var(--text-3);
  line-height: 1.6;
}

/* ===== 字段 ===== */
.field {
  margin-bottom: 14px;
}

/* 字段标签：左标题，右 mono 字数配额 */
.field-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
  font-size: 10.5px;
  letter-spacing: 0.06em;
  color: var(--text-3);
}

.field-label .count {
  font-family: var(--mono);
  font-variant-numeric: tabular-nums;
}

.field-label .req {
  color: var(--danger);
}

.input,
.textarea {
  width: 100%;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--panel);
  color: var(--text);
  font-family: inherit;
  font-size: 12.5px;
  outline: none;
  transition: border-color 0.12s;
}

.input {
  height: 34px;
  padding: 0 11px;
}

.textarea {
  min-height: 132px;
  padding: 9px 11px;
  line-height: 1.75;
  resize: vertical;
}

.input::placeholder,
.textarea::placeholder {
  color: var(--text-3);
}

/* 聚焦只改描边，不加光晕（规范：hover/focus 只改描边与底色） */
.input:focus,
.textarea:focus {
  border-color: var(--text-3);
}

.hint {
  margin-top: 6px;
  font-size: 10.5px;
  line-height: 1.6;
  color: var(--text-3);
}

/* ===== 落款 ===== */
.creator-foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding-top: 14px;
  border-top: 1px dashed var(--border);
  margin-top: 4px;
}

.btn-cancel {
  height: 32px;
  padding: 0 12px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--panel);
  color: var(--text-2);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
  transition: border-color 0.12s, color 0.12s;
}

.btn-cancel:hover {
  border-color: var(--text-3);
  color: var(--text);
}

/* 本屏唯一的实心强调 */
.btn-create {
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
  transition: background 0.12s, border-color 0.12s, opacity 0.12s;
}

.btn-create:hover:not(:disabled) {
  background: var(--accent-hover);
  border-color: var(--accent-hover);
}

.btn-create:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* ===== 开单流程说明 ===== */
.steps {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
  margin-top: 26px;
  padding-top: 16px;
  border-top: 1px dashed var(--border);
}

.step-no {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.16em;
  color: var(--text-3);
}

.step b {
  display: block;
  margin-top: 4px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
}

.step p {
  margin-top: 3px;
  font-size: 10.5px;
  line-height: 1.7;
  color: var(--text-3);
}

/* 窄窗口：三段说明退成单列，避免每段只剩两三个字 */
@media (max-width: 980px) {
  .steps {
    grid-template-columns: 1fr;
    gap: 10px;
  }
}
</style>
