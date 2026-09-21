# Agent 辅助能力注册 — 设计方案

> 版本: v1.0
> 日期: 2026-06-11
> 目标: 让非技术用户通过自然语言对话完成能力注册

---

## 一、问题分析

### 1.1 现状痛点

当前能力注册需要用户手动填写以下内容：

| 字段 | 技术门槛 | 说明 |
|------|---------|------|
| 能力 ID | 中 | 需理解唯一标识符概念 |
| 执行器类型 | 高 | 需理解 HTTP/Script 的区别 |
| URL + 模板插值 `{{var}}` | 高 | 需理解 REST API 和模板语法 |
| 认证配置 | 高 | 需理解 Bearer/Basic/API Key |
| Input Schema (JSON Schema) | 高 | 需理解 JSON Schema 规范 |
| Agent Usage | 中 | 需理解 Agent 如何匹配能力 |
| 使用示例 | 低 | 相对直观 |

**结论**：对非技术用户而言，手动填写表单的门槛过高，尤其是 HTTP 配置和 JSON Schema 部分。

### 1.2 核心思路

```
用户提供的输入（二选一）：
  A. 目标服务的 API 文档/使用说明（有现成 API）
  B. 自己的需求描述（需要设计能力）

         │
         ▼
  ┌──────────────────────────────┐
  │  Agent（具备能力规范知识）      │
  │  1. 理解用户意图               │
  │  2. 解析 API 文档或需求描述     │
  │  3. 生成符合规范的 Manifest    │
  │  4. 调用 capability_create    │
  │     完成注册                   │
  └──────────────────────────────┘
         │
         ▼
  能力注册完成 → 用户可直接使用
```

---

## 二、可行性分析

### 2.1 技术可行性 — 完全可行

| 要素 | 现状 | 评估 |
|------|------|------|
| Agent 已有工具调用能力 | `capability_create` IPC 已存在 | Agent 可直接调用注册 |
| LLM 具备文档解析能力 | GPT-4/Claude 可解析 API 文档 | 可从文档提取 URL、参数、认证方式 |
| LLM 可生成 JSON Schema | 从自然语言生成 Schema 是成熟能力 | 可从需求描述推导参数结构 |
| Agent System Prompt 可注入规范 | 已有 prompt 注入机制 | 可预置能力注册规范知识 |

### 2.2 关键挑战

| 挑战 | 应对策略 |
|------|---------|
| LLM 可能生成不合规的 Manifest | 在 `capability_create` 执行前做 Schema 校验，失败则返回具体错误让 Agent 修正 |
| API 文档格式千差万别 | 不做格式约束，依赖 LLM 的理解能力，提供多轮对话修正 |
| 认证信息（Token/Key）安全 | 不在对话中明文传输，Agent 生成配置时用占位符，用户在 UI 中填写 |
| 用户需求模糊 | Agent 主动追问，不盲目生成 |

---

## 三、方案设计

### 3.1 整体架构

```
┌─────────────────────────────────────────────────────────┐
│                     Agent Loop                          │
│                                                         │
│  System Prompt（预置）                                   │
│  ┌─────────────────────────────────────────────────┐   │
│  │  能力注册规范知识：                                 │   │
│  │  - Manifest 结构与字段说明                         │   │
│  │  - HTTP 执行器配置规范                              │   │
│  │  - JSON Schema 编写规范                            │   │
│  │  - 认证配置方式                                     │   │
│  │  - 最佳实践与常见错误                               │   │
│  └─────────────────────────────────────────────────┘   │
│                                                         │
│  工具调用                                                │
│  ┌──────────────────┐  ┌──────────────────────────┐    │
│  │ capability_create │  │ capability_draft_review  │    │
│  │ (直接注册)        │  │ (预览草稿，用户确认后注册) │    │
│  └──────────────────┘  └──────────────────────────┘    │
│                                                         │
└─────────────────────────────────────────────────────────┘
```

### 3.2 新增 Agent 工具：`capability_create`

在现有 `capability_discover` 和 `capability_execute` 基础上，新增第三个 Agent 工具：

```typescript
{
  name: 'capability_create',
  description: `创建并注册一个新的外部能力。当用户希望注册新能力时调用此函数。
