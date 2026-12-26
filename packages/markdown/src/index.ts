import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkRehype from 'remark-rehype';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import rehypeStringify from 'rehype-stringify';
import { visit } from 'unist-util-visit';
import { toString as mdastToString } from 'mdast-util-to-string';
import { toString as hastToString } from 'hast-util-to-string';
import type { Root as MdastRoot } from 'mdast';
import type { Element, Root as HastRoot } from 'hast';

export interface TocItem {
  id: string;
  text: string;
  level: number;
}

export interface CompiledMarkdown {
  html: string;
  toc: TocItem[];
  plainText: string;
  excerpt: string;
  assetIds: string[];
  wikiLinks: string[];
  readingTimeMinutes: number;
}

export interface CompileMarkdownOptions {
  /**
   * Prefix to rewrite internal asset links (`docat-asset://{id}` or `/api/v1/assets/{id}`).
   * Example: `/p-assets/${publishId}` for public pages, or `/api/v1/assets` for private editor.
   */
  assetUrlPrefix?: string;
  /**
   * Whether to emit lightweight syntax-highlight `<span>` tokens inside fenced code blocks.
   * Defaults to `true` (ideal for public SSR). Set `false` when hydrating TipTap rich editors.
   */
  highlightCode?: boolean;
}

const ASSET_URI_REGEX = /(?:docat-asset:\/\/|\/api\/v1\/assets\/)([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi;
const WIKILINK_REGEX = /\[\[([^[\]]+)\]\]/g;

function slugifyHeading(text: string, seen: Map<string, number>): string {
  const base =
    text
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s-]/gu, '')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '') || 'section';

  const count = seen.get(base) ?? 0;
  seen.set(base, count + 1);
  return count === 0 ? base : `${base}-${count}`;
}

export function extractAssetIds(markdown: string): string[] {
  const ids = new Set<string>();
  let match: RegExpExecArray | null;
  const re = new RegExp(ASSET_URI_REGEX.source, 'gi');
  while ((match = re.exec(markdown)) !== null) {
    if (match[1]) ids.add(match[1].toLowerCase());
  }
  return Array.from(ids);
}

export function extractWikiLinks(markdown: string): string[] {
  const links = new Set<string>();
  let match: RegExpExecArray | null;
  const re = new RegExp(WIKILINK_REGEX.source, 'g');
  while ((match = re.exec(markdown)) !== null) {
    const val = match[1]?.trim();
    if (val) links.add(val);
  }
  return Array.from(links);
}

export function estimateReadingTimeMinutes(plainText: string): number {
  const cjkChars = (plainText.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) ?? []).length;
  const nonCjkText = plainText.replace(/[\u4e00-\u9fff\u3400-\u4dbf]/g, ' ');
  const words = nonCjkText.trim().split(/\s+/).filter(Boolean).length;
  const minutes = cjkChars / 350 + words / 200;
  return Math.max(1, Math.ceil(minutes));
}

const CODE_KEYWORDS = new Set([
  'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'default', 'delete',
  'do', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'fn', 'for', 'from', 'func',
  'function', 'go', 'if', 'impl', 'import', 'in', 'interface', 'let', 'match', 'mut', 'new',
  'null', 'package', 'private', 'pub', 'public', 'raise', 'readonly', 'return', 'static',
  'struct', 'super', 'switch', 'this', 'throw', 'true', 'try', 'type', 'typeof', 'undefined',
  'use', 'var', 'void', 'while', 'yield', 'def', 'elif', 'except', 'lambda', 'None', 'True',
  'False', 'pass', 'with', 'as', 'select', 'where', 'insert', 'into', 'values', 'update', 'set',
  'create', 'table', 'index', 'alter', 'drop', 'join', 'inner', 'left', 'on', 'order', 'by',
  'group', 'limit', 'not', 'and', 'or', 'is', 'primary', 'key', 'references',
]);

type HighlightSpanNode = { type: 'text'; value: string } | Element;

function tokenizeCodeLine(code: string): HighlightSpanNode[] {
  const nodes: HighlightSpanNode[] = [];
  const tokenRe =
    /(\/\/[^\n]*|#[^\n]*|--[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;

  let lastIdx = 0;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(code)) !== null) {
    if (m.index > lastIdx) {
      nodes.push({ type: 'text', value: code.slice(lastIdx, m.index) });
    }
    const raw = m[0];
    let cls: string | null = null;
    if (raw.startsWith('//') || raw.startsWith('#') || raw.startsWith('--') || raw.startsWith('/*')) {
      cls = 'hl-cm';
    } else if (raw.startsWith('"') || raw.startsWith("'") || raw.startsWith('`')) {
      cls = 'hl-str';
    } else if (/^\d/.test(raw)) {
      cls = 'hl-num';
    } else if (CODE_KEYWORDS.has(raw) || CODE_KEYWORDS.has(raw.toLowerCase())) {
      cls = 'hl-kw';
    }

    if (cls) {
      nodes.push({
        type: 'element',
        tagName: 'span',
        properties: { className: [cls] },
        children: [{ type: 'text', value: raw }],
      });
    } else {
      nodes.push({ type: 'text', value: raw });
    }
    lastIdx = m.index + raw.length;
  }

  if (lastIdx < code.length) {
    nodes.push({ type: 'text', value: code.slice(lastIdx) });
  }
  return nodes;
}

