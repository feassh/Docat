import {
  assets,
  createDb,
  deleteDocumentFts,
  documentLinks,
  documentRevisions,
  documents,
  nextSyncSeq,
  publishedDocuments,
  upsertDocumentFts,
  users,
  type DocatDb,
} from '@docat/db';
import { compileMarkdown, extractAssetIds } from '@docat/markdown';
import {
  ErrorCodes,
  createDocumentSchema,
  createZipArchive,
  generateId,
  generateKeyBetween,
  moveDocumentSchema,
  updateDocumentSchema,
  type BacklinkItem,
  type DocumentDetail,
  type DocumentRevisionItem,
  type DocumentTreeNode,
  type TagSummary,
  type ZipEntryInput,
} from '@docat/shared';
import { and, asc, desc, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { Hono } from 'hono';
import type { AppEnv, Env } from '../env.js';
import { AppError, ok, parseJsonBody } from '../lib/response.js';
import { getAuth, requireAuth } from '../middleware/auth.js';
import {
  formatPublishInfo,
  loadDocumentContentMd,
  syncPublishedSnapshot,
  unpublishDocumentByDocId,
} from './publish.js';

const D1_CONTENT_BYTE_LIMIT = 256 * 1024; // 256 KB threshold -> offload larger docs to R2
const AUTO_REVISION_WINDOW_MS = 10 * 60 * 1000; // 10 minutes between auto snapshots

function safeFileSegment(name: string): string {
  return (
    name
      .replace(/[/\\?%*:|"<>]/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80) || 'untitled'
  );
}

/**
 * Resolves `[[Title]]` / `[[doc-uuid]]` wikiLinks into `document_links` rows.
 */
async function syncDocumentLinks(
  db: DocatDb,
  workspaceId: string,
  sourceDocId: string,
  wikiLinks: string[],
): Promise<void> {
  await db.delete(documentLinks).where(eq(documentLinks.sourceDocId, sourceDocId));
  if (wikiLinks.length === 0) return;

  const candidates = await db
    .select({ id: documents.id, title: documents.title })
    .from(documents)
    .where(and(eq(documents.workspaceId, workspaceId), isNull(documents.deletedAt)));

  const byId = new Map<string, string>();
  const byLowerTitle = new Map<string, string>();
  for (const c of candidates) {
    byId.set(c.id.toLowerCase(), c.id);
    if (!byLowerTitle.has(c.title.trim().toLowerCase())) {
      byLowerTitle.set(c.title.trim().toLowerCase(), c.id);
    }
  }

  const targetIds = new Set<string>();
  for (const raw of wikiLinks) {
    const key = raw.trim().toLowerCase();
    const resolved = byId.get(key) ?? byLowerTitle.get(key);
    if (resolved && resolved !== sourceDocId) {
      targetIds.add(resolved);
    }
  }

  if (targetIds.size > 0) {
    const now = Date.now();
    await db.insert(documentLinks).values(
      Array.from(targetIds).map((targetDocId) => ({
        sourceDocId,
        targetDocId,
        createdAt: now,
      })),
    );
  }
}

/**
 * Persists a Markdown snapshot in R2 and registers metadata in D1 `document_revisions`.
 */
async function captureRevision(
  env: Env,
  db: DocatDb,
  params: {
    workspaceId: string;
    documentId: string;
    version: number;
    title: string;
    contentMd: string;
    reason: 'auto' | 'manual' | 'publish' | 'conflict';
    userId: string;
  },
): Promise<DocumentRevisionItem> {
  const revId = generateId();
  const now = Date.now();
  const r2Key = `revisions/${params.workspaceId}/${params.documentId}/${revId}.md`;
  const byteSize = new TextEncoder().encode(params.contentMd).byteLength;

  await env.BUCKET.put(r2Key, params.contentMd, {
    httpMetadata: { contentType: 'text/markdown; charset=utf-8' },
  });

  await db.insert(documentRevisions).values({
    id: revId,
    documentId: params.documentId,
    version: params.version,
    title: params.title,
    contentR2Key: r2Key,
    contentSize: byteSize,
    reason: params.reason,
    createdBy: params.userId,
    createdAt: now,
  });

  return {
    id: revId,
    documentId: params.documentId,
    version: params.version,
    title: params.title,
    contentSize: byteSize,
    reason: params.reason,
    createdAt: now,
  };
}

export const documentRoutes = new Hono<AppEnv>();
documentRoutes.use('*', requireAuth);

// 1. Lightweight document tree (metadata + tags, ordered by Fractional Indexing)
documentRoutes.get('/tree', async (c) => {
  const { workspaceId } = getAuth(c);
  const db = createDb(c.env.DB);

  const rows = await db
    .select({
      id: documents.id,
      parentId: documents.parentId,
      title: documents.title,
      icon: documents.icon,
      sortOrder: documents.sortOrder,
      tagsJson: documents.tagsJson,
      isFavorite: documents.isFavorite,
      updatedAt: documents.updatedAt,
      publishId: publishedDocuments.id,
      publishSlug: publishedDocuments.slug,
    })
    .from(documents)
    .leftJoin(publishedDocuments, eq(publishedDocuments.documentId, documents.id))
    .where(and(eq(documents.workspaceId, workspaceId), isNull(documents.deletedAt)))
    .orderBy(asc(documents.sortOrder), asc(documents.createdAt));

  const nodes: DocumentTreeNode[] = rows.map((r) => ({
    id: r.id,
    parentId: r.parentId,
    title: r.title,
    icon: r.icon,
    sortOrder: r.sortOrder,
    tags: JSON.parse(r.tagsJson || '[]') as string[],
    isFavorite: Boolean(r.isFavorite),
    isPublished: Boolean(r.publishId),
    publishSlug: r.publishSlug ?? null,
    updatedAt: r.updatedAt,
  }));

  return ok(c, { items: nodes });
});

// 2. Aggregated workspace tags
documentRoutes.get('/tags', async (c) => {
  const { workspaceId } = getAuth(c);
  const db = createDb(c.env.DB);

  const rows = await db
    .select({ tagsJson: documents.tagsJson })
    .from(documents)
    .where(and(eq(documents.workspaceId, workspaceId), isNull(documents.deletedAt)));

  const counts = new Map<string, number>();
  for (const r of rows) {
    try {
      const tags = JSON.parse(r.tagsJson || '[]') as string[];
      for (const raw of tags) {
        const tag = raw.trim();
        if (tag) counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    } catch {
      // ignore malformed JSON
    }
  }

  const items: TagSummary[] = Array.from(counts.entries())
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));

  return ok(c, { items });
});

// 3. Trash list
documentRoutes.get('/trash', async (c) => {
  const { workspaceId } = getAuth(c);
  const db = createDb(c.env.DB);

  const rows = await db
    .select({
      id: documents.id,
      parentId: documents.parentId,
      title: documents.title,
      icon: documents.icon,
      deletedAt: documents.deletedAt,
      updatedAt: documents.updatedAt,
    })
    .from(documents)
    .where(and(eq(documents.workspaceId, workspaceId), isNotNull(documents.deletedAt)))
    .orderBy(desc(documents.deletedAt));

  return ok(c, { items: rows });
});

// 4. Full Workspace Markdown + R2 Assets ZIP Export
documentRoutes.get('/export/zip', async (c) => {
  const { workspaceId } = getAuth(c);
  const db = createDb(c.env.DB);

  const allDocs = await db
    .select()
    .from(documents)
    .where(and(eq(documents.workspaceId, workspaceId), isNull(documents.deletedAt)))
    .orderBy(asc(documents.sortOrder), asc(documents.createdAt));

  const byId = new Map(allDocs.map((d) => [d.id, d]));
  const hasChildren = new Set<string>();
  for (const d of allDocs) {
    if (d.parentId && byId.has(d.parentId)) hasChildren.add(d.parentId);
  }

  // Pre-compute unique folder/file paths preserving the document hierarchy
  const usedPaths = new Set<string>();
  const folderPathCache = new Map<string, string>();

  const getFolderPath = (docId: string, stack = new Set<string>()): string => {
    const cached = folderPathCache.get(docId);
    if (cached !== undefined) return cached;
    if (stack.has(docId)) return '';
    stack.add(docId);

    const d = byId.get(docId);
    if (!d) return '';
    const parentFolder = d.parentId && byId.has(d.parentId) ? getFolderPath(d.parentId, stack) : '';
    const seg = safeFileSegment(d.title);
    const full = parentFolder ? `${parentFolder}/${seg}` : seg;
    folderPathCache.set(docId, full);
    return full;
  };

  // First collect all referenced asset IDs across all docs
  const docContents = new Map<string, string>();
  const referencedAssetIds = new Set<string>();

  for (const d of allDocs) {
    const md = await loadDocumentContentMd(c.env, d);
    docContents.set(d.id, md);
    for (const aid of extractAssetIds(md)) referencedAssetIds.add(aid);
  }

  // Load referenced assets metadata from D1
  const assetNameMap = new Map<string, { filename: string; r2Key: string }>();
  const assetList = Array.from(referencedAssetIds);
  if (assetList.length > 0) {
    const rows = await db
      .select({ id: assets.id, filename: assets.filename, r2Key: assets.r2Key })
      .from(assets)
      .where(
        and(
          eq(assets.workspaceId, workspaceId),
          isNull(assets.deletedAt),
          inArray(assets.id, assetList),
        ),
      );
    for (const a of rows) {
      assetNameMap.set(a.id.toLowerCase(), {
        filename: `${a.id.slice(0, 8)}_${safeFileSegment(a.filename)}`,
        r2Key: a.r2Key,
      });
    }
  }

  const zipEntries: ZipEntryInput[] = [];
  const manifestDocs: Array<{ id: string; title: string; path: string; tags: string[]; updatedAt: number }> = [];

  for (const d of allDocs) {
    const parentFolder = d.parentId && byId.has(d.parentId) ? getFolderPath(d.parentId) : '';
    const baseName = safeFileSegment(d.title);
    let mdPath = hasChildren.has(d.id)
      ? `${parentFolder ? `${parentFolder}/` : ''}${baseName}/index.md`
      : `${parentFolder ? `${parentFolder}/` : ''}${baseName}.md`;

    if (usedPaths.has(mdPath.toLowerCase())) {
      mdPath = mdPath.replace(/\.md$/, `_${d.id.slice(0, 6)}.md`);
    }
    usedPaths.add(mdPath.toLowerCase());

    // Compute relative path back to root `assets/`
    const depth = mdPath.split('/').length - 1;
    const relPrefix = depth > 0 ? '../'.repeat(depth) : './';

    const rawMd = docContents.get(d.id) ?? '';
    const rewrittenMd = rawMd.replace(
      /(?:docat-asset:\/\/|\/api\/v1\/assets\/)([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi,
      (full, id: string) => {
        const info = assetNameMap.get(id.toLowerCase());
        return info ? `${relPrefix}assets/${info.filename}` : full;
      },
    );

    const tags = JSON.parse(d.tagsJson || '[]') as string[];
    const frontmatter = [
      '---',
      `id: ${d.id}`,
      `title: ${JSON.stringify(d.title)}`,
      ...(tags.length > 0 ? [`tags: ${JSON.stringify(tags)}`] : []),
      `updatedAt: ${new Date(d.updatedAt).toISOString()}`,
      '---',
      '',
    ].join('\n');

    zipEntries.push({
      path: mdPath,
      data: `${frontmatter}${rewrittenMd}`,
      lastModified: new Date(d.updatedAt),
    });

    manifestDocs.push({
      id: d.id,
      title: d.title,
      path: mdPath,
      tags,
      updatedAt: d.updatedAt,
    });
  }

  // Bundle R2 asset binaries into `assets/`
  let bundledAssets = 0;
  for (const [, info] of assetNameMap) {
    const obj = await c.env.BUCKET.get(info.r2Key);
    if (!obj) continue;
    const buf = await obj.arrayBuffer();
    zipEntries.push({
      path: `assets/${info.filename}`,
      data: new Uint8Array(buf),
    });
    bundledAssets++;
  }

  zipEntries.push({
    path: 'manifest.json',
    data: JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        workspaceId,
        documentCount: manifestDocs.length,
        assetCount: bundledAssets,
        documents: manifestDocs,
      },
      null,
      2,
    ),
  });

  const zipBytes = createZipArchive(zipEntries);
  const dateStr = new Date().toISOString().slice(0, 10);

  return new Response(zipBytes, {
    status: 200,
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="docat-export-${dateStr}.zip"`,
      'Content-Length': String(zipBytes.byteLength),
      'Cache-Control': 'no-store',
    },
  });
});

// 5. Create document
documentRoutes.post('/', async (c) => {
  const { userId, workspaceId } = getAuth(c);
  const input = await parseJsonBody(c, createDocumentSchema);
  const db = createDb(c.env.DB);
  const now = Date.now();

  const parentId = input.parentId ?? null;
  if (parentId) {
    const parent = await db.query.documents.findFirst({
      where: and(
        eq(documents.id, parentId),
        eq(documents.workspaceId, workspaceId),
        isNull(documents.deletedAt),
      ),
    });
    if (!parent) {
      throw new AppError(404, ErrorCodes.NOT_FOUND, '父文档不存在');
    }
  }

  const siblings = await db
    .select({ id: documents.id, sortOrder: documents.sortOrder })
    .from(documents)
    .where(
      and(
        eq(documents.workspaceId, workspaceId),
        isNull(documents.deletedAt),
        parentId ? eq(documents.parentId, parentId) : isNull(documents.parentId),
      ),
    )
    .orderBy(asc(documents.sortOrder));

  let prevKey: string | null = null;
  let nextKey: string | null = null;
  if (input.prevSiblingId || input.nextSiblingId) {
    prevKey = siblings.find((s) => s.id === input.prevSiblingId)?.sortOrder ?? null;
    nextKey = siblings.find((s) => s.id === input.nextSiblingId)?.sortOrder ?? null;
  } else if (siblings.length > 0) {
    prevKey = siblings[siblings.length - 1]!.sortOrder;
  }

  const sortOrder = generateKeyBetween(prevKey, nextKey);
  const docId = input.id ?? generateId();
  const title = input.title && input.title.length > 0 ? input.title : '未命名文档';
  const contentMd = input.contentMd ?? '';
  const compiled = compileMarkdown(contentMd);
  const byteSize = new TextEncoder().encode(contentMd).byteLength;

  let contentStorage: 'd1' | 'r2' = 'd1';
  let storedMd: string | null = contentMd;
  let contentR2Key: string | null = null;

  if (byteSize > D1_CONTENT_BYTE_LIMIT) {
    contentStorage = 'r2';
    storedMd = null;
    contentR2Key = `docs/${workspaceId}/${docId}/latest.md`;
    await c.env.BUCKET.put(contentR2Key, contentMd, {
      httpMetadata: { contentType: 'text/markdown; charset=utf-8' },
    });
  }

  const syncSeq = await nextSyncSeq(c.env.DB, workspaceId);
  await db.insert(documents).values({
    id: docId,
    workspaceId,
    parentId,
    title,
    icon: input.icon ?? '📄',
    sortOrder,
    contentStorage,
    contentMd: storedMd,
    contentR2Key,
    excerpt: compiled.excerpt,
    tagsJson: JSON.stringify(input.tags ?? []),
    isFavorite: 0,
    isArchived: 0,
    version: 1,
    syncSeq,
    createdBy: userId,
    updatedBy: userId,
    createdAt: now,
    updatedAt: now,
  });

  await Promise.all([
    upsertDocumentFts(c.env.DB, {
      documentId: docId,
      workspaceId,
      title,
      plainText: compiled.plainText,
    }),
    syncDocumentLinks(db, workspaceId, docId, compiled.wikiLinks),
  ]);

  const detail: DocumentDetail = {
    id: docId,
    workspaceId,
    parentId,
    title,
    icon: input.icon ?? '📄',
    coverAssetId: null,
    sortOrder,
    contentMd,
    excerpt: compiled.excerpt,
    tags: input.tags ?? [],
    isFavorite: false,
    isArchived: false,
    version: 1,
    syncSeq,
    createdAt: now,
    updatedAt: now,
    publish: null,
  };

  return ok(c, detail, 201);
});

// 6. Get single document
documentRoutes.get('/:id', async (c) => {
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

  const contentMd = await loadDocumentContentMd(c.env, doc);
  const pub = await db.query.publishedDocuments.findFirst({
    where: eq(publishedDocuments.documentId, doc.id),
  });

  const detail: DocumentDetail = {
    id: doc.id,
    workspaceId: doc.workspaceId,
    parentId: doc.parentId,
    title: doc.title,
    icon: doc.icon,
    coverAssetId: doc.coverAssetId,
    sortOrder: doc.sortOrder,
    contentMd,
    excerpt: doc.excerpt,
    tags: JSON.parse(doc.tagsJson || '[]') as string[],
    isFavorite: Boolean(doc.isFavorite),
    isArchived: Boolean(doc.isArchived),
    version: doc.version,
    syncSeq: doc.syncSeq,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    publish: pub ? formatPublishInfo(pub, doc.version, c.env.PUBLIC_BASE_URL) : null,
  };

  return ok(c, detail);
});

// 7. Bidirectional links (backlinks & outgoing links)
documentRoutes.get('/:id/backlinks', async (c) => {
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

  const [incomingRows, outgoingRows] = await Promise.all([
    db
      .select({
        id: documents.id,
        title: documents.title,
        icon: documents.icon,
        excerpt: documents.excerpt,
        updatedAt: documents.updatedAt,
      })
      .from(documentLinks)
      .innerJoin(documents, eq(documents.id, documentLinks.sourceDocId))
      .where(
        and(
          eq(documentLinks.targetDocId, docId),
          eq(documents.workspaceId, workspaceId),
          isNull(documents.deletedAt),
        ),
      )
      .orderBy(desc(documents.updatedAt)),
    db
      .select({
        id: documents.id,
        title: documents.title,
        icon: documents.icon,
        excerpt: documents.excerpt,
        updatedAt: documents.updatedAt,
      })
      .from(documentLinks)
      .innerJoin(documents, eq(documents.id, documentLinks.targetDocId))
      .where(
        and(
          eq(documentLinks.sourceDocId, docId),
          eq(documents.workspaceId, workspaceId),
          isNull(documents.deletedAt),
        ),
      )
      .orderBy(desc(documents.updatedAt)),
  ]);

  return ok(c, {
    backlinks: incomingRows satisfies BacklinkItem[],
    outgoingLinks: outgoingRows satisfies BacklinkItem[],
  });
});

// 8. Document Revisions (List / Create manual snapshot / Read content / Restore / Delete)
documentRoutes.get('/:id/revisions', async (c) => {
  const { workspaceId } = getAuth(c);
  const docId = c.req.param('id');
  const db = createDb(c.env.DB);

  const doc = await db.query.documents.findFirst({
    where: and(eq(documents.id, docId), eq(documents.workspaceId, workspaceId)),
  });
  if (!doc) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '文档不存在');
  }

  const rows = await db
    .select()
    .from(documentRevisions)
    .where(eq(documentRevisions.documentId, docId))
    .orderBy(desc(documentRevisions.createdAt))
    .limit(50);

  const items: DocumentRevisionItem[] = rows.map((r) => ({
    id: r.id,
    documentId: r.documentId,
    version: r.version,
    title: r.title,
    contentSize: r.contentSize,
    reason: r.reason as DocumentRevisionItem['reason'],
    createdAt: r.createdAt,
  }));

  return ok(c, { items });
});

documentRoutes.post('/:id/revisions', async (c) => {
  const { userId, workspaceId } = getAuth(c);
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

  const contentMd = await loadDocumentContentMd(c.env, doc);
  const rev = await captureRevision(c.env, db, {
    workspaceId,
    documentId: doc.id,
    version: doc.version,
    title: doc.title,
    contentMd,
    reason: 'manual',
    userId,
  });

  return ok(c, rev, 201);
});

documentRoutes.get('/:id/revisions/:revId', async (c) => {
  const { workspaceId } = getAuth(c);
  const docId = c.req.param('id');
  const revId = c.req.param('revId');
  const db = createDb(c.env.DB);

  const doc = await db.query.documents.findFirst({
    where: and(eq(documents.id, docId), eq(documents.workspaceId, workspaceId)),
  });
  if (!doc) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '文档不存在');
  }

  const rev = await db.query.documentRevisions.findFirst({
    where: and(eq(documentRevisions.id, revId), eq(documentRevisions.documentId, docId)),
  });
  if (!rev) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '历史版本不存在');
  }

  const obj = await c.env.BUCKET.get(rev.contentR2Key);
  const contentMd = obj ? await obj.text() : '';

  return ok(c, {
    id: rev.id,
    documentId: rev.documentId,
    version: rev.version,
    title: rev.title,
    contentSize: rev.contentSize,
    reason: rev.reason,
    createdAt: rev.createdAt,
    contentMd,
  });
});

documentRoutes.delete('/:id/revisions/:revId', async (c) => {
  const { workspaceId } = getAuth(c);
  const docId = c.req.param('id');
  const revId = c.req.param('revId');
  const db = createDb(c.env.DB);

  const doc = await db.query.documents.findFirst({
    where: and(eq(documents.id, docId), eq(documents.workspaceId, workspaceId)),
  });
  if (!doc) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '文档不存在');
  }

  const rev = await db.query.documentRevisions.findFirst({
    where: and(eq(documentRevisions.id, revId), eq(documentRevisions.documentId, docId)),
  });
  if (!rev) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '历史版本不存在');
  }

  // Delete the R2 snapshot object first so a transient storage failure leaves D1 retryable
  if (rev.contentR2Key) {
    await c.env.BUCKET.delete(rev.contentR2Key);
  }
  await db
    .delete(documentRevisions)
    .where(and(eq(documentRevisions.id, revId), eq(documentRevisions.documentId, docId)));

  return ok(c, { deleted: true, id: revId });
});

documentRoutes.post('/:id/revisions/:revId/restore', async (c) => {
  const { userId, workspaceId } = getAuth(c);
  const docId = c.req.param('id');
  const revId = c.req.param('revId');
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

  const rev = await db.query.documentRevisions.findFirst({
    where: and(eq(documentRevisions.id, revId), eq(documentRevisions.documentId, docId)),
  });
  if (!rev) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '历史版本不存在');
  }

  const obj = await c.env.BUCKET.get(rev.contentR2Key);
  if (!obj) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '版本快照文件在 R2 中已不存在');
  }
  const restoredMd = await obj.text();

  // Save a safety snapshot of current state before rolling back
  const currentMd = await loadDocumentContentMd(c.env, doc);
  if (currentMd !== restoredMd) {
    await captureRevision(c.env, db, {
      workspaceId,
      documentId: doc.id,
      version: doc.version,
      title: doc.title,
      contentMd: currentMd,
      reason: 'auto',
      userId,
    });
  }

  const compiled = compileMarkdown(restoredMd);
  const byteSize = new TextEncoder().encode(restoredMd).byteLength;
  let contentStorage: 'd1' | 'r2' = 'd1';
  let storedMd: string | null = restoredMd;
  let contentR2Key: string | null = null;
  if (byteSize > D1_CONTENT_BYTE_LIMIT) {
    contentStorage = 'r2';
    storedMd = null;
    contentR2Key = `docs/${workspaceId}/${docId}/latest.md`;
    await c.env.BUCKET.put(contentR2Key, restoredMd, {
      httpMetadata: { contentType: 'text/markdown; charset=utf-8' },
    });
  }

  const syncSeq = await nextSyncSeq(c.env.DB, workspaceId);
  const nextVersion = doc.version + 1;

  await db
    .update(documents)
    .set({
      title: rev.title,
      contentStorage,
      contentMd: storedMd,
      contentR2Key,
      excerpt: compiled.excerpt,
      version: nextVersion,
      syncSeq,
      updatedBy: userId,
      updatedAt: now,
    })
    .where(eq(documents.id, docId));

  await Promise.all([
    upsertDocumentFts(c.env.DB, {
      documentId: docId,
      workspaceId,
      title: rev.title,
      plainText: compiled.plainText,
    }),
    syncDocumentLinks(db, workspaceId, docId, compiled.wikiLinks),
  ]);

  const updated = (await db.query.documents.findFirst({ where: eq(documents.id, docId) }))!;
  let pub = await db.query.publishedDocuments.findFirst({
    where: eq(publishedDocuments.documentId, docId),
  });
  let pageCount = 1;
  if (pub && pub.autoPublish) {
    const synced = await syncPublishedSnapshot(c.env, updated, pub);
    pub = synced.record;
    pageCount = synced.pageCount;
  }

  const detail: DocumentDetail = {
    id: updated.id,
    workspaceId: updated.workspaceId,
    parentId: updated.parentId,
    title: updated.title,
    icon: updated.icon,
    coverAssetId: updated.coverAssetId,
    sortOrder: updated.sortOrder,
    contentMd: restoredMd,
    excerpt: updated.excerpt,
    tags: JSON.parse(updated.tagsJson || '[]') as string[],
    isFavorite: Boolean(updated.isFavorite),
    isArchived: Boolean(updated.isArchived),
    version: updated.version,
    syncSeq: updated.syncSeq,
    createdAt: updated.createdAt,
    updatedAt: updated.updatedAt,
    publish: pub ? formatPublishInfo(pub, updated.version, c.env.PUBLIC_BASE_URL, pageCount) : null,
  };

  return ok(c, detail);
});

// 9. Update document with optimistic locking, auto-revisions, FTS5, and backlinks
documentRoutes.patch('/:id', async (c) => {
  const { userId, workspaceId } = getAuth(c);
  const docId = c.req.param('id');
  const input = await parseJsonBody(c, updateDocumentSchema);
  const db = createDb(c.env.DB);
  const now = Date.now();

  const existing = await db.query.documents.findFirst({
    where: and(
      eq(documents.id, docId),
      eq(documents.workspaceId, workspaceId),
      isNull(documents.deletedAt),
    ),
  });
  if (!existing) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '文档不存在');
  }

  if (existing.version !== input.version) {
    throw new AppError(409, ErrorCodes.DOC_VERSION_CONFLICT, '文档已在其他端更新，请先刷新', {
      serverVersion: existing.version,
      clientVersion: input.version,
    });
  }

  const prevContent = await loadDocumentContentMd(c.env, existing);
  const nextTitle = input.title ?? existing.title;
  const currentContent = input.contentMd !== undefined ? input.contentMd : prevContent;

  // Time-window auto-revision snapshot (opt-in via user settings, default OFF)
  if (input.contentMd !== undefined && input.contentMd !== prevContent && prevContent.trim().length > 0) {
    const authorRow = await db.query.users.findFirst({
      columns: { autoRevisionEnabled: true },
      where: eq(users.id, userId),
    });
    if (authorRow?.autoRevisionEnabled) {
      const latestRev = await db.query.documentRevisions.findFirst({
        where: eq(documentRevisions.documentId, docId),
        orderBy: [desc(documentRevisions.createdAt)],
      });
      if (!latestRev || now - latestRev.createdAt >= AUTO_REVISION_WINDOW_MS) {
        await captureRevision(c.env, db, {
          workspaceId,
          documentId: docId,
          version: existing.version,
          title: existing.title,
          contentMd: prevContent,
          reason: 'auto',
          userId,
        });
      }
    }
  }

  let contentStorage = existing.contentStorage;
  let storedMd = existing.contentMd;
  let contentR2Key = existing.contentR2Key;
  let excerpt = existing.excerpt;
  let plainTextForFts: string | null = null;
  let wikiLinksForSync: string[] | null = null;

  if (input.contentMd !== undefined || input.title !== undefined) {
    const compiled = compileMarkdown(currentContent);
    excerpt = compiled.excerpt;
    plainTextForFts = compiled.plainText;
    wikiLinksForSync = compiled.wikiLinks;

    if (input.contentMd !== undefined) {
      const byteSize = new TextEncoder().encode(input.contentMd).byteLength;
      if (byteSize > D1_CONTENT_BYTE_LIMIT) {
        contentStorage = 'r2';
        storedMd = null;
        contentR2Key = `docs/${workspaceId}/${docId}/latest.md`;
        await c.env.BUCKET.put(contentR2Key, input.contentMd, {
          httpMetadata: { contentType: 'text/markdown; charset=utf-8' },
        });
      } else {
        contentStorage = 'd1';
        storedMd = input.contentMd;
        contentR2Key = null;
      }
    }
  }

  const syncSeq = await nextSyncSeq(c.env.DB, workspaceId);
  const nextVersion = existing.version + 1;

  const updateRes = await c.env.DB.prepare(
    `UPDATE documents
     SET title = ?,
         icon = ?,
         cover_asset_id = ?,
         content_storage = ?,
         content_md = ?,
         content_r2_key = ?,
         excerpt = ?,
         tags_json = ?,
         is_favorite = ?,
         is_archived = ?,
         version = ?,
         sync_seq = ?,
         updated_by = ?,
         updated_at = ?
     WHERE id = ? AND workspace_id = ? AND version = ? AND deleted_at IS NULL`,
  )
    .bind(
      nextTitle,
      input.icon !== undefined ? input.icon : existing.icon,
      input.coverAssetId !== undefined ? input.coverAssetId : existing.coverAssetId,
      contentStorage,
      storedMd,
      contentR2Key,
      excerpt,
      input.tags !== undefined ? JSON.stringify(input.tags) : existing.tagsJson,
      input.isFavorite !== undefined ? (input.isFavorite ? 1 : 0) : existing.isFavorite,
      input.isArchived !== undefined ? (input.isArchived ? 1 : 0) : existing.isArchived,
      nextVersion,
      syncSeq,
      userId,
      now,
      docId,
      workspaceId,
      input.version,
    )
    .run();

  if ((updateRes.meta?.changes ?? 0) === 0) {
    throw new AppError(409, ErrorCodes.DOC_VERSION_CONFLICT, '文档保存冲突，请刷新后重试');
  }

  if (plainTextForFts !== null) {
    await upsertDocumentFts(c.env.DB, {
      documentId: docId,
      workspaceId,
      title: nextTitle,
      plainText: plainTextForFts,
    });
  }
  if (wikiLinksForSync !== null) {
    await syncDocumentLinks(db, workspaceId, docId, wikiLinksForSync);
  }

  const updated = (await db.query.documents.findFirst({ where: eq(documents.id, docId) }))!;

  let pub = await db.query.publishedDocuments.findFirst({
    where: eq(publishedDocuments.documentId, docId),
  });
  let pageCount = 1;
  if (pub && pub.autoPublish) {
    const synced = await syncPublishedSnapshot(c.env, updated, pub);
    pub = synced.record;
    pageCount = synced.pageCount;
  }

  const detail: DocumentDetail = {
    id: updated.id,
    workspaceId: updated.workspaceId,
    parentId: updated.parentId,
    title: updated.title,
    icon: updated.icon,
    coverAssetId: updated.coverAssetId,
    sortOrder: updated.sortOrder,
    contentMd: currentContent,
    excerpt: updated.excerpt,
    tags: JSON.parse(updated.tagsJson || '[]') as string[],
    isFavorite: Boolean(updated.isFavorite),
    isArchived: Boolean(updated.isArchived),
    version: updated.version,
    syncSeq: updated.syncSeq,
    createdAt: updated.createdAt,
    updatedAt: updated.updatedAt,
    publish: pub ? formatPublishInfo(pub, updated.version, c.env.PUBLIC_BASE_URL, pageCount) : null,
  };

  return ok(c, detail);
});

// 10. Move / Reorder document (Fractional Indexing + cycle detection)
documentRoutes.post('/:id/move', async (c) => {
  const { userId, workspaceId } = getAuth(c);
  const docId = c.req.param('id');
  const input = await parseJsonBody(c, moveDocumentSchema);
  const db = createDb(c.env.DB);
  const now = Date.now();

  const target = await db.query.documents.findFirst({
    where: and(
      eq(documents.id, docId),
      eq(documents.workspaceId, workspaceId),
      isNull(documents.deletedAt),
    ),
  });
  if (!target) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '文档不存在');
  }

  const newParentId = input.parentId ?? null;
  if (newParentId === docId) {
    throw new AppError(400, ErrorCodes.BAD_REQUEST, '不能将文档移动到自身内部');
  }

  if (newParentId) {
    const allDocs = await db
      .select({ id: documents.id, parentId: documents.parentId })
      .from(documents)
      .where(and(eq(documents.workspaceId, workspaceId), isNull(documents.deletedAt)));
    const parentMap = new Map(allDocs.map((d) => [d.id, d.parentId]));
    if (!parentMap.has(newParentId)) {
      throw new AppError(404, ErrorCodes.NOT_FOUND, '目标父文档不存在');
    }
    let cursor: string | null | undefined = newParentId;
    while (cursor) {
      if (cursor === docId) {
        throw new AppError(400, ErrorCodes.BAD_REQUEST, '不能将文档移动到其子文档下');
      }
      cursor = parentMap.get(cursor);
    }
  }

  const siblings = (
    await db
      .select({ id: documents.id, sortOrder: documents.sortOrder })
      .from(documents)
      .where(
        and(
          eq(documents.workspaceId, workspaceId),
          isNull(documents.deletedAt),
          newParentId ? eq(documents.parentId, newParentId) : isNull(documents.parentId),
        ),
      )
      .orderBy(asc(documents.sortOrder))
  ).filter((s) => s.id !== docId);

  let prevKey: string | null = null;
  let nextKey: string | null = null;
  if (input.prevSiblingId) {
    prevKey = siblings.find((s) => s.id === input.prevSiblingId)?.sortOrder ?? null;
  }
  if (input.nextSiblingId) {
    nextKey = siblings.find((s) => s.id === input.nextSiblingId)?.sortOrder ?? null;
  }
  if (!input.prevSiblingId && !input.nextSiblingId && siblings.length > 0) {
    prevKey = siblings[siblings.length - 1]!.sortOrder;
  }

  const sortOrder = generateKeyBetween(prevKey, nextKey);
  const syncSeq = await nextSyncSeq(c.env.DB, workspaceId);

  await db
    .update(documents)
    .set({
      parentId: newParentId,
      sortOrder,
      version: target.version + 1,
      syncSeq,
      updatedBy: userId,
      updatedAt: now,
    })
    .where(eq(documents.id, docId));

  return ok(c, {
    id: docId,
    parentId: newParentId,
    sortOrder,
    version: target.version + 1,
    syncSeq,
  });
});

// 11. Soft delete or permanently delete document
documentRoutes.delete('/:id', async (c) => {
  const { userId, workspaceId } = getAuth(c);
  const docId = c.req.param('id');
  const permanent = c.req.query('permanent') === 'true';
  const db = createDb(c.env.DB);
  const now = Date.now();

  const existing = await db.query.documents.findFirst({
    where: and(eq(documents.id, docId), eq(documents.workspaceId, workspaceId)),
  });
  if (!existing) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '文档不存在');
  }

  await unpublishDocumentByDocId(c.env, docId);

  if (permanent) {
    if (existing.contentR2Key) {
      await c.env.BUCKET.delete(existing.contentR2Key);
    }
    const revs = await db
      .select({ key: documentRevisions.contentR2Key })
      .from(documentRevisions)
      .where(eq(documentRevisions.documentId, docId));
    for (const r of revs) {
      await c.env.BUCKET.delete(r.key);
    }
    await deleteDocumentFts(c.env.DB, docId);
    await db.delete(documents).where(eq(documents.id, docId));
    return ok(c, { deleted: true, permanent: true });
  }

  const syncSeq = await nextSyncSeq(c.env.DB, workspaceId);
  await db
    .update(documents)
    .set({
      deletedAt: now,
      version: existing.version + 1,
      syncSeq,
      updatedBy: userId,
      updatedAt: now,
    })
    .where(eq(documents.id, docId));

  await deleteDocumentFts(c.env.DB, docId);
  return ok(c, { deleted: true, permanent: false });
});

// 12. Restore document from trash
documentRoutes.post('/:id/restore', async (c) => {
  const { userId, workspaceId } = getAuth(c);
  const docId = c.req.param('id');
  const db = createDb(c.env.DB);
  const now = Date.now();

  const existing = await db.query.documents.findFirst({
    where: and(
      eq(documents.id, docId),
      eq(documents.workspaceId, workspaceId),
      isNotNull(documents.deletedAt),
    ),
  });
  if (!existing) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '回收站中未找到该文档');
  }

  const syncSeq = await nextSyncSeq(c.env.DB, workspaceId);
  await db
    .update(documents)
    .set({
      deletedAt: null,
      version: existing.version + 1,
      syncSeq,
      updatedBy: userId,
      updatedAt: now,
    })
    .where(eq(documents.id, docId));

  const md = await loadDocumentContentMd(c.env, existing);
  const compiled = compileMarkdown(md);
  await Promise.all([
    upsertDocumentFts(c.env.DB, {
      documentId: docId,
      workspaceId,
      title: existing.title,
      plainText: compiled.plainText,
    }),
    syncDocumentLinks(db, workspaceId, docId, compiled.wikiLinks),
  ]);

  return ok(c, { restored: true, id: docId });
});
