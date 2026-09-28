<script setup lang="ts">
/**
 * 能力编辑器 - 创建/编辑能力的模态框
 *
 * 包含：
 * - 基础信息表单（ID、名称、描述、分类、标签等）
 * - 执行器配置（HTTP / Script）
 * - Agent 使用说明
 * - 输入/输出 Schema 编辑
 * - 使用示例编辑
 */

import { ref, computed, watch } from 'vue';
import { useCapabilityStore } from './CapabilityStore';
import { NotificationService } from '../../services/NotificationService';
import { useModalA11y } from '../../composables/useModalA11y';
import type { CapabilityManifest, CapabilityCategory, ExecutorConfig, HttpExecutorConfig } from '../../../electron/capability-types';

const props = defineProps<{
  /** 编辑模式时传入已有能力，新建模式为 null */
  capability: CapabilityManifest | null;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'saved'): void;
}>();

const store = useCapabilityStore();
const isEditing = computed(() => props.capability !== null);

/**
 * U-1: 模态框 a11y 增强（焦点陷阱/Esc/焦点转移/ARIA）
 * 本组件作为模态框由父组件 v-if 挂载/卸载，故用内部 ref 在 setup 末尾翻转触发 watch
 */
const editorVisible = ref(false);
const editorModalRef = ref<HTMLElement | null>(null);
const { modalAttrs: editorModalAttrs } = useModalA11y(editorVisible, editorModalRef, () => emit('close'));
// 父组件挂载本组件即代表模态框可见，立即翻转 ref 以触发 watch（焦点转移等）
editorVisible.value = true;

// ========== 表单数据 ==========

const formId = ref('');
const formVersion = ref('1.0.0');
const formName = ref('');
const formDescription = ref('');
const formCategory = ref<CapabilityCategory>('external');
const formTags = ref('');
const formKeywords = ref('');  // ★ 新增：keywords 同义词/近义词（逗号分隔）
const formEnabled = ref(true);
const formAgentUsage = ref('');
const formExecutorType = ref<'http'>('http');

// HTTP 执行器配置
const httpConfig = ref<HttpExecutorConfig>({
  type: 'http',
  url: '',
  method: 'GET',
  headers: {},
  queryParams: {},
  body: null,
  auth: null,
  timeout: 10000,
  retries: 0,
});

// HTTP 配置编辑辅助
const httpUrl = ref('');
const httpMethod = ref('GET');
const httpHeaders = ref(''); // JSON 字符串
const httpQueryParams = ref(''); // JSON 字符串
const httpBody = ref('');
const httpAuthType = ref<'none' | 'bearer' | 'basic' | 'api_key'>('none');
const httpAuthToken = ref('');
const httpAuthHeaderName = ref('X-API-Key');
const httpAuthUsername = ref('');
const httpAuthPassword = ref('');
const httpTimeout = ref(10000);
const httpRetries = ref(0);

// 输入 Schema
const formInputSchema = ref(''); // JSON 字符串

// 使用示例
const formExamples = ref(''); // JSON 字符串

// ★ F2: 快速测试连接状态
const quickTesting = ref(false);
const quickTestResult = ref<{ success: boolean; message: string } | null>(null);

