import { describe, expect, it } from 'vitest';
import {
  buildDeploymentSummaryMarkdown,
  createCloudflareClient,
  generateApiWranglerToml,
  generatePublicWranglerToml,
  generateWebPagesWranglerToml,
  matchCloudflareZone,
  normalizeHostname,
} from '../lib/cf-deploy-core.mjs';

describe('Cloudflare Automated Deploy Core', () => {
  it('normalizes hostnames and matches longest Cloudflare Zone suffix', () => {
    expect(normalizeHostname('https://Notes.Example.COM/path')).toBe('notes.example.com');
    const zones = [
      { id: 'z1', name: 'example.com' },
      { id: 'z2', name: 'sub.example.com' },
    ];
    expect(matchCloudflareZone('a.sub.example.com', zones)?.id).toBe('z2');
    expect(matchCloudflareZone('docat.example.com', zones)?.id).toBe('z1');
    expect(matchCloudflareZone('notes.aliyun-external.cn', zones)).toBeNull();
  });

  it('provisions resources idempotently and handles both CF-hosted and external DNS domains', async () => {
    const requests = [];
    const mockFetch = async (url, init = {}) => {
      const u = new URL(String(url));
      const method = init.method || 'GET';
      const body = init.body ? JSON.parse(String(init.body)) : undefined;
      requests.push({ method, path: u.pathname + u.search, body });

      // D1 list -> empty, then create
      if (method === 'GET' && u.pathname.endsWith('/d1/database')) {
        return new Response(JSON.stringify({ success: true, result: [] }), { status: 200 });
      }
      if (method === 'POST' && u.pathname.endsWith('/d1/database')) {
        return new Response(
          JSON.stringify({ success: true, result: { uuid: 'd1-uuid-1', name: body.name } }),
          { status: 200 },
        );
      }

      // R2 check -> 404, then create
      if (method === 'GET' && u.pathname.includes('/r2/buckets/')) {
        return new Response(JSON.stringify({ success: false }), { status: 404 });
      }
      if (method === 'POST' && u.pathname.endsWith('/r2/buckets')) {
        return new Response(JSON.stringify({ success: true, result: { name: body.name } }), { status: 200 });
      }

      // KV list -> already exists
      if (method === 'GET' && u.pathname.endsWith('/storage/kv/namespaces')) {
        return new Response(
          JSON.stringify({
            success: true,
            result: [{ id: 'kv-existing-1', title: 'docat-public-kv-prod' }],
            result_info: { total_pages: 1 },
          }),
          { status: 200 },
        );
      }

      // Pages domains list -> empty; POST -> ok; GET detail -> returns TXT validation
      if (method === 'GET' && u.pathname.endsWith('/domains')) {
        return new Response(JSON.stringify({ success: true, result: [] }), { status: 200 });
      }
      if (method === 'POST' && u.pathname.endsWith('/domains')) {
        return new Response(JSON.stringify({ success: true, result: { name: body.name, status: 'pending' } }), {
          status: 200,
        });
      }
      if (method === 'GET' && u.pathname.includes('/domains/')) {
        return new Response(
          JSON.stringify({
            success: true,
            result: {
              name: decodeURIComponent(u.pathname.split('/').pop()),
              status: 'pending',
              validation_data: {
                method: 'txt',
                status: 'pending',
                txt_name: '_cf-custom-hostname.notes.external.cn',
                txt_value: 'verify-token-xyz',
              },
            },
          }),
          { status: 200 },
        );
      }

      // Cloudflare DNS lookup -> empty, then POST CNAME
      if (method === 'GET' && u.pathname.includes('/dns_records')) {
        return new Response(JSON.stringify({ success: true, result: [] }), { status: 200 });
      }
      if (method === 'POST' && u.pathname.includes('/dns_records')) {
        return new Response(JSON.stringify({ success: true, result: { id: 'dns-rec-1' } }), { status: 200 });
      }

      // Workers Custom Domain PUT
      if (method === 'PUT' && u.pathname.endsWith('/workers/domains')) {
        return new Response(JSON.stringify({ success: true, result: { id: 'wd-1' } }), { status: 200 });
      }

      return new Response(JSON.stringify({ success: true, result: {} }), { status: 200 });
    };

    const cf = createCloudflareClient({
      apiToken: 'test-token',
      accountId: 'acc-123',
      fetchImpl: mockFetch,
    });

    const d1 = await cf.ensureD1Database('docat-db-prod');
    expect(d1).toEqual({ uuid: 'd1-uuid-1', name: 'docat-db-prod', created: true });

    const r2 = await cf.ensureR2Bucket('docat-assets-prod');
    expect(r2).toEqual({ name: 'docat-assets-prod', created: true });

    const kv = await cf.ensureKvNamespace('docat-public-kv-prod');
    expect(kv).toEqual({ id: 'kv-existing-1', title: 'docat-public-kv-prod', created: false });

    const zones = [{ id: 'zone-cf-1', name: 'cf-domain.com' }];

    // 1) Cloudflare-hosted domain -> auto-creates proxied CNAME!
    const cfDomainRes = await cf.bindPagesCustomDomain(
      'docat-web-prod',
      'docat.cf-domain.com',
      'docat-web-prod.pages.dev',
      zones,
    );
    expect(cfDomainRes.mode).toBe('cloudflare_zone');
    expect(cfDomainRes.dnsAction).toBe('created');
    expect(
      requests.some(
        (r) =>
          r.method === 'POST' &&
          r.path === '/client/v4/zones/zone-cf-1/dns_records' &&
          r.body.type === 'CNAME' &&
          r.body.content === 'docat-web-prod.pages.dev' &&
          r.body.proxied === true,
      ),
    ).toBe(true);

    // 2) External non-Cloudflare DNS domain -> binds to Pages & returns CNAME + TXT instructions
    const extDomainRes = await cf.bindPagesCustomDomain(
      'docat-web-prod',
      'notes.external.cn',
      'docat-web-prod.pages.dev',
      zones,
    );
    expect(extDomainRes.mode).toBe('external_dns');
    expect(extDomainRes.validationRecords).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'CNAME', name: 'notes.external.cn', value: 'docat-web-prod.pages.dev' }),
        expect.objectContaining({ type: 'TXT', value: 'verify-token-xyz' }),
      ]),
    );

    // 3) Dedicated Worker domain on CF zone vs external without SaaS
    const workerCf = await cf.bindWorkerCustomDomain({
      serviceName: 'docat-api-prod',
      hostname: 'api.cf-domain.com',
      zones,
      saasZoneId: '',
    });
    expect(workerCf.mode).toBe('workers_custom_domain');

    const workerExt = await cf.bindWorkerCustomDomain({
      serviceName: 'docat-api-prod',
      hostname: 'api.external.cn',
      zones,
      saasZoneId: '',
    });
    expect(workerExt.mode).toBe('external_unsupported_direct_worker');
    expect(workerExt.warning).toContain('CUSTOM_DOMAIN');

    // Verify Markdown deployment summary includes DNS instructions for external domain
    const md = buildDeploymentSummaryMarkdown({
      environment: 'prod',
      appBaseUrl: 'https://notes.external.cn',
      publicBaseUrl: 'https://notes.external.cn',
      pagesSubdomain: 'docat-web-prod.pages.dev',
      resources: {
        d1,
        r2,
        kv,
        queue: null,
        apiWorkerName: 'docat-api-prod',
        publicWorkerName: 'docat-public-site-prod',
        pagesProjectName: 'docat-web-prod',
      },
      domainResults: [extDomainRes],
      enableQueues: false,
    });
    expect(md).toContain('notes.external.cn');
    expect(md).toContain('docat-web-prod.pages.dev');
    expect(md).toContain('verify-token-xyz');
  });

  it('generates valid Wrangler TOML files with and without Queues', () => {
    const apiWithQ = generateApiWranglerToml({
      workerName: 'docat-api-prod',
      environment: 'prod',
      appBaseUrl: 'https://notes.example.com',
      publicBaseUrl: 'https://notes.example.com',
      corsOrigin: 'https://notes.example.com',
      githubRedirectUri: 'https://notes.example.com/api/v1/auth/oauth/github/callback',
      d1Name: 'docat-db-prod',
      d1Id: 'd1-id-123',
      r2BucketName: 'docat-assets-prod',
      kvId: 'kv-id-456',
      enableQueues: true,
      queueName: 'docat-notify-queue-prod',
      dlqName: 'docat-notify-dlq-prod',
    });
    expect(apiWithQ).toContain('database_id = "d1-id-123"');
    expect(apiWithQ).toContain('binding = "NOTIFY_QUEUE"');
    expect(apiWithQ).toContain('dead_letter_queue = "docat-notify-dlq-prod"');

    const apiNoQ = generateApiWranglerToml({
      workerName: 'docat-api-prod',
      environment: 'prod',
      appBaseUrl: 'https://notes.example.com',
      publicBaseUrl: 'https://notes.example.com',
      corsOrigin: 'https://notes.example.com',
      githubRedirectUri: '',
      d1Name: 'docat-db-prod',
      d1Id: 'd1-id-123',
      r2BucketName: 'docat-assets-prod',
      kvId: 'kv-id-456',
      enableQueues: false,
      queueName: '',
      dlqName: '',
    });
    expect(apiNoQ).not.toContain('NOTIFY_QUEUE');

    const pubToml = generatePublicWranglerToml({
      workerName: 'docat-public-site-prod',
      environment: 'prod',
      siteName: 'Docat',
      appBaseUrl: 'https://notes.example.com',
      publicBaseUrl: 'https://notes.example.com',
      d1Name: 'docat-db-prod',
      d1Id: 'd1-id-123',
      r2BucketName: 'docat-assets-prod',
      kvId: 'kv-id-456',
    });
    expect(pubToml).toContain('SITE_NAME = "Docat"');

    const webToml = generateWebPagesWranglerToml({
      pagesProjectName: 'docat-web-prod',
      apiWorkerName: 'docat-api-prod',
      publicWorkerName: 'docat-public-site-prod',
    });
    expect(webToml).toContain('binding = "API_WORKER"');
    expect(webToml).toContain('service = "docat-api-prod"');
    expect(webToml).toContain('binding = "PUBLIC_WORKER"');
  });
});
