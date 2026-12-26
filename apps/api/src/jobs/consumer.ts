import {
  createDb,
  notificationChannels,
  reminderDeliveries,
  subscriptionDeliveries,
} from '@docat/db';
import { decryptJson, dispatchNotification } from '@docat/notify';
import type { ChannelType, NotifyQueueMessage } from '@docat/shared';
import { desc, eq } from 'drizzle-orm';
import type { Env } from '../env.js';
import { buildAdapterRuntimeCtx, getEncryptionKey } from '../routes/channels.js';

export interface DeliveryOutcome {
  action: 'ack' | 'retry';
  delaySeconds?: number;
}

export async function processSingleDelivery(
  env: Env,
  msg: NotifyQueueMessage,
  options: { attempts?: number; maxRetries?: number; fetchImpl?: typeof fetch } = {},
): Promise<DeliveryOutcome> {
  const db = createDb(env.DB);
  const now = Date.now();
  const attempts = options.attempts ?? 1;
  const maxRetries = options.maxRetries ?? 5;
  const isSubscription = msg.source === 'subscription';

  const delivery = isSubscription
    ? await db.query.subscriptionDeliveries.findFirst({
        where: eq(subscriptionDeliveries.id, msg.deliveryId),
      })
    : await db.query.reminderDeliveries.findFirst({
        where: eq(reminderDeliveries.id, msg.deliveryId),
      });

  const updateDelivery = async (patch: {
    status: string;
    attemptCount: number;
    responseCode?: number | null;
    errorMessage?: string | null;
    sentAt?: number | null;
  }) => {
    if (isSubscription) {
      await db
        .update(subscriptionDeliveries)
        .set({ ...patch, updatedAt: now })
        .where(eq(subscriptionDeliveries.id, msg.deliveryId));
    } else {
      await db
        .update(reminderDeliveries)
        .set({ ...patch, updatedAt: now })
        .where(eq(reminderDeliveries.id, msg.deliveryId));
    }
  };

  // Consumer-side idempotency guard
  if (!delivery || delivery.status === 'sent') {
    return { action: 'ack' };
  }

  const channel = await db.query.notificationChannels.findFirst({
    where: eq(notificationChannels.id, msg.channelId),
  });

  if (!channel || !channel.isEnabled) {
    await updateDelivery({
      status: 'failed',
      attemptCount: attempts,
      errorMessage: '推送渠道已删除或被禁用',
    });
    return { action: 'ack' };
  }

  let plainConfig: Record<string, unknown>;
  try {
    plainConfig = await decryptJson<Record<string, unknown>>(
      channel.configEncrypted,
      getEncryptionKey(env),
    );
  } catch (err) {
    await updateDelivery({
      status: 'failed',
      attemptCount: attempts,
      errorMessage: `渠道密钥解密失败: ${err instanceof Error ? err.message : 'unknown'}`,
    });
    return { action: 'ack' };
  }

  const result = await dispatchNotification(
    channel.type as ChannelType,
    plainConfig,
    msg.payload,
    {
      ...buildAdapterRuntimeCtx(env),
      fetchImpl: options.fetchImpl,
    },
  );

  if (result.ok) {
    await updateDelivery({
      status: 'sent',
      attemptCount: attempts,
      responseCode: result.statusCode ?? 200,
      errorMessage: null,
      sentAt: now,
    });

    if (channel.lastError) {
      await db
        .update(notificationChannels)
        .set({ lastError: null, updatedAt: now })
        .where(eq(notificationChannels.id, channel.id));
    }

    return { action: 'ack' };
  }

  const shouldRetry = result.retryable && attempts < maxRetries;
  await updateDelivery({
    status: shouldRetry ? 'queued' : 'failed',
    attemptCount: attempts,
    responseCode: result.statusCode ?? null,
    errorMessage: result.errorMessage ?? '推送投递失败',
  });

  if (!shouldRetry) {
    const errText = result.errorMessage ?? '推送投递失败';

    // Check if the last 5 deliveries on this channel all permanently failed -> auto-pause channel
    const [recentRem, recentSub] = await Promise.all([
      db
        .select({ status: reminderDeliveries.status, createdAt: reminderDeliveries.createdAt })
        .from(reminderDeliveries)
        .where(eq(reminderDeliveries.channelId, channel.id))
        .orderBy(desc(reminderDeliveries.createdAt))
        .limit(5),
      db
        .select({ status: subscriptionDeliveries.status, createdAt: subscriptionDeliveries.createdAt })
        .from(subscriptionDeliveries)
        .where(eq(subscriptionDeliveries.channelId, channel.id))
        .orderBy(desc(subscriptionDeliveries.createdAt))
        .limit(5),
    ]);
    const recentCombined = [...recentRem, ...recentSub]
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 5);
    const shouldAutoPause =
      recentCombined.length >= 5 && recentCombined.every((r) => r.status === 'failed');

    await db
      .update(notificationChannels)
      .set({
        ...(shouldAutoPause ? { isEnabled: 0 } : {}),
        lastError: shouldAutoPause ? `连续 5 次投递失败已自动暂停：${errText}` : errText,
        updatedAt: now,
      })
      .where(eq(notificationChannels.id, channel.id));
    return { action: 'ack' };
  }

  const delaySeconds = Math.min(300, 15 * 2 ** (attempts - 1));
  return { action: 'retry', delaySeconds };
}

/**
 * Cloudflare Queues Consumer handler for `docat-notify-queue` (handles both reminders and subscriptions).
 */
export async function handleNotifyQueue(
  batch: MessageBatch<NotifyQueueMessage>,
  env: Env,
): Promise<void> {
  for (const message of batch.messages) {
    const outcome = await processSingleDelivery(env, message.body, {
      attempts: message.attempts,
      maxRetries: 5,
    });
    if (outcome.action === 'retry') {
      message.retry({ delaySeconds: outcome.delaySeconds });
    } else {
      message.ack();
    }
  }
}
