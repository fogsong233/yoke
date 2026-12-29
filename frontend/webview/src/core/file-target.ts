import { kernel } from "agent-team-wire/kernel/runtime";
import { DRIVE, folderPath } from "./file-path";
import type { FileTarget } from "agent-team-wire/protocol/shares";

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

export function isWindowsAbsPath(p: string): boolean {
  const norm = folderPath(p);
  return DRIVE.test(norm) || norm.startsWith("//");
}

export function isPosixAbsPath(p: string): boolean {
  return p.startsWith("/") && !isWindowsAbsPath(p);
}

export function isAbsolutePath(p: string): boolean {
  return isWindowsAbsPath(p) || isPosixAbsPath(p);
}

export function sameOsStyle(pathA: string, pathB: string): boolean {
  return (
    (isWindowsAbsPath(pathA) && isWindowsAbsPath(pathB)) ||
    (isPosixAbsPath(pathA) && isPosixAbsPath(pathB))
  );
}

function normalizePrefix(path: string): { norm: string; isWindows: boolean } {
  const folded = folderPath(path);
  const isWindows = DRIVE.test(folded) || folded.startsWith("//");
  const stripped = folded.replace(/\/+$/, "");
  const norm = stripped || (folded.startsWith("/") ? "/" : "");
  return { norm: isWindows ? norm.toLowerCase() : norm, isWindows };
}

export function pathContains(root: string, target: string): boolean {
  if (!root || !target) return false;
  if ((isAbsolutePath(root) || isAbsolutePath(target)) && !sameOsStyle(root, target)) return false;
  const r = normalizePrefix(root);
  const t = normalizePrefix(target);
  if (t.norm === r.norm) return true;
  const prefix = r.norm.endsWith("/") ? r.norm : r.norm + "/";
  return t.norm.startsWith(prefix);
}

export interface WorkspaceLike {
  id: string;
  hostId: string;
  cwd: string;
  task?: boolean;
  archivedAt?: number | null;
  projectLink?: { projectId: string; role: string };
}

export interface ProjectLike {
  id: string;
  hostId?: string;
  root: string;
  leadWorkspaceId: string | null;
}

export interface HostLike {
  id: string;
  connected: boolean;
}

export type CrossDeviceFileOwner =
  { kind: "workspace"; workspaceId: string } | { kind: "unavailable"; reason: string };

function rankCompare(a: number[], b: number[]): number {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return b[i] - a[i];
  }
  return 0;
}

function pickBest<T>(items: readonly T[], score: (item: T) => number[]): T | undefined {
  let best: T | undefined;
  let bestScore: number[] | undefined;
  for (const item of items) {
    const current = score(item);
    if (!bestScore || rankCompare(current, bestScore) < 0) {
      best = item;
      bestScore = current;
    }
  }
  return best;
}

export function resolveCrossDeviceFileOwner({
  refPath,
  sourceWsId,
  workspaces,
  projects,
  hosts,
}: {
  refPath: string;
  sourceWsId: string;
  workspaces: readonly WorkspaceLike[];
  projects: readonly ProjectLike[];
  hosts: readonly HostLike[];
}): CrossDeviceFileOwner {
  const source = workspaces.find((w) => w.id === sourceWsId);
  const sourceProjectId = source?.projectLink?.projectId;
  const isOnline = (hostId: string | undefined) =>
    hosts.find((h) => h.id === hostId)?.connected !== false;
  const dirWorkspaces = workspaces.filter((w) => !w.task && !!w.cwd);

  const rank = (w: WorkspaceLike) =>
    kernel().workspaceRank(
      Number(isOnline(w.hostId)),
      Number(w.archivedAt != null),
      Number(!!sourceProjectId && w.projectLink?.projectId === sourceProjectId),
      Number(!!source && w.hostId === source.hostId),
      normalizePrefix(w.cwd).norm.length,
      Number(w.id === sourceWsId),
    );
  if (isAbsolutePath(refPath)) {
    // Keep the open conversation pinned. resolveFileTarget selects its deepest transfer root.
    if (
      source &&
      !source.task &&
      source.cwd &&
      pathContains(source.cwd, refPath) &&
      isOnline(source.hostId)
    ) {
      return { kind: "workspace", workspaceId: source.id };
    }

    const containing = dirWorkspaces.filter((w) => pathContains(w.cwd, refPath));
    const bestContaining = pickBest(containing, (w) => [rank(w)]);
    if (bestContaining) return { kind: "workspace", workspaceId: bestContaining.id };

    const matchingProjects = projects.filter((p) => !!p.root && pathContains(p.root, refPath));
    const projectCandidates: Array<{ workspace: WorkspaceLike; project: ProjectLike }> = [];
    for (const project of matchingProjects) {
      for (const w of dirWorkspaces) {
        if (
          (w.projectLink?.projectId === project.id || w.id === project.leadWorkspaceId) &&
          sameOsStyle(refPath, w.cwd)
        ) {
          projectCandidates.push({ workspace: w, project });
        }
      }
    }
    const bestProjectMatch = pickBest(projectCandidates, ({ workspace: w, project: p }) => [
      Number(isOnline(w.hostId)),
      Number(w.archivedAt == null),
      Number(w.id === p.leadWorkspaceId || w.projectLink?.role === "lead"),
      normalizePrefix(p.root).norm.length,
      Number(!!p.hostId && w.hostId === p.hostId),
      Number(!!source && w.hostId === source.hostId),
    ]);
    if (bestProjectMatch) {
      return { kind: "workspace", workspaceId: bestProjectMatch.workspace.id };
    }

    const local =
      source && !source.task && source.cwd && sameOsStyle(refPath, source.cwd) ? source : undefined;
    if (local && isOnline(local.hostId)) return { kind: "workspace", workspaceId: local.id };

    const sameStyle = dirWorkspaces.filter(
      (w) => isOnline(w.hostId) && sameOsStyle(refPath, w.cwd),
    );
    const bestSameStyle = pickBest(sameStyle, (w) => [rank(w)]) ?? local;
    if (bestSameStyle) return { kind: "workspace", workspaceId: bestSameStyle.id };

    return { kind: "unavailable", reason: "No online directory workspace can open this path." };
  }

  if (source && !source.task && source.cwd) {
    return { kind: "workspace", workspaceId: source.id };
  }

  if (sourceProjectId) {
    const project = projects.find((p) => p.id === sourceProjectId);
    const siblings = dirWorkspaces.filter(
      (w) => w.projectLink?.projectId === sourceProjectId || w.id === project?.leadWorkspaceId,
    );
    const bestSibling = pickBest(siblings, (w) => [
      Number(isOnline(w.hostId)),
      Number(w.archivedAt == null),
      Number(w.projectLink?.role === "lead" || w.id === project?.leadWorkspaceId),
      Number(!!source && w.hostId === source.hostId),
    ]);
    if (bestSibling) return { kind: "workspace", workspaceId: bestSibling.id };
  }

  return { kind: "unavailable", reason: "The file browser needs a directory workspace." };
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
    .filter((r) => r.hostId === hostId && pathContains(r.path, full))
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
