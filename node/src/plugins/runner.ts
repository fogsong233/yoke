import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import net from "node:net";
import type { McpServerSpec } from "avionics";
import type { PluginProbe, PluginScript } from "agent-team-wire/protocol/plugin";
import {
  containsSecrets,
  ordinaryPath,
  pluginEnv,
  type Package,
  type Snapshot,
  writeAtomic,
} from "./snapshot";

const outputLimit = 140_000;

function scriptCommand(dir: string, script: PluginScript, network = true) {
  return [
    "--permission",
    "--allow-fs-read=" + dir,
    ...(network ? ["--allow-net"] : []),
    path.join(dir, script.script),
    ...(script.args ?? []),
  ];
}

function environment(pkg: Package) {
  return {
    ...(process.platform === "win32" && process.env.SystemRoot
      ? { SystemRoot: process.env.SystemRoot }
      : {}),
    ...pluginEnv(pkg.manifest.env_refs ?? {}),
  };
}

export function materialize(cache: string, snapshot: Snapshot) {
  const dir = ordinaryPath(cache, "snapshots/" + snapshot.hash);
  for (const [relative, content] of Object.entries(snapshot.plugin!.files)) {
    const file = ordinaryPath(dir, relative);
    const bytes = Buffer.from(content, "base64");
    const st = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!st?.isFile() || !bytes.equals(fs.readFileSync(file))) writeAtomic(file, bytes);
  }
  return dir;
}

export function serverSpec(dir: string, script: PluginScript, pkg: Package): McpServerSpec {
  return {
    transport: "stdio",
    command: process.execPath,
    args: scriptCommand(dir, script),
    cwd: dir,
    env: environment(pkg),
    inheritEnv: false,
  };
}

export function runScript(
  dir: string,
  script: PluginScript,
  pkg: Package,
  input: unknown,
  ignoreOutput = false,
  limits?: { signal?: AbortSignal; network?: boolean },
) {
  return new Promise<unknown>((resolve, reject) => {
    const child = spawn(process.execPath, scriptCommand(dir, script, limits?.network), {
      cwd: dir,
      env: environment(pkg),
      windowsHide: true,
      stdio: ["pipe", "pipe", "ignore"],
      timeout: script.timeout_ms ?? 6000,
      signal: limits?.signal,
      killSignal: "SIGKILL",
    });
    const output: Buffer[] = [];
    let size = 0;
    child.stdout.on("data", (part: Buffer) => {
      if (ignoreOutput) return;
      size += part.length;
      if (size <= outputLimit) output.push(part);
      else child.kill();
    });
    let failed = false;
    child.on("error", () => {
      failed = true;
    });
    child.on("close", (code) => {
      if (failed || code !== 0 || size > outputLimit)
        return reject(Error("Plugin script failed or exceeded its limits"));
      if (ignoreOutput) return resolve(null);
      const text = Buffer.concat(output).toString();
      if (containsSecrets(text))
        return reject(Error("Plugin output contains an environment secret"));
      try {
        const result: unknown = JSON.parse(text);
        if (containsSecrets(JSON.stringify(result)))
          return reject(Error("Plugin output contains an environment secret"));
        resolve(result);
      } catch {
        reject(Error("Plugin scripts must return JSON"));
      }
    });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(input));
  });
}

export async function testProbe(p: PluginProbe, pkg: Package, dir: () => string) {
  if (p.type === "command") {
    await runScript(dir(), p.run, pkg, { type: "probe", config: pkg.manifest.config ?? {} }, true);
    return true;
  }
  if (p.type === "http") {
    const response = await fetch(p.url, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(4000),
    });
    void response.body?.cancel().catch(() => {});
    return response.ok;
  }
  return new Promise<boolean>((resolve) => {
    const socket = net.connect(p.port, p.host);
    socket.setTimeout(4000);
    const stop = (up: boolean) => {
      socket.destroy();
      resolve(up);
    };
    socket.once("connect", () => stop(true));
    socket.once("timeout", () => stop(false));
    socket.once("error", () => stop(false));
  });
}
