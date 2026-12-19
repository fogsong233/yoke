import type { PeerPool, PooledPath } from "../../../service/src/transport/pool";
import { detectLocalNode, openLoopback, type LocalNode, type LocalPayload } from "./local-node";
import type {
  SurfaceAction,
  SurfaceEvent,
  SurfaceRequest,
  SurfaceRouteTier,
  SurfaceTarget,
} from "./types";
import { surfaceDeduper, surfaceFrameFits, surfaceReceiver } from "./wire";

export { detectLocalNode, type LocalNode, type LocalNodeBridge } from "./local-node";

type Receive = (event: SurfaceEvent) => void;
type ReceivePacket = (packet: unknown) => void;
type SendLocal = (payload: LocalPayload) => void;
type TransportAction = SurfaceAction | { type: "surface_list" };
type OpenWatch = { send(action: TransportAction): boolean; close(): void };

export interface SurfaceWatch {
  send(action: SurfaceAction): boolean;
  close(options?: { cancelPendingTakeover?: boolean }): void;
}

export interface SurfaceTransport {
  watch(target: SurfaceTarget, receive: Receive): SurfaceWatch;
}

export interface SurfaceCenter {
  connected(): boolean;
  send(request: SurfaceRequest): boolean;
  subscribe(receive: ReceivePacket, connectionChanged: (online: boolean) => void): () => void;
}

type SurfacePeer = { route: Exclude<SurfaceRouteTier, "server">; close(): void };

export type ConnectSurfacePeer = (
  target: SurfaceTarget,
  receive: ReceivePacket,
  disconnected: () => void,
  signal: AbortSignal,
) => Promise<SurfacePeer>;

export function connectPooledSurface<Path extends PooledPath>(
  acquire: (hostId: string) => ReturnType<PeerPool<string, Path>["acquire"]>,
  attach: (
    path: Path,
    target: SurfaceTarget,
    receive: ReceivePacket,
    disconnected: () => void,
    signal: AbortSignal,
  ) => Promise<() => void>,
): ConnectSurfacePeer {
  return async (target, receive, disconnected, signal) => {
    const lease = acquire(target.hostId);
    let detach: (() => void) | undefined;
    const release = () => lease.close();
    const close = () => {
      signal.removeEventListener("abort", release);
      detach?.();
      release();
    };
    signal.addEventListener("abort", release, { once: true });
    try {
      const path = await lease.ready(undefined, signal);
      detach = await attach(path, target, receive, disconnected, signal);
      signal.throwIfAborted();
      return { route: path.route, close };
    } catch (error) {
      close();
      throw error;
    }
  };
}

interface Options {
  center: SurfaceCenter;
  connectPeer?: ConnectSurfacePeer;
  localNode?: LocalNode | null;
}

function controlRequest(target: SurfaceTarget, action: TransportAction): SurfaceRequest {
  return action.type === "surface_list"
    ? { ...action, hostId: target.hostId }
    : { ...action, ...target };
}

