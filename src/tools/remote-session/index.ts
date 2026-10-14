import type { ToolDefinition } from '../../toolbox/types';

/**
 * 远程会话工具（WS 远程对话方案 P1，见 docs/remote-session-design.md 5.3 节）
 * 桌面端服务配置页：服务启停、端口、配对新设备（二维码）、设备管理、会话日志
 */
export const remoteSessionTool: ToolDefinition = {
  id: 'remote-session',
  name: '远程会话',
  description: '让手机通过局域网/公网与桌面端 Agent 实时对话，支持扫码配对与设备管理',
  category: 'other',
  version: '1.0.0',
  isPremium: true,

  sidebar: {
    id: 'remote-session',
    icon: 'Smartphone',
    label: '远程',
    order: 121,
    component: 'RemoteSessionView',
  },

  agentFunctions: [],

  onEnable: async () => {
    console.log('[RemoteSession] Tool enabled');
  },

  onDisable: async () => {
    // 禁用时停止 WS 服务（释放端口与连接）
    try {
      await window.electron.remoteSession.stop();
    } catch { /* ignore */ }
    console.log('[RemoteSession] Tool disabled, service stopped');
  },
};
