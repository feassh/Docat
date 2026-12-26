import { createDb, notificationChannels } from '@docat/db';
import {
  decryptJson,
  dispatchNotification,
  encryptJson,
  maskChannelConfig,
  validateChannelConfig,
} from '@docat/notify';
import {
  ErrorCodes,
  createChannelSchema,
  generateId,
  updateChannelSchema,
  type ChannelSummary,
  type ChannelType,
} from '@docat/shared';
import { and, desc, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import type { AppEnv, Env } from '../env.js';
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
      const validated = validateChannelConfig(
        existing.type as ChannelType,
        input.config,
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
