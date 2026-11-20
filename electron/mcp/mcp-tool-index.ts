/**
 * MCP 模块 - 工具归属索引（namespacedName → 服务器名）
 *
 * 存在的理由（M-02 命名空间歧义）：
 * 注册名 `mcp_<server>_<tool>` 不是单射映射——服务器名与工具名都允许下划线，
 * 于是 server=a + tool=b_c 与 server=a_b + tool=c 会生成同一个注册名。
 * 仅靠字符串前缀无法判断工具归属：
 *  - 会话级挂载过滤（llm.ts）用前缀匹配时，挂载 a 会误注入 a_b 的工具；
 *  - 注册阶段后注册者会静默覆盖前者的工具定义。
 *
 * 因此由连接管理器在注册/注销时登记精确归属，过滤与冲突检测都基于本索引，
 * 不再依赖字符串推断。索引为纯内存结构，生命周期与 dynamicToolRegistry 中的
 * MCP 工具一致（连接管理器负责增删）。
 */

/** 注册名 → 服务器名（规范化后的 name） */
const toolOwnerByNamespacedName = new Map<string, string>();

/** 登记工具归属（工具注册到 Agent 注册表时调用） */
export function indexToolOwner(namespacedName: string, serverName: string): void {
  toolOwnerByNamespacedName.set(namespacedName, serverName);
}

/** 移除工具归属（工具注销时调用；未登记时静默忽略） */
export function unindexToolOwner(namespacedName: string): void {
  toolOwnerByNamespacedName.delete(namespacedName);
}

/**
 * 查询工具归属服务器
 *
 * @returns 归属服务器名；未登记（非 MCP 工具或索引未覆盖）时返回 undefined
 */
export function getToolOwnerServer(namespacedName: string): string | undefined {
  return toolOwnerByNamespacedName.get(namespacedName);
}

/** 清空全部索引（应用退出 / 测试隔离用） */
export function clearToolOwners(): void {
  toolOwnerByNamespacedName.clear();
}
