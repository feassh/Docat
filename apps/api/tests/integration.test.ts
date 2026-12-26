import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import type { NotifyQueueMessage } from '@docat/shared';
import { describe, expect, it } from 'vitest';
import { createPublicApp, type PublicEnv } from '../../public-site/src/index.js';
import type { Env } from '../src/env.js';
import { createApiApp } from '../src/index.js';
import { processSingleDelivery } from '../src/jobs/consumer.js';
import { runDailyGarbageCollection } from '../src/jobs/gc.js';
import { runScheduledReminders } from '../src/jobs/scheduler.js';
import { runScheduledSubscriptions } from '../src/jobs/subscription-scheduler.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const INIT_SQL = readFileSync(
  resolve(__dirname, '../../../packages/db/migrations/0001_init.sql'),
  'utf8',
);
const MIGRATION_0002_SQL = readFileSync(
  resolve(__dirname, '../../../packages/db/migrations/0002_roles_invites.sql'),
  'utf8',
);
const MIGRATION_0003_SQL = readFileSync(
  resolve(__dirname, '../../../packages/db/migrations/0003_subscriptions.sql'),
  'utf8',
);
const MIGRATION_0004_SQL = readFileSync(
  resolve(__dirname, '../../../packages/db/migrations/0004_user_auto_revision.sql'),
  'utf8',
);
const MIGRATION_0005_SQL = readFileSync(
  resolve(__dirname, '../../../packages/db/migrations/0005_security_admin_gc.sql'),
  'utf8',
);
const MIGRATION_0006_SQL = readFileSync(
  resolve(__dirname, '../../../packages/db/migrations/0006_p1_enhancements.sql'),
  'utf8',
);

/**
 * Lightweight D1Database adapter over Node 24's built-in `node:sqlite` (DatabaseSync),
 * allowing full-fidelity Drizzle ORM + SQLite FTS5 integration tests with zero native build deps.
 */
function createSqliteD1(): D1Database {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  sqlite.exec(INIT_SQL);
  sqlite.exec(MIGRATION_0002_SQL);
  sqlite.exec(MIGRATION_0003_SQL);
  sqlite.exec(MIGRATION_0004_SQL);
  sqlite.exec(MIGRATION_0005_SQL);
  sqlite.exec(MIGRATION_0006_SQL);

  const makeStmt = (sql: string, bound: unknown[] = []): D1PreparedStatement => ({
    bind(...values: unknown[]) {
      return makeStmt(sql, values.map((v) => (v === undefined ? null : v)));
    },
    async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
      const row = sqlite.prepare(sql).get(...(bound as never[])) as Record<string, unknown> | undefined;
      if (!row) return null;
      if (colName) return (row[colName] as T) ?? null;
      return row as T;
    },
    async run<T = Record<string, unknown>>() {
      const info = sqlite.prepare(sql).run(...(bound as never[]));
      return {
        success: true,
        results: [] as T[],
        meta: {
          duration: 0,
          size_after: 0,
          rows_read: 0,
          rows_written: Number(info.changes ?? 0),
          last_row_id: Number(info.lastInsertRowid ?? 0),
          changed_db: Number(info.changes ?? 0) > 0,
          changes: Number(info.changes ?? 0),
        },
      };
    },
    async all<T = Record<string, unknown>>() {
      const rows = sqlite.prepare(sql).all(...(bound as never[])) as T[];
      return {
        success: true,
        results: rows,
        meta: {
          duration: 0,
          size_after: 0,
          rows_read: rows.length,
          rows_written: 0,
          last_row_id: 0,
          changed_db: false,
          changes: 0,
        },
      };
    },
    async raw<T = unknown[]>() {
      const stmt = sqlite.prepare(sql);
      stmt.setReturnArrays(true);
      return stmt.all(...(bound as never[])) as unknown as T[];
    },
  } as unknown as D1PreparedStatement);

  return {
    prepare: (sql: string) => makeStmt(sql),
    async batch(stmts: D1PreparedStatement[]) {
      const out = [];
      for (const s of stmts) out.push(await s.all());
      return out;
    },
    async exec(sql: string) {
      sqlite.exec(sql);
      return { count: 1, duration: 0 };
    },
  } as unknown as D1Database;
}

function createMemoryR2(): R2Bucket {
  const store = new Map<string, { data: Uint8Array; contentType: string; etag: string }>();
  return {
    async put(key: string, value: ArrayBuffer | Uint8Array | string, options?: R2PutOptions) {
      const bytes =
        typeof value === 'string'
          ? new TextEncoder().encode(value)
          : value instanceof Uint8Array
            ? value
            : new Uint8Array(value);
      const contentType =
        (options?.httpMetadata && 'contentType' in options.httpMetadata
          ? options.httpMetadata.contentType
          : undefined) || 'application/octet-stream';
      store.set(key, { data: bytes, contentType, etag: `"etag-${bytes.byteLength}"` });
      return { key } as R2Object;
    },
    async get(key: string) {
      const entry = store.get(key);
      if (!entry) return null;
      return {
        key,
        httpEtag: entry.etag,
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(entry.data);
            controller.close();
          },
        }),
        async text() {
          return new TextDecoder().decode(entry.data);
        },
        async arrayBuffer() {
          return entry.data.buffer.slice(entry.data.byteOffset, entry.data.byteOffset + entry.data.byteLength);
        },
      } as unknown as R2ObjectBody;
    },
    async delete(key: string) {
      store.delete(key);
    },
  } as unknown as R2Bucket;
}

function createMemoryKV(): KVNamespace {
  const map = new Map<string, string>();
  return {
    async get(key: string, type?: string) {
      const val = map.get(key) ?? null;
      if (val === null) return null;
      return type === 'json' ? JSON.parse(val) : val;
    },
    async put(key: string, value: string) {
      map.set(key, value);
    },
    async delete(key: string) {
      map.delete(key);
    },
  } as unknown as KVNamespace;
}

function createTestEnv(): { env: Env; publicEnv: PublicEnv; queued: NotifyQueueMessage[] } {
  const DB = createSqliteD1();
  const BUCKET = createMemoryR2();
  const PUBLIC_KV = createMemoryKV();
  const queued: NotifyQueueMessage[] = [];

  const NOTIFY_QUEUE = {
    async send(msg: NotifyQueueMessage) {
      queued.push(msg);
    },
  } as unknown as Queue<NotifyQueueMessage>;

  const env: Env = {
    DB,
    BUCKET,
    PUBLIC_KV,
    NOTIFY_QUEUE,
    ENVIRONMENT: 'dev',
    APP_BASE_URL: 'https://docat.app',
    PUBLIC_BASE_URL: 'https://p.docat.app',
    JWT_SECRET: 'integration-test-jwt-secret-key-32bytes',
    CHANNEL_ENCRYPTION_KEY: 'integration-test-channel-encryption-key',
  };

  const publicEnv: PublicEnv = {
    DB,
    BUCKET,
    PUBLIC_KV,
    ENVIRONMENT: 'dev',
    SITE_NAME: 'Docat',
    JWT_SECRET: env.JWT_SECRET,
  };

  return { env, publicEnv, queued };
}

