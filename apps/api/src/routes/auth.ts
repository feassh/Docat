import {
  authAccounts,
  createDb,
  documents,
  inviteCodes,
  nextSyncSeq,
  passwordResetTokens,
  refreshTokens,
  upsertDocumentFts,
  users,
  workspaces,
} from '@docat/db';
import { compileMarkdown } from '@docat/markdown';
import {
  ErrorCodes,
  changePasswordSchema,
  forgotPasswordSchema,
  generateId,
  loginSchema,
  randomToken,
  refreshTokenSchema,
  registerSchema,
  resetPasswordSchema,
  updateProfileSchema,
  type AuthStatusResponse,
  type SessionItem,
  type UserProfile,
} from '@docat/shared';
import { and, desc, eq, gt, isNull, ne } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { AppEnv } from '../env.js';
import {
  hashPassword,
  sha256Hex,
  signAccessToken,
  verifyAccessToken,
  verifyPassword,
} from '../lib/crypto.js';
import { AppError, ok, parseJsonBody } from '../lib/response.js';
import {
  enforceRateLimit,
  getClientIp,
  getClientUserAgent,
  getJwtSecret,
  sendPasswordResetEmail,
  verifyTurnstileIfConfigured,
} from '../lib/security.js';
import {
  ACCESS_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  getAuth,
  requireAuth,
} from '../middleware/auth.js';

const ACCESS_TTL_SECONDS = 15 * 60; // 15 min
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const RESET_CODE_TTL_MS = 15 * 60 * 1000; // 15 min
const OAUTH_STATE_COOKIE = 'docat_oauth_state';

const WELCOME_DOC_MD = `# 欢迎使用 Docat 🐱

Docat 是基于 **Cloudflare 全栈**（Workers / Pages / D1 / R2 / KV / Queues）打造的轻量知识库与日程提醒平台。

## 快速上手

- [x] 创建你的第一个个人工作区
- [ ] 在左侧文档树点击 \`+\` 新建或拖拽排序子文档
- [ ] 在编辑器中输入 \`/\` 打开斜杠命令，或直接粘贴图片上传到 **R2**
- [ ] 点击右上角 **发布** 按钮，一键生成由 **KV 边缘缓存** 驱动的公开访问页面
- [ ] 前往 **推送渠道** 配置飞书 / 钉钉 / 企业微信 / Telegram / Bark / Email / Webhook 等推送渠道

> [!TIP]
> 所有文档均以标准 Markdown 保存，随时可全库 ZIP 导出；你的提醒推送凭证在写入 D1 前已通过 AES-256-GCM 加密。
`;

function generateNumericCode(length = 6): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += String(bytes[i]! % 10);
  }
  return out;
}

function isSecureRequest(c: Context<AppEnv>): boolean {
  return c.env.ENVIRONMENT === 'prod' || c.req.url.startsWith('https://');
}

function isNativeClient(c: Context<AppEnv>): boolean {
  return c.req.header('X-Client-Type') === 'native';
}

function isGithubConfigured(env: AppEnv['Bindings']): boolean {
  return Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET);
}

async function ensureUserWorkspaceAndWelcome(
  env: AppEnv['Bindings'],
  user: { id: string; displayName: string },
): Promise<{ id: string; name: string; icon: string | null }> {
  const db = createDb(env.DB);
  const existing = await db.query.workspaces.findFirst({
    where: eq(workspaces.ownerId, user.id),
  });
  if (existing) {
    return { id: existing.id, name: existing.name, icon: existing.icon };
  }

  const now = Date.now();
  const workspaceId = generateId();
  const workspaceName = `${user.displayName} 的空间`;
  await db.insert(workspaces).values({
    id: workspaceId,
    ownerId: user.id,
    name: workspaceName,
    icon: '🐱',
    createdAt: now,
    updatedAt: now,
  });

  const docId = generateId();
  const compiled = compileMarkdown(WELCOME_DOC_MD);
  const seq = await nextSyncSeq(env.DB, workspaceId);
  await db.insert(documents).values({
    id: docId,
    workspaceId,
    parentId: null,
    title: '欢迎使用 Docat',
    icon: '🐱',
    sortOrder: 'V',
    contentStorage: 'd1',
    contentMd: WELCOME_DOC_MD,
    excerpt: compiled.excerpt,
    tagsJson: JSON.stringify(['入门指南']),
    isFavorite: 1,
    version: 1,
    syncSeq: seq,
    createdBy: user.id,
    updatedBy: user.id,
    createdAt: now,
    updatedAt: now,
  });

  await upsertDocumentFts(env.DB, {
    documentId: docId,
    workspaceId,
    title: '欢迎使用 Docat',
    plainText: compiled.plainText,
  });

  return { id: workspaceId, name: workspaceName, icon: '🐱' };
}

