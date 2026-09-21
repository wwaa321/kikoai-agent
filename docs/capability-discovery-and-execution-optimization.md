# 能力中心模块 — 发现与执行链路优化方案

> 版本: v1.0
> 日期: 2026-07-27
> 范围: Agent 调用能力中心时的"发现命中率低"与"执行首次成功率低"两类问题
> 状态: 待评估

---

## 一、问题陈述

用户反馈 Agent 在使用能力中心时存在两个高频痛点：

### 问题 1：能力发现命中率低
> Agent 调用 `capability_discover` 查询能力时，很多时候无法一次找到需要的能力，需要多轮试探或最终失败。

### 问题 2：能力执行首次成功率低
> Agent 执行某个能力时一般一次性很难成功，总会因为缺少参数或不了解能力 API Key 配置方法而失败。怀疑是 Agent 执行前缺少关于此能力相关配置的必要前置信息。

---

## 二、现状梳理

### 2.1 模块文件清单

| 文件 | 职责 |
|------|------|
| [electron/capability-types.ts](file:///d:/project/kikoai_plus/electron/capability-types.ts) | 类型定义（Manifest / DiscoverResult / ExecuteResult） |
| [electron/capability-registry.ts](file:///d:/project/kikoai_plus/electron/capability-registry.ts) | 注册中心：内存缓存 + discover + execute + CRUD |
| [electron/capability-executor-http.ts](file:///d:/project/kikoai_plus/electron/capability-executor-http.ts) | HTTP 执行器：模板插值 + 预校验 + 重试 |
| [electron/extension-tools/capability-agent-tools.ts](file:///d:/project/kikoai_plus/electron/extension-tools/capability-agent-tools.ts) | Agent 工具定义（discover / execute / create / update） |
| [electron/extension-tools/capability-agent-knowledge.ts](file:///d:/project/kikoai_plus/electron/extension-tools/capability-agent-knowledge.ts) | Agent 知识按需注入（注册规范 / 执行规范） |
| [electron/extension-tools/capability-handlers.ts](file:///d:/project/kikoai_plus/electron/extension-tools/capability-handlers.ts) | IPC 通道注册 |
| [src/tools/capability-center/index.ts](file:///d:/project/kikoai_plus/src/tools/capability-center/index.ts) | 渲染进程工具定义 |
| [src/tools/capability-center/CapabilityEditor.vue](file:///d:/project/kikoai_plus/src/tools/capability-center/CapabilityEditor.vue) | 能力编辑器 |
| [src/tools/capability-center/CapabilityCenterView.vue](file:///d:/project/kikoai_plus/src/tools/capability-center/CapabilityCenterView.vue) | 能力管理主页 |

### 2.2 现有调用链路

```
用户消息
   ↓
Agent LLM → capability_discover(query, category?)
   ↓ (IPC)
CapabilityRegistry.discover
   ├─ 字符串 includes 匹配（id/name/tags/description/agentUsage）
   ├─ 评分排序，最多返回 5 个
   └─ 返回 {id, name, description, category, agentUsage, inputSchema, examples}
   ↓
cacheCapabilityExecutionKnowledge()  ← 全局变量缓存
   ↓ (下一轮 LLM 调用前)
consumeCapabilityExecutionKnowledge() → 注入 system prompt
   ↓
Agent LLM → capability_execute(id, args)
   ↓
CapabilityRegistry.execute → executeHttpCapability
   ├─ collectTemplateVariables + 预校验
   ├─ 认证占位符检测（API_KEY/TOKEN/PASSWORD）
   ├─ 模板插值 + 认证注入
   ├─ fetch + 重试
   └─ 错误信息含 [error_type] 标记
```

### 2.3 已实施的相关优化（参见 [capability-execute-failure-analysis.md](file:///d:/project/kikoai_plus/docs/capability-execute-failure-analysis.md)）

- ✅ 方案 1：执行前预校验 + 占位符检测
- ✅ 方案 2：错误诊断信息增强
- ✅ 方案 3：discover 返回格式优化
- ✅ 方案 5：Agent 知识注入优化
- ✅ 方案 7：结构化错误标记

但用户反馈问题依旧，说明现有优化仅作用于"执行时"和"失败后"，未覆盖"执行前的前置信息缺失"与"发现阶段匹配能力弱"两个核心环节。

---

## 三、根因分析

### 3.1 问题 1 根因：能力发现命中率低

#### 根因 1-A：匹配算法过于简单（单向字符串包含）

**位置**: [capability-registry.ts#L102-L183](file:///d:/project/kikoai_plus/electron/capability-registry.ts#L102-L183)

```typescript
// 仅做 query 是否被包含在 cap 字段中的单向匹配
if (cap.name.toLowerCase().includes(lowerQuery)) { score = 60; }
```

**问题**：仅支持 `name.includes(query)` 单向匹配，未做反向匹配与分词。

| 用户实际意图 | Agent 传入 query | 能力 name | 现状 |
|--------------|------------------|-----------|------|
| "现在几度" | "现在几度" | "天气查询" | ❌ 不匹配 |
| "翻译英文" | "翻译英文" | "文本翻译" | ❌ 不匹配（query 比 name 长） |
| "查下股票" | "股票查询" | "股票行情" | ❌ 字符串不相等 |

#### 根因 1-B：Agent 传入 query 质量无约束

**位置**: [capability-agent-tools.ts#L22-L40](file:///d:/project/kikoai_plus/electron/extension-tools/capability-agent-tools.ts#L22-L40)

工具描述仅说"描述用户意图的关键词或短语"，未明确：
- 应提取关键词而非原话
- 可传多个关键词（空格分隔）
- 失败后可换关键词重试

导致 Agent 经常将用户原话直接传入，例如把"今天北京天气怎么样"作为 query。

#### 根因 1-C：缺少能力概览接口

Agent 在不确定用户意图属于哪个能力时，无法"列出所有能力概览"做整体判断。`capability_discover` 是关键词驱动的精确查找，没有"浏览全部"的能力。

虽然当匹配为空时返回 `getEnabledCapabilityNames()`（[capability-registry.ts#L436-L441](file:///d:/project/kikoai_plus/electron/capability-registry.ts#L436-L441)），但仅返回 `name(id)` 字符串，缺少描述信息，Agent 难以二次决策。

#### 根因 1-D：能力元数据质量无约束

[CapabilityEditor.vue](file:///d:/project/kikoai_plus/src/tools/capability-center/CapabilityEditor.vue) 注册时：
- `agentUsage`、`description` 可填得很简短
- `tags` 可空
- `examples` 可空
- 没有 `keywords` 同义词字段
- 没有最低质量校验

注册质量差的能力自然难以被发现。

#### 根因 1-E：discover 结果未包含配置状态

[capability-types.ts#L122-L137](file:///d:/project/kikoai_plus/electron/capability-types.ts#L122-L137) `DiscoverResult.capabilities` 仅包含 `id/name/description/category/agentUsage/inputSchema/examples`，**不包含认证配置状态**。

Agent 即使发现了能力，也不知道此能力是否已配置 API Key、是否可立即执行。

---

### 3.2 问题 2 根因：执行首次成功率低

#### 根因 2-A：DiscoverResult 完全缺失认证配置状态 ⭐ 核心根因

**位置**: [capability-types.ts#L122-L137](file:///d:/project/kikoai_plus/electron/capability-types.ts#L122-L137)

```typescript
export interface DiscoverResult {
  capabilities?: Array<{
    id, name, description, category, agentUsage, inputSchema, examples
    // ❌ 完全没有 executor.auth 的状态信息
  }>;
}
```

**直接后果**：Agent 在 discover 阶段看到的"能力信息"是残缺的：
- 不知道此能力是否需要认证
- 不知道需要什么类型的认证（bearer/basic/api_key）
- 不知道当前是否已配置真实认证（vs. 仍是 `{{API_KEY}}` 占位符）
- 不知道认证占位符有哪些

[capability-executor-http.ts#L228-L236](file:///d:/project/kikoai_plus/electron/capability-executor-http.ts#L228-L236) 内部的"认证占位符未配置"错误是在**执行时**才暴露，Agent 是事后救火而非事前知情。

这正是用户描述"Agent 执行前缺少关于此能力相关配置的必要前置信息"的根因。

#### 根因 2-B：缺少执行前置检查接口

现有流程：`discover → execute`，中间无 preflight。

`executeHttpCapability` 内部的预校验（[capability-executor-http.ts#L202-L237](file:///d:/project/kikoai_plus/electron/capability-executor-http.ts#L202-L237)）虽已区分认证占位符与业务参数，但：
- 只在 execute 调用时触发，Agent 必须发起一次"注定失败"的请求才知道问题
- 无法在 discover 后、execute 前做"参数 + 认证 + 连通性"综合预检
- 没有"连通性测试"环节

#### 根因 2-C：knowledge 注入机制脆弱

**位置**: [capability-agent-knowledge.ts#L44](file:///d:/project/kikoai_plus/electron/extension-tools/capability-agent-knowledge.ts#L44)

```typescript
let cachedExecutionKnowledge: string | null = null;  // 模块级全局变量
```

通过全局变量在 discover 与下一轮 LLM 间传递知识，存在以下脆弱点：
- 若 Agent 在同一轮内连续调用 discover → execute（无 LLM 中断），knowledge 不会被注入
- 若 discover 返回多个能力，knowledge 描述的是"所有能力"，Agent 选中其中一个时上下文稀释
- 全局变量在并发场景下有污染风险（虽然当前 Agent 单线程，但仍是设计隐患）

#### 根因 2-D：错误返回仍是字符串

**位置**: [capability-agent-tools.ts#L186](file:///d:/project/kikoai_plus/electron/extension-tools/capability-agent-tools.ts#L186)

```typescript
return `能力执行失败 [${errorType}]: ${error}\n建议: ${actionHint}`;
```

虽然已加 `[error_type]` 标记，但仍是字符串：
- Agent 需解析字符串才能识别 error_type
- 无法程序化读取 `missing_fields`、`auth_status`、`retryable` 等结构化字段
- 不同模型对字符串解析能力差异大，小模型容易漏掉关键提示

#### 根因 2-E：inputSchema 元信息不足以指导参数填写

[capability-types.ts#L78-L84](file:///d:/project/kikoai_plus/electron/capability-types.ts#L78-L84) `inputSchema` 仅是基础 JSON Schema：

```json
{
  "type": "object",
  "properties": {
    "city": { "type": "string", "description": "城市名称" }
  }
}
```

缺少：
- 参数格式（如日期 `YYYY-MM-DD`、城市名是中文还是拼音）
- 单位说明（温度摄氏/华氏）
- 可选值枚举
- 内嵌示例值
- 默认值

`examples` 字段虽然存在但非必填，未填时 Agent 完全没有"参考样板"。

#### 根因 2-F：UI 未呈现配置完整度

[CapabilityCenterView.vue](file:///d:/project/kikoai_plus/src/tools/capability-center/CapabilityCenterView.vue) 能力卡片仅显示 `enabled/disabled`，不显示：
- 是否已配置 API Key
- 是否仍是占位符状态
- 是否可立即执行

用户也无法一眼看出哪些能力"配置未完成"，导致 Agent 执行时才发现认证缺失。

---

## 四、优化方案

### 方案 A：能力发现算法增强（解决问题 1）

#### A1：双向匹配 + 分词匹配

**修改文件**: [electron/capability-registry.ts](file:///d:/project/kikoai_plus/electron/capability-registry.ts) `discover` 方法

**核心改动**：
```typescript
// 现状：仅 cap.name.includes(query) 单向
// 改进：双向 + 分词

const queryTokens = lowerQuery.split(/\s+/).filter(t => t.length > 0);

for (const cap of this.cache.values()) {
  if (!cap.enabled) continue;
  if (category && cap.category !== category) continue;

  let score = 0;
  const capName = cap.name.toLowerCase();
  const capId = cap.id.toLowerCase();
  const capDesc = cap.description.toLowerCase();
  const capTags = cap.tags.map(t => t.toLowerCase());
  const capKeywords = (cap.keywords || []).map(k => k.toLowerCase());

  // 1. 完整 query 双向匹配
  if (capId === lowerQuery) score = Math.max(score, 100);
  else if (capId.includes(lowerQuery) || lowerQuery.includes(capId)) score = Math.max(score, 85);
  else if (capName === lowerQuery) score = Math.max(score, 90);
  else if (capName.includes(lowerQuery) || lowerQuery.includes(capName)) score = Math.max(score, 70);

  // 2. 分词匹配：query 任一 token 命中
  for (const token of queryTokens) {
    if (capName.includes(token)) score = Math.max(score, 55);
    if (capTags.some(t => t.includes(token) || token.includes(t))) score = Math.max(score, 50);
    if (capKeywords.some(k => k.includes(token) || token.includes(k))) score = Math.max(score, 65); // keywords 权重高于 tags
    if (capDesc.includes(token)) score = Math.max(score, 35);
    if (cap.agentUsage.toLowerCase().includes(token)) score = Math.max(score, 30);
  }

  // 3. keywords 完整匹配（用户填了同义词）
  if (capKeywords.some(k => k === lowerQuery)) score = Math.max(score, 95);

  if (score > 0) matches.push({ cap, score });
}
```

#### A2：新增 keywords 字段（与方案 E1 共用）

`CapabilityManifest` 新增 `keywords?: string[]`，用户注册时可填同义词、近义词、用户常用查询词。详见方案 E1。

#### A3：新增 capability_list 工具

**新增文件**: [electron/extension-tools/capability-agent-tools.ts](file:///d:/project/kikoai_plus/electron/extension-tools/capability-agent-tools.ts) 追加工具

**目的**：当 Agent 不确定用户意图属于哪个能力时，可浏览全部能力概览。

```typescript
const capabilityListTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'capability_list',
      description: '列出所有已启用的能力概览（不含完整 inputSchema）。当不确定用户意图属于哪个能力、或想浏览可用能力时调用，比 capability_discover 更适合"先看全貌再决策"的场景。',
      parameters: {
        type: 'object',
        properties: {
          category: {
            type: 'string',
            enum: ['information', 'content', 'system', 'external'],
            description: '可选：按分类过滤',
          },
        },
        required: [],
      },
    },
  },
  execute: async (args, db) => {
    const all = await capabilityRegistry.listCapabilities(db);
    const filtered = (args.category
      ? all.filter(c => c.enabled && c.category === args.category)
      : all.filter(c => c.enabled));

    if (filtered.length === 0) {
      return '当前没有任何已启用的能力。请提醒用户在能力中心注册或启用能力。';
    }

    const lines: string[] = [`共 ${filtered.length} 个已启用能力：`];
    for (const cap of filtered) {
      const authStatus = computeAuthStatus(cap); // 复用方案 B 的工具函数
      const ready = authStatus.configured ? '✓' : '⚠';
      lines.push(`\n${ready} ${cap.name} (${cap.id}) — ${cap.category}`);
      lines.push(`   描述: ${cap.description}`);
      lines.push(`   场景: ${cap.agentUsage}`);
      if (!authStatus.configured) {
        lines.push(`   ⚠ 认证未配置: ${authStatus.missingFields?.join(', ')}`);
      }
    }
    lines.push('\n如需查看某能力的完整参数定义，请调用 capability_discover 用其 id 或 name 作为 query。');
    return lines.join('\n');
  },
};
```

#### A4：discover 未命中时返回能力概览

**修改文件**: [electron/capability-registry.ts](file:///d:/project/kikoai_plus/electron/capability-registry.ts) `discover`

当 `matches.length === 0` 时，message 中嵌入"所有已启用能力的概览"（id + name + 简短描述），便于 Agent 二次决策是否需要换关键词或调用 `capability_list`。

---

### 方案 B：DiscoverResult 增强配置状态（解决问题 2 前置信息缺失）⭐ 核心

#### B1：扩展 DiscoverResult 类型

**修改文件**: [electron/capability-types.ts](file:///d:/project/kikoai_plus/electron/capability-types.ts)

```typescript
/** 能力认证配置状态 */
export interface CapabilityAuthStatus {
  /** 是否需要认证（auth 配置存在且 type 非 null） */
  required: boolean;
  /** 认证类型 */
  type?: 'bearer' | 'basic' | 'api_key';
  /** 是否已配置真实值（非占位符） */
  configured: boolean;
  /** 未配置的字段列表（如 ['token', 'password']） */
  missingFields?: string[];
}

/** 能力配置完整度报告 */
export interface CapabilityReadiness {
  /** 是否可直接执行 */
  readyToExecute: boolean;
  /** 配置问题清单（人可读） */
  issues: string[];
  /** 严重级别 */
  level: 'ok' | 'warning' | 'error';
}

/** 扩展后的 DiscoverResult.capabilities 元素 */
export interface DiscoveredCapability {
  id: string;
  name: string;
  description: string;
  category: CapabilityCategory;
  agentUsage: string;
  inputSchema: CapabilityManifest['inputSchema'];
  examples?: CapabilityManifest['examples'];
  // ★ 新增字段
  authStatus: CapabilityAuthStatus;
  readiness: CapabilityReadiness;
}
```

#### B2：实现 computeAuthStatus 工具函数

**新增位置**: [electron/capability-registry.ts](file:///d:/project/kikoai_plus/electron/capability-registry.ts) 或独立工具文件

```typescript
const AUTH_PLACEHOLDER_PATTERN = /\{\{(\w+)\}\}/;

/** 判断字符串是否为占位符（未填写真实值） */
function isPlaceholder(value?: string | null): boolean {
  if (!value) return true;
  return AUTH_PLACEHOLDER_PATTERN.test(value);
}

/** 计算能力的认证配置状态 */
export function computeAuthStatus(cap: CapabilityManifest): CapabilityAuthStatus {
  const auth = cap.executor.type === 'http' ? cap.executor.auth : null;

  if (!auth) {
    return { required: false, configured: true };
  }

  const missingFields: string[] = [];

  switch (auth.type) {
    case 'bearer':
    case 'api_key':
      if (isPlaceholder(auth.token)) missingFields.push('token');
      break;
    case 'basic':
      if (isPlaceholder(auth.username)) missingFields.push('username');
      if (isPlaceholder(auth.password)) missingFields.push('password');
      break;
  }

  return {
    required: true,
    type: auth.type,
    configured: missingFields.length === 0,
    missingFields: missingFields.length > 0 ? missingFields : undefined,
  };
}

/** 计算能力的整体配置完整度 */
export function computeReadiness(cap: CapabilityManifest): CapabilityReadiness {
  const issues: string[] = [];
  let level: 'ok' | 'warning' | 'error' = 'ok';

  // 1. 认证检查
  const authStatus = computeAuthStatus(cap);
  if (authStatus.required && !authStatus.configured) {
    issues.push(`认证未配置: 缺少 ${authStatus.missingFields?.join(', ')}`);
    level = 'error'; // 认证缺失直接不可执行
  }

  // 2. URL 检查
  if (cap.executor.type === 'http') {
    const url = cap.executor.url;
    if (!url || !url.startsWith('http')) {
      issues.push('URL 无效或缺失');
      level = 'error';
    } else if (AUTH_PLACEHOLDER_PATTERN.test(url)) {
      // URL 中包含未替换占位符（可能是认证占位符泄漏到 URL）
      issues.push('URL 中存在未替换占位符');
      level = 'warning';
    }
  }

  // 3. inputSchema 检查
  if (!cap.inputSchema || !cap.inputSchema.properties) {
    issues.push('inputSchema 缺失');
    level = 'warning';
  }

  // 4. examples 检查（建议性）
  if (!cap.examples || cap.examples.length === 0) {
    issues.push('未配置使用示例，Agent 调用时可能参数构建困难');
    if (level === 'ok') level = 'warning';
  }

  return {
    readyToExecute: level !== 'error',
    issues,
    level,
  };
}
```

#### B3：在 discover 返回中嵌入配置状态

**修改文件**: [electron/capability-registry.ts](file:///d:/project/kikoai_plus/electron/capability-registry.ts) `discover`

```typescript
return {
  found: true,
  capabilities: topMatches.map(({ cap }) => ({
    id: cap.id,
    name: cap.name,
    description: cap.description,
    category: cap.category,
    agentUsage: cap.agentUsage,
    inputSchema: cap.inputSchema,
    examples: cap.examples,
    // ★ 新增
    authStatus: computeAuthStatus(cap),
    readiness: computeReadiness(cap),
  })),
};
```

#### B4：在 capability_discover 的返回字符串中显式提示配置状态

**修改文件**: [electron/extension-tools/capability-agent-tools.ts](file:///d:/project/kikoai_plus/electron/extension-tools/capability-agent-tools.ts)

```typescript
for (let i = 0; i < caps.length; i++) {
  const cap = caps[i];
  parts.push(`\n【${i + 1}】${cap.name} (${cap.id})`);
  parts.push(`  描述: ${cap.description}`);
  parts.push(`  使用说明: ${cap.agentUsage}`);

  // ★ 新增：配置状态展示
  const auth = cap.authStatus;
  if (auth.required) {
    if (auth.configured) {
      parts.push(`  认证: ✓ 已配置 (${auth.type})`);
    } else {
      parts.push(`  认证: ✗ 未配置 (${auth.type}，缺少 ${auth.missingFields?.join(', ')})`);
      parts.push(`  ⚠ 此能力暂不可执行，需用户在能力中心 UI 填写真实 API Key`);
    }
  } else {
    parts.push(`  认证: 无需认证`);
  }

  parts.push(`  可执行状态: ${cap.readiness.readyToExecute ? '✓ 可直接执行' : '✗ 配置未完成'}`);
  if (cap.readiness.issues.length > 0) {
    parts.push(`  配置问题: ${cap.readiness.issues.join('; ')}`);
  }

  // ... 原有参数说明 ...
}
```

---

### 方案 C：新增 capability_preflight 接口（解决问题 2 执行前检查）

#### C1：工具定义

**修改文件**: [electron/extension-tools/capability-agent-tools.ts](file:///d:/project/kikoai_plus/electron/extension-tools/capability-agent-tools.ts)

```typescript
const capabilityPreflightTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'capability_preflight',
      description: '执行能力前的预检接口。在调用 capability_execute 前使用，避免因认证未配置、参数缺失等问题导致必然失败的执行。建议首次执行某能力前都先调用此接口。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '能力 ID' },
          args: {
            type: 'object',
            description: '可选：预填参数，用于检查参数完整性。不传则只检查认证与连通性。',
          },
        },
        required: ['id'],
      },
    },
  },
  execute: async (args, db) => {
    const cap = await capabilityRegistry.getCapability(db, args.id);
    if (!cap) return JSON.stringify({ canExecute: false, error: '能力不存在' });
    if (!cap.enabled) return JSON.stringify({ canExecute: false, error: '能力已禁用' });

    const checks = {
      auth: { passed: true, issues: [], actionRequired: 'none' as 'none' | 'user_config' },
      params: { passed: true, missingRequired: [], typeMismatches: [] },
      connectivity: { passed: null as boolean | null, latency: null as number | null, error: null as string | null },
    };

    // 1. 认证检查
    const authStatus = computeAuthStatus(cap);
    if (authStatus.required && !authStatus.configured) {
      checks.auth.passed = false;
      checks.auth.issues.push(`认证未配置: 缺少 ${authStatus.missingFields?.join(', ')}`);
      checks.auth.actionRequired = 'user_config';
    }

    // 2. 参数检查（如提供了 args）
    if (args.args && cap.inputSchema?.properties) {
      const required = cap.inputSchema.required || [];
      const missing = required.filter(k => !(k in args.args) || args.args[k] === undefined || args.args[k] === '');
      if (missing.length > 0) {
        checks.params.passed = false;
        checks.params.missingRequired = missing;
      }
    }

    // 3. 连通性检查（仅在认证 + 参数都通过时执行，避免无意义请求）
    if (checks.auth.passed && checks.params.passed && cap.executor.type === 'http') {
      try {
        const start = Date.now();
        // 使用 HEAD 或最小化 GET 请求测试连通性（不传业务参数）
        const result = await capabilityRegistry.execute(db, args.id, args.args || {});
        checks.connectivity.latency = Date.now() - start;
        if (result.success) {
          checks.connectivity.passed = true;
        } else {
          // 连通性测试失败不阻塞，仅作为参考
          checks.connectivity.passed = false;
          checks.connectivity.error = result.error?.substring(0, 200);
        }
      } catch (err: any) {
        checks.connectivity.passed = false;
        checks.connectivity.error = err.message;
      }
    }

    const canExecute = checks.auth.passed && checks.params.passed;
    const recommendation = !checks.auth.passed
      ? `需用户在能力中心 UI 填写认证信息（${checks.auth.issues.join('; ')}），不要尝试修改能力配置`
      : !checks.params.passed
      ? `缺少必填参数: ${checks.params.missingRequired.join(', ')}，请向用户收集后再执行`
      : checks.connectivity.passed === false
      ? `连通性测试失败: ${checks.connectivity.error}，建议用户检查 API 状态`
      : '可直接执行 capability_execute';

    return JSON.stringify({
      canExecute,
      checks,
      recommendation,
    }, null, 2);
  },
};
```

#### C2：在 capability_execute 工具描述中提示先调用 preflight

**修改文件**: [electron/extension-tools/capability-agent-tools.ts](file:///d:/project/kikoai_plus/electron/extension-tools/capability-agent-tools.ts) `capabilityExecuteTool.definition.function.description`

```
执行已发现的外部能力。建议首次执行某能力前先调用 capability_preflight 进行预检，避免因认证未配置或参数缺失导致必然失败的执行。必须先通过 capability_discover 获取能力 ID 和参数定义。
```

---

### 方案 D：错误返回结构化（解决问题 2 错误处理）

#### D1：capability_execute 失败时返回结构化 JSON

**修改文件**: [electron/extension-tools/capability-agent-tools.ts](file:///d:/project/kikoai_plus/electron/extension-tools/capability-agent-tools.ts)

```typescript
if (!result.success) {
  const error = result.error || '';
  let errorType = 'unknown';
  let actionTarget: 'user' | 'agent' | 'system' = 'agent';
  let retryable = false;
  let retryAfter: 'immediate' | 'user_config' | 'delay' | 'never' = 'never';

  if (error.includes('认证信息未配置') || error.includes('API_KEY') ||
      error.includes('TOKEN') || error.includes('PASSWORD') || error.includes('SECRET')) {
    errorType = 'auth_missing';
    actionTarget = 'user';
    retryable = false;
    retryAfter = 'user_config';
  } else if (error.includes('缺少必需的业务参数') || error.includes('缺少必需参数')) {
    errorType = 'invalid_args';
    actionTarget = 'agent';
    retryable = true;
    retryAfter = 'immediate';
  } else if (error.includes('HTTP 401') || error.includes('HTTP 403')) {
    errorType = 'auth_failed';
    actionTarget = 'user';
    retryable = false;
    retryAfter = 'user_config';
  } else if (error.includes('HTTP 400')) {
    errorType = 'bad_request';
    actionTarget = 'agent';
    retryable = true;
    retryAfter = 'immediate';
  } else if (error.includes('HTTP 404')) {
    errorType = 'not_found';
    actionTarget = 'user';
    retryable = false;
    retryAfter = 'never';
  } else if (error.includes('HTTP 5')) {
    errorType = 'server_error';
    actionTarget = 'system';
    retryable = true;
    retryAfter = 'delay';
  } else if (error.includes('超时') || error.includes('timeout')) {
    errorType = 'timeout';
    actionTarget = 'system';
    retryable = true;
    retryAfter = 'delay';
  } else if (error.includes('能力不存在') || error.includes('能力已禁用')) {
    errorType = 'capability_error';
    actionTarget = 'agent';
    retryable = false;
    retryAfter = 'never';
  } else if (error.includes('网络错误')) {
    errorType = 'network_error';
    actionTarget = 'system';
    retryable = true;
    retryAfter = 'delay';
  }

  // 返回结构化 JSON，方便 Agent 程序化处理
  return JSON.stringify({
    success: false,
    error_type: errorType,
    error_message: error,
    action_target: actionTarget,        // user: 需用户操作 / agent: Agent 可自处理 / system: 系统问题
    retryable,
    retry_after: retryAfter,            // immediate: 立即可重试 / user_config: 用户配置后 / delay: 延迟 / never: 不可重试
    suggestion: buildActionSuggestion(errorType),  // 人可读建议
  }, null, 2);
}

function buildActionSuggestion(errorType: string): string {
  const map: Record<string, string> = {
    auth_missing: '需用户在能力中心 UI 填写 API Key / Token，不要修改能力配置',
    invalid_args: '检查参数名（英文 ID）与类型是否与 inputSchema 一致',
    auth_failed: '认证失败，可能是 API Key 无效或过期，需用户检查',
    bad_request: '请求参数可能有误，检查参数格式和值',
    not_found: 'API URL 不正确，需用户确认接口地址',
    server_error: '服务端错误，建议稍后重试，不要修改能力配置',
    timeout: '请求超时，建议稍后重试',
    network_error: '网络连接问题，建议稍后重试',
    capability_error: '能力状态异常，请重新调用 capability_discover',
    unknown: '未知错误，请查看 error_message',
  };
  return map[errorType] || map.unknown;
}
```

#### D2：成功结果也支持结构化（可选）

将成功结果也改为结构化：
```typescript
return JSON.stringify({
  success: true,
  data: result.data,
}, null, 2);
```

或保持字符串以兼容现有 Agent prompt 习惯（推荐保留字符串，仅失败时结构化）。

---

### 方案 E：CapabilityManifest 元数据增强（解决问题 1+2 长期质量）

#### E1：新增 keywords 字段

**修改文件**:
- [electron/capability-types.ts](file:///d:/project/kikoai_plus/electron/capability-types.ts) — 类型
- [electron/db.ts](file:///d:/project/kikoai_plus/electron/db.ts) — migration 加列
- [electron/capability-registry.ts](file:///d:/project/kikoai_plus/electron/capability-registry.ts) — CRUD 适配
- [src/tools/capability-center/CapabilityEditor.vue](file:///d:/project/kikoai_plus/src/tools/capability-center/CapabilityEditor.vue) — 表单
- [electron/extension-tools/capability-agent-knowledge.ts](file:///d:/project/kikoai_plus/electron/extension-tools/capability-agent-knowledge.ts) — knowledge 注入

```typescript
// capability-types.ts
export interface CapabilityManifest {
  // ... 现有字段
  /** 同义词、近义词、用户可能使用的查询词 */
  keywords?: string[];
}
```

数据库 migration：
```sql
ALTER TABLE capabilities ADD COLUMN keywords TEXT DEFAULT '[]';
```

#### E2：inputSchema property 增强建议

在 [CapabilityEditor.vue](file:///d:/project/kikoai_plus/src/tools/capability-center/CapabilityEditor.vue) 的输入 Schema 输入框下方，增加填写指引：

```markdown
### 推荐的 property 字段
- type: 数据类型（string/number/boolean/array/object）
- description: 参数说明（必填）
- enum: 可选值枚举（如有）
- format: 格式提示（如 date / date-time / email / uuid）
- example: 该参数的示例值
- default: 默认值（可选）
- unit: 单位说明（自定义扩展，如 "celsius" / "kg"）
```

JSON Schema 标准已支持 `enum/format/examples/default`，可直接使用，无需改类型定义。

#### E3：注册时质量校验

**修改文件**: [src/tools/capability-center/CapabilityEditor.vue](file:///d:/project/kikoai_plus/src/tools/capability-center/CapabilityEditor.vue) `handleSave`

```typescript
function validateManifest(manifest: CapabilityManifest): string[] {
  const issues: string[] = [];

  if (manifest.agentUsage.length < 20) {
    issues.push('agentUsage 至少 20 字，详细描述什么场景下应使用此能力');
  }
  if (!manifest.examples || manifest.examples.length === 0) {
    issues.push('建议至少配置 1 个使用示例，便于 Agent 准确构建参数');
  }
  if (manifest.inputSchema.required && manifest.inputSchema.required.length > 0) {
    for (const key of manifest.inputSchema.required) {
      const prop = manifest.inputSchema.properties[key] as any;
      if (!prop?.description) {
        issues.push(`必填参数 "${key}" 缺少 description`);
      }
    }
  }
  if (manifest.executor.type === 'http' && manifest.executor.auth) {
    // 检测认证占位符并提示用户
    const auth = manifest.executor.auth;
    if (auth.token && /\{\{(\w+)\}\}/.test(auth.token)) {
      issues.push(`认证 token 使用了占位符 ${auth.token}，注册后需在能力中心填写真实值`);
    }
  }

  return issues;
}
```

校验失败时给出 warning（不强制阻塞保存，但提示用户）。

---

### 方案 F：UI 增强配置可视化（解决问题 2 用户体验）

#### F1：能力卡片显示配置完整度标识

**修改文件**: [src/tools/capability-center/CapabilityCenterView.vue](file:///d:/project/kikoai_plus/src/tools/capability-center/CapabilityCenterView.vue)

在卡片 `card-top` 区域增加配置状态角标：
- ✓ 绿色：`readiness.level === 'ok'`
- ⚠ 黄色：`readiness.level === 'warning'`
- ✗ 红色：`readiness.level === 'error'`

需要新增 IPC `capability:get-readiness` 或在 `capability:list` 返回时附带 readiness 状态。

#### F2：编辑器内"快速测试连接"按钮

**修改文件**: [src/tools/capability-center/CapabilityEditor.vue](file:///d:/project/kikoai_plus/src/tools/capability-center/CapabilityEditor.vue)

在保存后弹出"是否测试连接"对话框，使用默认参数（从 examples 提取或类型默认值）调用 `capability:test-execute`，让用户在注册时就发现配置问题。

#### F3：API Key 配置引导面板

在能力卡片上，当 `authStatus.configured === false` 时显示"补全认证"按钮，点击跳转到编辑器的认证配置区，并明确显示需要填写的字段。

---

## 五、实施优先级与计划

| 优先级 | 方案 | 影响面 | 复杂度 | 实施文件数 |
|--------|------|--------|--------|-----------|
| **P0** | B1+B2+B3+B4: DiscoverResult 增加配置状态 | 解决问题 2 核心 | 低 | 3 |
| **P0** | A1: 双向匹配 + 分词匹配 | 解决问题 1 核心 | 低 | 1 |
| **P0** | C1+C2: capability_preflight 接口 | 解决问题 2 预检 | 中 | 1 |
| **P1** | A3: capability_list 工具 | 解决问题 1 浏览 | 低 | 1 |
| **P1** | D1: 错误返回结构化 | 解决问题 2 错误处理 | 低 | 1 |
| **P1** | A4: discover 未命中返回概览 | 解决问题 1 兜底 | 低 | 1 |
| **P2** | E1: keywords 字段 | 解决问题 1 长期质量 | 中 | 5 |
| **P2** | E2: inputSchema 增强建议 | 解决问题 2 参数质量 | 低 | 1 |
| **P2** | F1: 卡片配置完整度标识 | 解决问题 2 用户体验 | 低 | 2 |
| **P3** | E3: 注册质量校验 | 解决问题 1+2 长期质量 | 低 | 1 |
| **P3** | F2+F3: 快速测试 + API Key 引导 | 解决问题 2 用户体验 | 中 | 2 |

### 建议实施顺序

```
第一批（解决核心痛点）：
  P0: B1+B2+B3+B4 → DiscoverResult 含配置状态
  P0: A1 → 双向匹配
  P0: C1+C2 → preflight 接口

第二批（增强体验）：
  P1: A3 → capability_list
  P1: D1 → 错误结构化
  P1: A4 → discover 兜底

第三批（长期质量）：
  P2: E1 → keywords 字段
  P2: F1 → UI 配置标识
  P2: E2 → inputSchema 指引

第四批（用户引导）：
  P3: E3, F2, F3
```

---

## 六、根因 → 方案映射

| 根因 | 对应方案 | 解决路径 |
|------|---------|---------|
| 1-A: 匹配算法单向字符串包含 | A1 | 双向匹配 + 分词匹配 |
| 1-B: Agent 传 query 质量无约束 | A3（提供 list 兜底） + 工具描述优化 | 让 Agent 不再依赖单一 query |
| 1-C: 缺少能力概览接口 | A3 | 新增 capability_list |
| 1-D: 能力元数据质量无约束 | E1（keywords） + E3（注册校验） | 元数据增强 + 质量门槛 |
| 1-E: discover 未含配置状态 | B1+B3 | 与问题 2 共用方案 |
| 2-A: DiscoverResult 缺认证状态 ⭐ | B1+B2+B3+B4 | discover 返回 authStatus + readiness |
| 2-B: 缺执行前置检查接口 | C1+C2 | 新增 capability_preflight |
| 2-C: knowledge 注入脆弱 | B4（discover 字符串直接提示） + C1（preflight 即时返回） | 不再依赖全局变量跨轮传递 |
| 2-D: 错误返回仍是字符串 | D1 | 结构化 JSON 错误 |
| 2-E: inputSchema 元信息不足 | E2 + E3 | 增强 property 字段 + 校验 |
| 2-F: UI 未呈现配置完整度 | F1+F2+F3 | 卡片角标 + 测试连接 + 引导 |

---

## 七、与既有方案的关系

[capability-execute-failure-analysis.md](file:///d:/project/kikoai_plus/docs/capability-execute-failure-analysis.md) 已实施方案 1/2/3/5/7，关注"执行时预校验"与"错误诊断增强"，本方案与之互补：

| 既有方案 | 解决层 | 本方案对应层 |
|---------|--------|-------------|
| 方案 1（执行前预校验） | execute 时 | 本方案 C（preflight 前置到 discover 后） |
| 方案 2（错误诊断增强） | execute 失败时 | 本方案 D（错误结构化） |
| 方案 3（discover 返回格式优化） | discover 返回时 | 本方案 B（discover 返回配置状态） |
| 方案 5（Agent 知识注入） | LLM prompt | 本方案 B4（字符串直接提示，不依赖全局变量） |
| 方案 7（结构化错误标记） | execute 返回字符串 | 本方案 D1（升级为 JSON 结构化） |

待实施方案 4（参数校验层）已被本方案 C1 吸收（preflight 内置参数校验）。
待实施方案 6（executor 深度合并）不在本方案范围，但建议同步实施。

---

## 八、风险与权衡

### 8.1 DiscoverResult 扩展的兼容性
- B1 修改 `DiscoveredCapability` 接口，是新增字段非破坏性变更
- 渲染进程 [src/tools/capability-center/index.ts](file:///d:/project/kikoai_plus/src/tools/capability-center/index.ts) 中的 `agentHandlers.capability_discover` 仍做格式化，需同步更新
- 主进程 `capability-agent-tools.ts` 中的格式化逻辑需更新

### 8.2 preflight 连通性检查的副作用
- C1 中 preflight 会发起一次真实 HTTP 请求（仅当认证 + 参数都通过时）
- 副作用：可能消耗 API 配额（如付费 API 的 call 配额）
- 权衡：可加 `dryRun` 选项，仅校验配置不发起请求
- 建议：默认仅校验配置（auth + params），连通性测试作为可选参数 `checkConnectivity: boolean`

### 8.3 结构化错误的 Agent 兼容性
- D1 将错误改为 JSON 字符串
- 不同 LLM 对 JSON 字符串的解析能力差异大
- 权衡：可同时返回结构化 JSON + 人可读前缀，例如：
  ```
  能力执行失败 [auth_missing]: 认证信息未配置: API_KEY
  建议: 需用户在能力中心 UI 填写 API Key
  { "success": false, "error_type": "auth_missing", ... }
  ```
- 建议：保留人可读前缀，附加结构化 JSON 块，让 Agent 灵活选择

### 8.4 keywords 字段的 migration
- E1 需要数据库 migration 加列
- 已有能力无 keywords 字段，需默认值 `[]`
- migration 与 [db.ts](file:///d:/project/kikoai_plus/electron/db.ts) 中 `source` 字段 migration 模式一致

---

## 九、验证指标

实施后建议用以下指标评估效果：

### 9.1 发现命中率
- 指标：`capability_discover` 首次返回 `found=true` 的比例
- 测量方式：在 [capability-registry.ts](file:///d:/project/kikoai_plus/electron/capability-registry.ts) `discover` 中增加埋点
- 目标：从当前（推测 60-70%）提升至 90%+

### 9.2 执行首次成功率
- 指标：`capability_execute` 首次调用即返回 `success=true` 的比例
- 测量方式：在 [capability-agent-tools.ts](file:///d:/project/kikoai_plus/electron/extension-tools/capability-agent-tools.ts) `capabilityExecuteTool.execute` 中埋点
- 目标：从当前（推测 30-40%）提升至 70%+

### 9.3 失败后盲目修改率
- 指标：`capability_execute` 失败后 Agent 调用 `capability_update` 而非 preflight/ask_user 的比例
- 目标：降低至 10% 以下

### 9.4 用户干预次数
- 指标：完成一次能力调用流程中，需要用户介入（填 API Key、确认参数）的平均次数
- 目标：理想情况 0 次，认证配置完整时 1 次成功

---

## 十、附录

### 10.1 涉及修改的文件清单

| 文件 | 修改内容 | 关联方案 |
|------|---------|---------|
| [electron/capability-types.ts](file:///d:/project/kikoai_plus/electron/capability-types.ts) | 新增 CapabilityAuthStatus / CapabilityReadiness / DiscoveredCapability；扩展 CapabilityManifest（keywords） | B1, E1 |
| [electron/capability-registry.ts](file:///d:/project/kikoai_plus/electron/capability-registry.ts) | discover 双向匹配 + 分词；返回 authStatus + readiness；新增 computeAuthStatus / computeReadiness 工具函数 | A1, B2, B3, A4 |
| [electron/extension-tools/capability-agent-tools.ts](file:///d:/project/kikoai_plus/electron/extension-tools/capability-agent-tools.ts) | discover 格式化增加配置状态；新增 capability_list / capability_preflight；execute 错误结构化 | A3, B4, C1, D1 |
| [electron/extension-tools/capability-agent-knowledge.ts](file:///d:/project/kikoai_plus/electron/extension-tools/capability-agent-knowledge.ts) | knowledge 注入支持 keywords 字段；提示 Agent 使用 preflight | A2, C2 |
| [electron/db.ts](file:///d:/project/kikoai_plus/electron/db.ts) | capabilities 表新增 keywords 列 migration | E1 |
| [src/tools/capability-center/index.ts](file:///d:/project/kikoai_plus/src/tools/capability-center/index.ts) | agentHandlers.capability_discover 格式化同步 | B4 |
| [src/tools/capability-center/CapabilityEditor.vue](file:///d:/project/kikoai_plus/src/tools/capability-center/CapabilityEditor.vue) | 新增 keywords 输入；inputSchema 填写指引；注册质量校验；快速测试连接 | E1, E2, E3, F2 |
| [src/tools/capability-center/CapabilityCenterView.vue](file:///d:/project/kikoai_plus/src/tools/capability-center/CapabilityCenterView.vue) | 卡片配置完整度角标；补全认证按钮 | F1, F3 |

### 10.2 不在本次方案范围的相关问题

- 方案 6（executor 深度合并）：见 [capability-execute-failure-analysis.md](file:///d:/project/kikoai_plus/docs/capability-execute-failure-analysis.md) 待实施项
- 渲染进程 agentHandlers 与主进程 agentTools 双份格式化的清理（[capability-execute-failure-analysis.md](file:///d:/project/kikoai_plus/docs/capability-execute-failure-analysis.md) 6.3）
- HTTP 执行器重试策略的进一步优化（仅对 5xx 和网络错误重试，已实施）

---

> 请评估以上方案，确认实施范围与优先级后，我再按批次落地代码修改。
