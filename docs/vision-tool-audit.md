# 视觉识别工具前后端审计报告

> 审计范围：`electron/extension-tools/vision-agent-tools.ts`、`src/tools/vision/VisionConfigView.vue`、`src/vite-env.d.ts`、`electron/preload.ts`、`electron/db.ts`、`src/style.css`、`docs/design-system.md`
> 审计日期：2026-08-05
> 审计人：KIKO

---

## 一、问题清单总览

| 编号 | 严重级别 | 问题 | 模块 |
| --- | --- | --- | --- |
| P1 | 🔴 高 | 配置无法回显：前端读取 `result.data`，后端返回 `result.config`，字段名不匹配 | 前后端契约 |
| P2 | 🔴 高 | 通义千问预设 `model_id` 为 `qwen3.7-plus`（纯文本模型），不支持 `image_url` 输入，导致 400 错误 | 前端预设 |
| P3 | 🟡 中 | 样式大量硬编码字面量与颜色，违反设计系统第七章 7.1 强约束 | 前端样式 |
| P4 | 🟡 中 | 使用了设计系统中不存在的变量：`--text-tertiary`、`--accent-hover`、`--accent-bg` | 前端样式 |
| P5 | 🟡 中 | `vite-env.d.ts` 类型声明与后端实际返回字段不一致（`data` vs `config` / `reply`） | 类型声明 |
| P6 | 🟢 低 | `detail` 参数为 OpenAI Vision 专有，对通义/智谱模型存在兼容性隐患（不阻塞） | 后端调用 |
| P7 | 🟢 低 | 配置加载失败时无任何提示（字段不匹配导致进入"静默失败"分支） | 前端 UX |
| P8 | 🟢 低 | `detail` 参数使用 `as any` 绕过类型检查，注释与代码逻辑存在偏差 | 后端代码 |

---

## 二、P1 — 配置无法回显（🔴 高优先级）

### 2.1 现象

每次打开「视觉识别」配置页，表单均为初始空值，无法显示数据库中已保存的配置。

### 2.2 根因

**前后端返回字段名不匹配。**

