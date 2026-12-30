import { createHash } from "node:crypto";
import {
  closeSync,
  copyFileSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { acquireInstance } from "../../server/local/platform/instance";
import { directory } from "../../server/local/config/storage";
import { contains, dataTrees, updateStorage, type Location } from "./bootstrap";

function digest(file: string) {
  const fd = openSync(file, "r");
  try {
    const hash = createHash("sha256"),
      chunk = Buffer.allocUnsafe(1024 * 1024);
    for (;;) {
      const count = readSync(fd, chunk, 0, chunk.length, null);
      if (!count) return hash.digest("hex");
      hash.update(chunk.subarray(0, count));
    }
  } finally {
    closeSync(fd);
  }
}

export function duplicate(source: string, dest: string) {
  const info = lstatSync(source);
  if (info.isDirectory()) {
    mkdirSync(dest, { mode: 0o700 });
    for (const name of readdirSync(source)) duplicate(join(source, name), join(dest, name));
    return;
  }
  if (!info.isFile()) throw Error("Cannot migrate linked files or special entries");
  copyFileSync(source, dest, constants.COPYFILE_EXCL);
  if (digest(source) !== digest(dest)) throw Error("File verification failed");
}

function physicalTarget(path: string): string {
  if (existsSync(path)) return realpathSync.native(path);
  const parent = dirname(path);
  if (parent === path) throw Error("Target volume is unavailable");
  return join(physicalTarget(parent), basename(path));
}

export function migrate(source: Location, destination: string) {
  const { raw, configPath } = source;
  if (!raw) throw Error("No source configuration");
  const from = realpathSync.native(source.dataDir);
  const to = physicalTarget(resolve(directory.parse(destination)));
  if (contains(from, to) || contains(to, from))
    throw Error("Source and target must be separate directories");
  const releaseSource = acquireInstance(from);
  try {
    const releaseTarget = acquireInstance(to);
    try {
      if (
        relative(realpathSync.native(to), to) ||
        readdirSync(to).some(
          (name) => ![".yoke.lock", ".yoke.lock-journal", ".yoke-owner.json"].includes(name),
        )
      )
        throw Error("Migration target must be empty");
      const staging = mkdtempSync(join(to, ".yoke-migration-"));
      const trees = dataTrees(from).filter((name) => existsSync(join(from, name)));
      const published = new Map<string, bigint>();
      try {
        for (const name of trees) duplicate(join(from, name), join(staging, name));
        if (readFileSync(configPath, "utf8") !== raw)
          throw Error("Configuration changed during migration");
        for (const name of trees) {
          const staged = join(staging, name);
          const { ino } = lstatSync(staged, { bigint: true });
          renameSync(staged, join(to, name));
          published.set(name, ino);
        }
        updateStorage(source, { data_dir: to });
      } catch (error) {
        // The config still points at the source. Undo only our completed renames.
        for (const [name, ino] of published) {
          const target = join(to, name);
          if (lstatSync(target, { bigint: true, throwIfNoEntry: false })?.ino === ino)
            renameSync(target, join(staging, name));
        }
        throw error;
      } finally {
        if (
          existsSync(staging) &&
          contains(to, staging) &&
          !relative(realpathSync.native(staging), staging)
        )
          rmSync(staging, { recursive: true });
      }
      return { config_path: configPath, data_dir: to, previous_data_dir: from };
    } finally {
      releaseTarget();
    }
  } finally {
    releaseSource();
  }
}
