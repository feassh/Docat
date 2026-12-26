import {
  assets,
  createDb,
  deleteDocumentFts,
  documentRevisions,
  documents,
  publishedAssets,
  publishedDocuments,
} from '@docat/db';
import { extractAssetIds } from '@docat/markdown';
import { and, eq, inArray, isNotNull, isNull, lte } from 'drizzle-orm';
import type { Env } from '../env.js';
import { loadDocumentContentMd, unpublishDocumentByDocId } from '../routes/publish.js';

export const TRASH_RETENTION_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Computes how many documents / published snapshots currently reference each asset ID
 * in the given workspace (scanning both active and trashed documents so trash restore stays intact).
 */
export async function computeWorkspaceAssetRefCounts(
  env: Env,
  workspaceId: string,
): Promise<Map<string, number>> {
  const db = createDb(env.DB);
  const counts = new Map<string, number>();

  const bump = (id: string | null | undefined) => {
    if (!id) return;
    const key = id.toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  };

  const wsDocs = await db
    .select({
      id: documents.id,
      contentStorage: documents.contentStorage,
      contentMd: documents.contentMd,
      contentR2Key: documents.contentR2Key,
      coverAssetId: documents.coverAssetId,
    })
    .from(documents)
    .where(eq(documents.workspaceId, workspaceId));

  for (const doc of wsDocs) {
    bump(doc.coverAssetId);
    const md = await loadDocumentContentMd(env, doc);
    for (const aid of extractAssetIds(md)) {
      bump(aid);
    }
  }

  const wsPubs = await db
    .select({ id: publishedDocuments.id, ogImageAssetId: publishedDocuments.ogImageAssetId })
    .from(publishedDocuments)
    .where(eq(publishedDocuments.workspaceId, workspaceId));

  const pubIds: string[] = [];
  for (const pub of wsPubs) {
    pubIds.push(pub.id);
    bump(pub.ogImageAssetId);
  }

  if (pubIds.length > 0) {
    const pubAssetRows = await db
      .select({ assetId: publishedAssets.assetId })
      .from(publishedAssets)
      .where(inArray(publishedAssets.publishId, pubIds));
    for (const row of pubAssetRows) {
      bump(row.assetId);
    }
  }

  return counts;
}

/**
 * Permanently deletes a set of documents along with their R2 large-content objects,
 * R2 revision snapshots, published KV/R2 snapshots, and FTS5 index entries.
 */
export async function permanentlyDeleteDocuments(
  env: Env,
  targetDocs: Array<{ id: string; contentR2Key: string | null }>,
): Promise<number> {
  if (targetDocs.length === 0) return 0;
  const db = createDb(env.DB);
  const docIds = targetDocs.map((d) => d.id);

  // Unpublish any still-published documents (clears KV + published R2 snapshot)
  for (const docId of docIds) {
    await unpublishDocumentByDocId(env, docId);
  }

  // Delete R2 large-document payloads & revision snapshots
  const revRows = await db
    .select({ contentR2Key: documentRevisions.contentR2Key })
    .from(documentRevisions)
    .where(inArray(documentRevisions.documentId, docIds));

  const r2Keys = new Set<string>();
  for (const d of targetDocs) {
    if (d.contentR2Key) r2Keys.add(d.contentR2Key);
  }
  for (const r of revRows) {
    if (r.contentR2Key) r2Keys.add(r.contentR2Key);
  }

  await Promise.all([
    ...Array.from(r2Keys).map((key) => env.BUCKET.delete(key)),
    ...docIds.map((docId) => deleteDocumentFts(env.DB, docId)),
  ]);

  await db.delete(documents).where(inArray(documents.id, docIds));
  return docIds.length;
}

/**
 * Purges soft-deleted documents older than `retentionDays` (default: 30 days).
 */
export async function purgeExpiredTrash(
  env: Env,
  options: { nowMs?: number; retentionDays?: number; workspaceId?: string } = {},
): Promise<{ purgedDocs: number }> {
  const db = createDb(env.DB);
  const nowMs = options.nowMs ?? Date.now();
  const retentionDays = options.retentionDays ?? TRASH_RETENTION_DAYS;
  const cutoff = nowMs - retentionDays * DAY_MS;

  const conditions = [isNotNull(documents.deletedAt), lte(documents.deletedAt, cutoff)];
  if (options.workspaceId) {
    conditions.push(eq(documents.workspaceId, options.workspaceId));
  }

  const expired = await db
    .select({ id: documents.id, contentR2Key: documents.contentR2Key })
    .from(documents)
    .where(and(...conditions))
    .limit(200);

  const purgedDocs = await permanentlyDeleteDocuments(env, expired);
  return { purgedDocs };
}

