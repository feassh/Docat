/**
 * Timezone-aware RFC 5545 RRULE subset & Quiet Hours calculator.
 * Uses native Intl.DateTimeFormat (zero Node dependencies, safe in Cloudflare Workers & browsers).
 */

export type RRuleFreq = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
export type WeekdayCode = 'SU' | 'MO' | 'TU' | 'WE' | 'TH' | 'FR' | 'SA';

export interface ParsedRRule {
  freq: RRuleFreq;
  interval: number;
  byDay?: WeekdayCode[];
  byMonthDay?: number[];
  until?: number; // UTC ms
  count?: number;
}

export interface QuietHoursConfig {
  enabled: boolean;
  start: string; // "HH:MM"
  end: string;   // "HH:MM"
  behavior: 'defer' | 'mute';
}

const WEEKDAY_CODES: readonly WeekdayCode[] = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const VALID_FREQS = new Set<RRuleFreq>(['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']);

export function parseRRule(raw: string): ParsedRRule {
  const cleaned = raw.trim().replace(/^RRULE:/i, '');
  if (!cleaned) {
    throw new Error('Empty RRULE');
  }

  const parts = cleaned.split(';').filter(Boolean);
  const map = new Map<string, string>();
  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) throw new Error(`Invalid RRULE segment: ${part}`);
    const key = part.slice(0, eqIdx).trim().toUpperCase();
    const val = part.slice(eqIdx + 1).trim().toUpperCase();
    map.set(key, val);
  }

  const freq = map.get('FREQ') as RRuleFreq | undefined;
  if (!freq || !VALID_FREQS.has(freq)) {
    throw new Error(`Unsupported or missing FREQ in RRULE: ${raw}`);
  }

  const intervalRaw = map.get('INTERVAL');
  const interval = intervalRaw ? Number.parseInt(intervalRaw, 10) : 1;
  if (!Number.isFinite(interval) || interval < 1 || interval > 365) {
    throw new Error(`Invalid INTERVAL in RRULE: ${intervalRaw}`);
  }

  const rule: ParsedRRule = { freq, interval };

  const byDayRaw = map.get('BYDAY');
  if (byDayRaw) {
    const days = byDayRaw.split(',').map((d) => d.trim() as WeekdayCode);
    for (const d of days) {
      if (!WEEKDAY_CODES.includes(d)) {
        throw new Error(`Invalid BYDAY code: ${d}`);
      }
    }
    rule.byDay = days;
  }

  const byMonthDayRaw = map.get('BYMONTHDAY');
  if (byMonthDayRaw) {
    const nums = byMonthDayRaw.split(',').map((n) => Number.parseInt(n.trim(), 10));
    for (const n of nums) {
      if (!Number.isFinite(n) || n === 0 || n < -31 || n > 31) {
        throw new Error(`Invalid BYMONTHDAY value: ${n}`);
      }
    }
    rule.byMonthDay = nums;
  }

  const untilRaw = map.get('UNTIL');
  if (untilRaw) {
    // Support YYYYMMDDTHHMMSSZ or ISO string
    const compact = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(untilRaw);
    const parsed = compact
      ? Date.UTC(
          Number(compact[1]),
          Number(compact[2]) - 1,
          Number(compact[3]),
          Number(compact[4]),
          Number(compact[5]),
          Number(compact[6]),
        )
      : Date.parse(untilRaw);
    if (!Number.isFinite(parsed)) {
      throw new Error(`Invalid UNTIL date: ${untilRaw}`);
    }
    rule.until = parsed;
  }

  const countRaw = map.get('COUNT');
  if (countRaw) {
    const count = Number.parseInt(countRaw, 10);
    if (!Number.isFinite(count) || count < 1) {
      throw new Error(`Invalid COUNT value: ${countRaw}`);
    }
    rule.count = count;
  }

  return rule;
}

interface LocalDateParts {
  year: number;
  month: number; // 1-12
  day: number;   // 1-31
  hour: number;  // 0-23
  minute: number;
  second: number;
  weekday: number; // 0=SU..6=SA
}

const dtfCache = new Map<string, Intl.DateTimeFormat>();

function getFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = dtfCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      weekday: 'short',
      hourCycle: 'h23',
    });
    dtfCache.set(timeZone, fmt);
  }
  return fmt;
}

const SHORT_WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

export function isValidTimeZone(tz: string): boolean {
  try {
    getFormatter(tz);
    return true;
  } catch {
    return false;
  }
}

