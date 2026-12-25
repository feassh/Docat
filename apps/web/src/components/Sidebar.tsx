import type { DocumentTreeNode, TagSummary, UserProfile } from '@docat/shared';
import {
  Bell,
  ChevronDown,
  ChevronRight,
  CreditCard,
  FilePlus2,
  Globe,
  LogOut,
  Moon,
  Plus,
  Search,
  Send,
  Settings,
  ShieldCheck,
  Star,
  Sun,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { useMemo, useState, type DragEvent } from 'react';

export type ActiveTab = 'doc' | 'reminders' | 'subscriptions' | 'channels' | 'settings' | 'trash' | 'admin';

interface SidebarProps {
  user: UserProfile;
  tree: DocumentTreeNode[];
  tags: TagSummary[];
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
  onOpenSearch: () => void;
  onLogout: () => void;
}

type DropPosition = 'before' | 'inside' | 'after';

export function Sidebar({
  user,
  tree,
  tags,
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
  onOpenSearch,
  onLogout,
}: SidebarProps) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropHint, setDropHint] = useState<{ id: string; pos: DropPosition } | null>(null);

  const favorites = useMemo(() => tree.filter((d) => d.isFavorite), [tree]);

  const childrenMap = useMemo(() => {
    const map = new Map<string | null, DocumentTreeNode[]>();
    for (const node of tree) {
      const key = node.parentId ?? null;
      const list = map.get(key) ?? [];
      list.push(node);
      map.set(key, list);
    }
    return map;
  }, [tree]);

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
              className="opacity-70 md:opacity-0 md:group-hover:opacity-100 p-0.5 rounded hover:bg-neutral-300/70 dark:hover:bg-neutral-700 transition"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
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
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-lg">🐱</span>
            <div className="min-w-0">
              <div className="text-sm font-semibold truncate">{user.workspaceName}</div>
              <div className="text-[11px] text-neutral-500 truncate">{user.email ?? user.displayName}</div>
            </div>
          </div>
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
          onClick={onOpenSearch}
          className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-sm text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200/60 dark:hover:bg-neutral-800 cursor-pointer"
        >
          <span className="flex items-center gap-2">
            <Search className="w-4 h-4 text-neutral-400" />
            全文搜索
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

        <button
          type="button"
          onClick={() => onSelectTab('channels')}
          className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-sm cursor-pointer ${
            activeTab === 'channels'
              ? 'bg-neutral-200/80 dark:bg-neutral-800 font-medium'
              : 'text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200/60 dark:hover:bg-neutral-800'
          }`}
        >
          <Send className="w-4 h-4 text-emerald-500" />
          推送渠道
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

        {tree.length === 0 ? (
          <div className="px-4 py-6 text-center text-xs text-neutral-400">
            还没有文档，点击上方 + 新建
          </div>
        ) : (
          renderBranch(null, 0)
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
        {user.role === 'admin' && (
          <button
            type="button"
            onClick={() => onSelectTab('admin')}
            className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg cursor-pointer ${
              activeTab === 'admin'
                ? 'bg-indigo-100/80 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 font-medium'
                : 'text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/30'
            }`}
          >
            <ShieldCheck className="w-4 h-4" />
            邀请码管理
          </button>
        )}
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
          className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg cursor-pointer ${
            activeTab === 'settings'
              ? 'bg-neutral-200/80 dark:bg-neutral-800 font-medium'
              : 'text-neutral-600 dark:text-neutral-400 hover:bg-neutral-200/60 dark:hover:bg-neutral-800'
          }`}
        >
          <Settings className="w-4 h-4" />
          设置与导出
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
    </>
  );
}
