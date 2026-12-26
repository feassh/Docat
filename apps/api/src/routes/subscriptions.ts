import {
  createDb,
  documents,
  nextSyncSeq,
  notificationChannels,
  subscriptionChannels,
  subscriptionDeliveries,
  subscriptionPayments,
  subscriptions,
  users,
} from '@docat/db';
import {
  DEFAULT_FX_RATES_TO_USD,
  ErrorCodes,
  SUPPORTED_CURRENCIES,
  advanceBillingDateUtc,
  computeNextBillingAfter,
  computeSubscriptionNotifyAt,
  convertCurrency,
  createSubscriptionSchema,
  generateId,
  importSubscriptionsSchema,
  normalizeToMonthlyPrice,
  normalizeToYearlyPrice,
  updateSubscriptionSchema,
  type BillingCycle,
  type ChannelType,
  type SubscriptionAnalytics,
  type SubscriptionDeliveryLogItem,
  type SubscriptionItem,
  type SubscriptionMonthlySpend,
  type SubscriptionPaymentItem,
} from '@docat/shared';
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import { Hono } from 'hono';
import type { AppEnv } from '../env.js';
import { enqueueSubscriptionDelivery } from '../jobs/subscription-scheduler.js';
import { AppError, ok, parseJsonBody } from '../lib/response.js';
import { getAuth, requireAuth } from '../middleware/auth.js';

export const subscriptionRoutes = new Hono<AppEnv>();
subscriptionRoutes.use('*', requireAuth);

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

async function loadUserFxRates(
  db: ReturnType<typeof createDb>,
  userId: string,
): Promise<Record<string, number>> {
  const row = await db.query.users.findFirst({
    where: eq(users.id, userId),
    columns: { fxRatesJson: true },
  });
  if (!row?.fxRatesJson) return { ...DEFAULT_FX_RATES_TO_USD };
  try {
    const custom = JSON.parse(row.fxRatesJson) as Record<string, number>;
    return { ...DEFAULT_FX_RATES_TO_USD, ...custom };
  } catch {
    return { ...DEFAULT_FX_RATES_TO_USD };
  }
}

