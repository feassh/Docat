-- Migration 0003: Wallos-inspired Subscription Tracker & Multi-Channel Renewal Notifications

CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  document_id TEXT REFERENCES documents(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  icon TEXT,
  url TEXT,
  notes TEXT,
  price_cents INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'CNY',
  billing_cycle TEXT NOT NULL DEFAULT 'monthly',
  billing_interval INTEGER NOT NULL DEFAULT 1,
  start_date INTEGER NOT NULL,
  next_billing_at INTEGER NOT NULL,
  auto_renew INTEGER NOT NULL DEFAULT 1,
  category TEXT NOT NULL DEFAULT '未分类',
  payment_method TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  notify_enabled INTEGER NOT NULL DEFAULT 1,
  notify_days_before INTEGER NOT NULL DEFAULT 3,
  notify_hour INTEGER NOT NULL DEFAULT 9,
  timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
  next_notify_at INTEGER,
  last_notified_at INTEGER,
  version INTEGER NOT NULL DEFAULT 1,
  sync_seq INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_subscriptions_workspace
  ON subscriptions(workspace_id, deleted_at, next_billing_at);

CREATE INDEX IF NOT EXISTS idx_subscriptions_due_notify
  ON subscriptions(status, notify_enabled, next_notify_at)
  WHERE deleted_at IS NULL AND next_notify_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_subscriptions_auto_renew
  ON subscriptions(status, auto_renew, next_billing_at)
  WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS subscription_channels (
  subscription_id TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  channel_id TEXT NOT NULL REFERENCES notification_channels(id) ON DELETE CASCADE,
  PRIMARY KEY (subscription_id, channel_id)
);

CREATE TABLE IF NOT EXISTS subscription_deliveries (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  subscription_id TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  channel_id TEXT NOT NULL REFERENCES notification_channels(id) ON DELETE CASCADE,
  scheduled_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  attempt_count INTEGER NOT NULL DEFAULT 0,
  response_code INTEGER,
  error_message TEXT,
  sent_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sub_deliveries_sub
  ON subscription_deliveries(subscription_id, created_at);
