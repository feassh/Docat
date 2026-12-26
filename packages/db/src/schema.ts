import {
  sqliteTable,
  text,
  integer,
  primaryKey,
  uniqueIndex,
  index,
} from 'drizzle-orm/sqlite-core';

// ==================== 1. 用户与认证 ====================

export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  email: text('email').unique(),
  displayName: text('display_name').notNull(),
  avatarUrl: text('avatar_url'),
  passwordHash: text('password_hash'),
  role: text('role').notNull().default('user'), // 'admin' | 'user'
  disabledAt: integer('disabled_at'),
  timezone: text('timezone').notNull().default('Asia/Shanghai'),
  quietHoursJson: text('quiet_hours_json'),
  autoRevisionEnabled: integer('auto_revision_enabled').notNull().default(0),
  fxRatesJson: text('fx_rates_json'),
  calendarFeedToken: text('calendar_feed_token').unique(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const authAccounts = sqliteTable(
  'auth_accounts',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(), // 'github' | 'google' | 'apple'
    providerAccountId: text('provider_account_id').notNull(),
    providerUsername: text('provider_username'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('uq_auth_accounts_provider').on(table.provider, table.providerAccountId),
  ],
);

export const inviteCodes = sqliteTable(
  'invite_codes',
  {
    id: text('id').primaryKey(),
    code: text('code').notNull().unique(),
    note: text('note'),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    usedBy: text('used_by').references(() => users.id, { onDelete: 'set null' }),
    usedAt: integer('used_at'),
    expiresAt: integer('expires_at'),
    revokedAt: integer('revoked_at'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [index('idx_invite_codes_created').on(table.createdAt)],
);

export const refreshTokens = sqliteTable(
  'refresh_tokens',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    familyId: text('family_id'),
    deviceId: text('device_id'),
    userAgent: text('user_agent'),
    ipAddress: text('ip_address'),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: integer('expires_at').notNull(),
    revokedAt: integer('revoked_at'),
    lastUsedAt: integer('last_used_at'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    index('idx_refresh_tokens_user').on(table.userId),
    index('idx_refresh_tokens_family').on(table.familyId),
  ],
);

export const passwordResetTokens = sqliteTable(
  'password_reset_tokens',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    codeHash: text('code_hash').notNull(),
    attempts: integer('attempts').notNull().default(0),
    expiresAt: integer('expires_at').notNull(),
    consumedAt: integer('consumed_at'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    index('idx_password_reset_email').on(table.email, table.createdAt),
    index('idx_password_reset_user').on(table.userId, table.createdAt),
  ],
);

export const rateLimits = sqliteTable(
  'rate_limits',
  {
    key: text('key').primaryKey(),
    count: integer('count').notNull(),
    resetAt: integer('reset_at').notNull(),
  },
  (table) => [index('idx_rate_limits_reset').on(table.resetAt)],
);

export const userDevices = sqliteTable(
  'user_devices',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    platform: text('platform').notNull(), // 'web' | 'ios' | 'android' | 'macos' | 'windows'
    deviceName: text('device_name'),
    appVersion: text('app_version'),
    pushProvider: text('push_provider'), // 'web_push' | 'apns' | 'fcm'
    pushTokenEncrypted: text('push_token_encrypted'),
    lastActiveAt: integer('last_active_at').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [index('idx_user_devices_user').on(table.userId)],
);

// ==================== 2. 工作区与文档系统 ====================

export const workspaces = sqliteTable('workspaces', {
  id: text('id').primaryKey(),
  ownerId: text('owner_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  slug: text('slug').unique(),
  icon: text('icon'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const documents = sqliteTable(
  'documents',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    parentId: text('parent_id'),
    title: text('title').notNull().default('未命名文档'),
    icon: text('icon'),
    coverAssetId: text('cover_asset_id'),
    sortOrder: text('sort_order').notNull().default('V'),
    contentStorage: text('content_storage').notNull().default('d1'), // 'd1' | 'r2'
    contentMd: text('content_md'),
    contentR2Key: text('content_r2_key'),
    excerpt: text('excerpt'),
    tagsJson: text('tags_json').notNull().default('[]'),
    isFavorite: integer('is_favorite').notNull().default(0),
    isArchived: integer('is_archived').notNull().default(0),
    version: integer('version').notNull().default(1),
    syncSeq: integer('sync_seq').notNull().default(0),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
    updatedBy: text('updated_by')
      .notNull()
      .references(() => users.id),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    deletedAt: integer('deleted_at'),
  },
  (table) => [
    index('idx_documents_tree').on(
      table.workspaceId,
      table.deletedAt,
      table.parentId,
      table.sortOrder,
    ),
    index('idx_documents_sync').on(table.workspaceId, table.syncSeq),
  ],
);

export const documentRevisions = sqliteTable(
  'document_revisions',
  {
    id: text('id').primaryKey(),
    documentId: text('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    title: text('title').notNull(),
    contentR2Key: text('content_r2_key').notNull(),
    contentSize: integer('content_size').notNull(),
    reason: text('reason').notNull().default('auto'),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [index('idx_doc_revisions_doc').on(table.documentId, table.createdAt)],
);

export const documentLinks = sqliteTable(
  'document_links',
  {
    sourceDocId: text('source_doc_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    targetDocId: text('target_doc_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.sourceDocId, table.targetDocId] }),
    index('idx_doc_links_target').on(table.targetDocId),
  ],
);

// ==================== 3. 媒体资源与公开发布 ====================

export const assets = sqliteTable(
  'assets',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    uploaderId: text('uploader_id')
      .notNull()
      .references(() => users.id),
    r2Key: text('r2_key').notNull().unique(),
    filename: text('filename').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    sha256: text('sha256'),
    createdAt: integer('created_at').notNull(),
    deletedAt: integer('deleted_at'),
  },
  (table) => [index('idx_assets_workspace').on(table.workspaceId, table.deletedAt)],
);

export const publishedDocuments = sqliteTable(
  'published_documents',
  {
    id: text('id').primaryKey(),
    documentId: text('document_id')
      .notNull()
      .unique()
      .references(() => documents.id, { onDelete: 'cascade' }),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    slug: text('slug').notNull().unique(),
    visibility: text('visibility').notNull().default('unlisted'), // 'unlisted' | 'public'
    includeChildren: integer('include_children').notNull().default(0),
    autoPublish: integer('auto_publish').notNull().default(0),
    passwordHash: text('password_hash'),
    customDomain: text('custom_domain').unique(),
    seoTitle: text('seo_title'),
    seoDescription: text('seo_description'),
    ogImageAssetId: text('og_image_asset_id'),
    publishedVersion: integer('published_version').notNull().default(1),
    snapshotHtml: text('snapshot_html'),
    snapshotTocJson: text('snapshot_toc_json'),
    snapshotR2Key: text('snapshot_r2_key'),
    readingTimeMinutes: integer('reading_time_minutes').notNull().default(1),
    viewCount: integer('view_count').notNull().default(0),
    lastViewedAt: integer('last_viewed_at'),
    expiresAt: integer('expires_at'),
    publishedAt: integer('published_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [index('idx_published_slug').on(table.slug)],
);

export const publishedAssets = sqliteTable(
  'published_assets',
  {
    publishId: text('publish_id')
      .notNull()
      .references(() => publishedDocuments.id, { onDelete: 'cascade' }),
    assetId: text('asset_id')
      .notNull()
      .references(() => assets.id, { onDelete: 'cascade' }),
  },
  (table) => [primaryKey({ columns: [table.publishId, table.assetId] })],
);

// ==================== 4. 日程提醒与多渠道推送 ====================

export const notificationChannels = sqliteTable(
  'notification_channels',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    type: text('type').notNull(), // 'feishu' | 'telegram' | 'bark' | 'email' | 'webhook'
    configEncrypted: text('config_encrypted').notNull(),
    isDefault: integer('is_default').notNull().default(0),
    isEnabled: integer('is_enabled').notNull().default(1),
    lastTestedAt: integer('last_tested_at'),
    lastError: text('last_error'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [index('idx_channels_user').on(table.userId, table.isEnabled)],
);

export const reminders = sqliteTable(
  'reminders',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    documentId: text('document_id').references(() => documents.id, { onDelete: 'set null' }),
    blockAnchor: text('block_anchor'),
    title: text('title').notNull(),
    description: text('description'),
    priority: text('priority').notNull().default('normal'), // 'low' | 'normal' | 'high'
    timezone: text('timezone').notNull().default('Asia/Shanghai'),
    startAt: integer('start_at').notNull(),
    rrule: text('rrule'),
    advanceMinutes: integer('advance_minutes').notNull().default(0),
    nextTriggerAt: integer('next_trigger_at'),
    lastTriggeredAt: integer('last_triggered_at'),
    status: text('status').notNull().default('active'), // 'active' | 'snoozed' | 'paused' | 'completed' | 'expired'
    version: integer('version').notNull().default(1),
    syncSeq: integer('sync_seq').notNull().default(0),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    deletedAt: integer('deleted_at'),
  },
  (table) => [index('idx_reminders_user_sync').on(table.userId, table.syncSeq)],
);

export const reminderChannels = sqliteTable(
  'reminder_channels',
  {
    reminderId: text('reminder_id')
      .notNull()
      .references(() => reminders.id, { onDelete: 'cascade' }),
    channelId: text('channel_id')
      .notNull()
      .references(() => notificationChannels.id, { onDelete: 'cascade' }),
  },
  (table) => [primaryKey({ columns: [table.reminderId, table.channelId] })],
);

export const reminderDeliveries = sqliteTable(
  'reminder_deliveries',
  {
    id: text('id').primaryKey(),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    reminderId: text('reminder_id')
      .notNull()
      .references(() => reminders.id, { onDelete: 'cascade' }),
    channelId: text('channel_id')
      .notNull()
      .references(() => notificationChannels.id, { onDelete: 'cascade' }),
    scheduledAt: integer('scheduled_at').notNull(),
    status: text('status').notNull().default('queued'), // 'queued' | 'sent' | 'failed' | 'deferred'
    attemptCount: integer('attempt_count').notNull().default(0),
    responseCode: integer('response_code'),
    errorMessage: text('error_message'),
    sentAt: integer('sent_at'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [index('idx_deliveries_reminder').on(table.reminderId, table.createdAt)],
);

export const syncSequences = sqliteTable('sync_sequences', {
  workspaceId: text('workspace_id')
    .primaryKey()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  currentSeq: integer('current_seq').notNull().default(0),
});

// ==================== 5. 订阅记录与续费推送（Wallos-inspired） ====================

export const subscriptions = sqliteTable(
  'subscriptions',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    documentId: text('document_id').references(() => documents.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    icon: text('icon'),
    url: text('url'),
    notes: text('notes'),
    priceCents: integer('price_cents').notNull(), // Stored as minor units (e.g. 1999 = 19.99)
    currency: text('currency').notNull().default('CNY'),
    billingCycle: text('billing_cycle').notNull().default('monthly'), // 'daily' | 'weekly' | 'monthly' | 'yearly'
    billingInterval: integer('billing_interval').notNull().default(1),
    startDate: integer('start_date').notNull(),
    nextBillingAt: integer('next_billing_at').notNull(),
    autoRenew: integer('auto_renew').notNull().default(1),
    category: text('category').notNull().default('未分类'),
    paymentMethod: text('payment_method'),
    status: text('status').notNull().default('active'), // 'active' | 'paused' | 'cancelled'
    notifyEnabled: integer('notify_enabled').notNull().default(1),
    notifyDaysBefore: integer('notify_days_before').notNull().default(3),
    notifyHour: integer('notify_hour').notNull().default(9),
    timezone: text('timezone').notNull().default('Asia/Shanghai'),
    nextNotifyAt: integer('next_notify_at'),
    lastNotifiedAt: integer('last_notified_at'),
    version: integer('version').notNull().default(1),
    syncSeq: integer('sync_seq').notNull().default(0),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    deletedAt: integer('deleted_at'),
  },
  (table) => [
    index('idx_subscriptions_workspace').on(table.workspaceId, table.deletedAt, table.nextBillingAt),
  ],
);

export const subscriptionChannels = sqliteTable(
  'subscription_channels',
  {
    subscriptionId: text('subscription_id')
      .notNull()
      .references(() => subscriptions.id, { onDelete: 'cascade' }),
    channelId: text('channel_id')
      .notNull()
      .references(() => notificationChannels.id, { onDelete: 'cascade' }),
  },
  (table) => [primaryKey({ columns: [table.subscriptionId, table.channelId] })],
);

export const subscriptionDeliveries = sqliteTable(
  'subscription_deliveries',
  {
    id: text('id').primaryKey(),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    subscriptionId: text('subscription_id')
      .notNull()
      .references(() => subscriptions.id, { onDelete: 'cascade' }),
    channelId: text('channel_id')
      .notNull()
      .references(() => notificationChannels.id, { onDelete: 'cascade' }),
    scheduledAt: integer('scheduled_at').notNull(),
    status: text('status').notNull().default('queued'), // 'queued' | 'sent' | 'failed' | 'deferred'
    attemptCount: integer('attempt_count').notNull().default(0),
    responseCode: integer('response_code'),
    errorMessage: text('error_message'),
    sentAt: integer('sent_at'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [index('idx_sub_deliveries_sub').on(table.subscriptionId, table.createdAt)],
);

export const subscriptionPayments = sqliteTable(
  'subscription_payments',
  {
    id: text('id').primaryKey(),
    subscriptionId: text('subscription_id')
      .notNull()
      .references(() => subscriptions.id, { onDelete: 'cascade' }),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    amountCents: integer('amount_cents').notNull(),
    currency: text('currency').notNull().default('CNY'),
    paidAt: integer('paid_at').notNull(),
    note: text('note'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    index('idx_sub_payments_user_paid').on(table.userId, table.paidAt),
    index('idx_sub_payments_sub').on(table.subscriptionId, table.paidAt),
  ],
);
