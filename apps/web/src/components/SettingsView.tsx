import type { ChannelSummary, UserProfile } from '@docat/shared';
import {
  Archive,
  Calendar,
  Check,
  Copy,
  Database,
  Download,
  Github,
  History,
  Link2,
  MoonStar,
  RefreshCw,
  Save,
  Send,
  Settings,
  ShieldCheck,
  Unlink,
  User,
} from 'lucide-react';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { api, ApiClientError } from '../lib/api';
import type { SettingsSection } from '../lib/route';
import { AdminInvitesView } from './AdminInvitesView';
import { ChannelsView } from './ChannelsView';

export type { SettingsSection };

interface SettingsViewProps {
  user: UserProfile;
  channels: ChannelSummary[];
  activeSection: SettingsSection;
  onSelectSection: (section: SettingsSection) => void;
  onUpdated: (user: UserProfile) => void;
  onChannelsChanged: () => void;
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

interface NavItem {
  id: SettingsSection;
  label: string;
  shortLabel: string;
  desc: string;
  icon: ReactNode;
  badge?: string;
  badgeTone?: 'neutral' | 'emerald' | 'amber' | 'indigo';
}

export function SettingsView({
  user,
  channels,
  activeSection,
  onSelectSection,
  onUpdated,
  onChannelsChanged,
}: SettingsViewProps) {
  const [displayName, setDisplayName] = useState(user.displayName);
  const [timezone, setTimezone] = useState(user.timezone);
  const [qhEnabled, setQhEnabled] = useState(user.quietHours?.enabled ?? false);
  const [qhStart, setQhStart] = useState(user.quietHours?.start ?? '23:00');
  const [qhEnd, setQhEnd] = useState(user.quietHours?.end ?? '08:00');
  const [qhBehavior, setQhBehavior] = useState<'defer' | 'mute'>(
    user.quietHours?.behavior ?? 'defer',
  );
  const [autoRevisionEnabled, setAutoRevisionEnabled] = useState(user.autoRevisionEnabled);
  const [saving, setSaving] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [unbinding, setUnbinding] = useState(false);
  const [copiedIcs, setCopiedIcs] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const effectiveSection: SettingsSection =
    activeSection === 'invites' && user.role !== 'admin' ? 'general' : activeSection;

  const githubAccount = user.linkedAccounts.find((a) => a.provider === 'github') ?? null;
  const enabledChannelsCount = channels.filter((c) => c.isEnabled).length;

  useEffect(() => {
    setDisplayName(user.displayName);
    setTimezone(user.timezone);
    setQhEnabled(user.quietHours?.enabled ?? false);
    setQhStart(user.quietHours?.start ?? '23:00');
    setQhEnd(user.quietHours?.end ?? '08:00');
    setQhBehavior(user.quietHours?.behavior ?? 'defer');
    setAutoRevisionEnabled(user.autoRevisionEnabled);
  }, [user]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('githubBound') === '1') {
      setMsg({ ok: true, text: 'GitHub 账号绑定成功！下次可直接在登录页使用 GitHub 快捷登录。' });
      params.delete('githubBound');
      params.delete('tab');
      window.history.replaceState(
        {},
        '',
        `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ''}`,
      );
    } else if (params.get('authError') === 'github_already_bound') {
      setMsg({ ok: false, text: '该 GitHub 账号已被其他 Docat 用户绑定，无法重复绑定。' });
      params.delete('authError');
      params.delete('tab');
      window.history.replaceState(
        {},
        '',
        `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ''}`,
      );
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
        autoRevisionEnabled,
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
    setMsg(null);
    try {
      const updated = await api.rotateCalendarToken();
      onUpdated(updated);
      setMsg({ ok: true, text: '已重新生成 .ics 日历订阅密钥' });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof ApiClientError ? err.message : '重置失败' });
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

  const personalNav: NavItem[] = [
    {
      id: 'general',
      label: '账号与偏好',
      shortLabel: '账号与偏好',
      desc: '资料、时区、免打扰与快捷登录',
      icon: <User className="w-4 h-4 shrink-0" />,
    },
    {
      id: 'channels',
      label: '推送渠道',
      shortLabel: '推送渠道',
      desc: '10 大平台消息推送与测试',
      icon: <Send className="w-4 h-4 shrink-0 text-emerald-500" />,
      badge: channels.length > 0 ? `${enabledChannelsCount}/${channels.length}` : '未配置',
      badgeTone: channels.length > 0 ? 'emerald' : 'amber',
    },
    {
      id: 'data',
      label: '日历与数据',
      shortLabel: '日历与数据',
      desc: '.ics 订阅源与全库 ZIP 导出',
      icon: <Database className="w-4 h-4 shrink-0 text-sky-500" />,
    },
  ];

  const adminNav: NavItem[] =
    user.role === 'admin'
      ? [
          {
            id: 'invites',
            label: '邀请码管理',
            shortLabel: '邀请码管理',
            desc: '生成邀请码与查看注册成员',
            icon: <ShieldCheck className="w-4 h-4 shrink-0 text-indigo-500" />,
            badge: 'Admin',
            badgeTone: 'indigo',
          },
        ]
      : [];

  const allNavItems = [...personalNav, ...adminNav];

  const quietHoursSummary = user.quietHours?.enabled
    ? `免打扰：${user.quietHours.start}–${user.quietHours.end}（${user.quietHours.behavior === 'defer' ? '顺延' : '静默'}）`
    : '免打扰：未开启';

  const avatarInitial = (user.displayName || user.email || 'D').trim().charAt(0).toUpperCase();

  function renderBadge(item: NavItem) {
    if (!item.badge) return null;
    const toneClass =
      item.badgeTone === 'emerald'
        ? 'bg-emerald-100/80 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
        : item.badgeTone === 'amber'
          ? 'bg-amber-100/80 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300'
          : item.badgeTone === 'indigo'
            ? 'bg-indigo-100/80 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300'
            : 'bg-neutral-200/70 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300';
    return (
      <span className={`px-1.5 py-0.5 rounded-md text-[10px] font-semibold shrink-0 ${toneClass}`}>
        {item.badge}
      </span>
    );
  }

  function renderNavList(items: NavItem[]) {
    return (
      <div className="space-y-1">
        {items.map((item) => {
          const active = effectiveSection === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setMsg(null);
                onSelectSection(item.id);
              }}
              className={`w-full text-left px-3 py-2.5 rounded-xl transition cursor-pointer flex items-start gap-2.5 ${
                active
                  ? 'bg-white dark:bg-neutral-800/90 text-neutral-950 dark:text-white shadow-xs ring-1 ring-neutral-200/90 dark:ring-neutral-700/80'
                  : 'text-neutral-600 dark:text-neutral-400 hover:bg-neutral-200/50 dark:hover:bg-neutral-800/50 hover:text-neutral-900 dark:hover:text-neutral-200'
              }`}
            >
              <span className="mt-0.5">{item.icon}</span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium truncate">{item.label}</span>
                  {renderBadge(item)}
                </span>
                <span className="block text-[11px] text-neutral-400 truncate mt-0.5">{item.desc}</span>
              </span>
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div className="flex-1 min-w-0 h-full flex flex-col lg:flex-row overflow-hidden bg-neutral-50/40 dark:bg-neutral-950">
      {/* Desktop Secondary Settings Navigation Rail */}
      <aside className="hidden lg:flex lg:w-64 xl:w-72 shrink-0 flex-col border-r border-neutral-200/80 dark:border-neutral-800 bg-neutral-50/70 dark:bg-neutral-900/35">
        <div className="px-5 pt-6 pb-4 border-b border-neutral-200/60 dark:border-neutral-800/70">
          <div className="flex items-center gap-2 text-base font-bold tracking-tight">
            <Settings className="w-4 h-4 text-neutral-500" />
            设置中心
          </div>
          <p className="text-xs text-neutral-500 mt-1 truncate">{user.workspaceName}</p>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
          <div>
            <div className="px-3 mb-2 text-[11px] font-semibold uppercase tracking-wider text-neutral-400">
              个人与工作区
            </div>
            {renderNavList(personalNav)}
          </div>

          {adminNav.length > 0 && (
            <div>
              <div className="px-3 mb-2 text-[11px] font-semibold uppercase tracking-wider text-neutral-400">
                工作区管理
              </div>
              {renderNavList(adminNav)}
            </div>
          )}
        </nav>

        {/* Compact Account Summary Footer */}
        <div className="p-3.5 border-t border-neutral-200/70 dark:border-neutral-800/80">
          <div className="flex items-center gap-2.5 px-2 py-1.5 rounded-xl bg-white/70 dark:bg-neutral-900/60 border border-neutral-200/70 dark:border-neutral-800">
            <div className="w-8 h-8 rounded-lg bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 flex items-center justify-center text-xs font-bold shrink-0">
              {avatarInitial}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-semibold truncate">{user.displayName}</span>
                <span
                  className={`px-1.5 py-0.5 rounded text-[10px] font-medium shrink-0 ${
                    user.role === 'admin'
                      ? 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300'
                      : 'bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-400'
                  }`}
                >
                  {user.role === 'admin' ? '管理员' : '成员'}
                </span>
              </div>
              <div className="text-[11px] text-neutral-400 truncate">{user.email ?? '未设置邮箱'}</div>
            </div>
          </div>
        </div>
      </aside>

      {/* Mobile & Tablet Horizontal Section Tabs */}
      <div className="lg:hidden shrink-0 border-b border-neutral-200/80 dark:border-neutral-800 bg-white dark:bg-neutral-950 px-3 sm:px-6">
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-2.5">
          {allNavItems.map((item) => {
            const active = effectiveSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setMsg(null);
                  onSelectSection(item.id);
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium whitespace-nowrap shrink-0 transition cursor-pointer ${
                  active
                    ? 'bg-neutral-900 text-white dark:bg-white dark:text-neutral-900 shadow-xs'
                    : 'bg-neutral-100/80 dark:bg-neutral-900 text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200/70 dark:hover:bg-neutral-800'
                }`}
              >
                {item.icon}
                <span>{item.shortLabel}</span>
                {item.badge && (
                  <span
                    className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                      active
                        ? 'bg-white/20 text-white dark:bg-neutral-900/15 dark:text-neutral-900'
                        : 'bg-white dark:bg-neutral-800 text-neutral-500 dark:text-neutral-300'
                    }`}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Main Section Canvas */}
      <div className="flex-1 min-w-0 h-full overflow-y-auto">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-10 py-5 sm:py-8">
          {effectiveSection === 'general' && (
            <div className="space-y-5">
              <div>
                <h2 className="text-xl font-bold tracking-tight flex items-center gap-2">
                  <User className="w-5 h-5 text-neutral-500" />
                  账号与偏好
                </h2>
                <p className="text-xs text-neutral-500 mt-1">
                  管理你的个人资料、默认时区、推送免打扰时段与第三方快捷登录。
                </p>
              </div>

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

              {/* Account Identity Overview Card */}
              <div className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-4 sm:p-5 flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="w-12 h-12 rounded-2xl bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 flex items-center justify-center text-lg font-bold shrink-0">
                    {avatarInitial}
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-base truncate">{user.displayName}</span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
                          user.role === 'admin'
                            ? 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300'
                            : 'bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-400'
                        }`}
                      >
                        {user.role === 'admin' ? '管理员' : '成员'}
                      </span>
                    </div>
                    <div className="text-xs text-neutral-500 mt-0.5 truncate">
                      {user.email ?? '未绑定邮箱'} · 工作区：{user.workspaceName}
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="px-2.5 py-1 rounded-lg bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300 font-mono">
                    {user.timezone}
                  </span>
                  <button
                    type="button"
                    onClick={() => onSelectSection('channels')}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-950/70 transition cursor-pointer"
                  >
                    <Send className="w-3 h-3" />
                    推送渠道 ({enabledChannelsCount})
                  </button>
                </div>
              </div>

              {/* Profile & Quiet Hours Form */}
              <form
                onSubmit={handleSave}
                className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 overflow-hidden"
              >
                    <div className="px-5 py-4 border-b border-neutral-100 dark:border-neutral-800">
                  <div className="text-sm font-semibold">基础信息与偏好设置</div>
                  <p className="text-xs text-neutral-500 mt-0.5">
                    管理显示名称、默认时区、推送免打扰时段与文档历史快照策略。
                  </p>
                </div>

                <div className="p-5 space-y-5">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                        显示名称
                      </label>
                      <input
                        required
                        value={displayName}
                        onChange={(e) => setDisplayName(e.target.value)}
                        className="w-full rounded-xl border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-sm"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                        默认时区
                      </label>
                      <select
                        value={timezone}
                        onChange={(e) => setTimezone(e.target.value)}
                        className="w-full rounded-xl border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-3 py-2 text-sm"
                      >
                        {COMMON_TIMEZONES.map((tz) => (
                          <option key={tz} value={tz}>
                            {tz}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {/* Quiet Hours Sub-panel */}
                  <div className="rounded-xl border border-neutral-200/80 dark:border-neutral-800 bg-neutral-50/70 dark:bg-neutral-950/50 p-4 space-y-3.5">
                    <label className="flex items-start justify-between gap-3 cursor-pointer">
                      <div className="flex items-start gap-2.5">
                        <MoonStar className="w-4 h-4 text-indigo-500 mt-0.5 shrink-0" />
                        <div>
                          <div className="text-sm font-medium">推送免打扰时段</div>
                          <div className="text-xs text-neutral-500 mt-0.5">
                            在指定休息时段暂停普通优先级推送（高优先级提醒仍会穿透送达）
                          </div>
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        checked={qhEnabled}
                        onChange={(e) => setQhEnabled(e.target.checked)}
                        className="mt-1 h-4 w-4 shrink-0 accent-indigo-600 cursor-pointer"
                      />
                    </label>

                    {qhEnabled && (
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-neutral-200/70 dark:border-neutral-800">
                        <div>
                          <label className="block text-xs text-neutral-500 mb-1">开始时间</label>
                          <input
                            type="time"
                            value={qhStart}
                            onChange={(e) => setQhStart(e.target.value)}
                            className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-2.5 py-1.5 text-sm"
                          />
                        </div>
                        <div>
                          <label className="block text-xs text-neutral-500 mb-1">结束时间</label>
                          <input
                            type="time"
                            value={qhEnd}
                            onChange={(e) => setQhEnd(e.target.value)}
                            className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-2.5 py-1.5 text-sm"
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

                  {/* Auto-Revision Snapshot Toggle */}
                  <div className="rounded-xl border border-neutral-200/80 dark:border-neutral-800 bg-neutral-50/70 dark:bg-neutral-950/50 p-4">
                    <label className="flex items-start justify-between gap-3 cursor-pointer">
                      <div className="flex items-start gap-2.5">
                        <History className="w-4 h-4 text-emerald-500 mt-0.5 shrink-0" />
                        <div>
                          <div className="text-sm font-medium flex flex-wrap items-center gap-2">
                            <span>自动保存版本历史快照</span>
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                                autoRevisionEnabled
                                  ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                                  : 'bg-neutral-200/80 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-400'
                              }`}
                            >
                              {autoRevisionEnabled ? '已开启' : '默认关闭'}
                            </span>
                          </div>
                          <div className="text-xs text-neutral-500 mt-0.5">
                            开启后，编辑文档满 10 分钟保存时会自动在 R2 生成一份历史快照；关闭时仍可随时在文档「历史」中手动保存快照。
                          </div>
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        checked={autoRevisionEnabled}
                        onChange={(e) => setAutoRevisionEnabled(e.target.checked)}
                        className="mt-1 h-4 w-4 shrink-0 accent-emerald-600 cursor-pointer"
                      />
                    </label>
                  </div>
                </div>

                <div className="px-5 py-3.5 border-t border-neutral-100 dark:border-neutral-800 bg-neutral-50/50 dark:bg-neutral-900/40 flex flex-wrap items-center justify-between gap-3">
                  <span className="text-xs text-neutral-400">修改将在保存后立即生效</span>
                  <button
                    type="submit"
                    disabled={saving}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 text-sm font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
                  >
                    <Save className="w-4 h-4" />
                    {saving ? '保存中...' : '保存更改'}
                  </button>
                </div>
              </form>

              {/* GitHub Quick Login Account Binding */}
              <section className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 overflow-hidden">
                <div className="px-5 py-4 border-b border-neutral-100 dark:border-neutral-800 flex items-center gap-2">
                  <Github className="w-4 h-4" />
                  <span className="text-sm font-semibold">第三方快捷登录（GitHub）</span>
                </div>
                <div className="p-5 flex flex-wrap items-center justify-between gap-4">
                  <div className="space-y-1.5 min-w-0 flex-1">
                    <p className="text-xs text-neutral-500">
                      绑定 GitHub 账号后，可直接在登录页使用 GitHub 一键快捷登录（未绑定的 GitHub 账号无法绕过邀请码注册）。
                    </p>
                    {githubAccount && (
                      <div className="text-xs flex flex-wrap items-center gap-2 pt-1">
                        <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 font-medium">
                          已绑定
                        </span>
                        <span className="font-mono font-medium">
                          @{githubAccount.username || githubAccount.providerAccountId}
                        </span>
                        <span className="text-neutral-400">
                          绑定于 {new Date(githubAccount.createdAt).toLocaleDateString('zh-CN')}
                        </span>
                      </div>
                    )}
                    {!githubAccount && !user.githubEnabled && (
                      <div className="text-xs text-amber-600 dark:text-amber-400 pt-1">
                        服务端尚未配置 <code>GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET</code>，配置后即可在此绑定。
                      </div>
                    )}
                  </div>

                  <div className="shrink-0">
                    {githubAccount ? (
                      <button
                        type="button"
                        disabled={unbinding || !user.hasPassword}
                        onClick={() => void handleUnbindGithub()}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-red-200 dark:border-red-900 text-xs font-medium text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-40 cursor-pointer"
                      >
                        <Unlink className="w-3.5 h-3.5" />
                        {unbinding ? '解绑中...' : '解除绑定'}
                      </button>
                    ) : user.githubEnabled ? (
                      <a
                        href={api.githubBindUrl()}
                        className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 text-xs font-medium hover:opacity-90 transition"
                      >
                        <Link2 className="w-3.5 h-3.5" />
                        绑定 GitHub 账号
                      </a>
                    ) : null}
                  </div>
                </div>
              </section>
            </div>
          )}

          {effectiveSection === 'channels' && (
            <ChannelsView
              embedded
              channels={channels}
              onChanged={onChannelsChanged}
              quietHoursSummary={quietHoursSummary}
              onJumpToQuietHours={() => onSelectSection('general')}
            />
          )}

          {effectiveSection === 'data' && (
            <div className="space-y-5">
              <div>
                <h2 className="text-xl font-bold tracking-tight flex items-center gap-2">
                  <Database className="w-5 h-5 text-sky-500" />
                  日历订阅与数据导出
                </h2>
                <p className="text-xs text-neutral-500 mt-1">
                  将 Docat 日程同步至外部日历客户端，或随时导出工作区全部 Markdown 与附件备份。
                </p>
              </div>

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

              {/* iCalendar (.ics) Feed Subscription */}
              <section className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 overflow-hidden">
                <div className="px-5 py-4 border-b border-neutral-100 dark:border-neutral-800 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-xl bg-indigo-50 dark:bg-indigo-950/50 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
                      <Calendar className="w-4 h-4" />
                    </div>
                    <div>
                      <div className="text-sm font-semibold">iCalendar (.ics) 日历订阅源</div>
                      <div className="text-[11px] text-neutral-400">支持 Apple Calendar / Google Calendar / Outlook</div>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={rotating}
                    onClick={() => void handleRotateCalendarToken()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 text-xs text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${rotating ? 'animate-spin' : ''}`} />
                    重置订阅密钥
                  </button>
                </div>

                <div className="p-5 space-y-3">
                  <p className="text-xs text-neutral-500">
                    在日历客户端中添加下方只读订阅链接，即可自动同步所有 Docat 日程提醒（含 RFC 5545 RRULE 循环规则与提前提醒）。
                  </p>
                  {user.calendarFeedUrl && (
                    <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                      <input
                        readOnly
                        value={user.calendarFeedUrl}
                        className="flex-1 min-w-0 text-xs font-mono rounded-xl border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-950 px-3 py-2.5"
                      />
                      <button
                        type="button"
                        onClick={handleCopyIcs}
                        className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl border border-neutral-200 dark:border-neutral-700 text-xs font-medium hover:bg-neutral-100 dark:hover:bg-neutral-800 shrink-0 cursor-pointer"
                      >
                        {copiedIcs ? (
                          <Check className="w-3.5 h-3.5 text-emerald-500" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                        {copiedIcs ? '已复制链接' : '复制订阅地址'}
                      </button>
                    </div>
                  )}
                </div>
              </section>

              {/* Full Workspace ZIP Export */}
              <section className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 overflow-hidden">
                <div className="px-5 py-4 border-b border-neutral-100 dark:border-neutral-800 flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                    <Archive className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="text-sm font-semibold">全量数据导出（Markdown + R2 附件 ZIP）</div>
                    <div className="text-[11px] text-neutral-400">标准开放格式，真正零厂商锁定</div>
                  </div>
                </div>

                <div className="p-5 space-y-4">
                  <p className="text-xs text-neutral-500 leading-relaxed">
                    一键将整个工作区的全部文档（完整保留目录层级与 YAML Frontmatter）以及引用的 R2 图片附件打包为标准 ZIP 文件，Markdown 内图片链接会自动重写为本地相对路径，可直接导入 Obsidian、Typora 等本地工具。
                  </p>
                  <div className="flex flex-wrap gap-1.5 text-[11px]">
                    {['保留多级目录树', 'YAML Frontmatter 元数据', 'R2 图片自动本地化', 'UTF-8 标准 ZIP'].map(
                      (tag) => (
                        <span
                          key={tag}
                          className="px-2.5 py-1 rounded-full bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300"
                        >
                          {tag}
                        </span>
                      ),
                    )}
                  </div>
                  <div>
                    <a
                      href={api.exportWorkspaceZipUrl()}
                      download
                      className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 text-white text-sm font-medium hover:bg-emerald-700 transition"
                    >
                      <Download className="w-4 h-4" />
                      下载全库 ZIP 压缩包
                    </a>
                  </div>
                </div>
              </section>
            </div>
          )}

          {effectiveSection === 'invites' && user.role === 'admin' && <AdminInvitesView embedded />}
        </div>
      </div>
    </div>
  );
}
