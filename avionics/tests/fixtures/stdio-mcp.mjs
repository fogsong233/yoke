import readline from "node:readline";
import { writeFileSync } from "node:fs";
const readlineInput = readline.createInterface({ input: process.stdin });
const pending = new Map();
const write = (id, result) =>
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");

readlineInput.on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === "notifications/cancelled") {
    if (pending.delete(params.requestId)) writeFileSync(process.argv[2], "cancelled");
    return;
  }
  if (id === undefined) return;
  if (method === "initialize")
    return write(id, {
      protocolVersion: "2025-11-25",
      capabilities: { tools: {} },
      serverInfo: { name: "fixture", version: "1" },
    });
  if (method === "tools/list")
    return write(id, {
      tools: [{ name: "echo", description: "Repeat", inputSchema: { type: "object" } }],
    });
  if (method === "tools/call") {
    if (params.arguments?.hold) pending.set(id, true);
    else write(id, { content: [{ type: "text", text: "stdio:" + params.arguments.text }] });
  }
});
