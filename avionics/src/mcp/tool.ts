import { z } from "zod";
import { toolDefinition } from "../drivers/shared/tools";
import type { InProcessTool } from "../types";

export interface ToolSpec<Shape extends z.ZodRawShape> {
  readonly name: string;
  readonly description: string;
  readonly shape: Shape;
  readonly maxResultBytes?: number;
  readonly call: (
    input: z.output<z.ZodObject<Shape>>,
    signal: AbortSignal,
  ) => string | Promise<string>;
}

const marker = "\n[truncated]";
const markerBytes = Buffer.byteLength(marker);

function bounded(text: string, limit?: number): string {
  if (limit === undefined || Buffer.byteLength(text) <= limit) return text;
  const bytes = Buffer.allocUnsafe(limit - markerBytes);
  const { written } = new TextEncoder().encodeInto(text, bytes);
  return bytes.toString("utf8", 0, written) + marker;
}

export function defineTool<const Shape extends z.ZodRawShape>(
  spec: ToolSpec<Shape>,
): InProcessTool {
  const { maxResultBytes, call } = spec;
  if (
    maxResultBytes !== undefined &&
    (!Number.isSafeInteger(maxResultBytes) || maxResultBytes < markerBytes)
  )
    throw new RangeError(`maxResultBytes must be at least ${markerBytes}`);
  const schema = z.strictObject(spec.shape);
  return {
    ...toolDefinition(spec, schema),
    async call(input, signal) {
      signal.throwIfAborted();
      const args = await schema.safeParseAsync(input);
      signal.throwIfAborted();
      if (!args.success) throw new Error(bounded(z.prettifyError(args.error), maxResultBytes));
      const text = await call(args.data, signal);
      signal.throwIfAborted();
      return bounded(text, maxResultBytes);
    },
  };
}
