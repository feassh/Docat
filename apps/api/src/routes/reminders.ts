import {
  createDb,
  documents,
  notificationChannels,
  reminderChannels,
  reminderDeliveries,
  reminders,
  nextSyncSeq,
} from '@docat/db';
import {
  ErrorCodes,
  completeReminderSchema,
  computeNextTriggerAt,
  createReminderSchema,
  generateId,
  snoozeReminderSchema,
  updateReminderSchema,
  type ChannelType,
  type DeliveryLogItem,
  type ReminderItem,
} from '@docat/shared';
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import { Hono } from 'hono';
import type { AppEnv } from '../env.js';
import { enqueueReminderDelivery } from '../jobs/scheduler.js';
import { AppError, ok, parseJsonBody } from '../lib/response.js';
import { getAuth, requireAuth } from '../middleware/auth.js';

export const reminderRoutes = new Hono<AppEnv>();
reminderRoutes.use('*', requireAuth);

async function hydrateReminders(
  db: ReturnType<typeof createDb>,
  rows: Array<typeof reminders.$inferSelect>,
): Promise<ReminderItem[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const docIds = Array.from(new Set(rows.map((r) => r.documentId).filter(Boolean))) as string[];

  const bindings = await db
    .select()
    .from(reminderChannels)
    .where(inArray(reminderChannels.reminderId, ids));

  const docTitles = new Map<string, string>();
  if (docIds.length > 0) {
    const docs = await db
      .select({ id: documents.id, title: documents.title })
      .from(documents)
      .where(inArray(documents.id, docIds));
    for (const d of docs) docTitles.set(d.id, d.title);
  }

  const chMap = new Map<string, string[]>();
  for (const b of bindings) {
    const arr = chMap.get(b.reminderId) ?? [];
    arr.push(b.channelId);
    chMap.set(b.reminderId, arr);
  }

  return rows.map((r) => ({
    id: r.id,
    workspaceId: r.workspaceId,
    documentId: r.documentId,
    documentTitle: r.documentId ? (docTitles.get(r.documentId) ?? null) : null,
    blockAnchor: r.blockAnchor,
    title: r.title,
    description: r.description,
    priority: r.priority as ReminderItem['priority'],
    timezone: r.timezone,
    startAt: r.startAt,
    rrule: r.rrule,
    advanceMinutes: r.advanceMinutes,
    nextTriggerAt: r.nextTriggerAt,
    lastTriggeredAt: r.lastTriggeredAt,
    status: r.status as ReminderItem['status'],
    channelIds: chMap.get(r.id) ?? [],
    version: r.version,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  }));
}

// 1. List reminders (filter by status or documentId)
reminderRoutes.get('/', async (c) => {
  const { workspaceId, userId } = getAuth(c);
  const statusFilter = c.req.query('status');
  const documentIdFilter = c.req.query('documentId');
  const db = createDb(c.env.DB);

  const conditions = [
    eq(reminders.workspaceId, workspaceId),
    eq(reminders.userId, userId),
    isNull(reminders.deletedAt),
  ];
  if (statusFilter && statusFilter !== 'all') {
    conditions.push(eq(reminders.status, statusFilter));
  }
  if (documentIdFilter) {
    conditions.push(eq(reminders.documentId, documentIdFilter));
  }

  const rows = await db
    .select()
    .from(reminders)
    .where(and(...conditions))
    .orderBy(asc(reminders.nextTriggerAt), desc(reminders.createdAt));

  return ok(c, { items: await hydrateReminders(db, rows) });
});

