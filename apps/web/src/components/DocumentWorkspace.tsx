import type {
  BacklinkItem,
  ChannelSummary,
  DocumentDetail,
  PublishInfo,
  ReminderItem,
} from '@docat/shared';
import {
  AlertTriangle,
  ArrowUpRight,
  BellPlus,
  Check,
  CheckCircle2,
  Clock,
  CopyPlus,
  Globe,
  History,
  Link2,
  Loader2,
  Menu,
  Plus,
  RefreshCw,
  ShieldAlert,
  Star,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiClientError } from '../lib/api';
import { EmojiPicker } from './EmojiPicker';
import { MarkdownEditor } from './MarkdownEditor';
import { PublishModal } from './PublishModal';
import { RevisionHistoryDrawer } from './RevisionHistoryDrawer';

interface DocumentWorkspaceProps {
  docId: string;
  userTimezone: string;
  autoRevisionEnabled: boolean;
  channels: ChannelSummary[];
  onOpenMobileMenu: () => void;
  onOpenDoc: (docId: string) => void;
  onOpenSettings: () => void;
  onTreeMutated: () => void;
  onDocDeleted: (docId: string) => void;
}

export function DocumentWorkspace({
  docId,
  userTimezone,
  autoRevisionEnabled,
  channels,
  onOpenMobileMenu,
  onOpenDoc,
  onOpenSettings,
  onTreeMutated,
  onDocDeleted,
}: DocumentWorkspaceProps) {
  const [doc, setDoc] = useState<DocumentDetail | null>(null);
  const [title, setTitle] = useState('');
  const [icon, setIcon] = useState<string>('📄');
  const [contentMd, setContentMd] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState('');
  const [loading, setLoading] = useState(true);
  const [saveState, setSaveState] = useState<'idle' | 'dirty' | 'saving' | 'saved' | 'conflict' | 'error'>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [iconPickerOpen, setIconPickerOpen] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [revisionsOpen, setRevisionsOpen] = useState(false);

  // Backlinks & Outgoing links
  const [backlinks, setBacklinks] = useState<BacklinkItem[]>([]);
  const [outgoingLinks, setOutgoingLinks] = useState<BacklinkItem[]>([]);

  // Linked reminders quick drawer
  const [linkedReminders, setLinkedReminders] = useState<ReminderItem[]>([]);
  const [reminderFormOpen, setReminderFormOpen] = useState(false);
  const [remTitle, setRemTitle] = useState('');
  const [remDatetime, setRemDatetime] = useState('');
  const [remAnchor, setRemAnchor] = useState('');
  const [remCreating, setRemCreating] = useState(false);

  const versionRef = useRef<number>(1);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRef = useRef<{
    docId: string;
    title: string;
    icon: string;
    contentMd: string;
    tags: string[];
  } | null>(null);
  const onTreeMutatedRef = useRef(onTreeMutated);
  onTreeMutatedRef.current = onTreeMutated;
  const saveStateRef = useRef(saveState);
  saveStateRef.current = saveState;
  const [resolvingConflict, setResolvingConflict] = useState(false);

  // Extract headings from current Markdown for inline blockAnchor reminder selection
  const headingAnchors = useMemo(() => {
    const matches: Array<{ text: string; slug: string }> = [];
    for (const line of contentMd.split('\n')) {
      const m = /^#{1,3}\s+(.+)$/.exec(line.trim());
      if (m && m[1]) {
        const text = m[1].trim();
        const slug =
          text
            .toLowerCase()
            .replace(/[^\p{L}\p{N}\s-]/gu, '')
            .replace(/\s+/g, '-') || 'section';
        matches.push({ text, slug });
      }
    }
    return matches;
  }, [contentMd]);

  const loadDoc = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    setSaveState('idle');
    try {
      const [detail, remRes, linkRes] = await Promise.all([
        api.getDocument(docId),
        api.getReminders({ documentId: docId }),
        api.getBacklinks(docId),
      ]);
      setDoc(detail);
      setTitle(detail.title);
      setIcon(detail.icon || '📄');
      setContentMd(detail.contentMd);
      setTags(detail.tags);
      versionRef.current = detail.version;
      setLinkedReminders(remRes.items);
      setBacklinks(linkRes.backlinks);
      setOutgoingLinks(linkRes.outgoingLinks);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : '加载文档失败');
    } finally {
      setLoading(false);
    }
  }, [docId]);

  const flushSave = useCallback(
    async (
      payload: { docId: string; title: string; icon: string; contentMd: string; tags: string[] },
      options: { forceOverwrite?: boolean; keepalive?: boolean; isActiveDoc?: boolean } = {},
    ) => {
      const isActive = options.isActiveDoc ?? payload.docId === docId;
      if (isActive) {
        setSaveState('saving');
        setErrorMsg(null);
      }
      try {
        const body = {
          title: payload.title.trim() || '未命名文档',
          icon: payload.icon,
          contentMd: payload.contentMd,
          tags: payload.tags,
          version: versionRef.current,
          ...(options.forceOverwrite ? { forceOverwrite: true } : {}),
        };
        const byteSize = new TextEncoder().encode(JSON.stringify(body)).byteLength;
        const updated = await api.updateDocument(payload.docId, body, {
          keepalive: Boolean(options.keepalive && byteSize < 55_000),
        });
        if (isActive) {
          versionRef.current = updated.version;
          setDoc(updated);
          setSaveState('saved');
          // Refresh outgoing/backlinks after save
          api
            .getBacklinks(payload.docId)
            .then((res) => {
              setBacklinks(res.backlinks);
              setOutgoingLinks(res.outgoingLinks);
            })
            .catch(() => {});
        }
        onTreeMutatedRef.current();
      } catch (err) {
        if (isActive) {
          if (err instanceof ApiClientError && err.code === 'DOC_VERSION_CONFLICT') {
            setSaveState('conflict');
          } else {
            setSaveState('error');
            setErrorMsg(err instanceof ApiClientError ? err.message : '保存失败');
          }
        }
      }
    },
    [docId],
  );

  const flushSaveRef = useRef(flushSave);
  flushSaveRef.current = flushSave;

  // Flush any pending unsaved edits cleanly before switching documents or unmounting!
  useEffect(() => {
    void loadDoc();
    return () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      if (pendingRef.current) {
        const outgoing = pendingRef.current;
        pendingRef.current = null;
        void flushSaveRef.current(outgoing, { keepalive: true, isActiveDoc: false });
      }
    };
  }, [loadDoc]);

  // Warn before closing or refreshing the browser tab if edits are unsaved or conflicted
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (
        pendingRef.current ||
        saveStateRef.current === 'dirty' ||
        saveStateRef.current === 'saving' ||
        saveStateRef.current === 'conflict' ||
        saveStateRef.current === 'error'
      ) {
        if (pendingRef.current) {
          const outgoing = pendingRef.current;
          pendingRef.current = null;
          if (saveTimerRef.current) {
            clearTimeout(saveTimerRef.current);
            saveTimerRef.current = null;
          }
          void flushSaveRef.current(outgoing, { keepalive: true, isActiveDoc: false });
        }
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  // Ctrl+S / Cmd+S immediate save shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (saveTimerRef.current) {
          clearTimeout(saveTimerRef.current);
          saveTimerRef.current = null;
        }
        if (pendingRef.current) {
          const p = pendingRef.current;
          pendingRef.current = null;
          void flushSaveRef.current(p);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  function scheduleSave(next: { title: string; icon: string; contentMd: string; tags: string[] }) {
    pendingRef.current = { docId, ...next };
    setSaveState('dirty');
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      if (pendingRef.current) {
        const p = pendingRef.current;
        pendingRef.current = null;
        void flushSave(p);
      }
    }, 1000);
  }

  async function handleSaveConflictCopy() {
    if (!doc) return;
    setResolvingConflict(true);
    try {
      const now = new Date();
      const pad = (n: number) => String(n).padStart(2, '0');
      const stamp = `${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
      const copyTitle = `${(title || doc.title || '未命名文档').trim()} - 冲突副本 ${stamp}`;
      const created = await api.createDocument({
        parentId: doc.parentId,
        title: copyTitle,
        icon: icon || doc.icon || '📄',
        contentMd,
        tags,
      });
      pendingRef.current = null;
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      setSaveState('saved');
      onTreeMutated();
      onOpenDoc(created.id);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : '创建冲突副本失败');
    } finally {
      setResolvingConflict(false);
    }
  }

  async function handleForceOverwriteConflict() {
    if (!doc) return;
    setResolvingConflict(true);
    try {
      pendingRef.current = null;
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      await flushSave(
        { docId: doc.id, title, icon, contentMd, tags },
        { forceOverwrite: true, isActiveDoc: true },
      );
    } finally {
      setResolvingConflict(false);
    }
  }

  async function handleDiscardAndReload() {
    if (!confirm('放弃本地未保存修改并重新加载云端最新版本，确认继续？')) return;
    pendingRef.current = null;
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    await loadDoc();
  }

  function handleAddTag() {
    const clean = tagInput.trim().replace(/^#/, '');
    if (!clean || tags.includes(clean)) {
      setTagInput('');
      return;
    }
    const nextTags = [...tags, clean];
    setTags(nextTags);
    setTagInput('');
    scheduleSave({ title, icon, contentMd, tags: nextTags });
  }

  function handleRemoveTag(target: string) {
    const nextTags = tags.filter((t) => t !== target);
    setTags(nextTags);
    scheduleSave({ title, icon, contentMd, tags: nextTags });
  }

  async function handleToggleFavorite() {
    if (!doc) return;
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const pending = pendingRef.current;
    pendingRef.current = null;
    try {
      const updated = await api.updateDocument(doc.id, {
        ...(pending
          ? {
              title: pending.title.trim() || '未命名文档',
              icon: pending.icon,
              contentMd: pending.contentMd,
              tags: pending.tags,
            }
          : {}),
        isFavorite: !doc.isFavorite,
        version: versionRef.current,
      });
      versionRef.current = updated.version;
      setDoc(updated);
      setSaveState('saved');
      onTreeMutated();
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'DOC_VERSION_CONFLICT') {
        setSaveState('conflict');
      }
    }
  }

  async function handleDelete() {
    if (!doc) return;
    if (!confirm(`确定将「${doc.title}」（及其所有子文档）移入回收站吗？`)) return;
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    pendingRef.current = null;
    await api.deleteDocument(doc.id, false);
    onDocDeleted(doc.id);
  }

  async function handleQuickReminder() {
    if (!doc || !remTitle.trim() || !remDatetime) return;
    setRemCreating(true);
    try {
      const startAt = new Date(remDatetime).getTime();
      const created = await api.createReminder({
        documentId: doc.id,
        blockAnchor: remAnchor || null,
        title: remTitle.trim(),
        timezone: userTimezone,
        startAt,
        channelIds: channels.filter((c) => c.isEnabled && c.isDefault).map((c) => c.id),
      });
      setLinkedReminders((prev) => [created, ...prev]);
      setRemTitle('');
      setRemDatetime('');
      setRemAnchor('');
    } finally {
      setRemCreating(false);
    }
  }

  async function handleInlineComplete(remId: string) {
    const updated = await api.completeReminder(remId);
    setLinkedReminders((prev) => prev.map((r) => (r.id === remId ? updated : r)));
  }

  if (loading) {
    return (
      <div className="flex-1 flex flex-col h-full">
        <header className="md:hidden h-12 px-3 border-b border-neutral-200/80 dark:border-neutral-800 flex items-center shrink-0">
          <button
            type="button"
            onClick={onOpenMobileMenu}
            aria-label="打开侧边栏菜单"
            className="p-2 -ml-1 rounded-lg hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
          >
            <Menu className="w-5 h-5" />
          </button>
        </header>
        <div className="flex-1 flex items-center justify-center text-neutral-400 gap-2">
          <Loader2 className="w-5 h-5 animate-spin" />
          <span className="text-sm">正在加载文档...</span>
        </div>
      </div>
    );
  }

  if (!doc) {
    return (
      <div className="flex-1 flex flex-col h-full">
        <header className="md:hidden h-12 px-3 border-b border-neutral-200/80 dark:border-neutral-800 flex items-center shrink-0">
          <button
            type="button"
            onClick={onOpenMobileMenu}
            aria-label="打开侧边栏菜单"
            className="p-2 -ml-1 rounded-lg hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
          >
            <Menu className="w-5 h-5" />
          </button>
        </header>
        <div className="flex-1 flex items-center justify-center text-red-500 text-sm">
          {errorMsg || '文档未找到'}
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 min-w-0 flex flex-col h-full overflow-hidden">
      {/* Top Action Bar (compact on mobile with integrated drawer menu toggle) */}
      <header className="h-12 px-3 sm:px-5 border-b border-neutral-200/80 dark:border-neutral-800 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1.5 sm:gap-2 text-xs text-neutral-500 min-w-0">
          <button
            type="button"
            onClick={onOpenMobileMenu}
            aria-label="打开侧边栏菜单"
            className="md:hidden p-1.5 -ml-1 rounded-lg text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 shrink-0 cursor-pointer"
          >
            <Menu className="w-5 h-5" />
          </button>
          <span className="truncate max-w-[120px] sm:max-w-xs font-medium text-neutral-700 dark:text-neutral-300">
            {icon} {title || '未命名文档'}
          </span>
          <span className="hidden sm:inline text-neutral-300 dark:text-neutral-700">·</span>
          {saveState === 'saving' && (
            <span className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 shrink-0" title="保存中">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span className="hidden sm:inline">保存中...</span>
            </span>
          )}
          {saveState === 'dirty' && (
            <span className="text-amber-600 shrink-0" title="有未保存更改">
              <span className="sm:hidden">●</span>
              <span className="hidden sm:inline">未保存更改</span>
            </span>
          )}
          {(saveState === 'saved' || saveState === 'idle') && (
            <span className="inline-flex items-center gap-1 text-neutral-400 shrink-0" title={`已同步 v${doc.version}`}>
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
              <span className="hidden sm:inline">已同步 v{doc.version}</span>
            </span>
          )}
          {saveState === 'conflict' && (
            <span className="inline-flex items-center gap-1 text-red-600 font-medium shrink-0">
              <AlertTriangle className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">检测到版本冲突</span>
              <span className="sm:hidden">冲突</span>
            </span>
          )}
          {saveState === 'error' && (
            <button
              type="button"
              onClick={() => void flushSave({ docId: doc.id, title, icon, contentMd, tags })}
              className="inline-flex items-center gap-1 text-red-600 font-medium underline shrink-0 cursor-pointer"
            >
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>保存失败，点此重试</span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setRevisionsOpen(true)}
            title="版本历史快照（R2）"
            className="inline-flex items-center gap-1 px-2 sm:px-2.5 py-1.5 rounded-lg text-xs font-medium border border-neutral-200 dark:border-neutral-700 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
          >
            <History className="w-3.5 h-3.5 text-neutral-500" />
            <span className="hidden sm:inline">历史</span>
          </button>

          <button
            type="button"
            onClick={() => setReminderFormOpen((o) => !o)}
            title="文档内联提醒"
            className="inline-flex items-center gap-1 px-2 sm:px-2.5 py-1.5 rounded-lg text-xs font-medium border border-neutral-200 dark:border-neutral-700 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
          >
            <BellPlus className="w-3.5 h-3.5 text-indigo-500" />
            <span className="hidden sm:inline">提醒</span>
            {linkedReminders.length > 0 && <span>({linkedReminders.length})</span>}
          </button>

          <button
            type="button"
            onClick={() => setPublishOpen(true)}
            className={`inline-flex items-center gap-1 px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
              doc.publish
                ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800'
                : 'bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 hover:opacity-90'
            }`}
          >
            <Globe className="w-3.5 h-3.5" />
            <span>{doc.publish ? '已发布' : '发布'}</span>
            {doc.publish?.hasUnpublishedChanges && (
              <span className="w-1.5 h-1.5 rounded-full bg-amber-500" title="有未发布更新" />
            )}
          </button>

          <button
            type="button"
            onClick={handleToggleFavorite}
            title={doc.isFavorite ? '取消收藏' : '收藏'}
            className="p-1.5 rounded-lg hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
          >
            <Star
              className={`w-4 h-4 ${doc.isFavorite ? 'text-amber-500 fill-amber-500' : 'text-neutral-400'}`}
            />
          </button>

          <button
            type="button"
            onClick={handleDelete}
            title="移入回收站"
            className="p-1.5 rounded-lg text-neutral-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Main Editor Canvas */}
      <div className="flex-1 overflow-y-auto">
        <div className="max-w-3xl mx-auto px-4 sm:px-8 lg:px-10 py-5 sm:py-10">
          {/* Optimistic Lock Conflict Resolution Panel (Zero Data Loss) */}
          {saveState === 'conflict' && (
            <div className="mb-6 rounded-2xl border border-red-300 dark:border-red-900 bg-red-50/80 dark:bg-red-950/35 p-4 space-y-3">
              <div className="flex items-start gap-2.5 text-red-800 dark:text-red-200">
                <ShieldAlert className="w-5 h-5 shrink-0 mt-0.5" />
                <div className="text-xs leading-relaxed space-y-1">
                  <div className="font-semibold text-sm">检测到文档在其他设备或标签页已被更新</div>
                  <p className="opacity-90">
                    为防止覆盖他人或另一端的修改，当前编辑已暂停自动同步。请选择安全处理方式（不会丢失你已输入的文字）：
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 pl-7">
                <button
                  type="button"
                  disabled={resolvingConflict}
                  onClick={() => void handleSaveConflictCopy()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 text-xs font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
                >
                  <CopyPlus className="w-3.5 h-3.5" />
                  另存为冲突副本（推荐）
                </button>
                <button
                  type="button"
                  disabled={resolvingConflict}
                  onClick={() => void handleForceOverwriteConflict()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-300 dark:border-red-800 bg-white dark:bg-neutral-900 text-red-700 dark:text-red-300 text-xs font-medium hover:bg-red-50 dark:hover:bg-red-950/40 disabled:opacity-50 cursor-pointer"
                >
                  <AlertTriangle className="w-3.5 h-3.5" />
                  强制覆盖（自动先备份线上版到历史）
                </button>
                <button
                  type="button"
                  disabled={resolvingConflict}
                  onClick={() => void handleDiscardAndReload()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200/60 dark:hover:bg-neutral-800 disabled:opacity-50 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  放弃本地修改并刷新
                </button>
              </div>
            </div>
          )}

          {/* Quick Inline Reminder Drawer */}
          {reminderFormOpen && (
            <div className="mb-6 rounded-xl border border-indigo-200 dark:border-indigo-900 bg-indigo-50/40 dark:bg-indigo-950/20 p-4 space-y-3">
              <div className="text-xs font-semibold text-indigo-700 dark:text-indigo-300 flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5" />
                文档内联提醒（支持绑定到章节锚点，推送直达此处）
              </div>
              <div className="flex flex-wrap gap-2">
                <input
                  type="text"
                  value={remTitle}
                  onChange={(e) => setRemTitle(e.target.value)}
                  placeholder="提醒内容，例如：复盘本节方案"
                  className="flex-1 min-w-[180px] rounded-lg border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-3 py-1.5 text-sm"
                />
                {headingAnchors.length > 0 && (
                  <select
                    value={remAnchor}
                    onChange={(e) => setRemAnchor(e.target.value)}
                    className="rounded-lg border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-2.5 py-1.5 text-xs"
                  >
                    <option value="">关联整篇文档</option>
                    {headingAnchors.map((h) => (
                      <option key={h.slug} value={h.slug}>
                        # {h.text}
                      </option>
                    ))}
                  </select>
                )}
                <input
                  type="datetime-local"
                  value={remDatetime}
                  onChange={(e) => setRemDatetime(e.target.value)}
                  className="rounded-lg border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-3 py-1.5 text-sm"
                />
                <button
                  type="button"
                  disabled={remCreating || !remTitle.trim() || !remDatetime}
                  onClick={() => void handleQuickReminder()}
                  className="px-3.5 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
                >
                  添加提醒
                </button>
              </div>
              {linkedReminders.length > 0 && (
                <div className="space-y-1.5 pt-1">
                  {linkedReminders.map((r) => (
                    <div
                      key={r.id}
                      className="flex items-center justify-between gap-2 text-xs bg-white dark:bg-neutral-900 rounded-lg px-3 py-2 border border-neutral-200/80 dark:border-neutral-800"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className={r.status === 'completed' ? 'line-through text-neutral-400' : 'font-medium'}>
                          {r.title}
                        </span>
                        {r.blockAnchor && (
                          <span className="px-1.5 py-0.5 rounded bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 font-mono text-[10px]">
                            #{r.blockAnchor}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="text-neutral-500">
                          {r.nextTriggerAt
                            ? new Date(r.nextTriggerAt).toLocaleString('zh-CN')
                            : r.status === 'completed'
                              ? '已完成'
                              : '已触发'}
                        </span>
                        {r.status !== 'completed' && (
                          <button
                            type="button"
                            onClick={() => void handleInlineComplete(r.id)}
                            title="标记完成"
                            className="p-1 rounded text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 cursor-pointer"
                          >
                            <Check className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Icon + Title + Tags */}
          <div className="relative mb-6">
            <div className="relative inline-block">
              <button
                type="button"
                onMouseDown={(e) => e.stopPropagation()}
                onClick={() => setIconPickerOpen((o) => !o)}
                className="text-4xl hover:bg-neutral-100 dark:hover:bg-neutral-800 rounded-xl p-1.5 -ml-1.5 transition cursor-pointer"
                title="更换页面图标"
              >
                {icon}
              </button>
              {iconPickerOpen && (
                <EmojiPicker
                  currentIcon={icon}
                  onSelect={(em) => {
                    setIcon(em);
                    scheduleSave({ title, icon: em, contentMd, tags });
                  }}
                  onClose={() => setIconPickerOpen(false)}
                />
              )}
            </div>

            <input
              type="text"
              value={title}
              onChange={(e) => {
                const nextTitle = e.target.value;
                setTitle(nextTitle);
                scheduleSave({ title: nextTitle, icon, contentMd, tags });
              }}
              placeholder="无标题文档"
              className="w-full mt-2 text-2xl sm:text-4xl font-bold tracking-tight bg-transparent border-none focus:outline-none placeholder:text-neutral-300 dark:placeholder:text-neutral-700"
            />

            {/* Inline Tag Chips */}
            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              <Tag className="w-3.5 h-3.5 text-neutral-400 mr-0.5" />
              {tags.map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs bg-neutral-100 dark:bg-neutral-800 text-neutral-700 dark:text-neutral-300"
                >
                  #{tag}
                  <button
                    type="button"
                    onClick={() => handleRemoveTag(tag)}
                    className="hover:text-red-500 cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
              <div className="inline-flex items-center">
                <input
                  type="text"
                  value={tagInput}
                  onChange={(e) => setTagInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddTag();
                    }
                  }}
                  placeholder="+ 添加标签"
                  className="w-24 text-xs bg-transparent border-b border-transparent focus:border-neutral-400 focus:outline-none py-0.5 placeholder:text-neutral-400"
                />
                {tagInput.trim() && (
                  <button
                    type="button"
                    onClick={handleAddTag}
                    className="p-0.5 rounded text-neutral-500 hover:text-neutral-900 dark:hover:text-white cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          </div>

          <MarkdownEditor
            docId={doc.id}
            docTitle={title}
            value={contentMd}
            onChange={(nextMd) => {
              setContentMd(nextMd);
              scheduleSave({ title, icon, contentMd: nextMd, tags });
            }}
          />

          {/* Bidirectional Links (Backlinks & Outgoing WikiLinks) */}
          <section className="mt-12 pt-6 border-t border-neutral-200/80 dark:border-neutral-800">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-neutral-500 flex items-center gap-1.5">
                <Link2 className="w-3.5 h-3.5" />
                双向链接（在正文输入 [[文档标题]] 即可建立关联）
              </h2>
            </div>
            {backlinks.length === 0 && outgoingLinks.length === 0 ? (
              <p className="text-xs text-neutral-400">
                暂无反向链接或外链文档。在任意文档中输入 <code className="px-1 py-0.5 rounded bg-neutral-100 dark:bg-neutral-800">[[{title || '文档名'}]]</code> 保存后会自动出现在这里。
              </p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <div className="text-[11px] font-medium text-neutral-400 mb-2">
                    引用了本篇的文档（反向链接 · {backlinks.length}）
                  </div>
                  <div className="space-y-1.5">
                    {backlinks.map((b) => (
                      <button
                        key={b.id}
                        type="button"
                        onClick={() => onOpenDoc(b.id)}
                        className="w-full text-left p-2.5 rounded-xl border border-neutral-200 dark:border-neutral-800 hover:border-indigo-400 transition cursor-pointer"
                      >
                        <div className="text-xs font-medium flex items-center justify-between">
                          <span>
                            {b.icon || '📄'} {b.title}
                          </span>
                          <ArrowUpRight className="w-3.5 h-3.5 text-neutral-400" />
                        </div>
                        {b.excerpt && (
                          <p className="text-[11px] text-neutral-500 mt-1 line-clamp-1">{b.excerpt}</p>
                        )}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="text-[11px] font-medium text-neutral-400 mb-2">
                    本篇引用的文档（外链 · {outgoingLinks.length}）
                  </div>
                  <div className="space-y-1.5">
                    {outgoingLinks.map((o) => (
                      <button
                        key={o.id}
                        type="button"
                        onClick={() => onOpenDoc(o.id)}
                        className="w-full text-left p-2.5 rounded-xl border border-neutral-200 dark:border-neutral-800 hover:border-indigo-400 transition cursor-pointer"
                      >
                        <div className="text-xs font-medium flex items-center justify-between">
                          <span>
                            {o.icon || '📄'} {o.title}
                          </span>
                          <ArrowUpRight className="w-3.5 h-3.5 text-neutral-400" />
                        </div>
                        {o.excerpt && (
                          <p className="text-[11px] text-neutral-500 mt-1 line-clamp-1">{o.excerpt}</p>
                        )}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </section>
        </div>
      </div>

      {publishOpen && (
        <PublishModal
          docId={doc.id}
          docTitle={title}
          publish={doc.publish}
          onClose={() => setPublishOpen(false)}
          onUpdated={(next: PublishInfo | null) => {
            setDoc((prev) => (prev ? { ...prev, publish: next } : prev));
            onTreeMutated();
          }}
        />
      )}

      {revisionsOpen && (
        <RevisionHistoryDrawer
          docId={doc.id}
          docTitle={title}
          autoRevisionEnabled={autoRevisionEnabled}
          onOpenSettings={onOpenSettings}
          onClose={() => setRevisionsOpen(false)}
          onRestored={(restored) => {
            setDoc(restored);
            setTitle(restored.title);
            setIcon(restored.icon || '📄');
            setContentMd(restored.contentMd);
            setTags(restored.tags);
            versionRef.current = restored.version;
            setSaveState('saved');
            onTreeMutated();
          }}
        />
      )}
    </div>
  );
}
