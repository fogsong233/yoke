# agent-team — Project Guide

A self-hosted panel that runs Claude (via `@anthropic-ai/claude-agent-sdk`), Codex (via `codex app-server`, the binary of the pinned `@openai/codex`), Cursor (via `@cursor/sdk`, its agent loop in the server's own process) and agy (Google's Antigravity CLI, via its ACP server `agy acp`, the user's own install and Google login) agents in per-folder workspaces. `avionics/` holds the harness library, `wire/` the protocol, `node/` the execution node, `server/` the centers, and `frontend/` the Studio, Desktop and Android clients.

Detailed knowledge lives in skills — load them from `.claude/skills/` at the moments their descriptions state, don't work from memory:

- **deploy** — before building, restarting, or checking the production server. You are usually running _inside_ that server.
- **capture-sdk** — the snap fixtures (`node/tests/snap/`): whenever behaviour depends on what the Claude CLI, `codex app-server`, the Cursor SDK or `agy acp` actually emits. Record first, then code.
- **stream-debug** — before touching the event pipeline (`avionics/src/drivers/claude/session.ts` → `server/core/workspace/workspace.ts` → `frontend/webview/src/state/stream.ts` → `frontend/webview/src/chat/`): frame semantics and the event model.
- **add-model** — before adding or renaming a model in `avionics/src/models.ts`.
- **review** — before committing anything non-trivial: independent reviewer subagents, findings verified before fixes.

## Hard Rules

- **Never add `"type": "module"` to the root `package.json`.** `dist/server.js` is a CommonJS bundle; that flag makes it crash on start. ESM-only directories carry their own `package.json`.
- **Never restart, kill, or redeploy the production server directly.** It is `node dist/server.js` on port 9800, run by `agent-team-server.service` (systemd --user) or `~/.local/bin/agent-team-service` where there is no user bus, and the session running your request is one of its children. The only allowed path is `scripts/deploy-deferred.sh` (deploy skill), and only when the user asked for a restart in this turn.
- **Never skip, weaken, or `.skip` a failing test.** Fix the cause. Every UI change ships with a vitest test; every event-pipeline change is checked against the snap fixtures, and a `.snap.md` is only regenerated (`-u`) for diffs you can explain line by line.
- **Never guess the shape of an SDK stream.** If a fix depends on frame order or fields, capture the scenario (capture-sdk skill) and add the recording as a fixture.
- **Never start many real Claude/Codex/Cursor/agy sessions in a short time.** Captures and smoke tests hit the user's own account; bursts of sessions look like abuse and can get the account banned. Capture only the scenarios you need, one at a time, spaced out; never loop captures or run them in parallel.
- **Never push unverified code.** `npm run check && npm test && npm run build` locally before every push. Commit only when asked; push only when asked.
- **No ad-hoc string concatenation, `.replace()`, or string-comparison business logic — everything must be structured.** Keep driver/agent-specific normalization inside `avionics/` as typed fields (never scrape Markdown/JSON or hardcode driver tool names in `server/` or `node/`), and pass typed objects / discriminated unions / sealed classes across internal boundaries instead of formatting values into strings and re-parsing or string-matching them downstream.
- Never `pkill -f` a pattern that can match your own shell (the server command line, `codex app-server`, ...). Kill specific PIDs.

## Working Style

- Read the existing code path end to end before changing it: an event goes server session → workspace aggregation → WebSocket → client aggregation → renderer, and the server and client aggregations must agree (the replay test asserts it).
- Keep the layout the user has; restyle and add small structure, don't redesign. Cleaner and more modern, no clutter.
- Zero new comments by default. Add one only for a non-obvious why, an invariant nothing enforces, or an external quirk that cost real debugging. Never describe what changed.
- Apply cleanup instructions project-wide in one pass; grep for every occurrence.
- Small reversible changes: just do them. Protocol or persistence format changes, restarts, CI edits: confirm first.

## Layout

See [Architecture](../docs/architecture.md) for source ownership, dependency directions and build entries.

- `avionics/src/` contains standalone harness drivers and their model catalog.
- `wire/rust/` owns configuration source selection, device registration, reconnect, agent turns, peer framing and file transfer state machines. Update shared scenarios and rule vectors with Rust changes, then run `npm run build:kernel` for Wasm and TS/Kotlin declarations. See [device kernel](../wire/rust/README.md).
- `wire/src/` supplies protocol schemas, Channel, P2P transport and presets to the two centers, Node and Web. Android compiles the kernel directly via Gradle.
- `node/src/` owns device execution and harness adapters. `surface/` connects the `browser/` and `desktop/` drivers. `surface/` and `transfer/` use the device pool in `transport/` independently.
- `server/core/` shares `project/`, `workspace/`, `permissions/`, `surface/`, `search/`, `transport/` and `transfer/` across both centers. Tool binding belongs in `project/tool-permissions.ts`, policy evaluation in `permissions/policy.ts`. `server/local/` provides the self-hosted center and native storage. `server/cloudflare/` contains the Worker adapter.
- `frontend/webview/` contains the React client. See its [source map](../frontend/webview/README.md) for Studio, layout, devices, permissions and transfers. `frontend/android/` contains the native app.
- `node/tests/snap/` contains recordings and pinned transcripts. Each fixture is replayed through the real session adapter and both transcript aggregators.
- `scripts/` — `deploy-deferred.sh`; `browser-bridge.mjs` (zero-dep macOS→Linux SSH `-R` CDP bridge for Chrome 144+ `chrome://inspect/#remote-debugging`); `capture-sdk.ts` / `summarize-capture.ts` / `smoke-*.ts` run via `npm run capture|summarize|smoke:claude|smoke:codex|smoke:cursor|smoke:agy`; `seed-demo.ts` (`npm run demo -- <dir>`) fills an empty dev data dir with a demo project to try the UI on, starting no session; `import-issues.ts` (`npm run import-issues -- <list dir> <out dir> [<objectives dir>]`) turns a hand-kept markdown bug list (clice's `temp/issues/`) into issue files plus a report, reading the list only; `vscode-icons.ts` (`npm run vscode-icons -- <vscode-icons dir> <vscode>/resources/app ~/.vscode/extensions`) takes the vscode-icons extension's file and folder icons (SVGs into `frontend/webview/public/file-icons/`, which file gets which into `frontend/webview/src/panels/vscode-icons.json`); `sarasa-font.ts` (`npm run sarasa-font -- <dir with the SarasaMonoSC TTFs>`) cuts the bundled UI font into per-character slices under `frontend/webview/src/fonts/`

## Build, Check, Test

- Node ≥ 26 (the history is in `node:sqlite`), npm workspaces rooted at the repo top level — `npm ci` at the root. Tooling such as `npm run capture -- …` runs through `tsx`. The runtime entry points are bundled with esbuild.
- `npm run check` — root `tsc` (scripts + cross-package test), per-workspace strict `tsc`, ESLint (`typescript-eslint` recommendedTypeChecked + react-hooks), prettier. Zero tolerance; no `eslint-disable` except `react-hooks/exhaustive-deps` with a stated reason.
- `npm test` — Vitest across the five npm workspaces. `npm run cf:verify` runs the Worker dry-run and suites.
- `npm run build` — Vite bundle then esbuild server bundle into `dist/`. The Claude, Cursor and Qoder SDKs are `external` and the codex binary is found in `node_modules`: the server resolves them at runtime. `agy` is found on `PATH` or in `~/.local/bin`.
- CI (`.github/workflows/ci.yml`) checks and tests the workspaces, builds all three Node.js distributions, and verifies the Worker.

## Commits

Conventional style, lowercase, imperative: `fix: …`, `feat: …`, `test: …`, `chore: …`, `ui: …`, `docs: …`. One logical change per commit; mention the user-visible symptom in the subject when there is one.
