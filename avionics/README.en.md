# Avionics

[简体中文](README.md)

Use one Node.js API for Claude, Codex, Cursor, agy, Qoder and custom ACP drivers. An application can choose a model when it opens a session, stream turns, resume the original session and manage concurrency. Each driver keeps its own login, tools and supported options.

## Try the local package

Use Node.js 26 or later. From this directory, run `npm install --workspaces=false` in a standalone checkout or `npm ci` from the workspace root. Run `npm run verify:package` here for a disposable TypeScript consumer that exercises a local ACP fixture, including resume, without an account or model calls. Run `npm pack --workspaces=false` to produce a local tarball. No registry release is required.

In a consumer directory, install the tarball and the provider you use. For example, use `npm install /path/to/avionics-0.1.0.tgz @openai/codex@0.177.3` and configure Codex login separately. Other optional peers are `@anthropic-ai/claude-agent-sdk`, `@cursor/sdk` and `@qodercn-ai/qodercn-agent-sdk`. The agy driver uses your installed CLI. A custom ACP driver can run with none of these SDKs installed. The `avionics/compat` entry is for hosts integrating native driver internals and its declarations can require the corresponding SDK types.

```ts
import { createAvionics } from "avionics";

const app = createAvionics({
  routes: { reviewer: { driver: "codex", model: "gpt-6.2-sol" } },
  scheduling: { concurrency: 4, perDriver: { codex: 2 }, maxQueued: 32 },
});
try {
  const session = app.open({ model: "reviewer", cwd: process.cwd() });
  const turn = await session.dispatch({ text: "Summarize this project." });
  for await (const event of turn) {
    if (event.kind === "text_delta") process.stdout.write(event.content);
  }
  const result = await turn.result;
  if (result.error) throw new Error(result.error);
  console.log(turn.state().tools, turn.metrics, session.state().usage);
} finally {
  await app.dispose();
}
```

### Selection and customization

- `createAvionics()` registers the five built-in drivers. Supply `drivers` to select a subset or register your own. Inspect `app.driver(id).capabilities` and `await app.driver(id).models()` before choosing settings. Availability depends on your installed dependencies and account.
- `open({ model, cwd })` resolves exact names in the built-in catalog or your `routes`. A route takes precedence. Unknown names fail before a process starts. Use `open({ driver, model, cwd })` to pass a driver-specific model ID directly. A custom driver requires a route or an explicit driver.
- Configure per-session `effort`, `fast`, environment, MCP servers and proxies. Use the driver’s model ID for `session.configure()`. Built-in drivers apply a new model, effort or fast mode to the live harness where the harness supports it, while goal, environment and system prompt changes restart it before the next turn. To change drivers, open a new session. `app.resume(session.snapshot(), { mcpServers })` keeps the resolved driver and model. Protect snapshots as private data. They can contain environment settings. Restore proxies and MCP bindings through launch options.
- `dispatch` queues work fairly across sessions and drivers. `session.send` starts immediately or fails if no slot is available. Use `dispatch(session, input, { signal })` to cancel an individual request.

### Turns, tools and approvals

Use `session.dispatch(input, { signal, cancellation: "interrupt" })` for a cooperative interruption with an abort fallback. This can preserve a connection to an ACP agent without session loading. Cancellation defaults to `"abort"`. A queued request is withdrawn before launch in either mode.

Built-in and ACP turns stop when no event arrives for `turnIdleTimeoutMs` while no tool, subagent or approval is pending. The default is 15 minutes and `0` disables the watchdog. Set it in `createAvionics()` or the launch options for `open` and `resume`. A stopped turn reports `result.errorCode === "timeout"` and the session accepts the next turn.

`turn.on(listener)` replays buffered events synchronously and then delivers live events in order. Call the returned function to unsubscribe. Async iteration remains available. Skip full text and thinking blocks marked `streamed: true` when appending chunks. Use `turn.result` for the final answer. Custom drivers should return `BaseTurnHandle` or implement the full `TurnHandle` including `state()` and `on()`.

`turn.state()` exposes the turn status, tools and nested agents. Calls are keyed by `toolUseId` within each agent. Unidentified calls remain in the event stream. Use `isToolActive(call)` to detect unfinished work. An `incomplete` call had no observed terminal result. Treat optional `rawInput` and `rawOutput` as sensitive read-only data. A display label (`toolName`) or a provider identifier (`sourceName`) alone cannot authorize a call. `session.state()` tracks the queue depth, dispatched turns, pending approvals, usage, background tasks and wake schedule. A resume snapshot excludes the queue, tool events and approval handlers.

Use `defineTool({ name, description, shape: { id: z.string() }, call: ({ id }, signal) => lookup(id, signal), maxResultBytes: 2048 })` with Zod 4 and a host-provided lookup. Pass the resulting tool to an in-process MCP server. The same schema drives publication and strict validation. The optional byte limit applies to returned UTF-8 text, including a truncation marker. Omit it when clients need the complete response.

