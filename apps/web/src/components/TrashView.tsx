import { RotateCcw, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api';

interface TrashViewProps {
  onRestored: (docId: string) => void;
}

export function TrashView({ onRestored }: TrashViewProps) {
  const [items, setItems] = useState<
    Array<{ id: string; title: string; icon: string | null; deletedAt: number }>
  >([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getTrash();
      setItems(res.items);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleRestore(id: string) {
    await api.restoreDocument(id);
    onRestored(id);
  }

  async function handlePermanentDelete(id: string, title: string) {
    if (!confirm(`彻底删除「${title}」后将无法恢复，确认继续？`)) return;
    await api.deleteDocument(id, true);
    await load();
  }

  return (
    <div className="flex-1 min-w-0 h-full overflow-y-auto">
      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-5 sm:py-8">
        <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2 mb-6">
          <Trash2 className="w-6 h-6 text-neutral-500" />
          回收站
        </h1>

        {loading ? (
          <div className="text-sm text-neutral-400">加载中...</div>
        ) : items.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-neutral-300 dark:border-neutral-800 py-14 text-center text-sm text-neutral-400">
            回收站为空
          </div>
        ) : (
          <div className="space-y-2">
            {items.map((item) => (
              <div
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 px-4 py-3"
              >
                <div>
                  <div className="font-medium text-sm">
                    {item.icon || '📄'} {item.title}
                  </div>
                  <div className="text-xs text-neutral-400 mt-0.5">
                    删除于 {new Date(item.deletedAt).toLocaleString('zh-CN')}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleRestore(item.id)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium border border-neutral-200 dark:border-neutral-700 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    恢复
                  </button>
                  <button
                    type="button"
                    onClick={() => void handlePermanentDelete(item.id, item.title)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    彻底删除
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
