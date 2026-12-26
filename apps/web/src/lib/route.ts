export type ActiveTab = 'home' | 'doc' | 'reminders' | 'subscriptions' | 'settings' | 'trash';
export type SettingsSection = 'general' | 'channels' | 'published' | 'data' | 'invites';

export interface AppRoute {
  tab: ActiveTab;
  docId: string | null;
  settingsSection: SettingsSection;
}

export const HOME_ROUTE: AppRoute = {
  tab: 'home',
  docId: null,
  settingsSection: 'general',
};

const VALID_TABS = new Set<ActiveTab>([
  'home',
  'doc',
  'reminders',
  'subscriptions',
  'settings',
  'trash',
]);

const VALID_SECTIONS = new Set<SettingsSection>([
  'general',
  'channels',
  'published',
  'data',
  'invites',
]);

const DOC_PATH_RE = /^\/docs\/([0-9a-f-]{36})\/?$/i;
const SETTINGS_PATH_RE = /^\/settings(?:\/([a-z]+))?\/?$/i;

function normalizeSection(raw: string | null | undefined): SettingsSection {
  if (!raw) return 'general';
  const lower = raw.toLowerCase();
  if (lower === 'admin') return 'invites';
  return VALID_SECTIONS.has(lower as SettingsSection) ? (lower as SettingsSection) : 'general';
}

export interface ParsedUrlRoute {
  explicit: boolean;
  route: AppRoute;
  preserveSearch: boolean;
}

/**
 * Parse browser pathname + search string into a structured AppRoute.
 * - `explicit = false` ONLY for plain root `/` (indicating the user opened the site root,
 *   so we should restore their last visited valid page from localStorage if available).
 * - `explicit = true` for any concrete route (`/docs/:id`, `/reminders`, `/settings/...`, etc.)
 *   or legacy `?tab=...` query links, so browser refreshes and deep links stay on that exact page.
 */
export function parseUrlRoute(pathname: string, search = ''): ParsedUrlRoute {
  const cleanPath = pathname.trim() || '/';
  const params = new URLSearchParams(search);
  const hasAuthCallbackParams = params.get('githubBound') === '1' || Boolean(params.get('authError'));

  // 1. Legacy query-based settings redirects (e.g. GitHub OAuth callback `/?tab=settings&githubBound=1`)
  const tabParam = params.get('tab');
  const sectionParam = params.get('section');
  if (tabParam === 'settings' || tabParam === 'channels' || tabParam === 'admin') {
    let section: SettingsSection = 'general';
    if (hasAuthCallbackParams) {
      section = 'general';
    } else if (tabParam === 'channels') {
      section = 'channels';
    } else if (tabParam === 'admin') {
      section = 'invites';
    } else {
      section = normalizeSection(sectionParam);
    }
    return {
      explicit: true,
      route: { tab: 'settings', docId: null, settingsSection: section },
      preserveSearch: hasAuthCallbackParams,
    };
  }

  // 2. Document route: `/docs/<uuid>`
  const docMatch = DOC_PATH_RE.exec(cleanPath);
  if (docMatch && docMatch[1]) {
    return {
      explicit: true,
      route: { tab: 'doc', docId: docMatch[1], settingsSection: 'general' },
      preserveSearch: false,
    };
  }

  // 3. Settings route: `/settings` or `/settings/<section>`
  const settingsMatch = SETTINGS_PATH_RE.exec(cleanPath);
  if (settingsMatch) {
    const section = hasAuthCallbackParams
      ? 'general'
      : normalizeSection(settingsMatch[1] ?? sectionParam);
    return {
      explicit: true,
      route: { tab: 'settings', docId: null, settingsSection: section },
      preserveSearch: hasAuthCallbackParams,
    };
  }

  // 4. Other top-level workspace tabs
  if (cleanPath === '/reminders' || cleanPath === '/reminders/') {
    return {
      explicit: true,
      route: { tab: 'reminders', docId: null, settingsSection: 'general' },
      preserveSearch: false,
    };
  }
  if (cleanPath === '/subscriptions' || cleanPath === '/subscriptions/') {
    return {
      explicit: true,
      route: { tab: 'subscriptions', docId: null, settingsSection: 'general' },
      preserveSearch: false,
    };
  }
  if (cleanPath === '/trash' || cleanPath === '/trash/') {
    return {
      explicit: true,
      route: { tab: 'trash', docId: null, settingsSection: 'general' },
      preserveSearch: false,
    };
  }
  if (cleanPath === '/home' || cleanPath === '/home/') {
    return {
      explicit: true,
      route: HOME_ROUTE,
      preserveSearch: false,
    };
  }

  // 5. Plain root `/` -> allow restoring last visited page from localStorage
  if (cleanPath === '/') {
    return {
      explicit: false,
      route: HOME_ROUTE,
      preserveSearch: false,
    };
  }

  // 6. Any unknown path safely resolves to the Home overview page
  return {
    explicit: true,
    route: HOME_ROUTE,
    preserveSearch: false,
  };
}

