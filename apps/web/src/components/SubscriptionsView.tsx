import {
  CURRENCY_SYMBOLS,
  DEFAULT_FX_RATES_TO_USD,
  SUPPORTED_CURRENCIES,
  type BillingCycle,
  type ChannelSummary,
  type DocumentTreeNode,
  type SubscriptionAnalytics,
  type SubscriptionDeliveryLogItem,
  type SubscriptionItem,
  type SubscriptionMonthlySpend,
  type SubscriptionPaymentItem,
  type UserProfile,
} from '@docat/shared';
import {
  ArrowLeftRight,
  BarChart3,
  Bell,
  CalendarClock,
  CreditCard,
  Download,
  ExternalLink,
  FileText,
  History,
  PauseCircle,
  Pencil,
  Play,
  PlayCircle,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { api, ApiClientError } from '../lib/api';

interface SubscriptionsViewProps {
  user: UserProfile;
  docs: DocumentTreeNode[];
  channels: ChannelSummary[];
  onOpenDoc: (docId: string) => void;
  onOpenChannelSettings?: () => void;
  onUserUpdated?: (user: UserProfile) => void;
}

const CATEGORIES = ['云服务', 'AI 服务', '流媒体', '效率工具', '域名/主机', '会员/购物', '通信/网络', '生活/其他'];
const PAYMENT_METHODS = ['支付宝', '微信支付', '信用卡', 'PayPal', 'Apple Pay', '借记卡'];
const BAR_COLORS = [
  'bg-indigo-500',
  'bg-emerald-500',
  'bg-amber-500',
  'bg-rose-500',
  'bg-sky-500',
  'bg-purple-500',
  'bg-teal-500',
  'bg-neutral-400',
];

const QUICK_TEMPLATES: Array<{
  name: string;
  icon: string;
  price: number;
  currency: string;
  cycle: BillingCycle;
  interval: number;
  category: string;
  url: string;
}> = [
  { name: 'ChatGPT Plus', icon: '🤖', price: 20, currency: 'USD', cycle: 'monthly', interval: 1, category: 'AI 服务', url: 'https://chatgpt.com' },
  { name: 'Cloudflare Workers Paid', icon: '☁️', price: 5, currency: 'USD', cycle: 'monthly', interval: 1, category: '云服务', url: 'https://dash.cloudflare.com' },
  { name: 'GitHub Copilot', icon: '🐙', price: 10, currency: 'USD', cycle: 'monthly', interval: 1, category: 'AI 服务', url: 'https://github.com/settings/billing' },
  { name: 'iCloud+ 200GB', icon: '🍎', price: 21, currency: 'CNY', cycle: 'monthly', interval: 1, category: '云服务', url: 'https://www.icloud.com' },
  { name: 'Spotify Premium', icon: '🎵', price: 15, currency: 'CNY', cycle: 'monthly', interval: 1, category: '流媒体', url: 'https://www.spotify.com/account' },
  { name: '域名续费 (.com)', icon: '🌐', price: 75, currency: 'CNY', cycle: 'yearly', interval: 1, category: '域名/主机', url: '' },
];

function toDateInputValue(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function dateInputToUtcMs(dateStr: string): number {
  // Use local noon to avoid timezone date-shift boundary issues
  return new Date(`${dateStr}T12:00:00`).getTime();
}

function formatMoney(amount: number, currency: string): string {
  const sym = CURRENCY_SYMBOLS[currency] ?? `${currency} `;
  return `${sym}${amount.toFixed(2)}`;
}

function formatCycle(cycle: BillingCycle, interval: number): string {
  const unit = cycle === 'daily' ? '天' : cycle === 'weekly' ? '周' : cycle === 'monthly' ? '个月' : '年';
  return interval === 1 ? `每${unit === '个月' ? '月' : unit}` : `每 ${interval} ${unit}`;
}

export function SubscriptionsView({
  user,
  docs,
  channels,
  onOpenDoc,
  onOpenChannelSettings,
  onUserUpdated,
}: SubscriptionsViewProps) {
  const [displayCurrency, setDisplayCurrency] = useState('CNY');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'paused' | 'cancelled'>('all');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [sortBy, setSortBy] = useState<'renewal' | 'price' | 'name'>('renewal');
  const [searchQuery, setSearchQuery] = useState('');

  const [items, setItems] = useState<SubscriptionItem[]>([]);
  const [analytics, setAnalytics] = useState<SubscriptionAnalytics | null>(null);
  const [payments, setPayments] = useState<SubscriptionPaymentItem[]>([]);
  const [monthlyTrend, setMonthlyTrend] = useState<SubscriptionMonthlySpend[]>([]);
  const [showPaymentsPanel, setShowPaymentsPanel] = useState(false);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<string | null>(null);

  // FX Rates Modal State
  const [fxModalOpen, setFxModalOpen] = useState(false);
  const [fxDraft, setFxDraft] = useState<Record<string, string>>({});
  const [fxBusy, setFxBusy] = useState(false);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  // Modal State
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingStartDate, setEditingStartDate] = useState<number | null>(null);
  const [name, setName] = useState('');
  const [icon, setIcon] = useState('💳');
  const [price, setPrice] = useState('19.90');
  const [currency, setCurrency] = useState('CNY');
  const [billingCycle, setBillingCycle] = useState<BillingCycle>('monthly');
  const [billingInterval, setBillingInterval] = useState(1);
  const [nextBillingDate, setNextBillingDate] = useState(() =>
    toDateInputValue(Date.now() + 30 * 86_400_000),
  );
  const [autoRenew, setAutoRenew] = useState(true);
  const [category, setCategory] = useState('云服务');
  const [paymentMethod, setPaymentMethod] = useState('支付宝');
  const [url, setUrl] = useState('');
  const [notes, setNotes] = useState('');
  const [documentId, setDocumentId] = useState('');
  const [notifyEnabled, setNotifyEnabled] = useState(true);
  const [notifyDaysBefore, setNotifyDaysBefore] = useState(3);
  const [notifyHour, setNotifyHour] = useState(9);
  const [selectedChannels, setSelectedChannels] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Delivery Logs Drawer
  const [logsForId, setLogsForId] = useState<string | null>(null);
  const [logs, setLogs] = useState<SubscriptionDeliveryLogItem[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [res, payRes] = await Promise.all([
        api.getSubscriptions({
          status: statusFilter,
          category: categoryFilter,
          currency: displayCurrency,
        }),
        api.getSubscriptionPayments({ currency: displayCurrency, limit: 20 }),
      ]);
      setItems(res.items);
      setAnalytics(res.analytics);
      setPayments(payRes.items);
      setMonthlyTrend(payRes.monthlyTrend);
    } finally {
      setLoading(false);
    }
  }, [statusFilter, categoryFilter, displayCurrency]);

  useEffect(() => {
    void load();
  }, [load]);

  const visibleItems = useMemo(() => {
    const kw = searchQuery.trim().toLowerCase();
    const list = kw
      ? items.filter(
          (i) =>
            i.name.toLowerCase().includes(kw) ||
            i.category.toLowerCase().includes(kw) ||
            (i.notes ?? '').toLowerCase().includes(kw) ||
            (i.paymentMethod ?? '').toLowerCase().includes(kw),
        )
      : [...items];

    if (sortBy === 'price') {
      list.sort((a, b) => b.monthlyCostConverted - a.monthlyCostConverted);
    } else if (sortBy === 'name') {
      list.sort((a, b) => a.name.localeCompare(b.name));
    } else {
      list.sort((a, b) => a.nextBillingAt - b.nextBillingAt);
    }
    return list;
  }, [items, searchQuery, sortBy]);

  function showToast(msg: string) {
    setToast(msg);
    setTimeout(() => setToast(null), 2800);
  }

  function openCreateModal() {
    setEditingId(null);
    setEditingStartDate(null);
    setName('');
    setIcon('💳');
    setPrice('20');
    setCurrency(displayCurrency);
    setBillingCycle('monthly');
    setBillingInterval(1);
    setNextBillingDate(toDateInputValue(Date.now() + 30 * 86_400_000));
    setAutoRenew(true);
    setCategory('云服务');
    setPaymentMethod('支付宝');
    setUrl('');
    setNotes('');
    setDocumentId('');
    setNotifyEnabled(true);
    setNotifyDaysBefore(3);
    setNotifyHour(9);
    setSelectedChannels(channels.filter((c) => c.isEnabled && c.isDefault).map((c) => c.id));
    setFormError(null);
    setModalOpen(true);
  }

  function openEditModal(sub: SubscriptionItem) {
    setEditingId(sub.id);
    setEditingStartDate(sub.startDate);
    setName(sub.name);
    setIcon(sub.icon || '💳');
    setPrice(String(sub.price));
    setCurrency(sub.currency);
    setBillingCycle(sub.billingCycle);
    setBillingInterval(sub.billingInterval);
    setNextBillingDate(toDateInputValue(sub.nextBillingAt));
    setAutoRenew(sub.autoRenew);
    setCategory(sub.category);
    setPaymentMethod(sub.paymentMethod ?? '');
    setUrl(sub.url ?? '');
    setNotes(sub.notes ?? '');
    setDocumentId(sub.documentId ?? '');
    setNotifyEnabled(sub.notifyEnabled);
    setNotifyDaysBefore(sub.notifyDaysBefore);
    setNotifyHour(sub.notifyHour);
    setSelectedChannels(sub.channelIds);
    setFormError(null);
    setModalOpen(true);
  }

  function applyTemplate(tpl: (typeof QUICK_TEMPLATES)[number]) {
    setName(tpl.name);
    setIcon(tpl.icon);
    setPrice(String(tpl.price));
    setCurrency(tpl.currency);
    setBillingCycle(tpl.cycle);
    setBillingInterval(tpl.interval);
    setCategory(tpl.category);
    setUrl(tpl.url);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setFormError(null);
    try {
      const numericPrice = Number.parseFloat(price);
      if (!Number.isFinite(numericPrice) || numericPrice < 0) {
        throw new Error('请输入有效的订阅金额');
      }
      const nextMs = dateInputToUtcMs(nextBillingDate);

      const payload = {
        name: name.trim(),
        icon: icon.trim() || '💳',
        price: numericPrice,
        currency,
        billingCycle,
        billingInterval: Math.max(1, billingInterval),
        startDate: editingId && editingStartDate ? editingStartDate : nextMs,
        nextBillingAt: nextMs,
        autoRenew,
        category: category.trim() || '未分类',
        paymentMethod: paymentMethod.trim() || null,
        url: url.trim() || null,
        notes: notes.trim() || null,
        documentId: documentId || null,
        notifyEnabled,
        notifyDaysBefore,
        notifyHour,
        timezone: user.timezone,
        channelIds: selectedChannels,
      };

      if (editingId) {
        await api.updateSubscription(editingId, payload);
        showToast(`已更新订阅「${payload.name}」`);
      } else {
        await api.createSubscription(payload);
        showToast(`已添加订阅「${payload.name}」`);
      }
      setModalOpen(false);
      await load();
    } catch (err) {
      setFormError(err instanceof ApiClientError || err instanceof Error ? err.message : '保存失败');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRenew(sub: SubscriptionItem) {
    await api.renewSubscription(sub.id);
    showToast(`「${sub.name}」已推进至下一个计费周期`);
    await load();
  }

  async function handleTogglePause(sub: SubscriptionItem) {
    const nextStatus = sub.status === 'active' ? 'paused' : 'active';
    await api.updateSubscription(sub.id, { status: nextStatus });
    showToast(nextStatus === 'paused' ? `已暂停「${sub.name}」` : `已恢复「${sub.name}」`);
    await load();
  }

  async function handleTriggerNow(sub: SubscriptionItem) {
    try {
      const res = await api.triggerSubscriptionNow(sub.id);
      showToast(
        res.queuedCount > 0
          ? `已向 ${res.queuedCount} 个启用渠道发送续费提醒测试`
          : '该订阅尚未绑定任何启用的推送渠道',
      );
      if (logsForId === sub.id) {
        await openLogs(sub.id);
      }
    } catch (err) {
      showToast(err instanceof ApiClientError ? err.message : '触发推送失败');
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
      const res = await api.getSubscriptionDeliveries(id);
      setLogs(res.items);
    } finally {
      setLogsLoading(false);
    }
  }

  async function handleDelete(sub: SubscriptionItem) {
    if (!confirm(`确定删除订阅「${sub.name}」吗？`)) return;
    await api.deleteSubscription(sub.id);
    await load();
  }

  function openFxModal() {
    const merged: Record<string, string> = {};
    for (const cur of SUPPORTED_CURRENCIES) {
      const val = user.fxRates?.[cur] ?? DEFAULT_FX_RATES_TO_USD[cur] ?? 1;
      merged[cur] = String(val);
    }
    setFxDraft(merged);
    setFxModalOpen(true);
  }

  async function handleSyncFxRates() {
    setFxBusy(true);
    try {
      const res = await api.syncSubscriptionFxRates();
      const nextDraft: Record<string, string> = {};
      for (const cur of SUPPORTED_CURRENCIES) {
        nextDraft[cur] = String(res.rates[cur] ?? DEFAULT_FX_RATES_TO_USD[cur] ?? 1);
      }
      setFxDraft(nextDraft);
      const updatedUser = await api.me();
      onUserUpdated?.(updatedUser);
      showToast('已同步最新实时参考汇率并更新统计');
      await load();
    } catch (err) {
      showToast(err instanceof ApiClientError ? err.message : '同步实时汇率失败');
    } finally {
      setFxBusy(false);
    }
  }

  async function handleSaveFxRates(e: FormEvent) {
    e.preventDefault();
    setFxBusy(true);
    try {
      const numeric: Record<string, number> = { USD: 1 };
      for (const cur of SUPPORTED_CURRENCIES) {
        const parsed = Number.parseFloat(fxDraft[cur] ?? '');
        if (Number.isFinite(parsed) && parsed > 0) {
          numeric[cur] = parsed;
        }
      }
      const updated = await api.updateMe({ fxRates: numeric });
      onUserUpdated?.(updated);
      setFxModalOpen(false);
      showToast('自定义汇率已保存');
      await load();
    } catch (err) {
      showToast(err instanceof ApiClientError ? err.message : '保存汇率失败');
    } finally {
      setFxBusy(false);
    }
  }

  async function handleResetFxRates() {
    setFxBusy(true);
    try {
      const updated = await api.updateMe({ fxRates: null });
      onUserUpdated?.(updated);
      setFxModalOpen(false);
      showToast('已恢复内置默认汇率');
      await load();
    } finally {
      setFxBusy(false);
    }
  }

  async function handleImportJsonFile(file: File | undefined) {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as unknown;
      const list = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object' && Array.isArray((parsed as { items?: unknown }).items)
          ? (parsed as { items: unknown[] }).items
          : null;
      if (!list || list.length === 0) {
        throw new Error('JSON 文件中未找到订阅数组（支持导出 JSON 格式）');
      }
      const res = await api.importSubscriptions(list as Array<Record<string, unknown>>);
      showToast(`已成功导入 ${res.importedCount} 条订阅记录`);
      await load();
    } catch (err) {
      showToast(err instanceof ApiClientError || err instanceof Error ? err.message : '导入失败');
    }
  }

  const allCategories = useMemo(() => {
    const set = new Set<string>(CATEGORIES);
    for (const c of analytics?.byCategory ?? []) set.add(c.category);
    return Array.from(set);
  }, [analytics]);

  return (
    <div className="flex-1 min-w-0 h-full overflow-y-auto">
      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-5 sm:py-8 space-y-5 sm:space-y-6">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
              <CreditCard className="w-6 h-6 text-emerald-500" />
              订阅记录
            </h1>
            <p className="text-xs text-neutral-500 mt-1">
              追踪所有周期性会员/云服务开销，续费前自动通过你配置的 10 大推送渠道提醒
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={displayCurrency}
              onChange={(e) => setDisplayCurrency(e.target.value)}
              title="切换汇总统计币种"
              className="rounded-xl border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-3 py-2 text-xs font-medium"
            >
              {SUPPORTED_CURRENCIES.map((cur) => (
                <option key={cur} value={cur}>
                  统计币种：{cur} ({CURRENCY_SYMBOLS[cur] ?? cur})
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={openFxModal}
              title="配置自定义汇率或同步实时汇率"
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-neutral-200 dark:border-neutral-700 text-xs font-medium hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
            >
              <ArrowLeftRight className="w-3.5 h-3.5 text-indigo-500" />
              汇率
            </button>
            <a
              href={api.exportSubscriptionsUrl('csv')}
              download
              title="导出全部订阅为 CSV 表格"
              className="inline-flex items-center gap-1 px-3 py-2 rounded-xl border border-neutral-200 dark:border-neutral-700 text-xs font-medium hover:bg-neutral-100 dark:hover:bg-neutral-800"
            >
              <Download className="w-3.5 h-3.5" />
              CSV
            </a>
            <a
              href={api.exportSubscriptionsUrl('json')}
              download
              title="导出全部订阅为 JSON 备份"
              className="inline-flex items-center gap-1 px-3 py-2 rounded-xl border border-neutral-200 dark:border-neutral-700 text-xs font-medium hover:bg-neutral-100 dark:hover:bg-neutral-800"
            >
              <Download className="w-3.5 h-3.5" />
              JSON
            </a>
            <button
              type="button"
              onClick={() => importInputRef.current?.click()}
              title="从 JSON 文件批量导入订阅"
              className="inline-flex items-center gap-1 px-3 py-2 rounded-xl border border-neutral-200 dark:border-neutral-700 text-xs font-medium hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              导入
            </button>
            <input
              ref={importInputRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                void handleImportJsonFile(f);
              }}
            />
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 text-sm font-medium hover:opacity-90 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              添加订阅
            </button>
          </div>
        </div>

        {toast && (
          <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 px-4 py-2.5 text-sm text-emerald-800 dark:text-emerald-200">
            {toast}
          </div>
        )}

        {/* Wallos-style KPI Analytics Cards */}
        {analytics && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-4">
                <div className="text-xs text-neutral-500">月均总支出</div>
                <div className="text-2xl font-bold mt-1 tracking-tight">
                  {formatMoney(analytics.monthlyTotal, analytics.displayCurrency)}
                </div>
                <div className="text-[11px] text-neutral-400 mt-1">
                  折合 {analytics.displayCurrency} / 月
                </div>
              </div>

              <div className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-4">
                <div className="text-xs text-neutral-500">年均总支出</div>
                <div className="text-2xl font-bold mt-1 tracking-tight">
                  {formatMoney(analytics.yearlyTotal, analytics.displayCurrency)}
                </div>
                <div className="text-[11px] text-neutral-400 mt-1">
                  近 30 天待扣 {formatMoney(analytics.upcoming30DaysTotal, analytics.displayCurrency)}
                </div>
              </div>

              <div className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-4">
                <div className="text-xs text-neutral-500">活跃订阅</div>
                <div className="text-2xl font-bold mt-1 tracking-tight">{analytics.activeCount}</div>
                <div className="text-[11px] text-neutral-400 mt-1">
                  暂停 {analytics.pausedCount} · 已取消 {analytics.cancelledCount}
                </div>
              </div>

              <div className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-4">
                <div className="text-xs text-neutral-500">7 天内即将续费</div>
                <div
                  className={`text-2xl font-bold mt-1 tracking-tight ${
                    analytics.upcoming7DaysCount > 0 ? 'text-amber-600 dark:text-amber-400' : ''
                  }`}
                >
                  {analytics.upcoming7DaysCount} 项
                </div>
                <div className="text-[11px] text-neutral-400 mt-1">
                  到期前将自动触发多渠道推送
                </div>
              </div>
            </div>

            {/* Category Proportion Bar */}
            {analytics.byCategory.length > 0 && analytics.monthlyTotal > 0 && (
              <div className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-4 space-y-2.5">
                <div className="flex items-center justify-between text-xs font-medium text-neutral-500">
                  <span>分类月均开销占比</span>
                  <span>
                    {analytics.byCurrency
                      .map((c) => `${c.currency}: ${formatMoney(c.monthlyTotal, c.currency)}/月`)
                      .join(' · ')}
                  </span>
                </div>
                <div className="h-2.5 w-full rounded-full overflow-hidden flex bg-neutral-100 dark:bg-neutral-800">
                  {analytics.byCategory.map((cat, idx) => {
                    const pct = Math.max(2, (cat.monthlyTotal / analytics.monthlyTotal) * 100);
                    return (
                      <div
                        key={cat.category}
                        style={{ width: `${pct}%` }}
                        title={`${cat.category}: ${formatMoney(cat.monthlyTotal, analytics.displayCurrency)}/月`}
                        className={`${BAR_COLORS[idx % BAR_COLORS.length]} h-full`}
                      />
                    );
                  })}
                </div>
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
                  {analytics.byCategory.map((cat, idx) => (
                    <span key={cat.category} className="inline-flex items-center gap-1.5 text-neutral-600 dark:text-neutral-300">
                      <span className={`w-2 h-2 rounded-full ${BAR_COLORS[idx % BAR_COLORS.length]}`} />
                      <span>{cat.category}</span>
                      <span className="text-neutral-400">
                        {formatMoney(cat.monthlyTotal, analytics.displayCurrency)}/月 ({cat.count})
                      </span>
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* Historical Payment Ledger & 6-Month Spending Trend */}
            <div className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-neutral-600 dark:text-neutral-300 flex items-center gap-1.5">
                  <BarChart3 className="w-4 h-4 text-emerald-500" />
                  历史实付账单与近 6 月支出趋势 ({displayCurrency})
                </span>
                <button
                  type="button"
                  onClick={() => setShowPaymentsPanel((s) => !s)}
                  className="text-xs text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                >
                  {showPaymentsPanel ? '收起明细' : `查看明细 (${payments.length})`}
                </button>
              </div>
              {monthlyTrend.length > 0 && (
                <div className="grid grid-cols-6 gap-2 items-end h-24 pt-2">
                  {(() => {
                    const maxVal = Math.max(...monthlyTrend.map((m) => m.totalConverted), 1);
                    return monthlyTrend.map((m) => {
                      const pct = m.totalConverted > 0 ? Math.max(10, (m.totalConverted / maxVal) * 100) : 4;
                      return (
                        <div key={m.month} className="flex flex-col items-center gap-1 h-full justify-end">
                          <span className="text-[10px] text-neutral-500 truncate max-w-full">
                            {m.totalConverted > 0 ? formatMoney(m.totalConverted, displayCurrency) : '—'}
                          </span>
                          <div className="w-full max-w-[36px] bg-neutral-100 dark:bg-neutral-800 rounded-t-md h-12 flex items-end overflow-hidden">
                            <div
                              style={{ height: `${pct}%` }}
                              className={`w-full rounded-t-md ${
                                m.totalConverted > 0 ? 'bg-emerald-500' : 'bg-neutral-200 dark:bg-neutral-700'
                              }`}
                            />
                          </div>
                          <span className="text-[10px] text-neutral-400 font-mono">{m.month.slice(5)}月</span>
                        </div>
                      );
                    });
                  })()}
                </div>
              )}
              {showPaymentsPanel && (
                <div className="pt-2 border-t border-neutral-100 dark:border-neutral-800 space-y-1.5">
                  {payments.length === 0 ? (
                    <div className="text-xs text-neutral-400 text-center py-3">
                      暂无实付历史记录（点击订阅卡片上的 ↻ 推进续费或到期自动续费后会自动入账）
                    </div>
                  ) : (
                    payments.map((p) => (
                      <div
                        key={p.id}
                        className="flex flex-wrap items-center justify-between gap-2 text-xs px-3 py-2 rounded-lg bg-neutral-50 dark:bg-neutral-950/60"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span>{p.subscriptionIcon || '💳'}</span>
                          <span className="font-medium truncate">{p.subscriptionName}</span>
                          {p.note && <span className="text-neutral-400">· {p.note}</span>}
                        </div>
                        <div className="flex items-center gap-3 shrink-0">
                          <span className="font-semibold">
                            {formatMoney(p.amount, p.currency)}
                            {p.currency !== displayCurrency && (
                              <span className="text-neutral-400 font-normal ml-1">
                                (≈ {formatMoney(p.amountConverted, displayCurrency)})
                              </span>
                            )}
                          </span>
                          <span className="text-neutral-400">
                            {new Date(p.paidAt).toLocaleDateString('zh-CN')}
                          </span>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Filter & Sort Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ['all', '全部'],
                ['active', '活跃'],
                ['paused', '已暂停'],
                ['cancelled', '已取消'],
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

            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="ml-1 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-2.5 py-1.5 text-xs"
            >
              <option value="all">全部分类</option>
              {allCategories.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            <div className="relative flex-1 sm:flex-initial">
              <Search className="w-3.5 h-3.5 text-neutral-400 absolute left-2.5 top-2" />
              <input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="筛选订阅..."
                className="w-full sm:w-40 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-transparent pl-8 pr-2.5 py-1.5 text-xs"
              />
            </div>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as 'renewal' | 'price' | 'name')}
              className="rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-2.5 py-1.5 text-xs"
            >
              <option value="renewal">按即将续费排序</option>
              <option value="price">按月均费用降序</option>
              <option value="name">按名称排序</option>
            </select>
          </div>
        </div>

        {/* Subscription Cards List */}
        {loading ? (
          <div className="py-16 text-center text-sm text-neutral-400">加载订阅列表...</div>
        ) : visibleItems.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-neutral-300 dark:border-neutral-800 py-16 text-center">
            <CreditCard className="w-8 h-8 text-neutral-300 mx-auto mb-2" />
            <div className="text-sm font-medium text-neutral-600 dark:text-neutral-300">
              还没有订阅记录
            </div>
            <p className="text-xs text-neutral-400 mt-1">
              点击右上角「添加订阅」，内置 ChatGPT / Cloudflare / Spotify / iCloud 等快捷模板。
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {visibleItems.map((sub) => {
              const dueUrgent = sub.status === 'active' && sub.daysUntilRenewal <= 3;
              const dueSoon = sub.status === 'active' && sub.daysUntilRenewal > 3 && sub.daysUntilRenewal <= 7;

              return (
                <div
                  key={sub.id}
                  className={`rounded-2xl border bg-white dark:bg-neutral-900 p-4 transition ${
                    dueUrgent
                      ? 'border-rose-300 dark:border-rose-900'
                      : 'border-neutral-200 dark:border-neutral-800'
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="flex items-start gap-3 min-w-0 flex-1">
                      <div className="w-11 h-11 rounded-xl bg-neutral-100 dark:bg-neutral-800 flex items-center justify-center text-2xl shrink-0">
                        {sub.icon || '💳'}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3
                            className={`font-semibold text-base ${
                              sub.status !== 'active' ? 'line-through text-neutral-400' : ''
                            }`}
                          >
                            {sub.name}
                          </h3>
                          <span className="px-2 py-0.5 rounded-full text-[11px] bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300">
                            {sub.category}
                          </span>
                          {sub.paymentMethod && (
                            <span className="px-2 py-0.5 rounded-full text-[11px] bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300">
                              {sub.paymentMethod}
                            </span>
                          )}
                          {sub.status === 'active' ? (
                            <span
                              className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
                                dueUrgent
                                  ? 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
                                  : dueSoon
                                    ? 'bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300'
                                    : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                              }`}
                            >
                              {sub.daysUntilRenewal <= 0
                                ? '今日扣费'
                                : `${sub.daysUntilRenewal} 天后续费`}
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 rounded-full text-[11px] bg-neutral-200 dark:bg-neutral-800 text-neutral-500">
                              {sub.status === 'paused' ? '已暂停' : '已取消'}
                            </span>
                          )}
                        </div>

                        {sub.notes && (
                          <p className="text-xs text-neutral-500 mt-1 line-clamp-2">{sub.notes}</p>
                        )}

                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-2.5 text-xs text-neutral-500">
                          <span className="inline-flex items-center gap-1">
                            <CalendarClock className="w-3.5 h-3.5" />
                            下次扣费：{new Date(sub.nextBillingAt).toLocaleDateString('zh-CN')}
                            {sub.autoRenew ? '（自动续费）' : '（手动续费）'}
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <Bell className="w-3.5 h-3.5" />
                            {sub.notifyEnabled
                              ? `提前 ${sub.notifyDaysBefore} 天 ${String(sub.notifyHour).padStart(2, '0')}:00 · ${sub.channelIds.length} 渠道`
                              : '提醒已关'}
                          </span>
                          {sub.url && (
                            <a
                              href={sub.url}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-400 hover:underline"
                            >
                              管理后台 <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                          {sub.documentId && (
                            <button
                              type="button"
                              onClick={() => onOpenDoc(sub.documentId!)}
                              className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                            >
                              <FileText className="w-3.5 h-3.5" />
                              {sub.documentTitle || '关联文档'}
                            </button>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Right Price & Action Buttons */}
                    <div className="flex sm:flex-col items-center sm:items-end justify-between w-full sm:w-auto gap-2 shrink-0 pt-2 sm:pt-0 border-t sm:border-t-0 border-neutral-100 dark:border-neutral-800">
                      <div className="sm:text-right">
                        <div className="text-lg font-bold tracking-tight">
                          {formatMoney(sub.price, sub.currency)}
                          <span className="text-xs font-normal text-neutral-500 ml-1">
                            / {formatCycle(sub.billingCycle, sub.billingInterval)}
                          </span>
                        </div>
                        {(sub.currency !== displayCurrency || sub.billingCycle !== 'monthly' || sub.billingInterval !== 1) && (
                          <div className="text-[11px] text-neutral-400">
                            折合 {formatMoney(sub.monthlyCostConverted, displayCurrency)} / 月
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          title="已续费（推进到下个周期）"
                          onClick={() => void handleRenew(sub)}
                          className="p-1.5 rounded-lg text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 cursor-pointer"
                        >
                          <RefreshCw className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          title={sub.status === 'active' ? '暂停订阅' : '恢复订阅'}
                          onClick={() => void handleTogglePause(sub)}
                          className="p-1.5 rounded-lg text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
                        >
                          {sub.status === 'active' ? (
                            <PauseCircle className="w-4 h-4" />
                          ) : (
                            <PlayCircle className="w-4 h-4 text-emerald-500" />
                          )}
                        </button>
                        <button
                          type="button"
                          title="编辑订阅"
                          onClick={() => openEditModal(sub)}
                          className="p-1.5 rounded-lg text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          title="立即测试推送续费提醒"
                          onClick={() => void handleTriggerNow(sub)}
                          className="p-1.5 rounded-lg text-indigo-600 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 cursor-pointer"
                        >
                          <Play className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          title="查看推送投递日志"
                          onClick={() => void openLogs(sub.id)}
                          className="p-1.5 rounded-lg text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
                        >
                          <History className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          title="删除订阅"
                          onClick={() => void handleDelete(sub)}
                          className="p-1.5 rounded-lg text-neutral-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Delivery Audit Logs Drawer */}
                  {logsForId === sub.id && (
                    <div className="mt-4 pt-3 border-t border-neutral-200 dark:border-neutral-800">
                      <div className="text-xs font-semibold text-neutral-500 mb-2">续费提醒投递记录</div>
                      {logsLoading ? (
                        <div className="text-xs text-neutral-400">加载日志中...</div>
                      ) : logs.length === 0 ? (
                        <div className="text-xs text-neutral-400">暂无投递记录（点击 ▶ 可立即测试发送）</div>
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
        )}
      </div>

      {/* Create / Edit Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-4">
          <div className="w-full max-w-xl rounded-2xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-xl overflow-hidden max-h-[92vh] flex flex-col">
            <div className="px-5 py-4 border-b border-neutral-200 dark:border-neutral-800 flex items-center justify-between">
              <span className="font-semibold">{editingId ? '编辑订阅记录' : '添加新订阅'}</span>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="p-1 rounded-lg hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="p-5 space-y-4 overflow-y-auto">
              {!editingId && (
                <div>
                  <div className="text-[11px] font-medium text-neutral-400 mb-1.5">常用服务快捷模板</div>
                  <div className="flex flex-wrap gap-1.5">
                    {QUICK_TEMPLATES.map((tpl) => (
                      <button
                        key={tpl.name}
                        type="button"
                        onClick={() => applyTemplate(tpl)}
                        className="px-2.5 py-1 rounded-lg text-xs border border-neutral-200 dark:border-neutral-700 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
                      >
                        {tpl.icon} {tpl.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {formError && (
                <div className="rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 px-3 py-2 text-xs text-red-700 dark:text-red-300">
                  {formError}
                </div>
              )}

              <div className="grid grid-cols-5 gap-3">
                <div>
                  <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                    图标
                  </label>
                  <input
                    value={icon}
                    onChange={(e) => setIcon(e.target.value)}
                    maxLength={8}
                    className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-center text-base"
                  />
                </div>
                <div className="col-span-4">
                  <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                    订阅名称 *
                  </label>
                  <input
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="例如：ChatGPT Plus、阿里云服务器"
                    className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                    单周期金额 *
                  </label>
                  <input
                    required
                    type="number"
                    step="0.01"
                    min="0"
                    value={price}
                    onChange={(e) => setPrice(e.target.value)}
                    className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                    币种
                  </label>
                  <select
                    value={currency}
                    onChange={(e) => setCurrency(e.target.value)}
                    className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-3 py-2 text-sm"
                  >
                    {SUPPORTED_CURRENCIES.map((c) => (
                      <option key={c} value={c}>
                        {c} ({CURRENCY_SYMBOLS[c] ?? c})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                    下次扣费日期 *
                  </label>
                  <input
                    required
                    type="date"
                    value={nextBillingDate}
                    onChange={(e) => setNextBillingDate(e.target.value)}
                    className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                    计费间隔
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={365}
                    value={billingInterval}
                    onChange={(e) => setBillingInterval(Math.max(1, Number(e.target.value) || 1))}
                    className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                    计费单位
                  </label>
                  <select
                    value={billingCycle}
                    onChange={(e) => setBillingCycle(e.target.value as BillingCycle)}
                    className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-3 py-2 text-sm"
                  >
                    <option value="monthly">月</option>
                    <option value="yearly">年</option>
                    <option value="weekly">周</option>
                    <option value="daily">天</option>
                  </select>
                </div>
                <div className="flex items-end pb-2">
                  <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoRenew}
                      onChange={(e) => setAutoRenew(e.target.checked)}
                    />
                    到期自动续期
                  </label>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                    分类
                  </label>
                  <input
                    list="docat-sub-categories"
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-sm"
                  />
                  <datalist id="docat-sub-categories">
                    {CATEGORIES.map((c) => (
                      <option key={c} value={c} />
                    ))}
                  </datalist>
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                    支付方式（可选）
                  </label>
                  <input
                    list="docat-sub-payments"
                    value={paymentMethod}
                    onChange={(e) => setPaymentMethod(e.target.value)}
                    placeholder="如：支付宝、招商 Visa"
                    className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-sm"
                  />
                  <datalist id="docat-sub-payments">
                    {PAYMENT_METHODS.map((m) => (
                      <option key={m} value={m} />
                    ))}
                  </datalist>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                    官网 / 管理地址（可选）
                  </label>
                  <input
                    type="url"
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                    placeholder="https://..."
                    className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-sm"
                  />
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
                <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                  备注（可选，如绑定账号/套餐详情）
                </label>
                <input
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="推送续费提醒时会一并展示"
                  className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-sm"
                />
              </div>

              {/* Renewal Push Notification Section */}
              <div className="rounded-xl border border-indigo-200/80 dark:border-indigo-900 bg-indigo-50/40 dark:bg-indigo-950/20 p-3.5 space-y-3">
                <label className="flex items-center gap-2 text-xs font-semibold text-indigo-800 dark:text-indigo-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={notifyEnabled}
                    onChange={(e) => setNotifyEnabled(e.target.checked)}
                  />
                  <Bell className="w-3.5 h-3.5" />
                  开启续费前多渠道推送提醒
                </label>

                {notifyEnabled && (
                  <>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] text-neutral-500 mb-1">提前提醒天数</label>
                        <input
                          type="number"
                          min={0}
                          max={60}
                          value={notifyDaysBefore}
                          onChange={(e) => setNotifyDaysBefore(Math.max(0, Math.min(60, Number(e.target.value) || 0)))}
                          className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-2.5 py-1.5 text-sm"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-neutral-500 mb-1">推送时刻（本地整点）</label>
                        <select
                          value={notifyHour}
                          onChange={(e) => setNotifyHour(Number(e.target.value))}
                          className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-2.5 py-1.5 text-sm"
                        >
                          {Array.from({ length: 24 }, (_, h) => (
                            <option key={h} value={h}>
                              {String(h).padStart(2, '0')}:00
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div>
                      <div className="text-[11px] text-neutral-500 mb-1.5">选择推送渠道</div>
                      {channels.length === 0 ? (
                        <div className="text-xs text-amber-700 dark:text-amber-300 flex flex-wrap items-center justify-between gap-2">
                          <span>尚未配置推送渠道，请先前往「设置 → 推送渠道」添加飞书/钉钉/企微/TG/Bark/Email/Webhook 等。</span>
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
                                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs cursor-pointer ${
                                  checked
                                    ? 'border-indigo-500 bg-indigo-100/70 dark:bg-indigo-950/60 text-indigo-800 dark:text-indigo-200'
                                    : 'border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900'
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
                  </>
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
                  {submitting ? '保存中...' : '保存订阅'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Custom FX Rates Modal */}
      {fxModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-4">
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-neutral-200 dark:border-neutral-800 flex items-center justify-between">
              <span className="font-semibold text-sm flex items-center gap-2">
                <ArrowLeftRight className="w-4 h-4 text-indigo-500" />
                自定义汇率配置（以 1 USD 为基准）
              </span>
              <button
                type="button"
                onClick={() => setFxModalOpen(false)}
                className="p-1 rounded-lg hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveFxRates} className="p-5 space-y-4">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="text-neutral-500">可点击一键同步实时参考汇率，或手动微调</span>
                <button
                  type="button"
                  disabled={fxBusy}
                  onClick={() => void handleSyncFxRates()}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 font-medium hover:bg-indigo-100 dark:hover:bg-indigo-950 disabled:opacity-50 cursor-pointer shrink-0"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${fxBusy ? 'animate-spin' : ''}`} />
                  同步实时汇率
                </button>
              </div>

              <div className="grid grid-cols-2 gap-3 max-h-64 overflow-y-auto pr-1">
                {SUPPORTED_CURRENCIES.map((cur) => (
                  <div key={cur}>
                    <label className="block text-[11px] font-medium text-neutral-500 mb-1">
                      1 USD = ? {cur} ({CURRENCY_SYMBOLS[cur] ?? cur})
                    </label>
                    <input
                      type="number"
                      step="0.0001"
                      min="0.0001"
                      disabled={cur === 'USD'}
                      value={fxDraft[cur] ?? ''}
                      onChange={(e) => setFxDraft((prev) => ({ ...prev, [cur]: e.target.value }))}
                      className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent px-2.5 py-1.5 text-xs font-mono disabled:opacity-60"
                    />
                  </div>
                ))}
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-neutral-100 dark:border-neutral-800">
                <button
                  type="button"
                  disabled={fxBusy}
                  onClick={() => void handleResetFxRates()}
                  className="text-xs text-neutral-500 hover:text-red-600 cursor-pointer"
                >
                  恢复默认汇率
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setFxModalOpen(false)}
                    className="px-3 py-1.5 rounded-lg text-xs border border-neutral-200 dark:border-neutral-700 cursor-pointer"
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    disabled={fxBusy}
                    className="px-4 py-1.5 rounded-lg text-xs font-medium bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 disabled:opacity-50 cursor-pointer"
                  >
                    保存汇率
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
