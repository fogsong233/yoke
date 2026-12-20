import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer as createHttpServer, type IncomingMessage } from "node:http";
import { createServer as createSocketServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ReadableStreamDefaultReader } from "node:stream/web";
import { createParser } from "eventsource-parser";
import { abortable } from "./lifetime";
import {
  asRecord,
  errorMessage,
  JsonRpcClient,
  RpcRequestError,
  spawnJsonRpc,
  type RpcMessage,
} from "./rpc";
import type { InProcessTool, McpServerSpec, McpTransport } from "./types";

const PROTOCOL = "2025-11-25";
const DEFAULT_TIMEOUT = 60_000;
const MAX_BODY = 4 * 1024 * 1024;
const TOKEN_ENV = "YOKE_MCP_TOKEN";
const PIPE = `
const socket = require("node:net").connect(process.argv[1]);
socket.on("connect", () => {
  socket.write("Bearer " + process.env.YOKE_MCP_TOKEN + "\\n");
  process.stdin.pipe(socket);
});
socket.pipe(process.stdout);
socket.on("error", () => { process.exitCode = 1; });
socket.on("close", () => process.stdin.destroy());
`;

type InProcess = Extract<McpServerSpec, { transport: "in_process" }>;
type Http = Extract<McpServerSpec, { transport: "http" }>;
type RequestId = NonNullable<RpcMessage["id"]>;
type Send = (method: string, params: unknown, signal: AbortSignal) => Promise<unknown>;

interface McpEndpoint {
  request: Send;
  close(): Promise<void>;
}

export interface McpBridge {
  readonly servers: Readonly<Record<string, McpServerSpec>>;
  close(): Promise<void>;
}

export interface McpBridgeOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

function token() {
  return randomBytes(32).toString("base64url");
}

function authorized(value: string | undefined, secret: string): boolean {
  const expected = Buffer.from(`Bearer ${secret}`);
  const received = Buffer.from(value ?? "");
  return received.length === expected.length && timingSafeEqual(received, expected);
}

function parseMessage(json: string): RpcMessage & { method: string } {
  const message = asRecord(JSON.parse(json));
  if (
    message.jsonrpc !== "2.0" ||
    typeof message.method !== "string" ||
    (message.id !== undefined && typeof message.id !== "string" && typeof message.id !== "number")
  ) {
    throw new Error("Invalid MCP message");
  }
  return message as unknown as RpcMessage & { method: string };
}

function reply(id: RequestId, body: Omit<RpcMessage, "id">) {
  return { jsonrpc: "2.0", id, ...body };
}

function rpcError(id: RequestId, error: unknown) {
  return reply(id, {
    error: {
      code: error instanceof RpcRequestError ? (error.error.code ?? -32603) : -32603,
      message: errorMessage(error),
    },
  });
}

function linkedSignal(signal: AbortSignal, lifetime: AbortSignal, timeoutMs: number) {
  return AbortSignal.any([signal, lifetime, AbortSignal.timeout(timeoutMs)]);
}

function toolResult(text: string, isError = false) {
  return { content: [{ type: "text", text }], ...(isError && { isError: true }) };
}

function localEndpoint(name: string, source: InProcess): McpEndpoint {
  const tools = new Map(source.tools.map((tool) => [tool.name, tool]));
  if (tools.size !== source.tools.length) throw new Error(`Duplicate tools in MCP server ${name}`);
  return {
    request: async (method, value, signal) => {
      const params = asRecord(value);
      switch (method) {
        case "initialize":
          return {
            protocolVersion:
              typeof params.protocolVersion === "string" ? params.protocolVersion : PROTOCOL,
            capabilities: { tools: {} },
            serverInfo: { name, version: "1" },
            instructions: source.instructions,
          };
        case "ping":
        case "server/discover":
          return {};
        case "tools/list":
          return {
            tools: [...tools.values()].map(({ name, description, inputSchema }) => ({
              name,
              description,
              inputSchema,
            })),
          };
        case "tools/call": {
          const tool = tools.get(String(params.name));
          if (!tool) return toolResult("Unknown MCP tool", true);
          try {
            signal.throwIfAborted();
            return toolResult(await tool.call(asRecord(params.arguments), signal));
          } catch (error) {
            signal.throwIfAborted();
            return toolResult(errorMessage(error), true);
          }
        }
        default:
          throw new RpcRequestError(method, { code: -32601, message: "Method not found" });
      }
    },
    close: () => Promise.resolve(),
  };
}

