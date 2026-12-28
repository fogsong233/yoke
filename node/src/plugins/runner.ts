import { spawn } from "node:child_process";
import * as fs from "node:fs";
import http from "node:http";
import https from "node:https";
import * as path from "node:path";
import net from "node:net";
import type { McpServerSpec } from "avionics";
import { nodeProxy } from "agent-team-wire/config";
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
const stderrLimit = 4_096;
const defaultNoProxy = ["127.0.0.1", "localhost", "::1"];

export type PluginProxyConfig = string | false | { url: string; noProxy?: readonly string[] };

export function mergeNoProxy(existing?: string | readonly string[]): string {
  const entries = new Set(defaultNoProxy);
  const list = typeof existing === "string" ? existing.split(",") : (existing ?? []);
  for (const raw of list) {
    const item = raw.trim();
    if (item) entries.add(item);
  }
  return [...entries].join(",");
}

export function resolvePluginProxy(configured?: string | false): string | undefined {
  if (configured === false) return undefined;
  if (configured !== undefined && configured.trim() !== "") {
    return nodeProxy(configured);
  }
  const fromEnv =
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy;
  if (!fromEnv) return undefined;
  try {
    return nodeProxy(fromEnv);
  } catch {
    return undefined;
  }
}

export function resolvePluginProxyConfig(configured?: PluginProxyConfig): {
  proxy?: string;
  noProxy?: readonly string[];
} {
  if (configured === false) return { proxy: undefined };
  if (typeof configured === "object" && configured !== null) {
    const url = configured.url.trim() ? nodeProxy(configured.url) : undefined;
    return { proxy: url, noProxy: configured.noProxy };
  }
  return { proxy: resolvePluginProxy(configured) };
}

export function proxySecrets(proxy?: string): string[] {
  if (!proxy) return [];
  const secrets = new Set<string>();
  try {
    const parsed = new URL(proxy);
    if (parsed.username || parsed.password) {
      secrets.add(proxy);
      secrets.add(parsed.href);
      const user = parsed.username;
      const pass = parsed.password;
      const decodedUser = decodeURIComponent(user);
      const decodedPass = decodeURIComponent(pass);
      if (pass) secrets.add(pass);
      if (decodedPass) secrets.add(decodedPass);
      if (user && pass) {
        secrets.add(`${user}:${pass}`);
        secrets.add(`${decodedUser}:${decodedPass}`);
        secrets.add(Buffer.from(`${decodedUser}:${decodedPass}`).toString("base64"));
      }
    }
  } catch {
    // Ignore malformed proxy strings; secrets remain empty.
  }
  return [...secrets].filter(Boolean);
}

export function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
  if (
    normalized === "localhost" ||
    normalized.endsWith(".localhost") ||
    normalized === "::1" ||
    normalized === "::" ||
    normalized === "0.0.0.0"
  ) {
    return true;
  }
  return /^127(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(normalized);
}

function sanitizeStderr(raw: string, extraSecrets: readonly string[]): string | undefined {
  const lines = raw
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  if (!lines.length) return undefined;
  // Prefer an explicit error message line over stack frames or source-caret lines.
  let chosen = lines[lines.length - 1];
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (/^(?:[A-Za-z]*Error|DOMException|AssertionError):/.test(line)) {
      chosen = line;
      break;
    }
    if (!/^at\s+/.test(line) && !/^Node\.js\s+v/.test(line) && !/^[\^~]+$/.test(line)) {
      chosen = line;
      break;
    }
  }
  const redacted = chosen
    .replace(/\b(https?:\/\/)[^/\s@]+:[^/\s@]+@/gi, "$1***@")
    .replace(/\s+/g, " ")
    .slice(0, 240);
  if (!redacted || containsSecrets(redacted, extraSecrets) || containsSecrets(raw, extraSecrets)) {
    return undefined;
  }
  return redacted;
}

function scriptCommand(dir: string, script: PluginScript, network = true) {
  return [
    "--permission",
    "--allow-fs-read=" + dir,
    ...(network ? ["--allow-net"] : []),
    path.join(dir, script.script),
    ...(script.args ?? []),
  ];
}

