import { MediaRecovery } from "yoke-wire/kernel/machines";
import type { SurfaceInputReceipt, SurfaceWatchFailureCode } from "yoke-wire/protocol/surface";
import * as K from "yoke-wire/kernel/bindings";
import { peerId } from "yoke-wire/transport/pooled-client";
import { PeerFailure, type Route } from "yoke-wire/transport/route";
import type { PeerPool, PooledPath } from "yoke-wire/transport/pool";
import { monitorVideo, type ObserveVideo } from "../transport/desktop-video";
import {
  RetiredSurfaceLeases,
  SurfaceControl,
  type ControlViewer,
  type SurfaceControlView,
} from "./control";
import { detectLocalNode, openLoopback, type LocalNode, type LocalPayload } from "./local-node";
import type {
  SurfaceAction,
  SurfaceEvent,
  SurfaceHumanInput,
  SurfaceInfo,
  SurfacePeerRef,
  SurfaceRequest,
  SurfaceRouteTier,
  SurfaceTarget,
} from "./types";
import {
  surfaceDeduper,
  surfaceFrameFits,
  surfaceReceiver,
  type ReceiveSurfacePacket,
} from "./wire";

export { detectLocalNode, type LocalNode, type LocalNodeBridge } from "./local-node";

type Receive = (event: SurfaceEvent) => void;
type ReceivePacket = (packet: unknown) => void;
type SendLocal = (payload: LocalPayload) => void;
type TransportAction = SurfaceAction | { type: "surface_list" };
type Frame = Extract<SurfaceEvent, { type: "frame" }>;
type SurfaceState = Extract<SurfaceEvent, { type: "state" }>;
type WatchEvent =
  SurfaceInputReceipt | Exclude<SurfaceEvent, Frame> | { type: "state-query-invalidated" };
type ReceiveWatch = (event: WatchEvent) => void;
type FrameHistory = {
  hasSeen: () => boolean;
  remember: (trusted: boolean) => boolean;
  rememberDiscarded: () => void;
};
type WatchEvents = {
  receive: ReceiveWatch;
  snapshotState(): Pick<SurfaceInfo, "projection" | "stream"> & {
    kind?: SurfaceInfo["kind"];
    revision: number;
  };
  acceptsState: (state: SurfaceState) => boolean;
  receiveFrame: (frame: Frame, history: FrameHistory, snapshotRevision?: number) => void;
};
type SurfaceQuery = Extract<SurfaceRequest, { type: "surface_list" | "surface_snapshot" }>;
type VideoFrameStatus = "compatible" | "mismatch";
type SurfaceDedupers = {
  nativeControl: ReturnType<typeof surfaceDeduper>;
  media: ReturnType<typeof surfaceDeduper>;
};
type OpenWatch = {
  send(action: TransportAction): boolean;
  videoFrame?(stream: MediaStream, status: VideoFrameStatus | "pending"): void;
  snapshot(revision: number): boolean;
  retryProjection(): void;
  close(): void;
};

