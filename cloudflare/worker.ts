import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { EventEmitter } from "node:events";
import type {
  DurableObjectNamespace,
  DurableObjectState,
  Fetcher,
  Request as WorkerRequest,
  Response as WorkerResponse,
  WebSocket as WorkerSocket,
  WebSocketPair as Pair,
  WebSocketRequestResponsePair as AutoResponse,
  Response as ResponseClass,
} from "@cloudflare/workers-types";
import { z } from "zod";
import { RemoteHost } from "../service/src/session/remote";
import { resources } from "./http";
import { Panel } from "./panel";
import { Store } from "./store";

declare const WebSocketPair: typeof Pair;
declare const WebSocketRequestResponsePair: typeof AutoResponse;
declare const Response: typeof ResponseClass;

interface Env {
  CENTER: DurableObjectNamespace;
  ASSETS: Fetcher;
  PANEL_TOKEN: string;
  NODE_HASHES: string;
  LOCAL_EPHEMERAL_BOARD?: string;
}

function registry(env: Env) {
  const entries = z
    .record(z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/), z.string().regex(/^[0-9a-f]{64}$/))
    .parse(JSON.parse(env.NODE_HASHES));
  const values = Object.values(entries);
  if (
    new Set(values).size !== values.length ||
    values.some((hash) => matches(env.PANEL_TOKEN, hash)) ||
    Object.keys(entries).some((id) => id === "local" || Object.hasOwn(Object.prototype, id))
  )
    throw Error("Invalid registry");
  return new Map(Object.entries(entries));
}

function matches(value: string, hash: string) {
  return timingSafeEqual(createHash("sha256").update(value).digest(), Buffer.from(hash, "hex"));
}

function deny(browser = false) {
  return new Response("Unauthorized", {
    status: 401,
    headers: browser ? { "WWW-Authenticate": 'Basic realm="agent-team"' } : {},
  });
}

export default {
  async fetch(request: WorkerRequest, env: Env): Promise<WorkerResponse> {
    const url = new URL(request.url);
    const headers = request.headers;
    const upgrade = headers.get("upgrade")?.toLowerCase() === "websocket";
    if (url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
      return new Response("HTTPS required", { status: 403 });
    const write = request.method === "PATCH" && url.pathname === "/api/settings";
    if (request.method !== "GET" && request.method !== "HEAD" && !write)
      return new Response("Method not allowed", { status: 405 });
    if (
      (write && headers.get("origin") !== url.origin) ||
      (url.pathname.startsWith("/api/") &&
        headers.has("origin") &&
        headers.get("origin") !== url.origin) ||
      (url.pathname.startsWith("/api/") &&
        headers.has("sec-fetch-site") &&
        !["same-origin", "none"].includes(headers.get("sec-fetch-site")!))
    )
      return new Response("Forbidden", { status: 403 });
    if (!env.PANEL_TOKEN || !/^[a-zA-Z0-9_-]{43,}$/.test(env.PANEL_TOKEN) || !env.NODE_HASHES)
      return new Response("Center not configured", { status: 503 });
    const auth = headers.get("authorization") ?? "";
    if (url.pathname === "/api/node") {
      const id = headers.get("x-agent-node") ?? "";
      let hash: string | undefined;
      try {
        hash = registry(env).get(id);
      } catch {
        return new Response("Invalid device registry", { status: 503 });
      }
      if (
        !upgrade ||
        headers.has("origin") ||
        !hash ||
        !auth.startsWith("Bearer ") ||
        !matches(auth.slice(7), hash)
      )
        return deny();
    } else {
      const expected = "Basic " + Buffer.from("panel:" + env.PANEL_TOKEN).toString("base64");
      if (!matches(auth, createHash("sha256").update(expected).digest("hex"))) return deny(true);
      if (upgrade && (url.pathname !== "/" || headers.get("origin") !== url.origin))
        return new Response("Forbidden", { status: 403 });
    }
    const target =
      !upgrade && !url.pathname.startsWith("/api/") ? env.ASSETS : env.CENTER.getByName("panel");
    const forwarded = new Headers([...request.headers]);
    forwarded.delete("authorization");
    forwarded.delete("cookie");
    return target.fetch(request, { headers: forwarded });
  },
};

class NodeSocket extends EventEmitter {
  constructor(private socket: WorkerSocket) {
    super();
    socket.addEventListener("message", ({ data }) =>
      this.emit("message", typeof data === "string" ? Buffer.from(data) : data),
    );
    socket.addEventListener("close", () => this.emit("close"));
    socket.addEventListener("error", () => this.emit("error"));
  }
  send(data: string) {
    this.socket.send(data);
  }
  terminate() {
    this.socket.close(1008, "Device channel closed");
  }
}

export class Center {
  private panel: Panel;
  private readonly browserTag: string;
  constructor(
    private state: DurableObjectState,
    env: Env,
  ) {
    this.browserTag = createHmac("sha256", env.PANEL_TOKEN)
      .update("agent-team/browser/v1")
      .digest("hex");
    state.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair('{"type":"ping"}', '{"type":"pong"}'),
    );
    const hosts = new Map<string, RemoteHost>();
    for (const id of registry(env).keys()) {
      // The node backs off up to 15 s plus a 10 s handshake. Keep the
      // channel epoch and replay queue through a short outage only.
      let grace: ReturnType<typeof setTimeout> | undefined;
      const host = new RemoteHost(id, id, "", () => {
        if (grace) clearTimeout(grace);
        grace = host.channel.connected
          ? undefined
          : setTimeout(() => {
              grace = undefined;
            }, 30_000);
        this.panel.changed(host);
      });
      hosts.set(id, host);
    }
    const store = new Store(state);
    this.panel = new Panel(hosts, store, env.LOCAL_EPHEMERAL_BOARD === "1");
    for (const socket of state.getWebSockets()) {
      if (socket.readyState !== 1) continue;
      if (!state.getTags(socket).includes(this.browserTag)) socket.close(1008, "Sign in again");
      else if (store.recoveredInterrupted) socket.close(1012, "Reload interrupted conversations");
      else this.panel.connect(socket, true);
    }
  }
  webSocketMessage(socket: WorkerSocket, data: string | ArrayBuffer) {
    return this.panel.receive(socket, data);
  }
  webSocketClose(socket: WorkerSocket) {
    this.panel.disconnect(socket);
  }
  webSocketError(socket: WorkerSocket) {
    this.panel.disconnect(socket);
    if (socket.readyState === 1) socket.close(1011, "Browser connection failed");
  }
  async fetch(request: WorkerRequest): Promise<WorkerResponse> {
    const url = new URL(request.url);
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return resources(request, this.panel);
    }
    const [client, socket] = Object.values(new WebSocketPair());
    if (url.pathname === "/api/node") {
      const host = this.panel.hosts.get(request.headers.get("x-agent-node") ?? "");
      if (!host) return deny();
      // Channel acknowledgements, RPCs and the peer epoch live in memory.
      // A fresh handshake would reset the device and destroy its sessions.
      socket.accept();
      host.channel.attach(new NodeSocket(socket));
    } else {
      this.state.acceptWebSocket(socket, [this.browserTag]);
      this.panel.connect(socket);
    }
    return new Response(null, { status: 101, webSocket: client });
  }
}
