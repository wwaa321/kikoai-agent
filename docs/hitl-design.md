# Human-in-the-Loop (HITL) 实现方案 - 评估与设计

## 一、现有架构分析

### 1.1 Agent Loop 核心流程

**文件**: `electron/llm.ts` → `runAgentLoop()`

```
用户消息 → [LLM 思考] → 返回 tool_calls?
  ├─ 是 → 执行工具 → 结果加入消息历史 → 继续循环
  └─ 否 → 流式输出最终回答 → 结束
```

**关键特征**:
- 最大迭代 25 次 (`MAX_AGENT_ITERATIONS`)
- 每次迭代通过 `sender.send('agent-status', step)` 通知前端
- 工具执行是**同步阻塞**的：`await dynamicToolRegistry.executeTool()`
- 循环中无任何暂停等待用户输入的机制
- 支持 `AbortSignal` 中断，但仅限"停止生成"，无法"暂停-等待-继续"

### 1.2 前端消息流

**文件**: `src/components/ChatWindow.vue`

- `isLoading` 控制输入框禁用状态，Agent 运行期间用户无法输入
- `onAgentStatus` 监听 Agent 步骤，仅做**展示**，无交互入口
- `onChunk` / `onDone` 分别处理流式内容和完成事件
- 已有 `InputModal` 机制（`openInputModal` / `handleModalConfirm` / `handleModalCancel`），但仅在**非 Agent 循环**中使用（如保存笔记标题）

### 1.3 IPC 通信层

**文件**: `electron/preload.ts`

- 主进程 → 渲染进程：`ipcRenderer.on()` 监听事件（`llm-chunk`, `agent-status`, `llm-done` 等）
- 渲染进程 → 主进程：`ipcRenderer.invoke()` 调用（`llm-chat-stream`, `llm-chat-abort` 等）
- **当前无任何"渲染进程向主进程回复 Agent 中间状态"的 IPC 通道**

### 1.4 工具注册体系

**文件**: `electron/agent-tools.ts`, `electron/toolbox-service.ts`

- `AgentTool` 接口：`definition`（OpenAI tools 格式）+ `execute(args, db)` → `Promise<string>`
- `DynamicAgentToolRegistry`：核心工具 + 扩展工具，统一注册和执行
- 工具执行结果为纯字符串，无结构化的"需要用户确认"标记

---

## 二、可行性评估

### 2.1 优势（现有架构对 HITL 的支撑）

| 维度 | 评估 | 说明 |
|------|------|------|
| Agent 步骤通知 | ✅ 已有 | `agent-status` IPC 通道可扩展新步骤类型 |
| 前端 Modal 组件 | ✅ 可复用 | `InputModal` 机制成熟，Promise 模式天然适合异步等待 |
| 工具注册体系 | ✅ 可扩展 | `AgentTool.execute()` 返回 string，可约定特殊前缀标记 HITL 需求 |
| AbortSignal 机制 | ✅ 已有 | 用户拒绝时可复用中断逻辑 |
| 前端步骤面板 | ✅ 可扩展 | `agent-steps-panel` 可新增交互步骤类型 |

### 2.2 挑战（需要改造的部分）

| 维度 | 评估 | 说明 |
|------|------|------|
| Agent Loop 阻塞模型 | ⚠️ 需改造 | 当前 `runAgentLoop` 是 `for` 循环内同步 `await`，需要引入"暂停等待"机制 |
| IPC 双向通信 | ⚠️ 需新增 | 需新增渲染进程 → 主进程的"用户回复"通道 |
| 前端 isLoading 状态 | ⚠️ 需调整 | HITL 等待期间应允许用户输入，但禁止发送新消息 |
| 工具结果格式 | ⚠️ 需约定 | 需区分"普通结果"和"需要用户介入"的结果 |
| 安全超时 | ⚠️ 需调整 | HITL 等待期间不应触发 120s 空闲超时 |

### 2.3 总体结论

