import {
  assets,
  createDb,
  documentRevisions,
  documents,
  inviteCodes,
  publishedDocuments,
  refreshTokens,
  users,
  workspaces,
} from '@docat/db';
import {
  ErrorCodes,
  adminResetPasswordSchema,
  adminUpdateUserSchema,
  createInviteSchema,
  generateId,
  type AdminUserItem,
  type InviteCodeItem,
} from '@docat/shared';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { Hono } from 'hono';
import type { AppEnv } from '../env.js';
import { hashPassword } from '../lib/crypto.js';
import { AppError, ok, parseJsonBody } from '../lib/response.js';
import { getAuth, requireAdmin, requireAuth } from '../middleware/auth.js';
import { kvPublicKey } from './publish.js';

// Unambiguous uppercase alphabet (excludes 0/O/1/I)
const INVITE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const TEMP_PASSWORD_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz!@#$%';

function generateTempPassword(length = 14): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += TEMP_PASSWORD_ALPHABET[bytes[i]! % TEMP_PASSWORD_ALPHABET.length]!;
  }
  return out;
}

function generateInviteCode(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let chars = '';
  for (let i = 0; i < bytes.length; i++) {
    chars += INVITE_ALPHABET[bytes[i]! % INVITE_ALPHABET.length]!;
  }
  return `DOCAT-${chars.slice(0, 4)}-${chars.slice(4, 8)}`;
}

function computeInviteStatus(
  row: { usedBy: string | null; revokedAt: number | null; expiresAt: number | null },
  now: number,
): InviteCodeItem['status'] {
  if (row.revokedAt !== null) return 'revoked';
  if (row.usedBy !== null) return 'used';
  if (row.expiresAt !== null && row.expiresAt < now) return 'expired';
  return 'unused';
}

export const adminRoutes = new Hono<AppEnv>();
adminRoutes.use('*', requireAuth, requireAdmin);

// 1. List all single-use invite codes
adminRoutes.get('/invites', async (c) => {
  const db = createDb(c.env.DB);
  const now = Date.now();

  const rows = await db
    .select({
      id: inviteCodes.id,
      code: inviteCodes.code,
      note: inviteCodes.note,
      createdBy: inviteCodes.createdBy,
      usedBy: inviteCodes.usedBy,
      usedAt: inviteCodes.usedAt,
      expiresAt: inviteCodes.expiresAt,
      revokedAt: inviteCodes.revokedAt,
      createdAt: inviteCodes.createdAt,
      usedByEmail: users.email,
      usedByName: users.displayName,
    })
    .from(inviteCodes)
    .leftJoin(users, eq(users.id, inviteCodes.usedBy))
    .orderBy(desc(inviteCodes.createdAt))
    .limit(200);

  const items: InviteCodeItem[] = rows.map((r) => ({
    id: r.id,
    code: r.code,
    note: r.note,
    status: computeInviteStatus(r, now),
    createdBy: r.createdBy,
    usedBy: r.usedBy,
    usedByEmail: r.usedByEmail ?? null,
    usedByName: r.usedByName ?? null,
    usedAt: r.usedAt,
    expiresAt: r.expiresAt,
    revokedAt: r.revokedAt,
    createdAt: r.createdAt,
  }));

  return ok(c, { items });
});

// 2. Generate 1..20 single-use invite codes
adminRoutes.post('/invites', async (c) => {
  const { userId } = getAuth(c);
  const input = await parseJsonBody(c, createInviteSchema);
  const db = createDb(c.env.DB);
  const now = Date.now();
  const expiresAt = input.expiresInDays ? now + input.expiresInDays * 24 * 3600_000 : null;

  const created: InviteCodeItem[] = [];
  for (let i = 0; i < input.count; i++) {
    const id = generateId();
    const code = generateInviteCode();
    await db.insert(inviteCodes).values({
      id,
      code,
      note: input.note || null,
      createdBy: userId,
      expiresAt,
      createdAt: now,
    });
    created.push({
      id,
      code,
      note: input.note || null,
      status: 'unused',
      createdBy: userId,
      usedBy: null,
      usedByEmail: null,
      usedByName: null,
      usedAt: null,
      expiresAt,
      revokedAt: null,
      createdAt: now,
    });
  }

  return ok(c, { items: created }, 201);
});

