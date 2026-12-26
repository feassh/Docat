import {
  assets,
  createDb,
  documentRevisions,
  documents,
  publishedAssets,
  publishedDocuments,
  users,
  type DocatDb,
} from '@docat/db';
import { compileMarkdown } from '@docat/markdown';
import {
  ErrorCodes,
  generateId,
  publishDocumentSchema,
  randomToken,
  type AncestorPublishInfo,
  type PublishInfo,
  type PublishedDocumentSummary,
} from '@docat/shared';
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import { Hono } from 'hono';
import type { AppEnv, Env } from '../env.js';
import { hashPassword } from '../lib/crypto.js';
import { AppError, ok, parseJsonBody } from '../lib/response.js';
import { getAuth, requireAuth } from '../middleware/auth.js';

export interface PublicNavNode {
  documentId: string;
  parentId: string | null;
  childSlug: string | null; // null for root page (`/p/:slug`), string for children (`/p/:slug/:childSlug`)
  title: string;
  icon: string | null;
  depth: number;
}

export interface PublicSubPage {
  documentId: string;
  childSlug: string;
  title: string;
  icon: string | null;
  html: string;
  toc: Array<{ id: string; text: string; level: number }>;
  readingTimeMinutes: number;
  seoDescription: string | null;
  updatedAt: number;
}

export interface PublicSearchEntry {
  childSlug: string | null;
  title: string;
  icon: string | null;
  excerpt: string;
}

export interface PublicKvPayload {
  publishId: string;
  documentId: string;
  slug: string;
  title: string;
  icon: string | null;
  authorName: string;
  visibility: 'unlisted' | 'public';
  includeChildren: boolean;
  hasPassword: boolean;
  passwordHash: string | null;
  seoTitle: string | null;
  seoDescription: string | null;
  ogImageAssetId: string | null;
  coverUrl: string | null;
  html: string;
  toc: Array<{ id: string; text: string; level: number }>;
  navTree: PublicNavNode[];
  childPages: Record<string, PublicSubPage>;
  searchIndex: PublicSearchEntry[];
  readingTimeMinutes: number;
  publishedVersion: number;
  expiresAt: number | null;
  publishedAt: number;
  updatedAt: number;
}

export function kvPublicKey(slug: string): string {
  return `pub:v1:${slug}`;
}

function slugifyTitle(title: string): string {
  const ascii = title
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 48);
  const suffix = randomToken(4).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 6) || 'doc';
  return ascii && ascii.length >= 2 ? `${ascii}-${suffix}` : `doc-${suffix}`;
}

function makeChildSlug(title: string, docId: string, used: Set<string>): string {
  const ascii = title
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 36);
  const shortId = docId.replace(/-/g, '').slice(-6);
  let candidate = ascii && ascii.length >= 2 ? ascii : `page-${shortId}`;
  if (used.has(candidate)) {
    candidate = `${candidate}-${shortId}`;
  }
  used.add(candidate);
  return candidate;
}

export function formatPublishInfo(
  row: typeof publishedDocuments.$inferSelect,
  docVersion: number,
  publicBaseUrl: string,
  publishedPageCount = 1,
): PublishInfo {
  const base = publicBaseUrl.replace(/\/$/, '');
  return {
    id: row.id,
    documentId: row.documentId,
    slug: row.slug,
    publicUrl: `${base}/p/${row.slug}`,
    visibility: row.visibility === 'public' ? 'public' : 'unlisted',
    includeChildren: Boolean(row.includeChildren),
    publishedPageCount,
    autoPublish: Boolean(row.autoPublish),
    hasPassword: Boolean(row.passwordHash),
    seoTitle: row.seoTitle,
    seoDescription: row.seoDescription,
    ogImageAssetId: row.ogImageAssetId ?? null,
    publishedVersion: row.publishedVersion,
    hasUnpublishedChanges: docVersion > row.publishedVersion,
    viewCount: row.viewCount ?? 0,
    expiresAt: row.expiresAt,
    publishedAt: row.publishedAt,
    updatedAt: row.updatedAt,
  };
}

