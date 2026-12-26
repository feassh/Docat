import { z } from 'zod';
import { isValidTimeZone, parseRRule } from './rrule.js';

// ==================== Error Codes & API Envelope ====================

export const ErrorCodes = {
  BAD_REQUEST: 'BAD_REQUEST',
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  DOC_VERSION_CONFLICT: 'DOC_VERSION_CONFLICT',
  SLUG_TAKEN: 'SLUG_TAKEN',
  INVALID_PASSWORD: 'INVALID_PASSWORD',
  INVALID_INVITE_CODE: 'INVALID_INVITE_CODE',
  GONE: 'GONE',
  RATE_LIMITED: 'RATE_LIMITED',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const;

export type ErrorCode = (typeof ErrorCodes)[keyof typeof ErrorCodes];

export interface ApiSuccess<T> {
  ok: true;
  data: T;
  meta: {
    requestId: string;
  };
}

export interface ApiError {
  ok: false;
  error: {
    code: ErrorCode;
    message: string;
    details?: unknown;
  };
  meta: {
    requestId: string;
  };
}

export type ApiResponse<T> = ApiSuccess<T> | ApiError;

// ==================== Shared Helpers ====================

const timeZoneSchema = z.string().refine((tz) => isValidTimeZone(tz), {
  message: '无效的 IANA 时区标识',
});

const rruleSchema = z.string().refine(
  (val) => {
    try {
      parseRRule(val);
      return true;
    } catch {
      return false;
    }
  },
  { message: '无效的 RRULE 重复规则' },
);

export const quietHoursSchema = z.object({
  enabled: z.boolean(),
  start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, '时间格式须为 HH:MM'),
  end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, '时间格式须为 HH:MM'),
  behavior: z.enum(['defer', 'mute']).default('defer'),
});

// ==================== Auth & Invite Schemas ====================

export const userRoleSchema = z.enum(['admin', 'user']);
export type UserRole = z.infer<typeof userRoleSchema>;

export const registerSchema = z.object({
  email: z.string().email('请输入有效邮箱').toLowerCase().trim(),
  password: z.string().min(8, '密码至少 8 位').max(128),
  displayName: z.string().min(1).max(64).trim().optional(),
  timezone: timeZoneSchema.optional(),
  inviteCode: z.string().max(64).trim().optional(),
  turnstileToken: z.string().max(4096).optional(),
});

export const loginSchema = z.object({
  email: z.string().email('请输入有效邮箱').toLowerCase().trim(),
  password: z.string().min(1, '请输入密码'),
  turnstileToken: z.string().max(4096).optional(),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128).optional(),
  newPassword: z.string().min(8, '新密码至少 8 位').max(128),
  revokeOtherSessions: z.boolean().default(true),
});

export const forgotPasswordSchema = z.object({
  email: z.string().email('请输入有效邮箱').toLowerCase().trim(),
  turnstileToken: z.string().max(4096).optional(),
});

export const resetPasswordSchema = z.object({
  email: z.string().email('请输入有效邮箱').toLowerCase().trim(),
  code: z.string().trim().min(6, '请输入 6 位验证码').max(16),
  newPassword: z.string().min(8, '新密码至少 8 位').max(128),
  turnstileToken: z.string().max(4096).optional(),
});

export const refreshTokenSchema = z.object({
  refreshToken: z.string().min(1).optional(),
});

export const updateProfileSchema = z.object({
  displayName: z.string().min(1).max(64).trim().optional(),
  timezone: timeZoneSchema.optional(),
  quietHours: quietHoursSchema.nullable().optional(),
  autoRevisionEnabled: z.boolean().optional(),
  fxRates: z.record(z.string(), z.number().positive().max(1_000_000)).nullable().optional(),
  workspaceName: z.string().min(1, '工作区名称不能为空').max(64).trim().optional(),
  workspaceIcon: z.string().max(16).nullable().optional(),
});

export const createInviteSchema = z.object({
  count: z.number().int().min(1).max(20).default(1),
  note: z.string().max(120).trim().optional(),
  expiresInDays: z.number().int().min(1).max(365).nullable().optional(),
});

export const adminUpdateUserSchema = z.object({
  role: userRoleSchema.optional(),
  disabled: z.boolean().optional(),
});

export const adminResetPasswordSchema = z.object({
  newPassword: z.string().min(8, '密码至少 8 位').max(128).optional(),
});

