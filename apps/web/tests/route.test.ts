import { describe, expect, it } from 'vitest';
import {
  HOME_ROUTE,
  loadLastRoute,
  parseUrlRoute,
  resolveInitialRoute,
  routeToPath,
  saveLastRoute,
  type AppRoute,
} from '../src/lib/route.js';

const DOC_A = '11111111-1111-4111-8111-111111111111';
const DOC_B = '22222222-2222-4222-8222-222222222222';
const DOC_DELETED = '33333333-3333-4333-8333-333333333333';

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

describe('Web route resolution & persistence', () => {
  it('stays on current document when refreshing /docs/:id if it exists, otherwise falls back to Home', () => {
    const docIds = new Set([DOC_A, DOC_B]);

    const existing = resolveInitialRoute({
      pathname: `/docs/${DOC_B}`,
      search: '',
      role: 'user',
      docIds,
      savedRoute: { tab: 'doc', docId: DOC_A, settingsSection: 'general' },
    });
    expect(existing.route).toEqual({ tab: 'doc', docId: DOC_B, settingsSection: 'general' });

    const deleted = resolveInitialRoute({
      pathname: `/docs/${DOC_DELETED}`,
      search: '',
      role: 'user',
      docIds,
      savedRoute: { tab: 'doc', docId: DOC_A, settingsSection: 'general' },
    });
    expect(deleted.route).toEqual(HOME_ROUTE);
  });

  it('restores last visited page on reopening root / if valid, else falls back to Home overview', () => {
    const docIds = new Set([DOC_A, DOC_B]);

    // First time ever (no saved route) -> Home overview, NOT an arbitrary child doc!
    const fresh = resolveInitialRoute({
      pathname: '/',
      search: '',
      role: 'user',
      docIds,
      savedRoute: null,
    });
    expect(fresh.route).toEqual(HOME_ROUTE);

    // Reopening root / when last visited doc still exists -> restores that doc
    const resumedDoc = resolveInitialRoute({
      pathname: '/',
      search: '',
      role: 'user',
      docIds,
      savedRoute: { tab: 'doc', docId: DOC_B, settingsSection: 'general' },
    });
    expect(resumedDoc.route).toEqual({ tab: 'doc', docId: DOC_B, settingsSection: 'general' });

    // Reopening root / when last visited doc was deleted -> falls back to Home overview
    const deletedLastDoc = resolveInitialRoute({
      pathname: '/',
      search: '',
      role: 'user',
      docIds,
      savedRoute: { tab: 'doc', docId: DOC_DELETED, settingsSection: 'general' },
    });
    expect(deletedLastDoc.route).toEqual(HOME_ROUTE);

    // Reopening root / when last visited page was Subscriptions -> restores Subscriptions
    const resumedSubs = resolveInitialRoute({
      pathname: '/',
      search: '',
      role: 'user',
      docIds,
      savedRoute: { tab: 'subscriptions', docId: null, settingsSection: 'general' },
    });
    expect(resumedSubs.route).toEqual({ tab: 'subscriptions', docId: null, settingsSection: 'general' });
  });

  it('preserves GitHub OAuth callback query params and guards admin-only invites section', () => {
    const parsedCallback = parseUrlRoute('/', '?tab=settings&githubBound=1');
    expect(parsedCallback.explicit).toBe(true);
    expect(parsedCallback.preserveSearch).toBe(true);
    expect(parsedCallback.route).toEqual({ tab: 'settings', docId: null, settingsSection: 'general' });

    const nonAdminInvites = resolveInitialRoute({
      pathname: '/settings/invites',
      search: '',
      role: 'user',
      docIds: new Set(),
      savedRoute: null,
    });
    expect(nonAdminInvites.route).toEqual({ tab: 'settings', docId: null, settingsSection: 'general' });

    const adminInvites = resolveInitialRoute({
      pathname: '/settings/invites',
      search: '',
      role: 'admin',
      docIds: new Set(),
      savedRoute: null,
    });
    expect(adminInvites.route).toEqual({ tab: 'settings', docId: null, settingsSection: 'invites' });
  });

  it('scopes persisted routes per user and converts routes cleanly to URL paths', () => {
    const storage = createMemoryStorage();
    const r1: AppRoute = { tab: 'doc', docId: DOC_A, settingsSection: 'general' };
    const r2: AppRoute = { tab: 'settings', docId: null, settingsSection: 'channels' };

    saveLastRoute('user-1', r1, storage);
    saveLastRoute('user-2', r2, storage);

    expect(loadLastRoute('user-1', storage)).toEqual(r1);
    expect(loadLastRoute('user-2', storage)).toEqual(r2);
    expect(loadLastRoute('user-3', storage)).toBeNull();

    expect(routeToPath(HOME_ROUTE)).toBe('/');
    expect(routeToPath(r1)).toBe(`/docs/${DOC_A}`);
    expect(routeToPath(r2)).toBe('/settings/channels');
    expect(routeToPath({ tab: 'settings', docId: null, settingsSection: 'general' })).toBe('/settings');
    expect(routeToPath({ tab: 'reminders', docId: null, settingsSection: 'general' })).toBe('/reminders');
  });
});
