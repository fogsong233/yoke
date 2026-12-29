import { useContext, type ReactNode } from "react";
import { LiveViewport } from "./LiveViewport";
import { SurfaceContext } from "./surface-context";
import type { SurfaceKind } from "./types";

export function useAndroidDevices() {
  const { surfaces } = useContext(SurfaceContext);
  return new Set(surfaces.filter((s) => s.kind === "android").map((s) => s.hostId));
}

export function DeviceSurfaces({
  hostId,
  surfaceId,
  workspaceId,
  outsideHosts = [],
  empty,
  kind,
}: {
  hostId?: string;
  surfaceId?: string;
  workspaceId?: string;
  outsideHosts?: readonly { id: string }[];
  empty?: ReactNode;
  kind?: SurfaceKind;
}) {
  const { surfaces, transport } = useContext(SurfaceContext);
  const visible = surfaces.filter(
    (surface) =>
      (!kind || surface.kind === kind) &&
      (!surfaceId || surface.id === surfaceId) &&
      (hostId
        ? surface.hostId === hostId
        : !outsideHosts.some((host) => host.id === surface.hostId)),
  );
  if (!transport || !visible.length) return empty ?? null;
  return (
    <div className="device-surfaces">
      {visible.map((surface) => (
        <LiveViewport
          key={JSON.stringify([surface.hostId, surface.id])}
          surface={surface}
          transport={transport}
          workspaceId={workspaceId}
          canControl
        />
      ))}
    </div>
  );
}
