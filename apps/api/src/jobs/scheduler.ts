import {
  createDb,
  documents,
  notificationChannels,
  reminderChannels,
  reminderDeliveries,
  reminders,
  users,
} from '@docat/db';
import {
  computeNextTriggerAt,
  generateId,
  isWithinQuietHours,
  nextQuietHoursEndUtc,
  type NotifyQueueMessage,
  type QuietHoursConfig,
} from '@docat/shared';
import { and, eq, inArray, isNull, lte } from 'drizzle-orm';
import type { Env } from '../env.js';
import { processSingleDelivery } from './consumer.js';

export interface EnqueueResult {
  queuedCount: number;
  deferredUntil?: number | null;
  deliveryIds: string[];
}

/**
 * Fans out a reminder into per-channel idempotent deliveries and publishes them to Cloudflare Queues.
 * Falls back to direct dispatch if `NOTIFY_QUEUE` is not bound (useful in lightweight local/unit tests).
 */
export async function enqueueReminderDelivery(
  env: Env,
  reminder: typeof reminders.$inferSelect,
  scheduledAt: number,
  options: { bypassQuietHours?: boolean; fetchImpl?: typeof fetch } = {},
): Promise<EnqueueResult> {
  const db = createDb(env.DB);
  const now = Date.now();

  // Check user quiet hours unless high priority or bypassed
  if (!options.bypassQuietHours && reminder.priority !== 'high') {
    const userRow = await db.query.users.findFirst({ where: eq(users.id, reminder.userId) });
    const quietHours: QuietHoursConfig | null = userRow?.quietHoursJson
      ? JSON.parse(userRow.quietHoursJson)
      : null;

    if (quietHours && isWithinQuietHours(now, userRow?.timezone || reminder.timezone, quietHours)) {
      if (quietHours.behavior === 'mute') {
        return { queuedCount: 0, deliveryIds: [] };
      }
      // Defer to quiet hours end
      const deferTo = nextQuietHoursEndUtc(now, userRow?.timezone || reminder.timezone, quietHours);
      await db
        .update(reminders)
        .set({
          status: 'snoozed',
          nextTriggerAt: deferTo,
          updatedAt: now,
        })
        .where(eq(reminders.id, reminder.id));
      return { queuedCount: 0, deferredUntil: deferTo, deliveryIds: [] };
    }
  }

  // Load enabled bound channels
  const bindings = await db
    .select({ channelId: reminderChannels.channelId })
    .from(reminderChannels)
    .where(eq(reminderChannels.reminderId, reminder.id));

  if (bindings.length === 0) {
    return { queuedCount: 0, deliveryIds: [] };
  }

  const enabledChannels = await db
    .select()
    .from(notificationChannels)
    .where(
      and(
        eq(notificationChannels.userId, reminder.userId),
        eq(notificationChannels.isEnabled, 1),
        inArray(
          notificationChannels.id,
          bindings.map((b) => b.channelId),
        ),
      ),
    );

  if (enabledChannels.length === 0) {
    return { queuedCount: 0, deliveryIds: [] };
  }

  let docLink: NotifyQueueMessage['payload']['docLink'];
  if (reminder.documentId) {
    const doc = await db.query.documents.findFirst({
      where: eq(documents.id, reminder.documentId),
    });
    if (doc) {
      const appBase = (env.APP_BASE_URL || 'https://docat.app').replace(/\/$/, '');
      const anchor = reminder.blockAnchor ? `#${encodeURIComponent(reminder.blockAnchor)}` : '';
      docLink = {
        docId: doc.id,
        docTitle: doc.title,
        webUrl: `${appBase}/docs/${doc.id}${anchor}`,
        deepLink: `docat://docs/${doc.id}${anchor}`,
      };
    }
  }

  const deliveryIds: string[] = [];

  for (const ch of enabledChannels) {
    const deliveryId = generateId();
    const idempotencyKey = `${reminder.id}:${scheduledAt}:${ch.id}`;

    // Idempotent insert: ignore duplicate (reminder, scheduledAt, channel)
    const insertRes = await env.DB.prepare(
      `INSERT INTO reminder_deliveries
       (id, idempotency_key, reminder_id, channel_id, scheduled_at, status, attempt_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'queued', 0, ?, ?)
       ON CONFLICT(idempotency_key) DO NOTHING`,
    )
      .bind(deliveryId, idempotencyKey, reminder.id, ch.id, scheduledAt, now, now)
      .run();

    if ((insertRes.meta?.changes ?? 0) === 0) {
      continue; // Already queued/sent for this occurrence
    }

    const queueMsg: NotifyQueueMessage = {
      deliveryId,
      reminderId: reminder.id,
      channelId: ch.id,
      userId: reminder.userId,
      scheduledAt,
      payload: {
        reminderId: reminder.id,
        title: reminder.title,
        body: reminder.description ?? '',
        scheduledAt,
        timezone: reminder.timezone,
        priority: reminder.priority as 'low' | 'normal' | 'high',
        docLink,
      },
    };

    if (env.NOTIFY_QUEUE) {
      await env.NOTIFY_QUEUE.send(queueMsg);
    } else {
      await processSingleDelivery(env, queueMsg, { fetchImpl: options.fetchImpl });
    }

    deliveryIds.push(deliveryId);
  }

  return { queuedCount: deliveryIds.length, deliveryIds };
}

