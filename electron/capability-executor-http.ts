/**
 * HTTP 执行器 - 负责执行 HTTP 类型的能力
 *
 * 核心功能：
 * - 模板插值：将 {{变量名}} 替换为实际参数值
 * - 执行前预校验：检测未替换的占位符，区分认证占位符和业务参数
 * - 认证注入：支持 bearer / basic / api_key 三种认证方式
 * - 请求执行：基于 Node.js fetch 发送 HTTP 请求
 * - 重试机制：失败时按配置重试（仅对 5xx 和网络错误重试）
 * - 超时控制：使用 AbortController 实现请求超时
 * - 错误诊断增强：返回详细的请求信息便于排查
 */

import type { HttpExecutorConfig, ExecuteResult } from './capability-types';

/** 认证相关占位符的常见关键词 */
const AUTH_PLACEHOLDER_KEYWORDS = ['API_KEY', 'TOKEN', 'PASSWORD', 'SECRET', 'KEY', 'AUTH'];

/**
 * 检测变量名是否为认证占位符（通过关键词匹配）
 * ★ 导出供 capability_create 注册时校验复用（区分业务参数与认证占位符）
 */
export function isAuthPlaceholder(varName: string): boolean {
  const upperVarName = varName.toUpperCase();
  return AUTH_PLACEHOLDER_KEYWORDS.some(kw => upperVarName.includes(kw));
}

/**
 * 从执行器配置中收集所有 {{变量名}} 模板变量
 * 返回变量名数组，排除嵌套属性路径中的子属性（只取顶层变量名）
 * ★ 导出供 capability_create 注册时校验复用（检测 required 缺失 / 未声明变量）
 */
export function collectTemplateVariables(config: HttpExecutorConfig): string[] {
  const vars = new Set<string>();
  const pattern = /\{\{(\w+(?:\.\w+)*)\}\}/g;

  const scan = (str: string) => {
    if (!str) return;
    let match;
    while ((match = pattern.exec(str)) !== null) {
      // 只取顶层变量名（如 user.name → user）
      const varName = match[1].split('.')[0];
      vars.add(varName);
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

  // 扫描 auth 配置中的占位符
  if (config.auth) {
    if (config.auth.token) scan(config.auth.token);
    if (config.auth.password) scan(config.auth.password);
    if (config.auth.username) scan(config.auth.username);
  }

  return Array.from(vars);
}

/**
 * ★ 检测字段值中是否引用了任何未提供的可选参数
 *
 * 用于 queryParams / headers 阶段判断该字段是否应该被跳过。
 * 例如 value="{{color}}" 且 color 在 optionalVarsNotProvided 中 → 返回 true
 *
 * @param value 字段值（可能含 {{var}} 占位符）
 * @param optionalVarsNotProvided 未提供的可选参数列表
 * @returns true 表示该字段应被跳过（不发请求中）
 */
function shouldSkipField(value: string, optionalVarsNotProvided: string[]): boolean {
  if (!value || optionalVarsNotProvided.length === 0) return false;
  // 提取该字段值中所有模板变量
  const pattern = /\{\{(\w+(?:\.\w+)*)\}\}/g;
  let match;
  while ((match = pattern.exec(value)) !== null) {
    const varName = match[1].split('.')[0];
    // 若该字段引用了任何未提供的可选参数，则跳过整个字段
    if (optionalVarsNotProvided.includes(varName)) {
      return true;
    }
  }
  return false;
}

/**
 * ★ 从 JSON body 字符串中移除包含未提供可选参数的字段
 *
 * 适用于 body 为 JSON 对象的场景，如 "{\\"query\\": \\"{{query}}\\", \\"color\\": \\"{{color}}\\"}"
 * 若 color 未提供，则移除 color 字段，返回 "{\\"query\\": \\"{{query}}\\"}"
 *
 * 非对象 JSON（数组/字符串/数字）或解析失败时，原样返回。
 *
 * @param bodyStr 原始 body 字符串
 * @param optionalVarsNotProvided 未提供的可选参数列表
 * @returns 处理后的 body 字符串；若应为空对象则返回 "{}"；解析失败返回原值
 */
function removeOptionalFieldsFromJsonBody(
  bodyStr: string,
  optionalVarsNotProvided: string[]
): string | null {
  if (!bodyStr) return null;
  if (optionalVarsNotProvided.length === 0) return bodyStr;

  try {
    const parsed = JSON.parse(bodyStr);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      // 非 plain object，无法按字段移除，原样返回
      return bodyStr;
    }

    const result: Record<string, any> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === 'string' && shouldSkipField(value, optionalVarsNotProvided)) {
        // 该字段引用了未提供的可选参数，跳过
        continue;
      }
      result[key] = value;
    }

    return JSON.stringify(result);
  } catch {
    // JSON 解析失败（可能是 form-urlencoded 等格式），原样返回
    return bodyStr;
  }
}