// 3. Revoke an unused invite code
adminRoutes.delete('/invites/:id', async (c) => {
  const id = c.req.param('id');
  const db = createDb(c.env.DB);
  const existing = await db.query.inviteCodes.findFirst({
    where: eq(inviteCodes.id, id),
  });

  if (!existing) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '邀请码不存在');
  }
  if (existing.usedBy !== null) {
    throw new AppError(400, ErrorCodes.BAD_REQUEST, '该邀请码已被使用，无法作废');
  }

  await db
    .update(inviteCodes)
    .set({ revokedAt: Date.now() })
    .where(eq(inviteCodes.id, id));

  return ok(c, { revoked: true, id });
});

// 4. List registered users (Admin overview)
adminRoutes.get('/users', async (c) => {
  const db = createDb(c.env.DB);
  const rows = await db
    .select({
      id: users.id,
      email: users.email,
      displayName: users.displayName,
      role: users.role,
      disabledAt: users.disabledAt,
      createdAt: users.createdAt,
    })
    .from(users)
    .orderBy(desc(users.createdAt))
    .limit(200);

  const items: AdminUserItem[] = rows.map((r) => ({
    id: r.id,
    email: r.email,
    displayName: r.displayName,
    role: r.role === 'admin' ? 'admin' : 'user',
    disabledAt: r.disabledAt ?? null,
    createdAt: r.createdAt,
  }));

  return ok(c, { items });
});

