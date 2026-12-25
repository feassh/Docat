import type { ChannelType } from '@docat/shared';
import { barkAdapter } from './adapters/bark.js';
import { dingtalkAdapter } from './adapters/dingtalk.js';
import { discordAdapter } from './adapters/discord.js';
import { emailAdapter } from './adapters/email.js';
import { feishuAdapter } from './adapters/feishu.js';
import { slackAdapter } from './adapters/slack.js';
import { telegramAdapter } from './adapters/telegram.js';
import { webPushAdapter } from './adapters/web-push.js';
import { webhookAdapter } from './adapters/webhook.js';
import { wecomAdapter } from './adapters/wecom.js';
import type { AdapterRuntimeContext, ChannelAdapter, NotificationPayload, SendResult } from './types.js';

const ADAPTERS: Record<ChannelType, ChannelAdapter<any>> = {
  feishu: feishuAdapter,
  dingtalk: dingtalkAdapter,
  wecom: wecomAdapter,
  telegram: telegramAdapter,
  discord: discordAdapter,
  slack: slackAdapter,
  bark: barkAdapter,
  email: emailAdapter,
  web_push: webPushAdapter,
  webhook: webhookAdapter,
};

export function getChannelAdapter(type: ChannelType): ChannelAdapter<any> {
  const adapter = ADAPTERS[type];
  if (!adapter) {
    throw new Error(`Unsupported channel type: ${type}`);
  }
  return adapter;
}

export function validateChannelConfig(
  type: ChannelType,
  rawConfig: unknown,
  ctx?: AdapterRuntimeContext,
): Record<string, unknown> {
  return getChannelAdapter(type).validateConfig(rawConfig, ctx) as Record<string, unknown>;
}

export async function dispatchNotification(
  type: ChannelType,
  rawConfig: unknown,
  payload: NotificationPayload,
  ctx?: AdapterRuntimeContext,
): Promise<SendResult> {
  const adapter = getChannelAdapter(type);
  const config = adapter.validateConfig(rawConfig, ctx);
  return adapter.send(config, payload, ctx);
}

export * from './types.js';
export * from './crypto.js';
export * from './ssrf.js';
export { feishuAdapter } from './adapters/feishu.js';
export { dingtalkAdapter } from './adapters/dingtalk.js';
export { wecomAdapter } from './adapters/wecom.js';
export { telegramAdapter } from './adapters/telegram.js';
export { discordAdapter } from './adapters/discord.js';
export { slackAdapter } from './adapters/slack.js';
export { barkAdapter } from './adapters/bark.js';
export { emailAdapter } from './adapters/email.js';
export { webPushAdapter } from './adapters/web-push.js';
export { webhookAdapter } from './adapters/webhook.js';
