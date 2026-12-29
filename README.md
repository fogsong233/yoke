# Yoke

A self-hosted panel for running a team of coding agents. Each project has a
long-lived **lead** you plan the work with; when you decide on something, the
lead starts **workers** in the repository or a git worktree, and every one of
them is a conversation you can open and join — from a browser, or from a phone
where the panel installs as a home-screen app.

It drives the agent CLIs you already have: **Claude** through
`@anthropic-ai/claude-agent-sdk` and **Codex** through `codex app-server`,
and **Cursor**'s agents (Composer, Gemini, Grok, ...) through `@cursor/sdk`,
whose agent loop runs inside the server against Cursor's hosted models.
There is no model of its own here; this is the orchestration and the UI around
them.

## How the team works

- **Projects and leads** — a project is a repository with a lead session. You
  talk the work over with the lead; it starts worker sessions with a
  complete, self-contained task through the panel's own MCP tools, in the
  repository or one of a few worktrees it reuses rather than making one per
  session. It never starts work you did not ask for.
- **Autonomous workers** — a worker decides what it can itself and asks you,
  in its own session, what is yours to decide. A dot in **Sessions** flags
  conversations that need attention. When the task is done it reports to the lead with
  `finish_task`; `report_progress` is only for news that changes the lead's
  plans. The lead steps back: it does not relay, chase or poll.
- **Isolated workers** — for one self-contained task the lead can start a
  worker that sees its own task and nothing else of the project: only
  `report_progress`, `finish_task` and `current_task`, no board, notes,
  issues, history or other sessions.
- **An objectives board** — objectives with tasks, decisions and dependencies,
  kept current by the workers as they go and read by the lead to talk things
  over with you. A list by area and a dependency graph; each objective is a
  TOML file under `.agent-team/projects/`, editable by hand, with the
  project's notes beside it.
- **A shared, searchable history** — every message, thinking block, tool call
  (input, output and how long it ran) and subagent run of every session is
  stored in `history.db`. Leads and workers search it like grep
  (`search_history`, `read_entry`, `read_session`) and query it with
  read-only SQL (`query_history`): counts, grouping, one tool's calls across
  sessions.
- **Across projects** — leads message each other's projects
  (`list_projects`, `message_project`).
- **Surviving restarts and limits** — a turn a server restart cut off is
  carried on by the panel itself; a turn stopped by the five-hour limit is
  retried after the window resets; a weekly limit on the default account
  fails over to another configured account.
- Leads and workers write to you in Simplified Chinese (code, identifiers
  and commits stay English); the instruction is in
  `server/core/project/tools.ts`.

## The panel

- **[Yoke Desktop](docs/desktop.md)** packages Studio, Node.js and the execution
  adapters for Windows and Linux. Pair with a center or create a local one.
  Sharing the [desktop](docs/desktop-control.md) is opt-in.
- **[Studio](frontend/webview/README.md)** — switch between **Workspace** and an
  agent at the top to follow its work. Return to **Workspace** to pick up your
  own layout. Search, pin and revisit projects from the project list. Choose
  Dark or Light under **Settings → Appearance**.
- **Workspaces** — a folder plus the agents working in it, project or not.
  Each agent keeps a separate session, so two agents in the same repo do not
  share context.
- **Execution trajectory** — expand individual steps to inspect reasoning,
  tool results and subagents. Open a full command log in a Trace tab. Long
  conversation histories load in pages.
- **Files and Sessions** — drag the panel handles to stack the panels, put
  them side by side or merge them. Switch **Files** to **Changes** for Git
  diffs. Open the usage bar at the bottom for account limits, reset times and
  device CPU and memory readings.
- **Tab groups** — open conversations, files, diffs, boards, tasks, plugin
  views and live screens together. Drag a tab to a group's edge to split it
  or to its center to join it. Double-click the tab bar to maximize or
  restore a group. Each project keeps its layout and each chat keeps its draft.
