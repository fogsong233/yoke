// Prove a Codex model slug works through the session the server runs: the
// one turn through the configured app-server.
// Usage: npm run smoke:codex -- <slug> [effort]
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import type { StreamEvent } from "../service/src/protocol/session.ts";
import { CodexSession } from "../service/src/node/session/codex.ts";
import { codexBinary } from "../service/src/node/platform/executables.ts";

const [slug, effort] = process.argv.slice(2);
if (!slug) {
  console.error("usage: npm run smoke:codex -- <slug> [effort]");
  process.exit(2);
}

const bin = codexBinary();
console.log(`binary: ${bin} (${execFileSync(bin, ["--version"], { encoding: "utf-8" }).trim()})`);

const session = new CodexSession({ cwd: tmpdir(), backend: "codex", model: slug, effort });
let text = "";
session.on("event", (e: StreamEvent) => {
  if (e.kind === "text_delta") text += e.content;
  if (e.kind === "result" || e.kind === "error") {
    console.log(e.kind === "result" ? `result: ${text.trim()}` : `error: ${e.content}`);
    session.abort();
    process.exit(e.kind === "result" ? 0 : 1);
  }
});
await session.send("Reply with the single word PONG.");
