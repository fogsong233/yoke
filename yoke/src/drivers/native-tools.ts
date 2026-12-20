import type { z } from "zod";

export interface NativeTool {
  name: string;
  description: string;
  shape: z.ZodRawShape;
  handler(args: Record<string, unknown>): Promise<string>;
  subagentRefusal?: string;
}

export interface NativeToolset {
  workerReporting?: boolean;
  instructions: string;
  tools: NativeTool[];
}