export interface SurfaceWatch {
  takeOver(): void;
  handBack(): void;
  stop(): void;
  input(leaseId: string, input: SurfaceHumanInput, geometryEpoch?: number): boolean;
  videoFrame?(stream: MediaStream, status: VideoFrameStatus): void;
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

export type SurfacePeer = {
  route: Exclude<SurfaceRouteTier, "server">;
  ref?: SurfacePeerRef;
  media?: MediaStream;
  observeVideo?: ObserveVideo;
  onMedia?: (listener: (stream: MediaStream | null) => void) => (() => void) | void;
  sendInput?: (packet: Extract<SurfaceRequest, { type: "surface_human_input" }>) => boolean;
  close(): void;
};

export type ConnectSurfacePeer = (
  target: SurfaceTarget,
  receive: ReceivePacket,
  disconnected: () => void,
  signal: AbortSignal,
  options?: {
    stream?: "av" | "video";
    kind?: SurfaceInfo["kind"];
    route?: "relay";
    selected?: (route: Route) => void;
  },
) => Promise<SurfacePeer>;

export function connectPooledSurface<Path extends PooledPath>(
  acquire: (hostId: string) => ReturnType<PeerPool<string, Path>["acquire"]>,
  attach: (
    path: Path,
    target: SurfaceTarget,
    receive: ReceivePacket,
    disconnected: () => void,
    signal: AbortSignal,
  ) => Promise<
    (() => void) | { close(): void; ref: SurfacePeerRef; sendInput?: SurfacePeer["sendInput"] }
  >,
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
      const stream = await attach(path, target, receive, disconnected, signal);
      detach = typeof stream === "function" ? stream : () => stream.close();
      signal.throwIfAborted();
      return {
        route: path.route,
        close,
        ...(typeof stream === "function" ? {} : { ref: stream.ref, sendInput: stream.sendInput }),
      };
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

type RouteOptions = Options & { connection: ReturnType<typeof observeCenter> };

function targetKey({ hostId, surfaceId }: SurfaceTarget) {
  return JSON.stringify([hostId, surfaceId]);
}

function observeCenter(center: SurfaceCenter) {
  const listeners = new Set<{
    receive: ReceivePacket;
    connectionChanged(online: boolean): void;
  }>();
  const controls = new Map<
    string,
    { deduper: ReturnType<typeof surfaceDeduper>; retiredLeases: RetiredSurfaceLeases }
  >();
  let online: boolean | undefined;
  let subscribed = false;

  function connectionChanged(connected: boolean) {
    if (online === connected) return;
    if (online === false) for (const { deduper } of controls.values()) deduper.resetEpoch();
    online = connected;
    for (const listener of [...listeners]) {
      if (online !== connected) return;
      listener.connectionChanged(connected);
    }
  }

  return {
    control(target: SurfaceTarget) {
      const key = targetKey(target);
      let control = controls.get(key);
      if (!control) {
        control = { deduper: surfaceDeduper(), retiredLeases: new RetiredSurfaceLeases() };
        controls.set(key, control);
      }
      return control;
    },
    subscribe(receive: ReceivePacket, changed: (online: boolean) => void) {
      // The connection epoch remains observable after the last viewport closes.
      if (!subscribed) {
        center.subscribe((packet) => {
          for (const listener of [...listeners]) listener.receive(packet);
        }, connectionChanged);
        subscribed = true;
      }
      connectionChanged(center.connected());
      const listener = { receive, connectionChanged: changed };
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

function controlRequest(target: SurfaceTarget, action: TransportAction): SurfaceRequest {
  return action.type === "surface_list"
    ? { ...action, hostId: target.hostId }
    : { ...action, ...target };
}

function receiveMedia(
  events: WatchEvents,
  media: ReturnType<typeof surfaceDeduper>,
  snapshotRevision?: number,
): ReceiveSurfacePacket {
  return (packet, msgId, seq, time) => {
    if (packet.type === "frame")
      events.receiveFrame(
        packet,
        {
          hasSeen: () => media.hasSeenFrame(packet, msgId),
          remember: (trusted) => media.acceptFrame(packet, msgId, trusted),
          rememberDiscarded: () => media.rememberDiscardedFrame(packet, msgId),
        },
        snapshotRevision,
      );
    else if (packet.type === "overlay" && media.accept(packet.type, msgId, seq, time))
      events.receive(packet);
  };
}

function mediaEvent(stream: MediaStream | null): Extract<SurfaceEvent, { type: "media" }> {
  const tracks = stream?.getTracks?.() ?? [];
  const hasVideo = tracks.some(
    (track) => track.kind === "video" && track.readyState !== "ended" && !track.muted,
  );
  const hasAudio = tracks.some((track) => track.kind === "audio" && track.readyState !== "ended");
  return { type: "media", stream: hasVideo || hasAudio ? stream : null, hasVideo, hasAudio };
}

function watchRemote(
  { center, connectPeer, connection }: RouteOptions,
  target: SurfaceTarget,
  events: WatchEvents,
  { nativeControl, media }: SurfaceDedupers,
  initialStream?: "av" | "video",
): OpenWatch {
  type Attempt = {
    controller: AbortController;
    connection?: SurfacePeer;
    selected?: Route;
    monitor?: ReturnType<typeof monitorVideo>;
    video?: MediaStream;
    offMedia?: () => void;
    lost(failure?: SurfaceWatchFailureCode): void;
  };
  const { receive, acceptsState } = events;
  const { deduper: control } = connection.control(target);
  const deliverMedia = receiveMedia(events, media);
  let closed = false;
  let online: boolean | undefined;
  let available = true;
  let tier: SurfaceRouteTier | undefined;
  let watchId: string | undefined;
  let replyEpoch = 0;
  let peer: Attempt | undefined;
  let decodeCenter: ReceivePacket | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  const recovery = new MediaRecovery();

  function forWatch(surface: SurfaceInfo) {
    // This transport is already watching a specific target. A standby browser can
    // be opened by that watch, while the device list continues to hide its screen.
    return surface.standby ? { ...surface, available: true } : surface;
  }

  function stopPeer() {
    clearTimeout(retryTimer);
    const attempt = peer;
    peer = undefined;
    attempt?.monitor?.stop();
    attempt?.offMedia?.();
    if (attempt?.connection?.media || attempt?.connection?.onMedia)
      receive({ type: "media", stream: null, hasVideo: false, hasAudio: false });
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

  function invalidateReplies() {
    replyEpoch++;
    receive({ type: "state-query-invalidated" });
  }

  function query(request: SurfaceQuery, reply: ReceiveSurfacePacket) {
    const epoch = replyEpoch;
    const decode = surfaceReceiver(target, false, reply);
    try {
      return center.request(request, (packet) => {
        if (!closed && online && epoch === replyEpoch) decode(packet);
      });
    } catch {
      return false;
    }
  }

  function queryState(reply: (packet: Extract<SurfaceEvent, { type: "listed" }>) => void) {
    const standby = events.snapshotState().kind === "browser";
    return query(
      {
        type: "surface_list",
        hostId: target.hostId,
        ...(standby && { includeStandby: true as const }),
      },
      (packet, msgId, seq, time) => {
        if (packet.type === "listed" && control.accept(packet.type, msgId, seq, time))
          reply({ ...packet, surface: forWatch(packet.surface) });
      },
    );
  }

  function unwatch() {
    if (!watchId) return true;
    watchId = undefined;
    return write({ type: "surface_unwatch", ...target });
  }

  function markOffline() {
    if (online === false) return;
    online = false;
    watchId = undefined;
    recovery.step(K.VIDEO_CLOSE);
    invalidateReplies();
    tier = undefined;
    decodeCenter = undefined;
    stopPeer();
    receive({ type: "disconnected" });
  }

  function disconnect() {
    markOffline();
    center.disconnect();
  }

  function sendWatch(next: SurfaceRouteTier) {
    const ref = peer?.connection?.ref;
    const requestId = peerId();
    watchId = requestId;
    if (
      !write({ type: "surface_watch", ...target, requestId, tier: next, ...(ref && { peer: ref }) })
    ) {
      unwatch();
      disconnect();
      return false;
    }
    return tier === next && watchId === requestId;
  }

  function advertise(next: SurfaceRouteTier) {
    tier = next;
    if (!sendWatch(next)) return;
    receive({ type: "route", tier: next });
    if (next === "server") {
      const { projection, revision } = events.snapshotState();
      if (projection === undefined) write({ type: "surface_snapshot", ...target });
      else if (projection === "active") snapshot(revision);
    }
  }

  function snapshot(revision: number) {
    const deliverSnapshot = receiveMedia(events, media, revision);
    return (
      !closed &&
      !!online &&
      tier === "server" &&
      query({ type: "surface_snapshot", ...target }, (packet, msgId, seq, time) => {
        if (tier === "server" && packet.type === "frame" && packet.meta.tier === "server")
          deliverSnapshot(packet, msgId, seq, time);
      })
    );
  }

  function connectionChanged(connected: boolean) {
    if (closed) return;
    if (!connected) {
      markOffline();
      return;
    }
    if (online) return;
    if (online === false) {
      media.resetEpoch();
      nativeControl.resetEpoch();
    }
    online = true;
    decodeCenter = surfaceReceiver(target, false, (packet, msgId, seq, timestamp) => {
      if (packet.type === "surface_input_receipt") return receive(packet);
      if (packet.type === "watch-error") {
        // A snapshot watch can coexist with a new peer that is still dialing.
        if (packet.requestId !== watchId || (tier === "server" && packet.code === "media")) return;
        if (peer) peer.lost(packet.code);
        else if (packet.code !== "media") {
          clearTimeout(retryTimer);
          recovery.step(K.VIDEO_DENIED);
          invalidateReplies();
          tier = undefined;
          if (!unwatch()) disconnect();
          else receive({ type: "disconnected" });
          receive({ type: "error", operation: "surface_watch", code: packet.code });
        }
        return;
      }
      if (packet.type === "error") {
        if (tier && (tier === "server" || packet.operation !== "surface_snapshot")) receive(packet);
        return;
      }
      if (packet.type === "state") {
        if (
          acceptsState(packet) &&
          !nativeControl.hasSeen(packet.type, msgId, seq, timestamp) &&
          control.accept(packet.type, msgId, seq, timestamp)
        )
          acceptState(packet);
        return;
      }
      if (
        tier &&
        packet.type !== "listed" &&
        (packet.type !== "frame" || (tier === "server" && packet.meta.tier === tier))
      )
        deliverMedia(packet, msgId, seq, timestamp);
    });
    if (available) negotiate();
    else
      queryState(({ surface, geometryEpoch }) =>
        acceptState({ type: "state", surface, geometryEpoch }),
      );
  }

  function acceptState(packet: SurfaceState) {
    const wasAvailable = available;
    const surface = forWatch(packet.surface);
    available = surface.available;
    if (available !== wasAvailable) invalidateReplies();
    if (!available && wasAvailable) {
      recovery.step(K.VIDEO_CLOSE);
      watchId = undefined;
      tier = undefined;
      stopPeer();
      media.resetEpoch();
      receive({ type: "disconnected" });
    }
    receive({ ...packet, surface });
    if (available && !wasAvailable && online && !closed) negotiate();
  }

  function negotiate(route?: "relay") {
    if (closed || !available || !online) return;
    if (!connectPeer) {
      advertise("server");
      return;
    }
    if (!tier && !route) {
      recovery.step(K.VIDEO_OPEN);
      receive({ type: "connected" });
    }
    const { kind, stream = initialStream } = events.snapshotState();
    const desktop = kind === "desktop" && stream === "video";
    const attempt: Attempt = { controller: new AbortController(), lost: (reason) => lost(reason) };
    peer = attempt;
    const decodePeer = surfaceReceiver(target, true, (packet, msgId, seq, timestamp) => {
      if (
        peer === attempt &&
        tier &&
        tier !== "server" &&
        packet.type !== "state" &&
        packet.type !== "listed" &&
        (packet.type !== "frame" || packet.meta.tier !== "server")
      )
        deliverMedia(packet, msgId, seq, timestamp);
    });
    const lost = (failure: SurfaceWatchFailureCode | "mismatch" = "media") => {
      if (peer !== attempt) return;
      // Before selection, the connection pool itself exhausts the routes.
      // Once selected, a direct control path can still lose the media leg.
      const terminal = failure === "denied" || failure === "unavailable";
      const action = terminal
        ? recovery.step(K.VIDEO_DENIED)
        : desktop
          ? recovery.step(
              failure === "mismatch" ? K.VIDEO_MISMATCH : K.VIDEO_FAILED,
              Number(attempt.selected !== "direct"),
            )
          : K.VIDEO_STILL;
      stopPeer();
      const background = tier === "server";
      if (!background || action === K.VIDEO_STOP) {
        invalidateReplies();
        media.switchMediaRoute();
        if (tier) {
          receive({ type: "disconnected" });
          if (!closed && online && !unwatch()) {
            disconnect();
            return;
          }
          tier = undefined;
        }
      }
      if (closed || !online) return;
      if (terminal) {
        receive({ type: "error", operation: "surface_watch", code: failure });
        return;
      }
      if (action === K.VIDEO_STOP) return;
      if (action === K.VIDEO_TURN) {
        if (!background) receive({ type: "connected" });
        negotiate("relay");
        return;
      }
      if (!background) advertise("server");
      if (action === K.VIDEO_WAIT && online) {
        retryTimer = setTimeout(() => {
          if (recovery.step(K.VIDEO_TIMER) === K.VIDEO_DIAL) negotiate();
        }, recovery.delayMs);
      }
    };
    const { signal } = attempt.controller;
    void Promise.resolve()
      .then(() => {
        signal.throwIfAborted();
        return connectPeer(target, decodePeer, lost, signal, {
          kind,
          stream,
          ...(desktop && {
            selected(route: Route) {
              attempt.selected = route;
            },
          }),
          ...(route && { route }),
        });
      })
      .then((connection) => {
        if (peer !== attempt) {
          connection.close();
          return;
        }
        attempt.connection = connection;
        attempt.selected = connection.route;
        if (desktop) {
          attempt.monitor = monitorVideo(connection.observeVideo, lost);
          if (peer !== attempt) return;
        }
        const forward = (stream: MediaStream | null) => {
          if (peer !== attempt || closed) return;
          const event = mediaEvent(stream);
          const video = event.hasVideo && stream ? stream : undefined;
          if (attempt.video !== video) attempt.monitor?.clearMismatch();
          attempt.video = video;
          receive(event);
        };
        if (connection.onMedia) {
          const cleanup = connection.onMedia(forward);
          if (typeof cleanup === "function") attempt.offMedia = cleanup;
        } else if (connection.media) {
          forward(connection.media);
        }
        if (tier === "server") media.switchMediaRoute();
        advertise(connection.route);
      })
      .catch((error: unknown) =>
        lost(error instanceof PeerFailure && error.code === "denied" ? "denied" : "media"),
      );
  }

  const unsubscribe = connection.subscribe((packet) => {
    if (!closed && online) decodeCenter?.(packet);
  }, connectionChanged);
  connectionChanged(center.connected());
  return {
    videoFrame(stream, status) {
      if (peer?.video !== stream || !peer.monitor) return;
      if (status === "pending") return peer.monitor.clearMismatch();
      if (status === "mismatch") return peer.monitor.invalidated();
      peer.monitor.decoded();
      recovery.step(K.VIDEO_FRAME);
    },
    send(action) {
      if (
        closed ||
        !online ||
        (!tier && action.type !== "surface_lease_revoke" && action.type !== "surface_list") ||
        (action.type === "surface_snapshot" && tier !== "server")
      )
        return false;
      if (action.type === "surface_list") return queryState(receive);
      // Large, explicitly pasted payloads share the authenticated data path.
      // Keyboard events keep the low-latency channel and the same lease.
      if (
        action.type === "surface_human_input" &&
        action.input.type === "text" &&
        action.input.source === "clipboard"
      )
        return write(
          controlRequest(target, { ...action, input: { type: "text", text: action.input.text } }),
        );
      if (
        action.type === "surface_human_input" &&
        tier &&
        tier !== "server" &&
        peer?.connection?.sendInput
      ) {
        try {
          if (peer.connection.sendInput({ ...action, ...target })) return true;
        } catch {
          // Fall through to the authoritative Center WebSocket channel.
        }
      }
      if (write(controlRequest(target, action))) return true;
      if (action.type === "surface_lease_revoke") {
        unwatch();
        disconnect();
      }
      return false;
    },
    snapshot,
    retryProjection() {
      if (!closed && online && tier && watchId) sendWatch(tier);
    },
    close() {
      if (closed) return;
      closed = true;
      recovery.step(K.VIDEO_CLOSE);
      unsubscribe();
      tier = undefined;
      stopPeer();
      if (!unwatch()) center.disconnect();
    },
  };
}

function openSurfaceWatch(
  options: RouteOptions,
  target: SurfaceTarget,
  events: WatchEvents,
  initialStream?: "av" | "video",
): OpenWatch {
  const { receive, acceptsState } = events;
  const dedupers = { nativeControl: surfaceDeduper(), media: surfaceDeduper() };
  const deliverMedia = receiveMedia(events, dedupers.media);
  const node = options.localNode === undefined ? detectLocalNode() : options.localNode;
  if (!node || node.hostId !== target.hostId)
    return watchRemote(options, target, events, dedupers, initialStream);

  let closed = false;
  let remote: OpenWatch | undefined;
  type Attempt = {
    lost: (force?: boolean) => void;
    send?: SendLocal;
    stateRequest?: string;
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

  function sendWatch(attempt: Attempt) {
    try {
      attempt.send?.(
        JSON.stringify({ type: "surface_watch", ...target, tier: "direct", requestId: peerId() }),
      );
    } catch {
      attempt.lost();
    }
  }

  function startLocal(bridge: LocalNode["bridge"], loopback: LocalNode["loopback"]) {
    const attempt: Attempt = {
      lost(force) {
        if (local !== attempt) return;
        local = undefined;
        stopLocal(attempt, force);
        if (bridge && loopback) {
          dedupers.nativeControl.resetEpoch();
          dedupers.media.resetEpoch();
        } else dedupers.media.switchMediaRoute();
        receive({ type: "disconnected" });
        if (closed) return;
        if (bridge && loopback) startLocal(undefined, loopback);
        else remote = watchRemote(options, target, events, dedupers, initialStream);
      },
    };
    local = attempt;
    const decode = surfaceReceiver(target, true, (packet, msgId, seq, timestamp) => {
      if (local !== attempt || !attempt.send) return;
      if (packet.type === "surface_input_receipt") return receive(packet);
      if (packet.type === "error") {
        receive(packet);
        return;
      }
      if (packet.type === "listed") {
        if (attempt.stateRequest !== undefined && packet.requestId === attempt.stateRequest) {
          attempt.stateRequest = undefined;
          receive(packet);
        }
        return;
      }
      if (packet.type === "state") {
        if (
          acceptsState(packet) &&
          dedupers.nativeControl.accept(packet.type, msgId, seq, timestamp)
        )
          receive(packet);
        return;
      }
      if (packet.type !== "frame" || packet.meta.tier !== "server")
        deliverMedia(packet, msgId, seq, timestamp);
    });
    const ready = (send: SendLocal) => {
      if (local !== attempt) return;
      attempt.send = send;
      sendWatch(attempt);
      if (local === attempt) receive({ type: "route", tier: "direct", local: true });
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
    videoFrame(stream, status) {
      remote?.videoFrame?.(stream, status);
    },
    send(action) {
      if (closed) return false;
      if (remote) return remote.send(action);
      const attempt = local;
      if (!attempt?.send || action.type === "surface_snapshot") return false;
      try {
        const request = controlRequest(target, action);
        if (request.type === "surface_list") {
          request.requestId = Array.from(crypto.getRandomValues(new Uint32Array(4)), (part) =>
            part.toString(36),
          ).join("-");
          attempt.stateRequest = request.requestId;
        }
        attempt.send(JSON.stringify(request));
        return local === attempt;
      } catch {
        attempt.lost(action.type === "surface_lease_revoke");
        return false;
      }
    },
    snapshot(revision) {
      return remote?.snapshot(revision) ?? false;
    },
    retryProjection() {
      if (closed) return;
      if (remote) remote.retryProjection();
      else if (local) sendWatch(local);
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

function shareWatch(
  options: RouteOptions,
  target: SurfaceTarget,
  initial: SurfaceInfo | undefined,
  waitingForState: boolean,
  retired: (waitingForState: boolean) => void,
) {
  const viewers = new Set<Viewer>();
  const displays = new Map<Viewer, VideoFrameStatus>();
  const latest = new Map<SurfaceEvent["type"], SurfaceEvent>();
  const retiredLayouts = new Map<number, Pick<SurfaceInfo, "width" | "height">>();
  let watch: OpenWatch | undefined;
  let geometry = initial;
  let geometryEpoch = initial?.geometryEpoch;
  let revision = 0;
  let canRetryProjection = false;
  let rotationTimer: ReturnType<typeof setTimeout> | undefined;
  let unconfirmedLayout: Pick<Frame["meta"], "seq" | "timestamp"> | undefined;
  let candidate: Frame | undefined;
  const control = new SurfaceControl(
    waitingForState,
    options.connection.control(target).retiredLeases,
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

  function reportLayout(
    viewer: Viewer,
    report?: { stream: MediaStream; status: VideoFrameStatus },
  ) {
    const media = latest.get("media");
    if (media?.type !== "media" || !media.hasVideo || !media.stream) return;
    if (report) {
      if (media.stream !== report.stream) return;
      displays.set(viewer, report.status);
      if (report.status === "compatible") return watch?.videoFrame?.(media.stream, "compatible");
    } else if (!displays.delete(viewer)) return;
    // Removing a mismatched viewer cannot confirm a frame for another player.
    for (const status of displays.values()) if (status === "compatible") return;
    watch?.videoFrame?.(media.stream, displays.size ? "mismatch" : "pending");
  }

  function invalidateFrame() {
    clearTimeout(rotationTimer);
    revision++;
    latest.delete("frame");
    latest.delete("overlay");
    emit({ type: "frame-invalidated" });
  }

  function fitsRetiredLayout(frame: Frame) {
    for (const layout of retiredLayouts.values())
      if (surfaceFrameFits(frame.meta, layout)) return true;
    return false;
  }

  function frameMatchesLayout(frame: Frame) {
    if (geometryEpoch !== undefined) return frame.geometryEpoch === geometryEpoch;
    return (
      !fitsRetiredLayout(frame) &&
      (!unconfirmedLayout ||
        (frame.meta.seq > unconfirmedLayout.seq &&
          frame.meta.timestamp >= unconfirmedLayout.timestamp))
    );
  }

  function showFrame(frame: Frame, coordinatesReady = frameMatchesLayout(frame)) {
    candidate = undefined;
    latest.delete("frame-invalidated");
    if (coordinatesReady) unconfirmedLayout = undefined;
    const previous = latest.get("frame");
    if (!coordinatesReady && previous?.type === "frame" && previous.coordinatesReady !== false)
      return;
    emit(coordinatesReady ? frame : { ...frame, coordinatesReady: false });
  }

  function olderGeometry(epoch?: number) {
    return epoch !== undefined && geometryEpoch !== undefined && epoch < geometryEpoch;
  }

  function receiveFrame(frame: Frame, history: FrameHistory, snapshotRevision?: number) {
    const { geometryEpoch: epoch } = frame;
    const bufferedEpoch = candidate?.geometryEpoch;
    if (
      geometry?.available === false ||
      (geometry?.projection !== undefined && geometry.projection !== "active") ||
      (geometry?.projection && snapshotRevision !== undefined && snapshotRevision !== revision) ||
      olderGeometry(epoch) ||
      (bufferedEpoch !== undefined && (epoch === undefined || epoch < bufferedEpoch))
    )
      return;
    const future = epoch !== undefined && epoch !== geometryEpoch;
    const compatible = !geometry || surfaceFrameFits(frame.meta, geometry);
    const snapshot = snapshotRevision !== undefined;
    if (!future) {
      if (snapshot && (!compatible || (epoch === undefined && snapshotRevision !== revision)))
        return;
      if (!compatible && history.hasSeen()) return;
      if (epoch !== undefined && !compatible) {
        history.rememberDiscarded();
        invalidateFrame();
        return;
      }
      if (!compatible && fitsRetiredLayout(frame)) {
        history.rememberDiscarded();
        const previous = unconfirmedLayout;
        unconfirmedLayout = {
          seq: Math.max(previous?.seq ?? -1, frame.meta.seq),
          timestamp: Math.max(previous?.timestamp ?? -1, frame.meta.timestamp),
        };
        if (!previous) invalidateFrame();
        return;
      }
    }
    const coordinatesReady = !future && compatible && (snapshot || frameMatchesLayout(frame));
    if (!history.remember(future || !compatible || coordinatesReady)) return;
    if (future || !compatible) {
      candidate = frame;
      invalidateFrame();
    } else showFrame(frame, coordinatesReady);
  }

  function stateChanged(surface: SurfaceInfo, epoch?: number) {
    const wasAvailable = geometry?.available;
    const projectionChanged = geometry?.projection !== surface.projection;
    const geometryChanged =
      geometry !== undefined &&
      (geometry.width !== surface.width || geometry.height !== surface.height);
    const epochChanged = epoch !== undefined && epoch !== geometryEpoch;
    const displayed = latest.get("frame");
    if (geometry && (geometryChanged || (epochChanged && geometryEpoch !== undefined))) {
      const { width, height } = geometry;
      retiredLayouts.set(width / height, { width, height });
    }
    geometry = surface;
    if (!surface.available) geometryEpoch = undefined;
    if (epochChanged || geometryChanged) {
      geometryEpoch = surface.available ? epoch : undefined;
      unconfirmedLayout = undefined;
    }
    if (
      geometryChanged ||
      projectionChanged ||
      epochChanged ||
      (wasAvailable !== undefined && wasAvailable !== surface.available) ||
      (displayed?.type === "frame" && !surfaceFrameFits(displayed.meta, surface))
    )
      invalidateFrame();
    emit({ type: "state", surface, ...(epoch === undefined ? {} : { geometryEpoch: epoch }) });
    // The server route has no frame stream. Request the first frame once per
    // shared watch, only when the phone has finished its permission dialog.
    canRetryProjection = surface.available && surface.projection === "idle";
    if (projectionChanged) candidate = undefined;
    if (projectionChanged || geometryChanged || epochChanged) {
      const route = latest.get("route");
      if (
        surface.available &&
        surface.projection === "active" &&
        route?.type === "route" &&
        route.tier === "server"
      ) {
        if (projectionChanged) watch?.snapshot(revision);
        else {
          // Coalesce rotation updates and stay outside the phone's snapshot cooldown.
          rotationTimer = setTimeout(() => {
            if (!latest.has("frame")) watch?.snapshot(revision);
          }, 300);
        }
      }
    }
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

  function publish(event: WatchEvent) {
    switch (event.type) {
      case "surface_input_receipt":
        control.receipt(event);
        return;
      case "error":
        if (event.operation === "surface_lease_grant") control.grantFailed();
        else for (const viewer of viewers) viewer.receive(event);
        return;
      case "state-query-invalidated":
        control.invalidateStateQuery();
        queueMicrotask(() => control.requestState());
        return;
      case "listed":
        if (control.confirmState(event.surface) && !olderGeometry(event.geometryEpoch))
          stateChanged(event.surface, event.geometryEpoch);
        return;
      case "state":
        if (olderGeometry(event.geometryEpoch)) return;
        control.stateChanged(event.surface);
        stateChanged(event.surface, event.geometryEpoch);
        return;
      case "media": {
        const previous = latest.get("media");
        if (!event.hasVideo || previous?.type !== "media" || previous.stream !== event.stream)
          displays.clear();
        break;
      }
      case "disconnected":
        clearTimeout(rotationTimer);
        canRetryProjection = false;
        revision++;
        geometryEpoch = undefined;
        unconfirmedLayout = undefined;
        candidate = undefined;
        displays.clear();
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
      const opened = openSurfaceWatch(
        options,
        target,
        {
          receive: publish,
          snapshotState: () => ({
            kind: geometry?.kind,
            projection: geometry?.projection,
            stream: geometry?.stream,
            revision,
          }),
          acceptsState: ({ surface, geometryEpoch: epoch }) =>
            control.acceptsState(surface) && !olderGeometry(epoch),
          receiveFrame,
        },
        geometry?.stream,
      );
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
      // An explicit reopen can retry a refused projection while another viewer stays open.
      if (canRetryProjection) {
        canRetryProjection = false;
        watch?.retryProjection();
      }
    }
    viewer.update(control.view(viewer));
    return {
      takeOver() {
        if (viewers.has(viewer) && latest.has("route")) control.takeOver(viewer);
      },
      handBack() {
        const route = latest.get("route");
        if (viewers.has(viewer) && route?.type === "route") control.handBack(viewer, !!route.local);
      },
      stop() {
        if (viewers.has(viewer) && (latest.has("route") || latest.has("connected"))) control.stop();
      },
      input(leaseId, input, epoch) {
        return viewers.has(viewer) && control.input(viewer, leaseId, input, epoch);
      },
      videoFrame(stream, status) {
        if (viewers.has(viewer)) reportLayout(viewer, { stream, status });
      },
      snapshot() {
        if (!viewers.has(viewer) || !watch?.snapshot(revision)) return false;
        clearTimeout(rotationTimer);
        return true;
      },
      close() {
        if (!viewers.delete(viewer)) return;
        reportLayout(viewer);
        const restart = control.leave(viewer);
        if (!viewers.size) {
          clearTimeout(rotationTimer);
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
    registry = {
      surfaces: new Map(),
      awaitState: new Set(),
      connection: observeCenter(options.center),
    };
    centerWatches.set(options.center, registry);
  }
  const { surfaces, awaitState, connection } = registry;
  return {
    watch(target, receive, viewer) {
      const key = targetKey(target);
      let add = surfaces.get(key);
      if (!add) {
        add = shareWatch(
          { ...options, connection },
          target,
          viewer?.surface,
          awaitState.delete(key),
          (waiting) => {
            surfaces.delete(key);
            if (waiting) awaitState.add(key);
          },
        );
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
    connection: ReturnType<typeof observeCenter>;
  }
>();
