import {
  CURRENCY_SYMBOLS,
  type ChannelSummary,
  type DocumentTreeNode,
  type ReminderItem,
  type SubscriptionAnalytics,
  type SubscriptionItem,
  type TagSummary,
  type UserProfile,
} from '@docat/shared';
import {
  ArrowRight,
  Bell,
  CalendarClock,
  Check,
  Clock,
  CreditCard,
  FilePlus2,
  FileText,
  Globe,
  Search,
  Send,
  Sparkles,
  Star,
  Tag,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import type { ActiveTab } from '../lib/route';

interface HomeViewProps {
  user: UserProfile;
  tree: DocumentTreeNode[];
  tags: TagSummary[];
  channels: ChannelSummary[];
  onOpenDoc: (docId: string) => void;
  onCreateDoc: () => void;
  onOpenSearch: (initialQuery?: string) => void;
  onSelectTag: (tag: string) => void;
  onNavigateTab: (tab: Exclude<ActiveTab, 'doc'>) => void;
  onOpenChannelSettings: () => void;
  onOpenPublishedSettings?: () => void;
}

interface AiPreviewAction {
  id: string;
  label: string;
  desc: string;
  ctaLabel: string;
  runFallback: () => void;
}

function getGreeting(): string {
  const h = new Date().getHours();
  if (h < 6) return '夜深了';
  if (h < 12) return '早上好';
  if (h < 14) return '中午好';
  if (h < 18) return '下午好';
  return '晚上好';
}

function formatRelativeTime(ms: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return '刚刚';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 7) return `${diffDay} 天前`;
  return new Date(ms).toLocaleDateString('zh-CN');
}

function formatMoney(amount: number, currency: string): string {
  const sym = CURRENCY_SYMBOLS[currency] ?? `${currency} `;
  return `${sym}${amount.toFixed(2)}`;
}

