import { isStateName } from "yoke-wire/state-names";
import { lstatSync, realpathSync, type BigIntStats } from "node:fs";
import * as fs from "node:fs/promises";
import path from "node:path";

const privateFile =
  /^(?:\.git|\.yoke-upgrade|\.ssh|\.gnupg|\.aws|\.env(?:\..*)?|\.yoke\.lock(?:-.*)?|\.yoke-manager\.lock|\.yoke-owner\.json|\.transfer-.*)$/i;

export function privateName(name: string) {
  return isStateName(name.toLowerCase()) || privateFile.test(name);
}

export function validName(name: string) {
  return !(
    !name ||
    name.trim() !== name ||
    /[. ]$|[<>:"/\\|?*\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(name) ||
    /^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i.test(name) ||
    privateName(name) ||
    Buffer.byteLength(name) > 255
  );
}

export function sameFile(a: BigIntStats, b: BigIntStats) {
  return a.dev === b.dev && a.ino === b.ino;
}

type Entry = { full: string; stat: BigIntStats };

export class ScopedFolder {
  readonly root: string;
  private readonly identity: BigIntStats;
  constructor(
    readonly configPath: string,
    root: string,
    readonly scope: AbortSignal,
    private readonly fail: (reason: "denied" | "invalid_name") => never,
  ) {
    if (!path.isAbsolute(root) || scope.aborted) this.fail("denied");
    this.root = path.resolve(root);
    this.identity = lstatSync(this.root, { bigint: true });
    if (
      !this.identity.isDirectory() ||
      path.relative(this.root, realpathSync.native(this.root)) ||
      this.root.split(path.sep).some(privateName)
    )
      this.fail("denied");
  }

  matches(other: ScopedFolder) {
    return (
      !this.scope.aborted && this.root === other.root && sameFile(this.identity, other.identity)
    );
  }

  async resolve(relative: string): Promise<Entry> {
    if (this.scope.aborted) this.fail("denied");
    const names = relative === "." ? [] : relative.split("/");
    if (!names.every(validName)) this.fail("invalid_name");
    let full = this.root;
    let stat = await fs.lstat(full, { bigint: true });
    if (!stat.isDirectory() || !sameFile(stat, this.identity)) this.fail("denied");
    for (const name of names) {
      if (this.scope.aborted || !stat.isDirectory()) this.fail("denied");
      full = path.join(full, name);
      stat = await fs.lstat(full, { bigint: true });
      if (!stat.isDirectory() && !(stat.isFile() && stat.nlink === 1n)) this.fail("denied");
    }
    if (path.relative(full, await fs.realpath(full))) this.fail("denied");
    if (!path.relative(this.configPath, full)) this.fail("denied");
    if (stat.isFile()) {
      const secret = await fs
        .stat(this.configPath, { bigint: true })
        .catch((err: NodeJS.ErrnoException) => {
          if (err.code !== "ENOENT") throw err;
          return undefined;
        });
      if (secret && sameFile(secret, stat)) this.fail("denied");
    }
    if (this.scope.aborted) this.fail("denied");
    return { full, stat };
  }

  async verify(relative: string, original: BigIntStats) {
    const now = await this.resolve(relative);
    if (!sameFile(original, now.stat) || original.ctimeNs !== now.stat.ctimeNs) this.fail("denied");
  }

  async *entries(relative: string, expected?: BigIntStats) {
    const directory = await this.resolve(relative);
    if (
      !directory.stat.isDirectory() ||
      (expected &&
        (!sameFile(expected, directory.stat) || expected.ctimeNs !== directory.stat.ctimeNs))
    )
      this.fail("denied");
    const dir = await fs.opendir(directory.full);
    try {
      for await (const d of dir) {
        if (this.scope.aborted) this.fail("denied");
        if (!d.isFile() && !d.isDirectory()) {
          yield "excluded" as const;
          continue;
        }
        const child = path.join(directory.full, d.name);
        if (!validName(d.name) || !path.relative(this.configPath, child)) {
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
        if (this.scope.aborted) this.fail("denied");
        if (stat.isDirectory() || (stat.isFile() && stat.nlink === 1n))
          yield { name: d.name, stat };
        else yield "excluded" as const;
      }
    } finally {
      await this.verify(relative, directory.stat);
    }
  }
}
