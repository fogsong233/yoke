import { useContext, useState, type ReactNode } from "react";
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
  defaultOpen,
  activation = 0,
}: {
  hostId?: string;
  surfaceId?: string;
  workspaceId?: string;
  outsideHosts?: readonly { id: string }[];
  empty?: ReactNode;
  kind?: SurfaceKind;
  defaultOpen?: boolean;
  activation?: number;
}) {
  const { surfaces, standby = [], transport } = useContext(SurfaceContext);
  const [closedAt, setClosedAt] = useState<number>();
  const targeted = defaultOpen && surfaceId;
  const candidates = targeted ? [...surfaces, ...standby] : surfaces;
  const visible = candidates.filter(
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
          surface={surface.standby ? { ...surface, available: true } : surface}
          transport={transport}
          workspaceId={workspaceId}
          defaultOpen={defaultOpen}
          open={targeted ? closedAt !== activation : undefined}
          onOpenChange={targeted ? (open) => setClosedAt(open ? undefined : activation) : undefined}
          canControl
        />
      ))}
    </div>
  );
}
