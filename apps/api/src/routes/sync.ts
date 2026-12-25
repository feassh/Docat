import { createDb, documents, reminders, syncSequences, userDevices } from '@docat/db';
import { encryptJson } from '@docat/notify';
import { ErrorCodes, generateId, registerDeviceSchema } from '@docat/shared';
import { and, asc, eq, gt } from 'drizzle-orm';
import { Hono } from 'hono';
import type { AppEnv } from '../env.js';
import { AppError, ok, parseJsonBody } from '../lib/response.js';
import { getAuth, requireAuth } from '../middleware/auth.js';
import { getEncryptionKey } from './channels.js';

export const syncRoutes = new Hono<AppEnv>();
syncRoutes.use('*', requireAuth);

/**
 * Delta Sync Pull endpoint (Phase 3 App readiness).
 * Returns incremental changes for documents & reminders since `cursor` (sync_seq).
 */
syncRoutes.get('/pull', async (c) => {
  const { workspaceId, userId } = getAuth(c);
  const cursor = Math.max(0, Number.parseInt(c.req.query('cursor') ?? '0', 10) || 0);
  const limit = Math.min(200, Math.max(1, Number.parseInt(c.req.query('limit') ?? '100', 10) || 100));
  const db = createDb(c.env.DB);

  const [docChanges, reminderChanges, seqRow] = await Promise.all([
    db
      .select({
        id: documents.id,
        parentId: documents.parentId,
        title: documents.title,
        icon: documents.icon,
        sortOrder: documents.sortOrder,
        excerpt: documents.excerpt,
        version: documents.version,
        syncSeq: documents.syncSeq,
        updatedAt: documents.updatedAt,
        deletedAt: documents.deletedAt,
      })
      .from(documents)
      .where(and(eq(documents.workspaceId, workspaceId), gt(documents.syncSeq, cursor)))
      .orderBy(asc(documents.syncSeq))
      .limit(limit),
    db
      .select({
        id: reminders.id,
        documentId: reminders.documentId,
        title: reminders.title,
        status: reminders.status,
        nextTriggerAt: reminders.nextTriggerAt,
        version: reminders.version,
        syncSeq: reminders.syncSeq,
        updatedAt: reminders.updatedAt,
        deletedAt: reminders.deletedAt,
      })
      .from(reminders)
      .where(
        and(
          eq(reminders.workspaceId, workspaceId),
          eq(reminders.userId, userId),
          gt(reminders.syncSeq, cursor),
        ),
      )
      .orderBy(asc(reminders.syncSeq))
      .limit(limit),
    db.query.syncSequences.findFirst({
      where: eq(syncSequences.workspaceId, workspaceId),
    }),
  ]);

  const maxDocSeq = docChanges.length > 0 ? docChanges[docChanges.length - 1]!.syncSeq : cursor;
  const maxRemSeq =
    reminderChanges.length > 0 ? reminderChanges[reminderChanges.length - 1]!.syncSeq : cursor;
  const nextCursor = Math.max(cursor, maxDocSeq, maxRemSeq);
  const latestSeq = seqRow?.currentSeq ?? nextCursor;

  return ok(c, {
    cursor,
    nextCursor,
    hasMore: nextCursor < latestSeq,
    documents: docChanges,
    reminders: reminderChanges,
  });
});

export const deviceRoutes = new Hono<AppEnv>();
deviceRoutes.use('*', requireAuth);

deviceRoutes.post('/', async (c) => {
  const { userId } = getAuth(c);
  const input = await parseJsonBody(c, registerDeviceSchema);
  const db = createDb(c.env.DB);
  const now = Date.now();

  const deviceId = input.id ?? generateId();
  const encryptedToken = input.pushToken
    ? await encryptJson({ token: input.pushToken }, getEncryptionKey(c.env))
    : null;

  const existing = await db.query.userDevices.findFirst({
    where: and(eq(userDevices.id, deviceId), eq(userDevices.userId, userId)),
  });

  if (existing) {
    await db
      .update(userDevices)
      .set({
        platform: input.platform,
        deviceName: input.deviceName ?? existing.deviceName,
        appVersion: input.appVersion ?? existing.appVersion,
        pushProvider: input.pushProvider ?? existing.pushProvider,
        pushTokenEncrypted: encryptedToken ?? existing.pushTokenEncrypted,
        lastActiveAt: now,
        updatedAt: now,
      })
      .where(eq(userDevices.id, deviceId));
  } else {
    await db.insert(userDevices).values({
      id: deviceId,
      userId,
      platform: input.platform,
      deviceName: input.deviceName ?? null,
      appVersion: input.appVersion ?? null,
      pushProvider: input.pushProvider ?? null,
      pushTokenEncrypted: encryptedToken,
      lastActiveAt: now,
      createdAt: now,
      updatedAt: now,
    });
  }

  return ok(c, { id: deviceId, platform: input.platform, registeredAt: now }, 201);
});

deviceRoutes.delete('/:id', async (c) => {
  const { userId } = getAuth(c);
  const id = c.req.param('id');
  const db = createDb(c.env.DB);

  const existing = await db.query.userDevices.findFirst({
    where: and(eq(userDevices.id, id), eq(userDevices.userId, userId)),
  });
  if (!existing) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '设备不存在');
  }

  await db.delete(userDevices).where(eq(userDevices.id, id));
  return ok(c, { deleted: true });
});
