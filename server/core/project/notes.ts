import { z } from "zod";
import type { PanelTool } from "agent-team-wire/protocol/panel-tools";

export function notesTool(
  canWrite: boolean,
  shared: {
    list(): string[] | Promise<string[]>;
    read(file: string): string | Promise<string>;
    write(file: string, content: string): void;
  },
): PanelTool {
  return {
    name: "project_notes",
    description:
      "List shared project notes, read one by filename, or save a Markdown note by supplying content when permitted.",
    shape: {
      file: z.string().optional(),
      ...(canWrite ? { content: z.string().max(500000).optional() } : {}),
    },
    handler: async ({ file, content }) => {
      if (!file) return (await shared.list()).join("\n");
      if (
        typeof file !== "string" ||
        !file.endsWith(".md") ||
        file.split("/").some((part) => !part || /^[.]+$|[\\:\0]/.test(part))
      )
        throw Error("Expected relative Markdown path");
      if (typeof content === "string" && canWrite) {
        shared.write(file, content);
        return "Saved";
      }
      return shared.read(file);
    },
  };
}