**现有架构适合完成 HITL 开发**，核心原因：

1. **Electron IPC 天然支持双向通信**，只需新增通道
2. **Agent Loop 是 Node.js 主进程中的 async 函数**，可以用 `Promise` 暂停等待
3. **前端已有 Modal + Promise 模式**，可直接复用
4. **工具注册体系是开放的**，新增 HITL 工具或标记机制侵入性低

改造量评估：**中等**，主要集中在 Agent Loop 暂停机制和 IPC 通道扩展。

---

## 三、设计方案

### 3.1 核心设计思路

在 Agent Loop 的工具执行阶段引入**暂停-等待-恢复**机制：

```
Agent Loop 迭代:
  LLM 返回 tool_calls → 逐个执行工具
    ├─ 普通工具 → 直接执行，返回结果 → 继续
    └─ HITL 工具 → 暂停循环 → 通知前端 → 等待用户响应 → 恢复循环
```

### 3.2 HITL 交互类型定义

```typescript
// 新增文件: electron/hitl-types.ts

/** HITL 请求类型 */
export enum HITLType {
  CONFIRM = 'confirm',           // 确认/拒绝（如删除笔记前确认）
  INPUT = 'input',               // 收集文本输入（如笔记标题）
  SELECT = 'select',             // 选项选择（如选择处理方式）
}

/** HITL 请求（主进程 → 渲染进程） */
export interface HITLRequest {
  id: string;                    // 唯一标识，用于匹配响应
  type: HITLType;
  title: string;                 // 提示标题
  message: string;               // 提示内容/描述
  options?: string[];            // SELECT 类型的选项列表
  placeholder?: string;          // INPUT 类型的占位文本
  defaultInput?: string;         // INPUT 类型的默认值
  timeout?: number;              // 超时时间(ms)，超时视为拒绝
}

/** HITL 响应（渲染进程 → 主进程） */
export interface HITLResponse {
  id: string;                    // 对应 HITLRequest.id
  approved: boolean;             // 是否确认/批准
  value?: string;                // INPUT 类型的输入值 / SELECT 类型的选中项
}
```

### 3.3 Agent Loop 改造

在 `electron/llm.ts` 的 `runAgentLoop` 中，工具执行后增加 HITL 检测：

```typescript
// runAgentLoop 内部，工具执行后：

// 执行工具
const result = await dynamicToolRegistry.executeTool(toolName, args, this.db);

// ★ 新增：检测 HITL 标记
if (result && result.startsWith('__HITL__:')) {
  const hitlJson = result.replace('__HITL__:', '');
  const hitlRequest: HITLRequest = JSON.parse(hitlJson);

  // 通知前端展示 HITL 交互
  sender.send('agent-status', {
    type: 'hitl_request',
    step: i + 1,
    hitl: hitlRequest,
  });

  // ★ 暂停 Agent Loop，等待用户响应
  const userResponse = await waitForHITLResponse(hitlRequest.id, abortSignal);

  if (!userResponse.approved) {
    // 用户拒绝 → 将拒绝信息作为工具结果返回给 LLM
    result = `用户拒绝了此操作: ${hitlRequest.message}`;
  } else {
    // 用户确认 → 将用户输入/选择作为工具结果返回给 LLM
    result = `用户确认了此操作${userResponse.value ? '，输入: ' + userResponse.value : ''}`;
  }
}
```

### 3.4 暂停等待机制：`waitForHITLResponse`

