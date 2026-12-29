# Tabi subscriptions — agreed catalog

This file records the current product decision for Tabigat Studio. Prices are monthly EUR prices.

| Plan | Price | Positioning | Included seats |
|---|---:|---|---:|
| Free | €0 | Бесплатный базовый доступ | 1 |
| Basic | €5/month | Базовый доступ к Tabi. Ограниченные функции и лимиты. | 1 |
| Plus | €21/month | Больше возможностей и увеличенные лимиты. | 1 |
| Pro | €50/month | Расширенные функции и высокие лимиты. | 1 |
| Max | €100/month | Максимальные возможности для индивидуального пользователя. | 1 |
| Business | €500/month | Тариф для компаний, команд и организаций. | 10 |

## Message quotas

| Plan | Normal day | Super Saturday |
|---|---:|---:|
| Free | 27 | 163 |
| Basic | 81 | 221 |
| Plus | 243 | 567 |
| Pro | 567 | 678 |
| Max | 1,111 | 10,000 |
| Business (per employee) | 567 | 678 |

The values live in the `plan_limits` table (migration 0006). The owner changes them without a release: `PATCH /api/admin/plans/:id` with `{ "daily": 30, "super_saturday": 163 }`.

## Personal limits (owner only)

In the owner panel open "Лимиты" under a user: custom daily and Super Saturday limits, expiry in days, true unlimited, reset to plan. API: `GET`, `PUT`, `DELETE /api/admin/users/:id/limits`. Personal settings override the plan. Every change is written to `audit_events` in the same transaction. Only the chat feature is metered by the server.

## Super Saturday

- The third Saturday of the month; the fourth if the third is a public holiday in the selected country.
- The owner confirms each date: `POST /api/admin/super-saturday` with `{ "date": "2027-01-16", "country": "DE", "timezone": "Europe/Berlin" }`. A fourth Saturday needs `holiday_note`; any other date needs `manual: true` and `holiday_note`. `DELETE /api/admin/super-saturday/:date` removes it.
- The event limit is a separate total for that date. Without a confirmed event normal limits apply.
- No holiday calendar is built in. Do not guess holidays.

## Payments (Stripe)

Built, **off by default**, tested only against a mocked Stripe.

- The buyer enters card data only on Stripe's pages. Money is paid out to the bank account set in the Stripe dashboard; Tabi cannot change the recipient.
- Prices come from the server. Only a signed webhook grants a plan, after the subscription is read back from Stripe.
- Business is not sold until employee seats exist.
- An owner's manual assignment wins over a paid plan. `past_due` loses access. Refunds and disputes do not revoke access automatically: cancel the subscription in Stripe.

### Setup (the owner does this)

1. Create a Stripe account, pass verification, add a bank account, turn on two-step authentication.
2. In **test mode**: `npx wrangler secret put STRIPE_SECRET_KEY -c wrangler.staging.toml` (key `sk_test_…` or a restricted `rk_test_…`). Never put keys in Git, chat or issues.
3. Add a webhook endpoint `https://<worker>/api/billing/webhook` with `customer.subscription.*` events, then `npx wrangler secret put STRIPE_WEBHOOK_SECRET -c wrangler.staging.toml`.
4. Activate the Customer Portal in Stripe (cancellation on).
5. `APP_URL` must be the address users open.
6. Make a test purchase with a Stripe test card and check the plan appears.
7. Live payments additionally need `STRIPE_LIVE_ALLOWED = "true"`, after legal requirements for selling subscriptions are met.

## Not implemented

Refund handling, Business seats, Team Brain, per-user country selection, holiday calendar, notifications, limits for image, video, music and voice.

## Open decisions for the owner

1. One event date for everyone, or per country (currently one per month).
2. When a day starts for normal limits (currently 00:00 UTC).
3. Weekly limits (Pro 3,969, Max 7,777) equal 7 × daily, so daily limits keep them on normal days, assuming Super Saturday messages do not count towards the week.
