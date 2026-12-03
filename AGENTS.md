# AGENTS.md — guide for any AI working on Egent

Egent is a zero-dependency Node.js (≥20, ESM) autonomous agent for the owner of yasinkhodro.com (Persian car-brokerage site, PHP on cPanel). It runs on the owner's own computer, with a Persian RTL web panel and a terminal mode.

## Layout
- `bin/egent.js` — CLI: `web`, `run "<task>" [--yes]`, `setup`, `doctor`, default = terminal chat. Re-execs itself with `NODE_USE_ENV_PROXY=1` when `HTTPS_PROXY` is set.
- `src/config.js` — reads `.env` (own parser). `allowedRoots()` = folders file tools may touch (workspace, memory, profiles, SITE_REPO, EXTRA_ROOTS).
- `src/agent.js` — `Agent` class: model ↔ tool loop (max 250 steps), permission modes (`ask` / `auto-edit` / `auto`, tool `risk`: read|edit|exec|site, optional `readOnly(input)`), consecutive read-only calls run in parallel, history repair after a stop, context compaction (`maybeCompact`), sessions in `sessions/<id>.json`, file snapshots in `backups/files/`. Agent-level tools: `todo_write`, `remember`, `task` (sub-agent).
- `src/providers/` — internal message format is Anthropic-style content blocks (`text`, `image`, `pdf`, `tool_use`, `tool_result`). `anthropic.js` (streaming, prompt caching) and `openai.js` (any Chat Completions-compatible API) convert to/from it. `mock.js` is a scripted model for tests.
- `src/tools/` — each tool: `{ name, description, input_schema, risk, run(input, ctx) }`, returns a string or content blocks. `site.js` talks to the site's `api.php?r=<route>` with the admin session cookie (`sid`), header `x-req: 1`, and `x-method` for PUT/DELETE; data writes are read-modify-write on `api.php?r=data` with the version `v` (409 → retry) and a local backup before each write. Requests are serialized per client.
- `src/server.js` + `ui/index.html` — HTTP + SSE panel. POST endpoints need header `x-egent: 1`. Optional `UI_PASSWORD`.
- `profiles/yasin-khodro.md` — business rules injected into the system prompt. `memory/MEMORY.md` — long-term memory (git-ignored).

## Rules
- Keep it dependency-free (Node built-ins only). Keep the UI a single file.
- Never commit `.env`, `sessions/`, `backups/`, `workspace/`, `memory/MEMORY.md`, or font files.
- Add a tool = add it to a file in `src/tools/` and to `ALL_TOOLS` in `src/agent.js`; give it a correct `risk`. Add its Persian label to `TL` in `ui/index.html`.
- Run `npm test` (add `EGENT_TEST_SITE=http://127.0.0.1:8099 EGENT_TEST_USER=… EGENT_TEST_PASS=…` against a local `php -S` copy of the site to test the site tools).
- The owner writes Persian; user-facing text is short, warm Persian.
