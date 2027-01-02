import { randomUUID, X509Certificate } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type Server } from "node:https";
import type { IncomingMessage } from "node:http";
import { Socket, isIPv4, type AddressInfo } from "node:net";
import { networkInterfaces } from "node:os";
import { WebSocketServer, type WebSocket } from "ws";
import type { DirectSurfaceConfig } from "yoke-wire/config";
import { kernel } from "yoke-wire/kernel/runtime";
import {
  surfaceLanMessage,
  surfaceLanPath,
  surfaceLanPing,
  surfaceLanReady,
  surfaceLanSelected,
  surfaceLanLeaseMs,
  type SurfaceFrameMeta,
  type SurfaceLanBinding,
  type SurfaceLanGrant,
  type SurfaceLanReply,
  type SurfacePeerInputMessage,
  type SurfaceTarget,
  type SurfaceViewport,
} from "yoke-wire/protocol/surface";
import { encodePeerPacket } from "yoke-wire/transport/peer-packet";

const virtualAdapter =
  /(?:wsl|docker|vethernet|vmnet|vmware|virtualbox|vbox|virbr|^br-|^veth|^tun|^tap|clash|mihomo)/i;
const overlayAdapter = /tailscale|zerotier/i;
const ticketLifetime = 60_000;

function ipv4(address: string) {
  if (!isIPv4(address)) return undefined;
  return address.split(".").reduce((number, octet) => (number << 8) | Number(octet), 0);
}

export function lanInterfaces(interfaces = networkInterfaces()) {
  return Object.entries(interfaces).flatMap(([name, entries]) =>
    (entries ?? []).flatMap((entry) => {
      if (entry.family !== "IPv4") return [];
      const address = ipv4(entry.address);
      if (address === undefined) return [];
      const kind = kernel().lanAddress(
        address,
        Number(virtualAdapter.test(name) && !overlayAdapter.test(name)),
      );
      const prefix = entry.cidr ? Number(entry.cidr.split("/")[1]) : 0;
      if (
        !kind ||
        (kind === 1 && !entry.internal) ||
        (kind === 3 && !overlayAdapter.test(name)) ||
        (kind === 2 && (!prefix || entry.internal))
      )
        return [];
      return [{ address: entry.address, ipv4: address, prefix }];
    }),
  );
}

type Interface = ReturnType<typeof lanInterfaces>[number];
type Frame = { meta: SurfaceFrameMeta; geometryEpoch?: number; data: Uint8Array };
type Client = {
  active: boolean;
  renewal: number;
  deadline?: ReturnType<typeof setTimeout>;
  grant?: { ticket: string; expires: number };
  socket?: WebSocket;
  revoke?: () => void;
};

function centerOrigin(value: string) {
  const url = new URL(value);
  if (url.protocol === "wss:") url.protocol = "https:";
  if (url.protocol === "ws:") url.protocol = "http:";
  return url.origin;
}

export class LanDesktop {
  private readonly clients = new Map<string, Client>();
  private readonly sockets = new WebSocketServer({
    noServer: true,
    maxPayload: 128 * 1024,
    perMessageDeflate: false,
  });
  private readonly listeners = new Set<Server>();
  private readonly origin: string;
  private started?: Promise<{ endpoints: string[]; certificate: string }>;
  private closed = false;
  private closing?: Promise<void>;

  constructor(
    private readonly config: DirectSurfaceConfig,
    origin: string,
    private readonly target: SurfaceTarget,
    private readonly capture: (signal: AbortSignal, viewport?: SurfaceViewport) => Promise<Frame>,
    private readonly input: (message: SurfacePeerInputMessage) => void,
  ) {
    this.origin = centerOrigin(origin);
  }

