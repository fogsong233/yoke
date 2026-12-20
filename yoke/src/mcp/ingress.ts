import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer as createHttpServer, type IncomingMessage } from "node:http";
import { createServer as createSocketServer, type Socket } from "node:net";
import { privateSocketAddress } from "../platform/ipc";
import { asRecord, errorMessage, RpcRequestError, type RpcMessage } from "../transport/json-rpc";
import type { McpServerSpec } from "../types";
import { MCP_MAX_BODY_BYTES } from "./endpoints";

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

type RequestId = NonNullable<RpcMessage["id"]>;
export type McpCall = (
  msg: RpcMessage & { method: string },
  connection: AbortSignal,
) => Promise<unknown>;

export function token() {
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

function handleMessage(
  message: RpcMessage & { method: string },
  call: McpCall,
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
    if (size > MCP_MAX_BODY_BYTES) throw new Error("MCP request is too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export interface McpRoute {
  secret: string;
  call: McpCall;
  pending: Map<RequestId, AbortController>;
}

export async function httpBridge(routes: Map<string, McpRoute>) {
  const server = createHttpServer({ requestTimeout: 60_000, headersTimeout: 5_000 });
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

function serveSocket(socket: Socket, routes: readonly McpRoute[]) {
  const connection = new AbortController();
  const pending = new Map<RequestId, AbortController>();
  const timer = setTimeout(() => socket.destroy(), 5_000);
  timer.unref();
  socket.once("close", () => {
    clearTimeout(timer);
    connection.abort(new Error("MCP client disconnected"));
  });
  socket.on("error", () => socket.destroy());
  let route: McpRoute | undefined;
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
      if (line.length > MCP_MAX_BODY_BYTES) throw new Error("MCP request is too large");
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
    if (partial.length > (route ? MCP_MAX_BODY_BYTES : 128)) socket.destroy();
  });
}

export async function socketBridge(routes: readonly McpRoute[]) {
  const address = await privateSocketAddress();
  const sockets = new Set<Socket>();
  const server = createSocketServer((socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    serveSocket(socket, routes);
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(address.path, resolve);
    });
  } catch (error) {
    await address.remove();
    throw error;
  }
  return {
    command: (secret: string): McpServerSpec => ({
      transport: "stdio",
      command: process.execPath,
      args: ["-e", PIPE, address.path],
      env: { [TOKEN_ENV]: secret },
    }),
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await address.remove();
    },
  };
}