function escapeCsvCell(val: string | number | boolean | null | undefined): string {
  const s = val === null || val === undefined ? '' : String(val);
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function computeNextNotifyOrNull(params: {
  status: string;
  notifyEnabled: boolean;
  nextBillingAt: number;
  notifyDaysBefore: number;
  notifyHour: number;
  timezone: string;
  nowMs: number;
}): number | null {
  if (params.status !== 'active' || !params.notifyEnabled) return null;
  const target = computeSubscriptionNotifyAt({
    nextBillingAt: params.nextBillingAt,
    notifyDaysBefore: params.notifyDaysBefore,
    notifyHour: params.notifyHour,
    timezone: params.timezone,
  });
  // Allow slight 2-minute tolerance for near-immediate notifications
  return target >= params.nowMs - 120_000 ? target : null;
}

async function hydrateSubscriptions(
  db: ReturnType<typeof createDb>,
  rows: Array<typeof subscriptions.$inferSelect>,
  displayCurrency: string,
  nowMs: number,
  fxRates: Record<string, number> = DEFAULT_FX_RATES_TO_USD,
): Promise<SubscriptionItem[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const docIds = Array.from(new Set(rows.map((r) => r.documentId).filter(Boolean))) as string[];

  const bindings = await db
    .select()
    .from(subscriptionChannels)
    .where(inArray(subscriptionChannels.subscriptionId, ids));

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
    const arr = chMap.get(b.subscriptionId) ?? [];
    arr.push(b.channelId);
    chMap.set(b.subscriptionId, arr);
  }

  return rows.map((r) => {
    const price = r.priceCents / 100;
    const monthlyOriginal = normalizeToMonthlyPrice(
      price,
      r.billingCycle as BillingCycle,
      r.billingInterval,
    );
    const monthlyConverted = convertCurrency(monthlyOriginal, r.currency, displayCurrency, fxRates);
    const daysUntilRenewal = Math.ceil((r.nextBillingAt - nowMs) / 86_400_000);

    return {
      id: r.id,
      workspaceId: r.workspaceId,
      documentId: r.documentId,
      documentTitle: r.documentId ? (docTitles.get(r.documentId) ?? null) : null,
      name: r.name,
      icon: r.icon,
      url: r.url,
      notes: r.notes,
      price,
      currency: r.currency,
      billingCycle: r.billingCycle as BillingCycle,
      billingInterval: r.billingInterval,
      startDate: r.startDate,
      nextBillingAt: r.nextBillingAt,
      autoRenew: Boolean(r.autoRenew),
      category: r.category,
      paymentMethod: r.paymentMethod,
      status: r.status as SubscriptionItem['status'],
      notifyEnabled: Boolean(r.notifyEnabled),
      notifyDaysBefore: r.notifyDaysBefore,
      notifyHour: r.notifyHour,
      timezone: r.timezone,
      nextNotifyAt: r.nextNotifyAt,
      lastNotifiedAt: r.lastNotifiedAt,
      channelIds: chMap.get(r.id) ?? [],
      monthlyCostConverted: round2(monthlyConverted),
      daysUntilRenewal,
      version: r.version,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  });
}

function buildAnalytics(
  allRows: Array<typeof subscriptions.$inferSelect>,
  displayCurrency: string,
  nowMs: number,
  fxRates: Record<string, number> = DEFAULT_FX_RATES_TO_USD,
): SubscriptionAnalytics {
  let activeCount = 0;
  let pausedCount = 0;
  let cancelledCount = 0;
  let monthlyTotal = 0;
  let yearlyTotal = 0;
  let upcoming7DaysCount = 0;
  let upcoming30DaysTotal = 0;

  const catMap = new Map<string, { count: number; monthlyTotal: number }>();
  const curMap = new Map<string, { count: number; monthlyTotal: number }>();

  const in7Days = nowMs + 7 * 86_400_000;
  const in30Days = nowMs + 30 * 86_400_000;

  for (const r of allRows) {
    if (r.status === 'paused') {
      pausedCount++;
      continue;
    }
    if (r.status === 'cancelled') {
      cancelledCount++;
      continue;
    }
    activeCount++;

    const price = r.priceCents / 100;
    const cycle = r.billingCycle as BillingCycle;
    const mOrig = normalizeToMonthlyPrice(price, cycle, r.billingInterval);
    const yOrig = normalizeToYearlyPrice(price, cycle, r.billingInterval);
    const mConv = convertCurrency(mOrig, r.currency, displayCurrency, fxRates);
    const yConv = convertCurrency(yOrig, r.currency, displayCurrency, fxRates);

    monthlyTotal += mConv;
    yearlyTotal += yConv;

    if (r.nextBillingAt >= nowMs - 86_400_000 && r.nextBillingAt <= in7Days) {
      upcoming7DaysCount++;
    }
    if (r.nextBillingAt >= nowMs - 86_400_000 && r.nextBillingAt <= in30Days) {
      upcoming30DaysTotal += convertCurrency(price, r.currency, displayCurrency, fxRates);
    }

    const cat = catMap.get(r.category) ?? { count: 0, monthlyTotal: 0 };
    cat.count++;
    cat.monthlyTotal += mConv;
    catMap.set(r.category, cat);

    const cur = curMap.get(r.currency) ?? { count: 0, monthlyTotal: 0 };
    cur.count++;
    cur.monthlyTotal += mOrig;
    curMap.set(r.currency, cur);
  }

  return {
    displayCurrency,
    activeCount,
    pausedCount,
    cancelledCount,
    monthlyTotal: round2(monthlyTotal),
    yearlyTotal: round2(yearlyTotal),
    upcoming7DaysCount,
    upcoming30DaysTotal: round2(upcoming30DaysTotal),
    byCategory: Array.from(catMap.entries())
      .map(([category, v]) => ({ category, count: v.count, monthlyTotal: round2(v.monthlyTotal) }))
      .sort((a, b) => b.monthlyTotal - a.monthlyTotal),
    byCurrency: Array.from(curMap.entries())
      .map(([currency, v]) => ({ currency, count: v.count, monthlyTotal: round2(v.monthlyTotal) }))
      .sort((a, b) => b.count - a.count),
  };
}

// 1. List subscriptions + Wallos-style analytics summary (uses user's custom/synced FX rates)
subscriptionRoutes.get('/', async (c) => {
  const { workspaceId, userId } = getAuth(c);
  const statusFilter = c.req.query('status');
  const categoryFilter = c.req.query('category');
  const displayCurrency = (c.req.query('currency') || 'CNY').toUpperCase();
  const db = createDb(c.env.DB);
  const now = Date.now();

  const [allRows, fxRates] = await Promise.all([
    db
      .select()
      .from(subscriptions)
      .where(
        and(
          eq(subscriptions.workspaceId, workspaceId),
          eq(subscriptions.userId, userId),
          isNull(subscriptions.deletedAt),
        ),
      )
      .orderBy(asc(subscriptions.nextBillingAt), desc(subscriptions.createdAt)),
    loadUserFxRates(db, userId),
  ]);

  const analytics = buildAnalytics(allRows, displayCurrency, now, fxRates);

  const filtered = allRows.filter((r) => {
    if (statusFilter && statusFilter !== 'all' && r.status !== statusFilter) return false;
    if (categoryFilter && categoryFilter !== 'all' && r.category !== categoryFilter) return false;
    return true;
  });

  const items = await hydrateSubscriptions(db, filtered, displayCurrency, now, fxRates);
  return ok(c, { items, analytics, fxRates });
});

// 1b. Historical payment ledger & last-6-months real spending trend
subscriptionRoutes.get('/payments', async (c) => {
  const { workspaceId, userId } = getAuth(c);
  const displayCurrency = (c.req.query('currency') || 'CNY').toUpperCase();
  const limit = Math.min(200, Math.max(1, Number.parseInt(c.req.query('limit') ?? '50', 10) || 50));
  const db = createDb(c.env.DB);

  const [rows, fxRates] = await Promise.all([
    db
      .select({
        id: subscriptionPayments.id,
        subscriptionId: subscriptionPayments.subscriptionId,
        subscriptionName: subscriptions.name,
        subscriptionIcon: subscriptions.icon,
        amountCents: subscriptionPayments.amountCents,
        currency: subscriptionPayments.currency,
        paidAt: subscriptionPayments.paidAt,
        note: subscriptionPayments.note,
        createdAt: subscriptionPayments.createdAt,
      })
      .from(subscriptionPayments)
      .innerJoin(subscriptions, eq(subscriptions.id, subscriptionPayments.subscriptionId))
      .where(
        and(
          eq(subscriptionPayments.workspaceId, workspaceId),
          eq(subscriptionPayments.userId, userId),
        ),
      )
      .orderBy(desc(subscriptionPayments.paidAt))
      .limit(limit),
    loadUserFxRates(db, userId),
  ]);

  const items: SubscriptionPaymentItem[] = rows.map((r) => {
    const amount = r.amountCents / 100;
    const amountConverted = round2(convertCurrency(amount, r.currency, displayCurrency, fxRates));
    return {
      id: r.id,
      subscriptionId: r.subscriptionId,
      subscriptionName: r.subscriptionName,
      subscriptionIcon: r.subscriptionIcon,
      amount,
      currency: r.currency,
      amountConverted,
      paidAt: r.paidAt,
      note: r.note,
      createdAt: r.createdAt,
    };
  });

  // Aggregate last 6 calendar months
  const nowDate = new Date();
  const monthBuckets = new Map<string, { totalConverted: number; paymentCount: number }>();
  for (let offset = 5; offset >= 0; offset--) {
    const d = new Date(Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth() - offset, 1));
    const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    monthBuckets.set(key, { totalConverted: 0, paymentCount: 0 });
  }
  for (const item of items) {
    const d = new Date(item.paidAt);
    const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    const bucket = monthBuckets.get(key);
    if (bucket) {
      bucket.totalConverted = round2(bucket.totalConverted + item.amountConverted);
      bucket.paymentCount++;
    }
  }

  const monthlyTrend: SubscriptionMonthlySpend[] = Array.from(monthBuckets.entries()).map(
    ([month, v]) => ({
      month,
      totalConverted: v.totalConverted,
      paymentCount: v.paymentCount,
    }),
  );

  return ok(c, { displayCurrency, items, monthlyTrend });
});

