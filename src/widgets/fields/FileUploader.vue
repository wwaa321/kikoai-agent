<script setup lang="ts">
/**
 * FileUploader Widget — 文件上传
 *
 * 适配 FieldType: file
 * 通过文件选择读取文件并以 base64 Data URL 形式存储，附带原始文件名
 * 存储格式：{ name, type, size, data } 的 JSON 字符串
 * 限制单文件大小（默认 5MB）
 *
 * 注意：base64 存储会增大数据库体积，仅适用于中小型文件。
 */
import { ref, computed } from 'vue';
import type { WidgetProps, WidgetEmits } from '../types';

const props = withDefaults(defineProps<WidgetProps>(), {
  disabled: false,
  placeholder: '',
});
const emit = defineEmits<WidgetEmits>();

const fileInput = ref<HTMLInputElement | null>(null);
const error = ref('');
const MAX_SIZE = 5 * 1024 * 1024; // 5MB

interface FileValue {
  name: string;
  type: string;
  size: number;
  data: string; // base64 Data URL
}

/** 解析当前值 */
const currentValue = computed<FileValue | null>(() => {
  if (!props.modelValue) return null;
  if (typeof props.modelValue === 'string') {
    try {
      return JSON.parse(props.modelValue) as FileValue;
    } catch {
      return null;
    }
  }
  if (typeof props.modelValue === 'object') return props.modelValue as FileValue;
  return null;
});

/** 格式化文件大小 */
function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function pickFile() {
  error.value = '';
  fileInput.value?.click();
}

function onFileChange(e: Event) {
  const target = e.target as HTMLInputElement;
  const file = target.files?.[0];
  if (!file) return;

  if (file.size > MAX_SIZE) {
    error.value = `文件大小不能超过 ${MAX_SIZE / 1024 / 1024}MB`;
    return;
  }

  const reader = new FileReader();
  reader.onload = () => {
    const value: FileValue = {
      name: file.name,
      type: file.type,
      size: file.size,
      data: reader.result as string,
    };
    // 以 JSON 字符串形式存储，便于序列化与跨进程传输
    emit('update:modelValue', JSON.stringify(value));
  };
  reader.onerror = () => {
    error.value = '读取文件失败';
  };
  reader.readAsDataURL(file);

  target.value = '';
}

/** 下载文件 */
function downloadFile() {
  if (!currentValue.value) return;
  const link = document.createElement('a');
  link.href = currentValue.value.data;
  link.download = currentValue.value.name;
  link.click();
}

function clearFile() {
  emit('update:modelValue', null);
}
</script>

<template>
  <div class="widget-file-uploader">
    <input
      ref="fileInput"
      type="file"
      class="hidden-input"
      @change="onFileChange"
    />

    <!-- 已有文件 -->
    <div v-if="currentValue" class="file-card">
      <span class="file-icon">📄</span>
      <div class="file-info">
        <span class="file-name" :title="currentValue.name">{{ currentValue.name }}</span>
        <span class="file-meta">{{ formatSize(currentValue.size) }}</span>
      </div>
      <div class="file-actions">
        <button type="button" class="file-btn" @click="downloadFile">下载</button>
        <button type="button" class="file-btn" @click="pickFile" :disabled="disabled">替换</button>
        <button type="button" class="file-btn file-btn-danger" @click="clearFile" :disabled="disabled">删除</button>
      </div>
    </div>

    <!-- 无文件 -->
    <button
      v-else
      type="button"
      class="upload-trigger"
      :disabled="disabled"
      @click="pickFile"
    >
      <span class="upload-icon">📎</span>
      <span class="upload-text">点击上传文件</span>
    </button>

    <p v-if="error" class="upload-error">{{ error }}</p>
  </div>
</template>

<style scoped>
.widget-file-uploader {
  width: 100%;
}

.hidden-input {
  display: none;
}

.file-card {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 12px;
  background: var(--input-bg);
  border: 1px solid var(--input-border);
  border-radius: var(--radius-md);
}

.file-icon {
  font-size: var(--fs-2xl);
}

.file-info {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.file-name {
  font-size: var(--fs-base);
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.file-meta {
  font-size: var(--fs-sm);
  color: var(--muted);
}

.file-actions {
  display: flex;
  gap: 4px;
}

.file-btn {
  padding: 4px 8px;
  background: none;
  border: 1px solid var(--input-border);
  border-radius: var(--radius-sm);
  color: var(--text);
  font-size: var(--fs-sm);
  cursor: pointer;
  transition: background 0.15s;
}

.file-btn:hover:not(:disabled) {
  background: var(--hover-bg);
}

.file-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.file-btn-danger:hover:not(:disabled) {
  border-color: var(--error);
  color: var(--error);
}

.upload-trigger {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 16px;
  background: var(--input-bg);
  border: 1px dashed var(--input-border);
  border-radius: var(--radius-md);
  color: var(--muted);
  cursor: pointer;
  transition: border-color 0.15s, color 0.15s;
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
  font-size: var(--fs-xl);
}

.upload-text {
  font-size: var(--fs-base);
}

.upload-error {
  margin-top: 6px;
  color: var(--error);
  font-size: var(--fs-sm);
}
</style>