const SANITIZE_SCHEMA: Parameters<typeof rehypeSanitize>[0] = {
  ...defaultSchema,
  protocols: {
    ...defaultSchema.protocols,
    src: ['http', 'https', 'docat-asset'],
    href: ['http', 'https', 'mailto', 'docat-asset'],
  },
  attributes: {
    ...defaultSchema.attributes,
    '*': [...(defaultSchema.attributes?.['*'] ?? []), 'className', 'id'],
    input: ['type', 'checked', 'disabled'],
    code: ['className'],
    span: ['className'],
    pre: ['className', 'data-lang'],
    a: ['href', 'title', 'target', 'rel'],
    img: ['src', 'alt', 'title', 'loading'],
    blockquote: ['className', 'data-callout'],
  },
};

/**
 * Compiles Markdown into XSS-safe HTML, TOC, plain text, excerpt, asset IDs and reading time.
 * 100% Web Standards compatible (safe for Cloudflare Workers & browsers).
 */
export function compileMarkdown(
  markdown: string,
  options: CompileMarkdownOptions = {},
): CompiledMarkdown {
  const safeMd = markdown ?? '';
  const assetIds = extractAssetIds(safeMd);
  const wikiLinks = extractWikiLinks(safeMd);
  const toc: TocItem[] = [];
  const headingSeen = new Map<string, number>();

  const assetPrefix = options.assetUrlPrefix?.replace(/\/$/, '');

  // Rewrite internal asset URIs before parsing so both standard markdown links/images resolve cleanly
  const normalizedMd = assetPrefix
    ? safeMd.replace(ASSET_URI_REGEX, (_full, id: string) => `${assetPrefix}/${id.toLowerCase()}`)
    : safeMd;

  let plainText = '';

  const remarkExtractPlain = () => (tree: MdastRoot) => {
    plainText = mdastToString(tree).replace(/\s+/g, ' ').trim();
  };

  const rehypeDocatEnhance = () => (tree: HastRoot) => {
    visit(tree, 'element', (node: Element) => {
      // 1. Add anchor IDs and extract TOC for h1..h4
      if (/^h[1-4]$/.test(node.tagName)) {
        const text = hastToString(node).trim();
        if (text) {
          const id = slugifyHeading(text, headingSeen);
          node.properties = { ...node.properties, id };
          toc.push({
            id,
            text,
            level: Number(node.tagName.slice(1)),
          });
        }
      }

      // 2. Transform GitHub-style alert callouts: > [!NOTE] ...
      if (node.tagName === 'blockquote') {
        const text = hastToString(node).trim();
        const alertMatch = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/i.exec(text);
        if (alertMatch && alertMatch[1]) {
          const kind = alertMatch[1].toLowerCase();
          node.properties = {
            ...node.properties,
            className: ['docat-callout', `docat-callout-${kind}`],
            'data-callout': kind,
          };
        }
      }

      // 3. Open external links safely in new tab
      if (node.tagName === 'a') {
        const href = String(node.properties?.href ?? '');
        if (/^https?:\/\//i.test(href)) {
          node.properties = {
            ...node.properties,
            target: '_blank',
            rel: ['noopener', 'noreferrer', 'nofollow'],
          };
        }
      }

      // 4. Lazy-load images
      if (node.tagName === 'img') {
        node.properties = {
          ...node.properties,
          loading: 'lazy',
        };
      }

      // 5. Lightweight zero-dep syntax highlighting for fenced code blocks
      if (options.highlightCode !== false && node.tagName === 'pre') {
        const firstChild = node.children.find(
          (c): c is Element => c.type === 'element' && c.tagName === 'code',
        );
        if (firstChild) {
          const classes = Array.isArray(firstChild.properties?.className)
            ? firstChild.properties.className.map(String)
            : [];
          const langClass = classes.find((cls) => cls.startsWith('language-'));
          const lang = langClass ? langClass.slice('language-'.length).toLowerCase() : '';
          if (lang) {
            node.properties = { ...node.properties, 'data-lang': lang };
          }
          const rawCode = hastToString(firstChild);
          if (rawCode.length > 0 && rawCode.length <= 24_000) {
            firstChild.children = tokenizeCodeLine(rawCode);
          }
        }
      }
    });
  };

  const processor = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkExtractPlain)
    .use(remarkRehype)
    .use(rehypeDocatEnhance)
    .use(rehypeSanitize, SANITIZE_SCHEMA)
    .use(rehypeStringify);

  const file = processor.processSync(normalizedMd);
  const html = String(file);
  const excerpt = plainText.slice(0, 300);
  const readingTimeMinutes = estimateReadingTimeMinutes(plainText);

  return {
    html,
    toc,
    plainText,
    excerpt,
    assetIds,
    wikiLinks,
    readingTimeMinutes,
  };
}