function stdioEndpoint(source: Extract<McpServerSpec, { transport: "stdio" }>): McpEndpoint {
  const processes = new Set<ReturnType<typeof spawnJsonRpc>>();
  let rpc: JsonRpcClient | undefined;
  let initialized: Promise<unknown> | undefined;
  const connect = () => {
    const child = spawnJsonRpc(source.command, source.args ?? [], {
      cwd: source.cwd,
      env: { ...process.env, ...source.env },
      versioned: true,
    });
    processes.add(child);
    void child.exited.then(() => processes.delete(child));
    return new JsonRpcClient(child);
  };
  return {
    async request(method, params, signal) {
      signal.throwIfAborted();
      if (method === "server/discover") return {};
      if (method === "initialize") {
        if (rpc?.closed) {
          rpc.close();
          rpc = undefined;
          initialized = undefined;
        }
        const client = (rpc ??= connect());
        initialized ??= client
          .request(method, { ...asRecord(params), capabilities: {} }, { signal })
          .then((result) => {
            client.notify("notifications/initialized");
            return result;
          })
          .catch((error: unknown) => {
            if (rpc === client) {
              client.close();
              rpc = undefined;
              initialized = undefined;
            }
            throw error;
          });
        return initialized;
      }
      const client = rpc;
      if (!initialized || !client) throw new Error("MCP server is not initialized");
      await abortable(initialized, signal);
      return client.request(method, params, {
        signal,
        cancel: (requestId) => client.notify("notifications/cancelled", { requestId }),
      });
    },
    async close() {
      const children = [...processes];
      for (const child of children) child.close();
      await Promise.all(children.map((child) => child.exited));
    },
  };
}

async function httpResponse(response: Response, id: number): Promise<RpcMessage> {
  const type = response.headers.get("content-type") ?? "";
  const reader: ReadableStreamDefaultReader<Uint8Array> | undefined = response.body?.getReader();
  if (!reader) throw new Error("MCP server returned an empty response");
  const decoder = new TextDecoder();
  let size = 0;
  const read = async () => {
    const { done, value } = await reader.read();
    if (done) return null;
    size += value.byteLength;
    if (size > MAX_BODY) throw new Error("MCP response is too large");
    return decoder.decode(value, { stream: true });
  };
  try {
    if (type.includes("text/event-stream")) {
      let result: RpcMessage | undefined;
      const parser = createParser({
        onEvent(event) {
          const frame = JSON.parse(event.data) as RpcMessage;
          if (frame.id === id && !frame.method) result = frame;
        },
      });
      for (let chunk = await read(); chunk !== null; chunk = await read()) {
        parser.feed(chunk);
        if (result) return result;
      }
      throw new Error("MCP response stream ended without a result");
    }
    let body = "";
    for (let chunk = await read(); chunk !== null; chunk = await read()) body += chunk;
    const result: unknown = JSON.parse(body + decoder.decode());
    if (asRecord(result).id !== id) throw new Error("MCP response id did not match");
    return result as RpcMessage;
  } finally {
    void reader.cancel().catch(() => {});
  }
}