后端 IPC 处理器（[vision-agent-tools.ts#L243-L250](file:///d:/project/kikoai_plus/electron/extension-tools/vision-agent-tools.ts#L243-L250)）返回 `config` 字段：

```ts
ipcMain.handle('vision:get-config', async () => {
  try {
    const config = await getMaskedVisionConfig(db);
    return { success: true, config };   // ← 返回 config
  } catch (err: any) {
    return { success: false, error: err.message };
  }
});
```

前端 [VisionConfigView.vue#L64-L73](file:///d:/project/kikoai_plus/src/tools/vision/VisionConfigView.vue#L64-L73) 却读取 `result.data`：

```ts
const result = await window.electron.vision.getConfig();
if (result.success && result.data) {   // ← result.data 永远为 undefined
  config.value = {
    service_url: result.data.service_url || '',
    ...
  };
}
```

由于 `result.data` 永远为 `undefined`，`if` 条件不成立，`config.value` 保留初始值，配置回显失败但不会抛出任何错误（P7 静默失败的来源）。

### 2.3 类型声明也错了

[vite-env.d.ts#L498](file:///d:/project/kikoai_plus/src/vite-env.d.ts#L498) 声明的返回类型为 `data`：

```ts
getConfig: () => Promise<{ success: boolean; data?: any; error?: string }>;
```

类型声明与前端代码一致，但与后端实际返回不一致。三端字段名应统一。

### 2.4 修复建议

统一采用 `config` 字段名（与后端语义一致）。需同步修改三处：

1. **前端** `VisionConfigView.vue` L65、L67-L72：`result.data` → `result.config`
2. **类型声明** `vite-env.d.ts` L498：`data?: any` → `config?: VisionConfig`
3. **后端**保持不变

同时建议把 `testConnection` 的返回字段也统一（见 P5）。

---

## 三、P2 — 通义千问预设测试连接报错（🔴 高优先级）

### 3.1 现象

选择「通义千问 (DashScope)」预设并测试连接，返回：

```
400 The provided messages input is invalid. The error info is [Unexpected item type in content.].
```

而「智谱 GLM-4.6V」与「OpenAI GPT-4o」预设测试正常。

### 3.2 根因

**预设的 `model_id` 配置错误。** [VisionConfigView.vue#L40-L43](file:///d:/project/kikoai_plus/src/tools/vision/VisionConfigView.vue#L40-L43)：

```ts
{
  label: '通义千问 (DashScope)',
  service_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  model_id: 'qwen3.7-plus',   // ← 纯文本模型，不支持图片输入
},
```

`qwen3.7-plus` 是通义千问的**纯文本对话模型**，其 `content` 字段只接受 `string` 类型，不接受包含 `image_url` 的数组结构。当 OpenAI 兼容端点把 `[{type:'text',...},{type:'image_url',...}]` 数组转发给该模型时，DashScope 校验失败，抛出 "Unexpected item type in content"。

而 `glm-4.6v-flash` 与 `gpt-4o` 都是视觉模型，原生支持 `image_url`，因此正常。

### 3.3 验证依据

阿里云百炼官方文档《OpenAI Vision接口兼容》（更新于 2026-06-25）明确：

> 支持的模型：Qwen-VL、QVQ、Qwen-OCR

调用示例使用的 model 为 `qwen3-vl-plus`，请求体与本工具完全一致：

```python
client.chat.completions.create(
    model="qwen3-vl-plus",
    messages=[{
        "role": "user",
        "content": [
            {"type": "text", "text": "这是什么"},
            {"type": "image_url", "image_url": {"url": "..."}}
        ]
    }],
)
```

即：**请求格式没有问题，问题在模型 ID**。

### 3.4 修复建议

将预设 `model_id` 由 `qwen3.7-plus` 改为通义千问的视觉模型，推荐 `qwen-vl-plus`（成熟稳定，性价比高）或 `qwen3-vl-plus`（最新一代）：

```ts
{
  label: '通义千问 (DashScope)',
  service_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  model_id: 'qwen-vl-plus',   // ← 视觉模型
},
```

可选优化：阿里云现已推荐业务空间专属域名 `https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1`，但旧域名仍可用，本次不强制修改，作为后续优化项。

可选补充：再增加一个「通义千问 OCR」预设（`qwen-vl-ocr` 或 `qwen-ocr-plus`），适合文档/票据识别场景。

---

## 四、P3 — 样式硬编码违反设计系统（🟡 中优先级）

### 4.1 违规清单

参考 [design-system.md](file:///d:/project/kikoai_plus/docs/design-system.md) 第七章 7.1「禁止项」，[VisionConfigView.vue](file:///d:/project/kikoai_plus/src/tools/vision/VisionConfigView.vue) `<style scoped>` 段存在大量违规字面量。下表仅列出主要违规点（行号对应当前文件）：

#### 4.1.1 间距字面量（应替换为 `--space-*`）

| 行号 | 当前代码 | 应改为 |
| --- | --- | --- |
| L249 | `padding: 24px;` | `padding: var(--space-6);` |
| L254 | `margin-bottom: 24px;` | `margin-bottom: var(--space-6);` |
| L258 | `margin: 0 0 8px 0;` | `margin: 0 0 var(--space-2) 0;` |
| L266 | `line-height: 1.5;` | （可豁免，行高非间距令牌） |
| L271 | `padding: 40px;` | `padding: var(--space-10);` |
| L278 | `margin-bottom: 24px;` | `margin-bottom: var(--space-6);` |
| L283 | `margin-bottom: 8px;` | `margin-bottom: var(--space-2);` |
| L292 | `gap: 8px;` | `gap: var(--space-2);` |
| L296 | `padding: 6px 12px;` | `padding: var(--space-2) var(--space-3);`（6px 归并到 8px） |
| L316 | `gap: 16px;` | `gap: var(--space-4);` |
| L322 | `gap: 4px;` | `gap: var(--space-1);` |
| L332 | `padding: 8px 12px;` | `padding: var(--space-2) var(--space-3);` |
| L357 | `gap: 16px;` | `gap: var(--space-4);` |
| L362 | `gap: 4px;` | `gap: var(--space-1);` |
| L373 | `gap: 12px;` | `gap: var(--space-3);` |
| L373 | `margin-bottom: 16px;` | `margin-bottom: var(--space-4);` |
| L377 | `padding: 8px 20px;` | `padding: var(--space-2) var(--space-5);` |
| L413 | `padding: 12px 16px;` | `padding: var(--space-3) var(--space-4);` |
| L415 | `margin-bottom: 16px;` | `margin-bottom: var(--space-4);` |
| L438 | `padding: 10px 16px;` | `padding: var(--space-3) var(--space-4);`（10px 归并到 12px） |
| L438 | `bottom: 24px; right: 24px;` | `bottom: var(--space-6); right: var(--space-6);` |
| L431 | `margin: 4px 0 0 0;` | `margin: var(--space-1) 0 0 0;` |

#### 4.1.2 颜色字面量（应替换为 `--*` 语义色变量）

| 行号 | 当前代码 | 应改为 |
| --- | --- | --- |
| L309 | `rgba(99, 102, 241, 0.08)`（fallback） | 使用 `--accent-glow` 或新增 `--accent-bg` 令牌 |
| L405 | `color: #fff;` | `color: var(--bg);`（按钮文字反色用主背景）或新增专用令牌 |
| L419 | `background: rgba(16, 185, 129, 0.1);` | `background: color-mix(in srgb, var(--success) 12%, transparent);` 或新增 `--success-bg` 令牌 |
| L420 | `border: 1px solid rgba(16, 185, 129, 0.3);` | 同上，建议新增 `--success-border` 令牌 |
| L421 | `color: #065f46;` | `color: var(--success);`（亮色下需用更深色，建议新增 `--success-text` 令牌） |
| L425 | `background: rgba(239, 68, 68, 0.1);` | 同上模式，新增 `--error-bg` |
| L426 | `border: 1px solid rgba(239, 68, 68, 0.3);` | 新增 `--error-border` |
| L427 | `color: #991b1b;` | `color: var(--error);` 或新增 `--error-text` |
| L447 | `color: #fff;` | 同 L405 |
| L451 | `color: #fff;` | 同 L405 |

### 4.2 修复建议

**方案 A（推荐，最小变更）**：将上述字面量直接替换为已有令牌。对于"成功/错误背景色"这类当前缺失的语义令牌，遵循 design-system.md 第八章 8.1 流程，在 `src/style.css` 中新增成对令牌：

```css
/* 暗色主题 :root */
--success-bg: rgba(125, 211, 168, 0.12);
--success-border: rgba(125, 211, 168, 0.3);
--success-text: var(--success);
--error-bg: rgba(232, 120, 120, 0.12);
--error-border: rgba(232, 120, 120, 0.3);
--error-text: var(--error);
--accent-bg: var(--accent-glow);
--accent-hover: color-mix(in srgb, var(--accent) 85%, #000 15%);

/* 亮色主题 :root.light-theme 同步定义 */
```

**方案 B（保守）**：暂不新增令牌，直接用 `color-mix()` 或 `rgba()` 配合现有语义色变量。但 `rgba()` 仍是字面量，会被 Stylelint 拦截，不推荐。

> 注：`1px` 边框宽度（如 `border: 1px solid var(--line)`）属于设计系统 7.2 例外场景 3，可豁免。

---

## 五、P4 — 使用了不存在的变量（🟡 中优先级）

### 5.1 违规清单

| 行号 | 代码 | 问题 |
| --- | --- | --- |
| L352 | `color: var(--text-tertiary);` | `--text-tertiary` 在 `src/style.css` 与 `design-system.md` 中**均无定义**，渲染时被忽略，颜色回退为继承值 |
| L408 | `background: var(--accent-hover);` | `--accent-hover` **不存在**，按钮 hover 时背景丢失（fallback 为 `transparent`） |
| L309 | `var(--accent-bg, rgba(99, 102, 241, 0.08))` | `--accent-bg` 不存在，依赖 fallback 的硬编码 rgba，且 rgba 颜色与主题强调色（暗色 `#d6d0c4` 暖灰）完全不一致（紫色 `#6366f1`），视觉违和 |

### 5.2 修复建议

按 P3 方案 A 新增对应令牌；在令牌落地前，先替换为已有变量：

- `--text-tertiary` → `--muted`
- `--accent-hover` → `--accent`（配合 `filter: brightness(0.9)` 或新增令牌）
- `--accent-bg` fallback → `--accent-glow`

---

## 六、P5 — 类型声明与后端返回字段不一致（🟡 中优先级）

### 6.1 不一致清单

[vite-env.d.ts#L492-L515](file:///d:/project/kikoai_plus/src/vite-env.d.ts#L492-L515) 声明：

| 方法 | 类型声明字段 | 后端实际返回字段 | 前端实际读取字段 |
| --- | --- | --- | --- |
| `getConfig` | `data` | `config` | `data`（错） |
| `saveConfig` | — | `success` | `success`（一致） |
| `testConnection` | `data` | `reply` | `reply`（与声明不符，与后端一致） |

### 6.2 修复建议

统一字段命名（推荐与后端语义对齐）：

```ts
vision: {
  getConfig: () => Promise<{ success: boolean; config?: VisionConfig; error?: string }>;
  saveConfig: (config: VisionConfig) => Promise<{ success: boolean; error?: string }>;
  testConnection: (config: VisionConfig) => Promise<{ success: boolean; reply?: string; error?: string }>;
  // ...
};
```

并把 `VisionConfig` 接口抽到 `vite-env.d.ts` 或共享类型文件，前后端复用，避免字段漂移。

---

## 七、P6 — `detail` 参数兼容性隐患（🟢 低优先级）

### 7.1 现状

[vision-agent-tools.ts#L195-L201](file:///d:/project/kikoai_plus/electron/extension-tools/vision-agent-tools.ts#L195-L201) 始终把 `detail` 字段塞进 `image_url` 对象：

```ts
{
  type: 'image_url',
  image_url: {
    url: `data:${image.mime};base64,${image.base64}`,
    detail: config.detail,
  },
} as any,
```

`detail` 是 OpenAI Vision 专有参数（low/high/auto）。通义千问、智谱等厂商的 OpenAI 兼容端点通常会忽略未知字段，但**部分厂商会校验严格、对未知字段返回 400**。当前通义千问报错虽由 P2 引起，但 `detail` 字段对未来引入严格校验的厂商仍是潜在风险。

### 7.2 修复建议

按厂商差异化处理，或保守地仅在 OpenAI 端点下发送 `detail`：

```ts
const isStrictOpenAI = /api\.openai\.com/.test(config.service_url);
const imageUrl: any = { url: `data:${image.mime};base64,${image.base64}` };
if (isStrictOpenAI) imageUrl.detail = config.detail;
```

或更优雅地：在配置中增加「厂商类型」字段，按厂商构造请求体。本次可暂不处理，作为兼容性 backlog。

---

## 八、P7 — 配置加载失败静默（🟢 低优先级）

### 8.1 现状

P1 修复前，`getConfig` 返回 `{ success: true, config: {...} }`，前端读取 `result.data` 为 `undefined`，`if (result.success && result.data)` 判定为 false，**既不进入回显分支也不进入 catch 分支**，用户看不到任何错误提示，表现为"配置一直是空的"。

### 8.2 修复建议

P1 修复后此问题自动消失。但建议补一道防御：当 `result.success === true` 但 `config` 为空对象时，给出明确提示，便于未来再次出现字段漂移时快速定位。

---

## 九、P8 — 类型绕过注释偏差（🟢 低优先级）

### 9.1 现状

[vision-agent-tools.ts#L186-L188](file:///d:/project/kikoai_plus/electron/extension-tools/vision-agent-tools.ts#L186-L188) 注释：

> OpenAI SDK 4.x 类型定义未将 image_url 纳入 content part 联合类型

实际上 OpenAI SDK 4.x 已通过 `ChatCompletionContentPart.ImageURL` 支持 `image_url`，`as any` 是历史遗留。

### 9.2 修复建议

移除 `as any`，使用 SDK 原生类型：

```ts
import type { ChatCompletionContentPart } from 'openai/resources/chat/completions';

const content: ChatCompletionContentPart[] = [
  { type: 'text', text: question },
  { type: 'image_url', image_url: { url: `...`, detail: config.detail as any } },
];
```

`detail` 字段在 SDK 类型中是 `'auto' | 'low' | 'high'`，可直接断言为该联合类型，避免 `any` 污染。本次可作为代码质量优化项，不阻塞。

---

## 十、建议修复顺序

1. **P1**（前端字段名）→ 配置回显立即恢复，影响面最大
2. **P2**（预设 model_id）→ 通义千问用户立即可用
3. **P5**（类型声明同步）→ 防止未来字段漂移
4. **P3 + P4**（样式令牌化 + 新增缺失令牌）→ 一次性完成样式合规
5. P6 / P7 / P8 → 可作为后续优化批次

---

## 十一、附：本次未发现问题的部分

为避免误判，明确记录以下部分经审查**符合预期**：

- `vision_config` 表结构（[db.ts#L460-L469](file:///d:/project/kikoai_plus/electron/db.ts#L460-L469)）与配置接口字段一一对应 ✅
- `registerVisionHandlers(db)` 在 [main.ts#L329](file:///d:/project/kikoai_plus/electron/main.ts#L329) 已正确注册 ✅
- `visionAgentTools` 在 [main.ts#L355-L357](file:///d:/project/kikoai_plus/electron/main.ts#L355-L357) 已注册到动态工具注册中心 ✅
- API Key 加密存储逻辑（[vision-agent-tools.ts#L106-L137](file:///d:/project/kikoai_plus/electron/extension-tools/vision-agent-tools.ts#L106-L137)）符合项目 AES-256-CBC 约束 ✅
- 脱敏读取与解密读取分离（`getMaskedVisionConfig` vs `getDecryptedVisionConfig`）实现正确 ✅
- `test-connection` 中对脱敏占位符的特殊处理（L266-L270）逻辑正确 ✅
- 图片缓存 `imageCache` 生命周期设计与项目 memory 约束一致 ✅

---

## 十二、参考资料

- [阿里云百炼《OpenAI Vision接口兼容》官方文档](https://help.aliyun.com/zh/model-studio/qwen-vl-compatible-with-openai)
- [kikoai_plus 设计系统](file:///d:/project/kikoai_plus/docs/design-system.md)
- [src/style.css 变量定义](file:///d:/project/kikoai_plus/src/style.css)
