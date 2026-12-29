import { iceProvider, type IceOptions } from "agent-team-wire/transport/ice";
import { randomBytes } from "node:crypto";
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
import { RemoteHost } from "../core/remote";
import { BrowserPeers } from "../core/transport/browser-peers";
import { browserAccess as peerAccess, browserPrincipal } from "../core/transport/browser-access";
import { NODE_ID_HEADER, NODE_KEEPALIVE_HEADER, NODE_PATH } from "agent-team-wire/kernel/bindings";
import { DeviceUnavailable } from "agent-team-wire/protocol/channel";
import { webAppFrameHeaders, webAppFramePath } from "agent-team-wire/protocol/web-app-frame";
import { sharedDevice } from "../core/transfer/files";
import { installFiles } from "../core/login-brand";
import { remoteEndpoint } from "../core/transfer/copy";
import { binary, resources, type RegisteredNodeEntry, type RegisteredNodesApi } from "./http";
import { Panel } from "./panel";
import { Store } from "./store";
import { Uploads } from "./uploads";
import {
  BrowserSessions,
  browserAccess,
  credentialQuery,
  isValidNodeId,
  matchesHexDigest,
  matchesTokenHash,
  NODE_AUTH_HEADER,
  SESSION_HEADER,
  SESSION_PATH,
  sha256Hex,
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
    values.some((hash) => matchesTokenHash(env.PANEL_TOKEN, hash)) ||
    Object.keys(entries).some((id) => !isValidNodeId(id))
  )
    throw Error("Invalid registry");
  return new Map(Object.entries(entries));
}

