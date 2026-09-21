# 能力中心 — 设计方案与实现差异分析

> 对照文档: `docs/capability-registry-design.md` v2.0
> 分析日期: 2026-06-11

---

## 一、总览

| 维度 | 设计方案 | 当前实现 | 状态 |
|------|---------|---------|------|
| 核心架构 | 能力中心 = Toolbox 扩展工具 | ✅ 已实现 | 完成 |
| 渐进式发现执行 | discover + execute 两函数 | ✅ 已实现 | 完成 |
| HTTP 执行器 | 完整 HTTP 请求能力 | ✅ 已实现 | 完成 |
| Script 执行器 | VM 沙箱执行 JS 脚本 | ❌ 未实现 | 缺失 |
| 能力包导入导出 | `.kiko-capability` 文件 | ❌ 未实现 | 缺失 |
| 能力管理页面 | 卡片列表 + 编辑器 + 测试 | ✅ 已实现 | 完成（有差异） |
| Agent 辅助注册 | capability_create + 规范知识注入 | ✅ 已实现 | 超出设计 |
| 权限系统 | network/filesystem/clipboard/process | ❌ 未实现 | 缺失 |
| 数据库迁移 | capabilities 表含 source 列 | ⚠️ 已修复 | 补丁完成 |

---

## 二、未实现功能

### 2.1 Script 执行器（设计 §2.4 / §6.5）

**设计方案**：
- 基于 `vm2` 的隔离 VM 沙箱执行 JavaScript 脚本
- 脚本必须导出 `execute` 函数
- 支持脚本文件的保存、读取、列出、删除
- 脚本目录：`app.getPath('userData')/capability-scripts/{capabilityId}/`

**当前实现**：
- `ScriptExecutorConfig` 类型已定义（`type: 'script'`, `code: string`），但与设计的 `entry` 字段不同
- `capability-registry.ts` 中 `case 'script'` 返回 `"Script 执行器尚未实现"`
- 无 `ScriptExecutor` 类
- 无脚本文件管理 IPC（`capability:save-script` / `read-script` / `list-scripts`）
- 编辑器中 Script 选项为 `disabled` 状态

**缺失项**：
| 项目 | 说明 |
|------|------|
| ScriptExecutor 类 | VM 沙箱执行器 |
| 脚本文件管理 | save/read/list/delete 脚本 |
| 脚本编辑器 UI | Monaco Editor 代码编辑 |
| 脚本模板 | 新建 Script 能力时的代码模板 |
| IPC 通道 | `capability:save-script` / `read-script` / `list-scripts` |
| Preload 暴露 | `window.electron.capability.saveScript` / `readScript` / `listScripts` |

---

### 2.2 能力包导入导出（设计 §9）

**设计方案**：
- 导出为 `.kiko-capability` JSON 文件，包含 `version` + `manifest` + `scripts`
- 导入时检测 ID 冲突，自动追加时间戳后缀
- 导出时不包含实际 API Key，使用占位符
- Script 类型导入时自动保存脚本文件

**当前实现**：
- 无导入导出 IPC 通道（`capability:import` / `capability:export`）
- 无导入导出 UI 按钮
- 无 Preload 暴露（`window.electron.capability.import` / `export`）
- `source` 字段已定义（`'user' | 'import' | 'builtin'`），但 `'import'` 来源无实际使用

**缺失项**：
| 项目 | 说明 |
|------|------|
| 导出 IPC | `capability:export` 通道 + 序列化逻辑 |
| 导入 IPC | `capability:import` 通道 + 反序列化 + ID 冲突处理 |
| 导出 UI | 能力卡片/列表中的导出按钮 |
| 导入 UI | 顶部栏的导入按钮 + 文件选择对话框 |
| Preload 暴露 | `window.electron.capability.import` / `export` |

---

### 2.3 权限系统（设计 §10）

**设计方案**：
- 能力声明所需权限：`network` / `filesystem` / `clipboard` / `process`
- V1 简化方案：启用能力即视为授权所有声明权限
- 后续版本增加细粒度权限确认弹窗

**当前实现**：
- `CapabilityManifest.permissions` 字段已定义（`string[]`）
- 编辑器中无权限配置 UI
- 执行时无权限检查逻辑
- HTTP 执行器不检查 `network` 权限