function environment(
  pkg: Package,
  network = true,
  proxy?: PluginProxyConfig,
  envAllowlist?: readonly string[],
) {
  const resolved = network ? resolvePluginProxyConfig(proxy) : { proxy: undefined };
  const resolvedProxy = resolved.proxy;
  return {
    ...(process.platform === "win32" && process.env.SystemRoot
      ? { SystemRoot: process.env.SystemRoot }
      : {}),
    ...(resolvedProxy
      ? {
          HTTP_PROXY: resolvedProxy,
          HTTPS_PROXY: resolvedProxy,
          NO_PROXY: mergeNoProxy(
            resolved.noProxy ?? (process.env.NO_PROXY || process.env.no_proxy),
          ),
          NODE_USE_ENV_PROXY: "1",
        }
      : {}),
    ...pluginEnv(pkg.manifest.env_refs ?? {}, envAllowlist),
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

export function serverSpec(
  dir: string,
  script: PluginScript,
  pkg: Package,
  proxy?: PluginProxyConfig,
  envAllowlist?: readonly string[],
): McpServerSpec {
  return {
    transport: "stdio",
    command: process.execPath,
    args: scriptCommand(dir, script, true),
    cwd: dir,
    env: environment(pkg, true, proxy, envAllowlist),
    inheritEnv: false,
  };
}

export function runScript(
  dir: string,
  script: PluginScript,
  pkg: Package,
  input: unknown,
  ignoreOutput = false,
  limits?: {
    signal?: AbortSignal;
    network?: boolean;
    proxy?: PluginProxyConfig;
    envAllowlist?: readonly string[];
  },
) {
  return new Promise<unknown>((resolve, reject) => {
    const allowNet = limits?.network !== false;
    const resolvedProxy = allowNet ? resolvePluginProxyConfig(limits?.proxy) : { proxy: undefined };
    const effectiveProxy = resolvedProxy.proxy;
    const extraSecrets = proxySecrets(effectiveProxy);
    const timeoutMs = script.timeout_ms ?? 6000;
    const child = spawn(process.execPath, scriptCommand(dir, script, allowNet), {
      cwd: dir,
      env: environment(
        pkg,
        allowNet,
        allowNet
          ? effectiveProxy
            ? { url: effectiveProxy, noProxy: resolvedProxy.noProxy }
            : false
          : undefined,
        limits?.envAllowlist,
      ),
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      signal: limits?.signal,
      killSignal: "SIGKILL",
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    timer.unref();
    const output: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let size = 0;
    let stderrSize = 0;
    child.stdout.on("data", (part: Buffer) => {
      if (ignoreOutput) return;
      size += part.length;
      if (size <= outputLimit) output.push(part);
      else child.kill("SIGKILL");
    });
    child.stderr.on("data", (part: Buffer) => {
      if (stderrSize >= stderrLimit) return;
      const remaining = stderrLimit - stderrSize;
      const slice = part.length > remaining ? part.subarray(0, remaining) : part;
      stderrChunks.push(slice);
      stderrSize += slice.length;
    });
    let failed = false;
    child.on("error", () => {
      failed = true;
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (limits?.signal?.aborted) return reject(Error("Plugin script was aborted"));
      if (timedOut) return reject(Error(`Plugin script timed out after ${timeoutMs}ms`));
      if (size > outputLimit) return reject(Error("Plugin script output exceeded its limit"));
      if (failed || code !== 0) {
        const stderrText = Buffer.concat(stderrChunks).toString("utf8");
        const detail = sanitizeStderr(stderrText, extraSecrets);
        return reject(
          Error(
            detail
              ? `Plugin script failed: ${detail}`
              : code !== null
                ? `Plugin script failed (exit code ${code})`
                : "Plugin script failed",
          ),
        );
      }
      if (ignoreOutput) return resolve(null);
      const text = Buffer.concat(output).toString();
      if (containsSecrets(text, extraSecrets, limits?.envAllowlist))
        return reject(Error("Plugin output contains an environment secret"));
      try {
        const result: unknown = JSON.parse(text);
        if (containsSecrets(JSON.stringify(result), extraSecrets, limits?.envAllowlist))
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

function proxiedHttpProbe(
  target: URL,
  proxy: string,
  configuredNoProxy?: readonly string[],
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const isHttps = target.protocol === "https:";
    const noProxy = mergeNoProxy(
      configuredNoProxy ?? (process.env.NO_PROXY || process.env.no_proxy),
    );
    const agent = isHttps
      ? new https.Agent({ proxyEnv: { HTTPS_PROXY: proxy, NO_PROXY: noProxy } })
      : new http.Agent({ proxyEnv: { HTTP_PROXY: proxy, NO_PROXY: noProxy } });
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      agent.destroy();
      resolve(ok);
    };
    const req = (isHttps ? https : http).request(
      target,
      {
        method: "GET",
        agent,
        timeout: 4000,
      },
      (res) => {
        res.resume();
        const status = res.statusCode ?? 0;
        finish(status >= 200 && status < 300);
      },
    );
    req.on("timeout", () => {
      req.destroy();
      finish(false);
    });
    req.on("error", () => finish(false));
    req.end();
  });
}

export async function testProbe(
  p: PluginProbe,
  pkg: Package,
  dir: () => string,
  proxy?: PluginProxyConfig,
  envAllowlist?: readonly string[],
) {
  if (p.type === "command") {
    await runScript(dir(), p.run, pkg, { type: "probe", config: pkg.manifest.config ?? {} }, true, {
      proxy,
      envAllowlist,
    });
    return true;
  }
  if (p.type === "http") {
    const target = new URL(p.url);
    const resolved = isLoopbackHostname(target.hostname)
      ? { proxy: undefined }
      : resolvePluginProxyConfig(proxy);
    if (resolved.proxy) {
      return proxiedHttpProbe(target, resolved.proxy, resolved.noProxy);
    }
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
