/**
 * AAA Runtime App I/O — 应用导出/导入
 *
 * 兑现上游方案"复制目录即可新增应用"的承诺，但作为可选操作而非唯一注册途径。
 *
 * 导出格式：一个目录包含 5 个 JSON 文件
 * - manifest.json: 应用元数据（id/name/icon/version/时间戳/导出时间）
 * - schema.json:   数据结构定义
 * - layout.json:   UI 布局定义
 * - capability.json: 能力声明
 * - data.json:     全部记录数据（数组）
 *
 * 导入流程：读取 manifest.json → 构造 AAAAppInput → AppRegistry.register → 批量插入数据
 */

import * as path from 'path';
import * as fs from 'fs-extra';
import type { AAAApp, AAAAppInput, SchemaDef, LayoutDef, CapabilityDef } from './types';
import type { AppRegistry } from './app-registry';

/** 导出的 manifest 文件结构 */
interface ExportManifest {
  /** 应用 ID */
  id: string;
  /** 显示名 */
  name: string;
  /** 图标 */
  icon: string;
  /** 版本号 */
  version: string;
  /** 创建时间 */
  createdAt: string;
  /** 更新时间 */
  updatedAt: string;
  /** 导出时间 */
  exportedAt: string;
  /** 导出工具标识 */
  exporter: 'aaa-runtime';
  /** 格式版本 */
  formatVersion: 1;
}

/**
 * 导出应用为目录
 *
 * @param registry  应用注册中心
 * @param appId     应用 ID
 * @param targetDir 目标目录（不存在则创建）
 */
export async function exportApp(
  registry: AppRegistry,
  appId: string,
  targetDir: string,
): Promise<void> {
  const app = registry.get(appId);
  if (!app) {
    throw new Error(`应用「${appId}」不存在，无法导出`);
  }

  // 确保目标目录存在
  await fs.ensureDir(targetDir);

  // 1. 写入 manifest.json
  const manifest: ExportManifest = {
    id: app.id,
    name: app.name,
    icon: app.icon,
    version: app.version,
    createdAt: app.createdAt,
    updatedAt: app.updatedAt,
    exportedAt: new Date().toISOString(),
    exporter: 'aaa-runtime',
    formatVersion: 1,
  };
  await fs.writeJSON(path.join(targetDir, 'manifest.json'), manifest, { spaces: 2 });

  // 2. 写入 schema.json
  await fs.writeJSON(path.join(targetDir, 'schema.json'), app.schema, { spaces: 2 });

  // 3. 写入 layout.json
  await fs.writeJSON(path.join(targetDir, 'layout.json'), app.layout, { spaces: 2 });

  // 4. 写入 capability.json
  await fs.writeJSON(path.join(targetDir, 'capability.json'), app.capability, { spaces: 2 });

  // 5. 分页拉取全部记录写入 data.json（循环到无数据，避免硬编码上限导致截断）
  const storage = registry.getStorage();
  const PAGE_SIZE = 1000;
  const allRows: Record<string, any>[] = [];
  let page = 1;
  let total = 0;
  for (;;) {
    const result = await storage.query(app.id, app.schema, { page, pageSize: PAGE_SIZE });
    total = result.total;
    allRows.push(...result.rows);
    if (allRows.length >= total || result.rows.length === 0) break;
    page++;
  }
  await fs.writeJSON(path.join(targetDir, 'data.json'), {
    totalCount: total,
    rows: allRows,
  }, { spaces: 2 });

  console.log(`[AAA-IO] Exported app "${appId}" to ${targetDir} (${total} records)`);
}

/**
 * 从目录导入应用
 *
 * @param registry  应用注册中心
 * @param sourceDir 源目录（须含 manifest.json）
 * @returns 注册后的 AAAApp
 */
export async function importApp(
  registry: AppRegistry,
  sourceDir: string,
): Promise<AAAApp> {
  // 1. 读取 manifest.json
  const manifestPath = path.join(sourceDir, 'manifest.json');
  if (!await fs.pathExists(manifestPath)) {
    throw new Error(`目录中缺少 manifest.json，无法导入：${sourceDir}`);
  }
  const manifest = await fs.readJSON(manifestPath) as Partial<ExportManifest>;

  if (!manifest.id || !manifest.name) {
    throw new Error('manifest.json 缺少必要的 id 或 name 字段');
  }

  // 2. 读取 schema.json（必需）
  const schemaPath = path.join(sourceDir, 'schema.json');
  if (!await fs.pathExists(schemaPath)) {
    throw new Error('目录中缺少 schema.json');
  }
  const schema = await fs.readJSON(schemaPath) as SchemaDef;

  // 3. 读取 layout.json（可选，缺省使用默认布局）
  let layout: LayoutDef | undefined;
  const layoutPath = path.join(sourceDir, 'layout.json');
  if (await fs.pathExists(layoutPath)) {
    layout = await fs.readJSON(layoutPath) as LayoutDef;
  }

  // 4. 读取 capability.json（可选，缺省使用默认能力）
  let capability: CapabilityDef | undefined;
  const capabilityPath = path.join(sourceDir, 'capability.json');
  if (await fs.pathExists(capabilityPath)) {
    capability = await fs.readJSON(capabilityPath) as CapabilityDef;
  }

  // 5. 构造输入并注册应用
  const input: AAAAppInput = {
    id: manifest.id,
    name: manifest.name,
    icon: manifest.icon || '📦',
    version: manifest.version || '1.0.0',
    schema,
    layout: layout || {
      views: [{
        id: 'list',
        name: '列表',
        type: 'list',
        widgets: [{ type: 'Table' }, { type: 'SearchBar' }],
      }],
    },
    capability: capability || { capabilities: ['crud'] },
  };

  let app: AAAApp;
  try {
    app = await registry.register(input);
  } catch (err: any) {
    // 应用已存在时给出更友好的提示
    if (err.message?.includes('已存在')) {
      throw new Error(`应用「${manifest.id}」已存在，无法重复导入。请先删除同名应用。`);
    }
    throw err;
  }

  // 6. 读取 data.json 并批量插入记录（失败不阻断导入）
  const dataPath = path.join(sourceDir, 'data.json');
  if (await fs.pathExists(dataPath)) {
    try {
      const dataFile = await fs.readJSON(dataPath) as { rows?: Record<string, any>[] };
      const rows = dataFile.rows ?? [];
      const storage = registry.getStorage();
      let imported = 0;
      for (const row of rows) {
        // 移除系统字段，仅保留业务数据
        const { id, created_at, updated_at, created_by, ...businessData } = row;
        await storage.create(app.id, app.schema, businessData, 'import');
        imported++;
      }
      console.log(`[AAA-IO] Imported ${imported} records for app "${app.id}"`);
    } catch (err: any) {
      console.warn(`[AAA-IO] Failed to import data.json:`, err.message);
      // 数据导入失败不抛出，应用本身已注册成功
    }
  }

  console.log(`[AAA-IO] Imported app "${app.id}" from ${sourceDir}`);
  return app;
}
