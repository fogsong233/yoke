import type { PeerPool, PooledPath } from "../../../service/src/transport/pool";
import { SurfaceControl, type ControlViewer, type SurfaceControlView } from "./control";
import { detectLocalNode, openLoopback, type LocalNode, type LocalPayload } from "./local-node";
import type {
  SurfaceAction,
  SurfaceEvent,
  SurfaceHumanInput,
  SurfaceInfo,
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
type Frame = Extract<SurfaceEvent, { type: "frame" }>;
type SurfaceState = Extract<SurfaceEvent, { type: "state" }>;
type SurfaceQuery = Extract<SurfaceRequest, { type: "surface_list" | "surface_snapshot" }>;
type OpenWatch = {
  send(action: TransportAction): boolean;
  snapshot(receive: (frame: Frame) => void): boolean;
  close(): void;
};

export interface SurfaceWatch {
  takeOver(): void;
  handBack(): void;
  stop(): void;
  input(leaseId: string, input: SurfaceHumanInput): boolean;
  snapshot(): boolean;
  close(): void;
}

interface WatchOptions {
  surface: SurfaceInfo;
  workspaceId?: string;
  onControl: (state: SurfaceControlView) => void;
}

export interface SurfaceTransport {
  watch(target: SurfaceTarget, receive: Receive, options?: WatchOptions): SurfaceWatch;
}

export interface SurfaceCenter {
  connected(): boolean;
  disconnect(): void;
  send(request: SurfaceRequest): boolean;
  request(request: SurfaceQuery, reply: ReceivePacket): boolean;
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
  let watchSent = false;
  let replyEpoch = 0;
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

  function query(request: SurfaceQuery, reply: Receive) {
    const epoch = replyEpoch;
    const decode = surfaceReceiver(target, false, (packet, msgId, seq, time) => {
      if (
        (request.type === "surface_list"
          ? packet.type === "listed"
          : packet.type === "frame" && packet.meta.tier === "server") &&
        deduper.accept(packet.type, msgId, seq, time)
      )
        reply(packet);
    });
    try {
      return center.request(request, (packet) => {
        if (!closed && online && epoch === replyEpoch) decode(packet);
      });
    } catch {
      return false;
    }
  }

  function unwatch() {
    if (!watchSent) return true;
    if (!write({ type: "surface_unwatch", ...target })) return false;
    watchSent = false;
    return true;
  }

  function markOffline() {
    if (online === false) return;
    online = false;
    replyEpoch++;
    tier = undefined;
    decodeCenter = undefined;
    stopPeer();
    receive({ type: "disconnected" });
  }

  function disconnect() {
    markOffline();
    center.disconnect();
  }

  function advertise(next: SurfaceRouteTier) {
    tier = next;
    if (!write({ type: "surface_watch", ...target, tier: next })) {
      unwatch();
      disconnect();
      return;
    }
    if (online) watchSent = true;
    if (tier !== next) return;
    receive({ type: "route", tier: next });
    if (next === "server") write({ type: "surface_snapshot", ...target });
  }

  function connectionChanged(connected: boolean) {
    if (closed) return;
    if (!connected) {
      watchSent = false;
      markOffline();
      return;
    }
    if (online) return;
    if (online === false) deduper.resetEpoch();
    online = true;
    decodeCenter = surfaceReceiver(target, false, (packet, msgId, seq, timestamp) => {
      if (packet.type === "state") {
        if (deduper.accept(packet.type, msgId, seq, timestamp)) acceptState(packet);
        return;
      }
      if (
        tier &&
        packet.type !== "listed" &&
        (packet.type !== "frame" || (tier === "server" && packet.meta.tier === tier)) &&
        deduper.accept(packet.type, msgId, seq, timestamp)
      )
        receive(packet);
    });
    if (available) negotiate();
    else
      query({ type: "surface_list", hostId: target.hostId }, (packet) => {
        if (packet.type === "listed") acceptState({ ...packet, type: "state" });
      });
  }

  function acceptState(packet: SurfaceState) {
    const wasAvailable = available;
    available = packet.surface.available;
    if (available !== wasAvailable) replyEpoch++;
    if (!available && wasAvailable) {
      tier = undefined;
      stopPeer();
      deduper.resetEpoch();
      receive({ type: "disconnected" });
    }
    receive(packet);
    if (available && !wasAvailable && online && !closed) negotiate();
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
      replyEpoch++;
      deduper.switchMediaRoute();
      if (tier) {
        receive({ type: "disconnected" });
        if (!closed && online && !unwatch()) {
          disconnect();
          return;
        }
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
        (!tier && action.type !== "surface_lease_revoke" && action.type !== "surface_list") ||
        (action.type === "surface_snapshot" && tier !== "server")
      )
        return false;
      if (action.type === "surface_list")
        return query({ ...action, hostId: target.hostId }, receive);
      if (write(controlRequest(target, action))) return true;
      if (action.type === "surface_lease_revoke") {
        unwatch();
        disconnect();
      }
      return false;
    },
    snapshot(reply) {
      return (
        !closed &&
        !!online &&
        tier === "server" &&
        query({ type: "surface_snapshot", ...target }, (packet) => {
          if (packet.type === "frame") reply(packet);
        })
      );
    },
    close() {
      if (closed) return;
      closed = true;
      unsubscribe();
      tier = undefined;
      stopPeer();
      if (!unwatch()) center.disconnect();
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
    lost: (force?: boolean) => void;
    send?: SendLocal;
    disconnect?: () => void;
    release?: () => void;
    unsubscribe?: () => void;
    stopListening?: () => void;
  };
  let local: Attempt | undefined;

  function stopLocal(attempt: Attempt, force = false) {
    attempt.unsubscribe?.();
    attempt.stopListening?.();
    try {
      attempt.send?.(JSON.stringify({ type: "surface_unwatch", ...target }));
    } catch {
      force = true;
    } finally {
      attempt.release?.();
      if (force) attempt.disconnect?.();
    }
  }

  function startLocal(bridge: LocalNode["bridge"], loopback: LocalNode["loopback"]) {
    const attempt: Attempt = {
      lost(force) {
        if (local !== attempt) return;
        local = undefined;
        stopLocal(attempt, force);
        if (bridge && loopback) deduper.resetEpoch();
        else deduper.switchMediaRoute();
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
        attempt.disconnect = () => bridge.disconnect?.();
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
        attempt.lost(action.type === "surface_lease_revoke");
        return false;
      }
    },
    snapshot(reply) {
      return remote?.snapshot(reply) ?? false;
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

type Viewer = ControlViewer & { receive: Receive };

function orientation({ width, height }: { width: number; height: number }) {
  return Math.sign(width - height);
}

function shareWatch(
  options: Options,
  target: SurfaceTarget,
  initial: SurfaceInfo | undefined,
  waitingForState: boolean,
  retired: (waitingForState: boolean) => void,
) {
  const viewers = new Set<Viewer>();
  const latest = new Map<SurfaceEvent["type"], SurfaceEvent>();
  const orientations = new Set(initial ? [orientation(initial)] : []);
  const layout = (surface: SurfaceInfo) => `${surface.width}x${surface.height}`;
  const seenLayouts = new Set(initial ? [layout(initial)] : []);
  let watch: OpenWatch | undefined;
  let geometry = initial;
  let geometryEpoch: number | undefined;
  let revision = 0;
  let requiresProof = false;
  let candidate: Frame | undefined;
  const control = new SurfaceControl(
    waitingForState,
    (action) => watch?.send(action) ?? false,
    () => {
      for (const viewer of viewers) viewer.update(control.view(viewer));
    },
  );
  if (initial) control.stateChanged(initial);

  function emit(event: SurfaceEvent) {
    latest.set(event.type, event);
    for (const viewer of viewers) viewer.receive(event);
  }

  function invalidateFrame() {
    latest.delete("frame");
    latest.delete("overlay");
    emit({ type: "frame-invalidated" });
  }

  function showFrame(frame: Frame, confirmed = false) {
    candidate = undefined;
    latest.delete("frame-invalidated");
    const coordinatesReady =
      confirmed ||
      (geometryEpoch === undefined ? !requiresProof : frame.geometryEpoch === geometryEpoch);
    const previous = latest.get("frame");
    if (!coordinatesReady && previous?.type === "frame" && previous.coordinatesReady !== false)
      return;
    emit(coordinatesReady ? frame : { ...frame, coordinatesReady: false });
  }

  function stateChanged(surface: SurfaceInfo, epoch?: number) {
    const wasAvailable = geometry?.available;
    const geometryChanged =
      geometry !== undefined &&
      (geometry.width !== surface.width || geometry.height !== surface.height);
    const epochChanged = epoch !== undefined && epoch !== geometryEpoch;
    const displayed = latest.get("frame");
    geometry = surface;
    if (epochChanged || geometryChanged) geometryEpoch = epoch;
    if (geometryChanged) requiresProof = seenLayouts.has(layout(surface));
    seenLayouts.add(layout(surface));
    orientations.add(orientation(surface));
    if (
      geometryChanged ||
      epochChanged ||
      (wasAvailable !== undefined && wasAvailable !== surface.available) ||
      (displayed?.type === "frame" && !surfaceFrameFits(displayed.meta, surface))
    ) {
      revision++;
      invalidateFrame();
    }
    emit({ type: "state", surface, ...(epoch === undefined ? {} : { geometryEpoch: epoch }) });
    if (!surface.available || geometryChanged || epochChanged) {
      const buffered = candidate;
      candidate = undefined;
      if (surface.available && buffered) {
        if (buffered.geometryEpoch === geometryEpoch && surfaceFrameFits(buffered.meta, surface))
          showFrame(buffered);
        else if (
          buffered.geometryEpoch !== undefined &&
          (geometryEpoch === undefined || buffered.geometryEpoch > geometryEpoch)
        )
          candidate = buffered;
      }
    }
  }

  function publish(event: SurfaceEvent) {
    switch (event.type) {
      case "listed":
        if (control.confirmState(event.surface)) stateChanged(event.surface, event.geometryEpoch);
        return;
      case "state":
        if (
          event.geometryEpoch !== undefined &&
          geometryEpoch !== undefined &&
          event.geometryEpoch < geometryEpoch
        )
          return;
        control.stateChanged(event.surface);
        stateChanged(event.surface, event.geometryEpoch);
        return;
      case "frame":
        if (geometry?.available === false) return;
        if (
          candidate?.geometryEpoch !== undefined &&
          (event.geometryEpoch === undefined || event.geometryEpoch < candidate.geometryEpoch)
        )
          return;
        if (event.geometryEpoch !== undefined && event.geometryEpoch !== geometryEpoch) {
          if (geometryEpoch === undefined || event.geometryEpoch > geometryEpoch) {
            candidate = event;
            invalidateFrame();
          }
          return;
        }
        if (geometry && !surfaceFrameFits(event.meta, geometry)) {
          // A previously used orientation cannot distinguish an early frame from a delayed one.
          candidate = orientations.has(orientation(event.meta)) ? undefined : event;
          invalidateFrame();
        } else showFrame(event);
        return;
      case "disconnected":
        revision++;
        geometryEpoch = undefined;
        candidate = undefined;
        latest.clear();
        control.reset();
        break;
      case "route":
      case "connected":
        latest.delete("disconnected");
        queueMicrotask(() => control.requestState());
        break;
    }
    emit(event);
  }

  function start() {
    try {
      const opened = openSurfaceWatch(options, target, publish);
      if (viewers.size) watch = opened;
      else opened.close();
    } catch {
      publish({ type: "disconnected" });
    }
  }

  return (viewer: Viewer): SurfaceWatch => {
    viewers.add(viewer);
    if (viewers.size === 1) start();
    else {
      const state = latest.get("state");
      if (state) viewer.receive(state);
      for (const event of latest.values()) if (event.type !== "state") viewer.receive(event);
    }
    viewer.update(control.view(viewer));
    return {
      takeOver() {
        if (viewers.has(viewer) && latest.has("route")) control.takeOver(viewer);
      },
      handBack() {
        if (viewers.has(viewer)) control.handBack(viewer);
      },
      stop() {
        if (viewers.has(viewer) && (latest.has("route") || latest.has("connected"))) control.stop();
      },
      input(leaseId, input) {
        return viewers.has(viewer) && control.input(viewer, leaseId, input);
      },
      snapshot() {
        if (!viewers.has(viewer) || !watch) return false;
        const expected = revision;
        return watch.snapshot((frame) => {
          if (
            expected !== revision ||
            geometry?.available === false ||
            (geometry && !surfaceFrameFits(frame.meta, geometry)) ||
            (frame.geometryEpoch !== undefined && frame.geometryEpoch !== geometryEpoch)
          )
            return;
          showFrame(frame, true);
        });
      },
      close() {
        if (!viewers.delete(viewer)) return;
        const restart = control.leave(viewer);
        if (!viewers.size) {
          retired(control.reset());
          const previous = watch;
          watch = undefined;
          previous?.close();
        } else if (restart) {
          const previous = watch;
          watch = undefined;
          previous?.close();
          publish({ type: "disconnected" });
          start();
        }
      },
    };
  };
}

export function createSurfaceTransport(options: Options): SurfaceTransport {
  let registry = centerWatches.get(options.center);
  if (!registry) {
    registry = { surfaces: new Map(), awaitState: new Set() };
    centerWatches.set(options.center, registry);
  }
  const { surfaces, awaitState } = registry;
  return {
    watch(target, receive, viewer) {
      const key = JSON.stringify([target.hostId, target.surfaceId]);
      let add = surfaces.get(key);
      if (!add) {
        add = shareWatch(options, target, viewer?.surface, awaitState.delete(key), (waiting) => {
          surfaces.delete(key);
          if (waiting) awaitState.add(key);
        });
        surfaces.set(key, add);
      }
      return add({
        receive,
        workspaceId: viewer?.workspaceId,
        update: viewer?.onControl ?? (() => {}),
      });
    },
  };
}

const centerWatches = new WeakMap<
  SurfaceCenter,
  {
    surfaces: Map<string, ReturnType<typeof shareWatch>>;
    awaitState: Set<string>;
  }
>();