```typescript
// electron/llm.ts 中新增

// 存储待处理的 HITL Promise
const pendingHITLResolvers = new Map<string, {
  resolve: (response: HITLResponse) => void;
  timer: ReturnType<typeof setTimeout>;
}>();

/** 暂停 Agent Loop，等待前端 HITL 响应 */
function waitForHITLResponse(
  hitlId: string,
  abortSignal: AbortSignal
): Promise<HITLResponse> {
  return new Promise<HITLResponse>((resolve) => {
    // 超时处理（默认 5 分钟）
    const timeout = setTimeout(() => {
      pendingHITLResolvers.delete(hitlId);
      resolve({ id: hitlId, approved: false, value: '超时未响应' });
    }, 5 * 60 * 1000);

    pendingHITLResolvers.delete(hitlId);
    pendingHITLResolvers.set(hitlId, { resolve, timer: timeout });

    // 如果用户中断整个生成，也解除等待
    if (abortSignal.aborted) {
      clearTimeout(timeout);
      pendingHITLResolvers.delete(hitlId);
      resolve({ id: hitlId, approved: false, value: '用户中断' });
    }
  });
}

// 新增 IPC handler：接收前端 HITL 响应
ipcMain.handle('hitl-respond', (_event, response: HITLResponse) => {
  const pending = pendingHITLResolvers.get(response.id);
  if (pending) {
    clearTimeout(pending.timer);
    pendingHITLResolvers.delete(response.id);
    pending.resolve(response);
    return { success: true };
  }
  return { success: false, error: 'No pending HITL request found' };
});
```

### 3.5 前端改造

#### 3.5.1 新增 IPC 通道

在 `electron/preload.ts` 中新增：

```typescript
llm: {
  // ... 现有方法
  onHITLRequest: (callback: (request: HITLRequest) => void) =>
    ipcRenderer.on('hitl-request', (_event, request) => callback(request)),
  respondHITL: (response: HITLResponse) =>
    ipcRenderer.invoke('hitl-respond', response),
}
```

> 注意：实际实现中 HITL 请求通过现有的 `agent-status` 通道传递（`type: 'hitl_request'`），
> 无需新增监听通道。只需新增 `hitl-respond` 回复通道。

#### 3.5.2 ChatWindow.vue 改造

```typescript
// 新增 HITL 状态
const hitlRequest = ref<HITLRequest | null>(null);
const hitlInputValue = ref('');
const hitlSelectedOption = ref('');

// 在 onAgentStatus 监听中扩展
window.electron.llm.onAgentStatus((status) => {
  // ... 现有逻辑

  // ★ 新增：处理 HITL 请求
  if (status.type === 'hitl_request' && status.hitl) {
    hitlRequest.value = status.hitl;
    hitlInputValue.value = status.hitl.defaultInput || '';
    hitlSelectedOption.value = '';
    // HITL 等待期间暂停安全超时
    // （resetSafetyTimer 不应在此阶段调用）
  }
});

/** 用户响应 HITL 请求 */
async function respondHITL(approved: boolean) {
  if (!hitlRequest.value) return;

  const response: HITLResponse = {
    id: hitlRequest.value.id,
    approved,
    value: hitlRequest.value.type === HITLType.INPUT
      ? hitlInputValue.value
      : hitlRequest.value.type === HITLType.SELECT
        ? hitlSelectedOption.value
        : undefined,
  };

  await window.electron.llm.respondHITL(response);
  hitlRequest.value = null;
  hitlInputValue.value = '';
  hitlSelectedOption.value = '';
}
```

#### 3.5.3 HITL 交互 UI

在 `ChatWindow.vue` template 中新增 HITL 面板：

```html
<!-- HITL 交互面板（在消息区域底部或浮动显示） -->
<div v-if="hitlRequest" class="hitl-panel">
  <div class="hitl-header">
    <span class="hitl-icon">🔒</span>
    <span class="hitl-title">{{ hitlRequest.title }}</span>
  </div>
  <p class="hitl-message">{{ hitlRequest.message }}</p>

  <!-- INPUT 类型 -->
  <div v-if="hitlRequest.type === 'input'" class="hitl-input-group">
    <input
      v-model="hitlInputValue"
      class="hitl-input"
      :placeholder="hitlRequest.placeholder || '请输入...'"
      @keydown.enter="respondHITL(true)"
    />
  </div>

  <!-- SELECT 类型 -->
  <div v-if="hitlRequest.type === 'select'" class="hitl-options">
    <button
      v-for="(opt, idx) in hitlRequest.options"
      :key="idx"
      class="hitl-option"
      :class="{ active: hitlSelectedOption === opt }"
      @click="hitlSelectedOption = opt"
    >
      {{ opt }}
    </button>
  </div>

  <div class="hitl-actions">
    <button class="hitl-approve" @click="respondHITL(true)">确认</button>
    <button class="hitl-reject" @click="respondHITL(false)">拒绝</button>
  </div>
</div>
```

