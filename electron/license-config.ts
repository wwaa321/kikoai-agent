/**
 * 商业化形态唯一开关
 *
 * - 'free'：完全免费。所有用户视为已激活的高级授权，不启用试用期与激活码验证。
 * - 'paid'：恢复付费。走原有试用期 + 激活码远程验证逻辑。
 *
 * 约定：任何“是否为免费模式”的判断都必须来自本文件，
 * 禁止在其他模块重复定义模式常量，避免多处默认值漂移。
 */
export type LicenseMode = 'free' | 'paid';

/** 当前产品形态。恢复付费时只需把这里改为 'paid'。 */
export const LICENSE_MODE: LicenseMode = 'free';

/** 免费模式判定，供主进程 / 预加载脚本复用 */
export const IS_FREE_MODE = LICENSE_MODE === 'free';
