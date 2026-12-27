-- Login throttling: store only keyed hashes, never raw email addresses or IPs.
CREATE TABLE IF NOT EXISTS auth_rate_limits (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  bucket_hash TEXT NOT NULL,
  attempted_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS auth_rate_limits_bucket_time_idx ON auth_rate_limits(bucket_hash, attempted_at);
