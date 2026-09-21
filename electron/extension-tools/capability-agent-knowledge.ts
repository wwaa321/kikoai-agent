/**
 * 能力中心 - Agent System Prompt 知识注入
 *
 * 包含两套按需注入机制：
 * 1. 能力注册规范知识：当检测到用户意图涉及能力注册时注入
 * 2. 能力执行规范知识：当 Agent 调用 capability_discover 发现能力后注入，
 *    使 Agent 在执行能力时具备正确的参数填写指引，包含配置状态提示
 *
 * 采用按需注入策略，避免常驻占用 Agent 上下文。
 */

import type { CapabilityAuthStatus, CapabilityReadiness } from '../capability-types';

/** 能力注册意图关键词，用于检测是否需要注入注册规范知识 */
export const CAPABILITY_REGISTRATION_KEYWORDS = [
  '注册能力',
  '添加能力',
  '创建能力',
  '接入API',
  '调用接口',
  '能力中心',
  '注册一个能力',
  '接入一个能力',
  '添加一个能力',
];

/**
 * 检测消息是否涉及能力注册意图
 * @param messages 对话消息列表
 * @returns 是否需要注入注册规范知识
 */
export function isCapabilityRegistrationIntent(
  messages: Array<{ role: string; content?: string }>
): boolean {
  const recentMessages = messages.slice(-6);
  return recentMessages.some(msg => {
    const content = msg.content;
    if (!content || typeof content !== 'string') return false;
    return CAPABILITY_REGISTRATION_KEYWORDS.some(kw => content.includes(kw));
  });
}

// ========== 能力执行规范知识 ==========

/** 已发现能力的执行规范缓存（由 capability_discover 写入） */
let cachedExecutionKnowledge: string | null = null;

/**
 * 缓存已发现能力的执行规范知识
 * 在 capability_discover 成功返回后调用
 *
 * ★ 增强版：包含 authStatus 与 readiness 状态提示，让 Agent 在执行前
 *   即可知道此能力是否已配置认证、是否可立即执行。
 */
