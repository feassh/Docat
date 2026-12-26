import type { ChannelSummary, ChannelType, GlobalDeliveryLogItem } from '@docat/shared';
import {
  Activity,
  AlertCircle,
  BellRing,
  CheckCircle2,
  MoonStar,
  Pencil,
  Plus,
  RefreshCw,
  RotateCw,
  Send,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, ApiClientError } from '../lib/api';

interface ChannelsViewProps {
  channels: ChannelSummary[];
  onChanged: () => void;
  embedded?: boolean;
  quietHoursSummary?: string | null;
  onJumpToQuietHours?: () => void;
}

const CHANNEL_META: Record<ChannelType, { label: string; badge: string; desc: string }> = {
  feishu: { label: '飞书机器人', badge: '飞书', desc: '飞书群自定义机器人 Webhook，支持卡片消息与签名校验' },
  dingtalk: { label: '钉钉机器人', badge: '钉钉', desc: '钉钉群自定义机器人 Webhook，支持 Markdown 与 HMAC-SHA256 加签' },
  wecom: { label: '企业微信机器人', badge: '企微', desc: '企业微信群机器人 Webhook，原生 Markdown 格式推送' },
  telegram: { label: 'Telegram Bot', badge: 'TG', desc: '通过 Bot Token + Chat ID 推送并附带直达文档按钮' },
  discord: { label: 'Discord Webhook', badge: 'Discord', desc: 'Discord 频道 Webhook，支持优先级颜色 Embed 卡片' },
  slack: { label: 'Slack Webhook', badge: 'Slack', desc: 'Slack Incoming Webhook，Block Kit 富文本卡片与跳转按钮' },
  bark: { label: 'Bark (iOS)', badge: 'Bark', desc: 'iOS 极速轻量推送，支持自定义分组与高优先穿透' },
  email: { label: 'Email 邮件', badge: 'Email', desc: '通过 Resend 发送精美提醒邮件（可复用服务端 Key）' },
  web_push: { label: 'Web Push', badge: 'WebPush', desc: '标准浏览器 Web Push (RFC 8292 VAPID + aes128gcm 加密)' },
  webhook: { label: '自定义 Webhook', badge: 'Hook', desc: '支持自定义 Header、JSON 模板与 HMAC-SHA256 签名' },
};