async function buildUserProfile(
  c: Context<AppEnv>,
  userRow: typeof users.$inferSelect,
  workspace: { id: string; name: string; icon: string | null },
): Promise<UserProfile> {
  const db = createDb(c.env.DB);
  const accounts = await db
    .select({
      provider: authAccounts.provider,
      providerAccountId: authAccounts.providerAccountId,
      username: authAccounts.providerUsername,
      createdAt: authAccounts.createdAt,
    })
    .from(authAccounts)
    .where(eq(authAccounts.userId, userRow.id));

  const origin = new URL(c.req.url).origin;
  const token = userRow.calendarFeedToken ?? null;
  return {
    id: userRow.id,
    email: userRow.email,
    displayName: userRow.displayName,
    avatarUrl: userRow.avatarUrl,
    role: userRow.role === 'admin' ? 'admin' : 'user',
    hasPassword: Boolean(userRow.passwordHash),
    linkedAccounts: accounts,
    githubEnabled: isGithubConfigured(c.env),
    timezone: userRow.timezone,
    quietHours: userRow.quietHoursJson ? JSON.parse(userRow.quietHoursJson) : null,
    autoRevisionEnabled: Boolean(userRow.autoRevisionEnabled),
    fxRates: userRow.fxRatesJson ? JSON.parse(userRow.fxRatesJson) : null,
    calendarFeedToken: token,
    calendarFeedUrl: token ? `${origin}/api/v1/calendar/${token}.ics` : null,
    workspaceId: workspace.id,
    workspaceName: workspace.name,
    workspaceIcon: workspace.icon,
  };
}

async function issueSession(
  c: Context<AppEnv>,
  userRow: typeof users.$inferSelect,
  workspace: { id: string; name: string; icon: string | null },
  options: { familyId?: string } = {},
) {
  if (userRow.disabledAt !== null) {
    throw new AppError(403, ErrorCodes.FORBIDDEN, '该账号已被管理员禁用，请联系管理员');
  }

  const db = createDb(c.env.DB);
  const now = Date.now();
  const role: 'admin' | 'user' = userRow.role === 'admin' ? 'admin' : 'user';
  const accessToken = await signAccessToken(
    { userId: userRow.id, workspaceId: workspace.id, role },
    getJwtSecret(c.env),
    ACCESS_TTL_SECONDS,
  );
  const rawRefresh = randomToken(32);
  const tokenHash = await sha256Hex(rawRefresh);
  const familyId = options.familyId ?? generateId();

  await db.insert(refreshTokens).values({
    id: generateId(),
    userId: userRow.id,
    familyId,
    deviceId: c.req.header('X-Device-Id') ?? null,
    userAgent: getClientUserAgent(c),
    ipAddress: getClientIp(c),
    tokenHash,
    expiresAt: now + REFRESH_TTL_MS,
    lastUsedAt: now,
    createdAt: now,
  });

  const secure = isSecureRequest(c);
  if (!isNativeClient(c)) {
    setCookie(c, ACCESS_COOKIE_NAME, accessToken, {
      httpOnly: true,
      secure,
      sameSite: 'Lax',
      path: '/',
      maxAge: ACCESS_TTL_SECONDS,
    });
    setCookie(c, REFRESH_COOKIE_NAME, rawRefresh, {
      httpOnly: true,
      secure,
      sameSite: 'Lax',
      path: '/api/v1/auth',
      maxAge: Math.floor(REFRESH_TTL_MS / 1000),
    });
  }

  const profile = await buildUserProfile(c, userRow, workspace);

  return {
    user: profile,
    ...(isNativeClient(c)
      ? {
          tokens: {
            accessToken,
            refreshToken: rawRefresh,
            expiresIn: ACCESS_TTL_SECONDS,
          },
        }
      : {}),
  };
}

interface OAuthStateCookie {
  nonce: string;
  mode: 'login' | 'bind';
  userId?: string;
}

export const authRoutes = new Hono<AppEnv>();

// 0. Public System Initialization & OAuth Status
authRoutes.get('/status', async (c) => {
  const row = await c.env.DB.prepare('SELECT COUNT(*) AS cnt FROM users').first<{ cnt: number }>();
  const initialized = Number(row?.cnt ?? 0) > 0;
  const data: AuthStatusResponse = {
    initialized,
    githubEnabled: isGithubConfigured(c.env),
    emailResetEnabled: Boolean(c.env.RESEND_API_KEY?.trim()),
    turnstileSiteKey: c.env.TURNSTILE_SITE_KEY?.trim() || null,
  };
  return ok(c, data);
});