// 1c. Sync live reference FX rates (USD base) into user preferences
subscriptionRoutes.post('/fx-rates/sync', async (c) => {
  const { userId } = getAuth(c);
  const db = createDb(c.env.DB);
  const now = Date.now();

  let remoteRates: Record<string, number> | null = null;
  try {
    const res = await fetch('https://open.er-api.com/v6/latest/USD', {
      signal: AbortSignal.timeout(6000),
    });
    if (res.ok) {
      const json = (await res.json()) as { rates?: Record<string, number> };
      if (json.rates && typeof json.rates === 'object') {
        remoteRates = json.rates;
      }
    }
  } catch {
    remoteRates = null;
  }

  if (!remoteRates) {
    throw new AppError(502, ErrorCodes.INTERNAL_ERROR, '同步在线参考汇率失败，请稍后重试或手动填写汇率');
  }

  const nextRates: Record<string, number> = { ...DEFAULT_FX_RATES_TO_USD };
  for (const code of SUPPORTED_CURRENCIES) {
    const val = remoteRates[code];
    if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
      nextRates[code] = Math.round(val * 10000) / 10000;
    }
  }
  nextRates.USD = 1;

  await db
    .update(users)
    .set({ fxRatesJson: JSON.stringify(nextRates), updatedAt: now })
    .where(eq(users.id, userId));

  return ok(c, { rates: nextRates, syncedAt: now });
});

