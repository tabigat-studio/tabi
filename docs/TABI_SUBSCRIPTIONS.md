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

The current branch adds a plan catalog and calendar helper with tests. It does NOT yet provide payment checkout, recurring billing, invoices, refunds, cancellation, a payment-provider integration, persistent subscription state, a customer portal, admin plan assignment, server-side quota enforcement, country selection, or an authoritative holiday calendar.

The prices are the agreed product catalog, not proof that paid subscriptions can already be purchased. Do not advertise checkout as live.
