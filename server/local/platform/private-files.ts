import { windowsPermissions } from "./windows-permissions";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

let restrict: ReturnType<typeof windowsPermissions> | undefined;

export function makePrivate(file: string): void {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1)
    throw new Error(`Expected a regular private file: ${file}`);
  if (process.platform === "win32") (restrict ??= windowsPermissions())(file, false);
  else if ((stat.mode & 0o777) !== 0o600) fs.chmodSync(file, 0o600);
}

export function restrictDirectory(dir: string): void {
  if (!fs.lstatSync(dir).isDirectory()) throw new Error(`Expected a private directory: ${dir}`);
  if (process.platform === "win32") (restrict ??= windowsPermissions())(dir, true);
  else fs.chmodSync(dir, 0o700);
}

export function writePrivateFile(file: string, content: string, beforeRename?: () => void): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  // A reader that opened the temp file before its ACL was set could keep that handle.
  const staging = process.platform === "win32" ? fs.mkdtempSync(file + ".") : undefined;
  const tmp = staging ? path.join(staging, "data") : `${file}.${randomUUID()}.tmp`;
  try {
    if (staging) restrictDirectory(staging);
    fs.writeFileSync(tmp, content, { flag: "wx", mode: 0o600 });
    if (staging) makePrivate(tmp);
    beforeRename?.();
    fs.renameSync(tmp, file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") fs.rmSync(tmp, { force: true });
    throw e;
  } finally {
    if (staging) fs.rmdirSync(staging);
  }
}

export function prepareDatabase(file: string): void {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  // SQLite creates and recreates WAL and SHM with the directory's ACL on Windows.
  if (process.platform === "win32") restrictDirectory(dir);
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    if (fs.existsSync(file + suffix)) makePrivate(file + suffix);
  }
}