/** 初始化表单数据 */
function initForm() {
  if (props.capability) {
    const cap = props.capability;
    formId.value = cap.id;
    formVersion.value = cap.version;
    formName.value = cap.name;
    formDescription.value = cap.description;
    formCategory.value = cap.category;
    formTags.value = cap.tags.join(', ');
    formKeywords.value = (cap.keywords || []).join(', ');  // ★ 新增：回填 keywords
    formEnabled.value = cap.enabled;
    formAgentUsage.value = cap.agentUsage;
    formExecutorType.value = cap.executor.type;

    if (cap.executor.type === 'http') {
      const cfg = cap.executor as HttpExecutorConfig;
      httpUrl.value = cfg.url;
      httpMethod.value = cfg.method;
      httpHeaders.value = cfg.headers ? JSON.stringify(cfg.headers, null, 2) : '';
      httpQueryParams.value = cfg.queryParams ? JSON.stringify(cfg.queryParams, null, 2) : '';
      httpBody.value = cfg.body || '';
      httpTimeout.value = cfg.timeout || 10000;
      httpRetries.value = cfg.retries || 0;

      if (cfg.auth) {
        httpAuthType.value = cfg.auth.type;
        httpAuthToken.value = cfg.auth.token || '';
        httpAuthHeaderName.value = cfg.auth.headerName || 'X-API-Key';
        httpAuthUsername.value = cfg.auth.username || '';
        httpAuthPassword.value = cfg.auth.password || '';
      }
    }

    formInputSchema.value = JSON.stringify(cap.inputSchema, null, 2);
    formExamples.value = cap.examples ? JSON.stringify(cap.examples, null, 2) : '';
  } else {
    // 新建默认值
    formId.value = '';
    formVersion.value = '1.0.0';
    formName.value = '';
    formDescription.value = '';
    formCategory.value = 'external';
    formTags.value = '';
    formEnabled.value = true;
    formAgentUsage.value = '';
    formExecutorType.value = 'http';
    httpUrl.value = '';
    httpMethod.value = 'GET';
    httpHeaders.value = '';
    httpQueryParams.value = '';
    httpBody.value = '';
    httpAuthType.value = 'none';
    httpAuthToken.value = '';
    httpTimeout.value = 10000;
    httpRetries.value = 0;
    formInputSchema.value = JSON.stringify({
      type: 'object',
      properties: {},
      required: [],
    }, null, 2);
    formExamples.value = '';
  }
}

initForm();

/** 解析 JSON 字符串，失败返回 null */
function parseJson(str: string): any | null {
  if (!str.trim()) return null;
  try {
    return JSON.parse(str);
  } catch {
    return null;
  }
}

/** 构建执行器配置 */
function buildExecutorConfig(): ExecutorConfig {
  const auth = httpAuthType.value === 'none' ? null : {
    type: httpAuthType.value as 'bearer' | 'basic' | 'api_key',
    token: httpAuthType.value === 'bearer' || httpAuthType.value === 'api_key' ? httpAuthToken.value : undefined,
    headerName: httpAuthType.value === 'api_key' ? httpAuthHeaderName.value : undefined,
    username: httpAuthType.value === 'basic' ? httpAuthUsername.value : undefined,
    password: httpAuthType.value === 'basic' ? httpAuthPassword.value : undefined,
  };

  return {
    type: 'http',
    url: httpUrl.value,
    method: httpMethod.value as HttpExecutorConfig['method'],
    headers: parseJson(httpHeaders.value) || undefined,
    queryParams: parseJson(httpQueryParams.value) || undefined,
    body: httpBody.value || null,
    auth,
    timeout: httpTimeout.value,
    retries: httpRetries.value,
  };
}

/** 构建完整的 CapabilityManifest */
function buildManifest(): CapabilityManifest | null {
  const inputSchema = parseJson(formInputSchema.value);
  if (!inputSchema) {
    NotificationService.error('输入 Schema 格式错误，请检查 JSON 格式', 'capability');
    return null;
  }

  if (!formId.value.trim()) {
    NotificationService.error('能力 ID 不能为空', 'capability');
    return null;
  }

  if (!formName.value.trim()) {
    NotificationService.error('能力名称不能为空', 'capability');
    return null;
  }

  if (formExecutorType.value === 'http' && !httpUrl.value.trim()) {
    NotificationService.error('HTTP URL 不能为空', 'capability');
    return null;
  }

  const tags = formTags.value
    .split(',')
    .map(t => t.trim())
    .filter(t => t.length > 0);

  // ★ 新增：解析 keywords（同义词/近义词，逗号分隔）
  const keywords = formKeywords.value
    .split(',')
    .map(k => k.trim())
    .filter(k => k.length > 0);

  const examples = parseJson(formExamples.value) || undefined;

  return {
    id: formId.value.trim(),
    version: formVersion.value.trim() || '1.0.0',
    name: formName.value.trim(),
    description: formDescription.value.trim(),
    category: formCategory.value,
    tags,
    keywords: keywords.length > 0 ? keywords : undefined,  // ★ 新增：空数组时传 undefined 减少存储
    enabled: formEnabled.value,
    isPremium: false,
    permissions: [],
    executor: buildExecutorConfig(),
    agentUsage: formAgentUsage.value.trim(),
    inputSchema,
    examples,
  };
}

