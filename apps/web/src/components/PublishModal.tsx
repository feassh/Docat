import type { PublishInfo } from '@docat/shared';
import {
  Check,
  Copy,
  Eye,
  ExternalLink,
  FolderTree,
  Globe,
  ImagePlus,
  Lock,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';
import { api, ApiClientError } from '../lib/api';

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? '';

interface PublishModalProps {
  docId: string;
  docTitle: string;
  coverAssetId?: string | null;
  publish: PublishInfo | null;
  onClose: () => void;
  onUpdated: (next: PublishInfo | null) => void;
}

type ExpirePreset = 'never' | '24h' | '7d' | '30d' | 'custom';

function toDatetimeLocal(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function PublishModal({
  docId,
  docTitle,
  coverAssetId = null,
  publish,
  onClose,
  onUpdated,
}: PublishModalProps) {
  const [slug, setSlug] = useState(publish?.slug ?? '');
  const [visibility, setVisibility] = useState<'unlisted' | 'public'>(
    publish?.visibility ?? 'unlisted',
  );
  const [includeChildren, setIncludeChildren] = useState(publish?.includeChildren ?? false);
  const [autoPublish, setAutoPublish] = useState(publish?.autoPublish ?? false);
  const [password, setPassword] = useState('');
  const [clearPassword, setClearPassword] = useState(false);
  const [expirePreset, setExpirePreset] = useState<ExpirePreset>(
    publish?.expiresAt ? 'custom' : 'never',
  );
  const [customExpires, setCustomExpires] = useState(
    publish?.expiresAt ? toDatetimeLocal(publish.expiresAt) : '',
  );
  const [seoDescription, setSeoDescription] = useState(publish?.seoDescription ?? '');
  const [ogImageAssetId, setOgImageAssetId] = useState<string | null>(
    publish?.ogImageAssetId ?? coverAssetId ?? null,
  );
  const [ogUploading, setOgUploading] = useState(false);
  const ogInputRef = useRef<HTMLInputElement | null>(null);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function resolveExpiresAt(): number | null {
    const now = Date.now();
    if (expirePreset === 'never') return null;
    if (expirePreset === '24h') return now + 24 * 3600_000;
    if (expirePreset === '7d') return now + 7 * 24 * 3600_000;
    if (expirePreset === '30d') return now + 30 * 24 * 3600_000;
    return customExpires ? new Date(customExpires).getTime() : null;
  }

  async function handlePublish(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const updated = await api.publishDocument(docId, {
        slug: slug.trim() || undefined,
        visibility,
        includeChildren,
        autoPublish,
        password: password.trim() ? password.trim() : undefined,
        clearPassword,
        seoDescription: seoDescription.trim() || null,
        ogImageAssetId,
        expiresAt: resolveExpiresAt(),
      });
      setSlug(updated.slug);
      setPassword('');
      setClearPassword(false);
      onUpdated(updated);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '发布失败');
    } finally {
      setSaving(false);
    }
  }

  async function handleUnpublish() {
    if (!confirm('取消发布后，公开链接将立即失效且图片访问权限将被收回，确认继续？')) return;
    setSaving(true);
    setError(null);
    try {
      await api.unpublishDocument(docId);
      onUpdated(null);
      onClose();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '取消发布失败');
    } finally {
      setSaving(false);
    }
  }

  function handleCopy() {
    if (!publish) return;
    void navigator.clipboard.writeText(publish.publicUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-4">
      <div className="w-full max-w-lg rounded-2xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-xl overflow-hidden max-h-[92vh] flex flex-col">
        <div className="px-5 py-4 border-b border-neutral-200 dark:border-neutral-800 flex items-center justify-between">
          <div className="flex items-center gap-2 font-semibold">
            <Globe className="w-4 h-4 text-emerald-500" />
            <span>公开发布设置 · {docTitle}</span>
          </div>
          <button type="button" onClick={onClose} className="p-1 rounded-lg hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handlePublish} className="p-5 space-y-4 overflow-y-auto">
          {publish && (
            <div className="rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 p-3.5 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-medium text-emerald-800 dark:text-emerald-300">
                <span className="inline-flex flex-wrap items-center gap-2">
                  <span>
                    已发布快照 (v{publish.publishedVersion})
                    {publish.includeChildren && ` · 整棵知识库 (${publish.publishedPageCount} 页)`}
                    {publish.hasUnpublishedChanges && ' · 有未发布的新改动'}
                  </span>
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-900/60 text-[10px]">
                    <Eye className="w-3 h-3" />
                    {publish.viewCount ?? 0} 次访问
                  </span>
                </span>
                <a
                  href={`${publish.publicUrl}?preview=1`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 underline"
                >
                  打开页面 <ExternalLink className="w-3 h-3" />
                </a>
              </div>
              <div className="flex items-center gap-2">
                <input
                  readOnly
                  value={publish.publicUrl}
                  className="flex-1 text-xs font-mono bg-white dark:bg-neutral-950 border border-emerald-200 dark:border-emerald-900 rounded-lg px-2.5 py-1.5"
                />
                <button
                  type="button"
                  onClick={handleCopy}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-medium flex items-center gap-1 hover:bg-emerald-700 cursor-pointer"
                >
                  {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copied ? '已复制' : '复制'}
                </button>
              </div>
            </div>
          )}

          {error && (
            <div className="rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 px-3 py-2 text-xs text-red-700 dark:text-red-300">
              {error}
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
              自定义短链接 Slug（留空自动生成）
            </label>
            <div className="flex items-center">
              <span className="text-xs text-neutral-400 bg-neutral-100 dark:bg-neutral-800 border border-r-0 border-neutral-300 dark:border-neutral-700 rounded-l-lg px-2.5 py-2">
                /p/
              </span>
              <input
                type="text"
                value={slug}
                onChange={(e) => setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))}
                placeholder="my-cloudflare-guide"
                className="flex-1 rounded-r-lg border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-neutral-900 dark:focus:ring-white"
              />
            </div>
          </div>

          {/* Subtree Knowledge Base Publish Toggle */}
          <label className="flex items-start gap-2.5 p-3 rounded-xl border border-indigo-200/80 dark:border-indigo-900 bg-indigo-50/40 dark:bg-indigo-950/20 cursor-pointer">
            <input
              type="checkbox"
              checked={includeChildren}
              onChange={(e) => setIncludeChildren(e.target.checked)}
              className="mt-0.5"
            />
            <div className="text-xs">
              <div className="font-semibold flex items-center gap-1.5 text-indigo-800 dark:text-indigo-200">
                <FolderTree className="w-3.5 h-3.5" />
                发布整棵文档树（包含所有子页面）
              </div>
              <div className="text-neutral-500 mt-0.5">
                自动生成带左侧目录树导航、面包屑与上下篇切换的在线文档站点，并同步白名单所有子页图片。
              </div>
            </div>
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                可见性与 SEO
              </label>
              <select
                value={visibility}
                onChange={(e) => setVisibility(e.target.value as 'unlisted' | 'public')}
                className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-3 py-2 text-sm"
              >
                <option value="unlisted">仅持链接访问 (noindex)</option>
                <option value="public">完全公开 (加入 Sitemap)</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                链接有效期
              </label>
              <select
                value={expirePreset}
                onChange={(e) => setExpirePreset(e.target.value as ExpirePreset)}
                className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-3 py-2 text-sm"
              >
                <option value="never">永久有效</option>
                <option value="24h">24 小时后过期</option>
                <option value="7d">7 天后过期</option>
                <option value="30d">30 天后过期</option>
                <option value="custom">自定义过期时间</option>
              </select>
            </div>
          </div>

          {expirePreset === 'custom' && (
            <div>
              <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                指定过期时间
              </label>
              <input
                type="datetime-local"
                value={customExpires}
                onChange={(e) => setCustomExpires(e.target.value)}
                className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-sm"
              />
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
              访问密码（可选）
            </label>
            <div className="relative">
              <Lock className="w-3.5 h-3.5 text-neutral-400 absolute left-3 top-2.5" />
              <input
                type="password"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  setClearPassword(false);
                }}
                placeholder={publish?.hasPassword ? '已设密码（输入新密码覆盖）' : '留空不设密码'}
                className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent pl-8 pr-3 py-2 text-sm"
              />
            </div>
            {publish?.hasPassword && (
              <label className="mt-1 inline-flex items-center gap-1.5 text-xs text-neutral-500 cursor-pointer">
                <input
                  type="checkbox"
                  checked={clearPassword}
                  onChange={(e) => setClearPassword(e.target.checked)}
                />
                移除现有访问密码
              </label>
            )}
          </div>

          <div>
            <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
              SEO 摘要描述（可选）
            </label>
            <input
              type="text"
              value={seoDescription}
              onChange={(e) => setSeoDescription(e.target.value)}
              placeholder="留空则自动提取正文前 160 字"
              className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-sm"
            />
          </div>

          {/* OG / Cover Image Selector */}
          <div>
            <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
              公开页封面与社交媒体分享图 (og:image)
            </label>
            <input
              ref={ogInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
              className="hidden"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (!f) return;
                setOgUploading(true);
                setError(null);
                try {
                  const uploaded = await api.uploadAsset(f);
                  setOgImageAssetId(uploaded.id);
                } catch (err) {
                  setError(err instanceof ApiClientError ? err.message : '上传分享图失败');
                } finally {
                  setOgUploading(false);
                }
              }}
            />
            <div className="flex items-center gap-2.5">
              {ogImageAssetId ? (
                <img
                  src={`${API_BASE}/api/v1/assets/${ogImageAssetId}`}
                  alt="OG 预览"
                  className="w-20 h-12 rounded-lg object-cover border border-neutral-200 dark:border-neutral-700 shrink-0"
                />
              ) : (
                <div className="w-20 h-12 rounded-lg border border-dashed border-neutral-300 dark:border-neutral-700 flex items-center justify-center text-[10px] text-neutral-400 shrink-0">
                  无封面图
                </div>
              )}
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <button
                  type="button"
                  disabled={ogUploading}
                  onClick={() => ogInputRef.current?.click()}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
                >
                  <ImagePlus className="w-3.5 h-3.5" />
                  {ogUploading ? '上传中...' : '上传分享图'}
                </button>
                {coverAssetId && ogImageAssetId !== coverAssetId && (
                  <button
                    type="button"
                    onClick={() => setOgImageAssetId(coverAssetId)}
                    className="px-2.5 py-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
                  >
                    复用文档封面
                  </button>
                )}
                {ogImageAssetId && (
                  <button
                    type="button"
                    onClick={() => setOgImageAssetId(null)}
                    className="px-2 py-1.5 rounded-lg text-neutral-500 hover:text-red-600 cursor-pointer"
                  >
                    清除
                  </button>
                )}
              </div>
            </div>
          </div>

          <label className="flex items-start gap-2.5 p-3 rounded-xl bg-neutral-50 dark:bg-neutral-800/60 cursor-pointer">
            <input
              type="checkbox"
              checked={autoPublish}
              onChange={(e) => setAutoPublish(e.target.checked)}
              className="mt-0.5"
            />
            <div className="text-xs">
              <div className="font-medium">保存草稿时自动更新线上快照</div>
              <div className="text-neutral-500">关闭后采用安全“快照模式”，只有点击更新发布才会同步到公网。</div>
            </div>
          </label>

          <div className="flex items-center justify-between pt-2">
            {publish ? (
              <button
                type="button"
                disabled={saving}
                onClick={handleUnpublish}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                取消发布
              </button>
            ) : (
              <div />
            )}

            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 text-sm font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${saving ? 'animate-spin' : ''}`} />
              {publish ? '更新线上快照' : '立即发布至 Cloudflare KV'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
