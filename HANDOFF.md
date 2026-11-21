# HANDOFF.md - openrouter (free-router proxy)

## Project overview
Zero-dependency Node proxy (`router.mjs`, port 8081) that serves a virtual model `free-router` and cascades through free models.
- Anthropic Messages endpoint (`/v1/messages`) for Claude Code (`ANTHROPIC_BASE_URL=http://localhost:8081`, `ANTHROPIC_MODEL=free-router`).
- OpenAI chat endpoint (`/v1/chat/completions`) for Cline; providers: OpenRouter + TokenHarbor.
- Not an MCP server. Keys live in `.env` (never commit).

## Current status (verified 2026-11-21 13:30 local)
- Repository: `main` branch clean and in sync with `origin/main` (`79eab23`).
- Proxy running healthy under supervisor on port 8081 (PID 10768), `/health` verified.
- Live validation verified:
  - Anthropic `/v1/messages` (200 OK via `free-router`, returned `nvidia/nemotron-3-ultra-550b-a55b:free`).
  - OpenAI `/v1/chat/completions` (200 OK via `free-router`, returned `nvidia/nemotron-3-ultra-550b-a55b:free`).
- Scheduled tasks verified:
  - `OpenRouterProxySync`: successfully ran at 04:00 (exit code 0, regenerated `cascade.json`).
  - `OpenRouterProxyWatchdog`: active and running every 5 min (exit code 0).
- Workspace: zero-dependency clean state (untracked `package-lock.json` and `node_modules` pruned).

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