  update(bindings: SurfaceLanBinding[]) {
    if (this.closed) return;
    const current = new Set(bindings.map((binding) => binding.session));
    for (const [session, client] of this.clients) {
      if (current.has(session)) continue;
      this.remove(session, client);
    }
    for (const { session, active, renewal } of bindings) {
      const client = this.clients.get(session);
      if (!client) {
        // Only the initial bind can introduce a session. A delayed keepalive
        // cannot resurrect an expired authorization or issue another ticket.
        if (renewal === 0) {
          const pending = { active: false, renewal };
          this.clients.set(session, pending);
          this.expire(session, pending, ticketLifetime);
        }
      } else if (renewal > client.renewal) {
        const promoted = !client.active && active;
        client.active = active;
        client.renewal = renewal;
        this.expire(session, client, surfaceLanLeaseMs);
        if (promoted && client.socket)
          client.socket.send(
            JSON.stringify(surfaceLanSelected.parse({ ...this.target, type: "selected", session })),
          );
      }
    }
  }

  private remove(session: string, client: Client) {
    this.clients.delete(session);
    clearTimeout(client.deadline);
    client.revoke?.();
  }

  private expire(session: string, client: Client, ms: number) {
    clearTimeout(client.deadline);
    client.deadline = setTimeout(() => this.remove(session, client), ms);
    client.deadline.unref();
  }

  async grant(request: SurfaceLanGrant): Promise<SurfaceLanReply> {
    const client = this.clients.get(request.session);
    if (this.closed || !client || client.grant || client.socket)
      throw Error("LAN watch unavailable");
    const started = (this.started ??= this.listen().catch((error: unknown) => {
      this.started = undefined;
      throw error;
    }));
    const { endpoints, certificate } = await started;
    if (this.closed || this.clients.get(request.session) !== client || client.grant)
      throw Error("LAN watch ended");
    const ticket = randomUUID();
    client.grant = { ticket, expires: Date.now() + ticketLifetime };
    return { ...request, ticket, endpoints, certificate };
  }

  private async listen() {
    const [cert, key] = await Promise.all([
      readFile(this.config.certificate),
      readFile(this.config.key),
    ]);
    if (this.closed) throw Error("LAN listener closed");
    const certificate = new X509Certificate(cert).toString();
    const addresses = new Map(lanInterfaces().map((entry) => [entry.address, entry]));
    const endpoints = await Promise.all(
      [...addresses.values()].map(async (entry) => this.listenAt(entry, cert, key)),
    );
    const reachable = endpoints.filter((endpoint): endpoint is string => !!endpoint);
    if (!reachable.length) throw Error("No eligible LAN listener");
    if (this.config.hostname)
      reachable.unshift(
        new URL(surfaceLanPath, `wss://${this.config.hostname}:${this.config.port}`).href,
      );
    return { endpoints: reachable.slice(0, 16), certificate };
  }

  private listenAt(entry: Interface, cert: Buffer, key: Buffer) {
    const server = createServer({ cert, key, handshakeTimeout: 5000 }, (request, response) => {
      const url = URL.parse(request.url ?? "/", "https://localhost");
      if (!this.admit(request, entry) || url?.pathname !== surfaceLanPing) {
        response.writeHead(404).end();
        return;
      }
      const headers = {
        "Access-Control-Allow-Origin": this.origin,
        "Access-Control-Allow-Private-Network": "true",
        "Cache-Control": "no-store",
      };
      if (request.method === "OPTIONS") {
        response.writeHead(204, headers).end();
        return;
      }
      const challenge = url.searchParams.get("challenge");
      if (request.method !== "GET" || !challenge || challenge.length > 128) {
        response.writeHead(400).end();
        return;
      }
      response
        .writeHead(200, { ...headers, "Content-Type": "application/json" })
        .end(JSON.stringify({ deviceId: this.target.hostId, challenge }));
    });
    server.on("upgrade", (request, socket, head) => {
      if (
        !this.admit(request, entry) ||
        request.url !== surfaceLanPath ||
        this.sockets.clients.size >= 128
      ) {
        socket.destroy();
        return;
      }
      if (socket instanceof Socket) {
        socket.setNoDelay(true);
      }
      this.sockets.handleUpgrade(request, socket, head, (ws) => this.attach(ws));
    });
    this.listeners.add(server);
    return new Promise<string | undefined>((resolve) => {
      server.once("error", () => {
        this.listeners.delete(server);
        resolve(undefined);
      });
      server.listen(this.config.port, entry.address, () => {
        if (this.closed) {
          server.close();
          resolve(undefined);
        } else {
          const { port } = server.address() as AddressInfo;
          resolve(new URL(surfaceLanPath, `wss://${entry.address}:${port}`).href);
        }
      });
    });
  }