export async function loadDocumentContentMd(
  env: Env,
  doc: Pick<typeof documents.$inferSelect, 'contentStorage' | 'contentMd' | 'contentR2Key'>,
): Promise<string> {
  if (doc.contentStorage === 'r2' && doc.contentR2Key) {
    const obj = await env.BUCKET.get(doc.contentR2Key);
    if (obj) return await obj.text();
  }
  return doc.contentMd ?? '';
}

/**
 * Compiles current Markdown (and optionally the entire child subtree when `includeChildren` is enabled)
 * into sanitized HTML snapshots, whitelists all referenced R2 assets, stores durable fallback snapshot in R2,
 * and writes the pre-rendered payload to Cloudflare KV.
 */
export async function syncPublishedSnapshot(
  env: Env,
  doc: typeof documents.$inferSelect,
  existing: typeof publishedDocuments.$inferSelect,
  actorUserId?: string,
): Promise<{ record: typeof publishedDocuments.$inferSelect; pageCount: number }> {
  const db = createDb(env.DB);
  const now = Date.now();
  const rootMd = await loadDocumentContentMd(env, doc);
  const rootCompiled = compileMarkdown(rootMd, {
    assetUrlPrefix: `/p-assets/${existing.id}`,
  });

  const effectiveOgAssetId = existing.ogImageAssetId ?? doc.coverAssetId ?? null;
  const allAssetIds = new Set<string>(rootCompiled.assetIds);
  if (effectiveOgAssetId) {
    allAssetIds.add(effectiveOgAssetId);
  }
  const navTree: PublicNavNode[] = [
    {
      documentId: doc.id,
      parentId: null,
      childSlug: null,
      title: doc.title,
      icon: doc.icon,
      depth: 0,
    },
  ];
  const childPages: Record<string, PublicSubPage> = {};
  const searchIndex: PublicSearchEntry[] = [
    {
      childSlug: null,
      title: doc.title,
      icon: doc.icon,
      excerpt: rootCompiled.excerpt.slice(0, 240),
    },
  ];

  if (existing.includeChildren) {
    const workspaceDocs = await db
      .select()
      .from(documents)
      .where(and(eq(documents.workspaceId, doc.workspaceId), isNull(documents.deletedAt)))
      .orderBy(asc(documents.sortOrder), asc(documents.createdAt));

    const byParent = new Map<string | null, Array<typeof documents.$inferSelect>>();
    for (const d of workspaceDocs) {
      const key = d.parentId ?? null;
      const arr = byParent.get(key) ?? [];
      arr.push(d);
      byParent.set(key, arr);
    }

    const usedSlugs = new Set<string>();
    const visited = new Set<string>([doc.id]);

    const walk = async (parentId: string, depth: number) => {
      if (depth > 8) return;
      const children = byParent.get(parentId) ?? [];
      for (const child of children) {
        if (visited.has(child.id)) continue;
        visited.add(child.id);

        const cSlug = makeChildSlug(child.title, child.id, usedSlugs);
        const childMd = await loadDocumentContentMd(env, child);
        const childCompiled = compileMarkdown(childMd, {
          assetUrlPrefix: `/p-assets/${existing.id}`,
        });
        for (const aid of childCompiled.assetIds) allAssetIds.add(aid);

        navTree.push({
          documentId: child.id,
          parentId,
          childSlug: cSlug,
          title: child.title,
          icon: child.icon,
          depth,
        });

        childPages[cSlug] = {
          documentId: child.id,
          childSlug: cSlug,
          title: child.title,
          icon: child.icon,
          html: childCompiled.html,
          toc: childCompiled.toc,
          readingTimeMinutes: childCompiled.readingTimeMinutes,
          seoDescription: childCompiled.excerpt.slice(0, 160) || null,
          updatedAt: child.updatedAt,
        };

        searchIndex.push({
          childSlug: cSlug,
          title: child.title,
          icon: child.icon,
          excerpt: childCompiled.excerpt.slice(0, 240),
        });

        await walk(child.id, depth + 1);
      }
    };

    await walk(doc.id, 1);
  }

  // Whitelist all referenced assets belonging to this workspace
  await db.delete(publishedAssets).where(eq(publishedAssets.publishId, existing.id));
  const assetList = Array.from(allAssetIds);
  const validAssetIdSet = new Set<string>();
  if (assetList.length > 0) {
    const validAssets = await db
      .select({ id: assets.id })
      .from(assets)
      .where(
        and(
          eq(assets.workspaceId, doc.workspaceId),
          isNull(assets.deletedAt),
          inArray(assets.id, assetList),
        ),
      );
    for (const a of validAssets) validAssetIdSet.add(a.id);
    if (validAssets.length > 0) {
      await db.insert(publishedAssets).values(
        validAssets.map((a) => ({
          publishId: existing.id,
          assetId: a.id,
        })),
      );
    }
  }
  const coverUrl =
    effectiveOgAssetId && validAssetIdSet.has(effectiveOgAssetId)
      ? `/p-assets/${existing.id}/${effectiveOgAssetId}`
      : null;

  // Record a publish revision snapshot in R2 for auditability & rollback
  if (actorUserId) {
    const revId = generateId();
    const revKey = `revisions/${doc.workspaceId}/${doc.id}/${revId}.md`;
    const byteSize = new TextEncoder().encode(rootMd).byteLength;
    await env.BUCKET.put(revKey, rootMd, {
      httpMetadata: { contentType: 'text/markdown; charset=utf-8' },
    });
    await db.insert(documentRevisions).values({
      id: revId,
      documentId: doc.id,
      version: doc.version,
      title: doc.title,
      contentR2Key: revKey,
      contentSize: byteSize,
      reason: 'publish',
      createdBy: actorUserId,
      createdAt: now,
    });
  }

  const author = await db.query.users.findFirst({
    where: eq(users.id, doc.createdBy),
  });

  const snapshotR2Key = `snapshots/${doc.workspaceId}/${existing.id}/payload.json`;

  await db
    .update(publishedDocuments)
    .set({
      publishedVersion: doc.version,
      snapshotHtml: rootCompiled.html,
      snapshotTocJson: JSON.stringify(rootCompiled.toc),
      snapshotR2Key,
      readingTimeMinutes: rootCompiled.readingTimeMinutes,
      seoDescription: existing.seoDescription ?? rootCompiled.excerpt.slice(0, 160),
      updatedAt: now,
    })
    .where(eq(publishedDocuments.id, existing.id));

  const updated = (await db.query.publishedDocuments.findFirst({
    where: eq(publishedDocuments.id, existing.id),
  }))!;

  const kvPayload: PublicKvPayload = {
    publishId: updated.id,
    documentId: doc.id,
    slug: updated.slug,
    title: doc.title,
    icon: doc.icon,
    authorName: author?.displayName ?? 'Docat 作者',
    visibility: updated.visibility === 'public' ? 'public' : 'unlisted',
    includeChildren: Boolean(updated.includeChildren),
    hasPassword: Boolean(updated.passwordHash),
    passwordHash: updated.passwordHash,
    seoTitle: updated.seoTitle,
    seoDescription: updated.seoDescription,
    ogImageAssetId: effectiveOgAssetId && validAssetIdSet.has(effectiveOgAssetId) ? effectiveOgAssetId : null,
    coverUrl,
    html: updated.snapshotHtml ?? '',
    toc: rootCompiled.toc,
    navTree,
    childPages,
    searchIndex,
    readingTimeMinutes: updated.readingTimeMinutes,
    publishedVersion: updated.publishedVersion,
    expiresAt: updated.expiresAt,
    publishedAt: updated.publishedAt,
    updatedAt: updated.updatedAt,
  };

  const serialized = JSON.stringify(kvPayload);
  await Promise.all([
    env.PUBLIC_KV.put(kvPublicKey(updated.slug), serialized),
    env.BUCKET.put(snapshotR2Key, serialized, {
      httpMetadata: { contentType: 'application/json; charset=utf-8' },
    }),
  ]);

  return { record: updated, pageCount: navTree.length };
}

