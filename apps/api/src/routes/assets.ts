import { assets, createDb } from '@docat/db';
import {
  ErrorCodes,
  generateId,
  type AssetListItem,
  type AssetStorageSummary,
} from '@docat/shared';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { Hono } from 'hono';
import type { AppEnv, Env } from '../env.js';
import { cleanupOrphanAssets, computeWorkspaceAssetRefCounts } from '../jobs/gc.js';
import { sha256Hex } from '../lib/crypto.js';
import { AppError, ok } from '../lib/response.js';
import { getAuth, requireAuth } from '../middleware/auth.js';

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB

export const ALLOWED_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/avif',
  'application/pdf',
  'text/plain',
  'text/markdown',
]);

export function sanitizeFilename(name: string): string {
  return (
    name
      .replace(/[/\\?%*:|"<>]/g, '_')
      .replace(/\s+/g, '_')
      .slice(0, 120) || 'file'
  );
}

export interface UploadedAssetResult {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  url: string;
  assetUri: string;
  deduplicated: boolean;
}

/**
 * Shared R2 upload + SHA-256 workspace deduplication helper (used by both /assets/upload and ZIP import).
 */
export async function uploadAssetBytes(
  env: Env,
  params: {
    userId: string;
    workspaceId: string;
    filename: string;
    mimeType: string;
    bytes: ArrayBuffer | Uint8Array;
  },
): Promise<UploadedAssetResult> {
  let buf: ArrayBuffer;
  if (params.bytes instanceof Uint8Array) {
    const copy = new Uint8Array(new ArrayBuffer(params.bytes.byteLength));
    copy.set(params.bytes);
    buf = copy.buffer;
  } else {
    buf = params.bytes;
  }

  if (buf.byteLength <= 0) {
    throw new AppError(400, ErrorCodes.BAD_REQUEST, '上传文件不能为空');
  }
  if (buf.byteLength > MAX_UPLOAD_BYTES) {
    throw new AppError(400, ErrorCodes.BAD_REQUEST, '单个文件大小不能超过 10 MB');
  }
  if (!ALLOWED_MIME_TYPES.has(params.mimeType)) {
    throw new AppError(
      400,
      ErrorCodes.BAD_REQUEST,
      `暂不支持的文件类型: ${params.mimeType}（支持 PNG/JPEG/WebP/GIF/AVIF/PDF/TXT/MD）`,
    );
  }

  const digest = await sha256Hex(buf);
  const db = createDb(env.DB);

  const existing = await db.query.assets.findFirst({
    where: and(
      eq(assets.workspaceId, params.workspaceId),
      eq(assets.sha256, digest),
      isNull(assets.deletedAt),
    ),
  });

  if (existing) {
    return {
      id: existing.id,
      filename: existing.filename,
      mimeType: existing.mimeType,
      sizeBytes: existing.sizeBytes,
      url: `/api/v1/assets/${existing.id}`,
      assetUri: `docat-asset://${existing.id}`,
      deduplicated: true,
    };
  }

  const assetId = generateId();
  const safeName = sanitizeFilename(params.filename);
  const r2Key = `assets/${params.workspaceId}/${assetId}/${safeName}`;
  const now = Date.now();

  await env.BUCKET.put(r2Key, buf, {
    httpMetadata: {
      contentType: params.mimeType,
    },
    customMetadata: {
      workspaceId: params.workspaceId,
      uploaderId: params.userId,
      sha256: digest,
    },
  });

  await db.insert(assets).values({
    id: assetId,
    workspaceId: params.workspaceId,
    uploaderId: params.userId,
    r2Key,
    filename: safeName,
    mimeType: params.mimeType,
    sizeBytes: buf.byteLength,
    sha256: digest,
    createdAt: now,
  });

  return {
    id: assetId,
    filename: safeName,
    mimeType: params.mimeType,
    sizeBytes: buf.byteLength,
    url: `/api/v1/assets/${assetId}`,
    assetUri: `docat-asset://${assetId}`,
    deduplicated: false,
  };
}

export const assetRoutes = new Hono<AppEnv>();
assetRoutes.use('*', requireAuth);

// 1. List workspace assets with reference counts & R2 storage summary
assetRoutes.get('/', async (c) => {
  const { workspaceId } = getAuth(c);
  const db = createDb(c.env.DB);

  const [rows, refCounts] = await Promise.all([
    db
      .select()
      .from(assets)
      .where(and(eq(assets.workspaceId, workspaceId), isNull(assets.deletedAt)))
      .orderBy(desc(assets.createdAt))
      .limit(500),
    computeWorkspaceAssetRefCounts(c.env, workspaceId),
  ]);

  let totalBytes = 0;
  let orphanCount = 0;
  let orphanBytes = 0;

  const items: AssetListItem[] = rows.map((r) => {
    const refCount = refCounts.get(r.id.toLowerCase()) ?? 0;
    const isReferenced = refCount > 0;
    totalBytes += r.sizeBytes;
    if (!isReferenced) {
      orphanCount++;
      orphanBytes += r.sizeBytes;
    }
    return {
      id: r.id,
      filename: r.filename,
      mimeType: r.mimeType,
      sizeBytes: r.sizeBytes,
      url: `/api/v1/assets/${r.id}`,
      createdAt: r.createdAt,
      isReferenced,
      refCount,
    };
  });

  const summary: AssetStorageSummary = {
    totalCount: items.length,
    totalBytes,
    orphanCount,
    orphanBytes,
  };

  return ok(c, { items, summary });
});

// 2. Upload image / attachment to private R2 bucket
assetRoutes.post('/upload', async (c) => {
  const { userId, workspaceId } = getAuth(c);
  const formData = await c.req.formData();
  const fileEntry = formData.get('file');

  if (!fileEntry || typeof fileEntry === 'string') {
    throw new AppError(400, ErrorCodes.BAD_REQUEST, '请通过 multipart/form-data 的 file 字段上传文件');
  }

  const file = fileEntry as File;
  const mimeType = file.type || 'application/octet-stream';
  const buffer = await file.arrayBuffer();
  const result = await uploadAssetBytes(c.env, {
    userId,
    workspaceId,
    filename: file.name,
    mimeType,
    bytes: buffer,
  });

  return ok(c, result, result.deduplicated ? 200 : 201);
});

// 3. Immediately clean up all unreferenced (orphan) assets in the current workspace
assetRoutes.post('/cleanup-orphans', async (c) => {
  const { workspaceId } = getAuth(c);
  const result = await cleanupOrphanAssets(c.env, { workspaceId, minAgeMs: 0 });
  return ok(c, result);
});

// 4. Delete a single asset (blocks deletion if still referenced unless `?force=true`)
assetRoutes.delete('/:id', async (c) => {
  const { workspaceId } = getAuth(c);
  const assetId = c.req.param('id');
  const force = c.req.query('force') === 'true';
  const db = createDb(c.env.DB);

  const record = await db.query.assets.findFirst({
    where: and(
      eq(assets.id, assetId),
      eq(assets.workspaceId, workspaceId),
      isNull(assets.deletedAt),
    ),
  });
  if (!record) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '资源不存在');
  }

  if (!force) {
    const refCounts = await computeWorkspaceAssetRefCounts(c.env, workspaceId);
    const refCount = refCounts.get(assetId.toLowerCase()) ?? 0;
    if (refCount > 0) {
      throw new AppError(
        409,
        ErrorCodes.CONFLICT,
        `该附件仍被 ${refCount} 处文档或公开快照引用，请先移除引用或确认强制删除`,
        { refCount },
      );
    }
  }

  await c.env.BUCKET.delete(record.r2Key);
  await db.delete(assets).where(eq(assets.id, assetId));

  return ok(c, { deleted: true, id: assetId, freedBytes: record.sizeBytes });
});

// 5. Stream private asset for authenticated workspace owner
assetRoutes.get('/:id', async (c) => {
  const { workspaceId } = getAuth(c);
  const assetId = c.req.param('id');
  const db = createDb(c.env.DB);

  const record = await db.query.assets.findFirst({
    where: and(
      eq(assets.id, assetId),
      eq(assets.workspaceId, workspaceId),
      isNull(assets.deletedAt),
    ),
  });
  if (!record) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '资源不存在');
  }

  const object = await c.env.BUCKET.get(record.r2Key);
  if (!object) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '存储对象不存在');
  }

  const headers = new Headers();
  headers.set('Content-Type', record.mimeType);
  headers.set('Cache-Control', 'private, max-age=3600');
  headers.set('X-Content-Type-Options', 'nosniff');
  if (object.httpEtag) headers.set('ETag', object.httpEtag);

  return new Response(object.body, { status: 200, headers });
});
