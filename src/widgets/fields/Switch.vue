<script setup lang="ts">
/**
 * Switch Widget — 布尔开关
 *
 * 适配 FieldType: boolean
 */
import type { WidgetProps, WidgetEmits } from '../types';

const props = withDefaults(defineProps<WidgetProps>(), {
  disabled: false,
  placeholder: '',
});
const emit = defineEmits<WidgetEmits>();

function onToggle() {
  if (props.disabled) return;
  emit('update:modelValue', !props.modelValue);
}
</script>

<template>
  <button
    class="widget-switch"
    :class="{ 'is-on': !!modelValue }"
    type="button"
    role="switch"
    :aria-checked="!!modelValue"
    :disabled="disabled"
    @click="onToggle"
  >
    <span class="switch-thumb"></span>
  </button>
</template>

<style scoped>
/* 开关规格对齐全局 .switch：32×18 轨道、14px 白色滑块 */
.widget-switch {
  position: relative;
  width: 32px;
  height: 18px;
  border: none;
  border-radius: 99px;
  background: var(--track-off);
  cursor: pointer;
  padding: 0;
  transition: background 0.15s;
  flex-shrink: 0;
}

.widget-switch.is-on {
  background: var(--accent);
}

.widget-switch:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.switch-thumb {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: #fff;
  transition: transform 0.15s;
  box-shadow: 0 1px 2px rgba(28, 27, 24, 0.2);
}

.widget-switch.is-on .switch-thumb {
  transform: translateX(14px);
}
</style>