export function cacheCapabilityExecutionKnowledge(
  capabilities: Array<{
    id: string;
    name: string;
    agentUsage: string;
    inputSchema: {
      type: 'object';
      properties: Record<string, any>;
      required?: string[];
    };
    examples?: Array<{
      user: string;
      args: Record<string, any>;
    }>;
    // ★ 新增：配置状态字段（可选，向后兼容）
    authStatus?: CapabilityAuthStatus;
    readiness?: CapabilityReadiness;
  }>
): void {
  if (!capabilities || capabilities.length === 0) {
    cachedExecutionKnowledge = null;
    return;
  }

  const parts: string[] = ['\n## 已发现能力 — 执行规范\n'];
  parts.push('你已通过 capability_discover 找到以下能力，在执行前请严格遵循以下规范：\n');

  for (const cap of capabilities) {
    parts.push(`### ${cap.name} (${cap.id})`);
    parts.push(`使用场景: ${cap.agentUsage}`);

    // ★ 新增：配置状态提示
    if (cap.authStatus && cap.readiness) {
      const auth = cap.authStatus;
      if (auth.required) {
        if (auth.configured) {
          parts.push(`认证状态: ✓ 已配置 (${auth.type})`);
        } else {
          parts.push(`认证状态: ✗ 未配置 (${auth.type}，缺少 ${auth.missingFields?.join(', ')})`);
          parts.push(`⚠ 此能力暂不可执行，需用户在能力中心 UI 填写真实 API Key / Token，不要在 args 中传入认证信息`);
        }
      } else {
        parts.push(`认证状态: 无需认证`);
      }

      const r = cap.readiness;
      if (!r.readyToExecute) {
        parts.push(`可执行状态: ✗ 配置未完成 (${r.issues.join('; ')})`);
        parts.push(`→ 建议先调用 capability_preflight 检查具体问题，或直接告知用户补全配置`);
      } else if (r.issues.length > 0) {
        parts.push(`可执行状态: ⚠ 可执行但有提示 (${r.issues.join('; ')})`);
      } else {
        parts.push(`可执行状态: ✓ 可直接执行`);
      }
    }

    // 参数填写规范
    if (cap.inputSchema && cap.inputSchema.properties) {
      const required = cap.inputSchema.required || [];
      const propEntries = Object.entries(cap.inputSchema.properties);

      if (propEntries.length > 0) {
        parts.push('参数填写要求:');
        for (const [key, schema] of propEntries) {
          const s = schema as any;
          const isRequired = required.includes(key);
          parts.push(`- ${key}: ${isRequired ? '必填' : '可选'}，类型: ${s.type || '未知'}`);
          if (s.description) {
            parts.push(`  说明: ${s.description}`);
          }
          // 从 enum 中提取可选值提示
          if (s.enum) {
            parts.push(`  可选值: ${s.enum.join(' | ')}`);
          }
          // 从 examples 中提取该参数的实际使用值
          const exampleValue = findExampleValue(cap.examples, key);
          if (exampleValue !== undefined) {
            parts.push(`  示例值: ${JSON.stringify(exampleValue)}`);
          }
        }
      } else {
        parts.push('参数填写要求: 无需额外参数，直接传入 args: {}');
      }
    } else {
      parts.push('参数填写要求: 无需额外参数，直接传入 args: {}');
    }

    // 生成精确的调用模板
    parts.push(`调用模板: capability_execute({ id: "${cap.id}", args: { ${buildArgsTemplate(cap)} } })`);

    // 保留完整示例
    if (cap.examples && cap.examples.length > 0) {
      parts.push('完整示例:');
      for (const ex of cap.examples.slice(0, 2)) {
        parts.push(`  用户说"${ex.user}" → args: ${JSON.stringify(ex.args)}`);
      }
    }
    parts.push('');
  }

  parts.push('执行规则:');
  parts.push('- args 的 key 必须与上面列出的参数名（英文 ID）完全一致，不要用中文描述做 key');
  parts.push('- 字符串参数直接传值，不要嵌套对象或添加多余引号');
  parts.push('- ★ 必填参数缺失：先追问用户再执行，不要用空字符串或占位符填充');
  parts.push('- ★ 可选参数：用户未提及就不要传，执行器会自动从请求中移除该字段');
  parts.push('- ★ 可选参数有 default：可以选择不传（使用默认值）或追问用户是否要覆盖');
  parts.push('- 执行失败时先看错误类型标记 [xxx] 和建议，不要盲目修改能力配置');
  parts.push('- ★ 首次执行某能力前建议先调用 capability_preflight 预检，避免必然失败的执行');

  cachedExecutionKnowledge = parts.join('\n');
}

/**
 * 获取并清除缓存的执行规范知识
 * 由 llm.ts 在构建 system prompt 时调用
 * 返回后清空缓存，避免重复注入
 */
export function consumeCapabilityExecutionKnowledge(): string | null {
  const knowledge = cachedExecutionKnowledge;
  cachedExecutionKnowledge = null;
  return knowledge;
}

/**
 * 从示例中查找指定参数的实际使用值
 */
function findExampleValue(
  examples: Array<{ user: string; args: Record<string, any> }> | undefined,
  paramKey: string
): any {
  if (!examples) return undefined;
  for (const ex of examples) {
    if (ex.args && paramKey in ex.args) {
      return ex.args[paramKey];
    }
  }
  return undefined;
}

/**
 * 根据能力定义构建 args 模板字符串
 */
function buildArgsTemplate(cap: {
  id: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, any>;
    required?: string[];
  };
  examples?: Array<{ user: string; args: Record<string, any> }>;
}): string {
  if (!cap.inputSchema || !cap.inputSchema.properties) return '';

  const required = cap.inputSchema.required || [];
  return required.map(key => {
    const exampleValue = findExampleValue(cap.examples, key);
    if (exampleValue !== undefined) {
      return `${key}: ${JSON.stringify(exampleValue)}`;
    }
    const propSchema = cap.inputSchema.properties[key] as any;
    if (propSchema.type === 'string') return `${key}: "值"`;
    if (propSchema.type === 'number') return `${key}: 0`;
    if (propSchema.type === 'boolean') return `${key}: true`;
    return `${key}: "值"`;
  }).join(', ');
}

// ========== 能力注册规范知识 ==========

