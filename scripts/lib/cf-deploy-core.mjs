/**
 * Core Cloudflare API v4 provisioning, Wrangler config generation, and Custom Domain orchestration.
 * Pure Node.js ESM with injectable `fetchImpl` for deterministic unit testing.
 */

const CF_API_BASE = 'https://api.cloudflare.com/client/v4';

export function normalizeHostname(raw) {
  if (!raw) return '';
  return String(raw)
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .replace(/\.$/, '')
    .toLowerCase();
}

export function normalizePrefix(raw) {
  const cleaned = String(raw || 'docat')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return cleaned || 'docat';
}

/**
 * Finds the best (longest suffix) Cloudflare Zone matching `hostname`, or `null` if hosted externally.
 */
export function matchCloudflareZone(hostname, zones) {
  const host = normalizeHostname(hostname);
  if (!host || !Array.isArray(zones)) return null;

  let best = null;
  for (const z of zones) {
    const zName = normalizeHostname(z.name);
    if (!zName) continue;
    if (host === zName || host.endsWith(`.${zName}`)) {
      if (!best || zName.length > normalizeHostname(best.name).length) {
        best = z;
      }
    }
  }
  return best;
}

export function createCloudflareClient({ apiToken, accountId, fetchImpl = fetch }) {
  if (!apiToken) throw new Error('Missing CLOUDFLARE_API_TOKEN');
  if (!accountId) throw new Error('Missing CLOUDFLARE_ACCOUNT_ID');

  async function request(method, path, body, { allowStatuses = [] } = {}) {
    const res = await fetchImpl(`${CF_API_BASE}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${apiToken}`,
        'Content-Type': 'application/json',
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });

    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }

    if (allowStatuses.includes(res.status)) {
      return { status: res.status, ok: res.ok, json };
    }

    if (!res.ok || (json && json.success === false)) {
      const errMsg =
        json?.errors?.map((e) => `[${e.code}] ${e.message}`).join('; ') ||
        text ||
        `HTTP ${res.status}`;
      const err = new Error(`Cloudflare API ${method} ${path} failed (${res.status}): ${errMsg}`);
      err.status = res.status;
      err.errors = json?.errors ?? [];
      throw err;
    }

    return { status: res.status, ok: true, json };
  }

  return {
    accountId,

    async ensureD1Database(name) {
      const list = await request(
        'GET',
        `/accounts/${accountId}/d1/database?name=${encodeURIComponent(name)}`,
      );
      const found = (list.json?.result ?? []).find((d) => d.name === name);
      if (found) {
        return { uuid: found.uuid, name: found.name, created: false };
      }
      const created = await request('POST', `/accounts/${accountId}/d1/database`, { name });
      return { uuid: created.json.result.uuid, name: created.json.result.name, created: true };
    },

    async ensureR2Bucket(name) {
      const check = await request(
        'GET',
        `/accounts/${accountId}/r2/buckets/${encodeURIComponent(name)}`,
        undefined,
        { allowStatuses: [404] },
      );
      if (check.status === 200) {
        return { name, created: false };
      }
      await request('POST', `/accounts/${accountId}/r2/buckets`, { name });
      return { name, created: true };
    },

    async ensureKvNamespace(title) {
      let page = 1;
      while (page <= 10) {
        const list = await request(
          'GET',
          `/accounts/${accountId}/storage/kv/namespaces?per_page=100&page=${page}`,
        );
        const items = list.json?.result ?? [];
        const found = items.find((ns) => ns.title === title);
        if (found) {
          return { id: found.id, title: found.title, created: false };
        }
        const totalPages = list.json?.result_info?.total_pages ?? 1;
        if (page >= totalPages) break;
        page++;
      }
      const created = await request('POST', `/accounts/${accountId}/storage/kv/namespaces`, {
        title,
      });
      return { id: created.json.result.id, title: created.json.result.title, created: true };
    },

    async ensureQueue(queueName) {
      const list = await request('GET', `/accounts/${accountId}/queues`);
      const items = list.json?.result ?? [];
      const found = items.find((q) => q.queue_name === queueName);
      if (found) {
        return { queueId: found.queue_id, queueName: found.queue_name, created: false };
      }
      const created = await request('POST', `/accounts/${accountId}/queues`, {
        queue_name: queueName,
      });
      return {
        queueId: created.json.result.queue_id,
        queueName: created.json.result.queue_name,
        created: true,
      };
    },

    async ensurePagesProject(projectName) {
      const check = await request(
        'GET',
        `/accounts/${accountId}/pages/projects/${encodeURIComponent(projectName)}`,
        undefined,
        { allowStatuses: [404] },
      );

      let created = false;
      let subdomain = `${projectName}.pages.dev`;

      if (check.status === 404) {
        const res = await request('POST', `/accounts/${accountId}/pages/projects`, {
          name: projectName,
          production_branch: 'main',
        });
        created = true;
        subdomain = res.json?.result?.subdomain || subdomain;
      } else {
        subdomain = check.json?.result?.subdomain || subdomain;
      }

      return { projectName, subdomain, created };
    },

    async updatePagesServiceBindings(projectName, { apiWorkerName, publicWorkerName }) {
      await request(
        'PATCH',
        `/accounts/${accountId}/pages/projects/${encodeURIComponent(projectName)}`,
        {
          deployment_configs: {
            production: {
              compatibility_date: '2025-03-01',
              compatibility_flags: ['nodejs_compat'],
              services: {
                API_WORKER: { service: apiWorkerName, environment: 'production' },
                PUBLIC_WORKER: { service: publicWorkerName, environment: 'production' },
              },
            },
          },
        },
      );
    },

    async listActiveZones() {
      const zones = [];
      let page = 1;
      while (page <= 10) {
        const res = await request(
          'GET',
          `/zones?account.id=${encodeURIComponent(accountId)}&status=active&per_page=50&page=${page}`,
          undefined,
          { allowStatuses: [403] },
        );
        if (res.status === 403) {
          // Token does not have Zone:Read; treat all custom domains as external DNS
          return { zones: [], permissionLimited: true };
        }
        zones.push(...(res.json?.result ?? []));
        const totalPages = res.json?.result_info?.total_pages ?? 1;
        if (page >= totalPages) break;
        page++;
      }
      return { zones, permissionLimited: false };
    },

    async upsertCloudflareCname(zoneId, hostname, target, proxied = true) {
      const existing = await request(
        'GET',
        `/zones/${zoneId}/dns_records?name=${encodeURIComponent(hostname)}`,
      );
      const records = existing.json?.result ?? [];
      const match = records.find((r) => r.type === 'CNAME' || r.type === 'A' || r.type === 'AAAA');

      if (match) {
        if (match.type === 'CNAME' && normalizeHostname(match.content) === normalizeHostname(target)) {
          return { action: 'unchanged', recordId: match.id };
        }
        const updated = await request('PATCH', `/zones/${zoneId}/dns_records/${match.id}`, {
          type: 'CNAME',
          name: hostname,
          content: target,
          proxied,
          ttl: 1,
        });
        return { action: 'updated', recordId: updated.json.result.id };
      }

      const created = await request('POST', `/zones/${zoneId}/dns_records`, {
        type: 'CNAME',
        name: hostname,
        content: target,
        proxied,
        ttl: 1,
      });
      return { action: 'created', recordId: created.json.result.id };
    },

    /**
     * Binds a custom domain to Cloudflare Pages.
     * Works natively for BOTH Cloudflare-hosted domains AND external non-Cloudflare DNS domains!
     */
    async bindPagesCustomDomain(projectName, hostname, pagesSubdomain, zones) {
      const domain = normalizeHostname(hostname);
      const list = await request(
        'GET',
        `/accounts/${accountId}/pages/projects/${encodeURIComponent(projectName)}/domains`,
      );
      const existing = (list.json?.result ?? []).find((d) => normalizeHostname(d.name) === domain);

      if (!existing) {
        await request(
          'POST',
          `/accounts/${accountId}/pages/projects/${encodeURIComponent(projectName)}/domains`,
          { name: domain },
        );
      }

      const detailRes = await request(
        'GET',
        `/accounts/${accountId}/pages/projects/${encodeURIComponent(projectName)}/domains/${encodeURIComponent(domain)}`,
      );
      const detail = detailRes.json?.result ?? { name: domain, status: 'pending' };

      const matchedZone = matchCloudflareZone(domain, zones);
      if (matchedZone) {
        try {
          const dns = await this.upsertCloudflareCname(matchedZone.id, domain, pagesSubdomain, true);
          return {
            domain,
            target: pagesSubdomain,
            mode: 'cloudflare_zone',
            zoneName: matchedZone.name,
            dnsAction: dns.action,
            status: detail.status,
            validationRecords: [],
          };
        } catch (err) {
          // Token lacks DNS:Edit — still bound on Pages, provide CNAME instructions
          return {
            domain,
            target: pagesSubdomain,
            mode: 'cloudflare_zone_manual_dns',
            zoneName: matchedZone.name,
            dnsError: err.message,
            status: detail.status,
            validationRecords: buildExternalRecords(domain, pagesSubdomain, detail),
          };
        }
      }

      // External non-Cloudflare DNS provider (Aliyun / DNSPod / Namecheap / GoDaddy etc.)
      return {
        domain,
        target: pagesSubdomain,
        mode: 'external_dns',
        zoneName: null,
        status: detail.status,
        validationRecords: buildExternalRecords(domain, pagesSubdomain, detail),
      };
    },

    /**
     * Binds an optional dedicated custom domain to a Cloudflare Worker (API or Public Site).
     * - Cloudflare-hosted zone: native Workers Custom Domain (auto DNS + SSL)
     * - External DNS + `saasZoneId`: Cloudflare for SaaS Custom Hostname
     * - External DNS without SaaS: returns graceful advisory (unified CUSTOM_DOMAIN already serves it!)
     */
    async bindWorkerCustomDomain({ serviceName, hostname, zones, saasZoneId }) {
      const domain = normalizeHostname(hostname);
      const matchedZone = matchCloudflareZone(domain, zones);

      if (matchedZone) {
        await request('PUT', `/accounts/${accountId}/workers/domains`, {
          environment: 'production',
          hostname: domain,
          service: serviceName,
          zone_id: matchedZone.id,
        });
        return {
          domain,
          serviceName,
          mode: 'workers_custom_domain',
          zoneName: matchedZone.name,
          status: 'active',
          validationRecords: [],
        };
      }

      if (saasZoneId) {
        const list = await request(
          'GET',
          `/zones/${saasZoneId}/custom_hostnames?hostname=${encodeURIComponent(domain)}`,
        );
        let item = (list.json?.result ?? []).find((h) => normalizeHostname(h.hostname) === domain);
        if (!item) {
          const created = await request('POST', `/zones/${saasZoneId}/custom_hostnames`, {
            hostname: domain,
            ssl: {
              method: 'txt',
              type: 'dv',
              settings: { min_tls_version: '1.2' },
            },
          });
          item = created.json?.result;
        }

        const records = [];
        if (item?.ownership_verification?.name && item?.ownership_verification?.value) {
          records.push({
            type: 'TXT',
            name: item.ownership_verification.name,
            value: item.ownership_verification.value,
            purpose: 'Cloudflare for SaaS 域名所有权验证',
          });
        }
        for (const vr of item?.ssl?.validation_records ?? []) {
          if (vr.txt_name && vr.txt_value) {
            records.push({
              type: 'TXT',
              name: vr.txt_name,
              value: vr.txt_value,
              purpose: 'SSL 证书签发验证',
            });
          }
        }
        return {
          domain,
          serviceName,
          mode: 'cloudflare_for_saas',
          zoneName: null,
          status: item?.status ?? 'pending',
          validationRecords: records,
        };
      }

      return {
        domain,
        serviceName,
        mode: 'external_unsupported_direct_worker',
        zoneName: null,
        status: 'skipped',
        warning:
          'Cloudflare Workers 独立自定义域名仅支持托管在 Cloudflare 的域名（或配置 CF_SAAS_ZONE_ID 启用 Cloudflare for SaaS）。建议直接使用统一的 CUSTOM_DOMAIN（通过 Pages Service Bindings 自动代理 /api/* 与 /p/*，支持任意外部 DNS 服务商且零额外费用）。',
        validationRecords: [],
      };
    },
  };
}

