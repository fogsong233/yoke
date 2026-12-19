import { createContext } from "react";
import type { SurfaceTransport } from "./transport";
import type { SurfaceInfo } from "./types";

export const SurfaceContext = createContext<{
  transport?: SurfaceTransport;
  surfaces: SurfaceInfo[];
}>({ surfaces: [] });