export function routeToPath(route: AppRoute): string {
  switch (route.tab) {
    case 'home':
      return '/';
    case 'doc':
      return route.docId ? `/docs/${route.docId}` : '/';
    case 'reminders':
      return '/reminders';
    case 'subscriptions':
      return '/subscriptions';
    case 'trash':
      return '/trash';
    case 'settings':
      return route.settingsSection === 'general'
        ? '/settings'
        : `/settings/${route.settingsSection}`;
  }
}

export function validateRoute(
  route: AppRoute,
  ctx: { role: 'admin' | 'user'; docIds: Set<string> },
): AppRoute | null {
  if (!VALID_TABS.has(route.tab)) return null;

  if (route.tab === 'doc') {
    if (!route.docId || !ctx.docIds.has(route.docId)) {
      return null;
    }
    return { tab: 'doc', docId: route.docId, settingsSection: 'general' };
  }

  if (route.tab === 'settings') {
    const section: SettingsSection =
      route.settingsSection === 'invites' && ctx.role !== 'admin'
        ? 'general'
        : normalizeSection(route.settingsSection);
    return { tab: 'settings', docId: null, settingsSection: section };
  }

  return { tab: route.tab, docId: null, settingsSection: 'general' };
}

/**
 * Determine which page to show on app startup / browser refresh / reopen:
 * 1. Explicit URL route (refresh on current page or deep link) -> use it if still valid, else Home.
 * 2. Root `/` (freshly opened site / reopened browser) -> restore user's last visited valid page
 *    from localStorage; if absent or deleted, fall back to the Home overview page.
 */
export function resolveInitialRoute(params: {
  pathname: string;
  search: string;
  role: 'admin' | 'user';
  docIds: Set<string>;
  savedRoute: AppRoute | null;
}): { route: AppRoute; preserveSearch: boolean } {
  const parsed = parseUrlRoute(params.pathname, params.search);
  const ctx = { role: params.role, docIds: params.docIds };

  if (parsed.explicit) {
    const validated = validateRoute(parsed.route, ctx);
    if (validated) {
      return { route: validated, preserveSearch: parsed.preserveSearch };
    }
    return { route: HOME_ROUTE, preserveSearch: false };
  }

  if (params.savedRoute) {
    const validated = validateRoute(params.savedRoute, ctx);
    if (validated) {
      return { route: validated, preserveSearch: false };
    }
  }

  return { route: HOME_ROUTE, preserveSearch: false };
}

function storageKey(userId: string): string {
  return `docat_last_route_v1:${userId}`;
}

export function loadLastRoute(
  userId: string,
  storage: Pick<Storage, 'getItem'> | null = typeof window !== 'undefined' ? window.localStorage : null,
): AppRoute | null {
  if (!storage || !userId) return null;
  try {
    const raw = storage.getItem(storageKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AppRoute> | null;
    if (!parsed || typeof parsed !== 'object' || typeof parsed.tab !== 'string') return null;
    if (!VALID_TABS.has(parsed.tab as ActiveTab)) return null;
    return {
      tab: parsed.tab as ActiveTab,
      docId: typeof parsed.docId === 'string' && parsed.docId ? parsed.docId : null,
      settingsSection: normalizeSection(parsed.settingsSection),
    };
  } catch {
    return null;
  }
}

export function saveLastRoute(
  userId: string,
  route: AppRoute,
  storage: Pick<Storage, 'setItem'> | null = typeof window !== 'undefined' ? window.localStorage : null,
): void {
  if (!storage || !userId) return;
  try {
    storage.setItem(
      storageKey(userId),
      JSON.stringify({
        tab: route.tab,
        docId: route.tab === 'doc' ? route.docId : null,
        settingsSection: route.tab === 'settings' ? route.settingsSection : 'general',
        updatedAt: Date.now(),
      }),
    );
  } catch {
    // Ignore storage errors (private mode / quota exceeded)
  }
}

export function syncBrowserUrl(
  route: AppRoute,
  mode: 'push' | 'replace',
  opts?: { preserveSearch?: boolean; preserveHash?: boolean },
): void {
  if (typeof window === 'undefined') return;
  const targetPath = routeToPath(route);
  const search = opts?.preserveSearch ? window.location.search : '';
  const hash =
    opts?.preserveHash && window.location.pathname === targetPath ? window.location.hash : '';
  const targetUrl = `${targetPath}${search}${hash}`;
  const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (targetUrl === currentUrl) return;
  if (mode === 'push') {
    window.history.pushState({}, '', targetUrl);
  } else {
    window.history.replaceState({}, '', targetUrl);
  }
}
