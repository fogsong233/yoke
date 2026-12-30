import { createHash } from "node:crypto";
import { z } from "zod";

export interface NativeTool {
  transient?: boolean;
  grantId?: string;
  imageResult?: boolean;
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

// Use exactly the same declaration for the native panel and its MCP bridge.
// Runtime authorization and validation always use the current NativeTool.
export function toolDefinition(
  tool: Pick<NativeTool, "name" | "description" | "shape">,
  shape: z.ZodObject = z.object(tool.shape),
) {
  const { $schema: _, ...inputSchema } = z.toJSONSchema(shape);
  return { name: tool.name, description: tool.description, inputSchema };
}

export function definitionKey(definition: ReturnType<typeof toolDefinition>) {
  return createHash("sha256").update(JSON.stringify(definition)).digest("base64");
}

// A grant must be published on every relevant connection. Never infer
// authorization from a declaration inherited from a previous turn.
export function toolDefinitions(tools: readonly NativeTool[], supplied?: ReadonlySet<string>) {
  return tools.flatMap((tool) => {
    const definition = toolDefinition(tool);
    if (!tool.transient && supplied?.has(definitionKey(definition))) return [];
    return [definition];
  });
}

export function toolContent(tool: NativeTool, value: string) {
  const text = { type: "text" as const, text: value };
  if (!tool.imageResult) return [text];
  const envelope = JSON.parse(value) as { result?: { image?: string; mime?: string } };
  const blob = envelope.result;
  if (!blob?.image) return [text];
  if (
    !["image/jpeg", "image/webp", "image/png"].includes(blob.mime ?? "") ||
    typeof blob.image !== "string" ||
    !/^[a-zA-Z0-9+/]+={0,2}$/.test(blob.image)
  )
    throw Error("Invalid tool image");
  const image = { type: "image" as const, data: blob.image, mimeType: blob.mime! };
  delete blob.image;
  text.text = JSON.stringify(envelope);
  return [text, image];
}