// 1. Register (First user atomically becomes Admin without invite code; subsequent users MUST use a single-use invite code)
authRoutes.post('/register', async (c) => {
  // Fail-fast before mutating D1 if production JWT_SECRET is missing/default
  getJwtSecret(c.env);
  const ip = getClientIp(c);
  await enforceRateLimit(c.env.DB, `auth:register:ip:${ip}`, {
    max: 20,
    windowMs: 15 * 60_000,
    message: '注册请求过于频繁，请稍后再试',
  });

  const input = await parseJsonBody(c, registerSchema);
  await verifyTurnstileIfConfigured(c.env, input.turnstileToken, ip);

  const db = createDb(c.env.DB);
  const now = Date.now();

  const existing = await db.query.users.findFirst({
    where: eq(users.email, input.email),
  });
  if (existing) {
    throw new AppError(409, ErrorCodes.CONFLICT, '该邮箱已被注册，请直接登录');
  }

  const userId = generateId();
  const displayName = input.displayName || input.email.split('@')[0] || 'Docat 用户';
  const passwordHash = await hashPassword(input.password);
  const timezone = input.timezone ?? 'Asia/Shanghai';
  const calendarFeedToken = randomToken(24);

  // Attempt atomic first-user admin initialization (succeeds ONLY if users table is completely empty)
  const initRes = await c.env.DB.prepare(
    `INSERT INTO users (id, email, display_name, password_hash, role, timezone, calendar_feed_token, created_at, updated_at)
     SELECT ?, ?, ?, ?, 'admin', ?, ?, ?, ?
     WHERE NOT EXISTS (SELECT 1 FROM users)`,
  )
    .bind(userId, input.email, displayName, passwordHash, timezone, calendarFeedToken, now, now)
    .run();

  const isFirstAdmin = (initRes.meta?.changes ?? 0) === 1;

  if (!isFirstAdmin) {
    // System is already initialized -> invite code is strictly required & single-use
    const normalizedCode = input.inviteCode?.trim().toUpperCase();
    if (!normalizedCode) {
      throw new AppError(
        400,
        ErrorCodes.INVALID_INVITE_CODE,
        '当前系统为邀请制注册，请向管理员获取注册邀请码',
      );
    }

    const invite = await db.query.inviteCodes.findFirst({
      where: eq(inviteCodes.code, normalizedCode),
    });

    if (
      !invite ||
      invite.usedBy !== null ||
      invite.revokedAt !== null ||
      (invite.expiresAt !== null && invite.expiresAt < now)
    ) {
      throw new AppError(
        400,
        ErrorCodes.INVALID_INVITE_CODE,
        '邀请码无效、已被使用或已过期',
      );
    }

    // Insert regular user first so foreign key `invite_codes.used_by -> users.id` is satisfied
    await db.insert(users).values({
      id: userId,
      email: input.email,
      displayName,
      passwordHash,
      role: 'user',
      timezone,
      calendarFeedToken,
      createdAt: now,
      updatedAt: now,
    });

    // Atomically consume the single-use invite code; roll back user on concurrent race
    const claimRes = await c.env.DB.prepare(
      `UPDATE invite_codes
       SET used_by = ?, used_at = ?
       WHERE id = ?
         AND used_by IS NULL
         AND revoked_at IS NULL
         AND (expires_at IS NULL OR expires_at > ?)`,
    )
      .bind(userId, now, invite.id, now)
      .run();

    if ((claimRes.meta?.changes ?? 0) !== 1) {
      await db.delete(users).where(eq(users.id, userId));
      throw new AppError(
        400,
        ErrorCodes.INVALID_INVITE_CODE,
        '邀请码已被他人使用，请更换新的邀请码',
      );
    }
  }

  const userRow = (await db.query.users.findFirst({ where: eq(users.id, userId) }))!;
  const workspace = await ensureUserWorkspaceAndWelcome(c.env, userRow);
  const session = await issueSession(c, userRow, workspace);
  return ok(c, session, 201);
});

// 2. Email + Password Login
authRoutes.post('/login', async (c) => {
  getJwtSecret(c.env);
  const ip = getClientIp(c);
  await enforceRateLimit(c.env.DB, `auth:login:ip:${ip}`, {
    max: 20,
    windowMs: 15 * 60_000,
    message: '登录尝试过于频繁，请 15 分钟后再试',
  });

  const input = await parseJsonBody(c, loginSchema);
  await enforceRateLimit(c.env.DB, `auth:login:email:${input.email}`, {
    max: 10,
    windowMs: 15 * 60_000,
    message: '该账号登录失败次数过多，请稍后再试',
  });
  await verifyTurnstileIfConfigured(c.env, input.turnstileToken, ip);

  const db = createDb(c.env.DB);

  const userRow = await db.query.users.findFirst({
    where: eq(users.email, input.email),
  });
  if (!userRow || !userRow.passwordHash) {
    throw new AppError(401, ErrorCodes.UNAUTHORIZED, '邮箱或密码错误');
  }

  const valid = await verifyPassword(input.password, userRow.passwordHash);
  if (!valid) {
    throw new AppError(401, ErrorCodes.UNAUTHORIZED, '邮箱或密码错误');
  }

  if (userRow.disabledAt !== null) {
    throw new AppError(403, ErrorCodes.FORBIDDEN, '该账号已被管理员禁用，请联系管理员');
  }

  const workspace = await ensureUserWorkspaceAndWelcome(c.env, userRow);
  const session = await issueSession(c, userRow, workspace);
  return ok(c, session);
});

// 3. GitHub OAuth Quick Login Start (ONLY signs into already-bound accounts; never bypasses invite code!)
authRoutes.get('/oauth/github', async (c) => {
  if (!isGithubConfigured(c.env)) {
    throw new AppError(400, ErrorCodes.BAD_REQUEST, '服务端尚未配置 GitHub OAuth 凭据');
  }

  const statePayload: OAuthStateCookie = { nonce: randomToken(16), mode: 'login' };
  setCookie(c, OAUTH_STATE_COOKIE, JSON.stringify(statePayload), {
    httpOnly: true,
    secure: isSecureRequest(c),
    sameSite: 'Lax',
    path: '/api/v1/auth/oauth',
    maxAge: 600,
  });

  const redirectUri =
    c.env.GITHUB_REDIRECT_URI ||
    `${new URL(c.req.url).origin}/api/v1/auth/oauth/github/callback`;
  const authUrl = new URL('https://github.com/login/oauth/authorize');
  authUrl.searchParams.set('client_id', c.env.GITHUB_CLIENT_ID!);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('scope', 'read:user');
  authUrl.searchParams.set('state', statePayload.nonce);

  return c.redirect(authUrl.toString());
});

