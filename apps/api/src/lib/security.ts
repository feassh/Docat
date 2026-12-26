import { ErrorCodes } from '@docat/shared';
import type { Context } from 'hono';
import type { AppEnv, Env } from '../env.js';
import { AppError } from './response.js';

export const DEV_DEFAULT_JWT_SECRET = 'dev-jwt-secret-please-change-in-production-32bytes';
export const DEV_DEFAULT_CHANNEL_KEY = 'dev-channel-encryption-key-please-change-in-prod';

/**
 * Returns JWT signing secret. In production (`ENVIRONMENT === 'prod'`),
 * refuses missing, weak, or default placeholder values (fail-fast).
 */
export function getJwtSecret(env: Pick<Env, 'ENVIRONMENT' | 'JWT_SECRET'>): string {
  const val = env.JWT_SECRET?.trim();
  if (env.ENVIRONMENT === 'prod') {
    if (!val || val.length < 16 || val === DEV_DEFAULT_JWT_SECRET) {
      throw new AppError(
        500,
        ErrorCodes.INTERNAL_ERROR,
        '生产环境未正确配置 JWT_SECRET，请通过 Wrangler Secret 设置至少 16 位随机密钥',
      );
    }
    return val;
  }
  return val || DEV_DEFAULT_JWT_SECRET;
}

/**
 * Returns AES-256-GCM master encryption key for notification channel credentials.
 * Fails fast in production if missing or using the dev fallback.
 */
export function getChannelEncryptionKey(
  env: Pick<Env, 'ENVIRONMENT' | 'CHANNEL_ENCRYPTION_KEY'>,
): string {
  const val = env.CHANNEL_ENCRYPTION_KEY?.trim();
  if (env.ENVIRONMENT === 'prod') {
    if (!val || val.length < 16 || val === DEV_DEFAULT_CHANNEL_KEY) {
      throw new AppError(
        500,
        ErrorCodes.INTERNAL_ERROR,
        '生产环境未正确配置 CHANNEL_ENCRYPTION_KEY，请通过 Wrangler Secret 设置强随机密钥',
      );
    }
    return val;
  }
  return val || DEV_DEFAULT_CHANNEL_KEY;
}

export function getClientIp(c: Context<AppEnv>): string {
  const cfIp = c.req.header('CF-Connecting-IP')?.trim();
  if (cfIp) return cfIp.slice(0, 64);
  const xff = c.req.header('X-Forwarded-For')?.split(',')[0]?.trim();
  if (xff) return xff.slice(0, 64);
  return 'unknown';
}

export function getClientUserAgent(c: Context<AppEnv>): string | null {
  const ua = c.req.header('User-Agent')?.trim();
  return ua ? ua.slice(0, 200) : null;
}

/**
 * Atomic D1-backed fixed-window rate limiter.
 * Safe across Cloudflare Workers isolates and local Vitest/Miniflare with zero KV write burn.
 */
export async function enforceRateLimit(
  d1: D1Database,
  key: string,
  options: { max: number; windowMs: number; message?: string },
): Promise<void> {
  const now = Date.now();
  const nextReset = now + options.windowMs;
  const row = await d1
    .prepare(
      `INSERT INTO rate_limits (key, count, reset_at)
       VALUES (?, 1, ?)
       ON CONFLICT(key) DO UPDATE SET
         count = CASE WHEN rate_limits.reset_at <= ? THEN 1 ELSE rate_limits.count + 1 END,
         reset_at = CASE WHEN rate_limits.reset_at <= ? THEN excluded.reset_at ELSE rate_limits.reset_at END
       RETURNING count, reset_at`,
    )
    .bind(key, nextReset, now, now)
    .first<{ count: number; reset_at: number }>();

  const count = Number(row?.count ?? 1);
  const resetAt = Number(row?.reset_at ?? nextReset);
  if (count > options.max) {
    const retryAfterSeconds = Math.max(1, Math.ceil((resetAt - now) / 1000));
    throw new AppError(
      429,
      ErrorCodes.RATE_LIMITED,
      options.message ?? `请求过于频繁，请在 ${retryAfterSeconds} 秒后重试`,
      { retryAfterSeconds },
    );
  }
}

/**
 * Optional Cloudflare Turnstile verification.
 * Enforced automatically whenever `TURNSTILE_SECRET_KEY` is configured in the environment.
 */
export async function verifyTurnstileIfConfigured(
  env: Pick<Env, 'TURNSTILE_SECRET_KEY'>,
  token: string | undefined,
  remoteIp: string,
): Promise<void> {
  const secret = env.TURNSTILE_SECRET_KEY?.trim();
  if (!secret) return;

  if (!token || !token.trim()) {
    throw new AppError(400, ErrorCodes.BAD_REQUEST, '请先完成人机安全验证');
  }

  const form = new URLSearchParams();
  form.set('secret', secret);
  form.set('response', token.trim());
  if (remoteIp && remoteIp !== 'unknown') {
    form.set('remoteip', remoteIp);
  }

  let ok = false;
  try {
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok) {
      const data = (await res.json()) as { success?: boolean };
      ok = Boolean(data.success);
    }
  } catch {
    ok = false;
  }

  if (!ok) {
    throw new AppError(400, ErrorCodes.BAD_REQUEST, '人机验证未通过，请刷新后重试');
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export async function sendPasswordResetEmail(
  env: Pick<Env, 'RESEND_API_KEY' | 'EMAIL_FROM'>,
  params: { to: string; displayName: string; code: string; expiresMinutes: number },
): Promise<boolean> {
  const apiKey = env.RESEND_API_KEY?.trim();
  if (!apiKey) return false;

  const from = env.EMAIL_FROM?.trim() || 'Docat <noreply@docat.app>';
  const html = `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:520px;margin:0 auto;padding:24px;background:#ffffff;border:1px solid #e5e7eb;border-radius:12px;">
      <div style="font-size:12px;color:#6b7280;margin-bottom:8px;">Docat 账号安全</div>
      <h2 style="margin:0 0 12px;font-size:20px;color:#111827;">重置你的登录密码</h2>
      <p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#374151;">你好 ${escapeHtml(params.displayName)}，你正在请求重置 Docat 登录密码，请在页面中输入下方 6 位验证码：</p>
      <div style="font-size:28px;font-weight:700;letter-spacing:6px;text-align:center;padding:14px 20px;background:#f3f4f6;border-radius:10px;color:#111827;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">
        ${escapeHtml(params.code)}
      </div>
      <p style="margin:16px 0 0;font-size:12px;color:#6b7280;">验证码 ${params.expiresMinutes} 分钟内有效。如非本人操作，请忽略此邮件并确保账号安全。</p>
    </div>
  `.trim();

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from,
      to: [params.to],
      subject: `[Docat] 密码重置验证码：${params.code}`,
      html,
      text: `你好 ${params.displayName}，你的 Docat 密码重置验证码为：${params.code}（${params.expiresMinutes} 分钟内有效）。如非本人操作请忽略。`,
    }),
    signal: AbortSignal.timeout(8000),
  });

  if (!res.ok) {
    const body = (await res.text()).slice(0, 300);
    throw new AppError(502, ErrorCodes.INTERNAL_ERROR, `发送重置邮件失败 (HTTP ${res.status}): ${body}`);
  }
  return true;
}
