import { parseRRule, type RRuleFreq, type WeekdayCode } from '@docat/shared';
import { Repeat } from 'lucide-react';
import { useEffect, useState } from 'react';

interface RRuleBuilderProps {
  value: string | null;
  onChange: (rrule: string | null) => void;
}

const WEEKDAYS: Array<{ code: WeekdayCode; label: string }> = [
  { code: 'MO', label: '一' },
  { code: 'TU', label: '二' },
  { code: 'WE', label: '三' },
  { code: 'TH', label: '四' },
  { code: 'FR', label: '五' },
  { code: 'SA', label: '六' },
  { code: 'SU', label: '日' },
];

type FreqChoice = 'NONE' | RRuleFreq;
type EndChoice = 'NEVER' | 'COUNT' | 'UNTIL';

export function RRuleBuilder({ value, onChange }: RRuleBuilderProps) {
  const [freq, setFreq] = useState<FreqChoice>('NONE');
  const [interval, setInterval] = useState(1);
  const [byDay, setByDay] = useState<WeekdayCode[]>(['MO', 'TU', 'WE', 'TH', 'FR']);
  const [monthMode, setMonthMode] = useState<'same' | 'day' | 'last'>('same');
  const [monthDay, setMonthDay] = useState(1);
  const [endMode, setEndMode] = useState<EndChoice>('NEVER');
  const [count, setCount] = useState(10);
  const [untilDate, setUntilDate] = useState('');

  // Initialize internal UI state from external RRULE string when modal opens
  useEffect(() => {
    if (!value) {
      setFreq('NONE');
      return;
    }
    try {
      const p = parseRRule(value);
      setFreq(p.freq);
      setInterval(p.interval);
      if (p.byDay && p.byDay.length > 0) setByDay(p.byDay);
      if (p.byMonthDay && p.byMonthDay.length > 0) {
        const md = p.byMonthDay[0]!;
        if (md === -1) {
          setMonthMode('last');
        } else {
          setMonthMode('day');
          setMonthDay(Math.max(1, Math.min(31, md)));
        }
      } else {
        setMonthMode('same');
      }
      if (p.count) {
        setEndMode('COUNT');
        setCount(p.count);
      } else if (p.until) {
        setEndMode('UNTIL');
        setUntilDate(new Date(p.until).toISOString().slice(0, 10));
      } else {
        setEndMode('NEVER');
      }
    } catch {
      // Keep current state if malformed
    }
  }, [value]);

  function emit(next: {
    freq: FreqChoice;
    interval: number;
    byDay: WeekdayCode[];
    monthMode: 'same' | 'day' | 'last';
    monthDay: number;
    endMode: EndChoice;
    count: number;
    untilDate: string;
  }) {
    if (next.freq === 'NONE') {
      onChange(null);
      return;
    }
    const parts: string[] = [`FREQ=${next.freq}`];
    if (next.interval > 1) parts.push(`INTERVAL=${next.interval}`);
    if (next.freq === 'WEEKLY' && next.byDay.length > 0) {
      parts.push(`BYDAY=${next.byDay.join(',')}`);
    }
    if (next.freq === 'MONTHLY') {
      if (next.monthMode === 'last') parts.push('BYMONTHDAY=-1');
      else if (next.monthMode === 'day') parts.push(`BYMONTHDAY=${next.monthDay}`);
    }
    if (next.endMode === 'COUNT' && next.count >= 1) {
      parts.push(`COUNT=${next.count}`);
    } else if (next.endMode === 'UNTIL' && next.untilDate) {
      const compact = `${next.untilDate.replace(/-/g, '')}T235959Z`;
      parts.push(`UNTIL=${compact}`);
    }
    onChange(parts.join(';'));
  }

  const stateObj = { freq, interval, byDay, monthMode, monthDay, endMode, count, untilDate };

  function update<K extends keyof typeof stateObj>(patch: Partial<typeof stateObj>) {
    const merged = { ...stateObj, ...patch };
    if (patch.freq !== undefined) setFreq(patch.freq);
    if (patch.interval !== undefined) setInterval(patch.interval);
    if (patch.byDay !== undefined) setByDay(patch.byDay);
    if (patch.monthMode !== undefined) setMonthMode(patch.monthMode);
    if (patch.monthDay !== undefined) setMonthDay(patch.monthDay);
    if (patch.endMode !== undefined) setEndMode(patch.endMode);
    if (patch.count !== undefined) setCount(patch.count);
    if (patch.untilDate !== undefined) setUntilDate(patch.untilDate);
    emit(merged);
  }

  const unitLabel =
    freq === 'DAILY' ? '天' : freq === 'WEEKLY' ? '周' : freq === 'MONTHLY' ? '月' : '年';

  return (
    <div className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50/60 dark:bg-neutral-950/40 p-3.5 space-y-3">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-neutral-700 dark:text-neutral-300 flex items-center gap-1.5">
          <Repeat className="w-3.5 h-3.5 text-purple-500" />
          循环规则配置 (RFC 5545 RRULE)
        </span>
        {value && (
          <code className="text-[10px] px-1.5 py-0.5 rounded bg-purple-100 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300">
            {value}
          </code>
        )}
      </div>

      {/* Frequency Selector */}
      <div className="grid grid-cols-3 sm:grid-cols-5 gap-1">
        {(
          [
            ['NONE', '不重复'],
            ['DAILY', '每天'],
            ['WEEKLY', '每周'],
            ['MONTHLY', '每月'],
            ['YEARLY', '每年'],
          ] as const
        ).map(([code, label]) => (
          <button
            key={code}
            type="button"
            onClick={() => update({ freq: code })}
            className={`py-1.5 rounded-lg text-xs font-medium cursor-pointer transition ${
              freq === code
                ? 'bg-neutral-900 text-white dark:bg-white dark:text-neutral-900'
                : 'bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-700 text-neutral-600 dark:text-neutral-300'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {freq !== 'NONE' && (
        <div className="space-y-3 pt-1">
          {/* Interval */}
          <div className="flex items-center gap-2 text-xs">
            <span className="text-neutral-500">间隔：每</span>
            <input
              type="number"
              min={1}
              max={99}
              value={interval}
              onChange={(e) => update({ interval: Math.max(1, Number(e.target.value) || 1) })}
              className="w-16 rounded-md border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-2 py-1 text-center"
            />
            <span className="text-neutral-500">{unitLabel}重复一次</span>
          </div>

          {/* Weekly Day Picker */}
          {freq === 'WEEKLY' && (
            <div className="space-y-1.5">
              <div className="text-[11px] text-neutral-500">重复星期</div>
              <div className="flex flex-wrap gap-1.5">
                {WEEKDAYS.map((wd) => {
                  const active = byDay.includes(wd.code);
                  return (
                    <button
                      key={wd.code}
                      type="button"
                      onClick={() => {
                        const nextDays = active
                          ? byDay.filter((d) => d !== wd.code)
                          : [...byDay, wd.code];
                        update({ byDay: nextDays.length > 0 ? nextDays : [wd.code] });
                      }}
                      className={`w-8 h-8 rounded-full text-xs font-medium cursor-pointer transition ${
                        active
                          ? 'bg-indigo-600 text-white'
                          : 'bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-700 text-neutral-600 dark:text-neutral-300'
                      }`}
                    >
                      {wd.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Monthly Day Picker */}
          {freq === 'MONTHLY' && (
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <label className="inline-flex items-center gap-1 cursor-pointer">
                <input
                  type="radio"
                  checked={monthMode === 'same'}
                  onChange={() => update({ monthMode: 'same' })}
                />
                按开始日期
              </label>
              <label className="inline-flex items-center gap-1 cursor-pointer">
                <input
                  type="radio"
                  checked={monthMode === 'day'}
                  onChange={() => update({ monthMode: 'day' })}
                />
                每月第
                <input
                  type="number"
                  min={1}
                  max={31}
                  value={monthDay}
                  disabled={monthMode !== 'day'}
                  onChange={(e) =>
                    update({
                      monthMode: 'day',
                      monthDay: Math.max(1, Math.min(31, Number(e.target.value) || 1)),
                    })
                  }
                  className="w-12 rounded border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-1.5 py-0.5 text-center disabled:opacity-40"
                />
                日
              </label>
              <label className="inline-flex items-center gap-1 cursor-pointer">
                <input
                  type="radio"
                  checked={monthMode === 'last'}
                  onChange={() => update({ monthMode: 'last' })}
                />
                每月最后一天
              </label>
            </div>
          )}

          {/* End Condition */}
          <div className="flex flex-wrap items-center gap-2 text-xs pt-1 border-t border-neutral-200/70 dark:border-neutral-800">
            <span className="text-neutral-500">结束条件：</span>
            <select
              value={endMode}
              onChange={(e) => update({ endMode: e.target.value as EndChoice })}
              className="rounded-md border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-2 py-1"
            >
              <option value="NEVER">永不结束</option>
              <option value="COUNT">重复指定次数</option>
              <option value="UNTIL">指定截止日期</option>
            </select>
            {endMode === 'COUNT' && (
              <div className="inline-flex items-center gap-1">
                <input
                  type="number"
                  min={1}
                  max={999}
                  value={count}
                  onChange={(e) => update({ count: Math.max(1, Number(e.target.value) || 1) })}
                  className="w-16 rounded-md border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-2 py-1 text-center"
                />
                <span>次</span>
              </div>
            )}
            {endMode === 'UNTIL' && (
              <input
                type="date"
                value={untilDate}
                onChange={(e) => update({ untilDate: e.target.value })}
                className="rounded-md border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-2 py-1"
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
}
