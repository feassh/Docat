import { createDb, inviteCodes, users } from '@docat/db';
import {
  ErrorCodes,
  createInviteSchema,
  generateId,
  type AdminUserItem,
  type InviteCodeItem,
} from '@docat/shared';
import { desc, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import type { AppEnv } from '../env.js';
import { AppError, ok, parseJsonBody } from '../lib/response.js';
import { getAuth, requireAdmin, requireAuth } from '../middleware/auth.js';

// Unambiguous uppercase alphabet (excludes 0/O/1/I)
const INVITE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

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
    createdAt: r.createdAt,
  }));

  return ok(c, { items });
});
