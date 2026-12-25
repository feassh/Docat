import { slackConfigSchema } from '@docat/shared';
import type { z } from 'zod';
import { assertSafeExternalUrl } from '../ssrf.js';
import type { ChannelAdapter, SendResult } from '../types.js';

export type SlackConfig = z.infer<typeof slackConfigSchema>;

export const slackAdapter: ChannelAdapter<SlackConfig> = {
  type: 'slack',

  validateConfig(raw, ctx) {
    const parsed = slackConfigSchema.parse(raw);
    assertSafeExternalUrl(parsed.webhookUrl, {
      selfOrigins: ctx?.selfOrigins,
      allowInsecureLocalhost: ctx?.allowInsecureLocalhost,
    });
    return parsed;
  },

  async send(config, payload, ctx): Promise<SendResult> {
    const fetchFn = ctx?.fetchImpl ?? fetch;
    assertSafeExternalUrl(config.webhookUrl, {
      selfOrigins: ctx?.selfOrigins,
      allowInsecureLocalhost: ctx?.allowInsecureLocalhost,
    });

    const timeStr = new Intl.DateTimeFormat('zh-CN', {
      timeZone: payload.timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(payload.scheduledAt));

    const blocks: Array<Record<string, unknown>> = [
      {
        type: 'header',
        text: { type: 'plain_text', text: `⏰ ${payload.title}`, emoji: true },
      },
      {
        type: 'section',
        text: { type: 'mrkdwn', text: payload.body || '您有一条 Docat 日程提醒已到期。' },
      },
      {
        type: 'context',
        elements: [{ type: 'mrkdwn', text: `计划时间：*${timeStr}* (${payload.timezone})` }],
      },
    ];

    if (payload.docLink) {
      blocks.push({
        type: 'actions',
        elements: [
          {
            type: 'button',
            text: { type: 'plain_text', text: `📄 打开文档：${payload.docLink.docTitle}`, emoji: true },
            url: payload.docLink.webUrl,
            style: 'primary',
          },
        ],
      });
    }

    try {
      const res = await fetchFn(config.webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: `⏰ ${payload.title}`,
          blocks,
        }),
        signal: AbortSignal.timeout(8000),
      });

      const text = (await res.text()).slice(0, 500);
      if (!res.ok) {
        return {
          ok: false,
          statusCode: res.status,
          retryable: res.status >= 500 || res.status === 429,
          errorMessage: `Slack HTTP ${res.status}: ${text}`,
          responsePreview: text,
        };
      }
      return { ok: true, statusCode: res.status, retryable: false, responsePreview: text };
    } catch (err) {
      return {
        ok: false,
        retryable: true,
        errorMessage: err instanceof Error ? err.message : 'Slack network error',
      };
    }
  },
};