// 4. GitHub OAuth Account Binding Start (for authenticated users)
authRoutes.get('/oauth/github/bind', requireAuth, async (c) => {
  if (!isGithubConfigured(c.env)) {
    throw new AppError(400, ErrorCodes.BAD_REQUEST, '服务端尚未配置 GitHub OAuth 凭据');
  }

  const { userId } = getAuth(c);
  const statePayload: OAuthStateCookie = { nonce: randomToken(16), mode: 'bind', userId };
  setCookie(c, OAUTH_STATE_COOKIE, JSON.stringify(statePayload), {
    httpOnly: true,
    secure: isSecureRequest(c),
    sameSite: 'Lax',
    path: '/api/v1/auth/oauth',
    maxAge: 600,
  });

  const redirectUri =
    c.env.GITHUB_REDIRECT_URI ||
    `${new URL(c.req.url).origin}/api/v1/auth/oauth/github/callback`;
  const authUrl = new URL('https://github.com/login/oauth/authorize');
  authUrl.searchParams.set('client_id', c.env.GITHUB_CLIENT_ID!);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('scope', 'read:user');
  authUrl.searchParams.set('state', statePayload.nonce);

  return c.redirect(authUrl.toString());
});

// 5. GitHub OAuth Callback (handles both 'bind' and 'login' strictly)
authRoutes.get('/oauth/github/callback', async (c) => {
  if (!isGithubConfigured(c.env)) {
    throw new AppError(400, ErrorCodes.BAD_REQUEST, '服务端尚未配置 GitHub OAuth');
  }

  const appBase = (c.env.APP_BASE_URL || '/').replace(/\/$/, '');
  const code = c.req.query('code');
  const state = c.req.query('state');
  const rawSaved = getCookie(c, OAUTH_STATE_COOKIE);
  deleteCookie(c, OAUTH_STATE_COOKIE, { path: '/api/v1/auth/oauth' });

  let savedState: OAuthStateCookie | null = null;
  if (rawSaved) {
    try {
      savedState = JSON.parse(rawSaved) as OAuthStateCookie;
    } catch {
      savedState = null;
    }
  }

  if (!code || !state || !savedState || state !== savedState.nonce) {
    return c.redirect(`${appBase}/?authError=oauth_state_invalid`);
  }

  const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      client_id: c.env.GITHUB_CLIENT_ID,
      client_secret: c.env.GITHUB_CLIENT_SECRET,
      code,
    }),
  });
  const tokenJson = (await tokenRes.json()) as { access_token?: string };
  if (!tokenJson.access_token) {
    return c.redirect(`${appBase}/?authError=github_exchange_failed`);
  }

  const ghUserRes = await fetch('https://api.github.com/user', {
    headers: {
      Authorization: `Bearer ${tokenJson.access_token}`,
      'User-Agent': 'Docat-App',
    },
  });
  if (!ghUserRes.ok) {
    return c.redirect(`${appBase}/?authError=github_profile_failed`);
  }
  const ghUser = (await ghUserRes.json()) as {
    id: number;
    login: string;
    avatar_url?: string;
  };

  const db = createDb(c.env.DB);
  const now = Date.now();
  const providerAccountId = String(ghUser.id);

  const existingBinding = await db.query.authAccounts.findFirst({
    where: and(
      eq(authAccounts.provider, 'github'),
      eq(authAccounts.providerAccountId, providerAccountId),
    ),
  });

  // Mode A: Bind GitHub to an existing logged-in Docat user
  if (savedState.mode === 'bind') {
    const accessToken = getCookie(c, ACCESS_COOKIE_NAME);
    const verified = accessToken
      ? await verifyAccessToken(accessToken, getJwtSecret(c.env))
      : null;
    if (!verified || verified.sub !== savedState.userId) {
      return c.redirect(`${appBase}/?authError=bind_session_mismatch`);
    }

    if (existingBinding && existingBinding.userId !== verified.sub) {
      return c.redirect(`${appBase}/?tab=settings&authError=github_already_bound`);
    }

    // Ensure user doesn't already have a different GitHub bound
    await db
      .delete(authAccounts)
      .where(and(eq(authAccounts.userId, verified.sub), eq(authAccounts.provider, 'github')));

    await db.insert(authAccounts).values({
      id: generateId(),
      userId: verified.sub,
      provider: 'github',
      providerAccountId,
      providerUsername: ghUser.login,
      createdAt: now,
    });

    if (ghUser.avatar_url) {
      const userRow = await db.query.users.findFirst({ where: eq(users.id, verified.sub) });
      if (userRow && !userRow.avatarUrl) {
        await db
          .update(users)
          .set({ avatarUrl: ghUser.avatar_url, updatedAt: now })
          .where(eq(users.id, verified.sub));
      }
    }

    return c.redirect(`${appBase}/?tab=settings&githubBound=1`);
  }

  // Mode B: Quick login — strictly requires an existing GitHub binding (never bypasses invite-only registration)
  if (!existingBinding) {
    return c.redirect(`${appBase}/?authError=github_not_bound`);
  }

  const userRow = await db.query.users.findFirst({
    where: eq(users.id, existingBinding.userId),
  });
  if (!userRow) {
    return c.redirect(`${appBase}/?authError=github_not_bound`);
  }
  if (userRow.disabledAt !== null) {
    return c.redirect(`${appBase}/?authError=account_disabled`);
  }

  if (existingBinding.providerUsername !== ghUser.login) {
    await db
      .update(authAccounts)
      .set({ providerUsername: ghUser.login })
      .where(eq(authAccounts.id, existingBinding.id));
  }

  const workspace = await ensureUserWorkspaceAndWelcome(c.env, userRow);
  await issueSession(c, userRow, workspace);
  return c.redirect(`${appBase}/`);
});