export interface LinkedAccountInfo {
  provider: string;
  providerAccountId: string;
  username: string | null;
  createdAt: number;
}

export interface AuthStatusResponse {
  initialized: boolean;
  githubEnabled: boolean;
  emailResetEnabled: boolean;
  turnstileSiteKey: string | null;
}

export interface SessionItem {
  id: string;
  deviceId: string | null;
  userAgent: string | null;
  ipAddress: string | null;
  createdAt: number;
  lastUsedAt: number | null;
  expiresAt: number;
  isCurrent: boolean;
}

export interface InviteCodeItem {
  id: string;
  code: string;
  note: string | null;
  status: 'unused' | 'used' | 'expired' | 'revoked';
  createdBy: string;
  usedBy: string | null;
  usedByEmail: string | null;
  usedByName: string | null;
  usedAt: number | null;
  expiresAt: number | null;
  revokedAt: number | null;
  createdAt: number;
}

export interface AdminUserItem {
  id: string;
  email: string | null;
  displayName: string;
  role: UserRole;
  disabledAt: number | null;
  createdAt: number;
}

export interface UserProfile {
  id: string;
  email: string | null;
  displayName: string;
  avatarUrl: string | null;
  role: UserRole;
  hasPassword: boolean;
  linkedAccounts: LinkedAccountInfo[];
  githubEnabled: boolean;
  timezone: string;
  quietHours: z.infer<typeof quietHoursSchema> | null;
  autoRevisionEnabled: boolean;
  fxRates: Record<string, number> | null;
  calendarFeedToken: string | null;
  calendarFeedUrl: string | null;
  workspaceId: string;
  workspaceName: string;
  workspaceIcon: string | null;
}

// ==================== Document Schemas ====================

export const createDocumentSchema = z.object({
  id: z.string().uuid().optional(),
  parentId: z.string().uuid().nullable().optional(),
  title: z.string().max(200).trim().optional(),
  icon: z.string().max(16).nullable().optional(),
  contentMd: z.string().max(2_000_000).optional(),
  tags: z.array(z.string().min(1).max(32)).max(20).optional(),
  prevSiblingId: z.string().uuid().nullable().optional(),
  nextSiblingId: z.string().uuid().nullable().optional(),
});

export const updateDocumentSchema = z.object({
  title: z.string().min(1).max(200).trim().optional(),
  icon: z.string().max(16).nullable().optional(),
  coverAssetId: z.string().uuid().nullable().optional(),
  contentMd: z.string().max(2_000_000).optional(),
  tags: z.array(z.string().min(1).max(32)).max(20).optional(),
  isFavorite: z.boolean().optional(),
  isArchived: z.boolean().optional(),
  version: z.number().int().positive(),
  forceOverwrite: z.boolean().optional(),
});

export const importMarkdownSchema = z.object({
  parentId: z.string().uuid().nullable().optional(),
  files: z
    .array(
      z.object({
        filename: z.string().min(1).max(240),
        contentMd: z.string().max(2_000_000),
      }),
    )
    .min(1, '请至少选择一个 Markdown 文件')
    .max(100, '单次最多导入 100 篇文档'),
});

export interface ImportResult {
  importedDocs: number;
  importedAssets: number;
  deduplicatedAssets: number;
  skippedEntries: number;
  rootDocIds: string[];
}

export interface AssetListItem {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  url: string;
  createdAt: number;
  isReferenced: boolean;
  refCount: number;
}

export interface AssetStorageSummary {
  totalCount: number;
  totalBytes: number;
  orphanCount: number;
  orphanBytes: number;
}

export const moveDocumentSchema = z.object({
  parentId: z.string().uuid().nullable(),
  prevSiblingId: z.string().uuid().nullable().optional(),
  nextSiblingId: z.string().uuid().nullable().optional(),
});

export interface DocumentTreeNode {
  id: string;
  parentId: string | null;
  title: string;
  icon: string | null;
  sortOrder: string;
  tags: string[];
  isFavorite: boolean;
  isArchived: boolean;
  isPublished: boolean;
  publishSlug: string | null;
  updatedAt: number;
}

export interface DocumentTodoItem {
  docId: string;
  docTitle: string;
  docIcon: string | null;
  lineIndex: number;
  text: string;
  checked: boolean;
}

export interface AncestorPublishInfo {
  rootDocId: string;
  rootTitle: string;
  slug: string;
  publicUrl: string;
  isStale: boolean;
  autoPublish: boolean;
}

