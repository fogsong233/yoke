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

interface View {
  tier?: SurfaceRouteTier;
  local?: boolean;
  connected?: boolean;
  waitingForControlState?: boolean;
  offline?: boolean;
  surface?: SurfaceInfo;
  mode?: SurfaceControlMode;
  ownedLeaseId?: string;
  takeoverAllowed?: boolean;
  secondsLeft?: number;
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
    update({ frame: undefined, overlay: undefined, snapshotError: undefined });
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
        if (event.operation === "surface_snapshot")
          update({ snapshotError: "未能获取快照，请刷新后重试。" });
        break;
      case "disconnected":
        invalidateFrame();
        update({ connected: false, offline: true, tier: undefined, local: undefined });
        break;
      case "route":
        update({ connected: true, tier: event.tier, local: event.local, offline: false });
        break;
      case "connected":
        update({ connected: true, offline: false });
        break;
      case "state": {
        const source = view.surface ?? initial;
        const { surface } = event;
        if (
          !surface.available ||
          source.width !== surface.width ||
          source.height !== surface.height
        )
          invalidateFrame();
        update({ surface });
        break;
      }
      case "frame-invalidated":
        invalidateFrame();
        break;
      case "frame": {
        const source = view.surface ?? initial;
        if (!source.available || !surfaceFrameFits(event.meta, source)) break;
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
    imageLoaded(url: string, width: number, height: number) {
      const frame = view.frame;
      if (stopped || !frame || frame.url !== url || frame.generation !== generation) return;
      if (width > 0 && height > 0 && width === frame.meta.width && height === frame.meta.height)
        update({ frame: { ...frame, decoded: true } });
      else invalidateFrame();
    },
    input(input: SurfaceHumanInput, leaseId?: string, frameUrl?: string) {
      if (!canControl || !leaseId || view.ownedLeaseId !== leaseId) return false;
      const positional = "x" in input || input.type === "swipe";
      if (positional) {
        const frame = view.frame;
        if (
          !frame?.decoded ||
          !frame.coordinatesReady ||
          frame.generation !== generation ||
          frame.url !== frameUrl
        )
          return false;
      }
      if (input.type === "text" && input.text.length > 16_384) {
        update({ error: "远程文字最多可发送 16384 个字符。" });
        return false;
      }
      return watch.input(leaseId, input, positional ? view.frame?.geometryEpoch : undefined);
    },
    snapshot() {
      if (view.tier === "server" && !watch.snapshot())
        update({ snapshotError: "快照请求发送失败。" });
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
    sendInput: (input: SurfaceHumanInput, leaseId?: string, frameUrl?: string) =>
      session()?.input(input, leaseId, frameUrl) ?? false,
    takeOver: () => session()?.takeOver(),
    handBack: () => session()?.handBack(),
    stop: () => session()?.stop(),
    requestSnapshot: () => session()?.snapshot(),
  };
}