/**
 * 将模板字符串中的 {{key}} 占位符替换为 args 中对应的值
 * 支持嵌套属性访问，如 {{user.name}}
 */
function interpolateTemplate(template: string, args: Record<string, any>): string {
  return template.replace(/\{\{(\w+(?:\.\w+)*)\}\}/g, (_match, keyPath: string) => {
    const keys = keyPath.split('.');
    let value: any = args;
    for (const k of keys) {
      if (value && typeof value === 'object' && k in value) {
        value = value[k];
      } else {
        return `{{${keyPath}}}`; // 未找到对应值时保留原占位符
      }
    }
    return String(value);
  });
}

/**
 * 检测插值后的字符串中是否仍有未替换的占位符
 * 返回未替换的变量名列表
 */
function detectUnreplacedPlaceholders(str: string): string[] {
  const pattern = /\{\{(\w+(?:\.\w+)*)\}\}/g;
  const unreplaced: string[] = [];
  let match;
  while ((match = pattern.exec(str)) !== null) {
    unreplaced.push(match[1].split('.')[0]);
  }
  return unreplaced;
}

/**
 * 构建带认证信息的请求头
 *
 * 注意：此函数为独立工具函数，executeHttpCapability 内部为支持插值采用了内联实现。
 */
function buildAuthHeaders(config: HttpExecutorConfig): Record<string, string> {
  const headers: Record<string, string> = { ...(config.headers || {}) };

  if (!config.auth) return headers;

  switch (config.auth.type) {
    case 'bearer':
      if (config.auth.token) {
        headers['Authorization'] = `Bearer ${config.auth.token}`;
      }
      break;
    case 'basic':
      if (config.auth.username && config.auth.password) {
        const encoded = Buffer.from(`${config.auth.username}:${config.auth.password}`).toString('base64');
        headers['Authorization'] = `Basic ${encoded}`;
      }
      break;
    case 'api_key':
      if (config.auth.token) {
        const headerName = config.auth.headerName || 'X-API-Key';
        headers[headerName] = config.auth.token;
      }
      break;
  }

  return headers;
}

/**
 * 根据 auth 配置构建认证占位符上下文
 *
 * 用于自动替换 headers / body / url 中的 {{API_KEY}}、{{TOKEN}} 等认证占位符，
 * 避免用户在 headers 中手写占位符后因 args 无对应值而被预校验拦截。
 *
 * 映射规则（仅映射大写、强认证语义的占位符名，避免与业务参数冲突）：
 * - bearer / api_key: {{API_KEY}}、{{TOKEN}} → auth.token
 * - basic: {{USERNAME}} → auth.username、{{PASSWORD}} → auth.password
 */
function buildAuthContext(config: HttpExecutorConfig): Record<string, string> {
  const ctx: Record<string, string> = {};
  if (!config.auth) return ctx;

  switch (config.auth.type) {
    case 'bearer':
      if (config.auth.token) {
        ctx['API_KEY'] = config.auth.token;
        ctx['TOKEN'] = config.auth.token;
      }
      break;
    case 'api_key':
      if (config.auth.token) {
        ctx['API_KEY'] = config.auth.token;
        ctx['TOKEN'] = config.auth.token;
      }
      break;
    case 'basic':
      if (config.auth.username) ctx['USERNAME'] = config.auth.username;
      if (config.auth.password) ctx['PASSWORD'] = config.auth.password;
      break;
  }

  return ctx;
}

/**
 * 执行 HTTP 能力
 *
 * 执行流程：
 * 1. 构建认证上下文：将 auth 配置映射为 {{API_KEY}} 等占位符的可用值
 * 2. 预校验：检查 args + authContext 是否提供了所有模板变量
 * 3. 区分认证占位符和业务参数，给出针对性错误提示
 * 4. 模板插值并构建请求（auth 自动注入时尊重用户已手动配置的 header）
 * 5. 发送请求并处理响应
 * 6. 仅对 5xx 和网络错误重试，4xx 错误不重试
 *
 * ★ 可选参数支持：
 *   - 通过 requiredVars 参数传入必填参数列表（来自 inputSchema.required）
 *   - 预校验仅检查必填参数是否提供
 *   - 插值阶段：未提供的可选参数从 queryParams / body / headers 中移除对应字段
 *
 * @param config HTTP 执行器配置
 * @param args 能力输入参数
 * @param requiredVars 必填参数列表（来自 inputSchema.required）：
 *   - undefined → 所有模板变量视为必填（保守兼容：未声明 required 的旧能力，缺失时报清晰错误而非静默发不完整请求）
 *   - 数组（含空数组）→ 严格按声明执行，空数组表示全部可选
 * @returns 执行结果
 */
