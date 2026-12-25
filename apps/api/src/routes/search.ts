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

/**
 * Full-text search backed by D1 SQLite FTS5 (`trigram` tokenizer for CJK + Latin),
 * supporting optional `tag` filtering and short 1-2 char LIKE fallback.
 */
searchRoutes.get('/', async (c) => {
  const { workspaceId } = getAuth(c);
  const rawQuery = (c.req.query('q') ?? '').trim();
  const tagFilter = (c.req.query('tag') ?? '').trim();
  const limit = Math.min(50, Math.max(1, Number.parseInt(c.req.query('limit') ?? '20', 10) || 20));

  if (!rawQuery && !tagFilter) {
    return ok(c, { items: [], query: '', tag: '' });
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

  return ok(c, {
    query: rawQuery,
    tag: tagFilter,
    items: parsed,
  });
});
