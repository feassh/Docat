export interface PublicNavNode {
  documentId: string;
  parentId: string | null;
  childSlug: string | null;
  title: string;
  icon: string | null;
  depth: number;
}

export interface PublicSubPage {
  documentId: string;
  childSlug: string;
  title: string;
  icon: string | null;
  html: string;
  toc: Array<{ id: string; text: string; level: number }>;
  readingTimeMinutes: number;
  seoDescription: string | null;
  updatedAt: number;
}

export interface PublicSearchEntry {
  childSlug: string | null;
  title: string;
  icon: string | null;
  excerpt: string;
}

export interface PublicPageData {
  publishId: string;
  documentId: string;
  slug: string;
  title: string;
  icon: string | null;
  authorName: string;
  visibility: 'unlisted' | 'public';
  includeChildren?: boolean;
  hasPassword: boolean;
  passwordHash: string | null;
  seoTitle: string | null;
  seoDescription: string | null;
  ogImageAssetId?: string | null;
  coverUrl?: string | null;
  html: string;
  toc: Array<{ id: string; text: string; level: number }>;
  navTree?: PublicNavNode[];
  childPages?: Record<string, PublicSubPage>;
  searchIndex?: PublicSearchEntry[];
  readingTimeMinutes: number;
  publishedVersion: number;
  expiresAt: number | null;
  publishedAt: number;
  updatedAt: number;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDate(ms: number): string {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(ms));
}