function base64UrlToUint8Array(base64Url: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64Url.length % 4)) % 4);
  const base64 = (base64Url + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const buffer = new ArrayBuffer(raw.length);
  const out = new Uint8Array(buffer);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function arrayBufferToBase64Url(buf: ArrayBuffer | null): string {
  if (!buf) return '';
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function ChannelsView({
  channels,
  onChanged,
  embedded = false,
  quietHoursSummary,
  onJumpToQuietHours,
}: ChannelsViewProps) {
  const [subTab, setSubTab] = useState<'channels' | 'deliveries'>('channels');

  // Create / Edit Modal
  const [modalOpen, setModalOpen] = useState(false);
  const [editingChannel, setEditingChannel] = useState<ChannelSummary | null>(null);
  const [type, setType] = useState<ChannelType>('feishu');
  const [name, setName] = useState('');
  const [isDefault, setIsDefault] = useState(true);

  // Per-type config fields
  const [webhookUrl, setWebhookUrl] = useState('');
  const [secret, setSecret] = useState('');
  const [discordUsername, setDiscordUsername] = useState('Docat 提醒助手');
  const [tgToken, setTgToken] = useState('');
  const [tgChatId, setTgChatId] = useState('');
  const [barkServer, setBarkServer] = useState('https://api.day.app');
  const [barkKey, setBarkKey] = useState('');
  const [barkGroup, setBarkGroup] = useState('Docat');
  const [emailTo, setEmailTo] = useState('');
  const [emailApiKey, setEmailApiKey] = useState('');
  const [wpEndpoint, setWpEndpoint] = useState('');
  const [wpP256dh, setWpP256dh] = useState('');
  const [wpAuth, setWpAuth] = useState('');
  const [wpVapidPub, setWpVapidPub] = useState('');
  const [wpVapidPriv, setWpVapidPriv] = useState('');
  const [hookTemplate, setHookTemplate] = useState('');

  // Web Push VAPID helper
  const [vapidInfo, setVapidInfo] = useState<{ configured: boolean; publicKey: string | null } | null>(null);
  const [subscribingPush, setSubscribingPush] = useState(false);

  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testBanner, setTestBanner] = useState<{ ok: boolean; msg: string } | null>(null);

  // Global Delivery Logs state
  const [deliveryStatusFilter, setDeliveryStatusFilter] = useState<'all' | 'failed' | 'sent' | 'queued' | 'deferred'>('all');
  const [deliveries, setDeliveries] = useState<GlobalDeliveryLogItem[]>([]);
  const [deliveriesLoading, setDeliveriesLoading] = useState(false);
  const [retryingId, setRetryingId] = useState<string | null>(null);

  const loadDeliveries = useCallback(async () => {
    setDeliveriesLoading(true);
    try {
      const res = await api.getGlobalDeliveries({ status: deliveryStatusFilter, limit: 60 });
      setDeliveries(res.items);
    } catch {
      // non-blocking
    } finally {
      setDeliveriesLoading(false);
    }
  }, [deliveryStatusFilter]);

  useEffect(() => {
    if (subTab === 'deliveries') {
      void loadDeliveries();
    }
  }, [subTab, loadDeliveries]);

  useEffect(() => {
    if (modalOpen && type === 'web_push' && !vapidInfo) {
      api
        .getWebPushVapidKey()
        .then((res) => setVapidInfo({ configured: res.configured, publicKey: res.publicKey }))
        .catch(() => setVapidInfo({ configured: false, publicKey: null }));
    }
  }, [modalOpen, type, vapidInfo]);

  function resetFields() {
    setWebhookUrl('');
    setSecret('');
    setDiscordUsername('Docat 提醒助手');
    setTgToken('');
    setTgChatId('');
    setBarkServer('https://api.day.app');
    setBarkKey('');
    setBarkGroup('Docat');
    setEmailTo('');
    setEmailApiKey('');
    setWpEndpoint('');
    setWpP256dh('');
    setWpAuth('');
    setWpVapidPub('');
    setWpVapidPriv('');
    setHookTemplate('');
    setFormError(null);
  }

  function openNew() {
    setEditingChannel(null);
    setType('feishu');
    setName('');
    setIsDefault(true);
    resetFields();
    setModalOpen(true);
  }

  function openEdit(ch: ChannelSummary) {
    setEditingChannel(ch);
    setType(ch.type);
    setName(ch.name);
    setIsDefault(ch.isDefault);
    resetFields();

    const mc = ch.maskedConfig ?? {};
    if (ch.type === 'discord' && typeof mc.username === 'string') {
      setDiscordUsername(mc.username);
    }
    if (ch.type === 'telegram' && typeof mc.chatId === 'string') {
      setTgChatId(mc.chatId);
    }
    if (ch.type === 'bark') {
      if (typeof mc.serverUrl === 'string') setBarkServer(mc.serverUrl);
      if (typeof mc.group === 'string') setBarkGroup(mc.group);
    }
    if (ch.type === 'email' && typeof mc.to === 'string') {
      setEmailTo(mc.to);
    }
    if (ch.type === 'webhook' && typeof mc.bodyTemplate === 'string') {
      setHookTemplate(mc.bodyTemplate);
    }
    setModalOpen(true);
  }

  async function handleOneClickWebPushSubscribe() {
    setSubscribingPush(true);
    setFormError(null);
    try {
      if (typeof window === 'undefined' || !('serviceWorker' in navigator) || !('PushManager' in window)) {
        throw new Error('当前浏览器不支持 Service Worker / Web Push API');
      }
      const keyRes = await api.getWebPushVapidKey();
      const pubKey = wpVapidPub.trim() || keyRes.publicKey;
      if (!pubKey) {
        throw new Error('服务端尚未配置 VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY，或请先在下方填写自定义 VAPID 公钥');
      }
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        throw new Error('未获得浏览器通知权限，请在浏览器地址栏允许通知后重试');
      }
      const reg = await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: base64UrlToUint8Array(pubKey),
        });
      }
      const p256dh = arrayBufferToBase64Url(sub.getKey('p256dh'));
      const auth = arrayBufferToBase64Url(sub.getKey('auth'));
      if (!sub.endpoint || !p256dh || !auth) {
        throw new Error('无法从浏览器获取完整的推送订阅密钥');
      }
      setWpEndpoint(sub.endpoint);
      setWpP256dh(p256dh);
      setWpAuth(auth);
      if (!name.trim()) {
        setName('当前浏览器推送');
      }
      setTestBanner({ ok: true, msg: '已成功获取当前浏览器 Web Push 订阅凭据，点击保存渠道即可生效！' });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : '浏览器订阅失败');
    } finally {
      setSubscribingPush(false);
    }
  }

  function buildConfig(isEdit: boolean): Record<string, unknown> {
    const pick = (val: string) => (val.trim() ? val.trim() : undefined);
    switch (type) {
      case 'feishu':
      case 'dingtalk': {
        const cfg: Record<string, unknown> = {};
        if (pick(webhookUrl)) cfg.webhookUrl = webhookUrl.trim();
        if (pick(secret)) cfg.secret = secret.trim();
        return cfg;
      }
      case 'wecom':
      case 'slack': {
        const cfg: Record<string, unknown> = {};
        if (pick(webhookUrl)) cfg.webhookUrl = webhookUrl.trim();
        return cfg;
      }
      case 'discord': {
        const cfg: Record<string, unknown> = {};
        if (pick(webhookUrl)) cfg.webhookUrl = webhookUrl.trim();
        if (pick(discordUsername)) cfg.username = discordUsername.trim();
        return cfg;
      }
      case 'telegram': {
        const cfg: Record<string, unknown> = {};
        if (pick(tgToken)) cfg.botToken = tgToken.trim();
        if (pick(tgChatId)) cfg.chatId = tgChatId.trim();
        return cfg;
      }
      case 'bark': {
        const cfg: Record<string, unknown> = {
          serverUrl: barkServer.trim() || 'https://api.day.app',
          group: barkGroup.trim() || 'Docat',
        };
        if (pick(barkKey)) cfg.deviceKey = barkKey.trim();
        return cfg;
      }
      case 'email': {
        const cfg: Record<string, unknown> = {};
        if (pick(emailTo)) cfg.to = emailTo.trim();
        if (pick(emailApiKey)) cfg.resendApiKey = emailApiKey.trim();
        return cfg;
      }
      case 'web_push': {
        const cfg: Record<string, unknown> = {};
        if (pick(wpEndpoint)) cfg.endpoint = wpEndpoint.trim();
        if (pick(wpP256dh)) cfg.p256dh = wpP256dh.trim();
        if (pick(wpAuth)) cfg.auth = wpAuth.trim();
        if (pick(wpVapidPub)) cfg.vapidPublicKey = wpVapidPub.trim();
        if (pick(wpVapidPriv)) cfg.vapidPrivateKey = wpVapidPriv.trim();
        return cfg;
      }
      case 'webhook': {
        const cfg: Record<string, unknown> = isEdit ? {} : { method: 'POST' };
        if (pick(webhookUrl)) cfg.url = webhookUrl.trim();
        if (pick(secret)) cfg.secret = secret.trim();
        if (pick(hookTemplate)) cfg.bodyTemplate = hookTemplate.trim();
        return cfg;
      }
    }
  }

  async function handleSaveChannel(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setFormError(null);
    try {
      if (editingChannel) {
        const partialCfg = buildConfig(true);
        await api.updateChannel(editingChannel.id, {
          name: name.trim() || editingChannel.name,
          isDefault,
          ...(Object.keys(partialCfg).length > 0 ? { config: partialCfg } : {}),
        });
        setTestBanner({ ok: true, msg: `已更新推送渠道「${name.trim() || editingChannel.name}」` });
      } else {
        await api.createChannel({
          type,
          name: name.trim() || CHANNEL_META[type].label,
          config: buildConfig(false),
          isDefault,
          isEnabled: true,
        });
      }
      setModalOpen(false);
      onChanged();
    } catch (err) {
      setFormError(err instanceof ApiClientError ? err.message : '保存渠道失败');
    } finally {
      setSaving(false);
    }
  }

  async function handleTest(ch: ChannelSummary) {
    setTestingId(ch.id);
    setTestBanner(null);
    try {
      const res = await api.testChannel(ch.id);
      setTestBanner({
        ok: res.sent,
        msg: res.sent
          ? `「${ch.name}」测试消息发送成功！`
          : `「${ch.name}」发送失败：${res.errorMessage ?? '未知错误'}`,
      });
      onChanged();
    } catch (err) {
      setTestBanner({
        ok: false,
        msg: err instanceof ApiClientError ? err.message : '测试请求失败',
      });
    } finally {
      setTestingId(null);
    }
  }

  async function handleRetryDelivery(log: GlobalDeliveryLogItem) {
    setRetryingId(log.id);
    setTestBanner(null);
    try {
      await api.retryDelivery(log.source, log.id);
      setTestBanner({ ok: true, msg: `已将「${log.targetTitle}」重新投递到推送队列` });
      await loadDeliveries();
    } catch (err) {
      setTestBanner({
        ok: false,
        msg: err instanceof ApiClientError ? err.message : '重发失败',
      });
    } finally {
      setRetryingId(null);
    }
  }

  async function handleToggle(ch: ChannelSummary, field: 'isEnabled' | 'isDefault') {
    await api.updateChannel(ch.id, { [field]: !ch[field] });
    onChanged();
  }

  async function handleDelete(ch: ChannelSummary) {
    if (!confirm(`确认删除推送渠道「${ch.name}」？`)) return;
    await api.deleteChannel(ch.id);
    onChanged();
  }

  const webhookPlaceholder: Partial<Record<ChannelType, string>> = {
    feishu: 'https://open.feishu.cn/open-apis/bot/v2/hook/...',
    dingtalk: 'https://oapi.dingtalk.com/robot/send?access_token=...',
    wecom: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...',
    discord: 'https://discord.com/api/webhooks/...',
    slack: 'https://hooks.slack.com/services/...',
    webhook: 'https://example.com/hooks/docat',
  };

  const enabledCount = channels.filter((c) => c.isEnabled).length;
  const defaultCount = channels.filter((c) => c.isDefault).length;
  const errorCount = channels.filter((c) => Boolean(c.lastError)).length;
  const isEditing = Boolean(editingChannel);

  const content = (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2
            className={`${embedded ? 'text-xl' : 'text-2xl'} font-bold tracking-tight flex items-center gap-2`}
          >
            <Send className="w-5 h-5 text-emerald-500 shrink-0" />
            推送渠道与投递监控
          </h2>
          <p className="text-xs text-neutral-500 mt-1">
            支持 10 大推送平台（含浏览器一键 Web Push）· 连续失败 5 次自动熔断暂停
          </p>
        </div>
        <button
          type="button"
          onClick={openNew}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 text-xs sm:text-sm font-medium hover:opacity-90 shrink-0 cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          添加推送渠道
        </button>
      </div>

      {/* Sub-tab Switcher: Channels vs Global Delivery Monitor */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-200 dark:border-neutral-800 pb-3">
        <div className="inline-flex rounded-xl bg-neutral-100 dark:bg-neutral-900 p-1 gap-1">
          <button
            type="button"
            onClick={() => setSubTab('channels')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition ${
              subTab === 'channels'
                ? 'bg-white dark:bg-neutral-800 text-neutral-900 dark:text-white shadow-xs'
                : 'text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-200'
            }`}
          >
            <Send className="w-3.5 h-3.5" />
            渠道配置 ({channels.length})
            {errorCount > 0 && (
              <span className="px-1.5 py-0.5 rounded-full bg-red-500 text-white text-[10px] leading-none">
                {errorCount}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setSubTab('deliveries')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition ${
              subTab === 'deliveries'
                ? 'bg-white dark:bg-neutral-800 text-neutral-900 dark:text-white shadow-xs'
                : 'text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-200'
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            全局投递日志
          </button>
        </div>

        {subTab === 'deliveries' && (
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ['all', '全部'],
                ['failed', '失败'],
                ['sent', '已送达'],
                ['queued', '队列中'],
                ['deferred', '免打扰顺延'],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setDeliveryStatusFilter(k)}
                className={`px-2.5 py-1 rounded-lg text-xs font-medium cursor-pointer ${
                  deliveryStatusFilter === k
                    ? 'bg-neutral-900 text-white dark:bg-white dark:text-neutral-900'
                    : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300'
                }`}
              >
                {label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => void loadDeliveries()}
              className="p-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
              title="刷新日志"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${deliveriesLoading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        )}
      </div>

      {testBanner && (
        <div
          className={`rounded-xl border px-4 py-3 text-sm flex items-center gap-2 ${
            testBanner.ok
              ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900 text-emerald-800 dark:text-emerald-200'
              : 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900 text-red-700 dark:text-red-300'
          }`}
        >
          {testBanner.ok ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
          <span>{testBanner.msg}</span>
        </div>
      )}

      {subTab === 'channels' ? (
        <>
          {/* Security & Status Strip */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-neutral-200/80 dark:border-neutral-800 bg-neutral-50/80 dark:bg-neutral-900/50 px-3.5 py-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-neutral-600 dark:text-neutral-300">
              <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
                <ShieldCheck className="w-3.5 h-3.5" />
                AES-256-GCM 静态加密 · SSRF 防护
              </span>
              <span className="text-neutral-300 dark:text-neutral-700">|</span>
              <span>
                已启用 <strong>{enabledCount}</strong> / {channels.length} 个渠道（默认勾选 {defaultCount} 个）
              </span>
            </div>
            {quietHoursSummary && (
              <div className="flex items-center gap-2 text-neutral-500">
                <span className="inline-flex items-center gap-1">
                  <MoonStar className="w-3.5 h-3.5 text-indigo-500" />
                  {quietHoursSummary}
                </span>
                {onJumpToQuietHours && (
                  <button
                    type="button"
                    onClick={onJumpToQuietHours}
                    className="text-indigo-600 dark:text-indigo-400 hover:underline font-medium cursor-pointer"
                  >
                    调整
                  </button>
                )}
              </div>
            )}
          </div>

          {channels.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-neutral-300 dark:border-neutral-800 bg-white dark:bg-neutral-900/50 py-14 px-4 text-center">
              <div className="w-11 h-11 rounded-2xl bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400 flex items-center justify-center mx-auto mb-3">
                <Send className="w-5 h-5" />
              </div>
              <div className="text-sm font-semibold text-neutral-700 dark:text-neutral-200">
                还没有配置推送渠道
              </div>
              <p className="text-xs text-neutral-400 mt-1.5 max-w-md mx-auto">
                配置后可用于日程提醒与订阅续费通知，支持飞书、钉钉、企业微信、Telegram、Discord、Slack、Bark、Email、Web Push 及自定义 Webhook。
              </p>
              <button
                type="button"
                onClick={openNew}
                className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 text-xs font-medium hover:opacity-90 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                添加第一个推送渠道
              </button>
            </div>
          ) : (
            <div className={`grid grid-cols-1 ${embedded ? 'xl:grid-cols-2' : 'md:grid-cols-2'} gap-4`}>
              {channels.map((ch) => (
                <div
                  key={ch.id}
                  className={`rounded-2xl border bg-white dark:bg-neutral-900 p-4 flex flex-col justify-between gap-3 transition ${
                    ch.lastError
                      ? 'border-red-300 dark:border-red-900/80'
                      : ch.isEnabled
                        ? 'border-neutral-200 dark:border-neutral-800'
                        : 'border-neutral-200/60 dark:border-neutral-800/60 opacity-75'
                  }`}
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-neutral-100 dark:bg-neutral-800">
                            {CHANNEL_META[ch.type]?.badge ?? ch.type}
                          </span>
                          <h3 className="font-semibold text-sm truncate">{ch.name}</h3>
                        </div>
                        <div className="mt-2 space-y-1 text-xs text-neutral-500 font-mono break-all">
                          {Object.entries(ch.maskedConfig).map(([k, v]) =>
                            v !== undefined && v !== '' ? (
                              <div key={k}>
                                <span className="text-neutral-400">{k}: </span>
                                <span>{String(v)}</span>
                              </div>
                            ) : null,
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => openEdit(ch)}
                          title="编辑渠道配置"
                          className="p-1.5 rounded-lg text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDelete(ch)}
                          title="删除渠道"
                          className="p-1.5 rounded-lg text-neutral-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    {ch.lastError && (
                      <div className="mt-2.5 rounded-lg bg-red-50 dark:bg-red-950/30 px-2.5 py-1.5 text-[11px] text-red-600 dark:text-red-300 break-all">
                        最近错误：{ch.lastError}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-neutral-100 dark:border-neutral-800 text-xs">
                    <div className="flex items-center gap-3">
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={ch.isEnabled}
                          onChange={() => void handleToggle(ch, 'isEnabled')}
                        />
                        启用
                      </label>
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={ch.isDefault}
                          onChange={() => void handleToggle(ch, 'isDefault')}
                        />
                        默认勾选
                      </label>
                    </div>
                    <button
                      type="button"
                      disabled={testingId === ch.id}
                      onClick={() => void handleTest(ch)}
                      className="px-3 py-1 rounded-lg border border-neutral-200 dark:border-neutral-700 hover:bg-neutral-100 dark:hover:bg-neutral-800 font-medium disabled:opacity-50 cursor-pointer"
                    >
                      {testingId === ch.id ? '发送中...' : '发送测试消息'}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      ) : (
        /* GLOBAL DELIVERY LOGS MONITOR */
        <div className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 overflow-hidden">
          {deliveriesLoading ? (
            <div className="py-12 text-center text-xs text-neutral-400">加载全局投递记录...</div>
          ) : deliveries.length === 0 ? (
            <div className="py-12 text-center text-xs text-neutral-400">
              当前筛选条件下暂无推送投递记录
            </div>
          ) : (
            <div className="divide-y divide-neutral-100 dark:divide-neutral-800">
              {deliveries.map((log) => (
                <div key={`${log.source}-${log.id}`} className="px-4 py-3 text-xs space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      <span
                        className={`px-1.5 py-0.5 rounded font-medium ${
                          log.status === 'sent'
                            ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
                            : log.status === 'failed'
                              ? 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300'
                              : 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300'
                        }`}
                      >
                        {log.status}
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-neutral-100 dark:bg-neutral-800 text-[10px]">
                        {log.source === 'subscription' ? '订阅续费' : '日程提醒'}
                      </span>
                      <span className="font-semibold truncate max-w-[220px]">{log.targetTitle}</span>
                      <span className="text-neutral-400">
                        → {log.channelName ?? log.channelId} ({log.channelType ?? 'unknown'})
                      </span>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-neutral-400">
                        尝试 {log.attemptCount} 次
                        {log.responseCode ? ` · HTTP ${log.responseCode}` : ''} ·{' '}
                        {new Date(log.sentAt ?? log.createdAt).toLocaleString('zh-CN')}
                      </span>
                      {(log.status === 'failed' || log.status === 'deferred') && (
                        <button
                          type="button"
                          disabled={retryingId === log.id}
                          onClick={() => void handleRetryDelivery(log)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 font-medium hover:bg-indigo-100 dark:hover:bg-indigo-950 disabled:opacity-50 cursor-pointer"
                        >
                          <RotateCw className={`w-3 h-3 ${retryingId === log.id ? 'animate-spin' : ''}`} />
                          重发
                        </button>
                      )}
                    </div>
                  </div>
                  {log.errorMessage && (
                    <div className="text-red-600 dark:text-red-400 font-mono text-[11px] bg-red-50/60 dark:bg-red-950/20 rounded-lg px-2.5 py-1.5 break-all">
                      {log.errorMessage}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );

  const modal = modalOpen && (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-4">
      <div className="w-full max-w-xl rounded-2xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-xl overflow-hidden max-h-[90vh] flex flex-col">
        <div className="px-5 py-4 border-b border-neutral-200 dark:border-neutral-800 flex items-center justify-between">
          <span className="font-semibold">
            {isEditing ? `编辑推送渠道 · ${CHANNEL_META[type].label}` : '添加推送渠道'}
          </span>
          <button
            type="button"
            onClick={() => setModalOpen(false)}
            className="p-1 rounded-lg hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSaveChannel} className="p-5 space-y-4 overflow-y-auto">
          {formError && (
            <div className="rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 px-3 py-2 text-xs text-red-700 dark:text-red-300">
              {formError}
            </div>
          )}

          {isEditing ? (
            <div className="rounded-lg bg-neutral-50 dark:bg-neutral-800/60 px-3 py-2 text-xs text-neutral-500">
              敏感凭据（Webhook URL / Token / Secret / Key）留空将自动保留当前加密保存的值，无需重复输入。
            </div>
          ) : (
            <div>
              <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                选择推送平台
              </label>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5">
                {(Object.keys(CHANNEL_META) as ChannelType[]).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => {
                      setType(t);
                      setWebhookUrl('');
                      setSecret('');
                    }}
                    className={`py-2 rounded-lg text-xs font-medium border cursor-pointer transition ${
                      type === t
                        ? 'bg-neutral-900 text-white dark:bg-white dark:text-neutral-900 border-transparent'
                        : 'border-neutral-200 dark:border-neutral-700 hover:bg-neutral-100 dark:hover:bg-neutral-800'
                    }`}
                  >
                    {CHANNEL_META[t].badge}
                  </button>
                ))}
              </div>
              <p className="text-[11px] text-neutral-400 mt-1.5">{CHANNEL_META[type].desc}</p>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
              渠道备注名称 *
            </label>
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={`例如：我的 ${CHANNEL_META[type].label}`}
              className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-sm"
            />
          </div>

          {(type === 'feishu' ||
            type === 'dingtalk' ||
            type === 'wecom' ||
            type === 'discord' ||
            type === 'slack' ||
            type === 'webhook') && (
            <div>
              <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                Webhook HTTPS URL {isEditing ? '（留空保留原值）' : '*'}
              </label>
              <input
                required={!isEditing}
                type="url"
                value={webhookUrl}
                onChange={(e) => setWebhookUrl(e.target.value)}
                placeholder={isEditing ? '输入新 URL 覆盖，留空保留原加密地址' : webhookPlaceholder[type]}
                className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-sm font-mono"
              />
            </div>
          )}

          {(type === 'feishu' || type === 'dingtalk' || type === 'webhook') && (
            <div>
              <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                {type === 'webhook'
                  ? 'HMAC 签名密钥（可选，输出 X-Docat-Signature）'
                  : '机器人加签 Secret（可选）'}
              </label>
              <input
                type="password"
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                placeholder={isEditing ? '留空保留原密钥' : '开启签名校验时填写'}
                className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-sm"
              />
            </div>
          )}

          {type === 'discord' && (
            <div>
              <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                自定义发送者名称（可选）
              </label>
              <input
                value={discordUsername}
                onChange={(e) => setDiscordUsername(e.target.value)}
                className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-sm"
              />
            </div>
          )}

          {type === 'telegram' && (
            <>
              <div>
                <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                  Bot Token {isEditing ? '（留空保留原值）' : '*'}
                </label>
                <input
                  required={!isEditing}
                  type="password"
                  value={tgToken}
                  onChange={(e) => setTgToken(e.target.value)}
                  placeholder={isEditing ? '留空保留原 Token' : '123456789:AAF...'}
                  className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                  Chat ID *
                </label>
                <input
                  required
                  value={tgChatId}
                  onChange={(e) => setTgChatId(e.target.value)}
                  placeholder="例如：123456789 或 -100..."
                  className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-sm font-mono"
                />
              </div>
            </>
          )}

          {type === 'bark' && (
            <>
              <div>
                <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                  Bark Server URL
                </label>
                <input
                  required
                  type="url"
                  value={barkServer}
                  onChange={(e) => setBarkServer(e.target.value)}
                  className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-sm font-mono"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                    Device Key {isEditing ? '（留空保留原值）' : '*'}
                  </label>
                  <input
                    required={!isEditing}
                    type="password"
                    value={barkKey}
                    onChange={(e) => setBarkKey(e.target.value)}
                    placeholder={isEditing ? '留空保留原 Key' : ''}
                    className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-sm font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                    消息分组
                  </label>
                  <input
                    value={barkGroup}
                    onChange={(e) => setBarkGroup(e.target.value)}
                    className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-sm"
                  />
                </div>
              </div>
            </>
          )}

          {type === 'email' && (
            <>
              <div>
                <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                  接收提醒邮箱 *
                </label>
                <input
                  required
                  type="email"
                  value={emailTo}
                  onChange={(e) => setEmailTo(e.target.value)}
                  placeholder="me@example.com"
                  className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                  自定义 Resend API Key（可选，留空复用服务端或原配置）
                </label>
                <input
                  type="password"
                  value={emailApiKey}
                  onChange={(e) => setEmailApiKey(e.target.value)}
                  placeholder="re_..."
                  className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-sm font-mono"
                />
              </div>
            </>
          )}

          {type === 'web_push' && (
            <>
              <div className="rounded-xl border border-indigo-200 dark:border-indigo-900 bg-indigo-50/50 dark:bg-indigo-950/30 p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div>
                  <div className="font-semibold text-indigo-800 dark:text-indigo-200">
                    一键订阅当前浏览器原生推送
                  </div>
                  <div className="text-neutral-500 mt-0.5">
                    {vapidInfo?.configured
                      ? '服务端已配置 VAPID 密钥，点击右侧按钮自动注册 Service Worker 并填入凭据。'
                      : '将使用下方填写的 VAPID 公钥（或服务端 VAPID_PUBLIC_KEY）发起订阅。'}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={subscribingPush}
                  onClick={() => void handleOneClickWebPushSubscribe()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 text-white font-medium hover:bg-indigo-700 disabled:opacity-50 cursor-pointer shrink-0"
                >
                  <BellRing className="w-3.5 h-3.5" />
                  {subscribingPush ? '授权中...' : '一键订阅浏览器推送'}
                </button>
              </div>

              <div>
                <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                  Push Subscription Endpoint {isEditing ? '（留空保留原值）' : '*'}
                </label>
                <input
                  required={!isEditing}
                  type="url"
                  value={wpEndpoint}
                  onChange={(e) => setWpEndpoint(e.target.value)}
                  placeholder="https://fcm.googleapis.com/fcm/send/..."
                  className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-xs font-mono"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                    订阅公钥 p256dh {isEditing ? '（留空保留原值）' : '*'}
                  </label>
                  <input
                    required={!isEditing}
                    value={wpP256dh}
                    onChange={(e) => setWpP256dh(e.target.value)}
                    className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                    订阅密钥 auth {isEditing ? '（留空保留原值）' : '*'}
                  </label>
                  <input
                    required={!isEditing}
                    value={wpAuth}
                    onChange={(e) => setWpAuth(e.target.value)}
                    className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-xs font-mono"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                    VAPID 公钥（可选，留空用服务端）
                  </label>
                  <input
                    value={wpVapidPub}
                    onChange={(e) => setWpVapidPub(e.target.value)}
                    className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                    VAPID 私钥（可选）
                  </label>
                  <input
                    type="password"
                    value={wpVapidPriv}
                    onChange={(e) => setWpVapidPriv(e.target.value)}
                    className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-xs font-mono"
                  />
                </div>
              </div>
            </>
          )}

          {type === 'webhook' && (
            <div>
              <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                自定义 JSON 模板（可选，支持 {'{{title}} {{body}} {{url}}'}）
              </label>
              <textarea
                rows={3}
                value={hookTemplate}
                onChange={(e) => setHookTemplate(e.target.value)}
                placeholder='{"text": "{{title}} - {{body}}"}'
                className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-xs font-mono"
              />
            </div>
          )}

          <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
            <input
              type="checkbox"
              checked={isDefault}
              onChange={(e) => setIsDefault(e.target.checked)}
            />
            新建提醒时默认选中此渠道
          </label>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className="px-4 py-2 rounded-lg text-sm border border-neutral-200 dark:border-neutral-700 cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 rounded-lg text-sm font-medium bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 disabled:opacity-50 cursor-pointer"
            >
              {saving ? '加密保存中...' : isEditing ? '保存修改' : '保存渠道'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );

  if (embedded) {
    return (
      <>
        {content}
        {modal}
      </>
    );
  }

  return (
    <div className="flex-1 min-w-0 h-full overflow-y-auto">
      <div className="max-w-4xl mx-auto px-4 sm:px-6 py-5 sm:py-8">{content}</div>
      {modal}
    </div>
  );
}
