<template>
  <!--
    定时任务执行提示（P2 修复）
    原先只有「定时任务」页面订阅了 task-executed，用户在其他页面时任务跑完毫无反馈，
    dev 环境下 Windows 系统通知又常常不弹。这里做一条应用内提示兜底。
  -->
  <Transition name="task-toast">
    <div v-if="visible" class="task-toast" role="status" @click="dismiss">
      <i class="dot" />
      <div class="body">
        <div class="title">{{ current.title || '定时任务' }}</div>
        <div class="msg">{{ current.message }}</div>
      </div>
      <button class="close" title="关闭提示" @click.stop="dismiss">×</button>
    </div>
  </Transition>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'

const visible = ref(false)
const current = ref<{ title: string; message: string }>({ title: '', message: '' })
let hideTimer: ReturnType<typeof setTimeout> | null = null

function dismiss() {
  visible.value = false
  if (hideTimer) {
    clearTimeout(hideTimer)
    hideTimer = null
  }
}

onMounted(() => {
  try {
    window.electron?.scheduler?.onTaskExecuted((data) => {
      current.value = {
        title: data?.title || '定时任务',
        message: data?.message || '已执行',
      }
      visible.value = true
      // 后来的任务直接替换当前提示，不做队列，避免堆叠遮挡内容
      if (hideTimer) clearTimeout(hideTimer)
      hideTimer = setTimeout(() => { visible.value = false }, 4000)
    })
  } catch (err) {
    // 提示通道不可用不应影响主流程
    console.warn('[TaskToast] 注册定时任务提示失败:', err)
  }
})

onBeforeUnmount(() => {
  if (hideTimer) clearTimeout(hideTimer)
  // preload 的该监听只提供批量清理接口，App 卸载即应用关闭，清理安全
  window.electron?.scheduler?.removeTaskExecutedListener?.()
})
</script>

<style scoped>
.task-toast {
  position: fixed;
  right: 24px;
  bottom: 24px;
  z-index: var(--z-popover, 1000);
  display: flex;
  align-items: flex-start;
  gap: 10px;
  width: 320px;
  padding: 12px 14px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  box-shadow: var(--shadow-2);
  cursor: pointer;
}

.dot {
  flex: none;
  width: 6px;
  height: 6px;
  margin-top: 6px;
  border-radius: 50%;
  background: rgba(var(--accent-rgb), .9);
}

.body { flex: 1; min-width: 0; }

.title {
  font-size: var(--fs-xs);
  color: var(--text-3);
  letter-spacing: .04em;
}

.msg {
  margin-top: 2px;
  font-size: var(--fs-sm);
  color: var(--text);
  line-height: 1.45;
  word-break: break-word;
}

.close {
  flex: none;
  width: 20px;
  height: 20px;
  border: 0;
  background: transparent;
  color: var(--text-3);
  font-size: 15px;
  line-height: 1;
  cursor: pointer;
  border-radius: var(--r-sm);
}
.close:hover { color: var(--text); background: var(--chip-bg); }

.task-toast-enter-active,
.task-toast-leave-active {
  transition: opacity .16s ease, transform .16s ease;
}
.task-toast-enter-from,
.task-toast-leave-to {
  opacity: 0;
  transform: translateY(8px);
}

@media (prefers-reduced-motion: reduce) {
  .task-toast-enter-active,
  .task-toast-leave-active { transition: none; }
}
</style>
