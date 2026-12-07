<template>
  <div class="mcp-settings">
    <!-- ========== 页头：标题 + 副标题 + 主行动（Settings 页头语言） ========== -->
    <header>
      <div class="page-header-text">
        <h3>MCP 服务</h3>
        <p class="page-sub">
          接入 Model Context Protocol 服务器，为 Agent 扩展外部工具能力。保存配置后将自动测试连接。
        </p>
      </div>
      <div class="header-actions">
        <button class="btn-cancel" @click="openImportModal">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
            <path d="M12 3v10m0 0l-4-4m4 4l4-4M4 17v2a2 2 0 002 2h12a2 2 0 002-2v-2" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
          导入 JSON 配置
        </button>
        <button class="btn-primary" @click="openCreateModal">
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4">
            <path d="M12 5v14M5 12h14" stroke-linecap="round"/>
          </svg>
          添加服务器
        </button>
      </div>
    </header>

    <!-- ========== 加载态（首屏拉取服务器列表） ========== -->
    <div v-if="loading" class="state-block">
      <div class="loading-spinner"></div>
      <span>正在加载 MCP 服务…</span>
    </div>

    <!-- ========== 空状态引导（§7 用户旅程起点） ========== -->
    <div v-else-if="servers.length === 0" class="empty-state">
      <div class="face">·‿·</div>
      <div class="title">还没有接入任何 MCP 服务</div>
      <div class="hint">导入 JSON 配置或手动添加服务器，为 Agent 扩展更多工具</div>
    </div>

    <!-- ========== 服务器卡片列表（插槽语言：铭牌 + 端点 + 撕线页脚） ========== -->
    <div v-else class="server-list">
      <div
        v-for="s in servers"
        :key="s.id"
        class="server-card"
        :class="{ enabled: s.enabled, 'is-off': !s.enabled, 'is-error': s.status === 'error' }"
      >
        <!-- 铭牌：传输方式 + 连接状态 + 工具数 -->
        <div class="server-strip">
          <span class="strip-brand">MCP · {{ TRANSPORT_LABELS[s.transport] }}</span>
          <span class="strip-state" :class="STATUS_PILL_CLASS[s.status]"><i></i>{{ statusLabel(s) }}</span>
          <span class="strip-count">{{ s.toolCount > 0 ? s.toolCount + ' 个工具' : '未获取工具' }}</span>
        </div>

        <div class="server-body">
          <!-- 身份区：点阵插槽图标 + 名称 + 端点或启动命令 -->
          <div class="server-head">
            <div class="server-id">
              <div class="icon-plate">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9 2v6M15 2v6M6 8h12v3a6 6 0 0 1-6 6 6 6 0 0 1-6-6V8Z"/><path d="M12 17v5"/></svg>
              </div>
              <div class="server-id-text">
                <div class="server-name-row">
                  <h4 :title="s.name">{{ s.name }}</h4>
                  <span class="server-transport">{{ TRANSPORT_LABELS[s.transport] }}</span>
                </div>
                <span class="server-endpoint" :title="summaryText(s)">{{ summaryText(s) }}</span>
              </div>
            </div>
            <span
              class="switch"
              :class="{ on: s.enabled }"
              title="启用后工具将注册给 Agent 使用"
              @click="toggleServer(s)"
            ></span>
          </div>

          <!-- 连接失败：展示主进程给出的引导语 -->
          <div v-if="s.status === 'error' && s.lastError" class="server-error">
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="8" cy="8" r="6.4"/><path d="M8 4.8v3.8M8 11.2h.01"/></svg>
            <span>{{ s.lastError }}</span>
          </div>
        </div>

        <!-- 工具清单（展开态；位于撕线之上，像从卡片里拉出的插槽） -->
        <div v-if="expandedServerId === s.id" class="tool-panel">
          <!-- 工具数过多警告（§6.3：提示但不阻断） -->
          <div v-if="toolCountOf(s.id) > TOOL_COUNT_WARN_THRESHOLD" class="tool-count-warn">
            该服务器工具数量较多（{{ toolCountOf(s.id) }} 个），全部启用会占用较多对话上下文，建议只启用需要的工具
          </div>

          <div v-if="toolsLoadingId === s.id" class="tool-panel-empty">正在加载工具清单…</div>
          <div v-else-if="s.status !== 'connected'" class="tool-panel-empty">
            服务器未连接，连接成功后可在此查看并管理工具
          </div>
          <div v-else-if="toolCountOf(s.id) === 0" class="tool-panel-empty">该服务器未提供任何工具</div>
          <template v-else>
            <div v-for="t in serverTools[s.id] ?? []" :key="t.name" class="tool-row">
              <div class="tool-info">
                <div class="tool-name-row">
                  <span class="tool-name" :title="t.namespacedName">{{ t.name }}</span>
                  <!-- 写操作标记：Agent 调用前将弹出确认（HITL） -->
                  <span v-if="t.isWriteOperation" class="write-tag" title="该工具会修改外部数据，Agent 调用前将请求确认">写操作</span>
                </div>
                <p class="tool-desc" :title="t.description">{{ t.description || '无描述' }}</p>
              </div>
              <span
                class="switch switch-sm"
                :class="{ on: t.enabled }"
                @click="toggleTool(s, t)"
              ></span>
            </div>
          </template>
        </div>

        <!-- 撕线页脚：工具清单开关 + 测试 / 编辑 / 删除 -->
        <div class="perf-divider server-foot">
          <button class="tool-toggle-btn" @click="toggleExpand(s)">
            <svg
              class="chevron"
              :class="{ expanded: expandedServerId === s.id }"
              width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"
            >
              <path d="M6 9l6 6 6-6" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
            工具清单
            <span v-if="s.toolCount > 0" class="count-badge">{{ s.toolCount }}</span>
          </button>
          <div class="foot-actions">
            <button
              class="text-btn"
              :class="{ busy: testingIds.has(s.id) }"
              :disabled="testingIds.has(s.id)"
              @click="testServer(s)"
            >
              {{ testingIds.has(s.id) ? '测试中…' : '测试连接' }}
            </button>
            <button class="text-btn" @click="openEditModal(s)">编辑</button>
            <button class="text-btn danger" @click="askDelete(s)">删除</button>
          </div>
        </div>
      </div>
    </div>

    <!-- ========== JSON 导入模态 ========== -->
    <div v-if="showImportModal" class="modal-overlay" @click.self="!importing && closeImportModal()">
      <div class="modal-card mcp-import-modal">
        <div class="modal-header"><h3>导入 JSON 配置</h3></div>
        <div class="modal-body">
          <p class="import-hint">
            粘贴 MCP 服务器的 JSON 配置（支持 <span class="kbd">mcpServers</span> 标准格式或多服务器对象格式），
            解析确认后将批量保存并测试连接。已存在的同名服务器会被跳过。
          </p>
          <textarea
            v-model="importText"
            class="form-textarea json-area"
            rows="8"
            placeholder='{
  "mcpServers": {
    "my-server": { "command": "node", "args": ["server.js"] },
    "remote-api": { "url": "https://example.com/mcp" }
  }
}'
          ></textarea>
          <div class="import-actions-row">
            <button class="btn-cancel parse-btn" :disabled="!importText.trim()" @click="parseImportText">解析配置</button>
          </div>

          <!-- 解析失败提示 -->
          <div v-if="importError" class="import-error">{{ importError }}</div>

          <!-- 解析预览：名称 / 类型 / 端点或命令 / 同名标记 -->
          <div v-if="importEntries && importEntries.length > 0" class="import-preview">
            <div v-for="(e, i) in importEntries" :key="i" class="import-entry">
              <div class="entry-main">
                <span class="entry-name">{{ e.name }}</span>
                <span class="entry-transport">{{ TRANSPORT_LABELS[e.transport] }}</span>
                <span class="entry-endpoint" :title="entryEndpoint(e)">{{ entryEndpoint(e) }}</span>
              </div>
              <span v-if="e.exists" class="entry-exists">已存在，将跳过</span>
            </div>
          </div>
        </div>
        <div class="modal-actions">
          <button class="btn-cancel" :disabled="importing" @click="closeImportModal">取消</button>
          <button
            class="btn-save"
            :disabled="importing || !importEntries || importEntries.length === 0"
            @click="confirmImport"
          >
            {{ importing ? `导入中… ${importProgress.done}/${importProgress.total}` : `导入 ${importEntries?.length ?? 0} 个服务器` }}
          </button>
        </div>
      </div>
    </div>

    <!-- ========== 服务器编辑表单模态（新建/编辑共用） ========== -->
    <div v-if="showEditModal" class="modal-overlay" @click.self="!saving && closeEditModal()">
      <div class="modal-card mcp-edit-modal">
        <div class="modal-header"><h3>{{ editingId ? '编辑服务器' : '添加服务器' }}</h3></div>
        <div class="modal-body">
          <!-- 传输类型（chip 单选） -->
          <div class="form-field">
            <label>传输类型</label>
            <div class="transport-picker">
              <button
                v-for="opt in TRANSPORT_OPTIONS"
                :key="opt.value"
                type="button"
                class="chip"
                :class="{ active: form.transport === opt.value }"
                @click="form.transport = opt.value"
              >
                {{ opt.label }}
              </button>
            </div>
            <p class="form-hint">{{ TRANSPORT_HINTS[form.transport] }}</p>
          </div>

          <!-- 服务器名称 -->
          <div class="form-field">
            <label>服务器名称</label>
            <input
              v-model="form.name"
              class="form-input"
              placeholder="如 feishu-docs（小写字母、数字、下划线）"
            />
            <p class="form-hint">
              该服务器的工具将以 <span class="kbd">mcp_名称_工具名</span> 注册给 Agent{{ normalizedNamePreview }}
            </p>
          </div>

          <!-- http / sse 字段 -->
          <template v-if="form.transport !== 'stdio'">
            <div class="form-field">
              <label>端点地址</label>
              <input v-model="form.url" class="form-input" placeholder="https://example.com/mcp" />
            </div>
            <div class="form-field">
              <label>请求头（JSON，可选）</label>
              <textarea
                v-model="form.headersText"
                class="form-textarea compact-textarea json-area"
                rows="3"
                :placeholder="editingId && editingHasHeaders ? SENSITIVE_KEPT_PLACEHOLDER : HEADERS_PLACEHOLDER"
              ></textarea>
            </div>
          </template>

          <!-- stdio 字段 -->
          <template v-else>
            <div class="form-field">
              <label>启动命令</label>
              <input v-model="form.command" class="form-input" placeholder="node / npx / 可执行文件路径" />
              <p class="form-hint">Windows 下 npx / npm 等 .cmd 命令会自动经 cmd 包装启动</p>
            </div>
            <div class="form-field">
              <label>启动参数（每行一个，可选）</label>
              <textarea
                v-model="form.argsText"
                class="form-textarea compact-textarea"
                rows="3"
                placeholder="D:\path\to\server.js"
              ></textarea>
            </div>
            <div class="form-field">
              <label>环境变量（JSON，可选）</label>
              <textarea
                v-model="form.envText"
                class="form-textarea compact-textarea json-area"
                rows="3"
                :placeholder="editingId && editingHasEnv ? SENSITIVE_KEPT_PLACEHOLDER : ENV_PLACEHOLDER"
              ></textarea>
              <p class="form-hint">含 token / secret / key 等关键词的值将加密存储后再落库</p>
            </div>
          </template>

          <!-- 启用开关 -->
          <div class="form-field form-switch-row">
            <label>启用服务器</label>
            <span class="switch" :class="{ on: form.enabled }" @click="form.enabled = !form.enabled"></span>
            <span class="form-hint-inline">启用后工具将注册给 Agent 使用</span>
          </div>
        </div>
        <div class="modal-actions">
          <button class="btn-cancel" :disabled="saving" @click="closeEditModal">取消</button>
          <button class="btn-save" :disabled="saving" @click="saveForm">
            {{ saving ? '保存中…' : '保存并测试连接' }}
          </button>
        </div>
      </div>
    </div>

    <!-- ========== 删除确认模态（禁用浏览器原生 confirm，遵循项目惯例） ========== -->
    <div v-if="showDeleteConfirm" class="modal-overlay" @click.self="showDeleteConfirm = false">
      <div class="modal-card modal-sm">
        <h4 class="confirm-title">删除 MCP 服务器</h4>
        <p class="confirm-text">
          确定删除「{{ deleteTarget?.name }}」吗？其配置与工具开关设置将一并移除，Agent 将无法再使用该服务器的工具。
        </p>
        <div class="modal-actions">
          <button class="btn-cancel" @click="showDeleteConfirm = false">取消</button>
          <button class="btn-danger" :disabled="deleting" @click="confirmDelete">
            {{ deleting ? '删除中…' : '删除' }}
          </button>
        </div>
      </div>
    </div>

    <!-- ========== Toast 成果反馈（Settings 同款语言） ========== -->
    <div v-if="showToast" class="toast" :class="toastType">{{ toastMessage }}</div>
  </div>
