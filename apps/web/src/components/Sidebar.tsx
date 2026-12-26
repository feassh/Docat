import type { DocumentTreeNode, TagSummary, UserProfile } from '@docat/shared';
import {
  Archive,
  ArchiveRestore,
  Bell,
  ChevronDown,
  ChevronRight,
  Copy,
  CreditCard,
  FilePlus2,
  FolderInput,
  Globe,
  Home,
  LogOut,
  Moon,
  MoreHorizontal,
  Plus,
  Search,
  Settings,
  Star,
  Sun,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState, type DragEvent } from 'react';
import type { ActiveTab } from '../lib/route';

export type { ActiveTab };

interface SidebarProps {
  user: UserProfile;
  tree: DocumentTreeNode[];
  tags: TagSummary[];
  channelErrorCount?: number;
  activeTab: ActiveTab;
  activeDocId: string | null;
  darkMode: boolean;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onToggleDarkMode: () => void;
  onSelectTab: (tab: ActiveTab) => void;
  onSelectDoc: (id: string) => void;
  onSelectTag: (tag: string) => void;
  onCreateDoc: (parentId: string | null) => void;
  onMoveDoc: (
    docId: string,
    target: { parentId: string | null; prevSiblingId?: string | null; nextSiblingId?: string | null },
  ) => void;
  onDuplicateDoc: (docId: string) => void;
  onArchiveDoc: (docId: string, archived: boolean) => void;
  onDeleteDoc: (docId: string) => void;
  onOpenSearch: () => void;
  onLogout: () => void;
}

type DropPosition = 'before' | 'inside' | 'after';