export async function unpublishDocumentByDocId(env: Env, documentId: string): Promise<void> {
  const db = createDb(env.DB);
  const existing = await db.query.publishedDocuments.findFirst({
    where: eq(publishedDocuments.documentId, documentId),
  });
  if (!existing) return;

  await db.delete(publishedAssets).where(eq(publishedAssets.publishId, existing.id));
  await db.delete(publishedDocuments).where(eq(publishedDocuments.id, existing.id));
  await env.PUBLIC_KV.delete(kvPublicKey(existing.slug));
  if (existing.snapshotR2Key) {
    await env.BUCKET.delete(existing.snapshotR2Key);
  }
}

/**
 * Checks whether a document sits beneath an ancestor published with `includeChildren = 1`.
 */
export async function findAncestorSubtreePublish(
  db: DocatDb,
  workspaceId: string,
  doc: { id: string; parentId: string | null; updatedAt: number },
  publicBaseUrl: string,
): Promise<AncestorPublishInfo | null> {
  if (!doc.parentId) return null;

  const ancestorIds: string[] = [];
  const docMeta = new Map<string, { id: string; parentId: string | null; title: string }>();
  const allDocs = await db
    .select({ id: documents.id, parentId: documents.parentId, title: documents.title })
    .from(documents)
    .where(and(eq(documents.workspaceId, workspaceId), isNull(documents.deletedAt)));
  for (const d of allDocs) docMeta.set(d.id, d);

  let cursor: string | null | undefined = doc.parentId;
  const seen = new Set<string>([doc.id]);
  while (cursor && !seen.has(cursor) && ancestorIds.length < 16) {
    seen.add(cursor);
    const node = docMeta.get(cursor);
    if (!node) break;
    ancestorIds.push(node.id);
    cursor = node.parentId;
  }

  if (ancestorIds.length === 0) return null;

  const pubs = await db
    .select()
    .from(publishedDocuments)
    .where(
      and(
        eq(publishedDocuments.workspaceId, workspaceId),
        eq(publishedDocuments.includeChildren, 1),
        inArray(publishedDocuments.documentId, ancestorIds),
      ),
    );
  if (pubs.length === 0) return null;

  const pubByDocId = new Map(pubs.map((p) => [p.documentId, p]));
  const base = publicBaseUrl.replace(/\/$/, '');
  for (const ancId of ancestorIds) {
    const pub = pubByDocId.get(ancId);
    if (pub) {
      const anc = docMeta.get(ancId)!;
      return {
        rootDocId: anc.id,
        rootTitle: anc.title,
        slug: pub.slug,
        publicUrl: `${base}/p/${pub.slug}`,
        isStale: doc.updatedAt > pub.updatedAt,
        autoPublish: Boolean(pub.autoPublish),
      };
    }
  }
  return null;
}