function watchRemote(
  { center, connectPeer }: Options,
  target: SurfaceTarget,
  receive: Receive,
  deduper: ReturnType<typeof surfaceDeduper>,
): OpenWatch {
  type Attempt = { controller: AbortController; connection?: SurfacePeer };
  let closed = false;
  let online: boolean | undefined;
  let available = true;
  let tier: SurfaceRouteTier | undefined;
  let peer: Attempt | undefined;
  let decodeCenter: ReceivePacket | undefined;

  function stopPeer() {
    const attempt = peer;
    peer = undefined;
    attempt?.controller.abort();
    attempt?.connection?.close();
  }

  function write(request: SurfaceRequest) {
    try {
      return center.send(request);
    } catch {
      return false;
    }
  }

  function advertise(next: SurfaceRouteTier) {
    tier = next;
    if (!write({ type: "surface_watch", ...target, tier: next })) {
      connectionChanged(false);
      return;
    }
    if (tier !== next) return;
    receive({ type: "route", tier: next });
    if (next === "server") write({ type: "surface_snapshot", ...target });
  }

  function connectionChanged(connected: boolean) {
    if (closed || connected === online) return;
    const reconnecting = online === false;
    online = connected;
    if (!connected) {
      tier = undefined;
      stopPeer();
      decodeCenter = undefined;
      receive({ type: "disconnected" });
      return;
    }
    if (reconnecting) deduper.resetSequences();
    available = true;
    decodeCenter = surfaceReceiver(target, false, (packet, msgId, seq, timestamp) => {
      if (packet.type === "state") {
        if (!deduper.accept(packet.type, msgId, seq, timestamp)) return;
        const wasAvailable = available;
        available = packet.surface.available;
        if (!available && wasAvailable) {
          tier = undefined;
          stopPeer();
          deduper.resetSequences();
          receive({ type: "disconnected" });
        }
        receive(packet);
        if (available && !wasAvailable && online && !closed) negotiate();
        return;
      }
      if (
        tier &&
        (packet.type !== "frame" || (tier === "server" && packet.meta.tier === tier)) &&
        deduper.accept(packet.type, msgId, seq, timestamp)
      )
        receive(packet);
    });
    negotiate();
  }

  function negotiate() {
    if (!connectPeer) {
      advertise("server");
      return;
    }
    receive({ type: "connected" });
    const attempt: Attempt = { controller: new AbortController() };
    peer = attempt;
    const decodePeer = surfaceReceiver(target, true, (packet, msgId, seq, timestamp) => {
      if (
        peer === attempt &&
        tier &&
        tier !== "server" &&
        packet.type !== "state" &&
        packet.type !== "listed" &&
        (packet.type !== "frame" || packet.meta.tier !== "server") &&
        deduper.accept(packet.type, msgId, seq, timestamp)
      )
        receive(packet);
    });
    const lost = () => {
      if (peer !== attempt) return;
      stopPeer();
      deduper.resetSequences();
      if (tier) {
        receive({ type: "disconnected" });
        if (!closed && online) write({ type: "surface_unwatch", ...target });
        tier = undefined;
      }
      if (!closed && online) advertise("server");
    };
    const { signal } = attempt.controller;
    void Promise.resolve()
      .then(() => {
        signal.throwIfAborted();
        return connectPeer(target, decodePeer, lost, signal);
      })
      .then((connection) => {
        if (peer !== attempt) {
          connection.close();
          return;
        }
        attempt.connection = connection;
        advertise(connection.route);
      })
      .catch(lost);
  }

  const unsubscribe = center.subscribe((packet) => {
    if (!closed && online) decodeCenter?.(packet);
  }, connectionChanged);
  connectionChanged(center.connected());
  return {
    send(action) {
      if (
        closed ||
        !online ||
        (!tier && action.type !== "surface_lease_revoke") ||
        (action.type === "surface_snapshot" && tier !== "server")
      )
        return false;
      if (write(controlRequest(target, action))) return true;
      connectionChanged(false);
      return false;
    },
    close() {
      if (closed) return;
      closed = true;
      unsubscribe();
      if (tier) write({ type: "surface_unwatch", ...target });
      tier = undefined;
      stopPeer();
    },
  };
}

function openSurfaceWatch(options: Options, target: SurfaceTarget, receive: Receive): OpenWatch {
  const deduper = surfaceDeduper();
  const node = options.localNode === undefined ? detectLocalNode() : options.localNode;
  if (!node || node.hostId !== target.hostId) return watchRemote(options, target, receive, deduper);

  let closed = false;
  let remote: OpenWatch | undefined;
  type Attempt = {
    lost: () => void;
    send?: SendLocal;
    release?: () => void;
    unsubscribe?: () => void;
    stopListening?: () => void;
  };
  let local: Attempt | undefined;

  function stopLocal(attempt: Attempt) {
    attempt.unsubscribe?.();
    attempt.stopListening?.();
    try {
      attempt.send?.(JSON.stringify({ type: "surface_unwatch", ...target }));
    } catch {
      return;
    } finally {
      attempt.release?.();
    }
  }

  function startLocal(bridge: LocalNode["bridge"], loopback: LocalNode["loopback"]) {
    const attempt: Attempt = {
      lost() {
        if (local !== attempt) return;
        local = undefined;
        stopLocal(attempt);
        deduper.resetSequences();
        receive({ type: "disconnected" });
        if (closed) return;
        if (bridge && loopback) startLocal(undefined, loopback);
        else remote = watchRemote(options, target, receive, deduper);
      },
    };
    local = attempt;
    const decode = surfaceReceiver(target, true, (packet, msgId, seq, timestamp) => {
      if (
        local === attempt &&
        attempt.send &&
        (packet.type !== "frame" || packet.meta.tier !== "server") &&
        deduper.accept(packet.type, msgId, seq, timestamp)
      )
        receive(packet);
    });
    const ready = (send: SendLocal) => {
      if (local !== attempt) return;
      attempt.send = send;
      try {
        send(JSON.stringify({ type: "surface_watch", ...target, tier: "direct" }));
        if (local === attempt) receive({ type: "route", tier: "direct" });
      } catch {
        attempt.lost();
      }
    };
    try {
      if (bridge) {
        attempt.unsubscribe = bridge.onMessage(decode);
        attempt.stopListening = bridge.onDisconnect?.(attempt.lost);
        if (local !== attempt) attempt.stopListening?.();
        ready((payload) => bridge.postMessage(payload));
      } else if (loopback) {
        attempt.release = openLoopback(loopback, decode, attempt.lost, ready);
      }
    } catch {
      attempt.lost();
    }
  }

  startLocal(node.bridge, node.loopback);
  return {
    send(action) {
      if (closed) return false;
      if (remote) return remote.send(action);
      const attempt = local;
      if (!attempt?.send || action.type === "surface_snapshot") return false;
      try {
        attempt.send(JSON.stringify(controlRequest(target, action)));
        return local === attempt;
      } catch {
        attempt.lost();
        return false;
      }
    },
    close() {
      if (closed) return;
      closed = true;
      const attempt = local;
      local = undefined;
      if (attempt) stopLocal(attempt);
      remote?.close();
    },
  };
}

