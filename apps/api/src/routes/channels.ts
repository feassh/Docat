import {
  createDb,
  documents,
  notificationChannels,
  reminderDeliveries,
  reminders,
  subscriptionDeliveries,
  subscriptions,
} from '@docat/db';
import {
  decryptJson,
  dispatchNotification,
  encryptJson,
  maskChannelConfig,
  validateChannelConfig,
} from '@docat/notify';
import {
  CURRENCY_SYMBOLS,
  ErrorCodes,
  createChannelSchema,
  generateId,
  updateChannelSchema,
  type ChannelSummary,
  type ChannelType,
  type GlobalDeliveryLogItem,
  type NotifyQueueMessage,
} from '@docat/shared';
import { and, desc, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import type { AppEnv, Env } from '../env.js';
import { processSingleDelivery } from '../jobs/consumer.js';
import { AppError, ok, parseJsonBody } from '../lib/response.js';
import { getChannelEncryptionKey } from '../lib/security.js';
import { getAuth, requireAuth } from '../middleware/auth.js';

export function getEncryptionKey(env: Env): string {
  return getChannelEncryptionKey(env);
}

export function buildAdapterRuntimeCtx(env: Env) {
  return {
    defaultResendApiKey: env.RESEND_API_KEY,
    defaultEmailFrom: env.EMAIL_FROM,
    defaultVapidPublicKey: env.VAPID_PUBLIC_KEY,
    defaultVapidPrivateKey: env.VAPID_PRIVATE_KEY,
    defaultVapidSubject: env.VAPID_SUBJECT,
    selfOrigins: [env.APP_BASE_URL, env.PUBLIC_BASE_URL].filter(Boolean),
  };
}

async function toChannelSummary(
  row: typeof notificationChannels.$inferSelect,
  encryptionKey: string,
): Promise<ChannelSummary> {
  const type = row.type as ChannelType;
  let maskedConfig: Record<string, unknown> = {};
  try {
    const plain = await decryptJson<Record<string, unknown>>(row.configEncrypted, encryptionKey);
    maskedConfig = maskChannelConfig(type, plain);
  } catch {
    maskedConfig = { decryptError: true };
  }

  return {
    id: row.id,
    name: row.name,
    type,
    maskedConfig,
    isDefault: Boolean(row.isDefault),
    isEnabled: Boolean(row.isEnabled),
    lastTestedAt: row.lastTestedAt,
    lastError: row.lastError,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export const channelRoutes = new Hono<AppEnv>();
channelRoutes.use('*', requireAuth);

// Public VAPID key lookup for browser one-click Web Push subscription
channelRoutes.get('/web-push/vapid-key', async (c) => {
  const pub = c.env.VAPID_PUBLIC_KEY?.trim() || null;
  const priv = c.env.VAPID_PRIVATE_KEY?.trim() || null;
  return ok(c, {
    configured: Boolean(pub && priv),
    publicKey: pub && priv ? pub : null,
  });
});

// Global delivery monitor across all reminders & subscriptions
channelRoutes.get('/deliveries', async (c) => {
  const { userId } = getAuth(c);
  const statusFilter = (c.req.query('status') || 'all').toLowerCase();
  const limit = Math.min(100, Math.max(1, Number.parseInt(c.req.query('limit') ?? '50', 10) || 50));
  const db = createDb(c.env.DB);

  const [remRows, subRows, userChannels] = await Promise.all([
    db
      .select({
        id: reminderDeliveries.id,
        targetId: reminderDeliveries.reminderId,
        targetTitle: reminders.title,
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
      .innerJoin(reminders, eq(reminders.id, reminderDeliveries.reminderId))
      .leftJoin(notificationChannels, eq(notificationChannels.id, reminderDeliveries.channelId))
      .where(eq(reminders.userId, userId))
      .orderBy(desc(reminderDeliveries.createdAt))
      .limit(100),
    db
      .select({
        id: subscriptionDeliveries.id,
        targetId: subscriptionDeliveries.subscriptionId,
        targetTitle: subscriptions.name,
        channelId: subscriptionDeliveries.channelId,
        channelName: notificationChannels.name,
        channelType: notificationChannels.type,
        scheduledAt: subscriptionDeliveries.scheduledAt,
        status: subscriptionDeliveries.status,
        attemptCount: subscriptionDeliveries.attemptCount,
        responseCode: subscriptionDeliveries.responseCode,
        errorMessage: subscriptionDeliveries.errorMessage,
        sentAt: subscriptionDeliveries.sentAt,
        createdAt: subscriptionDeliveries.createdAt,
      })
      .from(subscriptionDeliveries)
      .innerJoin(subscriptions, eq(subscriptions.id, subscriptionDeliveries.subscriptionId))
      .leftJoin(notificationChannels, eq(notificationChannels.id, subscriptionDeliveries.channelId))
      .where(eq(subscriptions.userId, userId))
      .orderBy(desc(subscriptionDeliveries.createdAt))
      .limit(100),
    db
      .select({ lastError: notificationChannels.lastError })
      .from(notificationChannels)
      .where(eq(notificationChannels.userId, userId)),
  ]);

  const combined: GlobalDeliveryLogItem[] = [
    ...remRows.map((r) => ({
      id: r.id,
      source: 'reminder' as const,
      targetId: r.targetId,
      targetTitle: r.targetTitle,
      channelId: r.channelId,
      channelName: r.channelName ?? undefined,
      channelType: (r.channelType as ChannelType | null) ?? undefined,
      scheduledAt: r.scheduledAt,
      status: r.status as GlobalDeliveryLogItem['status'],
      attemptCount: r.attemptCount,
      responseCode: r.responseCode,
      errorMessage: r.errorMessage,
      sentAt: r.sentAt,
      createdAt: r.createdAt,
    })),
    ...subRows.map((s) => ({
      id: s.id,
      source: 'subscription' as const,
      targetId: s.targetId,
      targetTitle: s.targetTitle,
      channelId: s.channelId,
      channelName: s.channelName ?? undefined,
      channelType: (s.channelType as ChannelType | null) ?? undefined,
      scheduledAt: s.scheduledAt,
      status: s.status as GlobalDeliveryLogItem['status'],
      attemptCount: s.attemptCount,
      responseCode: s.responseCode,
      errorMessage: s.errorMessage,
      sentAt: s.sentAt,
      createdAt: s.createdAt,
    })),
  ].sort((a, b) => b.createdAt - a.createdAt);

  const summary = {
    total: combined.length,
    sent: combined.filter((i) => i.status === 'sent').length,
    failed: combined.filter((i) => i.status === 'failed').length,
    queued: combined.filter((i) => i.status === 'queued' || i.status === 'deferred').length,
    errorChannels: userChannels.filter((ch) => Boolean(ch.lastError)).length,
  };

  const filtered =
    statusFilter === 'all' ? combined : combined.filter((i) => i.status === statusFilter);

  return ok(c, { items: filtered.slice(0, limit), summary });
});

// One-click manual retry for a failed reminder or subscription delivery
channelRoutes.post('/deliveries/:source/:id/retry', async (c) => {
  const { userId } = getAuth(c);
  const source = c.req.param('source');
  const deliveryId = c.req.param('id');
  if (source !== 'reminder' && source !== 'subscription') {
    throw new AppError(400, ErrorCodes.BAD_REQUEST, '无效的投递来源类型');
  }

  const db = createDb(c.env.DB);
  const now = Date.now();
  const appBase = (c.env.APP_BASE_URL || 'https://docat.app').replace(/\/$/, '');

  let queueMsg: NotifyQueueMessage;

  if (source === 'reminder') {
    const del = await db.query.reminderDeliveries.findFirst({
      where: eq(reminderDeliveries.id, deliveryId),
    });
    if (!del) throw new AppError(404, ErrorCodes.NOT_FOUND, '投递记录不存在');
    const rem = await db.query.reminders.findFirst({
      where: and(eq(reminders.id, del.reminderId), eq(reminders.userId, userId)),
    });
    if (!rem) throw new AppError(404, ErrorCodes.NOT_FOUND, '关联提醒不存在');

    let docLink: NotifyQueueMessage['payload']['docLink'];
    if (rem.documentId) {
      const doc = await db.query.documents.findFirst({ where: eq(documents.id, rem.documentId) });
      if (doc) {
        const anchor = rem.blockAnchor ? `#${encodeURIComponent(rem.blockAnchor)}` : '';
        docLink = {
          docId: doc.id,
          docTitle: doc.title,
          webUrl: `${appBase}/docs/${doc.id}${anchor}`,
          deepLink: `docat://docs/${doc.id}${anchor}`,
        };
      }
    }

    await db
      .update(reminderDeliveries)
      .set({ status: 'queued', errorMessage: null, updatedAt: now })
      .where(eq(reminderDeliveries.id, deliveryId));

    queueMsg = {
      source: 'reminder',
      deliveryId: del.id,
      reminderId: rem.id,
      channelId: del.channelId,
      userId,
      scheduledAt: del.scheduledAt,
      payload: {
        reminderId: rem.id,
        title: rem.title,
        body: rem.description ?? '',
        scheduledAt: del.scheduledAt,
        timezone: rem.timezone,
        priority: rem.priority as 'low' | 'normal' | 'high',
        docLink,
      },
    };
  } else {
    const del = await db.query.subscriptionDeliveries.findFirst({
      where: eq(subscriptionDeliveries.id, deliveryId),
    });
    if (!del) throw new AppError(404, ErrorCodes.NOT_FOUND, '投递记录不存在');
    const sub = await db.query.subscriptions.findFirst({
      where: and(eq(subscriptions.id, del.subscriptionId), eq(subscriptions.userId, userId)),
    });
    if (!sub) throw new AppError(404, ErrorCodes.NOT_FOUND, '关联订阅不存在');

    const price = sub.priceCents / 100;
    const sym = CURRENCY_SYMBOLS[sub.currency] ?? `${sub.currency} `;

    await db
      .update(subscriptionDeliveries)
      .set({ status: 'queued', errorMessage: null, updatedAt: now })
      .where(eq(subscriptionDeliveries.id, deliveryId));

    queueMsg = {
      source: 'subscription',
      deliveryId: del.id,
      reminderId: sub.id,
      subscriptionId: sub.id,
      channelId: del.channelId,
      userId,
      scheduledAt: del.scheduledAt,
      payload: {
        reminderId: sub.id,
        title: `订阅续费提醒：${sub.name}（${sym}${price.toFixed(2)}）`,
        body: `订阅服务：${sub.icon ? `${sub.icon} ` : ''}${sub.name}（${sub.category}）\n续费金额：${sym}${price.toFixed(2)} ${sub.currency}`,
        scheduledAt: sub.nextBillingAt,
        timezone: sub.timezone,
        priority: 'normal',
      },
    };
  }

  if (c.env.NOTIFY_QUEUE) {
    await c.env.NOTIFY_QUEUE.send(queueMsg);
  } else {
    await processSingleDelivery(c.env, queueMsg);
  }

  return ok(c, { retried: true, deliveryId, source });
});

// List configured notification channels (redacted secrets)
channelRoutes.get('/', async (c) => {
  const { userId } = getAuth(c);
  const db = createDb(c.env.DB);
  const rows = await db
    .select()
    .from(notificationChannels)
    .where(eq(notificationChannels.userId, userId))
    .orderBy(desc(notificationChannels.createdAt));

  const key = getEncryptionKey(c.env);
  const items = await Promise.all(rows.map((r) => toChannelSummary(r, key)));
  return ok(c, { items });
});

// Create new channel
channelRoutes.post('/', async (c) => {
  const { userId } = getAuth(c);
  const input = await parseJsonBody(c, createChannelSchema);
  const db = createDb(c.env.DB);
  const now = Date.now();

  let validatedConfig: Record<string, unknown>;
  try {
    validatedConfig = validateChannelConfig(
      input.type,
      input.config,
      buildAdapterRuntimeCtx(c.env),
    );
  } catch (err) {
    throw new AppError(
      400,
      ErrorCodes.VALIDATION_ERROR,
      err instanceof Error ? err.message : '渠道配置校验失败',
    );
  }

  const key = getEncryptionKey(c.env);
  const encrypted = await encryptJson(validatedConfig, key);
  const id = generateId();

  await db.insert(notificationChannels).values({
    id,
    userId,
    name: input.name,
    type: input.type,
    configEncrypted: encrypted,
    isDefault: input.isDefault ? 1 : 0,
    isEnabled: input.isEnabled ? 1 : 0,
    createdAt: now,
    updatedAt: now,
  });

  const created = (await db.query.notificationChannels.findFirst({
    where: eq(notificationChannels.id, id),
  }))!;

  return ok(c, await toChannelSummary(created, key), 201);
});

// Update channel
channelRoutes.patch('/:id', async (c) => {
  const { userId } = getAuth(c);
  const id = c.req.param('id');
  const input = await parseJsonBody(c, updateChannelSchema);
  const db = createDb(c.env.DB);

  const existing = await db.query.notificationChannels.findFirst({
    where: and(eq(notificationChannels.id, id), eq(notificationChannels.userId, userId)),
  });
  if (!existing) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '推送渠道不存在');
  }

  const key = getEncryptionKey(c.env);
  const patch: Partial<typeof notificationChannels.$inferInsert> = {
    updatedAt: Date.now(),
  };

  if (input.name !== undefined) patch.name = input.name;
  if (input.isDefault !== undefined) patch.isDefault = input.isDefault ? 1 : 0;
  if (input.isEnabled !== undefined) patch.isEnabled = input.isEnabled ? 1 : 0;

  if (input.config !== undefined) {
    try {
      // Merge partial edits over existing decrypted config so users can update name/URL
      // without re-entering untouched secrets (empty string keeps existing value unless explicitly cleared).
      let baseConfig: Record<string, unknown> = {};
      try {
        baseConfig = await decryptJson<Record<string, unknown>>(existing.configEncrypted, key);
      } catch {
        baseConfig = {};
      }
      const mergedConfig: Record<string, unknown> = { ...baseConfig };
      for (const [k, v] of Object.entries(input.config)) {
        if (v === undefined || v === '') continue;
        mergedConfig[k] = v;
      }

      const validated = validateChannelConfig(
        existing.type as ChannelType,
        mergedConfig,
        buildAdapterRuntimeCtx(c.env),
      );
      patch.configEncrypted = await encryptJson(validated, key);
      patch.lastError = null;
    } catch (err) {
      throw new AppError(
        400,
        ErrorCodes.VALIDATION_ERROR,
        err instanceof Error ? err.message : '渠道配置校验失败',
      );
    }
  }

  await db.update(notificationChannels).set(patch).where(eq(notificationChannels.id, id));
  const updated = (await db.query.notificationChannels.findFirst({
    where: eq(notificationChannels.id, id),
  }))!;

  return ok(c, await toChannelSummary(updated, key));
});

// Delete channel
channelRoutes.delete('/:id', async (c) => {
  const { userId } = getAuth(c);
  const id = c.req.param('id');
  const db = createDb(c.env.DB);

  const existing = await db.query.notificationChannels.findFirst({
    where: and(eq(notificationChannels.id, id), eq(notificationChannels.userId, userId)),
  });
  if (!existing) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '推送渠道不存在');
  }

  await db.delete(notificationChannels).where(eq(notificationChannels.id, id));
  return ok(c, { deleted: true });
});

// Send immediate test notification
channelRoutes.post('/:id/test', async (c) => {
  const { userId } = getAuth(c);
  const id = c.req.param('id');
  const db = createDb(c.env.DB);
  const now = Date.now();

  const existing = await db.query.notificationChannels.findFirst({
    where: and(eq(notificationChannels.id, id), eq(notificationChannels.userId, userId)),
  });
  if (!existing) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '推送渠道不存在');
  }

  const key = getEncryptionKey(c.env);
  const plainConfig = await decryptJson<Record<string, unknown>>(existing.configEncrypted, key);

  const result = await dispatchNotification(
    existing.type as ChannelType,
    plainConfig,
    {
      reminderId: 'test-notification',
      title: 'Docat 渠道连通性测试',
      body: `这是一条来自 Docat 的测试消息，说明「${existing.name}」渠道配置正确！`,
      scheduledAt: now,
      timezone: 'Asia/Shanghai',
      priority: 'normal',
    },
    buildAdapterRuntimeCtx(c.env),
  );

  await db
    .update(notificationChannels)
    .set({
      lastTestedAt: now,
      lastError: result.ok ? null : (result.errorMessage ?? '测试发送失败'),
      updatedAt: now,
    })
    .where(eq(notificationChannels.id, id));

  return ok(c, {
    sent: result.ok,
    statusCode: result.statusCode ?? null,
    errorMessage: result.errorMessage ?? null,
    testedAt: now,
  });
});
