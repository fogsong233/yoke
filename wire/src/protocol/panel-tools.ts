import type { z } from "zod";

export interface PanelTool {
  transient?: boolean;
  grantId?: string;
  imageResult?: boolean;
  name: string;
  description: string;
  shape: z.ZodRawShape;
  handler: (args: Record<string, unknown>) => Promise<string>;
  // Refused to the session's subagents, which inherit its tools, with this
  // as the reason: the call speaks for the session itself.
  subagentRefusal?: string;
}

export interface PanelToolset {
  workerReporting?: boolean;
  instructions: string;
  tools: PanelTool[];
}