### 3.6 HITL 工具实现方式

有两种实现方式，可按需选择或混合使用：

#### 方式 A：工具内部返回 HITL 标记（推荐）

工具在执行敏感操作前，主动请求用户确认：

```typescript
const deleteNoteTool: AgentTool = {
  definition: { /* ... */ },
  execute: async (args, db) => {
    // ★ 在执行前请求用户确认
    const hitlRequest: HITLRequest = {
      id: `hitl_${Date.now()}`,
      type: HITLType.CONFIRM,
      title: '删除笔记确认',
      message: `即将删除笔记「${args.path}」，此操作不可撤销。是否继续？`,
    };
    return `__HITL__:${JSON.stringify(hitlRequest)}`;
    // Agent Loop 检测到此标记后暂停，等待用户响应
    // 用户确认后，Agent Loop 会再次调用工具执行实际删除
  },
};
```

> 此方式需要 Agent Loop 在用户确认后**重新执行工具**或**执行确认后的实际操作**。
> 可通过在工具参数中增加 `_confirmed: boolean` 标记来区分。

#### 方式 B：声明式 HITL 标记（工具定义层面）

在工具定义中声明哪些参数/操作需要 HITL：

```typescript
const deleteNoteTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'delete_note',
      description: '删除指定路径的笔记。此操作不可撤销，需要用户确认。',
      parameters: { /* ... */ },
      // ★ 新增：声明需要 HITL
      'x-hitl': {
        type: 'confirm',
        message: '即将删除笔记「{path}」，此操作不可撤销。是否继续？',
      },
    },
  },
  execute: async (args) => {
    // 只有 Agent Loop 确认 HITL 通过后才调用 execute
    vaultService.deleteNote(args.path);
    return `已删除笔记: ${args.path}`;
  },
};
```

> 此方式在 Agent Loop 层面统一处理，工具本身无需感知 HITL。
> 但需要改造 `runAgentLoop` 在调用工具前检查 `x-hitl` 声明。

#### 推荐策略

**方式 A + 方式 B 混合使用**：
- 方式 B 适用于简单的确认场景（删除、覆盖写入等），声明式更清晰
- 方式 A 适用于需要动态构建 HITL 请求的场景（如根据执行结果决定是否需要确认）

### 3.7 安全超时调整

HITL 等待期间，`resetSafetyTimer()` 不应被调用，避免用户还在思考时触发超时：

```typescript
// ChatWindow.vue 中
const isWaitingHITL = computed(() => hitlRequest.value !== null);

function resetSafetyTimer() {
  // ★ HITL 等待期间不重置超时
  if (!isLoading.value || isWaitingHITL.value) return;
  // ... 原有逻辑
}
```

### 3.8 isLoading 状态调整

HITL 等待期间，需要区分"Agent 正在处理"和"Agent 等待用户输入"：

```typescript
const isWaitingHITL = computed(() => hitlRequest.value !== null);

// 输入框禁用条件：正在加载 且 不是在等待 HITL
// （HITL 等待期间用户不需要在输入框输入，而是通过 HITL 面板交互）
const isInputDisabled = computed(() => isLoading.value && !isWaitingHITL.value);
```

---

## 四、实现步骤规划

### Phase 1：基础设施（优先级：高）

