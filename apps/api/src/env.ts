import type { NotifyQueueMessage } from '@docat/shared';

export interface Env {
  DB: D1Database;
  BUCKET: R2Bucket;
  PUBLIC_KV: KVNamespace;
  NOTIFY_QUEUE?: Queue<NotifyQueueMessage>;

  // Environment vars
  ENVIRONMENT: string;
  APP_BASE_URL: string;
  PUBLIC_BASE_URL: string;
  CORS_ORIGIN?: string;

  // Secrets (configured via .dev.vars or `wrangler secret put`)
  JWT_SECRET: string;
  CHANNEL_ENCRYPTION_KEY: string;
  RESEND_API_KEY?: string;
  EMAIL_FROM?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  GITHUB_REDIRECT_URI?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
}

export interface AuthContext {
  userId: string;
  workspaceId: string;
  role: 'admin' | 'user';
  clientType: 'web' | 'native';
}

export type AppVariables = {
  requestId: string;
  auth?: AuthContext;
};

export type AppEnv = {
  Bindings: Env;
  Variables: AppVariables;
};