需要提供完整的 Manifest 配置，包括能力ID、名称、执行器配置、输入参数定义等。
如果用户提供的信息不完整，请先追问再调用。`,
  parameters: {
    type: 'object',
    properties: {
      manifest: {
        type: 'object',
        description: '完整的 CapabilityManifest 对象',
        properties: {
          id: { type: 'string', description: '能力唯一标识，如 weather、translate' },
          name: { type: 'string', description: '能力显示名称' },
          description: { type: 'string', description: '能力功能描述' },
          category: { type: 'string', enum: ['information', 'content', 'system', 'external'] },
          tags: { type: 'array', items: { type: 'string' } },
          executor: {
            type: 'object',
            description: '执行器配置',
            properties: {
              type: { type: 'string', enum: ['http'] },
              url: { type: 'string', description: 'API URL，支持 {{变量}} 插值' },
              method: { type: 'string', enum: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'] },
              headers: { type: 'object', description: '请求头' },
              queryParams: { type: 'object', description: '查询参数，支持 {{变量}} 插值' },
              body: { type: 'string', description: '请求体模板，支持 {{变量}} 插值' },
              auth: { type: 'object', description: '认证配置' },
              timeout: { type: 'number', description: '超时毫秒数' },
              retries: { type: 'number', description: '重试次数' },
            },
          },
          agentUsage: { type: 'string', description: 'Agent 使用说明' },
          inputSchema: { type: 'object', description: '输入参数 JSON Schema' },
          outputSchema: { type: 'object', description: '输出结果 JSON Schema' },
          examples: { type: 'array', description: '使用示例' },
        },
        required: ['id', 'name', 'description', 'category', 'executor', 'agentUsage', 'inputSchema'],
      },
    },
    required: ['manifest'],
  },
}
```

### 3.3 System Prompt 知识注入

在 Agent 的 system prompt 中注入能力注册规范知识。采用**按需注入**策略：仅当用户意图涉及能力注册时，才注入完整规范。

#### 3.3.1 触发条件

当 Agent 识别到用户意图包含以下关键词时注入规范知识：
- "注册能力"、"添加能力"、"创建能力"
- "接入 API"、"调用接口"
- "能力中心"

#### 3.3.2 注入内容

```markdown
## 能力注册规范

你可以帮助用户注册外部能力。能力通过 Manifest 配置注册，无需编写代码。

### Manifest 结构

| 字段 | 必填 | 说明 |
|------|------|------|
| id | 是 | 唯一标识，小写英文+下划线，如 weather、text_translate |
| name | 是 | 显示名称，如 "天气查询" |
| description | 是 | 功能描述 |
| category | 是 | 分类：information(信息查询) / content(内容处理) / system(系统操作) / external(外部服务) |
| tags | 否 | 标签数组，用于搜索匹配，如 ["weather", "forecast"] |
| executor | 是 | 执行器配置（见下文） |
| agentUsage | 是 | Agent 使用说明：描述什么场景下应使用此能力 |
| inputSchema | 是 | 输入参数 JSON Schema |
| outputSchema | 否 | 输出结果 JSON Schema |
| examples | 否 | 使用示例 [{user: "用户说的话", args: {参数}}] |

### HTTP 执行器配置

```json
{
  "type": "http",
  "url": "https://api.example.com/v1/endpoint",
  "method": "GET",
  "headers": { "Content-Type": "application/json" },
  "queryParams": { "key": "{{variable}}" },
  "body": null,
  "auth": null,
  "timeout": 10000,
  "retries": 0
}
```

关键规则：
- URL 和 queryParams、body 中支持 `{{变量名}}` 模板插值，变量名需与 inputSchema 中的 properties 对应
- 认证方式：bearer（Token）、basic（用户名密码）、api_key（自定义 Header）
- 认证信息中的 Token/Key 使用占位符 `{{API_KEY}}"` 或 `{{TOKEN}}"`，用户后续在 UI 中填写真实值

### Input Schema 规范

使用 JSON Schema 格式定义输入参数：

```json
{
  "type": "object",
  "properties": {
    "city": { "type": "string", "description": "城市名称" }
  },
  "required": ["city"]
}
```

### 注册流程

1. 询问用户要注册什么能力，获取 API 文档或需求描述
2. 根据信息生成完整的 Manifest
3. 调用 capability_create 注册
4. 告知用户注册结果，提醒用户在能力中心补充认证信息（如有）
```

### 3.4 交互流程设计

#### 流程 A：用户提供 API 文档

