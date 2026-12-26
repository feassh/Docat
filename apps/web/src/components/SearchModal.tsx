import { CURRENCY_SYMBOLS, type TagSummary } from '@docat/shared';
import { Bell, CreditCard, FileText, Search, Tag, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api';

interface SearchModalProps {
  initialQuery?: string;
  initialTag?: string;
  tags: TagSummary[];
  onClose: () => void;
  onSelectDoc: (docId: string) => void;
  onNavigateTab?: (tab: 'reminders' | 'subscriptions') => void;
}

interface DocResult {
  id: string;
  title: string;
  icon: string | null;
  excerpt: string | null;
  tags: string[];
  updatedAt: number;
}

interface ReminderResult {
  id: string;
  title: string;
  description: string | null;
  status: string;
  nextTriggerAt: number | null;
  documentId: string | null;
}

interface SubscriptionResult {
  id: string;
  name: string;
  icon: string | null;
  price: number;
  currency: string;
  category: string;
  status: string;
  nextBillingAt: number;
}

type FlatItem =
  | { kind: 'doc'; data: DocResult }
  | { kind: 'reminder'; data: ReminderResult }
  | { kind: 'subscription'; data: SubscriptionResult };

export function SearchModal({
  initialQuery = '',
  initialTag = '',
  tags,
  onClose,
  onSelectDoc,
  onNavigateTab,
}: SearchModalProps) {
  const [query, setQuery] = useState(initialQuery);
  const [selectedTag, setSelectedTag] = useState(initialTag);
  const [docs, setDocs] = useState<DocResult[]>([]);
  const [reminders, setReminders] = useState<ReminderResult[]>([]);
  const [subscriptions, setSubscriptions] = useState<SubscriptionResult[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed && !selectedTag) {
      setDocs([]);
      setReminders([]);
      setSubscriptions([]);
      setActiveIndex(0);
      return;
    }
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await api.searchDocuments(trimmed, selectedTag || undefined);
        setDocs(res.items ?? []);
        setReminders(res.reminders ?? []);
        setSubscriptions(res.subscriptions ?? []);
        setActiveIndex(0);
      } finally {
        setLoading(false);
      }
    }, 180);
    return () => clearTimeout(timer);
  }, [query, selectedTag]);

  const flatItems = useMemo<FlatItem[]>(() => {
    const out: FlatItem[] = [];
    for (const d of docs) out.push({ kind: 'doc', data: d });
    for (const r of reminders) out.push({ kind: 'reminder', data: r });
    for (const s of subscriptions) out.push({ kind: 'subscription', data: s });
    return out;
  }, [docs, reminders, subscriptions]);

  function activateItem(item: FlatItem) {
    if (item.kind === 'doc') {
      onSelectDoc(item.data.id);
    } else if (item.kind === 'reminder') {
      onNavigateTab?.('reminders');
    } else {
      onNavigateTab?.('subscriptions');
    }
    onClose();
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      return;
    }
    if (flatItems.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((i) => (i + 1) % flatItems.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((i) => (i - 1 + flatItems.length) % flatItems.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = flatItems[Math.min(activeIndex, flatItems.length - 1)];
      if (target) activateItem(target);
    }
  }

  let cursorIndex = 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[10vh] bg-black/40 backdrop-blur-xs p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl rounded-2xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 px-4 py-3 border-b border-neutral-200 dark:border-neutral-800">
          <Search className="w-4 h-4 text-neutral-400 shrink-0" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="全局搜索文档、日程提醒、订阅记录（↑↓ 选择，Enter 打开）..."
            className="flex-1 bg-transparent text-sm focus:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tag Filter Pills */}
        {tags.length > 0 && (
          <div className="px-4 py-2 border-b border-neutral-100 dark:border-neutral-800/80 flex flex-wrap items-center gap-1.5">
            <Tag className="w-3.5 h-3.5 text-neutral-400 mr-0.5" />
            {tags.slice(0, 12).map((t) => {
              const active = selectedTag === t.tag;
              return (
                <button
                  key={t.tag}
                  type="button"
                  onClick={() => setSelectedTag(active ? '' : t.tag)}
                  className={`px-2 py-0.5 rounded-full text-[11px] font-medium cursor-pointer transition ${
                    active
                      ? 'bg-indigo-600 text-white'
                      : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200 dark:hover:bg-neutral-700'
                  }`}
                >
                  #{t.tag} ({t.count})
                </button>
              );
            })}
          </div>
        )}

        <div className="max-h-[26rem] overflow-y-auto p-2 space-y-2">
          {!query.trim() && !selectedTag ? (
            <div className="py-10 text-center text-xs text-neutral-400">
              输入关键词跨模块检索文档、日程提醒与订阅，或点选上方标签筛选
            </div>
          ) : loading ? (
            <div className="py-10 text-center text-xs text-neutral-400">搜索中...</div>
          ) : flatItems.length === 0 ? (
            <div className="py-10 text-center text-xs text-neutral-400">未找到匹配内容</div>
          ) : (
            <>
              {/* Documents Section */}
              {docs.length > 0 && (
                <div>
                  <div className="px-3 py-1 text-[11px] font-semibold uppercase tracking-wider text-neutral-400 flex items-center gap-1.5">
                    <FileText className="w-3 h-3" />
                    知识库文档 ({docs.length})
                  </div>
                  {docs.map((r) => {
                    const idx = cursorIndex++;
                    const highlighted = idx === activeIndex;
                    return (
                      <button
                        key={`doc-${r.id}`}
                        type="button"
                        onMouseEnter={() => setActiveIndex(idx)}
                        onClick={() => activateItem({ kind: 'doc', data: r })}
                        className={`w-full text-left px-3 py-2.5 rounded-xl transition cursor-pointer ${
                          highlighted
                            ? 'bg-indigo-50 dark:bg-indigo-950/50 text-indigo-900 dark:text-indigo-100'
                            : 'hover:bg-neutral-100 dark:hover:bg-neutral-800'
                        }`}
                      >
                        <div className="font-medium text-sm flex items-center gap-2">
                          <span>{r.icon || '📄'}</span>
                          <span className="truncate">{r.title}</span>
                          {r.tags.length > 0 && (
                            <span className="ml-auto flex gap-1 shrink-0">
                              {r.tags.slice(0, 3).map((tag) => (
                                <span
                                  key={tag}
                                  className="text-[10px] px-1.5 py-0.5 rounded bg-neutral-200/70 dark:bg-neutral-800 text-neutral-500"
                                >
                                  #{tag}
                                </span>
                              ))}
                            </span>
                          )}
                        </div>
                        {r.excerpt && (
                          <p className="text-xs text-neutral-500 mt-1 line-clamp-2">{r.excerpt}</p>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Reminders Section */}
              {reminders.length > 0 && (
                <div>
                  <div className="px-3 py-1 text-[11px] font-semibold uppercase tracking-wider text-neutral-400 flex items-center gap-1.5">
                    <Bell className="w-3 h-3 text-indigo-500" />
                    日程提醒 ({reminders.length})
                  </div>
                  {reminders.map((rem) => {
                    const idx = cursorIndex++;
                    const highlighted = idx === activeIndex;
                    return (
                      <button
                        key={`rem-${rem.id}`}
                        type="button"
                        onMouseEnter={() => setActiveIndex(idx)}
                        onClick={() => activateItem({ kind: 'reminder', data: rem })}
                        className={`w-full text-left px-3 py-2 rounded-xl transition cursor-pointer ${
                          highlighted
                            ? 'bg-indigo-50 dark:bg-indigo-950/50 text-indigo-900 dark:text-indigo-100'
                            : 'hover:bg-neutral-100 dark:hover:bg-neutral-800'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 text-sm">
                          <span className="font-medium truncate">🔔 {rem.title}</span>
                          <span className="text-[11px] text-neutral-400 shrink-0">
                            {rem.nextTriggerAt
                              ? new Date(rem.nextTriggerAt).toLocaleString('zh-CN', {
                                  month: 'numeric',
                                  day: 'numeric',
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })
                              : rem.status}
                          </span>
                        </div>
                        {rem.description && (
                          <p className="text-xs text-neutral-500 mt-0.5 line-clamp-1">{rem.description}</p>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Subscriptions Section */}
              {subscriptions.length > 0 && (
                <div>
                  <div className="px-3 py-1 text-[11px] font-semibold uppercase tracking-wider text-neutral-400 flex items-center gap-1.5">
                    <CreditCard className="w-3 h-3 text-emerald-500" />
                    订阅记录 ({subscriptions.length})
                  </div>
                  {subscriptions.map((sub) => {
                    const idx = cursorIndex++;
                    const highlighted = idx === activeIndex;
                    const sym = CURRENCY_SYMBOLS[sub.currency] ?? `${sub.currency} `;
                    return (
                      <button
                        key={`sub-${sub.id}`}
                        type="button"
                        onMouseEnter={() => setActiveIndex(idx)}
                        onClick={() => activateItem({ kind: 'subscription', data: sub })}
                        className={`w-full text-left px-3 py-2 rounded-xl transition cursor-pointer ${
                          highlighted
                            ? 'bg-indigo-50 dark:bg-indigo-950/50 text-indigo-900 dark:text-indigo-100'
                            : 'hover:bg-neutral-100 dark:hover:bg-neutral-800'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 text-sm">
                          <span className="font-medium truncate">
                            {sub.icon || '💳'} {sub.name}
                          </span>
                          <span className="text-xs text-neutral-500 shrink-0">
                            {sym}
                            {sub.price.toFixed(2)} · {sub.category}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