1. 新增 `electron/hitl-types.ts`：HITL 类型定义
2. 改造 `electron/llm.ts`：
   - 新增 `waitForHITLResponse()` 暂停机制
   - 新增 `hitl-respond` IPC handler
   - `runAgentLoop` 中增加 HITL 标记检测逻辑
3. 改造 `electron/preload.ts`：新增 `respondHITL` IPC 通道

### Phase 2：前端交互（优先级：高）

4. `ChatWindow.vue` 新增 HITL 状态和响应逻辑
5. 实现 HITL 交互面板 UI（确认/输入/选择三种类型）
6. 调整 `isLoading` 和安全超时逻辑

### Phase 3：工具改造（优先级：中）

7. 为敏感工具添加 HITL 声明（方式 B）：
   - `delete_note` → confirm
   - `update_note` → confirm（覆盖写入）
   - `move_note` → confirm
8. 实现方式 A 的 HITL 工具返回标记机制

### Phase 4：增强功能（优先级：低）

9. HITL 请求超时配置（按工具/场景自定义超时时间）
10. HITL 审计日志（记录所有 HITL 交互到数据库）
11. Agent 步骤面板中展示 HITL 交互历史

---

## 五、风险与注意事项

### 5.1 Agent Loop 暂停的线程安全

`runAgentLoop` 在 Node.js 主进程的 `ipcMain.handle` 中执行。`await waitForHITLResponse()` 会暂停该 async 函数，但**不会阻塞事件循环**。其他 IPC 请求仍可正常处理。

**注意**：如果用户在 HITL 等待期间切换了对话（`sessionId` 变化），需要处理孤儿 HITL 请求。建议在 `sessionId` 切换时自动拒绝所有待处理的 HITL 请求。

### 5.2 LLM 上下文一致性

用户拒绝 HITL 后，拒绝信息作为工具结果返回给 LLM。LLM 可能会：
- 重新尝试相同操作（无限循环风险）→ 通过 `MAX_AGENT_ITERATIONS` 兜底
- 调整策略执行替代方案 → 期望行为

建议在 Agent system prompt 中补充：

```
当工具执行被用户拒绝时，不要重复尝试相同的操作，应调整策略或向用户说明原因。
```

### 5.3 多工具调用的 HITL 顺序

当 LLM 一次返回多个 `tool_calls` 时，当前实现是**逐个执行**。HITL 请求也会逐个弹出，这是合理的——用户可以逐步确认每个操作。

### 5.4 前端状态持久化

如果用户在 HITL 等待期间关闭窗口或刷新页面，主进程中的 `waitForHITLResponse` Promise 将永远无法 resolve。需要：
- 在 `BrowserWindow` 关闭事件中清理所有 pending HITL
- 设置合理的超时时间（默认 5 分钟）

---

## 六、方案对比：与提示词方案的差异

| 维度 | 提示词方案 | HITL 方案（本方案） |
|------|-----------|-------------------|
| 确认机制 | LLM 文本询问 → 用户自由回复 | 结构化交互面板 → 明确确认/拒绝 |
| 可靠性 | 依赖 LLM 遵守提示词 | 代码层面强制暂停 |
| 审计能力 | 需要从对话文本中提取 | 结构化记录，可查询 |
| 用户体验 | 混在对话流中，容易忽略 | 独立面板，醒目 |
| 开发成本 | 低（仅改提示词） | 中（需改造 Agent Loop + 前端） |
| 适用场景 | 低风险操作、信息收集 | 敏感操作、关键决策、合规审计 |

**建议**：两种方案互补使用。低风险场景用提示词，高风险场景用 HITL。

---

## 七、审批体验优化：会话级自动确认开关

> 本节只解决 confirm 型 HITL 的频繁打断，不引入授权分级、持久规则、授权列表或设置页。

### 7.1 方案

在对话输入区增加一个开关「自动确认」：

