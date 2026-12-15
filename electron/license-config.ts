/**
 * 商业化形态唯一开关
 *
 * - 'free'：完全免费。所有用户视为已激活的高级授权，不启用试用期与激活码验证。
 * - 'paid'：商业发行版。走试用期 + 激活码远程验证逻辑（端点由运行时注入，见 license/endpoint.ts）。
 *
 * 形态解析优先级：
 *   1. 环境变量 KIKO_LICENSE_MODE 显式指定（'free' / 'paid'）；
 *   2. 未指定时按「是否注入激活端点」推导：
 *      - 开源仓库不含任何端点 → free；
 *      - 官方发行版通过 resources/license.config.json 或环境变量注入端点 → paid。
 *
 * 约定：任何“是否为免费模式”的判断都必须来自本文件，
 * 禁止在其他模块重复定义模式常量，避免多处默认值漂移。
 */
import { resolveActivationEndpoint } from './license/endpoint';

export type LicenseMode = 'free' | 'paid';

/**
 * 解析当前商业形态。
 * 显式变量优先（便于灰度与自动化测试），否则由端点存在性推导。
 */
function resolveLicenseMode(): LicenseMode {
  const explicit = (process.env.KIKO_LICENSE_MODE || '').trim().toLowerCase();
  if (explicit === 'free' || explicit === 'paid') return explicit;
  return resolveActivationEndpoint() ? 'paid' : 'free';
}

/** 当前产品形态。源码默认 free，商业发行版通过运行时配置切换。 */
export const LICENSE_MODE: LicenseMode = resolveLicenseMode();

/** 免费模式判定，供主进程 / 预加载脚本复用 */
export const IS_FREE_MODE = LICENSE_MODE === 'free';
