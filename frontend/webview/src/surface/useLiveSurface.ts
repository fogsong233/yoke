import { t as uiText } from "../i18n/runtime";
import { useEffect, useMemo, useRef, useState } from "react";
import type { SurfaceControlView } from "./control";
import type { SurfaceTransport } from "./transport";
import type {
  SurfaceControlMode,
  SurfaceEvent,
  SurfaceFrameMeta,
  SurfaceHumanInput,
  SurfaceInfo,
  SurfaceRouteTier,
} from "./types";
import { surfaceFrameFits } from "./wire";
import { kernel } from "yoke-wire/kernel/runtime";
import type { SurfaceViewport } from "yoke-wire/protocol/surface";

interface MediaView {
  stream: MediaStream;
  hasVideo: boolean;
  hasAudio: boolean;
  generation: number;
  ready: boolean;
  width?: number;
  height?: number;
}

interface View {
  tier?: SurfaceRouteTier;
  local?: boolean;
  lan?: boolean;
  stats?: { rttMs: number; fps: number };
  connected?: boolean;
  waitingForControlState?: boolean;
  offline?: boolean;
  surface?: SurfaceInfo;
  geometryEpoch?: number;
  mode?: SurfaceControlMode;
  ownedLeaseId?: string;
  takeoverAllowed?: boolean;
  secondsLeft?: number;
  media?: MediaView;
  frame?: {
    meta: SurfaceFrameMeta;
    url: string;
    generation: number;
    decoded: boolean;
    coordinatesReady: boolean;
    geometryEpoch?: number;
  };
  overlay?: Extract<SurfaceEvent, { type: "overlay" }>;
  pending?: SurfaceControlView["pending"];
  error?: string;
  snapshotError?: string;
}

const FAST_SNAPSHOT_WINDOW_MS = 2000;
const SNAPSHOT_STALE_MS = 12_000;

interface Scope {
  hostId: string;
  surfaceId: string;
  transport: SurfaceTransport;
  workspaceId?: string;
  canControl: boolean;
}

