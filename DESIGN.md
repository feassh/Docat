# Docat —— 基于 Cloudflare 全栈的知识库与日程提醒平台架构设计文档

> **项目定位**：基于 Cloudflare 全栈（Pages / Workers / D1 / R2 / KV / Queues / Cron）构建的类 Notion 个人与轻量团队平台，集 **Markdown 块级文档管理**、**多平台渠道日程提醒推送**、**边缘高性能公开页面发布** 于一体，并从第一天起采用 **API-First + Offline-Ready** 设计，原生面向未来的移动端 / 桌面端 App。

---

## 目录

1. [产品愿景与核心设计原则](#1-产品愿景与核心设计原则)
2. [Cloudflare 全栈整体架构与组件选型](#2-cloudflare-全栈整体架构与组件选型)
3. [核心功能模块详细设计](#3-核心功能模块详细设计)
   - [3.1 类 Notion Markdown 文档系统](#31-类-notion-markdown-文档系统)
   - [3.2 日程提醒与多平台渠道推送引擎](#32-日程提醒与多平台渠道推送引擎)
   - [3.3 文档发布与公开访问系统](#33-文档发布与公开访问系统)
4. [数据库 Schema 设计（D1 / SQLite）](#4-数据库-schema-设计d1--sqlite)
5. [API 接口规范设计（API-First）](#5-api-接口规范设计api-first)
6. [面向未来 App 端的架构预留设计](#6-面向未来-app-端的架构预留设计)
7. [安全、隐私与可观测性设计](#7-安全隐私与可观测性设计)
8. [推荐技术栈与 Monorepo 目录结构](#8-推荐技术栈与-monorepo-目录结构)
9. [Cloudflare 配额、成本评估与避坑指南](#9-cloudflare-配额成本评估与避坑指南)
10. [分阶段实施路线图（Roadmap）](#10-分阶段实施路线图roadmap)

---

## 1. 产品愿景与核心设计原则

### 1.1 核心场景闭环

Docat 围绕“**记录 -> 提醒 -> 分享 -> 多端同步**”四个核心高频场景构建闭环：

1. **像 Notion 一样写 Markdown**：支持层级文档树、斜杠命令、任务清单、代码块、数学公式、图表与图片拖拽上传，但底层严格以标准 Markdown 为单一事实来源（便携、随时可导出、无厂商锁定）。
2. **绝不遗漏的跨平台提醒**：既支持独立日程/待办提醒，也支持直接关联到某篇文档或某个任务块；支持单次/循环（RRULE）提醒，并通过可插拔的多渠道推送引擎触达飞书、钉钉、企业微信、Telegram、Bark、Email、Webhook 及未来的原生 App 推送。
3. **一键发布高速公开页面**：可将单篇文档或整棵知识库文档树发布为公开网页，通过 Cloudflare 边缘节点 + KV 缓存实现全球毫秒级访问，支持快照发布、密码保护、SEO 与自定义域名扩展。
4. **原生预留 App 能力**：后端 API 彻底解耦，鉴权同时兼容 Web Cookie 与移动端 Bearer Token，数据模型内置版本号、软删除墓碑与增量同步游标，后续开发 iOS / Android / Desktop App 无需重构后端。

### 1.2 架构设计原则

| 原则 | 说明 |
| :--- | :--- |
| **Markdown-First** | 标准 Markdown（GFM + 少量约定扩展）为权威存储格式，兼顾类 Notion 编辑体验与纯文本可移植性。 |
| **API-First** | Web 前端不直接操作 D1/R2，所有客户端（Web、未来 App、CLI/开放集成）共用同一套 `/api/v1/*` 契约。 |
| **Edge-Native** | 充分利用 Cloudflare 边缘计算、零出网费（R2）与全球分布式缓存（KV + Cache API），做到低运维、低延迟、低成本起步。 |
| **Reliable Delivery** | 日程提醒采用“持久化状态 + 幂等锁 + 队列扇出 + 指数退避重试 + 死信队列”机制，避免漏发与重复轰炸。 |
| **Incremental Evolution** | MVP 阶段完全可运行在 Cloudflare Free Tier（零月费），随用户量增长可无痛升级至 Paid Plan 并平滑引入 Durable Objects / Workers AI。 |

---

## 2. Cloudflare 全栈整体架构与组件选型

### 2.1 系统整体架构图

```mermaid
flowchart TB
    subgraph Clients["客户端层"]
        Web["Web 应用 (SPA / PWA)"]
        PublicVisitor["公开页面访客 / 搜索引擎"]
        MobileApp["未来 App 端 (iOS / Android / Desktop)"]
    end

    subgraph Edge["Cloudflare 边缘接入与计算层"]
        DNS["Cloudflare DNS / WAF / Turnstile"]
        Pages["Cloudflare Pages / Workers Static Assets"]
        ApiWorker["Core API Worker (Hono + OpenAPI)"]
        PublicWorker["Public Site Worker (SSR / Edge HTML)"]
        CronWorker["Scheduler Worker (Cron Triggers 每分钟)"]
        NotifyConsumer["Notify Consumer Worker (Queues 消费者)"]
    end

    subgraph Storage["Cloudflare 数据与异步层"]
        D1[("Cloudflare D1 (SQLite 主库 + FTS5)")]
        R2[("Cloudflare R2 (图片 / 附件 / 大快照)")]
        KV[("Cloudflare KV (公开页缓存 / 域名映射)")]
        Queues[["Cloudflare Queues (推送任务队列 + DLQ)"]]
        DO["Durable Objects (Phase 3+ 协同/实时同步)"]
    end

    subgraph Channels["外部推送渠道"]
        IM["飞书 / 钉钉 / 企业微信 / Telegram / Discord / Slack"]
        MobilePush["Bark / ntfy / Web Push / APNs / FCM"]
        MailHook["Email (Resend/SMTP) / 自定义 Webhook"]
    end

    Web --> DNS
    PublicVisitor --> DNS
    MobileApp --> DNS

    DNS --> Pages
    DNS --> ApiWorker
    DNS --> PublicWorker

    Pages -. API 调用 .-> ApiWorker
    MobileApp --> ApiWorker

    ApiWorker --> D1
    ApiWorker --> R2
    ApiWorker --> KV
    ApiWorker -. 发布/测试推送 .-> Queues
    ApiWorker -. 未来扩展 .-> DO

    PublicWorker --> KV
    PublicWorker -. 缓存未命中回源 .-> D1
    PublicWorker -. 公开媒体流式代理 .-> R2

    CronWorker --> D1
    CronWorker --> Queues
    Queues --> NotifyConsumer
    NotifyConsumer --> D1
    NotifyConsumer --> IM
    NotifyConsumer --> MobilePush
    NotifyConsumer --> MailHook
```

### 2.2 Cloudflare 各服务职责边界

| Cloudflare 服务 | 在 Docat 中的职责 | 设计注意事项与边界 |
| :--- | :--- | :--- |
| **Pages / Workers Static Assets** | 托管 Web 前端应用（React + Vite 构建产物）。 | Cloudflare 正逐步将 Pages 能力统一到 Workers Static Assets；保持前后端独立部署（前端纯静态 SPA + 独立 API Worker），可自由部署在 Pages 或 Workers Assets，无迁移成本。 |
| **Workers** | 拆分为 4 个逻辑角色（可单仓库多入口或按需合并部署）：<br>1. `api-worker`：核心 REST API 与资源代理<br>2. `public-worker`：公开页边缘 SSR 渲染<br>3. `scheduler-worker`：Cron 定时扫描到期提醒<br>4. `notify-worker`：Queue 消费并投递外部推送 | 无状态设计；注意 Free Tier 单次 CPU 时间上限 10ms，重渲染（如发布页 Markdown 转 HTML）放在发布写入阶段预计算，避免读取时消耗 CPU。 |
| **D1 (SQLite)** | 核心关系型主库：用户、工作区、文档元数据与树结构、常规正文、FTS5 全文检索索引、提醒规则、推送渠道配置、投递日志、发布配置、设备注册。 | 避免单行存储超大文本（建议正文超过 256KB 或历史版本快照落入 R2，D1 存元数据与 R2 Key）；善用复合索引减少 `rows_read` 消耗。 |
| **R2** | 零出网费对象存储：文档内图片、PDF/附件、用户头像与封面、大文档正文与历史版本快照、全量导出压缩包、D1 定期备份。 | 默认私密 Bucket，通过 Worker 鉴权后流式输出或签发短时效 URL；结合 Cache API 加速公开页图片访问。 |
| **KV** | 读多写少、允许最终一致性的边缘缓存：<br>1. 已发布公开页的预编译 HTML/JSON 快照<br>2. 自定义域名到工作区/文档的路由表<br>3. 一次性验证码 / Token 吊销黑名单 | **严禁用于高频写入**（如文档自动保存、实时计数器、提醒状态变更），因为 KV 写入免费额度仅 1,000 次/天且不保证强一致性。 |
| **Cron Triggers** | 每分钟触发一次调度 Worker（`* * * * *`），扫描到期提醒并投递至 Queues。 | 仅负责扫描与入队，严禁在 Cron 内同步调用外部 Webhook，防止单个超时渠道阻塞整批提醒。 |
| **Queues** | 异步解耦推送任务，按“单个提醒 × 单个渠道”粒度入队，提供自动指数退避重试与死信队列（DLQ）。 | 保证多渠道扇出互不影响（如邮件超时不影响飞书秒达）。 |
| **Turnstile** | 注册、登录、公开页密码验证与评论（未来）的无感人机校验。 | 免费且原生集成，有效防止接口刷量消耗 Worker/D1 配额。 |
| **Durable Objects（演进）** | Phase 3/4 引入：WebSocket 多端实时同步中枢、基于 Yjs 的多人协同编辑、高精度秒级 Alarm 调度器。 | MVP 阶段不强依赖，避免初期架构过重与付费门槛。 |
| **Workers AI + Vectorize（演进）** | Phase 4 引入：个人知识库语义检索（RAG）、长文档自动摘要、自然语言解析创建日程提醒。 | 作为独立异步增强能力接入，不阻塞核心读写链路。 |

---

## 3. 核心功能模块详细设计

### 3.1 类 Notion Markdown 文档系统

#### 3.1.1 编辑器体验与内容格式
- **编辑器选型**：推荐 **TipTap (基于 ProseMirror)** + Markdown 双向转换层（如 `@tiptap/markdown` / 自定义 Remark/Rehype 序列化），兼顾 Notion 式块级交互与严格的标准 Markdown 输出。
- **核心编辑能力**：
  - 斜杠命令（`/`）快速插入标题、列表、任务清单（`- [ ]`）、Callout 提示框、代码块（语法高亮）、表格、分割线、折叠块、数学公式（KaTeX）、流程图（Mermaid）。
  - 粘贴 / 拖拽图片及附件自动上传至 R2，生成稳定的内部引用链接（如 `docat-asset://{asset_id}` 或 `/api/v1/assets/{asset_id}`），避免外链失效。
  - 双向链接（`[[目标文档]]`）：保存时解析正文中的文档引用，异步/同步更新 `document_links` 表，支持在侧边栏展示“反向链接（Backlinks）”。
  - 源码/预览无缝切换：随时查看和编辑原始 Markdown，支持单篇或整库导出标准 `.md`（含本地相对路径附件打包为 ZIP）。

#### 3.1.2 文档树结构与高效排序
- 采用 **邻接表（`parent_id`） + 分数索引（Fractional Indexing / LexoRank 字符串如 `"a0"`, `"a0V"`, `"a1"`）**：
  - **为什么不用整数 `sort_order`？** 拖拽调整文档顺序时，整数排序需要批量更新所有兄弟节点（增加 D1 写行数且离线同步易冲突）；分数索引只需修改被拖拽节点自身的 `sort_order` 字符串，**O(1) 单行更新**。
- 侧边栏加载优化：提供轻量接口 `GET /api/v1/documents/tree`，仅返回 `id, parent_id, title, icon, sort_order, is_published, updated_at`（不含正文），单次查询即可构建整棵文档树。
- 回收站机制：删除文档先标记 `deleted_at`（软删除），同步级联隐藏子页面；保留 30 天后由每日 Cron 物理清理并回收无引用的 R2 孤儿附件。

#### 3.1.3 存储分层、自动保存与版本历史
- **存储分层策略**：
  - 常规文档（Markdown 正文 ≤ 256 KB）：正文直接存入 D1 `documents.content_md`，单次查询即得完整内容，延迟最低。
  - 超大文档（> 256 KB）：正文写入 R2（`docs/{workspace_id}/{doc_id}/latest.md`），D1 `content_storage` 标记为 `'r2'` 并记录 `content_r2_key` 与前 2000 字摘要。
- **自动保存与防冲突**：前端采用 1.5s 防抖保存，请求携带当前 `version` 字段；后端通过 `UPDATE documents SET ..., version = version + 1 WHERE id = ? AND version = ?` 实现乐观锁，防止多标签页或多设备覆盖彼此编辑。
- **版本历史快照**：并非每次自动保存都写历史表；采用“时间窗合并策略”（距上次快照超过 10 分钟，或用户主动点击“保存版本”/“发布”时），将压缩后的 Markdown 快照存入 R2，并在 D1 `document_revisions` 中登记元信息。

#### 3.1.4 全文搜索（D1 FTS5 + 中文检索方案）
- 使用 SQLite **FTS5** 虚拟表 `documents_fts` 对 `title` 与纯文本正文（剥离 Markdown 语法标记后的文本）建立索引。
- **中文分词关键细节**：SQLite 默认的 `unicode61` 分词器按空格切词，对中文连续字符检索不友好。建议采用以下两种方案之一：
  1. **MVP 推荐（零额外依赖）**：启用 FTS5 内置 **`trigram` tokenizer**（`tokenize='trigram'`），原生支持中英文任意连续 3 字符子串匹配；对于 1~2 字短词查询自动降级到 `LIKE '%kw%'`（仅针对个人/小工作区过滤后的文档集合，速度极快）。
  2. **进阶方案**：在写入 `documents_fts` 时使用 Workers 友好的轻量化分词器预处理文本，存入 `content_segmented` 列配合 `unicode61` 检索，进一步提升中文相关度排序（BM25）。

#### 3.1.5 文档与日程提醒联动
- 支持两种创建提醒的入口：
  1. **独立日程视图**：类似日历/待办清单，创建独立提醒。
  2. **文档内关联提醒**：在文档顶部面板或 Markdown 任务项旁一键创建提醒，记录 `doc_id` 与可选的 `block_anchor`（标题锚点或块 ID）。推送触达时附带深链，点击直接跳转回对应笔记位置。

---

### 3.2 日程提醒与多平台渠道推送引擎

#### 3.2.1 提醒模型与时间语义
- **时间与时区处理（极其重要）**：
  - 严禁仅存 UTC 固定间隔来算循环任务（会因夏令时 DST 或跨月天数产生漂移）。
  - 正确做法：每条提醒同时存储 **`timezone`（IANA 标准，如 `Asia/Shanghai`）**、**`rrule`（RFC 5545 规范，如 `FREQ=WEEKLY;BYDAY=MO,WE,FR`）**、**`start_at`（UTC 毫秒时间戳）** 以及预计算的 **`next_trigger_at`（UTC 毫秒时间戳）**。
  - 每次触发后，在用户指定的 `timezone` 下通过 `rrule` 计算下一次本地触发时间，再换算为 UTC 写入 `next_trigger_at`。
- **支持能力**：
  - 单次提醒 / 循环提醒（每日、每周指定星期、每月指定日期/月末、每年、自定义间隔、截止次数/截止日期）。
  - 提前提醒（`advance_minutes`，如 0 / 15 / 60 / 1440 分钟）。
  - 推迟（Snooze：如“15 分钟后再提醒”、“明天上午 9 点”）。
  - 免打扰时段（Quiet Hours）：用户可配置如 `23:00 - 08:00` 静音策略（支持“顺延至静音结束发送”或“仅标记为高优先级才穿透静音”）。
  - **iCalendar (`.ics`) 订阅**：提供带随机高熵 Token 的只读端点 `GET /api/v1/calendar/{token}.ics`，用户可直接订阅到 Apple Calendar / Google Calendar。

#### 3.2.2 调度、队列扇出与幂等投递流程

```mermaid
sequenceDiagram
    participant Cron as Cron Trigger (每分钟)
    participant Sched as Scheduler Worker
    participant D1 as Cloudflare D1
    participant Q as Cloudflare Queues
    participant Cons as Notify Consumer Worker
    participant Ext as 外部推送渠道 (飞书/TG/Bark/Email等)

    Cron->>Sched: 触发整分钟调度 (scheduled event)
    Sched->>D1: 查询 next_trigger_at <= now 且 status 为 active/snoozed
    loop 逐条到期提醒
        Sched->>D1: 原子乐观锁抢占并推进 next_trigger_at (防止重复调度)
        Sched->>D1: 读取关联的启用渠道 + 校验用户免打扰时段
        Sched->>D1: 批量写入 reminder_deliveries (唯一 idempotency_key, status=queued)
        Sched->>Q: 按 (reminder × channel) 扇出投递消息
    end

    Q->>Cons: 批量拉取推送消息
    Cons->>D1: 检查 delivery 状态是否已 sent (消费端幂等兜底)
    Cons->>Cons: 使用 Worker Secret 解密渠道配置 (AES-GCM)
    Cons->>Ext: 调用对应 ChannelAdapter 发送通知
    alt 发送成功
        Cons->>D1: 更新 delivery 为 sent + 记录耗时与响应摘要
    else 临时失败 (5xx / 超时 / 429)
        Cons->>D1: 更新 attempt_count 与 last_error
        Cons-->>Q: msg.retry() 触发指数退避重试
    else 永久失败 (401/404/超最大重试)
        Cons->>D1: 更新 delivery 为 failed，必要时标记渠道异常
        Cons-->>Q: 路由至 Dead Letter Queue (DLQ)
    end
```

> **关于调度精度说明**：MVP 使用每分钟 Cron Trigger（`* * * * *`），对于日程提醒场景精度完全足够且零额外成本；若未来需要精确到秒级的触发或复杂的“未确认自动升级通知”工作流，可将调度层平滑升级为 **Durable Objects Alarms** 或 **Cloudflare Workflows**，队列消费端与适配器层完全无需改动。

#### 3.2.3 多平台推送适配器架构（Plugin / Strategy Pattern）

所有推送平台实现统一的 TypeScript 接口 `NotificationAdapter`，统一位于 `packages/notify`：

```ts
export interface NotificationPayload {
  reminderId: string;
  title: string;
  body: string;
  scheduledAt: number;      // UTC ms
  timezone: string;
  priority: 'low' | 'normal' | 'high';
  docLink?: {
    docId: string;
    docTitle: string;
    webUrl: string;         // https://docat.app/docs/{id}
    deepLink: string;       // docat://docs/{id}
  };
  actions?: Array<{ label: string; url: string }>; // 如“标记完成”“推迟15分钟”签名快捷链接
}

export interface ChannelAdapter<TConfig = unknown> {
  readonly type: ChannelType;
  validateConfig(config: unknown): TConfig;       // Zod 强校验
  send(config: TConfig, payload: NotificationPayload): Promise<SendResult>;
}
```

**支持的推送渠道规划**：

| 分类 | 渠道标识 (`type`) | 实现方式与要点 | 阶段 |
| :--- | :--- | :--- | :--- |
| **IM / 办公协作** | `feishu` | 飞书自定义机器人 Webhook（支持卡片消息 + 签名密钥校验） | Phase 1 |
| **IM / 办公协作** | `dingtalk` | 钉钉自定义机器人 Webhook（Markdown 消息 + HMAC-SHA256 加签） | Phase 2 |
| **IM / 办公协作** | `wecom` | 企业微信群机器人 Webhook（Markdown 格式） | Phase 2 |
| **IM / 办公协作** | `telegram` | Telegram Bot API `sendMessage`（支持 Inline Keyboard 快捷按钮） | Phase 1 |
| **IM / 办公协作** | `discord` / `slack` | Webhook + Embed / Block Kit 富文本卡片 | Phase 2 |
| **轻量移动推送** | `bark` | iOS Bark 推送（支持自定义分组、铃声、点击跳转 URL） | Phase 1 |
| **轻量移动推送** | `ntfy` / `gotify` | 开源自托管推送服务 HTTP API | Phase 2 |
| **轻量移动推送** | `pushplus` / `serverchan` | 国内微信生态轻量推送通道 | Phase 2 |
| **通用标准通道** | `email` | 接入 Resend / Postmark / Mailgun API（带精美 HTML 模板） | Phase 1 |
| **通用标准通道** | `web_push` | 标准 Web Push 协议（VAPID + Web Crypto 加密，浏览器桌面通知） | Phase 2 |
| **通用标准通道** | `webhook` | 通用自定义 Webhook（自定义 Method/Headers/JSON 模板 + HMAC 签名） | Phase 1 |
| **未来原生 App** | `apns` / `fcm` | Apple Push Notification service / Firebase Cloud Messaging（及国内厂商聚合层） | Phase 3 |

---

### 3.3 文档发布与公开访问系统

#### 3.3.1 发布模式：快照发布（Snapshot Publish）为主
- **痛点解决**：直接把编辑中的草稿实时暴露给公网，往往会导致读者看到写到一半的错别字或敏感内容。
- **Docat 方案**：
  - 默认采用 **显式快照发布**：用户点击“发布 / 更新发布”时，系统将当前文档冻结为一个 `published_snapshot`；后续在编辑器修改草稿不会影响线上公开页，编辑器顶部会提示“有未发布的更改”，支持一键更新发布。
  - 同时提供可选开关 **`auto_publish`**（类似 Notion 的实时发布模式），满足偏好所改即所得的用户。

#### 3.3.2 可见性、范围与 URL 设计
- **可见级别**：
  - `private`：仅本人/工作区成员可见。
  - `unlisted`：仅持有链接可访问（响应头与 HTML 注入 `X-Robots-Tag: noindex, nofollow`）。
  - `public`：完全公开，允许搜索引擎收录，自动纳入 `sitemap.xml`。
- **发布范围**：
  - **单页发布**：仅公开当前页面。
  - **子树发布（Knowledge Base 模式）**：勾选“包含子页面”后，自动生成带左侧目录树导航、面包屑、上下篇切换的在线文档站点！
- **访问控制**：支持可选的访问密码（PBKDF2/scrypt 哈希校验，验证通过后签发该站点短时效签名 Cookie）与到期自动下线（`expires_at`）。
- **URL 路由**：
  - 默认短链：`https://docat.app/p/{slug}`（用户可自定义语义化 slug，如 `/p/cloudflare-guide`，冲突时自动附加短后缀）。
  - 子树访问：`https://docat.app/p/{root_slug}/{child_slug}`。
  - 未来扩展：通过 **Cloudflare for SaaS (Custom Hostnames)** 支持用户绑定自有域名（如 `docs.example.com`），域名映射存入 KV（`domain:{host} -> publish_id`）。

#### 3.3.3 边缘预渲染与多级缓存链路
1. **发布写入阶段（Write Path）**：
   - 在 `api-worker` 中将 Markdown 解析为 **安全净化后的 HTML**（提取目录 TOC、纯文本摘要、首图 `og:image`、阅读时长、代码块语言标识）。
   - 将渲染产物 JSON 写入 D1 `published_snapshots`（或超大内容存 R2）作为持久源，同时写入 **KV**（Key: `pub:v1:{slug}`）。
2. **公开读取阶段（Read Path — `public-worker`）**：
   - 访客请求 `/p/{slug}` -> 优先查询 Cloudflare **Cache API** -> 未命中读 **KV** -> 未命中回源 **D1** 并回填 KV。
   - 拼接轻量响应式 HTML 外壳（内联关键 CSS、暗黑模式切换、SEO Meta / Open Graph / JSON-LD 结构化数据），边缘直接输出完整 SSR HTML，无需客户端加载重型编辑器 JS，全球 TTFB 可控制在 **50ms 以内**。
3. **缓存失效（Invalidation）**：
   - 用户更新发布或取消发布时，立即更新/删除 KV 对应 Key，并调用 `caches.default.delete()` 清理边缘缓存；若采用版本号键名（`pub:{slug}:{rev}`）配合短 `s-maxage`，可进一步降低全球边缘陈旧缓存窗口。

#### 3.3.4 公开页媒体资产安全隔离（防私密图片泄露）
- R2 存储桶始终保持 **私有**，不直接开启全桶公网公开访问。
- 发布文档生成快照时，解析 Markdown 中引用的全部 `asset_id`，将其写入 `published_assets(publish_id, asset_id)` 表（并同步一小份映射或直接带签名 Token）。
- 访问 `/p-assets/{publish_id}/{asset_id}` 时：
  - Worker 校验 `publish_id` 处于已发布且有效状态、且 `asset_id` 在白名单内（若为密码保护页面，校验访问 Cookie）。
  - 校验通过后从 R2 流式读取并返回，附加 `Cache-Control: public, max-age=86400` 交给 Cloudflare CDN 缓存；一旦文档取消发布，立即拒绝回源访问。

---

## 4. 数据库 Schema 设计（D1 / SQLite）

### 4.1 实体关系图（ER Diagram）

```mermaid
erDiagram
    users ||--o{ auth_accounts : has
    users ||--o{ refresh_tokens : holds
    users ||--o{ user_devices : registers
    users ||--o{ workspaces : owns
    workspaces ||--o{ documents : contains
    documents ||--o{ documents : "parent_id (tree)"
    documents ||--o{ document_revisions : snapshots
    documents ||--o{ document_links : references
    documents ||--o| published_documents : publishes
    workspaces ||--o{ assets : uploads
    published_documents ||--o{ published_assets : exposes
    users ||--o{ notification_channels : configures
    workspaces ||--o{ reminders : schedules
    documents ||--o{ reminders : "optional link"
    reminders ||--o{ reminder_channels : targets
    notification_channels ||--o{ reminder_channels : bound_to
    reminders ||--o{ reminder_deliveries : logs
```

### 4.2 核心表结构 DDL（适配 D1 / Drizzle ORM）

> **统一约定**：
> - 主键采用 **UUIDv7 / ULID** 字符串（时间有序，利于索引局部性与客户端离线生成 ID）。
> - 所有时间字段统一使用 **UTC 毫秒整数（`INTEGER`）**。
> - 核心业务表均包含 `version`（乐观锁）、`updated_at`、`deleted_at`（软删除墓碑），原生支撑 App 增量同步。

```sql
-- ==================== 1. 用户与认证 ====================

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE,
  display_name TEXT NOT NULL,
  avatar_url TEXT,
  password_hash TEXT,                       -- 仅邮箱密码登录时有值 (PBKDF2/scrypt)
  timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
  quiet_hours_json TEXT,                    -- {"enabled":true,"start":"23:00","end":"08:00","behavior":"defer"}
  calendar_feed_token TEXT UNIQUE,          -- .ics 日历订阅密钥
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE auth_accounts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,                   -- 'github' | 'google' | 'apple'
  provider_account_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(provider, provider_account_id)
);

CREATE TABLE refresh_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id TEXT,                           -- 关联设备，支持单端踢出
  token_hash TEXT NOT NULL UNIQUE,          -- SHA-256 哈希，不存明文
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_refresh_tokens_user ON refresh_tokens(user_id);

-- 面向未来 App 端及 Web Push 的设备管理表
CREATE TABLE user_devices (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,                   -- 'web' | 'ios' | 'android' | 'macos' | 'windows'
  device_name TEXT,
  app_version TEXT,
  push_provider TEXT,                       -- 'web_push' | 'apns' | 'fcm' | NULL
  push_token_encrypted TEXT,                -- AES-GCM 加密的推送订阅 JSON 或设备 Token
  last_active_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_user_devices_user ON user_devices(user_id);

-- ==================== 2. 工作区与文档系统 ====================

CREATE TABLE workspaces (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  slug TEXT UNIQUE,
  icon TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE documents (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES documents(id) ON DELETE SET NULL,
  title TEXT NOT NULL DEFAULT '未命名文档',
  icon TEXT,                                -- Emoji 或图标名
  cover_asset_id TEXT,
  sort_order TEXT NOT NULL DEFAULT 'a0',    -- Fractional Indexing 排序键
  content_storage TEXT NOT NULL DEFAULT 'd1', -- 'd1' | 'r2'
  content_md TEXT,                          -- <= 256KB 直接存 D1
  content_r2_key TEXT,                      -- > 256KB 时存 R2 Key
  excerpt TEXT,                             -- 前 300 字纯文本摘要（列表/搜索预览用）
  tags_json TEXT NOT NULL DEFAULT '[]',     -- JSON 数组，如 ["tech","cloudflare"]
  is_favorite INTEGER NOT NULL DEFAULT 0,
  is_archived INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,       -- 乐观锁版本号
  sync_seq INTEGER NOT NULL DEFAULT 0,      -- 工作区内递增同步序号（面向 App 增量同步）
  created_by TEXT NOT NULL REFERENCES users(id),
  updated_by TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER                        -- 软删除时间戳（回收站与离线同步墓碑）
);
CREATE INDEX idx_documents_tree ON documents(workspace_id, deleted_at, parent_id, sort_order);
CREATE INDEX idx_documents_sync ON documents(workspace_id, sync_seq);

-- 文档版本历史快照（实际正文存 R2，避免 D1 膨胀）
CREATE TABLE document_revisions (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  title TEXT NOT NULL,
  content_r2_key TEXT NOT NULL,
  content_size INTEGER NOT NULL,
  reason TEXT NOT NULL DEFAULT 'auto',      -- 'auto' | 'manual' | 'publish' | 'conflict'
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_doc_revisions_doc ON document_revisions(document_id, created_at DESC);

-- 双向链接关系表
CREATE TABLE document_links (
  source_doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  target_doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (source_doc_id, target_doc_id)
);
CREATE INDEX idx_doc_links_target ON document_links(target_doc_id);

-- 全文检索虚拟表（SQLite FTS5 trigram 兼容中英文子串搜索）
CREATE VIRTUAL TABLE documents_fts USING fts5(
  document_id UNINDEXED,
  workspace_id UNINDEXED,
  title,
  plain_text,
  tokenize = 'trigram'
);

-- ==================== 3. 媒体资源与公开发布 ====================

CREATE TABLE assets (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  uploader_id TEXT NOT NULL REFERENCES users(id),
  r2_key TEXT NOT NULL UNIQUE,
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX idx_assets_workspace ON assets(workspace_id, deleted_at);

CREATE TABLE published_documents (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL UNIQUE REFERENCES documents(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  slug TEXT NOT NULL UNIQUE,
  visibility TEXT NOT NULL DEFAULT 'unlisted', -- 'unlisted' | 'public'
  include_children INTEGER NOT NULL DEFAULT 0, -- 是否发布整棵子树
  auto_publish INTEGER NOT NULL DEFAULT 0,     -- 是否随草稿保存自动重新发布
  password_hash TEXT,                          -- 可选访问密码
  custom_domain TEXT UNIQUE,                   -- Phase 4 自定义域名预留
  seo_title TEXT,
  seo_description TEXT,
  og_image_asset_id TEXT,
  published_version INTEGER NOT NULL DEFAULT 1,
  snapshot_html TEXT,                          -- 预编译净化后的 HTML（大内容可落 R2）
  snapshot_toc_json TEXT,                      -- 预提取目录 JSON
  snapshot_r2_key TEXT,
  expires_at INTEGER,
  published_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_published_slug ON published_documents(slug);

-- 公开页引用资产白名单（控制 R2 私有文件仅在发布状态下对外可读）
CREATE TABLE published_assets (
  publish_id TEXT NOT NULL REFERENCES published_documents(id) ON DELETE CASCADE,
  asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  PRIMARY KEY (publish_id, asset_id)
);

-- ==================== 4. 日程提醒与多渠道推送 ====================

CREATE TABLE notification_channels (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,                       -- 用户自定义名称，如“工作飞书群”
  type TEXT NOT NULL,                       -- 'feishu' | 'dingtalk' | 'telegram' | 'bark' | 'email' | 'webhook' | ...
  config_encrypted TEXT NOT NULL,           -- AES-GCM 加密的 JSON 凭证与配置
  is_default INTEGER NOT NULL DEFAULT 0,    -- 新建提醒时是否默认勾选
  is_enabled INTEGER NOT NULL DEFAULT 1,
  last_tested_at INTEGER,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_channels_user ON notification_channels(user_id, is_enabled);

CREATE TABLE reminders (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  document_id TEXT REFERENCES documents(id) ON DELETE SET NULL,
  block_anchor TEXT,                        -- 文档内锚点/块 ID
  title TEXT NOT NULL,
  description TEXT,
  priority TEXT NOT NULL DEFAULT 'normal',  -- 'low' | 'normal' | 'high'
  timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
  start_at INTEGER NOT NULL,                -- 首次提醒时间 (UTC ms)
  rrule TEXT,                               -- RFC 5545 重复规则，单次提醒为 NULL
  advance_minutes INTEGER NOT NULL DEFAULT 0,
  next_trigger_at INTEGER,                  -- 下一次实际触发时间戳 (UTC ms)，用于 Cron 索引扫描
  last_triggered_at INTEGER,
  status TEXT NOT NULL DEFAULT 'active',    -- 'active' | 'snoozed' | 'paused' | 'completed' | 'expired'
  version INTEGER NOT NULL DEFAULT 1,
  sync_seq INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
-- Cron 扫描核心复合索引：仅扫描极少量到期记录，极大节省 D1 rows_read
CREATE INDEX idx_reminders_due ON reminders(status, next_trigger_at)
  WHERE deleted_at IS NULL AND next_trigger_at IS NOT NULL;
CREATE INDEX idx_reminders_user_sync ON reminders(user_id, sync_seq);

CREATE TABLE reminder_channels (
  reminder_id TEXT NOT NULL REFERENCES reminders(id) ON DELETE CASCADE,
  channel_id TEXT NOT NULL REFERENCES notification_channels(id) ON DELETE CASCADE,
  PRIMARY KEY (reminder_id, channel_id)
);

-- 推送投递日志与幂等控制表
CREATE TABLE reminder_deliveries (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,     -- "{reminder_id}:{scheduled_at}:{channel_id}"
  reminder_id TEXT NOT NULL REFERENCES reminders(id) ON DELETE CASCADE,
  channel_id TEXT NOT NULL REFERENCES notification_channels(id) ON DELETE CASCADE,
  scheduled_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',    -- 'queued' | 'sent' | 'failed' | 'deferred'
  attempt_count INTEGER NOT NULL DEFAULT 0,
  response_code INTEGER,
  error_message TEXT,
  sent_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_deliveries_reminder ON reminder_deliveries(reminder_id, created_at DESC);

-- 工作区单调自增同步序列生成器（用于 App 增量同步游标）
CREATE TABLE sync_sequences (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  current_seq INTEGER NOT NULL DEFAULT 0
);
```

---

## 5. API 接口规范设计（API-First）

### 5.1 接口约定
- **协议与文档**：RESTful JSON API，基于 **Hono + `@hono/zod-openapi`** 自动生成 OpenAPI 3.1 规范与强类型前端 / App SDK。
- **版本前缀**：`/api/v1/*`；公开渲染路由独立于 `/p/*` 与 `/p-assets/*`。
- **统一响应信封**：
  ```json
  // 成功
  { "ok": true, "data": { ... }, "meta": { "requestId": "req_01J..." } }
  // 失败
  { "ok": false, "error": { "code": "DOC_VERSION_CONFLICT", "message": "文档已在其他端更新", "details": { "serverVersion": 12 } } }
  ```

### 5.2 核心 API 分组总览

| 模块 | 方法与路径 | 说明 |
| :--- | :--- | :--- |
| **认证** | `POST /api/v1/auth/register` / `login` | 邮箱密码或 Magic Link/OTP 登录（接入 Turnstile） |
| | `GET /api/v1/auth/oauth/:provider` | GitHub / Google / Apple OAuth 登录 |
| | `POST /api/v1/auth/refresh` / `logout` | Refresh Token 轮换与吊销（兼容 Cookie 与 Body 传参） |
| | `GET /api/v1/auth/me` | 获取当前用户、时区与免打扰配置 |
| **文档** | `GET /api/v1/documents/tree` | 获取工作区轻量文档树（不含正文） |
| | `POST /api/v1/documents` | 新建文档（支持指定 `parent_id` 与位置） |
| | `GET /api/v1/documents/:id` | 获取文档详情、正文与关联提醒/反向链接 |
| | `PATCH /api/v1/documents/:id` | 保存文档内容/标题/标签（带 `version` 乐观锁校验） |
| | `POST /api/v1/documents/:id/move` | 拖拽移动节点（调整 `parent_id` 与 Fractional Index） |
| | `DELETE /api/v1/documents/:id` | 移入回收站（`?permanent=true` 彻底删除） |
| | `GET /api/v1/documents/:id/revisions` | 查询历史版本列表与指定版本回滚 |
| | `GET /api/v1/search?q=关键词` | FTS5 全文检索（支持按标签、时间过滤） |
| **资源** | `POST /api/v1/assets/upload` | 上传图片/附件至 R2（支持校验 MIME、大小上限与 SHA-256 去重） |
| | `GET /api/v1/assets/:id` | 鉴权后流式读取私有媒体资源 |
| **发布** | `POST /api/v1/documents/:id/publish` | 首次发布或更新发布快照（触发 HTML 预渲染 + 写 KV） |
| | `DELETE /api/v1/documents/:id/publish` | 取消发布（同步清理 KV、缓存与公开资产白名单） |
| | `GET /p/:slug` | 公开访问 SSR 页面（Public Worker） |
| | `POST /p/:slug/unlock` | 加密公开页密码校验并下发访问 Cookie |
| **提醒** | `GET /api/v1/reminders` | 按时间范围/状态/关联文档查询提醒列表 |
| | `POST /api/v1/reminders` | 创建单次或 RRULE 循环提醒（可绑定多个渠道） |
| | `PATCH /api/v1/reminders/:id` | 修改规则/时间/渠道，重算 `next_trigger_at` |
| | `POST /api/v1/reminders/:id/complete` | 标记完成（循环提醒可推进至下一周期） |
| | `POST /api/v1/reminders/:id/snooze` | 推迟提醒（如 `+15m`, `+1h`, `tomorrow_9am`） |
| | `GET /api/v1/reminders/:id/deliveries` | 查看各渠道推送投递历史与失败详情 |
| | `GET /api/v1/calendar/:token.ics` | 标准 iCalendar 日历订阅源 |
| **推送渠道** | `GET / POST / PATCH / DELETE /api/v1/channels` | 管理多平台推送渠道（返回时自动脱敏密钥） |
| | `POST /api/v1/channels/:id/test` | 立即发送一条测试通知验证配置有效性 |
| **App 同步** | `GET /api/v1/sync/pull?cursor=1024&limit=100` | 拉取自指定 `sync_seq` 后的所有增量变更（含软删除墓碑） |
| | `POST /api/v1/sync/push` | 批量提交离线期间的本地增删改变更并返回冲突结果 |
| | `POST / DELETE /api/v1/devices` | 注册/注销移动端设备与 APNs/FCM/WebPush Token |

---

## 6. 面向未来 App 端的架构预留设计

为了保证后期开发 iOS / Android / 桌面端 App 时“直接接入、无需推倒重来”，需要在架构第一阶段落定以下四项基石：

### 6.1 双模式无状态认证（Web + Native App 共存）
- **Access Token (JWT, 15 分钟)** + **Refresh Token (30 天，支持轮换与复用检测)**：
  - **Web 端**：Token 通过 `HttpOnly; Secure; SameSite=Lax` Cookie 传输，防范 XSS 窃取。
  - **App 端**：登录请求携带 `X-Client-Type: native`，Token 返回于响应体并存入 OS 安全存储（iOS Keychain / Android Keystore），请求头携带 `Authorization: Bearer <access_token>`。
- **合规提前预留**：如果支持 Google / GitHub 第三方登录，Apple App Store 审核要求同步提供 **Sign in with Apple**，因此 `auth_accounts` 表在设计期即支持 `provider = 'apple'`。

### 6.2 离线优先与增量同步协议（Offline-First Sync）
笔记与日程类 App 的核心体验是“地铁无网也能写、能看日程，联网自动同步”：
1. **客户端生成主键**：使用 **UUIDv7 / ULID**，客户端离线新建文档或提醒时直接生成全局唯一 ID，联网无需 ID 映射替换。
2. **基于单调序号 `sync_seq` 的增量拉取**：
   - 不用客户端本地时钟做增量游标（防止用户手机时间不准导致漏同步）。
   - 每次服务端写入（新建、更新、软删除）在事务内递增 `sync_sequences.current_seq` 并写入记录的 `sync_seq`。
   - App 启动或恢复网络时调用 `GET /api/v1/sync/pull?cursor={last_seq}`，增量拉取变更并合并到本地 SQLite（如 Expo SQLite / WatermelonDB / Drift）。
3. **冲突处理策略（绝不静默丢数据）**：
   - App 离线编辑文档提交时携带基准 `base_version`。
   - 若服务端版本一致 -> 正常更新并递增版本。
   - 若服务端已被 Web 端修改（`409 Conflict`）-> 服务端保留线上最新版本，同时自动将客户端的离线内容创建为一份“**冲突副本（文档名 - 冲突副本 YYYY-MM-DD HH:mm）**”（与 Obsidian/Notion 策略一致），确保用户文字零丢失。

### 6.3 推送与深链统一协议（Deep Linking）
- 所有推送消息（无论发往飞书、邮件还是未来 APNs/FCM）统一采用 Universal Links / App Links URL（如 `https://docat.app/docs/{docId}?anchor={blockId}`）。
- 未来 App 发布后，只需在站点根目录托管 `/.well-known/apple-app-site-association`（iOS）与 `/.well-known/assetlinks.json`（Android），点击任意渠道的通知即可在已安装 App 的设备上直接唤起 App 并定位到对应文档或提醒，未安装时自动平滑降级到 Web 页面！

### 6.4 跨端代码复用建议
- 推荐 **TypeScript 全栈 Monorepo**：未来 App 优先推荐 **React Native (Expo)**（或桌面端 **Tauri**），可直接复用 `packages/shared` 中的 Zod 校验规则、TypeScript 类型定义、API SDK、RRULE 解析器与同步状态机逻辑。

---

## 7. 安全、隐私与可观测性设计

1. **推送凭证静态加密**：
   - 用户的飞书/钉钉 Webhook、Telegram Bot Token、Bark Key 等敏感凭证在写入 D1 前，统一使用 Workers Secrets 托管的主密钥（`CHANNEL_ENCRYPTION_KEY`）经 Web Crypto API **`AES-256-GCM`**（随机 96-bit IV）加密存储，且 API 查询接口仅返回掩码（如 `https://open.feishu.cn/...****8a2f`）。
2. **自定义 Webhook SSRF 防护**：
   - 校验用户配置的 Webhook URL 必须为 `https://` 协议，禁止指向 `localhost`、`127.0.0.0/8`、`10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`、`169.254.0.0/16`、IPv6 内网地址以及自身域名（防止递归死循环推送）。
   - 推送请求设置严格超时（如 8s）与响应体读取上限，防止慢速恶意端点耗尽 Worker 资源。
3. **公开页面 XSS 防护与 CSP**：
   - Markdown 预渲染 HTML 时必须经过严格的白名单 Sanitizer（过滤 `<script>`、`<iframe>` 危险属性、`javascript:` 协议等）。
   - Public Worker 响应强制附带 `Content-Security-Policy`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: strict-origin-when-cross-origin`。
4. **防刷与限流**：
   - 登录、注册、公开页密码解锁接入 **Cloudflare Turnstile**。
   - 利用 Cloudflare WAF Rate Limiting Rules 对 `/api/v1/auth/*`、`/api/v1/channels/*/test`、`/api/v1/assets/upload` 施加 IP 级别限流。
5. **可观测性与数据备份**：
   - 启用 **Cloudflare Workers Logs** 输出结构化 JSON 日志（含 `requestId`, `userId`, `route`, `durationMs`），关键异常接入 Sentry。
   - 监控 Queues 死信队列（DLQ）积压，推送连续失败超过阈值（如连续 5 次 401/404）自动暂停该渠道并在 Web 端展示红点告警。
   - 利用每日 Cron 或 GitHub Actions 调用 D1 Export 定期备份数据库快照至私有 R2 Bucket（保留最近 30 天）。

---

## 8. 推荐技术栈与 Monorepo 目录结构

### 8.1 推荐技术选型

| 层级 | 推荐选型 | 理由 |
| :--- | :--- | :--- |
| **工程管理** | `pnpm` + `Turborepo` + `TypeScript 5.x` | 极速依赖安装、前后端与未来 App 共享类型与工具包 |
| **后端框架** | `Hono` + `@hono/zod-openapi` | 专为 Cloudflare Workers 打造的超轻量框架，路由极快，自动生成 OpenAPI |
| **ORM / 迁移** | `Drizzle ORM` + `drizzle-kit` | 原生完美支持 Cloudflare D1，零运行时冷启动开销，类型推导极佳 |
| **前端框架** | `React 19` + `Vite` + `TanStack Router & Query` + `Tailwind CSS` + `shadcn/ui` | 生态最成熟、类 Notion UI 极易打磨、静态构建直出 Pages / Workers Assets |
| **Markdown 编辑器** | `TipTap (ProseMirror)` + `KaTeX` + `Mermaid` + `Shiki` | 高度可定制的斜杠命令与块级体验，社区插件丰富 |
| **日程规则解析** | `rrule` (RFC 5545) + `luxon` / `date-fns-tz` | 精准处理跨时区与夏令时循环提醒 |
| **公开页渲染** | `unified` (`remark` + `rehype` + `rehype-sanitize` + `shiki`) | 在发布阶段一次编译出高质量、安全、带代码高亮的静态 HTML |
| **测试与本地开发** | `Wrangler CLI` + `Vitest` + `@cloudflare/vitest-pool-workers` | 本地一键模拟 D1 / R2 / KV / Queues / Cron 全套环境 |

### 8.2 Monorepo 目录结构规划

```text
Docat/
├── apps/
│   ├── web/                    # 主应用前端 (React + Vite + TipTap -> Cloudflare Pages / Workers Assets)
│   ├── api/                    # 核心 API + Cron 调度 + Queue 消费 (Hono -> Cloudflare Workers)
│   ├── public-site/            # 公开文档边缘渲染服务 (Hono SSR -> Cloudflare Workers)
│   └── mobile/                 # [Phase 3] 未来 App 端 (React Native / Expo)
├── packages/
│   ├── db/                     # Drizzle Schema、SQL 迁移文件与查询封装
│   ├── shared/                 # 共享 Zod Schema、TypeScript 类型、错误码、Fractional Index、RRULE 工具
│   ├── notify/                 # 多平台推送适配器 (Feishu/Telegram/Bark/Email/Webhook/...)
│   ├── markdown/               # Markdown 安全渲染、TOC 提取、资源引用解析、纯文本摘要提取
│   └── sdk/                    # 基于 OpenAPI 自动生成的类型安全 API Client (供 Web & App 共用)
├── docs/                       # 扩展设计文档、ADR 架构决策记录
├── DESIGN.md                   # 本文档（系统总体架构设计）
├── turbo.json
├── pnpm-workspace.yaml
└── package.json
```

---

## 9. Cloudflare 配额、成本评估与避坑指南

### 9.1 Free Tier 与 Paid Plan（$5/月）配额对比

| 服务 | Free Tier（$0/月，个人/MVP 完全够用） | Workers Paid Plan（$5/月基础费起） | Docat 消耗特征 |
| :--- | :--- | :--- | :--- |
| **Workers** | 10 万次请求/天；单次 CPU 10ms | 1,000 万次请求/月；3,000 万 CPU ms/月；单次 CPU 最长 5 分钟 | API + 公开页 + 每分钟 Cron（每天固定仅消耗 1,440 次 Cron 调用） |
| **D1** | 500 万行读/天；10 万行写/天；5 GB 存储 | 250 亿行读/月；5,000 万行写/月；含 5 GB 存储 | 做好复合索引后，个人或数百人团队远低于免费上限 |
| **R2** | 10 GB 存储/月；100 万写/月；1,000 万读/月；**出网流量永久免费** | 存储约 $0.0185/GB·月；**出网流量永久免费** | 存图片附件性价比极高，不怕公开文档爆火产生天价流量费 |
| **KV** | 10 万读/天；**1,000 写/天**；1 GB 存储 | 1,000 万读/月；100 万写/月；1 GB 存储 | 仅用于“发布/更新公开页”写入，读多写少完美契合 |
| **Queues** | 1 万次操作/天；消息保留 24 小时 | 100 万次操作/月；消息保留最长 14 天 | 每条推送约消耗 3 次操作（写/读/删），免费版可支撑 ~3,000 条/天推送 |

### 9.2 关键避坑指南（Engineering Gotchas）
1. **Free Tier 10ms CPU 限制**：在公开页发布时若对超长文档执行 Shiki 全量代码高亮，可能逼近 10ms CPU 上限。
   - **解法**：免费阶段代码高亮可采用轻量级 Prism/Highlight.js（仅按需加载语言）或客户端渐进增强高亮；升级 $5/月 Paid Plan 后单次 CPU 上限直接放宽至 30s~5min，完全无忧。
2. **D1 扫表行数陷阱**：每分钟 Cron 扫描提醒时，若缺少 `(status, next_trigger_at)` 索引会导致全表扫描，快速烧光 `rows_read`。务必使用第 4 节设计的局部复合索引！
3. **KV 最终一致性延迟**：KV 全球同步最长可能有数秒~60 秒延迟。用户点击“更新发布”后立即预览自己的公开页时，预览按钮可携带 `?preview=1` 绕过缓存直连 D1，避免误以为发布未生效。
4. **Workers 本地开发一致性**：全程使用 `wrangler dev`（底层为 Miniflare/workerd）本地模拟 D1/R2/KV/Queues，确保本地与线上行为一致；避免在后端依赖 Node.js 原生 C++ 插件（优先使用 Web Crypto API 与纯 JS/WASM 库）。

---

## 10. 分阶段实施路线图（Roadmap）

### Phase 1：核心闭环 MVP（预计 2~4 周）
- [ ] 初始化 `pnpm + Turborepo` Monorepo 与 Wrangler 多环境配置（`dev` / `prod`）。
- [ ] 完成 D1 Drizzle Schema 与基础鉴权（邮箱 OTP / GitHub OAuth + JWT/Refresh Token 双模式）。
- [ ] 实现文档 CRUD、层级树（Fractional Indexing 拖拽排序）、TipTap Markdown 编辑器与 R2 图片上传。
- [ ] 实现单次/基础循环提醒 + Cron 扫描 + Queues 消费，首批接入 **飞书、Telegram、Bark、Email、自定义 Webhook** 5 个高频渠道（含测试发送与投递日志）。
- [ ] 实现单页快照发布、公开页 SSR 边缘渲染（KV 缓存）与公开资产安全白名单访问。

### Phase 2：体验完善与知识库增强（预计 3~4 周）
- [ ] 上线 D1 FTS5 全文搜索、标签系统、收藏夹、回收站与双向链接（Backlinks）。
- [ ] 实现文档版本历史快照（R2 存储）与一键回滚、全量 Markdown + 附件 ZIP 导出。
- [ ] 增强公开发布：支持**整棵文档树发布（带目录侧边栏）**、密码访问、自动过期、SEO Sitemap。
- [ ] 补全日程生态：完整 RFC 5545 RRULE 可视化配置、文档内联提醒、免打扰时段、推迟（Snooze）、`.ics` 日历订阅、补齐钉钉/企业微信/Discord/Slack/Web Push 等渠道。

### Phase 3：App 端落地与离线优先同步（预计 4~6 周）
- [ ] 完善服务端增量同步接口（`/api/v1/sync/pull` & `/push`）与冲突副本机制。
- [ ] 上线 Apple Sign-In、Universal Links / App Links 托管配置、APNs / FCM 推送适配器。
- [ ] 基于 `packages/shared` 与 `packages/sdk` 构建移动端 App（React Native / Expo）或桌面端（Tauri），实现本地 SQLite 离线读写与原生通知直达。

### Phase 4：高级协作与 AI 赋能（长期演进）
- [ ] 引入 **Durable Objects + Yjs**，实现类 Notion 的多人实时协同编辑与多端光标同步。
- [ ] 引入 **Workers AI + Vectorize**，实现个人知识库语义搜索、AI 写作助手与自然语言创建日程（如“每周五下午 4 点发飞书提醒我写周报”）。
- [ ] 接入 **Cloudflare for SaaS**，支持公开知识库绑定自定义域名与自动 SSL 证书签发。