// 5. Update user role or disabled status (Admin)
adminRoutes.patch('/users/:id', async (c) => {
  const { userId: actorId } = getAuth(c);
  const targetId = c.req.param('id');
  const input = await parseJsonBody(c, adminUpdateUserSchema);
  const db = createDb(c.env.DB);
  const now = Date.now();

  const target = await db.query.users.findFirst({ where: eq(users.id, targetId) });
  if (!target) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '目标用户不存在');
  }

  if (targetId === actorId) {
    if (input.disabled === true) {
      throw new AppError(400, ErrorCodes.BAD_REQUEST, '不能禁用当前登录的管理员账号');
    }
    if (input.role === 'user') {
      throw new AppError(400, ErrorCodes.BAD_REQUEST, '不能取消自己的管理员权限');
    }
  }

  const willDemoteOrDisableAdmin =
    target.role === 'admin' &&
    target.disabledAt === null &&
    (input.role === 'user' || input.disabled === true);

  if (willDemoteOrDisableAdmin) {
    const activeAdmins = await c.env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND disabled_at IS NULL`,
    ).first<{ cnt: number }>();
    if (Number(activeAdmins?.cnt ?? 0) <= 1) {
      throw new AppError(400, ErrorCodes.BAD_REQUEST, '系统至少需要保留一位活跃管理员');
    }
  }

  const patch: Partial<typeof users.$inferInsert> = { updatedAt: now };
  if (input.role !== undefined) patch.role = input.role;
  if (input.disabled !== undefined) {
    patch.disabledAt = input.disabled ? now : null;
  }

  await db.update(users).set(patch).where(eq(users.id, targetId));

  if (input.disabled === true) {
    await db
      .update(refreshTokens)
      .set({ revokedAt: now })
      .where(and(eq(refreshTokens.userId, targetId), isNull(refreshTokens.revokedAt)));
  }

  const updated = (await db.query.users.findFirst({ where: eq(users.id, targetId) }))!;
  const item: AdminUserItem = {
    id: updated.id,
    email: updated.email,
    displayName: updated.displayName,
    role: updated.role === 'admin' ? 'admin' : 'user',
    disabledAt: updated.disabledAt ?? null,
    createdAt: updated.createdAt,
  };

  return ok(c, item);
});

// 6. Reset a user's password and revoke all their active sessions (Admin)
adminRoutes.post('/users/:id/reset-password', async (c) => {
  const targetId = c.req.param('id');
  const input = await parseJsonBody(c, adminResetPasswordSchema);
  const db = createDb(c.env.DB);
  const now = Date.now();

  const target = await db.query.users.findFirst({ where: eq(users.id, targetId) });
  if (!target) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '目标用户不存在');
  }

  const tempPassword = input.newPassword ?? generateTempPassword(14);
  const passwordHash = await hashPassword(tempPassword);

  await Promise.all([
    db
      .update(users)
      .set({ passwordHash, updatedAt: now })
      .where(eq(users.id, targetId)),
    db
      .update(refreshTokens)
      .set({ revokedAt: now })
      .where(and(eq(refreshTokens.userId, targetId), isNull(refreshTokens.revokedAt))),
  ]);

  return ok(c, {
    userId: targetId,
    temporaryPassword: tempPassword,
  });
});

// 7. Permanently delete a user along with their workspace R2 objects & KV snapshots (Admin)
adminRoutes.delete('/users/:id', async (c) => {
  const { userId: actorId } = getAuth(c);
  const targetId = c.req.param('id');
  const db = createDb(c.env.DB);

  if (targetId === actorId) {
    throw new AppError(400, ErrorCodes.BAD_REQUEST, '不能删除当前登录的管理员账号');
  }

  const target = await db.query.users.findFirst({ where: eq(users.id, targetId) });
  if (!target) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '目标用户不存在');
  }

  if (target.role === 'admin' && target.disabledAt === null) {
    const activeAdmins = await c.env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND disabled_at IS NULL`,
    ).first<{ cnt: number }>();
    if (Number(activeAdmins?.cnt ?? 0) <= 1) {
      throw new AppError(400, ErrorCodes.BAD_REQUEST, '系统至少需要保留一位活跃管理员');
    }
  }

  const userWorkspaces = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.ownerId, targetId));
  const wsIds = userWorkspaces.map((w) => w.id);

  if (wsIds.length > 0) {
    const [wsAssets, wsDocs, wsPubs] = await Promise.all([
      db.select({ r2Key: assets.r2Key }).from(assets).where(inArray(assets.workspaceId, wsIds)),
      db
        .select({ id: documents.id, contentR2Key: documents.contentR2Key })
        .from(documents)
        .where(inArray(documents.workspaceId, wsIds)),
      db
        .select({ slug: publishedDocuments.slug, snapshotR2Key: publishedDocuments.snapshotR2Key })
        .from(publishedDocuments)
        .where(inArray(publishedDocuments.workspaceId, wsIds)),
    ]);

    const docIds = wsDocs.map((d) => d.id);
    const wsRevs =
      docIds.length > 0
        ? await db
            .select({ contentR2Key: documentRevisions.contentR2Key })
            .from(documentRevisions)
            .where(inArray(documentRevisions.documentId, docIds))
        : [];

    const r2Keys = new Set<string>();
    for (const a of wsAssets) if (a.r2Key) r2Keys.add(a.r2Key);
    for (const d of wsDocs) if (d.contentR2Key) r2Keys.add(d.contentR2Key);
    for (const r of wsRevs) if (r.contentR2Key) r2Keys.add(r.contentR2Key);
    for (const p of wsPubs) if (p.snapshotR2Key) r2Keys.add(p.snapshotR2Key);

    await Promise.all([
      ...Array.from(r2Keys).map((k) => c.env.BUCKET.delete(k)),
      ...wsPubs.map((p) => c.env.PUBLIC_KV.delete(kvPublicKey(p.slug))),
      ...wsIds.map((wid) =>
        c.env.DB.prepare('DELETE FROM documents_fts WHERE workspace_id = ?').bind(wid).run(),
      ),
    ]);
  }

  await db.delete(users).where(eq(users.id, targetId));
  return ok(c, { deleted: true, id: targetId });
});
