-- Tabi: editable plan limits, per-user overrides and payment state. Additive only.
CREATE TABLE IF NOT EXISTS plan_limits (
  plan_id TEXT PRIMARY KEY CHECK (plan_id IN ('free','basic','plus','pro','max','business')),
  daily INTEGER CHECK (daily IS NULL OR daily >= 0),
  super_saturday INTEGER CHECK (super_saturday IS NULL OR super_saturday >= 0),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
-- Starting values from the owner's brief. Business is per employee.
INSERT OR IGNORE INTO plan_limits (plan_id, daily, super_saturday) VALUES
  ('free', 27, 163), ('basic', 81, 221), ('plus', 243, 567),
  ('pro', 567, 678), ('max', 1111, 10000), ('business', 567, 678);

CREATE TABLE IF NOT EXISTS user_limits (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  feature TEXT NOT NULL DEFAULT 'chat',
  daily_limit INTEGER CHECK (daily_limit IS NULL OR daily_limit >= 0),
  super_saturday_limit INTEGER CHECK (super_saturday_limit IS NULL OR super_saturday_limit >= 0),
  unlimited INTEGER NOT NULL DEFAULT 0 CHECK (unlimited IN (0,1)),
  expires_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (user_id, feature)
);

-- Written only from signature-verified payment provider events.
CREATE TABLE IF NOT EXISTS billing_subscriptions (
  provider_subscription_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  customer_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  status TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS billing_user_idx ON billing_subscriptions(user_id);

CREATE TABLE IF NOT EXISTS billing_checkouts (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL
);
