import type { DocumentDetail, DocumentRevisionItem } from '@docat/shared';
import { Camera, History, Loader2, RotateCcw, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api, ApiClientError } from '../lib/api';

interface RevisionHistoryDrawerProps {
  docId: string;
  docTitle: string;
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
  onClose,
  onRestored,
}: RevisionHistoryDrawerProps) {
  const [items, setItems] = useState<DocumentRevisionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [previewMd, setPreviewMd] = useState<string>('');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadList = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getRevisions(docId);
      setItems(res.items);
      if (res.items.length > 0 && !selectedId) {
        void selectRev(res.items[0]!.id);
      }
    } finally {
      setLoading(false);
    }
  }, [docId]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  async function selectRev(revId: string) {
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
  }

  async function handleSaveManualSnapshot() {
    setBusy(true);
    setError(null);
    try {
      const created = await api.createRevision(docId);
      await loadList();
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

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-4">
      <div className="w-full max-w-4xl h-[82vh] rounded-2xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-2xl flex flex-col overflow-hidden">
        <div className="px-5 py-3.5 border-b border-neutral-200 dark:border-neutral-800 flex items-center justify-between">
          <div className="flex items-center gap-2 font-semibold text-sm">
            <History className="w-4 h-4 text-indigo-500" />
            <span>版本历史快照（R2 存储）· {docTitle}</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSaveManualSnapshot()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              <Camera className="w-3.5 h-3.5" />
              保存当前快照
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {error && (
          <div className="mx-5 mt-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 px-3 py-2 text-xs text-red-700 dark:text-red-300">
            {error}
          </div>
        )}

        <div className="flex-1 flex flex-col md:grid md:grid-cols-3 min-h-0">
          {/* Revision List */}
          <div className="max-h-48 md:max-h-none border-b md:border-b-0 md:border-r border-neutral-200 dark:border-neutral-800 overflow-y-auto p-3 space-y-1.5 shrink-0">
            {loading ? (
              <div className="py-10 text-center text-xs text-neutral-400">加载快照列表...</div>
            ) : items.length === 0 ? (
              <div className="py-10 text-center text-xs text-neutral-400 px-3">
                暂无历史快照。点击右上角「保存当前快照」，或编辑满 10 分钟后会自动生成快照。
              </div>
            ) : (
              items.map((rev) => (
                <button
                  key={rev.id}
                  type="button"
                  onClick={() => void selectRev(rev.id)}
                  className={`w-full text-left px-3 py-2.5 rounded-xl border transition cursor-pointer ${
                    selectedId === rev.id
                      ? 'border-indigo-500 bg-indigo-50/70 dark:bg-indigo-950/30'
                      : 'border-transparent hover:bg-neutral-100 dark:hover:bg-neutral-800'
                  }`}
                >
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold">v{rev.version}</span>
                    <span className="px-1.5 py-0.5 rounded bg-neutral-200/70 dark:bg-neutral-800 text-[10px]">
                      {REASON_LABELS[rev.reason] ?? rev.reason}
                    </span>
                  </div>
                  <div className="text-xs font-medium truncate mt-1">{rev.title}</div>
                  <div className="text-[11px] text-neutral-400 mt-0.5 flex items-center justify-between">
                    <span>{new Date(rev.createdAt).toLocaleString('zh-CN')}</span>
                    <span>{(rev.contentSize / 1024).toFixed(1)} KB</span>
                  </div>
                </button>
              ))
            )}
          </div>

          {/* Revision Markdown Preview */}
          <div className="md:col-span-2 flex flex-col min-h-0">
            <div className="flex-1 overflow-y-auto p-5">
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

            {selectedId && (
              <div className="px-5 py-3 border-t border-neutral-200 dark:border-neutral-800 flex items-center justify-between bg-neutral-50/60 dark:bg-neutral-900">
                <span className="text-xs text-neutral-500">
                  回滚前会自动为当前草稿创建安全备份快照
                </span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleRestore()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  一键回滚到此版本
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
