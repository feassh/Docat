import { getLocalParts, isValidTimeZone, zonedPartsToUtcMs } from './rrule.js';

export type BillingCycle = 'daily' | 'weekly' | 'monthly' | 'yearly';

/**
 * Built-in reference FX rates relative to 1 USD (used for Wallos-style multi-currency cost summaries).
 */
export const DEFAULT_FX_RATES_TO_USD: Record<string, number> = {
  USD: 1,
  CNY: 7.2,
  EUR: 0.92,
  GBP: 0.79,
  HKD: 7.8,
  JPY: 152,
  TWD: 32.5,
  SGD: 1.34,
  AUD: 1.54,
  CAD: 1.38,
  KRW: 1380,
};

export const SUPPORTED_CURRENCIES = Object.keys(DEFAULT_FX_RATES_TO_USD);

export const CURRENCY_SYMBOLS: Record<string, string> = {
  CNY: '¥',
  USD: '$',
  EUR: '€',
  GBP: '£',
  HKD: 'HK$',
  JPY: 'JP¥',
  TWD: 'NT$',
  SGD: 'S$',
  AUD: 'A$',
  CAD: 'C$',
  KRW: '₩',
};

export function convertCurrency(
  amount: number,
  fromCurrency: string,
  toCurrency: string,
  rates: Record<string, number> = DEFAULT_FX_RATES_TO_USD,
): number {
  const from = fromCurrency.toUpperCase();
  const to = toCurrency.toUpperCase();
  if (from === to) return amount;
  const fromRate = rates[from] ?? 1;
  const toRate = rates[to] ?? 1;
  return (amount / fromRate) * toRate;
}

/**
 * Normalizes a subscription price to its monthly equivalent cost.
 */
export function normalizeToMonthlyPrice(
  price: number,
  cycle: BillingCycle,
  interval = 1,
): number {
  const safeInterval = Math.max(1, interval);
  switch (cycle) {
    case 'daily':
      return (price * 30.4375) / safeInterval;
    case 'weekly':
      return (price * (52 / 12)) / safeInterval;
    case 'monthly':
      return price / safeInterval;
    case 'yearly':
      return price / (12 * safeInterval);
  }
}

export function normalizeToYearlyPrice(
  price: number,
  cycle: BillingCycle,
  interval = 1,
): number {
  const safeInterval = Math.max(1, interval);
  switch (cycle) {
    case 'daily':
      return (price * 365.25) / safeInterval;
    case 'weekly':
      return (price * 52) / safeInterval;
    case 'monthly':
      return (price * 12) / safeInterval;
    case 'yearly':
      return price / safeInterval;
  }
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function addLocalDays(
  parts: { year: number; month: number; day: number },
  deltaDays: number,
): { year: number; month: number; day: number } {
  const d = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + deltaDays));
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
  };
}

/**
 * Advances a local billing date by `stepCount` billing cycles in `timezone`,
 * gracefully clamping month-end days (e.g. Jan 31 + 1 month -> Feb 28/29).
 */
export function advanceBillingDateUtc(params: {
  anchorUtcMs: number;
  cycle: BillingCycle;
  interval: number;
  timezone: string;
  steps?: number;
}): number {
  const tz = isValidTimeZone(params.timezone) ? params.timezone : 'Asia/Shanghai';
  const base = getLocalParts(params.anchorUtcMs, tz);
  const steps = Math.max(1, params.steps ?? 1);
  const delta = Math.max(1, params.interval) * steps;

  let target: { year: number; month: number; day: number };
  if (params.cycle === 'daily') {
    target = addLocalDays(base, delta);
  } else if (params.cycle === 'weekly') {
    target = addLocalDays(base, delta * 7);
  } else if (params.cycle === 'monthly') {
    const totalMonths = base.year * 12 + (base.month - 1) + delta;
    const year = Math.floor(totalMonths / 12);
    const month = (totalMonths % 12) + 1;
    const day = Math.min(base.day, daysInMonth(year, month));
    target = { year, month, day };
  } else {
    const year = base.year + delta;
    const day = Math.min(base.day, daysInMonth(year, base.month));
    target = { year, month: base.month, day };
  }

  return zonedPartsToUtcMs(
    {
      year: target.year,
      month: target.month,
      day: target.day,
      hour: base.hour,
      minute: base.minute,
      second: 0,
    },
    tz,
  );
}

/**
 * Rolls `billingAt` forward by whole cycles until it is strictly after `afterUtcMs`.
 */
export function computeNextBillingAfter(params: {
  billingAnchorUtcMs: number;
  cycle: BillingCycle;
  interval: number;
  timezone: string;
  afterUtcMs: number;
}): number {
  if (params.billingAnchorUtcMs > params.afterUtcMs) {
    return params.billingAnchorUtcMs;
  }

  // Step forward cleanly while anchoring to original day-of-month
  for (let steps = 1; steps <= 2000; steps++) {
    const candidate = advanceBillingDateUtc({
      anchorUtcMs: params.billingAnchorUtcMs,
      cycle: params.cycle,
      interval: params.interval,
      timezone: params.timezone,
      steps,
    });
    if (candidate > params.afterUtcMs) {
      return candidate;
    }
  }

  return advanceBillingDateUtc({
    anchorUtcMs: params.afterUtcMs,
    cycle: params.cycle,
    interval: params.interval,
    timezone: params.timezone,
    steps: 1,
  });
}

/**
 * Computes the UTC timestamp for the renewal push notification:
 * `(nextBillingDate - notifyDaysBefore days)` at `notifyHour:00` in the user's IANA timezone.
 */
export function computeSubscriptionNotifyAt(params: {
  nextBillingAt: number;
  notifyDaysBefore: number;
  notifyHour: number;
  timezone: string;
}): number {
  const tz = isValidTimeZone(params.timezone) ? params.timezone : 'Asia/Shanghai';
  const billingLocal = getLocalParts(params.nextBillingAt, tz);
  const daysBefore = Math.max(0, Math.min(60, Math.floor(params.notifyDaysBefore)));
  const hour = Math.max(0, Math.min(23, Math.floor(params.notifyHour)));

  const notifyDate = addLocalDays(billingLocal, -daysBefore);
  return zonedPartsToUtcMs(
    {
      year: notifyDate.year,
      month: notifyDate.month,
      day: notifyDate.day,
      hour,
      minute: 0,
      second: 0,
    },
    tz,
  );
}