// 6. Unbind GitHub Account
authRoutes.delete('/oauth/github', requireAuth, async (c) => {
  const { userId, workspaceId } = getAuth(c);
  const db = createDb(c.env.DB);
  const userRow = await db.query.users.findFirst({ where: eq(users.id, userId) });
  const ws = await db.query.workspaces.findFirst({ where: eq(workspaces.id, workspaceId) });

  if (!userRow || !ws) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '用户不存在');
  }
  if (!userRow.passwordHash) {
    throw new AppError(400, ErrorCodes.BAD_REQUEST, '当前账号未设置密码，无法解绑唯一的登录方式');
  }

  await db
    .delete(authAccounts)
    .where(and(eq(authAccounts.userId, userId), eq(authAccounts.provider, 'github')));

  return ok(c, await buildUserProfile(c, userRow, ws));
});

// 7. Refresh Token Rotation with Reuse Detection
authRoutes.post('/refresh', async (c) => {
  let rawRefresh = getCookie(c, REFRESH_COOKIE_NAME);
  if (!rawRefresh) {
    try {
      const body = refreshTokenSchema.parse(await c.req.json());
      rawRefresh = body.refreshToken;
    } catch {
      // ignore empty body
    }
  }

  if (!rawRefresh) {
    throw new AppError(401, ErrorCodes.UNAUTHORIZED, '缺少刷新令牌');
  }

  const db = createDb(c.env.DB);
  const now = Date.now();
  const tokenHash = await sha256Hex(rawRefresh);
  const existing = await db.query.refreshTokens.findFirst({
    where: eq(refreshTokens.tokenHash, tokenHash),
  });

  if (!existing) {
    throw new AppError(401, ErrorCodes.UNAUTHORIZED, '刷新令牌无效或已过期，请重新登录');
  }

  // Refresh Token Reuse Detection: if a previously revoked token is presented again,
  // assume potential token theft and revoke the entire session family immediately.
  if (existing.revokedAt !== null) {
    if (existing.familyId) {
      await db
        .update(refreshTokens)
        .set({ revokedAt: now })
        .where(and(eq(refreshTokens.familyId, existing.familyId), isNull(refreshTokens.revokedAt)));
    } else {
      await db
        .update(refreshTokens)
        .set({ revokedAt: now })
        .where(and(eq(refreshTokens.userId, existing.userId), isNull(refreshTokens.revokedAt)));
    }
    deleteCookie(c, ACCESS_COOKIE_NAME, { path: '/' });
    deleteCookie(c, REFRESH_COOKIE_NAME, { path: '/api/v1/auth' });
    throw new AppError(
      401,
      ErrorCodes.UNAUTHORIZED,
      '检测到异常的令牌复用，已保护性注销相关会话，请重新登录',
    );
  }

  if (existing.expiresAt < now) {
    throw new AppError(401, ErrorCodes.UNAUTHORIZED, '刷新令牌已过期，请重新登录');
  }

  // Atomic single-use claim to prevent concurrent double-rotation
  const claimRes = await c.env.DB.prepare(
    `UPDATE refresh_tokens SET revoked_at = ?, last_used_at = ? WHERE id = ? AND revoked_at IS NULL`,
  )
    .bind(now, now, existing.id)
    .run();

  if ((claimRes.meta?.changes ?? 0) !== 1) {
    if (existing.familyId) {
      await db
        .update(refreshTokens)
        .set({ revokedAt: now })
        .where(and(eq(refreshTokens.familyId, existing.familyId), isNull(refreshTokens.revokedAt)));
    }
    deleteCookie(c, ACCESS_COOKIE_NAME, { path: '/' });
    deleteCookie(c, REFRESH_COOKIE_NAME, { path: '/api/v1/auth' });
    throw new AppError(401, ErrorCodes.UNAUTHORIZED, '刷新令牌已被使用，请重新登录');
  }

  const userRow = await db.query.users.findFirst({
    where: eq(users.id, existing.userId),
  });
  if (!userRow) {
    throw new AppError(401, ErrorCodes.UNAUTHORIZED, '用户不存在');
  }
  if (userRow.disabledAt !== null) {
    await db
      .update(refreshTokens)
      .set({ revokedAt: now })
      .where(and(eq(refreshTokens.userId, userRow.id), isNull(refreshTokens.revokedAt)));
    deleteCookie(c, ACCESS_COOKIE_NAME, { path: '/' });
    deleteCookie(c, REFRESH_COOKIE_NAME, { path: '/api/v1/auth' });
    throw new AppError(403, ErrorCodes.FORBIDDEN, '该账号已被管理员禁用，请联系管理员');
  }

  const workspace = await ensureUserWorkspaceAndWelcome(c.env, userRow);
  const session = await issueSession(c, userRow, workspace, {
    familyId: existing.familyId ?? generateId(),
  });
  return ok(c, session);
});

