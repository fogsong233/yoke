import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { AcpConnection } from "../acp/connection";

import { spawnJsonRpc } from "../platform/json-rpc-process";
import type { DriverId } from "../types";

export interface SmokeContext {
  readonly driver: DriverId;
  readonly executable: string;
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly signal: AbortSignal;
}

export type SmokeProbe = (context: SmokeContext) => Promise<void>;

export function createAcpSmokeProbe(args: readonly string[] = []): SmokeProbe {
  return async ({ executable, cwd, env, signal }) => {
    signal.throwIfAborted();
    const child = spawnJsonRpc(executable, args, { cwd, env, versioned: true });
    const rpc = new AcpConnection(child);
    try {
      const response = await rpc.handshake(undefined, { signal });
      if (response?.protocolVersion !== 1) throw new Error("Invalid ACP smoke handshake");
    } finally {
      rpc.close();
      await child.exited;
    }
  };
}

export async function smokeEnvironment(cwd: string): Promise<NodeJS.ProcessEnv> {
  const home = join(cwd, "home");
  const tmp = join(cwd, "tmp");
  await Promise.all([mkdir(home, { recursive: true }), mkdir(tmp, { recursive: true })]);
  const env: NodeJS.ProcessEnv = {};
  for (const key of ["PATH", "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "LANG", "LC_ALL"]) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return {
    ...env,
    HOME: home,
    USERPROFILE: home,
    APPDATA: home,
    LOCALAPPDATA: home,
    XDG_CONFIG_HOME: home,
    XDG_DATA_HOME: home,
    XDG_CACHE_HOME: home,
    XDG_STATE_HOME: home,
    TMP: tmp,
    TEMP: tmp,
    TMPDIR: tmp,
  };
}
