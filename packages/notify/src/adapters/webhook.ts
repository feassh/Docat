import { webhookConfigSchema } from '@docat/shared';
import type { z } from 'zod';
import { hmacSha256Hex } from '../crypto.js';
import { assertSafeExternalUrl } from '../ssrf.js';
import type { AdapterRuntimeContext, ChannelAdapter, NotificationPayload, SendResult } from '../types.js';

export type WebhookConfig = z.infer<typeof webhookConfigSchema>;

function renderTemplate(template: string, payload: NotificationPayload): string {
  const vars: Record<string, string> = {
    reminderId: payload.reminderId,
    title: payload.title,
    body: payload.body,
    priority: payload.priority,
    timezone: payload.timezone,
    scheduledAt: new Date(payload.scheduledAt).toISOString(),
    url: payload.docLink?.webUrl ?? '',
    docTitle: payload.docLink?.docTitle ?? '',
  };

  return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, key: string) => {
    const val = vars[key] ?? '';
    // Escape safely for JSON string embedding
    return JSON.stringify(val).slice(1, -1);
  });
}

export const webhookAdapter: ChannelAdapter<WebhookConfig> = {
  type: 'webhook',

  validateConfig(raw, ctx) {
    const parsed = webhookConfigSchema.parse(raw);
    assertSafeExternalUrl(parsed.url, {
      selfOrigins: ctx?.selfOrigins,
      allowInsecureLocalhost: ctx?.allowInsecureLocalhost,
    });
    return parsed;
  },

  async send(config, payload, ctx): Promise<SendResult> {
    assertSafeExternalUrl(config.url, {
      selfOrigins: ctx?.selfOrigins,
      allowInsecureLocalhost: ctx?.allowInsecureLocalhost,
    });

    const fetchFn = ctx?.fetchImpl ?? fetch;
    const rawBody = config.bodyTemplate
      ? renderTemplate(config.bodyTemplate, payload)
      : JSON.stringify({
          event: 'reminder.triggered',
          reminder: {
            id: payload.reminderId,
            title: payload.title,
            body: payload.body,
            priority: payload.priority,
            scheduledAt: payload.scheduledAt,
            scheduledAtIso: new Date(payload.scheduledAt).toISOString(),
            timezone: payload.timezone,
            docLink: payload.docLink ?? null,
          },
        });

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'User-Agent': 'Docat-Notify/1.0',
      ...(config.headers ?? {}),
    };

    if (config.secret) {
      const sig = await hmacSha256Hex(config.secret, rawBody);
      headers['X-Docat-Signature'] = `sha256=${sig}`;
    }

    try {
      const res = await fetchFn(config.url, {
        method: config.method ?? 'POST',
        headers,
        body: rawBody,
        signal: AbortSignal.timeout(8000),
      });

      const text = (await res.text()).slice(0, 500);
      if (!res.ok) {
        return {
          ok: false,
          statusCode: res.status,
          retryable: res.status >= 500 || res.status === 429,
          errorMessage: `Webhook HTTP ${res.status}: ${text}`,
          responsePreview: text,
        };
      }
      return { ok: true, statusCode: res.status, retryable: false, responsePreview: text };
    } catch (err) {
      return {
        ok: false,
        retryable: true,
        errorMessage: err instanceof Error ? err.message : 'Webhook network error',
      };
    }
  },
};
