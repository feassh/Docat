import { createDb, users } from '@docat/db';
import { ErrorCodes } from '@docat/shared';
import { eq } from 'drizzle-orm';
import type { MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import type { AppEnv, AuthContext } from '../env.js';
import { verifyAccessToken } from '../lib/crypto.js';
import { AppError } from '../lib/response.js';

export const ACCESS_COOKIE_NAME = 'docat_access_token';
export const REFRESH_COOKIE_NAME = 'docat_refresh_token';

/**
 * Dual-mode Auth Middleware:
 * - Native App / API clients: `Authorization: Bearer <jwt>`
 * - Web SPA clients: HttpOnly cookie `docat_access_token`
 */
export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const authHeader = c.req.header('Authorization');
  let token: string | undefined;
  let clientType: 'web' | 'native' = 'web';

  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.slice(7).trim();
    clientType = c.req.header('X-Client-Type') === 'native' ? 'native' : 'web';
  } else {
    token = getCookie(c, ACCESS_COOKIE_NAME);
  }

  if (!token) {
    throw new AppError(401, ErrorCodes.UNAUTHORIZED, '请先登录');
  }

  const secret = c.env.JWT_SECRET || 'dev-jwt-secret-please-change-in-production-32bytes';
  const payload = await verifyAccessToken(token, secret);
  if (!payload) {
    throw new AppError(401, ErrorCodes.UNAUTHORIZED, '登录凭证无效或已过期');
  }

  c.set('auth', {
    userId: payload.sub,
    workspaceId: payload.wid,
    role: payload.role === 'admin' ? 'admin' : 'user',
    clientType,
  });

  await next();
};

/**
 * Admin authorization middleware: double-checks D1 user role so revocations take effect immediately.
 */
export const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const auth = getAuth(c);
  const db = createDb(c.env.DB);
  const user = await db.query.users.findFirst({
    where: eq(users.id, auth.userId),
    columns: { role: true },
  });

  if (!user || user.role !== 'admin') {
    throw new AppError(403, ErrorCodes.FORBIDDEN, '仅管理员有权执行此操作');
  }

  await next();
};

export function getAuth(c: { get: (k: 'auth') => AuthContext | undefined }): AuthContext {
  const auth = c.get('auth');
  if (!auth) {
    throw new AppError(401, ErrorCodes.UNAUTHORIZED, '未授权访问');
  }
  return auth;
}
