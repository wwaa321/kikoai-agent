import { app } from 'electron';
import fs from 'fs';
import path from 'path';

/**
 * 激活端点解析（开源脱敏的入口）
 *
 * 原则：仓库源码内不出现任何真实授权服务器地址，端点只能由「运行时注入」提供。
 * 取值优先级（命中即返回）：
 *   1. 环境变量 KIKO_ACTIVATION_ENDPOINT —— 开发、CI、自动化测试使用；
 *   2. 安装目录 resources/license.config.json —— 官方商业发行版打包注入（该文件不入仓库）；
 *   3. 用户数据目录 license.config.json —— 私有部署或运维手动下发。
 * 三者都缺失时返回空字符串，表示「未配置激活服务」，产品按完全免费运行。
 *
 * 配置文件格式（仅一个字段，避免配置面扩散）：
 *   { "activationEndpoint": "https://your-host/api/v1/activate" }
 */

/** 配置文件统一名称（resources 目录与 userData 目录共用） */
const CONFIG_FILE_NAME = 'license.config.json';

/** 模块级缓存：端点在一次进程生命周期内不会变化，避免重复读盘 */
let cachedEndpoint: string | null = null;

/**
 * 从单个配置文件读取端点。
 * 任何异常（文件不存在、JSON 损坏、字段类型不对）都只降级为空值，不影响应用启动。
 */
function readEndpointFromFile(filePath: string): string {
  try {
    if (!fs.existsSync(filePath)) return '';
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed: unknown = JSON.parse(raw);
    // 仅接受字符串字段，防止配置文件被塞入非预期结构
    if (parsed && typeof parsed === 'object') {
      const value = (parsed as Record<string, unknown>).activationEndpoint;
      if (typeof value === 'string') return value.trim();
    }
    return '';
  } catch (err: any) {
    console.warn(`[License] 读取配置文件失败（${filePath}）:`, err?.message || err);
    return '';
  }
}

/**
 * 汇总候选配置文件路径。
 * app.getPath('userData') 在 ready 之前也可用，但仍包 try/catch：
 * 极端情况下路径解析失败不应阻断主进程启动。
 */
function candidateConfigFiles(): string[] {
  const files: string[] = [];

  // 打包后的资源目录（electron-builder extraResources 落地位置）
  try {
    const resourcesPath = process.resourcesPath;
    if (resourcesPath) files.push(path.join(resourcesPath, CONFIG_FILE_NAME));
  } catch (err: any) {
    console.warn('[License] 解析 resourcesPath 失败:', err?.message || err);
  }

  // 用户数据目录（私有部署 / 手工下发的配置）
  try {
    files.push(path.join(app.getPath('userData'), CONFIG_FILE_NAME));
  } catch (err: any) {
    console.warn('[License] 解析 userData 路径失败:', err?.message || err);
  }

  return files;
}

/**
 * 解析当前生效的激活端点。
 * 返回空字符串表示未配置 —— 调用方据此判定为免费模式。
 */
export function resolveActivationEndpoint(): string {
  if (cachedEndpoint !== null) return cachedEndpoint;

  // 1. 环境变量优先，便于开发期临时接入
  const fromEnv = (process.env.KIKO_ACTIVATION_ENDPOINT || '').trim();
  if (fromEnv) {
    cachedEndpoint = fromEnv;
    return cachedEndpoint;
  }

  // 2. 依次尝试配置文件（resources → userData）
  for (const file of candidateConfigFiles()) {
    const endpoint = readEndpointFromFile(file);
    if (endpoint) {
      cachedEndpoint = endpoint;
      return cachedEndpoint;
    }
  }

  cachedEndpoint = '';
  return cachedEndpoint;
}