</template>

<script setup lang="ts">
import { ref, reactive, computed, onMounted, onBeforeUnmount } from 'vue';

/**
 * MCP 服务设置页（设计方案 §6.1 / §7 用户旅程）
 *
 * 职责：
 * - 服务器卡片列表：状态徽标（订阅主进程广播实时刷新）+ 配置摘要 + 服务器级开关
 * - JSON 导入：本地解析（§6.3 规则）→ 预览（同名标记）→ 逐个保存（同名跳过）
 * - 手动添加/编辑表单：transport 切换 + 按类型显隐字段 + 保存即测试（D6）
 * - 工具清单：展开查看 + 逐工具开关（D3 细控）+ 写操作标记 + >50 警告
 */

// ========== 类型（从 IPC API 签名推断，与 vite-env.d.ts 声明保持单一事实源） ==========
// 说明：vite-env.d.ts 因 `export {}` 成为模块，其中的接口无法跨文件直接引用
// （ChatWindow.vue L218 同款先例），故此处从 window.electron.mcp 方法签名反推类型。

/** 服务器卡片列表条目 */
type McpServerItem = NonNullable<Awaited<ReturnType<typeof window.electron.mcp.listServers>>['servers']>[number];
/** 已发现的工具条目 */
type McpToolItem = NonNullable<Awaited<ReturnType<typeof window.electron.mcp.listTools>>['tools']>[number];
/** 状态变化广播负载 */
type McpStatusPayload = Parameters<Parameters<typeof window.electron.mcp.onStatusChanged>[0]>[0];
/** 保存入参（表单构造目标） */
type McpSaveInput = Parameters<typeof window.electron.mcp.saveServer>[0];
/** 传输类型 */
type TransportKind = McpServerItem['transport'];