export interface PublishedDocumentSummary {
  id: string;
  documentId: string;
  title: string;
  icon: string | null;
  slug: string;
  publicUrl: string;
  visibility: 'unlisted' | 'public';
  includeChildren: boolean;
  autoPublish: boolean;
  hasPassword: boolean;
  expiresAt: number | null;
  isExpired: boolean;
  hasUnpublishedChanges: boolean;
  viewCount: number;
  lastViewedAt: number | null;
  publishedAt: number;
  updatedAt: number;
}

export interface DocumentRevisionItem {
  id: string;
  documentId: string;
  version: number;
  title: string;
  contentSize: number;
  reason: 'auto' | 'manual' | 'publish' | 'conflict';
  createdAt: number;
}

export interface BacklinkItem {
  id: string;
  title: string;
  icon: string | null;
  excerpt: string | null;
  updatedAt: number;
}

export interface TagSummary {
  tag: string;
  count: number;
}

export interface DocumentDetail {
  id: string;
  workspaceId: string;
  parentId: string | null;
  title: string;
  icon: string | null;
  coverAssetId: string | null;
  sortOrder: string;
  contentMd: string;
  excerpt: string | null;
  tags: string[];
  isFavorite: boolean;
  isArchived: boolean;
  version: number;
  syncSeq: number;
  createdAt: number;
  updatedAt: number;
  publish: PublishInfo | null;
  ancestorPublish?: AncestorPublishInfo | null;
}

// ==================== Publish Schemas ====================

export const publishVisibilitySchema = z.enum(['unlisted', 'public']);

export const publishDocumentSchema = z.object({
  slug: z
    .string()
    .min(2, 'Slug 至少 2 个字符')
    .max(80)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug 仅支持小写字母、数字和短横线')
    .optional(),
  visibility: publishVisibilitySchema.default('unlisted'),
  includeChildren: z.boolean().default(false),
  autoPublish: z.boolean().default(false),
  password: z.string().min(4, '访问密码至少 4 位').max(64).nullable().optional(),
  clearPassword: z.boolean().optional(),
  seoTitle: z.string().max(120).nullable().optional(),
  seoDescription: z.string().max(300).nullable().optional(),
  ogImageAssetId: z.string().uuid().nullable().optional(),
  expiresAt: z.number().int().positive().nullable().optional(),
});

export interface PublishInfo {
  id: string;
  documentId: string;
  slug: string;
  publicUrl: string;
  visibility: 'unlisted' | 'public';
  includeChildren: boolean;
  publishedPageCount: number;
  autoPublish: boolean;
  hasPassword: boolean;
  seoTitle: string | null;
  seoDescription: string | null;
  ogImageAssetId?: string | null;
  publishedVersion: number;
  hasUnpublishedChanges: boolean;
  viewCount?: number;
  expiresAt: number | null;
  publishedAt: number;
  updatedAt: number;
}

// ==================== Notification Channel Schemas ====================

export const channelTypeSchema = z.enum([
  'feishu',
  'dingtalk',
  'wecom',
  'telegram',
  'discord',
  'slack',
  'bark',
  'email',
  'web_push',
  'webhook',
]);
export type ChannelType = z.infer<typeof channelTypeSchema>;

export const feishuConfigSchema = z.object({
  webhookUrl: z.string().url('请输入有效的飞书 Webhook URL'),
  secret: z.string().max(256).optional(),
});

export const dingtalkConfigSchema = z.object({
  webhookUrl: z.string().url('请输入有效的钉钉 Webhook URL'),
  secret: z.string().max(256).optional(),
});

export const wecomConfigSchema = z.object({
  webhookUrl: z.string().url('请输入有效的企业微信 Webhook URL'),
});

export const telegramConfigSchema = z.object({
  botToken: z.string().min(10, '请输入有效的 Telegram Bot Token'),
  chatId: z.string().min(1, '请输入 Telegram Chat ID'),
  apiBaseUrl: z.string().url().optional(),
});

export const discordConfigSchema = z.object({
  webhookUrl: z.string().url('请输入有效的 Discord Webhook URL'),
  username: z.string().max(64).optional(),
});

export const slackConfigSchema = z.object({
  webhookUrl: z.string().url('请输入有效的 Slack Incoming Webhook URL'),
});

export const barkConfigSchema = z.object({
  serverUrl: z.string().url().default('https://api.day.app'),
  deviceKey: z.string().min(4, '请输入 Bark Device Key'),
  group: z.string().max(64).default('Docat'),
  sound: z.string().max(64).optional(),
});