// 2. Create reminder
reminderRoutes.post('/', async (c) => {
  const { workspaceId, userId } = getAuth(c);
  const input = await parseJsonBody(c, createReminderSchema);
  const db = createDb(c.env.DB);
  const now = Date.now();

  if (input.documentId) {
    const doc = await db.query.documents.findFirst({
      where: and(
        eq(documents.id, input.documentId),
        eq(documents.workspaceId, workspaceId),
        isNull(documents.deletedAt),
      ),
    });
    if (!doc) {
      throw new AppError(404, ErrorCodes.NOT_FOUND, '关联的文档不存在');
    }
  }

  // Resolve target channels: explicit channelIds OR user's default enabled channels
  let targetChannelIds: string[] = [];
  if (input.channelIds !== undefined) {
    if (input.channelIds.length > 0) {
      const owned = await db
        .select({ id: notificationChannels.id })
        .from(notificationChannels)
        .where(
          and(
            eq(notificationChannels.userId, userId),
            inArray(notificationChannels.id, input.channelIds),
          ),
        );
      targetChannelIds = owned.map((o) => o.id);
    }
  } else {
    const defaults = await db
      .select({ id: notificationChannels.id })
      .from(notificationChannels)
      .where(
        and(
          eq(notificationChannels.userId, userId),
          eq(notificationChannels.isDefault, 1),
          eq(notificationChannels.isEnabled, 1),
        ),
      );
    targetChannelIds = defaults.map((d) => d.id);
  }

  // Compute initial nextTriggerAt (allow slight past timestamps up to 2 min so immediate creation still triggers)
  const nextTriggerAt = computeNextTriggerAt({
    startAt: input.startAt,
    timezone: input.timezone,
    rrule: input.rrule ?? null,
    advanceMinutes: input.advanceMinutes,
    afterUtcMs: now - 120_000,
    inclusive: true,
  });

  const reminderId = input.id ?? generateId();
  const syncSeq = await nextSyncSeq(c.env.DB, workspaceId);

  await db.insert(reminders).values({
    id: reminderId,
    workspaceId,
    userId,
    documentId: input.documentId ?? null,
    blockAnchor: input.blockAnchor ?? null,
    title: input.title,
    description: input.description ?? null,
    priority: input.priority,
    timezone: input.timezone,
    startAt: input.startAt,
    rrule: input.rrule ?? null,
    advanceMinutes: input.advanceMinutes,
    nextTriggerAt,
    status: nextTriggerAt ? 'active' : 'expired',
    version: 1,
    syncSeq,
    createdAt: now,
    updatedAt: now,
  });

  if (targetChannelIds.length > 0) {
    await db.insert(reminderChannels).values(
      targetChannelIds.map((channelId) => ({
        reminderId,
        channelId,
      })),
    );
  }

  const created = (await db.query.reminders.findFirst({ where: eq(reminders.id, reminderId) }))!;
  const [hydrated] = await hydrateReminders(db, [created]);
  return ok(c, hydrated!, 201);
});

// 3. Update reminder
reminderRoutes.patch('/:id', async (c) => {
  const { workspaceId, userId } = getAuth(c);
  const id = c.req.param('id');
  const input = await parseJsonBody(c, updateReminderSchema);
  const db = createDb(c.env.DB);
  const now = Date.now();

  const existing = await db.query.reminders.findFirst({
    where: and(
      eq(reminders.id, id),
      eq(reminders.workspaceId, workspaceId),
      eq(reminders.userId, userId),
      isNull(reminders.deletedAt),
    ),
  });
  if (!existing) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '提醒不存在');
  }

  const nextStartAt = input.startAt ?? existing.startAt;
  const nextTimezone = input.timezone ?? existing.timezone;
  const nextRRule = input.rrule !== undefined ? input.rrule : existing.rrule;
  const nextAdvance = input.advanceMinutes ?? existing.advanceMinutes;
  let nextStatus = input.status ?? existing.status;
  let nextTriggerAt = existing.nextTriggerAt;

  const scheduleChanged =
    input.startAt !== undefined ||
    input.timezone !== undefined ||
    input.rrule !== undefined ||
    input.advanceMinutes !== undefined ||
    (input.status === 'active' && existing.status !== 'active');

  if (scheduleChanged && (nextStatus === 'active' || nextStatus === 'snoozed')) {
    nextTriggerAt = computeNextTriggerAt({
      startAt: nextStartAt,
      timezone: nextTimezone,
      rrule: nextRRule,
      advanceMinutes: nextAdvance,
      afterUtcMs: now - 120_000,
      inclusive: true,
    });
    if (!nextTriggerAt) nextStatus = 'expired';
  } else if (nextStatus === 'completed' || nextStatus === 'paused') {
    nextTriggerAt = null;
  }

  const syncSeq = await nextSyncSeq(c.env.DB, workspaceId);
  await db
    .update(reminders)
    .set({
      documentId: input.documentId !== undefined ? input.documentId : existing.documentId,
      blockAnchor: input.blockAnchor !== undefined ? input.blockAnchor : existing.blockAnchor,
      title: input.title ?? existing.title,
      description: input.description !== undefined ? input.description : existing.description,
      priority: input.priority ?? existing.priority,
      timezone: nextTimezone,
      startAt: nextStartAt,
      rrule: nextRRule,
      advanceMinutes: nextAdvance,
      nextTriggerAt,
      status: nextStatus,
      version: existing.version + 1,
      syncSeq,
      updatedAt: now,
    })
    .where(eq(reminders.id, id));

  if (input.channelIds !== undefined) {
    await db.delete(reminderChannels).where(eq(reminderChannels.reminderId, id));
    if (input.channelIds.length > 0) {
      const owned = await db
        .select({ id: notificationChannels.id })
        .from(notificationChannels)
        .where(
          and(
            eq(notificationChannels.userId, userId),
            inArray(notificationChannels.id, input.channelIds),
          ),
        );
      if (owned.length > 0) {
        await db.insert(reminderChannels).values(
          owned.map((o) => ({ reminderId: id, channelId: o.id })),
        );
      }
    }
  }

  const updated = (await db.query.reminders.findFirst({ where: eq(reminders.id, id) }))!;
  const [hydrated] = await hydrateReminders(db, [updated]);
  return ok(c, hydrated!);
});

