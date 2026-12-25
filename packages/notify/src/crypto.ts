import type { ChannelType } from '@docat/shared';

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

function fromBase64(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function importAesKey(secretKey: string): Promise<CryptoKey> {
  // Derive a consistent 256-bit key via SHA-256 so any secret string or base64 key works safely
  const raw = new TextEncoder().encode(secretKey);
  const digest = await crypto.subtle.digest('SHA-256', raw);
  return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

/**
 * Encrypts a JSON-serializable object using AES-256-GCM with a random 96-bit IV.
 * Output format: `v1.<iv_base64>.<ciphertext_base64>`
 */
export async function encryptJson(data: unknown, secretKey: string): Promise<string> {
  const key = await importAesKey(secretKey);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode(JSON.stringify(data));
  const cipherBuffer = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);
  return `v1.${toBase64(iv)}.${toBase64(new Uint8Array(cipherBuffer))}`;
}

export async function decryptJson<T = Record<string, unknown>>(
  encrypted: string,
  secretKey: string,
): Promise<T> {
  const parts = encrypted.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') {
    throw new Error('无效的加密凭证格式');
  }
  const key = await importAesKey(secretKey);
  const iv = fromBase64(parts[1]!);
  const cipher = fromBase64(parts[2]!);
  const plainBuffer = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, cipher);
  return JSON.parse(new TextDecoder().decode(plainBuffer)) as T;
}

export async function hmacSha256Base64(keyStr: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(keyStr),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return toBase64(new Uint8Array(sig));
}

export async function hmacSha256Hex(keyStr: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(keyStr),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, '0')).join('');
}

function maskSecretString(value?: string): string | undefined {
  if (!value) return undefined;
  if (value.length <= 8) return '****';
  return `${value.slice(0, 4)}****${value.slice(-4)}`;
}

function maskUrl(raw?: string): string | undefined {
  if (!raw) return undefined;
  try {
    const u = new URL(raw);
    const segments = u.pathname.split('/').filter(Boolean);
    if (segments.length === 0) return u.origin;
    const last = segments[segments.length - 1]!;
    const maskedLast = last.length <= 8 ? '****' : `****${last.slice(-4)}`;
    return `${u.origin}/${segments[0]}/.../${maskedLast}`;
  } catch {
    return maskSecretString(raw);
  }
}

/**
 * Produces a redacted summary of a channel configuration safe to return to Web/App UIs.
 */
export function maskChannelConfig(
  type: ChannelType,
  config: Record<string, unknown>,
): Record<string, unknown> {
  switch (type) {
    case 'feishu':
      return {
        webhookUrl: maskUrl(String(config.webhookUrl ?? '')),
        hasSecret: Boolean(config.secret),
      };
    case 'dingtalk':
      return {
        webhookUrl: maskUrl(String(config.webhookUrl ?? '')),
        hasSecret: Boolean(config.secret),
      };
    case 'wecom':
      return {
        webhookUrl: maskUrl(String(config.webhookUrl ?? '')),
      };
    case 'telegram':
      return {
        botToken: maskSecretString(String(config.botToken ?? '')),
        chatId: config.chatId,
        apiBaseUrl: config.apiBaseUrl,
      };
    case 'discord':
      return {
        webhookUrl: maskUrl(String(config.webhookUrl ?? '')),
        username: config.username,
      };
    case 'slack':
      return {
        webhookUrl: maskUrl(String(config.webhookUrl ?? '')),
      };
    case 'bark':
      return {
        serverUrl: config.serverUrl,
        deviceKey: maskSecretString(String(config.deviceKey ?? '')),
        group: config.group,
        sound: config.sound,
      };
    case 'email':
      return {
        to: config.to,
        from: config.from,
        hasCustomResendKey: Boolean(config.resendApiKey),
      };
    case 'web_push':
      return {
        endpoint: maskUrl(String(config.endpoint ?? '')),
        vapidSubject: config.vapidSubject,
        hasCustomVapidKey: Boolean(config.vapidPrivateKey),
      };
    case 'webhook':
      return {
        url: maskUrl(String(config.url ?? '')),
        method: config.method ?? 'POST',
        hasSecret: Boolean(config.secret),
        headerKeys: config.headers && typeof config.headers === 'object' ? Object.keys(config.headers) : [],
        hasBodyTemplate: Boolean(config.bodyTemplate),
      };
  }
}
