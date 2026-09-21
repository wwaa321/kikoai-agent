# Custom Capability 协同机制实现计划

## Context

AAA Runtime 的 `custom` 能力类型当前是"死数据"——类型定义了 `CustomCapabilityBinding`（仅 `capabilityId` + `bindingField`），但后端不读、前端 Toolbar 不能路由、无执行入口。

本计划实现 custom capability 与 capability-center 的完整协同：
- 用户通过对话让 Agent 为应用绑定外部能力（如"发邮件""生成图片"）
- Agent 自动生成字段映射（inputMapping/outputMapping），用户零配置
- 应用 Toolbar 显示能力按钮，用户点击对选中记录执行能力调用
- 执行结果可选回填到记录字段

**核心设计原则**：
1. 映射由 Agent 在绑定时一次性生成（Agent 本身是 LLM），运行时直接按固定映射执行，无额外 LLM 开销
2. 独立工具 `aaa_capability_bind`/`aaa_capability_unbind`，与 create/update 分离，避免 Agent 擅自绑定
3. 映射逻辑收敛在后端 IPC handler，前端只传 `(appId, capabilityId, recordId)`

---

## 改动清单

### 1. 类型扩展（前后端两份 types.ts）

**文件**：
- [electron/aaa-runtime/types.ts](file:///d:/project/kikoai_plus/electron/aaa-runtime/types.ts)（L172-178）
- [src/aaa-runtime/types.ts](file:///d:/project/kikoai_plus/src/aaa-runtime/types.ts)（L135-138）

`CustomCapabilityBinding` 扩展为：
```typescript
export interface CustomCapabilityBinding {
  capabilityId: string;
  buttonLabel: string;
  inputMapping: Record<string, { field: string } | { literal: string }>;
  outputMapping?: Record<string, string>;
  /** @deprecated 已被 inputMapping 取代，保留仅为向后兼容 */
  bindingField?: string;
}
```

`bindingField` 保留为 deprecated（旧数据兼容），新逻辑不读取。

---

### 2. 新增 Agent 工具（electron/aaa-runtime/index.ts）

**文件**：[electron/aaa-runtime/index.ts](file:///d:/project/kikoai_plus/electron/aaa-runtime/index.ts)

**新增 import**：
```typescript
import { capabilityRegistry } from '../capability-registry';
```

**aaa_capability_bind 工具**（追加到 registerAppLevelAgentTools 的 tools 数组）：
- 参数：`app_id`(必填) / `capability_id`(必填) / `button_label`(必填) / `input_mapping`(必填) / `output_mapping`(可选)
- 工具描述明确引导："绑定前必须先调用 capability_discover 查看目标能力的 inputSchema，然后对照应用的 schema 字段生成 input_mapping"
- input_mapping 格式示例：`{"to": {"field": "email"}, "lang": {"literal": "zh-CN"}}`
- output_mapping 格式示例：`{"image_url": "cover"}`
- 带 `x-hitl: { type: 'confirm', message: '允许 Agent 为应用「{app_id}」绑定能力「{capability_id}」吗？', timeout: 300_000 }`
- handler 逻辑：
  1. 兼容 input_mapping/output_mapping 序列化为字符串的情况（JSON.parse）
  2. `registry.get(app_id)` 取 app
  3. 过滤掉同 capabilityId 的旧绑定，追加新 binding
  4. 若 capabilities 数组不含 'custom'，追加 'custom'
  5. `registry.update(app_id, { capability: { ...app.capability } })`
  6. `notifyAppUpdated(updatedApp)`
  7. 返回中文成功消息（不抛异常，错误 return 字符串）

**aaa_capability_unbind 工具**：
- 参数：`app_id`(必填) / `capability_id`(必填)
- 带 x-hitl
- handler 逻辑：过滤 customCapabilities 移除指定项 → 若变空则从 capabilities 移除 'custom' → registry.update → notifyAppUpdated

---

### 3. 前端声明同步（src/tools/aaa-runtime/index.ts）

**文件**：[src/tools/aaa-runtime/index.ts](file:///d:/project/kikoai_plus/src/tools/aaa-runtime/index.ts)

**agentFunctions 追加 3 条**（补 aaa_app_get 缺失 + 新增 bind/unbind）：
- `aaa_app_get`：精简声明（之前仅靠后端 dynamicToolRegistry 暴露，前端声明缺失）
- `aaa_capability_bind`：精简声明
- `aaa_capability_unbind`：精简声明

**agentHandlers 追加 3 个薄包装**：
- `aaa_app_get`：调 `window.electron.aaa.getApp` → JSON.stringify 返回
- `aaa_capability_bind`：getApp → 构造新 capability → updateApp
- `aaa_capability_unbind`：getApp → 过滤 customCapabilities → updateApp

---

### 4. IPC 通道（后端 handler + preload 暴露）

**文件**：
- [electron/aaa-runtime/index.ts](file:///d:/project/kikoai_plus/electron/aaa-runtime/index.ts)（registerIPCHandlers 内）
- [electron/preload.ts](file:///d:/project/kikoai_plus/electron/preload.ts)（aaa 命名空间）

**新增 `aaa:execute-custom-capability` IPC 通道**：

后端 handler 逻辑（在 registerIPCHandlers 的"AI 能力"区块后追加）：
```
1. registry.get(appId) 取 app 配置
2. 从 app.capability.customCapabilities 找到 binding
3. registry.getStorage().findById(appId, schema, recordId) 查记录
4. 按 inputMapping 构造 args：
   - { field: "email" } → args[paramName] = record["email"]
   - { literal: "zh-CN" } → args[paramName] = "zh-CN"
5. capabilityRegistry.execute(db, capabilityId, args)
6. 若有 outputMapping 且成功：按映射回填到记录（storage.update）
   - 回填失败不阻断，try/catch 包裹
7. 返回 ExecuteResult { success, data?, error? }
```

**preload.ts** aaa 命名空间新增：
```typescript
executeCustomCapability: (appId: string, capabilityId: string, recordId: string) =>
  ipcRenderer.invoke('aaa:execute-custom-capability', { appId, capabilityId, recordId }),
```

---

### 5. 前端 Toolbar 改造（src/aaa-runtime/RuntimeView.vue）

**文件**：[src/aaa-runtime/RuntimeView.vue](file:///d:/project/kikoai_plus/src/aaa-runtime/RuntimeView.vue)

**5.1 新增选中记录状态**（L38 附近）：
```typescript
const selectedRow = ref<Record<string, any> | null>(null);
```

**5.2 绑定 row-click 事件**：
- Table（L483-494）：追加 `@row-click="onRowClick"`
- Gallery（L511-521）：追加 `@row-click="onRowClick"`
- Kanban（L525-537）：追加 `@row-click="onRowClick"`

**5.3 onRowClick 函数**：
```typescript
function onRowClick(row: Record<string, any>) {
  selectedRow.value = row;
}
```

**5.4 toolbarActions 计算属性增强**（L139-152）：
- 现有按钮逻辑不变
- 追加：从 `props.app.capability.customCapabilities` 生成按钮
- 按钮格式：`{ id: 'custom:${cap.capabilityId}', label: cap.buttonLabel, icon: '⚡' }`

**5.5 onToolbarAction 增强**（L155-166）：
- 在 switch 前判断 `actionId.startsWith('custom:')`
- 提取 capabilityId，调 `executeCustomCapability(capabilityId)`
- 未匹配的 actionId 走原 default 分支

**5.6 executeCustomCapability 函数**：
```typescript
async function executeCustomCapability(capabilityId: string) {
  if (!selectedRow.value) {
    showAlert('请先选择记录', '请先点击列表中的一条记录，再执行此能力。');
    return;
  }
  try {
    const result = await window.electron.aaa.executeCustomCapability(
      props.app.id, capabilityId, selectedRow.value.id
    );
    if (result.success) {
      const dataStr = result.data ? JSON.stringify(result.data, null, 2) : '（无返回数据）';
      showAlert('能力执行成功', dataStr);
      await loadData();
      if (!isListView.value) await loadAllRows();
    } else {
      showAlert('能力执行失败', result.error || '未知错误');
    }
  } catch (err: any) {
    showAlert('能力执行异常', err.message ?? String(err));
  }
}
```

---

### 6. 工具描述调整（electron/aaa-runtime/index.ts）

**aaa_app_create 的 capability 参数描述**追加：
> 注意：创建应用时不要主动绑定 custom 能力（customCapabilities 留空）。如需绑定外部能力，请在应用创建后使用 aaa_capability_bind 工具。

**aaa_app_update 的 capability 参数描述**追加：
> custom 能力的绑定/解绑请使用 aaa_capability_bind / aaa_capability_unbind 工具，不要通过 aaa_app_update 的 capability 参数直接修改 customCapabilities。

---

## 验证方法

1. **编译验证**：
   - `npx vue-tsc --noEmit`（前端）
   - `npx tsc --project tsconfig.node.json --noEmit`（后端）

2. **绑定流程**：
   - 在能力中心确保有测试能力（如智谱图像生成）
   - Agent 对话："为图书管理应用绑定图像生成能力，按钮叫'生成封面'"
   - 确认 HITL 弹窗 → 确认 → Toolbar 出现"生成封面"按钮

3. **执行流程**：
   - 点击列表中一条记录选中
   - 点击"生成封面"按钮
   - 确认后端按 inputMapping 构造 args 并执行
   - 若有 outputMapping，确认记录字段被回填
   - 未选中记录时点击按钮，确认弹出"请先选择记录"

4. **解绑流程**：
   - Agent 对话："解除图书管理应用的图像生成能力绑定"
   - 确认 HITL → 确认 → Toolbar 按钮消失

5. **向后兼容**：
   - 已有应用（含旧 bindingField）能正常加载
   - 现有 CRUD / AI 问答功能不受影响

---

## 关键文件清单

| 文件 | 改动类型 |
|---|---|
| electron/aaa-runtime/types.ts | 类型扩展 |
| src/aaa-runtime/types.ts | 类型扩展（同步） |
| electron/aaa-runtime/index.ts | 新增 2 个 Agent 工具 + IPC handler + 工具描述调整 + import |
| src/tools/aaa-runtime/index.ts | agentFunctions + agentHandlers 追加 |
| electron/preload.ts | aaa 命名空间新增 executeCustomCapability |
| src/aaa-runtime/RuntimeView.vue | 选中状态 + row-click + toolbarActions + onToolbarAction + executeCustomCapability |

## 复用的现有资源

- `capabilityRegistry` 单例（capability-registry.ts L470）— 直接 import 调用 execute
- `registry.get` / `registry.update` / `registry.getStorage`（app-registry.ts）— bind/unbind/执行复用
- `showAlert(title, message)` 模态窗（RuntimeView.vue L356）— 执行结果展示
- `loadData()` / `loadAllRows()`（RuntimeView.vue）— 执行后刷新数据
- Table/Gallery/Kanban 的 `row-click` emit — 三个组件均已定义，只需绑定
- `ExecuteResult` 类型（capability-types.ts）— IPC 返回值结构
