# 能力中心执行失败问题分析与优化方案

> 版本: v1.3
> 日期: 2026-07-03
> 问题: Agent 在调用/执行能力时频繁出现执行失败 → 更新能力 → 重试的循环
> 状态: 方案 1/2/3/5/7 已实施 ✅

---

## 实施记录

| 方案 | 状态 | 实施日期 | 备注 |
|------|------|----------|------|
| 方案 1: 执行前预校验 + 占位符检测 | ✅ 已完成 | 2026-07-03 | `capability-executor-http.ts` |
| 方案 2: 增强错误诊断信息 | ✅ 已完成 | 2026-07-03 | 错误信息增强已在方案 1/7 中一并实现 |
| 方案 3: 优化 discover 返回格式 | ✅ 已完成 | 2026-07-03 | `capability-agent-tools.ts` |
| 方案 4: 参数校验层 | ⏳ 待实施 | - | - |
| 方案 5: Agent 知识注入优化 | ✅ 已完成 | 2026-07-03 | `capability-agent-knowledge.ts` + `llm.ts` + `capability-agent-tools.ts` |
| 方案 6: executor 深度合并 | ⏳ 待实施 | - | - |
| 方案 7: 结构化错误标记 | ✅ 已完成 | 2026-07-03 | `capability-agent-tools.ts` |

---

## 一、问题现象

Agent 在使用能力中心时出现以下高频模式：

```
1. Agent 调用 capability_discover → 找到能力
2. Agent 调用 capability_execute → 执行失败
3. Agent 调用 capability_update → 尝试修改能力配置
4. Agent 再次调用 capability_execute → 可能再次失败
5. 循环 2-4 直到放弃或偶然成功
```

这种"执行→失败→修改→重试"的循环消耗大量 Agent 迭代次数（上限 25 次），用户体验差。

---

## 二、根因分析

经过对完整调用链路的审查，识别出 **7 个根因**，按影响程度从高到低排列：

### P0: 认证占位符未替换导致 HTTP 401/403

