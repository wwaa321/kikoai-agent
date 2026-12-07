<script setup lang="ts">
import { ref, computed, onMounted } from 'vue';
import { useToolboxStore } from '../toolbox/ToolboxStore';
import { useUserStore } from '../store/user';
import { resolveIcon } from '../toolbox/icon-resolver';
import type { ToolDefinition } from '../toolbox/types';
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

/** 工具是否启用（enabledMap 缺省视为关闭） */
function isOn(tool: ToolDefinition): boolean {
  return toolboxStore.enabledMap.get(tool.id) ?? false;
}

/** 高级工具且当前未激活：开关禁用并给出提示文案 */
function isLocked(tool: ToolDefinition): boolean {
  return tool.isPremium && !userStore.isPremium;
}

/** 工具图标：侧边栏登记的 lucide 图标名 → 组件；无登记时由 resolveIcon 回退默认图标 */
function toolIcon(tool: ToolDefinition) {
  return resolveIcon(tool.sidebar?.icon || '');
}

/** 分类中文名 */
function categoryLabel(tool: ToolDefinition): string {
  return toolCategories[tool.category] || tool.category;
}

/** 页头总览：已启用工具数（与切换开关同源，不做额外过滤） */
const enabledCount = computed(() => toolboxStore.allTools.filter((t) => isOn(t)).length);

function groupEnabledCount(tools: ToolDefinition[]): number {
  return tools.filter((t) => isOn(t)).length;
}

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
    <!-- 页头：与设置页其它 tab 同一规格（标题 + 副标题 + 右侧总览） -->
    <header class="toolbox-header">
      <div class="page-header-text">
        <h3>工具箱</h3>
        <p class="page-sub">管理扩展工具的启用状态。启用的工具会出现在侧边栏，并作为 Agent 可调用的能力。</p>
      </div>
      <span class="toolbox-summary" :title="`已启用 ${enabledCount} / 共 ${toolboxStore.allTools.length} 个工具`">
        <span class="summary-num">{{ enabledCount }}</span>
        <span class="summary-total">/ {{ toolboxStore.allTools.length }} 已启用</span>
      </span>
    </header>

    <div v-for="(tools, category) in groupedTools" :key="category" class="tool-group">
      <!-- 分组头：分类名 + 该组启用进度 -->
      <div class="group-head">
        <h4 class="group-title">{{ toolCategories[category] || category }}</h4>
        <span class="group-count">{{ groupEnabledCount(tools) }} / {{ tools.length }} 已启用</span>
      </div>

      <div class="tool-list">
        <div
          v-for="tool in tools"
          :key="tool.id"
          class="tool-card"
          :class="{ enabled: isOn(tool), locked: isLocked(tool) }"
        >
          <!-- 主体：图标牌 + 名称/徽章 + mono 元信息 + 描述 -->
          <div class="tool-body">
            <div class="tool-id-row">
              <div class="tool-icon">
                <component :is="toolIcon(tool)" :size="18" :stroke-width="1.6" />
              </div>
              <div class="tool-id-text">
                <div class="tool-name-row">
                  <h4 class="tool-name" :title="tool.name">{{ tool.name }}</h4>
                  <!-- 免费模式：不展示高级徽章，对外表现为全功能免费 -->
                  <span v-if="tool.isPremium && !userStore.isFreeMode" class="premium-badge">高级</span>
                  <!-- 待配置小标：已启用但仓库目录未配置的软提醒 -->
                  <span
                    v-if="shouldShowSetupBadge(tool.id)"
                    class="setup-badge"
                    title="已启用但尚未配置仓库目录，可在 设置 → 笔记仓库 中配置"
                  >
                    <span class="setup-badge-dot"></span>待配置
                  </span>
                </div>
                <span class="tool-meta">{{ categoryLabel(tool) }} · v{{ tool.version }}</span>
              </div>
            </div>
            <p class="tool-desc" :title="tool.description">{{ tool.description }}</p>
          </div>

          <!-- 页脚：打孔撕线 + 状态提示 + 开关 -->
          <div class="tool-foot perf-divider">
            <span class="tool-foot-hint">
              {{ isLocked(tool) ? '需激活高级版后可用' : (isOn(tool) ? '已显示在侧边栏' : '启用后出现在侧边栏') }}
            </span>
            <label class="switch" :class="{ disabled: isLocked(tool) }">
              <input
                type="checkbox"
                :checked="isOn(tool)"
                :disabled="isLocked(tool)"
                @change="handleToggle(tool.id)"
              />
              <span class="slider"></span>
              <span class="label-text">{{ isOn(tool) ? '已启用' : '未启用' }}</span>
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

    <ActivationModal v-model="showActivationModal" />
  </div>
</template>

<style scoped>
/* 页面骨架：滚动交给外层 .settings-content，这里只提供纵向节奏 */
.toolbox-manager {
  padding-bottom: 8px;
}

/* ========== 页头（与设置页其它 tab 同规格） ========== */
.toolbox-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
  gap: 16px;
  padding: 20px 0 14px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 20px;
}

.toolbox-header h3 {
  margin: 0;
  font-size: 17px;
  font-weight: 600;
  letter-spacing: -0.01em;
}

