import { AlertTriangle, RotateCcw, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api, ApiClientError } from '../lib/api';

interface TrashViewProps {
  onRestored: (docId: string) => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function TrashView({ onRestored }: TrashViewProps) {
  const [items, setItems] = useState<
    Array<{
      id: string;
      title: string;
      icon: string | null;
      deletedAt: number;
      daysRemaining: number;
    }>
  >([]);
  const [retentionDays, setRetentionDays] = useState(30);
  const [loading, setLoading] = useState(true);
  const [emptying, setEmptying] = useState(false);
  const [banner, setBanner] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getTrash();
      setItems(res.items);
      setRetentionDays(res.retentionDays ?? 30);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleRestore(id: string) {
    setBanner(null);
    try {
      await api.restoreDocument(id);
      onRestored(id);
    } catch (err) {
      setBanner({
        ok: false,
        text: err instanceof ApiClientError ? err.message : '恢复失败',
      });
    }
  }

  async function handlePermanentDelete(id: string, title: string) {
    if (!confirm(`彻底删除「${title}」后将无法恢复，确认继续？`)) return;
    setBanner(null);
    try {
      await api.deleteDocument(id, true);
      await load();
    } catch (err) {
      setBanner({
        ok: false,
        text: err instanceof ApiClientError ? err.message : '彻底删除失败',
      });
    }
  }

  async function handleEmptyTrash() {
    if (items.length === 0) return;
    if (
      !confirm(
        `确定清空回收站中的全部 ${items.length} 篇文档并同步清理未引用的 R2 附件吗？此操作不可撤销。`,
      )
    ) {
      return;
    }
    setEmptying(true);
    setBanner(null);
    try {
      const res = await api.emptyTrash();
      setBanner({
        ok: true,
        text: `已清空 ${res.purgedDocs} 篇文档${
          res.deletedAssets > 0
            ? `，并同步清理 ${res.deletedAssets} 个未引用 R2 附件（释放 ${formatBytes(res.freedBytes)}）`
            : ''
        }`,
      });
      await load();
    } catch (err) {
      setBanner({
        ok: false,
        text: err instanceof ApiClientError ? err.message : '清空回收站失败',
      });
    } finally {
      setEmptying(false);
    }
  }

  return (
    <div className="flex-1 min-w-0 h-full overflow-y-auto">
      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-5 sm:py-8 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
              <Trash2 className="w-6 h-6 text-neutral-500" />
              回收站
            </h1>
            <p className="text-xs text-neutral-500 mt-1">
              回收站中的文档将在删除 {retentionDays} 天后由每日定时任务自动彻底清理并回收 R2 空间。
            </p>
          </div>
          {items.length > 0 && (
            <button
              type="button"
              disabled={emptying}
              onClick={() => void handleEmptyTrash()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-red-200 dark:border-red-900 text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-50 cursor-pointer"
            >
              <AlertTriangle className="w-3.5 h-3.5" />
              {emptying ? '正在清空...' : `一键清空回收站 (${items.length})`}
            </button>
          )}
        </div>

        {banner && (
          <div
            className={`rounded-xl border px-4 py-2.5 text-sm ${
              banner.ok
                ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900 text-emerald-700 dark:text-emerald-300'
                : 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900 text-red-700 dark:text-red-300'
            }`}
          >
            {banner.text}
          </div>
        )}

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
                <div className="min-w-0">
                  <div className="font-medium text-sm truncate">
                    {item.icon || '📄'} {item.title}
                  </div>
                  <div className="text-xs text-neutral-400 mt-0.5 flex flex-wrap items-center gap-2">
                    <span>删除于 {new Date(item.deletedAt).toLocaleString('zh-CN')}</span>
                    <span>·</span>
                    <span>
                      {item.daysRemaining > 0
                        ? `约 ${item.daysRemaining} 天后自动清理`
                        : '即将自动清理'}
                    </span>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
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