interface Viewers {
  watch?: OpenWatch;
  pendingTakeover?: Receive;
  requestedState?: boolean;
  listeners: Set<Receive>;
  latest: Map<SurfaceEvent["type"], SurfaceEvent>;
}

export function createSurfaceTransport(options: Options): SurfaceTransport {
  const surfaces = new Map<string, Viewers>();
  const awaitState = new Set<string>();
  return {
    watch(target, receive) {
      const key = JSON.stringify([target.hostId, target.surfaceId]);
      const listener: Receive = (packet) => receive(packet);
      const current = surfaces.get(key);
      const viewers: Viewers = current ?? { listeners: new Set(), latest: new Map() };
      function publish(event: SurfaceEvent) {
        if (event.type === "listed") {
          if (viewers.requestedState && awaitState.delete(key)) {
            viewers.requestedState = false;
            publish({ type: "state", surface: event.surface });
            publish({ type: "control-sync", waiting: false });
          }
          return;
        }
        if (event.type === "disconnected") {
          if (viewers.pendingTakeover) awaitState.add(key);
          viewers.pendingTakeover = undefined;
          viewers.requestedState = false;
          viewers.latest.clear();
        }
        if (event.type === "route" || event.type === "connected")
          viewers.latest.delete("disconnected");
        if (event.type === "route" && awaitState.has(key)) {
          publish({ type: "control-sync", waiting: true });
          queueMicrotask(() => {
            if (surfaces.get(key) !== viewers || !awaitState.has(key) || viewers.requestedState)
              return;
            viewers.requestedState = true;
            if (!viewers.watch?.send({ type: "surface_list" })) viewers.requestedState = false;
          });
        }
        if (event.type === "state") {
          const { surface } = event;
          if (surface.lease?.holder === "human") viewers.pendingTakeover = undefined;
          const frame = viewers.latest.get("frame");
          const previous = viewers.latest.get("state");
          if (
            !surface.available ||
            (frame?.type === "frame" && !surfaceFrameFits(frame.meta, surface))
          )
            viewers.latest.delete("frame");
          if (
            !surface.available ||
            (previous?.type === "state" &&
              (previous.surface.width !== surface.width ||
                previous.surface.height !== surface.height))
          )
            viewers.latest.delete("overlay");
        }
        viewers.latest.set(event.type, event);
        for (const view of viewers.listeners) view(event);
      }
      function start() {
        try {
          viewers.watch = openSurfaceWatch(options, target, publish);
        } catch {
          publish({ type: "disconnected" });
        }
      }
      viewers.listeners.add(listener);
      if (current) {
        for (const event of viewers.latest.values()) listener(event);
      } else {
        surfaces.set(key, viewers);
        start();
      }
      return {
        send(action) {
          if (!viewers.listeners.has(listener)) return false;
          const takeover = action.type === "surface_lease_grant" && action.holder === "human";
          if (takeover) {
            if (awaitState.has(key)) return false;
            viewers.pendingTakeover = listener;
          }
          const sent = viewers.watch?.send(action) ?? false;
          if (!sent && viewers.pendingTakeover === listener) viewers.pendingTakeover = undefined;
          return sent;
        },
        close({ cancelPendingTakeover } = {}) {
          if (!viewers.listeners.delete(listener)) return;
          const cancel = cancelPendingTakeover || viewers.pendingTakeover === listener;
          if (cancel) {
            viewers.pendingTakeover = undefined;
            awaitState.add(key);
          }
          if (viewers.listeners.size) {
            if (cancel) {
              const previous = viewers.watch;
              viewers.watch = undefined;
              previous?.close();
              publish({ type: "disconnected" });
              if (viewers.listeners.size) start();
            }
            return;
          }
          if (surfaces.get(key) === viewers) surfaces.delete(key);
          viewers.latest.clear();
          viewers.watch?.close();
        },
      };
    },
  };
}