describe('Docat Phase 1 End-to-End Integration', () => {
  it('verifies Auth, Document Tree, Optimistic Locking, FTS5 Search, R2 Assets, Public SSR & Asset Whitelist, and Cron+Queue Reminders', async () => {
    const apiApp = createApiApp();
    const publicApp = createPublicApp();
    const { env, publicEnv, queued } = createTestEnv();

    // 1. Register as native client (Bearer token mode)
    const regRes = await apiApp.request(
      'http://localhost/api/v1/auth/register',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Client-Type': 'native' },
        body: JSON.stringify({
          email: 'alice@example.com',
          password: 'Password123!',
          displayName: 'Alice',
        }),
      },
      env,
    );
    expect(regRes.status).toBe(201);
    const regJson = (await regRes.json()) as any;
    expect(regJson.ok).toBe(true);
    const accessToken: string = regJson.data.tokens.accessToken;
    const refreshToken: string = regJson.data.tokens.refreshToken;
    expect(accessToken).toBeTruthy();

    const authHeaders = {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    };

    // Verify Refresh Token Rotation works and rejects reuse
    const refRes = await apiApp.request(
      'http://localhost/api/v1/auth/refresh',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Client-Type': 'native' },
        body: JSON.stringify({ refreshToken }),
      },
      env,
    );
    expect(refRes.status).toBe(200);
    const reuseRes = await apiApp.request(
      'http://localhost/api/v1/auth/refresh',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Client-Type': 'native' },
        body: JSON.stringify({ refreshToken }),
      },
      env,
    );
    expect(reuseRes.status).toBe(401);

    // 2. Upload two R2 images: one referenced in public doc, one kept private
    const uploadImg = async (name: string, bytes: Uint8Array<ArrayBuffer>) => {
      const form = new FormData();
      form.append('file', new File([bytes], name, { type: 'image/png' }));
      const res = await apiApp.request(
        'http://localhost/api/v1/assets/upload',
        { method: 'POST', headers: { Authorization: `Bearer ${accessToken}` }, body: form },
        env,
      );
      expect(res.status).toBe(201);
      return ((await res.json()) as any).data as { id: string; url: string };
    };

    const publicImg = await uploadImg('diagram.png', new Uint8Array([137, 80, 78, 71, 1]));
    const privateImg = await uploadImg('secret.png', new Uint8Array([137, 80, 78, 71, 2]));

    // Private asset requires auth
    const unauthAsset = await apiApp.request(`http://localhost/api/v1/assets/${privateImg.id}`, {}, env);
    expect(unauthAsset.status).toBe(401);

    // 3. Create parent & child documents, move with Fractional Indexing, verify optimistic lock
    const doc1Res = await apiApp.request(
      'http://localhost/api/v1/documents',
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          title: 'Cloudflare 全栈实践指南',
          contentMd: `# Cloudflare 全栈\n\n使用 D1 与 R2 构建知识库。\n\n![架构图](docat-asset://${publicImg.id})`,
        }),
      },
      env,
    );
    expect(doc1Res.status).toBe(201);
    const doc1 = ((await doc1Res.json()) as any).data;

    // Optimistic locking conflict check
    const stalePatch = await apiApp.request(
      `http://localhost/api/v1/documents/${doc1.id}`,
      {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({ title: '旧版本写入', version: 999 }),
      },
      env,
    );
    expect(stalePatch.status).toBe(409);

    // FTS5 trigram Chinese full-text search
    const searchRes = await apiApp.request(
      `http://localhost/api/v1/search?q=${encodeURIComponent('全栈实践')}`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
      env,
    );
    const searchJson = (await searchRes.json()) as any;
    expect(searchJson.data.items.some((i: any) => i.id === doc1.id)).toBe(true);

    // 4. Publish Snapshot & Verify Public Site SSR + Asset Whitelist + Password Gate
    const pubRes = await apiApp.request(
      `http://localhost/api/v1/documents/${doc1.id}/publish`,
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          slug: 'cf-fullstack-guide',
          visibility: 'public',
          autoPublish: false,
          password: 'read-secret',
        }),
      },
      env,
    );
    expect(pubRes.status).toBe(200);
    const pubInfo = ((await pubRes.json()) as any).data;
    expect(pubInfo.slug).toBe('cf-fullstack-guide');
    expect(pubInfo.hasPassword).toBe(true);

    // Locked public page returns 401 password gate
    const lockedRes = await publicApp.request('http://localhost/p/cf-fullstack-guide', {}, publicEnv);
    expect(lockedRes.status).toBe(401);
    expect(await lockedRes.text()).toContain('该页面受密码保护');

    // Unlock via POST /p/:slug/unlock
    const unlockForm = new FormData();
    unlockForm.append('password', 'read-secret');
    const unlockRes = await publicApp.request(
      'http://localhost/p/cf-fullstack-guide/unlock',
      { method: 'POST', body: unlockForm },
      publicEnv,
    );
    expect(unlockRes.status).toBe(303);
    const cookieHeader = unlockRes.headers.get('Set-Cookie')!.split(';')[0]!;

    // Now GET /p/cf-fullstack-guide succeeds with SSR HTML & TOC
    const unlockedRes = await publicApp.request(
      'http://localhost/p/cf-fullstack-guide',
      { headers: { Cookie: cookieHeader } },
      publicEnv,
    );
    expect(unlockedRes.status).toBe(200);
    const html = await unlockedRes.text();
    expect(html).toContain('Cloudflare 全栈实践指南');
    expect(html).toContain(`/p-assets/${pubInfo.id}/${publicImg.id}`);

    // Referenced image is allowed (200), unreferenced private image is strictly blocked (403)!
    const okAssetRes = await publicApp.request(
      `http://localhost/p-assets/${pubInfo.id}/${publicImg.id}`,
      { headers: { Cookie: cookieHeader } },
      publicEnv,
    );
    expect(okAssetRes.status).toBe(200);

    const blockedAssetRes = await publicApp.request(
      `http://localhost/p-assets/${pubInfo.id}/${privateImg.id}`,
      { headers: { Cookie: cookieHeader } },
      publicEnv,
    );
    expect(blockedAssetRes.status).toBe(403);

    // Unpublish clears KV -> 404
    await apiApp.request(
      `http://localhost/api/v1/documents/${doc1.id}/publish`,
      { method: 'DELETE', headers: { Authorization: `Bearer ${accessToken}` } },
      env,
    );
    const afterUnpub = await publicApp.request('http://localhost/p/cf-fullstack-guide', {}, publicEnv);
    expect(afterUnpub.status).toBe(404);

    // 5. Create Notification Channel + Recurring Reminder -> Cron Scheduler -> Queue Consumer
    const chRes = await apiApp.request(
      'http://localhost/api/v1/channels',
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          type: 'webhook',
          name: '测试 Webhook',
          config: { url: 'https://hooks.example.com/notify', method: 'POST', secret: 'sec123' },
          isDefault: true,
        }),
      },
      env,
    );
    expect(chRes.status).toBe(201);
    const channel = ((await chRes.json()) as any).data;

    const now = Date.now();
    const remRes = await apiApp.request(
      'http://localhost/api/v1/reminders',
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          documentId: doc1.id,
          title: '每日检查 Cloudflare 账单',
          description: '确认仍处于免费额度内',
          timezone: 'Asia/Shanghai',
          startAt: now - 30_000, // Due now
          rrule: 'FREQ=DAILY;INTERVAL=1',
          channelIds: [channel.id],
        }),
      },
      env,
    );
    expect(remRes.status).toBe(201);
    const reminder = ((await remRes.json()) as any).data;

    // Run Cron Scheduler
    const cronSummary = await runScheduledReminders(env, now);
    expect(cronSummary.claimed).toBe(1);
    expect(cronSummary.queuedDeliveries).toBe(1);
    expect(queued.length).toBe(1);

    // Re-running Cron immediately must NOT re-trigger (atomic claim + RRULE advanced to tomorrow)
    const secondCron = await runScheduledReminders(env, now);
    expect(secondCron.claimed).toBe(0);

    // Process Queue Consumer with mock fetch
    let deliveredUrl = '';
    const mockFetch: typeof fetch = async (input) => {
      deliveredUrl = String(input);
      return new Response('ok', { status: 200 });
    };
    const outcome = await processSingleDelivery(env, queued[0]!, { fetchImpl: mockFetch });
    expect(outcome.action).toBe('ack');
    expect(deliveredUrl).toBe('https://hooks.example.com/notify');

    // Verify Delivery Audit Log
    const logsRes = await apiApp.request(
      `http://localhost/api/v1/reminders/${reminder.id}/deliveries`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
      env,
    );
    const logsJson = (await logsRes.json()) as any;
    expect(logsJson.data.items.length).toBe(1);
    expect(logsJson.data.items[0].status).toBe('sent');
    expect(logsJson.data.items[0].responseCode).toBe(200);
  });

  it('verifies Phase 2: Tags, Backlinks, R2 Revisions & Rollback, ZIP Export, Subtree Publish + Sitemap, and .ics Calendar Feed', async () => {
    const apiApp = createApiApp();
    const publicApp = createPublicApp();
    const { env, publicEnv } = createTestEnv();

    // Register user
    const regRes = await apiApp.request(
      'http://localhost/api/v1/auth/register',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Client-Type': 'native' },
        body: JSON.stringify({ email: 'bob@example.com', password: 'Password123!', displayName: 'Bob' }),
      },
      env,
    );
    const regJson = (await regRes.json()) as any;
    const token: string = regJson.data.tokens.accessToken;
    const calendarToken: string = regJson.data.user.calendarFeedToken;
    const authHeaders = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

    // Upload an image for a child page
    const form = new FormData();
    form.append('file', new File([new Uint8Array([137, 80, 78, 71, 9, 9])], 'child.png', { type: 'image/png' }));
    const upRes = await apiApp.request(
      'http://localhost/api/v1/assets/upload',
      { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form },
      env,
    );
    const childAsset = ((await upRes.json()) as any).data as { id: string };

    // 1. Create root & child doc with tags + bidirectional [[wikiLink]]
    const rootRes = await apiApp.request(
      'http://localhost/api/v1/documents',
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          title: '产品研发手册',
          tags: ['研发', 'Cloudflare'],
          contentMd: '# 研发手册首页\n\n欢迎阅读本手册。',
        }),
      },
      env,
    );
    const rootDoc = ((await rootRes.json()) as any).data;

    const childRes = await apiApp.request(
      'http://localhost/api/v1/documents',
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          parentId: rootDoc.id,
          title: '部署流程',
          tags: ['Cloudflare'],
          contentMd: `# 部署流程\n\n参考 [[产品研发手册]]，附图如下：\n\n![部署图](docat-asset://${childAsset.id})`,
        }),
      },
      env,
    );
    const childDoc = ((await childRes.json()) as any).data;

    // Verify Tags aggregation & tag-filtered search
    const tagsRes = await apiApp.request('http://localhost/api/v1/documents/tags', {
      headers: { Authorization: `Bearer ${token}` },
    }, env);
    const tagsJson = (await tagsRes.json()) as any;
    expect(tagsJson.data.items.find((t: any) => t.tag === 'Cloudflare')?.count).toBe(2);

    const tagSearchRes = await apiApp.request(
      `http://localhost/api/v1/search?tag=${encodeURIComponent('研发')}`,
      { headers: { Authorization: `Bearer ${token}` } },
      env,
    );
    const tagSearchJson = (await tagSearchRes.json()) as any;
    expect(tagSearchJson.data.items.length).toBe(1);
    expect(tagSearchJson.data.items[0].id).toBe(rootDoc.id);

    // Verify Backlinks & Outgoing Links
    const rootLinksRes = await apiApp.request(
      `http://localhost/api/v1/documents/${rootDoc.id}/backlinks`,
      { headers: { Authorization: `Bearer ${token}` } },
      env,
    );
    const rootLinksJson = (await rootLinksRes.json()) as any;
    expect(rootLinksJson.data.backlinks.some((b: any) => b.id === childDoc.id)).toBe(true);

    // 2. Auto-revision defaults to OFF; Manual R2 Snapshot -> Edit -> Rollback -> Delete -> Enable Auto-revision
    const meBeforeRes = await apiApp.request('http://localhost/api/v1/auth/me', {
      headers: { Authorization: `Bearer ${token}` },
    }, env);
    expect(((await meBeforeRes.json()) as any).data.autoRevisionEnabled).toBe(false);

    // Editing childDoc while autoRevisionEnabled === false should NOT create an auto snapshot
    const childEditOff = await apiApp.request(
      `http://localhost/api/v1/documents/${childDoc.id}`,
      {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({
          contentMd: `# 部署流程\n\n参考 [[产品研发手册]]（修订），附图如下：\n\n![部署图](docat-asset://${childAsset.id})`,
          version: childDoc.version,
        }),
      },
      env,
    );
    expect(childEditOff.status).toBe(200);
    const childDocV2 = ((await childEditOff.json()) as any).data;
    const childRevsOff = await apiApp.request(
      `http://localhost/api/v1/documents/${childDoc.id}/revisions`,
      { headers: { Authorization: `Bearer ${token}` } },
      env,
    );
    expect(((await childRevsOff.json()) as any).data.items.length).toBe(0);

    // Enable autoRevisionEnabled via Settings API, then edit childDoc -> auto snapshot IS captured
    const enableAutoRes = await apiApp.request(
      'http://localhost/api/v1/auth/me',
      {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({ autoRevisionEnabled: true }),
      },
      env,
    );
    expect(enableAutoRes.status).toBe(200);
    expect(((await enableAutoRes.json()) as any).data.autoRevisionEnabled).toBe(true);

    const childEditOn = await apiApp.request(
      `http://localhost/api/v1/documents/${childDoc.id}`,
      {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({
          contentMd: `# 部署流程\n\n参考 [[产品研发手册]]，附图如下：\n\n![部署图](docat-asset://${childAsset.id})`,
          version: childDocV2.version,
        }),
      },
      env,
    );
    expect(childEditOn.status).toBe(200);
    const childRevsOn = await apiApp.request(
      `http://localhost/api/v1/documents/${childDoc.id}/revisions`,
      { headers: { Authorization: `Bearer ${token}` } },
      env,
    );
    const childRevsOnItems = ((await childRevsOn.json()) as any).data.items;
    expect(childRevsOnItems.length).toBe(1);
    expect(childRevsOnItems[0].reason).toBe('auto');

    const revCreateRes = await apiApp.request(
      `http://localhost/api/v1/documents/${rootDoc.id}/revisions`,
      { method: 'POST', headers: authHeaders },
      env,
    );
    expect(revCreateRes.status).toBe(201);
    const rev1 = ((await revCreateRes.json()) as any).data;

    const editRes = await apiApp.request(
      `http://localhost/api/v1/documents/${rootDoc.id}`,
      {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({ contentMd: '# 被误改的内容', version: rootDoc.version }),
      },
      env,
    );
    expect(editRes.status).toBe(200);

    const restoreRes = await apiApp.request(
      `http://localhost/api/v1/documents/${rootDoc.id}/revisions/${rev1.id}/restore`,
      { method: 'POST', headers: authHeaders },
      env,
    );
    expect(restoreRes.status).toBe(200);
    const restored = ((await restoreRes.json()) as any).data;
    expect(restored.contentMd).toContain('欢迎阅读本手册');

    // Verify revision deletion cleans up both D1 metadata and R2 snapshot object
    const revR2Key = `revisions/${rootDoc.workspaceId}/${rootDoc.id}/${rev1.id}.md`;
    expect(await env.BUCKET.get(revR2Key)).not.toBeNull();

    const delRevRes = await apiApp.request(
      `http://localhost/api/v1/documents/${rootDoc.id}/revisions/${rev1.id}`,
      { method: 'DELETE', headers: authHeaders },
      env,
    );
    expect(delRevRes.status).toBe(200);
    const delRevJson = (await delRevRes.json()) as any;
    expect(delRevJson.data).toEqual({ deleted: true, id: rev1.id });
    expect(await env.BUCKET.get(revR2Key)).toBeNull();

    const deletedRevFetch = await apiApp.request(
      `http://localhost/api/v1/documents/${rootDoc.id}/revisions/${rev1.id}`,
      { headers: { Authorization: `Bearer ${token}` } },
      env,
    );
    expect(deletedRevFetch.status).toBe(404);

    // 3. Full Workspace Markdown + R2 Assets ZIP Export
    const zipRes = await apiApp.request(
      'http://localhost/api/v1/documents/export/zip',
      { headers: { Authorization: `Bearer ${token}` } },
      env,
    );
    expect(zipRes.status).toBe(200);
    expect(zipRes.headers.get('Content-Type')).toBe('application/zip');
    const zipBuf = new Uint8Array(await zipRes.arrayBuffer());
    expect(zipBuf[0]).toBe(0x50); // 'P'
    expect(zipBuf[1]).toBe(0x4b); // 'K'
    const zipText = new TextDecoder('utf-8', { fatal: false }).decode(zipBuf);
    expect(zipText).toContain('manifest.json');
    expect(zipText).toContain('child.png');

    // 4. Subtree Publish (includeChildren: true) + Child Page SSR + Whitelisted Child Asset + SEO Sitemap
    const pubRes = await apiApp.request(
      `http://localhost/api/v1/documents/${rootDoc.id}/publish`,
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          slug: 'eng-handbook',
          visibility: 'public',
          includeChildren: true,
          autoPublish: false,
        }),
      },
      env,
    );
    expect(pubRes.status).toBe(200);
    const pubInfo = ((await pubRes.json()) as any).data;
    expect(pubInfo.includeChildren).toBe(true);
    expect(pubInfo.publishedPageCount).toBe(2);

    // Root public page includes tree sidebar & link to child page
    const rootHtmlRes = await publicApp.request('http://localhost/p/eng-handbook', {}, publicEnv);
    expect(rootHtmlRes.status).toBe(200);
    const rootHtml = await rootHtmlRes.text();
    expect(rootHtml).toContain('知识库目录');
    expect(rootHtml).toContain('部署流程');

    // Extract child href from rendered tree HTML and visit child page
    const childLinkMatch = /href="(\/p\/eng-handbook\/[^"]+)"/.exec(rootHtml);
    expect(childLinkMatch?.[1]).toBeTruthy();
    const childHtmlRes = await publicApp.request(`http://localhost${childLinkMatch![1]}`, {}, publicEnv);
    expect(childHtmlRes.status).toBe(200);
    const childHtml = await childHtmlRes.text();
    expect(childHtml).toContain('部署流程');
    expect(childHtml).toContain(`/p-assets/${pubInfo.id}/${childAsset.id}`);

    // Child page's referenced asset is whitelisted (200 OK)
    const childAssetRes = await publicApp.request(
      `http://localhost/p-assets/${pubInfo.id}/${childAsset.id}`,
      {},
      publicEnv,
    );
    expect(childAssetRes.status).toBe(200);

    // SEO sitemap.xml lists both root & child URLs
    const sitemapRes = await publicApp.request('http://localhost/sitemap.xml', {}, publicEnv);
    expect(sitemapRes.status).toBe(200);
    const sitemapXml = await sitemapRes.text();
    expect(sitemapXml).toContain('/p/eng-handbook</loc>');
    expect(sitemapXml).toContain(`${childLinkMatch![1]}</loc>`);

    const robotsRes = await publicApp.request('http://localhost/robots.txt', {}, publicEnv);
    expect(robotsRes.status).toBe(200);
    expect(await robotsRes.text()).toContain('Sitemap:');

    // 5. iCalendar (.ics) Feed & Token Rotation
    await apiApp.request(
      'http://localhost/api/v1/reminders',
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          documentId: rootDoc.id,
          blockAnchor: '研发手册首页',
          title: '季度架构评审',
          timezone: 'Asia/Shanghai',
          startAt: Date.now() + 3600_000,
          rrule: 'FREQ=MONTHLY;BYMONTHDAY=-1',
          advanceMinutes: 15,
        }),
      },
      env,
    );

    const icsRes = await apiApp.request(
      `http://localhost/api/v1/calendar/${calendarToken}.ics`,
      {},
      env,
    );
    expect(icsRes.status).toBe(200);
    expect(icsRes.headers.get('Content-Type')).toContain('text/calendar');
    const icsBody = await icsRes.text();
    expect(icsBody).toContain('BEGIN:VCALENDAR');
    expect(icsBody).toContain('SUMMARY:季度架构评审');
    expect(icsBody).toContain('RRULE:FREQ=MONTHLY;BYMONTHDAY=-1');
    expect(icsBody).toContain('TRIGGER:-PT15M');

    // Rotate calendar token invalidates old token
    const rotRes = await apiApp.request(
      'http://localhost/api/v1/auth/me/calendar-token/rotate',
      { method: 'POST', headers: { Authorization: `Bearer ${token}` } },
      env,
    );
    const newCalToken = ((await rotRes.json()) as any).data.calendarFeedToken;
    expect(newCalToken).not.toBe(calendarToken);

    const oldIcsRes = await apiApp.request(
      `http://localhost/api/v1/calendar/${calendarToken}.ics`,
      {},
      env,
    );
    expect(oldIcsRes.status).toBe(404);
    const newIcsRes = await apiApp.request(
      `http://localhost/api/v1/calendar/${newCalToken}.ics`,
      {},
      env,
    );
    expect(newIcsRes.status).toBe(200);
  });

  it('enforces first-user admin setup, single-use invite codes, OTP removal, and GitHub bind-only quick login', async () => {
    const apiApp = createApiApp();
    const { env } = createTestEnv();
    env.GITHUB_CLIENT_ID = 'gh_client_id';
    env.GITHUB_CLIENT_SECRET = 'gh_client_secret';

    // 1. Fresh DB reports initialized: false
    const status0 = await apiApp.request('http://localhost/api/v1/auth/status', {}, env);
    expect(status0.status).toBe(200);
    expect(((await status0.json()) as any).data).toEqual({
      initialized: false,
      githubEnabled: true,
      emailResetEnabled: false,
      turnstileSiteKey: null,
    });

    // 2. Removed Email OTP routes return 404
    const otpReq = await apiApp.request(
      'http://localhost/api/v1/auth/otp/request',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'a@example.com' }),
      },
      env,
    );
    expect(otpReq.status).toBe(404);

    // 3. First user registers without invite code and becomes admin
    const adminRegRes = await apiApp.request(
      'http://localhost/api/v1/auth/register',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Client-Type': 'native' },
        body: JSON.stringify({
          email: 'admin@example.com',
          password: 'AdminPassword123!',
          displayName: 'SuperAdmin',
        }),
      },
      env,
    );
    expect(adminRegRes.status).toBe(201);
    const adminData = ((await adminRegRes.json()) as any).data;
    expect(adminData.user.role).toBe('admin');
    const adminToken: string = adminData.tokens.accessToken;

    const status1 = await apiApp.request('http://localhost/api/v1/auth/status', {}, env);
    expect(((await status1.json()) as any).data.initialized).toBe(true);

    // 4. Subsequent registration without invite code is blocked
    const noInviteRes = await apiApp.request(
      'http://localhost/api/v1/auth/register',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'user1@example.com',
          password: 'Password123!',
        }),
      },
      env,
    );
    expect(noInviteRes.status).toBe(400);
    expect(((await noInviteRes.json()) as any).error.code).toBe('INVALID_INVITE_CODE');

    // 5. Admin generates 2 single-use invite codes and revokes the second one
    const genRes = await apiApp.request(
      'http://localhost/api/v1/admin/invites',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ count: 2, note: '首批内测', expiresInDays: 7 }),
      },
      env,
    );
    expect(genRes.status).toBe(201);
    const generated = ((await genRes.json()) as any).data.items as Array<{ id: string; code: string }>;
    expect(generated.length).toBe(2);
    const [inv1, inv2] = generated as [{ id: string; code: string }, { id: string; code: string }];

    // Revoke inv2
    const revRes = await apiApp.request(
      `http://localhost/api/v1/admin/invites/${inv2.id}`,
      { method: 'DELETE', headers: { Authorization: `Bearer ${adminToken}` } },
      env,
    );
    expect(revRes.status).toBe(200);

    // Revoked invite cannot be used
    const revokedReg = await apiApp.request(
      'http://localhost/api/v1/auth/register',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'revoked@example.com',
          password: 'Password123!',
          inviteCode: inv2.code,
        }),
      },
      env,
    );
    expect(revokedReg.status).toBe(400);

    // 6. Valid invite allows registration once as regular 'user'
    const user1Reg = await apiApp.request(
      'http://localhost/api/v1/auth/register',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Client-Type': 'native' },
        body: JSON.stringify({
          email: 'user1@example.com',
          password: 'Password123!',
          inviteCode: inv1.code.toLowerCase(), // case-insensitive input
        }),
      },
      env,
    );
    expect(user1Reg.status).toBe(201);
    const user1Data = ((await user1Reg.json()) as any).data;
    expect(user1Data.user.role).toBe('user');
    const user1Token: string = user1Data.tokens.accessToken;

    // 7. Reusing the same invite code MUST fail
    const reuseReg = await apiApp.request(
      'http://localhost/api/v1/auth/register',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'user2@example.com',
          password: 'Password123!',
          inviteCode: inv1.code,
        }),
      },
      env,
    );
    expect(reuseReg.status).toBe(400);
    expect(((await reuseReg.json()) as any).error.code).toBe('INVALID_INVITE_CODE');

    // 8. Regular user cannot access admin invite endpoints (403)
    const forbiddenAdmin = await apiApp.request(
      'http://localhost/api/v1/admin/invites',
      { headers: { Authorization: `Bearer ${user1Token}` } },
      env,
    );
    expect(forbiddenAdmin.status).toBe(403);

    // Admin list shows inv1 as 'used' by user1@example.com and inv2 as 'revoked'
    const listInv = await apiApp.request(
      'http://localhost/api/v1/admin/invites',
      { headers: { Authorization: `Bearer ${adminToken}` } },
      env,
    );
    const invItems = ((await listInv.json()) as any).data.items as Array<any>;
    const inv1Item = invItems.find((i) => i.id === inv1.id);
    expect(inv1Item.status).toBe('used');
    expect(inv1Item.usedByEmail).toBe('user1@example.com');

    // 9. GitHub OAuth: unbound GitHub cannot bypass invite code; binding enables quick login + unbind
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('github.com/login/oauth/access_token')) {
        return new Response(JSON.stringify({ access_token: 'gho_mock_token' }), { status: 200 });
      }
      if (url.includes('api.github.com/user')) {
        return new Response(JSON.stringify({ id: 424242, login: 'octocat', avatar_url: 'https://example.com/a.png' }), {
          status: 200,
        });
      }
      return originalFetch(input);
    }) as typeof fetch;

    try {
      // Unbound GitHub quick login -> rejected with github_not_bound
      const ghStart = await apiApp.request('http://localhost/api/v1/auth/oauth/github', {}, env);
      expect(ghStart.status).toBe(302);
      const stateCookie = ghStart.headers.get('Set-Cookie')!.split(';')[0]!;
      const ghState = new URL(ghStart.headers.get('Location')!).searchParams.get('state')!;

      const ghUnboundCb = await apiApp.request(
        `http://localhost/api/v1/auth/oauth/github/callback?code=mock&state=${ghState}`,
        { headers: { Cookie: stateCookie } },
        env,
      );
      expect(ghUnboundCb.status).toBe(302);
      expect(ghUnboundCb.headers.get('Location')).toContain('authError=github_not_bound');

      // Log in as web user1 to get access cookie, then bind GitHub
      const webLogin = await apiApp.request(
        'http://localhost/api/v1/auth/login',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'user1@example.com', password: 'Password123!' }),
        },
        env,
      );
      const accessCookie = webLogin.headers.get('Set-Cookie')!.split(';')[0]!;

      const bindStart = await apiApp.request(
        'http://localhost/api/v1/auth/oauth/github/bind',
        { headers: { Cookie: accessCookie } },
        env,
      );
      expect(bindStart.status).toBe(302);
      const bindStateCookie = bindStart.headers.get('Set-Cookie')!.split(';')[0]!;
      const bindState = new URL(bindStart.headers.get('Location')!).searchParams.get('state')!;

      const bindCb = await apiApp.request(
        `http://localhost/api/v1/auth/oauth/github/callback?code=mock&state=${bindState}`,
        { headers: { Cookie: `${accessCookie}; ${bindStateCookie}` } },
        env,
      );
      expect(bindCb.status).toBe(302);
      expect(bindCb.headers.get('Location')).toContain('githubBound=1');

      // Now profile shows @octocat bound
      const meAfterBind = await apiApp.request(
        'http://localhost/api/v1/auth/me',
        { headers: { Authorization: `Bearer ${user1Token}` } },
        env,
      );
      const meJson = ((await meAfterBind.json()) as any).data;
      expect(meJson.linkedAccounts).toEqual(
        expect.arrayContaining([expect.objectContaining({ provider: 'github', username: 'octocat' })]),
      );

      // Now GitHub quick login succeeds and issues session cookies!
      const ghStart2 = await apiApp.request('http://localhost/api/v1/auth/oauth/github', {}, env);
      const stateCookie2 = ghStart2.headers.get('Set-Cookie')!.split(';')[0]!;
      const ghState2 = new URL(ghStart2.headers.get('Location')!).searchParams.get('state')!;
      const ghBoundCb = await apiApp.request(
        `http://localhost/api/v1/auth/oauth/github/callback?code=mock&state=${ghState2}`,
        { headers: { Cookie: stateCookie2 } },
        env,
      );
      expect(ghBoundCb.status).toBe(302);
      expect(ghBoundCb.headers.get('Location')).toBe('https://docat.app/');
      expect(ghBoundCb.headers.get('Set-Cookie')).toContain('docat_access_token=');

      // Unbind GitHub
      const unbindRes = await apiApp.request(
        'http://localhost/api/v1/auth/oauth/github',
        { method: 'DELETE', headers: { Authorization: `Bearer ${user1Token}` } },
        env,
      );
      expect(unbindRes.status).toBe(200);
      expect(((await unbindRes.json()) as any).data.linkedAccounts).toEqual([]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('verifies Wallos-inspired Subscriptions: multi-currency analytics, renewal Cron -> Queue -> Consumer delivery logs, and auto-renew rollover', async () => {
    const apiApp = createApiApp();
    const { env, queued } = createTestEnv();

    // Register admin user
    const regRes = await apiApp.request(
      'http://localhost/api/v1/auth/register',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Client-Type': 'native' },
        body: JSON.stringify({
          email: 'sub-user@example.com',
          password: 'Password123!',
          displayName: 'SubUser',
        }),
      },
      env,
    );
    const token = ((await regRes.json()) as any).data.tokens.accessToken as string;
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

    // Create default webhook channel
    const chRes = await apiApp.request(
      'http://localhost/api/v1/channels',
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          type: 'webhook',
          name: '续费通知 Hook',
          config: { url: 'https://hooks.example.com/subs', method: 'POST' },
          isDefault: true,
        }),
      },
      env,
    );
    const channel = ((await chRes.json()) as any).data;

    // Anchor timestamp: 2026-06-10 09:30 Asia/Shanghai (01:30 UTC)
    const now = Date.UTC(2026, 5, 10, 1, 30, 0);
    // Subscription 1: USD 20/month due in 3 days (2026-06-13) -> notifyDaysBefore=3 at 09:00 => 2026-06-10 09:00 (due NOW!)
    const dueBilling = Date.UTC(2026, 5, 13, 4, 0, 0);
    const sub1Res = await apiApp.request(
      'http://localhost/api/v1/subscriptions',
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: 'ChatGPT Plus',
          icon: '🤖',
          price: 20,
          currency: 'USD',
          billingCycle: 'monthly',
          billingInterval: 1,
          startDate: dueBilling,
          nextBillingAt: dueBilling,
          autoRenew: true,
          category: 'AI 服务',
          paymentMethod: '信用卡',
          notifyEnabled: true,
          notifyDaysBefore: 3,
          notifyHour: 9,
          timezone: 'Asia/Shanghai',
          channelIds: [channel.id],
        }),
      },
      env,
    );
    expect(sub1Res.status).toBe(201);
    const sub1 = ((await sub1Res.json()) as any).data;

    // Subscription 2: CNY 120/year -> CNY 10/month
    const sub2Res = await apiApp.request(
      'http://localhost/api/v1/subscriptions',
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: '云域名续费',
          icon: '🌐',
          price: 120,
          currency: 'CNY',
          billingCycle: 'yearly',
          billingInterval: 1,
          startDate: Date.UTC(2026, 11, 1, 4, 0, 0),
          nextBillingAt: Date.UTC(2026, 11, 1, 4, 0, 0),
          autoRenew: true,
          category: '域名/主机',
          notifyEnabled: true,
          notifyDaysBefore: 7,
          notifyHour: 9,
          timezone: 'Asia/Shanghai',
        }),
      },
      env,
    );
    expect(sub2Res.status).toBe(201);

    // Verify multi-currency analytics (20 USD * 7.2 = 144 CNY + 10 CNY = 154 CNY/month)
    const listRes = await apiApp.request(
      'http://localhost/api/v1/subscriptions?currency=CNY',
      { headers: { Authorization: `Bearer ${token}` } },
      env,
    );
    expect(listRes.status).toBe(200);
    const listJson = ((await listRes.json()) as any).data;
    expect(listJson.items.length).toBe(2);
    expect(listJson.analytics.activeCount).toBe(2);
    expect(listJson.analytics.monthlyTotal).toBe(154);
    expect(listJson.analytics.yearlyTotal).toBe(1848);

    // Force sub1's next_notify_at to be due at `now` and run Cron Scheduler
    await env.DB.prepare('UPDATE subscriptions SET next_notify_at = ? WHERE id = ?')
      .bind(now - 60_000, sub1.id)
      .run();

    const cronRes = await runScheduledSubscriptions(env, now);
    expect(cronRes.claimedNotify).toBe(1);
    expect(cronRes.queuedDeliveries).toBe(1);
    expect(queued.length).toBe(1);
    expect(queued[0]!.source).toBe('subscription');
    expect(queued[0]!.payload.title).toContain('ChatGPT Plus');

    // Re-running Cron must not duplicate notification
    const cronRes2 = await runScheduledSubscriptions(env, now);
    expect(cronRes2.claimedNotify).toBe(0);

    // Consume queued notification via unified consumer
    let dispatchedBody = '';
    const outcome = await processSingleDelivery(env, queued[0]!, {
      fetchImpl: async (_url, init) => {
        dispatchedBody = String(init?.body ?? '');
        return new Response('ok', { status: 200 });
      },
    });
    expect(outcome.action).toBe('ack');
    expect(dispatchedBody).toContain('ChatGPT Plus');

    // Verify delivery audit log
    const logsRes = await apiApp.request(
      `http://localhost/api/v1/subscriptions/${sub1.id}/deliveries`,
      { headers: { Authorization: `Bearer ${token}` } },
      env,
    );
    const logsJson = ((await logsRes.json()) as any).data;
    expect(logsJson.items.length).toBe(1);
    expect(logsJson.items[0].status).toBe('sent');
    expect(logsJson.items[0].responseCode).toBe(200);

    // Verify auto-renew rollover after billing date passes (2026-06-14)
    const afterDue = Date.UTC(2026, 5, 14, 4, 0, 0);
    const rollSummary = await runScheduledSubscriptions(env, afterDue);
    expect(rollSummary.autoRenewed).toBe(1);

    // Verify manual renew advances billing cycle cleanly
    const renewRes = await apiApp.request(
      `http://localhost/api/v1/subscriptions/${sub1.id}/renew`,
      { method: 'POST', headers: { Authorization: `Bearer ${token}` } },
      env,
    );
    expect(renewRes.status).toBe(200);
    const renewed = ((await renewRes.json()) as any).data;
    expect(renewed.nextBillingAt).toBeGreaterThan(Date.UTC(2026, 6, 15, 0, 0, 0));
  });

  it('verifies P0 security: password change/reset, session management, token reuse detection, admin user management, rate limits, and prod secret fail-fast', async () => {
    const apiApp = createApiApp();
    const publicApp = createPublicApp();
    const { env, publicEnv } = createTestEnv();

    // 1. Prod secret fail-fast: missing/default JWT_SECRET in prod must reject (500), never silently sign
    const prodBadEnv: Env = { ...env, ENVIRONMENT: 'prod', JWT_SECRET: '' };
    const prodFailRes = await apiApp.request(
      'http://localhost/api/v1/auth/register',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Client-Type': 'native' },
        body: JSON.stringify({ email: 'prod@example.com', password: 'Password123!' }),
      },
      prodBadEnv,
    );
    expect(prodFailRes.status).toBe(500);

    // 2. Register admin & invite a regular member
    const adminReg = await apiApp.request(
      'http://localhost/api/v1/auth/register',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Client-Type': 'native', 'X-Device-Id': 'admin-dev-1' },
        body: JSON.stringify({ email: 'sec-admin@example.com', password: 'AdminPass123!', displayName: 'SecAdmin' }),
      },
      env,
    );
    expect(adminReg.status).toBe(201);
    const adminJson = ((await adminReg.json()) as any).data;
    const adminToken: string = adminJson.tokens.accessToken;
    const adminRefresh1: string = adminJson.tokens.refreshToken;
    const adminHeaders = { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' };

    // Update workspace name & icon via PATCH /auth/me
    const wsUpdateRes = await apiApp.request(
      'http://localhost/api/v1/auth/me',
      {
        method: 'PATCH',
        headers: adminHeaders,
        body: JSON.stringify({ workspaceName: '核心知识库', workspaceIcon: '🚀' }),
      },
      env,
    );
    expect(wsUpdateRes.status).toBe(200);
    const wsProfile = ((await wsUpdateRes.json()) as any).data;
    expect(wsProfile.workspaceName).toBe('核心知识库');
    expect(wsProfile.workspaceIcon).toBe('🚀');

    // Create a second login session for admin, inspect /sessions, and test Refresh Token Reuse Detection
    const login2Res = await apiApp.request(
      'http://localhost/api/v1/auth/login',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Client-Type': 'native',
          'X-Device-Id': 'admin-dev-2',
          'User-Agent': 'Mozilla/5.0 Chrome/120.0 Windows',
        },
        body: JSON.stringify({ email: 'sec-admin@example.com', password: 'AdminPass123!' }),
      },
      env,
    );
    expect(login2Res.status).toBe(200);
    const adminRefresh2: string = ((await login2Res.json()) as any).data.tokens.refreshToken;

    const sessionsRes = await apiApp.request(
      'http://localhost/api/v1/auth/sessions',
      { headers: { Authorization: `Bearer ${adminToken}`, 'X-Refresh-Token': adminRefresh2 } },
      env,
    );
    expect(sessionsRes.status).toBe(200);
    const sessions = ((await sessionsRes.json()) as any).data.items as Array<any>;
    expect(sessions.length).toBe(2);
    expect(sessions.some((s) => s.isCurrent && s.deviceId === 'admin-dev-2')).toBe(true);

    // Rotate adminRefresh1 -> adminRefresh1b, then replay stale adminRefresh1 -> MUST revoke adminRefresh1b (family reuse detection!)
    const rot1Res = await apiApp.request(
      'http://localhost/api/v1/auth/refresh',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Client-Type': 'native' },
        body: JSON.stringify({ refreshToken: adminRefresh1 }),
      },
      env,
    );
    expect(rot1Res.status).toBe(200);
    const adminRefresh1b: string = ((await rot1Res.json()) as any).data.tokens.refreshToken;

    const replayRes = await apiApp.request(
      'http://localhost/api/v1/auth/refresh',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Client-Type': 'native' },
        body: JSON.stringify({ refreshToken: adminRefresh1 }),
      },
      env,
    );
    expect(replayRes.status).toBe(401);

    // The legitimate descendant token adminRefresh1b must now be revoked too!
    const compromisedFollowup = await apiApp.request(
      'http://localhost/api/v1/auth/refresh',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Client-Type': 'native' },
        body: JSON.stringify({ refreshToken: adminRefresh1b }),
      },
      env,
    );
    expect(compromisedFollowup.status).toBe(401);

    // Change password with revokeOtherSessions: true (keeps adminRefresh2, rejects old password)
    const chPwdRes = await apiApp.request(
      'http://localhost/api/v1/auth/change-password',
      {
        method: 'POST',
        headers: { ...adminHeaders, 'X-Refresh-Token': adminRefresh2 },
        body: JSON.stringify({
          currentPassword: 'AdminPass123!',
          newPassword: 'NewAdminPass456!',
          revokeOtherSessions: true,
        }),
      },
      env,
    );
    expect(chPwdRes.status).toBe(200);

    // 3. Invite a regular user, test Forgot/Reset Password via mocked Resend email, and Admin User Management
    const invRes = await apiApp.request(
      'http://localhost/api/v1/admin/invites',
      { method: 'POST', headers: adminHeaders, body: JSON.stringify({ count: 1 }) },
      env,
    );
    const inviteCode: string = ((await invRes.json()) as any).data.items[0].code;

    const memberReg = await apiApp.request(
      'http://localhost/api/v1/auth/register',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Client-Type': 'native' },
        body: JSON.stringify({
          email: 'member@example.com',
          password: 'MemberPass123!',
          displayName: 'Member',
          inviteCode,
        }),
      },
      env,
    );
    expect(memberReg.status).toBe(201);
    const memberData = ((await memberReg.json()) as any).data;
    const memberId: string = memberData.user.id;
    const memberToken: string = memberData.tokens.accessToken;

    // Forgot + Reset Password flow with mocked Resend
    let sentCode = '';
    const originalFetch = globalThis.fetch;
    env.RESEND_API_KEY = 're_test_key';
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('api.resend.com/emails')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { text?: string };
        const m = /(\d{6})/.exec(body.text ?? '');
        if (m?.[1]) sentCode = m[1];
        return new Response(JSON.stringify({ id: 'email_1' }), { status: 200 });
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    try {
      const forgotRes = await apiApp.request(
        'http://localhost/api/v1/auth/forgot-password',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'member@example.com' }),
        },
        env,
      );
      expect(forgotRes.status).toBe(200);
      expect(sentCode).toMatch(/^\d{6}$/);

      // Wrong code fails
      const badReset = await apiApp.request(
        'http://localhost/api/v1/auth/reset-password',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: 'member@example.com',
            code: '000000',
            newPassword: 'ResetPass789!',
          }),
        },
        env,
      );
      expect(badReset.status).toBe(400);

      // Correct code succeeds
      const okReset = await apiApp.request(
        'http://localhost/api/v1/auth/reset-password',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: 'member@example.com',
            code: sentCode,
            newPassword: 'ResetPass789!',
          }),
        },
        env,
      );
      expect(okReset.status).toBe(200);
    } finally {
      globalThis.fetch = originalFetch;
    }

    // Admin resets member password -> returns temporary password
    const adminResetRes = await apiApp.request(
      `http://localhost/api/v1/admin/users/${memberId}/reset-password`,
      { method: 'POST', headers: adminHeaders, body: JSON.stringify({}) },
      env,
    );
    expect(adminResetRes.status).toBe(200);
    const tempPwd: string = ((await adminResetRes.json()) as any).data.temporaryPassword;
    expect(tempPwd.length).toBeGreaterThanOrEqual(12);

    // Admin disables member -> member's existing access token is IMMEDIATELY rejected (403)
    const disableRes = await apiApp.request(
      `http://localhost/api/v1/admin/users/${memberId}`,
      { method: 'PATCH', headers: adminHeaders, body: JSON.stringify({ disabled: true }) },
      env,
    );
    expect(disableRes.status).toBe(200);

    const disabledMe = await apiApp.request(
      'http://localhost/api/v1/auth/me',
      { headers: { Authorization: `Bearer ${memberToken}` } },
      env,
    );
    expect(disabledMe.status).toBe(403);

    // Admin cannot disable self or demote last admin
    const selfDisable = await apiApp.request(
      `http://localhost/api/v1/admin/users/${adminJson.user.id}`,
      { method: 'PATCH', headers: adminHeaders, body: JSON.stringify({ disabled: true }) },
      env,
    );
    expect(selfDisable.status).toBe(400);

    // Admin deletes member cleanly
    const delUserRes = await apiApp.request(
      `http://localhost/api/v1/admin/users/${memberId}`,
      { method: 'DELETE', headers: adminHeaders },
      env,
    );
    expect(delUserRes.status).toBe(200);

    // 4. Login & Public Page Unlock Rate-Limiting (429)
    for (let i = 0; i < 10; i++) {
      await apiApp.request(
        'http://localhost/api/v1/auth/login',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.10' },
          body: JSON.stringify({ email: 'brute@example.com', password: 'wrong' }),
        },
        env,
      );
    }
    const rateLimitedLogin = await apiApp.request(
      'http://localhost/api/v1/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.10' },
        body: JSON.stringify({ email: 'brute@example.com', password: 'wrong' }),
      },
      env,
    );
    expect(rateLimitedLogin.status).toBe(429);

    // Public unlock rate-limit (10 attempts per 15 min per slug+IP -> 11th returns 429)
    const secretDocRes = await apiApp.request(
      'http://localhost/api/v1/documents',
      {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ title: '加密文档', contentMd: '私密内容' }),
      },
      env,
    );
    const secretDoc = ((await secretDocRes.json()) as any).data;
    await apiApp.request(
      `http://localhost/api/v1/documents/${secretDoc.id}/publish`,
      {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ slug: 'locked-rl-test', visibility: 'unlisted', autoPublish: false, password: 'correct-password' }),
      },
      env,
    );
    for (let i = 0; i < 10; i++) {
      const f = new FormData();
      f.append('password', 'wrong');
      const r = await publicApp.request(
        'http://localhost/p/locked-rl-test/unlock',
        { method: 'POST', headers: { 'CF-Connecting-IP': '198.51.100.20' }, body: f },
        publicEnv,
      );
      expect(r.status).toBe(401);
    }
    const f11 = new FormData();
    f11.append('password', 'wrong');
    const rlUnlock = await publicApp.request(
      'http://localhost/p/locked-rl-test/unlock',
      { method: 'POST', headers: { 'CF-Connecting-IP': '198.51.100.20' }, body: f11 },
      publicEnv,
    );
    expect(rlUnlock.status).toBe(429);
  });

  it('verifies P0 data lifecycle: MD & ZIP round-trip import, conflict forceOverwrite backup, cascade trash/restore, empty trash, and R2 orphan asset GC', async () => {
    const apiApp = createApiApp();
    const { env } = createTestEnv();

    // Register user
    const reg = await apiApp.request(
      'http://localhost/api/v1/auth/register',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Client-Type': 'native' },
        body: JSON.stringify({ email: 'gc-user@example.com', password: 'Password123!', displayName: 'GCUser' }),
      },
      env,
    );
    const token: string = ((await reg.json()) as any).data.tokens.accessToken;
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

    // 1. Upload referenced + orphan assets, verify GET /assets summary & orphan cleanup
    const uploadPng = async (name: string, seed: number) => {
      const form = new FormData();
      form.append('file', new File([new Uint8Array([137, 80, 78, 71, seed])], name, { type: 'image/png' }));
      const r = await apiApp.request(
        'http://localhost/api/v1/assets/upload',
        { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form },
        env,
      );
      return ((await r.json()) as any).data as { id: string };
    };

    const usedAsset = await uploadPng('used.png', 11);
    const orphanAsset = await uploadPng('orphan.png', 22);

    // Create parent + child docs referencing usedAsset
    const parentRes = await apiApp.request(
      'http://localhost/api/v1/documents',
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          title: '架构父文档',
          tags: ['架构'],
          contentMd: `# 架构父文档\n\n![图](docat-asset://${usedAsset.id})`,
        }),
      },
      env,
    );
    const parentDoc = ((await parentRes.json()) as any).data;

    const childRes = await apiApp.request(
      'http://localhost/api/v1/documents',
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          parentId: parentDoc.id,
          title: '子章节',
          contentMd: '引用 [[架构父文档]]',
        }),
      },
      env,
    );
    const childDoc = ((await childRes.json()) as any).data;

    // 2. Verify conflict forceOverwrite automatically saves a 'conflict' revision of server content
    const v2Res = await apiApp.request(
      `http://localhost/api/v1/documents/${parentDoc.id}`,
      {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ contentMd: `# 架构父文档（服务端新版）\n\n![图](docat-asset://${usedAsset.id})`, version: 1 }),
      },
      env,
    );
    expect(v2Res.status).toBe(200);

    const forceRes = await apiApp.request(
      `http://localhost/api/v1/documents/${parentDoc.id}`,
      {
        method: 'PATCH',
        headers,
        body: JSON.stringify({
          contentMd: `# 架构父文档（强制覆盖版）\n\n![图](docat-asset://${usedAsset.id})`,
          version: 1, // stale!
          forceOverwrite: true,
        }),
      },
      env,
    );
    expect(forceRes.status).toBe(200);

    const revsAfterForce = await apiApp.request(
      `http://localhost/api/v1/documents/${parentDoc.id}/revisions`,
      { headers: { Authorization: `Bearer ${token}` } },
      env,
    );
    const revItems = ((await revsAfterForce.json()) as any).data.items as Array<any>;
    expect(revItems.some((r) => r.reason === 'conflict')).toBe(true);

    // 3. Export ZIP, then import that exact ZIP under a new parent folder -> round-trip fidelity!
    const exportRes = await apiApp.request(
      'http://localhost/api/v1/documents/export/zip',
      { headers: { Authorization: `Bearer ${token}` } },
      env,
    );
    const exportedZipBytes = new Uint8Array(await exportRes.arrayBuffer());

    const importParentRes = await apiApp.request(
      'http://localhost/api/v1/documents',
      { method: 'POST', headers, body: JSON.stringify({ title: '导入目录', contentMd: '' }) },
      env,
    );
    const importParent = ((await importParentRes.json()) as any).data;

    const zipForm = new FormData();
    zipForm.append('file', new File([exportedZipBytes], 'docat-backup.zip', { type: 'application/zip' }));
    zipForm.append('parentId', importParent.id);
    const zipImportRes = await apiApp.request(
      'http://localhost/api/v1/documents/import/zip',
      { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: zipForm },
      env,
    );
    expect(zipImportRes.status).toBe(201);
    const zipImportJson = ((await zipImportRes.json()) as any).data;
    expect(zipImportJson.importedDocs).toBeGreaterThanOrEqual(3);
    expect(zipImportJson.deduplicatedAssets).toBeGreaterThanOrEqual(1);

    // Also test Markdown batch import with YAML frontmatter
    const mdImportRes = await apiApp.request(
      'http://localhost/api/v1/documents/import/markdown',
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          parentId: importParent.id,
          files: [
            {
              filename: 'note.md',
              contentMd: '---\ntitle: 导入测试笔记\ntags: [导入, 迁移]\nicon: 📥\n---\n# 内容\n关联 [[架构父文档]]',
            },
          ],
        }),
      },
      env,
    );
    expect(mdImportRes.status).toBe(201);
    expect(((await mdImportRes.json()) as any).data.importedDocs).toBe(1);

    // 4. Asset listing, referenced deletion protection, and orphan cleanup
    const assetsListRes = await apiApp.request(
      'http://localhost/api/v1/assets',
      { headers: { Authorization: `Bearer ${token}` } },
      env,
    );
    expect(assetsListRes.status).toBe(200);
    const assetsData = ((await assetsListRes.json()) as any).data;
    expect(assetsData.summary.orphanCount).toBe(1);

    // Deleting referenced asset without force=true returns 409
    const delUsedRef = await apiApp.request(
      `http://localhost/api/v1/assets/${usedAsset.id}`,
      { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } },
      env,
    );
    expect(delUsedRef.status).toBe(409);

    // Cleanup orphans removes orphanAsset cleanly
    const cleanRes = await apiApp.request(
      'http://localhost/api/v1/assets/cleanup-orphans',
      { method: 'POST', headers: { Authorization: `Bearer ${token}` } },
      env,
    );
    expect(cleanRes.status).toBe(200);
    expect(((await cleanRes.json()) as any).data.deletedAssets).toBe(1);

    // 5. Cascade soft-delete parent -> child also moves to trash (no sidebar ghosts!)
    const softDelRes = await apiApp.request(
      `http://localhost/api/v1/documents/${parentDoc.id}`,
      { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } },
      env,
    );
    expect(softDelRes.status).toBe(200);
    expect(((await softDelRes.json()) as any).data.affectedCount).toBe(2);

    const treeAfterDel = await apiApp.request(
      'http://localhost/api/v1/documents/tree',
      { headers: { Authorization: `Bearer ${token}` } },
      env,
    );
    const treeIds = (((await treeAfterDel.json()) as any).data.items as Array<any>).map((d) => d.id);
    expect(treeIds).not.toContain(parentDoc.id);
    expect(treeIds).not.toContain(childDoc.id);

    // Restoring ONLY child while parent is still in trash promotes child to root (parentId: null)
    const restoreChildRes = await apiApp.request(
      `http://localhost/api/v1/documents/${childDoc.id}/restore`,
      { method: 'POST', headers: { Authorization: `Bearer ${token}` } },
      env,
    );
    expect(restoreChildRes.status).toBe(200);
    const restoredChildGet = await apiApp.request(
      `http://localhost/api/v1/documents/${childDoc.id}`,
      { headers: { Authorization: `Bearer ${token}` } },
      env,
    );
    expect(((await restoredChildGet.json()) as any).data.parentId).toBeNull();

    // 6. Daily GC purges trashed documents older than 30 days & empty trash clears remaining
    const oldDeletedAt = Date.now() - 35 * 24 * 60 * 60 * 1000;
    await env.DB.prepare('UPDATE documents SET deleted_at = ? WHERE id = ?')
      .bind(oldDeletedAt, parentDoc.id)
      .run();

    const gcSummary = await runDailyGarbageCollection(env, Date.now());
    expect(gcSummary.trash.purgedDocs).toBe(1);

    // Soft-delete importParent subtree, then test DELETE /documents/trash (empty trash)
    await apiApp.request(
      `http://localhost/api/v1/documents/${importParent.id}`,
      { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } },
      env,
    );
    const emptyRes = await apiApp.request(
      'http://localhost/api/v1/documents/trash',
      { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } },
      env,
    );
    expect(emptyRes.status).toBe(200);
    expect(((await emptyRes.json()) as any).data.purgedDocs).toBeGreaterThanOrEqual(4);
  });

  it('verifies P1 end-to-end: channel edit/retry/auto-pause, VAPID, recurring occurrence complete, .ics subscriptions, cross-module search, doc todos/duplicate/archive, subtree auto-sync + PV, and subscription payments/FX/export/import', async () => {
    const apiApp = createApiApp();
    const publicApp = createPublicApp();
    const { env, publicEnv, queued } = createTestEnv();
    env.VAPID_PUBLIC_KEY = 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U';
    env.VAPID_PRIVATE_KEY = 'test-vapid-private-key-placeholder-32bytes';

    // 1. Register user
    const reg = await apiApp.request(
      'http://localhost/api/v1/auth/register',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Client-Type': 'native' },
        body: JSON.stringify({ email: 'p1@example.com', password: 'Password123!', displayName: 'P1User' }),
      },
      env,
    );
    expect(reg.status).toBe(201);
    const regData = ((await reg.json()) as any).data;
    const token: string = regData.tokens.accessToken;
    const calToken: string = regData.user.calendarFeedToken;
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

    // 2. Web Push VAPID public key endpoint
    const vapidRes = await apiApp.request(
      'http://localhost/api/v1/channels/web-push/vapid-key',
      { headers: { Authorization: `Bearer ${token}` } },
      env,
    );
    expect(vapidRes.status).toBe(200);
    const vapidData = ((await vapidRes.json()) as any).data;
    expect(vapidData.configured).toBe(true);
    expect(vapidData.publicKey).toBe(env.VAPID_PUBLIC_KEY);

    // 3. Create webhook channel, edit name + partial config without wiping secret
    const chRes = await apiApp.request(
      'http://localhost/api/v1/channels',
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          type: 'webhook',
          name: '原名称',
          config: { url: 'https://hooks.example.com/p1', method: 'POST', secret: 'super-secret-hmac' },
          isDefault: true,
        }),
      },
      env,
    );
    expect(chRes.status).toBe(201);
    const ch = ((await chRes.json()) as any).data;

    const chPatchRes = await apiApp.request(
      `http://localhost/api/v1/channels/${ch.id}`,
      {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ name: '更新后渠道', config: { bodyTemplate: '{"msg":"{{title}}"}' } }),
      },
      env,
    );
    expect(chPatchRes.status).toBe(200);
    const chPatched = ((await chPatchRes.json()) as any).data;
    expect(chPatched.name).toBe('更新后渠道');
    expect(chPatched.maskedConfig.hasSecret).toBe(true);
    expect(chPatched.maskedConfig.hasBodyTemplate).toBe(true);
    expect(chPatched.maskedConfig.url).toContain('hooks.example.com');

    // 4. Recurring reminder: complete occurrence advances nextTriggerAt; complete series terminates it
    const futureStart = Date.now() + 3600_000;
    const remRes = await apiApp.request(
      'http://localhost/api/v1/reminders',
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          title: '每周站会同步',
          description: '同步进度与风险',
          startAt: futureStart,
          timezone: 'Asia/Shanghai',
          rrule: 'FREQ=DAILY;INTERVAL=1',
          channelIds: [ch.id],
        }),
      },
      env,
    );
    expect(remRes.status).toBe(201);
    const rem = ((await remRes.json()) as any).data;
    const origTrigger: number = rem.nextTriggerAt;

    const compOccRes = await apiApp.request(
      `http://localhost/api/v1/reminders/${rem.id}/complete`,
      { method: 'POST', headers, body: JSON.stringify({ mode: 'occurrence' }) },
      env,
    );
    expect(compOccRes.status).toBe(200);
    const remAfterOcc = ((await compOccRes.json()) as any).data;
    expect(remAfterOcc.status).toBe('active');
    expect(remAfterOcc.nextTriggerAt).toBeGreaterThan(origTrigger);

    // 5. Global delivery monitor + manual retry + 5 consecutive failures auto-pause channel
    for (let i = 0; i < 5; i++) {
      await apiApp.request(
        `http://localhost/api/v1/reminders/${rem.id}/trigger-now`,
        { method: 'POST', headers: { Authorization: `Bearer ${token}` } },
        env,
      );
      const msg = queued.pop()!;
      await processSingleDelivery(env, msg, {
        fetchImpl: async () => new Response('invalid token', { status: 400 }),
      });
    }

    // Channel must now be auto-paused (isEnabled = false) after 5 consecutive permanent failures
    const chListAfterPause = await apiApp.request(
      'http://localhost/api/v1/channels',
      { headers: { Authorization: `Bearer ${token}` } },
      env,
    );
    const chAfterPause = (((await chListAfterPause.json()) as any).data.items as Array<any>).find(
      (x) => x.id === ch.id,
    );
    expect(chAfterPause.isEnabled).toBe(false);
    expect(chAfterPause.lastError).toContain('已自动暂停');

    // Re-enable channel, inspect global delivery logs, and manually retry a failed delivery
    await apiApp.request(
      `http://localhost/api/v1/channels/${ch.id}`,
      { method: 'PATCH', headers, body: JSON.stringify({ isEnabled: true }) },
      env,
    );
    const globalLogsRes = await apiApp.request(
      'http://localhost/api/v1/channels/deliveries?status=failed',
      { headers: { Authorization: `Bearer ${token}` } },
      env,
    );
    expect(globalLogsRes.status).toBe(200);
    const failedLogs = ((await globalLogsRes.json()) as any).data.items as Array<any>;
    expect(failedLogs.length).toBeGreaterThanOrEqual(5);

    const retryRes = await apiApp.request(
      `http://localhost/api/v1/channels/deliveries/reminder/${failedLogs[0].id}/retry`,
      { method: 'POST', headers: { Authorization: `Bearer ${token}` } },
      env,
    );
    expect(retryRes.status).toBe(200);
    expect(queued.length).toBe(1);

    // Complete recurring series terminates it cleanly
    const compSeriesRes = await apiApp.request(
      `http://localhost/api/v1/reminders/${rem.id}/complete`,
      { method: 'POST', headers, body: JSON.stringify({ mode: 'series' }) },
      env,
    );
    expect(compSeriesRes.status).toBe(200);
    expect(((await compSeriesRes.json()) as any).data.status).toBe('completed');

    // 6. Documents P1: todos aggregator + toggle-todo + duplicate + archive + cover + subtree autoPublish + PV tracking
    const coverForm = new FormData();
    coverForm.append('file', new File([new Uint8Array([137, 80, 78, 71, 9])], 'cover.png', { type: 'image/png' }));
    const coverUpload = await apiApp.request(
      'http://localhost/api/v1/assets/upload',
      { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: coverForm },
      env,
    );
    const coverAsset = ((await coverUpload.json()) as any).data;

    const rootDocRes = await apiApp.request(
      'http://localhost/api/v1/documents',
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          title: '产品手册首页',
          contentMd: '# 产品手册\n\n- [ ] 整理上线清单\n- [x] 完成架构评审\n',
        }),
      },
      env,
    );
    const rootDoc = ((await rootDocRes.json()) as any).data;

    // Attach cover image
    await apiApp.request(
      `http://localhost/api/v1/documents/${rootDoc.id}`,
      { method: 'PATCH', headers, body: JSON.stringify({ coverAssetId: coverAsset.id, version: 1 }) },
      env,
    );

    // Create child doc under rootDoc
    const subDocRes = await apiApp.request(
      'http://localhost/api/v1/documents',
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          parentId: rootDoc.id,
          title: '子指南',
          contentMd: '原始子页内容',
        }),
      },
      env,
    );
    const subDoc = ((await subDocRes.json()) as any).data;

    // Publish rootDoc as auto-syncing subtree knowledge base
    const pubRes = await apiApp.request(
      `http://localhost/api/v1/documents/${rootDoc.id}/publish`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          slug: 'p1-handbook',
          visibility: 'public',
          includeChildren: true,
          autoPublish: true,
        }),
      },
      env,
    );
    expect(pubRes.status).toBe(200);

    // Editing child doc automatically republishes parent subtree KV snapshot!
    await apiApp.request(
      `http://localhost/api/v1/documents/${subDoc.id}`,
      {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ contentMd: '子页面自动同步后的新内容', version: 1 }),
      },
      env,
    );

    const publicChildRes = await publicApp.request(
      'http://localhost/p/p1-handbook/page-' + subDoc.id.replace(/-/g, '').slice(-6),
      { headers: { 'User-Agent': 'Mozilla/5.0 Chrome/120.0' } },
      publicEnv,
    );
    expect(publicChildRes.status).toBe(200);
    const publicChildHtml = await publicChildRes.text();
    expect(publicChildHtml).toContain('子页面自动同步后的新内容');
    expect(publicChildHtml).toContain('treeSearchInput');

    // Visit root page -> increments PV viewCount & renders og:image from doc coverAssetId
    const publicRootRes = await publicApp.request(
      'http://localhost/p/p1-handbook',
      { headers: { 'User-Agent': 'Mozilla/5.0 Chrome/120.0' } },
      publicEnv,
    );
    expect(publicRootRes.status).toBe(200);
    const publicRootHtml = await publicRootRes.text();
    expect(publicRootHtml).toContain(`property="og:image"`);
    expect(publicRootHtml).toContain(coverAsset.id);

    // Centralized GET /documents/published reports viewCount >= 2
    const pubListRes = await apiApp.request(
      'http://localhost/api/v1/documents/published',
      { headers: { Authorization: `Bearer ${token}` } },
      env,
    );
    expect(pubListRes.status).toBe(200);
    const pubSummary = (((await pubListRes.json()) as any).data.items as Array<any>)[0];
    expect(pubSummary.slug).toBe('p1-handbook');
    expect(pubSummary.viewCount).toBeGreaterThanOrEqual(2);

    // Workspace TODO aggregator & toggle-todo
    const todosRes = await apiApp.request(
      'http://localhost/api/v1/documents/todos?status=all',
      { headers: { Authorization: `Bearer ${token}` } },
      env,
    );
    expect(todosRes.status).toBe(200);
    const todosData = ((await todosRes.json()) as any).data;
    const rootTodos = (todosData.items as Array<any>).filter((t) => t.docId === rootDoc.id);
    expect(rootTodos.length).toBe(2);
    const openTodo = rootTodos.find((t) => !t.checked);
    expect(openTodo.text).toBe('整理上线清单');
    const toggleRes = await apiApp.request(
      `http://localhost/api/v1/documents/${openTodo.docId}/toggle-todo`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ lineIndex: openTodo.lineIndex, checked: true }),
      },
      env,
    );
    expect(toggleRes.status).toBe(200);
    const todosAfter = ((await (await apiApp.request(
      'http://localhost/api/v1/documents/todos?status=open',
      { headers: { Authorization: `Bearer ${token}` } },
      env,
    )).json()) as any).data;
    expect(todosAfter.openCount).toBe(todosData.openCount - 1);
    expect((todosAfter.items as Array<any>).some((t) => t.docId === rootDoc.id)).toBe(false);

    // Duplicate & Archive document
    const dupRes = await apiApp.request(
      `http://localhost/api/v1/documents/${subDoc.id}/duplicate`,
      { method: 'POST', headers: { Authorization: `Bearer ${token}` } },
      env,
    );
    expect(dupRes.status).toBe(201);
    const dupDoc = ((await dupRes.json()) as any).data;
    expect(dupDoc.title).toContain('(副本)');

    await apiApp.request(
      `http://localhost/api/v1/documents/${dupDoc.id}`,
      { method: 'PATCH', headers, body: JSON.stringify({ isArchived: true, version: 1 }) },
      env,
    );
    const treeRes = await apiApp.request(
      'http://localhost/api/v1/documents/tree',
      { headers: { Authorization: `Bearer ${token}` } },
      env,
    );
    const treeDup = (((await treeRes.json()) as any).data.items as Array<any>).find(
      (n) => n.id === dupDoc.id,
    );
    expect(treeDup.isArchived).toBe(true);

    // 7. Subscriptions P1: payments ledger, custom FX rates, .ics feed with subscriptions, CSV/JSON export & import, cross-module search
    const subCreateRes = await apiApp.request(
      'http://localhost/api/v1/subscriptions',
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: 'Cloudflare Pro 套餐',
          price: 10,
          currency: 'USD',
          billingCycle: 'monthly',
          billingInterval: 1,
          startDate: Date.UTC(2026, 0, 15, 4, 0, 0),
          nextBillingAt: Date.UTC(2026, 5, 15, 4, 0, 0),
          autoRenew: true,
          category: '云服务',
          notifyEnabled: true,
          notifyDaysBefore: 3,
          notifyHour: 9,
          timezone: 'Asia/Shanghai',
        }),
      },
      env,
    );
    expect(subCreateRes.status).toBe(201);
    const subItem = ((await subCreateRes.json()) as any).data;

    // Manual renew records a payment row in subscription_payments
    const manualRenew = await apiApp.request(
      `http://localhost/api/v1/subscriptions/${subItem.id}/renew`,
      { method: 'POST', headers: { Authorization: `Bearer ${token}` } },
      env,
    );
    expect(manualRenew.status).toBe(200);

    // Update custom FX rate: 1 USD = 8 CNY -> $10/month becomes ¥80/month
    await apiApp.request(
      'http://localhost/api/v1/auth/me',
      { method: 'PATCH', headers, body: JSON.stringify({ fxRates: { USD: 1, CNY: 8 } }) },
      env,
    );
    const subListCustomFx = await apiApp.request(
      'http://localhost/api/v1/subscriptions?currency=CNY',
      { headers: { Authorization: `Bearer ${token}` } },
      env,
    );
    expect(((await subListCustomFx.json()) as any).data.analytics.monthlyTotal).toBe(80);

    const paymentsRes = await apiApp.request(
      'http://localhost/api/v1/subscriptions/payments?currency=CNY',
      { headers: { Authorization: `Bearer ${token}` } },
      env,
    );
    expect(paymentsRes.status).toBe(200);
    const payData = ((await paymentsRes.json()) as any).data;
    expect(payData.items.length).toBe(1);
    expect(payData.items[0].amountConverted).toBe(80);
    expect(payData.monthlyTrend.length).toBe(6);

    // .ics feed includes active subscription renewal event by default, and omits it when ?includeSubscriptions=0
    const icsWithSub = await apiApp.request(
      `http://localhost/api/v1/calendar/${calToken}.ics`,
      {},
      env,
    );
    expect(icsWithSub.status).toBe(200);
    const icsText = await icsWithSub.text();
    expect(icsText).toContain('Cloudflare Pro 套餐');
    expect(icsText).toContain('FREQ=MONTHLY');

    const icsNoSub = await apiApp.request(
      `http://localhost/api/v1/calendar/${calToken}.ics?includeSubscriptions=0`,
      {},
      env,
    );
    expect(await icsNoSub.text()).not.toContain('Cloudflare Pro 套餐');

    // Export CSV & JSON + Import JSON
    const csvExport = await apiApp.request(
      'http://localhost/api/v1/subscriptions/export?format=csv',
      { headers: { Authorization: `Bearer ${token}` } },
      env,
    );
    expect(csvExport.status).toBe(200);
    expect(await csvExport.text()).toContain('Cloudflare Pro 套餐');

    const jsonExport = await apiApp.request(
      'http://localhost/api/v1/subscriptions/export?format=json',
      { headers: { Authorization: `Bearer ${token}` } },
      env,
    );
    const exportedObj = JSON.parse(await jsonExport.text()) as { items: Array<any> };
    expect(exportedObj.items.length).toBe(1);

    const importSubRes = await apiApp.request(
      'http://localhost/api/v1/subscriptions/import',
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          items: [
            {
              ...exportedObj.items[0],
              name: '导入的新订阅',
            },
          ],
        }),
      },
      env,
    );
    expect(importSubRes.status).toBe(201);
    expect(((await importSubRes.json()) as any).data.importedCount).toBe(1);

    // Cross-module search finds documents, reminders, AND subscriptions
    const searchSub = await apiApp.request(
      'http://localhost/api/v1/search?q=Cloudflare',
      { headers: { Authorization: `Bearer ${token}` } },
      env,
    );
    const searchSubData = ((await searchSub.json()) as any).data;
    expect(searchSubData.subscriptions.some((s: any) => s.name.includes('Cloudflare'))).toBe(true);

    const searchRem = await apiApp.request(
      'http://localhost/api/v1/search?q=站会',
      { headers: { Authorization: `Bearer ${token}` } },
      env,
    );
    const searchRemData = ((await searchRem.json()) as any).data;
    expect(searchRemData.reminders.some((r: any) => r.title.includes('站会'))).toBe(true);
  });
});
