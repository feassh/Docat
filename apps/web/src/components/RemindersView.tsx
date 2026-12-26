import type {
  ChannelSummary,
  DeliveryLogItem,
  DocumentTodoItem,
  DocumentTreeNode,
  ReminderItem,
  SubscriptionItem,
  UserProfile,
} from '@docat/shared';
import {
  Bell,
  BellPlus,
  Calendar,
  CalendarDays,
  Check,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  FileText,
  History,
  List,
  Pencil,
  Play,
  Plus,
  Repeat,
  SquareCheckBig,
  StopCircle,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { api, ApiClientError } from '../lib/api';
import { RRuleBuilder } from './RRuleBuilder';

interface RemindersViewProps {
  user: UserProfile;
  docs: DocumentTreeNode[];
  channels: ChannelSummary[];
  onOpenDoc: (docId: string) => void;
  onOpenChannelSettings?: () => void;
}

type ViewMode = 'list' | 'calendar' | 'todos';
type ListFilter = 'all' | 'today' | 'overdue' | 'active' | 'snoozed' | 'completed';

function toDatetimeLocalValue(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function localDateKey(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function RemindersView({
  user,
  docs,
  channels,
  onOpenDoc,
  onOpenChannelSettings,
}: RemindersViewProps) {
  const [viewMode, setViewMode] = useState<ViewMode>('list');
  const [statusFilter, setStatusFilter] = useState<ListFilter>('all');
  const [items, setItems] = useState<ReminderItem[]>([]);
  const [subscriptions, setSubscriptions] = useState<SubscriptionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);

  // Calendar State
  const [calMonth, setCalMonth] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });
  const [selectedDayKey, setSelectedDayKey] = useState<string>(() => localDateKey(Date.now()));

  // Document Todos Aggregator State
  const [todoFilter, setTodoFilter] = useState<'open' | 'all' | 'done'>('open');
  const [todos, setTodos] = useState<DocumentTodoItem[]>([]);
  const [todoCounts, setTodoCounts] = useState({ openCount: 0, doneCount: 0 });
  const [todosLoading, setTodosLoading] = useState(false);

  // Create / Edit Form State
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [datetime, setDatetime] = useState(() => toDatetimeLocalValue(Date.now() + 30 * 60_000));
  const [rrule, setRrule] = useState<string | null>(null);
  const [priority, setPriority] = useState<'low' | 'normal' | 'high'>('normal');
  const [advanceMinutes, setAdvanceMinutes] = useState(0);
  const [documentId, setDocumentId] = useState('');
  const [selectedChannels, setSelectedChannels] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Delivery Logs Drawer
  const [logsForId, setLogsForId] = useState<string | null>(null);
  const [logs, setLogs] = useState<DeliveryLogItem[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [icsCopied, setIcsCopied] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const apiStatus =
        statusFilter === 'today' || statusFilter === 'overdue' ? 'all' : statusFilter;
      const [remRes, subRes] = await Promise.all([
        api.getReminders({ status: viewMode === 'calendar' ? 'all' : apiStatus }),
        viewMode === 'calendar'
          ? api.getSubscriptions({ status: 'active' })
          : Promise.resolve(null),
      ]);
      setItems(remRes.items);
      if (subRes) setSubscriptions(subRes.items);
    } finally {
      setLoading(false);
    }
  }, [statusFilter, viewMode]);

  const loadTodos = useCallback(async () => {
    setTodosLoading(true);
    try {
      const res = await api.getDocumentTodos(todoFilter);
      setTodos(res.items);
      setTodoCounts({ openCount: res.openCount, doneCount: res.doneCount });
    } finally {
      setTodosLoading(false);
    }
  }, [todoFilter]);

  useEffect(() => {
    if (viewMode === 'todos') {
      void loadTodos();
    } else {
      void load();
    }
  }, [viewMode, load, loadTodos]);

  const displayedListItems = useMemo(() => {
    const now = Date.now();
    const todayKey = localDateKey(now);
    if (statusFilter === 'today') {
      return items.filter((item) => {
        if (item.status === 'completed') return false;
        const ts = item.nextTriggerAt ?? item.startAt;
        return localDateKey(ts) === todayKey;
      });
    }
    if (statusFilter === 'overdue') {
      return items.filter((item) => {
        if (item.status === 'completed' || item.status === 'paused') return false;
        const ts = item.nextTriggerAt ?? item.startAt;
        return ts < now;
      });
    }
    return items;
  }, [items, statusFilter]);

  // Calendar grid (Monday-first, 6 weeks = 42 cells)
  const calendarDays = useMemo(() => {
    const year = calMonth.getFullYear();
    const month = calMonth.getMonth();
    const firstDay = new Date(year, month, 1);
    const startOffset = (firstDay.getDay() + 6) % 7; // Mon = 0 .. Sun = 6
    const startDate = new Date(year, month, 1 - startOffset);
    return Array.from({ length: 42 }, (_, idx) => {
      const d = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate() + idx);
      return {
        date: d,
        key: localDateKey(d.getTime()),
        inMonth: d.getMonth() === month,
        isToday: localDateKey(d.getTime()) === localDateKey(Date.now()),
      };
    });
  }, [calMonth]);

  const eventsByDay = useMemo(() => {
    const map = new Map<
      string,
      Array<{
        kind: 'reminder' | 'subscription';
        id: string;
        title: string;
        timeLabel: string;
        status: string;
        reminder?: ReminderItem;
        sub?: SubscriptionItem;
      }>
    >();
    const pushEvent = (key: string, ev: NonNullable<ReturnType<typeof map.get>>[number]) => {
      const arr = map.get(key) ?? [];
      arr.push(ev);
      map.set(key, arr);
    };
    for (const r of items) {
      const ts = r.nextTriggerAt ?? r.startAt;
      const d = new Date(ts);
      const pad = (n: number) => String(n).padStart(2, '0');
      pushEvent(localDateKey(ts), {
        kind: 'reminder',
        id: r.id,
        title: r.title,
        timeLabel: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
        status: r.status,
        reminder: r,
      });
    }
    for (const s of subscriptions) {
      if (s.status !== 'active') continue;
      pushEvent(localDateKey(s.nextBillingAt), {
        kind: 'subscription',
        id: s.id,
        title: `${s.icon || '💳'} ${s.name} 续费`,
        timeLabel: `${s.currency} ${s.price}`,
        status: s.status,
        sub: s,
      });
    }
    return map;
  }, [items, subscriptions]);

  function openCreateModal(prefill?: { title?: string; documentId?: string; dateKey?: string }) {
    setEditingId(null);
    setTitle(prefill?.title ?? '');
    setDescription('');
    if (prefill?.dateKey) {
      setDatetime(`${prefill.dateKey}T09:00`);
    } else {
      setDatetime(toDatetimeLocalValue(Date.now() + 30 * 60_000));
    }
    setRrule(null);
    setPriority('normal');
    setAdvanceMinutes(0);
    setDocumentId(prefill?.documentId ?? '');
    setSelectedChannels(channels.filter((c) => c.isEnabled && c.isDefault).map((c) => c.id));
    setFormError(null);
    setModalOpen(true);
  }

  function openEditModal(item: ReminderItem) {
    setEditingId(item.id);
    setTitle(item.title);
    setDescription(item.description ?? '');
    setDatetime(toDatetimeLocalValue(item.startAt));
    setRrule(item.rrule);
    setPriority(item.priority);
    setAdvanceMinutes(item.advanceMinutes);
    setDocumentId(item.documentId ?? '');
    setSelectedChannels(item.channelIds);
    setFormError(null);
    setModalOpen(true);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setFormError(null);
    try {
      const payload = {
        title: title.trim(),
        description: description.trim() || null,
        startAt: new Date(datetime).getTime(),
        timezone: user.timezone,
        rrule,
        priority,
        advanceMinutes,
        documentId: documentId || null,
        channelIds: selectedChannels,
      };
      if (editingId) {
        await api.updateReminder(editingId, payload);
      } else {
        await api.createReminder(payload);
      }
      setModalOpen(false);
      setToast(editingId ? '提醒已更新' : '已创建日程提醒');
      setTimeout(() => setToast(null), 2200);
      await load();
    } catch (err) {
      setFormError(err instanceof ApiClientError ? err.message : '保存提醒失败');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleComplete(item: ReminderItem, mode?: 'occurrence' | 'series') {
    if (mode === 'series' && !confirm(`确定彻底结束循环提醒「${item.title}」吗？后续周期将不再触发。`)) {
      return;
    }
    const updated = await api.completeReminder(item.id, mode);
    if (item.rrule && updated.status === 'active' && updated.nextTriggerAt) {
      setToast(
        `已完成本次提醒，下周期已推进至 ${new Date(updated.nextTriggerAt).toLocaleString('zh-CN')}`,
      );
      setTimeout(() => setToast(null), 3000);
    }
    await load();
  }

  async function handleSnooze(id: string, opts: { minutes?: number; until?: number; label: string }) {
    await api.snoozeReminder(id, { minutes: opts.minutes, until: opts.until });
    setToast(`已推迟：${opts.label}`);
    setTimeout(() => setToast(null), 2200);
    await load();
  }

  function tomorrowNineAmMs(): number {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    d.setHours(9, 0, 0, 0);
    return d.getTime();
  }

  async function handleTriggerNow(id: string) {
    try {
      const res = await api.triggerReminderNow(id);
      setToast(
        res.queuedCount > 0
          ? `已向 ${res.queuedCount} 个启用渠道投递测试提醒`
          : '该提醒尚未绑定任何启用的推送渠道',
      );
      setTimeout(() => setToast(null), 3000);
      if (logsForId === id) {
        await openLogs(id);
      }
    } catch (err) {
      setToast(err instanceof ApiClientError ? err.message : '触发失败');
    }
  }

  async function openLogs(id: string) {
    if (logsForId === id) {
      setLogsForId(null);
      return;
    }
    setLogsForId(id);
    setLogsLoading(true);
    try {
      const res = await api.getReminderDeliveries(id);
      setLogs(res.items);
    } finally {
      setLogsLoading(false);
    }
  }

  async function handleDelete(id: string) {
    if (!confirm('确认删除该日程提醒？')) return;
    await api.deleteReminder(id);
    await load();
  }

  async function handleToggleDocTodo(todo: DocumentTodoItem) {
    const nextChecked = !todo.checked;
    setTodos((prev) =>
      prev.map((t) =>
        t.docId === todo.docId && t.lineIndex === todo.lineIndex
          ? { ...t, checked: nextChecked }
          : t,
      ),
    );
    try {
      await api.toggleDocumentTodo(todo.docId, {
        lineIndex: todo.lineIndex,
        checked: nextChecked,
      });
      await loadTodos();
    } catch (err) {
      setToast(err instanceof ApiClientError ? err.message : '更新待办状态失败');
      await loadTodos();
    }
  }

  function copyIcsFeed() {
    if (!user.calendarFeedUrl) return;
    void navigator.clipboard.writeText(user.calendarFeedUrl);
    setIcsCopied(true);
    setTimeout(() => setIcsCopied(false), 2000);
  }

  const selectedDayEvents = eventsByDay.get(selectedDayKey) ?? [];

  return (
    <div className="flex-1 min-w-0 h-full overflow-y-auto">
      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-5 sm:py-8">
        <div className="flex flex-wrap items-center justify-between gap-4 mb-5">
          <div>
            <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
              <Bell className="w-6 h-6 text-indigo-500" />
              日程提醒与待办
            </h1>
            <p className="text-xs text-neutral-500 mt-1">
              Cloudflare Cron + Queues 驱动 · .ics 订阅已含活跃订阅扣费日 · 时区：{user.timezone}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {user.calendarFeedUrl && (
              <button
                type="button"
                onClick={copyIcsFeed}
                title="复制 iCalendar (.ics) 订阅链接，支持 Apple / Google 日历（包含提醒与订阅扣费日）"
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-neutral-200 dark:border-neutral-700 text-xs font-medium hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
              >
                {icsCopied ? (
                  <Check className="w-3.5 h-3.5 text-emerald-500" />
                ) : (
                  <Calendar className="w-3.5 h-3.5 text-indigo-500" />
                )}
                {icsCopied ? '已复制 .ics 订阅链接' : '复制 .ics 日历订阅'}
                <Copy className="w-3 h-3 opacity-60" />
              </button>
            )}
            <button
              type="button"
              onClick={() => openCreateModal()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 text-sm font-medium hover:opacity-90 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              新建日程提醒
            </button>
          </div>
        </div>

        {/* View Mode Switcher */}
        <div className="flex flex-wrap items-center justify-between gap-3 mb-5 border-b border-neutral-200 dark:border-neutral-800 pb-3">
          <div className="inline-flex rounded-xl bg-neutral-100 dark:bg-neutral-900 p-1 gap-1">
            {(
              [
                ['list', '列表视图', <List key="l" className="w-3.5 h-3.5" />],
                ['calendar', '月历视图', <CalendarDays key="c" className="w-3.5 h-3.5" />],
                ['todos', '笔记待办汇总', <SquareCheckBig key="t" className="w-3.5 h-3.5" />],
              ] as const
            ).map(([mode, label, iconEl]) => (
              <button
                key={mode}
                type="button"
                onClick={() => setViewMode(mode)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition ${
                  viewMode === mode
                    ? 'bg-white dark:bg-neutral-800 text-neutral-900 dark:text-white shadow-xs'
                    : 'text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-200'
                }`}
              >
                {iconEl}
                {label}
              </button>
            ))}
          </div>

          {viewMode === 'list' && (
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  ['all', '全部'],
                  ['today', '今日'],
                  ['overdue', '已逾期'],
                  ['active', '进行中'],
                  ['snoozed', '已推迟'],
                  ['completed', '已完成'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setStatusFilter(key)}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition ${
                    statusFilter === key
                      ? 'bg-neutral-900 text-white dark:bg-white dark:text-neutral-900'
                      : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200 dark:hover:bg-neutral-700'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          {viewMode === 'todos' && (
            <div className="flex items-center gap-1.5">
              {(
                [
                  ['open', `待完成 (${todoCounts.openCount})`],
                  ['done', `已完成 (${todoCounts.doneCount})`],
                  ['all', '全部'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setTodoFilter(key)}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition ${
                    todoFilter === key
                      ? 'bg-neutral-900 text-white dark:bg-white dark:text-neutral-900'
                      : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200 dark:hover:bg-neutral-700'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>

        {toast && (
          <div className="mb-4 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-900 px-4 py-2.5 text-sm text-indigo-800 dark:text-indigo-200">
            {toast}
          </div>
        )}

        {/* VIEW 1: LIST VIEW */}
        {viewMode === 'list' &&
          (loading ? (
            <div className="py-16 text-center text-sm text-neutral-400">加载提醒列表...</div>
          ) : displayedListItems.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-neutral-300 dark:border-neutral-800 py-16 text-center">
              <Bell className="w-8 h-8 text-neutral-300 mx-auto mb-2" />
              <div className="text-sm font-medium text-neutral-600 dark:text-neutral-300">
                当前筛选下没有日程提醒
              </div>
              <p className="text-xs text-neutral-400 mt-1">
                可先在「设置 → 推送渠道」配置多平台推送，再新建单次或 RRULE 循环提醒。
                {onOpenChannelSettings && (
                  <button
                    type="button"
                    onClick={onOpenChannelSettings}
                    className="ml-1.5 text-indigo-600 dark:text-indigo-400 hover:underline font-medium cursor-pointer"
                  >
                    前往配置 →
                  </button>
                )}
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {displayedListItems.map((item) => {
                const isOverdue =
                  item.status !== 'completed' &&
                  item.status !== 'paused' &&
                  (item.nextTriggerAt ?? item.startAt) < Date.now();
                return (
                  <div
                    key={item.id}
                    className={`rounded-2xl border bg-white dark:bg-neutral-900 p-4 ${
                      isOverdue
                        ? 'border-amber-300 dark:border-amber-900'
                        : 'border-neutral-200 dark:border-neutral-800'
                    }`}
                  >
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 sm:gap-4">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
                              item.priority === 'high'
                                ? 'bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300'
                                : item.priority === 'low'
                                  ? 'bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-400'
                                  : 'bg-blue-100 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300'
                            }`}
                          >
                            {item.priority === 'high' ? '高优先' : item.priority === 'low' ? '低优先' : '普通'}
                          </span>
                          {isOverdue && (
                            <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                              已逾期
                            </span>
                          )}
                          <h3
                            className={`font-semibold text-base ${
                              item.status === 'completed' ? 'line-through text-neutral-400' : ''
                            }`}
                          >
                            {item.title}
                          </h3>
                          {item.rrule && (
                            <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-purple-100 dark:bg-purple-950/50 text-purple-700 dark:text-purple-300 font-mono">
                              <Repeat className="w-3 h-3" />
                              {item.rrule}
                            </span>
                          )}
                        </div>

                        {item.description && (
                          <p className="text-sm text-neutral-600 dark:text-neutral-400 mt-1.5 whitespace-pre-line">
                            {item.description}
                          </p>
                        )}

                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 mt-3 text-xs text-neutral-500">
                          <span className="inline-flex items-center gap-1">
                            <Clock className="w-3.5 h-3.5" />
                            {item.nextTriggerAt
                              ? `下次推送：${new Date(item.nextTriggerAt).toLocaleString('zh-CN')}`
                              : item.lastTriggeredAt
                                ? `上次触发：${new Date(item.lastTriggeredAt).toLocaleString('zh-CN')}`
                                : '无待触发计划'}
                          </span>
                          <span>已绑渠道：{item.channelIds.length} 个</span>
                          {item.documentId && (
                            <button
                              type="button"
                              onClick={() => onOpenDoc(item.documentId!)}
                              className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                            >
                              <FileText className="w-3.5 h-3.5" />
                              {item.documentTitle || '查看关联文档'}
                              {item.blockAnchor && (
                                <span className="font-mono opacity-70">#{item.blockAnchor}</span>
                              )}
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-end gap-1 shrink-0">
                        {item.status !== 'completed' && (
                          <>
                            <button
                              type="button"
                              title={item.rrule ? '完成本次并推进到下一个循环周期' : '标记完成'}
                              onClick={() =>
                                void handleComplete(item, item.rrule ? 'occurrence' : undefined)
                              }
                              className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 cursor-pointer"
                            >
                              <Check className="w-4 h-4" />
                              {item.rrule && <span>完成本次</span>}
                            </button>
                            {item.rrule && (
                              <button
                                type="button"
                                title="彻底结束整个循环提醒"
                                onClick={() => void handleComplete(item, 'series')}
                                className="p-2 rounded-lg text-neutral-500 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                              >
                                <StopCircle className="w-4 h-4" />
                              </button>
                            )}
                            <button
                              type="button"
                              title="推迟 15 分钟"
                              onClick={() =>
                                void handleSnooze(item.id, { minutes: 15, label: '15 分钟后' })
                              }
                              className="px-2 py-1 rounded-lg text-xs text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
                            >
                              +15m
                            </button>
                            <button
                              type="button"
                              title="推迟 1 小时"
                              onClick={() =>
                                void handleSnooze(item.id, { minutes: 60, label: '1 小时后' })
                              }
                              className="px-2 py-1 rounded-lg text-xs text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
                            >
                              +1h
                            </button>
                            <button
                              type="button"
                              title="推迟至明天上午 9:00"
                              onClick={() =>
                                void handleSnooze(item.id, {
                                  until: tomorrowNineAmMs(),
                                  label: '明天 09:00',
                                })
                              }
                              className="px-2 py-1 rounded-lg text-xs text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
                            >
                              明早9点
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          title="编辑提醒"
                          onClick={() => openEditModal(item)}
                          className="p-2 rounded-lg text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          title="立即测试触发推送"
                          onClick={() => void handleTriggerNow(item.id)}
                          className="p-2 rounded-lg text-indigo-600 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 cursor-pointer"
                        >
                          <Play className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          title="查看投递日志"
                          onClick={() => void openLogs(item.id)}
                          className="p-2 rounded-lg text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
                        >
                          <History className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          title="删除提醒"
                          onClick={() => void handleDelete(item.id)}
                          className="p-2 rounded-lg text-neutral-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    {/* Delivery Audit Logs */}
                    {logsForId === item.id && (
                      <div className="mt-4 pt-3 border-t border-neutral-200 dark:border-neutral-800">
                        <div className="text-xs font-semibold text-neutral-500 mb-2">推送投递记录</div>
                        {logsLoading ? (
                          <div className="text-xs text-neutral-400">加载日志中...</div>
                        ) : logs.length === 0 ? (
                          <div className="text-xs text-neutral-400">
                            暂无投递记录（点击 ▶ 可立即测试触发）
                          </div>
                        ) : (
                          <div className="space-y-1.5">
                            {logs.map((log) => (
                              <div
                                key={log.id}
                                className="flex flex-wrap items-center justify-between gap-2 text-xs bg-neutral-50 dark:bg-neutral-950/70 rounded-lg px-3 py-2"
                              >
                                <div className="flex items-center gap-2">
                                  <span
                                    className={`px-1.5 py-0.5 rounded font-medium ${
                                      log.status === 'sent'
                                        ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
                                        : log.status === 'failed'
                                          ? 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300'
                                          : 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300'
                                    }`}
                                  >
                                    {log.status}
                                  </span>
                                  <span className="font-medium">
                                    {log.channelName ?? log.channelId} ({log.channelType ?? 'unknown'})
                                  </span>
                                  <span className="text-neutral-400">
                                    尝试 {log.attemptCount} 次
                                    {log.responseCode ? ` · HTTP ${log.responseCode}` : ''}
                                  </span>
                                </div>
                                <span className="text-neutral-400">
                                  {new Date(log.sentAt ?? log.createdAt).toLocaleString('zh-CN')}
                                </span>
                                {log.errorMessage && (
                                  <div className="w-full text-red-600 dark:text-red-400 font-mono text-[11px]">
                                    {log.errorMessage}
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ))}

        {/* VIEW 2: MONTHLY CALENDAR VIEW */}
        {viewMode === 'calendar' && (
          <div className="space-y-4">
            <div className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 overflow-hidden">
              <div className="px-4 py-3 border-b border-neutral-200 dark:border-neutral-800 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setCalMonth((d) => new Date(d.getFullYear(), d.getMonth() - 1, 1))
                    }
                    className="p-1.5 rounded-lg hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <span className="text-sm font-semibold min-w-[110px] text-center">
                    {calMonth.getFullYear()} 年 {calMonth.getMonth() + 1} 月
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setCalMonth((d) => new Date(d.getFullYear(), d.getMonth() + 1, 1))
                    }
                    className="p-1.5 rounded-lg hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const now = new Date();
                    setCalMonth(new Date(now.getFullYear(), now.getMonth(), 1));
                    setSelectedDayKey(localDateKey(now.getTime()));
                  }}
                  className="px-2.5 py-1 rounded-lg text-xs border border-neutral-200 dark:border-neutral-700 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
                >
                  回到今天
                </button>
              </div>

              <div className="grid grid-cols-7 text-center text-[11px] font-medium text-neutral-400 border-b border-neutral-100 dark:border-neutral-800 py-2">
                {['一', '二', '三', '四', '五', '六', '日'].map((w) => (
                  <div key={w}>周{w}</div>
                ))}
              </div>

              <div className="grid grid-cols-7 divide-x divide-y divide-neutral-100 dark:divide-neutral-800">
                {calendarDays.map((cell) => {
                  const dayEvents = eventsByDay.get(cell.key) ?? [];
                  const isSelected = selectedDayKey === cell.key;
                  return (
                    <button
                      key={cell.key}
                      type="button"
                      onClick={() => setSelectedDayKey(cell.key)}
                      className={`min-h-[74px] sm:min-h-[92px] p-1.5 text-left align-top flex flex-col gap-1 transition cursor-pointer ${
                        isSelected
                          ? 'bg-indigo-50/70 dark:bg-indigo-950/35 ring-1 ring-inset ring-indigo-400'
                          : cell.inMonth
                            ? 'hover:bg-neutral-50 dark:hover:bg-neutral-800/40'
                            : 'bg-neutral-50/60 dark:bg-neutral-950/40 text-neutral-400'
                      }`}
                    >
                      <span
                        className={`inline-flex items-center justify-center w-6 h-6 rounded-full text-xs font-medium ${
                          cell.isToday
                            ? 'bg-indigo-600 text-white'
                            : cell.inMonth
                              ? 'text-neutral-700 dark:text-neutral-200'
                              : 'text-neutral-400'
                        }`}
                      >
                        {cell.date.getDate()}
                      </span>
                      <div className="space-y-0.5 w-full overflow-hidden">
                        {dayEvents.slice(0, 2).map((ev) => (
                          <div
                            key={`${ev.kind}-${ev.id}`}
                            className={`text-[10px] px-1.5 py-0.5 rounded truncate ${
                              ev.kind === 'subscription'
                                ? 'bg-rose-100 text-rose-700 dark:bg-rose-950/70 dark:text-rose-300'
                                : ev.status === 'completed'
                                  ? 'bg-neutral-100 text-neutral-400 line-through dark:bg-neutral-800'
                                  : 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-300'
                            }`}
                          >
                            {ev.title}
                          </div>
                        ))}
                        {dayEvents.length > 2 && (
                          <div className="text-[10px] text-neutral-400 pl-1">
                            +{dayEvents.length - 2} 项
                          </div>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Selected Day Agenda */}
            <div className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold">{selectedDayKey} 日程与扣费</span>
                <button
                  type="button"
                  onClick={() => openCreateModal({ dateKey: selectedDayKey })}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-indigo-600 text-white hover:bg-indigo-700 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  在该日新建提醒
                </button>
              </div>
              {selectedDayEvents.length === 0 ? (
                <div className="text-xs text-neutral-400 py-4 text-center">当日无日程或订阅扣费</div>
              ) : (
                <div className="space-y-2">
                  {selectedDayEvents.map((ev) => (
                    <div
                      key={`${ev.kind}-${ev.id}`}
                      className="flex items-center justify-between gap-3 rounded-xl border border-neutral-200/80 dark:border-neutral-800 px-3 py-2 text-xs"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-medium shrink-0 ${
                            ev.kind === 'subscription'
                              ? 'bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300'
                              : 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300'
                          }`}
                        >
                          {ev.kind === 'subscription' ? '订阅续费' : ev.timeLabel}
                        </span>
                        <span
                          className={`font-medium truncate ${
                            ev.status === 'completed' ? 'line-through text-neutral-400' : ''
                          }`}
                        >
                          {ev.title}
                        </span>
                      </div>
                      {ev.reminder && (
                        <div className="flex items-center gap-1 shrink-0">
                          {ev.reminder.status !== 'completed' && (
                            <button
                              type="button"
                              onClick={() =>
                                void handleComplete(
                                  ev.reminder!,
                                  ev.reminder!.rrule ? 'occurrence' : undefined,
                                )
                              }
                              className="p-1 rounded text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 cursor-pointer"
                            >
                              <Check className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => openEditModal(ev.reminder!)}
                            className="p-1 rounded text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* VIEW 3: WORKSPACE MARKDOWN TODO AGGREGATOR */}
        {viewMode === 'todos' && (
          <div className="space-y-3">
            {todosLoading ? (
              <div className="py-16 text-center text-sm text-neutral-400">正在汇总笔记中的待办清单...</div>
            ) : todos.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-neutral-300 dark:border-neutral-800 py-16 text-center">
                <CheckSquare className="w-8 h-8 text-neutral-300 mx-auto mb-2" />
                <div className="text-sm font-medium text-neutral-600 dark:text-neutral-300">
                  没有符合条件的笔记待办事项
                </div>
                <p className="text-xs text-neutral-400 mt-1">
                  在任意 Markdown 文档中使用 <code className="px-1 rounded bg-neutral-100 dark:bg-neutral-800">- [ ] 待办内容</code> 即可自动汇总到这里。
                </p>
              </div>
            ) : (
              todos.map((todo) => (
                <div
                  key={`${todo.docId}:${todo.lineIndex}`}
                  className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 px-4 py-3 flex items-center justify-between gap-3"
                >
                  <label className="flex items-start gap-3 min-w-0 flex-1 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={todo.checked}
                      onChange={() => void handleToggleDocTodo(todo)}
                      className="mt-1 shrink-0"
                    />
                    <div className="min-w-0">
                      <div
                        className={`text-sm ${
                          todo.checked ? 'line-through text-neutral-400' : 'text-neutral-800 dark:text-neutral-100'
                        }`}
                      >
                        {todo.text}
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.preventDefault();
                          onOpenDoc(todo.docId);
                        }}
                        className="mt-1 inline-flex items-center gap-1 text-[11px] text-neutral-400 hover:text-indigo-600 dark:hover:text-indigo-400 cursor-pointer"
                      >
                        <span>{todo.docIcon || '📄'}</span>
                        <span className="truncate max-w-[260px]">{todo.docTitle}</span>
                      </button>
                    </div>
                  </label>
                  <button
                    type="button"
                    title="一键转为定时推送提醒"
                    onClick={() => openCreateModal({ title: todo.text, documentId: todo.docId })}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-neutral-200 dark:border-neutral-700 hover:border-indigo-400 hover:text-indigo-600 dark:hover:text-indigo-400 shrink-0 cursor-pointer"
                  >
                    <BellPlus className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">转为提醒</span>
                  </button>
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {/* Create / Edit Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-xl overflow-hidden max-h-[92vh] flex flex-col">
            <div className="px-5 py-4 border-b border-neutral-200 dark:border-neutral-800 flex items-center justify-between">
              <span className="font-semibold">{editingId ? '编辑日程提醒' : '新建日程提醒'}</span>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="p-1 rounded-lg hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSubmit} className="p-5 space-y-4 overflow-y-auto">
              {formError && (
                <div className="rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 px-3 py-2 text-xs text-red-700 dark:text-red-300">
                  {formError}
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                  提醒标题 *
                </label>
                <input
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="例如：提交周报并复盘 Cloudflare 成本"
                  className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                  详细备注（可选）
                </label>
                <textarea
                  rows={2}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="会随推送消息一并发送"
                  className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-sm"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                    开始时间 *
                  </label>
                  <input
                    type="datetime-local"
                    required
                    value={datetime}
                    onChange={(e) => setDatetime(e.target.value)}
                    className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                    提前提醒（分钟）
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={43200}
                    value={advanceMinutes}
                    onChange={(e) => setAdvanceMinutes(Number(e.target.value) || 0)}
                    className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-sm"
                  />
                </div>
              </div>

              <RRuleBuilder value={rrule} onChange={setRrule} />

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                    优先级
                  </label>
                  <select
                    value={priority}
                    onChange={(e) => setPriority(e.target.value as 'low' | 'normal' | 'high')}
                    className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-3 py-2 text-sm"
                  >
                    <option value="low">低</option>
                    <option value="normal">普通</option>
                    <option value="high">高（可穿透免打扰时段）</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                    关联文档（可选）
                  </label>
                  <select
                    value={documentId}
                    onChange={(e) => setDocumentId(e.target.value)}
                    className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-3 py-2 text-sm"
                  >
                    <option value="">不关联文档</option>
                    {docs.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.icon || '📄'} {d.title}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                  推送渠道
                </label>
                {channels.length === 0 ? (
                  <div className="text-xs text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/30 rounded-lg p-2.5 flex flex-wrap items-center justify-between gap-2">
                    <span>尚未配置推送渠道，请先前往「设置 → 推送渠道」添加平台渠道。</span>
                    {onOpenChannelSettings && (
                      <button
                        type="button"
                        onClick={() => {
                          setModalOpen(false);
                          onOpenChannelSettings();
                        }}
                        className="font-medium underline hover:opacity-80 cursor-pointer shrink-0"
                      >
                        前往配置 →
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {channels.map((ch) => {
                      const checked = selectedChannels.includes(ch.id);
                      return (
                        <label
                          key={ch.id}
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs cursor-pointer ${
                            checked
                              ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300'
                              : 'border-neutral-200 dark:border-neutral-700'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              setSelectedChannels((prev) =>
                                e.target.checked
                                  ? [...prev, ch.id]
                                  : prev.filter((id) => id !== ch.id),
                              );
                            }}
                          />
                          <span>{ch.name}</span>
                          <span className="text-[10px] opacity-60">({ch.type})</span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 rounded-lg text-sm border border-neutral-200 dark:border-neutral-700 cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 rounded-lg text-sm font-medium bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 disabled:opacity-50 cursor-pointer"
                >
                  {submitting ? '保存中...' : '保存提醒'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