function httpEndpoint(source: Http): McpEndpoint {
  const url = new URL(source.url);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Expected an HTTP(S) MCP URL without embedded credentials");
  }
  let session: string | null = null;
  let version: string | undefined;
  let nextId = 0;
  let initialized: Promise<unknown> | undefined;
  const send = (method: string, signal: AbortSignal, message?: RpcMessage) => {
    const headers = new Headers(source.headers);
    headers.set("accept", "application/json, text/event-stream");
    headers.set("content-type", "application/json");
    if (session) headers.set("mcp-session-id", session);
    if (version) headers.set("mcp-protocol-version", version);
    return fetch(url, {
      method,
      headers,
      signal,
      redirect: "error",
      body: message && JSON.stringify({ jsonrpc: "2.0", ...message }),
    });
  };
  const notify = async (method: string, params: unknown, signal: AbortSignal) => {
    const response = await send("POST", signal, { method, params });
    await response.body?.cancel();
    if (!response.ok) throw new Error(`MCP HTTP notification failed (${response.status})`);
  };
  const request: Send = async (method, params, signal) => {
    if (method === "server/discover") return {};
    const id = ++nextId;
    try {
      const res = await send("POST", signal, { id, method, params });
      if (!res.ok) {
        await res.body?.cancel();
        throw new Error(`MCP HTTP request failed (${res.status})`);
      }
      const message = await httpResponse(res, id);
      if (message.error) throw new RpcRequestError(method, message.error);
      if (method === "initialize") {
        session = res.headers.get("mcp-session-id");
        const negotiated = asRecord(message.result).protocolVersion;
        if (typeof negotiated === "string") version = negotiated;
        await notify("notifications/initialized", undefined, signal);
      }
      return message.result;
    } catch (error) {
      if (signal.aborted && method !== "initialize" && !version?.startsWith("2026")) {
        void notify("notifications/cancelled", { requestId: id }, AbortSignal.timeout(1_000)).catch(
          () => {},
        );
      }
      throw error;
    }
  };
  return {
    async request(method, params, signal) {
      if (method === "server/discover") return {};
      if (method === "initialize") {
        initialized ??= request(method, { ...asRecord(params), capabilities: {} }, signal).catch(
          (error: unknown) => {
            initialized = undefined;
            session = null;
            version = undefined;
            throw error;
          },
        );
        return initialized;
      }
      await abortable(
        initialized ?? Promise.reject(new Error("MCP server is not initialized")),
        signal,
      );
      return request(method, params, signal);
    },
    async close() {
      if (!session) return;
      const response = await send("DELETE", AbortSignal.timeout(1_000)).catch(() => undefined);
      await response?.body?.cancel();
    },
  };
}

type Call = (msg: RpcMessage & { method: string }, connection: AbortSignal) => Promise<unknown>;

function listener(endpoint: McpEndpoint, life: AbortSignal, timeout: number): Call {
  return (message, connection) => {
    const signal = linkedSignal(connection, life, timeout);
    signal.throwIfAborted();
    return abortable(endpoint.request(message.method, message.params, signal), signal);
  };
}

function handleMessage(
  message: RpcMessage & { method: string },
  call: Call,
  pending: Map<RequestId, AbortController>,
  connection: AbortSignal,
) {
  if (message.method === "notifications/cancelled") {
    const { requestId } = asRecord(message.params);
    if (typeof requestId === "string" || typeof requestId === "number") {
      pending.get(requestId)?.abort(new Error("MCP request cancelled"));
    }
    return;
  }
  const id = message.id;
  if (id === undefined) return;
  if (pending.has(id)) return Promise.resolve(rpcError(id, new Error("Duplicate MCP request id")));
  const request = new AbortController();
  pending.set(id, request);
  return Promise.resolve()
    .then(() => call(message, AbortSignal.any([connection, request.signal])))
    .then(
      (result) => reply(id, { result }),
      (error: unknown) => rpcError(id, error),
    )
    .finally(() => pending.delete(id));
}

