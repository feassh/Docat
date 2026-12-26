import { Hono } from 'hono';
import type { AppEnv } from '../env.js';
import { ok } from '../lib/response.js';
import { getAuth, requireAuth } from '../middleware/auth.js';

export const searchRoutes = new Hono<AppEnv>();
searchRoutes.use('*', requireAuth);

interface SearchRow {
  id: string;
  title: string;
  icon: string | null;
  excerpt: string | null;
  tags_json: string;
  updated_at: number;
}

interface ReminderSearchRow {
  id: string;
  title: string;
  status: string;
  priority: string;
  next_trigger_at: number | null;
  start_at: number;
  document_id: string | null;
}

interface SubscriptionSearchRow {
  id: string;
  name: string;
  icon: string | null;
  category: string;
  price_cents: number;
  currency: string;
  next_billing_at: number;
  status: string;
}

/**
 * Full-text search backed by D1 SQLite FTS5 (`trigram` tokenizer for CJK + Latin),
 * supporting optional `tag` filtering, short 1-2 char LIKE fallback, and cross-module
 * matching for reminders & subscriptions (used by Ctrl+K global command palette).
 */
searchRoutes.get('/', async (c) => {
  const { workspaceId, userId } = getAuth(c);
  const rawQuery = (c.req.query('q') ?? '').trim();
  const tagFilter = (c.req.query('tag') ?? '').trim();
  const limit = Math.min(50, Math.max(1, Number.parseInt(c.req.query('limit') ?? '20', 10) || 20));

  if (!rawQuery && !tagFilter) {
    return ok(c, { items: [], reminders: [], subscriptions: [], query: '', tag: '' });
  }

  let rows: SearchRow[] = [];

  if (!rawQuery && tagFilter) {
    // Pure tag filter query
    const res = await c.env.DB.prepare(
      `SELECT id, title, icon, excerpt, tags_json, updated_at
       FROM documents
       WHERE workspace_id = ? AND deleted_at IS NULL
       ORDER BY updated_at DESC
       LIMIT 200`,
    )
      .bind(workspaceId)
      .all<SearchRow>();
    rows = res.results ?? [];
  } else if (rawQuery.length >= 3) {
    const ftsQuery = `"${rawQuery.replace(/"/g, '""')}"`;
    const res = await c.env.DB.prepare(
      `SELECT d.id, d.title, d.icon, d.excerpt, d.tags_json, d.updated_at
       FROM documents_fts f
       INNER JOIN documents d ON d.id = f.document_id
       WHERE f.workspace_id = ?
         AND d.deleted_at IS NULL
         AND documents_fts MATCH ?
       ORDER BY bm25(documents_fts) ASC, d.updated_at DESC
       LIMIT ?`,
    )
      .bind(workspaceId, ftsQuery, tagFilter ? 100 : limit)
      .all<SearchRow>();
    rows = res.results ?? [];
  } else {
    const escaped = rawQuery.replace(/[%_\\]/g, (ch) => `\\${ch}`);
    const likePattern = `%${escaped}%`;
    const res = await c.env.DB.prepare(
      `SELECT id, title, icon, excerpt, tags_json, updated_at
       FROM documents
       WHERE workspace_id = ?
         AND deleted_at IS NULL
         AND (title LIKE ? ESCAPE '\\' OR content_md LIKE ? ESCAPE '\\' OR excerpt LIKE ? ESCAPE '\\')
       ORDER BY updated_at DESC
       LIMIT ?`,
    )
      .bind(workspaceId, likePattern, likePattern, likePattern, tagFilter ? 100 : limit)
      .all<SearchRow>();
    rows = res.results ?? [];
  }

  const parsed = rows
    .map((r) => ({
      id: r.id,
      title: r.title,
      icon: r.icon,
      excerpt: r.excerpt,
      tags: JSON.parse(r.tags_json || '[]') as string[],
      updatedAt: r.updated_at,
    }))
    .filter((item) => (!tagFilter ? true : item.tags.includes(tagFilter)))
    .slice(0, limit);

  let matchedReminders: Array<{
    id: string;
    title: string;
    status: string;
    priority: string;
    nextTriggerAt: number | null;
    startAt: number;
    documentId: string | null;
  }> = [];

  let matchedSubscriptions: Array<{
    id: string;
    name: string;
    icon: string | null;
    category: string;
    price: number;
    currency: string;
    nextBillingAt: number;
    status: string;
  }> = [];

  if (rawQuery && !tagFilter) {
    const escaped = rawQuery.replace(/[%_\\]/g, (ch) => `\\${ch}`);
    const likePattern = `%${escaped}%`;
    const [remRes, subRes] = await Promise.all([
      c.env.DB.prepare(
        `SELECT id, title, status, priority, next_trigger_at, start_at, document_id
         FROM reminders
         WHERE workspace_id = ? AND user_id = ? AND deleted_at IS NULL
           AND (title LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\')
         ORDER BY updated_at DESC
         LIMIT 8`,
      )
        .bind(workspaceId, userId, likePattern, likePattern)
        .all<ReminderSearchRow>(),
      c.env.DB.prepare(
        `SELECT id, name, icon, category, price_cents, currency, next_billing_at, status
         FROM subscriptions
         WHERE workspace_id = ? AND user_id = ? AND deleted_at IS NULL
           AND (name LIKE ? ESCAPE '\\' OR category LIKE ? ESCAPE '\\' OR notes LIKE ? ESCAPE '\\')
         ORDER BY next_billing_at ASC
         LIMIT 8`,
      )
        .bind(workspaceId, userId, likePattern, likePattern, likePattern)
        .all<SubscriptionSearchRow>(),
    ]);

    matchedReminders = (remRes.results ?? []).map((r) => ({
      id: r.id,
      title: r.title,
      status: r.status,
      priority: r.priority,
      nextTriggerAt: r.next_trigger_at,
      startAt: r.start_at,
      documentId: r.document_id,
    }));

    matchedSubscriptions = (subRes.results ?? []).map((s) => ({
      id: s.id,
      name: s.name,
      icon: s.icon,
      category: s.category,
      price: s.price_cents / 100,
      currency: s.currency,
      nextBillingAt: s.next_billing_at,
      status: s.status,
    }));
  }

  return ok(c, {
    query: rawQuery,
    tag: tagFilter,
    items: parsed,
    reminders: matchedReminders,
    subscriptions: matchedSubscriptions,
  });
});
