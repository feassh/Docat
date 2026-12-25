import { createDb, notificationChannels, reminderDeliveries } from '@docat/db';
import { decryptJson, dispatchNotification } from '@docat/notify';
import type { ChannelType, NotifyQueueMessage } from '@docat/shared';
import { eq } from 'drizzle-orm';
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

  const delivery = await db.query.reminderDeliveries.findFirst({
    where: eq(reminderDeliveries.id, msg.deliveryId),
  });

  // Consumer-side idempotency guard
  if (!delivery || delivery.status === 'sent') {
    return { action: 'ack' };
  }

  const channel = await db.query.notificationChannels.findFirst({
    where: eq(notificationChannels.id, msg.channelId),
  });

  if (!channel || !channel.isEnabled) {
    await db
      .update(reminderDeliveries)
      .set({
        status: 'failed',
        attemptCount: attempts,
        errorMessage: '推送渠道已删除或被禁用',
        updatedAt: now,
      })
      .where(eq(reminderDeliveries.id, msg.deliveryId));
    return { action: 'ack' };
  }

  let plainConfig: Record<string, unknown>;
  try {
    plainConfig = await decryptJson<Record<string, unknown>>(
      channel.configEncrypted,
      getEncryptionKey(env),
    );
  } catch (err) {
    await db
      .update(reminderDeliveries)
      .set({
        status: 'failed',
        attemptCount: attempts,
        errorMessage: `渠道密钥解密失败: ${err instanceof Error ? err.message : 'unknown'}`,
        updatedAt: now,
      })
      .where(eq(reminderDeliveries.id, msg.deliveryId));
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
    await db
      .update(reminderDeliveries)
      .set({
        status: 'sent',
        attemptCount: attempts,
        responseCode: result.statusCode ?? 200,
        errorMessage: null,
        sentAt: now,
        updatedAt: now,
      })
      .where(eq(reminderDeliveries.id, msg.deliveryId));

    if (channel.lastError) {
      await db
        .update(notificationChannels)
        .set({ lastError: null, updatedAt: now })
        .where(eq(notificationChannels.id, channel.id));
    }

    return { action: 'ack' };
  }

  const shouldRetry = result.retryable && attempts < maxRetries;
  await db
    .update(reminderDeliveries)
    .set({
      status: shouldRetry ? 'queued' : 'failed',
      attemptCount: attempts,
      responseCode: result.statusCode ?? null,
      errorMessage: result.errorMessage ?? '推送投递失败',
      updatedAt: now,
    })
    .where(eq(reminderDeliveries.id, msg.deliveryId));

  if (!shouldRetry) {
    await db
      .update(notificationChannels)
      .set({
        lastError: result.errorMessage ?? '推送投递失败',
        updatedAt: now,
      })
      .where(eq(notificationChannels.id, channel.id));
    return { action: 'ack' };
  }

  const delaySeconds = Math.min(300, 15 * 2 ** (attempts - 1));
  return { action: 'retry', delaySeconds };
}

/**
 * Cloudflare Queues Consumer handler for `docat-notify-queue`.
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
