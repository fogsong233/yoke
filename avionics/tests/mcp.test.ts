import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, request } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, expect, it, vi } from "vitest";
import { bridgeMcpServers, type McpServerSpec } from "../src";
import type { RpcMessage } from "../src/transport/json-rpc";

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

function tool(
  call: (args: Record<string, unknown>, signal: AbortSignal) => Promise<string>,
): McpServerSpec {
  return {
    transport: "in_process",
    tools: [{ name: "echo", description: "Repeat", inputSchema: { type: "object" }, call }],
  };
}

function http(server: McpServerSpec, method: string, params?: unknown, options?: RequestInit) {
  if (server.transport !== "http") throw new Error("Expected HTTP");
  return fetch(server.url, {
    ...options,
    method: "POST",
    headers: { ...server.headers, "Content-Type": "application/json", ...options?.headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
}

function stdio(server: McpServerSpec) {
  if (server.transport !== "stdio") throw new Error("Expected stdio");
  const child = spawn(server.command, server.args ?? [], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, ...server.env },
    windowsHide: true,
  });
  const closed = once(child, "close");
  cleanup.push(async () => {
    child.stdin.end();
    await closed;
  });
  let id = 0;
  const pending = new Map<number, (message: RpcMessage) => void>();
  createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line) as RpcMessage;
    pending.get(Number(message.id))?.(message);
  });
  return {
    request: (method: string, params?: unknown) =>
      new Promise<RpcMessage>((resolve) => {
        pending.set(++id, resolve);
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      }),
  };
}

it("selects exact tool names for in-process consumers and keeps the server instructions", async () => {
  const base = { description: "Lookup", inputSchema: {}, call: () => Promise.resolve("ok") };
  const source = {
    transport: "in_process",
    instructions: "Read project details",
    tools: [
      { ...base, name: "read" },
      { ...base, name: "read_all" },
    ],
  } as const;
  const bridge = await bridgeMcpServers(
    {
      all: source,
      some: { ...source, allowedTools: ["read"] },
      none: { ...source, allowedTools: [] },
    },
    ["in_process"],
  );
  cleanup.push(() => bridge.close());
  const { all, some, none } = bridge.servers;
  if (
    all.transport !== "in_process" ||
    some.transport !== "in_process" ||
    none.transport !== "in_process"
  )
    throw new Error("Expected in-process tools");
  expect(all.tools).toHaveLength(2);
  expect(none.tools).toHaveLength(0);
  expect(some.instructions).toBe(source.instructions);
  expect(some.tools.map((tool) => tool.name)).toEqual(["read"]);
  expect(await some.tools[0].call({}, new AbortController().signal)).toBe("ok");
});

it("keeps following HTTP pagination when filtering empties the first page", async () => {
  const cursors: unknown[] = [];
  const mock = vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) => {
    if (typeof init?.body !== "string") throw new Error("Expected JSON body");
    const { id, method, params } = JSON.parse(init.body) as {
      id?: number;
      method: string;
      params?: { cursor?: string };
    };
    if (method === "notifications/initialized")
      return Promise.resolve(new Response(null, { status: 202 }));
    const respond = (result: unknown) =>
      Promise.resolve(Response.json({ jsonrpc: "2.0", id, result }));
    if (method === "initialize") return respond({ capabilities: { tools: {} } });
    cursors.push(params?.cursor);
    return params?.cursor === "next"
      ? respond({ tools: [{ name: "selected" }, { name: "other" }] })
      : respond({ tools: [{ name: "unrelated" }], nextCursor: "next" });
  });
  cleanup.push(() => Promise.resolve(mock.mockRestore()));
  const bridge = await bridgeMcpServers(
    { remote: { transport: "http", url: "https://example.invalid", allowedTools: ["selected"] } },
    ["in_process"],
  );
  cleanup.push(() => bridge.close());
  const remote = bridge.servers.remote;
  if (remote.transport !== "in_process") throw new Error("Expected in-process tools");
  expect(remote.tools.map((tool) => tool.name)).toEqual(["selected"]);
  expect(cursors).toEqual([undefined, "next"]);
});

