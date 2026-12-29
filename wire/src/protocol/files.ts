export { RAW_LIMIT } from "../kernel/bindings";
export const RAW_TOO_LARGE = "Files of 10 MB or more require a peer download.";

export interface FileQuery {
  cwd: string;
  project: boolean;
  op: string;
  query: Record<string, string>;
  base?: string | null;
  line?: number;
}

export const TEXT_LIMIT = 1024 * 1024;
export const DIR_LIMIT = 2000;
export const IMAGE_EXTS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".svg",
  ".bmp",
  ".ico",
]);

export interface DirEntry {
  name: string;
  dir: boolean;
  size: number;
}

export type FileView =
  | { kind: "dir"; path: string; entries: DirEntry[]; truncated: boolean }
  | { kind: "text"; path: string; size: number; content: string; truncated: boolean }
  | { kind: "image" | "binary"; path: string; size: number };

export function looksBinary(head: Uint8Array): boolean {
  if (head.includes(0)) return true;
  // Mostly control bytes (other than whitespace) is not text either.
  let control = 0;
  for (const b of head) if (b < 9 || (b > 13 && b < 32)) control++;
  return head.length > 0 && control / head.length > 0.1;
}

export type ChangeStatus = "added" | "modified" | "deleted" | "renamed" | "untracked";

export interface ChangedFile {
  // From the repository's top folder.
  path: string;
  oldPath?: string;
  status: ChangeStatus;
  // Lines; null for a binary file.
  added: number | null;
  removed: number | null;
}

export interface Changes {
  // The repository (or worktree) folder.
  top: string;
  branch: string | null;
  base: string | null;
  // What the files are compared with: a commit, or HEAD without a base.
  against: string;
  files: ChangedFile[];
  truncated: boolean;
}

export interface FileDiff {
  path: string;
  // Unified, from its first hunk.
  diff: string;
  binary: boolean;
  truncated: boolean;
}