/**
 * Removes R2 objects and D1 asset records that are no longer referenced by any document
 * or published snapshot. Uses a safety grace period (`minAgeMs`) during background Cron runs
 * so freshly uploaded images in unsaved editor drafts are never prematurely evicted.
 */
export async function cleanupOrphanAssets(
  env: Env,
  options: { workspaceId?: string; minAgeMs?: number; nowMs?: number } = {},
): Promise<{ deletedAssets: number; freedBytes: number }> {
  const db = createDb(env.DB);
  const nowMs = options.nowMs ?? Date.now();
  const minAgeMs = options.minAgeMs ?? DAY_MS;
  const cutoff = nowMs - minAgeMs;

  let workspaceIds: string[];
  if (options.workspaceId) {
    workspaceIds = [options.workspaceId];
  } else {
    const res = await env.DB.prepare(
      `SELECT DISTINCT workspace_id FROM assets WHERE deleted_at IS NULL`,
    ).all<{ workspace_id: string }>();
    workspaceIds = (res.results ?? []).map((r) => r.workspace_id);
  }

  let deletedAssets = 0;
  let freedBytes = 0;

  for (const wid of workspaceIds) {
    const wsAssets = await db
      .select({
        id: assets.id,
        r2Key: assets.r2Key,
        sizeBytes: assets.sizeBytes,
        createdAt: assets.createdAt,
      })
      .from(assets)
      .where(and(eq(assets.workspaceId, wid), isNull(assets.deletedAt)));

    if (wsAssets.length === 0) continue;

    const refCounts = await computeWorkspaceAssetRefCounts(env, wid);
    const orphans = wsAssets.filter(
      (a) => (refCounts.get(a.id.toLowerCase()) ?? 0) === 0 && a.createdAt <= cutoff,
    );

    if (orphans.length === 0) continue;

    for (const orphan of orphans) {
      await env.BUCKET.delete(orphan.r2Key);
      freedBytes += orphan.sizeBytes;
    }

    await db
      .delete(assets)
      .where(
        inArray(
          assets.id,
          orphans.map((o) => o.id),
        ),
      );
    deletedAssets += orphans.length;
  }

  return { deletedAssets, freedBytes };
}

/**
 * Prunes expired rate-limit counters, old password reset tokens, revoked/expired refresh tokens,
 * and historical push delivery logs older than 90 days.
 */
export async function pruneAuthAndDeliveryLogs(
  env: Env,
  nowMs = Date.now(),
): Promise<{
  prunedRateLimits: number;
  prunedResetTokens: number;
  prunedRefreshTokens: number;
  prunedReminderDeliveries: number;
  prunedSubscriptionDeliveries: number;
}> {
  const tokenGraceCutoff = nowMs - 7 * DAY_MS;
  const resetCutoff = nowMs - DAY_MS;
  const deliveryCutoff = nowMs - 90 * DAY_MS;

  const [rlRes, resetRes, refRes, remDelRes, subDelRes] = await Promise.all([
    env.DB.prepare('DELETE FROM rate_limits WHERE reset_at < ?').bind(nowMs).run(),
    env.DB.prepare(
      `DELETE FROM password_reset_tokens
       WHERE (consumed_at IS NOT NULL AND consumed_at < ?) OR expires_at < ?`,
    )
      .bind(resetCutoff, resetCutoff)
      .run(),
    env.DB.prepare(
      `DELETE FROM refresh_tokens
       WHERE (revoked_at IS NOT NULL AND revoked_at < ?) OR expires_at < ?`,
    )
      .bind(tokenGraceCutoff, tokenGraceCutoff)
      .run(),
    env.DB.prepare('DELETE FROM reminder_deliveries WHERE created_at < ?')
      .bind(deliveryCutoff)
      .run(),
    env.DB.prepare('DELETE FROM subscription_deliveries WHERE created_at < ?')
      .bind(deliveryCutoff)
      .run(),
  ]);

  return {
    prunedRateLimits: Number(rlRes.meta?.changes ?? 0),
    prunedResetTokens: Number(resetRes.meta?.changes ?? 0),
    prunedRefreshTokens: Number(refRes.meta?.changes ?? 0),
    prunedReminderDeliveries: Number(remDelRes.meta?.changes ?? 0),
    prunedSubscriptionDeliveries: Number(subDelRes.meta?.changes ?? 0),
  };
}

export async function runDailyGarbageCollection(env: Env, nowMs = Date.now()) {
  const trash = await purgeExpiredTrash(env, { nowMs });
  const orphanAssets = await cleanupOrphanAssets(env, { nowMs, minAgeMs: DAY_MS });
  const logs = await pruneAuthAndDeliveryLogs(env, nowMs);
  return { trash, orphanAssets, logs };
}
