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
  const turn = await app.dispatch(session, { text: "Summarize this project." });
  for await (const event of turn) {
    if (event.kind === "text_delta") process.stdout.write(event.content);
  }
  const result = await turn.result;
  if (result.error) throw new Error(result.error);
  console.log(turn.metrics, session.state().usage);
} finally {
  await app.dispose();
}
```

### Selection and customization

- `createAvionics()` registers the five built-in drivers. Supply `drivers` to select a subset or register your own. Inspect `app.driver(id).capabilities` and `await app.driver(id).models()` before choosing settings. Availability depends on your installed dependencies and account.
- `open({ model, cwd })` resolves exact names in the built-in catalog or your `routes`. A route takes precedence. Unknown names fail before a process starts. Use `open({ driver, model, cwd })` to pass a driver-specific model ID directly. A custom driver requires a route or an explicit driver.
- Configure per-session `effort`, `fast`, environment, MCP servers and proxies. Use the driver’s model ID for `session.configure()`. To change drivers, open a new session. `app.resume(session.snapshot(), { mcpServers })` keeps the resolved driver and model. Protect snapshots as private data. They can contain environment settings. Restore proxies and MCP bindings through launch options.
- `dispatch` queues work fairly across sessions and drivers. `session.send` starts immediately or fails if no slot is available. Use `dispatch(session, input, { signal })` to cancel an individual request.

### Measuring cost

`turn.metrics` records elapsed milliseconds from handle creation to the first event, first nonblank text, first tool call and completion when those occur. Measure queue time separately around dispatch. `session.state().usage` exposes cumulative counts reported by the driver. Compare the changes in input, cache reads, cache writes and output across equivalent workloads. A missing metric does not establish zero cost.

Native and ACP sessions reuse their processes when settings are unchanged. With host tasks enabled through the agy compatibility layer, successful notifications include up to 512 UTF-8 bytes of saved output when a full log is available. Explicit output requests and failure diagnostics retain the original tail.

Use `allowedTools` to limit the tool descriptions included in a session. For example, pass `{ transport: "stdio", command: "project-mcp", allowedTools: ["current_task", "finish_task"] }` as an MCP server. The bridge used by built-in and ACP drivers matches exact names on each list page and checks the same selection before forwarding calls. Omit the field for all tools, or use an empty array for none. The server must still authorize requests.

### Managed updates

The default updater is disabled. A host can pass a `createHarnessUpdater` instance with a `SlotStore` and explicit release sources. Each source implements version selection and a smoke probe. The updater verifies the artifact hash and runs the probe before activation. Use `policy: { enabled: true, background: "idle" }` to defer periodic updates while the driver is busy. The default drain policy and explicit `apply` or `rollback` can interrupt work after their deadline. Call `await app.dispose()` and `await updater.stop()` on shutdown.

The host controls the trust and compatibility of its releases. System CLI installations stay untouched. The updater switches managed executable slots only. It does not publish releases or replace the Cursor SDK. Test SDK and executable combinations before distributing them.

## Development

Run `npm run build`, `npm run typecheck`, `npm test` and `npm run verify:package`. The public entry points are `avionics`, `avionics/models` and `avionics/compat`. The source is licensed under [Apache-2.0](LICENSE).