export const emailChannelConfigSchema = z.object({
  to: z.string().email('请输入接收提醒的邮箱地址'),
  resendApiKey: z.string().min(8).optional(),
  from: z.string().max(128).optional(),
});

export const webPushConfigSchema = z.object({
  endpoint: z.string().url('请输入有效的浏览器 Push Subscription Endpoint'),
  p256dh: z.string().min(10, '请输入订阅公钥 p256dh'),
  auth: z.string().min(8, '请输入订阅密钥 auth'),
  vapidSubject: z.string().min(4).default('mailto:noreply@docat.app'),
  vapidPublicKey: z.string().min(20).optional(),
  vapidPrivateKey: z.string().min(20).optional(),
});

export const webhookConfigSchema = z.object({
  url: z.string().url('请输入有效的 Webhook URL'),
  method: z.enum(['POST', 'PUT']).default('POST'),
  headers: z.record(z.string(), z.string()).optional(),
  secret: z.string().max(256).optional(),
  bodyTemplate: z.string().max(4000).optional(),
});

export const createChannelSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('feishu'),
    name: z.string().min(1).max(64).trim(),
    config: feishuConfigSchema,
    isDefault: z.boolean().default(false),
    isEnabled: z.boolean().default(true),
  }),
  z.object({
    type: z.literal('dingtalk'),
    name: z.string().min(1).max(64).trim(),
    config: dingtalkConfigSchema,
    isDefault: z.boolean().default(false),
    isEnabled: z.boolean().default(true),
  }),
  z.object({
    type: z.literal('wecom'),
    name: z.string().min(1).max(64).trim(),
    config: wecomConfigSchema,
    isDefault: z.boolean().default(false),
    isEnabled: z.boolean().default(true),
  }),
  z.object({
    type: z.literal('telegram'),
    name: z.string().min(1).max(64).trim(),
    config: telegramConfigSchema,
    isDefault: z.boolean().default(false),
    isEnabled: z.boolean().default(true),
  }),
  z.object({
    type: z.literal('discord'),
    name: z.string().min(1).max(64).trim(),
    config: discordConfigSchema,
    isDefault: z.boolean().default(false),
    isEnabled: z.boolean().default(true),
  }),
  z.object({
    type: z.literal('slack'),
    name: z.string().min(1).max(64).trim(),
    config: slackConfigSchema,
    isDefault: z.boolean().default(false),
    isEnabled: z.boolean().default(true),
  }),
  z.object({
    type: z.literal('bark'),
    name: z.string().min(1).max(64).trim(),
    config: barkConfigSchema,
    isDefault: z.boolean().default(false),
    isEnabled: z.boolean().default(true),
  }),
  z.object({
    type: z.literal('email'),
    name: z.string().min(1).max(64).trim(),
    config: emailChannelConfigSchema,
    isDefault: z.boolean().default(false),
    isEnabled: z.boolean().default(true),
  }),
  z.object({
    type: z.literal('web_push'),
    name: z.string().min(1).max(64).trim(),
    config: webPushConfigSchema,
    isDefault: z.boolean().default(false),
    isEnabled: z.boolean().default(true),
  }),
  z.object({
    type: z.literal('webhook'),
    name: z.string().min(1).max(64).trim(),
    config: webhookConfigSchema,
    isDefault: z.boolean().default(false),
    isEnabled: z.boolean().default(true),
  }),
]);

export const updateChannelSchema = z.object({
  name: z.string().min(1).max(64).trim().optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  isDefault: z.boolean().optional(),
  isEnabled: z.boolean().optional(),
});

export interface ChannelSummary {
  id: string;
  name: string;
  type: ChannelType;
  maskedConfig: Record<string, unknown>;
  isDefault: boolean;
  isEnabled: boolean;
  lastTestedAt: number | null;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
}

// ==================== Reminder Schemas ====================

export const reminderPrioritySchema = z.enum(['low', 'normal', 'high']);
export const reminderStatusSchema = z.enum(['active', 'snoozed', 'paused', 'completed', 'expired']);

export const createReminderSchema = z.object({
  id: z.string().uuid().optional(),
  documentId: z.string().uuid().nullable().optional(),
  blockAnchor: z.string().max(128).nullable().optional(),
  title: z.string().min(1, '请输入提醒标题').max(200).trim(),
  description: z.string().max(2000).nullable().optional(),
  priority: reminderPrioritySchema.default('normal'),
  timezone: timeZoneSchema.default('Asia/Shanghai'),
  startAt: z.number().int().positive(),
  rrule: rruleSchema.nullable().optional(),
  advanceMinutes: z.number().int().min(0).max(43200).default(0),
  channelIds: z.array(z.string().uuid()).optional(),
});

