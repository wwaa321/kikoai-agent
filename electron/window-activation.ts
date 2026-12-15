/**
 * 主窗口唤醒器（跨平台）
 *
 * 背景（Mac 适配 P1-05）：
 * - Windows 关闭窗口即退出进程，通知点击时窗口基本都在；
 * - macOS 关闭窗口后进程继续驻留（window-all-closed 仅置空 win），
 *   此时系统通知的点击回调拿不到任何 BrowserWindow，点击后毫无反馈。
 *
 * 因此把所有「点击通知 → 唤起主窗口」收敛到本模块：
 * - main.ts 启动阶段注册真正的实现（聚焦已有窗口 / 重建窗口）
 * - 各通知模块只依赖本模块，避免与 main.ts 形成 CommonJS 循环依赖
 */

/** 窗口唤醒实现：由 main.ts 注入 */
type MainWindowActivator = () => void;

let activator: MainWindowActivator | null = null;

/**
 * 注册主窗口唤醒实现
 * 仅在 main.ts 中调用一次；重复调用会覆盖（便于热重载场景）
 */
export function setMainWindowActivator(fn: MainWindowActivator): void {
  activator = fn;
}

/**
 * 唤起主窗口：存在则恢复并聚焦，不存在则重建
 *
 * 说明：
 * - 唤醒失败不能影响通知本身已经弹出的结果，因此这里整体吞掉异常，只记录日志
 * - 未注册实现时（理论上只可能发生在 whenReady 之前）静默降级，不抛错
 */
export function focusOrCreateMainWindow(): void {
  try {
    if (!activator) {
      console.warn('[WindowActivation] 唤醒器尚未注册，忽略本次窗口唤起请求');
      return;
    }
    activator();
  } catch (err: any) {
    console.warn('[WindowActivation] 唤起主窗口失败:', err?.message || err);
  }
}
