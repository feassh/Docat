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
});