// 8. Logout
authRoutes.post('/logout', async (c) => {
  let rawRefresh = getCookie(c, REFRESH_COOKIE_NAME);
  if (!rawRefresh) {
    try {
      const body = (await c.req.json()) as { refreshToken?: string };
      rawRefresh = body.refreshToken;
    } catch {
      // ignore
    }
  }

  if (rawRefresh) {
    const db = createDb(c.env.DB);
    const tokenHash = await sha256Hex(rawRefresh);
    await db
      .update(refreshTokens)
      .set({ revokedAt: Date.now() })
      .where(eq(refreshTokens.tokenHash, tokenHash));
  }

  deleteCookie(c, ACCESS_COOKIE_NAME, { path: '/' });
  deleteCookie(c, REFRESH_COOKIE_NAME, { path: '/api/v1/auth' });
  return ok(c, { loggedOut: true });
});

// 9. Current Profile
authRoutes.get('/me', requireAuth, async (c) => {
  const { userId, workspaceId } = getAuth(c);
  const db = createDb(c.env.DB);
  let userRow = await db.query.users.findFirst({ where: eq(users.id, userId) });
  const ws = await db.query.workspaces.findFirst({ where: eq(workspaces.id, workspaceId) });

  if (!userRow || !ws) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '用户或工作区不存在');
  }

  if (!userRow.calendarFeedToken) {
    const token = randomToken(24);
    await db
      .update(users)
      .set({ calendarFeedToken: token, updatedAt: Date.now() })
      .where(eq(users.id, userId));
    userRow = { ...userRow, calendarFeedToken: token };
  }

  return ok(c, await buildUserProfile(c, userRow, ws));
});

authRoutes.patch('/me', requireAuth, async (c) => {
  const { userId, workspaceId } = getAuth(c);
  const input = await parseJsonBody(c, updateProfileSchema);
  const db = createDb(c.env.DB);
  const now = Date.now();

  const patch: Partial<typeof users.$inferInsert> = { updatedAt: now };
  if (input.displayName !== undefined) patch.displayName = input.displayName;
  if (input.timezone !== undefined) patch.timezone = input.timezone;
  if (input.quietHours !== undefined) {
    patch.quietHoursJson = input.quietHours ? JSON.stringify(input.quietHours) : null;
  }
  if (input.autoRevisionEnabled !== undefined) {
    patch.autoRevisionEnabled = input.autoRevisionEnabled ? 1 : 0;
  }
  if (input.fxRates !== undefined) {
    patch.fxRatesJson = input.fxRates ? JSON.stringify(input.fxRates) : null;
  }

  await db.update(users).set(patch).where(eq(users.id, userId));

  if (input.workspaceName !== undefined || input.workspaceIcon !== undefined) {
    const wsPatch: Partial<typeof workspaces.$inferInsert> = { updatedAt: now };
    if (input.workspaceName !== undefined) wsPatch.name = input.workspaceName;
    if (input.workspaceIcon !== undefined) wsPatch.icon = input.workspaceIcon;
    await db
      .update(workspaces)
      .set(wsPatch)
      .where(and(eq(workspaces.id, workspaceId), eq(workspaces.ownerId, userId)));
  }

  const userRow = (await db.query.users.findFirst({ where: eq(users.id, userId) }))!;
  const ws = (await db.query.workspaces.findFirst({ where: eq(workspaces.id, workspaceId) }))!;

  return ok(c, await buildUserProfile(c, userRow, ws));
});

// 10. Change Password (authenticated)
authRoutes.post('/change-password', requireAuth, async (c) => {
  const { userId } = getAuth(c);
  const input = await parseJsonBody(c, changePasswordSchema);
  const db = createDb(c.env.DB);
  const now = Date.now();

  const userRow = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!userRow) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '用户不存在');
  }

  if (userRow.passwordHash) {
    if (!input.currentPassword) {
      throw new AppError(400, ErrorCodes.BAD_REQUEST, '请输入当前密码');
    }
    const valid = await verifyPassword(input.currentPassword, userRow.passwordHash);
    if (!valid) {
      throw new AppError(400, ErrorCodes.INVALID_PASSWORD, '当前密码不正确');
    }
    if (input.currentPassword === input.newPassword) {
      throw new AppError(400, ErrorCodes.BAD_REQUEST, '新密码不能与当前密码相同');
    }
  }

  const nextHash = await hashPassword(input.newPassword);
  await db
    .update(users)
    .set({ passwordHash: nextHash, updatedAt: now })
    .where(eq(users.id, userId));

  let revokedSessions = 0;
  if (input.revokeOtherSessions) {
    const rawCurrentRefresh = getCookie(c, REFRESH_COOKIE_NAME) || c.req.header('X-Refresh-Token');
    const currentHash = rawCurrentRefresh ? await sha256Hex(rawCurrentRefresh) : null;

    if (currentHash) {
      const res = await c.env.DB.prepare(
        `UPDATE refresh_tokens
         SET revoked_at = ?
         WHERE user_id = ? AND revoked_at IS NULL AND token_hash != ?`,
      )
        .bind(now, userId, currentHash)
        .run();
      revokedSessions = Number(res.meta?.changes ?? 0);
    } else {
      const res = await c.env.DB.prepare(
        `UPDATE refresh_tokens
         SET revoked_at = ?
         WHERE user_id = ? AND revoked_at IS NULL`,
      )
        .bind(now, userId)
        .run();
      revokedSessions = Number(res.meta?.changes ?? 0);
    }
  }

  return ok(c, { changed: true, revokedSessions });
});

