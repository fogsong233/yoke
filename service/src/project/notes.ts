import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { PanelTool } from "./tools";
import { writePrivateFile } from "../private-files";

export function notesTool(
  dir: string,
  canWrite: boolean,
  shared?: {
    list(): string[];
    read(file: string): string;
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
      if (!file && shared) return shared.list().join("\n");
      if (!file)
        return (await fs.promises.readdir(dir, { recursive: true }))
          .filter((f) => f.endsWith(".md"))
          .map((f) => f.replaceAll(path.sep, "/"))
          .join("\n");
      if (
        typeof file !== "string" ||
        !file.endsWith(".md") ||
        file.split("/").some((part) => !part || /^[.]+$|[\\:\0]/.test(part))
      )
        throw Error("Expected relative Markdown path");
      if (shared) {
        if (typeof content === "string" && canWrite) {
          shared.write(file, content);
          return "Saved";
        }
        return shared.read(file);
      }
      let abs = dir;
      for (const part of file.split("/")) {
        abs = path.join(abs, part);
        if (fs.lstatSync(abs, { throwIfNoEntry: false })?.isSymbolicLink())
          throw Error("Linked notes are unavailable");
      }
      if (typeof content === "string" && canWrite) {
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        writePrivateFile(abs, content);
        return "Saved";
      }
      return fs.promises.readFile(abs, "utf8");
    },
  };
}