**文件**: [capability-executor-http.ts](file:///d:/project/kikoai_plus/electron/capability-executor-http.ts) L36-62

**问题**: 当用户注册能力时，认证字段（如 `token`、`password`）默认使用 `{{API_KEY}}`、`{{TOKEN}}` 等占位符。执行时 `interpolateTemplate` 函数尝试从 `args` 中查找对应变量，但 Agent 传入的 `args` 是业务参数（如 `{city: "北京"}`），不包含 `API_KEY` 等值。

```typescript
// interpolateTemplate 在 args 中找不到 API_KEY 时，保留原占位符
// L26: return `{{${keyPath}}}`; // 未找到对应值时保留原占位符
```

结果：HTTP 请求的 Authorization Header 变为 `Bearer {{API_KEY}}`，API 返回 401/403。

**Agent 行为**: Agent 收到 `HTTP 401` 错误后，误认为是 URL 或参数配置有误，调用 `capability_update` 修改能力配置，但无法解决认证问题，形成死循环。

### P0: discover 返回的信息不足以指导 Agent 正确构建 args

**文件**: [capability-agent-tools.ts](file:///d:/project/kikoai_plus/electron/extension-tools/capability-agent-tools.ts) L54-74

**问题**: `capability_discover` 返回的 `inputSchema` 是完整的 JSON Schema 对象，通过 `JSON.stringify(cap.inputSchema)` 序列化（L63）。但 Agent 看到的是：

```
输入参数: {"type":"object","properties":{"city":{"type":"string","description":"城市名称"}},"required":["city"]}
```

这个格式对 LLM 来说有两个问题：
1. JSON Schema 嵌套结构需要 LLM 自行解析，部分模型（尤其是较小参数的模型）容易理解偏差
2. 没有明确说明 `args` 对象的 key 应该是什么 — Agent 可能传 `{ "城市名称": "北京" }` 而非 `{ "city": "北京" }`

**Agent 行为**: Agent 构建了错误的 args（参数名不匹配），导致模板插值 `{{city}}` 找不到对应值，变为空字符串，API 调用失败。

### P1: 模板插值静默失败 — 未匹配的占位符不报错

**文件**: [capability-executor-http.ts](file:///d:/project/kikoai_plus/electron/capability-executor-http.ts) L18-31

**问题**: `interpolateTemplate` 函数在找不到匹配变量时，保留原始占位符字符串而非报错：

```typescript
// L26: 未找到对应值时保留原占位符
return `{{${keyPath}}}`;
```

这意味着如果 Agent 传入 `{ name: "北京" }` 而非 `{ city: "北京" }`：
- URL 中的 `{{city}}` 不会被替换，变成字面量 `{{city}}`
- queryParams 中的 `{{city}}` 同样未替换
- 请求会带着无效参数发送出去

**没有任何校验层**在执行前检查所有模板变量是否已被正确替换。

### P1: 执行失败时的错误信息缺乏可操作性

**文件**: [capability-agent-tools.ts](file:///d:/project/kikoai_plus/electron/extension-tools/capability-agent-tools.ts) L107-125

**问题**: `capability_execute` 失败时返回的错误信息过于笼统：

```typescript
// L116: return `能力执行失败: ${result.error}`;
```

`result.error` 可能是：
- `HTTP 401: Unauthorized` — Agent 不知道是认证问题
- `HTTP 400: Bad Request` — Agent 不知道具体哪个参数有问题
- `请求超时（10000ms）` — Agent 不知道是否应该增加超时时间

Agent 缺乏以下关键诊断信息：
1. 实际发送的请求 URL（插值后）
2. 实际发送的参数
3. 未替换的占位符列表
4. API 返回的具体错误响应体

**Agent 行为**: Agent 只知道"执行失败"，不知道失败原因，盲目调用 `capability_update` 尝试修复。

### P2: capability_update 的 executor 是完整替换，Agent 容易构造出错误的完整配置

**文件**: [capability-agent-tools.ts](file:///d:/project/kikoai_plus/electron/extension-tools/capability-agent-tools.ts) L302-418

**问题**: `capability_update` 的 description 中说明 `executor 字段为完整替换`（见 knowledge.ts L109），但 Agent 在执行失败后往往只掌握了部分信息（如"URL 可能不对"），被迫构造完整的 executor 对象，极易引入新的错误。

典型场景：
1. 执行失败，Agent 认为需要修改 URL
2. 调用 `capability_update` 传入完整的 executor，但遗漏了 auth 配置
3. 更新后 auth 丢失，执行更加失败

### P2: discover 与 execute 之间缺少参数校验层

**问题**: 整个调用链路中，没有在 `capability_execute` 执行前校验 Agent 传入的 `args` 是否符合 `inputSchema` 的定义。

```typescript
// capability-agent-tools.ts L107-125
// execute 函数直接调用 capabilityRegistry.execute，没有任何参数校验
const result = await capabilityRegistry.execute(db, args.id, args.args || {});
```

如果 Agent 传入了多余的参数、缺少必填参数、参数类型错误，都不会有前置拦截，而是直接发起 HTTP 请求后失败。

### P3: Agent 知识注入中的规范描述不够强调常见失败原因

**文件**: [capability-agent-knowledge.ts](file:///d:/project/kikoai_plus/electron/extension-tools/capability-agent-knowledge.ts)

**问题**: 能力注册规范知识（L40-117）描述了如何注册能力，但没有描述：
1. 执行失败时的排查思路
2. 认证占位符的处理方式
3. 参数名必须与 inputSchema 的 properties key 完全一致
4. 不应盲目修改能力配置来应对执行失败

---

## 三、优化方案

### 方案 1: 执行前预校验 + 未替换占位符检测（P0/P1）

**目标**: 在发起 HTTP 请求前，检测并阻止无效请求

**修改文件**: `electron/capability-executor-http.ts`

**具体改动**:

```typescript
// 在 executeHttpCapability 函数开头，插值后校验所有模板变量是否已替换
export async function executeHttpCapability(
  config: HttpExecutorConfig,
  args: Record<string, any>
): Promise<ExecuteResult> {
  // 1. 插值前：收集所有模板变量名
  const requiredVars = collectTemplateVariables(config);

  // 2. 检查 args 中是否提供了所有必需变量
  const missingVars = requiredVars.filter(v => !(v in args) || args[v] === undefined || args[v] === null);

  // 3. 区分认证占位符和业务参数
  const authPlaceholders = missingVars.filter(v =>
    ['API_KEY', 'TOKEN', 'PASSWORD', 'SECRET', 'KEY'].some(kw => v.toUpperCase().includes(kw))
  );
  const businessMissing = missingVars.filter(v => !authPlaceholders.includes(v));

  // 4. 业务参数缺失 → 立即返回清晰的错误
  if (businessMissing.length > 0) {
    return {
      success: false,
      error: `缺少必需参数: ${businessMissing.join(', ')}。` +
             `当前传入的参数: ${Object.keys(args).join(', ')}. ` +
             `请检查参数名是否与 inputSchema 中的 properties key 一致。`,
    };
  }

  // 5. 认证占位符未替换 → 明确提示认证问题
  if (authPlaceholders.length > 0) {
    return {
      success: false,
      error: `认证信息未配置: ${authPlaceholders.join(', ')}。` +
             `请在能力中心页面填写真实的 API Key / Token。` +
             `此问题无法通过修改能力配置解决，需用户在 UI 中补充认证信息。`,
    };
  }

  // ... 原有的请求逻辑
}
```

**新增辅助函数**:

```typescript
/** 从执行器配置中收集所有 {{变量名}} 模板变量 */
function collectTemplateVariables(config: HttpExecutorConfig): string[] {
  const vars = new Set<string>();
  const pattern = /\{\{(\w+(?:\.\w+)*)\}\}/g;

  const scan = (str: string) => {
    let match;
    while ((match = pattern.exec(str)) !== null) {
      // 只取顶层变量名（忽略嵌套属性路径）
      vars.add(match[1].split('.')[0]);
    }
  };

  // 扫描 URL
  scan(config.url);

  // 扫描 queryParams
  if (config.queryParams) {
    Object.values(config.queryParams).forEach(scan);
  }

  // 扫描 body
  if (config.body) scan(config.body);

  // 扫描 headers
  if (config.headers) {
    Object.values(config.headers).forEach(scan);
  }

  // 扫描 auth
  if (config.auth) {
    if (config.auth.token) scan(config.auth.token);
    if (config.auth.password) scan(config.auth.password);
    if (config.auth.username) scan(config.auth.username);
  }

  return Array.from(vars);
}
```

### 方案 2: 增强错误信息的诊断能力（P1）

**目标**: 执行失败时返回足够的信息让 Agent（和用户）能够理解并修复问题

**修改文件**: `electron/capability-executor-http.ts` + `electron/extension-tools/capability-agent-tools.ts`

**capability-executor-http.ts 改动**:

在错误返回中包含诊断信息：

```typescript
// 非 2xx 状态码时，包含请求 URL 和响应体
if (!response.ok) {
  lastError = `HTTP ${response.status} ${response.statusText}\n` +
              `请求URL: ${url.toString()}\n` +
              `响应内容: ${typeof data === 'string' ? data.substring(0, 500) : JSON.stringify(data).substring(0, 500)}`;
  // ... retry 逻辑
}

// 超时错误
if (err.name === 'AbortError') {
  lastError = `请求超时（${timeout}ms），请求URL: ${finalUrl}`;
}
```

**capability-agent-tools.ts 改动**:

在 `capability_execute` 的返回中增加结构化的错误提示：

```typescript
execute: async (args, db) => {
  try {
    if (!args.id) {
      return '缺少能力 ID，请先通过 capability_discover 获取能力 ID';
    }

    const result = await capabilityRegistry.execute(db, args.id, args.args || {});

    if (!result.success) {
      // 根据错误类型给出针对性建议
      let suggestion = '';
      const error = result.error || '';

      if (error.includes('认证信息未配置') || error.includes('API_KEY') || error.includes('TOKEN')) {
        suggestion = '\n\n建议：此为认证配置问题，请提醒用户在能力中心页面填写真实的 API Key / Token，不要尝试修改能力配置。';
      } else if (error.includes('缺少必需参数')) {
        suggestion = '\n\n建议：请检查传入的参数名是否与 capability_discover 返回的 inputSchema 中的 properties key 完全一致。';
      } else if (error.includes('HTTP 4')) {
        suggestion = '\n\n建议：这是客户端错误，可能原因包括：参数格式不对、URL 拼写错误、认证失败等。请仔细检查请求参数。';
      } else if (error.includes('HTTP 5')) {
        suggestion = '\n\n建议：这是服务端错误，能力本身配置可能没有问题，可稍后重试。';
      } else if (error.includes('超时')) {
        suggestion = '\n\n建议：请求超时，可能是网络问题或 API 响应慢，可稍后重试。不建议为此修改能力配置。';
      }

      return `能力执行失败: ${result.error}${suggestion}`;
    }

    return `能力执行成功，结果: ${JSON.stringify(result.data, null, 2)}`;
  } catch (err: any) {
    return `能力执行异常: ${err.message}`;
  }
},
```

### 方案 3: 优化 discover 返回格式，降低参数构建难度（P0）

**目标**: 让 Agent 能够准确理解并构建正确的 args

**修改文件**: `electron/extension-tools/capability-agent-tools.ts` + `electron/capability-registry.ts`

**capability-agent-tools.ts 改动** — 优化 discover 结果格式：

```typescript
execute: async (args, db) => {
  try {
    const result = await capabilityRegistry.discover(
      db,
      args.query,
      args.category as CapabilityCategory | undefined
    );

    if (!result.found) {
      return result.message || '未找到匹配的能力';
    }

    const caps = result.capabilities!;
    const parts: string[] = [`找到 ${caps.length} 个匹配的能力：`];

    for (let i = 0; i < caps.length; i++) {
      const cap = caps[i];
      parts.push(`\n【${i + 1}】${cap.name} (${cap.id})`);
      parts.push(`  描述: ${cap.description}`);
      parts.push(`  分类: ${cap.category}`);
      parts.push(`  使用说明: ${cap.agentUsage}`);

      // ★ 优化：将 JSON Schema 转为更清晰的参数说明
      parts.push(`  输入参数:`);
      if (cap.inputSchema && cap.inputSchema.properties) {
        const required = cap.inputSchema.required || [];
        for (const [key, schema] of Object.entries(cap.inputSchema.properties)) {
          const s = schema as any;
          const requiredMark = required.includes(key) ? '（必填）' : '（可选）';
          parts.push(`    - ${key}: ${s.description || s.type || '未知类型'}${requiredMark}`);
        }
        if (required.length > 0) {
          parts.push(`  调用示例: capability_execute({ id: "${cap.id}", args: { ${required.map(k => `${k}: "值"`).join(', ')} } })`);
        }
      }

      if (cap.examples && cap.examples.length > 0) {
        const example = cap.examples[0];
        parts.push(`  用户示例: "${example.user}" → args: ${JSON.stringify(example.args)}`);
      }
    }

    if (caps.length === 1) {
      parts.push(`\n请使用 capability_execute 执行此能力，传入 id="${caps[0].id}" 和对应的 args。`);
    } else {
      parts.push('\n请根据用户意图选择最合适的能力，使用 capability_execute 执行，传入对应的 id 和 args。');
    }

    return parts.join('\n');
  } catch (err: any) {
    return `能力发现失败: ${err.message}`;
  }
},
```

**关键改进**:
1. 将 `JSON.stringify(inputSchema)` 替换为逐字段的人可读描述
2. 明确标注每个参数是否必填
3. 生成具体的调用示例，包含参数名
4. 保留原始示例的 args 格式作为参考

### 方案 4: capability_execute 增加参数校验层（P2）

**目标**: 在执行前拦截参数错误，避免无效的 HTTP 请求

**修改文件**: `electron/capability-registry.ts`

在 `execute` 方法中增加参数校验：

```typescript
async execute(db: sqlite3.Database, id: string, args: Record<string, any>): Promise<ExecuteResult> {
  // ... 现有的缓存和状态检查 ...

  // ★ 新增：参数校验
  const validation = this.validateArgs(cap, args);
  if (!validation.valid) {
    return {
      success: false,
      error: validation.error,
    };
  }

  // ... 原有的执行逻辑 ...
}

/** 校验传入参数是否符合 inputSchema 定义 */
private validateArgs(cap: CapabilityManifest, args: Record<string, any>): { valid: boolean; error?: string } {
  const schema = cap.inputSchema;
  if (!schema || !schema.properties) return { valid: true };

  // 检查必填参数
  const required = schema.required || [];
  const missing = required.filter(key => !(key in args) || args[key] === undefined || args[key] === null || args[key] === '');

  if (missing.length > 0) {
    return {
      valid: false,
      error: `缺少必填参数: ${missing.join(', ')}。` +
             `需要提供: ${required.join(', ')}，` +
             `实际传入: ${Object.keys(args).join(', ') || '无'}`,
    };
  }

  // 检查参数类型（基本校验）
  const typeErrors: string[] = [];
  for (const [key, propSchema] of Object.entries(schema.properties)) {
    if (!(key in args)) continue;
    const ps = propSchema as any;
    const value = args[key];

    if (ps.type === 'string' && typeof value !== 'string') {
      typeErrors.push(`${key} 应为字符串类型，实际为 ${typeof value}`);
    } else if (ps.type === 'number' && typeof value !== 'number') {
      typeErrors.push(`${key} 应为数字类型，实际为 ${typeof value}`);
    } else if (ps.type === 'boolean' && typeof value !== 'boolean') {
      typeErrors.push(`${key} 应为布尔类型，实际为 ${typeof value}`);
    }
  }

  if (typeErrors.length > 0) {
    return {
      valid: false,
      error: `参数类型错误: ${typeErrors.join('; ')}`,
    };
  }

  return { valid: true };
}
```

### 方案 5: 优化 Agent 知识注入 — 增加执行失败排查指引（P3）

**目标**: 让 Agent 在遇到执行失败时有明确的排查路径，而非盲目修改能力配置

**修改文件**: `electron/extension-tools/capability-agent-knowledge.ts`

在 `CAPABILITY_REGISTRATION_KNOWLEDGE` 末尾追加：

```markdown
### 执行失败排查指南

当 capability_execute 返回失败时，按以下顺序排查，**不要盲目修改能力配置**：

1. **认证问题**（错误含"认证信息未配置"、"API_KEY"、"TOKEN"）：
   → 这是认证占位符未替换的问题，需要用户在能力中心 UI 填写真实密钥
   → **不要**调用 capability_update 修改能力配置来解决此问题

2. **缺少参数**（错误含"缺少必需参数"）：
   → 检查传入的 args 的 key 是否与 inputSchema 中的 properties key 完全一致
   → 注意参数名是英文 ID（如 city），不是中文描述（如"城市名称"）
   → 参考 capability_discover 返回的调用示例

3. **HTTP 4xx 错误**：
   → 400: 参数格式可能不正确，检查参数值和类型
   → 401/403: 认证问题，参见第 1 条
   → 404: API URL 可能不正确，需用户确认

4. **HTTP 5xx 错误或超时**：
   → 这是服务端问题，不是能力配置问题
   → **不要**为此修改能力配置，建议用户稍后重试

5. **何时使用 capability_update**：
   → 仅当确认是能力配置本身有误（如 URL 拼写错误、参数名不匹配模板变量）时才修改
   → 修改 executor 时必须提供完整的执行器配置，避免遗漏字段
   → 执行失败 ≠ 能力配置有误，多数情况是参数或认证问题
```

### 方案 6: capability_update 的 executor 支持部分更新（P2）

**目标**: 避免 Agent 因构造完整 executor 而引入新的错误

**修改文件**: `electron/capability-registry.ts` — `updateCapability` 方法

**当前逻辑**: `updateCapability` 使用 `{ ...existing, ...updates, id }` 进行浅合并，但 `executor` 是嵌套对象，浅合并会导致未提供的子字段丢失。

**改进**: 对 `executor` 字段进行深度合并而非完整替换：

```typescript
async updateCapability(db: sqlite3.Database, id: string, updates: Partial<CapabilityManifest>): Promise<{ success: boolean; error?: string }> {
  try {
    const existing = this.cache.get(id);
    if (!existing) {
      return { success: false, error: `能力不存在: ${id}` };
    }

    // ★ 深度合并 executor，而非浅替换
    let updated: CapabilityManifest;
    if (updates.executor && existing.executor) {
      const mergedExecutor = {
        ...existing.executor,
        ...updates.executor,
        // 深度合并嵌套对象
        headers: { ...existing.executor.headers, ...(updates.executor.headers || {}) },
        queryParams: { ...existing.executor.queryParams, ...(updates.executor.queryParams || {}) },
        auth: updates.executor.auth !== undefined
          ? (updates.executor.auth === null ? undefined : { ...existing.executor.auth, ...updates.executor.auth })
          : existing.executor.auth,
      };
      updated = { ...existing, ...updates, id, executor: mergedExecutor };
    } else {
      updated = { ...existing, ...updates, id };
    }

    // ... 原有的数据库更新逻辑 ...
  }
}
```

### 方案 7: 增加执行结果的结构化标记（补充优化）

**目标**: 让 Agent 能够快速区分失败类型，做出正确决策

**修改文件**: `electron/extension-tools/capability-agent-tools.ts`

在 `capability_execute` 的返回中增加结构化标记：

```typescript
execute: async (args, db) => {
  try {
    if (!args.id) {
      return '缺少能力 ID，请先通过 capability_discover 获取能力 ID';
    }

    const result = await capabilityRegistry.execute(db, args.id, args.args || {});

    if (!result.success) {
      const error = result.error || '';
      let errorType = 'unknown';
      let actionHint = '';

      // 分类错误类型
      if (error.includes('认证信息未配置') || error.includes('API_KEY') || error.includes('TOKEN') || error.includes('PASSWORD')) {
        errorType = 'auth_missing';
        actionHint = '需要用户在能力中心页面填写认证信息，不要修改能力配置';
      } else if (error.includes('缺少必需参数') || error.includes('参数类型错误')) {
        errorType = 'invalid_args';
        actionHint = '检查参数名和类型是否与 inputSchema 一致';
      } else if (error.includes('HTTP 401') || error.includes('HTTP 403')) {
        errorType = 'auth_failed';
        actionHint = '认证失败，可能是 API Key 无效或过期，需用户检查认证信息';
      } else if (error.includes('HTTP 400')) {
        errorType = 'bad_request';
        actionHint = '请求参数可能有误，检查参数格式和值';
      } else if (error.includes('HTTP 404')) {
        errorType = 'not_found';
        actionHint = 'API URL 不正确，需用户确认接口地址';
      } else if (error.includes('HTTP 5')) {
        errorType = 'server_error';
        actionHint = '服务端错误，建议稍后重试，不要修改能力配置';
      } else if (error.includes('超时')) {
        errorType = 'timeout';
        actionHint = '请求超时，建议稍后重试，不要修改能力配置';
      } else if (error.includes('能力不存在') || error.includes('能力已禁用')) {
        errorType = 'capability_error';
        actionHint = '能力状态异常，请重新调用 capability_discover 查找可用能力';
      }

      return `能力执行失败 [${errorType}]: ${error}\n建议: ${actionHint}`;
    }

    return `能力执行成功，结果: ${JSON.stringify(result.data, null, 2)}`;
  } catch (err: any) {
    return `能力执行异常: ${err.message}`;
  }
},
```

---

## 四、优化方案优先级与实施计划

| 优先级 | 方案 | 影响面 | 预期效果 | 实施复杂度 |
|--------|------|--------|----------|-----------|
| **P0** | 方案 1: 执行前预校验 + 占位符检测 | capability-executor-http.ts | 消除 60%+ 的无效请求 | 低 |
| **P0** | 方案 3: 优化 discover 返回格式 | capability-agent-tools.ts | 降低参数构建错误率 | 低 |
| **P1** | 方案 2: 增强错误诊断信息 | capability-executor-http.ts + agent-tools.ts | Agent 能正确判断失败原因 | 低 |
| **P1** | 方案 7: 结构化错误标记 | capability-agent-tools.ts | Agent 能快速决策 | 低 |
| **P2** | 方案 4: 参数校验层 | capability-registry.ts | 拦截无效请求 | 中 |
| **P2** | 方案 6: executor 深度合并 | capability-registry.ts | 避免更新引入新错误 | 中 |
| **P3** | 方案 5: Agent 知识注入优化 | capability-agent-knowledge.ts | 预防性指导 | 低 |

**建议实施顺序**: 方案 1 → 方案 3 → 方案 2 + 方案 7（可并行）→ 方案 4 → 方案 6 → 方案 5

---

## 五、根因 → 方案映射

| 根因 | 对应方案 | 说明 |
|------|---------|------|
| P0: 认证占位符未替换 | 方案 1 (预校验) | 检测认证占位符并提前返回明确错误 |
| P0: discover 信息不足 | 方案 3 (格式优化) | 提供清晰的参数名和调用示例 |
| P1: 模板插值静默失败 | 方案 1 (预校验) + 方案 4 (参数校验) | 前置拦截未匹配变量 |
| P1: 错误信息缺乏可操作性 | 方案 2 (诊断增强) + 方案 7 (结构化标记) | 提供失败原因和修复建议 |
| P2: executor 完整替换 | 方案 6 (深度合并) | 支持部分更新，避免遗漏字段 |
| P2: 缺少参数校验层 | 方案 4 (参数校验) | 执行前校验必填参数和类型 |
| P3: Agent 知识缺少排查指引 | 方案 5 (知识注入) | 提供执行失败排查指南 |

---

## 六、额外发现

### 6.1 discover 匹配算法过于简单

当前 `discover` 的匹配策略（[capability-registry.ts](file:///d:/project/kikoai_plus/electron/capability-registry.ts) L102-183）仅做简单的 `includes` 匹配：

```typescript
// L131: cap.id.toLowerCase().includes(lowerQuery)
// L135: cap.name.toLowerCase().includes(lowerQuery)
```

这导致：
- 用户说"查天气"匹配不到"天气查询"（"查天气" 不包含在 "天气查询" 中）
- 用户说"翻译英文"匹配不到"翻译"（"翻译英文" 不包含在 "翻译" 中）

**建议**: 后续可考虑增加反向匹配（query 包含 tag/name/描述）或基于 embedding 的语义匹配。

### 6.2 HTTP 执行器的重试策略不够智能

当前重试策略（[capability-executor-http.ts](file:///d:/project/kikoai_plus/electron/capability-executor-http.ts) L80）对所有错误统一重试，包括：
- 4xx 错误不应重试（客户端错误，重试不会改变结果）
- 仅 5xx 错误和网络错误才应重试

**建议**: 4xx 错误跳过重试，仅对 5xx 和网络错误进行重试。

### 6.3 前端 agentHandler 与主进程 agentTool 存在双份格式化

渲染进程 `src/tools/capability-center/index.ts` 中的 `agentHandlers` 对 discover/execute 结果做了格式化，而主进程 `electron/extension-tools/capability-agent-tools.ts` 也做了格式化。由于实际调用链走的是主进程，渲染进程侧的 agentHandlers 中的格式化代码实际不会被执行（dead code），但两份代码的存在可能导致维护时的不一致。

**建议**: 清理渲染进程侧 agentHandlers 中与主进程重复的格式化逻辑。