// 4. Mark completed (for recurring RRULE reminders, defaults to advancing to next occurrence unless mode === 'series')
reminderRoutes.post('/:id/complete', async (c) => {
  const { workspaceId, userId } = getAuth(c);
  const id = c.req.param('id');
  const db = createDb(c.env.DB);
  const now = Date.now();

  let mode: 'occurrence' | 'series' = 'occurrence';
  try {
    const raw = await c.req.json();
    const parsed = completeReminderSchema.safeParse(raw);
    if (parsed.success && parsed.data.mode) {
      mode = parsed.data.mode;
    }
  } catch {
    // Empty body is valid -> default mode
  }

  const existing = await db.query.reminders.findFirst({
    where: and(
      eq(reminders.id, id),
      eq(reminders.workspaceId, workspaceId),
      eq(reminders.userId, userId),
      isNull(reminders.deletedAt),
    ),
  });
  if (!existing) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '提醒不存在');
  }

  let nextStatus: 'active' | 'completed' = 'completed';
  let nextTriggerAt: number | null = null;
  let nextLastTriggeredAt = existing.lastTriggeredAt;

  if (existing.rrule && mode === 'occurrence') {
    const anchorAfter = Math.max(existing.nextTriggerAt ?? now, now);
    const upcoming = computeNextTriggerAt({
      startAt: existing.startAt,
      timezone: existing.timezone,
      rrule: existing.rrule,
      advanceMinutes: existing.advanceMinutes,
      afterUtcMs: anchorAfter,
      inclusive: false,
    });
    if (upcoming) {
      nextStatus = 'active';
      nextTriggerAt = upcoming;
      nextLastTriggeredAt = now;
    }
  }

  const syncSeq = await nextSyncSeq(c.env.DB, workspaceId);
  await db
    .update(reminders)
    .set({
      status: nextStatus,
      nextTriggerAt,
      lastTriggeredAt: nextLastTriggeredAt,
      version: existing.version + 1,
      syncSeq,
      updatedAt: now,
    })
    .where(eq(reminders.id, id));

  const updated = (await db.query.reminders.findFirst({ where: eq(reminders.id, id) }))!;
  const [hydrated] = await hydrateReminders(db, [updated]);
  return ok(c, hydrated!);
});

