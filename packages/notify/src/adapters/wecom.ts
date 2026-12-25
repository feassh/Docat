import { wecomConfigSchema } from '@docat/shared';
import type { z } from 'zod';
import { assertSafeExternalUrl } from '../ssrf.js';
import type { ChannelAdapter, SendResult } from '../types.js';

export type WecomConfig = z.infer<typeof wecomConfigSchema>;

export const wecomAdapter: ChannelAdapter<WecomConfig> = {
  type: 'wecom',

  validateConfig(raw, ctx) {
    const parsed = wecomConfigSchema.parse(raw);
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

    const content = [
      `## ⏰ ${payload.title}`,
      payload.body || '您有一条日程提醒已到期。',
      `> 计划时间：<font color="comment">${timeStr} (${payload.timezone})</font>`,
      payload.docLink ? `> 关联文档：[${payload.docLink.docTitle}](${payload.docLink.webUrl})` : '',
    ]
      .filter(Boolean)
      .join('\n');

    try {
      const res = await fetchFn(config.webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          msgtype: 'markdown',
          markdown: { content },
        }),
        signal: AbortSignal.timeout(8000),
      });

      const text = (await res.text()).slice(0, 500);
      if (!res.ok) {
        return {
          ok: false,
          statusCode: res.status,
          retryable: res.status >= 500 || res.status === 429,
          errorMessage: `WeCom HTTP ${res.status}: ${text}`,
          responsePreview: text,
        };
      }

      try {
        const json = JSON.parse(text) as { errcode?: number; errmsg?: string };
        if (json.errcode && json.errcode !== 0) {
          return {
            ok: false,
            statusCode: res.status,
            retryable: false,
            errorMessage: `WeCom error ${json.errcode}: ${json.errmsg ?? text}`,
            responsePreview: text,
          };
        }
      } catch {
        // ignore
      }

      return { ok: true, statusCode: res.status, retryable: false, responsePreview: text };
    } catch (err) {
      return {
        ok: false,
        retryable: true,
        errorMessage: err instanceof Error ? err.message : 'WeCom network error',
      };
    }
  },
};