function buildExternalRecords(domain, pagesSubdomain, detail) {
  const records = [
    {
      type: 'CNAME',
      name: domain,
      value: pagesSubdomain,
      purpose: '将自定义域名指向 Cloudflare Pages 统一入口（含 Web + API + 公开页）',
    },
  ];
  const vd = detail?.validation_data;
  if (vd?.txt_name && vd?.txt_value) {
    records.push({
      type: 'TXT',
      name: vd.txt_name,
      value: vd.txt_value,
      purpose: 'SSL 证书域名归属验证（验证通过后可保留）',
    });
  }
  return records;
}

function tomlStr(val) {
  return JSON.stringify(String(val ?? ''));
}

export function generateApiWranglerToml({
  workerName,
  environment,
  appBaseUrl,
  publicBaseUrl,
  corsOrigin,
  githubRedirectUri,
  d1Name,
  d1Id,
  r2BucketName,
  kvId,
  enableQueues,
  queueName,
  dlqName,
}) {
  const lines = [
    `name = ${tomlStr(workerName)}`,
    `main = "src/index.ts"`,
    `compatibility_date = "2025-03-01"`,
    `compatibility_flags = ["nodejs_compat"]`,
    ``,
    `[vars]`,
    `ENVIRONMENT = ${tomlStr(environment)}`,
    `APP_BASE_URL = ${tomlStr(appBaseUrl)}`,
    `PUBLIC_BASE_URL = ${tomlStr(publicBaseUrl)}`,
    `CORS_ORIGIN = ${tomlStr(corsOrigin)}`,
    ...(githubRedirectUri ? [`GITHUB_REDIRECT_URI = ${tomlStr(githubRedirectUri)}`] : []),
    ``,
    `[triggers]`,
    `crons = ["* * * * *"]`,
    ``,
    `[[d1_databases]]`,
    `binding = "DB"`,
    `database_name = ${tomlStr(d1Name)}`,
    `database_id = ${tomlStr(d1Id)}`,
    `migrations_dir = "../../packages/db/migrations"`,
    ``,
    `[[r2_buckets]]`,
    `binding = "BUCKET"`,
    `bucket_name = ${tomlStr(r2BucketName)}`,
    ``,
    `[[kv_namespaces]]`,
    `binding = "PUBLIC_KV"`,
    `id = ${tomlStr(kvId)}`,
  ];

  if (enableQueues && queueName) {
    lines.push(
      ``,
      `[[queues.producers]]`,
      `binding = "NOTIFY_QUEUE"`,
      `queue = ${tomlStr(queueName)}`,
      ``,
      `[[queues.consumers]]`,
      `queue = ${tomlStr(queueName)}`,
      `max_batch_size = 10`,
      `max_batch_timeout = 5`,
      `max_retries = 5`,
      ...(dlqName ? [`dead_letter_queue = ${tomlStr(dlqName)}`] : []),
    );
  }

  return `${lines.join('\n')}\n`;
}

