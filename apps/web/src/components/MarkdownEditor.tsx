import type { DocumentTreeNode } from '@docat/shared';
import Image from '@tiptap/extension-image';
import Link from '@tiptap/extension-link';
import Placeholder from '@tiptap/extension-placeholder';
import Table from '@tiptap/extension-table';
import TableCell from '@tiptap/extension-table-cell';
import TableHeader from '@tiptap/extension-table-header';
import TableRow from '@tiptap/extension-table-row';
import TaskItem from '@tiptap/extension-task-item';
import TaskList from '@tiptap/extension-task-list';
import Typography from '@tiptap/extension-typography';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import {
  BetweenHorizontalStart,
  BetweenVerticalStart,
  Bold,
  Check,
  CheckSquare,
  Code,
  Code2,
  Columns3,
  Copy,
  Download,
  FileCode2,
  Heading1,
  Heading2,
  Heading3,
  ImagePlus,
  Italic,
  Link2,
  List,
  ListOrdered,
  Minus,
  Paperclip,
  Quote,
  Rows3,
  Strikethrough,
  Table as TableIcon,
  Trash2,
  Unlink,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api';
import { editorHtmlToMarkdown, markdownToEditorHtml } from '../lib/markdown';

interface MarkdownEditorProps {
  docId: string;
  docTitle: string;
  value: string;
  docs?: DocumentTreeNode[];
  onOpenDoc?: (docId: string) => void;
  onChange: (nextMd: string) => void;
}

interface SlashCommandItem {
  id: string;
  label: string;
  hint: string;
  keywords: string;
  run: (ed: Editor) => void;
}

interface FloatingMenuState {
  kind: 'slash' | 'wikilink';
  query: string;
  from: number;
  to: number;
  top: number;
  left: number;
}

const CODE_LANGUAGES = [
  { value: '', label: 'Plain Text' },
  { value: 'typescript', label: 'TypeScript' },
  { value: 'javascript', label: 'JavaScript' },
  { value: 'python', label: 'Python' },
  { value: 'sql', label: 'SQL' },
  { value: 'bash', label: 'Bash / Shell' },
  { value: 'json', label: 'JSON' },
  { value: 'yaml', label: 'YAML' },
  { value: 'html', label: 'HTML' },
  { value: 'css', label: 'CSS' },
  { value: 'go', label: 'Go' },
  { value: 'rust', label: 'Rust' },
  { value: 'java', label: 'Java' },
  { value: 'markdown', label: 'Markdown' },
];

const SUPPORTED_ATTACHMENT_RE =
  /^(?:image\/(?:png|jpeg|webp|gif|avif)|application\/pdf|text\/(?:plain|markdown))$/i;

function isSupportedFile(file: File): boolean {
  if (SUPPORTED_ATTACHMENT_RE.test(file.type)) return true;
  return /\.(?:png|jpe?g|webp|gif|avif|pdf|txt|md|markdown)$/i.test(file.name);
}

export function MarkdownEditor({
  docId,
  docTitle,
  value,
  docs = [],
  onOpenDoc,
  onChange,
}: MarkdownEditorProps) {
  const [sourceMode, setSourceMode] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [menu, setMenu] = useState<FloatingMenuState | null>(null);
  const [menuIndex, setMenuIndex] = useState(0);
  const [linkBarOpen, setLinkBarOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState('');
  const [codeCopied, setCodeCopied] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const attachmentInputRef = useRef<HTMLInputElement | null>(null);
  const lastEmittedRef = useRef<string>(value);
  const currentDocIdRef = useRef<string>(docId);

  const docsRef = useRef(docs);
  docsRef.current = docs;
  const onOpenDocRef = useRef(onOpenDoc);
  onOpenDocRef.current = onOpenDoc;

  const slashItems = useMemo<SlashCommandItem[]>(
    () => [
      {
        id: 'h1',
        label: '一级标题 (H1)',
        hint: '# 大标题',
        keywords: 'h1 heading title 标题 一级',
        run: (ed) => ed.chain().focus().toggleHeading({ level: 1 }).run(),
      },
      {
        id: 'h2',
        label: '二级标题 (H2)',
        hint: '## 章节标题',
        keywords: 'h2 heading subtitle 标题 二级',
        run: (ed) => ed.chain().focus().toggleHeading({ level: 2 }).run(),
      },
      {
        id: 'h3',
        label: '三级标题 (H3)',
        hint: '### 小节标题',
        keywords: 'h3 heading 标题 三级',
        run: (ed) => ed.chain().focus().toggleHeading({ level: 3 }).run(),
      },
      {
        id: 'task',
        label: '任务清单',
        hint: '- [ ] 待办事项',
        keywords: 'todo task checklist 待办 清单 任务',
        run: (ed) => ed.chain().focus().toggleTaskList().run(),
      },
      {
        id: 'bullet',
        label: '无序列表',
        hint: '- 列表项',
        keywords: 'ul bullet list 列表 无序',
        run: (ed) => ed.chain().focus().toggleBulletList().run(),
      },
      {
        id: 'ordered',
        label: '有序列表',
        hint: '1. 步骤列表',
        keywords: 'ol ordered number list 列表 有序',
        run: (ed) => ed.chain().focus().toggleOrderedList().run(),
      },
      {
        id: 'quote',
        label: '引用块',
        hint: '> 引用说明',
        keywords: 'quote blockquote 引用',
        run: (ed) => ed.chain().focus().toggleBlockquote().run(),
      },
      {
        id: 'callout',
        label: '提示高亮块 (Callout)',
        hint: '> [!TIP]',
        keywords: 'callout tip note warning 提示 高亮',
        run: (ed) =>
          ed
            .chain()
            .focus()
            .insertContent({
              type: 'blockquote',
              content: [
                {
                  type: 'paragraph',
                  content: [{ type: 'text', text: '[!TIP] 在这里输入提示内容' }],
                },
              ],
            })
            .run(),
      },
      {
        id: 'code',
        label: '代码块',
        hint: '``` 代码',
        keywords: 'code codeblock 代码',
        run: (ed) => ed.chain().focus().toggleCodeBlock().run(),
      },
      {
        id: 'table',
        label: '表格 (3×3)',
        hint: '| 列 | 列 |',
        keywords: 'table grid 表格',
        run: (ed) =>
          ed.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
      },
      {
        id: 'hr',
        label: '分割线',
        hint: '---',
        keywords: 'hr divider line 分割线',
        run: (ed) => ed.chain().focus().setHorizontalRule().run(),
      },
      {
        id: 'link',
        label: '插入超链接',
        hint: '[文字](URL)',
        keywords: 'link url href 链接 超链接',
        run: () => openLinkBar(),
      },
      {
        id: 'image',
        label: '上传图片到 R2',
        hint: 'PNG / JPEG / WebP',
        keywords: 'image img photo pic 图片',
        run: () => imageInputRef.current?.click(),
      },
      {
        id: 'attachment',
        label: '上传文件附件',
        hint: 'PDF / TXT / MD',
        keywords: 'file pdf attachment 附件 文件',
        run: () => attachmentInputRef.current?.click(),
      },
    ],
    [],
  );

  const filteredSlashItems = useMemo(() => {
    if (!menu || menu.kind !== 'slash') return [];
    const q = menu.query.trim().toLowerCase();
    if (!q) return slashItems;
    return slashItems.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.hint.toLowerCase().includes(q) ||
        item.keywords.toLowerCase().includes(q),
    );
  }, [menu, slashItems]);

  const filteredWikiDocs = useMemo(() => {
    if (!menu || menu.kind !== 'wikilink') return [];
    const q = menu.query.trim().toLowerCase();
    return docs
      .filter((d) => d.id !== docId && !d.isArchived)
      .filter((d) => !q || d.title.toLowerCase().includes(q))
      .slice(0, 8);
  }, [menu, docs, docId]);

  // Keep refs for ProseMirror synchronous keyDown handler
  const menuRef = useRef<FloatingMenuState | null>(null);
  menuRef.current = menu;
  const menuIndexRef = useRef(0);
  menuIndexRef.current = menuIndex;
  const filteredSlashRef = useRef<SlashCommandItem[]>([]);
  filteredSlashRef.current = filteredSlashItems;
  const filteredWikiRef = useRef<DocumentTreeNode[]>([]);
  filteredWikiRef.current = filteredWikiDocs;

  function detectFloatingMenu(ed: Editor) {
    if (ed.isActive('codeBlock')) {
      setMenu(null);
      return;
    }
    const { selection } = ed.state;
    if (!selection.empty) {
      setMenu(null);
      return;
    }
    const { $from } = selection;
    const textBefore = $from.parent.textBetween(0, $from.parentOffset, '\n', '\0');

    const calcCoords = () => {
      try {
        const coords = ed.view.coordsAtPos($from.pos);
        const box = containerRef.current?.getBoundingClientRect();
        if (!box) return { top: 64, left: 16 };
        const maxLeft = Math.max(12, box.width - 300);
        return {
          top: Math.max(48, coords.bottom - box.top + 6),
          left: Math.min(Math.max(8, coords.left - box.left), maxLeft),
        };
      } catch {
        return { top: 64, left: 16 };
      }
    };

    // 1. Check `[[query` WikiLink autocomplete
    const wikiMatch = /(?:^|[^\w])\[\[([^[\]\n]*)$/.exec(textBefore);
    if (wikiMatch) {
      const q = wikiMatch[1] ?? '';
      const triggerLen = q.length + 2;
      const pos = calcCoords();
      setMenu({
        kind: 'wikilink',
        query: q,
        from: $from.pos - triggerLen,
        to: $from.pos,
        ...pos,
      });
      setMenuIndex(0);
      return;
    }

    // 2. Check `/` Slash Command only at line start or preceded by whitespace
    const slashMatch = /(?:^|\s)\/([^\s/]*)$/.exec(textBefore);
    if (slashMatch) {
      const q = slashMatch[1] ?? '';
      const triggerLen = q.length + 1;
      const pos = calcCoords();
      setMenu({
        kind: 'slash',
        query: q,
        from: $from.pos - triggerLen,
        to: $from.pos,
        ...pos,
      });
      setMenuIndex(0);
      return;
    }

    setMenu(null);
  }

  const editorRef = useRef<Editor | null>(null);

  function executeSlashCommand(item: SlashCommandItem) {
    const ed = editorRef.current;
    const active = menuRef.current;
    if (!ed || !active) return;
    ed.chain().focus().deleteRange({ from: active.from, to: active.to }).run();
    setMenu(null);
    item.run(ed);
  }

  function executeWikiLinkInsert(targetDoc: DocumentTreeNode) {
    const ed = editorRef.current;
    const active = menuRef.current;
    if (!ed || !active) return;
    ed.chain()
      .focus()
      .deleteRange({ from: active.from, to: active.to })
      .insertContent(`[[${targetDoc.title}]] `)
      .run();
    setMenu(null);
  }

  function openLinkBar() {
    const ed = editorRef.current;
    if (!ed) return;
    const existing = ed.getAttributes('link').href as string | undefined;
    setLinkUrl(existing ?? '');
    setLinkBarOpen(true);
  }

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3, 4] },
      }),
      Placeholder.configure({
        placeholder:
          '输入正文：行首输入 "/" 插入块，输入 "[[" 关联文档，支持粘贴或拖拽图片与 PDF/TXT/MD 附件...',
      }),
      TaskList,
      TaskItem.configure({ nested: true }),
      Image.configure({ inline: false, allowBase64: false }),
      Link.configure({ openOnClick: false, autolink: true }),
      Table.configure({ resizable: false }),
      TableRow,
      TableHeader,
      TableCell,
      Typography,
    ],
    content: markdownToEditorHtml(value),
    editorProps: {
      handlePaste(_view, event) {
        const files = Array.from(event.clipboardData?.files ?? []).filter(isSupportedFile);
        if (files.length === 0) return false;
        event.preventDefault();
        void handleUploadFiles(files);
        return true;
      },
      handleDrop(_view, event) {
        const files = Array.from(event.dataTransfer?.files ?? []).filter(isSupportedFile);
        if (files.length === 0) return false;
        event.preventDefault();
        void handleUploadFiles(files);
        return true;
      },
      handleClick(view, pos, event) {
        // Click inside `[[DocTitle]]` -> navigate to target document when matched
        if (!onOpenDocRef.current) return false;
        // Let Ctrl/Cmd+Click on normal links open in new tab cleanly
        const targetEl = event.target as HTMLElement | null;
        const anchorEl = targetEl?.closest('a') as HTMLAnchorElement | null;
        if (anchorEl && (event.ctrlKey || event.metaKey)) {
          window.open(anchorEl.href, '_blank', 'noopener,noreferrer');
          return true;
        }
        try {
          const $pos = view.state.doc.resolve(pos);
          const blockText = $pos.parent.textContent;
          const offset = $pos.parentOffset;
          const re = /\[\[([^[\]]+)\]\]/g;
          let m: RegExpExecArray | null;
          while ((m = re.exec(blockText)) !== null) {
            const start = m.index;
            const end = m.index + m[0].length;
            if (offset >= start && offset <= end) {
              const rawTarget = (m[1] ?? '').trim().toLowerCase();
              const matched = docsRef.current.find(
                (d) =>
                  d.id.toLowerCase() === rawTarget ||
                  d.title.trim().toLowerCase() === rawTarget,
              );
              if (matched) {
                event.preventDefault();
                onOpenDocRef.current(matched.id);
                return true;
              }
            }
          }
        } catch {
          // ignore
        }
        return false;
      },
      handleKeyDown(_view, event) {
        const active = menuRef.current;
        if (!active) return false;
        const listLen =
          active.kind === 'slash'
            ? filteredSlashRef.current.length
            : filteredWikiRef.current.length;

        if (event.key === 'Escape') {
          event.preventDefault();
          setMenu(null);
          return true;
        }
        if (listLen === 0) return false;

        if (event.key === 'ArrowDown') {
          event.preventDefault();
          setMenuIndex((i) => (i + 1) % listLen);
          return true;
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault();
          setMenuIndex((i) => (i - 1 + listLen) % listLen);
          return true;
        }
        if (event.key === 'Enter' || event.key === 'Tab') {
          event.preventDefault();
          const idx = Math.min(menuIndexRef.current, listLen - 1);
          if (active.kind === 'slash') {
            const cmd = filteredSlashRef.current[idx];
            if (cmd) executeSlashCommand(cmd);
          } else {
            const target = filteredWikiRef.current[idx];
            if (target) executeWikiLinkInsert(target);
          }
          return true;
        }
        return false;
      },
    },
    onUpdate({ editor: ed }) {
      const md = editorHtmlToMarkdown(ed.getHTML());
      lastEmittedRef.current = md;
      onChange(md);
      detectFloatingMenu(ed);
    },
    onSelectionUpdate({ editor: ed }) {
      detectFloatingMenu(ed);
    },
  });

  editorRef.current = editor;

  // Reset editor content cleanly when switching documents or external reload
  useEffect(() => {
    if (!editor) return;
    if (currentDocIdRef.current !== docId || value !== lastEmittedRef.current) {
      currentDocIdRef.current = docId;
      lastEmittedRef.current = value;
      setMenu(null);
      setLinkBarOpen(false);
      editor.commands.setContent(markdownToEditorHtml(value), false);
    }
  }, [docId, value, editor]);

  async function handleUploadFiles(files: File[]) {
    const ed = editorRef.current;
    if (!ed || files.length === 0) return;
    setUploading(true);
    setUploadError(null);
    try {
      for (const file of files) {
        const uploaded = await api.uploadAsset(file);
        if (uploaded.mimeType.startsWith('image/')) {
          ed.chain().focus().setImage({ src: uploaded.url, alt: uploaded.filename }).run();
        } else {
          const safeLabel = uploaded.filename.replace(/[<>&"]/g, '');
          ed.chain()
            .focus()
            .insertContent(
              `<a href="${uploaded.url}" target="_blank" rel="noreferrer">📎 ${safeLabel}</a> `,
            )
            .run();
        }
      }
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : '文件上传失败');
    } finally {
      setUploading(false);
    }
  }

  function applyLinkUrl() {
    if (!editor) return;
    const raw = linkUrl.trim();
    if (!raw) {
      editor.chain().focus().unsetLink().run();
      setLinkBarOpen(false);
      return;
    }
    const href = /^(?:https?:\/\/|mailto:|\/|#)/i.test(raw) ? raw : `https://${raw}`;
    const { empty } = editor.state.selection;
    if (empty) {
      editor
        .chain()
        .focus()
        .insertContent(`<a href="${href.replace(/"/g, '&quot;')}">${raw}</a>`)
        .run();
    } else {
      editor.chain().focus().extendMarkRange('link').setLink({ href }).run();
    }
    setLinkBarOpen(false);
  }

  function copyActiveCodeBlock() {
    if (!editor) return;
    const { $from } = editor.state.selection;
    for (let d = $from.depth; d >= 0; d--) {
      if ($from.node(d).type.name === 'codeBlock') {
        void navigator.clipboard.writeText($from.node(d).textContent);
        setCodeCopied(true);
        setTimeout(() => setCodeCopied(false), 1600);
        return;
      }
    }
  }

  function handleExportMarkdown() {
    const blob = new Blob([value], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${docTitle || 'document'}.md`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function toggleSourceMode() {
    if (sourceMode && editor) {
      lastEmittedRef.current = value;
      editor.commands.setContent(markdownToEditorHtml(value), false);
    }
    setSourceMode((s) => !s);
    setMenu(null);
    setLinkBarOpen(false);
  }

  const toolBtn = (active: boolean) =>
    `p-1.5 rounded-md transition cursor-pointer ${
      active
        ? 'bg-neutral-900 text-white dark:bg-white dark:text-neutral-900'
        : 'text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800'
    }`;

  const activeCodeLang = editor?.isActive('codeBlock')
    ? String(editor.getAttributes('codeBlock').language ?? '')
    : '';

  return (
    <div ref={containerRef} className="relative">
      <input
        ref={imageInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
        multiple
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          void handleUploadFiles(files);
        }}
      />
      <input
        ref={attachmentInputRef}
        type="file"
        accept=".pdf,.txt,.md,.markdown,application/pdf,text/plain,text/markdown,image/*"
        multiple
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          void handleUploadFiles(files);
        }}
      />

      {/* Sticky Toolbar Wrapper */}
      <div className="sticky top-0 z-10 mb-4 bg-white/95 dark:bg-neutral-950/95 backdrop-blur">
        <div className="flex items-center sm:flex-wrap gap-0.5 py-2 border-y border-neutral-200/80 dark:border-neutral-800 overflow-x-auto no-scrollbar">
          {!sourceMode && editor && (
            <>
              <button type="button" title="一级标题" onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()} className={toolBtn(editor.isActive('heading', { level: 1 }))}>
                <Heading1 className="w-4 h-4" />
              </button>
              <button type="button" title="二级标题" onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()} className={toolBtn(editor.isActive('heading', { level: 2 }))}>
                <Heading2 className="w-4 h-4" />
              </button>
              <button type="button" title="三级标题" onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()} className={toolBtn(editor.isActive('heading', { level: 3 }))}>
                <Heading3 className="w-4 h-4" />
              </button>
              <div className="w-px h-4 bg-neutral-200 dark:bg-neutral-800 mx-1 shrink-0" />
              <button type="button" title="加粗" onClick={() => editor.chain().focus().toggleBold().run()} className={toolBtn(editor.isActive('bold'))}>
                <Bold className="w-4 h-4" />
              </button>
              <button type="button" title="斜体" onClick={() => editor.chain().focus().toggleItalic().run()} className={toolBtn(editor.isActive('italic'))}>
                <Italic className="w-4 h-4" />
              </button>
              <button type="button" title="删除线" onClick={() => editor.chain().focus().toggleStrike().run()} className={toolBtn(editor.isActive('strike'))}>
                <Strikethrough className="w-4 h-4" />
              </button>
              <button type="button" title="行内代码" onClick={() => editor.chain().focus().toggleCode().run()} className={toolBtn(editor.isActive('code'))}>
                <Code className="w-4 h-4" />
              </button>
              <button
                type="button"
                title="插入 / 编辑超链接"
                onClick={openLinkBar}
                className={toolBtn(editor.isActive('link') || linkBarOpen)}
              >
                <Link2 className="w-4 h-4" />
              </button>
              <div className="w-px h-4 bg-neutral-200 dark:bg-neutral-800 mx-1 shrink-0" />
              <button type="button" title="无序列表" onClick={() => editor.chain().focus().toggleBulletList().run()} className={toolBtn(editor.isActive('bulletList'))}>
                <List className="w-4 h-4" />
              </button>
              <button type="button" title="有序列表" onClick={() => editor.chain().focus().toggleOrderedList().run()} className={toolBtn(editor.isActive('orderedList'))}>
                <ListOrdered className="w-4 h-4" />
              </button>
              <button type="button" title="任务清单" onClick={() => editor.chain().focus().toggleTaskList().run()} className={toolBtn(editor.isActive('taskList'))}>
                <CheckSquare className="w-4 h-4" />
              </button>
              <button type="button" title="引用" onClick={() => editor.chain().focus().toggleBlockquote().run()} className={toolBtn(editor.isActive('blockquote'))}>
                <Quote className="w-4 h-4" />
              </button>
              <button type="button" title="代码块" onClick={() => editor.chain().focus().toggleCodeBlock().run()} className={toolBtn(editor.isActive('codeBlock'))}>
                <Code2 className="w-4 h-4" />
              </button>
              <button
                type="button"
                title={editor.isActive('table') ? '已在表格中' : '插入表格 (3×3)'}
                onClick={() => {
                  if (!editor.isActive('table')) {
                    editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
                  }
                }}
                className={toolBtn(editor.isActive('table'))}
              >
                <TableIcon className="w-4 h-4" />
              </button>
              <button type="button" title="分割线" onClick={() => editor.chain().focus().setHorizontalRule().run()} className={toolBtn(false)}>
                <Minus className="w-4 h-4" />
              </button>
              <div className="w-px h-4 bg-neutral-200 dark:bg-neutral-800 mx-1 shrink-0" />
              <button
                type="button"
                title="上传图片至 Cloudflare R2"
                disabled={uploading}
                onClick={() => imageInputRef.current?.click()}
                className={toolBtn(false)}
              >
                <ImagePlus className="w-4 h-4" />
              </button>
              <button
                type="button"
                title="上传 PDF / TXT / MD 附件至 R2"
                disabled={uploading}
                onClick={() => attachmentInputRef.current?.click()}
                className={toolBtn(false)}
              >
                <Paperclip className="w-4 h-4" />
              </button>
            </>
          )}

          <div className="ml-auto flex items-center gap-1.5 shrink-0 pl-2">
            {uploading && <span className="text-xs text-blue-600 dark:text-blue-400 whitespace-nowrap">上传中...</span>}
            <button
              type="button"
              onClick={toggleSourceMode}
              className="flex items-center gap-1 px-2 sm:px-2.5 py-1 rounded-md text-xs font-medium border border-neutral-200 dark:border-neutral-700 hover:bg-neutral-100 dark:hover:bg-neutral-800 whitespace-nowrap cursor-pointer"
            >
              <FileCode2 className="w-3.5 h-3.5" />
              <span className="sm:hidden">{sourceMode ? '预览' : '源码'}</span>
              <span className="hidden sm:inline">{sourceMode ? '返回块编辑' : 'Markdown 源码'}</span>
            </button>
            <button
              type="button"
              onClick={handleExportMarkdown}
              title="导出为 .md 文件"
              className="flex items-center gap-1 px-2 sm:px-2.5 py-1 rounded-md text-xs font-medium border border-neutral-200 dark:border-neutral-700 hover:bg-neutral-100 dark:hover:bg-neutral-800 whitespace-nowrap cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">导出</span>
            </button>
          </div>
        </div>

        {/* Inline Hyperlink Editor Bar */}
        {!sourceMode && editor && linkBarOpen && (
          <div className="flex flex-wrap items-center gap-2 px-2.5 py-2 border-b border-blue-200/80 dark:border-blue-900/60 bg-blue-50/70 dark:bg-blue-950/30 text-xs">
            <Link2 className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
            <input
              autoFocus
              type="url"
              value={linkUrl}
              onChange={(e) => setLinkUrl(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  applyLinkUrl();
                } else if (e.key === 'Escape') {
                  setLinkBarOpen(false);
                }
              }}
              placeholder="输入链接地址，如 https://example.com"
              className="flex-1 min-w-[180px] rounded-md border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-2.5 py-1 text-xs"
            />
            <button
              type="button"
              onClick={applyLinkUrl}
              className="px-2.5 py-1 rounded-md bg-blue-600 text-white font-medium hover:bg-blue-700 cursor-pointer"
            >
              应用链接
            </button>
            {editor.isActive('link') && (
              <button
                type="button"
                onClick={() => {
                  editor.chain().focus().unsetLink().run();
                  setLinkBarOpen(false);
                }}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer"
              >
                <Unlink className="w-3.5 h-3.5" />
                移除
              </button>
            )}
            <button
              type="button"
              onClick={() => setLinkBarOpen(false)}
              className="p-1 rounded hover:bg-neutral-200/70 dark:hover:bg-neutral-800 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Contextual Code Block Language Selector Bar */}
        {!sourceMode && editor && editor.isActive('codeBlock') && (
          <div className="flex flex-wrap items-center gap-2 px-2.5 py-1.5 border-b border-neutral-200 dark:border-neutral-800 bg-neutral-100/80 dark:bg-neutral-900/90 text-xs">
            <span className="inline-flex items-center gap-1 font-medium text-neutral-600 dark:text-neutral-300">
              <Code2 className="w-3.5 h-3.5" />
              代码块语言
            </span>
            <select
              value={activeCodeLang}
              onChange={(e) => {
                editor
                  .chain()
                  .focus()
                  .updateAttributes('codeBlock', { language: e.target.value || null })
                  .run();
              }}
              className="rounded-md border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-950 px-2 py-0.5 text-xs"
            >
              {CODE_LANGUAGES.map((lang) => (
                <option key={lang.value || 'plain'} value={lang.value}>
                  {lang.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={copyActiveCodeBlock}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-950 hover:border-indigo-400 cursor-pointer"
            >
              {codeCopied ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
              {codeCopied ? '已复制' : '复制代码'}
            </button>
            <button
              type="button"
              onClick={() => editor.chain().focus().toggleCodeBlock().run()}
              className="ml-auto text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-200 cursor-pointer"
            >
              转为正文
            </button>
          </div>
        )}

        {/* Contextual Table Row & Column Toolbar */}
        {!sourceMode && editor && editor.isActive('table') && (
          <div
            onMouseDown={(e) => e.preventDefault()}
            className="flex items-center sm:flex-wrap gap-1 px-2 py-1.5 border-b border-indigo-200/80 dark:border-indigo-900/60 bg-indigo-50/70 dark:bg-indigo-950/35 text-xs overflow-x-auto no-scrollbar"
          >
            <span className="inline-flex items-center gap-1 px-1.5 font-semibold text-indigo-700 dark:text-indigo-300 whitespace-nowrap shrink-0">
              <TableIcon className="w-3.5 h-3.5" />
              表格
            </span>
            <div className="w-px h-3.5 bg-indigo-200 dark:bg-indigo-800/80 mx-0.5 shrink-0" />
            <button
              type="button"
              onClick={() => editor.chain().focus().addRowBefore().run()}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white dark:bg-neutral-900 border border-neutral-200/90 dark:border-neutral-700 text-neutral-700 dark:text-neutral-200 hover:border-indigo-400 whitespace-nowrap shrink-0 cursor-pointer transition"
            >
              <BetweenHorizontalStart className="w-3.5 h-3.5" />
              上方加行
            </button>
            <button
              type="button"
              onClick={() => editor.chain().focus().addRowAfter().run()}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white dark:bg-neutral-900 border border-neutral-200/90 dark:border-neutral-700 text-neutral-700 dark:text-neutral-200 hover:border-indigo-400 whitespace-nowrap shrink-0 cursor-pointer transition"
            >
              <Rows3 className="w-3.5 h-3.5" />
              下方加行
            </button>
            <button
              type="button"
              disabled={!editor.can().deleteRow()}
              onClick={() => editor.chain().focus().deleteRow().run()}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-neutral-600 dark:text-neutral-300 hover:bg-red-50 dark:hover:bg-red-950/40 hover:text-red-600 disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer transition"
            >
              删行
            </button>
            <div className="w-px h-3.5 bg-indigo-200 dark:bg-indigo-800/80 mx-0.5 shrink-0" />
            <button
              type="button"
              onClick={() => editor.chain().focus().addColumnBefore().run()}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white dark:bg-neutral-900 border border-neutral-200/90 dark:border-neutral-700 text-neutral-700 dark:text-neutral-200 hover:border-indigo-400 whitespace-nowrap shrink-0 cursor-pointer transition"
            >
              <BetweenVerticalStart className="w-3.5 h-3.5" />
              左侧加列
            </button>
            <button
              type="button"
              onClick={() => editor.chain().focus().addColumnAfter().run()}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white dark:bg-neutral-900 border border-neutral-200/90 dark:border-neutral-700 text-neutral-700 dark:text-neutral-200 hover:border-indigo-400 whitespace-nowrap shrink-0 cursor-pointer transition"
            >
              <Columns3 className="w-3.5 h-3.5" />
              右侧加列
            </button>
            <button
              type="button"
              disabled={!editor.can().deleteColumn()}
              onClick={() => editor.chain().focus().deleteColumn().run()}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-neutral-600 dark:text-neutral-300 hover:bg-red-50 dark:hover:bg-red-950/40 hover:text-red-600 disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer transition"
            >
              删列
            </button>
            <div className="w-px h-3.5 bg-indigo-200 dark:bg-indigo-800/80 mx-0.5 shrink-0" />
            <button
              type="button"
              onClick={() => editor.chain().focus().toggleHeaderRow().run()}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-neutral-600 dark:text-neutral-300 hover:bg-white dark:hover:bg-neutral-800 whitespace-nowrap shrink-0 cursor-pointer transition"
            >
              切换表头
            </button>
            <button
              type="button"
              onClick={() => editor.chain().focus().deleteTable().run()}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 whitespace-nowrap shrink-0 cursor-pointer transition"
            >
              <Trash2 className="w-3.5 h-3.5" />
              删除表格
            </button>
          </div>
        )}
      </div>

      {uploadError && (
        <div className="mb-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 px-3 py-2 text-xs text-red-700 dark:text-red-300">
          {uploadError}
        </div>
      )}

      {/* Cursor-Anchored Floating Slash / WikiLink Popover */}
      {menu && !sourceMode && (
        <div
          style={{ top: menu.top, left: menu.left }}
          onMouseDown={(e) => e.preventDefault()}
          className="absolute z-30 w-72 max-w-[90vw] max-h-72 overflow-y-auto rounded-xl border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 shadow-xl p-1.5"
        >
          <div className="flex items-center justify-between px-2 py-1 text-[11px] font-medium text-neutral-400">
            <span>
              {menu.kind === 'slash'
                ? `斜杠命令${menu.query ? ` · "${menu.query}"` : ''}`
                : `关联文档 [[${menu.query}]]`}
            </span>
            <span className="text-[10px]">↑↓ Enter Esc</span>
          </div>

          {menu.kind === 'slash' ? (
            filteredSlashItems.length === 0 ? (
              <div className="px-2.5 py-4 text-center text-xs text-neutral-400">
                无匹配命令，按 Esc 关闭
              </div>
            ) : (
              <div className="space-y-0.5">
                {filteredSlashItems.map((item, idx) => (
                  <button
                    key={item.id}
                    type="button"
                    onMouseEnter={() => setMenuIndex(idx)}
                    onClick={() => executeSlashCommand(item)}
                    className={`w-full text-left px-2.5 py-1.5 rounded-lg flex items-center justify-between gap-2 transition cursor-pointer ${
                      idx === menuIndex
                        ? 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-200'
                        : 'hover:bg-neutral-100 dark:hover:bg-neutral-800'
                    }`}
                  >
                    <span className="text-xs font-medium truncate">{item.label}</span>
                    <span className="text-[11px] text-neutral-400 font-mono shrink-0">{item.hint}</span>
                  </button>
                ))}
              </div>
            )
          ) : filteredWikiDocs.length === 0 ? (
            <div className="px-2.5 py-4 text-center text-xs text-neutral-400">
              未找到匹配的文档
            </div>
          ) : (
            <div className="space-y-0.5">
              {filteredWikiDocs.map((d, idx) => (
                <button
                  key={d.id}
                  type="button"
                  onMouseEnter={() => setMenuIndex(idx)}
                  onClick={() => executeWikiLinkInsert(d)}
                  className={`w-full text-left px-2.5 py-1.5 rounded-lg flex items-center gap-2 transition cursor-pointer ${
                    idx === menuIndex
                      ? 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-200'
                      : 'hover:bg-neutral-100 dark:hover:bg-neutral-800'
                  }`}
                >
                  <span className="text-sm shrink-0">{d.icon || '📄'}</span>
                  <span className="text-xs font-medium truncate flex-1">{d.title}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {sourceMode ? (
        <textarea
          value={value}
          onChange={(e) => {
            lastEmittedRef.current = e.target.value;
            onChange(e.target.value);
          }}
          placeholder="# 输入标准 Markdown..."
          className="w-full min-h-[500px] p-4 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50/50 dark:bg-neutral-900/50 font-mono text-sm leading-relaxed focus:outline-none focus:ring-2 focus:ring-neutral-900 dark:focus:ring-white"
        />
      ) : (
        <div className="docat-editor">
          <EditorContent editor={editor} />
        </div>
      )}
    </div>
  );
}
