import { discordConfigSchema } from '@docat/shared';
import type { z } from 'zod';
import { assertSafeExternalUrl } from '../ssrf.js';
import type { ChannelAdapter, SendResult } from '../types.js';

export type DiscordConfig = z.infer<typeof discordConfigSchema>;

export const discordAdapter: ChannelAdapter<DiscordConfig> = {
  type: 'discord',

  validateConfig(raw, ctx) {
    const parsed = discordConfigSchema.parse(raw);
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

    const color =
      payload.priority === 'high' ? 0xef4444 : payload.priority === 'low' ? 0x9ca3af : 0x3b82f6;

    const embed: Record<string, unknown> = {
      title: `⏰ ${payload.title}`,
      description: payload.body || '您有一条 Docat 日程提醒已到期。',
      color,
      timestamp: new Date(payload.scheduledAt).toISOString(),
      footer: { text: `Docat · ${payload.timezone}` },
    };

    if (payload.docLink) {
      embed.url = payload.docLink.webUrl;
      embed.fields = [
        {
          name: '关联文档',
          value: `[${payload.docLink.docTitle}](${payload.docLink.webUrl})`,
          inline: false,
        },
      ];
    }

    try {
      const res = await fetchFn(config.webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: config.username || 'Docat 提醒助手',
          embeds: [embed],
        }),
        signal: AbortSignal.timeout(8000),
      });

      const text = (await res.text()).slice(0, 500);
      if (!res.ok) {
        return {
          ok: false,
          statusCode: res.status,
          retryable: res.status >= 500 || res.status === 429,
          errorMessage: `Discord HTTP ${res.status}: ${text}`,
          responsePreview: text,
        };
      }
      return { ok: true, statusCode: res.status, retryable: false, responsePreview: text };
    } catch (err) {
      return {
        ok: false,
        retryable: true,
        errorMessage: err instanceof Error ? err.message : 'Discord network error',
      };
    }
  },
};
