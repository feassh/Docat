import { assets, createDb, documents, publishedAssets, publishedDocuments, users } from '@docat/db';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { signUnlockToken, verifyPassword, verifyUnlockToken } from './crypto.js';
import {
  renderErrorHtml,
  renderPasswordGateHtml,
  renderPublicPageHtml,
  type PublicPageData,
} from './template.js';

export interface PublicEnv {
  DB: D1Database;
  BUCKET: R2Bucket;
  PUBLIC_KV: KVNamespace;
  ENVIRONMENT: string;
  SITE_NAME?: string;
  PUBLIC_BASE_URL?: string;
  JWT_SECRET: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
}

const DEV_DEFAULT_JWT_SECRET = 'dev-jwt-secret-please-change-in-production-32bytes';

function kvPublicKey(slug: string): string {
  return `pub:v1:${slug}`;
}

function unlockCookieName(publishId: string): string {
  return `docat_pub_${publishId.replace(/-/g, '').slice(0, 16)}`;
}

function getSecret(env: PublicEnv): string {
  const val = env.JWT_SECRET?.trim();
  if (env.ENVIRONMENT === 'prod') {
    if (!val || val.length < 16 || val === DEV_DEFAULT_JWT_SECRET) {
      throw new Error('生产环境未正确配置 JWT_SECRET');
    }
    return val;
  }
  return val || DEV_DEFAULT_JWT_SECRET;
}

function getClientIp(c: Context<{ Bindings: PublicEnv }>): string {
  const cfIp = c.req.header('CF-Connecting-IP')?.trim();
  if (cfIp) return cfIp.slice(0, 64);
  const xff = c.req.header('X-Forwarded-For')?.split(',')[0]?.trim();
  if (xff) return xff.slice(0, 64);
  return 'unknown';
}

async function checkPublicRateLimit(
  d1: D1Database,
  key: string,
  max: number,
  windowMs: number,
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const now = Date.now();
  const nextReset = now + windowMs;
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
  return {
    allowed: count <= max,
    retryAfterSeconds: Math.max(1, Math.ceil((resetAt - now) / 1000)),
  };
}

