import {
  authAccounts,
  createDb,
  documents,
  inviteCodes,
  nextSyncSeq,
  refreshTokens,
  upsertDocumentFts,
  users,
  workspaces,
} from '@docat/db';
import { compileMarkdown } from '@docat/markdown';
import {
  ErrorCodes,
  generateId,
  loginSchema,
  randomToken,
  refreshTokenSchema,
  registerSchema,
  updateProfileSchema,
  type AuthStatusResponse,
  type UserProfile,
} from '@docat/shared';
import { and, eq } from 'drizzle-orm';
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
  ACCESS_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  getAuth,
  requireAuth,
} from '../middleware/auth.js';

const ACCESS_TTL_SECONDS = 15 * 60; // 15 min
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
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

function getJwtSecret(env: AppEnv['Bindings']): string {
  return env.JWT_SECRET || 'dev-jwt-secret-please-change-in-production-32bytes';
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
): Promise<{ id: string; name: string }> {
  const db = createDb(env.DB);
  const existing = await db.query.workspaces.findFirst({
    where: eq(workspaces.ownerId, user.id),
  });
  if (existing) {
    return { id: existing.id, name: existing.name };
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

  return { id: workspaceId, name: workspaceName };
}

async function buildUserProfile(
  c: Context<AppEnv>,
  userRow: typeof users.$inferSelect,
  workspace: { id: string; name: string },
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
    calendarFeedToken: token,
    calendarFeedUrl: token ? `${origin}/api/v1/calendar/${token}.ics` : null,
    workspaceId: workspace.id,
    workspaceName: workspace.name,
  };
}

async function issueSession(
  c: Context<AppEnv>,
  userRow: typeof users.$inferSelect,
  workspace: { id: string; name: string },
) {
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

  await db.insert(refreshTokens).values({
    id: generateId(),
    userId: userRow.id,
    deviceId: c.req.header('X-Device-Id') ?? null,
    tokenHash,
    expiresAt: now + REFRESH_TTL_MS,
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
  };
  return ok(c, data);
});

// 1. Register (First user atomically becomes Admin without invite code; subsequent users MUST use a single-use invite code)
authRoutes.post('/register', async (c) => {
  const input = await parseJsonBody(c, registerSchema);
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
  const input = await parseJsonBody(c, loginSchema);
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

// 7. Refresh Token Rotation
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

  if (!existing || existing.revokedAt !== null || existing.expiresAt < now) {
    throw new AppError(401, ErrorCodes.UNAUTHORIZED, '刷新令牌无效或已过期，请重新登录');
  }

  await db
    .update(refreshTokens)
    .set({ revokedAt: now })
    .where(eq(refreshTokens.id, existing.id));

  const userRow = await db.query.users.findFirst({
    where: eq(users.id, existing.userId),
  });
  if (!userRow) {
    throw new AppError(401, ErrorCodes.UNAUTHORIZED, '用户不存在');
  }

  const workspace = await ensureUserWorkspaceAndWelcome(c.env, userRow);
  const session = await issueSession(c, userRow, workspace);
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

  await db.update(users).set(patch).where(eq(users.id, userId));

  const userRow = (await db.query.users.findFirst({ where: eq(users.id, userId) }))!;
  const ws = (await db.query.workspaces.findFirst({ where: eq(workspaces.id, workspaceId) }))!;

  return ok(c, await buildUserProfile(c, userRow, ws));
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
