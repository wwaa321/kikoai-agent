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
.widget-switch {
  position: relative;
  width: 40px;
  height: 22px;
  border: none;
  border-radius: var(--radius-lg);
  background: var(--input-border);
  cursor: pointer;
  padding: 0;
  transition: background 0.2s;
  flex-shrink: 0;
}

.widget-switch.is-on {
  background: var(--accent);
}

.widget-switch:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.switch-thumb {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: #fff;
  transition: transform 0.2s;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.2);
}

.widget-switch.is-on .switch-thumb {
  transform: translateX(18px);
}
</style>
