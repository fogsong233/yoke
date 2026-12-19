import type { FileTarget } from "../../../service/src/protocol/shares";
import { fileQuery } from "./file-target";
import { MultiplexPeer } from "../../../service/src/transport/multiplex";
import { receivePeerPacket } from "../../../service/src/transport/peer-packet";
import type { RtcFactory } from "../../../service/src/transport/peer";
import { PeerPool, untilAborted } from "../../../service/src/transport/pool";
import { channelClient, peerId } from "../../../service/src/transport/pooled-client";
import { peerClientHeader, parsePeerReply } from "../../../service/src/transport/peer-reply";
import type { PeerRequest } from "../../../service/src/transport/pool-signal";
import { LinkLost, type Route, type StatusCallback } from "../../../service/src/transport/route";
import { connectPooledSurface, type ConnectSurfacePeer } from "../surface/transport";

type BrowserPath = Pick<MultiplexPeer, "route" | "available" | "open" | "close"> & {
  id: string;
  connection: RTCPeerConnection;
};
type KnownWorkspace = { id: string; hostId: string; archivedAt?: number | null };
type PeerTarget = FileTarget | { surfaceHost: string };
let workspaces = new Map<string, string>();
let devices = new Set<string>();
let centerOnline = false;
let page: string | undefined;
const pool = new PeerPool<string, BrowserPath>();
const unsupported = new Set<string>();
const focused = new Map<string, { ws: FileTarget; warm: () => void }>();

class PeerUnsupported extends Error {}
class SignalingOffline extends Error {}
class StaleConnection extends LinkLost {}

export function peerClientHeaders() {
  return { [peerClientHeader]: (page ??= peerId()) };
}

export function syncPeerWorkspaces(
  list: KnownWorkspace[],
  hosts: { id: string; connected: boolean }[],
  online: boolean,
) {
  workspaces = new Map(list.filter((w) => !w.archivedAt).map((w) => [w.id, w.hostId]));
  const present = new Set(hosts.filter((host) => host.connected).map((host) => host.id));
  for (const host of devices) if (!present.has(host)) unsupported.delete(host);
  devices = present;
  centerOnline = online;
}

export function hasReadyPeer(ws: FileTarget, hostId?: string) {
  const host = typeof ws === "string" ? workspaces.get(ws) : ws.device;
  if (
    !centerOnline ||
    !host ||
    (hostId && hostId !== host) ||
    !devices.has(host) ||
    !navigator.onLine
  )
    return false;
  const state = pool.readyPath(host)?.connection.iceConnectionState;
  return state === "connected" || state === "completed";
}

export function closePeerConnections() {
  pool.close();
  unsupported.clear();
}

