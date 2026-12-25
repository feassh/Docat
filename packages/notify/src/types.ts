import type { ChannelType } from '@docat/shared';

export interface NotificationDocLink {
  docId: string;
  docTitle: string;
  webUrl: string;
  deepLink: string;
}

export interface NotificationPayload {
  reminderId: string;
  title: string;
  body: string;
  scheduledAt: number; // UTC ms
  timezone: string;
  priority: 'low' | 'normal' | 'high';
  docLink?: NotificationDocLink;
}

export interface AdapterRuntimeContext {
  defaultResendApiKey?: string;
  defaultEmailFrom?: string;
  defaultVapidPublicKey?: string;
  defaultVapidPrivateKey?: string;
  defaultVapidSubject?: string;
  selfOrigins?: string[];
  allowInsecureLocalhost?: boolean;
  fetchImpl?: typeof fetch;
}

export interface SendResult {
  ok: boolean;
  statusCode?: number;
  retryable: boolean;
  errorMessage?: string;
  responsePreview?: string;
}

export interface ChannelAdapter<TConfig = unknown> {
  readonly type: ChannelType;
  validateConfig(raw: unknown, ctx?: AdapterRuntimeContext): TConfig;
  send(config: TConfig, payload: NotificationPayload, ctx?: AdapterRuntimeContext): Promise<SendResult>;
}