/**
 * 校验 manifest 质量（E3）
 *
 * 检查项（warning 级别，仅提示不阻塞保存）：
 * - agentUsage 长度（建议 ≥ 20 字，详细描述什么场景下应使用此能力）
 * - examples 配置（建议至少 1 个使用示例）
 * - 必填参数的 description 是否填写
 * - 认证占位符检测（如 token 仍是 {{API_KEY}}，提示用户填写真实值）
 *
 * @returns issues 质量问题清单
 */
function validateManifest(manifest: CapabilityManifest): string[] {
  const issues: string[] = [];

  // 1. agentUsage 长度检查
  if (manifest.agentUsage.length < 20) {
    issues.push('Agent 使用说明过短，建议至少 20 字详细描述使用场景');
  }

  // 2. examples 检查
  if (!manifest.examples || manifest.examples.length === 0) {
    issues.push('未配置使用示例，Agent 调用时可能参数构建困难');
  }

  // 3. 必填参数的 description 检查
  if (manifest.inputSchema?.properties && manifest.inputSchema.required) {
    for (const key of manifest.inputSchema.required) {
      const prop = manifest.inputSchema.properties[key] as any;
      if (!prop?.description) {
        issues.push(`必填参数 "${key}" 缺少 description，Agent 无法理解参数含义`);
      }
    }
  }

  // 4. 认证占位符检测（仅 HTTP 执行器）
  if (manifest.executor.type === 'http' && manifest.executor.auth) {
    const auth = manifest.executor.auth;
    const placeholderPattern = /\{\{(\w+)\}\}/;
    switch (auth.type) {
      case 'bearer':
      case 'api_key':
        if (auth.token && placeholderPattern.test(auth.token)) {
          issues.push(`认证 token 仍是占位符 ${auth.token}，注册后需在能力中心填写真实 API Key`);
        }
        break;
      case 'basic':
        if (auth.username && placeholderPattern.test(auth.username)) {
          issues.push('认证 username 仍是占位符，需填写真实值');
        }
        if (auth.password && placeholderPattern.test(auth.password)) {
          issues.push('认证 password 仍是占位符，需填写真实值');
        }
        break;
    }
  }

  return issues;
}

/**
 * ★ F2: 快速测试连接
 *
 * 在保存前/后对当前编辑的能力发起一次测试请求，让用户在编辑器内即可发现配置问题。
 * - 编辑模式：直接用能力 ID 调用 testExecute
 * - 新建模式：先创建临时能力 → 测试 → 失败时回滚（避免污染数据）
 *   简化方案：新建模式下要求用户先保存再测试，按钮置灰提示
 *
 * 参数构建优先级：
 * 1. 从 examples[0].args 提取
 * 2. 从 inputSchema.properties 必填参数生成类型默认值
 * 3. 空对象 {}
 */
