# 使用 GitHub Actions 一键部署 Docat 到 Cloudflare

Docat 内置了手动触发的 GitHub Actions 工作流（[deploy-cloudflare.yml](../.github/workflows/deploy-cloudflare.yml)）与幂等资源编排脚本（[scripts/cf-deploy.mjs](../scripts/cf-deploy.mjs)）。

只需在 GitHub 仓库中配置好 **Secrets** 与 **Variables**，点击一次 **Run workflow**，即可自动完成：
1. 自动检查并创建（或复用）D1 数据库、R2 存储桶、KV 命名空间、Queues（含 DLQ）、Pages 项目。
2. 自动执行 D1 远程数据库迁移（`0001_init.sql`、`0002_roles_invites.sql` 等）。
3. 自动部署 `api` Worker、`public-site` Worker 并通过 `wrangler secret bulk` 安全同步密钥。
4. 自动构建 `web` 前端并部署到 Cloudflare Pages（带 **Pages Functions + Service Bindings** 统一网关）。
5. 自动配置自定义域名——**同时支持托管在 Cloudflare 的域名，以及非托管在 Cloudflare 的外部域名（如阿里云 / 腾讯云 DNSPod / Namecheap / GoDaddy）**！

---

## 一、如何同时支持 Cloudflare 托管域名与外部非托管域名？

Cloudflare Workers 原生自定义域名仅支持托管在 Cloudflare 的 Zone，而 **Cloudflare Pages 原生支持任意外部 DNS 服务商的自定义域名**。

因此 Docat 采用 **Pages Functions 统一网关 + Service Bindings** 架构：

- 你的主域名（`CUSTOM_DOMAIN`，例如 `notes.example.com`）绑定到 Cloudflare Pages。
- Pages Functions（`apps/web/functions/[[path]].ts`）在 Cloudflare 边缘内部零延迟转发：
  - `/api/*` → `API_WORKER`（同源 Cookie，零 CORS 问题）
  - `/p/*`、`/p-assets/*`、`/sitemap.xml`、`/robots.txt` → `PUBLIC_WORKER`
  - 其余路径 → 静态前端与 SPA 路由
- **结果**：
  - **若域名托管在 Cloudflare**：流水线会自动发现对应 Zone，绑定 Pages 域名并**自动创建/更新代理 CNAME 记录**，全程免手动操作。
  - **若域名托管在阿里云/腾讯云/DNSPod 等外部服务商**：流水线会自动在 Cloudflare Pages 中添加该域名，并在 GitHub Actions 的 **Summary** 中输出精确的 **1 条 `CNAME`（及必要时的 `TXT`）记录**，你只需去原域名服务商添加该解析记录，生效后 Cloudflare 会自动签发免费 HTTPS 证书，**全栈 $0 即可上线**！

---

## 二、创建 Cloudflare API Token（权限清单）

前往 Cloudflare Dashboard → **My Profile** → **API Tokens** → **Create Token** → **Create Custom Token**，按以下权限配置：

| 类别 | 权限项 | 级别 | 说明 |
| :--- | :--- | :--- | :--- |
| **Account** | Workers Scripts | Edit | 部署 `api` 与 `public-site` Workers 并同步 Secrets |
| **Account** | D1 | Edit | 自动创建 D1 数据库并执行远程迁移 |
| **Account** | Workers R2 Storage | Edit | 自动创建 R2 存储桶 |
| **Account** | Workers KV Storage | Edit | 自动创建 KV 命名空间 |
| **Account** | Queues | Edit | 自动创建推送队列与死信队列（若不启用 Queues 可不选） |
| **Account** | Cloudflare Pages | Edit | 自动创建 Pages 项目、配置 Service Bindings、部署并绑定自定义域名 |
| **Zone** *(仅域名托管在 CF 时)* | Zone | Read | 自动识别域名是否托管在当前 Cloudflare 账号下 |
| **Zone** *(仅域名托管在 CF 时)* | DNS | Edit | 自动为托管在 Cloudflare 的域名创建/更新 CNAME 记录 |
| **Zone** *(可选)* | SSL and Certificates | Edit | 仅在使用 `CF_SAAS_ZONE_ID` (Cloudflare for SaaS) 时需要 |

> **如何获取 `CLOUDFLARE_ACCOUNT_ID`**：登录 Cloudflare Dashboard，任意打开 Workers & Pages 页面，右侧栏即可复制 **Account ID**。

---

## 三、配置 GitHub Repository Secrets 与 Variables

在 GitHub 仓库中打开 **Settings → Secrets and variables → Actions**：

### 1. Secrets（敏感凭据）

> ⚠️ GitHub 规定仓库 Secret 名称**不能以 `GITHUB_` 开头**，因此 GitHub OAuth 凭据统一使用 `OAUTH_GITHUB_*` 前缀。

