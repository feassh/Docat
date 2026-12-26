/**
 * Lightweight YAML frontmatter parser for imported Markdown documents (Docat exports, Obsidian, Notion).
 * Zero external dependencies — works in Cloudflare Workers, Node.js, and Browsers.
 */

export interface ParsedFrontmatter {
  title?: string;
  icon?: string;
  tags: string[];
  body: string;
}

function unquoteScalar(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    if (trimmed.startsWith('"')) {
      try {
        return String(JSON.parse(trimmed));
      } catch {
        return trimmed.slice(1, -1);
      }
    }
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

function normalizeTag(raw: string): string {
  return unquoteScalar(raw).replace(/^#/, '').trim().slice(0, 32);
}

export function parseMarkdownFrontmatter(rawMarkdown: string): ParsedFrontmatter {
  const normalized = (rawMarkdown ?? '').replace(/^\uFEFF/, '');
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(normalized);
  if (!match || !match[1]) {
    return { tags: [], body: normalized };
  }

  const yamlBlock = match[1];
  const body = normalized.slice(match[0].length);
  const lines = yamlBlock.split(/\r?\n/);

  let title: string | undefined;
  let icon: string | undefined;
  const tagSet = new Set<string>();
  let inTagsList = false;

  for (const line of lines) {
    if (inTagsList) {
      const listItem = /^\s*-\s+(.+)$/.exec(line);
      if (listItem && listItem[1]) {
        const tag = normalizeTag(listItem[1]);
        if (tag) tagSet.add(tag);
        continue;
      }
      if (line.trim() === '') continue;
      inTagsList = false;
    }

    const kv = /^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(line.trim());
    if (!kv || !kv[1]) continue;

    const key = kv[1].toLowerCase();
    const val = (kv[2] ?? '').trim();

    if (key === 'title' && val) {
      const parsed = unquoteScalar(val).slice(0, 200);
      if (parsed) title = parsed;
    } else if (key === 'icon' && val) {
      const parsed = unquoteScalar(val).slice(0, 16);
      if (parsed) icon = parsed;
    } else if (key === 'tags' || key === 'tag') {
      if (!val) {
        inTagsList = true;
      } else if (val.startsWith('[') && val.endsWith(']')) {
        let parsedArr: string[] | null = null;
        try {
          const json = JSON.parse(val);
          if (Array.isArray(json)) {
            parsedArr = json.map((item) => String(item));
          }
        } catch {
          // Fallback to comma-separated YAML inline array: [foo, bar]
          parsedArr = val.slice(1, -1).split(',');
        }
        if (parsedArr) {
          for (const item of parsedArr) {
            const tag = normalizeTag(item);
            if (tag) tagSet.add(tag);
          }
        }
      } else {
        for (const item of val.split(',')) {
          const tag = normalizeTag(item);
          if (tag) tagSet.add(tag);
        }
      }
    }
  }

  return {
    title,
    icon,
    tags: Array.from(tagSet).slice(0, 20),
    body,
  };
}
