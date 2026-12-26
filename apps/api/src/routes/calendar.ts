import { createDb, reminders, subscriptions, users } from '@docat/db';
import { CURRENCY_SYMBOLS, getLocalParts } from '@docat/shared';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { Hono } from 'hono';
import type { AppEnv } from '../env.js';

function formatIcsDateOnly(ms: number, timezone: string): { start: string; end: string } {
  const parts = getLocalParts(ms, timezone);
  const pad = (n: number) => String(n).padStart(2, '0');
  const start = `${parts.year}${pad(parts.month)}${pad(parts.day)}`;
  const nextDay = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + 1));
  const end = `${nextDay.getUTCFullYear()}${pad(nextDay.getUTCMonth() + 1)}${pad(nextDay.getUTCDate())}`;
  return { start, end };
}

function billingCycleToIcsFreq(cycle: string): string {
  switch (cycle) {
    case 'daily':
      return 'DAILY';
    case 'weekly':
      return 'WEEKLY';
    case 'yearly':
      return 'YEARLY';
    default:
      return 'MONTHLY';
  }
}

function escapeIcsText(input: string): string {
  return input
    .replace(/\\/g, '\\\\')
    .replace(/\r\n/g, '\\n')
    .replace(/\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

function formatUtcIcsDate(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`
  );
}

/**
 * RFC 5545 line folding at 75 octets (CRLF + single space continuation).
 */
function foldIcsLine(line: string): string {
  if (line.length <= 74) return line;
  const chunks: string[] = [];
  let idx = 0;
  chunks.push(line.slice(0, 74));
  idx = 74;
  while (idx < line.length) {
    chunks.push(` ${line.slice(idx, idx + 73)}`);
    idx += 73;
  }
  return chunks.join('\r\n');
}

export const calendarRoutes = new Hono<AppEnv>();

/**
 * Token-authenticated iCalendar (.ics) subscription feed.
 * Compatible with Apple Calendar, Google Calendar, Outlook, and Fantastical.
 */
calendarRoutes.get('/:tokenFile', async (c) => {
  const rawParam = c.req.param('tokenFile');
  const token = rawParam.endsWith('.ics') ? rawParam.slice(0, -4) : rawParam;
  if (!token || token.length < 16) {
    return c.text('Not Found', 404);
  }

  const db = createDb(c.env.DB);
  const user = await db.query.users.findFirst({
    where: eq(users.calendarFeedToken, token),
  });
  if (!user) {
    return c.text('Not Found', 404);
  }

  const includeSubs = c.req.query('includeSubscriptions') !== '0';

  const [rows, subRows] = await Promise.all([
    db
      .select()
      .from(reminders)
      .where(and(eq(reminders.userId, user.id), isNull(reminders.deletedAt)))
      .orderBy(asc(reminders.startAt)),
    includeSubs
      ? db
          .select()
          .from(subscriptions)
          .where(
            and(
              eq(subscriptions.userId, user.id),
              eq(subscriptions.status, 'active'),
              isNull(subscriptions.deletedAt),
            ),
          )
          .orderBy(asc(subscriptions.nextBillingAt))
      : Promise.resolve([]),
  ]);

  const appBase = (c.env.APP_BASE_URL || 'https://docat.app').replace(/\/$/, '');
  const nowStamp = formatUtcIcsDate(Date.now());

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Docat//Reminders Calendar//ZH',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(`${user.displayName} 的 Docat 日程`)}`,
    `X-WR-TIMEZONE:${user.timezone || 'Asia/Shanghai'}`,
    'REFRESH-INTERVAL;VALUE=DURATION:PT15M',
    'X-PUBLISHED-TTL:PT15M',
  ];

  for (const r of rows) {
    const startMs = r.startAt;
    const endMs = startMs + 30 * 60_000; // 30-min default event block
    const status = r.status === 'completed' ? 'CANCELLED' : 'CONFIRMED';

    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${r.id}@docat.app`);
    lines.push(`DTSTAMP:${nowStamp}`);
    lines.push(`DTSTART:${formatUtcIcsDate(startMs)}`);
    lines.push(`DTEND:${formatUtcIcsDate(endMs)}`);
    lines.push(`SUMMARY:${escapeIcsText(r.title)}`);

    if (r.description) {
      lines.push(`DESCRIPTION:${escapeIcsText(r.description)}`);
    }
    if (r.rrule) {
      lines.push(`RRULE:${r.rrule.replace(/^RRULE:/i, '')}`);
    }
    if (r.documentId) {
      const anchor = r.blockAnchor ? `#${encodeURIComponent(r.blockAnchor)}` : '';
      lines.push(`URL:${appBase}/docs/${r.documentId}${anchor}`);
    }
    lines.push(`STATUS:${status}`);
    lines.push(`PRIORITY:${r.priority === 'high' ? 1 : r.priority === 'low' ? 9 : 5}`);
    lines.push(`LAST-MODIFIED:${formatUtcIcsDate(r.updatedAt)}`);

    if (r.advanceMinutes > 0) {
      lines.push('BEGIN:VALARM');
      lines.push('ACTION:DISPLAY');
      lines.push(`DESCRIPTION:${escapeIcsText(r.title)}`);
      lines.push(`TRIGGER:-PT${r.advanceMinutes}M`);
      lines.push('END:VALARM');
    }

    lines.push('END:VEVENT');
  }

  for (const sub of subRows) {
    const price = (sub.priceCents / 100).toFixed(2);
    const sym = CURRENCY_SYMBOLS[sub.currency] ?? `${sub.currency} `;
    const { start, end } = formatIcsDateOnly(sub.nextBillingAt, sub.timezone || user.timezone);
    const summary = `${sub.icon || '💳'} 订阅续费：${sub.name} (${sym}${price})`;
    const descParts = [
      `分类：${sub.category}`,
      `金额：${sym}${price} ${sub.currency}`,
      sub.paymentMethod ? `支付方式：${sub.paymentMethod}` : '',
      sub.autoRenew ? '自动续费：已开启' : '自动续费：需手动续费',
      sub.notes ? `备注：${sub.notes}` : '',
    ].filter(Boolean);

    lines.push('BEGIN:VEVENT');
    lines.push(`UID:sub-${sub.id}@docat.app`);
    lines.push(`DTSTAMP:${nowStamp}`);
    lines.push(`DTSTART;VALUE=DATE:${start}`);
    lines.push(`DTEND;VALUE=DATE:${end}`);
    lines.push(`SUMMARY:${escapeIcsText(summary)}`);
    lines.push(`DESCRIPTION:${escapeIcsText(descParts.join('\n'))}`);
    if (sub.autoRenew) {
      lines.push(
        `RRULE:FREQ=${billingCycleToIcsFreq(sub.billingCycle)};INTERVAL=${Math.max(1, sub.billingInterval)}`,
      );
    }
    if (sub.url) {
      lines.push(`URL:${sub.url}`);
    } else if (sub.documentId) {
      lines.push(`URL:${appBase}/docs/${sub.documentId}`);
    }
    lines.push('STATUS:CONFIRMED');
    lines.push(`LAST-MODIFIED:${formatUtcIcsDate(sub.updatedAt)}`);
    if (sub.notifyEnabled && sub.notifyDaysBefore > 0) {
      lines.push('BEGIN:VALARM');
      lines.push('ACTION:DISPLAY');
      lines.push(`DESCRIPTION:${escapeIcsText(summary)}`);
      lines.push(`TRIGGER:-P${sub.notifyDaysBefore}D`);
      lines.push('END:VALARM');
    }
    lines.push('END:VEVENT');
  }

  lines.push('END:VCALENDAR');

  const body = `${lines.map(foldIcsLine).join('\r\n')}\r\n`;
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': 'inline; filename="docat-reminders.ics"',
      'Cache-Control': 'private, max-age=300',
    },
  });
});