| Secret 名称 | 是否必填 | 说明 / 生成方法 |
| :--- | :---: | :--- |
| `CLOUDFLARE_API_TOKEN` | **必填** | 上一步创建的 Cloudflare API Token |
| `CLOUDFLARE_ACCOUNT_ID` | **必填** | 目标 Cloudflare 账号的 Account ID |
| `JWT_SECRET` | **必填** | JWT 签名密钥（建议 ≥ 32 字节随机字符串，可用 `openssl rand -base64 32` 生成） |
| `CHANNEL_ENCRYPTION_KEY` | **必填** | 推送渠道凭证 AES-256-GCM 加密主密钥（可用 `openssl rand -base64 32` 生成，**部署后勿随意更改**） |
| `OAUTH_GITHUB_CLIENT_ID` | 可选 | 启用“绑定 GitHub 快捷登录”时的 GitHub OAuth App Client ID |
| `OAUTH_GITHUB_CLIENT_SECRET` | 可选 | 对应 GitHub OAuth App Client Secret |
| `RESEND_API_KEY` | 可选 | 服务端全局 Resend API Key（用于 Email 推送渠道默认发信） |
| `VAPID_PUBLIC_KEY` | 可选 | 服务端全局 Web Push VAPID 公钥（Base64URL，65 字节未压缩 P-256） |
| `VAPID_PRIVATE_KEY` | 可选 | 服务端全局 Web Push VAPID 私钥（Base64URL） |

### 2. Variables（非敏感配置变量）

| Variable 名称 | 是否必填 | 示例值 | 说明 |
| :--- | :---: | :--- | :--- |
| `CUSTOM_DOMAIN` | **推荐** | `docat.example.com` | 主访问域名（统一承载 Web + API + 公开页）。支持 Cloudflare 托管域名或任意外部 DNS 域名！留空则使用 `*.pages.dev` |
| `SITE_NAME` | 可选 | `Docat` | 公开页面顶部与 SEO 标题显示的站点名称 |
| `RESOURCE_PREFIX` | 可选 | `docat` | Cloudflare 资源命名前缀（默认 `docat`） |
| `EMAIL_FROM` | 可选 | `Docat <noreply@example.com>` | Email 推送渠道默认发件人 |
| `VAPID_SUBJECT` | 可选 | `mailto:admin@example.com` | Web Push VAPID Subject |
| `API_CUSTOM_DOMAIN` | 可选 | `api.example.com` | *(高级)* 仅在需要独立 API 域名时填写；支持 Cloudflare 托管域名或配合 `CF_SAAS_ZONE_ID` |
| `PUBLIC_CUSTOM_DOMAIN` | 可选 | `p.example.com` | *(高级)* 仅在需要独立公开文档域名时填写；支持 Cloudflare 托管域名或配合 `CF_SAAS_ZONE_ID` |
| `CF_SAAS_ZONE_ID` | 可选 | `<zone-id>` | *(高级)* 仅当使用独立 `API_CUSTOM_DOMAIN`/`PUBLIC_CUSTOM_DOMAIN` 且域名在外部 DNS 时，通过 Cloudflare for SaaS 注册 Custom Hostname |

---

## 四、手动执行部署

1. 打开 GitHub 仓库的 **Actions** 标签页。
2. 左侧选择 **Deploy Docat to Cloudflare**。
3. 点击右上角 **Run workflow**，按需确认参数：
   - `environment`：`prod` 或 `dev`
   - `resource_prefix`：资源前缀（默认 `docat`）
   - `custom_domain`：可留空（自动读取 `vars.CUSTOM_DOMAIN`），或临时覆盖
   - `enable_queues`：默认 `true`（若账号暂未开通 Queues 会自动降级为 Cron 直发兜底，不会导致部署失败）
4. 等待部署完成后，点击本次运行的 **Summary** 页面：
   - 查看所有已创建的资源 ID 与访问地址；
   - 若使用**外部非托管域名**，Summary 会直接展示需要添加到原 DNS 服务商的 `CNAME`（及必要时的 `TXT`）表格。

---

## 五、首次部署后的初始化

1. 访问你的站点地址（例如 `https://docat.example.com`）。
2. 系统检测到数据库为空，将自动进入 **「初始化管理员账号」** 界面——首个注册用户自动成为管理员（无需邀请码）。
3. 管理员登录后可在左侧 **「邀请码管理」** 生成一次性注册邀请码邀请其他用户。
4. 若配置了 GitHub OAuth，请前往 GitHub Developer Settings 将 OAuth App 的 **Authorization callback URL** 设为：
   ```text
   https://<你的域名>/api/v1/auth/oauth/github/callback
   ```
   随后在 Docat 的 **「设置与导出 → 快捷登录绑定」** 中绑定你的 GitHub 账号即可一键登录。
