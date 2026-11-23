<script setup lang="ts">
import { ref, computed, onMounted } from 'vue';
import { useToolboxStore } from '../toolbox/ToolboxStore';
import { useUserStore } from '../store/user';
import ActivationModal from './ActivationModal.vue';

const toolboxStore = useToolboxStore();
const userStore = useUserStore();
const showActivationModal = ref(false);

// ---- note-vault 待配置状态（软耦合标记）----
// 拉取失败时 ready 兜底为 true（宁漏报勿误报）；组件随 v-if 切入重新挂载，数据必然新鲜
const noteVaultStatus = ref<{ enabled: boolean; ready: boolean }>({ enabled: false, ready: true });

/** 判断工具是否显示"待配置"小标：仅 note-vault 且已启用但仓库目录未配置 */
function shouldShowSetupBadge(toolId: string): boolean {
  return toolId === 'note-vault' && noteVaultStatus.value.enabled && !noteVaultStatus.value.ready;
}

onMounted(async () => {
  try {
    const res = await window.electron.config.getStatus();
    if (res.success && res.data) {
      noteVaultStatus.value = {
        enabled: res.data.noteVaultEnabled,
        ready: res.data.vaultReady,
      };
    }
  } catch (err) {
    // 状态获取失败保持默认（不显示标记），绝不误报
    console.error('[ToolboxManager] 获取配置状态失败:', err);
  }
});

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
          <div v-for="tool in tools" :key="tool.id" class="tool-card card card-hover" :class="{ 'card-selected': toolboxStore.enabledMap.get(tool.id) ?? false }">
            <div class="tool-card-header">
              <div class="tool-info">
                <div class="tool-name-row">
                  <span class="tool-name">{{ tool.name }}</span>
                  <!-- 免费模式：不展示高级徽章，对外表现为全功能免费 -->
                  <span v-if="tool.isPremium && !userStore.isFreeMode" class="premium-badge">👑 高级</span>
                  <!-- 待配置小标（纯 CSS 圆点胶囊）：已启用但仓库目录未配置的软提醒 -->
                  <span
                    v-if="shouldShowSetupBadge(tool.id)"
                    class="setup-badge"
                    title="已启用但尚未配置仓库目录，可在 设置 → 笔记仓库 中配置"
                  >
                    <span class="setup-badge-dot"></span>待配置
                  </span>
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
        <span class="face">·︿·</span>
        <span class="title">暂无可用工具</span>
        <span class="hint">启用扩展工具后，它们会出现在侧边栏</span>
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
  color: var(--text-2);
  margin: 0 0 14px 0;
  text-transform: uppercase;
  letter-spacing: 0.5px;
}

.tool-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  gap: 16px;
}

/* 卡片底座走全局 .card（--panel/--border/--r-md/--shadow-1），
   hover 描边加深走 .card-hover，启用态走 .card-selected */
.tool-card {
  padding: 20px;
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

/* 高级徽章：暖金语义（与激活状态徽章同语言） */
.premium-badge {
  font-size: var(--fs-sm);
  padding: 2px 8px;
  border-radius: var(--r-sm);
  background: var(--warn-bg);
  color: var(--warn);
  border: 1px solid var(--warn-border);
}

/* 待配置小标：中性弱提醒（非警告非错误），圆点沿用项目 6px 状态点语言 */
.setup-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: var(--fs-sm);
  padding: 2px 8px;
  border-radius: var(--r-sm);
  background: var(--chip-bg);
  color: var(--text-2);
  border: 1px solid var(--border-soft);
}

.setup-badge-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--warn);
  flex-shrink: 0;
}

.tool-desc {
  font-size: var(--fs-sm);
  color: var(--text-2);
  margin: 0;
  line-height: 1.5;
}

.tool-card-footer {
  margin-top: 14px;
  padding-top: 14px;
  border-top: 1px solid var(--border-soft);
}

/* label.switch 为 input checkbox 结构（与全局 span.switch 元素隔离，
   阶段1 决策保留），此处仅令牌化颜色 */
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

/* 滑块轨道：关闭 --track-off / 开启 --accent，白圆滑块（规范 5.1 语言） */
.slider {
  width: 38px;
  height: 22px;
  background-color: var(--track-off);
  border-radius: var(--radius-full);
  position: relative;
  transition: 0.15s ease;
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
  background-color: #fff;
  transition: 0.15s;
  border-radius: 50%;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.15);
}

input:checked + .slider {
  background-color: var(--accent);
}

input:checked + .slider:before {
  transform: translateX(16px);
}

.label-text {
  font-size: var(--fs-sm);
  color: var(--text-2);
}
</style>
