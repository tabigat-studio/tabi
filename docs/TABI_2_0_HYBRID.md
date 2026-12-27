# Tabi 2.0 Hybrid Architecture

This branch introduces a provider gateway without removing the existing Tabi 1.5 engine.

## Design

- **Brain:** a configurable OpenAI-compatible chat-completions endpoint. The current rule-based Tabi brain remains the deterministic fallback when no provider is configured.
- **Memory:** D1 remains the source of per-account conversation and memory data. Only a bounded, recent subset is passed to the model.
- **Images:** the existing Cloudflare Workers AI FLUX integration remains available as a fallback/provider. The gateway reports its status without exposing secrets.
- **Video and music:** the existing browser renderer/composer remain the honest fallback. A provider adapter is not marked configured until an actual provider API is implemented and credentials are supplied.
- **Credentials:** all API keys must be stored as Cloudflare Worker secrets. Never put keys in `wrangler.toml`, GitHub, frontend JavaScript, D1, or chat messages.

## Text provider configuration

The adapter uses the OpenAI-compatible `POST /chat/completions` contract.

Set secrets/configuration on the Cloudflare Worker:

```sh
npx wrangler secret put TABI_AI_API_KEY
```

Set non-secret variables in Cloudflare Worker settings (or locally in ignored `.dev.vars`):

- `TABI_AI_BASE_URL` — API base URL; defaults to `https://api.openai.com/v1`.
- `TABI_AI_TEXT_MODEL` — exact model identifier supplied by the chosen provider.
- `TABI_AI_PROVIDER` — display label, e.g. `openai-compatible`.
- `TABI_AI_MAX_TOKENS` — optional output cap; defaults to 1800 and is clamped to 256–4096.

The text model is considered configured only when both `TABI_AI_API_KEY` and `TABI_AI_TEXT_MODEL` exist. Without them, the existing Tabi 1.5 brain continues to answer.

## Media roadmap

The media APIs are intentionally separate because image, video, and music providers have different request, polling, storage, and billing contracts. Before enabling each provider, implement:
1. provider-specific server adapter (credentials remain server-side);
2. async job state and ownership checks;
3. rate limits, per-user quotas, spend ceilings, and cancellation;
4. output validation and safe download/storage;
5. clear UI labels distinguishing AI-generated media from browser-generated media.

Do not claim neural video/music generation while the browser fallback is active.

## Operational safeguards

- 25-second text-provider timeout.
- Bounded history, memory, message, and output sizes.
- Provider errors are logged as status codes only; raw provider payloads are not returned to clients.
- Existing authentication, per-user chat ownership, and D1 persistence are retained.
- Keep this work on a feature branch until the owner configures secrets and verifies provider/model compatibility and costs.
