import { telegramConfigSchema } from '@docat/shared';
import type { z } from 'zod';
import { assertSafeExternalUrl } from '../ssrf.js';
import type { AdapterRuntimeContext, ChannelAdapter, NotificationPayload, SendResult } from '../types.js';

export type TelegramConfig = z.infer<typeof telegramConfigSchema>;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export const telegramAdapter: ChannelAdapter<TelegramConfig> = {
  type: 'telegram',

  validateConfig(raw, ctx) {
    const parsed = telegramConfigSchema.parse(raw);
    if (parsed.apiBaseUrl) {
      assertSafeExternalUrl(parsed.apiBaseUrl, {
        selfOrigins: ctx?.selfOrigins,
        allowInsecureLocalhost: ctx?.allowInsecureLocalhost,
      });
    }
    return parsed;
  },

  async send(config, payload, ctx): Promise<SendResult> {
    const fetchFn = ctx?.fetchImpl ?? fetch;
    const base = (config.apiBaseUrl ?? 'https://api.telegram.org').replace(/\/$/, '');
    const endpoint = `${base}/bot${config.botToken}/sendMessage`;

    const timeStr = new Intl.DateTimeFormat('zh-CN', {
      timeZone: payload.timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(payload.scheduledAt));

    const lines = [
      `<b>⏰ ${escapeHtml(payload.title)}</b>`,
      payload.body ? `\n${escapeHtml(payload.body)}` : '',
      `\n<i>时间：${escapeHtml(timeStr)} (${escapeHtml(payload.timezone)})</i>`,
    ].filter(Boolean);

    const body: Record<string, unknown> = {
      chat_id: config.chatId,
      text: lines.join('\n'),
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    };

    if (payload.docLink) {
      body.reply_markup = {
        inline_keyboard: [
          [
            {
              text: `📄 打开文档：${payload.docLink.docTitle}`,
              url: payload.docLink.webUrl,
            },
          ],
        ],
      };
    }

    try {
      const res = await fetchFn(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(8000),
      });

      const text = (await res.text()).slice(0, 500);
      if (!res.ok) {
        return {
          ok: false,
          statusCode: res.status,
          retryable: res.status >= 500 || res.status === 429,
          errorMessage: `Telegram HTTP ${res.status}: ${text}`,
          responsePreview: text,
        };
      }
      return { ok: true, statusCode: res.status, retryable: false, responsePreview: text };
    } catch (err) {
      return {
        ok: false,
        retryable: true,
        errorMessage: err instanceof Error ? err.message : 'Telegram network error',
      };
    }
  },
};
