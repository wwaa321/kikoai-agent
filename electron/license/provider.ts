import { net } from 'electron';
import { resolveActivationEndpoint } from './endpoint';

/**
 * 激活 Provider
 *
 * 目的：把「授权验证」从业务代码中抽离成可替换实现，使开源仓库只携带免费实现，
 * 商业发行版通过注入激活端点即可启用远程验证，无需改动业务代码。
 *
 * - FreeProvider：完全免费形态，不发起任何网络请求；
 * - RemoteActivationProvider：通用 HTTP 激活协议（端点由运行时注入，源码内无真实地址）。
 */

/** 激活结果：统一为「是否成功 + 面向用户的提示」 */
export interface ActivationOutcome {
  success: boolean;
  message: string;
}

/** 激活能力接口 */
export interface ActivationProvider {
  /** 实现类型：free = 无需激活；remote = 远程验证 */
  readonly kind: 'free' | 'remote';
  /** 生效的激活端点（free 实现为空字符串） */
  readonly endpoint: string;
  /** 校验激活码；deviceId 为设备指纹，用于服务端绑定设备 */
  verify(code: string, deviceId: string): Promise<ActivationOutcome>;
}

/**
 * HTTP 状态码 → 用户提示。
 * 仅使用通用语义文案（不包含运营话术与后台细节），避免开源后暴露商业流程。
 */
const HTTP_ERROR_MESSAGES: Record<number, string> = {
  400: '激活码格式不正确，请检查后重试',
  403: '该激活码已在其他设备或环境中使用',
  404: '无效的激活码，请确认后重新输入',
  410: '该激活码已失效',
  429: '请求过于频繁，请稍后再试',
  500: '激活服务暂时不可用，请稍后重试',
};

/** 是否允许明文 HTTP 端点（兼容尚未接入 HTTPS 的旧服务端） */
function allowInsecureTransport(): boolean {
  return /^(1|true|yes)$/i.test((process.env.KIKO_ACTIVATION_ALLOW_INSECURE || '').trim());
}

/**
 * 传输层安全校验：激活请求会携带激活码与设备指纹，默认只允许 HTTPS。
 * 返回空字符串表示通过，否则返回阻断原因。
 */
function checkTransport(endpoint: string): string {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return '激活服务地址格式非法，请联系发行方';
  }

  if (url.protocol === 'https:') return '';
  if (url.protocol !== 'http:') return `激活服务协议不受支持（${url.protocol}）`;

  if (allowInsecureTransport()) return '';
  return '激活服务使用明文 HTTP，已阻止提交激活码（建议服务端启用 HTTPS）';
}

/** 免费实现：没有任何授权概念，验证一律放行且不联网 */
class FreeProvider implements ActivationProvider {
  readonly kind = 'free' as const;
  readonly endpoint = '';

  async verify(): Promise<ActivationOutcome> {
    return { success: true, message: '当前版本无需激活' };
  }
}

/** 远程实现：向注入的端点提交激活码，按 HTTP 状态码给出提示 */
class RemoteActivationProvider implements ActivationProvider {
  readonly kind = 'remote' as const;

  constructor(readonly endpoint: string) {
    // 启动即提示一次明文传输风险，便于商业发行版排查配置
    if (checkTransport(endpoint) === '' && endpoint.startsWith('http://')) {
      console.warn('[License] 激活端点使用明文 HTTP，已按 KIKO_ACTIVATION_ALLOW_INSECURE 放行，建议尽快启用 HTTPS');
    }
  }

  async verify(code: string, deviceId: string): Promise<ActivationOutcome> {
    const transportError = checkTransport(this.endpoint);
    if (transportError) {
      console.error('[License] 激活请求被传输层校验拦截:', transportError);
      return { success: false, message: transportError };
    }

    try {
      const response = await net.fetch(this.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, device_id: deviceId }),
      });

      if (response.status === 200) {
        return { success: true, message: '激活成功！感谢您的支持。' };
      }

      const mapped = HTTP_ERROR_MESSAGES[response.status];
      return {
        success: false,
        message: mapped || `激活失败（服务端状态 ${response.status}），请稍后重试`,
      };
    } catch (err: any) {
      console.error('[License] 激活请求失败:', err?.message || err);
      return { success: false, message: `网络连接失败: ${err?.message || '请检查网络设置'}` };
    }
  }
}

/** 按运行时配置创建 Provider：无端点即免费形态 */
export function createActivationProvider(): ActivationProvider {
  const endpoint = resolveActivationEndpoint();
  return endpoint ? new RemoteActivationProvider(endpoint) : new FreeProvider();
}
