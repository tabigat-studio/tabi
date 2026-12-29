# Tabi 2.0 release checklist

This checklist is deliberately staged. A passing CI run does not mean the production Worker or D1 schema has been updated.

## 1. Before production

## Staging environment provisioned — 28.12.2026

- Staging D1: `tabi-staging` (EU jurisdiction, isolated from production).
- Staging API Worker: `tabi-staging`, deployed from the reviewed feature branch. Its workers.dev subdomain is currently disabled; no public endpoint is exposed.
- Staging DB schema was initialized from migrations 0001–0004 through the Cloudflare D1 API. This was an explicit schema bootstrap, not a Wrangler migration run; migration bookkeeping must be reconciled before using `wrangler d1 migrations apply` against this already-initialized database.
- Staging frontend is deployed as a separate Cloudflare Pages project: `https://tabi-staging.pages.dev` (latest deployment `f3b653f9`). It is a direct-upload deployment from the reviewed branch; Cloudflare's Git Pages installation returned an internal error, so automatic Git-connected builds are not configured. Re-upload after frontend changes.
- Staging API Worker is reachable at `https://tabi-staging.mrmalyuskinyt.workers.dev`; the staging frontend routes API requests to this hostname. Worker subdomain preview URLs remain disabled.
- `OWNER_SETUP_TOKEN` is not yet configured because secret creation was blocked in the connected Cloudflare session. Before creating the staging owner account, set it with `npx wrangler secret put OWNER_SETUP_TOKEN` while using `wrangler.staging.toml`. Do not store it in Git or paste it into public issue/PR text.
- Owner role bootstrap now requires both `OWNER_EMAIL` and a secret `OWNER_SETUP_TOKEN`, compared in constant time. Existing owner accounts continue to log in normally.
- Staging database contains no copied production users, conversations, messages, memories, or feedback. Use test-only accounts and data.
- 29.12.2026: migrations 0005 and 0006 applied to `tabi-staging` through the D1 API (same bookkeeping caveat). Worker and frontend are deployed by `.github/workflows/deploy-staging.yml` once the repository secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` exist. The token needs only Workers Scripts: Edit, Cloudflare Pages: Edit and D1: Read; it is account-wide, so it could also change production scripts.
- Public access remains disabled until owner-bootstrap and staging access controls are reviewed. Do not enter real personal data or reuse production passwords.

- [ ] Review the complete PR diff and confirm the target is `main`.
- [ ] Confirm the GitHub Actions run for the exact PR head is green.
- [ ] Confirm the production D1 database is `tabigat-ai-db`; do not point staging migrations at it.
- [ ] Inspect the production migration history with `wrangler d1 migrations list tabigat-ai-db --remote`.
- [ ] Take and verify a restorable backup/export of production D1 before any schema change.
- [x] Deploy the API branch to a separate staging Worker with a separate EU D1 database.
- [x] Deploy the staging frontend to a separate Cloudflare Pages project and route it to the staging Worker.
- [ ] Configure `OWNER_SETUP_TOKEN`, then verify owner registration and login.
- [ ] Verify login, logout, personal chat isolation, memory isolation, feedback submission, owner-only moderation, announcements, knowledge-card lifecycle, and unknown-query abstention.
- [ ] Verify the procedural image, music, video, and voice tools in supported mobile and desktop browsers.
- [ ] Confirm the production Worker no longer requires the legacy `AI` binding before removing it from the deployed configuration.

## 2. Database rollout

Apply migrations only after reviewing migration history and validating the backup:

1. `migrations/0002_community.sql`
2. `migrations/0003_knowledge.sql`
3. `migrations/0004_community_compat.sql`
4. `migrations/0005_subscriptions_quota.sql` (apply **before** deploying the Worker: login and chat need its tables)
5. `migrations/0006_owner_limits_billing.sql` (also **before** the Worker: chat limits are read from it)

Deploying this version sets normal users to the approved Free limit of 27 messages a day. The config said 50, but a date comparison bug in the per-minute limit actually stopped them at 20 a day.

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
- Daily message limits are enforced. Payments stay off until the Stripe secrets are set (see TABI_SUBSCRIPTIONS.md).
- No production Neural Core training or model inference endpoint is enabled.
- No paid Cloudflare product is activated by this checklist.
