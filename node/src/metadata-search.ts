import type { BigIntStats } from "node:fs";
import { ScopedFolder } from "./scoped-folder";

type Filter = {
  name?: string;
  since?: number;
  before?: number;
  minBytes?: number;
  maxBytes?: number;
};

type Candidate = { path: string; size: number; modified: number; revision?: string };

function matcher(filter: Filter) {
  const { name = "", since, before, minBytes, maxBytes } = filter;
  if (
    typeof name !== "string" ||
    /[/\\\p{Cc}]/u.test(name) ||
    Buffer.byteLength(name) > 255 ||
    (!name.trim() && [since, before, minBytes, maxBytes].every((v) => v === undefined)) ||
    [since, before, minBytes, maxBytes].some(
      (v) => v !== undefined && (!Number.isSafeInteger(v) || v < 0),
    ) ||
    (since !== undefined && before !== undefined && since >= before) ||
    (minBytes !== undefined && maxBytes !== undefined && minBytes > maxBytes)
  )
    throw Error("Invalid search filter");
  const part = name.trim().normalize().toLowerCase();
  return (file: string, size: number, modified: number) =>
    file.normalize().toLowerCase().includes(part) &&
    (since === undefined || modified >= since) &&
    (before === undefined || modified < before) &&
    (minBytes === undefined || size >= minBytes) &&
    (maxBytes === undefined || size <= maxBytes);
}

export function allowMetadataSearch(
  configPath: string,
  root: string,
  grant: AbortSignal,
  revision?: (path: string, stat: BigIntStats) => string,
) {
  grant.throwIfAborted();
  let folder: ScopedFolder;
  try {
    folder = new ScopedFolder(configPath, root, grant, () => {
      throw Error("Folder unavailable");
    });
  } catch {
    throw Error("Folder unavailable");
  }
  return async (filter: Filter, cancel: AbortSignal) => {
    const signal = AbortSignal.any([grant, cancel]);
    signal.throwIfAborted();
    const matches = matcher(filter);
    const files: Candidate[] = [];
    let remaining = 10000,
      bytes = 64000,
      partial = false;
    async function scan(dir: string, depth: number, expected?: BigIntStats): Promise<boolean> {
      for await (const entry of folder.entries(dir, expected)) {
        signal.throwIfAborted();
        if (--remaining < 0) return false;
        if (typeof entry === "string") {
          if (entry === "unavailable") partial = true;
          continue;
        }
        const { stat, name } = entry;
        const path = dir === "." ? name : dir + "/" + name;
        if (stat.isDirectory()) {
          if (depth >= 12) partial = true;
          else if (!(await scan(path, depth + 1, stat))) return false;
          continue;
        }
        const size = Number(stat.size),
          modified = Number(stat.mtimeMs);
        if (!matches(name, size, modified)) continue;
        bytes -= Buffer.byteLength(path);
        if (files.length >= 100 || bytes < 0) return false;
        files.push({ path, size, modified, ...(revision && { revision: revision(path, stat) }) });
      }
      return true;
    }
    try {
      const complete = await scan(".", 0);
      signal.throwIfAborted();
      return { files, partial: partial || !complete };
    } catch {
      signal.throwIfAborted();
      throw Error("Folder unavailable");
    }
  };
}