// ========== 常量 ==========

/** 传输类型显示名 */
const TRANSPORT_LABELS: Record<TransportKind, string> = {
  http: 'HTTP',
  sse: 'SSE',
  stdio: 'stdio',
};

/** 传输类型选择项（编辑表单） */
const TRANSPORT_OPTIONS: Array<{ value: TransportKind; label: string }> = [
  { value: 'http', label: 'HTTP' },
  { value: 'sse', label: 'SSE' },
  { value: 'stdio', label: 'stdio' },
];

/** 传输类型说明（编辑表单 hint） */
const TRANSPORT_HINTS: Record<TransportKind, string> = {
  http: 'Streamable HTTP：现代远程 MCP 服务器的标准接入方式',
  sse: 'Server-Sent Events：旧式远程服务器（服务端显式声明 SSE 时选择）',
  stdio: '标准输入输出：本地拉起一个子进程（需本机具备对应运行时）',
};

/** 连接状态 → status-pill 语义色类（components.css 状态胶囊家族） */
const STATUS_PILL_CLASS: Record<McpServerItem['status'], string> = {
  connected: 'ok',
  connecting: 'running',
  error: 'danger',
  disconnected: 'neutral',
};

/** 工具数过多警告阈值（§6.3：超 50 提示占用上下文，不阻断） */
const TOOL_COUNT_WARN_THRESHOLD = 50;

/** 表单占位示例（JSON 文本含双引号，提为常量避免模板属性值转义问题） */
const HEADERS_PLACEHOLDER = '{ "Authorization": "Bearer ..." }';
const ENV_PLACEHOLDER = '{ "KIKO_TOKEN": "xxx" }';
/** 编辑态敏感字段占位提示（不回显，留空保持原值） */
const SENSITIVE_KEPT_PLACEHOLDER = '已配置（出于安全不回显）：留空保持原值，粘贴新 JSON 可覆盖';

/**
 * 服务器名称规范化（必须与 electron/mcp/mcp-types.ts 的 normalizeServerName 完全一致）
 *
 * 规则：trim → 小写 → 非 [a-z0-9_] 字符替换为 _ → 去首尾 _ → 合并连续 _ → 空值兜底 'server'。
 * M-05：此前前端多保留了连字符（[a-z0-9_-]），导致预览名（my-server）与实际落库名
 * （my_server）不一致；现与主进程逐条对齐，前端仅用于预览与表单提示。
 */
function normalizeServerName(raw: string): string {
  return (
    raw
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, '_')
      .replace(/^_+|_+$/g, '')
      .replace(/_{2,}/g, '_') || 'server'
  );
}

// ========== 列表状态 ==========

/** 服务器列表（含实时连接状态） */
const servers = ref<McpServerItem[]>([]);
/** 首屏加载中 */
const loading = ref(true);
/** 当前展开工具清单的服务器 id（null = 全部收起，单开手风琴） */
const expandedServerId = ref<string | null>(null);
/** 已加载的工具清单缓存（serverId → tools；仅 connected 服务器有内容） */
const serverTools = ref<Record<string, McpToolItem[]>>({});
/** 正在加载工具清单的 serverId（局部 spinner 标记） */
const toolsLoadingId = ref<string | null>(null);
/** 正在测试连接的 serverId 集合（按钮防抖） */
const testingIds = ref<Set<string>>(new Set());

// ========== Toast（Settings 同款：3s 自动消失 + 语义色左条） ==========

const showToast = ref(false);
const toastMessage = ref('');
const toastType = ref<'success' | 'error'>('success');
let toastTimer: ReturnType<typeof setTimeout> | undefined;

/** 弹出 Toast（重复调用会重置计时器） */
function notify(message: string, type: 'success' | 'error' = 'success'): void {
  toastMessage.value = message;
  toastType.value = type;
  showToast.value = true;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    showToast.value = false;
  }, 3000);
}

// ========== 列表加载与状态广播 ==========

/** 拉取服务器列表（操作后刷新；失败走 Toast） */
async function refreshServers(): Promise<void> {
  try {
    const res = await window.electron.mcp.listServers();
    if (res.success && res.servers) {
      servers.value = res.servers;
    } else if (!res.success) {
      notify(res.error ?? '拉取服务器列表失败', 'error');
    }
  } catch (err) {
    // invoke 通道本身异常（主进程 handler 已有 try/catch，此处兜底渲染侧异常）
    notify(`拉取服务器列表失败: ${err instanceof Error ? err.message : String(err)}`, 'error');
  }
}

/** 取指定服务器的工具数（未加载缓存时回退卡片上的 toolCount） */
function toolCountOf(serverId: string): number {
  return serverTools.value[serverId]?.length ?? servers.value.find((s) => s.id === serverId)?.toolCount ?? 0;
}

