/**
 * SSRF protection for user-supplied outbound webhook URLs.
 * Blocks non-HTTPS URLs, loopback/private/link-local IPv4 & IPv6 addresses,
 * local hostnames, and recursive calls back to Docat's own origin.
 */

export interface SafeUrlOptions {
  selfOrigins?: string[];
  allowInsecureLocalhost?: boolean;
}

function isPrivateIPv4(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const octets = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if (octets.some((n) => n < 0 || n > 255)) return true;

  const [a, b] = octets as [number, number, number, number];
  if (a === 0) return true;                          // 0.0.0.0/8
  if (a === 10) return true;                         // 10.0.0.0/8
  if (a === 127) return true;                        // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true;           // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;  // 172.16.0.0/12
  if (a === 192 && b === 168) return true;           // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a >= 224) return true;                         // multicast / reserved
  return false;
}

function isPrivateIPv6(rawHost: string): boolean {
  const host = rawHost.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host.includes(':')) return false;
  if (host === '::' || host === '::1') return true;
  if (host.startsWith('fc') || host.startsWith('fd')) return true; // unique local fc00::/7
  if (host.startsWith('fe8') || host.startsWith('fe9') || host.startsWith('fea') || host.startsWith('feb')) {
    return true; // link-local fe80::/10
  }
  if (host.startsWith('::ffff:')) {
    const mapped = host.slice('::ffff:'.length);
    if (isPrivateIPv4(mapped)) return true;
  }
  return false;
}

export function assertSafeExternalUrl(rawUrl: string, options: SafeUrlOptions = {}): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error('无效的 URL 格式');
  }

  const host = url.hostname.toLowerCase();
  const isLocalHost = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';

  if (options.allowInsecureLocalhost && isLocalHost && (url.protocol === 'http:' || url.protocol === 'https:')) {
    return url;
  }

  if (url.protocol !== 'https:') {
    throw new Error('出于安全限制，外部推送地址仅允许使用 HTTPS 协议');
  }

  if (url.username || url.password) {
    throw new Error('URL 中不允许内嵌明文凭据');
  }

  if (
    isLocalHost ||
    host.endsWith('.local') ||
    host.endsWith('.localhost') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    throw new Error('不允许向本地或内网地址发送推送请求');
  }

  if (isPrivateIPv4(host) || isPrivateIPv6(host)) {
    throw new Error('不允许向私有或保留 IP 地址发送推送请求');
  }

  if (options.selfOrigins) {
    for (const selfOrigin of options.selfOrigins) {
      try {
        const parsedSelf = new URL(selfOrigin);
        if (parsedSelf.hostname.toLowerCase() === host) {
          throw new Error('不允许配置指向 Docat 自身域名的回调地址');
        }
      } catch (err) {
        if (err instanceof Error && err.message.includes('自身域名')) {
          throw err;
        }
      }
    }
  }

  return url;
}
