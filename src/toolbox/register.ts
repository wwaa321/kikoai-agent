import { useToolboxStore } from './ToolboxStore';
import { memoTool } from '../tools/memo';
import { todolistTool } from '../tools/todolist';
import { schedulerTool } from '../tools/scheduler';
import { communicationTool } from '../tools/communication';
import { remoteSessionTool } from '../tools/remote-session';
import { browserTool } from '../tools/browser';
import { noteVaultTool } from '../tools/note-vault';
import { quickCommandTool } from '../tools/quick-commands';
import { memoryTool } from '../tools/memory';
import { capabilityCenterTool } from '../tools/capability-center';
import { heartbeatTool } from '../tools/heartbeat';
import { aaaRuntimeTool } from '../tools/aaa-runtime';
import { visionTool } from '../tools/vision';
import { taskWorkspaceTool } from '../tools/task-workspace';
import { agentEnhancementTool } from '../tools/agent-enhancement';

export function registerAllTools() {
  const store = useToolboxStore();
  store.registerTools([
    noteVaultTool,
    memoTool,
    todolistTool,
    schedulerTool,
    communicationTool,
    remoteSessionTool,
    browserTool,
    quickCommandTool,
    memoryTool,
    capabilityCenterTool,
    heartbeatTool,
    aaaRuntimeTool,
    visionTool,
    taskWorkspaceTool,
    agentEnhancementTool,
  ]);
}