- 默认关闭，仅对当前会话生效；不同会话互不影响，应用重启后重置为关闭。
- 用户随时开关，关闭后下一次工具调用立即恢复确认面板。
- 开关本身就是授权状态和撤销入口，不再额外提供授权列表、chip 或设置页。
- 仅覆盖 `type === 'confirm'` 的 HITL；`input` / `select` 型（信息收集、选项选择）不受影响。
- `delete_note` 作为唯一例外始终确认：删除不可撤销，避免一键自动确认误删。这是一条硬编码判断，
  不构成风险分级体系。

### 7.2 主进程改动

开关状态由渲染进程按会话保存在内存中，随 `llm-chat-stream` 请求作为 `autoConfirm` 参数传入。
主进程不额外维护状态，避免新会话 id 尚未分配时的同步问题。

在 `llm.ts` 的 `x-hitl` 分支中，发送请求前判断：

```typescript
const autoConfirmHitl =
  actualHitlType === HITLType.CONFIRM &&
  autoConfirm === true &&
  toolName !== 'delete_note';

if (autoConfirmHitl) {
  // 自动通过：只记录一条状态，不进入 waitForHITLResponse
  sender.send('agent-status', {
    type: 'hitl_auto_approved',
    step: i + 1,
    tool: toolName,
    hitl: hitlRequest,
  } as any);
} else {
  // 原有逻辑：发送 hitl_request 并等待用户响应
}
```

自动通过不修改工具参数，也不影响拒绝、超时、结果回喂等既有分支。

### 7.3 前端改动

- 输入区加一个开关，文案「自动确认」，tooltip 说明「当前会话内跳过确认面板，删除笔记除外」。
- 开关状态由前端按会话保存在内存 `Map` 中，通过 `chatStream` 的 `autoConfirm` 参数随请求下发；
  切换会话时恢复对应状态（未记录则默认关闭）。
- Agent 步骤面板对 `hitl_auto_approved` 显示一条轻量记录，例如「已自动确认 editnote」，
  不提供撤销按钮——开关就在输入区。
- 开关开启时在输入区有明确视觉状态，用户不会忘记它仍在生效。

### 7.4 MCP 写操作：移除逐次确认

现有 `mcp-tool-adapter.ts` 对写操作工具挂 `x-hitl: confirm`，该限制移除：

- 保留 `isWriteOperation` 判定，继续用于工具清单的「写操作」徽标与工具级启用/禁用。
- 是否允许某工具修改数据由工具开关控制；添加 MCP 服务器本身即是一次信任表态。
- 逐次确认缺少上下文语义，用户难以判断操作含义，属于仪式性摩擦。

### 7.5 明确不做

- 不做「仅本次 / 本轮运行 / 本会话 / 始终」作用域分级
- 不做持久授权规则、授权记录表、授权列表
- 不做设置页「自动审批」区块
- 不做常驻授权 chip、到期时间、按工具或按服务器授权

### 7.6 验收标准

1. 开启「自动确认」后，当前会话内除 `delete_note` 外的 confirm 型 HITL
   （`editnote` / `write_note` / `move_note` 等）后续调用不再弹面板；关闭后下一次立即恢复。
2. `delete_note` 不受开关影响，始终弹面板。
3. `input` / `select` 型 HITL 始终弹面板。
4. 新会话默认关闭；切换会话状态互不影响；应用重启后重置为关闭。
5. MCP 写操作不再弹确认，工具清单仍显示「写操作」徽标，工具级禁用仍然有效。

## 八、总结

现有架构**适合完成 HITL 开发**，核心改造点集中在：

1. **Agent Loop 暂停机制**：通过 `Promise` + `Map<id, resolver>` 实现，侵入性低
2. **IPC 双向通道**：仅需新增 `hitl-respond` 一个 invoke 通道
3. **前端 HITL 面板**：复用现有 Modal 设计语言，三种交互类型覆盖主要场景
4. **工具声明/标记**：两种方式可选，推荐混合使用

整体改造量可控，不影响现有非 Agent 模式的对话流程。
