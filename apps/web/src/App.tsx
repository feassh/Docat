import type { ChannelSummary, DocumentTreeNode, TagSummary, UserProfile } from '@docat/shared';
import { FilePlus2, Loader2, Menu, Search } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { AuthScreen } from './components/AuthScreen';
import { DocumentWorkspace } from './components/DocumentWorkspace';
import { HomeView } from './components/HomeView';
import { RemindersView } from './components/RemindersView';
import { SearchModal } from './components/SearchModal';
import { SettingsView } from './components/SettingsView';
import { Sidebar } from './components/Sidebar';
import { SubscriptionsView } from './components/SubscriptionsView';
import { TrashView } from './components/TrashView';
import { api } from './lib/api';
import {
  HOME_ROUTE,
  loadLastRoute,
  parseUrlRoute,
  resolveInitialRoute,
  saveLastRoute,
  syncBrowserUrl,
  validateRoute,
  type ActiveTab,
  type AppRoute,
  type SettingsSection,
} from './lib/route';

const TAB_TITLES: Record<ActiveTab, string> = {
  home: '总览',
  doc: '文档',
  reminders: '日程提醒',
  subscriptions: '订阅记录',
  settings: '设置',
  trash: '回收站',
};

export function App() {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [booting, setBooting] = useState(true);
  const [tree, setTree] = useState<DocumentTreeNode[]>([]);
  const [tags, setTags] = useState<TagSummary[]>([]);
  const [channels, setChannels] = useState<ChannelSummary[]>([]);
  const [route, setRoute] = useState<AppRoute>(HOME_ROUTE);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchInitialQuery, setSearchInitialQuery] = useState('');
  const [searchInitialTag, setSearchInitialTag] = useState('');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [darkMode, setDarkMode] = useState(() => {
    const saved = localStorage.getItem('docat_theme');
    return saved === 'dark';
  });

  const activeTab = route.tab;
  const activeDocId = route.docId;
  const settingsSection = route.settingsSection;

  const navigate = useCallback(
    (
      next: AppRoute,
      mode: 'push' | 'replace' = 'push',
      opts?: { preserveSearch?: boolean; preserveHash?: boolean; userOverride?: UserProfile | null },
    ) => {
      const targetUser = opts?.userOverride !== undefined ? opts.userOverride : user;
      const sanitized: AppRoute =
        next.tab === 'settings' && next.settingsSection === 'invites' && targetUser?.role !== 'admin'
          ? { tab: 'settings', docId: null, settingsSection: 'general' }
          : next.tab === 'doc' && !next.docId
            ? HOME_ROUTE
            : next;

      setRoute(sanitized);
      syncBrowserUrl(sanitized, mode, {
        preserveSearch: opts?.preserveSearch,
        preserveHash: opts?.preserveHash,
      });
      if (targetUser) {
        saveLastRoute(targetUser.id, sanitized);
      }
    },
    [user],
  );

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    localStorage.setItem('docat_theme', darkMode ? 'dark' : 'light');
  }, [darkMode]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (user) {
          setSearchInitialQuery('');
          setSearchInitialTag('');
          setSearchOpen((o) => !o);
        }
      } else if (e.key === 'Escape') {
        setMobileMenuOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [user]);

  // Support browser Back / Forward buttons cleanly
  useEffect(() => {
    if (!user) return;
    const onPopState = () => {
      const docIds = new Set(tree.map((d) => d.id));
      const parsed = parseUrlRoute(window.location.pathname, window.location.search);
      const validated = validateRoute(parsed.route, { role: user.role, docIds }) ?? HOME_ROUTE;
      setRoute(validated);
      saveLastRoute(user.id, validated);
      if (validated.tab === 'home' && window.location.pathname !== '/') {
        syncBrowserUrl(HOME_ROUTE, 'replace');
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [user, tree]);

  const loadWorkspaceData = useCallback(async () => {
    const [treeRes, chRes, tagRes] = await Promise.all([
      api.getTree(),
      api.getChannels(),
      api.getTags(),
    ]);
    setTree(treeRes.items);
    setChannels(chRes.items);
    setTags(tagRes.items);
    return treeRes.items;
  }, []);

  const hydrateSession = useCallback(async (profile: UserProfile) => {
    const [treeRes, chRes, tagRes] = await Promise.all([
      api.getTree(),
      api.getChannels(),
      api.getTags(),
    ]);
    const docIds = new Set(treeRes.items.map((d) => d.id));
    const savedRoute = loadLastRoute(profile.id);
    const { route: initialRoute, preserveSearch } = resolveInitialRoute({
      pathname: window.location.pathname,
      search: window.location.search,
      role: profile.role,
      docIds,
      savedRoute,
    });

    setUser(profile);
    setTree(treeRes.items);
    setChannels(chRes.items);
    setTags(tagRes.items);
    setRoute(initialRoute);
    saveLastRoute(profile.id, initialRoute);
    syncBrowserUrl(initialRoute, 'replace', {
      preserveSearch,
      preserveHash: true,
    });
  }, []);

  useEffect(() => {
    api
      .me()
      .then((profile) => hydrateSession(profile))
      .catch(() => {
        setUser(null);
      })
      .finally(() => setBooting(false));
  }, [hydrateSession]);

  async function handleAuthenticated(profile: UserProfile) {
    await hydrateSession(profile);
  }

  function handleSelectTab(tab: ActiveTab) {
    setMobileMenuOpen(false);
    if (tab === 'doc') {
      if (activeDocId && tree.some((d) => d.id === activeDocId)) {
        navigate({ tab: 'doc', docId: activeDocId, settingsSection: 'general' });
      } else {
        navigate(HOME_ROUTE);
      }
      return;
    }
    if (tab === 'settings') {
      navigate({ tab: 'settings', docId: null, settingsSection });
      return;
    }
    navigate({ tab, docId: null, settingsSection: 'general' });
  }

  function handleOpenDoc(docId: string) {
    setMobileMenuOpen(false);
    navigate({ tab: 'doc', docId, settingsSection: 'general' });
  }

  function openSettings(section: SettingsSection = 'general') {
    setMobileMenuOpen(false);
    navigate({ tab: 'settings', docId: null, settingsSection: section });
  }

  function openSearch(opts?: { query?: string; tag?: string }) {
    setSearchInitialQuery(opts?.query ?? '');
    setSearchInitialTag(opts?.tag ?? '');
    setSearchOpen(true);
    setMobileMenuOpen(false);
  }

  async function handleCreateDoc(parentId: string | null) {
    const created = await api.createDocument({ parentId, title: '未命名文档' });
    await loadWorkspaceData();
    setMobileMenuOpen(false);
    navigate({ tab: 'doc', docId: created.id, settingsSection: 'general' });
  }

  async function handleMoveDoc(
    docId: string,
    target: { parentId: string | null; prevSiblingId?: string | null; nextSiblingId?: string | null },
  ) {
    await api.moveDocument(docId, target);
    await loadWorkspaceData();
  }

  async function handleDuplicateDoc(docId: string) {
    const copy = await api.duplicateDocument(docId);
    await loadWorkspaceData();
    setMobileMenuOpen(false);
    navigate({ tab: 'doc', docId: copy.id, settingsSection: 'general' });
  }

  async function handleArchiveDoc(docId: string, archived: boolean) {
    const detail = await api.getDocument(docId);
    await api.updateDocument(docId, { isArchived: archived, version: detail.version });
    await loadWorkspaceData();
  }

  async function handleDeleteDoc(docId: string) {
    const target = tree.find((d) => d.id === docId);
    if (!confirm(`确定将「${target?.title ?? '此文档'}」（及其所有子文档）移入回收站吗？`)) return;
    await api.deleteDocument(docId, false);
    await loadWorkspaceData();
    if (activeDocId === docId) {
      navigate(HOME_ROUTE, 'replace');
    }
  }

  async function handleLogout() {
    await api.logout();
    setUser(null);
    setTree([]);
    setTags([]);
    setChannels([]);
    setRoute(HOME_ROUTE);
    syncBrowserUrl(HOME_ROUTE, 'replace');
    setMobileMenuOpen(false);
  }

  if (booting) {
    return (
      <div className="min-h-dvh flex items-center justify-center text-neutral-400 gap-2">
        <Loader2 className="w-5 h-5 animate-spin" />
        <span className="text-sm">正在连接 Docat...</span>
      </div>
    );
  }

  if (!user) {
    return <AuthScreen onAuthenticated={(u) => void handleAuthenticated(u)} />;
  }

  const showSharedMobileBar = !(activeTab === 'doc' && activeDocId);
  const channelErrorCount = channels.filter((c) => Boolean(c.lastError)).length;

  return (
    <div className="flex h-dvh w-full overflow-hidden bg-white dark:bg-neutral-950 text-neutral-900 dark:text-neutral-100">
      <Sidebar
        user={user}
        tree={tree}
        tags={tags}
        channelErrorCount={channelErrorCount}
        activeTab={activeTab}
        activeDocId={activeDocId}
        darkMode={darkMode}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        onToggleDarkMode={() => setDarkMode((d) => !d)}
        onSelectTab={handleSelectTab}
        onSelectDoc={handleOpenDoc}
        onSelectTag={(tag) => openSearch({ tag })}
        onCreateDoc={(pid) => void handleCreateDoc(pid)}
        onMoveDoc={(id, t) => void handleMoveDoc(id, t)}
        onDuplicateDoc={(id) => void handleDuplicateDoc(id)}
        onArchiveDoc={(id, arch) => void handleArchiveDoc(id, arch)}
        onDeleteDoc={(id) => void handleDeleteDoc(id)}
        onOpenSearch={() => openSearch()}
        onLogout={() => void handleLogout()}
      />

      <div className="flex-1 min-w-0 flex flex-col h-full overflow-hidden">
        {/* Compact Mobile Top Bar for non-editor views (DocumentWorkspace embeds its own menu button to save vertical space) */}
        {showSharedMobileBar && (
          <header className="md:hidden h-12 px-3 border-b border-neutral-200/80 dark:border-neutral-800 flex items-center justify-between shrink-0 bg-white dark:bg-neutral-950">
            <div className="flex items-center gap-2 min-w-0">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                aria-label="打开侧边栏菜单"
                className="p-2 -ml-1 rounded-lg hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
              >
                <Menu className="w-5 h-5" />
              </button>
              <span className="font-semibold text-sm truncate">🐱 {TAB_TITLES[activeTab]}</span>
            </div>
            <button
              type="button"
              onClick={() => openSearch()}
              aria-label="搜索文档"
              className="p-2 rounded-lg text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
            >
              <Search className="w-4 h-4" />
            </button>
          </header>
        )}

        {activeTab === 'home' && (
          <HomeView
            user={user}
            tree={tree}
            tags={tags}
            channels={channels}
            onOpenDoc={handleOpenDoc}
            onCreateDoc={() => void handleCreateDoc(null)}
            onOpenSearch={(q) => openSearch({ query: q })}
            onSelectTag={(tag) => openSearch({ tag })}
            onNavigateTab={(tab) => handleSelectTab(tab)}
            onOpenChannelSettings={() => openSettings('channels')}
            onOpenPublishedSettings={() => openSettings('published')}
          />
        )}

        {activeTab === 'doc' &&
          (activeDocId ? (
            <DocumentWorkspace
              docId={activeDocId}
              docs={tree}
              userTimezone={user.timezone}
              autoRevisionEnabled={user.autoRevisionEnabled}
              channels={channels}
              onOpenMobileMenu={() => setMobileMenuOpen(true)}
              onOpenDoc={handleOpenDoc}
              onOpenSettings={() => openSettings('general')}
              onTreeMutated={() => void loadWorkspaceData()}
              onDocDeleted={async (deletedId) => {
                const [res, tagRes] = await Promise.all([api.getTree(), api.getTags()]);
                setTree(res.items);
                setTags(tagRes.items);
                if (activeDocId === deletedId) {
                  navigate(HOME_ROUTE, 'replace');
                }
              }}
            />
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center text-neutral-400 gap-3 px-6 text-center">
              <div className="text-4xl">🐱</div>
              <p className="text-sm">选择侧边栏文档，或新建一篇 Markdown 笔记</p>
              <button
                type="button"
                onClick={() => void handleCreateDoc(null)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 text-sm font-medium cursor-pointer"
              >
                <FilePlus2 className="w-4 h-4" />
                新建第一篇文档
              </button>
            </div>
          ))}

        {activeTab === 'reminders' && (
          <RemindersView
            user={user}
            docs={tree}
            channels={channels}
            onOpenDoc={handleOpenDoc}
            onOpenChannelSettings={() => openSettings('channels')}
          />
        )}

        {activeTab === 'subscriptions' && (
          <SubscriptionsView
            user={user}
            docs={tree}
            channels={channels}
            onOpenDoc={handleOpenDoc}
            onOpenChannelSettings={() => openSettings('channels')}
            onUserUpdated={(u) => setUser(u)}
          />
        )}

        {activeTab === 'settings' && (
          <SettingsView
            user={user}
            tree={tree}
            channels={channels}
            activeSection={settingsSection}
            onSelectSection={(sec) => navigate({ tab: 'settings', docId: null, settingsSection: sec })}
            onUpdated={(u) => setUser(u)}
            onChannelsChanged={() => void loadWorkspaceData()}
            onOpenDoc={handleOpenDoc}
            onDocumentsImported={async (firstDocId) => {
              await loadWorkspaceData();
              if (firstDocId) {
                navigate({ tab: 'doc', docId: firstDocId, settingsSection: 'general' });
              }
            }}
            onForceLogout={() => void handleLogout()}
          />
        )}

        {activeTab === 'trash' && (
          <TrashView
            onRestored={async (docId) => {
              await loadWorkspaceData();
              navigate({ tab: 'doc', docId, settingsSection: 'general' });
            }}
          />
        )}
      </div>

      {searchOpen && (
        <SearchModal
          initialQuery={searchInitialQuery}
          initialTag={searchInitialTag}
          tags={tags}
          onClose={() => setSearchOpen(false)}
          onSelectDoc={handleOpenDoc}
          onNavigateTab={(tab) => handleSelectTab(tab)}
        />
      )}
    </div>
  );
}