/**
 * Re-publishes any ancestor document that has `includeChildren = 1` AND `autoPublish = 1`.
 */
export async function syncAncestorSubtreePublishes(
  env: Env,
  workspaceId: string,
  startParentIds: Array<string | null | undefined>,
): Promise<number> {
  const roots = Array.from(new Set(startParentIds.filter((id): id is string => Boolean(id))));
  if (roots.length === 0) return 0;

  const db = createDb(env.DB);
  const allDocs = await db
    .select({ id: documents.id, parentId: documents.parentId })
    .from(documents)
    .where(and(eq(documents.workspaceId, workspaceId), isNull(documents.deletedAt)));
  const parentMap = new Map(allDocs.map((d) => [d.id, d.parentId]));

  const ancestorIds = new Set<string>();
  for (const start of roots) {
    let cursor: string | null | undefined = start;
    let steps = 0;
    while (cursor && !ancestorIds.has(cursor) && steps < 16) {
      ancestorIds.add(cursor);
      cursor = parentMap.get(cursor);
      steps++;
    }
  }

  if (ancestorIds.size === 0) return 0;

  const autoPubs = await db
    .select()
    .from(publishedDocuments)
    .where(
      and(
        eq(publishedDocuments.workspaceId, workspaceId),
        eq(publishedDocuments.includeChildren, 1),
        eq(publishedDocuments.autoPublish, 1),
        inArray(publishedDocuments.documentId, Array.from(ancestorIds)),
      ),
    );

  let synced = 0;
  for (const pub of autoPubs) {
    const ancDoc = await db.query.documents.findFirst({
      where: and(eq(documents.id, pub.documentId), isNull(documents.deletedAt)),
    });
    if (!ancDoc) continue;
    await syncPublishedSnapshot(env, ancDoc, pub);
    synced++;
  }
  return synced;
}

/**
 * Lists all published documents in a workspace with stale/expired status and PV counts.
 */
