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
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import {
  BetweenHorizontalStart,
  BetweenVerticalStart,
  Bold,
  CheckSquare,
  Code,
  Code2,
  Columns3,
  Download,
  FileCode2,
  Heading1,
  Heading2,
  Heading3,
  ImagePlus,
  Italic,
  List,
  ListOrdered,
  Minus,
  Quote,
  Rows3,
  Strikethrough,
  Table as TableIcon,
  Trash2,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { editorHtmlToMarkdown, markdownToEditorHtml } from '../lib/markdown';

interface MarkdownEditorProps {
  docId: string;
  docTitle: string;
  value: string;
  onChange: (nextMd: string) => void;
}

interface SlashCommandItem {
  id: string;
  label: string;
  hint: string;
  run: () => void;
}

export function MarkdownEditor({ docId, docTitle, value, onChange }: MarkdownEditorProps) {
  const [sourceMode, setSourceMode] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [slashOpen, setSlashOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastEmittedRef = useRef<string>(value);
  const currentDocIdRef = useRef<string>(docId);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
      }),
      Placeholder.configure({
        placeholder: '输入正文，按 "/" 插入标题、待办清单、代码块、表格，或直接粘贴图片上传到 R2...',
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
        const files = Array.from(event.clipboardData?.files ?? []).filter((f) =>
          f.type.startsWith('image/'),
        );
        if (files.length === 0) return false;
        event.preventDefault();
        void handleImageFiles(files);
        return true;
      },
      handleDrop(_view, event) {
        const files = Array.from(event.dataTransfer?.files ?? []).filter((f) =>
          f.type.startsWith('image/'),
        );
        if (files.length === 0) return false;
        event.preventDefault();
        void handleImageFiles(files);
        return true;
      },
      handleKeyDown(_view, event) {
        if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey) {
          setSlashOpen(true);
        } else if (event.key === 'Escape') {
          setSlashOpen(false);
        }
        return false;
      },
    },
    onUpdate({ editor: ed }) {
      const md = editorHtmlToMarkdown(ed.getHTML());
      lastEmittedRef.current = md;
      onChange(md);
    },
  });

  // Reset editor content cleanly when switching documents or external reload
  useEffect(() => {
    if (!editor) return;
    if (currentDocIdRef.current !== docId || value !== lastEmittedRef.current) {
      currentDocIdRef.current = docId;
      lastEmittedRef.current = value;
      editor.commands.setContent(markdownToEditorHtml(value), false);
    }
  }, [docId, value, editor]);

  async function handleImageFiles(files: File[]) {
    if (!editor || files.length === 0) return;
    setUploading(true);
    setUploadError(null);
    try {
      for (const file of files) {
        const uploaded = await api.uploadAsset(file);
        editor.chain().focus().setImage({ src: uploaded.url, alt: uploaded.filename }).run();
      }
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : '图片上传失败');
    } finally {
      setUploading(false);
    }
  }

  function removeTrailingSlash() {
    if (!editor) return;
    const { from } = editor.state.selection;
    if (from > 1) {
      const prevChar = editor.state.doc.textBetween(from - 1, from);
      if (prevChar === '/') {
        editor.chain().focus().deleteRange({ from: from - 1, to: from }).run();
      }
    }
  }

  function runSlash(fn: () => void) {
    removeTrailingSlash();
    fn();
    setSlashOpen(false);
  }

  const slashItems: SlashCommandItem[] = editor
    ? [
        {
          id: 'h1',
          label: '一级标题 (H1)',
          hint: '# 大标题',
          run: () => editor.chain().focus().toggleHeading({ level: 1 }).run(),
        },
        {
          id: 'h2',
          label: '二级标题 (H2)',
          hint: '## 章节标题',
          run: () => editor.chain().focus().toggleHeading({ level: 2 }).run(),
        },
        {
          id: 'h3',
          label: '三级标题 (H3)',
          hint: '### 小节标题',
          run: () => editor.chain().focus().toggleHeading({ level: 3 }).run(),
        },
        {
          id: 'task',
          label: '任务清单',
          hint: '- [ ] 待办事项',
          run: () => editor.chain().focus().toggleTaskList().run(),
        },
        {
          id: 'bullet',
          label: '无序列表',
          hint: '- 列表项',
          run: () => editor.chain().focus().toggleBulletList().run(),
        },
        {
          id: 'quote',
          label: '引用 / 提示块',
          hint: '> 引用说明',
          run: () => editor.chain().focus().toggleBlockquote().run(),
        },
        {
          id: 'code',
          label: '代码块',
          hint: '``` 代码',
          run: () => editor.chain().focus().toggleCodeBlock().run(),
        },
        {
          id: 'table',
          label: '表格 (3×3)',
          hint: '| 列 | 列 |',
          run: () => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
        },
        {
          id: 'hr',
          label: '分割线',
          hint: '---',
          run: () => editor.chain().focus().setHorizontalRule().run(),
        },
        {
          id: 'image',
          label: '上传图片到 R2',
          hint: 'PNG / JPEG / WebP',
          run: () => fileInputRef.current?.click(),
        },
      ]
    : [];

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
    setSlashOpen(false);
  }

  const toolBtn = (active: boolean) =>
    `p-1.5 rounded-md transition cursor-pointer ${
      active
        ? 'bg-neutral-900 text-white dark:bg-white dark:text-neutral-900'
        : 'text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800'
    }`;

  return (
    <div className="relative">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
        multiple
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          void handleImageFiles(files);
        }}
      />

      {/* Sticky Toolbar Wrapper: Main Formatting Bar + Contextual Table Row/Column Bar */}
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
                title={editor.isActive('table') ? '已在表格中（可使用下方表格工具栏增删行列）' : '插入表格 (3×3)'}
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
                onClick={() => fileInputRef.current?.click()}
                className={toolBtn(false)}
              >
                <ImagePlus className="w-4 h-4" />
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

        {/* Contextual Table Row & Column Toolbar (visible when cursor is inside a table) */}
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
              title="在当前行上方插入一行"
              onClick={() => editor.chain().focus().addRowBefore().run()}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white dark:bg-neutral-900 border border-neutral-200/90 dark:border-neutral-700 text-neutral-700 dark:text-neutral-200 hover:border-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 whitespace-nowrap shrink-0 cursor-pointer transition"
            >
              <BetweenHorizontalStart className="w-3.5 h-3.5" />
              上方加行
            </button>
            <button
              type="button"
              title="在当前行下方插入一行（也可在末单元格按 Tab）"
              onClick={() => editor.chain().focus().addRowAfter().run()}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white dark:bg-neutral-900 border border-neutral-200/90 dark:border-neutral-700 text-neutral-700 dark:text-neutral-200 hover:border-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 whitespace-nowrap shrink-0 cursor-pointer transition"
            >
              <Rows3 className="w-3.5 h-3.5" />
              下方加行
            </button>
            <button
              type="button"
              title="删除当前行"
              disabled={!editor.can().deleteRow()}
              onClick={() => editor.chain().focus().deleteRow().run()}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-neutral-600 dark:text-neutral-300 hover:bg-red-50 dark:hover:bg-red-950/40 hover:text-red-600 dark:hover:text-red-400 disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer transition"
            >
              删行
            </button>

            <div className="w-px h-3.5 bg-indigo-200 dark:bg-indigo-800/80 mx-0.5 shrink-0" />

            <button
              type="button"
              title="在当前列左侧插入一列"
              onClick={() => editor.chain().focus().addColumnBefore().run()}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white dark:bg-neutral-900 border border-neutral-200/90 dark:border-neutral-700 text-neutral-700 dark:text-neutral-200 hover:border-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 whitespace-nowrap shrink-0 cursor-pointer transition"
            >
              <BetweenVerticalStart className="w-3.5 h-3.5" />
              左侧加列
            </button>
            <button
              type="button"
              title="在当前列右侧插入一列"
              onClick={() => editor.chain().focus().addColumnAfter().run()}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white dark:bg-neutral-900 border border-neutral-200/90 dark:border-neutral-700 text-neutral-700 dark:text-neutral-200 hover:border-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 whitespace-nowrap shrink-0 cursor-pointer transition"
            >
              <Columns3 className="w-3.5 h-3.5" />
              右侧加列
            </button>
            <button
              type="button"
              title="删除当前列"
              disabled={!editor.can().deleteColumn()}
              onClick={() => editor.chain().focus().deleteColumn().run()}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-neutral-600 dark:text-neutral-300 hover:bg-red-50 dark:hover:bg-red-950/40 hover:text-red-600 dark:hover:text-red-400 disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer transition"
            >
              删列
            </button>

            <div className="w-px h-3.5 bg-indigo-200 dark:bg-indigo-800/80 mx-0.5 shrink-0" />

            <button
              type="button"
              title="切换表头行样式"
              onClick={() => editor.chain().focus().toggleHeaderRow().run()}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-neutral-600 dark:text-neutral-300 hover:bg-white dark:hover:bg-neutral-800 whitespace-nowrap shrink-0 cursor-pointer transition"
            >
              切换表头
            </button>
            <button
              type="button"
              title="删除整个表格"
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

      {/* Slash Command Floating Palette */}
      {slashOpen && !sourceMode && (
        <div className="mb-3 rounded-xl border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 shadow-lg p-2">
          <div className="flex items-center justify-between px-2 py-1 text-[11px] font-medium text-neutral-400">
            <span>斜杠命令 · 选择要插入的块</span>
            <button
              type="button"
              onClick={() => setSlashOpen(false)}
              className="hover:text-neutral-700 dark:hover:text-neutral-200 cursor-pointer"
            >
              关闭 (Esc)
            </button>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-1 mt-1">
            {slashItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => runSlash(item.run)}
                className="text-left px-2.5 py-2 rounded-lg hover:bg-neutral-100 dark:hover:bg-neutral-800 transition cursor-pointer"
              >
                <div className="text-xs font-medium">{item.label}</div>
                <div className="text-[11px] text-neutral-400 font-mono truncate">{item.hint}</div>
              </button>
            ))}
          </div>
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