export const updateReminderSchema = z.object({
  documentId: z.string().uuid().nullable().optional(),
  blockAnchor: z.string().max(128).nullable().optional(),
  title: z.string().min(1).max(200).trim().optional(),
  description: z.string().max(2000).nullable().optional(),
  priority: reminderPrioritySchema.optional(),
  timezone: timeZoneSchema.optional(),
  startAt: z.number().int().positive().optional(),
  rrule: rruleSchema.nullable().optional(),
  advanceMinutes: z.number().int().min(0).max(43200).optional(),
  status: reminderStatusSchema.optional(),
  channelIds: z.array(z.string().uuid()).optional(),
});

export const snoozeReminderSchema = z.object({
  minutes: z.number().int().min(1).max(43200).optional(),
  until: z.number().int().positive().optional(),
});

export const completeReminderSchema = z.object({
  mode: z.enum(['occurrence', 'series']).optional(),
});

export interface GlobalDeliveryLogItem {
  id: string;
  source: 'reminder' | 'subscription';
  targetId: string;
  targetTitle: string;
  channelId: string;
  channelName?: string;
  channelType?: ChannelType;
  scheduledAt: number;
  status: 'queued' | 'sent' | 'failed' | 'deferred';
  attemptCount: number;
  responseCode: number | null;
  errorMessage: string | null;
  sentAt: number | null;
  createdAt: number;
}

export interface ReminderItem {
  id: string;
  workspaceId: string;
  documentId: string | null;
  documentTitle?: string | null;
  blockAnchor: string | null;
  title: string;
  description: string | null;
  priority: 'low' | 'normal' | 'high';
  timezone: string;
  startAt: number;
  rrule: string | null;
  advanceMinutes: number;
  nextTriggerAt: number | null;
  lastTriggeredAt: number | null;
  status: 'active' | 'snoozed' | 'paused' | 'completed' | 'expired';
  channelIds: string[];
  version: number;
  createdAt: number;
  updatedAt: number;
}

export interface DeliveryLogItem {
  id: string;
  reminderId: string;
  channelId: string;
  channelName?: string;
  channelType?: ChannelType;
  scheduledAt: number;
  status: 'queued' | 'sent' | 'failed' | 'deferred';
  attemptCount: number;
  responseCode: number | null;
  errorMessage: string | null;
  sentAt: number | null;
  createdAt: number;
}

// ==================== Sync & Devices (Future App Readiness) ====================

export const registerDeviceSchema = z.object({
  id: z.string().uuid().optional(),
  platform: z.enum(['web', 'ios', 'android', 'macos', 'windows']),
  deviceName: z.string().max(100).optional(),
  appVersion: z.string().max(32).optional(),
  pushProvider: z.enum(['web_push', 'apns', 'fcm']).nullable().optional(),
  pushToken: z.string().max(4096).nullable().optional(),
});

export interface NotifyQueueMessage {
  source?: 'reminder' | 'subscription';
  deliveryId: string;
  reminderId: string;
  subscriptionId?: string;
  channelId: string;
  userId: string;
  scheduledAt: number;
  payload: {
    reminderId: string;
    title: string;
    body: string;
    scheduledAt: number;
    timezone: string;
    priority: 'low' | 'normal' | 'high';
    docLink?: {
      docId: string;
      docTitle: string;
      webUrl: string;
      deepLink: string;
    };
  };
}

// ==================== Subscription Tracker (Wallos-inspired) ====================

export const billingCycleSchema = z.enum(['daily', 'weekly', 'monthly', 'yearly']);
export const subscriptionStatusSchema = z.enum(['active', 'paused', 'cancelled']);

