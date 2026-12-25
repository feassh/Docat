import type { UserProfile } from '@docat/shared';
import {
  Archive,
  Calendar,
  Check,
  Copy,
  Download,
  Github,
  Link2,
  MoonStar,
  RefreshCw,
  Save,
  Settings,
  Unlink,
} from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiClientError } from '../lib/api';

interface SettingsViewProps {
  user: UserProfile;
  onUpdated: (user: UserProfile) => void;
}

const COMMON_TIMEZONES = [
  'Asia/Shanghai',
  'Asia/Hong_Kong',
  'Asia/Tokyo',
  'Asia/Singapore',
  'UTC',
  'America/Los_Angeles',
  'America/New_York',
  'Europe/London',
];

export function SettingsView({ user, onUpdated }: SettingsViewProps) {
  const [displayName, setDisplayName] = useState(user.displayName);
  const [timezone, setTimezone] = useState(user.timezone);
  const [qhEnabled, setQhEnabled] = useState(user.quietHours?.enabled ?? false);
  const [qhStart, setQhStart] = useState(user.quietHours?.start ?? '23:00');
  const [qhEnd, setQhEnd] = useState(user.quietHours?.end ?? '08:00');
  const [qhBehavior, setQhBehavior] = useState<'defer' | 'mute'>(
    user.quietHours?.behavior ?? 'defer',
  );
  const [saving, setSaving] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [unbinding, setUnbinding] = useState(false);
  const [copiedIcs, setCopiedIcs] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const githubAccount = user.linkedAccounts.find((a) => a.provider === 'github') ?? null;

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('githubBound') === '1') {
      setMsg({ ok: true, text: 'GitHub 账号绑定成功！下次可直接在登录页使用 GitHub 快捷登录。' });
      params.delete('githubBound');
      window.history.replaceState({}, '', `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ''}`);
    } else if (params.get('authError') === 'github_already_bound') {
      setMsg({ ok: false, text: '该 GitHub 账号已被其他 Docat 用户绑定，无法重复绑定。' });
      params.delete('authError');
      window.history.replaceState({}, '', `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ''}`);
    }
  }, []);

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setMsg(null);
    try {
      const updated = await api.updateMe({
        displayName: displayName.trim(),
        timezone,
        quietHours: {
          enabled: qhEnabled,
          start: qhStart,
          end: qhEnd,
          behavior: qhBehavior,
        },
      });
      onUpdated(updated);
      setMsg({ ok: true, text: '个人设置已保存' });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof ApiClientError ? err.message : '保存失败' });
    } finally {
      setSaving(false);
    }
  }

  async function handleUnbindGithub() {
    if (!confirm('解除绑定后将无法使用 GitHub 快捷登录，仍可使用邮箱密码登录，确认解绑？')) return;
    setUnbinding(true);
    setMsg(null);
    try {
      const updated = await api.unbindGithub();
      onUpdated(updated);
      setMsg({ ok: true, text: '已解除 GitHub 账号绑定' });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof ApiClientError ? err.message : '解绑失败' });
    } finally {
      setUnbinding(false);
    }
  }

  async function handleRotateCalendarToken() {
    if (!confirm('重置订阅密钥后，旧的 .ics 日历订阅地址将失效，需要重新在日历客户端订阅，确认继续？')) {
      return;
    }
    setRotating(true);
    try {
      const updated = await api.rotateCalendarToken();
      onUpdated(updated);
      setMsg({ ok: true, text: '已重新生成 .ics 日历订阅密钥' });
    } finally {
      setRotating(false);
    }
  }

  function handleCopyIcs() {
    if (!user.calendarFeedUrl) return;
    void navigator.clipboard.writeText(user.calendarFeedUrl);
    setCopiedIcs(true);
    setTimeout(() => setCopiedIcs(false), 1800);
  }

  return (
    <div className="flex-1 min-w-0 h-full overflow-y-auto">
      <div className="max-w-2xl mx-auto px-4 sm:px-6 py-5 sm:py-8 space-y-5 sm:space-y-6">
        <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
          <Settings className="w-6 h-6 text-neutral-500" />
          个人设置、日历订阅与全库导出
        </h1>

        {msg && (
          <div
            className={`rounded-xl border px-4 py-2.5 text-sm ${
              msg.ok
                ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900 text-emerald-700 dark:text-emerald-300'
                : 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900 text-red-700 dark:text-red-300'
            }`}
          >
            {msg.text}
          </div>
        )}

        {/* Profile & Quiet Hours */}
        <form
          onSubmit={handleSave}
          className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-6 space-y-5"
        >
          <div className="text-sm font-semibold">基础信息与免打扰</div>

          <div>
            <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
              显示名称
            </label>
            <input
              required
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
              默认时区（用于循环提醒与免打扰时段计算）
            </label>
            <select
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-3 py-2 text-sm"
            >
              {COMMON_TIMEZONES.map((tz) => (
                <option key={tz} value={tz}>
                  {tz}
                </option>
              ))}
            </select>
          </div>

          <div className="pt-3 border-t border-neutral-200 dark:border-neutral-800 space-y-3">
            <label className="flex items-center gap-2 text-sm font-medium cursor-pointer">
              <input
                type="checkbox"
                checked={qhEnabled}
                onChange={(e) => setQhEnabled(e.target.checked)}
              />
              <MoonStar className="w-4 h-4 text-indigo-500" />
              开启推送免打扰时段（高优先级提醒不受影响）
            </label>

            {qhEnabled && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:pl-6">
                <div>
                  <label className="block text-xs text-neutral-500 mb-1">开始时间</label>
                  <input
                    type="time"
                    value={qhStart}
                    onChange={(e) => setQhStart(e.target.value)}
                    className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent px-2.5 py-1.5 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs text-neutral-500 mb-1">结束时间</label>
                  <input
                    type="time"
                    value={qhEnd}
                    onChange={(e) => setQhEnd(e.target.value)}
                    className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent px-2.5 py-1.5 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs text-neutral-500 mb-1">处理策略</label>
                  <select
                    value={qhBehavior}
                    onChange={(e) => setQhBehavior(e.target.value as 'defer' | 'mute')}
                    className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-2.5 py-1.5 text-sm"
                  >
                    <option value="defer">顺延至结束时推送</option>
                    <option value="mute">静默跳过本次</option>
                  </select>
                </div>
              </div>
            )}
          </div>

          <div className="pt-2">
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 text-sm font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              <Save className="w-4 h-4" />
              {saving ? '保存中...' : '保存设置'}
            </button>
          </div>
        </form>

        {/* GitHub Quick Login Account Binding */}
        <section className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-6 space-y-3">
          <div className="text-sm font-semibold flex items-center gap-2">
            <Github className="w-4 h-4" />
            快捷登录绑定（GitHub）
          </div>
          <p className="text-xs text-neutral-500">
            绑定 GitHub 账号后，可直接在登录页使用 GitHub 一键快捷登录（未绑定的 GitHub 账号无法绕过邀请码注册）。
          </p>
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            {githubAccount ? (
              <>
                <div className="text-xs flex items-center gap-2">
                  <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 font-medium">
                    已绑定
                  </span>
                  <span className="font-mono font-medium">
                    @{githubAccount.username || githubAccount.providerAccountId}
                  </span>
                  <span className="text-neutral-400">
                    ({new Date(githubAccount.createdAt).toLocaleDateString('zh-CN')})
                  </span>
                </div>
                <button
                  type="button"
                  disabled={unbinding || !user.hasPassword}
                  onClick={() => void handleUnbindGithub()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-200 dark:border-red-900 text-xs font-medium text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-40 cursor-pointer"
                >
                  <Unlink className="w-3.5 h-3.5" />
                  {unbinding ? '解绑中...' : '解除绑定'}
                </button>
              </>
            ) : user.githubEnabled ? (
              <a
                href={api.githubBindUrl()}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 text-xs font-medium hover:opacity-90 transition"
              >
                <Link2 className="w-3.5 h-3.5" />
                绑定 GitHub 账号
              </a>
            ) : (
              <div className="text-xs text-amber-600 dark:text-amber-400">
                服务端尚未配置 <code>GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET</code>，配置后即可在此绑定。
              </div>
            )}
          </div>
        </section>

        {/* iCalendar (.ics) Feed Subscription */}
        <section className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-6 space-y-3">
          <div className="flex items-center justify-between">
            <div className="text-sm font-semibold flex items-center gap-2">
              <Calendar className="w-4 h-4 text-indigo-500" />
              iCalendar (.ics) 日历订阅源
            </div>
            <button
              type="button"
              disabled={rotating}
              onClick={() => void handleRotateCalendarToken()}
              className="inline-flex items-center gap-1 text-xs text-neutral-500 hover:text-neutral-900 dark:hover:text-white cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${rotating ? 'animate-spin' : ''}`} />
              重置订阅密钥
            </button>
          </div>
          <p className="text-xs text-neutral-500">
            在 Apple Calendar、Google Calendar 或 Outlook 中添加此只读 URL，即可自动同步所有 Docat 日程提醒（含 RRULE 重复与提前提醒）。
          </p>
          {user.calendarFeedUrl && (
            <div className="flex items-center gap-2">
              <input
                readOnly
                value={user.calendarFeedUrl}
                className="flex-1 text-xs font-mono rounded-lg border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-950 px-3 py-2"
              />
              <button
                type="button"
                onClick={handleCopyIcs}
                className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-neutral-200 dark:border-neutral-700 text-xs font-medium hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
              >
                {copiedIcs ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedIcs ? '已复制' : '复制'}
              </button>
            </div>
          )}
        </section>

        {/* Full Workspace ZIP Export */}
        <section className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-6 space-y-3">
          <div className="text-sm font-semibold flex items-center gap-2">
            <Archive className="w-4 h-4 text-emerald-500" />
            全量数据导出（Markdown + R2 附件 ZIP）
          </div>
          <p className="text-xs text-neutral-500">
            一键将整个工作区的全部文档（保留目录层级与 YAML Frontmatter）以及引用的 R2 图片附件打包为标准 ZIP 文件，Markdown 内图片链接会自动重写为本地相对路径，真正做到零厂商锁定。
          </p>
          <a
            href={api.exportWorkspaceZipUrl()}
            download
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 text-white text-sm font-medium hover:bg-emerald-700 transition"
          >
            <Download className="w-4 h-4" />
            下载全库 ZIP 压缩包
          </a>
        </section>
      </div>
    </div>
  );
}
