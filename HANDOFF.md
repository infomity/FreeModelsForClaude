# HANDOFF.md - openrouter (free-router proxy)

## Project overview
Zero-dependency Node proxy (`router.mjs`, port 8081) that serves a virtual model `free-router` and cascades through free models.
- Anthropic Messages endpoint (`/v1/messages`) for Claude Code (`ANTHROPIC_BASE_URL=http://localhost:8081`, `ANTHROPIC_MODEL=free-router`); cascade order: OpenRouter free models first → TokenHarbor free models (`deepseek-v4.1-flash:free`, `deepseek-v4-flash:free`, `mimo-v2.5:free`) second, if `TOKENHARBOR_API_KEY` is set. TokenHarbor requires Anthropic↔OpenAI message translation (see `anthropicToOpenAIPayload` / `pipeOpenAIToAnthropicStream`).
- OpenAI chat endpoint (`/v1/chat/completions`) for Cline; cascade order: TokenHarbor free models first → OpenRouter free models (batches of up to 3) second.
- OpenAI Responses endpoint (`/v1/responses`) for OpenAI Codex CLI (`~/.codex/config.toml` or profile `free-router.config.toml`); providers: OpenRouter for `free-router` and OpenRouter ids; explicit `deepseek-*`/`mimo-*` go to TokenHarbor through `lib/responses-translate.mjs` (added 2026-12-18; function tools only; verified on the OCI VM with curl and `codex exec`).
- Not an MCP server. Keys live in `.env` (never commit).
- Gemini passthrough (added 2026-12-06, committed 2026-12-07, in `router.mjs`: `routeGemini`/`forwardToGemini`/`geminiCatalog`): POSTs to `/v1/messages`, `/v1/responses`, `/v1/chat/completions` whose `model` is `gemini-api-harness` or `gemini-*` are forwarded verbatim to the api2harness proxy (`API2HARNESS_URL`, default `http://127.0.0.1:8917`; `API2HARNESS_ENABLED=0` disables). `/models` and `/v1/models` append api2harness's models (30s cache, last-known list kept if it is down; provider label `Gemini`). `/health` shows `providers.gemini`. Everything else follows the original handlers (body is buffered and replayed). Key rotation/tier fallback/429 handling stay in `../api2harness`; if 8917 is down, gemini requests get a 502 (`api2harness unreachable`). Verified 2026-12-06: throwaway instance on 8099 (discovery, gemini chat/completions + messages 200, bad-JSON replay reaches original handler), then 8081 restarted; free-router chat/completions still 200. Use via Claude Code: `ANTHROPIC_MODEL=gemini-api-harness` against 8081.

## Current status (verified 2026-11-29 local)
- Repository: `main` at `73ea0ad`, in sync with `origin/main` (`git@github.com:infomity/FreeModelsForClaude.git`). Includes `/v1/responses` support for Codex CLI, refreshed fallback lists, `test-all-models.mjs` reporting fix, and updated `README.md` (new repo URL, Codex CLI `free-router.config.toml`, TokenHarbor setup).
- Proxy running healthy under supervisor on port 8081, `/health` verified.
- Live validation verified (2026-11-29):
  - Claude Code (`claude -p "Say hello in 3 words"`): 200 OK via `free-router` (exit 0).
  - Codex CLI (`codex exec --skip-git-repo-check -p free-router "Say hello in 3 words"`): 200 OK via `free_router_proxy` / `free-router` (exit 0).
  - Cascade sweep (`node scripts/test-all-models.mjs`): 20/24 reachable; all 6 TokenHarbor checks passed (`deepseek-v4.1-flash:free`, `deepseek-v4-flash:free`, `mimo-v2.5:free`); 4 transient upstream 429s (`google/gemma-4-31b-it:free` on both endpoints, `particle-ai/particle-1:free` on `/v1/messages`, `baidu/ernie-5.5-flash-preview:free` on `/v1/chat/completions`).
  - `google/gemma-4-26b-a4b-it:free` remains excluded from cascade via `SYNC_EXCLUDE`/hardcoded set in `scripts/sync-models.mjs`.
- Scheduled tasks verified:
  - `OpenRouterProxySync`: active (regenerates `cascade.json`).
  - `OpenRouterProxyWatchdog`: active and running every 5 min.
- Workspace: zero-dependency clean state.

## Repository hygiene (verified 2026-11-28)
- Branches: `main` only. `chore/refresh-fallback-lists` and `feat/tokenharbor-unified-proxy`
  were reviewed, confirmed fully merged into `main` (zero unique commits), and deleted.
  Both were local-only; neither was ever pushed. Any deleted tip remains recoverable from
  `main`'s history (`git branch <name> <sha>`).
- Tags: none. Stashes: none. Worktrees: one (`main`). Submodules: none. Packed refs: none.
- `git remote prune origin --dry-run`: no stale remote-tracking refs.
- `git gc --prune=now` run: 3 unreachable blobs pruned (two superseded `test-all-models.mjs`
  revisions, one superseded `HANDOFF.md`), 122 objects repacked into a single 102 KiB pack.
  `.git` shrank 503 KB -> 209 KB. `git fsck` clean; HEAD, all 25 commits and every tracked
  file verified intact afterwards.
- Removed 4 stale `router_test*.log` files (Nov 21 debug output from an abandoned
  connection-pooling experiment - see item 3 under Open items). They were untracked and
  matched the `*.log` ignore rule, so the repo was never affected; this was working-dir
  tidying only.

## Technical context & Code map
- `router.mjs` - server, cascades, catalog, `cascade.json` loader.
  - Anthropic↔OpenAI translation helpers (for TokenHarbor on `/v1/messages`): `anthropicToOpenAIPayload`, `openAIToAnthropicMessage`, `pipeOpenAIToAnthropicStream`.
- `scripts/sync-models.mjs` - auto-sync free models list; honors `SYNC_EXCLUDE` (comma-separated IDs) plus a hardcoded `EXCLUDED` set for flaky upstreams.
- `scripts/test-all-models.mjs` - live-tests every cascade model on both endpoints (`npm run test:models`).
- `scripts/proxy.mjs` - start/stop/restart/status/run, autostart installers.
- `lib/env.mjs` - .env loader.
- `lib/responses-translate.mjs` - Responses <-> chat/completions translation for TokenHarbor on `/v1/responses`.

## Next actions / Open items
1. Optional: re-enable `google/gemma-4-26b-a4b-it:free` once its upstream stops rate-limiting (remove from `EXCLUDED` in `scripts/sync-models.mjs`, run `npm run sync`).
2. ~~Refresh the hardcoded fallback lists in `router.mjs` from the current `cascade.json`.~~ Done 2026-11-28: `ANTHROPIC_FALLBACK_MODELS`, `OPENROUTER_FALLBACK_MODELS` and `MODEL_CATALOG_BASE` now mirror cascade.json (verified by booting the router without cascade.json on a spare port). The unused `HARDCODED_ANTHROPIC` / `HARDCODED_OPENROUTER` constants in `scripts/test-all-models.mjs` were removed in the same pass.
3. If re-attempting connection pooling or circuit breakers in the future, avoid passing npm `undici` agents to native `fetch`, fix circuit breaker unblock logic in `selectBestModels`, and pass `res` properly.

## Runbook
- `npm run proxy:status | proxy:restart | proxy:stop`; `npm run sync` / `npm run sync:dry`
- Health: `curl http://localhost:8081/health`; logs: `proxy.log`
