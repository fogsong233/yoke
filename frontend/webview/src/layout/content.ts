import { z } from "zod";

export type Trace = {
  id: string;
  title: string;
  command?: string;
  input?: string;
  output: string;
  exitCode?: number;
  durationMs?: number;
  error?: boolean;
};

// Only these references can be restored. In particular, never save search results,
// trace output, plugin state, file contents or surface leases with the layout.
const text = z.string().max(4096);
export const panelName = z.enum(["projects", "files", "changes", "sessions"]);
export type PanelName = z.infer<typeof panelName>;
export const reference = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("panel"), panel: panelName }),
  z.object({ kind: z.literal("chat"), owner: text }),
  z.object({ kind: z.literal("board"), projectId: text }),
  z.object({ kind: z.literal("screen"), hostId: text, surfaceId: text.optional(), title: text }),
  z.object({ kind: z.literal("plugin"), owner: text, viewId: text, title: text }),
  z.object({ kind: z.literal("devices") }),
  z.object({ kind: z.literal("tasks") }),
  z.object({
    kind: z.literal("file"),
    owner: text,
    ref: z.object({ path: text, line: z.number().optional(), endLine: z.number().optional() }),
  }),
  z.object({
    kind: z.literal("diff"),
    owner: text,
    dir: text,
    changes: z.object({ top: text, against: text }),
    file: z.object({
      path: text,
      oldPath: text.optional(),
      added: z.number().nullable(),
      removed: z.number().nullable(),
      status: z.enum(["added", "modified", "deleted", "renamed", "untracked"]),
    }),
  }),
]);

export type Content =
  | z.infer<typeof reference>
  | { kind: "trace"; trace: Trace }
  | { kind: "search"; requestId: number };

export type Tab = Content & { id: string; pinned?: boolean; hidden?: boolean };

export function matches(a: Content, b: Content) {
  switch (a.kind) {
    case "panel":
      return b.kind === "panel" && a.panel === b.panel;
    case "chat":
      return b.kind === a.kind && a.owner === b.owner;
    case "board":
      return b.kind === a.kind && a.projectId === b.projectId;
    case "screen":
      return b.kind === a.kind && a.hostId === b.hostId && a.surfaceId === b.surfaceId;
    case "plugin":
      return b.kind === a.kind && a.owner === b.owner && a.viewId === b.viewId;
    case "file":
      return b.kind === a.kind && a.owner === b.owner && a.ref.path === b.ref.path;
    case "diff":
      return (
        b.kind === a.kind && a.owner === b.owner && a.dir === b.dir && a.file.path === b.file.path
      );
    case "trace":
      return b.kind === a.kind && a.trace.id === b.trace.id;
    case "devices":
    case "tasks":
    case "search":
      return b.kind === a.kind;
  }
}