// 11. Forgot Password -> Send 6-digit reset code via Resend email
authRoutes.post('/forgot-password', async (c) => {
  const ip = getClientIp(c);
  await enforceRateLimit(c.env.DB, `auth:forgot:ip:${ip}`, {
    max: 10,
    windowMs: 15 * 60_000,
    message: '请求过于频繁，请稍后再试',
  });

  const input = await parseJsonBody(c, forgotPasswordSchema);
  await enforceRateLimit(c.env.DB, `auth:forgot:email:${input.email}`, {
    max: 5,
    windowMs: 15 * 60_000,
    message: '该邮箱验证码发送过于频繁，请 15 分钟后再试',
  });
  await verifyTurnstileIfConfigured(c.env, input.turnstileToken, ip);

  if (!c.env.RESEND_API_KEY?.trim()) {
    throw new AppError(
      400,
      ErrorCodes.BAD_REQUEST,
      '服务端尚未配置邮件发送服务（RESEND_API_KEY），请联系站点管理员在后台为你重置密码',
    );
  }

  const db = createDb(c.env.DB);
  const now = Date.now();
  const userRow = await db.query.users.findFirst({ where: eq(users.email, input.email) });

  if (userRow && userRow.disabledAt === null) {
    // Invalidate any previous unconsumed reset codes for this user
    await db
      .update(passwordResetTokens)
      .set({ consumedAt: now })
      .where(
        and(eq(passwordResetTokens.userId, userRow.id), isNull(passwordResetTokens.consumedAt)),
      );

    const code = generateNumericCode(6);
    const codeHash = await sha256Hex(code);

    await db.insert(passwordResetTokens).values({
      id: generateId(),
      userId: userRow.id,
      email: input.email,
      codeHash,
      attempts: 0,
      expiresAt: now + RESET_CODE_TTL_MS,
      createdAt: now,
    });

    await sendPasswordResetEmail(c.env, {
      to: input.email,
      displayName: userRow.displayName,
      code,
      expiresMinutes: 15,
    });
  }

  // Always return a generic response to avoid email enumeration
  return ok(c, {
    sent: true,
    message: '如果该邮箱已注册，6 位重置验证码已发送至你的邮箱（15 分钟内有效）',
  });
});

// 12. Reset Password with 6-digit email verification code
authRoutes.post('/reset-password', async (c) => {
  const ip = getClientIp(c);
  await enforceRateLimit(c.env.DB, `auth:reset:ip:${ip}`, {
    max: 15,
    windowMs: 15 * 60_000,
    message: '重置尝试过于频繁，请稍后再试',
  });

  const input = await parseJsonBody(c, resetPasswordSchema);
  await enforceRateLimit(c.env.DB, `auth:reset:email:${input.email}`, {
    max: 10,
    windowMs: 15 * 60_000,
    message: '该邮箱重置尝试次数过多，请稍后再试',
  });
  await verifyTurnstileIfConfigured(c.env, input.turnstileToken, ip);

  const db = createDb(c.env.DB);
  const now = Date.now();

  const tokenRow = await db.query.passwordResetTokens.findFirst({
    where: and(
      eq(passwordResetTokens.email, input.email),
      isNull(passwordResetTokens.consumedAt),
    ),
    orderBy: [desc(passwordResetTokens.createdAt)],
  });

  if (!tokenRow || tokenRow.expiresAt < now || tokenRow.attempts >= 5) {
    throw new AppError(400, ErrorCodes.BAD_REQUEST, '验证码无效、已过期或尝试次数过多，请重新获取');
  }

  const submittedHash = await sha256Hex(input.code.trim());
  if (submittedHash !== tokenRow.codeHash) {
    await db
      .update(passwordResetTokens)
      .set({ attempts: tokenRow.attempts + 1 })
      .where(eq(passwordResetTokens.id, tokenRow.id));
    throw new AppError(400, ErrorCodes.BAD_REQUEST, '验证码不正确，请重新输入');
  }

  const userRow = await db.query.users.findFirst({ where: eq(users.id, tokenRow.userId) });
  if (!userRow || userRow.disabledAt !== null) {
    throw new AppError(403, ErrorCodes.FORBIDDEN, '该账号不可用，请联系管理员');
  }

  const nextHash = await hashPassword(input.newPassword);
  await Promise.all([
    db
      .update(passwordResetTokens)
      .set({ consumedAt: now })
      .where(eq(passwordResetTokens.id, tokenRow.id)),
    db
      .update(users)
      .set({ passwordHash: nextHash, updatedAt: now })
      .where(eq(users.id, userRow.id)),
    db
      .update(refreshTokens)
      .set({ revokedAt: now })
      .where(and(eq(refreshTokens.userId, userRow.id), isNull(refreshTokens.revokedAt))),
  ]);

  return ok(c, { reset: true });
});

