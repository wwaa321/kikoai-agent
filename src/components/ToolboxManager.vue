<script setup lang="ts">
import { ref, computed } from 'vue';
import { useToolboxStore } from '../toolbox/ToolboxStore';
import { useUserStore } from '../store/user';
import ActivationModal from './ActivationModal.vue';

const toolboxStore = useToolboxStore();
const userStore = useUserStore();
const showActivationModal = ref(false);

const toolCategories: Record<string, string> = {
  productivity: '效率工具',
  reminder: '提醒工具',
  note: '笔记工具',
  social: '社交工具',
  other: '其他工具',
};

const groupedTools = computed(() => {
  const groups: Record<string, typeof toolboxStore.allTools> = {};
  for (const tool of toolboxStore.allTools) {
    const cat = tool.category;
    if (!groups[cat]) groups[cat] = [];
    groups[cat].push(tool);
  }
  return groups;
});

async function handleToggle(toolId: string) {
  const tool = toolboxStore.registry.get(toolId);
  if (!tool) return;

  if (tool.isPremium && !userStore.isPremium) {
    showActivationModal.value = true;
    return;
  }

  const currentState = toolboxStore.enabledMap.get(toolId) ?? false;
  const result = await toolboxStore.toggleTool(toolId, !currentState);
  if (!result.success && result.reason === 'premium_required') {
    showActivationModal.value = true;
  }
}
</script>

<template>
  <div class="toolbox-manager">
    <div class="toolbox-header">
      <h2>工具箱</h2>
      <p class="hint">管理扩展工具的启用状态，启用后工具将出现在侧边栏</p>
    </div>

    <div class="toolbox-content">
      <div v-for="(tools, category) in groupedTools" :key="category" class="tool-group">
        <h3 class="group-title">{{ toolCategories[category] || category }}</h3>
        <div class="tool-list">
          <div v-for="tool in tools" :key="tool.id" class="tool-card" :class="{ active: toolboxStore.enabledMap.get(tool.id) ?? false }">
            <div class="tool-card-header">
              <div class="tool-info">
                <div class="tool-name-row">
                  <span class="tool-name">{{ tool.name }}</span>
                  <span v-if="tool.isPremium" class="premium-badge">👑 高级</span>
                </div>
                <p class="tool-desc">{{ tool.description }}</p>
              </div>
            </div>
            <div class="tool-card-footer">
              <label class="switch" :class="{ disabled: tool.isPremium && !userStore.isPremium }">
                <input
                  type="checkbox"
                  :checked="toolboxStore.enabledMap.get(tool.id) ?? false"
                  :disabled="tool.isPremium && !userStore.isPremium"
                  @change="handleToggle(tool.id)"
                />
                <span class="slider"></span>
                <span class="label-text">{{ (toolboxStore.enabledMap.get(tool.id) ?? false) ? '已启用' : '未启用' }}</span>
              </label>
            </div>
          </div>
        </div>
      </div>

      <div v-if="toolboxStore.allTools.length === 0" class="empty-state">
        <p>暂无可用工具</p>
      </div>
    </div>

    <ActivationModal v-model="showActivationModal" />
  </div>
</template>

<style scoped>
.toolbox-manager {
  height: 100%;
  overflow-y: auto;
  padding: 24px;
}

.toolbox-header {
  margin-bottom: 24px;
}

.toolbox-header h2 {
  font-size: var(--fs-xl);
  font-weight: 500;
  margin: 0 0 8px 0;
  color: var(--text);
}

.hint {
  font-size: var(--fs-base);
  color: var(--muted);
  margin: 0;
}

.tool-group {
  margin-bottom: 28px;
}

.group-title {
  font-size: var(--fs-base);
  font-weight: 500;
  color: var(--muted);
  margin: 0 0 14px 0;
  text-transform: uppercase;
  letter-spacing: 0.5px;
}

.tool-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  gap: 16px;
}

.tool-card {
  background: var(--card-bg, rgba(255, 255, 255, 0.03));
  border: 1px solid var(--card-border, rgba(255, 255, 255, 0.04));
  border-radius: var(--radius-lg);
  padding: 20px;
  transition: all 0.25s ease;
}

.tool-card:hover {
  background: var(--hover-bg, rgba(255, 255, 255, 0.045));
}

.tool-card.active {
  border-color: var(--accent);
  background: var(--accent-glow);
  box-shadow: 0 0 0 1px var(--accent), inset 0 0 12px var(--accent-glow);
}

.tool-card-header {
  margin-bottom: 14px;
}

.tool-info {
  flex: 1;
  min-width: 0;
}

.tool-name-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}

.tool-name {
  font-size: var(--fs-md);
  font-weight: 500;
  color: var(--text);
}

.premium-badge {
  font-size: var(--fs-sm);
  padding: 2px 8px;
  border-radius: var(--radius-lg);
  background: rgba(255, 215, 0, 0.12);
  color: var(--warning);
  border: 1px solid rgba(255, 215, 0, 0.25);
}

.tool-desc {
  font-size: var(--fs-sm);
  color: var(--muted);
  margin: 0;
  line-height: 1.5;
}

.tool-card-footer {
  margin-top: 14px;
  padding-top: 14px;
  border-top: 1px solid var(--line, rgba(255, 255, 255, 0.06));
}

.switch {
  display: flex;
  align-items: center;
  cursor: pointer;
}

.switch.disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.switch input {
  display: none;
}

.slider {
  width: 38px;
  height: 22px;
  background-color: var(--input-border);
  border-radius: var(--radius-full);
  position: relative;
  transition: 0.3s ease;
  margin-right: 12px;
  flex-shrink: 0;
}

.slider:before {
  position: absolute;
  content: "";
  height: 16px;
  width: 16px;
  left: 3px;
  bottom: 3px;
  background-color: var(--muted);
  transition: 0.3s;
  border-radius: 50%;
}

input:checked + .slider {
  background-color: var(--neon-purple);
}

input:checked + .slider:before {
  transform: translateX(16px);
  background-color: var(--bg);
}

.label-text {
  font-size: var(--fs-sm);
  color: var(--muted);
}

.empty-state {
  text-align: center;
  padding: 40px 0;
  color: var(--muted);
  font-size: var(--fs-md);
}

/* Light theme */
:root[data-theme="light"] .tool-card {
  background: rgba(0, 0, 0, 0.02);
  border: 1px solid rgba(0, 0, 0, 0.03);
}

:root[data-theme="light"] .tool-card:hover {
  background: rgba(0, 0, 0, 0.03);
}

:root[data-theme="light"] .slider {
  background-color: rgba(0, 0, 0, 0.1);
}
</style>
