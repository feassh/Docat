import type { AdminUserItem, InviteCodeItem } from '@docat/shared';
import { Ban, Check, Copy, Link2, Plus, ShieldCheck, Ticket, Users } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { api, ApiClientError } from '../lib/api';

interface AdminInvitesViewProps {
  embedded?: boolean;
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

export function AdminInvitesView({ embedded = false }: AdminInvitesViewProps) {
  const [invites, setInvites] = useState<InviteCodeItem[]>([]);
  const [users, setUsers] = useState<AdminUserItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<'all' | 'unused' | 'used' | 'inactive'>('all');
  const [count, setCount] = useState(1);
  const [note, setNote] = useState('');
  const [expiresInDays, setExpiresInDays] = useState<string>('7');
  const [creating, setCreating] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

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

      {/* Registered Users Summary */}
      <section className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 overflow-hidden">
        <div className="px-4 sm:px-5 py-3.5 border-b border-neutral-200 dark:border-neutral-800 flex items-center gap-2 text-sm font-semibold">
          <Users className="w-4 h-4 text-neutral-500" />
          已注册成员 ({users.length})
        </div>
        <div className="divide-y divide-neutral-100 dark:divide-neutral-800">
          {users.map((u) => (
            <div
              key={u.id}
              className="px-4 sm:px-5 py-3 flex flex-wrap items-center justify-between gap-2 text-sm"
            >
              <div className="min-w-0">
                <div className="font-medium truncate">{u.displayName}</div>
                <div className="text-xs text-neutral-500 truncate">{u.email}</div>
              </div>
              <div className="flex items-center gap-2.5 text-xs shrink-0">
                <span
                  className={`px-2 py-0.5 rounded-full font-medium ${
                    u.role === 'admin'
                      ? 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300'
                      : 'bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-400'
                  }`}
                >
                  {u.role === 'admin' ? '管理员' : '成员'}
                </span>
                <span className="text-neutral-400">
                  {new Date(u.createdAt).toLocaleDateString('zh-CN')}
                </span>
              </div>
            </div>
          ))}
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