/** 加载指定服务器的工具清单并写入缓存 */
async function loadTools(server: McpServerItem): Promise<void> {
  toolsLoadingId.value = server.id;
  try {
    const res = await window.electron.mcp.listTools(server.id);
    if (res.success) {
      serverTools.value[server.id] = res.tools ?? [];
    } else {
      notify(res.error ?? '拉取工具清单失败', 'error');
    }
  } catch (err) {
    notify(`拉取工具清单失败: ${err instanceof Error ? err.message : String(err)}`, 'error');
  } finally {
    toolsLoadingId.value = null;
  }
}

/**
 * 处理状态变化广播（主进程 mcp:status-changed）
 *
 * 服务器连接/断开/失败时由主进程推送，卡片徽标即时刷新，无需手动轮询。
 * 若该服务器正处于展开态且刚变为已连接，顺带刷新其工具清单。
 */
function handleStatusChanged(payload: McpStatusPayload): void {
  const target = servers.value.find((s) => s.id === payload.id);
  if (!target) return; // 可能是刚删除的服务器残留广播，忽略
  target.status = payload.status;
  target.toolCount = payload.toolCount;
  target.lastError = payload.lastError;
  if (expandedServerId.value === payload.id && payload.status === 'connected') {
    void loadTools(target);
  }
}

// ========== 卡片交互 ==========

/** 状态徽标文案（已连接附带工具数；未连接时区分"已禁用/未连接"） */
function statusLabel(s: McpServerItem): string {
  switch (s.status) {
    case 'connected':
      return s.toolCount > 0 ? `已连接 · ${s.toolCount} 个工具` : '已连接';
    case 'connecting':
      return '连接中…';
    case 'error':
      return '连接失败';
    default:
      return s.enabled ? '未连接' : '已禁用';
  }
}

/** 配置摘要：http/sse 显示端点，stdio 显示完整命令行 */
function summaryText(s: McpServerItem): string {
  if (s.transport === 'stdio') {
    const cmdline = [s.command ?? '', ...(s.args ?? [])].filter(Boolean).join(' ');
    return cmdline + (s.hasEnv ? '（含环境变量）' : '');
  }
  return (s.url ?? '（未配置端点）') + (s.hasHeaders ? '（含请求头）' : '');
}

/** 展开/收起工具清单（展开时按需加载并缓存） */
async function toggleExpand(s: McpServerItem): Promise<void> {
  if (expandedServerId.value === s.id) {
    expandedServerId.value = null;
    return;
  }
  expandedServerId.value = s.id;
  // 缓存缺失时加载；已有缓存（如断开后重连）也重新拉取以反映最新清单
  if (!serverTools.value[s.id] || s.status === 'connected') {
    await loadTools(s);
  }
}

/** 服务器级启停：启用立即连接注册，禁用立即断开注销（D3） */
async function toggleServer(s: McpServerItem): Promise<void> {
  const next = !s.enabled;
  try {
    const res = await window.electron.mcp.toggleServer(s.id, next);
    if (res.success) {
      if (next) {
        // 启用：主进程立即连接并注册工具（toggle 返回测试结果）
        if (res.testResult?.success) {
          notify(`已启用「${s.name}」并连接成功，发现 ${res.testResult.toolCount ?? 0} 个工具`);
        } else {
          notify(`已启用「${s.name}」，但连接失败：${res.testResult?.error ?? '未知错误'}`, 'error');
        }
      } else {
        notify(`已禁用「${s.name}」并断开连接`);
      }
      await refreshServers();
    } else {
      notify(res.error ?? '切换开关失败', 'error');
    }
  } catch (err) {
    notify(`切换开关失败: ${err instanceof Error ? err.message : String(err)}`, 'error');
  }
}

/** 工具级开关：即时同步 Agent 注册表，禁用即对 Agent 不可见（D3 细控） */
async function toggleTool(server: McpServerItem, tool: McpToolItem): Promise<void> {
  const next = !tool.enabled;
  try {
    const res = await window.electron.mcp.toggleTool(server.id, tool.name, next);
    if (res.success) {
      tool.enabled = next; // 缓存对象直改，界面即时反馈
    } else {
      notify(res.error ?? '切换工具开关失败', 'error');
    }
  } catch (err) {
    notify(`切换工具开关失败: ${err instanceof Error ? err.message : String(err)}`, 'error');
  }
}

/** 手动测试连接（断开重连语义；状态徽标由广播自动刷新） */
async function testServer(s: McpServerItem): Promise<void> {
  if (testingIds.value.has(s.id)) return; // 防连点
  testingIds.value.add(s.id);
  try {
    const res = await window.electron.mcp.testConnection(s.id);
    if (res.success && res.testResult) {
      if (res.testResult.success) {
        notify(`「${s.name}」连接成功，发现 ${res.testResult.toolCount ?? 0} 个工具`);
      } else {
        notify(`「${s.name}」连接失败：${res.testResult.error ?? '未知错误'}`, 'error');
      }
    } else if (!res.success) {
      notify(res.error ?? '测试连接失败', 'error');
    }
  } catch (err) {
    notify(`测试连接失败: ${err instanceof Error ? err.message : String(err)}`, 'error');
  } finally {
    testingIds.value.delete(s.id);
  }
}

// ========== 删除（自定义确认模态，不用浏览器原生 confirm） ==========

const showDeleteConfirm = ref(false);
const deleteTarget = ref<McpServerItem | null>(null);
const deleting = ref(false);

/** 打开删除确认模态 */
function askDelete(s: McpServerItem): void {
  deleteTarget.value = s;
  showDeleteConfirm.value = true;
}

/** 确认删除：断开连接 + 注销工具 + 级联清理配置与开关行 */
async function confirmDelete(): Promise<void> {
  const target = deleteTarget.value;
  if (!target || deleting.value) return;
  deleting.value = true;
  try {
    const res = await window.electron.mcp.deleteServer(target.id);
    if (res.success) {
      // 清理本地展开与缓存状态，避免残留引用
      delete serverTools.value[target.id];
      if (expandedServerId.value === target.id) expandedServerId.value = null;
      showDeleteConfirm.value = false;
      deleteTarget.value = null;
      notify(`已删除「${target.name}」`);
      await refreshServers();
    } else {
      notify(res.error ?? '删除失败', 'error');
    }
  } catch (err) {
    notify(`删除失败: ${err instanceof Error ? err.message : String(err)}`, 'error');
  } finally {
    deleting.value = false;
  }
}

// ========== 编辑表单（新建/编辑共用模态） ==========

const showEditModal = ref(false);
const saving = ref(false);
/** 正在编辑的服务器 id（null = 新建） */
const editingId = ref<string | null>(null);
/** 编辑目标是否已配置 headers / env（用于"已配置，留空保持原值"占位提示） */
const editingHasHeaders = ref(false);
const editingHasEnv = ref(false);

