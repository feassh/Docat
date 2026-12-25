#!/usr/bin/env node
/**
 * Docat Cloudflare Full-Stack Automated Deployer (called by GitHub Actions or local CLI).
 *
 * Idempotently provisions D1, R2, KV, Queues, Workers, Pages (+ Service Bindings),
 * applies remote D1 migrations, syncs Worker secrets, and binds custom domains
 * (both Cloudflare-hosted zones AND external non-Cloudflare DNS domains).
 */

import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildDeploymentSummaryMarkdown,
  createCloudflareClient,
  generateApiWranglerToml,
  generatePublicWranglerToml,
  generateWebPagesWranglerToml,
  normalizeHostname,
  normalizePrefix,
} from './lib/cf-deploy-core.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = resolve(__dirname, '..');

function runCmd(cmd, args, { cwd = ROOT_DIR, input, env = process.env, maskInput = false } = {}) {
  console.log(`\n▶ ${cmd} ${args.join(' ')} (cwd: ${cwd})`);
  const result = spawnSync(cmd, args, {
    cwd,
    env,
    input,
    encoding: 'utf8',
    stdio: [input !== undefined ? 'pipe' : 'inherit', 'inherit', 'inherit'],
    shell: process.platform === 'win32',
  });
  if (result.status !== 0) {
    throw new Error(
      `Command failed (exit ${result.status}): ${cmd} ${args.join(' ')}${maskInput ? ' [stdin masked]' : ''}`,
    );
  }
}

function requireEnv(name) {
  const val = process.env[name]?.trim();
  if (!val) {
    throw new Error(`缺少必填环境变量/Secret: ${name}`);
  }
  return val;
}

