import type { ChannelSummary, DocumentTreeNode, TagSummary, UserProfile } from '@docat/shared';
import { FilePlus2, Loader2, Menu, Search } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { AuthScreen } from './components/AuthScreen';
import { DocumentWorkspace } from './components/DocumentWorkspace';
import { RemindersView } from './components/RemindersView';
import { SearchModal } from './components/SearchModal';
import { SettingsView, type SettingsSection } from './components/SettingsView';
import { Sidebar, type ActiveTab } from './components/Sidebar';
import { SubscriptionsView } from './components/SubscriptionsView';
import { TrashView } from './components/TrashView';
import { api } from './lib/api';

const TAB_TITLES: Record<ActiveTab, string> = {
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
  const [activeTab, setActiveTab] = useState<ActiveTab>('doc');
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('general');
  const [activeDocId, setActiveDocId] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchInitialTag, setSearchInitialTag] = useState('');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [darkMode, setDarkMode] = useState(() => {
    const saved = localStorage.getItem('docat_theme');
    return saved === 'dark';
  });

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    localStorage.setItem('docat_theme', darkMode ? 'dark' : 'light');
  }, [darkMode]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (user) {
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

  const loadWorkspaceData = useCallback(
    async (keepActive = true) => {
      const [treeRes, chRes, tagRes] = await Promise.all([
        api.getTree(),
        api.getChannels(),
        api.getTags(),
      ]);
      setTree(treeRes.items);
      setChannels(chRes.items);
      setTags(tagRes.items);
      if (!keepActive || !activeDocId) {
        const firstId = treeRes.items[0]?.id ?? null;
        setActiveDocId((curr) => curr ?? firstId);
      }
    },
    [activeDocId],
  );

  useEffect(() => {
    api
      .me()
      .then(async (profile) => {
        setUser(profile);
        const [treeRes, chRes, tagRes] = await Promise.all([
          api.getTree(),
          api.getChannels(),
          api.getTags(),
        ]);
        setTree(treeRes.items);
        setChannels(chRes.items);
        setTags(tagRes.items);

        const m = /^\/docs\/([0-9a-f-]{36})/i.exec(window.location.pathname);
        if (m && m[1] && treeRes.items.some((d) => d.id === m[1])) {
          setActiveDocId(m[1]);
        } else {
          setActiveDocId(treeRes.items[0]?.id ?? null);
        }

        const params = new URLSearchParams(window.location.search);
        const tabParam = params.get('tab');
        const sectionParam = params.get('section');
        if (tabParam === 'settings' || tabParam === 'channels' || tabParam === 'admin') {
          setActiveTab('settings');
          if (params.get('githubBound') === '1' || params.get('authError')) {
            setSettingsSection('general');
          } else if (tabParam === 'channels' || sectionParam === 'channels') {
            setSettingsSection('channels');
          } else if ((tabParam === 'admin' || sectionParam === 'invites') && profile.role === 'admin') {
            setSettingsSection('invites');
          } else if (sectionParam === 'data') {
            setSettingsSection('data');
          } else {
            setSettingsSection('general');
          }
        }
      })
      .catch(() => {
        setUser(null);
      })
      .finally(() => setBooting(false));
  }, []);

  async function handleAuthenticated(profile: UserProfile) {
    setUser(profile);
    const [treeRes, chRes, tagRes] = await Promise.all([
      api.getTree(),
      api.getChannels(),
      api.getTags(),
    ]);
    setTree(treeRes.items);
    setChannels(chRes.items);
    setTags(tagRes.items);
    setActiveDocId(treeRes.items[0]?.id ?? null);
    setActiveTab('doc');
  }

  async function handleCreateDoc(parentId: string | null) {
    const created = await api.createDocument({ parentId, title: '未命名文档' });
    await loadWorkspaceData(true);
    setActiveDocId(created.id);
    setActiveTab('doc');
    setMobileMenuOpen(false);
  }

  async function handleMoveDoc(
    docId: string,
    target: { parentId: string | null; prevSiblingId?: string | null; nextSiblingId?: string | null },
  ) {
    await api.moveDocument(docId, target);
    await loadWorkspaceData(true);
  }

  async function handleLogout() {
    await api.logout();
    setUser(null);
    setTree([]);
    setTags([]);
    setChannels([]);
    setActiveDocId(null);
    setSettingsSection('general');
    setMobileMenuOpen(false);
  }

  function openSettings(section: SettingsSection = 'general') {
    setSettingsSection(section === 'invites' && user?.role !== 'admin' ? 'general' : section);
    setActiveTab('settings');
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

  return (
    <div className="flex h-dvh w-full overflow-hidden bg-white dark:bg-neutral-950 text-neutral-900 dark:text-neutral-100">
      <Sidebar
        user={user}
        tree={tree}
        tags={tags}
        activeTab={activeTab}
        activeDocId={activeDocId}
        darkMode={darkMode}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        onToggleDarkMode={() => setDarkMode((d) => !d)}
        onSelectTab={(tab) => {
          setActiveTab(tab);
          setMobileMenuOpen(false);
        }}
        onSelectDoc={(id) => {
          setActiveDocId(id);
          setActiveTab('doc');
          setMobileMenuOpen(false);
        }}
        onSelectTag={(tag) => {
          setSearchInitialTag(tag);
          setSearchOpen(true);
          setMobileMenuOpen(false);
        }}
        onCreateDoc={(pid) => void handleCreateDoc(pid)}
        onMoveDoc={(id, t) => void handleMoveDoc(id, t)}
        onOpenSearch={() => {
          setSearchInitialTag('');
          setSearchOpen(true);
          setMobileMenuOpen(false);
        }}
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
              onClick={() => {
                setSearchInitialTag('');
                setSearchOpen(true);
              }}
              aria-label="搜索文档"
              className="p-2 rounded-lg text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
            >
              <Search className="w-4 h-4" />
            </button>
          </header>
        )}

        {activeTab === 'doc' &&
          (activeDocId ? (
            <DocumentWorkspace
              docId={activeDocId}
              userTimezone={user.timezone}
              channels={channels}
              onOpenMobileMenu={() => setMobileMenuOpen(true)}
              onOpenDoc={(id) => {
                setActiveDocId(id);
                setActiveTab('doc');
              }}
              onTreeMutated={() => void loadWorkspaceData(true)}
              onDocDeleted={async (deletedId) => {
                const [res, tagRes] = await Promise.all([api.getTree(), api.getTags()]);
                setTree(res.items);
                setTags(tagRes.items);
                if (activeDocId === deletedId) {
                  setActiveDocId(res.items[0]?.id ?? null);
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
            onOpenDoc={(id) => {
              setActiveDocId(id);
              setActiveTab('doc');
            }}
            onOpenChannelSettings={() => openSettings('channels')}
          />
        )}

        {activeTab === 'subscriptions' && (
          <SubscriptionsView
            user={user}
            docs={tree}
            channels={channels}
            onOpenDoc={(id) => {
              setActiveDocId(id);
              setActiveTab('doc');
            }}
            onOpenChannelSettings={() => openSettings('channels')}
          />
        )}

        {activeTab === 'settings' && (
          <SettingsView
            user={user}
            channels={channels}
            activeSection={settingsSection}
            onSelectSection={setSettingsSection}
            onUpdated={(u) => setUser(u)}
            onChannelsChanged={() => void loadWorkspaceData(true)}
          />
        )}

        {activeTab === 'trash' && (
          <TrashView
            onRestored={async (docId) => {
              await loadWorkspaceData(true);
              setActiveDocId(docId);
              setActiveTab('doc');
            }}
          />
        )}
      </div>

      {searchOpen && (
        <SearchModal
          initialTag={searchInitialTag}
          tags={tags}
          onClose={() => setSearchOpen(false)}
          onSelectDoc={(id) => {
            setActiveDocId(id);
            setActiveTab('doc');
          }}
        />
      )}
    </div>
  );
}
