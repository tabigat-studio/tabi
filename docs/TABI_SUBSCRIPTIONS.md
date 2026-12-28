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

## Confirmed message quotas

| Plan | Normal day | Super Saturday |
|---|---:|---:|
| Free | 27 | 163 |
| Basic | Not approved | 221 |
| Plus | Not approved | Not approved |
| Pro | 567 | 678 |
| Max | 1,111 | Up to 10,000 |
| Business | Not approved | Not approved |

A null quota in worker/src/plans.js means it has not been approved. It must not be interpreted as unlimited, zero, or a guessed fallback. Do not enforce the catalog until plan assignment and quota enforcement are implemented and tested against the live account model.

## Super Saturday

- Normally the third Saturday of each month.
- Available to Free and paid users; it is not a separate subscription.
- The holiday calendar is based on the country selected in the user's Tabi settings.
- If the third Saturday is a public holiday in that country, the event moves to an available second or fourth Saturday.
- The current helper returns candidate dates but does not choose between the second and fourth Saturday automatically. The product rule for choosing when both are available still needs explicit confirmation.
- Public holiday data must come from a maintained, verified country calendar. Do not guess holidays.

## Implementation status

Implemented on this branch (not deployed):

- The server enforces daily quotas with an atomic counter. A user without a subscription is on Free (27/day). The owner account has no quota.
- The owner can assign Free, Pro or Max: `POST /api/admin/users/:id/subscription` with `{ "plan_id": "pro", "ends_at": "2027-02-01T00:00:00Z" }`. Rows are kept as history. Basic, Plus and Business are rejected until their daily limits are approved.
- The owner confirms each Super Saturday: `POST /api/admin/super-saturday` with `{ "date": "2027-01-16", "country": "DE", "timezone": "Europe/Berlin" }`. The event limit is a separate total for that date. Without a confirmed event, normal limits apply.

Not implemented: payment checkout, billing, refunds, self-service cancellation, per-user country selection, an authoritative holiday calendar, Business seats, Team Brain, tool usage accounting.

## Open decisions for the owner

1. Daily limits for Basic, Plus, Business; Super Saturday limits for Plus and Business.
2. When both the second and fourth Saturday are free, which one is chosen.
3. One event date for everyone, or a date per user's country (currently: one per month).
4. When a day starts for normal limits (currently 00:00 UTC).
5. Weekly limits (Pro 3,969, Max 7,777) equal 7 × daily, so daily limits already keep them on normal days. This assumes Super Saturday messages do not count towards the week: otherwise Max could never reach 10,000.
