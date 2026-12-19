import { useEffect, useMemo, useRef, useState } from "react";
import type { SurfaceTransport } from "./transport";
import { surfaceFrameFits } from "./wire";
import type {
  SurfaceAction,
  SurfaceControlMode,
  SurfaceEvent,
  SurfaceFrameMeta,
  SurfaceHumanInput,
  SurfaceInfo,
  SurfaceLease,
  SurfaceRouteTier,
} from "./types";

const leaseTtlMs = 60_000;
const controlConfirmationMs = 35_000;

type Frame = Extract<SurfaceEvent, { type: "frame" }>;

interface View {
  tier?: SurfaceRouteTier;
  connected?: boolean;
  waitingForControlState?: boolean;
  offline?: boolean;
  surface?: SurfaceInfo;
  mode?: SurfaceControlMode;
  lease?: SurfaceLease;
  ownedLeaseId?: string;
  secondsLeft?: number;
  frame?: { meta: SurfaceFrameMeta; url: string };
  overlay?: Extract<SurfaceEvent, { type: "overlay" }>;
  pending?: "takeover" | "handoff" | "stop";
  error?: string;
}

interface Scope {
  hostId: string;
  surfaceId: string;
  transport: SurfaceTransport;
  workspaceId?: string;
  canControl: boolean;
}

type Pending =
  | { kind: "takeover"; previous?: string }
  | { kind: "handoff"; releasing: string }
  | { kind: "handoff"; granting: true }
  | { kind: "stop" };