Generic ACP and standalone agy declare `capabilities.approval === "prompt"`. Set `approve(request, signal)` in `createAvionics` or the launch options for `open` and `resume`. Return an offered member of `request.options` or cancel with `null`. Missing handlers, invalid options, exceptions, changed inputs and finished or interrupted calls cancel pending decisions. Dismiss the prompt when the signal aborts. This covers requests the harness actually sends. The host remains responsible for execution isolation and access control.

### Serving ACP

Use `createAcpServer(transport, { avionics: app, spec })` with a trusted, authenticated, bidirectional JSON-RPC transport supplied by the host. This adapter supports initialization, new sessions, text prompts, streaming updates, cancellation and close. The peer must request the exact absolute `spec.cwd` and an empty list of MCP servers. The host controls the model and tools. Keep local approvals unless a trusted peer should decide via `forwardPermissions: true`. The default `maxSessions` is 32 per connection. Call `await server.close()` and dispose the application separately. The server does not offer history loading, image prompts, filesystem access or terminal methods.

### Measuring cost

`turn.metrics` records elapsed milliseconds from handle creation to the first event, first nonblank text, first tool call and completion when those occur. Measure queue time separately around dispatch. `session.state().usage` exposes cumulative counts reported by the driver. Compare the changes in input, cache reads, cache writes and output across equivalent workloads. A missing metric does not establish zero cost.

Native and ACP sessions reuse their processes when settings are unchanged. Qoder keeps one warm daemon across turns and usage reads until close, abort or idle reap. If an idle-reaped Codex or agy conversation is gone on resume, one turn fails with an error and the next turn starts a fresh conversation. With host tasks enabled through the agy compatibility layer, successful notifications include up to 512 UTF-8 bytes of saved output when a full log is available. Explicit output requests and failure diagnostics retain the original tail.

Use `allowedTools` to limit the tool descriptions included in a session. For example, pass `{ transport: "stdio", command: "project-mcp", allowedTools: ["current_task", "finish_task"] }` as an MCP server. The bridge used by built-in and ACP drivers matches exact names on each list page and checks the same selection before forwarding calls. Omit the field for all tools, or use an empty array for none. The server must still authorize requests.

### Model fingerprinting

Passive turn telemetry reports `route` (origin-only endpoint, proxy flag, and reported provider) and `anomalies` (`model-id-mismatch`, `inline-think-markup`, `missing-thinking-signature`) without extra requests. Active checks integrate [Ikaleio/dubias](https://github.com/Ikaleio/dubias) (`lmfpd-sdk@0.4.0`) directly: pass `fingerprintCachePath`, `fingerprintDataUrls`, and `fingerprintTtlSeconds` to `createAvionics(...)` (`fingerprintDataUrls` defaults to `https://lm.ikale.io/data/` with fallback to `https://cdn.jsdmirror.com/npm/lmfpd-data@latest/`, or accepts a single local directory for offline use). `DubiasDetectorStore` lazily triggers a background refresh from `getDetector()` once the cache is stale (24h default), checking `bundle.files["shared_detector.bin"].sha256` and replacing the cache atomically after validation; call `app.syncFingerprintData({ force, signal })` for an explicit sync. `app.probeModel({ driver, model, effort }, { signal })` and `probeHarnessModel(...)` open three independent isolated `probeMode: true` temporary-directory sessions (built-in tools, user settings, approvals, panel MCP, and custom system prompts disabled; Cursor enables sandbox and agy omits `--dangerously-skip-permissions`), run Dubias's multilingual 1–355 random-integer challenges (292–332 integers each), and score replies with `detector.analyze` (keeping optional `replay` support ready for newer upstream SDK builds). For direct HTTP APIs, `probeEndpointFingerprint(...)` uses the same Dubias protocol and sends a base64-valid tampered thinking signature on Anthropic `messages` endpoints to verify a signature-related `400`/`422` rejection.

### Managed updates

The default updater is disabled. A host can pass a `createHarnessUpdater` instance with a `SlotStore` and explicit release sources. Each source implements version selection and a smoke probe. The updater verifies the artifact hash and runs the probe before activation. Use `policy: { enabled: true, background: "idle" }` to defer periodic updates while the driver is busy. The default drain policy and explicit `apply` or `rollback` can interrupt work after their deadline. Call `await app.dispose()` and `await updater.stop()` on shutdown.

The host controls the trust and compatibility of its releases. System CLI installations stay untouched. The updater switches managed executable slots only. It does not publish releases or replace the Cursor SDK. Test SDK and executable combinations before distributing them.

## Development

Run `npm run build`, `npm run typecheck`, `npm test` and `npm run verify:package`. The public entry points are `avionics`, `avionics/models` and `avionics/compat`. The source is licensed under [Apache-2.0](LICENSE).