async function body(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error("MCP request is too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

interface Route {
  secret: string;
  call: Call;
  pending: Map<RequestId, AbortController>;
}

async function httpBridge(routes: Map<string, Route>) {
  const server = createHttpServer({ requestTimeout: DEFAULT_TIMEOUT, headersTimeout: 5_000 });
  let host = "";
  server.on("request", (request, response) => {
    const deny = (status: number) => response.writeHead(status).end();
    const route = routes.get(request.url ?? "");
    if (request.headers.origin !== undefined || request.headers.host !== host) return deny(403);
    if (!route) return deny(404);
    if (!authorized(request.headers.authorization, route.secret)) return deny(401);
    if (request.method !== "POST") return deny(405);
    const connection = new AbortController();
    response.once("close", () => connection.abort(new Error("MCP client disconnected")));
    void body(request)
      .then((json) => {
        const message = parseMessage(json);
        return handleMessage(message, route.call, route.pending, connection.signal);
      })
      .then(
        (message) => {
          if (connection.signal.aborted) return;
          if (!message) deny(202);
          else
            response
              .writeHead(200, { "content-type": "application/json" })
              .end(JSON.stringify(message));
        },
        () => {
          if (!connection.signal.aborted) deny(400);
        },
      );
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("MCP HTTP bind failed");
  host = `127.0.0.1:${address.port}`;
  return {
    base: `http://${host}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

function serveSocket(socket: Socket, routes: readonly Route[]) {
  const connection = new AbortController();
  const pending = new Map<RequestId, AbortController>();
  const timer = setTimeout(() => socket.destroy(), 5_000);
  timer.unref();
  socket.once("close", () => {
    clearTimeout(timer);
    connection.abort(new Error("MCP client disconnected"));
  });
  socket.on("error", () => socket.destroy());
  let route: Route | undefined;
  let partial = "";
  const receive = (line: string) => {
    if (socket.destroyed) return;
    if (!route) {
      route = routes.find(({ secret }) => authorized(line, secret));
      clearTimeout(timer);
      if (!route) socket.destroy();
      return;
    }
    try {
      if (line.length > MAX_BODY) throw new Error("MCP request is too large");
      const message = parseMessage(line);
      void handleMessage(message, route.call, pending, connection.signal)?.then((result) => {
        if (!socket.destroyed) socket.write(JSON.stringify(result) + "\n");
      });
    } catch {
      socket.destroy();
    }
  };
  socket.setEncoding("utf8").on("data", (chunk: string) => {
    const lines = (partial + chunk).split("\n");
    partial = lines.pop() ?? "";
    for (const line of lines) {
      receive(line.endsWith("\r") ? line.slice(0, -1) : line);
    }
    if (partial.length > (route ? MAX_BODY : 128)) socket.destroy();
  });
}

async function socketBridge(routes: readonly Route[]) {
  const dir = process.platform === "win32" ? undefined : await mkdtemp(join(tmpdir(), "yoke-mcp-"));
  const path = dir ? join(dir, "mcp.sock") : `\\\\.\\pipe\\yoke-${token()}`;
  const sockets = new Set<Socket>();
  const server = createSocketServer((socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    serveSocket(socket, routes);
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(path, resolve);
    });
  } catch (error) {
    if (dir) await rm(dir, { recursive: true, force: true });
    throw error;
  }
  return {
    path,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (dir) await rm(dir, { recursive: true, force: true });
    },
  };
}

async function asTools(name: string, source: McpServerSpec, call: Call, signal: AbortSignal) {
  const invoke = (method: string, params: unknown, request = signal) =>
    call({ method, params }, request);
  if (source.transport === "in_process") {
    return {
      ...source,
      tools: source.tools.map((tool): InProcessTool => ({
        ...tool,
        call: (args, request) => {
          const combined = AbortSignal.any([signal, request]);
          return invoke("tools/call", { name: tool.name, arguments: args }, combined).then(
            toolText,
          );
        },
      })),
    };
  }
  const info = asRecord(
    await invoke("initialize", {
      protocolVersion: PROTOCOL,
      capabilities: {},
      clientInfo: { name: "yoke", version: "1" },
    }),
  );
  const tools: InProcessTool[] = [];
  const cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = asRecord(await invoke("tools/list", { cursor }));
    for (const value of Array.isArray(page.tools) ? page.tools : []) {
      const tool = asRecord(value);
      const toolName = tool.name;
      if (typeof toolName !== "string") continue;
      tools.push({
        name: toolName,
        description:
          typeof tool.description === "string" ? tool.description : `${name} / ${toolName}`,
        inputSchema: asRecord(tool.inputSchema),
        call: (args, request) =>
          invoke("tools/call", { name: toolName, arguments: args }, request).then(toolText),
      });
    }
    cursor = typeof page.nextCursor === "string" ? page.nextCursor : undefined;
    if (cursor && cursors.has(cursor)) throw new Error("MCP tools/list repeated a cursor");
    if (cursor) cursors.add(cursor);
  } while (cursor);
  return {
    transport: "in_process" as const,
    instructions: typeof info.instructions === "string" ? info.instructions : undefined,
    tools,
  };
}

function toolText(value: unknown): string {
  const result = asRecord(value);
  const text = (Array.isArray(result.content) ? result.content : [])
    .map((part) => asRecord(part).text)
    .filter((part): part is string => typeof part === "string")
    .join("\n");
  if (result.isError) throw new Error(text || "MCP tool failed");
  return text;
}

export async function bridgeMcpServers(
  sources: Readonly<Record<string, McpServerSpec>>,
  supported: readonly McpTransport[],
  options: McpBridgeOptions = {},
): Promise<McpBridge> {
  const lifetime = new AbortController();
  const signal = options.signal
    ? AbortSignal.any([options.signal, lifetime.signal])
    : lifetime.signal;
  const timeout = options.timeoutMs ?? DEFAULT_TIMEOUT;
  const routed = Object.entries(sources).map(([name, source]) => {
    const transport = supported.includes(source.transport) ? source.transport : supported[0];
    if (!transport) throw new Error(`Harness does not accept MCP server ${name}`);
    const endpoint =
      source.transport === "in_process"
        ? localEndpoint(name, source)
        : source.transport === "stdio"
          ? stdioEndpoint(source)
          : httpEndpoint(source);
    const route: Route = {
      secret: token(),
      call: listener(endpoint, signal, timeout),
      pending: new Map(),
    };
    return { name, source, transport, endpoint, route };
  });
  const cleanup = routed.map(
    ({ endpoint }) =>
      () =>
        endpoint.close(),
  );
  let closing: Promise<void> | undefined;
  const close = () => {
    if (closing) return closing;
    lifetime.abort(new Error("MCP bridge closed"));
    closing = Promise.allSettled(cleanup.map((dispose) => dispose())).then(() => {});
    return closing;
  };
  try {
    signal.throwIfAborted();
    const http = routed.filter((item) => item.transport === "http");
    const stdio = routed.filter((item) => item.transport === "stdio");
    const path = (name: string) => `/mcp/${encodeURIComponent(name)}`;
    const listener = http.length
      ? await httpBridge(new Map(http.map(({ name, route }) => [path(name), route])))
      : undefined;
    if (listener) cleanup.push(listener.close);
    const socket = stdio.length ? await socketBridge(stdio.map(({ route }) => route)) : undefined;
    if (socket) cleanup.push(() => socket.close());
    const servers = await Promise.all(
      routed.map(async ({ name, source, transport, route }): Promise<[string, McpServerSpec]> => {
        if (transport === "http" && listener) {
          return [
            name,
            {
              transport,
              url: listener.base + path(name),
              headers: { Authorization: `Bearer ${route.secret}` },
            },
          ];
        }
        if (transport === "stdio" && socket) {
          return [
            name,
            {
              transport,
              command: process.execPath,
              args: ["-e", PIPE, socket.path],
              env: { [TOKEN_ENV]: route.secret },
            },
          ];
        }
        return [name, await asTools(name, source, route.call, signal)];
      }),
    );
    signal.throwIfAborted();
    const onAbort = () => {
      void close();
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });
    return {
      servers: Object.fromEntries(servers),
      close: () => {
        options.signal?.removeEventListener("abort", onAbort);
        return close();
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
