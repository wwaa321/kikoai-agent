/**
 * Agent 活动锁 — 全局并发控制
 *
 * 确保同一时刻只有一个 Agent 执行上下文处于活跃状态。
 * 优先级：conversation > scheduler > heartbeat
 *
 * 使用方式：
 * - 对话入口 (llm.ts): tryAcquire('conversation') → release('conversation')
 * - 定时任务 (scheduler-service.ts): tryAcquire('scheduler') → release('scheduler')
 * - 心跳执行 (heartbeat-service.ts): tryAcquire('heartbeat') → release('heartbeat')
 */

export type AgentActivityType = 'conversation' | 'scheduler' | 'heartbeat';

class AgentActivityLockImpl {
  /** 当前活跃的活动类型 */
  private currentActivity: AgentActivityType | null = null;

  /** 活动开始时间 */
  private acquiredAt: number = 0;

  /** 优先级映射：数字越大优先级越高 */
  private readonly priority: Record<AgentActivityType, number> = {
    conversation: 3,
    scheduler: 2,
    heartbeat: 1,
  };

  /**
   * 尝试获取活动锁
   * @param type 活动类型
   * @returns true=获取成功，false=锁被占用
   */
  tryAcquire(type: AgentActivityType): boolean {
    if (this.currentActivity === null) {
      this.currentActivity = type;
      this.acquiredAt = Date.now();
      return true;
    }

    // 高优先级可以抢占低优先级（对话可抢占心跳和定时任务）
    if (this.priority[type] > this.priority[this.currentActivity]) {
      console.warn(
        `[AgentLock] ${type} preempting ${this.currentActivity} ` +
        `(held for ${Date.now() - this.acquiredAt}ms)`
      );
      this.currentActivity = type;
      this.acquiredAt = Date.now();
      return true;
    }

    return false;
  }

  /**
   * 释放活动锁
   * @param type 活动类型（必须与获取时一致）
   */
  release(type: AgentActivityType): void {
    if (this.currentActivity === type) {
      this.currentActivity = null;
      this.acquiredAt = 0;
    }
  }

  /** 查询当前活跃活动 */
  getCurrentActivity(): AgentActivityType | null {
    return this.currentActivity;
  }

  /** 锁是否被占用 */
  isLocked(): boolean {
    return this.currentActivity !== null;
  }

  /** 锁是否被指定类型占用 */
  isHeldBy(type: AgentActivityType): boolean {
    return this.currentActivity === type;
  }

  /** 锁已持有时间（ms） */
  getHeldDuration(): number {
    if (!this.currentActivity) return 0;
    return Date.now() - this.acquiredAt;
  }
}

/** 全局单例 */
export const agentActivityLock = new AgentActivityLockImpl();