function openSurface(scope: Scope, initial: SurfaceInfo, publish: (view: View) => void) {
  const { hostId, surfaceId, transport, workspaceId, canControl } = scope;
  let view: View = {};
  let generation = 0;
  let stopped = false;
  let leaseTimer: ReturnType<typeof setTimeout> | undefined;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let snapshotRequest: symbol | undefined;
  let snapshotRtt = 250;
  let viewport: SurfaceViewport | undefined;
  let fastPollUntil = 0;

  function update(changes: View) {
    view = { ...view, ...changes };
    publish(view);
  }

  function releaseFrame() {
    if (view.frame) URL.revokeObjectURL(view.frame.url);
  }

  function invalidateFrame() {
    generation++;
    releaseFrame();
    if (view.media?.ready) watch.videoFrame?.(view.media.stream, "mismatch");
    const media = view.media
      ? { ...view.media, generation, ready: false, width: undefined, height: undefined }
      : undefined;
    update({ frame: undefined, media, overlay: undefined, snapshotError: undefined });
  }

  function canPoll() {
    const info = view.surface ?? initial;
    if (view.media?.hasVideo && view.media.ready && !viewport?.region) return false;
    return (
      !stopped &&
      (view.tier === "server" || (!!view.tier && !!viewport && info.viewport === true)) &&
      !view.offline &&
      info.available &&
      (!info.projection || info.projection === "active") &&
      document.visibilityState === "visible"
    );
  }

  function stopPolling() {
    clearTimeout(pollTimer);
    pollTimer = undefined;
  }

  function clearInFlight() {
    snapshotRequest = undefined;
  }

  function schedulePoll(delayOverride?: number) {
    stopPolling();
    if (!canPoll() || snapshotRequest !== undefined) return;
    const delay =
      delayOverride ??
      kernel().snapshotDelayMs(
        Math.min(SNAPSHOT_STALE_MS, Math.round(snapshotRtt)),
        Number(Date.now() < fastPollUntil),
      );
    pollTimer = setTimeout(() => {
      pollTimer = undefined;
      if (!canPoll() || snapshotRequest !== undefined) return;
      sendSnapshot(false);
    }, delay);
  }

  function sendSnapshot(manual: boolean) {
    if (!canPoll() || snapshotRequest !== undefined) return;
    stopPolling();
    const request = (snapshotRequest = Symbol());
    if (
      !watch.snapshot(
        viewport && { ...viewport, geometryEpoch: view.geometryEpoch },
        (elapsed, success) => {
          if (stopped || snapshotRequest !== request) return;
          clearInFlight();
          snapshotRtt = success ? snapshotRtt * 0.7 + elapsed * 0.3 : Math.max(250, elapsed);
          if (!success && manual)
            update({ snapshotError: uiText("couldNotGetASnapshotRefreshAnd") });
          schedulePoll();
        },
      )
    ) {
      clearInFlight();
      if (manual) update({ snapshotError: uiText("couldNotRequestASnapshot") });
      snapshotRtt = Math.max(250, snapshotRtt);
      schedulePoll();
    }
  }

  function countDown(expiresAt?: number) {
    clearTimeout(leaseTimer);
    const remaining = expiresAt ? expiresAt - Date.now() : 0;
    update({ secondsLeft: remaining > 0 ? Math.ceil(remaining / 1000) : undefined });
    if (remaining > 0)
      leaseTimer = setTimeout(() => countDown(expiresAt), ((remaining - 1) % 1000) + 1);
  }

  function controlChanged(control: SurfaceControlView) {
    if (stopped) return;
    update({
      mode: control.mode,
      ownedLeaseId: control.ownedLeaseId,
      takeoverAllowed: control.takeoverAllowed,
      waitingForControlState: control.waitingForState,
      pending: control.pending,
      error: control.error,
    });
    countDown(control.leaseExpiresAt ?? control.lease?.expiresAt);
  }

  function receive(event: SurfaceEvent) {
    if (stopped) return;
    switch (event.type) {
      case "error":
        if (event.operation === "surface_watch") {
          update({
            error:
              event.code === "denied" ? uiText("screenAccessDenied") : uiText("screenUnavailable2"),
          });
        } else if (event.operation === "surface_snapshot") {
          update({ snapshotError: uiText("couldNotGetASnapshotRefreshAnd") });
          schedulePoll();
        }
        break;
      case "disconnected":
        clearInFlight();
        stopPolling();
        invalidateFrame();
        update({
          connected: false,
          offline: true,
          tier: undefined,
          local: undefined,
          lan: undefined,
          stats: undefined,
          media: undefined,
        });
        break;
      case "route":
        update({
          connected: true,
          tier: event.tier,
          local: event.local,
          lan: event.lan,
          offline: false,
          stats: undefined,
        });
        clearInFlight();
        schedulePoll();
        break;
      case "stats":
        update({ stats: { fps: event.fps, rttMs: event.rttMs } });
        break;
      case "connected":
        update({ connected: true, offline: false });
        break;
      case "state": {
        const source = view.surface ?? initial;
        const { surface } = event;
        const projectionChanged = source.projection !== surface.projection;
        const geometryChanged = source.width !== surface.width || source.height !== surface.height;
        if (!surface.available || geometryChanged) invalidateFrame();
        update({
          surface,
          geometryEpoch: event.geometryEpoch ?? surface.geometryEpoch,
          ...(!surface.available ? { media: undefined } : {}),
        });
        if (!canPoll()) {
          clearInFlight();
          stopPolling();
        } else if (
          projectionChanged ||
          geometryChanged ||
          (!pollTimer && snapshotRequest === undefined)
        ) {
          clearInFlight();
          schedulePoll();
        }
        break;
      }
      case "media": {
        if (!event.stream || (!event.hasVideo && !event.hasAudio)) {
          update({ media: undefined });
          break;
        }
        const prev = view.media;
        if (prev?.stream === event.stream && prev.hasVideo === event.hasVideo) {
          update({ media: { ...prev, hasAudio: event.hasAudio } });
          break;
        }
        if (event.hasVideo) generation++;
        update({
          media: {
            stream: event.stream,
            hasVideo: event.hasVideo,
            hasAudio: event.hasAudio,
            generation,
            ready: false,
          },
        });
        break;
      }
      case "frame-invalidated":
        invalidateFrame();
        break;
      case "frame": {
        const source = view.surface ?? initial;
        if (!source.available || !surfaceFrameFits(event.meta, source)) break;
        if (event.meta.tier === "server") {
          schedulePoll();
          if (!viewport && event.meta.region) break;
        }
        const url = URL.createObjectURL(new Blob([event.bytes], { type: event.meta.mime }));
        releaseFrame();
        update({
          snapshotError: undefined,
          frame: {
            meta: event.meta,
            url,
            generation,
            decoded: false,
            coordinatesReady: event.coordinatesReady !== false,
            geometryEpoch: event.geometryEpoch,
          },
        });
        break;
      }
      case "overlay":
        if (view.surface?.available !== false) update({ overlay: event });
        break;
      case "listed":
        break;
    }
  }

  const watch = transport.watch({ hostId, surfaceId }, receive, {
    surface: initial,
    workspaceId,
    onControl: controlChanged,
  });
  return {
    viewport(next?: SurfaceViewport) {
      if (watch.setViewport?.(next)) {
        viewport = undefined;
        stopPolling();
        return;
      }
      viewport = next;
      if (!next && view.frame?.meta.region && view.media?.ready) {
        releaseFrame();
        update({ frame: undefined });
      }
      schedulePoll(0);
    },
    imageLoaded(url: string, width: number, height: number) {
      const frame = view.frame;
      if (stopped || !frame || frame.url !== url || frame.generation !== generation) return;
      if (width > 0 && height > 0 && width === frame.meta.width && height === frame.meta.height)
        update({ frame: { ...frame, decoded: true } });
      else invalidateFrame();
    },
    videoReady(stream: MediaStream, width: number, height: number) {
      const media = view.media;
      if (stopped || !media || !media.hasVideo || media.stream !== stream) return;
      if (media.generation !== generation) return;
      const source = view.surface ?? initial;
      if (
        width > 0 &&
        height > 0 &&
        Number.isFinite(width) &&
        Number.isFinite(height) &&
        source.available &&
        surfaceFrameFits({ width, height }, source, source.kind !== "desktop")
      ) {
        if (!media.ready) watch.videoFrame?.(stream, "compatible");
        if (!media.ready || media.width !== width || media.height !== height)
          update({ snapshotError: undefined, media: { ...media, ready: true, width, height } });
      } else if (media.ready || media.width !== undefined || media.height !== undefined) {
        watch.videoFrame?.(stream, "mismatch");
        update({ media: { ...media, ready: false, width: undefined, height: undefined } });
      }
    },
    input(input: SurfaceHumanInput, leaseId?: string, frameUrl?: string) {
      if (!canControl || !leaseId || view.ownedLeaseId !== leaseId) return false;
      const positional =
        ("x" in input && input.x !== undefined && input.y !== undefined) || input.type === "swipe";
      const videoActive = Boolean(view.media?.hasVideo);
      let outgoing: SurfaceHumanInput = input;
      let useEpoch = positional;
      if (positional) {
        let validPosition = true;
        if (videoActive) {
          const media = view.media;
          const source = view.surface ?? initial;
          const width = media?.width;
          const height = media?.height;
          validPosition =
            Boolean(media?.ready) &&
            media?.generation === generation &&
            typeof width === "number" &&
            width > 0 &&
            typeof height === "number" &&
            height > 0 &&
            surfaceFrameFits({ width, height }, source, source.kind !== "desktop");
        } else {
          const frame = view.frame;
          validPosition =
            Boolean(frame?.decoded) &&
            Boolean(frame?.coordinatesReady) &&
            frame?.generation === generation &&
            frame?.url === frameUrl;
        }
        if (!validPosition) {
          if (input.type === "up") {
            // Never strand a pressed mouse button if geometry or frame updated mid-drag.
            outgoing = { type: "up", ...(input.button && { button: input.button }) };
            useEpoch = false;
          } else {
            return false;
          }
        }
      }
      if (outgoing.type === "text" && outgoing.text.length > 16_384) {
        update({ error: uiText("remoteTextIsLimitedTo16384") });
        return false;
      }
      const epoch = useEpoch
        ? videoActive
          ? (view.geometryEpoch ?? view.surface?.geometryEpoch)
          : view.frame?.geometryEpoch
        : undefined;
      const sent = watch.input(leaseId, outgoing, epoch);
      if (sent && canPoll()) {
        fastPollUntil = Date.now() + FAST_SNAPSHOT_WINDOW_MS;
        if (snapshotRequest === undefined) schedulePoll(0);
      }
      return sent;
    },
    snapshot() {
      sendSnapshot(true);
    },
    takeOver() {
      if (canControl && view.tier && view.takeoverAllowed) watch.takeOver();
    },
    handBack() {
      if (canControl) watch.handBack();
    },
    stop() {
      if (canControl && view.connected) watch.stop();
    },
    close() {
      if (stopped) return;
      stopped = true;
      stopPolling();
      clearInFlight();
      clearTimeout(leaseTimer);
      releaseFrame();
      watch.close();
    },
  };
}

