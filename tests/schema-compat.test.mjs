import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const worker = await readFile(new URL("../worker/src/index.js", import.meta.url), "utf8");
const communityMigration = await readFile(new URL("../migrations/0002_community.sql", import.meta.url), "utf8");
const compatibilityMigration = await readFile(new URL("../migrations/0004_community_compat.sql", import.meta.url), "utf8");

test("community API uses the established production feedback columns", () => {
  assert.match(worker, /INSERT INTO feedback \(id, user_id, body, category, status, moderation_reason\)/);
  assert.match(worker, /f\.body AS message/);
  assert.match(worker, /moderated_at = \?, moderated_by = \?/);
  assert.doesNotMatch(worker, /f\.message\b|reviewed_at =|reviewed_by =/);
});

test("community announcements preserve the existing author column", () => {
  assert.match(worker, /INSERT INTO announcements \(id, author_user_id, title, body, category, status, published_at\)/);
  assert.match(communityMigration, /author_user_id TEXT NOT NULL/);
  assert.match(compatibilityMigration, /ALTER TABLE announcements ADD COLUMN category/);
  assert.match(compatibilityMigration, /ALTER TABLE announcements ADD COLUMN published_at/);
});