export async function listPublishedDocuments(
  db: DocatDb,
  workspaceId: string,
  publicBaseUrl: string,
): Promise<PublishedDocumentSummary[]> {
  const now = Date.now();
  const base = publicBaseUrl.replace(/\/$/, '');

  const [pubs, wsDocs] = await Promise.all([
    db
      .select()
      .from(publishedDocuments)
      .where(eq(publishedDocuments.workspaceId, workspaceId))
      .orderBy(desc(publishedDocuments.updatedAt)),
    db
      .select({
        id: documents.id,
        parentId: documents.parentId,
        title: documents.title,
        icon: documents.icon,
        version: documents.version,
        updatedAt: documents.updatedAt,
      })
      .from(documents)
      .where(and(eq(documents.workspaceId, workspaceId), isNull(documents.deletedAt))),
  ]);

  const docById = new Map(wsDocs.map((d) => [d.id, d]));
  const childrenByParent = new Map<string, Array<(typeof wsDocs)[number]>>();
  for (const d of wsDocs) {
    if (!d.parentId) continue;
    const arr = childrenByParent.get(d.parentId) ?? [];
    arr.push(d);
    childrenByParent.set(d.parentId, arr);
  }

  const maxDescendantUpdatedAt = (rootId: string): number => {
    let maxTs = 0;
    const queue = [...(childrenByParent.get(rootId) ?? [])];
    const visited = new Set<string>([rootId]);
    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (visited.has(cur.id)) continue;
      visited.add(cur.id);
      if (cur.updatedAt > maxTs) maxTs = cur.updatedAt;
      for (const ch of childrenByParent.get(cur.id) ?? []) {
        if (!visited.has(ch.id)) queue.push(ch);
      }
    }
    return maxTs;
  };

  const items: PublishedDocumentSummary[] = [];
  for (const pub of pubs) {
    const doc = docById.get(pub.documentId);
    if (!doc) continue;
    const isExpired = Boolean(pub.expiresAt && pub.expiresAt < now);
    let hasUnpublishedChanges = doc.version > pub.publishedVersion;
    if (!hasUnpublishedChanges && pub.includeChildren) {
      hasUnpublishedChanges = maxDescendantUpdatedAt(doc.id) > pub.updatedAt;
    }
    items.push({
      id: pub.id,
      documentId: pub.documentId,
      title: doc.title,
      icon: doc.icon,
      slug: pub.slug,
      publicUrl: `${base}/p/${pub.slug}`,
      visibility: pub.visibility === 'public' ? 'public' : 'unlisted',
      includeChildren: Boolean(pub.includeChildren),
      autoPublish: Boolean(pub.autoPublish),
      hasPassword: Boolean(pub.passwordHash),
      expiresAt: pub.expiresAt,
      isExpired,
      hasUnpublishedChanges,
      viewCount: pub.viewCount ?? 0,
      lastViewedAt: pub.lastViewedAt ?? null,
      publishedAt: pub.publishedAt,
      updatedAt: pub.updatedAt,
    });
  }
  return items;
}

export const publishRoutes = new Hono<AppEnv>();
publishRoutes.use('*', requireAuth);

// Get current publish settings for a document
publishRoutes.get('/:id/publish', async (c) => {
  const { workspaceId } = getAuth(c);
  const docId = c.req.param('id');
  const db = createDb(c.env.DB);

  const doc = await db.query.documents.findFirst({
    where: and(
      eq(documents.id, docId),
      eq(documents.workspaceId, workspaceId),
      isNull(documents.deletedAt),
    ),
  });
  if (!doc) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '文档不存在');
  }

  const pub = await db.query.publishedDocuments.findFirst({
    where: eq(publishedDocuments.documentId, docId),
  });

  if (!pub) return ok(c, null);

  let pageCount = 1;
  const cached = await c.env.PUBLIC_KV.get<PublicKvPayload>(kvPublicKey(pub.slug), 'json');
  if (cached?.navTree?.length) pageCount = cached.navTree.length;

  return ok(c, formatPublishInfo(pub, doc.version, c.env.PUBLIC_BASE_URL, pageCount));
});