```
用户：我想接入高德天气 API，这是文档：
      https://restapi.amap.com/v3/weather/weatherInfo?key=xxx&city=xxx

Agent：我来帮你注册天气查询能力。

→ capability_create({
    manifest: {
      id: "amap_weather",
      name: "天气查询",
      description: "通过高德地图API查询指定城市的天气信息",
      category: "information",
      tags: ["weather", "amap"],
      executor: {
        type: "http",
        url: "https://restapi.amap.com/v3/weather/weatherInfo",
        method: "GET",
        queryParams: {
          key: "{{API_KEY}}",
          city: "{{city}}"
        },
        timeout: 10000,
        retries: 1
      },
      agentUsage: "当用户询问某个城市的天气情况时使用此能力",
      inputSchema: {
        type: "object",
        properties: {
          city: { type: "string", description: "城市名称或adcode" }
        },
        required: ["city"]
      },
      examples: [
        { user: "北京天气怎么样", args: { city: "北京" } }
      ]
    }
  })

← { success: true }

Agent：天气查询能力已注册成功！
      请在能力中心页面补充你的高德 API Key（当前使用占位符 {{API_KEY}}）。
```

#### 流程 B：用户提供需求描述

```
用户：我想加一个能力，可以随机给我一句名人名言

Agent：好的，我来帮你设计这个能力。
      我找到了一个免费的名人名言 API：https://api.quotable.io
      我来帮你配置。

→ capability_create({
    manifest: {
      id: "random_quote",
      name: "随机名言",
      description: "获取一条随机的名人名言",
      category: "content",
      tags: ["quote", "inspiration"],
      executor: {
        type: "http",
        url: "https://api.quotable.io/random",
        method: "GET",
        timeout: 8000
      },
      agentUsage: "当用户想要一句名人名言、励志语录时使用此能力",
      inputSchema: {
        type: "object",
        properties: {}
      },
      examples: [
        { user: "给我一句名言", args: {} }
      ]
    }
  })

← { success: true }

Agent：随机名言能力已注册！你可以直接让我给你一句名言试试。
```

#### 流程 C：信息不足时主动追问

```
用户：帮我注册一个翻译能力

Agent：好的，我需要了解一些信息：
      1. 你有想使用的翻译 API 吗？比如百度翻译、有道翻译、DeepL？
      2. 如果有，能提供 API 文档链接或使用说明吗？
      3. 如果没有，我可以帮你用免费的翻译 API 配置。

用户：用百度翻译吧，我有 API Key

Agent：请提供百度翻译 API 的文档链接，或者告诉我以下信息：
      - API 请求地址
      - 需要的参数（源语言、目标语言、待翻译文本等）
      - 认证方式（API Key 放在 Header 还是 Query 参数中？）

用户：文档在这里：https://fanyi-api.baidu.com/...（粘贴文档内容）

Agent：明白了，我来帮你配置...

→ capability_create({ ... })
```

---

## 四、实现方案

### 4.1 新增文件

| 文件 | 说明 |
|------|------|
| `electron/extension-tools/capability-agent-knowledge.ts` | 能力注册规范知识（System Prompt 片段） |
| 修改 `electron/extension-tools/capability-agent-tools.ts` | 新增 `capability_create` 工具 |
| 修改 `electron/llm.ts` | 注入能力注册规范知识到 Agent System Prompt |

### 4.2 capability_create 工具实现

```typescript
/** capability_create - 创建并注册新的外部能力 */
const capabilityCreateTool: AgentTool = {
  definition: { /* 如 3.2 节所述 */ },
  execute: async (args, db) => {
    try {
      const manifest = args.manifest;
      if (!manifest || !manifest.id || !manifest.name) {
        return '缺少必要字段：id、name 为必填项';
      }

      // 补全默认值
      const fullManifest: CapabilityManifest = {
        id: manifest.id,
        version: manifest.version || '1.0.0',
        name: manifest.name,
        description: manifest.description || '',
        category: manifest.category || 'external',
        tags: manifest.tags || [],
        enabled: true,
        isPremium: false,
        permissions: manifest.permissions || [],
        executor: manifest.executor,
        agentUsage: manifest.agentUsage || '',
        inputSchema: manifest.inputSchema || { type: 'object', properties: {} },
        outputSchema: manifest.outputSchema,
        examples: manifest.examples,
        source: 'user',
      };

      const result = await capabilityRegistry.createCapability(db, fullManifest);

      if (!result.success) {
        return `能力注册失败: ${result.error}`;
      }

      // 返回注册成功信息，提醒用户补充认证信息
      const parts = [`能力「${fullManifest.name}」(${fullManifest.id}) 注册成功！`];

      // 检查是否有需要用户补充的认证占位符
      const executorJson = JSON.stringify(fullManifest.executor);
      if (executorJson.includes('{{API_KEY}}') || executorJson.includes('{{TOKEN}}')) {
        parts.push('⚠️ 检测到认证信息使用了占位符，请在能力中心页面补充真实的 API Key / Token。');
      }

      parts.push('你可以在能力中心页面查看和管理此能力。');

      return parts.join('\n');
    } catch (err: any) {
      return `能力注册异常: ${err.message}`;
    }
  },
};
```

