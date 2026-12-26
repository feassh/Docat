import type { AuthStatusResponse, UserProfile } from '@docat/shared';
import { ArrowLeft, Github, KeyRound, Loader2, Mail, ShieldCheck, Ticket } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, ApiClientError } from '../lib/api';

interface AuthScreenProps {
  onAuthenticated: (user: UserProfile) => void;
}

type Mode = 'login' | 'register' | 'forgot';

declare global {
  interface Window {
    turnstile?: {
      render: (
        container: HTMLElement,
        opts: { sitekey: string; callback: (token: string) => void; 'expired-callback'?: () => void },
      ) => string;
      reset: (widgetId?: string) => void;
      remove: (widgetId: string) => void;
    };
  }
}

const AUTH_ERROR_MESSAGES: Record<string, string> = {
  github_not_bound:
    '该 GitHub 账号尚未绑定任何 Docat 账号。请先使用邮箱密码（或邀请码注册）登录后，在「设置 → 账号与偏好」中绑定 GitHub。',
  github_already_bound: '该 GitHub 账号已被其他用户绑定，无法重复绑定。',
  oauth_state_invalid: 'GitHub 授权状态已过期或校验失败，请重试。',
  github_exchange_failed: 'GitHub 授权交换失败，请检查 OAuth 配置或稍后重试。',
  github_profile_failed: '获取 GitHub 用户信息失败，请稍后重试。',
  bind_session_mismatch: '登录会话已失效，请重新登录后再绑定 GitHub。',
  account_disabled: '该账号已被管理员禁用，请联系站点管理员。',
};

