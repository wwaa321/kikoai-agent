<script setup lang="ts">
/**
 * Form Widget — 编辑表单
 *
 * 视图级 Widget，用于详情视图的记录编辑。
 * 根据 schema.fields 自动选择对应字段 Widget 渲染输入控件。
 *
 * v-model 绑定表单数据对象；submit/cancel 事件由调用方处理。
 */
import { computed } from 'vue';
import type { SchemaDef, FieldDef } from '../../aaa-runtime/types';
import { widgetRegistry } from '../../aaa-runtime/widget-registry';

const props = withDefaults(defineProps<{
  /** 表单数据（v-model） */
  modelValue: Record<string, any>;
  /** 应用 schema */
  schema: SchemaDef;
  /** 是否只读 */
  readonly?: boolean;
  /** 是否显示操作按钮 */
  showActions?: boolean;
  /** 提交按钮文本 */
  submitText?: string;
}>(), {
  readonly: false,
  showActions: true,
  submitText: '保存',
});

const emit = defineEmits<{
  (e: 'update:modelValue', value: Record<string, any>): void;
  (e: 'submit'): void;
  (e: 'cancel'): void;
}>();

/** 字段与对应 Widget 组件的配对列表 */
const fieldWidgets = computed(() => {
  return props.schema.fields.map(field => ({
    field,
    component: widgetRegistry.getFieldWidget(field.type),
  }));
});

/** 更新单个字段值 */
function updateField(fieldId: string, value: any) {
  emit('update:modelValue', { ...props.modelValue, [fieldId]: value });
}

/** 兜底渲染：未注册的 Widget 类型用原生 input */
function onFallbackInput(field: FieldDef, e: Event) {
  const target = e.target as HTMLInputElement;
  updateField(field.id, target.value);
}
</script>

<template>
  <div class="widget-form">
    <div v-for="{ field, component } in fieldWidgets" :key="field.id" class="form-field">
      <label class="field-label">
        {{ field.label }}
        <span v-if="field.required" class="required-mark">*</span>
      </label>

      <!-- 已注册的字段 Widget -->
      <component
        v-if="component"
        :is="component"
        :modelValue="modelValue[field.id]"
        @update:modelValue="updateField(field.id, $event)"
        :field="field"
        :disabled="readonly"
      />

      <!-- 兜底：未注册类型用原生 input -->
      <input
        v-else
        class="fallback-input"
        type="text"
        :value="modelValue[field.id] ?? ''"
        :placeholder="`(${field.type} 类型，暂无专用 Widget)`"
        :disabled="readonly"
        @input="onFallbackInput(field, $event)"
      />

      <!-- 字段描述 -->
      <p v-if="field.description" class="field-desc">{{ field.description }}</p>
    </div>

    <div v-if="showActions" class="form-actions">
      <button class="btn-cancel" type="button" @click="emit('cancel')">取消</button>
      <button class="btn-save" type="button" @click="emit('submit')">
        {{ submitText ?? '保存' }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.widget-form {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.form-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

/* 字段标签：次级文字色（--text-2），保持比输入内容弱一档但清晰可读 */
.field-label {
  font-size: var(--fs-base);
  color: var(--text-2);
  font-weight: 500;
}

.required-mark {
  color: var(--danger);
  margin-left: 2px;
}

.field-desc {
  font-size: var(--fs-sm);
  color: var(--text-3);
  line-height: 1.4;
}

.fallback-input {
  width: 100%;
  height: 34px;
  padding: 0 12px;
  background: var(--chip-bg);
  border: 1px dashed var(--border);
  border-radius: var(--r-sm);
  color: var(--text);
  font-family: inherit;
  font-size: var(--fs-base);
  outline: none;
  transition: border-color 0.12s, box-shadow 0.12s;
}

.fallback-input:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px rgba(var(--accent-rgb), 0.12);
}

.form-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding-top: 12px;
  border-top: 1px solid var(--border-soft);
}
</style>