const BASE_STYLES = `
:root {
  --bg: #ffffff;
  --surface: #f8f9fa;
  --text: #191919;
  --muted: #6b7280;
  --border: #e5e7eb;
  --accent: #2563eb;
  --code-bg: #f3f4f6;
  --hl-kw: #7c3aed;
  --hl-str: #059669;
  --hl-num: #d97706;
  --hl-cm: #6b7280;
}
[data-theme="dark"] {
  --bg: #111214;
  --surface: #1a1c1f;
  --text: #eceef1;
  --muted: #9ca3af;
  --border: #2a2d33;
  --accent: #60a5fa;
  --code-bg: #1f2228;
  --hl-kw: #c084fc;
  --hl-str: #34d399;
  --hl-num: #fbbf24;
  --hl-cm: #6b7280;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--text);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  line-height: 1.75;
  -webkit-font-smoothing: antialiased;
}
.topbar {
  position: sticky; top: 0; z-index: 30;
  backdrop-filter: blur(10px);
  background: color-mix(in srgb, var(--bg) 88%, transparent);
  border-bottom: 1px solid var(--border);
  padding: 12px 24px;
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
}
.brand { display: flex; align-items: center; gap: 8px; font-weight: 600; font-size: 14px; color: var(--text); text-decoration: none; }
.topbar-actions { display: flex; align-items: center; gap: 8px; }
.theme-btn, .nav-toggle {
  border: 1px solid var(--border); background: var(--surface); color: var(--text);
  border-radius: 8px; padding: 6px 10px; font-size: 12px; cursor: pointer;
}
.nav-toggle { display: inline-flex; }
.layout {
  max-width: 1280px; margin: 0 auto; padding: 36px 24px 80px;
  display: grid; grid-template-columns: minmax(0, 1fr); gap: 36px;
}
@media (min-width: 980px) {
  .nav-toggle { display: none; }
  .layout.has-toc { grid-template-columns: minmax(0, 760px) 220px; justify-content: center; }
  .layout.has-tree { grid-template-columns: 240px minmax(0, 760px); justify-content: center; }
  .layout.has-tree.has-toc { grid-template-columns: 240px minmax(0, 1fr) 210px; }
}
.tree-sidebar {
  display: none;
  border-right: 1px solid var(--border);
  padding-right: 16px;
}
.tree-sidebar.open {
  display: block;
  border-right: none;
  border-bottom: 1px solid var(--border);
  padding-bottom: 16px;
  margin-bottom: 12px;
}
@media (min-width: 980px) {
  .tree-sidebar {
    display: block;
    position: sticky; top: 76px; align-self: start;
    max-height: calc(100vh - 96px); overflow-y: auto;
  }
}
.tree-heading {
  font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.06em;
  color: var(--muted); margin-bottom: 10px; padding-left: 8px;
}
.tree-search-wrap { margin-bottom: 12px; position: relative; }
.tree-search {
  width: 100%; border: 1px solid var(--border); background: var(--surface); color: var(--text);
  border-radius: 8px; padding: 7px 10px; font-size: 12.5px; outline: none;
}
.tree-search:focus { border-color: var(--accent); }
.tree-search-results {
  margin-top: 6px; border: 1px solid var(--border); border-radius: 8px;
  background: var(--bg); max-height: 260px; overflow-y: auto; display: none;
}
.tree-search-results.visible { display: block; }
.tree-search-item {
  display: block; padding: 8px 10px; text-decoration: none; color: var(--text);
  border-bottom: 1px solid var(--border);
}
.tree-search-item:last-child { border-bottom: none; }
.tree-search-item:hover { background: var(--surface); }
.tree-search-title { font-size: 13px; font-weight: 600; }
.tree-search-excerpt { font-size: 11.5px; color: var(--muted); margin-top: 2px; line-height: 1.4; }
.tree-link {
  display: flex; align-items: center; gap: 6px;
  text-decoration: none; color: var(--muted);
  font-size: 13.5px; padding: 6px 10px; border-radius: 8px; margin-bottom: 2px;
}
.tree-link:hover { background: var(--surface); color: var(--text); }
.tree-link.active { background: var(--surface); color: var(--accent); font-weight: 600; }
.breadcrumb { font-size: 12.5px; color: var(--muted); margin-bottom: 14px; display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.breadcrumb a { color: var(--muted); text-decoration: none; }
.breadcrumb a:hover { color: var(--accent); text-decoration: underline; }
.doc-header { margin-bottom: 32px; border-bottom: 1px solid var(--border); padding-bottom: 24px; }
.doc-cover { margin-bottom: 24px; border-radius: 14px; overflow: hidden; border: 1px solid var(--border); max-height: 300px; }
.doc-cover img { width: 100%; height: 260px; object-fit: cover; display: block; }
.doc-icon { font-size: 42px; line-height: 1; margin-bottom: 14px; }
.doc-title { margin: 0 0 12px; font-size: 34px; font-weight: 700; letter-spacing: -0.02em; line-height: 1.25; }
.doc-meta { display: flex; flex-wrap: wrap; gap: 14px; font-size: 13px; color: var(--muted); }
.prose h1, .prose h2, .prose h3, .prose h4 { margin-top: 1.8em; margin-bottom: 0.6em; line-height: 1.35; scroll-margin-top: 72px; }
.prose h1 { font-size: 1.85rem; }
.prose h2 { font-size: 1.45rem; border-bottom: 1px solid var(--border); padding-bottom: 0.3em; }
.prose h3 { font-size: 1.2rem; }
.prose p { margin: 0.9em 0; }
.prose a { color: var(--accent); text-decoration: underline; text-underline-offset: 3px; }
.prose img { max-width: 100%; height: auto; border-radius: 10px; border: 1px solid var(--border); margin: 16px 0; display: block; }
.prose code {
  background: var(--code-bg); padding: 2px 6px; border-radius: 5px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.88em;
}
.prose pre {
  position: relative;
  background: var(--code-bg); padding: 16px; border-radius: 10px;
  overflow-x: auto; border: 1px solid var(--border); line-height: 1.55;
}
.prose pre code { background: transparent; padding: 0; font-size: 0.86em; }
.prose pre .copy-code-btn {
  position: absolute; top: 8px; right: 8px;
  border: 1px solid var(--border); background: var(--bg); color: var(--muted);
  border-radius: 6px; padding: 3px 9px; font-size: 11.5px; cursor: pointer;
  opacity: 0; transition: opacity 0.15s ease, color 0.15s ease;
}
.prose pre:hover .copy-code-btn, .prose pre .copy-code-btn:focus { opacity: 1; }
.prose pre .copy-code-btn:hover { color: var(--text); border-color: var(--accent); }
.hl-kw { color: var(--hl-kw); font-weight: 500; }
.hl-str { color: var(--hl-str); }
.hl-num { color: var(--hl-num); }
.hl-cm { color: var(--hl-cm); font-style: italic; }
.prose blockquote {
  margin: 1.2em 0; padding: 12px 16px; border-left: 4px solid var(--border);
  background: var(--surface); border-radius: 0 8px 8px 0; color: var(--text);
}
.prose blockquote.docat-callout-note { border-left-color: #3b82f6; }
.prose blockquote.docat-callout-tip { border-left-color: #10b981; }
.prose blockquote.docat-callout-important { border-left-color: #8b5cf6; }
.prose blockquote.docat-callout-warning { border-left-color: #f59e0b; }
.prose blockquote.docat-callout-caution { border-left-color: #ef4444; }
.prose table { width: 100%; border-collapse: collapse; margin: 1.2em 0; font-size: 14px; }
.prose th, .prose td { border: 1px solid var(--border); padding: 8px 12px; text-align: left; }
.prose th { background: var(--surface); font-weight: 600; }
.prose ul.contains-task-list { list-style: none; padding-left: 0; }
.prose li.task-list-item { display: flex; align-items: baseline; gap: 8px; }
.pager {
  margin-top: 48px; padding-top: 24px; border-top: 1px solid var(--border);
  display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px;
}
.pager-card {
  display: block; padding: 14px 16px; border: 1px solid var(--border); border-radius: 10px;
  text-decoration: none; color: var(--text); background: var(--surface);
}
.pager-card:hover { border-color: var(--accent); }
.pager-label { font-size: 11px; color: var(--muted); margin-bottom: 4px; }
.pager-title { font-size: 14px; font-weight: 600; }
.toc { display: none; }
@media (min-width: 980px) {
  .toc { display: block; position: sticky; top: 76px; align-self: start; max-height: calc(100vh - 96px); overflow-y: auto; }
}
.toc-title { font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); margin-bottom: 10px; }
.toc a { display: block; font-size: 13px; color: var(--muted); text-decoration: none; padding: 4px 0; border-left: 2px solid transparent; padding-left: 10px; }
.toc a:hover { color: var(--text); border-left-color: var(--accent); }
.toc a.lvl-3 { padding-left: 20px; }
.toc a.lvl-4 { padding-left: 30px; }
.footer { margin-top: 56px; padding-top: 20px; border-top: 1px solid var(--border); font-size: 12px; color: var(--muted); }
`;