export function generatePublicWranglerToml({
  workerName,
  environment,
  siteName,
  appBaseUrl,
  publicBaseUrl,
  d1Name,
  d1Id,
  r2BucketName,
  kvId,
}) {
  return [
    `name = ${tomlStr(workerName)}`,
    `main = "src/index.ts"`,
    `compatibility_date = "2025-03-01"`,
    `compatibility_flags = ["nodejs_compat"]`,
    ``,
    `[vars]`,
    `ENVIRONMENT = ${tomlStr(environment)}`,
    `SITE_NAME = ${tomlStr(siteName)}`,
    `APP_BASE_URL = ${tomlStr(appBaseUrl)}`,
    `PUBLIC_BASE_URL = ${tomlStr(publicBaseUrl)}`,
    ``,
    `[[d1_databases]]`,
    `binding = "DB"`,
    `database_name = ${tomlStr(d1Name)}`,
    `database_id = ${tomlStr(d1Id)}`,
    ``,
    `[[r2_buckets]]`,
    `binding = "BUCKET"`,
    `bucket_name = ${tomlStr(r2BucketName)}`,
    ``,
    `[[kv_namespaces]]`,
    `binding = "PUBLIC_KV"`,
    `id = ${tomlStr(kvId)}`,
    ``,
  ].join('\n');
}

