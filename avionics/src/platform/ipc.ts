import { randomBytes } from "crypto";
import * as os from "os";
import * as fs from "fs";
import * as path from "path";
import { mkdtemp, rm } from "node:fs/promises";

export async function privateSocketAddress() {
  if (process.platform === "win32") {
    return {
      path: `\\\\.\\pipe\\avionics-${randomBytes(32).toString("base64url")}`,
      remove: () => Promise.resolve(),
    };
  }
  const dir = await mkdtemp(path.join(os.tmpdir(), "avionics-mcp-"));
  return {
    path: path.join(dir, "mcp.sock"),
    remove: () => rm(dir, { recursive: true, force: true }),
  };
}

export function ipcPath() {
  return path.join(
    process.platform === "win32" ? "\\\\.\\pipe" : os.tmpdir(),
    `agent-team-mcp-${process.pid}-${randomBytes(process.platform === "win32" ? 16 : 6).toString("hex")}.sock`,
  );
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
