-- Migration 0006: P1 enhancements (custom FX rates, subscription payment history, public page view stats)

ALTER TABLE users ADD COLUMN fx_rates_json TEXT;

ALTER TABLE published_documents ADD COLUMN view_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE published_documents ADD COLUMN last_viewed_at INTEGER;

CREATE TABLE IF NOT EXISTS subscription_payments (
  id TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount_cents INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'CNY',
  paid_at INTEGER NOT NULL,
  note TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sub_payments_user_paid
  ON subscription_payments(user_id, paid_at DESC);
CREATE INDEX IF NOT EXISTS idx_sub_payments_sub
  ON subscription_payments(subscription_id, paid_at DESC);
