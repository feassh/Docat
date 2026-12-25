import { describe, expect, it } from 'vitest';
import {
  advanceBillingDateUtc,
  computeNextTriggerAt,
  computeSubscriptionNotifyAt,
  convertCurrency,
  crc32,
  createZipArchive,
  generateId,
  generateKeyBetween,
  isWithinQuietHours,
  nextQuietHoursEndUtc,
  normalizeToMonthlyPrice,
  parseRRule,
} from '../src/index.js';

describe('@docat/shared', () => {
  it('generates monotonic RFC 9562 UUIDv7 IDs', () => {
    const ids = Array.from({ length: 20 }, () => generateId());
    for (const id of ids) {
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    }
    const sorted = [...ids].sort();
    expect(ids).toEqual(sorted);
  });

  it('maintains strict ASCII ordering under Fractional Indexing', () => {
    const k1 = generateKeyBetween(null, null);
    const k2 = generateKeyBetween(k1, null);
    const k0 = generateKeyBetween(null, k1);
    expect(k0 < k1).toBe(true);
    expect(k1 < k2).toBe(true);

    // Tight repeated midpoints between two keys
    let left = k0;
    const right = k1;
    for (let i = 0; i < 40; i++) {
      const mid = generateKeyBetween(left, right);
      expect(left < mid).toBe(true);
      expect(mid < right).toBe(true);
      left = mid;
    }
  });

  it('parses RRULE and computes timezone-aware occurrences', () => {
    const parsed = parseRRule('FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,WE,FR');
    expect(parsed.freq).toBe('WEEKLY');
    expect(parsed.byDay).toEqual(['MO', 'WE', 'FR']);

    // 2026-01-05 09:00 Asia/Shanghai (Monday) = 2026-01-05T01:00:00Z
    const startAt = Date.UTC(2026, 0, 5, 1, 0, 0);
    const nextAfterMon = computeNextTriggerAt({
      startAt,
      timezone: 'Asia/Shanghai',
      rrule: 'FREQ=WEEKLY;BYDAY=MO,WE,FR',
      advanceMinutes: 15,
      afterUtcMs: startAt,
    });
    // Wednesday 2026-01-07 09:00 Asia/Shanghai minus 15m = 2026-01-07T00:45:00Z
    expect(nextAfterMon).toBe(Date.UTC(2026, 0, 7, 0, 45, 0));

    // Monthly last day handles February properly (2026-02-28)
    const janLast = Date.UTC(2026, 0, 31, 2, 0, 0); // 10:00 Shanghai
    const febLast = computeNextTriggerAt({
      startAt: janLast,
      timezone: 'Asia/Shanghai',
      rrule: 'FREQ=MONTHLY;BYMONTHDAY=-1',
      afterUtcMs: janLast,
    });
    expect(febLast).toBe(Date.UTC(2026, 1, 28, 2, 0, 0));

    // Regression: non-zero milliseconds on startAt must still emit the first occurrence
    const withMs = Date.UTC(2026, 5, 1, 10, 0, 0) + 456;
    const firstOcc = computeNextTriggerAt({
      startAt: withMs,
      timezone: 'Asia/Shanghai',
      rrule: 'FREQ=DAILY;INTERVAL=1',
      afterUtcMs: withMs - 60_000,
      inclusive: true,
    });
    expect(firstOcc).toBe(Date.UTC(2026, 5, 1, 10, 0, 0));
  });

  it('evaluates overnight quiet hours accurately', () => {
    const qh = { enabled: true, start: '23:00', end: '08:00', behavior: 'defer' as const };
    // 2026-01-10 23:30 Asia/Shanghai = 2026-01-10T15:30:00Z
    const lateNight = Date.UTC(2026, 0, 10, 15, 30, 0);
    // 2026-01-10 14:00 Asia/Shanghai = 2026-01-10T06:00:00Z
    const afternoon = Date.UTC(2026, 0, 10, 6, 0, 0);

    expect(isWithinQuietHours(lateNight, 'Asia/Shanghai', qh)).toBe(true);
    expect(isWithinQuietHours(afternoon, 'Asia/Shanghai', qh)).toBe(false);

    // Quiet hours end should be 2026-01-11 08:00 Asia/Shanghai = 2026-01-11T00:00:00Z
    const endUtc = nextQuietHoursEndUtc(lateNight, 'Asia/Shanghai', qh);
    expect(endUtc).toBe(Date.UTC(2026, 0, 11, 0, 0, 0));
  });

  it('builds standards-compliant UTF-8 ZIP archives with valid CRC-32', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);

    const zip = createZipArchive([
      { path: '中文目录/笔记.md', data: '# Hello Docat\n内容测试' },
      { path: 'assets/sample.bin', data: new Uint8Array([1, 2, 3, 4]) },
    ]);

    const dv = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    // Local File Header magic PK\x03\x04
    expect(dv.getUint32(0, true)).toBe(0x04034b50);
    // UTF-8 flag bit 11 (0x0800)
    expect(dv.getUint16(6, true) & 0x0800).toBe(0x0800);
    // End of Central Directory magic PK\x05\x06 at tail
    expect(dv.getUint32(zip.byteLength - 22, true)).toBe(0x06054b50);
    expect(dv.getUint16(zip.byteLength - 12, true)).toBe(2); // 2 entries
  });

  it('calculates subscription billing cycles, month-end clamping, FX conversion, and renewal notify timestamps', () => {
    expect(normalizeToMonthlyPrice(120, 'yearly', 1)).toBeCloseTo(10, 5);
    expect(normalizeToMonthlyPrice(90, 'monthly', 3)).toBeCloseTo(30, 5);
    expect(convertCurrency(10, 'USD', 'CNY')).toBeCloseTo(72, 2);

    // Jan 31 + 1 month in Asia/Shanghai -> Feb 28 (non-leap year 2026)
    const jan31Noon = Date.UTC(2026, 0, 31, 4, 0, 0); // 12:00 Shanghai
    const feb28Noon = advanceBillingDateUtc({
      anchorUtcMs: jan31Noon,
      cycle: 'monthly',
      interval: 1,
      timezone: 'Asia/Shanghai',
    });
    expect(feb28Noon).toBe(Date.UTC(2026, 1, 28, 4, 0, 0));

    // 3 days before Feb 28 at 09:00 Asia/Shanghai = Feb 25 01:00 UTC
    const notifyUtc = computeSubscriptionNotifyAt({
      nextBillingAt: feb28Noon,
      notifyDaysBefore: 3,
      notifyHour: 9,
      timezone: 'Asia/Shanghai',
    });
    expect(notifyUtc).toBe(Date.UTC(2026, 1, 25, 1, 0, 0));
  });
});