**缺失项**：
| 项目 | 说明 |
|------|------|
| 权限配置 UI | 编辑器中的权限选择 |
| 权限检查 | 执行前验证能力是否拥有所需权限 |
| 权限提示 | 启用能力时的权限说明 |

---

## 三、实现与设计的差异

### 3.1 Executor 配置结构

**设计方案**（嵌套结构）：
```json
{
  "executor": {
    "type": "http",
    "config": {
      "url": "...",
      "method": "GET",
      "headers": {},
      "queryParams": {},
      "auth": { "type": "bearer", "token": "..." }
    }
  }
}
```

**当前实现**（扁平结构）：
```json
{
  "executor": {
    "type": "http",
    "url": "...",
    "method": "GET",
    "headers": {},
    "queryParams": {},
    "auth": { "type": "bearer", "token": "..." }
  }
}
```

**影响**：
- 设计中 `executor.config` 包含具体配置，`executor.type` 标识类型
- 实现中 `executor` 直接包含 `type` + 所有配置字段（扁平化）
- 两种结构不兼容，导入导出时需注意格式转换
- 当前实现更简洁，但与设计文档不一致

---

### 3.2 ScriptExecutorConfig 差异

**设计方案**：
```typescript
interface ScriptExecutorConfig {
  type: 'script';
  entry: string;           // 入口文件名，如 "index.js"
  timeout?: number;
  allowedModules?: string[];
}
```

**当前实现**：
```typescript
interface ScriptExecutorConfig {
  type: 'script';
  code: string;            // 内联代码（非文件引用）
  timeout?: number;
  allowedModules?: string[];
}
```

**影响**：
- 设计用 `entry` 引用脚本文件，实现用 `code` 内联代码
- 设计配套文件管理系统（save/read/list scripts），实现无此机制
- 如果后续实现 Script 执行器，需决定采用哪种方案

---

### 3.3 能力分类枚举

**设计方案**：
```typescript
type CapabilityCategory = 'information' | 'content' | 'system' | 'external' | 'other';
```

**当前实现**：
```typescript
type CapabilityCategory = 'information' | 'content' | 'system' | 'external';
```

**影响**：
- 实现缺少 `'other'` 分类
- 数据库 `capabilities` 表的 `category` 默认值为 `'other'`，但类型定义中没有
- 编辑器中无"其他"选项

---

### 3.4 数据库表结构差异

**设计方案**：`executor_type` + `executor_config`（拆分存储）
```sql
executor_type TEXT NOT NULL,        -- 'http' | 'script'
executor_config TEXT NOT NULL,      -- JSON: 执行器配置
```

**当前实现**：`executor`（合并存储）
```sql
executor TEXT NOT NULL,             -- JSON: 完整执行器配置（含 type 字段）
```

**影响**：
- 设计将类型和配置分开存储，便于按类型查询
- 实现将类型嵌入配置 JSON，更灵活但查询不便
- 当前 `CapabilityRecord` 接口使用 `executor: string`（JSON 字符串）

---

### 3.5 能力发现返回结构

**设计方案**：返回 `capabilities` 数组（支持多个匹配）
```typescript
interface DiscoverResult {
  found: boolean;
  capabilities: Array<{...}>;  // 复数，支持多个
  message?: string;
}
```

**当前实现**：返回单个 `capability` 对象
```typescript
interface DiscoverResult {
  found: boolean;
  capability?: {...};  // 单数，只返回最佳匹配
  message?: string;
}
```

**影响**：
- 实现只返回最佳匹配，不支持"多个候选让 Agent 选择"
- 当多个能力同时匹配时，Agent 只能看到一个
- 设计方案的数组返回更灵活

---

### 3.6 测试执行 IPC 通道命名

**设计方案**：`capability:test`
**当前实现**：`capability:test-execute`

**影响**：
- 命名不一致，但不影响功能
- Preload 暴露为 `testExecute`，与设计 `test` 不同

---

### 3.7 能力管理页面布局

**设计方案**：
- 列表式布局（每行一个能力，点击展开详情/编辑面板）
- 顶部栏：`[+ 新建能力] [导入] [搜索...]`

