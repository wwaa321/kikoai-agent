/**
 * browser-preload.ts — 内置浏览器窗口的预加载脚本
 *
 * 在浏览器窗口的渲染进程中安全地暴露 IPC 通信接口。
 * 严格遵循安全策略：contextIsolation + sandbox
 *
 * 划词监听：在 preload 隔离世界中直接监听 document 的 mouseup 事件，
 * 通过 ipcRenderer 发送选中文字到主进程，不依赖 contextBridge。
 */

import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('browserAPI', {
  /** 获取当前页面 URL */
  getCurrentURL: () => ipcRenderer.invoke('browser:get-current-url'),

  /** 导航到指定 URL */
  navigate: (url: string) => ipcRenderer.invoke('browser:navigate', { url }),

  /** 后退 */
  goBack: () => ipcRenderer.invoke('browser:go-back'),

  /** 前进 */
  goForward: () => ipcRenderer.invoke('browser:go-forward'),

  /** 刷新 */
  reload: () => ipcRenderer.invoke('browser:reload'),

  /** 监听导航事件（从主进程推送） */
  onNavigationEvent: (callback: (data: any) => void) => {
    const handler = (_event: any, data: any) => callback(data);
    ipcRenderer.on('browser:navigation-event', handler);
    return () => ipcRenderer.removeListener('browser:navigation-event', handler);
  },

  /** 发送文字选中事件到主窗口（由页面注入脚本调用） */
  sendTextSelection: (data: { text: string; sourceUrl: string; sourceTitle: string }) => {
    ipcRenderer.send('browser:text-selected', data);
  },

  /** 发送清除选中事件到主窗口（由页面注入脚本调用） */
  sendTextSelectionCleared: () => {
    ipcRenderer.send('browser:text-selection-cleared');
  },
});

// ========== 划词选择监听（在 preload 隔离世界中直接监听） ==========
// contextIsolation 下，document 是共享的 DOM 对象，事件监听在两个世界都能触发
// 使用 document.getSelection() 而非 window.getSelection()，确保获取到页面的真实选中内容

// 调试：确认 preload 脚本已加载
console.warn('[browser-preload] 划词监听脚本已加载, URL:', window.location.href);

document.addEventListener('mouseup', () => {
  setTimeout(() => {
    try {
      // 优先使用 document.getSelection()，在隔离世界中更可靠
      const selection = document.getSelection?.() ?? window.getSelection?.();
      if (!selection || selection.isCollapsed) {
        ipcRenderer.send('browser:text-selection-cleared');
        return;
      }

      const text = selection.toString().trim();
      if (!text) {
        ipcRenderer.send('browser:text-selection-cleared');
        return;
      }

      // 文字太长则忽略（避免性能问题）
      if (text.length > 2000) return;

      ipcRenderer.send('browser:text-selected', {
        text,
        sourceUrl: window.location.href,
        sourceTitle: document.title,
      });
    } catch (_err) {
      // 获取选中内容失败时静默处理
      ipcRenderer.send('browser:text-selection-cleared');
    }
  }, 10);
});

// 点击空白区域清除选中
document.addEventListener('mousedown', (e) => {
  const target = e.target as HTMLElement;
  // 如果不是在输入框内点击，稍后检查是否清除了选中
  if (target.tagName !== 'INPUT' && target.tagName !== 'TEXTAREA') {
    setTimeout(() => {
      try {
        const selection = document.getSelection?.() ?? window.getSelection?.();
        if (!selection || selection.isCollapsed) {
          ipcRenderer.send('browser:text-selection-cleared');
        }
      } catch (_err) {
        // 静默处理
      }
    }, 10);
  }
});
