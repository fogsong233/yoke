import { folderPath } from "../core/file-path";
import type { FileTarget } from "../../../service/src/protocol/shares";

export function fileQuery(target: FileTarget) {
  return typeof target === "string"
    ? "ws=" + encodeURIComponent(target)
    : new URLSearchParams({
        device: target.device,
        share: target.share,
        version: target.version,
        ...(target.revision && { revision: target.revision }),
      }).toString();
}

// A folder to start browsing from: the workspace's, or for a project each
// session's (the repository and its worktrees).
export interface FileRoot {
  label: string;
  path: string;
  hostId?: string;
  wsId?: string;
}

export function resolveFileTarget({
  path,
  roots,
  hostId,
  wsId,
}: {
  path: string;
  roots: FileRoot[];
  hostId?: string;
  wsId: string;
}): {
  root: FileRoot | undefined;
  dir: string;
  ws: string;
  path: string;
  canUpload: boolean;
} {
  const full = folderPath(path);
  // Worktrees usually live inside the repository: the deepest folder wins.
  const root = roots
    .filter((r) => {
      if (r.hostId !== hostId) return false;
      const folder = folderPath(r.path);
      return full === folder || full.startsWith(folder.endsWith("/") ? folder : folder + "/");
    })
    .reduce<FileRoot | undefined>(
      (a, r) => (a && a.path.length >= r.path.length ? a : r),
      undefined,
    );
  const dir = root?.path ?? ".";
  const relative = full.slice(folderPath(dir).length).replace(/^\//, "");
  const canUpload = !!root && !relative.split("/").some((part) => part === ".." || part === ".");
  return {
    root,
    dir,
    ws: root?.wsId ?? wsId,
    path: canUpload ? relative || "." : full,
    canUpload,
  };
}
