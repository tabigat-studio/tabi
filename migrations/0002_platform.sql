-- Tabi 2.0 platform: Super Saturday, moderated feedback, subscriptions and payout ledger.
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS announcements (
 id TEXT PRIMARY KEY, author_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 title TEXT NOT NULL, body TEXT NOT NULL, audience TEXT NOT NULL DEFAULT 'all' CHECK(audience IN ('all')),
 status TEXT NOT NULL DEFAULT 'published' CHECK(status IN ('published','archived')),
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS announcements_status_created_idx ON announcements(status,created_at DESC);
CREATE TABLE IF NOT EXISTS feedback (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 category TEXT NOT NULL CHECK(category IN ('positive','negative','bug','suggestion','question','other')),
 body TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
 moderation_reason TEXT, moderated_by TEXT REFERENCES users(id) ON DELETE SET NULL, moderated_at TEXT,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS feedback_status_created_idx ON feedback(status,created_at DESC);
CREATE INDEX IF NOT EXISTS feedback_user_created_idx ON feedback(user_id,created_at DESC);
CREATE TABLE IF NOT EXISTS billing_customers (
 user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, stripe_customer_id TEXT NOT NULL UNIQUE,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS subscriptions (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 stripe_customer_id TEXT, stripe_subscription_id TEXT NOT NULL UNIQUE, stripe_price_id TEXT,
 plan_key TEXT NOT NULL, status TEXT NOT NULL, current_period_end TEXT,
 cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
 updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS subscriptions_user_status_idx ON subscriptions(user_id,status);
CREATE TABLE IF NOT EXISTS billing_events (
 stripe_event_id TEXT PRIMARY KEY, event_type TEXT NOT NULL,
 processed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS billing_transactions (
 id TEXT PRIMARY KEY, stripe_invoice_id TEXT NOT NULL UNIQUE, stripe_customer_id TEXT,
 stripe_subscription_id TEXT, user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
 amount_paid INTEGER NOT NULL, currency TEXT NOT NULL, status TEXT NOT NULL, paid_at TEXT,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS billing_transactions_created_idx ON billing_transactions(created_at DESC);
CREATE TABLE IF NOT EXISTS billing_payouts (
 stripe_payout_id TEXT PRIMARY KEY, amount INTEGER NOT NULL, currency TEXT NOT NULL,
 status TEXT NOT NULL, arrival_date TEXT, failure_code TEXT,
 updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
