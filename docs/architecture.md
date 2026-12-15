# Backend layout

`service/src/index.ts` reads the configuration and loads one entry point. With a server enabled, the machine can also run agents locally. A machine configured only as a Node connects out to a center. The existing `dist/server.js` command works in either mode.

| Role              | Entry                                            | Responsibilities                                                                                             |
| ----------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| Execution Node    | `service/src/node/execution.ts`                  | Outbound connection, device settings and metrics, sessions, repository operations, optional portable library |
| Local server      | `service/src/server/local/server.ts`             | HTTP and WebSocket listeners, local storage, authentication, host registration, browser connections          |
| Cloudflare server | `cloudflare/worker.ts` and `cloudflare/panel.ts` | Durable Object lifecycle, Worker requests, WebSocket hibernation, SQLite adapters                            |
| Frontend          | `webview/`                                       | UI and browser state, communicating with either server                                                       |

## Shared center

Both server adapters create `ServerCore` from `service/src/server/core/center.ts`. It prepares the initial view, merges device libraries, resumes work on reconnect and coordinates remote Git scans. The core owns the remote session proxy and library routing. Adapters provide workspace descriptions, publish updates and choose storage and attachment readers.

`protocol/` defines the device channel, session events, host contracts, file queries and Git data. `workspace/workspace.ts` aggregates events. `project/manager.ts` implements project actions and authorization. The local project adapter supplies Git, file watchers and TOML storage. Cloudflare supplies its own project storage and routes repository operations to devices.

## Portable library

In Node-only mode, `node/library/source.ts` validates requests and filters responses. Its `Library` opens the same `workspace/local.ts` implementation that the local server uses for projects, history and workspace lifecycle. The library uses just the local host. It does not start a center, create a second set of device monitors or open a browser listener. Git polling follows the center subscription.

The Node owns its portable workspaces, messages, board, notes and uploads. A center keeps a cache for browsing and forwards writes to the owning Node. The Node can switch centers without moving the library. Reconnecting uses the library identity, while session restoration stays with the local agent adapter. The existing config, workspace files and SQLite layouts stay in place.

## Platform code

Keep process group discovery, child startup, IPC endpoint handling, private file permissions, executable resolution and MSYS or WSL paths under `node/platform/`. Windows uses the MSYS group handshake. Linux discovers running groups through `/proc`. Both use the same group lifetime and cancellation logic. Agent adapters live under `node/session/`.

## Verification

Run `npm test -w service -- --maxWorkers=1` for the service tests and recorded transcripts. The architecture tests use esbuild's import graph to check the Node and both centers. `npm run cf:verify` runs the Worker tests and a dry run. See [distributed hosts](distributed-hosts.md) for configuration and [Cloudflare](../cloudflare/README.md) for deployment.
