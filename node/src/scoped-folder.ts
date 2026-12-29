import { PeerFailure, TransferFailure } from "agent-team-wire/protocol/failure";
import { lstatSync, realpathSync, type BigIntStats } from "node:fs";
import * as fs from "node:fs/promises";
import path from "node:path";

export const privateName =
  /^(?:\.git|\.agent-team|\.ssh|\.gnupg|\.aws|\.env(?:\..*)?|\.yoke\.lock(?:-.*)?|\.yoke-owner\.json|\.transfer-.*)$/i;

export function checkName(name: string) {
  if (
    !name ||
    name.trim() !== name ||
    /[. ]$|[<>:"/\\|?*\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(name) ||
    /^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i.test(name) ||
    privateName.test(name) ||
    Buffer.byteLength(name) > 255
  )
    throw new TransferFailure("invalid_name");
}

export function sameFile(a: BigIntStats, b: BigIntStats) {
  return a.dev === b.dev && a.ino === b.ino;
}

export function revoked(): never {
  throw new PeerFailure("denied", "Transfer access revoked");
}

type Entry = { full: string; stat: BigIntStats };

export class ScopedFolder {
  readonly root: string;
  private readonly identity: BigIntStats;
  constructor(
    readonly configPath: string,
    root: string,
    readonly scope: AbortSignal,
  ) {
    if (!path.isAbsolute(root) || scope.aborted) revoked();
    this.root = path.resolve(root);
    this.identity = lstatSync(this.root, { bigint: true });
    if (
      !this.identity.isDirectory() ||
      path.relative(this.root, realpathSync.native(this.root)) ||
      this.root.split(path.sep).some((s) => privateName.test(s))
    )
      revoked();
  }

  matches(other: ScopedFolder) {
    return (
      !this.scope.aborted && this.root === other.root && sameFile(this.identity, other.identity)
    );
  }

  async resolve(relative: string): Promise<Entry> {
    if (this.scope.aborted) revoked();
    const names = relative === "." ? [] : relative.split("/");
    names.forEach(checkName);
    let full = this.root;
    let stat = await fs.lstat(full, { bigint: true });
    if (!stat.isDirectory() || !sameFile(stat, this.identity)) revoked();
    for (const name of names) {
      if (this.scope.aborted || !stat.isDirectory()) revoked();
      full = path.join(full, name);
      stat = await fs.lstat(full, { bigint: true });
      if (!stat.isDirectory() && !(stat.isFile() && stat.nlink === 1n)) revoked();
    }
    if (path.relative(full, await fs.realpath(full))) revoked();
    if (!path.relative(this.configPath, full)) revoked();
    if (stat.isFile()) {
      const secret = await fs
        .stat(this.configPath, { bigint: true })
        .catch((err: NodeJS.ErrnoException) => {
          if (err.code !== "ENOENT") throw err;
          return undefined;
        });
      if (secret && sameFile(secret, stat)) revoked();
    }
    if (this.scope.aborted) revoked();
    return { full, stat };
  }

  async verify(relative: string, original: BigIntStats) {
    const now = await this.resolve(relative);
    if (!sameFile(original, now.stat) || original.ctimeNs !== now.stat.ctimeNs) revoked();
  }

  async *entries(relative: string, expected?: BigIntStats) {
    const directory = await this.resolve(relative);
    if (
      !directory.stat.isDirectory() ||
      (expected &&
        (!sameFile(expected, directory.stat) || expected.ctimeNs !== directory.stat.ctimeNs))
    )
      revoked();
    const dir = await fs.opendir(directory.full);
    try {
      for await (const d of dir) {
        if (this.scope.aborted) revoked();
        if (!d.isFile() && !d.isDirectory()) {
          yield "excluded" as const;
          continue;
        }
        const child = path.join(directory.full, d.name);
        try {
          checkName(d.name);
          if (!path.relative(this.configPath, child)) revoked();
        } catch {
          yield "excluded" as const;
          continue;
        }
        let stat;
        try {
          stat = await fs.lstat(child, { bigint: true });
        } catch {
          yield "unavailable" as const;
          continue;
        }
        if (this.scope.aborted) revoked();
        if (stat.isDirectory() || (stat.isFile() && stat.nlink === 1n))
          yield { name: d.name, stat };
        else yield "excluded" as const;
      }
    } finally {
      await this.verify(relative, directory.stat);
    }
  }
}
