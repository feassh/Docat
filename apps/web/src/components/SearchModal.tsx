import type { TagSummary } from '@docat/shared';
import { Search, Tag, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../lib/api';

interface SearchModalProps {
  initialQuery?: string;
  initialTag?: string;
  tags: TagSummary[];
  onClose: () => void;
  onSelectDoc: (docId: string) => void;
}

export function SearchModal({
  initialQuery = '',
  initialTag = '',
  tags,
  onClose,
  onSelectDoc,
}: SearchModalProps) {
  const [query, setQuery] = useState(initialQuery);
  const [selectedTag, setSelectedTag] = useState(initialTag);
  const [results, setResults] = useState<
    Array<{
      id: string;
      title: string;
      icon: string | null;
      excerpt: string | null;
      tags: string[];
      updatedAt: number;
    }>
  >([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed && !selectedTag) {
      setResults([]);
      return;
    }
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await api.searchDocuments(trimmed, selectedTag || undefined);
        setResults(res.items);
      } finally {
        setLoading(false);
      }
    }, 180);
    return () => clearTimeout(timer);
  }, [query, selectedTag]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[12vh] bg-black/40 backdrop-blur-xs p-4"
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
            placeholder="全文搜索文档标题与 Markdown 内容（D1 FTS5）..."
            className="flex-1 bg-transparent text-sm focus:outline-none"
          />
          <button type="button" onClick={onClose} className="p-1 rounded hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer">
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

        <div className="max-h-96 overflow-y-auto p-2">
          {!query.trim() && !selectedTag ? (
            <div className="py-10 text-center text-xs text-neutral-400">
              输入关键词或点选上方标签开始检索
            </div>
          ) : loading ? (
            <div className="py-10 text-center text-xs text-neutral-400">搜索中...</div>
          ) : results.length === 0 ? (
            <div className="py-10 text-center text-xs text-neutral-400">未找到匹配的文档</div>
          ) : (
            results.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => {
                  onSelectDoc(r.id);
                  onClose();
                }}
                className="w-full text-left px-3 py-2.5 rounded-xl hover:bg-neutral-100 dark:hover:bg-neutral-800 transition cursor-pointer"
              >
                <div className="font-medium text-sm flex items-center gap-2">
                  <span>{r.icon || '📄'}</span>
                  <span>{r.title}</span>
                  {r.tags.length > 0 && (
                    <span className="ml-auto flex gap-1">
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
            ))
          )}
        </div>
      </div>
    </div>
  );
}
