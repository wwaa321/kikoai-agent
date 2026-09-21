# Level 2 Agent 工具级强化方案

## 一、可行性分析

### 1.1 现有架构链路梳理

通过对代码的完整查阅，现有 Agent 工具系统链路如下：

```
工具定义（agent-definitions.ts / agent-tools.ts）
  ↓ 导出 AgentTool[] 数组
工具注册（main.ts:336-357）
  ↓ dynamicToolRegistry.registerCoreTool / registerExtensionTool
工具启用控制（toolbox-service.ts）
  ↓ syncEnabledFunctions 控制哪些扩展工具对 LLM 可见
Agent Loop 调用（llm.ts:538-545）
  ↓ client.chat.completions.create({ tools: toolDefinitions })
LLM 返回 tool_calls
  ↓
工具执行（llm.ts:760-764）
  ↓ executeToolWithTimeout(dynamicToolRegistry.executeTool(name, args, db))
结果回传（llm.ts:862-867）
  ↓ messages.push({ role: 'tool', tool_call_id, content: result })
下一轮迭代
```

### 1.2 关键发现

**工具签名约束**：

```ts
// agent-tools.ts:42
execute: (args: any, db: sqlite3.Database) => Promise<string>;
```

工具只能拿到 `args`（LLM 传入的参数）和 `db`（数据库实例），返回一个字符串。**无法访问 `messages` 数组、`sender`（IPC）、`client`（LLM 客户端）等上下文。**

这意味着：
- ✅ `make_plan`（显式计划）：可行，工具返回结构化计划文本，LLM 据此执行
- ✅ `cite_source`（引用标注）：可行，工具格式化引用列表返回

### 1.3 已排除的工具

| 工具 | 排除原因 |
|------|---------|
| `summarize_progress` | 工具签名无法访问 `messages` 数组；Hook 机制会导致上下文压缩信息可靠性降低，且 Agent 不偏向长上下文场景 |
| `check_consistency` | 第二次推理的随机性和信息不完整可能导致反效果：若审查 LLM 误判"inconsistent"，会导致 LLM 修正原本正确的推理，造成上下文污染。二次审查质量不保证高于第一次 |
| `research_verify` | 设计逻辑不成立：工具内部用相同关键词搜索 + 同一 LLM 模型审查，无法真正"独立验证"。主 Agent 自行调用 web_search 做确认性检查效果更好，因为主 Agent 有完整上下文。工具签名约束导致拿不到 messages 历史，无法构造反面关键词，也无法用不同模型交叉验证 |

### 1.4 可行性结论

**Level 2 方案保留五个工具：`cite_source`、`make_plan`、`paper_search`、`extract_evidence`、`verify_claim`。** `cite_source` / `make_plan` / `extract_evidence` / `verify_claim` 为纯格式化工具；`paper_search` 通过公开学术 API 获取客观论文数据。LLM 通过工具 description 即可理解使用方式，无需额外 prompt 引导。

---

## 二、开发设计方案

### 2.1 总体架构