export function getLocalParts(utcMs: number, timeZone: string): LocalDateParts {
  const parts = getFormatter(timeZone).formatToParts(new Date(utcMs));
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  const hour = Number(map.hour) === 24 ? 0 : Number(map.hour);
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour,
    minute: Number(map.minute),
    second: Number(map.second),
    weekday: SHORT_WEEKDAY_MAP[map.weekday ?? 'Sun'] ?? 0,
  };
}

/**
 * Converts a local wall-clock date/time in `timeZone` back to UTC milliseconds.
 * Performs two-pass offset convergence to handle DST transitions cleanly.
 */
export function zonedPartsToUtcMs(
  parts: Pick<LocalDateParts, 'year' | 'month' | 'day' | 'hour' | 'minute' | 'second'>,
  timeZone: string,
): number {
  const guessUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );

  const offsetAt = (ms: number): number => {
    const lp = getLocalParts(ms, timeZone);
    const asUtc = Date.UTC(lp.year, lp.month - 1, lp.day, lp.hour, lp.minute, lp.second);
    return asUtc - ms;
  };

  const off1 = offsetAt(guessUtc);
  const candidate = guessUtc - off1;
  const off2 = offsetAt(candidate);
  return guessUtc - off2;
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function addLocalDays(
  parts: Pick<LocalDateParts, 'year' | 'month' | 'day'>,
  deltaDays: number,
): { year: number; month: number; day: number; weekday: number } {
  const d = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + deltaDays));
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    weekday: d.getUTCDay(),
  };
}

/**
 * Computes the next trigger timestamp (UTC ms, already accounting for `advanceMinutes`)
 * strictly after `afterUtcMs` (or >= `afterUtcMs` when `inclusive` is true).
 * Returns `null` if no further occurrence exists.
 */
export function computeNextTriggerAt(params: {
  startAt: number;
  timezone: string;
  rrule?: string | null;
  advanceMinutes?: number;
  afterUtcMs: number;
  inclusive?: boolean;
}): number | null {
  const advanceMs = Math.max(0, params.advanceMinutes ?? 0) * 60_000;
  const tz = isValidTimeZone(params.timezone) ? params.timezone : 'UTC';
  const compare = (triggerMs: number) =>
    params.inclusive ? triggerMs >= params.afterUtcMs : triggerMs > params.afterUtcMs;

  // One-time reminder
  if (!params.rrule) {
    const triggerMs = params.startAt - advanceMs;
    return compare(triggerMs) ? triggerMs : null;
  }

  const rule = parseRRule(params.rrule);
  const startFloorSec = Math.floor(params.startAt / 1000) * 1000;
  const base = getLocalParts(startFloorSec, tz);
  const targetMinOccurrence = params.afterUtcMs + advanceMs;

  let producedCount = 0;
  const MAX_ITERATIONS = 5000;

  const checkCandidate = (occUtc: number): number | 'stop' | null => {
    if (occUtc < startFloorSec) return null;
    if (rule.until !== undefined && occUtc > rule.until) return 'stop';
    producedCount++;
    if (rule.count !== undefined && producedCount > rule.count) return 'stop';
    const triggerMs = occUtc - advanceMs;
    if (compare(triggerMs)) return triggerMs;
    return null;
  };

  if (rule.freq === 'DAILY') {
    // Fast-forward day offset for large gaps if no COUNT constraint
    let step = 0;
    if (!rule.count && targetMinOccurrence > params.startAt) {
      const approxDays = Math.floor((targetMinOccurrence - params.startAt) / 86_400_000);
      step = Math.max(0, Math.floor(approxDays / rule.interval) - 2);
    }
    for (let iter = 0; iter < MAX_ITERATIONS; iter++, step++) {
      const d = addLocalDays(base, step * rule.interval);
      const occUtc = zonedPartsToUtcMs(
        { year: d.year, month: d.month, day: d.day, hour: base.hour, minute: base.minute, second: base.second },
        tz,
      );
      const res = checkCandidate(occUtc);
      if (res === 'stop') return null;
      if (res !== null) return res;
    }
    return null;
  }

  if (rule.freq === 'WEEKLY') {
    const allowedDays = new Set<number>(
      rule.byDay && rule.byDay.length > 0
        ? rule.byDay.map((code) => WEEKDAY_CODES.indexOf(code))
        : [base.weekday],
    );

    // Anchor Sunday of startAt's week
    const weekStart = addLocalDays(base, -base.weekday);
    let weekStep = 0;
    if (!rule.count && targetMinOccurrence > params.startAt) {
      const approxWeeks = Math.floor((targetMinOccurrence - params.startAt) / (7 * 86_400_000));
      weekStep = Math.max(0, Math.floor(approxWeeks / rule.interval) - 2);
    }

    for (let iter = 0; iter < MAX_ITERATIONS; iter++, weekStep++) {
      for (let dow = 0; dow < 7; dow++) {
        if (!allowedDays.has(dow)) continue;
        const d = addLocalDays(weekStart, weekStep * rule.interval * 7 + dow);
        const occUtc = zonedPartsToUtcMs(
          { year: d.year, month: d.month, day: d.day, hour: base.hour, minute: base.minute, second: base.second },
          tz,
        );
        const res = checkCandidate(occUtc);
        if (res === 'stop') return null;
        if (res !== null) return res;
      }
    }
    return null;
  }

  if (rule.freq === 'MONTHLY') {
    const rawDays = rule.byMonthDay && rule.byMonthDay.length > 0 ? rule.byMonthDay : [base.day];
    let monthStep = 0;
    if (!rule.count && targetMinOccurrence > params.startAt) {
      const approxMonths = Math.floor((targetMinOccurrence - params.startAt) / (30.4 * 86_400_000));
      monthStep = Math.max(0, Math.floor(approxMonths / rule.interval) - 2);
    }

    for (let iter = 0; iter < MAX_ITERATIONS; iter++, monthStep++) {
      const totalMonths = (base.year * 12 + (base.month - 1)) + monthStep * rule.interval;
      const year = Math.floor(totalMonths / 12);
      const month = (totalMonths % 12) + 1;
      const dim = daysInMonth(year, month);

      const resolvedDays = Array.from(
        new Set(
          rawDays
            .map((md) => (md < 0 ? Math.max(1, dim + md + 1) : Math.min(dim, md)))
            .filter((d) => d >= 1 && d <= dim),
        ),
      ).sort((a, b) => a - b);

      for (const day of resolvedDays) {
        const occUtc = zonedPartsToUtcMs(
          { year, month, day, hour: base.hour, minute: base.minute, second: base.second },
          tz,
        );
        const res = checkCandidate(occUtc);
        if (res === 'stop') return null;
        if (res !== null) return res;
      }
    }
    return null;
  }

  // YEARLY
  let yearStep = 0;
  if (!rule.count && targetMinOccurrence > params.startAt) {
    const approxYears = Math.floor((targetMinOccurrence - params.startAt) / (365.25 * 86_400_000));
    yearStep = Math.max(0, Math.floor(approxYears / rule.interval) - 1);
  }
  for (let iter = 0; iter < MAX_ITERATIONS; iter++, yearStep++) {
    const year = base.year + yearStep * rule.interval;
    const dim = daysInMonth(year, base.month);
    const day = Math.min(base.day, dim);
    const occUtc = zonedPartsToUtcMs(
      { year, month: base.month, day, hour: base.hour, minute: base.minute, second: base.second },
      tz,
    );
    const res = checkCandidate(occUtc);
    if (res === 'stop') return null;
    if (res !== null) return res;
  }
  return null;
}

