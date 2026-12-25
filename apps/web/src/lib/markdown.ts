import { compileMarkdown } from '@docat/markdown';
import TurndownService from 'turndown';

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? '';

/**
 * Converts stored Markdown (with `docat-asset://{uuid}`) into TipTap-compatible HTML.
 * Transforms GFM task list HTML into TipTap's `ul[data-type="taskList"]` structure.
 */
export function markdownToEditorHtml(md: string): string {
  if (!md || !md.trim()) return '<p></p>';
  const { html } = compileMarkdown(md, {
    assetUrlPrefix: `${API_BASE}/api/v1/assets`,
  });

  if (typeof DOMParser === 'undefined') return html;

  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('ul.contains-task-list').forEach((ul) => {
    ul.setAttribute('data-type', 'taskList');
    ul.querySelectorAll(':scope > li.task-list-item').forEach((li) => {
      const checkbox = li.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
      const checked = Boolean(checkbox?.checked || checkbox?.hasAttribute('checked'));
      li.setAttribute('data-type', 'taskItem');
      li.setAttribute('data-checked', checked ? 'true' : 'false');
      if (checkbox) checkbox.remove();
    });
  });

  return doc.body.innerHTML || '<p></p>';
}

function createTurndown(): TurndownService {
  const td = new TurndownService({
    headingStyle: 'atx',
    hr: '---',
    bulletListMarker: '-',
    codeBlockStyle: 'fenced',
    emDelimiter: '*',
  });

  // TipTap TaskList -> GFM `- [x] ...` / `- [ ] ...`
  td.addRule('tiptapTaskItem', {
    filter: (node) =>
      node.nodeName === 'LI' && (node as HTMLElement).getAttribute('data-type') === 'taskItem',
    replacement: (content, node) => {
      const checked = (node as HTMLElement).getAttribute('data-checked') === 'true';
      const cleaned = content.replace(/^\n+|\n+$/g, '').replace(/\n/g, '\n  ');
      return `- [${checked ? 'x' : ' '}] ${cleaned}\n`;
    },
  });

  // Strikethrough
  td.addRule('strikethrough', {
    filter: ['s', 'del'],
    replacement: (content) => `~~${content}~~`,
  });

  // GFM Tables
  td.addRule('gfmTable', {
    filter: 'table',
    replacement: (_content, node) => {
      const table = node as HTMLTableElement;
      const rows = Array.from(table.querySelectorAll('tr'));
      if (rows.length === 0) return '';
      const matrix = rows.map((tr) =>
        Array.from(tr.querySelectorAll('th, td')).map((cell) =>
          (cell.textContent ?? '').trim().replace(/\|/g, '\\|').replace(/\n/g, ' '),
        ),
      );
      const colCount = Math.max(...matrix.map((r) => r.length), 1);
      const padRow = (r: string[]) =>
        `| ${Array.from({ length: colCount }, (_, i) => r[i] ?? '').join(' | ')} |`;
      const header = padRow(matrix[0] ?? []);
      const sep = `| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`;
      const body = matrix.slice(1).map(padRow);
      return `\n\n${[header, sep, ...body].join('\n')}\n\n`;
    },
  });

  // Normalize private asset URLs back to portable `docat-asset://{uuid}`
  td.addRule('docatImage', {
    filter: 'img',
    replacement: (_content, node) => {
      const el = node as HTMLImageElement;
      const alt = (el.getAttribute('alt') ?? '').replace(/[\[\]]/g, '');
      let src = el.getAttribute('src') ?? '';
      const assetMatch = /\/api\/v1\/assets\/([0-9a-f-]{36})/i.exec(src);
      if (assetMatch && assetMatch[1]) {
        src = `docat-asset://${assetMatch[1].toLowerCase()}`;
      }
      return src ? `![${alt}](${src})` : '';
    },
  });

  return td;
}

const turndown = createTurndown();

export function editorHtmlToMarkdown(html: string): string {
  if (!html || html === '<p></p>') return '';
  return turndown.turndown(html).trim();
}