export function useLiveSurface(
  surface: SurfaceInfo,
  transport: SurfaceTransport,
  open: boolean,
  canControl: boolean,
  workspaceId?: string,
) {
  const { hostId, id: surfaceId, available } = surface;
  const scope = useMemo(
    () =>
      open && available ? { hostId, surfaceId, transport, canControl, workspaceId } : undefined,
    [open, available, hostId, surfaceId, transport, canControl, workspaceId],
  );
  const initial = useRef(surface);
  initial.current = surface;
  const current = useRef<{ scope: Scope; session: ReturnType<typeof openSurface> } | null>(null);
  const [snapshot, setSnapshot] = useState<{ scope: Scope; view: View }>();

  useEffect(() => {
    if (!scope) return;
    const start = () => {
      if (current.current || document.visibilityState === "hidden") return;
      const session = openSurface(scope, initial.current, (view) => setSnapshot({ scope, view }));
      current.current = { scope, session };
    };
    function pause() {
      const live = current.current;
      current.current = null;
      live?.session.close();
    }
    function hide() {
      pause();
      setSnapshot(undefined);
    }
    function visibilityChanged() {
      if (document.visibilityState === "hidden") hide();
      else start();
    }
    start();
    document.addEventListener("visibilitychange", visibilityChanged);
    window.addEventListener("pagehide", hide, true);
    window.addEventListener("pageshow", start);
    return () => {
      document.removeEventListener("visibilitychange", visibilityChanged);
      window.removeEventListener("pagehide", hide, true);
      window.removeEventListener("pageshow", start);
      pause();
    };
  }, [scope]);

  const session = () => {
    const live = current.current;
    if (live && live.scope === scope) return live.session;
  };
  const view = scope && snapshot?.scope === scope ? snapshot.view : undefined;
  return {
    ...view,
    surface: view?.surface ?? surface,
    imageLoaded: (url: string, width: number, height: number) =>
      session()?.imageLoaded(url, width, height),
    videoReady: (stream: MediaStream, width: number, height: number) =>
      session()?.videoReady(stream, width, height),
    sendInput: (input: SurfaceHumanInput, leaseId?: string, frameUrl?: string) =>
      session()?.input(input, leaseId, frameUrl) ?? false,
    takeOver: () => session()?.takeOver(),
    handBack: () => session()?.handBack(),
    stop: () => session()?.stop(),
    requestSnapshot: () => session()?.snapshot(),
    setViewport: (viewport?: SurfaceViewport) => session()?.viewport(viewport),
  };
}