  private admit(request: IncomingMessage, entry: Interface) {
    if (this.closed || request.headers.origin !== this.origin || !request.socket.localPort)
      return false;
    const remote = ipv4(request.socket.remoteAddress ?? "");
    if (remote === undefined || !kernel().lanSameSubnet(entry.ipv4, remote, entry.prefix))
      return false;
    const site = request.headers["sec-fetch-site"];
    if (
      site !== undefined &&
      site !== "same-origin" &&
      site !== "same-site" &&
      site !== "cross-site"
    )
      return false;
    const host = request.headers.host?.toLowerCase();
    return [entry.address, this.config.hostname].some(
      (name) => name && new URL(`https://${name}:${request.socket.localPort}`).host === host,
    );
  }

  private attach(socket: WebSocket) {
    let client: Client | undefined;
    let capturePending = false;
    const cancel = new AbortController();
    const deadline = setTimeout(() => socket.terminate(), 5000);
    deadline.unref();
    socket.on("close", () => {
      clearTimeout(deadline);
      cancel.abort();
      if (client?.socket === socket) {
        client.socket = undefined;
        client.revoke = undefined;
      }
    });
    socket.on("error", () => socket.terminate());
    socket.on("message", (data, binary) => {
      let body: unknown;
      try {
        if (binary || !Buffer.isBuffer(data)) throw Error("Unexpected LAN packet");
        body = JSON.parse(data.toString("utf8"));
      } catch {
        socket.close(1008);
        return;
      }
      const parsed = surfaceLanMessage.safeParse(body);
      if (!parsed.success) return socket.close(1008);
      const message = parsed.data;
      if (message.type === "open") {
        if (client || !this.matches(message)) return socket.close(1008);
        const authorized = [...this.clients.values()].find(
          ({ grant }) => grant?.ticket === message.ticket && grant.expires > Date.now(),
        );
        if (!authorized || authorized.socket) return socket.close(1008);
        authorized.grant = undefined;
        authorized.socket = socket;
        client = authorized;
        authorized.revoke = () => {
          cancel.abort();
          socket.terminate();
        };
        deadline.refresh();
        socket.send(
          JSON.stringify(
            surfaceLanReady.parse({ ...this.target, type: "ready", challenge: message.challenge }),
          ),
        );
        return;
      }
      if (!client || client.socket !== socket || cancel.signal.aborted) return socket.close(1008);
      deadline.refresh();
      if (message.type === "surface_human_input") {
        if (client.active && this.matches(message)) this.input(message);
        return;
      }
      if (capturePending) return socket.close(1008);
      capturePending = true;
      void this.capture(cancel.signal, message.viewport)
        .then(({ meta, geometryEpoch, data }) => {
          cancel.signal.throwIfAborted();
          const packet = encodePeerPacket(
            { type: "surface_frame", hostId: this.target.hostId, meta, geometryEpoch },
            data,
          );
          if (!packet) throw Error("LAN frame exceeds packet limit");
          socket.send(packet, (error) => {
            capturePending = false;
            if (error) socket.terminate();
          });
        })
        .catch(() => socket.terminate());
    });
  }

  private matches(target: SurfaceTarget) {
    return target.hostId === this.target.hostId && target.surfaceId === this.target.surfaceId;
  }

  async close() {
    if (this.closing) return this.closing;
    this.closed = true;
    for (const [session, client] of this.clients) this.remove(session, client);
    for (const client of this.sockets.clients) client.terminate();
    this.sockets.close();
    this.closing = Promise.all(
      [...this.listeners].map(
        (server) =>
          new Promise<void>((resolve) => {
            server.close(() => resolve());
            server.closeAllConnections();
          }),
      ),
    ).then(() => {
      this.listeners.clear();
    });
    return this.closing;
  }
}
