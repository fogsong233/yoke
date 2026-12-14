// Prove a Claude model id works through the SDK binary the server actually
// spawns from the platform package, not
// the system CLI. Usage: npm run smoke:claude -- <model> [effort]
import { tmpdir } from "node:os";
import { query, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";

const [model, effort] = process.argv.slice(2);
if (!model) {
  console.error("usage: npm run smoke:claude -- <model> [effort]");
  process.exit(2);
}

const q = query({
  prompt: "Reply with the single word PONG.",
  options: {
    model,
    ...(effort && { effort: effort as "low" | "medium" | "high" | "max" }),
    cwd: tmpdir(),
    permissionMode: "bypassPermissions",
    allowDangerouslySkipPermissions: true,
    tools: [],
  },
});

for await (const msg of q as AsyncIterable<SDKMessage>) {
  if (msg.type === "system" && msg.subtype === "init")
    console.log(`init: model=${msg.model} effort=${String(msg.effort ?? "-")}`);
  if (msg.type === "result") {
    console.log(`result: ${msg.subtype}` + ("result" in msg ? ` ${msg.result.trim()}` : ""));
    process.exit(msg.subtype === "success" ? 0 : 1);
  }
}