**当前实现**：
- 卡片网格布局（`grid-template-columns: repeat(auto-fill, minmax(280px, 1fr))`）
- 顶部栏：`[搜索框] [+ 注册能力]`
- 无导入按钮

**影响**：
- 卡片布局视觉效果更好，但信息密度较低
- 缺少导入入口

---

### 3.8 HTTP 配置表单

**设计方案**：
- Headers / Query 参数使用 Key-Value 编辑器
- Body 使用 JSON 编辑器

**当前实现**：
- Headers / Query 参数使用 JSON 文本框
- Body 使用文本框

**影响**：
- JSON 文本框对非技术用户不友好
- Key-Value 编辑器更直观，但实现成本更高

---

## 四、超出设计的实现

### 4.1 Agent 辅助能力注册

**设计文档**中未包含此功能，但已完整实现（详见 `docs/agent-assisted-capability-creation.md`）：

| 组件 | 文件 | 说明 |
|------|------|------|
| 规范知识 | `capability-agent-knowledge.ts` | 能力注册规范 + 意图检测 |
| capability_create 工具 | `capability-agent-tools.ts` | Agent 直接注册能力 |
| 渲染进程同步 | `capability-center/index.ts` | agentFunctions + agentHandlers |
| System Prompt 注入 | `llm.ts` | 按需注入规范知识 |
| 字符串兼容 | `capability-agent-tools.ts` | LLM 传字符串时自动 JSON.parse |

---

### 4.2 数据库迁移机制

**设计文档**未涉及，但实现中添加了 `migrateCapabilitiesTable()` 函数，处理 `source` 列缺失的迁移问题。

---

## 五、优先级建议

| 优先级 | 功能 | 理由 |
|--------|------|------|
| **P0 高** | 能力发现返回多个匹配 | 当前只返回一个，多能力场景下 Agent 无法选择 |
| **P1 高** | 能力包导入导出 | 核心功能，用户分享和备份能力的唯一途径 |
| **P2 中** | Script 执行器 | 设计目标之一，但 HTTP 已覆盖大部分场景 |
| **P3 中** | Executor 配置结构对齐 | 影响导入导出兼容性，建议在导入导出实现时一并处理 |
| **P4 低** | 权限系统 | V1 简化方案意义不大，可延后 |
| **P5 低** | Key-Value 编辑器 | 体验优化，非功能性缺失 |
| **P5 低** | 分类枚举补齐 `other` | 边界情况，影响小 |

---

## 六、文件对照表

| 设计文件 | 实际文件 | 差异说明 |
|---------|---------|---------|
| `electron/capability-registry.ts` (CapabilityRegistryService) | `electron/capability-registry.ts` (CapabilityRegistry) | 类名不同，方法签名有差异 |
| `electron/capability-executors/http-executor.ts` (HttpExecutor 类) | `electron/capability-executor-http.ts` (函数式) | 设计用类，实现用函数 |
| `electron/capability-executors/script-executor.ts` | ❌ 不存在 | Script 执行器未实现 |
| `electron/capability-types.ts` | `electron/capability-types.ts` | 结构差异见 §3.1 / §3.2 / §3.3 |
| `electron/capability-handlers.ts` | `electron/extension-tools/capability-handlers.ts` | 路径不同，缺少 import/export/save-script/read-script IPC |
| `electron/preload.ts` (capability 命名空间) | `src/vite-env.d.ts` (类型声明) | 缺少 import/export/saveScript/readScript/listScripts |
| `src/tools/capability-center/index.ts` | `src/tools/capability-center/index.ts` | 基本一致，多了 capability_create |
| `src/tools/capability-center/CapabilityCenterView.vue` | 同左 | 布局差异见 §3.7 |
| `src/tools/capability-center/CapabilityEditor.vue` | 同左 | JSON 文本框 vs Key-Value 编辑器 |
| `electron/extension-tools/capability-center-definitions.ts` | `electron/extension-tools/capability-agent-tools.ts` | 文件名不同 |
| — | `electron/extension-tools/capability-agent-knowledge.ts` | 超出设计，Agent 辅助注册 |