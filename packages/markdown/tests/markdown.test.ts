import { describe, expect, it } from 'vitest';
import { compileMarkdown, extractAssetIds } from '../src/index.js';

describe('@docat/markdown', () => {
  it('strips XSS payloads while preserving safe GFM, TOC, and callouts', () => {
    const md = [
      '# Docat 架构指南',
      '',
      '> [!TIP]',
      '> 支持安全渲染与目录提取',
      '',
      '- [x] 完成 D1 Schema',
      '- [ ] 部署 Workers',
      '',
      '<script>alert("xss")</script>',
      '[bad](javascript:alert(1))',
      '',
      '![图1](docat-asset://01944c50-7b2e-7000-8000-000000000001)',
    ].join('\n');

    const result = compileMarkdown(md, { assetUrlPrefix: '/p-assets/pub-123' });

    expect(result.html).not.toContain('<script>');
    expect(result.html).not.toContain('javascript:');
    expect(result.html).toContain('docat-callout-tip');
    expect(result.html).toContain('/p-assets/pub-123/01944c50-7b2e-7000-8000-000000000001');
    expect(result.toc).toEqual([{ id: 'docat-架构指南', text: 'Docat 架构指南', level: 1 }]);
    expect(result.assetIds).toEqual(['01944c50-7b2e-7000-8000-000000000001']);
    expect(result.plainText).toContain('Docat 架构指南');
    expect(result.readingTimeMinutes).toBeGreaterThanOrEqual(1);
  });

  it('extracts both docat-asset:// and /api/v1/assets/ references', () => {
    const ids = extractAssetIds(
      '![](docat-asset://11111111-1111-7111-8111-111111111111) ![](/api/v1/assets/22222222-2222-7222-8222-222222222222)',
    );
    expect(ids).toEqual([
      '11111111-1111-7111-8111-111111111111',
      '22222222-2222-7222-8222-222222222222',
    ]);
  });

  it('highlights fenced code blocks by default and allows disabling highlightCode for TipTap editor round-trip', () => {
    const md = [
      '```typescript',
      'const count = 42; // comment',
      'export function greet() { return "hello"; }',
      '```',
      '',
      '[📎 spec.pdf](docat-asset://33333333-3333-7333-8333-333333333333)',
    ].join('\n');

    const highlighted = compileMarkdown(md, { assetUrlPrefix: '/p-assets/pub-1' });
    expect(highlighted.html).toContain('data-lang="typescript"');
    expect(highlighted.html).toContain('class="hl-kw"');
    expect(highlighted.html).toContain('class="hl-str"');
    expect(highlighted.html).toContain('class="hl-num"');
    expect(highlighted.html).toContain('class="hl-cm"');
    expect(highlighted.html).toContain('/p-assets/pub-1/33333333-3333-7333-8333-333333333333');
    expect(highlighted.assetIds).toContain('33333333-3333-7333-8333-333333333333');

    const plainForEditor = compileMarkdown(md, {
      assetUrlPrefix: '/api/v1/assets',
      highlightCode: false,
    });
    expect(plainForEditor.html).not.toContain('hl-kw');
    expect(plainForEditor.html).toContain('class="language-typescript"');
    expect(plainForEditor.html).toContain('const count = 42;');
  });
});
