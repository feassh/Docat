import { describe, expect, it } from 'vitest';
import {
  assertSafeExternalUrl,
  decryptJson,
  dispatchNotification,
  encryptJson,
  maskChannelConfig,
} from '../src/index.js';

const samplePayload = {
  reminderId: 'rem-1',
  title: '周五项目复盘',
  body: '检查 Cloudflare D1 读写配额',
  scheduledAt: Date.UTC(2026, 0, 9, 9, 0, 0),
  timezone: 'Asia/Shanghai',
  priority: 'high' as const,
  docLink: {
    docId: 'doc-1',
    docTitle: '架构文档',
    webUrl: 'https://docat.app/docs/doc-1',
    deepLink: 'docat://docs/doc-1',
  },
};

describe('@docat/notify', () => {
  it('encrypts and decrypts channel configs with AES-256-GCM', async () => {
    const secret = 'test-master-secret-key-32bytes';
    const raw = { webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/abc', secret: 's3cr3t' };
    const enc = await encryptJson(raw, secret);
    expect(enc.startsWith('v1.')).toBe(true);
    expect(enc).not.toContain('s3cr3t');

    const dec = await decryptJson<typeof raw>(enc, secret);
    expect(dec).toEqual(raw);

    const masked = maskChannelConfig('feishu', dec);
    expect(masked.hasSecret).toBe(true);
    expect(String(masked.webhookUrl)).not.toContain('/abc');
  });

  it('blocks SSRF targets (HTTP, loopback, RFC1918, metadata, self origin)', () => {
    expect(() => assertSafeExternalUrl('http://example.com/hook')).toThrow();
    expect(() => assertSafeExternalUrl('https://127.0.0.1/hook')).toThrow();
    expect(() => assertSafeExternalUrl('https://169.254.169.254/latest')).toThrow();
    expect(() => assertSafeExternalUrl('https://192.168.1.5/hook')).toThrow();
    expect(() => assertSafeExternalUrl('https://[::1]/hook')).toThrow();
    expect(() =>
      assertSafeExternalUrl('https://docat.app/api/hook', { selfOrigins: ['https://docat.app'] }),
    ).toThrow();
    expect(() => assertSafeExternalUrl('https://open.feishu.cn/open-apis/bot/v2/hook/123')).not.toThrow();
  });

  it('dispatches across all 5 Phase 1 adapters cleanly', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const mockFetch: typeof fetch = async (input, init = {}) => {
      calls.push({ url: String(input), init });
      return new Response(JSON.stringify({ code: 0, ok: true }), { status: 200 });
    };

    const feishu = await dispatchNotification(
      'feishu',
      { webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/test', secret: 'my-sec' },
      samplePayload,
      { fetchImpl: mockFetch },
    );
    expect(feishu.ok).toBe(true);
    const feishuBody = JSON.parse(String(calls[0]!.init.body));
    expect(feishuBody.sign).toBeTruthy();
    expect(feishuBody.timestamp).toBeTruthy();

    const tg = await dispatchNotification(
      'telegram',
      { botToken: '1234567890:ABCDEF', chatId: '998877' },
      samplePayload,
      { fetchImpl: mockFetch },
    );
    expect(tg.ok).toBe(true);
    expect(calls[1]!.url).toContain('/sendMessage');

    const bark = await dispatchNotification(
      'bark',
      { serverUrl: 'https://api.day.app', deviceKey: 'bark-key-1234', group: 'Docat' },
      samplePayload,
      { fetchImpl: mockFetch },
    );
    expect(bark.ok).toBe(true);
    const barkBody = JSON.parse(String(calls[2]!.init.body));
    expect(barkBody.level).toBe('timeSensitive');

    const email = await dispatchNotification(
      'email',
      { to: 'user@example.com' },
      samplePayload,
      { fetchImpl: mockFetch, defaultResendApiKey: 're_test_key' },
    );
    expect(email.ok).toBe(true);
    expect(calls[3]!.url).toBe('https://api.resend.com/emails');

    const hook = await dispatchNotification(
      'webhook',
      {
        url: 'https://hooks.example.com/docat',
        method: 'POST',
        secret: 'whsec_123',
        bodyTemplate: '{"msg":"{{title}}"}',
      },
      samplePayload,
      { fetchImpl: mockFetch },
    );
    expect(hook.ok).toBe(true);
    const hookHeaders = calls[4]!.init.headers as Record<string, string>;
    expect(hookHeaders['X-Docat-Signature']).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(calls[4]!.init.body).toBe('{"msg":"周五项目复盘"}');
  });

  it('dispatches across all 5 Phase 2 adapters (DingTalk, WeCom, Discord, Slack, Web Push VAPID)', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const mockFetch: typeof fetch = async (input, init = {}) => {
      calls.push({ url: String(input), init });
      return new Response(JSON.stringify({ errcode: 0, ok: true }), { status: 200 });
    };

    const dt = await dispatchNotification(
      'dingtalk',
      { webhookUrl: 'https://oapi.dingtalk.com/robot/send?access_token=abc', secret: 'SEC_test' },
      samplePayload,
      { fetchImpl: mockFetch },
    );
    expect(dt.ok).toBe(true);
    expect(calls[0]!.url).toContain('timestamp=');
    expect(calls[0]!.url).toContain('sign=');

    const wc = await dispatchNotification(
      'wecom',
      { webhookUrl: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test-key' },
      samplePayload,
      { fetchImpl: mockFetch },
    );
    expect(wc.ok).toBe(true);
    expect(String(calls[1]!.init.body)).toContain('"msgtype":"markdown"');

    const dc = await dispatchNotification(
      'discord',
      { webhookUrl: 'https://discord.com/api/webhooks/123/token', username: 'Docat' },
      samplePayload,
      { fetchImpl: mockFetch },
    );
    expect(dc.ok).toBe(true);
    expect(String(calls[2]!.init.body)).toContain('"embeds"');

    const sl = await dispatchNotification(
      'slack',
      { webhookUrl: 'https://hooks.slack.com/services/T00/B00/XXX' },
      samplePayload,
      { fetchImpl: mockFetch },
    );
    expect(sl.ok).toBe(true);
    expect(String(calls[3]!.init.body)).toContain('"blocks"');

    // Generate real ephemeral P-256 keys to exercise RFC 8292 VAPID + RFC 8291 aes128gcm
    const toB64Url = (buf: ArrayBuffer) => {
      let s = '';
      const bytes = new Uint8Array(buf);
      for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]!);
      return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    };
    const vapidPair = (await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify'],
    )) as CryptoKeyPair;
    const vapidPubRaw = await crypto.subtle.exportKey('raw', vapidPair.publicKey);
    const vapidPrivJwk = await crypto.subtle.exportKey('jwk', vapidPair.privateKey);

    const uaPair = (await crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveBits'],
    )) as CryptoKeyPair;
    const uaPubRaw = await crypto.subtle.exportKey('raw', uaPair.publicKey);
    const authSecret = new Uint8Array(16);
    crypto.getRandomValues(authSecret);

    const wp = await dispatchNotification(
      'web_push',
      {
        endpoint: 'https://fcm.googleapis.com/fcm/send/sample-sub',
        p256dh: toB64Url(uaPubRaw),
        auth: toB64Url(authSecret.buffer),
        vapidSubject: 'mailto:admin@docat.app',
        vapidPublicKey: toB64Url(vapidPubRaw),
        vapidPrivateKey: vapidPrivJwk.d!,
      },
      samplePayload,
      { fetchImpl: mockFetch },
    );
    expect(wp.ok).toBe(true);
    const wpHeaders = calls[4]!.init.headers as Record<string, string>;
    expect(wpHeaders.Authorization).toMatch(/^vapid t=.+, k=.+$/);
    expect(wpHeaders['Content-Encoding']).toBe('aes128gcm');
  });
});