export const createSubscriptionSchema = z.object({
  id: z.string().uuid().optional(),
  documentId: z.string().uuid().nullable().optional(),
  name: z.string().min(1, '请输入订阅名称').max(120).trim(),
  icon: z.string().max(16).nullable().optional(),
  url: z.string().url('请输入有效的网址').max(500).nullable().optional().or(z.literal('')),
  notes: z.string().max(2000).nullable().optional(),
  price: z.number().min(0, '金额不能为负数').max(1_000_000),
  currency: z.string().min(3).max(8).toUpperCase().default('CNY'),
  billingCycle: billingCycleSchema.default('monthly'),
  billingInterval: z.number().int().min(1).max(365).default(1),
  startDate: z.number().int().positive(),
  nextBillingAt: z.number().int().positive().optional(),
  autoRenew: z.boolean().default(true),
  category: z.string().max(64).trim().default('未分类'),
  paymentMethod: z.string().max(64).trim().nullable().optional(),
  status: subscriptionStatusSchema.default('active'),
  notifyEnabled: z.boolean().default(true),
  notifyDaysBefore: z.number().int().min(0).max(60).default(3),
  notifyHour: z.number().int().min(0).max(23).default(9),
  timezone: timeZoneSchema.default('Asia/Shanghai'),
  channelIds: z.array(z.string().uuid()).optional(),
});

export const updateSubscriptionSchema = z.object({
  documentId: z.string().uuid().nullable().optional(),
  name: z.string().min(1).max(120).trim().optional(),
  icon: z.string().max(16).nullable().optional(),
  url: z.string().url('请输入有效的网址').max(500).nullable().optional().or(z.literal('')),
  notes: z.string().max(2000).nullable().optional(),
  price: z.number().min(0).max(1_000_000).optional(),
  currency: z.string().min(3).max(8).toUpperCase().optional(),
  billingCycle: billingCycleSchema.optional(),
  billingInterval: z.number().int().min(1).max(365).optional(),
  startDate: z.number().int().positive().optional(),
  nextBillingAt: z.number().int().positive().optional(),
  autoRenew: z.boolean().optional(),
  category: z.string().max(64).trim().optional(),
  paymentMethod: z.string().max(64).trim().nullable().optional(),
  status: subscriptionStatusSchema.optional(),
  notifyEnabled: z.boolean().optional(),
  notifyDaysBefore: z.number().int().min(0).max(60).optional(),
  notifyHour: z.number().int().min(0).max(23).optional(),
  timezone: timeZoneSchema.optional(),
  channelIds: z.array(z.string().uuid()).optional(),
});

export interface SubscriptionItem {
  id: string;
  workspaceId: string;
  documentId: string | null;
  documentTitle?: string | null;
  name: string;
  icon: string | null;
  url: string | null;
  notes: string | null;
  price: number;
  currency: string;
  billingCycle: 'daily' | 'weekly' | 'monthly' | 'yearly';
  billingInterval: number;
  startDate: number;
  nextBillingAt: number;
  autoRenew: boolean;
  category: string;
  paymentMethod: string | null;
  status: 'active' | 'paused' | 'cancelled';
  notifyEnabled: boolean;
  notifyDaysBefore: number;
  notifyHour: number;
  timezone: string;
  nextNotifyAt: number | null;
  lastNotifiedAt: number | null;
  channelIds: string[];
  monthlyCostConverted: number;
  daysUntilRenewal: number;
  version: number;
  createdAt: number;
  updatedAt: number;
}

export interface SubscriptionAnalytics {
  displayCurrency: string;
  activeCount: number;
  pausedCount: number;
  cancelledCount: number;
  monthlyTotal: number;
  yearlyTotal: number;
  upcoming7DaysCount: number;
  upcoming30DaysTotal: number;
  byCategory: Array<{ category: string; count: number; monthlyTotal: number }>;
  byCurrency: Array<{ currency: string; count: number; monthlyTotal: number }>;
}

export interface SubscriptionDeliveryLogItem {
  id: string;
  subscriptionId: string;
  channelId: string;
  channelName?: string;
  channelType?: ChannelType;
  scheduledAt: number;
  status: 'queued' | 'sent' | 'failed' | 'deferred';
  attemptCount: number;
  responseCode: number | null;
  errorMessage: string | null;
  sentAt: number | null;
  createdAt: number;
}

export interface SubscriptionPaymentItem {
  id: string;
  subscriptionId: string;
  subscriptionName: string;
  subscriptionIcon: string | null;
  amount: number;
  currency: string;
  amountConverted: number;
  paidAt: number;
  note: string | null;
  createdAt: number;
}

export interface SubscriptionMonthlySpend {
  month: string; // YYYY-MM
  totalConverted: number;
  paymentCount: number;
}

export const importSubscriptionsSchema = z.object({
  items: z.array(createSubscriptionSchema).min(1, '请至少提供 1 条订阅记录').max(200),
});