// 5. Snooze reminder
reminderRoutes.post('/:id/snooze', async (c) => {
  const { workspaceId, userId } = getAuth(c);
  const id = c.req.param('id');
  const input = await parseJsonBody(c, snoozeReminderSchema);
  const db = createDb(c.env.DB);
  const now = Date.now();

  const existing = await db.query.reminders.findFirst({
    where: and(
      eq(reminders.id, id),
      eq(reminders.workspaceId, workspaceId),
      eq(reminders.userId, userId),
      isNull(reminders.deletedAt),
    ),
  });
  if (!existing) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '提醒不存在');
  }

  const targetMs = input.until ?? now + (input.minutes ?? 15) * 60_000;
  const syncSeq = await nextSyncSeq(c.env.DB, workspaceId);

  await db
    .update(reminders)
    .set({
      status: 'snoozed',
      nextTriggerAt: targetMs,
      version: existing.version + 1,
      syncSeq,
      updatedAt: now,
    })
    .where(eq(reminders.id, id));

  const updated = (await db.query.reminders.findFirst({ where: eq(reminders.id, id) }))!;
  const [hydrated] = await hydrateReminders(db, [updated]);
  return ok(c, hydrated!);
});

// 6. Manual immediate trigger (handy for testing / manual nudge)
reminderRoutes.post('/:id/trigger-now', async (c) => {
  const { workspaceId, userId } = getAuth(c);
  const id = c.req.param('id');
  const db = createDb(c.env.DB);

  const existing = await db.query.reminders.findFirst({
    where: and(
      eq(reminders.id, id),
      eq(reminders.workspaceId, workspaceId),
      eq(reminders.userId, userId),
      isNull(reminders.deletedAt),
    ),
  });
  if (!existing) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '提醒不存在');
  }

  const result = await enqueueReminderDelivery(c.env, existing, Date.now(), { bypassQuietHours: true });
  return ok(c, result);
});

// 7. Delivery audit logs for a reminder
reminderRoutes.get('/:id/deliveries', async (c) => {
  const { workspaceId, userId } = getAuth(c);
  const id = c.req.param('id');
  const db = createDb(c.env.DB);

  const existing = await db.query.reminders.findFirst({
    where: and(
      eq(reminders.id, id),
      eq(reminders.workspaceId, workspaceId),
      eq(reminders.userId, userId),
    ),
  });
  if (!existing) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '提醒不存在');
  }

  const rows = await db
    .select({
      id: reminderDeliveries.id,
      reminderId: reminderDeliveries.reminderId,
      channelId: reminderDeliveries.channelId,
      channelName: notificationChannels.name,
      channelType: notificationChannels.type,
      scheduledAt: reminderDeliveries.scheduledAt,
      status: reminderDeliveries.status,
      attemptCount: reminderDeliveries.attemptCount,
      responseCode: reminderDeliveries.responseCode,
      errorMessage: reminderDeliveries.errorMessage,
      sentAt: reminderDeliveries.sentAt,
      createdAt: reminderDeliveries.createdAt,
    })
    .from(reminderDeliveries)
    .leftJoin(notificationChannels, eq(notificationChannels.id, reminderDeliveries.channelId))
    .where(eq(reminderDeliveries.reminderId, id))
    .orderBy(desc(reminderDeliveries.createdAt))
    .limit(50);

  const items: DeliveryLogItem[] = rows.map((r) => ({
    id: r.id,
    reminderId: r.reminderId,
    channelId: r.channelId,
    channelName: r.channelName ?? undefined,
    channelType: (r.channelType as ChannelType | null) ?? undefined,
    scheduledAt: r.scheduledAt,
    status: r.status as DeliveryLogItem['status'],
    attemptCount: r.attemptCount,
    responseCode: r.responseCode,
    errorMessage: r.errorMessage,
    sentAt: r.sentAt,
    createdAt: r.createdAt,
  }));

  return ok(c, { items });
});

// 8. Soft delete reminder
reminderRoutes.delete('/:id', async (c) => {
  const { workspaceId, userId } = getAuth(c);
  const id = c.req.param('id');
  const db = createDb(c.env.DB);
  const now = Date.now();

  const existing = await db.query.reminders.findFirst({
    where: and(
      eq(reminders.id, id),
      eq(reminders.workspaceId, workspaceId),
      eq(reminders.userId, userId),
      isNull(reminders.deletedAt),
    ),
  });
  if (!existing) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '提醒不存在');
  }

  const syncSeq = await nextSyncSeq(c.env.DB, workspaceId);
  await db
    .update(reminders)
    .set({
      deletedAt: now,
      nextTriggerAt: null,
      version: existing.version + 1,
      syncSeq,
      updatedAt: now,
    })
    .where(eq(reminders.id, id));

  return ok(c, { deleted: true });
});
