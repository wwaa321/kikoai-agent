/**
 * 心跳工具 — Agent Handlers
 *
 * 供 Agent 在对话模式下调用心跳相关操作。
 */

export const agentHandlers: Record<string, (...args: any[]) => any> = {
  heartbeat_trigger: async (args: any) => {
    const { rule_id } = args;
    try {
      await window.electron.heartbeat.triggerManual(rule_id);
      return `已手动触发心跳规则: ${rule_id}`;
    } catch (err: any) {
      return `触发心跳失败: ${err.message}`;
    }
  },

  heartbeat_list_rules: async () => {
    try {
      const rules = await window.electron.heartbeat.listRules();
      if (!rules || rules.length === 0) return '当前没有心跳规则';
      return rules.map((r: any, i: number) => {
        const status = r.enabled ? 'ON' : 'OFF';
        const mode = r.execMode === 'stationed' ? '驻守' : '外出';
        return `${i + 1}. [${status}][${mode}] ${r.name}: ${r.description || r.actions?.[0]?.instruction || ''}`;
      }).join('\n');
    } catch (err: any) {
      return `获取心跳规则列表失败: ${err.message}`;
    }
  },

  heartbeat_toggle_rule: async (args: any) => {
    const { rule_id, enabled } = args;
    try {
      await window.electron.heartbeat.toggleRule(rule_id, enabled);
      return `已${enabled ? '启用' : '禁用'}心跳规则: ${rule_id}`;
    } catch (err: any) {
      return `切换心跳规则状态失败: ${err.message}`;
    }
  },
};