function openSurface(scope: Scope, initial: SurfaceInfo, publish: (view: View) => void) {
  const { hostId, surfaceId, transport, workspaceId, canControl } = scope;
  let view: View = {};
  let stopped = false;
  let pending: Pending | undefined;
  let nextFrame: Frame | undefined;
  let pendingTimer: ReturnType<typeof setTimeout> | undefined;
  let leaseTimer: ReturnType<typeof setTimeout> | undefined;
  function update(changes: View) {
    view = { ...view, ...changes };
    publish(view);
  }

  function send(action: SurfaceAction) {
    return watch.send(action);
  }

  function setPending(next?: Pending) {
    clearTimeout(pendingTimer);
    pending = next;
    update({ pending: next?.kind });
    if (next)
      pendingTimer = setTimeout(() => {
        setPending();
        update({ error: "设备尚未确认控制权变更。" });
      }, controlConfirmationMs);
  }

  function setLease(
    lease?: SurfaceLease,
    ownedLeaseId?: string,
    mode: SurfaceControlMode = lease?.holder ?? "idle",
  ) {
    clearTimeout(leaseTimer);
    const remaining = lease ? lease.expiresAt - Date.now() : 0;
    if (!lease || remaining <= 0 || remaining > 5 * 60_000) {
      update({
        mode: lease ? "idle" : mode,
        lease: undefined,
        ownedLeaseId: undefined,
        secondsLeft: undefined,
      });
      return;
    }
    update({ mode, lease, ownedLeaseId, secondsLeft: Math.ceil(remaining / 1000) });
    leaseTimer = setTimeout(() => setLease(lease, ownedLeaseId), ((remaining - 1) % 1000) + 1);
  }

  function humanLease() {
    const lease = view.lease;
    if (
      canControl &&
      view.tier &&
      view.surface?.available !== false &&
      !pending &&
      lease?.holder === "human" &&
      lease.leaseId === view.ownedLeaseId &&
      lease.expiresAt > Date.now()
    )
      return lease;
  }

  function releaseFrame() {
    if (view.frame) URL.revokeObjectURL(view.frame.url);
  }

  function showFrame({ meta, bytes }: Frame) {
    nextFrame = undefined;
    const url = URL.createObjectURL(new Blob([bytes], { type: meta.mime }));
    releaseFrame();
    update({ frame: { meta, url } });
  }

  function grant(holder: SurfaceLease["holder"]) {
    if (!send({ type: "surface_lease_grant", holder, workspaceId, ttlMs: leaseTtlMs })) {
      setPending();
      update({ error: "控制请求发送失败。" });
    }
  }

  function stateChanged(surface: SurfaceInfo) {
    const previous = view.surface ?? initial;
    if (
      !surface.available ||
      surface.width !== previous.width ||
      surface.height !== previous.height
    ) {
      releaseFrame();
      update({ frame: undefined, overlay: undefined });
    }
    update({ surface });
    if (!surface.available) {
      nextFrame = undefined;
      setPending();
      setLease();
      return;
    }
    if (nextFrame && surfaceFrameFits(nextFrame.meta, surface)) showFrame(nextFrame);
    const announced = surface.lease;
    const lease = announced && announced.expiresAt > Date.now() ? announced : undefined;
    const mode = announced && !lease ? "idle" : surface.controlMode;
    if (pending?.kind === "stop") {
      if (mode === "idle") setPending();
      else return;
    }
    if (pending?.kind === "handoff" && "releasing" in pending) {
      if (lease?.leaseId === pending.releasing) return;
      if (mode === "idle" && surface.available) {
        setPending({ kind: "handoff", granting: true });
        grant("ai");
        return;
      }
      setPending();
    }
    let owned = lease?.leaseId === view.ownedLeaseId ? view.ownedLeaseId : undefined;
    if (
      pending?.kind === "takeover" &&
      lease?.holder === "human" &&
      lease.leaseId !== pending.previous &&
      lease.workspaceId === workspaceId
    ) {
      owned = lease.leaseId;
      setPending();
    } else if (pending?.kind === "handoff" && lease?.holder === "ai") {
      setPending();
    }
    setLease(lease, owned, mode);
  }

  function receive(event: SurfaceEvent) {
    if (stopped) return;
    switch (event.type) {
      case "disconnected": {
        const lease = humanLease();
        nextFrame = undefined;
        clearTimeout(leaseTimer);
        setPending();
        releaseFrame();
        view = { offline: true };
        publish(view);
        if (lease)
          send({ type: "surface_lease_revoke", leaseId: lease.leaseId, reason: "disconnected" });
        break;
      }
      case "route":
        update({ connected: true, tier: event.tier, offline: false });
        break;
      case "connected":
        update({ connected: true, offline: false });
        break;
      case "control-sync":
        update({ waitingForControlState: event.waiting });
        break;
      case "listed":
        break;
      case "state":
        stateChanged(event.surface);
        break;
      case "frame": {
        const source = view.surface ?? initial;
        if (!source.available) break;
        if (surfaceFrameFits(event.meta, source)) showFrame(event);
        else {
          nextFrame = event;
          releaseFrame();
          update({ frame: undefined, overlay: undefined });
        }
        break;
      }
      case "overlay":
        if (view.surface?.available !== false) update({ overlay: event });
        break;
    }
  }

  setLease(initial.lease, undefined, initial.controlMode);
  const watch = transport.watch({ hostId, surfaceId }, receive);

  return {
    input(input: SurfaceHumanInput, expectedLeaseId?: string) {
      const lease = humanLease();
      if (!lease || (expectedLeaseId !== undefined && expectedLeaseId !== lease.leaseId))
        return false;
      if (input.type === "text" && input.text.length > 16_384) {
        update({ error: "远程文字最多可发送 16384 个字符。" });
        return false;
      }
      return send({ type: "surface_human_input", leaseId: lease.leaseId, input });
    },
    snapshot() {
      if (view.tier === "server" && !send({ type: "surface_snapshot" }))
        update({ error: "快照请求发送失败。" });
    },
    takeOver() {
      if (
        !canControl ||
        !view.tier ||
        view.waitingForControlState ||
        pending ||
        humanLease() ||
        view.surface?.available === false
      )
        return;
      update({ error: undefined });
      const previous = view.surface ? view.surface.lease : initial.lease;
      setPending({ kind: "takeover", previous: previous?.leaseId });
      grant("human");
    },
    handBack() {
      const lease = humanLease();
      if (!lease) return;
      update({ error: undefined });
      setPending({ kind: "handoff", releasing: lease.leaseId });
      setLease();
      if (!send({ type: "surface_lease_revoke", leaseId: lease.leaseId, reason: "hand-back" })) {
        setPending();
        update({ error: "交回请求发送失败。" });
      }
    },
    stop() {
      if (!canControl || !view.connected) return;
      update({ error: undefined });
      setPending({ kind: "stop" });
      setLease();
      if (!send({ type: "surface_lease_revoke", reason: "emergency-stop" })) {
        setPending();
        update({ error: "急停指令发送失败。" });
      }
    },
    close() {
      if (stopped) return;
      const lease = humanLease();
      stopped = true;
      nextFrame = undefined;
      clearTimeout(leaseTimer);
      clearTimeout(pendingTimer);
      releaseFrame();
      if (lease)
        send({ type: "surface_lease_revoke", leaseId: lease.leaseId, reason: "preview-closed" });
      watch.close({ cancelPendingTakeover: pending?.kind === "takeover" });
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
    sendInput: (input: SurfaceHumanInput, leaseId?: string) =>
      session()?.input(input, leaseId) ?? false,
    takeOver: () => session()?.takeOver(),
    handBack: () => session()?.handBack(),
    stop: () => session()?.stop(),
    requestSnapshot: () => session()?.snapshot(),
  };
}