async function handleQuickTest() {
  // 仅编辑模式可用（新建模式需先保存）
  if (!isEditing.value || !props.capability) {
    NotificationService.info('请先保存能力后再测试连接', 'capability');
    return;
  }

  const manifest = buildManifest();
  if (!manifest) return;

  // 构建测试参数
  let testArgs: Record<string, any> = {};

  // 1. 优先从 examples 提取
  if (manifest.examples && manifest.examples.length > 0) {
    testArgs = { ...manifest.examples[0].args };
  } else if (manifest.inputSchema?.properties) {
    // 2. 从 inputSchema 必填参数生成类型默认值
    const required = manifest.inputSchema.required || [];
    for (const key of required) {
      const prop = manifest.inputSchema.properties[key] as any;
      if (!prop) continue;
      // 优先用 example 字段
      if (prop.example !== undefined) {
        testArgs[key] = prop.example;
      } else if (prop.default !== undefined) {
        testArgs[key] = prop.default;
      } else {
        // 按类型生成默认值
        switch (prop.type) {
          case 'string': testArgs[key] = 'test'; break;
          case 'number': testArgs[key] = 0; break;
          case 'boolean': testArgs[key] = true; break;
        }
      }
    }
  }

  quickTesting.value = true;
  quickTestResult.value = null;

  try {
    // 直接调用 IPC，避免与 store 的 testPanel 流程耦合
    const result = await window.electron.capability.testExecute(props.capability.id, testArgs);
    if (result.success) {
      quickTestResult.value = {
        success: true,
        message: '连接测试成功，能力可正常执行',
      };
      NotificationService.success('连接测试成功', 'capability');
    } else {
      quickTestResult.value = {
        success: false,
        message: result.error || '连接测试失败',
      };
      NotificationService.error(`连接测试失败: ${result.error}`, 'capability');
    }
  } catch (err: any) {
    quickTestResult.value = {
      success: false,
      message: err.message,
    };
    NotificationService.error(`测试异常: ${err.message}`, 'capability');
  } finally {
    quickTesting.value = false;
  }
}

/** 保存能力 */
async function handleSave() {
  const manifest = buildManifest();
  if (!manifest) return;

  // ★ E3: 质量校验（warning 级别，仅提示不阻塞保存）
  const issues = validateManifest(manifest);
  if (issues.length > 0) {
    // 用 warning 级别提示，但不阻塞保存流程
    const message = `检测到 ${issues.length} 项配置建议：\n  • ${issues.join('\n  • ')}`;
    NotificationService.warning(message, 'capability');
  }

  let result: { success: boolean; error?: string };

  if (isEditing.value) {
    result = await store.updateCapability(props.capability!.id, manifest);
  } else {
    result = await store.createCapability(manifest);
  }

  if (result.success) {
    NotificationService.success(isEditing.value ? '能力已更新' : '能力已创建', 'capability');
    emit('saved');
    emit('close');
  } else {
    NotificationService.error(result.error || '保存失败', 'capability');
  }
}
</script>