// Publish or update published snapshot (single page or full document subtree)
publishRoutes.post('/:id/publish', async (c) => {
  const { userId, workspaceId } = getAuth(c);
  const docId = c.req.param('id');
  const input = await parseJsonBody(c, publishDocumentSchema);
  const db = createDb(c.env.DB);
  const now = Date.now();

  const doc = await db.query.documents.findFirst({
    where: and(
      eq(documents.id, docId),
      eq(documents.workspaceId, workspaceId),
      isNull(documents.deletedAt),
    ),
  });
  if (!doc) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '文档不存在');
  }

  const existing = await db.query.publishedDocuments.findFirst({
    where: eq(publishedDocuments.documentId, docId),
  });

  const desiredSlug = input.slug ?? existing?.slug ?? slugifyTitle(doc.title);

  if (!existing || desiredSlug !== existing.slug) {
    const conflict = await db.query.publishedDocuments.findFirst({
      where: eq(publishedDocuments.slug, desiredSlug),
    });
    if (conflict && conflict.documentId !== docId) {
      throw new AppError(409, ErrorCodes.SLUG_TAKEN, `短链接 "${desiredSlug}" 已被占用，请更换`);
    }
  }

  let passwordHash: string | null = existing?.passwordHash ?? null;
  if (input.clearPassword || input.password === null) {
    passwordHash = null;
  } else if (typeof input.password === 'string' && input.password.length > 0) {
    passwordHash = await hashPassword(input.password);
  }

  if (input.ogImageAssetId) {
    const asset = await db.query.assets.findFirst({
      where: and(
        eq(assets.id, input.ogImageAssetId),
        eq(assets.workspaceId, workspaceId),
        isNull(assets.deletedAt),
      ),
      columns: { id: true },
    });
    if (!asset) {
      throw new AppError(404, ErrorCodes.NOT_FOUND, '指定的封面/OG 图片资源不存在');
    }
  }

  let targetRecord: typeof publishedDocuments.$inferSelect;
  if (!existing) {
    const publishId = generateId();
    await db.insert(publishedDocuments).values({
      id: publishId,
      documentId: doc.id,
      workspaceId,
      slug: desiredSlug,
      visibility: input.visibility,
      includeChildren: input.includeChildren ? 1 : 0,
      autoPublish: input.autoPublish ? 1 : 0,
      passwordHash,
      seoTitle: input.seoTitle ?? null,
      seoDescription: input.seoDescription ?? null,
      ogImageAssetId: input.ogImageAssetId ?? null,
      publishedVersion: doc.version,
      expiresAt: input.expiresAt ?? null,
      publishedAt: now,
      updatedAt: now,
    });
    targetRecord = (await db.query.publishedDocuments.findFirst({
      where: eq(publishedDocuments.id, publishId),
    }))!;
  } else {
    const oldSlug = existing.slug;
    await db
      .update(publishedDocuments)
      .set({
        slug: desiredSlug,
        visibility: input.visibility,
        includeChildren: input.includeChildren ? 1 : 0,
        autoPublish: input.autoPublish ? 1 : 0,
        passwordHash,
        seoTitle: input.seoTitle !== undefined ? input.seoTitle : existing.seoTitle,
        seoDescription:
          input.seoDescription !== undefined ? input.seoDescription : existing.seoDescription,
        ogImageAssetId:
          input.ogImageAssetId !== undefined ? input.ogImageAssetId : existing.ogImageAssetId,
        expiresAt: input.expiresAt !== undefined ? input.expiresAt : existing.expiresAt,
        updatedAt: now,
      })
      .where(eq(publishedDocuments.id, existing.id));

    if (oldSlug !== desiredSlug) {
      await c.env.PUBLIC_KV.delete(kvPublicKey(oldSlug));
    }

    targetRecord = (await db.query.publishedDocuments.findFirst({
      where: eq(publishedDocuments.id, existing.id),
    }))!;
  }

  const { record, pageCount } = await syncPublishedSnapshot(c.env, doc, targetRecord, userId);
  return ok(c, formatPublishInfo(record, doc.version, c.env.PUBLIC_BASE_URL, pageCount));
});

// Unpublish document
publishRoutes.delete('/:id/publish', async (c) => {
  const { workspaceId } = getAuth(c);
  const docId = c.req.param('id');
  const db = createDb(c.env.DB);

  const doc = await db.query.documents.findFirst({
    where: and(eq(documents.id, docId), eq(documents.workspaceId, workspaceId)),
  });
  if (!doc) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '文档不存在');
  }

  await unpublishDocumentByDocId(c.env, docId);
  return ok(c, { unpublished: true });
});
