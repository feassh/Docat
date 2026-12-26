import type { AdminUserItem, InviteCodeItem } from '@docat/shared';
import {
  Ban,
  Check,
  Copy,
  KeyRound,
  Link2,
  Plus,
  Shield,
  ShieldCheck,
  Ticket,
  Trash2,
  UserCheck,
  UserX,
  Users,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { api, ApiClientError } from '../lib/api';

interface AdminInvitesViewProps {
  embedded?: boolean;
  currentUserId?: string;
}

const STATUS_STYLE: Record<InviteCodeItem['status'], { label: string; cls: string }> = {
  unused: {
    label: '未使用',
    cls: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300',
  },
  used: {
    label: '已使用',
    cls: 'bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-400',
  },
  expired: {
    label: '已过期',
    cls: 'bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300',
  },
  revoked: {
    label: '已作废',
    cls: 'bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300',
  },
};

export function AdminInvitesView({ embedded = false, currentUserId }: AdminInvitesViewProps) {
  const [invites, setInvites] = useState<InviteCodeItem[]>([]);
  const [users, setUsers] = useState<AdminUserItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<'all' | 'unused' | 'used' | 'inactive'>('all');
  const [count, setCount] = useState(1);
  const [note, setNote] = useState('');
  const [expiresInDays, setExpiresInDays] = useState<string>('7');
  const [creating, setCreating] = useState(false);
  const [busyUserId, setBusyUserId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tempPasswordBanner, setTempPasswordBanner] = useState<{
    displayName: string;
    email: string | null;
    password: string;
  } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [invRes, usrRes] = await Promise.all([api.getAdminInvites(), api.getAdminUsers()]);
      setInvites(invRes.items);
      setUsers(usrRes.items);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '加载管理数据失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleGenerate(e: FormEvent) {
    e.preventDefault();
    setCreating(true);
    setError(null);
    try {
      await api.createAdminInvites({
        count,
        note: note.trim() || undefined,
        expiresInDays: expiresInDays ? Number(expiresInDays) : null,
      });
      setNote('');
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '生成邀请码失败');
    } finally {
      setCreating(false);
    }
  }

  async function handleRevoke(item: InviteCodeItem) {
    if (!confirm(`确定作废邀请码 ${item.code} 吗？`)) return;
    await api.revokeAdminInvite(item.id);
    await load();
  }

  async function handleResetUserPassword(u: AdminUserItem) {
    if (!confirm(`确定为「${u.displayName}」生成新的临时密码并强制下线其所有已登录会话吗？`)) {
      return;
    }
    setBusyUserId(u.id);
    setError(null);
    try {
      const res = await api.adminResetUserPassword(u.id);
      setTempPasswordBanner({
        displayName: u.displayName,
        email: u.email,
        password: res.temporaryPassword,
      });
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '重置密码失败');
    } finally {
      setBusyUserId(null);
    }
  }

  async function handleToggleUserDisabled(u: AdminUserItem) {
    const nextDisabled = !u.disabledAt;
    if (
      !confirm(
        nextDisabled
          ? `确定禁用账号「${u.displayName}」吗？禁用后其全部登录会话将立即失效。`
          : `确定重新启用账号「${u.displayName}」吗？`,
      )
    ) {
      return;
    }
    setBusyUserId(u.id);
    setError(null);
    try {
      await api.adminUpdateUser(u.id, { disabled: nextDisabled });
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '更新账号状态失败');
    } finally {
      setBusyUserId(null);
    }
  }

  async function handleToggleUserRole(u: AdminUserItem) {
    const nextRole = u.role === 'admin' ? 'user' : 'admin';
    if (
      !confirm(
        nextRole === 'admin'
          ? `确定将「${u.displayName}」设为系统管理员吗？`
          : `确定取消「${u.displayName}」的管理员权限吗？`,
      )
    ) {
      return;
    }
    setBusyUserId(u.id);
    setError(null);
    try {
      await api.adminUpdateUser(u.id, { role: nextRole });
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '修改角色失败');
    } finally {
      setBusyUserId(null);
    }
  }

  async function handleDeleteUser(u: AdminUserItem) {
    if (
      !confirm(
        `危险操作：确定永久删除成员「${u.displayName} (${u.email ?? u.id})」及其工作区内的全部文档、附件与公开页面吗？此操作不可撤销！`,
      )
    ) {
      return;
    }
    setBusyUserId(u.id);
    setError(null);
    try {
      await api.adminDeleteUser(u.id);
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '删除成员失败');
    } finally {
      setBusyUserId(null);
    }
  }

  function copyText(text: string, key: string) {
    void navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1800);
  }

  const unusedCount = useMemo(() => invites.filter((i) => i.status === 'unused').length, [invites]);
  const usedCount = useMemo(() => invites.filter((i) => i.status === 'used').length, [invites]);

  const filteredInvites = useMemo(() => {
    if (statusFilter === 'unused') return invites.filter((i) => i.status === 'unused');
    if (statusFilter === 'used') return invites.filter((i) => i.status === 'used');
    if (statusFilter === 'inactive') return invites.filter((i) => i.status === 'expired' || i.status === 'revoked');
    return invites;
  }, [invites, statusFilter]);

  const content = (
    <div className="space-y-5">
      <div>
        <h2
          className={`${embedded ? 'text-xl' : 'text-2xl'} font-bold tracking-tight flex items-center gap-2`}
        >
          <ShieldCheck className="w-5 h-5 text-indigo-500 shrink-0" />
          邀请码与成员管理
        </h2>
        <p className="text-xs text-neutral-500 mt-1">
          每个邀请码仅限使用一次，用于严格控制多用户注册权限与查看已加入成员。
        </p>
      </div>

      {/* KPI Summary Cards */}
      <div className="grid grid-cols-3 gap-3">
        <div className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-3.5 sm:p-4">
          <div className="text-[11px] sm:text-xs text-neutral-500">已注册成员</div>
          <div className="text-xl sm:text-2xl font-bold tracking-tight mt-1">{users.length}</div>
        </div>
        <div className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-3.5 sm:p-4">
          <div className="text-[11px] sm:text-xs text-neutral-500">可用邀请码</div>
          <div className="text-xl sm:text-2xl font-bold tracking-tight mt-1 text-emerald-600 dark:text-emerald-400">
            {unusedCount}
          </div>
        </div>
        <div className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-3.5 sm:p-4">
          <div className="text-[11px] sm:text-xs text-neutral-500">已使用</div>
          <div className="text-xl sm:text-2xl font-bold tracking-tight mt-1">{usedCount}</div>
        </div>
      </div>

      {error && (
        <div className="rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 px-4 py-2.5 text-sm text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {/* Generate Form */}
      <form
        onSubmit={handleGenerate}
        className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-4 sm:p-5 space-y-4"
      >
        <div className="text-sm font-semibold flex items-center gap-1.5">
          <Ticket className="w-4 h-4 text-indigo-500" />
          生成一次性注册邀请码
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
          <div>
            <label className="block text-xs text-neutral-500 mb-1">生成数量</label>
            <select
              value={count}
              onChange={(e) => setCount(Number(e.target.value))}
              className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-3 py-2 text-sm"
            >
              <option value={1}>1 个</option>
              <option value={3}>3 个</option>
              <option value={5}>5 个</option>
              <option value={10}>10 个</option>
            </select>
          </div>

          <div>
            <label className="block text-xs text-neutral-500 mb-1">有效期</label>
            <select
              value={expiresInDays}
              onChange={(e) => setExpiresInDays(e.target.value)}
              className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-3 py-2 text-sm"
            >
              <option value="1">1 天</option>
              <option value="7">7 天</option>
              <option value="30">30 天</option>
              <option value="">永久有效（直至使用）</option>
            </select>
          </div>

          <div className="sm:col-span-2">
            <label className="block text-xs text-neutral-500 mb-1">备注（可选，例如分配给谁）</label>
            <div className="flex gap-2">
              <input
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="例如：邀请研发同学"
                className="flex-1 min-w-0 rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-sm"
              />
              <button
                type="submit"
                disabled={creating}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 text-sm font-medium hover:opacity-90 disabled:opacity-50 shrink-0 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                生成
              </button>
            </div>
          </div>
        </div>
      </form>

      {/* Invite Codes List */}
      <section className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 overflow-hidden">
        <div className="px-4 sm:px-5 py-3.5 border-b border-neutral-200 dark:border-neutral-800 flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm font-semibold">邀请码列表 ({invites.length})</span>
          <div className="flex items-center gap-1">
            {(
              [
                ['all', '全部'],
                ['unused', `可用 (${unusedCount})`],
                ['used', '已使用'],
                ['inactive', '已失效'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setStatusFilter(key)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-medium cursor-pointer transition ${
                  statusFilter === key
                    ? 'bg-neutral-900 text-white dark:bg-white dark:text-neutral-900'
                    : 'text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {loading ? (
          <div className="py-12 text-center text-xs text-neutral-400">加载中...</div>
        ) : filteredInvites.length === 0 ? (
          <div className="py-12 text-center text-xs text-neutral-400">
            {invites.length === 0
              ? '尚未生成邀请码，点击上方「生成」按钮创建。'
              : '当前筛选条件下没有邀请码。'}
          </div>
        ) : (
          <div className="divide-y divide-neutral-100 dark:divide-neutral-800">
            {filteredInvites.map((inv) => {
              const st = STATUS_STYLE[inv.status];
              const registerLink = `${window.location.origin}/?invite=${encodeURIComponent(inv.code)}`;
              return (
                <div
                  key={inv.id}
                  className="px-4 sm:px-5 py-3.5 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <code className="font-mono text-sm font-semibold tracking-wider">
                        {inv.code}
                      </code>
                      <span className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${st.cls}`}>
                        {st.label}
                      </span>
                      {inv.note && (
                        <span className="text-xs text-neutral-500">· {inv.note}</span>
                      )}
                    </div>
                    <div className="text-[11px] text-neutral-400 mt-1 flex flex-wrap gap-x-3 gap-y-0.5">
                      <span>创建于 {new Date(inv.createdAt).toLocaleString('zh-CN')}</span>
                      {inv.expiresAt && (
                        <span>到期：{new Date(inv.expiresAt).toLocaleString('zh-CN')}</span>
                      )}
                      {inv.usedBy && (
                        <span className="text-neutral-600 dark:text-neutral-300">
                          使用者：{inv.usedByName ?? ''} ({inv.usedByEmail ?? inv.usedBy})
                        </span>
                      )}
                    </div>
                  </div>

                  {inv.status === 'unused' && (
                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => copyText(inv.code, `code-${inv.id}`)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 text-xs hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
                      >
                        {copiedKey === `code-${inv.id}` ? (
                          <Check className="w-3.5 h-3.5 text-emerald-500" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                        复制码
                      </button>
                      <button
                        type="button"
                        onClick={() => copyText(registerLink, `link-${inv.id}`)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 text-xs hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
                      >
                        {copiedKey === `link-${inv.id}` ? (
                          <Check className="w-3.5 h-3.5 text-emerald-500" />
                        ) : (
                          <Link2 className="w-3.5 h-3.5" />
                        )}
                        复制链接
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleRevoke(inv)}
                        title="作废邀请码"
                        className="p-1.5 rounded-lg text-neutral-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                      >
                        <Ban className="w-4 h-4" />
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Registered Users Management */}
      <section className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 overflow-hidden">
        <div className="px-4 sm:px-5 py-3.5 border-b border-neutral-200 dark:border-neutral-800 flex items-center justify-between gap-2 text-sm font-semibold">
          <span className="flex items-center gap-2">
            <Users className="w-4 h-4 text-neutral-500" />
            已注册成员管理 ({users.length})
          </span>
          <span className="text-[11px] font-normal text-neutral-400">
            支持重置密码、变更角色、禁用或删除成员
          </span>
        </div>

        {tempPasswordBanner && (
          <div className="mx-4 sm:mx-5 mt-3.5 rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/35 p-3.5 space-y-2">
            <div className="flex items-start justify-between gap-2">
              <div className="text-xs font-semibold text-emerald-800 dark:text-emerald-200">
                已为「{tempPasswordBanner.displayName}」重置密码（原有会话已全部注销，请立即复制发送给对方）：
              </div>
              <button
                type="button"
                onClick={() => setTempPasswordBanner(null)}
                className="p-0.5 rounded hover:bg-emerald-100 dark:hover:bg-emerald-900/50 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <code className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-neutral-950 border border-emerald-200 dark:border-emerald-800 font-mono text-sm font-bold tracking-wider">
                {tempPasswordBanner.password}
              </code>
              <button
                type="button"
                onClick={() => copyText(tempPasswordBanner.password, 'temp-pwd')}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-medium hover:bg-emerald-700 cursor-pointer"
              >
                {copiedKey === 'temp-pwd' ? (
                  <Check className="w-3.5 h-3.5" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                {copiedKey === 'temp-pwd' ? '已复制' : '复制临时密码'}
              </button>
            </div>
          </div>
        )}

        <div className="divide-y divide-neutral-100 dark:divide-neutral-800">
          {users.map((u) => {
            const isSelf = currentUserId === u.id;
            const isDisabled = Boolean(u.disabledAt);
            const busy = busyUserId === u.id;
            return (
              <div
                key={u.id}
                className="px-4 sm:px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-sm"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`font-medium truncate ${isDisabled ? 'line-through text-neutral-400' : ''}`}>
                      {u.displayName}
                    </span>
                    {isSelf && (
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-sky-100 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300">
                        当前账号
                      </span>
                    )}
                    <span
                      className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
                        u.role === 'admin'
                          ? 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300'
                          : 'bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-400'
                      }`}
                    >
                      {u.role === 'admin' ? '管理员' : '成员'}
                    </span>
                    {isDisabled && (
                      <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300">
                        已禁用
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-neutral-500 mt-0.5 truncate">
                    {u.email ?? '未绑定邮箱'} · 加入于 {new Date(u.createdAt).toLocaleDateString('zh-CN')}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 text-xs shrink-0">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleResetUserPassword(u)}
                    title="生成临时密码并注销该用户会话"
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 hover:bg-neutral-100 dark:hover:bg-neutral-800 disabled:opacity-40 cursor-pointer"
                  >
                    <KeyRound className="w-3.5 h-3.5" />
                    重置密码
                  </button>

                  {!isSelf && (
                    <>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleToggleUserRole(u)}
                        title={u.role === 'admin' ? '取消管理员权限' : '设为管理员'}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 hover:bg-neutral-100 dark:hover:bg-neutral-800 disabled:opacity-40 cursor-pointer"
                      >
                        <Shield className="w-3.5 h-3.5" />
                        {u.role === 'admin' ? '降为成员' : '设为管理员'}
                      </button>

                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleToggleUserDisabled(u)}
                        title={isDisabled ? '重新启用账号' : '禁用账号并立即踢出会话'}
                        className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border disabled:opacity-40 cursor-pointer ${
                          isDisabled
                            ? 'border-emerald-200 dark:border-emerald-900 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/30'
                            : 'border-amber-200 dark:border-amber-900 text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/30'
                        }`}
                      >
                        {isDisabled ? <UserCheck className="w-3.5 h-3.5" /> : <UserX className="w-3.5 h-3.5" />}
                        {isDisabled ? '启用' : '禁用'}
                      </button>

                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleDeleteUser(u)}
                        title="永久删除账号与工作区数据"
                        className="p-1.5 rounded-lg text-neutral-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-40 cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );

  if (embedded) {
    return content;
  }

  return (
    <div className="flex-1 min-w-0 h-full overflow-y-auto">
      <div className="max-w-4xl mx-auto px-4 sm:px-6 py-5 sm:py-8">{content}</div>
    </div>
  );
}
