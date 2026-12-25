import { emailChannelConfigSchema } from '@docat/shared';
import type { z } from 'zod';
import type { AdapterRuntimeContext, ChannelAdapter, NotificationPayload, SendResult } from '../types.js';

export type EmailChannelConfig = z.infer<typeof emailChannelConfigSchema>;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export const emailAdapter: ChannelAdapter<EmailChannelConfig> = {
  type: 'email',

  validateConfig(raw) {
    return emailChannelConfigSchema.parse(raw);
  },

  async send(config, payload, ctx): Promise<SendResult> {
    const fetchFn = ctx?.fetchImpl ?? fetch;
    const apiKey = config.resendApiKey || ctx?.defaultResendApiKey;
    const from = config.from || ctx?.defaultEmailFrom || 'Docat <noreply@docat.app>';

    if (!apiKey) {
      return {
        ok: false,
        retryable: false,
        errorMessage: '未配置 Resend API Key（请在渠道或服务端环境变量中配置 RESEND_API_KEY）',
      };
    }

    const timeStr = new Intl.DateTimeFormat('zh-CN', {
      timeZone: payload.timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(payload.scheduledAt));

    const docBlockHtml = payload.docLink
      ? `<p style="margin-top:20px;"><a href="${escapeHtml(payload.docLink.webUrl)}" style="display:inline-block;padding:10px 18px;background:#111827;color:#ffffff;text-decoration:none;border-radius:8px;font-weight:500;">打开关联文档：${escapeHtml(payload.docLink.docTitle)}</a></p>`
      : '';

    const html = `
      <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:560px;margin:0 auto;padding:24px;background:#ffffff;border:1px solid #e5e7eb;border-radius:12px;">
        <div style="font-size:12px;color:#6b7280;margin-bottom:8px;">Docat 日程提醒</div>
        <h2 style="margin:0 0 12px;font-size:20px;color:#111827;">⏰ ${escapeHtml(payload.title)}</h2>
        <p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#374151;white-space:pre-line;">${escapeHtml(payload.body || '您设定的日程提醒已到期。')}</p>
        <div style="font-size:13px;color:#6b7280;background:#f9fafb;padding:10px 12px;border-radius:8px;">
          计划时间：${escapeHtml(timeStr)} (${escapeHtml(payload.timezone)})
        </div>
        ${docBlockHtml}
      </div>
    `.trim();

    const text = [
      `[Docat 提醒] ${payload.title}`,
      '',
      payload.body || '您设定的日程提醒已到期。',
      `计划时间：${timeStr} (${payload.timezone})`,
      payload.docLink ? `关联文档：${payload.docLink.docTitle} (${payload.docLink.webUrl})` : '',
    ]
      .filter(Boolean)
      .join('\n');

    try {
      const res = await fetchFn('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from,
          to: [config.to],
          subject: `⏰ ${payload.title}`,
          html,
          text,
        }),
        signal: AbortSignal.timeout(8000),
      });

      const resText = (await res.text()).slice(0, 500);
      if (!res.ok) {
        return {
          ok: false,
          statusCode: res.status,
          retryable: res.status >= 500 || res.status === 429,
          errorMessage: `Resend HTTP ${res.status}: ${resText}`,
          responsePreview: resText,
        };
      }
      return { ok: true, statusCode: res.status, retryable: false, responsePreview: resText };
    } catch (err) {
      return {
        ok: false,
        retryable: true,
        errorMessage: err instanceof Error ? err.message : 'Email network error',
      };
    }
  },
};
