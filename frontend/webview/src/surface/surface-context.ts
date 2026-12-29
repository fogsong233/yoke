import { createContext } from "react";
import type { SurfaceTransport } from "./transport";
import type { SurfaceInfo } from "./types";

export const SurfaceContext = createContext<{
  permissions?: import("agent-team-wire/protocol/permissions").PermissionsState;
  workspace?: import("../state/useServer").Workspace;
  center?: import("./transport").SurfaceCenter;
  transport?: SurfaceTransport;
  surfaces: SurfaceInfo[];
}>({ surfaces: [] });
