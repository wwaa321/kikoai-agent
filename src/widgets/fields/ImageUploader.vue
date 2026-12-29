<script setup lang="ts">
/**
 * ImageUploader Widget — 图片上传
 *
 * 适配 FieldType: image
 * 通过文件选择读取图片并以 base64 Data URL 形式存储（便于跨进程传输与展示）
 * 支持预览、替换、删除；限制单文件大小（默认 2MB）
 *
 * 注意：base64 存储会增大数据库体积，仅适用于中小型图片。
 * 大文件场景建议未来扩展为文件系统路径存储。
 */
import { ref } from 'vue';
import { Image as ImageIcon } from 'lucide-vue-next';
import type { WidgetProps, WidgetEmits } from '../types';

const props = withDefaults(defineProps<WidgetProps>(), {
  disabled: false,
  placeholder: '',
});
const emit = defineEmits<WidgetEmits>();

const fileInput = ref<HTMLInputElement | null>(null);
const error = ref('');
const MAX_SIZE = 2 * 1024 * 1024; // 2MB

/** 触发文件选择 */
function pickFile() {
  error.value = '';
  fileInput.value?.click();
}

/** 处理文件选择 */
function onFileChange(e: Event) {
  const target = e.target as HTMLInputElement;
  const file = target.files?.[0];
  if (!file) return;

  // 类型校验
  if (!file.type.startsWith('image/')) {
    error.value = '请选择图片文件';
    return;
  }

  // 大小校验
  if (file.size > MAX_SIZE) {
    error.value = `图片大小不能超过 ${MAX_SIZE / 1024 / 1024}MB`;
    return;
  }

  const reader = new FileReader();
  reader.onload = () => {
    emit('update:modelValue', reader.result as string);
  };
  reader.onerror = () => {
    error.value = '读取文件失败';
  };
  reader.readAsDataURL(file);

  // 重置 input 以便重复选择同一文件
  target.value = '';
}

/** 清除图片 */
function clearImage() {
  emit('update:modelValue', null);
}
</script>

<template>
  <div class="widget-image-uploader">
    <input
      ref="fileInput"
      type="file"
      accept="image/*"
      class="hidden-input"
      @change="onFileChange"
    />

    <!-- 已有图片：显示预览 -->
    <div v-if="modelValue" class="image-preview">
      <img :src="modelValue" :alt="field.label" class="preview-img" />
      <div class="preview-actions">
        <button type="button" class="img-btn" @click="pickFile" :disabled="disabled">替换</button>
        <button type="button" class="img-btn img-btn-danger" @click="clearImage" :disabled="disabled">删除</button>
      </div>
    </div>

    <!-- 无图片：显示上传按钮 -->
    <button
      v-else
      type="button"
      class="upload-trigger"
      :disabled="disabled"
      @click="pickFile"
    >
      <ImageIcon class="upload-icon" :size="20" :stroke-width="1.6" aria-hidden="true" />
      <span class="upload-text">点击上传图片</span>
    </button>

    <p v-if="error" class="upload-error">{{ error }}</p>
  </div>
</template>

<style scoped>
.widget-image-uploader {
  width: 100%;
}

.hidden-input {
  display: none;
}

.image-preview {
  display: flex;
  flex-direction: column;
  gap: 8px;
  align-items: flex-start;
}

.preview-img {
  max-width: 100%;
  max-height: 200px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  object-fit: contain;
  background: var(--chip-bg);
}

.preview-actions {
  display: flex;
  gap: 8px;
}

.img-btn {
  height: 26px;
  padding: 0 10px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  color: var(--text-2);
  font-family: inherit;
  font-size: var(--fs-sm);
  cursor: pointer;
  transition: border-color 0.12s, color 0.12s;
}

.img-btn:hover:not(:disabled) {
  border-color: var(--text-3);
  color: var(--text);
}

.img-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.img-btn-danger:hover:not(:disabled) {
  border-color: var(--danger);
  color: var(--danger);
}

.upload-trigger {
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 24px;
  background: var(--chip-bg);
  border: 1px dashed var(--border);
  border-radius: var(--r-md);
  color: var(--text-3);
  font-family: inherit;
  cursor: pointer;
  transition: border-color 0.12s, color 0.12s;
}

.upload-trigger:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}

.upload-trigger:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.upload-icon {
  flex: none;
}

.upload-text {
  font-size: var(--fs-base);
}

.upload-error {
  margin-top: 6px;
  color: var(--danger);
  font-size: var(--fs-sm);
}
</style>