function waitForNetwork(signal: AbortSignal, delay: number) {
  return new Promise<void>((resolve, reject) => {
    const abort = () => {
      finish();
      reject(new LinkLost());
    };
    const ready = () => {
      finish();
      resolve();
    };
    const finish = () => {
      window.clearTimeout(timer);
      window.removeEventListener("online", ready);
      signal.removeEventListener("abort", abort);
    };
    const timer = window.setTimeout(ready, delay);
    window.addEventListener("online", ready, { once: true });
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}

async function post(ws: PeerTarget, request: PeerRequest, signal?: AbortSignal, keepalive = false) {
  const limit = AbortSignal.timeout(17000);
  if (!keepalive && !navigator.onLine) throw new SignalingOffline("Browser offline");
  const query =
    typeof ws !== "string" && "surfaceHost" in ws
      ? new URLSearchParams(ws).toString()
      : fileQuery(ws);
  const response = await fetch("api/peer?" + query, {
    method: "POST",
    mode: "same-origin",
    redirect: "manual",
    headers: { "Content-Type": "application/json", ...peerClientHeaders() },
    body: JSON.stringify(request),
    signal: signal ? AbortSignal.any([signal, limit]) : limit,
    keepalive,
  }).catch((error: unknown) => {
    if (error instanceof TypeError && !keepalive)
      throw new SignalingOffline("Peer signaling unavailable");
    throw error;
  });
  if (response.type === "opaqueredirect") throw Error("Sign in again.");
  const raw = await response.text();
  if (!response.ok) {
    if (
      request.op === "offer" &&
      ((response.status === 404 && raw === "Not found") ||
        (response.status === 405 && raw === "Method not allowed"))
    )
      throw new PeerUnsupported();
    const message = /^\{"error":"([^"\\]+)"\}$/.exec(raw)?.[1];
    if (response.status === 502 && message === "WebRTC connection lost")
      throw new StaleConnection();
    if (response.status === 502 && message === "WebRTC channel lost") throw new LinkLost();
    if ((response.status === 503 || response.status === 504) && message?.startsWith("Device "))
      throw new SignalingOffline(message);
    throw Error(
      message ?? (response.status === 401 ? "Sign in again." : "Peer negotiation failed"),
    );
  }
  const reply = parsePeerReply(JSON.parse(raw));
  if (reply.op === "unsupported" && request.op === "offer") throw new PeerUnsupported();
  if (reply.op === "lost") throw new StaleConnection();
  return reply;
}

function dial(ws: PeerTarget, host: string) {
  const isSurface = typeof ws !== "string" && "surfaceHost" in ws;
  async function connect(
    route: Route,
    signal: AbortSignal,
    checking: () => void,
  ): Promise<BrowserPath> {
    if (!isSurface && unsupported.has(host)) throw new PeerUnsupported();
    const id = peerId();
    let peer: MultiplexPeer | undefined;
    let connected = false;
    let closing = false;
    const stop = () => {
      const active = focused.get(host)?.ws;
      const workspace = isSurface
        ? ws
        : (active ??
          (typeof ws !== "string" || workspaces.get(ws) === host
            ? ws
            : ([...workspaces].find(([, device]) => device === host)?.[0] ?? ws)));
      void post(workspace, { op: "close", link: id }, undefined, true).catch(() => undefined);
    };
    try {
      const reply = await post(ws, { op: "offer", link: id, route }, signal);
      if (reply.op !== "description") throw Error("Invalid peer offer");
      let connection!: RTCPeerConnection;
      const browser: RtcFactory = (config) => {
        connection = new RTCPeerConnection(config);
        return connection as unknown as ReturnType<RtcFactory>;
      };
      peer = new MultiplexPeer(browser, route, reply.servers, () => {
        stop();
        if (connected && !closing && route === "direct") {
          setTimeout(() => focused.get(host)?.warm(), 500);
        }
      });
      const abort = () => peer?.close();
      signal.addEventListener("abort", abort, { once: true });
      try {
        signal.throwIfAborted();
        const sdp = await peer.describe(reply.sdp);
        checking();
        if ((await post(ws, { op: "accept", link: id, sdp }, signal)).op !== "ok")
          throw Error("Invalid peer answer");
        await peer.ready();
      } finally {
        signal.removeEventListener("abort", abort);
      }
      connected = true;
      const link = peer;
      return {
        id,
        connection,
        route,
        get available() {
          return link.available;
        },
        open: (label, ended, respond) => link.open(label, ended, respond),
        close() {
          closing = true;
          link.close();
        },
      };
    } catch (error) {
      if (peer) peer.close();
      else if (!(error instanceof PeerUnsupported)) stop();
      if (!isSurface && error instanceof PeerUnsupported) unsupported.add(host);
      throw error;
    }
  }
  return async (route: Route, signal: AbortSignal, checking: () => void) => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await connect(route, signal, checking);
      } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof SignalingOffline) || attempt >= 2) throw error;
        await waitForNetwork(signal, navigator.onLine ? 1000 : 6000);
      }
    }
  };
}