// 1d. Export subscriptions as JSON or UTF-8 CSV
subscriptionRoutes.get('/export', async (c) => {
  const { workspaceId, userId } = getAuth(c);
  const format = (c.req.query('format') || 'json').toLowerCase();
  const db = createDb(c.env.DB);

  const rows = await db
    .select()
    .from(subscriptions)
    .where(
      and(
        eq(subscriptions.workspaceId, workspaceId),
        eq(subscriptions.userId, userId),
        isNull(subscriptions.deletedAt),
      ),
    )
    .orderBy(asc(subscriptions.nextBillingAt));

  const dateStr = new Date().toISOString().slice(0, 10);

  if (format === 'csv') {
    const headers = [
      'name', 'icon', 'price', 'currency', 'billingCycle', 'billingInterval',
      'startDate', 'nextBillingAt', 'autoRenew', 'category', 'paymentMethod',
      'status', 'notifyEnabled', 'notifyDaysBefore', 'notifyHour', 'timezone', 'url', 'notes',
    ];
    const lines = [
      headers.join(','),
      ...rows.map((r) =>
        [
          r.name, r.icon ?? '', (r.priceCents / 100).toFixed(2), r.currency,
          r.billingCycle, r.billingInterval,
          new Date(r.startDate).toISOString().slice(0, 10),
          new Date(r.nextBillingAt).toISOString().slice(0, 10),
          Boolean(r.autoRenew), r.category, r.paymentMethod ?? '',
          r.status, Boolean(r.notifyEnabled), r.notifyDaysBefore, r.notifyHour,
          r.timezone, r.url ?? '', r.notes ?? '',
        ]
          .map(escapeCsvCell)
          .join(','),
      ),
    ];
    return new Response(`\uFEFF${lines.join('\r\n')}`, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="docat-subscriptions-${dateStr}.csv"`,
        'Cache-Control': 'no-store',
      },
    });
  }

  const payload = {
    exportedAt: new Date().toISOString(),
    items: rows.map((r) => ({
      name: r.name,
      icon: r.icon,
      price: r.priceCents / 100,
      currency: r.currency,
      billingCycle: r.billingCycle,
      billingInterval: r.billingInterval,
      startDate: r.startDate,
      nextBillingAt: r.nextBillingAt,
      autoRenew: Boolean(r.autoRenew),
      category: r.category,
      paymentMethod: r.paymentMethod,
      status: r.status,
      notifyEnabled: Boolean(r.notifyEnabled),
      notifyDaysBefore: r.notifyDaysBefore,
      notifyHour: r.notifyHour,
      timezone: r.timezone,
      url: r.url,
      notes: r.notes,
    })),
  };

  return new Response(JSON.stringify(payload, null, 2), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="docat-subscriptions-${dateStr}.json"`,
      'Cache-Control': 'no-store',
    },
  });
});

