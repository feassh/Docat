import { assets, createDb } from '@docat/db';
import { ErrorCodes, generateId } from '@docat/shared';
import { and, eq, isNull } from 'drizzle-orm';
import { Hono } from 'hono';
import type { AppEnv } from '../env.js';
import { sha256Hex } from '../lib/crypto.js';
import { AppError, ok } from '../lib/response.js';
import { getAuth, requireAuth } from '../middleware/auth.js';

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB

const ALLOWED_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/avif',
  'application/pdf',
  'text/plain',
  'text/markdown',
]);

function sanitizeFilename(name: string): string {
  return (
    name
      .replace(/[/\\?%*:|"<>]/g, '_')
      .replace(/\s+/g, '_')
      .slice(0, 120) || 'file'
  );
}

export const assetRoutes = new Hono<AppEnv>();
assetRoutes.use('*', requireAuth);

// Upload image / attachment to private R2 bucket
assetRoutes.post('/upload', async (c) => {
  const { userId, workspaceId } = getAuth(c);
  const formData = await c.req.formData();
  const fileEntry = formData.get('file');

  if (!fileEntry || typeof fileEntry === 'string') {
    throw new AppError(400, ErrorCodes.BAD_REQUEST, '请通过 multipart/form-data 的 file 字段上传文件');
  }

  const file = fileEntry as File;
  if (file.size <= 0) {
    throw new AppError(400, ErrorCodes.BAD_REQUEST, '上传文件不能为空');
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new AppError(400, ErrorCodes.BAD_REQUEST, '单个文件大小不能超过 10 MB');
  }

  const mimeType = file.type || 'application/octet-stream';
  if (!ALLOWED_MIME_TYPES.has(mimeType)) {
    throw new AppError(
      400,
      ErrorCodes.BAD_REQUEST,
      `暂不支持的文件类型: ${mimeType}（支持 PNG/JPEG/WebP/GIF/AVIF/PDF/TXT/MD）`,
    );
  }

  const buffer = await file.arrayBuffer();
  const digest = await sha256Hex(buffer);
  const db = createDb(c.env.DB);

  // Deduplicate identical files within the same workspace
  const existing = await db.query.assets.findFirst({
    where: and(
      eq(assets.workspaceId, workspaceId),
      eq(assets.sha256, digest),
      isNull(assets.deletedAt),
    ),
  });

  if (existing) {
    return ok(c, {
      id: existing.id,
      filename: existing.filename,
      mimeType: existing.mimeType,
      sizeBytes: existing.sizeBytes,
      url: `/api/v1/assets/${existing.id}`,
      assetUri: `docat-asset://${existing.id}`,
      deduplicated: true,
    });
  }

  const assetId = generateId();
  const safeName = sanitizeFilename(file.name);
  const r2Key = `assets/${workspaceId}/${assetId}/${safeName}`;
  const now = Date.now();

  await c.env.BUCKET.put(r2Key, buffer, {
    httpMetadata: {
      contentType: mimeType,
    },
    customMetadata: {
      workspaceId,
      uploaderId: userId,
      sha256: digest,
    },
  });

  await db.insert(assets).values({
    id: assetId,
    workspaceId,
    uploaderId: userId,
    r2Key,
    filename: safeName,
    mimeType,
    sizeBytes: file.size,
    sha256: digest,
    createdAt: now,
  });

  return ok(
    c,
    {
      id: assetId,
      filename: safeName,
      mimeType,
      sizeBytes: file.size,
      url: `/api/v1/assets/${assetId}`,
      assetUri: `docat-asset://${assetId}`,
      deduplicated: false,
    },
    201,
  );
});

// Stream private asset for authenticated workspace owner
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
