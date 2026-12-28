# Tabi 2.0 release checklist

This checklist is deliberately staged. A passing CI run does not mean the production Worker or D1 schema has been updated.

## 1. Before production

- [ ] Review the complete PR diff and confirm the target is `main`.
- [ ] Confirm the GitHub Actions run for the exact PR head is green.
- [ ] Confirm the production D1 database is `tabigat-ai-db`; do not point staging migrations at it.
- [ ] Inspect the production migration history with `wrangler d1 migrations list tabigat-ai-db --remote`.
- [ ] Take and verify a restorable backup/export of production D1 before any schema change.
- [ ] Deploy the branch to a separate staging Worker with a separate D1 database and test accounts.
- [ ] Verify login, logout, personal chat isolation, memory isolation, feedback submission, owner-only moderation, announcements, knowledge-card lifecycle, and unknown-query abstention.
- [ ] Verify the procedural image, music, video, and voice tools in supported mobile and desktop browsers.
- [ ] Confirm the production Worker no longer requires the legacy `AI` binding before removing it from the deployed configuration.

## 2. Database rollout

Apply migrations only after reviewing migration history and validating the backup:

1. `migrations/0002_community.sql`
2. `migrations/0003_knowledge.sql`
3. `migrations/0004_community_compat.sql`

Do not rerun or manually paste a migration if Wrangler reports it as already applied. Do not apply `neural/schema.sql` to the production account database: Neural Core metadata belongs in the isolated EU development database.

## 3. Application rollout

- [ ] Merge the approved PR.
- [ ] Deploy the Worker from the reviewed commit using the production Cloudflare environment.
- [ ] Publish the GitHub Pages frontend from the same reviewed commit.
- [ ] Verify `/api/health`, owner login, a normal-user login, and the main UI on iPhone and desktop.
- [ ] Confirm no browser console errors, failed asset requests, or CORS/authentication regressions.
- [ ] Keep the previous Worker version and D1 backup available for rollback.

## 4. Rollback

If authentication, personal-data isolation, or core chat fails, roll back the Worker to the previous known-good version and restore the previous Pages artifact. Do not assume database schema rollback is safe; use a tested forward fix or restore the verified D1 backup according to the incident plan.

## Explicit non-goals of this release

- No trained from-scratch language model is included.
- No payment checkout or subscription enforcement is enabled.
- No production Neural Core training or model inference endpoint is enabled.
- No paid Cloudflare product is activated by this checklist.
