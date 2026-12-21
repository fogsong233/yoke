# Architecture

The execution node depends on `avionics/` for harnesses and `wire/` for shared contracts. Both centers and Webview depend on `wire/`. Avionics and Wire can be used independently. Wire uses platform-neutral JavaScript and Web APIs. Each host supplies its socket and WebRTC implementations.

| Module            | Entry                                    | Responsibility                                                                                 |
| ----------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Execution node    | `node/src/execution.ts`                  | Device connection, sessions, model discovery, quotas, browser, files and repository requests   |
| Local center      | `server/local/start.ts`                  | Standalone HTTP and WebSocket listener, authentication, device registration and SQLite storage |
| Cloudflare center | `server/cloudflare/worker.ts`            | Worker requests, Durable Object lifecycle and WebSocket hibernation                            |
| Frontend          | `frontend/webview/`, `frontend/android/` | Panel and Android execution client                                                             |

The two center adapters use `server/core/` for project management, workspace lifecycle, remote devices and history contracts. `server/local/` owns the native filesystem, repository, config.toml and portable workspace library adapters. `scripts/device-runtime.ts` supplies those adapters when assembling the standalone node. The portable node bundle includes its SQLite history worker.

`scripts/start-combined.ts` selects the configured role. Its local center receives a factory for the local node from `scripts/local-center.ts`. `scripts/start-node.ts` and `server/local/start.ts` enforce the standalone role flags.

Node uses the public `avionics` and `avionics/compat` APIs. Wire ships its model data with its protocol types. Node tests compare the data with `avionics/models`, and `npm run sync:wire-models` updates it when the harness catalog changes.

## Shared center

Both server adapters create `ServerCore` from `server/core/center.ts`. It prepares the initial view, merges device libraries, resumes work on reconnect and coordinates remote Git scans. The core owns the remote session proxy and library routing. Adapters provide workspace descriptions, publish updates and choose storage and attachment readers.

`wire/src/protocol/` defines the device channel, session events, host contracts, file queries and Git data. `server/core/workspace/workspace.ts` aggregates events. `server/core/project/manager.ts` implements project actions and authorization. The local project adapter supplies Git, file watchers and TOML storage. Cloudflare supplies its own project storage and routes repository operations to devices.

## Shared WebRTC transport

`wire/src/transport/` depends on Web APIs and Zod. The host supplies authentication, a way to send signaling messages and the WebRTC implementation on each endpoint.

The following entry points serve clients that use a separate connection for each transfer.

| Entry        | Used by                              | Responsibility                                                                                                                                                   |
| ------------ | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `center.ts`  | Cloudflare and self-hosted server    | `negotiate` handles client offers and answers. `connectPeers` coordinates two devices, including probes, fallback and cleanup.                                   |
| `client.ts`  | Browser or another initiating client | `connectClient` takes an RTC factory, session ID, cancellation signal and request callback. It exchanges binary blocks and reports route changes.                |
| `session.ts` | Execution Node                       | One `PeerSession` per authorized handle serves incoming requests or initiates exchanges. The Node loads its native RTC implementation through `node/src/rtc.ts`. |

`pool.ts`, `multiplex.ts` and `device-pool.ts` support long-lived device connections. Each file uses its own authorized, ordered DataChannel with the existing binary block format. The receiver installs its handler before acknowledging the channel binding. File cancellation closes that channel. Either device can initiate a channel over an established Node-to-Node connection.

The browser preconnects when a workspace's device is online. It can use that connection from other workspaces on the same device. The centers share `server/core/browser-peers.ts` for the same-origin `/api/peer` endpoint. It checks the authenticated session and current workspace and device before authorizing a file channel. `X-Agent-Team-Peer-Client` identifies the page within the authenticated scope. Basic authentication and an open panel retain their existing shared access policies. Nodes advertise `peerPool: 1` and accept `peer_pool` signaling from their center. Older centers, Nodes and clients use the single-transfer entry points in the table.

Devices prefer direct connections. The pool starts TURN on link failure or when an active transfer has waited 900 ms for the direct connectivity check after SDP preparation. Only the winning link can bind a transfer. A speculative TURN failure leaves the direct check running. Idle prewarming alone does not trigger the race.

After 25 seconds without an active channel, relay connections are released. Direct connections are released on the device after ten minutes without a transfer. An initiator with an idle relay can try direct again between transfers, with a 300 ms budget while the relay remains usable. When a connection fails, a fresh channel can resume an authorized file from its last acknowledged block. The Node also expires a browser channel if its 20-second authorization lease is no longer renewed.

Each center creates an `iceProvider` from its own configuration. Only the center needs the long-lived TURN secret. The browser and device receive short-lived credentials after relay authorization. The standalone server and Worker coordinate connections without loading the native RTC library.

Consumers bind a channel to an authorized handle in the host adapter and recheck permission before sending application commands. Serialize requests within each channel and handle duplicate blocks when a path loses its reply. Close the channel when the handle expires. Consumers of the single-transfer entry points validate browser signaling with `negotiation` and supply their permission check to `connectPeers`.

File transfer uses this module through `server/core/transfer.ts`, `server/core/workspace/peer-copy.ts`, `node/src/file-peer.ts` and `frontend/webview/src/panels/peer-transfer.ts`. File permissions, offsets, duplicate receipts, checksum verification and disk writes stay in the adapters. See [distributed hosts](distributed-hosts.md) for TURN configuration.

## Portable library

In Node-only mode, `server/local/library/source.ts` validates requests and filters responses. Its `Library` uses `server/local/workspace/local.ts` for projects, history and workspace lifecycle on the local host. Git polling follows the center subscription.

The Node owns its portable workspaces, messages, board, notes and uploads. A center keeps a cache for browsing and forwards writes to the owning Node. The Node can switch centers without moving the library. Reconnecting uses the library identity, while session restoration stays with the local agent adapter. The existing config, workspace files and SQLite layouts stay in place.

## Platform code

The harness engines in `avionics/src/drivers/` use shared ACP, MCP and update modules. Keep harness subprocesses, process group discovery and IPC addressing in `avionics/src/platform/`. Windows uses the MSYS group handshake and Linux discovers running groups through `/proc`. Each driver locates its own executable. Automatic updates apply only to `managed` slots. Avionics never rewrites `system` CLI installations. The adapters in `node/src/session/` use `avionics/compat` and supply panel-specific permissions and tool display. Private file permissions and MSYS paths live in `server/local/platform/`. The execution node's WSL browser discovery lives in `node/src/platform/`. See [Avionics](../avionics/README.md).

## Verification

Run `npm test` for all workspace tests or `npm test -w node -- --maxWorkers=1` for execution tests and recorded transcripts. The architecture tests check source imports, including type imports, and esbuild's bundle graph. `npm run typecheck -w server` checks both centers. The root type check also covers the integration tests that connect to the execution node. `npm run cf:verify` runs the Worker tests and a dry run. See [distributed hosts](distributed-hosts.md) for configuration and [Cloudflare](../server/cloudflare/README.md) for deployment.
