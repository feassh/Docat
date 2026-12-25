import type { ChannelSummary, ChannelType } from '@docat/shared';
import { AlertCircle, CheckCircle2, Plus, Send, ShieldCheck, Trash2, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { api, ApiClientError } from '../lib/api';

interface ChannelsViewProps {
  channels: ChannelSummary[];
  onChanged: () => void;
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

export function ChannelsView({ channels, onChanged }: ChannelsViewProps) {
  const [modalOpen, setModalOpen] = useState(false);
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

  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testBanner, setTestBanner] = useState<{ ok: boolean; msg: string } | null>(null);

  function openNew() {
    setType('feishu');
    setName('');
    setIsDefault(true);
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
    setModalOpen(true);
  }

  function buildConfig(): Record<string, unknown> {
    switch (type) {
      case 'feishu':
      case 'dingtalk':
        return {
          webhookUrl: webhookUrl.trim(),
          ...(secret.trim() ? { secret: secret.trim() } : {}),
        };
      case 'wecom':
      case 'slack':
        return { webhookUrl: webhookUrl.trim() };
      case 'discord':
        return {
          webhookUrl: webhookUrl.trim(),
          ...(discordUsername.trim() ? { username: discordUsername.trim() } : {}),
        };
      case 'telegram':
        return { botToken: tgToken.trim(), chatId: tgChatId.trim() };
      case 'bark':
        return {
          serverUrl: barkServer.trim() || 'https://api.day.app',
          deviceKey: barkKey.trim(),
          group: barkGroup.trim() || 'Docat',
        };
      case 'email':
        return {
          to: emailTo.trim(),
          ...(emailApiKey.trim() ? { resendApiKey: emailApiKey.trim() } : {}),
        };
      case 'web_push':
        return {
          endpoint: wpEndpoint.trim(),
          p256dh: wpP256dh.trim(),
          auth: wpAuth.trim(),
          ...(wpVapidPub.trim() ? { vapidPublicKey: wpVapidPub.trim() } : {}),
          ...(wpVapidPriv.trim() ? { vapidPrivateKey: wpVapidPriv.trim() } : {}),
        };
      case 'webhook':
        return {
          url: webhookUrl.trim(),
          method: 'POST',
          ...(secret.trim() ? { secret: secret.trim() } : {}),
          ...(hookTemplate.trim() ? { bodyTemplate: hookTemplate.trim() } : {}),
        };
    }
  }

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setFormError(null);
    try {
      await api.createChannel({
        type,
        name: name.trim() || CHANNEL_META[type].label,
        config: buildConfig(),
        isDefault,
        isEnabled: true,
      });
      setModalOpen(false);
      onChanged();
    } catch (err) {
      setFormError(err instanceof ApiClientError ? err.message : '添加渠道失败');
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

  return (
    <div className="flex-1 min-w-0 h-full overflow-y-auto">
      <div className="max-w-4xl mx-auto px-4 sm:px-6 py-5 sm:py-8">
        <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
          <div>
            <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
              <Send className="w-6 h-6 text-emerald-500" />
              多平台推送渠道（支持 10 大平台）
            </h1>
            <p className="text-xs text-neutral-500 mt-1 flex items-center gap-1">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
              所有 Webhook / Token 凭证写入 D1 前均经 AES-256-GCM 静态加密，并内置 HTTPS & SSRF 安全校验
            </p>
          </div>
          <button
            type="button"
            onClick={openNew}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 text-sm font-medium hover:opacity-90 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            添加推送渠道
          </button>
        </div>

        {testBanner && (
          <div
            className={`mb-5 rounded-xl border px-4 py-3 text-sm flex items-center gap-2 ${
              testBanner.ok
                ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900 text-emerald-800 dark:text-emerald-200'
                : 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900 text-red-700 dark:text-red-300'
            }`}
          >
            {testBanner.ok ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
            <span>{testBanner.msg}</span>
          </div>
        )}

        {channels.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-neutral-300 dark:border-neutral-800 py-16 text-center">
            <Send className="w-8 h-8 text-neutral-300 mx-auto mb-2" />
            <div className="text-sm font-medium text-neutral-600 dark:text-neutral-300">
              还没有配置推送渠道
            </div>
            <p className="text-xs text-neutral-400 mt-1 max-w-md mx-auto">
              已支持：飞书、钉钉、企业微信、Telegram、Discord、Slack、Bark (iOS)、Email、Web Push、自定义 Webhook
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {channels.map((ch) => (
              <div
                key={ch.id}
                className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-4 flex flex-col justify-between gap-3"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-neutral-100 dark:bg-neutral-800">
                          {CHANNEL_META[ch.type]?.badge ?? ch.type}
                        </span>
                        <h3 className="font-semibold text-sm">{ch.name}</h3>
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
                    <button
                      type="button"
                      onClick={() => void handleDelete(ch)}
                      className="p-1.5 rounded-lg text-neutral-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>

                  {ch.lastError && (
                    <div className="mt-2.5 rounded-lg bg-red-50 dark:bg-red-950/30 px-2.5 py-1.5 text-[11px] text-red-600 dark:text-red-300 break-all">
                      最近错误：{ch.lastError}
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-neutral-100 dark:border-neutral-800 text-xs">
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
      </div>

      {/* Add Channel Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-4">
          <div className="w-full max-w-xl rounded-2xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-xl overflow-hidden max-h-[90vh] flex flex-col">
            <div className="px-5 py-4 border-b border-neutral-200 dark:border-neutral-800 flex items-center justify-between">
              <span className="font-semibold">添加推送渠道</span>
              <button type="button" onClick={() => setModalOpen(false)} className="p-1 rounded-lg hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreate} className="p-5 space-y-4 overflow-y-auto">
              {formError && (
                <div className="rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 px-3 py-2 text-xs text-red-700 dark:text-red-300">
                  {formError}
                </div>
              )}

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
                    Webhook HTTPS URL *
                  </label>
                  <input
                    required
                    type="url"
                    value={webhookUrl}
                    onChange={(e) => setWebhookUrl(e.target.value)}
                    placeholder={webhookPlaceholder[type]}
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
                    placeholder="开启签名校验时填写"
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
                      Bot Token *
                    </label>
                    <input
                      required
                      type="password"
                      value={tgToken}
                      onChange={(e) => setTgToken(e.target.value)}
                      placeholder="123456789:AAF..."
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
                        Device Key *
                      </label>
                      <input
                        required
                        type="password"
                        value={barkKey}
                        onChange={(e) => setBarkKey(e.target.value)}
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
                      自定义 Resend API Key（可选，留空复用服务端配置）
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
                  <div>
                    <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                      Push Subscription Endpoint *
                    </label>
                    <input
                      required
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
                        订阅公钥 p256dh *
                      </label>
                      <input
                        required
                        value={wpP256dh}
                        onChange={(e) => setWpP256dh(e.target.value)}
                        className="w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-transparent px-3 py-2 text-xs font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                        订阅密钥 auth *
                      </label>
                      <input
                        required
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
                  {saving ? '加密保存中...' : '保存渠道'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