export function renderPublicPageHtml(
  root: PublicPageData,
  siteName: string,
  activeChildSlug: string | null = null,
  baseOrigin = '',
): string {
  const activeSub = activeChildSlug ? root.childPages?.[activeChildSlug] : undefined;
  const pageTitle = activeSub ? activeSub.title : root.title;
  const pageIcon = activeSub ? activeSub.icon : root.icon;
  const pageHtml = activeSub ? activeSub.html : root.html;
  const pageToc = activeSub ? activeSub.toc : root.toc;
  const pageReadTime = activeSub ? activeSub.readingTimeMinutes : root.readingTimeMinutes;
  const pageUpdatedAt = activeSub ? activeSub.updatedAt : root.updatedAt;

  const title = escapeHtml(activeSub ? `${activeSub.title} - ${root.title}` : root.seoTitle || root.title);
  const desc = escapeHtml(
    (activeSub ? activeSub.seoDescription : root.seoDescription) ||
      `${pageTitle} — Published on ${siteName}`,
  );
  const robots = root.visibility === 'public' ? 'index, follow' : 'noindex, nofollow';

  const navTree = root.includeChildren && root.navTree && root.navTree.length > 1 ? root.navTree : [];
  const hasTree = navTree.length > 0;
  const searchEntries =
    hasTree && root.searchIndex && root.searchIndex.length > 0
      ? root.searchIndex
      : hasTree
        ? navTree.map((n) => ({
            childSlug: n.childSlug,
            title: n.title,
            icon: n.icon,
            excerpt: '',
          }))
        : [];
  const absOgImage =
    root.coverUrl && baseOrigin
      ? `${baseOrigin.replace(/\/$/, '')}${root.coverUrl}`
      : root.coverUrl || null;

  const pageHref = (node: PublicNavNode) =>
    node.childSlug
      ? `/p/${encodeURIComponent(root.slug)}/${encodeURIComponent(node.childSlug)}`
      : `/p/${encodeURIComponent(root.slug)}`;

  const treeHtml = hasTree
    ? `<aside class="tree-sidebar" id="treeSidebar">
        <div class="tree-search-wrap">
          <input class="tree-search" id="treeSearchInput" type="search" placeholder="搜索本知识库..." autocomplete="off" />
          <div class="tree-search-results" id="treeSearchResults"></div>
        </div>
        <div class="tree-heading">知识库目录</div>
        <nav>
          ${navTree
            .map((node) => {
              const isActive = (node.childSlug ?? null) === activeChildSlug;
              const padLeft = 10 + node.depth * 14;
              return `<a class="tree-link ${isActive ? 'active' : ''}" style="padding-left:${padLeft}px" href="${pageHref(node)}">
                <span>${escapeHtml(node.icon || '📄')}</span>
                <span>${escapeHtml(node.title)}</span>
              </a>`;
            })
            .join('')}
        </nav>
      </aside>`
    : '';

  // Prev / Next navigation for subtree documentation sites
  let pagerHtml = '';
  if (hasTree) {
    const activeIdx = navTree.findIndex((n) => (n.childSlug ?? null) === activeChildSlug);
    const prevNode = activeIdx > 0 ? navTree[activeIdx - 1] : null;
    const nextNode = activeIdx >= 0 && activeIdx < navTree.length - 1 ? navTree[activeIdx + 1] : null;
    if (prevNode || nextNode) {
      pagerHtml = `<nav class="pager">
        ${
          prevNode
            ? `<a class="pager-card" href="${pageHref(prevNode)}">
                <div class="pager-label">← 上一篇</div>
                <div class="pager-title">${escapeHtml(prevNode.icon || '📄')} ${escapeHtml(prevNode.title)}</div>
              </a>`
            : '<div></div>'
        }
        ${
          nextNode
            ? `<a class="pager-card" style="text-align:right" href="${pageHref(nextNode)}">
                <div class="pager-label">下一篇 →</div>
                <div class="pager-title">${escapeHtml(nextNode.icon || '📄')} ${escapeHtml(nextNode.title)}</div>
              </a>`
            : ''
        }
      </nav>`;
    }
  }

  const breadcrumbHtml =
    hasTree && activeSub
      ? `<div class="breadcrumb">
          <a href="/p/${encodeURIComponent(root.slug)}">${escapeHtml(root.title)}</a>
          <span>/</span>
          <span>${escapeHtml(activeSub.title)}</span>
        </div>`
      : '';

  const tocHtml =
    pageToc.length > 0
      ? `<aside class="toc">
          <div class="toc-title">本页目录</div>
          <nav>
            ${pageToc
              .map(
                (item) =>
                  `<a class="lvl-${item.level}" href="#${escapeHtml(item.id)}">${escapeHtml(item.text)}</a>`,
              )
              .join('')}
          </nav>
        </aside>`
      : '';

  const layoutClasses = ['layout', hasTree ? 'has-tree' : '', pageToc.length > 0 ? 'has-toc' : '']
    .filter(Boolean)
    .join(' ');

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${title} | ${escapeHtml(siteName)}</title>
  <meta name="description" content="${desc}" />
  <meta name="robots" content="${robots}" />
  <meta property="og:title" content="${title}" />
  <meta property="og:description" content="${desc}" />
  <meta property="og:type" content="article" />
  ${absOgImage ? `<meta property="og:image" content="${escapeHtml(absOgImage)}" />\n  <meta name="twitter:card" content="summary_large_image" />` : ''}
  <style>${BASE_STYLES}</style>
  <script>
    (function(){
      var saved = localStorage.getItem('docat_pub_theme');
      if (saved === 'dark' || (!saved && matchMedia('(prefers-color-scheme: dark)').matches)) {
        document.documentElement.setAttribute('data-theme', 'dark');
      }
    })();
  </script>
</head>
<body>
  <header class="topbar">
    <a class="brand" href="/p/${encodeURIComponent(root.slug)}">🐱 ${escapeHtml(hasTree ? root.title : siteName)}</a>
    <div class="topbar-actions">
      ${hasTree ? '<button class="nav-toggle" id="navToggle" type="button">目录导航</button>' : ''}
      <button class="theme-btn" id="themeToggle" type="button">切换明暗主题</button>
    </div>
  </header>
  <main class="${layoutClasses}">
    ${treeHtml}
    <article>
      ${breadcrumbHtml}
      <div class="doc-header">
        ${!activeSub && root.coverUrl ? `<div class="doc-cover"><img src="${escapeHtml(root.coverUrl)}" alt="${escapeHtml(pageTitle)}" /></div>` : ''}
        ${pageIcon ? `<div class="doc-icon">${escapeHtml(pageIcon)}</div>` : ''}
        <h1 class="doc-title">${escapeHtml(pageTitle)}</h1>
        <div class="doc-meta">
          <span>作者：${escapeHtml(root.authorName)}</span>
          <span>更新于：${escapeHtml(formatDate(pageUpdatedAt))}</span>
          <span>预计阅读 ${pageReadTime} 分钟</span>
        </div>
      </div>
      <div class="prose">
        ${pageHtml}
      </div>
      ${pagerHtml}
      <footer class="footer">
        由 ${escapeHtml(siteName)} 驱动 · Cloudflare Edge 全球加速发布
      </footer>
    </article>
    ${tocHtml}
  </main>
  ${
    hasTree && searchEntries.length > 0
      ? `<script type="application/json" id="docatSearchIndex">${JSON.stringify({
          slug: root.slug,
          items: searchEntries,
        }).replace(/</g, '\\u003c')}</script>`
      : ''
  }
  <script>
    document.getElementById('themeToggle').addEventListener('click', function() {
      var isDark = document.documentElement.getAttribute('data-theme') === 'dark';
      var next = isDark ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      localStorage.setItem('docat_pub_theme', next);
    });
    var navBtn = document.getElementById('navToggle');
    if (navBtn) {
      navBtn.addEventListener('click', function() {
        var el = document.getElementById('treeSidebar');
        if (el) el.classList.toggle('open');
      });
    }
    document.querySelectorAll('.prose pre').forEach(function(pre) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'copy-code-btn';
      btn.textContent = '复制';
      btn.addEventListener('click', function() {
        var code = pre.querySelector('code');
        var text = code ? code.textContent || '' : pre.textContent || '';
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(function() {
            btn.textContent = '已复制 ✓';
            setTimeout(function() { btn.textContent = '复制'; }, 1600);
          });
        }
      });
      pre.appendChild(btn);
    });
    var searchInput = document.getElementById('treeSearchInput');
    var searchResults = document.getElementById('treeSearchResults');
    var indexEl = document.getElementById('docatSearchIndex');
    if (searchInput && searchResults && indexEl) {
      var indexData = JSON.parse(indexEl.textContent || '{}');
      var items = indexData.items || [];
      var rootSlug = indexData.slug || '';
      function esc(s) {
        return String(s).replace(/[&<>"']/g, function(ch) {
          return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] || ch;
        });
      }
      searchInput.addEventListener('input', function() {
        var q = searchInput.value.trim().toLowerCase();
        if (!q) {
          searchResults.innerHTML = '';
          searchResults.classList.remove('visible');
          return;
        }
        var matches = items.filter(function(it) {
          return (it.title || '').toLowerCase().indexOf(q) !== -1 ||
                 (it.excerpt || '').toLowerCase().indexOf(q) !== -1;
        }).slice(0, 10);
        if (matches.length === 0) {
          searchResults.innerHTML = '<div style="padding:10px;font-size:12px;color:var(--muted)">未找到匹配页面</div>';
        } else {
          searchResults.innerHTML = matches.map(function(it) {
            var href = it.childSlug
              ? '/p/' + encodeURIComponent(rootSlug) + '/' + encodeURIComponent(it.childSlug)
              : '/p/' + encodeURIComponent(rootSlug);
            return '<a class="tree-search-item" href="' + href + '">'
              + '<div class="tree-search-title">' + esc(it.icon || '📄') + ' ' + esc(it.title) + '</div>'
              + (it.excerpt ? '<div class="tree-search-excerpt">' + esc(it.excerpt.slice(0, 90)) + '</div>' : '')
              + '</a>';
          }).join('');
        }
        searchResults.classList.add('visible');
      });
    }
  </script>
