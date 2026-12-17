# Unified Free Model Proxy for Claude CLI, Cline & Codex CLI

A zero-dependency Node.js proxy server that routes Anthropic Messages (**Claude CLI / Claude Code**), OpenAI Chat Completions (**Cline**), and OpenAI Responses (**OpenAI Codex CLI**) requests to **OpenRouter** and **TokenHarbor** free-tier models with automatic failover, SWE-first prioritization, and multi-batch recovery.

<p align="center">
  <img src="assets/claude_cli.png" alt="Claude CLI with Free Model Proxy" width="100%" />
</p>

---

## Why Use This?

- **Zero Dropped Agent Loops**: Automatically intercepts rate limits (`429`) or server overloads (`503`) and cascades to the next best free model without breaking agent workflows.
- **Triple Protocol Support**: Exposes `/v1/messages` (Anthropic format with native SSE streaming and TokenHarbor translation for Claude Code), `/v1/chat/completions` (OpenAI format for Cline), and `/v1/responses` (OpenAI Responses API for Codex CLI).
- **Bypasses 3-Model Limits**: OpenRouter limits fallback arrays to 3 models per request; this proxy seamlessly handles 10+ models across sequential multi-batch retries.
- **Auto Mode Fast-Path**: Intercepts Claude Code's repetitive safety classifier checks (`claude-sonnet-5`), auto-approving in <20ms with 0 tokens to preserve free rate limits.
- **Zero External Dependencies**: Pure Node.js (v18+) using native `fetch` and streams—no `npm install` needed. Works identically on Windows, macOS, and Linux.

---

## Model Priority Cascades

The cascade is generated from OpenRouter's live model list by `scripts/sync-models.mjs` and written to `cascade.json` (git-ignored), which `router.mjs` loads at startup. If the file is missing or invalid, the router uses its built-in lists.

A model is kept only if it is free, text-in/text-out, supports tool calling, has at least 128k context, is at least 7B parameters, is not about to expire, and answers a small live test request. Pinned models (default `nvidia/nemotron-3-ultra-550b-a55b:free`, override with `SYNC_PINNED` in `.env`) go first, then models ordered by context length. `openrouter/free` is always appended as the safety net.

Flaky upstreams can be permanently kept out of the cascade with `SYNC_EXCLUDE` in `.env` (comma-separated model IDs). Models excluded this way are never admitted by sync, even when they pass the live test:

```env
SYNC_EXCLUDE=google/gemma-4-26b-a4b-it:free
```

**Upstream liveness guards (all endpoints).**

Free upstreams sometimes answer `200` and then send nothing but keep-alive pings. Before
this was handled, such a stream was piped straight to the client, so the client hung with no
way to fall back to the next model. Three guards now apply:

- **Header timeout** (`UPSTREAM_HEADER_TIMEOUT_MS`, default `20000`): the upstream must send
  response headers within this window, otherwise the candidate is skipped.
- **Content timeout** (`UPSTREAM_CONTENT_TIMEOUT_MS`, default `45000`): a streaming (`text/event-stream`)
  response is held back until it produces real content. A body made up only of SSE comments
  (`: OPENROUTER PROCESSING`), `{"type":"ping"}` pings, or `data: [DONE]` is treated as no
  content and the cascade moves on. The window is deliberately wider than the ~25s first-token
  latency seen on slow free reasoning models.
- **Idle timeout** (`UPSTREAM_IDLE_TIMEOUT_MS`, default `60000`): once a stream is committed,
  a mid-flight stall aborts the response instead of hanging the client forever.

Non-streaming (JSON) responses are never held back — they are piped straight through.

**Cascade order — Claude Code (Anthropic Messages):**
1. OpenRouter free models tried first (one at a time, in `cascade.json` order).
2. TokenHarbor free models tried second (`deepseek-v4.1-flash:free`, `deepseek-v4-flash:free`, `mimo-v2.5:free` — if `TOKENHARBOR_API_KEY` is set).
3. Exhaustion returns an error.

**Cascade order — Cline (OpenAI Chat Completions):**
1. TokenHarbor free models tried first (if `TOKENHARBOR_API_KEY` is set).
2. OpenRouter free models tried second, chunked into batches of up to 3 (see `chunkArray` in `router.mjs`).
3. Exhaustion returns an error.

**Cascade order — Codex CLI (OpenAI Responses `/v1/responses`):**
1. An explicit TokenHarbor model (`deepseek-*`, `mimo-*`) goes straight to TokenHarbor (if `TOKENHARBOR_API_KEY` is set), translated to and from chat/completions (`lib/responses-translate.mjs`). Only function tools are forwarded; other tool types and image inputs are dropped.
2. Otherwise OpenRouter free models are tried in batches of up to 3 (`cascade.json` order). `free-router` does not fall back to TokenHarbor here.
3. Exhaustion returns an error.

```
npm run sync:dry   # show the resulting cascade without writing
npm run sync       # write cascade.json and restart the proxy if the list changed
npm run test:models # live-test every cascade model on both endpoints
```

On Windows, the daily Scheduled Task `OpenRouterProxySync` (04:00) runs the sync.

---

## 🤖 1-Prompt Autonomous Agent Setup

If using an AI coding agent (**Claude Code**, **Cline**, **Codex CLI**, **Cursor**, **Antigravity**, **Roo Code**, etc.), paste this prompt into your agent to clone, install, configure, and launch the proxy automatically:

