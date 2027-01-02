import { MediaRecovery } from "yoke-wire/kernel/machines";
import {
  surfaceLanLeaseMs,
  surfaceLanReply,
  type SurfaceInputReceipt,
  type SurfaceLanQuery,
  type SurfaceViewport,
  type SurfaceWatchFailureCode,
} from "yoke-wire/protocol/surface";
import * as K from "yoke-wire/kernel/bindings";
import { kernel } from "yoke-wire/kernel/runtime";
import { peerId } from "yoke-wire/transport/pooled-client";
import { LinkLost, PeerFailure, type Route } from "yoke-wire/transport/route";
import { untilAborted } from "yoke-wire/transport/pool";
import { monitorVideo, type ObserveVideo, type probeVideoFrame } from "../transport/desktop-video";
import { connectLanSurface } from "./lan";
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
type SnapshotFinished = (elapsed: number, success: boolean) => void;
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
    size?: Pick<SurfaceInfo, "width" | "height">;
    lan?: true;
    geometryEpoch?: number;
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
  snapshot(
    revision: number,
    viewport?: SurfaceViewport,
    detail?: (frame: Frame) => void,
    settled?: SnapshotFinished,
  ): boolean;
  setViewport?(viewport?: SurfaceViewport): boolean;
  retryProjection(): void;
  close(): void;
};

export interface SurfaceWatch {
  takeOver(): void;
  handBack(): void;
  stop(): void;
  input(leaseId: string, input: SurfaceHumanInput, geometryEpoch?: number): boolean;
  videoFrame?(stream: MediaStream, status: VideoFrameStatus): void;
  snapshot(viewport?: SurfaceViewport, settled?: SnapshotFinished): boolean;
  setViewport?(viewport?: SurfaceViewport): boolean;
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
  request(request: SurfaceQuery | SurfaceLanQuery, reply: ReceivePacket): boolean;
  subscribe(receive: ReceivePacket, connectionChanged: (online: boolean) => void): () => void;
}