<template>
  <Teleport to="body">
    <div class="modal-overlay" @click.self="emit('close')">
      <div class="editor-card" ref="editorModalRef" v-bind="editorModalAttrs">
        <div class="modal-header">
          <h3>{{ isEditing ? '编辑能力' : '注册新能力' }}</h3>
          <button class="modal-close" @click="emit('close')">✕</button>
        </div>

        <div class="editor-body">
          <!-- 基础信息 -->
          <section class="form-section">
            <h4 class="section-title">基础信息</h4>

            <div class="form-row">
              <div class="form-field flex-1">
                <label>能力 ID</label>
                <input
                  v-model="formId"
                  type="text"
                  placeholder="如 weather、translate"
                  class="form-input"
                  :disabled="isEditing"
                />
              </div>
              <div class="form-field" style="width: 120px;">
                <label>版本</label>
                <input v-model="formVersion" type="text" placeholder="1.0.0" class="form-input" />
              </div>
            </div>

            <div class="form-field">
              <label>名称</label>
              <input v-model="formName" type="text" placeholder="如 天气查询" class="form-input" />
            </div>

            <div class="form-field">
              <label>描述</label>
              <textarea
                v-model="formDescription"
                placeholder="描述此能力的功能..."
                class="form-textarea"
                rows="2"
              ></textarea>
            </div>

            <div class="form-row">
              <div class="form-field flex-1">
                <label>分类</label>
                <select v-model="formCategory" class="form-input">
                  <option value="information">信息查询</option>
                  <option value="content">内容处理</option>
                  <option value="system">系统操作</option>
                  <option value="external">外部服务</option>
                </select>
              </div>
              <div class="form-field flex-1">
                <label>标签（逗号分隔）</label>
                <input v-model="formTags" type="text" placeholder="weather, forecast" class="form-input" />
              </div>
            </div>

            <!-- ★ 新增：keywords 同义词/近义词输入框（E1） -->
            <div class="form-field">
              <label>
                关键词/同义词（逗号分隔，可选）
                <span class="field-hint">用于增强 Agent 发现能力，权重高于标签。建议填同义词、近义词、用户常用查询词</span>
              </label>
              <input
                v-model="formKeywords"
                type="text"
                placeholder="如：天气 → weather, 气温, 温度, 今天天气怎么样"
                class="form-input"
              />
            </div>

            <div class="form-field">
              <label>Agent 使用说明</label>
              <textarea
                v-model="formAgentUsage"
                placeholder="描述 Agent 在什么场景下应使用此能力..."
                class="form-textarea"
                rows="2"
              ></textarea>
            </div>
          </section>

          <!-- 执行器配置 -->
          <section class="form-section">
            <h4 class="section-title">执行器配置</h4>

            <div class="form-field">
              <label>执行器类型</label>
              <select v-model="formExecutorType" class="form-input" style="width: 160px;">
                <option value="http">HTTP API</option>
              </select>
            </div>

            <!-- HTTP 配置 -->
            <template v-if="formExecutorType === 'http'">
              <div class="form-row">
                <div class="form-field" style="width: 120px;">
                  <label>方法</label>
                  <select v-model="httpMethod" class="form-input">
                    <option value="GET">GET</option>
                    <option value="POST">POST</option>
                    <option value="PUT">PUT</option>
                    <option value="DELETE">DELETE</option>
                    <option value="PATCH">PATCH</option>
                  </select>
                </div>
                <div class="form-field flex-1">
                  <label>URL（支持 <span v-pre>{{ 变量 }}</span> 插值）</label>
                  <input v-model="httpUrl" type="text" placeholder="https://api.example.com/v1/data" class="form-input" />
                </div>
              </div>

              <div class="form-field">
                <label>查询参数（JSON，支持 <span v-pre>{{ 变量 }}</span> 插值）</label>
                <textarea
                  v-model="httpQueryParams"
                  placeholder='{"city": "{{city}}", "lang": "zh"}'
                  class="form-textarea code"
                  rows="2"
                ></textarea>
              </div>

              <div class="form-field">
                <label>请求头（JSON）</label>
                <textarea
                  v-model="httpHeaders"
                  placeholder='{"Content-Type": "application/json"}'
                  class="form-textarea code"
                  rows="2"
                ></textarea>
              </div>

              <div class="form-field" v-if="httpMethod !== 'GET'">
                <label>请求体（支持 <span v-pre>{{ 变量 }}</span> 插值）</label>
                <textarea
                  v-model="httpBody"
                  placeholder='{"text": "{{text}}"}'
                  class="form-textarea code"
                  rows="3"
                ></textarea>
              </div>

              <!-- 认证配置 -->
              <div class="form-field">
                <label>认证方式</label>
                <select v-model="httpAuthType" class="form-input" style="width: 160px;">
                  <option value="none">无认证</option>
                  <option value="bearer">Bearer Token</option>
                  <option value="basic">Basic Auth</option>
                  <option value="api_key">API Key</option>
                </select>
              </div>

              <div v-if="httpAuthType === 'bearer'" class="form-field">
                <label>Token</label>
                <input v-model="httpAuthToken" type="password" placeholder="Bearer Token" class="form-input" />
              </div>

              <div v-if="httpAuthType === 'basic'" class="form-row">
                <div class="form-field flex-1">
                  <label>用户名</label>
                  <input v-model="httpAuthUsername" type="text" placeholder="Username" class="form-input" />
                </div>
                <div class="form-field flex-1">
                  <label>密码</label>
                  <input v-model="httpAuthPassword" type="password" placeholder="Password" class="form-input" />
                </div>
              </div>

              <div v-if="httpAuthType === 'api_key'" class="form-row">
                <div class="form-field flex-1">
                  <label>Header 名称</label>
                  <input v-model="httpAuthHeaderName" type="text" placeholder="X-API-Key" class="form-input" />
                </div>
                <div class="form-field flex-1">
                  <label>Key 值</label>
                  <input v-model="httpAuthToken" type="password" placeholder="API Key" class="form-input" />
                </div>
              </div>

              <div class="form-row">
                <div class="form-field" style="width: 140px;">
                  <label>超时（ms）</label>
                  <input v-model.number="httpTimeout" type="number" placeholder="10000" class="form-input" />
                </div>
                <div class="form-field" style="width: 140px;">
                  <label>重试次数</label>
                  <input v-model.number="httpRetries" type="number" placeholder="0" class="form-input" />
                </div>
              </div>
            </template>
          </section>

          <!-- 输入 Schema -->
          <section class="form-section">
            <h4 class="section-title">输入参数 Schema</h4>

            <!-- ★ 新增：inputSchema 填写指引（E2） -->
            <div class="schema-guide">
              <details>
                <summary>📖 参数填写指引（必填/可选决定执行行为，请认真配置）</summary>
                <div class="guide-content">
                  <p><strong>★ required 字段是执行器判断必填/可选的唯一依据：</strong></p>
                  <ul>
                    <li>列入 <code>required</code> 的参数：缺失时执行器报错"缺少必填参数: xxx"</li>
                    <li>未列入 <code>required</code> 的参数：视为可选，用户未提供时<strong>自动从请求中移除该字段</strong>（不会发送 <code v-pre>{{var}}</code> 字面值给 API）</li>
                  </ul>
                  <p>每个 property 支持以下字段：</p>
                  <ul>
                    <li><code>type</code>：数据类型（string / number / boolean / array / object）</li>
                    <li><code>description</code>：参数说明（<strong>必填</strong>，Agent 据此判断参数含义）</li>
                    <li><code>enum</code>：可选值枚举，如 <code>["celsius", "fahrenheit"]</code></li>
                    <li><code>format</code>：格式提示，如 <code>date</code> / <code>date-time</code> / <code>email</code> / <code>uuid</code></li>
                    <li><code>example</code>：该参数的示例值</li>
                    <li><code>default</code>：默认值（可选参数建议填写）</li>
                    <li><code>unit</code>：单位说明（自定义扩展，如 <code>"celsius"</code> / <code>"kg"</code>）</li>
                  </ul>
                  <p><strong>完整示例（多参数，仅 query 必填，其他可选）</strong>：</p>
                  <pre>{
  "type": "object",
  "properties": {
    "query": {
      "type": "string",
      "description": "搜索关键词（必填）",
      "example": "cat"
    },
    "color": {
      "type": "string",
      "description": "颜色过滤（可选）",
      "enum": ["red", "green", "blue"]
    },
    "page": {
      "type": "number",
      "description": "页码（可选）",
      "default": 1
    }
  },
  "required": ["query"]
}</pre>
                  <p><strong>★ 模板插值规则</strong>：queryParams / body / headers 中可使用 <code v-pre>{{变量名}}</code> 引用 properties 中的参数。必填/可选都可引用，未提供的可选参数执行器会自动从请求中移除对应字段。</p>
                </div>
              </details>
            </div>

            <div class="form-field">
              <textarea
                v-model="formInputSchema"
                class="form-textarea code"
                rows="6"
                placeholder='{"type": "object", "properties": {...}, "required": [...]}'
              ></textarea>
            </div>
          </section>

          <!-- 使用示例 -->
          <section class="form-section">
            <h4 class="section-title">使用示例（可选）</h4>
            <div class="form-field">
              <textarea
                v-model="formExamples"
                class="form-textarea code"
                rows="4"
                placeholder='[{"user": "北京天气", "args": {"city": "北京"}}]'
              ></textarea>
            </div>
          </section>
        </div>

        <div class="modal-actions">
          <!-- ★ F2: 快速测试连接按钮 -->
          <button
            class="btn-test"
            :disabled="quickTesting || !isEditing"
            :title="!isEditing ? '请先保存能力后再测试' : '使用默认参数测试连接'"
            @click="handleQuickTest"
          >
            {{ quickTesting ? '测试中...' : '⚡ 测试连接' }}
          </button>
          <button class="btn-cancel" @click="emit('close')">取消</button>
          <button class="btn-save" @click="handleSave">{{ isEditing ? '保存' : '创建' }}</button>
        </div>

        <!-- ★ F2: 测试结果显示 -->
        <div v-if="quickTestResult" class="quick-test-result" :class="quickTestResult.success ? 'test-success' : 'test-fail'">
          <strong>{{ quickTestResult.success ? '✓ 测试成功' : '✗ 测试失败' }}</strong>
          <span>{{ quickTestResult.message }}</span>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