</body>
</html>`;
}

export function renderPasswordGateHtml(
  slug: string,
  title: string,
  siteName: string,
  errorMsg?: string,
  redirectPath?: string,
  turnstileSiteKey?: string | null,
): string {
  const cleanSiteKey = turnstileSiteKey?.trim() || '';
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="robots" content="noindex, nofollow" />
  <title>需要访问密码 | ${escapeHtml(siteName)}</title>
  ${cleanSiteKey ? '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>' : ''}
  <style>
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f8f9fa; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #111827; }
    .card { width: min(400px, 92vw); background: #fff; border: 1px solid #e5e7eb; border-radius: 14px; padding: 28px; box-shadow: 0 8px 30px rgba(0,0,0,0.06); }
    h1 { margin: 0 0 8px; font-size: 20px; }
    p { margin: 0 0 18px; font-size: 14px; color: #6b7280; }
    input { width: 100%; box-sizing: border-box; padding: 10px 12px; border: 1px solid #d1d5db; border-radius: 8px; font-size: 14px; margin-bottom: 12px; }
    button { width: 100%; padding: 10px 14px; background: #111827; color: #fff; border: none; border-radius: 8px; font-size: 14px; font-weight: 500; cursor: pointer; }
    .err { color: #dc2626; font-size: 13px; margin-bottom: 12px; }
    .ts-wrap { margin-bottom: 12px; }
  </style>
</head>
<body>
  <form class="card" method="POST" action="/p/${escapeHtml(slug)}/unlock">
    <h1>🔒 该页面受密码保护</h1>
    <p>文档「${escapeHtml(title)}」需要输入访问密码后才能查看。</p>
    ${errorMsg ? `<div class="err">${escapeHtml(errorMsg)}</div>` : ''}
    ${redirectPath ? `<input type="hidden" name="redirect" value="${escapeHtml(redirectPath)}" />` : ''}
    <input type="password" name="password" placeholder="请输入访问密码" required autofocus />
    ${cleanSiteKey ? `<div class="ts-wrap"><div class="cf-turnstile" data-sitekey="${escapeHtml(cleanSiteKey)}"></div></div>` : ''}
    <button type="submit">解锁阅读</button>
  </form>
</body>
</html>`;
}

export function renderErrorHtml(status: number, heading: string, message: string): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="robots" content="noindex, nofollow" />
  <title>${status} - ${escapeHtml(heading)}</title>
  <style>
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f9fafb; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #111827; }
    .box { text-align: center; padding: 32px; }
    .code { font-size: 48px; font-weight: 700; color: #9ca3af; }
    h1 { margin: 8px 0; font-size: 22px; }
    p { color: #6b7280; font-size: 14px; }
  </style>
</head>
<body>
  <div class="box">
    <div class="code">${status}</div>
    <h1>${escapeHtml(heading)}</h1>
    <p>${escapeHtml(message)}</p>
  </div>
</body>
</html>`;
}