export type SurfacePeer = {
  route: Exclude<SurfaceRouteTier, "server">;
  ref?: SurfacePeerRef;
  lan?: string;
  media?: MediaStream;
  observeVideo?: ObserveVideo;
  probeVideo?: typeof probeVideoFrame;
  setViewport?: (viewport?: SurfaceViewport) => void;
  stats?: (report: (rttMs: number, fps: number) => void) => () => void;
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
    route?: Route;
  },
) => Promise<SurfacePeer>;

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
    route?: Route | "lan";
    connection?: SurfacePeer;
    requestId?: string;
    probe?: AbortController;
    monitor?: ReturnType<typeof monitorVideo>;
    video?: MediaStream;
    offMedia?: () => void;
    offStats?: () => void;
    confirm?: () => void;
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
  let watchSent = false;
  let replyEpoch = 0;
  let peer: Attempt | undefined;
  let provisional: Attempt | undefined;
  const attempts = new Set<Attempt>();
  let decodeCenter: ReceivePacket | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let relayGraceTimer: ReturnType<typeof setTimeout> | undefined;
  let lanRenewal: ReturnType<typeof setInterval> | undefined;
  let sharedSnapshot: Set<SnapshotFinished> | undefined;
  const captures = new Set<() => void>();
  const recovery = new MediaRecovery();

  function forWatch(surface: SurfaceInfo) {
    // This transport is already watching a specific target. A standby browser can
    // be opened by that watch, while the device list continues to hide its screen.
    return surface.standby ? { ...surface, available: true } : surface;
  }

  function retire(attempt: Attempt) {
    attempts.delete(attempt);
    attempt.probe?.abort();
    attempt.monitor?.stop();
    attempt.offMedia?.();
    attempt.offStats?.();
    attempt.controller.abort();
    attempt.connection?.close();
  }

  function stopPeer() {
    clearTimeout(retryTimer);
    clearTimeout(relayGraceTimer);
    relayGraceTimer = undefined;
    clearInterval(lanRenewal);
    if (peer?.connection?.onMedia || peer?.video || provisional?.video) receive(mediaEvent(null));
    peer = provisional = undefined;
    for (const attempt of attempts) retire(attempt);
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
    for (const cancel of captures) cancel();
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
    if (!watchSent) return true;
    watchSent = false;
    watchId = undefined;
    return write({ type: "surface_unwatch", ...target });
  }

  function markOffline() {
    if (online === false) return;
    online = false;
    watchSent = false;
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
    const lan = peer?.connection?.lan;
    const requestId = peerId();
    watchId = requestId;
    watchSent = true;
    if (
      !write({
        type: "surface_watch",
        ...target,
        requestId,
        tier: next,
        ...(ref && { peer: ref }),
        ...(lan && { lan }),
      })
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
    receive({ type: "route", tier: next, ...(peer?.connection?.lan && { lan: true }) });
    if (next === "server") {
      const { kind, projection, revision } = events.snapshotState();
      if (kind === "desktop" || projection === "active") snapshot(revision);
      else if (!projection) write({ type: "surface_snapshot", ...target });
    }
  }

  function snapshot(
    revision: number,
    viewport?: SurfaceViewport,
    detail?: (frame: Frame) => void,
    settled?: SnapshotFinished,
  ) {
    if (closed || !online || (tier !== "server" && (!tier || !viewport))) return false;
    if (!viewport && sharedSnapshot) {
      if (settled) sharedSnapshot.add(settled);
      return true;
    }
    const waiters = new Set(settled ? [settled] : []);
    if (!viewport) sharedSnapshot = waiters;
    const started = performance.now();
    const cancel = () => finish(false);
    const timer = setTimeout(cancel, 12_000);
    captures.add(cancel);
    function finish(success: boolean) {
      if (!captures.delete(cancel)) return;
      clearTimeout(timer);
      if (sharedSnapshot === waiters) sharedSnapshot = undefined;
      for (const done of waiters) done(performance.now() - started, success);
    }
    const deliverSnapshot = receiveMedia(events, media, revision);
    const sent = query(
      { type: "surface_snapshot", ...target, ...(viewport && { viewport }) },
      (packet, msgId, seq, time) => {
        if (!captures.has(cancel)) return;
        if (packet.type !== "frame" || packet.meta.tier !== "server") return finish(false);
        if (viewport && detail) detail(packet);
        else if (tier === "server") deliverSnapshot(packet, msgId, seq, time);
        finish(true);
      },
    );
    if (!sent) cancel();
    return sent;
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
        const candidate = [...attempts].find(({ requestId }) => requestId === packet.requestId);
        if (candidate) {
          candidate.lost(packet.code);
          return;
        }
        // A snapshot watch can coexist with a new peer that is still dialing.
        if (packet.requestId !== watchId || (tier === "server" && packet.code === "media")) return;
        if (peer) peer.lost(packet.code);
        else if (packet.code !== "media") {
          recovery.step(K.VIDEO_DENIED);
          invalidateReplies();
          tier = undefined;
          stopPeer();
          if (!unwatch()) disconnect();
          else receive({ type: "disconnected" });
          receive({ type: "error", operation: "surface_watch", code: packet.code });
        }
        return;
      }
      if (packet.type === "error") {
        if (tier) receive(packet);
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
    if (events.snapshotState().projection !== surface.projection)
      for (const cancel of captures) cancel();
    available = surface.available;
    if (available !== wasAvailable) invalidateReplies();
    if (!available && wasAvailable) {
      recovery.step(K.VIDEO_CLOSE);
      watchId = undefined;
      watchSent = false;
      tier = undefined;
      stopPeer();
      media.resetEpoch();
      receive({ type: "disconnected" });
    }
    receive({ ...packet, surface });
    if (available && !wasAvailable && online && !closed) negotiate();
  }

  function negotiate() {
    if (closed || !available || !online) return;
    if (!connectPeer) {
      advertise("server");
      return;
    }
    if (!tier) {
      recovery.step(K.VIDEO_OPEN);
      receive({ type: "connected" });
    }
    const { kind, stream = initialStream, lan } = events.snapshotState();
    const desktop = kind === "desktop" && stream === "video";
    const racing = desktop || (kind === "android" && stream !== undefined);
    const dial = connectPeer;
    const directGraceMs = 700;
    let deferredRelay: { attempt: Attempt; afterWin?: () => void } | undefined;
    let staged = false;
    if (racing) {
      if (lan) open("lan");
      open("direct");
      open("relay");
    } else open();

    function hasPendingDirect(exclude?: Attempt) {
      for (const other of attempts) {
        if (
          other !== exclude &&
          (other.route === "direct" || other.route === "lan") &&
          other.connection?.route !== "relay"
        )
          return true;
      }
      return false;
    }

    function promote(attempt: Attempt, afterWin?: () => void) {
      if (peer === attempt || !attempt.connection || !attempts.has(attempt)) return;
      clearTimeout(relayGraceTimer);
      relayGraceTimer = undefined;
      deferredRelay = undefined;
      recovery.step(K.VIDEO_FRAME);
      attempt.monitor?.decoded();
      attempt.requestId = undefined;
      peer = attempt;
      provisional = undefined;
      attempt.probe?.abort();
      for (const other of attempts) if (other !== attempt) retire(other);
      if (tier === "server") media.switchMediaRoute();
      advertise(attempt.connection.route);
      if (peer === attempt) {
        receive(mediaEvent(attempt.video ?? null));
        afterWin?.();
        if (attempt.connection.lan)
          lanRenewal = setInterval(() => {
            if (peer === attempt && online && tier === "direct") sendWatch(tier);
          }, surfaceLanLeaseMs / 2);
        attempt.offStats = attempt.connection.stats?.((rttMs, fps) => {
          if (peer === attempt) receive({ type: "stats", rttMs, fps });
        });
      }
    }

    function win(attempt: Attempt, afterWin?: () => void) {
      if (peer === attempt || !attempt.connection || !attempts.has(attempt)) return;
      if (racing && attempt.connection.route === "relay" && hasPendingDirect(attempt)) {
        if (!deferredRelay) {
          deferredRelay = { attempt, afterWin };
          relayGraceTimer = setTimeout(() => {
            const pending = deferredRelay;
            relayGraceTimer = undefined;
            if (!pending || peer || closed || !online) return;
            deferredRelay = undefined;
            promote(pending.attempt, pending.afterWin);
          }, directGraceMs);
        }
        return;
      }
      promote(attempt, afterWin);
    }

    function lost(attempt: Attempt, failure: SurfaceWatchFailureCode | "mismatch" = "media") {
      if (!attempts.has(attempt)) return;
      const terminal = failure === "denied" || failure === "unavailable";
      if (!terminal && !peer && attempts.size > 1) {
        retire(attempt);
        if (deferredRelay?.attempt === attempt) {
          deferredRelay = undefined;
          clearTimeout(relayGraceTimer);
          relayGraceTimer = undefined;
        }
        if (deferredRelay && !hasPendingDirect(deferredRelay.attempt)) {
          const pending = deferredRelay;
          deferredRelay = undefined;
          promote(pending.attempt, pending.afterWin);
          return;
        }
        if (provisional === attempt) {
          provisional = [...attempts].find((other) => other.video);
          receive(mediaEvent(provisional?.video ?? null));
        }
        return;
      }
      const action = terminal
        ? recovery.step(K.VIDEO_DENIED)
        : desktop
          ? recovery.step(failure === "mismatch" ? K.VIDEO_MISMATCH : K.VIDEO_FAILED, 1)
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
        if (!unwatch()) disconnect();
        receive({ type: "error", operation: "surface_watch", code: failure });
        return;
      }
      if (action === K.VIDEO_STOP) return;
      if (!background) advertise("server");
      else if (staged && !sendWatch("server")) return;
      if (action === K.VIDEO_WAIT && online) {
        retryTimer = setTimeout(() => {
          if (recovery.step(K.VIDEO_TIMER) === K.VIDEO_DIAL) negotiate();
        }, recovery.delayMs);
      }
    }

    function open(route?: Route | "lan") {
      const attempt: Attempt = {
        controller: new AbortController(),
        route,
        lost: (reason) => lost(attempt, reason),
      };
      let decodingStill = false;
      attempts.add(attempt);
      if (!racing) peer = attempt;
      const decodePeer = surfaceReceiver(target, true, (packet, msgId, seq, timestamp) => {
        if (packet.type === "surface_input_receipt") {
          if (peer === attempt && tier && tier !== "server") receive(packet);
          return;
        }
        if (racing && !desktop && !peer && !signal.aborted && packet.type === "frame") {
          const current = events.snapshotState();
          if (
            !decodingStill &&
            current.size &&
            (packet.geometryEpoch === undefined ||
              packet.geometryEpoch === current.geometryEpoch) &&
            surfaceFrameFits(packet.meta, current.size)
          ) {
            decodingStill = true;
            void createImageBitmap(new Blob([packet.bytes], { type: packet.meta.mime }))
              .then((image) => {
                const decoded =
                  image.width === packet.meta.width && image.height === packet.meta.height;
                image.close();
                if (
                  !decoded ||
                  peer ||
                  signal.aborted ||
                  current.geometryEpoch !== events.snapshotState().geometryEpoch
                )
                  return;
                win(attempt, () => deliverMedia(packet, msgId, seq, timestamp));
              })
              .catch(() => {})
              .finally(() => {
                decodingStill = false;
              });
          }
          return;
        }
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
      const { signal } = attempt.controller;
      if (route === "lan") {
        const requestId = peerId();
        watchSent = true;
        staged = true;
        const timeout = AbortSignal.any([
          signal,
          AbortSignal.timeout(kernel().peerDialMs(K.DIRECT)),
        ]);
        const ticket = new Promise<unknown>((resolve, reject) => {
          if (!center.request({ ...target, type: "surface_lan", requestId }, resolve))
            reject(new LinkLost());
        });
        void untilAborted(ticket, timeout)
          .then(async (response) => {
            const parsed = surfaceLanReply.safeParse(response);
            if (!parsed.success) {
              const error = response as { type?: string; code?: string } | undefined;
              lost(
                attempt,
                error?.type === "surface_error" && error.code === "denied" ? "denied" : "media",
              );
              return;
            }
            const connection = await connectLanSurface(
              parsed.data,
              decodePeer,
              () => lost(attempt),
              signal,
              (meta, epoch) => {
                const current = events.snapshotState();
                return (
                  !!current.size &&
                  epoch === current.geometryEpoch &&
                  surfaceFrameFits(meta, current.size)
                );
              },
            );
            if (signal.aborted) {
              connection.close();
              return;
            }
            attempt.connection = connection;
            win(attempt);
            if (peer === attempt) connection.start();
          })
          .catch(() => lost(attempt));
        return;
      }
      void Promise.resolve()
        .then(() => {
          signal.throwIfAborted();
          return dial(target, decodePeer, () => lost(attempt), signal, { kind, stream, route });
        })
        .then((connection) => {
          if (!attempts.has(attempt)) {
            connection.close();
            return;
          }
          attempt.connection = connection;
          if (racing) {
            attempt.monitor = monitorVideo(connection.observeVideo, (failure) =>
              lost(attempt, failure),
            );
            if (signal.aborted) return;
            if (connection.ref) {
              const requestId = (attempt.requestId = peerId());
              watchSent = true;
              staged = true;
              if (
                !write({
                  type: "surface_watch",
                  ...target,
                  requestId,
                  tier: connection.route,
                  peer: connection.ref,
                  candidate: true,
                })
              ) {
                disconnect();
                return;
              }
            }
          }
          const forward = (stream: MediaStream | null) => {
            if (signal.aborted) return;
            const event = mediaEvent(stream);
            const video = event.hasVideo && stream ? stream : undefined;
            if (attempt.video !== video) {
              attempt.monitor?.clearMismatch();
              attempt.probe?.abort();
              attempt.video = video;
              if (video && racing && peer !== attempt) {
                const probe = (attempt.probe = new AbortController());
                connection.probeVideo?.(video, probe.signal, (width, height) => {
                  const { size } = events.snapshotState();
                  if (!size || !surfaceFrameFits({ width, height }, size, !desktop)) return false;
                  win(attempt);
                  return true;
                });
              }
            }
            if (racing && !peer && !provisional && video) provisional = attempt;
            if (peer === attempt || provisional === attempt) receive(event);
          };
          if (connection.onMedia) {
            const cleanup = connection.onMedia(forward);
            if (typeof cleanup === "function") {
              if (signal.aborted) cleanup();
              else attempt.offMedia = cleanup;
            }
          } else if (connection.media) forward(connection.media);
          if (!racing && !signal.aborted) advertise(connection.route);
        })
        .catch((error: unknown) => {
          lost(
            attempt,
            error instanceof PeerFailure && error.code === "denied" ? "denied" : "media",
          );
        });
      attempt.confirm = () => win(attempt);
    }
  }

  const unsubscribe = connection.subscribe((packet) => {
    if (!closed && online) decodeCenter?.(packet);
  }, connectionChanged);
  connectionChanged(center.connected());
  return {
    videoFrame(stream, status) {
      const attempt = peer ?? provisional;
      if (attempt?.video !== stream || !attempt.monitor) return;
      if (status === "pending") return attempt.monitor.clearMismatch();
      if (status === "mismatch") return attempt.monitor.invalidated();
      attempt.monitor.decoded();
      if (peer) recovery.step(K.VIDEO_FRAME);
      else attempt.confirm?.();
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
    setViewport(viewport) {
      const configure = peer?.connection?.setViewport;
      if (!configure) return false;
      configure(viewport);
      return true;
    },
    retryProjection() {
      if (!closed && online && tier && watchId) sendWatch(tier);
    },
    close() {
      if (closed) return;
      closed = true;
      for (const cancel of captures) cancel();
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
    snapshot(revision, viewport, detail, settled) {
      return remote?.snapshot(revision, viewport, detail, settled) ?? false;
    },
    setViewport(viewport) {
      return remote?.setViewport?.(viewport) ?? false;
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
            size: geometry,
            lan: geometry?.lan,
            geometryEpoch,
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
      watch?.setViewport?.(undefined);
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
      snapshot(viewport, settled) {
        if (!viewers.has(viewer)) return false;
        const requested = revision;
        if (
          !watch?.snapshot(
            revision,
            viewport,
            viewport
              ? (frame) => {
                  if (
                    viewers.has(viewer) &&
                    revision === requested &&
                    geometry &&
                    frameMatchesLayout(frame) &&
                    surfaceFrameFits(frame.meta, geometry)
                  )
                    viewer.receive(frame);
                }
              : undefined,
            settled,
          )
        )
          return false;
        clearTimeout(rotationTimer);
        return true;
      },
      setViewport(viewport) {
        return (
          viewers.size === 1 && viewers.has(viewer) && (watch?.setViewport?.(viewport) ?? false)
        );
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