/* ========== 模态框 ========== */
.modal-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.45);
  backdrop-filter: blur(10px);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: var(--z-sticky);
  animation: fadeIn 0.2s ease;
}

@keyframes fadeIn {
  from { opacity: 0; }
  to { opacity: 1; }
}

.editor-card {
  width: 640px;
  max-width: 92vw;
  max-height: 85vh;
  background: var(--modal-bg);
  border: 1px solid var(--line);
  border-radius: var(--radius-2xl);
  padding: 24px;
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.35);
  animation: slideUp 0.25s ease;
  display: flex;
  flex-direction: column;
}

:root[data-theme="light"] .editor-card {
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.1);
}

@keyframes slideUp {
  from { opacity: 0; transform: translateY(16px); }
  to { opacity: 1; transform: translateY(0); }
}

.modal-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 20px;
  flex-shrink: 0;
}

.modal-header h3 {
  font-size: var(--fs-lg);
  font-weight: 500;
  color: var(--text);
}

.modal-close {
  width: 34px;
  height: 34px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--line);
  background: var(--chip-bg);
  color: var(--muted);
  font-size: var(--fs-md);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all 0.2s ease;
}

.modal-close:hover {
  background: var(--hover-bg);
  color: var(--text);
}

/* ========== 编辑器主体 ========== */
.editor-body {
  flex: 1;
  overflow-y: auto;
  padding-right: 4px;
}

