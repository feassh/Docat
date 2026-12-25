import { feishuConfigSchema } from '@docat/shared';
import type { z } from 'zod';
import { hmacSha256Base64 } from '../crypto.js';
import { assertSafeExternalUrl } from '../ssrf.js';
import type { AdapterRuntimeContext, ChannelAdapter, NotificationPayload, SendResult } from '../types.js';

export type FeishuConfig = z.infer<typeof feishuConfigSchema>;

function formatTime(ms: number, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString();
  }
}

export const feishuAdapter: ChannelAdapter<FeishuConfig> = {
  type: 'feishu',

  validateConfig(raw, ctx) {
    const parsed = feishuConfigSchema.parse(raw);
    assertSafeExternalUrl(parsed.webhookUrl, {
      selfOrigins: ctx?.selfOrigins,
      allowInsecureLocalhost: ctx?.allowInsecureLocalhost,
    });
    return parsed;
  },

  async send(config, payload, ctx): Promise<SendResult> {
    const fetchFn = ctx?.fetchImpl ?? fetch;
    const headerTemplate =
      payload.priority === 'high' ? 'red' : payload.priority === 'low' ? 'grey' : 'blue';

    const elements: Array<Record<string, unknown>> = [
      {
        tag: 'markdown',
        content: [
          payload.body || '您有一条日程提醒已到期。',
          '',
          `**计划时间**：${formatTime(payload.scheduledAt, payload.timezone)} (${payload.timezone})`,
        ].join('\n'),
      },
    ];

    if (payload.docLink) {
      elements.push({
        tag: 'action',
        actions: [
          {
            tag: 'button',
            text: { tag: 'plain_text', content: `查看关联文档：${payload.docLink.docTitle}` },
            type: 'primary',
            url: payload.docLink.webUrl,
          },
        ],
      });
    }

    const bodyObj: Record<string, unknown> = {
      msg_type: 'interactive',
      card: {
        header: {
          title: { tag: 'plain_text', content: `⏰ ${payload.title}` },
          template: headerTemplate,
        },
        elements,
      },
    };

    if (config.secret) {
      const timestamp = Math.floor(Date.now() / 1000).toString();
      // Feishu Bot Webhook signing spec: HMAC-SHA256 with key = `${timestamp}\n${secret}`, empty message
      const sign = await hmacSha256Base64(`${timestamp}\n${config.secret}`, '');
      bodyObj.timestamp = timestamp;
      bodyObj.sign = sign;
    }

    try {
      const res = await fetchFn(config.webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyObj),
        signal: AbortSignal.timeout(8000),
      });

      const text = (await res.text()).slice(0, 500);
      if (!res.ok) {
        return {
          ok: false,
          statusCode: res.status,
          retryable: res.status >= 500 || res.status === 429,
          errorMessage: `Feishu HTTP ${res.status}: ${text}`,
          responsePreview: text,
        };
      }

      // Feishu returns HTTP 200 even on business errors with { code: non-zero, msg }
      try {
        const json = JSON.parse(text) as { code?: number; StatusCode?: number; msg?: string };
        const code = json.code ?? json.StatusCode ?? 0;
        if (code !== 0) {
          return {
            ok: false,
            statusCode: res.status,
            retryable: false,
            errorMessage: `Feishu error ${code}: ${json.msg ?? text}`,
            responsePreview: text,
          };
        }
      } catch {
        // Ignore non-JSON body on 2xx
      }

      return { ok: true, statusCode: res.status, retryable: false, responsePreview: text };
    } catch (err) {
      return {
        ok: false,
        retryable: true,
        errorMessage: err instanceof Error ? err.message : 'Feishu network error',
      };
    }
  },
};
