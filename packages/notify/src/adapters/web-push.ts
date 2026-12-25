import { webPushConfigSchema } from '@docat/shared';
import type { z } from 'zod';
import { assertSafeExternalUrl } from '../ssrf.js';
import type { ChannelAdapter, SendResult } from '../types.js';

export type WebPushConfig = z.infer<typeof webPushConfigSchema>;

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(input: string): Uint8Array<ArrayBuffer> {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function concatBytes(...arrays: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = arrays.reduce((sum, a) => sum + a.byteLength, 0);
  const out = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const arr of arrays) {
    out.set(arr, offset);
    offset += arr.byteLength;
  }
  return out;
}

async function hkdf(
  salt: Uint8Array<ArrayBuffer>,
  ikm: Uint8Array<ArrayBuffer>,
  info: Uint8Array<ArrayBuffer>,
  length: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const prkKey = await crypto.subtle.importKey('raw', salt, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const prk = new Uint8Array(await crypto.subtle.sign('HMAC', prkKey, ikm));
  const expandKey = await crypto.subtle.importKey('raw', prk, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const okm = new Uint8Array(await crypto.subtle.sign('HMAC', expandKey, concatBytes(info, new Uint8Array([1]))));
  const out = new Uint8Array(new ArrayBuffer(length));
  out.set(okm.subarray(0, length));
  return out;
}

/**
 * RFC 8292 VAPID ES256 JWT using pure Web Crypto (zero Node deps).
 * Accepts raw uncompressed 65-byte P-256 public key + 32-byte private key in base64url.
 */
async function signVapidJwt(params: {
  audience: string;
  subject: string;
  vapidPublicKeyB64: string;
  vapidPrivateKeyB64: string;
}): Promise<string> {
  const pubBytes = fromBase64Url(params.vapidPublicKeyB64);
  if (pubBytes.length !== 65 || pubBytes[0] !== 0x04) {
    throw new Error('VAPID 公钥必须为 65 字节未压缩 P-256 公钥 (Base64URL)');
  }
  const x = toBase64Url(pubBytes.subarray(1, 33));
  const y = toBase64Url(pubBytes.subarray(33, 65));

  const jwk: JsonWebKey = {
    kty: 'EC',
    crv: 'P-256',
    x,
    y,
    d: params.vapidPrivateKeyB64,
  };

  const privateKey = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );

  const enc = new TextEncoder();
  const header = toBase64Url(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  const claims = toBase64Url(
    enc.encode(JSON.stringify({ aud: params.audience, exp, sub: params.subject })),
  );
  const input = `${header}.${claims}`;
  const sig = new Uint8Array(
    await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, enc.encode(input)),
  );
  return `${input}.${toBase64Url(sig)}`;
}

/**
 * RFC 8291 (`aes128gcm`) Web Push Payload Encryption via Web Crypto ECDH + HKDF + AES-128-GCM.
 */
async function encryptWebPushPayload(
  plaintext: Uint8Array,
  clientPublicKeyB64: string,
  authSecretB64: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const uaPublicBytes = fromBase64Url(clientPublicKeyB64);
  const authSecret = fromBase64Url(authSecretB64);

  const uaPublicKey = await crypto.subtle.importKey(
    'raw',
    uaPublicBytes,
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    [],
  );

  const ephemeral = (await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits'],
  )) as CryptoKeyPair;

  const asPublicBytes = new Uint8Array(
    await crypto.subtle.exportKey('raw', ephemeral.publicKey),
  );
  const ecdhBits = new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'ECDH', public: uaPublicKey }, ephemeral.privateKey, 256),
  );

  const enc = new TextEncoder();
  const keyInfo = concatBytes(enc.encode('WebPush: info\0'), uaPublicBytes, asPublicBytes);
  const ikm = await hkdf(authSecret, ecdhBits, keyInfo, 32);

  const salt = new Uint8Array(new ArrayBuffer(16));
  crypto.getRandomValues(salt);

  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);

  const aesKey = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
  const paddedPlaintext = concatBytes(plaintext, new Uint8Array([2])); // 0x02 final record delimiter
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aesKey, paddedPlaintext),
  );

  // aes128gcm header: salt (16) || rs (4, big-endian 4096) || idlen (1, 65) || keyid (65)
  const header = new Uint8Array(new ArrayBuffer(16 + 4 + 1 + asPublicBytes.length));
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096, false);
  header[20] = asPublicBytes.length;
  header.set(asPublicBytes, 21);

  return concatBytes(header, ciphertext);
}

export const webPushAdapter: ChannelAdapter<WebPushConfig> = {
  type: 'web_push',

  validateConfig(raw, ctx) {
    const parsed = webPushConfigSchema.parse(raw);
    assertSafeExternalUrl(parsed.endpoint, {
      selfOrigins: ctx?.selfOrigins,
      allowInsecureLocalhost: ctx?.allowInsecureLocalhost,
    });
    return parsed;
  },

  async send(config, payload, ctx): Promise<SendResult> {
    const fetchFn = ctx?.fetchImpl ?? fetch;
    const url = assertSafeExternalUrl(config.endpoint, {
      selfOrigins: ctx?.selfOrigins,
      allowInsecureLocalhost: ctx?.allowInsecureLocalhost,
    });

    const vapidPublicKey = config.vapidPublicKey || ctx?.defaultVapidPublicKey;
    const vapidPrivateKey = config.vapidPrivateKey || ctx?.defaultVapidPrivateKey;
    const vapidSubject = config.vapidSubject || ctx?.defaultVapidSubject || 'mailto:noreply@docat.app';

    if (!vapidPublicKey || !vapidPrivateKey) {
      return {
        ok: false,
        retryable: false,
        errorMessage: '未配置 VAPID 公私钥（请在渠道或服务端环境变量中设置 VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY）',
      };
    }

    try {
      const jwt = await signVapidJwt({
        audience: url.origin,
        subject: vapidSubject,
        vapidPublicKeyB64: vapidPublicKey,
        vapidPrivateKeyB64: vapidPrivateKey,
      });

      const bodyJson = JSON.stringify({
        title: `⏰ ${payload.title}`,
        body: payload.body || '您有一条 Docat 日程提醒已到期',
        url: payload.docLink?.webUrl ?? '/',
        reminderId: payload.reminderId,
        scheduledAt: payload.scheduledAt,
      });

      const encryptedBody = await encryptWebPushPayload(
        new TextEncoder().encode(bodyJson),
        config.p256dh,
        config.auth,
      );

      const res = await fetchFn(url.toString(), {
        method: 'POST',
        headers: {
          Authorization: `vapid t=${jwt}, k=${vapidPublicKey}`,
          'Content-Type': 'application/octet-stream',
          'Content-Encoding': 'aes128gcm',
          TTL: '86400',
          Urgency: payload.priority === 'high' ? 'high' : payload.priority === 'low' ? 'low' : 'normal',
        },
        body: encryptedBody,
        signal: AbortSignal.timeout(8000),
      });

      const text = (await res.text()).slice(0, 500);
      if (!res.ok) {
        return {
          ok: false,
          statusCode: res.status,
          retryable: res.status >= 500 || res.status === 429,
          errorMessage: `WebPush HTTP ${res.status}: ${text}`,
          responsePreview: text,
        };
      }
      return { ok: true, statusCode: res.status, retryable: false, responsePreview: text };
    } catch (err) {
      return {
        ok: false,
        retryable: true,
        errorMessage: err instanceof Error ? err.message : 'WebPush encryption/network error',
      };
    }
  },
};