// 1e. Bulk import subscriptions from JSON
subscriptionRoutes.post('/import', async (c) => {
  const { workspaceId, userId } = getAuth(c);
  const input = await parseJsonBody(c, importSubscriptionsSchema);
  const db = createDb(c.env.DB);
  const now = Date.now();

  const defaultChannels = await db
    .select({ id: notificationChannels.id })
    .from(notificationChannels)
    .where(
      and(
        eq(notificationChannels.userId, userId),
        eq(notificationChannels.isDefault, 1),
        eq(notificationChannels.isEnabled, 1),
      ),
    );
  const defaultIds = defaultChannels.map((ch) => ch.id);

  let imported = 0;
  for (const item of input.items) {
    const nextBillingAt =
      item.nextBillingAt ??
      computeNextBillingAfter({
        billingAnchorUtcMs: item.startDate,
        cycle: item.billingCycle,
        interval: item.billingInterval,
        timezone: item.timezone,
        afterUtcMs: now - 86_400_000,
      });

    const nextNotifyAt = computeNextNotifyOrNull({
      status: item.status,
      notifyEnabled: item.notifyEnabled,
      nextBillingAt,
      notifyDaysBefore: item.notifyDaysBefore,
      notifyHour: item.notifyHour,
      timezone: item.timezone,
      nowMs: now,
    });

    const subId = generateId();
    const syncSeq = await nextSyncSeq(c.env.DB, workspaceId);
    await db.insert(subscriptions).values({
      id: subId,
      workspaceId,
      userId,
      documentId: null,
      name: item.name,
      icon: item.icon ?? '💳',
      url: item.url ? item.url : null,
      notes: item.notes ?? null,
      priceCents: Math.round(item.price * 100),
      currency: item.currency.toUpperCase(),
      billingCycle: item.billingCycle,
      billingInterval: item.billingInterval,
      startDate: item.startDate,
      nextBillingAt,
      autoRenew: item.autoRenew ? 1 : 0,
      category: item.category || '未分类',
      paymentMethod: item.paymentMethod ?? null,
      status: item.status,
      notifyEnabled: item.notifyEnabled ? 1 : 0,
      notifyDaysBefore: item.notifyDaysBefore,
      notifyHour: item.notifyHour,
      timezone: item.timezone,
      nextNotifyAt,
      version: 1,
      syncSeq,
      createdAt: now,
      updatedAt: now,
    });

    if (defaultIds.length > 0) {
      await db.insert(subscriptionChannels).values(
        defaultIds.map((channelId) => ({ subscriptionId: subId, channelId })),
      );
    }
    imported++;
  }

  return ok(c, { imported, importedCount: imported }, 201);
});