const pooledSurface = connectPooledSurface<BrowserPath>(
  (host) => pool.acquire(host, dial({ surfaceHost: host }, host)),
  async (path, _target, receive, disconnected, signal) => {
    const label = peerId();
    let closed = false;
    const channel = path.open(
      label,
      () => {
        if (!closed) disconnected();
      },
      receivePeerPacket(receive),
    );
    const close = () => {
      closed = true;
      channel.close();
    };
    try {
      await untilAborted(channel.ready(), signal);
      return {
        close,
        ref: { page: peerClientHeaders()[peerClientHeader], link: path.id, channel: label },
      };
    } catch (error) {
      close();
      throw error;
    }
  },
);
export const connectSurfacePeer: ConnectSurfacePeer = (target, receive, lost, signal) =>
  typeof RTCPeerConnection === "undefined"
    ? Promise.reject(new PeerUnsupported())
    : pooledSurface(target, receive, lost, signal);

export function focusPeer(ws: FileTarget, host: string) {
  if (typeof RTCPeerConnection === "undefined") return;
  let leave: (() => void) | undefined;
  const warm = () => {
    leave?.();
    leave = undefined;
    if (
      centerOnline &&
      devices.has(host) &&
      navigator.onLine &&
      document.visibilityState !== "hidden"
    )
      leave = pool.warm(host, dial(ws, host));
  };
  focused.set(host, { ws, warm });
  warm();
  window.addEventListener("online", warm);
  window.addEventListener("pageshow", warm);
  document.addEventListener("visibilitychange", warm);
  return () => {
    leave?.();
    if (focused.get(host)?.warm === warm) focused.delete(host);
    window.removeEventListener("online", warm);
    window.removeEventListener("pageshow", warm);
    document.removeEventListener("visibilitychange", warm);
  };
}

export function pooledTransfer(
  ws: FileTarget,
  hostId: string | undefined,
  id: string,
  signal: AbortSignal,
  changed: StatusCallback,
  legacy: () => ReturnType<typeof import("./peer-transfer").legacyPeerTransfer>,
) {
  const host =
    typeof ws === "string" ? (workspaces.get(ws) ?? hostId ?? "workspace:" + ws) : ws.device;
  const lease = pool.acquire(host, dial(ws, host));
  let previous: ReturnType<typeof legacy> | undefined;
  const client = channelClient(
    lease,
    async (link, channel, active, end) => {
      const q = { op: "bind", link: link.id, channel, transfer: id } as const;
      try {
        if ((await post(ws, q, active)).op !== "ok") throw Error("Invalid channel binding");
      } catch (error) {
        if (error instanceof StaleConnection) link.close();
        if (!(error instanceof SignalingOffline)) throw error;
        await waitForNetwork(active, navigator.onLine ? 1000 : 6000);
        throw new LinkLost();
      }
      active.throwIfAborted();
      let timer: number;
      const keep = () => {
        if (!active.aborted)
          timer = window.setTimeout(() => {
            void post(ws, { op: "keep", link: link.id, channel }, active).then(
              keep,
              (error: unknown) => {
                if (error instanceof SignalingOffline) keep();
                else if (error instanceof StaleConnection) link.close();
                else end();
              },
            );
          }, 6500);
      };
      keep();
      active.addEventListener("abort", () => window.clearTimeout(timer), { once: true });
    },
    signal,
    changed,
  );

  async function exchange<T>(
    pooled: () => Promise<T>,
    single: (value: ReturnType<typeof legacy>) => Promise<T>,
  ) {
    if (previous) return single(previous);
    try {
      return await pooled();
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof PeerUnsupported)) throw error;
      client.close();
      previous = legacy();
      return single(previous);
    }
  }
  return {
    close() {
      previous?.close();
      client.close();
    },
    path: () => pool.readyPath(host),
    legacy: () => previous,
    write: (offset: number, data: Uint8Array) =>
      exchange(
        async () => {
          const reply = await client.exchange(offset, data);
          if (reply.data.length || reply.tag) throw Error("Invalid upload receipt");
          return { offset: offset + data.length };
        },
        (single) => single.write(offset, data),
      ),
    read: (offset: number, bytes: number) =>
      exchange(
        async () => {
          const block = await client.exchange(offset);
          return { offset, data: block.data, sha256: block.tag };
        },
        (single) => single.read(offset, bytes),
      ),
  };
}
