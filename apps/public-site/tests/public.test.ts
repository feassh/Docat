import { describe, expect, it } from 'vitest';
import { signUnlockToken, verifyUnlockToken } from '../src/crypto.js';
import { renderPasswordGateHtml, renderPublicPageHtml } from '../src/template.js';

describe('@docat/public-site', () => {
  it('signs and verifies HMAC unlock cookies per publishId', async () => {
    const secret = 'public-test-secret';
    const token = await signUnlockToken('pub-001', secret);
    expect(await verifyUnlockToken(token, 'pub-001', secret)).toBe(true);
    expect(await verifyUnlockToken(token, 'pub-002', secret)).toBe(false);
    expect(await verifyUnlockToken(token, 'pub-001', 'wrong-secret')).toBe(false);
  });

  it('renders SSR HTML with TOC, SEO meta, and escapes untrusted titles', () => {
    const html = renderPublicPageHtml(
      {
        publishId: 'pub-1',
        documentId: 'doc-1',
        slug: 'hello',
        title: '测试 <script>bad()</script>',
        icon: '🐱',
        authorName: 'Alice',
        visibility: 'unlisted',
        hasPassword: false,
        passwordHash: null,
        seoTitle: null,
        seoDescription: '摘要描述',
        html: '<h1 id="intro">介绍</h1><p>正文</p>',
        toc: [{ id: 'intro', text: '介绍', level: 1 }],
        readingTimeMinutes: 2,
        publishedVersion: 1,
        expiresAt: null,
        publishedAt: Date.now(),
        updatedAt: Date.now(),
      },
      'Docat',
    );
    expect(html).not.toContain('<script>bad()</script>');
    expect(html).toContain('&lt;script&gt;bad()&lt;/script&gt;');
    expect(html).toContain('noindex, nofollow');
    expect(html).toContain('href="#intro"');

    const gate = renderPasswordGateHtml('hello', '标题', 'Docat', '密码错误');
    expect(gate).toContain('密码错误');
    expect(gate).toContain('action="/p/hello/unlock"');
    expect(gate).not.toContain('cf-turnstile');

    const gateWithTurnstile = renderPasswordGateHtml(
      'hello',
      '标题',
      'Docat',
      undefined,
      '/p/hello',
      '0x4AAAAAAA_sitekey',
    );
    expect(gateWithTurnstile).toContain('cf-turnstile');
    expect(gateWithTurnstile).toContain('0x4AAAAAAA_sitekey');
  });

  it('renders P1 reader enhancements: syntax CSS, copy button script, og:image cover, and subtree search box', () => {
    const html = renderPublicPageHtml(
      {
        publishId: 'pub-2',
        documentId: 'doc-root',
        slug: 'docs-hub',
        title: '知识库首页',
        icon: '📚',
        authorName: 'Alice',
        visibility: 'public',
        includeChildren: true,
        hasPassword: false,
        passwordHash: null,
        seoTitle: null,
        seoDescription: '公开文档站',
        ogImageAssetId: 'asset-cover-1',
        coverUrl: '/p-assets/pub-2/asset-cover-1',
        html: '<pre data-lang="ts"><code><span class="hl-kw">const</span> x = <span class="hl-num">1</span>;</code></pre>',
        toc: [],
        navTree: [
          { documentId: 'doc-root', parentId: null, childSlug: null, title: '知识库首页', icon: '📚', depth: 0 },
          { documentId: 'doc-c1', parentId: 'doc-root', childSlug: 'guide', title: '快速上手', icon: '🚀', depth: 1 },
        ],
        childPages: {
          guide: {
            documentId: 'doc-c1',
            childSlug: 'guide',
            title: '快速上手',
            icon: '🚀',
            html: '<p>安装步骤</p>',
            toc: [],
            readingTimeMinutes: 1,
            seoDescription: '安装步骤',
            updatedAt: Date.now(),
          },
        },
        searchIndex: [
          { childSlug: null, title: '知识库首页', icon: '📚', excerpt: '欢迎来到知识库' },
          { childSlug: 'guide', title: '快速上手', icon: '🚀', excerpt: '安装步骤说明' },
        ],
        readingTimeMinutes: 1,
        publishedVersion: 2,
        expiresAt: null,
        publishedAt: Date.now(),
        updatedAt: Date.now(),
      },
      'Docat',
      null,
      'https://p.docat.app',
    );

    expect(html).toContain('property="og:image" content="https://p.docat.app/p-assets/pub-2/asset-cover-1"');
    expect(html).toContain('class="doc-cover"');
    expect(html).toContain('.hl-kw');
    expect(html).toContain('copy-code-btn');
    expect(html).toContain('id="treeSearchInput"');
    expect(html).toContain('id="docatSearchIndex"');
    expect(html).toContain('安装步骤说明');
  });
});