export function HomeView({
  user,
  tree,
  tags,
  channels,
  onOpenDoc,
  onCreateDoc,
  onOpenSearch,
  onSelectTag,
  onNavigateTab,
  onOpenChannelSettings,
  onOpenPublishedSettings,
}: HomeViewProps) {
  const [reminders, setReminders] = useState<ReminderItem[]>([]);
  const [subscriptions, setSubscriptions] = useState<SubscriptionItem[]>([]);
  const [subAnalytics, setSubAnalytics] = useState<SubscriptionAnalytics | null>(null);
  const [loadingWidgets, setLoadingWidgets] = useState(true);

  // Command / Future AI Hub state
  const [commandInput, setCommandInput] = useState('');
  const [selectedAiPreview, setSelectedAiPreview] = useState<string | null>(null);

  const loadWidgets = useCallback(async () => {
    setLoadingWidgets(true);
    try {
      const [remRes, subRes] = await Promise.all([
        api.getReminders({ status: 'active' }),
        api.getSubscriptions({ status: 'active', currency: 'CNY' }),
      ]);
      setReminders(remRes.items);
      setSubscriptions(subRes.items);
      setSubAnalytics(subRes.analytics);
    } catch {
      // Non-blocking: home overview stays usable even if one widget fails
    } finally {
      setLoadingWidgets(false);
    }
  }, []);

  useEffect(() => {
    void loadWidgets();
  }, [loadWidgets]);

  const docById = useMemo(() => {
    const map = new Map<string, DocumentTreeNode>();
    for (const d of tree) map.set(d.id, d);
    return map;
  }, [tree]);

  function getBreadcrumb(doc: DocumentTreeNode): string | null {
    const trail: string[] = [];
    let parentId = doc.parentId;
    let guard = 0;
    while (parentId && guard < 6) {
      const parent = docById.get(parentId);
      if (!parent) break;
      trail.unshift(parent.title);
      parentId = parent.parentId;
      guard++;
    }
    return trail.length > 0 ? trail.join(' / ') : null;
  }

  const activeTree = useMemo(() => tree.filter((d) => !d.isArchived), [tree]);
  const recentDocs = useMemo(
    () => [...activeTree].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 6),
    [activeTree],
  );
  const favorites = useMemo(() => activeTree.filter((d) => d.isFavorite), [activeTree]);
  const publishedCount = useMemo(() => tree.filter((d) => d.isPublished).length, [tree]);
  const enabledChannelsCount = useMemo(() => channels.filter((c) => c.isEnabled).length, [channels]);
  const errorChannelsCount = useMemo(() => channels.filter((c) => Boolean(c.lastError)).length, [channels]);

  const upcomingReminders = useMemo(
    () =>
      [...reminders]
        .sort((a, b) => (a.nextTriggerAt ?? a.startAt) - (b.nextTriggerAt ?? b.startAt))
        .slice(0, 5),
    [reminders],
  );

  const upcomingSubscriptions = useMemo(
    () => [...subscriptions].sort((a, b) => a.nextBillingAt - b.nextBillingAt).slice(0, 5),
    [subscriptions],
  );

  const aiPreviewActions: AiPreviewAction[] = [
    {
      id: 'qa',
      label: '知识库智能问答',
      desc: '未来接入 AI 后，可直接基于你的全部 Markdown 笔记进行跨文档检索与引用回答（Workers AI / Vectorize RAG）。',
      ctaLabel: '先使用全文检索',
      runFallback: () => onOpenSearch(commandInput.trim() || undefined),
    },
    {
      id: 'summary',
      label: '总结近期笔记',
      desc: '自动提炼最近编辑的文档要点、未勾选待办事项与关键结论，一键生成每日或每周复盘草稿。',
      ctaLabel: recentDocs[0] ? `打开最近文档「${recentDocs[0].title}」` : '新建一篇笔记',
      runFallback: () => (recentDocs[0] ? onOpenDoc(recentDocs[0].id) : onCreateDoc()),
    },
    {
      id: 'schedule',
      label: '自然语言建日程',
      desc: '通过一句话（如“每周五下午 5 点提醒我写周报”）自动解析 RFC 5545 重复规则并创建推送提醒。',
      ctaLabel: '前往日程提醒',
      runFallback: () => onNavigateTab('reminders'),
    },
    {
      id: 'spending',
      label: '分析订阅开销',
      desc: '智能分析周期性服务支出趋势、识别闲置或重复订阅，并给出续费优化建议。',
      ctaLabel: '查看订阅统计',
      runFallback: () => onNavigateTab('subscriptions'),
    },
  ];

  const activeAiPreview = aiPreviewActions.find((a) => a.id === selectedAiPreview) ?? null;

  const todayLabel = useMemo(
    () =>
      new Intl.DateTimeFormat('zh-CN', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        weekday: 'long',
      }).format(new Date()),
    [],
  );

  function handleCommandSubmit(e: FormEvent) {
    e.preventDefault();
    onOpenSearch(commandInput.trim());
  }

  async function handleQuickCompleteReminder(id: string) {
    const updated = await api.completeReminder(id);
    setReminders((prev) =>
      updated.status === 'completed'
        ? prev.filter((r) => r.id !== id)
        : prev.map((r) => (r.id === id ? updated : r)),
    );
  }

  return (
    <div className="flex-1 min-w-0 h-full overflow-y-auto bg-neutral-50/40 dark:bg-neutral-950">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-10 py-5 sm:py-8 space-y-6">
        {/* Hero Greeting & Primary Actions */}
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            <div className="text-xs text-neutral-500 flex flex-wrap items-center gap-2">
              <span>{todayLabel}</span>
              <span className="text-neutral-300 dark:text-neutral-700">·</span>
              <span className="truncate">{user.workspaceName}</span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight mt-1">
              {getGreeting()}，{user.displayName}
            </h1>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onOpenSearch()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 text-xs sm:text-sm font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
            >
              <Search className="w-4 h-4 text-neutral-400" />
              <span>搜索</span>
              <kbd className="hidden sm:inline text-[10px] px-1.5 py-0.5 rounded bg-neutral-100 dark:bg-neutral-800 text-neutral-400">
                Ctrl K
              </kbd>
            </button>
            <button
              type="button"
              onClick={onCreateDoc}
              className="inline-flex items-center gap-1.5 px-3.5 sm:px-4 py-2 rounded-xl bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 text-xs sm:text-sm font-medium hover:opacity-90 cursor-pointer"
            >
              <FilePlus2 className="w-4 h-4" />
              <span>新建文档</span>
            </button>
          </div>
        </header>

        {/* Extensible AI Workspace Hub Slot (Search now + ready for future AI integration) */}
        <section
          aria-label="Docat 智能工作台"
          className="rounded-2xl border border-indigo-200/80 dark:border-indigo-900/60 bg-gradient-to-br from-indigo-50/60 via-white to-white dark:from-indigo-950/30 dark:via-neutral-900 dark:to-neutral-900 p-4 sm:p-5 space-y-3.5 shadow-[0_1px_2px_rgba(0,0,0,0.02)]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-lg bg-indigo-600 text-white flex items-center justify-center shrink-0">
                <Sparkles className="w-4 h-4" />
              </div>
              <span className="text-sm font-semibold">Docat 智能工作台</span>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-indigo-100 text-indigo-700 dark:bg-indigo-950/80 dark:text-indigo-300">
                AI 能力预留区
              </span>
            </div>
            <span className="text-[11px] text-neutral-400">
              当前支持 D1 FTS5 极速检索 · 未来将接入 AI 知识库问答与助手
            </span>
          </div>

          <form onSubmit={handleCommandSubmit} className="flex flex-col sm:flex-row gap-2">
            <div className="relative flex-1 min-w-0">
              <Search className="w-4 h-4 text-neutral-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                value={commandInput}
                onChange={(e) => setCommandInput(e.target.value)}
                placeholder="输入关键词快速搜索笔记内容（后续支持直接向 AI 提问）..."
                className="w-full rounded-xl border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-950 pl-10 pr-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-400"
              />
            </div>
            <button
              type="submit"
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-medium shrink-0 transition cursor-pointer"
            >
              <span>检索知识库</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>

          <div className="flex flex-wrap items-center gap-1.5">
            {aiPreviewActions.map((act) => {
              const active = selectedAiPreview === act.id;
              return (
                <button
                  key={act.id}
                  type="button"
                  onClick={() => setSelectedAiPreview(active ? null : act.id)}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs transition cursor-pointer border ${
                    active
                      ? 'border-indigo-400 bg-indigo-100/70 dark:bg-indigo-950/60 text-indigo-800 dark:text-indigo-200 font-medium'
                      : 'border-neutral-200/80 dark:border-neutral-800 bg-white/80 dark:bg-neutral-900/80 text-neutral-600 dark:text-neutral-300 hover:border-indigo-300 dark:hover:border-indigo-800'
                  }`}
                >
                  <Sparkles className="w-3 h-3 text-indigo-500" />
                  {act.label}
                </button>
              );
            })}
          </div>

          {activeAiPreview && (
            <div className="rounded-xl border border-indigo-200/70 dark:border-indigo-900/70 bg-white/90 dark:bg-neutral-950/70 px-3.5 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="font-semibold text-indigo-700 dark:text-indigo-300">
                  {activeAiPreview.label}（规划接入）
                </div>
                <p className="text-neutral-500 leading-relaxed">{activeAiPreview.desc}</p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={activeAiPreview.runFallback}
                  className="px-3 py-1.5 rounded-lg bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 font-medium hover:opacity-90 cursor-pointer"
                >
                  {activeAiPreview.ctaLabel}
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedAiPreview(null)}
                  aria-label="收起提示"
                  className="p-1 rounded-lg text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}
        </section>

        {/* Workspace KPI Overview Cards */}
        <section className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-4 hover:border-neutral-300 dark:hover:border-neutral-700 transition">
            <button
              type="button"
              onClick={() => (recentDocs[0] ? onOpenDoc(recentDocs[0].id) : onCreateDoc())}
              className="w-full text-left cursor-pointer"
            >
              <div className="flex items-center justify-between text-xs text-neutral-500">
                <span>知识库文档</span>
                <FileText className="w-4 h-4 text-neutral-400" />
              </div>
              <div className="text-2xl font-bold tracking-tight mt-1.5">{activeTree.length}</div>
            </button>
            <div className="text-[11px] text-neutral-400 mt-1 flex items-center gap-1.5 truncate">
              {onOpenPublishedSettings ? (
                <button
                  type="button"
                  onClick={onOpenPublishedSettings}
                  className="text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer"
                >
                  已发布 {publishedCount} 篇
                </button>
              ) : (
                <span>已发布 {publishedCount} 篇</span>
              )}
              <span>· 收藏 {favorites.length} 篇</span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => onNavigateTab('reminders')}
            className="text-left rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-4 hover:border-indigo-300 dark:hover:border-indigo-800 transition cursor-pointer"
          >
            <div className="flex items-center justify-between text-xs text-neutral-500">
              <span>进行中日程</span>
              <Bell className="w-4 h-4 text-indigo-500" />
            </div>
            <div className="text-2xl font-bold tracking-tight mt-1.5">
              {loadingWidgets ? '—' : reminders.length}
            </div>
            <div className="text-[11px] text-neutral-400 mt-1 truncate">
              {upcomingReminders[0]?.nextTriggerAt
                ? `下次：${new Date(upcomingReminders[0].nextTriggerAt).toLocaleString('zh-CN', {
                    month: 'numeric',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                  })}`
                : '暂无待触发提醒'}
            </div>
          </button>

          <button
            type="button"
            onClick={() => onNavigateTab('subscriptions')}
            className="text-left rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-4 hover:border-rose-300 dark:hover:border-rose-800 transition cursor-pointer"
          >
            <div className="flex items-center justify-between text-xs text-neutral-500">
              <span>月均订阅开销</span>
              <CreditCard className="w-4 h-4 text-rose-500" />
            </div>
            <div className="text-2xl font-bold tracking-tight mt-1.5 truncate">
              {subAnalytics ? formatMoney(subAnalytics.monthlyTotal, subAnalytics.displayCurrency) : '—'}
            </div>
            <div className="text-[11px] text-neutral-400 mt-1 truncate">
              {subAnalytics
                ? subAnalytics.upcoming7DaysCount > 0
                  ? `7 天内即将续费 ${subAnalytics.upcoming7DaysCount} 项`
                  : `活跃订阅 ${subAnalytics.activeCount} 项`
                : '加载订阅统计...'}
            </div>
          </button>

          <button
            type="button"
            onClick={onOpenChannelSettings}
            className="text-left rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-4 hover:border-emerald-300 dark:hover:border-emerald-800 transition cursor-pointer"
          >
            <div className="flex items-center justify-between text-xs text-neutral-500">
              <span>推送渠道</span>
              <Send className="w-4 h-4 text-emerald-500" />
            </div>
            <div className="text-2xl font-bold tracking-tight mt-1.5">
              {enabledChannelsCount}
              <span className="text-sm font-normal text-neutral-400 ml-1">/ {channels.length}</span>
            </div>
            <div className="text-[11px] text-neutral-400 mt-1 truncate">
              {errorChannelsCount > 0 ? (
                <span className="text-red-500 font-medium">{errorChannelsCount} 个渠道投递异常</span>
              ) : channels.length === 0 ? (
                '点击前往设置配置渠道'
              ) : user.quietHours?.enabled ? (
                `免打扰 ${user.quietHours.start}–${user.quietHours.end}`
              ) : (
                '免打扰未开启'
              )}
            </div>
          </button>
        </section>

        {/* Main Two-Column Overview */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Left Column: Recent Documents & Favorites */}
          <div className="lg:col-span-7 space-y-5">
            {/* Recent Documents */}
            <section className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 overflow-hidden">
              <div className="px-5 py-3.5 border-b border-neutral-100 dark:border-neutral-800 flex items-center justify-between">
                <span className="text-sm font-semibold flex items-center gap-2">
                  <Clock className="w-4 h-4 text-neutral-400" />
                  最近更新的文档
                </span>
                <button
                  type="button"
                  onClick={onCreateDoc}
                  className="text-xs text-indigo-600 dark:text-indigo-400 hover:underline font-medium cursor-pointer"
                >
                  + 新建文档
                </button>
              </div>

              {recentDocs.length === 0 ? (
                <div className="py-12 px-4 text-center">
                  <div className="text-3xl mb-2">📝</div>
                  <div className="text-sm font-medium text-neutral-700 dark:text-neutral-200">
                    工作区还是空的
                  </div>
                  <p className="text-xs text-neutral-400 mt-1">
                    创建你的第一篇 Markdown 文档，支持多级目录、双向链接与公开分享。
                  </p>
                  <button
                    type="button"
                    onClick={onCreateDoc}
                    className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 text-xs font-medium hover:opacity-90 cursor-pointer"
                  >
                    <FilePlus2 className="w-3.5 h-3.5" />
                    新建第一篇文档
                  </button>
                </div>
              ) : (
                <div className="divide-y divide-neutral-100 dark:divide-neutral-800">
                  {recentDocs.map((doc) => {
                    const crumb = getBreadcrumb(doc);
                    return (
                      <button
                        key={doc.id}
                        type="button"
                        onClick={() => onOpenDoc(doc.id)}
                        className="w-full text-left px-5 py-3 hover:bg-neutral-50 dark:hover:bg-neutral-800/50 transition flex items-center justify-between gap-3 cursor-pointer"
                      >
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                          <span className="text-lg shrink-0">{doc.icon || '📄'}</span>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="text-sm font-medium truncate">{doc.title}</span>
                              {doc.isFavorite && (
                                <Star className="w-3 h-3 text-amber-500 fill-amber-500 shrink-0" />
                              )}
                              {doc.isPublished && (
                                <Globe className="w-3 h-3 text-emerald-500 shrink-0" />
                              )}
                            </div>
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-0.5 text-[11px] text-neutral-400">
                              {crumb && <span className="truncate max-w-[220px]">{crumb}</span>}
                              {doc.tags.slice(0, 2).map((t) => (
                                <span key={t} className="text-neutral-500 dark:text-neutral-400">
                                  #{t}
                                </span>
                              ))}
                            </div>
                          </div>
                        </div>
                        <span className="text-[11px] text-neutral-400 shrink-0">
                          {formatRelativeTime(doc.updatedAt)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Favorites Quick Access */}
            {favorites.length > 0 && (
              <section className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-5 space-y-3">
                <div className="text-sm font-semibold flex items-center gap-2">
                  <Star className="w-4 h-4 text-amber-500 fill-amber-500" />
                  我的收藏 ({favorites.length})
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {favorites.slice(0, 6).map((fav) => (
                    <button
                      key={fav.id}
                      type="button"
                      onClick={() => onOpenDoc(fav.id)}
                      className="text-left px-3.5 py-2.5 rounded-xl border border-neutral-200/80 dark:border-neutral-800 hover:border-amber-300 dark:hover:border-amber-800 hover:bg-amber-50/30 dark:hover:bg-amber-950/15 transition flex items-center gap-2.5 cursor-pointer"
                    >
                      <span className="text-base shrink-0">{fav.icon || '📄'}</span>
                      <span className="text-sm font-medium truncate flex-1">{fav.title}</span>
                    </button>
                  ))}
                </div>
              </section>
            )}
          </div>

          {/* Right Column: Upcoming Reminders, Renewals & Tags */}
          <div className="lg:col-span-5 space-y-5">
            {/* Upcoming Reminders */}
            <section className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 overflow-hidden">
              <div className="px-5 py-3.5 border-b border-neutral-100 dark:border-neutral-800 flex items-center justify-between">
                <span className="text-sm font-semibold flex items-center gap-2">
                  <Bell className="w-4 h-4 text-indigo-500" />
                  近期日程提醒
                </span>
                <button
                  type="button"
                  onClick={() => onNavigateTab('reminders')}
                  className="text-xs text-neutral-500 hover:text-neutral-900 dark:hover:text-white inline-flex items-center gap-0.5 cursor-pointer"
                >
                  全部 <ArrowRight className="w-3 h-3" />
                </button>
              </div>

              {loadingWidgets ? (
                <div className="py-8 text-center text-xs text-neutral-400">加载日程中...</div>
              ) : upcomingReminders.length === 0 ? (
                <div className="py-8 px-4 text-center text-xs text-neutral-400">
                  暂无进行中的日程提醒
                </div>
              ) : (
                <div className="divide-y divide-neutral-100 dark:divide-neutral-800">
                  {upcomingReminders.map((rem) => (
                    <div
                      key={rem.id}
                      className="px-5 py-3 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span
                            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                              rem.priority === 'high'
                                ? 'bg-red-500'
                                : rem.priority === 'low'
                                  ? 'bg-neutral-400'
                                  : 'bg-indigo-500'
                            }`}
                          />
                          <span className="text-sm font-medium truncate">{rem.title}</span>
                        </div>
                        <div className="text-[11px] text-neutral-400 mt-0.5 pl-3.5">
                          {rem.nextTriggerAt
                            ? new Date(rem.nextTriggerAt).toLocaleString('zh-CN')
                            : new Date(rem.startAt).toLocaleString('zh-CN')}
                        </div>
                      </div>
                      <button
                        type="button"
                        title="标记完成"
                        onClick={() => void handleQuickCompleteReminder(rem.id)}
                        className="p-1.5 rounded-lg text-neutral-400 hover:text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 shrink-0 cursor-pointer"
                      >
                        <Check className="w-4 h-4" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Upcoming Subscription Renewals */}
            <section className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 overflow-hidden">
              <div className="px-5 py-3.5 border-b border-neutral-100 dark:border-neutral-800 flex items-center justify-between">
                <span className="text-sm font-semibold flex items-center gap-2">
                  <CalendarClock className="w-4 h-4 text-rose-500" />
                  即将续费订阅
                </span>
                <button
                  type="button"
                  onClick={() => onNavigateTab('subscriptions')}
                  className="text-xs text-neutral-500 hover:text-neutral-900 dark:hover:text-white inline-flex items-center gap-0.5 cursor-pointer"
                >
                  管理 <ArrowRight className="w-3 h-3" />
                </button>
              </div>

              {loadingWidgets ? (
                <div className="py-8 text-center text-xs text-neutral-400">加载订阅中...</div>
              ) : upcomingSubscriptions.length === 0 ? (
                <div className="py-8 px-4 text-center text-xs text-neutral-400">
                  暂无活跃的周期订阅
                </div>
              ) : (
                <div className="divide-y divide-neutral-100 dark:divide-neutral-800">
                  {upcomingSubscriptions.map((sub) => {
                    const urgent = sub.daysUntilRenewal <= 3;
                    const soon = sub.daysUntilRenewal > 3 && sub.daysUntilRenewal <= 7;
                    return (
                      <div
                        key={sub.id}
                        className="px-5 py-3 flex items-center justify-between gap-3"
                      >
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          <span className="text-base shrink-0">{sub.icon || '💳'}</span>
                          <div className="min-w-0">
                            <div className="text-sm font-medium truncate">{sub.name}</div>
                            <div className="text-[11px] text-neutral-400">
                              {new Date(sub.nextBillingAt).toLocaleDateString('zh-CN')} ·{' '}
                              {formatMoney(sub.price, sub.currency)}
                            </div>
                          </div>
                        </div>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[11px] font-medium shrink-0 ${
                            urgent
                              ? 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
                              : soon
                                ? 'bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300'
                                : 'bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-400'
                          }`}
                        >
                          {sub.daysUntilRenewal <= 0 ? '今日扣费' : `${sub.daysUntilRenewal} 天后`}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Tags Quick Filter */}
            {tags.length > 0 && (
              <section className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-5 space-y-2.5">
                <div className="text-sm font-semibold flex items-center gap-2">
                  <Tag className="w-4 h-4 text-neutral-400" />
                  常用标签
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {tags.slice(0, 14).map((t) => (
                    <button
                      key={t.tag}
                      type="button"
                      onClick={() => onSelectTag(t.tag)}
                      className="px-2.5 py-1 rounded-full text-xs bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300 hover:bg-indigo-100 dark:hover:bg-indigo-950/60 hover:text-indigo-700 dark:hover:text-indigo-300 transition cursor-pointer"
                    >
                      #{t.tag} <span className="opacity-60">{t.count}</span>
                    </button>
                  ))}
                </div>
              </section>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
