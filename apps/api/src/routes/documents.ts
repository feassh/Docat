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
  importMarkdownSchema,
  moveDocumentSchema,
  parseMarkdownFrontmatter,
  parseZipArchive,
  updateDocumentSchema,
  type BacklinkItem,
  type DocumentDetail,
  type DocumentRevisionItem,
  type DocumentTodoItem,
  type DocumentTreeNode,
  type ImportResult,
  type TagSummary,
  type ZipEntryInput,
} from '@docat/shared';
import { and, asc, desc, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, Env } from '../env.js';
import {
  TRASH_RETENTION_DAYS,
  cleanupOrphanAssets,
  permanentlyDeleteDocuments,
} from '../jobs/gc.js';
import { AppError, ok, parseJsonBody } from '../lib/response.js';
import { getAuth, requireAuth } from '../middleware/auth.js';
import { uploadAssetBytes } from './assets.js';
import {
  findAncestorSubtreePublish,
  formatPublishInfo,
  listPublishedDocuments,
  loadDocumentContentMd,
  syncAncestorSubtreePublishes,
  syncPublishedSnapshot,
  unpublishDocumentByDocId,
} from './publish.js';

const toggleTodoSchema = z.object({
  lineIndex: z.number().int().min(0),
  checked: z.boolean(),
});

const D1_CONTENT_BYTE_LIMIT = 256 * 1024; // 256 KB threshold -> offload larger docs to R2
const AUTO_REVISION_WINDOW_MS = 10 * 60 * 1000; // 10 minutes between auto snapshots
const MAX_ZIP_IMPORT_BYTES = 50 * 1024 * 1024; // 50 MB max ZIP import

const ASSET_EXT_TO_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  pdf: 'application/pdf',
  txt: 'text/plain',
};

function getFileExt(path: string): string {
  const base = path.split('/').pop() ?? '';
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}

function stripFileExt(filename: string): string {
  const base = filename.split('/').pop() ?? filename;
  return base.replace(/\.(md|markdown|txt)$/i, '').trim();
}

function deriveDocTitle(filename: string, frontmatterTitle: string | undefined, body: string): string {
  if (frontmatterTitle && frontmatterTitle.trim()) {
    return frontmatterTitle.trim().slice(0, 200);
  }
  const fromName = stripFileExt(filename);
  if (fromName && fromName.toLowerCase() !== 'index' && fromName.toLowerCase() !== 'readme') {
    return fromName.slice(0, 200);
  }
  const h1 = /^#\s+(.+)$/m.exec(body);
  if (h1 && h1[1]) {
    return h1[1].trim().slice(0, 200);
  }
  return (fromName || '导入文档').slice(0, 200);
}

function resolveRelativeZipPath(mdPath: string, rawRef: string): string | null {
  const trimmed = rawRef.trim().replace(/^<|>$/g, '');
  if (
    !trimmed ||
    /^(?:https?:|mailto:|data:|docat-asset:|\/api\/v1\/assets\/|#)/i.test(trimmed)
  ) {
    return null;
  }
  const cleanRef = trimmed.split(/[?#]/)[0] ?? '';
  let decoded = cleanRef;
  try {
    decoded = decodeURIComponent(cleanRef);
  } catch {
    // keep raw if malformed percent encoding
  }
  const normalized = decoded.replace(/\\/g, '/');
  const dirParts = mdPath.includes('/') ? mdPath.split('/').slice(0, -1) : [];
  const rawParts = normalized.startsWith('/')
    ? normalized.slice(1).split('/')
    : [...dirParts, ...normalized.split('/')];

  const resolved: string[] = [];
  for (const part of rawParts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      resolved.pop();
    } else {
      resolved.push(part);
    }
  }
  return resolved.length > 0 ? resolved.join('/') : null;
}

function rewriteImportedMarkdownAssets(
  mdPath: string,
  markdown: string,
  assetByPath: Map<string, string>,
  assetByBasename: Map<string, string>,
): string {
  const lookup = (ref: string): string | null => {
    const resolved = resolveRelativeZipPath(mdPath, ref);
    if (!resolved) return null;
    const direct = assetByPath.get(resolved.toLowerCase());
    if (direct) return direct;
    const rawNorm = ref.replace(/\\/g, '/').replace(/^\.?\/+/, '').split(/[?#]/)[0] ?? '';
    const byRaw = assetByPath.get(rawNorm.toLowerCase());
    if (byRaw) return byRaw;
    const base = resolved.split('/').pop()?.toLowerCase();
    return base ? (assetByBasename.get(base) ?? null) : null;
  };

  // 1. Rewrite Obsidian asset embeds: ![[filename.png]] or ![[folder/pic.png|400]]
  let output = markdown.replace(
    /!\[\[([^[\]|]+?)(?:\|([^[\]]+))?\]\]/g,
    (full, target: string, alias?: string) => {
      const assetId = lookup(target.trim());
      if (!assetId) return full;
      const alt = (alias ?? target.split('/').pop() ?? '').replace(/[\[\]]/g, '').trim();
      return `![${alt}](docat-asset://${assetId})`;
    },
  );

  // 2. Rewrite standard Markdown images & links referencing bundled assets
  output = output.replace(
    /(!?\[[^\]]*\]\()([^)\s]+)((?:\s+"[^"]*")?\))/g,
    (full, prefix: string, href: string, suffix: string) => {
      const assetId = lookup(href);
      if (!assetId) return full;
      return `${prefix}docat-asset://${assetId}${suffix}`;
    },
  );

  return output;
}

function isIgnoredZipEntry(path: string): boolean {
  const segments = path.split('/');
  if (segments.some((s) => s === '__MACOSX' || s === '.git' || s === '.obsidian')) return true;
  const base = (segments[segments.length - 1] ?? '').toLowerCase();
  return base === '.ds_store' || base === 'thumbs.db' || base === 'manifest.json';
}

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
      isArchived: documents.isArchived,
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
    isArchived: Boolean(r.isArchived),
    isPublished: Boolean(r.publishId),
    publishSlug: r.publishSlug ?? null,
    updatedAt: r.updatedAt,
  }));

  return ok(c, { items: nodes });
});