function parseHHMM(hhmm: string): number {
  const [h, m] = hhmm.split(':').map((x) => Number.parseInt(x, 10));
  return (h ?? 0) * 60 + (m ?? 0);
}

export function isWithinQuietHours(
  utcMs: number,
  timezone: string,
  quietHours?: QuietHoursConfig | null,
): boolean {
  if (!quietHours || !quietHours.enabled) return false;
  const tz = isValidTimeZone(timezone) ? timezone : 'UTC';
  const lp = getLocalParts(utcMs, tz);
  const currentMin = lp.hour * 60 + lp.minute;
  const startMin = parseHHMM(quietHours.start);
  const endMin = parseHHMM(quietHours.end);

  if (startMin === endMin) return false;
  if (startMin < endMin) {
    return currentMin >= startMin && currentMin < endMin;
  }
  // Overnight quiet hours (e.g., 23:00 - 08:00)
  return currentMin >= startMin || currentMin < endMin;
}

export function nextQuietHoursEndUtc(
  utcMs: number,
  timezone: string,
  quietHours: QuietHoursConfig,
): number {
  const tz = isValidTimeZone(timezone) ? timezone : 'UTC';
  const lp = getLocalParts(utcMs, tz);
  const currentMin = lp.hour * 60 + lp.minute;
  const endMin = parseHHMM(quietHours.end);
  const endHour = Math.floor(endMin / 60);
  const endMinute = endMin % 60;

  const dayDelta = currentMin < endMin ? 0 : 1;
  const targetDay = addLocalDays(lp, dayDelta);
  return zonedPartsToUtcMs(
    { year: targetDay.year, month: targetDay.month, day: targetDay.day, hour: endHour, minute: endMinute, second: 0 },
    tz,
  );
}