/* ========== 表单分区 ========== */
.form-section {
  margin-bottom: 20px;
  padding-bottom: 16px;
  border-bottom: 1px solid var(--line);
}

.form-section:last-child {
  border-bottom: none;
}

.section-title {
  font-size: var(--fs-base);
  font-weight: 500;
  color: var(--muted);
  margin-bottom: 14px;
  letter-spacing: 0.3px;
}

/* ========== 表单 ========== */
.form-field {
  margin-bottom: 12px;
}

.form-field label {
  display: block;
  margin-bottom: 6px;
  font-size: var(--fs-sm);
  color: var(--muted);
  letter-spacing: 0.3px;
}

.form-input {
  width: 100%;
  padding: 10px 12px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--input-border);
  background: var(--input-bg);
  color: var(--text);
  font-size: var(--fs-base);
  font-family: inherit;
  outline: none;
  transition: border-color 0.2s ease;
}

.form-input:focus {
  border-color: var(--accent);
}

.form-input::placeholder {
  color: var(--muted);
}

.form-input:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.form-textarea {
  width: 100%;
  padding: 10px 12px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--input-border);
  background: var(--input-bg);
  color: var(--text);
  font-size: var(--fs-base);
  font-family: inherit;
  outline: none;
  resize: vertical;
  line-height: 1.6;
  transition: border-color 0.2s ease;
}

