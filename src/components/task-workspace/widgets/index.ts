/**
 * Task Workspace Widget 注册入口
 *
 * 在应用启动时调用 registerTaskWorkspaceWidgets()，
 * 将 12 个预置 Widget 注册到 taskWorkspaceWidgetRegistry。
 *
 * 覆盖的 WidgetType（见 src/task-workspace/types.ts）：
 * DataTable / MetricCard / MarkdownText / ComparisonGrid / InfoCard / TimelineView / Diagram / DataChart
 * PaperList / EvidenceBoard / ClaimVerifyCard（科研三件套，与 Agent 增强工具镜像）
 * Mermaid（形状语义图表：泳道流程/时序/状态/ER，与 Diagram 互补）
 *
 * 注意：与 AAA Runtime 的 WidgetRegistry 物理隔离，互不影响。
 */

import { taskWorkspaceWidgetRegistry } from '../../../task-workspace/widget-registry';
import DataTable from './DataTable.vue';
import MetricCard from './MetricCard.vue';
import MarkdownText from './MarkdownText.vue';
import ComparisonGrid from './ComparisonGrid.vue';
import InfoCard from './InfoCard.vue';
import TimelineView from './TimelineView.vue';
import Diagram from './Diagram.vue';
import DataChart from './DataChart.vue';
import PaperList from './PaperList.vue';
import EvidenceBoard from './EvidenceBoard.vue';
import ClaimVerifyCard from './ClaimVerifyCard.vue';
import Mermaid from './Mermaid.vue';

/** 标记是否已注册，避免重复注册 */
let registered = false;

/** 注册所有 Task Workspace 预置 Widget */
export function registerTaskWorkspaceWidgets() {
  if (registered) return;

  taskWorkspaceWidgetRegistry.register('DataTable', DataTable);
  taskWorkspaceWidgetRegistry.register('MetricCard', MetricCard);
  taskWorkspaceWidgetRegistry.register('MarkdownText', MarkdownText);
  taskWorkspaceWidgetRegistry.register('ComparisonGrid', ComparisonGrid);
  taskWorkspaceWidgetRegistry.register('InfoCard', InfoCard);
  taskWorkspaceWidgetRegistry.register('TimelineView', TimelineView);
  taskWorkspaceWidgetRegistry.register('Diagram', Diagram);
  taskWorkspaceWidgetRegistry.register('DataChart', DataChart);
  taskWorkspaceWidgetRegistry.register('PaperList', PaperList);
  taskWorkspaceWidgetRegistry.register('EvidenceBoard', EvidenceBoard);
  taskWorkspaceWidgetRegistry.register('ClaimVerifyCard', ClaimVerifyCard);
  taskWorkspaceWidgetRegistry.register('Mermaid', Mermaid);

  registered = true;
}
