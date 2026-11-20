# HANDOFF.md - openrouter (free-router proxy)

## Project overview
Zero-dependency Node proxy (`router.mjs`, port 8081) that serves a virtual model `free-router` and cascades through free models.
- Anthropic Messages endpoint (`/v1/messages`) for Claude Code (`ANTHROPIC_BASE_URL=http://localhost:8081`, `ANTHROPIC_MODEL=free-router`).
- OpenAI chat endpoint (`/v1/chat/completions`) for Cline; providers: OpenRouter + TokenHarbor.
- Not an MCP server. Keys live in `.env` (never commit).

## Current status (verified 2026-11-20 ~18:00 UTC)
- Proxy running via supervisor (`scripts/proxy.mjs run`), `/health` OK, loads `cascade.json` (9 models incl. `openrouter/free`); real Anthropic-format request via `free-router` succeeded on Nemotron 3 Ultra.
- Auto-sync implemented: `scripts/sync-models.mjs` (fetch OpenRouter model list, filter free/text/tools/ctx>=128k/>=7B/not expiring, live-test, write `cascade.json`, `--restart` only if list changed). Router loader falls back to hardcoded lists if file missing/invalid.
- Scheduled Tasks: `OpenRouterProxyWatchdog` (logon + every 5 min, `watchdog.vbs`) and `OpenRouterProxySync` (daily 04:00, `C:\Users\Tasmia\.openrouter-proxy\sync.vbs`). Manual run of the sync task verified (exit 0, cascade.json regenerated). Note: task has "No start on batteries" (laptop may skip the run).
- README cascade section rewritten for the sync design.
- Git: auto-sync work committed and pushed (`feat: auto-sync free model cascade`). `cascade.json` is git-ignored. Git binary: `C:\Program Files\Git\cmd\git.exe` (not on PATH in the Desktop Commander shell).

## Important decisions
- Rank: pinned first (`SYNC_PINNED`, default `nvidia/nemotron-3-ultra-550b-a55b:free`), then context length desc, then newest. Popularity is not available via API.
- Never leave zero models; `openrouter/free` always appended as safety net.
- Hardcoded cascade arrays in `router.mjs` are now only the fallback; they contain 4 models no longer on the API (`poolside/laguna-xs-2.1`, `qwen/qwen3.8-27b`, `nvidia/nemotron-3-super-120b-a12b`, `inclusionai/ling-3.0-flash-sante`).

## Code map
- `router.mjs` - server, cascades, catalog, `cascade.json` loader.
- `scripts/sync-models.mjs` - model sync. `scripts/proxy.mjs` - start/stop/restart/status/run, autostart installers.
- `lib/env.mjs` - .env loader.

## Next actions
1. Optional: refresh the hardcoded fallback lists in `router.mjs` from the current `cascade.json`.
2. Optional: confirm the 04:00 scheduled sync fires on its own (check `Last Run Time` via `schtasks /query /tn OpenRouterProxySync /v /fo LIST`).
3. Optional: find what silently killed the supervisor earlier (suspect external `taskkill /IM node.exe`); watchdog covers it.

## Runbook
- `npm run proxy:status | proxy:restart | proxy:stop`; `npm run sync` / `npm run sync:dry`
- Health: `curl http://localhost:8081/health`; logs: `proxy.log`
