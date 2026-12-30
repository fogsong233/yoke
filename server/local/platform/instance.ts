import { existsSync, lstatSync, mkdirSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { managerLockName, storageLayout, upgradePending } from "../config/storage";
import { writePrivateFile } from "./private-files";

const owner = z.object({ pid: z.int().positive() });
function activeOwner(file: string) {
  let pid: number;
  try {
    pid = owner.parse(JSON.parse(readFileSync(file, "utf8"))).pid;
  } catch {
    return;
  }
  if (pid === process.pid) return;
  try {
    process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return;
  }
  return pid;
}

function windowsFile(file: string, access: number, share: number, disposition: number) {
  const system = join(process.env.SystemRoot ?? "C:\\Windows", "System32");
  const ffi = process.getBuiltinModule("node:ffi");
  const { lib, functions } = ffi.dlopen(join(system, "kernel32.dll"), {
    CreateFileW: {
      arguments: ["pointer", "u32", "u32", "pointer", "u32", "u32", "pointer"],
      return: "pointer",
    },
    CloseHandle: { arguments: ["pointer"], return: "i32" },
  });
  const handle = functions.CreateFileW(
    Buffer.from(file + "\0", "utf16le"),
    access,
    share,
    0n,
    disposition,
    0,
    0n,
  );
  if (!handle || BigInt.asIntN(64, handle) === -1n) {
    lib.close();
    return;
  }
  return () => {
    functions.CloseHandle(handle);
    lib.close();
  };
}

// Pre-lock builds may still have a database open.
function legacyDatabaseOpen(file: string) {
  if (!existsSync(file)) return false;
  if (process.platform === "win32") {
    const close = windowsFile(file, 0, 1, 3);
    if (!close) return true;
    close();
    return false;
  }
  if (process.platform !== "linux" || !existsSync("/proc/locks")) return false;
  const stat = lstatSync(file, { bigint: true });
  const major = Number(((stat.dev >> 8n) & 0xfffn) | ((stat.dev >> 32n) & 0xfffff000n));
  const minor = Number((stat.dev & 0xffn) | ((stat.dev >> 12n) & 0xffffff00n));
  return readFileSync("/proc/locks", "utf8")
    .split("\n")
    .some((line) => {
      const match = /^\d+:\s+\w+\s+\w+\s+\w+\s+[-\d]+\s+([a-f\d]+):([a-f\d]+):(\d+)\s/i.exec(line);
      return (
        !!match &&
        parseInt(match[1], 16) === major &&
        parseInt(match[2], 16) === minor &&
        BigInt(match[3]) === stat.ino
      );
    });
}

export function acquireInstance(directory: string, upgrading = false) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const lock = join(directory, ".yoke.lock");
  const record = join(directory, ".yoke-owner.json");
  if (existsSync(lock)) {
    const file = lstatSync(lock);
    if (!file.isFile() || file.nlink !== 1) throw Error("Invalid Yoke lock file");
  }
  const db = new DatabaseSync(lock, { timeout: 0 });
  try {
    // An OS-backed SQLite lock survives neither a crash nor a stale PID file.
    // Keep the lock outside the state tree so a migration never moves it.
    db.exec(
      "PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE; CREATE TABLE IF NOT EXISTS instance(pid INTEGER NOT NULL); DELETE FROM instance",
    );
    db.prepare("INSERT INTO instance VALUES (?)").run(process.pid);
    db.exec("COMMIT");
  } catch (error) {
    db.close();
    const pid = activeOwner(record);
    throw Error(
      pid ? `Yoke data directory is in use by process ${pid}` : "Cannot lock Yoke data directory",
      { cause: error },
    );
  }
  let releaseManager: (() => void) | undefined;
  try {
    if (upgrading && process.platform === "win32") {
      const manager = join(directory, managerLockName);
      const stat = lstatSync(manager, { throwIfNoEntry: false });
      if (stat && (!stat.isFile() || stat.nlink !== 1))
        throw Error("Invalid node manager lock file");
      // GENERIC_WRITE, no sharing, OPEN_ALWAYS.
      releaseManager = windowsFile(manager, 0x40000000, 0, 4);
      if (!releaseManager) throw Error("The Yoke node manager is in use");
    }
    if (!upgrading && upgradePending(directory))
      throw Error("A Yoke state upgrade is pending. Run yoke upgrade to recover it.");
    const { root } = storageLayout(directory);
    const pid = activeOwner(join(root, "yoke-node", "node.pid"));
    if (pid) throw Error(`Stop the managed Yoke node (PID ${pid}) first`);
    const cache = join(root, "cache");
    if (
      ["history.db", "portable.db"].some((file) =>
        [file, file + "-shm"].some((name) => legacyDatabaseOpen(join(cache, name))),
      )
    )
      throw Error("Stop the existing Yoke center before opening this data directory");
    writePrivateFile(record, JSON.stringify({ pid: process.pid }));
  } catch (error) {
    releaseManager?.();
    db.close();
    throw error;
  }
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    try {
      unlinkSync(record);
    } finally {
      try {
        releaseManager?.();
      } finally {
        db.close();
      }
    }
  };
}
