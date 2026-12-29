import { PeerFailure, TransferFailure } from "agent-team-wire/protocol/failure";
import { configurationFile } from "agent-team-wire/runtime-storage";
import { allowMetadataSearch } from "./metadata-search";
import { delegatedSearch } from "agent-team-wire/protocol/task-search";
import { createHash, randomUUID } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import * as fs from "node:fs/promises";
import path from "node:path";
import type { NodeConfig } from "agent-team-wire/config";
import type { ShareInfo, ShareRef, SharedRead } from "agent-team-wire/protocol/shares";
import type { IceProvider } from "agent-team-wire/transport/signal";
import {
  DIR_LIMIT,
  RAW_LIMIT,
  IMAGE_EXTS,
  TEXT_LIMIT,
  looksBinary,
  type DirEntry,
  type FileView,
} from "agent-team-wire/protocol/files";
import type { LocalEndpoint } from "./transfer/endpoint";
import { ScopedFolder, sameFile } from "./scoped-folder";

function revoked(reason: "denied" | "invalid_name" = "denied"): never {
  if (reason === "invalid_name") throw new TransferFailure(reason);
  throw new PeerFailure(reason, "Transfer access revoked");
}

function revision(version: string, path: string, stat: BigIntStats) {
  return createHash("sha256")
    .update([version, path, stat.dev, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs].join("\0"))
    .digest("hex");
}
function checkRevision(ref: ShareRef, path: string, stat: BigIntStats) {
  if (ref.revision && (!stat.isFile() || ref.revision !== revision(ref.version, path, stat)))
    throw new TransferFailure("stale_search");
}

type Folder = {
  info: ShareInfo;
  access: ScopedFolder;
  connection: AbortSignal;
  permission: AbortController;
};

export class DeviceShares {
  private folders = new Map<string, Folder>();
  constructor(
    private readonly base: string,
    private readonly localEndpoint: LocalEndpoint,
  ) {}

  configure(config: NodeConfig["shares"], connection: AbortSignal) {
    const next = new Map<string, Folder>();
    for (const [id, entry] of Object.entries(config ?? {})) {
      try {
        const permission = new AbortController();
        const access = new ScopedFolder(
          configurationFile(this.base, path.join),
          entry.path,
          AbortSignal.any([connection, permission.signal]),
          revoked,
        );
        const old = this.folders.get(id);
        if (old && old.connection === connection && old.access.matches(access)) {
          old.info.label = entry.label ?? id;
          next.set(id, old);
          continue;
        }
        next.set(id, {
          access,
          connection,
          permission,
          info: { id, label: entry.label ?? id, version: randomUUID() },
        });
      } catch {
        console.warn("[files] shared directory unavailable", id);
      }
    }
    for (const [id, old] of this.folders) if (next.get(id) !== old) old.permission.abort();
    this.folders = next;
  }
  list() {
    return Array.from(this.folders.values())
      .filter((f) => !f.access.scope.aborted)
      .map((f) => ({ ...f.info }));
  }
  private get(ref: ShareRef) {
    const f = this.folders.get(ref.share);
    if (!f || f.info.version !== ref.version || f.access.scope.aborted) revoked();
    return f;
  }
  private readonly searching = new Map<string, AbortController>();
  cancelSearch(grant: string) {
    this.searching.get(grant)?.abort();
  }
  async search(raw: unknown) {
    const { grant, ref, expires, filter } = delegatedSearch.parse(raw);
    const f = this.get(ref);
    const remaining = expires - Date.now();
    if (remaining <= 0 || this.searching.has(grant) || this.searching.size >= 8)
      throw Error("Search unavailable");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(remaining, 12000));
    this.searching.set(grant, controller);
    try {
      const run = allowMetadataSearch(
        f.access.configPath,
        f.access.root,
        f.access.scope,
        (path, stat) => revision(ref.version, path, stat),
      );
      await f.access.resolve(".");
      const result = await run(filter, controller.signal);
      await f.access.resolve(".");
      controller.signal.throwIfAborted();
      if (this.get(ref) !== f || Date.now() >= expires) throw Error("Search expired");
      return result;
    } finally {
      this.searching.delete(grant);
      clearTimeout(timer);
    }
  }
  endpoint(
    ref: ShareRef,
    principal: string,
    connection: AbortSignal,
    ice?: IceProvider,
    delivery?: AbortSignal,
  ) {
    const f = this.get(ref);
    return this.localEndpoint(
      this.base,
      f.access.root,
      connection,
      ice,
      f.info.version,
      principal,
      true,
      {
        scope: delivery ? AbortSignal.any([delivery, f.access.scope]) : f.access.scope,
        delivery: !!delivery,
        verify: async (relative) => {
          const { stat } = await f.access.resolve(relative);
          if (!stat.isFile()) revoked();
          checkRevision(ref, relative, stat);
        },
      },
    );
  }
  async read({ ref, path: relative, raw }: SharedRead): Promise<FileView | { raw: string }> {
    const f = this.get(ref);
    const { full, stat } = await f.access.resolve(relative);
    checkRevision(ref, relative, stat);
    if (stat.isDirectory()) {
      if (raw) revoked();
      const entries: DirEntry[] = [];
      for await (const entry of f.access.entries(relative, stat)) {
        if (typeof entry === "string") continue;
        entries.push({
          name: entry.name,
          dir: entry.stat.isDirectory(),
          size: Number(entry.stat.size),
        });
        if (entries.length > DIR_LIMIT) break;
      }
      entries.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
      return {
        kind: "dir",
        path: relative,
        entries: entries.slice(0, DIR_LIMIT),
        truncated: entries.length > DIR_LIMIT,
      };
    }
    const size = Number(stat.size);
    if (raw && size >= RAW_LIMIT) throw new TransferFailure("raw_too_large");
    if (!raw && IMAGE_EXTS.has(path.extname(full).toLowerCase()))
      return { kind: "image", path: relative, size };
    const file = await fs.open(
      full,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const opened = await file.stat({ bigint: true });
      if (!sameFile(opened, stat) || opened.ctimeNs !== stat.ctimeNs) revoked();
      const buf = Buffer.alloc(raw ? size : Math.min(TEXT_LIMIT, size));
      for (let pos = 0; pos < buf.length;) {
        const { bytesRead } = await file.read(buf, pos, buf.length - pos, pos);
        if (!bytesRead) revoked();
        pos += bytesRead;
      }
      await f.access.verify(relative, stat);
      if (raw) return { raw: buf.toString("base64") };
      if (looksBinary(buf.subarray(0, 8192))) return { kind: "binary", path: relative, size };
      return {
        kind: "text",
        path: relative,
        size,
        content: buf.toString("utf8"),
        truncated: buf.length < size,
      };
    } finally {
      await file.close();
    }
  }
}