async function main() {
  const apiToken = requireEnv('CLOUDFLARE_API_TOKEN');
  const accountId = requireEnv('CLOUDFLARE_ACCOUNT_ID');
  const jwtSecret = requireEnv('JWT_SECRET');
  const channelEncryptionKey = requireEnv('CHANNEL_ENCRYPTION_KEY');

  const environment = (process.env.DEPLOY_ENV || 'prod').trim().toLowerCase();
  const prefix = normalizePrefix(process.env.RESOURCE_PREFIX || 'docat');
  const enableQueues = String(process.env.ENABLE_QUEUES ?? 'true').toLowerCase() !== 'false';
  const siteName = (process.env.SITE_NAME || 'Docat').trim();

  const customDomain = normalizeHostname(process.env.CUSTOM_DOMAIN);
  const apiCustomDomain = normalizeHostname(process.env.API_CUSTOM_DOMAIN);
  const publicCustomDomain = normalizeHostname(process.env.PUBLIC_CUSTOM_DOMAIN);
  const saasZoneId = (process.env.CF_SAAS_ZONE_ID || '').trim();

  // Optional third-party integrations
  const githubClientId = (process.env.OAUTH_GITHUB_CLIENT_ID || '').trim();
  const githubClientSecret = (process.env.OAUTH_GITHUB_CLIENT_SECRET || '').trim();
  const resendApiKey = (process.env.RESEND_API_KEY || '').trim();
  const emailFrom = (process.env.EMAIL_FROM || '').trim();
  const vapidPublicKey = (process.env.VAPID_PUBLIC_KEY || '').trim();
  const vapidPrivateKey = (process.env.VAPID_PRIVATE_KEY || '').trim();
  const vapidSubject = (process.env.VAPID_SUBJECT || '').trim();

  const cf = createCloudflareClient({ apiToken, accountId });

  const d1Name = `${prefix}-db-${environment}`;
  const r2BucketName = `${prefix}-assets-${environment}`;
  const kvTitle = `${prefix}-public-kv-${environment}`;
  const queueName = `${prefix}-notify-queue-${environment}`;
  const dlqName = `${prefix}-notify-dlq-${environment}`;
  const apiWorkerName = `${prefix}-api-${environment}`;
  const publicWorkerName = `${prefix}-public-site-${environment}`;
  const pagesProjectName = `${prefix}-web-${environment}`;

  console.log(`\n=== 1/6 检查并自动创建 Cloudflare 资源 (${prefix} / ${environment}) ===`);
  const d1 = await cf.ensureD1Database(d1Name);
  console.log(`  D1: ${d1.name} (${d1.uuid}) [${d1.created ? '新建' : '复用'}]`);

  const r2 = await cf.ensureR2Bucket(r2BucketName);
  console.log(`  R2: ${r2.name} [${r2.created ? '新建' : '复用'}]`);

  const kv = await cf.ensureKvNamespace(kvTitle);
  console.log(`  KV: ${kv.title} (${kv.id}) [${kv.created ? '新建' : '复用'}]`);

  let queue = null;
  let actualEnableQueues = enableQueues;
  if (enableQueues) {
    try {
      await cf.ensureQueue(dlqName);
      queue = await cf.ensureQueue(queueName);
      console.log(`  Queues: ${queue.queueName} + ${dlqName} [${queue.created ? '新建' : '复用'}]`);
    } catch (err) {
      console.warn(
        `  ⚠️ Queues 创建失败（可能是当前账号未开通 Queues 权限或配额限制）：${err.message}`,
      );
      console.warn('  ↪ 自动降级为 Cron 直发模式（无需 Queue 绑定，后续开通后重新部署即可启用）');
      actualEnableQueues = false;
    }
  }

  // Ensure Pages project early so we know its `.pages.dev` subdomain for default URLs
  // (Service Bindings are attached after API & Public Workers are deployed in Steps 3 & 4)
  const pages = await cf.ensurePagesProject(pagesProjectName);
  console.log(`  Pages: ${pages.projectName} -> https://${pages.subdomain} [${pages.created ? '新建' : '复用'}]`);

  // Resolve active zones to know whether domains are Cloudflare-hosted or external DNS
  const { zones, permissionLimited } = await cf.listActiveZones();
  if (permissionLimited) {
    console.log('  ℹ️ API Token 未包含 Zone:Read 权限，自定义域名将按外部 DNS 模式绑定并输出解析指引。');
  }

  const primaryHost = customDomain || pages.subdomain;
  const appBaseUrl = `https://${primaryHost}`;

  // Determine whether API / Public use separate domains or unified Pages Service Binding domain
  const canUseSeparateApi =
    Boolean(apiCustomDomain) &&
    (Boolean(saasZoneId) || zones.some((z) => apiCustomDomain === z.name || apiCustomDomain.endsWith(`.${z.name}`)));
  const canUseSeparatePublic =
    Boolean(publicCustomDomain) &&
    (Boolean(saasZoneId) ||
      zones.some((z) => publicCustomDomain === z.name || publicCustomDomain.endsWith(`.${z.name}`)));

  const apiBaseUrl = canUseSeparateApi ? `https://${apiCustomDomain}` : appBaseUrl;
  const publicBaseUrl = canUseSeparatePublic ? `https://${publicCustomDomain}` : appBaseUrl;
  const githubRedirectUri = githubClientId
    ? `${apiBaseUrl}/api/v1/auth/oauth/github/callback`
    : '';

  const apiConfigPath = resolve(ROOT_DIR, 'apps/api/wrangler.deploy.toml');
  const publicConfigPath = resolve(ROOT_DIR, 'apps/public-site/wrangler.deploy.toml');
  const webWranglerPath = resolve(ROOT_DIR, 'apps/web/wrangler.toml');
  const originalWebWrangler = existsSync(webWranglerPath) ? readFileSync(webWranglerPath, 'utf8') : null;

  try {
    console.log('\n=== 2/6 生成临时 Wrangler 部署配置并执行 D1 远程迁移 ===');
    writeFileSync(
      apiConfigPath,
      generateApiWranglerToml({
        workerName: apiWorkerName,
        environment,
        appBaseUrl,
        publicBaseUrl,
        corsOrigin: appBaseUrl,
        githubRedirectUri,
        d1Name: d1.name,
        d1Id: d1.uuid,
        r2BucketName: r2.name,
        kvId: kv.id,
        enableQueues: actualEnableQueues,
        queueName,
        dlqName,
      }),
    );

    writeFileSync(
      publicConfigPath,
      generatePublicWranglerToml({
        workerName: publicWorkerName,
        environment,
        siteName,
        appBaseUrl,
        publicBaseUrl,
        d1Name: d1.name,
        d1Id: d1.uuid,
        r2BucketName: r2.name,
        kvId: kv.id,
      }),
    );

    const wranglerBin = resolve(ROOT_DIR, 'node_modules/.bin/wrangler');

    const wranglerEnv = {
      ...process.env,
      CI: 'true',
      CLOUDFLARE_API_TOKEN: apiToken,
      CLOUDFLARE_ACCOUNT_ID: accountId,
    };

    // Apply D1 migrations remotely
    runCmd(wranglerBin, ['d1', 'migrations', 'apply', d1.name, '--remote', '--config', 'wrangler.deploy.toml'], {
      cwd: resolve(ROOT_DIR, 'apps/api'),
      env: wranglerEnv,
    });

    console.log('\n=== 3/6 部署 Core API Worker 并同步 Secrets ===');
    runCmd(wranglerBin, ['deploy', '--config', 'wrangler.deploy.toml'], {
      cwd: resolve(ROOT_DIR, 'apps/api'),
      env: wranglerEnv,
    });

    const apiSecrets = {
      JWT_SECRET: jwtSecret,
      CHANNEL_ENCRYPTION_KEY: channelEncryptionKey,
      ...(resendApiKey ? { RESEND_API_KEY: resendApiKey } : {}),
      ...(emailFrom ? { EMAIL_FROM: emailFrom } : {}),
      ...(githubClientId ? { GITHUB_CLIENT_ID: githubClientId } : {}),
      ...(githubClientSecret ? { GITHUB_CLIENT_SECRET: githubClientSecret } : {}),
      ...(vapidPublicKey ? { VAPID_PUBLIC_KEY: vapidPublicKey } : {}),
      ...(vapidPrivateKey ? { VAPID_PRIVATE_KEY: vapidPrivateKey } : {}),
      ...(vapidSubject ? { VAPID_SUBJECT: vapidSubject } : {}),
    };
    runCmd(wranglerBin, ['secret', 'bulk', '--config', 'wrangler.deploy.toml'], {
      cwd: resolve(ROOT_DIR, 'apps/api'),
      env: wranglerEnv,
      input: JSON.stringify(apiSecrets),
      maskInput: true,
    });

    console.log('\n=== 4/6 部署 Public Site SSR Worker 并同步 Secrets ===');
    runCmd(wranglerBin, ['deploy', '--config', 'wrangler.deploy.toml'], {
      cwd: resolve(ROOT_DIR, 'apps/public-site'),
      env: wranglerEnv,
    });
    runCmd(wranglerBin, ['secret', 'bulk', '--config', 'wrangler.deploy.toml'], {
      cwd: resolve(ROOT_DIR, 'apps/public-site'),
      env: wranglerEnv,
      input: JSON.stringify({ JWT_SECRET: jwtSecret }),
      maskInput: true,
    });

    console.log('\n=== 5/6 构建 Web 前端并部署至 Cloudflare Pages（含 Service Bindings 网关） ===');
    await cf.updatePagesServiceBindings(pages.projectName, {
      apiWorkerName,
      publicWorkerName,
    });

    const viteEnv = {
      ...process.env,
      // Unified mode uses relative `/api/*` via Pages Functions Service Binding (zero CORS!)
      VITE_API_BASE_URL: canUseSeparateApi ? apiBaseUrl : '',
    };
    runCmd('pnpm', ['--filter', '@docat/web', 'build'], { cwd: ROOT_DIR, env: viteEnv });

    // Temporarily write env-specific wrangler.toml so `wrangler pages deploy` binds exact Worker names
    writeFileSync(
      webWranglerPath,
      generateWebPagesWranglerToml({
        pagesProjectName: pages.projectName,
        apiWorkerName,
        publicWorkerName,
      }),
    );

    runCmd(
      wranglerBin,
      [
        'pages',
        'deploy',
        'dist',
        '--project-name',
        pages.projectName,
        '--branch',
        'main',
        '--commit-dirty=true',
      ],
      { cwd: resolve(ROOT_DIR, 'apps/web'), env: wranglerEnv },
    );

    console.log('\n=== 6/6 自动配置自定义域名（支持 Cloudflare 托管与外部非托管域名） ===');
    const domainResults = [];

    if (customDomain) {
      const res = await cf.bindPagesCustomDomain(
        pages.projectName,
        customDomain,
        pages.subdomain,
        zones,
      );
      domainResults.push(res);
      console.log(`  主域名 ${res.domain}: mode=${res.mode}, status=${res.status}`);
    }

    if (apiCustomDomain && apiCustomDomain !== customDomain) {
      const res = await cf.bindWorkerCustomDomain({
        serviceName: apiWorkerName,
        hostname: apiCustomDomain,
        zones,
        saasZoneId,
      });
      domainResults.push(res);
      console.log(`  API 域名 ${res.domain}: mode=${res.mode}, status=${res.status}`);
    }

    if (publicCustomDomain && publicCustomDomain !== customDomain) {
      const res = await cf.bindWorkerCustomDomain({
        serviceName: publicWorkerName,
        hostname: publicCustomDomain,
        zones,
        saasZoneId,
      });
      domainResults.push(res);
      console.log(`  公开站域名 ${res.domain}: mode=${res.mode}, status=${res.status}`);
    }

    const summary = buildDeploymentSummaryMarkdown({
      environment,
      appBaseUrl,
      publicBaseUrl,
      pagesSubdomain: pages.subdomain,
      resources: {
        d1,
        r2,
        kv,
        queue,
        apiWorkerName,
        publicWorkerName,
        pagesProjectName: pages.projectName,
      },
      domainResults,
      enableQueues: actualEnableQueues,
    });

    console.log(`\n${summary}`);
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary, 'utf8');
    }
  } finally {
    // Always clean up ephemeral deploy files so working tree stays pristine
    if (existsSync(apiConfigPath)) rmSync(apiConfigPath, { force: true });
    if (existsSync(publicConfigPath)) rmSync(publicConfigPath, { force: true });
    if (originalWebWrangler !== null) {
      writeFileSync(webWranglerPath, originalWebWrangler, 'utf8');
    }
  }
}

main().catch((err) => {
  console.error('\n❌ Docat 部署失败:', err instanceof Error ? err.message : err);
  process.exit(1);
});
