/**
 * useModalA11y — 模态框无障碍增强 composable
 *
 * 解决审查报告 U-1 问题：模态框缺少焦点陷阱与 Esc 关闭
 *
 * 功能清单：
 * 1. 焦点陷阱（Tab/Shift+Tab 在模态框内循环，不跳出）
 * 2. Esc 键关闭
 * 3. 打开时焦点自动转移到模态框内首个可聚焦元素
 * 4. 关闭后焦点返回触发元素
 * 5. 提供 role="dialog" / aria-modal="true" ARIA 属性
 *
 * 使用方式：
 * ```ts
 * const showForm = ref(false)
 * const modalCardRef = ref<HTMLElement | null>(null)
 * const { modalAttrs } = useModalA11y(showForm, modalCardRef, closeForm)
 * ```
 *
 * ```html
 * <Teleport to="body">
 *   <div v-if="showForm" class="modal-overlay" @click.self="closeForm">
 *     <div class="modal-card" ref="modalCardRef" v-bind="modalAttrs">
 *       ...
 *     </div>
 *   </div>
 * </Teleport>
 * ```
 */
import { watch, onMounted, onUnmounted, nextTick, type Ref } from 'vue'

/** 可聚焦元素选择器 */
const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'textarea:not([disabled])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

/**
 * 获取容器内所有可聚焦元素
 */
function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
    .filter(el => {
      // 过滤不可见元素
      const style = window.getComputedStyle(el)
      return style.display !== 'none' && style.visibility !== 'hidden'
    })
}

/**
 * 模态框无障碍增强
 *
 * @param isVisible  模态框可见性 ref
 * @param modalRef   模态框卡片元素 ref（用于焦点陷阱范围）
 * @param onClose    关闭回调（Esc 触发时调用）
 */
export function useModalA11y(
  isVisible: Ref<boolean>,
  modalRef: Ref<HTMLElement | null>,
  onClose: () => void
) {
  /** 记录模态框打开前的焦点元素，关闭后恢复 */
  let previousFocus: HTMLElement | null = null

  /**
   * 键盘事件处理（全局捕获阶段监听）
   * - Esc：关闭模态框
   * - Tab/Shift+Tab：焦点陷阱，循环聚焦
   */
  function handleKeydown(e: KeyboardEvent) {
    if (!isVisible.value || !modalRef.value) return

    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      onClose()
      return
    }

    if (e.key === 'Tab') {
      const focusable = getFocusableElements(modalRef.value)
      if (focusable.length === 0) return

      const first = focusable[0]
      const last = focusable[focusable.length - 1]

      if (e.shiftKey) {
        // Shift+Tab：从首个元素跳到最后一个
        if (document.activeElement === first) {
          e.preventDefault()
          last.focus()
        }
      } else {
        // Tab：从最后一个元素跳到第一个
        if (document.activeElement === last) {
          e.preventDefault()
          first.focus()
        }
      }
    }
  }

  /**
   * 监听可见性变化，自动处理焦点转移
   * - 打开：记录当前焦点 → 聚焦到模态框内首个可聚焦元素
   * - 关闭：焦点返回触发元素
   */
  watch(isVisible, (visible) => {
    if (visible) {
      nextTick(() => {
        // 记录打开前的焦点元素（触发按钮等）
        previousFocus = document.activeElement as HTMLElement

        if (modalRef.value) {
          const focusable = getFocusableElements(modalRef.value)
          if (focusable.length > 0) {
            focusable[0].focus()
          } else {
            // 无可聚焦元素时，聚焦模态框本身
            modalRef.value.focus()
          }
        }
      })
    } else {
      // 关闭后焦点返回触发元素
      if (previousFocus) {
        previousFocus.focus()
        previousFocus = null
      }
    }
  })

  // 全局监听键盘事件（捕获阶段，确保优先处理）
  onMounted(() => {
    document.addEventListener('keydown', handleKeydown, true)
  })

  onUnmounted(() => {
    document.removeEventListener('keydown', handleKeydown, true)
    // 组件卸载时恢复焦点
    if (previousFocus) {
      previousFocus.focus()
      previousFocus = null
    }
  })

  /** ARIA 属性，通过 v-bind 绑定到模态框卡片元素 */
  // 使用 as const 断言为字面量类型，确保 'aria-modal': 'true' 符合 Vue 的 Booleanish 类型要求
  const modalAttrs = {
    role: 'dialog',
    'aria-modal': 'true',
    tabindex: '-1',
  } as const

  return { modalAttrs }
}
