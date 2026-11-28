# HANDOFF.md - openrouter (free-router proxy)

## Project overview
Zero-dependency Node proxy (`router.mjs`, port 8081) that serves a virtual model `free-router` and cascades through free models.
- Anthropic Messages endpoint (`/v1/messages`) for Claude Code (`ANTHROPIC_BASE_URL=http://localhost:8081`, `ANTHROPIC_MODEL=free-router`); cascade order: OpenRouter free models first → TokenHarbor free models (`deepseek-v4.1-flash:free`, `deepseek-v4-flash:free`, `mimo-v2.5:free`) second, if `TOKENHARBOR_API_KEY` is set. TokenHarbor requires Anthropic↔OpenAI message translation (see `anthropicToOpenAIPayload` / `pipeOpenAIToAnthropicStream`).
- OpenAI chat endpoint (`/v1/chat/completions`) for Cline; cascade order: TokenHarbor free models first → OpenRouter free models (batches of up to 3) second.
- OpenAI Responses endpoint (`/v1/responses`) for OpenAI Codex CLI (`~/.codex/config.toml` or profile `free-router.config.toml`); providers: OpenRouter (`wire_api = "responses"`).
- Not an MCP server. Keys live in `.env` (never commit).

## Current status (verified 2026-11-28 local)
- Repository: `main` branch updated with `/v1/responses` support for Codex CLI.
- Proxy running healthy under supervisor on port 8081, `/health` verified.
- Live validation verified:
  - Anthropic `/v1/messages` (200 OK via `free-router`, returned `nvidia/nemotron-3-ultra-550b-a55b:free`).
  - OpenAI `/v1/chat/completions` (200 OK via `free-router`, returned `nvidia/nemotron-3-ultra-550b-a55b:free`).
  - OpenAI `/v1/responses` (200 OK via `free-router` and SSE streaming; Codex CLI live verified with `codex exec -p free-router` and base config).
  - TokenHarbor via Claude harness: verified on both endpoints (dashboard free-model data sharing enabled 2026-11-28); deepseek-v4.1-flash, deepseek-v4-flash, mimo-v2.5 all return 200 on `/v1/messages` (translation) and `/v1/chat/completions`.
  - Full cascade sweep (`npm run test:models`): all models healthy except `google/gemma-4-26b-a4b-it:free` (persistent upstream 429) — excluded from cascade via `SYNC_EXCLUDE`/hardcoded set in `scripts/sync-models.mjs` and removed from `cascade.json`.
- Scheduled tasks verified:
  - `OpenRouterProxySync`: active (regenerates `cascade.json`).
  - `OpenRouterProxyWatchdog`: active and running every 5 min.
- Workspace: zero-dependency clean state.

## Technical context & Code map
- `router.mjs` - server, cascades, catalog, `cascade.json` loader.
  - Anthropic↔OpenAI translation helpers (for TokenHarbor on `/v1/messages`): `anthropicToOpenAIPayload`, `openAIToAnthropicMessage`, `pipeOpenAIToAnthropicStream`.
- `scripts/sync-models.mjs` - auto-sync free models list; honors `SYNC_EXCLUDE` (comma-separated IDs) plus a hardcoded `EXCLUDED` set for flaky upstreams.
- `scripts/test-all-models.mjs` - live-tests every cascade model on both endpoints (`npm run test:models`).
- `scripts/proxy.mjs` - start/stop/restart/status/run, autostart installers.
- `lib/env.mjs` - .env loader.

## Next actions / Open items
1. Optional: re-enable `google/gemma-4-26b-a4b-it:free` once its upstream stops rate-limiting (remove from `EXCLUDED` in `scripts/sync-models.mjs`, run `npm run sync`).
2. ~~Refresh the hardcoded fallback lists in `router.mjs` from the current `cascade.json`.~~ Done 2026-11-28: `ANTHROPIC_FALLBACK_MODELS`, `OPENROUTER_FALLBACK_MODELS` and `MODEL_CATALOG_BASE` now mirror cascade.json (verified by booting the router without cascade.json on a spare port). The unused `HARDCODED_ANTHROPIC` / `HARDCODED_OPENROUTER` constants in `scripts/test-all-models.mjs` were removed in the same pass.
3. If re-attempting connection pooling or circuit breakers in the future, avoid passing npm `undici` agents to native `fetch`, fix circuit breaker unblock logic in `selectBestModels`, and pass `res` properly.

## Runbook
- `npm run proxy:status | proxy:restart | proxy:stop`; `npm run sync` / `npm run sync:dry`
- Health: `curl http://localhost:8081/health`; logs: `proxy.log`
