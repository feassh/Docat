import {
  createDb,
  documents,
  notificationChannels,
  subscriptionChannels,
  subscriptionPayments,
  subscriptions,
  users,
} from '@docat/db';
import {
  CURRENCY_SYMBOLS,
  computeNextBillingAfter,
  computeSubscriptionNotifyAt,
  generateId,
  isWithinQuietHours,
  nextQuietHoursEndUtc,
  type BillingCycle,
  type NotifyQueueMessage,
  type QuietHoursConfig,
} from '@docat/shared';
import { and, eq, inArray, isNull, lte } from 'drizzle-orm';
import type { Env } from '../env.js';
import { processSingleDelivery } from './consumer.js';

export interface SubscriptionEnqueueResult {
  queuedCount: number;
  deferredUntil?: number | null;
  deliveryIds: string[];
}

function formatCycleLabel(cycle: BillingCycle, interval: number): string {
  const unit =
    cycle === 'daily' ? '天' : cycle === 'weekly' ? '周' : cycle === 'monthly' ? '个月' : '年';
  return interval === 1 ? `每${unit === '个月' ? '月' : unit}` : `每 ${interval} ${unit}`;
}

function formatDateInTz(ms: number, timezone: string): string {
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

/**
 * Fans out a subscription renewal reminder into per-channel idempotent deliveries
 * and publishes them to Cloudflare Queues (or directly dispatches when queue unbound).
 */
export async function enqueueSubscriptionDelivery(
  env: Env,
  sub: typeof subscriptions.$inferSelect,
  scheduledAt: number,
  options: { bypassQuietHours?: boolean; fetchImpl?: typeof fetch } = {},
): Promise<SubscriptionEnqueueResult> {
  const db = createDb(env.DB);
  const now = Date.now();

  // Check user quiet hours unless bypassed
  if (!options.bypassQuietHours) {
    const userRow = await db.query.users.findFirst({ where: eq(users.id, sub.userId) });
    const quietHours: QuietHoursConfig | null = userRow?.quietHoursJson
      ? JSON.parse(userRow.quietHoursJson)
      : null;

    if (quietHours && isWithinQuietHours(now, userRow?.timezone || sub.timezone, quietHours)) {
      if (quietHours.behavior === 'mute') {
        return { queuedCount: 0, deliveryIds: [] };
      }
      const deferTo = nextQuietHoursEndUtc(now, userRow?.timezone || sub.timezone, quietHours);
      await db
        .update(subscriptions)
        .set({ nextNotifyAt: deferTo, updatedAt: now })
        .where(eq(subscriptions.id, sub.id));
      return { queuedCount: 0, deferredUntil: deferTo, deliveryIds: [] };
    }
  }

  const bindings = await db
    .select({ channelId: subscriptionChannels.channelId })
    .from(subscriptionChannels)
    .where(eq(subscriptionChannels.subscriptionId, sub.id));

  if (bindings.length === 0) {
    return { queuedCount: 0, deliveryIds: [] };
  }

  const enabledChannels = await db
    .select()
    .from(notificationChannels)
    .where(
      and(
        eq(notificationChannels.userId, sub.userId),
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

  const price = sub.priceCents / 100;
  const symbol = CURRENCY_SYMBOLS[sub.currency] ?? `${sub.currency} `;
  const daysLeft = Math.max(0, Math.ceil((sub.nextBillingAt - now) / 86_400_000));
  const daysText = daysLeft === 0 ? '今日即将扣费' : `还有 ${daysLeft} 天扣费`;
  const billingDateStr = formatDateInTz(sub.nextBillingAt, sub.timezone);
  const cycleText = formatCycleLabel(sub.billingCycle as BillingCycle, sub.billingInterval);

  const bodyLines = [
    `订阅服务：${sub.icon ? `${sub.icon} ` : ''}${sub.name}（${sub.category}）`,
    `续费金额：${symbol}${price.toFixed(2)} ${sub.currency} / ${cycleText}`,
    `扣费日期：${billingDateStr}（${daysText}）`,
    sub.paymentMethod ? `支付方式：${sub.paymentMethod}` : '',
    `自动续费：${sub.autoRenew ? '已开启' : '未开启（需手动续费）'}`,
    sub.notes ? `备注：${sub.notes}` : '',
    sub.url ? `管理地址：${sub.url}` : '',
  ].filter(Boolean);

  let docLink: NotifyQueueMessage['payload']['docLink'];
  if (sub.documentId) {
    const doc = await db.query.documents.findFirst({ where: eq(documents.id, sub.documentId) });
    if (doc) {
      const appBase = (env.APP_BASE_URL || 'https://docat.app').replace(/\/$/, '');
      docLink = {
        docId: doc.id,
        docTitle: doc.title,
        webUrl: `${appBase}/docs/${doc.id}`,
        deepLink: `docat://docs/${doc.id}`,
      };
    }
  } else if (sub.url) {
    docLink = {
      docId: sub.id,
      docTitle: `管理 ${sub.name}`,
      webUrl: sub.url,
      deepLink: sub.url,
    };
  }

  const deliveryIds: string[] = [];

  for (const ch of enabledChannels) {
    const deliveryId = generateId();
    const idempotencyKey = `sub:${sub.id}:${scheduledAt}:${ch.id}`;

    const insertRes = await env.DB.prepare(
      `INSERT INTO subscription_deliveries
       (id, idempotency_key, subscription_id, channel_id, scheduled_at, status, attempt_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'queued', 0, ?, ?)
       ON CONFLICT(idempotency_key) DO NOTHING`,
    )
      .bind(deliveryId, idempotencyKey, sub.id, ch.id, scheduledAt, now, now)
      .run();

    if ((insertRes.meta?.changes ?? 0) === 0) {
      continue;
    }

    const queueMsg: NotifyQueueMessage = {
      source: 'subscription',
      deliveryId,
      reminderId: sub.id,
      subscriptionId: sub.id,
      channelId: ch.id,
      userId: sub.userId,
      scheduledAt,
      payload: {
        reminderId: sub.id,
        title: `订阅续费提醒：${sub.name}（${symbol}${price.toFixed(2)}）`,
        body: bodyLines.join('\n'),
        scheduledAt: sub.nextBillingAt,
        timezone: sub.timezone,
        priority: daysLeft <= 1 ? 'high' : 'normal',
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
 * Cron Trigger job for subscriptions:
 * 1. Scans due renewal notifications (`idx_subscriptions_due_notify`), atomically claims & fans out to Queues.
 * 2. Rolls forward `next_billing_at` for auto-renewing subscriptions whose billing date has passed,
 *    and schedules the next cycle's renewal notification automatically.
 */
export async function runScheduledSubscriptions(
  env: Env,
  nowMs = Date.now(),
  options: { fetchImpl?: typeof fetch } = {},
): Promise<{
  scannedNotify: number;
  claimedNotify: number;
  queuedDeliveries: number;
  autoRenewed: number;
}> {
  const db = createDb(env.DB);

  // 1. Due renewal reminders
  const dueNotify = await db
    .select()
    .from(subscriptions)
    .where(
      and(
        isNull(subscriptions.deletedAt),
        eq(subscriptions.status, 'active'),
        eq(subscriptions.notifyEnabled, 1),
        lte(subscriptions.nextNotifyAt, nowMs),
      ),
    )
    .limit(100);

  let claimedNotify = 0;
  let queuedDeliveries = 0;

  for (const row of dueNotify) {
    if (!row.nextNotifyAt) continue;
    const firedAt = row.nextNotifyAt;

    // Clear next_notify_at for this cycle (auto-renew rollover or manual renew will compute the next cycle's notify time)
    const claimRes = await env.DB.prepare(
      `UPDATE subscriptions
       SET next_notify_at = NULL,
           last_notified_at = ?,
           version = version + 1,
           updated_at = ?
       WHERE id = ? AND version = ? AND deleted_at IS NULL`,
    )
      .bind(nowMs, nowMs, row.id, row.version)
      .run();

    if ((claimRes.meta?.changes ?? 0) === 0) continue;

    claimedNotify++;
    const res = await enqueueSubscriptionDelivery(env, row, firedAt, {
      fetchImpl: options.fetchImpl,
    });
    queuedDeliveries += res.queuedCount;
  }

  // 2. Auto-renew rollover for subscriptions whose billing date has elapsed
  const dueRollover = await db
    .select()
    .from(subscriptions)
    .where(
      and(
        isNull(subscriptions.deletedAt),
        eq(subscriptions.status, 'active'),
        eq(subscriptions.autoRenew, 1),
        lte(subscriptions.nextBillingAt, nowMs),
      ),
    )
    .limit(100);

  let autoRenewed = 0;
  for (const row of dueRollover) {
    const rolledBillingAt = computeNextBillingAfter({
      billingAnchorUtcMs: row.startDate,
      cycle: row.billingCycle as BillingCycle,
      interval: row.billingInterval,
      timezone: row.timezone,
      afterUtcMs: nowMs,
    });

    let nextNotifyAt: number | null = null;
    if (row.notifyEnabled) {
      const candidate = computeSubscriptionNotifyAt({
        nextBillingAt: rolledBillingAt,
        notifyDaysBefore: row.notifyDaysBefore,
        notifyHour: row.notifyHour,
        timezone: row.timezone,
      });
      nextNotifyAt = candidate > nowMs ? candidate : null;
    }

    const rollRes = await env.DB.prepare(
      `UPDATE subscriptions
       SET next_billing_at = ?,
           next_notify_at = ?,
           version = version + 1,
           updated_at = ?
       WHERE id = ? AND version = ? AND deleted_at IS NULL`,
    )
      .bind(rolledBillingAt, nextNotifyAt, nowMs, row.id, row.version)
      .run();

    if ((rollRes.meta?.changes ?? 0) === 1) {
      autoRenewed++;
      await db.insert(subscriptionPayments).values({
        id: generateId(),
        subscriptionId: row.id,
        workspaceId: row.workspaceId,
        userId: row.userId,
        amountCents: row.priceCents,
        currency: row.currency,
        paidAt: row.nextBillingAt,
        note: '自动续费账单',
        createdAt: nowMs,
      });
    }
  }

  return {
    scannedNotify: dueNotify.length,
    claimedNotify,
    queuedDeliveries,
    autoRenewed,
  };
}
