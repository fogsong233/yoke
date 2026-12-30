import { randomBytes } from "crypto";
import * as os from "os";
import * as fs from "fs";
import * as path from "path";
import { mkdtemp, rm } from "node:fs/promises";

// Respect the shorter Unix-domain pathname limit on macOS as well as Linux.
function socketDirectory(suffix: string) {
  const directory = path.resolve(os.tmpdir());
  return Buffer.byteLength(path.join(directory, suffix)) <= 103 ? directory : "/tmp";
}

export async function privateSocketAddress() {
  if (process.platform === "win32") {
    return {
      path: `\\\\.\\pipe\\avionics-${randomBytes(32).toString("base64url")}`,
      remove: () => Promise.resolve(),
    };
  }
  const socket = "mcp.sock";
  const prefix = "avionics-mcp-";
  const dir = await mkdtemp(
    path.join(socketDirectory(path.join(`${prefix}XXXXXX`, socket)), prefix),
  );
  return {
    path: path.join(dir, socket),
    remove: () => rm(dir, { recursive: true, force: true }),
  };
}

export function ipcPath() {
  const windows = process.platform === "win32";
  const name = `yoke-mcp-${process.pid}-${randomBytes(windows ? 16 : 6).toString("hex")}.sock`;
  return path.join(windows ? "\\\\.\\pipe" : socketDirectory(name), name);
}
export function protectSocket(file: string) {
  if (process.platform !== "win32") fs.chmodSync(file, 0o600);
}
export function removeSocket(file: string): void {
  if (process.platform === "win32") return;
  try {
    fs.rmSync(file, { force: true });
  } catch {
    // not created yet or already removed
  }
}
