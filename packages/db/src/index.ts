import { drizzle, type DrizzleD1Database } from 'drizzle-orm/d1';
import * as schema from './schema.js';

export type DocatDb = DrizzleD1Database<typeof schema>;

export function createDb(d1: D1Database): DocatDb {
  return drizzle(d1, { schema });
}

/**
 * Atomically increments and returns the monotonic sync sequence for a workspace.
 */
export async function nextSyncSeq(d1: D1Database, workspaceId: string): Promise<number> {
  const row = await d1
    .prepare(
      `INSERT INTO sync_sequences (workspace_id, current_seq)
       VALUES (?, 1)
       ON CONFLICT(workspace_id) DO UPDATE SET current_seq = current_seq + 1
       RETURNING current_seq`,
    )
    .bind(workspaceId)
    .first<{ current_seq: number }>();
  return row?.current_seq ?? 1;
}

/**
 * Keeps the SQLite FTS5 virtual table in sync for a document.
 */
export async function upsertDocumentFts(
  d1: D1Database,
  params: { documentId: string; workspaceId: string; title: string; plainText: string },
): Promise<void> {
  await d1
    .prepare(`DELETE FROM documents_fts WHERE document_id = ?`)
    .bind(params.documentId)
    .run();
  await d1
    .prepare(
      `INSERT INTO documents_fts (document_id, workspace_id, title, plain_text)
       VALUES (?, ?, ?, ?)`,
    )
    .bind(params.documentId, params.workspaceId, params.title, params.plainText)
    .run();
}

export async function deleteDocumentFts(d1: D1Database, documentId: string): Promise<void> {
  await d1
    .prepare(`DELETE FROM documents_fts WHERE document_id = ?`)
    .bind(documentId)
    .run();
}

export * from './schema.js';