export async function executeHttpCapability(
  config: HttpExecutorConfig,
  args: Record<string, any>,
  requiredVars?: string[]
): Promise<ExecuteResult> {
  const maxRetries = config.retries || 0;
  const timeout = config.timeout || 10000;

  // ========== Step 0: 构建认证上下文 ==========
  // 将 auth 配置中的值映射为常见认证占位符（API_KEY/TOKEN/USERNAME/PASSWORD），
  // 用于自动替换 headers/body/url 中手写的 {{API_KEY}} 等占位符。
  // 注意：args 优先级高于 authContext，避免业务参数被认证值意外覆盖。
  const authContext = buildAuthContext(config);
  const interpArgs: Record<string, any> = { ...authContext, ...args };

  // ========== Step 1: 执行前预校验 ==========

  // 收集配置中所有模板变量
  const allVars = collectTemplateVariables(config);

  // ★ 必填参数列表（语义修复）：
  //   - requiredVars 为 undefined（inputSchema 未声明 required）→ 保守视为全部必填，
  //     兼容旧能力，避免静默发出缺参请求
  //   - requiredVars 为数组（含空数组）→ 严格按声明执行，空数组 = 全部可选
  //   修复点：旧实现 `requiredVars.length > 0 ? requiredVars : allVars` 会把
  //   显式声明的 `required: []`（全可选）也 fallback 成全必填，导致可选参数无法表达
  const requiredList = requiredVars ?? allVars;

  // ★ 检查提供的值是否有效（非 undefined/null/空字符串）
  const isValueProvided = (v: string): boolean =>
    v in interpArgs && interpArgs[v] !== undefined && interpArgs[v] !== null && interpArgs[v] !== '';

  // 仅检查必填参数是否缺失
  const missingRequired = requiredList.filter(v => !isValueProvided(v));

  if (missingRequired.length > 0) {
    // 区分认证占位符和业务参数
    const authMissing = missingRequired.filter(v => isAuthPlaceholder(v));
    const businessMissing = missingRequired.filter(v => !authMissing.includes(v));

    // 业务参数缺失 → 立即返回清晰的错误
    if (businessMissing.length > 0) {
      return {
        success: false,
        error: `缺少必填参数: ${businessMissing.join(', ')}。\n` +
               `当前传入的参数: ${Object.keys(args).length > 0 ? Object.keys(args).join(', ') : '无'}。\n` +
               `请检查参数名是否与 inputSchema.required 中的 key 完全一致（注意使用英文 ID，不是中文描述）。`,
      };
    }

    // 认证占位符未替换 → 明确提示认证问题
    if (authMissing.length > 0) {
      return {
        success: false,
        error: `认证信息未配置: ${authMissing.join(', ')}。\n` +
               `此问题无法通过修改能力配置或调整调用参数解决。\n` +
               `请提醒用户在能力中心页面填写真实的 API Key / Token / Password。\n` +
               `认证占位符（如 {{API_KEY}}、{{TOKEN}}）需要在 UI 中替换为真实值，而不是在 args 中传入。`,
      };
    }
  }

  // ★ 计算未提供的可选参数列表，用于插值阶段移除对应字段
  const optionalVarsNotProvided = allVars.filter(
    v => !requiredList.includes(v) && !isValueProvided(v)
  );

  // ========== Step 2: 构建请求 ==========

  let lastError: string | null = null;
  let lastRequestUrl: string | null = null; // 用于错误诊断

  // 重试循环
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      // 构建请求 URL（插值查询参数，使用 args + authContext 合并源）
      const interpolatedUrl = interpolateTemplate(config.url, interpArgs);
      const url = new URL(interpolatedUrl);
      if (config.queryParams) {
        for (const [key, value] of Object.entries(config.queryParams)) {
          // ★ 可选参数未提供时跳过该 query 字段（不发 {{var}} 字面值）
          if (shouldSkipField(value, optionalVarsNotProvided)) {
            continue;
          }
          url.searchParams.set(key, interpolateTemplate(value, interpArgs));
        }
      }
      lastRequestUrl = url.toString();

      // 构建请求头（对 headers 中的占位符进行插值，含 {{API_KEY}} 等认证占位符）
      const headers: Record<string, string> = { ...(config.headers || {}) };

      // ★ 移除包含未提供可选参数的 header 字段
      const headersToRemove: string[] = [];
      for (const [key, value] of Object.entries(headers)) {
        if (shouldSkipField(value, optionalVarsNotProvided)) {
          headersToRemove.push(key);
          continue;
        }
        // 对 headers 中的值进行插值（authContext 已合并到 interpArgs，可替换 {{API_KEY}} 等）
        headers[key] = interpolateTemplate(value, interpArgs);
      }
      headersToRemove.forEach(k => delete headers[k]);

      // 认证信息自动注入
      // 冲突处理：若用户已在 headers 中手动配置了同名 header（且插值后无残留占位符），
      // 则跳过自动注入，尊重用户的手动配置（例如 "Authorization: Bearer {{API_KEY}}"）。
      if (config.auth) {
        switch (config.auth.type) {
          case 'bearer':
            if (config.auth.token) {
              const interpolatedToken = interpolateTemplate(config.auth.token, interpArgs);
              const existing = headers['Authorization'];
              // 仅当未手动配置或手动配置仍含未替换占位符时才注入
              if (!existing || detectUnreplacedPlaceholders(existing).length > 0) {
                headers['Authorization'] = `Bearer ${interpolatedToken}`;
              }
            }
            break;
          case 'basic':
            if (config.auth.username && config.auth.password) {
              const interpolatedUser = interpolateTemplate(config.auth.username, interpArgs);
              const interpolatedPass = interpolateTemplate(config.auth.password, interpArgs);
              const encoded = Buffer.from(`${interpolatedUser}:${interpolatedPass}`).toString('base64');
              const existing = headers['Authorization'];
              if (!existing || detectUnreplacedPlaceholders(existing).length > 0) {
                headers['Authorization'] = `Basic ${encoded}`;
              }
            }
            break;
          case 'api_key':
            if (config.auth.token) {
              const interpolatedKey = interpolateTemplate(config.auth.token, interpArgs);
              const headerName = config.auth.headerName || 'X-API-Key';
              const existing = headers[headerName];
              // 仅当未手动配置或手动配置仍含未替换占位符时才注入
              if (!existing || detectUnreplacedPlaceholders(existing).length > 0) {
                headers[headerName] = interpolatedKey;
              }
            }
            break;
        }
      }

      // 构建请求体
      let body: string | undefined;
      if (config.body && config.method !== 'GET') {
        // ★ 可选参数未提供时，从 body 中移除对应字段
        const processedBody = removeOptionalFieldsFromJsonBody(config.body, optionalVarsNotProvided);
        if (processedBody !== null) {
          const interpolatedBody = interpolateTemplate(processedBody, interpArgs);
          headers['Content-Type'] = headers['Content-Type'] || 'application/json';
          body = interpolatedBody;
        }
      }

      // ========== Step 3: 发送请求 ==========

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), timeout);

      try {
        const response = await fetch(url.toString(), {
          method: config.method,
          headers,
          body,
          signal: controller.signal,
        });

        clearTimeout(timeoutId);

        // 解析响应
        const contentType = response.headers.get('content-type') || '';
        let data: any;

        if (contentType.includes('application/json')) {
          data = await response.json();
        } else {
          data = await response.text();
        }

        // ========== Step 4: 处理响应 ==========

        if (!response.ok) {
          // 构建详细的错误信息
          const responsePreview = typeof data === 'string'
            ? data.substring(0, 500)
            : JSON.stringify(data).substring(0, 500);

          lastError = `HTTP ${response.status} ${response.statusText}\n` +
                      `请求URL: ${url.toString()}\n` +
                      `响应内容: ${responsePreview}`;

          // ★ 优化重试策略：4xx 错误不重试（客户端错误，重试不会改变结果）
          // 仅对 5xx 错误和网络错误重试
          if (response.status >= 400 && response.status < 500) {
            // 4xx 错误：直接返回，不重试
            return { success: false, error: lastError };
          }

          // 5xx 错误：尝试重试
          if (attempt < maxRetries) continue;
          return { success: false, error: lastError };
        }

        return { success: true, data };
      } finally {
        clearTimeout(timeoutId);
      }
    } catch (err: any) {
      // ========== Step 5: 处理网络错误 ==========

      if (err.name === 'AbortError') {
        lastError = `请求超时（${timeout}ms）\n请求URL: ${lastRequestUrl || '未构建'}`;
      } else {
        lastError = `网络错误: ${err.message}\n请求URL: ${lastRequestUrl || '未构建'}`;
      }

      // 网络错误：尝试重试
      if (attempt < maxRetries) continue;
    }
  }

  return { success: false, error: lastError || '执行失败' };
}