async function verifyPublicTurnstile(
  env: PublicEnv,
  token: string,
  remoteIp: string,
): Promise<boolean> {
  const secret = env.TURNSTILE_SECRET_KEY?.trim();
  if (!secret) return true;
  if (!token.trim()) return false;

  const body = new URLSearchParams();
  body.set('secret', secret);
  body.set('response', token.trim());
  if (remoteIp && remoteIp !== 'unknown') body.set('remoteip', remoteIp);

  try {
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return false;
    const data = (await res.json()) as { success?: boolean };
    return Boolean(data.success);
  } catch {
    return false;
  }
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

async function loadPublicPage(
  env: PublicEnv,
  slug: string,
  bypassKv: boolean,
): Promise<PublicPageData | null> {
  if (!bypassKv) {
    const cached = await env.PUBLIC_KV.get<PublicPageData>(kvPublicKey(slug), 'json');
    if (cached) return cached;
  }

  // Fallback to D1 (+ R2 subtree JSON snapshot if present) and backfill KV
  const db = createDb(env.DB);
  const pub = await db.query.publishedDocuments.findFirst({
    where: eq(publishedDocuments.slug, slug),
  });
  if (!pub) return null;

  if (pub.snapshotR2Key) {
    const r2Obj = await env.BUCKET.get(pub.snapshotR2Key);
    if (r2Obj) {
      const payload = JSON.parse(await r2Obj.text()) as PublicPageData;
      await env.PUBLIC_KV.put(kvPublicKey(slug), JSON.stringify(payload));
      return payload;
    }
  }

  const doc = await db.query.documents.findFirst({
    where: and(eq(documents.id, pub.documentId), isNull(documents.deletedAt)),
  });
  if (!doc) return null;

  const author = await db.query.users.findFirst({ where: eq(users.id, doc.createdBy) });
  const effectiveOgId = pub.ogImageAssetId ?? doc.coverAssetId ?? null;
  let coverUrl: string | null = null;
  if (effectiveOgId) {
    const allowedOg = await db.query.publishedAssets.findFirst({
      where: and(eq(publishedAssets.publishId, pub.id), eq(publishedAssets.assetId, effectiveOgId)),
    });
    if (allowedOg) {
      coverUrl = `/p-assets/${pub.id}/${effectiveOgId}`;
    }
  }

  const payload: PublicPageData = {
    publishId: pub.id,
    documentId: doc.id,
    slug: pub.slug,
    title: doc.title,
    icon: doc.icon,
    authorName: author?.displayName ?? 'Docat 作者',
    visibility: pub.visibility === 'public' ? 'public' : 'unlisted',
    includeChildren: Boolean(pub.includeChildren),
    hasPassword: Boolean(pub.passwordHash),
    passwordHash: pub.passwordHash,
    seoTitle: pub.seoTitle,
    seoDescription: pub.seoDescription,
    ogImageAssetId: coverUrl ? effectiveOgId : null,
    coverUrl,
    html: pub.snapshotHtml ?? '',
    toc: pub.snapshotTocJson ? JSON.parse(pub.snapshotTocJson) : [],
    readingTimeMinutes: pub.readingTimeMinutes,
    publishedVersion: pub.publishedVersion,
    expiresAt: pub.expiresAt,
    publishedAt: pub.publishedAt,
    updatedAt: pub.updatedAt,
  };

  await env.PUBLIC_KV.put(kvPublicKey(slug), JSON.stringify(payload));
  return payload;
}

async function servePublishedPage(
  c: Context<{ Bindings: PublicEnv }>,
  slug: string,
  childSlug: string | null,
) {
  const preview = c.req.query('preview') === '1';
  const siteName = c.env.SITE_NAME || 'Docat';

  const page = await loadPublicPage(c.env, slug, preview);
  if (!page) {
    return c.html(
      renderErrorHtml(404, '页面不存在', '该公开文档可能已被作者取消发布或链接有误。'),
      404,
    );
  }

  if (page.expiresAt && page.expiresAt < Date.now()) {
    return c.html(
      renderErrorHtml(410, '页面已过期', '该公开分享链接已超过有效期。'),
      410,
    );
  }

  if (childSlug && (!page.includeChildren || !page.childPages?.[childSlug])) {
    return c.html(
      renderErrorHtml(404, '子页面不存在', '该知识库中未找到对应的子文档页面。'),
      404,
    );
  }

  if (page.hasPassword && page.passwordHash) {
    const cookieVal = getCookie(c, unlockCookieName(page.publishId));
    const unlocked = await verifyUnlockToken(cookieVal, page.publishId, getSecret(c.env));
    if (!unlocked) {
      const targetPath = childSlug
        ? `/p/${encodeURIComponent(slug)}/${encodeURIComponent(childSlug)}`
        : `/p/${encodeURIComponent(slug)}`;
      return c.html(
        renderPasswordGateHtml(
          slug,
          page.title,
          siteName,
          undefined,
          targetPath,
          c.env.TURNSTILE_SITE_KEY,
        ),
        401,
      );
    }
  }

  const baseOrigin = (c.env.PUBLIC_BASE_URL || new URL(c.req.url).origin).replace(/\/$/, '');
  const html = renderPublicPageHtml(page, siteName, childSlug, baseOrigin);

  // Lightweight asynchronous PV tracking (skip preview mode & obvious bots)
  const ua = c.req.header('User-Agent') || '';
  if (!preview && !/bot|spider|crawler|slurp|facebookexternalhit/i.test(ua)) {
    const bumpView = async () => {
      try {
        await c.env.DB.prepare(
          'UPDATE published_documents SET view_count = view_count + 1, last_viewed_at = ? WHERE id = ?',
        )
          .bind(Date.now(), page.publishId)
          .run();
      } catch {
        // non-fatal analytics failure
      }
    };
    try {
      c.executionCtx.waitUntil(bumpView());
    } catch {
      await bumpView();
    }
  }

  const headers: Record<string, string> = {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy':
      "default-src 'self'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; frame-ancestors 'self'; base-uri 'self'",
    'Cache-Control':
      page.hasPassword || preview
        ? 'private, no-store'
        : 'public, max-age=60, s-maxage=300, stale-while-revalidate=600',
  };
  if (page.visibility !== 'public') {
    headers['X-Robots-Tag'] = 'noindex, nofollow';
  }

  return new Response(html, { status: 200, headers });
}

export function createPublicApp() {
  const app = new Hono<{ Bindings: PublicEnv }>();

  app.use('*', async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    c.header('X-Frame-Options', 'SAMEORIGIN');
  });

  app.get('/health', (c) => c.json({ ok: true, service: 'docat-public-site' }));

  // SEO robots.txt
  app.get('/robots.txt', (c) => {
    const base = (c.env.PUBLIC_BASE_URL || new URL(c.req.url).origin).replace(/\/$/, '');
    const body = [
      'User-agent: *',
      'Allow: /p/',
      'Disallow: /p-assets/',
      `Sitemap: ${base}/sitemap.xml`,
    ].join('\n');
    return c.text(body, 200, { 'Cache-Control': 'public, max-age=3600' });
  });

  // Dynamic SEO sitemap.xml covering public, non-expired, unlocked pages & their published subtrees
  app.get('/sitemap.xml', async (c) => {
    const base = (c.env.PUBLIC_BASE_URL || new URL(c.req.url).origin).replace(/\/$/, '');
    const db = createDb(c.env.DB);
    const now = Date.now();

    const rows = await db
      .select()
      .from(publishedDocuments)
      .where(and(eq(publishedDocuments.visibility, 'public'), isNull(publishedDocuments.passwordHash)))
      .orderBy(desc(publishedDocuments.updatedAt))
      .limit(1000);

    const urls: Array<{ loc: string; lastmod: string }> = [];

    for (const pub of rows) {
      if (pub.expiresAt && pub.expiresAt < now) continue;
      urls.push({
        loc: `${base}/p/${encodeURIComponent(pub.slug)}`,
        lastmod: new Date(pub.updatedAt).toISOString(),
      });

      if (pub.includeChildren) {
        const cached = await c.env.PUBLIC_KV.get<PublicPageData>(kvPublicKey(pub.slug), 'json');
        if (cached?.childPages) {
          for (const sub of Object.values(cached.childPages)) {
            urls.push({
              loc: `${base}/p/${encodeURIComponent(pub.slug)}/${encodeURIComponent(sub.childSlug)}`,
              lastmod: new Date(sub.updatedAt).toISOString(),
            });
          }
        }
      }
    }

    const xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
      ...urls.map(
        (u) =>
          `  <url><loc>${escapeXml(u.loc)}</loc><lastmod>${escapeXml(u.lastmod)}</lastmod></url>`,
      ),
      '</urlset>',
    ].join('\n');

    return new Response(xml, {
      status: 200,
      headers: {
        'Content-Type': 'application/xml; charset=utf-8',
        'Cache-Control': 'public, max-age=300, s-maxage=600',
      },
    });
  });

  // Unlock password-protected public page (or subtree) with D1 rate-limiting & optional Turnstile
  app.post('/p/:slug/unlock', async (c) => {
    const slug = c.req.param('slug');
    const siteName = c.env.SITE_NAME || 'Docat';
    const turnstileSiteKey = c.env.TURNSTILE_SITE_KEY;
    const ip = getClientIp(c);

    const [slugLimit, ipLimit] = await Promise.all([
      checkPublicRateLimit(c.env.DB, `pub:unlock:${slug}:${ip}`, 10, 15 * 60_000),
      checkPublicRateLimit(c.env.DB, `pub:unlock:ip:${ip}`, 30, 15 * 60_000),
    ]);
    if (!slugLimit.allowed || !ipLimit.allowed) {
      const wait = Math.max(slugLimit.retryAfterSeconds, ipLimit.retryAfterSeconds);
      return c.html(
        renderPasswordGateHtml(
          slug,
          slug,
          siteName,
          `密码尝试过于频繁，请在 ${wait} 秒后重试`,
          `/p/${encodeURIComponent(slug)}`,
          turnstileSiteKey,
        ),
        429,
      );
    }

    const page = await loadPublicPage(c.env, slug, false);

    if (!page) {
      return c.html(renderErrorHtml(404, '页面不存在', '该公开文档不存在。'), 404);
    }

    const form = await c.req.formData();
    const password = String(form.get('password') ?? '');
    const turnstileToken = String(form.get('cf-turnstile-response') ?? '');
    const rawRedirect = String(form.get('redirect') ?? '');
    const safeRedirect =
      rawRedirect.startsWith(`/p/${encodeURIComponent(slug)}`) || rawRedirect.startsWith(`/p/${slug}`)
        ? rawRedirect
        : `/p/${encodeURIComponent(slug)}`;

    if (!page.hasPassword || !page.passwordHash) {
      return c.redirect(safeRedirect, 303);
    }

    const turnstileOk = await verifyPublicTurnstile(c.env, turnstileToken, ip);
    if (!turnstileOk) {
      return c.html(
        renderPasswordGateHtml(
          slug,
          page.title,
          siteName,
          '人机安全验证未通过，请重试',
          safeRedirect,
          turnstileSiteKey,
        ),
        400,
      );
    }

    const okPass = await verifyPassword(password, page.passwordHash);
    if (!okPass) {
      return c.html(
        renderPasswordGateHtml(
          slug,
          page.title,
          siteName,
          '访问密码不正确，请重试',
          safeRedirect,
          turnstileSiteKey,
        ),
        401,
      );
    }

    const token = await signUnlockToken(page.publishId, getSecret(c.env));
    setCookie(c, unlockCookieName(page.publishId), token, {
      httpOnly: true,
      secure: c.env.ENVIRONMENT === 'prod' || c.req.url.startsWith('https://'),
      sameSite: 'Lax',
      path: '/',
      maxAge: 12 * 3600,
    });

    return c.redirect(safeRedirect, 303);
  });

  // Public Document Root SSR & Subtree Child SSR
  app.get('/p/:slug', (c) => servePublishedPage(c, c.req.param('slug'), null));
  app.get('/p/:slug/:childSlug', (c) =>
    servePublishedPage(c, c.req.param('slug'), c.req.param('childSlug')),
  );

  // Whitelisted R2 Asset Proxy for published pages (blocks unreferenced private assets!)
  app.get('/p-assets/:publishId/:assetId', async (c) => {
    const publishId = c.req.param('publishId');
    const assetId = c.req.param('assetId');
    const db = createDb(c.env.DB);

    const pub = await db.query.publishedDocuments.findFirst({
      where: eq(publishedDocuments.id, publishId),
    });
    if (!pub) {
      return c.text('Not Found', 404);
    }
    if (pub.expiresAt && pub.expiresAt < Date.now()) {
      return c.text('Gone', 410);
    }
    if (pub.passwordHash) {
      const cookieVal = getCookie(c, unlockCookieName(pub.id));
      const unlocked = await verifyUnlockToken(cookieVal, pub.id, getSecret(c.env));
      if (!unlocked) {
        return c.text('Unauthorized', 401);
      }
    }

    const allowed = await db.query.publishedAssets.findFirst({
      where: and(eq(publishedAssets.publishId, publishId), eq(publishedAssets.assetId, assetId)),
    });
    if (!allowed) {
      return c.text('Forbidden', 403);
    }

    const asset = await db.query.assets.findFirst({
      where: and(eq(assets.id, assetId), isNull(assets.deletedAt)),
    });
    if (!asset) {
      return c.text('Not Found', 404);
    }

    const obj = await c.env.BUCKET.get(asset.r2Key);
    if (!obj) {
      return c.text('Not Found', 404);
    }

    const headers = new Headers();
    headers.set('Content-Type', asset.mimeType);
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set(
      'Cache-Control',
      pub.passwordHash ? 'private, max-age=3600' : 'public, max-age=86400, immutable',
    );
    if (obj.httpEtag) headers.set('ETag', obj.httpEtag);

    return new Response(obj.body, { status: 200, headers });
  });

  return app;
}

export default createPublicApp();
