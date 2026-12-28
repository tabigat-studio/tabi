-- Compatibility additions for the already-existing production community tables.
-- Preserve all feedback and announcement rows; only add fields required by Tabi 2.0 UI.
ALTER TABLE announcements ADD COLUMN category TEXT NOT NULL DEFAULT 'news'
  CHECK(category IN ('positive','negative','bug','suggestion','question','other','news','event','maintenance','update'));
ALTER TABLE announcements ADD COLUMN published_at TEXT;
UPDATE announcements
SET published_at = created_at
WHERE status = 'published' AND published_at IS NULL;
