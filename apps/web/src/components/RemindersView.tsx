import type {
  ChannelSummary,
  DeliveryLogItem,
  DocumentTreeNode,
  ReminderItem,
  UserProfile,
} from '@docat/shared';
import {
  Bell,
  Calendar,
  Check,
  Clock,
  Copy,
  FileText,
  History,
  Pencil,
  Play,
  Plus,
  Repeat,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, ApiClientError } from '../lib/api';
import { RRuleBuilder } from './RRuleBuilder';

interface RemindersViewProps {
  user: UserProfile;
  docs: DocumentTreeNode[];
  channels: ChannelSummary[];
  onOpenDoc: (docId: string) => void;
  onOpenChannelSettings?: () => void;
}

function toDatetimeLocalValue(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function RemindersView({
  user,
  docs,
  channels,
  onOpenDoc,
  onOpenChannelSettings,
}: RemindersViewProps) {
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'snoozed' | 'completed'>('all');
  const [items, setItems] = useState<ReminderItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);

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
      const res = await api.getReminders({ status: statusFilter });
      setItems(res.items);
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  function openCreateModal() {
    setEditingId(null);
    setTitle('');
    setDescription('');
    setDatetime(toDatetimeLocalValue(Date.now() + 30 * 60_000));
    setRrule(null);
    setPriority('normal');
    setAdvanceMinutes(0);
    setDocumentId('');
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
      await load();
    } catch (err) {
      setFormError(err instanceof ApiClientError ? err.message : '保存提醒失败');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleComplete(id: string) {
    await api.completeReminder(id);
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

  function copyIcsFeed() {
    if (!user.calendarFeedUrl) return;
    void navigator.clipboard.writeText(user.calendarFeedUrl);
    setIcsCopied(true);
    setTimeout(() => setIcsCopied(false), 2000);
  }

  return (
    <div className="flex-1 min-w-0 h-full overflow-y-auto">
      <div className="max-w-4xl mx-auto px-4 sm:px-6 py-5 sm:py-8">
        <div className="flex flex-wrap items-center justify-between gap-4 mb-5">
          <div>
            <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
              <Bell className="w-6 h-6 text-indigo-500" />
              日程提醒
            </h1>
            <p className="text-xs text-neutral-500 mt-1">
              由 Cloudflare Cron（每分钟）+ Queues 异步扇出引擎驱动 · 时区：{user.timezone}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {user.calendarFeedUrl && (
              <button
                type="button"
                onClick={copyIcsFeed}
                title="复制 iCalendar (.ics) 订阅链接，支持 Apple / Google 日历"
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-neutral-200 dark:border-neutral-700 text-xs font-medium hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
              >
                {icsCopied ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Calendar className="w-3.5 h-3.5 text-indigo-500" />}
                {icsCopied ? '已复制 .ics 订阅链接' : '复制 .ics 日历订阅'}
                <Copy className="w-3 h-3 opacity-60" />
              </button>
            )}
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 text-sm font-medium hover:opacity-90 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              新建日程提醒
            </button>
          </div>
        </div>

        {toast && (
          <div className="mb-4 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-900 px-4 py-2.5 text-sm text-indigo-800 dark:text-indigo-200">
            {toast}
          </div>
        )}

        {/* Filter Tabs */}
        <div className="flex gap-1.5 mb-5">
          {(
            [
              ['all', '全部'],
              ['active', '进行中'],
              ['snoozed', '已推迟'],
              ['completed', '已完成'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setStatusFilter(key)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition ${
                statusFilter === key
                  ? 'bg-neutral-900 text-white dark:bg-white dark:text-neutral-900'
                  : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200 dark:hover:bg-neutral-700'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {loading ? (
          <div className="py-16 text-center text-sm text-neutral-400">加载提醒列表...</div>
        ) : items.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-neutral-300 dark:border-neutral-800 py-16 text-center">
            <Bell className="w-8 h-8 text-neutral-300 mx-auto mb-2" />
            <div className="text-sm font-medium text-neutral-600 dark:text-neutral-300">
              当前没有日程提醒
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
            {items.map((item) => (
              <div
                key={item.id}
                className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-4"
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
                          {item.blockAnchor && <span className="font-mono opacity-70">#{item.blockAnchor}</span>}
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-end gap-1 shrink-0">
                    {item.status !== 'completed' && (
                      <>
                        <button
                          type="button"
                          title="标记完成"
                          onClick={() => void handleComplete(item.id)}
                          className="p-2 rounded-lg text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 cursor-pointer"
                        >
                          <Check className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          title="推迟 15 分钟"
                          onClick={() => void handleSnooze(item.id, { minutes: 15, label: '15 分钟后' })}
                          className="px-2 py-1 rounded-lg text-xs text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
                        >
                          +15m
                        </button>
                        <button
                          type="button"
                          title="推迟 1 小时"
                          onClick={() => void handleSnooze(item.id, { minutes: 60, label: '1 小时后' })}
                          className="px-2 py-1 rounded-lg text-xs text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
                        >
                          +1h
                        </button>
                        <button
                          type="button"
                          title="推迟至明天上午 9:00"
                          onClick={() => void handleSnooze(item.id, { until: tomorrowNineAmMs(), label: '明天 09:00' })}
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
                      <div className="text-xs text-neutral-400">暂无投递记录（点击 ▶ 可立即测试触发）</div>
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
            ))}
          </div>
        )}
      </div>

      {/* Create / Edit Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-xl overflow-hidden max-h-[92vh] flex flex-col">
            <div className="px-5 py-4 border-b border-neutral-200 dark:border-neutral-800 flex items-center justify-between">
              <span className="font-semibold">{editingId ? '编辑日程提醒' : '新建日程提醒'}</span>
              <button type="button" onClick={() => setModalOpen(false)} className="p-1 rounded-lg hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer">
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

              {/* Visual RFC 5545 RRULE Builder */}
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