// 2. Create subscription
subscriptionRoutes.post('/', async (c) => {
  const { workspaceId, userId } = getAuth(c);
  const input = await parseJsonBody(c, createSubscriptionSchema);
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

  // Resolve notification channels (explicit or user default enabled channels)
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

  const nextBillingAt =
    input.nextBillingAt ??
    computeNextBillingAfter({
      billingAnchorUtcMs: input.startDate,
      cycle: input.billingCycle,
      interval: input.billingInterval,
      timezone: input.timezone,
      afterUtcMs: now - 86_400_000, // Keep today's billing date if starting today
    });

  const nextNotifyAt = computeNextNotifyOrNull({
    status: input.status,
    notifyEnabled: input.notifyEnabled,
    nextBillingAt,
    notifyDaysBefore: input.notifyDaysBefore,
    notifyHour: input.notifyHour,
    timezone: input.timezone,
    nowMs: now,
  });

  const subId = input.id ?? generateId();
  const syncSeq = await nextSyncSeq(c.env.DB, workspaceId);

  await db.insert(subscriptions).values({
    id: subId,
    workspaceId,
    userId,
    documentId: input.documentId ?? null,
    name: input.name,
    icon: input.icon ?? '💳',
    url: input.url ? input.url : null,
    notes: input.notes ?? null,
    priceCents: Math.round(input.price * 100),
    currency: input.currency.toUpperCase(),
    billingCycle: input.billingCycle,
    billingInterval: input.billingInterval,
    startDate: input.startDate,
    nextBillingAt,
    autoRenew: input.autoRenew ? 1 : 0,
    category: input.category || '未分类',
    paymentMethod: input.paymentMethod ?? null,
    status: input.status,
    notifyEnabled: input.notifyEnabled ? 1 : 0,
    notifyDaysBefore: input.notifyDaysBefore,
    notifyHour: input.notifyHour,
    timezone: input.timezone,
    nextNotifyAt,
    version: 1,
    syncSeq,
    createdAt: now,
    updatedAt: now,
  });

  if (targetChannelIds.length > 0) {
    await db.insert(subscriptionChannels).values(
      targetChannelIds.map((channelId) => ({ subscriptionId: subId, channelId })),
    );
  }

  const created = (await db.query.subscriptions.findFirst({ where: eq(subscriptions.id, subId) }))!;
  const [hydrated] = await hydrateSubscriptions(db, [created], input.currency, now);
  return ok(c, hydrated!, 201);
});

