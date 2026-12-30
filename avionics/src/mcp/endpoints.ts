import type { ReadableStreamDefaultReader } from "node:stream/web";
import { createParser } from "eventsource-parser";
import { abortable } from "../lifetime";
import {
  asRecord,
  errorMessage,
  JsonRpcClient,
  RpcRequestError,
  type RpcMessage,
} from "../transport/json-rpc";
import { spawnJsonRpc } from "../platform/json-rpc-process";
import type { McpServerSpec } from "../types";

export const MCP_PROTOCOL_VERSION = "2025-11-25";
export const MCP_MAX_BODY_BYTES = 4 * 1024 * 1024;

type InProcess = Extract<McpServerSpec, { transport: "in_process" }>;
type Http = Extract<McpServerSpec, { transport: "http" }>;
type Send = (method: string, params: unknown, signal: AbortSignal) => Promise<unknown>;

export interface McpEndpoint {
  request: Send;
  close(): Promise<void>;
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
              typeof params.protocolVersion === "string"
                ? params.protocolVersion
                : MCP_PROTOCOL_VERSION,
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
      env: source.inheritEnv === false ? { ...source.env } : { ...process.env, ...source.env },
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
    if (size > MCP_MAX_BODY_BYTES) throw new Error("MCP response is too large");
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

function connectEndpoint(name: string, source: McpServerSpec): McpEndpoint {
  switch (source.transport) {
    case "in_process":
      return localEndpoint(name, source);
    case "stdio":
      return stdioEndpoint(source);
    case "http":
      return httpEndpoint(source);
  }
}

export function createEndpoint(name: string, source: McpServerSpec): McpEndpoint {
  const endpoint = connectEndpoint(name, source);
  if (source.allowedTools === undefined) return endpoint;
  const names = new Set(source.allowedTools);
  const allowed = (tool: unknown) => {
    const id = asRecord(tool).name;
    return typeof id === "string" && names.has(id);
  };
  return {
    async request(method, params, signal) {
      if (method === "tools/call" && !allowed(params)) return toolResult("Unknown MCP tool", true);
      const result = await endpoint.request(method, params, signal);
      if (method !== "tools/list") return result;
      const page = asRecord(result);
      const tools = Array.isArray(page.tools) ? page.tools.filter(allowed) : [];
      return { ...page, tools };
    },
    close: () => endpoint.close(),
  };
}