/** 表单数据（文本态：headers/env 为 JSON 文本、args 每行一个，便于用户编辑） */
const form = reactive({
  name: '',
  transport: 'http' as TransportKind,
  url: '',
  headersText: '',
  command: '',
  argsText: '',
  envText: '',
  enabled: true,
});

/** 名称规范化预览提示（输入与规范化结果不一致时提示将保存的名称） */
const normalizedNamePreview = computed(() => {
  if (!form.name.trim()) return '';
  const normalized = normalizeServerName(form.name);
  return normalized !== form.name.trim() ? `，将保存为 ${normalized}` : '';
});

/** 重置表单为新建默认值 */
function resetForm(): void {
  form.name = '';
  form.transport = 'http';
  form.url = '';
  form.headersText = '';
  form.command = '';
  form.argsText = '';
  form.envText = '';
  form.enabled = true;
}

/** 打开新建模态 */
function openCreateModal(): void {
  editingId.value = null;
  resetForm();
  showEditModal.value = true;
}

/**
 * 打开编辑模态
 *
 * headers/env 敏感值不回显（列表接口只回传 hasHeaders/hasEnv 布尔摘要）：
 * 留空 = 保持原值（主进程 UPDATE 对 undefined 跳过该列），粘贴新 JSON = 覆盖。
 * url/command/args 非敏感，正常回显；args 数组转按行文本便于编辑。
 */
function openEditModal(s: McpServerItem): void {
  editingId.value = s.id;
  editingHasHeaders.value = s.hasHeaders;
  editingHasEnv.value = s.hasEnv;
  form.name = s.name;
  form.transport = s.transport;
  form.url = s.url ?? '';
  form.headersText = '';
  form.command = s.command ?? '';
  form.argsText = (s.args ?? []).join('\n');
  form.envText = '';
  form.enabled = s.enabled;
  showEditModal.value = true;
}

/**
 * 关闭编辑模态
 *
 * 「保存中不可关」的保护上移到交互入口（取消按钮 :disabled="saving"、
 * 遮罩 @click.self 条件）——若在此处保留 saving 检查，saveForm 成功路径
 * 调用本函数时 saving 必为 true，会导致保存成功后模态永远关不上
 */
function closeEditModal(): void {
  showEditModal.value = false;
}

/**
 * 解析可选的 JSON 对象文本（headers / env 用）
 *
 * - 空白文本 → undefined（表示"未配置"，不写入该字段）
 * - 非法 JSON / 非对象 / 数组 → 抛错（由 saveForm 捕获转 Toast）
 * - 值统一转 string（容错数字等标量值）
 */