.form-textarea:focus {
  border-color: var(--accent);
}

.form-textarea::placeholder {
  color: var(--muted);
}

.form-textarea.code {
  font-family: 'Consolas', 'Monaco', monospace;
  font-size: var(--fs-sm);
}

/* ★ 新增：keywords 字段提示样式（E1） */
.field-hint {
  display: block;
  margin-top: 4px;
  font-size: var(--fs-sm);
  color: var(--muted);
  line-height: 1.4;
  font-weight: normal;
}

/* ★ 新增：inputSchema 填写指引样式（E2） */
.schema-guide {
  margin-bottom: 12px;
  padding: 10px 12px;
  background: var(--chip-bg);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  font-size: var(--fs-sm);
}

.schema-guide details summary {
  cursor: pointer;
  color: var(--muted);
  user-select: none;
  font-weight: 500;
}

.schema-guide .guide-content {
  margin-top: 10px;
  color: var(--text);
  line-height: 1.6;
}

.schema-guide .guide-content ul {
  margin: 6px 0;
  padding-left: 20px;
}

.schema-guide .guide-content li {
  margin: 2px 0;
}

.schema-guide .guide-content code {
  background: var(--bg);
  padding: 1px 5px;
  border-radius: var(--radius-xs);
  font-family: 'Consolas', 'Monaco', monospace;
  font-size: var(--fs-sm);
  color: #d63384;
}

.schema-guide .guide-content pre {
  margin-top: 8px;
  padding: 10px;
  background: var(--bg);
  border-radius: var(--radius-md);
  font-family: 'Consolas', 'Monaco', monospace;
  font-size: var(--fs-sm);
  color: var(--text);
  overflow-x: auto;
  white-space: pre;
}

.form-row {
  display: flex;
  gap: 12px;
}

.flex-1 {
  flex: 1;
  min-width: 0;
}

/* ========== 模态框按钮 ========== */
.modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 16px;
  flex-shrink: 0;
}

/* ★ F2: 快速测试按钮 */
.btn-test {
  margin-right: auto;
  height: 38px;
  padding: 0 16px;
  border-radius: var(--radius-lg);
  border: 1px solid rgba(245, 158, 11, 0.4);
  background: rgba(245, 158, 11, 0.1);
  color: var(--warning);
  font-size: var(--fs-base);
  font-family: inherit;
  cursor: pointer;
  transition: all 0.2s ease;
}

.btn-test:hover:not(:disabled) {
  background: rgba(245, 158, 11, 0.2);
  border-color: rgba(245, 158, 11, 0.6);
}

.btn-test:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* ★ F2: 快速测试结果展示 */
.quick-test-result {
  margin-top: 12px;
  padding: 10px 14px;
  border-radius: var(--radius-md);
  font-size: var(--fs-sm);
  line-height: 1.5;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.quick-test-result.test-success {
  background: rgba(34, 197, 94, 0.1);
  border: 1px solid rgba(34, 197, 94, 0.3);
  color: var(--success);
}

.quick-test-result.test-fail {
  background: rgba(239, 68, 68, 0.1);
  border: 1px solid rgba(239, 68, 68, 0.3);
  color: var(--error);
}

.quick-test-result strong {
  font-size: var(--fs-base);
}

.btn-cancel {
  height: 38px;
  padding: 0 18px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--line);
  background: var(--chip-bg);
  color: var(--muted);
  font-size: var(--fs-base);
  font-family: inherit;
  cursor: pointer;
  transition: all 0.2s ease;
}

.btn-cancel:hover {
  background: var(--hover-bg);
  color: var(--text);
}

.btn-save {
  height: 38px;
  padding: 0 20px;
  border-radius: var(--radius-lg);
  border: none;
  background: var(--accent);
  color: var(--bg);
  font-size: var(--fs-base);
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  transition: all 0.2s ease;
}

.btn-save:hover {
  opacity: 0.88;
}
</style>