// 3. Update subscription
subscriptionRoutes.patch('/:id', async (c) => {
  const { workspaceId, userId } = getAuth(c);
  const id = c.req.param('id');
  const input = await parseJsonBody(c, updateSubscriptionSchema);
  const db = createDb(c.env.DB);
  const now = Date.now();

  const existing = await db.query.subscriptions.findFirst({
    where: and(
      eq(subscriptions.id, id),
      eq(subscriptions.workspaceId, workspaceId),
      eq(subscriptions.userId, userId),
      isNull(subscriptions.deletedAt),
    ),
  });
  if (!existing) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '订阅记录不存在');
  }

  const nextCycle = (input.billingCycle ?? existing.billingCycle) as BillingCycle;
  const nextInterval = input.billingInterval ?? existing.billingInterval;
  const nextStartDate = input.startDate ?? existing.startDate;
  const nextTimezone = input.timezone ?? existing.timezone;
  const nextStatus = input.status ?? existing.status;
  const nextNotifyEnabled =
    input.notifyEnabled !== undefined ? input.notifyEnabled : Boolean(existing.notifyEnabled);
  const nextNotifyDaysBefore = input.notifyDaysBefore ?? existing.notifyDaysBefore;
  const nextNotifyHour = input.notifyHour ?? existing.notifyHour;
  const nextBillingAt = input.nextBillingAt ?? existing.nextBillingAt;

  const notifyScheduleChanged =
    input.nextBillingAt !== undefined ||
    input.status !== undefined ||
    input.notifyEnabled !== undefined ||
    input.notifyDaysBefore !== undefined ||
    input.notifyHour !== undefined ||
    input.timezone !== undefined;

  const nextNotifyAt = notifyScheduleChanged
    ? computeNextNotifyOrNull({
        status: nextStatus,
        notifyEnabled: nextNotifyEnabled,
        nextBillingAt,
        notifyDaysBefore: nextNotifyDaysBefore,
        notifyHour: nextNotifyHour,
        timezone: nextTimezone,
        nowMs: now,
      })
    : existing.nextNotifyAt;

  const syncSeq = await nextSyncSeq(c.env.DB, workspaceId);

  await db
    .update(subscriptions)
    .set({
      documentId: input.documentId !== undefined ? input.documentId : existing.documentId,
      name: input.name ?? existing.name,
      icon: input.icon !== undefined ? input.icon : existing.icon,
      url: input.url !== undefined ? (input.url || null) : existing.url,
      notes: input.notes !== undefined ? input.notes : existing.notes,
      priceCents: input.price !== undefined ? Math.round(input.price * 100) : existing.priceCents,
      currency: input.currency ? input.currency.toUpperCase() : existing.currency,
      billingCycle: nextCycle,
      billingInterval: nextInterval,
      startDate: nextStartDate,
      nextBillingAt,
      autoRenew: input.autoRenew !== undefined ? (input.autoRenew ? 1 : 0) : existing.autoRenew,
      category: input.category ?? existing.category,
      paymentMethod: input.paymentMethod !== undefined ? input.paymentMethod : existing.paymentMethod,
      status: nextStatus,
      notifyEnabled: nextNotifyEnabled ? 1 : 0,
      notifyDaysBefore: nextNotifyDaysBefore,
      notifyHour: nextNotifyHour,
      timezone: nextTimezone,
      nextNotifyAt,
      version: existing.version + 1,
      syncSeq,
      updatedAt: now,
    })
    .where(eq(subscriptions.id, id));

  if (input.channelIds !== undefined) {
    await db.delete(subscriptionChannels).where(eq(subscriptionChannels.subscriptionId, id));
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
        await db.insert(subscriptionChannels).values(
          owned.map((o) => ({ subscriptionId: id, channelId: o.id })),
        );
      }
    }
  }

  const updated = (await db.query.subscriptions.findFirst({ where: eq(subscriptions.id, id) }))!;
  const [hydrated] = await hydrateSubscriptions(db, [updated], updated.currency, now);
  return ok(c, hydrated!);
});

// 4. Manual renew: advance nextBillingAt by 1 billing cycle and reschedule notification
subscriptionRoutes.post('/:id/renew', async (c) => {
  const { workspaceId, userId } = getAuth(c);
  const id = c.req.param('id');
  const db = createDb(c.env.DB);
  const now = Date.now();

  const existing = await db.query.subscriptions.findFirst({
    where: and(
      eq(subscriptions.id, id),
      eq(subscriptions.workspaceId, workspaceId),
      eq(subscriptions.userId, userId),
      isNull(subscriptions.deletedAt),
    ),
  });
  if (!existing) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '订阅记录不存在');
  }

  const nextBillingAt = advanceBillingDateUtc({
    anchorUtcMs: existing.nextBillingAt,
    cycle: existing.billingCycle as BillingCycle,
    interval: existing.billingInterval,
    timezone: existing.timezone,
    steps: 1,
  });

  const nextNotifyAt = computeNextNotifyOrNull({
    status: 'active',
    notifyEnabled: Boolean(existing.notifyEnabled),
    nextBillingAt,
    notifyDaysBefore: existing.notifyDaysBefore,
    notifyHour: existing.notifyHour,
    timezone: existing.timezone,
    nowMs: now,
  });

  const syncSeq = await nextSyncSeq(c.env.DB, workspaceId);
  await Promise.all([
    db
      .update(subscriptions)
      .set({
        status: 'active',
        nextBillingAt,
        nextNotifyAt,
        version: existing.version + 1,
        syncSeq,
        updatedAt: now,
      })
      .where(eq(subscriptions.id, id)),
    db.insert(subscriptionPayments).values({
      id: generateId(),
      subscriptionId: existing.id,
      workspaceId,
      userId,
      amountCents: existing.priceCents,
      currency: existing.currency,
      paidAt: now,
      note: '手动确认续费',
      createdAt: now,
    }),
  ]);

  const updated = (await db.query.subscriptions.findFirst({ where: eq(subscriptions.id, id) }))!;
  const fxRates = await loadUserFxRates(db, userId);
  const [hydrated] = await hydrateSubscriptions(db, [updated], updated.currency, now, fxRates);
  return ok(c, hydrated!);
});