遵循 [toolbox-architecture.md](file:///d:/project/kikoai_plus/docs/toolbox-architecture.md) 设计规范，采用双层注册模式：

```
渲染进程（ToolDefinition）
  └── src/tools/agent-enhancement/index.ts
      └── sidebar: null（无侧边栏入口，无前端界面）
      └── agentFunctions: [cite_source, make_plan, paper_search, extract_evidence, verify_claim]
      └── onEnable/onDisable: 空实现（无侧边栏状态需要管理）

主进程（AgentTool 执行器）
  └── electron/extension-tools/agent-enhancement-tools.ts
      └── cite_source: 格式化引用列表
      └── make_plan: 格式化任务计划
      └── paper_search: 通过学术 API 检索论文（arXiv / CrossRef）
      └── extract_evidence: 抽取结构化证据（研究过程记录）
      └── verify_claim: 结论前自我审视清单（过度外推/反例/因果混淆检查）

注册入口
  ├── src/toolbox/register.ts（渲染进程注册）
  └── electron/main.ts（主进程注册）
```

### 2.2 工具设计详述

#### 2.2.1 引用标注工具

**工具 1：`cite_source`（引用标注）**

```ts
const citeSourceTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'cite_source',
      description: '为当前回答标注信息来源。在学术研究场景中，最终回答前应调用此工具标注引用，确保答案可溯源。',
      parameters: {
        type: 'object',
        properties: {
          sources: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                claim: { type: 'string', description: '对应的观点' },
                source: { type: 'string', description: '来源（URL/文档名/知识库条目）' },
              },
            },
            description: '引用列表',
          },
        },
        required: ['sources'],
      },
    },
  },
  execute: async (args) => {
    // 格式化为标准引用列表返回
    // 不做实际存储，仅格式化输出供 LLM 在最终回答中引用
  },
};
```

#### 2.2.2 编排增强工具

**工具 2：`make_plan`（显式任务计划）**

```ts
const makePlanTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'make_plan',
      description: '为复杂任务制定结构化执行计划。在开始执行多步骤任务前调用，产出分步计划。计划会作为上下文保留，指导后续工具调用。适用于任务编排、工作流自动化等场景。',
      parameters: {
        type: 'object',
        properties: {
          task: { type: 'string', description: '任务描述' },
          steps: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                action: { type: 'string', description: '步骤动作描述' },
                tool: { type: 'string', description: '预计使用的工具（可选）' },
                depends_on: { type: 'array', items: { type: 'number' }, description: '依赖的前置步骤序号（从1开始）' },
              },
            },
            description: '执行步骤列表',
          },
        },
        required: ['task', 'steps'],
      },
    },
  },
  execute: async (args) => {
    // 格式化计划为文本，返回给 LLM 作为执行参考
    // 格式：
    // [任务计划]
    // 1. {action} (工具: {tool}, 依赖: {depends_on})
    // 2. ...
    // 计划已记录，请按步骤执行。
  },
};
```

**设计考量**：
- 计划不强制执行（非状态机），仅作为 LLM 的执行参考
- `depends_on` 字段引导 LLM 考虑步骤间依赖，但不做引擎级依赖管理（避免过度设计）
- 计划文本进入 messages 后，后续轮次 LLM 能看到，自然起到"执行参照"作用

#### 2.2.3 学术论文检索工具

**工具 3：`paper_search`（学术论文检索）**

```ts
const paperSearchTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'paper_search',
      description: '检索学术论文。通过 arXiv、CrossRef 等学术 API 获取结构化论文信息（标题、作者、摘要、DOI）。适用于学术研究、文献综述等需要权威来源的场景。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '搜索关键词' },
          source: {
            type: 'string',
            enum: ['arxiv', 'crossref', 'all'],
            description: '检索源：arxiv（预印本）、crossref（DOI + 期刊）、all（全部检索）',
          },
          limit: { type: 'number', description: '返回数量（默认5，最大10）' },
        },
        required: ['query', 'source'],
      },
    },
  },
  execute: async (args) => {
    // 1. 根据 source 决定调用哪些学术 API
    // 2. 并行调用 API（Promise.allSettled），单个失败不影响其他
    // 3. 解析返回的 JSON/XML，统一为 PaperResult 格式
    // 4. 格式化为结构化文本返回
  },
};
```

**学术 API 清单**：

| API | 端点 | 返回格式 | 是否需要 key | 数据特点 |
|-----|------|---------|-------------|---------|
| arXiv | `export.arxiv.org/api/query` | Atom XML | 无需 | 预印本论文，含全文链接 |
| CrossRef | `api.crossref.org/works?query=` | JSON | 无需（建议加 mailto） | DOI、期刊名、发表时间 |

> **已排除 Semantic Scholar**：API 返回 429（Too Many Requests），无 key 时速率限制（100次/5分钟）过于严格，实际使用中频繁被限流，不可靠。
>
> **arXiv 限流/慢链路处理**（基于 2026-08 实测）：
> - 官方限速 1 次请求 / 3 秒；跨境访问实测响应普遍 **16s+**（连接快、服务端响应慢），通用 10s 超时会误杀大量请求——这是 arXiv 源"时好时坏"的主因
> - 共享出口 IP 上其他用户的流量也会被 arXiv 计入限流（间隔远超 3 秒仍偶发 429），客户端节流无法完全避免
> - 应对策略：**HTTPS 直连**（HTTP 端点 301 重定向多绕一跳）+ **25s 专用超时**（覆盖 16-20s 慢响应）+ **客户端节流**（≥3s 间隔）+ **429 重试 1 次**（遵循 Retry-After；受工具 60s 总超时约束，25+3+25≈53s 已贴线，不设更多重试）
> - 超时/限流错误信息均带行动指引：「建议改用 crossref 检索源（响应更快更稳定）」，实测 CrossRef 跨境仅 ~2s 且无限流

**实现要点**：
- 用 Node.js 原生 `fetch` + `AbortController` 实现 10s 超时控制
- arXiv 返回 Atom XML，用正则解析提取标题/作者/摘要/链接（零依赖）
- arXiv 限流：客户端节流（≥3s 间隔）+ 429 自动重试（2 次，指数退避），避免 Agent 连续调用触发限流
- `source: 'all'` 时用 `Promise.allSettled` 并行调用两个 API，单个失败不影响其他
- 返回格式：标题、作者、摘要（截断300字）、发表时间、DOI、链接、来源
- 摘要超长自动截断，作者超过5人显示前5人 + "等"

**与 research_verify 的本质区别**：
- `research_verify`（已排除）：试图用相同关键词 + 同一 LLM 做"独立验证"，实际不独立
- `paper_search`：通过学术 API 获取客观论文数据（标题、摘要、引用数），不涉及 LLM 主观判断，不存在"第二次推理的随机性"问题

#### 2.2.4 结构化证据抽取工具

**工具 4：`extract_evidence`（结构化证据抽取）**

```ts
const extractEvidenceTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'extract_evidence',
      description: '从来源中抽取结构化证据。适用于研究过程中记录关键引用、立场和可靠性评级，为结论提供可追溯支持。与cite_source的区别：本工具用于研究过程中的详细证据记录，cite_source用于最终回答的轻量来源标注。',
      parameters: {
        type: 'object',
        properties: {
          evidence: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                source: { type: 'string', description: '证据来源（URL/文档名/论文标题）' },
                claim: { type: 'string', description: '该证据支持的论点' },
                quote: { type: 'string', description: '原文关键句（逐字摘录，不超过两句）' },
                page_or_section: { type: 'string', description: '页码或章节（可选，如适用）' },
                stance: { type: 'string', enum: ['supports', 'contradicts', 'neutral'], description: '证据立场：支持/反对/中立' },
                relevance: { type: 'string', enum: ['high', 'medium', 'low'], description: '与论点的相关度' },
                reliability: { type: 'string', enum: ['high', 'medium', 'low'], description: '来源可靠性（同行评审>预印本>博客）' },
              },
              required: ['source', 'claim', 'quote', 'stance', 'relevance', 'reliability'],
            },
            description: '证据列表（一次可记录多条）',
          },
        },
        required: ['evidence'],
      },
    },
  },
  execute: async (args) => {
    // 1. 参数校验：evidence 必须为非空数组
    // 2. 格式化证据列表（来源/论点/引用/立场/相关度/可靠性）
    // 3. 统计立场分布（支持/反对/中立计数）
    // 4. 返回结构化文本，引导 LLM 在推理和结论中引用
  },
};
```

**与 cite_source 的分工（并存设计）**：

| 维度 | `cite_source` | `extract_evidence` |
|------|---------------|-------------------|
| 使用时机 | 最终回答前 | 研究过程中 |
| 记录粒度 | 轻量来源标注（观点 + 来源） | 详细证据（引用原文 + 立场 + 评级） |
| 典型场景 | 快速标注出处、来源列表 | 文献综述、论证链构建、矛盾证据追踪 |

两者使用场景存在差异性：有些回答只需对来源出处做标记（cite_source），而深度研究场景需要逐条记录可追溯证据（extract_evidence）。LLM 通过 description 中的对比说明自行选择。

**设计考量**：
- 纯格式化工具，无外部依赖，零侵入
- `quote` 要求逐字摘录（不超过两句），强制 LLM 精确引用而非转述，降低幻觉
- `stance` 立场字段让 Agent 显式记录矛盾证据，避免确认偏误
- 立场统计摘要（支持/反对/中立计数）帮助 LLM 快速评估证据平衡性
- 证据文本进入 messages 后天然可追溯，无需额外存储

#### 2.2.5 结论前自我审视工具

**工具 5：`verify_claim`（结论前自我审视清单）**

```ts
const verifyClaimTool: AgentTool = {
  definition: {
    type: 'function',
    function: {
      name: 'verify_claim',
      description: '在得出重要结论前进行结构化自我审视。检查结论是否过度外推、是否存在反例、是否混淆相关性与因果性、是否缺少关键前提。适用于分析推理类任务的最终结论验证，简单事实性回答无需调用。与extract_evidence配合：证据已记录时用其编号引用，本工具只做审视不复述证据。',
      parameters: {
        type: 'object',
        properties: {
          claim: { type: 'string', description: '待验证的结论' },
          assumptions: { type: 'array', items: { type: 'string' }, description: '结论依赖的隐含前提（逐条列出，标注是否已验证）' },
          supporting_evidence: { type: 'array', items: { type: 'string' }, description: '支持证据的引用（来源名或extract_evidence记录的证据编号），不要复述证据内容' },
          counterexamples: { type: 'array', items: { type: 'string' }, description: '可能反例或矛盾证据；若无，简述为何不存在' },
          reasoning_issues: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                type: { type: 'string', enum: ['overextension', 'correlation_not_causation', 'missing_premise', 'other'], description: '推理问题类型：过度外推/相关非因果/缺少前提/其他' },
                description: { type: 'string', description: '问题的具体说明' },
              },
              required: ['type', 'description'],
            },
            description: '识别到的推理问题列表；若审视通过则为空数组',
          },
          verification_method: { type: 'array', items: { type: 'string', enum: ['search', 'calculation', 'code_execution', 'logic_check'] }, description: '建议的验证方式：检索/计算/代码执行/逻辑检查' },
          verdict: { type: 'string', enum: ['confirmed', 'needs_revision', 'inconclusive'], description: '审视结论：确认/需修改/无法确定' },
          confidence: { type: 'string', enum: ['high', 'medium', 'low'], description: '对结论的置信度' },
        },
        required: ['claim', 'assumptions', 'counterexamples', 'reasoning_issues', 'verdict', 'confidence'],
      },
    },
  },
  execute: async (args) => {
    // 1. 参数校验：claim 必填，verdict 必须为合法枚举值
    // 2. 格式化各审视维度（前提/证据引用/反例/推理问题/置信度/验证方式）
    // 3. 按 verdict 分支返回行动指引：
    //    - confirmed → 审视通过，可下结论，提示说明置信度和关键前提
    //    - needs_revision → 提示按 verification_method 补证后修正结论
    //    - inconclusive → 提示如实告知用户证据不足，不强行下结论
  },
};
```

**与已排除验证类工具的本质区别**：

| 维度 | `research_verify`（已排除） | `check_consistency`（已排除） | `verify_claim` |
|------|------|------|------|
| 推理主体 | 工具内部隐藏二次推理 | 工具内部隐藏二次审查 | **主 Agent 自己填写** |
| 外部调用 | 内部调搜索（拿不到完整上下文） | 无 | 无，纯清单 |
| 污染风险 | 高：二次推理误判导致错误修正 | 高：同左 | 低：清单只记录 Agent 自身审视结果，无"第二个推理者" |

`verify_claim` 是结构化自我审视清单：把"下结论前问自己四个问题"从 prompt 建议（易被忽略）变成显式工具调用（结构强制填写）。这正是排除 `research_verify` 时得出的结论——"主 Agent 自行做确认性检查更好"——的结构化落地。

**与 extract_evidence 的协同**：
- `extract_evidence`：研究过程记录证据（详细内容 + 立场 + 评级）
- `verify_claim`：结论前审视，`supporting_evidence` 字段用编号引用已有证据记录，不复述内容
- 工具链路：extract_evidence 记录 → verify_claim 发现缺口（needs_revision）→ Agent 自行调用 web_search / paper_search 补证 → 再次审视

**设计考量**：
- `verdict: confirmed` 分支保证审视通过时不强制修改结论——避免 check_consistency 式的"误判修正"反效果
- `reasoning_issues.type` 枚举覆盖过度外推（overextension）和相关非因果（correlation_not_causation）两类高频推理谬误
- `verification_method` 为数组：一个结论可能既需检索反例又需计算复核
- description 限定"重要结论前调用，简单事实性回答无需调用"，防止过度审视拖慢日常响应
- counterexamples 要求"若无，简述为何不存在"——强制 LLM 认真思考反例而非草率跳过

### 2.3 工具箱集成

#### 2.3.1 渲染进程工具定义

遵循 [toolbox-architecture.md](file:///d:/project/kikoai_plus/docs/toolbox-architecture.md) 的 `ToolDefinition` 接口，`sidebar: null` 表示无侧边栏入口：

```ts
// src/tools/agent-enhancement/index.ts

import type { ToolDefinition } from '../../toolbox/types';

export const agentEnhancementTool: ToolDefinition = {
  id: 'agent-enhancement',
  name: 'Agent 增强',
  description: '为复杂任务提供研究验证、引用标注、任务规划等增强能力',
  category: 'productivity',
  version: '1.0.0',
  isPremium: true,

  // 无侧边栏入口，无前端界面
  // 工具仅在工具箱管理界面显示，启用后向 Agent 注册函数工具
  sidebar: null,

  // Agent 函数工具定义（与主进程的 AgentTool.definition 对齐）
  agentFunctions: [
    // cite_source, make_plan 的函数定义
    // 从 electron/extension-tools/agent-enhancement-tools.ts 导入或在此处定义
  ],

  // Agent 函数执行器映射（主进程侧注册，此处留空或仅做元数据声明）
  agentHandlers: {},

  onEnable: async () => {
    console.log('[Agent-Enhancement] Tool enabled');
  },

  onDisable: async () => {
    console.log('[Agent-Enhancement] Tool disabled');
  },
};
```

**关于 `sidebar: null` 的可行性**：
- [toolbox-architecture.md#L176](file:///d:/project/kikoai_plus/docs/toolbox-architecture.md#L176) 明确支持 `sidebar: SidebarEntry | null`
- `ToolboxStore.sidebarEntries` getter 会过滤掉 `sidebar === null` 的工具（[toolbox-architecture.md#L240-L245](file:///d:/project/kikoai_plus/docs/toolbox-architecture.md#L240-L245)）
- 工具仍会在工具箱管理界面（Settings Tab）中显示，用户可启用/禁用
- 启用后向 Agent 注册函数工具，关闭则移除——完全复用现有机制

#### 2.3.2 主进程工具执行器

```ts
// electron/extension-tools/agent-enhancement-tools.ts

import type { AgentTool } from '../agent-tools';

// cite_source, make_plan, paper_search, extract_evidence, verify_claim 的完整实现
// 每个工具包含 definition + execute

export const agentEnhancementTools: AgentTool[] = [
  citeSourceTool,
  makePlanTool,
  paperSearchTool,
  extractEvidenceTool,
  verifyClaimTool,
];
```

#### 2.3.3 注册入口

**渲染进程注册**（[src/toolbox/register.ts](file:///d:/project/kikoai_plus/src/toolbox/register.ts)）：

```ts
import { agentEnhancementTool } from '../tools/agent-enhancement';

export function registerAllTools() {
  const store = useToolboxStore();
  store.registerTools([
    // ...现有工具
    agentEnhancementTool,
  ]);
}
```

**主进程注册**（[electron/extension-tools/index.ts](file:///d:/project/kikoai_plus/electron/extension-tools/index.ts)）：

```ts
import { agentEnhancementTools } from './agent-enhancement-tools';

export function registerExtensionTools() {
  // ...现有工具注册
  agentEnhancementTools.forEach(tool => {
    dynamicToolRegistry.registerExtensionTool(tool);
  });
}
```

### 2.4 不需要 Prompt 引导

**设计决策**：不注入 prompt 引导，由 Agent 自行决定是否使用工具。

**理由**：
1. 现有 vision 工具有 prompt 引导（[llm.ts:487-500](file:///d:/project/kikoai_plus/electron/llm.ts#L487-L500)），是因为涉及 `[Image: image_id, filename]` 占位符的特殊处理——LLM 不知道这个占位符的含义，必须告知
2. `cite_source` / `make_plan` / `paper_search` / `extract_evidence` / `verify_claim` 是标准工具调用，LLM 通过工具 description 即可理解使用方式和时机
3. 当前 Agent 执行效果理想，LLM 能根据任务上下文自行判断是否需要调用增强工具
4. 额外 prompt 引导属于过度设计，增加 system prompt 长度却无实质收益

### 2.5 涉及文件

| 文件 | 类型 | 改动 |
|------|------|------|
| `electron/extension-tools/agent-enhancement-tools.ts` | 新增 | `cite_source` + `make_plan` + `paper_search` + `extract_evidence` + `verify_claim` 工具执行器 |
| `electron/main.ts` | 修改 | 注册新工具（~5行，复用现有模式） |
| `src/tools/agent-enhancement/index.ts` | 新增 | 工具箱定义（`sidebar: null`） |
| `src/toolbox/register.ts` | 修改 | 注册新工具（~2行） |

### 2.6 侵入性评估

| 模块 | 是否改动 | 说明 |
|------|---------|------|
| `runAgentLoop` 核心循环 | ❌ 不动 | 无 Hook、无 prompt 注入 |
| 工具注册机制 | ❌ 不动 | 复用 `dynamicToolRegistry.registerExtensionTool` |
| 工具执行机制 | ❌ 不动 | 复用 `executeToolWithTimeout` + `executeTool` |
| 工具箱启用控制 | ❌ 不动 | 复用 `syncEnabledFunctions` |
| 前端 Agent 步骤展示 | ❌ 不动 | 新工具自动以 `tool_call` / `tool_result` 展示 |
| 数据库 schema | ❌ 不动 | 无新表 |
| HITL 机制 | ❌ 不动 | 新工具无 HITL 需求 |
| 侧边栏 | ❌ 不动 | `sidebar: null`，不注册侧边栏入口 |
| 前端界面 | ❌ 不动 | 无独立 UI 页面 |

---

## 三、风险与缓解

### 3.1 LLM 不主动调用增强工具

**风险**：LLM 可能"忘记"调用 `cite_source` 或 `make_plan`，直接给出答案。

**评估**：这是可接受的行为。工具 description 已明确说明适用场景，LLM 会根据任务复杂度自行判断。当前 Agent 执行效果理想，应信任 LLM 的自主判断。

---

## 四、实施路线

四个工具相互独立，可按任意顺序实现。建议按以下顺序：

### 阶段一：`make_plan`（最简单）
- 纯格式化工具，无内部 LLM 调用
- 实现简单，可快速验证工具箱注册流程

### 阶段二：`cite_source`（简单）
- 纯格式化工具，无内部 LLM 调用
- 与 `make_plan` 实现难度类似

### 阶段三：`paper_search`（中等复杂度）
- 通过学术 API 获取客观论文数据
- 需处理 HTTP 请求、JSON/XML 解析、超时、错误兜底
- 不依赖浏览器窗口，比 web_fetch 更稳定
- 价值最高：学术 API 返回的结构化数据远比 web_search 片段可靠

### 阶段四：`extract_evidence`（简单）
- 纯格式化工具，与 `cite_source` 实现难度类似
- 与 `cite_source` 并存：研究过程详细证据记录 vs 最终回答轻量来源标注

### 阶段五：`verify_claim`（简单）
- 纯格式化工具，结论前结构化自我审视清单
- 与 `extract_evidence` 协同：证据编号引用 → 审视 → 按需补证
- `verdict: confirmed` 分支保证不强制修改正确结论

每个阶段独立可交付，可按实际需求优先级调整顺序。

---

## 五、评估要点

1. **是否值得做**：取决于产品是否定位为"研究/分析/编排"工具。如果是辅助写作+日常对话，Level 1 prompt 强化已够；如果有学术研究/复杂编排需求，Level 2 有实质价值。

2. **实测验证**：建议先做 `make_plan` 实测，观察 LLM 是否主动调用、调用后效果是否如预期，再决定是否继续投入 `cite_source` 和 `paper_search`。

3. **扩展性**：后续如需新增其他增强工具（如 `summarize_document`、`extract_keywords` 等），直接在 `agent-enhancement-tools.ts` 中追加工具定义即可，无需改动架构。
