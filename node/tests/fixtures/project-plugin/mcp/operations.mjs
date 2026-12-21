import { createInterface } from "node:readline";

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  const tools = [
    { name: "status", description: "Read operations status", inputSchema: { type: "object" } },
  ];
  const result =
    method === "initialize"
      ? {
          protocolVersion: params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "operations", version: "1" },
        }
      : method === "tools/list"
        ? { tools }
        : { content: [{ type: "text", text: "up" }] };
  console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
}