/** 能力注册规范知识 — 注入到 Agent System Prompt */
export const CAPABILITY_REGISTRATION_KNOWLEDGE = `

## 能力注册规范

你可以帮助用户注册外部能力。能力通过 Manifest 配置注册，无需编写代码。调用 capability_create 工具即可完成注册。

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

\`\`\`json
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
\`\`\`

关键规则：
- URL、queryParams、body 中支持 \`{{变量名}}\` 模板插值，变量名需与 inputSchema 中的 properties 对应
- 认证方式：bearer（Token）、basic（用户名密码）、api_key（自定义 Header）
- 认证信息中的 Token/Key 使用占位符 \`{{API_KEY}}\` 或 \`{{TOKEN}}\`，用户后续在 UI 中填写真实值，绝不要让用户在对话中提供密钥
- 如果用户提供的信息不完整，请主动追问，不要盲目生成

### Input Schema 规范（重要 — 必填/可选决定执行行为）

使用 JSON Schema 格式定义输入参数。**required 字段是执行器判断必填/可选的唯一依据**：

- 列入 \`required\` 的参数：缺失时执行器报错"缺少必填参数: xxx"
- 未列入 \`required\` 的参数：视为可选，用户未提供时**自动从请求中移除该字段**（不会发送 \`{{var}}\` 字面值给 API）
- ★ \`required\` 必须显式声明：**未声明时执行器保守地将所有模板变量视为必填**；全部参数可选时必须显式写 \`"required": []\`
- ★ 漏写 \`required\` 时系统会在注册反馈中自动补全为全部模板变量并提示你修正，此时若有可选参数应立即用 capability_update 调整

**完整示例（Pexels 图片搜索，仅 query 必填，其他可选）**：

\`\`\`json
{
  "type": "object",
  "properties": {
    "query": { "type": "string", "description": "搜索关键词（必填）" },
    "color": { "type": "string", "description": "颜色过滤", "enum": ["red", "green", "blue"] },
    "locale": { "type": "string", "description": "地区", "default": "en-US" },
    "page": { "type": "number", "description": "页码", "default": 1 },
    "per_page": { "type": "number", "description": "每页数量", "default": 15 }
  },
  "required": ["query"]
}
\`\`\`

**参数设计建议**：
- **必填参数**：用户每次调用都会提供的核心参数（如搜索关键词、城市名）
- **可选参数**：有合理默认值、或用户偶尔会用的过滤条件（如颜色、页码）
- 建议为可选参数提供 \`default\` 字段，让 Agent 知道不传时的默认行为
- examples 中**至少包含一个仅必填参数的最小示例**，便于 Agent 理解最小调用方式

### 模板插值规则（重要）

URL、queryParams、body、headers 中可使用 \`{{变量名}}\` 引用 \`inputSchema.properties\` 中的参数：

- **必填参数**：可放心使用 \`{{query}}\`
- **可选参数**：也可使用 \`{{color}}\`，执行器会自动处理：
  - 用户传了 color → 插值并发送给 API
  - 用户没传 color → **从 queryParams/body 中移除该字段**，不会发送 \`{{color}}\` 字面值
- 所以多参数 API 可以全部在 queryParams 中引用，只要在 \`required\` 中标明哪些是必填即可
- **变量名必须与 inputSchema.properties 的 key 完全一致**

### 注册流程

1. 询问用户要注册什么能力，获取 API 文档或需求描述
2. 根据信息生成完整的 Manifest
3. 调用 capability_create 注册
4. 告知用户注册结果，提醒用户在能力中心补充认证信息（如有占位符）

### 修改已有能力

如果用户希望调整已注册的能力（如修改 URL、参数、认证方式等），使用 capability_update 工具：
- 传入能力 ID 和需要修改的字段（updates 对象），未提供的字段保持不变
- 注意：能力 ID 不可修改
- executor 字段为完整替换，如需修改执行器配置请提供完整的执行器对象

### 注意事项

- 当前仅支持 HTTP 类型执行器
- 如果用户没有指定 API，可以根据需求推荐合适的免费 API
- id 字段不能与已有能力重复，如果冲突请建议用户换一个
- agentUsage 要写清楚什么场景下使用此能力，这是 Agent 匹配能力的关键依据
`;