function parseOptionalJsonMap(text: string, fieldLabel: string): Record<string, string> | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error(`${fieldLabel} 不是合法的 JSON 格式`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${fieldLabel} 必须是一个 JSON 对象（键值对）`);
  }
  const result: Record<string, string> = {};
  for (const [k, v] of Object.entries(parsed)) {
    result[k] = typeof v === 'string' ? v : String(v);
  }
  return result;
}

/** 解析启动参数文本（每行一个，去空行） */
function parseArgsText(text: string): string[] | undefined {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.length > 0 ? lines : undefined;
}

/** 校验并保存表单（保存即测试 D6：主进程保存后立即连接验证） */
async function saveForm(): Promise<void> {
  if (saving.value) return;

  // ---- 前端轻量校验（主进程 validateAndNormalizeInput 为第二层防线） ----
  if (!form.name.trim()) {
    notify('请填写服务器名称', 'error');
    return;
  }
  if (form.transport === 'stdio' && !form.command.trim()) {
    notify('stdio 型服务器必须填写启动命令（如 node / npx）', 'error');
    return;
  }
  if (form.transport !== 'stdio' && !form.url.trim()) {
    notify(`${form.transport.toUpperCase()} 型服务器必须填写端点地址`, 'error');
    return;
  }

  // ---- 构造保存入参（headers/env JSON 文本解析，出错转 Toast） ----
  let input: McpSaveInput;
  try {
    input = {
      id: editingId.value ?? undefined,
      name: form.name.trim(),
      transport: form.transport,
      url: form.transport === 'stdio' ? undefined : form.url.trim() || undefined,
      headers: form.transport === 'stdio' ? undefined : parseOptionalJsonMap(form.headersText, '请求头'),
      command: form.transport === 'stdio' ? form.command.trim() : undefined,
      args: form.transport === 'stdio' ? parseArgsText(form.argsText) : undefined,
      env: form.transport === 'stdio' ? parseOptionalJsonMap(form.envText, '环境变量') : undefined,
      enabled: form.enabled,
    };
  } catch (err) {
    notify(err instanceof Error ? err.message : String(err), 'error');
    return;
  }

  saving.value = true;
  try {
    const res = await window.electron.mcp.saveServer(input);
    if (res.success) {
      closeEditModal();
      await refreshServers();
      // 保存即测试（D6）：结果直接反馈给用户
      if (res.testResult?.success) {
        notify(`已保存「${res.server?.name ?? input.name}」并连接成功，发现 ${res.testResult.toolCount ?? 0} 个工具`);
      } else {
        notify(`已保存，但连接测试失败：${res.testResult?.error ?? '未知错误'}`, 'error');
      }
    } else {
      notify(res.error ?? '保存失败', 'error');
    }
  } catch (err) {
    notify(`保存失败: ${err instanceof Error ? err.message : String(err)}`, 'error');
  } finally {
    saving.value = false;
  }
}

// ========== JSON 导入（§6.3 解析规则） ==========

/** 导入预览条目（解析后的规范化配置 + 同名标记） */
interface ImportEntry {
  name: string;
  transport: TransportKind;
  url?: string;
  headers?: Record<string, string>;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  /** 与现有服务器同名（导入时跳过） */
  exists: boolean;
}

const showImportModal = ref(false);
const importText = ref('');
/** 解析预览结果（null = 未解析或解析失败） */
const importEntries = ref<ImportEntry[] | null>(null);
const importError = ref('');
const importing = ref(false);
/** 导入进度（done / total）：导入按钮文案实时反馈（M-10） */
const importProgress = ref({ done: 0, total: 0 });
/** 导入并发度：每次保存都会触发连接测试，限制并发避免瞬间拉起大量子进程（M-10） */
const IMPORT_CONCURRENCY = 3;

/** 打开导入模态（清空上次状态） */
function openImportModal(): void {
  importText.value = '';
  importEntries.value = null;
  importError.value = '';
  showImportModal.value = true;
}

/** 关闭导入模态（「导入中不可关」保护上移到交互入口，原理同 closeEditModal） */
function closeImportModal(): void {
  showImportModal.value = false;
}

/** 判断值是否为"纯字符串键值对"对象（env / headers 结构校验） */
function isPlainStringMap(v: unknown): v is Record<string, string> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  return Object.values(v).every((x) => typeof x === 'string');
}

/** 判断值是否为服务器配置对象（含 command 或 url 字段） */
function isServerEntryObj(v: unknown): boolean {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  return typeof o.command === 'string' || typeof o.url === 'string';
}

/** 单条原始配置 → 导入预览条目（失败返回错误信息） */
function toImportEntry(key: string, raw: Record<string, unknown>): ImportEntry | { error: string } {
  const name = normalizeServerName(key);
  const command = typeof raw.command === 'string' ? raw.command.trim() : '';
  const url = typeof raw.url === 'string' ? raw.url.trim() : '';
  const type = typeof raw.type === 'string' ? raw.type.toLowerCase() : '';

  const exists = servers.value.some((s) => s.name === name);

  // stdio 判定：有 command 无 url
  if (command && !url) {
    const args = Array.isArray(raw.args) ? raw.args.map(String) : undefined;
    const env = isPlainStringMap(raw.env) ? raw.env : undefined;
    return { name, transport: 'stdio', command, args, env, exists };
  }
  // http/sse 判定：有 url 无 command；显式 "type": "sse" → sse，否则默认 http
  if (url && !command) {
    const transport: TransportKind = type === 'sse' ? 'sse' : 'http';
    const headers = isPlainStringMap(raw.headers) ? raw.headers : undefined;
    return { name, transport, url, headers, exists };
  }
  return { error: `「${key}」缺少 command（stdio）或 url（http/sse）字段，无法识别` };
}

/** 解析导入文本 → 预览列表（支持 mcpServers 标准格式与裸多服务器对象格式） */
function parseImportText(): void {
  importError.value = '';
  importEntries.value = null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(importText.value);
  } catch {
    importError.value = 'JSON 格式无效，请检查后重试';
    return;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    importError.value = '顶层必须是 JSON 对象（服务器名 → 配置的键值对）';
    return;
  }

  const root = parsed as Record<string, unknown>;
  // 格式一：{ "mcpServers": { ... } }（Claude Desktop / Cursor 标准格式）
  // 格式二：{ "server-name": {...}, ... }（裸多服务器对象）
  let entriesMap: Record<string, unknown>;
  if (
    typeof root.mcpServers === 'object' &&
    root.mcpServers !== null &&
    !Array.isArray(root.mcpServers)
  ) {
    entriesMap = root.mcpServers as Record<string, unknown>;
  } else if (Object.keys(root).length > 0 && Object.values(root).every((v) => isServerEntryObj(v))) {
    entriesMap = root;
  } else {
    importError.value =
      '无法识别的配置格式：应为 { "mcpServers": { "名称": {...} } } 或 { "名称": {...} } 形式的对象';
    return;
  }

  const entries: ImportEntry[] = [];
  const errors: string[] = [];
  for (const [key, value] of Object.entries(entriesMap)) {
    if (typeof value !== 'object' || value === null) {
      errors.push(`「${key}」的配置不是对象`);
      continue;
    }
    const converted = toImportEntry(key, value as Record<string, unknown>);
    if ('error' in converted) {
      errors.push(converted.error);
    } else {
      entries.push(converted);
    }
  }

  if (errors.length > 0) {
    importError.value = errors.join('；');
    // 仍有合法条目时一并展示预览（部分成功导入）
    importEntries.value = entries.length > 0 ? entries : null;
    return;
  }
  if (entries.length === 0) {
    importError.value = '配置中没有任何服务器条目';
    return;
  }
  importEntries.value = entries;
}

/** 预览条目的端点/命令摘要（截断展示，完整内容挂 title） */
function entryEndpoint(e: ImportEntry): string {
  if (e.transport === 'stdio') {
    return [e.command ?? '', ...(e.args ?? [])].filter(Boolean).join(' ');
  }
  return e.url ?? '';
}

/**
 * 确认导入：限流并发保存（同名跳过），汇总结果（§7 用户旅程：解析预览 → 确认落库）
 *
 * M-10：原实现逐个 await 保存，每个都触发连接测试（最长 45s），
 * 导入多个远程服务器时耗时线性叠加且无进度反馈；现改为共享游标 + 限流并发。
 */
async function confirmImport(): Promise<void> {
  const entries = importEntries.value;
  if (!entries || entries.length === 0 || importing.value) return;

  importing.value = true;
  importProgress.value = { done: 0, total: entries.length };
  let ok = 0;
  let skipped = 0;
  const failures: string[] = [];
  let cursor = 0;

  /** 单个条目保存：异常收敛为失败明细，不中断其他条目 */
  const saveOne = async (e: ImportEntry): Promise<void> => {
    if (e.exists) {
      skipped++; // 同名保守跳过：不覆盖既有配置（handlers 层同名会报错）
      return;
    }
    try {
      const res = await window.electron.mcp.saveServer({
        name: e.name,
        transport: e.transport,
        url: e.url,
        // e 来自 ref 深度响应式数组，headers/env/args 经 .value 读取后是 reactive Proxy，
        // 直接传给 ipcRenderer.invoke 会因 structuredClone 无法克隆 Proxy 报
        // "An object could not be cloned"——展开拷贝为纯对象/纯数组后再传
        //（headers/env 的值已由 isPlainStringMap 校验为 string，浅拷贝即可）
        headers: e.headers ? { ...e.headers } : undefined,
        command: e.command,
        args: e.args ? [...e.args] : undefined,
        env: e.env ? { ...e.env } : undefined,
        enabled: true, // 导入即启用（保存即测试 D6 会立即验证连接）
      });
      if (res.success) {
        ok++;
      } else {
        failures.push(`${e.name}: ${res.error ?? '未知错误'}`);
      }
    } catch (err) {
      failures.push(`${e.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  try {
    // worker 从共享游标领取任务，最多 IMPORT_CONCURRENCY 个同时进行
    const worker = async (): Promise<void> => {
      while (true) {
        const index = cursor++;
        if (index >= entries.length) return;
        await saveOne(entries[index]);
        importProgress.value = { done: importProgress.value.done + 1, total: entries.length };
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(IMPORT_CONCURRENCY, entries.length) }, () => worker())
    );

    // 汇总反馈（部分失败不阻断整体，失败明细合并展示）
    const parts = [`成功 ${ok} 个`];
    if (skipped > 0) parts.push(`跳过同名 ${skipped} 个`);
    if (failures.length > 0) parts.push(`失败 ${failures.length} 个（${failures.join('；')}）`);
    notify(`导入完成：${parts.join('，')}`, failures.length > 0 ? 'error' : 'success');

    if (ok > 0) {
      closeImportModal();
      await refreshServers();
    }
  } finally {
    importing.value = false;
  }
}

