/**
 * Widget 注册入口
 *
 * 在应用启动时调用 registerBuiltinWidgets()，
 * 将所有预置字段 Widget 与视图 Widget 注册到 WidgetRegistry。
 *
 * 字段 Widget 覆盖全部 13 种 FieldType：
 * string / text / number / boolean / enum / date /
 * multi-enum / datetime / image / file / tag / relation / json
 *
 * 视图 Widget 覆盖全部 10 种 ViewWidgetType：
 * SearchBar / Table / Form / Pagination / Toolbar /
 * Gallery / Kanban / Timeline / Chart / Statistics
 *
 * 性能优化（L3）：字段 Widget 使用 defineAsyncComponent 懒加载，
 * 视图 Widget 仍为静态 import（切换视图时需要即时响应，懒加载反而造成闪烁）。
 */

import { defineAsyncComponent } from 'vue';
import { widgetRegistry } from '../aaa-runtime/widget-registry';

// 视图 Widget（静态 import，切换视图时需即时响应）
import SearchBar from './views/SearchBar.vue';
import Table from './views/Table.vue';
import Form from './views/Form.vue';
import Pagination from './views/Pagination.vue';
import Toolbar from './views/Toolbar.vue';
import Gallery from './views/Gallery.vue';
import Kanban from './views/Kanban.vue';
import Timeline from './views/Timeline.vue';
import Chart from './views/Chart.vue';
import Statistics from './views/Statistics.vue';

/** 标记是否已注册，避免重复注册 */
let registered = false;

/** 注册所有预置 Widget */
export function registerBuiltinWidgets(): void {
  if (registered) return;

  // ── 字段 Widget（异步加载，减小首屏体积） ──
  widgetRegistry.registerFieldWidget({
    type: 'string',
    component: defineAsyncComponent(() => import('./fields/TextInput.vue')),
    displayName: '短文本',
    defaultLayout: 'full',
  });
  widgetRegistry.registerFieldWidget({
    type: 'text',
    component: defineAsyncComponent(() => import('./fields/Textarea.vue')),
    displayName: '长文本',
    defaultLayout: 'full',
  });
  widgetRegistry.registerFieldWidget({
    type: 'number',
    component: defineAsyncComponent(() => import('./fields/NumberInput.vue')),
    displayName: '数值',
    defaultLayout: 'half',
  });
  widgetRegistry.registerFieldWidget({
    type: 'boolean',
    component: defineAsyncComponent(() => import('./fields/Switch.vue')),
    displayName: '开关',
    defaultLayout: 'third',
  });
  widgetRegistry.registerFieldWidget({
    type: 'enum',
    component: defineAsyncComponent(() => import('./fields/Select.vue')),
    displayName: '单选',
    defaultLayout: 'half',
  });
  widgetRegistry.registerFieldWidget({
    type: 'date',
    component: defineAsyncComponent(() => import('./fields/DatePicker.vue')),
    displayName: '日期',
    defaultLayout: 'half',
  });
  widgetRegistry.registerFieldWidget({
    type: 'multi-enum',
    component: defineAsyncComponent(() => import('./fields/MultiSelect.vue')),
    displayName: '多选',
    defaultLayout: 'full',
  });
  widgetRegistry.registerFieldWidget({
    type: 'datetime',
    component: defineAsyncComponent(() => import('./fields/DateTimePicker.vue')),
    displayName: '日期时间',
    defaultLayout: 'half',
  });
  widgetRegistry.registerFieldWidget({
    type: 'image',
    component: defineAsyncComponent(() => import('./fields/ImageUploader.vue')),
    displayName: '图片',
    defaultLayout: 'full',
  });
  widgetRegistry.registerFieldWidget({
    type: 'file',
    component: defineAsyncComponent(() => import('./fields/FileUploader.vue')),
    displayName: '文件',
    defaultLayout: 'full',
  });
  widgetRegistry.registerFieldWidget({
    type: 'tag',
    component: defineAsyncComponent(() => import('./fields/TagInput.vue')),
    displayName: '标签',
    defaultLayout: 'full',
  });
  widgetRegistry.registerFieldWidget({
    type: 'relation',
    component: defineAsyncComponent(() => import('./fields/RelationSelect.vue')),
    displayName: '关联',
    defaultLayout: 'half',
  });
  widgetRegistry.registerFieldWidget({
    type: 'json',
    component: defineAsyncComponent(() => import('./fields/JsonEditor.vue')),
    displayName: 'JSON',
    defaultLayout: 'full',
  });

  // ── 视图 Widget（静态 import，切换视图时需即时响应） ──
  widgetRegistry.registerViewWidget('SearchBar', SearchBar);
  widgetRegistry.registerViewWidget('Table', Table);
  widgetRegistry.registerViewWidget('Form', Form);
  widgetRegistry.registerViewWidget('Pagination', Pagination);
  widgetRegistry.registerViewWidget('Toolbar', Toolbar);
  widgetRegistry.registerViewWidget('Gallery', Gallery);
  widgetRegistry.registerViewWidget('Kanban', Kanban);
  widgetRegistry.registerViewWidget('Timeline', Timeline);
  widgetRegistry.registerViewWidget('Chart', Chart);
  widgetRegistry.registerViewWidget('Statistics', Statistics);

  registered = true;
}
