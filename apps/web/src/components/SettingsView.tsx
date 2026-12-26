import type {
  AssetListItem,
  AssetStorageSummary,
  ChannelSummary,
  DocumentTreeNode,
  ImportResult,
  PublishedDocumentSummary,
  SessionItem,
  UserProfile,
} from '@docat/shared';
import {
  Archive,
  Calendar,
  Check,
  Copy,
  Database,
  Download,
  Eye,
  ExternalLink,
  FileUp,
  FolderArchive,
  FolderTree,
  Github,
  Globe,
  HardDrive,
  History,
  KeyRound,
  Link2,
  Loader2,
  Lock,
  LogOut,
  Monitor,
  MoonStar,
  RefreshCw,
  Save,
  Send,
  Settings,
  ShieldCheck,
  Trash2,
  Unlink,
  User,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { api, ApiClientError } from '../lib/api';
import type { SettingsSection } from '../lib/route';
import { AdminInvitesView } from './AdminInvitesView';
import { ChannelsView } from './ChannelsView';

export type { SettingsSection };

interface SettingsViewProps {
  user: UserProfile;
  tree: DocumentTreeNode[];
  channels: ChannelSummary[];
  activeSection: SettingsSection;
  onSelectSection: (section: SettingsSection) => void;
  onUpdated: (user: UserProfile) => void;
  onChannelsChanged: () => void;
  onOpenDoc?: (docId: string) => void;
  onDocumentsImported: (firstDocId?: string) => void;
  onForceLogout: () => void;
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

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function summarizeUserAgent(ua: string | null): string {
  if (!ua) return '未知设备 / API 客户端';
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Chrome\//.test(ua)
      ? 'Chrome'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Safari\//.test(ua)
          ? 'Safari'
          : '客户端';
  const os = /Windows/.test(ua)
    ? 'Windows'
    : /iPhone|iPad/.test(ua)
      ? 'iOS'
      : /Android/.test(ua)
        ? 'Android'
        : /Mac OS X/.test(ua)
          ? 'macOS'
          : /Linux/.test(ua)
            ? 'Linux'
            : '';
  return os ? `${browser} · ${os}` : browser;
}

interface NavItem {
  id: SettingsSection;
  label: string;
  shortLabel: string;
  desc: string;
  icon: ReactNode;
  badge?: string;
  badgeTone?: 'neutral' | 'emerald' | 'amber' | 'indigo' | 'red';
}

export function SettingsView({
  user,
  tree,
  channels,
  activeSection,
  onSelectSection,
  onUpdated,
  onChannelsChanged,
  onOpenDoc,
  onDocumentsImported,
  onForceLogout,
}: SettingsViewProps) {
  const [displayName, setDisplayName] = useState(user.displayName);
  const [workspaceName, setWorkspaceName] = useState(user.workspaceName);
  const [workspaceIcon, setWorkspaceIcon] = useState(user.workspaceIcon || '🐱');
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

  // Change Password State
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [revokeOthersOnChange, setRevokeOthersOnChange] = useState(true);
  const [changingPwd, setChangingPwd] = useState(false);

  // Active Sessions State
  const [sessions, setSessions] = useState<SessionItem[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [sessionBusyId, setSessionBusyId] = useState<string | null>(null);

  // Data Import State
  const [importParentId, setImportParentId] = useState<string>('');
  const [importing, setImporting] = useState(false);
  const [lastImportResult, setLastImportResult] = useState<ImportResult | null>(null);
  const mdImportInputRef = useRef<HTMLInputElement | null>(null);
  const zipImportInputRef = useRef<HTMLInputElement | null>(null);

  // R2 Media Assets Management State
  const [assetItems, setAssetItems] = useState<AssetListItem[]>([]);
  const [assetSummary, setAssetSummary] = useState<AssetStorageSummary | null>(null);
  const [assetsLoading, setAssetsLoading] = useState(false);
  const [cleaningOrphans, setCleaningOrphans] = useState(false);
  const [deletingAssetId, setDeletingAssetId] = useState<string | null>(null);
  const [showAllAssets, setShowAllAssets] = useState(false);

  // Published Pages Manager State
  const [publishedItems, setPublishedItems] = useState<PublishedDocumentSummary[]>([]);
  const [publishedLoading, setPublishedLoading] = useState(false);
  const [pubActionId, setPubActionId] = useState<string | null>(null);
  const [copiedPubId, setCopiedPubId] = useState<string | null>(null);

  const effectiveSection: SettingsSection =
    activeSection === 'invites' && user.role !== 'admin' ? 'general' : activeSection;

  const githubAccount = user.linkedAccounts.find((a) => a.provider === 'github') ?? null;
  const enabledChannelsCount = channels.filter((c) => c.isEnabled).length;
  const errorChannelsCount = channels.filter((c) => Boolean(c.lastError)).length;
  const publishedCount = tree.filter((d) => d.isPublished).length;

  useEffect(() => {
    setDisplayName(user.displayName);
    setWorkspaceName(user.workspaceName);
    setWorkspaceIcon(user.workspaceIcon || '🐱');
    setTimezone(user.timezone);
    setQhEnabled(user.quietHours?.enabled ?? false);
    setQhStart(user.quietHours?.start ?? '23:00');
    setQhEnd(user.quietHours?.end ?? '08:00');
    setQhBehavior(user.quietHours?.behavior ?? 'defer');
    setAutoRevisionEnabled(user.autoRevisionEnabled);
  }, [user]);

  const loadSessions = useCallback(async () => {
    setSessionsLoading(true);
    try {
      const res = await api.getSessions();
      setSessions(res.items);
    } catch {
      // non-blocking
    } finally {
      setSessionsLoading(false);
    }
  }, []);

  const loadAssets = useCallback(async () => {
    setAssetsLoading(true);
    try {
      const res = await api.getAssets();
      setAssetItems(res.items);
      setAssetSummary(res.summary);
    } catch {
      // non-blocking
    } finally {
      setAssetsLoading(false);
    }
  }, []);

  const loadPublished = useCallback(async () => {
    setPublishedLoading(true);
    try {
      const res = await api.getPublishedDocuments();
      setPublishedItems(res.items);
    } catch {
      // non-blocking
    } finally {
      setPublishedLoading(false);
    }
  }, []);

  useEffect(() => {
    if (effectiveSection === 'general') {
      void loadSessions();
    } else if (effectiveSection === 'data') {
      void loadAssets();
    } else if (effectiveSection === 'published') {
      void loadPublished();
    }
  }, [effectiveSection, loadSessions, loadAssets, loadPublished]);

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
        workspaceName: workspaceName.trim() || user.workspaceName,
        workspaceIcon: workspaceIcon.trim() || '🐱',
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
      setMsg({ ok: true, text: '个人与工作区设置已保存' });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof ApiClientError ? err.message : '保存失败' });
    } finally {
      setSaving(false);
    }
  }

  async function handleChangePassword(e: FormEvent) {
    e.preventDefault();
    setMsg(null);
    if (newPassword !== confirmNewPassword) {
      setMsg({ ok: false, text: '两次输入的新密码不一致' });
      return;
    }
    setChangingPwd(true);
    try {
      const res = await api.changePassword({
        currentPassword: user.hasPassword ? currentPassword : undefined,
        newPassword,
        revokeOtherSessions: revokeOthersOnChange,
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmNewPassword('');
      setMsg({
        ok: true,
        text: `密码修改成功${res.revokedSessions > 0 ? `，已注销其他 ${res.revokedSessions} 个设备会话` : ''}`,
      });
      void loadSessions();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof ApiClientError ? err.message : '修改密码失败' });
    } finally {
      setChangingPwd(false);
    }
  }

  async function handleRevokeSession(session: SessionItem) {
    if (
      session.isCurrent &&
      !confirm('这是你当前正在使用的会话，注销后将立即退出登录，确认继续？')
    ) {
      return;
    }
    setSessionBusyId(session.id);
    setMsg(null);
    try {
      const res = await api.revokeSession(session.id);
      if (res.revokedCurrent) {
        onForceLogout();
        return;
      }
      setMsg({ ok: true, text: '已踢出该登录会话' });
      await loadSessions();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof ApiClientError ? err.message : '操作失败' });
    } finally {
      setSessionBusyId(null);
    }
  }

  async function handleRevokeOtherSessions(includeAll = false) {
    const confirmText = includeAll
      ? '确定注销全部设备（包含当前浏览器）的登录会话吗？'
      : '确定注销除当前设备以外的其他全部登录会话吗？';
    if (!confirm(confirmText)) return;
    setSessionBusyId('__all__');
    setMsg(null);
    try {
      const res = await api.revokeOtherSessions(includeAll);
      if (includeAll) {
        onForceLogout();
        return;
      }
      setMsg({ ok: true, text: `已退出其他 ${res.revokedCount} 个设备会话` });
      await loadSessions();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof ApiClientError ? err.message : '操作失败' });
    } finally {
      setSessionBusyId(null);
    }
  }

  async function handleImportMarkdown(files: File[]) {
    if (files.length === 0) return;
    setImporting(true);
    setMsg(null);
    setLastImportResult(null);
    try {
      const res = await api.importMarkdownFiles(files, importParentId || null);
      setLastImportResult(res);
      setMsg({
        ok: true,
        text: `成功导入 ${res.importedDocs} 篇 Markdown 文档！`,
      });
      onDocumentsImported();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof ApiClientError ? err.message : '导入 Markdown 失败' });
    } finally {
      setImporting(false);
    }
  }

  async function handleImportZip(file: File | undefined) {
    if (!file) return;
    setImporting(true);
    setMsg(null);
    setLastImportResult(null);
    try {
      const res = await api.importZipArchive(file, importParentId || null);
      setLastImportResult(res);
      setMsg({
        ok: true,
        text: `ZIP 导入完成：共导入 ${res.importedDocs} 篇文档、新增 ${res.importedAssets} 个附件${
          res.deduplicatedAssets > 0 ? `（复用去重 ${res.deduplicatedAssets} 个）` : ''
        }`,
      });
      onDocumentsImported();
      void loadAssets();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof ApiClientError ? err.message : '导入 ZIP 失败' });
    } finally {
      setImporting(false);
    }
  }

  async function handleCleanupOrphans() {
    if (!assetSummary || assetSummary.orphanCount === 0) return;
    if (
      !confirm(
        `确定立即清理 ${assetSummary.orphanCount} 个未被任何文档引用的 R2 附件（共 ${formatBytes(assetSummary.orphanBytes)}）吗？此操作不可撤销。`,
      )
    ) {
      return;
    }
    setCleaningOrphans(true);
    setMsg(null);
    try {
      const res = await api.cleanupOrphanAssets();
      setMsg({
        ok: true,
        text: `已清理 ${res.deletedAssets} 个未引用附件，释放 R2 空间 ${formatBytes(res.freedBytes)}`,
      });
      await loadAssets();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof ApiClientError ? err.message : '清理附件失败' });
    } finally {
      setCleaningOrphans(false);
    }
  }

  async function handleDeleteAsset(asset: AssetListItem) {
    const prompt = asset.isReferenced
      ? `警告：附件「${asset.filename}」仍被 ${asset.refCount} 处文档引用，强制删除将导致对应图片/链接失效！确定强制删除吗？`
      : `确定删除未引用附件「${asset.filename}」并释放 ${formatBytes(asset.sizeBytes)} 吗？`;
    if (!confirm(prompt)) return;

    setDeletingAssetId(asset.id);
    setMsg(null);
    try {
      await api.deleteAsset(asset.id, asset.isReferenced);
      setMsg({ ok: true, text: `已删除附件「${asset.filename}」` });
      await loadAssets();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof ApiClientError ? err.message : '删除附件失败' });
    } finally {
      setDeletingAssetId(null);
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

  async function handleRepublishSummary(item: PublishedDocumentSummary) {
    setPubActionId(item.id);
    setMsg(null);
    try {
      await api.publishDocument(item.documentId, {
        slug: item.slug,
        visibility: item.visibility,
        includeChildren: item.includeChildren,
        autoPublish: item.autoPublish,
        expiresAt: item.expiresAt,
      });
      setMsg({ ok: true, text: `已同步更新公开页面「${item.title}」` });
      await loadPublished();
      onChannelsChanged();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof ApiClientError ? err.message : '更新快照失败' });
    } finally {
      setPubActionId(null);
    }
  }

  async function handleUnpublishSummary(item: PublishedDocumentSummary) {
    if (!confirm(`确定取消发布「${item.title}」吗？公开链接 /p/${item.slug} 将立即失效。`)) return;
    setPubActionId(item.id);
    setMsg(null);
    try {
      await api.unpublishDocument(item.documentId);
      setMsg({ ok: true, text: `已取消发布「${item.title}」` });
      await loadPublished();
      onChannelsChanged();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof ApiClientError ? err.message : '取消发布失败' });
    } finally {
      setPubActionId(null);
    }
  }

  const personalNav: NavItem[] = [
    {
      id: 'general',
      label: '账号与安全',
      shortLabel: '账号与安全',
      desc: '资料、密码、登录会话与偏好',
      icon: <User className="w-4 h-4 shrink-0" />,
    },
    {
      id: 'channels',
      label: '推送渠道',
      shortLabel: '推送渠道',
      desc: '10 大平台推送与投递监控',
      icon: <Send className="w-4 h-4 shrink-0 text-emerald-500" />,
      badge:
        errorChannelsCount > 0
          ? `${errorChannelsCount} 异常`
          : channels.length > 0
            ? `${enabledChannelsCount}/${channels.length}`
            : '未配置',
      badgeTone: errorChannelsCount > 0 ? 'red' : channels.length > 0 ? 'emerald' : 'amber',
    },
    {
      id: 'published',
      label: '已发布页面',
      shortLabel: '已发布',
      desc: '公开知识库管理与访问统计',
      icon: <Globe className="w-4 h-4 shrink-0 text-indigo-500" />,
      badge: publishedCount > 0 ? String(publishedCount) : undefined,
      badgeTone: 'indigo',
    },
    {
      id: 'data',
      label: '数据与存储',
      shortLabel: '数据与存储',
      desc: '导入导出、.ics 与 R2 附件清理',
      icon: <Database className="w-4 h-4 shrink-0 text-sky-500" />,
    },
  ];

  const adminNav: NavItem[] =
    user.role === 'admin'
      ? [
          {
            id: 'invites',
            label: '邀请码与成员',
            shortLabel: '邀请码与成员',
            desc: '邀请码、密码重置与成员权限',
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
      item.badgeTone === 'red'
        ? 'bg-red-100 text-red-700 dark:bg-red-950/70 dark:text-red-300'
        : item.badgeTone === 'emerald'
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

  const displayedAssets = showAllAssets ? assetItems : assetItems.slice(0, 12);

  return (
    <div className="flex-1 min-w-0 h-full flex flex-col lg:flex-row overflow-hidden bg-neutral-50/40 dark:bg-neutral-950">
      {/* Desktop Secondary Settings Navigation Rail */}
      <aside className="hidden lg:flex lg:w-64 xl:w-72 shrink-0 flex-col border-r border-neutral-200/80 dark:border-neutral-800 bg-neutral-50/70 dark:bg-neutral-900/35">
        <div className="px-5 pt-6 pb-4 border-b border-neutral-200/60 dark:border-neutral-800/70">
          <div className="flex items-center gap-2 text-base font-bold tracking-tight">
            <Settings className="w-4 h-4 text-neutral-500" />
            设置中心
          </div>
          <p className="text-xs text-neutral-500 mt-1 truncate">
            {user.workspaceIcon || '🐱'} {user.workspaceName}
          </p>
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
                  账号与安全
                </h2>
                <p className="text-xs text-neutral-500 mt-1">
                  管理你的个人资料、工作区名称、密码安全、活跃设备会话、免打扰时段与快捷登录。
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
                      {user.email ?? '未绑定邮箱'} · 工作区：{user.workspaceIcon || '🐱'} {user.workspaceName}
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

              {/* Profile, Workspace & Quiet Hours Form */}
              <form
                onSubmit={handleSave}
                className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 overflow-hidden"
              >
                <div className="px-5 py-4 border-b border-neutral-100 dark:border-neutral-800">
                  <div className="text-sm font-semibold">基础信息与工作区偏好</div>
                  <p className="text-xs text-neutral-500 mt-0.5">
                    管理显示名称、工作区标识、默认时区、推送免打扰时段与文档历史快照策略。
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

                    <div>
                      <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                        工作区名称
                      </label>
                      <input
                        required
                        maxLength={64}
                        value={workspaceName}
                        onChange={(e) => setWorkspaceName(e.target.value)}
                        className="w-full rounded-xl border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-sm"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                        工作区图标（Emoji）
                      </label>
                      <input
                        maxLength={16}
                        value={workspaceIcon}
                        onChange={(e) => setWorkspaceIcon(e.target.value)}
                        placeholder="🐱"
                        className="w-full rounded-xl border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-sm"
                      />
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

              {/* Change Password Form */}
              <form
                onSubmit={handleChangePassword}
                className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 overflow-hidden"
              >
                <div className="px-5 py-4 border-b border-neutral-100 dark:border-neutral-800 flex items-center gap-2">
                  <KeyRound className="w-4 h-4 text-amber-500" />
                  <span className="text-sm font-semibold">修改登录密码</span>
                </div>
                <div className="p-5 space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                    {user.hasPassword && (
                      <div>
                        <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                          当前密码 *
                        </label>
                        <input
                          type="password"
                          required
                          value={currentPassword}
                          onChange={(e) => setCurrentPassword(e.target.value)}
                          placeholder="输入原密码"
                          className="w-full rounded-xl border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-sm"
                        />
                      </div>
                    )}
                    <div>
                      <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                        新密码 *（至少 8 位）
                      </label>
                      <input
                        type="password"
                        required
                        minLength={8}
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        placeholder="输入新密码"
                        className="w-full rounded-xl border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                        确认新密码 *
                      </label>
                      <input
                        type="password"
                        required
                        minLength={8}
                        value={confirmNewPassword}
                        onChange={(e) => setConfirmNewPassword(e.target.value)}
                        placeholder="再次输入新密码"
                        className="w-full rounded-xl border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-sm"
                      />
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <label className="inline-flex items-center gap-2 text-xs text-neutral-500 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={revokeOthersOnChange}
                        onChange={(e) => setRevokeOthersOnChange(e.target.checked)}
                      />
                      修改密码后自动注销其他已登录设备
                    </label>
                    <button
                      type="submit"
                      disabled={changingPwd}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 text-xs font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
                    >
                      <KeyRound className="w-3.5 h-3.5" />
                      {changingPwd ? '提交中...' : '更新密码'}
                    </button>
                  </div>
                </div>
              </form>

              {/* Active Login Sessions & Devices */}
              <section className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 overflow-hidden">
                <div className="px-5 py-4 border-b border-neutral-100 dark:border-neutral-800 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Monitor className="w-4 h-4 text-sky-500" />
                    <span className="text-sm font-semibold">活跃登录会话 ({sessions.length})</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={sessionBusyId !== null || sessions.length <= 1}
                      onClick={() => void handleRevokeOtherSessions(false)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 text-xs font-medium hover:bg-neutral-100 dark:hover:bg-neutral-800 disabled:opacity-40 cursor-pointer"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      退出其他全部设备
                    </button>
                  </div>
                </div>
                <div className="divide-y divide-neutral-100 dark:divide-neutral-800">
                  {sessionsLoading ? (
                    <div className="py-8 text-center text-xs text-neutral-400">加载会话列表...</div>
                  ) : sessions.length === 0 ? (
                    <div className="py-8 text-center text-xs text-neutral-400">暂无活跃刷新会话</div>
                  ) : (
                    sessions.map((s) => (
                      <div
                        key={s.id}
                        className="px-5 py-3 flex flex-wrap items-center justify-between gap-3 text-xs"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2 font-medium text-neutral-800 dark:text-neutral-200">
                            <span>{summarizeUserAgent(s.userAgent)}</span>
                            {s.isCurrent && (
                              <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 text-[10px] font-semibold">
                                当前设备
                              </span>
                            )}
                            {s.deviceId && (
                              <span className="font-mono text-[10px] text-neutral-400">
                                ID: {s.deviceId}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-neutral-400 flex flex-wrap gap-x-3 gap-y-0.5">
                            <span>IP: {s.ipAddress || 'unknown'}</span>
                            <span>登录于 {new Date(s.createdAt).toLocaleString('zh-CN')}</span>
                            <span>有效期至 {new Date(s.expiresAt).toLocaleDateString('zh-CN')}</span>
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={sessionBusyId !== null}
                          onClick={() => void handleRevokeSession(s)}
                          className="px-2.5 py-1 rounded-lg border border-red-200 dark:border-red-900 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-40 cursor-pointer shrink-0"
                        >
                          {s.isCurrent ? '退出当前' : '踢出设备'}
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </section>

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

          {effectiveSection === 'published' && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-xl font-bold tracking-tight flex items-center gap-2">
                    <Globe className="w-5 h-5 text-indigo-500" />
                    已发布公开页面 ({publishedItems.length})
                  </h2>
                  <p className="text-xs text-neutral-500 mt-1">
                    集中查看所有公开发布的单页与知识库子树、访问量 (PV)、过期与待同步状态。
                  </p>
                </div>
                <button
                  type="button"
                  disabled={publishedLoading}
                  onClick={() => void loadPublished()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-neutral-200 dark:border-neutral-700 text-xs font-medium hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${publishedLoading ? 'animate-spin' : ''}`} />
                  刷新状态
                </button>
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

              {publishedLoading ? (
                <div className="py-12 text-center text-xs text-neutral-400">加载已发布页面...</div>
              ) : publishedItems.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-neutral-300 dark:border-neutral-800 bg-white dark:bg-neutral-900/50 py-14 text-center">
                  <Globe className="w-8 h-8 text-neutral-300 mx-auto mb-2" />
                  <div className="text-sm font-medium text-neutral-600 dark:text-neutral-300">
                    还没有公开发布的页面
                  </div>
                  <p className="text-xs text-neutral-400 mt-1">
                    打开任意文档并点击右上角「发布」，即可通过 Cloudflare KV 全球加速分享。
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {publishedItems.map((item) => (
                    <div
                      key={item.id}
                      className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => onOpenDoc?.(item.documentId)}
                            className="font-semibold text-sm hover:text-indigo-600 dark:hover:text-indigo-400 truncate max-w-[260px] cursor-pointer"
                          >
                            {item.icon || '📄'} {item.title}
                          </button>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-medium ${
                              item.visibility === 'public'
                                ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                                : 'bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-400'
                            }`}
                          >
                            {item.visibility === 'public' ? '公开 SEO' : '仅持链访问'}
                          </span>
                          {item.includeChildren && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-indigo-100 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                              <FolderTree className="w-3 h-3" />
                              整棵知识库
                            </span>
                          )}
                          {item.hasPassword && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300">
                              <Lock className="w-3 h-3" />
                              密码保护
                            </span>
                          )}
                          {item.isExpired && (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300">
                              已过期
                            </span>
                          )}
                          {item.hasUnpublishedChanges && (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-sky-100 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300">
                              有未同步改动
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-neutral-500">
                          <span className="font-mono text-[11px] truncate max-w-[280px]">
                            /p/{item.slug}
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <Eye className="w-3.5 h-3.5 text-neutral-400" />
                            {item.viewCount} 次访问
                          </span>
                          <span>更新于 {new Date(item.updatedAt).toLocaleString('zh-CN')}</span>
                          {item.expiresAt && (
                            <span>过期：{new Date(item.expiresAt).toLocaleDateString('zh-CN')}</span>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        <a
                          href={`${item.publicUrl}?preview=1`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 text-xs hover:bg-neutral-100 dark:hover:bg-neutral-800"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          打开
                        </a>
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard.writeText(item.publicUrl);
                            setCopiedPubId(item.id);
                            setTimeout(() => setCopiedPubId(null), 1600);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 text-xs hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
                        >
                          {copiedPubId === item.id ? (
                            <Check className="w-3.5 h-3.5 text-emerald-500" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                          {copiedPubId === item.id ? '已复制' : '复制'}
                        </button>
                        {item.hasUnpublishedChanges && (
                          <button
                            type="button"
                            disabled={pubActionId === item.id}
                            onClick={() => void handleRepublishSummary(item)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-sky-600 text-white text-xs font-medium hover:bg-sky-700 disabled:opacity-50 cursor-pointer"
                          >
                            <RefreshCw className={`w-3.5 h-3.5 ${pubActionId === item.id ? 'animate-spin' : ''}`} />
                            更新快照
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={pubActionId === item.id}
                          onClick={() => void handleUnpublishSummary(item)}
                          className="p-1.5 rounded-lg text-neutral-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-40 cursor-pointer"
                          title="取消发布"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {effectiveSection === 'data' && (
            <div className="space-y-5">
              <div>
                <h2 className="text-xl font-bold tracking-tight flex items-center gap-2">
                  <Database className="w-5 h-5 text-sky-500" />
                  数据导入导出与存储管理
                </h2>
                <p className="text-xs text-neutral-500 mt-1">
                  导入 Markdown / Obsidian ZIP 备份、导出全库压缩包、同步日历，并管理 Cloudflare R2 媒体附件。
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

              {/* Data Import & Backup Restore */}
              <section className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 overflow-hidden">
                <div className="px-5 py-4 border-b border-neutral-100 dark:border-neutral-800 flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-xl bg-sky-50 dark:bg-sky-950/50 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
                    <FolderArchive className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="text-sm font-semibold">数据导入与备份恢复（Markdown / ZIP）</div>
                    <div className="text-[11px] text-neutral-400">
                      支持批量 .md 文件、Docat 导出 ZIP 与 Obsidian Vault 压缩包（含图片附件自动入 R2）
                    </div>
                  </div>
                </div>

                <div className="p-5 space-y-4">
                  <input
                    ref={mdImportInputRef}
                    type="file"
                    accept=".md,.markdown,.txt,text/markdown,text/plain"
                    multiple
                    className="hidden"
                    onChange={(e) => {
                      const list = Array.from(e.target.files ?? []);
                      e.target.value = '';
                      void handleImportMarkdown(list);
                    }}
                  />
                  <input
                    ref={zipImportInputRef}
                    type="file"
                    accept=".zip,application/zip,application/x-zip-compressed"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      void handleImportZip(f);
                    }}
                  />

                  <div className="flex flex-wrap items-center gap-3">
                    <div className="flex items-center gap-2 text-xs">
                      <span className="text-neutral-500">导入位置：</span>
                      <select
                        value={importParentId}
                        onChange={(e) => setImportParentId(e.target.value)}
                        className="rounded-xl border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-3 py-1.5 text-xs"
                      >
                        <option value="">工作区根目录</option>
                        {tree.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.icon || '📄'} {d.title}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      disabled={importing}
                      onClick={() => mdImportInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-neutral-300 dark:border-neutral-700 text-xs sm:text-sm font-medium hover:bg-neutral-100 dark:hover:bg-neutral-800 disabled:opacity-50 cursor-pointer"
                    >
                      {importing ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <FileUp className="w-4 h-4" />
                      )}
                      选择 .md 文件导入（可多选）
                    </button>

                    <button
                      type="button"
                      disabled={importing}
                      onClick={() => zipImportInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-sky-600 text-white text-xs sm:text-sm font-medium hover:bg-sky-700 disabled:opacity-50 cursor-pointer"
                    >
                      {importing ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <FolderArchive className="w-4 h-4" />
                      )}
                      上传 ZIP 压缩包导入
                    </button>
                  </div>

                  {lastImportResult && (
                    <div className="rounded-xl bg-neutral-50 dark:bg-neutral-950/60 border border-neutral-200 dark:border-neutral-800 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="text-neutral-600 dark:text-neutral-300">
                        最近导入：文档 {lastImportResult.importedDocs} 篇 · 新增附件{' '}
                        {lastImportResult.importedAssets} 个
                        {lastImportResult.deduplicatedAssets > 0
                          ? ` · 去重复用 ${lastImportResult.deduplicatedAssets} 个`
                          : ''}
                        {lastImportResult.skippedEntries > 0
                          ? ` · 跳过非支持条目 ${lastImportResult.skippedEntries} 个`
                          : ''}
                      </span>
                      {lastImportResult.rootDocIds[0] && (
                        <button
                          type="button"
                          onClick={() => onDocumentsImported(lastImportResult.rootDocIds[0])}
                          className="text-indigo-600 dark:text-indigo-400 font-medium hover:underline cursor-pointer"
                        >
                          打开首篇导入文档 →
                        </button>
                      )}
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
                    <div className="text-[11px] text-neutral-400">标准开放格式，可随时重新导入恢复</div>
                  </div>
                </div>

                <div className="p-5 space-y-4">
                  <p className="text-xs text-neutral-500 leading-relaxed">
                    一键将整个工作区的全部文档（完整保留目录层级与 YAML Frontmatter）以及引用的 R2 图片附件打包为标准 ZIP 文件，Markdown 内图片链接会自动重写为本地相对路径，可直接导入 Obsidian、Typora 或重新导回 Docat。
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

              {/* R2 Media Assets & Orphan Garbage Collection */}
              <section className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 overflow-hidden">
                <div className="px-5 py-4 border-b border-neutral-100 dark:border-neutral-800 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-xl bg-amber-50 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                      <HardDrive className="w-4 h-4" />
                    </div>
                    <div>
                      <div className="text-sm font-semibold">R2 媒体附件与存储清理</div>
                      <div className="text-[11px] text-neutral-400">
                        自动检测未被引用的孤儿图片/附件；每日定时任务也会自动回收超过 24 小时的未引用文件
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={assetsLoading}
                      onClick={() => void loadAssets()}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 text-xs hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${assetsLoading ? 'animate-spin' : ''}`} />
                      刷新
                    </button>
                    <button
                      type="button"
                      disabled={cleaningOrphans || !assetSummary || assetSummary.orphanCount === 0}
                      onClick={() => void handleCleanupOrphans()}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-amber-600 text-white text-xs font-medium hover:bg-amber-700 disabled:opacity-40 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      {cleaningOrphans
                        ? '清理中...'
                        : `清理未引用附件 (${assetSummary?.orphanCount ?? 0})`}
                    </button>
                  </div>
                </div>

                <div className="p-5 space-y-4">
                  {assetSummary && (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                      <div className="rounded-xl bg-neutral-50 dark:bg-neutral-950/60 border border-neutral-200/80 dark:border-neutral-800 p-3">
                        <div className="text-neutral-400">附件总数</div>
                        <div className="text-lg font-bold mt-0.5">{assetSummary.totalCount}</div>
                      </div>
                      <div className="rounded-xl bg-neutral-50 dark:bg-neutral-950/60 border border-neutral-200/80 dark:border-neutral-800 p-3">
                        <div className="text-neutral-400">占用空间</div>
                        <div className="text-lg font-bold mt-0.5">
                          {formatBytes(assetSummary.totalBytes)}
                        </div>
                      </div>
                      <div className="rounded-xl bg-neutral-50 dark:bg-neutral-950/60 border border-neutral-200/80 dark:border-neutral-800 p-3">
                        <div className="text-neutral-400">未引用附件</div>
                        <div
                          className={`text-lg font-bold mt-0.5 ${
                            assetSummary.orphanCount > 0 ? 'text-amber-600 dark:text-amber-400' : ''
                          }`}
                        >
                          {assetSummary.orphanCount}
                        </div>
                      </div>
                      <div className="rounded-xl bg-neutral-50 dark:bg-neutral-950/60 border border-neutral-200/80 dark:border-neutral-800 p-3">
                        <div className="text-neutral-400">可回收空间</div>
                        <div className="text-lg font-bold mt-0.5">
                          {formatBytes(assetSummary.orphanBytes)}
                        </div>
                      </div>
                    </div>
                  )}

                  {assetsLoading ? (
                    <div className="py-6 text-center text-xs text-neutral-400">正在扫描附件引用...</div>
                  ) : assetItems.length === 0 ? (
                    <div className="py-6 text-center text-xs text-neutral-400">
                      当前工作区尚未上传任何 R2 图片或附件。
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <div className="divide-y divide-neutral-100 dark:divide-neutral-800 rounded-xl border border-neutral-200/80 dark:border-neutral-800 overflow-hidden">
                        {displayedAssets.map((a) => (
                          <div
                            key={a.id}
                            className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs bg-white dark:bg-neutral-900"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-medium truncate max-w-[240px]">
                                  {a.filename}
                                </span>
                                <span className="px-1.5 py-0.5 rounded bg-neutral-100 dark:bg-neutral-800 text-[10px] font-mono text-neutral-500">
                                  {a.mimeType}
                                </span>
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                                    a.isReferenced
                                      ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                                      : 'bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300'
                                  }`}
                                >
                                  {a.isReferenced ? `被引用 ${a.refCount} 次` : '未引用'}
                                </span>
                              </div>
                              <div className="text-[11px] text-neutral-400 mt-0.5">
                                {formatBytes(a.sizeBytes)} · 上传于{' '}
                                {new Date(a.createdAt).toLocaleString('zh-CN')}
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <a
                                href={a.url}
                                target="_blank"
                                rel="noreferrer"
                                title="新标签查看原文件"
                                className="p-1.5 rounded-lg text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"
                              >
                                <ExternalLink className="w-3.5 h-3.5" />
                              </a>
                              <button
                                type="button"
                                disabled={deletingAssetId === a.id}
                                onClick={() => void handleDeleteAsset(a)}
                                title={a.isReferenced ? '强制删除附件' : '删除未引用附件'}
                                className="p-1.5 rounded-lg text-neutral-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-40 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                      {assetItems.length > 12 && (
                        <button
                          type="button"
                          onClick={() => setShowAllAssets((v) => !v)}
                          className="text-xs text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                        >
                          {showAllAssets
                            ? '收起部分附件'
                            : `展开全部 ${assetItems.length} 个附件`}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </section>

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
            </div>
          )}

          {effectiveSection === 'invites' && user.role === 'admin' && (
            <AdminInvitesView embedded currentUserId={user.id} />
          )}
        </div>
      </div>
    </div>
  );
}