// 1b. Centralized Published Documents list
documentRoutes.get('/published', async (c) => {
  const { workspaceId } = getAuth(c);
  const db = createDb(c.env.DB);
  const items = await listPublishedDocuments(db, workspaceId, c.env.PUBLIC_BASE_URL);
  return ok(c, { items });
});

// 1c. Workspace-wide Markdown TODO task checklist aggregator
documentRoutes.get('/todos', async (c) => {
  const { workspaceId } = getAuth(c);
  const statusFilter = c.req.query('status') ?? 'all'; // all | open | done
  const db = createDb(c.env.DB);

  const docs = await db
    .select()
    .from(documents)
    .where(
      and(
        eq(documents.workspaceId, workspaceId),
        isNull(documents.deletedAt),
        eq(documents.isArchived, 0),
      ),
    )
    .orderBy(desc(documents.updatedAt));

  const items: DocumentTodoItem[] = [];
  let openCount = 0;
  let doneCount = 0;

  for (const doc of docs) {
    const md = await loadDocumentContentMd(c.env, doc);
    if (!md || (!md.includes('[ ]') && !md.includes('[x]') && !md.includes('[X]'))) continue;

    const lines = md.split(/\r?\n/);
    let inFence = false;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      if (/^\s*(?:```|~~~)/.test(line)) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;
      const m = /^\s*[-*+]\s+\[([ xX])\]\s+(.+)$/.exec(line);
      if (!m) continue;
      const checked = m[1]!.toLowerCase() === 'x';
      if (checked) doneCount++;
      else openCount++;

      if (statusFilter === 'open' && checked) continue;
      if (statusFilter === 'done' && !checked) continue;

      items.push({
        docId: doc.id,
        docTitle: doc.title,
        docIcon: doc.icon,
        lineIndex: i,
        text: m[2]!.trim(),
        checked,
      });
    }
  }

  return ok(c, { items, openCount, doneCount });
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

// 3. Trash list & Empty Trash
documentRoutes.get('/trash', async (c) => {
  const { workspaceId } = getAuth(c);
  const db = createDb(c.env.DB);
  const now = Date.now();
  const retentionMs = TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000;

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

  return ok(c, {
    retentionDays: TRASH_RETENTION_DAYS,
    items: rows.map((r) => ({
      ...r,
      daysRemaining: r.deletedAt
        ? Math.max(0, Math.ceil((r.deletedAt + retentionMs - now) / (24 * 60 * 60 * 1000)))
        : TRASH_RETENTION_DAYS,
    })),
  });
});

documentRoutes.delete('/trash', async (c) => {
  const { workspaceId } = getAuth(c);
  const db = createDb(c.env.DB);

  const trashed = await db
    .select({ id: documents.id, contentR2Key: documents.contentR2Key })
    .from(documents)
    .where(and(eq(documents.workspaceId, workspaceId), isNotNull(documents.deletedAt)));

  const purgedDocs = await permanentlyDeleteDocuments(c.env, trashed);
  const orphanCleanup = await cleanupOrphanAssets(c.env, { workspaceId, minAgeMs: 0 });

  return ok(c, {
    purgedDocs,
    deletedAssets: orphanCleanup.deletedAssets,
    freedBytes: orphanCleanup.freedBytes,
  });
});

// 3b. Import Markdown file(s) (supports JSON body or multipart/form-data)
documentRoutes.post('/import/markdown', async (c) => {
  const { userId, workspaceId } = getAuth(c);
  const db = createDb(c.env.DB);
  const contentType = c.req.header('Content-Type') ?? '';

  let parentId: string | null = null;
  let files: Array<{ filename: string; contentMd: string }> = [];

  if (contentType.includes('multipart/form-data')) {
    const form = await c.req.formData();
    const rawParent = form.get('parentId');
    if (typeof rawParent === 'string' && rawParent.trim()) {
      parentId = rawParent.trim();
    }
    const entries = [...form.getAll('files'), ...form.getAll('file')];
    for (const entry of entries) {
      if (entry && typeof entry !== 'string') {
        const f = entry as File;
        if (f.size > 2_000_000) {
          throw new AppError(400, ErrorCodes.BAD_REQUEST, `文件「${f.name}」超过 2 MB 上限`);
        }
        files.push({ filename: f.name || 'imported.md', contentMd: await f.text() });
      }
    }
    if (files.length === 0) {
      throw new AppError(400, ErrorCodes.BAD_REQUEST, '请至少上传一个 .md 文件');
    }
    if (files.length > 100) {
      throw new AppError(400, ErrorCodes.BAD_REQUEST, '单次最多导入 100 篇 Markdown 文档');
    }
  } else {
    const input = await parseJsonBody(c, importMarkdownSchema);
    parentId = input.parentId ?? null;
    files = input.files;
  }

  if (parentId) {
    const parent = await db.query.documents.findFirst({
      where: and(
        eq(documents.id, parentId),
        eq(documents.workspaceId, workspaceId),
        isNull(documents.deletedAt),
      ),
    });
    if (!parent) {
      throw new AppError(404, ErrorCodes.NOT_FOUND, '目标父文档不存在');
    }
  }

  const existingSiblings = await db
    .select({ sortOrder: documents.sortOrder })
    .from(documents)
    .where(
      and(
        eq(documents.workspaceId, workspaceId),
        isNull(documents.deletedAt),
        parentId ? eq(documents.parentId, parentId) : isNull(documents.parentId),
      ),
    )
    .orderBy(asc(documents.sortOrder));

  let prevKey: string | null =
    existingSiblings.length > 0 ? existingSiblings[existingSiblings.length - 1]!.sortOrder : null;

  const now = Date.now();
  const createdDocs: Array<{ id: string; wikiLinks: string[] }> = [];

  for (const file of files) {
    const fm = parseMarkdownFrontmatter(file.contentMd);
    const title = deriveDocTitle(file.filename, fm.title, fm.body);
    const body = fm.body;
    const compiled = compileMarkdown(body);
    const docId = generateId();
    const sortOrder = generateKeyBetween(prevKey, null);
    prevKey = sortOrder;

    const byteSize = new TextEncoder().encode(body).byteLength;
    let contentStorage: 'd1' | 'r2' = 'd1';
    let storedMd: string | null = body;
    let contentR2Key: string | null = null;
    if (byteSize > D1_CONTENT_BYTE_LIMIT) {
      contentStorage = 'r2';
      storedMd = null;
      contentR2Key = `docs/${workspaceId}/${docId}/latest.md`;
      await c.env.BUCKET.put(contentR2Key, body, {
        httpMetadata: { contentType: 'text/markdown; charset=utf-8' },
      });
    }

    const syncSeq = await nextSyncSeq(c.env.DB, workspaceId);
    await db.insert(documents).values({
      id: docId,
      workspaceId,
      parentId,
      title,
      icon: fm.icon ?? '📄',
      sortOrder,
      contentStorage,
      contentMd: storedMd,
      contentR2Key,
      excerpt: compiled.excerpt,
      tagsJson: JSON.stringify(fm.tags),
      isFavorite: 0,
      isArchived: 0,
      version: 1,
      syncSeq,
      createdBy: userId,
      updatedBy: userId,
      createdAt: now,
      updatedAt: now,
    });

    await upsertDocumentFts(c.env.DB, {
      documentId: docId,
      workspaceId,
      title,
      plainText: compiled.plainText,
    });

    createdDocs.push({ id: docId, wikiLinks: compiled.wikiLinks });
  }

  for (const item of createdDocs) {
    if (item.wikiLinks.length > 0) {
      await syncDocumentLinks(db, workspaceId, item.id, item.wikiLinks);
    }
  }

  const result: ImportResult = {
    importedDocs: createdDocs.length,
    importedAssets: 0,
    deduplicatedAssets: 0,
    skippedEntries: 0,
    rootDocIds: createdDocs.map((d) => d.id),
  };

  return ok(c, result, 201);
});

// 3c. Import ZIP Archive (supports Docat Export ZIP & Obsidian/Markdown Vault ZIP with assets)
documentRoutes.post('/import/zip', async (c) => {
  const { userId, workspaceId } = getAuth(c);
  const db = createDb(c.env.DB);
  const form = await c.req.formData();
  const fileEntry = form.get('file');
  const rawParent = form.get('parentId');
  const baseParentId = typeof rawParent === 'string' && rawParent.trim() ? rawParent.trim() : null;

  if (!fileEntry || typeof fileEntry === 'string') {
    throw new AppError(400, ErrorCodes.BAD_REQUEST, '请通过 file 字段上传 .zip 压缩包');
  }
  const zipFile = fileEntry as File;
  if (zipFile.size <= 0) {
    throw new AppError(400, ErrorCodes.BAD_REQUEST, '上传的 ZIP 文件不能为空');
  }
  if (zipFile.size > MAX_ZIP_IMPORT_BYTES) {
    throw new AppError(400, ErrorCodes.BAD_REQUEST, 'ZIP 压缩包大小不能超过 50 MB');
  }

  if (baseParentId) {
    const parent = await db.query.documents.findFirst({
      where: and(
        eq(documents.id, baseParentId),
        eq(documents.workspaceId, workspaceId),
        isNull(documents.deletedAt),
      ),
    });
    if (!parent) {
      throw new AppError(404, ErrorCodes.NOT_FOUND, '目标父文档不存在');
    }
  }

  let entries: Awaited<ReturnType<typeof parseZipArchive>>;
  try {
    entries = await parseZipArchive(await zipFile.arrayBuffer(), {
      maxEntries: 800,
      maxTotalUncompressedBytes: 80 * 1024 * 1024,
      maxSingleEntryBytes: 15 * 1024 * 1024,
    });
  } catch (err) {
    throw new AppError(
      400,
      ErrorCodes.BAD_REQUEST,
      err instanceof Error ? err.message : 'ZIP 文件解析失败',
    );
  }

  // Optional manifest order (when restoring a Docat export ZIP)
  const manifestOrder = new Map<string, number>();
  const manifestEntry = entries.find((e) => !e.isDirectory && e.path.toLowerCase() === 'manifest.json');
  if (manifestEntry) {
    try {
      const parsed = JSON.parse(new TextDecoder().decode(manifestEntry.data)) as {
        documents?: Array<{ path?: string }>;
      };
      parsed.documents?.forEach((d, idx) => {
        if (d.path) manifestOrder.set(d.path.toLowerCase(), idx);
      });
    } catch {
      // ignore malformed manifest
    }
  }

  const mdEntries: Array<{ path: string; data: Uint8Array }> = [];
  const assetEntries: Array<{ path: string; data: Uint8Array; mimeType: string }> = [];
  let skippedEntries = 0;

  for (const entry of entries) {
    if (entry.isDirectory || isIgnoredZipEntry(entry.path)) continue;
    const ext = getFileExt(entry.path);
    if (ext === 'md' || ext === 'markdown') {
      mdEntries.push({ path: entry.path, data: entry.data });
    } else if (ASSET_EXT_TO_MIME[ext]) {
      assetEntries.push({ path: entry.path, data: entry.data, mimeType: ASSET_EXT_TO_MIME[ext]! });
    } else {
      skippedEntries++;
    }
  }

  if (mdEntries.length === 0) {
    throw new AppError(400, ErrorCodes.BAD_REQUEST, 'ZIP 压缩包中未找到任何 .md 文档');
  }
  if (mdEntries.length > 300) {
    throw new AppError(400, ErrorCodes.BAD_REQUEST, '单次 ZIP 导入最多支持 300 篇 Markdown 文档');
  }

  // Step 1: Upload all supported media/attachment entries to R2 with workspace SHA-256 deduplication
  const assetByPath = new Map<string, string>();
  const assetByBasename = new Map<string, string>();
  let importedAssets = 0;
  let deduplicatedAssets = 0;

  for (const ae of assetEntries) {
    try {
      const baseName = ae.path.split('/').pop() ?? 'asset';
      // Strip Docat export prefix `{8hex}_` so original filenames also resolve cleanly
      const originalName = baseName.replace(/^[0-9a-f]{8}_/i, '') || baseName;
      const uploaded = await uploadAssetBytes(c.env, {
        userId,
        workspaceId,
        filename: originalName,
        mimeType: ae.mimeType,
        bytes: ae.data,
      });
      if (uploaded.deduplicated) deduplicatedAssets++;
      else importedAssets++;

      assetByPath.set(ae.path.toLowerCase(), uploaded.id);
      if (!assetByBasename.has(baseName.toLowerCase())) {
        assetByBasename.set(baseName.toLowerCase(), uploaded.id);
      }
      if (!assetByBasename.has(originalName.toLowerCase())) {
        assetByBasename.set(originalName.toLowerCase(), uploaded.id);
      }
    } catch {
      skippedEntries++;
    }
  }

  // Step 2: Order Markdown entries (parents/index.md before children; manifest order preserved)
  const isIndexMd = (p: string) => {
    const base = (p.split('/').pop() ?? '').toLowerCase();
    return base === 'index.md' || base === 'readme.md';
  };

  mdEntries.sort((a, b) => {
    const oa = manifestOrder.get(a.path.toLowerCase());
    const ob = manifestOrder.get(b.path.toLowerCase());
    if (oa !== undefined && ob !== undefined) return oa - ob;
    const da = a.path.split('/').length - (isIndexMd(a.path) ? 1 : 0);
    const dbDepth = b.path.split('/').length - (isIndexMd(b.path) ? 1 : 0);
    if (da !== dbDepth) return da - dbDepth;
    if (isIndexMd(a.path) !== isIndexMd(b.path)) return isIndexMd(a.path) ? -1 : 1;
    return a.path.localeCompare(b.path);
  });

  // Track last Fractional Indexing key per parentId
  const lastSortKeyByParent = new Map<string, string | null>();
  const getNextSortKey = async (parentId: string | null): Promise<string> => {
    const mapKey = parentId ?? '__ROOT__';
    if (!lastSortKeyByParent.has(mapKey)) {
      const sibs = await db
        .select({ sortOrder: documents.sortOrder })
        .from(documents)
        .where(
          and(
            eq(documents.workspaceId, workspaceId),
            isNull(documents.deletedAt),
            parentId ? eq(documents.parentId, parentId) : isNull(documents.parentId),
          ),
        )
        .orderBy(asc(documents.sortOrder));
      lastSortKeyByParent.set(mapKey, sibs.length > 0 ? sibs[sibs.length - 1]!.sortOrder : null);
    }
    const nextKey = generateKeyBetween(lastSortKeyByParent.get(mapKey) ?? null, null);
    lastSortKeyByParent.set(mapKey, nextKey);
    return nextKey;
  };

  const now = Date.now();
  const folderDocIds = new Map<string, string>(); // normalized folder path -> docId
  const createdDocs: Array<{ id: string; parentId: string | null; wikiLinks: string[] }> = [];

  const insertImportedDoc = async (params: {
    parentId: string | null;
    title: string;
    icon: string;
    contentMd: string;
    tags: string[];
  }): Promise<string> => {
    const docId = generateId();
    const sortOrder = await getNextSortKey(params.parentId);
    const compiled = compileMarkdown(params.contentMd);
    const byteSize = new TextEncoder().encode(params.contentMd).byteLength;

    let contentStorage: 'd1' | 'r2' = 'd1';
    let storedMd: string | null = params.contentMd;
    let contentR2Key: string | null = null;
    if (byteSize > D1_CONTENT_BYTE_LIMIT) {
      contentStorage = 'r2';
      storedMd = null;
      contentR2Key = `docs/${workspaceId}/${docId}/latest.md`;
      await c.env.BUCKET.put(contentR2Key, params.contentMd, {
        httpMetadata: { contentType: 'text/markdown; charset=utf-8' },
      });
    }

    const syncSeq = await nextSyncSeq(c.env.DB, workspaceId);
    await db.insert(documents).values({
      id: docId,
      workspaceId,
      parentId: params.parentId,
      title: params.title,
      icon: params.icon,
      sortOrder,
      contentStorage,
      contentMd: storedMd,
      contentR2Key,
      excerpt: compiled.excerpt,
      tagsJson: JSON.stringify(params.tags),
      isFavorite: 0,
      isArchived: 0,
      version: 1,
      syncSeq,
      createdBy: userId,
      updatedBy: userId,
      createdAt: now,
      updatedAt: now,
    });

    await upsertDocumentFts(c.env.DB, {
      documentId: docId,
      workspaceId,
      title: params.title,
      plainText: compiled.plainText,
    });

    createdDocs.push({ id: docId, parentId: params.parentId, wikiLinks: compiled.wikiLinks });
    return docId;
  };

  const ensureFolderDoc = async (folderPath: string): Promise<string | null> => {
    if (!folderPath) return baseParentId;
    const key = folderPath.toLowerCase();
    const existingId = folderDocIds.get(key);
    if (existingId) return existingId;

    const parts = folderPath.split('/');
    const parentFolder = parts.slice(0, -1).join('/');
    const parentId = await ensureFolderDoc(parentFolder);
    const folderTitle = parts[parts.length - 1] || '文件夹';
    const createdId = await insertImportedDoc({
      parentId,
      title: folderTitle.slice(0, 200),
      icon: '📁',
      contentMd: '',
      tags: [],
    });
    folderDocIds.set(key, createdId);
    return createdId;
  };

  const decoder = new TextDecoder('utf-8', { fatal: false });
  for (const mdEntry of mdEntries) {
    const rawMd = decoder.decode(mdEntry.data);
    const fm = parseMarkdownFrontmatter(rawMd);
    const rewrittenBody = rewriteImportedMarkdownAssets(
      mdEntry.path,
      fm.body,
      assetByPath,
      assetByBasename,
    );

    const parts = mdEntry.path.split('/');
    const fileName = parts[parts.length - 1] ?? 'note.md';
    const dirParts = parts.slice(0, -1);
    const dirPath = dirParts.join('/');

    if (isIndexMd(mdEntry.path) && dirParts.length > 0) {
      // Folder's `index.md` represents the folder node itself (matches Docat export layout)
      const parentFolderPath = dirParts.slice(0, -1).join('/');
      const parentId = await ensureFolderDoc(parentFolderPath);
      const fallbackName = dirParts[dirParts.length - 1] || fileName;
      const title = deriveDocTitle(fallbackName, fm.title, rewrittenBody);

      const folderKey = dirPath.toLowerCase();
      if (!folderDocIds.has(folderKey)) {
        const docId = await insertImportedDoc({
          parentId,
          title,
          icon: fm.icon ?? '📄',
          contentMd: rewrittenBody,
          tags: fm.tags,
        });
        folderDocIds.set(folderKey, docId);
      } else {
        // Folder placeholder was already created -> attach as child
        await insertImportedDoc({
          parentId: folderDocIds.get(folderKey)!,
          title,
          icon: fm.icon ?? '📄',
          contentMd: rewrittenBody,
          tags: fm.tags,
        });
      }
    } else {
      const parentId = await ensureFolderDoc(dirPath);
      const title = deriveDocTitle(fileName, fm.title, rewrittenBody);
      const docId = await insertImportedDoc({
        parentId,
        title,
        icon: fm.icon ?? '📄',
        contentMd: rewrittenBody,
        tags: fm.tags,
      });
      // If a sibling folder shares the same basename (e.g. `Guide.md` + `Guide/sub.md`), link them
      const potentialFolder = `${dirPath ? `${dirPath}/` : ''}${stripFileExt(fileName)}`.toLowerCase();
      if (!folderDocIds.has(potentialFolder)) {
        folderDocIds.set(potentialFolder, docId);
      }
    }
  }

  // Step 3: Second pass to resolve cross-document `[[wikiLinks]]` into `document_links`
  for (const item of createdDocs) {
    if (item.wikiLinks.length > 0) {
      await syncDocumentLinks(db, workspaceId, item.id, item.wikiLinks);
    }
  }

  const rootDocIds = createdDocs.filter((d) => d.parentId === baseParentId).map((d) => d.id);
  const result: ImportResult = {
    importedDocs: createdDocs.length,
    importedAssets,
    deduplicatedAssets,
    skippedEntries,
    rootDocIds,
  };

  return ok(c, result, 201);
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

  if (parentId) {
    await syncAncestorSubtreePublishes(c.env, workspaceId, [parentId]);
  }

  const ancestorPublish = await findAncestorSubtreePublish(
    db,
    workspaceId,
    { id: docId, parentId, updatedAt: now },
    c.env.PUBLIC_BASE_URL,
  );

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
    ancestorPublish,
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
  const [pub, ancestorPublish] = await Promise.all([
    db.query.publishedDocuments.findFirst({
      where: eq(publishedDocuments.documentId, doc.id),
    }),
    findAncestorSubtreePublish(db, workspaceId, doc, c.env.PUBLIC_BASE_URL),
  ]);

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
    ancestorPublish,
  };

  return ok(c, detail);
});

// 6b. Duplicate document (clones right after original under same parent)
documentRoutes.post('/:id/duplicate', async (c) => {
  const { userId, workspaceId } = getAuth(c);
  const docId = c.req.param('id');
  const db = createDb(c.env.DB);
  const now = Date.now();

  const source = await db.query.documents.findFirst({
    where: and(
      eq(documents.id, docId),
      eq(documents.workspaceId, workspaceId),
      isNull(documents.deletedAt),
    ),
  });
  if (!source) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '原文档不存在');
  }

  const siblings = await db
    .select({ id: documents.id, sortOrder: documents.sortOrder })
    .from(documents)
    .where(
      and(
        eq(documents.workspaceId, workspaceId),
        isNull(documents.deletedAt),
        source.parentId ? eq(documents.parentId, source.parentId) : isNull(documents.parentId),
      ),
    )
    .orderBy(asc(documents.sortOrder));

  const idx = siblings.findIndex((s) => s.id === source.id);
  const nextKey = idx >= 0 && idx + 1 < siblings.length ? siblings[idx + 1]!.sortOrder : null;
  const sortOrder = generateKeyBetween(source.sortOrder, nextKey);

  const newId = generateId();
  const newTitle = `${source.title} (副本)`.slice(0, 200);
  const contentMd = await loadDocumentContentMd(c.env, source);
  const compiled = compileMarkdown(contentMd);
  const byteSize = new TextEncoder().encode(contentMd).byteLength;

  let contentStorage: 'd1' | 'r2' = 'd1';
  let storedMd: string | null = contentMd;
  let contentR2Key: string | null = null;
  if (byteSize > D1_CONTENT_BYTE_LIMIT) {
    contentStorage = 'r2';
    storedMd = null;
    contentR2Key = `docs/${workspaceId}/${newId}/latest.md`;
    await c.env.BUCKET.put(contentR2Key, contentMd, {
      httpMetadata: { contentType: 'text/markdown; charset=utf-8' },
    });
  }

  const syncSeq = await nextSyncSeq(c.env.DB, workspaceId);
  await db.insert(documents).values({
    id: newId,
    workspaceId,
    parentId: source.parentId,
    title: newTitle,
    icon: source.icon,
    coverAssetId: source.coverAssetId,
    sortOrder,
    contentStorage,
    contentMd: storedMd,
    contentR2Key,
    excerpt: compiled.excerpt,
    tagsJson: source.tagsJson,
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
      documentId: newId,
      workspaceId,
      title: newTitle,
      plainText: compiled.plainText,
    }),
    syncDocumentLinks(db, workspaceId, newId, compiled.wikiLinks),
  ]);

  if (source.parentId) {
    await syncAncestorSubtreePublishes(c.env, workspaceId, [source.parentId]);
  }

  const ancestorPublish = await findAncestorSubtreePublish(
    db,
    workspaceId,
    { id: newId, parentId: source.parentId, updatedAt: now },
    c.env.PUBLIC_BASE_URL,
  );

  const detail: DocumentDetail = {
    id: newId,
    workspaceId,
    parentId: source.parentId,
    title: newTitle,
    icon: source.icon,
    coverAssetId: source.coverAssetId,
    sortOrder,
    contentMd,
    excerpt: compiled.excerpt,
    tags: JSON.parse(source.tagsJson || '[]') as string[],
    isFavorite: false,
    isArchived: false,
    version: 1,
    syncSeq,
    createdAt: now,
    updatedAt: now,
    publish: null,
    ancestorPublish,
  };

  return ok(c, detail, 201);
});

// 6c. Toggle a specific Markdown task-list checkbox line inside a document
documentRoutes.post('/:id/toggle-todo', async (c) => {
  const { userId, workspaceId } = getAuth(c);
  const docId = c.req.param('id');
  const input = await parseJsonBody(c, toggleTodoSchema);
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

  const rawMd = await loadDocumentContentMd(c.env, existing);
  const eol = rawMd.includes('\r\n') ? '\r\n' : '\n';
  const lines = rawMd.split(/\r?\n/);
  const targetLine = lines[input.lineIndex];
  if (targetLine === undefined) {
    throw new AppError(400, ErrorCodes.BAD_REQUEST, '待办行号超出文档范围');
  }
  const match = /^(\s*[-*+]\s+\[)([ xX])(\]\s+.*)$/.exec(targetLine);
  if (!match) {
    throw new AppError(400, ErrorCodes.BAD_REQUEST, '目标行不是有效的待办事项');
  }

  lines[input.lineIndex] = `${match[1]}${input.checked ? 'x' : ' '}${match[3]}`;
  const updatedMd = lines.join(eol);
  const compiled = compileMarkdown(updatedMd);
  const byteSize = new TextEncoder().encode(updatedMd).byteLength;

  let contentStorage: 'd1' | 'r2' = 'd1';
  let storedMd: string | null = updatedMd;
  let contentR2Key: string | null = null;
  if (byteSize > D1_CONTENT_BYTE_LIMIT) {
    contentStorage = 'r2';
    storedMd = null;
    contentR2Key = `docs/${workspaceId}/${docId}/latest.md`;
    await c.env.BUCKET.put(contentR2Key, updatedMd, {
      httpMetadata: { contentType: 'text/markdown; charset=utf-8' },
    });
  }

  const syncSeq = await nextSyncSeq(c.env.DB, workspaceId);
  const nextVersion = existing.version + 1;

  await db
    .update(documents)
    .set({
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

  await upsertDocumentFts(c.env.DB, {
    documentId: docId,
    workspaceId,
    title: existing.title,
    plainText: compiled.plainText,
  });

  const updated = (await db.query.documents.findFirst({ where: eq(documents.id, docId) }))!;
  const pub = await db.query.publishedDocuments.findFirst({
    where: eq(publishedDocuments.documentId, docId),
  });
  if (pub && pub.autoPublish) {
    await syncPublishedSnapshot(c.env, updated, pub);
  }
  if (updated.parentId) {
    await syncAncestorSubtreePublishes(c.env, workspaceId, [updated.parentId]);
  }

  return ok(c, {
    toggled: true,
    docId,
    lineIndex: input.lineIndex,
    checked: input.checked,
    version: nextVersion,
    updatedAt: now,
  });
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
  if (updated.parentId) {
    await syncAncestorSubtreePublishes(c.env, workspaceId, [updated.parentId]);
  }
  const ancestorPublish = await findAncestorSubtreePublish(
    db,
    workspaceId,
    updated,
    c.env.PUBLIC_BASE_URL,
  );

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
    ancestorPublish,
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

  const isConflict = existing.version !== input.version;
  if (isConflict && !input.forceOverwrite) {
    throw new AppError(409, ErrorCodes.DOC_VERSION_CONFLICT, '文档已在其他端更新，请先刷新', {
      serverVersion: existing.version,
      clientVersion: input.version,
      serverUpdatedAt: existing.updatedAt,
    });
  }

  const prevContent = await loadDocumentContentMd(c.env, existing);
  const nextTitle = input.title ?? existing.title;
  const currentContent = input.contentMd !== undefined ? input.contentMd : prevContent;

  // When forcing overwrite over a newer server version, preserve the overwritten server version
  // as a `'conflict'` revision snapshot in R2 so zero work is ever lost.
  if (isConflict && input.forceOverwrite) {
    await captureRevision(c.env, db, {
      workspaceId,
      documentId: docId,
      version: existing.version,
      title: existing.title,
      contentMd: prevContent,
      reason: 'conflict',
      userId,
    });
  }

  // Time-window auto-revision snapshot (opt-in via user settings, default OFF)
  if (!isConflict && input.contentMd !== undefined && input.contentMd !== prevContent && prevContent.trim().length > 0) {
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

  const expectedVersion = input.forceOverwrite ? existing.version : input.version;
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
      expectedVersion,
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
  if (updated.parentId) {
    await syncAncestorSubtreePublishes(c.env, workspaceId, [updated.parentId]);
  }
  const ancestorPublish = await findAncestorSubtreePublish(
    db,
    workspaceId,
    updated,
    c.env.PUBLIC_BASE_URL,
  );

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
    ancestorPublish,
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

  await syncAncestorSubtreePublishes(c.env, workspaceId, [target.parentId, newParentId]);

  return ok(c, {
    id: docId,
    parentId: newParentId,
    sortOrder,
    version: target.version + 1,
    syncSeq,
  });
});

// 11. Soft delete (cascades to descendants so children never become sidebar ghosts) or permanently delete document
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

  if (permanent) {
    await permanentlyDeleteDocuments(c.env, [
      { id: existing.id, contentR2Key: existing.contentR2Key },
    ]);
    return ok(c, { deleted: true, permanent: true, affectedCount: 1 });
  }

  // BFS-collect target document + all active descendants so the entire subtree moves to trash cleanly
  const activeDocs = await db
    .select({ id: documents.id, parentId: documents.parentId, version: documents.version })
    .from(documents)
    .where(and(eq(documents.workspaceId, workspaceId), isNull(documents.deletedAt)));

  const childrenByParent = new Map<string, Array<{ id: string; version: number }>>();
  for (const d of activeDocs) {
    if (!d.parentId) continue;
    const arr = childrenByParent.get(d.parentId) ?? [];
    arr.push({ id: d.id, version: d.version });
    childrenByParent.set(d.parentId, arr);
  }

  const toSoftDelete: Array<{ id: string; version: number }> = [
    { id: existing.id, version: existing.version },
  ];
  const seen = new Set<string>([existing.id]);
  for (let i = 0; i < toSoftDelete.length; i++) {
    const curr = toSoftDelete[i]!;
    for (const child of childrenByParent.get(curr.id) ?? []) {
      if (!seen.has(child.id)) {
        seen.add(child.id);
        toSoftDelete.push(child);
      }
    }
  }

  for (const item of toSoftDelete) {
    await unpublishDocumentByDocId(c.env, item.id);
    const syncSeq = await nextSyncSeq(c.env.DB, workspaceId);
    await db
      .update(documents)
      .set({
        deletedAt: now,
        version: item.version + 1,
        syncSeq,
        updatedBy: userId,
        updatedAt: now,
      })
      .where(eq(documents.id, item.id));
    await deleteDocumentFts(c.env.DB, item.id);
  }

  if (existing.parentId) {
    await syncAncestorSubtreePublishes(c.env, workspaceId, [existing.parentId]);
  }

  return ok(c, { deleted: true, permanent: false, affectedCount: toSoftDelete.length });
});

// 12. Restore document from trash (promotes to root if parent is still deleted; restores co-deleted subtree)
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

  // If parent no longer exists or is still in trash, promote restored doc to root so it's visible in Sidebar
  let restoredParentId: string | null = existing.parentId;
  if (restoredParentId) {
    const liveParent = await db.query.documents.findFirst({
      where: and(
        eq(documents.id, restoredParentId),
        eq(documents.workspaceId, workspaceId),
        isNull(documents.deletedAt),
      ),
      columns: { id: true },
    });
    if (!liveParent) {
      restoredParentId = null;
    }
  }

  // Also restore descendants that were cascade-deleted at the same timestamp
  const trashedDocs = await db
    .select()
    .from(documents)
    .where(and(eq(documents.workspaceId, workspaceId), isNotNull(documents.deletedAt)));

  const childrenByParent = new Map<string, Array<typeof documents.$inferSelect>>();
  for (const d of trashedDocs) {
    if (!d.parentId || d.deletedAt !== existing.deletedAt) continue;
    const arr = childrenByParent.get(d.parentId) ?? [];
    arr.push(d);
    childrenByParent.set(d.parentId, arr);
  }

  const toRestore: Array<typeof documents.$inferSelect> = [existing];
  const seen = new Set<string>([existing.id]);
  for (let i = 0; i < toRestore.length; i++) {
    const curr = toRestore[i]!;
    for (const child of childrenByParent.get(curr.id) ?? []) {
      if (!seen.has(child.id)) {
        seen.add(child.id);
        toRestore.push(child);
      }
    }
  }

  const restoredPayloads: Array<{ doc: typeof documents.$inferSelect; wikiLinks: string[] }> = [];
  for (const item of toRestore) {
    const syncSeq = await nextSyncSeq(c.env.DB, workspaceId);
    await db
      .update(documents)
      .set({
        parentId: item.id === existing.id ? restoredParentId : item.parentId,
        deletedAt: null,
        version: item.version + 1,
        syncSeq,
        updatedBy: userId,
        updatedAt: now,
      })
      .where(eq(documents.id, item.id));

    const md = await loadDocumentContentMd(c.env, item);
    const compiled = compileMarkdown(md);
    await upsertDocumentFts(c.env.DB, {
      documentId: item.id,
      workspaceId,
      title: item.title,
      plainText: compiled.plainText,
    });
    restoredPayloads.push({ doc: item, wikiLinks: compiled.wikiLinks });
  }

  for (const entry of restoredPayloads) {
    if (entry.wikiLinks.length > 0) {
      await syncDocumentLinks(db, workspaceId, entry.doc.id, entry.wikiLinks);
    }
  }

  if (restoredParentId) {
    await syncAncestorSubtreePublishes(c.env, workspaceId, [restoredParentId]);
  }

  return ok(c, { restored: true, id: docId, restoredCount: toRestore.length });
});
