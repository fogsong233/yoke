# Backend layout

`service/src/runtime.ts` shares configuration, data paths and shutdown handling. The combined entry `service/src/index.ts` loads the enabled roles at runtime. The standalone entries `node/start.ts` and `server/start.ts` each start only their own role and refuse mismatched configurations. The combined server adapter in `server/local/server.ts` supplies the execution classes to `LocalCenter`. The standalone server bundles the same center without the SDKs.

| Role              | Entry                                            | Responsibilities                                                                                             |
| ----------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| Execution Node    | `service/src/node/execution.ts`                  | Outbound connection, device settings and metrics, sessions, repository operations, optional portable library |
| Local server      | `service/src/server/local/center.ts`             | HTTP and WebSocket listeners, local storage, authentication, host registration, browser connections          |
| Cloudflare server | `cloudflare/worker.ts` and `cloudflare/panel.ts` | Durable Object lifecycle, Worker requests, WebSocket hibernation, SQLite adapters                            |
| Frontend          | `webview/`                                       | UI and browser state, communicating with either server                                                       |

## Shared center

Both server adapters create `ServerCore` from `service/src/server/core/center.ts`. It prepares the initial view, merges device libraries, resumes work on reconnect and coordinates remote Git scans. The core owns the remote session proxy and library routing. Adapters provide workspace descriptions, publish updates and choose storage and attachment readers.

`protocol/` defines the device channel, session events, host contracts, file queries and Git data. `workspace/workspace.ts` aggregates events. `project/manager.ts` implements project actions and authorization. The local project adapter supplies Git, file watchers and TOML storage. Cloudflare supplies its own project storage and routes repository operations to devices.

## Shared WebRTC transport

`service/src/transport/` has three entry points. It depends on Web APIs and Zod. The host supplies authentication, a way to send signaling messages and the WebRTC implementation on each endpoint.

| Entry        | Used by                              | Responsibility                                                                                                                                               |
| ------------ | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `center.ts`  | Cloudflare and self-hosted server    | `negotiate` handles client offers and answers. `connectPeers` coordinates two devices, including probes, fallback and cleanup.                               |
| `client.ts`  | Browser or another initiating client | `connectClient` takes an RTC factory, session ID, cancellation signal and request callback. It exchanges binary blocks and reports route changes.            |
| `session.ts` | Execution Node                       | One `PeerSession` per authorized handle serves incoming requests or initiates exchanges. The Node loads its native RTC implementation through `node/rtc.ts`. |

Each center creates an `iceProvider` from its own configuration. Only the center needs the long-lived TURN secret. The browser and device receive short-lived credentials after relay authorization. The standalone server and Worker coordinate connections without loading the native RTC library.

To add a consumer, resolve the authorized handle in the host adapter, validate browser signaling with `negotiation` from `signal.ts` and route device commands to the matching session. Supply a permission check to `connectPeers` and recheck before sending application commands. Serialize calls per channel. A lost reply can trigger a retry on TURN, so the consumer must handle duplicate requests. Close the path and sessions when the handle expires.

File transfer uses this module through `server/core/transfer.ts`, `workspace/peer-copy.ts`, `node/file-peer.ts` and the browser's `panels/peer-transfer.ts`. File permissions, offsets, duplicate receipts, checksum verification and disk writes stay in the adapters. See [distributed hosts](distributed-hosts.md) for TURN configuration.

## Portable library

In Node-only mode, `node/library/source.ts` validates requests and filters responses. Its `Library` opens the same `workspace/local.ts` implementation that the local server uses for projects, history and workspace lifecycle. The library uses just the local host. It does not start a center, create a second set of device monitors or open a browser listener. Git polling follows the center subscription.

The Node owns its portable workspaces, messages, board, notes and uploads. A center keeps a cache for browsing and forwards writes to the owning Node. The Node can switch centers without moving the library. Reconnecting uses the library identity, while session restoration stays with the local agent adapter. The existing config, workspace files and SQLite layouts stay in place.

## Platform code

Keep process group discovery, child startup, IPC endpoint handling, private file permissions, executable resolution and MSYS or WSL paths under `node/platform/`. Windows uses the MSYS group handshake. Linux discovers running groups through `/proc`. Both use the same group lifetime and cancellation logic. Agent adapters live under `node/session/`.

## Verification

Run `npm test -w service -- --maxWorkers=1` for the service tests and recorded transcripts. The architecture tests use esbuild's import graph to check the Node and both centers. `npm run cf:verify` runs the Worker tests and a dry run. See [distributed hosts](distributed-hosts.md) for configuration and [Cloudflare](../cloudflare/README.md) for deployment.
