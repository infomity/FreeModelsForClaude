# HANDOFF.md - openrouter (free-router proxy)

## Project overview
Zero-dependency Node proxy (`router.mjs`, port 8081) that serves a virtual model `free-router` and cascades through free models.
- Anthropic Messages endpoint (`/v1/messages`) for Claude Code (`ANTHROPIC_BASE_URL=http://localhost:8081`, `ANTHROPIC_MODEL=free-router`).
- OpenAI chat endpoint (`/v1/chat/completions`) for Cline; providers: OpenRouter + TokenHarbor.
- OpenAI Responses endpoint (`/v1/responses`) for OpenAI Codex CLI (`~/.codex/config.toml` or profile `free-router.config.toml`); providers: OpenRouter (`wire_api = "responses"`).
- Not an MCP server. Keys live in `.env` (never commit).

## Current status (verified 2026-11-24 08:42 local)
- Repository: `main` branch updated with `/v1/responses` support for Codex CLI.
- Proxy running healthy under supervisor on port 8081, `/health` verified.
- Live validation verified:
  - Anthropic `/v1/messages` (200 OK via `free-router`, returned `nvidia/nemotron-3-ultra-550b-a55b:free`).
  - OpenAI `/v1/chat/completions` (200 OK via `free-router`, returned `nvidia/nemotron-3-ultra-550b-a55b:free`).
  - OpenAI `/v1/responses` (200 OK via `free-router` and SSE streaming; Codex CLI live verified with `codex exec -p free-router` and base config).
- Scheduled tasks verified:
  - `OpenRouterProxySync`: active (regenerates `cascade.json`).
  - `OpenRouterProxyWatchdog`: active and running every 5 min.
- Workspace: zero-dependency clean state.

## Technical context & Code map
- `router.mjs` - server, cascades, catalog, `cascade.json` loader.
- `scripts/sync-models.mjs` - auto-sync free models list.
- `scripts/proxy.mjs` - start/stop/restart/status/run, autostart installers.
- `lib/env.mjs` - .env loader.

## Next actions / Open items
1. Optional: refresh the hardcoded fallback lists in `router.mjs` from the current `cascade.json`.
2. If re-attempting connection pooling or circuit breakers in the future, avoid passing npm `undici` agents to native `fetch`, fix circuit breaker unblock logic in `selectBestModels`, and pass `res` properly.

## Runbook
- `npm run proxy:status | proxy:restart | proxy:stop`; `npm run sync` / `npm run sync:dry`
- Health: `curl http://localhost:8081/health`; logs: `proxy.log`
