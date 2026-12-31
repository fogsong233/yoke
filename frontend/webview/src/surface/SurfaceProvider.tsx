import { useEffect, useMemo, useState, type ReactNode } from "react";
import { peerId } from "yoke-wire/transport/pooled-client";
import { connectSurfacePeer } from "../transport/browser-peer-pool";
import { SurfaceContext } from "./surface-context";
import { detectLocalNode } from "./local-node";
import { createSurfaceTransport, type SurfaceCenter } from "./transport";
import type { SurfaceInfo } from "./types";
import { isSurfaceInfo } from "./wire";

function key(surface: SurfaceInfo) {
  return JSON.stringify([surface.hostId, surface.id]);
}

function update(current: SurfaceInfo[], next: SurfaceInfo) {
  const before = current.find((surface) => key(surface) === key(next));
  if (
    typeof before?.geometryEpoch === "number" &&
    typeof next.geometryEpoch === "number" &&
    next.geometryEpoch < before.geometryEpoch &&
    before.available
  )
    return current;
  return before
    ? current.map((surface) => (surface === before ? next : surface))
    : [...current, next];
}

function packet(
  raw: unknown,
):
  | { type: "surface_list"; surfaces: SurfaceInfo[] }
  | { type: "surface_state"; surface: SurfaceInfo }
  | undefined {
  if (!raw || typeof raw !== "object" || !("type" in raw)) return;
  if (raw.type === "surface_list" && "surfaces" in raw && Array.isArray(raw.surfaces))
    return { type: raw.type, surfaces: (raw.surfaces as unknown[]).filter(isSurfaceInfo) };
  if (raw.type === "surface_state" && "surface" in raw && isSurfaceInfo(raw.surface))
    return { type: raw.type, surface: raw.surface };
}

export function SurfaceProvider({
  center,
  workspace,
  permissions,
  children,
}: {
  center?: SurfaceCenter;
  workspace?: import("../state/useServer").Workspace;
  permissions?: import("yoke-wire/protocol/permissions").PermissionsState;
  children: ReactNode;
}) {
  const [remote, setRemote] = useState<SurfaceInfo[]>([]);
  const [local, setLocal] = useState<SurfaceInfo[]>([]);
  const transport = useMemo(
    () => center && createSurfaceTransport({ center, connectPeer: connectSurfacePeer }),
    [center],
  );
  useEffect(() => {
    if (!center) return;
    function list(online: boolean) {
      if (!online) setRemote([]);
      else
        center!.request({ type: "surface_list", includeStandby: true }, (raw) => {
          const message = packet(raw);
          if (message?.type === "surface_list") setRemote(message.surfaces);
        });
    }
    const off = center.subscribe((raw) => {
      const message = packet(raw);
      if (message?.type === "surface_state")
        setRemote((current) => update(current, message.surface));
    }, list);
    list(center.connected());
    return off;
  }, [center]);
  useEffect(() => {
    const node = detectLocalNode();
    const bridge = node?.bridge;
    if (!bridge) return;
    let request: string | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function list() {
      clearTimeout(timer);
      request = peerId();
      try {
        bridge!.postMessage(
          JSON.stringify({ type: "surface_list", hostId: node!.hostId, requestId: request }),
        );
        if (request) timer = setTimeout(list, 2500);
      } catch {
        setLocal([]);
      }
    }
    const stop = bridge.onMessage((raw) => {
      if (typeof raw !== "string") return;
      try {
        const body = JSON.parse(raw) as { requestId?: unknown };
        const message = packet(body);
        if (message?.type === "surface_list" && request && body.requestId === request) {
          request = undefined;
          clearTimeout(timer);
          setLocal(message.surfaces.filter((surface) => surface.hostId === node?.hostId));
        }
        if (message?.type === "surface_state" && message.surface.hostId === node?.hostId)
          setLocal((current) => update(current, message.surface));
      } catch {
        return;
      }
    });
    const lost = bridge.onDisconnect?.(() => {
      clearTimeout(timer);
      setLocal([]);
    });
    list();
    window.addEventListener("pageshow", list);
    return () => {
      stop();
      lost?.();
      clearTimeout(timer);
      window.removeEventListener("pageshow", list);
    };
  }, []);
  const value = useMemo(() => {
    const merged = new Map(remote.map((surface) => [key(surface), surface]));
    for (const surface of local) merged.set(key(surface), surface);
    const entries = [...merged.values()];
    return {
      center,
      workspace,
      permissions,
      transport,
      surfaces: entries.filter((surface) => surface.available && !surface.standby),
      standby: entries.filter((surface) => surface.standby),
    };
  }, [local, remote, transport, workspace, center, permissions]);
  return <SurfaceContext.Provider value={value}>{children}</SurfaceContext.Provider>;
}