> **Agent Prompt:**
> 
> ```text
> If not already cloned, clone https://github.com/infomity/FreeModelsForClaude.git, set up the .env file from .env.example, start the background proxy service, and configure my coding tool to use it.
> 
> Critical Decisions — Before proceeding, ask me:
> 1. What is my OpenRouter API Key (sk-or-v1-...)? (Required for OpenRouter free models; prompt me to input it so it can be saved to .env)
> 2. Do I also have an optional TokenHarbor API Key (TOKENHARBOR_API_KEY)? (Skip if none)
> 3. Which client(s) should be configured: Claude Code, Cline, Codex CLI, or all?
> 
> Once I provide those answers:
> - Save the API key(s) to .env (and ensure PORT=8081).
> - Start the background proxy daemon using `node scripts/proxy.mjs start` (if your agent shell kills detached child processes on exit, run `node scripts/proxy.mjs run` as a managed background/daemon process instead).
> - Verify the service is healthy at http://localhost:8081/health.
> - Configure the requested client(s) by merging into existing config files (do not overwrite unrelated settings; resolve home cross-platform via `~`, `$HOME`, or `%USERPROFILE%`):
>   * Claude Code: Set ANTHROPIC_BASE_URL="http://localhost:8081", ANTHROPIC_AUTH_TOKEN="dummy", ANTHROPIC_API_KEY="", and ANTHROPIC_MODEL="free-router" under `env` in ~/.claude/settings.json or .claude/settings.local.json.
>   * Cline: Set API Provider to "OpenAI Compatible", Base URL to "http://localhost:8081/v1", Model ID to "free-router", and API Key to "dummy".
>   * Codex CLI: Add `[model_providers.free-router]` (`name = "Free Router Proxy"`, `base_url = "http://localhost:8081/v1"`, `wire_api = "responses"`) to ~/.codex/config.toml, and create ~/.codex/free-router.config.toml with `model_provider = "free-router"` and `model = "free-router"` (do not use legacy `[profiles.free-router]` in config.toml).
> - Run a non-interactive test prompt through each configured client to confirm free-tier routing is functional (for Codex CLI, close stdin and pass `--skip-git-repo-check`, e.g. `echo "" | codex exec --skip-git-repo-check -p free-router "Say hello in 3 words"`).
> ```

---

## Manual Quick Start

### 1. Initialize Configuration
```bash
npm run init        # or: node scripts/proxy.mjs init
```
Add your key(s) to `.env`:
```env
OPENROUTER_API_KEY=sk-or-v1-your-key-here
# TOKENHARBOR_API_KEY=your-tokenharbor-api-key-here  # Optional
PORT=8081
SAFETY_CLASSIFIER_MODEL=auto-approve
```

### 2. Start the Proxy
```bash
npm run proxy:start # or: node scripts/proxy.mjs start
```
The server listens at `http://localhost:8081/v1`.

---

## Client Configurations

### 1. Claude CLI (Claude Code)
Add to `~/.claude/settings.json` (or `.claude/settings.local.json` in your project):

```json
{
  "env": {
    "ANTHROPIC_BASE_URL": "http://localhost:8081",
    "ANTHROPIC_AUTH_TOKEN": "dummy",
    "ANTHROPIC_API_KEY": "",
    "ANTHROPIC_MODEL": "free-router"
  },
  "permissions": {
    "allow": ["Bash(*)", "Read(*)", "Write(*)", "Edit(*)", "Glob(*)", "Grep(*)"]
  },
  "allowDangerouslySkipPermissions": true
}
```

- `ANTHROPIC_MODEL: "free-router"`: Triggers proxy auto-cascading across free models.
- `ANTHROPIC_API_KEY: ""`: Prevents unwanted browser login attempts to Anthropic.
- `SAFETY_CLASSIFIER_MODEL=auto-approve`: Bypasses Claude Code's background `claude-sonnet-5` permission checks in `<20ms`, saving 100% of classifier API calls.

Test Claude CLI:
```bash
claude -p "Say hello in 3 words"
```

### 2. Cline (VS Code)
In **Cline Settings** -> **API Provider**:
- **API Provider**: `OpenAI Compatible`
- **Base URL**: `http://localhost:8081/v1`
- **API Key**: `dummy`
- **Model ID**: `free-router`

### 3. OpenAI Codex CLI
Add the provider to `~/.codex/config.toml` (or `%USERPROFILE%\.codex\config.toml` on Windows):

```toml
[model_providers.free-router]
name = "Free Router Proxy"
base_url = "http://localhost:8081/v1"
wire_api = "responses"
```

Create the profile file `~/.codex/free-router.config.toml` (newer Codex CLI rejects legacy `[profiles.*]` tables in `config.toml`):

```toml
model_provider = "free-router"
model = "free-router"
```

Test Codex CLI:
```bash
# macOS / Linux
codex exec --skip-git-repo-check -p free-router "Say hello in 3 words" < /dev/null

# Windows PowerShell
"" | codex exec --skip-git-repo-check -p free-router "Say hello in 3 words"
```

---

## Background Service & Autostart

Managed via cross-platform Node CLI (`scripts/proxy.mjs`):

| Command | Action |
| :--- | :--- |
| `npm run proxy:start` | Start in background with auto-restart supervisor |
| `npm run proxy:stop` | Stop background proxy and supervisor |
| `npm run proxy:status` | Check health, port status, and recent log lines |
| `npm run proxy:restart` | Restart the proxy |
| `npm run autostart:install` | Register proxy to boot on user login (Windows/macOS/Linux) |
| `npm run autostart:uninstall` | Remove autostart registration |

### Autostart Implementation
- **Windows**: VBS script in `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup`
- **macOS**: LaunchAgent plist in `~/Library/LaunchAgents`
- **Linux**: systemd user service in `~/.config/systemd/user`

---

## License

[MIT](LICENSE) © 2026 Md. Sazzad Hissain Khan

---

<p align="center">
  Made by Hissain with ❤️ for Developers
</p>