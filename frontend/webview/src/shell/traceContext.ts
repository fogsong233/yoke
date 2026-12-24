import { createContext } from "react";
import type { Trace } from "./stageTabs";

export const TraceOpenContext = createContext<((trace: Trace) => void) | null>(null);
