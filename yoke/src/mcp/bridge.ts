import { abortable } from "../lifetime";
import { asRecord } from "../transport/json-rpc";
import type { InProcessTool, McpServerSpec, McpTransport } from "../types";
import { createEndpoint, MCP_PROTOCOL_VERSION, type McpEndpoint } from "./endpoints";
import { httpBridge, socketBridge, token, type McpCall, type McpRoute } from "./ingress";

const DEFAULT_TIMEOUT = 60_000;

export interface McpBridge {
  readonly servers: Readonly<Record<string, McpServerSpec>>;
  close(): Promise<void>;
}

export interface McpBridgeOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly filterReply?: (reply: unknown) => unknown;
}

function linkedSignal(signal: AbortSignal, lifetime: AbortSignal, timeoutMs: number) {
  return AbortSignal.any([signal, lifetime, AbortSignal.timeout(timeoutMs)]);
}

function listener(endpoint: McpEndpoint, life: AbortSignal, timeout: number): McpCall {
  return (message, connection) => {
    const signal = linkedSignal(connection, life, timeout);
    signal.throwIfAborted();
    return abortable(endpoint.request(message.method, message.params, signal), signal);
  };
}

async function asTools(name: string, source: McpServerSpec, call: McpCall, signal: AbortSignal) {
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
      protocolVersion: MCP_PROTOCOL_VERSION,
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
    const endpoint = createEndpoint(name, source);
    const route: McpRoute = {
      secret: token(),
      call: async (message, connection) => {
        const invoke = listener(endpoint, signal, timeout);
        if (!options.filterReply) return invoke(message, connection);
        try {
          return options.filterReply(await invoke(message, connection));
        } catch {
          throw Error("MCP request failed");
        }
      },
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
        if (transport === "stdio" && socket) return [name, socket.command(route.secret)];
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
