import { barkConfigSchema } from '@docat/shared';
import type { z } from 'zod';
import { assertSafeExternalUrl } from '../ssrf.js';
import type { AdapterRuntimeContext, ChannelAdapter, NotificationPayload, SendResult } from '../types.js';

export type BarkConfig = z.infer<typeof barkConfigSchema>;

export const barkAdapter: ChannelAdapter<BarkConfig> = {
  type: 'bark',

  validateConfig(raw, ctx) {
    const parsed = barkConfigSchema.parse(raw);
    assertSafeExternalUrl(parsed.serverUrl, {
      selfOrigins: ctx?.selfOrigins,
      allowInsecureLocalhost: ctx?.allowInsecureLocalhost,
    });
    return parsed;
  },

  async send(config, payload, ctx): Promise<SendResult> {
    const fetchFn = ctx?.fetchImpl ?? fetch;
    const endpoint = `${config.serverUrl.replace(/\/$/, '')}/push`;

    const reqBody: Record<string, unknown> = {
      device_key: config.deviceKey,
      title: `⏰ ${payload.title}`,
      body: payload.body || '日程提醒已到期',
      group: config.group || 'Docat',
      level: payload.priority === 'high' ? 'timeSensitive' : payload.priority === 'low' ? 'passive' : 'active',
    };
    if (config.sound) reqBody.sound = config.sound;
    if (payload.docLink) reqBody.url = payload.docLink.webUrl;

    try {
      const res = await fetchFn(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify(reqBody),
        signal: AbortSignal.timeout(8000),
      });

      const text = (await res.text()).slice(0, 500);
      if (!res.ok) {
        return {
          ok: false,
          statusCode: res.status,
          retryable: res.status >= 500 || res.status === 429,
          errorMessage: `Bark HTTP ${res.status}: ${text}`,
          responsePreview: text,
        };
      }
      return { ok: true, statusCode: res.status, retryable: false, responsePreview: text };
    } catch (err) {
      return {
        ok: false,
        retryable: true,
        errorMessage: err instanceof Error ? err.message : 'Bark network error',
      };
    }
  },
};
