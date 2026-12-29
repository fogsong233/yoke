import { createContext } from "react";
import type { Trace } from "../layout";

export const TraceOpenContext = createContext<((trace: Trace) => void) | null>(null);
