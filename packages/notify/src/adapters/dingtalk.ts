import { dingtalkConfigSchema } from '@docat/shared';
import type { z } from 'zod';
import { hmacSha256Base64 } from '../crypto.js';
import { assertSafeExternalUrl } from '../ssrf.js';
import type { ChannelAdapter, SendResult } from '../types.js';

export type DingtalkConfig = z.infer<typeof dingtalkConfigSchema>;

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

export const dingtalkAdapter: ChannelAdapter<DingtalkConfig> = {
  type: 'dingtalk',

  validateConfig(raw, ctx) {
    const parsed = dingtalkConfigSchema.parse(raw);
    assertSafeExternalUrl(parsed.webhookUrl, {
      selfOrigins: ctx?.selfOrigins,
      allowInsecureLocalhost: ctx?.allowInsecureLocalhost,
    });
    return parsed;
  },

  async send(config, payload, ctx): Promise<SendResult> {
    const fetchFn = ctx?.fetchImpl ?? fetch;
    const url = assertSafeExternalUrl(config.webhookUrl, {
      selfOrigins: ctx?.selfOrigins,
      allowInsecureLocalhost: ctx?.allowInsecureLocalhost,
    });

    if (config.secret) {
      const timestamp = String(Date.now());
      // DingTalk signing spec: HMAC-SHA256(key=secret, msg=`${timestamp}\n${secret}`), base64 + URL-encode
      const sign = await hmacSha256Base64(config.secret, `${timestamp}\n${config.secret}`);
      url.searchParams.set('timestamp', timestamp);
      url.searchParams.set('sign', sign);
    }

    const lines = [
      `### ⏰ ${payload.title}`,
      '',
      payload.body || '您有一条日程提醒已到期。',
      '',
      `> 计划时间：${formatTime(payload.scheduledAt, payload.timezone)} (${payload.timezone})`,
      payload.docLink ? `\n[📄 打开关联文档：${payload.docLink.docTitle}](${payload.docLink.webUrl})` : '',
    ].filter((l) => l !== '');

    try {
      const res = await fetchFn(url.toString(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          msgtype: 'markdown',
          markdown: {
            title: `⏰ ${payload.title}`,
            text: lines.join('\n'),
          },
        }),
        signal: AbortSignal.timeout(8000),
      });

      const text = (await res.text()).slice(0, 500);
      if (!res.ok) {
        return {
          ok: false,
          statusCode: res.status,
          retryable: res.status >= 500 || res.status === 429,
          errorMessage: `DingTalk HTTP ${res.status}: ${text}`,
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
            errorMessage: `DingTalk error ${json.errcode}: ${json.errmsg ?? text}`,
            responsePreview: text,
          };
        }
      } catch {
        // ignore non-json
      }

      return { ok: true, statusCode: res.status, retryable: false, responsePreview: text };
    } catch (err) {
      return {
        ok: false,
        retryable: true,
        errorMessage: err instanceof Error ? err.message : 'DingTalk network error',
      };
    }
  },
};