export function generateWebPagesWranglerToml({
  pagesProjectName,
  apiWorkerName,
  publicWorkerName,
}) {
  return [
    `name = ${tomlStr(pagesProjectName)}`,
    `compatibility_date = "2025-03-01"`,
    `compatibility_flags = ["nodejs_compat"]`,
    `pages_build_output_dir = "dist"`,
    ``,
    `[[services]]`,
    `binding = "API_WORKER"`,
    `service = ${tomlStr(apiWorkerName)}`,
    ``,
    `[[services]]`,
    `binding = "PUBLIC_WORKER"`,
    `service = ${tomlStr(publicWorkerName)}`,
    ``,
  ].join('\n');
}

export function buildDeploymentSummaryMarkdown({
  environment,
  appBaseUrl,
  publicBaseUrl,
  pagesSubdomain,
  resources,
  domainResults,
  enableQueues,
}) {
  const lines = [
    `## 🚀 Docat Cloudflare 全栈部署完成（\`${environment}\`）`,
    ``,
    `### 访问地址`,
    `- **主应用入口**：${appBaseUrl}`,
    `- **公开文档入口**：${publicBaseUrl}/p/<slug>`,
    `- **Cloudflare Pages 默认地址**：https://${pagesSubdomain}`,
    ``,
    `### 自动创建 / 复用的 Cloudflare 资源`,
    `| 资源类型 | 名称 | 标识 / 状态 |`,
    `| :--- | :--- | :--- |`,
    `| D1 数据库 | \`${resources.d1.name}\` | \`${resources.d1.uuid}\` (${resources.d1.created ? '新建' : '复用'}) |`,
    `| R2 存储桶 | \`${resources.r2.name}\` | ${resources.r2.created ? '新建' : '复用'} |`,
    `| KV 命名空间 | \`${resources.kv.title}\` | \`${resources.kv.id}\` (${resources.kv.created ? '新建' : '复用'}) |`,
    `| API Worker | \`${resources.apiWorkerName}\` | 已部署 + Cron 每分钟触发 |`,
    `| Public Worker | \`${resources.publicWorkerName}\` | 已部署（SSR + Sitemap） |`,
    `| Pages 项目 | \`${resources.pagesProjectName}\` | 已部署（含 Service Bindings 网关） |`,
    `| Queues 推送队列 | ${enableQueues && resources.queue ? `\`${resources.queue.queueName}\`` : '已关闭（Cron 直发兜底模式）'} | ${enableQueues && resources.queue ? (resources.queue.created ? '新建' : '复用') : '未启用'} |`,
  ];

  if (domainResults.length > 0) {
    lines.push(``, `### 自定义域名配置结果`);
    for (const d of domainResults) {
      if (d.mode === 'cloudflare_zone') {
        lines.push(
          `- ✅ **\`${d.domain}\`**（托管在 Cloudflare Zone \`${d.zoneName}\`）：已绑定至 Pages，DNS CNAME -> \`${d.target}\`（\`${d.dnsAction}\`），当前状态 \`${d.status}\`。`,
        );
      } else if (d.mode === 'workers_custom_domain') {
        lines.push(
          `- ✅ **\`${d.domain}\`**（托管在 Cloudflare Zone \`${d.zoneName}\`）：已直接绑定为 Worker \`${d.serviceName}\` 自定义域名（DNS 与 SSL 自动生效）。`,
        );
      } else if (d.mode === 'external_dns' || d.mode === 'cloudflare_zone_manual_dns' || d.mode === 'cloudflare_for_saas') {
        lines.push(
          `- 🌐 **\`${d.domain}\`**（外部 DNS 服务商，已在 Cloudflare 完成域名绑定，状态 \`${d.status}\`）：`,
          `  请前往你的域名服务商（阿里云 / 腾讯云 DNSPod / Namecheap 等）添加以下 DNS 解析记录，生效后 Cloudflare 将自动签发 HTTPS 证书：`,
          ``,
          `  | 记录类型 | 主机记录 / 域名 | 记录值 | 说明 |`,
          `  | :--- | :--- | :--- | :--- |`,
        );
        for (const rec of d.validationRecords) {
          lines.push(`  | \`${rec.type}\` | \`${rec.name}\` | \`${rec.value}\` | ${rec.purpose} |`);
        }
        lines.push(``);
      } else if (d.warning) {
        lines.push(`- ⚠️ **\`${d.domain}\`**：${d.warning}`);
      }
    }
  }

  lines.push(
    ``,
    `### 首次部署后必做步骤`,
    `1. 访问 **${appBaseUrl}**，首个注册的账号将自动成为**系统管理员**（无需邀请码）。`,
    `2. 管理员登录后可在左侧 **「邀请码管理」** 生成一次性注册邀请码邀请其他成员。`,
    `3. 若启用了 GitHub 快捷登录，请确认 GitHub OAuth App 的 Callback URL 已设置为：\`${appBaseUrl}/api/v1/auth/oauth/github/callback\`。`,
  );

  return `${lines.join('\n')}\n`;
}