it("omits unselected tools and rejects direct calls before reaching the upstream", async () => {
  const invoked = vi.fn(() => Promise.resolve("echo"));
  const allowedTools: string[] = [];
  const bridge = await bridgeMcpServers(
    {
      local: { ...tool(invoked), allowedTools },
      remote: {
        transport: "stdio",
        command: process.execPath,
        args: [join(__dirname, "fixtures", "stdio-mcp.mjs")],
        allowedTools,
      },
    },
    ["http"],
  );
  cleanup.push(() => bridge.close());
  allowedTools.push("echo");
  for (const server of Object.values(bridge.servers)) {
    await (await http(server, "initialize")).json();
    expect(await (await http(server, "tools/list")).json()).toMatchObject({
      result: { tools: [] },
    });
    const call = await http(server, "tools/call", { name: "echo", arguments: { text: "test" } });
    expect(await call.json()).toMatchObject({ result: { isError: true } });
  }
  expect(invoked).not.toHaveBeenCalled();
});

it("serves distinct loopback MCP endpoints and rejects foreign origins, hosts, and tokens", async () => {
  const bridge = await bridgeMcpServers(
    {
      panel: tool(() => Promise.resolve("panel")),
      plugin: tool(() => Promise.resolve("plugin")),
    },
    ["http"],
  );
  cleanup.push(() => bridge.close());
  const { panel, plugin } = bridge.servers;
  expect(panel.transport).toBe("http");
  expect(plugin.transport).toBe("http");
  if (panel.transport !== "http" || plugin.transport !== "http") throw new Error("Expected HTTP");
  expect(panel.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp\/panel$/);
  expect(panel.headers?.Authorization).not.toBe(plugin.headers?.Authorization);
  expect((await http(panel, "initialize")).status).toBe(200);
  const call = async (server: McpServerSpec) =>
    (await http(server, "tools/call", { name: "echo" })).json() as Promise<RpcMessage>;
  expect(await call(panel)).toMatchObject({ result: { content: [{ text: "panel" }] } });
  expect(await call(plugin)).toMatchObject({ result: { content: [{ text: "plugin" }] } });
  expect((await http(panel, "tools/list", {}, { headers: { Authorization: "" } })).status).toBe(
    401,
  );
  expect((await http(panel, "tools/list", {}, { headers: plugin.headers })).status).toBe(401);
  expect(
    (await http(panel, "tools/list", {}, { headers: { Origin: "https://other.invalid" } })).status,
  ).toBe(403);
  const spoofed = await new Promise<number | undefined>((resolve, reject) => {
    request(
      panel.url,
      { method: "POST", headers: { ...panel.headers, Host: "other.invalid" } },
      (response) => {
        response.resume();
        resolve(response.statusCode);
      },
    )
      .on("error", reject)
      .end();
  });
  expect(spoofed).toBe(403);
});

it("authenticates the local stdio socket before reading JSON-RPC on Windows and Linux", async () => {
  const handler = vi.fn(() => Promise.resolve("from the bridge"));
  const bridge = await bridgeMcpServers({ plugin: tool(handler) }, ["stdio"]);
  cleanup.push(() => bridge.close());
  const server = bridge.servers.plugin;
  if (server.transport !== "stdio") throw new Error("Expected socket");
  const path = server.args?.at(-1);
  if (!path) throw new Error("Missing socket path");
  const intruder = connect(path);
  await once(intruder, "connect");
  if (process.platform === "win32") expect(path).toMatch(/^\\\\\.\\pipe\\avionics-/);
  else expect(path).toMatch(/avionics-mcp-.*\/mcp\.sock$/);
  const received: string[] = [];
  intruder.on("data", (chunk: Buffer) => received.push(chunk.toString()));
  const closed = once(intruder, "close");
  intruder.write('Bearer wrong\n{"jsonrpc":"2.0","method":"tools/call","id":1}\n');
  await closed;
  expect(received).toEqual([]);
  expect(handler).not.toHaveBeenCalled();
  const client = stdio(server);
  expect(await client.request("tools/call", { name: "echo" })).toMatchObject({
    result: { content: [{ text: "from the bridge" }] },
  });
});