// 5. Manual immediate test notification push across bound channels
subscriptionRoutes.post('/:id/trigger-now', async (c) => {
  const { workspaceId, userId } = getAuth(c);
  const id = c.req.param('id');
  const db = createDb(c.env.DB);

  const existing = await db.query.subscriptions.findFirst({
    where: and(
      eq(subscriptions.id, id),
      eq(subscriptions.workspaceId, workspaceId),
      eq(subscriptions.userId, userId),
      isNull(subscriptions.deletedAt),
    ),
  });
  if (!existing) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '订阅记录不存在');
  }

  const res = await enqueueSubscriptionDelivery(c.env, existing, Date.now(), {
    bypassQuietHours: true,
  });
  return ok(c, res);
});

// 6. Delivery audit logs for a subscription
subscriptionRoutes.get('/:id/deliveries', async (c) => {
  const { workspaceId, userId } = getAuth(c);
  const id = c.req.param('id');
  const db = createDb(c.env.DB);

  const existing = await db.query.subscriptions.findFirst({
    where: and(
      eq(subscriptions.id, id),
      eq(subscriptions.workspaceId, workspaceId),
      eq(subscriptions.userId, userId),
    ),
  });
  if (!existing) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '订阅记录不存在');
  }

  const rows = await db
    .select({
      id: subscriptionDeliveries.id,
      subscriptionId: subscriptionDeliveries.subscriptionId,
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
    .leftJoin(notificationChannels, eq(notificationChannels.id, subscriptionDeliveries.channelId))
    .where(eq(subscriptionDeliveries.subscriptionId, id))
    .orderBy(desc(subscriptionDeliveries.createdAt))
    .limit(50);

  const items: SubscriptionDeliveryLogItem[] = rows.map((r) => ({
    id: r.id,
    subscriptionId: r.subscriptionId,
    channelId: r.channelId,
    channelName: r.channelName ?? undefined,
    channelType: (r.channelType as ChannelType | null) ?? undefined,
    scheduledAt: r.scheduledAt,
    status: r.status as SubscriptionDeliveryLogItem['status'],
    attemptCount: r.attemptCount,
    responseCode: r.responseCode,
    errorMessage: r.errorMessage,
    sentAt: r.sentAt,
    createdAt: r.createdAt,
  }));

  return ok(c, { items });
});

// 7. Soft delete subscription
subscriptionRoutes.delete('/:id', async (c) => {
  const { workspaceId, userId } = getAuth(c);
  const id = c.req.param('id');
  const db = createDb(c.env.DB);
  const now = Date.now();

  const existing = await db.query.subscriptions.findFirst({
    where: and(
      eq(subscriptions.id, id),
      eq(subscriptions.workspaceId, workspaceId),
      eq(subscriptions.userId, userId),
      isNull(subscriptions.deletedAt),
    ),
  });
  if (!existing) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '订阅记录不存在');
  }

  const syncSeq = await nextSyncSeq(c.env.DB, workspaceId);
  await db
    .update(subscriptions)
    .set({
      deletedAt: now,
      nextNotifyAt: null,
      version: existing.version + 1,
      syncSeq,
      updatedAt: now,
    })
    .where(eq(subscriptions.id, id));

  return ok(c, { deleted: true });
});
