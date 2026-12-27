# Tabi 2.0 Platform — architecture and rollout

This branch adds a first platform layer to the existing Tabi 1.5 codebase. It does not claim that a complete neural model or production payment operation already exists.

## Product scope
- Owner-only Super Saturday broadcasts to all signed-in users.
- Feedback with deterministic category suggestion (positive, negative, bug, suggestion, question, other), strict lexical/spam pre-filter, and mandatory owner approval before public display.
- Stripe Checkout/Billing adapter, signed webhook verification, idempotent event processing, per-user subscription state, customer billing portal, and owner ledger for successful invoices and payouts.
- Owner role must never be granted by matching an email during public registration. After the owner account has been verified, assign role=owner manually in the protected D1 console. Never grant owner role from client input.

## Security model
- Tabi never receives or stores card numbers, CVC, bank login details, or bank account credentials.
- Stripe Checkout and Billing Portal host sensitive payment interactions.
- Stripe webhook signature is verified against the raw request body with a five-minute timestamp tolerance; event IDs are persisted for idempotency.
- STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET must be Cloudflare Worker secrets. Price IDs are non-secret Worker variables.
- Payouts are managed through the verified Stripe merchant account and Dashboard. Tabi displays a ledger; it does not expose a generic bank-transfer endpoint.
- Secure the owner account with a unique password, MFA/passkey, secured email, and restricted GitHub/Cloudflare access. No system can promise that money can never be intercepted; this design reduces attack surface but account takeover, provider risk, disputes, and bank fraud remain possible.
- Feedback is never public immediately. It remains pending until owner approval. Automated moderation is a first-pass deterministic filter, not a perfect classifier.

## Owner account bootstrap
1. Register and verify access to the intended owner account.
2. In the authenticated Cloudflare D1 console, run: UPDATE users SET role = 'owner' WHERE email = 'malyuskinyt@gmail.com';
3. Confirm exactly one row changed, then sign out and sign in again. Do not expose D1 console access or credentials to moderators.

## Required Stripe and Cloudflare setup
Secrets (set with wrangler secret put; never commit):
- STRIPE_SECRET_KEY
- STRIPE_WEBHOOK_SECRET

Non-secret Worker variables:
- STRIPE_PRICE_PLUS
- STRIPE_PRICE_PRO

Stripe webhook endpoint:
https://tabi.mrmalyuskinyt.workers.dev/api/billing/webhook

Subscribe to:
checkout.session.completed, customer.subscription.created, customer.subscription.updated, customer.subscription.deleted, invoice.paid, invoice.payment_failed, payout.paid, payout.failed.

Create recurring EUR products/prices in Stripe Dashboard first. Test in Stripe test mode before live mode. Complete merchant identity verification and verify the payout bank account in Stripe Dashboard. Payout timing depends on account eligibility, settlement, country, and Stripe risk checks; it is not guaranteed instant.

## Capability limits
- Current Tabi brain is a deterministic rules/knowledge engine, not a trained LLM. Adding static facts does not make it equivalent to ChatGPT/Codex.
- Existing in-browser image/video/music tools are procedural creative tools. They are not equivalent to Nano Banana or Suno neural generation. Reaching that quality with original weights requires a separate data, training, compute, evaluation and licensing program. No third-party AI model is added in this branch.
- Before deployment, run syntax checks, migration checks, API integration tests and Stripe test-mode checkout/webhook tests. No production deployment is performed by this change.