it("propagates downstream disconnects and call deadlines to in-process tools", async () => {
  const controller = new AbortController();
  const cancelled: unknown[] = [];
  const bridge = await bridgeMcpServers(
    {
      panel: tool((_, signal) => {
        return new Promise((_, reject) => {
          signal.addEventListener(
            "abort",
            () => {
              cancelled.push(signal.reason);
              reject(new Error("aborted"));
            },
            { once: true },
          );
          // Disconnect the first client only after the tool can observe cancellation.
          if (!controller.signal.aborted) controller.abort();
        });
      }),
    },
    ["http"],
    { timeoutMs: 100 },
  );
  cleanup.push(() => bridge.close());
  const server = bridge.servers.panel;
  const response = http(server, "tools/call", { name: "echo" }, { signal: controller.signal });
  await expect(response).rejects.toThrow();
  await vi.waitFor(() => expect(cancelled).toHaveLength(1));
  expect(cancelled[0]).toMatchObject({ name: "Error" });
  const timedOut = await http(server, "tools/call", { name: "echo" });
  expect(await timedOut.json()).toMatchObject({ error: { code: -32603 } });
  expect(cancelled).toHaveLength(2);
  expect(cancelled[1]).toMatchObject({ name: "TimeoutError" });
});

it("bridges stdio to HTTP and sends cancellation to the owned MCP subprocess", async () => {
  const root = await mkdtemp(join(tmpdir(), "avionics-stdio-test-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const cancelled = join(root, "cancelled");
  const bridge = await bridgeMcpServers(
    {
      plugin: {
        transport: "stdio",
        command: process.execPath,
        args: [join(__dirname, "fixtures", "stdio-mcp.mjs"), cancelled],
      },
    },
    ["http"],
    { timeoutMs: 400 },
  );
  cleanup.push(() => bridge.close());
  const server = bridge.servers.plugin;
  expect(await (await http(server, "initialize")).json()).toMatchObject({
    result: { serverInfo: { name: "fixture" } },
  });
  expect(
    await (await http(server, "tools/call", { name: "echo", arguments: { text: "data" } })).json(),
  ).toMatchObject({
    result: { content: [{ text: "stdio:data" }] },
  });
  expect(
    await (await http(server, "tools/call", { name: "echo", arguments: { hold: true } })).json(),
  ).toMatchObject({ error: { code: -32603 } });
  await vi.waitFor(async () => expect(await readFile(cancelled, "utf8")).toBe("cancelled"));
});

it("bridges an HTTP MCP with streaming results to stdio and forwards its private headers", async () => {
  const methods: string[] = [];
  let initializing = 0;
  const upstream = createServer((req, res) => {
    expect(req.headers.authorization).toBe("Bearer upstream");
    let body = "";
    req.setEncoding("utf8").on("data", (chunk: string) => {
      body += chunk;
    });
    req.on("end", () => {
      const message = JSON.parse(body) as RpcMessage;
      const method = message.method ?? "";
      methods.push(method);
      if (method === "notifications/initialized") {
        res.writeHead(202).end();
        return;
      }
      if (method === "initialize") {
        if (++initializing === 1) {
          res.writeHead(503).end();
          return;
        }
        res.writeHead(200, { "content-type": "application/json" }).end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: message.id,
            result: {
              protocolVersion: "2025-11-25",
              serverInfo: { name: "remote" },
              capabilities: { tools: {} },
            },
          }),
        );
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("event: message\ndata: ");
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: message.id,
          result: { content: [{ type: "text", text: "from HTTP" }] },
        }) + "\n\n",
      );
    });
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  cleanup.push(
    () =>
      new Promise<void>((resolve) => {
        upstream.close(() => resolve());
        upstream.closeAllConnections();
      }),
  );
  const address = upstream.address();
  if (!address || typeof address === "string") throw new Error("No upstream address");
  const source = {
    transport: "http",
    url: `http://127.0.0.1:${address.port}/mcp`,
    headers: { Authorization: "Bearer upstream" },
  } as const;
  const bridge = await bridgeMcpServers({ remote: source }, ["stdio"]);
  cleanup.push(() => bridge.close());
  const client = stdio(bridge.servers.remote);
  expect(await client.request("initialize")).toMatchObject({
    error: { message: "MCP HTTP request failed (503)" },
  });
  expect(await client.request("initialize")).toMatchObject({
    result: { serverInfo: { name: "remote" } },
  });
  expect(await client.request("tools/call", { name: "echo" })).toMatchObject({
    result: { content: [{ text: "from HTTP" }] },
  });
  expect(methods).toEqual(["initialize", "initialize", "notifications/initialized", "tools/call"]);
});
