import pathlib
import sqlite3
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
MIGRATIONS = [
    ROOT / "migrations/0002_community.sql",
    ROOT / "migrations/0003_knowledge.sql",
    ROOT / "migrations/0004_community_compat.sql",
]

LIVE_SCHEMA = """
CREATE TABLE users (
 id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE,
 display_name TEXT NOT NULL, password_hash TEXT NOT NULL, password_salt TEXT NOT NULL,
 role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('owner','user')),
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','banned')),
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 last_login_at TEXT
);
CREATE TABLE feedback (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 category TEXT NOT NULL CHECK(category IN ('positive','negative','bug','suggestion','question','other')),
 body TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
 moderation_reason TEXT, moderated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
 moderated_at TEXT, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE announcements (
 id TEXT PRIMARY KEY, author_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 title TEXT NOT NULL, body TEXT NOT NULL, audience TEXT NOT NULL DEFAULT 'all' CHECK(audience IN ('all')),
 status TEXT NOT NULL DEFAULT 'published' CHECK(status IN ('published','archived')),
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
"""

class MigrationCompatibilityTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = sqlite3.connect(pathlib.Path(self.tmp.name) / "fixture.sqlite")
        self.db.execute("PRAGMA foreign_keys = ON")
        self.db.executescript(LIVE_SCHEMA)
        self.db.execute(
            "INSERT INTO users (id,email,display_name,password_hash,password_salt,role) VALUES (?,?,?,?,?,?)",
            ("owner-1","owner@example.test","Owner","hash","salt","owner"),
        )
        self.db.execute(
            "INSERT INTO feedback (id,user_id,category,body) VALUES (?,?,?,?)",
            ("feedback-old","owner-1","suggestion","Existing feedback must survive"),
        )
        self.db.execute(
            "INSERT INTO announcements (id,author_user_id,title,body) VALUES (?,?,?,?)",
            ("announcement-old","owner-1","Existing announcement","Keep this record"),
        )
        self.db.commit()

    def tearDown(self):
        self.db.close()
        self.tmp.cleanup()

    def test_all_migrations_preserve_live_rows_and_enable_new_queries(self):
        for migration in MIGRATIONS:
            self.db.executescript(migration.read_text(encoding="utf-8"))

        feedback = self.db.execute(
            "SELECT body, status, category FROM feedback WHERE id='feedback-old'"
        ).fetchone()
        self.assertEqual(feedback, ("Existing feedback must survive", "pending", "suggestion"))

        announcement = self.db.execute(
            "SELECT title, category, status, published_at FROM announcements WHERE id='announcement-old'"
        ).fetchone()
        self.assertEqual(announcement[:3], ("Existing announcement", "news", "published"))
        self.assertTrue(announcement[3])

        self.db.execute(
            "INSERT INTO feedback (id,user_id,body,category,status,moderation_reason) VALUES (?,?,?,?,?,?)",
            ("feedback-new","owner-1","New feedback","bug","pending",""),
        )
        self.db.execute(
            "UPDATE feedback SET status='approved', moderated_at='2026-12-28T00:00:00Z', moderated_by='owner-1' WHERE id='feedback-new'"
        )
        self.db.execute(
            "INSERT INTO announcements (id,author_user_id,title,body,category,status,published_at) VALUES (?,?,?,?,?,'published',?)",
            ("announcement-new","owner-1","New announcement","Body","event","2026-12-28T00:00:00Z"),
        )
        self.db.execute(
            "INSERT INTO knowledge_cards (id,title,content,keywords,source,status,created_by) VALUES (?,?,?,?,?,'approved',?)",
            ("card-1","Test","Verified content","test","manual","owner-1"),
        )
        self.assertEqual(
            self.db.execute("SELECT body FROM feedback WHERE id='feedback-new'").fetchone()[0],
            "New feedback",
        )
        self.assertEqual(
            self.db.execute("SELECT category FROM announcements WHERE id='announcement-new'").fetchone()[0],
            "event",
        )
        self.assertEqual(
            self.db.execute("SELECT COUNT(*) FROM knowledge_cards WHERE status='approved'").fetchone()[0],
            1,
        )

if __name__ == "__main__":
    unittest.main()
