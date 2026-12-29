<script setup lang="ts">
/**
 * Select Widget — 单选下拉
 *
 * 适配 FieldType: enum
 * 选项来自 field.options，支持 string[] 与 { value, label }[] 两种格式
 */
import { computed } from 'vue';
import { ChevronDown } from 'lucide-vue-next';
import type { WidgetProps, WidgetEmits } from '../types';

const props = withDefaults(defineProps<WidgetProps>(), {
  disabled: false,
  placeholder: '',
});
const emit = defineEmits<WidgetEmits>();

/** 标准化选项列表为 { value, label } 格式 */
const normalizedOptions = computed(() => {
  if (!props.field.options) return [];
  return props.field.options.map(o =>
    typeof o === 'string' ? { value: o, label: o } : o
  );
});

function onChange(e: Event) {
  const target = e.target as HTMLSelectElement;
  emit('update:modelValue', target.value || null);
}
</script>

<template>
  <div class="widget-select-wrap">
    <select
      class="widget-select"
      :value="modelValue ?? ''"
      :disabled="disabled"
      @change="onChange"
    >
      <option value="">{{ placeholder ?? `请选择${field.label}` }}</option>
      <option
        v-for="opt in normalizedOptions"
        :key="opt.value"
        :value="opt.value"
      >
        {{ opt.label }}
      </option>
    </select>
    <!-- 下拉箭头走 lucide 图标，随主题自动变色（替代写死颜色的内联 SVG） -->
    <ChevronDown class="select-arrow" :size="14" :stroke-width="1.8" aria-hidden="true" />
  </div>
</template>

<style scoped>
.widget-select-wrap {
  position: relative;
  width: 100%;
}

.widget-select {
  width: 100%;
  height: 34px;
  padding: 0 32px 0 12px;
  background: var(--chip-bg);
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  color: var(--text);
  font-family: inherit;
  font-size: var(--fs-base);
  cursor: pointer;
  appearance: none;
  outline: none;
  transition: border-color 0.12s, box-shadow 0.12s;
}

.widget-select:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px rgba(var(--accent-rgb), 0.12);
}

.widget-select:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.widget-select option {
  background: var(--panel);
  color: var(--text);
}

.select-arrow {
  position: absolute;
  right: 10px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--text-3);
  pointer-events: none;
}
</style>