- **Devices** — browse shared folders, view screens and take control when
  authorized. Uploads, downloads and cross-device agent deliveries prefer
  WebRTC. See [direct connections and TURN](docs/distributed-hosts.md#直连与-turn-配置)
  to configure a relay.
- **Run state per agent** — idle, working, waiting on background work, or
  sleeping until a scheduled wake-up. The context figure is the size of the
  turn's last request against the model's window (Cursor reports none), not
  a running total. A message to a working Codex agent goes into its running
  turn.
- **Slash commands** handled by the panel itself, on top of whatever the
  Claude CLI offers: `/effort <level>`, `/fast [on|off]` (Claude fast mode /
  Codex priority tier / a Cursor model's `fast` parameter), `/goal <objective>` (Codex goals: the agent keeps
  working toward it across turns; `/goal clear` ends it), `/context`,
  `/usage`. The CLI's own command list is remembered across restarts.
- **Scheduled wake-ups** — an agent can put itself to sleep and come back
  later; the banner says what it is waiting for and when it returns.
- **Git awareness** — branch, dirty count and open PRs per folder.
- **Search** across workspace messages from **Quick open → Search message history**.
- **Mobile UI** — installable PWA, safe-area aware, composer pinned above
  the keyboard. Coming back from the background re-syncs the open transcript
  and replaces a socket the phone silently dropped, so a turn that finished
  while the screen was off shows as finished. Web UI uses system fonts and ships
  Sarasa Mono SC as a monospace fallback.
- **Housekeeping** — workspaces idle past `archive_after_days` are archived:
  history leaves memory (still on disk) and idle CLI processes shut down.
  Sending a message restores them.

## Requirements

- Node.js 26+ (the history is stored with `node:sqlite`)
- [`claude`](https://docs.claude.com/en/docs/claude-code/overview) on `PATH`, if
  you use Claude
- A [Codex](https://developers.openai.com/codex/cli) login, if you use Codex
  (`npx codex login` in the repository runs the bundled CLI)
- For Cursor models, a Cursor API key (`[cursor]` below); the SDK is an npm
  dependency, nothing to install on `PATH`

Codex defaults to the version of `@openai/codex` pinned in `avionics/package.json`.
Avionics auto-updates only `managed` installations in its own version slots.
`system` CLI installations are updated by the operator or their package manager.
To use an existing installation, set `AGENT_TEAM_CODEX_BIN` to the absolute
path of its native executable (`codex.exe` on Windows) before running Pixi.
The app-server protocol can change between versions.

[Pixi](https://pixi.sh) manages Node and npm on Linux x64 and Windows x64.
Use a Pixi release that reads lockfile v7 (tested with 0.86). With an older
installation, prefix commands with `pixi exec --spec "pixi=0.86" --`, for
example `pixi exec --spec "pixi=0.86" -- pixi run setup`.

## Getting started

```sh
git clone https://github.com/16bit-ykiko/agent-team.git
cd agent-team
pixi install --locked
pixi run setup
```

Copy `config.example.toml` to `config.toml` and replace the example password
and session secret before starting the panel. For Codex, run the panel as
the user who signed in to Codex. The bundled CLI uses that user's Codex home
unless `CODEX_HOME` overrides it. To use Codex for new project leads and
workers, set the following in `config.toml`:

```toml
[projects]
model = "gpt-6.3-astra"
effort = "medium"
```

`pixi run smoke-codex gpt-6.3-astra medium` sends one real prompt using
your account. `pixi run serve` builds and starts the panel on port 9800.
Run setup again after switching operating systems because npm installs
platform-specific binaries. On Windows, agy's background commands and the
VS Code Remote CLI use MSYS2 Bash. Put MSYS2's `bash`, `kill`, `ps` and `cat`
on `PATH`. Stopping agy commands also uses PowerShell CIM. File permissions
use Windows ACLs via Node's experimental `node:ffi` API.

To use Qoder CN, install Qoder CLI CN on the session host and run
`qodercn login` under the account running the panel. If the service cannot find
`qoderclicn` on its PATH, set `QODERCLI_PATH` to the absolute executable path.
Choose Qoder CN in the model picker. Open the usage bar to see plan Credits.
The reading refreshes every five minutes while a Qoder agent is present.
Use `/usage` for a fresh reading.

New and resumed Qoder sessions can edit files and run shell commands without
interactive approval, with the permissions of the account running the Node.
Use a dedicated account if you need to limit access to the machine.
Only enable this on a private panel where all sessions are authorized
to use the signed-in account.

On Linux, keep the workspace on a filesystem that supports Unix permissions
and sockets. The deployment scripts target Linux. VS Code Remote can discover
Unix sockets automatically. On Windows, provide a live named pipe through
`VSCODE_IPC_HOOK_CLI` and install the VS Code Remote CLI.

### Build and run by role

Use Node.js 26 or newer and run `npm ci` once at the repository root. Run the
following commands there. For an [installation with a bundled runtime](docs/install.md),
choose a program directory and a data directory during setup.

All local roles select a configuration file in this order. An explicit
`--config <file>` or `--data-dir <directory>` takes priority, followed by
`YOKE_CONFIG`, `YOKE_DATA_DIR`, `AGENT_TEAM_BASE_DIR`, then the user's
`bootstrap.toml` pointer. Without a selection, source builds use
`./config.toml` and installed apps use the user's application data directory.
The pointer stores only the absolute `config_path`. Relative `[storage]`
paths resolve from that file's directory. The configuration stays in place
when `yoke data migrate` moves the runtime data. Stop the service first.

| Role                      | Build                    | Run                    | Output                                                      |
| ------------------------- | ------------------------ | ---------------------- | ----------------------------------------------------------- |
| Execution Node            | `npm run build:node`     | `npm run start:node`   | `dist/node/`                                                |
| Standalone server with UI | `npm run build:server`   | `npm run start:server` | `dist/server/`                                              |
| Frontend                  | `npm run build:frontend` | `npm run dev:frontend` | `dist/webview/`                                             |
| Cloudflare center with UI | `npm run build:cf`       | `npm run deploy:cf`    | `.agent-team/cloudflare/`                                   |
| Combined                  | `npm run build`          | `npm start`            | `dist/server.js`, `dist/history-worker.js`, `dist/webview/` |

For separate processes, use [the two configuration examples](docs/distributed-hosts.md).
To deploy a copied `dist/node/`, run `npm ci --omit=dev` there before `npm start`.
A copied `dist/server/` needs only Node.js.
Enable only the matching role in each data directory. The combined entry
still supports both roles and existing configurations. To run the frontend
alone, append `?mock` to the Vite URL. The dev server reads source files directly.

The [Cloudflare release command](server/cloudflare/README.md) verifies the clean
revision at `origin/main` and pushes a new release tag for GitHub Actions.
Use `npm run deploy:cf -- --dry-run` to build and test locally without pushing.

### Development

```bash
pixi run dev-webview         # Vite dev server with HMR
pixi run check               # tsc (strict) + ESLint + prettier, zero tolerance
pixi run test                # service + webview (vitest)
pixi run fmt                 # prettier
```

To try Studio locally, use a fresh base directory and an unused port. The
demo seeds a project with a lead, workers, history and a board. It leaves all
sessions idle. Run these commands after `npm run build`.

```bash
npm run demo -- .agent-team/dev
cp config.example.toml .agent-team/dev/config.toml
AGENT_TEAM_HOST=127.0.0.1 AGENT_TEAM_PORT=9801 node dist/server.js --config "$PWD/.agent-team/dev/config.toml"
```

CI (`.github/workflows/ci.yml`) runs `check`, `test` and `build` on every push
and pull request. Agent-facing project rules live in `.claude/CLAUDE.md`, with
task-specific playbooks under `.claude/skills/` (deploy, capture-sdk,
stream-debug, add-model, review).

Every backend's event mapping is tested against recorded real interactions
(`node/tests/snap/{claude,codex,cursor,agy,qoder}/`): each fixture is a script (`<name>.ts`,
which also states what it verifies), the recording it produced
(`<name>.jsonl`) and the transcript the replay pins (`<name>.snap.md`).
`npm run capture -- <backend> <name>` records a fixture with your own login;
`npm run summarize -- <file.jsonl>` prints one line per frame. When a CLI
changes shape, re-record rather than guess.

## Configuration

[设备、工作台与统一权限](docs/device-workbench.md) 介绍 Linux、Windows 和 Android 的接入方式、浏览器会话、跨设备协作和审批。

[分布式执行与设备注册](docs/distributed-hosts.md) 包括纯中心、纯执行设备和本机两种角色同时启用的配置。使用 Workers 托管中心时，参见 [Cloudflare 部署、版本标签与功能范围](server/cloudflare/README.md)。

Everything lives in `config.toml` (gitignored — `config.example.toml` is the
template). Accounts, providers and presets reload live on change; the port and
the auth cookie secret need a restart.

```toml
[auth]                       # omit the section to disable auth entirely
username = "agent"
password = "..."             # compared in plain text; use a long random one
session_secret = "..."       # openssl rand -hex 32
max_age_days = 30

[workspace]
archive_after_days = 14      # 0 disables archiving

[hosts.local]
label = "Local"
type = "local"

[accounts.work]              # extra Claude accounts, picked per agent
oauth_token = "sk-ant-oat01-..."   # from `claude setup-token`

[providers.deepseek]         # any Anthropic-compatible endpoint
api_key = "..."
base_url = "https://api.deepseek.com/anthropic"

[projects]                   # what new leads (and workers started without a model) run on
model = "cursor/gemini-4-argon"   # any model in the picker; Opus 5.5 when unset
effort = "high"

[cursor]                     # the cursor/ models
api_key = "..."              # a Cursor user or service account key, billed to its plan

[browser]                    # optional: live Chrome via bundled chrome-devtools CLI (see docs/browser-control.md)
# socket = "~/.cache/agent-team/cdp.sock"   # remote Linux <- SSH -R <- macOS (browser-bridge.mjs)
```

A provider name must be a prefix of the model ids routed to it, so
`[providers.deepseek]` serves `deepseek-v4-pro`.

### Environment

| Variable                       | Default   | Meaning                                     |
| ------------------------------ | --------- | ------------------------------------------- |
| `AGENT_TEAM_PORT`              | `9800`    | HTTP + WebSocket port                       |
| `AGENT_TEAM_HOST`              | `0.0.0.0` | Address the server listens on               |
| `AGENT_TEAM_BASE_DIR`          | cwd       | Fallback directory containing `config.toml` |
| `AGENT_TEAM_WEB_DIR`           | bundled   | Where the built UI is served from           |
| `AGENT_TEAM_DEBUG`             | unset     | `1` logs raw CLI payloads                   |
| `AGENT_TEAM_CLAUDE_EXECUTABLE` | the SDK's | The `claude` binary Claude sessions run     |

State (workspaces, `history.db` and its search index, projects and their
boards, debug snapshots) lives under `.agent-team/` in the base directory.

## Available models

The model list is maintained by hand in
[`avionics/src/models.ts`](avionics/src/models.ts) — ids, labels, backend,
which reasoning-effort levels each one accepts, the default effort, for
Codex the context window and fast service tier, and for Cursor the model
parameters effort and fast mode are sent as. Adding a model means adding
an entry there **and** making sure the CLI on your `PATH` is new enough to
know the id.

A `[1m]` suffix selects the large context window: for Claude it is part of
the model id the CLI accepts; for Codex (`gpt-6-astra[1m]`, `gpt-5.6-*[1m]`)
the id is stripped and the 872K window is set through `model_context_window`.
The numbers come from `~/.codex/models_cache.json`.

Cursor models are `cursor/` + the id in Cursor's catalog
(`Cursor.models.list()`, which also lists each model's parameters and
default variant); the prefix keeps them apart from the Claude and GPT ids
that catalog shares.

Agent identities (name, avatar, colour) are presets in `wire/src/presets.ts`.
Architect, Builder, Reviewer and Explorer use geometric badges. Saved built-in
avatar paths also resolve to badges in avatar views. Bloom renders its animated
sprites.

## Running it as a service

`scripts/start-server.sh` builds a `PATH` that works under systemd. A user unit
is enough:

```ini
[Service]
ExecStart=%h/workspace/agent-team/scripts/start-server.sh
Restart=always
```

If you expose it beyond localhost, put it behind TLS and keep `[auth]` on —
agents here run with full filesystem access to the folders you give them.

To redeploy from inside a session — an agent working on this repo cannot
restart the server mid-turn without killing itself —
`scripts/deploy-deferred.sh [seconds]` builds and restarts after a delay,
detached from the caller; it logs to `~/.cache/agent-team-deploy.log`.

## Layout

[项目结构与依赖](docs/architecture.md) covers feature entry points, package boundaries and build targets. See the [device and workspace guide](docs/device-workbench.md) for setup and permissions. The [device kernel](wire/rust/README.md) shares decisions across runtimes. The [agent performance notes](docs/agent-performance.md) cover dispatch and tool costs.

```
avionics/         standalone multi-harness drivers
wire/
  rust/           device, session and transfer state machines compiled to Wasm and Android JNI
  src/            protocol schemas, Channel, P2P primitives and generated kernel bindings
node/             execution, sessions, browser and desktop drivers, transport and files
  desktop-native/ native desktop capture, input and WebRTC video
server/
  core/           shared center, projects, workspaces, permissions, surfaces and transfers
  local/          self-hosted center, local workspaces and filesystem adapters
  cloudflare/     Worker and Durable Objects using the shared center
frontend/
  webview/        Studio UI (React and Vite)
  desktop/        Tauri setup, tray, updates and bundled runtime
  android/        native Android client and execution node
scripts/         start script, deferred deploy, Mac->Linux browser bridge, SDK capture +
                 smoke tests, demo seed, font and file-icon import
skills/          skills bundled for agent sessions (browser-control)
.claude/CLAUDE.md project rules for agents
.claude/skills/  task-specific playbooks for agents
```

## License

[Apache-2.0](LICENSE)
