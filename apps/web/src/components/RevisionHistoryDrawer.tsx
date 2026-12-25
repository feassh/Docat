import type { DocumentDetail, DocumentRevisionItem } from '@docat/shared';
import { Camera, History, Loader2, RotateCcw, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api, ApiClientError } from '../lib/api';

interface RevisionHistoryDrawerProps {
  docId: string;
  docTitle: string;
  autoRevisionEnabled?: boolean;
  onOpenSettings?: () => void;
  onClose: () => void;
  onRestored: (restoredDoc: DocumentDetail) => void;
}

const REASON_LABELS: Record<DocumentRevisionItem['reason'], string> = {
  auto: '自动快照',
  manual: '手动保存',
  publish: '发布快照',
  conflict: '冲突备份',
};

export function RevisionHistoryDrawer({
  docId,
  docTitle,
  autoRevisionEnabled = false,
  onOpenSettings,
  onClose,
  onRestored,
}: RevisionHistoryDrawerProps) {
  const [items, setItems] = useState<DocumentRevisionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [previewMd, setPreviewMd] = useState<string>('');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const selectRev = useCallback(
    async (revId: string) => {
      setSelectedId(revId);
      setPreviewLoading(true);
      setError(null);
      try {
        const detail = await api.getRevisionDetail(docId, revId);
        setPreviewMd(detail.contentMd);
      } catch (err) {
        setError(err instanceof ApiClientError ? err.message : '加载版本内容失败');
      } finally {
        setPreviewLoading(false);
      }
    },
    [docId],
  );

  const loadList = useCallback(
    async (autoSelectFirst = false) => {
      setLoading(true);
      try {
        const res = await api.getRevisions(docId);
        setItems(res.items);
        if (autoSelectFirst && res.items.length > 0) {
          void selectRev(res.items[0]!.id);
        }
      } catch (err) {
        setError(err instanceof ApiClientError ? err.message : '加载快照列表失败');
      } finally {
        setLoading(false);
      }
    },
    [docId, selectRev],
  );

  useEffect(() => {
    void loadList(true);
  }, [loadList]);

  async function handleSaveManualSnapshot() {
    setBusy(true);
    setError(null);
    try {
      const created = await api.createRevision(docId);
      await loadList(false);
      await selectRev(created.id);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '保存快照失败');
    } finally {
      setBusy(false);
    }
  }

  async function handleRestore() {
    if (!selectedId) return;
    if (!confirm('回滚将自动先备份当前内容为历史快照，再恢复所选版本，确认继续？')) return;
    setBusy(true);
    setError(null);
    try {
      const restored = await api.restoreRevision(docId, selectedId);
      onRestored(restored);
      onClose();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '回滚失败');
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(rev: DocumentRevisionItem) {
    if (!confirm(`确认永久删除版本 v${rev.version}（同时清理 R2 对应快照文件）吗？此操作不可撤销。`)) {
      return;
    }
    setDeletingId(rev.id);
    setError(null);
    try {
      await api.deleteRevision(docId, rev.id);
      const removedIndex = items.findIndex((i) => i.id === rev.id);
      const nextItems = items.filter((i) => i.id !== rev.id);
      setItems(nextItems);

      if (selectedId === rev.id) {
        const fallback = nextItems[removedIndex] ?? nextItems[removedIndex - 1] ?? null;
        if (fallback) {
          await selectRev(fallback.id);
        } else {
          setSelectedId(null);
          setPreviewMd('');
        }
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '删除快照失败');
    } finally {
      setDeletingId(null);
    }
  }

  const selectedRev = items.find((i) => i.id === selectedId) ?? null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-3 sm:p-4">
      <div className="w-full max-w-4xl h-[85vh] sm:h-[82vh] rounded-2xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-2xl flex flex-col overflow-hidden">
        <div className="px-4 sm:px-5 py-3.5 border-b border-neutral-200 dark:border-neutral-800 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-semibold text-sm min-w-0">
            <History className="w-4 h-4 text-indigo-500 shrink-0" />
            <span className="truncate">版本历史快照（R2 存储）· {docTitle}</span>
            <span
              className={`hidden sm:inline-flex px-2 py-0.5 rounded-full text-[10px] font-medium shrink-0 ${
                autoRevisionEnabled
                  ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                  : 'bg-neutral-100 text-neutral-500 dark:bg-neutral-800 dark:text-neutral-400'
              }`}
            >
              自动快照：{autoRevisionEnabled ? '已开启' : '已关闭'}
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={busy || deletingId !== null}
              onClick={() => void handleSaveManualSnapshot()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              <Camera className="w-3.5 h-3.5" />
              保存当前快照
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭历史快照弹窗"
              className="p-1.5 rounded-lg hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {error && (
          <div className="mx-4 sm:mx-5 mt-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 px-3 py-2 text-xs text-red-700 dark:text-red-300">
            {error}
          </div>
        )}

        <div className="flex-1 flex flex-col md:grid md:grid-cols-3 min-h-0">
          {/* Revision List */}
          <div className="max-h-48 md:max-h-none border-b md:border-b-0 md:border-r border-neutral-200 dark:border-neutral-800 overflow-y-auto p-3 space-y-1.5 shrink-0">
            {loading ? (
              <div className="py-10 text-center text-xs text-neutral-400">加载快照列表...</div>
            ) : items.length === 0 ? (
              <div className="py-10 text-center text-xs text-neutral-400 px-3 space-y-2">
                <p>
                  {autoRevisionEnabled
                    ? '暂无历史快照。点击右上角「保存当前快照」，或编辑满 10 分钟后会自动生成快照。'
                    : '暂无历史快照。点击右上角「保存当前快照」手动创建备份（每 10 分钟自动快照当前已关闭）。'}
                </p>
                {!autoRevisionEnabled && onOpenSettings && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenSettings();
                    }}
                    className="text-indigo-600 dark:text-indigo-400 hover:underline font-medium cursor-pointer"
                  >
                    前往设置开启自动快照 →
                  </button>
                )}
              </div>
            ) : (
              items.map((rev) => {
                const isSelected = selectedId === rev.id;
                const isDeleting = deletingId === rev.id;
                return (
                  <div
                    key={rev.id}
                    className={`group relative flex items-start gap-1.5 rounded-xl border transition ${
                      isSelected
                        ? 'border-indigo-500 bg-indigo-50/70 dark:bg-indigo-950/30'
                        : 'border-transparent hover:bg-neutral-100 dark:hover:bg-neutral-800'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => void selectRev(rev.id)}
                      className="flex-1 min-w-0 text-left px-3 py-2.5 cursor-pointer"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-semibold">v{rev.version}</span>
                        <span className="px-1.5 py-0.5 rounded bg-neutral-200/70 dark:bg-neutral-800 text-[10px]">
                          {REASON_LABELS[rev.reason] ?? rev.reason}
                        </span>
                      </div>
                      <div className="text-xs font-medium truncate mt-1">{rev.title}</div>
                      <div className="text-[11px] text-neutral-400 mt-0.5 flex items-center justify-between gap-2">
                        <span className="truncate">{new Date(rev.createdAt).toLocaleString('zh-CN')}</span>
                        <span className="shrink-0">{(rev.contentSize / 1024).toFixed(1)} KB</span>
                      </div>
                    </button>

                    <button
                      type="button"
                      title="删除此快照（同时清理 R2 文件）"
                      aria-label={`删除版本 v${rev.version}`}
                      disabled={busy || deletingId !== null}
                      onClick={() => void handleDelete(rev)}
                      className="mt-2 mr-1.5 p-1.5 rounded-lg text-neutral-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 opacity-75 md:opacity-0 md:group-hover:opacity-100 focus:opacity-100 disabled:opacity-40 transition shrink-0 cursor-pointer"
                    >
                      {isDeleting ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                );
              })
            )}
          </div>

          {/* Revision Markdown Preview */}
          <div className="md:col-span-2 flex flex-col min-h-0">
            <div className="flex-1 overflow-y-auto p-4 sm:p-5">
              {!selectedId ? (
                <div className="h-full flex items-center justify-center text-xs text-neutral-400">
                  在左侧选择一个版本预览内容
                </div>
              ) : previewLoading ? (
                <div className="h-full flex items-center justify-center text-xs text-neutral-400 gap-2">
                  <Loader2 className="w-4 h-4 animate-spin" /> 正在从 R2 加载快照...
                </div>
              ) : (
                <pre className="whitespace-pre-wrap font-mono text-xs leading-relaxed bg-neutral-50 dark:bg-neutral-950/60 border border-neutral-200 dark:border-neutral-800 rounded-xl p-4">
                  {previewMd || '（空文档）'}
                </pre>
              )}
            </div>

            {selectedRev && (
              <div className="px-4 sm:px-5 py-3 border-t border-neutral-200 dark:border-neutral-800 flex flex-wrap items-center justify-between gap-2 bg-neutral-50/60 dark:bg-neutral-900">
                <span className="text-xs text-neutral-500">
                  回滚前会自动为当前草稿创建安全备份快照
                </span>
                <div className="flex items-center gap-2 ml-auto">
                  <button
                    type="button"
                    disabled={busy || deletingId !== null}
                    onClick={() => void handleDelete(selectedRev)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-red-200 dark:border-red-900 text-red-600 dark:text-red-400 text-xs font-medium hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-50 cursor-pointer"
                  >
                    {deletingId === selectedRev.id ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Trash2 className="w-3.5 h-3.5" />
                    )}
                    删除快照
                  </button>
                  <button
                    type="button"
                    disabled={busy || deletingId !== null}
                    onClick={() => void handleRestore()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    一键回滚到此版本
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