function deny() {
  return new Response("Unauthorized", {
    status: 401,
    headers: {
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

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
        (transfer ||
          ["/api/open", "/api/registered-nodes", "/upload", "/login", "/logout"].includes(
            url.pathname,
          ))) ||
      (request.method === "DELETE" && url.pathname.startsWith("/api/registered-nodes/"));
    if (request.method !== "GET" && request.method !== "HEAD" && !write)
      return new Response("Method not allowed", {
        status: 405,
        headers: { "Cache-Control": "private, no-store" },
      });
    if (
      (write && headers.get("origin") !== url.origin) ||
      (url.pathname.startsWith("/api/") &&
        headers.has("origin") &&
        headers.get("origin") !== url.origin) ||
      (url.pathname.startsWith("/api/") &&
        headers.has("sec-fetch-site") &&
        !["same-origin", "none"].includes(headers.get("sec-fetch-site")!))
    )
      return new Response("Forbidden", {
        status: 403,
        headers: { "Cache-Control": "private, no-store" },
      });
    if (!env.PANEL_TOKEN || !/^[a-zA-Z0-9_-]{43,}$/.test(env.PANEL_TOKEN) || !env.NODE_HASHES)
      return new Response("Center not configured", { status: 503 });
    const auth = headers.get("authorization") ?? "";
    const forwarded = new Headers([...request.headers]);
    forwarded.delete("authorization");
    forwarded.delete("cookie");
    forwarded.delete(SESSION_HEADER);
    forwarded.delete(NODE_AUTH_HEADER);
    if (url.pathname === NODE_PATH) {
      const id = headers.get(NODE_ID_HEADER) ?? "";
      let staticNodes: Map<string, string>;
      try {
        staticNodes = registry(env);
      } catch {
        return new Response("Invalid device registry", { status: 503 });
      }
      if (!upgrade || headers.has("origin") || !isValidNodeId(id) || !auth.startsWith("Bearer "))
        return deny();
      const token = auth.slice(7);
      if (!token) return deny();
      const staticHash = staticNodes.get(id);
      if (staticHash) {
        if (!matchesTokenHash(token, staticHash)) return deny();
        forwarded.set(NODE_AUTH_HEADER, "static");
      } else {
        forwarded.set(NODE_AUTH_HEADER, sha256Hex(token));
      }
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
    // Static Assets can redirect an HTML file to its extensionless URL.
    if (url.pathname === webAppFramePath || url.pathname + ".html" === webAppFramePath) {
      for (const [name, value] of Object.entries(webAppFrameHeaders))
        response.headers.set(name, value);
    } else if (!installFiles.has(url.pathname))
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
  private readonly staticNodes: Set<string>;
  private readonly ice: ReturnType<typeof iceProvider>;
  private readonly graceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly nodesApi: RegisteredNodesApi;
  constructor(
    private state: DurableObjectState,
    env: Env,
  ) {
    this.auth = new BrowserSessions(
      state,
      env.PANEL_TOKEN,
      (socket) => this.panel.disconnect(socket),
      (id) => {
        this.panel.surfaces.router.revalidateDelegations();
        return this.peers.revoke(id);
      },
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
    this.ice = iceProvider(env);
    const store = new Store(state, {
      budgetBytes:
        env.STORAGE_BUDGET_BYTES === undefined ? undefined : Number(env.STORAGE_BUDGET_BYTES),
    });
    this.store = store;
    const staticIds = [...registry(env).keys()];
    this.staticNodes = new Set(staticIds);
    const hosts = new Map<string, RemoteHost>();
    for (const id of staticIds) hosts.set(id, this.createHost(id, id));
    for (const node of store.listActiveNodes()) {
      if (!hosts.has(node.id)) hosts.set(node.id, this.createHost(node.id, node.label ?? node.id));
    }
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
      (socket) => this.auth.canConfirm(socket),
      (socket) => this.auth.delegationAccess(socket),
    );
    this.nodesApi = {
      list: () => {
        const items: RegisteredNodeEntry[] = [...this.staticNodes].map((id) => ({
          id,
          label: null,
          source: "secret",
          createdAt: null,
          connected: Boolean(this.panel.hosts.get(id)?.connected),
        }));
        for (const node of this.store.listActiveNodes()) {
          if (this.staticNodes.has(node.id)) continue;
          items.push({
            id: node.id,
            label: node.label,
            source: "dynamic" as const,
            createdAt: node.createdAt,
            connected: Boolean(this.panel.hosts.get(node.id)?.connected),
          });
        }
        return items;
      },
      register: (id, label) => {
        if (this.staticNodes.has(id))
          return {
            ok: false,
            status: 409,
            error: "Device ID is already configured in static secrets.",
          };
        let token = randomBytes(32).toString("base64url");
        let tokenHash = sha256Hex(token);
        while (matchesTokenHash(env.PANEL_TOKEN, tokenHash)) {
          token = randomBytes(32).toString("base64url");
          tokenHash = sha256Hex(token);
        }
        const createdAt = Date.now();
        if (!this.store.registerNode(id, tokenHash, label, createdAt))
          return { ok: false, status: 409, error: "Device ID is already registered." };
        this.panel.addHost(this.createHost(id, label ?? id));
        return { ok: true, node: { id, label, token, createdAt } };
      },
      revoke: (id) => {
        if (this.staticNodes.has(id))
          return {
            ok: false,
            status: 409,
            error: "Static secret devices cannot be revoked from the web panel.",
          };
        if (!this.store.revokeNode(id, Date.now()))
          return { ok: false, status: 404, error: "Device not found." };
        const timer = this.graceTimers.get(id);
        if (timer) {
          clearTimeout(timer);
          this.graceTimers.delete(id);
        }
        this.panel.removeHost(id);
        return { ok: true };
      },
    };
    for (const socket of state.getWebSockets()) {
      if (socket.readyState !== 1) continue;
      if (!this.auth.allow(socket)) continue;
      if (store.recoveredInterrupted) socket.close(1012, "Reload interrupted conversations");
      else this.panel.connect(socket, true);
    }
  }
  private createHost(id: string, label: string) {
    // The node backs off up to 15 s plus a 10 s handshake. Keep the
    // channel epoch and replay queue through a short outage only.
    const host = new RemoteHost(id, label, undefined, () => {
      const existing = this.graceTimers.get(id);
      if (existing) clearTimeout(existing);
      if (this.panel.hosts.get(id) !== host) {
        this.graceTimers.delete(id);
        return;
      }
      if (host.channel.connected) {
        this.graceTimers.delete(id);
      } else {
        this.graceTimers.set(
          id,
          setTimeout(() => {
            this.graceTimers.delete(id);
            if (this.panel.hosts.get(id) === host && !host.channel.connected)
              console.warn("Execution device offline beyond reconnect window", { id });
          }, 30_000),
        );
      }
      this.panel.changed(host);
    });
    host.ice = this.ice;
    this.uploads.enable(host);
    return host;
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
      return resources(
        request,
        this.panel,
        this.peers,
        this.auth.transferSession(request),
        this.nodesApi,
      );
    }
    if (url.pathname === NODE_PATH) {
      const id = request.headers.get(NODE_ID_HEADER) ?? "";
      const authProof = request.headers.get(NODE_AUTH_HEADER) ?? "";
      if (!isValidNodeId(id)) return deny();
      if (this.staticNodes.has(id)) {
        if (authProof !== "static") return deny();
      } else {
        const storedHash = this.store.activeNodeHash(id);
        if (!storedHash || !matchesHexDigest(authProof, storedHash)) return deny();
      }
      const host = this.panel.hosts.get(id);
      if (!host) return deny();
      const [client, socket] = Object.values(new WebSocketPair());
      // Channel acknowledgements, RPCs and the peer epoch live in memory.
      // A fresh handshake would reset the device and destroy its sessions.
      socket.accept();
      host.channel.attachDevice(new NodeSocket(socket), request.headers.get(NODE_KEEPALIVE_HEADER));
      return new Response(null, { status: 101, webSocket: client });
    }
    const tags = this.auth.tags(request);
    if (!tags) return deny();
    const [client, socket] = Object.values(new WebSocketPair());
    this.state.acceptWebSocket(socket, tags);
    this.panel.connect(socket);
    return new Response(null, { status: 101, webSocket: client });
  }
}
