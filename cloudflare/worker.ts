import { iceProvider, type IceOptions } from "../service/src/transport/ice";
import { createHash, timingSafeEqual } from "node:crypto";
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
import { RemoteHost } from "../service/src/server/core/remote";
import {
  BrowserPeers,
  browserAccess as peerAccess,
  browserPrincipal,
} from "../service/src/server/core/browser-peers";
import { DeviceUnavailable } from "../service/src/protocol/channel";
import { sharedDevice } from "../service/src/server/core/files";
import { remoteEndpoint } from "../service/src/workspace/transfer";
import { binary, resources } from "./http";
import { Panel } from "./panel";
import { Store } from "./store";
import { Uploads } from "./uploads";
import {
  BrowserSessions,
  browserAccess,
  credentialQuery,
  SESSION_HEADER,
  SESSION_PATH,
} from "./auth";

declare const WebSocketPair: typeof Pair;
declare const WebSocketRequestResponsePair: typeof AutoResponse;
declare const Response: typeof ResponseClass;

interface Env extends IceOptions {
  CENTER: DurableObjectNamespace;
  ASSETS: Fetcher;
  PANEL_TOKEN: string;
  NODE_HASHES: string;
  STORAGE_BUDGET_BYTES?: string;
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

function deny() {
  return new Response("Unauthorized", {
    status: 401,
    headers: {
      "Cache-Control": "no-store",
    },
  });
}

const installFiles = new Set([
  "/manifest.webmanifest",
  "/icons/apple-touch-icon.png",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
]);

export default {
  async fetch(request: WorkerRequest, env: Env): Promise<WorkerResponse> {
    const url = new URL(request.url);
    const headers = request.headers;
    const upgrade = headers.get("upgrade")?.toLowerCase() === "websocket";
    if (url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
      return new Response("HTTPS required", { status: 403 });
    if (url.pathname === SESSION_PATH || credentialQuery(url))
      return new Response("Bad request", { status: 400 });
    const transfer = url.pathname === "/api/transfer" || url.pathname === "/api/peer";
    const write =
      (request.method === "PATCH" && url.pathname === "/api/settings") ||
      (request.method === "POST" &&
        (transfer || ["/api/open", "/upload", "/login", "/logout"].includes(url.pathname)));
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
    const forwarded = new Headers([...request.headers]);
    forwarded.delete("authorization");
    forwarded.delete("cookie");
    forwarded.delete(SESSION_HEADER);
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
    } else if (upgrade || !installFiles.has(url.pathname)) {
      const grant = await browserAccess(request, env.PANEL_TOKEN, env.CENTER.getByName("panel"));
      if (typeof grant !== "string") return grant;
      if (grant && (upgrade || transfer || url.searchParams.has("share")))
        forwarded.set(SESSION_HEADER, grant);
      if (upgrade && (url.pathname !== "/" || headers.get("origin") !== url.origin))
        return new Response("Forbidden", { status: 403 });
    }
    if (
      upgrade ||
      url.pathname.startsWith("/api/") ||
      url.pathname === "/upload" ||
      url.pathname.startsWith("/uploads/")
    )
      return env.CENTER.getByName("panel").fetch(request, { headers: forwarded });
    const asset = await env.ASSETS.fetch(request, { headers: forwarded });
    const response = new Response(asset.body, asset);
    response.headers.set("X-Content-Type-Options", "nosniff");
    response.headers.set("Referrer-Policy", "same-origin");
    if (!installFiles.has(url.pathname))
      response.headers.set(
        "Cache-Control",
        asset.headers.get("Content-Type")?.startsWith("text/html")
          ? "private, no-store"
          : "private, no-cache",
      );
    return response;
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
  private readonly auth: BrowserSessions;
  private readonly peers: BrowserPeers;
  private readonly uploads: Uploads;
  private readonly store: Store;
  constructor(
    private state: DurableObjectState,
    env: Env,
  ) {
    this.auth = new BrowserSessions(
      state,
      env.PANEL_TOKEN,
      (socket) => this.panel.disconnect(socket),
      (id) => this.peers.revoke(id),
    );
    this.peers = new BrowserPeers(
      (id, access) => {
        const place = this.panel.resource(id, false);
        if (!place?.cwd) return;
        const host = this.panel.hosts.get(place.hostId);
        if (!host?.connected) throw new DeviceUnavailable(503);
        const principal = browserPrincipal(access, place.hostId);
        const filesAt = (root: string) => remoteEndpoint(host, root, id, principal);
        return { ...place, endpoint: filesAt(place.cwd), downloadAt: filesAt };
      },
      (hostId) => !!this.panel.hosts.get(hostId)?.connected,
      (target) => sharedDevice(target, this.panel.hosts.get(target.device)),
      (id) =>
        this.panel.surfaces.router.available(id)
          ? this.panel.hosts.get(id)?.surfacePeer()
          : undefined,
    );
    this.uploads = new Uploads(state);
    state.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair('{"type":"ping"}', '{"type":"pong"}'),
    );
    const hosts = new Map<string, RemoteHost>();
    const ice = iceProvider(env);
    for (const id of registry(env).keys()) {
      // The node backs off up to 15 s plus a 10 s handshake. Keep the
      // channel epoch and replay queue through a short outage only.
      let grace: ReturnType<typeof setTimeout> | undefined;
      const host = new RemoteHost(id, id, undefined, () => {
        if (grace) clearTimeout(grace);
        grace = host.channel.connected
          ? undefined
          : setTimeout(() => {
              grace = undefined;
              if (!host.channel.connected)
                console.warn("Execution device offline beyond reconnect window", { id });
            }, 30_000);
        this.panel.changed(host);
      });
      host.ice = ice;
      this.uploads.enable(host);
      hosts.set(id, host);
    }
    const store = new Store(state, {
      budgetBytes:
        env.STORAGE_BUDGET_BYTES === undefined ? undefined : Number(env.STORAGE_BUDGET_BYTES),
    });
    this.store = store;
    this.panel = new Panel(
      hosts,
      store,
      this.uploads,
      (socket) => this.auth.allow(socket),
      () => this.peers.revalidate(),
      (socket) => (target, ref, tier) =>
        this.peers.bindSurface(
          peerAccess(this.auth.socketSession(socket), ref.page),
          target,
          ref,
          tier,
        ),
    );
    for (const socket of state.getWebSockets()) {
      if (socket.readyState !== 1) continue;
      if (!this.auth.allow(socket)) continue;
      if (store.recoveredInterrupted) socket.close(1012, "Reload interrupted conversations");
      else this.panel.connect(socket, true);
    }
  }
  alarm() {
    return this.auth.alarm();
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
    if (url.pathname === SESSION_PATH) return this.auth.handle(request);
    if (
      url.pathname.startsWith("/api/library/") &&
      (request.method === "GET" || request.method === "HEAD")
    ) {
      try {
        const item = await this.panel.libraries.picture(url.pathname);
        if (item) {
          const response = binary(Buffer.from(item.base64, "base64"), url.pathname);
          response.headers.set("Content-Type", item.mime);
          return response;
        }
      } catch {
        return new Response(null, { status: 503 });
      }
      return new Response(null, { status: 404 });
    }
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      if (url.pathname === "/upload" || url.pathname.startsWith("/uploads/")) {
        const response = await this.uploads.handle(request);
        if (request.method === "POST" && response.ok) this.store.checkCapacity();
        return response;
      }
      return resources(request, this.panel, this.peers, this.auth.transferSession(request));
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
      const tags = this.auth.tags(request);
      if (!tags) return deny();
      this.state.acceptWebSocket(socket, tags);
      this.panel.connect(socket);
    }
    return new Response(null, { status: 101, webSocket: client });
  }
}