// 13. Active Session Management
authRoutes.get('/sessions', requireAuth, async (c) => {
  const { userId } = getAuth(c);
  const db = createDb(c.env.DB);
  const now = Date.now();

  const rawCurrentRefresh = getCookie(c, REFRESH_COOKIE_NAME) || c.req.header('X-Refresh-Token');
  const currentHash = rawCurrentRefresh ? await sha256Hex(rawCurrentRefresh) : null;

  const rows = await db
    .select()
    .from(refreshTokens)
    .where(
      and(
        eq(refreshTokens.userId, userId),
        isNull(refreshTokens.revokedAt),
        gt(refreshTokens.expiresAt, now),
      ),
    )
    .orderBy(desc(refreshTokens.createdAt))
    .limit(50);

  const items: SessionItem[] = rows.map((r) => ({
    id: r.id,
    deviceId: r.deviceId,
    userAgent: r.userAgent,
    ipAddress: r.ipAddress,
    createdAt: r.createdAt,
    lastUsedAt: r.lastUsedAt ?? r.createdAt,
    expiresAt: r.expiresAt,
    isCurrent: Boolean(currentHash && r.tokenHash === currentHash),
  }));

  return ok(c, { items });
});

authRoutes.delete('/sessions/:id', requireAuth, async (c) => {
  const { userId } = getAuth(c);
  const id = c.req.param('id');
  const db = createDb(c.env.DB);
  const now = Date.now();

  const existing = await db.query.refreshTokens.findFirst({
    where: and(eq(refreshTokens.id, id), eq(refreshTokens.userId, userId)),
  });
  if (!existing) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '会话不存在');
  }

  await db.update(refreshTokens).set({ revokedAt: now }).where(eq(refreshTokens.id, id));

  const rawCurrentRefresh = getCookie(c, REFRESH_COOKIE_NAME) || c.req.header('X-Refresh-Token');
  const currentHash = rawCurrentRefresh ? await sha256Hex(rawCurrentRefresh) : null;
  const revokedCurrent = Boolean(currentHash && existing.tokenHash === currentHash);
  if (revokedCurrent) {
    deleteCookie(c, ACCESS_COOKIE_NAME, { path: '/' });
    deleteCookie(c, REFRESH_COOKIE_NAME, { path: '/api/v1/auth' });
  }

  return ok(c, { revoked: true, id, revokedCurrent });
});

authRoutes.post('/sessions/revoke-others', requireAuth, async (c) => {
  const { userId } = getAuth(c);
  const includeAll = c.req.query('all') === 'true';
  const db = createDb(c.env.DB);
  const now = Date.now();

  const rawCurrentRefresh = getCookie(c, REFRESH_COOKIE_NAME) || c.req.header('X-Refresh-Token');
  const currentHash = rawCurrentRefresh ? await sha256Hex(rawCurrentRefresh) : null;

  let revokedCount = 0;
  if (!includeAll && currentHash) {
    const res = await c.env.DB.prepare(
      `UPDATE refresh_tokens
       SET revoked_at = ?
       WHERE user_id = ? AND revoked_at IS NULL AND token_hash != ?`,
    )
      .bind(now, userId, currentHash)
      .run();
    revokedCount = Number(res.meta?.changes ?? 0);
  } else {
    const res = await c.env.DB.prepare(
      `UPDATE refresh_tokens
       SET revoked_at = ?
       WHERE user_id = ? AND revoked_at IS NULL`,
    )
      .bind(now, userId)
      .run();
    revokedCount = Number(res.meta?.changes ?? 0);
    if (includeAll) {
      deleteCookie(c, ACCESS_COOKIE_NAME, { path: '/' });
      deleteCookie(c, REFRESH_COOKIE_NAME, { path: '/api/v1/auth' });
    }
  }

  // Keep lint happy if `ne` is used or ensure clean imports
  void db;
  void ne;
  return ok(c, { revokedCount, includeAll });
});

// Rotate .ics calendar subscription token
authRoutes.post('/me/calendar-token/rotate', requireAuth, async (c) => {
  const { userId, workspaceId } = getAuth(c);
  const db = createDb(c.env.DB);
  const newToken = randomToken(24);
  await db
    .update(users)
    .set({ calendarFeedToken: newToken, updatedAt: Date.now() })
    .where(eq(users.id, userId));

  const userRow = (await db.query.users.findFirst({ where: eq(users.id, userId) }))!;
  const ws = (await db.query.workspaces.findFirst({ where: eq(workspaces.id, workspaceId) }))!;
  return ok(c, await buildUserProfile(c, userRow, ws));
});
