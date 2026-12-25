# Docat 🐱

基于 **Cloudflare 全栈（Workers / Pages / D1 / R2 / KV / Queues / Cron）** 构建的类 Notion Markdown 知识库、多平台渠道日程提醒与公开页面发布平台。完整架构设计见 [DESIGN.md](./DESIGN.md)。

## 当前已实现功能（Phase 1 + Phase 2）

- **Monorepo 架构**：`pnpm` + `Turborepo` + `TypeScript`，共享包 `@docat/shared` / `@docat/db` / `@docat/markdown` / `@docat/notify`，`apps/api` 与 `apps/public-site` 均内置 `dev` / `prod` Wrangler 多环境配置。
- **多用户邀请制与双模式鉴权**：支持首次部署**管理员初始化**（首个注册用户自动成为管理员，无需邀请码），后续注册严格要求管理员生成的**一次性邀请码**；仅保留**邮箱密码登录**与**已绑定 GitHub 账号快捷登录**（登录后可在设置页绑定/解绑 GitHub）；Web 端采用 `HttpOnly Cookie`，同时支持 `X-Client-Type: native` + `Authorization: Bearer` 与 Refresh Token 轮换（原生面向未来 App 端）。
- **Markdown 块级文档与知识库**：无限层级文档树（Fractional Indexing O(1) 拖拽排序）、TipTap 斜杠命令编辑器、R2 图片上传与 SHA-256 去重、乐观锁防覆盖、256KB 分层存储（D1/R2）、SQLite FTS5 全文检索（支持标签联合过滤）、**标签系统、收藏夹、双向链接（`[[文档]]` Backlinks）、R2 版本历史快照与一键回滚、全库 Markdown + 附件 ZIP 导出**、回收站恢复。
- **多渠道日程提醒生态**：完整 **RFC 5545 RRULE 可视化配置器**、文档章节锚点内联提醒、免打扰时段、多档推迟（Snooze）、**iCalendar (`.ics`) 日历订阅源（支持密钥重置）**；每分钟 Cron 乐观锁扫描 + Cloudflare Queues 异步扇出重试；内置 **10 大推送渠道**：飞书、钉钉（含加签）、企业微信、Telegram、Discord、Slack、Bark、Email (Resend)、Web Push (VAPID + `aes128gcm`)、自定义 Webhook。
- **订阅记录管理（类 Wallos）**：支持多币种（CNY/USD/EUR/HKD/JPY 等自动折算）与任意计费周期（天/周/月/年及自定义间隔）、月/年均总支出与分类占比分析、自动续期滚动与手动推进周期、关联管理后台与知识库文档，并支持设置提前 N 天与本地整点时刻，通过全部 **10 大推送渠道** 自动推送续费提醒（含投递日志与即时测试）。
- **公开知识库发布**：支持单页快照或**整棵文档树发布（带左侧目录导航、面包屑与上下篇切换）**、可选访问密码与自动过期时间、**动态 SEO `sitemap.xml` / `robots.txt`**、KV 边缘缓存 + R2 资产白名单隔离。

## 本地快速启动

### 1. 安装依赖与准备本地环境变量

```bash
corepack pnpm install
cp apps/api/.dev.vars.example apps/api/.dev.vars
cp apps/public-site/.dev.vars.example apps/public-site/.dev.vars
```

### 2. 初始化本地 D1 数据库迁移

```bash
corepack pnpm db:migrate:local
```

### 3. 启动本地全栈开发服务

分别或并行启动三个服务（共享 `.wrangler/state` 本地 D1/R2/KV 状态）：

```bash
# 终端 1：Core API + Cron + Queue Worker (http://localhost:8787)
corepack pnpm dev:api

# 终端 2：Public Site 公开页 SSR Worker (http://localhost:8788)
corepack pnpm dev:public

# 终端 3：Web 前端应用 (http://localhost:5173，已自动代理 /api、/p、/p-assets)
corepack pnpm dev:web
```

打开浏览器访问 `http://localhost:5173` 即可注册体验。

## 常用验证命令

```bash
corepack pnpm typecheck   # 全仓库 TypeScript 类型检查
corepack pnpm test        # 运行单元测试与端到端集成测试
corepack pnpm build       # 构建 Web 前端并干跑校验两个 Cloudflare Workers 打包
```

## 部署到 Cloudflare（推荐：GitHub Actions 一键手动部署）

项目内置了手动触发的 GitHub Actions 工作流（[.github/workflows/deploy-cloudflare.yml](./.github/workflows/deploy-cloudflare.yml)），只需在仓库 **Secrets / Variables** 中填入参数即可自动创建 D1/R2/KV/Queues/Pages、执行迁移、部署全栈并自动配置自定义域名（**同时支持 Cloudflare 托管域名与外部非托管域名**）。

详细配置步骤与 API Token 权限清单请见：[docs/DEPLOY_GITHUB_ACTIONS.md](./docs/DEPLOY_GITHUB_ACTIONS.md)。

### 手动命令行部署（可选）

1. 使用 Wrangler 创建对应环境的 D1、R2、KV、Queues（含 DLQ）：
   ```bash
   wrangler d1 create docat-db-prod
   wrangler r2 bucket create docat-assets-prod
   wrangler kv namespace create PUBLIC_KV
   wrangler queues create docat-notify-queue-prod
   wrangler queues create docat-notify-dlq-prod
   ```
2. 将返回的 ID 填入 `apps/api/wrangler.toml` 与 `apps/public-site/wrangler.toml` 的 `[env.prod]` 段。
3. 配置 Secrets 并执行远程迁移与部署：
   ```bash
   wrangler secret put JWT_SECRET --env prod --config apps/api/wrangler.toml
   wrangler secret put CHANNEL_ENCRYPTION_KEY --env prod --config apps/api/wrangler.toml
   wrangler secret put JWT_SECRET --env prod --config apps/public-site/wrangler.toml

   corepack pnpm --filter @docat/api db:migrate:remote
   corepack pnpm --filter @docat/api deploy:prod
   corepack pnpm --filter @docat/public-site deploy:prod
   corepack pnpm --filter @docat/web build
   wrangler pages deploy apps/web/dist --project-name docat-web
   ```