export function AuthScreen({ onAuthenticated }: AuthScreenProps) {
  const [status, setStatus] = useState<AuthStatusResponse | null>(null);
  const [mode, setMode] = useState<Mode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [inviteCode, setInviteCode] = useState('');

  // Forgot / Reset Password State
  const [resetStep, setResetStep] = useState<'request' | 'confirm'>('request');
  const [resetCode, setResetCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');

  // Optional Turnstile Widget
  const [turnstileToken, setTurnstileToken] = useState('');
  const turnstileRef = useRef<HTMLDivElement | null>(null);
  const turnstileWidgetIdRef = useRef<string | null>(null);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai';

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const inviteParam = params.get('invite');
    const authErr = params.get('authError');

    if (inviteParam) {
      setInviteCode(inviteParam.trim().toUpperCase());
      setMode('register');
    }
    if (authErr) {
      setError(AUTH_ERROR_MESSAGES[authErr] ?? '授权登录失败，请重试');
      params.delete('authError');
      const nextUrl = `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ''}`;
      window.history.replaceState({}, '', nextUrl);
    }

    api
      .authStatus()
      .then((res) => {
        setStatus(res);
        if (!res.initialized) {
          setMode('register');
        }
      })
      .catch(() => {
        setStatus({
          initialized: true,
          githubEnabled: false,
          emailResetEnabled: false,
          turnstileSiteKey: null,
        });
      });
  }, []);

  // Load & mount Cloudflare Turnstile widget only when server configured TURNSTILE_SITE_KEY
  useEffect(() => {
    const siteKey = status?.turnstileSiteKey;
    if (!siteKey || !turnstileRef.current) return;

    let cancelled = false;
    const mount = () => {
      if (cancelled || !turnstileRef.current || !window.turnstile) return;
      if (turnstileWidgetIdRef.current) {
        try {
          window.turnstile.remove(turnstileWidgetIdRef.current);
        } catch {
          // ignore
        }
        turnstileWidgetIdRef.current = null;
      }
      setTurnstileToken('');
      turnstileWidgetIdRef.current = window.turnstile.render(turnstileRef.current, {
        sitekey: siteKey,
        callback: (token) => setTurnstileToken(token),
        'expired-callback': () => setTurnstileToken(''),
      });
    };

    if (window.turnstile) {
      mount();
    } else {
      const existingScript = document.querySelector<HTMLScriptElement>(
        'script[src*="challenges.cloudflare.com/turnstile"]',
      );
      if (existingScript) {
        existingScript.addEventListener('load', mount, { once: true });
      } else {
        const script = document.createElement('script');
        script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
        script.async = true;
        script.defer = true;
        script.onload = mount;
        document.head.appendChild(script);
      }
    }

    return () => {
      cancelled = true;
      if (turnstileWidgetIdRef.current && window.turnstile) {
        try {
          window.turnstile.remove(turnstileWidgetIdRef.current);
        } catch {
          // ignore
        }
        turnstileWidgetIdRef.current = null;
      }
    };
  }, [status?.turnstileSiteKey, mode, resetStep]);

  function resetTurnstile() {
    setTurnstileToken('');
    if (turnstileWidgetIdRef.current && window.turnstile) {
      try {
        window.turnstile.reset(turnstileWidgetIdRef.current);
      } catch {
        // ignore
      }
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);

    if (status && !status.initialized && password !== confirmPassword) {
      setError('两次输入的密码不一致');
      return;
    }

    if (mode === 'forgot' && resetStep === 'confirm' && newPassword !== confirmNewPassword) {
      setError('两次输入的新密码不一致');
      return;
    }

    setLoading(true);
    try {
      const tokenOpt = turnstileToken ? { turnstileToken } : {};

      if (status && !status.initialized) {
        const res = await api.register({
          email,
          password,
          displayName: displayName.trim() || undefined,
          timezone: tz,
          ...tokenOpt,
        });
        onAuthenticated(res.user);
      } else if (mode === 'login') {
        const res = await api.login({ email, password, ...tokenOpt });
        onAuthenticated(res.user);
      } else if (mode === 'register') {
        const res = await api.register({
          email,
          password,
          displayName: displayName.trim() || undefined,
          timezone: tz,
          inviteCode: inviteCode.trim().toUpperCase(),
          ...tokenOpt,
        });
        onAuthenticated(res.user);
      } else if (mode === 'forgot') {
        if (resetStep === 'request') {
          const res = await api.forgotPassword({ email, ...tokenOpt });
          setNotice(res.message);
          setResetStep('confirm');
          resetTurnstile();
        } else {
          await api.resetPassword({
            email,
            code: resetCode.trim(),
            newPassword,
            ...tokenOpt,
          });
          setMode('login');
          setResetStep('request');
          setResetCode('');
          setNewPassword('');
          setConfirmNewPassword('');
          setPassword('');
          setNotice('密码已重置成功，请使用新密码登录。');
          resetTurnstile();
        }
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '操作失败，请检查网络连接');
      resetTurnstile();
    } finally {
      setLoading(false);
    }
  }

  if (!status) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-neutral-50 dark:bg-neutral-950 text-neutral-400 gap-2">
        <Loader2 className="w-5 h-5 animate-spin" />
        <span className="text-sm">正在检查系统初始化状态...</span>
      </div>
    );
  }

  const isSetup = !status.initialized;

  return (
    <div className="min-h-dvh flex items-center justify-center bg-neutral-50 dark:bg-neutral-950 px-4 py-6">
      <div className="w-full max-w-md bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-2xl shadow-sm p-5 sm:p-8">
        <div className="flex items-center gap-3 mb-2">
          <div className="w-10 h-10 rounded-xl bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 flex items-center justify-center text-xl">
            🐱
          </div>
          <div>
            <h1 className="text-xl font-bold tracking-tight">Docat</h1>
            <p className="text-xs text-neutral-500 dark:text-neutral-400">
              Cloudflare 全栈知识库 · 多渠道日程提醒 · 公开文档发布
            </p>
          </div>
        </div>

        {/* Dedicated First-Time Admin Initialization Banner */}
        {isSetup ? (
          <div className="my-5 rounded-xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-900 p-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-indigo-800 dark:text-indigo-200">
              <ShieldCheck className="w-4 h-4 shrink-0" />
              初始化管理员账号
            </div>
            <p className="text-xs text-indigo-700/80 dark:text-indigo-300/80 mt-1 leading-relaxed">
              检测到当前为全新站点，首个注册的账号将自动成为系统管理员（无需邀请码）。完成初始化后，新用户必须凭管理员生成的一次性邀请码方可注册。
            </p>
          </div>
        ) : mode === 'forgot' ? (
          <div className="my-5 flex items-center justify-between">
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setResetStep('request');
                setError(null);
                setNotice(null);
              }}
              className="inline-flex items-center gap-1 text-xs font-medium text-neutral-500 hover:text-neutral-900 dark:hover:text-white cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              返回登录
            </button>
            <span className="text-xs font-semibold text-neutral-700 dark:text-neutral-200">
              重置登录密码
            </span>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-1 bg-neutral-100 dark:bg-neutral-800/80 p-1 rounded-xl my-6 text-xs font-medium">
            {(
              [
                ['login', '邮箱密码登录'],
                ['register', '邀请码注册'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setMode(id);
                  setError(null);
                  setNotice(null);
                }}
                className={`py-2 rounded-lg transition cursor-pointer ${
                  mode === id
                    ? 'bg-white dark:bg-neutral-900 text-neutral-900 dark:text-white shadow-xs'
                    : 'text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        {notice && (
          <div className="mb-4 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 px-3.5 py-2.5 text-xs leading-relaxed text-emerald-700 dark:text-emerald-300">
            {notice}
          </div>
        )}

        {error && (
          <div className="mb-4 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 px-3.5 py-2.5 text-xs leading-relaxed text-red-700 dark:text-red-300">
            {error}
          </div>
        )}

        {!isSetup && mode === 'forgot' && !status.emailResetEnabled ? (
          <div className="rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 p-4 space-y-2 text-xs text-amber-800 dark:text-amber-200">
            <div className="font-semibold">当前站点未启用自助邮件找回</div>
            <p className="leading-relaxed opacity-90">
              服务端尚未配置 <code>RESEND_API_KEY</code>，因此无法发送密码重置邮件。请联系站点管理员在「设置 → 邀请码与成员管理」中为你生成临时重置密码。
            </p>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            {!isSetup && mode === 'register' && (
              <div>
                <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                  注册邀请码 * <span className="text-neutral-400">（一次性有效）</span>
                </label>
                <div className="relative">
                  <Ticket className="w-4 h-4 text-neutral-400 absolute left-3 top-2.5" />
                  <input
                    type="text"
                    required
                    value={inviteCode}
                    onChange={(e) => setInviteCode(e.target.value.toUpperCase())}
                    placeholder="DOCAT-XXXX-XXXX"
                    className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent pl-9 pr-3.5 py-2 text-sm font-mono uppercase tracking-wider focus:outline-none focus:ring-2 focus:ring-neutral-900 dark:focus:ring-white"
                  />
                </div>
              </div>
            )}

            {(isSetup || mode === 'register') && (
              <div>
                <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                  {isSetup ? '管理员昵称（可选）' : '昵称（可选）'}
                </label>
                <input
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder={isSetup ? '例如：Admin' : '例如：林深'}
                  className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent px-3.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-neutral-900 dark:focus:ring-white"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                邮箱地址 *
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-neutral-400 absolute left-3 top-2.5" />
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent pl-9 pr-3.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-neutral-900 dark:focus:ring-white"
                />
              </div>
            </div>

            {mode === 'forgot' && resetStep === 'confirm' && (
              <>
                <div>
                  <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                    6 位邮箱验证码 *
                  </label>
                  <input
                    type="text"
                    required
                    minLength={6}
                    maxLength={16}
                    value={resetCode}
                    onChange={(e) => setResetCode(e.target.value)}
                    placeholder="123456"
                    className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent px-3.5 py-2 text-sm font-mono tracking-widest focus:outline-none focus:ring-2 focus:ring-neutral-900 dark:focus:ring-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                    新密码 * <span className="text-neutral-400">（至少 8 位）</span>
                  </label>
                  <div className="relative">
                    <KeyRound className="w-4 h-4 text-neutral-400 absolute left-3 top-2.5" />
                    <input
                      type="password"
                      required
                      minLength={8}
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      placeholder="输入新密码"
                      className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent pl-9 pr-3.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-neutral-900 dark:focus:ring-white"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                    确认新密码 *
                  </label>
                  <div className="relative">
                    <KeyRound className="w-4 h-4 text-neutral-400 absolute left-3 top-2.5" />
                    <input
                      type="password"
                      required
                      minLength={8}
                      value={confirmNewPassword}
                      onChange={(e) => setConfirmNewPassword(e.target.value)}
                      placeholder="再次输入新密码"
                      className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent pl-9 pr-3.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-neutral-900 dark:focus:ring-white"
                    />
                  </div>
                </div>
              </>
            )}

            {mode !== 'forgot' && (
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400">
                    密码 *{' '}
                    {(isSetup || mode === 'register') && (
                      <span className="text-neutral-400">（至少 8 位）</span>
                    )}
                  </label>
                  {!isSetup && mode === 'login' && (
                    <button
                      type="button"
                      onClick={() => {
                        setMode('forgot');
                        setResetStep('request');
                        setError(null);
                        setNotice(null);
                      }}
                      className="text-xs text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                    >
                      忘记密码？
                    </button>
                  )}
                </div>
                <div className="relative">
                  <KeyRound className="w-4 h-4 text-neutral-400 absolute left-3 top-2.5" />
                  <input
                    type="password"
                    required
                    minLength={isSetup || mode === 'register' ? 8 : 1}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent pl-9 pr-3.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-neutral-900 dark:focus:ring-white"
                  />
                </div>
              </div>
            )}

            {isSetup && (
              <div>
                <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                  确认密码 *
                </label>
                <div className="relative">
                  <KeyRound className="w-4 h-4 text-neutral-400 absolute left-3 top-2.5" />
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="再次输入管理员密码"
                    className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent pl-9 pr-3.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-neutral-900 dark:focus:ring-white"
                  />
                </div>
              </div>
            )}

            {status.turnstileSiteKey && <div ref={turnstileRef} className="pt-1" />}

            <button
              type="submit"
              disabled={loading || (Boolean(status.turnstileSiteKey) && !turnstileToken)}
              className="w-full py-2.5 rounded-lg bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 font-medium text-sm hover:opacity-90 disabled:opacity-50 transition cursor-pointer"
            >
              {loading
                ? '处理中...'
                : isSetup
                  ? '创建管理员账号并初始化'
                  : mode === 'login'
                    ? '登录工作区'
                    : mode === 'register'
                      ? '使用邀请码注册'
                      : resetStep === 'request'
                        ? '发送 6 位重置验证码'
                        : '确认重置密码'}
            </button>
          </form>
        )}

        {/* GitHub Quick Login (only on initialized Login screen for bound accounts) */}
        {!isSetup && mode === 'login' && (
          <>
            <div className="my-5 flex items-center gap-3 text-xs text-neutral-400">
              <div className="h-px flex-1 bg-neutral-200 dark:bg-neutral-800" />
              <span>已绑定 GitHub 账号可快捷登录</span>
              <div className="h-px flex-1 bg-neutral-200 dark:bg-neutral-800" />
            </div>

            {status.githubEnabled ? (
              <a
                href={api.githubLoginUrl()}
                className="w-full py-2.5 rounded-lg border border-neutral-300 dark:border-neutral-700 text-sm font-medium flex items-center justify-center gap-2 hover:bg-neutral-50 dark:hover:bg-neutral-800 transition"
              >
                <Github className="w-4 h-4" />
                使用 GitHub 账号快捷登录
              </a>
            ) : (
              <div className="text-center text-xs text-neutral-400 py-1.5">
                GitHub 快捷登录需在服务端配置 <code>GITHUB_CLIENT_ID / SECRET</code>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
