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

`service/src/transport/` depends on Web APIs and Zod. The host supplies authentication, a way to send signaling messages and the WebRTC implementation on each endpoint.

The following entry points serve clients that use a separate connection for each transfer.

| Entry        | Used by                              | Responsibility                                                                                                                                               |
| ------------ | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `center.ts`  | Cloudflare and self-hosted server    | `negotiate` handles client offers and answers. `connectPeers` coordinates two devices, including probes, fallback and cleanup.                               |
| `client.ts`  | Browser or another initiating client | `connectClient` takes an RTC factory, session ID, cancellation signal and request callback. It exchanges binary blocks and reports route changes.            |
| `session.ts` | Execution Node                       | One `PeerSession` per authorized handle serves incoming requests or initiates exchanges. The Node loads its native RTC implementation through `node/rtc.ts`. |

`pool.ts`, `multiplex.ts` and `device-pool.ts` support long-lived device connections. Each file uses its own authorized, ordered DataChannel with the existing binary block format. The receiver installs its handler before acknowledging the channel binding. File cancellation closes that channel. Either device can initiate a channel over an established Node-to-Node connection.

The browser preconnects when a workspace's device is online. It can use that connection from other workspaces on the same device. The centers share `server/core/browser-peers.ts` for the same-origin `/api/peer` endpoint. It checks the authenticated session and current workspace and device before authorizing a file channel. `X-Agent-Team-Peer-Client` identifies the page within the authenticated scope. Basic authentication and an open panel retain their existing shared access policies. Nodes advertise `peerPool: 1` and accept `peer_pool` signaling from their center. Older centers, Nodes and clients use the single-transfer entry points in the table.

Devices prefer direct connections. The pool starts TURN on link failure or when an active transfer has waited 900 ms for the direct connectivity check after SDP preparation. Only the winning link can bind a transfer. A speculative TURN failure leaves the direct check running. Idle prewarming alone does not trigger the race.

After 25 seconds without an active channel, relay connections are released. Direct connections are released on the device after ten minutes without a transfer. An initiator with an idle relay can try direct again between transfers, with a 300 ms budget while the relay remains usable. When a connection fails, a fresh channel can resume an authorized file from its last acknowledged block. The Node also expires a browser channel if its 20-second authorization lease is no longer renewed.

Each center creates an `iceProvider` from its own configuration. Only the center needs the long-lived TURN secret. The browser and device receive short-lived credentials after relay authorization. The standalone server and Worker coordinate connections without loading the native RTC library.

Consumers bind a channel to an authorized handle in the host adapter and recheck permission before sending application commands. Serialize requests within each channel and handle duplicate blocks when a path loses its reply. Close the channel when the handle expires. Consumers of the single-transfer entry points validate browser signaling with `negotiation` and supply their permission check to `connectPeers`.

File transfer uses this module through `server/core/transfer.ts`, `workspace/peer-copy.ts`, `node/file-peer.ts` and the browser's `panels/peer-transfer.ts`. File permissions, offsets, duplicate receipts, checksum verification and disk writes stay in the adapters. See [distributed hosts](distributed-hosts.md) for TURN configuration.

## Portable library

In Node-only mode, `node/library/source.ts` validates requests and filters responses. Its `Library` opens the same `workspace/local.ts` implementation that the local server uses for projects, history and workspace lifecycle. The library uses just the local host. It does not start a center, create a second set of device monitors or open a browser listener. Git polling follows the center subscription.

The Node owns its portable workspaces, messages, board, notes and uploads. A center keeps a cache for browsing and forwards writes to the owning Node. The Node can switch centers without moving the library. Reconnecting uses the library identity, while session restoration stays with the local agent adapter. The existing config, workspace files and SQLite layouts stay in place.

## Platform code

The harness engines in `yoke/src/drivers/` use shared ACP, MCP and update modules. Keep harness subprocesses, process group discovery and IPC addressing in `yoke/src/platform/`. Windows uses the MSYS group handshake and Linux discovers running groups through `/proc`. Each driver locates its own executable. The adapters in `service/src/node/session/` use yoke's compatibility entry and supply panel-specific permissions and tool display. The service's own private file permissions and MSYS or WSL path helpers live in `service/src/node/platform/`. See [yoke](../yoke/README.md).

## Verification

Run `npm test -w service -- --maxWorkers=1` for the service tests and recorded transcripts. The architecture tests use esbuild's import graph to check the Node and both centers. `npm run cf:verify` runs the Worker tests and a dry run. See [distributed hosts](distributed-hosts.md) for configuration and [Cloudflare](../cloudflare/README.md) for deployment.