/**
 * Cron Trigger entry point (runs every minute).
 * Scans due reminders via partial composite index `idx_reminders_due`, atomically claims each row
 * with optimistic locking (`version`), advances `next_trigger_at`, and fans out to Queues.
 */
export async function runScheduledReminders(
  env: Env,
  nowMs = Date.now(),
  options: { fetchImpl?: typeof fetch } = {},
): Promise<{ scanned: number; claimed: number; queuedDeliveries: number }> {
  const db = createDb(env.DB);

  const dueRows = await db
    .select()
    .from(reminders)
    .where(
      and(
        isNull(reminders.deletedAt),
        inArray(reminders.status, ['active', 'snoozed']),
        lte(reminders.nextTriggerAt, nowMs),
      ),
    )
    .limit(100);

  let claimed = 0;
  let queuedDeliveries = 0;

  for (const row of dueRows) {
    if (!row.nextTriggerAt) continue;
    const firedAt = row.nextTriggerAt;

    // Calculate next recurrence occurrence (if rrule exists)
    const nextTriggerAt = row.rrule
      ? computeNextTriggerAt({
          startAt: row.startAt,
          timezone: row.timezone,
          rrule: row.rrule,
          advanceMinutes: row.advanceMinutes,
          afterUtcMs: Math.max(firedAt, nowMs),
          inclusive: false,
        })
      : null;

    // One-time reminders stay 'active' with next_trigger_at = NULL so they remain visible until completed
    const nextStatus = row.status === 'snoozed' ? 'active' : row.status;

    // Atomic claim prevents duplicate sends across overlapping cron invocations
    const claimRes = await env.DB.prepare(
      `UPDATE reminders
       SET next_trigger_at = ?,
           last_triggered_at = ?,
           status = ?,
           version = version + 1,
           updated_at = ?
       WHERE id = ? AND version = ? AND deleted_at IS NULL`,
    )
      .bind(nextTriggerAt, nowMs, nextStatus, nowMs, row.id, row.version)
      .run();

    if ((claimRes.meta?.changes ?? 0) === 0) {
      continue;
    }

    claimed++;
    const fanout = await enqueueReminderDelivery(env, row, firedAt, {
      fetchImpl: options.fetchImpl,
    });
    queuedDeliveries += fanout.queuedCount;
  }

  return { scanned: dueRows.length, claimed, queuedDeliveries };
}