// ========== 生命周期 ==========

/** 状态广播退订函数（onStatusChanged 返回，卸载时调用防监听器泄漏） */
let unsubscribeStatus: (() => void) | null = null;

onMounted(async () => {
  // 订阅主进程状态广播（连接/断开/失败即时刷新徽标）
  unsubscribeStatus = window.electron.mcp.onStatusChanged(handleStatusChanged);
  await refreshServers();
  loading.value = false;
});

onBeforeUnmount(() => {
  unsubscribeStatus?.();
  if (toastTimer) clearTimeout(toastTimer);
});
</script>

<style scoped>
/* ========== 页头（Settings 页头语言：20px 顶距 + 底部分隔线） ========== */
header {
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
  gap: 16px;
  padding: 20px 0 14px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 20px;
}

h3 {
  margin: 0;
  font-size: 17px;
  font-weight: 600;
  color: var(--text);
}

.page-header-text {
  min-width: 0;
}

.page-sub {
  margin: 6px 0 0;
  font-size: 12.5px;
  color: var(--text-3);
  line-height: 1.6;
  max-width: 520px;
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
}

/* 页头次级按钮对齐 30px（btn-cancel 默认 34px 模态规格，Settings 知识库先例） */
.header-actions .btn-cancel {
  height: 30px;
  padding: 0 13px;
  font-size: 12.5px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.header-actions .btn-primary {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

/* ========== 服务器卡片（插槽语言：铭牌 / 端点 / 撕线页脚） ========== */
.server-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.server-card {
  display: flex;
  flex-direction: column;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  box-shadow: var(--shadow-1);
  /* 撕线缺口依赖裁剪 */
  overflow: hidden;
  transition: border-color 0.15s;
}

.server-card:hover {
  border-color: var(--text-3);
}

/* 连接异常：描边转危险色，与铭牌状态点呼应 */
.server-card.is-error {
  border-color: color-mix(in srgb, var(--danger) 40%, var(--border));
}

/* 启用态：与工牌「在岗」、通行卡「已启用」同一套强调语言
   —— 强调描边 + 浅强调底 + 实心强调铭牌 + 撕线转强调色 */
.server-card.enabled {
  border-color: var(--accent);
  background: var(--accent-soft);
  --perf-line: rgba(var(--accent-rgb), 0.45);
  --perf-ring: rgba(var(--accent-rgb), 0.7);
}

.server-card.enabled:not(.is-error) .server-strip {
  background: var(--accent);
  border-bottom-color: transparent;
}

.server-card.enabled:not(.is-error) .strip-brand {
  color: rgba(255, 255, 255, 0.8);
}

.server-card.enabled:not(.is-error) .strip-state,
.server-card.enabled:not(.is-error) .strip-count {
  color: #fff;
}

.server-card.enabled:not(.is-error) .strip-state i {
  background: #fff;
}

/* 启用卡的图标牌也跟着转强调色（与工牌证件相框一致） */
.server-card.enabled .icon-plate {
  border-color: rgba(var(--accent-rgb), 0.5);
  color: var(--accent);
}

/* 连接失败优先于启用态：整卡转危险色系，避免"橙底红字" */
.server-card.enabled.is-error {
  background: color-mix(in srgb, var(--danger) 5%, var(--panel));
  border-color: color-mix(in srgb, var(--danger) 45%, var(--border));
  --perf-line: color-mix(in srgb, var(--danger) 40%, var(--border));
  --perf-ring: color-mix(in srgb, var(--danger) 60%, var(--border));
}

.server-card.is-error .server-strip {
  background: color-mix(in srgb, var(--danger) 10%, var(--panel-2));
  border-bottom-color: transparent;
}

.server-card.is-error .strip-state {
  color: var(--danger);
}

/* 失败卡的图标牌同步转危险色，避免橙色图标配红色铭牌 */
.server-card.is-error .icon-plate {
  border-color: color-mix(in srgb, var(--danger) 45%, var(--border));
  color: var(--danger);
}

/* 停用：降低铭牌与端点存在感，但不隐藏信息 */
.server-card.is-off .strip-brand,
.server-card.is-off .server-endpoint {
  opacity: 0.6;
}

/* ---- 铭牌 ---- */
.server-strip {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 14px 6px;
  border-bottom: 1px solid var(--border-soft);
  background: var(--panel-2);
  color: var(--text-3);
  font-family: var(--mono);
  font-size: 10px;
}

.strip-brand {
  letter-spacing: 0.12em;
  text-transform: uppercase;
}

.strip-state {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-left: auto;
  color: var(--text-3);
}

.strip-state i {
  width: 5px;
  height: 5px;
  border-radius: 99px;
  background: currentColor;
}

/* 状态色沿用状态胶囊语义：ok / running / danger / neutral */
.strip-state.ok { color: var(--ok); }
.strip-state.running { color: var(--accent); }
.strip-state.danger { color: var(--danger); }
.strip-state.neutral { color: var(--text-3); }

.strip-count {
  color: var(--text-3);
}

/* ---- 主体 ---- */
.server-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 16px;
}

.server-head {
  display: flex;
  align-items: center;
  gap: 12px;
}

.server-id {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: 1;
  min-width: 0;
}

.server-id-text {
  flex: 1;
  min-width: 0;
}

.server-name-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.server-name-row h4 {
  margin: 0;
  min-width: 0;
  font-size: 15px;
  font-weight: 600;
  letter-spacing: -0.01em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.server-transport {
  flex: none;
  padding: 1px 6px;
  border: 1px solid var(--border-soft);
  border-radius: 4px;
  background: var(--chip-bg);
  color: var(--text-2);
  font-family: var(--mono);
  font-size: 10px;
  text-transform: uppercase;
}

/* 端点 / 启动命令：等宽单行截断（长 URL 不再折行成三行） */
.server-endpoint {
  display: block;
  margin-top: 3px;
  font-family: var(--mono);
  font-size: 11px;
  color: var(--text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.server-error {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 8px 10px;
  border: 1px solid color-mix(in srgb, var(--danger) 30%, var(--border-soft));
  border-radius: 8px;
  background: color-mix(in srgb, var(--danger) 7%, transparent);
  color: var(--danger);
  font-size: 11.5px;
  line-height: 1.6;
}

.server-error svg {
  flex: none;
  margin-top: 2px;
}

/* ---- 撕线页脚 ---- */
.server-foot {
  padding: 8px 12px;
}

.tool-toggle-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  padding: 0 8px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--panel-2);
  color: var(--text-2);
  font-family: var(--sans);
  font-size: 11.5px;
  cursor: pointer;
  transition: border-color 0.12s, color 0.12s;
}

.tool-toggle-btn:hover {
  border-color: var(--text-3);
  color: var(--text);
}

.tool-toggle-btn .chevron {
  transition: transform 0.15s;
}

.tool-toggle-btn .chevron.expanded {
  transform: rotate(180deg);
}

.count-badge {
  padding: 0 5px;
  border-radius: 3px;
  background: var(--chip-bg);
  color: var(--text-3);
  font-family: var(--mono);
  font-size: 10px;
  line-height: 1.6;
}

.foot-actions {
  display: flex;
  align-items: center;
  gap: 2px;
}

/* 页脚文字按钮：比图标按钮更易读，且与其他页页脚动作同语言 */
.text-btn {
  height: 26px;
  padding: 0 8px;
  border: none;
  border-radius: var(--r-sm);
  background: none;
  color: var(--text-2);
  font-family: var(--sans);
  font-size: 11.5px;
  cursor: pointer;
  transition: background 0.12s, color 0.12s;
}

.text-btn:hover {
  background: var(--hover);
  color: var(--text);
}

.text-btn.danger:hover {
  color: var(--danger);
}

.text-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* ---- 工具清单（从卡片拉出的插槽） ---- */
.tool-panel {
  padding: 6px 16px 10px;
  border-top: 1px solid var(--border-soft);
  background: var(--panel-2);
}

/* 启用卡内的工具面板：带一点强调色，避免在暖底上突兀 */
.server-card.enabled .tool-panel {
  background: color-mix(in srgb, var(--accent) 4%, var(--panel));
}

.tool-panel-empty {
  padding: 12px 0;
  font-size: 11.5px;
  color: var(--text-3);
}

.tool-count-warn {
  margin: 8px 0 4px;
  padding: 7px 9px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--warn) 8%, transparent);
  color: var(--warn);
  font-size: 11px;
  line-height: 1.6;
}