### 4.3 System Prompt 注入策略

在 `llm.ts` 的 Agent Loop 中，检测用户消息是否涉及能力注册意图，按需注入规范知识：

```typescript
/** 检测是否涉及能力注册意图 */
function isCapabilityRegistrationIntent(messages: Array<{role: string; content: string}>): boolean {
  const keywords = ['注册能力', '添加能力', '创建能力', '接入API', '调用接口', '能力中心', '注册一个能力'];
  const recentMessages = messages.slice(-4); // 只看最近几条
  return recentMessages.some(msg =>
    keywords.some(kw => msg.content?.includes(kw))
  );
}

// 在构建 Agent System Prompt 时
if (isCapabilityRegistrationIntent(messages)) {
  agentSystemSuffix += '\n\n' + CAPABILITY_REGISTRATION_KNOWLEDGE;
}
```

### 4.4 认证信息安全处理

Agent 生成的 Manifest 中，认证字段使用占位符而非真实密钥：

| 认证方式 | Agent 生成的占位符 | 用户补充方式 |
|---------|-------------------|------------|
| Bearer Token | `{{TOKEN}}` | 能力中心编辑器中填写 |
| API Key | `{{API_KEY}}` | 能力中心编辑器中填写 |
| Basic Auth | `{{USERNAME}}` / `{{PASSWORD}}` | 能力中心编辑器中填写 |

`capability-executor-http.ts` 的模板插值机制已支持 `{{变量}}` 语法，但这些占位符需要在执行时被替换为真实值。

**需要新增**：在 `CapabilityRegistry.execute()` 中，执行前检查认证占位符，如果未替换则提示用户先配置。

```typescript
// 在 execute 方法中增加占位符检查
private checkAuthPlaceholders(manifest: CapabilityManifest): string | null {
  const executorJson = JSON.stringify(manifest.executor);
  const placeholders = executorJson.match(/\{\{(\w+)\}\}/g);
  if (placeholders) {
    return `能力「${manifest.name}」的执行器配置中存在未替换的占位符: ${placeholders.join(', ')}，请先在能力中心补充配置`;
  }
  return null;
}
```

---

## 五、ToolDefinition 同步

渲染进程侧的 `ToolDefinition` 也需要同步添加 `capability_create` 的函数定义和 handler：

```typescript
// src/tools/capability-center/index.ts
agentFunctions: [
  // ... 现有的 capability_discover, capability_execute
  {
    type: 'function',
    function: {
      name: 'capability_create',
      description: '创建并注册一个新的外部能力...',
      parameters: { /* 同 3.2 节 */ },
    },
  },
],

agentHandlers: {
  // ... 现有的 discover, execute
  capability_create: async (args: { manifest: any }) => {
    try {
      const result = await window.electron.capability.create(args.manifest);
      return result;
    } catch (err: any) {
      return `能力注册失败: ${err.message}`;
    }
  },
},
```

---

## 六、边界情况处理

| 场景 | 处理方式 |
|------|---------|
| 用户提供的 API 文档不完整 | Agent 主动追问缺失信息，不盲目生成 |
| Agent 生成的 Manifest 不合规 | `createCapability` 做字段校验，返回具体错误让 Agent 修正 |
| 能力 ID 冲突 | 返回 "ID 已存在" 错误，Agent 建议用户换一个 ID |
| 认证占位符未替换就执行 | `execute` 方法检查占位符，返回提示让用户先配置 |
| 用户想修改已注册的能力 | 后续可扩展 `capability_update` 工具，当前版本引导用户在 UI 编辑 |
| 用户想注册 Script 类型能力 | 当前版本仅支持 HTTP，Agent 应告知用户 Script 类型暂未开放 |

---

## 七、实施计划

| 步骤 | 内容 | 涉及文件 |
|------|------|---------|
| 1 | 新增 `capability-agent-knowledge.ts` — 规范知识常量 | 新建 |
| 2 | 新增 `capability_create` Agent 工具 | 修改 `capability-agent-tools.ts` |
| 3 | 渲染进程 ToolDefinition 同步 | 修改 `src/tools/capability-center/index.ts` |
| 4 | Agent System Prompt 按需注入 | 修改 `electron/llm.ts` |
| 5 | 执行时占位符检查 | 修改 `electron/capability-registry.ts` |
| 6 | 构建验证 | — |
