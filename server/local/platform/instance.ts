import { existsSync, lstatSync, mkdirSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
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

// Pre-lock builds may still have the WAL database open. Check for their OS
// file handles without touching the database or signalling any other process.
function legacyDatabaseOpen(file: string) {
  if (!existsSync(file)) return false;
  if (process.platform === "win32") {
    const system = join(process.env.SystemRoot ?? "C:\\Windows", "System32");
    const ffi = process.getBuiltinModule("node:ffi");
    const { functions } = ffi.dlopen(join(system, "kernel32.dll"), {
      CreateFileW: {
        arguments: ["pointer", "u32", "u32", "pointer", "u32", "u32", "pointer"],
        return: "pointer",
      },
      CloseHandle: { arguments: ["pointer"], return: "i32" },
    });
    const handle = functions.CreateFileW(Buffer.from(file + "\0", "utf16le"), 0, 1, 0n, 3, 0, 0n);
    if (!handle || BigInt.asIntN(64, handle) === -1n) return true;
    functions.CloseHandle(handle);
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

export function acquireInstance(directory: string) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const lock = join(directory, ".yoke.lock");
  const record = join(directory, ".yoke-owner.json");
  const managed = join(directory, ".agent-team", "yoke-node", "node.pid");
  if (existsSync(lock)) {
    const file = lstatSync(lock);
    if (!file.isFile() || file.nlink !== 1) throw Error("Invalid Yoke lock file");
  }
  const db = new DatabaseSync(lock, { timeout: 0 });
  try {
    // An OS-backed SQLite lock survives neither a crash nor a stale PID file.
    // Keep it outside .agent-team so migration never copies a live lock.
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
  try {
    const pid = activeOwner(managed);
    if (pid) throw Error(`Stop the managed Yoke node (PID ${pid}) first`);
    const cache = join(directory, ".agent-team", "cache");
    if (["history.db", "history.db-shm"].some((name) => legacyDatabaseOpen(join(cache, name))))
      throw Error("Stop the existing Yoke center before opening this data directory");
    writePrivateFile(record, JSON.stringify({ pid: process.pid }));
  } catch (error) {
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
      db.close();
    }
  };
}