.page-sub {
  margin: 6px 0 0;
  max-width: 520px;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--text-3);
}

/* 总览徽标：mono 数字 + 弱说明，轻拟物小凹槽 */
.toolbox-summary {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  flex: none;
  padding: 5px 10px;
  border: 1px solid var(--border-soft);
  border-radius: 7px;
  background: var(--chip-bg);
  font-family: var(--mono);
}

.summary-num {
  font-size: 14px;
  font-weight: 600;
  color: var(--accent);
}

.summary-total {
  font-size: 10.5px;
  color: var(--text-3);
}

/* ========== 分组 ========== */
.tool-group {
  margin-bottom: 24px;
}

.group-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 10px;
}

.group-title {
  margin: 0;
  font-size: 12.5px;
  font-weight: 600;
  letter-spacing: 0.02em;
  color: var(--text-2);
}

.group-count {
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-3);
}

.tool-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  gap: 16px;
}

/* ========== 卡片 ========== */
.tool-card {
  display: flex;
  flex-direction: column;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  box-shadow: var(--shadow-1);
  transition: border-color 0.15s;
  /* 打孔缺口需要卡片裁剪（与人格工牌/服务商卡片一致） */
  overflow: hidden;
}

.tool-card:hover {
  border-color: var(--text-3);
}

/* 启用态：只做描边与撕线转强调色，不整卡铺色
   （同屏可能有多个工具启用，铺色会变成一墙橙色） */
.tool-card.enabled {
  border-color: rgba(var(--accent-rgb), 0.45);
  --perf-line: rgba(var(--accent-rgb), 0.45);
  --perf-ring: rgba(var(--accent-rgb), 0.7);
}

/* 高级未激活：整体压一档，明确"不可操作" */
.tool-card.locked {
  background: var(--panel-2);
}

.tool-body {
  flex: 1;
  padding: 12px;
}

.tool-id-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

/* 图标牌：点阵底纹 + 顶部内高光，模拟压印铭牌 */
.tool-icon {
  position: relative;
  width: 44px;
  height: 44px;
  border-radius: 10px;
  flex: none;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--panel-2);
  border: 1px solid var(--border-soft);
  color: var(--text-2);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.55);
}

.tool-icon::before {
  content: '';
  position: absolute;
  inset: 0;
  color: var(--text-2);
  opacity: 0.18;
  background-image: radial-gradient(currentColor 1px, transparent 1px);
  background-size: 8px 8px;
}

.tool-icon > * {
  position: relative;
}

:root[data-theme='dark'] .tool-icon {
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06);
}

.tool-card.enabled .tool-icon {
  background: var(--panel);
  border-color: rgba(var(--accent-rgb), 0.5);
  color: var(--accent);
}

.tool-id-text {
  flex: 1;
  min-width: 0;
}

.tool-name-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.tool-name {
  margin: 0;
  min-width: 0;
  font-size: 15px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* mono 元信息：分类 · 版本 */
.tool-meta {
  display: block;
  margin-top: 3px;
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 徽章：紧凑档，避免和名称抢宽度 */
.premium-badge {
  flex: none;
  padding: 1px 5px;
  border: 1px solid var(--warn-border);
  border-radius: 4px;
  background: var(--warn-bg);
  color: var(--warn);
  font-size: 10px;
  font-weight: 600;
  white-space: nowrap;
}

/* 待配置小标：中性弱提醒（非警告非错误），圆点沿用项目 6px 状态点语言 */
.setup-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
  padding: 1px 5px;
  border: 1px solid var(--border-soft);
  border-radius: 4px;
  background: var(--chip-bg);
  color: var(--text-2);
  font-size: 10px;
  white-space: nowrap;
}

.setup-badge-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--warn);
  flex: none;
}

/* 描述：两行截断，保留更多语义 */
.tool-desc {
  margin: 10px 0 0;
  font-size: 12px;
  line-height: 1.55;
  color: var(--text-2);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

/* ========== 页脚（打孔撕线由全局 .perf-divider 提供） ========== */
.tool-foot-hint {
  min-width: 0;
  font-size: 11px;
  color: var(--text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tool-card.enabled .tool-foot-hint {
  color: var(--accent);
}

/* label.switch 为 input checkbox 结构（与全局 span.switch 元素隔离，
   阶段1 决策保留），此处仅令牌化颜色 */
.switch {
  display: flex;
  align-items: center;
  position: relative;
  flex: none;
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
  width: 32px;
  height: 18px;
  background-color: var(--track-off);
  border-radius: var(--radius-full);
  position: relative;
  transition: 0.15s ease;
  flex: none;
}

.slider:before {
  position: absolute;
  content: '';
  height: 14px;
  width: 14px;
  left: 2px;
  top: 2px;
  background-color: #fff;
  transition: 0.15s;
  border-radius: 50%;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.18);
}

input:checked + .slider {
  background-color: var(--accent);
}

input:checked + .slider:before {
  transform: translateX(14px);
}

/* 状态文案已由页脚 hint 承担，label 文本只保留给读屏 */
.label-text {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}
</style>