export function Sidebar({
  user,
  tree,
  tags,
  channelErrorCount = 0,
  activeTab,
  activeDocId,
  darkMode,
  mobileOpen,
  onCloseMobile,
  onToggleDarkMode,
  onSelectTab,
  onSelectDoc,
  onSelectTag,
  onCreateDoc,
  onMoveDoc,
  onDuplicateDoc,
  onArchiveDoc,
  onDeleteDoc,
  onOpenSearch,
  onLogout,
}: SidebarProps) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropHint, setDropHint] = useState<{ id: string; pos: DropPosition } | null>(null);
  const [menuDocId, setMenuDocId] = useState<string | null>(null);
  const [moveTargetDoc, setMoveTargetDoc] = useState<DocumentTreeNode | null>(null);
  const [archivedOpen, setArchivedOpen] = useState(false);

  useEffect(() => {
    if (!menuDocId) return;
    const close = () => setMenuDocId(null);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [menuDocId]);

  const activeTree = useMemo(() => tree.filter((d) => !d.isArchived), [tree]);
  const archivedDocs = useMemo(() => tree.filter((d) => d.isArchived), [tree]);
  const favorites = useMemo(() => activeTree.filter((d) => d.isFavorite), [activeTree]);

  const childrenMap = useMemo(() => {
    const activeIds = new Set(activeTree.map((d) => d.id));
    const map = new Map<string | null, DocumentTreeNode[]>();
    for (const node of activeTree) {
      // If parent is archived, display active child at root so it's never orphaned
      const key = node.parentId && activeIds.has(node.parentId) ? node.parentId : null;
      const list = map.get(key) ?? [];
      list.push(node);
      map.set(key, list);
    }
    return map;
  }, [activeTree]);

  // Compute forbidden target parent IDs (self + descendants) for the "Move to..." picker modal
  const moveForbiddenIds = useMemo(() => {
    if (!moveTargetDoc) return new Set<string>();
    const set = new Set<string>([moveTargetDoc.id]);
    const queue = [moveTargetDoc.id];
    while (queue.length > 0) {
      const curr = queue.shift()!;
      for (const node of tree) {
        if (node.parentId === curr && !set.has(node.id)) {
          set.add(node.id);
          queue.push(node.id);
        }
      }
    }
    return set;
  }, [moveTargetDoc, tree]);

  const flatMoveCandidates = useMemo(() => {
    const out: Array<{ node: DocumentTreeNode; depth: number }> = [];
    const walk = (pid: string | null, depth: number) => {
      for (const n of childrenMap.get(pid) ?? []) {
        if (!moveForbiddenIds.has(n.id)) {
          out.push({ node: n, depth });
          walk(n.id, depth + 1);
        }
      }
    };
    if (moveTargetDoc) walk(null, 0);
    return out;
  }, [childrenMap, moveForbiddenIds, moveTargetDoc]);

  function toggleExpand(id: string) {
    setExpanded((prev) => ({ ...prev, [id]: !(prev[id] ?? true) }));
  }

  function handleDragOver(e: DragEvent<HTMLDivElement>, targetNode: DocumentTreeNode) {
    if (!draggingId || draggingId === targetNode.id) return;
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = (e.clientY - rect.top) / rect.height;
    const pos: DropPosition = ratio < 0.25 ? 'before' : ratio > 0.75 ? 'after' : 'inside';
    setDropHint({ id: targetNode.id, pos });
  }

  function handleDrop(e: DragEvent<HTMLDivElement>, targetNode: DocumentTreeNode) {
    e.preventDefault();
    if (!draggingId || draggingId === targetNode.id || !dropHint) {
      setDraggingId(null);
      setDropHint(null);
      return;
    }

    const pos = dropHint.pos;
    if (pos === 'inside') {
      setExpanded((prev) => ({ ...prev, [targetNode.id]: true }));
      onMoveDoc(draggingId, { parentId: targetNode.id });
    } else {
      const siblings = (childrenMap.get(targetNode.parentId ?? null) ?? []).filter(
        (s) => s.id !== draggingId,
      );
      const idx = siblings.findIndex((s) => s.id === targetNode.id);
      const prevSiblingId = pos === 'before' ? (siblings[idx - 1]?.id ?? null) : targetNode.id;
      const nextSiblingId = pos === 'before' ? targetNode.id : (siblings[idx + 1]?.id ?? null);
      onMoveDoc(draggingId, {
        parentId: targetNode.parentId ?? null,
        prevSiblingId,
        nextSiblingId,
      });
    }

    setDraggingId(null);
    setDropHint(null);
  }

  function renderBranch(parentId: string | null, depth: number) {
    const nodes = childrenMap.get(parentId) ?? [];
    return nodes.map((node) => {
      const kids = childrenMap.get(node.id) ?? [];
      const isExpanded = expanded[node.id] ?? true;
      const isSelected = activeTab === 'doc' && activeDocId === node.id;
      const hint = dropHint?.id === node.id ? dropHint.pos : null;

      return (
        <div key={node.id}>
          <div
            draggable
            onDragStart={() => setDraggingId(node.id)}
            onDragEnd={() => {
              setDraggingId(null);
              setDropHint(null);
            }}
            onDragOver={(e) => handleDragOver(e, node)}
            onDragLeave={() => setDropHint((curr) => (curr?.id === node.id ? null : curr))}
            onDrop={(e) => handleDrop(e, node)}
            onClick={() => onSelectDoc(node.id)}
            style={{ paddingLeft: `${10 + depth * 14}px` }}
            className={`group relative flex items-center gap-1.5 pr-2 py-1.5 mx-1.5 rounded-lg text-sm cursor-pointer select-none transition ${
              isSelected
                ? 'bg-neutral-200/80 dark:bg-neutral-800 text-neutral-950 dark:text-white font-medium'
                : 'text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800/60'
            } ${hint === 'inside' ? 'ring-2 ring-blue-500 bg-blue-50/60 dark:bg-blue-950/30' : ''}`}
          >
            {hint === 'before' && (
              <div className="absolute top-0 left-2 right-2 h-0.5 bg-blue-500 rounded-full" />
            )}
            {hint === 'after' && (
              <div className="absolute bottom-0 left-2 right-2 h-0.5 bg-blue-500 rounded-full" />
            )}

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                toggleExpand(node.id);
              }}
              className={`w-4 h-4 flex items-center justify-center rounded hover:bg-neutral-300/60 dark:hover:bg-neutral-700 ${
                kids.length === 0 ? 'opacity-0 pointer-events-none' : 'opacity-70'
              }`}
            >
              {isExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            </button>

            <span className="text-base leading-none shrink-0">{node.icon || '📄'}</span>
            <span className="truncate flex-1">{node.title}</span>

            {node.isFavorite && <Star className="w-3 h-3 text-amber-500 fill-amber-500 shrink-0" />}
            {node.isPublished && (
              <span title="已公开发布">
                <Globe className="w-3 h-3 text-emerald-500 shrink-0" />
              </span>
            )}

            <button
              type="button"
              title="新建子文档"
              onClick={(e) => {
                e.stopPropagation();
                setExpanded((prev) => ({ ...prev, [node.id]: true }));
                onCreateDoc(node.id);
              }}
              className="opacity-70 md:opacity-0 md:group-hover:opacity-100 p-0.5 rounded hover:bg-neutral-300/70 dark:hover:bg-neutral-700 transition cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              title="更多操作"
              onClick={(e) => {
                e.stopPropagation();
                setMenuDocId((curr) => (curr === node.id ? null : node.id));
              }}
              className={`p-0.5 rounded hover:bg-neutral-300/70 dark:hover:bg-neutral-700 transition cursor-pointer ${
                menuDocId === node.id ? 'opacity-100 bg-neutral-200 dark:bg-neutral-700' : 'opacity-70 md:opacity-0 md:group-hover:opacity-100'
              }`}
            >
              <MoreHorizontal className="w-3.5 h-3.5" />
            </button>

            {menuDocId === node.id && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="absolute right-1 top-full mt-1 z-50 w-40 rounded-xl border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 shadow-xl py-1 text-xs"
              >
                <button
                  type="button"
                  onClick={() => {
                    setMenuDocId(null);
                    setExpanded((prev) => ({ ...prev, [node.id]: true }));
                    onCreateDoc(node.id);
                  }}
                  className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5 text-neutral-400" />
                  新建子文档
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMenuDocId(null);
                    onDuplicateDoc(node.id);
                  }}
                  className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5 text-neutral-400" />
                  复制文档
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMenuDocId(null);
                    setMoveTargetDoc(node);
                  }}
                  className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
                >
                  <FolderInput className="w-3.5 h-3.5 text-neutral-400" />
                  移动到...
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMenuDocId(null);
                    onArchiveDoc(node.id, true);
                  }}
                  className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
                >
                  <Archive className="w-3.5 h-3.5 text-neutral-400" />
                  归档文档
                </button>
                <div className="my-1 border-t border-neutral-100 dark:border-neutral-800" />
                <button
                  type="button"
                  onClick={() => {
                    setMenuDocId(null);
                    onDeleteDoc(node.id);
                  }}
                  className="w-full px-3 py-1.5 text-left flex items-center gap-2 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  移入回收站
                </button>
              </div>
            )}
          </div>

          {kids.length > 0 && isExpanded && renderBranch(node.id, depth + 1)}
        </div>
      );
    });
  }

  return (
    <>
      {/* Mobile Backdrop */}
      {mobileOpen && (
        <div
          onClick={onCloseMobile}
          className="fixed inset-0 z-30 bg-black/40 backdrop-blur-[1px] md:hidden"
        />
      )}

      <aside
        className={`fixed inset-y-0 left-0 z-40 w-72 max-w-[82vw] md:static md:w-64 md:max-w-none shrink-0 border-r border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900 md:bg-neutral-50/70 md:dark:bg-neutral-900/60 flex flex-col h-dvh md:h-full shadow-xl md:shadow-none transition-transform duration-200 ease-out ${
          mobileOpen ? 'translate-x-0' : '-translate-x-full md:translate-x-0'
        }`}
      >
        {/* Workspace Header */}
        <div className="px-3.5 py-3 flex items-center justify-between border-b border-neutral-200/70 dark:border-neutral-800">
          <button
            type="button"
            onClick={() => onSelectTab('home')}
            title="回到总览"
            className="flex items-center gap-2 min-w-0 text-left hover:opacity-80 transition cursor-pointer"
          >
            <span className="text-lg">{user.workspaceIcon || '🐱'}</span>
            <div className="min-w-0">
              <div className="text-sm font-semibold truncate">{user.workspaceName}</div>
              <div className="text-[11px] text-neutral-500 truncate">{user.email ?? user.displayName}</div>
            </div>
          </button>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={onToggleDarkMode}
              title="切换明暗主题"
              className="p-1.5 rounded-lg text-neutral-500 hover:bg-neutral-200/70 dark:hover:bg-neutral-800 cursor-pointer"
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={onCloseMobile}
              title="收起侧边栏"
              className="md:hidden p-1.5 rounded-lg text-neutral-500 hover:bg-neutral-200/70 dark:hover:bg-neutral-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

      {/* Quick Actions */}
      <div className="p-2 space-y-0.5">
        <button
          type="button"
          onClick={() => onSelectTab('home')}
          className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-sm cursor-pointer ${
            activeTab === 'home'
              ? 'bg-neutral-200/80 dark:bg-neutral-800 font-medium'
              : 'text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200/60 dark:hover:bg-neutral-800'
          }`}
        >
          <Home className="w-4 h-4 text-sky-500" />
          总览
        </button>

        <button
          type="button"
          onClick={onOpenSearch}
          className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-sm text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200/60 dark:hover:bg-neutral-800 cursor-pointer"
        >
          <span className="flex items-center gap-2">
            <Search className="w-4 h-4 text-neutral-400" />
            搜索
          </span>
          <kbd className="text-[10px] px-1.5 py-0.5 rounded bg-neutral-200/80 dark:bg-neutral-800 text-neutral-500">
            Ctrl K
          </kbd>
        </button>

        <button
          type="button"
          onClick={() => onSelectTab('reminders')}
          className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-sm cursor-pointer ${
            activeTab === 'reminders'
              ? 'bg-neutral-200/80 dark:bg-neutral-800 font-medium'
              : 'text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200/60 dark:hover:bg-neutral-800'
          }`}
        >
          <Bell className="w-4 h-4 text-indigo-500" />
          日程提醒
        </button>

        <button
          type="button"
          onClick={() => onSelectTab('subscriptions')}
          className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-sm cursor-pointer ${
            activeTab === 'subscriptions'
              ? 'bg-neutral-200/80 dark:bg-neutral-800 font-medium'
              : 'text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200/60 dark:hover:bg-neutral-800'
          }`}
        >
          <CreditCard className="w-4 h-4 text-rose-500" />
          订阅记录
        </button>
      </div>

      <div className="flex-1 overflow-y-auto py-1">
        {/* Favorites Section */}
        {favorites.length > 0 && (
          <div className="mb-3">
            <div className="px-3.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-neutral-400 flex items-center gap-1">
              <Star className="w-3 h-3 text-amber-500" />
              收藏夹
            </div>
            {favorites.map((fav) => (
              <button
                key={`fav-${fav.id}`}
                type="button"
                onClick={() => onSelectDoc(fav.id)}
                className={`w-[calc(100%-12px)] mx-1.5 px-2.5 py-1.5 rounded-lg text-sm flex items-center gap-2 text-left cursor-pointer transition ${
                  activeTab === 'doc' && activeDocId === fav.id
                    ? 'bg-neutral-200/80 dark:bg-neutral-800 font-medium'
                    : 'text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800/60'
                }`}
              >
                <span className="shrink-0">{fav.icon || '📄'}</span>
                <span className="truncate flex-1">{fav.title}</span>
              </button>
            ))}
          </div>
        )}

        {/* Document Tree */}
        <div className="px-3.5 pt-1 pb-1 flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-neutral-400">
          <span>文档树（可拖拽排序）</span>
          <button
            type="button"
            onClick={() => onCreateDoc(null)}
            title="新建根文档"
            className="p-1 rounded hover:bg-neutral-200 dark:hover:bg-neutral-800 text-neutral-600 dark:text-neutral-300 cursor-pointer"
          >
            <FilePlus2 className="w-3.5 h-3.5" />
          </button>
        </div>

        {activeTree.length === 0 ? (
          <div className="px-4 py-6 text-center text-xs text-neutral-400">
            还没有文档，点击上方 + 新建
          </div>
        ) : (
          renderBranch(null, 0)
        )}

        {/* Collapsible Archived Documents Section */}
        {archivedDocs.length > 0 && (
          <div className="mt-4">
            <button
              type="button"
              onClick={() => setArchivedOpen((o) => !o)}
              className="w-full px-3.5 py-1 flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-neutral-400 hover:text-neutral-600 dark:hover:text-neutral-200 cursor-pointer"
            >
              <span className="inline-flex items-center gap-1">
                <Archive className="w-3 h-3" />
                已归档 ({archivedDocs.length})
              </span>
              {archivedOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            </button>
            {archivedOpen && (
              <div className="mt-0.5 space-y-0.5">
                {archivedDocs.map((arch) => (
                  <div
                    key={arch.id}
                    onClick={() => onSelectDoc(arch.id)}
                    className={`group flex items-center gap-1.5 px-3 py-1.5 mx-1.5 rounded-lg text-xs cursor-pointer transition ${
                      activeTab === 'doc' && activeDocId === arch.id
                        ? 'bg-neutral-200/80 dark:bg-neutral-800 text-neutral-950 dark:text-white font-medium'
                        : 'text-neutral-500 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800/60'
                    }`}
                  >
                    <span className="shrink-0">{arch.icon || '📄'}</span>
                    <span className="truncate flex-1">{arch.title}</span>
                    <button
                      type="button"
                      title="取消归档"
                      onClick={(e) => {
                        e.stopPropagation();
                        onArchiveDoc(arch.id, false);
                      }}
                      className="opacity-70 md:opacity-0 md:group-hover:opacity-100 p-0.5 rounded hover:bg-neutral-300/70 dark:hover:bg-neutral-700 cursor-pointer"
                    >
                      <ArchiveRestore className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Tags Quick Filter */}
        {tags.length > 0 && (
          <div className="mt-4 px-3.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-neutral-400 flex items-center gap-1 mb-1.5">
              <Tag className="w-3 h-3" />
              标签
            </div>
            <div className="flex flex-wrap gap-1">
              {tags.slice(0, 10).map((t) => (
                <button
                  key={t.tag}
                  type="button"
                  onClick={() => onSelectTag(t.tag)}
                  className="px-2 py-0.5 rounded-full text-[11px] bg-neutral-200/70 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300 hover:bg-indigo-100 dark:hover:bg-indigo-950/60 hover:text-indigo-700 dark:hover:text-indigo-300 transition cursor-pointer"
                >
                  #{t.tag} <span className="opacity-60">{t.count}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Footer Nav */}
      <div className="p-2 border-t border-neutral-200/70 dark:border-neutral-800 space-y-0.5 text-sm">
        <button
          type="button"
          onClick={() => onSelectTab('trash')}
          className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg cursor-pointer ${
            activeTab === 'trash'
              ? 'bg-neutral-200/80 dark:bg-neutral-800 font-medium'
              : 'text-neutral-600 dark:text-neutral-400 hover:bg-neutral-200/60 dark:hover:bg-neutral-800'
          }`}
        >
          <Trash2 className="w-4 h-4" />
          回收站
        </button>
        <button
          type="button"
          onClick={() => onSelectTab('settings')}
          className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg cursor-pointer ${
            activeTab === 'settings'
              ? 'bg-neutral-200/80 dark:bg-neutral-800 font-medium'
              : 'text-neutral-600 dark:text-neutral-400 hover:bg-neutral-200/60 dark:hover:bg-neutral-800'
          }`}
        >
          <span className="flex items-center gap-2">
            <Settings className="w-4 h-4" />
            设置
          </span>
          {channelErrorCount > 0 && (
            <span
              title={`${channelErrorCount} 个推送渠道存在投递异常`}
              className="px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-red-500 text-white leading-none"
            >
              {channelErrorCount}
            </span>
          )}
        </button>
        <button
          type="button"
          onClick={onLogout}
          className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-neutral-500 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
        >
          <LogOut className="w-4 h-4" />
          退出登录
        </button>
      </div>
    </aside>

    {/* Mobile-Friendly "Move to..." Parent Document Picker Modal */}
    {moveTargetDoc && (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-4"
        onClick={() => setMoveTargetDoc(null)}
      >
        <div
          onClick={(e) => e.stopPropagation()}
          className="w-full max-w-md rounded-2xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-2xl overflow-hidden flex flex-col max-h-[75vh]"
        >
          <div className="px-4 py-3.5 border-b border-neutral-200 dark:border-neutral-800 flex items-center justify-between gap-2">
            <div className="text-sm font-semibold truncate">
              移动「{moveTargetDoc.icon || '📄'} {moveTargetDoc.title}」到...
            </div>
            <button
              type="button"
              onClick={() => setMoveTargetDoc(null)}
              className="p-1 rounded-lg hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="overflow-y-auto p-2 space-y-0.5">
            <button
              type="button"
              onClick={() => {
                const docId = moveTargetDoc.id;
                setMoveTargetDoc(null);
                onMoveDoc(docId, { parentId: null });
              }}
              className={`w-full text-left px-3 py-2 rounded-xl text-sm flex items-center gap-2 cursor-pointer transition ${
                moveTargetDoc.parentId === null
                  ? 'bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 font-medium'
                  : 'hover:bg-neutral-100 dark:hover:bg-neutral-800'
              }`}
            >
              <span>🏠</span>
              <span>工作区根目录</span>
            </button>
            {flatMoveCandidates.map(({ node, depth }) => (
              <button
                key={node.id}
                type="button"
                style={{ paddingLeft: `${12 + depth * 16}px` }}
                onClick={() => {
                  const docId = moveTargetDoc.id;
                  setMoveTargetDoc(null);
                  setExpanded((prev) => ({ ...prev, [node.id]: true }));
                  onMoveDoc(docId, { parentId: node.id });
                }}
                className={`w-full text-left pr-3 py-2 rounded-xl text-sm flex items-center gap-2 cursor-pointer transition ${
                  moveTargetDoc.parentId === node.id
                    ? 'bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 font-medium'
                    : 'hover:bg-neutral-100 dark:hover:bg-neutral-800'
                }`}
              >
                <span className="shrink-0">{node.icon || '📄'}</span>
                <span className="truncate">{node.title}</span>
              </button>
            ))}
          </div>
        </div>
      </div>
    )}
    </>
  );
}
