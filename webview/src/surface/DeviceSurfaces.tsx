import { useContext } from "react";
import { LiveViewport } from "./LiveViewport";
import { SurfaceContext } from "./surface-context";

export function DeviceSurfaces({
  hostId,
  workspaceId,
  outsideHosts = [],
}: {
  hostId?: string;
  workspaceId?: string;
  outsideHosts?: readonly { id: string }[];
}) {
  const { surfaces, transport } = useContext(SurfaceContext);
  if (!transport) return null;
  return surfaces
    .filter((surface) =>
      hostId ? surface.hostId === hostId : !outsideHosts.some((host) => host.id === surface.hostId),
    )
    .map((surface) => (
      <LiveViewport
        key={JSON.stringify([surface.hostId, surface.id])}
        surface={surface}
        transport={transport}
        workspaceId={workspaceId}
        canControl
      />
    ));
}
