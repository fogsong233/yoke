export { RAW_LIMIT } from "../kernel/bindings";
export const RAW_TOO_LARGE = "Files of 10 MB or more require a peer download.";
export const RAW_CHUNK_LIMIT = 2 * 1024 * 1024;
export const PDF_RAW_LIMIT = 256 * 1024 * 1024;

export interface FileRange {
  start: number;
  end: number;
}

export interface FileQuery {
  cwd: string;
  project: boolean;
  op: string;
  query: Record<string, string>;
  base?: string | null;
  line?: number;
  range?: FileRange;
  head?: boolean;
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
  | {
      kind: "text";
      path: string;
      size: number;
      content: string;
      truncated: boolean;
      mtimeMs?: number;
      etag?: string;
    }
  | { kind: "image" | "binary"; path: string; size: number; mtimeMs?: number; etag?: string };

export function fileEtag(size: number, mtimeMs: number): string {
  return `W/"${size}-${Math.trunc(mtimeMs)}"`;
}

export function isPdfBytes(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length, 1024) - 5;
  for (let i = 0; i <= limit; i++) {
    if (
      bytes[i] === 0x25 &&
      bytes[i + 1] === 0x50 &&
      bytes[i + 2] === 0x44 &&
      bytes[i + 3] === 0x46 &&
      bytes[i + 4] === 0x2d
    ) {
      return true;
    }
  }
  return false;
}

export function parseByteRange(
  header: string | null | undefined,
  size: number,
  maxChunk = RAW_CHUNK_LIMIT,
): FileRange | "unsatisfiable" | null {
  if (!header) return null;
  const trimmed = header.trim();
  const match = /^bytes=([^,]+)$/i.exec(trimmed);
  if (!match) return null;
  const spec = match[1].trim();
  const parts = /^(\d*)-(\d*)$/.exec(spec);
  if (!parts || (!parts[1] && !parts[2])) return null;
  if (!Number.isSafeInteger(size) || size < 0) return "unsatisfiable";
  if (size === 0) return "unsatisfiable";
  const cap = Math.max(1, Math.min(maxChunk, RAW_CHUNK_LIMIT));
  if (!parts[1]) {
    const suffix = Number(parts[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return "unsatisfiable";
    const length = Math.min(suffix, size, cap);
    return { start: size - length, end: size - 1 };
  }
  const start = Number(parts[1]);
  if (!Number.isSafeInteger(start) || start < 0 || start >= size) return "unsatisfiable";
  if (!parts[2]) {
    return { start, end: Math.min(size - 1, start + cap - 1) };
  }
  const requestedEnd = Number(parts[2]);
  if (!Number.isSafeInteger(requestedEnd) || requestedEnd < start) return "unsatisfiable";
  return { start, end: Math.min(requestedEnd, size - 1, start + cap - 1) };
}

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