.tool-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 14px;
  padding: 9px 0;
  border-bottom: 1px solid var(--border-soft);
}

.tool-row:last-child {
  border-bottom: 0;
}

.tool-info {
  flex: 1;
  min-width: 0;
}

.tool-name-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.tool-name {
  font-family: var(--mono);
  font-size: 12px;
  color: var(--text);
  word-break: break-all;
}

/* 写操作标记：危险色描边小胶囊（Agent 调用前 HITL 确认提示） */
.write-tag {
  flex: none;
  padding: 0 5px;
  border: 1px solid var(--danger);
  border-radius: 4px;
  color: var(--danger);
  font-size: 10.5px;
  line-height: 1.7;
  opacity: 0.85;
}

.tool-desc {
  margin: 3px 0 0;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* ========== 模态表单补充样式（基础件在 components.css） ========== */
.mcp-edit-modal,
.mcp-import-modal {
  width: 560px;
}

.form-hint {
  margin: 6px 0 0;
  font-size: 11.5px;
  color: var(--text-3);
  line-height: 1.6;
}

.transport-picker {
  display: flex;
  gap: 8px;
}

/* JSON / 参数 textarea：紧凑高度（全局 form-textarea 默认 min-height 120px） */
.compact-textarea {
  min-height: 76px;
}

.json-area {
  font-family: var(--mono);
  font-size: 12px;
}

/* 启用开关行：横向排布（覆盖 form-field label 的块级下边距） */
.form-switch-row {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 0;
}

.form-switch-row label {
  margin-bottom: 0;
  flex: none;
}

.form-hint-inline {
  font-size: 11.5px;
  color: var(--text-3);
}

/* ========== JSON 导入模态 ========== */
.import-hint {
  margin: 0 0 12px;
  font-size: 12px;
  color: var(--text-3);
  line-height: 1.7;
}

.import-actions-row {
  display: flex;
  justify-content: flex-end;
  margin-top: 10px;
}

.parse-btn {
  height: 30px;
  padding: 0 13px;
  font-size: 12.5px;
}

.import-error {
  margin-top: 12px;
  padding: 8px 12px;
  border-radius: var(--r-sm);
  background: var(--danger-soft);
  color: var(--danger);
  font-size: 12px;
  line-height: 1.7;
}

/* 解析预览：边框容器 + 条目行 */
.import-preview {
  margin-top: 12px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  padding: 2px 14px;
}

.import-entry {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  padding: 10px 0;
  border-bottom: 1px solid var(--border-soft);
}

.import-entry:last-child {
  border-bottom: 0;
}

.entry-main {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex: 1;
}

.entry-name {
  font-size: 13px;
  font-weight: 500;
  color: var(--text);
  flex: none;
}

.entry-transport {
  flex: none;
  font-size: 10.5px;
  font-family: var(--mono);
  color: var(--text-3);
  background: var(--chip-bg);
  border: 1px solid var(--border-soft);
  border-radius: 5px;
  padding: 1px 6px;
}

.entry-endpoint {
  font-size: 11.5px;
  font-family: var(--mono);
  color: var(--text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.entry-exists {
  flex: none;
  font-size: 11px;
  color: var(--warn);
}

/* ========== 删除确认模态 ========== */
.confirm-title {
  margin: 0 0 10px;
  font-size: 15px;
  font-weight: 600;
  color: var(--text);
}

.confirm-text {
  margin: 0;
  font-size: 13px;
  color: var(--text-2);
  line-height: 1.7;
}

/* ========== Toast（Settings 同款：底部居中 + 语义色左条） ========== */
.toast {
  position: fixed;
  bottom: 30px;
  left: 50%;
  transform: translateX(-50%);
  background: var(--panel);
  border: 1px solid var(--border);
  padding: 12px 20px;
  border-radius: var(--r-md);
  font-size: 12.5px;
  color: var(--text);
  z-index: var(--z-toast);
  box-shadow: var(--shadow-2);
  max-width: 70vw;
  animation: mcpToastUp 0.25s ease;
}

.toast.success {
  border-left: 3px solid var(--ok);
}

.toast.error {
  border-left: 3px solid var(--danger);
}

@keyframes mcpToastUp {
  from {
    opacity: 0;
    transform: translateX(-50%) translateY(14px);
  }
  to {
    opacity: 1;
    transform: translateX(-50%) translateY(0);
  }
}
</style>
